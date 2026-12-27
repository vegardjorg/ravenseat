// =============================================================
// queueDoctor.test.ts: `ravenseat doctor`, the read-only health check (scripts/orchestrator/cli/doctor.mjs).
//
// Why: a half-deleted worktree folder, a hooks file that points at a missing script or a config value of the wrong
// type stop the queue quietly. The doctor must name each of them with a fix hint, exit 1 on a FAIL, and never change
// anything. Tested against temporary git repos (QUEUE_ROOT, QUEUE_FOLDER, QUEUE_CONFIG, QUEUE_GIT, QUEUE_HOOKS),
// never the real project.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const QUEUE = path.join(PLUGIN, 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

type Check = { status: 'OK' | 'INFO' | 'WARN' | 'FAIL'; name: string; message: string; fix: string | null };

/** A temporary project: a git repo with one commit, a data folder with queue.json, a config and a hooks file. */
function project({ config = {}, hooks = null, checks, extraEnv = {} }: { config?: object | string; hooks?: object | null; checks?: string; extraEnv?: NodeJS.ProcessEnv } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-doctor-'));
  temporary.push(root);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe' });
  copyRepo(root, { branch: 'main', files: { 'README.md': 'x\n' }, message: 'start' });
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(
    path.join(data, 'queue.json'),
    JSON.stringify({
      tasks: [
        { id: 'A-1', status: 'done', class: 'K' },
        { id: 'A-2', status: 'waiting', class: 'K' },
      ],
      projects: {},
    }),
  );
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, typeof config === 'string' ? config : JSON.stringify(config));
  // The plugin's own hooks file (the scripts exist in this repo), unless the test gives its own.
  const hooksFile = path.join(root, 'hooks.json');
  fs.writeFileSync(
    hooksFile,
    hooks ? JSON.stringify(hooks) : fs.readFileSync(path.join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'),
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: root,
    QUEUE_HOOKS: hooksFile,
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    // The format canary reads the newest transcript: keep it inside the test (empty unless a test writes one).
    QUEUE_TRANSCRIPTS: path.join(data, 'transcripts'),
    // The plugin install section reads the Claude folder: an empty one inside the test, never the real ~/.claude.
    RAVENSEAT_CLAUDE_DIR: path.join(data, 'claude'),
    ...(checks ? { QUEUE_DOCTOR_CHECKS: checks } : {}),
    ...extraEnv,
  };
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, 'doctor', ...args], { encoding: 'utf8', env, cwd: root });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  const json = () => JSON.parse(run('--json').out) as { ok: boolean; checks: Check[] };
  return { root, data, g, run, json };
}

