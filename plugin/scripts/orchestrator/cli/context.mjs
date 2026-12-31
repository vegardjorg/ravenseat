// =============================================================
// cli/context.mjs: the shared state of the queue CLI (queue.mjs and the command modules in cli/).
//
// The libraries (L = lib/queueLogic.js and the other one- and two-letter aliases), the project settings (CONFIG, BASE,
// the migration flow), the paths (the data folder, queue.json, the lock, the cursor, the plan register), the parsed
// arguments (a, command, val, values, positional) and the helpers every command uses: git, read, write, edit and
// editLogged under the file lock (the owner token and the takeover rule: lib/queueLock.js), die (releases the lock), the
// orchestrator cursor and the auto-accept of proposals.
// It imports no other cli/ module, so the command modules can all import it without a cycle. `require` is made
// relative to queue.mjs, so `require('./lib/...')` means the same in every module as it did in the single file.
//
// Why a module: queue.mjs was one file of about 6,300 lines. It is now a thin entry point (the usage comment and the
// dispatch on the command word) plus the modules in cli/. The code was moved as it was: same output, exit codes and files.
//
// Used by: queue.mjs and every module in cli/.
// Tested in: every test that spawns queue.mjs (tests/orchestrator/lib/__tests__/ and __tests__/).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Relative to queue.mjs (one folder up), so require('./lib/...') resolves as it did in the single file.
export const require = createRequire(new URL('../queue.mjs', import.meta.url));
/**
 * A library loaded on first use (SPD-5, audit NEW-S4). Every spawn of queue.mjs loads this file, and loading all the
 * libraries up front cost each command the ones it never touches (queuePlan.js alone is about 3,400 lines). The alias
 * is a Proxy that requires the module at its first property access and then forwards everything to it, so `L.fn()`,
 * `{ ...L }`, `'x' in L` and `Object.keys(L)` behave as before. The require path stays a static string inside the
 * arrow, so scripts/test-changed.mjs still follows it. A module that fails to load now fails at first use, not here.
 */
function lazy(load) {
  let mod;
  const real = () => (mod ??= load());
  return new Proxy(
    {},
    {
      get: (_, k) => Reflect.get(real(), k),
      set: (_, k, v) => Reflect.set(real(), k, v),
      has: (_, k) => Reflect.has(real(), k),
      ownKeys: () => Reflect.ownKeys(real()),
      // configurable: a non-configurable answer for a key the empty target lacks would break the Proxy invariants.
      getOwnPropertyDescriptor: (_, k) => {
        const d = Reflect.getOwnPropertyDescriptor(real(), k);
        return d && { ...d, configurable: true };
      },
      defineProperty: (_, k, d) => Reflect.defineProperty(real(), k, d),
      deleteProperty: (_, k) => Reflect.deleteProperty(real(), k),
      getPrototypeOf: () => Reflect.getPrototypeOf(real()),
    },
  );
}
export const L = lazy(() => require('./lib/queueLogic.js'));
export const KV = lazy(() => require('./lib/contextGuard.js'));
export const TK = lazy(() => require('./lib/timeCost.js'));
export const G = lazy(() => require('./lib/queueGit.js'));
export const D = lazy(() => require('./lib/queueDiagnose.js'));
export const P = lazy(() => require('./lib/queuePlan.js'));
export const S = lazy(() => require('./lib/queueStatistics.js'));
export const CH = lazy(() => require('./lib/queueCapacity.js'));
// Eager: CONFIG below needs it at once.
export const KK = require('./lib/queueConfig.js');
export const HELP = lazy(() => require('./lib/queueHelpers.js'));
export const HO = lazy(() => require('./lib/queueHandover.js'));
export const F = lazy(() => require('./lib/queueFollow.js'));
// The forecast (`forecast`) and auto-accept of proposals (`proposals`, add, orchestrator pulse).
export const FC = lazy(() => require('./lib/queueForecast.js'));
export const PR = lazy(() => require('./lib/queueProposals.js'));
const MG = lazy(() => require('./lib/mergeGuard.js'));
// The owner of the lock in withLock: the token, the takeover rule and the atomic takeover.
const QL = lazy(() => require('./lib/queueLock.js'));
// The safe write of queue.json (queue.json.prev and the rename retry) and the recovery hint.
export const SF = lazy(() => require('./lib/stateFile.js'));
// The storage layer (lib/store/: the family register, FileBackend and the Store). New state files are registered in
// lib/store/families.js and written through it.
export const FB = lazy(() => require('./lib/store/fileBackend.js'));
export const ST = lazy(() => require('./lib/store/index.js'));
// The optional `fixes` field: the task(s) a fix task fixes (add, edit, info, state).
export const FX = lazy(() => require('./lib/fixLinks.js'));
// Calibrated cost estimates (~$ in show, next, fill, info, state), `calibrate`, and USD per merged change (`cost`).
export const CE = lazy(() => require('./lib/costEstimate.js'));
// Lite mode ("mode": "lite"): quick add with only a title, no small-task guard or batch queue on add, `ravenseat mode`.
export const LM = lazy(() => require('./lib/liteMode.js'));
// Load-aware slots: the measurement (free memory, optional CPU) for the load guard and the adaptive slot count.
export const LS = lazy(() => require('./lib/loadSlots.js'));
// The project's settings (queue.config.json merged with the defaults in lib/queueConfig.js).
export const CONFIG = KK.config();
// queue.config.json exists but does not parse: stop instead of running on the defaults (H3). `doctor` still runs (it
// names the error with a fix hint) and so does `help`.
if (!['doctor', 'help', '--help', '-h'].includes(process.argv[2])) KK.stopIfConfigUnreadable(CONFIG);
// The integration branch everything is merged into (often main), the remote and the branch prefix for queue tasks.
export const BASE = CONFIG.baseBranch;
export const REMOTE = CONFIG.remote;
/** What a track starts from and is measured against: BASE, or the remote's base with merge.deliver pull-request (lib/pullRequest.js). */
export const TRACK_BASE = require('./lib/pullRequest.js').trackBaseOf(CONFIG);
export const PREFIX = CONFIG.branchPrefix ?? 'queue/';
/** Branch for a queue task: <branchPrefix><id>. */
export const branchFor = (id) => `${PREFIX}${id}`;
// The optional migration flow (folder null = off: no number blocks and no push in merge).
export const MIGR = CONFIG.migrations ?? { folder: null };
// The folder of the orchestrator scripts. Sibling scripts are started from here, not from the project, because in a
// plugin install the scripts live outside the project.
export const HERE = path.dirname(fileURLToPath(new URL('../queue.mjs', import.meta.url)));
// ROOT = the tree we run in (a worktree for a track); MAIN_TREE = the main tree, where the queue ALWAYS lives, otherwise
// each track would get its own empty queue. Both come from lib/projectRoot.js. QUEUE_FOLDER overrides (tests).
export const { tree: ROOT, main: MAIN_TREE } = require('./lib/projectRoot.js').roots();
// The command to write in hints: `ravenseat` (plugin) or `node scripts/orchestrator/ravenseat.mjs` (vendored install).
export const CLI = require('./lib/projectRoot.js').cliCommand();
export const FOLDER = KK.dataFolder();
export const FILE = path.join(FOLDER, 'queue.json');
export const LOCK = path.join(FOLDER, '.lockState');
// The "Follow up" entries (queue.mjs follow; the rules in lib/queueFollow.js) and their reports.
export const FOLLOW_FILE = path.join(FOLDER, 'follow.json');
export const FOLLOW_REPORTS = path.join(FOLDER, 'follow');
// The time log with the usage per agent (hook-time.mjs writes it). QUEUE_TIME_LOG overrides (tests).
export const TIME_LOG = KK.timeLog();
// The repo the queue branches are counted in (pick, release, show). QUEUE_GIT overrides (smoke test against a temporary repo).
export const GIT_ROOT = process.env.QUEUE_GIT ?? MAIN_TREE;
const AA_READ = require('./lib/approvalAsk.js');
const OWNER_SAID = AA_READ.ownerSaidSplit(process.argv.slice(2));
// PLUGIN-ACT-1: a command that comes from a plugin, or says it does, is judged first (lib/pluginActions.js): its powers, the
// limit, and hook:<plugin> as the one who did it. Any other command costs one look at a variable and the arguments.
const FROM_PLUGIN =
  path.basename(process.argv[1] ?? '') === 'queue.mjs' && (process.env.RAVENSEAT_PLUGIN || OWNER_SAID.args.some((x) => /^(--by=)?\s*hook:/i.test(x)))
    ? require('./lib/pluginActions.js').atCli({ args: OWNER_SAID.args, root: ROOT, main: MAIN_TREE, folder: FOLDER, hooks: CONFIG.hooks })
    : null;
