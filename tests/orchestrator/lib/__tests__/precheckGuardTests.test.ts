// PRECHECK-GUARDS-2: a track's precheck also runs the guard tests (npm run test:guards) when the branch changed a guard
// file (the gate class raise list), and never when it did not. Unit level: precheckMode with a fake runShell, no process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { changedCodeFiles } from '../../../../scripts/lib/guardChangedFiles.mjs';
import { changedFiles, guardTestCheck, packageScripts, precheckMode, scriptsOf } from '../../../../plugin/scripts/orchestrator/cli/gates/precheck.mjs';
import { timeLineHere } from '../../../../plugin/scripts/orchestrator/lib/trackClock.js';

const RAISE = ['plugin/scripts/orchestrator/hook-*.mjs', 'plugin/scripts/orchestrator/lib/*guard*.js'];
const SCRIPTS = { 'test:guards': 'node scripts/test-phases.mjs --guards', lint: 'eslint .' };

describe('guardTestCheck', () => {
  it('gives the guard test check for a changed guard file', () => {
    const c = guardTestCheck({ files: ['plugin/scripts/orchestrator/lib/pushGuard.js'], gates: { raisePaths: RAISE }, scripts: SCRIPTS });
    expect(c?.command).toBe('npm run test:guards');
    expect(c?.hit.path).toBe('plugin/scripts/orchestrator/lib/pushGuard.js');
    expect(c?.name).toContain('pushGuard.js');
  });

  it('gives null when no guard file changed', () => {
    expect(guardTestCheck({ files: ['plugin/scripts/orchestrator/lib/catalog.js', 'README.md'], gates: { raisePaths: RAISE }, scripts: SCRIPTS })).toBeNull();
  });

  it('gives null without a test:guards script, or when gates.precheck already runs it', () => {
    const files = ['plugin/scripts/orchestrator/hook-push-guard.mjs'];
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: { lint: 'eslint .' } })).toBeNull();
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: null })).toBeNull();
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: SCRIPTS, checks: [{ command: 'npm run test:guards' }] })).toBeNull();
  });
});

