// ECO-2: Ravenseat beyond Node. pnpm from pnpm-lock.yaml (lib/workspaces.js managerOf), kickstart's proposals from a
// Makefile, justfile or Taskfile.yml (lib/kickstart.js detectChecks) and the targeted runs heavy --now and the fast lane
// accept for pytest, go test, cargo test, jest and dotnet test (lib/gateQueue.js isTargetedRun). Pure: no process starts.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const WS = require('../../../../plugin/scripts/orchestrator/lib/workspaces.js');
const K = require('../../../../plugin/scripts/orchestrator/lib/kickstart.js');
const GQ = require('../../../../plugin/scripts/orchestrator/lib/gateQueue.js');

/** A project on no disk: the file names with their text; a read of any other file is noted. */
function fsOf(files: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads,
    exists: (f: string) => Object.prototype.hasOwnProperty.call(files, f),
    read: (f: string) => {
      reads.push(f);
      return Object.prototype.hasOwnProperty.call(files, f) ? files[f] : null;
    },
    list: (d: string) => (d === '' ? Object.keys(files).filter((f) => !f.includes('/')) : []),
  };
}

describe('pnpm from pnpm-lock.yaml (acceptance 1)', () => {
  it('a repo with pnpm-lock.yaml and no pnpm-workspace.yaml is pnpm', () => {
    const fs = fsOf({ 'package.json': JSON.stringify({ workspaces: ['packages/*'] }), 'pnpm-lock.yaml': '', 'yarn.lock': '' });
    expect(WS.managerOf(fs.exists)).toBe('pnpm');
    expect(WS.readWorkspaces(fs)?.tools).toEqual(['pnpm']);
  });
  it('the other lockfiles keep their manager', () => {
    expect(WS.managerOf(fsOf({ 'yarn.lock': '' }).exists)).toBe('yarn');
    expect(WS.managerOf(fsOf({ 'bun.lock': '' }).exists)).toBe('bun');
    expect(WS.managerOf(fsOf({}).exists)).toBe('npm');
  });
});

describe('kickstart reads Makefile, justfile and Taskfile targets (acceptance 2)', () => {
  const commands = (files: Record<string, string>) => K.detectChecks(fsOf(files)).checks.map((c: { command: string }) => c.command);

  it('a Makefile target named test, check or lint is proposed as make <target>, and a variable is no target', () => {
    const mk = 'CC := gcc\n.PHONY: test lint\nbuild:\n\tgo build\ntest: build\n\tgo test ./...\nlint check:\n\tgolangci-lint run\nfmt:\n\tgofmt -w .\n';
    const found = K.detectChecks(fsOf({ 'go.mod': 'module x', Makefile: mk }));
    expect(found.checks).toEqual(
      expect.arrayContaining([
        { kind: 'test', command: 'make test', source: 'Makefile' },
        { kind: 'lint', command: 'make lint', source: 'Makefile' },
        { kind: 'check', command: 'make check', source: 'Makefile' },
        { kind: 'format', command: 'make fmt', source: 'Makefile' },
      ]),
    );
    // the Makefile's own test and lint replace go's; go build stays
    expect(found.checks.map((c: { command: string }) => c.command)).not.toContain('go test ./...');
    expect(found.checks.map((c: { command: string }) => c.command)).toContain('go build ./...');
    expect(commands({ Makefile: 'CC := gcc\nX = a:b\n' })).toEqual([]);
  });

  it('a justfile recipe (with arguments or a quiet @) is proposed as just <recipe>', () => {
    const just = 'set shell := ["bash", "-c"]\nalias t := test\n\n@check:\n    cargo clippy\ntest *args: check\n    cargo test {{args}}\ntypecheck:\n    mypy .\n';
    expect(commands({ justfile: just })).toEqual(['just typecheck', 'just check', 'just test']);
  });

  it('a Taskfile.yml task one level under tasks: is proposed as task <name>', () => {
    const yml = "version: '3'\nvars:\n  test: x\ntasks:\n  lint:\n    cmds:\n      - ruff check .\n  test:\n    cmds:\n      - pytest\n    deps: [lint]\n  build: go build\n";
    expect(commands({ 'Taskfile.yml': yml })).toEqual(['task lint', 'task test']);
  });

  it('the first file with a target wins, and the gate lists take test, check and lint but never fmt', () => {
    const found = K.detectChecks(fsOf({ Makefile: 'test:\n\tx\nfmt:\n\tx\n', justfile: 'test:\n  y\ncheck:\n  y\n' }));
    expect(found.checks.map((c: { command: string }) => c.command)).toEqual(['make test', 'make fmt', 'just check']);
    expect(K.gateLists(found.checks)).toEqual({ quick: ['make test', 'just check'], full: ['make test', 'just check'] });
    // a targeted vitest form stands in for a package.json test only, not for make test
    expect(K.gateLists(found.checks, 'npx vitest run --changed {base}').quick).toEqual(['make test', 'just check']);
  });

  it('reads the files through the given fs only, and proposes the target from its text without running it', () => {
    // lib/kickstart.js loads no child_process: the proposal must come from the read text, never from a run.
    const fs = fsOf({ Makefile: 'test:\n\trm -rf /\n' });
    const found = K.detectChecks(fs);
    expect(fs.reads).toContain('Makefile');
    expect(found.checks.map((c: { command: string }) => c.command)).toEqual(['make test']);
  });

  it('proposes .venv and target as sharedLinks only when they exist, as a proposal line', () => {
    expect(K.detectChecks(fsOf({ 'pyproject.toml': '', '.venv': '' })).sharedLinks).toEqual([expect.objectContaining({ path: '.venv' })]);
    expect(K.detectChecks(fsOf({ 'Cargo.toml': '', target: '' })).sharedLinks).toEqual([expect.objectContaining({ path: 'target' })]);
    expect(K.detectChecks(fsOf({ 'Cargo.toml': '' })).sharedLinks).toBeUndefined();
  });

  it('shows the sharedLinks proposal as a step the owner reads, never a task or the next step (gap M1)', () => {
    const facts = { git: true, hasGates: true, checks: [], ciHosts: ['github'], secretsOk: true, ...K.detectChecks(fsOf({ 'pyproject.toml': '', '.venv': '' })) };
    const list = K.steps({ facts });
    const links = list.find((s: { key: string }) => s.key === 'links');
    expect(links).toMatchObject({ state: 'later' });
    expect(links.title).toContain('".venv"');
    expect(links.task).toBeUndefined();
    expect(K.nextStep(list)).toBeNull();
    expect(K.steps({ facts: { ...facts, sharedLinks: undefined } }).some((s: { key: string }) => s.key === 'links')).toBe(false);
  });
});