/** hook:<plugin> when a plugin runs this command, else null. PLUGIN_STEP: it is a step of such a command (a merge's own add). */
export const PLUGIN_BY = FROM_PLUGIN?.by ?? null;
export const PLUGIN_STEP = FROM_PLUGIN?.step === true;
if (OWNER_SAID.said && !PLUGIN_BY) process.env.RAVENSEAT_OWNER_SAID = OWNER_SAID.said;
export const a = FROM_PLUGIN?.args ?? OWNER_SAID.args;
export const command = a[0];
export const val = (name) => {
  const i = a.indexOf(name);
  return i >= 0 ? a[i + 1] : name === '--by' && PLUGIN_BY ? PLUGIN_BY : undefined;
};
// All the values after a flag, up to the next flag (`--prefix A- B-`); the flag can also be repeated. The reader is
// shared with the guard (lib/approvalAsk.js cliValues, AUD-B3-2), so it checks every file the command adds.
export const values = (name) => AA_READ.cliValues(a, name);
// The positional arguments after the command, without flags and flag values (the flags with a value are listed in `withValue`).
export const positional = (from, withValue = []) =>
  a.slice(from).filter((x, i, arr) => !x.startsWith('--') && !withValue.includes(arr[i - 1]));
// Width of the terminal (narrow window: shorter titles). Outside a terminal (a pipe, a log, the Bash tool of an agent)
// nothing is cut: there is no window to fit, and a cut line can lose the command the reader was told to run.
export const WIDTH = process.stdout.isTTY ? Math.max(60, Math.min(process.stdout.columns || 110, 160)) : Infinity;
export const cut = (s, n) => {
  const t = String(s ?? '');
  return n <= 1 ? '' : t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
// ---- Git (the queue branches) --------------------------------------------------------------------------------
// core.quotepath=off: a path with non-ASCII characters comes out as it is, not quoted (review 2026-11-11, S1).
// A path question (rev-parse --git-dir, --git-path MERGE_HEAD, ...) is asked once per process (lib/gitFacts.js), and a
// layout command (worktree, checkout, switch, a config write) run through here forgets those answers.
const GF = lazy(() => require('./lib/gitFacts.js'));
/** The cap of one git() call, and of the small probes below (check-ignore, rev-parse). */
const GIT_TIMEOUT_MS = 600_000;
const PROBE_TIMEOUT_MS = 30_000;
export function git(args) {
  return GF.run(GIT_ROOT, args, (list) => {
    try {
      return execFileSync('git', ['-c', 'core.quotepath=off', ...list], {
        cwd: GIT_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        // The large buffer lib/queueGit.js uses: the 1 MB default turned a long log into null (ARK-1 T2).
        maxBuffer: 256 * 1024 * 1024,
        // B7-BOM-SETUP-SAFETY: no console window per call on Windows, and a hung git (a credential prompt, a lock) ends.
        // Wide, since a worktree add on a large repo runs through here too.
        windowsHide: true,
        timeout: GIT_TIMEOUT_MS,
      }).trim();
    } catch {
      return null;
    }
  });
}
/** The count `git rev-list --count` printed, or null when git could not count: never 0, which reads as an empty delivery. Pure. */
export const commitCount = (text) => (/^\d+$/.test(String(text ?? '').trim()) ? Number(text) : null);
/** A branchInfo count as text: "2 commit(s)", or "commits not counted" for null. Pure. */
export const commitsText = (n) => (n == null ? 'commits not counted' : `${n} commit(s)`);
/** Does the branch exist, how many commits is it ahead of baseBranch (null: git could not count), and when was the last one? */
export function branchInfo(branch) {
  if (git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) == null)
    return { exists: false, commits: 0, lastCommit: null };
  const commits = commitCount(git(['rev-list', '--count', `${TRACK_BASE}..${branch}`]));
  const lastCommit = commits > 0 ? git(['log', '-1', '--format=%cI', branch]) : null;
  return { exists: true, commits, lastCommit };
}
/** The shared mission path rule (lib/missionPath.js, MISSION-PATH-1): root, link and name guards, as on the board. */
function missionPathOf(o) {
  return require('./lib/missionPath.js').resolveMissionPath(o?.mission, { roots: [ROOT, MAIN_TREE], dataFolder: FOLDER });
}
/**
 * The mission file (absolute real path) when `mission` is a path the shared rule allows and that exists in the worktree
 * or the main tree, otherwise null. A refused path (outside the project, a link, a hidden or secret name) is null too.
 */
