// =============================================================
// findingLine.test.ts: the FINDING line and the GATE tail (lib/findingLine.js). The rules are the ones in the shared
// finding format: every finding a reviewer writes becomes an item, a malformed one too, and the text is data.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const F = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js');

const one = (line: string) => F.parseFindingLines(line).items[0];

describe('parseFindingLines: a valid line', () => {
  it('reads every field, with file and line', () => {
    expect(one('FINDING M1 M mechanical unchecked-error @ src/api/save.ts:42 | the write result is ignored')).toEqual({
      code: 'M1',
      severity: 'M',
      mark: 'mechanical',
      class: 'unchecked-error',
      file: 'src/api/save.ts',
      line: 42,
      text: 'the write result is ignored',
    });
  });
  it('a path without a line, "-" as place and "-" as class', () => {
    expect(one('FINDING L1 L defer time-zone @ src/day.ts | local time')).toMatchObject({ file: 'src/day.ts', line: null });
    expect(one('FINDING L2 L before-merge - @ - | docs table')).toMatchObject({ class: 'other', file: null, line: null });
  });
  it('an unknown class becomes other; a project class is kept when the project has it', () => {
    expect(one('FINDING H1 H fix-round made-up @ a.js:1 | x').class).toBe('other');
    const classes = [{ id: 'audit-trail', title: 't' }, { id: 'other', title: 'o' }];
    expect(F.parseFindingLines('FINDING H1 H fix-round audit-trail @ a.js:1 | x', { classes }).items[0].class).toBe('audit-trail');
  });
  it('tolerates a list item and backticks, keeps backticks inside the sentence', () => {
    const r = F.parseFindingLines(['- FINDING H1 H fix-round injection @ a.js:3 | uses `eval`', '* `FINDING M1 M mechanical - @ - | y`'].join('\n'));
    expect(r.items.map((x: { code: string; text: string }) => [x.code, x.text])).toEqual([
      ['H1', 'uses `eval`'],
      ['M1', 'y'],
    ]);
  });
  // B8-1: bold, numbered and quoted lines were 0 lines, so the counts alone stopped auto-defer.
  it.each([
    ['**FINDING M1 M mechanical - @ src/a.js:3 | bold line**', 'M1'],
    ['**FINDING** M1 M mechanical - @ src/a.js:3 | bold word', 'M1'],
    ['1. FINDING L1 L defer - @ src/a.js:3 | numbered', 'L1'],
    ['2) FINDING L1 L defer - @ src/a.js:3 | numbered', 'L1'],
    ['> FINDING H1 H fix-round - @ src/a.js:3 | quoted', 'H1'],
    ['> 1. **`FINDING H1 H fix-round - @ src/a.js:3 | all of it`**', 'H1'],
    ['+ FINDING L1 L defer - @ src/a.js:3 | plus list mark', 'L1'],
  ])('markdown around the line: %s', (line, code) => {
    const r = F.parseFindingLines(line);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ code, file: 'src/a.js', line: 3 });
    expect(r.items[0].invalid).toBeUndefined();
    expect(r.items[0].text).not.toContain('*');
  });
  it('markdown around a line with a bad body: still one item that fails with its reason', () => {
    expect(one('**FINDING M1 M mechanical - src/a.js:1 | no at**').invalid).toMatch(/@/);
    expect(one('1. FINDING H1 H defer - @ a.js:1 | wrong mark').invalid).toMatch(/mark/);
    expect(one('> FINDING M1 | too short').invalid).toMatch(/fields/);
    // Bold prose and the counts line stay no line.
    expect(F.parseFindingLines('**FINDINGS H=0 M=1 L=0**\n1. Finding: a thing\n> the FINDING below').lines).toBe(0);
  });
  // B8-1 r2 (L2): the forms that are NOT stripped, pinned as they parse today.
  it('unstripped forms: backticks outside bold, a colon after the bold word, an unclosed bold', () => {
    const outside = F.parseFindingLines('`**FINDING M1 M mechanical - @ src/a.js:3 | x**`');
    expect(outside.lines).toBe(0);
    const colon = F.parseFindingLines('**FINDING:** M1 M mechanical - @ src/a.js:3 | x');
    expect(colon.lines).toBe(0);
    const open = F.parseFindingLines('**FINDING M1 M mechanical - @ src/a.js:3 | x');
    expect(open.lines).toBe(0);
  });
  // FINDINGS-VALIDATE-1: the shapes that failed in real reports, a "-" too many next to the class or "-" with no "@".
  it.each([
    ['FINDING L1 L defer scope-drift - @ src/a.js:3 | dash after the class', { class: 'scope-drift', file: 'src/a.js', line: 3 }],
    ['FINDING L1 L defer scope-drift - @ - | dash after the class, no place', { class: 'scope-drift', file: null, line: null }],
    ['FINDING H1 H fix-round - other @ src/a.js:3 | dash before the class', { class: 'other', file: 'src/a.js', line: 3 }],
    ['FINDING L1 L defer scope-drift - | a dash as the place, no at', { class: 'scope-drift', file: null, line: null }],
    ['-   FINDING   L1  L   defer  scope-drift   @  src/a.js:3  |  extra spaces', { class: 'scope-drift', file: 'src/a.js', line: 3 }],
  ])('harmless variant: %s', (line, want) => {
    const x = one(line);
    expect(x.invalid).toBeUndefined();
    expect(x).toMatchObject(want);
  });
  it('a variant that leaves a real doubt stays malformed: a missing mark, an extra word, a place with no "@"', () => {
    expect(one('FINDING L1 L scope-drift @ src/a.js:3 | no mark').invalid).toMatch(/mark/);
    expect(one('FINDING L1 L defer other repeatable @ src/a.js:3 | extra word').invalid).toMatch(/@/);
    expect(one('FINDING M1 M mechanical - src/a.js:3 | no at').invalid).toMatch(/@/);
    expect(one('FINDING M1 M mechanical - src/a.js:3 @ - | place as class').invalid).toMatch(/@/);
  });
  it('line ends: CR LF and the Unicode line separator split lines like LF', () => {
    const a = 'FINDING L1 L defer - @ src/a.js:3 | first';
    const b = 'FINDING L2 L defer - @ src/b.js:4 | second';
    for (const sep of ['\r\n', String.fromCharCode(0x2028)]) {
      const r = F.parseFindingLines(`${a}${sep}${b}`);
      expect(r.items.map((x: { code: string; text: string }) => [x.code, x.text])).toEqual([
        ['L1', 'first'],
        ['L2', 'second'],
      ]);
    }
  });
  it('the filled example in the contract parses as a valid item', () => {
    // REVIEW-COST-1: a LOW costs a follow-up task, and a mechanical MEDIUM or a reviewer-tests finding (errorRoute.js testGap) asks the owner only with the tag.
    const lines = F.contractLines() as string[];
    expect(lines.filter((l) => /^A LOW is only for something a user or the next developer will really meet\..*no LOW is a good answer\.$/.test(l))).toHaveLength(1);
    expect(lines.find((l) => l.startsWith('Owner call: '))).toMatch(/ A missing test takes the class test-weakening, never security-design\. A MEDIUM marked mechanical, and any finding of reviewer-tests, asks the owner only with the tag\. A LOW never does\.$/);
    const ex = F.contractLines().find((l: string) => l.startsWith('Example: '));
    const x = one(ex.slice('Example: '.length));
    expect(x).toMatchObject({ code: 'M1', severity: 'M', mark: 'fix-round', class: 'contract-drift', file: 'src/a.js', line: 12 });
    expect(x.invalid).toBeUndefined();
  });
  it('REVIEW-BLOCKED-1: the contract tells a reviewer that could not read the change to say so, and the reader knows that line', () => {
    const lines = F.contractLines() as string[];
    expect(lines.filter((l) => l.includes('`REVIEW BLOCKED: <why>`') && l.includes('no FINDINGS line'))).toHaveLength(1);
    expect(F.blockedReason('REVIEW BLOCKED: no command could start')).toBe('no command could start');
    expect(F.blockedReason('\n> - **REVIEW BLOCKED**: no shell\nmore')).toBe('no shell');
    expect(F.blockedReason('`REVIEW BLOCKED: no shell`')).toBe('no shell');
    expect(F.blockedReason('```text\n## REVIEW BLOCKED: no `rg` for src/*.js\n```')).toBe('no `rg` for src/*.js');
    expect(F.blockedReason('REVIEW BLOCKED')).toBe('it gave no reason');
    expect(F.blockedReason('Review binding: commit x, review round 1\n\nREVIEW BLOCKED: no shell')).toBe('no shell');
    for (const line of ['Review binding (quoted): commit x, review round 1', '> **Review binding (quoted):** commit x', '1. Review binding: commit x', 'Review binding']) expect(F.blockedReason(`${line}\nREVIEW BLOCKED: no shell`), line).toBe('no shell');
    expect(F.blockedReason(`REVIEW BLOCKED: ${'x '.repeat(400)}`).length).toBeLessThanOrEqual(300);
    for (const no of ['', null, 'FINDINGS H=0 M=0 L=0\nREVIEW BLOCKED: x', 'Review blocked: x', 'REVIEW BLOCKEDX: x', 'The REVIEW BLOCKED line']) expect(F.blockedReason(no), String(no)).toBeNull();
  });
  it('prose "finding", a heading, FINDINGS and "FINDING none" are no line', () => {
    const r = F.parseFindingLines(['finding M1 M mechanical - @ - | x', 'Finding: a thing', 'FINDINGS H=0 M=1 L=0', 'FINDING none', 'The FINDING below'].join('\n'));
    expect(r.items).toEqual([]);
    expect(r.lines).toBe(0);
    expect(F.parseFindingLines(null).items).toEqual([]);
  });
  it('counts per severity from the lines', () => {
    const r = F.parseFindingLines(['FINDING H1 H fix-round - @ - | a', 'FINDING L1 L defer - @ - | b', 'FINDING L2 L defer - @ - | c'].join('\n'));
    expect(r.counts).toEqual({ H: 1, M: 0, L: 2 });
  });
});

