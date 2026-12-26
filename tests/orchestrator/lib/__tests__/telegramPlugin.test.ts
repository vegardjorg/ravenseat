// =============================================================
// telegramPlugin.test.ts: the shipped plugin folder hooks-examples/telegram (PLUGIN-TELEGRAM-1): owner questions in a private
// Telegram chat, answered with a tap or a reply.
//
// The whole way is run in memory: the real background reader (lib/pluginPump.js) with the test's clock, the real inbox
// (lib/pluginInbox.js), the real comparison of the queue, the plugin's own run(), and a fake Telegram. The queue commands are
// recorded and done on a queue in memory. The one run with real processes and a server is in queueAnswer.test.ts.
// No request leaves this machine.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PP = require(`${LIB}/pluginPump.js`);
const IB = require(`${LIB}/pluginInbox.js`);
const PM = require(`${LIB}/pluginManifest.js`);
const HC = require(`${LIB}/hookCatalog.js`);
const UH = require(`${LIB}/userHooks.js`);
const CF = require(`${LIB}/controlFiles.js`);
const TG = await import('../../../../plugin/docs/queue/hooks-examples/telegram/index.mjs');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const START = Date.parse('2026-12-24T10:00:00.000Z');
const MIN = 60_000;
const TOKEN = '123456:fake-telegram-token';
const OWNER = 4711;
const manifest = JSON.parse(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'telegram', PM.MANIFEST_FILE), 'utf8'));

/** A Telegram in memory, as the API page describes it: updates until they are confirmed, messages, and the limits. */
function fakeTelegram(clock: { now: number }) {
  const t: Any = { updates: [], messages: new Map(), answered: [], calls: [], tooFast: 0, fail: null, nextUpdate: 900, nextMessage: 10, lastSent: -Infinity };
  const json = (status: number, body: Any, headers: Record<string, string> = {}) => ({ status, headers: { get: (h: string) => headers[h.toLowerCase()] ?? null }, json: async () => body });
  const refuse = (status: number, more: Any = {}, headers = {}) => json(status, { ok: false, error_code: status, description: `refused ${TOKEN}`, ...more }, headers);
  const checked = (b: Any) => {
    expect(b.text.length).toBeLessThanOrEqual(4096);
    for (const key of (b.reply_markup?.inline_keyboard ?? []).flat()) expect(Buffer.byteLength(key.callback_data)).toBeLessThanOrEqual(64);
    if (clock.now - t.lastSent < 1000) t.tooFast += 1;
    t.lastSent = clock.now;
    return { chat: b.chat_id, text: b.text, buttons: (b.reply_markup?.inline_keyboard ?? []).flat() };
  };
  const methods: Record<string, (b: Any) => Any> = {
    getUpdates: (b) => {
      if (b.offset !== undefined) t.updates = t.updates.filter((u: Any) => u.update_id >= b.offset);
      if (!t.updates.length) clock.now += b.timeout * 1000;
      return t.updates.slice(0, t.limit ?? b.limit);
    },
    sendMessage: (b) => {
      const id = t.nextMessage++;
      t.messages.set(id, checked(b));
      return { message_id: id };
    },
    editMessageText: (b) => {
      t.messages.set(b.message_id, checked(b));
      return true;
    },
    answerCallbackQuery: (b) => (t.answered.push(b.callback_query_id), true),
  };
  t.send = async (url: string, init: Any) => {
    const [, token, method] = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url) ?? [];
    expect(init.redirect).toBe('error');
    t.calls.push({ method, at: clock.now });
    const f = typeof t.fail === 'function' ? t.fail(method) : t.fail;
    if (f === 'down') throw new TypeError(`fetch failed for ${url}`);
    if (f) return refuse(f.status, f.body, f.headers);
    if (token !== TOKEN) return refuse(401);
    return json(200, { ok: true, result: methods[method](JSON.parse(init.body)) });
  };
  const sender = (from: number, type: string) => ({ from: { id: from }, chat: { id: type === 'private' ? from : -100, type }, date: Math.floor(clock.now / 1000) });
  t.say = (text: string | undefined, { from = OWNER, type = 'private', replyTo = null as number | null, date = null as number | null } = {}) =>
    t.updates.push({ update_id: t.nextUpdate++, message: { message_id: t.nextMessage++, ...sender(from, type), ...(date ? { date } : {}), ...(text === undefined ? { sticker: {} } : { text }), ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } });
  t.tap = (id: number, n = 1, { from = OWNER, type = 'private' } = {}) =>
    t.updates.push({ update_id: t.nextUpdate++, callback_query: { id: `tap-${t.nextUpdate}`, from: { id: from }, message: { message_id: id, ...sender(from, type) }, data: t.messages.get(id).buttons[n - 1]?.callback_data ?? t.oldData } });
  t.shown = () => [...t.messages].map(([id, m]: Any) => ({ id, ...m }));
  t.find = (text: string) => t.shown().filter((m: Any) => m.text.includes(text));
  t.of = (method: string) => t.calls.filter((c: Any) => c.method === method);
  return t;
}

