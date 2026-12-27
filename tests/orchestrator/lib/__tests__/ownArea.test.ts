// =============================================================
// Tests for lib/ownArea.js: an area of files a developer keeps for their own work (ravenseat pick --area), and for the
// ownership check that reads it (lib/logic/conflicts.js). Pure: no process, no git; the time is passed in.
// The command itself: queueExternal.test.ts (one smoke test).
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ORCH = '../../../../plugin/scripts/orchestrator';
const L = require(`${ORCH}/lib/queueLogic.js`);
// Read when a test needs it, so the tests of the ownership check do not depend on the module being there.
const area = () => require(`${ORCH}/lib/ownArea.js`);

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 27, 10, 0).getTime();
type Task = Record<string, unknown> & { id: string };
const task = (id: string, files: string[], more: Record<string, unknown> = {}): Task => ({
  id, title: id, domain: 'app', class: 'K', status: 'waiting', value: 5, content_min: 30, migr_tens: 0,
  depends_on: [], waiting_on: [], owned_files: files, owner_db: [], shared_patch: [], ...more,
});
/** An area row as the queue file holds it, ending `inMs` from the real time (the ownership check reads the clock). */
const areaRow = (paths: string[], inMs: number, by: string | null = null): Task =>
  task('external-area', paths, {
    status: 'external', external: true, external_name: 'your area',
    area: { paths, until: new Date(Date.now() + inMs).toISOString(), by },
  });

describe('the ownership check and a reserved area', () => {
  it('a ready task with a file in the area waits, and the reason says who works there', () => {
    const t = task('A', ['src/auth/login.js']);
    const mine = areaRow(['src/auth/'], HOUR);
    expect(L.blockers(t, [t, mine])).toEqual([expect.stringMatching(/^you work in src\/auth\/\*\* until \d{1,2} \w{3} (?:\d{4} )?\d{2}:\d{2}$/)]);
    const other = areaRow(['src/auth/'], HOUR, 'Kari');
    expect(L.blockers(t, [t, other])[0]).toMatch(/^Kari works in src\/auth\/\*\* until /);
  });

  it('selectNext starts the task outside the area and leaves the one inside', () => {
    const inside = task('IN', ['src/auth/login.js'], { value: 9 });
    const outside = task('OUT', ['src/pay/card.js']);
    const pick = (rows: Task[]) => L.selectNext({ limits: {}, resolved: [], tasks: rows }).map((v: { id: string }) => v.id);
    expect(pick([inside, outside, areaRow(['src/auth/'], HOUR)])).toEqual(['OUT']);
    expect(pick([inside, outside, areaRow(['src/auth/'], -1000)]).sort()).toEqual(['IN', 'OUT']);
  });

  it('a task outside the area is never held: not by a near name, and not when it only reads in the area', () => {
    const mine = areaRow(['src/auth/'], HOUR);
    for (const t of [
      task('NEAR', ['src/authority.js', 'src/auth-old/a.js']),
      task('READS', ['src/pay/card.js'], { reads: ['src/auth/login.js'] }),
      task('NOFILES', []),
    ])
      expect(L.blockers(t, [t, mine]), t.id).toEqual([]);
  });

  it('work that has started is not held: a review task can be continued, and gets no soft lock note', () => {
    const r = task('R', ['src/auth/login.js'], { status: 'review' });
    const mine = areaRow(['src/auth/'], HOUR);
    expect(L.conflict(r, mine)).toBeNull();
    const { softLockLines } = require(`${ORCH}/lib/logic/conflicts.js`);
    expect(softLockLines(task('W', ['src/auth/login.js']), [mine])).toEqual([]);
  });

  it('a plain record outside the queue keeps its own rule and words', () => {
    const plain = task('external-kari', ['package.json'], { status: 'external', external: true, external_name: 'kari' });
    expect(L.conflict(task('A', ['package.json']), plain)).toBe('file package.json is owned by external-kari (work outside the queue: kari)');
  });
});

describe('the paths of an area', () => {
  const hit = (f: string, ...paths: string[]) => area().areaHit(f, area().areaPaths(paths).paths) !== null;

  it.each([
    ['src/auth/a/b.js', 'src/auth/**', true],
    ['SRC/Auth/a.js', 'src/auth/**', true],
    ['src/auth/', 'src/auth/**', true],
    ['src/', 'src/auth/**', true],
    ['src/auth/a.js', 'src/auth', true],
    ['src/auth.js', 'src/auth', false],
    ['src/a.js', './src/a.js', true],
    ['src\\auth\\a.js', 'src\\auth\\**', true],
    ['src/x/a.test.ts', 'src/**/*.test.ts', true],
    ['src/x/a.ts', 'src/**/*.test.ts', false],
    ['src/x/', 'src/**/*.test.ts', true],
    ['docs/', 'src/**/*.test.ts', false],
    ['src/x/', 'src/*.ts', false],
    ['src/', 'src/*.ts', true],
    ['db/one.sql', '*.sql', true],
    ['anything/at/all.js', '.', true],
  ])('%s against %s: %s', (file, pattern, want) => {
    expect(hit(file, pattern)).toBe(want);
  });

  it('refuses a path outside the repo and an empty list', () => {
    for (const bad of ['../other/**', 'C:/work/src/**', '/etc/**']) expect(area().areaPaths([bad]).error, bad).toContain(bad);
    expect(area().areaPaths([]).error).toContain('--area "src/auth/**"');
  });
});

