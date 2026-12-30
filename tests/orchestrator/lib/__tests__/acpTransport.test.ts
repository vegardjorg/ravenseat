// =============================================================
// acpTransport.test.ts: the transport and the reader for agents that speak ACP (lib/clients/acp/), with a fake agent that is
// no process (tests/fixtures/clients/acp/fakeAgent.cjs). Through the two runners: clientRunner.test.ts and reviewerStart.test.ts;
// as real processes: __tests__/clientRunner.e2e.test.ts.
// =============================================================
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const { acpLines } = require(`${LIB}/clients/acp/transport.js`) as any;
const { readEvent } = require(`${LIB}/clients/acp/events.js`) as any;
const FIX = path.resolve(__dirname, '..', '..', '..', 'fixtures', 'clients', 'acp');
const { fakeChild } = require(path.join(FIX, 'fakeAgent.cjs')) as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const say = (text: string, more: object = {}) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...more } });
const tool = (id: string, kind?: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, title: 'PRIVATE', ...(kind ? { kind } : {}) } });
const OPTIONS = ['allow_once', 'allow_always', 'reject_once', 'reject_always'].map((kind) => ({ optionId: `o-${kind}`, name: kind, kind }));
const select = (id: string, category: string | null, currentValue: string, values: string[]) => ({ id, name: id, type: 'select', ...(category ? { category } : {}), currentValue, options: values.map((value) => ({ value, name: value })) });
const CONFIG = [select('model', 'model', 'a/small', ['a/small', 'a/big']), select('effort', 'thought_level', 'low', ['low', 'high'])];

const DIFF = { type: 'diff', path: '/wt/a.js', oldText: 'a', newText: 'b' };

/** Starts the transport on a fake agent. The short times are only waited out where the agent does not answer or end. */
function open(script: object, session: object = {}, more: object = {}) {
  const raws: any[] = [];
  const killed: number[] = [];
  let child: any;
  let onRaw = (_raw: any) => {};
  const t = acpLines({
    command: 'fake', args: [], cwd: '/wt', platform: 'linux', session, cancelMs: 5, closeMs: 5, killMs: 5,
    onEvent: (raw: any) => {
      raws.push(raw);
      onRaw(raw);
    },
    spawn: () => (child = fakeChild(script)),
    killTree: (pid: number) => {
      killed.push(pid);
      child.die(null, 'SIGKILL');
    },
    ...more,
  });
  return { t, raws, killed, seen: () => child.seen as any[], on: (f: (raw: any) => void) => (onRaw = f) };
}

/** Runs it to its end: what the runner reads of the end event, and what the agent got. */
async function run(script: object, session?: object, more?: object) {
  const x = open(script, session, more);
  expect(await x.t.start({ input: 'the prompt' })).toBe(4711);
  const exit = await x.t.finish();
  const ends = x.raws.filter((r) => r.type === 'end');
  expect(ends).toHaveLength(1);
  const methods = x.seen().map((m) => m.method).filter(Boolean);
  const answers = x.seen().filter((m) => !m.method);
  return { exit, end: readEvent(ends[0]), raws: x.raws, killed: x.killed, seen: x.seen(), methods, answers, permissions: x.raws.filter((r) => r.type === 'permission').map((r) => r.answer) };
}

