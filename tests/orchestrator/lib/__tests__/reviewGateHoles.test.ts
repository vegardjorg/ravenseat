// =============================================================
// reviewGateHoles.test.ts (REVIEW-GATE-HOLES-1, outside audit 18.12 claims 4-6): three holes in the review gate.
// (a) greenDeltaCloses closes nothing from a file report without its review binding (lib/reviewItems.js).
// (b) doneGate: the merge's review gate as `set <id> done` runs it (no branch tip, so no stale check), and its stop lines.
// (c) fileReportClients fails closed when the host cannot be read (cli/tracks.mjs), never making Claude a file client.
// Unit level: no process is started. The set done path through the CLI is in __tests__/reviewItemsFlow.test.ts ('set done runs the review gate').
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const R = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js');
const RES = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = '2026-11-16T10:00:00.000Z';
const SHA = 'a'.repeat(40);
const REPORT = ['FINDINGS H=1 M=1 L=0', 'FINDING H1 H fix-round injection @ src/a.ts:1 | x', 'FINDING M1 M mechanical unchecked-error @ src/b.ts:2 | y'].join('\n');
const itemsOf = (text: string, reviewer: string, round: number) => R.itemsFromReport(RES.reportFindings(text), { reviewer, round });

describe('(a) greenDeltaCloses wants the binding on a file report', () => {
  const o = {
    id: 'A',
    review_items: R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items,
    resumed: [{ reason: 'fix', time: '2026-11-16T10:10:00.000Z' }],
    review_sha: 'tip2',
    review_at: '2026-11-16T10:20:00.000Z',
  };
  const green = { type: 'reviewer', time: '2026-11-16T10:30:00.000Z', report: RES.reportFindings('FINDINGS H=0 M=0 L=0') };

  it('an unbound green file report closes nothing', () => {
    expect(R.greenDeltaCloses(o, [{ ...green, file: 'review-reviewer-codex.md', client: 'codex', bound: null }])).toEqual([]);
  });

  it('a bound green file report closes the earlier H and M, at the bound commit', () => {
    const closes = R.greenDeltaCloses(o, [{ ...green, file: 'review-reviewer-codex.md', client: 'codex', bound: { sha: SHA, round: 2 } }]);
    expect(closes.map((c: { key: string; ref: string }) => [c.key, c.ref])).toEqual([
      ['reviewer#1:H1', SHA],
      ['reviewer#1:M1', SHA],
    ]);
  });

  it('a transcript report keeps the package tip reading (no change for transcripts)', () => {
    expect(R.greenDeltaCloses(o, [green]).map((c: { key: string }) => c.key)).toEqual(['reviewer#1:H1', 'reviewer#1:M1']);
  });

  it('a newer unbound file report holds the type open even after a green transcript', () => {
    const file = { ...green, time: '2026-11-16T10:40:00.000Z', file: 'review-reviewer-codex.md', client: 'codex', bound: null };
    expect(R.greenDeltaCloses(o, [green, file])).toEqual([]);
  });
});

describe('(b) doneGate: the review gate of set done', () => {
  const at = '2026-11-16T10:20:00.000Z';
  const base = { id: 'U1', review_reviewers: ['reviewer'], review_at: at, review_sha: SHA, resumed: [] };
  const bound = { sha: SHA, round: 1 };
  const report = (text: string, b: object | null = bound) => ({ type: 'reviewer', time: '2026-11-16T10:30:00.000Z', report: RES.reportFindings(text), bound: b });

  it('the round is the one the gate reads', () => {
    expect(R.gateOf(base).round).toBe(1);
  });

  it('a bound HIGH with its item open stops, with set done wording and no merge override', () => {
    const items = R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items;
    const g = R.doneGate({ ...base, review_items: items }, { reports: [report(REPORT)] });
    expect(g.high).toEqual([{ type: 'reviewer', H: 1 }]);
    expect(g.stale).toBeNull();
    const lines = R.gateLines('U1', g, { cli: 'rs', step: 'done' });
    expect(lines[0]).toMatch(/^STOP: U1 is not set done: HIGH finding/);
    expect(lines[1]).toContain('rs review-item U1');
    expect(lines.join('\n')).not.toContain('--allow-unreviewed');
  });

  it('the HIGH no longer stops once its item is closed', () => {
    const items = R.mergeItems([], itemsOf(REPORT, 'reviewer', 1), { now: NOW }).items.map((x: { severity: string }) =>
      x.severity === 'H' ? { ...x, status: 'rejected', disposition: { kind: 'rejected', ref: 'false-positive' } } : x,
    );
    const g = R.doneGate({ ...base, review_items: items }, { reports: [report(REPORT)] });
    expect(g.high).toEqual([]);
    expect(R.gateLines('U1', g, { step: 'done' })).toBeNull();
  });

  it('a clean bound report passes; an unbound one counts as missing with the unbound note', () => {
    expect(R.gateLines('U1', R.doneGate(base, { reports: [report('FINDINGS H=0 M=0 L=0')] }), { step: 'done' })).toBeNull();
    const g = R.doneGate(base, { reports: [report('FINDINGS H=0 M=0 L=0', null)] });
    expect(g.missing).toEqual(['reviewer']);
    expect(g.unbound).toHaveLength(1);
  });

  it('a task with no chosen reviewers passes; merge keeps its own wording', () => {
    expect(R.gateLines('U1', R.doneGate({ id: 'U1' }, { reports: [] }), { step: 'done' })).toBeNull();
    const g = R.mergeGate({ ...base, review_items: [] }, { tip: SHA, reports: [report(REPORT)] });
    expect(R.gateLines('U1', g)[0]).toMatch(/^STOP: U1 is not merged:/);
  });
});

describe('(c) fileReportClients fails closed on a bad host', () => {
  const registry = (hostOk: boolean) => ({
    currentHost: () => 'claude',
    host: (id: string) => {
      if (!hostOk) throw new Error(`Client "${id}" cannot host`);
      return { id };
    },
    clientIds: () => ['claude', 'codex', 'antigravity'],
    execution: (id: string) => ({ agentOf: id === 'claude' ? ['claude'] : [] }),
  });

  it('a host that cannot be read gives no file clients (Claude never answers in a file)', async () => {
    const T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    expect(T.fileReportClients(registry(false))).toEqual([]);
  });

  it('a valid host gives the clients it does not start as agents', async () => {
    const T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    expect(T.fileReportClients(registry(true))).toEqual(['codex', 'antigravity']);
  });

  it('the real registry with an unknown RAVENSEAT_HOST gives none', async () => {
    const T = await import('../../../../plugin/scripts/orchestrator/cli/tracks.mjs');
    const old = process.env.RAVENSEAT_HOST;
    process.env.RAVENSEAT_HOST = 'not-a-client';
    try {
      expect(T.fileReportClients()).toEqual([]);
    } finally {
      if (old === undefined) delete process.env.RAVENSEAT_HOST;
      else process.env.RAVENSEAT_HOST = old;
    }
    expect(T.fileReportClients()).not.toContain('claude');
  });
});
