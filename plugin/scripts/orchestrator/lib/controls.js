// =============================================================
// controls.js: what checks this project's code automatically, and what a merged task was actually checked by.
//
// Why: a new user with no gates and no CI gets no signal that nothing checks the agents' code. Three places use this one
// answer: the push guard asks before a push with no gates (hook-push-guard.mjs, push.controlsWarning; no CI config is said by
// push-check and doctor, never asked about), ravenseat receive and ravenseat merge say what ran, and a missing control turns on the light review (the helper reviewer-light, lib/queueHelpers.js).
//
// Verification is a dimension of its own beside the task status (a task is `done` AND verified, audited or unverified):
//   verified    the configured checks passed. It never means the code is right.
//   audited     no check ran, but an agent reviewed the change. Never counted as verified.
//   unverified  nothing ran.
//
// The dismissal (`ravenseat controls dismiss`, owner decision 2026-11-18): in owner mode a push only happens on the owner's
// word, so the same question after every "push" is friction with no news in it. The owner can stop it for this project.
// It is state, not a setting: queue.json in the data folder (`controlsDismissed`, ignored by git, like `guidance`), so one
// person's dismissal never silences a colleague and queue.config.json stays the shared rules. It remembers WHAT was
// missing: with the gates in it no push asks again; a dismissal made while only CI was missing does not cover the gates, so
// a push asks if those go. The fact never goes: push-check and doctor keep one quiet line that names the undo (`ravenseat
// controls restore`), and push-check says it in full again when something else goes missing.
//
// ciHosts and readDismissal read the disk (a few stats and one small file, cheap enough for a hook).
// Tested in lib/__tests__/controls.test.ts and __tests__/queueGuidance.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The CI config files of the common hosts: [host, path from the root, is a folder of yml files]. */
const CI_FILES = [
  ['GitHub Actions', '.github/workflows', true],
  ['GitLab CI', '.gitlab-ci.yml'],
  ['Bitbucket Pipelines', 'bitbucket-pipelines.yml'],
  ['Azure Pipelines', 'azure-pipelines.yml'],
  ['CircleCI', '.circleci/config.yml'],
  ['Jenkins', 'Jenkinsfile'],
];

/** The hosts with a CI config under `root`. A file there does not prove that it runs on a push, only that CI is set up. */
function ciHosts(root) {
  return CI_FILES.filter(([, p, dir]) => {
    const full = path.join(root, p);
    try {
      return dir ? fs.readdirSync(full).some((f) => /\.ya?ml$/i.test(f)) : fs.statSync(full).isFile();
    } catch {
      return false;
    }
  }).map(([host]) => host);
}

/** The commands in a gate list (gates.quick or gates.full), without blanks. */
const commandsOf = (x) => require('./gateClass.js').commandsOf(x);

/** Is any gate command set up? */
const hasGates = (config) => commandsOf(config?.gates?.quick).length + commandsOf(config?.gates?.full).length > 0;

/** What is missing, in words for the owner: empty when both gates and CI are there. */
function missing(config, root) {
  return [...(ciHosts(root).length ? [] : ['no CI config']), ...(hasGates(config) ? [] : ['no gates'])];
}

