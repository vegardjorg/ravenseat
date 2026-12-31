// =============================================================
// ntfyPlugin.test.ts: the shipped plugin folder hooks-examples/ntfy (PLUGIN-DISCORD-1): a ping with a count, and with a setting on the
// text of each question. The plugin's own run() and main() with a fake ntfy and the test's clock, and the real background reader
// (lib/pluginPump.js) where a batch is given again. No request leaves this machine.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginsList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PP = require(`${LIB}/pluginPump.js`);
const PM = require(`${LIB}/pluginManifest.js`);
const HC = require(`${LIB}/hookCatalog.js`);
const UH = require(`${LIB}/userHooks.js`);
const QD = require(`${LIB}/queueDiff.js`);
const N = await import('../../../../plugin/docs/queue/hooks-examples/ntfy/index.mjs');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const START = Date.parse('2026-12-25T10:00:00.000Z');
const TOPIC = 'fake-topic-1';
const manifest = JSON.parse(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'ntfy', PM.MANIFEST_FILE), 'utf8'));
const needed = (n: number) => ({ schema: 'ravenseat.hook.v1', event: 'owner.needed', counts: { waitingOnOwner: n } });
const idle = (n = 0) => ({ ...needed(n), event: 'queue.idle' });
const NEW_1 = 'Ravenseat: 1 new question waits on you';
const IDLE = 'Ravenseat: the queue is idle, nothing active or startable.';
const opened = (id: string, more: Any = {}) => ({ id: `o-${id}`, name: 'question.opened', task: 'A-1', data: { question: id, text: `The text of ${id}?`, choices: ['Blue', 'Red'], recommendation: 'Red', context: 'Not sent.', ...more } });
const answered = (id: string) => ({ id: `a-${id}`, name: 'question.answered', task: 'A-1', data: { question: id, answer: 'Red' } });
const batch = (...events: Any[]) => ({ schema: 'ravenseat.events.v1', plugin: 'ntfy', dropped: 0, events });

function setup(env: Any = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-ntfy-')));
  temps.push(root);
  const p: Any = { root, now: START, env: { NTFY_TOPIC: TOPIC, ...env }, sent: [], calls: [], fail: null };
  p.send = async (url: string, init: Any) => {
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(new URL(url).pathname).toMatch(/^\/[A-Za-z0-9_-]{1,64}$/); // ntfy answers 404 or 400 to another path
    expect(Buffer.byteLength(init.body, 'utf8')).toBeLessThanOrEqual(4_096);
    for (const v of Object.values(init.headers)) expect(v).toMatch(/^[ -~]+$/); // a header takes no other characters
    p.calls.push({ url, body: init.body, at: p.now, headers: init.headers });
    const f = p.fail?.(init.body, p.calls.length);
    if (f === 'down') throw new TypeError(`fetch failed for ${url}`);
    const headers = f?.headers ?? {};
    if (!f) p.sent.push(init.body);
    return { ok: !f, status: f?.status ?? 200, headers: { get: (h: string) => headers[h.toLowerCase()] ?? null } };
  };
  p.o = () => ({ env: p.env, dir: path.join(root, '.ravenseat', 'hooks', 'ntfy'), send: p.send, now: () => p.now, sleep: async (ms: number) => void (p.now += ms) });
  p.run = (e: Any, more: Any = {}) => N.run(e, { ...p.o(), ...more });
  p.stateFile = path.join(root, '.ravenseat', 'ntfy', 'state.json');
  p.waiting = () => JSON.parse(fs.readFileSync(p.stateFile, 'utf8')).waiting.map((x: Any) => x.about);
  return p;
}