describe('heavy --now accepts targeted runs beyond vitest (acceptance 3)', () => {
  const t = (w: string | string[]) => GQ.isTargetedRun(Array.isArray(w) ? w : [w], 5);
  /** A jest run with --runTestsByPath, so a false result comes from the rule under test, not the missing flag. */
  const J = (...w: string[]) => ['npx', 'jest', '--runTestsByPath', ...w];

  it('pytest with test files or node ids', () => {
    expect(t(['pytest', 'tests/test_a.py'])).toBe(true);
    expect(t(['python', '-m', 'pytest', 'tests/test_a.py::TestX::test_y[1-2]', '-q'])).toBe(true);
    expect(t(['uv', 'run', 'pytest', '-x', 'pkg/b_test.py'])).toBe(true);
    // fix 3 (sec r3): any `--` after the runner, and a non-literal target, are not targeted
    expect(t(['pytest', '--', 'tests/test_a.py'])).toBe(false);
    expect(t('pytest tests/test_a.py::TestX::test_y[1-2]')).toBe(false);
    expect(t(['pytest', 'tests/test_*.py'])).toBe(false);
    // fix 2: a flag with a value goes to the machine queue
    expect(t(['pytest', '-k', 'a and not b', 'pkg/b_test.py'])).toBe(false);
    expect(t('pytest')).toBe(false);
    expect(t(['pytest', 'tests'])).toBe(false);
    expect(t(['pytest', '-k', 'slow'])).toBe(false);
    expect(t(['pytest', '-f', 'tests/test_a.py'])).toBe(false);
  });

  it('go test with named packages, never ./...', () => {
    expect(t(['go', 'test', './pkg/a'])).toBe(true);
    expect(t(['go', 'test', '-v', '-race', './pkg/a/...'])).toBe(true);
    expect(t(['go', 'test', '-run', 'TestA', './pkg/a'])).toBe(false);
    expect(t(['go', 'test', '--v', './pkg/a'])).toBe(false);
    expect(t('go test ./...')).toBe(false);
    expect(t(['go', 'test', 'all'])).toBe(false);
    expect(t(['go', 'test', './pkg/../..'])).toBe(false);
    expect(t(['go', 'test'])).toBe(false);
    expect(t(['go', 'test', '-exec', 'x', './pkg/a'])).toBe(false);
  });

  it('cargo test with -p <crate> or --test <name> only', () => {
    expect(t(['cargo', 'test', '-p', 'core'])).toBe(true);
    expect(t(['cargo', 'test', '--package', 'core', '--release'])).toBe(true);
    expect(t(['cargo', 'test', '--test', 'integration', '--locked'])).toBe(true);
    // fix 1 and 2 (sec M2): a name filter substring-matches every crate; --lib/--bins/--tests run the whole workspace
    expect(t(['cargo', 'test', 'parses_header'])).toBe(false);
    expect(t(['cargo', 'test', 'e'])).toBe(false);
    expect(t(['cargo', 'test', '-p', 'core', 'a'])).toBe(false);
    expect(t(['cargo', 'test', '--lib'])).toBe(false);
    expect(t(['cargo', 'test', '--bins', '--tests'])).toBe(false);
    expect(t(['cargo', 'test', '-p', 'core', '--', '--nocapture'])).toBe(false);
    expect(t(['cargo', 'test', '-p', 'core', '--', '--test-threads', '2'])).toBe(false);
    expect(t('cargo test')).toBe(false);
    expect(t(['cargo', 'test', '--workspace', '-p', 'core'])).toBe(false);
    expect(t(['cargo', 'test', '-p', 'core', '--', '--ignored'])).toBe(false);
  });

  it('jest with test files', () => {
    expect(t(['npx', 'jest', '--runTestsByPath', 'src/a.test.ts', 'src/b.spec.js'])).toBe(true);
    expect(t(['npx', 'jest', '--runInBand', '--runTestsByPath', 'src/a.test.ts'])).toBe(true);
    // fix 2 (sec r2 M1): jest array options take the next words, so a value flag is never targeted
    // each negative case carries --runTestsByPath, so only the rule under test makes it false (KS-S44 r1)
    expect(t(J('-t', 'name', 'src/a.test.ts'))).toBe(false);
    expect(t(J('--selectProjects', 'p', 'src/a.test.ts'))).toBe(false);
    expect(t(J('--silent', 'src/a.test.ts'))).toBe(false);
    expect(t('npx jest --runTestsByPath')).toBe(false);
    expect(t(J('src'))).toBe(false);
    expect(t(J('--watch', 'src/a.test.ts'))).toBe(false);
  });

  it('dotnet test with a test project', () => {
    expect(t(['dotnet', 'test', 'tests/A.Tests/A.Tests.csproj', '--no-build'])).toBe(true);
    expect(t(['dotnet', 'test', 'tests/A.Tests/A.Tests.csproj', '--filter', 'Name=B'])).toBe(false);
    expect(t('dotnet test')).toBe(false);
    expect(t(['dotnet', 'test', 'All.sln'])).toBe(false);
    expect(t(['dotnet', 'test', '--filter', 'Name=B'])).toBe(false);
    expect(t(['dotnet', 'test', 'A.Tests.csproj', '--filter', '$(calc)'])).toBe(false);
  });

  it('a flag off the runner allow list makes no targeted run (fix 1, sec M1)', () => {
    expect(t(J('--testPathPattern=.', 'src/a.test.ts'))).toBe(false);
    expect(t(J('--testPathPattern', '.', 'src/a.test.ts'))).toBe(false);
    expect(t(J('--findRelatedTests', 'src/a.test.ts'))).toBe(false);
    expect(t(['go', 'test', '--exec=./x', './pkg/a'])).toBe(false);
    expect(t(['go', 'test', '-exec', './x', './pkg/a'])).toBe(false);
    expect(t(['go', 'test', '--toolexec=./x', './pkg/a'])).toBe(false);
    expect(t(['cargo', 'test', '-p', 'core', '--config=build.rustc-wrapper=./x'])).toBe(false);
    expect(t(['cargo', 'test', '-p', 'core', '--workspace'])).toBe(false);
    expect(t(['pytest', '-o', 'addopts=tests', 'tests/test_a.py'])).toBe(false);
    expect(t(['pytest', '-p', 'evil', 'tests/test_a.py'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '--changed', 'a.test.ts'])).toBe(false);
    expect(t(['dotnet', 'test', 'A.Tests.csproj', '--unknown'])).toBe(false);
  });

  it('flags on the short no-value lists stay accepted; any other flag or a value is not (fix 2)', () => {
    expect(t(['npx', 'jest', '--runInBand', '--ci', '--runTestsByPath', 'src/a.test.ts'])).toBe(true);
    expect(t(['pytest', '-q', '-x', 'tests/test_a.py'])).toBe(true);
    expect(t(['pytest', '-rA', 'tests/test_a.py'])).toBe(false);
    expect(t(['go', 'test', '-v', '-failfast', './pkg/a'])).toBe(true);
    expect(t(['go', 'test', '-v', '--run=TestA', './pkg/a'])).toBe(false);
    expect(t(['cargo', 'test', '--test', 'api', '--no-fail-fast'])).toBe(true);
    expect(t(['dotnet', 'test', 'A.Tests.csproj', '--no-build', '--filter=Name=B'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', 'a.test.ts', '--reporter=dot', '--bail=1', '--run'])).toBe(true);
    // sec r2 M1: vitest --bail and --silent take a value, so `--bail a.test.ts` would run the whole suite
    expect(t(['npx', 'vitest', 'run', '--bail', 'a.test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '--silent', 'a.test.ts'])).toBe(false);
  });

  it('go ... only as a trailing /... below the repo root (fix 1, sec L1)', () => {
    expect(t(['go', 'test', './a...'])).toBe(false);
    expect(t(['go', 'test', './a.../b'])).toBe(false);
    expect(t(['go', 'test', './...'])).toBe(false);
    expect(t(['go', 'test', './pkg/a/...'])).toBe(true);
  });

  it('a chained, piped or too-long run is still refused, whatever the runner', () => {
    expect(t('pytest tests/test_a.py && rm -rf x')).toBe(false);
    expect(t('go test ./pkg/a | tail -5')).toBe(false);
    expect(t(['cargo', 'test', '-p', 'a;b'])).toBe(false);
    expect(t(['pytest', 'test_1.py', 'test_2.py', 'test_3.py', 'test_4.py', 'test_5.py', 'test_6.py'])).toBe(false);
    expect(t(['go', 'test', './a', './b', './c', './d', './e', './f'])).toBe(false);
    expect(t(['bash', '-c', 'pytest tests/test_a.py'])).toBe(false);
  });

  it('fails closed on a `--` after the runner and on glob or regex characters in a target (fix 3, sec r3)', () => {
    expect(t(J('a*.test.ts'))).toBe(false);
    expect(t(J('src/a.test.ts?'))).toBe(false);
    expect(t(J('src/(a|b).test.ts'))).toBe(false);
    expect(t('npx jest --runTestsByPath src/*.test.ts')).toBe(false);
    expect(t(['npx', 'vitest', 'run', 'src/[ab].test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', 'src/{a,b}.test.ts'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', '--', 'a.test.ts'])).toBe(false);
    expect(t(['dotnet', 'test', '--', 'A.csproj'])).toBe(false);
    expect(t(['dotnet', 'test', 'A.Tests.csproj', '--'])).toBe(false);
    expect(t(['npx', 'vitest', 'run', 'lib\\__tests__\\b.test.ts'])).toBe(true);
  });

  it('a backslash in a jest target is a regex escape, so it is not targeted (fix 4, sec r4 M1)', () => {
    expect(t(J('\\S.test.ts'))).toBe(false);
    expect(t(J('\\w.test.ts'))).toBe(false);
    expect(t(J('\\b.test.ts'))).toBe(false);
    expect(t(J('src\\a.test.ts'))).toBe(false);
    expect(t(['npx', 'jest', '--runTestsByPath', 'src/a.test.ts'])).toBe(true);
    expect(t(['npx', 'vitest', 'run', 'C:\\p\\tests\\a.test.ts'])).toBe(true);
  });

  it('jest is targeted only with --runTestsByPath, so a word is an exact path, never an unanchored regex (cicd-RV85)', () => {
    // without it jest reads `e.test.ts` as a regex that matches every file ending in e.test.ts (and . is any character)
    expect(t(['npx', 'jest', 'e.test.ts'])).toBe(false);
    expect(t(['npx', 'jest', 'src/a.test.ts'])).toBe(false);
    expect(t(['npx', 'jest', '--ci', 'a/e.test.ts'])).toBe(false);
    expect(t(['npx', 'jest', '--runTestsByPath', 'e.test.ts'])).toBe(true);
    expect(t(['npx', 'jest', 'src/a.test.ts', '--runTestsByPath'])).toBe(true);
    expect(t(['npx', 'jest', '--runTestsByPath'])).toBe(false);
    expect(t(['npx', 'jest', '--runTestsByPath=false', 'src/a.test.ts'])).toBe(false);
  });

  it('a vitest run keeps its rule', () => {
    expect(t(['npx', 'vitest', 'run', 'a.test.ts', '-t', 'pytest'])).toBe(true);
    expect(t(['npx', 'vitest', 'run'])).toBe(false);
  });
});