/** A snapshot of every file under a folder (path -> content), to show the doctor wrote nothing. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'latin1');
    }
  };
  walk(dir);
  return out;
}

describe('ravenseat doctor', () => {
  it('a live holder of an old lock is not called stale, and the fix names ravenseat unlock', () => {
    const p = project({ config: { baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }, checks: 'lock' });
    const lock = path.join(p.data, '.lockState');
    fs.mkdirSync(lock);
    const owner = { generation: 1, pid: process.pid, nonce: 'n', hostname: os.hostname(), started: new Date().toISOString() };
    fs.writeFileSync(path.join(lock, 'owner-1.json'), JSON.stringify(owner));
    const old = new Date(Date.now() - 5 * 60_000);
    fs.utimesSync(lock, old, old);
    const r = p.run();
    expect(r.out).not.toMatch(/stale lock/);
    expect(r.out).toMatch(/^WARN {2}lock {7}lock .*\.lockState held for \d+ s by a live process/m);
    expect(r.out).toMatch(/unlock --force --by owner/);
  });

  it('disk: an INFO row with free disk on the worktree drive and the count of Ravenseat temp folders (FR-22)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-doctor-tmp-'));
    temporary.push(tmp);
    for (const n of ['ravenseat-gate-run-1-a', 'ravenseat-gate-run-2-b', 'other-x']) fs.mkdirSync(path.join(tmp, n));
    // Every case variant of the temp variables goes, so the doctor's temp folder is this one on every platform.
    const unset = Object.fromEntries(
      Object.keys(process.env)
        .filter((k) => ['TEMP', 'TMP', 'TMPDIR'].includes(k.toUpperCase()))
        .map((k) => [k, undefined]),
    );
    const p = project({
      config: { baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } },
      checks: 'disk',
      extraEnv: { ...unset, TEMP: tmp, TMP: tmp, TMPDIR: tmp, QUEUE_LOAD: 'free=100,disk=42.5' },
    });
    const r = p.run();
    expect(r.out).toMatch(/^INFO {2}disk {7}42\.5 GB free on the worktree drive .*\(floor 5 GB, loadGuard\.minFreeDiskGb\)\. Ravenseat temp folders: 2\./m);
    // Under the floor it is a WARN with the tidy command.
    const low = project({ config: { baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }, checks: 'disk', extraEnv: { QUEUE_LOAD: 'free=100,disk=1' } });
    const out = low.run().out;
    expect(out).toMatch(/^WARN {2}disk {7}1 GB free/m);
    expect(out).toMatch(/ravenseat tidy --execute/);
  });

  it('a healthy project: no FAIL, exit 0, every line OK or WARN, and nothing is written', () => {
    const p = project({ config: { baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } } });
    const before = snapshot(p.root);
    const r = p.run();
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/^FAIL/m);
    expect(r.out).toMatch(/^OK {4}node {7}Node \d+/m);
    expect(r.out).toMatch(/^OK {4}hooks {6}15 queue hooks listed in .*, all scripts exist$/m);
    expect(r.out).toMatch(/^OK {4}config {5}queue\.config\.json parses, keys and types valid$/m);
    expect(r.out).toMatch(/^OK {4}queue {6}queue\.json parses \(2 task\(s\)\)$/m);
    expect(r.out).toMatch(/^OK {4}lock {7}no lock held$/m);
    expect(r.out).toMatch(/^OK {4}worktrees {2}0 agent worktree folder/m);
    expect(r.out).toMatch(/^OK {4}branches {3}no branches of finished tasks left$/m);
    expect(r.out).toMatch(/0 FAIL\. Nothing was changed\.$/m);
    expect(p.json().ok).toBe(true);
    expect(snapshot(p.root)).toEqual(before);
  }, 60_000);

  it('names each problem with a fix hint and exits 1 on a FAIL', () => {
    const p = project({
      config: { baseBranch: 7, mode: 'tiny', gatez: [], loadGuard: { minFreePct: 3, adaptive: 'yes' } },
      hooks: {
        hooks: {
          SubagentStart: [{ matcher: '*', hooks: [{ type: 'command', command: 'node', args: ['/nowhere/scripts/orchestrator/hook-time.mjs'] }] }],
        },
      },
    });
    // A half-deleted worktree (a folder without .git), and a git worktree whose folder is gone.
    fs.mkdirSync(path.join(p.root, '.claude', 'worktrees', 'half', 'src'), { recursive: true });
    const gone = path.join(p.root, '.claude', 'worktrees', 'gone');
    p.g('worktree', 'add', '-q', '-b', 'side', gone);
    fs.rmSync(gone, { recursive: true, force: true });
    // The branch of the done task A-1 is still there; the waiting A-2's branch does not count.
    p.g('branch', 'queue/A-1');
    p.g('branch', 'queue/A-2');
    // A lock left by a process that died 5 minutes ago.
    const lock = path.join(p.data, '.lockState');
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 5 * 60_000);
    fs.utimesSync(lock, old, old);
    const before = snapshot(p.root);

    const r = p.run();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^FAIL {2}hooks {6}missing in .*hook-push-guard\.mjs \(PreToolUse\)/m);
    expect(r.out).toMatch(/^FAIL {2}hooks {6}hook script\(s\) not found: \/nowhere\/scripts\/orchestrator\/hook-time\.mjs \(SubagentStart\)$/m);
    expect(r.out).toMatch(/wrong type in queue\.config\.json: baseBranch is number, expected string; loadGuard\.adaptive is string, expected boolean; mode is "tiny"/);
    expect(r.out).toMatch(/^WARN {2}config {5}unknown key\(s\) ignored: gatez, loadGuard\.minFreePct$/m);
    expect(r.out).toMatch(/^WARN {2}lock {7}stale lock .*\.lockState \(\d+ s old\)$/m);
    expect(r.out).toMatch(/^FAIL {2}worktrees {2}folder\(s\) without \.git under .*: half \(a half-deleted worktree blocks agent starts\)$/m);
    expect(r.out).toMatch(/^WARN {2}worktrees {2}git worktree\(s\) whose folder is gone: .*gone \(side\)$/m);
    expect(r.out).toMatch(/^ {17}fix: git worktree prune/m);
    expect(r.out).toMatch(/^WARN {2}branches {3}1 branch\(es\) of done or cancelled tasks still exist: queue\/A-1$/m);
    expect(r.out).toMatch(/^ {17}fix: git branch -d queue\/A-1 /m);
    const j = p.json();
    expect(j.ok).toBe(false);
    for (const c of j.checks) if (c.status !== 'OK') expect(c.fix, JSON.stringify(c)).toEqual(expect.any(String));
    // Read-only: the lock, the broken folder, the branches and the worktree record are all still there.
    expect(snapshot(p.root)).toEqual(before);
    expect(fs.existsSync(lock)).toBe(true);
  }, 60_000);

  it('a queue.json or config that does not parse is a FAIL; a missing queue is a WARN', () => {
    const p = project({ config: '{ "baseBranch": "main", }' });
    fs.writeFileSync(path.join(p.data, 'plans.json'), '{');
    let r = p.run();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^FAIL {2}config {5}.*queue\.config\.json does not parse/m);
    expect(r.out).toMatch(/^FAIL {2}queue {6}plans\.json does not parse/m);
    fs.writeFileSync(path.join(p.data, 'queue.json'), '{"tasks": [');
    expect(p.run().out).toMatch(/^FAIL {2}queue {6}queue\.json does not parse/m);
    fs.rmSync(path.join(p.data, 'queue.json'));
    fs.rmSync(path.join(p.data, 'plans.json'));
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), '{}');
    r = p.run();
    expect(r.out).toMatch(/^WARN {2}queue {6}no queue at .*\n {17}fix: run ravenseat init in a terminal, or type \/ravenseat:setup in Claude Code$/m);
    expect(r.code).toBe(0);
  }, 60_000);

  it('budget: WARN without a daily budget (exit stays 0), OK once one is set, quiet guidance hides it', () => {
    const p = project({ config: { baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }, checks: 'budget' });
    expect(p.run().code).toBe(0);
    const row = p.json().checks.find((c) => c.name === 'budget');
    expect(row?.status).toBe('WARN');
    expect(row?.message).toMatch(/no daily spending limit/);
    expect(row?.fix).toMatch(/ravenseat limit dailyBudget <usd>/);
    const file = path.join(p.data, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    // "off" is stored as null: still no limit.
    fs.writeFileSync(file, JSON.stringify({ ...q, limits: { dailyBudget: null } }));
    expect(p.json().checks.find((c) => c.name === 'budget')?.status).toBe('WARN');
    fs.writeFileSync(file, JSON.stringify({ ...q, limits: { dailyBudget: 25 } }));
    const set = p.json().checks.find((c) => c.name === 'budget');
    expect(set?.status).toBe('OK');
    expect(set?.message).toMatch(/25\.00 USD/);
    fs.writeFileSync(file, JSON.stringify({ ...q, guidance: 'quiet' }));
    expect(p.json().checks.some((c) => c.name === 'budget')).toBe(false);
  }, 60_000);

  it('push config: valid keys pass, bad values FAIL, an unknown push key WARNs', () => {
    let p = project({
      config: { push: { mode: 'threshold', minTasks: 10 }, loadGuard: { minFreeMemoryPct: null } },
      checks: 'config',
    });
    expect(p.run().out).toMatch(/^OK {4}config {5}queue\.config\.json parses, keys and types valid$/m);
    p = project({ config: { push: { mode: 'auto', minTasks: -2, minTask: 3 }, loadGuard: { minFreeMemoryPct: null } }, checks: 'config' });
    const r = p.run();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /wrong type in queue\.config\.json: push\.mode is "auto", expected owner, threshold or per-merge; push\.minTasks must be a whole number >= 0/,
    );
    expect(r.out).toMatch(/^WARN {2}config {5}unknown key\(s\) ignored: push\.minTask$/m);
  }, 60_000);

  it('cicd-RV8: an object that only held retired keys is closed: its retired keys are no warning, a stray key is', () => {
    const p = project({
      config: { zones: { detect: false, requireYes: true }, focus: { restDefault: 'fill', contiueWhenEmpty: true }, add: 5, loadGuard: { minFreeMemoryPct: null } },
      checks: 'config',
    });
    expect(p.run().out).toMatch(/^WARN {2}config {5}unknown key\(s\) ignored: zones\.requireYes, focus\.contiueWhenEmpty, add$/m);
  }, 60_000);

  it('wait.cacheTtlSec and wait.stallSec are read (lib/waitMode.js), so they are no unknown keys; another wait key is', () => {
    const p = project({
      config: { wait: { cacheTtlSec: 3600, stallSec: 900, cacheTtl: 5 }, loadGuard: { minFreeMemoryPct: null } },
      checks: 'config',
    });
    expect(p.run().out).toMatch(/^WARN {2}config {5}unknown key\(s\) ignored: wait\.cacheTtl$/m);
  }, 60_000);

  it('gates.flakyRerun: a known key; a value that is not true or false is a wrong type', () => {
    let p = project({ config: { gates: { quick: ['node -e "1"'], flakyRerun: false }, loadGuard: { minFreeMemoryPct: null } }, checks: 'config' });
    expect(p.run().out).toMatch(/^OK {4}config {5}queue\.config\.json parses, keys and types valid$/m);
    p = project({ config: { gates: { flakyRerun: 'yes' }, loadGuard: { minFreeMemoryPct: null } }, checks: 'config' });
    expect(p.run().out).toMatch(/wrong type in queue\.config\.json: gates\.flakyRerun is string, expected boolean/);
  }, 60_000);

  it('issues.labelMap: a valid map is OK; a wrong shape or an unknown target is a WARN with the fix, never a FAIL', () => {
    const base = { loadGuard: { minFreeMemoryPct: null } };
    let p = project({ config: { ...base, issues: { labelMap: { bug: 'K', 'ready-for-agent': 'task', idea: 'plan' } } }, checks: 'config,issues' });
    let checks = p.json().checks;
    expect(checks.filter((c) => c.name === 'issues')).toEqual([]);
    expect(checks.find((c) => c.name === 'config')?.status).toBe('OK');
    for (const labelMap of ['bug=K', ['bug', 'K'], { bug: 'big', docs: 3 }]) {
      p = project({ config: { ...base, issues: { labelMap } }, checks: 'config,issues' });
      const r = p.run('--json');
      checks = JSON.parse(r.out).checks;
      const row = checks.find((c) => c.name === 'issues');
      expect(row?.status, JSON.stringify(labelMap)).toBe('WARN');
      expect(row?.message).toMatch(/issues\.labelMap/);
      expect(row?.fix).toMatch(/task, plan, K, U, D or D\+/);
      expect(checks.some((c) => c.status === 'FAIL' && /labelMap/.test(c.message)), JSON.stringify(labelMap)).toBe(false);
    }
    // An unknown target names the label and what it was.
    expect(checks.find((c) => c.name === 'issues')?.message).toMatch(/issues\.labelMap\.bug is "big".*issues\.labelMap\.docs is 3/);
  }, 120_000);

  it('taxonomy: nothing while the project files are fine, one WARN naming a broken one', () => {
    const p = project({ config: { loadGuard: { minFreeMemoryPct: null } }, checks: 'taxonomy' });
    expect(p.run().out).not.toMatch(/taxonomy/);
    fs.mkdirSync(path.join(p.root, 'docs', 'queue'), { recursive: true });
    fs.writeFileSync(path.join(p.root, 'docs', 'queue', 'failure-rules.json'), '{ not json');
    const r = p.run();
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^WARN {2}taxonomy {3}docs.queue.failure-rules\.json: not valid JSON/m);
    expect(r.out).toMatch(/the core rules apply/);
  }, 60_000);

  it('ci-cost: INFO without cancel-in-progress or a path filter, nothing for workflows not on push', () => {
    const p = project({ config: { loadGuard: { minFreeMemoryPct: null } }, checks: 'ci-cost' });
    // No workflows folder: no ci-cost line at all.
    expect(JSON.parse(p.run('--json', '--all').out).checks.some((c: any) => c.name === 'ci-cost')).toBe(false);
    const dir = path.join(p.root, '.github', 'workflows');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ci.yml'), ['name: ci', 'on:', '  push:', '    branches: [main]', 'jobs:', '  t:', '    runs-on: x', ''].join('\n'));
    fs.writeFileSync(
      path.join(dir, 'good.yaml'),
      ['on:', '  push:', "    paths-ignore: ['docs/**']", 'concurrency:', '  group: g-${{ github.ref }}', '  cancel-in-progress: true', 'jobs: {}', ''].join('\n'),
    );
    fs.writeFileSync(path.join(dir, 'pr.yml'), 'on: pull_request\njobs: {}\n');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'on: push\n');
    // Off unless asked for.
    expect(p.run().out).not.toContain('ci-cost');
    const r = p.run('--all');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^INFO {2}ci-cost {4}ci\.yml runs on push without concurrency cancel-in-progress/m);
    expect(r.out).toMatch(/^INFO {2}ci-cost {4}ci\.yml runs on push without a paths\/paths-ignore filter/m);
    expect(r.out).toMatch(/fix: add `concurrency: /);
    expect(r.out).not.toMatch(/good\.yaml|pr\.yml|notes\.txt/);
    expect(JSON.parse(p.run('--json', '--all').out).checks.filter((c: any) => c.name === 'ci-cost').map((c: any) => c.status)).toEqual(['INFO', 'INFO']);
    // All fixed: one OK line.
    fs.rmSync(path.join(dir, 'ci.yml'));
    expect(p.run('--all').out).toMatch(/^OK {4}ci-cost {4}1 workflow\(s\) on push, all with cancel-in-progress and a path filter$/m);
  }, 60_000);

  it('canary: no row without a transcript, OK, INFO for a newer version (only --all), WARN for new rows, never FAIL or content (0w W4)', () => {
    const p = project({ checks: 'canary' });
    const SECRET = 'PRIVATE-CONTENT-do-not-leak';
    const canary = () => p.json().checks.filter((c) => c.name === 'canary');
    expect(canary()).toEqual([]);
    const dir = path.join(p.data, 'transcripts');
    fs.mkdirSync(dir);
    const write = (rows: object[]) => fs.writeFileSync(path.join(dir, 's1.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
    const turn = (version: string) => ({ type: 'assistant', version, message: { id: 'm1', model: 'x', content: [], usage: { input_tokens: 1 } } });
    write([turn('2.1.317')]);
    expect(canary().map((c) => c.status)).toEqual(['OK']);
    write([turn('2.1.400')]);
    // A newer version alone reads as expected: no gap, so only --all shows the INFO row (0x L7).
    expect(canary()).toEqual([]);
    const all = (JSON.parse(p.run('--json', '--all').out) as { checks: Check[] }).checks.filter((c) => c.name === 'canary');
    expect(all[0]).toMatchObject({ status: 'INFO' });
    write([turn('2.1.400'), { type: 'brand-new-row', version: '2.1.400', text: SECRET }]);
    const before = snapshot(p.root);
    const r = p.run();
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^WARN {2}canary {5}the newest transcript \(Claude Code 2\.1\.400, newer than/m);
    expect(r.out).toContain('brand-new-row (1)');
    expect(r.out).not.toContain(SECRET);
    expect(snapshot(p.root)).toEqual(before);
    // client.canary is retired (SETTINGS-CUT-B): a leftover false still gives the row.
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), JSON.stringify({ client: { canary: false } }));
    expect(canary()).not.toEqual([]);
  }, 60_000);

  it('mcp-instructions: a Codex host is not measured, also with a Claude transcript that has the block', () => {
    const p = project({ config: { loadGuard: { minFreeMemoryPct: null } }, checks: 'mcp-instructions', extraEnv: { RAVENSEAT_HOST: 'codex' } });
    fs.writeFileSync(path.join(p.root, '.mcp.json'), JSON.stringify({ mcpServers: { 'github-proj': { command: 'x' } } }));
    const dir = path.join(p.data, 'transcripts');
    fs.mkdirSync(dir, { recursive: true });
    const attachment = { type: 'mcp_instructions_delta', addedNames: ['alpha'], addedBlocks: ['a'.repeat(400)], removedNames: [] };
    fs.writeFileSync(path.join(dir, 's1.jsonl'), `${JSON.stringify({ type: 'attachment', attachment })}\n`);
    const row = p.json().checks.filter((c) => c.name === 'mcp-instructions');
    expect(row).toEqual([expect.objectContaining({ status: 'INFO', message: expect.stringContaining('github-proj') })]);
    expect(row[0].message).not.toMatch(/alpha|tokens/);
  }, 60_000);

  // TOK-2: every agent turn carries the instructions of each MCP server; the row names them so the owner can turn off
  // the ones the tracks never use. Display only: INFO or OK, never WARN or FAIL, never the instruction text.
  it('mcp-instructions: OK with no server, INFO naming two configured servers, the size from a fixture transcript', () => {
    const p = project({ config: { loadGuard: { minFreeMemoryPct: null } }, checks: 'mcp-instructions' });
    const rows = (...args: string[]) => (JSON.parse(p.run('--json', ...args).out) as { checks: Check[] }).checks.filter((c) => c.name === 'mcp-instructions');
    // None configured and no transcript: one quiet OK row.
    expect(rows()).toEqual([expect.objectContaining({ status: 'OK' })]);
    // Two servers: one in the project's .mcp.json, one in the user's Claude config (read only).
    fs.writeFileSync(path.join(p.root, '.mcp.json'), JSON.stringify({ mcpServers: { 'github-proj': { command: 'x' } } }));
    const claude = path.join(p.data, 'claude');
    fs.mkdirSync(claude, { recursive: true });
    fs.writeFileSync(path.join(claude, '.claude.json'), JSON.stringify({ mcpServers: { 'notes-user': { command: 'y' } } }));
    const before = snapshot(p.root);
    let r = rows();
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe('INFO');
    expect(r[0].message).toContain('github-proj');
    expect(r[0].message).toContain('notes-user');
    expect(r[0].message).toMatch(/every agent turn/);
    expect(r[0].fix).toEqual(expect.any(String));
    expect(snapshot(p.root)).toEqual(before);
    // A fixture transcript with the MCP instruction block: its measured size, never its text.
    const SECRET = 'PRIVATE-INSTRUCTIONS-do-not-leak';
    const dir = path.join(p.data, 'transcripts');
    fs.mkdirSync(dir, { recursive: true });
    const blocks = [`## alpha\n${SECRET}${'a'.repeat(3000 - 9 - SECRET.length)}`, `## beta\n${'b'.repeat(1000 - 8)}`];
    const row = {
      type: 'attachment',
      attachment: { type: 'mcp_instructions_delta', addedNames: ['alpha', 'beta'], addedBlocks: blocks, removedNames: [] },
    };
    fs.writeFileSync(path.join(dir, 's1.jsonl'), `${JSON.stringify({ type: 'user', message: { content: 'hi' } })}\n${JSON.stringify(row)}\n`);
    r = rows();
    expect(r[0].status).toBe('INFO');
    expect(r[0].message).toMatch(/alpha, beta/);
    expect(r[0].message).toMatch(/4,000 chars/);
    expect(r[0].message).toMatch(/about 1,000 tokens/);
    const text = p.run('--all').out;
    expect(text).toMatch(/^INFO {2}mcp-instructions/m);
    expect(text).not.toContain(SECRET);
    // Only servers from a transcript (claude.ai connectors, plugins): still INFO, with the size.
    fs.rmSync(path.join(p.root, '.mcp.json'));
    fs.rmSync(path.join(claude, '.claude.json'));
    r = rows();
    expect(r[0].status).toBe('INFO');
    expect(r[0].message).toMatch(/about 1,000 tokens/);
    // instructionSize.mode off turns the row off, as the instructions row.
    fs.writeFileSync(path.join(p.root, 'queue.config.json'), JSON.stringify({ instructionSize: { mode: 'off' }, loadGuard: { minFreeMemoryPct: null } }));
    expect(rows()).toEqual([]);
  }, 60_000);

  it('pnpm rows (TTM-6): no row without pnpm-lock.yaml, the worktree tip with it, WARN for a store on another drive', () => {
    const unset = Object.fromEntries(
      Object.keys(process.env)
        .filter((k) => k.toLowerCase() === 'npm_config_store_dir')
        .map((k) => [k, undefined]),
    );
    const p = project({ config: { baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }, checks: 'pnpm', extraEnv: unset });
    const rows = () =>
      (JSON.parse(p.run('--json', '--all').out) as { checks: Check[] }).checks.filter((c) => c.name.startsWith('pnpm'));
    expect(rows()).toEqual([]);
    fs.writeFileSync(path.join(p.root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    // The store on the project's own drive: the tip only.
    fs.writeFileSync(path.join(p.root, '.npmrc'), `store-dir=${path.join(p.root, '.pnpm-store').split('\\').join('/')}\n`);
    let r = rows();
    expect(r.map((c) => c.status)).toEqual(['INFO']);
    expect(r[0].message).toMatch(/virtualStoreType: global/);
    if (process.platform === 'win32') {
      // Another drive letter than the project's: a WARN that names the store.
      const own = path.parse(p.root).root.slice(0, 1).toUpperCase();
      const other = own === 'Q' ? 'R' : 'Q';
      fs.writeFileSync(path.join(p.root, '.npmrc'), `store-dir=${other}:/pnpm-store\n`);
      r = rows();
      expect(r.map((c) => c.status)).toEqual(['INFO', 'WARN']);
      expect(r[1].message).toContain(`${other}:/pnpm-store`);
    }
  }, 60_000);
});
