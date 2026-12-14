// =============================================================
// pulseHoldEdit.test.ts: PULSE-HOLD-2 end to end (against a seeded queue in a temporary folder, never the real queue):
// show marks a held task [HELD] with the reason, and edit --unhold or a set by hand clears the owner's hold.
// The selection logic itself is unit tested in lib/__tests__/pulseHoldSelect.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const OLD_ISO = new Date(Date.now() - 3 * 3600_000).toISOString();

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  content_min: 30,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  added_by: 'owner',
  added_at: OLD_ISO,
  ...extra,
});

function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-hold-'));
  temporary.push(folder);
  const { file: queueFile } = seedQueue(folder, {
    tasks: [task('H-1'), task('H-2', { status: 'review', branch: 'queue/H-2', started: OLD_ISO, migr_block: null })],
    projects: {},
    now: OLD_ISO,
    extra: { limits: {}, next_migr: 3600 },
  });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  const holdOf = (id: string) => JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks.find((t: { id: string }) => t.id === id)?.hold;
  return { run, holdOf };
}

describe('PULSE-HOLD-2: show marks a hold; edit --unhold and set clear it', () => {
  it('show says [HELD] and why; edit --unhold clears it; a set by hand clears it too', () => {
    const p = project();
    expect(p.run('pulse-check', '--hold', 'H-1', '--reason', 'the owner looks').code).toBe(0);
    expect(p.run('pulse-check', '--hold', 'H-2', '--reason', 'the owner reads it').code).toBe(0);
    const show = p.run('show');
    expect(show.out).toMatch(/H-2 .*\[HELD\] Task H-2/);
    expect(show.out).toMatch(/HELD by the owner \(not started\): H-1 \(the owner looks\)/);
    const full = p.run('show', '--full');
    expect(full.out).toMatch(/H-1 .*\[HELD\] Task H-1/);
    expect(full.out).toMatch(/HELD by the owner: the owner looks/);
    expect(full.out).toMatch(/H-2 .*\[HELD\] Task H-2/);

    // edit sets no hold, only clears one.
    expect(p.run('edit', 'H-1', '--json', '{"hold":{"reason":"x"}}').code).not.toBe(0);
    const e = p.run('edit', 'H-1', '--unhold');
    expect(e.code, e.err).toBe(0);
    expect(p.holdOf('H-1')).toBeUndefined();

    const s = p.run('set', 'H-2', 'waiting');
    expect(s.code, s.err).toBe(0);
    expect(s.out).toMatch(/H-2: the owner's hold is cleared \(the owner reads it\)/);
    expect(p.holdOf('H-2')).toBeUndefined();
  });
});
