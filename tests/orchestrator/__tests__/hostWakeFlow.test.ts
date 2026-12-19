// =============================================================
// hostWakeFlow.test.ts: HN-5 end to end. `ravenseat wait` and `ravenseat rescue` print the running host's text from
// its adapter (wakeLines, scheduleLines; the host is RAVENSEAT_HOST here), and the Claude host's output is as before.
// Two smoke runs per command through queue.mjs in a temp queue; the adapter text itself is locked in
// lib/__tests__/hostWakeSchedule.test.ts.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});

const setup = (host: string | null) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hn5-'));
  temps.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  seedQueue(folder, { extra: { changelog: [] } });
  // Hermetic: the child never sees this run's GIT_* or RAVENSEAT_* variables, only the host under test.
  const parent = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|RAVENSEAT_|QUEUE_)/.test(k)));
  const env: NodeJS.ProcessEnv = {
    ...parent,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: path.join(root, 'no-config.json'),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
    ...(host ? { RAVENSEAT_HOST: host } : {}),
  };
  return { root, env };
};

const run = (root: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [QUEUE_MJS, ...args], { cwd: root, env });
    let out = '';
    p.stdout!.on('data', (d) => (out += String(d)));
    p.stderr!.on('data', (d) => (out += String(d)));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out }));
  });

describe('HN-5: wait and rescue print the host adapter text', () => {
  it('wait: a Codex host gets its adapter wake line; the Claude host prints no wake line (as before)', async () => {
    const short = ['wait', '--debounce', '0', '--timeout', String(1 / 3600), '--check-min', '0'];
    const codex = setup('codex');
    const c = await run(codex.root, codex.env, ...short);
    expect(c.out).toContain('Waiting for the owner');
    expect(c.out).toContain('Wakeup: unknown for a Codex host');
    const claude = setup(null);
    const d = await run(claude.root, claude.env, ...short);
    expect(d.out).toContain('Waiting for the owner');
    expect(d.out).not.toContain('Wakeup');
  }, 60_000);

  it('rescue on/off: an Antigravity host gets the schedule tool, the Claude host the /loop and CronDelete lines', async () => {
    const ag = setup('antigravity');
    const on = await run(ag.root, ag.env, 'rescue', 'on', '--hours', '1');
    expect(on.code).toBe(0);
    expect(on.out).toContain('with the schedule tool');
    expect(on.out).not.toContain('CronCreate');
    const off = await run(ag.root, ag.env, 'rescue', 'off');
    expect(off.out).toContain('Stop it now: cancel the schedule in Antigravity');
    const claude = setup(null);
    const con = await run(claude.root, claude.env, 'rescue', 'on', '--hours', '1');
    expect(con.out).toContain("Start it in the orchestrator session with Claude Code's /loop:");
    const coff = await run(claude.root, claude.env, 'rescue', 'off');
    expect(coff.out).toContain('Stop it now: CronDelete the job (CronList shows its id), or end the /loop.');
  }, 60_000);
});
