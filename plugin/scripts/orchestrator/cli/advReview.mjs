// =============================================================
// cli/advReview.mjs: the adversarial review's outside (ADV-REVIEW-1): git, the secret check, the time log, the transcripts
// and the processes, handed to lib/advReview.js, which holds every rule.
//
//   advReviewStep()                 one step of the pulse (cli/pulseCheck.mjs automaticSteps): what is due, and what to say
//   advReviewBegin(ask)             one start from a push, a plan, an investigation or a class D+ task (ADV-TRIGGERS-1)
//   xreviewNow({ agents, from })    `ravenseat xreview now`: one review at once, also with the setting off
//   xreviewStatus()                 `ravenseat xreview status`: the count, the running review, the last result
//   xreviewRun(id, agent)           `ravenseat xreview run <id> <agent>`: the background process of an agent outside this
//                                   session, started by launch below; not for people
//
// An agent outside the session is started without a shell, with an argument list, a time limit and an environment that
// is an allowlist (lib/outsideEnv.js), so no token of this session reaches it.
//
// The findings of a review are checked by one more helper before anyone gets them (ADV-VERIFY-1, lib/advVerify.js); the
// start, the verdicts and the tasks of that check are handed over here too.
//
// Used by: cli/xreview.mjs, cli/pulseCheck.mjs. Tested in: __tests__/xreviewFlow.test.ts, lib/__tests__/advReview.test.ts,
// __tests__/advVerify.e2e.test.ts.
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

/** Starts `xreview run <id> <agent>` on its own. A start that fails is named by the review itself: nobody claimed it. */
function launch(id, agent) {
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
    isProtected: (file) => require('./lib/queueProposals.js').ownsProtected({ owned_files: [file] }, autoAcceptContext(read()).protectedPaths) !== null,
    hasTask: (id) => {
      const queue = read();
      return queue.tasks.some((t) => t.id === id) || require('./lib/queueArchive.js').archivedIds(queue).includes(id);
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
 * The pulse's step: { items, lines, marks }. Nothing from a track worktree: the state is the main session's. Never throws,
 * also when its own parts cannot be loaded. A run --once tick is not the orchestrator reading, so it claims no start line;
 * nor does a caller that prints nothing of it (`show` false: push-check while it waits).
 */
export function advReviewStep({ show = true } = {}) {
  try {
    if (fromTrackWorktree()) return { items: [], lines: [], marks: [] };
    return AR().tick({ ...deps(), show: show && process.env.QUEUE_TICK !== 'run-once' });
  } catch (e) {
    return { items: [], lines: [`XREVIEW: the adversarial review was left out of this pulse (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}). Everything else goes on.`], marks: [] };
  }
}

/**
 * One start of a review from a push, a plan, an investigation or a class D+ task (lib/advReview.js begin): { state, line, id? }.
 * Never throws and never waits for the review. With its switch off it reads nothing. For ADV-TRIGGERS-2, which calls it.
 */
export function advReviewBegin(ask) {
  try {
    if (fromTrackWorktree()) return { state: 'not-possible', line: 'XREVIEW: a track worktree starts no review.' };
    return AR().begin(deps(), ask);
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

/** `ravenseat xreview run <id> <agent>` (launch above). */
export async function xreviewRun(id, agent) {
  refuseInTrack('run');
  if (!id || !agent) die(`${CLI} xreview run is started by the review itself; use ${CLI} xreview now.`);
  const r = await AR().runAgent(deps(), id, agent);
  if (!r.ok) die(`Not run: ${r.reason}.`);
  console.log(`${id} ${agent}: ${r.state}${r.reason ? ` (${r.reason})` : ''}`);
}
