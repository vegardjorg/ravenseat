// =============================================================
// doctorBaseline.test.ts: the safety baseline lines of `ravenseat doctor` (cli/doctorBaseline.mjs) and the config rules for
// the new keys (productionBranch, deployCommands, secretScan, largeFileMb in cli/doctor.mjs).
//
// Why: users have very different stacks; the checks must work with plain git and file names, name each risk in one
// line with one fix, FAIL only on a secret file in git, and never change anything. Temporary git repos only; the fake
// key header is built at run time.
//
// TEST-CONSOL-1: a test that needs no committed file shares ONE project (`bare`, made in beforeAll) and starts with
// bare.reset({ config, loose, queue, userClaude }): it writes that test's config, queue.json, the user's CLAUDE.md and
// its loose files, and removes the loose files of the test before. Every test sets its own state, so the order does not
// matter. A test whose fixture needs committed files (or changes git: branches, remotes) keeps its own project.
// =============================================================
import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const QUEUE = path.join(PLUGIN, 'scripts', 'orchestrator', 'queue.mjs');
const PEM = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

type Check = { status: 'OK' | 'INFO' | 'WARN' | 'FAIL'; name: string; message: string; fix: string | null };

/** A temporary project: a git repo, `files` committed, `loose` written but not committed, and a config. */
function project({ config = {}, files = {}, loose = {}, env: extra = {} }: { config?: object; files?: Record<string, string | Buffer>; loose?: Record<string, string>; env?: Record<string, string> } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-baseline-'));
  temporary.push(root);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe' });
  const write = (all: Record<string, string | Buffer>) => {
    for (const [f, text] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
  };
  copyRepo(root, { branch: 'main', files: { 'README.md': 'x\n' }, message: 'start' });
  if (Object.keys(files).length) {
    write(files);
    g('add', '-f', '.');
    g('commit', '-q', '-m', 'files');
  }
  g('branch', 'staging');
  write(loose);
  let written = Object.keys(loose);
  const data = path.join(os.tmpdir(), `queue-baseline-data-${path.basename(root)}`);
  temporary.push(data);
  fs.mkdirSync(data);
  seedQueue(data, { projects: {} });
  const configFile = path.join(data, 'queue.config.json');
  const setConfig = (c: object) => fs.writeFileSync(configFile, JSON.stringify({ loadGuard: { minFreeMemoryPct: null }, ...c }));
  setConfig(config);
  /**
   * TEST-CONSOL-1: puts the project in the state one test needs, whatever the test before left: the loose files of the
   * last reset are removed (and the folders they leave empty), then `loose`, the config, queue.json and the user's
   * CLAUDE.md (none when not given) are written.
   */
  const reset = ({ config: c = {}, loose: l = {}, queue, userClaude }: { config?: object; loose?: Record<string, string>; queue?: object; userClaude?: string } = {}) => {
    for (const f of written) {
      fs.rmSync(path.join(root, f), { force: true });
      for (let d = path.dirname(path.join(root, f)); d !== root && fs.existsSync(d) && fs.readdirSync(d).length === 0; d = path.dirname(d)) fs.rmdirSync(d);
    }
    write(l);
    written = Object.keys(l);
    setConfig(c);
    seedQueue(data, { projects: {}, extra: queue });
    fs.rmSync(path.join(data, 'claude'), { recursive: true, force: true });
    if (userClaude !== undefined) {
      fs.mkdirSync(path.join(data, 'claude'), { recursive: true });
      fs.writeFileSync(path.join(data, 'claude', 'CLAUDE.md'), userClaude);
    }
  };
  const env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: root,
    QUEUE_HOOKS: path.join(PLUGIN, 'hooks', 'hooks.json'),
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    // A real-looking identity by default, whatever the machine running the tests has.
    GIT_COMMITTER_NAME: 'Queue Owner',
    GIT_COMMITTER_EMAIL: 'owner@company.no',
    // The instruction size rows read the user's Claude folder and every folder above the project: keep both inside the test.
    RAVENSEAT_CLAUDE_DIR: path.join(data, 'claude'),
    RAVENSEAT_MANAGED_CLAUDE_MD: '',
    RAVENSEAT_INSTRUCTIONS_TOP: root,
    ...extra,
  };
  /** The doctor runs, with `e` as the environment (withEnv adds to the project's own). */
  const doctor = (e: NodeJS.ProcessEnv) => ({
    run: (...more: string[]) => {
      const r = spawnSync(process.execPath, [QUEUE, 'doctor', '--json', ...more], { encoding: 'utf8', env: e, cwd: root });
      return { code: r.status, checks: (JSON.parse(r.stdout).checks as Check[]) };
    },
    text: () => spawnSync(process.execPath, [QUEUE, 'doctor'], { encoding: 'utf8', env: e, cwd: root }).stdout,
    lines: (name: string) => {
      const r = spawnSync(process.execPath, [QUEUE, 'doctor', '--json'], {
        encoding: 'utf8',
        env: { ...e, QUEUE_DOCTOR_CHECKS: name },
        cwd: root,
      });
      return (JSON.parse(r.stdout).checks as Check[]).filter((c) => c.name === name);
    },
  });
  return { root, g, env, ...doctor(env), withEnv: (more: Record<string, string>) => doctor({ ...env, ...more }), reset };
}

/** TEST-CONSOL-1: the shared project of every test without committed files (each starts with bare.reset). */
let bare: ReturnType<typeof project>;
beforeAll(() => {
  bare = project();
});

