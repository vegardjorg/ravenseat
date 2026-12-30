// =============================================================
// cli/merge/pullRequest.mjs: `ravenseat merge <id>` with merge.deliver "pull-request". After the checks of any merge
// (merge/mergeChecks.mjs) the task's open wiring goes on its branch, gated, the branch is sent and one ready pull request
// is opened, or the open one updated. It never merges one, sends the base branch, forces, or sends anything when a check
// stops or can not finish. A run after a stop finds what is already there, so no second pull request is opened.
//
// Used by: cli/merge.mjs (cmdMerge), merge/mergeChecks.mjs (deliverPreflight), merge/pullRequestFinish.mjs. The rules are
// in lib/pullRequest.js. Tested in tests/orchestrator/__tests__/prFlow.test.ts and prFlowFinish.test.ts.
// =============================================================

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { a, BASE, CLI, CONFIG, die, edit, FOLDER, git, GIT_ROOT, HERE, L, PREFIX, read, REMOTE, require, TRACK_BASE, val } from '../context.mjs';
import { cleanError, fetchBase, gitIn, PUSH_TIMEOUT_MS, shareDetail, surfaceStop } from '../autoPush.mjs';
import { BASE_SETUP } from '../baseHealth.mjs';
import { logTime, trackReport } from '../tracks.mjs';
import { gateChildTimeoutMs } from './evidence.mjs';
import { stagingCopy } from './mergeSteps.mjs';
import { openPrs, refuseOutside, repoOrStop, visibilityOf } from '../ghWrite.mjs';
import { ghRunner } from '../ghRun.mjs';

const AP = require('./lib/autoPush.js');
const GI = require('./lib/githubIssues.js');
const GO = require('./lib/ghOutbound.js');
const HELP = require('./lib/queueHelpers.js');
const MG = require('./lib/mergeGuard.js');
const PB = require('./lib/pushBatch.js');
const PRF = require('./lib/pullRequest.js');
const SS = require('./lib/secretScan.js');
const WA = require('./lib/wiringApply.js');
const WI = require('./lib/wiringItems.js');

export const LABEL = 'PULL REQUEST';
/** The guards with a project's own before.merge plugins in them, each of which has its own shorter limit. */
const GUARD_TIMEOUT_MS = 10 * 60_000;
const remote = REMOTE || 'origin';

/** Why gh gave no answer, with the fix, in one line. */
export function ghTrouble(r, repo) {
  const f = GI.failure(r.timedOut ? { err: 'timed out' } : r);
  if (f.kind === 'not-found') return `GitHub does not show ${repo} to this login. Fix: check the ${remote} remote and gh auth status`;
  if (f.kind === 'other') return `${f.message}. Fix: run gh pr list --repo ${repo} to see why`;
  return `${f.message}. Fix: ${f.fix}`;
}

/** The task's open pull request, or null; a lookup without an answer stops with `state` (what has been sent so far). */
function openPrOrStop({ id, run, repo, branch, state }) {
  const look = openPrs(run, repo, branch);
  if (!look.ok) die(`${LABEL}: ${id}: ${ghTrouble(look.r, repo)}, then ${CLI} merge ${id} again. ${state}`);
  return PRF.openPrOf(look.open, repo);
}

/**
 * The cheap reasons to stop, before any gate runs: the wrong place, no GitHub repo, no answer from the remote or gh, and
 * commits that are only on the local base, and what may not leave the machine. Nothing is changed but the remote-tracking
 * base and the owner's yes to a secret finding. `stop` judges the task itself (mergeChecks deliverStop), after the fetch.
 * @returns {Promise<string|null>} what to say when this very commit is in the open pull request already
 */
