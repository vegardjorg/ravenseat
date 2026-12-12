// =============================================================
// foldParts.test.ts: folded parts as first-class rows (FOLD-2, lib/logic/foldParts.js).
//
// Design: plans/token-and-load-review-2026-12-10.md section 11.3. The acceptance criteria of FOLD-2, one block each:
// 1) a part keeps its id (HOST.n), origin, acceptance and cost share; 2) the mission is generated from the parts;
// 3) receive checks acceptance per part, a part not done unfolds back to a waiting task and the rest merges. Plus the
// host's close (done: parts done with their cost share; cancelled: parts unfold) and the dependency redirect. Pure: an
// in-memory queue, no files.
// =============================================================
import { describe, it, expect } from 'vitest';

const P = require('../../../../plugin/scripts/orchestrator/lib/logic/foldParts.js');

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

/** A host H with items A and B folded in (A first, so A is H.2 and B is H.3). */
function folded(extra: { a?: Record<string, unknown>; b?: Record<string, unknown>; more?: Task[] } = {}) {
  const queue: { tasks: Task[]; resolved: string[] } = {
    tasks: [
      task('H', { content_min: 40, acceptance: ['host criterion'] }),
      task('A', { content_min: 20, source: 'review of X', acceptance: ['A does one', 'A does two'], mission: 'Fix the A thing.', ...extra.a }),
      task('B', { content_min: 20, done_when: 'npx vitest run b.test.ts', mission: 'Fix the B thing.', ...extra.b }),
      ...(extra.more ?? []),
    ],
    resolved: [],
  };
  const a = P.foldPart(queue, 'A', 'H', { now: NOW, by: 'test', band: 'highest', score: 9 });
  const b = P.foldPart(queue, 'B', 'H', { now: NOW, by: 'test' });
  expect(a.error).toEqual([]);
  expect(b.error).toEqual([]);
  const get = (id: string) => queue.tasks.find((o) => o.id === id)!;
  return { queue, get };
}

