// =============================================================
// pulseNotDelivered.test.ts: HF2-PULSE (B1b). A running track whose track-result.md is not a delivery (a heading
// first, status=BLOCKED) got no RECEIVE line, while the report alone turned its SILENT warning off and the ENDED line
// skipped it for its commits, so it held its slot and files with no line at all. Now the report is named, with the next
// step, and it still never counts as a delivery. Pure rules (lib/logic/monitor.js) and pulse-check end to end.
// =============================================================
import { describe, expect, it } from 'vitest';
import { project, registerTempCleanup, RESULT, task } from './helpers/queueAttemptProject';

registerTempCleanup();

/* eslint-disable @typescript-eslint/no-require-imports */
const M = require('../../../plugin/scripts/orchestrator/lib/logic/monitor.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-12-16T10:00:00.000Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const running = { id: 'A', status: 'running', branch: 'queue/A', started: ago(60) };
const report = (text: string | undefined, min = 5) => ({ path: '/s/A/track-result.md', mtimeMs: NOW - min * 60_000, text });

describe('reportSinceStart and reportNotDelivery (pure)', () => {
  it('a DONE report since the start ends the watch and is no "not a delivery"', () => {
    const r = report(RESULT('A'));
    expect(M.reportSinceStart(running, r)).toBe(true);
    expect(M.reportNotDelivery(running, r)).toBeNull();
  });

  it('a heading first or status=BLOCKED does not end the watch and is named', () => {
    const heading = report(`# Track result\n\n${RESULT('A')}`);
    expect(M.reportSinceStart(running, heading)).toBe(false);
    expect(M.reportNotDelivery(running, heading)).toEqual({ path: '/s/A/track-result.md', first: '# Track result', status: 'DONE' });
    const blocked = report(RESULT('A', 'BLOCKED'));
    expect(M.reportSinceStart(running, blocked)).toBe(false);
    expect(M.reportNotDelivery(running, blocked)?.status).toBe('BLOCKED');
  });

  it('a report from before the start, or one without text, is judged as before', () => {
    expect(M.reportNotDelivery(running, report('# draft', 90))).toBeNull();
    expect(M.reportSinceStart(running, report(undefined))).toBe(true);
    expect(M.reportNotDelivery(running, report(undefined))).toBeNull();
  });

  it('NO AGENT still counts any report since the start as an agent that ran', () => {
    const hits = M.noAgentTracks({ tasks: [running] }, { worktreeBranches: new Set(), reportOf: () => report('# draft'), now: NOW });
    expect(hits).toEqual([]);
  });
});

describe('pulse-check names a running track with commits and a report that is not a delivery', () => {
  it('ENDED with the report and the next step, and no RECEIVE line', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.patch('A', (o) => {
      o.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
    });
    p.report('A', RESULT('A', 'BLOCKED'));
    const out = p.run(['pulse-check']).out;
    expect(out).toMatch(/ENDED A: running, but every attempt has ended \(stopped\) and its track-result\.md is not a delivery/);
    expect(out).toContain('status=BLOCKED');
    expect(out).toContain('receive A (it reads the report as written)');
    expect(out).not.toContain('RECEIVE A:');
  });

  it('a DONE report gets its RECEIVE line and no ENDED line', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.patch('A', (o) => {
      o.attempts = [{ id: 'a1', client: 'claude', role: 'track', round: 0, state: 'ended', ended: new Date().toISOString(), outcome: 'stopped' }];
    });
    p.report('A', RESULT('A'));
    const out = p.run(['pulse-check']).out;
    expect(out).toContain('RECEIVE A:');
    expect(out).not.toContain('ENDED A');
  });
});