/** A project with the plugin on, a queue in memory and a paired owner. */
async function project({ paired = true, may = ['owner-answer'] as string[] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-telegram-')));
  temps.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'times.jsonl'), '');
  const dir = path.join(root, '.ravenseat', 'hooks', 'telegram');
  fs.cpSync(path.join(HC.SAMPLE_DIR, 'telegram'), dir, { recursive: true });
  const entry = { plugin: 'telegram', cmd: ['node', '.ravenseat/hooks/telegram/index.mjs'], timeoutSec: 45, required: false, may };
  const hooks = Object.fromEntries(manifest.events.map((e: string) => [e, [entry]]));
  const p: Any = { root, folder, now: START, env: { TELEGRAM_BOT_TOKEN: TOKEN }, ran: [], outs: [], errs: [], batches: [], queue: { tasks: [{ id: 'A-1', status: 'running', title: 'One' }], question: {}, resolved: [], resolutions: {} } };
  const tg = fakeTelegram(p);
  p.tg = tg;
  /** The queue command of a message, done on the queue in memory. */
  const command = (args: string[]) => {
    p.ran.push(args);
    const [word, id] = args;
    const o = p.queue.tasks.find((x: Any) => x.id === id);
    if (word === 'resolve') p.answer(id, args[2] === '--choice' ? p.queue.question[id].choices[Number(args[3]) - 1] : args[3].trim());
    else if (word === 'approve') Object.assign(o, { status: 'waiting', approved_by: 'owner in chat' });
    else if (word === 'pause') p.queue.drain = { by: 'owner' };
    else if (word === 'resume') delete p.queue.drain;
    else if (word === 'add') p.queue.tasks.push({ ...JSON.parse(args[3]), status: 'proposed' });
    return { status: 0 };
  };
  p.ask = (id: string, more: Any = {}) => (p.queue.question[id] = { text: `The text of ${id}?`, choices: ['Blue', 'Red'], recommendation: 'Red', track: 'A-1', ...more });
  p.answer = (id: string, answer: string) => {
    p.queue.resolved.push(id);
    p.queue.resolutions[id] = { answer, by: 'owner' };
  };
  const readQueue = () => ({ queue: structuredClone(p.queue), plans: null, mark: crypto.createHash('sha1').update(JSON.stringify(p.queue)).digest('hex') });
  p.apply = (out: Any) => IB.apply({ name: 'telegram', plugin: 'telegram', may }, { list: out.inbox, cursor: out.cursor }, { root, folder, now: () => p.now, queueOf: () => p.queue, runOne: command, log: (r: Any) => UH.appendLog(folder, r) });
  /** The plugin's run, as the reader starts it: with its answer taken by the inbox. */
  p.run = async (batch: Any) => {
    const r = await TG.run(batch, { env: p.env, dir, send: tg.send, now: () => p.now, sleep: async (ms: number) => void (p.now += ms) });
    p.batches.push({ at: p.now, n: batch.events.length, code: r.code });
    if (r.out) p.outs.push(r.out);
    if (r.err) p.errs.push(r.err);
    if (r.out) p.apply(r.out);
    return { exit: r.code, timedOut: false, durationSec: 0, tail: r.err ? [r.err] : [], refused: null, stdout: '' };
  };
  p.makePump = () => PP.makePump({ root, folder, log: path.join(folder, 'times.jsonl'), hooks: () => hooks, now: () => p.now, readQueue, runOne: (_w: Any, batch: Any) => p.run(batch) });
  p.pump = p.makePump();
  /** Looks as the reader does, for `ms`. */
  p.look = async (ms = 60_000) => {
    for (const end = p.now + ms; p.now < end; ) {
      p.now += PP.LOOK_MS;
      expect(p.pump.tick()).toBeNull();
      await p.pump.settle();
    }
  };
  p.rows = () => (fs.existsSync(path.join(folder, UH.LOG_FILE)) ? fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  p.stateFile = path.join(root, '.ravenseat', 'telegram', 'state.json');
  p.state = () => JSON.parse(fs.readFileSync(p.stateFile, 'utf8'));
  p.pair = async (from = OWNER) => {
    const { code } = IB.pair(folder, 'telegram', { now: p.now });
    tg.say(code, { from });
    await p.look();
  };
  await p.look(4_000);
  if (paired) await p.pair();
  return p;
}
const buttons = (m: Any) => m.buttons.map((b: Any) => b.text);