export async function deliverPreflight({ id, o, branch, tip, stop }) {
  refuseOutside(LABEL);
  const config = PRF.configStop(CONFIG, CLI);
  if (config) die(`STOP: ${config} Nothing was sent.`);
  const repo = repoOrStop(LABEL);
  const offline = fetchBase({ root: GIT_ROOT, folder: FOLDER, cfg: CONFIG });
  if (offline) die(`${LABEL}: ${id}: ${PRF.baseName(CONFIG)} could not be fetched: ${offline}. Check the network and your git login, then ${CLI} merge ${id} again. Nothing was sent.`);
  const why = stop();
  if (why) die(why);
  const count = (args) => {
    const n = git(['rev-list', '--count', tip, `^${TRACK_BASE}`, ...args]);
    if (!/^\d+$/.test(n ?? '')) die(`${LABEL}: ${id}: git could not count the commits of ${branch}. Nothing was sent; run ${CLI} merge ${id} again.`);
    return Number(n);
  };
  const localBase = git(['rev-parse', '-q', '--verify', `refs/heads/${BASE}`]);
  const foreign = localBase ? count([]) - count([`^refs/heads/${BASE}`]) : 0;
  if (foreign > 0)
    die(
      `${LABEL}: ${id}: ${branch} carries ${foreign} commit(s) that are only on your local ${BASE}, and they would be in the pull request. ` +
        `Take them out in a fix round (git rebase --onto ${PRF.baseName(CONFIG)} ${BASE} ${branch}), or get them onto ${PRF.baseName(CONFIG)} first. Nothing was sent.`,
    );
  const pr = openPrOrStop({ id, run: await ghRunner(), repo, branch, state: 'Nothing was sent.' });
  if (!PRF.isSent(o, tip)) {
    // Also before the gates: a finding is told at once, and the owner's yes to one is taken here.
    const from = git(['rev-parse', '-q', '--verify', `${TRACK_BASE}^{commit}`]);
    if (from && outboundOrStop({ id, tip, from, ask: true })) liftReceiveSecret(id, o);
    return null;
  }
  // The finish step (merge/pullRequestFinish.mjs) told what GitHub says before this; here only --dry comes past it.
  return pr
    ? `${LABEL} ALREADY OPEN: ${id}: ${pr.url} holds ${branch} at ${tip.slice(0, 12)}. Nothing new to send; your team reviews and merges it on GitHub.`
    : `${LABEL}: ${id}: ${o.pr.url} is no longer open on GitHub, and ${branch} has nothing new since. ${CLI} merge ${id} says what became of it. Nothing was sent.`;
}

/** merge-track.mjs's own guards (ownership, other owners, hotspots, before.merge plugins, baselines) against the pull request's base. */
function guardsOrStop({ id, branch, tip, allowGuard }) {
  const r = spawnSync(
    process.execPath,
    [path.join(HERE, 'merge-track.mjs'), branch, '--tip', tip, '--check-only', TRACK_BASE, ...(allowGuard ? ['--allow-guard'] : [])],
    { cwd: GIT_ROOT, encoding: 'utf8', windowsHide: true, timeout: GUARD_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
  );
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  if (out) console.log(out);
  if (r.error || r.status !== 0)
    die(`${LABEL}: ${id}: the merge guards ${r.error ? `did not finish (${r.error.message})` : 'stopped it (see above)'}. Nothing was sent.`, r.status || 1);
}

/**
 * Takes the owner's yes that these findings are a false alarm, given on this very call: --allow-secret --by owner, their
 * line in --owner-said, and in --reading the code of what was shown, so it never covers a finding nobody saw. The push
 * guard has checked that the line is the owner's and answers this (lib/approval/findings.js); an agent is denied the flag. True when it was given and is kept for this commit.
 */
function takeSecretYes({ id, scan, tip, code }) {
  const { raw, reading } = require('./lib/approval/ownerSaid.js').splitSaid(process.argv.slice(2));
  if (!a.includes('--allow-secret') || val('--by') !== 'owner' || !raw || !String(reading ?? '').includes(code)) return false;
  if (!PB.recordSecretYes({ cfg: CONFIG, folderOf: () => FOLDER, result: scan, tip }))
    die(`${LABEL}: ${id}: the owner's answer to ${code} could not be saved in ${FOLDER}. Nothing was sent; run the same command again.`);
  logTime(id, 'secret-overridden', `tip ${tip.slice(0, 12)}: ${code}, ${SS.holdFound(scan)}`);
  console.log(`WARNING: --allow-secret: ${code} counts as a false alarm on the owner's word, for ${tip.slice(0, 12)} only; logged as "secret-overridden".`);
  return true;
}

/** The owner's yes covers the same commit's record from receive too, so that stop is lifted as `ravenseat unblock` does. */
function liftReceiveSecret(id, o) {
  if (!o.secret_found && L.openBlockOf(o)?.code !== 'secret-found') return;
  const lift = (t) => {
    delete t.secret_found;
    if (L.openBlockOf(t)?.code === 'secret-found') L.closeBlock(t);
  };
  edit((queue) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (t) lift(t);
  });
  lift(o); // the caller judges this copy
}

