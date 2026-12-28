// =============================================================
// receiveChecks.test.ts: `ravenseat receive` takes a delivery whose track detached its worktree (FR-29).
//
// Locks: (1) a delivered branch that no worktree holds (the track detached, and its worktree was then removed) is
// received without hand steps: receive adds a worktree for the branch in the queue's worktree folder
// (.claude/worktrees/queue-<id>), runs prepare-track --continue there, says so in one line, and the quick gates and the
// done command run in it on the delivered tip; (2) a taken folder gets a free -<n> suffix; (3) a branch that does not
// exist still stops with the same message, and no worktree is added; (4) RUN-STOP-1: a receive on a moved tip stops the
// stale run, on the same tip it still refuses; `ravenseat run stop <run-id>` ends a real runner's tree; (5) FAULT-MERGE-1:
// a git diff or git status that fails stops receive, merge and red on base, and is never read as "nothing changed".
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT), as
// queueGateEvidence.test.ts. Never the main repo or the real queue. The gates are tiny `node -e` scripts.
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { copyRepo } from './fixtures/gitTemplate';
import { cleanEnv, runNode } from './helpers/runNode';
import { OK_GATE, project as surfaceProject, registerTempCleanup } from './helpers/gitSurfaceProject';
import { reviewersReported } from './helpers/reviewerReport';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = { tasks: Task[] };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';
// Green only where the track's file is checked out (the branch has it, the base does not).
const GATE = `node -e "process.exit(require('fs').existsSync('lib/A.ts')?0:1)"`;

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch {
      /* left for the OS */
    }
  }
});

function project(taskExtra: Record<string, unknown> = {}, configExtra: Record<string, unknown> = {}) {
  // .native: the long form of a Windows 8.3 tmpdir (CI: C:\Users\RUNNER~1\...), as git worktree list prints it.
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-receive-checks-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  fs.mkdirSync(scratch);
  const g = (args: string[], cwd = repo) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv() }).trim();
  copyRepo(repo, {
    branch: 'develop',
    files: { 'README.md': 'start\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  g(['worktree', 'add', '-q', worktree, 'queue/A']);
  const task: Task = {
    id: 'A',
    title: 'Task A',
    domain: 'dom-A',
    class: 'K',
    status: 'running',
    mission: 'The mission for A.',
    value: 5,
    content_min: 60,
    depends_on: [],
    waiting_on: [],
    owned_files: ['lib/A.ts'],
    started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A',
    migr_block: null,
    scratchpad: scratch,
    ...taskExtra,
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, gates: { quick: [GATE] }, ...configExtra }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  delete env.RAVENSEAT_WAIT_RUN; // the receive is never a run of the calling gate's own wait mode (RUN-STOP-1 tests)
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: folder,
    });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const find = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue).tasks[0];
  const report = (text: string) => {
    fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
    const f = path.join(scratch, 'A', 'track-result.md');
    fs.writeFileSync(f, text);
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(f, later, later);
  };
  const worktrees = () =>
    g(['worktree', 'list', '--porcelain'])
      .split(/\r?\n/)
      .filter((l) => l.startsWith('worktree '))
      .map((l) => path.resolve(l.slice('worktree '.length)));
  // The track's last steps: detach (git switch --detach, as the protocol says), then its worktree is removed.
  const detachAndRemove = () => {
    g(['switch', '-q', '--detach'], worktree);
    g(['worktree', 'remove', '--force', worktree]);
  };
  return { folder, repo, worktree, scratch, g, run, find, report, worktrees, detachAndRemove, env };
}

registerTempCleanup();

// B7-SETTINGS-PRUNE-PERMS (audit 2.4): receive's outsideCliLines (cli/merge/receiveChecks.mjs) checked only weakened
// rows, so a tracks.launch command written into queue.config.json by hand went unseen. One receive in a temp project.
describe('receive: a command key changed outside the CLI', () => {
  it('names tracks.launch in a CONFIG CHANGED line and logs one config-changed-outside-cli row', () => {
    const p = surfaceProject({ gates: { quick: [OK_GATE] }, tracks: { launch: ['node', 'launch.mjs'] } });
    const r = p.run(['receive', 'A']);
    const lines = r.all.split(/\r?\n/);
    expect(lines.some((l) => /^CONFIG CHANGED OUTSIDE THE CLI: .*tracks\.launch/.test(l)), r.all).toBe(true);
    const rows = fs.readFileSync(p.env.QUEUE_TIME_LOG as string, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const logged = rows.filter((x) => x.event === 'config-changed-outside-cli' && x.key === 'tracks.launch');
    expect(logged).toHaveLength(1);
    // cicd-RV79: a command key's row keeps a hash of the value, never the value (it can carry a token).
    expect(logged[0]).not.toHaveProperty('to');
    expect(logged[0].to_sha256).toMatch(/^[0-9a-f]{64}$/);
  }, 60_000);
});

describe('receive: a delivered branch held by no worktree (FR-29)', () => {
  it('adds a worktree for the branch, runs prepare-track there, and receives without hand steps', () => {
    const p = project({ done_when: GATE });
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.error).not.toMatch(/no worktree has queue\/A checked out/);
    const made = path.resolve(p.repo, '.claude', 'worktrees', 'queue-A');
    expect(p.worktrees()).toContain(made);
    expect(p.g(['branch', '--show-current'], made)).toBe('queue/A');
    const told = r.out.split(/\r?\n/).filter((l) => /^No worktree held queue\/A/.test(l));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/prepare-track --continue there: READY A/);
    // git prints the folder with forward slashes on Windows, so the line is matched on its end.
    expect(r.out).toMatch(/GATES \(receive\) for A in .*[\\/]\.claude[\\/]worktrees[\\/]queue-A: /);
    expect(r.out).toMatch(/DONE COMMAND \(receive\) for A in .*[\\/]\.claude[\\/]worktrees[\\/]queue-A: /);
    expect(p.find().gate_check).toMatchObject({ ok: true });
    expect(p.find().done_check).toMatchObject({ ok: true });
    expect(p.find().status).toBe('review');
  });

  it('takes a free folder name when queue-<id> is already there', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    fs.mkdirSync(path.join(p.repo, '.claude', 'worktrees', 'queue-A'), { recursive: true });
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.worktrees()).toContain(path.resolve(p.repo, '.claude', 'worktrees', 'queue-A-2'));
  });

  it('a branch that does not exist still stops with the same message, and no worktree is added', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    p.detachAndRemove();
    p.g(['branch', '-D', 'queue/A']);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error.trim()).toBe('Branch queue/A does not exist.');
    expect(fs.existsSync(path.join(p.repo, '.claude', 'worktrees'))).toBe(false);
    expect(p.find().status).toBe('running');
  });
});

