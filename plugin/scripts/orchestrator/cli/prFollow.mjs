// =============================================================
// cli/prFollow.mjs: `ravenseat pr follow` asks GitHub once about each open pull request (merge.deliver "pull-request").
// A merged one is finished as `ravenseat merge <id>` does it. One that needs us gets a findings file and one pulse item
// with the command of its fix round. The pulse starts it in the background, at most every five minutes.
//
// It only reads on GitHub, and starts no agent. What people wrote there goes into the findings file as quoted data, never
// into a pulse line. What was seen is on task.pr; pr-follow.json holds only when it was asked and what to tell.
//
// Used by: queue.mjs, cli/pulseCheck.mjs, cli/orchestrator.mjs, cli/run.mjs (branchForRound). The rules are in
// lib/pullRequest.js. Tested in lib/__tests__/prFollow.test.ts and prFlowFinish.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { a, branchFor, CLI, CONFIG, die, edit, FOLDER, git, GIT_ROOT, HERE, queueBranchId, read, require } from './context.mjs';
import { cleanError, fetchBase, gitIn, PUSH_TIMEOUT_MS } from './autoPush.mjs';
import { ghRunner } from './ghRun.mjs';
import { refuseOutside } from './ghWrite.mjs';
import { ghTrouble } from './merge/pullRequest.mjs';
import { attemptRows, runningAttempt } from './tracks.mjs';

const PRF = require('./lib/pullRequest.js');
const GI = require('./lib/githubIssues.js');
const PS = require('./lib/pulseSaid.js');
const SF = require('./lib/stateFile.js');
const PR = require('./lib/parkReentry.js');
const { makeRunner } = require('./lib/conflictPredict.js');
const { MERGED_ACTION_EXIT } = require('./lib/mergedExit.js');

const DUE_MS = 5 * 60_000;
/** A closed one is asked about this seldom: someone may reopen it. GitHub silent this long gives one line. */
const HOUR_MS = 60 * 60_000;
/** A finish that keeps failing is told after this long: a busy lock or a slow remote passes by itself. */
const FINISH_TROUBLE_MS = 15 * 60_000;
const NEWS_MS = 24 * HOUR_MS;
const FINISH_TIMEOUT_MS = 10 * 60_000;
/** Where the pulse may start nothing in the background, it waits this long for the round. */
const INLINE_TIMEOUT_MS = 90_000;
/** `merge` while merges are paused: nothing is wrong, and the pause has its own line. */
const HELD_EXIT = 15;

export const STATE_FILE = 'pr-follow.json';
export const FINDINGS_DIR = 'pull-requests';
/** pulseSaid keys that start with "wake " are kept by every pulse that has no line for them. */
export const SAID_KEY = 'wake pr ';
const OFFLINE_KEY = `${SAID_KEY}offline`;

const msOf = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? t : null;
};
const older = (iso, ms, now) => {
  const t = msOf(iso);
  return t === null || now - t >= ms;
};

/** The tasks whose pull request is asked about now. */
export const toFollow = (tasks, now = Date.now()) =>
  (tasks ?? []).filter((o) => o.status === 'review' && o.pr?.number && (o.pr.state !== 'closed' || older(o.pr.checked_at, HOUR_MS, now)));

// ---- One round ---------------------------------------------------------------------------------------------------------

/** The comments a review left on single lines, or null. `gh pr view` does not have them. */
function lineComments(run, reviewId) {
  const query = 'query($id: ID!) { node(id: $id) { ... on PullRequestReview { comments(first: 50) { nodes { path line body } } } } }';
  const r = run(['api', 'graphql', '-f', `query=${query}`, '-f', `id=${reviewId}`]);
  try {
    const nodes = r.code === 0 ? JSON.parse(r.out)?.data?.node?.comments?.nodes : null;
    return Array.isArray(nodes) ? nodes : null;
  } catch {
    return null; // error-ignored: the findings file says that they could not be read
  }
}

/**
 * Who of those that ask for changes can write to the repo: review id to true or false. One call however many ask. An
 * answer that does not say it (a GitHub without the field) leaves them out, and unknown is never taken as access. null:
 * no answer from GitHub, so ask again later. `gh pr view` does not have it.
 */