describe('precheckMode with the guard tests', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  /** precheckMode in a temp folder with these changed files; gives the shell commands it ran. */
  async function run(
    files: string[],
    { touched, baseScripts = SCRIPTS, ownScripts = SCRIPTS, status = 0, out = '' }: { touched?: string[]; baseScripts?: object | null; ownScripts?: object; status?: number; out?: string } = {},
  ) {
    const rows: object[] = [];
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'precheck-guards-'));
    dirs.push(cwd);
    fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: ownScripts }));
    const readBase = (_dir: string, base: string) => {
      expect(base).toBe('main');
      return baseScripts;
    };
    const ran: string[] = [];
    const K = { root: cwd, gates: { precheck: [{ name: 'lint', command: 'npm run lint' }], raisePaths: RAISE } };
    // The precheck lines go to console.log; kept quiet here (a plain swap keeps the file in the unit pool).
    const log = console.log;
    const lines: string[] = [];
    console.log = (l: unknown) => void lines.push(String(l));
    const exit = await precheckMode({
      args: [],
      cwd,
      K,
      logFile: null,
      changed: () => ({ base: 'main', files, ...(touched ? { touched } : {}) }),
      readScripts: readBase,
      runShell: async (command: string) => {
        ran.push(command);
        return { status, out };
      },
      writeGateLog: () => null,
      logRun: (row: object) => void rows.push(row),
      logCommand: () => {},
    }).finally(() => {
      console.log = log;
    });
    return { exit, ran, lines, rows };
  }

  it('runs the guard tests when the branch changed a guard file', async () => {
    const { exit, ran } = await run(['plugin/scripts/orchestrator/lib/mergeGuard.js']);
    expect(exit).toBe(0);
    expect(ran).toEqual(['npm run lint', 'npm run test:guards']);
  });

  it('never runs them when no guard file changed', async () => {
    const { exit, ran } = await run(['plugin/scripts/orchestrator/lib/catalog.js']);
    expect(exit).toBe(0);
    expect(ran).toEqual(['npm run lint']);
  });

  it('autonomi-RV12 (sec L3): a branch that only deletes or renames away a guard file still runs them', async () => {
    const { ran } = await run(['plugin/scripts/orchestrator/lib/catalog.js'], {
      touched: ['plugin/scripts/orchestrator/lib/catalog.js', 'plugin/scripts/orchestrator/lib/mergeGuard.js'],
    });
    expect(ran).toEqual(['npm run lint', 'npm run test:guards']);
  });

  // H4 (review 18.12): with only a deletion there is no file left (files []), runPrecheck skipped every check as
  // "nothing changed" and the precheck exited 0 without the guard tests. Red first: before the fix ran was [].
  it('H4: a branch whose only change deletes a guard file runs the guard tests, and their red is the exit', async () => {
    const touched = ['plugin/scripts/orchestrator/lib/mergeGuard.js'];
    const green = await run([], { touched });
    expect(green.ran).toEqual(['npm run test:guards']);
    expect(green.exit).toBe(0);
    // The header names the deleted file the guard tests ran on, not "0 changed file(s)" (review FIX-GATES-MERGE-1 sec L1).
    expect(green.lines[0]).toBe('precheck: 1 changed file(s) against main');
    expect((await run(['plugin/scripts/orchestrator/lib/catalog.js'])).lines[0]).toBe('precheck: 1 changed file(s) against main');
    const red = await run([], { touched, status: 1 });
    expect(red.ran).toEqual(['npm run test:guards']);
    expect(red.exit).toBe(1);
    // Deleting a file that is no guard file still runs nothing (nothing left to check).
    const plain = await run([], { touched: ['plugin/scripts/orchestrator/lib/catalog.js'] });
    expect(plain.ran).toEqual([]);
    expect(plain.exit).toBe(0);
  });

  it('guard tests that stood still twice give no verdict: STALLED with exit 3, never RED; any doubt is RED', async () => {
    const touched = ['plugin/scripts/orchestrator/lib/mergeGuard.js'];
    const said = 'test:guards: STALLED: the guard tests stood still twice, no output for 120 s (still running: a). No verdict: not green and not a failed test, so run it again';
    const r = await run([], { touched, status: 3, out: `test:guards: file started: a\n${said}\nnpm error code 3` });
    expect(r.exit).toBe(3);
    expect(r.lines.join('\n')).not.toMatch(/\bRED\b|fix it/);
    expect(r.lines.join('\n')).toContain('STALLED 0 s: the guard tests stood still twice, no output for 120 s (still running: a)');
    expect(r.lines.at(-1)).toMatch(/^PRECHECK STALLED at .*no verdict.*run the precheck again/);
    expect(r.rows).toMatchObject([{ exit: 3, timedOut: true, errors: null }]);
    expect(r.rows).toMatchObject([{ ran: [expect.stringContaining('guard tests')], failed: [expect.stringContaining('guard tests')] }]);
    // Another exit code, or a line after it that is the script's own: a test printed the text, so the run is red.
    expect((await run([], { touched, status: 1, out: said })).exit).toBe(1);
    expect((await run([], { touched, status: 3, out: `${said}\ntest:guards: red test in: a` })).exit).toBe(1);
  });

  it('autonomi-RV12 (sec L1): the decision reads the base scripts, so a branch that drops its own script still runs it', async () => {
    const dropped = await run(['plugin/scripts/orchestrator/lib/mergeGuard.js'], { ownScripts: { lint: 'eslint .' } });
    expect(dropped.ran).toEqual(['npm run lint', 'npm run test:guards']);
    // No script at the base either: nothing to run (a project without guard tests).
    const none = await run(['plugin/scripts/orchestrator/lib/mergeGuard.js'], { baseScripts: { lint: 'eslint .' }, ownScripts: { lint: 'eslint .' } });
    expect(none.ran).toEqual(['npm run lint']);
  });
});

describe('the track time line in the precheck', () => {
  const min = (n: number) => new Date(Date.UTC(2026, 0, 1, 10, n)).toISOString();
  const task = { id: 'T-1', status: 'running', class: 'K', content_min: 90, started: min(0) };
  const LINE = 'Time: 42 of about 90 min';
  it.each([
    ['the start and the estimate are known', task, 'queue/T-1', [], [LINE]],
    ['a later round counts from its own start', { ...task, resumed: [{ round: 1, time: min(30) }] }, 'queue/T-1', [], ['Time: 12 of about 90 min']],
    ['no start', { ...task, started: undefined }, 'queue/T-1', [], []],
    ['no estimate', { ...task, content_min: undefined }, 'queue/T-1', [], []],
    ['not a track branch', task, 'main', [], []],
    ['a task that is not in the queue', task, 'queue/T-2', [], []],
    ['--json stays JSON only', task, 'queue/T-1', ['--json'], []],
  ])('%s', async (_what, o, branch, args, want) => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (l: unknown) => void lines.push(String(l));
    await precheckMode({
      args,
      cwd: os.tmpdir(),
      K: { root: os.tmpdir(), branchPrefix: 'queue/', gates: { precheck: [] } },
      logFile: null,
      changed: () => ({ base: 'main', files: [] }),
      readScripts: () => null,
      runShell: async () => ({ status: 0, out: '' }),
      writeGateLog: () => null,
      logRun: () => {},
      logCommand: () => {},
      trackTime: (x: { cwd: string; prefix: string }) => timeLineHere({ ...x, now: Date.parse(min(42)), branch: () => branch, tasks: () => [o] }),
    }).finally(() => {
      console.log = log;
    });
    expect(lines.filter((l) => l.startsWith('Time:'))).toEqual(want);
  });
});

