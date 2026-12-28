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

// Here and not in ownershipHints.test.ts, which starts no process: the readers of testImporterHints run git grep.
it('ownership hints (lib/ownershipHints.js testImporterHints): a line per task with an importer; a broken or quiet task costs no other line', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const OH = require('../../../../plugin/scripts/orchestrator/lib/ownershipHints.js') as { testImporterHints: (tasks: unknown[], o: object) => string[] };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-hints-'));
  temporary.push(root);
  copyRepo(root, { files: { 'lib/plan.js': '', 'lib/lone.js': '', 'tests/a.test.ts': "import '../lib/plan.js';\n" }, message: 'start' });
  const task = (id: string, file: string) => ({ id, owned_files: [file] });
  const lines = OH.testImporterHints([null, 'text', task('L1', 'lib/lone.js'), task('P1', 'lib/plan.js'), task('P2', 'lib/plan.js')], { root, ravenseat: 'rs' });
  expect(lines.map((l) => l.split(' ').slice(-4).join(' '))).toEqual(['edit P1 --add-files tests/a.test.ts', 'edit P2 --add-files tests/a.test.ts']);
});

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

  it('a healthy project: no FAIL, exit 0, the core rows OK, and nothing is written', () => {
    const p = project({ config: { baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } } });
    const before = snapshot(p.root);
    const r = p.run('--json');
    expect(r.code).toBe(0);
    const { ok, checks } = JSON.parse(r.out) as { ok: boolean; checks: Check[] };
    expect(ok).toBe(true);
    for (const name of ['node', 'hooks', 'config', 'queue', 'lock', 'worktrees', 'branches'])
      expect([...new Set(checks.filter((c) => c.name === name && c.status !== 'INFO').map((c) => c.status))], name).toEqual(['OK']);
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
    // The printed form, once: a row and its fix line.
    expect(r.out).toMatch(/^WARN {2}branches {3}.*: queue\/A-1\n {17}fix: git branch -d queue\/A-1 /m);
    const j = p.json();
    const row = (status: string, name: string, says: RegExp) => expect(j.checks.filter((c) => c.status === status && c.name === name && says.test(c.message)), `${status} ${name}`).toHaveLength(1);
    row('FAIL', 'hooks', /missing in .*hook-push-guard\.mjs/);
    row('FAIL', 'hooks', /not found: \/nowhere\/.*hook-time\.mjs/);
    row('FAIL', 'config', /baseBranch is number.*loadGuard\.adaptive is string.*mode is "tiny"/);
    row('WARN', 'config', /gatez, loadGuard\.minFreePct$/);
    row('WARN', 'lock', /stale lock/);
    row('FAIL', 'worktrees', /: half /);
    row('WARN', 'worktrees', /gone \(side\)$/);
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
    const file = path.join(p.data, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    const statuses = (more: object) => {
      fs.writeFileSync(file, JSON.stringify({ ...q, ...more }));
      const r = p.run('--json');
      expect(r.code).toBe(0);
      return (JSON.parse(r.out).checks as Check[]).filter((c) => c.name === 'budget').map((c) => c.status);
    };
    // "off" is stored as null: still no limit.
    expect(statuses({ limits: { dailyBudget: null } })).toEqual(['WARN']);
    expect(statuses({ limits: { dailyBudget: 25 } })).toEqual(['OK']);
    expect(statuses({ guidance: 'quiet' })).toEqual([]);
  }, 60_000);

  it('config keys: valid ones pass, a wrong value is a FAIL, an unknown key a WARN, a wrong label map only a WARN', () => {
    const rows = (config: object) => project({ config: { loadGuard: { minFreeMemoryPct: null }, ...config }, checks: 'config,issues' }).json().checks.filter((c) => ['config', 'issues'].includes(c.name));
    const good = rows({
      push: { mode: 'threshold', minTasks: 10 },
      zones: { detect: false }, // only a retired key
      wait: { cacheTtlSec: 3600, stallSec: 900 }, // read by lib/waitMode.js
      gates: { quick: ['node -e "1"'], flakyRerun: false },
      issues: { labelMap: { bug: 'K', idea: 'plan' } },
    });
    expect(good.map((c) => [c.name, c.status])).toEqual([['config', 'OK']]);
    const [wrong, unknown, issues, ...rest] = rows({
      push: { mode: 'auto', minTasks: -2, minTask: 3 },
      zones: { detect: false, requireYes: true },
      add: 5,
      wait: { cacheTtlSec: 3600, cacheTtl: 5 },
      gates: { flakyRerun: 'yes' },
      issues: { labelMap: { bug: 'big' } },
    });
    expect(rest).toEqual([]);
    expect([wrong, unknown, issues].map((c) => [c.name, c.status])).toEqual([['config', 'FAIL'], ['config', 'WARN'], ['issues', 'WARN']]);
    for (const key of ['push.mode is "auto"', 'push.minTasks', 'gates.flakyRerun is string']) expect(wrong.message).toContain(key);
    expect(wrong.message).not.toContain('labelMap');
    expect(unknown.message).toMatch(/: push\.minTask, zones\.requireYes, add, wait\.cacheTtl$/);
    expect(issues.message).toContain('issues.labelMap.bug is "big"');
  }, 60_000);

  it('taxonomy: nothing while the project files are fine, one WARN naming a broken one', () => {
    const p = project({ config: { loadGuard: { minFreeMemoryPct: null } }, checks: 'taxonomy' });
    const rows = () => p.json().checks.filter((c) => c.name === 'taxonomy');
    expect(rows()).toEqual([]);
    fs.mkdirSync(path.join(p.root, 'docs', 'queue'), { recursive: true });
    fs.writeFileSync(path.join(p.root, 'docs', 'queue', 'failure-rules.json'), '{ not json');
    expect(rows()).toEqual([expect.objectContaining({ status: 'WARN', message: expect.stringContaining('failure-rules.json') })]);
  }, 60_000);

  it('ci-cost: INFO without cancel-in-progress or a path filter, nothing for workflows not on push', () => {
    const p = project({ config: { loadGuard: { minFreeMemoryPct: null } }, checks: 'ci-cost' });
    const rows = (...args: string[]) => (JSON.parse(p.run('--json', ...args).out).checks as Check[]).filter((c) => c.name === 'ci-cost');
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
    expect(rows()).toEqual([]);
    expect(rows('--all')).toEqual(
      ['cancel-in-progress', 'paths-ignore'].map((lacks) => expect.objectContaining({ status: 'INFO', message: expect.stringMatching(new RegExp(`^ci\\.yml .*${lacks}`)) })),
    );
    // All fixed: one OK line, for the one workflow on push.
    fs.rmSync(path.join(dir, 'ci.yml'));
    expect(rows('--all')).toEqual([expect.objectContaining({ status: 'OK', message: expect.stringMatching(/^1 workflow/) })]);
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
    expect(r.out).toMatch(/^WARN {2}canary .*brand-new-row \(1\)/m);
    expect(r.out).not.toContain(SECRET);
    expect(snapshot(p.root)).toEqual(before);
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
    expect(r).toEqual([expect.objectContaining({ status: 'INFO', message: expect.stringMatching(/github-proj.*notes-user/), fix: expect.any(String) })]);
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
    // Only servers from the transcript (claude.ai connectors, plugins) count too.
    fs.rmSync(path.join(p.root, '.mcp.json'));
    fs.rmSync(path.join(claude, '.claude.json'));
    r = rows();
    expect(r[0].status).toBe('INFO');
    expect(r[0].message).toMatch(/alpha, beta/);
    expect(r[0].message).toMatch(/4,000 chars.*about 1,000 tokens/);
    expect(p.run('--all').out).not.toContain(SECRET);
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
