// =============================================================
// timeLogFollows.test.ts: the time log follows dataFolder when timeLog is not set (IN-5 item 4, IN-3 owner
// question 5).
//
// Why: IN-3 moved dataFolder to .ravenseat/data by hand. timeLog was its own key with the default
// scripts/.queue/times.jsonl, so fill and the hooks recreated scripts/.queue/ and the time rows split over two files
// (readers only saw the new one). Locks: unset timeLog = <dataFolder>/times.jsonl; an explicit timeLog still wins;
// timeLog() of a moved folder never points into scripts/.queue/; doctor names a timeLog left at the old default while
// dataFolder moved; setup --data-folder writes no timeLog key (it follows). Temporary folders only.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

/** A folder with a queue.config.json holding `own`. */
function project(own: object) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'timelog-follows-'));
  temporary.push(root);
  fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(own));
  return root;
}

/** config({ root }) without the test runner's own QUEUE_* variables in the way. */
function configAt(root: string) {
  const saved = process.env.QUEUE_CONFIG;
  delete process.env.QUEUE_CONFIG;
  try {
    return QC.config({ root });
  } finally {
    if (saved !== undefined) process.env.QUEUE_CONFIG = saved;
  }
}

describe('timeLog follows dataFolder', () => {
  it('unset timeLog = <dataFolder>/times.jsonl', () => {
    expect(configAt(project({ dataFolder: '.ravenseat/data' })).timeLog).toBe('.ravenseat/data/times.jsonl');
  });

  it('the default stays scripts/.queue/times.jsonl', () => {
    expect(configAt(project({})).timeLog).toBe('scripts/.queue/times.jsonl');
  });

  it('an explicit timeLog still wins', () => {
    expect(configAt(project({ dataFolder: '.ravenseat/data', timeLog: 'logs/t.jsonl' })).timeLog).toBe('logs/t.jsonl');
  });

  it('timeLog() of a moved data folder points inside it, never at scripts/.queue/', () => {
    const root = project({ dataFolder: '.ravenseat/data' });
    const env: Record<string, string | undefined> = { ...process.env, QUEUE_ROOT: root };
    for (const k of ['QUEUE_CONFIG', 'QUEUE_FOLDER', 'QUEUE_TIME_LOG']) delete env[k];
    const out = execFileSync(
      process.execPath,
      ['-e', 'process.stdout.write(require(process.argv[1]).timeLog())', path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib', 'queueConfig.js')],
      { env: env as NodeJS.ProcessEnv, cwd: root, encoding: 'utf8' },
    );
    expect(path.resolve(out)).toBe(path.join(root, '.ravenseat', 'data', 'times.jsonl'));
    expect(fs.existsSync(path.join(root, 'scripts'))).toBe(false);
  });

  it('timeLogLeftBehind names an explicit old-default timeLog after dataFolder moved, and nothing else', () => {
    expect(QC.timeLogLeftBehind({ dataFolder: '.ravenseat/data', timeLog: 'scripts/.queue/times.jsonl' })).toMatch(
      /timeLog .*scripts\/\.queue\/times\.jsonl.*dataFolder .*\.ravenseat\/data/,
    );
    expect(QC.timeLogLeftBehind({ dataFolder: '.ravenseat/data' })).toBeNull();
    expect(QC.timeLogLeftBehind({ dataFolder: '.ravenseat/data', timeLog: 'logs/t.jsonl' })).toBeNull();
    expect(QC.timeLogLeftBehind({ timeLog: 'scripts/.queue/times.jsonl' })).toBeNull();
  });

  it('timeLogLeftBehind names an unset timeLog whose old file is still there after dataFolder moved (review M1)', () => {
    // An existing project with no timeLog key: before item 4 its rows went to scripts/.queue/times.jsonl, now they go
    // to <dataFolder>/times.jsonl, so the old file is split off in silence unless doctor names it.
    const root = project({ dataFolder: '.ravenseat/data' });
    expect(QC.timeLogLeftBehind({ dataFolder: '.ravenseat/data' }, root)).toBeNull();
    fs.mkdirSync(path.join(root, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(root, 'scripts', '.queue', 'times.jsonl'), '{}\n');
    expect(QC.timeLogLeftBehind({ dataFolder: '.ravenseat/data' }, root)).toMatch(
      /scripts\/\.queue\/times\.jsonl.*\.ravenseat\/data\/times\.jsonl/,
    );
    // The default folder: the same file, nothing to name. An explicit timeLog is a choice.
    expect(QC.timeLogLeftBehind({}, root)).toBeNull();
    expect(QC.timeLogLeftBehind({ dataFolder: 'scripts/.queue' }, root)).toBeNull();
    expect(QC.timeLogLeftBehind({ dataFolder: '.ravenseat/data', timeLog: 'logs/t.jsonl' }, root)).toBeNull();
  });

  it('the example config has no timeLog key, so a new project follows its dataFolder', () => {
    const example = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'queue.config.example.json'), 'utf8'));
    expect(example).not.toHaveProperty('timeLog');
  });
});