/**
 * What may not leave the machine: private files and secrets in any commit the pull request would carry. True when only the
 * owner's recorded yes let the findings through. `ask`: before the gates, where this call's own yes is taken; the check
 * right before the push only reads the record. `items`: the WIRE items `tip` was made from, which no yes covers.
 */
function outboundOrStop({ id, tip, from, ask = false, items = null }) {
  const kept = shareDetail({ root: GIT_ROOT, folder: FOLDER, cfg: CONFIG, from, to: tip });
  if (kept) die(`${LABEL}: ${id}: ${kept} Nothing was sent.`);
  if (CONFIG.secretScan?.enabled === false) return false;
  let scan;
  try {
    scan = SS.scanRange({ cwd: GIT_ROOT, from, to: tip, setup: CONFIG.secretScan });
  } catch (e) {
    scan = { hits: [], incomplete: String(e?.message ?? e).split('\n')[0] };
  }
  if (scan.incomplete) die(`${LABEL}: ${id}: the secret scan did not finish (${scan.incomplete}). Nothing was sent; run ${CLI} merge ${id} again.`);
  if (!scan.hits.length) return false;
  if (PB.secretYesRecorded({ folder: FOLDER, result: scan, tip })) return true;
  // A yes covers only what was shown, so all of it is shown; a list too long for that has no yes.
  const found = SS.holdFound(scan);
  const code = SS.holdCode(scan, tip);
  if (ask && found !== null && takeSecretYes({ id, scan, tip, code })) return true;
  const shown = found ?? `${scan.hits.slice(0, 5).map(SS.hitText).join(', ')} and ${scan.hits.length - 5} more`;
  if (items)
    die(
      `${LABEL}: ${id}: possible secret(s) in the wiring (${items.join(', ')}): ${shown}. Nothing was sent. ` +
        `Change the WIRE line in the track's report and run ${CLI} receive ${id} again, or close the item: ${CLI} wiring ${id} <W> --reject "<reason>".`,
    );
  die(
    `${LABEL}: ${id}: possible secret(s) in its commits: ${shown}. Nothing was sent. ` +
      `Take it out of the commits: ${CLI} resume ${id} --reason fix; a real key must be changed too. ` +
      (found === null
        ? 'There are too many to answer as one false alarm.'
        : `If you think it is a false alarm, show the owner that and ask in chat "${require('./lib/approval/ownerSaid.js').secretQuestion(id, code)}" ` +
          `(an advice beside it: "Recommend: yes, because ..." or none). Only a plain yes passes, for this commit only. Then run ${CLI} merge ${id} --allow-secret --by owner ` +
          `--owner-said "<their line, word for word>" --reading "${code}: a false alarm" (logged as "secret-overridden").`),
  );
}

/** Sends the checked commit to the task's own branch, or stops with the remote's own words. */
function sendOrStop({ id, branch, tip }) {
  let argv;
  try {
    argv = AP.branchPushArgs({ remote, branch, sha: tip });
  } catch (e) {
    die(`${LABEL}: ${id}: ${e.message}. Nothing was sent.`);
  }
  const v = AP.verifyBranchPushArgs(argv, { branch, sha: tip, prefix: PREFIX, never: [BASE, CONFIG.productionBranch] });
  if (!v.ok) die(`${LABEL}: ${id}: the push would be ${v.reason}. Nothing was sent.`);
  // Again right before the push: the gates and the plugins ran code since the check at the start of the merge.
  const planted = surfaceStop({ folder: FOLDER, root: GIT_ROOT });
  if (planted) die(`${LABEL}: ${id}: ${planted.text} Nothing was sent.`);
  const r = gitIn(GIT_ROOT, argv, PUSH_TIMEOUT_MS);
  if (r.ok) return;
  if (r.timedOut) die(`${LABEL}: ${id}: the push took over ${PUSH_TIMEOUT_MS / 1000} seconds and was ended. ${id} stays ready: ${CLI} merge ${id} tries again.`);
  const says = AP.rejectionOf(r.err);
  if (says) die(`${LABEL}: ${id}: ${remote} refused ${branch}: ${cleanError(says)}. Nothing was sent; ${id} stays ready.`);
  if (AP.movedOn(r.err))
    die(
      `${LABEL}: ${id}: ${branch} on ${remote} has commits that are not in yours, and Ravenseat never forces. Merge them in with a fix round ` +
        `(git fetch ${remote}, git merge ${remote}/${branch}), or delete that branch on GitHub yourself, then ${CLI} merge ${id} again. Nothing was sent.`,
    );
  die(`${LABEL}: ${id}: the push failed: ${cleanError(r.err)}. ${id} stays ready: ${CLI} merge ${id} tries again.`);
}

