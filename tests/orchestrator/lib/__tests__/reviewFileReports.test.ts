// =============================================================
// reviewFileReports.test.ts: reviewer reports from files (CLW-3, lib/reviewItems.js fileReportName and fileReportsOf).
// A reviewer run by hand in another client answers in <scratchpad>/rev-<id>/review-<type>-<client>.md; the report
// feeds the review items and, bound with the binding line of its prompt, the merge gate. Pure: no files, no process.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const R = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const T1 = '2026-12-18T10:00:00.000Z';
const T2 = '2026-12-18T11:00:00.000Z';
const HAND_RUN = ['codex', 'antigravity'];
const logic = { REVIEWER_TYPES: ['reviewer', 'reviewer-security'], reportFindings: RES.reportFindings };

const clean = (sha: string, round: number) => `${R.bindingLine({ sha, round })}\n\nFINDINGS H=0 M=0 L=0`;

describe('fileReportName', () => {
  it('reads the reviewer type and the client, the type with dashes', () => {
    expect(R.fileReportName('review-reviewer-security-codex.md', HAND_RUN)).toEqual({ type: 'reviewer-security', client: 'codex' });
    expect(R.fileReportName('review-reviewer-antigravity.md', HAND_RUN)).toEqual({ type: 'reviewer', client: 'antigravity' });
  });

  it('refuses a client that may not answer in a file, and every other name', () => {
    expect(R.fileReportName('review-reviewer-security-claude.md', HAND_RUN)).toBeNull();
    expect(R.fileReportName('review-reviewer-security-codex.md', [])).toBeNull();
    for (const name of ['reviewer-security.md', 'review-codex.md', 'review-reviewer-codex.txt', 'review-Reviewer-codex.md', '../review-reviewer-codex.md', 'review-reviewer-codex.md.bak', null])
      expect(R.fileReportName(name, HAND_RUN)).toBeNull();
  });
});

describe('fileReportsOf', () => {
  it('gives a report shaped as reportsOf, with the binding from the file, the client and the file name', () => {
    const got = R.fileReportsOf([{ name: 'review-reviewer-security-codex.md', text: clean(A, 1), time: T2 }], [], logic, { clients: HAND_RUN });
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ type: 'reviewer-security', time: T2, bound: { sha: A, round: 1 }, client: 'codex', file: 'review-reviewer-security-codex.md' });
    expect(got[0].report.counts).toMatchObject({ H: 0, M: 0, L: 0 });
  });

  it('leaves out an unknown type unless receive chose it, and a refused client', () => {
    const files = [
      { name: 'review-reviewer-custom-codex.md', text: clean(A, 1), time: T2 },
      { name: 'review-reviewer-claude.md', text: clean(A, 1), time: T2 },
    ];
    expect(R.fileReportsOf(files, [], logic, { clients: HAND_RUN })).toEqual([]);
    expect(R.fileReportsOf(files, ['reviewer-custom'], logic, { clients: HAND_RUN }).map((r: { type: string }) => r.type)).toEqual(['reviewer-custom']);
  });

  it('a file without the binding line, or with two that disagree, is unbound; one without FINDINGS has no report', () => {
    const got = R.fileReportsOf(
      [
        { name: 'review-reviewer-codex.md', text: 'FINDINGS H=0 M=0 L=0', time: T2 },
        { name: 'review-reviewer-security-codex.md', text: `${clean(A, 1)}\n${R.bindingLine({ sha: B, round: 1 })}`, time: T2 },
        { name: 'review-reviewer-antigravity.md', text: 'looks fine to me', time: T2 },
      ],
      [],
      logic,
      { clients: HAND_RUN },
    );
    expect(got.map((r: { bound: unknown }) => r.bound)).toEqual([null, null, null]);
    expect(got[2].report).toBeNull();
  });
});

