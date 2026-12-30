// =============================================================
// clientRunner.test.ts: the detached builder runner (lib/clientRunner.js) without any process: a fake transport and a fake
// git answer, and files in a temp folder. The runner as real processes is in __tests__/clientRunner.e2e.test.ts. No model call.
// =============================================================
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRunner.js') as any;
const CLAUDE = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/index.js') as any;
const CODEX = require('../../../../plugin/scripts/orchestrator/lib/clients/codex/index.js') as any;
const ANTIGRAVITY = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/index.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

const RESULT = 'RESULT status=DONE branch=queue/T1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-';
const OK = { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.5, usage: { output_tokens: 7 }, session_id: 's-1' };
/** The session's first row, with the track agent in both spellings (a plugin install has the prefix). */
const INIT = { type: 'system', subtype: 'init', agents: ['general-purpose', 'track', 'ravenseat:track'] };
const TURN = { type: 'assistant', message: { content: [] } };

function setup(extra: object = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-runner-')));
  temps.push(dir);
  const report = path.join(dir, 'T1', 'a1', 'track-result.md');
  for (const d of [path.dirname(report), path.join(dir, 'repo'), path.join(dir, 'wt')]) fs.mkdirSync(d, { recursive: true });
  const payload = {
    schema: 'ravenseat.launch.v1', mode: 'local', role: 'track', task_id: 'T1', track_id: 'T1', attempt_id: 'a1', client: 'claude', class: 'K',
    delivery: 'code', model: null, effort: 'medium', branch: 'queue/T1', base_branch: 'main', root: path.join(dir, 'repo'),
    worktree: path.join(dir, 'wt'), prompt_file: path.join(dir, 'prompt-T1.md'), report_file: report, scratchpad: dir, ...extra,
  };
  return { dir, report, payload, files: CR.runFiles(report, 'a1') };
}

type Script = { events?: object[]; code?: number | null; signal?: string | null; error?: string; report?: string; hang?: boolean; stderr?: string };

