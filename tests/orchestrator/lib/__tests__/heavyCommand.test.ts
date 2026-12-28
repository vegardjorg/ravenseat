// =============================================================
// heavyCommand.test.ts: which shell lines are heavy test runs that should go through the machine queue
// (lib/heavyCommand.js, roadmap 0s V10), and that `ravenseat heavy -- <command>` hides nothing from the guards.
//
// Locks: npm/pnpm/yarn test, npm run test:*, redteam, vitest, jest and playwright (direct, npx, a node_modules path)
// and scripts/test-changed.mjs are heavy; a lint, a build, a single `node -e`, `vitest --version` and the redteam report
// are not; a line already wrapped in `ravenseat heavy --` is never flagged again. The setting processGuard.heavyQueue is
// warn by default, off and deny are taken, anything else is warn. The answers: warn is context for the agent (the
// command runs), deny names the exact command to run instead. The shell reader reads the inner command of the
// wrapper, so a push or an unknown package inside it is judged as if run bare; queue agents may run `heavy`.
// HEAVY-EXIT (real processes, cli/heavy.mjs): a program path (./x, ../x, a/b) that does not exist is refused before a
// slot is taken (exit 127, one line); a ./ path that exists runs on Windows too (cmd.exe gets backslashes); a run whose
// first output line is the shell's "cannot start" line never ends 0, and says so in one line.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const H = require('../../../../plugin/scripts/orchestrator/lib/heavyCommand.js');
const SC = require('../../../../plugin/scripts/orchestrator/lib/shellCommands.js');
const PG = require('../../../../plugin/scripts/orchestrator/lib/pushGuard.js');

describe('heavyMatch', () => {
  const heavy = [
    'npm test',
    'npm t',
    'npm run test',
    'npm run test:changed -- main',
    'npm run redteam',
    'pnpm test',
    'yarn test',
    'npx vitest run lib/__tests__/x.test.ts -t name',
    'npx vitest run lib/__tests__',
    `npx vitest run ${Array.from({ length: 11 }, (_, i) => `t${i}.test.ts`).join(' ')}`,
    'vitest run',
    'node node_modules/vitest/vitest.mjs run',
    'npx jest',
    'npx playwright test',
    'node scripts/test-changed.mjs main',
    'cd plugin && npm test',
    'FOO=1 npm test 2>&1 | tail -20',
  ];
  for (const c of heavy) it(`flags ${c}`, () => expect(H.heavyMatch(c)).toBeTruthy());

  const light = [
    'npm run lint',
    'npm install',
    'npm run redteam:report',
    'node -e "1+1"',
    'npx vitest --version',
    'git status',
    'echo npm test',
    'ravenseat gates --quick',
  ];
  for (const c of light) it(`leaves ${c}`, () => expect(H.heavyMatch(c)).toBe(null));

  it('TSP-4: a targeted vitest run (only test files, at most TARGETED_MAX) is not heavy', () => {
    expect(H.TARGETED_MAX).toBe(10);
    const ten = Array.from({ length: 10 }, (_, i) => `lib/__tests__/t${i}.test.ts`).join(' ');
    for (const c of [
      'npx vitest run lib/__tests__/x.test.ts',
      `npx vitest run ${ten}`,
      'vitest run a.test.mjs b.spec.ts',
      'npm exec vitest run a.test.ts',
      'node node_modules/vitest/vitest.mjs run a.test.ts --reporter=dot',
      'cd plugin && npx vitest run scripts/__tests__/a.test.ts 2>&1 | tail -5',
    ]) expect(H.heavyMatch(c), c).toBe(null);
  });

  it('never flags a line that is already wrapped', () => {
    expect(H.heavyMatch('ravenseat heavy -- npm test')).toBe(null);
    expect(H.heavyMatch('node plugin/scripts/orchestrator/queue.mjs heavy -- npx vitest run')).toBe(null);
  });

  it('GUARD-CMD-TEXT-1: the text a queue call is given is no run of the line; a run beside it is', () => {
    for (const c of [`ravenseat bisect --cmd 'npm test'`, `ravenseat add --file t.json --done 'npm test'`, `ravenseat settings set gates.quick 'npm test'`]) {
      expect(H.heavyMatch(c), c).toBe(null);
      expect(H.heavyMatch(`${c}; npm test`), c).toMatchObject({ label: 'npm test' });
    }
  });

  it('names what it found', () => {
    expect(H.heavyMatch('npx vitest run')).toMatchObject({ label: 'vitest' });
    expect(H.heavyMatch('npm run redteam')).toMatchObject({ label: 'npm run redteam' });
  });
});

