// =============================================================
// codexSetupApply.test.ts: `ravenseat setup --client codex [--apply]` (lib/clients/codex/setupApply.js, CODEX-HOST-SETUP-1).
//
// The dry run (the default) prints the hook entries it would add and writes nothing; an apply needs --apply, merges into
// the user's hook file and keeps every entry the user wrote; it keeps a backup, and undo puts the old file back byte for
// byte. A file that does not parse, a link and a file changed since the apply are refused (fail closed, nothing written).
// Temp folders only: no process, no network, no real Codex.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const SA = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupApply.js');
const { buildHookPlan, PLAN_EVENTS } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/setupPlan.js');
const { HOOKS } = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/facts.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const ID = '2026-12-19T12-00-00-000Z';
const POSIX_PLAN = () =>
  buildHookPlan({ node: '/usr/bin/node', bridge: '/opt/rs/bridge.cjs', policy: '/opt/rs/policy.js', platform: 'linux' });
const COMMAND = POSIX_PLAN().hooks.PreToolUse[0].hooks[0].command;
/** The events setup registered before CODEX-COMPACT-1, and a hook file of that time: the plan's entry under each of them. */
const NINE = ['PreToolUse', 'PermissionRequest', 'PostToolUse', 'SessionStart', 'SubagentStart', 'SubagentStop', 'Stop', 'PreCompact', 'UserPromptSubmit'];
const nine = (hooks: Record<string, unknown>) => Object.fromEntries(NINE.map((event) => [event, structuredClone(hooks.PreToolUse)])) as ReturnType<typeof buildHookPlan>['hooks'];

/** The project's data folder, relative to the project (as queueConfig dataFolder() gives it). */
const DATA = '.queue';
let tmp = '';
let home = '';
let project = '';
let backupRoot = '';
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-setup-'));
  home = path.join(tmp, 'codex-home');
  project = path.join(tmp, 'project');
  backupRoot = SA.backupRootOf(path.join(project, DATA));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const hookFile = () => path.join(home, HOOKS.file);
const writeHooks = (value: unknown) => {
  fs.mkdirSync(home, { recursive: true });
  const text = typeof value === 'string' ? value : `${JSON.stringify(value, null, 4)}\n`;
  fs.writeFileSync(hookFile(), text);
  return fs.readFileSync(hookFile());
};
/** Every file under dir with its bytes (base64), for a before/after compare. */
function snapshot(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (e.isDirectory()) Object.assign(out, { [`${rel}/`]: '' }, snapshot(full, base));
    else out[rel] = fs.readFileSync(full).toString('base64');
  }
  return out;
}
/** The user's own entries: a PreToolUse hook of theirs, an event Ravenseat does not register, and a key of their own. */
const USER = {
  note: 'mine',
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'my-lint --fast', timeout: 3 }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command: 'my-log end' }] }],
  },
};

describe('the dry run (default)', () => {
  it('prints the hook entries it would add and writes nothing', () => {
    const before = writeHooks(USER);
    const snap = snapshot(tmp);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, now: NOW });
    expect(r.applied).toBe(false);
    expect(r.added.map((a: { event: string }) => a.event)).toEqual([...PLAN_EVENTS]);
    expect(r.added.every((a: { command: string }) => a.command === COMMAND)).toBe(true);
    expect(snapshot(tmp)).toEqual(snap);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
  });

  it('the cli without --apply lists every entry and writes nothing, also when no Codex folder exists yet', () => {
    const lines: string[] = [];
    const code = SA.cli({ args: ['--client', 'codex'], pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: (l: string) => lines.push(l), err: (l: string) => lines.push(`ERR ${l}`), now: NOW, plan: POSIX_PLAN(), policyReady: () => true });
    expect(code).toBe(0);
    expect(fs.existsSync(home)).toBe(false);
    const text = lines.join('\n');
    expect(text).toMatch(/^Tried in a real Codex .*Not tried: /);
    for (const event of PLAN_EVENTS) expect(text).toContain(`  ${event}: ${COMMAND}`);
    expect(text).toMatch(/Nothing written\. Add --apply/);
  });
});

describe('an apply', () => {
  it('merges into an existing config and keeps the user entries', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(r.applied).toBe(true);
    const after = JSON.parse(fs.readFileSync(hookFile(), 'utf8'));
    expect(after.note).toBe('mine');
    expect(after.hooks.SessionEnd).toEqual(USER.hooks.SessionEnd);
    expect(after.hooks.PreToolUse[0]).toEqual(USER.hooks.PreToolUse[0]);
    expect(after.hooks.PreToolUse).toHaveLength(2);
    for (const event of PLAN_EVENTS) expect(after.hooks[event].at(-1)).toEqual(POSIX_PLAN().hooks[event][0]);
  });

  it('a second apply adds nothing and writes nothing (no double entries)', () => {
    writeHooks(USER);
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const snap = snapshot(tmp);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW + 1000 });
    expect(r.added).toEqual([]);
    expect(r.applied).toBe(false);
    expect(snapshot(tmp)).toEqual(snap);
  });

  it('keeps a backup, and undo restores the old file byte for byte', () => {
    const before = writeHooks(`﻿${JSON.stringify(USER)}\r\n`);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(r.id).toBe(ID);
    expect(fs.readFileSync(path.join(r.backup, 'previous')).equals(before)).toBe(true);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(false);
    const dry = SA.undoApply({ home, backupRoot, id: ID });
    expect(dry).toMatchObject({ applied: false, restores: true });
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(false);
    expect(SA.undoApply({ home, backupRoot, id: ID, apply: true }).applied).toBe(true);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/undone already/);
  });

  it('undo of an apply that made a new file removes it', () => {
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(fs.existsSync(hookFile())).toBe(true);
    expect(SA.undoApply({ home, backupRoot, id: ID, apply: true })).toMatchObject({ applied: true, removes: true });
    expect(fs.existsSync(hookFile())).toBe(false);
  });

  it('the cli applies only with --apply and prints the undo line', () => {
    writeHooks(USER);
    const lines: string[] = [];
    const o = { pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: (l: string) => lines.push(l), err: (l: string) => lines.push(`ERR ${l}`), now: NOW, plan: POSIX_PLAN(), policyReady: () => true };
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--apply'] })).toBe(0);
    expect(lines.join('\n')).toContain(`Undo: ravenseat setup --client codex --undo ${ID} --apply`);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8')).hooks.PreToolUse).toHaveLength(2);
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--undo', ID, '--apply'] })).toBe(0);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8'))).toEqual(USER);
  });
});

