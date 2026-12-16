// =============================================================
// fullLevel.js: which level a `gates --full` run tests at (LOCAL-RISK-1, owner 14.12: "a standard + a thorough local
// suite before push; with many commits, thorough").
//
//   standard  the gate commands run as set up. In Ravenseat's own suite that leaves the low-risk and the non-smoke flow
//             E2E files to CI (scripts/e2e-risk.json, scripts/test-sequencer.mjs heavyE2eExcludes).
//   thorough  the gate commands get RAVENSEAT_FULL_E2E=1, so every E2E file runs locally too. Picked by itself when the
//             unpushed batch is LARGE (lib/pushBatch.js batchVerdict: the existing warnTasks line, no new setting)
//             and push.ciProof is off (CIPROOF-PREPUSH-1: with it on, CI runs them), forced with `--thorough`, and kept
//             when the caller already set RAVENSEAT_FULL_E2E=1.
// A project whose tests do not read the variable runs the same commands at both levels. One line says which level ran
// and why. Pure except fullLevelFor, which reads the batch through an injected git runner (lib/pushBatch.js readBatch).
// Tested in scripts/__tests__/e2eRisk.test.mjs.
// =============================================================
'use strict';

const PB = require('./pushBatch.js');

/** The variable that runs every E2E file locally (scripts/test-sequencer.mjs FULL_E2E_ENV holds the same name). */
const FULL_E2E_ENV = 'RAVENSEAT_FULL_E2E';

/**
 * The level of a --full run. Pure.
 * @param {{ thorough?: boolean, env?: Record<string, string|undefined>, verdict?: { verdict: string, reason?: string }|null }} x
 *   verdict = batchVerdict of the unpushed batch (null when it could not be read)
 * @returns {{ level: 'thorough'|'standard', reason: string }}
 */
function fullLevel({ thorough = false, env = {}, verdict = null, ciProof = false } = {}) {
  if (thorough) return { level: 'thorough', reason: '--thorough was given' };
  if (env?.[FULL_E2E_ENV] === '1') return { level: 'thorough', reason: `${FULL_E2E_ENV}=1 is set` };
  // CIPROOF-PREPUSH-1 (owner 16.12): with the CI proof on, CI runs every E2E file on the tip anyway, so a LARGE batch
  // no longer makes the local run thorough too (that doubled the heaviest work before one push).
  if (verdict?.verdict === 'LARGE' && ciProof)
    return { level: 'standard', reason: `the push batch is LARGE, but push.ciProof is on: CI runs every E2E file on the tip (--thorough runs them here too)` };
  if (verdict?.verdict === 'LARGE') return { level: 'thorough', reason: `the push batch is LARGE: ${verdict.reason}` };
  if (!verdict) return { level: 'standard', reason: 'the push batch could not be read' };
  return { level: 'standard', reason: `the push batch is not LARGE (${verdict.verdict === 'NOTHING' ? 'nothing to push' : verdict.reason})` };
}

/**
 * The level for a --full run in `cwd`'s repo: reads the unpushed batch (<remote>/<baseBranch>..HEAD, one git call) and
 * gives it to fullLevel. A git error reads as no batch (standard), so a first push never fails the gate here.
 * @param {{ git: (args: string[]) => string|null, cfg: object, thorough?: boolean, env?: object }} x
 */
function fullLevelFor({ git, cfg = {}, thorough = false, env = {} }) {
  if (thorough || env?.[FULL_E2E_ENV] === '1') return fullLevel({ thorough, env });
  let verdict = null;
  try {
    const batch = PB.readBatch(git, { from: `${cfg.remote || 'origin'}/${cfg.baseBranch || 'main'}`, to: 'HEAD', prefix: cfg.branchPrefix, withCommits: false });
    verdict = batch ? PB.batchVerdict({ batch, setup: PB.pushSetup(cfg) }) : null;
  } catch {
    verdict = null; // error-ignored: an unreadable batch runs the standard level, as the line says
  }
  return fullLevel({ thorough, env, verdict, ciProof: PB.ciProofOn(cfg) });
}

/** The one line a --full run prints. */
function levelLine({ level, reason }) {
  return level === 'thorough'
    ? `FULL LEVEL: thorough (${FULL_E2E_ENV}=1, every E2E file runs locally): ${reason}`
    : `FULL LEVEL: standard (low-risk E2E files run in CI; --thorough runs them here): ${reason}`;
}

module.exports = { FULL_E2E_ENV, fullLevel, fullLevelFor, levelLine };
