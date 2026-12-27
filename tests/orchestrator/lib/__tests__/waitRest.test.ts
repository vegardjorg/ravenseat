// =============================================================
// waitRest.test.ts: the automatic push on a host that ends a run with its command (AGY-WAIT-REST-1, cli/autoPush.mjs).
//
// Locks: (1) there the push after a merge runs in the command and nothing is started detached, a worker that was cut off is
// never read as done and its command is printed, and the pulse starts nothing but names the command; (2) with Claude Code or
// Codex as host the merge and the pulse start one detached worker, as before; (3) what the worker says at its end.
// The host is the one the takeover recorded (orchestrator.json). Every start is a stub: no worker runs here. The real push,
// the wait for a live one and a real merge are in autoPushRun.test.ts; the review's part is in __tests__/waitModeFlow.test.ts.
// =============================================================
import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PUSH_COMMAND, pulseRetry, readStatus, resultLines, startCiWatch, statusFile, triggerAutoPush } from '../../../../plugin/scripts/orchestrator/cli/autoPush.mjs';

const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

type Row = Record<string, unknown>;

/** A data folder whose recorded orchestrator is `host`, with the push state given. */
function data(host: string, state?: Row) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-rest-'));
  made.push(dir);
  const folder = path.join(dir, 'data');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'orchestrator.json'), JSON.stringify({ host }));
  if (state) fs.writeFileSync(statusFile(folder), JSON.stringify(state));
  const cfg = { baseBranch: 'develop', remote: 'origin', push: { mode: 'per-merge', ciWatch: 'github' } } as Row;
  return { folder, root: path.join(dir, 'repo'), cfg };
}
const child = () => ({ pid: 4242, on: vi.fn(), unref: vi.fn() });
const FAILED = { status: 'failed', attempts: 1, error: 'the remote is offline', at: '2026-01-01T00:00:00.000Z' };

describe('the push after a merge with Antigravity as host', () => {
  it('acceptance 1: the push is over before the merge command ends, and nothing is left detached', () => {
    const p = data('antigravity');
    const spawnImpl = vi.fn(child);
    const runImpl = vi.fn(() => ({ status: 0, stdout: 'PUSH: develop is on origin at abc.\n', stderr: '' }));
    const t = triggerAutoPush({ ...p, spawnImpl, runImpl });
    expect(spawnImpl).not.toHaveBeenCalled();
    expect(t).toEqual({ spawned: true, reason: 'ran', line: 'PUSH: develop is on origin at abc.' });
    const [cmd, args, opts] = runImpl.mock.calls[0] as unknown as [string, string[], Row];
    expect([cmd, args[1]]).toEqual([process.execPath, '--run']);
    expect(opts).toMatchObject({ cwd: p.root, windowsHide: true, env: { QUEUE_GIT: p.root } });
    expect(opts).not.toHaveProperty('detached');
  });

  it.each([
    ['killed', { status: null, signal: 'SIGTERM', stdout: '', stderr: '' }],
    ['ended without a word', { status: 0, stdout: '', stderr: '' }],
    ['red', { status: 1, stdout: 'half', stderr: 'Error: broken' }],
    ['not started', { status: null, error: new Error('EAGAIN'), stdout: null, stderr: null }],
  ])('a worker that was %s is never read as done: the line has the command', (_name, r) => {
    const p = data('antigravity');
    const t = triggerAutoPush({ ...p, runImpl: () => r });
    expect(t.reason).toBe('cut-off');
    expect(t.line).toMatch(/ended without a result .*the merge stands\. Next: /);
    expect(t.line).toContain(PUSH_COMMAND);
    expect(readStatus(p.folder)).toHaveProperty('pending_tip');
  });

  it('owner mode still pushes nothing', () => {
    const p = data('antigravity');
    const runImpl = vi.fn();
    expect(triggerAutoPush({ ...p, cfg: { ...p.cfg, push: { mode: 'owner' } }, runImpl })).toEqual({ spawned: false, reason: 'not-per-merge', line: null });
    expect(runImpl).not.toHaveBeenCalled();
  });

  it('the CI watch is a command, and is not started', () => {
    const p = data('antigravity');
    expect(startCiWatch({ ...p, sha: 'a'.repeat(40) })).toMatch(new RegExp(`push-check --watch-ci ${'a'.repeat(40)}$`));
    expect(startCiWatch({ ...p, cfg: { ...p.cfg, push: { mode: 'per-merge' } }, sha: 'a' })).toBe(false);
  });

  it.each([
    ['a failed push', FAILED, /the last push failed \(the remote is offline\)/],
    ['a push that was cut off', { status: 'pushing', sha: 'a' }, /stopped before it was done/],
    ['a merge that is not pushed', { status: 'ok', sha: 'a', pending_tip: 'b' }, /a merge is not pushed yet/],
    ['a first merge that was cut off', { pending_tip: 'b' }, /a merge is not pushed yet/],
  ])('the pulse starts nothing for %s, and prints the command every time', (_name, state, why) => {
    const p = data('antigravity', state);
    const trigger = vi.fn();
    for (let i = 0; i < 2; i += 1) {
      const r = pulseRetry({ ...p, trigger });
      expect(r.line).toBeNull();
      expect(r.item).toMatch(/^PUSH develop: .*so the pulse started nothing\. Next: /);
      expect(r.item).toMatch(why);
      expect(r.item).toContain(PUSH_COMMAND);
    }
    expect(trigger).not.toHaveBeenCalled();
  });

  it('the pulse is silent when the last push is done', () => {
    expect(pulseRetry(data('antigravity', { status: 'ok', sha: 'a', pending_tip: null }))).toEqual({ item: null, line: null });
  });
});