describe('parseFindingLines: a malformed line is still an item, without a file, that can only be rejected', () => {
  const bad: [string, RegExp][] = [
    ['FINDING M1 H fix-round - @ src/a.js:1 | code letter differs from severity', /code/],
    ['FINDING X1 X fix-round - @ src/a.js:1 | no such severity', /severity/],
    ['FINDING H1 H defer - @ src/a.js:1 | HIGH must be fix-round', /mark/],
    ['FINDING L1 L mechanical - @ src/a.js:1 | mechanical is only for MEDIUM', /mark/],
    ['FINDING M1 M defer - @ src/a.js:1 | defer is only for LOW', /mark/],
    ['FINDING M1 M mechanical - src/a.js:1 | no @', /@/],
    ['FINDING M1 M mechanical - @ src/a.js:1 no bar', /\|/],
    ['FINDING M1 M mechanical - @ src/a.js:1 |', /sentence/],
    ['FINDING M1 | too short', /fields/],
  ];
  it.each(bad)('%s', (line, why) => {
    const x = one(line);
    expect(x.invalid).toMatch(why);
    expect(x.file).toBeNull();
    expect(x.class).toBe('other');
    expect(x.code).toMatch(/^X\d+$/);
    expect(x.text.length).toBeGreaterThan(0);
  });
  it('a path outside the repo or with shell characters gives no file, but the finding is kept as valid', () => {
    for (const p of ['../x.ts:1', '/etc/passwd', 'C:/x.ts', 'a;rm.ts:2']) {
      const x = one(`FINDING M1 M mechanical - @ ${p} | y`);
      expect(x.file).toBeNull();
      expect(x.invalid).toBeUndefined();
      expect(x.place_error).toBeTruthy();
    }
  });
  it('FR-120: a severity field that is not H, M or L is read from the code letter, and the item says so', () => {
    const wrong = one('FINDING M1 F fix-round injection @ src/a.ts:3 | raw query');
    expect(wrong).toMatchObject({ code: 'M1', severity: 'M', mark: 'fix-round', class: 'injection', file: 'src/a.ts', line: 3, text: 'raw query' });
    expect(wrong.invalid).toBeUndefined();
    expect(wrong.severity_note).toBe('the severity field "F" is not H, M or L; read M from the code M1');
    // No severity field at all: the mark moves up one.
    const missing = one('FINDING H2 fix-round - @ - | no field');
    expect(missing).toMatchObject({ code: 'H2', severity: 'H', mark: 'fix-round' });
    expect(missing.severity_note).toBe('no severity field; read H from the code H2');
    // The counts follow the code letter.
    expect(F.parseFindingLines('FINDING M1 F fix-round - @ - | a\nFINDING M2 F mechanical - @ - | b').counts).toEqual({ H: 0, M: 2, L: 0 });
    // A valid line has no note; a real severity that differs from the code stays a mismatch; the mark rules still hold.
    expect(one('FINDING M1 M mechanical - @ - | y').severity_note).toBeUndefined();
    expect(one('FINDING M1 H fix-round - @ - | y').invalid).toMatch(/code/);
    expect(one('FINDING L1 F fix-round - @ - | y').invalid).toMatch(/mark/);
  });
  it('FINDINGS-PARSE-1: a mark word in the severity column takes the severity from the code and the mark from the column', () => {
    const l1 = one('FINDING L1 defer config-env @ plugin/x.js:414 | text');
    expect(l1).toMatchObject({ code: 'L1', severity: 'L', mark: 'defer', file: 'plugin/x.js', line: 414, text: 'text' });
    expect(l1.invalid).toBeUndefined();
    const l2 = one('FINDING L2 before-merge concurrency-order @ a.js:22 | t');
    expect(l2).toMatchObject({ code: 'L2', severity: 'L', mark: 'before-merge', file: 'a.js', line: 22 });
    expect(l2.invalid).toBeUndefined();
    // A mark word of another severity is still the mark (never dropped as a wrong severity), so the mark rule names it.
    const wrongMark = one('FINDING L3 mechanical - @ - | y');
    expect(wrongMark.severity).toBe('L');
    expect(wrongMark.invalid).toMatch(/mark "mechanical" is not allowed on L/);
    // No severity anywhere (neither a column nor a code letter): still the not-parsed X row.
    const none = one('FINDING X1 defer other @ a.js:1 | t');
    expect(none.code).toMatch(/^X\d+$/);
    expect(none.severity).toBeNull();
    expect(none.invalid).toMatch(/severity/);
  });
  it('a code used twice in one report: the second is malformed', () => {
    const r = F.parseFindingLines('FINDING L1 L defer - @ - | a\nFINDING L1 L defer - @ - | b');
    expect(r.items[0].code).toBe('L1');
    expect(r.items[1].invalid).toMatch(/twice/);
  });
});