describe('WEEKEND-REVIEW-1 (G4): a tool only in the project\'s venv is not on PATH', () => {
  const dirs: string[] = [];
  const oldPath = process.env.PATH;
  afterEach(() => {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const temp = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'precheck-tool-'));
    dirs.push(d);
    return d;
  };
  const tool = (dir: string) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ['ruff', 'ruff.exe']) fs.writeFileSync(path.join(dir, n), '');
  };

  async function run(cwd: string) {
    const ran: string[] = [];
    const lines: string[] = [];
    const log = console.log;
    console.log = (l: unknown) => void lines.push(String(l));
    const exit = await precheckMode({
      args: [],
      cwd,
      K: { root: cwd, gates: { precheck: null } },
      logFile: null,
      changed: () => ({ base: 'main', files: ['app.py'] }),
      readScripts: () => null,
      runShell: async (command: string) => {
        ran.push(command);
        return { status: 0, out: '' };
      },
      writeGateLog: () => null,
      logRun: () => {},
      logCommand: () => {},
    }).finally(() => {
      console.log = log;
    });
    return { exit, ran, text: lines.join('\n') };
  }

  it('the check is skipped with a visible note, never run by its bare name', async () => {
    const cwd = temp();
    fs.writeFileSync(path.join(cwd, 'ruff.toml'), '');
    for (const d of ['.venv/Scripts', '.venv/bin']) tool(path.join(cwd, d));
    process.env.PATH = temp();
    const r = await run(cwd);
    expect(r.ran).toEqual([]);
    expect(r.exit).toBe(0);
    expect(r.text).toMatch(/ruff \(changed files\) +SKIP \(ruff is not on PATH/);
  });

  it('on PATH it runs', async () => {
    const cwd = temp();
    fs.writeFileSync(path.join(cwd, 'ruff.toml'), '');
    const bin = temp();
    tool(bin);
    process.env.PATH = bin;
    expect((await run(cwd)).ran).toEqual(['ruff check --no-fix "app.py"']);
  });
});

describe('autonomi-RV12 (sec L2):only the exact guard run counts as gates.precheck running it', () => {
  const files = ['plugin/scripts/orchestrator/hook-push-guard.mjs'];
  // autonomi-RV15: with && alone exit 0 means the guard run was green; ||, ; or | can hide its exit code.
  it.each(['npm run test:guards', 'npm run lint && npm run test:guards', 'npm run test:guards && npm run lint'])('counts: %s', (command) => {
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: SCRIPTS, checks: [{ command }] })).toBeNull();
  });
  it.each([
    'echo test:guards',
    'npm run test:guards:lite',
    'node x.js --name test:guards',
    'npm run test:guards || true',
    'npm run test:guards; echo ok',
    'npm run test:guards | tee x.log',
    'npm run test:guards & npm run lint',
    'npm run lint || true && npm run test:guards',
    'npm run lint && npm run test:guards\necho ok',
    // autonomi-RV18 (sec L1): what stands before it can end the line with exit 0, change the folder or quote it away.
    'exit 0 && npm run test:guards',
    'cd other && npm run test:guards',
    'echo "a && npm run test:guards && b"',
    'npm run lint && echo "a && npm run test:guards && b"',
  ])('does not count: %s', (command) => {
    expect(guardTestCheck({ files, gates: { raisePaths: RAISE }, scripts: SCRIPTS, checks: [{ command }] })?.command).toBe('npm run test:guards');
  });
});