describe('one prompt from start to end', () => {
  it('initialize, session/new in the run\'s folder and the prompt, then the input is closed and the end counts as code 0', async () => {
    const r = await run({ turn: [say('Hello '), say('world')] }, { meta: { rules: 'x' } });
    expect(r.methods).toEqual(['initialize', 'session/new', 'session/prompt']);
    expect(r.seen[0].params).toMatchObject({ protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'ravenseat' } });
    expect(r.seen[1].params).toEqual({ cwd: '/wt', mcpServers: [], _meta: { rules: 'x' } });
    expect(r.seen[2].params).toEqual({ sessionId: 'fake-session', prompt: [{ type: 'text', text: 'the prompt' }] });
    expect(r.end).toMatchObject({ finished: true, success: true, text: 'Hello world', failure: null });
    expect(r.exit).toEqual({ code: 0, signal: null });
    expect(r.killed).toEqual([]);
    expect(r.raws.map((e) => e.type)).toEqual(['session', 'prompt', 'update', 'end']); // one event for a row of text pieces
  });

  it.each<[string, object[], string]>([
    ['the text after the last tool call', [say('I look.'), tool('t1'), say('The answer')], 'The answer'],
    ['the last text when nothing came after the tool call', [say('The answer'), tool('t1')], 'The answer'],
    ['a late update of a known call does not cut the answer', [tool('t1'), say('The '), { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } }, say('answer')], 'The answer'],
    ['a call first heard of in an update does', [say('I look.'), { update: { sessionUpdate: 'tool_call_update', toolCallId: 't9' } }, say('The answer')], 'The answer'],
    ['no thoughts', [{ update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'PRIVATE' } } }, say('The answer')], 'The answer'],
    ['nothing of a sub-agent\'s session', [say('The '), { ...say('PRIVATE'), session: 'other' }, say('answer')], 'The answer'],
    ['two messages are two paragraphs', [say('One.', { messageId: 'a' }), say('Two', { messageId: 'b' }), say('.', { messageId: 'b' })], 'One.\n\nTwo.'],
  ])('the final text: %s', async (_name, turn, want) => {
    expect((await run({ turn })).end.text).toBe(want);
  });

  it('the log of an event has kinds and numbers, never text or a title', async () => {
    const { raws } = await run({ turn: [tool('t1', 'execute'), say('PRIVATE'), { ask: { toolCall: { toolCallId: 't1', title: 'PRIVATE' }, options: OPTIONS } }] });
    const logs = JSON.stringify(raws.map((r) => [readEvent(r).log, readEvent(r).permission]));
    expect(logs).toContain('execute');
    expect(logs).not.toContain('PRIVATE');
  });

  it.each<[object | undefined, number | null]>([
    [{ amount: 0.25, currency: 'USD' }, 0.25],
    [{ amount: 3, currency: 'EUR' }, null],
    [{ amount: '3', currency: 'USD' }, null],
    [undefined, null],
  ])('the cost %j is %j: only dollars, and what is missing is not 0', (cost, want) => {
    const e = readEvent({ type: 'update', update: { sessionUpdate: 'usage_update', used: 10, ...(cost ? { cost } : {}) } });
    expect(e).toMatchObject({ cost: want, log: { used: 10, size: null } });
    expect(e.usage).toBeUndefined();
  });
});

describe('the sign-in', () => {
  const methods = [{ id: 'term', name: 'x', type: 'terminal' }, { id: 'key', name: 'x' }];

  it('only when the adapter names a method, with its _meta', async () => {
    const r = await run({ authMethods: methods, turn: [say('a')] }, { auth: { methodId: 'key', _meta: { headless: true } } });
    expect(r.methods).toEqual(['initialize', 'authenticate', 'session/new', 'session/prompt']);
    expect(r.seen[1].params).toEqual({ methodId: 'key', _meta: { headless: true } });
    expect((await run({ authMethods: methods, turn: [say('a')] })).methods).not.toContain('authenticate');
  });

  it.each<[string, object[], string]>([
    ['two', methods, 'term (in a terminal), key'],
    ['only one', [methods[1]], 'key'],
    ['none', [], 'nothing'],
  ])('none is chosen for the user when the session needs one and the adapter names none; the reason names what it offers: %s', async (_name, authMethods, offers) => {
    const r = await run({ authMethods, needsAuth: true, turn: [say('a')] });
    expect(r.methods).toEqual(['initialize', 'session/new']);
    expect(r.end).toMatchObject({ success: false, failure: 'not-signed-in' });
    expect(r.end.error).toBe(`the agent needs a sign-in, and Ravenseat chooses none for you. It offers: ${offers}`);
  });

  it.each<[string, object, object]>([
    ['-32000 also after the sign-in the adapter names', { session: { error: { code: -32000, message: 'Authentication required' } }, authMethods: methods }, { auth: { methodId: 'key' } }],
    ['a named method that needs a terminal', { authMethods: methods }, { auth: { methodId: 'term' } }],
    ['a sign-in that fails', { authMethods: methods, authenticate: { error: { code: -32603, message: 'no key' } } }, { auth: { methodId: 'key' } }],
    ['-32000 on the prompt', { promptError: { code: -32000, message: 'expired' } }, {}],
  ])('%s: the run ends as not signed in', async (_name, script, session) => {
    const r = await run(script, session);
    expect(r.end).toMatchObject({ success: false, failure: 'not-signed-in' });
    expect(r.end.error).toBeTruthy();
  });
});