describe('parseFindingLines: the text is data', () => {
  it('the sentence is one line of at most 900 characters: 800 are stored whole', () => {
    const whole = 'word '.repeat(160).trim().padEnd(800, 'x');
    expect(one(`FINDING L1 L defer - @ - | ${whole}`).text).toBe(whole);
    const cut = one(`FINDING L1 L defer - @ - | ${'word '.repeat(250)}`).text;
    expect(cut.length).toBeLessThanOrEqual(900);
    expect(cut.length).toBeGreaterThan(800);
    expect(cut.endsWith('…')).toBe(true);
  });
  it('a key in the sentence is masked, never stored', () => {
    // Built from parts, so this file holds no key a scanner would flag.
    const key = ['gh', 'p_', 'A1b2C3d4'.repeat(5)].join('');
    const x = one(`FINDING H1 H fix-round secret-leak @ src/c.ts:9 | the token ${key} is committed`);
    expect(x.text).not.toContain(key);
    expect(x.text).toContain('[secret:github-token]');
    expect(x.text).toContain('is committed');
  });
  it('more than 20 lines: 20 items and one summary item for the rest', () => {
    const text = Array.from({ length: 23 }, (_, i) => `FINDING L${i + 1} L defer - @ - | n${i}`).join('\n');
    const r = F.parseFindingLines(text);
    expect(r.lines).toBe(23);
    expect(r.items).toHaveLength(21);
    expect(r.items[20].invalid).toBe('over the cap');
    expect(r.items[20].text).toMatch(/^3 finding/);
    expect(r.counts.L).toBe(23);
  });
});

