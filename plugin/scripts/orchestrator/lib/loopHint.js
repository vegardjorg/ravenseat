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
//     error text (gateExcerpt, with the Bash/PowerShell command picking the line rule). Only the id (12 hex) is stored.
//   - noteEdit / edits: a per-agent counter of successful edits (Write, Edit, MultiEdit, NotebookEdit), one small file per
//     agent in <tmp>/queue-loop-hint (LOOP_HINT_STATE overrides). hook-track-context.mjs bumps it; only tracks get it.
//   - step(entry, edits, repeats, at): one failure added to a signature's entry { n, edits, at, hinted }. A repeat counts
//     only when the edit counter moved since the last time (a plain rerun of the same command is not a loop of fixes).
//     The entry reaching `repeats` sets hinted to the failure's time, once per signature.
//   - text(sig, n): the line.
// toolTrouble.record keeps the entries per agent in tool-trouble.json (under the store lock), and hook-tool-trouble.mjs
// gives the line when the entry's hinted equals its at (the failure that crossed the threshold).
//
// Settings: loopHint.enabled (on) and loopHint.repeats (3), lib/settings/review.js.
// Used by: lib/toolTrouble.js, hook-tool-trouble.mjs, hook-track-context.mjs. Tested in lib/__tests__/loopHint.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The tools whose success counts as an edit. */
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** The default number of the same failure, with edits between, that gives the line. */
const REPEATS = 3;
/** The most signatures kept per agent (the newest). */
const MAX_SIGNATURES = 10;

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

/** One successful edit by the agent. Best effort: a lost count only delays the line. */
function noteEdit(agent) {
  fs.mkdirSync(stateDir(), { recursive: true });
  const tmp = `${fileOf(agent)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ edits: edits(agent) + 1 }));
  fs.renameSync(tmp, fileOf(agent));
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
  const command = typeof h?.tool?.input?.command === 'string' ? h.tool.input.command : tool;
  const excerpt = FS.gateExcerpt({ command, output: error });
  if (!excerpt) return null;
  return { id: FS.signatureId(tool, excerpt), tool, excerpt };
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

module.exports = { EDIT_TOOLS, REPEATS, MAX_SIGNATURES, isEdit, setting, edits, noteEdit, signature, step, prune, text };
