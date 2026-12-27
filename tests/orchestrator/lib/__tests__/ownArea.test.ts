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

  it('a shared patch or a hotspot patch in the area is held too, unless shared patches never collide', () => {
    const mine = areaRow(['src/auth/'], HOUR);
    const patch = task('P', [], { shared_patch: ['src/auth/login.js'] });
    expect(L.blockers(patch, [patch, mine])).toEqual([expect.stringMatching(/^you work in src\/auth\/\*\* until /)]);
    expect(L.conflict(patch, mine, { sharedPatchCollides: false })).toBeNull();
    const hotspot = task('H', [], { hotspot_patch: ['src/auth/routes.js'] });
    expect(L.blockers(hotspot, [hotspot, mine])).toEqual([expect.stringMatching(/^you work in src\/auth\/\*\* until /)]);
  });

  it('a proposed task in the area has the conflict too, so an approval shows it', () => {
    expect(L.conflict(task('IDEA', ['src/auth/idea.js'], { status: 'proposed' }), areaRow(['src/auth/'], HOUR))).toMatch(/^you work in src\/auth\/\*\* until /);
  });

  // Review M1: the field alone made a row an area, so a running task with it held nothing.
  it('a task with an `area` field is no area: it keeps its locks, and release does not end it', () => {
    const { softLockLines, claimOf } = require(`${ORCH}/lib/logic/conflicts.js`);
    const stray = { paths: ['x/'], until: new Date(Date.now() - 1000).toISOString(), by: null };
    for (const value of ['auth', stray]) {
      const run = task('RUN', ['package.json', 'src/a.js'], { status: 'running', owner_db: ['orders'], hotspot_patch: ['src/routes.js'], area: value });
      expect(L.conflict(task('A', ['package.json']), run)).toBe('file package.json is owned by RUN');
      expect(L.conflict(task('B', [], { owner_db: ['orders'] }), run)).toBe('DB function orders is owned by RUN');
      expect(L.conflict(task('C', [], { hotspot_patch: ['src/routes.js'] }), run)).toBe('hotspot src/routes.js is being changed by RUN');
      expect(softLockLines(task('D', ['src/a.js']), [run])).toEqual([expect.stringContaining('SOFT LOCK: src/a.js')]);
      expect(claimOf(run)).toEqual(['package.json', 'src/a.js']);
      expect(area().release({ tasks: [run] }, 'RUN')).toBeNull();
      expect(area().closeOver({ tasks: [run] })).toEqual([]);
    }
  });

  it('an area whose time is over claims no file, one that lasts claims its own', () => {
    const { claimOf } = require(`${ORCH}/lib/logic/conflicts.js`);
    expect(claimOf(areaRow(['src/auth/'], -1000))).toEqual([]);
    expect(claimOf(areaRow(['src/auth/'], HOUR))).toEqual(['src/auth/']);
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

  it('is shown with its year only when that is another one', () => {
    const at = new Date(2026, 11, 28, 9, 5).toISOString();
    expect(area().untilText(at, NOW)).toBe('28 Dec 09:05');
    expect(area().untilText(at, new Date(2027, 0, 2).getTime())).toBe('28 Dec 2026 09:05');
    expect(area().untilText('garbled', NOW)).toBe('it is released');
  });

  it('a time that has passed or cannot be read is refused, never guessed', () => {
    expect(area().areaUntil('2026-12-26', NOW).error).toContain('has passed');
    for (const bad of ['next week', '25:00', '2026-13-40', 'tomorrow 25:00', '']) expect(area().areaUntil(bad, NOW).error, bad).toContain('tomorrow');
  });
});