describe('findingsOf: the counts line and the fallback', () => {
  it('counts over 0 and no FINDING lines give one summary item, so the counts never pass alone', () => {
    const r = F.findingsOf('FINDINGS H=0 M=2 L=3\nsome prose', { counts: { H: 0, M: 2, L: 3 } });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ file: null, invalid: 'no lines' });
    expect(r.items[0].text).toContain('M=2 L=3');
  });
  it('zero counts and no lines: nothing', () => {
    expect(F.findingsOf('FINDINGS H=0 M=0 L=0', { counts: { H: 0, M: 0, L: 0 } }).items).toEqual([]);
  });
  it('counts that differ from cleanly parsed lines only in L: the lines count, a count notice and no note', () => {
    const r = F.findingsOf('FINDING L1 L defer - @ - | a', { counts: { H: 0, M: 0, L: 3 } });
    expect(r.counts).toEqual({ H: 0, M: 0, L: 1 });
    expect(r.note).toBeNull();
    expect(r.countNote).toMatch(/differ/);
    expect(r.deferrable).toEqual(['L1']);
  });
  it('B8-1 r2: counts that claim more H or M than the clean lines show keep the note (a dropped line)', () => {
    for (const counts of [{ H: 0, M: 1, L: 0 }, { H: 1, M: 0, L: 1 }, { H: 1, M: 1, L: 0 }]) {
      const r = F.findingsOf('FINDING L1 L defer - @ - | a', { counts });
      expect(r.counts).toEqual({ H: 0, M: 0, L: 1 });
      expect(r.note).toMatch(/differ/);
      expect(r.countNote).toBeNull();
    }
    // Lines that show more H or M than the counts claim: a notice only.
    const more = F.findingsOf('FINDING M1 M mechanical - @ - | a', { counts: { H: 0, M: 0, L: 0 } });
    expect(more.note).toBeNull();
    expect(more.countNote).toMatch(/differ/);
  });
  it('B8-1: H=0 M=0 L=0 over two parsed L defer lines is a count notice, never a note', () => {
    const r = F.findingsOf('FINDINGS H=0 M=0 L=0\nFINDING L1 L defer - @ - | a\nFINDING L2 L defer - @ - | b', { counts: { H: 0, M: 0, L: 0 } });
    expect(r.note).toBeNull();
    expect(r.countNote).toMatch(/H=0 M=0 L=0.*H=0 M=0 L=2/);
    expect(r.deferrable).toEqual(['L1', 'L2']);
  });
  it('counts that differ while a line does not parse: still the note that stops auto-defer', () => {
    const r = F.findingsOf('FINDING L1 L defer - @ - | a\nFINDING L2 L defer', { counts: { H: 0, M: 0, L: 0 } });
    expect(r.note).toMatch(/differ/);
    expect(r.countNote).toBeNull();
  });
  it('counts that differ with lines over the cap: the summary item is not parsed, so the note stays', () => {
    const text = Array.from({ length: 21 }, (_, i) => `FINDING L${i + 1} L defer - @ - | n${i}`).join('\n');
    const r = F.findingsOf(text, { counts: { H: 0, M: 0, L: 0 } });
    expect(r.items.at(-1).invalid).toBe('over the cap');
    expect(r.note).toMatch(/differ/);
    expect(r.countNote).toBeNull();
  });
  it('counts that match: neither note', () => {
    const r = F.findingsOf('FINDING L1 L defer - @ - | a', { counts: { H: 0, M: 0, L: 1 } });
    expect(r.note).toBeNull();
    expect(r.countNote).toBeNull();
  });
});

