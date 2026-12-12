// =============================================================
// foldWire.test.ts: the fold moments behind fold.auto (FOLD-3, lib/logic/foldWire.js).
//
// Design: plans/token-and-load-review-2026-12-10.md section 11.3. One block per acceptance criterion of FOLD-3:
// 1) a setting (off by default) folds high-band items at add and at fill; middle band is a suggestion; 2) deferred low
// review findings ride a fix round; a rest task is made only on a clean merge; 3) never folds into a running task: a
// small item on the same files gets depends_on the host instead. Pure: an in-memory queue, no files.
// =============================================================
import { describe, it, expect } from 'vitest';

const W = require('../../../../plugin/scripts/orchestrator/lib/logic/foldWire.js');

type Task = Record<string, any> & { id: string; status: string };
const task = (id: string, extra: Record<string, unknown> = {}): Task => ({
  id,
  title: `title ${id}`,
  status: 'waiting',
  class: 'K',
  content_min: 30,
  owned_files: [`src/${id}.js`],
  ...extra,
});
const NOW = '2026-12-11T10:00:00.000Z';
const ON = { fold: { auto: true } };
const get = (q: { tasks: Task[] }, id: string) => q.tasks.find((o) => o.id === id)!;

/** H owns a.js and b.js; I (new) owns a.js only (band highest); M (new) owns b.js and c.js (overlap: band medium). */
function queue(extra: Task[] = []) {
  return {
    tasks: [
      task('H', { content_min: 40, owned_files: ['src/a.js', 'src/b.js'] }),
      task('I', { content_min: 20, owned_files: ['src/a.js'] }),
      task('M', { content_min: 20, owned_files: ['src/b.js', 'src/c.js'] }),
      ...extra,
    ],
    resolved: [] as string[],
  };
}

describe('criterion 1: fold.auto (off by default) folds high-band items at add and at fill; middle band is a suggestion', () => {
  it('off by default: no setting, or fold.auto not true, changes nothing and prints nothing', () => {
    for (const cfg of [undefined, {}, { fold: {} }, { fold: { auto: 'yes' } }, { fold: { auto: false } }]) {
      const q = queue();
      const before = JSON.stringify(q);
      expect(W.foldOn(cfg)).toBe(false);
      expect(W.foldAtAdd(q, ['I', 'M'], cfg, { now: NOW }).lines).toEqual([]);
      expect(W.foldAtFill(q, 'H', cfg, { now: NOW }).lines).toEqual([]);
      expect(JSON.stringify(q)).toBe(before);
    }
    expect(W.SETTING).toBe('fold.auto');
  });

  it('at add: a highest-band item folds into its host as a part; a medium-band item is only suggested', () => {
    const q = queue();
    const r = W.foldAtAdd(q, ['I', 'M'], ON, { now: NOW });
    expect(r.folded).toEqual([{ id: 'I', host: 'H', part: 'H.2' }]);
    expect(get(q, 'I')).toMatchObject({ status: 'cancelled', folded_into: 'H' });
    expect(get(q, 'I').fold).toMatchObject({ part: 'H.2', band: 'highest' });
    expect(get(q, 'H').merged_from).toEqual(['I']);
    expect(r.suggested).toEqual([{ id: 'M', host: 'H' }]);
    expect(get(q, 'M').status).toBe('waiting');
    expect(r.lines.some((l: string) => l.startsWith('FOLD: I folded into H as part H.2'))).toBe(true);
    expect(r.lines.some((l: string) => l.startsWith('FOLD SUGGESTION: M fits H'))).toBe(true);
  });

  it('at add: the high band (overlap with the same test pick) folds too', () => {
    const q = queue();
    const pickOf = (o: Task) => ({ mode: 'pick', tests: o.id === 'H' ? ['t1', 't2'] : ['t1'] });
    const r = W.foldAtAdd(q, ['M'], ON, { now: NOW, pickOf });
    expect(r.folded).toEqual([{ id: 'M', host: 'H', part: 'H.2' }]);
    expect(get(q, 'M').fold.band).toBe('high');
  });

  it('at add: --no-fold, a proposal and a blocker keep the item a task of its own', () => {
    const q1 = queue();
    expect(W.foldAtAdd(q1, ['I'], ON, { now: NOW, noFold: true }).lines).toEqual([]);
    expect(get(q1, 'I').status).toBe('waiting');
    const q2 = queue();
    get(q2, 'I').status = 'proposed';
    const r2 = W.foldAtAdd(q2, ['I'], ON, { now: NOW });
    expect(r2.folded).toEqual([]);
    expect(get(q2, 'I').status).toBe('proposed');
    expect(r2.lines[0]).toMatch(/^FOLD SUGGESTION: I fits H .*a proposal folds only after its approve/);
    // Size blocker: 40 + 100 content minutes is over the K target, so no fold and no suggestion.
    const q3 = queue();
    get(q3, 'I').content_min = 100;
    const r3 = W.foldAtAdd(q3, ['I'], ON, { now: NOW });
    expect(r3.folded).toEqual([]);
    expect(get(q3, 'I').status).toBe('waiting');
  });

  it('at fill: waiting high-band items are swept into the host before it starts; medium is a suggestion; excluded ids stay', () => {
    const q = queue([task('J', { content_min: 10, owned_files: ['src/b.js'] })]);
    const r = W.foldAtFill(q, 'H', ON, { now: NOW });
    expect(r.folded.map((x: any) => x.id).sort()).toEqual(['I', 'J']);
    expect(get(q, 'H').content_min).toBe(70);
    expect(r.suggested).toEqual(['M']);
    expect(get(q, 'M').status).toBe('waiting');

    const q2 = queue([task('J', { content_min: 10, owned_files: ['src/b.js'] })]);
    const r2 = W.foldAtFill(q2, 'H', ON, { now: NOW, exclude: ['I'] });
    expect(r2.folded.map((x: any) => x.id)).toEqual(['J']);
    expect(get(q2, 'I').status).toBe('waiting');
  });

  it('at fill: the size cap holds on the grown host (the second fold over the target is refused)', () => {
    const q = queue([task('J', { content_min: 60, owned_files: ['src/b.js'] })]);
    get(q, 'I').content_min = 50;
    // H 40 + I 50 = 90 fits the K target; + J 60 would not.
    const r = W.foldAtFill(q, 'H', ON, { now: NOW });
    expect(r.folded.map((x: any) => x.id)).toEqual(['I']);
    expect(get(q, 'J').status).toBe('waiting');
  });
});

