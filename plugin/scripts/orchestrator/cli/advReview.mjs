// =============================================================
// cli/advReview.mjs: the adversarial review's outside (ADV-REVIEW-1): git, the secret check, the time log, the transcripts
// and the processes, handed to lib/advReview.js, which holds every rule.
//
//   advReviewStep()                 one step of the pulse (cli/pulseCheck.mjs automaticSteps): what is due, and what to say
//   advReviewBegin(ask)             one start from a push, a plan, an investigation or a class D+ task (ADV-TRIGGERS-1)
//   xreviewNow({ agents, from })    `ravenseat xreview now`: one review at once, also with the setting off
//   xreviewStatus()                 `ravenseat xreview status`: the count, the running review, the last result
//   advReviewTurnedOn(config)       who reads the code, said when a setting turns the review on (XREVIEW-OTHER-MODEL-1)
//   advReviewChosen(config)         an agent was named in a setting: the one that was shown before is forgotten
//   xreviewRun(id, agent)           `ravenseat xreview run <id> <agent>`: the background process of an agent outside this
//                                   session, started by launch below; not for people. On a host that ends a run with
//                                   its command (AGY-WAIT-REST-1) launch starts nothing, and the command that asked for
//                                   the review and every pulse name this one for the orchestrator (runLines)
//   xreviewRun(id, 'check')         the same for the helper that checks the findings, on such a host (XREVIEW-AGY-AUTO-1)
//
// An agent outside the session is started without a shell, with an argument list, a time limit and an environment that
// is an allowlist (lib/outsideEnv.js), so no token of this session reaches it.
//
// The findings of a review are checked by one more helper before anyone gets them (ADV-VERIFY-1, lib/advVerify.js); the
// start, the verdicts and the tasks of that check are handed over here too.
//
// Used by: cli/xreview.mjs, cli/pulseCheck.mjs. Tested in: __tests__/xreviewFlow.test.ts, __tests__/waitModeFlow.test.ts, lib/__tests__/advReview.test.ts.
// =============================================================

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { autoAcceptContext, BASE, CLI, CONFIG, die, FOLDER, GIT_ROOT, HERE, MAIN_TREE, read, require } from './context.mjs';
import { addTask } from './kickstart.mjs';
import { autoEnv } from './pulse/act.mjs';
import { fromTrackWorktree } from './pulse/collect.mjs';
import { findTranscript, gitLarge, readTimeLog } from './tracks.mjs';

const HW = require('./lib/hideWindows.cjs');
const AR = () => require('./lib/advReview.js');

/** How much of a run's output is kept, to say why it failed. */
const TAIL = 4_000;
/** How long an agent that is talked to may take to end after its time is up, before this process goes on without it. */
const STOP_WAIT_MS = 20_000;

/** AGY-WAIT-REST-1: does the host end what a command started when the command ends (lib/waitMode.js)? Then launch starts nothing. */
const endsHere = () => require('./lib/waitMode.js').endsWithCommand(FOLDER);

/** The lines with a command the session must run: agentLines, and one for a check of the findings that is only prepared. */
function runLines() {
  const id = require('./lib/advVerify.js').toRun(deps(), AR().readState(FOLDER).result);
  return [...agentLines(), ...(id ? [`XREVIEW RUN ${id} check: nothing checks its findings yet. Next, as a background command: ${CLI} xreview run ${id} check`] : [])];
}

/** On such a host: one line with its command for each agent of the running review that nothing runs yet. Else []. */
function agentLines() {
  if (!endsHere()) return [];
  const { running } = AR().readState(FOLDER);
  if (running?.status !== 'running') return [];
  return Object.entries(running.agents).filter(([, a]) => AR().unrun(a))
    .map(([name]) => `XREVIEW RUN ${running.id} ${name}: nothing runs it yet, since ${require('./lib/waitMode.js').NOT_DETACHED}. Next, as a background command: ${CLI} xreview run ${running.id} ${name}`);
}

/** What becomes of an agent whose command is not to be run any more: it is not counted as sent to. */
const dropped = (reason) => ({ state: 'missing', unsent: true, reason });

