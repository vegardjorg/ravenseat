// =============================================================
// lifecycle.js: the single call point for the queue's lifecycle events (HOOKS-1, owner 17.12 "As recommend": emit is
// the one place a side effect at an event hangs off; user hooks subscribe through it). New side effects go through emit;
// moving the existing ones (notify, ciWatch, tidy) here is a later step.
//
//   emit(event, data)        after.merge, after.push, owner.needed, queue.idle (lib/userHooks.js ASYNC_EVENTS): the
//                            user hooks of the event start detached and the call returns at once; it never throws
//   pushed(sha, branch)      after.push once per sha (the CI watch can start twice for one push)
//   pulse(live, startState)  owner.needed and queue.idle from one pulse's facts (userHooks.pulseDecide)
//
// Cost when no hook is set: one look at config().hooks and nothing else (no file read, no write, no process).
// State: <dataFolder>/hooks-state.json { questions, ownerAt, idle, pushed } (only written when a hook is set).
// The call sites are WIRE lines in cli/merge/afterMerge.mjs, cli/ciWatch.mjs and cli/pulseCheck.mjs (HOOKS-1).
// Tested in tests/orchestrator/lib/__tests__/userHooks.test.ts (with an injected config, folder and spawn).
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const UH = require('./userHooks.js');
/** The declared hook powers (HOOKS-3), loaded on first use. */
const UP = () => require('./userHookPowers.js');

/** The state file, and how many pushed shas it remembers. */
const STATE_FILE = 'hooks-state.json';
/**
 * HOOKS-3: beforeMergeApprove (merge, one process) notes in the state file when it vetted a task's powered hooks;
 * beforeMergeStep (merge-track, another process) then logs no second refusal row for them within this window.
 */
const VETTED_MS = 30 * 60_000;
const nowOf = (deps) => (typeof deps?.now === 'function' ? deps.now() : Number.isFinite(deps?.now) ? deps.now : Date.now());
const vettedEarly = (state, id, now) => {
  const at = Number(state?.vetted?.[id]);
  return Number.isFinite(at) && now - at >= 0 && now - at < VETTED_MS;
};
function markVetted(folder, id, now) {
  const state = readState(folder);
  const kept = Object.fromEntries(Object.entries(state.vetted ?? {}).filter(([, at]) => now - Number(at) < VETTED_MS));
  writeState(folder, { ...state, vetted: { ...kept, [id]: now } });
}
const PUSHED_KEEP = 20;

/** The config, root and data folder: injected in tests, else lib/queueConfig.js. */
function env(deps = {}) {
  const K = deps.cfg && deps.root && deps.folder ? null : require('./queueConfig.js');
  const cfg = deps.cfg ?? K.config();
  return { cfg, root: deps.root ?? K.findRoot(), folder: deps.folder ?? K.dataFolder() };
}

/** The hooks set for any of the events, or null when none is (the cheap first look). */
function hooksFor(cfg, events) {
  if (!cfg?.hooks || typeof cfg.hooks !== 'object') return null;
  const { hooks } = UH.readHooks(cfg);
  return events.some((e) => (hooks[e] ?? []).length) ? hooks : null;
}

function readState(folder) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

function writeState(folder, state) {
  try {
    fs.mkdirSync(folder, { recursive: true });
    require('./store/fileBackend.js').writeText(path.join(folder, STATE_FILE), `${JSON.stringify(state)}\n`, { json: true });
  } catch {
    // error-ignored: at worst an event fires once more
  }
}

/**
 * One lifecycle event. Async events start their user hooks detached (userHooks.fireAndForget). Never throws.
 * @param {string} event
 * @param {{ task?: object, push?: object, counts?: object }} [data]
 * @param {{ cfg?: object, root?: string, folder?: string, spawn?: Function }} [deps]
 * @returns {boolean} true when a hook run was started
 */
function emit(event, data = {}, deps = {}) {
  try {
    if (!UH.ASYNC_EVENTS.includes(event)) return false;
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    const hooks = hooksFor(pre, [event]);
    if (!hooks) return false;
    const { cfg, root, folder } = env({ ...deps, cfg: pre });
    const payload = UH.buildPayload(event, { projectRoot: root, baseBranch: cfg.baseBranch, ...data });
    return UH.fireAndForget(event, payload, { hooks, folder, root, spawn: deps.spawn ?? null });
  } catch {
    return false; // error-ignored: a hook never stops the merge, the push or the pulse
  }
}

