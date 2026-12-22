// =============================================================
// eslint-rules/no-raw-git-init-in-tests.mjs: a test copies a template repo instead of running git init (TEST-TOP-SLOW-1,
// the full test audit of 18.12, plans/test-helflate-audit-2026-12-18.md part 5, rule 3).
//
// Why: git init + add + commit per test took about 1.2 s on Windows, a copy of the per-worker template
// (tests/orchestrator/__tests__/fixtures/gitTemplate.ts: copyRepo, copyRepoWithOrigin, copyRepoWithWorktree) about
// 0.26 s, and some 150 test files started from a raw init.
//
// A ratchet, as DATE_PARSE_BASELINE in eslint.config.js: BASELINE holds each file's count from the day the rule came. A
// file may keep that many, a file not listed has 0, and a file under its count is reported as a stale entry, so the
// list only shrinks. A test whose subject is the init itself (no first commit, odd paths) says so on the line or the
// line before: /* raw-git-init-ok: <reason> */. Such a site is not counted.
// Known limits: the count is per file, not per site, and a command put together at run time is not seen.
// The rule reads the text (the .ts tests have no parser here); codeMask blanks comments and string insides, so an init
// in a comment or in the text of a generated script is no hit.
// =============================================================
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeMask, REPO_ROOT, repoPath, textParser } from './no-spawn-in-unit-tests.mjs';

/** The one place that may run git init: it builds the templates. */
const TEMPLATE = 'tests/orchestrator/__tests__/fixtures/gitTemplate.ts';
const OK = /raw-git-init-ok:\s*(?!\*\/)\S/;

