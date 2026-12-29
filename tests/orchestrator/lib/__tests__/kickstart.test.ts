// =============================================================
// kickstart.test.ts: which checks lib/kickstart.js finds, and which step it says comes next.
// The real commands are in __tests__/kickstartFlow.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const K = require('../../../../plugin/scripts/orchestrator/lib/kickstart.js');

const repo = (files: Record<string, string>) => ({
  exists: (f: string) => f in files,
  read: (f: string) => files[f] ?? null,
});
const commands = (files: Record<string, string>) =>
  K.detectChecks(repo(files)).checks.map((c: { command: string }) => c.command);
const pkg = (scripts: object) => JSON.stringify({ scripts });

describe('detectChecks', () => {
  it('reads package.json scripts, and uses the package manager the lockfile shows', () => {
    const scripts = pkg({ test: 'vitest run', lint: 'eslint .', typecheck: 'tsc', build: 'vite build' });
    expect(commands({ 'package.json': scripts })).toEqual(['npm run typecheck', 'npm run lint', 'npm test', 'npm run build']);
    expect(commands({ 'package.json': scripts, 'pnpm-lock.yaml': '' })).toContain('pnpm test');
  });
  it('does not count the test placeholder from npm init as a check', () => {
    expect(commands({ 'package.json': pkg({ test: 'echo "Error: no test specified" && exit 1' }) })).toEqual([]);
  });
  it('a tsconfig without a script still gives a type check', () => {
    expect(commands({ 'package.json': pkg({}), 'tsconfig.json': '{}' })).toEqual(['npx tsc --noEmit']);
  });
  it('survives a broken package.json', () => {
    expect(commands({ 'package.json': '{ not json' })).toEqual([]);
  });
  it('reads Python tools, run through uv or poetry when the lockfile shows it', () => {
    const toml = '[tool.ruff]\nline-length = 100\n[tool.mypy]\nstrict = true\n';
    expect(commands({ 'pyproject.toml': toml, tests: '' })).toEqual(['mypy .', 'ruff check --no-fix .', 'pytest']);
    expect(commands({ 'pyproject.toml': toml, 'uv.lock': '' })).toEqual(['uv run mypy .', 'uv run ruff check --no-fix .']);
  });
  it('a project whose ruff config has fix = true gets a lint gate that changes no files', () => {
    const lists = K.gateLists(K.detectChecks(repo({ 'pyproject.toml': '[tool.ruff]\nfix = true\n' })).checks);
    expect(lists).toEqual({ quick: ['ruff check --no-fix .'], full: ['ruff check --no-fix .'] });
  });
  it('an unknown stack gives nothing, not a guess', () => {
    expect(K.detectChecks(repo({ 'build.zig': '' }))).toEqual({ stacks: [], checks: [] });
  });
  // U1 (P2): Go, Rust and .NET got empty gates, so their tracks ran no checks.
  it('Go, Rust and .NET get their toolchain commands from the marker file', () => {
    expect(K.detectChecks(repo({ 'go.mod': 'module x\n' }))).toMatchObject({ stacks: ['Go'] });
    expect(commands({ 'go.mod': 'module x\n' })).toEqual(['go vet ./...', 'go test ./...', 'go build ./...']);
    expect(K.gateLists(K.detectChecks(repo({ 'go.mod': '' })).checks).quick).toEqual(['go vet ./...', 'go test ./...']);
    expect(commands({ 'Cargo.toml': '[package]\n' })).toEqual(['cargo test', 'cargo build']);
    const dotnet = { ...repo({}), list: (d: string) => (d === '' ? ['README.md', 'App.sln', 'src'] : []) };
    const found = K.detectChecks(dotnet);
    expect(found.stacks).toEqual(['.NET']);
    expect(found.checks).toEqual([
      { kind: 'test', command: 'dotnet test', source: 'App.sln' },
      { kind: 'build', command: 'dotnet build', source: 'App.sln' },
    ]);
    // Without a folder listing there is no .NET marker to find: nothing, not a guess.
    expect(K.detectChecks(repo({ 'App.csproj': '' })).checks).toEqual([]);
  });

  // SCAN-SETUP-1 (H5): the name of a script says nothing about what it does.
  it('a script that changes files or never ends is left out and named; the next name of that kind is taken', () => {
    const found = (scripts: object) => K.detectChecks(repo({ 'package.json': pkg(scripts) }));
    for (const text of ['eslint . --fix', 'prettier --write .', 'jest --watch', 'jest --watchAll', 'tsc -w', 'concurrently "tsc -w" "x"']) {
      expect(found({ lint: text }), text).toMatchObject({ checks: [], leftOut: [{ script: 'lint', text, source: 'package.json' }] });
    }
    for (const text of ['eslint . --fix-dry-run', 'ng test --watch=false', 'react-scripts test --watchAll=false', 'tsc -b tsconfig-w']) {
      expect(found({ lint: text }), text).toMatchObject({ checks: [{ command: 'npm run lint' }] });
      expect(found({ lint: text }).leftOut, text).toBeUndefined();
    }
    expect(found({ typecheck: 'tsc -w', tsc: 'tsc --noEmit' }).checks).toMatchObject([{ command: 'npm run tsc' }]);
  });

  // SCAN-SETUP-1 (H4): frontend/ and backend/ with nothing at the root gave empty gates.
  describe('one level down', () => {
    const tree = (files: Record<string, string>) => ({
      exists: (f: string) => f in files || Object.keys(files).some((k) => k.startsWith(`${f}/`)),
      read: (f: string) => files[f] ?? null,
      list: (d: string) => [...new Set(Object.keys(files).filter((f) => !d || f.startsWith(`${d}/`)).map((f) => (d ? f.slice(d.length + 1) : f).split('/')[0]))],
    });
    const parts = { 'frontend/package.json': pkg({ test: 'vitest run', build: 'vite build', lint: 'eslint . --fix' }), 'backend/pyproject.toml': '[tool.ruff]\n[tool.pytest]\n' };
    it('every folder with checks is proposed with cd, and the script left out is named with its folder', () => {
      const found = K.detectChecks(tree({ ...parts, 'my api/go.mod': '' }));
      expect(found.stacks).toEqual(['Python', 'Node', 'Go']);
      expect(K.gateLists(found.checks).quick).toEqual(['cd backend && ruff check --no-fix .', 'cd backend && pytest', 'cd frontend && npm test', 'cd "my api" && go vet ./...', 'cd "my api" && go test ./...']);
      expect(found.checks.at(2)).toMatchObject({ source: 'frontend/package.json' });
      expect(found.leftOut).toEqual([{ script: 'lint', text: 'eslint . --fix', source: 'frontend/package.json' }]);
    });
    it('not when the root has a check, not in installed code, and never a name the shell would run', () => {
      expect(K.detectChecks(tree({ ...parts, 'go.mod': '' })).stacks).toEqual(['Go']);
      const name = ['a$', '(b)'].join('');
      expect(K.detectChecks(tree({ 'node_modules/package.json': pkg({ test: 'x' }), [`${name}/go.mod`]: '', 'x&y/go.mod': '', '.x/go.mod': '', 'docs/a.md': '' }))).toEqual({ stacks: [], checks: [] });
    });
  });
});

