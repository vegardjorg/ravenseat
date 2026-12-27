// =============================================================
// gatePrecheck.test.ts: the fail-fast precheck (`ravenseat gates --precheck`, lib/gatePrecheck.js and gates.mjs).
//
// Locks: the checks run in the fixed order and stop at the first red one (the rest are NOT RUN), {changed} and {file}
// expand to the relevant changed files, a check is skipped when no changed file is relevant (only .md changed: no
// tests), the time budget gives TIMEOUT with a clear message, the standard checks follow what the project has, and
// --json gives a machine-readable summary. The logic tests use a fake `run` (no real runs); the end-to-end test runs
// gates.mjs in a small git fixture with `node --check` only.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { checksFrom, errorLines, planCheck, precheckLines, rowErrors, runPrecheck, standardChecks } from '../../../../plugin/scripts/orchestrator/lib/gatePrecheck';

type Run = { status: number | null; out: string; timedOut?: boolean };

/** A fake run: answers per command (first matching key), and remembers what was run. */
function fakeRun(answers: Record<string, Run>, fallback: Run = { status: 0, out: '' }) {
  const ran: string[] = [];
  const run = (command: string) => {
    ran.push(command);
    const key = Object.keys(answers).find((k) => command.includes(k));
    return key ? answers[key] : fallback;
  };
  return { ran, run };
}

/** A clock the test moves: each run takes `step` ms. */
function clock(step = 1000) {
  let t = 0;
  return { now: () => t, tick: () => (t += step) };
}

const nothing = () => false;

/** The child's env: the parent's without GIT_*, HOME and RAVENSEAT_* (hermeticEnv.test.ts), plus `extra`. */
const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return { ...env, ...extra };
};

describe('checksFrom and standardChecks', () => {
  it('gates.precheck as a list: strings and objects, the global budget as the default', () => {
    const c = checksFrom(
      {
        precheckBudgetSec: 30,
        precheck: ['npm run typecheck', { name: 'lint', command: 'eslint {changed}', files: ['*.ts'], budgetSec: 5 }, {}, ''],
      },
      nothing,
    );
    expect(c).toEqual([
      { name: 'npm run typecheck', command: 'npm run typecheck', files: undefined, budgetSec: 30 },
      { name: 'lint', command: 'eslint {changed}', files: ['*.ts'], budgetSec: 5 },
    ]);
  });
  it('[] turns the precheck off; null gives the standard checks', () => {
    expect(checksFrom({ precheck: [] }, nothing)).toEqual([]);
    expect(checksFrom({ precheck: null }, nothing).map((c) => c.name)).toEqual(['syntax (node --check)']);
  });
  it('the standard checks follow what the project has, in the fixed order, with local tools only', () => {
    const has = (files: string[]) => (f: string) => files.includes(f);
    expect(standardChecks(nothing).map((c) => c.command)).toEqual(['node --check {file}']);
    const all = standardChecks(
      has(['tsconfig.json', 'node_modules/.bin/tsc', 'eslint.config.js', 'node_modules/.bin/eslint.cmd', 'node_modules/.bin/vitest']),
    );
    expect(all.map((c) => c.command)).toEqual([
      'node --check {file}',
      'npx tsc --noEmit',
      'npx eslint {changed}',
      'npx vitest related --run --passWithNoTests {changed}',
    ]);
    // tsconfig without a local tsc: no tsc (npx would fetch it from the network); jest when there is no vitest.
    expect(standardChecks(has(['tsconfig.json', 'node_modules/.bin/jest'])).map((c) => c.command)).toEqual([
      'node --check {file}',
      'npx jest --findRelatedTests --passWithNoTests {changed}',
    ]);
  });
});

