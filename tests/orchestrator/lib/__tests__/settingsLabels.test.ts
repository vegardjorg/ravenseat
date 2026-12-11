// =============================================================
// settingsLabels.test.ts: SU-2, the setting titles a new user can read and search (plans: settings search keywords,
// section 4, "rows that were hard to describe").
//
// What the tests prove:
//   1. No time limit is called a "budget": a search for timeout or time limit finds every one (the four were titled
//      "budget" before SU-1 and SU-2).
//   2. The migration command is not mixed up with git push: its title says it applies migrations to the database.
//   3. The near-twin memory rows say which one is this queue and which one is the project default.
//   4. Titles do not lean on internal words (base run, blocking call, shared patch, delta review, PARTIAL).
// Text only: keys, defaults, types and weakens rules stay as they are (settingsRegistry.test.ts holds the rest).
// =============================================================
import { describe, it, expect } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const title = (key: string): string => R.rowFor(key).title;

describe('SU-2: plain setting titles', () => {
  it('calls every time limit a time limit, never a budget', () => {
    const timed = R.SETTINGS.filter((r: any) => /Sec$/.test(r.key) && /time|budget/i.test(`${r.title} ${r.explanation}`));
    expect(timed.length).toBeGreaterThanOrEqual(4);
    for (const r of timed) expect(r.title, r.key).not.toMatch(/budget/i);
    for (const k of ['gates.timeoutSec', 'baseGate.timeoutSec', 'doneCheck.timeoutSec', 'gates.precheckBudgetSec'])
      expect(title(k), k).toMatch(/time limit/i);
  });

  it('does not call the migration command a push', () => {
    expect(title('migrations.pushCommand')).not.toMatch(/push/i);
    expect(title('migrations.pushCommand')).toMatch(/migrations/i);
    expect(R.rowFor('migrations.pushCommand').explanation).toMatch(/not git push/i);
  });

  it('tells the twin memory rows apart: this queue or the project default', () => {
    expect(title('limits.minFreeMemoryPct')).toMatch(/this queue/);
    expect(title('loadGuard.minFreeMemoryPct')).toMatch(/project default/);
    expect(title('limits.allSlotsFreeMemoryPct')).toMatch(/this queue/);
    expect(title('loadGuard.allSlotsFreeMemoryPct')).toMatch(/project default/);
  });

  it('keeps internal words out of the titles', () => {
    const internal = /\b(base run|blocking call|shared patch|delta|PARTIAL|budget)\b/;
    const hits = R.SETTINGS.filter((r: any) => internal.test(r.title)).map((r: any) => `${r.key}: ${r.title}`);
    expect(hits).toEqual([]);
  });
});
