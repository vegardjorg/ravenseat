/* e2e-ok: runs queue.mjs set done, cost and info in a temporary folder (the CLI call sites of CLW-4) */
// =============================================================
// costNotMeasuredCli.test.ts: one smoke test of the CLI paths for a task run in a client that reports no token use
// (CLW-4): `set <id> done` stores no cost and says not measured, `cost` leaves it out of the figures and lists it, and
// `info` says not measured. The logic itself is tested in costNotMeasured.test.ts (no process there).
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ORCHESTRATOR = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');

describe('queue.mjs set done, cost and info for an unmeasured client task', () => {
  it('never shows or stores $0 for a Codex task, and keeps it out of the per-class figures', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-notmeasured-'));
    try {
      const now = Date.now();
      const iso = (min: number) => new Date(now - min * 60_000).toISOString();
      const base = { domain: 'a', class: 'K', status: 'review', started: iso(120), delivered: iso(30), mission: 'm' };
      fs.writeFileSync(
        path.join(folder, 'queue.json'),
        JSON.stringify({
          resolved: [],
          projects: {},
          tasks: [
            { id: 'X-1', title: 'x', ...base },
            // An older run stored $0 for the hand-run Codex task.
            { id: 'CX-1', title: 'cx', client: 'codex', ...base, cost: { usd: 0, agents: [], turns: 0, tokens: { sum: 0 } } },
          ],
        }),
      );
      const configFile = path.join(folder, 'queue.config.json');
      fs.writeFileSync(configFile, '{}');
      const log = path.join(folder, 'times.jsonl');
      const row = (agent: string, track: string) =>
        JSON.stringify({
          event: 'done',
          cumulative: true,
          wave: 'w',
          model: 'claude-opus-5-5',
          time: iso(40),
          agent_id: agent,
          agent_type: 'track',
          track,
          modelTurns: 4,
          tokens: { input: 0, output: 20_000, cache_read: 0, cache_written: 0 },
        });
      fs.writeFileSync(log, `${row('own1', 'X-1')}\n${row('cx1', 'CX-1')}\n`);
      // Hermetic (redteam/hermeticEnv.test.ts): the parent's GIT_*, QUEUE_* and RAVENSEAT_* never reach the child.
      const env: NodeJS.ProcessEnv = {};
      for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) env[k] = v;
      Object.assign(env, {
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_ROOT: folder,
        QUEUE_GIT: folder,
        QUEUE_TIME_LOG: log,
        QUEUE_TRANSCRIPTS: path.join(folder, 'no-transcripts'),
      });
      const run = (...args: string[]) => {
        const r = spawnSync(process.execPath, [path.join(ORCHESTRATOR, 'queue.mjs'), ...args], { encoding: 'utf8', env });
        return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
      };

      const setCx = run('set', 'CX-1', 'done');
      expect(setCx.code, setCx.error).toBe(0);
      expect(setCx.out).toContain('Cost CX-1: not measured (client codex reports no token use)');
      expect(setCx.out).not.toMatch(/Cost CX-1: \$/);
      const setX = run('set', 'X-1', 'done');
      expect(setX.code, setX.error).toBe(0);
      expect(setX.out).toMatch(/Cost X-1: \$\d/);
      const stored = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks;
      expect(stored.find((o: { id: string }) => o.id === 'CX-1').cost).toBeUndefined();
      expect(stored.find((o: { id: string }) => o.id === 'X-1').cost.usd).toBeGreaterThan(0);

      const cost = run('cost');
      expect(cost.code, cost.error).toBe(0);
      expect(cost.out).toContain('Not measured: 1 task(s) ran in a client that reports no token use (codex 1)');
      expect(cost.out).toMatch(/Cost per task \(1 finished/);
      expect(cost.out).toMatch(/CX-1\s+K\s+not measured/);

      const info = run('info', 'CX-1');
      expect(info.code, info.error).toBe(0);
      expect(info.out).toContain('cost: not measured (client codex reports no token use)');
      expect(run('info', 'CX-1', '--field', 'cost.usd').out.trim()).toBe('not measured');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