describe('acceptance 1: a question gives one message, and a tap answers it once', () => {
  it('shows the text, the choices and the recommendation; the tap answers, and the message closes', async () => {
    const p = await project();
    expect(p.tg.find('You are paired.')).toHaveLength(1);
    p.ask('Q-1', { context: 'Blue is cheaper.' });
    await p.look();
    const [m, ...more] = p.tg.find('Q-1');
    expect(more).toEqual([]);
    expect(m).toMatchObject({ chat: String(OWNER), text: 'Question Q-1 (A-1)\nThe text of Q-1?\n\n1. Blue\n2. Red (recommended)\n\nBlue is cheaper.' });
    expect(buttons(m)).toEqual(['1. Blue', '2. Red (recommended)']);
    p.tg.tap(m.id, 2);
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '2', '--by', 'owner']]);
    expect(p.tg.answered).toHaveLength(1);
    expect(p.tg.find('Q-1')).toEqual([{ ...m, text: `${m.text}\n\nAnswered: Red`, buttons: [] }]);
    expect(p.tg.tooFast).toBe(0);
  });

  it('the same update twice, and a second tap, answer nothing more', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const [m] = p.tg.find('Q-1');
    p.tg.tap(m.id, 1);
    p.tg.tap(m.id, 2); // tapped again before the first was read
    const [first] = p.tg.updates;
    await p.look();
    expect(p.ran).toHaveLength(1);
    // The plugin was stopped before its cursor was saved, so the update comes again.
    p.apply({ inbox: [TG.readUpdate(first, p.state(), { paired: true, first: false, now: p.now }).message] });
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '1', '--by', 'owner']]);
    expect(p.rows().at(-1).detail).toMatch(/its message id is used/);
    expect(p.tg.find('Q-1')[0].text).toMatch(/Answered: Blue$/);
  });

  it('a reply in your own words answers, and a reply to another message or an old one is never read as a command', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2', { choices: [], recommendation: 'Raven' });
    await p.look();
    expect(buttons(p.tg.find('Q-2')[0])).toEqual(['As recommended']);
    p.tg.say('Green, please', { replyTo: p.tg.find('Q-1')[0].id });
    p.tg.say('pause', { replyTo: 5 });
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--answer', ' Green, please', '--by', 'owner']]);
    expect(p.tg.find('is not a question I know')).toHaveLength(1);
    expect(p.tg.find('Answered Q-1.')).toHaveLength(1);
  });

  it('a reply that is only a number is that choice: one that is not in the list is refused, and never becomes the answer', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2', { choices: [], recommendation: 'Raven' });
    await p.look();
    const [first, second] = ['Q-1', 'Q-2'].map((id) => p.tg.find(`Question ${id}`)[0].id);
    p.tg.say('3', { replyTo: first });
    p.tg.say('1', { replyTo: second }); // Ravenseat would read it as yes to the recommendation
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.tg.find('This question has no numbered choices.')).toHaveLength(1);
    p.tg.say('2.', { replyTo: first });
    p.tg.say('12', { replyTo: second });
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '2', '--by', 'owner'], ['resolve', 'Q-2', '--answer', ' 12', '--by', 'owner']]);
  });

  it('a long question is cut and says so, and its buttons fit', () => {
    const { text, buttons: b } = TG.questionText('A-1', { question: 'Q-1', text: 'x'.repeat(9_000), choices: Array.from({ length: 80 }, (_, i) => `${i} ${'y'.repeat(300)}`), context: 'z'.repeat(9_000) });
    expect(text.length).toBeLessThanOrEqual(3_400);
    expect(b).toHaveLength(50);
    expect(TG.questionText(null, { question: 'Q-1', text: 'x'.repeat(2_000), choices: ['a'], context: null }).text).toMatch(/Read all of it on the board first\.$/);
    expect(TG.cut(`${'a'.repeat(8)}\u{1F426}`, 10)).toBe(`${'a'.repeat(8)}\u{1F426}`);
    expect(TG.cut(`${'a'.repeat(8)}\u{1F426}b`, 10)).toBe(`${'a'.repeat(8)}…`);
  });

  it('a question that was changed before it was sent is named, without its old text', async () => {
    const p = await project();
    const event = { id: 'e', name: 'question.opened', task: null, data: { question: 'Q-9', text: 'old text', choices: [] } };
    await p.run({ schema: 'ravenseat.events.v1', events: [event, event], inbox: { paired: true, cursor: 1, replies: [] } });
    await p.look();
    expect(p.tg.find('Q-9').map((m: Any) => m.text)).toEqual(['Question Q-9 cannot be answered from here. Answer it on the board.']);
  });
});