describe('planCheck: {changed}, {file} and skips', () => {
  const changed = ['src/a.ts', 'src/b c.js', 'docs/x.md'];
  it('{changed} gives one command with the relevant files quoted', () => {
    expect(planCheck({ command: 'eslint {changed}', files: ['*.ts', '*.js'] }, changed)).toEqual({
      commands: ['eslint "src/a.ts" "src/b c.js"'],
    });
    // Without files: all changed files.
    expect(planCheck({ command: 'check {changed}' }, changed).commands).toEqual([
      'check "src/a.ts" "src/b c.js" "docs/x.md"',
    ]);
  });
  it('{file} gives one command per relevant file', () => {
    expect(planCheck({ command: 'node --check {file}', files: ['*.js'] }, changed)).toEqual({
      commands: ['node --check "src/b c.js"'],
    });
  });
  it('skips when no changed file is relevant, and when nothing changed at all', () => {
    expect(planCheck({ command: 'vitest related {changed}', files: ['*.ts'] }, ['README.md', 'docs/a.md'])).toEqual({
      skip: 'no relevant changed files',
    });
    expect(planCheck({ command: 'npm run typecheck' }, []).skip).toMatch(/nothing changed/);
    // A check without files and placeholder runs as it is when something changed.
    expect(planCheck({ command: 'npm run typecheck' }, ['README.md'])).toEqual({ commands: ['npm run typecheck'] });
  });
});

describe('runPrecheck: order, stop at the first red, budget', () => {
  const checks = checksFrom(
    {
      precheck: [
        { name: 'syntax', command: 'node --check {file}', files: ['*.js'] },
        { name: 'types', command: 'tsc --noEmit', files: ['*.ts'] },
        { name: 'lint', command: 'eslint {changed}' },
        { name: 'tests', command: 'vitest related {changed}', files: ['*.ts', '*.js'] },
      ],
    },
    nothing,
  );
  it('runs in the fixed order when all are green', async () => {
    const f = fakeRun({});
    const r = await runPrecheck({ checks, changed: ['a.ts', 'b.js'], run: f.run });
    expect(r).toMatchObject({ ok: true, status: 'GREEN', stoppedAt: null });
    expect(f.ran).toEqual(['node --check "b.js"', 'tsc --noEmit', 'eslint "a.ts" "b.js"', 'vitest related "a.ts" "b.js"']);
  });
  it('stops at the first red one: the rest are NOT RUN, and the error lines are kept', async () => {
    const out = 'src/a.ts(3,5): error TS2322: Type string is not assignable to type number.\nFound 1 error.';
    const f = fakeRun({ tsc: { status: 2, out } });
    const r = await runPrecheck({ checks, changed: ['a.ts', 'b.js'], run: f.run });
    expect(r).toMatchObject({ ok: false, status: 'RED', stoppedAt: 'types' });
    expect(f.ran).toEqual(['node --check "b.js"', 'tsc --noEmit']);
    expect(r.results.map((x: { status: string }) => x.status)).toEqual(['GREEN', 'RED', 'NOT RUN', 'NOT RUN']);
    expect(r.results[1].errors[0]).toContain('error TS2322');
    expect(r.results[1].exit).toBe(2);
  });
  it('{file}: stops at the first red file', async () => {
    const f = fakeRun({ 'b.js': { status: 1, out: 'b.js:1\nSyntaxError: Unexpected token' } });
    const r = await runPrecheck({ checks: checks.slice(0, 1), changed: ['a.js', 'b.js', 'c.js'], run: f.run });
    expect(f.ran).toEqual(['node --check "a.js"', 'node --check "b.js"']);
    expect(r.results[0]).toMatchObject({ status: 'RED', command: 'node --check "b.js"' });
    expect(r.results[0].errors).toEqual(['b.js:1', 'SyntaxError: Unexpected token']);
  });
  it('only .md changed: everything is skipped and the precheck passes as NONE (nothing ran), not GREEN', async () => {
    const f = fakeRun({});
    const r = await runPrecheck({
      checks: [checks[0], checks[1], checks[3]],
      changed: ['README.md'],
      run: f.run,
    });
    expect(f.ran).toEqual([]);
    expect(r).toMatchObject({ ok: true, status: 'NONE' });
    expect(r.results.every((x: { status: string }) => x.status === 'SKIP')).toBe(true);
  });
  it('the time budget: a timed out run gives TIMEOUT with a clear message, and stops', async () => {
    const f = fakeRun({ tsc: { status: null, out: '', timedOut: true } });
    const r = await runPrecheck({ checks, changed: ['a.ts'], run: f.run });
    expect(r).toMatchObject({ ok: false, status: 'TIMEOUT', stoppedAt: 'types' });
    expect(r.results[1].reason).toMatch(/over its budget of 120 s.*not a code error/);
    expect(f.ran).toEqual(['tsc --noEmit']);
  });
  it('the budget covers all the commands of a {file} check, and the run gets what is left', async () => {
    const c = clock(1500);
    const timeouts: number[] = [];
    const run = (_command: string, o: { timeoutMs: number }) => {
      timeouts.push(o.timeoutMs);
      c.tick();
      return { status: 0, out: '' };
    };
    const one = checksFrom({ precheck: [{ name: 'syntax', command: 'node --check {file}', budgetSec: 2 }] }, nothing);
    const r = await runPrecheck({ checks: one, changed: ['a.js', 'b.js', 'c.js'], run, now: c.now });
    expect(timeouts).toEqual([2000, 500]); // the third file never starts: the budget is spent
    expect(r).toMatchObject({ status: 'TIMEOUT', stoppedAt: 'syntax' });
  });
});