describe('the lines push-check names your commits with (logic/external.js ownCommitLines)', () => {
  const lines = (n: number, subject = 'fix by hand') => {
    const commits = Array.from({ length: n }, (_, i) => ({ sha: `${String(i + 1).padStart(8, '0')}abcdef`, subject, mine: true }));
    return require(`${ORCH}/lib/logic/external.js`).ownCommitLines(commits, { one: 'goes along', more: 'go along' }) as string[];
  };

  it('none: no line. One: on the line itself. Two: a list, in the order given', () => {
    expect(lines(0)).toEqual([]);
    expect(lines(1)).toEqual(['Your commit goes along: 00000001 fix by hand']);
    expect(lines(2)).toEqual(['Your 2 commits go along:', '  00000001 fix by hand', '  00000002 fix by hand']);
  });

  it('twelve: ten by name and how many more there are', () => {
    const out = lines(12);
    expect(out).toHaveLength(12);
    expect(out[0]).toBe('Your 12 commits go along:');
    expect(out[10]).toBe('  00000010 fix by hand');
    expect(out[11]).toBe('  ... and 2 more (ravenseat external lists them)');
  });

  it('a subject over 100 characters is cut there', () => {
    expect(lines(1, 'x'.repeat(130))).toEqual([`Your commit goes along: 00000001 ${'x'.repeat(100)}`]);
  });

  // "Your" only for the local git user (owner answer to FLOW-OWNWORK-1.fixcap0).
  const US = String.fromCharCode(0x1f);
  const ME = 'Ola Dev <ola@example.invalid> 1798383097 +0100\n';
  const said = (authors: [email: string, name: string][] | null, ident: string | null) => {
    const X = require(`${ORCH}/lib/logic/external.js`);
    const commits = (authors ?? [['', '']]).map((_, i) => ({ sha: `${i + 1}`.repeat(40), subject: 'fix' }));
    const log = authors && authors.map(([email, name], i) => [commits[i].sha, email, name].join(US)).join('\n');
    const made = X.commitAuthors(commits, { log, ident });
    return { lines: X.ownCommitLines(made, { one: 'goes along', more: 'go along' }) as string[], count: X.commitWords(made).count as string };
  };

  it('the local git user, in any letter case: your commit', () => {
    expect(said([['Ola@Example.invalid', 'Ola']], ME)).toEqual({ lines: ['Your commit goes along: 11111111 fix'], count: '1 of your own' });
  });

  it('someone else, also with the same name: the author by name', () => {
    expect(said([['kari@example.invalid', 'Ola Dev']], ME)).toEqual({
      lines: ['Commit by Ola Dev, not from the queue, goes along: 11111111 fix'],
      count: '1 not from the queue',
    });
  });

  it('a mixed list says who made each', () => {
    expect(said([['ola@example.invalid', 'Ola Dev'], ['kari@example.invalid', 'Kari']], ME)).toEqual({
      lines: ['2 commits not from the queue go along:', '  11111111 fix (yours)', '  22222222 fix (by Kari)'],
      count: '2 not from the queue (1 of your own)',
    });
  });

  it('an unknown local user or author is never "your", also when both are empty', () => {
    const byOla = ['Commit by Ola Dev, not from the queue, goes along: 11111111 fix'];
    for (const ident of [null, '', 'Ola Dev <> 1798383097 +0100']) {
      expect(said([['ola@example.invalid', 'Ola Dev']], ident).lines, String(ident)).toEqual(byOla);
      expect(said([['', '']], ident).lines, String(ident)).toEqual(['Commit not from the queue goes along: 11111111 fix']);
    }
    expect(said(null, ME).lines).toEqual(['Commit not from the queue goes along: 11111111 fix']);
  });

  it('a subject has no control characters, so it cannot write over who made the commit', () => {
    const X = require(`${ORCH}/lib/logic/external.js`);
    const sha = '1'.repeat(40);
    const log = [sha, 'kari@example.invalid', 'Kari'].join(US);
    const [made, none] = X.commitAuthors([{ sha, subject: 'fix\r\u001b[2KYour commit\u202e' }, { sha }], { log, ident: ME });
    expect(made.subject).toBe('fix[2KYour commit');
    expect(none).not.toHaveProperty('subject');
    expect(X.ownCommitLines([made], { one: 'goes along', more: 'go along' })).toEqual(['Commit by Kari, not from the queue, goes along: 11111111 fix[2KYour commit']);
  });

  it('an author name has no control characters and is cut at 60', () => {
    const name = `K\u001b[2J\u202e${'x'.repeat(80)}`;
    expect(said([['kari@example.invalid', name]], ME).lines[0]).toBe(`Commit by K[2J${'x'.repeat(56)}, not from the queue, goes along: 11111111 fix`);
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
    const docs = reserve(q, { paths: ['docs/**'], until: 'today' }).row;
    expect(docs.id).not.toBe(first.row.id);
    // Same person, same end: the names differ, so `external done "<name>"` ends the right one.
    expect([docs.external_name, first.row.external_name]).toEqual(['your area docs/** until 27 Dec 23:59', 'your area src/auth/** until 27 Dec 23:59']);
    expect(L.externalDone(q, first.row.external_name).row).toBe(first.row);
    expect(docs.status).toBe('external');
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
