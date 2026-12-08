// =============================================================
// loopHint.js: one neutral line to a track that hits the same failure again and again with file edits in between (A1).
//
// Why: the board shows a track that loops on a failing tool (lib/toolTrouble.js), but the track itself learns nothing
// until the cost guard steps in late. A loop of "edit, run, the same error" is cheap to spot: the same normalized failure
// (lib/failureSignature.js, the key the inspection queue uses) after edits. The line only mirrors what the track did
// (which tool, how many times, after edits); it never stops, denies or judges, and it names no reviewer.
//
// THE PIECES:
//   - signature(h): the failure as { id, tool, excerpt }: the tool name plus the normalized first error line of the
//     error text (gateExcerpt, with the Bash/PowerShell command picking the line rule). For a command tool the id also
//     takes the command head (commandHead: the program and a subcommand word, never an argument), so two different
//     commands that both fail with only "Exit code 1" are two signatures, not one loop. Only the id (12 hex) is stored.
//   - noteEdit / edits: a per-agent counter of successful edits (Write, Edit, MultiEdit, NotebookEdit), one small file per
//     agent in <tmp>/queue-loop-hint (LOOP_HINT_STATE overrides). hook-track-context.mjs bumps it; only tracks get it.
//     The first edit of an agent with no file yet also removes the files untouched for STALE_MS (a day): agents end,
//     their files would otherwise stay in tmp for good.
//   - step(entry, edits, repeats, at): one failure added to a signature's entry { n, edits, at, hinted }. A repeat counts
//     only when the edit counter moved since the last time (a plain rerun of the same command is not a loop of fixes).
//     The entry reaching `repeats` sets hinted to the failure's time, once per signature.
//   - text(sig, n): the line.
// toolTrouble.record keeps the entries per agent in tool-trouble.json (under the store lock), and hook-tool-trouble.mjs
// gives the line when the entry's hinted equals its at (the failure that crossed the threshold).
//
// Settings: loopHint.enabled (on) and loopHint.repeats (3), lib/settings/guards.js.
// Used by: lib/toolTrouble.js, hook-tool-trouble.mjs, hook-track-context.mjs. Tested in lib/__tests__/loopHint.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { renameWithRetry } = require('./stateFile.js');

/** The tools whose success counts as an edit. */
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** The default number of the same failure, with edits between, that gives the line. */
const REPEATS = 3;
/** The most signatures kept per agent (the newest). */
const MAX_SIGNATURES = 10;
/** An agent's edit count file untouched this long is removed (by the next new agent's first edit). */
const STALE_MS = 24 * 60 * 60 * 1000;

const isEdit = (tool) => EDIT_TOOLS.has(String(tool ?? ''));

/** The setting as { on, repeats }: on unless loopHint.enabled is false, repeats an integer of at least 2 (else 3). */
function setting(cfg) {
  const lh = cfg?.loopHint ?? {};
  const r = Number(lh.repeats);
  return { on: lh.enabled !== false, repeats: Number.isInteger(r) && r >= 2 ? r : REPEATS };
}

const stateDir = () => process.env.LOOP_HINT_STATE || path.join(os.tmpdir(), 'queue-loop-hint');
const fileOf = (agent) => path.join(stateDir(), `${String(agent).replace(/[^\w.-]/g, '_')}.json`);