// TEST-FAST-2: receive reads the branch tip once at its start and the worktree list once per step. The list is read again
// after anything that can change it (the probe, a lane wait, the gate), and the branch itself is still checked against the
// pinned tip.
describe('receive: the git processes of one run (TEST-FAST-2)', { timeout: 120_000 }, () => {
  /** One receive with git's own trace: the git processes ravenseat started, without the ones git started itself. */
  const traced = (p: ReturnType<typeof project>, preload: string | null = null) => {
    const trace = fs.mkdtempSync(path.join(p.folder, 'trace-'));
    p.env.GIT_TRACE2_EVENT = trace;
    if (preload) p.env.NODE_OPTIONS = `${p.env.NODE_OPTIONS ?? ''} --import=${preload}`.trim();
    const r = p.run('receive', 'A');
    const calls = fs.readdirSync(trace).flatMap((f) => {
      const start = fs.readFileSync(path.join(trace, f), 'utf8').split('\n').find((l) => l.includes('"event":"start"'));
      const row = start ? (JSON.parse(start) as { sid: string; argv: string[] }) : null;
      return row && !row.sid.includes('/') ? [row.argv.slice(1).join(' ')] : [];
    });
    return { ...r, calls };
  };
  /** The preload that takes the kept worktree list out of evidence.mjs: every ask goes to git, as before. */
  const unshared = (p: ReturnType<typeof project>) => {
    const hooks = path.join(p.folder, 'hooks.mjs');
    fs.writeFileSync(
      hooks,
      `export async function load(url, context, next) {
  const r = await next(url, context);
  if (!url.endsWith('/cli/merge/evidence.mjs')) return r;
  const text = String(Buffer.from(r.source));
  const source = text.replaceAll('seen?.list ?? ', '');
  if (source === text) throw new Error('receiveChecks.test: the kept list was not found in evidence.mjs');
  return { ...r, source };
}
`,
    );
    const file = path.join(p.folder, 'unshared.mjs');
    fs.writeFileSync(file, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(hooks).href)});\n`);
    return pathToFileURL(file).href;
  };
  /** The text without what differs between two runs: the folder, times, durations and ids. */
  const plain = (p: ReturnType<typeof project>, text: string) =>
    [JSON.stringify(p.folder).slice(1, -1), p.folder, p.folder.replace(/\\/g, '/')]
      .reduce((t, f) => t.split(f).join('<F>'), text)
      .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:[\d.]+)?Z?/g, '<time>')
      .replace(/\b\d+(\.\d+)? (s|ms)\b/g, '<duration>')
      .replace(/"(duration_s|evidence_id|report_received|report_seen)":("[^"]*"|[\d.]+)/g, '"$1":"<n>"');
  const LISTS = (calls: string[]) => calls.filter((c) => c === '-c core.quotepath=off worktree list --porcelain').length;

  // e2e-ok: the git processes, the printed text and the stored task of the real command are the acceptance criterion
  it('starts fewer git processes than before, with the same output and the same stored result', () => {
    const [now, before] = [project({ done_when: GATE }), project({ done_when: GATE })];
    for (const p of [now, before]) p.report(`${RES}\n\n# Report A\n`);
    const r = traced(now);
    expect(r.code, r.error + r.out).toBe(0);
    // The tip and the commit count are read once at the start: no second count by name, and no last commit nobody reads.
    expect(r.calls.filter((c) => /rev-list --count develop\.\.queue\/A$|log -1 --format=%cI queue\/A$/.test(c))).toEqual([]);
    expect(r.calls.filter((c) => /rev-parse --verify (-q )?refs\/heads\/queue\/A(\^\{commit\})?$/.test(c))).toHaveLength(1);
    const old = traced(before, unshared(before));
    expect(old.code, old.error + old.out).toBe(0);
    expect(LISTS(old.calls) - LISTS(r.calls), r.calls.join('\n')).toBe(2);
    expect(r.calls.length).toBeLessThan(old.calls.length);
    expect(plain(now, r.out)).toBe(plain(before, old.out));
    expect(r.error).toBe(old.error);
    expect(plain(now, JSON.stringify(now.find()))).toBe(plain(before, JSON.stringify(before.find())));
    expect(now.find()).toMatchObject({ status: 'review', gate_check: { ok: true, tip: now.g(['rev-parse', 'queue/A']) }, done_check: { ok: true } });
  });

  /** A project whose wide probe (it runs after the worktree list was read, before the gate) runs `git` steps of its own. */
  const probing = (steps: string[][]) => {
    const p = project({}, { receiveChecks: { wideProbe: 'node ../probe.cjs' } });
    fs.writeFileSync(
      path.join(p.folder, 'probe.cjs'),
      `for (const s of ${JSON.stringify(steps.map((s) => [...ID, ...s]))}) require('node:child_process').execFileSync('git', s, { windowsHide: true });\nconsole.log('1 of 100 test files');\n`,
    );
    p.report(`${RES}\n\n# Report A\n`);
    return p;
  };

  // e2e-ok: only a real commit between two steps of the real command shows that the branch is still read
  it('a commit added between two steps is still noticed: receive stops and records nothing', () => {
    const p = probing([['commit', '-q', '--allow-empty', '-m', 'late']]);
    const tip = p.g(['rev-parse', 'queue/A']);
    const r = p.run('receive', 'A');
    expect(p.g(['rev-parse', 'queue/A^'])).toBe(tip);
    expect(r.code, r.error + r.out).toBe(1);
    expect(r.error).toMatch(/moved during receive/);
    expect(r.out).not.toContain('GATES (receive)');
    expect(p.find().status).toBe('running');
    expect(p.find()).not.toHaveProperty('gate_check');
  });

  // e2e-ok: a real probe has to move the branch to another worktree for the kept list to be wrong
  it('a worktree that changed between two steps is read again: the gate runs where the branch is now', () => {
    const p = probing([['switch', '-q', '--detach'], ['worktree', 'add', '-q', '../wt-new', 'queue/A']]);
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/GATES \(receive\) for A in .*[\\/]wt-new: /);
  });
});

