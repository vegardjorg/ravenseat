// =============================================================
// cli/gates/evidence.mjs: the gate evidence of a run (lib/gateEvidence.js): the store file, what the run could see beyond
// the commit (coverage), the entry recorded after the commands, the external CI check of a --full run (gateEvidence.mode
// external) and the FULL-HINT line (a --delta run could prove this tip).
//
// Why a module: gates.mjs is the entry point and the run's flow; its parts live in cli/gates/*.mjs (SPLIT-GATES-1, as
// cli/merge/ did). Moved as it was: same output, exit codes and store rows. The evidence lock and the run's window on the
// store stay in gates.mjs (they hold the run's slot state).
//
// Used by: gates.mjs.
// =============================================================

import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const TL = require('../../lib/timeLogRows.js');

/** The evidence store file (lib/gateEvidence.js) in the data folder, or null when the data folder cannot be found. */
export function evidenceFile() {
  try {
    const { dataFolder } = require('../../lib/queueConfig.js');
    return require('../../lib/gateEvidence.js').storeFile(dataFolder());
  } catch {
    return null;
  }
}

/**
 * What this run could see beyond the commit, for the evidence entry (lib/gateCoverage.js). Read before the first gate
 * command and only when this run records evidence. core.fsmonitor is off for these git calls: they must not start a
 * program someone planted. null when git cannot tell where the worktree's root is.
 */
export function coverageNow(want, { git, K }) {
  if (!want.wanted) return null;
  try {
    const top = (git('rev-parse', '--show-toplevel') || '').trim();
    if (!top) return null;
    return require('../../lib/gateCoverage.js').readCoverage({
      top: path.resolve(top),
      links: require('../../lib/orchestratorHelp.js').trackLinks(K.sharedLinks),
      git: (...a) => git('-C', top, '-c', 'core.fsmonitor=false', ...a),
    });
  } catch {
    return null; // error-ignored: the entry is then without the counts, which reads as unknown
  }
}

/**
 * Records this run as trusted gate evidence (lib/gateEvidence.js), in this process after every gate command has exited,
 * when the orchestrator's side ran it (evidenceWanted). The entry needs the sha (HEAD did not move during the run) and
 * the cleanliness, at the start and (a green run) after the commands (`changedByRun`); it carries the setup hash of the configured gates and `writer: "orchestrator"`.
 * `before` is the store's text from before the run; a change during the run makes the entry red (tampered), and so does
 * `tamperReason` (git hooks or config changed). `coverage` is what the run could see beyond the commit.
 * `run`: the run's state ({ K, start, head, track, cleanRun, timedOutGates, stalledGates, notStarted }).
 * Fail open: a write error only means no evidence, so the caller runs the gate again or asks.
 * `windowClosed` is true once recordRun has closed the run's window (the caller forgets it then).
 * @returns {{ recorded: boolean, tampered: boolean, reason?: string, covered?: string, windowClosed?: boolean }}
 */
