// =============================================================
// acpClient.test.ts: a client made from a description (lib/clients/acp/adapter.js), with OpenCode as the one that is there. The
// agent is the made-up one in tests/fixtures/clients/acp/fakeAgent.cjs, as a child process that is none. Temp folders only.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'lib');
const load = (f: string) => require(path.join(LIB, f)) as any;
const { acpClient, readEvent, modelOf } = load('clients/acp/adapter.js');
const { acpLines } = load('clients/acp/transport.js');
const CL = load('clients/index.js');
const CR = load('clientRunner.js');
const RS = load('reviewerStart.js');
const RT = load('routeTable.js');
const CLN = load('clientLaunch.js');
const AR = load('advReview.js');
const TF = load('taskFields.js');
const CP = load('clientPresence.js');
const SCR = load('scratchRoots.js');
const { fakeChild } = require(path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients', 'acp', 'fakeAgent.cjs')) as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});
const temp = () => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-acp-')));
  temps.push(d);
  return d;
};

const opencode = CL.clientFor('opencode');
/** The registry with Claude Code leading, whatever runs these tests. */
const clients = { ...CL, currentHost: () => 'claude' };
const PROGRAM = { command: 'fake', pre: [] };
const RESULT = 'RESULT status=DONE branch=queue/T1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';
const say = (text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
const select = (id: string, category: string, currentValue: string, ...values: string[]) => ({ id, type: 'select', category, currentValue, options: values.map((value) => ({ value })) });
const MODEL = select('model', 'model', 'acme/small', 'acme/small', 'acme/big');
const EFFORT = select('effort', 'thought_level', 'max', 'low', 'medium', 'high', 'max');
/** What the agent was asked to set, in order. */
const asked = (child: any) => child.seen.filter((m: any) => m.method === 'session/set_config_option').map((m: any) => [m.params.configId, m.params.value]);
const methods = (child: any) => child.seen.map((m: any) => m.method);

function fake(script: object) {
  const at: { child?: any; o?: any } = {};
  const transport = (o: any) => acpLines({ ...(at.o = o), platform: 'linux', closeMs: 5, spawn: () => (at.child = fakeChild(script)), killTree: () => at.child.die(null, 'SIGKILL') });
  return { at, transport };
}

/** One builder run, of OpenCode when no other adapter is given, with the start file as the launcher writes it. */
async function build(script: object, extra: object = {}, adapter: any = opencode) {
  const dir = temp();
  const report = path.join(dir, 'T1', 'a1', 'track-result.md');
  for (const d of [path.dirname(report), path.join(dir, 'wt')]) fs.mkdirSync(d, { recursive: true });
  const payload = {
    schema: 'ravenseat.launch.v1', mode: 'local', role: 'track', task_id: 'T1', track_id: 'T1', attempt_id: 'a1', client: adapter.id, class: 'K', delivery: 'code',
    model: null, effort: 'medium', branch: 'queue/T1', base_branch: 'main', root: dir, worktree: path.join(dir, 'wt'), prompt_file: path.join(dir, 'prompt-T1.md'), report_file: report, scratchpad: dir, ...extra,
  };
  fs.writeFileSync(payload.prompt_file, 'THE MISSION TEXT');
  const { at, transport } = fake(script);
  const record = await CR.runBuilder(payload, { adapter, program: PROGRAM, transport, limitMs: 60_000, pollMs: 5, commitWork: () => 0, uncommitted: () => false, tipOf: () => 'a'.repeat(40), newCommits: () => 1 });
  return { record, child: at.child, o: at.o };
}

/** One helper of OpenCode, started as receive and triage do it. */
async function help(script: object, { role = 'reviewer', review = true, cfg = {} as object, routes }: { role?: string; review?: boolean; cfg?: object; routes?: object } = {}) {
  const dir = temp();
  const prompt = path.join(dir, `${review ? 'reviewer' : 'triage'}-${role}.md`);
  fs.writeFileSync(prompt, 'Read it.\n');
  let file = '';
  const spawnRunner = (f: string) => {
    file = f;
    const run = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.writeFileSync(run.state_file, JSON.stringify({ run: run.run }));
    return { pid: 0 };
  };
  const started = RS.startHelpers([{ role, prompt, message: 'Read it.', routes }], { root: dir, cfg, review }, { clients, spawnRunner, findProgram: () => PROGRAM });
  if (!file) return { started };
  const { at, transport } = fake(script);
  const state = await RS.runHelper(file, { clients, program: PROGRAM, transport });
  return { started, state, child: at.child, o: at.o, run: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

describe('acceptance 1: chosen with a model and an effort, the agent gets both', () => {
  const both = { config: [MODEL, EFFORT], turn: [say(`Done.\n${RESULT}`)] };

  it('a task that names it', async () => {
    const task = { id: 'T1', class: 'K', status: 'waiting', client: 'opencode', model: 'acme/big', effort: 'high' };
    const route = RT.modelFor(task, { cfg: {}, clients });
    expect(route).toMatchObject({ model: 'acme/big', effort: 'high' });
    const { record, child, o } = await build(both, { model: route.model, effort: route.effort });
    expect(asked(child)).toEqual([['model', 'acme/big'], ['effort', 'high']]);
    expect(record).toMatchObject({ outcome: 'done', client: 'opencode', model: 'acme/big', effort: 'high', report_status: 'DONE' });
    expect(o.args).toEqual(['acp']);
    const prompt = child.seen.find((m: any) => m.method === 'session/prompt').params.prompt[0].text;
    expect(prompt).toContain('THE MISSION TEXT');
    expect(prompt).toContain('attempt=a1');
  });

  it('a class, through the setting for the kind of work', async () => {
    const task = { id: 'T1', class: 'D', status: 'waiting', effort: 'high' };
    const cfg = { clientRoutes: { build: { client: 'opencode', model: 'acme/big' } } };
    expect(TF.clientChoice(task, { cfg, clients })).toMatchObject({ client: 'opencode', by: 'route', problem: null });
    const { model, effort } = RT.modelFor(task, { cfg, clients });
    expect(asked((await build(both, { class: 'D', model, effort })).child)).toEqual([['model', 'acme/big'], ['effort', 'high']]);
    const d = { task_id: 'T1', class: 'D', client: 'opencode', role: 'track', attempt_id: 'a1', routed: true };
    expect(CLN.plan([d], cfg, { clients }).launch).toMatchObject([{ client: 'opencode' }]);
  });

  it.each([
    ['a reviewer role', { role: 'reviewer-security', cfg: { clientRoutes: { 'reviewer-security': { client: 'opencode', model: 'acme/big' } } } }],
    ['one task\'s reviewer', { role: 'reviewer', routes: { reviewer: { client: 'opencode', model: 'acme/big' } } }],
    ['triage', { role: 'triage', review: false, cfg: { clientRoutes: { triage: { client: 'opencode', model: 'acme/big' } } } }],
  ])('%s', async (_name, how) => {
    const { started, state, child, run } = await help({ config: [MODEL, EFFORT], turn: [say('FINDINGS H=0 M=0 L=0')] }, how);
    expect(started.runs).toMatchObject([{ client: 'opencode', why: null, fullAccess: true }]);
    expect(state).toMatchObject({ outcome: 'done', model: 'acme/big', effort: run.effort });
    expect(['low', 'medium', 'high']).toContain(run.effort); // the one its role file has
    expect(asked(child)).toEqual([['model', 'acme/big'], ['effort', run.effort]]);
  });

  it('an effort chosen on the route comes before the one in the role file', async () => {
    const at = { client: 'opencode', model: 'acme/big', effort: 'max' };
    for (const [role, review, cfg] of [['reviewer-security', true, { clientRoutes: { 'reviewer-security': at } }], ['triage', false, { clientRoutes: { triage: at } }]] as const) {
      const { child } = await help({ config: [MODEL, { ...EFFORT, currentValue: 'low' }], turn: [say('FINDINGS H=0 M=0 L=0')] }, { role, review, cfg });
      expect(asked(child), role).toEqual([['model', 'acme/big'], ['effort', 'max']]);
    }
    expect(RT.modelFor({ id: 'T1', class: 'D', status: 'waiting' }, { cfg: { clientRoutes: { build: at } }, clients })).toMatchObject({ model: 'acme/big', effort: 'max' });
  });

  it('a model named by its provider, also one of Anthropic, reaches it; Codex and Antigravity refuse one', () => {
    const model = 'anthropic/claude-x';
    const save = (client: string, name: string) => RT.changeText('{}', { kind: 'review', client, model: name }, { cfg: {}, host: 'claude', refusals: {}, clients });
    const of = (task: object, cfg = {}) => RT.modelFor({ id: 'T1', class: 'K', status: 'waiting', ...task }, { cfg, clients }).model;
    for (const [client, got] of [['opencode', model], ['codex', null], ['antigravity', null]] as const) {
      expect([of({ client, model }), of({}, { clientRoutes: { build: { client, model } } })], client).toEqual([got, got]);
      const saved = save(client, model);
      expect(saved.error ?? JSON.parse(saved.text), client).toEqual(got ? { clientRoutes: { review: { client, model } } } : expect.stringContaining('does not take the model "anthropic/claude-x"'));
    }
    // A bare name is Claude Code's own, and one written for no client in particular is not sent on.
    expect(save('opencode', 'opus').error).toContain('belongs to another client');
    expect(of({ model }, { clientRoutes: { build: 'opencode' } })).toBeNull();
  });

  it('an effort the agent has no choice of is left out, and the run goes on', async () => {
    const { record, child } = await build({ config: [MODEL], turn: [say(RESULT)] }, { model: 'acme/big', effort: 'high' });
    expect(asked(child)).toEqual([['model', 'acme/big']]);
    expect(record).toMatchObject({ outcome: 'done', model: 'acme/big', effort: null });
  });

  it('a helper\'s edit is refused, a builder\'s is allowed', async () => {
    const ask = { toolCall: { toolCallId: 't1', kind: 'edit' }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] };
    const chosen = (child: any) => child.seen.find((m: any) => m.result?.outcome).result.outcome.optionId;
    const cfg = { clientRoutes: { review: 'opencode' } };
    expect(chosen((await help({ turn: [{ ask }, say('FINDINGS H=0 M=0 L=0')] }, { cfg })).child)).toBe('no');
    expect(chosen((await build({ turn: [{ ask }, say(RESULT)] })).child)).toBe('yes');
  });

  it('the agent goes over to a model with no choice of effort: the review does not record the one it had', async () => {
    const update = { sessionUpdate: 'config_option_update', configOptions: [MODEL] };
    const { state } = await help({ config: [MODEL, EFFORT], turn: [{ update }, say('FINDINGS H=0 M=0 L=0')] }, { cfg: { clientRoutes: { review: 'opencode' } } });
    expect(state).toMatchObject({ outcome: 'done', effort: null });
  });
});

describe('Grok, a second description', () => {
  const grok = CL.clientFor('grok');
  const KEY = { XAI_API_KEY: 'fake-key' };
  /** Its adapter in an environment of ours, so a key on the machine that runs the tests does not count. */
  const inEnv = (env: object) => Object.create(grok, { builder: { value: { ...grok.builder, command: (p: object) => grok.builder.command(p, env) } } });
  const config = [select('model', 'model', 'grok-a', 'grok-a', 'grok-b'), select('reasoning_effort', 'thought_level', 'low', 'low', 'high')];
  const signIns = (child: any) => child.seen.filter((m: any) => m.method === 'authenticate').map((m: any) => m.params);

  it.each([
    ['the key when there is one', KEY, 'xai.api_key'],
    ['the sign-in that is there when there is no key', {}, 'cached_token'],
    ['the same when the key is empty', { XAI_API_KEY: '' }, 'cached_token'],
  ])('a task runs with full access, its model and its effort, and signs in with %s', async (_name, env, methodId) => {
    const task = { id: 'T1', class: 'K', status: 'waiting', client: 'grok', model: 'grok-b', effort: 'high' };
    const { model, effort } = RT.modelFor(task, { cfg: {}, clients });
    const { record, child, o } = await build({ needsAuth: true, config, turn: [say(`Done.\n${RESULT}`)] }, { model, effort }, inEnv(env));
    expect(record).toMatchObject({ outcome: 'done', client: 'grok', model: 'grok-b', effort: 'high' });
    expect(o.args).toEqual(['--no-auto-update', 'agent', '--always-approve', 'stdio']);
    expect(signIns(child)).toEqual([{ methodId, _meta: { headless: true } }]);
    expect(asked(child)).toEqual([['model', 'grok-b'], ['reasoning_effort', 'high']]);
    expect(JSON.stringify([child.seen, record])).not.toContain(KEY.XAI_API_KEY);
  });

  it('a review runs without the switch that approves everything, and its edit is refused', async () => {
    const ask = { toolCall: { toolCallId: 't1', kind: 'edit' }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] };
    const { state, child, o } = await help({ needsAuth: true, config, turn: [{ ask }, say('FINDINGS H=0 M=0 L=0')] }, { cfg: { clientRoutes: { review: { client: 'grok', model: 'grok-b' } } } });
    expect(state).toMatchObject({ outcome: 'done', model: 'grok-b' });
    expect(o.args).toEqual(['--no-auto-update', 'agent', 'stdio']);
    expect(signIns(child)).toMatchObject([{ _meta: { headless: true } }]);
    expect(child.seen.find((m: any) => m.result?.outcome).result.outcome.optionId).toBe('no');
    const p = { role: 'r', instructions: 'i', input: 't' };
    expect([grok.helper.command(p, KEY), grok.helper.command(p, {})].map((c) => c.auth.methodId)).toEqual(['xai.api_key', 'cached_token']);
  });

  it('no sign-in on the machine: the run says so', async () => {
    const { record } = await build({ needsAuth: true, authenticate: { error: { code: -32603, message: 'no cached token' } } }, {}, inEnv({}));
    expect(record).toMatchObject({ done: false, outcome: 'not-signed-in' });
    expect(record.error_tail).toMatch(/the sign-in cached_token failed: no cached token/);
  });

  it('an npm install on Windows is started with node', () => {
    const dir = temp();
    const file = path.join(dir, 'node_modules', '@xai-official', 'grok', 'bin', 'grok');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const f of [file, path.join(dir, 'grok.cmd')]) fs.writeFileSync(f, '');
    expect(AR.findProgram('grok', { script: grok.builder.script, platform: 'win32', env: { PATH: dir } })).toEqual({ command: process.execPath, pre: [file] });
  });

  it('acceptance 3: its folder stops a merge and is not given to a reader of issues', () => {
    expect(load('mergeGuard.js').AGENT_STEER).toContain('.grok/');
    expect(load('queueConfig.js').STANDARD.protectedPaths).toContain('.grok/');
    const row = (f: string) => `100644 blob ${'b'.repeat(40)} ${'10'.padStart(7)}\t${f}\0`;
    expect(load('issueCheck.js').readableFiles(['src/a.js', '.grok/config.toml'].map(row).join(''), {})).toEqual(['src/a.js']);
    expect(grok.builder.settings).toEqual(['.grok']);
  });
});