export function missionFile(o) {
  return missionPathOf(o)?.file ?? null;
}
/** The mission text of a task to be packed: the file (worktree or main tree), otherwise the text in the queue file. */
export function readMission(o) {
  const s = String(o.mission ?? '');
  const found = missionPathOf(o);
  if (found?.file) return { text: fs.readFileSync(found.file, 'utf8'), path: s };
  // A refused path is never read: it stays plain mission text (MISSION-PATH-1).
  if (found?.refused) return { text: s, path: null };
  if (!s.includes('\n') && /\.md$/i.test(s.trim()))
    return { error: `${o.id}: could not find the mission file ${s}` };
  return { text: s, path: null };
}
/**
 * The checks before a task starts (PS-1..3, lib/startChecks.js) for `add`, `start` and `fill`: WARNING lines only, never
 * a stop. The mission is read from its file first, so the file's own path is not taken for a path the mission names.
 * A path "exists" when it is in the tree we run in or in the main tree. `skip`: paths another line already names.
 */
/** The exists / ignored probes the start checks read paths with (OWN-ADDQ at add uses the same; audit 11.12). */
export function pathProbes() {
  const roots = [...new Set([ROOT, MAIN_TREE, GIT_ROOT])];
  const exists = (p) => roots.some((r) => fs.existsSync(path.resolve(r, p)));
  const ignored = (p) => roots.some((r) => { try { execFileSync('git', ['check-ignore', '-q', '--', p], { cwd: r, stdio: 'ignore', windowsHide: true, timeout: PROBE_TIMEOUT_MS }); return true; } catch { return false; } });
  return { exists, ignored };
}

export function startCheckLines(o, { skip = [] } = {}) {
  const SC = require('./lib/startChecks.js');
  const m = o?.mission == null ? { text: '' } : readMission(o);
  const { exists, ignored } = pathProbes();
  const roots = [...new Set([ROOT, MAIN_TREE, GIT_ROOT])];
  // FB-1 #76: the task's own mission file is never a path it should own, also when its text names itself (a source
  // line): skipped as the field says it and relative to each root. Friction: none, it only drops a WARNING.
  const own = [];
  if (m.path) {
    own.push(m.path);
    const file = missionFile(o);
    if (file) for (const r of roots) own.push(path.relative(r, file).replace(/\\/g, '/'));
  }
  return SC.warningLines(
    { ...o, mission: m.text ?? '' },
    { config: CONFIG, exists, ignored, skip: [...skip, ...own], ravenseat: CLI, lite: LM.isLite(CONFIG) },
  );
}
/** The `mission` field for a new mission file: relative to the main tree (<dataFolder>/mission/<id>.md), otherwise absolute. */
export function missionRef(file) {
  const rel = path.relative(MAIN_TREE, file);
  return (rel.startsWith('..') || path.isAbsolute(rel) ? file : rel).replace(/\\/g, '/');
}
// A long inline mission (over 16000 characters) moves out of queue.json (roadmap 2c3, lib/missionInline.js).
const MI = lazy(() => require('./lib/missionInline.js'));
/**
 * Moves the task's inline mission to <dataFolder>/mission/<id>.md when it is longer than MI.inlineMax(), and
 * stores the path in `o.mission` (the same form as the board and batch pack, via missionRef). Call it under the queue
 * lock, after the command's own checks have passed, so a refused add or edit writes no file.
 *
 * Never overwrites a file: one with the same text is reused, one with other text keeps its text and the mission goes
 * to <id>+2.md (lib/missionInline.js chooseFile). If the queue write fails afterwards, the file stays behind; the next
 * try finds the same text and reuses it, so a retry makes no second copy.
 * @param {object} o the task (changed in place)
 * @returns {null | { id: string, path: string, kb: number, chars: number, renamed: boolean, reused: boolean, taken: string }}
 *   null when nothing moved; otherwise the facts for the NOTE line (missionMovedLine) and the JSON answers (missionMovedJson)
 */
export function moveLongMission(o) {
  const max = MI.inlineMax();
  if (!o || !MI.needsMove(o.mission, max)) return null;
  const text = o.mission;
  const dir = path.join(FOLDER, 'mission');
  const pick = MI.chooseFile(dir, o.id, text);
  if (pick.error) die(`Nothing changed: ${o.id}: the mission is longer than ${max} characters, and ${pick.error}`);
  if (!pick.reused) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      // 'wx': fails rather than overwrite, should a file appear between the check and the write.
      fs.writeFileSync(pick.file, text, { flag: 'wx' });
    } catch (e) {
      die(`Nothing changed: ${o.id}: could not write the mission file ${pick.file} (${e?.code ?? e?.message ?? e}).`);
    }
  }
  const ref = missionRef(pick.file);
  o.mission = ref;
  return {
    id: o.id,
    path: ref,
    kb: MI.sizeKb(text),
    chars: text.length,
    renamed: pick.renamed,
    reused: pick.reused,
    taken: missionRef(path.join(dir, `${o.id}.md`)),
  };
}
/** The NOTE line for a moved mission (text output only). */
export const missionMovedLine = (m) => MI.noteLine(m);
/** The moved missions as the --json / --answer-json answers carry them (without the text-only `taken`). */
export const missionMovedJson = (list) =>
  list.map(({ id, path: p, kb, chars, renamed, reused }) => ({ id, path: p, kb, chars, renamed, reused }));
// ---- Work outside the queue and the orchestrator cursor ------------------------------------------------
// Read-only, with --no-optional-locks (queueGit.js): a scan never takes index.lock from a session that is committing.
// Made at its first call, so a command that never reads git does not load lib/queueGit.js.
let gitReader = null;
export const gitRead = (args) => (gitReader ??= G.makeGit(GIT_ROOT))(args);
/** The paths `git status` shows in the main tree. If they cannot be read, that is reported, and nothing is skipped. */
export function uncommittedPaths() {
  const u = G.readUncommitted(gitRead);
  if (u == null) {
    console.error(
      'WARNING: could not read git status in the main tree; uncommitted files are not checked.',
    );
    return [];
  }
  return u.map((x) => x.path);
}
// The cursor for "orchestrator active" lives next to the queue file (gitignored), as a file of its own.
export const CURSOR = path.join(FOLDER, 'orchestrator.json');
export function readCursor() {
  try {
    return JSON.parse(fs.readFileSync(CURSOR, 'utf8'));
  } catch {
    return null;
  }
}
const sayOnStderr = (line) => console.error(line);
const refusalSaidTo = new WeakSet(); // the refusal line below, once per command to each `say`
const pushWarningSaidTo = new WeakSet(); // the same for the push stop's warning
/**
 * The one line for a chat that takes the live marker from another chat, else null. Chats are told apart by the marker's
 * session name: one that gives no name goes on under the recorded name, so nothing is said for it.
 * @param {object|null} previous the marker before  @param {{ session: string }} m the marker now
 */