// RECEIVE-REGRESS-FAST-1: the real measured times reach the regression check. The project's scripts/ re-export the real
// e2e-growth.mjs and test-runs.mjs, so a change in what they export is caught here too.
describe('receive: the regression check does not start a test file measured over its limit', () => {
  it('names the slow file as not run with its time, runs the quick one, and the package asks for the Test changes line', () => {
    // Red for any file but quick.test.ts: a started slow file would print the WARNING line.
    const p = project({}, { tests: { runFiles: `node -e "process.exit(process.argv[1].includes('quick')?0:1)" {files}` } });
    const files = ['tests/slow.test.ts', 'tests/quick.test.ts'];
    const write = (dir: string, text: string) => {
      fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
      for (const f of files) fs.writeFileSync(path.join(dir, f), text);
      p.g(['add', ...files], dir);
      p.g(['commit', '-q', '-m', text.trim()], dir);
    };
    write(p.repo, '// base\n');
    p.g(['merge', '-q', '--no-edit', 'develop'], p.worktree);
    write(p.worktree, '// changed\n');
    const scripts = path.join(p.folder, 'scripts');
    fs.mkdirSync(path.join(scripts, '.queue'), { recursive: true });
    for (const f of ['e2e-growth.mjs', 'test-runs.mjs'])
      fs.writeFileSync(path.join(scripts, f), `export * from ${JSON.stringify(pathToFileURL(path.resolve(ROOT, '..', 'scripts', f)).href)};\n`);
    fs.writeFileSync(
      path.join(scripts, '.queue', 'test-file-times.jsonl'),
      `${JSON.stringify({ time: '2026-12-16T00:00:00.000Z', files: { 'tests/slow.test.ts': 155.8, 'tests/quick.test.ts': 1 } })}\n`,
    );
    delete p.env.RAVENSEAT_TEST_FILE_TIMES_LOG;
    p.report(`${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain("INFO regression A: not run: tests/slow.test.ts (not started: measured at 155.8 s, over the regression check's limit of 60 s).");
    expect(r.out).toContain('INFO regression A: the base version of tests/quick.test.ts passes on the delivered code');
    expect(r.out).not.toContain('WARNING regression A');
    const pkg = fs.readFileSync(path.join(/Package: (.+?) \(00-package\.md/.exec(r.out)![1], '00-package.md'), 'utf8');
    expect(pkg).toContain("- `tests/slow.test.ts`: `not started: measured at 155.8 s, over the regression check's limit of 60 s`. No Test changes line in the report: ask for it (`Test changes: tests/slow.test.ts | <why>`).");
  });
});

// FIXUSER-5 (FR-114): a quick gate the wide probe defers still runs its register checks (every command but the wide test
// pick), so a missing register entry is red at receive, not only at merge after the reviewers.
describe('receive: a deferred wide gate still runs the register checks (FR-114)', () => {
  const deferred = (registerOk: boolean) => {
    const p = project({}, { gates: { quick: ['node t.cjs', 'node reg.cjs'] }, receiveChecks: { wideProbe: 'node t.cjs --list' } });
    // The test pick: the probe calls it wide; the gate itself would fail, so a run of it would show.
    fs.writeFileSync(path.join(p.worktree, 't.cjs'), "if (process.argv.includes('--list')) console.log('FULL: every test file'); else process.exit(1);\n");
    fs.writeFileSync(
      path.join(p.worktree, 'reg.cjs'),
      registerOk ? "console.log('registers ok');\n" : "console.error('sink register: no entry for lib/A.ts'); process.exit(1);\n",
    );
    p.g(['add', 't.cjs', 'reg.cjs'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: gate scripts'], p.worktree);
    p.report(`${RES}\n\n# Report A\n`);
    return { p, r: p.run('receive', 'A') };
  };

  it('a red register check is a red gate, though the test pick is deferred', () => {
    const { p, r } = deferred(false);
    expect(r.out).toMatch(/GATE DEFERRED: A's quick gate would be wide/);
    expect(r.out).toMatch(/REGISTER CHECK RED: A's `node reg\.cjs` failed \(exit 1\)/);
    expect(r.code).not.toBe(0);
    expect(p.find().gate_check).toMatchObject({ ok: false, register_checks: { commands: ['node reg.cjs'], ok: false } });
  });

  it('green register checks: the deferral stands and says which checks ran', () => {
    const { p, r } = deferred(true);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/REGISTER CHECKS green for A at \w+: `node reg\.cjs`/);
    expect(p.find().gate_check).toMatchObject({ ok: null, state: 'deferred', register_checks: { commands: ['node reg.cjs'], ok: true } });
  });
});

// FIXUSER-5 (FR-112) fix round 3 (L2): the load path at receive. The first receive is red on one test file; a receive
// with --rerun-gates on the same tip is red again. Only other files in the second run, with a green rerun of only those
// files on the same clean commit, is load (a deferral naming the red entry); anything else stays red.
describe('receive: a red from load, not code, on the same tip (FR-112)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const GE = require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'gateEvidence.js')) as {
    readStore: (file: string) => { entries: Record<string, unknown>[] };
    storeFile: (folder: string) => string;
  };
  type Plan = { main: string[]; files: boolean[]; dirty?: boolean; m?: number; f?: number };
  const SCRIPT = [
    '// gate-file-rerun: --files',
    "const fs = require('fs');",
    'const P = process.env.FAKE_GATE_PLAN || PLAN_PATH;',
    "const s = JSON.parse(fs.readFileSync(P, 'utf8'));",
    's.m = s.m || 0; s.f = s.f || 0;',
    "const i = process.argv.indexOf('--files');",
    "const tail = ['      Tests  x', '   Start at  10:00:00', '   Duration  1.00s'];",
    'const red = (files, green) => {',
    "  for (const f of files) console.log(' \\u276f ' + f + ' (1 test | 1 failed) 4ms');",
    "  for (const g of green) console.log(' \\u2713 ' + g + ' (1 test) 2ms');",
    "  for (const f of files) console.log(' FAIL  ' + f + ' > adds');",
    "  console.log(' Test Files  ' + files.length + ' failed' + (green.length ? ' | ' + green.length + ' passed' : '') + ' (' + (files.length + green.length) + ')');",
    "  for (const l of tail) console.log(l); process.exit(1);",
    '};',
    'if (i < 0) {',
    '  const f = s.main[Math.min(s.m, s.main.length - 1)]; s.m++;',
    "  fs.writeFileSync(P, JSON.stringify(s));",
    "  red([f], ['lib/z.test.ts']);",
    '} else {',
    '  const files = process.argv.slice(i + 1); const pass = s.files[Math.min(s.f, s.files.length - 1)]; s.f++;',
    "  fs.writeFileSync(P, JSON.stringify(s));",
    "  if (pass && s.dirty) fs.appendFileSync('lib/A.ts', '// changed by the rerun\\n');",
    '  if (!pass) red(files, []);',
    "  for (const f of files) console.log(' \\u2713 ' + f + ' (1 test) 2ms');",
    "  console.log(' Test Files  ' + files.length + ' passed (' + files.length + ')');",
    '  for (const l of tail) console.log(l);',
    '}',
  ].join('\n');

  const twoReceives = (plan: Plan) => {
    const p = project({}, { gates: { quick: ['node t.cjs'] } });
    const planFile = path.join(p.folder, 'gate-plan.json');
    fs.writeFileSync(planFile, JSON.stringify(plan));
    fs.writeFileSync(path.join(p.worktree, 't.cjs'), `const PLAN_PATH = ${JSON.stringify(planFile)};\n${SCRIPT}\n`);
    p.g(['add', 't.cjs'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: gate script'], p.worktree);
    p.report(`${RES}\n\n# Report A\n`);
    const first = p.run('receive', 'A');
    const second = p.run('receive', 'A', '--rerun-gates');
    const store = (): Record<string, unknown>[] => GE.readStore(GE.storeFile(p.folder)).entries;
    return { p, first, second, store };
  };

  it('other files on the same tip, green alone: load, deferred over exactly the red entry', () => {
    const { p, first, second, store } = twoReceives({ main: ['lib/a.test.ts', 'lib/b.test.ts'], files: [false, false, true] });
    expect(first.code, first.out).not.toBe(0);
    expect(second.out).toMatch(/LOAD: A's quick gate is red from load, not code: two runs of \w+ failed on different test files/);
    expect(p.find().gate_check, second.out).toMatchObject({ ok: null, state: 'deferred', supersedes: expect.any(String) });
    const def = store().filter((e) => e.kind === 'deferred');
    const gc = p.find().gate_check as { supersedes: string };
    expect(def.at(-1)).toMatchObject({ supersedes: gc.supersedes, load_files: ['lib/a.test.ts', 'lib/b.test.ts'] });
    // It names the red entry the second run wrote, the newest red quick entry before it.
    const reds = store().filter((e) => e.kind === 'quick' && e.ok === false);
    expect(gc.supersedes).toBe(reds.at(-1)?.id);
  }, 240_000);

  it('the same file red in both runs stays red (a code red)', () => {
    const { p, second } = twoReceives({ main: ['lib/a.test.ts', 'lib/a.test.ts'], files: [false] });
    expect(second.out).toMatch(/Not load: lib\/a\.test\.ts failed in both runs of the same commit: a code red/);
    expect(second.out).not.toMatch(/^LOAD:/m);
    expect(p.find().gate_check).toMatchObject({ ok: false });
  }, 240_000);

  // A rerun that is red again takes the same branch in receiveChecks.mjs loadRed as the unclean one below (fileOutcome
  // not ok: "Not load: ..., but the rerun ... was not green", the red stands); fileOutcome's red-again verdict is
  // proven in trackFlaky.test.ts ('red again names every red file'), so it has no receive pair of its own (TEST-TRIM-2).
  it('a green rerun that leaves the tree unclean stays red', () => {
    const { p, second } = twoReceives({ main: ['lib/a.test.ts', 'lib/b.test.ts'], files: [false, false, true], dirty: true });
    expect(second.out).toMatch(/Not load: .*the rerun of only those files was not green \(.*uncommitted/);
    expect(p.find().gate_check).toMatchObject({ ok: false });
  }, 240_000);
});

// RUN-STOP-1 (acceptance 3): a receive whose task branch moved since a live receive of the same task claimed it stops
// that receive's wait-mode run (its process tree) with one STOPPED line and receives; on the same tip it still refuses
// with ALREADY RECEIVING and stops nothing. The old receive is a planted run whose runner is a sleeping process this
// test started (killed by its pid only).
describe('receive on a moved tip stops the stale run (RUN-STOP-1)', () => {
  // The holder this test started is ended at the end of its own test, and only while it still lives: a pid ended
  // earlier may already belong to another process (Windows hands pids out again quickly).
  const started: number[] = [];
  afterEach(() => {
    for (const pid of started.splice(0)) {
      if (!alive(pid)) continue;
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  });
  const { pidAlive: alive } = require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'pidIdentity.js')) as { pidAlive: (pid: number) => boolean };
  /** The old receive: a live run (runs/receive-old1.*) and its claim on `claimTip`, held by a sleeping process. */
  const plantOldReceive = (p: ReturnType<typeof project>, claimTip: string, runTips: string[] = [claimTip]) => {
    // The holder is a grandchild, not a child of this test process: a killed child stays a zombie (kill(pid, 0) still
    // succeeds) until this process reaps it, and it cannot while a synchronous run blocks the event loop. On Linux CI
    // that made the stopped holder look alive to the receive's claim check (ALREADY RECEIVING). A real stale receive
    // is never the new receive's child either.
    const launcher = spawnSync(
      process.execPath,
      ['-e', "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); process.stdout.write(String(c.pid));"],
      { encoding: 'utf8', windowsHide: true, env: cleanEnv() },
    );
    const pid = Number(launcher.stdout);
    expect(pid, launcher.stderr).toBeGreaterThan(0);
    started.push(pid);
    const now = new Date().toISOString();
    const runs = path.join(p.folder, 'runs');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'receive-old1.json'), JSON.stringify({ id: 'receive-old1', command: 'receive', args: ['A'], what: 'ravenseat receive A', startedAt: now, hardSec: 3600, tips: runTips }));
    fs.writeFileSync(path.join(runs, 'receive-old1.out'), '');
    fs.writeFileSync(path.join(runs, 'receive-old1.pid'), String(pid));
    const claims = path.join(p.folder, 'receive-claims');
    fs.mkdirSync(claims, { recursive: true });
    // The test project sets no projectName, so the config's default names the claim (as receiveDedup.test.ts).
    fs.writeFileSync(path.join(claims, 'theProject--A.json'), JSON.stringify({ pid, id: 'A', started: now, at: now, tip: claimTip }));
    return pid;
  };

  it('a moved tip: the old run is stopped with the STOPPED line, and this receive goes on', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const tip = p.g(['rev-parse', 'queue/A']);
    const oldTip = p.g(['rev-parse', 'develop']);
    const pid = plantOldReceive(p, oldTip);
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toContain(`STOPPED stale run receive-old1 (gated ${oldTip.slice(0, 12)}, tip is now ${tip.slice(0, 12)})`);
    expect(r.error).not.toMatch(/ALREADY RECEIVING/);
    expect(alive(pid)).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(p.folder, 'runs', 'receive-old1.done.json'), 'utf8'))).toMatchObject({ exit: 'stopped' });
    expect(p.find().status).toBe('review');
  });

  it("a moved tip, but the live run gates another tip than the claim: not the holder's run, so nothing is stopped", () => {
    // KS-S26 (review security#2 L1): the run stopped must be the stale holder's own (its tips hold the claim's tip).
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const oldTip = p.g(['rev-parse', 'develop']);
    const pid = plantOldReceive(p, oldTip, ['f'.repeat(40)]);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/^ALREADY RECEIVING: A is being received by pid \d+/);
    expect(r.out).not.toMatch(/STOPPED/);
    expect(alive(pid)).toBe(true);
    expect(fs.existsSync(path.join(p.folder, 'runs', 'receive-old1.done.json'))).toBe(false);
  });

  it('the same tip: still ALREADY RECEIVING, and nothing is stopped', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const pid = plantOldReceive(p, p.g(['rev-parse', 'queue/A']));
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/^ALREADY RECEIVING: A is being received by pid \d+/);
    expect(r.out).not.toMatch(/STOPPED/);
    expect(alive(pid)).toBe(true);
    expect(fs.existsSync(path.join(p.folder, 'runs', 'receive-old1.done.json'))).toBe(false);
    expect(p.find().status).toBe('running');
  });
});