describe('the setting processGuard.heavyQueue', () => {
  it('is warn by default; off and deny are taken, anything else is warn', () => {
    expect(H.modeOf({})).toBe('warn');
    expect(H.modeOf({ processGuard: { heavyQueue: 'off' } })).toBe('off');
    expect(H.modeOf({ processGuard: { heavyQueue: 'deny' } })).toBe('deny');
    expect(H.modeOf({ processGuard: { heavyQueue: 'nonsense' } })).toBe('warn');
  });
});

describe('the answer', () => {
  it('warn: context for the agent with the wrapped command; the command runs', () => {
    const a = H.answer({ command: 'npm test', match: { label: 'npm test' }, mode: 'warn', cli: 'ravenseat' });
    expect(a.decision).toBe('context');
    expect(a.text).toMatch(/ravenseat heavy -- npm test/);
  });

  it('deny: the reason names the exact command to run instead and the setting', () => {
    const a = H.answer({ command: 'npx vitest run', match: { label: 'vitest' }, mode: 'deny', cli: 'ravenseat' });
    expect(a.decision).toBe('deny');
    expect(a.text).toMatch(/ravenseat heavy -- npx vitest run/);
    expect(a.text).toMatch(/processGuard\.heavyQueue/);
  });

  it('puts NAME=value before ravenseat, since cmd.exe reads one after -- as the program', () => {
    const text = (command: string) => H.answer({ command, match: { label: 'vitest' }, mode: 'deny', cli: 'ravenseat' }).text;
    expect(text('FOO=1 BAR="a b" npx vitest run')).toContain('`FOO=1 BAR="a b" ravenseat heavy -- npx vitest run`');
    // One further in belongs to the command and stays there.
    expect(text('npx vitest run --env X=1')).toContain('`ravenseat heavy -- npx vitest run --env X=1`');
  });

  it('off: no answer', () => {
    expect(H.answer({ command: 'npm test', match: { label: 'npm test' }, mode: 'off', cli: 'ravenseat' })).toBe(null);
  });

  it('quotes a line with a double quote safely in the suggestion', () => {
    const a = H.answer({ command: 'npx vitest run -t "a b"', match: { label: 'vitest' }, mode: 'deny', cli: 'ravenseat' });
    expect(a.text).toContain('ravenseat heavy -- npx vitest run -t "a b"');
  });
});

describe('the command line limit (FR-27)', () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => `tests/orchestrator/lib/__tests__/file${i}.test.ts`).join(' ');

  it('a shell line over 8191 characters on Windows is refused with exit 2 and one line: length, limit and the fix', () => {
    const command = `npx vitest run ${files(200)}`;
    expect(command.length).toBeGreaterThan(8191);
    const r = H.lineCheck(command, { platform: 'win32', shell: true });
    expect(r?.code).toBe(2);
    expect(r?.line).not.toContain('\n');
    expect(r?.line).toContain(String(command.length));
    expect(r?.line).toContain('8191');
    expect(r?.line).toMatch(/about 20 files/);
    expect(r?.line).toMatch(/-t <name>/);
  });

  it('a line at the limit, a line elsewhere than Windows, and a short line pass', () => {
    expect(H.lineCheck('x'.repeat(8191), { platform: 'win32', shell: true })).toBe(null);
    expect(H.lineCheck(`npx vitest run ${files(200)}`, { platform: 'linux', shell: true })).toBe(null);
    expect(H.lineCheck('npm test', { platform: 'win32', shell: true })).toBe(null);
  });

  it('without a shell the Windows process limit (32767) applies instead', () => {
    expect(H.lineCheck('x'.repeat(9000), { platform: 'win32', shell: false })).toBe(null);
    const r = H.lineCheck('x'.repeat(40000), { platform: 'win32', shell: false });
    expect(r?.code).toBe(2);
    expect(r?.line).toContain('32767');
  });
});

