// =============================================================
// queueCloudTracks-check.test.ts: cloud check on the pushed branch, from cloud done to recorded evidence, cloud send
// (the routine way) and turning cloud on, split from queueCloudTracks.test.ts (TEST-SPLIT-1).
//
// Everything outward is a fake: a temporary bare origin, a local HTTP server for the routine endpoint and a small script
// for `claude`. No real session starts here. What the real service does is not proven by this file.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fakeEndpoint, o, pause, project, registerCleanup, tmp } from './helpers/queueCloudTracksProject';

/* eslint-disable @typescript-eslint/no-require-imports */
const F = require('../../../../plugin/scripts/orchestrator/lib/cloudFire') as {
  FIRE_TEXT_MAX: number;
  validFireUrl: (url: unknown, v?: { allowLoopback?: boolean }) => boolean;
  fireRoutine: (v: {
    url: string;
    token: string;
    text: string;
    fetchImpl: (url: string, init: { headers: Record<string, string>; body: string }) => Promise<unknown>;
  }) => Promise<{ ok: boolean; created?: boolean | null; sessionUrl?: string; retryAfter?: string | null; message?: string }>;
};
/* eslint-enable @typescript-eslint/no-require-imports */

registerCleanup();

describe('cloud check reads the pushed branch', () => {
  it('tells nothing pushed, pushed but unmarked, done and stopped apart, and changes nothing', () => {
    const p = project([o('A'), o('B'), o('C'), o('D')]);
    for (const id of ['A', 'B', 'C', 'D']) expect(p.run('cloud', 'start', id, '--force').code).toBe(0);
    const before = fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8');
    p.cloudPush('queue/B', 'lib/B.ts', null);
    p.cloudPush('queue/C', 'lib/C.ts', 'CLOUD-DONE C');
    p.cloudPush('claude/D', 'lib/D.ts', 'CLOUD-STOP D needs the database');
    const r = p.run('cloud', 'check');
    expect(r.code).toBe(0);
    const line = (id: string) => r.out.split('\n').find((l) => l.startsWith(`${id}:`)) ?? '';
    expect(line('A')).toMatch(/nothing pushed/);
    expect(line('B')).toMatch(/no finish marker/);
    expect(line('C')).toMatch(/finished/);
    expect(r.out).toContain('cloud done C --branch queue/C');
    expect(line('D')).toMatch(/stopped/);
    expect(line('D')).toContain('needs the database');
    expect(r.out).toContain('cloud cancel D');
    expect(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).toBe(before);

    const j = JSON.parse(p.run('cloud', 'check', '--json').out);
    expect(j.tasks.find((t: { id: string }) => t.id === 'C')).toMatchObject({ state: 'done', branch: 'queue/C' });
  }, 120_000);

  it('says so when there is nothing in the cloud, and when the remote cannot be read', () => {
    const p = project([o('A')]);
    expect(p.run('cloud', 'check').out).toMatch(/Nothing in the cloud/);
    p.run('cloud', 'start', 'A');
    p.g(['remote', 'set-url', 'origin', path.join(p.folder, 'gone.git')]);
    const r = p.run('cloud', 'check');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/could not read/i);
    expect(p.task('A').status).toBe('picked');
  }, 60_000);

  it('the pulse says when a track has finished, and does not read the remote every round', () => {
    const p = project([o('A')]);
    p.run('cloud', 'start', 'A');
    const first = p.run('orchestrator', 'pulse');
    expect(first.out).not.toMatch(/CLOUD/);
    p.cloudPush('queue/A', 'lib/A.ts', 'CLOUD-DONE A');
    // Inside the five minutes: no read of the remote, so no news yet.
    expect(p.run('orchestrator', 'pulse').out).not.toContain('cloud done A');
    fs.rmSync(path.join(p.folder, 'cloud-check.json'), { force: true });
    expect(p.run('orchestrator', 'pulse').out).toContain('cloud done A --branch queue/A');
  }, 120_000);

  it('a dead remote does not disturb the pulse', () => {
    const p = project([o('A')]);
    p.run('cloud', 'start', 'A');
    p.g(['remote', 'set-url', 'origin', path.join(p.folder, 'gone.git')]);
    expect(p.run('orchestrator', 'pulse').code).toBe(0);
  }, 60_000);
});