describe('errorLines and precheckLines', () => {
  it('error lines: error-like lines and file positions first, otherwise the tail; colors and the root removed', () => {
    const root = 'C:/repo';
    const out = '\u001b[31m FAIL \u001b[39m C:/repo/src/a.test.ts > adds\nAssertionError: expected 1 to be 2\nsome noise';
    expect(errorLines(out, root)).toEqual([' FAIL  src/a.test.ts > adds', 'AssertionError: expected 1 to be 2']);
    expect(errorLines('one\ntwo\nthree', undefined, 2)).toEqual(['two', 'three']);
  });
  it('a secret across the 200 character cut is redacted before the cut, so no part of it is kept', () => {
    const token = `ghp_${'a1'.repeat(20)}`;
    const text = errorLines(`error: ${'x '.repeat(86)}${token} end`).join('\n');
    expect(text).not.toContain('ghp_');
    expect(text).toContain('[REDACTED');
  });
  it('the file with the red test comes first, also after more error lines than are shown', () => {
    const red = 'test:guards: red test in: tests/guards/a.test.mjs';
    const noise = Array.from({ length: 15 }, (_, i) => `error: expected noise ${i}`);
    const lines = errorLines([...noise, red, 'test:guards: red test in: tests/guards/b.test.mjs'].join('\n'));
    expect(lines).toHaveLength(12);
    expect(lines.slice(0, 2)).toEqual([red, noise[0]]);
    expect(rowErrors([{ name: 'g', status: 'RED', errors: lines }])).toEqual({ g: red });
  });
  it('a line with a pass mark and a fail mark is kept; passing titles in every form are not', () => {
    for (const mixed of ['✓ 5 passed ✗ 1 failed', '✔ 5 passed ✖ 1 failed', '✓ a × b failed', '✓ 5 passed, 1 failed', 'ok 3 - 12 passed, 10 failed', 'PASS a.test.js, FAIL b.test.js']) expect(errorLines(`${mixed}\nthe end`)).toEqual([mixed]);
    const counts = ['✓ 5 passed, 1 test failed', 'PASS a.test.js failed: 1', 'PASS a.test.js 3 errors', 'ok 3 - suite, Errors: 2', '▶ suite, 1 error', '✔ done, 2 test files failed', '✓ lint, 2 failures', 'PASS a.test.js failed tests = 10'];
    expect(counts.filter((l) => errorLines(`${l}\nthe end`).join('\n') !== l)).toEqual([]);
    const zero = ['✓ 5 passed, 0 tests failed', 'PASS a.test.js failed: 0', 'PASS a.test.js 0 errors', '✔ no error (1.2ms)', '✓ exits 1 on error', '✓ a 404 error is shown', 'ok 3 errors are listed'];
    expect(errorLines([...zero, 'not ok 4 - the failed one'].join('\n'))).toEqual(['not ok 4 - the failed one']);
    const green = ['ok 3 - a failed read is said', '    ok 1 - expected error', 'PASS src/failed.test.js', '▶ a failing file', '✓ no error', '✔ no error', '√ no error', '✓ 5 passed, 0 failed'];
    expect(errorLines([...green, 'not ok 4 - the failed one'].join('\n'))).toEqual(['not ok 4 - the failed one']);
  });
  it('one line per check with time and status, the error lines under a red one, and the final line', async () => {
    const checks = checksFrom({ precheck: [{ name: 'a', command: 'x {changed}', files: ['*.ts'] }, 'y', 'z'] }, nothing);
    const f = fakeRun({ y: { status: 1, out: 'error: broken' } });
    const r = await runPrecheck({ checks, changed: ['README.md'], run: f.run });
    const text = precheckLines(r, { changedCount: 1, base: 'main', totalSec: 2 }).join('\n');
    expect(text).toMatch(/^precheck: 1 changed file\(s\) against main/);
    expect(text).toMatch(/^a +SKIP \(no relevant changed files\)$/m);
    expect(text).toMatch(/^y +RED 0 s$/m);
    expect(text).toMatch(/^ {2}error: broken$/m);
    expect(text).toMatch(/^z +NOT RUN \(stopped at y\)$/m);
    expect(text).toMatch(/PRECHECK RED at "y"/);
  });
});