// JAM-FALSE-1 (FR-125): 'FINDINGS H=0 M=0 L3' read L as 0, so auto-defer skipped the LOW findings.
describe('countsOfLine: the counts on a FINDINGS line', () => {
  it('reads L3 the same as L=3', () => {
    expect(F.countsOfLine('H=0 M=0 L3')).toEqual({ H: 0, M: 0, L: 3 });
    expect(F.countsOfLine('H=0 M=0 L=3')).toEqual({ H: 0, M: 0, L: 3 });
    expect(F.countsOfLine('h1 m2 l3')).toEqual({ H: 1, M: 2, L: 3 });
  });
  it('a deferrable list, a word with more after the number and a missing count are no count', () => {
    expect(F.countsOfLine('H=0 M=1 deferrable=L2,L3')).toEqual({ H: 0, M: 1, L: null });
    expect(F.countsOfLine('L3x L3,L4 HL3')).toEqual({ H: null, M: null, L: null });
    expect(F.countsOfLine(null)).toEqual({ H: null, M: null, L: null });
  });
  it('FINDINGS-VALIDATE-1: spaces around "=" and commas between the counts read the same', () => {
    expect(F.countsOfLine('H = 0  M= 1   L =2')).toEqual({ H: 0, M: 1, L: 2 });
    expect(F.countsOfLine('H=0, M=1, L=2')).toEqual({ H: 0, M: 1, L: 2 });
    expect(F.countsOfLine('H=0,M=1;L=2')).toEqual({ H: 0, M: 1, L: 2 });
    // Not a number, or no number: still no count.
    expect(F.countsOfLine('H=<n> M= L=2x')).toEqual({ H: null, M: null, L: null });
  });
  it('"=" wins over the short form on one line', () => {
    expect(F.countsOfLine('L2 L=5')).toMatchObject({ L: 5 });
  });
  it('the counts line parseFindings reads takes the short form (lib/logic/results.js countsLine)', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const R = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
    expect(R.parseFindings('FINDINGS H=0 M=0 L3')).toMatchObject({ H: 0, M: 0, L: 3 });
  });
});