/** after.push, once per sha. Never throws. */
function pushed(sha, branch, deps = {}) {
  try {
    if (typeof sha !== 'string' || !sha) return false;
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['after.push'])) return false;
    const { folder } = env({ ...deps, cfg: pre });
    const state = readState(folder);
    const seen = Array.isArray(state.pushed) ? state.pushed : [];
    if (seen.includes(sha)) return false;
    writeState(folder, { ...state, pushed: [...seen, sha].slice(-PUSHED_KEEP) });
    return emit('after.push', { push: { sha, branch } }, { ...deps, cfg: pre });
  } catch {
    return false;
  }
}

/**
 * The pulse's events from its facts: the open owner questions (question ids not resolved), the active tasks (running,
 * review, picked) and the startable count (cli/pulse/collect.mjs startItems state). Never throws.
 * @returns {{ ownerNeeded: boolean, idle: boolean }}
 */
function pulse(live, startState = {}, deps = {}) {
  const none = { ownerNeeded: false, idle: false };
  try {
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['owner.needed', 'queue.idle'])) return none;
    const { folder } = env({ ...deps, cfg: pre });
    const resolved = new Set(live?.resolved ?? []);
    const questions = Object.keys(live?.question ?? {}).filter((id) => !resolved.has(id));
    const active = (live?.tasks ?? []).filter((o) => ['running', 'review', 'picked'].includes(o?.status)).length;
    const startable = Number(startState?.startable) || 0;
    const now = deps.now ?? Date.now();
    const d = UH.pulseDecide(readState(folder), { questions, active, startable }, now);
    if (d.changed) writeState(folder, d.state);
    const counts = { waitingOnOwner: questions.length, active, startable };
    if (d.ownerNeeded) emit('owner.needed', { counts }, { ...deps, cfg: pre });
    if (d.idle) emit('queue.idle', { counts }, { ...deps, cfg: pre });
    return { ownerNeeded: d.ownerNeeded, idle: d.idle };
  } catch {
    return none;
  }
}

// ---- The synchronous events (HOOKS-2, owner 17.12) ----------------------------------------------------------------
// before.merge and worktree.created run inside a step and may STOP it (never approve or widen anything: approval powers
// come with HOOKS-3's declared may list). task.added only notes: its note is stored quoted on the task for the owner
// (board and add output) and never reaches a mission or an agent prompt; a block or any other key is ignored with one line.
// Crash, timeout, junk or a refused script: required false gives one warning line and the step goes on; required true
// stops it with "your hook <cmd> did not answer". The call sites are WIRE lines in merge-track.mjs (after the merge guard,
// before git merge), cli/merge/afterMerge.mjs (the block code user-hook), prepare-track.mjs (after links, copies and
// the branch) and cli/tasks.mjs (after the add is written). Tested in tests/orchestrator/lib/__tests__/userHooksSync.test.ts.

/** The events that run inside a step and are waited for. */
const SYNC_EVENTS = Object.freeze(['worktree.created', 'task.added', 'before.merge']);
/** The line merge-track prints on a hook stop; afterMerge reads it to tell it from the merge guard (same exit 4). */
const HOOK_STOP_MARK = 'USER HOOK:';
/** The marker in a worktree's own git dir: worktree.created ran there (it runs once per worktree). */
const CREATED_MARK = 'ravenseat-worktree-created';

/**
 * The hook as the owner set it, for lines: the cmd joined with spaces, an absolute interpreter by its file name only, so
 * the reason still fits in a blocker note (200 characters) after a long path such as C:\...\node.exe.
 */
const shownCmd = (entry) =>
  Array.isArray(entry?.cmd) ? entry.cmd.map((x, i) => (i === 0 && path.isAbsolute(x) ? path.basename(x) : x)).join(' ') : String(entry?.name ?? '?');

/** Why a run gave no answer, in a few words, or null when it answered. */
function failWhy(r) {
  if (r.refused) return `refused: ${r.refused}`;
  if (r.timedOut) return 'timeout';
  if (r.junk) return 'its output was not one JSON object';
  if (r.exit !== 0) return `crashed, exit ${r.exit ?? '?'}`;
  return null;
}