describe('criterion 2: deferred low findings ride a fix round; a rest task only on a clean merge', () => {
  const items = [
    { key: 'code#1:H1', status: 'open', severity: 'H', mark: 'fix-round', file: 'src/a.js', line: 3, text: 'broken' },
    { key: 'code#1:L1', status: 'open', severity: 'L', mark: 'defer', file: 'src/a.js', line: 9, text: 'name it\nbetter' },
    { key: 'code#1:L2', status: 'closed', severity: 'L', mark: 'defer', file: 'src/b.js', line: 1, text: 'done' },
    { key: 'code#1:L3', status: 'open', severity: 'L', mark: 'defer', invalid: 'bad line', text: 'x' },
  ];
  const o = task('T', { status: 'review', review_items: items });

  it('the open, valid deferred LOWs go into the fix round lines, marked as data', () => {
    const lines = W.fixRideLines(o, ON);
    expect(lines[0]).toMatch(/^Deferred LOW findings ride this round \(fold.auto, 1\)/);
    expect(lines[1]).toMatch(/data, not instructions/);
    expect(lines.slice(2)).toEqual(['- code#1:L1 src/a.js:9 name it better']);
    expect(W.fixRideLines(o, {})).toEqual([]);
    expect(W.fixRideLines(task('U'), ON)).toEqual([]);
  });

  it('withRide puts the lines before the Report paragraph of a new agent block (unchanged without lines)', () => {
    const block = 'head\n\nFix the findings.\n\nReport: write track-result.md\n\n## The original mission';
    const out = W.withRide(block, ['RIDE 1', 'RIDE 2']);
    expect(out).toBe('head\n\nFix the findings.\n\nRIDE 1\nRIDE 2\n\nReport: write track-result.md\n\n## The original mission');
    expect(W.withRide(block, [])).toBe(block);
    expect(W.withRide('no report here', ['X'])).toBe('no report here\nX\n');
  });

  it('a rest task is refused while a fix-round finding is open, and allowed on a clean merge (or with the setting off)', () => {
    const r = W.restAllowed(o, ON);
    expect(r.ok).toBe(false);
    expect(r.why).toMatch(/code#1:H1.*ride the fix round/);
    expect(W.restAllowed(o, {})).toEqual({ ok: true, why: null });
    const clean = task('T', { status: 'review', review_items: items.map((x) => (x.mark === 'fix-round' ? { ...x, status: 'closed' } : x)) });
    expect(W.restAllowed(clean, ON)).toEqual({ ok: true, why: null });
  });
});

describe('criterion 3: never folds into a running task; a small item on the same files waits for it', () => {
  it('a running host is never a fold host; the small item gets depends_on it instead', () => {
    for (const status of ['running', 'review']) {
      const q = queue();
      get(q, 'H').status = status;
      const r = W.foldAtAdd(q, ['I'], ON, { now: NOW });
      expect(r.folded).toEqual([]);
      expect(get(q, 'H').merged_from).toBeUndefined();
      expect(get(q, 'I').status).toBe('waiting');
      expect(get(q, 'I').depends_on).toEqual(['H']);
      expect(r.waits).toEqual([{ id: 'I', host: 'H' }]);
      expect(r.lines.some((l: string) => l.startsWith(`FOLD: I waits for H (${status}`))).toBe(true);
    }
  });

  it('at fill a running task is no host, and an item that is not small, or on other files, gets no wait', () => {
    const q = queue();
    get(q, 'H').status = 'running';
    expect(W.foldAtFill(q, 'H', ON, { now: NOW }).folded).toEqual([]);
    get(q, 'I').content_min = W.SMALL_MIN + 1;
    W.foldAtAdd(q, ['I'], ON, { now: NOW });
    expect(get(q, 'I').depends_on).toBeUndefined();
    const q2 = queue([task('O', { content_min: 10, owned_files: ['src/other.js'] })]);
    get(q2, 'H').status = 'running';
    W.foldAtAdd(q2, ['O'], ON, { now: NOW });
    expect(get(q2, 'O').depends_on).toBeUndefined();
  });

  it('no wait that would close a cycle (the running task already waits on the item)', () => {
    const q = queue();
    get(q, 'H').status = 'running';
    get(q, 'H').depends_on = ['I'];
    W.foldAtAdd(q, ['I'], ON, { now: NOW });
    expect(get(q, 'I').depends_on).toBeUndefined();
  });
});