// PL-FINDING-21 (with PL-FINDING-18): `PRECHECK GREEN in 0 s` while lint was red. The cause: gates.precheck `[]` in the
// project's queue.config.json turns the precheck off, so no check ran, and the final line still said GREEN.
describe('no check ran: never PRECHECK GREEN (PL-FINDING-21)', () => {
  it('gates.precheck [] (off): status NONE, exit stays 0 (ok), and the final line says OFF and not green', async () => {
    const f = fakeRun({});
    const r = await runPrecheck({ checks: checksFrom({ precheck: [] }, nothing), changed: ['src/broken.mjs'], run: f.run });
    expect(f.ran).toEqual([]);
    expect(r).toMatchObject({ ok: true, status: 'NONE', stoppedAt: null });
    const text = precheckLines(r, { changedCount: 1, base: 'main', totalSec: 0 }).join('\n');
    expect(text).not.toMatch(/PRECHECK GREEN/);
    expect(text).toMatch(/^PRECHECK OFF in 0 s: .*gates\.precheck.*not a green result/m);
  });
  it('every check skipped: status NONE and the final line says nothing ran, not green', async () => {
    const checks = checksFrom({ precheck: [{ name: 'lint', command: 'eslint {changed}', files: ['*.mjs'] }] }, nothing);
    const r = await runPrecheck({ checks, changed: ['README.md'], run: fakeRun({}).run });
    expect(r).toMatchObject({ ok: true, status: 'NONE' });
    const text = precheckLines(r, { changedCount: 1, base: 'main', totalSec: 0 }).join('\n');
    expect(text).not.toMatch(/PRECHECK GREEN/);
    expect(text).toMatch(/^PRECHECK NOTHING RAN in 0 s: .*not a green result/m);
  });
  it('one check ran green and the rest skipped: GREEN as before', async () => {
    const checks = checksFrom({ precheck: [{ command: 'a {changed}', files: ['*.mjs'] }, { command: 'b {changed}', files: ['*.ts'] }] }, nothing);
    const r = await runPrecheck({ checks, changed: ['x.mjs'], run: fakeRun({}).run });
    expect(r).toMatchObject({ ok: true, status: 'GREEN' });
    expect(precheckLines(r, { changedCount: 1, base: 'main', totalSec: 1 }).at(-1)).toMatch(/^PRECHECK GREEN in 1 s/);
  });
  it('standard checks: eslint runs on a changed .mjs and a red eslint stops the precheck RED', async () => {
    const has = (f: string) => ['eslint.config.js', 'node_modules/.bin/eslint', 'node_modules/.bin/vitest'].includes(f);
    const f = fakeRun({ 'npx eslint': { status: 1, out: 'src/broken.mjs\n  1:7  error  \'b\' is assigned a value but never used  no-unused-vars' } });
    const r = await runPrecheck({ checks: checksFrom({ precheck: null }, has), changed: ['src/broken.mjs', 'notes.md'], run: f.run });
    expect(f.ran).toEqual(['node --check "src/broken.mjs"', 'npx eslint "src/broken.mjs"']);
    expect(r).toMatchObject({ ok: false, status: 'RED', stoppedAt: 'eslint (changed files)' });
    expect(r.results.map((x: { status: string }) => x.status)).toEqual(['GREEN', 'RED', 'NOT RUN']);
  });
});