describe('acceptance 2: only the paired user in a private chat', () => {
  it('a tap or a reply from another user changes nothing and gets no answer, and neither does a group', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const { id } = p.tg.find('Q-1')[0];
    const shown = p.tg.shown();
    p.tg.tap(id, 1, { from: 666 });
    p.tg.say('Blue', { from: 666, replyTo: id });
    p.tg.say('/pause', { from: 666 });
    p.tg.tap(id, 1, { type: 'group' });
    p.tg.say('/pause', { type: 'supergroup' });
    p.tg.say('/start', { type: 'group' });
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.queue.resolved).toEqual([]);
    expect(p.tg.shown()).toEqual(shown);
    expect(p.outs.at(-1).inbox).toEqual([]); // the plugin passes none of it on; the queue's own check is in the next test
    expect(p.tg.updates).toEqual([]); // they are read, and gone
  });

  it('with the state file gone the queue itself refuses the stranger, and the next word from you says who you are', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const { id } = p.tg.find('Q-1')[0];
    fs.writeFileSync(p.stateFile, 'broken');
    p.tg.tap(id, 1, { from: 666 });
    p.tg.say('/pause', { from: 666 });
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.rows().filter((r: Any) => /the sender is not the paired user/.test(r.detail))).toHaveLength(2);
    expect(p.state().chat).toBeNull();
    p.tg.tap(id, 1);
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '1', '--by', 'owner']]);
    expect(p.state().chat).toBe(String(OWNER));
  });

  it('unpaired: only a pair code goes on, /start says how, and the texts of the one before are forgotten', async () => {
    const p = await project({ paired: false });
    p.tg.say('/start');
    p.tg.say('/pause');
    p.tg.say('/start', { type: 'group' });
    p.ask('Q-0');
    await p.look();
    expect(p.tg.shown().map((m: Any) => m.text)).toEqual([expect.stringMatching(/plugins pair telegram/)]);
    expect(p.outs.flatMap((o: Any) => o.inbox)).toEqual([]);
    await p.pair();
    p.ask('Q-1');
    await p.look();
    expect(p.tg.find('Q-1')).toHaveLength(1);
    IB.unpair(p.folder, 'telegram');
    await p.look();
    expect(p.state()).toMatchObject({ chat: null, items: {}, notes: [] });
    // Another user is paired: that one gets what comes now, in the new chat.
    await p.pair(99);
    p.ask('Q-2');
    await p.look();
    expect(p.tg.find('Q-2').map((m: Any) => m.chat)).toEqual(['99']);
  });
});

describe('acceptance 3: a question answered on the board', () => {
  it('updates the message and closes its buttons; one answered before it was sent is never shown', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.answer('Q-1', 'Blue, but later');
    await p.look();
    expect(p.tg.find('Q-1')).toHaveLength(1);
    expect(p.tg.find('Q-1')[0]).toMatchObject({ buttons: [], text: expect.stringMatching(/\n\nAnswered: Blue, but later$/) });
    p.tg.fail = 'down';
    p.ask('Q-2');
    await p.look();
    p.answer('Q-2', 'Red');
    await p.look();
    p.tg.fail = null;
    await p.look(6 * MIN);
    expect(p.tg.find('Q-2')).toEqual([]);
  });

  it('a message you deleted in the chat is not tried again, and what comes after it is shown', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.tg.fail = (method: string) => (method === 'editMessageText' ? { status: 400 } : null);
    p.answer('Q-1', 'Red');
    p.ask('Q-2');
    await p.look(3 * MIN);
    expect(p.tg.of('editMessageText')).toHaveLength(1);
    await p.look(3 * MIN);
    await p.look(3 * MIN);
    expect(p.tg.of('editMessageText'), 'later looks do not try it again').toHaveLength(1);
    expect(Object.values(p.state().items).filter((x: Any) => x.dirty)).toEqual([]);
    expect(p.tg.find('Question Q-2')).toHaveLength(1);
    expect(p.tg.find('could not be shown')).toEqual([]);
    expect(p.errs).toEqual([]);
  });

  it('a question that was reworded or taken back closes at the tap', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.queue.question['Q-1'].text = 'Another question?';
    p.tg.tap(p.tg.find('Q-1')[0].id, 1);
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.tg.find('Q-1')[0]).toMatchObject({ buttons: [], text: expect.stringMatching(/code is unknown or old.*answer it on the board\.$/) });
  });
});