// An 'init' argument: the delimiter before it is code (so the literal is one), then the rest of its argument list.
const INIT_ARG = /[[(,]\s*(['"`])init\1(?=\s*[,)\]])([^)\]]*)/g;
// The flags git init takes and no `ravenseat ... init` does.
const INIT_FLAG = /['"`](?:-q|--quiet|-b|--bare|--template(?:=[^'"`]*)?|--initial-branch(?:=[^'"`]*)?)['"`]/;
// With no such flag: the program before it is git, or the helper it is handed to is a git one.
const GIT_BEFORE = /(['"`])git\1\s*,\s*\[[^\]]*$|\b(?:git|g|runGit)\s*\(\s*(?:\[\s*)?(?:[^()[\]]*,\s*)?$/;
// A shell text: execSync('git init ...').
const INIT_TEXT = /\b(?:exec|execSync|spawn|spawnSync)\s*\(\s*(['"`])git\s(?:-\S+\s+(?:\S+\s+)?)*init\b/g;

/** The [index, length] of each raw git init in a test's text, the marked ones left out. Pure. */
export function rawGitInits(text) {
  const mask = codeMask(text);
  const lines = text.split('\n');
  const hits = [];
  const add = (index, length) => {
    const row = text.slice(0, index).split('\n').length - 1;
    if (!OK.test(lines[row]) && !OK.test(lines[row - 1] ?? '')) hits.push([index, length]);
  };
  for (const m of text.matchAll(INIT_ARG)) {
    if (mask[m.index] !== m[0][0]) continue;
    const at = m.index + m[0].indexOf(`${m[1]}init`);
    const before = text.slice(Math.max(0, at - 300), at);
    // git commit -m 'init': a message, not a command.
    if (/['"`](?:-m|--message)['"`]\s*,\s*$/.test(before)) continue;
    if (INIT_FLAG.test(m[2]) || GIT_BEFORE.test(before)) add(at, 6);
  }
  for (const m of text.matchAll(INIT_TEXT)) if (mask[m.index] === m[0][0]) add(m.index, m[0].length);
  return hits.sort((a, b) => a[0] - b[0]);
}

/**
 * The baseline entries whose file is gone: a new file under the old name would get the count. Reported on the template
 * file, which every full lint reads, so a deleted or renamed test is a lint error and not a config that does not load.
 */
const goneFiles = (baseline) => Object.keys(baseline).filter((f) => !fs.existsSync(path.join(REPO_ROOT, f)));

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'A test copies a template repo (fixtures/gitTemplate.ts) instead of running git init' },
    schema: [{ type: 'object', properties: { baseline: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 } } }, additionalProperties: false }],
    messages: {
      raw: 'a raw git init ({{count}} in this file, {{max}} allowed) costs about 1 s per test on Windows: use copyRepo, copyRepoWithOrigin or copyRepoWithWorktree from tests/orchestrator/__tests__/fixtures/gitTemplate.ts, or say why not: /* raw-git-init-ok: <reason> */',
      stale: '{{file}} has {{count}} raw git init, its BASELINE count is {{max}}: lower it in eslint-rules/no-raw-git-init-in-tests.mjs (remove the entry at 0), so the list only shrinks',
      gone: 'BASELINE in eslint-rules/no-raw-git-init-in-tests.mjs names {{file}}, which no longer exists: remove the entry, or move it to the path the file has now',
    },
  },
  create(context) {
    const file = repoPath(context);
    const baseline = context.options[0]?.baseline ?? {};
    if (file === TEMPLATE)
      return {
        Program() {
          for (const entry of goneFiles(baseline)) context.report({ loc: { line: 1, column: 0 }, messageId: 'gone', data: { file: entry } });
        },
      };
    const max = baseline[file] ?? 0;
    return {
      Program() {
        const hits = rawGitInits(context.sourceCode.text);
        const count = hits.length;
        if (count < max) context.report({ loc: { line: 1, column: 0 }, messageId: 'stale', data: { file, count, max } });
        if (count <= max) return;
        for (const [index, length] of hits) {
          const loc = { start: context.sourceCode.getLocFromIndex(index), end: context.sourceCode.getLocFromIndex(index + length) };
          context.report({ loc, messageId: 'raw', data: { count, max } });
        }
      },
    };
  },
};

/** { 'a': n } under a folder, as { '<folder>/a': n }. */
const inFolder = (dir, counts) => Object.fromEntries(Object.entries(counts).map(([f, n]) => [`${dir}/${f}`, n]));

/** Raw git init calls per test file when the rule came. Lower or remove an entry when you touch the file; never raise one. */
export const BASELINE = {
  ...inFolder('tests/guards', { 'precheckErrorLineE2e.test.mjs': 1 }),
  ...inFolder('tests/orchestrator/__tests__', {
    'afterCompactSessions-e2e.test.ts': 1,
    'agentPushBlock.test.ts': 2,
    'batchUserWork.test.ts': 1,
    'catalogChecksFlow.test.ts': 1,
    'ciParityFlow.test.ts': 1,
    'cleanupSweep.test.mjs': 1,
    'commitSignGit.test.ts': 1,
    'depsAuditFlow.test.ts': 1,
    'diffCli.test.ts': 1,
    'foldReceive.test.ts': 1,
    'gateBaseEnvFlow.test.ts': 1,
    'gateChildTimeout.test.ts': 1,
    'gateCleanFlow.test.ts': 1,
    'gateCoverageTamper.test.ts': 1,
    'gateEvidenceFlow-lock.test.ts': 2,
    'gateEvidenceRunFiles.test.ts': 1,
    'gateFlow.test.ts': 1,
    'gateInFlow.test.ts': 1,
    'gateLeaseFlow.test.ts': 1,
    'gateLogFlow.test.ts': 1,
    'gateQueueFlow.test.ts': 1,
    'gateQueueLaneFlow.test.ts': 1,
    'gateTempFlow.test.ts': 1,
    'ghWriteFixture.ts': 1,
    'guardLogHooks-e2e.test.ts': 1,
    'guardsClassFlow.test.ts': 1,
    'historyFlow.test.ts': 1,
    'lockShrinkResume.test.ts': 1,
    'pulseHoldEdit.test.ts': 1,
    'pulseHungFlow.test.ts': 1,
    'pushGuardBigLog.test.ts': 2,
    'queueAdopt.test.ts': 1,
    'queueCiRedPushOnly.test.ts': 1,
    'queueCiWatch.test.ts': 1,
    'queueCiWatchGreen.test.ts': 1,
    'queueClient.test.ts': 2,
    'queueDoneCheck.test.ts': 1,
    'queueDoneLock.test.ts': 1,
    'queueDrainFlow.test.ts': 1,
    'queueFaultInjection.test.ts': 1,
    'queueFixContinue.test.ts': 2,
    'queueGateBroken.test.ts': 1,
    'queueGuidance.test.ts': 2,
    'queueIssues.test.ts': 2,
    'queueMergeHold.test.ts': 1,
    'queueMergeResume.test.ts': 2,
    'queueSync.test.ts': 2,
    'queueUndoMerge.test.ts': 2,
    'queueUsageLimit.test.ts': 1,
    'quickFailGate.test.ts': 1,
    'receiveClaimsFlow.test.ts': 1,
    'redteam/mergeTipLock.test.ts': 1,
    'redteam/mergeTrackGaps.test.ts': 1,
    'redteam/project.ts': 2,
    'redteam/reviewGaps2.test.ts': 2,
    'redteam/rt25-no-first-commit.test.ts': 1,
    'redteam/rt32-private-read.test.ts': 1,
    'reentryFlow.test.ts': 1,
    'settingsCli.test.ts': 4,
    'setup.test.ts': 15,
    'startChecksFlow.test.ts': 1,
    'storeFlow.test.ts': 1,
    'trackAddFlow.test.ts': 1,
    'waitModeFlow.test.ts': 1,
    'windowsPathsFlow.test.ts': 1,
    'wiringApplyFlow.test.ts': 2,
    'wiringFlow.test.ts': 1,
    'xreviewFlow.test.ts': 2,
    'zeroTestsGate.test.ts': 1,
  }),
  ...inFolder('tests/orchestrator/lib/__tests__', {
    'addFilesQuestion.test.ts': 1,
    'allowlistSecrets.test.ts': 1,
    'askBundle.test.ts': 1,
    'auditFlow.test.ts': 5,
    'autoAgreed.test.ts': 2,
    'autoPushRun.test.ts': 3,
    'awayMode.test.ts': 1,
    'batchMergeAudit.test.ts': 1,
    'batchMergeAudit2.e2e.test.ts': 1,
    'batchQuick.test.ts': 3,
    'catalogExcerpt.test.ts': 1,
    'changelogFrag.test.ts': 1,
    'claudeOwnerPending.test.ts': 1,
    'conflictPredict.test.ts': 1,
    'contextGuardTrack.test.ts': 1,
    'costEstimate.test.ts': 1,
    'costLink.test.ts': 1,
    'decisionSignals.test.ts': 1,
    'doctorMainModules.test.ts': 1,
    'doctorRepo.test.ts': 1,
    'efficiencyStatistics.test.ts': 1,
    'fixLinks.test.ts': 1,
    'gateBudget.test.ts': 1,
    'gateBudgetOwnRows.test.ts': 1,
    'gateEvidenceAppendLock.test.ts': 1,
    'gateHealth.test.ts': 1,
    'gatePrecheck.test.ts': 2,
    'gatePrecheckLint.test.ts': 1,
    'gatesWatchdog.test.ts': 1,
    'gitFacts.test.ts': 1,
    'gitShow.test.ts': 1,
    'grantDecisionAdd.test.ts': 1,
    'guardDefaults.test.ts': 1,
    'guardProve.test.ts': 1,
    'hookMergeSpawn.test.ts': 1,
    'hookQueueRead.test.ts': 2,
    'hotspots.test.ts': 1,
    'instructionsCli.test.ts': 1,
    'liteMode.test.ts': 6,
    'loadSlots.test.ts': 1,
    'mainTreeReads.test.ts': 1,
    'mergeGuard.test.ts': 2,
    'missionInlineMax.test.ts': 1,
    'missionLinks.test.ts': 1,
    'ownedFilesAdd.test.ts': 3,
    'ownedGlobs.test.ts': 1,
    'ownerMark.test.ts': 1,
    'ownerWait.test.ts': 1,
    'pinLocal.test.ts': 1,
    'planCleanup.test.ts': 1,
    'pluginInstall.test.ts': 1,
    'projectFiles.test.ts': 2,
    'projectRoot.test.ts': 2,
    'pushGuard.test.ts': 2,
    'queueArchive.test.ts': 1,
    'queueBlockers.test.ts': 2,
    'queueBoardLimitBelow.test.ts': 1,
    'queueBoardPlanToTask.test.ts': 1,
    'queueCloud.test.ts': 2,
    'queueCycles.test.ts': 1,
    'queueExternal.test.ts': 2,
    'queueFindings.test.ts': 2,
    'queueLock.test.ts': 1,
    'queueNoAgent.test.ts': 2,
    'queueOrchestrator.test.ts': 2,
    'queueProposals.test.ts': 1,
    'queueQuestionRegistered.test.ts': 1,
    'queueSilent.test.ts': 1,
    'queueTaskEdit.test.ts': 3,
    'queueTriage.test.ts': 2,
    'queueUpdateNotice.test.ts': 1,
    'repoSecretScan.test.ts': 2,
    'reviewIndex.test.ts': 1,
    'rootFolder.test.ts': 1,
    'runOnce.test.ts': 1,
    'scopeNotes.test.ts': 1,
    'secretScan.test.ts': 2,
    'silentSnapshot.test.ts': 1,
    'slotFree.test.ts': 1,
    'stallWatch.e2e.test.ts': 1,
    'taskLinksCli.test.ts': 1,
    'taskSources.test.ts': 1,
    'testRun.test.ts': 1,
    'testWeakening.test.ts': 1,
    'trackDiff.test.ts': 1,
  }),
};

// ESLint keys its cache on the plugin's name@version: a hash of this file and of the gone entries (the template file does
// not change when a listed test is deleted), so `eslint --cache` drops old results.
const VERSION = `0.0.0-${crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).update(goneFiles(BASELINE).join('\n')).digest('hex').slice(0, 12)}`;
export const plugin = { meta: { name: 'git-init', version: VERSION }, rules: { 'no-raw-git-init-in-tests': rule } };

/** The flat-config blocks for eslint.config.js: every test file, the .ts ones read as text. */
export const configs = [
  { ignores: ['!tests/**/*.ts'] },
  { files: ['tests/**/*.ts'], languageOptions: { parser: textParser } },
  {
    files: ['tests/**/*.{ts,js,mjs,cjs}'],
    plugins: { 'git-init': plugin },
    rules: { 'git-init/no-raw-git-init-in-tests': ['error', { baseline: BASELINE }] },
  },
];

export default rule;