describe('WEEKEND-LOW-1: go vet and cargo check in the standard checks', () => {
  const precheck = async (marker: string, changed: string[], tools: string[], more: string[] = []) => {
    const has = (f: string) => [marker, ...more].includes(f);
    const f = fakeRun({});
    const checks = checksFrom({ precheck: null }, has, { hasTool: (n: string) => tools.includes(n) });
    const r = await runPrecheck({ checks, changed, run: f.run });
    return { r, ran: f.ran, last: precheckLines(r, { changedCount: changed.length, base: 'main', totalSec: 1 }).at(-1), text: precheckLines(r, { changedCount: changed.length, base: 'main', totalSec: 1 }).join('\n') };
  };
  it('a green go vet is the lint of a Go change (kickstart.js calls it lint too): the plain GREEN line', async () => {
    const p = await precheck('go.mod', ['main.go'], ['go']);
    expect(p.ran).toEqual(['go vet ./...']);
    expect(p.r).toMatchObject({ status: 'GREEN', lint: 'ran' });
    expect(p.last).toMatch(/^PRECHECK GREEN in 1 s: /);
  });
  it('cargo check compiles and is no lint, cargo clippy is; the line does not blame a missing eslint', async () => {
    const p = await precheck('Cargo.toml', ['src/main.rs'], ['cargo']);
    expect(p.r).toMatchObject({ status: 'GREEN', lint: 'not run' });
    expect(p.last).toMatch(/WITHOUT LINT/);
    // No package.json here either: the line names no npm command.
    expect(p.text).not.toMatch(/eslint|npm/);
    const clippy = await runPrecheck({ checks: checksFrom({ precheck: ['cargo clippy'] }, nothing), changed: ['src/main.rs'], run: fakeRun({}).run });
    expect(clippy.lint).toBe('ran');
  });
  it('go or cargo not installed: the final line names the check that did not run, never a change without code', async () => {
    for (const [marker, file, name] of [['go.mod', 'main.go', 'go vet'], ['Cargo.toml', 'src/main.rs', 'cargo check']]) {
      const p = await precheck(marker, [file], []);
      expect(p.ran).toEqual([]);
      expect(p.r.status).toBe('NONE');
      expect(p.last).toContain(`Not run for a missing tool: ${name}.`);
      expect(p.last).not.toMatch(/Fine for a change without code/);
    }
  });
  it('the other checks green while go is missing: the final line still names go vet, also when eslint ran', async () => {
    const js = await precheck('go.mod', ['main.go', 'a.js'], [], ['eslint.config.js', 'node_modules/.bin/eslint']);
    expect(js.r).toMatchObject({ status: 'GREEN', lint: 'ran' });
    expect(js.last).toMatch(/^PRECHECK GREEN .*Not run for a missing tool: go vet\./);
    const noLint = await precheck('go.mod', ['main.go', 'a.js'], []);
    expect(noLint.last).toMatch(/WITHOUT LINT: .*Not run for a missing tool: go vet\./);
    // No Go file changed: the missing tool does not matter.
    expect((await precheck('go.mod', ['a.js'], [])).last).not.toMatch(/missing tool/);
  });
});