describe('criterion 1: a part keeps id (HOST.n), origin, acceptance and cost share', () => {
  it('the item row stays with its own id, gets the part id H.2 / H.3, its origin, acceptance and a cost share', () => {
    const { queue, get } = folded();
    const A = get('A');
    expect(A.status).toBe('cancelled');
    expect(A.folded_into).toBe('H');
    expect(A.fold).toMatchObject({ part: 'H.2', origin: 'A', source: 'review of X', from_status: 'waiting', content_min: 20, band: 'highest', score: 9 });
    expect(A.acceptance).toEqual(['A does one', 'A does two']);
    expect(get('B').fold.part).toBe('H.3');
    // Shares by minutes: host 40 + 20 + 20 = 80, so each part a quarter and the host's own work the half.
    expect(A.fold.cost_share).toBe(0.25);
    expect(get('B').fold.cost_share).toBe(0.25);
    expect(P.costShares(get('H'), P.partsOf(queue, 'H')).host).toBe(0.5);
    expect(P.partsOf(queue, 'H').map((o: Task) => o.fold.part)).toEqual(['H.2', 'H.3']);
    expect(P.findPart(queue, 'H.3').id).toBe('B');
  });

  it('the host takes the minutes, files and merged_from; a part number is never reused after an unfold', () => {
    const { queue, get } = folded();
    const H = get('H');
    expect(H.content_min).toBe(80);
    expect(H.owned_files).toEqual(['src/H.js', 'src/A.js', 'src/B.js']);
    expect(H.merged_from).toEqual(['A', 'B']);
    expect(P.unfoldPart(queue, 'H.3', { now: NOW, reason: 'test' }).error).toEqual([]);
    queue.tasks.push(task('C', { content_min: 10 }));
    expect(P.foldPart(queue, 'C', 'H', { now: NOW }).part).toBe('H.4');
  });

  it('an item file under a host folder entry is not added again (the count the files blocker checked)', () => {
    const queue = {
      tasks: [task('H', { owned_files: ['src/lib/'] }), task('A', { owned_files: ['src/lib/a.js', 'src/y.js'] })],
      resolved: [],
    };
    expect(P.foldPart(queue, 'A', 'H', { now: NOW }).error).toEqual([]);
    expect(queue.tasks[0].owned_files).toEqual(['src/lib/', 'src/y.js']);
  });

  it('refuses with the FOLD-1 blockers and leaves the queue untouched', () => {
    const queue = { tasks: [task('H', { status: 'running' }), task('A')], resolved: [] };
    const before = JSON.stringify(queue);
    const r = P.foldPart(queue, 'A', 'H', { now: NOW });
    expect(r.error.join(' ')).toMatch(/host-state/);
    expect(JSON.stringify(queue)).toBe(before);
    expect(P.foldPart(queue, 'nope', 'H').error).toEqual(['unknown task nope']);
  });

  it('an item with parts of its own never folds', () => {
    const { queue } = folded();
    queue.tasks.push(task('G', { content_min: 10 }));
    expect(P.foldPart(queue, 'H', 'G', { now: NOW }).error.join(' ')).toMatch(/parts of its own/);
  });

  it('tasks that waited on the item wait on the host, and an unfold puts them back', () => {
    const { queue, get } = folded({ more: [task('D1', { depends_on: ['A'] }), task('D2', { depends_on: ['A', 'H'] })] });
    expect(get('D1').depends_on).toEqual(['H']);
    expect(get('D2').depends_on).toEqual(['H']);
    P.unfoldPart(queue, 'A', { now: NOW, reason: 'test' });
    expect(get('D1').depends_on).toEqual(['A']);
    // D2 waited on the host already before the fold, so it keeps it.
    expect(get('D2').depends_on.sort()).toEqual(['A', 'H']);
  });

  it('a dependent of two parts keeps waiting on the host until both are unfolded, in either order', () => {
    for (const order of [['A', 'B'], ['B', 'A']]) {
      const { queue, get } = folded({ more: [task('X', { depends_on: ['A', 'B'] })] });
      expect(get('X').depends_on).toEqual(['H']);
      P.unfoldPart(queue, order[0], { now: NOW, reason: 'test' });
      expect(get('X').depends_on.sort()).toEqual([order[0], 'H'].sort());
      P.unfoldPart(queue, order[1], { now: NOW, reason: 'test' });
      expect(get('X').depends_on.sort()).toEqual(['A', 'B']);
    }
  });

  it('an unfold takes back the list fields its fold added; a value another folded part brings stays', () => {
    const { queue, get } = folded({
      a: { labels: ['ux'], reads: ['docs/a.md'] },
      b: { labels: ['ux', 'api'] },
      more: [],
    });
    const H = get('H');
    expect(get('A').fold.added).toMatchObject({ labels: ['ux'], reads: ['docs/a.md'] });
    expect(get('B').fold.added).toMatchObject({ labels: ['api'] });
    expect(H.labels).toEqual(['ux', 'api']);
    P.unfoldPart(queue, 'A', { now: NOW, reason: 'test' });
    expect(H.labels).toEqual(['ux', 'api']);
    expect(H.reads).toBeUndefined();
    // B took 'ux' over, so its unfold takes it back.
    expect(get('B').fold.added.labels).toEqual(['api', 'ux']);
    P.unfoldPart(queue, 'B', { now: NOW, reason: 'test' });
    expect(H.labels).toBeUndefined();
  });

  it('the host waits on an unfolded item again when it did before the fold', () => {
    const queue = { tasks: [task('H', { depends_on: ['A'] }), task('A')], resolved: [] };
    expect(P.foldPart(queue, 'A', 'H', { now: NOW }).error).toEqual([]);
    expect(queue.tasks[0].depends_on).toEqual([]);
    expect(queue.tasks[1].fold.host_waited).toBe(true);
    P.unfoldPart(queue, 'A', { now: NOW, reason: 'test' });
    expect(queue.tasks[0].depends_on).toEqual(['A']);
  });

  it('a part still folded in that waits on the unfolded item makes the host wait on it, until that part unfolds too', () => {
    const { queue, get } = folded({ b: { depends_on: ['A'] } });
    const H = get('H');
    // A is inside the host when B folds, so the host does not wait on it.
    expect(H.depends_on ?? []).not.toContain('A');
    P.unfoldPart(queue, 'A', { now: NOW, reason: 'test' });
    expect(H.depends_on).toEqual(['A']);
    expect(get('B').fold.added.depends_on).toEqual(['A']);
    P.unfoldPart(queue, 'B', { now: NOW, reason: 'test' });
    expect(H.depends_on).toEqual([]);
  });
});