describe('gateLists', () => {
  it('quick leaves out the build, full has it', () => {
    const lists = K.gateLists([
      { kind: 'test', command: 't' },
      { kind: 'build', command: 'b' },
    ]);
    expect(lists).toEqual({ quick: ['t'], full: ['t', 'b'] });
  });
});

describe('fastProof (DP-3: the delta proof before push, from what the project has)', () => {
  const vitestPkg = (test: string) => ({ 'package.json': JSON.stringify({ scripts: { test }, devDependencies: { vitest: '1' } }) });
  const proof = (files: Record<string, string>, quick: string[] | null = null, deltaProof = true) => {
    const r = repo(files);
    return K.fastProof({ ...r, quick: quick ?? K.gateLists(K.detectChecks(r).checks).quick, deltaProof });
  };
  it('vitest with a plain `vitest run` test gate: ready, and it says how to use it', () => {
    const p = proof(vitestPkg('vitest run'));
    expect(p).toMatchObject({ runner: 'vitest', state: 'ready', command: 'npm test' });
    expect(p.say).toContain('ravenseat gates --delta');
    expect(p.say).toContain('ravenseat gates --full');
  });
  it('vitest, but the test gate is not a plain vitest run: says what to change, never ready', () => {
    const p = proof(vitestPkg('vitest run --coverage'));
    expect(p).toMatchObject({ runner: 'vitest', state: 'not-plain' });
    expect(p.say).toContain('npx vitest run');
    expect(proof(vitestPkg('vitest run'), ['npm run lint'])).toMatchObject({ state: 'not-plain' });
  });
  it('a runner the delta proof cannot read yet (jest, mocha, node --test, pytest): says so, proposes nothing', () => {
    for (const [files, runner] of [
      [{ 'package.json': JSON.stringify({ scripts: { test: 'jest' } }) }, 'jest'],
      [{ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }, 'node --test'],
      [{ 'pyproject.toml': '[tool.pytest.ini_options]\n' }, 'pytest'],
    ] as [Record<string, string>, string][]) {
      const p = proof(files);
      expect(p).toMatchObject({ runner, state: 'other-runner' });
      expect(p.say).toContain(runner);
      expect(p.say).toContain('full gate run');
    }
  });
  it('no runner it knows: says so plainly, proposes nothing', () => {
    expect(proof({ 'go.mod': '' })).toMatchObject({ runner: null, state: 'no-runner' });
    expect(proof({ 'package.json': JSON.stringify({ scripts: { test: 'make check' } }) }).state).toBe('no-runner');
  });
  it('gates.deltaProof off: says it is off, whatever the runner', () => {
    const p = proof(vitestPkg('vitest run'), null, false);
    expect(p.state).toBe('off');
    expect(p.say).toContain('gates.deltaProof');
  });
});

