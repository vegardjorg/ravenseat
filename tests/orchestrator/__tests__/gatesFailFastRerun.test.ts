// =============================================================
// gatesFailFastRerun.test.ts: a fail-fast red full run reruns its red test files, then runs the commands it skipped
// (FAILFAST-RERUN-1), through the real gates.mjs.
//
// Why (owner 13.12, merge-mxlxdyuv0bdcf8): with gates.failFast a red suite left `npm run redteam` unstarted, and TC-0
// then gave the run no file rerun at all, so one test that timed out under load kept the run red and merge --batch fell
// into a new full bisect for over an hour. Locks: (A1) red suite file + skipped command: the red file reruns, then the
// skipped command runs, and the run is green only when both are; (A2) a file rerun still red: the red stands and the
// skipped commands never start; (A3) a skipped command red after a green file rerun: the run is red, the command named;
// (A4) the evidence entry and the gate row name the file rerun and the skipped commands; never green without them.
// Runs against a temporary repo and data folder; the gate's test command is a fake vitest on PATH (a node script).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { copyRepoWithOrigin } from './fixtures/gitTemplate';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const A = 'lib/a.test.ts';
const B = 'lib/b.test.ts';

// The fake vitest: per file in tests.json green, red, or flaky (red until its marker exists). Logs each command line.
const FAKE_VITEST = [
  "const fs = require('fs'); const path = require('path');",
  "const plan = JSON.parse(fs.readFileSync('tests.json', 'utf8'));",
  'const args = process.argv.slice(2);',
  "fs.appendFileSync(path.join(process.env.MARK_DIR, 'calls.txt'), args.join(' ') + '\\n');",
  "const named = args.filter((a) => a !== 'run' && !a.startsWith('-'));",
  'const files = Object.keys(plan).filter((f) => !named.length || named.some((n) => f.includes(n)));',
  'const red = [];',
  'for (const f of files) {',
  "  const marker = path.join(process.env.MARK_DIR, f.replace(/[\\\\/]/g, '_'));",
  "  let isRed = plan[f] === 'red' || (plan[f] === 'by-content' && fs.readFileSync(f, 'utf8').includes('broken'));",
  "  if (plan[f] === 'flaky' && !fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); isRed = true; }",
  '  if (isRed) red.push(f);',
  "  console.log(isRed ? ` ❯ ${f} (1 test | 1 failed) 3ms` : ` ✓ ${f} (1 test) 2ms`);",
  '}',
  // No `AssertionError:` headline: the quarantine (lib/quarantine.js testsOnlyRed) reads one as a red beyond the files.
  "for (const f of red) console.log(` FAIL  ${f} > it works\\n  expected 1 to be 2`);",
  'const ok = files.length - red.length;',
  "const parts = [red.length ? `${red.length} failed` : null, ok ? `${ok} passed` : null].filter(Boolean).join(' | ');",
  "console.log(`\\n Test Files  ${parts} (${files.length})\\n      Tests  ${parts} (${files.length})\\n   Start at  10:00:00\\n   Duration  1.00s`);",
  'process.exit(red.length ? 1 : 0);',
  '',
].join('\n');

// A command after the suite (the redteam's place): logs its name in calls.txt, then exits 0 or 1.
const step = (name: string, code: number) =>
  `require('fs').appendFileSync(require('path').join(process.env.MARK_DIR, 'calls.txt'), '${name}\\n'); console.log('${name} ran'); process.exit(${code});\n`;

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