/** The block reason in a hook's stdout (one JSON object with a non-empty string `block`), cleaned; else null. */
function blockOf(stdout) {
  const text = typeof stdout === 'string' ? stdout.trim() : '';
  if (!text) return null;
  try {
    const obj = require('./clients/jsonAnswer.cjs').parseObject(text, { maxBytes: UH.ANSWER_MAX_BYTES });
    return typeof obj.block === 'string' && obj.block.trim() ? UH.cleanNote(obj.block) || '(no reason given)' : null;
  } catch {
    return null;
  }
}

/**
 * The argv with the script named by an absolute, checked path: for a run whose cwd is not the project root (a new
 * worktree), so the trusted file in the main tree runs, never a copy a track could have written in the worktree.
 */
function withRootScript(argv, root) {
  const script = UH.scriptArg(argv);
  if (!script) return argv;
  const at = argv[0] === script ? 0 : argv.indexOf(script, 1);
  const real = require('./clients/trust.cjs').trustedProjectPath(script, root);
  if (at < 0 || !real) return argv;
  return argv.map((x, i) => (i === at ? real : x));
}

/**
 * Runs the hooks of one synchronous event, one after the other, and waits for each (the timeout bounds it). One
 * hooks.log row per run. Stops at the first stop. Never throws.
 * @param {string} event worktree.created, task.added or before.merge
 * @param {{ task?: object }} data
 * @param {{ cfg?: object, root?: string, folder?: string, run?: Function, env?: object, cwd?: string, now?: () => number }} [deps]
 *   cwd: where the hook runs (default the project root); run: doneCheck.js runDoneWhen (tests swap it)
 * @returns {{ ran: number, stop: string|null, warnings: string[], notes: { hook: string, note: string }[], ignored: string[] }}
 */
function runSync(event, data = {}, deps = {}) {
  // HOOKS-3: `runs` holds each answered run's entry and raw stdout, for the declared powers (lib/userHookPowers.js);
  // deps.only (entry => boolean) runs only some of the event's hooks (beforeMergeApprove).
  const out = { ran: 0, stop: null, warnings: [], notes: [], ignored: [], runs: [] };
  try {
    if (!SYNC_EVENTS.includes(event)) return out;
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    const hooks = hooksFor(pre, [event]);
    if (!hooks) return out;
    const { cfg, root, folder } = env({ ...deps, cfg: pre });
    const payload = UH.buildPayload(event, { projectRoot: root, baseBranch: cfg.baseBranch, task: data.task ?? null });
    const now = deps.now ?? Date.now;
    const elsewhere = typeof deps.cwd === 'string' && deps.cwd && path.resolve(deps.cwd) !== path.resolve(root);
    for (const entry of hooks[event]) {
      if (typeof deps.only === 'function' && !deps.only(entry)) continue;
      let raw = null;
      const realRun = deps.run ?? require('./doneCheck.js').runDoneWhen;
      const run = (o) => {
        raw = realRun(elsewhere ? { ...o, argv: withRootScript(o.argv, root), cwd: deps.cwd } : o);
        return raw;
      };
      const r = UH.runHook(event, payload, { entry, root, run, env: deps.env ?? process.env });
      if (folder) UH.appendLog(folder, UH.logRow(r, now()));
      out.ran += 1;
      const cmd = shownCmd(entry);
      if (r.note) out.notes.push({ hook: r.hook, note: r.note });
      const block = r.refused || r.timedOut ? null : blockOf(raw?.stdout);
      // HOOKS-5: only a hook that answered (exit 0, one JSON object) and did not block may carry out its powers; a
      // crashed, timed out, refused or blocking hook's answer never reaches lib/userHookPowers.js.
      if (!block && !failWhy(r) && typeof raw?.stdout === 'string') out.runs.push({ entry, stdout: raw.stdout });
      if (event === 'task.added') {
        const keys = [...new Set([...(block ? ['block'] : []), ...(r.ignored ?? [])])].filter((k) => k !== 'actions');
        if (keys.length) out.ignored.push(`NOTE your hook ${cmd} answered ${keys.join(', ')} on task.added: ignored (task.added only takes a note, and a plugin's actions; it never changes the task).`);
        const why = failWhy(r);
        if (why) out.warnings.push(`WARNING your hook ${cmd} did not answer on task.added (${why}); the task is added.`);
        continue;
      }
      if (block) {
        out.stop = `blocked by your hook ${cmd}: "${block}"`;
        break;
      }
      const why = failWhy(r);
      if (!why) continue;
      if (entry.required) {
        out.stop = `your hook ${cmd} did not answer (${why}; required is true)`;
        break;
      }
      out.warnings.push(`WARNING your hook ${cmd} did not answer on ${event} (${why}; required is false, so it goes on)`);
    }
    return out;
  } catch {
    return out; // error-ignored: the step goes on (a broken config is doctor's to name)
  }
}