describe('acceptance 3: never without a choice by the user', () => {
  it('no task, reviewer or triage goes to it by default, and a task that names it waits for a hand run', async () => {
    for (const cls of ['K', 'D', 'D+', 'U']) expect(TF.clientChoice({ id: 'T1', class: cls, status: 'waiting' }, { cfg: {}, clients }).client).toBeNull();
    for (const review of [true, false]) expect((await help({}, { review })).started).toBeNull();
    expect(CLN.launchable({ client: 'opencode', class: 'K' }, {}, { clients })).toMatchObject({ ok: false, why: 'clients.opencode.autoLaunch is off' });
    expect(CLN.launchable({ client: 'opencode', class: 'K' }, { clients: { opencode: { autoLaunch: true } } }, { clients }).ok).toBe(true);
  });

  it('it does the external review only when named (acpAdvReview.test.ts)', () => {
    expect(AR.chooseAgents(['opencode'], clients)).toMatchObject({ agents: ['opencode'], refused: [] });
    for (const id of ['opencode', 'grok']) expect(CL.clientFor(id).reviewOnlyNamed, id).toBe(true);
  });

  it('it cannot lead a queue', () => {
    expect(CL.execution('opencode').host).toBe(false);
  });
});

describe('acceptance 4: one plain reason', () => {
  const failures: [string, object, string, RegExp][] = [
    ['not signed in, as the protocol says it', { needsAuth: true }, 'not-signed-in', /the agent needs a sign-in, and Ravenseat chooses none for you/],
    ['not signed in, as its provider says it', { promptError: { code: -32603, message: 'Internal error', data: { message: '401 Unauthorized: invalid API key' } } }, 'not-signed-in', /401/],
    ['unknown model', { config: [MODEL] }, 'no-model', /does not offer the model acme\/none\. It offers: acme\/small, acme\/big/],
    ['quota', { config: [select('model', 'model', 'acme/none', 'acme/none')], promptError: { code: -32603, message: 'You have reached your usage limit' } }, 'quota', /usage limit/],
  ];

  it.each(failures)('a task: %s', async (_name, script, outcome, text) => {
    const { record, child } = await build(script, { model: outcome === 'no-model' || outcome === 'quota' ? 'acme/none' : null });
    expect(record).toMatchObject({ done: false, outcome, detail: CR.OUTCOMES[outcome] });
    expect(record.error_tail).toMatch(text);
    if (outcome === 'no-model') expect(methods(child)).not.toContain('session/prompt');
  });

  it.each(failures)('a review: %s', async (_name, script, outcome, text) => {
    const { state } = await help(script, { cfg: { clientRoutes: { review: outcome === 'no-model' || outcome === 'quota' ? { client: 'opencode', model: 'acme/none' } : 'opencode' } } });
    expect(state.outcome).toBe(outcome);
    expect(state.error_tail).toMatch(text);
  });

  it('an error that says nothing of the kind stays "unfinished", and a run that went well gets no word', () => {
    const end = (e: object) => readEvent({ type: 'end', skipped: 0, ...e });
    expect(end({ error: 'the disk is full', failure: 'unfinished' }).failure).toBe('unfinished');
    expect(end({ error: 'the agent offers no choice of effort', failure: 'unfinished', about: 'effort' }).failure).toBe('unfinished');
    expect(end({ stopReason: 'end_turn', text: 'About the quota: 429' })).toMatchObject({ success: true });
  });

  it('not installed: how to install it; an npm install without its program: that it cannot be started', () => {
    const dir = temp();
    // PATHEXT in lower case: the look-up is case-sensitive when this runs on Linux.
    const at = (platform: string) => ({ platform, env: { PATH: dir, PATHEXT: '.exe;.cmd' } });
    expect(opencode.notFound(at('win32'))).toBe('opencode is not installed (no opencode to start on PATH); install it with npm install -g @opencode/cli');
    fs.writeFileSync(path.join(dir, 'opencode.cmd'), '');
    expect(opencode.notFound(at('win32'))).toBe('opencode is on PATH, but Ravenseat cannot start it: there is no opencode.exe beside it, and the file it runs (node_modules/@opencode/cli/bin/opencode.exe) was not found');
    // What the npm package has there is a program on every platform, so node does not run it.
    const program = path.join(dir, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, '');
    expect(AR.findProgram('opencode', { script: opencode.builder.script, ...at('win32') })).toEqual({ command: program, pre: [] });
    expect(opencode.sandboxFault(at('win32'))).toBeNull();
  });
});