/**
 * The task's open WIRE items as one commit on top of the reviewed tip, made and gated in a staging copy; null when there
 * are none. Nothing is sent and the branch stands still here: any stop leaves the items open. A run after a failed send
 * takes the same commit up again, only by the record in queue.json (a ref in git could be anybody's).
 * @returns {{ sha: string, items: string[], files: string[], gate: string }|null}
 */
function wireOrStop({ id, branch, tip, from, gate }) {
  const o = read().tasks.find((x) => x.id === id);
  const items = WI.openItems(o);
  if (!items.length) return null;
  const stop = (why, next = `Put it on ${branch} in a fix round (${CLI} resume ${id} --reason fix), then close the item: ${CLI} wiring ${id} <W> --done "<what>"`) =>
    die(`${LABEL}: ${id}: the wiring could not be put on ${branch}: ${why}. ${next}. Nothing was sent; the items stay open.`);
  const report = WA.needsReport(items) ? trackReport(o).report?.path : null;
  const reportText = report ? fs.readFileSync(report, 'utf8') : '';
  const protectedPaths = MG.withPaths(Array.isArray(CONFIG.protectedPaths) ? CONFIG.protectedPaths : undefined, HELP.customPaths(HELP.helperSetup(CONFIG, read())));
  /** Why the merge guard keeps this wiring commit back, or null: judged on git's own diff, as if the task owned nothing. */
  const guardWhy = (sha) => {
    const diff = git(['diff', '--name-status', '-z', '-M', tip, sha, '--']);
    if (!diff) return 'git could not tell what it changes';
    const g = MG.assessGuard({ changes: MG.readDiff(diff), protectedPaths, migrations: CONFIG.migrations });
    const kept = [...g.violations, ...g.guardWarned].map((x) => x.path);
    return kept.length ? `it changes ${kept.join(', ')}, which the merge guard protects` : null;
  };
  // The lines themselves, not only their ids: a new report can change an open item, which keeps its id.
  const lines = createHash('sha256').update(JSON.stringify([items.map((x) => [x.id, x.file, x.text, x.full]), reportText])).digest('hex');
  const last = o.pr?.next;
  if (last?.from === tip && last.lines === lines && git(['rev-parse', '-q', '--verify', `${last.sha}^`]) === tip) {
    const why = guardWhy(last.sha);
    if (why) stop(why);
    return last;
  }

  const gated = require('./lib/controls.js').commandsOf(CONFIG.gates?.quick).length > 0;
  const copy = stagingCopy({ what: 'wiring' });
  let r;
  try {
    const dir = copy.at(tip);
    r = WA.autoWire({
      id,
      items,
      reportText,
      protectedPaths,
      preSha: tip,
      hits: (text) => require('./lib/askBundle.js').redact(text).count,
      message: (task, applied) => `chore(${task}): add wiring ${applied.join(', ')}\n\nThe shared-file lines ${task} asked for, tested on its branch before it was sent.\n\nQueue: orchestrator`,
      io: {
        ...WA.copyIo({ git: WA.gitRun, dir, preSha: tip, config: CONFIG }),
        // The whole branch change against the remote base, not the wiring alone: the new tip is what the team gets.
        // The guard first: the gates would run what a protected file says.
        gate: (sha) => {
          const why = guardWhy(sha);
          if (why) return { ok: false, why };
          return gated
            ? WA.gateRun({
                id, folder: dir, preSha: from, sha, log: path.join(FOLDER, `pr-wire-${id}.log`),
                timeoutMs: gateChildTimeoutMs(require('./lib/gateBudget.js').capSec(CONFIG, BASE_SETUP.timeoutSec)),
              })
            : { ok: true };
        },
        headNow: () => git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]),
        fastForward: () => ({ ok: true }), // the branch follows once the commit is sent (bringWiringHome)
      },
    });
  } catch (e) {
    r = { kind: 'refused', reason: String(e?.message ?? e).split('\n')[0] };
  } finally {
    copy.remove();
  }
  if (r.kind === 'notrun') stop(r.reason, `Run ${CLI} merge ${id} again`);
  if (r.kind === 'moved') stop(`${branch} moved meanwhile`, `Run ${CLI} receive ${id}, then ${CLI} merge ${id}`);
  if (r.kind !== 'applied') stop(r.reason);
  const next = { from: tip, sha: r.sha, items: items.map((x) => x.id), lines, files: r.files, gate: gated ? 'green' : gate };
  edit((queue) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (t) t.pr = { ...t.pr, next };
  });
  console.log(`WIRING ${id}: ${r.applied.join(', ')} added in ${r.sha.slice(0, 12)} (${r.files.join(', ')})${gated ? ', quick gates green on it' : ''}.`);
  return next;
}

