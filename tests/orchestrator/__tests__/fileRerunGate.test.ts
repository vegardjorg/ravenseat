// =============================================================
// fileRerunGate.test.ts: the file rerun of a red full run (rf1, lib/trackFlaky.js filePlan/fileOutcome) through the
// real gates.mjs, push-check.mjs and hook-push-guard.mjs.
//
// Why (owner 06.12: "If one test failed, run that test again, not all of them"): four 35-45 minute full runs in a row
// for 1-4 red tests that passed alone. Locks: (1) a red full run with 2 known failing files reruns ONLY those (the
// command line proves it), also in the main checkout; green then is green with `flaky_files: [files]` in the evidence
// entry and the gate row, push-check prints a FLAKY line naming them, the push guard lets the push through, and a finding
// per file is filed (deduplicated on the file, the count going up); (2) red again is red with both files named and the
// command for only them, and a partial rerun keeps the file that passed as flaky (fix round 1, SEC-M2); (3) a time-out
// gets no rerun; (4) unknown failing files or more than the cap: the full red
// stands, with the reason; (5) a dirty tree gets no rerun, and a rerun that moves HEAD is red.
// Runs against a temporary repo with a bare remote and a temporary data folder, never the main repo or the real queue.
// The gate is `vitest run`, a fake vitest on PATH (a node script) that prints vitest's per-file and summary lines for
// the files in tests.json (all of them, or those named on its command line) and logs each command line.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { copyRepoWithOrigin } from './fixtures/gitTemplate';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const A = 'lib/a.test.ts';
const B = 'lib/b.test.ts';
const C = 'lib/c.test.ts';