describe('base1: kickstart proposes the targeted vitest quick gate ({base})', () => {
  const vitestPkg = (test: string) => ({ 'package.json': JSON.stringify({ scripts: { test }, devDependencies: { vitest: '1' } }) });
  const T = 'npx vitest run --changed {base} --passWithNoTests';
  it('targetedTest: the test script as a direct vitest command with `--changed {base}`; nothing for other runners or forms', () => {
    expect(K.targetedTest(repo(vitestPkg('vitest run')))).toBe(T);
    expect(K.targetedTest(repo(vitestPkg('vitest --run lib')))).toBe('npx vitest --run lib --changed {base} --passWithNoTests');
    expect(K.targetedTest(repo(vitestPkg('npx vitest run --passWithNoTests')))).toBe('npx vitest run --passWithNoTests --changed {base}');
    for (const test of ['vitest run --coverage', 'npm run unit', 'vitest', 'jest', 'node --test', 'vitest run --changed HEAD~1'])
      expect(K.targetedTest(repo(vitestPkg(test))), test).toBeNull();
    expect(K.targetedTest(repo({ 'pyproject.toml': '[tool.pytest.ini_options]\n' }))).toBeNull();
    expect(K.targetedTest(repo({}))).toBeNull();
  });
  it('gateLists with it: quick gets the targeted test gate, full keeps the whole suite', () => {
    const checks = [
      { kind: 'lint', command: 'npm run lint' },
      { kind: 'test', command: 'npm test' },
      { kind: 'build', command: 'npm run build' },
    ];
    expect(K.gateLists(checks, T)).toEqual({ quick: ['npm run lint', T], full: ['npm run lint', 'npm test', 'npm run build'] });
    expect(K.gateLists(checks, null).quick).toEqual(['npm run lint', 'npm test']);
  });
  it('fastProof: ready with the targeted gate, and says it runs only the related tests; a plain gate gets the hint', () => {
    const r = repo(vitestPkg('vitest run'));
    const p = K.fastProof({ ...r, quick: K.gateLists(K.detectChecks(r).checks, K.targetedTest(r)).quick });
    expect(p).toMatchObject({ runner: 'vitest', state: 'ready', command: T, targeted: T });
    expect(p.say).toContain('only the tests related to the change');
    const plain = K.fastProof({ ...r, quick: ['npm test'] });
    expect(plain).toMatchObject({ state: 'ready', command: 'npm test', targeted: T });
    expect(plain.say).toContain(`\`${T}\``);
    // jest: the delta proof stays "not yet" (it reads vitest's output only); the targeted quick gate is MERGE-REUSE-1's.
    const jest = repo({ 'package.json': JSON.stringify({ scripts: { test: 'jest' } }) });
    expect(K.fastProof({ ...jest, quick: ['npm test'] })).toMatchObject({ state: 'other-runner' });
  });
});

