// =============================================================
// cli/advReview.mjs: the adversarial review's outside (ADV-REVIEW-1): git, the secret check, the time log, the transcripts
// and the processes, handed to lib/advReview.js, which holds every rule.
//
//   advReviewStep()                 one step of the pulse (cli/pulseCheck.mjs automaticSteps): what is due, and what to say
//   xreviewNow({ agents, from })    `ravenseat xreview now`: one review at once, also with the setting off
//   xreviewStatus()                 `ravenseat xreview status`: the count, the running review, the last result
//   xreviewRun(id, agent)           `ravenseat xreview run <id> <agent>`: the background process of an agent outside this
//                                   session, started by launch below; not for people
//
// An agent outside the session is started without a shell, with an argument list, a time limit and an environment that
// is an allowlist (lib/outsideEnv.js), so no token of this session reaches it.
//
// Used by: cli/xreview.mjs, cli/pulseCheck.mjs. Tested in: __tests__/xreviewFlow.test.ts, lib/__tests__/advReview.test.ts.
// =============================================================

import { spawn } from 'node:child_process';
import path from 'node:path';

import { BASE, CLI, CONFIG, die, FOLDER, GIT_ROOT, HERE, MAIN_TREE, require } from './context.mjs';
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

/** Runs a program to its end or the time limit: { code, tail, timedOut }. Never throws. */
function exec(command, args, { cwd, timeoutMs, envPass }) {
  return new Promise((resolve) => {
    const env = HW.hiddenWindowsEnv(require('./lib/outsideEnv.js').outsideEnv({ allowPass: envPass }));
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
    config: CONFIG,
    base: BASE,
    cli: CLI,
    now: () => Date.now(),
    git: gitLarge,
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
    resolve: (bin, script) => AR().findProgram(bin, { script }),
    exec,
  };
}

/** The pulse's step: { items, lines, marks }. Nothing from a track worktree: the state is the main session's. */
export function advReviewStep() {
  if (fromTrackWorktree()) return { items: [], lines: [], marks: [] };
  return AR().tick(deps());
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
    if (!AR().isAncestor(d, sha, tip)) die(`--from ${from} is not a commit on ${BASE}.`);
    return sha;
  }
  const s = stateHere();
  if (s.last && (s.base ?? BASE) === BASE && AR().isAncestor(d, s.last, tip)) return null;
  const { every } = AR().settingsOf(CONFIG);
  return line(['rev-parse', '-q', '--verify', `${tip}~${every}^{commit}`]) ?? line(['rev-list', '--max-parents=0', tip]);
}

/** `ravenseat xreview now [--agents a,b] [--from <commit>]`. */
export function xreviewNow({ agents, from }) {
  const d = deps();
  const set = AR().settingsOf(CONFIG);
  const named = agents === undefined ? null : String(agents).split(',').map((x) => x.trim()).filter(Boolean);
  if (!named && !set.enabled)
    die(`The automatic review is off, so name who reads the code: ${CLI} xreview now --agents <${AR().AGENTS.join('|')}>, one or two with a comma. codex sends the code to OpenAI, antigravity to Google.`);
  const list = named ?? set.agents;
  const pick = AR().chooseAgents(list);
  if (pick.error) die(`Nothing was started: ${pick.error}.`);
  stateHere();
  // A review that ended or died since the last pulse is settled first (what it says still comes in the next pulse).
  AR().tick({ ...d, config: { ...CONFIG, adversarialReview: { ...CONFIG.adversarialReview, enabled: false } } });
  const r = AR().start(d, { by: 'command', agents: list, from: startAfter(d, from) });
  if (!r.ok) die(`Nothing was started: ${r.reason.replace(/\.$/, '')}.`);
  const { running } = AR().readState(FOLDER);
  console.log(`${r.id}: ${Object.keys(running?.agents ?? {}).join(' and ')} on ${String(running?.from).slice(0, 12)}..${String(running?.to).slice(0, 12)}. The joint list comes in a pulse (XREVIEW IN).`);
  for (const x of r.refused) console.log(`Not started: ${x.name} (${x.reason}).`);
  if (r.left.length) console.log(`Not in it, for size: ${r.left.join(', ')}.`);
  const first = AR().startLine(d, running);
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
  if (!id || !agent) die(`${CLI} xreview run is started by the review itself; use ${CLI} xreview now.`);
  const r = await AR().runAgent(deps(), id, agent);
  if (!r.ok) die(`Not run: ${r.reason}.`);
  console.log(`${id} ${agent}: ${r.state}${r.reason ? ` (${r.reason})` : ''}`);
}