describe('the end of an area', () => {
  const end = (d: number) => new Date(2026, 11, d, 23, 59, 59, 999).getTime();

  it('no end time: until the end of the day', () => {
    expect(area().areaUntil(undefined, NOW)).toEqual({ at: end(27) });
  });

  it.each([
    ['today', end(27)],
    ['tomorrow', end(28)],
    ['Tomorrow 12:30', new Date(2026, 11, 28, 12, 30).getTime()],
    ['15:00', new Date(2026, 11, 27, 15, 0).getTime()],
    ['09:00', new Date(2026, 11, 28, 9, 0).getTime()],
    ['2026-12-30', end(30)],
    ['2026-12-30T08:00', new Date(2026, 11, 30, 8, 0).getTime()],
  ])('%s', (text, at) => {
    expect(area().areaUntil(text, NOW)).toEqual({ at });
  });

  it('a time that has passed or cannot be read is refused, never guessed', () => {
    expect(area().areaUntil('2026-12-26', NOW).error).toContain('has passed');
    for (const bad of ['next week', '25:00', '2026-13-40', 'tomorrow 25:00', '']) expect(area().areaUntil(bad, NOW).error, bad).toContain('tomorrow');
  });
});

describe('reserving and releasing', () => {
  const queue = () => ({
    tasks: [
      task('IN', ['src/auth/login.js']),
      task('OUT', ['src/pay/card.js']),
      task('NOFILES', []),
      task('RUN', ['src/auth/session.js', 'src/b.js'], { status: 'running' }),
      task('DONE', ['src/auth/old.js'], { status: 'done' }),
      task('IDEA', ['src/auth/idea.js'], { status: 'proposed' }),
    ] as Task[],
  });
  const reserve = (q: { tasks: Task[] }, more: Record<string, unknown> = {}) =>
    area().reserve(q, { paths: ['src/auth/**'], until: 'tomorrow', now: NOW, files: ['src/auth/login.js', 'src/b.js'], ...more });

  it('counts what waits, what is not affected and what goes on, and says so', () => {
    const r = reserve(queue());
    expect(r).toMatchObject({ fresh: true, held: ['IN'], free: 2, unlisted: 1, going: [{ id: 'RUN', status: 'running', files: ['src/auth/session.js'] }], matches: 1 });
    expect(r.row).toMatchObject({ status: 'external', external: true, area: { paths: ['src/auth/'], by: null } });
    const text = area().answerLines(r, { cli: 'ravenseat', now: NOW }).join('\n');
    expect(text).toContain('You work in src/auth/** until 28 Dec 23:59');
    expect(text).toContain('1 ready task waits for it: IN. 2 are not affected (1 of them lists no files, so the queue cannot tell).');
    expect(text).toContain('RUN (running) already has files there and goes on: src/auth/session.js');
    expect(text).toContain(`ravenseat release ${r.row.id}`);
    expect(text).not.toContain('No file matches');
  });

  it('an area that matches no file is kept, and the answer says it matches nothing now', () => {
    const q = queue();
    const r = reserve(q, { paths: ['src/new/**'] });
    expect(q.tasks.at(-1)).toBe(r.row);
    expect(r).toMatchObject({ held: [], matches: 0 });
    const text = area().answerLines(r, { cli: 'ravenseat', now: NOW }).join('\n');
    expect(text).toContain('No file matches src/new/** now');
    expect(text).toContain('No ready task waits for it.');
  });

  it('a file list that could not be read is not called "no file"', () => {
    const r = reserve(queue(), { files: null });
    expect(r.matches).toBeNull();
    expect(area().answerLines(r, { cli: 'ravenseat', now: NOW }).join('\n')).not.toContain('No file matches');
  });

  it('the same area again moves its end; another area is a row of its own', () => {
    const q = queue();
    const first = reserve(q);
    const again = reserve(q, { until: 'today' });
    expect(again.fresh).toBe(false);
    expect(again.row).toBe(first.row);
    expect(again.row.area.until).toBe(new Date(2026, 11, 27, 23, 59, 59, 999).toISOString());
    expect(reserve(q, { paths: ['docs/**'] }).row.id).not.toBe(first.row.id);
  });

  it('refuses a bad path or time and changes nothing', () => {
    const q = queue();
    const before = JSON.stringify(q);
    expect(reserve(q, { paths: ['../x'] }).error).toBeTruthy();
    expect(reserve(q, { until: 'someday' }).error).toBeTruthy();
    expect(JSON.stringify(q)).toBe(before);
  });

  it('release takes the id or the path, and leaves other rows alone', () => {
    const q = queue();
    const { row } = reserve(q);
    expect(area().release(q, 'IN', NOW)).toBeNull();
    expect(area().release(q, 'src/auth/**', NOW)).toMatchObject({ row: { id: row.id, status: 'done' } });
    expect(area().release(q, row.id, NOW)).toMatchObject({ error: expect.stringContaining('already') });
  });

  it('an area whose time is over is closed; one that lasts, or whose end cannot be read, stays', () => {
    const q = queue();
    const { row } = reserve(q);
    expect(area().closeOver(q, NOW + HOUR)).toEqual([]);
    expect(area().closeOver(q, NOW + 48 * HOUR)).toEqual([row.id]);
    expect(row.status).toBe('done');
    expect(area().areaOver({ area: { paths: ['a/'], until: 'garbled' } }, NOW)).toBe(false);
  });
});