describe('from cloud done to recorded evidence', () => {
  it('cloud done points at receive and merge; receive runs the gates at home and records them', () => {
    const p = project([o('A')], { gates: { quick: ['node -e "process.exit(0)"'] } });
    expect(p.run('cloud', 'start', 'A').code).toBe(0);
    const sha = p.cloudPush('queue/A', 'lib/A.ts', 'CLOUD-DONE A');

    const done = p.run('cloud', 'done', 'A', '--branch', 'queue/A');
    expect(done.code).toBe(0);
    expect(done.out).not.toContain('merge-track');
    expect(done.out).toContain('receive A');
    expect(done.out).toContain('merge A');
    expect(done.out).toContain('git worktree add');
    expect(p.task('A').status).toBe('review');

    // The steps it printed: a worktree for the branch, then receive.
    const wt = path.join(tmp('queue-ct-wt-'), 'A');
    p.g(['worktree', 'add', '-q', wt, 'queue/A']);
    const r = p.run('receive', 'A');
    expect(`${r.out}${r.error}`).toMatch(/Gates GREEN/);
    // The evidence store is gate-evidence.json plus the run files in gate-evidence.d/ (EVIDENCE-LOCK-1): read every file.
    const store = fs
      .readdirSync(p.folder, { recursive: true })
      .map(String)
      .filter((f) => /evidence/i.test(f) && fs.statSync(path.join(p.folder, f)).isFile());
    expect(store.length).toBeGreaterThan(0);
    expect(store.map((f) => fs.readFileSync(path.join(p.folder, f), 'utf8')).join('\n')).toContain(sha);
    p.g(['worktree', 'remove', '--force', wt]);
  }, 180_000);

  it('a done marker on a branch without any change is refused', () => {
    const p = project([o('A')]);
    p.run('cloud', 'start', 'A');
    p.g(['checkout', '-q', '-b', 'cloud-work', 'origin/main']);
    p.g(['commit', '-q', '--allow-empty', '-m', 'CLOUD-DONE A']);
    p.g(['push', '-q', 'origin', 'cloud-work:refs/heads/queue/A']);
    p.g(['checkout', '-q', 'main']);
    const r = p.run('cloud', 'done', 'A');
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/no changes/);
    expect(p.task('A').status).toBe('picked');
  }, 60_000);
});

