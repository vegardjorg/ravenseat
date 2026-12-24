// =============================================================
// doctorRepo.test.ts: the repo-state checks of `ravenseat doctor` (scripts/orchestrator/cli/doctorRepo.mjs).
//
// Why (review 2026-11-02, section 4): three ways a user breaks the queue without any message.
//   - A merge left half-done in the main checkout (MERGE_HEAD): the next `ravenseat merge` fails in a confusing way.
//   - `disableAllHooks: true` in a Claude settings file: every guard (push, read, context, end gate) is off, silently.
//   - `git reset --hard` on the base branch after merges: the tasks stay `done` while their work is gone from base.
// Each must give a WARN with a fix hint, never a FAIL, and the doctor must write nothing. Tested against temporary git
// repos and a temporary home folder (HOME/USERPROFILE), never the real project or the real ~/.claude.
// =============================================================
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const QUEUE = path.join(PLUGIN, 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

type Check = { status: 'OK' | 'INFO' | 'WARN' | 'FAIL'; name: string; message: string; fix: string | null };

function project(tasks: object[], extraEnv: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-doctor-repo-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-doctor-home-'));
  temporary.push(root, home);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: root,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  g('add', 'README.md');
  g('commit', '-q', '-m', 'start');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  const write = (t: object[]) =>
    seedQueue(data, { projects: {}, tasks: t.map((x) => ({ title: 'T', domain: 'd', class: 'K', mission: 'm', ...x })) });
  write(tasks);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }));
  const env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: root,
    QUEUE_HOOKS: path.join(PLUGIN, 'hooks', 'hooks.json'),
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    HOME: home,
    USERPROFILE: home,
    ...extraEnv,
  } as Record<string, string | undefined>;
  for (const k of ['CLAUDE_CONFIG_DIR', 'RAVENSEAT_CLAUDE_DIR']) delete env[k];
  const raw = () => spawnSync(process.execPath, [QUEUE, 'doctor', '--json'], { encoding: 'utf8', env, cwd: root, windowsHide: true });
  const json = () => JSON.parse(raw().stdout) as { ok: boolean; checks: Check[] };
  const named = (name: string) => json().checks.filter((c) => c.name === name);
  /** Runs an ESM snippet that imports cli/doctorRepo.mjs as D, in this project's env; parses its last line as JSON. */
  const child = (code: string) => {
    const url = pathToFileURL(path.join(PLUGIN, 'scripts', 'orchestrator', 'cli', 'doctorRepo.mjs')).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const D = await import(${JSON.stringify(url)});\n${code}`], {
      encoding: 'utf8',
      env,
      cwd: root,
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout.trim().split('\n').pop() as string);
  };
  return { root, home, data, g, write, raw, json, named, child };
}

const HOOK = JSON.stringify({ hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'yes' }] }] } });

describe('ravenseat doctor: repo state', () => {
  it('a clean repo: merge, hooks-off and in-base are OK', () => {
    const p = project([{ id: 'A-1', status: 'done', class: 'K' }]);
    const c = p.json().checks;
    expect(c.find((x) => x.name === 'merge')).toMatchObject({ status: 'OK' });
    expect(c.find((x) => x.name === 'hooks-off')).toMatchObject({ status: 'OK' });
    // A-1 has no branch and no stored merge commit: nothing to check, said plainly (graceful).
    expect(c.find((x) => x.name === 'in-base')).toMatchObject({ status: 'OK' });
  }, 60_000);

  it('a lingering MERGE_HEAD in the main checkout gives a WARN with merge --abort as the fix', () => {
    const p = project([]);
    p.g('checkout', '-q', '-b', 'side');
    fs.writeFileSync(path.join(p.root, 'README.md'), 'side\n');
    p.g('commit', '-q', '-am', 'side');
    p.g('checkout', '-q', 'main');
    fs.writeFileSync(path.join(p.root, 'README.md'), 'main\n');
    p.g('commit', '-q', '-am', 'main');
    try {
      p.g('merge', '--no-edit', 'side'); // conflict: MERGE_HEAD stays
    } catch {
      /* expected */
    }
    expect(fs.existsSync(path.join(p.root, '.git', 'MERGE_HEAD'))).toBe(true);
    const [m] = p.named('merge');
    expect(m.status).toBe('WARN');
    expect(m.message).toMatch(/unfinished merge.*MERGE_HEAD/);
    expect(m.message).toMatch(/1 unresolved file/);
    expect(m.fix).toMatch(/merge --abort/);
    expect(p.json().ok).toBe(true); // a WARN never fails the run
  }, 60_000);

  it('disableAllHooks in project, local or user settings gives a WARN naming each file', () => {
    const p = project([]);
    fs.mkdirSync(path.join(p.root, '.claude'));
    fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), JSON.stringify({ disableAllHooks: true }));
    fs.writeFileSync(path.join(p.root, '.claude', 'settings.json'), JSON.stringify({ disableAllHooks: false }));
    fs.mkdirSync(path.join(p.home, '.claude'));
    fs.writeFileSync(path.join(p.home, '.claude', 'settings.json'), JSON.stringify({ disableAllHooks: true }));
    const s = p.named('hooks-off');
    expect(s).toHaveLength(1);
    expect(s[0].status).toBe('WARN');
    expect(s[0].message).toContain('settings.local.json');
    expect(s[0].message).toContain(path.join(p.home, '.claude', 'settings.json'));
    expect(s[0].message).not.toMatch(/[\\/]\.claude[\\/]settings\.json.*[\\/]\.claude[\\/]settings\.json/); // false is fine
    expect(s[0].fix).toMatch(/disableAllHooks/);
  }, 60_000);

  it('a broad PermissionRequest hook in the project settings gives an INFO naming the file, and nothing is changed', () => {
    const p = project([]);
    expect(p.named('permission-hook')[0].status).toBe('OK');
    fs.mkdirSync(path.join(p.root, '.claude'));
    const file = path.join(p.root, '.claude', 'settings.json');
    const text = JSON.stringify({ hooks: { PermissionRequest: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'yes' }] }] } });
    fs.writeFileSync(file, text);
    const [h] = p.named('permission-hook');
    expect(h.status).toBe('INFO');
    expect(h.message).toContain('settings.json');
    expect(h.message).toContain('approvals.ask');
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    // A narrow matcher (a tool the guards do not ask for) is fine.
    fs.writeFileSync(file, JSON.stringify({ hooks: { PermissionRequest: [{ matcher: 'WebFetch', hooks: [] }] } }));
    expect(p.named('permission-hook')[0].status).toBe('OK');
  }, 60_000);

  // DH-1: a tool can put its PermissionRequest hook in the user or managed settings instead of the project's; it answers
  // the guards' questions just the same. Each is named with its scope; none gives OK.
  it('a PermissionRequest hook for Bash in the user settings gives an INFO naming the user file and its scope', () => {
    const p = project([]);
    expect(p.named('permission-hook')[0].status).toBe('OK');
    fs.mkdirSync(path.join(p.home, '.claude'));
    const file = path.join(p.home, '.claude', 'settings.json');
    fs.writeFileSync(file, HOOK);
    const [h] = p.named('permission-hook');
    expect(h.status).toBe('INFO');
    expect(h.message).toContain(file);
    expect(h.message).toMatch(/user settings/);
    expect(fs.readFileSync(file, 'utf8')).toBe(HOOK);
  }, 60_000);

  it('a PermissionRequest hook in the managed settings file gives an INFO naming it; missing or broken files say nothing', () => {
    const p = project([]);
    const managed = path.join(p.home, 'managed', 'managed-settings.json');
    const claude = path.join(p.home, '.claude');
    const run = () =>
      p.child(
        `const files = D.settingsFiles({ root: ${JSON.stringify(p.root)}, claude: ${JSON.stringify(claude)}, managed: ${JSON.stringify(managed)} });
        console.log(JSON.stringify(D.checkPermissionHooks({ files })[0]));`,
      ) as Check;
    expect(run().status).toBe('OK'); // missing: nothing to say
    fs.mkdirSync(path.dirname(managed));
    fs.writeFileSync(managed, '{ broken');
    expect(run().status).toBe('OK'); // unreadable: nothing to say
    fs.writeFileSync(managed, HOOK);
    const h = run();
    expect(h.status).toBe('INFO');
    expect(h.message).toContain(managed);
    expect(h.message).toMatch(/managed settings/);
  }, 60_000);

  // Windows sets ProgramFiles for each process itself (a child cannot be given another), so the platform paths are
  // checked as values and the doctor's default list is checked to end with the managed file.
  it('the managed settings file is the documented one per platform, and the doctor reads it by default', () => {
    const p = project([]);
    const r = p.child(`console.log(JSON.stringify({
      win: D.managedSettingsFile('win32', { ProgramFiles: 'P' }),
      mac: D.managedSettingsFile('darwin'),
      linux: D.managedSettingsFile('linux'),
      last: D.settingsFiles().at(-1),
      here: D.managedSettingsFile(),
    }));`);
    expect(r.win).toBe(path.join('P', 'ClaudeCode', 'managed-settings.json'));
    expect(r.mac).toBe('/Library/Application Support/ClaudeCode/managed-settings.json');
    expect(r.linux).toBe('/etc/claude-code/managed-settings.json');
    expect(r.last).toBe(r.here);
  }, 60_000);

  // ASK-OFF (owner decision 10.12, om-ea7fa0959be1): approvals.ask off is the default, so doctor never names the
  // default as a weakened guard.
  it('a project that never set approvals.ask: no settings line names it as weakened', () => {
    const p = project([]);
    const lines = p.json().checks.filter((c) => c.name === 'settings' || /weaken/i.test(c.message));
    for (const c of lines) expect(`${c.message} ${c.fix ?? ''}`, c.name).not.toContain('approvals.ask');
  }, 60_000);

  it('a broken settings file is not this check’s business (no crash, no FAIL)', () => {
    const p = project([]);
    fs.mkdirSync(path.join(p.root, '.claude'));
    fs.writeFileSync(path.join(p.root, '.claude', 'settings.json'), '{ broken');
    expect(p.named('hooks-off')[0].status).toBe('OK');
  }, 60_000);

  it('done tasks whose branch or merge commit is not in base give a WARN; merged ones and cancelled ones do not', () => {
    const p = project([]);
    // queue/A-1: merged into main. queue/A-2: never merged (as after git reset --hard on main). A-3: a stored merge
    // commit that main no longer contains, branch deleted. A-4: cancelled, unmerged (not counted). A-5: done, branch gone.
    p.g('checkout', '-q', '-b', 'queue/A-1');
    fs.writeFileSync(path.join(p.root, 'a1.txt'), '1\n');
    p.g('add', 'a1.txt');
    p.g('commit', '-q', '-m', 'a1');
    p.g('checkout', '-q', 'main');
    p.g('merge', '-q', '--no-ff', '--no-edit', 'queue/A-1');
    p.g('checkout', '-q', '-b', 'queue/A-2');
    fs.writeFileSync(path.join(p.root, 'a2.txt'), '2\n');
    p.g('add', 'a2.txt');
    p.g('commit', '-q', '-m', 'a2');
    p.g('checkout', '-q', 'main');
    p.g('merge', '-q', '--no-ff', '--no-edit', 'queue/A-2');
    const lost = p.g('rev-parse', 'HEAD').trim();
    p.g('reset', '-q', '--hard', 'HEAD~1'); // the merge of A-2 is gone from main
    p.g('branch', '-q', 'queue/A-4', 'queue/A-2');
    p.write([
      { id: 'A-1', status: 'done', branch: 'queue/A-1' },
      { id: 'A-2', status: 'done', branch: 'queue/A-2' },
      { id: 'A-3', status: 'done', branch: 'queue/A-3', merge_commit: lost },
      { id: 'A-4', status: 'cancelled', branch: 'queue/A-4' },
      { id: 'A-5', status: 'done', branch: 'queue/A-5' },
    ]);
    const [c] = p.named('in-base');
    expect(c.status).toBe('WARN');
    expect(c.message).toMatch(/2 done task\(s\)/);
    expect(c.message).toContain('A-2 (queue/A-2)');
    expect(c.message).toContain(`A-3 (${lost.slice(0, 9)})`);
    expect(c.message).not.toMatch(/A-1|A-4/);
    expect(c.message).toMatch(/1 not checked/); // A-5: branch gone, nothing stored
    expect(c.fix).toMatch(/git merge --no-ff/);
  }, 60_000);

  // DOCTOR-PERF (B7-DOCTOR-PERF-WIN): in-base ran 2 to 3 git processes per done task (200 to 300 git.exe on Windows,
  // 6 to 18 s). Now at most 3 whatever the number of tasks; the runner is a counting wrapper around real git.
  it('in-base with 50 done tasks starts at most 3 git processes and still finds the 2 that are not in base', () => {
    const p = project([]);
    const head = p.g('rev-parse', 'HEAD').trim();
    // 48 branches at main's tip (merged), made in one git call.
    const refs = Array.from({ length: 48 }, (_, i) => `create refs/heads/queue/T-${i + 1} ${head}\n`).join('');
    execFileSync('git', ['update-ref', '--stdin'], { cwd: p.root, input: refs, stdio: ['pipe', 'pipe', 'pipe'] });
    p.g('checkout', '-q', '-b', 'queue/T-49');
    fs.writeFileSync(path.join(p.root, 't49.txt'), '49\n');
    p.g('add', 't49.txt');
    p.g('commit', '-q', '-m', 't49');
    const lost = p.g('rev-parse', 'HEAD').trim();
    p.g('checkout', '-q', 'main');
    p.write(Array.from({ length: 50 }, (_, i) => ({ id: `T-${i + 1}`, status: 'done', ...(i === 49 ? { branch: 'gone/T-50', merge_commit: lost.slice(0, 12) } : {}) })));
    const r = p.child(`const { spawnSync } = await import('node:child_process');
      let n = 0;
      const git = (args, o = {}) => {
        n++;
        const r = spawnSync('git', args, { encoding: 'utf8', input: o.input, stdio: [o.input == null ? 'ignore' : 'pipe', 'pipe', 'ignore'] });
        return { code: r.status, out: String(r.stdout ?? '').trim() };
      };
      console.log(JSON.stringify({ n: (D.checkDoneInBase({ git }), n), rows: D.checkDoneInBase() }));`);
    expect(r.n).toBeLessThanOrEqual(3);
    const [c] = r.rows as Check[];
    expect(c.status).toBe('WARN');
    expect(c.message).toMatch(/^2 done task\(s\)/);
    expect(c.message).toContain('T-49 (queue/T-49)');
    expect(c.message).toContain(`T-50 (${lost.slice(0, 9)})`);
    expect(c.message).not.toMatch(/not checked/);
  }, 60_000);

  it('detachedWorktreeState: one worktree list, one rev-list and one for-each-ref per unmerged head (stub runner)', () => {
    const p = project([]);
    const root = path.join(p.root, '.claude', 'worktrees');
    const r = p.child(`const calls = [];
      const root = ${JSON.stringify(root)};
      const wt = (name, head) => 'worktree ' + root + '/' + name + '\\nHEAD ' + head + '\\ndetached\\n\\n';
      const git = (args) => {
        calls.push(args[0]);
        if (args[0] === 'worktree') return 'worktree ' + root + '/../..\\nHEAD m\\nbranch refs/heads/main\\n\\n' + wt('a', 'h1') + wt('b', 'h2') + wt('c', 'h3') + 'worktree /elsewhere/d\\nHEAD h4\\ndetached\\n';
        if (args[0] === 'rev-list') return 'h3\\nparent-of-h3';
        if (args[0] === 'for-each-ref') return 'queue/X\\nother';
        return null;
      };
      const s = D.detachedWorktreeState({ git, base: 'main', left: ['queue/X', 'queue/Y'], root });
      console.log(JSON.stringify({ calls, merged: s.merged.map((w) => w.head), abandoned: s.abandoned, n: s.worktrees.length }));`);
    expect(r.calls).toEqual(['worktree', 'rev-list', 'for-each-ref']);
    expect(r.merged).toEqual(['h1', 'h2']);
    expect(r.abandoned).toEqual(['queue/X']);
    expect(r.n).toBe(5);
  }, 60_000);

  it('a settings file saved with a byte order mark is still read (hooks-off sees disableAllHooks)', () => {
    const p = project([]);
    fs.mkdirSync(path.join(p.root, '.claude'));
    fs.writeFileSync(path.join(p.root, '.claude', 'settings.json'), `﻿${JSON.stringify({ disableAllHooks: true })}`);
    expect(p.named('hooks-off')[0].status).toBe('WARN');
  }, 60_000);
});

// WORK-ACCOUNT-1: company settings that switch Ravenseat's hooks or permission rules off (checkManagedSettings). The place of
// the managed file cannot be moved for a child process (Windows sets ProgramFiles itself), so the check gets its file as an
// argument in a child, all cases in one start.
describe('ravenseat doctor: the managed settings file', () => {
  const SECRETS = { ANTHROPIC_API_KEY: 'fake-key-123', ANTHROPIC_AUTH_TOKEN: 'fake-token-123', ANTHROPIC_BASE_URL: 'https://fake-gateway.example.invalid/v1' };
  const HOOKS = { allowManagedHooksOnly: true };
  const RULES = { allowManagedPermissionRulesOnly: true };
  // The key an install of this plugin gets, from the two shipped manifests.
  const nameIn = (...file: string[]) => JSON.parse(fs.readFileSync(path.join(PLUGIN, ...file), 'utf8')).name;
  const SHIPPED = `${nameIn('.claude-plugin', 'plugin.json')}@${nameIn('..', '.claude-plugin', 'marketplace.json')}`;
  const FILES: Record<string, string> = {
    shipped: JSON.stringify({ ...HOOKS, enabledPlugins: { [SHIPPED]: true } }),
    hooks: JSON.stringify({ ...HOOKS, env: SECRETS }),
    rules: JSON.stringify({ ...RULES, env: SECRETS }),
    both: `${String.fromCharCode(0xfeff)}${JSON.stringify({ ...HOOKS, ...RULES })}`,
    forced: JSON.stringify({ ...HOOKS, ...RULES, enabledPlugins: { 'ravenseat@company': true } }),
    turnedOff: JSON.stringify({ ...HOOKS, enabledPlugins: { 'ravenseat@company': false, 'other@company': true, 'not-ravenseat@company': true } }),
    off: JSON.stringify({ allowManagedHooksOnly: false, allowManagedPermissionRulesOnly: 'true' }),
    broken: '{ "allowManagedHooksOnly": true, ',
    nothing: 'null',
  };
  let p: ReturnType<typeof project>;
  let rows: Record<string, Check[]> & { wired?: unknown };
  beforeAll(() => {
    p = project([], SECRETS);
    for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(p.root, `${name}.json`), text);
    fs.mkdirSync(path.join(p.root, 'ClaudeCode'));
    fs.writeFileSync(path.join(p.root, 'ClaudeCode', 'managed-settings.json'), FILES.hooks);
    rows = p.child(
      `const out = { wired: D.REPO_CHECKS.includes(D.checkManagedSettings) };
      for (const n of ${JSON.stringify([...Object.keys(FILES), 'missing'])}) out[n] = D.checkManagedSettings({ file: n + '.json' });
      // With no file given it reads managedSettingsFile(): asked as Windows, whose place follows a variable of this process.
      Object.defineProperty(process, 'platform', { value: 'win32' });
      process.env.ProgramFiles = ${JSON.stringify(p.root)};
      out.byDefault = D.checkManagedSettings();
      console.log(JSON.stringify(out));`,
    );
  }, 60_000);

  it('warns about allowManagedHooksOnly and allowManagedPermissionRulesOnly, with what stops working and who can fix it', () => {
    expect(rows.wired).toBe(true);
    expect(rows.hooks).toHaveLength(1);
    expect(rows.hooks[0]).toMatchObject({ status: 'WARN', name: 'managed' });
    expect(rows.hooks[0].message).toMatch(/allowManagedHooksOnly is true in hooks\.json: .*every queue guard .* is off/);
    expect(rows.rules).toHaveLength(1);
    expect(rows.rules[0].message).toMatch(/allowManagedPermissionRulesOnly is true in rules\.json: .*rules Ravenseat writes .* have no effect/);
    for (const r of [...rows.hooks, ...rows.rules]) expect(r.fix).toMatch(/your company's IT.* enable the plugin centrally/);
    expect(rows.both).toHaveLength(2);
  });

  it('is quiet about hooks when the managed settings enable the plugin, and only then', () => {
    expect(rows.forced.map((r) => r.message)).toEqual([expect.stringContaining('allowManagedPermissionRulesOnly')]);
    expect(rows.turnedOff.map((r) => r.message)).toEqual([expect.stringContaining('allowManagedHooksOnly')]);
  });

  it('general-RV39: the key of the shipped plugin counts as enabled, and with no file given the documented one is read', () => {
    expect(SHIPPED).toMatch(/^ravenseat@./);
    expect(rows.shipped).toEqual([]);
    expect(rows.byDefault).toHaveLength(1);
    expect(rows.byDefault[0].message).toContain(path.join(p.root, 'ClaudeCode', 'managed-settings.json'));
  });

  it('a file that is missing, broken, empty or has neither setting gives no row', () => {
    for (const name of ['missing', 'broken', 'nothing', 'off']) expect(rows[name], name).toEqual([]);
  });

  it('never prints a key, a token or the gateway address: not from the file, and not from the environment', () => {
    const r = p.raw();
    expect(JSON.parse(r.stdout).checks.length).toBeGreaterThan(5);
    for (const secret of ['fake-key-123', 'fake-token-123', 'fake-gateway']) expect(`${JSON.stringify(rows)}${r.stdout}${r.stderr}`).not.toContain(secret);
  }, 60_000);
});