/** The real background reader and the real rule of the pulse around p.run, on a queue in memory and the test's clock. */
function live(p: Any) {
  const folder = path.join(p.root, 'q');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'times.jsonl'), '');
  const queue: Any = { changed: new Date(p.now).toISOString(), tasks: [], question: {}, resolved: [], resolutions: {} };
  const touch = () => void (queue.changed = new Date(p.now).toISOString());
  const entry = { plugin: 'ntfy', cmd: ['node', '.ravenseat/hooks/ntfy/index.mjs'], timeoutSec: 45, required: false };
  const hooks = Object.fromEntries(manifest.events.map((e: string) => [e, [entry]]));
  const runOne = async (_w: Any, b: Any) => {
    const r = await p.run(b);
    return { exit: r.code, timedOut: false, durationSec: 0, tail: r.err ? [r.err] : [], refused: null, stdout: '' };
  };
  const pump = PP.makePump({ root: p.root, folder, log: path.join(folder, 'times.jsonl'), hooks: () => hooks, now: () => p.now, readQueue: () => ({ queue: structuredClone(queue), plans: null, mark: JSON.stringify(queue) }), runOne });
  const look = async (ms: number) => {
    for (const end = p.now + ms; p.now < end; ) {
      p.now += PP.LOOK_MS;
      pump.tick();
      await pump.settle();
    }
  };
  const ask = (...ids: string[]) => {
    touch();
    for (const id of ids) queue.question[id] = { text: `The text of ${id}?`, choices: ['Blue', 'Red'], recommendation: 'Red' };
  };
  const answer = (id: string) => {
    touch();
    queue.resolved.push(id);
    queue.resolutions[id] = { answer: 'Red', by: 'owner' };
  };
  let told: Any = null;
  /** One pulse. Returns the names of the events that fired. */
  const pulse = async (active = 1) => {
    const questions = QD.openQuestionIds(queue);
    const d = UH.pulseDecide(told, { questions, active, startable: 0 }, p.now);
    told = d.state;
    const fired = [...(d.ownerNeeded ? ['owner.needed'] : []), ...(d.idle ? ['queue.idle'] : [])].filter((e) => manifest.events.includes(e));
    for (const event of fired) await p.run({ ...needed(questions.length), event });
    return fired;
  };
  return { folder, look, ask, answer, touch, pulse };
}

describe('acceptance 3: only counts are sent until the text setting is on', () => {
  it.each([undefined, '', 'off', '0', 'false', 'no', 'onn'])('NTFY_QUESTION_TEXT=%s: a count, also for a new question', async (value) => {
    const p = setup({ NTFY_QUESTION_TEXT: value });
    expect(await p.run(needed(2))).toEqual({ code: 0, out: { note: 'ntfy: ping sent' } });
    p.now += 3 * 60_000;
    expect(await p.run(batch(opened('Q-1')))).toEqual({ code: 0 });
    expect(p.calls.map((c: Any) => [c.url, c.body])).toEqual([[`https://ntfy.sh/${TOPIC}`, 'Ravenseat: 2 questions wait on you'], [`https://ntfy.sh/${TOPIC}`, NEW_1]]);
    expect(fs.readFileSync(p.stateFile, 'utf8')).not.toMatch(/The text|Blue|A-1/); // the text is not kept either
  });

  it.each([true, false])('DISCORD-API-FIX-1: the text on in the command and off in the background reader: one question gives one count (reader first: %s)', async (readerFirst) => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    const reader = () => p.run(batch(opened('Q-1')), { env: { NTFY_TOPIC: TOPIC } });
    if (readerFirst) await reader();
    expect((await p.run(needed(1))).out.note).toMatch(readerFirst ? /no count sent/ : /^ntfy: ping sent$/);
    if (!readerFirst) await reader();
    expect(p.sent).toEqual([readerFirst ? NEW_1 : 'Ravenseat: 1 question waits on you']);
  });

  it('DISCORD-API-FIX-1: the background reader is started again with the text off: a question still gives one ping', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    await p.run(batch(opened('Q-1')));
    expect((await p.run(needed(1))).out.note).toMatch(/no count sent/);
    await p.run(batch(opened('Q-2')), { env: { NTFY_TOPIC: TOPIC } });
    expect((await p.run(needed(2))).out.note).toMatch(/no count sent/);
    expect(p.sent).toEqual([expect.stringMatching(/^Question Q-1 /), NEW_1]);
  });

  it('on: the question, its choices and the recommendation, one ping each, and no count', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    expect(await p.run(batch(opened('Q-1'), opened('Q-2', { choices: [], recommendation: 'Raven Ø' })))).toEqual({ code: 0 });
    expect((await p.run(needed(2))).out.note).toMatch(/NTFY_QUESTION_TEXT is on.*no count sent/);
    expect(p.sent).toEqual([
      'Question Q-1 (A-1)\nThe text of Q-1?\n\n1. Blue\n2. Red (recommended)\n\nAnswer it on the board.',
      'Question Q-2 (A-1)\nThe text of Q-2?\n\nRecommended: Raven Ø\n\nAnswer it on the board.',
    ]);
  });

  it('turned off again, what waits is not sent later', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    p.fail = () => 'down';
    await p.run(batch(opened('Q-1')));
    expect(p.waiting()).toEqual(['Q-1']);
    p.env.NTFY_QUESTION_TEXT = 'off';
    p.fail = null;
    await p.run(batch(opened('Q-2')));
    p.env.NTFY_QUESTION_TEXT = 'on';
    await p.run(batch(opened('Q-3')));
    expect(p.sent).toEqual([NEW_1, expect.stringMatching(/^Question Q-3 /)]);
  });
});