export function markTakenLine(previous, m, now = Date.now()) {
  const was = L.orchestratorStatus(previous, now);
  if (!was.active || !was.session || was.session === m.session) return null;
  return (
    `NOTE: another chat, ${JSON.stringify(was.session)}, ran the queue ${L.ageText(Math.max(0, was.age_ms))} ago; this chat (${JSON.stringify(m.session)}) has it now. ` +
    'If that chat is still open, let only one of them run the queue: a message can be shown in the wrong one.'
  );
}
/**
 * Updates the cursor (session name: --session, otherwise QUEUE_SESSION, otherwise the previous). An error never stops the
 * queue. HN-1 (owner 18.12): it also records the host client (`host`: --host, otherwise RAVENSEAT_HOST, otherwise the
 * previous while the same session keeps the cursor, otherwise the client above the command or the default; lib/clients/index.js cursorHost), which
 * currentHost() reads. A client that cannot host, or a claim to be Claude Code from under another client (HOST-ID-1), is
 * refused: the cursor is not written (null). With `strict` the error is thrown, so `orchestrator pulse` stops on it; any
 * other command says it in one line on stderr (its --json answer stays clean) and goes on with the recorded host.
 * `above`: the lookup of the programs above this command (default: the machine's process list; tests). `say`: takes that
 * line, and the one for a marker taken from another chat (markTakenLine).
 */
export function pulseCursor(event, { strict = false, above = null, say = sayOnStderr } = {}) {
  if (process.env.QUEUE_TICK === 'run-once') return null; // STALL-1: a run --once tick's steps are not the orchestrator's pulse
  const previous = readCursor();
  let m;
  try {
    m = L.newCursor(previous, { session: val('--session') ?? process.env.QUEUE_SESSION, event });
    const live = previous != null && L.orchestratorStatus(previous).active;
    const sameSession = live && previous.session === m.session;
    m.host = require('./lib/clients/index.js').cursorHost({ flag: val('--host'), previous, sameSession, live, above });
  } catch (e) {
    if (strict) throw e;
    if (!refusalSaidTo.has(say)) say(`NOTE: the orchestrator marker is unchanged (host ${previous?.host ?? 'not recorded'}): ${e?.message ?? e}`);
    refusalSaidTo.add(say);
    return null;
  }
  try {
    fs.mkdirSync(FOLDER, { recursive: true });
    require('./lib/store/fileBackend.js').writeText(CURSOR, JSON.stringify(m, null, 2) + '\n', { mkdir: false });
  } catch {
    return null;
  }
  // On stderr, so a --json answer stays clean. The marker now has this chat's name, so its next command says nothing.
  const taken = markTakenLine(previous, m);
  if (taken) say(taken);
  // HOST-PUSH-1: any command that records another client puts git's push stop in place, and one that records Claude Code
  // after it takes it away (lib/agentPushBlock.js). `orchestrator pulse` (strict) does it itself and prints the warning. Also
  // with no host recorded before, as after "orchestrator stop": a marker left then would name the wrong last host.
  const claude = require('./lib/clients/index.js').clientIds()[0];
  if (!strict && (m.host !== claude || previous?.host !== claude)) {
    const warning = require('./lib/agentPushBlock.js').syncHost(GIT_ROOT, m.host, CURSOR, { above });
    if (warning && !pushWarningSaidTo.has(say)) say(warning);
    if (warning) pushWarningSaidTo.add(say);
  }
  return m;
}
/** Prints the warning for `start`/`pick` when the owned files have changed outside the queue since the task was added. */
export function writeExternalWarning(o) {
  const v = G.externalForTasks(gitRead, [o], { all: read().tasks }).get(o.id);
  if (!v) return;
  if (v.collisions.length) {
    console.log(
      `WARNING: ${v.collisions.length} change(s) in the owned files outside the queue since ${o.id} was added. ` +
        'The track file gets the warning (ravenseat trackFile), so the track reads the diff before it builds:',
    );
    for (const k of v.collisions.slice(0, 5))
      console.log(`  ${L.collisionText(k, { withId: false })}`);
    if (v.collisions.length > 5)
      console.log(`  ... and ${v.collisions.length - 5} more (ravenseat external --all)`);
  }
  if (v.mentioned.length)
    console.log(
      `NOTE: commits outside the queue mention ${o.id}; is it already completed? (ravenseat external accept ${o.id} <sha>): ` +
        v.mentioned
          .slice(0, 3)
          .map((c) => `${c.summary} "${c.subject.slice(0, 50)}"`)
          .join(', '),
    );
}
// The token of the lock this process holds (null: none). Set by withLock, cleared by releaseLock.
let held = null;
let releaseOnExit = false;
/** Gives the lock back if this process still owns it. A lock another process has taken is left alone (lib/queueLock.js). */
function releaseLock() {
  if (!held) return;
  const me = held;
  held = null;
  QL.release(LOCK, me);
}
// Always false, on purpose. Command modules (planShared, projects, taskEdit) have `if (hasLock) fs.rmSync(LOCK, ...)`
// before their process.exit on a --json error. That removal has no owner check, so it must never run: the 'exit' handler
// withLock registers does the release, with the check, for those exits and every other one. They can drop the line.
export const hasLock = false;
// process.exit skips finally blocks: the 'exit' handler releases the lock, otherwise it would stop all other calls
// (e.g. "cannot be started" inside the lock would otherwise block the queue). A lost lock is not removed.
export const die = (message, code = 1) => {
  console.error(message);
  releaseLock();
  process.exit(code);
};
/**
 * The id in the queue branch this worktree is on (<branchPrefix><id>), or null: the main tree, another branch, or no git.
 * This is how the queue knows that a command comes from a track, and which one, without taking the track's word for it.
 */
export function queueBranchId() {
  if (ROOT === MAIN_TREE) return null;
  try {
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: PROBE_TIMEOUT_MS }).trim();
    return branch.startsWith(PREFIX) && branch !== PREFIX ? branch.slice(PREFIX.length) : null;
  } catch {
    return null;
  }
}

