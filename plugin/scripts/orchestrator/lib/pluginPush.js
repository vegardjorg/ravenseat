// =============================================================
// pluginPush.js: the pushes a plugin asks for that pass the push rules (PLUGIN-PUSH-1, owner 23.12). The user-facing
// reference is plugin/docs/queue/plugins.md (Push past the rules).
//
//   push-override   { "push-override": { "branch": "x" } } or { "tag": "v1" }     a plain push, none of our checks, not even the
//                                                                                secret scan. One hooks.log row
//   push-force      { "push-force": { "branch": "x" } } or { "delete": "x" }      a forced push, or deleting a remote branch. The
//                                                                                old commit is logged BEFORE it runs
// The power push (one push that follows every rule) is not here: userHookPowers.js judgePush.
//
// WHO MAY: only a plugin with the word in its "may" list in the main folder's queue.config.json.
// LIMITS (plugins.md): Claude's main session can write the word straight into that file, and the files of a plugin that is on
// can be edited in place. Nobody is asked about either (owner 23.12): the push guard asks only about `ravenseat plugins`.
// The main folder is the one git names (homeOf), and the list, the log, the lock and the pause are read there: not through
// QUEUE_CONFIG, QUEUE_FOLDER or QUEUE_ROOT, which whoever starts a queue command can set, and git gets neither GIT_DIR nor
// GIT_CONFIG_* (gitOwnEnv). A clone is a project of its own.
// The list is read again here, after the wait for the lock, so what the caller says never gives a power. In a linked worktree
// (a track's) nothing is pushed. The push guard is not changed and not asked: it judges the commands of Claude and of the
// agents, and those are refused as before. This file has no command line of its own on purpose: one would be a way past the
// guard for anyone who can start node.
// WHAT RUNS: git with a full refspec (refs/heads/x:refs/heads/x), so a name is never read as an option, a "+" or another
// target. git check-ref-format judges the name. The project's own pre-push hook still runs, and so do the remote's rules.
// THE LEASE: a forced push names the commit this repository last saw on the remote (its tracking ref) in
// --force-with-lease. It is the commit that is logged, so what is overwritten is always known here, and can be put back while
// git still has the commit. A remote that has moved since then refuses.
// ONE AT A TIME: under the push lock of the background push (autoPush.js LOCK_NAME). The wait does not block the process:
// the reader of watched events (pluginPump.js) runs this too. At most one push of a plugin waits. A push that fails is logged
// and never tried again. A merge that met the lock left its own push pending: that one is started when the lock is free.
//
// Used by: userHookPowers.js (requestsOf, applyAll). Tested in tests/orchestrator/lib/__tests__/pluginPush.test.ts, and
// with the real git in autoPushRun.test.ts there.
// =============================================================
'use strict';

const path = require('node:path');
const UH = require('./userHooks.js');

const OVERRIDE = 'push-override';
const FORCE = 'push-force';
/** What each word's answer can name, and how the line about a wrong one shows it. */
const FIELDS = Object.freeze({ [OVERRIDE]: Object.freeze(['branch', 'tag']), [FORCE]: Object.freeze(['branch', 'delete']) });
const WORDS = Object.freeze(Object.keys(FIELDS));
const NAME_MAX = 200;

const LOOK_MS = 2_000;
const WAIT_MAX_MS = 10 * 60_000;
const LOCAL_MS = 30_000;
const PUSH_MS = 5 * 60_000;
const KEEP_BYTES = 8 * 1024;

/**
 * The value of a "push-override" or "push-force" key, read: exactly one field, with a name. Pure.
 * @returns {{ ask: { what: 'branch'|'tag'|'delete', name: string }|null, problem: string|null }}
 */
function readAsk(word, v) {
  const keys = v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [];
  const [what] = keys;
  const name = keys.length === 1 && FIELDS[word].includes(what) ? v[what] : null;
  if (typeof name === 'string' && name.length <= NAME_MAX && /^[^-\p{Cc}][^\p{Cc}]*$/u.test(name)) return { ask: { what, name }, problem: null };
  return { ask: null, problem: `${word} must be ${FIELDS[word].map((f) => `{ "${f}": "<name>" }`).join(' or ')}` };
}

const refOf = ({ what, name }) => `${what === 'tag' ? 'refs/tags/' : 'refs/heads/'}${name}`;

/** The git arguments of one push. old: the commit a forced push may overwrite, null for none. Pure. */
function pushArgv(word, ask, { remote, old = null }) {
  const ref = refOf(ask);
  const lease = word === FORCE ? [`--force-with-lease=${ref}:${old ?? ''}`] : [];
  // push.followTags and push.recurseSubmodules in the user's config would take along what was not asked for.
  return ['push', '--no-follow-tags', '--recurse-submodules=no', ...lease, '--', remote, ask.what === 'delete' ? `:${ref}` : `${ref}:${ref}`];
}