describe('PLUG-PING-1: a ping for each new question with the text off, and one when the queue is idle', () => {
  it('a question minutes after the first gives its own ping, many at once give one, none is told of twice, and no id, title or text is sent', async () => {
    const p = setup();
    const q = live(p);
    await q.look(4_000);
    q.ask('Q-1');
    await q.look(10_000);
    expect(p.sent).toEqual([NEW_1]);
    expect(await q.pulse()).toEqual(['owner.needed']); // it tells of the same question
    expect(p.sent).toEqual([NEW_1]);
    await q.look(3 * 60_000);
    q.ask('Q-2');
    await q.look(10_000);
    expect(p.sent).toEqual([NEW_1, NEW_1]);
    q.ask('Q-3', 'Q-4', 'Q-5');
    await q.look(10_000);
    p.now += UH.OWNER_EVERY_MS;
    q.touch();
    await q.look(10_000);
    expect(await q.pulse()).toEqual(['owner.needed']);
    expect(p.sent).toEqual([NEW_1, NEW_1, 'Ravenseat: 3 new questions wait on you']);
    expect(p.calls.map((c: Any) => c.headers)).toEqual(Array(3).fill({ Title: 'Ravenseat', Tags: 'bell' }));
  });

  it('owner.needed comes first: the background reader does not tell of that question again, but of the next one', async () => {
    const p = setup();
    const q = live(p);
    await q.look(4_000);
    q.ask('Q-1');
    await q.pulse();
    p.now += 1_000;
    q.touch(); // another change of the queue before the reader looks
    await q.look(60_000);
    expect(p.sent).toEqual(['Ravenseat: 1 question waits on you']);
    q.ask('Q-2');
    await q.look(10_000);
    expect(p.sent).toEqual(['Ravenseat: 1 question waits on you', NEW_1]);
  });

  it.each([
    [null, ['Ravenseat: 1 question waits on you']],
    ['down', [NEW_1]],
  ])('both at the same time (owner.needed: %s): the reader waits for the other ping, and sends its own only when that one failed', async (fail, sent) => {
    const p = setup();
    let reader: Any = null;
    p.fail = (_b: string, n: number) => {
      if (n > 1) return null;
      reader = p.run(batch(opened('Q-1')), { sleep: () => new Promise((r) => setImmediate(r)) });
      return fail;
    };
    await p.run(needed(1));
    expect(await reader).toEqual({ code: 0 });
    expect(p.sent).toEqual(sent);
  });

  it('an owner.needed run that was ended in the middle of its ping holds the reader up for seconds only', async () => {
    const p = setup();
    fs.mkdirSync(path.dirname(p.stateFile), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(p.stateFile), 'count.json'), JSON.stringify({ at: 0, sending: START }));
    await p.run(batch(opened('Q-1')));
    expect(p.sent).toEqual([NEW_1]);
    expect(p.now - START).toBeLessThanOrEqual(15_000);
  });

  it('a ping that fails comes with the next try or the next question; an answered one is not counted, and one that opens again is not told of again', async () => {
    const p = setup();
    p.fail = () => ({ status: 503 });
    const first = batch(opened('Q-1'));
    expect(await p.run(first)).toEqual({ code: 1, err: 'ntfy: the count of new questions was not sent (ntfy answered HTTP 503). It is tried again with the next question.' });
    p.fail = null;
    await p.run(first);
    await p.run(first);
    expect(p.sent).toEqual([NEW_1]);
    p.fail = () => 'down';
    await p.run(batch(opened('Q-2'), opened('Q-3')));
    p.fail = null;
    await p.run(batch(answered('Q-2'), opened('Q-4'), { ...opened('Q-1'), id: 'again' }));
    expect(p.sent).toEqual([NEW_1, 'Ravenseat: 2 new questions wait on you']);
  });

  it('after three failed tries owner.needed sends its count, and the reader does not tell of the same questions again', async () => {
    const p = setup();
    p.fail = () => 'down';
    for (let i = 0; i < 3; i += 1) expect((await p.run(batch(opened('Q-1')))).code).toBe(1);
    expect(await p.run(batch(opened('Q-1')))).toEqual({ code: 0 }); // the line is logged once
    p.fail = null;
    p.now += 60_000;
    expect((await p.run(needed(1))).out.note).toBe('ntfy: ping sent');
    p.now += 60_000;
    await p.run(batch(opened('Q-2')));
    expect(p.sent).toEqual(['Ravenseat: 1 question waits on you', NEW_1]);
  });

  it.each([
    ['off', undefined],
    ['off', 'fake-old'],
    ['on', undefined],
    ['on', 'fake-old'],
  ])('a background reader with no topic or another one never silences owner.needed (text %s, its topic %s)', async (value, topic) => {
    const p = setup({ NTFY_QUESTION_TEXT: value });
    await p.run(batch(opened('Q-1'))); // it had the right topic before
    await p.run(batch(opened('Q-2')), { env: { ...p.env, NTFY_TOPIC: topic } });
    p.now += 60_000;
    const before = p.calls.length;
    expect((await p.run(needed(2))).out.note).toBe('ntfy: ping sent');
    expect(p.calls.slice(before).map((c: Any) => [c.url, c.body])).toEqual([[`https://ntfy.sh/${TOPIC}`, 'Ravenseat: 2 questions wait on you']]);
    if (value === 'on') return;
    p.now += 60_000;
    await p.run(batch(opened('Q-3'))); // started again with the right topic: Q-2 was in the count
    expect(p.calls.slice(before + 1).map((c: Any) => c.body)).toEqual([NEW_1]);
    expect((await p.run(needed(3))).out.note).toMatch(/no count sent/);
  });

  it('owner.needed keeps quiet while the reader tries again after three failed tries', async () => {
    const p = setup();
    p.fail = () => 'down';
    for (let i = 0; i < 3; i += 1) await p.run(batch(opened('Q-1')));
    let direct: Any = null;
    p.fail = () => void (direct ??= p.run(needed(2)));
    await p.run(batch(opened('Q-2')));
    expect((await direct).out.note).toMatch(/no count sent/);
    expect(p.sent).toEqual(['Ravenseat: 2 new questions wait on you']);
  });

  it.each([
    ['on', [expect.stringMatching(/^Question Q-1 /),expect.stringMatching(/^Question Q-2 /)]],
    ['off', [NEW_1]],
  ])('a state file from 1.0.0 still loads (text %s)', async (value, sent) => {
    const p = setup({ NTFY_QUESTION_TEXT: value });
    fs.mkdirSync(path.dirname(p.stateFile), { recursive: true });
    const waiting = [{ about: 'Q-1', text: 'Question Q-1 (A-1)\nWhich?', tries: 1 }];
    fs.writeFileSync(p.stateFile, JSON.stringify({ waiting, seen: ['o-Q-1'], until: 0, fails: 1, mark: null, textOn: true }));
    expect(await p.run(batch(opened('Q-1'), opened('Q-2')))).toEqual({ code: 0 });
    expect(p.sent).toEqual(sent);
  });

  it.each(['on', 'off'])('one ping per idle period, with no count (text %s)', async (value) => {
    const p = setup({ NTFY_QUESTION_TEXT: value });
    const q = live(p);
    const fired = [];
    for (const active of [1, 0, 0, 0, 2, 0, 0]) fired.push(...(await q.pulse(active)));
    expect(fired).toEqual(['queue.idle', 'queue.idle']);
    expect(p.sent).toEqual([IDLE, IDLE]);
    expect((await p.run(idle(2))).out.note).toBe('ntfy: ping sent');
    expect(p.sent[2]).toBe(IDLE); // a question has had its own ping
  });

  it('the idle ping keeps quiet in a wait that ntfy asked for', async () => {
    const p = setup();
    p.fail = () => ({ status: 429, headers: { 'retry-after': '3600' } });
    await p.run(batch(opened('Q-1')));
    p.fail = null;
    expect((await p.run(idle())).out.note).toMatch(/asked to wait/);
    expect(p.calls).toHaveLength(1);
    p.now += 3_600_000;
    expect((await p.run(idle())).out.note).toBe('ntfy: ping sent');
  });
});