/** The task's facts for a payload from <folder>/queue.json (by branch, else by id), or a bare { id, branch }. */
function taskFacts(folder, { id = null, branch = null } = {}) {
  try {
    const q = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    const t = (q.tasks ?? []).find((o) => branch && o?.branch === branch) ?? (id ? (q.tasks ?? []).find((o) => o?.id === id) : null);
    if (t) return { id: t.id, title: t.title, class: t.class, branch: t.branch ?? branch, files: Array.isArray(t.owned_files) ? t.owned_files : [] };
  } catch {
    // no queue (a wave track or a test): the bare facts
  }
  return { id: id ?? '', title: '', class: '', branch: branch ?? '', files: [] };
}

/**
 * The files the branch changes against HEAD (HEAD...tip), or [] when git cannot tell. HOOKS-RENAME-SRC-1: --no-renames
 * (it also beats a diff.renames config), so a rename lists its source path (as a delete) and its target (as an add):
 * a hook rule on the old, protected path still sees a file moved out of it.
 * @param {string} tip
 * @param {string} [cwd]
 * @param {Function} [spawn] spawnSync (a test passes a fake)
 * @returns {string[]}
 */
function changedFiles(tip, cwd = process.cwd(), spawn = undefined) {
  spawn = typeof spawn === 'function' ? spawn : require('node:child_process').spawnSync;
  const r = spawn('git', ['diff', '--no-renames', '--name-only', '-z', `HEAD...${tip}`], { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 });
  return r && r.status === 0 ? [...new Set(String(r.stdout).split('\0').filter(Boolean))] : [];
}

/** How the line of a before.merge note starts: "NOTE " is what `ravenseat merge` shows of a green merge step (lib/mergeGuard.js ownerNotes). */
const HOOK_NOTE_MARK = 'NOTE from your hook';

/** A before.merge note as one quoted line. runSync cut and cleaned it; the line breaks and signs that are left go here. */
const noteLine = ({ hook, note }, branch) =>
  `${HOOK_NOTE_MARK} ${hook} on ${branch}: "${note.replace(/[\u0080-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').replace(/"/g, "'")}"`;

/**
 * before.merge, in merge-track.mjs after the merge guard and before git merge. Prints the warning lines and each hook's
 * note once, quoted (for the owner only: a note is not in the answer, on the task or in a mission); on a stop it
 * prints "USER HOOK: <reason>" and what to do on stderr, and the caller exits 4 (as the merge guard: nothing merged).
 * Cost with no before.merge hook: one look at config().hooks.
 * @param {{ branch: string, tip: string, prefix?: string }} m
 * @param {{ cfg?: object, root?: string, folder?: string, run?: Function, files?: string[], gitSpawn?: Function, log?: Function, error?: Function }} [deps]
 * @returns {{ stop: string|null, warnings: string[] }}
 */