// RUN-STOP-1 (acceptance 1): `ravenseat run stop <run-id>` (cli/runStop.mjs, run as its own process against a temporary
// data folder) on a live wait-mode run started by the real runner (lib/waitRunner.js, its guard, a command that starts a
// grandchild): the runner and the grandchild are gone, the done file says exit "stopped" with the reason, the key is
// free and a --wait returns at once. Asked again, an unknown id and no id give their line and exit code. Here, not in a
// file of its own, so the E2E file count stays at its baseline; the unit cases are in lib/__tests__/waitMode.test.ts.
describe('ravenseat run stop <run-id> (RUN-STOP-1)', () => {
  const W = require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'waitMode.js'));
  const PI = require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'pidIdentity.js'));
  const STOP = path.join(ROOT, 'scripts', 'orchestrator', 'cli', 'runStop.mjs');
  // A test that fails before its stop ends its run the same way (stopRun: by the run's own pid, identity checked, with
  // the tree), never by a bare pid that may have been handed to another process meanwhile.
  const runs: { folder: string; id: string }[] = [];
  afterEach(() => {
    for (const r of runs.splice(0)) W.stopRun({ folder: r.folder, id: r.id, reason: 'test cleanup' });
  });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (what: string, ok: () => boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await pause(100);
    }
  };

  it('acceptance 1: stops a live run with its whole process tree, marks it stopped and frees the key', async () => {
    const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-cli-')));
    temporary.push(data);
    const folder = W.runsFolder(data);
    const grandPidFile = path.join(data, 'grandchild.pid');
    const script = path.join(data, 'tree.js');
    // The command the run runs: starts a grandchild that sleeps, writes its pid, and sleeps itself.
    fs.writeFileSync(
      script,
      [
        "const { spawn } = require('node:child_process');",
        "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        `require('node:fs').writeFileSync(${JSON.stringify(grandPidFile)}, String(c.pid));`,
        'setInterval(() => {}, 1000);',
      ].join('\n'),
    );
    const env = cleanEnv({ QUEUE_FOLDER: data });
    const run = W.startOrAttach({ folder, command: 'gates', args: ['--stop-test'], key: 'stoptest', what: 'ravenseat gates --stop-test', childArgv: [script], cwd: data, hardSec: 600, env });
    runs.push({ folder, id: run.id });
    const pidFile = path.join(folder, `${run.id}.pid`);
    await until('the runner pid and the grandchild', () => fs.existsSync(pidFile) && fs.existsSync(grandPidFile));
    const runner = Number(fs.readFileSync(pidFile, 'utf8'));
    const grand = Number(fs.readFileSync(grandPidFile, 'utf8'));
    expect(W.runState(folder, run.id).running).toBe(true);
    expect(PI.pidAlive(grand)).toBe(true);

    // Not runNode: this process is the runner's parent, and while spawnSync blocks it, it cannot collect the ended runner,
    // which on macOS still answers as alive to the stop that waits for it.
    const stop = spawn(process.execPath, [STOP, 'stop', run.id, '--reason', 'botched run'], { env, cwd: data, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 45_000, killSignal: 'SIGKILL' });
    const r = { code: null as number | null, stdout: '', stderr: '' };
    stop.stdout.setEncoding('utf8').on('data', (d: string) => (r.stdout += d));
    stop.stderr.setEncoding('utf8').on('data', (d: string) => (r.stderr += d));
    r.code = await new Promise<number | null>((resolve, reject) => stop.once('error', reject).once('close', resolve));
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const said = (ext: string) => (fs.existsSync(path.join(folder, `${run.id}.${ext}`)) ? fs.readFileSync(path.join(folder, `${run.id}.${ext}`), 'utf8') : '');
    expect(r.stdout, `${said('err')}${said('out')}`).toMatch(new RegExp(`^STOPPED run ${run.id} \\(ravenseat gates --stop-test\\): its process tree \\(runner pid ${runner}\\) was ended`));
    await until('the tree to be gone', () => !PI.pidAlive(runner) && !PI.pidAlive(grand), 15_000);
    expect(JSON.parse(fs.readFileSync(path.join(folder, `${run.id}.done.json`), 'utf8'))).toMatchObject({ exit: 'stopped', reason: 'botched run' });
    expect(W.runState(folder, run.id)).toMatchObject({ done: true, stopped: true });
    // The key is free: the stopped run is no live run any more, so the same key starts a new run.
    expect(W.liveRuns(folder).map((x: { id: string }) => x.id)).not.toContain(run.id);
    const sink = { write: (_s: string, cb?: () => void) => (cb?.(), true) };
    const w = await W.waitFor({ folder, id: run.id, blockSec: 60, stdout: sink, stderr: sink });
    expect(w).toMatchObject({ done: true, exit: 1, stopped: true });

    // Asked again: one line, exit 0. An unknown id: exit 1 with the live runs (none here). No id: usage, exit 2.
    const again = runNode(STOP, ['stop', run.id], { env, cwd: data });
    expect(again.code, again.out).toBe(0);
    expect(again.stdout.trim()).toBe(`Run ${run.id} has already been stopped; nothing to stop.`);
    const unknown = runNode(STOP, ['stop', 'gates-nosuchrun'], { env, cwd: data });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toMatch(/no run gates-nosuchrun in /);
    expect(unknown.stderr).toMatch(/No run is live\./);
    expect(runNode(STOP, ['stop'], { env, cwd: data }).code).toBe(2);
  }, 60_000);

  it("KS-S26 (review security#3 L2): the real trackHere in a linked worktree refuses another track's run, whatever QUEUE_ROOT says", () => {
    const p = project();
    const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-track-')));
    temporary.push(data);
    const folder = W.runsFolder(data);
    fs.mkdirSync(folder, { recursive: true });
    // Another track's run, just started (no runner pid yet): nothing here is a process.
    fs.writeFileSync(
      path.join(folder, 'receive-other1.json'),
      JSON.stringify({ id: 'receive-other1', command: 'receive', args: ['B'], what: 'ravenseat receive B', startedAt: new Date().toISOString(), hardSec: 600 }),
    );
    // QUEUE_ROOT and CLAUDE_PROJECT_DIR point at the main tree: they no longer make the worktree count as it.
    const env = cleanEnv({ QUEUE_FOLDER: data, QUEUE_ROOT: p.repo, CLAUDE_PROJECT_DIR: p.repo });
    const fromTrack = runNode(STOP, ['stop', 'receive-other1'], { env, cwd: p.worktree });
    expect(fromTrack.code, fromTrack.out).toBe(1);
    expect(fromTrack.stderr).toContain('run receive-other1 is not a run of track A');
    // From the main tree the same id reaches stopRun (still starting: exit 1 with that line, nothing written).
    const fromMain = runNode(STOP, ['stop', 'receive-other1'], { env, cwd: p.repo });
    expect(fromMain.code, fromMain.out).toBe(1);
    expect(fromMain.stderr).toContain('Run receive-other1 is still starting');
    expect(fs.existsSync(path.join(folder, 'receive-other1.done.json'))).toBe(false);
  });
});

