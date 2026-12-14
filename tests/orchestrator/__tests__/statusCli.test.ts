// =============================================================
// statusCli.test.ts: TOKEN-6 smoke test of `ravenseat status` (queue.mjs -> cli/status.mjs) against a temp project with a
// held gate slot, a queued waiter, a finished receive run and a running task. The shaping rules are unit tested in
// lib/__tests__/statusView.test.ts; this only checks that the command reads the queue's own folders and prints them.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { seedQueue } from './helpers/seedQueue';

const QUEUE = path.join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'status-cli-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const data = path.join(root, 'q');
const gq = path.join(root, 'gq');
const started = new Date(Date.now() - 65_000).toISOString();
fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
seedQueue(data, { projects: {}, tasks: [{ id: 'CTX-1', title: 'context', domain: 'queue', mission: 'a running track', status: 'running', class: 'K', started }] });
fs.writeFileSync(path.join(data, 'runs', 'receive-abc.json'), JSON.stringify({ id: 'receive-abc', command: 'receive', args: ['CTX-1'], startedAt: started }));
fs.writeFileSync(path.join(data, 'runs', 'receive-abc.done.json'), JSON.stringify({ exit: 0 }));
fs.mkdirSync(path.join(gq, 'slot-0'), { recursive: true });
// The test process's own pid: alive while the command runs, so the slot is not stale.
fs.writeFileSync(path.join(gq, 'slot-0', 'holder.json'), JSON.stringify({ pid: process.pid, started, project: 'demo', kind: 'quick', track: 'CTX-1' }));
fs.writeFileSync(path.join(gq, 'slot-0', 'progress.json'), JSON.stringify({ command: 'npx vitest run a.test.ts b.test.ts', commandAt: started }));
fs.mkdirSync(path.join(gq, 'waiting'), { recursive: true });
fs.writeFileSync(path.join(gq, 'waiting', `${process.pid}-1.json`), JSON.stringify({ pid: process.pid, arrived: started, project: 'demo', kind: 'full', track: 'FF-1', class: 'track' }));

const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(e)) if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k)) delete e[k];
  return { ...e, QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(root, 'times.jsonl'), QUEUE_GATE_QUEUE_DIR: gq };
};
const run = (args: string[]) => spawnSync(process.execPath, [QUEUE, 'status', ...args], { env: env(), encoding: 'utf8', timeout: 60_000 });

describe('ravenseat status (queue.mjs against a temp project)', () => {
  it('prints the gates, the runs and the agents from the queue folders', () => {
    const r = run([]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/GATES 1 running, 1 waiting/);
    expect(r.stdout).toMatch(/CTX-1\s+quick\s+2 files {2}01:0\d {2}slot 1 {2}planned quick, running targeted/);
    expect(r.stdout).toMatch(/FF-1\s+QUEUED .*position 1 {2}planned full/);
    expect(r.stdout).toMatch(/receive-abc {2}receive CTX-1 {2}finished exit 0, output unread .*Next: .* receive --wait receive-abc/);
    expect(r.stdout).toMatch(/AGENTS 1 active/);
    expect(r.stdout).toMatch(/CTX-1 {2}running {2}K .*runs quick gates in slot 1/);
  });

  it('--gates --json gives only the gate part as one object', () => {
    const r = run(['--gates', '--json']);
    expect(r.status, r.stderr).toBe(0);
    const o = JSON.parse(r.stdout);
    expect(Object.keys(o).sort()).toEqual(['at', 'gates']);
    expect(o.gates.rows[0]).toMatchObject({ track: 'CTX-1', files: 2, actual: 'targeted' });
  });
});
