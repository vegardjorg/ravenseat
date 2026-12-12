// freeHolderDecision (lib/logic/resume.js, WT-FREE-B): when resume may detach the worktree that still holds the branch,
// so the new agent's prepare-track --continue is not refused. Pure: no git, no file system.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { freeHolderDecision } = require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js');

const received = (status: string, extra: Record<string, unknown> = {}) => ({
  status: 'review',
  result: { status },
  report_received: Date.parse('2026-12-09T10:00:00Z'),
  ...extra,
});
const base = { dead: null, running: null, reason: 'fix', holderIsMain: false, clean: true };

describe('freeHolderDecision', () => {
  it('frees for a fix round when receive read a DONE report and the worktree is clean', () => {
    const d = freeHolderDecision({ ...base, task: received('DONE') });
    expect(d.free).toBe(true);
    expect(d.why).toBe('receive read its DONE report');
  });
  it('frees for a fix round after a PARTIAL report too', () => {
    expect(freeHolderDecision({ ...base, task: received('PARTIAL') })).toMatchObject({ free: true, why: 'receive read its PARTIAL report' });
  });
  it('frees a continuation after a PARTIAL delivery (the old rule)', () => {
    const d = freeHolderDecision({ ...base, reason: 'context', task: { status: 'review', delivered_partial: true } });
    expect(d).toMatchObject({ free: true, why: 'receive read its PARTIAL report' });
  });
  it('frees when the queue showed the agent is gone (IN-16), even without a report', () => {
    const d = freeHolderDecision({ ...base, dead: { sign: 'session-ended' }, running: { id: 'at-1' }, task: { status: 'running' } });
    expect(d).toMatchObject({ free: true, why: 'the queue showed its agent is gone' });
  });
  it('never frees without positive evidence that the old agent is done', () => {
    expect(freeHolderDecision({ ...base, task: { status: 'running' } }).free).toBe(false);
    expect(freeHolderDecision({ ...base, task: { status: 'review' } }).free).toBe(false);
    expect(freeHolderDecision({ ...base, task: received('BLOCKED') }).free).toBe(false);
    expect(freeHolderDecision({ ...base, task: { status: 'running', result: { status: 'DONE' } } }).free).toBe(false);
    expect(freeHolderDecision({ ...base, reason: 'context', task: received('DONE') }).free).toBe(false);
    expect(freeHolderDecision({ ...base, task: null }).free).toBe(false);
  });
  it('never frees a dirty worktree (uncommitted or untracked files)', () => {
    const d = freeHolderDecision({ ...base, clean: false, task: received('DONE') });
    expect(d.free).toBe(false);
    expect(d.why).toMatch(/uncommitted/);
    expect(freeHolderDecision({ ...base, clean: false, dead: { sign: 'session-ended' }, task: received('DONE') }).free).toBe(false);
  });
  it('never frees the main checkout', () => {
    const d = freeHolderDecision({ ...base, holderIsMain: true, task: received('DONE') });
    expect(d.free).toBe(false);
    expect(d.why).toMatch(/main checkout/);
    expect(freeHolderDecision({ ...base, holderIsMain: true, dead: { sign: 'session-ended' }, task: received('DONE') }).free).toBe(false);
  });
  it('never frees while an attempt runs that is not shown gone', () => {
    const d = freeHolderDecision({ ...base, running: { id: 'at-2' }, task: received('DONE') });
    expect(d.free).toBe(false);
    expect(d.why).toMatch(/running/);
  });
  it('never frees while a continued agent has not delivered again since the continuation', () => {
    const t = received('DONE', { resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: '2026-12-09T10:05:00Z' }] });
    const d = freeHolderDecision({ ...base, task: t });
    expect(d.free).toBe(false);
    expect(d.why).toMatch(/continued/);
  });
  it('frees when receive read a report newer than the last continuation', () => {
    const t = received('DONE', { resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: '2026-12-09T09:55:00Z' }] });
    expect(freeHolderDecision({ ...base, task: t }).free).toBe(true);
  });
  it('a continuation with no report received at all is never freed', () => {
    const t = { status: 'review', result: { status: 'DONE' }, resumed: [{ round: 1, reason: 'fix', mode: 'continue', time: '2026-12-09T09:55:00Z' }] };
    expect(freeHolderDecision({ ...base, task: t }).free).toBe(false);
  });
});