describe.each(['claude', 'codex'])('acceptance 3: with %s as host both starts are as before', (host) => {
  it('the merge starts one detached worker and runs none itself', () => {
    const p = data(host);
    const spawnImpl = vi.fn(child);
    const runImpl = vi.fn();
    expect(triggerAutoPush({ ...p, spawnImpl, runImpl })).toMatchObject({ spawned: true, pid: 4242, line: expect.stringContaining('in the background') });
    expect((spawnImpl.mock.calls[0] as unknown[])[2]).toMatchObject({ detached: true, stdio: 'ignore' });
    expect(runImpl).not.toHaveBeenCalled();
  });

  it('the pulse starts the retry and has no item', () => {
    const trigger = vi.fn();
    expect(pulseRetry({ ...data(host, FAILED), trigger }).item).toBeNull();
    expect(trigger).toHaveBeenCalledTimes(1);
  });
});

describe('what the worker says at its end (resultLines)', () => {
  const say = (last: Row | null, more: Row = {}, state: Row | null = null) =>
    resultLines({ result: { action: 'done', rounds: 1, last, ...more } as never, state, base: 'develop', remote: 'origin' }).join('\n');

  it('a push that went out, with the CI watch to start; one that had nothing to send', () => {
    expect(say({ status: 'ok', sha: 'abcdef0123456' })).toBe('PUSH: develop is on origin at abcdef012 (push mode per-merge).');
    expect(say({ status: 'ok', sha: 'abcdef0123456' }, { ciCommand: 'x --watch-ci y' })).toMatch(/\nCI: .*background command: x --watch-ci y$/);
    expect(say({ status: 'ok', sha: 'a', reason: 'nothing-to-push' })).toBe('PUSH: origin has all of develop already.');
  });

  it('nothing that is not pushed reads as pushed', () => {
    const failed = say({ status: 'failed', error: 'offline' });
    expect(failed).toBe(`PUSH: develop was not pushed to origin (failed): offline. Next: ${PUSH_COMMAND}`);
    expect(say({ status: 'blocked', reason: 'secret-found' })).toBe('PUSH: develop was not pushed to origin (blocked): secret-found.');
    expect(say(null)).toMatch(/was not pushed .*no result/);
    expect(say(null, { action: 'leave-pending' })).toMatch(/was not pushed here\. Next, .*--run$/);
    expect(say({ status: 'ok', sha: 'a' }, {}, { pending_tip: 'b' })).toMatch(/A later merge is not pushed yet\. Next: /);
  });
});