describe('cloud send (the routine way)', () => {
  const TOKEN = 'sk-ant-oat01-TESTTOKEN';
  const routine = (url: string, more: object = {}) => ({ cloud: { start: 'routine', fireUrl: url, ...more } });
  const LOOP = { QUEUE_CLOUD_ALLOW_LOOPBACK: '1', RAVENSEAT_CLOUD_TOKEN: TOKEN };

  it('is off until the owner has turned it on, and refuses without a token or with a wrong URL', async () => {
    const p = project([o('A')]);
    const off = p.run('cloud', 'send', 'A');
    expect(off.code).toBe(1);
    expect(off.error).toMatch(/cloud\.start/);
    expect(p.task('A').status).toBe('waiting');

    const end = await fakeEndpoint(200, {});
    const q = project([o('A')], routine(end.url));
    const noToken = await q.runAsync(['cloud', 'send', 'A'], { QUEUE_CLOUD_ALLOW_LOOPBACK: '1' });
    expect(noToken.code).toBe(1);
    expect(noToken.error).toMatch(/RAVENSEAT_CLOUD_TOKEN/);
    // Without the test switch a loopback URL is not the documented endpoint: the token stays home.
    const badUrl = await q.runAsync(['cloud', 'send', 'A'], { RAVENSEAT_CLOUD_TOKEN: TOKEN });
    expect(badUrl.code).toBe(1);
    expect(badUrl.error).toMatch(/fireUrl/);
    expect(end.calls.length).toBe(0);
    await end.close();
  }, 60_000);

  it('fires once, records the session and starts the task', async () => {
    const end = await fakeEndpoint(200, {
      type: 'routine_fire',
      claude_code_session_id: 'session_1',
      claude_code_session_url: 'https://claude.ai/code/session_1',
    });
    const p = project([o('A')], routine(end.url));
    const r = await p.runAsync(['cloud', 'send', 'A'], LOOP);
    await end.close();
    expect(r.code).toBe(0);
    expect(end.calls.length).toBe(1);
    expect(end.calls[0].auth).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(end.calls[0].body).text).toContain('Mission for A.');
    expect(p.task('A')).toMatchObject({ status: 'picked', picked_by: 'cloud' });
    // The id, since a follow-up with claude -p --cloud needs it.
    expect(p.task('A').cloud?.execution).toBe('session_1');
    expect(`${r.out}${r.error}`).not.toContain(TOKEN);
    expect(r.error).not.toContain('invisible or control');
  }, 60_000);

  it('FR-16: a mission with a hidden bidi character gets the one WARNING line (code points only) before it is sent', async () => {
    const end = await fakeEndpoint(200, { type: 'routine_fire', claude_code_session_id: 'session_2' });
    const RLO = String.fromCodePoint(0x202e);
    const p = project([o('A', { mission: `Mission for A ${RLO}.` })], routine(end.url));
    const r = await p.runAsync(['cloud', 'send', 'A'], LOOP);
    await end.close();
    expect(r.code).toBe(0);
    expect(r.error).toMatch(/^WARNING: A: the mission has invisible or control characters: U\+202E \(bidi, line 1\)\./m);
    expect(r.error).not.toContain(RLO);
    expect(r.out).not.toContain('WARNING');
  }, 60_000);

  it('a refusal puts the task back; an unclear answer keeps it and does not fire again', async () => {
    const refused = await fakeEndpoint(429, { error: { message: 'slow down' } }, { 'retry-after': '90' });
    const p = project([o('A')], routine(refused.url));
    const r = await p.runAsync(['cloud', 'send', 'A'], LOOP);
    await refused.close();
    expect(r.code).toBe(1);
    expect(`${r.out}${r.error}`).toContain('90');
    expect(p.task('A').status).toBe('waiting');
    expect(refused.calls.length).toBe(1);

    const broken = await fakeEndpoint(500, 'oops');
    const q = project([o('A')], routine(broken.url));
    const u = await q.runAsync(['cloud', 'send', 'A'], LOOP);
    await broken.close();
    expect(u.code).toBe(1);
    expect(broken.calls.length).toBe(1);
    expect(q.task('A').status).toBe('picked');
    expect(`${u.out}${u.error}`).toMatch(/claude\.ai\/code/);
    expect(`${u.out}${u.error}`).toContain('cloud cancel A');
  }, 60_000);

  it('obeys the pause, the session limit, unpushed work and the size limit before anything is sent', async () => {
    const end = await fakeEndpoint(200, {});
    const paused = project([o('A')], routine(end.url));
    pause(paused.folder);
    expect((await paused.runAsync(['cloud', 'send', 'A'], LOOP)).code).toBe(12);

    const full = project([o('A'), o('B')], routine(end.url, { maxSessions: 1 }));
    full.run('cloud', 'start', 'A');
    const f = await full.runAsync(['cloud', 'send', 'B'], LOOP);
    expect(f.code).toBe(1);
    expect(f.error).toMatch(/at most 1/);
    expect(full.task('B').status).toBe('waiting');

    const big = project([o('A', { mission: 'x'.repeat(F.FIRE_TEXT_MAX + 10) })], routine(end.url));
    const b = await big.runAsync(['cloud', 'send', 'A'], LOOP);
    expect(b.code).toBe(1);
    expect(b.error).toMatch(/65536|65,536/);
    expect(big.task('A').status).toBe('waiting');

    const ahead = project([o('A')], routine(end.url));
    fs.writeFileSync(path.join(ahead.repo, 'other.txt'), 'x\n');
    ahead.g(['add', '--', 'other.txt']);
    ahead.g(['commit', '-q', '-m', 'not pushed']);
    const n = await ahead.runAsync(['cloud', 'send', 'A'], LOOP);
    expect(n.code).toBe(1);
    expect(n.error).toMatch(/not pushed/);

    await end.close();
    expect(end.calls.length).toBe(0);
  }, 120_000);

  // PLUGIN-DECIDE-2 (reviewer#2:M1), e2e-ok: the state after a failed launch is what the real command stores, and only
  // this file sends to the cloud. The launchers are one-line programs, no session starts.
  it('through a picked plugin that fails for certain: the new task waits again, with the mark that a launcher ran', async () => {
    const hooks = { 'after.merge': [{ cmd: ['node', '.ravenseat/hooks/mine/index.mjs'] }] };
    const p = project([o('A'), o('B')], { hooks, pluginDecides: { launch: 'mine' } });
    const dir = path.join(p.repo, '.ravenseat', 'hooks', 'mine');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.mjs'], events: ['after.merge'], needs: ['decide'] }));
    fs.writeFileSync(path.join(dir, 'index.mjs'), 'console.error("no room today");\nprocess.exit(4);\n');
    const r = await p.runAsync(['cloud', 'send', 'A', 'B']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('the plugin mine exited 4: no room today');
    expect(r.error).toContain('A, B wait again');
    expect(r.error).not.toMatch(/HTTP|endpoint|unclear/);
    for (const id of ['A', 'B']) {
      expect(p.task(id)).toMatchObject({ status: 'waiting', launcher_started: { mode: 'cloud' } });
      expect(p.task(id)).not.toHaveProperty('cloud');
    }
    // A program that is not there never ran: back to waiting too, and no mark.
    const q = project([o('A')], { tracks: { launch: ['no-such-program-here'] } });
    expect((await q.runAsync(['cloud', 'send', 'A'])).error).toContain('A wait again');
    expect(q.task('A').status).toBe('waiting');
    expect(q.task('A')).not.toHaveProperty('launcher_started');
  }, 60_000);

  it('through a launcher that times out: the task stays in the cloud, since a session may have started; a started one has the mark too', async () => {
    const node = (code: string) => [process.execPath, '-e', code];
    const p = project([o('A')], { tracks: { launch: node('setTimeout(() => {}, 60000)'), launchTimeoutSec: 1 } });
    const r = await p.runAsync(['cloud', 'send', 'A']);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/unclear .*timed out after 1 s.* a session may have started/);
    expect(r.error).toContain('cloud cancel A');
    expect(p.task('A')).toMatchObject({ status: 'picked', picked_by: 'cloud', launcher_started: { mode: 'cloud' } });
    // No session was found: cancel puts it back, and the mark stays.
    expect(p.run('cloud', 'cancel', 'A').code).toBe(0);
    expect(p.task('A')).toMatchObject({ status: 'waiting', launcher_started: { mode: 'cloud' } });

    // The mark is in the queue file while the launcher runs: a queue process that is killed then leaves the task held.
    const q = project([o('A')]);
    const copy = ['queue.json', 'seen.json'].map((f) => JSON.stringify(path.join(q.folder, f))).join(', ');
    fs.writeFileSync(q.configFile, JSON.stringify({ features: { cloud: true }, tracks: { launch: node(`require("fs").copyFileSync(${copy}); console.log(JSON.stringify({ sessionId: "s1" }))`) } }));
    expect((await q.runAsync(['cloud', 'send', 'A'])).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(q.folder, 'seen.json'), 'utf8')).tasks[0]).toMatchObject({ id: 'A', launcher_started: { mode: 'cloud' } });
    expect(q.task('A')).toMatchObject({ status: 'picked', cloud: { execution: 's1' }, launcher_started: { mode: 'cloud' } });
  }, 60_000);
});