/**
 * Why the light review (reviewer-light) runs for THIS delivery: empty only when ALL hold (LR-1, owner 2026-12-05):
 *   1. a CI config exists (as missing());
 *   2. gates.quick is not empty (gates.full alone does not count: receive and merge run only gates.quick);
 *   3. not every quick gate command is a no-op (lib/kickstart.js noOpCommands, RT-17);
 *   4. this delivery's quick gate record (gate_check at receive) is green with a positive `tests_seen` and no zero-test hit.
 * Anything unknown keeps it on: no record, a red one (NOT RUN and TIMEOUT are red in an evidence run), 0 tests, or a
 * count that could not be read (an unrecognised runner, a lint-only gate). Config alone never turns it off, so an empty
 * workflow file plus a `true` or lint gate no longer does. Used only where receive picks the reviewers; the push guard,
 * push-check and doctor keep missing(). Friction: a project whose runner prints no recognised count keeps the light
 * review (tokens, never a stop); `helpers off reviewer-light` turns it off on purpose. No setting: it is a computed state.
 * `packageJson` is the one at the delivered tip (the gate ran there); `packageJsonUnreadable` (git could not read it)
 * is unknown, so the review stays on (lr1 fix round 1 #2).
 * 5. the delivery did not change what the quick gate runs (gateInputsChanged below, lr2 #1): `packageJsonBase` is the
 * one at the fork point, `changedPaths` the files the delivered diff touches.
 * @param {{ config: object, root: string, gateRecord?: object|null, packageJson?: string|null,
 *   packageJsonUnreadable?: boolean, packageJsonBase?: string|null, packageJsonBaseUnreadable?: boolean,
 *   changedPaths?: string[] }} a
 * @returns {string[]}
 */
function lightReviewReasons({
  config,
  root,
  gateRecord = null,
  packageJson = null,
  packageJsonUnreadable = false,
  packageJsonBase = null,
  packageJsonBaseUnreadable = false,
  changedPaths = [],
}) {
  const out = ciHosts(root).length ? [] : ['no CI config'];
  const quick = commandsOf(config?.gates?.quick);
  if (!quick.length) {
    out.push(commandsOf(config?.gates?.full).length ? 'no quick gates (gates.full does not run per delivery)' : 'no gates');
    return out;
  }
  if (packageJsonUnreadable) {
    out.push('package.json at the delivered tip could not be read');
    return out;
  }
  if (require('./kickstart.js').noOpCommands(quick, packageJson).length === quick.length) {
    out.push('quick gates check nothing');
    return out;
  }
  if (gateInputsChanged({ quick, packageJson, packageJsonBase, packageJsonBaseUnreadable, changedPaths }))
    out.push('the delivery changed what the quick gate runs');
  const seen = gateRecord?.tests_seen;
  if (!gateRecord) out.push('the quick gate did not run on this delivery');
  else if (gateRecord.ok !== true) out.push('the quick gate was not green');
  else if (seen === 0 || (Array.isArray(gateRecord.zeroTests) && gateRecord.zeroTests.length)) out.push('no tests ran in the quick gate');
  else if (!Number.isInteger(seen) || seen < 0) out.push('no test count in the quick gate output');
  return out;
}

/** A package.json's `scripts` as one comparable string (keys sorted), '' with no file or no scripts, null when unreadable. */
function scriptsKey(text) {
  if (text == null) return '';
  try {
    const s = JSON.parse(text)?.scripts;
    if (s == null) return '';
    if (typeof s !== 'object' || Array.isArray(s)) return JSON.stringify(s);
    return JSON.stringify(Object.keys(s).sort().map((k) => [k, s[k]]));
  } catch {
    return null;
  }
}

