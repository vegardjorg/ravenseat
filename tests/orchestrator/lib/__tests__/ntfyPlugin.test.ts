// =============================================================
// ntfyPlugin.test.ts: the shipped plugin folder hooks-examples/ntfy (PLUGIN-DISCORD-1): a ping with a count, and with a setting on the
// text of each question. The plugin's own run() and main() with a fake ntfy and the test's clock, and the real background reader
// (lib/pluginPump.js) where a batch is given again. No request leaves this machine.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PP = require(`${LIB}/pluginPump.js`);
const PM = require(`${LIB}/pluginManifest.js`);
const HC = require(`${LIB}/hookCatalog.js`);
const UH = require(`${LIB}/userHooks.js`);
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
    p.calls.push({ url, body: init.body, at: p.now });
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

describe('acceptance 3: only counts are sent until the text setting is on', () => {
  it.each([undefined, '', 'off', '0', 'false', 'no', 'onn'])('NTFY_QUESTION_TEXT=%s: a count, and nothing for a question', async (value) => {
    const p = setup({ NTFY_QUESTION_TEXT: value });
    expect(await p.run(needed(2))).toEqual({ code: 0, out: { note: 'ntfy: ping sent' } });
    expect(await p.run(batch(opened('Q-1')))).toEqual({ code: 0 });
    expect(p.calls.map((c: Any) => [c.url, c.body])).toEqual([[`https://ntfy.sh/${TOPIC}`, 'Ravenseat: 2 questions wait on you']]);
    expect(fs.existsSync(p.stateFile)).toBe(false); // the text is not kept either
  });

  it('DISCORD-API-FIX-1: the text on in the command and off in the background reader: one question gives one count, whichever runs first', async () => {
    for (const readerFirst of [true, false]) {
      const p = setup({ NTFY_QUESTION_TEXT: 'on' });
      const reader = () => p.run(batch(opened('Q-1')), { env: { NTFY_TOPIC: TOPIC } });
      if (readerFirst) await reader();
      expect((await p.run(needed(1))).out.note).toBe('ntfy: ping sent');
      if (!readerFirst) await reader();
      expect(p.sent).toEqual(['Ravenseat: 1 question waits on you']);
    }
    // The reader had it on before, and was started again without it.
    const p = setup({ NTFY_QUESTION_TEXT: 'on' });
    await p.run(batch(opened('Q-1')));
    expect((await p.run(needed(1))).out.note).toMatch(/no count sent/);
    await p.run(batch(opened('Q-2')), { env: { NTFY_TOPIC: TOPIC } });
    expect((await p.run(needed(2))).out.note).toBe('ntfy: ping sent');
    expect(p.sent).toHaveLength(2);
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
    expect(p.sent).toHaveLength(1);
    expect(p.sent[0]).toMatch(/^Question Q-3 /);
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

  it.each([needed(1), batch(opened('Q-1'))])('a 429 waits as long as Retry-After says, when that fits', async (e: Any) => {
    const p = setup({ NTFY_QUESTION_TEXT: e.events ? 'on' : 'off' });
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
    const folder = path.join(p.root, 'q');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'times.jsonl'), '');
    const queue: Any = { tasks: [], question: {}, resolved: [], resolutions: {} };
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
    const ask = (id: string) => (queue.question[id] = { text: `The text of ${id}?`, choices: ['Blue', 'Red'], recommendation: 'Red' });
    await look(4_000);
    p.fail = () => 'down';
    for (let i = 1; i <= 8; i += 1) {
      ask(`Q-${i}`);
      await look(60_000);
    }
    queue.resolved.push('Q-1');
    queue.resolutions['Q-1'] = { answer: 'Red', by: 'owner' };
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
    expect(await go({ ...needed(1), event: 'queue.idle' })).toBe(0);
    expect(await go('x')).toBe(0);
    expect(await go(batch(opened('Q-0')), { NTFY_QUESTION_TEXT: 'on' })).toBe(1);
    p.fail = () => 'down';
    expect(await go(batch(opened('Q-1')))).toBe(1);
    expect(await go(needed(1), { NTFY_TOPIC: TOPIC })).toBe(0);
    expect(said).toEqual([
      '{"note":"ntfy: NTFY_TOPIC is not set, nothing sent"}',
      '{"note":"ntfy: NTFY_TOPIC is not a topic name or an https URL, nothing sent"}',
      '{"note":"ntfy: runs on owner.needed, not queue.idle; nothing sent"}',
      expect.stringContaining('the input is not'),
      expect.stringMatching(/^! ntfy: NTFY_TOPIC is not set where the queue runs/),
      expect.stringMatching(/^! ntfy: the text of question Q-0 was not sent/),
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

describe('acceptance 4: ntfy-owner-needed beside it, and the file of the plugin', () => {
  it('ntfy-owner-needed is turned on, sends and stays on as before when ntfy is on too', async () => {
    const p = setup();
    const configFile = path.join(p.root, 'queue.config.json');
    fs.writeFileSync(configFile, '{}\n');
    for (const name of ['ntfy-owner-needed', 'ntfy']) expect(HC.enableSample(name, { root: p.root, configFile, env: p.env }).code).toBe(0);
    const { hooks } = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    expect(hooks['owner.needed'].map((e: Any) => e.cmd[1])).toEqual(['.ravenseat/hooks/ntfy-owner-needed.mjs', '.ravenseat/hooks/ntfy/index.mjs']);
    const { main } = await import('../../../../plugin/docs/queue/hooks-examples/ntfy-owner-needed.mjs');
    const out: string[] = [];
    await main({ input: JSON.stringify(needed(1)), env: p.env, send: p.send, out: (l: string) => out.push(l) });
    await p.run(needed(1));
    expect(p.sent).toEqual(Array(2).fill('Ravenseat: 1 question waits on you'));
    expect(out).toEqual(['{"note":"ntfy-owner-needed: ping sent"}']);
  });

  it('ntfy-owner-needed sends nothing to an address without a topic, and says why in one line', async () => {
    const { main } = await import('../../../../plugin/docs/queue/hooks-examples/ntfy-owner-needed.mjs');
    for (const url of ['https://ntfy.sh/', 'https://ntfy.sh', 'https://ntfy.sh/?auth=fake-auth', 'https://ntfy.sh//']) {
      const calls: string[] = [];
      const out: string[] = [];
      const send = async (u: string) => (calls.push(u), { ok: true, status: 200 });
      expect(await main({ input: JSON.stringify(needed(1)), env: { NTFY_TOPIC: url }, send: send as Any, out: (l: string) => out.push(l) })).toBe(0);
      expect(calls, url).toEqual([]);
      expect(out, url).toEqual(['{"note":"ntfy-owner-needed: NTFY_TOPIC is not a topic name or an https URL, nothing sent"}']);
    }
  });

  it('asks for no power, ships as a folder, and takes the same topics as the sample', async () => {
    const { plugin, error } = PM.checkManifest(manifest);
    expect(error).toBeNull();
    expect(plugin).toMatchObject({ name: 'ntfy', wants: [], unknownNeeds: [], laterEvents: [], canBlock: false });
    expect(plugin.env.map((e: Any) => [e.name, e.required])).toEqual([['NTFY_TOPIC', true], ['NTFY_QUESTION_TEXT', false]]);
    expect(HC.folderSamples().map((s: Any) => s.name)).toContain('ntfy');
    const old = await import('../../../../plugin/docs/queue/hooks-examples/ntfy-owner-needed.mjs');
    for (const v of [TOPIC, 'https://ntfy.example.org/fake-t', 'http://localhost:80/t', 'https://ntfy.sh/', 'http://example.org/t', 'https://a:b@example.org/t', 'a b', '']) expect(N.topicUrl(v), v).toBe(old.topicUrl(v));
  });
});
