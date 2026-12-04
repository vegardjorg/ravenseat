// =============================================================
// scripts/orchestrator/lib/trackDiff.js: which files a merged track branch itself changed.
//
// WHY: some gates want to know which files the track has changed (e.g. to run only the affected tests, or to
// separate an error the track introduced from an error that already existed in the base). In a track worktree it is easy:
// base...HEAD plus the working tree. But when `queue.mjs merge` runs the gates on baseBranch AFTER the merge, HEAD equals
// base and the list is empty, so the gates would think the track changed nothing.
//
// HOW: the merge step remembers the branch's fork point (merge-base against baseBranch BEFORE the merge) and the branch tip,
// and passes them to the gates as `--track-base <sha> --track-tip <sha>`. The branch's own changes are then the diff
// separator...tip. We use the tip and not HEAD, because separator..HEAD on baseBranch also includes other tracks merged
// after the fork point; they must not count as this track.
// =============================================================
'use strict';

/**
 * The arguments the merge step gives the gates. Empty when something is missing (the gates then only look at `changed`, as before).
 * @param {{ separator?: string | null, tip?: string | null }} k
 * @returns {string[]}
 */
function trackArgs({ separator, tip }) {
  if (!separator || !tip) return [];
  return ['--track-base', separator, '--track-tip', tip];
}

/**
 * The files the track has changed.
 * Without `trackBase`: `changed` (base...HEAD + the working tree, as the gates see it in a track worktree).
 * With `trackBase`: the branch's own diff trackBase...trackTip (HEAD when the tip is missing), plus `changed` (the
 * orchestrator's working tree), without duplicates.
 * @param {{ git: (...args: string[]) => string | null, trackBase?: string | null, trackTip?: string | null,
 *   changed: string[] }} k  `git` gives stdout, or null when the command failed
 * @returns {string[] | null} null when the diff could not be read (the caller then stops instead of guessing)
 */
function trackChangedFiles({ git, trackBase, trackTip, changed }) {
  if (!trackBase) return [...changed];
  const out = git('diff', '--name-only', `${trackBase}...${trackTip || 'HEAD'}`);
  if (out == null) return null;
  const files = out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([...files, ...changed])];
}

/**
 * The commit a gate command can diff against, given to --quick/--full commands as QUEUE_GATE_BASE (gates.mjs), so a
 * gate such as `node scripts/test-changed.mjs --gate` runs only the tests the change can reach.
 * With `trackBase` (the merge step, after the merge): that commit; the diff trackBase...HEAD then also holds tracks merged
 * after the fork point, which only adds tests. Otherwise the fork point of HEAD against the base branch (or the remote's
 * copy of it). null when HEAD is the fork point (no own commits, e.g. the main checkout) or git cannot tell: then there
 * is nothing to diff against, and a gate that needs a base runs everything.
 * @param {{ git: (...args: string[]) => string | null, trackBase?: string | null, head: string | null,
 *   baseBranch: string, remote?: string | null }} k
 * @returns {string | null}
 */
function gateBase({ git, trackBase, head, baseBranch, remote }) {
  if (trackBase) return trackBase;
  if (!head || !baseBranch) return null;
  for (const ref of [baseBranch, remote ? `${remote}/${baseBranch}` : null]) {
    if (!ref) continue;
    const fork = (git('merge-base', 'HEAD', ref) || '').trim();
    if (fork) return fork === head ? null : fork;
  }
  return null;
}

/**
 * What kind of run a --quick/--full command is in (GT-1 item 4), given to it as QUEUE_GATE_RUN next to QUEUE_GATE_BASE:
 * 'own' for a track's own informational run (a linked worktree, no --evidence: lib/gateEvidence.js records nothing for
 * it), 'evidence' for every run that records evidence or might (receive and merge pass --evidence, the main checkout,
 * and a run whose place git cannot tell). A command may skip a whole-suite run only in an 'own' run.
 */
const GATE_RUN_ENV = 'QUEUE_GATE_RUN';
/**
 * The exit code of a gate command that ran nothing on purpose in an 'own' run (scripts/test-changed.mjs --gate with a
 * FULL pick). gates.mjs shows it as NOT RUN: never green and never red. 78 is EX_CONFIG in sysexits.h, far from the
 * 0/1/2 a test runner gives. Outside an 'own' run the code means nothing special and is red like any other non-zero.
 */
const NOT_RUN_EXIT = 78;

/** QUEUE_GATE_RUN for a run: 'own' only when the place is known to be a linked worktree and no evidence is wanted. */
function gateRunKind({ wanted, mainTree }) {
  return !wanted && mainTree === false ? 'own' : 'evidence';
}

module.exports = { trackArgs, trackChangedFiles, gateBase, GATE_RUN_ENV, NOT_RUN_EXIT, gateRunKind };
