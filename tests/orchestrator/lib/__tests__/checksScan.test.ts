// =============================================================
// checksScan.test.ts: reading what a project has for checking its code (lib/checksScan.js). Files come in as values.
//
// Locks: (1) a command line is classified by what it runs; (2) a workflow gives triggers, jobs and commands, also in a block
// and with odd input; (3) `npm run x` counts as what the script does; (4) where a check runs is told apart (CI, gate, script,
// hook); (5) npm's placeholder test is not a check.
// =============================================================
import { describe, expect, it } from 'vitest';

const { classify, parseWorkflow, scan } = require('../../../../plugin/scripts/orchestrator/lib/checksScan.js');

const fsLike = (files: Record<string, string>) => ({
  exists: (f: string) => f in files,
  read: (f: string) => files[f] ?? null,
  list: (dir: string) => Object.keys(files).filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)),
});
const placesOf = (r: { kinds: { key: string; places: { where: string }[] }[] }, key: string) =>
  [...new Set(r.kinds.find((k) => k.key === key)?.places.map((p) => p.where))];

const WORKFLOW = `name: ci
on:
  push:
    branches: [main]
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      # npm run lint is a comment here
      - run: npm ci
      - name: checks
        run: |
          npm run check
          npm test
  scan:
    steps:
      - uses: github/codeql-action/analyze@v3
`;

describe('classify', () => {
  it('reads the common tools, and a line can be several kinds', () => {
    expect(classify('npx vitest run --coverage')).toEqual(['test', 'coverage']);
    expect(classify('pnpm run typecheck')).toEqual(['types']);
    expect(classify('ruff check .')).toEqual(['lint']);
    expect(classify('uses: gitleaks/gitleaks-action@v2')).toEqual(['secret-scan']);
    expect(classify('npm audit --production')).toEqual(['audit']);
  });
  it('does not read a check into an install or a word that only looks like one', () => {
    expect(classify('npm ci')).toEqual([]);
    expect(classify('echo contest')).toEqual([]);
  });
  it('classifies prettier --check only as format (not lint) and test-phases runners as test (3.1b)', () => {
    expect(classify('npx prettier --check .')).toEqual(['format']);
    expect(classify('node scripts/test-phases.mjs --quick')).toEqual(['test']);
  });
});

describe('parseWorkflow', () => {
  it('finds the triggers, the jobs and the commands, without the comment', () => {
    const w = parseWorkflow(WORKFLOW);
    expect(w.triggers).toEqual(['push', 'pull_request']);
    expect(w.jobs.map((j: { name: string }) => j.name)).toEqual(['test', 'scan']);
    expect(w.jobs[0].commands).toEqual(['actions/checkout@v4', 'npm ci', 'npm run check', 'npm test']);
  });
  it('reads the short forms of on, and gives less rather than an error on odd input', () => {
    expect(parseWorkflow('on: [push, pull_request]\n').triggers).toEqual(['push', 'pull_request']);
    expect(parseWorkflow('"on": push\n').triggers).toEqual(['push']);
    expect(parseWorkflow(null)).toEqual({ triggers: [], jobs: [] });
    expect(parseWorkflow('{{{not yaml\n  - : :\n').jobs).toEqual([]);
  });
  it('handles Windows line endings', () => {
    expect(parseWorkflow(WORKFLOW.replace(/\n/g, '\r\n')).jobs[0].commands).toContain('npm test');
  });
});