/**
 * Moves the local branch, and the worktree that holds it, up to the wiring commit that was sent. After the send and not
 * before it: the review counts for the reviewed tip, so a branch moved by a run that then failed would need a new review.
 * A move that fails is one line; the next run tries again. Only when the branch still stands on the reviewed commit.
 */
export function bringWiringHome({ branch, pr }) {
  const { delivered: from, head: to } = pr ?? {};
  if (!from || !to || from === to || !pr.wired?.includes(to)) return;
  if (git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) !== from) return;
  const wt = require('./lib/queueGit.js').readWorktrees(git).find((w) => w.branch === branch);
  const ok = wt ? gitIn(wt.path, ['merge', '--ff-only', '-q', to]).ok : git(['update-ref', `refs/heads/${branch}`, to, from]) !== null;
  if (!ok) console.log(`NB: ${branch} here is still at ${from.slice(0, 12)}, without the wiring commit ${to.slice(0, 12)} that was sent. Take it in: git merge --ff-only ${to.slice(0, 12)}${wt ? ` in ${wt.path}` : ''}.`);
}

/** The title and body, checked before anything is sent, so a stop here leaves nothing half done. */
function textOrStop({ o, tip, repo, gate, doneRan, wiring }) {
  const lines = (args) => {
    const out = git(args);
    return out === null ? null : out.split(/\r?\n/).filter(Boolean);
  };
  const issue = require('./lib/issueLink.js').issueView(o.issue);
  const text = GO.taskPr({
    id: o.id,
    title: o.title,
    subjects: lines(['log', '--no-merges', '--reverse', '--format=%s', `${TRACK_BASE}..${tip}`, '--']) ?? [],
    fileCount: lines(['diff', '--name-only', `${TRACK_BASE}...${tip}`, '--'])?.length ?? null,
    tip,
    base: BASE,
    gate,
    doneRan,
    wiring,
    acceptance: require('./lib/doneCheck.js').acceptanceList(o),
    // Another repo's issue may be private, and naming it here would show that it exists.
    issue: issue && issue.repo.toLowerCase() === repo.toLowerCase() ? issue.number : null,
    cfg: CONFIG,
  });
  const ok = GO.check({ ...text, cfg: CONFIG });
  if (!ok.ok) die(`${LABEL}: ${o.id}: the text of the pull request holds ${ok.problems.join(', ')}. Nothing was sent.`);
  return text;
}

/** Puts the wiring's line under the text of a pull request that was open already; the team may have edited that text, so it stays. */
function nameWiring({ run, repo, number, line }) {
  const at = [String(number), '--repo', repo];
  const r = run(['pr', 'view', ...at, '--json', 'body']);
  let body = null;
  try {
    body = r.code === 0 ? JSON.parse(r.out).body : null;
  } catch {
    body = null; // error-ignored: an answer that does not parse is no answer (false below)
  }
  if (typeof body !== 'string') return false;
  return body.includes(line) || run(['pr', 'edit', ...at, '--body', `${body}\n\n${line}`]).code === 0;
}