describe('the plan: plain node argv runs without a shell (FR-27)', () => {
  it('several words starting with node: argv without a shell', () => {
    expect(H.runPlan(['node', '-e', 'process.exit(1)'])).toEqual({ shell: false, args: ['-e', 'process.exit(1)'] });
    expect(H.runPlan(['NODE.EXE', 'x.js'])).toEqual({ shell: false, args: ['x.js'] });
  });

  it('one quoted line or another program: the shell', () => {
    expect(H.runPlan(['node -e "1"'])).toEqual({ shell: true });
    expect(H.runPlan(['npx', 'vitest', 'run'])).toEqual({ shell: true });
  });
});

describe('a shell that rejected the command never ends green (FR-27)', () => {
  it('cmd.exe syntax error at the start of stderr', () => {
    expect(H.shellRejected('The syntax of the command is incorrect.\r\n')).toBe(true);
    expect(H.shellRejected('The command line is too long.\r\n')).toBe(true);
    expect(H.shellRejected('some test output\n')).toBe(false);
    expect(H.shellRejected('')).toBe(false);
  });
});

describe('the wrapper hides nothing from the guards', () => {
  it('the shell reader reads the inner command', () => {
    const words = SC.commandList('ravenseat heavy -- git push --force origin main').commands.map((c: { word: string }) => c.word);
    expect(words).toContain('git');
  });

  it('a queue agent may run heavy, and a push inside it is still denied', () => {
    const ctx = { branch: 'queue/A-1', baseBranch: 'main', branchPrefix: 'queue/', agentType: 'track', guardedTypes: new Set(), migrations: {}, deployCommands: [] };
    expect(PG.assess('ravenseat heavy -- npm test', ctx)).toBe(null);
    const push = PG.assess('ravenseat heavy -- git push origin queue/A-1', ctx);
    expect(push?.decision).toBe('deny');
    expect(push?.rule).toBe('agent-push');
  });
});

