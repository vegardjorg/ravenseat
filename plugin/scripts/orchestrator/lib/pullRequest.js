// =============================================================
// pullRequest.js: the rules of merge.deliver "pull-request", where a finished task leaves as one pull request instead of
// a local merge. What is on, which base a track is measured against, what refuses, and what task.pr means.
//
// Why: with a protected main nobody can push the local base, so a local merge would pile up commits that never get out.
//
// Pure: no git, no network, no files. Used by: cli/context.mjs, prepare-track.mjs, cli/settings.mjs,
// cli/merge/, cli/merge.mjs, merge-track.mjs, cli/undo.mjs, cli/taskEdit.mjs, cli/pulse/, lib/logic/guards.js.
// Tested in tests/orchestrator/__tests__/prFlow.test.ts and prFlowFinish.test.ts.
// =============================================================
'use strict';

const KEY = 'merge.deliver';
const MODES = Object.freeze(['local', 'pull-request']);

/** Is a finished task delivered as a pull request here? Only the exact word turns it on. */
const isOn = (cfg) => cfg?.merge?.deliver === 'pull-request';

/**
 * The commit-ish a track starts from and is measured against. Off: the local base branch, as always. On: the remote's
 * base by its full name (a local branch called origin/main can not take its place), so a commit that is only on the
 * local base is never in a pull request.
 */
function trackBaseOf(cfg) {
  return isOn(cfg) ? `refs/remotes/${cfg.remote || 'origin'}/${cfg.baseBranch}` : cfg?.baseBranch;
}

/** The same base in words: origin/main, or main. */
const baseName = (cfg) => (isOn(cfg) ? `${cfg.remote || 'origin'}/${cfg.baseBranch}` : cfg?.baseBranch);

/** An automatic push of the base and pull requests for the same work: the pair that must not be on together. */
function conflictText(cfg, cli = 'ravenseat') {
  const mode = cfg?.push?.mode;
  if (!isOn(cfg) || !['threshold', 'per-merge'].includes(mode)) return null;
  return (
    `merge.deliver pull-request does not go with push.mode ${mode}: one sends the base branch, the other never does. ` +
    `Choose one: ${cli} settings set push.mode owner, or ${cli} settings set ${KEY} local.`
  );
}

/** Why the config as it stands can not deliver, or null. A misspelt value must not quietly merge locally. */
function configStop(cfg, cli = 'ravenseat') {
  const v = cfg?.merge?.deliver;
  if (v !== undefined && !MODES.includes(v))
    return `${KEY} is ${JSON.stringify(v)} in queue.config.json, which is not one of ${MODES.join(', ')}. Set it: ${cli} settings set ${KEY} local (or pull-request).`;
  return conflictText(cfg, cli);
}

/**
 * Why turning the setting on (or push.mode to automatic) is refused, or null.
 * @param {{ key: string, value: unknown, cfg: object, repo: string|null, cli?: string }} o  repo: owner/name of the
 *   remote when it is on GitHub
 */
function settingRefusal({ key, value, cfg, repo, cli = 'ravenseat' }) {
  const next =
    key === KEY
      ? { ...cfg, merge: { ...cfg?.merge, deliver: value } }
      : key === 'push.mode'
        ? { ...cfg, push: { ...cfg?.push, mode: value } }
        : null;
  if (!next) return null;
  const pair = conflictText(next, cli);
  if (pair) return `${pair} Nothing was changed.`;
  if (key === KEY && isOn(next) && !repo) {
    const remote = cfg?.remote || 'origin';
    return (
      `${KEY} pull-request needs a GitHub repo as the remote "${remote}", and there is none here. Add it ` +
      `(git remote add ${remote} https://github.com/<owner>/<repo>.git), then set this again. Nothing was changed.`
    );
  }
  return null;
}

/** What turning it on means, said once when it is set. */
const ON_LINE =
  "From now on ravenseat merge <id> sends that task's branch and opens one pull request with your GitHub login, with no " +
  'further question. It never merges a pull request, never sends the base branch and never forces.';

/** Does this change turn the setting on, so that it needs the owner's line? A misspelt value now counts as off. */
const turnsOn = ({ key, from, to }) => key === KEY && to === 'pull-request' && from !== 'pull-request';

/**
 * Why the change is refused without the owner's one chat line, or null (the rule of push.mode, lib/setupPresets.js
 * pushModeRefusal: recorded with the change, not proven). Turning it off, or setting it again, needs none.
 */
