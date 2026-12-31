// =============================================================
// liteScope.test.ts: what lite mode really has: features.plans on by default, and reviewer-light on class K tasks when
// the project has no CI config or no gates. A change here also needs the lite column in plugin/docs/full-mode.md.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const HELP = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js') as any;
const TRI = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-scope-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
/** The config a fresh `ravenseat init` gives: only `"mode": "lite"` in queue.config.json. */
const lite = (() => {
  fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ mode: 'lite' }));
  return QC.config({ root: folder });
})();
const kTask = { id: 'T-001', class: 'K', title: 'Fix the login bug' };
const reviewerTypes = (missingControls: string[]) =>
  HELP.reviewersForTask(kTask, { config: lite, missingControls }).map((r: { type: string }) => r.type);

describe('what lite has (the code)', () => {
  it('the plan register (the Plans room) is on by default', () => {
    expect(QC.features(lite).plans).toBe(true);
  });

  it('reviewer-light reviews a class K task when CI or gates are missing, and nothing reviews it otherwise', () => {
    expect(reviewerTypes(['no CI config'])).toEqual(['reviewer-light']);
    expect(reviewerTypes(['no gates'])).toEqual(['reviewer-light']);
    expect(reviewerTypes([])).toEqual([]);
  });

  it('there are no fixed reviewers for K and the intake triage is off', () => {
    expect(HELP.fixedFor(lite, 'K')).toEqual([]);
    expect(TRI.triageSetup(lite).on).toBe(false);
  });
});

describe('focus and value-based priority in lite', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const LM = require('../../../../plugin/scripts/orchestrator/lib/liteMode.js');
  it('the code: the Focus tab is off by default (lite has no focus stages), a task gets value 5, and add --priority sets its value', () => {
    expect(QC.features(lite).focus).toBe(false);
    expect(LM.LITE_DEFAULTS.value).toBe(5);
    expect(LM.quickTask({ title: 'x', priority: 8 }).task.value).toBe(8);
    expect(LM.quickTask({ title: 'x', priority: 11 }).error.length).toBe(1);
  });
});