describe('doctor and the board', () => {
  const tasks = [{ id: 'T1', status: 'waiting', client: 'opencode' }];

  it('never says it is signed in, and names the command that signs in', async () => {
    const rows = await CP.signInRows(tasks, {}, { clients, host: 'claude' });
    const row = rows.find((r: any) => r.message.includes('OpenCode'));
    expect(row).toMatchObject({ status: 'INFO', message: expect.stringMatching(/^cannot tell if OpenCode is signed in: /), fix: expect.stringContaining('opencode auth login') });
  });
});

describe('setup', () => {
  it('has nothing to set up for it: one line, and nothing is written', async () => {
    const { clientSetup } = (await import('../../../../plugin/scripts/orchestrator/setup.mjs' as string)) as any;
    const dir = temp();
    const said: string[] = [];
    expect(clientSetup({ args: ['--client', 'opencode', '--apply'], projectRoot: dir, dataFolder: 'data', out: (l: string) => said.push(l), err: (l: string) => said.push(l) })).toBe(0);
    expect(said).toEqual([expect.stringMatching(/^OpenCode needs no setup, and it cannot lead the queue\./)]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('the line for a hand run is a ravenseat command', () => {
  const at = '2026-12-30T10:00:00.000Z';
  const picked = (dir: string, more: object = {}) => ({
    id: 'T1', class: 'K', status: 'picked', picked_by: 'me', client: 'opencode', branch: 'queue/T1', scratchpad: dir, model: 'acme/big',
    attempts: [{ id: 'a1', state: 'reserved', round: 0, reserved: at, base_sha: 'abc1234', artifacts: { report: path.join(dir, 'T1', 'a1', 'track-result.md') } }], ...more,
  });
  const take = (t: object, cfg = {}) => CLN.takePrepared(t, 'a1', { now: at, cfg, clients });

  it('it names the attempt, and that command starts the run once', () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'prompt-T1.md'), 'x');
    const t: any = picked(dir);
    expect(opencode.dispatch({ task_id: 'T1', track_id: 'T1', attempt_id: 'a1', prompt_file: path.join(dir, 'prompt-T1.md') }).line).toBe('ravenseat start T1 --run a1');
    expect(take(t)).toMatchObject({ prepared: { reason: 'start', rollback: true, d: { client: 'opencode', task_id: 'T1', attempt_id: 'a1', model: 'acme/big', base_sha: 'abc1234', routed: true } } });
    expect(t).toMatchObject({ status: 'running', started: at });
    expect(t).not.toHaveProperty('picked_by');
    expect(take(t).said).toContain('was started before');
  });

  it('a later round starts from its own mission file, and a failed start does not put the task back', () => {
    const dir = temp();
    fs.writeFileSync(path.join(dir, 'prompt-T1-r2.md'), 'x');
    const t: any = picked(dir, { status: 'review' });
    t.attempts[0].round = 2;
    expect(take(t)).toMatchObject({ prepared: { rollback: false, d: { track_id: 'T1-r2', prompt_file: path.join(dir, 'prompt-T1-r2.md') } } });
  });

  it('a later round made with another scratchpad than the saved one starts from the mission file there', () => {
    const [saved, other] = [temp(), temp()];
    const round = (more: object) => {
      const t: any = picked(saved, { status: 'review', ...more });
      Object.assign(t.attempts[0], { round: 2, work_root: other });
      return t;
    };
    // An older text of the same round in the saved scratchpad is not taken for it.
    fs.writeFileSync(path.join(saved, 'prompt-T1-r2.md'), 'old');
    expect(take(round({})).error).toContain(path.join(other, 'prompt-T1-r2.md'));
    fs.writeFileSync(path.join(other, 'prompt-T1-r2.md'), 'x');
    for (const more of [{}, { scratchpad: undefined }]) expect(take(round(more))).toMatchObject({ prepared: { d: { prompt_file: path.join(other, 'prompt-T1-r2.md') } } });
  });

  it('with the default scratchpad the mission file is in the data folder, not in the temp work folder', () => {
    const file = path.join(SCR.defaultScratch(load('queueConfig.js').dataFolder()), 'prompt-T1.md');
    const t: any = picked(temp());
    t.attempts[0].work_root = path.join(os.tmpdir(), 'queue-track', 'p-12345678');
    expect(take(t).error).toBe(`T1 a1 cannot be started: its mission file ${file} is not there`);
  });

  it('what cannot start says why and changes nothing', () => {
    const dir = temp();
    const t: any = picked(dir);
    const before = structuredClone(t);
    expect(take(t).error).toContain('its mission file');
    expect(t).toEqual(before);
    // Codex has a line of its own for a hand run, so nothing is prepared for it here.
    expect(take({ ...t, client: 'codex' }).error).toContain('is not prepared');
  });
});

describe('the description', () => {
  it.each(['opencode', 'grok'])('acceptance 2: the folder of %s is one file with one call', (id) => {
    const dir = path.join(LIB, 'clients', id);
    expect(fs.readdirSync(dir)).toEqual(['index.js']);
    const code = fs.readFileSync(path.join(dir, 'index.js'), 'utf8').replace(/^\/\/.*$/gm, '').trim();
    expect(code).toMatch(/^'use strict';\s+module\.exports = require\('\.\.\/acp\/adapter\.js'\)\.acpClient\(\{[^()]*\}\);$/);
  });

  it('a sign-in is sent only when the description names one', () => {
    const p = { prompt_file: path.join(temp(), 'p.md'), track_id: 'T1', task_id: 'T1' };
    fs.writeFileSync(p.prompt_file, 'x');
    expect(opencode.builder.command(p).auth).toBeNull();
    const named = acpClient({ id: 'opencode', args: ['acp'], auth: { methodId: 'mine' } });
    expect(named.builder.command(p)).toMatchObject({ auth: { methodId: 'mine' }, access: 'full' });
    expect(named.helper.command({ role: 'r', instructions: 'i', input: 't' })).toMatchObject({ auth: { methodId: 'mine' }, access: 'read-only' });
  });

  it('which model is asked for: any text but Claude Code\'s own short names', () => {
    expect(['acme/big', 'anthropic/claude-x', ' big ', 'opus', 'claude-x', 'inherit', '', null].map(modelOf)).toEqual(['acme/big', 'anthropic/claude-x', 'big', null, null, null, null, null]);
  });
});