/**
 * Delivers one checked task (what mergeChecks returned). The merge lock is held throughout, so two runs of the same task
 * can not both open a pull request.
 */
export async function deliverPullRequest({ id, o, branch, trackTip: reviewed, allowGuard, gate: reviewedGate, doneRan }) {
  const repo = repoOrStop(LABEL);
  const run = await ghRunner();
  // The guards judge the track's own work, so they run before the wiring goes on top of it.
  guardsOrStop({ id, branch, tip: reviewed, allowGuard });
  const from = git(['rev-parse', '-q', '--verify', `${TRACK_BASE}^{commit}`]);
  if (!from) die(`${LABEL}: ${id}: ${TRACK_BASE} is not here. Run git fetch ${remote}, then ${CLI} merge ${id} again. Nothing was sent.`);
  outboundOrStop({ id, tip: reviewed, from });
  const wiring = wireOrStop({ id, branch, tip: reviewed, from, gate: reviewedGate });
  // On its own: the owner's yes to a finding names the reviewed commit and never covers this one.
  if (wiring) outboundOrStop({ id, tip: wiring.sha, from: reviewed, items: wiring.items });
  const tip = wiring?.sha ?? reviewed;
  const gate = wiring?.gate ?? reviewedGate;
  const text = textOrStop({ o, tip, repo, gate, doneRan, wiring });
  if (git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]) !== reviewed)
    die(`${LABEL}: ${id}: ${branch} moved after the checks. Nothing was sent; run ${CLI} receive ${id}, then ${CLI} merge ${id}.`);
  sendOrStop({ id, branch, tip });

  const sent = `${branch} is sent, but no pull request is recorded yet; the next run goes on from there.`;
  let pr = openPrOrStop({ id, run, repo, branch, state: sent });
  const updated = pr !== null;
  if (!pr) {
    const r = run(['pr', 'create', '--repo', repo, '--base', BASE, '--head', branch, '--title', text.title, '--body', text.body]);
    // No number in the answer: it may have been opened all the same (a time-out), so GitHub is asked, never a second create.
    pr = (r.code === 0 ? PRF.createdPrOf(r.out, repo) : null) ?? openPrOrStop({ id, run, repo, branch, state: sent });
    if (!pr) die(`${LABEL}: ${id}: the pull request was not opened: ${ghTrouble(r, repo)}, then ${CLI} merge ${id} again. ${sent}`);
  }
  edit((queue) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (!t) return;
    const now = new Date().toISOString();
    t.pr = PRF.prRecord(t.pr, { ...pr, repo, head: tip, now, delivered: reviewed, gate, wired: wiring?.sha });
    for (const item of wiring?.items ?? []) WI.closeItem(t, item, { commit: wiring.sha, now, by: 'merge' });
  });
  if (wiring) bringWiringHome({ branch, pr: { delivered: reviewed, head: tip, wired: [tip] } });
  if (wiring && updated && !nameWiring({ run, repo, number: pr.number, line: text.wiringLine }))
    console.log(`NB: ${pr.url} does not name the new wiring yet. Add this to its text on GitHub: ${text.wiringLine}`);
  logTime(id, updated ? 'pr-updated' : 'pr-opened', `#${pr.number}, tip ${tip.slice(0, 12)}`);
  const seen = updated ? null : { public: 'the repo is public, so anyone can read it', unknown: 'the repo may be public' }[visibilityOf(run)];
  console.log(
    `PULL REQUEST ${updated ? 'UPDATED' : 'OPENED'} ${id}: ${pr.url} (${branch} at ${tip.slice(0, 12)})${seen ? `; ${seen}` : ''}. ` +
      `Your team reviews and merges it on GitHub; ${id} stays in review and takes no review slot. Changes asked for: ${CLI} resume ${id} --reason fix, ` +
      `then ${CLI} receive ${id} and ${CLI} merge ${id} update the same pull request.`,
  );
}