describe('model and effort', () => {
  it('are set before the prompt, the model first, and the model it says it uses is recorded', async () => {
    const r = await run({ config: CONFIG, turn: [say('a')] }, { model: 'a/big', effort: 'high' });
    expect(r.methods).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt']);
    expect(r.seen.slice(2, 4).map((m: any) => m.params)).toEqual([{ sessionId: 'fake-session', configId: 'model', value: 'a/big' }, { sessionId: 'fake-session', configId: 'effort', value: 'high' }]);
    expect(r.raws.map(readEvent).filter((e) => e.model).map((e) => [e.model, e.effort])).toEqual([['a/small', 'low'], ['a/big', 'high']]);
  });

  it('nothing is set when nothing is asked for, or when it is so already', async () => {
    const none = await run({ config: CONFIG, turn: [say('a')] });
    expect(none.methods).not.toContain('session/set_config_option');
    expect(none.raws[0]).toMatchObject({ type: 'session', inUse: { model: 'a/small', effort: 'low' } });
    expect((await run({ config: CONFIG, turn: [say('a')] }, { model: 'a/small', effort: 'low' })).methods).not.toContain('session/set_config_option');
  });

  it('an option is found by the id the adapter names, by its usual id without a category, and its values in groups', async () => {
    const grouped = { ...select('model', null, 'x', []), options: [{ group: 'g', name: 'g', options: [{ value: 'y', name: 'y' }] }] };
    expect((await run({ config: [grouped, select('reasoning_effort', null, 'low', ['low', 'high'])], turn: [say('a')] }, { model: 'y', effort: 'high' })).end.success).toBe(true);
    const r = await run({ config: [...CONFIG, select('llm', null, 'p', ['p', 'q'])], turn: [say('a')] }, { model: 'q', modelOption: 'llm' });
    expect(r.seen[2].params.configId).toBe('llm');
  });

  const many = Array.from({ length: 12 }, (_, i) => `m${i}`);
  it.each<[string, object, object, RegExp]>([
    ['a model it does not offer', { config: CONFIG }, { model: 'a/none' }, /does not offer the model a\/none\. It offers: a\/small, a\/big$/],
    ['a long list is cut', { config: [select('model', 'model', 'm0', many)] }, { model: 'z' }, /m0, m1, .*m7 and 4 more$/],
    ['no choice of model', {}, { model: 'a/big' }, /no choice of model, so a\/big cannot be set/],
    ['an effort the new model does not have', { config: CONFIG, effortsOf: { 'a/big': ['none'] } }, { model: 'a/big', effort: 'high' }, /does not offer the effort high\. It offers: none$/],
    ['the agent refuses it', { config: CONFIG, set: { error: { code: -32602, message: 'Invalid params', data: { details: 'no access' } } } }, { model: 'a/big' }, /model a\/big could not be set: Invalid params: no access$/],
    ['the agent keeps another one', { config: CONFIG, keeps: ['model'] }, { model: 'a/big' }, /model a\/big was asked for, and the agent says it uses a\/small$/],
    ['the agent does not say what it uses', { config: CONFIG, set: { configOptions: null } }, { effort: 'high' }, /effort high was asked for, and the agent says it uses an unknown one$/],
  ])('%s: the run ends before the prompt and says why', async (_name, script, session, why) => {
    const r = await run(script, session);
    expect(r.methods).not.toContain('session/prompt');
    expect(r.end).toMatchObject({ success: false, failure: 'unfinished', error: expect.stringMatching(why) });
  });

  describe('one that changes during the prompt: the work is kept, and what changed is said', () => {
    const now = (...configOptions: object[]) => ({ update: { sessionUpdate: 'config_option_update', configOptions } });
    const model = (v: string) => select('model', 'model', v, []);
    const effort = (v: string) => select('effort', 'thought_level', v, []);
    const last = (r: { raws: any[] }) => r.raws.map((e) => readEvent(e)).filter((e) => e.changed).at(-1);

    it.each<[string, object[], object]>([
      ['the model', [now(model('a/small'), effort('high'))], { model: 'a/small', effort: 'high', changed: [{ what: 'model', from: 'a/big', to: 'a/small' }] }],
      ['the effort', [now(model('a/big'), effort('low'))], { model: 'a/big', effort: 'low', changed: [{ what: 'effort', from: 'high', to: 'low' }] }],
      ['the model and back', [now(model('a/small'), effort('high')), now(model('a/big'), effort('high'))], { model: 'a/big', changed: [{ what: 'model', from: 'a/big', to: 'a/small' }, { what: 'model', from: 'a/small', to: 'a/big' }] }],
      ['an effort that is not said any more', [now(model('a/big'))], { effort: null, changed: [{ what: 'effort', from: 'high', to: null }] }],
    ])('%s', async (_name, updates, want) => {
      const r = await run({ config: CONFIG, turn: [...updates, say('a')] }, { model: 'a/big', effort: 'high' });
      expect(r.end.success).toBe(true);
      expect(last(r)).toMatchObject(want);
    });

    it('many changes of the effort do not hide a later one of the model: the latest of each kind is always kept', async () => {
      const flips = Array.from({ length: 14 }, (_, i) => now(model('a/big'), effort(i % 2 ? 'high' : 'low')));
      const { changed } = last(await run({ config: CONFIG, turn: [...flips, now(model('a/small'), effort('high')), say('a')] }, { model: 'a/big', effort: 'high' }));
      expect(changed.filter((c: any) => c.what === 'model')).toEqual([{ what: 'model', from: 'a/big', to: 'a/small' }]);
      expect(changed.filter((c: any) => c.what === 'effort').at(-1)).toEqual({ what: 'effort', from: 'low', to: 'high' });
      expect(changed.length).toBeLessThanOrEqual(10);
    });

    it('an update that changes neither, and one of a sub-agent, is no change', async () => {
      const r = await run({ config: CONFIG, turn: [now(model('a/small'), effort('low'), select('mode', 'mode', 'plan', [])), { ...now(model('a/big')), session: 'other' }, say('a')] });
      expect(last(r)).toBeUndefined();
    });

    it('it is read with the ids the adapter names, not from another option that looks like the model', async () => {
      const both = (llm: string) => [...CONFIG, select('llm', null, llm, ['p', 'q']), select('depth', null, 'd1', ['d1'])];
      const r = await run({ config: both('p'), turn: [now(...both('p')), now(...both('q')), say('a')] }, { model: 'p', modelOption: 'llm', effort: 'd1', effortOption: 'depth' });
      expect(r.raws.map((e) => readEvent(e)).filter((e) => e.model).map((e) => [e.model, e.effort])).toEqual([['p', 'd1'], ['p', 'd1'], ['p', 'd1'], ['q', 'd1']]);
      expect(last(r).changed).toEqual([{ what: 'model', from: 'p', to: 'q' }]);
    });

    it('a change that comes right behind the answer to the choice is seen before the prompt', async () => {
      const { t, raws, seen } = open({ config: CONFIG, afterSet: [model('a/small')] }, { model: 'a/big' });
      await t.start({ input: 'p' });
      await t.finish();
      expect(seen().map((m) => m.method)).not.toContain('session/prompt');
      expect(raws.at(-1).error).toMatch(/a\/big was asked for, and the agent says it uses a\/small$/);
    });
  });
});

