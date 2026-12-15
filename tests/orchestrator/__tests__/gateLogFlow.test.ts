// =============================================================
// gateLogFlow.test.ts: DEVTEST-LOG-1, a gate run keeps each command's full output by default, with the real gates.mjs.
//
// Owner 12.12: a full gate went red with exit 1 and 0 failed tests, and its output was lost (only --log kept it). Locks:
// without --log, every command's full output goes to <dataFolder>/gate-logs/<run id>-<n>.log; the red closing line and
// the time log row (`log_files`) name the file of the red command; a green run's row names none; --log keeps working
// beside it; the precheck names its red check's file too.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const GATES = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'gates.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

// Hermetic (HE-1): a child this test starts never inherits the parent's GIT_*, HOME or RAVENSEAT_* (a gate run sets them).
const hermeticEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return env;
};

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

/** Prints a long output and ends with the exit code it is given, as a test runner red without a failed test would. */
const FAKE_TOKEN = 'fake-abcdefghijklmnopqrstuvwxyz0123';
const SAY = `
for (let i = 0; i < 300; i++) console.log('line ' + i + ' of the output');
console.error('Error: Unhandled rejection in a worker');
console.log('Authorization: Bearer ${FAKE_TOKEN}');
process.exitCode = Number(process.argv[2]);
`;
// exitCode, not process.exit(): on Linux a piped stdout is async, and process.exit() cut the 300 lines short in CI.

function project(quick: string[], extra: Record<string, unknown> = {}, more: Record<string, string> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-log-flow-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: hermeticEnv() });
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'say.cjs'), SAY);
  g(['add', '--', 'say.cjs']);
  g(['commit', '-q', '-m', 'start']);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ gates: { quick, flakyRerun: false, flakyRerunFiles: false }, loadGuard: { minFreeMemoryPct: 10 }, ...extra }));
  const timeLog = path.join(folder, 'time.jsonl');
  const env: Record<string, string | undefined> = {
    ...hermeticEnv(),
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: timeLog,
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_LOAD: 'free=50',
    ...more,
  };
  delete env.QUEUE_GATE_QUEUE_DIR;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [GATES, ...args, '--cwd', repo], { env: env as NodeJS.ProcessEnv, encoding: 'utf8' });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const logs = () => {
    const dir = path.join(data, 'gate-logs');
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((f) => path.join(dir, f)) : [];
  };
  const rows = () =>
    fs.existsSync(timeLog)
      ? fs.readFileSync(timeLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return { folder, repo, data, run, logs, rows };
}

describe('gate logs by default (DEVTEST-LOG-1)', () => {
  it('a red run without --log keeps each command output in its own file, named by the red line and the row', () => {
    const p = project(['node say.cjs 0', 'node say.cjs 1']);
    const r = p.run('--quick');
    expect(r.code).toBe(1);
    const files = p.logs();
    expect(files).toHaveLength(2);
    for (const f of files) expect(path.basename(f)).toMatch(/^\d{8}T\d{6}Z-\d+-[12]\.log$/);
    const red = files.find((f) => f.endsWith('-2.log'))!;
    const text = fs.readFileSync(red, 'utf8');
    // the whole output, not a tail: the first and the last line are both there
    expect(text).toContain('line 0 of the output');
    expect(text).toContain('line 299 of the output');
    expect(text).toContain('Unhandled rejection');
    expect(text).toContain('===== node say.cjs 1 (exit 1');
    // the closing line names the red command's file, and only that one
    const closing = r.out.split('\n').find((l) => l.startsWith('RED: 1 of 2 gate(s) --quick failed'))!;
    expect(closing).toContain(`full output: ${red}`);
    expect(closing).not.toContain(files.find((f) => f.endsWith('-1.log'))!);
    const row = p.rows().at(-1);
    expect(row.log_files).toEqual([red]);
  });

  it('a green run writes the logs too, but its row names none', () => {
    const p = project(['node say.cjs 0']);
    const r = p.run('--quick');
    expect(r.code).toBe(0);
    expect(p.logs()).toHaveLength(1);
    expect(p.rows().at(-1).log_files).toBeUndefined();
  });

  it('--log keeps working beside the gate logs, and both are named', () => {
    const p = project(['node say.cjs 1']);
    const own = path.join(p.folder, 'own.log');
    const r = p.run('--quick', '--log', own);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(own, 'utf8')).toContain('line 299 of the output');
    const closing = r.out.split('\n').find((l) => l.startsWith('RED: '))!;
    expect(closing).toContain(`full log: ${own}`);
    expect(closing).toContain(`full output: ${p.logs()[0]}`);
  });

  // Fix round 1, security M1: a token a command prints never lands in clear text in gate-logs/.
  it('the output is redacted before it is written', () => {
    const p = project(['node say.cjs 1']);
    p.run('--quick');
    const text = fs.readFileSync(p.logs()[0], 'utf8');
    expect(text).not.toContain(FAKE_TOKEN);
    expect(text).toContain('Bearer [REDACTED:bearer]');
    expect(text).toContain('line 299 of the output');
  });

  // Fix round 1, light M1: the keep rule until CLEANUP-1 takes it over: the newest runs only, nothing older than 7 days.
  it('keeps the newest runs and drops files older than 7 days, leaving other files alone', () => {
    const p = project(['node say.cjs 0'], {}, { QUEUE_GATE_LOG_KEEP_RUNS: '2' });
    const dir = path.join(p.data, 'gate-logs');
    fs.mkdirSync(dir, { recursive: true });
    const put = (name: string, daysOld = 0) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, 'x');
      const t = (Date.now() - daysOld * 86_400_000) / 1000;
      fs.utimesSync(f, t, t);
      return f;
    };
    const older = [put('20261201T000000Z-1-1.log'), put('20261201T000000Z-1-2.log')];
    const newest = put('20261202T000000Z-2-1.log');
    const stale = put('20261203T000000Z-3-1.log', 8); // the newest stamp, but 8 days old by its file time
    const other = put('notes.txt', 30);
    expect(p.run('--quick').code).toBe(0);
    for (const f of [...older, stale]) expect(fs.existsSync(f), f).toBe(false);
    expect(fs.existsSync(newest)).toBe(true);
    expect(fs.existsSync(other)).toBe(true);
    // this run's own file beside the one earlier run kept
    expect(p.logs().filter((f) => f.endsWith('.log'))).toHaveLength(2);
  });
});