describe('a quick gate in a container: no default precheck on the host', () => {
  const has = (f: string) => ['package.json', 'node_modules/.bin/vitest'].includes(f);
  const precheck = async (gates: object) => {
    const f = fakeRun({});
    const r = await runPrecheck({ checks: checksFrom(gates, has), changed: ['src/a.js'], run: f.run });
    return { ran: f.ran, r, text: precheckLines(r, { changedCount: 1, base: 'main', totalSec: 0 }).join('\n') };
  };
  it.each([
    'docker run --rm --network none -v .:/app -w /app my-project-gates pytest',
    'podman run --rm img npm test',
    'docker compose -f ci.yml run --rm test',
    'docker-compose up --abort-on-container-exit',
    'docker exec app npm test',
    'npm run build && docker run --rm img test -d',
    'MSYS_NO_PATHCONV=1 "C:\\Program Files\\Docker\\docker.exe" run --rm img npm test',
    'bash -c "docker run --rm img npm test"',
    'docker run --rm --init --name gate -v .:/app -w /app img test -d',
    'docker run -it --network none img -d',
  ])('%s: nothing runs, and the line says why and what to set', async (command) => {
    const { ran, r, text } = await precheck({ quick: ['git diff --check', command], precheck: null });
    expect(ran).toEqual([]);
    expect(r).toMatchObject({ ok: true, status: 'NONE' });
    expect(text).toMatch(/^standard checks +SKIP \(.*container.*gates\.precheck/m);
    expect(text).not.toMatch(/PRECHECK (?:OFF|GREEN)/);
  });
  it.each([
    'npm test',
    'npm --prefix docker run test',
    'cd docker && npm run test',
    'docker build -t app . && npm run test',
    'docker run --rm -d postgres && npm test',
    'docker compose up -d db && npm test',
    'docker run --name db -p 5432:5432 -d postgres && npm test',
    'docker run --rm --name=db -e POSTGRES_PASSWORD=x --detach postgres && npm test',
    'docker run --rm -dp 5432:5432 postgres && npm test',
    'echo docker run',
  ])('%s runs the checks on the host: the standard checks as before', async (command) => {
    const { ran } = await precheck({ quick: [command], precheck: null });
    expect(ran).toEqual(['node --check "src/a.js"', 'npx vitest related --run --passWithNoTests "src/a.js"']);
  });
  const inContainer = 'docker run --rm img npm test';
  it.each([
    ['a { cmd, paths } row', { quick: [{ cmd: inContainer, paths: ['src/**'] }] }],
    ['a list in gates.byClass', { quick: ['npm test'], byClass: { K: [inContainer] } }],
    ['a { cmd } row in gates.byClass, without gates.quick', { byClass: { 'D+': ['git diff --check', { cmd: inContainer }] } }],
  ])('%s counts too', async (_what, gates) => {
    const { ran, r } = await precheck({ ...gates, precheck: null });
    expect(ran).toEqual([]);
    expect(r.status).toBe('NONE');
  });
  it('object rows and class lists without a container run the standard checks', async () => {
    const { ran } = await precheck({ quick: [{ cmd: 'npm test' }, null, 7], byClass: { K: ['npm run lint'] }, precheck: null });
    expect(ran).toHaveLength(2);
  });
  it('a precheck the user set stays, and so does [] (off)', async () => {
    const quick = ['docker run --rm img npm test'];
    expect((await precheck({ quick, precheck: ['npm run lint'] })).ran).toEqual(['npm run lint']);
    expect((await precheck({ quick, precheck: [] })).text).toMatch(/PRECHECK OFF/);
  });
});

// ---- gates.mjs end to end, in a small git fixture (node --check only, no long runs) ----
describe('gates.mjs --precheck (end to end)', () => {
  const gates = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'gates.mjs');
  it('red on a syntax error with exit 1, green and --json after the fix, usage error with two modes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-precheck-'));
    try {
      const sh = (...a: string[]) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8' });
      sh('init', '-q', '-b', 'main');
      sh('config', 'user.email', 't@example.com');
      sh('config', 'user.name', 'test');
      fs.writeFileSync(
        path.join(root, 'queue.config.json'),
        JSON.stringify({
          baseBranch: 'main',
          gates: { quick: [], full: [], precheck: [{ command: 'node --check {file}', files: ['*.js'] }] },
        }),
      );
      fs.writeFileSync(path.join(root, 'ok.js'), 'const a = 1;\n');
      sh('add', '-A');
      sh('commit', '-q', '-m', 'init');
      sh('checkout', '-q', '-b', 'queue/X');
      fs.writeFileSync(path.join(root, 'bad.js'), 'const b = ;\n');
      fs.writeFileSync(path.join(root, 'notes.md'), 'text\n');
      // The time log outside the fixture, so the gate rows never show up as a changed file.
      const timeLog = `${root}-times.jsonl`;
      const env = {
        ...process.env,
        QUEUE_ROOT: root,
        QUEUE_CONFIG: path.join(root, 'queue.config.json'),
        QUEUE_TIME_LOG: timeLog,
      };
      const run = (...a: string[]) => spawnSync(process.execPath, [gates, ...a], { cwd: root, encoding: 'utf8', env });

      const red = run('--precheck');
      expect(red.status, red.stderr).toBe(1);
      expect(red.stdout).toMatch(/node --check \{file\} +RED/);
      expect(red.stdout).toContain('SyntaxError');
      expect(red.stdout).toMatch(/PRECHECK RED/);

      fs.writeFileSync(path.join(root, 'bad.js'), 'const b = 2;\n');
      const green = run('--precheck', '--json');
      expect(green.status, green.stdout + green.stderr).toBe(0);
      const j = JSON.parse(green.stdout);
      expect(j).toMatchObject({ ok: true, status: 'GREEN', base: 'main', stoppedAt: null });
      expect(j.changed).toEqual(['bad.js', 'notes.md']);
      expect(j.checks).toEqual([expect.objectContaining({ name: 'node --check {file}', status: 'GREEN', commands: 1 })]);

      expect(run('--precheck', '--full').status).toBe(2);

      // One gate row per run in the time log: the task from the branch queue/X, attempt 1 then 2 (a rerun).
      const rows = fs
        .readFileSync(timeLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        event: 'gate',
        kind: 'precheck',
        track: 'X',
        branch: 'queue/X',
        gates: ['node --check {file}'],
        failed: ['node --check {file}'],
        ok: false,
        exit: 1,
        attempt: 1,
      });
      expect(rows[1]).toMatchObject({ kind: 'precheck', track: 'X', failed: [], ok: true, exit: 0, attempt: 2 });
      expect(rows[0].timed_out).toBeUndefined();

      // --quick with --track (as ravenseat merge passes it): its own kind starts at attempt 1; the exit code is unchanged.
      fs.writeFileSync(
        path.join(root, 'queue.config.json'),
        JSON.stringify({ baseBranch: 'main', gates: { quick: ['node -e "process.exit(3)"'], full: [], precheck: [] } }),
      );
      expect(run('--quick', '--track', 'M-1').status).toBe(1);
      const quick = JSON.parse(fs.readFileSync(timeLog, 'utf8').trim().split('\n').at(-1) as string);
      expect(quick).toMatchObject({ kind: 'quick', track: 'M-1', ok: false, exit: 1, attempt: 1 });
      expect(quick.failed).toEqual(['node -e "process.exit(3)"']);

      // An unwritable time log (a folder in its place) never changes the gate's result.
      const blocked = `${root}-blocked`;
      fs.mkdirSync(blocked);
      const r = spawnSync(process.execPath, [gates, '--quick'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...env, QUEUE_TIME_LOG: blocked },
      });
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/RED: 1 of 1 gate/);
      fs.rmSync(blocked, { recursive: true, force: true });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(`${root}-times.jsonl`, { force: true });
    }
  });

  it('PL-FINDING-21: a broken .mjs never gets PRECHECK GREEN in 0 s (off, eslint red, syntax red)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-precheck-lint-'));
    try {
      const sh = (...a: string[]) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: childEnv({}) });
      sh('init', '-q', '-b', 'main');
      sh('config', 'user.email', 't@example.com');
      sh('config', 'user.name', 'test');
      const config = (precheck: unknown) =>
        fs.writeFileSync(
          path.join(root, 'queue.config.json'),
          JSON.stringify({ baseBranch: 'main', gates: { quick: [], full: [], precheck } }),
        );
      config([]);
      // An eslint config without imports, so the repo's own eslint runs it from the fixture folder.
      fs.writeFileSync(path.join(root, 'eslint.config.mjs'), "export default [{ rules: { 'no-unused-vars': 'error' } }];\n");
      fs.writeFileSync(path.join(root, '.gitignore'), 'queue.config.json\n');
      sh('add', '-A');
      sh('commit', '-q', '-m', 'init');
      sh('checkout', '-q', '-b', 'queue/L');
      // Lint red, syntax fine: node --check passes it, eslint does not.
      fs.writeFileSync(path.join(root, 'broken.mjs'), 'const b = 1;\nexport const a = 2;\n');
      const env = childEnv({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_TIME_LOG: `${root}-times.jsonl` });
      const run = () => spawnSync(process.execPath, [gates, '--precheck'], { cwd: root, encoding: 'utf8', env });

      // gates.precheck [] (the cause of the finding): nothing ran, so the line says OFF, never GREEN; exit 0.
      const off = run();
      expect(off.status, off.stdout + off.stderr).toBe(0);
      expect(off.stdout).not.toMatch(/PRECHECK GREEN/);
      expect(off.stdout).toMatch(/PRECHECK OFF in \d+ s: .*not a green result/);

      // eslint on {changed} (the repo's own eslint, never npx): RED on the .mjs, exit 1.
      const eslint = path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', 'eslint', 'bin', 'eslint.js');
      config([
        { name: 'syntax', command: 'node --check {file}', files: ['*.mjs'] },
        { name: 'eslint', command: `"${process.execPath}" "${eslint}" {changed}`, files: ['*.mjs'] },
      ]);
      const red = run();
      expect(red.status, red.stdout + red.stderr).toBe(1);
      expect(red.stdout).toMatch(/^syntax +GREEN/m);
      expect(red.stdout).toMatch(/^eslint +RED/m);
      expect(red.stdout).toContain('no-unused-vars');
      expect(red.stdout).toMatch(/PRECHECK RED at "eslint"/);

      // The standard checks (gates.precheck null) and a syntax-broken .mjs: RED at the syntax check.
      config(null);
      fs.writeFileSync(path.join(root, 'broken.mjs'), 'export const b = ;\n');
      const syntax = run();
      expect(syntax.status, syntax.stdout + syntax.stderr).toBe(1);
      expect(syntax.stdout).toMatch(/syntax \(node --check\) +RED/);
      expect(syntax.stdout).not.toMatch(/PRECHECK GREEN/);

      // The same broken file with the quick gate in a container: neither the standard checks nor the guard tests run here.
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'test:guards': 'node broken.mjs' } }));
      fs.writeFileSync(
        path.join(root, 'queue.config.json'),
        JSON.stringify({ baseBranch: 'main', protectedPaths: ['broken.mjs'], gates: { quick: ['docker run --rm img npm test'], full: [], precheck: null, raisePaths: ['broken.mjs'] } }),
      );
      const container = run();
      expect(container.status, container.stdout + container.stderr).toBe(0);
      expect(container.stdout).toMatch(/standard checks +SKIP/);
      expect(container.stdout).toMatch(/PRECHECK NOTHING RAN/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(`${root}-times.jsonl`, { force: true });
    }
  });
});