describe('scan', () => {
  const files = {
    'package.json': JSON.stringify({ scripts: { test: 'vitest run', check: 'tsc --noEmit && eslint .', build: 'vite build' } }),
    '.github/workflows/ci.yml': WORKFLOW,
    '.github/dependabot.yml': 'version: 2\n',
    '.husky': '',
  };
  const r = scan({ ...fsLike(files), gates: { quick: ['npm test'] } });

  it('tells where each check runs', () => {
    expect(placesOf(r, 'test')).toEqual(['ci', 'script', 'gate']);
    expect(placesOf(r, 'build')).toEqual(['script']);
    expect(placesOf(r, 'security')).toEqual(['ci']);
    expect(placesOf(r, 'dep-updates')).toEqual(['config']);
    expect(placesOf(r, 'hooks')).toEqual(['hook']);
  });
  it('marks a gate that cannot run, with the reason, and never as in place (finding #16)', () => {
    const pkg = { 'package.json': JSON.stringify({ scripts: { build: 'vite build' } }) };
    const unrunnable = [{ command: 'npm test', reason: 'the script is not in package.json' }];
    const s = scan({ ...fsLike(pkg), gates: { quick: ['npm test', 'npm run lint'] }, unrunnable });
    const test = s.kinds.find((k: { key: string }) => k.key === 'test');
    expect(test.places).toEqual([{ where: 'gate', file: 'queue.config.json', job: null, command: 'npm test', notRunnable: 'the script is not in package.json' }]);
  });
  it('counts `npm run check` as what the script does', () => {
    expect(placesOf(r, 'types')).toContain('ci');
    expect(placesOf(r, 'lint')).toContain('ci');
  });
  it('gives one card per CI file, with triggers and jobs', () => {
    expect(r.ci).toEqual([{ host: 'GitHub Actions', file: '.github/workflows/ci.yml', triggers: ['push', 'pull_request'], jobs: ['test', 'scan'] }]);
  });
  it('reads another host by its lines', () => {
    const gitlab = scan(fsLike({ '.gitlab-ci.yml': 'test:\n  script:\n    - pytest\n# - eslint .\n' }));
    expect(gitlab.ci[0].host).toBe('GitLab CI');
    expect(placesOf(gitlab, 'test')).toEqual(['ci']);
    expect(placesOf(gitlab, 'lint')).toEqual([]);
  });
  it('shows a package.json check once, unless the script itself says nothing', () => {
    const rows = (test: string) =>
      scan({
        ...fsLike({ 'package.json': JSON.stringify({ scripts: { test } }) }),
        checks: [{ kind: 'test', command: 'npm test', source: 'package.json' }],
      }).kinds[0].places.map((p: { command: string }) => p.command);
    expect(rows('vitest run')).toEqual(['test: vitest run']);
    expect(rows('node run-tests.js')).toEqual(['npm test']);
  });
  it('does not count the placeholder from npm init, and an empty project has nothing', () => {
    const placeholder = scan(fsLike({ 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }));
    expect(placeholder.kinds).toEqual([]);
    expect(scan(fsLike({}))).toMatchObject({ ci: [], kinds: [], hasDatabase: false, hasMigrations: false, unpinnedActions: 0, envFile: false });
  });
});