describe("receive's gate run outlives its caller and runs once per tip (FIXUSER-4, FR-41)", () => {
  // Green after 4 s, only where the track's file is checked out.
  const SLOW = `node -e "setTimeout(function(){process.exit(require('fs').existsSync('lib/A.ts')?0:1)},4000)"`;
  const GATES = path.join(ROOT, 'scripts', 'orchestrator', 'gates.mjs');
  const GE = require(path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'gateEvidence.js'));

  it('a stopped caller leaves the run going; a second call follows it, and the evidence is recorded once', async () => {
    const p = project({}, { gates: { quick: [SLOW] } });
    // vitest.config.mjs turns the detached run off for test runs (TESTRAM-2); this test is about it, so it turns it on.
    const env = { ...p.env, QUEUE_GATE_QUEUE_DIR: path.join(p.folder, 'gate-queue'), QUEUE_GATE_DETACH: 'on' } as NodeJS.ProcessEnv;
    const argv = [GATES, '--quick', '--evidence', '--cwd', p.worktree, '--track', 'A'];
    const caller = spawn(process.execPath, argv, { cwd: p.worktree, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    caller.stdout.on('data', (d) => (out += String(d)));
    const ended = new Promise((r) => caller.on('exit', r));
    const end = Date.now() + 30_000;
    while (!/DETACHED: .* run in pid (\d+)/.test(out)) {
      if (Date.now() > end) throw new Error(`no DETACHED line: ${out}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    // The caller is stopped (as `timeout 120 ravenseat receive` did) while its gate command still sleeps.
    caller.kill();
    await ended;
    const second = spawnSync(process.execPath, argv, { cwd: p.worktree, env, encoding: 'utf8', timeout: 60_000 });
    expect(second.stdout, second.stderr).toMatch(/FOLLOWING: a gate run for A on [0-9a-f]{12} is already running/);
    expect(second.status, second.stdout).toBe(0);
    const tip = p.g(['rev-parse', 'queue/A']);
    const entries = GE.readStore(GE.storeFile(p.folder)).entries.filter((e: { sha?: string }) => e.sha === tip);
    expect(entries.map((e: { ok?: boolean }) => e.ok)).toEqual([true]);
  }, 90_000);
});

// FAULT-MERGE-1: a git call that failed was read as an empty answer, so receive and merge went on as if the track had
// changed nothing, and red on base reset a worktree it had not seen to be clean.
describe('a failed git call is never read as no changes (FAULT-MERGE-1)', () => {
  /**
   * The CLI's git calls whose arguments match `args` (and, with `from`, that are made inside that function) fail; the
   * real git answers all others. Returns every git argument line the CLI ran, the failed ones too.
   */
  const failGit = (p: ReturnType<typeof project>, args: RegExp, from = '') => {
    const log = path.join(p.folder, 'git-calls.log');
    const preload = path.join(p.folder, 'fail-git.cjs');
    fs.writeFileSync(log, '');
    fs.writeFileSync(
      preload,
      [
        "const cp = require('node:child_process');",
        "const fs = require('node:fs');",
        'const { spawnSync, execFileSync } = cp;',
        'Error.stackTraceLimit = 50;',
        'const fails = (cmd, args) => {',
        "  if (cmd !== 'git' || !Array.isArray(args)) return false;",
        "  const line = args.join(' ');",
        `  fs.appendFileSync(${JSON.stringify(log)}, line + '\\n');`,
        `  return ${args}.test(line) && new Error().stack.includes(${JSON.stringify(from)});`,
        '};',
        "const bad = { pid: 1, status: 128, signal: null, stdout: '', stderr: 'fatal: made to fail', output: [null, '', 'fatal: made to fail'] };",
        'cp.spawnSync = (cmd, args, ...rest) => (fails(cmd, args) ? bad : spawnSync(cmd, args, ...rest));',
        'cp.execFileSync = (cmd, args, ...rest) => {',
        "  if (fails(cmd, args)) throw Object.assign(new Error('git: made to fail'), bad);",
        '  return execFileSync(cmd, args, ...rest);',
        '};',
        "require('node:module').syncBuiltinESMExports();",
        '',
      ].join('\n'),
    );
    p.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require "${preload.replace(/\\/g, '/')}"`.trim();
    return () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  };

  it('receive stops on each failed whole-track diff, with no gate run and the last package kept; the next receive works', () => {
    const p = project();
    p.report(`${RES}\n\n# Report A\n`);
    const last = path.join(p.scratch, 'rev-A', 'last.md');
    fs.mkdirSync(path.dirname(last), { recursive: true });
    fs.writeFileSync(last, 'the last package\n');
    for (const [args, named] of [
      [/ diff --stat \w+\.\.\.\w+$/, 'git diff --stat '],
      [/ diff \w+\.\.\.\w+$/, 'git diff '],
      [/ diff --name-status --no-renames \w+\.\.\.\w+$/, 'git diff --name-status --no-renames '],
      [/ diff --numstat --no-renames \w+\.\.\.\w+$/, 'git diff --numstat --no-renames '],
    ] as [RegExp, string][]) {
      failGit(p, args);
      const r = p.run('receive', 'A');
      expect(r.error, r.out).toContain(`A is not received: ${named}`);
      expect(r.error).toMatch(new RegExp(`Nothing was done\\. Check it with ${named}\\S+, then run .* receive A again\\.`));
      expect(r.code).toBe(1);
      expect(r.out).not.toMatch(/GATES \(receive\)/);
      expect(p.find().status).toBe('running');
      expect(p.find().gate_check).toBeUndefined();
      expect(fs.readFileSync(last, 'utf8')).toBe('the last package\n');
    }
    p.env.NODE_OPTIONS = process.env.NODE_OPTIONS ?? '';
    const ok = p.run('receive', 'A');
    expect(ok.code, ok.error + ok.out).toBe(0);
    expect(fs.existsSync(last)).toBe(false);
  }, 120_000);

  it('after a fix round, a delta git cannot read gives the reviewers the whole diff, never an empty one', () => {
    const p = project({ class: 'D' }, { gates: { quick: [OK_GATE] } });
    p.report(`${RES}\n\n# Report A\n`);
    const first = p.run('receive', 'A');
    expect(first.code, first.error + first.out).toBe(0);
    reviewersReported(p.folder);
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8')) as Queue;
    expect(q.tasks[0].review_sha).toBe(p.g(['rev-parse', 'queue/A']));
    Object.assign(q.tasks[0], { status: 'running', resumed: [{ reason: 'fix', round: 2, time: new Date(Date.now() + 1000).toISOString() }] });
    fs.writeFileSync(file, JSON.stringify(q));
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 1;\nexport const fixed = 2;\n');
    p.g(['commit', '-q', '-am', 'fix: A'], p.worktree);
    failGit(p, / diff [0-9a-f]{40}\.\.[0-9a-f]{40}$/);
    const r = p.run('receive', 'A');
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/Whole review package: git could not read the changes since the last review/);
    const folder = String(p.find().review_package);
    expect(fs.readFileSync(path.join(folder, 'diff.patch'), 'utf8')).toMatch(/\+export const a = 1;\n\+export const fixed = 2;/);
    expect(fs.existsSync(path.join(folder, 'diff-full.patch'))).toBe(false);
  }, 120_000);

  it.each([
    ['the files that must stay out of git', / diff --name-only --diff-filter=ACMR refs\/heads\/develop\.\.\.\w+ --$/, 'git diff --name-only ', []],
    // mergeChecks.mjs stops on a failed focus diff before it reads --allow-focus, so the row with the flag covers the one
    // without it (TEST-TRIM-2).
    ['the focus markers, also with --allow-focus', / diff develop\.\.\.\w+$/, 'git diff develop...', ['--allow-focus']],
  ] as [string, RegExp, string, string[]][])('merge stops before git merge when the diff fails: %s', (_what, args, named, flags) => {
    const p = project({ status: 'review' }, { gates: { quick: [OK_GATE] } });
    const before = p.g(['rev-parse', 'develop']);
    const calls = failGit(p, args, 'mergeChecks');
    const r = p.run('merge', 'A', '--without-fill', ...flags);
    expect(r.error, r.out).toContain(`STOP: A is not merged. ${named}`);
    expect(r.error).toContain('Nothing was done.');
    expect(r.code).toBe(1);
    expect(calls().filter((l) => /(^| )merge /.test(l))).toEqual([]);
    expect(p.g(['rev-parse', 'develop'])).toBe(before);
    expect(p.find().status).toBe('review');
  }, 60_000);

  const redOnBase = () => {
    const p = project({}, { gates: { quick: [GATE], redOnBase: `node -e "require('fs').appendFileSync('../red-on-base-ran','x')" {files}` } });
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.test.ts'), '// a test\n');
    p.g(['add', 'lib/A.test.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'test: A'], p.worktree);
    p.report(`${RES}\n\n# Report A\n`);
    return { p, ran: () => fs.existsSync(path.join(p.folder, 'red-on-base-ran')) };
  };
  const resets = (lines: string[]) => lines.filter((l) => l.includes('reset -q --hard'));

  it('red on base: a failed git status is an error verdict; no test runs and nothing is reset', () => {
    const { p, ran } = redOnBase();
    const calls = failGit(p, / status --porcelain --untracked-files=no$/, 'redOnBaseCheck');
    const r = p.run('receive', 'A');
    expect(p.find().red_on_base, r.error + r.out).toMatchObject({ verdict: 'error', reason: expect.stringContaining('git status --porcelain') });
    expect(resets(calls())).toEqual([]);
    expect(ran()).toBe(false);
    // The check is a warning only: the delivery itself is received.
    expect(r.code, r.error + r.out).toBe(0);
  }, 60_000);

  it('red on base: a clean worktree (an empty git status) is checked as before', () => {
    const { p, ran } = redOnBase();
    const calls = failGit(p, /^no call$/);
    const r = p.run('receive', 'A');
    expect(p.find().red_on_base, r.error + r.out).toMatchObject({ verdict: 'unproven' });
    expect(ran()).toBe(true);
    expect(resets(calls())).toHaveLength(1);
  }, 60_000);
});

describe('SSD runaway-log watchdog in waitRunner.js (TIMELOG-READER-SSD-1)', () => {
  const WAIT_RUNNER = path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'waitRunner.js');

  it('terminates a child that exceeds QUEUE_MAX_RUN_LOG_BYTES and marks doneFile logOverflow=true', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-ssd-watch-'));
    temporary.push(dir);
    const outPath = path.join(dir, 'run.out');
    const errPath = path.join(dir, 'run.err');
    const donePath = path.join(dir, 'run.done');
    const pidPath = path.join(dir, 'run.pid');
    const outFd = fs.openSync(outPath, 'w');
    const errFd = fs.openSync(errPath, 'w');
    try {
      const r = spawnSync(
        process.execPath,
        [
          WAIT_RUNNER,
          donePath,
          pidPath,
          '20',
          '-',
          'ssd-test',
          '--',
          '-e',
          'const chunk = "X".repeat(8192); setInterval(() => process.stdout.write(chunk), 5);',
        ],
        {
          stdio: ['ignore', outFd, errFd],
          env: cleanEnv({ QUEUE_MAX_RUN_LOG_BYTES: '65536', QUEUE_LOG_WATCH_MS: '50' }),
          timeout: 15_000,
          windowsHide: true,
        },
      );
      expect(r.status).toBe(0);
    } finally {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
    }
    const done = JSON.parse(fs.readFileSync(donePath, 'utf8'));
    expect(done.exit).toBe(1);
    expect(done.logOverflow).toBe(true);
    expect(done.logBytes).toBeGreaterThan(65_536);
    expect(fs.readFileSync(outPath, 'utf8')).toContain('SSD protection');
  }, 20_000);
});