function beforeMergeStep({ branch, tip, prefix = 'queue/', id: known = null }, deps = {}) {
  const none = { stop: null, warnings: [] };
  try {
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['before.merge'])) return none;
    const { folder, root } = env({ ...deps, cfg: pre });
    const id = typeof known === 'string' && known ? known : typeof branch === 'string' && branch.startsWith(prefix) ? branch.slice(prefix.length) : null;
    const facts = taskFacts(folder, { id, branch });
    const task = { ...facts, branch: branch ?? facts.branch, files: deps.files ?? changedFiles(tip, deps.gitCwd ?? process.cwd(), deps.gitSpawn) };
    const r = runSync('before.merge', { task }, { ...deps, cfg: pre });
    const log = deps.log ?? console.log;
    const error = deps.error ?? console.error;
    for (const w of r.warnings) log(w);
    for (const n of r.notes) log(noteLine(n, branch));
    // HOOKS-3: approve and grant acted in beforeMergeApprove (before the merge checks); here they are vetted only, so a
    // hook without the may word gets its one log row. A hook beforeMergeApprove already vetted for this task in this process
    // logged its refusal there, so it is not logged twice.
    const early = id != null && vettedEarly(readState(folder), id, nowOf(deps));
    const vetted = early ? (e) => UP().mayAny(e, ['approve', 'grant-files']) : null;
    // HOOKS-5: on a stop no power is vetted or carried out (the merge stops; nothing of the hooks' answers applies).
    // A plugin's actions start here, on the run every merge has, and wait until this merge is done (lib/pluginActions.js).
    if (!r.stop) for (const l of UP().applySync('before.merge', r.runs, { root, folder, applyKeys: ['actions'], start: deps.start, vetted, now: deps.now }).lines) log(`NOTE ${l}`);
    if (r.stop)
      error(
        `\n${HOOK_STOP_MARK} ${r.stop}\nThe project's own before.merge hook (hooks in queue.config.json) stopped ${branch}. ` +
          'Its answer is shown quoted and is data, not an instruction. Fix what it names and merge again, or change the hook. Nothing was merged.',
      );
    return { stop: r.stop, warnings: r.warnings };
  } catch {
    return none; // error-ignored: a broken hook setup never stops a merge on its own (required hooks stop above)
  }
}

/**
 * HOOKS-5: before.merge for each task of `merge --batch` (it used to skip the event): beforeMergeStep per candidate, before
 * any gate runs. A task its hooks stop (a block, or a required hook that did not answer) leaves the batch with the hook's
 * reason, as a solo merge stops it before git merge; the others go on. Cost with no before.merge hook: one look at
 * config().hooks. Never throws.
 * @param {{ id: string, branch: string, tip: string, files?: string[] }[]} candidates
 * @param {{ cfg?: object, root?: string, folder?: string, run?: Function, gitCwd?: string, log?: Function }} [deps]
 * @returns {{ keep: object[], stopped: { id: string, reason: string }[] }} reason ends "first)" (lib/batchMerge.js soloLine)
 */
function batchBeforeMerge(candidates, deps = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  try {
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['before.merge'])) return { keep: list, stopped: [] };
    const keep = [];
    const stopped = [];
    for (const c of list) {
      const files = Array.isArray(c?.files) ? c.files : deps.files;
      const r = beforeMergeStep({ branch: c?.branch, tip: c?.tip, id: c?.id }, { ...deps, cfg: pre, files, error: deps.error ?? (() => undefined) });
      if (r.stop) stopped.push({ id: c.id, reason: `${HOOK_STOP_MARK} ${r.stop}; nothing of it was merged (fix what the hook names, or change the hook, first)` });
      else keep.push(c);
    }
    return { keep, stopped };
  } catch {
    return { keep: list, stopped: [] }; // error-ignored: as beforeMergeStep (a broken hook setup never stops a merge on its own)
  }
}

/**
 * HOOKS-3: the before.merge hooks whose may list holds approve or grant-files, asked once more BEFORE the merge checks
 * (the review hold, the merge holds and the merge guard's ownership read the task before merge-track runs the event),
 * so their approve can pass a hold and their grant can count. Only those hooks run here; a block is left to the run in
 * merge-track. Each change goes through the queue's own command with --by hook:<name> (lib/userHookPowers.js).
 * Cost with no such hook: one look at config().hooks. Never throws.
 * @param {object} task the task as read (queue.json)
 * @param {{ read?: () => object, cfg?: object, root?: string, folder?: string, run?: Function, queueRun?: Function,
 *   files?: string[], log?: Function, now?: () => number }} [deps] read: the queue read again after a change
 * @returns {object} the task as it is now (read again when a hook changed something), else `task`
 */
