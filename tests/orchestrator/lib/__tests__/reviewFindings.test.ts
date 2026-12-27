// =============================================================
// reviewFindings.test.ts: the review report's FINDINGS line with the FINDING lines under it (lib/logic/results.js):
// old reports read as before, new ones derive deferrable from the marks, the sum keys codes
// per reviewer, and the reviewer prompt asks for the new contract.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');

const NEW = [
  'FINDINGS H=0 M=1 L=2',
  'FINDING M1 M mechanical unchecked-error @ src/api/save.ts:42 | the write result is ignored',
  'FINDING L1 L defer time-zone @ src/report/day.ts:17 | the day boundary uses local time',
  'FINDING L2 L before-merge - @ - | the new setting is missing from the docs table',
].join('\n');

describe('parseFindings with FINDING lines', () => {
  it('an old report reads exactly as before', () => {
    const a = RES.parseFindings('FINDINGS H=0 M=1 L=3 deferrable=L2,L3');
    expect(a).toEqual({ line: 'FINDINGS H=0 M=1 L=3 deferrable=L2,L3', H: 0, M: 1, L: 3, deferrable: ['L2', 'L3'] });
  });
  it('a new report derives deferrable from the defer marks', () => {
    expect(RES.parseFindings(NEW)).toMatchObject({ H: 0, M: 1, L: 2, deferrable: ['L1'] });
  });
  it('the marks win over a deferrable= that is also there', () => {
    expect(RES.parseFindings(NEW.replace('L=2', 'L=2 deferrable=L1,L2')).deferrable).toEqual(['L1']);
  });
  it('a LOW count that differs from cleanly parsed lines: the lines count, no note, only a countNote (B8-1: a notice only)', () => {
    const f = RES.parseFindings(NEW.replace('L=2', 'L=5'));
    expect(f.L).toBe(2);
    expect(f.note).toBeUndefined();
    expect(f.countNote).toMatch(/differ/);
  });
  it('an M count above the clean lines (a dropped MEDIUM) gives a note that stops auto-defer (B8-1 fix round 2)', () => {
    const f = RES.parseFindings(NEW.replace('M=1', 'M=4'));
    expect(f.M).toBe(1);
    expect(f.note).toMatch(/differ/);
  });
  it('counts that differ while a line does not parse: the note says so', () => {
    const f = RES.parseFindings(`${NEW.replace('M=1', 'M=4')}\nFINDING L3 L defer`);
    expect(f.note).toMatch(/differ/);
  });
});

describe('batchFindings keys codes per reviewer', () => {
  it('two reviewers with L1 give two deferrable findings', () => {
    const line = 'FINDINGS H=0 M=0 L=1\nFINDING L1 L defer - @ - | x';
    const a = RES.parseFindings(line, { reviewer: 'reviewer' });
    const b = RES.parseFindings(line, { reviewer: 'reviewer-security' });
    expect(RES.batchFindings([a, b])).toEqual({ H: 0, M: 0, L: 2, deferrable: ['reviewer:L1', 'reviewer-security:L1'], reports: 2 });
  });
  it('the same reviewer twice is still one', () => {
    const a = RES.parseFindings('FINDINGS H=0 M=0 L=1 deferrable=L1', { reviewer: 'reviewer' });
    expect(RES.batchFindings([a, a]).deferrable).toEqual(['reviewer:L1']);
  });
});