// The fake vitest: modes per file in tests.json (green, red, flaky = red until its marker exists, commit and dirty =
// flaky, and on a run with named files a commit or a write to a tracked file).
const FAKE_VITEST = [
  "const fs = require('fs'); const path = require('path'); const cp = require('child_process');",
  "const plan = JSON.parse(fs.readFileSync('tests.json', 'utf8'));",
  'const args = process.argv.slice(2);',
  "fs.appendFileSync(path.join(process.env.MARK_DIR, 'calls.txt'), args.join(' ') + '\\n');",
  "const named = args.filter((a) => a !== 'run' && !a.startsWith('-'));",
  'const files = Object.keys(plan).filter((f) => !named.length || named.some((n) => f.includes(n)));',
  'const red = [];',
  'for (const f of files) {',
  '  const mode = plan[f];',
  "  const marker = path.join(process.env.MARK_DIR, f.replace(/[\\\\/]/g, '_'));",
  "  let isRed = mode === 'red' || mode === 'reddirty';",
  "  if (!['green', 'red', 'reddirty'].includes(mode)) { if (!fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); isRed = true; } }",
  "  if (named.length && mode === 'commit') cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'moved']);",
  "  if (named.length && (mode === 'dirty' || mode === 'reddirty')) fs.appendFileSync('README.md', 'changed by a test\\n');",
  '  if (isRed) red.push(f);',
  "  console.log(isRed ? ` ❯ ${f} (1 test | 1 failed) 3ms` : ` ✓ ${f} (1 test) 2ms`);",
  '}',
  "for (const f of red) console.log(` FAIL  ${f} > it works\\nAssertionError: expected 1 to be 2`);",
  'const ok = files.length - red.length;',
  "const parts = [red.length ? `${red.length} failed` : null, ok ? `${ok} passed` : null].filter(Boolean).join(' | ');",
  "console.log(`\\n Test Files  ${parts} (${files.length})\\n      Tests  ${parts} (${files.length})\\n   Start at  10:00:00\\n   Duration  1.00s`);",
  'process.exit(red.length ? 1 : 0);',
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

/** A main checkout with a bare remote, a data folder, the fake vitest on PATH and tests.json committed. */
function project(tests: Record<string, string>, gates: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-file-rerun-'));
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
  const g = (args: string[]) => execFileSync('git', ['-C', dir, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  copyRepoWithOrigin(dir, bare, {
    branch: 'main',
    files: {
      'README.md': 'start\n',
      'tests.json': JSON.stringify(tests),
      'fail.js': "console.log('lint red'); process.exit(1);\n",
      'hang.js': 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);\n',
    },
    message: 'start',
  });
  // One queue merge, so the push check has a batch to judge.
  g(['checkout', '-q', '-b', 'queue/A-1']);
  fs.writeFileSync(path.join(dir, 'A.txt'), 'a\n');
  g(['add', '--', 'A.txt']);
  g(['commit', '-q', '-m', 'feat: A-1']);
  g(['checkout', '-q', 'main']);
  g(['merge', '-q', '--no-ff', '--no-edit', 'queue/A-1']);
  seedQueue(data, { projects: { app: { title: 'App', prefixes: ['A'] } } });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      baseBranch: 'main',
      remote: 'origin',
      branchPrefix: 'queue/',
      push: { controlsWarning: false, mode: 'threshold', minTasks: 1 },
      gates: { full: ['vitest run'], ...gates },
    }),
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
  // The fake vitest first on PATH (Windows names it Path).
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${bin}${path.delimiter}${env[pathKey] ?? ''}`;
  const gatesRun = (...extra: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'gates.mjs'), '--full', ...extra], { encoding: 'utf8', env, cwd: dir });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const pushCheck = () => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'push-check.mjs')], { encoding: 'utf8', env, cwd: dir });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const hook = (command: string) => {
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-push-guard.mjs')], {
      input: JSON.stringify({ tool_input: { command }, cwd: dir }),
      encoding: 'utf8',
      env,
    });
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
  };
  /** The fake vitest's command lines (its arguments), in order. */
  const calls = () => {
    const f = path.join(marks, 'calls.txt');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [];
  };
  const unmark = () => {
    for (const f of fs.readdirSync(marks)) if (f.startsWith('lib_')) fs.rmSync(path.join(marks, f));
  };
  const evidence = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(data, 'gate-evidence.json'), 'utf8')).entries as Record<string, unknown>[];
    } catch {
      return [];
    }
  };
  const rows = (event: string) => {
    const f = path.join(data, 'times.jsonl');
    return fs.existsSync(f)
      ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes(`"${event}"`)).map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => r.event === event)
      : [];
  };
  const findings = () => {
    const f = path.join(data, 'plans.json');
    if (!fs.existsSync(f)) return [];
    return (JSON.parse(fs.readFileSync(f, 'utf8')).entries as { title: string; finding?: { count: number } }[]).filter((e) => e.finding);
  };
  const tip = () => g(['rev-parse', 'HEAD']);
  return { dir, g, gatesRun, pushCheck, hook, calls, unmark, evidence, rows, findings, tip };
}

describe('the file rerun of a red full run (gates.mjs --full)', () => {
  it('reruns only the 2 failing files in the main checkout; green is flaky-green, push-check and the push guard accept it, a finding per file', () => {
    const p = project({ [A]: 'flaky', [B]: 'flaky', [C]: 'green' });
    const r = p.gatesRun();
    expect(r.out).toContain(`FLAKY CHECK: running only the 2 red test file(s) once more on the same commit`);
    expect(r.code).toBe(0);
    // The command line proves it: the whole suite once, then only the two red files.
    expect(p.calls()).toEqual(['run', `run ${A} ${B}`]);
    expect(r.out).toContain(`FLAKY: ${A} was red, then green on a rerun of only the red files`);
    expect(r.out).toContain(`FLAKY: ${B} was red`);
    expect(r.out).toContain('ALL GREEN');
    const entry = p.evidence().at(-1);
    // REV-L2: `flaky` keeps the commands (the health view and receive read it so); the files are in `flaky_files`.
    expect(entry).toMatchObject({ kind: 'full', ok: true, exit: 0, failed: [], flaky: ['vitest run'], flaky_files: [A, B], sha: p.tip(), main_tree: true });
    expect(p.rows('gate').at(-1)).toMatchObject({ kind: 'full', exit: 0, failed: [], flaky: ['vitest run'], flaky_files: [A, B] });
    // The push proof accepts it, and says it was flaky.
    const pc = p.pushCheck();
    expect(pc.out).toContain(`full gate GREEN at ${p.tip().slice(0, 8)}`);
    expect(pc.out).toContain(`FLAKY: the full gate at ${p.tip().slice(0, 7)} was green only after a rerun of 2 red test file(s) on the same commit: ${A}, ${B}`);
    expect(p.hook('git push origin main')).toBeNull();
    // A finding per file, deduplicated on the file: flaky again, the count goes up.
    expect(p.findings().map((f) => [f.title, f.finding?.count])).toEqual([
      [`Flaky test file: ${A}`, 1],
      [`Flaky test file: ${B}`, 1],
    ]);
    p.unmark();
    expect(p.gatesRun().code).toBe(0);
    expect(p.findings().map((f) => f.finding?.count)).toEqual([2, 2]);
  }, 120_000);

  it('red again on the rerun: red, both files named, with the command for only them', () => {
    const p = project({ [A]: 'red', [B]: 'red', [C]: 'green' });
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(p.calls()).toEqual(['run', `run ${A} ${B}`]);
    expect(r.out).toContain(`Not flaky: red again on the rerun: ${A} ; ${B}`);
    expect(r.out).toContain(`Red test files (2): ${A}, ${B}. Run only them: vitest run ${A} ${B}`);
    expect(r.out).not.toContain('FLAKY:');
    expect(p.evidence().at(-1)).toMatchObject({ kind: 'full', ok: false, failing_files: [A, B] });
    expect(p.evidence().at(-1)).not.toHaveProperty('flaky');
    expect(p.evidence().at(-1)).not.toHaveProperty('flaky_files');
    expect(p.findings()).toEqual([]);
    // The push check names the files and the narrow next step, never a bare "run gates --full".
    const pc = p.pushCheck();
    expect(pc.out).toContain(`the full gate is red at ${p.tip().slice(0, 7)} in 2 test file(s): ${A}, ${B}`);
  }, 120_000);

  it('a flaky file beside a real red one: red, only the real one named as red, the flaky one still named flaky (SEC-M2)', () => {
    const p = project({ [A]: 'red', [B]: 'flaky' });
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(r.out).toContain(`Red test files (1): ${A}.`);
    expect(r.out).toContain(`FLAKY: ${B} was red, then green on a rerun of only the red files on the same commit`);
    expect(r.out).toContain('the run stays red for the other files');
    // The evidence records only the file that was red twice, so a later delta that fixes it can prove the tip, and the
    // flaky one apart, so it is never lost.
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ ok: false, failing_files: [A], flaky_files: [B] });
    expect(entry).not.toHaveProperty('flaky');
    expect(p.rows('gate').at(-1)).toMatchObject({ exit: 1, flaky_files: [B] });
    // A finding for the flaky file only (after the tamper checks).
    expect(p.findings().map((f) => f.title)).toEqual([`Flaky test file: ${B}`]);
    // push-check names it beside the red file.
    const pc = p.pushCheck();
    expect(pc.out).toContain(`FLAKY: 1 test file(s) of the full gate at ${p.tip().slice(0, 7)} were red, then green on a rerun of only the red files: ${B}`);
  }, 120_000);

  it('a time-out gets no rerun', () => {
    const p = project({ [A]: 'flaky' }, { full: ['vitest run', 'node hang.js'] });
    const r = p.gatesRun('--timeout-sec', '5');
    expect(r.code).toBe(1);
    expect(r.out).toContain('No file rerun: node hang.js stopped at the time budget');
    expect(p.calls()).toEqual(['run']);
  }, 120_000);

  it('unknown failing files or more than the cap: the full red stands, with the reason', () => {
    const unknown = project({ [A]: 'flaky' }, { full: ['vitest run', 'node fail.js'] });
    const r = unknown.gatesRun();
    expect(r.code).toBe(1);
    expect(r.out).toContain('No file rerun: the failing test files of `node fail.js` are not known');
    expect(r.out).toContain('The full red stands.');
    expect(unknown.calls()).toEqual(['run']);
    const capped = project({ [A]: 'flaky', [B]: 'flaky' }, { flakyRerunMaxFiles: 1 });
    const c = capped.gatesRun();
    expect(c.code).toBe(1);
    expect(c.out).toContain('2 red test files, more than gates.flakyRerunMaxFiles (1): too many red files to call it flaky');
    expect(c.out).toContain(`Red test files (2): ${A}, ${B}. Run only them: vitest run ${A} ${B}`);
    expect(capped.calls()).toEqual(['run']);
    // Off: no rerun either.
    const off = project({ [A]: 'flaky' }, { flakyRerunFiles: false });
    expect(off.gatesRun().code).toBe(1);
    expect(off.calls()).toEqual(['run']);
  }, 120_000);

  // TC-0: gates.failFast true stops a full run at its first red command (npm run redteam never runs after a red suite).
  // FAILFAST-RERUN-1: the red files rerun, then the skipped command runs on the same commit; a flaky-green file rerun
  // never ends the run green without it, so a red skipped command keeps the run red (gatesFailFastRerun.test.ts has the
  // rest). Off (the default) runs every one.
  it('gates.failFast: a red suite skips the commands after it; after a green file rerun they run, and a red one keeps the run red', () => {
    const on = project({ [A]: 'flaky' }, { full: ['vitest run', 'node fail.js'], failFast: true });
    const r = on.gatesRun();
    expect(r.code).toBe(1);
    expect(r.out).toContain('SKIPPED: `node fail.js` did not run (fail-fast: `vitest run` is red).');
    expect(r.out).toContain('Red after the file rerun: node fail.js');
    expect(r.out).toContain('lint red');
    expect(on.calls()).toEqual(['run', `run ${A}`]);
    expect(on.evidence().at(-1)).toMatchObject({ kind: 'full', ok: false, failed: ['node fail.js'] });
    const off = project({ [A]: 'red' }, { full: ['vitest run', 'node fail.js'] });
    const o = off.gatesRun();
    expect(o.code).toBe(1);
    expect(o.out).toContain('lint red');
    expect(o.out).not.toContain('SKIPPED:');
  }, 120_000);

  it('a dirty tree gets no rerun; a rerun that moves HEAD is red', () => {
    const dirty = project({ [A]: 'flaky' });
    fs.appendFileSync(path.join(dirty.dir, 'README.md'), 'not committed\n');
    const d = dirty.gatesRun();
    expect(d.code).toBe(1);
    expect(d.out).toContain('No file rerun: the tree has uncommitted tracked changes');
    expect(dirty.calls()).toEqual(['run']);
    const moved = project({ [A]: 'commit' });
    const m = moved.gatesRun();
    expect(m.code).toBe(1);
    expect(moved.calls()).toEqual(['run', `run ${A}`]);
    expect(m.out).toContain('Not flaky: the commit moved during the rerun');
    const written = project({ [A]: 'dirty' });
    const w = written.gatesRun();
    expect(w.code).toBe(1);
    expect(w.out).toContain('Not flaky: the rerun left uncommitted tracked changes');
  }, 120_000);

  it('fix round 2 (SEC-M1): a rerun that dirties the tree accounts for nothing: the red run is no repair base', () => {
    // a and b pass on the rerun, c is red again and its test writes a tracked file. Before the fix the evidence kept
    // only c as failing, so a later --delta that changed only c proved the push while a and b were never proven.
    // SCAN-RUN-1: a red run that changed tracked files names no failing files at all, so only a full run proves the next commit.
    const p = project({ [A]: 'flaky', [B]: 'flaky', [C]: 'reddirty' });
    const r = p.gatesRun();
    expect(r.code).toBe(1);
    expect(p.calls()).toEqual(['run', `run ${A} ${B} ${C}`]);
    expect(r.out).toContain('Not flaky:');
    expect(r.out).not.toContain('FLAKY:');
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ kind: 'full', ok: false, clean: true });
    expect(entry).not.toHaveProperty('failing_files');
    expect(entry).not.toHaveProperty('flaky_files');
    expect(p.findings()).toEqual([]);
  }, 120_000);

  it('rf1-L1: in a clean worktree copy, a rerun that dirties a tracked file in the copy accounts for nothing', () => {
    // Before the fix a clean run forced `after.clean = true` and read the main checkout's HEAD, so c's write inside the
    // copy went unseen and the evidence kept only c as failing. SCAN-RUN-1: it names none now, as above.
    const p = project({ [A]: 'flaky', [B]: 'flaky', [C]: 'reddirty' });
    const r = p.gatesRun('--clean');
    expect(r.out).toContain('CLEAN COPY:');
    expect(r.code).toBe(1);
    expect(p.calls()).toEqual(['run', `run ${A} ${B} ${C}`]);
    expect(r.out).not.toContain('FLAKY:');
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ kind: 'full', ok: false, clean: true });
    expect(entry).not.toHaveProperty('failing_files');
    expect(entry).not.toHaveProperty('flaky_files');
    expect(p.findings()).toEqual([]);
  }, 120_000);

  it('rf1-L1: in a clean archive copy (no git) the rerun is unbound: no flaky-green, every first-run file stays failing', () => {
    const p = project({ [A]: 'flaky', [B]: 'red' }, { clean: { copy: 'archive' } });
    const r = p.gatesRun('--clean');
    expect(r.out).toContain('git archive');
    expect(r.code).toBe(1);
    expect(p.calls()).toEqual(['run', `run ${A} ${B}`]);
    expect(r.out).toContain('Not flaky:');
    expect(r.out).toContain('an archive clean copy has no git');
    expect(r.out).not.toContain('FLAKY:');
    const entry = p.evidence().at(-1);
    expect(entry).toMatchObject({ kind: 'full', ok: false, failing_files: [A, B] });
    expect(entry).not.toHaveProperty('flaky_files');
    expect(p.findings()).toEqual([]);
  }, 120_000);
});
