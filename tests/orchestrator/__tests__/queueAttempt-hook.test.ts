// =============================================================
// queueAttempt-hook.test.ts: running from the hook row, the takeover warning and add on a protected path, split from
// queueAttempt.test.ts (TEST-SPLIT-1).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  SCRIPTS,
  project,
  registerTempCleanup,
  startPayload,
  task,
} from './helpers/queueAttemptProject';

registerTempCleanup();

describe('running, from the hook row', () => {
  it('the hook row turns reserved into running when the queue next reads it, and the hook leaves queue.json alone', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    const before = fs.readFileSync(p.file, 'utf8');
    const statBefore = fs.statSync(p.file).mtimeMs;
    const h = p.hook('SubagentStart', startPayload('agent1', p.transcript('agent1', 'A')));
    expect(h.status).toBe(0);
    expect(fs.readFileSync(p.file, 'utf8')).toBe(before);
    expect(fs.statSync(p.file).mtimeMs).toBe(statBefore);
    const list = p.run(['attempt', 'list', 'A']);
    expect(list.code, list.error).toBe(0);
    expect(list.out).toMatch(/a1\s+running/);
    expect(p.find('A').attempts![0]).toMatchObject({ state: 'running', session_id: 'agent1' });
    expect(p.find('A').attempts![0].started).toBeTruthy();
  });

  it('the hook does not wait for the queue lock either', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    const lock = path.join(p.folder, '.lockState');
    fs.mkdirSync(lock); // somebody holds the lock
    const before = fs.readFileSync(p.file, 'utf8');
    const t0 = Date.now();
    const h = p.hook('SubagentStart', startPayload('agent1', p.transcript('agent1', 'A')));
    expect(h.status).toBe(0);
    expect(Date.now() - t0).toBeLessThan(10_000); // withLock would have waited 15 s
    expect(fs.readFileSync(p.file, 'utf8')).toBe(before);
    expect(fs.readFileSync(p.timeLog, 'utf8')).toContain('"track":"A"');
    fs.rmdirSync(lock);
  });

  it('a start row without a label gets it from the transcript the agent has written since', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    // The hook fired before the transcript existed: the row's label is the agent id.
    p.hook('SubagentStart', startPayload('agent1', null));
    const row = fs.readFileSync(p.timeLog, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)).find((x) => x.agent_id === 'agent1');
    expect(row.track).not.toBe('A');
    expect(p.run(['attempt', 'list', 'A']).out).toMatch(/a1\s+expired|a1\s+reserved/);
    p.transcript('agent1', 'A');
    expect(p.run(['attempt', 'list', 'A']).out).toMatch(/a1\s+running/);
  });

  it('a reviewer with the task as its label does not count', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    const t = p.transcript('rev1', 'A');
    p.hook('SubagentStart', { agent_id: 'rev1', agent_type: 'ravenseat:reviewer', agent_transcript_path: t });
    expect(p.run(['attempt', 'list', 'A']).out).toMatch(/a1\s+reserved/);
  });

  it('running blocks a new attempt until it is closed, without writing any round files', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.hook('SubagentStart', startPayload('agent1', p.transcript('agent1', 'A')));
    const blocked = p.run(['resume', 'A', '--reason', 'context']);
    expect(blocked.code).toBe(1);
    expect(blocked.error).toMatch(/a1 is running/);
    expect(blocked.error).toMatch(/attempt close A --outcome/);
    expect(fs.existsSync(path.join(p.scratch, 'prompt-A-r1.md'))).toBe(false);
    expect(p.find('A').resumed).toBeUndefined();
    // fill --ids on the running task says the same, and nothing changes.
    const again = p.run(['fill', '--ids', 'A']);
    expect(again.code).toBe(1);
    expect(again.error).toMatch(/a1 is running/);
    const closed = p.run(['attempt', 'close', 'A', '--outcome', 'interrupted']);
    expect(closed.code, closed.error).toBe(0);
    expect(p.find('A').attempts![0]).toMatchObject({ state: 'ended', outcome: 'interrupted' });
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.round])).toEqual([
      ['a1', 'ended', 0],
      ['a2', 'reserved', 1],
    ]);
  });

  it('the stop row ends the attempt, so a continuation after PARTIAL works as it does today', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const t = p.transcript('agent1', 'A');
    p.hook('SubagentStart', startPayload('agent1', t));
    p.hook('SubagentStop', startPayload('agent1', t));
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts![0]).toMatchObject({ state: 'ended', outcome: 'stopped' });
  });

  it('a waiting task with a running attempt: start refuses, and fill skips it and starts the rest', () => {
    const p = project([task('A'), task('B')]);
    p.run(['start', 'A']);
    p.hook('SubagentStart', startPayload('agent1', p.transcript('agent1', 'A')));
    p.run(['set', 'A', 'waiting']);
    const started = p.run(['start', 'A', '--force']);
    expect(started.code).toBe(1);
    expect(started.error).toMatch(/a1 is running/);
    expect(p.find('A').status).toBe('waiting');
    const r = p.run(['fill']);
    expect(r.code, r.error).toBe(0);
    expect(r.error).toMatch(/A: .*a1 is running/);
    expect(p.find('A').status).toBe('waiting');
    expect(p.find('B').status).toBe('running');
  });
});

describe('ravenseat takeover: the warning about another orchestrator', () => {
  const takeover = (p: ReturnType<typeof project>) =>
    JSON.parse(
      spawnSync(process.execPath, [path.join(SCRIPTS, 'queue-takeover.mjs'), '--json'], { encoding: 'utf8', env: p.env, cwd: p.folder }).stdout,
    );

  it('a queue that was only just changed: no warning; a running task or a cursor: the warning', () => {
    const p = project([task('A'), task('B')]);
    expect(p.run(['add', '--json', JSON.stringify(task('C'))]).code).toBe(0);
    expect(takeover(p).possible_live_orchestrator).toBe(false);
    expect(p.run(['orchestrator', 'pulse', '--session', 'one']).code).toBe(0);
    expect(takeover(p).possible_live_orchestrator).toBe(true);
    const q = project([task('A')]);
    expect(q.run(['start', 'A']).code).toBe(0);
    expect(takeover(q).possible_live_orchestrator).toBe(true);
  });
  it('a cursor whose time ran out, after someone ran ravenseat set: no warning (test round 2: M10)', () => {
    const p = project([task('A'), task('B')]);
    const old = new Date(Date.now() - 5 * 3_600_000).toISOString();
    fs.writeFileSync(path.join(p.folder, 'orchestrator.json'), JSON.stringify({ session: 'gone', updated: old, event: 'pulse' }));
    expect(p.run(['set', 'A', 'cancelled']).code).toBe(0);
    expect(takeover(p).possible_live_orchestrator).toBe(false);
  });
});

describe('ravenseat add: owning a protected path', () => {
  it('warns and still adds; an ordinary file gives no warning', () => {
    const p = project([task('A')]);
    const r = p.run(['add', '--json', JSON.stringify({ ...task('B'), owned_files: ['.claude/settings.json'] })]);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/^WARNING: B: \d+ warnings: .*owns the protected path/m);
    expect(p.run(['add', '--warnings', 'B']).out).toContain('WARNING: B owns the protected path .claude/settings.json');
    expect(p.find('B')).toBeTruthy();
    const plain = p.run(['add', '--json', JSON.stringify({ ...task('C'), owned_files: ['src/c.ts'] })]);
    expect(plain.out).not.toContain('protected path');
  });
});
