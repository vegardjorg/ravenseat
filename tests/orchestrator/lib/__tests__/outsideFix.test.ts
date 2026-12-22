// =============================================================
// outsideFix.test.ts: the bugs of the outside review of 22.12 (OUTSIDE-FIX-1), unit level:
//   - receive says when judgement.json is older than the newest review report (cli/merge/receive.mjs coverageOf),
//   - a duration under half a minute, and the linked share over the review rounds (board/statistics.js).
// The others: the print without a roles and models card in queueBoardStatsS1.test.ts, the dotted model ids in timeCost.test.ts, the attribution figures in statisticsSections.test.ts, `settings
// models.<agent>` in settingsCli.test.ts, and the finding outcome and Low review commands in queueFindings.test.ts.
// =============================================================
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { CLIENT } from './boardClient';

describe('receive: judgement.json against the newest review report', () => {
  const T0 = Date.parse('2026-12-22T10:00:00Z');
  const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
  /** coverageOf with a judgement written `min` minutes after T0 (null: its time cannot be read). */
  const lines = async (min: number | null, reportsFor: () => object[]): Promise<string[]> => {
    const { coverageOf } = await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
    const fsImpl = {
      readFileSync: () => JSON.stringify({ acceptance: ['MET: src/a.ts:1'] }),
      statSync: () => {
        if (min == null) throw new Error('EACCES');
        return { mtimeMs: T0 + min * 60_000 };
      },
    };
    return coverageOf(
      { o0: { id: 'A', acceptance: ['a is exported'] }, result: { status: 'DONE' }, reportPath: path.join('x', 'A', 'track-result.md'), changed: ['src/a.ts'] },
      { fsImpl, reportsFor },
    );
  };

  it('older than the newest review report: one NOTE, though every answer in it says MET', async () => {
    const out = await lines(0, () => [{ type: 'reviewer', time: at(-30) }, { type: 'reviewer-security', time: at(5) }]);
    expect(out).toEqual([expect.stringMatching(/^NOTE coverage \(A\): judgement\.json .* is older than the newest review report \(reviewer-security, /)]);
  });

  it('newer than every review report, or no review yet: no NOTE', async () => {
    expect(await lines(10, () => [{ type: 'reviewer', time: at(5) }])).toEqual([]);
    expect(await lines(0, () => [])).toEqual([]);
  });

  it('no readable time on either side: receive goes on as before, without the NOTE', async () => {
    expect(await lines(null, () => [{ type: 'reviewer', time: at(5) }])).toEqual([]);
    expect(await lines(0, () => [{ type: 'reviewer', time: null }, { type: 'reviewer', time: 'soon' }])).toEqual([]);
    const broken = () => {
      throw new Error('no transcripts');
    };
    expect(await lines(0, broken)).toEqual([]);
  });
});

describe('the board: short durations and linked fix rounds', () => {
  let B: Record<string, any>;
  beforeAll(() => {
    // Only the two pure functions run, so the board's names are stand-ins (no DOM: the drawn views are in queueBoardStatsS1).
    const source = fs.readFileSync(path.join(CLIENT, 'board', 'statistics.js'), 'utf8');
    // eslint-disable-next-line no-new-func
    const page = { addEventListener: () => {} };
    B = new Function('document', 'window', 'store', 't', `${source}\nreturn { statDuration, fixesLinked };`)(page, page, { getItem: () => null, setItem: () => {} }, {});
  });

  it('a duration under half a minute reads "under 1 min", and nothing at all still 0 min', () => {
    expect(B.statDuration(12 / 60)).toBe('under 1 min');
    expect(B.statDuration(0.49)).toBe('under 1 min');
    expect(B.statDuration(0.5)).toBe('1 min');
    expect(B.statDuration(0)).toBe('0 min');
  });

  it('the linked share counts the review rounds, not every fix round', () => {
    // 10 fix rounds, 6 of them red gates no reviewer caused: 2 of 4 review rounds name a reviewer.
    const a = { attributed: 2, fix_rounds: 10, review_rounds: 4 };
    expect(B.fixesLinked(null, { reviewers: a })).toEqual({ n: 2, of: 4, ok: true });
    expect(B.fixesLinked({ catches: { numbers: { attribution: a } } }, null)).toEqual({ n: 2, of: 4, ok: true });
    expect(B.fixesLinked(null, { reviewers: { attributed: 0, fix_rounds: 3, review_rounds: 0 } })).toEqual({ n: 0, of: 0, ok: false });
  });
});
