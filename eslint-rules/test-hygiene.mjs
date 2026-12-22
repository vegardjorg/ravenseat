// =============================================================
// eslint-rules/test-hygiene.mjs: test hygiene rules for tests/** (TEST-HYGIENE-BUGS-1, the full test audit of 18.12,
// plans/test-helflate-audit-2026-12-18.md part 5, rules 1, 2, 4, 5 and 6).
//
// Each rule closes a class the audit found in a real file:
//   - mkdtemp-cleanup: a temp folder made in a file that never removes one (autonomyMoveAsideRestore,
//     autonomyStaleLockTakeover and ghWrite left 20 folders per full run). A file with no remove call at all is the
//     sure case; a file that removes some folders but not this one needs data flow and is left to review.
//   - no-strip-node-options: NODE_OPTIONS blanked, deleted or filtered out of a child's environment drops the
//     hidden-window preload (lib/hideWindows.cjs), so every child opens a console window on Windows (outputTrim,
//     batchMergeAudit2). A file that must measure without it says so: /* node-options-ok: <reason> */ on the line or
//     the line before.
//   - no-top-level-env-write: a process.env write at the top of a file runs at collect time, also when -t filters out
//     every test, and then no afterAll gives it back (queueCapacity on the shared unit thread).
//   - env-restore-guard: `process.env.X = prev` where prev was read from process.env stores the string "undefined" when
//     the name was unset (secretScan). Restore with `if (prev === undefined) delete process.env.X; else ...`.
//   - fake-timers-restored: a file that calls useFakeTimers also calls useRealTimers (queueBoardTips).
//   - no-source-runif: runIf/skipIf on a source file's text turns a regression test off instead of red when the
//     source changes (guardLogHooks-e2e). A platform or tool check is fine.
//   - bare-pid-alive: process.kill(pid, 0) alone says "alive" for a reused pid and "dead" on EPERM; the .ts twin of
//     local/no-bare-pid-alive (the .ts tests have no parser here). Use lib/pidIdentity.js pidAlive or holderAlive.
// The rules read the text (the .ts tests are parsed by textParser, an empty program) through codeMask from
// no-spawn-in-unit-tests.mjs: comments, string insides and regex literals are blanked, positions kept, so a word in a
// comment or a string is never a hit. `allow` (per rule) lists repo paths a rule leaves alone: the baseline of files
// this task does not own, each to be fixed by its owner.
// =============================================================
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { codeMask, repoPath, textParser } from './no-spawn-in-unit-tests.mjs';