describe('turning cloud on, and the checklist', () => {
  it('cloud on writes features.cloud and keeps the rest; setup works while it is off', () => {
    const p = project([o('A')], { features: { cloud: false }, maxConcurrent: 2 });
    expect(p.run('cloud').out).toMatch(/Cloud is off/);
    const s = p.run('cloud', 'setup');
    expect(s.code).toBe(0);
    expect(s.out).toMatch(/github\.com\/apps\/claude/);
    expect(s.out).not.toMatch(/credit/i);
    expect(p.run('cloud', 'on').code).toBe(0);
    const c = JSON.parse(fs.readFileSync(p.configFile, 'utf8'));
    expect(c.features.cloud).toBe(true);
    expect(c.maxConcurrent).toBe(2);
    expect(p.run('cloud').out).toMatch(/Cloud sessions/);
    expect(p.run('cloud', 'off').code).toBe(0);
    expect(JSON.parse(fs.readFileSync(p.configFile, 'utf8')).features.cloud).toBe(false);
  }, 60_000);

  it('doctor shows the rows while cloud is on, none while it is off, and knows the section', () => {
    const p = project([o('A')], { cloud: { maxSessions: 2, oops: 1 } });
    const j = JSON.parse(p.run('doctor', '--json', '--all').out) as { checks: { name: string; status: string; message: string }[] };
    const cloudRows = j.checks.filter((c) => c.name.startsWith('cloud'));
    expect(cloudRows.length).toBeGreaterThan(0);
    expect(cloudRows.some((c) => c.status === 'WARN' && /upload/.test(c.message))).toBe(true);
    expect(j.checks.some((c) => /cloud\.oops/.test(c.message))).toBe(true);

    const off = project([o('A')], { features: { cloud: false } });
    const k = JSON.parse(off.run('doctor', '--json', '--all').out) as { checks: { name: string }[] };
    expect(k.checks.filter((c) => c.name.startsWith('cloud'))).toEqual([]);
  }, 120_000);
});