function ownerLineRefusal({ key, from, to, by = null, said = null, cli = 'ravenseat' }) {
  if (!turnsOn({ key, from, to }) || (by === 'owner' && said)) return null;
  return (
    `${KEY} pull-request sends branches and opens pull requests without a word from the owner each time, so the change itself needs one chat line where they ask for it. ` +
    `Nothing was changed. With their line: ${cli} settings set ${KEY} pull-request --by owner --owner-said "<their line, word for word>"`
  );
}

/** Has the task a pull request that was open when last seen? */
const isOpen = (o) => o?.pr?.state === 'open';

/**
 * Is this very commit in its pull request, with nothing new to deliver? Also one closed unmerged: only a person can go on
 * from there. `delivered` is the commit that was reviewed, when the wiring went on top of it (then `head` holds both).
 */
const isSent = (o, tip) =>
  ['open', 'closed'].includes(o?.pr?.state) && typeof tip === 'string' && tip !== '' && [o.pr.head, o.pr.delivered].includes(tip);

/**
 * Why this task can not go out as a pull request now, or null. Open WIRE items are no stop: they go on the branch first
 * (cli/merge/pullRequest.mjs wireOrStop).
 * @param {object} o  the task
 * @param {{ migrations?: boolean, cli?: string }} x  migrations: the task owns a migration block or its branch changes
 *   the migrations folder
 */
function taskStop(o, { migrations = false, cli = 'ravenseat' } = {}) {
  const local = `or deliver it locally (${cli} settings set ${KEY} local)`;
  if (migrations)
    return `STOP: ${o.id} has a database migration, and merge.deliver pull-request does not take those yet: the migration order is kept on the local base. Open its pull request by hand, ${local}. Nothing was sent.`;
  if (o.delivered_partial)
    return `STOP: ${o.id} is a PARTIAL delivery, and a pull request is opened only for finished work. Finish it first: ${cli} resume ${o.id} --reason context, then ${cli} receive ${o.id}. Nothing was sent.`;
  return null;
}

/** An open pull request as gh lists it, or null for anything else (a wrong shape, another host). */
function openPrOf(list, repo) {
  const x = Array.isArray(list) ? list[0] : null;
  const number = Number(x?.number);
  if (!Number.isInteger(number) || number < 1) return null;
  return { number, url: `https://github.com/${repo}/pull/${number}` };
}

/** The number in what `gh pr create` prints (the url of the new pull request), or null. */
function createdPrOf(out, repo) {
  const m = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(String(out ?? ''));
  return m && m[1].toLowerCase() === String(repo).toLowerCase() ? openPrOf([{ number: Number(m[2]) }], repo) : null;
}

/**
 * task.pr after a send. The same pull request keeps when it was opened; checks and the review decision were about the
 * commit before, so they start over. `wired`: the wiring commits Ravenseat made on the branch, `delivered` the reviewed
 * commit under the newest one, `gate` how the quick gates on `head` went.
 */
function prRecord(prev, { number, url, repo, head, now, delivered = head, gate = null, wired = null }) {
  const same = prev?.number === number && prev?.repo === repo;
  return {
    number,
    url,
    repo,
    head,
    delivered,
    gate,
    wired: [...new Set([...(prev?.wired ?? []), ...(wired ? [wired] : [])])],
    state: 'open',
    checks: null,
    decision: null,
    merge_commit: null,
    opened_at: (same && prev.opened_at) || now,
    checked_at: now,
  };
}

// ---- What became of it on GitHub ---------------------------------------------------------------------------------------

/** What `gh pr view <number> --json` is asked for (viewOf reads it). */
const VIEW_FIELDS = 'number,state,mergeCommit,headRefOid,baseRefName,reviewDecision,statusCheckRollup';
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const UNDER_WAY = new Set(['', 'PENDING', 'EXPECTED']);

/** The team's checks in one word: none, running, red or green. One red check counts before one that still runs. */
function checksOf(rollup) {
  const ends = (Array.isArray(rollup) ? rollup : []).map((c) => String(c?.conclusion || c?.state || '').toUpperCase());
  if (!ends.length) return 'none';
  if (ends.some((e) => !PASSED.has(e) && !UNDER_WAY.has(e))) return 'red';
  return ends.some((e) => UNDER_WAY.has(e)) ? 'running' : 'green';
}

/**
 * GitHub's answer about one pull request, or null when it is not one we can read: then nothing is known, so nothing may
 * change. A merged one without its merge commit and head is no proof, and counts as unreadable.
 * @returns {{ state: 'open'|'closed'|'merged', head: string, base: string, mergeCommit: string|null, checks: string,
 *   decision: string|null }|null}
 */