// MERGE-REUSE-1 (owner 13.12): a Jest project got no targeted quick gate (targetedTest was vitest only), so every quick
// gate ran its whole suite. Now the plain jest test script gets `--changedSince {base}`, which gates.mjs fills or drops.
describe('MERGE-REUSE-1: kickstart proposes the targeted jest quick gate ({base})', () => {
  const jestPkg = (test: string, dev = true) =>
    ({ 'package.json': JSON.stringify({ scripts: { test }, ...(dev ? { devDependencies: { jest: '29' } } : {}) }) });
  const J = 'npx jest --changedSince {base} --passWithNoTests';
  const DC = require('../../../../plugin/scripts/orchestrator/lib/deltaClass.js');

  it('a plain jest script gets `--changedSince {base}` and --passWithNoTests once, also without jest in the dependencies', () => {
    expect(K.targetedTest(repo(jestPkg('jest')))).toBe(J);
    expect(K.targetedTest(repo(jestPkg('jest', false)))).toBe(J);
    expect(K.targetedTest(repo(jestPkg('npx jest --passWithNoTests')))).toBe('npx jest --passWithNoTests --changedSince {base}');
    expect(K.targetedTest(repo(jestPkg('jest --runInBand src')))).toBe('npx jest --runInBand src --changedSince {base} --passWithNoTests');
  });

  it('nothing for a jest script that is not a plain run, or for another script form', () => {
    for (const test of [
      'jest --watch',
      'jest --watchAll',
      'jest -o',
      'jest --onlyChanged',
      'jest --changedSince=main',
      'jest --coverage',
      'jest --json --outputFile=r.json',
      'jest && echo ok',
      'cross-env CI=1 jest',
      'npm run unit',
      'jestify',
    ])
      expect(K.targetedTest(repo(jestPkg(test))), test).toBeNull();
  });

  it('gates.mjs fills the jest form with a base and runs the whole suite without one', () => {
    const sha = 'a'.repeat(40);
    expect(DC.fillBase(J, sha)).toMatchObject({ command: `npx jest --changedSince ${sha} --passWithNoTests`, filled: true });
    expect(DC.fillBase(J, null)).toMatchObject({ command: 'npx jest --passWithNoTests', fallback: true });
  });

  it('gateLists puts it in quick; full keeps the whole suite', () => {
    const r = repo(jestPkg('jest'));
    const lists = K.gateLists(K.detectChecks(r).checks, K.targetedTest(r));
    expect(lists.quick).toContain(J);
    expect(lists.full).not.toContain(J);
  });
});

describe('the steps', () => {
  const facts = (own: object = {}) => ({
    git: true, remote: 'github', stacks: ['Node'], checks: [], hasGates: false, ciHosts: [], secretsOk: true, ...own,
  });
  it('CI config found: done, and the title says only what ravenseat knows', () => {
    const ci = K.steps({ facts: facts({ ciHosts: ['GitHub'] }), tasks: [] }).find((s: { key: string }) => s.key === 'ci');
    expect(ci.state).toBe('done');
    expect(ci.title).toContain('CI config found (GitHub)');
    expect(ci.title).toContain('does not check');
    expect(ci.title).not.toContain('Run the checks');
  });
  const next = (f: object, tasks: object[] = []) => K.nextStep(K.steps({ facts: facts(f), tasks }));
  const state = (key: string, f: object, tasks: object[] = []) =>
    K.steps({ facts: facts(f), tasks }).find((s: { key: string }) => s.key === key).state;

  it('no git comes first, and everything else waits', () => {
    expect(next({ git: false, remote: null }).key).toBe('git');
    expect(state('gates', { git: false, remote: null })).toBe('later');
    expect(state('secrets', { git: false, remote: null })).toBe('later');
  });
  it('checks that exist are used before anything is built, without a task', () => {
    const n = next({ checks: [{ kind: 'test', command: 'npm test', source: 'package.json' }] });
    expect(n.key).toBe('gates');
    expect(n.task).toBeUndefined();
    expect(n.how).toContain('npm test');
  });
  it('no checks at all becomes a task', () => {
    expect(next({}).task).toBe('first-check');
  });
  it('CI waits for gates, then is a task on GitHub', () => {
    expect(state('ci', {})).toBe('later');
    expect(next({ hasGates: true }).task).toBe('ci');
  });
  it('without a host CI is not asked of the user, and the text says why', () => {
    const f = { hasGates: true, remote: null };
    expect(next(f)).toBeNull();
    const ci = K.steps({ facts: facts(f) }).find((s: { key: string }) => s.key === 'ci');
    expect(ci.why).toContain('only on this computer');
  });
  it('a task in the queue is queued, a cancelled one stays declined and is not asked again', () => {
    expect(state('ci', { hasGates: true }, [{ id: 'KS-CI', status: 'proposed' }])).toBe('queued');
    expect(state('ci', { hasGates: true }, [{ id: 'KS-CI', status: 'cancelled' }])).toBe('declined');
    expect(next({ hasGates: true }, [{ id: 'KS-CI', status: 'cancelled' }])).toBeNull();
  });
  it('every task is an agent proposal, so it never starts by itself', () => {
    for (const key of ['first-check', 'secrets', 'ci']) {
      const t = K.taskFor(key, facts());
      expect(t.added_by).toContain('agent');
      expect(t.mission).toContain('Never push');
      expect(t.acceptance.length).toBeGreaterThan(0);
    }
  });
});