/**
 * Why git said no, in one line, without the name and password a remote's address may hold. Not notBuilding.js whyOf: that one
 * takes the first line of a decision's text, this one reads the result of a git run.
 */
function whyOf(r) {
  if (r.refused) return r.refused;
  if (r.timedOut) return `stopped after ${PUSH_MS / 60_000} minutes`;
  const lines = String(r.stderr ?? '').replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, '$1***@').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.some((l) => l.includes('(stale info)'))) return 'the remote has commits this repository has not fetched, or the branch is gone there. Look at them first (git fetch)';
  const told = lines.filter((l) => /rejected|fatal|error|denied|stopped/i.test(l));
  return (told.length ? told : lines).slice(0, 3).join(' | ') || `exit ${r.exit}`;
}

/** Is this folder a linked worktree, or one that cannot be read? */
function isWorktree(dir) {
  const { inWorktree, realPath } = require('./clients/trust.cjs');
  const real = realPath(dir);
  // inWorktree looks from a file's folder.
  return !real || inWorktree(path.join(real, 'x'));
}

/**
 * The main folder git names for `root`, with its own config and data folder, or null outside git. error: the config file is
 * there and cannot be read. queueConfig.js config() and dataFolder() are not used: they follow QUEUE_CONFIG and QUEUE_FOLDER.
 */
function homeOf(root) {
  const PR = require('./projectRoot.js');
  const main = PR.gitTree(root)?.main;
  if (!main) return null;
  const KK = require('./queueConfig.js');
  const { own, error } = KK.readConfigFile(PR.configHome(main).configFile);
  const cfg = KK.resolveOwn(KK.merge(KK.STANDARD, own), own);
  return { main, cfg, error, folder: path.join(main, cfg.dataFolder) };
}

/**
 * The user's environment without the names that send git to another repository or give it another config: a git hook or whoever
 * starts a queue command can set them, and the push must be from the folder and to the remote homeOf read.
 */
const gitOwnEnv = (env) =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|SHALLOW_FILE|REPLACE_REF_BASE|CONFIG(?:_.*)?)$/i.test(k)));

/** Starts the background push that a merge left pending because this push had the lock (since: when it was taken). */
async function startPending({ main, cfg, folder }, since, trigger) {
  const { pathToFileURL } = require('node:url');
  const AUTO = await import(pathToFileURL(path.join(__dirname, '..', 'cli', 'autoPush.mjs')).href);
  const state = AUTO.readStatus(folder);
  const left = Date.parse(state?.pending_at);
  if (state?.pending_tip && Number.isFinite(left) && left >= since) (trigger ?? AUTO.triggerAutoPush)({ cfg, folder, root: main });
}

/** Every power the plugin has on any entry in this config. */
function powersIn(cfg, name) {
  const entries = [...Object.values(UH.readHooks(cfg).hooks).flat().filter((e) => e.plugin === name), ...UH.readWatchers(cfg).watchers.filter((w) => w.name === name)];
  return entries.flatMap((e) => e.may ?? []);
}

/**
 * One push for a plugin, that userHookPowers.js vet has let through. Never throws.
 * @param {{ word: string, ask: { what: string, name: string }, entry: object, event: string, root: string, folder: string }} job
 *   folder: the caller's data folder, used only for the log line when the main folder's is not known
 * @param {{ log?: (row: object) => boolean, now?: () => number, ended?: () => boolean, env?: object, cwd?: string,
 *   run?: Function, sleep?: (ms: number) => Promise<void>, trigger?: Function }} o log: true means the row was written
 *   (default: hooks.log of the main folder); ended: the process that runs this is ending, so do not wait any longer; run:
 *   pluginPump.js runProgram; trigger: cli/autoPush.mjs triggerAutoPush
 * @returns {Promise<{ line: string, pushed: boolean }>}
 */