describe('parseGateLine: the old and the new GATE line', () => {
  it('the old free-text line: the text is the title, the class other', () => {
    expect(F.parseGateLine('GATE a fetch result unchecked @ src/api.js:42')).toEqual({
      title: 'a fetch result unchecked',
      where: 'src/api.js:42',
      class: 'other',
      text: null,
      form: 'old',
    });
    expect(F.parseGateLine('- `GATE: unescaped value`')).toMatchObject({ title: 'unescaped value', where: null });
  });
  it('the new line: a class id, the place and the sentence', () => {
    expect(F.parseGateLine('GATE unchecked-error @ src/api.js:42 | the fetch result is used without its error')).toEqual({
      title: 'unchecked error or result',
      where: 'src/api.js:42',
      class: 'unchecked-error',
      text: 'the fetch result is used without its error',
      form: 'new',
    });
  });
  it('free text with the new tail: the text is the title, the class other', () => {
    expect(F.parseGateLine('GATE a missing retry @ src/a.js | the call gives up at once')).toMatchObject({
      title: 'a missing retry',
      class: 'other',
      text: 'the call gives up at once',
      where: 'src/a.js',
    });
  });
  it('none, a heading and lower case are no line', () => {
    expect(F.parseGateLine('GATE none')).toBeNull();
    expect(F.parseGateLine('Gate: a heading')).toBeNull();
    expect(F.parseGateLine(null)).toBeNull();
  });
  it('a green line or none first: the real line below is found; only green lines give null', () => {
    const green = 'GATE: precheck GREEN (eslint 6 s)';
    const real = 'GATE unchecked-error @ src/api.js:42 | the fetch result is used without its error';
    expect(F.parseGateLine(`${green}\nText between\n- \`GATE targeted tests PASSED\`\n${real}\n`)).toEqual(F.parseGateLine(real));
    expect(F.parseGateLine(`GATE none\n${real}`)).toMatchObject({ class: 'unchecked-error' });
    // The first real one counts, also with another below it.
    expect(F.parseGateLine(`${green}\n${real}\nGATE a missing retry @ src/a.js`)).toMatchObject({ class: 'unchecked-error' });
    expect(F.parseGateLine(`${green}\nGATE TIMEOUT after 30 min\n${green}`)).toBeNull();
  });
  it('the sentence is masked', () => {
    const key = ['gh', 'p_', 'Z9y8X7w6'.repeat(5)].join('');
    expect(F.parseGateLine(`GATE secret-leak @ a.js:1 | key ${key} in a test`).text).not.toContain(key);
  });
});

