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
const SAY = `
for (let i = 0; i < 300; i++) console.log('line ' + i + ' of the output');
console.error('Error: Unhandled rejection in a worker');
process.exit(Number(process.argv[2]));
`;

function project(quick: string[], extra: Record<string, unknown> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-log-flow-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'say.cjs'), SAY);
  g(['add', '--', 'say.cjs']);
  g(['commit', '-q', '-m', 'start']);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ gates: { quick, flakyRerun: false, flakyRerunFiles: false }, loadGuard: { minFreeMemoryPct: 10 }, ...extra }));
  const timeLog = path.join(folder, 'time.jsonl');
  const env: Record<string, string | undefined> = {
    ...process.env,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: timeLog,
    QUEUE_GATE_QUEUE: 'off',
    QUEUE_LOAD: 'free=50',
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
});