function viewOf(out, number) {
  let x = null;
  try {
    x = JSON.parse(String(out ?? ''));
  } catch {
    return null; // error-ignored: an answer that does not parse is no answer
  }
  const state = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' }[x?.state];
  if (!state || x.number !== number || !SHA.test(x.headRefOid ?? '') || typeof x.baseRefName !== 'string') return null;
  const mergeCommit = state === 'merged' ? x.mergeCommit?.oid : null;
  if (state === 'merged' && !SHA.test(mergeCommit ?? '')) return null;
  return { state, head: x.headRefOid, base: x.baseRefName, mergeCommit, checks: checksOf(x.statusCheckRollup), decision: x.reviewDecision || null };
}

/** task.pr after GitHub answered. The head is taken over only when it was merged: until then it is what was sent. */
function seenRecord(pr, view, now) {
  return {
    ...pr,
    state: view.state,
    checks: view.checks,
    decision: view.decision,
    checked_at: now,
    ...(view.state === 'merged' ? { merge_commit: view.mergeCommit, head: view.head } : {}),
  };
}

const CHECK_WORDS = { none: 'no checks', running: 'checks running', red: 'checks red', green: 'checks green' };
const REVIEW_WORDS = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'waiting for a review' };

/** The line for one that is still open. */
const openLine = (o, view) =>
  `PULL REQUEST ALREADY OPEN: ${o.id}: ${o.pr.url}: ${CHECK_WORDS[view.checks]}, ${REVIEW_WORDS[view.decision] ?? 'no review yet'}. ` +
  'Nothing new to send; your team reviews and merges it on GitHub.';

/** The line for one that was closed unmerged, with the ways on. */
const closedLine = (o, cli = 'ravenseat') =>
  `PULL REQUEST CLOSED: ${o.id}: ${o.pr.url} was closed without a merge. ${o.id} stays in review and nothing was deleted. ` +
  `Reopen it on GitHub, or start a fix round (${cli} resume ${o.id} --reason fix), or drop the task (${cli} set ${o.id} cancelled).`;

/** What was last known, for when GitHub gives no answer. */
const lastKnown = (pr) => `Last known: ${pr.state}, ${CHECK_WORDS[pr.checks] ?? 'checks not known'} (${pr.checked_at}). Nothing was changed.`;

/** The line when a task with an open pull request is cancelled, or null. */
const cancelLine = (o) => (isOpen(o) ? `NB: ${o.pr.url} is still open on GitHub and was left open: close it there if it is not wanted.` : null);

/** Why `undo <id>` can not take the work back, or null: it was merged on GitHub, so a local revert would reach nobody. */
const undoStop = (o, cli = 'ravenseat') =>
  o?.pr?.state === 'merged'
    ? `${cli} undo ${o.id}: it was merged on GitHub as ${o.pr.url}, so it is taken back there: press Revert on that page, or add a new task that reverts it. Nothing was done.`
    : null;

// ---- The wiring on a branch that comes back ------------------------------------------------------------------------------

/** The added and removed lines of one file's diff, in order of text, so the same edit on a moved file still matches. */
function editLines(diff) {
  const from = String(diff ?? '').search(/^@@ /m);
  return from < 0 ? [] : String(diff).slice(from).split(/\r?\n/).filter((l) => /^[+-]/.test(l)).sort();
}

/**
 * The shared files where all a branch changes is the wiring Ravenseat put there itself (task.pr.wired). After a fix round
 * the merge guards see that wiring as the track's own change; one line more in the file and it is the track's again.
 * `git(args)` gives stdout, or null when it failed (then the file is not left out).
 * @returns {Set<string>}
 */
function wiredOnly({ wired, against, tip, git }) {
  const shas = (Array.isArray(wired) ? wired : []).filter((s) => SHA.test(s));
  const files = new Set(shas.flatMap((s) => String(git(['diff', '--name-only', '-z', `${s}^`, s]) ?? '').split('\0').filter(Boolean)));
  const linesOf = (range, file) => editLines(git(['diff', '-U0', '--no-ext-diff', '--no-textconv', ...range, '--', `:(literal)${file}`]));
  return new Set(
    [...files].filter((file) => {
      const ours = shas.flatMap((s) => linesOf([`${s}^`, s], file)).sort();
      return ours.length > 0 && ours.join('\n') === linesOf([`${against}...${tip}`], file).join('\n');
    }),
  );
}

module.exports = {
  KEY, MODES, ON_LINE, isOn, trackBaseOf, baseName, conflictText, configStop, settingRefusal, turnsOn, ownerLineRefusal, isOpen, isSent, taskStop,
  openPrOf, createdPrOf, prRecord, VIEW_FIELDS, checksOf, viewOf, seenRecord, openLine, closedLine, lastKnown, cancelLine, undoStop, wiredOnly,
};
