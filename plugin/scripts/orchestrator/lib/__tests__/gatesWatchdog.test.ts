// GATE-WD: the no-progress watchdog in gates.mjs (gates.noProgressMin). A step that prints once and then hangs is
// stopped after the limit and said as STALLED (not completed, never RED), and the run ends long before its time budget;
// a step that keeps printing runs to its end. The minute is shortened with QUEUE_GATE_MINUTE_MS, as the progress lines are.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const GATES = path.join(__dirname, '..', '..', 'gates.mjs');
const MINUTE_MS = 1000;

describe('gates.mjs no-progress watchdog', () => {
  const temporary: string[] = [];
  afterEach(() => {
    for (const f of temporary.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });

  /** A repo with one commit, a fixture script per step, and a quick gate list that runs them. */
  function run(steps: Record<string, string>, { noProgressMin = 2 }: { noProgressMin?: number } = {}) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-watchdog-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', env: cleanEnv() });
    g('init', '-q', '-b', 'develop');
    fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
    g('add', '--', 'README.md');
    g('commit', '-q', '-m', 'start');
    const quick = Object.entries(steps).map(([name, body]) => {
      const file = path.join(folder, `${name}.js`);
      fs.writeFileSync(file, body);
      return `node "${file}"`;
    });
    const log = path.join(folder, 'times.jsonl');
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ gates: { quick, noProgressMin, flakyRerun: false } }));
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [GATES, '--quick', '--cwd', repo, '--timeout-sec', '60'], {
      encoding: 'utf8',
      env: cleanEnv({
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_ROOT: repo,
        QUEUE_GIT: repo,
        QUEUE_TIME_LOG: log,
        QUEUE_GATE_MINUTE_MS: String(MINUTE_MS),
      }),
      timeout: 90_000,
    });
    const rows = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    return { ...r, ms: Date.now() - t0, row: rows.filter((x) => x.event === 'gate').pop(), out: `${r.stdout}${r.stderr}` };
  }

  it('stops a step that prints once and then hangs, says STALLED (not RED) and names the last test file', () => {
    const r = run(
      {
        hang: "console.log(' \\u2713 src/lib/__tests__/slow.test.ts (3 tests) 12ms'); setTimeout(() => {}, 40000);",
        after: "console.log('should not start');",
      },
      { noProgressMin: 2 },
    );
    // Stopped after about 2 s of silence, far below the 40 s the step would hang and the 60 s budget.
    expect(r.ms, r.out).toBeLessThan(25_000);
    expect(r.out).toMatch(/hang\.js" +STALLED \d+ s: no output for 2 min \(gates\.noProgressMin\)/);
    expect(r.out).toContain('last test file seen: src/lib/__tests__/slow.test.ts');
    expect(r.out).toMatch(/^STALLED: .*hang\.js" stalled .*1 not started after it; not completed, the slot was freed/m);
    expect(r.out).not.toMatch(/hang\.js" +RED/);
    expect(r.out).not.toContain('should not start');
    expect(r.out).not.toMatch(/^RED:/m);
    expect(r.status).not.toBe(0);
    expect(r.row?.timed_out ?? r.row?.timedOut).toBe(true);
  }, 60_000);

  it('lets a step that keeps printing run to its end, past the no-progress limit', () => {
    const r = run(
      {
        busy:
          "let n = 0; const t = setInterval(() => { console.log(' \\u2713 a' + n + '.test.ts'); if (++n >= 30) { clearInterval(t); process.exit(0); } }, 200);",
      },
      { noProgressMin: 3 },
    );
    // About 6 s of output, a line every 0.2 s, against a 3 s limit: longer than the limit, never stopped.
    expect(r.out).not.toContain('STALLED');
    expect(r.out).toMatch(/busy\.js" +GREEN/);
    expect(r.out).toContain('ALL GREEN');
    expect(r.status, r.out).toBe(0);
  }, 60_000);

  it('gates.noProgressMin 0 turns the watchdog off', () => {
    const r = run({ quiet: 'setTimeout(() => process.exit(0), 2500);' }, { noProgressMin: 0 });
    expect(r.out).not.toContain('STALLED');
    expect(r.status, r.out).toBe(0);
  }, 60_000);
});