/**
 * Before the agents nothing runs yet are looked at (a tick) or named (agentLines). The time each has to start counts from the last
 * pulse, which names its command again: the orchestrator may be in a receive that takes longer than lib/advReview.js
 * PREPARE_MIN. Once its command is not to be run any more (lib/advReview.js notRun), it is missing.
 */
function keepUnrun() {
  if (!agentLines().length) return;
  AR().update(FOLDER, (s) => {
    const now = Date.now();
    for (const [name, a] of Object.entries(s.running?.agents ?? {}).filter(([, x]) => AR().unrun(x))) {
      const why = AR().notRun(CONFIG, s.running, name, now, s.reader);
      Object.assign(a, why ? dropped(why) : { at: new Date(now).toISOString() });
    }
    return s;
  });
}

/**
 * Starts `xreview run <id> <agent>` on its own. A start that fails is named by the review itself: nobody claimed it. On a
 * host where it would end with this command nothing is started: runLines gives its command.
 */
function launch(id, agent) {
  if (endsHere()) return;
  const child = spawn(process.execPath, [path.join(HERE, 'ravenseat.mjs'), 'xreview', 'run', id, agent], HW.hiddenStart({
    cwd: MAIN_TREE, detached: true, stdio: 'ignore', env: autoEnv(), windowsHide: true,
  }));
  child.on('error', () => {}); // error-ignored: as above
  child.unref();
}

/** git's output, or null when it fails; with `timeoutMs` also when it takes longer. */
export function gitText(args, { timeoutMs } = {}) {
  if (!timeoutMs) return gitLarge(args);
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: GIT_ROOT, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  return r.error || r.status !== 0 ? null : r.stdout;
}

/**
 * The environment of an agent outside the session: an allowlist. The mark tells the hooks in that program that its prompt is not
 * the owner's (lib/ownerWait.js isHelperRun).
 */
const agentEnv = (envPass) =>
  HW.hiddenWindowsEnv(require('./lib/outsideEnv.js').outsideEnv({ extra: { [require('./lib/ownerWait.js').HELPER_RUN_ENV]: '1' }, allowPass: envPass }));

/**
 * Runs an agent that talks both ways (clients/acp/adapter.js reviewRun `talk`) to its end or the time limit: { code, tail,
 * timedOut } as exec, with `read` { text, failure, error } as an adapter's reviewAnswer, `used` { model, effort } as the agent
 * says them, and `prompted`: whether the prompt was sent. The sign-in of its provider can be a variable that only the user can
 * name, so tracks.launchEnvPass is passed too. `transport`, `pass` and `stopWaitMs`: the tests' own.
 */
export async function talk(command, args, { cwd, timeoutMs, envPass, talk: t, transport = t.transport, pass = CONFIG.tracks?.launchEnvPass, stopWaitMs = STOP_WAIT_MS }) {
  const read = { text: '', failure: null, error: null };
  const used = {};
  let prompted = false;
  let finished = false;
  let timedOut = false;
  let giveUp;
  const gone = new Promise((r) => (giveUp = r));
  const onEvent = (raw) => {
    const e = t.readEvent(raw);
    for (const k of ['model', 'effort']) if (e[k] !== undefined) used[k] = e[k];
    if (e.prompted) prompted = true;
    if (e.error != null) read.error = e.error;
    if (!e.finished) return;
    finished = true;
    Object.assign(read, { text: e.text ?? '', failure: e.failure ?? null });
  };
  const env = { ...t.envDefaults, ...agentEnv([...envPass, ...(Array.isArray(pass) ? pass : [])]) };
  const run = transport({ command, args, cwd, env, onEvent, session: t.session(env) });
  const result = (code, tail) => ({ code, tail: String(tail ?? '').slice(-TAIL), timedOut, read, used, prompted });
  const timers = [setTimeout(() => {
    timedOut = !finished; // an answer that is whole counts, also when the agent is slow to end
    run.stop();
    timers.push(setTimeout(() => {
      run.stop({ now: true });
      giveUp({ code: finished && !read.failure ? 0 : null });
    }, stopWaitMs));
  }, timeoutMs)];
  try {
    await run.start({ input: t.input });
    const { code } = await Promise.race([run.finish(), gone]);
    return result(code, run.errorText());
  } catch (e) {
    return result(null, e?.message ?? e);
  } finally {
    timers.forEach(clearTimeout);
  }
}