describe('unrunnableGates (finding #16: one runnable check for doctor and checks)', () => {
  const files = new Set(['/bin/pytest']);
  const posix = { pathValue: '/bin', platform: 'linux', root: '/repo', isFile: (f: string) => files.has(f), join: (...a: string[]) => a.join('/'), resolve: (r: string, f: string) => `${r}/${f}`, delimiter: ':' };
  const pkg = JSON.stringify({ scripts: { test: 'vitest run' } });

  it('names a missing package script and a missing program, with the reason, and passes the rest', () => {
    const r = K.unrunnableGates(['npm test', 'npm run lint', 'pytest -q', 'cargo test', 'npm test'], pkg, posix);
    expect(r.map((x: { command: string; kind: string }) => [x.command, x.kind])).toEqual([
      ['npm run lint', 'script'],
      ['cargo test', 'program'],
    ]);
    expect(r[0].reason).toBe('the script is not in package.json');
    expect(r[1].reason).toBe('cargo is not found on PATH');
  });

  it('counts every npm script as missing without a package.json', () => {
    expect(K.unrunnableGates(['npm test'], null, posix).map((x: { kind: string }) => x.kind)).toEqual(['script']);
  });
});

describe('gatePrograms and programFound (doctor: a gate whose program is not installed, red team 14)', () => {
  const names = (cmds: string[]) => K.gatePrograms(cmds).map((p: { program: string }) => p.program);

  it('takes the first word of each segment, after env assignments, quotes removed', () => {
    expect(names(['pytest -q', 'cargo test && cargo clippy', 'CI=1 RUST_LOG=x go vet ./...', '"C:/Program Files/x/tool.exe" run'])).toEqual([
      'pytest',
      'cargo',
      'go',
      'C:/Program Files/x/tool.exe',
    ]);
    expect(names(['make lint; ruff check . | tee out.txt 2>&1'])).toEqual(['make', 'ruff', 'tee']);
  });

  it('leaves out shell builtins, npm and npx, words the shell expands, and separators inside quotes', () => {
    expect(names(['cd app && echo hi', 'exit 0', 'call x.bat', 'npm test', 'npx tsc --noEmit', '$PYTHON -m pytest', '%PY% x', 'node -e "a || b; c & d"'])).toEqual(['node']);
    // Not a no-op list: pnpm and yarn are separate installs and are looked up.
    expect(names(['pnpm test', 'yarn lint'])).toEqual(['pnpm', 'yarn']);
  });

  it('marks a word with a slash as a path, resolved from the repo root', () => {
    const [p] = K.gatePrograms(['./scripts/check.sh --fast']);
    expect(p).toEqual({ program: './scripts/check.sh', command: './scripts/check.sh --fast', path: true });
  });

  it('SCAN-SETUP-1 (H7): a relative path after a first cd is read from that folder, and after any other cd it is not judged', () => {
    const at = (c: string) => K.gatePrograms([c]).map((p: { program: string; dir?: string }) => [p.program, p.dir]);
    expect(at('cd backend && ./gradlew test')).toEqual([['./gradlew', 'backend']]);
    expect(at('cd "my api" && pytest && /opt/x')).toEqual([['pytest', undefined], ['/opt/x', undefined]]);
    for (const c of ['cd a && cd b && ./x', './y && cd a && ./x', '(cd a && ./x)', 'cd $DIR && ./x', 'cd - && ./x']) expect(at(c).map(([p]: string[]) => p), c).not.toContain('./x');
    const o = { platform: 'linux', root: '/repo', isFile: (f: string) => f === '/repo/backend/./gradlew', join: (...a: string[]) => a.join('/'), resolve: (r: string, f: string) => `${r}/${f}`, delimiter: ':' };
    expect(K.unrunnableGates(['cd backend && ./gradlew test'], null, o)).toEqual([]);
    expect(K.unrunnableGates(['cd backend && ./gone', './gradlew test'], null, o)).toHaveLength(2);
  });

  it('finds a program in a PATH folder (with PATHEXT on Windows) or a path in the repo, never runs it', () => {
    const files = new Set(['/bin/pytest', 'C:\\tools\\cargo.EXE', '/repo/scripts/check.sh']);
    const posix = { pathValue: '/usr/local/bin:/bin', platform: 'linux', root: '/repo', isFile: (f: string) => files.has(f), join: (...a: string[]) => a.join('/'), resolve: (r: string, f: string) => `${r}/${f.replace(/^\.\//, '')}`, delimiter: ':' };
    expect(K.programFound({ program: 'pytest', path: false }, posix)).toBe(true);
    expect(K.programFound({ program: 'cargo', path: false }, posix)).toBe(false);
    expect(K.programFound({ program: './scripts/check.sh', path: true }, posix)).toBe(true);
    expect(K.programFound({ program: './scripts/gone.sh', path: true }, posix)).toBe(false);
    const win = { pathValue: 'C:\\tools;"C:\\other"', pathExt: '.COM;.EXE', platform: 'win32', root: 'C:\\repo', isFile: (f: string) => files.has(f), join: (...a: string[]) => a.join('\\'), resolve: (r: string, f: string) => `${r}\\${f}`, delimiter: ';' };
    expect(K.programFound({ program: 'cargo', path: false }, win)).toBe(true);
    expect(K.programFound({ program: 'pytest', path: false }, win)).toBe(false);
  });
});