// ---- Lock and storage --------------------------------------------------------------------------------------
// The store for the families written with the queue (lib/store/index.js transaction, step 7): it uses the queue lock
// this process holds (outerLocks) instead of waiting on itself. store.journalRecover: auto finishes a commit that stopped
// part way, report only says so (and write() then stops instead of writing past it).
// Opened at first use (like the libraries above), so a command that takes no lock does not load lib/store/.
const QUEUE_STORE = lazy(() => ST.openStore({ folder: FOLDER, outerLocks: { queue: () => held }, journalRecover: CONFIG.store?.journalRecover }));
/** The families the queue lock covers (a journal on them is finished as soon as the lock is held, before any read). */
const queueLockFamilies = () => ST.families.all().filter((f) => f.lock === 'queue').map((f) => f.name);
/**
 * Right after the queue lock is taken: a store commit on the queue's families that stopped part way is finished first,
 * so this command reads what that commit wrote, never the half state (and never writes over it). Never stops the command.
 */
function finishStoppedCommits() {
  try {
    if (CONFIG.store?.journalRecover === 'report') return; // the transaction says so; doctor --fix finishes it
    const r = QUEUE_STORE.recover(queueLockFamilies());
    for (const x of r.results) {
      const what = `journal ${x.id} (${(x.families ?? []).join(', ')})`;
      if (x.outcome === 'failed')
        console.error(`WARNING: a store commit that stopped part way could not be finished (${x.reason}): ${what}. It is kept; ${CLI} doctor shows it.`);
      else console.error(`NOTE: finished a store commit that stopped part way (${x.outcome === 'back' ? 'put back the state before it' : 'completed'}): ${what}.`);
    }
  } catch (e) {
    console.error(`WARNING: the store journal could not be checked (${e?.message ?? e}).`);
  }
}
/**
 * Right after finishStoppedCommits: a journal on the queue's families that is still open (store.journalRecover report,
 * or a recovery that did not get through) stops the command BEFORE its work runs (fix round jrn-r2, L1), with the same
 * ESTOREJOURNAL line as write(). write() keeps its own check as a second net. A journal nothing can finish any more
 * (failed) lets the command go on. Only the check itself failing lets it go on too, with a warning.
 */
function refuseOpenJournal() {
  try {
    QUEUE_STORE.refuseOpen(queueLockFamilies());
  } catch (e) {
    if (e?.code === 'ESTOREJOURNAL') die(e.message.replace(/\bravenseat (?=doctor)/g, `${CLI} `));
    console.error(`WARNING: the store journal could not be checked (${e?.message ?? e}).`);
  }
}
export function withLock(fn) {
  fs.mkdirSync(FOLDER, { recursive: true });
  const got = QL.acquire(LOCK, { waitMs: QL.waitMsFrom(process.env.QUEUE_LOCK_WAIT_MS) });
  if (!got.ok) die(QL.heldMessage({ folder: FOLDER, ravenseat: CLI, ...got }));
  held = got.me;
  if (!releaseOnExit) {
    releaseOnExit = true;
    process.on('exit', releaseLock);
  }
  finishStoppedCommits();
  refuseOpenJournal();
  try {
    return fn();
  } finally {
    if (held && !QL.isHeld(LOCK, held))
      console.error(`WARNING: this command lost the lock on ${FOLDER} while it ran; the lock was left to its new holder.`);
    releaseLock();
  }
}
/**
 * Runs fn under the queue lock: the one this process holds already (withLock is not re-entrant), or a new take through
 * withLock, which finishes a stopped store commit first. For a check that must read what such a commit wrote.
 */
export function underLock(fn) {
  return held ? fn() : withLock(fn);
}
/**
 * Stops the command if it holds the lock no more (taken over, or released with ravenseat unlock): it must not publish.
 * The gap between this check and the rename: on one machine it is closed by the rule in lib/queueLock.js, not by the
 * check, because a live holder is never taken over, so a holder that gets here and still lives keeps the lock through
 * the rename. (Only the owner's ravenseat unlock --force breaks that, on the owner's word.) For a holder on another host the
 * age rule still applies: a holder pausing right here past 60 s can publish after losing the lock. The check only makes
 * that window small; a data folder shared across machines would need a lease or a real database to close it.
 */
function stopIfLockLost(what) {
  if (held && !QL.isHeld(LOCK, held))
    die(
      `Lost the lock on ${FOLDER} before writing ${what}: another process took it over or the owner released it. ` +
        'Nothing was written, and the lock was left to its new holder. Run the command again.',
    );
}
/** Stops the command before it writes a file a newer Ravenseat made (lib/formatVersion.js). `data` is that file as read. */
export function stopIfNewer(data, file) {
  const line = require('./lib/formatVersion.js').newerFormat(data, file);
  if (line) die(line);
}
export function read() {
  if (!fs.existsSync(FILE)) die(`The queue does not exist. Run: ${CLI} init`);
  const before = FB.statOf(FILE);
  const text = fs.readFileSync(FILE, 'utf8');
  try {
    const queue = SF.parseJson(text); // a leading BOM (a hand-saved queue.json) is no parse error
    // These bytes parse: the next write's queue.json.prev copy needs no parse of its own (lib/store/fileBackend.js),
    // as long as the file is still the one read here (same mtime and size before and after the read).
    FB.markGoodIf(FILE, before);
    keepOwnerKeys(queue, before);
    // A read under the queue lock is the first half of a write, so it stops here, before the command does anything else
    // (merge reads under the lock before its git merge). A plain read goes on.
    if (held) stopIfNewer(queue, 'queue.json');
    return queue;
  } catch (e) {
    // A broken queue.json: stop with the error and, when queue.json.prev parses, how to get the last good state back
    // (lib/stateFile.js). The queue never restores it by itself.
    const hint = SF.recoveryHint(FILE);
    return die(
      `queue.json does not parse (${FILE}): ${e?.message ?? e}\n` +
        (hint ? `  ${hint}` : `  No good copy at ${SF.prevPath(FILE)}; restore it from queue.json.*.tmp or a backup.`),
    );
  }
}
// The short diagnosis paragraph when parallelism is low (fill, receive, orchestrator pulse). Reads the queue
// again, so tracks that were just started or received are counted. Prints nothing when parallelism is not low, and an
// error in the diagnosis never stops the command it is attached to.
/**
 * The load now for the load guard (queueLogic.loadGuard) and the adaptive slots (lib/loadSlots.js): free memory in
 * percent, and CPU busy in percent only when the CPU thresholds are set (a ~200 ms sample). tracks.mjs measureLoad is
 * the name the commands use. QUEUE_LOAD="free=<pct>,cpu=<pct>" replaces it (tests).
 */