describe('the database, the actions and the project facts (spor 3)', () => {
  it('db is a kind of check: pg_prove, pgtap, supabase test db and sqlx test, and the usual probe folders', () => {
    for (const c of ['pg_prove -d app supabase/tests', 'supabase test db', 'cargo sqlx test', 'psql -c "create extension pgtap"'])
      expect(classify(c), c).toContain('db');
    expect(classify('supabase db push')).not.toContain('db');
    const r = scan(fsLike({ 'supabase/tests/rls.sql': 'select plan(1);', 'package.json': JSON.stringify({ scripts: { 'test:db': 'supabase test db' } }) }));
    expect(placesOf(r, 'db').sort()).toEqual(['config', 'script']);
  });

  it('a database: migrations.folder, or supabase/, prisma/, migrations/ or db/migrations/; migrations set up: one of their folders', () => {
    expect(scan(fsLike({ 'supabase/config.toml': '' }))).toMatchObject({ hasDatabase: true, hasMigrations: false });
    expect(scan(fsLike({ 'prisma/migrations/1/migration.sql': '' }))).toMatchObject({ hasDatabase: true, hasMigrations: true });
    expect(scan(fsLike({ 'db/migrations/001.sql': '' }))).toMatchObject({ hasDatabase: true, hasMigrations: true });
    expect(scan({ ...fsLike({ 'db/schema/001.sql': '' }), migrationsFolder: 'db/schema' })).toMatchObject({ hasDatabase: true, hasMigrations: true });
    expect(scan(fsLike({ 'src/index.ts': '' }))).toMatchObject({ hasDatabase: false, hasMigrations: false });
  });

  it('counts the `uses:` lines on a tag or branch (including quoted), not a SHA, a local step or a docker image', () => {
    const sha = 'a'.repeat(40);
    const wf = `on: push
jobs:
  t:
    steps:
      - uses: actions/checkout@v4
      - uses: "actions/cache@v4"
      - uses: actions/setup-node@${sha} # v4
      - uses: ./local-action
      - uses: docker://alpine:3
      - uses: org/repo/sub@main
`;
    expect(scan(fsLike({ '.github/workflows/ci.yml': wf })).unpinnedActions).toBe(3);
  });

  it('reads gates.precheck and gates.byClass alongside quick and full', () => {
    const r = scan({
      ...fsLike({}),
      gates: { quick: [], full: [], precheck: ['npx eslint .'], byClass: { U: ['npx tsc --noEmit'] } },
    });
    expect(placesOf(r, 'lint')).toEqual(['gate']);
    expect(placesOf(r, 'types')).toEqual(['gate']);
  });

  it('WEEKEND-LOW-1: a gate written as an object row counts, with its command and its not-runnable reason', () => {
    const gates = {
      quick: [{ cmd: 'npx eslint .', paths: ['src/'] }],
      full: [{ cmd: 'npx vitest run' }],
      precheck: [{ name: 'types', command: 'npx tsc --noEmit', files: ['*.ts'] }, null, {}],
      byClass: { U: [{ cmd: 'gitleaks detect', paths: ['src/'] }], K: 'odd' },
    };
    const r = scan({ ...fsLike({}), gates, unrunnable: [{ command: 'gitleaks detect', reason: 'gitleaks is not found on PATH' }] });
    for (const key of ['lint', 'test', 'types', 'secret-scan']) expect(placesOf(r, key), key).toEqual(['gate']);
    const place = (key: string) => r.kinds.find((k: { key: string }) => k.key === key).places[0];
    expect(place('types').command).toBe('npx tsc --noEmit');
    expect(place('secret-scan').notRunnable).toBe('gitleaks is not found on PATH');
  });

  it('the runtime is pinned by a version file, engines, requires-python or the go line', () => {
    expect(scan(fsLike({ 'package.json': '{}' })).runtimePinned).toBe(false);
    expect(scan(fsLike({ 'package.json': '{}', '.nvmrc': '20' })).runtimePinned).toBe(true);
    expect(scan(fsLike({ 'package.json': JSON.stringify({ engines: { node: '>=20' } }) })).runtimePinned).toBe(true);
    expect(scan(fsLike({ 'pyproject.toml': '[project]\nrequires-python = ">=3.11"\n' })).runtimePinned).toBe(true);
    expect(scan(fsLike({ 'go.mod': 'module x\n\ngo 1.22\n' })).runtimePinned).toBe(true);
  });

  it('a formatter and an unused-code finder are found in commands, config files and dependencies', () => {
    expect(placesOf(scan(fsLike({ '.prettierrc': '{}' })), 'format')).toEqual(['config']);
    expect(placesOf(scan(fsLike({ 'package.json': JSON.stringify({ devDependencies: { knip: '5' } }) })), 'unused')).toEqual(['config']);
    expect(placesOf(scan(fsLike({ 'pyproject.toml': '[tool.black]\nline-length = 100\n' })), 'format')).toEqual(['config']);
    expect(classify('cargo fmt --check')).toContain('format');
    expect(placesOf(scan(fsLike({ 'package.json': JSON.stringify({ scripts: { lint: 'eslint .' } }) })), 'format')).toEqual([]);
  });

  it('TTM-2: Oxlint counts as a linter and Oxfmt as a formatter (marked beta), from config files, dependencies and commands', () => {
    for (const f of ['.oxlintrc.json', '.oxlintrc.jsonc', 'oxlint.config.ts', 'oxlint.config.mts']) {
      const r = scan(fsLike({ [f]: '{}' }));
      expect(placesOf(r, 'lint'), f).toEqual(['config']);
      expect(r.kinds.find((k: { key: string }) => k.key === 'lint').places[0].beta, f).toBeUndefined();
    }
    for (const f of ['.oxfmtrc.json', '.oxfmtrc.jsonc', 'oxfmt.config.ts', 'oxfmt.config.mts']) {
      const r = scan(fsLike({ [f]: '{}' }));
      expect(placesOf(r, 'format'), f).toEqual(['config']);
      expect(r.kinds.find((k: { key: string }) => k.key === 'format').places[0].beta, f).toBe(true);
    }
    const deps = scan(fsLike({ 'package.json': JSON.stringify({ devDependencies: { oxlint: '1', oxfmt: '0.1' } }) }));
    expect(placesOf(deps, 'lint')).toEqual(['config']);
    expect(placesOf(deps, 'format')).toEqual(['config']);
    expect(deps.kinds.find((k: { key: string }) => k.key === 'format').places).toEqual([{ where: 'config', file: 'package.json', job: null, command: 'oxfmt', beta: true }]);
    expect(classify('npx oxlint --deny-warnings')).toEqual(['lint']);
    expect(classify('oxfmt --check')).toEqual(['format']);
    const script = scan(fsLike({ 'package.json': JSON.stringify({ scripts: { fmt: 'oxfmt --check' } }) }));
    expect(script.kinds.find((k: { key: string }) => k.key === 'format').places[0]).toMatchObject({ where: 'script', beta: true });
    // Prettier is no beta, and a word that only contains the name is no Oxc tool.
    expect(scan(fsLike({ '.prettierrc': '{}' })).kinds[0].places[0].beta).toBeUndefined();
    for (const c of ['node boxlint.js', 'echo oxfmtx']) expect(classify(c), c).toEqual([]);
  });

  it('a copy detector is found in commands, its config file and dependencies, and a lookalike word is not one', () => {
    // 0k B2: the duplication-tool card shows only while no copy detector runs in CI, so the scan must see one.
    for (const c of ['npx jscpd --threshold 5 src', 'pylint --disable=all --enable=duplicate-code app', 'pmd cpd --minimum-tokens 100 --dir src', 'dupl -t 100 .'])
      expect(classify(c), c).toContain('duplication');
    expect(placesOf(scan(fsLike({ '.jscpd.json': '{}' })), 'duplication')).toEqual(['config']);
    expect(placesOf(scan(fsLike({ 'package.json': JSON.stringify({ devDependencies: { jscpd: '4' } }) })), 'duplication')).toEqual(['config']);
    const wf = 'on: push\njobs:\n  dup:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx jscpd src\n';
    expect(placesOf(scan(fsLike({ '.github/workflows/ci.yml': wf })), 'duplication')).toEqual(['ci']);
    for (const c of ['node scripts/duplicate.js', 'echo duplicates', 'npm run dedupe']) expect(classify(c), c).not.toContain('duplication');
  });

  it('.env and its example', () => {
    expect(scan(fsLike({ '.env': 'A=1' }))).toMatchObject({ envFile: true, envExample: false });
    expect(scan(fsLike({ '.env': 'A=1', '.env.sample': 'A=' }))).toMatchObject({ envFile: true, envExample: true });
  });
});