/** A main checkout with a bare remote, a data folder, the fake vitest on PATH, and gates.failFast on a full run. */
function project(tests: Record<string, string>, full: string[], gates: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-failfast-rerun-'));
  temporary.push(root);
  const bare = path.join(root, 'remote.git');
  const dir = path.join(root, 'work');
  const data = path.join(root, 'data');
  const marks = path.join(root, 'marks');
  const bin = path.join(root, 'bin');
  for (const d of [dir, data, marks, bin]) fs.mkdirSync(d);
  const fake = path.join(bin, 'fake-vitest.js');
  fs.writeFileSync(fake, FAKE_VITEST);
  fs.writeFileSync(path.join(bin, 'vitest.cmd'), `@"${process.execPath}" "${fake}" %*\r\n`);
  fs.writeFileSync(path.join(bin, 'vitest'), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  fs.chmodSync(path.join(bin, 'vitest'), 0o755);
  copyRepoWithOrigin(dir, bare, {
    branch: 'main',
    files: {
      'README.md': 'start\n',
      'tests.json': JSON.stringify(tests),
      [A]: '// broken\n',
      'redteam.js': step('redteam', 0),
      'redteam-red.js': step('redteam-red', 1),
      'last.js': step('last', 0),
    },
    message: 'start',
  });
  seedQueue(data, { projects: { app: { title: 'App', prefixes: ['A'] } } });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', push: { controlsWarning: false, minTasks: 1 }, gates: { full, failFast: true, ...gates } }),
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QUEUE_ROOT: dir,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: dir,
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    QUEUE_GATE_QUEUE: 'off',
    MARK_DIR: marks,
  };
  delete env.QUEUE_GATE_QUEUE_DIR;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  delete env.QUEUE_GATE_FAIL_FAST;
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${bin}${path.delimiter}${env[pathKey] ?? ''}`;
  const gatesRun = (kind = '--full') => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'gates.mjs'), kind],{ encoding: 'utf8', env, cwd: dir });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  /** The fake vitest's command lines and the steps' names, in the order they ran. */
  const calls = () => {
    const f = path.join(marks, 'calls.txt');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
  };
  const evidence = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(data, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    } catch {
      return [];
    }
  };
  const gateRow = () => {
    const f = path.join(data, 'times.jsonl');
    const rows = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
    return rows.filter((r) => r.event === 'gate').at(-1) ?? {};
  };
  /** The red test file fixed in a commit of its own. */
  const fixTest = () => {
    fs.writeFileSync(path.join(dir, A), '// fixed\n');
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'fix', '--', A], { encoding: 'utf8', env, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
  };
  return { data, gatesRun, calls, evidence, gateRow, fixTest };
}

describe('a fail-fast red full run: file rerun, then the skipped commands (FAILFAST-RERUN-1)', () => {
  it('A1/A4: a flaky suite file reruns, the skipped commands run after it in order, and the run is green with both in the evidence', () => {
    const p = project({ [A]: 'flaky', [B]: 'green' }, ['vitest run', 'node redteam.js', 'node last.js']);
    const r = p.gatesRun();
    // The old TC-0 path ("No file rerun: ... were not started") is gone: the red file reruns.
    expect(r.out).not.toContain('were not started after the first red one');
    expect(r.out).toContain('SKIPPED: `node redteam.js` did not run (fail-fast: `vitest run` is red).');
    expect(r.out).toContain('FLAKY CHECK: running only the 1 red test file(s) once more on the same commit');
    expect(r.out).toContain('AFTER THE FILE RERUN: running the 2 command(s) the fail-fast run did not start');
    expect(r.out).toContain('After the file rerun: 2 skipped command(s) ran green on the same commit: node redteam.js ; node last.js.');
    expect(r.code).toBe(0);
    // The order proves it: the suite, only the red file, then the skipped commands.
    expect(p.calls()).toEqual(['run', `run ${A}`, 'redteam', 'last']);
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ kind: 'full', ok: true, exit: 0, failed: [], flaky: ['vitest run'], flaky_files: [A], gates: ['vitest run', 'node redteam.js', 'node last.js'] });
    expect(entry).not.toHaveProperty('not_started');
    const row = p.gateRow();
    expect(row).toMatchObject({ kind: 'full', exit: 0, failed: [], flaky_files: [A], gates: ['vitest run', 'node redteam.js', 'node last.js'] });
    expect(row).not.toHaveProperty('not_run');
    expect(Object.keys(row.durations as object)).toEqual(expect.arrayContaining(['node redteam.js', 'node last.js']));
    // The file rerun's seconds, under the command it reran.
    expect(Object.keys(row.rerun_durations as object)).toEqual(['vitest run']);
    // AUD-B2-3 (10a, 10c): the run that waited in the evidence lock's line and watched its window leaves no empty line
    // folder and no watch beat behind.
    expect(fs.existsSync(path.join(p.data, 'gate-evidence.json.lock', 'waiting'))).toBe(false);
    const acks = path.join(p.data, 'gate-evidence.d', 'acks');
    expect(fs.existsSync(acks) ? fs.readdirSync(acks).filter((n) => n.endsWith('.beat')) : []).toEqual([]);
  }, 120_000);

  it('A2: a file rerun still red: the red stands and the skipped commands never start', () => {
    const p = project({ [A]: 'red' }, ['vitest run', 'node redteam.js']);
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(r.out).toContain('Not flaky:');
    expect(r.out).toContain('stay not started (fail-fast: node redteam.js)');
    expect(r.out).not.toContain('AFTER THE FILE RERUN');
    expect(p.calls()).toEqual(['run', `run ${A}`]);
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ kind: 'full', ok: false, failed: ['vitest run'] });
    expect(p.gateRow()).toMatchObject({ exit: 1, not_run: ['node redteam.js'] });
  }, 120_000);

  it('a red run that left a command unstarted is not repaired by a delta run; one that ran them all is', () => {
    const quick = { quick: ['vitest run'] };
    const cut = project({ [A]: 'by-content', [B]: 'green' }, ['vitest run', 'node redteam.js'], quick);
    expect(cut.gatesRun().code).toBe(1);
    expect(cut.gateRow()).toMatchObject({ not_run: ['node redteam.js'] });
    cut.fixTest();
    const refused = cut.gatesRun('--delta');
    expect(refused.out).toContain('is red and recorded no failing test files; run ravenseat gates --full');
    expect(refused.code).not.toBe(0);
    expect(cut.evidence().filter((e) => e.kind === 'delta' && e.ok)).toEqual([]);

    const whole = project({ [A]: 'by-content', [B]: 'green' }, ['node redteam.js', 'vitest run'], quick);
    expect(whole.gatesRun().code).toBe(1);
    whole.fixTest();
    const repaired = whole.gatesRun('--delta');
    expect(repaired.code, repaired.out).toBe(0);
  }, 120_000);

  it('A3/A4: a skipped command red after a green file rerun makes the run red, names it, and the rest stay not started', () => {
    const p = project({ [A]: 'flaky' }, ['vitest run', 'node redteam-red.js', 'node last.js']);
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(r.out).toContain('Red after the file rerun: node redteam-red.js (a command the fail-fast run had skipped). The run stays red.');
    expect(r.out).toContain('stay not started (fail-fast: node last.js)');
    expect(p.calls()).toEqual(['run', `run ${A}`, 'redteam-red']);
    // Never green without it: the entry is red with the skipped command failing, the flaky file still named.
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ kind: 'full', ok: false, exit: 1, failed: ['node redteam-red.js'], flaky_files: [A] });
    expect(p.gateRow()).toMatchObject({ exit: 1, failed: ['node redteam-red.js'], not_run: ['node last.js'] });
  }, 120_000);

  // Security M1 (fix round): the fail-closed guard after the quarantine step. A quarantined red file clears the suite's
  // red, but the skipped command never ran on the commit, so the run is red with that command failing.
  it('A4 fail closed: a quarantine that greens the red suite never ends the run green while a skipped command never ran', () => {
    const p = project({ [A]: 'red' }, ['vitest run', 'node redteam.js'], { quarantine: 'report' });
    fs.writeFileSync(
      path.join(p.data, 'quarantine.json'),
      JSON.stringify({ entries: [{ test: A, reason: 'fake-known flake', added_by: 'owner', expires: '2099-12-31' }] }),
    );
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(r.out).toContain('Not green: node redteam.js never ran on this commit (fail-fast skipped). The run stays red.');
    expect(p.calls()).toEqual(['run', `run ${A}`]);
    expect(p.evidence().at(-1)).toMatchObject({ kind: 'full', ok: false, exit: 1, failed: ['node redteam.js'] });
  }, 120_000);
});