describe('criterion 2: the mission is generated from the parts', () => {
  it('one section per part with id, origin, share, files, acceptance, done command and its mission; how to report', () => {
    const { queue, get } = folded();
    const text = P.partsMissionLines(get('H'), queue).join('\n');
    expect(text).toMatch(/part H\.1\), this task carries 2 folded part/);
    expect(text).toMatch(/`PART <part id> DONE` or `PART <part id> NOT DONE <why>`/);
    expect(text).toMatch(/### Part H\.2 \(origin A: title A; class K; about 20 min, cost share 25%\)/);
    expect(text).toMatch(/Source: review of X/);
    expect(text).toMatch(/Files: src\/A\.js/);
    expect(text).toMatch(/\*\*Acceptance for H\.2:\*\*\n1\. A does one\n2\. A does two/);
    expect(text).toMatch(/Fix the A thing\./);
    expect(text).toMatch(/### Part H\.3 \(origin B/);
    expect(text).toMatch(/Done command for H\.3: `npx vitest run b\.test\.ts`/);
    expect(text.indexOf('H.2')).toBeLessThan(text.indexOf('### Part H.3'));
  });

  it('a task without parts gets no lines (the track block is unchanged)', () => {
    const queue = { tasks: [task('H')] };
    expect(P.partsMissionLines(queue.tasks[0], queue)).toEqual([]);
  });
});

describe('criterion 3: receive checks acceptance per part; a part not done unfolds, the rest merges', () => {
  it('a part reported not done is a waiting task again; the done one stays in the host', () => {
    const { queue, get } = folded();
    const report = ['RESULT status=DONE branch=queue/H', 'PART H.2 DONE', '- PART H.3: NOT DONE: the b test needs a fixture'].join('\n');
    const r = P.receiveParts(queue, get('H'), report, { status: 'DONE', now: NOW });
    expect(r.done).toEqual(['H.2']);
    expect(r.unfolded).toEqual([{ id: 'B', part: 'H.3', reason: 'reported NOT DONE: the b test needs a fixture' }]);
    const B = get('B');
    expect(B.status).toBe('waiting');
    expect(B.folded_into).toBeUndefined();
    expect(B.fold.unfolded).toMatchObject({ at: NOW, into_status: 'waiting' });
    expect(B.remarks.at(-1)).toMatch(/unfolded from H \(part H\.3\)/);
    // The rest merges: A is still a part, the host lost B's minutes and merged_from entry, A's share is recomputed.
    expect(get('A').folded_into).toBe('H');
    expect(get('H').merged_from).toEqual(['A']);
    expect(get('H').content_min).toBe(60);
    expect(get('A').fold.cost_share).toBe(0.33);
    expect(r.lines.some((l: string) => l.startsWith('UNFOLDED: part H.3'))).toBe(true);
  });

  it('a part not reported unfolds; the origin id works as the part id', () => {
    const { queue, get } = folded();
    const r = P.receiveParts(queue, get('H'), 'PART `A` MET', { status: 'DONE', now: NOW });
    expect(r.done).toEqual(['H.2']);
    expect(r.unfolded.map((u: { id: string }) => u.id)).toEqual(['B']);
    expect(r.unfolded[0].reason).toMatch(/not reported/);
  });

  it('a PARTIAL delivery or a missing report changes no part', () => {
    const { queue, get } = folded();
    const before = JSON.stringify(queue);
    expect(P.receiveParts(queue, get('H'), 'PART H.2 NOT DONE', { status: 'PARTIAL', now: NOW }).skipped).toMatch(/PARTIAL/);
    expect(P.receiveParts(queue, get('H'), '', { status: 'DONE', now: NOW }).skipped).toMatch(/no report/);
    expect(JSON.stringify(queue)).toBe(before);
  });

  it('a host without parts: nothing to do', () => {
    const queue = { tasks: [task('H')] };
    expect(P.receiveParts(queue, queue.tasks[0], 'PART H.2 DONE', { status: 'DONE' })).toEqual({ done: [], unfolded: [], skipped: null, lines: [] });
  });

  it('a proposed item unfolds back to proposed, never past the approval', () => {
    const { queue, get } = folded({ b: { status: 'proposed' } });
    P.receiveParts(queue, get('H'), 'PART H.2 DONE', { status: 'DONE', now: NOW });
    expect(get('B').status).toBe('proposed');
  });

  it('readPartLines: the last line per id wins, only DONE and MET count as done', () => {
    const m = P.readPartLines('PART H.2 NOT DONE\nPART H.2 DONE\nPART H.3 UNCLEAR why\n`PART H.4` partial\nno PART line here');
    expect(m.get('H.2')).toMatchObject({ done: true, status: 'DONE' });
    expect(m.get('H.3')).toMatchObject({ done: false, status: 'UNCLEAR', note: 'why' });
    expect(m.get('H.4')).toMatchObject({ done: false, status: 'PARTIAL' });
    expect(m.size).toBe(3);
  });
});

describe('the host closes', () => {
  it('done: the parts still folded are done with their cost share of the measured cost', () => {
    const { queue, get } = folded();
    const H = get('H');
    H.status = 'done';
    H.cost = { usd: 8 };
    const r = P.hostClosed(queue, H, { now: NOW });
    expect(r.done).toEqual(['A', 'B']);
    expect(get('A')).toMatchObject({ status: 'done', done: NOW, folded_into: 'H' });
    expect(get('A').fold).toMatchObject({ cost_share: 0.25, cost_usd: 2 });
    expect(P.isPart(get('A'))).toBe(true);
    // A done part is not unfolded any more.
    expect(P.unfoldPart(queue, 'A').error.join(' ')).toMatch(/done with its host/);
  });

  it('cancelled: every part unfolds back to waiting', () => {
    const { queue, get } = folded();
    const H = get('H');
    H.status = 'cancelled';
    expect(P.hostClosed(queue, H, { now: NOW }).unfolded).toEqual(['A', 'B']);
    expect(get('A').status).toBe('waiting');
    expect(get('B').status).toBe('waiting');
  });

  it('any other status: nothing', () => {
    const { queue, get } = folded();
    get('H').status = 'review';
    expect(P.hostClosed(queue, get('H'), { now: NOW })).toEqual({ done: [], unfolded: [] });
  });
});