describe('the failure paths', () => {
  it('a text longer than the limit is cut with a mark at a whole character, and the choices are whole', () => {
    const choices = Array.from({ length: 4 }, () => 'ø'.repeat(60));
    for (const c of ['x', 'ø', '\u{1F426}']) {
      const text = N.questionText('A-1', { question: 'Q-1', text: c.repeat(4_000), choices, recommendation: choices[0] });
      expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(3_500);
      expect(text).toContain(`${c}…\n\n1. ${choices[0]} (recommended)\n2. ${choices[1]}\n3. ${choices[2]}\n4. ${choices[3]}\n\nSome of this is cut.`);
      expect(text).not.toContain('�');
    }
    const odd = N.questionText(null, { question: 'Q-1', text: 'Which?', choices: ['a'.repeat(2_000), 'b'] }); // the queue takes no such choices
    expect(odd).toContain('The choices are too long to show here.');
    expect(odd).not.toContain('aaa');
  });

  it.each([
    ['off', needed(1)],
    ['off', idle()],
    ['off', batch(opened('Q-1'))],
    ['on', batch(opened('Q-1'))],
  ])('a 429 waits as long as Retry-After says, when that fits (text %s, %j)', async (value, e: Any) => {
    const p = setup({ NTFY_QUESTION_TEXT: value });
    p.fail = (_b: string, n: number) => (n === 1 ? { status: 429, headers: { 'retry-after': '7' } } : null);
    expect((await p.run(e)).code).toBe(0);
    expect(p.calls.map((c: Any) => c.at - START)).toEqual([0, 7_000]);
    expect(p.sent).toHaveLength(1);
  });

  it('a 429 that names no time gets no wait of our own, and a count is not tried again', async () => {
    const p = setup();
    p.fail = () => ({ status: 429 });
    expect((await p.run(needed(1))).out.note).toBe('ntfy: the ping was not sent (ntfy answered HTTP 429)');
    expect([p.calls.length, p.now]).toEqual([1, START]);
    expect(N.waitOf({ headers: { get: () => null } }, START)).toBeNull();
    expect(N.waitOf({ headers: { get: () => new Date(START + 5_000).toUTCString() } }, START)).toBe(5_000);
  });

  it('a long wait: nothing is sent before it is over, then the text comes with the next question', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    p.fail = () => ({ status: 429, headers: { 'retry-after': '3600' } });
    expect(await p.run(batch(opened('Q-1')))).toEqual({ code: 1, err: expect.stringContaining('the text of question Q-1 was not sent (ntfy answered HTTP 429, and asks to wait 3600 s)') });
    p.fail = null;
    p.now += 3_599_000;
    expect((await p.run(batch(opened('Q-2')))).err).toMatch(/asked to wait/);
    await p.run(batch(opened('Q-2')));
    expect((await p.run(needed(2))).out.note).toMatch(/asked to wait.*no count sent/);
    expect(p.calls).toHaveLength(1);
    p.now += 2_000;
    expect(await p.run(batch(opened('Q-3')))).toEqual({ code: 0 });
    expect(p.sent.map((t: string) => t.slice(9, 12))).toEqual(['Q-1', 'Q-2', 'Q-3']);
  });

  it('the wait belongs to the topic: another address is used at once, and the file holds a hash only', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    p.fail = () => ({ status: 429, headers: { 'retry-after': '3600' } });
    await p.run(batch(opened('Q-1')));
    p.fail = null;
    p.env.NTFY_TOPIC = 'https://ntfy.example.org/fake-own';
    expect(await p.run(batch(opened('Q-2')))).toEqual({ code: 0 });
    expect(p.calls.slice(1).map((c: Any) => [c.url, c.body.slice(9, 12)])).toEqual([[p.env.NTFY_TOPIC, 'Q-1'], [p.env.NTFY_TOPIC, 'Q-2']]);
    expect(fs.readFileSync(p.stateFile, 'utf8')).not.toMatch(/fake-|example/);
  });

  it.each([[{ status: 503 }, 'HTTP 503'], ['down', 'does not answer'], [{ status: 413 }, 'HTTP 413']])('a text that always fails (%j) does not stop the others, is named, and is given up; a count is sent in its place', async (fail, why) => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    p.fail = (body: string) => (body.startsWith('Question Q-1 ') ? fail : null);
    const first = batch(opened('Q-1'), opened('Q-2'));
    expect(await p.run(first)).toEqual({ code: 1, err: expect.stringMatching(new RegExp(`the text of question Q-1 was not sent .*${why}`)) });
    await p.run(first); // Ravenseat gives the batch again, and Q-2 is not sent again
    expect((await p.run(needed(1))).out.note).toMatch(/no count sent/); // its tries are not over
    expect(p.sent).toHaveLength(1);
    await p.run(first);
    expect(p.sent.slice(1)).toEqual(['Ravenseat: 1 question waits on you']);
    expect((await p.run(needed(2))).out.note).toBe('ntfy: ping sent');
    expect(p.sent.slice(2)).toEqual(['Ravenseat: 2 questions wait on you']);
    expect(await p.run(batch(opened('Q-3')))).toEqual({ code: 0 });
    expect(p.sent).toHaveLength(4);
    expect(p.waiting()).toEqual([]);
  });

  it('one that was answered in the meantime is not sent; a refused topic says so', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    p.fail = () => ({ status: 403 });
    expect((await p.run(batch(opened('Q-1')))).err).toMatch(/HTTP 403\)\. The topic does not let you write to it\.$/);
    p.fail = null;
    await p.run(batch(answered('Q-1'), opened('Q-2')));
    expect(p.sent.map((t: string) => t.slice(9, 12))).toEqual(['Q-2']);
  });

  it('ntfy is down for a day: one log line, the plugin is not paused, and what is still open comes after it', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    const { folder, look, ask, answer } = live(p);
    await look(4_000);
    p.fail = () => 'down';
    for (let i = 1; i <= 8; i += 1) {
      ask(`Q-${i}`);
      await look(60_000);
    }
    answer('Q-1');
    p.fail = null;
    await look(60_000);
    expect(p.sent.map((t: string) => t.slice(9, 12)).sort()).toEqual(['Q-2', 'Q-3', 'Q-4', 'Q-5', 'Q-6', 'Q-7', 'Q-8']);
    const rows = fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(rows.map((r: Any) => r.stderr)).toEqual([expect.stringContaining('the text of question Q-1 was not sent (ntfy does not answer)')]);
    expect(PP.pausedBy(folder, 'ntfy')).toBeNull();
  });

  it('the real entry says what is missing in one note, and neither it nor a file ever holds the topic', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    const said: string[] = [];
    const go = (e: Any, env: Any = p.env) => N.main({ stdin: [JSON.stringify(e)] as Any, print: (l: string) => said.push(l), warn: (l: string) => said.push(`! ${l}`), ...p.o(), env } as Any);
    expect(await go(needed(1), {})).toBe(0);
    expect(await go(needed(1), { NTFY_TOPIC: 'http://example.com/x' })).toBe(0);
    expect(await go({ ...needed(1), event: 'after.merge' })).toBe(0);
    expect(await go('x')).toBe(0);
    expect(await go(batch(opened('Q-0')), { NTFY_QUESTION_TEXT: 'on' })).toBe(1);
    p.fail = () => 'down';
    for (const id of ['Q-1', 'Q-2', 'Q-3']) expect(await go(batch(opened(id)))).toBe(1);
    expect(await go(needed(1))).toBe(0); // the reader's tries are over
    expect(said).toEqual([
      '{"note":"ntfy: NTFY_TOPIC is not set, nothing sent"}',
      '{"note":"ntfy: NTFY_TOPIC is not a topic name or an https URL, nothing sent"}',
      '{"note":"ntfy: runs on owner.needed and queue.idle, not after.merge; nothing sent"}',
      expect.stringContaining('the input is not'),
      expect.stringMatching(/^! ntfy: NTFY_TOPIC is not set where the queue runs/),
      expect.stringMatching(/^! ntfy: the text of question Q-0 was not sent/),
      expect.stringMatching(/^! ntfy: the text of question Q-2 was not sent/), // the one with the fewest tries goes first
      expect.stringMatching(/^! ntfy: the text of question Q-3 was not sent/),
      '{"note":"ntfy: the ping was not sent (ntfy does not answer)"}',
    ]);
    expect(said.join() + fs.readFileSync(p.stateFile, 'utf8')).not.toContain(TOPIC);
  });

  it('an address without a topic is refused, and one with ?auth= is used and never printed or written', async () => {
    for (const url of ['https://ntfy.sh/', 'https://ntfy.sh', 'https://ntfy.sh/?auth=fake-auth', 'https://ntfy.sh//']) expect(N.topicUrl(url), url).toBeNull();
    const p = setup({ NTFY_TOPIC: 'https://ntfy.sh/' });
    expect((await p.run(needed(1))).out.note).toBe('ntfy: NTFY_TOPIC is not a topic name or an https URL, nothing sent');
    p.env = { NTFY_TOPIC: 'https://ntfy.example.org/t?auth=fake-auth', NTFY_QUESTION_TEXT: 'on' };
    p.fail = () => ({ status: 403 });
    const said = [await p.run(batch(opened('Q-1'))), await p.run(needed(1))];
    expect(p.calls[0].url).toBe(p.env.NTFY_TOPIC);
    expect(JSON.stringify(said) + fs.readFileSync(p.stateFile, 'utf8')).not.toMatch(/fake-auth|example/);
  });

  it('a state file that cannot be saved gives one line, and leaves no tmp file', async () => {
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    const rename = async () => Promise.reject(Object.assign(new Error('no'), { code: 'EBUSY' }));
    expect(await p.run(batch(opened('Q-1')), { rename })).toEqual({ code: 1, err: 'ntfy: its state file could not be read or saved.' });
    expect(fs.readdirSync(path.dirname(p.stateFile))).toEqual(['.gitignore']);
  });
});