export function measureLoadNow() {
  let cpu = false;
  try {
    cpu = LS.cpuOn(LS.settingsFrom(KK.config().loadGuard));
  } catch {
    cpu = false;
  }
  return LS.measure({ cpu });
}
/**
 * STATUS-CHANGE-1: should a repeated status line of this kind be printed now? True when `state` (texts; empty = nothing
 * to say) differs from the one last printed in this orchestrator session: the quiet state of lib/ownerWait.js quietSays,
 * which a compaction clears and which answers true when it is missing or unreadable. The `show` inside the after-compact
 * hook (QUEUE_HOOK) leaves the line to the pulse that follows, since the hook cuts its text. A track's own worktree
 * prints it and records nothing, so an agent never uses up the orchestrator's line.
 */
export function saysNow(kind, state) {
  if (process.env.QUEUE_HOOK) return false;
  if (queueBranchId()) return true;
  return require('./lib/ownerWait.js').quietSays(state, { folder: FOLDER, kind });
}
/** The line for a focus that has ended while the queue continues: only on a change. Every other focus line: always. */
export function saysFocusEnd(kind, queue, end = L.focusEnd(queue)) {
  const goesOn = end?.state === 'continuing';
  const says = saysNow(kind, goesOn ? [`${end.reason} ${queue.focus?.from ?? ''} ${queue.focus?.name ?? ''}`] : []);
  return !goesOn || says;
}
// Finding #34: `fill` always reports; pulse and receive stay quiet in an orchestrator loop that has not filled yet (the
// cursor's `filled`, lib/logic/commits.js newCursor), since a loop before its first fill is low by definition. Outside a
// loop (no active cursor) nothing changes. The load is measured so the paragraph can name the load guard as the limit.
export function parallelWarning({ fill = false } = {}) {
  try {
    if (!fill) {
      const c = readCursor();
      if (L.orchestratorStatus(c).active && !c.filled) return;
    }
    let load = null;
    try {
      load = measureLoadNow();
    } catch {
      load = null; // no measurement: the paragraph without the load line
    }
    const says = (state) => saysNow('parked', state);
    for (const l of D.diagnoseLines(D.parallelDiagnose(read(), { load }), { says })) console.log(l);
  } catch (e) {
    console.log(`(The queue diagnosis failed: ${e?.message ?? e}. Run ravenseat diagnose.)`);
  }
}
// The write keeps queue.json.prev (the previous good state) and retries the rename on Windows EPERM/EBUSY/EACCES
// (lib/stateFile.js writeState).
//
// The owner log (lib/ownerLog.js, owner decision B2): the owner rows this write adds (in `queue`, not in the file on
// disk just before, read here under the lock) are recorded, so receive and merge can tell them from a row written into
// queue.json some other way. A write from a track worktree records nothing. Never stops the write.
//
// ONE UNIT (step 7): the archive, queue.json and the owner log are committed together in one store transaction
// (lib/store/index.js): the three are computed first, under the queue lock, and the transaction only stages them. A
// crash or a full disk in between used to leave queue.json written without its owner rows recorded (receive and merge
// then stop on rows the queue wrote itself); now a commit that stopped part way is finished by the next command that
// takes the queue lock (finishStoppedCommits), or by doctor --fix. The commit renames the archive and the owner log
// before queue.json (commitFirst in lib/store/families.js), so a stop in between never leaves a task in neither file.
// A journal still open on these families when this write commits (store.journalRecover report, or a recovery at the
// lock that did not get through) stops the write with the way on (pending 'refuse', fix round jrn-r1): what is staged
// here was computed from the half state, so it is never written past the journal, nor over what a recovery just wrote.
export function write(queue) {
  stopIfLockLost('queue.json');
  stopIfNewer(queue, 'queue.json');
  queue.changed = new Date().toISOString();
  const staged = { archive: null, ownerLog: null };
  keepArchiveConsistent(queue, (files) => (staged.archive = files));
  const before = ownerKeysOnDisk(queue);
  // A restored task's owner rows are not new (they were recorded when they were written, and the owner log keeps them):
  // they count as on disk, so a row put into the archive file by hand is still missing at a check.
  if (before) for (const id of restoredNow) for (const r of OL.rowsOf(queue, id)) before.add(r.key);
  restoredNow.clear();
  // PERF (11.12): an ended task no longer carries its start fingerprints (read only by receive; about 450 KB).
  for (const o of queue.tasks ?? []) {
    if (o && (o.status === 'done' || o.status === 'cancelled')) {
      delete o.claude_fp;
      delete o.control_fp;
    }
  }
  // PERF (11.12): compact JSON; the indentation was about 1.2 MB of a 5 MB queue.json that every command parses.
  const text = JSON.stringify(queue) + '\n';
  // The changelog entries that fell out of the last CHANGELOG_MAX (lib/logic/edit.js) go to an append-only file, array
  // fields as { added, removed } and split by month (lib/changelogArchive.js; its PRUNING says which old months go).
  if (Array.isArray(queue.__changelogDropped) && queue.__changelogDropped.length) {
    try {
      require('./lib/changelogArchive.js').appendDropped(FOLDER, queue.__changelogDropped);
      queue.__changelogDropped = [];
    } catch {
      /* the entry is lost from the archive file, never the write */
    }
  }
  if (before) OL.recordWrite(FOLDER, { before, after: queue, inTrack: queueBranchId() !== null, save: (log) => (staged.ownerLog = OL.logText(log)) });
  // Pure: it only stages what was computed above (a database backend may run it again).
  const stage = (tx) => {
    putArchive(tx, staged.archive);
    tx.put('queue', text);
    if (staged.ownerLog) tx.put('owner-log', staged.ownerLog);
  };
  try {
    QUEUE_STORE.transaction(['archive-months', 'archive-old', 'owner-log', 'queue', 'queue-archive'], stage, { snapshots: { queue: snapshotTiers() }, pending: 'refuse' });
  } catch (e) {
    if (e?.code === 'ESTOREJOURNAL') die(e.message.replace(/\bravenseat (?=doctor)/g, `${CLI} `));
    throw e;
  } finally {
    keysAtRead.delete(queue); // the file on disk is no longer the one read
  }
  writeCounts(queue);
}
/** Stages the files of an archive step (lib/queueArchive.js stepFiles). */
function putArchive(tx, files) {
  for (const x of files ?? []) x.id === undefined ? tx.put(x.family, x.text) : tx.put(x.family, x.id, x.text);
}
/**
 * Saves the owner log on its own (owner-log accept, the first check's baseline: lib/ownerLog.js check and accept take
 * this as their `save`), through the same store as write() (fix round jrn-r2, M1). Before, they wrote owner-log.json
 * straight with FileBackend, past a journal still open on it (store.journalRecover report, or a recovery at the lock
 * that failed): the journal then found the owner log changed and could never be finished. Now a journal still open on
 * the owner log stops the command with the doctor --fix line, as a queue write does (pending 'refuse': the log was
 * computed from reads made before the transaction). Takes the queue lock itself when the caller does not hold it.
 */
