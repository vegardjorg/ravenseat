// =============================================================
// quickFailGate.test.ts: a red --quick gate names its failing test files (QUICK-FAIL, FR-26) through the real gates.mjs,
// and the pure helpers in lib/deltaClass.js behind it (vitestOutput, quickFilesLines, quickFirstText, addRunRowFields).
//
// Why: two tracks (fr2, fb2) got a red quick gate twice, 15 minutes each, and could not say which test file failed: the
// result line showed the last output line (a passing test), noteFailing recorded nothing outside --full, and the test run
// log row (scripts/test-runs.mjs) had no file list. Locks: (1) a red quick run of a plain vitest gate names both failing
// files on the result line and in a "Red test files (2)" line with the command for only them, reruns only those files
// (load review 10.12: never the whole quick command), and its evidence entry gets no failing_files; (2) a flaky file is
// green on that rerun; (3) a wrapper around one vitest run (as `node scripts/test-changed.mjs --gate`) is named from its
// output, keeps the command rerun path (no file rerun for it), and its test run log row gets failed_files and
// failed_file_count; (4) an output that does not account for its failures says "not known" and never prints a passing
// line as the failure; (5) a red linter beside green tests gets no "Red test files" line.
// Runs against a temporary repo with a bare remote and a temporary data folder, never the main repo or the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { copyRepoWithOrigin } from './fixtures/gitTemplate';
import { cleanEnv } from './helpers/runNode';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { seedQueue } from './helpers/seedQueue';