export function recordEvidence(
  { kind, ran, failed, exit, timedOut = false, want, before, coverage = null, tamperReason = null, flaky = [], flakyFiles = [], quarantined = [], zeroTests = [], testsSeen = null, failingFiles = null, deltaFields = null, pathSkipped = [] },
  { K, start, headNow, trackOption, cleanRun, changedByRun = false, timedOutGates, stalledGates, notStarted },
) {
  try {
    if (!want?.wanted) return { recorded: false, tampered: false };
    const GE = require('../../lib/gateEvidence.js');
    const file = evidenceFile();
    // EVIDENCE-LOCK-1: no window, no evidence (never a compare against a store this run never saw).
    if (!file || !before) return { recorded: false, tampered: false };
    const head = headNow();
    const sha = start.sha && head.sha === start.sha ? start.sha : null;
    const branch = head.branch;
    const track = trackOption ?? TL.trackFromBranch(branch, K.branchPrefix);
    const entry = GE.entry({
      kind,
      sha,
      setupHash: GE.setupHash(K.gates),
      // A clean copy holds exactly the commit, whatever the worktree had uncommitted (lib/gateClean.js). As at the start:
      // tracked files that changed while the commands ran (changedByRun) are for recordRun below.
      clean: cleanRun ? true : start.clean,
      ...(cleanRun ? { runner: 'clean', cleanCopy: cleanRun } : {}),
      exit,
      gates: ran,
      failed,
      timedOut,
      // RV-GWD: a stalled command is not completed either, so it is named with the time-outs (lib/baseHealth.js
      // timeoutOnly: unverified, never red, unless a command was red before). The ones not started after it are not
      // (r1 L1: they never ran, so a later budget stop on one of them is a first stop, not a second: repeatedTimeout).
      // r2: they stay in `failed` (cli/baseHealth.mjs flakyRecheck reruns entry.failed after a merge, so none is ever
      // taken for green unrun) and are named apart in notStarted (not_started, which timeoutOnly does not count as red).
      // lib/gateEvidence.js entry writes not_started only once wired (WIRE in RV-GWD's track result); until then a stall
      // with commands after it reads red there (fail closed).
      timedOutGates: [...new Set([...timedOutGates, ...stalledGates])],
      notStarted,
      flaky,
      flakyFiles,
      quarantined,
      zeroTests,
      testsSeen,
      failingFiles,
      pathSkipped,
      track,
      branch,
      mainTree: want.mainTree,
      coverage,
      // --delta (DP-1): { base, cleanAfter, changed }.
      ...(deltaFields ?? {}),
    });
    // The lock only for the compare and the write (EVIDENCE-LOCK-1); the gate slot is already back (LH-1).
    const result = GE.recordRun({ file, before, entry, tamperReason, changedByRun, waitMs: GE.lockWaitMs(K) });
    // KS-S48 (SPLIT-GATES-1 security L1): recordRun has closed the window, so windowClosed is true from here on even
    // when the coverage line throws (the caller must forget the window either way).
    let covered = '';
    try {
      covered = result.recorded ? GE.coverageLine(entry) : '';
    } catch {
      covered = ''; // error-ignored: the coverage line is a display text; the entry is recorded already
    }
    return { ...result, covered, entry: result.recorded ? entry : null, windowClosed: true };
  } catch {
    // error-ignored: no evidence is the safe direction (receive runs the gate again, the push check asks)
    return { recorded: false, tampered: false };
  }
}

/** gh run list for a sha: { runs } or { error }. The real gh, or the QUEUE_CI_GH test module. Never throws. */
export async function ghRunList(sha, { cwd }) {
  const CW = require('../../lib/ciWatch.js');
  const args = CW.runListArgs(sha); // the same question as the CI proof's, with the event and the workflow id
  try {
    let r;
    if (process.env.QUEUE_CI_GH) {
      const { pathToFileURL } = await import('node:url');
      const mod = await import(pathToFileURL(path.resolve(process.env.QUEUE_CI_GH)).href);
      r = await mod.default(args);
    } else {
      // Through cli/ghRun.mjs: a 20 s limit, so a gh that does not answer cannot hold the gate run (ARK-1 T3).
      const { ghSpawn } = await import('../ghRun.mjs');
      const x = ghSpawn(args, { cwd });
      if (x.missing) return { error: 'gh (the GitHub CLI) was not found' };
      if (x.timedOut) return { error: 'gh run list did not answer within 20 s' };
      r = { code: x.code ?? 1, out: x.out };
    }
    if (r?.code !== 0) return { error: `gh run list failed (exit ${r?.code ?? '?'})` };
    const runs = JSON.parse(String(r.out ?? ''));
    if (!Array.isArray(runs)) return { error: 'gh run list gave no list' };
    // As in the CI proof: a full page may have cut off an older red run.
    if (runs.length >= CW.RUN_LIMIT) return { error: `gh returned ${runs.length} runs, its limit, so an older red run may be missing` };
    return { runs };
  } catch (e) {
    return { error: `gh run list could not be read (${e?.message ?? e})` };
  }
}