describe('catchable_by on a FINDING line (GF-3)', () => {
  it('reads a trailing "| catchable_by: <value>" and keeps it off the sentence', () => {
    const x = one('FINDING M1 M mechanical unchecked-error @ src/a.ts:4 | the result is ignored | catchable_by: test');
    expect(x).toMatchObject({ code: 'M1', text: 'the result is ignored', catchable_by: 'test' });
  });
  it('normalizes the old XR-1 words and upper case', () => {
    expect(one('FINDING H1 H fix-round injection @ a.js:3 | x | catchable_by: LINT').catchable_by).toBe('gate');
    expect(one('FINDING H1 H fix-round injection @ a.js:3 | x | catchable_by: none').catchable_by).toBe('no');
  });
  it('a line without it has no field, and an unknown value is left out, never a stop', () => {
    expect(one('FINDING M1 M mechanical unchecked-error @ src/a.ts:4 | y')).not.toHaveProperty('catchable_by');
    const x = one('FINDING M1 M mechanical unchecked-error @ src/a.ts:4 | y | catchable_by: luck');
    expect(x).not.toHaveProperty('catchable_by');
    expect(x.invalid).toBeUndefined();
    expect(x.text).toBe('y');
  });
  it('catchableWarning names the H and M items without it, L and invalid ones never', () => {
    const r = F.parseFindingLines(
      [
        'FINDING H1 H fix-round injection @ a.js:3 | x | catchable_by: gate',
        'FINDING M1 M mechanical unchecked-error @ src/a.ts:4 | y',
        'FINDING L1 L defer time-zone @ src/day.ts | z',
        'FINDING broken',
      ].join('\n'),
    );
    expect(F.catchableWarning(r.items)).toMatch(/1 H\/M finding\(s\) without catchable_by: M1/);
    expect(F.catchableWarning(r.items.slice(0, 1))).toBeNull();
  });
  it('the prompt line names every value and is the same each call', () => {
    expect(F.CATCHABLE_LINE).toContain('catchable_by: gate|probe|test|instruction|no');
    expect(F.catchableOn({ review: { catchableBy: true } })).toBe(true);
    expect(F.catchableOn({})).toBe(false);
  });
});