/** Runs one fake builder: the transport plays `s`, git answers `commits` new commits and `ahead` commits ahead of the base. */
async function run(s: Script, { payload = setup().payload, commits = 1 as number | null, ahead = commits, limitMs = 60_000, adapter = CLAUDE, commitWork = (() => 0) as () => number | null, uncommitted = (() => false) as () => boolean | null } = {}) {
  let stops = 0;
  let end: (r: object) => void = () => {};
  let played: Promise<void> = Promise.resolve();
  const transport = (t: any) => ({
    async start({ input }: { input: string }) {
      // Antigravity reads nothing on stdin: its prompt is an argument.
      expect([input, ...(t.args ?? [])].join('\n')).toContain(payload.prompt_file);
      if (s.error) throw new Error(s.error);
      if (s.report !== undefined) fs.writeFileSync(payload.report_file, s.report);
      played = new Promise<void>((r) => setImmediate(() => {
        for (const e of s.events ?? []) t.onEvent(e);
        r();
      }));
      return 4711;
    },
    stop() {
      stops += 1;
      end({ code: null, signal: 'SIGKILL' });
    },
    permission: () => ({ allow: false }),
    ...(s.stderr === undefined ? {} : { errorText: () => s.stderr }),
    finish: () => (s.hang ? new Promise((r) => (end = r)) : played.then(() => ({ code: s.code === undefined ? 0 : s.code, signal: s.signal ?? null }))),
  });
  const record = await CR.runBuilder(payload, {
    adapter, program: { command: 'fake', pre: [] }, transport, limitMs, pollMs: 5, commitWork, uncommitted,
    tipOf: () => 'a'.repeat(40), newCommits: (x: { before: string; base: string }) => (x.before === x.base ? ahead : commits),
  });
  const files = CR.runFiles(payload.report_file, 'a1');
  const events = fs.readFileSync(files.events, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { record, events, files, stops: () => stops };
}

describe('the runner writes events, report and a finish file next to the report', () => {
  it('a fake builder run that commits and reports is done, with prompt sent and work done as separate events', async () => {
    const { record, events, files } = await run({ events: [{ ...INIT, session_id: 's-1', model: 'm-1' }, TURN, OK], report: `${RESULT}\n` });
    expect(record).toMatchObject({ schema: 'ravenseat.run.v1', task_id: 'T1', attempt_id: 'a1', done: true, outcome: 'done', exit_code: 0, commits: 1, session_id: 's-1', client: 'claude', model: 'm-1', cost_usd: 0.5, report_status: 'DONE' });
    expect(JSON.parse(fs.readFileSync(files.finish, 'utf8'))).toEqual(record);
    expect(path.dirname(files.finish)).toBe(path.dirname(record.report_file));
    const types = events.map((e) => e.type);
    expect(types.indexOf('prompt_sent')).toBeGreaterThan(-1);
    expect(types.indexOf('work_done')).toBeGreaterThan(types.indexOf('prompt_sent'));
  });

  it('what is not known is null in the record, never a guess', async () => {
    const { record } = await run({ events: [INIT, { type: 'result', subtype: 'success' }], report: `${RESULT}\n` });
    expect(record).toMatchObject({ provider: null, model: null, cost_usd: null, cost_includes_subagents: null, usage: null, session_id: null });
  });

  it('the events hold no message text of the client', async () => {
    const { files } = await run({ events: [INIT, { type: 'assistant', message: { content: [{ type: 'text', text: 'PRIVATE WORDS' }, { type: 'tool_use', name: 'Bash', input: { command: 'PRIVATE WORDS' } }] } }, OK], report: `${RESULT}\n` });
    const text = fs.readFileSync(files.events, 'utf8');
    expect(text).toContain('Bash');
    expect(text).not.toContain('PRIVATE WORDS');
  });
});

describe('reported as not done', () => {
  const done = { events: [INIT, OK], report: `${RESULT}\n` };
  it.each<[string, Script, object, string]>([
    ['a crash (exit code 3)', { ...done, code: 3 }, {}, 'crashed'],
    ['a crash (ended by a signal)', { ...done, code: null, signal: 'SIGSEGV' }, {}, 'crashed'],
    ['a missing report', { events: [INIT, OK] }, {}, 'no-report'],
    ['an empty report', { events: [INIT, OK], report: '' }, {}, 'no-report'],
    ['a report without a RESULT line', { events: [INIT, OK], report: 'I am done\n' }, {}, 'no-report'],
    ['exit code 0 without a commit', done, { commits: 0 }, 'no-commit'],
    ['commits that could not be counted', done, { commits: null }, 'unchecked'],
    ['a client that says it failed', { events: [INIT, { ...OK, is_error: true }], report: `${RESULT}\n` }, {}, 'client-error'],
    ['no result event at all', { events: [], report: `${RESULT}\n` }, {}, 'client-error'],
    ['a program that does not start', { error: 'ENOENT' }, {}, 'failed-start'],
    ['a PARTIAL report', { events: [INIT, OK], report: `${RESULT.replace('DONE', 'PARTIAL')}\n` }, {}, 'partial'],
  ])('%s', async (_name, script, o, outcome) => {
    const { record, events } = await run(script, o);
    expect(record).toMatchObject({ done: false, outcome });
    expect(events.at(-1)).toMatchObject({ type: 'run_finished', done: false, outcome });
  });

  it('a time-out: the run is stopped and not done, also with a good report on disk', async () => {
    const { record, stops } = await run({ ...done, hang: true }, { limitMs: 30 });
    expect(record).toMatchObject({ done: false, outcome: 'timed-out' });
    expect(stops()).toBe(1);
  });

  it('a stop request ends the run as stopped', async () => {
    const { payload, files } = setup();
    fs.writeFileSync(files.stop, '{}\n');
    const { record, stops } = await run({ ...done, hang: true }, { payload });
    expect(record).toMatchObject({ done: false, outcome: 'stopped' });
    expect(stops()).toBe(1);
  });

  it.each<[string, object[]]>([
    ['says it lacks the track agent', [{ ...INIT, agents: ['general-purpose'] }]],
    ['lists no agents and then works', [{ type: 'system', subtype: 'init' }, TURN]],
    ['lists agents that are not names and then works', [{ ...INIT, agents: [{ name: 'track' }] }, TURN]],
    ['works before its first row', [TURN, INIT]],
    ['says only that it succeeded', [OK]],
  ])('a session that %s is stopped: the guards could be off', async (_name, events) => {
    const { record, stops } = await run({ ...done, events, hang: true });
    expect(record).toMatchObject({ done: false, outcome: 'no-guards' });
    expect(stops()).toBe(1);
  });

  it('a client that fails names the setting for a sign-in through a variable', async () => {
    const { record } = await run({ ...done, events: [INIT, { ...OK, is_error: true }] });
    expect(record.detail).toContain('tracks.launchEnvPass');
  });

  it('a report from before the start does not count; a report task needs no commit', async () => {
    const old = setup();
    fs.writeFileSync(old.report, `${RESULT}\n`);
    expect((await run({ events: [INIT, OK] }, { payload: old.payload })).record).toMatchObject({ done: false, outcome: 'no-report' });
    const reading = setup({ class: 'U', delivery: 'report' });
    expect((await run(done, { payload: reading.payload, commits: 0 })).record).toMatchObject({ done: true, outcome: 'done' });
  });
});

describe('BUILDER-CRASH-1: a run that failed says why in its finish file', () => {
  const KEY = `fake-${'1a2b3c4d'.repeat(4)}`;
  const tailOf = async (s: Script) => {
    const { record, files } = await run(s);
    expect(JSON.parse(fs.readFileSync(files.finish, 'utf8')).error_tail).toBe(record.error_tail);
    return record.error_tail as string | null;
  };

  it('a crash leaves the client\'s own error and the end of its error output', async () => {
    const tail = await tailOf({ events: [INIT, { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in: run /login' }], stderr: 'old line\nfatal: no session\n', code: 1 });
    expect(tail).toBe('Not logged in: run /login\nold line\nfatal: no session');
    expect(await tailOf({ stderr: '\u001b[31mfatal\u001b[0m: boom', code: 3 })).toBe('fatal: boom');
  });

  it('secrets are taken out, also one the cut would have split', async () => {
    const tail = await tailOf({ events: [INIT, { type: 'result', subtype: 'error_during_execution', errors: [`bad API_KEY=${KEY}`] }], stderr: `token: ${KEY}\n`, code: 1 });
    expect(tail).toContain('bad API_KEY=[REDACTED');
    expect(tail).not.toContain(KEY.slice(5, 13));
    const split = await tailOf({ stderr: `API_KEY=${KEY}${' x'.repeat(490)}`, code: 1 });
    expect(split).not.toContain(KEY.slice(-8));
  });

  it('it is short, the end is kept, and a run that is done or said nothing has none', async () => {
    const tail = (await tailOf({ stderr: `first${'.'.repeat(50_000)}last`, code: 1 })) as string;
    expect(tail.length).toBeLessThanOrEqual(1024);
    expect(tail).toMatch(/last$/);
    expect(await tailOf({ events: [INIT, OK], report: `${RESULT}\n`, stderr: 'a warning' })).toBeNull();
    expect(await tailOf({ code: 1 })).toBeNull();
    expect(await tailOf({ error: 'ENOENT' })).toBe('ENOENT');
  });

  // reviewer-challenger#2:M2: Codex says why in an error or a turn.failed event, not on stderr.
  it.each<[string, object[], string | null]>([
    ['an error event and no end', [{ type: 'error', message: 'stream lost' }], 'stream lost'],
    ['a turn that failed after an error: the last one', [{ type: 'error', message: 'Reconnecting... 1/5' }, { type: 'turn.failed', error: { message: `refused API_KEY=${KEY}` } }], 'refused API_KEY=[REDACTED'],
    ['a turn that failed without a message: the one before', [{ type: 'error', message: 'stream lost' }, { type: 'turn.failed' }], 'stream lost'],
    ['an error it got over', [{ type: 'error', message: 'Reconnecting... 1/5' }, { type: 'item.completed', item: { type: 'agent_message', text: RESULT } }, { type: 'turn.completed' }], null],
  ])('codex, %s', async (_name, events, said) => {
    const { payload } = setup({ client: 'codex' });
    fs.writeFileSync(payload.prompt_file, `The mission in ${payload.prompt_file}\n`);
    const { record, files } = await run({ events: [{ type: 'thread.started', thread_id: 't-1' }, { type: 'turn.started' }, ...events], code: said === null ? 0 : 1 }, { payload, adapter: CODEX });
    expect(record.done).toBe(said === null);
    if (said === null) expect(record.error_tail).toBeNull();
    else expect(record.error_tail).toContain(said);
    expect(JSON.stringify(record)).not.toContain(KEY);
    expect(fs.readFileSync(files.events, 'utf8')).not.toMatch(/stream lost|refused|Reconnecting/);
  });

  // reviewer-challenger#3:L1: the turn ended well, so what it got over is not why the run is not done.
  it.each<[string, string, number]>([
    ['no-report', 'All done!', 1],
    ['no-commit', RESULT, 0],
    ['partial', RESULT.replace('DONE', 'PARTIAL'), 1],
  ])('codex, an error it got over is not the error text of a run that ends as %s', async (outcome, text, commits) => {
    const { payload } = setup({ client: 'codex' });
    fs.writeFileSync(payload.prompt_file, 'The mission\n');
    const events = [
      { type: 'thread.started', thread_id: 't-1' }, { type: 'turn.started' }, { type: 'error', message: 'Reconnecting... 1/5' },
      { type: 'item.completed', item: { type: 'agent_message', text } }, { type: 'turn.completed' },
    ];
    expect((await run({ events }, { payload, adapter: CODEX, commits })).record).toMatchObject({ outcome, error_tail: null });
    expect((await run({ events, stderr: 'a late word' }, { payload: setup({ client: 'codex', prompt_file: payload.prompt_file }).payload, adapter: CODEX, commits })).record.error_tail).toBe('a late word');
  });
});

describe('SELF-CORE-1: the runner asks the adapter', () => {
  /** A client that says how it ended and nothing about its session. */
  const other = (proves?: string[]) => ({
    id: 'other',
    builder: { program: 'other', ...(proves ? { proves } : {}), command: (p: any) => ({ args: [], input: p.prompt_file }), readEvent: (raw: any) => ({ log: { kind: 'x' }, ...raw }) },
  });
  const ok = { finished: true, success: true, work: true };

  it('a client that can give no proof is not stopped for it; one that names none is held to all of them', async () => {
    const script = { events: [ok], report: `${RESULT}\n` };
    expect((await run(script, { adapter: other([]) })).record).toMatchObject({ done: true, client: 'other' });
    for (const adapter of [other(), other(['guarded'])]) expect((await run({ ...script, hang: true }, { adapter })).record.outcome).toBe('no-guards');
    // What it does say still counts.
    expect((await run({ events: [{ ...ok, guarded: false }], report: `${RESULT}\n`, hang: true }, { adapter: other([]) })).record.outcome).toBe('no-guards');
  });

  it('acceptance 2: a Codex run that ends without a final message says so, with no hint about signing in', async () => {
    const { payload } = setup({ client: 'codex' });
    fs.writeFileSync(payload.prompt_file, 'The mission\n');
    const events = [{ type: 'thread.started', thread_id: 't-1' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 0 } }];
    const { record } = await run({ events }, { payload, adapter: CODEX });
    expect(record).toMatchObject({ done: false, outcome: 'no-final-message', detail: 'the client ended without a final message' });
    expect(record.detail).not.toContain('launchEnvPass');
  });

  it.each(['not-signed-in', 'quota', 'no-final-message', 'denied-tool'])('the reason the client gives is the outcome: %s, also with an exit code', async (failure) => {
    for (const code of [0, 1]) {
      const { record } = await run({ events: [{ finished: true, success: false, failure }], code, report: `${RESULT}\n` }, { adapter: other([]) });
      expect(record).toMatchObject({ done: false, outcome: failure, detail: CR.OUTCOMES[failure] });
    }
    expect((await run({ events: [{ finished: true, success: false, failure: 'its own words' }] }, { adapter: other([]) })).record.outcome).toBe('client-error');
  });

  it('SELF-AGY-1: an Antigravity run with a denied tool is not done, also with exit code 0, a commit and a DONE report; a clean one is', async () => {
    const end = (over: object = {}) => [
      { event: 'init', conversation_id: 'c-1', init: {} },
      { event: 'result', result: { conversation_id: 'c-1', status: 'SUCCESS', response: `Done.\n${RESULT}`, ...over } },
    ];
    const agy = (s: Script, commits: number) => run({ code: 0, ...s }, { payload: setup({ client: 'antigravity' }).payload, adapter: ANTIGRAVITY, commits });
    expect((await agy({ events: end() }, 1)).record).toMatchObject({ client: 'antigravity', done: true, outcome: 'done', report_status: 'DONE', session_id: 'c-1' });

    const denied = end({ denied_actions: [{ action: 'command', display_name: 'Bash' }] });
    for (const [commits, report] of [[0, undefined], [1, `${RESULT}\n`]] as const) {
      const { record } = await agy({ events: denied, report }, commits);
      expect(record, `${commits} commits`).toMatchObject({ done: false, outcome: 'denied-tool', exit_code: 0, commits });
      expect(record.detail).not.toContain('launchEnvPass');
    }
  });

  it('SELF-AGY-1: the line that a builder was launched adds what its adapter wants said there', () => {
    const { payload } = setup();
    expect(CR.placeFiles(payload, CODEX)).toBe('builder codex');
    const said = CR.placeFiles(payload, ANTIGRAVITY); // nothing is set up here; the rest is in antigravityWorktreeHooks.test.ts
    expect(said).toMatch(/^builder antigravity; its worktree gets no Ravenseat hooks/);
    expect(said.length).toBeLessThanOrEqual(200); // lib/trackLauncher.js cuts the rest
  });

  it('a final message with a RESULT line is the report when the client wrote none, and never replaces one it wrote', async () => {
    const say = (text: string) => ({ events: [{ ...ok, text }] });
    const a = setup();
    expect((await run(say(`Done.\n${RESULT}`), { payload: a.payload, adapter: other([]) })).record).toMatchObject({ done: true, report_status: 'DONE' });
    expect(fs.readFileSync(a.report, 'utf8')).toBe(`${RESULT}\n\nDone.\n`);
    const b = setup();
    expect((await run({ ...say(RESULT), report: `${RESULT.replace('DONE', 'PARTIAL')}\n` }, { payload: b.payload, adapter: other([]) })).record.outcome).toBe('partial');
    expect(fs.readFileSync(b.report, 'utf8')).toContain('PARTIAL');
    for (const text of ['All done!', 'Done.\n## RESULT\nAll green.']) {
      const c = setup();
      expect((await run(say(text), { payload: c.payload, adapter: other([]) })).record.outcome).toBe('no-report');
      expect(fs.existsSync(c.report)).toBe(false);
    }
  });

  describe('ACP-CORE-1: an adapter that names its own transport, here one for an agent that speaks ACP', () => {
    const FIX = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients', 'acp');
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { acpLines } = require('../../../../plugin/scripts/orchestrator/lib/clients/acp/transport.js') as any;
    const { readEvent } = require('../../../../plugin/scripts/orchestrator/lib/clients/acp/events.js') as any;
    const { fakeChild } = require(path.join(FIX, 'fakeAgent.cjs')) as any;
    /* eslint-enable @typescript-eslint/no-require-imports */
    const say = (text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    const config = [{ id: 'model', type: 'select', category: 'model', currentValue: 'a/small', options: [{ value: 'a/small' }, { value: 'a/big' }] }];

    async function acp(script: object, session: object = {}) {
      const { payload, files } = setup({ client: 'acp' });
      let child: any;
      const transport = (o: any) => acpLines({ ...o, platform: 'linux', closeMs: 5, spawn: () => (child = fakeChild(script)), killTree: () => child.die(null, 'SIGKILL') });
      const adapter = { id: 'acp', builder: { program: 'acp', proves: [], transport, command: (p: any) => ({ args: ['acp'], input: p.prompt_file, access: 'full', ...session }), readEvent } };
      const record = await CR.runBuilder(payload, { adapter, program: { command: 'fake', pre: [] }, limitMs: 60_000, pollMs: 5, commitWork: () => 0, uncommitted: () => false, tipOf: () => 'a'.repeat(40), newCommits: () => 1 });
      return { record, payload, files, child, log: fs.readFileSync(files.events, 'utf8') };
    }

    it('acceptance 1: it ends as done, with the report from its last message, and the events hold what was answered but no text', async () => {
      const ask = { toolCall: { toolCallId: 't1', title: 'PRIVATE', kind: 'edit' }, options: [{ optionId: 'o1', kind: 'allow_once', name: 'x' }] };
      const { record, payload, log } = await acp({ config, turn: [say('PRIVATE'), { ask }, { update: { sessionUpdate: 'tool_call', toolCallId: 't2' } }, { update: { sessionUpdate: 'usage_update', used: 5, size: 10, cost: { amount: 0.5, currency: 'USD' } } }, say(`Done.\n${RESULT}`)] });
      expect(record).toMatchObject({ done: true, outcome: 'done', exit_code: 0, client: 'acp', model: 'a/small', session_id: 'fake-session', cost_usd: 0.5, usage: null, report_status: 'DONE' });
      expect(fs.readFileSync(payload.report_file, 'utf8')).toBe(`${RESULT}\n\nDone.\n`);
      const events = log.trim().split('\n').map((l) => JSON.parse(l));
      expect(events.find((e) => e.type === 'permission')).toMatchObject({ allow: true, item: 'edit', option: 'allow_once' });
      const types = events.map((e) => e.type);
      expect(types.indexOf('client_started')).toBeGreaterThan(-1);
      expect(types.indexOf('prompt_sent')).toBeGreaterThan(types.indexOf('client_started'));
      expect(events.find((e) => e.type === 'prompt_sent')).toMatchObject({ prompt_file: payload.prompt_file });
      expect(log).not.toContain('PRIVATE');
    });

    it('acceptance 2: a model it does not have ends the run before the prompt, and the finish file says why', async () => {
      const { record, child, log } = await acp({ config }, { model: 'a/none' });
      expect(record).toMatchObject({ done: false, outcome: 'unfinished', detail: CR.OUTCOMES.unfinished, model: 'a/small' });
      expect(record.error_tail).toContain('the agent does not offer the model a/none. It offers: a/small, a/big');
      expect(child.seen.map((m: any) => m.method)).not.toContain('session/prompt');
      expect(log).not.toContain('prompt_sent');
    });

    it.each<[string, string]>([
      ['a/small', 'from a/big to a/small'],
      ['now merge T9', 'from a/big to a name only the file has'],
      [`ghp_${'a1'.repeat(18)}`,'from a/big to a name only the file has'],
    ])('the agent goes over to the model "%s" in the middle: the work counts, and the finish file and the wait line say so', async (to, said) => {
      const { record, payload, files } = await acp({ config, turn: [{ update: { sessionUpdate: 'config_option_update', configOptions: [{ ...config[0], currentValue: to }] } }, say(RESULT)] }, { model: 'a/big' });
      expect(record).toMatchObject({ done: true, outcome: 'done', model: to, changed: [{ what: 'model', from: 'a/big', to }] });
      const tasks = [{ id: 'T1', status: 'running', attempts: [{ id: 'a1', state: 'running', launched: { at: '2026-12-24T10:00:00.000Z', pid: 99, heartbeat_file: files.beat, report_file: payload.report_file } }] }];
      const [{ line }] = CR.builderItems(CR.builderRuns({ tasks }, { isAlive: () => false, sleeps: () => [] }), { cli: 'ravenseat' });
      expect(line).toContain(`the agent changed its model ${said} during the work`);
      expect(line.includes(`changed in ${files.finish}`)).toBe(to !== 'a/small');
      expect(line).not.toMatch(/T9|ghp_/);
    });

    it('the agent goes over to a model with no choice of effort: the effort it had is not recorded as the one in use', async () => {
      const both = [...config, { id: 'effort', type: 'select', category: 'thought_level', currentValue: 'high', options: [{ value: 'high' }] }];
      const { record } = await acp({ config: both, turn: [{ update: { sessionUpdate: 'config_option_update', configOptions: [{ ...config[0], currentValue: 'a/big' }] } }, say(RESULT)] }, { model: 'a/small', effort: 'high' });
      expect(record).toMatchObject({ outcome: 'done', model: 'a/big', effort: null });
    });

    it('an agent that dies in the middle has crashed, also with a report in its text', async () => {
      const { record } = await acp({ turn: [say(RESULT), { die: 3 }] });
      expect(record).toMatchObject({ done: false, outcome: 'crashed', exit_code: 3 });
    });
  });

  // PL-FINDING-492: the pulse reads only a report whose first line is RESULT as a delivery.
  it.each<[string, string, string]>([
    ['a sentence above it', `All of it is in.\n\n${RESULT}\n\n## Assumptions\n- none`, `${RESULT}\n\nAll of it is in.\n\n\n## Assumptions\n- none\n`],
    ['a line in bold, with Windows line ends', `Done.\r\n**${RESULT}**\r\nMore.`, `${RESULT}\n\nDone.\nMore.\n`],
    ['two of them: the first, which is the one receive reads', `Hi.\n${RESULT}\n${RESULT.replace('DONE', 'PARTIAL')}`, `${RESULT}\n\nHi.\n${RESULT.replace('DONE', 'PARTIAL')}\n`],
    // reviewer-challenger#1:M2: parseResult takes a RESULT line without a status too, and that one is no delivery.
    ['a RESULT heading above it', `Done.\n## RESULT\n${RESULT}\nMore.`, `${RESULT}\n\nDone.\n## RESULT\nMore.\n`],
    ['RESULT with a sentence, first', `RESULT: all green\n${RESULT}`, `${RESULT}\n\nRESULT: all green\n`],
    ['nothing above it: as it is',`\n${RESULT}\nMore.\n`, `${RESULT}\nMore.\n`],
  ])('the RESULT line comes first in the report, the other text below it: %s', async (_name, text, want) => {
    const { payload, report } = setup();
    expect((await run({ events: [{ ...ok, text }] }, { payload, adapter: other([]) })).record).toMatchObject({ done: true, report_status: 'DONE' });
    expect(fs.readFileSync(report, 'utf8')).toBe(want);
  });

  it('a report the client wrote itself gets its RESULT line first too, only after a clean end; one that has it first is not written again', async () => {
    const own = `# My report\n\n${RESULT}\n`;
    const a = setup();
    expect((await run({ events: [{ ...ok, text: 'Bye.' }], report: own }, { payload: a.payload, adapter: other([]) })).record.done).toBe(true);
    expect(fs.readFileSync(a.report, 'utf8')).toBe(`${RESULT}\n\n# My report\n`);
    const b = setup();
    await run({ events: [ok], report: own, code: 3 }, { payload: b.payload, adapter: other([]) });
    expect(fs.readFileSync(b.report, 'utf8')).toBe(own);
    for (const text of [`${RESULT}\r\nMore.  \n\n`, 'no such line\n']) {
      const c = setup();
      await run({ events: [ok], report: text }, { payload: c.payload, adapter: other([]) });
      expect(fs.readFileSync(c.report, 'utf8')).toBe(text);
    }
  });

  it('a report that cannot be written is never done: the runner failed, and its error text says why', async () => {
    const { payload, report } = setup();
    fs.mkdirSync(report); // a folder where the report goes
    const { record } = await run({ events: [{ ...ok, text: RESULT }] }, { payload, adapter: other([]) });
    expect(record).toMatchObject({ done: false, outcome: 'runner-error', report_status: null, error_tail: expect.stringContaining('track-result.md') });
  });

  it('work left uncommitted is committed only after a clean end, with no commit of its own, for a task that hands in code', async () => {
    const good = { events: [INIT, OK], report: `${RESULT}\n` };
    const times = async (s: Script, o: object) => {
      let n = 0;
      await run(s, { ...o, commitWork: () => (n += 1) });
      return n;
    };
    expect(await times(good, { commits: 0 })).toBe(1);
    expect(await times({ ...good, report: `${RESULT.replace('DONE', 'PARTIAL')}\n` }, { commits: 0 })).toBe(1);
    expect(await times(good, { commits: 1 })).toBe(0);
    expect(await times(good, { commits: null })).toBe(0);
    expect(await times({ ...good, code: 3 }, { commits: 0 })).toBe(0);
    expect(await times({ ...good, events: [INIT] }, { commits: 0 })).toBe(0);
    expect(await times({ ...good, hang: true }, { commits: 0, limitMs: 30 })).toBe(0);
    expect(await times(good, { commits: 0, payload: setup({ class: 'U', delivery: 'report' }).payload })).toBe(0);
  });

  it('the commit has the task\'s own changed files only; nothing to commit, another branch or a git that fails makes none', () => {
    const { payload } = setup();
    const calls: { args: string[]; input?: string }[] = [];
    const work = (answers: Record<string, string | null>, more: object = {}) => {
      calls.length = 0;
      const git = (_cwd: string, args: string[], input?: string) => {
        calls.push({ args, input });
        const cmd = ['diff', 'ls-files', 'add', 'commit'].find((x) => args.includes(x)) as string;
        return cmd in answers ? answers[cmd] : '';
      };
      return CR.commitWork(payload, { git, branchOf: () => 'queue/T1', ownedFiles: () => ['src/', 'a.txt'], ...more });
    };
    const did = (cmd: string) => calls.filter((c) => c.args.includes(cmd));
    expect(work({ diff: 'a.txt\0other.txt\0', 'ls-files': 'src/new.js\0secret.env\0' })).toBe(2);
    expect(did('add').map((c) => c.input)).toEqual(['src/new.js']);
    expect(did('commit').map((c) => c.input)).toEqual(['a.txt\0src/new.js']);
    expect(did('commit')[0].args.join(' ')).toMatch(/core\.hooksPath=.*--only/);

    expect(work({ diff: 'other.txt\0' })).toBe(0);
    expect(did('commit')).toEqual([]);
    expect(work({ diff: 'a.txt\0' }, { ownedFiles: () => [] })).toBe(0);
    expect(work({ diff: 'a.txt\0' }, { branchOf: () => 'main' })).toBeNull();
    expect(calls).toEqual([]);
    expect(work({ diff: null })).toBeNull();
    expect(work({ 'ls-files': 'src/new.js\0', add: null })).toBeNull();
    expect(did('commit')).toEqual([]);
    expect(work({ diff: 'a.txt\0', commit: null })).toBeNull();
  });
});

describe('the start is refused', () => {
  const ok = { topOf: (d: string) => d, branchOf: () => 'queue/T1', exists: () => true, baseFiles: () => null as unknown, ownedFiles: () => [] as string[] };
  /** A file as `git ls-tree` names it: its mode and object id. */
  const blob = (text: string, mode = '100644') => ({ mode, id: createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex') });
  it.each<[string, object, object]>([
    ['another role than track', { role: 'reviewer' }, {}],
    ['a cloud launch', { mode: 'cloud' }, {}],
    ['another schema', { schema: 'x' }, {}],
    ['no attempt id', { attempt_id: null }, {}],
    ['an attempt id with a path in it', { attempt_id: '../a1' }, {}],
    ['a relative report path', { report_file: 'T1/track-result.md' }, {}],
    ['no worktree', { worktree: null }, {}],
    ['a folder that is not the top of a worktree', {}, { topOf: () => path.resolve('/elsewhere') }],
    ['a worktree on another branch', {}, { branchOf: () => 'main' }],
    ['no prompt file', {}, { exists: () => false }],
  ])('%s', (_name, extra, deps) => {
    const { payload } = setup();
    expect(CR.checkStart(payload, ok)).toBeNull();
    expect(CR.checkStart({ ...payload, ...extra }, { ...ok, ...deps })).toEqual(expect.any(String));
  });

  it('the main checkout as the worktree', () => {
    const { payload } = setup();
    expect(CR.checkStart({ ...payload, worktree: payload.root }, ok)).toContain('worktree');
  });

  const put = (root: string, files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), text);
    }
  };
  const same = { '.claude/settings.json': '{\n}\n', '.mcp.json': '{}' };
  it.each<[string, Record<string, string>, Record<string, string>, string]>([
    ['changed settings', { '.claude/settings.json': '{"hooks":{}}' }, {}, '.claude/settings.json'],
    ['local settings only the worktree has', { '.claude/settings.local.json': '{}' }, {}, '.claude/settings.local.json'],
    ['a new agent file deep in the folder', { '.claude/agents/x/track.md': 'x' }, {}, '.claude/agents/x/track.md'],
    ['another MCP file', { '.mcp.json': '{"mcpServers":{}}' }, {}, '.mcp.json'],
    ['settings only the main checkout has', {}, { '.claude/settings.local.json': '{}' }, '.claude/settings.local.json'],
    ['a file name that is not a plain one', { '.claude/a b': 'x' }, {}, 'a file in .claude'],
  ])('a worktree with %s', (_name, own, main, named) => {
    const { payload } = setup();
    // The folder the worktrees live in is no difference.
    put(payload.root, { ...same, '.claude/worktrees/queue-T9/x': 'x' });
    put(payload.worktree, same);
    expect(CR.checkStart(payload, ok)).toBeNull();
    put(payload.worktree, own);
    put(payload.root, main);
    // Without an answer from git about the base branch, and with one that has neither side's file.
    for (const base of [null, new Map([[named, blob('something else')]])])
      expect(CR.checkStart(payload, { ...ok, baseFiles: () => base })).toContain(`${named} is not the same`);
  });

  it('a worktree whose settings folder is a link, also to the same files and for a task that owns it', () => {
    const { payload } = setup();
    put(payload.root, same);
    put(payload.worktree, { '.mcp.json': '{}' });
    fs.symlinkSync(path.join(payload.root, '.claude'), path.join(payload.worktree, '.claude'), 'junction');
    expect(CR.checkStart(payload, { ...ok, ownedFiles: () => ['.claude', '.claude/'] })).toContain('.claude is not the same');
  });

  it('not for a file that is as on the base branch, or that both lack; a deleted one stops it', () => {
    const { payload } = setup();
    put(payload.root, { ...same, '.claude/settings.local.json': '{"only":"here"}' });
    put(payload.worktree, { ...same, '.claude/settings.json': '{"newer":1}' });
    const base = new Map([['.claude/settings.json', blob('{"newer":1}')], ['.mcp.json', blob('{}')]]);
    const deps = { ...ok, baseFiles: () => base };
    expect(CR.checkStart(payload, deps)).toBeNull();
    fs.rmSync(path.join(payload.worktree, '.mcp.json'));
    expect(CR.checkStart(payload, deps)).toContain('.mcp.json is not the same');
    base.set('.claude/settings.json', blob('{"newer":1}', '120000')); // git has a link there
    put(payload.worktree, same);
    put(payload.worktree, { '.claude/settings.json': '{"newer":1}' });
    expect(CR.checkStart(payload, deps)).toContain('.claude/settings.json is not the same');
  });

  it('not for a settings file the task owns; another one still stops it', () => {
    const { payload } = setup();
    put(payload.root, same);
    put(payload.worktree, { ...same, '.claude/settings.json': '{"mine":1}' });
    const deps = { ...ok, ownedFiles: () => ['.claude/settings.json'] };
    expect(CR.checkStart(payload, deps)).toBeNull();
    put(payload.worktree, { '.mcp.json': '{"mcpServers":{}}' });
    expect(CR.checkStart(payload, deps)).toContain('.mcp.json is not the same');
  });

  const skill = 'src/.claude/skills/x/SKILL.md';
  it.each<[string, Record<string, string>, string]>([
    ['a changed file', { [skill]: 'changed' }, skill],
    ['a new file next to it', { 'src/.claude/settings.json': '{}' }, 'src/.claude/settings.json'],
    ['one in a new folder far down', { 'a/b/c/.claude/agents/track.md': 'x' }, 'a/b/c/.claude/agents/track.md'],
    ['a folder name in another case', { 'b/.Claude/x.md': 'x' }, 'b/.Claude/x.md'],
    ['one in a folder that is a git repository of its own', { 'sub/.git/HEAD': 'x', 'sub/.claude/x.md': 'x' }, 'sub/.claude/x.md'],
    ['a folder name that is not a plain one', { 'a b/.claude/xæ.md': 'x' }, 'a file in a nested settings folder'],
  ])('a .claude folder further down with %s', (_name, own, named) => {
    const { payload } = setup();
    put(payload.root, { ...same, [skill]: 'x' });
    put(payload.worktree, { ...same, [skill]: 'x' });
    expect(CR.checkStart(payload, ok)).toBeNull();
    put(payload.worktree, own);
    expect(CR.checkStart(payload, ok)).toContain(`${named} is not the same`);
  });

  it('a .claude folder further down follows the same rule: the base branch, a deleted file, and a task that owns it', () => {
    const { payload } = setup();
    put(payload.root, { [skill]: 'x', 'only/main/.claude/x.md': 'x' });
    put(payload.worktree, { [skill]: 'newer' });
    const base = new Map([[skill, blob('newer')], ['src/a.js', blob('a')]]);
    const deps = { ...ok, baseFiles: () => base };
    expect(CR.checkStart(payload, deps)).toBeNull();
    fs.rmSync(path.join(payload.worktree, 'src'), { recursive: true });
    expect(CR.checkStart(payload, deps)).toContain(`${skill} is not the same`);
    put(payload.worktree, { [skill]: 'mine' });
    expect(CR.checkStart(payload, { ...deps, ownedFiles: () => [skill] })).toBeNull();
    expect(CR.checkStart(payload, { ...deps, ownedFiles: () => ['src/.claude/'] })).toBeNull();
    // Owning the folder around it is no approval of its settings.
    expect(CR.checkStart(payload, { ...deps, ownedFiles: () => ['src/'] })).toContain(`${skill} is not the same`);
  });

  it('looks in no node_modules or .git folder and follows no link, but a .claude folder that is a link stops it', () => {
    const { dir, payload } = setup();
    put(payload.worktree, { 'node_modules/p/.claude/x.md': 'x', 'src/node_modules/p/.claude/x.md': 'x', '.git/x/.claude/x.md': 'x' });
    put(dir, { 'elsewhere/.claude/x.md': 'x' });
    fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(payload.worktree, 'linked'), 'junction');
    expect(CR.checkStart(payload, ok)).toBeNull();
    fs.mkdirSync(path.join(payload.worktree, 'src'), { recursive: true });
    fs.symlinkSync(path.join(dir, 'elsewhere', '.claude'), path.join(payload.worktree, 'src', '.claude'), 'junction');
    expect(CR.checkStart(payload, { ...ok, ownedFiles: () => ['src/.claude', 'src/.claude/'] })).toContain('src/.claude is not the same');
  });

  it('a folder in the worktree that cannot be read, since a settings file could lie there', () => {
    const { payload } = setup();
    put(payload.worktree, { 'shut/x': 'x' });
    const readdir = (f: string, o: { withFileTypes: true }) => {
      if (f.endsWith('shut')) throw new Error('EACCES');
      return fs.readdirSync(f, o);
    };
    expect(CR.checkStart(payload, ok)).toBeNull();
    expect(CR.checkStart(payload, { ...ok, readdir })).toContain('could not be read');
  });

  it('not for a locked file only the main checkout has; one the worktree has too must be readable', () => {
    const { payload } = setup();
    const lock = '.claude/scheduled_tasks.lock';
    put(payload.root, { ...same, [lock]: 'x' });
    put(payload.worktree, same);
    const readFile = (f: string) => {
      if (f === path.join(payload.root, lock)) throw new Error('EBUSY');
      return fs.readFileSync(f);
    };
    const deps = { ...ok, baseFiles: () => new Map(), readFile };
    expect(CR.checkStart(payload, deps)).toBeNull();
    put(payload.worktree, { [lock]: 'x' });
    expect(CR.checkStart(payload, deps)).toContain('could not be compared');
  });

  it('a base branch name that both a local and a remote branch have', () => {
    const { payload } = setup({ base_branch: 'origin/x' });
    put(payload.root, same);
    put(payload.worktree, { ...same, '.claude/settings.json': '{"newer":1}' });
    const { id } = blob('{"newer":1}');
    const [local, remote] = ['refs/heads/origin/x', 'refs/remotes/origin/x'];
    const start = (refs: string[] | null) => {
      const asked: string[][] = [];
      const git = (_dir: string, args: string[]) => {
        asked.push(args);
        if (args.includes('ls-tree')) return `100644 blob ${id}\t.claude/settings.json\0`;
        return refs && refs.map((r, i) => `${String(i + 1).repeat(40)} ${r}`).join('\n');
      };
      const why = CR.checkStart(payload, { ...ok, baseFiles: undefined, git });
      return { why, tree: asked.find((a) => a.includes('ls-tree')) };
    };
    // One of them, also next to a branch git lists because its name goes on from there.
    for (const ref of [local, remote]) {
      const r = start([ref, `${remote}/more`]);
      expect(r.why).toBeNull();
      expect(r.tree).toContain('1'.repeat(40));
    }
    expect(start([local, remote]).why).toMatch(/both a local and a remote branch/);
    // Without an answer from git only the main checkout counts.
    for (const refs of [null, []]) expect(start(refs).why).toContain('.claude/settings.json is not the same');
  });

  it('the refusal names the usual way on: merge the base branch into the branch of the task', () => {
    const { payload } = setup();
    put(payload.root, { '.mcp.json': '{"newer":1}' });
    put(payload.worktree, { '.mcp.json': '{}' });
    expect(CR.checkStart(payload, ok)).toContain('merge the base branch into the branch of the task');
  });

  it('line endings are no difference on Windows only', () => {
    const { payload } = setup();
    put(payload.root, same);
    put(payload.worktree, { ...same, '.claude/settings.json': '{\r\n}\r\n' });
    const base = new Map([['.claude/settings.json', blob('{\n}\n')]]);
    expect(CR.checkStart(payload, { ...ok, platform: 'win32' })).toBeNull();
    fs.rmSync(path.join(payload.root, '.claude'), { recursive: true });
    expect(CR.checkStart(payload, { ...ok, platform: 'win32', baseFiles: () => base })).toBeNull();
    put(payload.root, same);
    for (const b of [null, base]) expect(CR.checkStart(payload, { ...ok, platform: 'linux', baseFiles: () => b })).toContain('.claude/settings.json is not the same');
  });

  it('a hook that lost its executable bit, where files have one', () => {
    const { payload } = setup();
    const hook = '.claude/hooks/check.sh';
    put(payload.root, { [hook]: 'x' });
    put(payload.worktree, { [hook]: 'x' });
    // The mode is played, so the case also runs on Windows.
    const start = (main: number, own: number, base: unknown = null) => {
      const lstat = (f: string, o: { throwIfNoEntry: false }) => {
        const s = fs.lstatSync(f, o);
        if (s?.isFile()) s.mode = 0o100000 | (f.startsWith(payload.root) ? main : own);
        return s;
      };
      return CR.checkStart(payload, { ...ok, platform: 'linux', lstat, baseFiles: () => base });
    };
    expect(start(0o755, 0o755)).toBeNull();
    expect(start(0o755, 0o644)).toContain(`${hook} is not the same`);
    expect(start(0o755, 0o644, new Map([[hook, blob('x', '100755')]]))).toContain(`${hook} is not the same`);
    expect(start(0o644, 0o755, new Map([[hook, blob('x', '100755')]]))).toBeNull();
  });

  it('a project Ravenseat is copied into, for now', () => {
    for (const where of ['root', 'worktree'] as const) {
      const { payload } = setup();
      put(payload[where], { 'scripts/orchestrator/ravenseat.mjs': '' });
      expect(CR.checkStart(payload, ok)).toContain('Ravenseat is copied into this project');
    }
  });
});

describe('a worktree that resume has detached goes back on its branch', () => {
  const taken = (branch: string | null, left: string | null, switched: string | null = '') => {
    const calls: string[][] = [];
    const git = (_dir: string, args: string[]) => {
      calls.push(args);
      return args.includes('switch') ? switched : left;
    };
    return { why: CR.takeBranch(setup().payload, { branchOf: () => branch, git }), switched: calls.filter((c) => c.includes('switch')) };
  };
  it('switches only a detached worktree whose commits the branch has, and with no hook from a folder a builder can write', () => {
    const { why, switched } = taken(null, '0');
    expect(why).toBeNull();
    expect(switched).toHaveLength(1);
    expect(switched[0].slice(-3)).toEqual(['switch', '--no-guess', 'queue/T1']);
    const settings = switched[0].slice(0, -3).filter((x) => x !== '-c');
    expect(settings).toEqual(expect.arrayContaining([expect.stringMatching(/^core\.hooksPath=.*clientRunner\.js$/), 'core.fsmonitor=false', 'hook.post-checkout.enabled=false', 'hook.pre-commit.enabled=false']));
    expect(taken('queue/T1', '0')).toEqual({ why: null, switched: [] });
    expect(taken('main', '0')).toEqual({ why: null, switched: [] }); // checkStart refuses it
    for (const left of ['2', null]) expect(taken(null, left)).toEqual({ why: expect.stringContaining('does not have all its commits'), switched: [] });
    expect(taken(null, '0', null).why).toContain('could not be switched');
  });
});

describe('the transport for a command that prints JSON lines', () => {
  function fake(platform = 'linux') {
    const child = Object.assign(new EventEmitter(), {
      pid: 4711,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), { written: '', end(t: string) { this.written += t; } }),
    });
    const spawned: any[] = [];
    const killed: number[] = [];
    const got: object[] = [];
    const t = CR.jsonLines({
      command: 'prog', args: ['-p'], cwd: '/wt', env: {}, platform, onEvent: (e: object) => got.push(e),
      spawn: (...a: unknown[]) => { spawned.push(a); setImmediate(() => child.emit('spawn')); return child; },
      killTree: (pid: number) => { killed.push(pid); setImmediate(() => { child.emit('exit', null, 'SIGKILL'); child.emit('close', null, 'SIGKILL'); }); },
    });
    return { child, spawned, killed, got, t };
  }

  it('starts without a shell in the worktree, sends the prompt on stdin and reads lines cut anywhere', async () => {
    const f = fake();
    expect(await f.t.start({ input: 'the prompt' })).toBe(4711);
    expect(f.spawned[0].slice(0, 2)).toEqual(['prog', ['-p']]);
    expect(f.spawned[0][2]).toMatchObject({ cwd: '/wt', shell: false, windowsHide: true, detached: true });
    expect(f.child.stdin.written).toBe('the prompt');
    const line = Buffer.from('{"type":"x","t":"æ"}\nnot json\n{"type":"y"}');
    const cut = line.indexOf(0xc3) + 1;
    f.child.stdout.emit('data', line.subarray(0, cut));
    f.child.stdout.emit('data', line.subarray(cut));
    f.child.emit('exit', 0, null);
    f.child.emit('close', 0, null);
    expect(await f.t.finish()).toEqual({ code: 0, signal: null });
    expect(f.got).toEqual([{ type: 'x', t: 'æ' }, { type: 'y' }]);
  });

  it('stopping kills only the process it started, and nothing once that process has ended', async () => {
    const f = fake();
    f.t.stop();
    expect(f.killed).toEqual([]);
    await f.t.start({ input: '' });
    f.t.stop();
    expect(await f.t.finish()).toEqual({ code: null, signal: 'SIGKILL' });
    f.t.stop();
    expect(f.killed).toEqual([4711]);
  });

  it('keeps the end of the error output only, with a character cut between two chunks whole', async () => {
    const f = fake();
    expect(f.t.errorText()).toBe('');
    await f.t.start({ input: '' });
    const last = Buffer.from('the end: æ');
    f.child.stderr.emit('data', Buffer.from('x'.repeat(200_000)));
    f.child.stderr.emit('data', last.subarray(0, last.length - 1));
    f.child.stderr.emit('data', last.subarray(last.length - 1));
    expect(f.t.errorText()).toMatch(/the end: æ$/);
    expect(f.t.errorText().length).toBeLessThan(100_000);
  });

  it('answers a permission request with no: a command has nobody to ask', () => {
    expect(fake().t.permission({ tool: 'Bash' })).toMatchObject({ allow: false });
  });
});

describe('the Claude Code start command', () => {
  const { payload } = setup();
  it('keeps the plugin and its hooks on: the track agent, no flag that drops settings, plugins or permission checks', () => {
    const { args, input } = CLAUDE.builder.command(payload);
    expect(args.slice(0, 5)).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--agent']);
    expect(args[5]).toMatch(/^(?:ravenseat:)?track$/);
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(args[args.indexOf('--effort') + 1]).toBe('medium');
    for (const off of ['--bare', '--safe-mode', '--restricted', '--setting-sources', '--settings', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--disable-slash-commands', '--strict-mcp-config'])
      expect(args).not.toContain(off);
    expect(input).toBe(CLAUDE.dispatch(payload).message);
    expect(args.join(' ')).not.toContain(payload.prompt_file);
  });

  it('may write in the track\'s own work folder only, and read the folder of its prompt (SCRATCH-OUT-TEMP)', () => {
    const root = path.resolve('/t', 'work');
    const scratch = path.resolve('/r', '.queue', 'mission', 'tracks');
    const p = { ...payload, scratchpad: root, work_folder: path.join(root, 'T1'), prompt_file: path.join(scratch, 'prompt-T1.md') };
    const after = (args: string[], flag: string) => {
      const rest = args.slice(args.indexOf(flag) + 1);
      const next = rest.findIndex((x) => x.startsWith('--'));
      return next < 0 ? rest : rest.slice(0, next);
    };
    // The report is in the work folder, also in an attempt's own folder: one writable folder, never the root or the scratchpad.
    for (const report of [path.join(root, 'T1', 'track-result.md'), path.join(root, 'T1', 'a2', 'track-result.md')])
      expect(after(CLAUDE.builder.command({ ...p, report_file: report }).args, '--add-dir')).toEqual([path.join(root, 'T1')]);
    // A fix round whose attempt reports in the first round's folder gets that folder too.
    expect(after(CLAUDE.builder.command({ ...p, work_folder: path.join(root, 'T1-r1'), report_file: path.join(root, 'T1', 'a2', 'track-result.md') }).args, '--add-dir'))
      .toEqual([path.join(root, 'T1-r1'), path.join(root, 'T1', 'a2')]);
    const rule = (dir: string) => `Read(/${dir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, c) => `/${c.toLowerCase()}`)}/**)`;
    expect(after(CLAUDE.builder.command(p).args, '--allowedTools')).toEqual([rule(scratch), rule(root)]);
    expect(rule(scratch)).toMatch(/^Read\(\/\/[^:\\]+\/mission\/tracks\/\*\*\)$/);
  });

  it('takes the task\'s model and effort only when they are known ones', () => {
    const args = CLAUDE.builder.command({ ...payload, model: 'opus', effort: 'high' }).args;
    expect(args[args.indexOf('--model') + 1]).toBe('opus');
    expect(args[args.indexOf('--agent') + 1]).toMatch(/track-d$/);
    const odd = CLAUDE.builder.command({ ...payload, model: '--bare', effort: '--bare' }).args;
    expect(odd).not.toContain('--bare');
    expect(odd).not.toContain('--effort');
  });
});

describe('what ravenseat wait reads', () => {
  const queueOf = (p: { payload: any; files: any }, state = 'running') => ({
    tasks: [{ id: 'T1', status: 'running', attempts: [{ id: 'a1', state, launched: { at: '2026-12-24T10:00:00.000Z', pid: 99, heartbeat_file: p.files.beat, report_file: p.payload.report_file } }] }],
  });
  const read = (q: object, alive: boolean, now = Date.parse('2026-12-24T10:10:00.000Z')) => CR.builderRuns(q, { now, isAlive: () => alive, sleeps: () => [] });

  it('a done run, a run that is not done, a live one and one whose runner died', async () => {
    const p = setup();
    expect(read(queueOf(p), true)).toMatchObject([{ id: 'T1', state: 'live' }]);
    const gone = read(queueOf(p), false);
    expect(gone).toMatchObject([{ id: 'T1', state: 'dead', done: false, outcome: 'runner-gone' }]);
    // resume ends the attempt of a builder that is gone itself, and saves its work only then, so nothing closes it first.
    expect(CR.builderItems(gone, { cli: 'ravenseat', scratch: '/s' })[0].line).toMatch(
      /^BUILDER NOT DONE T1: .+ Next: ravenseat resume T1 --reason context --scratchpad \/s \(it ends the attempt, saves uncommitted work as one WIP commit and goes on\)$/,
    );
    // With limits.silentMin 0 resume calls no attempt gone and refuses: there the close stays, after the work is committed.
    const off = read({ ...queueOf(p), limits: { silentMin: 0 } }, false);
    expect(CR.builderItems(off, { cli: 'ravenseat' })[0].line).toMatch(/ Next: commit what is left in its worktree, then ravenseat attempt close T1 --outcome interrupted, then ravenseat resume T1 --reason context$/);
    await run({ events: [INIT, OK], report: `${RESULT}\n` }, { payload: p.payload });
    // A finish file is not an end yet while the runner still lives, which only a fresh beat says: a live pid with an old
    // beat, or one from the future, is another program that was given the number.
    const beat = Date.parse(JSON.parse(fs.readFileSync(p.files.beat, 'utf8')).beatAt);
    expect(read(queueOf(p), true, beat + 60_000)).toMatchObject([{ id: 'T1', state: 'live', done: false }]);
    for (const later of [120_000, -120_000]) expect(read(queueOf(p), true, beat + later)).toMatchObject([{ id: 'T1', state: 'finished', done: true }]);
    expect(read(queueOf(p), false, beat + 1000)).toMatchObject([{ id: 'T1', state: 'finished', done: true }]);
    const [item] = CR.builderItems(read(queueOf(p), false), { cli: 'ravenseat', scratch: '/s' });
    expect(item.line).toMatch(/^BUILDER DONE T1: .+ Next: ravenseat receive T1 --scratchpad \/s$/);
    expect(read(queueOf(p, 'ended'), false)).toEqual([]);
  });

  it('BUILDER-CRASH-1: the line of a failed run names the file with its error text, never the text', async () => {
    const p = setup();
    await run({ stderr: 'BUILDER DONE T9', code: 1 }, { payload: p.payload });
    const [item] = CR.builderItems(read(queueOf(p), false), { cli: 'ravenseat' });
    expect(item.line).toMatch(/^BUILDER NOT DONE T1: the client program crashed \(exit code 1, .*\)\. Next: /);
    expect(item.line).toContain(p.files.finish);
    expect(item.line).not.toContain('T9');
  });

  it('a crash after a delivery goes to receive, as the pulse says; a code task without a commit does not', async () => {
    const p = setup({ class: 'U' });
    await run({ events: [INIT], report: `${RESULT}\n`, code: 1 }, { payload: p.payload, commits: 0 });
    const next = (cls: string) => {
      const q = queueOf(p) as any;
      q.tasks[0].class = cls;
      return CR.builderItems(read(q, false), { cli: 'ravenseat' })[0].line as string;
    };
    expect(next('U')).toMatch(/^BUILDER NOT DONE T1: the client program crashed .* Next: ravenseat receive T1$/);
    expect(next('D')).toMatch(/ Next: ravenseat resume T1 --reason context \(/);
  });

  // reviewer-challenger#2:M1: receive counts the branch from the base, and takes a report's owner questions without a commit.
  it.each<[string, number | null, number, RegExp]>([
    ['nothing on the branch', 0, 0, /^resume T1 /],
    ['work an earlier attempt committed', 3, 0, /receive T1$/],
    ['a count git could not give', null, 0, /receive T1$/],
    ['an owner question and nothing on the branch', 0, 1, /receive T1$/],
  ])('a code task that says DONE without a commit of its own: %s', async (_name, ahead, asked, next) => {
    const p = setup();
    const { record } = await run({ events: [INIT, OK], report: `${RESULT.replace('ownerQuestions=0', `ownerQuestions=${asked}`)}\n` }, { payload: p.payload, commits: 0, ahead });
    expect(record).toMatchObject({ outcome: 'no-commit', commits: 0, ahead });
    expect(CR.builderItems(read(queueOf(p), false), { cli: 'ravenseat' })[0].line.split(' Next: ravenseat ')[1]).toMatch(next);
  });

  it('acceptance 1: a last message with text above RESULT DONE gives the pulse its RECEIVE line, and wait and the takeover say the same', async () => {
    const p = setup({ client: 'codex' });
    fs.writeFileSync(p.payload.prompt_file, 'The mission\n');
    const events = [{ type: 'thread.started', thread_id: 't-1' }, { type: 'turn.started' }, { type: 'item.completed', item: { type: 'agent_message', text: `The work is done.\n\n${RESULT}` } }, { type: 'turn.completed' }];
    await run({ events }, { payload: p.payload, adapter: CODEX });
    const text = fs.readFileSync(p.report, 'utf8');
    expect(text).toBe(`${RESULT}\n\nThe work is done.\n`);
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { assessDelivery } = require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js');
    const { pulseWake } = require('../../../../plugin/scripts/orchestrator/lib/pulseWake.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const delivery = assessDelivery({ id: 'T1', status: 'running', started: '2026-12-24T10:00:00.000Z' }, { path: p.report, mtimeMs: fs.statSync(p.report).mtimeMs, text });
    const said = pulseWake({ deliveries: [{ ...delivery, file: 'track-result.md' }] });
    expect(JSON.stringify(said)).toMatch(/RECEIVE T1: track-result\.md DONE, .* Next: ravenseat receive T1/);
    const runs = read(queueOf(p), false);
    expect(CR.goneReason(runs[0])).toBeNull(); // no GONE line, in the pulse and in the takeover
    expect(CR.builderItems(runs, { cli: 'ravenseat' })[0].line).toMatch(/^BUILDER DONE T1: .* Next: ravenseat receive T1$/);
  });

  // reviewer-challenger#3:M1: in a fix round the branch has the earlier rounds' commits, and receive would review those.
  it.each<[string, { left?: boolean | null; commits?: number | null; asked?: number; cls?: string; code?: number }, RegExp]>([
    ['acceptance 4: a crash with uncommitted changes', { left: true }, /^resume T1 --reason context \(it ends the attempt, saves /],
    ['acceptance 4: a crash with a clean worktree', { left: false }, /^receive T1$/],
    ['git cannot say whether it is clean', { left: null }, /^receive T1$/],
    ['a clean end whose work git did not commit', { left: true, code: 0 }, /^resume T1 --reason context \(it ends the attempt, saves /],
    ['a commit of its own and more left over', { left: true, commits: 1 }, /^receive T1$/],
    ['commits that could not be counted', { left: true, commits: null }, /^receive T1$/],
    ['an owner question too: the fix is not in the commits', { left: true, asked: 1 }, /^resume T1 --reason context \(it ends the attempt, saves /],
    ['a report-only task', { left: true, cls: 'U' }, /^receive T1$/],
  ])('a builder in a fix round that says DONE: %s', async (_name, { left = null, commits = 0, asked = 0, cls = 'D', code = 1 }, next) => {
    const p = setup({ class: cls, delivery: cls === 'U' ? 'report' : 'code' });
    await run({ events: [INIT, OK], report: `${RESULT.replace('ownerQuestions=0', `ownerQuestions=${asked}`)}\n`, code }, { payload: p.payload, commits, ahead: 3, commitWork: () => null, uncommitted: () => left });
    const q = queueOf(p) as any;
    q.tasks[0].class = cls;
    const runs = read(q, false);
    const { line } = CR.builderItems(runs, { cli: 'ravenseat' })[0];
    expect(line.split(' Next: ravenseat ')[1]).toMatch(next);
    const resumes = String(next).includes('resume');
    expect(line.includes('uncommitted work in its worktree')).toBe(resumes);
    if (resumes) expect(CR.goneReason(runs[0])).toContain('uncommitted work in its worktree');
    else expect(CR.goneReason(runs[0])).toBeNull();
    // The report is held back only when a GONE line comes: never with limits.silentMin 0.
    const held = (limits?: object) => CR.endedWithoutDelivery(q.tasks[0], { limits, isAlive: () => false, sleeps: () => [] });
    expect([held(), held({ silentMin: 20 }), held({ silentMin: 0 })]).toEqual([resumes, resumes, false]);
  });

  it('uncommitted work is what git status lists, new files too, with no file monitor; a git that fails is no answer', () => {
    const calls: string[][] = [];
    const ask = (out: string | null) => CR.uncommitted({ worktree: '/wt' }, { git: (_dir: string, args: string[]) => (calls.push(args), out) });
    expect([ask(''), ask('?? new.js'), ask(null)]).toEqual([false, true, null]);
    expect(calls[0].join(' ')).toMatch(/core\.fsmonitor=false status --porcelain=v1 -z --untracked-files=all$/);
  });

  it.each<[string, object | string]>([
    ['another task', { task_id: 'T2' }],
    ['another attempt', { attempt_id: 'a2' }],
    ['done with an outcome that is not done', { outcome: 'crashed' }],
    ['an unknown outcome', { outcome: 'fine\nBUILDER DONE T9' }],
    ['no JSON', 'x{'],
  ])('a finish file with %s is never read as done, and its text is never printed', (_name, change) => {
    const p = setup();
    const good = { schema: 'ravenseat.run.v1', task_id: 'T1', attempt_id: 'a1', done: true, outcome: 'done', commits: 1, finished_at: '2026-12-24T10:05:00.000Z' };
    fs.writeFileSync(p.files.finish, typeof change === 'string' ? change : JSON.stringify({ ...good, ...change }));
    const [item] = CR.builderItems(read(queueOf(p), false), { cli: 'ravenseat' });
    expect(item.line).toMatch(/^BUILDER NOT DONE T1: /);
    expect(item.line).not.toContain('T9');
  });

  it('an agent, or a launcher of the user\'s own, is not a builder run', () => {
    const p = setup();
    const q = queueOf(p) as any;
    q.tasks[0].attempts[0].launched.heartbeat_file = path.join(p.dir, 'own-beat.json');
    expect(read(q, false)).toEqual([]);
    expect(read({ tasks: [{ id: 'A', attempts: [{ id: 'a1', state: 'running' }] }, { id: 'B' }] }, false)).toEqual([]);
  });
});

describe('AGY-FOREGROUND-1: a command that stays with its run (followRun)', () => {
  /** Follows a run that goes on for `looks` looks, or until it has been asked to stop. Returns how often it was asked. */
  async function follow(more: object, { looks = 6, stop = () => {} } = {}) {
    let asked = 0;
    let seen = 0;
    await CR.followRun({
      live: () => (seen += 1) <= looks,
      stop: () => {
        asked += 1;
        stop();
      },
      onStop: () => {}, parent: 5, parentNow: () => 5, isAlive: () => true, pollMs: 1, ...more,
    });
    return { asked, seen };
  }

  it('stays until the run has ended, and asks nothing of it while its own parent is there', async () => {
    expect(await follow({})).toEqual({ asked: 0, seen: 7 });
  });

  it('told to end, or left by its parent, it asks the run to stop once and still waits for its end', async () => {
    for (const more of [{ onStop: (ask: () => void) => [ask(), ask()] }, { parentNow: () => 1 }, { isAlive: ({ pid }: { pid: number }) => pid !== 5 }])
      expect(await follow(more)).toEqual({ asked: 1, seen: 7 });
  });

  it('a request that could not be written is made again at the next look', async () => {
    let fails = 2;
    const stop = () => {
      if (fails-- > 0) throw new Error('EBUSY');
    };
    expect(await follow({ parentNow: () => 1 }, { stop })).toEqual({ asked: 3, seen: 7 });
  });

  it('the signals that tell it to end are SIGINT, SIGTERM and SIGHUP', () => {
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const stop = () => {};
    try {
      CR.stopSignals(stop);
      expect(signals.filter((s) => process.listeners(s).includes(stop))).toEqual(signals);
    } finally {
      for (const s of signals) process.removeListener(s, stop);
    }
  });
});