function beforeMergeApprove(task, deps = {}) {
  try {
    if (!task || typeof task.id !== 'string') return task;
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    const hooks = hooksFor(pre, ['before.merge']);
    const powered = (e) => UP().mayAny(e, ['approve', 'grant-files']);
    if (!hooks || !hooks['before.merge'].some(powered)) return task;
    const { folder, root } = env({ ...deps, cfg: pre });
    const facts = taskFacts(folder, { id: task.id, branch: task.branch ?? null });
    const files = deps.files ?? (task.branch ? changedFiles(task.branch, deps.gitCwd ?? root, deps.gitSpawn) : facts.files);
    const r = runSync('before.merge', { task: { ...facts, files } }, { ...deps, cfg: pre, only: powered });
    // HOOKS-5: a powered hook that blocked or (required) did not answer stops the merge in merge-track: no approve and
    // no grant of any hook changes the queue first.
    if (r.stop) return task;
    let queue = null;
    try {
      queue = typeof deps.read === 'function' ? deps.read() : JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    } catch {
      queue = null;
    }
    const p = UP().applySync('before.merge', r.runs, { root, folder, task, queue, run: deps.queueRun, applyKeys: ['approve', 'grant'], now: deps.now });
    markVetted(folder, task.id, nowOf(deps));
    const log = deps.log ?? console.log;
    for (const l of p.lines) log(`HOOK: ${l}`);
    if (!p.changed || typeof deps.read !== 'function') return task;
    return deps.read().tasks?.find((o) => o?.id === task.id) ?? task;
  } catch {
    return task; // error-ignored: the merge checks then read the task as it was
  }
}

/**
 * afterMerge's view of a merge-track exit 4: a user-hook stop (the HOOK_STOP_MARK line) or null (the merge guard).
 * @returns {{ lines: string[], note: string }|null} note: the block note (code user-hook)
 */
function mergeHookStop({ ok, step, code, out = '', excerpt = [], branch = '' } = {}) {
  if (ok || step !== 'merge' || code !== 4) return null;
  const lines = [...String(out ?? '').split(/\r?\n/), ...(Array.isArray(excerpt) ? excerpt : [])];
  // A hook's note can hold any text, also the mark.
  const hit = lines.find((l) => String(l).includes(HOOK_STOP_MARK) && !String(l).startsWith(HOOK_NOTE_MARK));
  if (!hit) return null;
  const reason = String(hit).slice(String(hit).indexOf(HOOK_STOP_MARK) + HOOK_STOP_MARK.length).trim();
  return {
    lines: [
      `STOP: your before.merge hook stopped ${branch} before the merge: ${reason}. Nothing was merged.`,
      'Fix what the hook names in a fix round, or change the hook (hooks in queue.config.json), then merge again.',
    ],
    note: reason.slice(0, 200),
  };
}

/**
 * worktree.created, in prepare-track.mjs after links, copies and the branch, before the track agent starts: the hooks
 * run with cwd the new worktree, once per worktree (a marker in its own git dir, written when no hook stopped).
 * @param {{ worktree: string, gitDir: string, track: string, branch: string }} w
 * @returns {{ ran: number, stop: string|null, warnings: string[], waiting: { id: string, code: string, note: string }|null }}
 *   warnings: one short part of the READY line each; waiting: on a stop, what puts the task back to waiting with the
 *   reason (worktreeStopToWaiting)
 */
function worktreeCreated({ worktree, gitDir, track, branch }, deps = {}) {
  const none = { ran: 0, stop: null, warnings: [], waiting: null };
  try {
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['worktree.created'])) return none;
    const mark = path.join(gitDir, CREATED_MARK);
    if (fs.existsSync(mark)) return none;
    const { folder, root } = env({ ...deps, cfg: pre });
    const task = taskFacts(folder, { id: track, branch });
    const r = runSync('worktree.created', { task }, { ...deps, cfg: pre, cwd: worktree });
    // HOOKS-3: a grant from a hook with "grant-files" in its may list, through `edit --add-files --by hook:<name>` run in
    // the project root (so it is never read as the track's own add). Its lines join the READY line's warning parts.
    if (!r.stop) r.warnings.push(...UP().applySync('worktree.created', r.runs, { root, folder, task, run: deps.queueRun, start: deps.start, now: deps.now }).lines);
    if (!r.stop)
      try {
        fs.writeFileSync(mark, `${new Date().toISOString()}\n`);
      } catch {
        // error-ignored: at worst the hook runs again on the next start
      }
    const waiting = r.stop ? { id: task.id || String(track ?? ''), code: 'user-hook', note: r.stop.slice(0, 200) } : null;
    return { ran: r.ran, stop: r.stop, warnings: r.warnings, waiting };
  } catch {
    return none;
  }
}