export function saveOwnerLog(log) {
  try {
    QUEUE_STORE.transaction(['owner-log'], (tx) => tx.put('owner-log', OL.logText(log)), { pending: 'refuse' });
  } catch (e) {
    if (e?.code === 'ESTOREJOURNAL') die(e.message.replace(/\bravenseat (?=doctor)/g, `${CLI} `));
    throw e;
  }
}
const OL = lazy(() => require('./lib/ownerLog.js'));
// The archive of done tasks (lib/queueArchive.js, history.archiveDoneAfterDays, owner decision B5). Every queue write,
// under the lock:
//   1. an archived task an open task now names (depends_on, fixes, qa_original: an edit, the board) comes back, so
//      nothing waits on a task the queue cannot see;
//   2. a task in queue.tasks whose id is also in queue.archived (a hand edit put it back) is the queue's again: the id
//      leaves queue.archived, and the archive keeps its copy (as after step 1 and restoreArchived), so a queue.json from
//      before the restore still finds the task in the archive; archived again, its newest row counts;
//   3. the done and cancelled tasks older than N days move to the archive (the archive is written first), in groups, or
//      all that are due with `ravenseat archive` (IN GROUPS in lib/queueArchive.js). Not from a track's worktree.
// A failure never stops the write: the tasks stay in queue.json and the warning says why.
const QA = require('./lib/queueArchive.js');
export const ARCHIVE_DAYS = QA.daysOf(CONFIG);
// The ids restored since the last write (restoreArchived and step 1): their owner rows are not recorded as new.
const restoredNow = new Set();
/**
 * Puts archived tasks back in the queue (under the lock, before the caller validates against queue.tasks). Returns the
 * ids that came back.
 */
export function restoreArchived(queue, ids) {
  const archived = new Set(QA.archivedIds(queue));
  const want = [...new Set((ids ?? []).filter((id) => id != null).map(String))].filter((id) => archived.has(id));
  if (!want.length) return [];
  const r = QA.restore(queue, FOLDER, want);
  for (const id of r.restored) restoredNow.add(id);
  return r.restored;
}
/** The ids an open or new task names: depends_on, fixes and qa_original. */
export const namedIds = (tasks) =>
  (tasks ?? [])
    .filter((o) => o && typeof o === 'object' && !['done', 'cancelled'].includes(o.status))
    .flatMap((o) => [o.depends_on, o.fixes, o.qa_original].flat())
    .filter((id) => id != null && id !== '')
    .map(String);
function keepArchiveConsistent(queue, save) {
  if (!Array.isArray(queue?.tasks)) return;
  // A read-only view (withArchive marks its archived tasks archived: true) never writes them back into queue.json.
  if (queue.tasks.some((o) => o?.archived === true)) queue.tasks = queue.tasks.filter((o) => o?.archived !== true);
  if (QA.archivedIds(queue).length) {
    const inQueue = new Set(queue.tasks.map((o) => String(o?.id)));
    restoreArchived(queue, namedIds(queue.tasks).filter((id) => !inQueue.has(id)));
    for (const id of inQueue) if (queue.archived?.[id] !== undefined) delete queue.archived[id];
  }
  if (ARCHIVE_DAYS == null || queueBranchId() !== null) return;
  const r = QA.archiveDone(queue, { folder: FOLDER, days: ARCHIVE_DAYS, grouped: a[0] !== 'archive', save });
  if (r.error) console.error(`WARNING: done tasks were not archived: ${r.error}`);
}
// The owner row keys of queue.json as read() parsed it under the queue lock (load review 10.12, 6.3): write() takes them
// from here instead of reading and parsing the whole file a second time. Keyed by the queue object read() returned,
// with the file's stat at that read: the keys only stand for the file while it still has that stat (nothing wrote it
// since), and a write forgets them. Only under the lock (a write needs the lock), so a read-only command pays nothing.
const keysAtRead = new WeakMap();
function keepOwnerKeys(queue, stat) {
  if (!held || !stat || !queue || typeof queue !== 'object') return;
  try {
    const now = FB.statOf(FILE);
    if (now && now.mtimeMs === stat.mtimeMs && now.size === stat.size) keysAtRead.set(queue, { keys: OL.keySet(queue), stat });
  } catch {
    // error-ignored: no kept keys, so write() parses the file as before
  }
}
/**
 * The owner row keys in queue.json as it is on disk now (an empty set when there is no file yet), or null on an error.
 * From what read() kept for this queue object when the file is unchanged since; otherwise read and parsed here.
 */
function ownerKeysOnDisk(queue) {
  try {
    const kept = keysAtRead.get(queue);
    if (kept) {
      const now = FB.statOf(FILE);
      if (now && now.mtimeMs === kept.stat.mtimeMs && now.size === kept.stat.size) return new Set(kept.keys);
    }
    return fs.existsSync(FILE) ? OL.keySet(SF.parseJson(fs.readFileSync(FILE, 'utf8'))) : new Set();
  } catch {
    return null; // error-ignored: nothing recorded, so a new row asks for an accept at receive and merge
  }
}
/**
 * The counts file for the status line (load review 10.12, 6.3): <dataFolder>/queue-counts.json with the running and
 * review task counts and `key` = "<mtimeMs>:<size>" of queue.json as this write left it. statusline.mjs takes the
 * counts from it when the key still matches queue.json, instead of parsing the whole queue on every change.
 * Written after the queue commit, through a temp file and a rename; a failure never stops the write (the status line
 * then counts from queue.json as before).
 */