/** The agent's edit count so far (0 when none is recorded). */
function edits(agent) {
  try {
    const n = Number(JSON.parse(fs.readFileSync(fileOf(agent), 'utf8')).edits);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Removes the agents' files untouched for STALE_MS. Best effort: a file another process holds stays for the next time. */
function pruneStale(now = Date.now()) {
  let names = [];
  try {
    names = fs.readdirSync(stateDir());
  } catch {
    return;
  }
  for (const n of names) {
    const f = path.join(stateDir(), n);
    try {
      if (now - fs.statSync(f).mtimeMs > STALE_MS) fs.rmSync(f, { force: true });
    } catch {
      /* gone or held: the next prune tries again */
    }
  }
}

/** One successful edit by the agent. Best effort: a lost count only delays the line. */
function noteEdit(agent) {
  fs.mkdirSync(stateDir(), { recursive: true });
  // A new agent (no file yet) is rare enough to pay for one look at the folder.
  if (!fs.existsSync(fileOf(agent))) pruneStale();
  const tmp = `${fileOf(agent)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ edits: edits(agent) + 1 }));
  renameWithRetry(tmp, fileOf(agent));
}

/**
 * The head of a shell command: the program and, when the next word looks like a subcommand, that word ("npm run",
 * "git status", "npx tsc"). Leading VAR=value words and a leading `cd <dir> &&` step are skipped. Anything that could be
 * an argument (a flag, a path, a value with = or quotes) ends the head, so no secret given as an argument gets in; and
 * the head only goes into the hashed id, never into the stored state or the line. Lowercase; '' when none.
 */
function commandHead(command) {
  const WORD = /^[A-Za-z][\w.:-]{0,39}$/;
  const steps = String(command ?? '').split(/&&|\|\||;|\|/).map((x) => x.trim()).filter(Boolean);
  const step = steps.find((x) => !/^(?:cd|Set-Location|pushd)(?:\s|$)/i.test(x)) ?? '';
  const words = step.split(/\s+/).filter((w) => !/^[A-Za-z_]\w*=/.test(w));
  const head = [];
  for (const w of words.slice(0, 2)) {
    if (!WORD.test(w)) break;
    head.push(w.toLowerCase());
  }
  return head.join(' ');
}

/**
 * True when a shell command looks like a normal check or gate run (tests, typecheck, lint, build, ravenseat gates),
 * where red runs with edits in between are expected work rather than a broken tool. Pure; never stores the command.
 */
function isExpectedCheckCommand(command) {
  const s = String(command ?? '').trim();
  if (!s) return false;
  const steps = s.split(/&&|\|\||;|\|/).map((x) => x.trim()).filter(Boolean);
  const step = steps.find((x) => !/^(?:cd|Set-Location|pushd)(?:\s|$)/i.test(x)) ?? '';
  if (!step) return false;
  const words = step.split(/\s+/).filter((w) => !/^[A-Za-z_]\w*=/.test(w));
  const head = words.slice(0, 4).map((w) => w.toLowerCase());
  const first = head[0] ?? '';
  const second = head[1] ?? '';
  const third = head[2] ?? '';
  const CHECK_BIN = new Set([
    'vitest', 'jest', 'mocha', 'pytest', 'playwright', 'cypress', 'tsc', 'tsgo', 'eslint', 'oxlint', 'biome',
    'prettier', 'oxfmt', 'stylelint', 'ruff', 'mypy', 'pyright', 'flake8', 'rubocop', 'rspec',
  ]);
  if (CHECK_BIN.has(first)) return true;
  if ((first === 'npx' || first === 'pnpx' || first === 'bunx') && CHECK_BIN.has(second)) return true;
  if (first === 'npm' || first === 'pnpm' || first === 'yarn' || first === 'bun') {
    const script = second === 'run' || second === 'exec' ? third : second;
    if (CHECK_BIN.has(script)) return true;
    if (/^(?:test|lint|typecheck|type-check|check|build|verify|format|fmt|gates)(?:[:_-]|$)/.test(script)) return true;
  }
  if ((first === 'cargo' || first === 'go' || first === 'dotnet') && /^(?:test|check|clippy|vet|build|fmt)$/.test(second))
    return true;
  if (first === 'python' || first === 'python3' || first === 'uv') {
    if (head.some((w) => CHECK_BIN.has(w) || w === 'unittest')) return true;
  }
  if (/ravenseat|gates\.mjs/i.test(step) && /\bgates\b|--quick|--full|--precheck|--delta/.test(step)) return true;
  return false;
}

/**
 * The failure's signature, or null when there is no error text to key on.
 * @param {{ tool: { name?: string, input?: { command?: string } }, error?: unknown }} h the hook payload read through
 *   the adapter (lib/clients/claude/hookInput.js; error is PostToolUseFailure's error text)
 */
function signature(h) {
  const tool = String(h?.tool?.name ?? '?').slice(0, 80);
  const error = h?.error;
  if (typeof error !== 'string' || !error.trim()) return null;
  const FS = require('./failureSignature.js');
  const given = typeof h?.tool?.input?.command === 'string' ? h.tool.input.command : null;
  const excerpt = FS.gateExcerpt({ command: given ?? tool, output: error });
  if (!excerpt) return null;
  // A command tool: the head goes into the key, so "Exit code <n>" from two different commands is two signatures.
  const head = given !== null ? commandHead(given) : '';
  return { id: FS.signatureId(head ? `${tool} ${head}` : tool, excerpt), tool, excerpt };
}

/**
 * One failure added to its entry. Pure.
 * @param {{ n: number, edits: number, at: string, hinted: string|null }|undefined} entry
 * @param {number} editCount the agent's edit counter now
 * @param {number} repeats the threshold
 * @param {string} at the failure's time (ISO)
 */
function step(entry, editCount, repeats, at) {
  const prev = entry && Number.isFinite(entry.n) ? entry : null;
  const n = !prev ? 1 : editCount > prev.edits ? prev.n + 1 : prev.n;
  const hinted = prev?.hinted ?? (n >= repeats ? at : null);
  return { n, edits: editCount, at, hinted };
}

/** The agent's entries kept: those within the window, the newest MAX_SIGNATURES. */
function prune(loop, now, windowMs) {
  const rows = Object.entries(loop && typeof loop === 'object' ? loop : {}).filter(([, e]) => {
    const t = Date.parse(e?.at ?? '');
    return Number.isFinite(t) && now - t <= windowMs;
  });
  rows.sort((a, b) => Date.parse(a[1].at) - Date.parse(b[1].at));
  return Object.fromEntries(rows.slice(-MAX_SIGNATURES));
}

/** The line to the track: what failed and how many times, nothing more. */
function text(sig, n) {
  const what = sig.excerpt.length > 160 ? `${sig.excerpt.slice(0, 159)}…` : sig.excerpt;
  return `Loop note: the same ${sig.tool} failure ("${what}") has now come back ${n} times, with file edits between the tries.`;
}

module.exports = { EDIT_TOOLS, REPEATS, MAX_SIGNATURES, STALE_MS, isEdit, setting, edits, noteEdit, pruneStale, commandHead, isExpectedCheckCommand, signature, step, prune, text };