// GUARD-FILES-1: the list the repo guards of `npm run test:guards` scan, with a fake git (no process).
describe('changedCodeFiles: every changed code file, or a line that says the list is unknown', () => {
  type Answer = { status: number | null; stdout?: string; stderr?: string; error?: Error };
  const NONE: Answer = { status: 1, stdout: '', stderr: '' };
  const z = (...names: string[]): Answer => ({ status: 0, stdout: names.map((n) => `${n}\0`).join('') });
  const kind = (a: string[]) => (a[0] === 'diff' ? (a.at(-1) === 'HEAD' ? 'open' : 'commits') : a[0] === 'ls-files' ? 'untracked' : `${a[0]} ${a.at(-1)}`);
  const ORIGIN = 'refs/remotes/origin/main';
  const MAIN = 'refs/heads/main';
  /** The answers for a ref that is not there. */
  const absent = (ref: string): Record<string, Answer> => ({ [`rev-parse ${ref}^{commit}`]: NONE, [`show-ref ${ref}`]: NONE });
  /** git with these answers; what is not named is an empty list, and origin/main exists. */
  const list = (answers: Record<string, Answer> = {}) => {
    const calls: string[][] = [];
    const r = changedCodeFiles('/repo', {
      git: (a: string[]) => {
        calls.push(a);
        return answers[kind(a)] ?? z();
      },
    });
    return { ...r, calls };
  };

  it('a list well over 24,000 characters comes whole, the last file too', () => {
    const names = Array.from({ length: 600 }, (_, i) => `tests/orchestrator/lib/__tests__/${'n'.repeat(40)}${i}.test.ts`);
    expect(names.join(' ').length).toBeGreaterThan(40_000);
    const r = list({ commits: z(...names), open: z('vitest.config.mjs') });
    expect(r.files).toEqual([...names, 'vitest.config.mjs']);
    expect(r.problems).toEqual([]);
  });

  it('a short list: commits, open changes and untracked files, each once, code files only, a space kept', () => {
    const r = list({ commits: z('a.js', 'README.md'), open: z('a.js', 'my dir/b c.ts'), untracked: z('new file.mjs', 'notes.txt', 'nested/') });
    expect(r.files).toEqual(['a.js', 'my dir/b c.ts', 'new file.mjs']);
    expect(r.problems).toEqual([]);
    expect(r.calls.find((a) => kind(a) === 'commits')).toContain(`${ORIGIN}...HEAD`);
    for (const a of r.calls.filter((c) => c[0] !== 'rev-parse')) expect(a).toContain('-z');
  });

  it('an empty list is empty and no problem', () => {
    expect(list()).toMatchObject({ files: [], problems: [], base: ORIGIN });
  });

  it('without origin/main it compares with main; without both it says there is no base, and the rest is listed', () => {
    const own = list(absent(ORIGIN));
    expect(own.base).toBe(MAIN);
    expect(own.calls.find((a) => kind(a) === 'commits')).toContain(`${MAIN}...HEAD`);
    const none = list({ ...absent(ORIGIN), ...absent(MAIN), open: z('a.js') });
    expect(none).toMatchObject({ files: ['a.js'], problems: [], base: null });
    expect(none.calls.some((a) => kind(a) === 'commits')).toBe(false);
  });

  it.each([
    [`rev-parse ${ORIGIN}^{commit}`, { status: 128, stderr: 'fatal: not a git repository\nmore' }, 'fatal: not a git repository'],
    ['commits', { status: 128, stderr: 'fatal: origin/main...HEAD: no merge base' }, 'no merge base'],
    ['open', { status: null, error: new Error('spawnSync git ETIMEDOUT') }, 'ETIMEDOUT'],
    ['untracked', { status: null }, 'no exit code'],
    // An error counts also beside exit 0 or 1, in both loops.
    [`rev-parse ${ORIGIN}^{commit}`, { status: 1, error: new Error('spawnSync git ENOBUFS') }, 'ENOBUFS'],
    ['commits', { status: 0, stdout: 'cut.js\0', error: new Error('spawnSync git ENOBUFS') }, 'ENOBUFS'],
  ] as [string, Answer, string][])('a failed git call (%s) is a problem line, and the files of the other calls stay', (which, answer, why) => {
    const r = list({ open: z('a.js'), untracked: z('b.js'), [which]: answer });
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(/^changed files: the list is unknown: git /);
    expect(r.problems[0]).toContain(why);
    expect(r.files).toEqual(['a.js', 'b.js'].filter((f) => f !== { open: 'a.js', untracked: 'b.js' }[which]));
  });

  it('a folder ls-files cannot open is a problem line beside exit 0, and the files it did list stay; a warning from diff is none', () => {
    const r = list({
      open: { ...z('a.js'), stderr: "warning: in the working copy of 'a.js', LF will be replaced by CRLF\n" },
      untracked: { ...z('b.js'), stderr: "warning: could not open directory 'locked/': Permission denied\n" },
    });
    expect(r.problems).toEqual([expect.stringMatching(/^changed files: the list is unknown: git ls-files .*could not open directory 'locked\/'/)]);
    expect(r.files).toEqual(['a.js', 'b.js']);
  });

  // rev-parse gives exit 1 for these too; only a ref show-ref does not know, without a warning, is no base.
  it.each([
    ['its commit is missing', { status: 1, stderr: '' }, { status: 128, stderr: 'fatal: git show-ref: bad ref' }, 'bad ref'],
    ['it exists but gives no commit', { status: 1, stderr: '' }, { status: 0 }, 'the ref exists but gives no commit'],
    ['its file is broken', { status: 1, stderr: 'warning: ignoring broken ref' }, NONE, 'ignoring broken ref'],
    ['show-ref does not start', { status: 1, stderr: '' }, { status: 1, error: new Error('spawnSync git ENOENT') }, 'ENOENT'],
  ] as [string, Answer, Answer, string][])('a base ref that is there but cannot be read is a problem, never "no base" and never main instead: %s', (_what, parse, show, why) => {
    const r = list({ [`rev-parse ${ORIGIN}^{commit}`]: parse, [`show-ref ${ORIGIN}`]: show });
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain(why);
    expect(r.base).toBeNull();
    expect(r.calls.some((a) => a.at(-1)!.startsWith(MAIN))).toBe(false);
  });
});

