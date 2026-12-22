// =============================================================
// queueHandover.test.ts: the running handover note in two parts (lib/queueHandover.js + `queue.mjs handover`), the
// "Now" part in hook-after-compact.mjs, and the status line (statusline.mjs + lib/rateLimits.js).
//
// The rules are asserted where they are enforced: the pure functions (date parsing, the 24 h limit, inherited dates,
// "Now" and the active trial section, the 40-line warning, idempotence), and queue.mjs, the hook and the status line run
// as processes against a temporary data folder (QUEUE_FOLDER), so the file writes, the monthly archive file and --dry
// are the real ones.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);

type Result = {
  keep: string;
  archive: Record<string, string>;
  moved: number;
  movedLines: number;
  nowLines: number | null;
  warnings: string[];
};
const HO = require('../../../../plugin/scripts/orchestrator/lib/queueHandover.js') as {
  NOW_MAX_LINES: number;
  parseDate: (
    t: string,
    now: Date,
    o?: { wholeText?: boolean },
  ) => { time?: Date; timeOnly?: { hour: number; minute: number } } | null;
  activeTrial: (heading: string, now: Date) => boolean;
  nowPart: (t: string, max?: number) => string | null;
  archive: (t: string, now?: Date) => Result;
};
const RL = require('../../../../plugin/scripts/orchestrator/lib/rateLimits.js') as {
  fromStatusInput: (input: unknown, now?: number) => unknown;
  shouldWrite: (prev: unknown, next: unknown, now?: number) => boolean;
  observedPercent: (obs: unknown, o?: { now?: number }) => { percent?: number; error?: string };
};

// Local time, as in the note (the orchestrator writes local time).
const NOW = new Date(2026, 9, 30, 10, 0); // 30.10.2026 10:00

const NOTE = [
  '# Running handover note',
  '',
  'Intro that always stays.',
  '',
  '## Now (30.10 morning)',
  'Active: A, B.',
  'Push: last abc.',
  '',
  '## Compact trial (08.10 to 15.10)',
  '- 09.10: old trial log',
  '',
  '## Follow up: load watch (28.10 to 05.11)',
  '- 28.10: active trial log stays',
  '',
  '## 2026-10-09 (after compaction 20)',
  "- undated line inherits the heading's date",
  '  indented continuation goes along',
  '',
  '## Log',
  '- 2026-10-24: ISO dated, old',
  '## 18:39 only a time (inherits the date above)',
  '- 29.10: yesterday without a time counts until the end of the day',
  '- 29.10 09:2x: yesterday morning, over 24 h',
  '- 29.10 10:3x: under 24 h',
  '- 30.10 09:4x: today',
  '',
].join('\n');

describe('queueHandover: date parsing', () => {
  it('reads ISO, DD.MM, DD.MM.YYYY, time first and approximate minutes', () => {
    expect(HO.parseDate('- 2026-10-24: x', NOW)?.time).toEqual(new Date(2026, 9, 24, 23, 59, 59, 999));
    expect(HO.parseDate('- 2026-10-07T1830 x', NOW)?.time).toEqual(new Date(2026, 9, 7, 18, 30, 59, 999));
    expect(HO.parseDate('- 29.10 09:2x: x', NOW)?.time).toEqual(new Date(2026, 9, 29, 9, 29, 59, 999));
    expect(HO.parseDate('- 18:39 24.10: x', NOW)?.time).toEqual(new Date(2026, 9, 24, 18, 39, 59, 999));
    expect(HO.parseDate('## STATUS 18.10.2026 evening', NOW, { wholeText: true })?.time).toEqual(
      new Date(2026, 9, 18, 23, 59, 59, 999),
    );
    expect(HO.parseDate('## 18:39 x', NOW)).toEqual({ timeOnly: { hour: 18, minute: 39 } });
  });

  it('DD.MM without a year that would lie over a month ahead is last year', () => {
    expect(HO.parseDate('- 20.12: x', NOW)?.time?.getFullYear()).toBe(2025);
    expect(HO.parseDate('- 05.11: x', NOW)?.time?.getFullYear()).toBe(2026);
  });

  it('gives null for lines without a date and for invalid dates, and looks only at the start of the log line', () => {
    expect(HO.parseDate('- MO-6c done (db push 4640-4641)', NOW)).toBeNull();
    expect(HO.parseDate('- 31.02: x', NOW)).toBeNull();
    expect(HO.parseDate('- something long first, then a date far out 24.10', NOW)).toBeNull();
  });
});