export const COUNTS_FILE = path.join(FOLDER, 'queue-counts.json');
function writeCounts(queue) {
  try {
    const st = FB.statOf(FILE);
    if (!st) return;
    let running = 0;
    let review = 0;
    for (const o of Array.isArray(queue?.tasks) ? queue.tasks : []) {
      if (o?.status === 'running') running++;
      else if (o?.status === 'review') review++;
    }
    require('./lib/store/fileBackend.js').writeText(
      COUNTS_FILE,
      JSON.stringify({ key: `${st.mtimeMs}:${st.size}`, running, review, owner: require('./lib/queueDiff.js').openQuestionIds(queue).length }) + '\n',
      { mkdir: false },
    );
  } catch {
    // error-ignored: no counts file, so the status line counts from queue.json
  }
}
// The rolling copies of queue.json at a few ages (lib/stateSnapshots.js; stateSnapshots in queue.config.json).
// Read at the first write (the module is loaded then, not by every command).
const snapshotTiers = () => require('./lib/stateSnapshots.js').tiersFrom(CONFIG.stateSnapshots);
export const edit = (fn) =>
  withLock(() => {
    const queue = read();
    const answer = fn(queue);
    write(queue);
    return answer;
  });
// Who made the change (the changelog) and optimistic concurrency (--expect-changed).
export const byName = () => val('--by') ?? 'ravenseat';
/** Refuses with exit 6 when the queue has changed after the time the caller previewed (called under the lock). */
export function checkExpect(queue) {
  const f = L.expectCheck(queue, val('--expect-changed') ?? null);
  if (!f) return;
  const code = f.startsWith('invalid') ? 1 : 6;
  if (a.includes('--json')) {
    console.log(JSON.stringify({ ok: false, error: [f], outdated: code === 6 }));
    process.exit(code); // The 'exit' handler releases the lock.
  }
  die(`Nothing changed: ${f}`, code);
}
/** The entry editLogged added to the changelog (null when nothing changed). */
export let lastEntry = null;
/**
 * Like edit, but checks --expect-changed and puts what actually changed (tasks and the project register) in
 * the changelog, so `queue.mjs undo` can roll it back.
 */
export const editLogged = (action, fn) =>
  withLock(() => {
    const queue = read();
    checkExpect(queue);
    const forQueue = L.cloneJson({ tasks: queue.tasks ?? [], projects: queue.projects ?? {} });
    const answer = fn(queue);
    lastEntry = L.logChange(queue, {
      by: byName(),
      action,
      changes: L.bulkDiff(forQueue, queue),
      now: new Date().toISOString(),
    });
    write(queue);
    return answer;
  });
// receive, set <id> done|cancelled and fill evaluate the focus stages in the SAME write (under the lock) and take out
// the stages that are done (queueLogic.cleanFocus: history + changelog, so queue.mjs undo works). An error here never
// stops the command; the lines are printed afterwards with focusCleanOut.
let focusClean = null;
let focusCleaned = null; // the queue it ran on, for the focus in saysFocusEnd
export function autoCleanFocus(queue, action) {
  try {
    focusClean = L.cleanFocus(queue, { by: `ravenseat ${action} (auto)` });
    focusCleaned = queue;
  } catch (e) {
    focusClean = { error: e?.message ?? String(e) };
  }
}
export function focusCleanOut() {
  if (!focusClean) return;
  if (focusClean.error)
    console.log(`WARNING: the focus cleaning failed (${focusClean.error}); see ravenseat focus evaluate.`);
  else {
    const says = saysFocusEnd('focus', focusCleaned, focusClean.end);
    for (const l of L.focusCleanLines(focusClean)) if (says || l !== focusClean.end_line) console.log(l);
  }
}
/** "(undo: queue.mjs undo)" after a logged write. */
export const undoHint = () =>
  lastEntry
    ? `Changelog no. ${lastEntry.nr} (${lastEntry.changes.length} field(s)); undo: ravenseat undo`
    : null;
// ---- The plan register: storage under the same lock as the queue ---------------------------------------
// The 'plans' family (lib/store/families.js): backup prev, so every write keeps plans.json.prev, and onCorrupt fail: a
// plans.json that does not parse throws a StoreCorruptError whose message has the way back (the .prev copy when it
// parses). Callers that treat an unreadable register as "no plans" (autoAcceptContext, catalog planIds) catch it as
// before; a plan command stops with the message.
const PLAN_STORE = lazy(() => ST.openStore({ folder: FOLDER }));
/** What a plans.json copy holds, for the restore hint (here and in doctor). */
export const planCount = (j) => `${Array.isArray(j?.entries) ? j.entries.length : 0} plan(s)`;
export function readPlans() {
  const raw = PLAN_STORE.readJson('plans', { describe: planCount });
  return raw == null ? P.emptyRegister() : P.normalize(raw);
}
// `bump: false` (plan active) leaves `changed` alone: a pulse is no plan change and must not make --expect-changed outdated.
export function writePlans(reg, { bump = true } = {}) {
  stopIfLockLost('plans.json');
  stopIfNewer(reg, 'plans.json');
  if (bump) reg.changed = new Date().toISOString();
  PLAN_STORE.writeJson('plans', reg);
}
/** The queue read-only (projects, areas, tasks, owner questions); empty when it does not exist. */
// Read-only, with the archived tasks (lib/queueArchive.js) added last and marked archived: a plan's status is derived from
// its linked tasks, so archiving one never changes it. Never written back (write() would see archived: true tasks).
export const readQueueForPlan = () => (fs.existsSync(FILE) ? QA.withArchive(read(), FOLDER) : {});
// ---- Auto-accept of proposals (the rules in lib/queueProposals.js) -------------------------------------------
/** The rules in force (the config's default with the queue's own on top). */
export const autoAcceptRules = (queue) => PR.rulesFor(CONFIG.proposals?.autoAccept, queue);
/** What the hard rules need: the protected paths (with the custom helpers' files, like the merge guard), the tasks (for what
 * a pack holds) and the plan entries with open legal points (an unreadable plan register only means that check has nothing to stop). */
export function autoAcceptContext(queue) {
  let reg = null;
  try {
    reg = readPlans();
  } catch {
    /* no plan register: no plan entry has open legal points */
  }
  const base = Array.isArray(CONFIG.protectedPaths) ? CONFIG.protectedPaths : undefined;
  return {
    protectedPaths: MG.withPaths(base, HELP.customPaths(HELP.helperSetup(CONFIG, queue))),
    openLegalPlans: PR.openLegalPlans(reg),
    plans: () => reg,
    tasks: queue?.tasks ?? [],
  };
}
/** Applies the rules inside an edit (the caller holds the lock); `ids` = only these. Returns the accepted ones. */
export function autoAcceptIn(queue, ids = null) {
  const rules = autoAcceptRules(queue);
  if (!rules.enabled) return [];
  return PR.applyAutoAccept(queue, rules, autoAcceptContext(queue), { ids });
}