describe('HEAVY-EXIT: a command that never ran never ends green (real processes)', () => {
  const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const WIN = process.platform === 'win32';
  const made: string[] = [];
  afterAll(() => {
    for (const m of made) {
      try {
        fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch {
        /* left for the OS */
      }
    }
  });

  /** A temp project with its own queue root (never the machine's real queue), and `heavy` run in it. */
  function project() {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-exit-')));
    made.push(folder);
    const data = path.join(folder, 'data');
    fs.mkdirSync(data);
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
    const queueRoot = path.join(folder, 'gate-queue');
    const env: Record<string, string | undefined> = {
      ...process.env,
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_TIME_LOG: path.join(folder, 'time.jsonl'),
      QUEUE_GATE_QUEUE: 'on',
      QUEUE_GATE_QUEUE_DIR: queueRoot,
    };
    delete env.QUEUE_GIT;
    const heavy = (...args: string[]) => {
      const r = spawnSync(process.execPath, [QUEUE, 'heavy', ...args], { encoding: 'utf8', env, cwd: folder, timeout: 50_000 });
      return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), err: r.stderr ?? '' };
    };
    /** A program at bin/<name> that exits with `code` (a .cmd file on Windows, an sh script elsewhere). */
    const tool = (name: string, code: number) => {
      fs.mkdirSync(path.join(folder, 'bin'), { recursive: true });
      if (WIN) fs.writeFileSync(path.join(folder, 'bin', `${name}.cmd`), `@echo off\r\necho tool-ran\r\nexit /b ${code}\r\n`);
      else fs.writeFileSync(path.join(folder, 'bin', name), `#!/bin/sh\necho tool-ran\nexit ${code}\n`, { mode: 0o755 });
    };
    return { folder, queueRoot, heavy, tool };
  }

  it('a ./ program that does not exist is refused before a slot is taken: exit 127 and one line naming it', () => {
    const p = project();
    const r = p.heavy('--', './node_modules/.bin/no-such-runner', 'run', 'a.test.ts');
    expect(r.code, r.out).toBe(127);
    const line = r.err.split(/\r?\n/).find((l) => l.startsWith('ravenseat heavy:')) ?? '';
    expect(line, r.out).toContain('./node_modules/.bin/no-such-runner');
    expect(line).toMatch(/nothing ran/);
    expect(fs.existsSync(p.queueRoot), 'no slot was taken').toBe(false);
  });

  it('the same for one quoted line, and for a ../ path', () => {
    const p = project();
    expect(p.heavy('--', './bin/missing --version').code).toBe(127);
    expect(p.heavy('--', '../no-such-folder-heavy-exit/x').code).toBe(127);
    expect(fs.existsSync(p.queueRoot)).toBe(false);
  });

  it('a ./ program that exists runs (on Windows too), and its exit code comes back unchanged', () => {
    const p = project();
    p.tool('tool', 5);
    const r = p.heavy('--', './bin/tool', '--flag');
    expect(r.code, r.out).toBe(5);
    expect(r.out).toContain('tool-ran');
    const zero = project();
    zero.tool('ok', 0);
    const z = zero.heavy('--', './bin/ok');
    expect(z.code, z.out).toBe(0);
  });

  it('a line whose first program the shell could not start, yet ended 0, is not green: exit 1 and one line', () => {
    const p = project();
    // The shell carries on after the missing program, so the line itself ends 0 (cmd.exe `&`, sh `;`).
    const r = p.heavy('--', WIN ? 'no-such-program-heavy-exit & echo after' : 'no-such-program-heavy-exit; echo after');
    expect(r.out).toContain('after');
    expect(r.code, r.out).toBe(1);
    expect(r.err).toMatch(/ravenseat heavy: the shell could not start .*no-such-program-heavy-exit.*nothing ran/);
  });

  it('a missing program piped into one that ends 0 is not green either', () => {
    const p = project();
    const r = p.heavy('--', 'no-such-program-heavy-exit 2>&1 | node -e "process.stdin.pipe(process.stdout)"');
    expect(r.code, r.out).not.toBe(0);
    // cmd.exe ends such a pipe 255 and prints nothing; sh sends its "not found" line down the pipe, read from stdout.
    if (!WIN) expect(r.err).toMatch(/ravenseat heavy: the shell could not start no-such-program-heavy-exit/);
  });

  it('startLine: Windows gets backslashes in an existing path, other words and other platforms stay as typed', async () => {
    const { startLine } = await import('../../../../plugin/scripts/orchestrator/cli/heavy.mjs');
    const env = { PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    const has = (want: string) => (p: string) => p.toLowerCase() === want.toLowerCase();
    const win = { cwd: 'C:\\w', platform: 'win32', env };
    const vitestCmd = has('C:\\w\\node_modules\\.bin\\vitest.cmd');
    expect(startLine('./node_modules/.bin/vitest run a/b.test.ts', { ...win, exists: vitestCmd })).toEqual({
      command: '.\\node_modules\\.bin\\vitest run a/b.test.ts',
    });
    expect(startLine('"./node_modules/.bin/vitest" run', { ...win, exists: vitestCmd })).toEqual({ command: '".\\node_modules\\.bin\\vitest" run' });
    expect(startLine('npx vitest run a/b.test.ts', { ...win, exists: () => false })).toEqual({ command: 'npx vitest run a/b.test.ts' });
    expect(startLine('./x run', { cwd: '/w', platform: 'linux', env: {}, exists: has('/w/x') })).toEqual({ command: './x run' });
    const refused = startLine('./x run', { cwd: '/w', platform: 'linux', env: {}, exists: () => false });
    expect(refused.refused?.code).toBe(127);
    expect(refused.refused?.line).toContain('/w/x');
    expect(refused.refused?.line).not.toContain('\n');
    // Review M1/M2: a word the shell expands, an env prefix, or a path followed by a shell operator stays as typed.
    const lin = { cwd: '/w', platform: 'linux', env: {}, exists: has('/w/x') };
    for (const c of ['~/bin/tool run', '$HOME/bin/x run', 'FOO=a/b npm test'])
      expect(startLine(c, { ...lin, exists: () => false })).toEqual({ command: c });
    expect(startLine('%LOCALAPPDATA%\\x\\y.exe', { ...win, exists: () => false })).toEqual({ command: '%LOCALAPPDATA%\\x\\y.exe' });
    for (const c of ['./x|tee log', './x;echo ok', './x&echo hi', './x>out.txt']) expect(startLine(c, lin)).toEqual({ command: c });
  });

  it('notStarted: only a first line from the shell counts', async () => {
    const { notStarted } = await import('../../../../plugin/scripts/orchestrator/cli/heavy.mjs');
    expect(notStarted({ errHead: "'.' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n" })?.what).toBe('.');
    expect(notStarted({ outHead: 'sh: 1: vitest: not found\n' })?.what).toBe('vitest');
    expect(notStarted({ errHead: 'The syntax of the command is incorrect.\r\n' })?.what).toBe('the command line');
    expect(notStarted({ outHead: ' RUN  v3.2.4\n\nsh: 1: vitest: not found\n' })).toBe(null);
    expect(notStarted({})).toBe(null);
  });

  // It always runs, so a lost outputTrim wiring in cli/heavy.mjs goes red here (TEST-P0-1).
  it('OUT-TRIM-1: the default output is short (log by path); --verbose passes it all through', () => {
    const p = project();
    const script =
      "process.stdout.write('\\u001b[32m \\u2713\\u001b[39m a.test.ts (2 tests) 3ms\\n\\n FAIL  b.test.ts > x > y\\nAssertionError: expected 1 to be 2\\n\\n Test Files  1 failed (1)\\n      Tests  1 failed | 2 passed (3)\\n');process.exit(1)";
    const r = p.heavy('--', 'node', '-e', script);
    expect(r.code, r.out).toBe(1);
    expect(r.out).not.toContain('\u001b');
    expect(r.out).not.toContain('a.test.ts (2 tests)');
    expect(r.out).toContain(' FAIL  b.test.ts > x > y\nAssertionError: expected 1 to be 2');
    const log = /full log: (.+?) \(--verbose/.exec(r.out)?.[1] ?? '';
    expect(log, r.out).not.toBe('');
    try {
      expect(fs.readFileSync(log, 'utf8')).toContain('a.test.ts (2 tests)');
    } finally {
      fs.rmSync(log, { force: true });
    }
    const v = p.heavy('--verbose', '--', 'node', '-e', script);
    expect(v.code).toBe(1);
    expect(v.out).toContain('\u001b[32m ✓\u001b[39m a.test.ts (2 tests) 3ms');
    expect(v.out).not.toContain('full log:');
  });

  it('a command that ran and failed keeps its own exit code and gets no such line', () => {
    const p = project();
    const r = p.heavy('--', 'node', '-e', "process.stderr.write('boom\\n');process.exit(9)");
    expect(r.code, r.out).toBe(9);
    expect(r.err).not.toMatch(/could not start/);
  });
});