/** `ravenseat setup --client codex <args>` on the temp folders, with the shipped policy and instructions. */
const setup = (args: string[], over: object = {}) => {
  const lines: string[] = [];
  const say = (l: string) => lines.push(l);
  const code = SA.cli({ args: ['--client', 'codex', ...args], pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: say, err: say, now: NOW, plan: POSIX_PLAN(), ...over });
  return { code, text: lines.join('\n') };
};
const inHome = (...rel: string[]) => path.join(home, ...rel);
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const LIMIT = 32 * 1024;
const [BEGIN, END] = ['<!-- ravenseat:begin -->', '<!-- ravenseat:end -->'];

describe("AC4: install and undo leave the user's other settings as they were, and the instructions stay under 32 KiB", () => {
  it('a home with settings of its own: only the hook file, the instruction file and one rule file change, and undo gives every byte back', () => {
    writeHooks(USER);
    put(inHome('config.toml'), 'model = "x"\n[features]\nhooks = true\n');
    put(inHome('auth.json'), '{"token":"fake-token"}');
    put(inHome('AGENTS.md'), '﻿# Mine\r\nUse tabs.');
    put(inHome('rules', 'default.rules'), 'prefix_rule(pattern=["ls"], decision="allow")\n');
    const before = snapshot(home);
    expect(setup([]).code).toBe(0);
    expect(snapshot(home)).toEqual(before);

    const r = setup(['--apply']);
    expect(r.code, r.text).toBe(0);
    const after = snapshot(home);
    expect(Object.keys(after).filter((f) => after[f] !== before[f]).sort()).toEqual(['AGENTS.md', 'hooks.json', 'rules/ravenseat.rules']);
    expect(Object.keys(before).filter((f) => !(f in after))).toEqual([]);
    const text = fs.readFileSync(inHome('AGENTS.md'), 'utf8');
    expect(text.startsWith('﻿# Mine\r\nUse tabs.\n\n' + BEGIN)).toBe(true);
    expect(text).toContain('# Ravenseat: running the work queue from Codex');
    expect(Buffer.byteLength(text)).toBeLessThan(LIMIT);

    const again = setup(['--apply'], { now: NOW + 1000 });
    expect(again.text).toMatch(/Nothing written/);
    expect(snapshot(home)).toEqual(after);

    expect(setup(['--undo', ID, '--apply']).code).toBe(0);
    expect(snapshot(home)).toEqual(before);
  });

  it('an apply after a plugin update replaces the hooks of the earlier plugin folder, and each undo gives every byte back', () => {
    const planOf = (version: string) => {
      const at = `/home/me/.claude/plugins/cache/x/ravenseat/${version}/scripts/orchestrator/lib/clients/codex`;
      return buildHookPlan({ node: '/usr/bin/node', bridge: `${at}/bridge.cjs`, policy: `${at}/policyCodex.js`, platform: 'linux' });
    };
    const commands = () => Object.values(JSON.parse(fs.readFileSync(hookFile(), 'utf8')).hooks as Record<string, { hooks: { command: string }[] }[]>).flatMap((groups) => groups.flatMap((g) => g.hooks.map((h) => h.command)));
    writeHooks(USER);
    const before = snapshot(home);
    expect(setup(['--apply'], { plan: { hooks: nine(planOf('0.31.0').hooks) } }).code).toBe(0);
    // The user put a hook of their own in one of our groups, and has one whose command only looks like ours.
    const edited = JSON.parse(fs.readFileSync(hookFile(), 'utf8'));
    edited.hooks.Stop[0].hooks.push({ type: 'command', command: 'my-stop' });
    edited.hooks.SessionEnd.push({ hooks: [{ type: 'command', command: "'/usr/bin/node' '/home/me/codex/bridge.cjs' --policy '/home/me/codex/mine.js'" }] });
    writeHooks(edited);
    const first = snapshot(home);

    const dry = setup([], { plan: planOf('0.32.0'), now: NOW + 1000 });
    expect(dry.text).toMatch(/would remove 9 hook entries of an earlier Ravenseat/);
    expect(snapshot(home)).toEqual(first);
    const r = setup(['--apply'], { plan: planOf('0.32.0'), now: NOW + 1000 });
    expect(r.code, r.text).toBe(0);
    expect(commands().filter((c) => c.includes('/0.31.0/'))).toEqual([]);
    expect(commands().filter((c) => c.includes('/0.32.0/'))).toHaveLength(PLAN_EVENTS.length);
    expect(commands()).toEqual(expect.arrayContaining(['my-lint --fast', 'my-log end', 'my-stop', expect.stringContaining('/home/me/codex/mine.js')]));
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8')).hooks.PreToolUse[0]).toEqual(USER.hooks.PreToolUse[0]);
    expect(setup(['--apply'], { plan: planOf('0.32.0'), now: NOW + 2000 }).text).toMatch(/Nothing written/);

    expect(setup(['--undo', new Date(NOW + 1000).toISOString().replace(/[:.]/g, '-'), '--apply']).code).toBe(0);
    expect(snapshot(home)).toEqual(first);
    expect(Object.keys(before)).toEqual(['hooks.json']);
  });

  it('CODEX-COMPACT-1: setup registers only the three events that do something, and an update of a nine-event file from the same folder removes the other six; undo gives the old bytes', () => {
    expect([...PLAN_EVENTS]).toEqual(['PreToolUse', 'PermissionRequest', 'SessionStart']);
    const at = '/p/lib/clients/codex';
    const plan = buildHookPlan({ node: '/n', bridge: `${at}/bridge.cjs`, policy: `${at}/policyCodex.js`, platform: 'linux' });
    const mine = { hooks: [{ type: 'command', command: 'my-stop' }] };
    const old = nine(plan.hooks);
    writeHooks({ note: 'mine', hooks: { ...old, Stop: [mine, ...old.Stop] } });
    const before = snapshot(home);

    const dry = SA.applyHooks({ plan, home, backupRoot, now: NOW });
    // CDX-NEWPC-1: that file also has PermissionRequest with the limit Codex warns about, so its entry is written anew.
    expect(dry.added.map((r: { event: string }) => r.event)).toEqual(['PermissionRequest']);
    expect(dry.removed.map((r: { event: string }) => r.event)).toEqual(NINE.filter((e) => e === 'PermissionRequest' || !PLAN_EVENTS.includes(e)));
    const r = setup(['--apply'], { plan });
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/removed 7 hook entries of an earlier Ravenseat/);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8'))).toEqual({ note: 'mine', hooks: { ...plan.hooks, Stop: [mine] } });
    expect(setup(['--apply'], { plan, now: NOW + 1000 }).text).toMatch(/Nothing written/);

    expect(setup(['--undo', ID, '--apply']).code).toBe(0);
    expect(snapshot(home)).toEqual(before);
  });

  it('CDX-NEWPC-1: from the same folder only our PermissionRequest entry with the limit is written anew; a hook of the user and a timeout they changed stay', () => {
    const at = '/p/lib/clients/codex';
    const { hooks } = buildHookPlan({ node: '/n', bridge: `${at}/bridge.cjs`, policy: `${at}/policyCodex.js`, platform: 'linux' });
    const ours = hooks.PermissionRequest[0].hooks[0];
    const mine = { type: 'command', command: 'my-ask', additionalContextLimit: 5 };
    const slow = [{ hooks: [{ ...hooks.SessionStart[0].hooks[0], timeout: 60 }] }];
    const own = { hooks: { ...hooks, SessionStart: slow, PermissionRequest: [{ hooks: [{ ...ours, additionalContextLimit: 2000 }, mine] }] } };
    const { merged, added, removed } = SA.mergeHooks(own, hooks);
    expect(merged.hooks).toEqual({ ...hooks, SessionStart: slow, PermissionRequest: [{ hooks: [mine] }, ...hooks.PermissionRequest] });
    expect([added, removed]).toEqual([[{ event: 'PermissionRequest', command: ours.command }], [{ event: 'PermissionRequest', command: ours.command }]]);
    expect(SA.mergeHooks(merged, hooks)).toMatchObject({ added: [], removed: [] });
  });

  it('an earlier entry beside the current one is still removed', () => {
    const at = (v: string) => `/p/${v}/lib/clients/codex`;
    const plan = (v: string) => buildHookPlan({ node: '/n', bridge: `${at(v)}/bridge.cjs`, policy: `${at(v)}/policyCodex.js`, platform: 'linux' }).hooks;
    const { SessionStart } = plan('2');
    const both = SA.mergeHooks({ hooks: { SessionStart: [...plan('1').SessionStart, ...SessionStart] } }, { SessionStart });
    expect(both).toMatchObject({ added: [], merged: { hooks: { SessionStart } } });
    expect(both.removed).toHaveLength(1);
  });

  it('on Windows (double quotes, backslashes, a drive letter) the set of the earlier plugin folder goes too', () => {
    const plan = (v: string) => {
      const at = `C:\\Users\\me\\.claude\\plugins\\cache\\x\\ravenseat\\${v}\\scripts\\orchestrator\\lib\\clients\\codex`;
      return buildHookPlan({ node: 'C:\\Program Files\\nodejs\\node.exe', bridge: `${at}\\bridge.cjs`, policy: `${at}\\policyCodex.js`, platform: 'win32' }).hooks;
    };
    const first = SA.mergeHooks(USER, nine(plan('0.31.0'))).merged;
    const { merged, added, removed } = SA.mergeHooks(first, plan('0.32.0'));
    expect(removed.map((r: { event: string }) => r.event).sort()).toEqual([...NINE].sort());
    expect(added).toHaveLength(PLAN_EVENTS.length);
    expect(merged).toEqual(SA.mergeHooks(USER, plan('0.32.0')).merged);
  });

  it('CDX-HOOK-PS-1: on Windows the line of an older Ravenseat, without the call operator, is replaced: one hook per event, also from the same folder', () => {
    const at = 'C:\\Users\\me\\ravenseat\\scripts\\orchestrator\\lib\\clients\\codex';
    const plan = buildHookPlan({ node: 'C:\\Program Files\\nodejs\\node.exe', bridge: `${at}\\bridge.cjs`, policy: `${at}\\policyCodex.js`, platform: 'win32' });
    const now = plan.hooks.SessionStart[0].hooks[0].command;
    const old = now.replace(/^& /, '');
    expect(old).not.toBe(now);
    const older = JSON.parse(JSON.stringify(nine(plan.hooks)).replaceAll(JSON.stringify(now), JSON.stringify(old)));
    writeHooks(SA.mergeHooks(USER, older).merged);
    expect(fs.readFileSync(hookFile(), 'utf8')).not.toContain('& ');

    const dry = setup([], { plan });
    expect(dry.text).toMatch(/would remove 9 hook entries of an earlier Ravenseat:/);
    const r = setup(['--apply'], { plan });
    expect(r.code, r.text).toBe(0);
    const { hooks } = JSON.parse(fs.readFileSync(hookFile(), 'utf8'));
    for (const event of PLAN_EVENTS) {
      const commands = hooks[event].flatMap((g: { hooks: { command: string }[] }) => g.hooks.map((h) => h.command));
      expect(commands, event).toEqual(event === 'PreToolUse' ? ['my-lint --fast', now] : [now]);
    }
    expect(setup(['--apply'], { plan, now: NOW + 1000 }).text).toMatch(/Nothing written/);
  });

  it('QUOTA-PAUSE-REST-1: on Windows a second setup changes nothing when only the case of the drive letter differs', () => {
    writeHooks(USER);
    const run = (drive: string, now: number) =>
      setup(['--apply'], { plan: undefined, platform: 'win32', policyReady: () => true, now, pluginRoot: `${drive}:\\Users\\me\\ravenseat`, node: `${drive}:\\Program Files\\nodejs\\node.exe` });
    const first = run('C', NOW);
    expect(first.code, first.text).toBe(0);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8')).hooks.SessionStart).toHaveLength(1);
    const snap = snapshot(tmp);
    for (const [i, drive] of ['c', 'C'].entries()) {
      expect(run(drive, NOW + 1000 * (i + 1)).text).toMatch(/Nothing written/);
      expect(snapshot(tmp)).toEqual(snap);
    }
    expect(first.text).not.toMatch(/"c:/);
  });

  it("a hook of the user's own that only ends in our command, or runs it with more, is kept", () => {
    const at = (v: string) => `/p/${v}/lib/clients/codex`;
    const plan = (v: string, node = '/n') => buildHookPlan({ node, bridge: `${at(v)}/bridge.cjs`, policy: `${at(v)}/policyCodex.js`, platform: 'linux' }).hooks;
    const ours = plan('1').SessionStart[0].hooks[0].command;
    const windows = 'node "C:\\p\\lib\\clients\\codex\\bridge.cjs" --policy "C:\\p\\lib\\clients\\codex\\policyCodex.js"';
    for (const command of [`mylog && ${ours}`, `'mylog' ; ${ours}`, `${ours} --policy ${ours.split(' --policy ')[1]}`, `mylog && ${windows}`]) {
      const own = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } };
      const { merged, removed } = SA.mergeHooks(own, plan('2'));
      expect(removed, command).toEqual([]);
      expect(merged.hooks.SessionStart[0]).toBe(own.hooks.SessionStart[0]);
    }
    // A quote in a path of ours is written '\'' and is still ours.
    expect(SA.mergeHooks({ hooks: plan('1', "/o'brien/node") }, plan('2')).removed).toHaveLength(PLAN_EVENTS.length);
  });

  it('an event of the user that is no list, and that the plan never touches, stays as it is; one the plan adds to is refused', () => {
    writeHooks({ hooks: { ...USER.hooks, MyEvent: { odd: true } } });
    const before = snapshot(home);
    const r = setup(['--apply']);
    expect(r.code, r.text).toBe(0);
    const { hooks } = JSON.parse(fs.readFileSync(hookFile(), 'utf8'));
    expect(hooks.MyEvent).toEqual({ odd: true });
    expect(hooks.SessionStart).toHaveLength(1);
    expect(setup(['--undo', ID, '--apply']).code).toBe(0);
    expect(snapshot(home)).toEqual(before);

    writeHooks({ hooks: { SessionStart: { odd: true } } });
    const broken = snapshot(home);
    const refused = setup(['--apply'], { now: NOW + 1000 });
    expect(refused.code).toBe(1);
    expect(refused.text).toMatch(/"hooks\.SessionStart" in the Codex hook file is not a list, so nothing was written/);
    expect(snapshot(home)).toEqual(broken);
  });

  it('an empty home: undo removes what the apply made, the rules folder too', () => {
    fs.mkdirSync(home);
    expect(setup(['--apply']).code).toBe(0);
    expect(Object.keys(snapshot(home)).sort()).toEqual(['AGENTS.md', 'hooks.json', 'rules/', 'rules/ravenseat.rules']);
    expect(setup(['--undo', ID, '--apply']).code).toBe(0);
    expect(snapshot(home)).toEqual({});
  });

  it('the text goes in AGENTS.override.md when Codex reads that one instead, and a blank one does not count', () => {
    put(inHome('AGENTS.md'), 'mine\n');
    put(inHome('AGENTS.override.md'), 'for now\n');
    setup(['--apply']);
    expect(fs.readFileSync(inHome('AGENTS.override.md'), 'utf8')).toContain(BEGIN);
    expect(fs.readFileSync(inHome('AGENTS.md'), 'utf8')).toBe('mine\n');
    setup(['--undo', ID, '--apply']);
    put(inHome('AGENTS.override.md'), ' \n');
    setup(['--apply'], { now: NOW + 1000 });
    expect(fs.readFileSync(inHome('AGENTS.md'), 'utf8')).toContain(BEGIN);
    expect(fs.readFileSync(inHome('AGENTS.override.md'), 'utf8')).toBe(' \n');
  });

  it('a newer text replaces the old block only, and what the user wrote around it stays', () => {
    put(inHome('AGENTS.md'), `above\n${BEGIN}\nold text\n${END}\nbelow\n`);
    expect(setup(['--apply']).code).toBe(0);
    const text = fs.readFileSync(inHome('AGENTS.md'), 'utf8');
    expect(text.startsWith(`above\n${BEGIN}\n# Ravenseat`)).toBe(true);
    expect(text.endsWith(`\n${END}\nbelow\n`)).toBe(true);
    expect(text).not.toContain('old text');
  });

  it('refuses, with nothing written, when the text and the AGENTS.md files of the user reach the limit together', () => {
    put(inHome('AGENTS.md'), 'x'.repeat(16 * 1024));
    put(path.join(project, 'AGENTS.md'), 'y'.repeat(16 * 1024));
    const snap = snapshot(tmp);
    const r = setup(['--apply']);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/must stay under Codex's limit of 32768 bytes/);
    expect(snapshot(tmp)).toEqual(snap);
    put(path.join(project, 'AGENTS.override.md'), 'short'); // Codex reads this one instead
    expect(setup(['--apply']).code).toBe(0);
  });

  it.each([
    ['a block with no end', () => put(inHome('AGENTS.md'), `a\n${BEGIN}\nb\n`), /marker/],
    ['two blocks', () => put(inHome('AGENTS.md'), `${BEGIN}\n${END}\n${BEGIN}\n${END}\n`), /marker/],
    ['an instruction file that is no UTF-8 text', () => { fs.mkdirSync(home); fs.writeFileSync(inHome('AGENTS.md'), Buffer.from('﻿mine', 'utf16le')); }, /not plain text/],
    ['a rule file of the name that is not ours', () => put(inHome('rules', 'ravenseat.rules'), 'prefix_rule(pattern=["x"], decision="allow")\n'), /not written by/],
    ['a rules folder that is a link', () => { fs.mkdirSync(home); fs.mkdirSync(path.join(tmp, 'else')); fs.symlinkSync(path.join(tmp, 'else'), inHome('rules'), 'junction'); }, /link/],
    ['an instruction file that is a link', () => { fs.mkdirSync(home); fs.mkdirSync(path.join(tmp, 'else')); fs.symlinkSync(path.join(tmp, 'else'), inHome('AGENTS.md'), 'junction'); }, /link/],
  ])('refuses %s, with nothing written', (_name, make, reason) => {
    make();
    const list = () => fs.readdirSync(tmp, { recursive: true }).map(String).sort();
    const before = list();
    const r = setup(['--apply']);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(reason);
    expect(list()).toEqual(before);
  });

  it('an undo changes nothing when one of the files changed since the apply', () => {
    put(inHome('AGENTS.md'), 'mine\n');
    setup(['--apply']);
    fs.appendFileSync(inHome('AGENTS.md'), 'later\n');
    const snap = snapshot(tmp);
    const r = setup(['--undo', ID, '--apply']);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/instruction file changed since the apply/);
    expect(snapshot(tmp)).toEqual(snap);
  });

  it.each(['hooks.json', 'AGENTS.md'])('an undo that stopped after %s is run again: every file goes back', (done) => {
    writeHooks(USER);
    put(inHome('AGENTS.md'), 'mine\n');
    const before = snapshot(home);
    const old = fs.readFileSync(inHome(done));
    expect(setup(['--apply']).code).toBe(0);
    expect(fs.readFileSync(inHome(done)).equals(old)).toBe(false);
    fs.writeFileSync(inHome(done), old);
    const r = setup(['--undo', ID, '--apply']);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/changed since the apply/);
    expect(snapshot(home)).toEqual(before);
  });

  it('an undo that already removed the rule file the apply made is run again: the rest goes back', () => {
    put(inHome('AGENTS.md'), 'mine\n');
    const before = snapshot(home);
    expect(setup(['--apply']).code).toBe(0);
    fs.rmSync(inHome('rules'), { recursive: true });
    const r = setup(['--undo', ID, '--apply']);
    expect(r.code, r.text).toBe(0);
    expect(snapshot(home)).toEqual(before);
    expect(setup(['--undo', ID, '--apply']).text).toMatch(/undone already/);
  });

  it('an apply that stops halfway puts every file back', () => {
    put(inHome('AGENTS.md'), 'mine\n');
    const before = snapshot(home);
    // A folder where the temp file of the rule file goes: that write fails after the other two.
    fs.mkdirSync(inHome('rules', `.ravenseat.rules.ravenseat-${ID}.tmp`), { recursive: true });
    const r = setup(['--apply']);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/put back/);
    fs.rmSync(inHome('rules'), { recursive: true });
    expect(snapshot(home)).toEqual(before);
  });
});