/**
 * A worktree.created stop: the task goes back to waiting with the hook's reason as an open user-hook block, through the
 * queue's own commands (`set <id> waiting`, then `block <id> user-hook --note <reason>`), so the queue's lock, write
 * and attempt rules apply. Never throws.
 * @param {{ id: string, code: string, note: string }|null} waiting worktreeCreated's `waiting`
 * @param {{ run?: (args: string[]) => { status: number|null, stdout?: string, stderr?: string } }} [deps] run: one queue
 *   command (tests swap it); default node queue.mjs <args>, hidden
 * @returns {string[]} short parts for the DENIES line
 */
function worktreeStopToWaiting(waiting, deps = {}) {
  if (!waiting || typeof waiting.id !== 'string' || !waiting.id) return [];
  const run =
    deps.run ??
    ((args) =>
      require('node:child_process').spawnSync(process.execPath, [path.join(__dirname, '..', 'queue.mjs'), ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }));
  const out = [];
  for (const [what, args] of [
    ['set waiting', ['set', waiting.id, 'waiting']],
    ['block user-hook', ['block', waiting.id, waiting.code || 'user-hook', '--note', waiting.note || 'a worktree.created hook stopped the start']],
  ]) {
    try {
      const r = run(args);
      if (r?.status !== 0) out.push(`could not ${what} for ${waiting.id} (exit ${r?.status ?? '?'})`);
    } catch {
      out.push(`could not ${what} for ${waiting.id}`);
    }
  }
  return out.length ? out : [`${waiting.id} is waiting again with blocker user-hook`];
}

/**
 * task.added, in cli/tasks.mjs after the add is written: each new task's hooks run; a note is stored quoted on the task
 * (hook_notes, for the owner: board and add output, never a mission or a prompt); no other field changes. Never fails
 * the add.
 * @param {object[]} tasks the added tasks
 * @param {{ edit?: Function }} deps edit: the queue's locked edit (fn(queue)); tests pass a stub
 * @returns {string[]} the lines for the add output
 */
function taskAdded(tasks, deps = {}) {
  const lines = [];
  try {
    const pre = deps.cfg ?? require('./queueConfig.js').config();
    if (!hooksFor(pre, ['task.added'])) return lines;
    for (const t of Array.isArray(tasks) ? tasks : []) {
      if (!t || typeof t.id !== 'string') continue;
      const task = { id: t.id, title: t.title, class: t.class, branch: t.branch ?? '', files: Array.isArray(t.owned_files) ? t.owned_files : [] };
      const r = runSync('task.added', { task }, { ...deps, cfg: pre });
      lines.push(...r.warnings, ...r.ignored);
      // Of the powers only a plugin's actions are read here; the other keys are named as ignored above.
      const acts = r.runs.filter((x) => UH.parseAnswer(x.stdout).ignored.includes('actions'));
      if (acts.length) lines.push(...UP().applySync('task.added', acts, { ...env({ ...deps, cfg: pre }), task, start: deps.start, now: deps.now }).lines.map((l) => `NOTE ${l}`));
      if (!r.notes.length) continue;
      const at = new Date((deps.now ?? Date.now)()).toISOString();
      const rows = r.notes.map((n) => ({ hook: n.hook, note: `"${n.note}"`, at }));
      try {
        deps.edit?.((queue) => {
          const o = (queue?.tasks ?? []).find((x) => x?.id === t.id);
          if (o) o.hook_notes = [...(Array.isArray(o.hook_notes) ? o.hook_notes : []), ...rows].slice(-20);
          return null;
        });
      } catch {
        lines.push(`WARNING could not store the hook note on ${t.id}; it is only shown here.`);
      }
      for (const row of rows) lines.push(`Hook note on ${t.id} from ${row.hook}: ${row.note}`);
    }
  } catch {
    // error-ignored: a hook never fails the add
  }
  return lines;
}

module.exports = {
  STATE_FILE,
  PUSHED_KEEP,
  SYNC_EVENTS,
  HOOK_STOP_MARK,
  CREATED_MARK,
  emit,
  pushed,
  pulse,
  runSync,
  beforeMergeStep,
  batchBeforeMerge,
  beforeMergeApprove,
  mergeHookStop,
  worktreeCreated,
  worktreeStopToWaiting,
  taskAdded,
  changedFiles,
};