describe('scan in a monorepo (TTM-4: workspace layouts)', () => {
  const files = {
    'package.json': JSON.stringify({ name: 'root', private: true, scripts: { build: 'turbo run build' } }),
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'turbo.json': '{}',
    'packages/a/package.json': JSON.stringify({ name: '@x/a', scripts: { lint: 'eslint .' }, devDependencies: { eslint: '9', prettier: '3' } }),
    'packages/a/.oxlintrc.json': '{}',
    'packages/b/package.json': JSON.stringify({ name: '@x/b', scripts: { build: 'tsc -b' } }),
  };
  it('a fixture monorepo with eslint only in packages/a: the linter is seen there', () => {
    const r = scan(fsLike(files));
    const lint = r.kinds.find((k: { key: string }) => k.key === 'lint')?.places ?? [];
    expect(lint).toContainEqual({ where: 'script', file: 'packages/a/package.json', job: null, command: 'lint: eslint .' });
    expect(lint).toContainEqual({ where: 'config', file: 'packages/a/.oxlintrc.json', job: null, command: null });
    expect(placesOf(r, 'format')).toEqual(['config']);
    expect(r.workspace).toMatchObject({ tools: ['pnpm', 'turbo'], total: 2, more: 0 });
    expect(scan(fsLike({ 'package.json': '{}' })).workspace).toBeNull();
  });
  it('a gate that runs a package script counts as what that script does', () => {
    const r = scan({ ...fsLike(files), gates: { quick: ['pnpm --filter @x/a run lint'] } });
    expect(placesOf(r, 'lint')).toContain('gate');
  });
  it('a package check kickstart found is one row with the package script, not two', () => {
    const checks = [{ kind: 'lint', command: 'pnpm --filter @x/a run lint', source: 'packages/a/package.json' }];
    const rows = scan({ ...fsLike(files), checks }).kinds.find((k: { key: string }) => k.key === 'lint').places.filter((p: { where: string }) => p.where === 'script');
    expect(rows).toHaveLength(1);
  });
});