describe('ravenseat doctor: the safety baseline', () => {
  it('a missing base branch and a gate naming a missing script are FAIL', () => {
    const p = project({ config: { gates: { quick: ['npm run nope'], full: [] }, baseBranch: 'develop' }, files: { 'package.json': '{}' } });
    const r = p.run();
    expect(r.code).toBe(1);
    const hit = (n: string) => r.checks.find((c) => c.name === n);
    expect(hit('base')?.status).toBe('FAIL');
    expect(hit('gates')?.status).toBe('FAIL');
    expect(hit('gates')?.message).toContain('npm run nope');
  });

  it('gates: a gate whose program is not installed WARNs by name (never FAIL, never run); found ones are quiet', () => {
    // A program name no machine has, a path missing in the repo, and ones that are there (git, node, a repo script).
    const p = project({
      config: { gates: { quick: ['rt-no-such-tool-xyz -q', 'git status', './scripts/gone.sh'], full: ['node scripts/ok.js', './scripts/ok.js'] } },
      files: { 'scripts/ok.js': '' },
    });
    const r = p.run();
    expect(r.code).toBe(0);
    const g = r.checks.filter((c) => c.name === 'gates');
    expect(g.map((c) => c.status)).toEqual(['OK', 'WARN']);
    expect(g[1].message).toBe(
      'gate program(s) not found on PATH: rt-no-such-tool-xyz (in "rt-no-such-tool-xyz -q"), ./scripts/gone.sh (in "./scripts/gone.sh"). Such a gate is red on every run',
    );
    expect(g[1].fix).toMatch(/^install the program and put its folder on PATH for Claude Code .*read from the repo root$/);
    expect(fs.existsSync(path.join(p.root, 'scripts', 'gone.sh'))).toBe(false);
  }, 60_000);

  it('a clean project: OK lines, no FAIL, and nothing is written', () => {
    const p = project({
      config: { gates: { quick: ['npm test'], full: [] }, baseBranch: 'staging', productionBranch: 'main' },
      files: { '.gitignore': '.env\n', '.env.example': 'API_KEY=\n', 'package.json': JSON.stringify({ scripts: { test: 'x' } }), 'package-lock.json': '{}', '.gitlab-ci.yml': 'test:\n  script: npm test\n' },
      loose: { '.env': 'API_KEY=real\n' },
    });
    const before = fs.readdirSync(p.root).sort();
    const r = p.run();
    expect(r.code).toBe(0);
    const by = (n: string) => r.checks.filter((c) => c.name === n).map((c) => c.status);
    expect(by('secrets')).toEqual(['OK']);
    expect(by('gates')).toEqual(['OK']);
    expect(by('ci')).toEqual(['OK']);
    expect(r.checks.find((c) => c.name === 'ci')?.message).toMatch(/GitLab CI/);
    expect(by('lockfile')).toEqual(['OK']);
    expect(by('prod')).toEqual(['OK']);
    expect(by('largefile')).toEqual(['OK']);
    expect(fs.readdirSync(p.root).sort()).toEqual(before);
  }, 60_000);

  it('secrets: a tracked .env and private key FAIL (exit 1), a test-folder key WARNs, an unignored one WARNs', () => {
    const p = project({
      files: {
        '.env.production': 'DB_URL=x\n',
        'deploy/server.pem': `${PEM}\nabc\n`,
        'certs/public.pem': '-----BEGIN CERTIFICATE-----\nabc\n',
        'tests/fixtures/dummy.pem': `${PEM}\nabc\n`,
        'config/service-account.json': '{}',
        '.env.sample': 'X=\n',
      },
      loose: { '.env.local': 'X=1\n', 'id_ed25519': 'k' },
    });
    const r = p.run();
    expect(r.code).toBe(1);
    const s = r.checks.filter((c) => c.name === 'secrets');
    expect(s.map((c) => c.status)).toEqual(['FAIL', 'WARN', 'WARN']);
    expect(s[0].message).toMatch(/^secret file\(s\) in git: \.env\.production, config\/service-account\.json, deploy\/server\.pem\./);
    expect(s[0].message).not.toMatch(/public\.pem|\.env\.sample|dummy/);
    expect(s[0].fix).toMatch(/git rm --cached .*change the keys/);
    expect(s[1].message).toMatch(/tests\/fixtures\/dummy\.pem/);
    expect(s[2].message).toMatch(/not in \.gitignore: \.env\.local, id_ed25519/);
    for (const c of s) expect(c.fix).toEqual(expect.any(String));
  }, 60_000);

  it('gates, ci, prod and lockfile: WARN/INFO with a one-line fix each', () => {
    const p = project({
      config: { baseBranch: 'main', productionBranch: 'main' },
      files: { 'package.json': '{}', 'Cargo.toml': '[package]\n', '.gitignore': 'yarn.lock\n' },
      loose: { 'yarn.lock': '' },
    });
    const r = p.run();
    expect(r.code).toBe(0);
    const one = (n: string) => r.checks.filter((c) => c.name === n);
    expect(one('gates')[0]).toMatchObject({ status: 'WARN', message: expect.stringMatching(/your agents run no checks/) });
    expect(one('ci')[0]).toMatchObject({ status: 'INFO', message: expect.stringMatching(/^no CI config found/) });
    expect(one('prod')[0]).toMatchObject({ status: 'WARN', message: expect.stringMatching(/same as baseBranch \(main\): every batch push goes straight to production/) });
    const lock = one('lockfile');
    expect(lock.map((c) => c.status)).toEqual(['WARN', 'INFO']);
    expect(lock[0].message).toMatch(/^yarn\.lock exists but is not in git/);
    expect(lock[1].message).toMatch(/^Cargo\.toml has no lockfile in git/);
    for (const c of [...one('gates'), ...one('ci'), ...one('prod'), ...lock]) expect(c.fix).toMatch(/^\S.*[^.]$/);
    // The text form: one line per check, the hint on the next.
    expect(p.text()).toMatch(/^WARN {2}gates {6}gates\.quick and gates\.full are empty.*\n {17}fix: /m);
  }, 60_000);

  it('largefile: WARN over largeFileMb (configurable), and no prod line when productionBranch is not set', () => {
    const big = Buffer.alloc(2 * 1024 * 1024, 7);
    const p = project({ config: { largeFileMb: 1 }, files: { 'data/dump.bin': big } });
    const l = p.lines('largefile');
    expect(l[0]).toMatchObject({ status: 'WARN', message: expect.stringMatching(/^1 tracked file\(s\) over 1 MB: data\/dump\.bin \(2\.0 MB\)/) });
    expect(p.lines('prod')).toEqual([]);
    // The same tracked file under the default limit (TEST-CONSOL-1: the config changes, not the project).
    p.reset();
    expect(p.lines('largefile')[0].status).toBe('OK');
  }, 60_000);

  it('push-check before the first push: exit 0, says it is normal and what comes next', () => {
    const p = project({ config: { baseBranch: 'main' } });
    const push = () => spawnSync(process.execPath, [path.join(path.dirname(QUEUE), 'push-check.mjs')], { encoding: 'utf8', env: p.env, cwd: p.root });
    let r = push();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('normal before the first push');
    expect(r.stdout).toContain('git remote add origin');
    p.g('remote', 'add', 'origin', 'https://example.invalid/x.git');
    // PUSH-WORD-ONLY-1: no owner "push" in the chat (an empty transcripts folder): the state only, no push command.
    const transcripts = path.join(p.root, '..', `${path.basename(p.root)}-transcripts`);
    temporary.push(transcripts);
    fs.mkdirSync(transcripts, { recursive: true });
    p.env.QUEUE_TRANSCRIPTS = transcripts;
    r = push();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("The first push is the owner's word.");
    expect(r.stdout).not.toContain('git push');
    // The owner's "push" in the main session's transcript: the first push command as before.
    const row = { type: 'user', origin: { kind: 'human' }, uuid: 'u-push', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'user', content: 'push' } };
    fs.writeFileSync(path.join(transcripts, 'session.jsonl'), `${JSON.stringify(row)}\n`);
    r = push();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('git push -u origin main');
    expect(r.stdout).not.toContain('git remote add');
  }, 60_000);

  it('identity: a test identity WARNs with the repo-local command', () => {
    bare.reset();
    expect(bare.lines('identity')[0].status).toBe('OK');
    const bad = bare.withEnv({ GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.com' });
    const c = bad.lines('identity')[0];
    expect(c).toMatchObject({ status: 'WARN', message: expect.stringMatching(/x@example\.com.*ravenseat merge will refuse/) });
    expect(c.fix).toContain('git config user.email');
    expect(c.fix).not.toContain('--global');
    expect(bad.run().code).toBe(0);
  }, 60_000);

  it('branches: a merged agent branch is named, one with a worktree or unmerged work is not', () => {
    const p = project({ config: { baseBranch: 'main' } });
    p.g('branch', 'worktree-agent-old');
    p.g('branch', 'worktree-agent-live');
    p.g('worktree', 'add', '-q', path.join(p.root, '.claude', 'worktrees', 'live'), 'worktree-agent-live');
    p.g('switch', '-q', '-c', 'worktree-agent-open');
    p.g('commit', '-q', '--allow-empty', '-m', 'not merged');
    p.g('switch', '-q', 'main');
    const b = p.lines('branches');
    expect(b).toHaveLength(1);
    expect(b[0]).toMatchObject({ status: 'WARN', message: '1 merged agent branch(es) with no worktree left: worktree-agent-old' });
    expect(b[0].fix).toContain('git branch -d worktree-agent-old');
  }, 60_000);

  it('config: the new keys are known, and bad values FAIL', () => {
    const p = bare;
    p.reset({ config: { productionBranch: 'main', deployCommands: ['fly deploy'], secretScan: { enabled: true, maxBytes: 1000, timeoutMs: 500 }, largeFileMb: 2 } });
    expect(p.lines('config')).toEqual([expect.objectContaining({ status: 'OK' })]);
    p.reset({ config: { productionBranch: 'my branch', deployCommands: ['', 3], secretScan: { maxBytes: -1, timeoutMs: 1.5, enable: true }, largeFileMb: 0 } });
    const c = p.lines('config');
    expect(c[0].status).toBe('FAIL');
    expect(c[0].message).toMatch(/productionBranch must be a branch name or null/);
    expect(c[0].message).toMatch(/deployCommands must hold non-empty strings/);
    expect(c[0].message).toMatch(/secretScan\.maxBytes must be a whole number > 0; secretScan\.timeoutMs must be a whole number > 0/);
    expect(c[0].message).toMatch(/largeFileMb must be a number > 0/);
    expect(c[1]).toMatchObject({ status: 'WARN', message: 'unknown key(s) ignored: secretScan.enable' });
    p.reset({ config: { productionBranch: 5 } });
    expect(p.lines('config')[0].message).toMatch(/productionBranch must be a branch name or null/);
    // A retired setting (SETTINGS-CUT-A2, focus.continueWhenEmpty, a whole retired object like zones) is no unknown key
    // and no wrong type: the settings check names it in one INFO line, never an error here.
    p.reset({ config: { focus: { continueWhenEmpty: 'yes' }, zones: { detect: false }, links: { addWarn: false } } });
    expect(p.lines('config')).toEqual([expect.objectContaining({ status: 'OK' })]);
  }, 60_000);

  it('config: locks (locks.mode, locks.hard) is a known key, no unknown-key WARN (DOCTOR-LOCKS-KEY-1)', () => { bare.reset({ config: { locks: { mode: 'soft', hard: ['package.json'] } } }); expect(bare.lines('config')).toEqual([expect.objectContaining({ status: 'OK' })]); }, 60_000);
  it('config: an unset timeLog after dataFolder moved WARNs while the old time log is still there (IN-5 delta review L2)', () => {
    // Doctor passes the main tree, so the old scripts/.queue/times.jsonl on disk is seen; without it there is no row.
    const leftBehind = (c: Check) => c.status === 'WARN' && /old time log scripts\/\.queue\/times\.jsonl still exists/.test(c.message);
    const p = bare;
    p.reset({ config: { dataFolder: 'queue-data' }, loose: { 'scripts/.queue/times.jsonl': '{}\n' } });
    const hit = p.lines('config').filter(leftBehind);
    expect(hit).toHaveLength(1);
    expect(hit[0].fix).toContain('queue-data/times.jsonl');
    p.reset({ config: { dataFolder: 'queue-data' } });
    expect(p.lines('config').filter(leftBehind)).toEqual([]);
  }, 60_000);

  it("catalog: the row names the folder layout's docs folder, not docs/queue/ (IN-5 delta review L3)", () => {
    const decision = ['---', 'id: D-0001', 'title: One date library', 'status: accepted', 'paths: ["lib/**"]', 'invariant: Dates through one library.', '---', 'Why: one job.', ''].join('\n');
    const p = bare;
    p.reset({ loose: { '.ravenseat/queue.config.json': '{}\n', '.ravenseat/queue/catalog/decisions/D-0001-dates.md': decision } });
    const rows = p.run('--all').checks.filter((c) => c.name === 'catalog');
    expect(rows).toEqual([expect.objectContaining({ status: 'WARN' })]);
    expect(rows[0].message).toContain('error(s) in .ravenseat/queue/catalog/:');
    expect(rows[0].message).not.toContain('docs/queue/');
  }, 60_000);
});

// Steps 7, 8 and 9 of plans/innstillinger-vurdering-2026-11-12.md: the doctor row `settings` (every guard weaker than its
// default, from the settings registry's `weakens`), protectedPaths { add, remove } and gates.timeoutSec.
describe('ravenseat doctor: the settings row', () => {
  // The same row name also carries one INFO line of advice (lib/settingsAdvise.js doctorRow), computed from the live
  // machine (memory, cores) and the real queue limits. These tests are about the guard lines, so they leave that line
  // out and pass on any machine; the advice itself is tested on its own. SETTINGS-HIDE-1: so is the INFO line for the
  // internal settings the file sets (the fixture's own loadGuard.minFreeMemoryPct is tunable, so none), checked once below.
  const INTERNAL_LINE = /internal setting\(s\) in queue\.config\.json still apply/;
  const guards = (rows: Check[]) =>
    rows.filter((c) => !/differ from the advice for this machine and project/.test(c.message) && !INTERNAL_LINE.test(c.message));

  it('protectedPaths: [] gives a WARN naming it, and the line shows with guidance quiet too', () => {
    const p = bare;
    p.reset({ config: { protectedPaths: [] } });
    const s = guards(p.lines('settings'));
    expect(s).toHaveLength(1);
    expect(s[0].status).toBe('WARN');
    expect(s[0].message).toContain('protectedPaths leaves out every default path');
    // Quiet guidance hides advice, never this row (it is not in ADVICE_CHECKS).
    p.reset({ config: { protectedPaths: [] }, queue: { tasks: [], projects: {}, guidance: 'quiet' } });
    expect(guards(p.lines('settings'))).toEqual([expect.objectContaining({ status: 'WARN' })]);
    expect(p.text()).toMatch(/WARN {2}settings +1 guard\(s\) weaker than the default: protectedPaths/);
  }, 60_000);

  it('the secret scan off is in the settings row now (WARN), not an INFO line under secrets', () => {
    const p = bare;
    p.reset({ config: { secretScan: { enabled: false } } });
    expect(p.lines('secrets').filter((c) => c.status === 'INFO')).toEqual([]);
    expect(p.lines('settings')[0]).toMatchObject({ status: 'WARN' });
    expect(p.lines('settings')[0].message).toContain('secretScan.enabled off');
  }, 60_000);

  it('auto-accept switched on in queue.json is reported, as its warning text promises', () => {
    const p = bare;
    p.reset({ queue: { tasks: [], projects: {}, proposals: { autoAccept: { enabled: true } } } });
    expect(p.lines('settings')[0].message).toContain('proposals.autoAccept.enabled on');
  }, 60_000);

  it('nothing weakened: one OK line', () => {
    bare.reset();
    expect(guards(bare.lines('settings'))).toEqual([expect.objectContaining({ status: 'OK', message: 'no guard is weaker than its default' })]);
    // SETTINGS-TUNE-1: the key the fixture sets (loadGuard.minFreeMemoryPct) is tunable, machine tuning doctor keeps, so
    // no internal INFO line names it for prune (lib/__tests__/settingsView.test.ts checks the line for a plain internal key).
    const internal = bare.lines('settings').filter((c) => INTERNAL_LINE.test(c.message));
    expect(internal).toEqual([]);
  }, 60_000);

  it('protectedPaths { add, remove }: known to the config check, an INFO line per removed path; a bad shape FAILs', () => {
    const p = bare;
    p.reset({ config: { protectedPaths: { add: ['secrets/'], remove: ['Makefile', 'CLAUDE.md'] } } });
    expect(p.lines('config')).toEqual([expect.objectContaining({ status: 'OK' })]);
    const s = guards(p.lines('settings'));
    expect(s.map((c) => c.status)).toEqual(['WARN', 'INFO', 'INFO']);
    expect(s[1].message).toBe('protectedPaths.remove: Makefile is no longer protected');
    expect(s[2].message).toMatch(/CLAUDE\.md stays protected \(it is in the floor/);
    p.reset({ config: { protectedPaths: { remove: 'Makefile', drop: [] } } });
    const c = p.lines('config');
    expect(c[0].status).toBe('FAIL');
    expect(c[0].message).toMatch(/protectedPaths must be a list of paths or \{ "add": \[\.\.\.\], "remove": \[\.\.\.\] \}/);
  }, 60_000);

  it('gates.timeoutSec: a whole number of seconds (0 = no budget) or null; anything else FAILs', () => {
    bare.reset({ config: { gates: { quick: [], full: [], timeoutSec: 60 } } });
    expect(bare.lines('config')).toEqual([expect.objectContaining({ status: 'OK' })]);
    bare.reset({ config: { gates: { quick: [], full: [], timeoutSec: -1 } } });
    const c = bare.lines('config');
    expect(c[0]).toMatchObject({ status: 'FAIL' });
    expect(c[0].message).toMatch(/gates\.timeoutSec must be a whole number >= 0 or null/);
  }, 60_000);
});

// The size of Claude's instructions (lib/instructionSize.js, plans/claude-md-storrelse-utredning-2026-11-12.md task 4): one
// advice row `instructions` (hidden in quiet), one fact row `instructions-cut` (always shown), nothing with mode off.
describe('ravenseat doctor: the instruction size rows', () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `- rule ${i}`).join('\n') + '\n';

  it('a CLAUDE.md of 201 lines WARNs and names it; 200 lines and a small set are OK', () => {
    // TEST-CONSOL-1: the CLAUDE files are loose in the shared project (the rows read them from disk, nested ones through
    // git ls-files --others), not committed in a project each.
    const p = bare;
    p.reset({ loose: { 'CLAUDE.md': lines(201) } });
    const w = p.lines('instructions');
    expect(w).toEqual([expect.objectContaining({ status: 'WARN' })]);
    expect(w[0].message).toContain('CLAUDE.md (201 lines)');
    expect(w[0].fix).toMatch(/ravenseat instructions/);
    expect(w[0].fix).toMatch(/costs\.md#claudes-instructions/);
    p.reset({ loose: { 'CLAUDE.md': lines(200) } });
    expect(p.lines('instructions')).toEqual([expect.objectContaining({ status: 'OK' })]);
    expect(p.lines('instructions-cut')).toEqual([]);
  }, 60_000);

  it('40,001 characters in all WARN with the limit Claude Code warns at; the user file counts on its own', () => {
    const p = bare;
    p.reset({ loose: { 'CLAUDE.md': 'x'.repeat(30000) + '\n' }, userClaude: 'u'.repeat(10000) });
    const w = p.lines('instructions');
    expect(w[0].status).toBe('WARN');
    expect(w[0].message).toMatch(/^about 10,000 tokens load in every session, track and subagent \(40,001 chars in 2 files: project 30,001, your ~\/\.claude 10,000, Ravenseat 0\)/);
    expect(w[0].message).toContain('over 40,000, where Claude Code itself warns');
  }, 60_000);

  it('Ravenseat\'s share (CLAUDE.queue.md through the import) is shown', () => {
    const p = bare;
    p.reset({ loose: { 'CLAUDE.md': 'Rules\n@CLAUDE.queue.md\n', 'CLAUDE.queue.md': 'q'.repeat(99) + '\n' } });
    expect(p.lines('instructions')[0].message).toContain('Ravenseat 100');
  }, 60_000);

  it('quiet hides the advice row but never the fact row about a cut file', () => {
    const p = bare;
    const files = { 'CLAUDE.md': `${lines(201)}@docs/gone.md\n`, 'src/CLAUDE.md': 'y'.repeat(40001) };
    p.reset({ loose: files });
    const cut = p.lines('instructions-cut');
    expect(cut).toEqual([expect.objectContaining({ status: 'WARN' })]);
    expect(cut[0].message).toContain('src/CLAUDE.md (40,001 chars)');
    p.reset({ loose: files, queue: { tasks: [], projects: {}, guidance: 'quiet' } });
    // One run for the three rows: the size and the missing @ import are advice, the cut file is a fact.
    const quiet = p.withEnv({ QUEUE_DOCTOR_CHECKS: 'checkInstructions' }).run().checks.filter((c) => c.name.startsWith('instructions'));
    expect(quiet).toEqual([expect.objectContaining({ name: 'instructions-cut', status: 'WARN' })]);
  }, 60_000);

  it('a memory index too long to load WARNs here and in ravenseat instructions, also in quiet; a short one says nothing', () => {
    const p = bare;
    const dir = path.join(p.env.RAVENSEAT_CLAUDE_DIR as string, 'projects', path.resolve(p.root).replace(/[^A-Za-z0-9]/g, '-'), 'memory');
    const index = path.join(dir, 'MEMORY.md');
    try {
      p.reset({ queue: { tasks: [], projects: {}, guidance: 'quiet' } }); // empties the Claude folder too
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(index, lines(20));
      expect(p.lines('instructions-memory')).toEqual([]);
      fs.writeFileSync(index, lines(201));
      expect(p.lines('instructions-memory')).toEqual([expect.objectContaining({ status: 'WARN', message: expect.stringContaining('nothing after line 200 loads') })]);
      const shown = spawnSync(process.execPath, [QUEUE, 'instructions'], { encoding: 'utf8', env: p.env, cwd: p.root, windowsHide: true });
      expect(shown.stdout).toMatch(/WARNING: MEMORY\.md has 201 lines/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  // INSTR-LINK-2: the same finding as `ravenseat instructions` (lib/instructionAdvice.js missingImports), as one line.
  it('an @ import whose file is missing gives one line of advice, and the exit code stays the same', () => {
    const p = bare;
    // Two runs: quiet and mode off are read in the tests of those two, above and below.
    const row = () => {
      const r = p.withEnv({ QUEUE_DOCTOR_CHECKS: 'checkInstructions' }).run();
      return { code: r.code, rows: r.checks.filter((c) => c.name === 'instructions-import') };
    };
    p.reset({ loose: { 'CLAUDE.md': '@docs/here.md\n', 'docs/here.md': 'Here.\n' } });
    expect(row()).toEqual({ code: 0, rows: [] });
    p.reset({ loose: { 'CLAUDE.md': '@docs/gone.md\n@docs/gone2.md\n', '.claude/rules/db.md': '---\npaths: db/**\n---\n@nowhere.md\n' } });
    const r = row();
    expect(r.code).toBe(0);
    expect(r.rows).toEqual([expect.objectContaining({ status: 'WARN' })]);
    expect(r.rows[0].message).toMatch(/^3 @ imports load nothing.*first: CLAUDE\.md names @docs\/gone\.md/);
    expect(r.rows[0].fix).toContain('ravenseat instructions');
  }, 60_000);

  // TTM-1: a CLAUDE file stops Claude Code from reading AGENTS.md, unless it imports it.
  it('AGENTS.md that no CLAUDE file imports gives one INFO row with the fix; imported or alone, no row', () => {
    const p = bare;
    p.reset({ loose: { 'AGENTS.md': 'Agent rules\n', 'CLAUDE.md': '@CLAUDE.queue.md\n' } });
    const r = p.lines('agents-md');
    expect(r).toEqual([expect.objectContaining({ status: 'INFO' })]);
    expect(r[0].message).toMatch(/AGENTS\.md/);
    expect(r[0].fix).toContain('@AGENTS.md');
    p.reset({ loose: { 'AGENTS.md': 'a\n', 'CLAUDE.md': '@AGENTS.md\n@CLAUDE.queue.md\n' } });
    expect(p.lines('agents-md')).toEqual([]);
    p.reset({ loose: { 'AGENTS.md': 'a\n' } });
    expect(p.lines('agents-md')).toEqual([]);
  }, 60_000);

  // TEST-CONSOL-1 fix round 1: the tests above write the CLAUDE files loose in `bare`; this one commits them, so the
  // rows are proven once on tracked files too (nested CLAUDE files come from git ls-files --cached --others,
  // lib/instructionSize.js:340-343; the root file is read from disk, lib/instructionSize.js:136-139).
  it('committed CLAUDE files: the 201-line CLAUDE.md WARNs and the 40,001-char src/CLAUDE.md is a cut-file row', () => {
    const p = project({ files: { 'CLAUDE.md': lines(201), 'src/CLAUDE.md': 'y'.repeat(40001) } });
    const w = p.lines('instructions');
    expect(w).toEqual([expect.objectContaining({ status: 'WARN' })]);
    expect(w[0].message).toContain('CLAUDE.md (201 lines)');
    const cut = p.lines('instructions-cut');
    expect(cut).toEqual([expect.objectContaining({ status: 'WARN' })]);
    expect(cut[0].message).toContain('src/CLAUDE.md (40,001 chars)');
  }, 60_000);

  it('mode off gives no row at all, and a bad value is named by the config row', () => {
    const p = bare;
    p.reset({ config: { instructionSize: { mode: 'off' } }, loose: { 'CLAUDE.md': `${lines(201)}@docs/gone.md\n`,'src/CLAUDE.md': 'y'.repeat(40001) } });
    expect(p.run().checks.filter((c) => c.name.startsWith('instructions'))).toEqual([]);
    p.reset({ config: { instructionSize: { mode: 'loud', maxLines: 0 } } });
    const bad = p.lines('config');
    expect(bad[0].status).toBe('FAIL');
    expect(bad[0].message).toMatch(/instructionSize\.mode must be "warn" or "off"/);
    expect(bad[0].message).toMatch(/instructionSize\.maxLines must be a whole number > 0/);
  }, 60_000);
});

// H1 and H2 of the plan for secrets and gitignore (2026-11-15): a key in an approved command (lib/allowlistSecrets.js),
// and the project's own .gitignore holding what Ravenseat keeps local, with the user's global gitignore switched off.
// GIT_CONFIG_GLOBAL points at a file of the test's own, so the machine's real global gitignore never counts.
describe('ravenseat doctor: approved commands and the project gitignore', () => {
  const GH = ['gh', 'p_', 'x'.repeat(36)].join('');
  const allow = (rules: string[]) => JSON.stringify({ permissions: { allow: rules } }, null, 2);
  /** A global git config of the test's own, optionally with a global excludes file holding `globalIgnores`. */
  function globalConfig(globalIgnores: string[] = []) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-baseline-global-'));
    temporary.push(dir);
    const excludes = path.join(dir, 'ignore');
    fs.writeFileSync(excludes, globalIgnores.join('\n'));
    const cfg = path.join(dir, 'gitconfig');
    fs.writeFileSync(cfg, `[core]\n\texcludesFile = ${excludes.replace(/\\/g, '/')}\n`);
    return { GIT_CONFIG_GLOBAL: cfg };
  }
  // Both rows are opt-in (lib/optInChecks.js): these tests turn them on; the last test is the default, off.
  const ON = { secretScan: { allowlist: true }, gitignoreCheck: { enabled: true } };
  const SETUP_IGNORES = 'scripts/.queue/\n.claude/worktrees/\n.claude/settings.local.json\nCLAUDE.local.md\n.ravenseat/hooks/*-sync.json*\n.env\n.env.*\n!.env.example\n';

  it('allowlist: a key in a tracked settings.json FAILs by file and index, never the rule text or the value', () => {
    const p = project({
      config: ON,
      files: { '.gitignore': SETUP_IGNORES, '.claude/settings.json': allow(['Bash(npm test)', `Bash(curl -H "Authorization: token ${GH}" https://api.example.com)`]) },
      env: globalConfig(),
    });
    const r = p.run();
    expect(r.code).toBe(1);
    const a = r.checks.filter((c) => c.name === 'allowlist');
    expect(a).toHaveLength(1);
    expect(a[0].status).toBe('FAIL');
    expect(a[0].message).toContain('.claude/settings.json: permissions.allow[1]');
    expect(a[0].fix).toMatch(/change the key/i);
    expect(a[0].fix).toMatch(/remove the rule/i);
    expect(a[0].fix).toMatch(/history/i);
    const shown = JSON.stringify(r.checks) + p.text();
    expect(shown).not.toContain(GH);
    expect(shown).not.toContain('curl -H');
    // TEST-CONSOL-1 (was its own test and project): the same tracked file with no key in any approved command is one OK line.
    fs.writeFileSync(path.join(p.root, '.claude', 'settings.json'), allow(['Bash(npm test)']));
    expect(p.lines('allowlist')).toEqual([expect.objectContaining({ status: 'OK' })]);
  }, 60_000);

  it('allowlist: a key in an ignored settings.local.json (also in an agent worktree) WARNs: clear text on disk', () => {
    bare.reset({
      config: ON,
      loose: {
        '.gitignore': SETUP_IGNORES,
        '.claude/settings.local.json': allow([`Bash(gh api -H "token ${GH}")`]),
        '.claude/worktrees/agent-A/.claude/settings.local.json': allow(['Bash(ls)', `Bash(echo ${GH})`]),
      },
    });
    const r = bare.withEnv(globalConfig()).run();
    const a = r.checks.filter((c) => c.name === 'allowlist');
    expect(a.map((c) => c.status)).toEqual(['WARN']);
    expect(a[0].message).toContain('.claude/settings.local.json: permissions.allow[0]');
    expect(a[0].message).toContain('.claude/worktrees/agent-A/.claude/settings.local.json: permissions.allow[1]');
    expect(a[0].fix).toMatch(/environment variable/);
    expect(a[0].fix).toMatch(/password manager/);
    expect(JSON.stringify(r.checks)).not.toContain(GH);
  }, 60_000);

  it('gitignore: what only the global gitignore holds WARNs as machine-only; what nothing holds WARNs as not ignored', () => {
    bare.reset({ config: ON, loose: { '.gitignore': '.env\n' } });
    const g = bare.withEnv(globalConfig(['.claude/settings.local.json', '.claude/worktrees/'])).lines('gitignore');
    expect(g.map((c) => c.status)).toEqual(['WARN', 'WARN']);
    expect(g[0].message).toMatch(/only ignored on your machine \(global gitignore\)/);
    expect(g[0].message).toContain('.claude/settings.local.json');
    expect(g[0].message).toContain('.claude/worktrees/');
    expect(g[1].message).toMatch(/not ignored/);
    expect(g[1].message).toContain('scripts/.queue/');
    expect(g[1].message).not.toContain('.claude/settings.local.json');
    for (const c of g) expect(c.fix).toMatch(/setup/);
    expect(g[1].fix).toContain('scripts/.queue/');
  }, 60_000);

  it('gitignore: the configured dataFolder and a timeLog outside it are required too; all there is OK', () => {
    const config = { ...ON, dataFolder: 'queue-data', timeLog: 'logs/times.jsonl' };
    const p = bare.withEnv(globalConfig());
    bare.reset({ config, loose: { '.gitignore': SETUP_IGNORES } });
    let g = p.lines('gitignore');
    expect(g.map((c) => c.status)).toEqual(['WARN']);
    expect(g[0].message).toContain('queue-data/');
    expect(g[0].message).toContain('logs/times.jsonl');
    bare.reset({ config, loose: { '.gitignore': `${SETUP_IGNORES}queue-data/\nlogs/times.jsonl\n` } });
    g = p.lines('gitignore');
    expect(g).toEqual([expect.objectContaining({ status: 'OK' })]);
  }, 60_000);

  // TEST-CONSOL-1 fix round 1: the two tests above use a loose .gitignore in `bare`; this one commits it, so the row is
  // proven once on a tracked .gitignore: all there is OK, and the same tracked file without the two lines WARNs.
  it('gitignore with a committed .gitignore: all there is OK; the dataFolder and timeLog lines missing WARN', () => {
    const config = { ...ON, dataFolder: 'queue-data', timeLog: 'logs/times.jsonl' };
    const p = project({ config, files: { '.gitignore': `${SETUP_IGNORES}queue-data/\nlogs/times.jsonl\n` }, env: globalConfig() });
    expect(p.lines('gitignore')).toEqual([expect.objectContaining({ status: 'OK' })]);
    fs.writeFileSync(path.join(p.root, '.gitignore'), SETUP_IGNORES);
    const g = p.lines('gitignore');
    expect(g.map((c) => c.status)).toEqual(['WARN']);
    expect(g[0].message).toContain('queue-data/');
    expect(g[0].message).toContain('logs/times.jsonl');
  }, 60_000);

  it('gitignore: a tracked file in the data folder or a tracked settings.local.json FAILs with git rm --cached', () => {
    const p = project({
      config: ON,
      files: { '.gitignore': SETUP_IGNORES, 'scripts/.queue/queue.json': '{}', '.claude/settings.local.json': allow(['Bash(ls)']) },
      env: globalConfig(),
    });
    const r = p.run();
    expect(r.code).toBe(1);
    const g = r.checks.filter((c) => c.name === 'gitignore');
    expect(g[0].status).toBe('FAIL');
    expect(g[0].message).toContain('scripts/.queue/queue.json');
    expect(g[0].message).toContain('.claude/settings.local.json');
    expect(g[0].fix).toMatch(/git rm --cached/);
  }, 60_000);

  // B7-DOCTOR-PERF-WIN: without git, check-ignore failed and every required line was reported "not ignored".
  it('gitignore in a folder without git: no row at all, also with the check on', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-baseline-nogit-'));
    temporary.push(root);
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    seedQueue(data, { projects: {} });
    const configFile = path.join(data, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ loadGuard: { minFreeMemoryPct: null }, ...ON }));
    const env = {
      ...process.env,
      QUEUE_ROOT: root,
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: configFile,
      QUEUE_GIT: root,
      QUEUE_HOOKS: path.join(PLUGIN, 'hooks', 'hooks.json'),
      QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
      QUEUE_DOCTOR_CHECKS: 'gitignore',
      GIT_CEILING_DIRECTORIES: path.dirname(root), // never find a repo above the temp folder
    };
    const r = spawnSync(process.execPath, [QUEUE, 'doctor', '--json'], { encoding: 'utf8', env, cwd: root });
    expect((JSON.parse(r.stdout).checks as Check[]).filter((c) => c.name === 'gitignore')).toEqual([]);
  }, 60_000);

  it('off by default: no line without a gap (only --all shows one INFO line each, naming the setting); an important gap is said, for a key never what, for .gitignore with the first path', () => {
    bare.reset({ loose: { '.gitignore': SETUP_IGNORES, '.claude/settings.json': allow(['Bash(npm test)']) } });
    let p: { run: ReturnType<typeof project>['run']; text: () => string; env: NodeJS.ProcessEnv } = {
      ...bare.withEnv({ ...globalConfig(), QUEUE_DOCTOR_CHECKS: 'allowlist,gitignore' }),
      env: bare.env,
    };
    // Off is the normal state: plain doctor says nothing about it (the Checks tab keeps the card).
    expect(p.run().checks.filter((c) => c.name === 'allowlist' || c.name === 'gitignore')).toEqual([]);
    expect(p.text()).not.toMatch(/gitignoreCheck|secretScan\.allowlist/);
    let r = p.run('--all');
    const a = r.checks.filter((c) => c.name === 'allowlist');
    const g = r.checks.filter((c) => c.name === 'gitignore');
    expect(a.map((c) => c.status)).toEqual(['INFO']);
    expect(g.map((c) => c.status)).toEqual(['INFO']);
    expect(a[0].message).toContain('settings set secretScan.allowlist on');
    expect(g[0].message).toContain('settings set gitignoreCheck.enabled on');
    expect(a[0].message).not.toMatch(/found something/);
    p = project({
      files: { '.gitignore': '.env\n', 'scripts/.queue/queue.json': '{}', '.claude/settings.json': allow([`Bash(curl -H "token ${GH}")`]) },
      env: { ...globalConfig(), QUEUE_DOCTOR_CHECKS: 'allowlist,gitignore' },
    });
    r = p.run();
    for (const name of ['allowlist', 'gitignore']) {
      const rows = r.checks.filter((c) => c.name === name);
      expect(rows.map((c) => c.status)).toEqual(['INFO']);
      expect(rows[0].message).toMatch(/found something to look at/);
    }
    const shown = JSON.stringify(r.checks) + p.text();
    expect(shown).not.toContain(GH);
    expect(shown).not.toContain('permissions.allow[0]');
    expect(r.checks.find((c) => c.name === 'gitignore')?.message).toMatch(/First: scripts\/\.queue\/queue\.json$/);
    expect(r.checks.find((c) => c.name === 'allowlist')?.message).not.toContain('settings.json');
    // Set aside on the Checks tab (or a no in setup, the same dismiss): an important gap still shows in plain doctor
    // (owner decision 2026-11-18), as a key in a tracked file must not go quiet with the card; --all shows it too.
    seedQueue(p.env.QUEUE_FOLDER, { projects: {}, extra: { checksPanel: { dismissed: ['allowlist-scan'] } } });
    r = p.run();
    expect(r.checks.filter((c) => c.name === 'allowlist').map((c) => c.status)).toEqual(['INFO']);
    expect(r.checks.filter((c) => c.name === 'gitignore').map((c) => c.status)).toEqual(['INFO']);
    expect(p.run('--all').checks.filter((c) => c.name === 'allowlist').map((c) => c.status)).toEqual(['INFO']);
  }, 60_000);
});

describe('ravenseat doctor: the backup row while the backup is on (QUEUE-BACKUP-4)', () => {
  // In this process, no CLI: the off, the no and the unreadable rows go through the real doctor in checksFlow.test.ts.
  it('OK with the last one, WARN when the last try failed or something was left out', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-baseline-backup-'));
    temporary.push(folder);
    const put = (name: string, value: object) => fs.writeFileSync(path.join(folder, name), JSON.stringify(value));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const BACKUP = require('../../../../plugin/scripts/orchestrator/lib/backup.js');
    const { checkBackup } = await import('../../../../plugin/scripts/orchestrator/cli/doctorBaseline.mjs');
    // cli/context.mjs fixes its data folder at load, so the real status() is pointed at this test's folder instead.
    const real = BACKUP.status;
    const spy = vi.spyOn(BACKUP, 'status').mockImplementation(() => real({ folder }));
    try {
      const at = '2026-12-28T06:00:00.000Z';
      const row = (state?: object) => {
        if (state) put('backup-state.json', state);
        const rows = checkBackup() as Check[];
        expect(rows).toHaveLength(1);
        expect(rows[0].name).toBe('backup');
        return rows[0];
      };
      put('backup.json', { on: true });
      expect(row()).toMatchObject({ status: 'OK', message: 'backup on, none made yet' });
      expect(row({ lastSuccess: at })).toMatchObject({ status: 'OK', message: `backup on, last one ${at}`, fix: null });
      const leftOut = [{ file: 'plans.json', why: 'held' }];
      const left = row({ lastSuccess: at, leftOut });
      expect(left).toMatchObject({ status: 'WARN', message: `the last backup (${at}) left out plans.json` });
      expect(left.fix).toMatch(/backup status shows it$/);
      // A failure is said first, also when the last good one left something out.
      const failed = row({ lastSuccess: at, leftOut, failure: { text: 'no answer from the host' } });
      expect(failed).toMatchObject({ status: 'WARN', message: `the last try failed: no answer from the host. Last backup: ${at}` });
      expect(failed.fix).toMatch(/tried again by itself/);
      expect(row({ failure: { text: 'no answer from the host' } }).message).toMatch(/Last backup: none yet$/);
    } finally {
      spy.mockRestore();
    }
  });
});