describe("AC5: the written rules allow ravenseat and forbid only the push that skips git's own check", () => {
  /** Codex's documented reading: a rule matches when its words are the first words of the command; the strictest match counts. */
  const verdict = (line: string) => {
    const text = fs.readFileSync(inHome('rules', 'ravenseat.rules'), 'utf8');
    const rules = [...text.matchAll(/^prefix_rule\(pattern=(\[.*?\]), decision="(\w+)"\)$/gm)].map((m) => ({ pattern: JSON.parse(m[1]) as string[], decision: m[2] }));
    expect(rules).toHaveLength(text.split('\n').filter((l) => l && !l.startsWith('#')).length);
    const words = line.split(' ');
    const hits = rules.filter((r) => r.pattern.every((w, i) => words[i] === w)).map((r) => r.decision);
    return ['forbidden', 'prompt', 'allow'].find((d) => hits.includes(d)) ?? null;
  };
  const push = ['git', 'push'].join(' ');

  it('for the command alone and with any argument', () => {
    setup(['--apply']);
    for (const line of ['ravenseat', 'ravenseat status', 'ravenseat wait --pulse']) expect(verdict(line), line).toBe('allow');
    // SELF-REST-1: a push is the hook's to judge (the owner's word in the chat); only the option that skips git's own check is forbidden.
    for (const line of [push, `${push} origin main`, `${push} --force`]) expect(verdict(line), line).toBeNull();
    expect(verdict(`${push} --no-verify origin main`)).toBe('forbidden');
  });

  it('a prefix rule lets through more than the one command, so the subcommands that run any program ask, and the hook does the rest', () => {
    setup(['--apply']);
    for (const line of ['ravenseat heavy -- npm test', 'ravenseat bisect --cmd x', 'ravenseat queue heavy -- npm test', 'ravenseat queue bisect --cmd x']) expect(verdict(line), line).toBe('prompt');
    // Every other argument comes with the allow: that --by owner is refused is the hook's work (policyCodex.test.ts).
    expect(verdict(['ravenseat approve A-1 --by', 'owner'].join(' '))).toBe('allow');
    expect(verdict('git -C x push')).toBeNull();
    expect(verdict('npm test')).toBeNull();
  });

  it('setup says that the rules are experimental and that each hook must be approved, again after a change', () => {
    for (const args of [[], ['--apply']]) {
      const { text } = setup(args);
      expect(text).toMatch(/rules are experimental/i);
      expect(text).toMatch(/approve each .*hook.* again after a change/i);
      expect(text).toContain(`the rule file stops only a push that starts with "${push} --no-verify"`);
    }
    // What that sentence says: the same option later in the line is not stopped by the rules.
    expect(verdict(`${push} origin main --no-verify`)).toBeNull();
  });

  it('CDX-OWNER-NOTE-1: setup says in at most five sentences how your yes is recognised, the limit and the way on, and the docs say the same', () => {
    const note = (args: string[]) => setup(args).text.split('\n').filter((l) => l.startsWith('Ravenseat takes your yes from'));
    const [text] = note([]);
    expect(note(['--apply'])).toEqual([text]);
    expect(note(['--apply'])).toEqual([text]); // everything is there already
    expect(text.split(/[.!?](?:\s|$)/).filter(Boolean).length).toBeLessThanOrEqual(5);
    // The docs have more detail in between, so each part is looked for on its own (CDX-WAKE-1).
    const docs = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/docs/clients.md'), 'utf8').replace(/\s+/g, ' ').replaceAll('`', '');
    for (const part of [
      'Ravenseat takes your yes from what you type in the Codex chat',
      'that covers normal use',
      '(codex "<text>") counts like typed text, also when a program gives it',
      'It is not a proof of identity:',
      'a program that types in your terminal or edits that file could look like you',
      "When git's own check cannot read the chat, an ordinary push still goes out with a line that says so, and a forced one does not. Until you have approved the hooks once, a Codex agent can also push without your word. If a yes of yours is not recognised, answer on the board, or push from your own terminal.",
    ])
      expect([part, text.includes(part), docs.includes(part)]).toEqual([part, true, true]);
  });
});

describe('never: a write without --apply, or an apply that removes a user entry', () => {
  it('--apply with --dry, and --undo without --apply, write nothing', () => {
    writeHooks(USER);
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const snap = snapshot(tmp);
    const o = { pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: () => {}, err: () => {}, now: NOW + 5000, plan: POSIX_PLAN(), policyReady: () => true };
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--apply', '--dry'] })).toBe(0);
    expect(SA.cli({ ...o, args: ['--client', 'codex', '--undo', ID] })).toBe(0);
    expect(snapshot(tmp)).toEqual(snap);
  });

  it('the cli refuses --apply while the bridge cannot load the policy, and writes nothing; with the shipped policy it applies', () => {
    writeHooks(USER);
    const snap = snapshot(tmp);
    const errs: string[] = [];
    const o = { args: ['--client', 'codex', '--apply'], env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: () => {}, err: (l: string) => errs.push(l), now: NOW, plan: POSIX_PLAN() };
    expect(SA.cli({ ...o, pluginRoot: path.join(tmp, 'plugin-without-policy') })).toBe(1);
    expect(errs.join('\n')).toMatch(/policy host/);
    expect(snapshot(tmp)).toEqual(snap);
    expect(SA.cli({ ...o, pluginRoot: PLUGIN }), errs.join('\n')).toBe(0);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8')).hooks.PreToolUse).toHaveLength(2);
  });

  it('the merge never drops or changes a user entry, also when the user already has a Ravenseat-like group', () => {
    const own = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'mine', timeout: 1 }, { type: 'command', command: COMMAND, timeout: 99 }] }] } };
    const { merged, added } = SA.mergeHooks(own, POSIX_PLAN().hooks);
    expect(merged.hooks.SessionStart).toEqual(own.hooks.SessionStart);
    expect(added.some((a: { event: string }) => a.event === 'SessionStart')).toBe(false);
    expect(added).toHaveLength(PLAN_EVENTS.length - 1);
  });

  it('a user group with the same command but a narrower matcher does not count as covered; one that matches all does', () => {
    const withMatcher = (matcher: string) => ({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command: COMMAND }] }] } });
    const adds = (config: object) => SA.mergeHooks(config, POSIX_PLAN().hooks).added.some((a: { event: string }) => a.event === 'PreToolUse');
    expect(adds(withMatcher('Bash'))).toBe(true);
    expect(adds(withMatcher('*'))).toBe(false);
    expect(adds(withMatcher(''))).toBe(false);
  });

  it('an apply with an id that has a backup already, and an undo with no record or no backup copy, change nothing', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    writeHooks({ note: 'changed' });
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/backup with this id exists already/);
    expect(() => SA.undoApply({ home, backupRoot, id: '2026-01-01T00-00-00-000Z', apply: true })).toThrow(/No apply record/);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/changed since the apply/);
    writeHooks(USER);
    fs.rmSync(path.join(backupRoot, ID), { recursive: true });
    const again = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(again.backup).toBe(r.backup);
    const applied = fs.readFileSync(hookFile());
    fs.writeFileSync(path.join(again.backup, 'previous'), 'planted');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/does not match its record/);
    fs.rmSync(path.join(again.backup, 'previous'));
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/backup copy is missing/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  /** A one-entry plan whose command runs `on(n)` the n-th time it is written as JSON: 1 is the hook file, 2 the record. */
  const planThat = (on: (n: number) => void) => {
    let n = 0;
    const command = { toJSON: () => (on(++n), 'rs-hook') };
    return { hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } };
  };

  it('a hook file that changes between the read and the write is left as it is', () => {
    writeHooks(USER);
    const plan = planThat((n) => {
      if (n === 1) writeHooks({ note: 'saved by the user meanwhile' });
    });
    expect(() => SA.applyHooks({ plan, home, backupRoot, apply: true, now: NOW })).toThrow(/changed while setup ran, so nothing was written/);
    expect(JSON.parse(fs.readFileSync(hookFile(), 'utf8'))).toEqual({ note: 'saved by the user meanwhile' });
    expect(fs.readdirSync(home)).toEqual([HOOKS.file]);
  });

  it.each([true, false])('a record that cannot be written puts the old hook file back (a file before: %s)', (existed) => {
    const before = existed ? writeHooks(USER) : null;
    let written = false;
    const plan = planThat((n) => {
      if (n !== 2) return;
      written = fs.readFileSync(hookFile(), 'utf8').includes('rs-hook');
      throw new Error('disk full');
    });
    expect(() => SA.applyHooks({ plan, home, backupRoot, apply: true, now: NOW })).toThrow(/the old hook file was put back: disk full/);
    expect(written).toBe(true);
    expect(fs.existsSync(hookFile())).toBe(existed);
    if (before) expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
    expect(fs.existsSync(path.join(backupRoot, ID, SA.RECORD_FILE))).toBe(false);
  });

  it.each(['previous', 'apply.json'])('undo refuses a link as %s inside the backup folder', (name) => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    fs.rmSync(path.join(r.backup, name));
    junction(path.join(tmp, 'elsewhere-file'), path.join(r.backup, name));
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(`no plain file as ${name}`);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  it('the cli: --undo without an id or with a flag as the id is refused, the undo dry run says so, and a call without the project is refused', () => {
    writeHooks(USER);
    SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const snap = snapshot(tmp);
    const run = (args: string[], over: object = {}) => {
      const lines: string[] = [];
      const code = SA.cli({ args: ['--client', 'codex', ...args], pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: DATA, platform: 'linux', node: '/usr/bin/node', out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), now: NOW, plan: POSIX_PLAN(), policyReady: () => true, ...over });
      return { code, text: lines.join('\n') };
    };
    for (const args of [['--undo'], ['--undo', '--apply']]) expect(run(args)).toMatchObject({ code: 1, text: expect.stringContaining('An apply id') });
    const dry = run(['--undo', ID]);
    expect(dry.code).toBe(0);
    expect(dry.text).toMatch(/^\[DRY\] restore the earlier hook file: /);
    expect(dry.text).toContain('Nothing changed. Add --apply to undo.');
    for (const over of [{ projectRoot: undefined }, { dataFolder: undefined }]) expect(run([], over)).toMatchObject({ code: 1, text: expect.stringContaining('its data folder are required') });
    expect(snapshot(tmp)).toEqual(snap);
  });

  it.each([
    ['not JSON', '{ "hooks": '],
    ['JSON with comments', '// mine\n{ "hooks": {} }'],
    ['an array', '[]'],
    ['hooks that are a list', '{ "hooks": [] }'],
    ['an event that is no list', '{ "hooks": { "SessionStart": { "hooks": [] } } }'],
  ])('fails closed on a hook file that is %s: nothing written', (_name, text) => {
    writeHooks(text);
    const snap = snapshot(tmp);
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/nothing was written/);
    expect(snapshot(tmp)).toEqual(snap);
  });

  it('an event the plan no longer has (Stop) that is no list is the user\'s own: the apply succeeds and leaves it as it is', () => {
    expect(PLAN_EVENTS).not.toContain('Stop');
    writeHooks({ hooks: { Stop: { odd: true } } });
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(r.applied).toBe(true);
    const { hooks } = JSON.parse(fs.readFileSync(hookFile(), 'utf8'));
    expect(hooks.Stop).toEqual({ odd: true });
    for (const event of PLAN_EVENTS) expect(hooks[event]).toEqual(POSIX_PLAN().hooks[event]);
  });

  // A junction (a folder link) needs no symlink right on Windows, and on Linux and macOS the 'junction' type makes a plain
  // folder symlink, so these never skip. lstat reports both as a link.
  const junction = (target: string, at: string) => {
    fs.mkdirSync(target, { recursive: true });
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at, 'junction');
  };

  it('refuses a hook file that is a link (the write would land elsewhere)', () => {
    const elsewhere = path.join(tmp, 'elsewhere');
    junction(elsewhere, hookFile());
    const snap = snapshot(elsewhere);
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/link/);
    expect(snapshot(elsewhere)).toEqual(snap);
    expect(fs.existsSync(backupRoot)).toBe(false);
  });

  it('refuses a Codex folder that is a junction: nothing written there or in the data folder', () => {
    const elsewhere = path.join(tmp, 'elsewhere-home');
    junction(elsewhere, home);
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/link or file is in the way/);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(fs.existsSync(backupRoot)).toBe(false);
  });

  it.each([
    ['the backups folder', () => backupRoot],
    ['the codex folder of the data folder', () => path.dirname(backupRoot)],
  ])('refuses %s as a junction, for apply and for undo', (_name, at) => {
    writeHooks(USER);
    const elsewhere = path.join(tmp, 'elsewhere-backups');
    junction(elsewhere, at());
    const before = fs.readFileSync(hookFile());
    expect(() => SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW })).toThrow(/link or file is in the way/);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/link or file is in the way/);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it('undo refuses a backup that is a junction to a planted copy, even when that copy matches its record', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    // The planted folder holds a valid record and previous copy, so only the link refusal stops the undo.
    const planted = path.join(tmp, 'planted-backup');
    fs.cpSync(r.backup, planted, { recursive: true });
    fs.rmSync(r.backup, { recursive: true });
    junction(planted, r.backup);
    const snap = snapshot(planted);
    expect(() => SA.undoApply({ home, backupRoot, id: ID })).toThrow(/is a link or not a folder: nothing was changed/);
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/is a link or not a folder: nothing was changed/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
    expect(snapshot(planted)).toEqual(snap);
  });

  it('undo refuses a backup id that names a file, not a folder', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    fs.rmSync(r.backup, { recursive: true });
    fs.writeFileSync(r.backup, '{}');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/is a link or not a folder: nothing was changed/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  it('keeps the backup and the record in the data folder, never in the Codex folder', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(r.backup).toBe(path.join(project, DATA, 'codex', 'backups', ID));
    expect(fs.existsSync(path.join(r.backup, SA.RECORD_FILE))).toBe(true);
    expect(fs.readdirSync(home)).toEqual([HOOKS.file]);
  });

  it('undo refuses a file the user changed since the apply, and a backup that does not match its record', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    const applied = fs.readFileSync(hookFile());
    fs.appendFileSync(hookFile(), ' ');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/changed since the apply/);
    fs.writeFileSync(hookFile(), applied);
    fs.writeFileSync(path.join(r.backup, 'previous'), '{"hooks":{}}');
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/does not match/);
    expect(fs.readFileSync(hookFile()).equals(applied)).toBe(true);
  });

  it.each(['through a link', ...(process.platform === 'win32' ? ['with the other case of the drive letter'] : [])])('EXT-REST-1: undo takes the same folders named %s', (how) => {
    const link = path.join(tmp, 'link');
    fs.symlinkSync(tmp, link, 'junction');
    const other = (p: string) => (how === 'through a link' ? path.join(link, path.relative(tmp, p)) : p.replace(/^[a-z]/i, (d) => (d === d.toUpperCase() ? d.toLowerCase() : d.toUpperCase())));
    const before = writeHooks(USER);
    expect(setup(['--apply']).code).toBe(0);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(false);
    const r = setup(['--undo', ID, '--apply'], { env: { CODEX_HOME: other(home) }, projectRoot: other(project) });
    expect(r.text).not.toContain('is for another file');
    expect(r.code).toBe(0);
    expect(fs.readFileSync(hookFile()).equals(before)).toBe(true);
    fs.unlinkSync(link);
  });

  it('undo takes a plain id only and the hook file from the caller, never from the record', () => {
    writeHooks(USER);
    const r = SA.applyHooks({ plan: POSIX_PLAN(), home, backupRoot, apply: true, now: NOW });
    expect(() => SA.undoApply({ home, backupRoot, id: '../x', apply: true })).toThrow(/id/);
    const rec = path.join(r.backup, SA.RECORD_FILE);
    const record = JSON.parse(fs.readFileSync(rec, 'utf8'));
    fs.writeFileSync(rec, JSON.stringify({ ...record, files: [{ ...record.files[0], file: path.join(tmp, 'other.json') }] }));
    expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true })).toThrow(/another file/);
    for (const files of [undefined, [], [{ ...record.files[0], name: 'x' }], [{ ...record.files[0], name: 'constructor' }], [{ ...record.files[0], file: 7 }], [null]]) {
      fs.writeFileSync(rec, JSON.stringify({ ...record, files }));
      expect(() => SA.undoApply({ home, backupRoot, id: ID, apply: true }), JSON.stringify(files)).toThrow(/No apply record|another file/);
    }
  });

  it('the Codex folder: CODEX_HOME when set (absolute only), else .codex in the home folder', () => {
    expect(SA.codexHome({ env: { CODEX_HOME: home }, home: tmp })).toBe(path.resolve(home));
    expect(SA.codexHome({ env: { CODEX_HOME: '' }, home: tmp })).toBe(path.join(tmp, '.codex'));
    expect(() => SA.codexHome({ env: { CODEX_HOME: 'rel/x' }, home: tmp })).toThrow(/absolute/);
  });

  it('setup routes only a --client codex call here; another client or a missing value is not this one', () => {
    expect(SA.handles(['--client', 'codex', '--apply'])).toBe(true);
    expect(SA.handles(['--client', 'antigravity'])).toBe(false);
    expect(SA.handles(['--client'])).toBe(false);
    expect(SA.handles(['--apply'])).toBe(false);
    expect(SA.cli({ args: ['--client', 'antigravity'], pluginRoot: PLUGIN, out: () => {}, err: () => {} })).toBe(2);
    expect(SA.cli({ args: ['--client', 'codex', '--scope', 'global'], pluginRoot: PLUGIN, out: () => {}, err: () => {} })).toBe(2);
  });

  it('facts.js marks the hook file as not verified while the text says that the file setup writes was not tried', () => {
    expect(HOOKS.verified).toBe(false);
    expect(SA.UNVERIFIED).toMatch(/Not tried: the whole hooks\.json/);
  });
});