describe('reportFindings: the findings of one report', () => {
  it('gives the items with the reviewer and the round', () => {
    const r = RES.reportFindings(NEW, { reviewer: 'reviewer-security', round: 2 });
    expect(r.items.map((x: { code: string }) => x.code)).toEqual(['M1', 'L1', 'L2']);
    expect(r).toMatchObject({ reviewer: 'reviewer-security', round: 2, counts: { H: 0, M: 1, L: 2 } });
  });
  it('an old report with counts and no lines gives one summary item', () => {
    const r = RES.reportFindings('FINDINGS H=0 M=2 L=3 deferrable=L1');
    expect(r.items).toHaveLength(1);
    expect(r.items[0].invalid).toBe('no lines');
  });
  it('no FINDINGS line and no FINDING lines: null', () => {
    expect(RES.reportFindings('nothing here')).toBeNull();
  });
  // cicd-RV73 (B8-1 review tests#3 L1): the dropped-H and dropped-M cases through results.js, not only findingLine.js.
  it.each([
    ['a dropped MEDIUM', 'M=1', 'M=2'],
    ['a dropped HIGH', 'H=0', 'H=1'],
  ])('%s (counts above the clean lines): a note that stops auto-defer, no countNote', (_name, from, to) => {
    const r = RES.reportFindings(NEW.replace(from, to));
    expect(r.counts).toEqual({ H: 0, M: 1, L: 2 });
    expect(r.note).toMatch(/differ/);
    expect(r.countNote).toBeNull();
    expect(RES.parseFindings(NEW.replace(from, to)).note).toMatch(/differ/);
  });
  it('a LOW count that differs on clean lines: only a countNote, no note', () => {
    const r = RES.reportFindings(NEW.replace('L=2', 'L=3'));
    expect(r.note).toBeNull();
    expect(r.countNote).toMatch(/differ/);
  });
});

// REVIEW-BLOCKED-1: a reviewer that could not read the change is no report, whatever counts it writes below.
describe('an answer that starts with REVIEW BLOCKED', () => {
  const both = (text: string) => [RES.reportFindings(text), RES.parseFindings(text, { reviewer: 'reviewer' })];
  it.each([
    'REVIEW BLOCKED: no command could start',
    'REVIEW BLOCKED: no command could start\nFINDINGS H=0 M=0 L=0\nUnverified: all of it, because no command could start.',
    '\n**REVIEW BLOCKED:** no command could start\n\nFINDINGS H=0 M=0 L=0',
    '## REVIEW BLOCKED: no command could start\nFINDINGS H=0 M=0 L=0',
    '> # **REVIEW BLOCKED**: no command could start\nFINDINGS H=0 M=0 L=0',
    '1. REVIEW BLOCKED: no command could start\nFINDINGS H=0 M=0 L=0',
    '```\nREVIEW BLOCKED: no command could start\nFINDINGS H=0 M=0 L=0\n```',
    '~~~text\nREVIEW BLOCKED: no command could start\nFINDINGS H=0 M=0 L=0\n~~~',
  ])('gives no findings, also with zero counts under it: %j', (text) => {
    expect(both(text)).toEqual([null, null]);
  });
  it('a finding in it is kept and counted, since something was read', () => {
    for (const r of both(`REVIEW BLOCKED: half of it\n${NEW}`)) expect(r).toMatchObject({ deferrable: ['L1'] });
    expect(RES.reportFindings('REVIEW BLOCKED: half of it\nFINDINGS H=1 M=0 L=0').counts.H).toBe(1);
  });
  it('acceptance 3: an Unverified line, or the words further down, is a review as before', () => {
    for (const more of ['Unverified: the live run, because there is no server.', 'Note: Review blocked for one file.', 'REVIEW BLOCKED: quoted from the task'])
      for (const r of both(`FINDINGS H=0 M=0 L=0\n${more}`)) expect(r).toMatchObject({ line: 'FINDINGS H=0 M=0 L=0' });
  });
});

// cicd-RV73 (B8-1 review tests#2 L2): the markdown forms findingLine.js does not strip stay no FINDING line, so a
// counts line that claims them stops auto-defer instead of reading a half-stripped body.
describe('FINDING lines in markdown forms that are not stripped', () => {
  const body = 'M1 M mechanical unchecked-error @ src/api/save.ts:42 | the write result is ignored';
  it.each([
    ['backticks outside the bold', `\`**FINDING ${body}**\``],
    ['a colon inside the bold', `**FINDING:** ${body}`],
    ['an unclosed bold', `**FINDING ${body}`],
  ])('%s: no line, and the M count gives the stopping note', (_name, line) => {
    const r = RES.reportFindings(`FINDINGS H=0 M=1 L=0\n${line}`);
    expect(r.lines).toBe(0);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].invalid).toBe('no lines');
  });
});

