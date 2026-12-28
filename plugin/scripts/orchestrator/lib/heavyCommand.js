// =============================================================
// heavyCommand.js: which shell lines of a track are heavy test runs that should go through the machine queue, and what
// the PreToolUse hook says about them (roadmap 0s V10; idea A in plans/coral-tester-ressurser-2026-11-17.md).
//
// Why: the machine queue (lib/gateQueue.js) only saw `gates.mjs --quick/--full`. A track that ran `npm test`,
// `npx vitest run` or a red team run directly went past it, and that load is what gave vitest's onTaskUpdate timeouts
// and the red team probes that ran out of time while four tracks worked at once. `ravenseat heavy -- <command>`
// (cli/heavy.mjs) takes a slot and runs the command; this module tells the hook when a track should have used it.
//
// The rule: one simple command of the line (lib/shellCommands.js commandList, so `cd x && npm test` and a wrapped
// `bash -c "..."` count) is a test runner: npm/pnpm/yarn/bun test, `npm run test*` or `redteam*` (not the report), vitest,
// jest or playwright (bare, through npx/pnpx/bunx/npm exec, or a node_modules path run by node), or
// scripts/test-changed.mjs. `--version` and `--help` are not runs. A line that already calls `ravenseat heavy` is never
// flagged again. A targeted vitest run (TSP-4: `vitest run` naming only test files, at most TARGETED_MAX of them) is not
// heavy: it runs at once, beside the gate slot, instead of queueing behind a whole gate run.
//
// The setting processGuard.heavyQueue: warn (default) gives the agent one line of context and the command runs; deny
// refuses it with the exact wrapped command to run instead; off says nothing. The hook only builds the answer: it never
// waits for a slot itself (its limit in hooks.json is 10 s, and a waiting hook blocks the call with no progress shown).
//
// Pure. Used by hook-push-guard.mjs. Tested in lib/__tests__/heavyCommand.test.ts and __tests__/heavyFlow.test.ts.
// =============================================================
'use strict';

const SC = require('./shellCommands.js');

