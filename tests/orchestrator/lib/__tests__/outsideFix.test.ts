// =============================================================
// outsideFix.test.ts: the bugs of the outside review of 22.12 (OUTSIDE-FIX-1), unit level:
//   - receive says when judgement.json is older than the newest review report (cli/merge/receive.mjs coverageOf),
//   - a duration under half a minute, and the linked share over the review rounds (board/statistics.js).
// The others: the print without a roles and models card in queueBoardStatsS1.test.ts, the dotted model ids in timeCost.test.ts, the attribution figures in statisticsSections.test.ts, `settings
// models.<agent>` in settingsCli.test.ts, and the finding outcome and Low review commands in queueFindings.test.ts.
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLIENT } from './boardClient';

describe('receive: judgement.json against the newest review report', () => {
  const T0 = Date.parse('2026-12-22T10:00:00Z');
  const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
  // The CLI modules keep their folders from their import: an empty data folder, never this machine's queue.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-fix-'));
  const ENV: Record<string, string> = { QUEUE_FOLDER: dir, QUEUE_TRANSCRIPTS: dir, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'), RAVENSEAT_HOST: 'claude' };
  const saved = Object.keys(ENV).map((k) => [k, process.env[k]] as const);
  beforeAll(() => void Object.assign(process.env, ENV));
  afterAll(() => {
    for (const [k, v] of saved)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  /** coverageOf with a judgement written `min` minutes after T0 (null: its time cannot be read). */
  const lines = async (min: number | null, reportsFor?: () => object[], more: { task?: object; config?: object } = {}): Promise<string[]> => {
    const { coverageOf } = await import('../../../../plugin/scripts/orchestrator/cli/merge/receive.mjs');
    const fsImpl = {
      readFileSync: () => JSON.stringify({ acceptance: ['MET: src/a.ts:1'] }),
      statSync: () => {
        if (min == null) throw new Error('EACCES');
        return { mtimeMs: T0 + min * 60_000 };
      },
    };
    return coverageOf(
      { o0: { id: 'A', acceptance: ['a is exported'], ...more.task }, result: { status: 'DONE' }, reportPath: path.join('x', 'A', 'track-result.md'), changed: ['src/a.ts'] },
      { fsImpl, reportsFor, config: more.config },
    );
  };

  it('with the real report reader: the time it gives a report is the one the NOTE is made from', async () => {
    const pack = path.join(dir, 'rev-A');
    fs.mkdirSync(pack);
    const report = path.join(pack, 'review-reviewer-codex.md');
    fs.writeFileSync(report, 'FINDINGS H=0 M=0 L=0\n');
    fs.utimesSync(report, new Date(at(5)), new Date(at(5)));
    const task = { review_package: pack };
    expect(await lines(0, undefined, { task })).toEqual([expect.stringContaining(`is older than the newest review report (reviewer, ${at(5)})`)]);
    expect(await lines(10, undefined, { task })).toEqual([]);
  });

  it('receiveChecks.claims off: no NOTE, and the reports are not read', async () => {
    let reads = 0;
    const reports = () => (reads++, [{ type: 'reviewer', time: at(5) }]);
    expect(await lines(0, reports, { config: { receiveChecks: { claims: false } } })).toEqual([]);
    expect(reads).toBe(0);
    expect(await lines(0, reports, { config: {} })).toHaveLength(1);
  });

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
    // Only the two pure functions are taken from the file, so nothing else in it needs a stand-in (as in
    // queueBoardStatsHealth.test.ts; the drawn views are in queueBoardStatsS1).
    const source = fs.readFileSync(path.join(CLIENT, 'board', 'statistics.js'), 'utf8');
    const fn = (name: string) => {
      const text = new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(source)?.[0];
      if (!text) throw new Error(`no function ${name} in statistics.js`);
      return text;
    };
    // eslint-disable-next-line no-new-func
    B = new Function(`${fn('statDuration')}${fn('fixesLinked')}return { statDuration, fixesLinked };`)();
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