describe('detectChecks in a monorepo (TTM-4: workspace layouts)', () => {
  const ws = (extra: Record<string, string> = {}) => {
    const files: Record<string, string> = {
      'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'], scripts: { build: 'turbo run build' } }),
      'packages/a/package.json': JSON.stringify({ name: '@x/a', scripts: { lint: 'eslint .', test: 'vitest run' }, devDependencies: { eslint: '9' } }),
      'packages/b/package.json': JSON.stringify({ name: '@x/b', scripts: { build: 'tsc' } }),
      ...extra,
    };
    return {
      exists: (f: string) => f in files || Object.keys(files).some((k) => k.startsWith(`${f}/`)),
      read: (f: string) => files[f] ?? null,
      list: (dir: string) => Object.keys(files).filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
    };
  };
  it('a fixture monorepo with eslint only in packages/a: the lint and test checks of that package are seen', () => {
    const found = K.detectChecks(ws());
    expect(found.checks).toEqual([
      { kind: 'lint', command: 'npm run lint --workspace=packages/a', source: 'packages/a/package.json' },
      { kind: 'test', command: 'npm test --workspace=packages/a', source: 'packages/a/package.json' },
      { kind: 'build', command: 'npm run build', source: 'package.json' },
    ]);
    // the packages are listed with their check scripts
    expect(found.workspace).toMatchObject({
      tools: ['npm'],
      packages: [
        { dir: 'packages/a', name: '@x/a', scripts: { lint: 'eslint .', test: 'vitest run' } },
        { dir: 'packages/b', name: '@x/b', scripts: { build: 'tsc' } },
      ],
      more: 0,
    });
  });
  it('runs a package script the way the package manager selects a workspace', () => {
    const lint = (extra: Record<string, string>) => K.detectChecks(ws(extra)).checks.find((c: { kind: string }) => c.kind === 'lint').command;
    expect(lint({ 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n" })).toBe('pnpm --filter @x/a run lint');
    expect(lint({ 'yarn.lock': '' })).toBe('yarn workspace @x/a run lint');
  });
  it('a root check of the same kind wins: package checks only fill a kind the root lacks', () => {
    const files = ws({ 'package.json': JSON.stringify({ workspaces: ['packages/*'], scripts: { lint: 'turbo run lint' } }) });
    expect(K.detectChecks(files).checks.map((c: { command: string }) => c.command)).toEqual([
      'npm run lint',
      'npm test --workspace=packages/a',
      'npm run build --workspace=packages/b',
    ]);
  });
  it('a workspace gate is not taken for a missing root script', () => {
    const root = JSON.stringify({ workspaces: ['packages/*'], scripts: {} });
    expect(K.missingScripts(['npm run lint --workspace=packages/a', 'npm test -w packages/a', 'npm run lint'], root)).toEqual(['npm run lint']);
  });
});
