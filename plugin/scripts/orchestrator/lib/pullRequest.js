// =============================================================
// pullRequest.js: the rules of merge.deliver "pull-request", where a finished task leaves as one pull request instead of
// a local merge. What is on, which base a track is measured against, what refuses, and what task.pr means.
//
// Why: with a protected main nobody can push the local base, so a local merge would pile up commits that never get out.
//
// Pure: no git, no network, no files. Used by: cli/context.mjs, prepare-track.mjs, cli/settings.mjs,
// cli/merge/mergeChecks.mjs, cli/merge/pullRequest.mjs, cli/merge.mjs, cli/pulse/, lib/logic/guards.js.
// Tested in tests/orchestrator/__tests__/prFlow.test.ts.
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

/** Is this very commit what the open pull request holds? Then there is nothing new to deliver. */
const isSent = (o, tip) => isOpen(o) && typeof tip === 'string' && tip !== '' && o.pr.head === tip;

/**
 * Why this task can not go out as a pull request now, or null.
 * @param {object} o  the task
 * @param {{ openWire?: { file?: string|null }[], migrations?: boolean, cli?: string }} x  migrations: the task owns a
 *   migration block or its branch changes the migrations folder
 */
function taskStop(o, { openWire = [], migrations = false, cli = 'ravenseat' } = {}) {
  const local = `or deliver it locally (${cli} settings set ${KEY} local)`;
  if (migrations)
    return `STOP: ${o.id} has a database migration, and merge.deliver pull-request does not take those yet: the migration order is kept on the local base. Open its pull request by hand, ${local}. Nothing was sent.`;
  if (o.delivered_partial)
    return `STOP: ${o.id} is a PARTIAL delivery, and a pull request is opened only for finished work. Finish it first: ${cli} resume ${o.id} --reason context, then ${cli} receive ${o.id}. Nothing was sent.`;
  if (openWire.length) {
    const files = [...new Set(openWire.map((w) => w.file).filter(Boolean))];
    return `STOP: ${o.id} has ${openWire.length} open WIRE item(s)${files.length ? ` (${files.slice(0, 5).join(', ')})` : ''}: put them on its branch first, then ${cli} merge ${o.id} again. Nothing was sent.`;
  }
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
 * commit before, so they start over.
 */
function prRecord(prev, { number, url, repo, head, now }) {
  const same = prev?.number === number && prev?.repo === repo;
  return {
    number,
    url,
    repo,
    head,
    state: 'open',
    checks: null,
    decision: null,
    merge_commit: null,
    opened_at: (same && prev.opened_at) || now,
    checked_at: now,
  };
}

module.exports = {
  KEY, MODES, ON_LINE, isOn, trackBaseOf, baseName, conflictText, configStop, settingRefusal, turnsOn, ownerLineRefusal, isOpen, isSent, taskStop,
  openPrOf, createdPrOf, prRecord,
};