// BATCH-S26 r1 (tests M1, sec M2): the changed-file list and the package.json read, with a fake git (no process).
describe('changedFiles, scriptsOf and packageScripts', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const tmpDir = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'precheck-files-'));
    dirs.push(d);
    return d;
  };

  it('changedFiles keeps a deleted and a renamed-away file in touched, never in files', () => {
    const cwd = tmpDir();
    fs.writeFileSync(path.join(cwd, 'new.js'), '');
    fs.writeFileSync(path.join(cwd, 'kept.js'), '');
    const calls: string[][] = [];
    const git = (...a: string[]) => {
      calls.push(a);
      if (a[0] === 'rev-parse') return 'abc\n';
      if (a[0] === 'merge-base') return 'fork1\n';
      if (a[0] === 'ls-files') return '';
      if (a.includes('--diff-filter=D')) return 'old.js\nguard.js\n';
      return 'new.js\nkept.js\n';
    };
    const r = changedFiles({ git, cwd, K: { baseBranch: 'main', remote: 'origin' }, option: () => null }) as { files: string[]; touched: string[] };
    expect(r.files).toEqual(['kept.js', 'new.js']);
    expect(r.touched).toEqual(['guard.js', 'kept.js', 'new.js', 'old.js']);
    expect(calls.find((a) => a.includes('--diff-filter=D'))).toContain('--no-renames');
  });

  it('scriptsOf reads the scripts, or null', () => {
    expect(scriptsOf('{"scripts":{"test:guards":"x"}}')).toEqual({ 'test:guards': 'x' });
    expect(scriptsOf('{"name":"a"}')).toBeNull();
    expect(scriptsOf('not json')).toBeNull();
    expect(scriptsOf(null)).toBeNull();
  });

  it('packageScripts reads the gate folder file at the base (./package.json), not the repo root', () => {
    const specs: string[] = [];
    const show = (spec: string) => {
      specs.push(spec);
      return '{"scripts":{"test:guards":"base"}}';
    };
    expect(packageScripts(tmpDir(), 'main', show)).toEqual({ 'test:guards': 'base' });
    expect(specs).toEqual(['main:./package.json']);
  });

  it('packageScripts falls back to the worktree file when the base has none, and to null without either', () => {
    const dir = tmpDir();
    expect(packageScripts(dir, 'main', () => null)).toBeNull();
    fs.writeFileSync(path.join(dir, 'package.json'), '{"scripts":{"test:guards":"own"}}');
    expect(packageScripts(dir, 'main', () => null)).toEqual({ 'test:guards': 'own' });
    expect(packageScripts(dir, null, () => '{"scripts":{"x":"y"}}')).toEqual({ 'test:guards': 'own' });
  });
});