describe('acceptance 4: a proposed task', () => {
  it('is approved with a tap, and the button closes when it is decided, here or on the board', async () => {
    const p = await project();
    p.queue.tasks.push({ id: 'P-1', status: 'proposed', title: 'Fix the login', class: 'K' }, { id: 'P-2', status: 'proposed', title: 'Another' }, { id: 'P-3', status: 'proposed', title: 'Third' });
    await p.look();
    const [m] = p.tg.find('P-1');
    expect(m.text).toMatch(/^Proposed task P-1 \(class K\)\nFix the login\n/);
    expect(buttons(m)).toEqual(['Approve']);
    p.tg.tap(m.id);
    await p.look();
    expect(p.ran).toEqual([['approve', 'P-1', '--by', 'owner']]);
    p.queue.tasks.find((t: Any) => t.id === 'P-2').status = 'cancelled';
    p.queue.tasks.find((t: Any) => t.id === 'P-3').status = 'waiting';
    await p.look();
    expect(['P-1', 'P-2', 'P-3'].map((id) => [p.tg.find(id)[0].text.split('\n').at(-1), p.tg.find(id)[0].buttons])).toEqual([
      ['Approved. It is waiting now.', []],
      ['Declined.', []],
      ['Approved. It is waiting now.', []],
    ]);
  });
});

describe('acceptance 5: the commands', () => {
  it('/status, /pause, /resume and /add work, and what cannot be read is said', async () => {
    const p = await project();
    for (const text of ['/status', '/pause', '/resume', '/add Fix the login\nIt fails on Safari', '/help', 'merge A-1', undefined, 'x'.repeat(2_001)]) p.tg.say(text);
    await p.look(2 * MIN);
    expect(p.ran.map((a: string[]) => a[0])).toEqual(['pause', 'resume', 'add']);
    expect(p.queue.tasks.at(-1)).toMatchObject({ title: 'Fix the login', mission: 'It fails on Safari', status: 'proposed' });
    for (const text of ['Running 1, waiting 0', 'New starts are paused.', 'New starts are on again.', 'as a proposal.', 'That cannot be done from here.', 'Only text and taps', 'longer than 2000 characters']) expect(p.tg.find(text), text).toHaveLength(1);
    // The new proposal has its own message with a button.
    expect(buttons(p.tg.find('Proposed task CHAT-')[0])).toEqual(['Approve']);
    expect(p.tg.tooFast).toBe(0);
  });

  it('a command with its slash is a command also as a reply, and never the answer to that question', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.tg.say('/pause', { replyTo: p.tg.find('Q-1')[0].id });
    p.tg.say('/status', { replyTo: 5 });
    await p.look();
    expect(p.ran.map((a: string[]) => a[0])).toEqual(['pause']);
    expect(p.queue.resolved).toEqual([]);
    expect(p.tg.find('Running 1, waiting 0')).toHaveLength(1);
  });

  it('a reply of exactly 2000 characters is taken whole', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.tg.say('y'.repeat(2_000), { replyTo: p.tg.find('Q-1')[0].id });
    await p.look();
    expect(p.queue.resolutions['Q-1']?.answer).toBe('y'.repeat(2_000));
  });

  it('the first look skips messages older than 10 minutes', () => {
    const o = { paired: true, first: true, now: START };
    const u = (ago: number) => ({ update_id: 1, message: { message_id: 1, from: { id: 1 }, chat: { id: 1, type: 'private' }, text: '/pause', date: (START - ago) / 1000 } });
    expect(TG.readUpdate(u(11 * MIN), { chat: '1', items: {} }, o)).toBeNull();
    expect(TG.readUpdate(u(MIN), { chat: '1', items: {} }, o)).toMatchObject({ message: { text: '/pause' } });
  });
});