/** A path as a gate command names it or git lists it: forward slashes, no ./ or quotes, lower case. */
const pathKey = (p) => String(p ?? '').replace(/^['"]|['"]$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();

/**
 * Did the delivered diff (fork point to tip) change what the quick gate runs? (lr2 #1, the lr1 re-review M1.)
 * The no-op check (kickstart.js noOpCommands) knows a few shapes only; a track that rewrites its own package.json can
 * make the gate print any count (`node -e "console.log(...)"`, `eslint . && echo ...`, a pretest echo, an echo behind
 * `npm test -- --run`). Instead of a growing list of shapes, any change of package.json `scripts` (any key, the parsed
 * objects compared, so formatting and key order do not count) or of a file a quick gate command names as a word keeps
 * the review on. An unreadable or unparseable package.json at either end counts as changed (fail closed).
 * reviewSignals gateFiles was not reused: it keeps code extensions only, so `bash tools/test.sh` would slip through.
 * Friction: a delivery that changes the scripts on purpose (a new lint script) gets the light review once (tokens,
 * never a stop). No setting: it only keeps a review on and never stops work; `helpers off reviewer-light` turns the
 * light review off on purpose. Limits: a file a script names (not the gate command), a config file the runner reads
 * (vitest.config.*) and a nested package.json behind `npm --prefix` are not followed.
 */
function gateInputsChanged({ quick, packageJson = null, packageJsonBase = null, packageJsonBaseUnreadable = false, changedPaths = [] }) {
  const tip = scriptsKey(packageJson);
  const base = packageJsonBaseUnreadable ? null : scriptsKey(packageJsonBase);
  if (tip === null || base === null || tip !== base) return true;
  const changed = new Set((changedPaths ?? []).map(pathKey));
  return quick.some((cmd) => cmd.split(/\s+/).some((tok) => tok && changed.has(pathKey(tok))));
}

/** The command that stops the question for this project, and its undo. `cli` is the CLI as the user runs it (cliCommand). */
const DISMISS = (cli = 'ravenseat') => `${cli} controls dismiss`;
const RESTORE = (cli = 'ravenseat') => `${cli} controls restore`;

/** How to get checks, for every client: the command first, the slash command for Claude Code. */
const addChecks = (cli = 'ravenseat') => `${cli} kickstart shows the next check to add, one step at a time (in Claude Code: /ravenseat:kickstart)`;

/**
 * The push guard's question for a project with no gates, or null when nothing is pushed. Never blocks: it is an "ask".
 * No CI config is no question at a push (PUSH-HOLDS-CUT-1): setup, doctor and push-check say it.
 */
function question({ commits, cli = 'ravenseat' }) {
  if (!commits) return null;
  return (
    `this push sends ${commits} commit(s) with no gates, so no gate of this project has checked this code. ` +
    `${addChecks(cli)}. ` +
    `${DISMISS(cli)} stops this question for this project (undo: ${RESTORE(cli)}); ` +
    '"push": { "controlsWarning": false } in queue.config.json turns it off for everyone. ' +
    'Push anyway?'
  );
}

/**
 * The dismissal stored in a queue (queue.json `controlsDismissed`), or null. Only a non-empty list of words counts: a
 * hand-edited or broken value is no dismissal, so the question shows (the safe side).
 * @returns {{ missing: string[], at: string|null }|null}
 */
function dismissalOf(queue) {
  const d = queue?.controlsDismissed;
  if (!d || !Array.isArray(d.missing)) return null;
  const words = d.missing.filter((w) => typeof w === 'string' && w);
  return words.length ? { missing: words, at: typeof d.at === 'string' ? d.at : null } : null;
}

/** For the places with no queue at hand (the push hook, push-check, doctor). Unreadable: null, so the question shows. */
function readDismissal(folder) {
  try {
    return dismissalOf(JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')));
  } catch {
    return null;
  }
}

/** Does the dismissal cover what is missing now? Only when every word was missing at the dismissal too. */
const covers = (dismissal, what) => Boolean(dismissal && what?.length && what.every((w) => dismissal.missing.includes(w)));

/** The quiet line push-check prints for a dismissed question: the fact and the undo, no advice. */
const dismissedLine = (what, cli = 'ravenseat') => `Controls: ${what.join(', ')} (dismissed for this project; undo: ${RESTORE(cli)}).`;

/**
 * The verification of a merge that went through (a red gate or done command never gets here).
 * `noVerdict`: why the project's quick gates gave no verdict (the time budget, deferred); never 'verified' then.
 * @param {{ quickGates: boolean, doneCommand: boolean, reviewed: boolean, noVerdict?: string|null }} ran
 * @returns {{ status: 'verified'|'audited'|'unverified', checks: string[], noVerdict?: string }}
 */
function verification({ quickGates, doneCommand, reviewed, noVerdict = null }) {
  const open = Boolean(quickGates && noVerdict);
  const checks = [...(quickGates && !open ? ['quick gates'] : []), ...(doneCommand ? ['done command'] : [])];
  const status = checks.length && !open ? 'verified' : reviewed ? 'audited' : 'unverified';
  return { status, checks: [...checks, ...(reviewed ? ['agent review'] : [])], ...(open ? { noVerdict } : {}) };
}

/** The line ravenseat merge prints for a verification. Quiet guidance (lib/guidance.js) keeps the fact and drops the advice. */
function verificationLine({ status, checks, noVerdict = null }, { quiet = false, cli } = {}) {
  if (noVerdict) return `MERGED, NOT VERIFIED: the quick gates gave no verdict: ${noVerdict}.${checks.length ? ` Passed: ${checks.join(', ')}.` : ''}`;
  if (quiet && status === 'audited') return 'Audited, not verified: an agent reviewed this change, but no check ran.';
  if (quiet && status === 'unverified') return 'Not verified: no gates, done command or agent review ran.';
  if (status === 'verified') return `Verified: your checks passed (${checks.join(', ')}). The code can still be wrong.`;
  if (status === 'audited') return `AUDITED, not verified: an agent reviewed this change, but no check ran. ${addChecks(cli)}.`;
  return `MERGED, NOT VERIFIED: no gates, no done command and no agent review ran. ${addChecks(cli)}.`;
}

/**
 * The line `ravenseat receive` prints when the light review starts (IN-12 #3): the reasons, then in plain words what
 * VERIFIED needs, what AUDITED holds back, and the step to VERIFIED. Text only, no setting.
 * @param {string[]} reasons what is missing (missing() above)
 * @param {string} [cli]
 */
function lightReviewLine(reasons, cli = 'ravenseat') {
  return (
    // lr1 fix round 1 #3: true for today's merge, which stamps VERIFIED for any passing quick gate
    // (cli/merge/afterMerge.mjs, a named follow-up).
    `Light review: ${reasons.join(', ')}. With no check that passed, the task becomes AUDITED, not VERIFIED; ` +
    'a quick gate or done command that passed still makes it VERIFIED, even one that checks nothing (a known gap). ' +
    "VERIFIED needs a check that ran and passed: the quick gates (gates.quick) or the task's done command. " +
    'AUDITED shows as "Audited" on the board, and the push guard asks before a push while the project has no gates; push-check names all that is missing. ' +
    `${addChecks(cli)}; the next merge after that is VERIFIED. ` +
    `${cli} helpers shows what it has cost; ${cli} helpers off reviewer-light turns it off.`
  );
}

/**
 * The line receive prints when the light review is on and would hit the task's class, but lightReviewReasons found
 * nothing missing (LR-1 #3): why it was skipped, so a K task without it is never silent. Text only, 0 tokens.
 * `run` is the gate record (kind, ran): a reused entry (ran false) is named as an earlier run of its kind on this commit.
 */
const lightReviewSkippedLine = (id, testsSeen, run = null) =>
  `No light review for ${id}: a CI config, quick gates that check something and ${testsSeen} test(s) green in ` +
  (run && run.ran === false
    ? `an earlier ${run.kind === 'full' ? 'full' : 'quick'} gate run on this commit (reused).`
    : "this delivery's quick gate.");

/** The line ravenseat receive prints when neither a gate nor a done command ran on the delivery. */
const noChecksLine = (id, { quiet = false, cli } = {}) =>
  quiet ? `${id}: no checks ran.` : `${id}: NO CHECKS RAN: gates.quick is empty and the task has no done command. ${addChecks(cli)}.`;

module.exports = {
  CI_FILES,
  ciHosts,
  commandsOf,
  hasGates,
  missing,
  lightReviewReasons,
  DISMISS,
  RESTORE,
  addChecks,
  question,
  dismissalOf,
  readDismissal,
  covers,
  dismissedLine,
  lightReviewLine,
  lightReviewSkippedLine,
  verification,
  verificationLine,
  noChecksLine,
};