async function pushFor({ word, ask, entry, event, root, folder }, o) {
  const { now = Date.now, ended = () => false, env = process.env, cwd = process.cwd() } = o;
  const run = o.run ?? require('./pluginPump.js').runProgram;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const UP = require('./userHookPowers.js');
  let home = null;
  const log = o.log ?? ((r) => UH.appendLog(home && !home.error ? home.folder : folder, r));
  /** Writes one row. False when it was not written, or when what is stored has lost `holds` (a note that was withheld or cut). */
  const row = (result, detail, holds = '') => {
    const r = UP.powerRow({ event, hook: entry.name, power: word, result, detail: UH.cleanNote(detail), now: now() });
    return r.detail.includes(holds) && log(r) === true;
  };
  const say = (result, text) => {
    const line = `your hook ${entry.name} (${word}): ${text}`;
    row(result, line);
    return { line, pushed: result === 'power' };
  };
  const QL = require('./queueLock.js');
  let lock = null;
  let got = null;
  let since = 0;
  let turn = null; // this plugin's one place in the wait
  let turnLock = null;
  const leaveTurn = () => {
    if (turn?.ok) QL.release(turnLock, turn.me);
    turn = null;
  };
  try {
    home = homeOf(root);
    if (isWorktree(root) || isWorktree(cwd)) return say('power-refused', 'a track worktree gets no power from a plugin: nothing was pushed');
    if (!home) return say('power-refused', 'the project folder is not in a git repository: nothing was pushed');
    if (home.error) return say('power-refused', 'queue.config.json cannot be read: nothing was pushed');
    lock = path.join(home.folder, require('./autoPush.js').LOCK_NAME);
    turnLock = path.join(home.folder, `plugin-push-${entry.plugin}.lock`);
    const began = now();
    for (;;) {
      since = Date.now(); // before the lock is taken: a merge can meet it from that moment
      got = QL.acquire(lock, { waitMs: 0, meta: { command: 'plugin push' } });
      if (got.ok) break;
      turn ??= QL.acquire(turnLock, { waitMs: 0, meta: { command: 'plugin push waits' } });
      if (!turn.ok) return say('power-refused', 'another push of this plugin waits already: nothing was pushed');
      if (ended() || now() - began >= WAIT_MAX_MS) return say('power-failed', `another push was running for ${Math.round((now() - began) / 60_000)} minutes: nothing was pushed`);
      await sleep(LOOK_MS);
    }
    leaveTurn();

    const { cfg, error } = homeOf(home.main);
    if (error) return say('power-refused', 'queue.config.json cannot be read: nothing was pushed');
    if (!UP.hasPower(powersIn(cfg, entry.plugin), word)) return say('power-refused', `its may list has no "${word}": nothing was pushed`);
    const paused = require('./pluginActions.js').pauseOf(home.folder, entry.plugin);
    if (paused) return say('power-refused', `it is paused (${paused.reason}): nothing was pushed`);

    const remote = cfg.remote || 'origin';
    // git never asks for a login here: nobody would see the question.
    const gitEnv = require('./gitSync.js').quietGitEnv(gitOwnEnv(UH.chainEnv(entry, env)));
    const git = (args, timeoutMs = LOCAL_MS) => run({ argv: ['git', ...args], input: '', cwd: home.main, env: gitEnv, timeoutMs, keepOut: KEEP_BYTES });
    const good = (r) => r.exit === 0 && !r.timedOut && !r.refused;
    const ref = refOf(ask);
    const named = await git(['check-ref-format', ref]);
    if (!good(named)) return say('power-failed', named.exit === 1 ? `"${ask.name}" is not a name git accepts: nothing was pushed` : `${whyOf(named)}: nothing was pushed`);

    let old = null;
    if (word === FORCE) {
      const tracking = `refs/remotes/${remote}/${ask.name}`;
      const seen = await git(['for-each-ref', '--format=%(objectname) %(refname)', tracking]);
      if (!good(seen)) return say('power-failed', `the old commit could not be read (${whyOf(seen)}): nothing was pushed`);
      // for-each-ref gives the refs below a name too.
      old = seen.stdout.split(/\r?\n/).find((l) => l.endsWith(` ${tracking}`))?.split(' ')[0] ?? null;
      if (!old && ask.what === 'delete') return say('power-failed', `${ask.name} on ${remote} is not known here (run git fetch first): nothing was deleted`);
      const back = old ? `old commit ${old}. To put it back: git push --force ${remote} ${old}:${ref}` : `no old commit is known for ${ask.name} on ${remote}`;
      if (!row('power-started', `${ask.what === 'delete' ? 'Deletes' : 'Force pushes'} next, ${back}`, old ?? ''))
        return say('power-failed', 'the old commit could not be logged: nothing was pushed');
    }

    const r = await git(pushArgv(word, ask, { remote, old }), PUSH_MS);
    const did = ask.what === 'delete' ? `deleted ${ask.name} on ${remote}` : `${word === FORCE ? 'force pushed' : 'pushed'} ${ask.name} to ${remote}${word === FORCE ? '' : ' with no checks'}`;
    const was = old ? ` (old commit ${old})` : '';
    return good(r) ? say('power', `${did}${was}`) : say('power-failed', `git push of ${ask.name} to ${remote} failed: ${whyOf(r)}`);
  } catch (e) {
    return say('power-failed', `the push could not be done (${String(e?.message ?? e).slice(0, 160)})`);
  } finally {
    leaveTurn();
    if (got?.ok) {
      QL.release(lock, got.me);
      try {
        await startPending(home, since, o.trigger);
      } catch {
        // error-ignored: the merge's push stays pending, and the next merge or push-check says so
      }
    }
  }
}

module.exports = { WORDS, WAIT_MAX_MS, readAsk, pushArgv, pushFor };
