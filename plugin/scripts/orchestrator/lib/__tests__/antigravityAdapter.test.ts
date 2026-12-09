// =============================================================
// antigravityAdapter.test.ts: the Antigravity adapter (lib/clients/antigravity/, AG-INT-1), required directly because
// it is not in the registry yet.
//
// It runs the same checks lib/__tests__/clientContract.test.ts runs on each registered adapter, then the adapter's own
// behaviour: native and CLI dispatch, the stream-json reducer (a soft-deny with exit 0 is blocked, never completed), the
// work kinds, the tool paths and the setup plan (data only). Ported from the prototype's test/connection.test.cjs
// (node:test). Offline: no process, no network, no file written.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const AG = require('../clients/antigravity/index.js');
const CL = require('../clients/index.js');
const MD = require('../logic/missionDescriptor.js');
const events = require('../clients/antigravity/events.js');
const work = require('../clients/antigravity/work.js');
const { targets } = require('../clients/antigravity/toolPaths.js');
const { buildHookPlan, buildPluginPlan } = require('../clients/antigravity/setupPlan.js');
const turnTools = require('../turnTools.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const DIR = path.resolve(__dirname, '..', 'clients', 'antigravity');
const CAPABILITIES = ['cloud', 'hooks', 'resume', 'sandbox', 'structuredOutput', 'usage'];
const FUNCTIONS = ['dispatch', 'fillEntry', 'agentLabel', 'startLine', 'resumeLine', 'sameTurnBlock', 'missionAddendum'];
const fixture = () => JSON.parse(fs.readFileSync(path.join(DIR, 'fixtures', 'descriptor.json'), 'utf8'));
const cwd = path.resolve('/repo/example-worktree');

describe('antigravity adapter: the clientContract checks, required directly', () => {
  const cli = AG.forExecution('cli');

  it('the registry, before or after the WIRE line, gives this same adapter shape for the id', () => {
    // Registering is one WIRE line in lib/clients/index.js (owned by CLI-B1); this test holds both before and after it.
    if (CL.clientIds().includes('antigravity')) expect(CL.clientFor('antigravity').id).toBe(AG.id);
    else expect(() => CL.clientFor('antigravity')).toThrow(/Unknown client/);
    expect(Object.values(AG.readiness).every((v) => v === false)).toBe(true);
  });

  it.each([
    ['native', AG],
    ['cli', cli],
  ])('%s: the contract', (_name, adapter) => {
    expect(adapter.id).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(fs.existsSync(path.join(DIR, 'index.js'))).toBe(true);
    expect(Object.keys(adapter.capabilities).sort()).toEqual(CAPABILITIES);
    for (const k of CAPABILITIES) expect(typeof adapter.capabilities[k]).toBe('boolean');
    for (const f of FUNCTIONS) expect(typeof adapter[f]).toBe('function');

    const d = fixture();
    expect(d.client).toBe(adapter.id);
    expect(d.expects).toEqual([...MD.EXPECTS]);
    for (const k of ['task_id', 'track_id', 'role', 'branch', 'base_sha', 'prompt_file', 'effort']) expect(d).toHaveProperty(k);

    const x = adapter.dispatch(d);
    expect(x && typeof x).toBe('object');
    expect(adapter.fillEntry(d)).toMatchObject(MD.fillRecord(d));
    for (const line of [adapter.agentLabel(d), adapter.startLine(d), adapter.resumeLine(d)]) {
      expect(typeof line).toBe('string');
      expect(line.length).toBeGreaterThan(0);
    }
    expect(adapter.resumeLine(d)).toContain(d.track_id);
    expect(adapter.sameTurnBlock([])).toEqual([]);
    expect(adapter.sameTurnBlock([x]).length).toBeGreaterThan(0);
    const a = adapter.missionAddendum({});
    expect(Object.keys(a.template).length).toBeGreaterThan(0);
    expect(typeof a.reportOutside).toBe('string');
  });

  it('continueLine names the agent and carries the message as given (native only)', () => {
    const out = AG.continueLine({ agent: 'agent-x1', message: 'Fix round 1 for A: read brief.md' });
    expect(out).toContain('agent-x1');
    expect(out).toContain('Fix round 1 for A: read brief.md');
    expect(out).not.toMatch(/\n/);
    expect(() => AG.continueLine({ agent: 'a\nb', message: 'x' })).toThrow(/single-line/);
    expect(cli.continueLine).toBeUndefined();
  });

  it('the mission addendum has the same template keys as the default client', () => {
    expect(Object.keys(AG.missionAddendum().template).sort()).toEqual(Object.keys(CL.clientFor().missionAddendum({}).template).sort());
  });

  it('capabilities claim no hook guard and no usage until they are wired and verified', () => {
    for (const adapter of [AG, cli]) {
      expect(adapter.capabilities.hooks).toBe(false);
      expect(adapter.capabilities.usage).toBe(false);
    }
    expect(AG.capabilities).toMatchObject({ sandbox: false, resume: true });
    expect(cli.capabilities).toMatchObject({ sandbox: true, resume: false });
    expect(() => AG.forExecution('shell')).toThrow(/native or cli/);
  });

  it('facts carry a source and a date', () => {
    expect(AG.facts.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof AG.facts.docs).toBe('string');
    expect(AG.facts.checkedAgainstHelp).toBeNull();
  });
});

describe('antigravity dispatch', () => {
  const d = fixture();

  it('native: roles map to models, workspace modes and write tools', () => {
    const track = AG.dispatch(d);
    expect(track.kind).toBe('antigravity.subagent');
    expect(track.tool).toBe('invoke_subagent');
    expect(track.subagent.Workspace).toBe('share');
    expect(track.requirements.enableWriteTools).toBe(true);
    expect(track.message).toContain(JSON.stringify(d.prompt_file));

    expect(AG.dispatch({ ...d, role: 'track-d', effort: 'high' }).model).toBe('pro');
    const reviewer = AG.dispatch({ ...d, role: 'reviewer-security' });
    expect(reviewer.model).toBe('pro');
    expect(reviewer.subagent.Workspace).toBe('inherit');
    expect(reviewer.requirements.enableWriteTools).toBe(false);
    expect(reviewer.message).toMatch(/read-only role/);
    expect(AG.dispatch({ ...d, role: 'triage' }).model).toBe('flash');
    expect(AG.dispatch({ ...d, model: 'flash_lite' }).model).toBe('flash_lite');
    expect(AG.dispatch({ ...d, model: 'gpt-5' }).model).toBe('inherit');
    expect(() => AG.dispatch({ ...d, workspaceMode: 'everywhere' })).toThrow(/workspaceMode/);
  });

  it('cli: an argument list with --sandbox and stream-json, no shell, and refuses unsafe input', () => {
    const cli = AG.forExecution('cli');
    const x = cli.dispatch(d);
    expect(x.kind).toBe('antigravity.cli');
    expect(x.command).toBe('agy');
    expect(x.shell).toBe(false);
    for (const a of ['--sandbox', 'stream-json', '-p']) expect(x.args).toContain(a);
    expect(() => cli.dispatch({ ...d, sandbox: false })).toThrow(/sandbox/);
    expect(() => cli.dispatch({ ...d, attempt_id: null })).toThrow(/attempt_id/);
  });

  it('cli refuses a relative worktree or mission file; any form refuses an unsafe id or another client', () => {
    const cli = AG.forExecution('cli');
    expect(() => cli.dispatch({ ...d, worktree: 'relative/path' })).toThrow(/absolute/);
    expect(() => cli.dispatch({ ...d, prompt_file: 'p.md' })).toThrow(/absolute/);
    expect(() => AG.dispatch({ ...d, track_id: '../escape' })).toThrow(/track_id/);
    expect(() => AG.dispatch({ ...d, client: 'claude' })).toThrow(/Antigravity descriptor/);
    expect(() => AG.dispatch({ ...d, worktree: 'a\nb' })).toThrow(/one-line/);
  });

  it('an unknown role throws; only writing roles get write tools and the share workspace (security L1)', () => {
    expect(() => AG.dispatch({ ...d, role: 'helper-x' })).toThrow(/Unknown Antigravity role/);
    expect(() => AG.forExecution('cli').dispatch({ ...d, role: 'owner' })).toThrow(/Unknown Antigravity role/);
    for (const role of ['track', 'track-d', 'researcher']) {
      const x = AG.dispatch({ ...d, role });
      expect(x.requirements.enableWriteTools).toBe(true);
      expect(x.subagent.Workspace).toBe('share');
    }
    expect(AG.dispatch({ ...d, role: 'ask' }).requirements.enableWriteTools).toBe(false);
  });

  it('cli takes the descriptor sandbox as a string (missionDescriptor types it so), and refuses a "none" word', () => {
    const cli = AG.forExecution('cli');
    expect(cli.dispatch({ ...d, sandbox: 'workspace-write' }).args).toContain('--sandbox');
    for (const sandbox of [undefined, null, '', 'none', 'off', 'false', false]) {
      expect(() => cli.dispatch({ ...d, sandbox })).toThrow(/sandbox/);
    }
  });
});

describe('antigravity dispatch on the descriptors the core builds (reviewer M1)', () => {
  // The same option sets cli/run.mjs passes to missionDescriptor() (start :383, fill :698, pick :828, resume :1294).
  const task = { id: 'AG9', class: 'K', branch: 'queue/AG9', migr_block: null };
  const scratch = path.resolve('/scratch');
  const cases: [string, object][] = [
    ['start', { client: 'antigravity', baseSha: null, attemptId: 'a1' }],
    ['fill', { client: 'antigravity', promptFile: path.join(scratch, 'prompt-AG9.md'), baseSha: 'abc', attemptId: 'a1', isNew: true, warning: false }],
    ['pick', { client: 'antigravity', worktree: '.claude/worktrees/queue-AG9', promptFile: '<scratch>/prompt-AG9.md', baseSha: null }],
    ['resume', { client: 'antigravity', trackId: 'AG9-r1', branch: 'queue/AG9', promptFile: path.join(scratch, 'prompt-AG9-r1.md'), baseSha: 'abc', attemptId: 'a2' }],
  ];

  it.each(cases)('%s: dispatch, the lines and the fill entry work, with the worktree pick names', (_name, o) => {
    const desc = MD.missionDescriptor(task, o);
    const x = AG.dispatch(desc);
    expect(x.cwd).toBe('.claude/worktrees/queue-AG9');
    expect(x.report).toMatch(new RegExp(`${desc.track_id}[\\\\/]track-result\\.md$`));
    expect(x.subagent.Workspace).toBe('share');
    expect(AG.startLine(desc)).toContain('invoke_subagent');
    expect(AG.resumeLine(desc)).toContain(desc.track_id);
    expect(AG.fillEntry(desc)).toMatchObject(MD.fillRecord(desc));
    expect(CL.clientFor().sameTurnBlock).toBeTypeOf('function');
    expect(AG.sameTurnBlock([x])).toHaveLength(1);
  });

  it('fill: the report sits next to the mission file, in <scratch>/<track>/track-result.md', () => {
    const desc = MD.missionDescriptor(task, cases[1][1]);
    expect(AG.dispatch(desc).report).toBe([scratch, 'AG9', 'track-result.md'].join(scratch.includes('\\') ? '\\' : '/'));
    expect(AG.dispatch(desc).message).toContain(JSON.stringify(desc.prompt_file));
  });
});

describe('antigravity stream-json reducer', () => {
  const run = (list: object[], id = 'a1') => list.reduce((s, ev) => events.reduce(s, events.parse(JSON.stringify(ev))), events.initial(id));

  it('a soft-deny is blocked even when the process exits 0', () => {
    const state = run([
      { type: 'init', conversation_id: 'c-99', cwd, permission_mode: 'default' },
      { type: 'step_update', conversation_id: 'c-99', soft_denied: true, reason: 'run_command requires user approval' },
      { type: 'result', status: 'ok', result: 'Could not run command' },
    ]);
    const done = events.finish(state, { exitCode: 0 });
    expect(done.state).toBe('blocked');
    expect(done.usage).toBeNull();
    expect(done.softDenied).toHaveLength(1);
  });

  it('a clean run completes; exit, signal and late events are reconciled', () => {
    const ok = run(
      [
        { type: 'init', conversation_id: 'c-100', cwd },
        { type: 'step_update', usage: { input_tokens: 100, output_tokens: 25, cached_input_tokens: 40 } },
        { type: 'result', status: 'ok', result: 'RESULT status=DONE' },
      ],
      'a2',
    );
    expect(ok.usage).toEqual({ input: 100, output: 25, cached: 40 });
    expect(events.finish(ok, { exitCode: 0 }).state).toBe('completed');
    expect(events.finish(ok, { exitCode: 1 }).state).toBe('failed');
    expect(events.finish(ok, { exitCode: 0, signal: 'SIGTERM' }).state).toBe('interrupted');
    expect(() => events.reduce(ok, { type: 'step_update' })).toThrow(/terminal/);
    expect(() => events.parseUsage({ input_tokens: 10, output_tokens: 1, cached_input_tokens: 20 })).toThrow(/Cached/);
  });

  it('an unknown result status fails, and an error event keeps a string error', () => {
    const odd = run([{ type: 'init' }, { type: 'result', status: 'cancelled' }]);
    expect(odd.state).toBe('failed');
    const err = run([{ type: 'init' }, { type: 'error', error: { code: 5 } }]);
    expect(err.state).toBe('failed');
    expect(typeof err.error).toBe('string');
    expect(events.finish(run([{ type: 'init' }]), { exitCode: 0 }).state).toBe('failed');
    expect(() => events.parse('[]')).toThrow(/Invalid/);
    expect(() => run([{ type: 'init' }, { type: 'init' }])).toThrow(/init/);
  });
});

describe('antigravity work kinds and tool paths', () => {
  it('callKind classifies bookkeeping, waits, reads and work', () => {
    expect(work.callKind({ name: 'update_focus', args: { focus: 'Testing' } })).toEqual({ kind: 'bookkeeping' });
    expect(work.callKind({ name: 'schedule', args: { DurationSeconds: 60 } })).toEqual({ kind: 'wait' });
    expect(work.callKind({ name: 'manage_task', args: { Action: 'status', TaskId: 't1' } })).toEqual({ kind: 'wait' });
    expect(work.callKind({ name: 'run_command', args: { CommandLine: 'Start-Sleep -Seconds 5' } })).toEqual({ kind: 'wait' });
    const r = work.callKind({ name: 'read_file', args: { Path: '/a.js', StartLine: 1 } });
    expect(r.kind).toBe('read');
    expect(r.key.startsWith('read_file:')).toBe(true);
    const ro = work.callKind({ name: 'run_command', args: { CommandLine: 'git status' } }, { readOnlyBash: turnTools.readOnlyBash });
    expect(ro.kind).toBe('read');
    expect(work.callKind({ name: 'write_file', args: { Path: '/a.js' } })).toEqual({ kind: 'work' });
  });

  it('targets resolves relative paths, keeps outside paths for the policy, and refuses a write without a target', () => {
    expect(targets('write_file', { Path: 'src/app.js' }, cwd)).toEqual([path.resolve(cwd, 'src/app.js')]);
    expect(targets('replace_file_content', { TargetFile: '../outside.json' }, cwd)).toEqual([path.resolve(cwd, '../outside.json')]);
    expect(targets('run_command', { CommandLine: 'ls' }, cwd)).toEqual([]);
    expect(() => targets('edit_file', {}, cwd)).toThrow(/Missing target path/);
    expect(() => targets('write_file', { Path: 42 }, cwd)).toThrow(/non-empty string/);
    expect(() => targets('write_file', { Path: 'a' }, 'relative')).toThrow(/absolute/);
  });

  it('refuses paths Windows would read as another file (security M2)', () => {
    for (const p of [' C:\\repo\\.queue\\queue.json', 'CLAUDE.md ', 'x.txt.', 'a.txt:stream', 'dir. /a.js', 'a\nb']) {
      expect(() => targets('write_file', { Path: p }, cwd), p).toThrow(/refused|line breaks/);
      expect(() => targets('read_file', { Path: p }, cwd), p).toThrow(/refused|line breaks/);
    }
    expect(targets('write_file', { Path: 'C:\\repo\\a.js' }, cwd)).toHaveLength(1);
    expect(targets('write_file', { Path: '../up/./a.js' }, cwd)).toEqual([path.resolve(cwd, '../up/a.js')]);
  });
});

describe('antigravity setup plan (data only)', () => {
  const abs = (p: string) => path.resolve('/opt/ravenseat', p);

  it('hooks.json in the named-group form, every handler with a timeout', () => {
    const hookPlan = buildHookPlan({ node: abs('node'), bridge: abs('bridge.cjs'), policy: abs('policy.cjs') });
    expect(hookPlan.installed).toBe(false);
    expect(hookPlan.targetFile).toBe('hooks.json');
    const group = hookPlan.hooksJson['ravenseat-guards'];
    expect(typeof group.PreToolUse[0].matcher).toBe('string');
    expect(Array.isArray(group.PreToolUse[0].hooks)).toBe(true);
    expect(group.PostToolUse[0].matcher).toBe('*');
    // Every tool reaches the PreToolUse hook, MCP and unknown ones included (security M3).
    expect(group.PreToolUse[0].matcher).toBe('*');
    for (const ev of ['SessionStart', 'PreInvocation', 'Stop']) {
      expect(group[ev][0].type).toBe('command');
      expect(group[ev][0].timeout).toBe(10);
    }
    expect(() => buildHookPlan({ node: 'node', bridge: abs('b'), policy: abs('p') })).toThrow(/Absolute/);
    expect(() => buildHookPlan({ node: abs('n'), bridge: abs('b'), policy: abs('p'), timeout: 0 })).toThrow(/timeout/);
    expect(() => buildHookPlan({ node: 'C:\\a&b\\node.exe', bridge: abs('b'), policy: abs('p'), platform: 'win32' })).toThrow();
  });

  it('plugin plan with the version the caller gives, 13 skills and 14 agents', () => {
    const hookPlan = buildHookPlan({ node: abs('node'), bridge: abs('bridge.cjs'), policy: abs('policy.cjs') });
    const plan = buildPluginPlan({ hookPlan, version: '1.2.3', cliPath: abs('ravenseat.mjs') });
    expect(plan.installed).toBe(false);
    expect(plan.files['plugin.json']).toMatchObject({ name: 'ravenseat', version: '1.2.3' });
    expect(plan.files.skills).toHaveLength(13);
    expect(plan.files.agents).toHaveLength(14);
    expect(() => buildPluginPlan({ hookPlan, cliPath: abs('ravenseat.mjs') })).toThrow(/version/);
    expect(() => buildPluginPlan({ hookPlan, version: '1.2.3', cliPath: 'ravenseat.mjs' })).toThrow(/cliPath/);
  });
});