describe('what the agent asks for', () => {
  const ask = (toolCall: object, options: object[] = OPTIONS) => ({ ask: { toolCall, options } });
  const outcomes = (r: { answers: any[] }) => r.answers.map((a) => a.result.outcome.optionId ?? a.result.outcome.outcome);

  it.each<[string, string, object[], string]>([
    ['full', 'an edit', [ask({ toolCallId: 't1', kind: 'edit' })], 'o-allow_once'],
    ['full', 'only "always"', [ask({ toolCallId: 't1' }, [OPTIONS[1]])], 'cancelled'],
    ['read-only', 'an edit', [ask({ toolCallId: 't1', kind: 'edit' })], 'o-reject_once'],
    ['read-only', 'a delete', [ask({ toolCallId: 't1', kind: 'delete' })], 'o-reject_once'],
    ['read-only', 'a move', [ask({ toolCallId: 't1', kind: 'move' })], 'o-reject_once'],
    ['read-only', 'an edit named only in the earlier call', [tool('t1', 'edit'), ask({ toolCallId: 't1' })], 'o-reject_once'],
    ['read-only', 'an edit that is called something else later', [tool('t1', 'edit'), ask({ toolCallId: 't1', kind: 'other' })], 'o-reject_once'],
    ['read-only', 'an edit with no way to refuse once', [ask({ toolCallId: 't1', kind: 'edit' }, OPTIONS.slice(0, 2))], 'cancelled'],
    ['read-only', 'a diff with no kind', [ask({ toolCallId: 't1', content: [null, { type: 'content' }, DIFF] })], 'o-reject_once'],
    ['read-only', 'a diff called a command', [ask({ toolCallId: 't1', kind: 'execute', content: [DIFF] })], 'o-reject_once'],
    ['read-only', 'a diff shown only in the earlier call', [{ update: { ...tool('t1').update, content: [DIFF] } }, ask({ toolCallId: 't1' })], 'o-reject_once'],
    ['read-only', 'a diff shown only in an update of a call named a command', [tool('t1', 'execute'), { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [null, DIFF] } }, ask({ toolCallId: 't1', kind: 'execute' })], 'o-reject_once'],
    ['read-only', 'an unknown kind without a diff', [ask({ toolCallId: 't1', kind: 'other', content: [{ type: 'content' }] })], 'o-allow_once'],
    ['full', 'a diff', [ask({ toolCallId: 't1', content: [DIFF] })], 'o-allow_once'],
    ['read-only', 'a command, such as git diff', [ask({ toolCallId: 't1', kind: 'execute' })], 'o-allow_once'],
    ['unknown', 'an edit', [ask({ toolCallId: 't1', kind: 'edit' })], 'o-reject_once'],
  ])('access %s, %s', async (access, _what, turn, want) => {
    const r = await run({ turn: [...turn, say('a')] }, { access });
    expect(outcomes(r)).toEqual([want]);
    expect(r.permissions).toEqual([{ allow: want === 'o-allow_once', item: expect.any(String), option: want.replace('o-', '') }]);
    expect(r.end.success).toBe(true);
  });

  it('two requests at once are both answered', async () => {
    const r = await run({ turn: [{ ask: [{ toolCall: { toolCallId: 't1', kind: 'edit' }, options: OPTIONS }, { toolCall: { toolCallId: 't2', kind: 'read' }, options: OPTIONS }] }, say('a')] });
    expect(outcomes(r)).toEqual(['o-reject_once', 'o-allow_once']);
  });

  it('any other request gets an error at once, so the agent goes on', async () => {
    const r = await run({ turn: [{ request: 'fs/read_text_file' }, say('a')] });
    expect(r.answers).toMatchObject([{ error: { code: -32601 } }]);
    expect(r.end.success).toBe(true);
  });
});

