// =============================================================
// heavyNowFlow.test.ts: TOKEN-16 smoke runs of `ravenseat heavy --now` with real processes.
//
// Locks (the acceptance of TOKEN-16): a targeted run with one failure (the installed vitest on a fixture test in a temp
// folder) prints the trimmed digest and keeps its exit code; it takes no machine slot: with every slot of the normal and
// the fast lane held by a live process it still starts at once, never waits, and leaves no slot of its own. --now on a
// line that is not a targeted run is refused with exit 2 and runs nothing. Each run has its own temp project and queue
// root, never the machine's real queue. The pure rules are in lib/__tests__/heavyNow.test.ts.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const VITEST = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

function project() {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-now-')));
  temporary.push(folder);
  const data = path.join(folder, 'data');
  fs.mkdirSync(data);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const queueRoot = path.join(folder, 'gate-queue');
  // Every slot of both lanes is held by this live process: a run that took a slot would wait.
  const holder = { pid: process.pid, project: 'other', kind: 'full', started: new Date().toISOString(), beatSec: 30, staleSec: 300 };
  for (const dir of [path.join(queueRoot, 'slot-0'), path.join(queueRoot, 'fast', 'slot-0')]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'holder.json'), JSON.stringify(holder));
  }
  // The child vitest must not think it runs inside this vitest; NO_COLOR is removed so the colours of a real run stay.
  const { NO_COLOR: _noColor, ...base } = process.env;
  const env: Record<string, string | undefined> = {
    ...base,
    FORCE_COLOR: '1', CI: '', VITEST: '', VITEST_MODE: '', VITEST_POOL_ID: '', VITEST_WORKER_ID: '', NODE_OPTIONS: '',
    QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
    QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: queueRoot,
  };
  delete env.QUEUE_GIT;
  const heavy = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, 'heavy', ...args], { encoding: 'utf8', env, cwd: folder, timeout: 90_000 });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  return { folder, queueRoot, heavy };
}

describe('ravenseat heavy --now (TOKEN-16)', () => {
  it('a targeted run with one failure prints the trimmed digest, keeps exit 1 and takes no slot', () => {
    const p = project();
    const passing = Array.from({ length: 20 }, (_, i) => `  it('passes ${i}', () => { expect(${i}).toBe(${i}); });`);
    fs.writeFileSync(
      path.join(p.folder, 'one.test.js'),
      ["describe('math', () => {", ...passing, "  it('adds wrong', () => { expect(2 + 2).toBe(5); });", '});', ''].join('\n'),
    );
    const t0 = Date.now();
    const r = p.heavy('--now', '--', 'node', VITEST, 'run', '--globals', 'one.test.js');
    expect(r.code).toBe(1);
    expect(r.err).toContain('NO SLOT: a targeted run');
    expect(r.err).not.toMatch(/GATE QUEUE: waiting|FAST LANE/);
    expect(r.out).toContain('FAIL  one.test.js > math > adds wrong');
    expect(r.out).toContain('expected 4 to be 5');
    expect(r.out).toMatch(/ravenseat heavy: command exit 1; .*1 failed \| 20 passed \(21\).*full log: /);
    expect(r.out).not.toContain('passes 3');
    expect(r.out).not.toMatch(/\u001b\[/);
    // The holders are untouched and no other slot was made.
    expect(fs.readdirSync(p.queueRoot).sort()).toEqual(['fast', 'slot-0']);
    expect(fs.readdirSync(path.join(p.queueRoot, 'fast'))).toEqual(['slot-0']);
    expect(JSON.parse(fs.readFileSync(path.join(p.queueRoot, 'slot-0', 'holder.json'), 'utf8')).project).toBe('other');
    expect(Date.now() - t0).toBeLessThan(80_000);
  }, 100_000);

  it('--now on a line that is not a targeted run is refused with exit 2 and runs nothing', () => {
    const p = project();
    const marker = path.join(p.folder, 'ran.txt');
    const r = p.heavy('--now', '--', 'node', '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/ravenseat heavy --now: only a targeted vitest run .* nothing ran/);
    expect(fs.existsSync(marker)).toBe(false);
  });
});