const ALLOW_SCHEMA = [{ type: 'object', properties: { allow: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }];

/** Is this file in the rule's allow list (repo paths)? */
function allowed(context) {
  const p = repoPath(context);
  return (context.options[0]?.allow ?? []).includes(p);
}

/** For each index of `mask`, the brace and parenthesis depth there (0 at the top of the file). Pure. */
export function depthsOf(mask) {
  const depth = new Int32Array(mask.length + 1);
  let d = 0;
  for (let i = 0; i < mask.length; i++) {
    depth[i] = d;
    const c = mask[i];
    if (c === '{' || c === '(' || c === '[') d++;
    else if ((c === '}' || c === ')' || c === ']') && d > 0) d--;
  }
  depth[mask.length] = d;
  return depth;
}

/** The index just past the parenthesis that closes the one at `open` in `mask`, or the text's end. Pure. */
function closeParen(mask, open) {
  let d = 0;
  for (let i = open; i < mask.length; i++) {
    if (mask[i] === '(') d++;
    else if (mask[i] === ')' && --d === 0) return i + 1;
  }
  return mask.length;
}

/** Reports the rule's one message (messageId `hit`) over [index, index + length). */
const report = (context, index, length, data = {}) => {
  const start = context.sourceCode.getLocFromIndex(index);
  const end = context.sourceCode.getLocFromIndex(index + length);
  context.report({ loc: { start, end }, messageId: 'hit', data });
};

/** A rule with one message that reads the masked text once per file: check(context, { text, mask }) reports. */
const textRule = (description, message, check) => ({
  meta: { type: 'problem', docs: { description }, schema: ALLOW_SCHEMA, messages: { hit: message } },
  create(context) {
    if (allowed(context)) return {};
    return {
      Program() {
        const text = context.sourceCode.text;
        check(context, { text, mask: codeMask(text) });
      },
    };
  },
});

// A remove call: fs.rmSync / rmdirSync / fs.rm / fs.promises.rm, or a shared clean-up that removes what it is handed
// (registerCleanup, onTestFinished, the helpers' trackTemp).
const CLEANUP = /\b(?:rmSync|rmdirSync|rm|rmdir|rimraf)\s*\(|\bregisterCleanup\b|\b(?:onTestFinished|trackTemp)\s*\(/;
const MKDTEMP = /\bmkdtemp(?:Sync)?\s*\(/g;
const mkdtempCleanup = textRule('A test file that makes a temp folder removes it again', 'This temp folder is never removed: this file has no rmSync (or other clean-up). Remove it in afterAll/after (or a finally), and give it an rs- prefix so the temp sweep (redteam/project.ts SWEEP_NAME) takes a folder a killed run leaves.', (context, { mask }) => {
  if (CLEANUP.test(mask)) return;
  for (const m of mask.matchAll(MKDTEMP)) report(context, m.index, m[0].length);
});

const NODE_OPTIONS_OK = /node-options-ok:\s*\S/;
// An empty value: '' "" `` (codeMask keeps an empty string as written), undefined or null, as a whole word.
const EMPTY = String.raw`(?:''|""|\`\`|undefined|null)(?![\w$])`;
// Read on the masked text with a quoted 'NODE_OPTIONS' key made a bare name (same length), so a key or an index in a
// string is code while the name in a comment, a longer string or a template's text is blank. \s spans line breaks: an
// object over several lines with no trailing comma is one match. Right after a `?` the name is a ternary's value
// (on ? 'NODE_OPTIONS' : undefined), never a key.
const STRIP = [
  new RegExp(String.raw`(?<![\w$.])(?<!\?\s*)NODE_OPTIONS\s*:\s*${EMPTY}(?=\s*(?:[,}]|$))`, 'g'), // { NODE_OPTIONS: '' }
  new RegExp(String.raw`(?<![\w$])NODE_OPTIONS\s*\]?\s*=(?!=)\s*${EMPTY}(?=[^\S\n]*(?:[;,)}\]\n]|$))`, 'g'), // env.NODE_OPTIONS = ''
  /\bdelete\s+[\w$.]+(?:\.\s*NODE_OPTIONS\b|\[\s*NODE_OPTIONS\s*\])/g, // delete env.NODE_OPTIONS, delete env['NODE_OPTIONS']
  /(?<![\w$.])NODE_OPTIONS(?:\s*:\s*[\w$]+)?\s*,\s*\.\.\.[\w$]+\s*\}\s*=(?!=)/g, // const { NODE_OPTIONS: _x, ...rest } = env
];
// /^(...|NODE_OPTIONS$)/.test(k) as a filter: a regex literal is blank in the mask, so it is read on the text and
// counts only when its `.test(` is code there (not in a comment or a string).
const STRIP_FILTER = /\/[^/\n]*\bNODE_OPTIONS\b[^/\n]*\/[a-z]*(\.test\()/g;
const QUOTED_KEY = /(['"])NODE_OPTIONS\1/g;

/** The [index, length] of each NODE_OPTIONS strip in `text` (code only, comments and strings skipped). Pure. */
export function nodeOptionsStrips(text) {
  const mask = codeMask(text.replace(QUOTED_KEY, ' NODE_OPTIONS '));
  const hits = new Map();
  for (const re of STRIP) for (const m of mask.matchAll(re)) if (!hits.has(m.index)) hits.set(m.index, m[0].length);
  for (const m of text.matchAll(STRIP_FILTER)) {
    const at = m.index + m[0].length - m[1].length;
    if (mask.slice(at, at + m[1].length) === m[1] && !hits.has(m.index)) hits.set(m.index, m[0].length);
  }
  return [...hits].sort((a, b) => a[0] - b[0]);
}

const noStripNodeOptions = textRule('A test keeps NODE_OPTIONS (the hidden-window preload) in a child environment', 'NODE_OPTIONS stripped from a child environment drops the hidden-window preload (lib/hideWindows.cjs): every child then opens a console window on Windows. Keep it (or pass the env through hiddenWindowsEnv); a file that must run without it says /* node-options-ok: <reason> */.', (context, { text }) => {
  const lines = text.split('\n');
  for (const [index, length] of nodeOptionsStrips(text)) {
    const row = context.sourceCode.getLocFromIndex(index).line - 1;
    if (NODE_OPTIONS_OK.test(lines[row] ?? '') || NODE_OPTIONS_OK.test(lines[row - 1] ?? '')) continue;
    report(context, index, length);
  }
});

// scripts/test-pools.mjs ENV_WRITE, global: a direct write (=, ||=, ??=, &&=), a delete, or Object.assign(process.env, ...).
const ENV_WRITE_G = /process\.env(?:\.[\w$]+|\[[^\]]*\])\s*(?:\|\||\?\?|&&)?=(?!=)|\bdelete\s+process\.env\b|Object\.assign\(\s*process\.env\b/g;
const noTopLevelEnvWrite = textRule('No process.env write at the top of a test file (collect time)', 'A process.env write at the top of a test file runs at collect time, also when -t filters out every test, and then no afterAll gives it back (a shared unit thread keeps it). Set it in beforeAll and give it back in afterAll, or use vi.stubEnv.', (context, { mask }) => {
  const depth = depthsOf(mask);
  for (const m of mask.matchAll(ENV_WRITE_G)) if (depth[m.index] === 0) report(context, m.index, m[0].length);
});

const RESTORE = /process\.env(?:\.([\w$]+)|\[[^\]]*\])\s*=(?!=)\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(?=[;\n)}])/g;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const envRestoreGuard = textRule('A saved process.env value is restored with a delete when it was unset', '{{rhs}} may be undefined (the name was unset), and assigning it stores the string "undefined". Restore with: if ({{rhs}} === undefined) delete process.env.<name>; else process.env.<name> = {{rhs}};', (context, { mask }) => {
  for (const m of mask.matchAll(RESTORE)) {
    const rhs = m[2];
    // A literal undefined is its own bug class (no-undef-like), and a copy of another env name is a live value.
    if (rhs === 'undefined' || rhs.startsWith('process.')) continue;
    const last = rhs.split('.').at(-1);
    // Only a value read from process.env before (const prev = process.env.X, { env: process.env.X }, and with a TS type:
    // const prev: string | undefined = process.env.X).
    if (!new RegExp(`\\b${esc(last)}\\s*(?::[^=;\\n]*)?[:=]\\s*process\\.env\\b`).test(mask)) continue;
    const before = mask.slice(Math.max(0, m.index - 200), m.index);
    if (/\belse\s*\{?\s*$/.test(before)) continue;
    const r = esc(rhs);
    if (new RegExp(`${r}\\s*[!=]==?\\s*(?:undefined|null)|(?:undefined|null)\\s*[!=]==?\\s*${r}|typeof\\s+${r}`).test(before)) continue;
    report(context, m.index, m[0].length, { rhs });
  }
});

const fakeTimersRestored = textRule('A test file that fakes timers puts the real ones back', 'useFakeTimers without useRealTimers in this file: the fake timers stay on for whatever runs next in the worker. Call vi.useRealTimers() in afterEach or afterAll.', (context, { mask }) => {
  if (/\buseRealTimers\s*\(/.test(mask)) return;
  const m = /\buseFakeTimers\s*\(/.exec(mask);
  if (m) report(context, m.index, m[0].length);
});

const RUNIF = /\b(?:runIf|skipIf)\s*\(/g;
const noSourceRunIf = textRule('runIf/skipIf never reads a source file', 'runIf/skipIf on a source file\'s text: when the source changes, the test switches itself off instead of going red. Run the test always (a platform or tool check is fine); a test that waits for wiring is it.todo, never a silent skip.', (context, { mask }) => {
  // Names bound to a file's text: const src = fs.readFileSync(...), also through a call on it (.toString()).
  const sourceNames = [...mask.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[^;\n]*\breadFileSync\s*\(/g)].map((m) => m[1]);
  for (const m of mask.matchAll(RUNIF)) {
    const open = m.index + m[0].length - 1;
    const arg = mask.slice(open, closeParen(mask, open));
    const reads = /\breadFileSync\s*\(/.test(arg) || sourceNames.some((n) => new RegExp(`(?<![\\w$.])${esc(n)}\\b`).test(arg));
    if (reads) report(context, m.index, m[0].length + arg.length - 1);
  }
});

// The pid argument may hold one call level without a comma, such as Number(p) or holder.pid.
const BARE_PID = /\bprocess\.kill\(\s*(?:[^,()]|\([^()]*\))+,\s*0\s*\)/g;
const barePidAlive = textRule('Liveness of a pid is judged in lib/pidIdentity.js, not with a bare process.kill(pid, 0)', 'process.kill(pid, 0) says "alive" for a reused pid and "dead" on EPERM (GL-2): use lib/pidIdentity.js pidAlive, or holderAlive with the start time, and wrap a clean-up kill in try/catch.', (context, { mask }) => {
  for (const m of mask.matchAll(BARE_PID)) report(context, m.index, m[0].length);
});

// ESLint keys its cache on the plugin's name@version: a hash of this file, so `eslint --cache` drops old results.
const VERSION = `0.0.0-${crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex').slice(0, 12)}`;

export const rules = {
  'mkdtemp-cleanup': mkdtempCleanup,
  'no-strip-node-options': noStripNodeOptions,
  'no-top-level-env-write': noTopLevelEnvWrite,
  'env-restore-guard': envRestoreGuard,
  'fake-timers-restored': fakeTimersRestored,
  'no-source-runif': noSourceRunIf,
  'bare-pid-alive': barePidAlive,
};
export const plugin = { meta: { name: 'test-hygiene', version: VERSION }, rules };

/**
 * The baseline: files this task does not own that a rule hits today (18.12), each left to its owner. A path here is
 * skipped by that rule only; the list only shrinks.
 */
const E2E = 'tests/orchestrator/__tests__';
const LIB = 'tests/orchestrator/lib/__tests__';
export const BASELINE = {
  // queue- folders the temp sweep takes after a day, but never removed by the file itself.
  'mkdtemp-cleanup': [`${E2E}/flakyRecheck-e2e.test.ts`, `${E2E}/gateEvidenceRunFiles.test.ts`, `${E2E}/gateLeaseFlow.test.ts`, `${E2E}/gateQueueLaneFlow.test.ts`],
  // hookQueueRead and hookWeight measure require.cache without the preload on purpose (audit 1.5: no grandchildren);
  // todoQuietInTap hands an empty NODE_OPTIONS to the function under test as its input. Each wants its marker comment.
  'no-strip-node-options': ['tests/guards/todoQuietInTap.test.mjs', `${LIB}/hookQueueRead.test.ts`, `${LIB}/hookWeight.test.ts`],
  'no-top-level-env-write': [`${LIB}/queueCloud.test.ts`, `${LIB}/queueCloudTracks.test.ts`, `${LIB}/queueIndex.test.ts`, `${LIB}/queuePlan.test.ts`],
  'env-restore-guard': [],
  'fake-timers-restored': [],
  'no-source-runif': [],
  // pidIdentity.test.ts tests the one bare check itself; the other three are the audit's 1.4 sites.
  'bare-pid-alive': [`${LIB}/pidIdentity.test.ts`, `${E2E}/receiveChecks.test.ts`, `${E2E}/redteam/project.ts`, `${LIB}/runOnceTimeout.test.ts`],
};

const TESTS = 'tests/**/*.{ts,js,mjs,cjs}';
/** The flat-config blocks for eslint.config.js: the rules over every test file, the .ts ones read as text. */
export const configs = [
  { ignores: ['!tests/**/*.ts'] },
  { files: ['tests/**/*.ts'], languageOptions: { parser: textParser } },
  {
    files: [TESTS],
    plugins: { 'test-hygiene': plugin },
    rules: Object.fromEntries(
      Object.keys(rules)
        .filter((r) => r !== 'bare-pid-alive')
        .map((r) => [`test-hygiene/${r}`, ['error', { allow: BASELINE[r] }]]),
    ),
  },
  // The parsed tests get local/no-bare-pid-alive (eslint.config.js); the .ts tests, which have no parser, this twin.
  {
    files: ['tests/**/*.ts'],
    plugins: { 'test-hygiene': plugin },
    rules: { 'test-hygiene/bare-pid-alive': ['error', { allow: BASELINE['bare-pid-alive'] }] },
  },
];