describe('queueHandover: archive', () => {
  it('moves only entries older than 24 h, and keeps the header, "Now" and the active trial section', () => {
    const r = HO.archive(NOTE, NOW);
    expect(r.keep).toContain('Intro that always stays.');
    expect(r.keep).toContain('## Now (30.10 morning)');
    expect(r.keep).toContain('- 28.10: active trial log stays');
    expect(r.keep).toContain('- 29.10: yesterday without a time');
    expect(r.keep).toContain('- 29.10 10:3x: under 24 h');
    expect(r.keep).toContain('- 30.10 09:4x: today');
    for (const gone of [
      'old trial log',
      "inherits the heading's date",
      'indented continuation',
      'ISO dated',
      '18:39',
      'yesterday morning',
    ])
      expect(r.keep).not.toContain(gone);
    // Sections where everything moved disappear with their heading; an expired trial is archived as a normal log.
    expect(r.keep).not.toContain('## Compact trial');
    expect(r.keep).not.toContain('## 2026-10-09');
    expect(r.moved).toBe(5);
    expect(r.movedLines).toBe(6);
    expect(Object.keys(r.archive)).toEqual(['2026-10']);
    const archived = r.archive['2026-10'];
    expect(archived).toContain(
      "## 2026-10-09 (after compaction 20)\n- undated line inherits the heading's date\n  indented",
    );
    expect(archived).toContain('## Log\n- 2026-10-24: ISO dated, old\n## 18:39 only a time');
    expect(r.nowLines).toBe(2);
    expect(r.warnings).toEqual([]);
  });

  it('archives per month by the entry date', () => {
    const r = HO.archive('## Now\nx\n\n## Log\n- 2026-09-30: sept\n- 2026-10-01: oct\n', NOW);
    expect(Object.keys(r.archive).sort()).toEqual(['2026-09', '2026-10']);
    expect(r.archive['2026-09']).toBe('## Log\n- 2026-09-30: sept\n');
  });

  it('is idempotent: a second run moves nothing and leaves the note as it is', () => {
    const first = HO.archive(NOTE, NOW);
    const second = HO.archive(first.keep, NOW);
    expect(second.moved).toBe(0);
    expect(second.keep).toBe(first.keep);
  });

  it('leaves entries without any time (own, inherited or heading date) in place', () => {
    const r = HO.archive('## Now\nx\n\n## Misc\n- without a date\n', NOW);
    expect(r.moved).toBe(0);
    expect(r.keep).toContain('- without a date');
  });

  it('warns when "Now" has over 40 lines; a missing "Now" is no warning any more (HANDOVER-PRUNE-1)', () => {
    const long = ['## Now', ...Array.from({ length: HO.NOW_MAX_LINES + 1 }, (_, i) => `- line ${i}`)].join('\n');
    expect(HO.archive(long, NOW).warnings[0]).toMatch(/41 lines, the limit is 40/);
    expect(HO.archive(['## Now', ...Array.from({ length: 40 }, () => '- x')].join('\n'), NOW).warnings).toEqual([]);
    expect(HO.archive('## Log\n- x\n', NOW).warnings).toEqual([]);
  });

  it('HANDOVER-PRUNE-1: a dated "## Now (...)" older than 24 h moves whole; a recent or undated one stays', () => {
    const old = HO.archive('# Note\n\n## Now (25.10 evening)\n- active: A\n  detail\n\n## Misc\n- no date\n', NOW);
    expect(old.moved).toBe(1);
    expect(old.archive['2026-10']).toBe('## Now (25.10 evening)\n- active: A\n  detail\n');
    expect(old.keep).toBe('# Note\n\n## Misc\n- no date\n');
    expect(HO.archive(NOTE, NOW).keep).toContain('## Now (30.10 morning)');
    expect(HO.archive('## Now\n- x\n', NOW).moved).toBe(0);
  });

  it('active trial: the end date today or later, or no date', () => {
    expect(HO.activeTrial('## Compact trial (08.10 to 15.10)', NOW)).toBe(false);
    expect(HO.activeTrial('## Compact trial (25.10 to 30.10)', NOW)).toBe(true);
    expect(HO.activeTrial('## Follow up: something', NOW)).toBe(true);
    expect(HO.activeTrial('## Log 25.10 to 30.10', NOW)).toBe(false);
  });

  it('nowPart gives only the "Now" section, cut at max', () => {
    expect(HO.nowPart(NOTE)).toBe('## Now (30.10 morning)\nActive: A, B.\nPush: last abc.');
    expect(HO.nowPart(NOTE, 1)).toBe('## Now (30.10 morning)\nActive: A, B.\n(… 1 more lines in the note)');
    expect(HO.nowPart('## Log\n- x')).toBeNull();
  });
});