// TEST-CONSOL-1 fix round 1: loose files only here, on purpose. The row reads the main tree from disk and never asks git
// (cli/doctorBaseline.mjs checkDockerignore, fs.readdirSync and fs.readFileSync at lines 673 and 679), so a committed
// Dockerfile or .dockerignore takes the same path.
describe('ravenseat doctor: a container build and its .dockerignore (roadmap 1c SEC-T item 3)', () => {
  it('no container file: no row; a Dockerfile without .dockerignore WARNs (never FAIL); one that keeps .claude/ out is OK', () => {
    const p = bare;
    const dockerfile = 'FROM scratch\nCOPY . .\n';
    p.reset({ loose: { '.gitignore': '.claude/\n' } });
    expect(p.lines('dockerignore')).toEqual([]);
    p.reset({ loose: { '.gitignore': '.claude/\n', Dockerfile: dockerfile } });
    let rows = p.lines('dockerignore');
    expect(rows.map((c) => c.status)).toEqual(['WARN']);
    expect(rows[0].message).toContain('Dockerfile');
    expect(rows[0].message).toContain('no .dockerignore');
    expect(rows[0].fix).toContain('.claude/');
    p.reset({ loose: { '.gitignore': '.claude/\n', Dockerfile: dockerfile, '.dockerignore': 'node_modules\n' } });
    rows = p.lines('dockerignore');
    expect(rows.map((c) => c.status)).toEqual(['WARN']);
    expect(rows[0].message).toContain('.claude/');
    p.reset({ loose: { '.gitignore': '.claude/\n', Dockerfile: dockerfile, '.dockerignore': 'node_modules\n.claude/\n' } });
    rows = p.lines('dockerignore');
    expect(rows.map((c) => c.status)).toEqual(['OK']);
    expect(p.run().code).toBe(0);
  }, 60_000);
});