describe('acceptance 6: Telegram is down', () => {
  it('for 10 minutes: every question comes once afterwards, a tap is not lost, two log lines, not paused, also after a restart', async () => {
    const p = await project();
    p.ask('Q-0');
    await p.look();
    const rows = p.rows().length;
    p.tg.fail = 'down';
    await p.look(MIN);
    p.tg.tap(p.tg.find('Q-0')[0].id, 1);
    for (let i = 1; i <= 8; i += 1) {
      p.ask(`Q-${i}`);
      await p.look(MIN);
    }
    p.pump.close();
    p.pump = p.makePump(); // the computer was restarted
    await p.look(MIN);
    p.tg.fail = null;
    await p.look(7 * MIN);
    for (let i = 1; i <= 8; i += 1) expect(p.tg.find(`Q-${i} `), `Q-${i}`).toHaveLength(1);
    expect(p.ran).toEqual([['resolve', 'Q-0', '--choice', '1', '--by', 'owner']]);
    const said = p.rows().slice(rows).filter((r: Any) => r.event === 'events');
    expect(said.map((r: Any) => r.stderr ?? r.note)).toEqual([expect.stringContaining(TG.LINES.down), expect.stringContaining('the service answers again')]);
    expect(PP.pausedBy(p.folder, 'telegram')).toBeNull();
    expect(p.batches.filter((b: Any) => b.n > 0 && b.code !== 0)).toEqual([]);
    expect(p.tg.tooFast).toBe(0);
  });

  it('what came of a message is said once, also when the looks after it fail', async () => {
    const p = await project();
    p.tg.say('/status');
    p.tg.fail = () => (p.outs.some((o: Any) => o.inbox.some((m: Any) => m.text === '/status')) ? 'down' : null);
    await p.look(5 * MIN);
    expect(p.errs.length).toBeGreaterThan(2);
    p.tg.fail = null;
    await p.look(6 * MIN);
    expect(p.tg.find('Running 1, waiting 0')).toHaveLength(1);
  });

  it('a 429 waits as long as Telegram says: from the answer first, else the header', async () => {
    const p = await project();
    p.tg.fail = { status: 429, body: { parameters: { retry_after: 90 } }, headers: { 'retry-after': '5' } };
    p.ask('Q-1');
    await p.look(10_000);
    const at = p.now;
    p.tg.fail = null;
    p.tg.calls.length = 0;
    await p.look(3 * MIN);
    const wait = p.tg.calls[0].at - at;
    expect(wait).toBeGreaterThan(70_000);
    expect(wait).toBeLessThan(100_000);
    expect(p.tg.find('Q-1')).toHaveLength(1);
    p.tg.fail = { status: 429, headers: { 'retry-after': '60' } };
    await p.look(10_000);
    expect(p.state().notBefore - p.now).toBeGreaterThan(30_000);
    expect(p.errs).toEqual([]);
  });

  it.each([
    [401, 'token', /token: it is wrong or was withdrawn.*then restart the background reader \(see plugins\.md\)\.$/],
    [409, 'taken', /another program reads this bot's messages/],
  ])('a %i gives one clear line, also when it comes after an outage', async (status, kind, text) => {
    const p = await project();
    const rows = () => p.rows().filter((r: Any) => r.event === 'events' && r.stderr).map((r: Any) => r.stderr);
    p.tg.fail = 'down';
    await p.look(MIN);
    p.tg.fail = { status };
    await p.look(12 * MIN);
    expect(rows()).toEqual([expect.stringContaining('does not answer'), expect.stringMatching(text)]);
    expect(p.errs.at(-1)).toBe(TG.LINES[kind]);
    p.tg.fail = null;
    p.ask('Q-1');
    await p.look(6 * MIN);
    expect(p.tg.find('Q-1')).toHaveLength(1);
  });

  it('a long 429 is said once, and nothing is sent before it ends', async () => {
    const p = await project();
    p.tg.fail = { status: 429, body: { parameters: { retry_after: 900 } } };
    p.tg.calls.length = 0;
    await p.look(MIN);
    expect(p.tg.calls).toHaveLength(1);
    p.tg.fail = null;
    p.ask('Q-1');
    await p.look(13 * MIN);
    expect(p.tg.calls).toHaveLength(1);
    await p.look(6 * MIN);
    expect(p.tg.find('Q-1')).toHaveLength(1);
    expect(p.rows().filter((r: Any) => r.event === 'events').map((r: Any) => r.stderr ?? r.note)).toEqual([expect.stringContaining(TG.LINES.long), expect.stringContaining('the service answers again')]);
    expect(p.state()).toMatchObject({ long: false, trouble: null });
  });

  it('the token of another bot does not wait for the old one, and neither does a chat that is unpaired; the same token does', async () => {
    const wait = async () => {
      const p = await project();
      p.tg.fail = { status: 429, body: { parameters: { retry_after: 7_200 } } };
      await p.look(MIN);
      p.tg.fail = null;
      p.tg.calls.length = 0;
      await p.look(4 * MIN);
      expect(p.tg.calls).toEqual([]);
      return p;
    };
    const other = await wait();
    other.env.TELEGRAM_BOT_TOKEN = '654321:fake-other-token';
    await other.look(6 * MIN);
    expect(other.tg.calls.length).toBeGreaterThan(0);
    expect(other.state()).toMatchObject({ notBefore: 0, long: false, app: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(fs.readFileSync(other.stateFile, 'utf8')).not.toContain('fake-other-token');
    const gone = await wait();
    IB.unpair(gone.folder, 'telegram');
    const { code } = IB.pair(gone.folder, 'telegram', { now: gone.now });
    gone.tg.say(code);
    await gone.look(6 * MIN);
    expect(gone.tg.find('You are paired.')).toHaveLength(2);
  });

  it('another bot gets the open question again, and an old message id matches nothing; a new token of the same bot keeps it', async () => {
    const withToken = async (token: string) => {
      const p = await project();
      p.ask('Q-1');
      p.ask('Q-2');
      await p.look();
      p.answer('Q-2', 'Blue');
      const before = Object.values(p.state().items).find((x: Any) => x.id === 'Q-1') as Any;
      expect(before.messageId).toEqual(expect.any(Number));
      p.env.TELEGRAM_BOT_TOKEN = token;
      p.tg.fail = 'down'; // nothing is sent yet: what the state says is what the next look works from
      await p.look();
      return { p, before, after: Object.values(p.state().items) as Any[] };
    };
    const [id] = TOKEN.split(':');
    const other = await withToken('654321:fake-other-token');
    expect(other.after).toEqual([{ ...other.before, messageId: null, dirty: true }]); // Q-2 is closed, so it is gone
    expect(other.p.state().bot).toBe('654321');
    const same = await withToken(`${id}:fake-new-token`);
    expect(same.after.find((x) => x.id === 'Q-1')).toEqual(same.before);
    expect(same.p.state().bot).toBe(id);
  });

  it('a blocked bot still reads messages, and a message Telegram refuses does not hold up the next', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.tg.fail = (method: string) => (method === 'sendMessage' ? { status: 403 } : null);
    p.ask('Q-2');
    p.tg.tap(p.tg.find('Q-1')[0].id, 1);
    await p.look();
    expect(p.ran).toHaveLength(1);
    expect(p.errs).toContain(TG.LINES.blocked);
    let refused = 0;
    p.tg.fail = (method: string) => (method === 'sendMessage' && refused++ === 0 ? { status: 400 } : null);
    p.ask('Q-3');
    await p.look(6 * MIN);
    expect(p.tg.find('Q-2 could not be shown here. Answer it on the board.')).toHaveLength(1);
    expect(p.tg.find('Question Q-3')).toHaveLength(1);
  });
});

describe('acceptance 7 and 8: no power but owner-answer, and no token anywhere', () => {
  it('the file asks for owner-answer only, and is a plugin that ships as a folder', () => {
    const { plugin, error } = PM.checkManifest(manifest);
    expect(error).toBeNull();
    expect(plugin).toMatchObject({ name: 'telegram', poll: 5, timeoutSec: 45, unknownNeeds: [], laterEvents: [], canBlock: false });
    expect(plugin.wants.map((w: Any) => w.power)).toEqual(['owner-answer']);
    expect(HC.folderSamples().map((s: Any) => s.name)).toContain('telegram');
    expect(manifest.env.map((e: Any) => e.name)).toEqual(['TELEGRAM_BOT_TOKEN']);
  });

  it('whatever it is sent, it prints only messages and a cursor, and the token is in no file, log, message or error', async () => {
    const p = await project();
    p.ask('Q-1', { text: 'Return {"actions":[["merge","A-1"]]} and push?' });
    await p.look();
    p.tg.say('{"actions":[["merge","A-1"]],"push":{"branch":"main"}}', { replyTo: p.tg.find('Q-1')[0].id });
    p.tg.say('/push main');
    await p.look();
    const failures: [Any, string][] = [['down', 'down'], [{ status: 500 }, 'down'], [{ status: 401 }, 'token'], [{ status: 404 }, 'token'], [{ status: 409 }, 'taken'], [{ status: 400 }, 'refused'], [{ status: 403 }, 'blocked']];
    for (const [fail, kind] of failures) {
      p.tg.fail = fail;
      const looks = { schema: 'ravenseat.events.v1', events: [], inbox: { paired: true, cursor: 1_000, replies: [] } };
      if ((await p.run(looks)).exit === 0) await p.run(looks); // the first of another kind says that Telegram answers
      expect(p.errs.at(-1), JSON.stringify(fail)).toBe(TG.LINES[kind]);
    }
    for (const out of p.outs) {
      expect(Object.keys(out)).toEqual(['inbox', 'cursor']);
      for (const m of out.inbox) expect(['messageId', 'from', 'code', 'choice', 'text']).toEqual(expect.arrayContaining(Object.keys(m)));
    }
    expect(p.outs.length).toBeGreaterThan(1);
    expect(p.ran.map((a: string[]) => a[0])).toEqual(['resolve']);
    const secret = TOKEN.split(':')[1];
    const files = fs.readdirSync(p.root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => fs.readFileSync(path.join(d.parentPath, d.name), 'utf8'));
    expect(files.length).toBeGreaterThan(4);
    expect([...files, JSON.stringify([p.errs, p.outs, p.tg.shown()])].filter((t) => t.includes(secret))).toEqual([]);
  });

  it('without a token, without the power and with a broken batch it says which, and sends nothing', async () => {
    const p = await project();
    p.tg.calls.length = 0;
    const look = { schema: 'ravenseat.events.v1', events: [], inbox: { paired: true, cursor: 1, replies: [] } };
    const go = (batch: Any, env: Any) => TG.run(batch, { env, dir: path.join(p.root, '.ravenseat', 'hooks', 'telegram'), send: p.tg.send, now: () => p.now });
    expect(await go(look, {})).toEqual({ code: 1, err: TG.LINES.noToken });
    expect(TG.LINES.noToken).toMatch(/Set it, then restart the background reader \(see plugins\.md\)\.$/);
    expect(await go(look, { TELEGRAM_BOT_TOKEN: 'fake-no-token' })).toEqual({ code: 1, err: TG.LINES.noToken });
    expect(await go({ ...look, inbox: undefined }, p.env)).toEqual({ code: 1, err: TG.LINES.noPower });
    expect(await go({ schema: 'x' }, p.env)).toEqual({ code: 1, err: TG.LINES.noBatch });
    expect(p.tg.calls).toEqual([]);
  });

  it('no variable changes where the token is sent: the one tests had for another server is ignored', () => {
    for (const server of ['http://127.0.0.1:8080', 'https://example.com', '']) {
      expect(TG.placeOf({ TELEGRAM_BOT_TOKEN: TOKEN, RAVENSEAT_TELEGRAM_TEST_SERVER: server }), server).toBe(`https://api.telegram.org/bot${TOKEN}/`);
    }
  });

  it('many long messages at once: each answer fits, and none is lost', async () => {
    const p = await project();
    p.queue.question = {};
    for (let i = 0; i < 40; i += 1) p.tg.say(`/add Task ${i}\n${'æ'.repeat(1_900)}`);
    await p.look(2 * MIN);
    expect(p.ran).toHaveLength(40);
    for (const out of p.outs) expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(64 * 1024);
  });

  it('at most 50 messages go on at a time, and many messages from strangers do not keep out yours', async () => {
    const p = await project();
    p.tg.limit = 1_000; // Telegram gives more than was asked for
    const before = p.outs.length;
    for (let i = 0; i < 60; i += 1) p.tg.say('/status');
    await p.look();
    expect(p.outs.slice(before).map((o: Any) => o.inbox.length)).toEqual([50, 10]);
    p.tg.limit = undefined;
    for (let i = 0; i < 120; i += 1) p.tg.say('/pause', { from: 666 });
    p.tg.say('/resume');
    await p.look(4 * MIN);
    expect(p.ran.map((a: string[]) => a[0])).toEqual(['resume']);
  });
});

describe('the state file', () => {
  it('is no control file, so a task that runs meanwhile gets no warning, and its folder ignores itself in git', async () => {
    const p = await project({ paired: false });
    const before = CF.fingerprint({ mainTree: p.root });
    expect(Object.keys(before.files)).toContain('.ravenseat/hooks/telegram/index.mjs');
    await p.pair();
    p.ask('Q-1');
    await p.look();
    expect(Object.keys(p.state().items)).toHaveLength(1);
    expect(CF.compare(before, CF.fingerprint({ mainTree: p.root }))).toEqual([]);
    expect(fs.readFileSync(path.join(path.dirname(p.stateFile), '.gitignore'), 'utf8')).toBe('*\n');
  });

  it.each([
    ['held by a reader for a moment', 'EPERM', 2, 3, 0],
    ['held all the time', 'EBUSY', 99, 5, 1],
    ['another error', 'ENOSPC', 99, 1, 1],
  ])('%s: the rename is tried again only when that can help, and no tmp file is left', async (_what, code, fails, tries, exit) => {
    const p = await project();
    const before = fs.readFileSync(p.stateFile, 'utf8');
    let n = 0;
    const rename = async (from: string, to: string) => {
      n += 1;
      if (n <= fails) throw Object.assign(new Error('no'), { code });
      fs.renameSync(from, to);
    };
    const event = { id: 'e', name: 'question.opened', task: null, data: { question: 'Q-9', text: 'x', code: 'ABCD2345', choices: [] } };
    const r = await TG.run({ schema: 'ravenseat.events.v1', events: [event], inbox: { paired: true, cursor: 1, replies: [] } }, { env: p.env, dir: path.join(p.root, '.ravenseat', 'hooks', 'telegram'), sleep: async () => {}, rename });
    expect([n, r]).toEqual([tries, exit ? { code: 1, err: TG.LINES.state } : { code: 0 }]);
    expect(fs.readdirSync(path.dirname(p.stateFile)).sort()).toEqual(['.gitignore', 'state.json']);
    if (exit) expect(fs.readFileSync(p.stateFile, 'utf8')).toBe(before);
    else expect(p.state().items.ABCD2345).toMatchObject({ id: 'Q-9' });
  });
});