const require = createRequire(import.meta.url);
const DC = require('../../../plugin/scripts/orchestrator/lib/deltaClass.js');

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const TEST_RUNS = path.resolve(__dirname, '..', '..', '..', 'scripts', 'test-runs.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const A = 'lib/a.test.ts';
const B = 'lib/b.test.ts';
const C = 'lib/c.test.ts';

// The fake vitest (as in fileRerunGate.test.ts): modes per file in tests.json (green, red, flaky = red until its marker
// exists); it prints vitest's per-file, FAIL and summary lines for the files in tests.json (all, or those named).
const FAKE_VITEST = [
  "const fs = require('fs'); const path = require('path');",
  "const plan = JSON.parse(fs.readFileSync('tests.json', 'utf8'));",
  'const args = process.argv.slice(2);',
  "fs.appendFileSync(path.join(process.env.MARK_DIR, 'calls.txt'), args.join(' ') + '\\n');",
  "const named = args.filter((a) => a !== 'run' && !a.startsWith('-'));",
  'const files = Object.keys(plan).filter((f) => !named.length || named.some((n) => f.includes(n)));',
  'const red = [];',
  'for (const f of files) {',
  '  const mode = plan[f];',
  "  const marker = path.join(process.env.MARK_DIR, f.replace(/[\\\\/]/g, '_'));",
  "  let isRed = mode === 'red';",
  "  if (mode === 'flaky' && !fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); isRed = true; }",
  '  if (isRed) red.push(f);',
  "  console.log(isRed ? ` ❯ ${f} (1 test | 1 failed) 3ms` : ` ✓ ${f} (1 test) 2ms`);",
  '}',
  "for (const f of red) console.log(` FAIL  ${f} > it works\\nAssertionError: expected 1 to be 2`);",
  // OUT-TRIM-2: FAKE_NOISE stack lines after the FAIL lines, so a red run's raw output outgrows the log tail readers.
  "for (let i = 0; i < Number(process.env.FAKE_NOISE || 0); i++) console.log(`    at frame${i} (node_modules/x.js:1:1)`);",
  'const ok = files.length - red.length;',
  "const parts = [red.length ? `${red.length} failed` : null, ok ? `${ok} passed` : null].filter(Boolean).join(' | ');",
  "console.log(`\\n Test Files  ${parts} (${files.length})\\n      Tests  ${parts} (${files.length})\\n   Start at  10:00:00\\n   Duration  1.00s`);",
  'process.exit(red.length ? 1 : 0);',
  '',
].join('\n');

// A wrapper around one vitest run, as scripts/test-changed.mjs --gate: a line of its own, the run with its output passed
// through, then its row in the test run log through the real scripts/test-runs.mjs.
const wrapper = (fake: string) =>
  [
    "import { spawnSync } from 'node:child_process';",
    `import { appendRun } from ${JSON.stringify(pathToFileURL(TEST_RUNS).href)};`,
    "console.log('test:changed: FULL: the change reaches most of the suite (0.1 s)');",
    `const r = spawnSync(process.execPath, [${JSON.stringify(fake)}, 'run'], { stdio: 'inherit' });`,
    "appendRun({ time: new Date().toISOString(), via: 'test:changed', mode: 'full', gate: true, run_s: 1, exit: r.status, tests: 3, failed: 2 }, { root: process.cwd() });",
    'process.exit(r.status ?? 1);',
    '',
  ].join('\n');

// A wrapper that declares its file flag (QUICK-FAIL-2, as scripts/test-changed.mjs): `--files a b` runs only those
// files, so a red quick gate can rerun only its red files through the wrapper.
const declaredWrapper = (fake: string) =>
  [
    '// gate-file-rerun: --files',
    "import { spawnSync } from 'node:child_process';",
    'const a = process.argv.slice(2);',
    "const i = a.indexOf('--files');",
    'const files = i >= 0 ? a.slice(i + 1) : [];',
    `const r = spawnSync(process.execPath, [${JSON.stringify(fake)}, 'run', ...files], { stdio: 'inherit' });`,
    'process.exit(r.status ?? 1);',
    '',
  ].join('\n');

// A red run whose output does not account for its failures (no FAIL line), with a passing test's line last.
const NOISY = [
  "console.log(' ✓ lib/c.test.ts (1 test) 2ms');",
  "console.log('\\n Test Files  1 failed | 1 passed (2)\\n      Tests  1 failed | 1 passed (2)');",
  "console.log(' ✓ lib/passing-last.test.ts (1 test) 2ms');",
  'process.exit(1);',
  '',
].join('\n');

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

/** A main checkout with a bare remote, a data folder, the fake vitest on PATH, tests.json and the wrappers committed. */
function project(tests: Record<string, string>, quick: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-quick-fail-'));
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
  const g = (args: string[]) => execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  copyRepoWithOrigin(dir, bare, {
    branch: 'main',
    files: {
      'README.md': 'start\n',
      'tests.json': JSON.stringify(tests),
      'fail.js': "console.log('lint red'); process.exit(1);\n",
      'wrap.mjs': wrapper(fake),
      'wrapd.mjs': declaredWrapper(fake),
      'noisy.js': NOISY,
    },
    message: 'start',
  });
  seedQueue(data, { projects: { app: { title: 'App', prefixes: ['A'] } } });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', gates: { quick, full: ['vitest run'] } }),
  );
  // Outside the data folder: the gate drops a variable that points into the evidence store's folder (lib/gateEnv.js).
  const runsLog = path.join(root, 'runs', 'test-runs.jsonl');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QUEUE_ROOT: dir,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: dir,
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    QUEUE_GATE_QUEUE: 'off',
    MARK_DIR: marks,
    RAVENSEAT_TEST_RUNS_LOG: runsLog,
  };
  delete env.QUEUE_GATE_QUEUE_DIR;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  delete env.RAVENSEAT_TEST_RUNS;
  delete env.RAVENSEAT_GATE_ROW_OUT;
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${bin}${path.delimiter}${env[pathKey] ?? ''}`;
  const gatesRun = (extra: string[] = [], more: NodeJS.ProcessEnv = {}) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'gates.mjs'), '--quick', ...extra], { encoding: 'utf8', env: { ...env, ...more }, cwd: dir });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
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
  const runRows = () =>
    fs.existsSync(runsLog) ? fs.readFileSync(runsLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
  const gateRows = () => {
    const f = path.join(data, 'times.jsonl');
    return fs.existsSync(f)
      ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('"gate"')).map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => r.event === 'gate')
      : [];
  };
  /** A clean linked worktree of a track branch (a track's own run: the command rerun was allowed there). */
  const trackTree = () => {
    const wt = path.join(root, 'wt');
    g(['worktree', 'add', '-q', '-b', 'queue/A-1', wt]);
    return wt;
  };
  return { gatesRun, calls, evidence, runRows, gateRows, trackTree, root };
}

/** The RED result line of a command in a run's output. */
const redLine = (out: string, command: string) => out.split(/\r?\n/).find((l) => l.startsWith(command) && / RED \d+ s/.test(l)) ?? '';

describe('a red --quick gate names its failing test files (gates.mjs --quick)', () => {
  it('a plain vitest gate: both files on the result line and the summary, only they rerun, no failing_files in the evidence', () => {
    const p = project({ [A]: 'red', [B]: 'red', [C]: 'green' }, ['vitest run']);
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(redLine(r.out, 'vitest run')).toContain(`failing test files: ${A}, ${B}`);
    // Load review 10.12: the red files only, never the whole quick command again.
    expect(p.calls()).toEqual(['run', `run ${A} ${B}`]);
    expect(r.out).toContain(`Red test files (2): ${A}, ${B}. Run only them: vitest run ${A} ${B}`);
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ kind: 'quick', ok: false });
    expect(entry).not.toHaveProperty('failing_files');
  }, 120_000);

  it('a flaky file is green on the file rerun of a quick run', () => {
    const p = project({ [A]: 'flaky', [B]: 'green' }, ['vitest run']);
    const r = p.gatesRun();
    expect(r.code).toBe(0);
    expect(p.calls()).toEqual(['run', `run ${A}`]);
    expect(r.out).toContain(`FLAKY: ${A} was red, then green on a rerun of only the red files`);
    expect(r.out).toContain('ALL GREEN');
    expect(r.out).not.toContain('Red test files');
  }, 120_000);

  it('OUT-TRIM-2: a red run with long output keeps every FAIL name and the first error in the log tail the briefs read', () => {
    const p = project({ [A]: 'red', [B]: 'red', [C]: 'green' }, ['vitest run']);
    const log = path.join(p.root, 'gates.log');
    const r = p.gatesRun(['--log', log], { FAKE_NOISE: '60' });
    expect(r.code).toBe(1);
    const DCK = require('../../../plugin/scripts/orchestrator/lib/doneCheck.js');
    const text = fs.readFileSync(log, 'utf8');
    const head = '===== red gate digest: vitest run';
    expect(text).toContain(head);
    // Without the digest the 40-line tail holds only stack noise: neither FAIL name, no error line.
    const rawTail = DCK.tailOf(text.slice(0, text.indexOf(head)), 40).join('\n');
    expect(rawTail).not.toContain(`FAIL  ${A}`);
    expect(rawTail).not.toContain('AssertionError');
    const tail = DCK.tailOf(text, 40).join('\n');
    expect(tail).toContain(`FAIL ${A} > it works`);
    expect(tail).toContain(`FAIL ${B} > it works`);
    expect(tail).toContain('AssertionError: expected 1 to be 2');
    expect(tail).toContain(`full log: ${log}`);
    // LOG-FULL-1: the kind line right under the digest's banner.
    expect(text.slice(text.indexOf(head)).split('\n')[1]).toBe('KIND tests-failed 2 | timeout 0 | unhandled 0 () | vitest-rpc 0 | infra no');
    expect(tail).not.toMatch(/✓/);
    // The raw output is kept in full above the digest.
    expect(text).toContain('at frame59');
  }, 120_000);

  it('OUT-TRIM-2: the digest names only the files still red after the file rerun', () => {
    const p = project({ [A]: 'red', [B]: 'flaky', [C]: 'green' }, ['vitest run']);
    const log = path.join(p.root, 'gates.log');
    const r = p.gatesRun(['--log', log]);
    expect(r.code).toBe(1);
    const text = fs.readFileSync(log, 'utf8');
    const digest = text.slice(text.indexOf('===== red gate digest: vitest run'));
    expect(digest).toContain(`FAIL ${A} > it works`);
    expect(digest).not.toContain(`FAIL ${B}`);
    expect(digest).toContain('(1 FAIL name(s) of files green on the file rerun left out)');
  }, 120_000);

  it('a wrapper around one vitest run: named from its output, no file rerun, and its test run log row gets the files', () => {
    const p = project({ [A]: 'red', [B]: 'red', [C]: 'green' }, ['node wrap.mjs']);
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(redLine(r.out, 'node wrap.mjs')).toContain(`failing test files: ${A}, ${B}`);
    expect(r.out).toContain(`Red test files (2): ${A}, ${B}.`);
    expect(r.out).not.toContain('Run only them');
    expect(r.out).toContain('No file rerun: the failing test files of `node wrap.mjs` are not known');
    // The main checkout: no command rerun either (the base gate's), so vitest ran once.
    expect(p.calls()).toEqual(['run']);
    const rows = p.runRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ via: 'test:changed', gate: true, exit: 1, failed: 2, failed_file_count: 2, failed_files: [A, B] });
  }, 120_000);

  it('a wrapper that declares --files: only its red files rerun through it, and a still-red file keeps the gate red', () => {
    const p = project({ [A]: 'red', [B]: 'red', [C]: 'green' }, ['node wrapd.mjs']);
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(p.calls()).toEqual(['run', `run ${A} ${B}`]);
    expect(r.out).toContain(`Run only them: node wrapd.mjs --files ${A} ${B}`);
    expect(r.out).not.toContain('ALL GREEN');
  }, 120_000);

  it('a wrapper that declares --files: a flaky file is green on its rerun through the wrapper', () => {
    const p = project({ [A]: 'flaky', [B]: 'green' }, ['node wrapd.mjs']);
    const r = p.gatesRun();
    expect(r.code).toBe(0);
    expect(p.calls()).toEqual(['run', `run ${A}`]);
    expect(r.out).toContain(`FLAKY: ${A}`);
    expect(r.out).toContain('ALL GREEN');
  }, 120_000);

  it('an output that does not account for its failures: "not known", never the passing line', () => {
    const p = project({ [C]: 'green' }, ['node noisy.js']);
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    const line = redLine(r.out, 'node noisy.js');
    expect(line).toContain('failing test files not known');
    expect(line).not.toContain('passing-last');
    expect(r.out).toContain('Red test files of `node noisy.js`: not known (its output does not account for every failure)');
    expect(r.out).not.toMatch(/Red test files \(\d+\)/);
  }, 120_000);

  // GL-1 (EX-S10 12.12): a red quick gate whose files were not known reran the whole command with a fresh budget, and
  // the row's durations left that time out (4,042 s against 2,347 s).
  // GL-1b: only a heavy one (first run 60 s or more; the threshold 0 here makes it heavy); a cheap one is rerun once.
  it("GL-1: a track's heavy red quick wrapper with unknown files never reruns the whole command; the red stands", () => {
    const p = project({ [A]: 'red', [C]: 'green' }, ['node wrap.mjs']);
    const wt = p.trackTree();
    const r = p.gatesRun(['--cwd', wt], { QUEUE_GATE_QUICK_RERUN_MAX_SEC: '0' });
    expect(r.code).toBe(1);
    expect(p.calls()).toEqual(['run']);
    expect(r.out).not.toContain('FLAKY CHECK: running the 1 red gate(s)');
    expect(r.out).toContain('a --quick run never reruns a whole command');
  }, 120_000);

  it("GL-1b: a track's cheap red quick wrapper with unknown files is rerun whole once, in rerun_durations", () => {
    const p = project({ [A]: 'red', [C]: 'green' }, ['node wrap.mjs']);
    const wt = p.trackTree();
    const r = p.gatesRun(['--cwd', wt]);
    expect(r.code).toBe(1);
    expect(p.calls()).toEqual(['run', 'run']);
    expect(r.out).toContain('FLAKY CHECK: running the 1 red gate(s)');
    expect(r.out).not.toContain('a --quick run never reruns a whole command');
    const row = p.gateRows().at(-1) as { rerun_durations?: Record<string, number> };
    expect(Object.keys(row.rerun_durations ?? {})).toEqual(['node wrap.mjs']);
  }, 120_000);

  it('GL-1: the file rerun of a quick run is in the gate row as rerun_durations, apart from durations', () => {
    const p = project({ [A]: 'red', [C]: 'green' }, ['vitest run']);
    expect(p.gatesRun().code).toBe(1);
    expect(p.calls()).toEqual(['run', `run ${A}`]);
    const row = p.gateRows().at(-1) as { durations?: Record<string, number>; rerun_durations?: Record<string, number> };
    expect(Object.keys(row.durations ?? {})).toEqual(['vitest run']);
    expect(Object.keys(row.rerun_durations ?? {})).toEqual(['vitest run']);
    expect(row.rerun_durations?.['vitest run']).toBeGreaterThan(0);
  }, 120_000);

  it('a red linter beside green tests: no Red test files line', () => {
    const p = project({ [C]: 'green' }, ['node fail.js', 'vitest run']);
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(redLine(r.out, 'node fail.js')).toContain('lint red');
    expect(r.out).not.toContain('Red test files');
    // Not a test run: no file rerun and no line about one (the command rerun path, as before).
    expect(r.out).not.toContain('No file rerun');
  }, 120_000);
});

describe('the quick failing-file helpers (lib/deltaClass.js)', () => {
  const RED = [` ❯ ${A} (1 test | 1 failed) 3ms`, ` FAIL  ${A} > it works`, '', ' Test Files  1 failed (1)', '      Tests  1 failed (1)'].join('\n');

  it('vitestOutput: a vitest summary, FAIL or failing file line is a test run; a linter is not', () => {
    expect(DC.vitestOutput(RED)).toBe(true);
    expect(DC.vitestOutput(` FAIL  ${A} > x`)).toBe(true);
    expect(DC.vitestOutput('src/x.js\n  1:1  error  no-undef\n\n✖ 1 problem')).toBe(false);
    // A test's console block is not the reporter's.
    expect(DC.vitestOutput('stdout | lib/a.test.ts > x\nTest Files  printed by a test\n')).toBe(false);
  });

  it('quickFilesLines: every file once, ten then +N more with the log; unknown says not known; nothing for none', () => {
    expect(DC.quickFilesLines([['vitest run', [A, B]], ['other', [B, C]]], 'C:/s/gates.log')).toEqual([`Red test files (3): ${A}, ${B}, ${C}.`]);
    const many = Array.from({ length: 12 }, (_, i) => `t/f${i}.test.ts`);
    expect(DC.quickFilesLines([['vitest run', many]], 'C:/s/gates.log')).toEqual([
      `Red test files (12): ${many.slice(0, 10).join(', ')} (+2 more); all of them in C:/s/gates.log.`,
    ]);
    expect(DC.quickFilesLines([['node w.mjs', null]], null)).toEqual([
      'Red test files of `node w.mjs`: not known (its output does not account for every failure), see the output above.',
    ]);
    expect(DC.quickFilesLines([], 'x')).toEqual([]);
  });

  it('quickFirstText: the files, three then +N more, or not known', () => {
    expect(DC.quickFirstText([A, B, C, 'd.test.ts'])).toBe(`failing test files: ${A}, ${B}, ${C} (+1 more)`);
    expect(DC.quickFirstText(null)).toBe('failing test files not known (see the Red test files line)');
    expect(DC.quickFirstText([])).toBe('failing test files not known (see the Red test files line)');
  });

  it('addRunRowFields: adds to the newest exact line only, never overwrites, and respects since', () => {
    const row = JSON.stringify({ time: '2026-12-10T10:00:00.000Z', via: 'test:changed', exit: 1 });
    const other = JSON.stringify({ time: '2026-12-10T09:00:00.000Z', via: 'vitest' });
    const text = `${other}\n${row}\n${row}\n`;
    const out = DC.addRunRowFields(text, row, { failed_files: [A], failed_file_count: 1, exit: 0, gone: null });
    const lines = out.split('\n');
    expect(lines[0]).toBe(other);
    expect(lines[1]).toBe(row);
    expect(JSON.parse(lines[2])).toEqual({ time: '2026-12-10T10:00:00.000Z', via: 'test:changed', exit: 1, failed_files: [A], failed_file_count: 1 });
    expect(lines[3]).toBe('');
    expect(DC.addRunRowFields(text, '{"missing":1}', { a: 1 })).toBeNull();
    expect(DC.addRunRowFields(text, row, { a: 1 }, { since: Date.parse('2026-12-10T11:00:00.000Z') })).toBeNull();
    expect(DC.addRunRowFields('[1]\n', '[1]', { a: 1 })).toBeNull();
    expect(DC.addRunRowFields(text, row, { exit: 0 })).toBeNull();
  });
});

// ---- ECO-4: gate rows with paths (lib/gatePaths.js) through the real gates.mjs ----
// Locks: (1) a move out of a folder runs that folder's row (the changed list has no renames), and a bare folder entry
// without a trailing slash is a folder; (2) every row skipped: exit 0 and a green evidence entry for the tip with no
// command, so merge does not read the run as not run; (3) --full runs every row; (4) a project root the gate folder does
// not sit at: no row is skipped. A temporary repo with a track worktree and data folder, never the real queue.
const PATHS_WEB = { cmd: 'node gate.js web', paths: ['apps/web'] };
const PATHS_API = { cmd: 'node gate.js api', paths: ['apps/api/'] };
/** The status line gates.mjs prints for a command that ran ("node gate.js web   GREEN 1 s"). */
const ranRow = (name: string) => new RegExp(`node gate\\.js ${name}\\s+GREEN`);

/** A repo on develop with apps/web and apps/api, a track worktree on queue/A, and `change` applied there and committed. */
function pathsProject(change: (wt: string) => void, { rootIsRepo = true } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gate-paths-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  fs.mkdirSync(path.join(repo, 'apps', 'web'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'apps', 'api'), { recursive: true });
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  fs.writeFileSync(path.join(repo, 'gate.js'), 'process.exit(0);\n');
  fs.writeFileSync(path.join(repo, 'apps', 'web', 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(repo, 'apps', 'api', 'b.ts'), 'export const b = 1;\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'start']);
  g(['branch', 'queue/A']);
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  change(worktree);
  g(['add', '-A'], worktree);
  g(['commit', '-q', '-m', 'change'], worktree);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', gates: { quick: [PATHS_WEB, PATHS_API], full: [PATHS_WEB, PATHS_API] } }));
  const env = {
    ...cleanEnv(),
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: rootIsRepo ? repo : folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const gates = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'gates.mjs'), ...args], { encoding: 'utf8', env, cwd: worktree });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const evidence = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    } catch {
      return [];
    }
  };
  return { gates, evidence, head: () => g(['rev-parse', 'HEAD'], worktree) };
}

describe('gates --quick with paths rows (ECO-4)', { timeout: 120_000 }, () => {
  it('a move out of apps/api runs the api row; the web row (bare folder entry) is skipped with its line', () => {
    const p = pathsProject((wt) => {
      fs.mkdirSync(path.join(wt, 'lib'));
      fs.renameSync(path.join(wt, 'apps', 'api', 'b.ts'), path.join(wt, 'lib', 'b.ts'));
    });
    const r = p.gates('--quick');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(ranRow('api'));
    expect(r.out).not.toMatch(ranRow('web'));
    expect(r.out).toContain('GATE SKIPPED node gate.js web: skipped: no change under apps/web');
  });

  it('a change in apps/web (bare folder entry) runs the web row', () => {
    const p = pathsProject((wt) => fs.writeFileSync(path.join(wt, 'apps', 'web', 'a.ts'), 'export const a = 2;\n'));
    const r = p.gates('--quick');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(ranRow('web'));
    expect(r.out).not.toMatch(ranRow('api'));
  });

  it('every row skipped: exit 0 and a green evidence entry for the tip with no command (review L1)', () => {
    const p = pathsProject((wt) => fs.writeFileSync(path.join(wt, 'README.md'), 'changed\n'));
    const r = p.gates('--quick', '--evidence');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('GATES SKIPPED: all 2 gate row(s) --quick');
    expect(r.out).not.toMatch(ranRow('\\w+'));
    expect(p.evidence().at(-1), r.out).toMatchObject({ kind: 'quick', sha: p.head(), ok: true, gates: [] });
  });

  it('--full runs every row whatever changed', () => {
    const p = pathsProject((wt) => fs.writeFileSync(path.join(wt, 'README.md'), 'changed\n'));
    const r = p.gates('--full');
    expect(r.out).toMatch(ranRow('web'));
    expect(r.out).toMatch(ranRow('api'));
  });

  it('a project root the gate folder does not sit at: no row is skipped (review M1)', () => {
    const p = pathsProject((wt) => fs.writeFileSync(path.join(wt, 'README.md'), 'changed\n'), { rootIsRepo: false });
    const r = p.gates('--quick');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('GATE PATHS not applied');
    expect(r.out).toMatch(ranRow('web'));
    expect(r.out).toMatch(ranRow('api'));
  });
});
