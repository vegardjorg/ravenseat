// =============================================================
// reviewClientKeys.test.ts: two reports of one reviewer type never hide each other (AUDIT-1812D-FLOW-1, part a).
// Two clients that answer in files (codex, antigravity), or a reviewer started again, use the same codes: each finding
// keeps an item of its own (lib/reviewItems.js itemsFromReport, mergeItems), a green report closes nothing another
// client still holds (cli/reviewItem.mjs greenCloses, namedDeltaCloses), and the merge gate judges each client's newest
// report (mergeGate). Pure: no files, no process.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const R = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
const RC = require('../../../../plugin/scripts/orchestrator/lib/roundCause.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Item = { key: string; status: string; also?: string[]; severity: string; line: number | null };
type Report = { type: string; time: string; bound: { sha: string; round: number } | null; report: object; file?: string };

const TYPE = 'reviewer-security';
const SHA = 'a'.repeat(40);
const NOW = '2026-12-18T14:00:00.000Z';
const at = (hour: number) => `2026-12-18T${String(hour).padStart(2, '0')}:00:00.000Z`;
const logic = { REVIEWER_TYPES: [TYPE], reportFindings: RES.reportFindings };
const CLEAN = 'FINDINGS H=0 M=0 L=0';
const high = (place: string, text = 'the check is skipped') => `FINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ ${place} | ${text}`;

const file = (client: string, answer: string, hour = 11, round = 1): Report =>
  R.fileReportsOf([{ name: `review-${TYPE}-${client}.md`, text: `${R.bindingLine({ sha: SHA, round })}\n\n${answer}`, time: at(hour) }], [TYPE], logic, {
    clients: ['codex', 'antigravity'],
  })[0];
const transcript = (answer: string, hour = 11, round = 1): Report => ({ type: TYPE, time: at(hour), report: RES.reportFindings(answer), bound: { sha: SHA, round } });

const task = (round = 1, items: object[] = []) => ({
  id: 'A', review_reviewers: [TYPE], review_sha: SHA, review_at: at(10), review_items: items,
  resumed: Array.from({ length: round - 1 }, () => ({ reason: 'fix', time: at(9) })),
});
const register = (reports: Report[], existing: object[] = []): Item[] =>
  R.mergeItems(existing, reports.flatMap((r) => R.itemsFromReport(r.report, { reviewer: r.type, round: r.bound!.round, sha: SHA })), { now: NOW }).items;
const keys = (items: { key: string }[]) => items.map((x) => x.key);
const closed = (items: Item[], key: string) => items.map((x) => (x.key === key ? { ...x, status: 'fixed', disposition: { kind: 'fixed', ref: SHA } } : x));

describe('a1: the item keys', () => {
  const two = [file('codex', high('src/a.ts:3')), file('antigravity', high('src/b.ts:9'))];

  it('two clients that both report H1 at different places are two items, and closing one leaves the gate shut', () => {
    const items = register(two);
    expect(keys(items)).toEqual([`${TYPE}#1:codex-H1`, `${TYPE}#1:antigravity-H1`]);
    const o = task(1, closed(items, `${TYPE}#1:codex-H1`));
    expect(R.mergeGate(o, { tip: SHA, reports: two }).high).toEqual([{ type: TYPE, H: 1 }]);
    const both = task(1, closed(o.review_items as Item[], `${TYPE}#1:antigravity-H1`));
    expect(R.mergeGate(both, { tip: SHA, reports: two }).high).toEqual([]);
    expect(keys(register(two, items))).toEqual(keys(items));
  });

  it('a HIGH that is not on the task yet is open, although another client\'s is closed (merge and set done)', () => {
    const o = task(1, closed(register([two[0]]), `${TYPE}#1:codex-H1`));
    expect(R.mergeGate(o, { tip: SHA, reports: two }).high).toEqual([{ type: TYPE, H: 1 }]);
    expect(R.doneGate(o, { reports: two }).high).toEqual([{ type: TYPE, H: 1 }]);
  });

  it('two clients at the same file, line and class are one item with both keys', () => {
    const items = register([file('codex', high('src/a.ts:3')), file('antigravity', high('src/a.ts:3', 'another wording'))]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: `${TYPE}#1:codex-H1`, also: [`${TYPE}#1:antigravity-H1`] });
  });

  // EX-S23: a task in review when the client keys came. Fail closed: one more item to close, never a finding closed unseen.
  it('an old-key item without file:line does not stand for the file report: a second open item, and closing it opens the gate', () => {
    const report = file('codex', high('-'));
    const fresh = register([report]);
    expect(fresh).toMatchObject([{ key: `${TYPE}#1:codex-H1`, line: null }]);
    const old = closed([{ ...fresh[0], key: `${TYPE}#1:H1` }], `${TYPE}#1:H1`);
    const items = register([report], old);
    expect(items.map((x) => [x.key, x.status])).toEqual([[`${TYPE}#1:H1`, 'fixed'], [`${TYPE}#1:codex-H1`, 'open']]);
    expect(R.mergeGate(task(1, old), { tip: SHA, reports: [report] }).high).toEqual([{ type: TYPE, H: 1 }]);
    expect(R.mergeGate(task(1, closed(items, `${TYPE}#1:codex-H1`)), { tip: SHA, reports: [report] }).high).toEqual([]);
  });

  it('a commit line and a finding id take the new keys', () => {
    expect(R.parseCommitFixes(`fix\n\nFIXES: ${TYPE}#1:codex-H1, ${TYPE}#1:r2-antigravity-H1`).map((k: string) => k.toLowerCase())).toEqual([
      `${TYPE}#1:codex-h1`, `${TYPE}#1:r2-antigravity-h1`,
    ]);
    expect(RC.parseFindingId(`${TYPE}#1:codex-H1`)).toEqual({ ...RC.parseFindingId(`${TYPE}#1:H1`), id: `${TYPE}#1:codex-H1` });
  });
});