// HANDOVER-PRUNE-1 (owner 17.12: "keep it lean", pruning in code): <dataFolder>/handover.json with rules and notes, the
// soft caps, until-pruning, the atomic write, the one-time migration, and the last round built from queue.json.
type Item = { date: string; text: string; until?: string };
type HData = { version: number; rules: Item[]; notes: Item[] };
const HJ = require('../../../../plugin/scripts/orchestrator/lib/queueHandover.js') as {
  RULES_CAP: number;
  NOTES_CAP: number;
  ITEM_MAX: number;
  RETIRED_LINE: string;
  normalizeHandover: (raw: unknown, now?: Date) => { data: HData; pruned: number };
  addItem: (d: HData, kind: string, text: string, o?: Record<string, unknown>) => { data?: HData; error?: string };
  dropItem: (d: HData, n: unknown) => { data?: HData; dropped?: Item; error?: string };
  itemLines: (d: HData) => string[];
  migrateNote: (t: string, now?: Date) => { rules: Item[]; notes: Item[]; rest: string };
  lastRound: (q: unknown) => { active: { id: string; status: string; title: string }[]; merge: { id: string; at: number } | null };
  newestOwnerRow: (log: unknown) => number | null;
  readHandover: (folder: string, now?: Date) => { data: HData; updatedMs: number; pruned: number } | null;
  writeHandover: (folder: string, d: HData) => void;
  handoverJsonCommand: (args: string[], o: Record<string, unknown>) => boolean;
  handoverBlock: (o: Record<string, unknown>) => string;
};