describe('failure paths: each one ends, and leaves no process', () => {
  const dead = { success: false, finished: true };
  const text = [say('half an answer')];

  it.each<[string, object, object, string | null, RegExp]>([
    ['it ends before initialize is answered', { initialize: 'die' }, {}, null, /ended before it had answered \(exit code 3\)/],
    ['another protocol version', { initialize: { protocolVersion: 2 } }, {}, 'unfinished', /speaks version 2 of .* speaks version 1$/],
    ['no answer to initialize', { initialize: 'silent' }, { stepMs: 5 }, 'unfinished', /did not answer initialize in time/],
    ['session/new fails', { session: { error: { code: -32603, message: 'boom' } } }, {}, 'unfinished', /opened no session: boom/],
    // Longer where an earlier step must be answered first: 5 ms ran out there on a busy machine.
    ['no answer to session/new', { session: 'silent' }, { stepMs: 250 }, 'unfinished', /did not answer session\/new in time/],
    ['a session without an id', { session: { sessionId: null } }, {}, 'unfinished', /without an id/],
    ['no answer to the choice of a model', { config: CONFIG, set: 'silent' }, { stepMs: 250, session: { model: 'a/big' } }, 'unfinished', /did not answer session\/set_config_option in time/],
    ['it dies in the middle', { turn: [...text, { die: 3 }] }, {}, null, /exit code 3/],
    ['it ends in the middle without an error', { turn: [...text, { die: 0 }] }, {}, 'unfinished', /exit code 0/],
    ['an error on the prompt', { turn: text, promptError: { code: -32603, message: 'Internal error', data: { details: 'no route' } } }, {}, 'unfinished', /Internal error: no route$/],
    ['end_turn with no text', { turn: [tool('t1')] }, {}, 'no-final-message', /^$/],
    ['end_turn with only blanks', { turn: [say(' \n')] }, {}, 'no-final-message', /^$/],
    ['a message that is too long and is no update', { turn: [{ long: 'session/other' }, { hang: true }] }, {}, 'unfinished', /too long to read/],
    ['max_tokens', { turn: text, stop: 'max_tokens' }, {}, 'unfinished', /token limit/],
    ['max_turn_requests', { turn: text, stop: 'max_turn_requests' }, {}, 'unfinished', /limit of requests/],
    ['refusal', { turn: text, stop: 'refusal' }, {}, 'unfinished', /refused/],
    ['cancelled by the agent', { turn: text, stop: 'cancelled' }, {}, 'unfinished', /cancelled/],
    ['an unknown stop reason', { turn: text, stop: 'constructor' }, {}, 'unfinished', /unknown reason: constructor/],
  ])('%s', async (_name, script, { session, ...more }: any, failure, why) => {
    const r = await run(script, session, more);
    expect(r.end).toMatchObject({ ...dead, failure });
    expect(r.end.error ?? '').toMatch(why);
  });

  it('a line that is not JSON, an unknown update and a too long update are skipped, and the run goes on', async () => {
    const r = await run({ turn: [{ raw: 'npm notice\n[1]\n\n' }, { update: { sessionUpdate: 'new_thing' } }, { long: 'session/update' }, say('a')] });
    expect(r.end).toMatchObject({ success: true, text: 'a', log: { skipped: 3 } });
  });

  it('it ignores the closed input: its tree is killed, and the good answer still counts', async () => {
    const r = await run({ turn: [say('a')], ignoresEof: true });
    expect(r.killed).toEqual([4711]);
    expect(r.end.success).toBe(true);
    expect(r.exit).toEqual({ code: 0, signal: null });
    const bad = await run({ turn: [say('a')], stop: 'refusal', ignoresEof: true });
    expect(bad.killed).toEqual([4711]);
    expect(bad.exit).toEqual({ code: null, signal: 'SIGKILL' });
  });

  it('a process that cannot be ended does not hold the run, which is then not clean', async () => {
    const r = await run({ turn: [say('a')], ignoresEof: true }, {}, { killTree: () => {} });
    expect(r.exit).toEqual({ code: null, signal: null });
  });

  it('a stop in the middle of the prompt: a cancel, an open request is cancelled, and it ends by itself', async () => {
    const x = open({ turn: [tool('t1', 'read'), { hang: true }] });
    x.on((raw) => raw.type === 'update' && x.t.stop());
    await x.t.start({ input: 'p' });
    expect(await x.t.finish()).toEqual({ code: 0, signal: null }); // its own exit, not one that counts as a good end
    expect(x.seen().at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 'fake-session' } });
    expect(readEvent(x.raws.at(-1))).toMatchObject({ success: false, failure: 'unfinished' });
    expect(x.killed).toEqual([]);
  });

  it('a request that comes after the stop is answered with cancelled', async () => {
    const x = open({ ignoresCancel: true, turn: [say('a'), { ask: { toolCall: { toolCallId: 't1' }, options: OPTIONS } }] }, { access: 'full' }, { cancelMs: 60_000 });
    x.on((raw) => raw.type === 'update' && x.t.stop());
    await x.t.start({ input: 'p' });
    await x.t.finish();
    expect(x.seen().filter((m) => m.result)).toMatchObject([{ result: { outcome: { outcome: 'cancelled' } } }]);
  });

  it('it ignores the cancel: its tree is killed', async () => {
    const x = open({ turn: [say('a'), { hang: true }], ignoresCancel: true });
    x.on((raw) => raw.type === 'update' && x.t.stop());
    await x.t.start({ input: 'p' });
    expect(await x.t.finish()).toEqual({ code: null, signal: 'SIGKILL' });
    expect(x.killed).toEqual([4711]);
  });

  it.each([['before the prompt', {}], ['at once, also in the middle of it', { now: true }]])('a stop %s kills without asking', async (_name, how) => {
    const x = open('now' in how ? { turn: [say('a'), { hang: true }] } : { session: 'silent' });
    x.on((raw) => raw.type === 'update' && x.t.stop(how));
    await x.t.start({ input: 'p' });
    if (!('now' in how)) x.t.stop();
    await x.t.finish();
    expect(x.killed).toEqual([4711]);
    expect(x.seen().map((m) => m.method)).not.toContain('session/cancel');
  });

  it('a program that does not start is said by start', async () => {
    const { EventEmitter } = await import('node:events');
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: new EventEmitter() });
    const x = open({}, {}, { spawn: () => (setImmediate(() => child.emit('error', new Error('ENOENT'))), child) });
    await expect(x.t.start({ input: 'p' })).rejects.toThrow('ENOENT');
  });
});