describe('a1: a reviewer started again in the same round', () => {
  const runs = [transcript(high('src/a.ts:3')), transcript(high('src/b.ts:9'), 12)];

  it('H1 at another place gets a key of its own, the first keeps its key, and a second read adds nothing', () => {
    const items = register(runs);
    expect(items.map((x) => [x.key, x.line])).toEqual([[`${TYPE}#1:H1`, 3], [`${TYPE}#1:r2-H1`, 9]]);
    expect(register(runs, items)).toEqual(items);
    expect(keys(register([runs[0], runs[0]]))).toEqual([`${TYPE}#1:H1`]);
  });

  it('two answers with the same counts and no readable lines are two items', () => {
    const bare = [transcript('FINDINGS H=1 M=0 L=0'), transcript('FINDINGS H=1 M=0 L=0', 12)];
    const items = register(bare);
    expect(items).toHaveLength(2);
    expect(register(bare, items)).toEqual(items);
  });
});

describe('a2: a green delta review closes nothing another client still holds', () => {
  const cli = () => import('../../../../plugin/scripts/orchestrator/cli/reviewItem.mjs');
  const raised = register([file('codex', high('src/a.ts:3'))]);
  const key = `${TYPE}#1:codex-H1`;

  it('greenCloses and namedDeltaCloses: every client\'s newest report of the round must be green', async () => {
    const { greenCloses, namedDeltaCloses } = await cli();
    const o = task(2, raised);
    const named = (r: Report): Report => ({ ...r, report: { ...r.report, fixed: [key.toLowerCase()] } });
    const red = 'FINDINGS H=0 M=1 L=0';
    const green = named(file('antigravity', CLEAN, 13, 2));
    for (const [why, reports, want] of [
      ['another client still holds a HIGH', [file('codex', high('src/a.ts:3'), 12, 2), green], []],
      ['another client still holds a MEDIUM', [file('codex', red, 12, 2), green], []],
      ['a red file beside a green transcript', [file('codex', red, 12, 2), named(transcript(CLEAN, 13, 2))], []],
      ['one client alone in the delta round', [green], [key]],
      ['both green', [file('codex', CLEAN, 12, 2), green], [key]],
      ['the other client\'s older round', [file('codex', high('src/a.ts:3')), green], [key]],
    ] as [string, Report[], string[]][]) {
      expect(keys(greenCloses(o, reports)), why).toEqual(want);
      expect(keys(namedDeltaCloses(o, reports)), why).toEqual(want);
    }
  });
});

describe('a3: the merge gate judges each client\'s newest report', () => {
  it('a clean newer file never hides another client\'s HIGH; that client\'s own newer report does', () => {
    const red = file('codex', high('src/a.ts:3'));
    expect(R.mergeGate(task(), { tip: SHA, reports: [red, file('antigravity', CLEAN, 12)] }).high).toEqual([{ type: TYPE, H: 1 }]);
    expect(R.mergeGate(task(), { tip: SHA, reports: [red, file('codex', CLEAN, 12)] }).high).toEqual([]);
  });
});