describe('queueHandover: handover.json (HANDOVER-PRUNE-1)', () => {
  const empty = () => HJ.normalizeHandover(null, NOW).data;

  it('rule and note add one line each with the date; drop takes the number show gives (rules first, then notes)', () => {
    let d = HJ.addItem(empty(), 'rule', '  push only on\n«push» ', { now: NOW }).data as HData;
    d = HJ.addItem(d, 'note', 'scratchpad C:/x', { now: NOW, until: '2026-11-02' }).data as HData;
    d = HJ.addItem(d, 'rule', 'no em dashes', { now: NOW }).data as HData;
    expect(d.rules).toEqual([{ date: '2026-10-30', text: 'push only on «push»' }, { date: '2026-10-30', text: 'no em dashes' }]);
    expect(d.notes).toEqual([{ date: '2026-10-30', text: 'scratchpad C:/x', until: '2026-11-02' }]);
    expect(HJ.itemLines(d)).toEqual([
      '1. [rule 2026-10-30] push only on «push»',
      '2. [rule 2026-10-30] no em dashes',
      '3. [note 2026-10-30, until 2026-11-02] scratchpad C:/x',
    ]);
    const r = HJ.dropItem(d, '3');
    expect(r.dropped?.text).toBe('scratchpad C:/x');
    expect(HJ.dropItem(r.data as HData, '1').data?.rules.map((x) => x.text)).toEqual(['no em dashes']);
    expect(HJ.dropItem(d, 9).error).toMatch(/No item 9: there are 3/);
  });

  it('the soft caps and the 200-character line: add says what to do, nothing else is refused', () => {
    let d = empty();
    for (let i = 0; i < HJ.RULES_CAP; i++) d = HJ.addItem(d, 'rule', `r${i}`, { now: NOW }).data as HData;
    expect(HJ.addItem(d, 'rule', 'one more', { now: NOW }).error).toMatch(/12 rules already \(soft cap 12\): drop one first/);
    expect(HJ.addItem(d, 'note', 'a note still fits', { now: NOW }).data?.notes).toHaveLength(1);
    for (let i = 0; i < HJ.NOTES_CAP; i++) d = HJ.addItem(d, 'note', `n${i}`, { now: NOW }).data as HData;
    expect(HJ.addItem(d, 'note', 'x', { now: NOW }).error).toMatch(/soft cap 8/);
    expect(HJ.addItem(empty(), 'rule', 'x'.repeat(HJ.ITEM_MAX + 1), { now: NOW }).error).toMatch(/at most 200/);
    expect(HJ.addItem(empty(), 'rule', '   ', { now: NOW }).error).toMatch(/Give the rule text/);
    expect(HJ.addItem(empty(), 'note', 'x', { now: NOW, until: 'soon' }).error).toMatch(/--until needs a date/);
  });

  it('--until DD.MM without a year is the next occurrence, today or later (fix round 2, M2)', () => {
    const dec = new Date(2026, 11, 20, 12, 0);
    expect(HJ.addItem(empty(), 'note', 'x', { now: dec, until: '05.01' }).data?.notes[0].until).toBe('2027-01-05');
    expect(HJ.addItem(empty(), 'note', 'x', { now: dec, until: '20.12' }).data?.notes[0].until).toBe('2026-12-20');
    expect(HJ.addItem(empty(), 'note', 'x', { now: dec, until: '19.12' }).data?.notes[0].until).toBe('2027-12-19');
    expect(HJ.addItem(empty(), 'note', 'x', { now: dec, until: '2027-01-05' }).data?.notes[0].until).toBe('2027-01-05');
    // Kept after the next read in December, not dropped as past.
    const d = HJ.addItem(empty(), 'note', 'x', { now: dec, until: '05.01' }).data as HData;
    expect(HJ.normalizeHandover(d, dec).data.notes).toHaveLength(1);
  });

  it('notes past until drop out on read; rules never do; unknown fields and broken items are dropped', () => {
    const raw = {
      version: 1,
      rules: [{ date: '2020-01-01', text: 'old rule stays', extra: 1 }, { text: '' }, null],
      notes: [
        { date: '2026-10-20', text: 'expired', until: '2026-10-29' },
        { date: '2026-10-20', text: 'today still', until: '30.10' },
        { date: '2026-10-20', text: 'no until' },
      ],
    };
    const r = HJ.normalizeHandover(raw, NOW);
    expect(r.pruned).toBe(1);
    expect(r.data.rules).toEqual([{ date: '2020-01-01', text: 'old rule stays' }]);
    expect(r.data.notes.map((n) => n.text)).toEqual(['today still', 'no until']);
  });

  it('a hand-edited DD.MM until counts from the note date, so it expires once past (not next year)', () => {
    const raw = { notes: [{ date: '2026-12-01', text: 'past', until: '20.12' }, { date: '2026-12-15', text: 'next year', until: '05.01' }] };
    const after = HJ.normalizeHandover(raw, new Date(2026, 11, 21, 9, 0));
    expect(after.data.notes.map((n) => n.text)).toEqual(['next year']);
    expect(after.pruned).toBe(1);
    // A note with no date (or a future one) still reads from today.
    expect(HJ.normalizeHandover({ notes: [{ text: 'undated', until: '20.12' }] }, new Date(2026, 11, 21)).data.notes).toHaveLength(1);
  });

  it('the questions line cuts 30 long ids to "+N more (decide)" within 160; a tiny block is cut hard', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `QUESTION-WITH-A-LONG-ID-${String(i).padStart(2, '0')}`);
    const round = { active: [], merge: null, questions: ids, unpushed: 0 };
    const block = HJ.handoverBlock({ data: null, round, now: NOW.getTime() });
    const q = block.split('\n').find((l) => l.includes('Open owner questions')) as string;
    expect(q).toMatch(/^ {2}Open owner questions \(30\): QUESTION-WITH-A-LONG-ID-00, .*\+\d+ more \(ravenseat decide\)$/);
    expect(q.length - '  Open owner questions (30): '.length).toBeLessThanOrEqual(160);
    const tiny = HJ.handoverBlock({ data: null, round, now: NOW.getTime(), max: 220 });
    expect(tiny.length).toBeLessThanOrEqual(220);
    expect(tiny.endsWith('…')).toBe(true);
  });

  it('migrateNote: "Owner instructions to remember" bullets become rules, "Important" ones notes, the rest goes to the archive', () => {
    const note = [
      '# Running note',
      '',
      '## Now (25.10)',
      '- active: A',
      '',
      '## Owner instructions to remember',
      '- push only on «push»',
      '  continued line',
      '- 2026-10-20: no em dashes',
      '',
      '## Important',
      '- scratchpad C:/x',
      '',
      '## Log',
      '- 2026-10-24: merged A',
    ].join('\n');
    const m = HJ.migrateNote(note, NOW);
    expect(m.rules).toEqual([
      { date: '2026-10-30', text: 'push only on «push» continued line' },
      { date: '2026-10-20', text: '2026-10-20: no em dashes' },
    ]);
    expect(m.notes).toEqual([{ date: '2026-10-30', text: 'scratchpad C:/x' }]);
    expect(m.rest).toContain('## Now (25.10)');
    expect(m.rest).toContain('- 2026-10-24: merged A');
    expect(m.rest).not.toContain('push only');
    expect(HJ.migrateNote('## Owner instructions to remember\n- x\n', NOW).rest).toBe('');
  });

  it('lastRound is built from queue.json only: active tasks, and the newest merge by its done time', () => {
    const q = {
      tasks: [
        { id: 'A', status: 'running', title: 'Alpha' },
        { id: 'B', status: 'done', done: '2026-10-30T08:00:00.000Z' },
        { id: 'C', status: 'done', done: '2026-10-30T09:00:00.000Z' },
        { id: 'X', status: 'done', done: '2026-10-30T09:30:00.000Z', external: true },
        { id: 'D', status: 'review' },
        { id: 'E', status: 'waiting' },
      ],
      now: 'a hand-written Now is never read',
    };
    expect(HJ.lastRound(q)).toEqual({
      active: [{ id: 'A', status: 'running', title: 'Alpha' }, { id: 'D', status: 'review', title: '' }],
      merge: { id: 'C', at: Date.parse('2026-10-30T09:00:00.000Z') },
    });
    expect(HJ.lastRound(null)).toEqual({ active: [], merge: null });
    expect(HJ.newestOwnerRow({ entries: [{ at: '2026-10-29T10:00:00Z' }, { at: '2026-10-30T07:00:00Z' }, { at: 'x' }] })).toBe(
      Date.parse('2026-10-30T07:00:00Z'),
    );
    expect(HJ.newestOwnerRow(null)).toBeNull();
  });

  describe('the file (temp folder, no process)', () => {
    let folder = '';
    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), 'handover-json-'));
    });
    afterEach(() => rmSync(folder, { recursive: true, force: true }));
    const run = (...args: string[]) => {
      const out: string[] = [];
      const errors: string[] = [];
      const handled = HJ.handoverJsonCommand(args, {
        folder,
        cli: 'ravenseat',
        now: NOW,
        withLock: (fn: () => void) => fn(),
        die: (m: string) => {
          errors.push(m);
          throw new Error(m);
        },
        log: (s: string) => out.push(s),
        warn: (s: string) => errors.push(s),
      });
      return { handled, out: out.join('\n'), errors };
    };

    it('the atomic write leaves only handover.json (no tmp file); read gives the data and the mtime', () => {
      expect(HJ.readHandover(folder, NOW)).toBeNull();
      HJ.writeHandover(folder, { version: 1, rules: [{ date: '2026-10-30', text: 'r' }], notes: [] });
      expect(readdirSync(folder)).toEqual(['handover.json']);
      const r = HJ.readHandover(folder, NOW);
      expect(r?.data.rules[0].text).toBe('r');
      expect(typeof r?.updatedMs).toBe('number');
      writeFileSync(join(folder, 'handover.json'), '{broken');
      expect(HJ.readHandover(folder, NOW)?.data).toEqual({ version: 1, rules: [], notes: [] });
    });

    it('rule, note --until, show and drop through the command; an expired note is removed at the next write', () => {
      expect(run('rule', 'push', 'only', 'on', '«push»').out).toMatch(/handover rule added \(1 rules, 0 notes\)/);
      expect(run('note', 'old item', '--until', '2026-10-29').errors).toEqual([]);
      // A note dated before NOW's day: written as given, then gone on the next read and write.
      const file = JSON.parse(readFileSync(join(folder, 'handover.json'), 'utf8')) as HData;
      expect(file.notes).toHaveLength(1);
      run('note', 'fresh');
      const after = JSON.parse(readFileSync(join(folder, 'handover.json'), 'utf8')) as HData;
      expect(after.notes.map((n) => n.text)).toEqual(['fresh']);
      expect(run('show').out).toMatch(/1 rules, 1 notes\n1\. \[rule 2026-10-30\] push only on «push»\n2\. \[note 2026-10-30\] fresh/);
      expect(run('drop', '2').out).toMatch(/removed "fresh"/);
      expect(() => run('drop', '7')).toThrow(/No item 7/);
      // HANDOVER-LOG-RETIRE-1: the old free-text sub-commands are handled with one retired line, nothing written.
      for (const sub of ['archive', 'now', 'write']) {
        const legacy = run(sub, '--from', 'x.md');
        expect(legacy.handled, sub).toBe(true);
        expect(legacy.errors, sub).toEqual([]);
        expect(legacy.out, sub).toBe(HJ.RETIRED_LINE);
      }
      expect(HJ.RETIRED_LINE).toMatch(/retired.*handover\.json/);
      expect(HJ.RETIRED_LINE).not.toContain('\n');
    });

    it('migrate: rules and notes into handover.json; the old note is only read, never changed or archived', () => {
      // Fix round 2 (M4): a rule longer than 200 characters is cut in handover.json; the whole text stays in the old note.
      const long = `keep this whole ${'L'.repeat(290)} END`;
      const old = `# Note\n\n## Owner instructions to remember\n- push only on «push»\n- ${long}\n\n## Important\n- scratchpad C:/x\n\n## Log\n- 2020-01-05: old\n`;
      writeFileSync(join(folder, 'handover-ongoing.md'), old);
      expect(run('migrate').out).toMatch(/2 rules and 1 notes read; handover.json has 2 rules, 1 notes/);
      const data = JSON.parse(readFileSync(join(folder, 'handover.json'), 'utf8')) as HData;
      expect(data.rules[0].text).toBe('push only on «push»');
      expect(data.rules[1].text).toHaveLength(HJ.ITEM_MAX);
      expect(readFileSync(join(folder, 'handover-ongoing.md'), 'utf8')).toBe(old);
      expect(existsSync(join(folder, 'handover-archive'))).toBe(false);
      // A second run adds nothing (the items are merged by text).
      run('migrate');
      expect((JSON.parse(readFileSync(join(folder, 'handover.json'), 'utf8')) as HData).rules).toHaveLength(2);
    });

    it('migrate on a retired stub adds nothing; over the soft cap it says what to drop; no old note is no error', () => {
      expect(run('migrate').out).toMatch(/No old handover note to migrate/);
      expect(existsSync(join(folder, 'handover.json'))).toBe(false);
      const bullets = Array.from({ length: HJ.RULES_CAP + 1 }, (_, i) => `- rule ${i}`).join('\n');
      writeFileSync(join(folder, 'handover-ongoing.md'), `# Note\n\n## Owner instructions to remember\n${bullets}\n`);
      expect(run('migrate').out).toMatch(/Over the soft cap: 13 rules \(soft cap 12\)\. Drop the old ones \(ravenseat handover show, then drop <n>\)/);
      writeFileSync(join(folder, 'handover-ongoing.md'), '# Handover note (retired 2026-10-30: see handover.json and handover-archive/2026-10.md)\n');
      expect(run('migrate').out).toMatch(/already retired/);
      expect((JSON.parse(readFileSync(join(folder, 'handover.json'), 'utf8')) as HData).rules).toHaveLength(HJ.RULES_CAP + 1);
    });

    it('drop with no number or a word, and --until with no value, are refused and change nothing', () => {
      run('rule', 'keep');
      expect(() => run('drop')).toThrow(/No item undefined: there are 1/);
      expect(() => run('drop', 'two')).toThrow(/No item two/);
      expect(() => run('note', 'x', '--until')).toThrow(/--until needs a date/);
      expect((JSON.parse(readFileSync(join(folder, 'handover.json'), 'utf8')) as HData).rules).toHaveLength(1);
    });
  });
});