describe('the retired sample ntfy-owner-needed, and the file of the plugin', () => {
  it('is not in the catalog; a copy in use goes on, is listed with ntfy as the way on, and can be turned off', () => {
    const p = setup();
    const name = 'ntfy-owner-needed';
    const way = `${name} no longer ships with Ravenseat: ntfy does the same and more. Turn that on with: ravenseat plugins enable ntfy. A copy of ${name} that is on goes on working until you turn it off with: ravenseat plugins disable ${name}`;
    expect([...HC.SAMPLES, ...HC.folderSamples()].map((s: Any) => s.name)).not.toContain(name);
    expect(HC.catalogLines().join('\n')).not.toContain(name);
    expect(fs.existsSync(path.join(HC.SAMPLE_DIR, `${name}.mjs`))).toBe(false);

    const configFile = path.join(p.root, 'queue.config.json');
    const copy = path.join(p.root, '.ravenseat', 'hooks', `${name}.mjs`);
    const text = `${JSON.stringify({ hooks: { 'owner.needed': [{ cmd: ['node', `.ravenseat/hooks/${name}.mjs`], required: false }] } }, null, 2)}\n`;
    fs.writeFileSync(configFile, text);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, `// ${name} 1.0.0: my copy\n`);
    const cfg = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
    const o = { root: p.root, configFile, env: p.env };

    const ran: Any[] = [];
    const run = (x: Any) => (ran.push(x), { ok: true, exit: 0, stdout: '', tail: [] });
    expect(UH.runAll('owner.needed', needed(1), { hooks: UH.readHooks(cfg()).hooks, root: p.root, run }).map((r: Any) => [r.hook, r.ok])).toEqual([[`${name}.mjs`, true]]);
    expect(ran).toHaveLength(1);

    const { installed } = pluginsList({ ...o, folder: p.root });
    expect(installed.map((x: Any) => [x.name, x.on])).toEqual([[name, ['owner.needed']]]);
    expect(installed[0].notices.filter((l: string) => l.includes('ntfy'))).toEqual([way]);
    expect(HC.enableSample(name, o)).toEqual({ code: 1, lines: [way] });
    expect(fs.readFileSync(configFile, 'utf8')).toBe(text);

    expect(HC.enableSample('ntfy', o).code).toBe(0);
    expect(HC.disableSample(name, o).code).toBe(0);
    expect(cfg().hooks['owner.needed'].map((e: Any) => e.cmd[1])).toEqual(['.ravenseat/hooks/ntfy/index.mjs']);
    expect(fs.existsSync(copy)).toBe(true);
  });

  it('asks for no power, ships as a folder, and takes a topic name, an https URL, or http only on this machine', async () => {
    const { plugin, error } = PM.checkManifest(manifest);
    expect(error).toBeNull();
    expect(plugin).toMatchObject({ name: 'ntfy', wants: [], unknownNeeds: [], laterEvents: [], canBlock: false });
    expect(plugin.env.map((e: Any) => [e.name, e.required])).toEqual([['NTFY_TOPIC', true], ['NTFY_QUESTION_TEXT', false]]);
    expect(HC.folderSamples().map((s: Any) => s.name)).toContain('ntfy');
    expect(N.topicUrl(TOPIC)).toBe(`https://ntfy.sh/${TOPIC}`);
    for (const v of ['https://ntfy.example.org/fake-t', 'http://localhost:8080/t']) expect(N.topicUrl(v), v).toBe(v);
    for (const v of ['http://example.org/t', 'https://a:b@example.org/t', 'a b', '']) expect(N.topicUrl(v), v).toBeNull();
  });
});
