// =============================================================
// cli/advReview.mjs: the adversarial review's outside (ADV-REVIEW-1): git, the secret check, the time log, the transcripts
// and the processes, handed to lib/advReview.js, which holds every rule.
//
//   advReviewStep()                 one step of the pulse (cli/pulseCheck.mjs automaticSteps): what is due, and what to say
//   advReviewBegin(ask)             one start from a push, a plan, an investigation or a class D+ task (ADV-TRIGGERS-1)
//   xreviewNow({ agents, from })    `ravenseat xreview now`: one review at once, also with the setting off
//   xreviewStatus()                 `ravenseat xreview status`: the count, the running review, the last result
//   xreviewRun(id, agent)           `ravenseat xreview run <id> <agent>`: the background process of an agent outside this
//                                   session, started by launch below; not for people. On a host that ends a run with
//                                   its command (AGY-WAIT-REST-1) launch starts nothing, and the command that asked for
//                                   the review and every pulse name this one for the orchestrator (runLines)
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

/** How long a review waits for an agent whose command nobody has run, as for the agent of a session (lib/advReview.js TOLD_HOURS). */
const UNRUN_MS = 3 * 60 * 60_000;

/** AGY-WAIT-REST-1: does the host end what a command started when the command ends (lib/waitMode.js)? Then launch starts nothing. */
const endsHere = () => require('./lib/waitMode.js').endsWithCommand(FOLDER);
/** Is this agent of a review one that `xreview run` must still be run for? */
const unrun = (a) => a?.state === 'waiting' && !a.pid && !a.session;

/** On such a host: one line with its command for each agent of the running review that nothing runs yet. Else []. */
function runLines() {
  if (!endsHere()) return [];
  const { running } = AR().readState(FOLDER);
  if (running?.status !== 'running') return [];
  return Object.entries(running.agents).filter(([, a]) => unrun(a))
    .map(([name]) => `XREVIEW RUN ${running.id} ${name}: nothing runs it yet, since ${require('./lib/waitMode.js').NOT_DETACHED}. Next, as a background command: ${CLI} xreview run ${running.id} ${name}`);
}

/**
 * Why the settings, as they are now, send this agent nothing for a review that started by itself, or null. A command may be run
 * long after the start, and the owner may have changed them since. A review started by command is never held to them.
 */
function turnedOff(run, name) {
  if (run.by === 'command') return null;
  const set = AR().settingsOf(CONFIG);
  if (run.by === 'start' ? !set.starts.includes(run.what?.kind) : !set.enabled) return 'this start was turned off in the settings before its command was run';
  return set.problem || !set.agents.includes(name) ? `${name} was taken out of the settings before its command was run` : null;
}

/** What becomes of an agent whose command is not to be run any more: it is not counted as sent to. */
const dropped = (reason) => ({ state: 'missing', unsent: true, reason });

/**
 * Before the agents nothing runs yet are looked at (a tick) or named (runLines). The time each has to start counts from the last
 * pulse, which names its command again: the orchestrator may be in a receive that takes longer than lib/advReview.js
 * PREPARE_MIN. After UNRUN_MS, or once the settings send it nothing (turnedOff), it is missing.
 */
function keepUnrun() {
  if (!runLines().length) return;
  AR().update(FOLDER, (s) => {
    const now = Date.now();
    const began = Date.parse(s.running?.at ?? '');
    const late = !Number.isFinite(began) || now - began >= UNRUN_MS ? `its command was not run within ${UNRUN_MS / 3_600_000} hours` : null;
    for (const [name, a] of Object.entries(s.running?.agents ?? {}).filter(([, x]) => unrun(x))) {
      const why = turnedOff(s.running, name) ?? late;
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

/** Runs a program to its end or the time limit: { code, tail, timedOut }. Never throws. */
export function exec(command, args, { cwd, timeoutMs, envPass }) {
  return new Promise((resolve) => {
    // The mark tells the hooks in that program that its prompt is not the owner's (lib/ownerWait.js isHelperRun).
    const extra = { [require('./lib/ownerWait.js').HELPER_RUN_ENV]: '1' };
    const env = HW.hiddenWindowsEnv(require('./lib/outsideEnv.js').outsideEnv({ extra, allowPass: envPass }));
    let tail = '';
    let timedOut = false;
    let timer = null;
    const end = (code) => {
      clearTimeout(timer);
      resolve({ code, tail, timedOut });
    };
    // POSIX: its own process group, so killTree ends what it started too.
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    for (const s of [child.stdout, child.stderr]) s?.setEncoding('utf8').on('data', (x) => (tail = (tail + x).slice(-TAIL)));
    child.on('error', (e) => {
      tail += `\n${e?.message ?? e}`;
      end(null);
    });
    child.on('close', end);
    timer = setTimeout(() => {
      timedOut = true;
      require('./lib/treeRun.js').killTree(child.pid);
      // Something it started may still hold the output: this process does not wait for it.
      for (const s of [child.stdout, child.stderr]) s?.destroy();
      end(null);
    }, timeoutMs);
  });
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
    return { items: [], lines: [`XREVIEW: the adversarial review was left out of this pulse (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}). Everything else goes on.`], marks: [] };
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
    if (r.state === 'sent' && !runs.length) return r; // sent before: it is over, or a command runs it now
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
    return die(`The state of the adversarial review in ${FOLDER} cannot be read, so nothing was done (${String(e?.message ?? e).split('\n')[0]}).`);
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
  if (!named && !set.enabled)
    die(`The automatic review is off, so name who reads the code: ${CLI} xreview now --agents <${AR().AGENTS.join('|')}>, one or two with a comma. codex sends the code to OpenAI, and its read-only sandbox can also read other files on this machine, .env files and privatePaths too; antigravity sends it to Google.`);
  const list = named ?? set.agents;
  const { model, problem } = named ? { model: null, problem: null } : set; // --agents comes before the route
  const pick = problem ? { error: problem } : AR().chooseAgents(list);
  if (pick.error) die(`Nothing was started: ${pick.error}.`);
  stateHere();
  // A review that ended or died since the last pulse is settled first (what it says still comes in the next pulse).
  // A start that waits stays in line behind this one (next: false).
  keepUnrun();
  AR().tick({ ...d, show: false, next: false, config: { ...CONFIG, adversarialReview: { ...CONFIG.adversarialReview, enabled: false } } });
  const r = AR().start(d, { by: 'command', agents: list, model, problem, from: startAfter(d, from) });
  if (!r.ok) die(`Nothing was started: ${r.reason.replace(/\.$/, '')}.`);
  const { running } = AR().readState(FOLDER);
  console.log(`${r.id}: ${Object.keys(running?.agents ?? {}).join(' and ')} on ${String(running?.from).slice(0, 12)}..${String(running?.to).slice(0, 12)}. The joint list comes in a pulse (XREVIEW IN).`);
  for (const x of r.refused) console.log(`Not started: ${x.name} (${x.reason}).`);
  if (r.left.length) console.log(`Not in it, for size: ${r.left.map((x) => JSON.stringify(x)).join(', ')}.`);
  for (const name of Object.keys(running?.agents ?? {})) {
    const note = running.agents[name].state === 'waiting' ? require('./lib/clients/index.js').clientFor(name).reviewNote : null;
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
  let off = null;
  AR().update(FOLDER, (s) => {
    const a = s.running?.id === id ? s.running.agents[agent] : null;
    off = unrun(a) ? turnedOff(s.running, agent) : null;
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