// RULED-OUT (owner 04.12: on by default, short and factual): a track's handover.md can carry "Ruled out: tried X, failed
// because Y" lines, and the next round's prompt shows them under their own heading, so the next agent does not try the
// same failed path again. At most 5; more are cut with a count. A handover without them adds nothing.
describe('queueHandover: Ruled out lines for the next round', () => {
  const RO = HO as unknown as {
    ruledOut: (t: string) => { lines: string[]; cut: number };
    ruledOutBlock: (t: string) => string[];
    ruledOutFromFile: (file: string | null) => string[];
  };
  const HANDOVER = [
    '# Handover',
    'Done: the parser.',
    '- Ruled out: tried a regex on the whole line, failed because quotes span pieces',
    'Ruled out: tried QUEUE_X=1 in the test env, failed because vitest.config.mjs removes QUEUE_ names',
    'Remaining: the CLI part.',
    'Next command: npx vitest run a.test.ts',
  ].join('\n');

  it('two Ruled out lines both show in the next round text, under their own heading', () => {
    const block = RO.ruledOutBlock(HANDOVER).join('\n');
    expect(block).toMatch(/^\*\*Ruled out/);
    expect(block).toContain('tried a regex on the whole line, failed because quotes span pieces');
    expect(block).toContain('tried QUEUE_X=1 in the test env, failed because vitest.config.mjs removes QUEUE_ names');
    expect(block).not.toContain('Remaining');
    expect(RO.ruledOut(HANDOVER)).toMatchObject({ cut: 0 });
    expect(RO.ruledOut(HANDOVER).lines).toHaveLength(2);
  });

  it('more than 5 are cut, with a count', () => {
    const text = Array.from({ length: 8 }, (_, i) => `Ruled out: tried path ${i + 1}, failed because ${i + 1}`).join('\n');
    const r = RO.ruledOut(text);
    expect(r.lines).toHaveLength(5);
    expect(r.cut).toBe(3);
    const block = RO.ruledOutBlock(text).join('\n');
    expect(block).toContain('tried path 5');
    expect(block).not.toContain('tried path 6');
    expect(block).toMatch(/3 more cut/);
  });

  it('a handover without them adds nothing; a missing or unreadable file neither', () => {
    expect(RO.ruledOutBlock('# Handover\nDone: x.\nRemaining: y.')).toEqual([]);
    expect(RO.ruledOutBlock('Ruled out:')).toEqual([]); // empty line: nothing to carry
    expect(RO.ruledOutFromFile(null)).toEqual([]);
    expect(RO.ruledOutFromFile(join(tmpdir(), 'no-such-handover-ruled-out.md'))).toEqual([]);
  });

  it('reads the file, and a very long line is cut to one short line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ho-ruled-'));
    try {
      const file = join(dir, 'handover.md');
      writeFileSync(file, `Ruled out: tried ${'x'.repeat(600)}\r\nRuled out: tried y, failed because z\r\n`);
      const block = RO.ruledOutFromFile(file);
      expect(block.join('\n')).toContain('tried y, failed because z');
      for (const l of block) expect(l.length).toBeLessThanOrEqual(320);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('rateLimits: the calibration point from the status line', () => {
  const T = Date.UTC(2026, 9, 30, 9, 0);
  const input = { rate_limits: { five_hour: { used_percentage: 23 }, seven_day: { used_percentage: 41, resets_at: T / 1000 + 86_400 } } };

  it('reads the windows, and writes when the percentages change or every 15 min', () => {
    const r = RL.fromStatusInput(input, T) as { seven_day: { used_percentage: number } };
    expect(r.seven_day.used_percentage).toBe(41);
    expect(RL.fromStatusInput({}, T)).toBeNull();
    expect(RL.shouldWrite(null, r, T)).toBe(true);
    expect(RL.shouldWrite(r, r, T + 60_000)).toBe(false);
    expect(RL.shouldWrite(r, r, T + 15 * 60_000)).toBe(true);
    expect(RL.shouldWrite(r, RL.fromStatusInput({ rate_limits: { seven_day: { used_percentage: 42 } } }, T), T + 1)).toBe(true);
  });

  it('gives the 7-day percentage, and refuses an old reading or one from a reset week', () => {
    const r = RL.fromStatusInput(input, T);
    expect(RL.observedPercent(r, { now: T + 10 * 60_000 }).percent).toBe(41);
    expect(RL.observedPercent(r, { now: T + 2 * 3_600_000 }).error).toMatch(/min old/);
    expect(RL.observedPercent(null, { now: T }).error).toMatch(/no 7-day percentage/);
    const reset = RL.fromStatusInput({ rate_limits: { seven_day: { used_percentage: 5, resets_at: T / 1000 - 1 } } }, T);
    expect(RL.observedPercent(reset, { now: T + 1 }).error).toMatch(/already reset/);
  });
});

describe('queue.mjs handover, hook-after-compact and statusline.mjs (against a temporary data folder)', () => {
  let folder: string;
  const script = (name: string) => join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', name);
  const env = () => ({ ...process.env, QUEUE_FOLDER: folder, QUEUE_GIT: folder });
  const ravenseat = (...args: string[]) =>
    execFileSync(process.execPath, [script('queue.mjs'), 'handover', ...args], { encoding: 'utf8', env: env() });
  const note = () => join(folder, 'handover-ongoing.md');

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-handover-'));
    // Dates far back, so the test does not depend on when it runs.
    writeFileSync(note(), '# Note\n\n## Now\n- active: A\n\n## Log\n- 2020-01-05: old\n- 2020-01-06: also old\n');
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  // HANDOVER-LOG-RETIRE-1: the free-text note is retired. archive, now and write (with or without --append) print one
  // line that says so and exit 0; the old note on disk is left as it was, and no archive or journal is written.
  it('archive, now and write print one retired line, exit 0, and leave the old note alone', () => {
    const before = readFileSync(note(), 'utf8');
    const src = join(folder, 'new-note.md');
    writeFileSync(src, '# Note\n\n## Now\n- active: B\n');
    for (const args of [['archive'], ['archive', '--dry'], ['now'], ['write', '--from', src], ['write', '--from', src, '--append'], ['write']]) {
      const out = ravenseat(...args);
      expect(out.trim().split('\n'), args.join(' ')).toHaveLength(1);
      expect(out, args.join(' ')).toMatch(/retired.*handover\.json/);
    }
    expect(readFileSync(note(), 'utf8')).toBe(before);
    expect(existsSync(join(folder, 'handover-archive'))).toBe(false);
    expect(existsSync(join(folder, 'handover.json'))).toBe(false);
    expect(existsSync(join(folder, '.journal')) ? readdirSync(join(folder, '.journal')).filter((n) => n.endsWith('.json')) : []).toEqual([]);
  });

  it('hook-after-compact never reads the old note: no "Now" part, no log, no pointer to it', () => {
    writeFileSync(join(folder, 'orchestrator.json'), JSON.stringify({ session_id: 's1' }));
    const out = execFileSync(process.execPath, [script('hook-after-compact.mjs')], {
      encoding: 'utf8',
      input: JSON.stringify({ session_id: 's1', source: 'compact' }),
      env: env(),
    });
    const ctx = JSON.parse(out).hookSpecificOutput.additionalContext as string;
    expect(ctx).not.toContain('"Now" part');
    expect(ctx).not.toContain('active: A');
    expect(ctx).not.toContain('2020-01-05');
    expect(ctx).not.toContain('handover-ongoing');
    expect(ctx).not.toMatch(/handover (archive|now|write)/);
    expect(ctx).toContain('handover.json');
  });

  // Fix round 1 (reviewer-gap L): `handover` with no sub-command or an unknown one exits non-zero with one usage line.
  it('handover with no sub-command or an unknown one exits non-zero with the usage line', () => {
    for (const args of [[], ['bogus']]) {
      const r = spawnSync(process.execPath, [script('queue.mjs'), 'handover', ...args], { encoding: 'utf8', env: env() });
      expect(r.status, args.join(' ')).not.toBe(0);
      expect(`${r.stdout}${r.stderr}`, args.join(' ')).toMatch(/Use: .*handover <rule "<text>"\|note "<text>" \[--until <date>\]\|drop <n>\|show\|migrate>/);
      expect(existsSync(join(folder, 'handover.json'))).toBe(false);
    }
  });

  // HN-2: "unknown" is named at the takeover, once, for the attempts nothing can judge.
  it('takeover names a running Codex attempt with no launch record as unknown, and no other', () => {
    const running = (id: string, client: string, extra: object = {}) => ({
      id, title: id, mission: 'look at it', class: 'U', domain: 'x', status: 'running', client, started: '2026-01-01T10:00:00.000Z', depends_on: [], owned_files: [], owner_db: [], shared_patch: [],
      attempts: [{ id: 'a1', client, role: 'track', round: 0, state: 'running', reserved: '2026-01-01T10:00:00.000Z', started: '2026-01-01T10:00:00.000Z', session_id: `s-${id}`, ...extra }],
    });
    const launched = { at: new Date().toISOString(), pid: process.pid, mode: 'local' };
    const tasks = [running('CX-1', 'codex'), running('CX-2', 'codex', { launched }), running('CL-1', 'claude')];
    // The seed drops attempts (add never stores one), so they are put back as a start would have.
    const after = (q: { tasks: object[] }) => q.tasks.forEach((t, i) => Object.assign(t, { attempts: tasks[i].attempts }));
    seedQueue(folder, { tasks, after } as never);
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [script('queue-takeover.mjs'), ...args], { cwd: folder, encoding: 'utf8', env: env() });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    const lines = (JSON.parse(run('--json')) as { unknown: string[] }).unknown;
    expect(lines).toEqual([expect.stringMatching(/^UNKNOWN CX-1: codex keeps no transcript to read, so whether attempt a1's agent still runs is not known/)]);
    expect(run().split('\n').filter((l) => l.includes('UNKNOWN '))).toEqual([`  ${lines[0]}`]);
  });

  // Fix round 1 (reviewer-tests M2): queue-takeover.mjs skips the retired note even when it is the newest handover-*.md.
  it('takeover shows the older handover-<time>.md, never the newer retired handover-ongoing.md', () => {
    const takeover = () => {
      const r = spawnSync(process.execPath, [script('queue-takeover.mjs'), '--json'], { cwd: folder, encoding: 'utf8', env: env() });
      expect(r.status, r.stderr).toBe(0);
      return { out: r.stdout, picture: JSON.parse(r.stdout) as { handoverNote: { path: string } | null } };
    };
    seedQueue(folder);
    writeFileSync(note(), '# Running handover note\n- RETIRED-NOTE-TEXT\n');
    expect(takeover().picture.handoverNote).toBeNull();
    const older = join(folder, 'handover-2026-01-01T10-00.md');
    writeFileSync(older, '# Handover 2026-01-01\n- OLDER-HANDOVER-TEXT\n');
    const t = Date.now() / 1000;
    utimesSync(older, t - 3600, t - 3600);
    utimesSync(note(), t, t);
    const { out, picture } = takeover();
    expect(picture.handoverNote?.path).toBe(older);
    expect(out).not.toContain('handover-ongoing.md');
    expect(out).not.toContain('RETIRED-NOTE-TEXT');
  });

  it('statusline.mjs (smoke test with a sample payload): one line, "-" for missing fields, quiet failure', () => {
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [{ status: 'running' }, { status: 'running' }, { status: 'review' }, { status: 'done' }],
      }),
    );
    const line = (input: string) =>
      execFileSync(process.execPath, [script('statusline.mjs')], {
        encoding: 'utf8',
        input,
        env: { ...env(), QUEUE_STATUSLINE_CACHE: join(folder, 'cache.json') },
      });
    const full = JSON.stringify({
      cost: { total_cost_usd: 3.2149 },
      context_window: { total_input_tokens: 142310, context_window_size: 200000, used_percentage: 71.2 },
      rate_limits: { five_hour: { used_percentage: 23.4, resets_at: 1 }, seven_day: { used_percentage: 41 } },
    });
    expect(line(full)).toBe('ctx 142k 71% | $3.21 | 5h 23% 7d 41% | tracks 2 (+1 review)\n');
    // The second time from the cache (same mtime and size), the same answer.
    expect(existsSync(join(folder, 'cache.json'))).toBe(true);
    expect(line(full)).toBe('ctx 142k 71% | $3.21 | 5h 23% 7d 41% | tracks 2 (+1 review)\n');
    // The quota reading was saved for `ravenseat capacity --calibrate auto`.
    expect(JSON.parse(readFileSync(join(folder, 'rate-limits.json'), 'utf8')).seven_day.used_percentage).toBe(41);
    expect(line('{}')).toBe('ctx - | $- | 5h - 7d - | tracks 2 (+1 review)\n');
    expect(
      line(JSON.stringify({ context_window: { total_input_tokens: 50000, context_window_size: 1000000 } })),
    ).toMatch(/^ctx 50k 5% /);
    expect(line('not json')).toBe('statusline: -\n');
  });
});
