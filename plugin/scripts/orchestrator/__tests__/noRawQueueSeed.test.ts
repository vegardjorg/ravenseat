// =============================================================
// noRawQueueSeed.test.ts: no new test hand-writes raw queue JSON with writeFileSync + JSON.stringify (SEED-QUEUE-2).
//
// Why: a hand-written queue is held to nothing the CLI writes, so a test can pass on a queue `add` would refuse.
// seedQueue (helpers/seedQueue.ts) builds the start state the way init and add do, and its contract test keeps it so.
// This check is a ratchet: it scans every file under a __tests__ folder for a line that writes the queue file
// ('queue.json', or a queueFile/qf/queuePath/qPath variable) with JSON.stringify, and compares the count per file with
// BASELINE. A file over its baseline, or a new file with such a line, is red: seed with seedQueue instead. A file
// converted later may lower or drop its entry; the count may never grow.
// Tests that must write a broken or hand-shaped queue on purpose (fault injection, a mid-test rewrite of a CLI queue)
// stay in BASELINE until a later package moves them to a named helper.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const RAW = /writeFileSync\(.*('queue\.json'|\bqueueFile\b|\bqf\b|\bqueuePath\b|\bqPath\b).*JSON\.stringify\(/;
const SKIP = new Set(['node_modules', '.git', '.claude', 'dist', 'coverage']);

// Raw queue writes per file left after SEED-QUEUE-2 package 1 (with the ones main added before it merged). Lower or remove an entry when a file is converted.
const BASELINE: Record<string, number> = {
  'bench/__tests__/cli.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/approvalLive.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/findingRepeatsFlow.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/gateEvidenceFlow.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/gateQueueFlow.test.ts': 2,
  'plugin/scripts/orchestrator/__tests__/gitSurfaceBaseline.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/guardsClassFlow.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/historyFlow.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/pulseCheckFlow.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/queueBaseGate.test.ts': 2,
  'plugin/scripts/orchestrator/__tests__/queueClient.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/queueDrainFlow.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/queueFaultInjection.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/queueIssues.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/queueUndoMerge.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/redteam/ghCli.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/redteam/lab.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/redteam/project.ts': 1,
  'plugin/scripts/orchestrator/__tests__/sinceFlow.test.ts': 2,
  'plugin/scripts/orchestrator/__tests__/storeJournalFlow.test.ts': 4,
  'plugin/scripts/orchestrator/__tests__/taskDescriptionFlow.test.ts': 1,
  'plugin/scripts/orchestrator/__tests__/waitModeFlow.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/addFilesQuestion.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/agentGuard.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/awayLoop.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/awayMode.test.ts': 4,
  'plugin/scripts/orchestrator/lib/__tests__/claudeDispatchCompat.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/commsStats.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/contextGuard.test.ts': 2,
  'plugin/scripts/orchestrator/lib/__tests__/contextGuardTrack.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/controls.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/costEstimate.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/costLink.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/doctorBaseline.test.ts': 5,
  'plugin/scripts/orchestrator/lib/__tests__/doctorMainModules.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/doctorRepo.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/doorShow.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/efficiencyStatistics.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/explain.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/fillContinue.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/fold.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/gateEvidenceAppendLock.test.ts': 2,
  'plugin/scripts/orchestrator/lib/__tests__/hookFailMode.test.ts': 2,
  'plugin/scripts/orchestrator/lib/__tests__/hotspots.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/instructionsCli.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/loadSlots.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/mergeWaitingOn.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/ownedFilesAdd.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/ownerWait.test.ts': 4,
  'plugin/scripts/orchestrator/lib/__tests__/pidIdentity.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/planCheckpointCli.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/projectsAreas.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/pushBatch.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/pushGuard.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/pushGuardDeadline.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/questionActions.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueAgentGuard.test.ts': 4,
  'plugin/scripts/orchestrator/lib/__tests__/queueAnswer.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueBatch.test.ts': 4,
  'plugin/scripts/orchestrator/lib/__tests__/queueBoardServe.test.ts': 3,
  'plugin/scripts/orchestrator/lib/__tests__/queueBoardTimelineDrag.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueDecide.test.ts': 7,
  'plugin/scripts/orchestrator/lib/__tests__/queueFeatures.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueFindings.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueFocus.test.ts': 2,
  'plugin/scripts/orchestrator/lib/__tests__/queueFocusB18.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueFocusB20.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueFocusB21.test.ts': 3,
  'plugin/scripts/orchestrator/lib/__tests__/queueFocusB22.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueFocusEnd.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueFocusLimit.test.ts': 2,
  'plugin/scripts/orchestrator/lib/__tests__/queueFollow.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueIndex.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueLoadLimit.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueMigrBlock.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueNight.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queuePlan.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueQuestion.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueQuestionCard.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueQuestionChoices.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueQuestionRegistered.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueRoundOpen.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueSchedule.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueTaskEdit.test.ts': 3,
  'plugin/scripts/orchestrator/lib/__tests__/queueTriage.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/queueUpdateNotice.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/readOutline.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/reviewHold.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/runOnce.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/scopeDriftOptIn.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/seamFixes.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/secretReads.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/taskLinksCli.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/taskSources.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/tidy.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/turnTools.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/wholeReads.test.ts': 1,
  'plugin/scripts/orchestrator/lib/__tests__/writeGuard.test.ts': 2,
  'plugin/scripts/orchestrator/lib/__tests__/writeWarn.test.ts': 1,
};

function rawQueueWrites(root: string): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (dir: string, inTests: boolean) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, inTests || e.name === '__tests__');
      // This file holds example raw lines for the scan's own test below.
      else if (inTests && /\.(ts|js|mjs|cjs)$/.test(e.name) && e.name !== path.basename(__filename)) {
        const n = fs.readFileSync(p, 'utf8').split('\n').filter((l) => RAW.test(l)).length;
        if (n) out[path.relative(root, p).split(path.sep).join('/')] = n;
      }
    }
  };
  walk(root, false);
  return out;
}

describe('raw queue.json writes in tests (SEED-QUEUE-2 ratchet)', () => {
  it('no test file writes more raw queue JSON than its baseline; new files use seedQueue', () => {
    const grown = Object.entries(rawQueueWrites(ROOT))
      .filter(([file, n]) => n > (BASELINE[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} raw queue write(s), baseline ${BASELINE[file] ?? 0} (use seedQueue from __tests__/helpers/seedQueue.ts)`);
    expect(grown).toEqual([]);
  });

  it('the scan sees a raw write and ignores a seedQueue call and queue.config.json', () => {
    const line = (s: string) => RAW.test(s);
    expect(line(`fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ tasks: [] }));`)).toBe(true);
    expect(line('fs.writeFileSync(queueFile, JSON.stringify(q));')).toBe(true);
    expect(line(`seedQueue(dir, { projects: {} });`)).toBe(false);
    expect(line(`fs.writeFileSync(path.join(dir, 'queue.config.json'), JSON.stringify({ mode: 'full' }));`)).toBe(false);
  });
});
