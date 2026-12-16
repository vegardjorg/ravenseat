// cleanupSweepHooks.e2e.test.ts: the pulse and doctor hooks of cli/cleanupSweep.mjs (pulseSweep, doctorRow) on a
// temporary data folder, with a ctx passed in so nothing reads the real repo or queue. The sweep's branch rule runs
// git, which is why this is an e2e file (CLEANUP-1 review: no test called them).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pulseSweep, doctorRow, MARKER } from '../../../../plugin/scripts/orchestrator/cli/cleanupSweep.mjs';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A data folder with one gate log older than 7 days, and a ctx whose queue cannot be read (no worktree is touched). */
function world() {
  const main = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-sweep-hooks-'));
  made.push(main);
  const folder = path.join(main, 'data');
  const logs = path.join(folder, 'gate-logs');
  fs.mkdirSync(logs, { recursive: true });
  const old = path.join(logs, '20261201T100000Z-1-1.log');
  fs.writeFileSync(old, 'x');
  const t = new Date(Date.now() - 8 * 86_400_000);
  fs.utimesSync(old, t, t);
  const ctx = { main, folder, base: 'main', prefix: 'queue/', tasks: null, now: Date.now(), minAgeHours: 3, queueInMain: true };
  return { ctx, old, folder };
}

describe('pulseSweep and doctorRow', () => {
  it('under the test runner without QUEUE_CLEANUP_SWEEP=on neither sweeps', () => {
    const w = world();
    expect(pulseSweep({ ctx: w.ctx, env: { VITEST: 'true' } })).toEqual([]);
    expect(doctorRow({ ctx: w.ctx, env: { VITEST: 'true' } })).toBeNull();
    expect(fs.existsSync(w.old)).toBe(true);
  });

  it('doctorRow names what would go and removes nothing; pulseSweep removes it, says so, and is throttled after', () => {
    const w = world();
    const env = { VITEST: 'true', QUEUE_CLEANUP_SWEEP: 'on' };
    const row = doctorRow({ ctx: w.ctx, env, cli: 'rs' });
    expect(row?.message).toMatch(/would remove .*gate-logs 1/);
    expect(row?.fix).toMatch(/^rs cleanup-worktree --sweep/);
    expect(fs.existsSync(w.old)).toBe(true);
    const lines = pulseSweep({ ctx: w.ctx, env });
    expect(lines.join('\n')).toMatch(/CLEANUP: removed .*gate-logs 1/);
    expect(fs.existsSync(w.old)).toBe(false);
    expect(fs.existsSync(path.join(w.folder, MARKER))).toBe(true);
    expect(pulseSweep({ ctx: w.ctx, env })).toEqual([]);
  });
});