describe('reviewerPrompt asks for the new contract', () => {
  // CTX-SLIM-5: a type without a plugin agent file (a custom helper) gets the whole contract in its prompt.
  it('the counts line first, then one FINDING line per finding with the class ids', () => {
    const p = RES.reviewerPrompt({ o: { id: 'A', class: 'D' }, type: 'reviewer-custom-x', folder: '/x' });
    expect(p).toContain('FINDINGS H=<n> M=<n> L=<n>');
    expect(p).not.toContain('deferrable=');
    expect(p).toContain('FINDING <code> <H|M|L> <mark> <class> @ <file:line|-> | <one sentence>');
    expect(p).toContain('unchecked-error');
  });

  // CTX-SLIM-5: a plugin reviewer's agent file carries the contract, so its prompt does not repeat it.
  it('a plugin reviewer gets no contract in its prompt; a different project class list comes as one line', () => {
    const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js');
    const FC = require('../../../../plugin/scripts/orchestrator/lib/failureClasses.js');
    const core = FC.coreClasses();
    const p = RES.reviewerPrompt({ o: { id: 'A', class: 'D' }, type: 'reviewer', folder: '/x', classes: core });
    for (const l of FL.contractLines()) expect(p).not.toContain(l);
    const own = [...core, { id: 'billing-rounding', title: 'Billing rounding' }];
    const q = RES.reviewerPrompt({ o: { id: 'A', class: 'D' }, type: 'reviewer', folder: '/x', classes: own });
    expect(q).toContain("This project's failure classes replace the Classes list in your agent file:");
    expect(q).toContain('billing-rounding');
    expect(q).not.toContain('First line exactly');
  });

  // CTX-SLIM-5 fix 1: a project agent named like a plugin reviewer is started from .claude/agents/, not the plugin file.
  it('custom: true on a plugin reviewer type gives the whole contract', () => {
    const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js');
    const FC = require('../../../../plugin/scripts/orchestrator/lib/failureClasses.js');
    const p = RES.reviewerPrompt({ o: { id: 'A', class: 'D' }, type: 'reviewer', folder: '/x', classes: FC.coreClasses(), custom: true });
    for (const l of FL.contractLines()) expect(p).toContain(l);
  });

  it('an agent file that lacks a core contract line gets the whole contract; a complete one gets none', () => {
    const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js');
    const FC = require('../../../../plugin/scripts/orchestrator/lib/failureClasses.js');
    const core = FC.coreClasses();
    const full = FL.contractLines().join(' ');
    expect(RES.contractForAgentText(full, core)).toEqual([]);
    const partial = FL.contractLines().slice(1).join(' ');
    expect(RES.contractForAgentText(partial, core)).toEqual(FL.contractLines(core));
    expect(RES.contractForAgentText('', core)).toEqual(FL.contractLines(core));
  });
});

describe('reviewerPrompt and review.catchableBy (GF-3)', () => {
  const x = { o: { id: 'A', class: 'D' }, type: 'reviewer', folder: '/x' };
  it('off (the default): the prompt is unchanged byte for byte', () => {
    const before = RES.reviewerPrompt(x);
    expect(RES.reviewerPrompt({ ...x, catchable: false })).toBe(before);
    expect(before).not.toContain('catchable_by');
  });
  it('on: exactly one more line, neutral, asking for the field', () => {
    const off = RES.reviewerPrompt(x).split('\n');
    const on = RES.reviewerPrompt({ ...x, catchable: true }).split('\n');
    expect(on.length).toBe(off.length + 1);
    const added = on.filter((l: string) => !off.includes(l));
    expect(added).toHaveLength(1);
    expect(added[0]).toContain('catchable_by: gate|probe|test|instruction|no');
    expect(added[0]).not.toMatch(/external|strict|other tool|who found/i);
  });
});