/**
 * gateEvidence.mode external (owner decision B2): a green CI run on exactly this commit as the full gate. Only for --full,
 * only when this run records evidence (the orchestrator's side: --evidence or the main checkout, never a track's own
 * run), only on a clean tree (the caller checks the mode). gh lists the runs for HEAD's sha; every name in
 * gateEvidence.external must have a green push run on exactly that sha, by the CI proof's rule (lib/gateEvidence.js
 * externalCheck, ciCheck). Then an external-ci entry is recorded and nothing runs here. Otherwise the reason is given and the full
 * gate runs here as in own. An empty list counts nothing, and says so. QUEUE_CI_GH: a module whose default export
 * (args) => { code, out } replaces gh (the tests, as for ravenseat push-check --watch-ci; never set it otherwise).
 * Returns { recorded, line }: recorded true means the run ends green with `line`; else `line` names the reason.
 */
export async function externalFullCheck({ K, start, gates, git, cwd }) {
  const GE = require('../../lib/gateEvidence.js');
  const names = GE.externalNames(K);
  let reason = null;
  if (!names.length) reason = GE.externalCheck([], { sha: start.sha, names }).reason;
  else if (start.clean !== true) reason = 'the tree has uncommitted tracked changes, so a CI run on the commit does not cover it';
  else if (!start.sha) reason = 'no commit to ask about';
  else {
    const out = await ghRunList(start.sha, { cwd });
    if (out.error) reason = out.error;
    else {
      const c = GE.externalCheck(out.runs, { sha: start.sha, names });
      if (c.ok) {
        const file = evidenceFile();
        const entry = GE.externalEntry({
          sha: start.sha,
          setupHash: GE.setupHash(K.gates),
          gates,
          checks: c.checks,
          branch: (git('rev-parse', '--abbrev-ref', 'HEAD') || '').trim() || null,
        });
        if (file && GE.append(file, entry, { waitMs: GE.lockWaitMs(K) }))
          return { recorded: true, line: `EXTERNAL CI GREEN: ${c.reason}; recorded as the full gate for that commit (gateEvidence.mode external). Nothing ran here.` };
        reason = 'the evidence store could not be written';
      } else reason = c.reason;
    }
  }
  return { recorded: false, line: `EXTERNAL CI: ${reason}. The full gate runs here.` };
}

/**
 * FULL-HINT (FR-50): when only tests and docs changed since the newest full run on the first-parent line (the same plan
 * --delta and the push check read, lib/gateEvidence.js deltaPlan), a --delta run proves this tip in about a minute.
 * The one line, or null. Only where --delta could run (the caller checks: evidence recorded, a clean committed tip);
 * deltaProof on here. Any error reading the store or git just leaves the line out.
 */
export function fullDeltaHint({ K, start, git }) {
  try {
    const GE = require('../../lib/gateEvidence.js');
    const file = evidenceFile();
    if (!file || !GE.deltaProofOn(K)) return null;
    const plan = GE.deltaPlan(GE.readStore(file).entries, { sha: start.sha, cfg: K, git: (a) => git(...a) });
    if (!plan.ok) return null;
    // Review L2 (fix round 2): a red base is worded apart: --delta proves the tip only when that run's failing files
    // pass in it, so the line says "can prove" and names the rerun.
    const since = `only tests and docs changed since the ${plan.red ? 'red' : 'green'} full run at ${plan.base.slice(0, 12)}, ${plan.back} commit(s) back`;
    return plan.red
      ? `FULL: delta can prove this: ravenseat gates --delta (${since}; it proves the tip only if that run's failing files pass now). The full run goes on.`
      : `FULL: delta proves this: ravenseat gates --delta (${since}). The full run goes on.`;
  } catch {
    return null; // error-ignored: the hint is advice only; the full run goes on without it
  }
}