/**
 * Runs a program to its end or the time limit: { code, tail, timedOut }. `outFile`: a file that gets all of its stdout, which is then
 * not in the tail. Throws only when that file cannot be opened. `start` and `kill`: the tests' own.
 */
export function exec(command, args, { cwd, timeoutMs, envPass, outFile = null, start = spawn, kill = require('./lib/treeRun.js').killTree }) {
  return new Promise((resolve) => {
    const out = outFile ? fs.openSync(outFile, 'w') : null;
    const env = agentEnv(envPass);
    let tail = '';
    let timedOut = false;
    let timer = null;
    const end = (code) => {
      clearTimeout(timer);
      resolve({ code, tail, timedOut });
    };
    // POSIX: its own process group, so killTree ends what it started too.
    let child;
    try {
      child = start(command, args, { cwd, env, stdio: ['ignore', out ?? 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    } finally {
      if (out !== null) fs.closeSync(out); // the program has its own handle
    }
    for (const s of [child.stdout, child.stderr]) s?.setEncoding('utf8').on('data', (x) => (tail = (tail + x).slice(-TAIL)));
    child.on('error', (e) => {
      tail += `\n${e?.message ?? e}`;
      end(null);
    });
    child.on('close', end);
    timer = setTimeout(() => {
      timedOut = true;
      // Only while it runs: 'close' can come long after its exit, and by then its number can be another program's.
      if (child.exitCode == null && child.signalCode == null) kill(child.pid);
      // Something it started may still hold the output: this process does not wait for it.
      for (const s of [child.stdout, child.stderr]) s?.destroy();
      end(null);
    }, timeoutMs);
  });
}

/** low, ok or unknown: lib/clientQuota.js in a process of its own, since it waits (up to 15 seconds for one client) and a pulse step does not. */
function quotaState(name) {
  const ask = "require(process.argv[1]).quotaOf(process.argv[2], { folder: process.argv[3] }).then((q) => process.stdout.write(q.state))";
  const r = spawnSync(process.execPath, ['-e', ask, require.resolve('./lib/clientQuota.js'), name, FOLDER], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
  if (r.error || r.status !== 0) return 'unknown'; // as everywhere: a quota that cannot be read stops nothing
  return ['low', 'ok'].includes(r.stdout) ? r.stdout : 'unknown';
}

/** What lib/advReview.js is given (its header names each). */
function deps() {
  const secret = CONFIG.secretScan;
  return {
    folder: FOLDER,
    root: MAIN_TREE,
    config: CONFIG,
    base: BASE,
    cli: CLI,
    now: () => Date.now(),
    git: gitText,
    builders: (range) => {
      const queue = read();
      const task = (id) => queue.tasks.find((t) => t.id === id) ?? require('./lib/queueArchive.js').lookup(FOLDER, id);
      return AR().buildersOf({ git: gitText, task, cfg: CONFIG }, range);
    },
    quota: quotaState,
    scan: (from, to) => require('./lib/secretScan.js').scanRange({
      cwd: GIT_ROOT, from, to, setup: secret, testPrefix: typeof secret?.testPrefix === 'string' ? secret.testPrefix : '',
    }),
    launch,
    sessionAnswer: (x) => AR().sessionAnswer(x, {
      rows: readTimeLog({ from: x.from }),
      agentOf: (row) => {
        const file = findTranscript(row.agent_id, row);
        return file ? require('./lib/reportJoin.js').readAgent(file, require('./lib/clients/index.js').source(row)) : null;
      },
    }),
    alive: (holder) => require('./lib/pidIdentity.js').holderAlive(holder),
    append: (input) => require('./lib/findingLog.js').append(null, input),
    logged: (since) => require('./lib/findingLog.js').read(null, { since }).rows,
    resolve: (bin, script) => AR().findProgram(bin, { script }),
    exec,
    talk,
    probe: { root: MAIN_TREE },
    // ADV-VERIFY-1 (lib/advVerify.js): the helper that checks the findings, their verdicts and their tasks.
    startCheck: (x, o) => require('./lib/reviewerStart.js').startCheck(x, { root: MAIN_TREE, cfg: CONFIG, ...o }),
    checkRun: (prompt) => require('./lib/reviewerStart.js').checkRun(prompt),
    record: (id, verdict, reason) => require('./lib/advVerify.js').storeVerdict(id, verdict, reason),
    addTask: addFinding,
    isProtected: (files, text) => require('./lib/advVerify.js').namesProtected(files, text, autoAcceptContext(read()).protectedPaths, MAIN_TREE),
    hasTask: (id) => {
      const queue = read();
      return queue.tasks.find((t) => t.id === id) ?? require('./lib/queueArchive.js').archivedIds(queue).includes(id);
    },
  };
}

/** The task of a confirmed finding, through `ravenseat add` and its checks: { ok, output }. */
function addFinding(task, { approved }) {
  const { batched, ...rest } = task;
  const found = require('./lib/queueLogic.js').suggestProject(task, read().projects);
  // Lite mode has no batch queue.
  const own = { ...rest, ...(batched && !require('./lib/liteMode.js').isLite(CONFIG) ? { batched } : {}), ...(found?.pid && found.safe ? { project: found.pid } : {}) };
  return addTask(own, { approved });
}

/**
 * The pulse's step: { items, lines, marks, runs }. Nothing from a track worktree: the state is the main session's. Never throws,
 * also when its own parts cannot be loaded. A run --once tick is not the orchestrator reading, so it claims no start line;
 * nor does a caller that prints nothing of it (`show` false: push-check while it waits).
 * runs: items that come on every pulse (runLines).
 */
export function advReviewStep({ show = true } = {}) {
  try {
    if (fromTrackWorktree()) return { items: [], lines: [], marks: [] };
    keepUnrun();
    const out = AR().tick({ ...deps(), show: show && process.env.QUEUE_TICK !== 'run-once' });
    return { ...out, runs: runLines() };
  } catch (e) {
    return { items: [], lines: [`XREVIEW: the external review was left out of this pulse (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}). Everything else goes on.`], marks: [] };
  }
}

/**
 * One start of a review from a push, a plan, an investigation or a class D+ task (lib/advReview.js begin): { state, line, id? }.
 * Never throws and never waits for the review. With its switch off it reads nothing. For ADV-TRIGGERS-2, which calls it.
 * AGY-WAIT-REST-1: on a host that ends a run with its command the line also has the commands that run the agents. push-check
 * waits for a review in one of three states (lib/advReview.js pushReview); `named` is none of them, because the session cannot
 * run those commands while push-check holds it.
 */
export function advReviewBegin(ask) {
  try {
    if (fromTrackWorktree()) return { state: 'not-possible', line: 'XREVIEW: a track worktree starts no review.' };
    if (AR().settingsOf(CONFIG).starts.includes(ask?.kind)) keepUnrun();
    const r = AR().begin(deps(), ask);
    if (!['started', 'waiting', 'sent'].includes(r.state) || !endsHere()) return r;
    const runs = runLines();
    if (r.state === 'sent' && !agentLines().length) return r; // sent before: it is over, or a command runs it now
    const push = ask?.kind === 'push';
    return { ...r, ...(push ? { state: 'named' } : {}), line: [r.line, ...(push ? ['push-check does not wait for it: its list comes in a pulse.'] : []), ...runs].join(' ') };
  } catch (e) {
    return { state: 'not-possible', line: `XREVIEW: the review could not be started (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}).` };
  }
}

/** now and run send code, so they refuse in a track worktree, also one with a detached HEAD. */
function refuseInTrack(what) {
  if (fromTrackWorktree()) die(`${CLI} xreview ${what} cannot run from inside a track worktree; the owner runs it.`);
}

/** The state, or a refusal that names the file when it cannot be read. */
function stateHere() {
  try {
    return AR().readState(FOLDER);
  } catch (e) {
    return die(`The state of the external review in ${FOLDER} cannot be read, so nothing was done (${String(e?.message ?? e).split('\n')[0]}).`);
  }
}

/** The commit a review by command starts after: --from, else null for the last reviewed one, else everyCommits back. */
function startAfter(d, from) {
  const line = (args) => String(d.git(args) ?? '').trim().split('\n').pop() || null;
  const tip = AR().tipOf(d);
  if (!tip) die(`git cannot read ${BASE}, so nothing was started.`);
  if (from !== undefined) {
    const sha = from && !from.startsWith('-') ? line(['rev-parse', '-q', '--verify', `${from}^{commit}`]) : null;
    if (!sha) die(`--from takes a commit on ${BASE}.`);
    const on = AR().isAncestor(d, sha, tip);
    if (on === null) die(`git could not tell if --from ${from} is on ${BASE}, so nothing was started. Try again.`);
    if (!on) die(`--from ${from} is not a commit on ${BASE}.`);
    return sha;
  }
  const s = stateHere();
  const on = s.last && (s.base ?? BASE) === BASE ? AR().isAncestor(d, s.last, tip) : false;
  if (on === null) die(`git could not tell if the last reviewed commit is on ${BASE}, so nothing was started. Try again.`);
  if (on) return null;
  const { every } = AR().settingsOf(CONFIG);
  return line(['rev-parse', '-q', '--verify', `${tip}~${every}^{commit}`]) ?? line(['rev-list', '--max-parents=0', tip]);
}

/** `ravenseat xreview now [--agents a,b] [--from <commit>]`. */
export function xreviewNow({ agents, from }) {
  refuseInTrack('now');
  const d = deps();
  const set = AR().settingsOf(CONFIG);
  const named = agents === undefined ? null : String(agents).split(',').map((x) => x.trim()).filter(Boolean);
  // This session's own agent stays with its provider; started by another client, Claude Code is one more company.
  const claude = require('./lib/clients/index.js').runsAsAgent('claude') ? '' : '; claude sends it to Anthropic, with tools that can only read';
  if (!named && !set.enabled)
    die(`The automatic review is off, so name who reads the code: ${CLI} xreview now --agents <${AR().agentIds().join('|')}>, one or two with a comma. ${AR().goesWhere()}${claude}.`);
  const { agents: chosen, model, effort, problem } = named ? AR().namedSet(CONFIG, named) : set;
  let list = chosen;
  if (!named && !set.chosen) {
    const reads = AR().withReader(d, set, { from: startAfter(d, from) ?? stateHere().last, to: AR().tipOf(d) });
    if (reads.why) die(`Nothing was started: ${reads.why}.`);
    list = reads.set.agents;
  }
  const pick = problem ? { error: problem } : AR().chooseAgents(list);
  if (pick.error) die(`Nothing was started: ${pick.error}.`);
  stateHere();
  // A review that ended or died since the last pulse is settled first (what it says still comes in the next pulse).
  // A start that waits stays in line behind this one, and the count starts none (next: false).
  keepUnrun();
  AR().tick({ ...d, show: false, next: false });
  const r = AR().start(d, { by: 'command', agents: list, model, effort, problem, from: startAfter(d, from) });
  if (!r.ok) die(`Nothing was started: ${r.reason.replace(/\.$/, '')}.`);
  const { running } = AR().readState(FOLDER);
  console.log(`${r.id}: ${Object.entries(running?.agents ?? {}).map(([name, a]) => AR().startText(name, a)).join(' and ')} on ${String(running?.from).slice(0, 12)}..${String(running?.to).slice(0, 12)}. The joint list comes in a pulse (XREVIEW IN).`);
  for (const x of r.refused) console.log(`Not started: ${x.name} (${x.reason}).`);
  if (r.left.length) console.log(`Not in it, for size: ${r.left.map((x) => JSON.stringify(x)).join(', ')}.`);
  for (const name of Object.keys(running?.agents ?? {})) {
    const note = running.agents[name].state === 'waiting' ? AR().noteOf(d, name) : null;
    if (note) console.log(`${name}: ${note}`);
  }
  // Started from the board (ADV-REVIEW-2): nobody there starts an agent, so the line is left for the next pulse.
  if (process.env.RAVENSEAT_SURFACE === 'board') return;
  for (const x of runLines()) console.log(x);
  const first = AR().claimStart(d, r.id);
  if (!first) return;
  console.log(first);
  AR().told(d, r.id);
}

/**
 * Says who reads the code and which company gets it, after a setting turned the review on (cli/settings.mjs, also for the board).
 * `config`: with the new setting. Never throws: with nothing shown, no start picks a client by itself.
 */
export function advReviewTurnedOn(config) {
  try {
    for (const l of AR().turnedOn({ ...deps(), config })) console.log(l);
  } catch (e) {
    console.log(`Who reads the code could not be found (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}), so nothing is sent until you turn it on again or name one with ${CLI} settings set adversarialReview.agents.`);
  }
}

/**
 * An agent was named in the settings (cli/settings.mjs): the client that was shown before is forgotten at once, not at the next pulse.
 * Never throws and says nothing: a state that cannot be read starts no review either.
 */
export function advReviewChosen(config) {
  try {
    AR().forgetReader({ folder: FOLDER, config });
  } catch {
    // error-ignored: the next tick and the next start do it too (lib/advReview.js)
  }
}

/** `ravenseat xreview status`. */
export function xreviewStatus() {
  stateHere();
  console.log(AR().statusLines(deps()).join('\n'));
}

/**
 * Waits for the run of this agent that another command holds: what became of it, or null when no live run has it. A run that
 * was killed is `missing`, never answered. A review that a pulse has joined meanwhile is gone from the state: `over`.
 */
async function joinRun(id, agent) {
  const { alive } = deps();
  const now = () => {
    const { running } = AR().readState(FOLDER);
    return running?.id === id ? running.agents[agent] : null;
  };
  const live = (a) => a?.state === 'waiting' && Boolean(a.pid) && alive({ pid: a.pid, started: a.at });
  let a = now();
  if (!live(a)) return null;
  console.log(`${id} ${agent}: it runs already in another command, and this one waits for it.`);
  while (live(a)) {
    await new Promise((r) => setTimeout(r, 1000));
    a = now();
  }
  if (!a) return { state: 'over' };
  return a.state === 'waiting' ? { state: 'missing', reason: 'its run stopped before it answered' } : a;
}

/** `ravenseat xreview run <id> <agent>` (launch above, or the command runLines names). */
export async function xreviewRun(id, agent) {
  refuseInTrack('run');
  if (!id || !agent) die(`${CLI} xreview run is started by the review itself; use ${CLI} xreview now.`);
  if (agent === 'check') {
    const done = await require('./lib/advVerify.js').runCheck(deps(), id).catch((e) => die(`Not run: ${String(e?.message ?? e).split('\n')[0]}.`));
    console.log(done.line);
    console.log(`Next: ${CLI} pulse-check (it reads the answer and gives the checked list).`);
    return;
  }
  let off = null;
  AR().update(FOLDER, (s) => {
    const a = s.running?.id === id ? s.running.agents[agent] : null;
    off = AR().unrun(a) ? AR().turnedOff(CONFIG, s.running, agent, s.reader) : null;
    if (!off) return null;
    Object.assign(a, dropped(off));
    return s;
  });
  if (off) die(`Not run, and nothing was sent: ${off}.`);
  const own = await AR().runAgent(deps(), id, agent);
  const r = own.ok ? own : endsHere() ? await joinRun(id, agent) : null;
  if (!r) die(`Not run: ${own.reason}.`);
  console.log(`${id} ${agent}: ${r.state}${r.reason ? ` (${r.reason})` : ''}`);
  if (endsHere()) console.log(`Next: ${CLI} pulse-check (it gives the joint list when every agent is done).`);
}