function writeAccess(run, pr) {
  let answer;
  const [owner, name] = String(pr.repo).split('/');
  const query =
    'query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { ' +
    'reviews(last: 100, states: [CHANGES_REQUESTED]) { nodes { id authorCanPushToRepository } } } } }';
  const r = run(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr.number}`]);
  try {
    answer = JSON.parse(r.out);
  } catch {
    return null; // error-ignored: the caller says that GitHub gave no answer
  }
  if (r.code !== 0 && !Array.isArray(answer?.errors)) return null;
  const nodes = answer?.data?.repository?.pullRequest?.reviews?.nodes;
  const known = (Array.isArray(nodes) ? nodes : []).filter((n) => typeof n?.authorCanPushToRepository === 'boolean');
  return new Map(known.map((n) => [String(n.id), n.authorCanPushToRepository]));
}

/**
 * Asks about each pull request and says what follows. Everything it touches is passed in.
 * @param {{ tasks: object[], run: Function, now: string, base: string, isLive: (o: object) => boolean,
 *   isSent: (o: object) => boolean, save: (id: string, text: string) => string, scan?: Function }} x
 *   isLive: an agent works on it; isSent: the branch here is what was sent, so no finished round waits to go out
 * @returns {{ seen: { id: string, number: number, head: string, view: object, ask: object|null }[], merged: string[],
 *   trouble: string|null }}
 */
export function followRound({ tasks, run, now, base, isLive, isSent, save, scan = null }) {
  const out = { seen: [], merged: [], trouble: null };
  for (const o of tasks) {
    const r = run(['pr', 'view', String(o.pr.number), '--repo', o.pr.repo, '--json', PRF.VIEW_FIELDS]);
    let view = r.code === 0 ? PRF.viewOf(r.out, o.pr.number) : null;
    if (!view) {
      out.trouble ??= r.code === 0 ? `the answer about ${o.pr.url} could not be read` : ghTrouble(r, o.pr.repo);
      if (r.missing || r.timedOut) break; // the next one would wait just as long
      continue;
    }
    const live = isLive(o);
    if (view.state === 'merged') {
      // Not written here: the record says merged only once the finish has its proof.
      if (!live) out.merged.push(o.id);
      continue;
    }
    const access = view.state === 'open' && PRF.asksOf(view).length ? writeAccess(run, o.pr) : new Map();
    if (!access) {
      // Nothing is written, so what was asked or told before stays as it was.
      out.trouble ??= `who can write to ${o.pr.repo} could not be read`;
      continue;
    }
    view = PRF.withAccess(view, access);
    const needs = live || !isSent(o) ? [] : PRF.needsOf(o.pr, view);
    const keys = needs.map((n) => n.key);
    let ask = null;
    if (keys.length && keys.join() === (o.pr.ask?.keys ?? []).join()) ask = o.pr.ask;
    else if (keys.length) {
      const comments = new Map(needs.filter((n) => n.review).map((n) => [n.review.id, lineComments(run, n.review.id)]));
      const file = save(o.id, PRF.findingsText({ o, view, needs, base, comments, scan }));
      ask = { keys, head: view.head, words: PRF.needWords(needs, view, base), file, at: now };
    }
    out.seen.push({ id: o.id, number: o.pr.number, head: o.pr.head, view, ask });
  }
  return out;
}

/** Writes what was seen on the tasks, but for one that was sent again or had its round made meanwhile. */
export function applySeen(queue, seen, now) {
  for (const s of seen) {
    const t = queue.tasks.find((x) => x.id === s.id);
    if (t?.status !== 'review' || t.pr?.number !== s.number || t.pr.head !== s.head) continue;
    const open = s.ask?.keys.filter((k) => !(t.pr.handled ?? []).includes(k)) ?? [];
    t.pr = { ...PRF.seenRecord(t.pr, s.view, now), ask: open.length ? s.ask : null };
  }
}

/** What the end of a merged one gives to tell: { key, line }, or null when it is to be tried again quietly. */
export function finishNews(id, { code, out }, { since, now }) {
  const lines = String(out ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const told = lines.find((l) => l.startsWith(`MERGED ON GITHUB ${id}:`));
  if (code === 0 && told) {
    const left = lines.filter((l) => /not in the pull request/.test(l));
    return { key: `done ${id}`, line: [told, ...left, `Next: ${CLI} fill`].join(' ') };
  }
  if (code === MERGED_ACTION_EXIT && told) {
    const why = lines.filter((l) => l.startsWith('| ')).map((l) => l.slice(2)).join(' ');
    return { key: `open ${id}`, line: `${told} ${why}`.trim().slice(0, 1500) };
  }
  if (code === 0 || code === HELD_EXIT || older(since, FINISH_TROUBLE_MS, msOf(now)) === false) return null;
  return { key: `stopped ${id}`, line: `PR FINISH ${id}: merged on GitHub, but it could not be finished here: ${(lines.at(-1) ?? `exit ${code}`).slice(0, 600)} Next: ${CLI} merge ${id}` };
}

// ---- The state file ------------------------------------------------------------------------------------------------------

function readState(folder = FOLDER) {
  try {
    return SF.parseJson(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8')) ?? {};
  } catch {
    return {}; // error-ignored: no file yet, or unreadable: a round is due
  }
}

/** Never throws: a lost write means one round more, or one line said later. */
function changeState(fn, folder = FOLDER) {
  try {
    require('./lib/store/fileBackend.js').writeText(path.join(folder, STATE_FILE), `${JSON.stringify(fn(readState(folder)), null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** The state after a round: since when GitHub is silent, the finishes that failed, and what to tell for a day. */
export function nextState(was, { trouble, finished, now }) {
  const failing = {};
  const news = (was.news ?? []).filter((n) => !older(n.at, NEWS_MS, msOf(now)));
  for (const f of finished) {
    const since = was.finish_failing?.[f.id] ?? now;
    if (f.code !== 0) failing[f.id] = since;
    const n = finishNews(f.id, f, { since, now });
    const before = news.findIndex((x) => x.id === f.id);
    if (n && news[before]?.line !== n.line) {
      if (before >= 0) news.splice(before, 1);
      news.push({ id: f.id, ...n, at: now });
    }
  }
  return { ...was, trouble, failing_since: trouble ? (was.failing_since ?? now) : null, finish_failing: failing, news };
}

// ---- The command ---------------------------------------------------------------------------------------------------------

const branchOf = (o) => o.branch || branchFor(o.id);
const tipOf = (o) => git(['rev-parse', '-q', '--verify', `refs/heads/${branchOf(o)}`]);
const isSentHere = (o) => PRF.isSent(o, tipOf(o));
/** An agent works on it. A round that continues the agent that delivered opens no attempt: idleReview knows of it. */
export const isLiveHere = (o) => Boolean(runningAttempt(o, attemptRows([o]))) || !require('./lib/logic/conflicts.js').idleReview(o);

function saveFindings(id, text) {
  const dir = path.join(FOLDER, FINDINGS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id.replace(/[^\w.-]/g, '_')}.md`);
  fs.writeFileSync(file, text);
  return file;
}

/** `ravenseat merge <id>` in a process of its own: it takes the merge lock and may stop with an exit code. */
function finishHere(id) {
  const r = spawnSync(process.execPath, [path.join(HERE, 'queue.mjs'), 'merge', id, '--without-fill'], {
    cwd: GIT_ROOT, encoding: 'utf8', windowsHide: true, timeout: FINISH_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
  });
  return { id, code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}` : ''}` };
}

/** `ravenseat pr follow [--quiet]`. */
export async function cmdPrFollow() {
  const say = a.includes('--quiet') ? () => {} : (l) => console.log(l);
  refuseOutside('pr follow');
  if (!PRF.isOn(CONFIG)) die(`pr follow: tasks are not delivered as pull requests here (${PRF.KEY} is not pull-request), so there is nothing to follow.`);
  const now = new Date().toISOString();
  const tasks = toFollow(read().tasks);
  if (!tasks.length) return void say('No open pull request to follow.');
  changeState((s) => ({ ...s, tried_at: now }));
  const gh = await ghRunner();
  const run = (args) => gh(args, { env: { ...process.env, ...GI.POLL_ENV }, timeoutMs: GI.POLL_TIMEOUT_MS });
  const r = followRound({ tasks, run, now, base: PRF.baseName(CONFIG), isLive: isLiveHere, isSent: isSentHere, save: saveFindings });
  if (r.seen.length) edit((queue) => applySeen(queue, r.seen, now));
  const finished = r.merged.map(finishHere);
  changeState((s) => nextState(s, { trouble: r.trouble, finished, now }));
  for (const f of finished) say(f.out.trim());
  for (const s of r.seen) {
    const o = read().tasks.find((x) => x.id === s.id);
    if (o && PRF.unclearLine(o)) say(PRF.unclearLine(o));
    if (o?.pr) say(PRF.askLine(o, CLI) ?? `${o.id}: PR #${o.pr.number}: ${PRF.boardView(o.pr)?.words ?? o.pr.state} (${o.pr.url})`);
  }
  if (r.trouble) say(`GitHub gave no answer: ${r.trouble}. What was seen last stands.`);
}

// ---- The pulse -----------------------------------------------------------------------------------------------------------

/** Starts the round in the background; where the host ends such a run with the command, it runs here with a time limit. */
function kick() {
  const args = [path.join(HERE, 'queue.mjs'), 'pr', 'follow', '--quiet'];
  const env = { ...process.env, ...GI.POLL_ENV, QUEUE_WAIT: 'off' };
  if (require('./lib/waitMode.js').endsWithCommand(FOLDER)) {
    spawnSync(process.execPath, args, { stdio: 'ignore', windowsHide: true, timeout: INLINE_TIMEOUT_MS, env });
    return;
  }
  const child = spawn(process.execPath, args, require('./lib/hideWindows.cjs').hiddenStart({ detached: true, stdio: 'ignore', env }));
  child.on('error', () => {}); // error-ignored: the next pulse tries again
  child.unref();
}

/**
 * The pulse's lines from what is known, before the memory of what was said: { items, offline }.
 * @param {{ tasks: object[], state: object, now: number, isLive: (o: object) => boolean }} x
 */
export function pulseLines({ tasks, state, now, isLive }) {
  const open = tasks.filter((o) => o.status === 'review' && o.pr?.number);
  // What stopped a finish is old news once the task is done; that it is done stays news.
  const news = (state.news ?? []).filter((n) => String(n.key).startsWith('done ') || open.some((o) => o.id === n.id));
  const items = [
    ...news.map((n) => ({ id: n.id, line: n.line, once: { key: `${SAID_KEY}news ${n.id}`, sig: n.line, kind: 'owner' } })),
    ...open.filter((o) => o.pr.state === 'closed').map((o) => ({ id: o.id, line: PRF.closedLine(o, CLI), once: { key: `${SAID_KEY}closed ${o.id}`, sig: `${o.pr.url} ${o.pr.head}`, kind: 'owner' } })),
    ...open.filter((o) => PRF.unclearLine(o)).map((o) => ({ id: o.id, line: PRF.unclearLine(o), once: { key: `${SAID_KEY}unclear ${o.id}`, sig: o.pr.unclear.join(), kind: 'owner' } })),
    ...open.filter((o) => PRF.askLine(o) && !isLive(o)).map((o) => ({ id: o.id, line: PRF.askLine(o, CLI), once: { key: `${SAID_KEY}ask ${o.id}`, sig: o.pr.ask.keys.join(), kind: 'pr' } })),
  ];
  const silent = open.length && state.failing_since && older(state.failing_since, HOUR_MS, now);
  const offline = silent ? `PULL REQUESTS: no answer from GitHub since ${state.failing_since}: ${state.trouble}. What the board shows is from before that.` : null;
  return { items, offline };
}

/**
 * The pull requests in one pulse: starts a round when one is due, and gives what is new to tell. Nothing at all with the
 * setting off. `offline` false: the caller prints no display line, so none is marked as said. `remindMin`: when an
 * unhandled item is said again (default: pulseSaid's hour). Never throws.
 * @returns {{ items: { id: string, line: string }[], lines: string[], waits: Set<string> }} waits: the tasks that wait
 *   for people on GitHub, so no other line should ask for their merge
 */
export function prFollowStep(queue, { heldIds = new Set(), cursor = null, full = false, skip = false, offline = true, remindMin, now = Date.now(), start = kick } = {}) {
  const out = { items: [], lines: [], waits: new Set() };
  try {
    if (!PRF.isOn(CONFIG) || queueBranchId()) return out;
    let tasks = queue.tasks;
    if (toFollow(tasks, now).length && older(readState().tried_at, DUE_MS, now)) {
      // Saved before the start, so two pulses close together start one round.
      if (changeState((s) => ({ ...s, tried_at: new Date(now).toISOString() }))) start();
      tasks = read().tasks;
    }
    for (const o of tasks) if (o.status === 'review' && isSentHere(o)) out.waits.add(o.id);
    const l = pulseLines({ tasks, state: readState(), now, isLive: isLiveHere });
    const items = l.items.filter((x) => !heldIds.has(x.id));
    const once = new Map(items.map((x) => [x.line, x.once]));
    if (offline && l.offline) once.set(l.offline, { key: OFFLINE_KEY, sig: String(readState().failing_since), kind: 'owner' });
    const said = PS.apply(FOLDER, [...once.keys()], { cursor, full, skip, cli: CLI, once, remindMin, keep: (key) => !key.startsWith(SAID_KEY) || (!offline && key === OFFLINE_KEY) });
    out.items = items.filter((x) => !said.hidden.has(x.line));
    if (offline && l.offline && !said.hidden.has(l.offline)) out.lines.push(l.offline);
  } catch (e) {
    out.lines.push(`(the pull requests could not be read: ${e?.message ?? e})`);
  }
  return out;
}

// ---- Before a fix round --------------------------------------------------------------------------------------------------

/** A linked worktree has a git folder of its own; the main checkout's is the common one. No answer counts as the main one. */
function isLinked({ ok, out }) {
  const [own, common] = String(out ?? '').split(/\r?\n/);
  return ok && !!common && own !== common;
}

/**
 * The base and the task's branch as GitHub has them, before a round builds on them: commits someone else sent to the
 * branch are taken in when nothing here has parted from them, never by force. `holder` gives the worktree that has the
 * branch, or null, and throws when that is unknown: a branch is never moved under a worktree, nor in the main checkout.
 * @returns {{ stop: string|null, lines: string[] }} stop: a person must do something first
 */
export function branchForRound({ o, branch, holder = (b) => PR.holderOf(makeRunner(root), b), root = GIT_ROOT, cfg = CONFIG, dataFolder = FOLDER, git: g = gitIn, base = fetchBase }) {
  if (!PRF.isOpen(o)) return { stop: null, lines: [] };
  const remote = cfg.remote || 'origin';
  const there = `refs/remotes/${remote}/${branch}`;
  const offline = (why) => ({ stop: null, lines: [`NOTE ${o.id}: ${remote} could not be asked (${why}); the round starts from what is here.`] });
  const noBase = base({ root, folder: dataFolder, cfg });
  if (noBase) return offline(noBase);
  const fetched = g(root, ['fetch', '--no-tags', remote, `+refs/heads/${branch}:${there}`], PUSH_TIMEOUT_MS);
  if (!fetched.ok) return offline(cleanError(fetched.err) || 'git fetch failed');
  const tip = g(root, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]).out;
  const theirs = g(root, ['rev-parse', '-q', '--verify', there]).out;
  const holds = (ancestor, of) => g(root, ['merge-base', '--is-ancestor', ancestor, of]).ok;
  if (!tip || !theirs || holds(theirs, tip)) return { stop: null, lines: [] };
  const newer = `STOP: ${o.id}: someone sent commits to ${branch} on GitHub`;
  let folder;
  try {
    folder = holder(branch);
  } catch (e) {
    return { stop: `${newer}, and they were not taken in: ${e?.message ?? e}. Nothing was changed. Run this again.`, lines: [] };
  }
  if (!holds(tip, theirs))
    return { stop: `STOP: ${o.id}: ${branch} here and on GitHub have parted: both have commits the other has not. Nothing was changed. Merge ${remote}/${branch} into ${branch} in ${folder ?? 'a worktree of it'}, then run this again.`, lines: [] };
  if (folder && !isLinked(g(folder, ['rev-parse', '--git-dir', '--git-common-dir'])))
    return { stop: `${newer}, and they were not taken in: the main checkout (${folder}) has that branch. Nothing was changed. Switch it to another branch, then run this again.`, lines: [] };
  const moved = folder ? g(folder, ['merge', '--ff-only', theirs]) : g(root, ['update-ref', `refs/heads/${branch}`, theirs, tip]);
  if (!moved.ok) return { stop: `${newer}, and they could not be taken in here: ${cleanError(moved.err)}. Nothing was changed.`, lines: [] };
  return { stop: null, lines: [`${o.id}: took in the commits others sent to ${branch} on GitHub (${tip.slice(0, 7)} to ${theirs.slice(0, 7)}).`] };
}
