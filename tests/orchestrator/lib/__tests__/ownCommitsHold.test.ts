// =============================================================
// ownCommitsHold.test.ts: what push-check says about own commits in push mode per-merge (general-RV62).
//
// Locks: the block text is the one of the background push (never "ask the owner first": nobody is asked in that mode).
// The rule is lib/autoPush.js heldExternal; its other cases are in autoPush.test.ts, and the push-check run itself is in
// __tests__/settingsCli.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');

describe('own commits in mode per-merge', () => {
  it('a newer merge without a green under it holds the own commit between them, and says no-green', () => {
    const commits = [
      { sha: 'm3', source: 'queue' },
      { sha: 'own2', source: 'external' },
      { sha: 'm2', source: 'queue' },
    ];
    const green = { tip: 'm2', status: 'green' };
    expect(AP.heldExternal(commits, { current: green, history: [green] })).toEqual({ held: 1, why: 'no-green' });
  });

  it('the block text is the one of the push; the other modes keep theirs', () => {
    const text = (mode: string, externalWhy: string | null = null) => PB.blockedTexts({ external: 1, externalWhy, mode });
    expect(text('per-merge', 'on-top')).toEqual([AP.externalText(1, 'on-top')]);
    expect(text('per-merge')).toEqual(['1 commit not from the queue: push by hand']);
    expect(text('threshold')).toEqual(['1 external commit(s): ask the owner first']);
    expect(text('owner')).toEqual([]);
  });
});
