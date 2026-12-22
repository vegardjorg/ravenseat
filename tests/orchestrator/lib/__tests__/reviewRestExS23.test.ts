// =============================================================
// reviewRestExS23.test.ts: the parts of receive and merge that reviewers of BATCH-S35 and AUDIT-1812D-FLOW-1 found untested.
//
// Locks: a resumed batch logs its reused gates once (cli/merge.mjs logReusedOnce); --rerun-gates names why no gate ran
// (receiveChecks.mjs noNewGateLine); the files a WIRE line is checked against when there is no clean trial merge
// (receiveRecord.mjs wiringReaders; the real conflict is in __tests__/wiringFlow.test.ts); what the merge says when the
// QA run after it did not end or did not start (afterMerge.mjs qaAfterMergeStep). No process, no git.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CLI = '../../../../plugin/scripts/orchestrator/cli';

describe('logReusedOnce', () => {
  type State = { reused?: { id: string; layer: string; tip: string }[]; reuse_logged?: boolean };
  const run = async (state: State) => {
    const { logReusedOnce } = await import(`${CLI}/merge.mjs`);
    const seen: unknown[] = [];
    logReusedOnce(state, { save: () => seen.push(`saved ${state.reuse_logged}`), log: (rows: unknown[]) => seen.push(...rows) });
    return seen;
  };

  it('one row per reused gate, the mark saved first; the same state on a resume logs nothing', async () => {
    const state: State = { reused: ['A', 'B'].map((id) => ({ id, layer: 'reuseReceive', tip: id.toLowerCase().repeat(40) })) };
    const row = (track: string) => expect.objectContaining({ event: 'gateLayer', layer: 'reuseReceive', source: 'merge', track });
    expect(await run(state)).toEqual(['saved true', row('A'), row('B')]);
    expect(await run(JSON.parse(JSON.stringify(state)))).toEqual([]);
  });

  it('nothing reused: no row and no mark', async () => {
    for (const state of [{}, { reused: [] }] as State[]) {
      expect(await run(state)).toEqual([]);
      expect(state.reuse_logged).toBeUndefined();
    }
  });
});

describe('noNewGateLine', () => {
  it('names the time budget for a run that started, and the reason itself for one that never did', async () => {
    const { noNewGateLine, waitGaveUp } = await import(`${CLI}/merge/receiveChecks.mjs`);
    const why = waitGaveUp({ record: { exit: 3 }, log: 'NOT COMPLETED: the wait for a gate queue slot ran out after 2 s; nothing ran.' });
    const never = noNewGateLine('A', { ran: false, why });
    expect(never).toContain(`NO NEW GATE RESULT: --rerun-gates asked for a fresh run of A's quick gates, but ${why}, so no new verdict was recorded.`);
    expect(never).not.toContain('time budget');
    expect(noNewGateLine('A', { ran: true, why: 'x' })).toContain('but the run stopped at its time budget, so no new verdict');
  });
});

describe('wiringReaders', () => {
  const BASE = 'b'.repeat(40);
  const TIP = 'c'.repeat(40);
  const TREE = 'd'.repeat(40);
  const read = async (tip: string | null, io: { base?: string | null; tree?: string | null }) => {
    const { wiringReaders } = await import(`${CLI}/merge/receiveRecord.mjs`);
    const merges: string[][] = [];
    const readers = wiringReaders(tip, {
      small: () => (io.base === undefined ? BASE : io.base),
      large: (args: string[]) => (merges.push(args), io.tree ?? null),
      show: (rev: string, file: string) => `${rev}:${file}`,
    }) as ((f: string) => string)[];
    return { from: readers.map((r) => r('a.ts')), merges };
  };

  it('a clean trial merge gives its tree; a failed one gives the base and the tip', async () => {
    expect((await read(TIP, { tree: `${TREE}\n` })).from).toEqual([`${TREE}:a.ts`]);
    expect((await read(TIP, { tree: null })).from).toEqual([`${BASE}:a.ts`, `${TIP}:a.ts`]);
  });

  it('no tip gives the base alone and tries no merge; no base gives no reader', async () => {
    expect(await read(null, {})).toEqual({ from: [`${BASE}:a.ts`], merges: [] });
    expect(await read(TIP, { base: null })).toEqual({ from: [], merges: [] });
  });
});

describe('qaAfterMergeStep: a run that failed is said with its reason, and never thrown', () => {
  const log = console.log;
  let said: string[] = [];
  beforeEach(() => {
    said = [];
    console.log = (l: string) => void said.push(l);
  });
  afterEach(() => {
    console.log = log;
  });

  const step = async (error: Error | null, ids = ['A-1', 'A-2']) => {
    const { qaAfterMergeStep } = await import(`${CLI}/merge/afterMerge.mjs`);
    const { qaConfig } = await import('../../../../plugin/scripts/orchestrator/lib/logic/evidence.js');
    const tasks = ids.map((id) => ({ id, status: 'done', class: 'K', domain: 'd', qa_status: 'waiting', evidence: { type: 'test', ref: ['a.test.ts'] } }));
    let timeout = 0;
    qaAfterMergeStep({
      queue: { tasks },
      qa: qaConfig({ auto: 'auto', autoCommand: 'node {refs}' }),
      spawn: (_exe: string, _args: string[], o: { timeout: number }) => ((timeout = o.timeout), { status: error ? null : 0, error }),
    });
    return timeout;
  };

  it('the budget is one entry budget per entry and a minute, and a run past it says that time', async () => {
    const one = await step(null, ['A-1']);
    const two = await step(null);
    expect(said).toEqual([]);
    expect(one).toBeGreaterThan(60_000);
    expect(two - 60_000).toBe(2 * (one - 60_000));
    await step(Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' }));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(new RegExp(`^QA auto: stopped after the merge: no end within ${two / 1000} s\\. The entries left wait: .* qa auto --run$`));
  });

  it('any other failure says its own message', async () => {
    await step(Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }));
    expect(said).toEqual([expect.stringMatching(/^QA auto: stopped after the merge: spawn node ENOENT\. The entries left wait: /)]);
  });
});