const MODES = Object.freeze(['warn', 'deny', 'off']);
/** Package manager script names that run tests. */
const TEST_SCRIPT = /^(test|redteam)(:.+)?$/;
/** Script names under that pattern that only read results. */
const NOT_A_RUN = new Set(['redteam:report']);
/** Test runners as programs. */
const RUNNERS = new Set(['vitest', 'jest', 'playwright']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx']);
/** A script path run by node that is a test run: a runner's entry file in node_modules, or test:changed. */
const NODE_SCRIPT = /(^|[\\/])node_modules[\\/](\.bin[\\/])?(vitest|jest|playwright)([\\/]|\.|$)|(^|[\\/])test-changed\.mjs$/i;

/** processGuard.heavyQueue in effect: warn, deny or off; anything else is warn. */
/** A vitest run naming only test files, at most this many, is a targeted run (TSP-4), not a heavy one. */
const TARGETED_MAX = 10;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/i;

/** Are these the words after vitest of a targeted run: `run` (or nothing) and 1 to TARGETED_MAX test files? */
function targeted(args) {
  const rest = args[0] === 'run' ? args.slice(1) : args;
  return rest.length > 0 && rest.length <= TARGETED_MAX && rest.every((w) => TEST_FILE.test(w));
}

function modeOf(cfg) {
  const v = String(cfg?.processGuard?.heavyQueue ?? 'warn').trim().toLowerCase();
  return MODES.includes(v) ? v : 'warn';
}

/** The label of one simple command when it is a heavy test run, or null. */
function matchOne(t, i0) {
  const word = SC.commandWord(t[i0]);
  const rest = t.slice(i0 + 1);
  if (rest.some((x) => x === '--version' || x === '--help' || x === '-v' || x === '-h')) return null;
  const words = rest.filter((x) => !x.startsWith('-'));
  const runner = (name, after = []) => {
    const w = SC.commandWord(name);
    if (w === 'vitest' && targeted(after)) return null;
    return RUNNERS.has(w) ? w : null;
  };
  if (PACKAGE_MANAGERS.has(word)) {
    const [a, b] = words;
    if (['test', 't', 'tst'].includes(a)) return `${word} test`;
    if ((a === 'run' || a === 'run-script') && TEST_SCRIPT.test(b ?? '') && !NOT_A_RUN.has(b)) return `${word} run ${b}`;
    // yarn and pnpm run a script by its bare name: `yarn redteam`.
    if (word !== 'npm' && TEST_SCRIPT.test(a ?? '') && !NOT_A_RUN.has(a)) return `${word} ${a}`;
    if (a === 'exec' || a === 'dlx' || a === 'x') return runner(b, words.slice(2));
    return null;
  }
  if (PACKAGE_RUNNERS.has(word)) return runner(words[0], words.slice(1));
  if (RUNNERS.has(word)) return runner(t[i0], words);
  if (word === 'node' || word === 'bun') {
    const m = NODE_SCRIPT.exec(words[0] ?? '');
    if (m && m[3]?.toLowerCase() === 'vitest' && targeted(words.slice(1))) return null;
    if (m) return m[3] ? m[3].toLowerCase() : 'test:changed';
  }
  return null;
}

/**
 * Does the line call `ravenseat heavy` at its top level? commandList reads the wrapper's inner command in its place (so
 * the guards judge what really runs), which is why the segments are looked at here.
 */
function wrapped(command) {
  try {
    return SC.segments(String(command ?? '')).some((seg) => {
      const t = SC.stripRedirects(SC.tokens(seg.text));
      const i0 = SC.firstWordIndex(t);
      return i0 < t.length && SC.queueCall(t, i0)?.name === 'heavy';
    });
  } catch {
    return false;
  }
}

/**
 * Is this shell line a heavy test run that is not already wrapped? { label } or null.
 * @param {string} command the Bash or PowerShell line
 */
function heavyMatch(command) {
  let read;
  try {
    read = SC.commandList(String(command ?? ''));
  } catch {
    return null; // a line the reader cannot take is no hint: the other guards judge it
  }
  if (wrapped(command)) return null;
  for (const c of read.commands) {
    if (c.given) continue; // the text of bisect --cmd, add --done or a gates setting: no run of this line (GUARD-CMD-TEXT-1)
    const label = matchOne(c.t, c.i0);
    if (label) return { label };
  }
  return null;
}

/**
 * The hook's answer for a matched line: { decision: 'context' | 'deny', text } or null (off).
 * @param {{ command: string, match: { label: string }, mode: string, cli?: string }} x
 */
function answer({ command, match, mode, cli = 'ravenseat' }) {
  if (!match || mode === 'off') return null;
  // NAME=value words go before ravenseat: after `--` cmd.exe would read them as the program (the run inherits them).
  const [, env, run] = /^((?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'`$;|&<>()\\])*\s+)*)([\s\S]*)$/.exec(String(command).trim());
  const wrapped = `${env}${cli} heavy -- ${run}`;
  const why =
    `${match.label} is a heavy test run. Run it through the machine queue so parallel tracks take turns instead of ` +
    `slowing each other into timeouts: \`${wrapped}\` (it waits for a free slot, runs the command and gives its exit ` +
    'code back).';
  if (mode === 'deny') return { decision: 'deny', text: `${why} Refused by processGuard.heavyQueue deny; run the line above instead.` };
  return { decision: 'context', text: `${why} This run goes ahead (processGuard.heavyQueue warn).` };
}

// ---- FR-27: the command line `ravenseat heavy` starts --------------------------------------------------------------
// `ravenseat heavy -- npx vitest run <122 files>` printed only "The syntax of the command is incorrect." on Windows: the
// line went through cmd.exe, which takes at most 8191 characters. heavy now checks the length before it starts (and
// before it takes a slot), runs plain `node ...` argv without a shell, and never ends green after cmd.exe rejected a line.

/** cmd.exe's longest command line, and CreateProcess's (a start without a shell). */
const SHELL_LIMIT = 8191;
const PROCESS_LIMIT = 32767;

/**
 * Is this command line too long to start? null when it may start, else { code: 2, line } with one line naming the
 * length, the limit and the fix. Only Windows has a limit this low; elsewhere null.
 * @param {string} command the line as it is started (shell) or the joined argv (no shell)
 * @param {{ platform?: string, shell?: boolean }} [o]
 */
function lineCheck(command, { platform = process.platform, shell = true } = {}) {
  if (platform !== 'win32') return null;
  const length = String(command ?? '').length;
  const limit = shell ? SHELL_LIMIT : PROCESS_LIMIT;
  if (length <= limit) return null;
  const where = shell ? 'the cmd.exe limit' : 'the Windows command line limit';
  return {
    code: 2,
    line:
      `ravenseat heavy: the command line is ${length} characters, over ${where} of ${limit}, so nothing ran. ` +
      'Split the file list into calls of about 20 files each, or use a vitest name filter (npx vitest run -t <name>).',
  };
}

/**
 * How heavy starts the words after `--`: several words whose first is node run as argv without a shell ({ shell: false,
 * args } for node); anything else (one quoted line, npx, npm, vitest) goes through the shell, since on Windows the
 * .cmd shims of npx and npm need one.
 * @param {string[]} words
 */
function runPlan(words) {
  if (Array.isArray(words) && words.length > 1 && /^node(\.exe)?$/i.test(String(words[0]))) {
    return { shell: false, args: words.slice(1).map(String) };
  }
  return { shell: true };
}

/** Did cmd.exe reject the line itself (its first stderr line)? Such a run never counts as green. */
function shellRejected(stderrStart) {
  const first = String(stderrStart ?? '').replace(/^\s+/, '').split(/\r?\n/)[0];
  return /^(The syntax of the command is incorrect\.|The command line is too long\.)$/.test(first.trim());
}

// ---- TOKEN-16: a targeted run at once, with the short output -------------------------------------------------------
// A targeted vitest run (at most TARGETED_MAX test files) is not heavy (TSP-4), so a track ran it bare and got vitest's
// whole output (plans/tokenoptimalisering-arkitektur-2026-12-13.md L09: 29 direct results over 3,000 characters).
// `ravenseat heavy --now -- npx vitest run <files>` separates where it runs from how it is shown: it starts at once,
// with no slot of the machine queue (neither the normal nor the fast lane) and no place in line, and its output goes
// through outputTrim's short form like any heavy run. --now on any other line is refused before anything starts, so it
// never lets a heavy run past the queue.

/** Does `ravenseat heavy` get --now before its `--`? Words after `--` belong to the command. */
function nowFlag(args) {
  const list = Array.isArray(args) ? args.map(String) : [];
  const at = list.indexOf('--');
  return (at >= 0 ? list.slice(0, at) : list).includes('--now');
}

/**
 * Where heavy starts a run: { now: false } in the queue (no --now), { now: true, line } at once for a targeted run, or
 * { refused: { code: 2, line } } for --now on a line that is not one (nothing ran, no slot was taken).
 * @param {{ now: boolean, targeted: boolean, max?: number, stop?: string|null }} x targeted: the words after `--` are one
 *   targeted run (lib/gateQueue.js isTargetedRun with TARGETED_MAX: vitest run, jest, pytest, go test, cargo test, dotnet
 *   test or node --test with 1 to max targets, no chain, pipe or redirect); stop: what made it none (targetedStop)
 */
function nowPlan({ now, targeted, max = TARGETED_MAX, stop = null }) {
  if (!now) return { now: false };
  if (targeted) return { now: true, line: `DIRECT RUN (--now): a targeted run of at most ${max} test files starts at once, with the short output.` };
  return {
    refused: {
      code: 2,
      line:
        // cicd-RV94 L2: the same runners isTargetedRun accepts, not vitest alone.
        `ravenseat heavy --now: only a targeted vitest run (or jest, pytest, go test, cargo test, dotnet test or node --test) with 1 to ${max} ` +
        `test files, no pipe, chain or redirect, starts without a slot; this line is not one${stop ? ` (${stop})` : ''}, so nothing ran. Drop --now to run it in the machine queue.`,
    },
  };
}

module.exports = { MODES, TARGETED_MAX, modeOf, heavyMatch, answer, SHELL_LIMIT, PROCESS_LIMIT, lineCheck, runPlan, shellRejected, nowFlag, nowPlan };