describe('the merge gate with a file report', () => {
  const task = { id: 'X-1', review_reviewers: ['reviewer-security'], review_at: T1, review_sha: A };
  const reports = (text: string, time = T2) =>
    R.fileReportsOf([{ name: 'review-reviewer-security-codex.md', text, time }], task.review_reviewers, logic, { clients: HAND_RUN });

  it('a bound clean file report after the receive passes the gate', () => {
    const g = R.mergeGate(task, { tip: A, reports: reports(clean(A, 1)) });
    expect(g.missing).toEqual([]);
    expect(R.gateLines('X-1', g)).toBeNull();
  });

  it('REVIEW-BLOCKED-1: a file that says the review was blocked is missing with its reason, with the binding line first or last', () => {
    const said = 'REVIEW BLOCKED: no command could start';
    const line = R.bindingLine({ sha: A, round: 1 });
    for (const text of [`${said}\n\n${line}`, `${line}\n\n${said}\nFINDINGS H=0 M=0 L=0`]) {
      const g = R.mergeGate(task, { tip: A, reports: reports(text) });
      expect(g).toMatchObject({ missing: ['reviewer-security'], high: [] });
      expect(R.gateLines('X-1', g)![0]).toContain(`its report does not count: it could not read the change (${said})`);
    }
  });

  it('a file report with a HIGH stops as a transcript one does', () => {
    const g = R.mergeGate(task, { tip: A, reports: reports(`${R.bindingLine({ sha: A, round: 1 })}\nFINDINGS H=1 M=0 L=0`) });
    expect(g.high).toEqual([{ type: 'reviewer-security', H: 1 }]);
  });

  it('an unbound file report, or one written before the receive, never counts; the stop names the file', () => {
    const unbound = R.mergeGate(task, { tip: A, reports: reports('FINDINGS H=0 M=0 L=0') });
    expect(unbound.missing).toEqual(['reviewer-security']);
    expect(unbound.unbound).toEqual([{ type: 'reviewer-security', bound: null, file: 'review-reviewer-security-codex.md' }]);
    expect(R.gateLines('X-1', unbound)![0]).toContain('answered in review-reviewer-security-codex.md with no review binding line');
    expect(R.mergeGate(task, { tip: A, reports: reports(clean(A, 1), '2026-12-18T09:00:00.000Z') }).missing).toEqual(['reviewer-security']);
    const other = R.mergeGate(task, { tip: A, reports: reports(clean(B, 1)) });
    expect(R.gateLines('X-1', other)![0]).toContain(`answered in review-reviewer-security-codex.md for commit ${B.slice(0, 12)}`);
  });

  it('a later clean file never replaces a bound transcript report: a Claude HIGH still stops', () => {
    const transcript = { type: 'reviewer-security', time: T2, report: RES.reportFindings('FINDINGS H=1 M=0 L=0'), bound: { sha: A, round: 1 } };
    const g = R.mergeGate(task, { tip: A, reports: [transcript, ...reports(clean(A, 1), '2026-12-18T12:00:00.000Z')] });
    expect(g.high).toEqual([{ type: 'reviewer-security', H: 1 }]);
  });

  it('a bound file report with a HIGH stops beside a clean transcript, until its items are closed', () => {
    const transcript = { type: 'reviewer-security', time: '2026-12-18T12:00:00.000Z', report: RES.reportFindings('FINDINGS H=0 M=0 L=0'), bound: { sha: A, round: 1 } };
    const file = reports(`${R.bindingLine({ sha: A, round: 1 })}\nFINDINGS H=1 M=0 L=0`);
    expect(R.mergeGate(task, { tip: A, reports: [transcript, ...file] }).high).toEqual([{ type: 'reviewer-security', H: 1 }]);
    const items = R.mergeItems([], R.itemsFromReport(file[0].report, { reviewer: 'reviewer-security', round: 1 })).items;
    const closed = { ...task, review_items: items.map((x: object) => ({ ...x, status: 'fixed' })) };
    expect(R.mergeGate(closed, { tip: A, reports: [transcript, ...file] }).high).toEqual([]);
    // A file bound to another commit says nothing about this one.
    const old = reports(`${R.bindingLine({ sha: B, round: 1 })}\nFINDINGS H=1 M=0 L=0`);
    expect(R.mergeGate(task, { tip: A, reports: [transcript, ...old] }).high).toEqual([]);
  });

  it('a file and a transcript both unbound: each gets its own remedy', () => {
    const both = { ...task, review_reviewers: ['reviewer', 'reviewer-security'] };
    const transcript = { type: 'reviewer', time: T2, report: RES.reportFindings('FINDINGS H=0 M=0 L=0'), bound: null };
    const line = R.gateLines('X-1', R.mergeGate(both, { tip: A, reports: [transcript, ...reports('FINDINGS H=0 M=0 L=0')] }))![0];
    expect(line).toContain('start a new reviewer with the message ravenseat receive X-1 printed');
    expect(line).toContain('for a report in a file, copy the "Review binding:" line');
  });

  it('the stop for an unbound file names the file remedy only, not the first-message one', () => {
    const line = R.gateLines('X-1', R.mergeGate(task, { tip: A, reports: reports('FINDINGS H=0 M=0 L=0') }))![0];
    expect(line).toContain('copy the "Review binding:" line of the reviewer\'s prompt from the last ravenseat receive X-1 into the file');
    expect(line).not.toContain('first message');
  });

  it('its findings become items like a transcript report', () => {
    const r = reports(`${R.bindingLine({ sha: A, round: 1 })}\nFINDINGS H=0 M=1 L=0\nFINDING M1 M mechanical unchecked-error @ src/a.ts:3 | the result is ignored`)[0];
    const items = R.itemsFromReport(r.report, { reviewer: r.type, round: R.reportRound(task, r) });
    expect(items.map((x: { key: string }) => x.key)).toEqual(['reviewer-security#1:codex-M1']);
  });
});
