// =============================================================
// discordPlugin.test.ts: the shipped plugin folder hooks-examples/discord (PLUGIN-DISCORD-1): owner questions as Discord direct
// messages, answered with a reply to the message.
//
// The whole way is run in memory, as in slackPlugin.test.ts: the real background reader (lib/pluginPump.js) with the test's clock, the
// real inbox (lib/pluginInbox.js), the plugin's own run(), and a fake Discord. The queue commands are recorded and done on a queue in
// memory. No request leaves this machine.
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
const DC = await import('../../../../plugin/docs/queue/hooks-examples/discord/index.mjs');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const START = Date.parse('2026-12-25T10:00:00.000Z');
const MIN = 60_000;
const TOKEN = 'fake-discord-token.for.tests';
const OWNER = '111111111111111111';
const OTHER = '222222222222222222';
const BOT = '900000000000000001';
const manifest = JSON.parse(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'discord', PM.MANIFEST_FILE), 'utf8'));

/** A Discord in memory, as its pages describe it: one direct message channel for a bot and a user, pages of messages, and refusals. */
function fakeDiscord(clock: { now: number }) {
  const s: Any = { messages: [], calls: [], fail: null, headers: null, token: TOKEN, bot: BOT, n: 0n, first: 'newest', size: 100 };
  const json = (status: number, body: Any, headers: Record<string, string> = {}) => ({
    status,
    headers: { get: (h: string) => headers[h.toLowerCase()] ?? null },
    json: async () => (body === undefined ? Promise.reject(new SyntaxError('no JSON')) : body),
  });
  // Ids that a Number cannot tell apart.
  const put = (m: Any) => (s.messages.push({ id: String(1_300_000_000_000_000_000n + ++s.n), type: 0, content: '', attachments: [], ...m }), s.messages.at(-1));
  const channelOf = (user: string) => `8${s.bot.slice(-1)}${user.slice(2)}`;
  s.send = async (url: string, init: Any) => {
    const u = new URL(url);
    expect(u.origin + u.pathname.slice(0, 9)).toBe('https://discord.com/api/v10/');
    expect(init.redirect).toBe('error');
    expect(init.headers['user-agent']).toMatch(/^DiscordBot \(https:\S+, [\d.]+\)$/);
    const where = u.pathname.slice('/api/v10'.length);
    const body = init.body ? JSON.parse(init.body) : null;
    const args = body ?? Object.fromEntries(u.searchParams);
    const route = where === '/users/@me/channels' ? 'open' : init.method === 'POST' ? 'send' : 'read';
    s.calls.push({ route, args, at: clock.now });
    expect(init.headers['content-type']).toBe(body ? 'application/json' : undefined);
    const f = typeof s.fail === 'function' ? s.fail(route, args) : s.fail;
    if (f === 'down') throw new TypeError(`fetch failed with ${init.headers.authorization}`);
    if (f) return json(f.status, f.body, f.headers);
    if (init.headers.authorization !== `Bot ${s.token}`) return json(401, { message: '401: Unauthorized', code: 0 });
    const headers = { 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '4', 'x-ratelimit-reset-after': '1', ...s.headers?.(route) };
    if (route === 'open') return json(200, { id: channelOf(args.recipient_id), type: 1, last_message_id: null, recipients: [{ id: args.recipient_id }] }, headers);
    const channel = where.split('/')[2];
    if (![OWNER, OTHER].map(channelOf).includes(channel)) return json(403, { message: 'Missing Access', code: 50001 });
    if (route === 'send') {
      expect(args.content.length).toBeGreaterThan(0);
      expect(args.content.length).toBeLessThanOrEqual(2_000);
      expect(args.allowed_mentions).toEqual({ parse: [], replied_user: false });
      expect(String(args.nonce).length).toBeLessThanOrEqual(25);
      expect(args.enforce_nonce).toBe(true);
      // A nonce counts for a few minutes. A reply to a message that is gone becomes a normal message.
      const same = s.messages.find((m: Any) => m.nonce === args.nonce && m.author.id === s.bot && clock.now - m.at < 5 * MIN);
      const ref = args.message_reference;
      if (ref) expect(ref).toEqual({ message_id: expect.stringMatching(/^\d+$/), fail_if_not_exists: false });
      const reply = ref && s.messages.some((m: Any) => m.id === ref.message_id) ? { type: 19, message_reference: { type: 0, channel_id: channel, message_id: ref.message_id } } : {};
      const m = same ?? put({ channel, at: clock.now, author: { id: s.bot, bot: true }, content: args.content, nonce: args.nonce, flags: args.flags, ...reply });
      if (s.lost) return json(502, undefined); // it took the message, and its answer was lost
      return json(200, m, headers);
    }
    const all = s.messages.filter((m: Any) => m.channel === channel);
    expect(Number(args.limit)).toBeGreaterThanOrEqual(1);
    expect(Number(args.limit)).toBeLessThanOrEqual(100);
    expect(args.after !== undefined && args.before !== undefined).toBe(false);
    const size = Math.min(Number(args.limit), s.size);
    let list = all;
    if (args.after) {
      list = all.filter((m: Any) => BigInt(m.id) > BigInt(args.after));
      list = s.first === 'newest' ? list.slice(-size) : list.slice(0, size);
    } else if (args.before) list = all.filter((m: Any) => BigInt(m.id) < BigInt(args.before)).slice(-size);
    return json(200, list.slice().reverse(), headers);
  };
  /** A direct message from a user; `to`: it is a reply to that message. */
  s.write = (content: string, { to = null, user = OWNER, ...more }: Any = {}) =>
    put({ channel: channelOf(OWNER), author: { id: user, username: 'x' }, content, ...(to ? { type: 19, message_reference: { type: 0, message_id: to.id } } : {}), ...more });
  s.find = (text: string) => s.messages.filter((m: Any) => m.author.bot && m.content.includes(text));
  s.question = (id: string) => s.messages.findLast((m: Any) => m.author.bot && m.content.startsWith(`Question ${id} `));
  s.of = (route: string) => s.calls.filter((c: Any) => c.route === route);
  return s;
}

/** A project with the plugin on, a queue in memory and a paired owner. */
async function project({ paired = true, tasks = [{ id: 'A-1', status: 'running', title: 'One' }] as Any[], log = [] as Any[] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-discord-')));
  temps.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'times.jsonl'), log.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const dir = path.join(root, '.ravenseat', 'hooks', 'discord');
  fs.cpSync(path.join(HC.SAMPLE_DIR, 'discord'), dir, { recursive: true });
  const may = ['owner-answer'];
  const entry = { plugin: 'discord', cmd: ['node', '.ravenseat/hooks/discord/index.mjs'], timeoutSec: 45, required: false, may };
  const hooks = Object.fromEntries(manifest.events.map((e: string) => [e, [entry]]));
  const p: Any = { root, folder, dir, now: START, env: { DISCORD_BOT_TOKEN: TOKEN, DISCORD_USER_ID: OWNER }, ran: [], outs: [], errs: [], batches: [], queue: { tasks, question: {}, resolved: [], resolutions: {} } };
  const discord = fakeDiscord(p);
  p.discord = discord;
  /** The queue command of a message, done on the queue in memory. */
  const command = (args: string[]) => {
    p.ran.push(args);
    if (p.commandFails) return { status: 1 };
    const [, id, how, value] = args;
    p.answer(id, how === '--choice' ? (p.queue.question[id].choices[Number(value) - 1] ?? p.queue.question[id].recommendation) : value.trim());
    return { status: 0 };
  };
  p.ask = (id: string, more: Any = {}) => (p.queue.question[id] = { text: `The text of ${id}?`, choices: ['Blue', 'Red'], recommendation: 'Red', track: 'A-1', ...more });
  p.answer = (id: string, answer: string) => {
    p.queue.resolved.push(id);
    p.queue.resolutions[id] = { answer, by: 'owner' };
  };
  const readQueue = () => ({ queue: structuredClone(p.queue), plans: null, mark: crypto.createHash('sha1').update(JSON.stringify(p.queue)).digest('hex') });
  p.apply = (out: Any) => IB.apply({ name: 'discord', plugin: 'discord', may }, { list: out.inbox, cursor: out.cursor }, { root, folder, now: () => p.now, queueOf: () => p.queue, runOne: command, log: (r: Any) => UH.appendLog(folder, r) });
  p.plugin = (batch: Any, more: Any = {}) => DC.run(batch, { env: p.env, dir, send: discord.send, now: () => p.now, sleep: async (ms: number) => void (p.now += ms), ...more });
  /** The plugin's run, as the reader starts it: with its answer taken by the inbox. */
  p.run = async (batch: Any) => {
    const r = await p.plugin(batch);
    p.batches.push({ at: p.now, n: batch.events.length, code: r.code });
    if (r.out) p.outs.push(r.out);
    if (r.err) p.errs.push(r.err);
    if (r.out && !p.lose) p.apply(r.out);
    return { exit: r.code, timedOut: false, durationSec: 0, tail: r.err ? [r.err] : [], refused: null, stdout: '' };
  };
  p.makePump = () => PP.makePump({ root, folder, log: path.join(folder, 'times.jsonl'), hooks: () => hooks, now: () => p.now, readQueue, runOne: (_w: Any, batch: Any) => p.run(batch) });
  p.pump = p.makePump();
  /** Looks as the reader does, for `ms`. A longer time goes in longer steps, at most one poll, so the test is quick. */
  p.look = async (ms = MIN) => {
    const step = ms > 2 * MIN ? 15_000 : ms >= MIN ? 5_000 : PP.LOOK_MS;
    for (const end = p.now + ms; p.now < end; ) {
      p.now += step;
      expect(p.pump.tick()).toBeNull();
      await p.pump.settle();
    }
  };
  p.rows = () => (fs.existsSync(path.join(folder, UH.LOG_FILE)) ? fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  p.said = () => p.rows().filter((r: Any) => r.event === 'events' && r.stderr).map((r: Any) => r.stderr);
  p.stateFile = path.join(root, '.ravenseat', 'discord', 'state.json');
  p.state = () => JSON.parse(fs.readFileSync(p.stateFile, 'utf8'));
  p.put = (more: Any) => fs.writeFileSync(p.stateFile, JSON.stringify({ ...p.state(), ...more }));
  p.pair = async (user = OWNER) => {
    const { code } = IB.pair(folder, 'discord', { now: p.now });
    discord.write(code, { user });
    await p.look();
  };
  await p.look(30_000);
  if (paired) await p.pair();
  return p;
}

describe('acceptance 1: a reply from the paired id answers the question once; another id is refused and changes nothing', () => {
  it('a number is the choice; the bot says so, and a second reply changes nothing', async () => {
    const p = await project();
    expect(p.discord.find('You are paired.')).toHaveLength(1);
    p.ask('Q-1', { context: 'Blue is cheaper.' });
    await p.look();
    const m = p.discord.question('Q-1');
    expect(m.content).toBe('Question Q-1 (A-1)\nThe text of Q-1?\n\n1. Blue\n2. Red (recommended)\n\nBlue is cheaper.\n\nReply to this message with a number, or with your own words.');
    const reply = p.discord.write('2', { to: m });
    p.discord.write('1', { to: m }); // before the first was read
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '2', '--by', 'owner']]);
    expect(p.discord.find('Answered Q-1.').map((x: Any) => x.message_reference)).toEqual([{ type: 0, channel_id: m.channel, message_id: reply.id }]);
    expect(p.discord.find('That was answered already.')).toHaveLength(1);
    await p.look(3 * MIN);
    expect(p.discord.find('Answered')).toHaveLength(1); // the queue's own event about it says nothing more
    expect(p.discord.find('Question Q-1')).toHaveLength(1);
    expect(p.errs).toEqual([]);
  });

  it('another id is refused by the plugin and changes nothing', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const n = p.discord.messages.length;
    p.discord.write('1', { to: p.discord.question('Q-1'), user: OTHER });
    p.discord.write('Blue', { to: p.discord.question('Q-1'), user: OTHER });
    await p.look();
    expect([p.ran, p.queue.resolved, p.outs.at(-1).inbox]).toEqual([[], [], []]);
    expect(p.discord.messages).toHaveLength(n + 2); // and it gets no answer
    p.discord.write('2', { to: p.discord.question('Q-1') });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('another id is refused by the queue itself when the plugin does not know who you are', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.put({ user: null });
    p.discord.write('1', { to: p.discord.question('Q-1'), user: OTHER });
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.rows().filter((r: Any) => /the sender is not the paired user/.test(r.detail))).toHaveLength(1);
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.state().user).toBe(OWNER);
  });

  it('own words are the answer; a number that is not in the list is refused; ok takes the recommendation', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2', { choices: [], recommendation: 'Raven' });
    await p.look();
    expect(p.discord.question('Q-2').content).toMatch(/Recommended: Raven\n\nReply to this message with your answer, or with ok to take the recommendation\.$/);
    p.discord.write('7', { to: p.discord.question('Q-1') });
    p.discord.write('ok', { to: p.discord.question('Q-2') });
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-2', '--choice', '1', '--by', 'owner']]);
    expect(p.discord.find('That is not one of the choices.')).toHaveLength(1);
    p.discord.write('  Green, @everyone  ', { to: p.discord.question('Q-1') });
    await p.look();
    expect(p.ran.at(-1)).toEqual(['resolve', 'Q-1', '--answer', ' Green, @everyone', '--by', 'owner']);
  });

  it('a bare number on a question without choices is no answer, and the bot says what to write', async () => {
    const p = await project();
    p.ask('Q-1', { choices: [], recommendation: 'Raven' });
    p.ask('Q-2', { choices: [], recommendation: null });
    await p.look();
    p.discord.write('1', { to: p.discord.question('Q-1') });
    p.discord.write('7.', { to: p.discord.question('Q-2') });
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.discord.find('no numbered choices').map((m: Any) => m.content)).toEqual([
      'This question has no numbered choices. Reply with ok to take the recommendation, or in words. Nothing was changed.',
      'This question has no numbered choices. Reply in words. Nothing was changed.',
    ]);
    p.discord.write('7 days', { to: p.discord.question('Q-2') });
    await p.look();
    expect(p.queue.resolutions['Q-2'].answer).toBe('7 days');
  });

  it('a message on its own, a forward, a file and a long text answer nothing, and each is told why', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const m = p.discord.question('Q-1');
    p.discord.write('2');
    p.discord.write('', { message_reference: { type: 1, message_id: m.id } });
    p.discord.write('see', { to: m, attachments: [{ id: '1' }] });
    p.discord.write('x'.repeat(2_001), { to: m });
    p.discord.write('', { type: 6 }); // a pinned message
    p.discord.write('', { to: m, poll: { question: { text: 'Which?' } } });
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.discord.find('That is not a reply to an open question.')).toHaveLength(2);
    expect(p.discord.find('Only plain text')).toHaveLength(2);
    expect(p.discord.find('longer than 2000 characters')).toHaveLength(1);
    expect(p.errs).toEqual([]);
  });

  it('a reply the queue did not take is read again, and one that was taken is not', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.lose = true; // the plugin printed its answer, and it was lost
    p.discord.write('hello');
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look(34_000);
    expect(p.outs.at(-1).inbox).toHaveLength(1);
    expect(p.ran).toEqual([]);
    p.lose = false;
    p.commandFails = true; // the queue was busy: Ravenseat keeps the cursor
    await p.look(16_000);
    p.commandFails = false;
    await p.look();
    expect(p.ran).toEqual(Array(2).fill(['resolve', 'Q-1', '--choice', '1', '--by', 'owner']));
    expect(p.discord.find('That is not a reply')).toHaveLength(1); // read many times, told once
    const n = p.outs.length;
    await p.look(2 * MIN);
    expect(p.outs).toHaveLength(n);
  });

  it('an answer on the board is told with a reply to the question; one answered before it was sent is never shown', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.answer('Q-1', 'Blue, but later');
    await p.look();
    expect(p.discord.find('Answered: Blue, but later').map((m: Any) => m.message_reference.message_id)).toEqual([p.discord.question('Q-1').id]);
    p.discord.fail = 'down';
    p.ask('Q-2');
    await p.look();
    p.answer('Q-2', 'Red');
    await p.look();
    p.discord.fail = null;
    await p.look(6 * MIN);
    expect(p.discord.find('Q-2')).toEqual([]);
    expect(p.state().items).toEqual({});
  });
});

describe('acceptance 2: the bot never reads its own messages as answers, and all mentions are blocked', () => {
  it.each([
    ['its user id', { author: { id: BOT } }],
    ['the bot mark', { author: { id: OWNER, bot: true } }],
    ['a webhook', { webhook_id: '5' }],
  ])('a message of a bot is never an answer, told by %s alone', async (_what, sign) => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const m = p.discord.question('Q-1');
    // Also when the plugin knows no paired user, and when the paired user is the one who seems to write.
    for (const user of [OWNER, null]) {
      const item = { msg: m.id, choices: 2 };
      expect(DC.readMessage({ id: '9', type: 19, content: '1', author: { id: OWNER }, message_reference: { type: 0, message_id: m.id }, ...sign }, { me: BOT, user, items: { K: item } }, true)).toBeNull();
    }
    p.discord.write('1', { to: m, ...sign });
    await p.look();
    expect([p.ran, p.outs.at(-1).inbox]).toEqual([[], []]);
    expect(p.outs.at(-1).cursor).toBeGreaterThan(0); // it was read, and passed by
  });

  it('every message that is sent has all mentions off, also with a mention in the text (the fake checks each)', async () => {
    const p = await project();
    p.ask('Q-1', { text: `@everyone <@${OTHER}> look`, choices: ['@here', 'No'] });
    await p.look();
    p.discord.write('hello');
    p.answer('Q-1', '@here');
    await p.look();
    await p.plugin({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: {} });
    const sent = p.discord.of('send');
    expect(sent.length).toBeGreaterThanOrEqual(4);
    expect(new Set(sent.map((c: Any) => JSON.stringify(c.args.allowed_mentions)))).toEqual(new Set(['{"parse":[],"replied_user":false}']));
  });
});

describe('pairing, and who gets the questions', () => {
  it('unpaired: only a pair code goes on; after unpair another user can pair, and gets the next question', async () => {
    const p = await project({ paired: false });
    p.ask('Q-0');
    p.discord.write('pause');
    await p.look();
    expect(p.discord.find('to pair, run')).toHaveLength(1);
    expect(p.discord.question('Q-0')).toBeUndefined();
    expect(p.outs.flatMap((o: Any) => o.inbox)).toEqual([]);
    await p.pair();
    p.ask('Q-1');
    await p.look();
    expect(p.discord.question('Q-1')).toBeDefined();
    IB.unpair(p.folder, 'discord');
    await p.look();
    expect(p.state()).toMatchObject({ user: null, items: {} });
    expect(p.discord.find('to pair, run')).toHaveLength(2);
  });

  it('with another DISCORD_USER_ID the questions do not go to that user before the pairing is changed', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.env.DISCORD_USER_ID = OTHER;
    p.discord.calls.length = 0;
    await p.look(3 * MIN);
    expect(p.discord.calls).toEqual([]);
    expect(p.said()).toEqual([expect.stringContaining('DISCORD_USER_ID is not the user you paired')]);
    IB.unpair(p.folder, 'discord');
    await p.look(6 * MIN);
    expect(p.discord.of('open').map((c: Any) => c.args)).toEqual([{ recipient_id: OTHER }]);
    expect(p.discord.find('to pair, run').at(-1).channel).not.toBe(p.discord.question('Q-1').channel);
  });

  it('the channel is used only when it is a direct message with that user alone', async () => {
    const p = await project({ paired: false });
    for (const body of [{ id: '5', type: 3, recipients: [{ id: OWNER }, { id: OTHER }] }, { id: '5', type: 1, recipients: [{ id: OTHER }] }, { id: 'x', type: 1, recipients: [{ id: OWNER }] }]) {
      p.discord.fail = (route: string) => (route === 'open' ? { status: 200, body } : null);
      expect((await p.plugin({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: {} })).out.note).toContain('is not a direct message with you');
    }
    expect(p.discord.find('idle')).toEqual([]);
  });

  it('no call at all while nothing is open and nothing waits; what was written meanwhile answers nothing', async () => {
    const p = await project();
    await p.look();
    p.discord.calls.length = 0;
    p.discord.write('1');
    await p.look(3 * MIN);
    expect(p.discord.calls).toEqual([]);
    p.ask('Q-1');
    await p.look();
    expect([p.ran, p.discord.find('not a reply')]).toEqual([[], []]);
  });

  it('the token of another bot: the open question is sent again in the new channel, and answered there', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const old = p.discord.question('Q-1');
    p.env.DISCORD_BOT_TOKEN = p.discord.token = 'fake-discord-token.of.another';
    p.discord.bot = '900000000000000002';
    await p.look();
    const m = p.discord.question('Q-1');
    expect(m.channel).not.toBe(old.channel);
    p.discord.write('1', { to: m });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.discord.find('Question Q-1')).toHaveLength(2);
  });
});

describe('the failure paths', () => {
  const PAIRED = { schema: 'ravenseat.events.v1', events: [], inbox: { paired: true, cursor: 1_000, replies: [] } };

  it.each([
    ['the body', { status: 429, body: { message: 'x', retry_after: 90.5, global: false } }],
    ['Retry-After', { status: 429, body: { global: false }, headers: { 'retry-after': '91' } }],
    ['X-RateLimit-Reset-After', { status: 429, body: { global: false }, headers: { 'x-ratelimit-reset-after': '90.5' } }],
  ])('a 429 on reading waits as long as Discord says in %s; sending goes on, and nothing is lost or logged', async (_where, limited) => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.discord.write('1', { to: p.discord.question('Q-1') });
    let at = 0;
    p.discord.fail = (route: string) => (route === 'read' && !at ? ((at = p.now), limited) : null);
    p.discord.calls.length = 0;
    await p.look(20_000);
    p.ask('Q-2');
    await p.look(MIN);
    expect(p.discord.question('Q-2')).toBeDefined();
    expect(p.discord.of('read')).toHaveLength(1);
    await p.look(2 * MIN);
    const second = p.discord.of('read')[1].at;
    expect(second - at).toBeGreaterThanOrEqual(90_500);
    expect(second - at).toBeLessThan(110_000);
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.errs).toEqual([]);
  });

  it('a 429 on sending does not stop the reading, a global one stops both, and one without a time is no wait of our own', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.ask('Q-2');
    p.discord.write('1', { to: p.discord.question('Q-1') });
    p.discord.fail = (route: string) => (route === 'send' ? { status: 429, body: { retry_after: 590, global: false } } : null);
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.state().wait).toMatchObject({ read: 0 });
    p.put({ wait: { send: 0, read: 0 } });
    p.discord.fail = { status: 429, body: { retry_after: 590, global: true } };
    await p.look(20_000);
    expect(p.state().wait.read).toBe(p.state().wait.send);
    expect(p.state().wait.read).toBeGreaterThan(p.now + 9 * MIN);
    p.put({ wait: { send: 0, read: 0 } });
    p.discord.fail = { status: 429, body: {} };
    expect(await p.plugin(PAIRED)).toEqual({ code: 1, err: DC.LINES.busy() });
    expect(p.state().wait).toEqual({ send: 0, read: 0 });
    expect(DC.waitOf(() => null, null)).toBeNull();
  });

  it('when no call is left, the next one waits until the time in the headers', async () => {
    const p = await project();
    p.discord.headers = (route: string) => (route === 'send' ? { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '3.5' } : {});
    p.discord.calls.length = 0;
    for (const id of ['Q-1', 'Q-2', 'Q-3']) p.ask(id);
    await p.look();
    const at = p.discord.of('send').map((c: Any) => c.at);
    expect(at.slice(1).map((t: number, i: number) => t - at[i])).toEqual([3_500, 3_500]);
  });

  it('a limit that lasts is said once', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.discord.fail = { status: 429, body: { retry_after: 30, global: true } };
    await p.look(20 * MIN);
    expect(p.said()).toEqual([expect.stringContaining('keeps telling this bot to wait')]);
    p.discord.fail = null;
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look(6 * MIN);
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('a long wait is said at once, and once; nothing is called before it is over, and the log does not say that Discord is back', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.discord.fail = { status: 429, body: { retry_after: 3_600, global: true } };
    p.discord.calls.length = 0;
    await p.look();
    expect(p.said()).toEqual([expect.stringContaining('Discord asks this bot to wait 60 minutes')]);
    p.ask('Q-2');
    await p.look(50 * MIN);
    expect(p.discord.calls).toHaveLength(1);
    expect(p.said()).toHaveLength(1);
    const back = () => p.rows().filter((r: Any) => /answers again/.test(r.note ?? ''));
    expect(back()).toEqual([]);
    p.discord.fail = null;
    await p.look(16 * MIN);
    expect(p.discord.question('Q-2')).toBeDefined();
    expect(back()).toHaveLength(1);
  });

  it('a long wait for sending only is said at once too, and a reply is still read', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.discord.fail = (route: string) => (route === 'send' ? { status: 429, body: { retry_after: 600, global: false } } : null);
    p.ask('Q-2');
    await p.look();
    expect(p.said()).toEqual([expect.stringContaining('wait 10 minutes')]);
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look(2 * MIN);
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('the wait and the count of limits belong to the token: a new one sends and reads at once, and the file holds a hash only', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const old = p.discord.question('Q-1');
    p.discord.fail = { status: 429, body: { retry_after: 86_400, global: true } };
    await p.look();
    expect(p.state().limited.n).toBe(1);
    p.discord.fail = null;
    p.env.DISCORD_BOT_TOKEN = p.discord.token = 'fake-discord-token.of.another';
    p.discord.bot = '900000000000000002';
    await p.look(6 * MIN);
    const m = p.discord.question('Q-1');
    expect(m.channel).not.toBe(old.channel);
    p.discord.write('1', { to: m });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.state()).toMatchObject({ wait: { send: 0, read: 0 }, limited: null });
    expect(fs.readFileSync(p.stateFile, 'utf8')).not.toContain('fake-discord-token');
  });

  it('a block of the requests (40333) is not said to be about the question, which comes as soon as it ends', async () => {
    const p = await project();
    p.ask('Q-0');
    p.ask('Q-9'); // stays open, so the chat is read all the time
    await p.look();
    const blocked = { status: 403, body: { code: 40333 } };
    p.discord.fail = (route: string) => (route === 'send' ? blocked : null);
    p.ask('Q-1');
    p.discord.write('1', { to: p.discord.question('Q-0') });
    await p.look(20 * MIN);
    expect(p.queue.resolved).toEqual(['Q-0']);
    expect(p.said()).toEqual([expect.stringMatching(/blocks this bot's requests \(40333\)/)]);
    p.discord.fail = null;
    await p.look();
    expect(p.discord.question('Q-1')).toBeDefined();
    expect(p.discord.find('Answered Q-0.')).toHaveLength(1); // a note is not given up either
    p.discord.fail = blocked;
    p.ask('Q-2');
    await p.look(20 * MIN);
    expect(p.said().slice(1)).toEqual([expect.stringContaining('(40333)')]);
    p.discord.fail = null;
    await p.look(6 * MIN);
    expect(p.discord.question('Q-2')).toBeDefined();
  });

  it('autonomi-RV36: a question that was blocked (40333) and is later refused itself is still named in the log', async () => {
    const p = await project();
    p.ask('Q-9'); // stays open, so the chat is read all the time
    await p.look();
    p.discord.fail = (route: string) => (route === 'send' ? { status: 403, body: { code: 40333 } } : null);
    p.ask('Q-1');
    await p.look();
    p.discord.fail = (route: string) => (route === 'send' ? { status: 400, body: { code: 50068 } } : null);
    await p.look(3 * MIN);
    expect(p.said()).toEqual([expect.stringContaining('(40333)'), expect.stringContaining(DC.LINES.item('question Q-1', '50068'))]);
  });

  it('what is written is shown as it is, not as formatting: signs get a backslash, an address stays whole, and it fits', async () => {
    const q = DC.questionText('A_1', { question: 'Q-1', text: 'Is `__init__.py` for *.ts? See https://example.com/a_b_c.', choices: ['||x_y||', '[a](https://example.com/b_c)'], recommendation: '~~no~~ # <b>', context: '```\\```' });
    expect(q.text).toBe(
      [
        'Question Q-1 (A\\_1)\nIs \\`\\_\\_init\\_\\_.py\\` for \\*.ts? See https://example.com/a_b_c.',
        '1. \\|\\|x\\_y\\|\\|\n2. \\[a\\](https://example.com/b_c)',
        'Recommended: \\~\\~no\\~\\~ \\# \\<b\\>',
        '\\`\\`\\`\\\\\\`\\`\\`',
        'Reply to this message with a number, or with your own words.',
      ].join('\n\n'),
    );
    const choices = ['*', '_', '|', '`'].map((c) => c.repeat(60));
    for (const text of ['*'.repeat(5_000), `x${'*'.repeat(5_000)}`]) {
      const long = DC.questionText(null, { question: 'Q-1', text, choices, recommendation: choices[0] }).text;
      expect(long.length).toBeLessThanOrEqual(2_000);
      expect(long).toMatch(/\\\*…\n/); // no backslash is left alone before the mark
      for (const c of choices) expect(long).toContain(c.replace(/./g, '\\$&'));
    }
    const p = await project();
    p.ask('Q-1', { choices: ['__init__.py', 'No'], recommendation: '__INIT__.py' });
    p.ask('Q-2');
    await p.look();
    expect(p.discord.question('Q-1').content).toContain('1. \\_\\_init\\_\\_.py (recommended)');
    p.discord.write('use __main__.py', { to: p.discord.question('Q-1') });
    p.answer('Q-2', 'a_b');
    await p.look();
    expect(p.queue.resolutions['Q-1'].answer).toBe('use __main__.py');
    expect(p.discord.find('Answered: a\\_b')).toHaveLength(1);
  });

  it.each([
    [50007, /cannot write to you \(50007\)\. Be in one server together with the bot, allow direct messages from its members.*do not block the bot\./],
    [50278, /cannot write to you \(50278\)\. Be in one server/],
    [50033, /DISCORD_USER_ID is not a user the bot can write to \(50033\)\. Copy your own user ID again, and restart/],
  ])('the bot cannot write to the owner (%s): one clear line with what to do, and the question comes when it can', async (code, line) => {
    const p = await project();
    p.discord.fail = (route: string) => (route === 'send' ? { status: 403, body: { message: 'Cannot send messages to this user', code } } : null);
    p.ask('Q-1');
    await p.look(12 * MIN);
    expect(p.said()).toEqual([expect.stringMatching(line)]);
    p.discord.fail = null;
    await p.look(6 * MIN);
    expect(p.discord.find('Question Q-1')).toHaveLength(1);
  });

  it.each([
    [50033, /DISCORD_USER_ID is not a user the bot can write to \(50033\)/],
    [10013, /DISCORD_USER_ID is not a user the bot can write to \(10013\)/],
    [50007, /cannot write to you \(50007\)/],
    [50278, /cannot write to you \(50278\)/],
  ])('the same when Discord refuses to open the channel (%s)', async (code, line) => {
    const p = await project();
    p.put({ channel: null });
    p.discord.fail = (route: string) => (route === 'open' ? { status: 400, body: { code } } : null);
    p.ask('Q-1');
    await p.look(12 * MIN);
    expect(p.said()).toEqual([expect.stringMatching(line)]);
    p.discord.fail = null;
    await p.look(6 * MIN);
    expect(p.discord.find('Question Q-1')).toHaveLength(1);
  });

  it('a channel that does not exist any more (10003) is opened again, and the question comes', async () => {
    const p = await project();
    p.discord.fail = (route: string, a: Any) => (route === 'send' && !p.discord.of('open').length && a.content.startsWith('Question') ? { status: 404, body: { code: 10003 } } : null);
    p.discord.calls.length = 0;
    p.ask('Q-1');
    await p.look();
    expect(p.discord.of('open')).toHaveLength(1);
    expect(p.discord.find('Question Q-1')).toHaveLength(1);
    expect(p.errs).toEqual([]);
  });

  it.each([
    [{ status: 503, body: { message: TOKEN } }, 'HTTP 503'],
    [{ status: 400, body: { code: 40003, message: TOKEN } }, 'direct messages are opened too fast, 40003'],
    [{ status: 503, body: { code: 130000, message: TOKEN } }, 'it is overloaded, 130000'],
    [{ status: 403, body: { code: 20028 } }, 'its limit for writing is reached, 20028'],
    [{ status: 400, body: { code: 40004 } }, 'sending is turned off for now, 40004'],
    ['down', 'no answer'],
  ])('DISCORD-API-FIX-1: %j is named with its cause in the log line, and the line never holds the token', async (fail, why) => {
    const p = await project();
    p.discord.fail = fail;
    p.ask('Q-1');
    await p.look(3 * MIN);
    expect(p.said()).toEqual([expect.stringContaining(`Discord does not answer as it should (${why}). It is tried again by itself.`)]);
    expect(p.said().join()).not.toContain(TOKEN);
  });

  it('a wall that answers 429 without JSON stops sending and reading', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.discord.fail = { status: 429, body: undefined, headers: { 'retry-after': '300' } };
    p.ask('Q-2');
    p.discord.calls.length = 0;
    await p.look(4 * MIN);
    expect(p.discord.calls).toHaveLength(1);
    expect(p.state().wait.read).toBe(p.state().wait.send);
  });

  it('the lines about a setting say that the background reader must be restarted, and fit in hooks.log', () => {
    for (const kind of ['token', 'noToken', 'noUser', 'who']) expect(DC.LINES[kind]('50033')).toMatch(/restart the background reader \(see plugins\.md\)\.$/);
    for (const line of Object.values(DC.LINES) as Any[]) expect(line('50033', 'x').length).toBeLessThan(300);
  });

  it('it cannot write, but what you wrote to an open question still counts', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.discord.fail = (route: string) => (route === 'send' ? { status: 403, body: { code: 50007 } } : null);
    p.ask('Q-2');
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look(2 * MIN);
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('a question text longer than the limit is cut with a mark, and the choices are whole', () => {
    const choices = Array.from({ length: 4 }, (_, i) => `${i}${'c'.repeat(59)}`);
    for (const text of ['x'.repeat(9_000), '\u{1F426}'.repeat(4_000), `\`\`\`${'y'.repeat(9_000)}`]) {
      const q = DC.questionText('A-1', { question: 'Q-1', text, choices, recommendation: choices[1], context: 'z'.repeat(5_000) });
      expect(q.text.length).toBeLessThanOrEqual(2_000);
      expect(q.text).toContain('…');
      expect(q.text).toContain(choices.map((c, i) => `${i + 1}. ${c}${i === 1 ? ' (recommended)' : ''}`).join('\n'));
      expect(q.text).toMatch(/Some of this is cut\. Read all of it on the board first\.\n\nReply to this message with a number, or with your own words\.$/);
      expect((q.text.match(/```/g) ?? []).length % 2).toBe(0);
      expect(q.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    }
    const odd = DC.questionText(null, { question: 'Q-1', text: 'Which?', choices: ['a'.repeat(900), 'b'.repeat(900)] }).text; // the queue takes no such choices
    expect(odd).toContain('The choices are too long to show here.');
    expect(odd).not.toContain('aaa');
    expect(DC.questionText(null, { question: 'Q-1', text: 'Short?', choices: ['A', 'B'] }).text).not.toMatch(/cut|…/);
  });

  it('Discord is down for 10 minutes: every question comes once, a reply is not lost, and there are two log lines', async () => {
    const p = await project();
    p.ask('Q-0');
    await p.look();
    p.discord.fail = 'down';
    p.discord.write('1', { to: p.discord.question('Q-0') });
    for (let i = 1; i <= 5; i += 1) {
      p.ask(`Q-${i}`);
      await p.look(2 * MIN);
    }
    p.discord.fail = null;
    await p.look(7 * MIN);
    for (let i = 1; i <= 5; i += 1) expect(p.discord.find(`Question Q-${i} `), `Q-${i}`).toHaveLength(1);
    expect(p.queue.resolved).toEqual(['Q-0']);
    expect(p.rows().filter((r: Any) => r.event === 'events').map((r: Any) => r.stderr ?? r.note)).toEqual([expect.stringContaining(DC.LINES.down('no answer')), expect.stringContaining('the service answers again')]);
    expect(PP.pausedBy(p.folder, 'discord')).toBeNull();
  });

  it('a message whose answer was lost is not sent twice: the second try has the same nonce', async () => {
    const p = await project();
    p.discord.lost = true;
    p.ask('Q-1');
    await p.look(20_000);
    p.discord.lost = false;
    await p.look(2 * MIN);
    expect(p.discord.of('send').filter((c: Any) => c.args.content.startsWith('Question Q-1')).length).toBeGreaterThan(1);
    expect(p.discord.find('Question Q-1')).toHaveLength(1);
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('an answer lost for longer than a nonce counts: the message comes twice, and a reply to the second one is the answer', async () => {
    const p = await project();
    p.discord.lost = true;
    p.ask('Q-1');
    await p.look(8 * MIN);
    p.discord.lost = false;
    await p.look(6 * MIN);
    const all = p.discord.find('Question Q-1');
    expect(all.length).toBeGreaterThanOrEqual(2);
    p.discord.write('1', { to: all.at(-1) });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('a note about a message you deleted comes as a message of its own', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const mine = p.discord.write('hello');
    p.lose = true;
    for (let i = 0; i < 20 && !p.state().notes.length; i += 1) await p.look(2_000);
    p.lose = false;
    p.discord.messages.splice(p.discord.messages.indexOf(mine), 1);
    await p.look();
    expect(p.discord.find('That is not a reply').map((m: Any) => m.message_reference)).toEqual([undefined]);
  });

  it.each([
    ['a server error', { status: 503, body: undefined }, 'HTTP 503'],
    ['no answer in time', 'down', 'no answer'],
    ['a wall that is not Discord', { status: 403, body: undefined }, 'HTTP 403'],
    ['a code that is not known', { status: 400, body: { code: 99999 } }, '99999'],
  ])('two messages that always fail (%s) stop neither the others nor the reading, and each is named once', async (_what, fail, why) => {
    const p = await project();
    p.ask('Q-0');
    await p.look();
    p.discord.fail = (route: string, a: Any) => (route === 'send' && /^Question Q-[12] /.test(a.content) ? fail : null);
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look(MIN);
    p.ask('Q-3');
    await p.look(2 * MIN);
    expect(p.discord.question('Q-3')).toBeDefined();
    p.discord.write('1', { to: p.discord.question('Q-3') });
    p.discord.write('1', { to: p.discord.question('Q-0') });
    await p.look(8 * MIN);
    expect(p.queue.resolved.sort()).toEqual(['Q-0', 'Q-3']);
    expect(p.errs.filter((l: string) => l.includes('question Q-1'))).toEqual([DC.LINES.item('question Q-1', why)]);
    expect(p.errs.filter((l: string) => l.includes('question Q-2'))).toEqual([DC.LINES.item('question Q-2', why)]);
    p.discord.fail = null;
    p.now += 64 * MIN; // the longest wait before a message is tried again is an hour
    await p.look();
    expect(p.discord.question('Q-1')).toBeDefined();
  });

  it('a text Discord does not take is not sent again: a note says that the question is on the board', async () => {
    const p = await project();
    p.discord.fail = (route: string, a: Any) => (route === 'send' && a.content.startsWith('Question Q-1 ') ? { status: 400, body: { code: 200000 } } : null);
    p.ask('Q-1');
    await p.look(5 * MIN);
    expect(p.discord.of('send').filter((c: Any) => c.args.content.startsWith('Question Q-1 '))).toHaveLength(1);
    expect(p.discord.find('A question cannot be shown here')).toHaveLength(1);
    expect(p.said()).toEqual([expect.stringContaining('the message about question Q-1 (200000). Answer it on the board.')]);
  });

  it('a token Discord refuses is not used again before it is changed', async () => {
    const p = await project();
    p.discord.token = 'fake-discord-token.is.new';
    p.ask('Q-1');
    p.discord.calls.length = 0;
    await p.look(20 * MIN);
    expect(p.discord.calls).toHaveLength(1);
    expect(p.said()).toEqual([expect.stringContaining('Discord refuses the bot token. Reset it on the Bot page')]);
    p.env.DISCORD_BOT_TOKEN = p.discord.token;
    await p.look(6 * MIN);
    expect(p.discord.question('Q-1')).toBeDefined();
  });

  it.each(['newest', 'oldest'])('more messages than one page: none is missed, whichever Discord gives first (%s)', async (first) => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    p.discord.first = first;
    p.discord.write('1', { to: p.discord.question('Q-1') });
    for (let i = 0; i < 250; i += 1) p.discord.write(`talk ${i}`, { user: OTHER });
    p.discord.write('2', { to: p.discord.question('Q-2') });
    await p.look(2 * MIN);
    expect(p.queue.resolved).toEqual(['Q-1', 'Q-2']);
    expect(p.errs).toEqual([]);
  });

  it('more replies than one answer takes come in the next one', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    for (let i = 0; i < 60; i += 1) p.discord.write('9', { to: p.discord.question('Q-1') });
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look();
    expect(p.outs.map((o: Any) => o.inbox.length).filter((n: number) => n > 1)).toEqual([50, 11]);
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('a message without its text: the log names the intent, also before anyone is paired', async () => {
    const p = await project({ paired: false });
    p.discord.write('');
    await p.look();
    expect(p.said()).toEqual([expect.stringContaining('turn on Message Content Intent')]);
    const q = await project();
    q.ask('Q-1');
    await q.look();
    q.discord.write('', { to: q.discord.question('Q-1') });
    await q.look();
    expect(q.discord.find('That came without its text.')).toHaveLength(1);
    expect(q.said()).toHaveLength(1);
  });

  it('without a token, a user id, the power or a batch it says which, and sends nothing', async () => {
    const p = await project();
    p.discord.calls.length = 0;
    expect(await p.plugin(PAIRED, { env: { DISCORD_USER_ID: OWNER } })).toEqual({ code: 1, err: DC.LINES.noToken() });
    expect(await p.plugin(PAIRED, { env: { ...p.env, DISCORD_USER_ID: 'owner#1' } })).toEqual({ code: 1, err: DC.LINES.noUser() });
    expect(await p.plugin({ ...PAIRED, inbox: undefined })).toEqual({ code: 1, err: DC.LINES.noPower() });
    expect(await p.plugin({ schema: 'x' })).toEqual({ code: 1, err: DC.LINES.noBatch() });
    expect(p.discord.calls).toEqual([]);
  });

  it('a state file that cannot be saved gives one line and leaves no tmp file; a damaged one is started again', async () => {
    const p = await project();
    const event = { id: 'e', name: 'question.opened', task: null, data: { question: 'Q-9', text: 'x', code: 'ABCD2345', choices: [] } };
    const rename = async () => Promise.reject(Object.assign(new Error('no'), { code: 'EBUSY' }));
    expect(await p.plugin({ ...PAIRED, events: [event] }, { rename })).toEqual({ code: 1, err: DC.LINES.state() });
    expect(fs.readdirSync(path.dirname(p.stateFile)).sort()).toEqual(['.gitignore', 'state.json']);
    fs.writeFileSync(p.stateFile, '{ broken');
    p.ask('Q-1');
    await p.look();
    p.discord.write('1', { to: p.discord.question('Q-1') });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });
});

describe('acceptance 4: the idle message, and notify-discord beside it', () => {
  const idle = (n: number) => ({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: { waitingOnOwner: n } });

  it('the real entry sends counts only, also before anyone is paired, and touches no state; a failure is one note', async () => {
    const p = await project({ paired: false });
    const before = fs.readFileSync(p.stateFile, 'utf8');
    const said: string[] = [];
    const go = (e: Any) => DC.main({ stdin: [JSON.stringify(e)] as Any, print: (l: string) => said.push(l), warn: (l: string) => said.push(`! ${l}`), env: p.env, dir: p.dir, send: p.discord.send, now: () => p.now, sleep: async (ms: number) => void (p.now += ms) } as Any);
    expect(await go(idle(2))).toBe(0);
    expect(p.discord.find('idle').map((m: Any) => m.content)).toEqual(['Ravenseat: the queue is idle, nothing active or startable. 2 questions wait on you.']);
    p.discord.fail = (route: string) => (route === 'send' ? { status: 403, body: { code: 50007 } } : null);
    expect(await go(idle(0))).toBe(0);
    let n = 0;
    p.discord.fail = () => (n++ === 0 ? { status: 429, body: { retry_after: 7, global: false } } : null);
    const at = p.now;
    expect(await go(idle(0))).toBe(0);
    expect(p.now - at).toBe(7_000);
    p.discord.fail = { status: 429, body: { retry_after: 90 } };
    expect(await go(idle(0))).toBe(0);
    expect(await go({ schema: 'x' })).toBe(1);
    expect(said).toEqual([
      '{"note":"discord: message sent"}',
      JSON.stringify({ note: DC.LINES.user('50007') }),
      '{"note":"discord: message sent"}',
      expect.stringMatching(/asks to wait 90 s.*was not sent/),
      `! ${DC.LINES.noBatch()}`,
    ]);
    expect(fs.readFileSync(p.stateFile, 'utf8')).toBe(before);
  });

  it('while a wait or a refused token holds, the idle message calls nothing and says why; another token does not wait', async () => {
    const p = await project();
    p.ask('Q-1');
    p.discord.fail = { status: 429, body: { retry_after: 900, global: true } };
    await p.look();
    const calls = p.discord.calls.length;
    const before = fs.readFileSync(p.stateFile, 'utf8');
    expect((await p.plugin(idle(0))).out.note).toMatch(/asks to wait \d+ s.*was not sent/);
    p.put({ wait: { send: 0, read: 0 }, refused: { mark: p.state().mark, at: p.now } });
    expect((await p.plugin(idle(0))).out.note).toBe(DC.LINES.token());
    expect(p.discord.calls).toHaveLength(calls);
    fs.writeFileSync(p.stateFile, before);
    p.discord.fail = null;
    p.discord.token = 'fake-discord-token.is.new';
    expect((await p.plugin(idle(0), { env: { ...p.env, DISCORD_BOT_TOKEN: p.discord.token } })).out.note).toBe('discord: message sent');
    expect(fs.readFileSync(p.stateFile, 'utf8')).toBe(before);
  });

  it('notify-discord is turned on, sends and stays on as before when discord is on too', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-discord-idle-')));
    temps.push(root);
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, '{}\n');
    const env = { DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/fake-hook', DISCORD_BOT_TOKEN: TOKEN, DISCORD_USER_ID: OWNER };
    expect(HC.enableSample('notify-discord', { root, configFile, env }).code).toBe(0);
    expect(HC.enableSample('discord', { root, configFile, env }).code).toBe(0);
    const { hooks } = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    expect(hooks['queue.idle'].map((e: Any) => e.cmd[1])).toEqual(['.ravenseat/hooks/notify-discord.mjs', '.ravenseat/hooks/discord/index.mjs']);
    expect(hooks['owner.needed']).toHaveLength(1);
    const { main } = await import('../../../../plugin/docs/queue/hooks-examples/notify-discord.mjs');
    const sent: Any[] = [];
    const out: string[] = [];
    await main({ input: JSON.stringify(idle(1)), env, send: (async (url: string, init: Any) => (sent.push([url, JSON.parse(init.body).content]), { ok: true, status: 204 })) as Any, out: (l: string) => out.push(l) });
    expect(sent).toEqual([[env.DISCORD_WEBHOOK_URL, 'Ravenseat: the queue is idle, nothing active or startable. 1 question waits on you.']]);
    expect(out.join()).toMatch(/message sent/);
  });
});

describe('news: proposed, ready for review, a red merge or CI, and idle', () => {
  const write = (p: Any, row: Any) => fs.appendFileSync(path.join(p.folder, 'times.jsonl'), `${JSON.stringify({ time: new Date(p.now).toISOString(), ...row })}\n`);
  const set = (p: Any, id: string, status: string) => void (p.queue.tasks.find((x: Any) => x.id === id).status = status);
  /** What the bot wrote since the last call. */
  const news = (p: Any) => {
    const all = p.discord.find('').map((m: Any) => m.content);
    const fresh = all.slice(p.told ?? 0);
    p.told = all.length;
    return fresh;
  };
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `A-${i + 1}`, status: 'running', title: `Task ${i + 1}` }));

  it('each is one short line, and a start, a step or a finished review says nothing', async () => {
    const p = await project({ tasks: [{ id: 'A-1', status: 'waiting', title: 'Fix\nthe *login*' }] });
    news(p);
    set(p, 'A-1', 'running');
    await p.look();
    expect(news(p)).toEqual([]);
    set(p, 'A-1', 'review');
    await p.look();
    expect(news(p)).toEqual(['Ready for review: A-1 Fix the \\*login\\*']);
    write(p, { event: 'merge-gate-red', task: 'A-1' });
    await p.look();
    expect(news(p)).toEqual(['Merge is red: A-1 Fix the \\*login\\*']);
    write(p, { event: 'batch-culprit', task: 'A-1' });
    await p.look();
    expect(news(p)).toEqual(['Merge is red: A-1 Fix the \\*login\\*']);
    write(p, { event: 'ciWatch', sha: 'abc', verdict: 'check', runs: 3, red: 1, task: 'CI-1' });
    await p.look();
    expect(news(p)).toEqual(['CI is red. The task that fixes it: CI-1']);
    for (const verdict of ['green', 'infra', 'none', 'timeout']) write(p, { event: 'ciWatch', sha: 'abd', verdict });
    set(p, 'A-1', 'done');
    await p.look();
    expect(news(p)).toEqual([]);
    expect(await p.plugin({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: { waitingOnOwner: 1 } })).toMatchObject({ code: 0 });
    expect(news(p)).toEqual(['Ravenseat: the queue is idle, nothing active or startable. 1 question waits on you.']);
  });

  it('a proposed task is told with its title and that it is approved on the board; one decided before it was sent is not', async () => {
    const p = await project();
    news(p);
    p.queue.tasks.push({ id: 'B-1', status: 'proposed', title: 'A new page' });
    await p.look();
    expect(news(p)).toEqual(['Proposed: B-1 A new page (approve it on the board)']);
    p.discord.fail = 'down';
    p.queue.tasks.push({ id: 'B-2', status: 'proposed', title: 'Another' });
    await p.look();
    set(p, 'B-2', 'waiting');
    await p.look();
    p.discord.fail = null;
    await p.look(6 * MIN);
    expect(news(p)).toEqual([]);
  });

  it('several in one look are one message, and a restart or the same events again tell nothing twice', async () => {
    const p = await project({ tasks: many(3) });
    const batches: Any[] = [];
    const { run } = p;
    p.run = (b: Any) => (b.events.length && batches.push(b), run(b));
    news(p);
    for (const id of ['A-1', 'A-2']) set(p, id, 'review');
    write(p, { event: 'merge-gate-red', task: 'A-3' });
    write(p, { event: 'ciWatch', sha: 'abc', verdict: 'check', task: 'CI-1' });
    await p.look();
    const [text, ...more] = news(p);
    expect(more).toEqual([]);
    expect(text.split('\n').sort()).toEqual(['CI is red. The task that fixes it: CI-1', 'Merge is red: A-3', 'Ready for review: A-1 Task 1', 'Ready for review: A-2 Task 2']);
    p.pump = p.makePump();
    await p.look();
    expect(batches.length).toBeGreaterThan(0);
    for (const b of [...batches]) await run(b); // it was stopped before its position was saved
    write(p, { event: 'ciWatch', sha: 'abc', verdict: 'check', task: 'CI-1' }); // the same commit was watched again
    await p.look();
    expect(news(p)).toEqual([]);
  });

  it('after a long time without an answer it is one message with counts, without what is no longer true', async () => {
    const p = await project({ tasks: many(9) });
    news(p);
    p.discord.fail = 'down';
    for (let i = 1; i <= 9; i += 1) {
      set(p, `A-${i}`, 'review');
      await p.look();
    }
    write(p, { event: 'merge-gate-red', task: 'A-1' });
    p.queue.tasks.push({ id: 'B-1', status: 'proposed', title: 'A new page' });
    set(p, 'A-9', 'running');
    await p.look();
    p.discord.fail = null;
    await p.look(10 * MIN);
    expect(news(p)).toEqual(['News from the queue: 8 tasks are ready for review, 1 merge is red, 1 task is proposed (approve it on the board). See the board.']);
  });

  it('news that is added after a try with a lost answer is not dropped as the same message', async () => {
    const p = await project({ tasks: many(2) });
    p.discord.lost = true;
    set(p, 'A-1', 'review');
    await p.look(20_000);
    expect(p.discord.find('Ready for review: A-1')).toHaveLength(1);
    p.discord.lost = false;
    set(p, 'A-2', 'review');
    await p.look(2 * MIN);
    expect(p.discord.find('Ready for review: A-2')).toHaveLength(1);
  });

  it('news Discord does not take is named in the log as news', async () => {
    const p = await project();
    p.discord.fail = (_route: string, args: Any) => (args.content?.startsWith('Ready') ? { status: 400, body: { code: 200000 } } : null);
    set(p, 'A-1', 'review');
    await p.look(3 * MIN);
    expect(p.said()).toContain(DC.LINES.news('200000'));
  });

  it('nothing is told of what happened before the plugin was on, or before you paired', async () => {
    const time = new Date(START - MIN).toISOString();
    const p = await project({ paired: false, tasks: [{ id: 'A-1', status: 'review', title: 'One' }, { id: 'A-2', status: 'running', title: 'Two' }, { id: 'B-1', status: 'proposed', title: 'New' }], log: [{ time, event: 'merge-gate-red', task: 'A-1' }, { time, event: 'ciWatch', sha: 'abc', verdict: 'check', task: 'CI-1' }] });
    set(p, 'A-2', 'review');
    await p.look();
    await p.pair();
    await p.look();
    expect(p.discord.messages.filter((m: Any) => /is red|Ready|News|Proposed/.test(m.content))).toEqual([]);
    set(p, 'A-2', 'running');
    await p.look();
    set(p, 'A-2', 'review');
    await p.look();
    expect(p.discord.find('Ready for review').map((m: Any) => m.content)).toEqual(['Ready for review: A-2 Two']);
  });

  it('a state file from the version before still counts, and five long lines stay under the limit of a message', async () => {
    const p = await project();
    news(p);
    const { seen: _seen, titles: _titles, ...old } = p.state();
    fs.writeFileSync(p.stateFile, JSON.stringify(old));
    set(p, 'A-1', 'review');
    await p.look();
    expect(news(p)).toEqual(['Ready for review: A-1 One']);
    const text = DC.newsText(Array.from({ length: 5 }, () => ({ kind: 'proposed', id: 'x'.repeat(200), title: '*'.repeat(200) })));
    expect(text.length).toBeLessThan(1_000);
    expect(text.split('\n')).toHaveLength(5);
  });
});

describe('the token and the file of the plugin', () => {
  it('the token is not in a file, a log, a message, an answer or an error, whatever fails', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    for (const fail of ['down', { status: 503, body: { message: TOKEN } }, { status: 400, body: { code: TOKEN, message: TOKEN } }, { status: 429, body: { message: TOKEN } }, { status: 401, body: { message: TOKEN } }]) {
      p.discord.fail = fail;
      p.ask(`Q-${p.discord.calls.length}`);
      await p.look(2 * MIN);
      p.outs.push(await p.plugin({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: {} }));
    }
    expect(p.said().length).toBeGreaterThan(0);
    const files = fs.readdirSync(p.root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => fs.readFileSync(path.join(d.parentPath, d.name), 'utf8'));
    expect(files.length).toBeGreaterThan(4);
    expect([...files, JSON.stringify([p.errs, p.outs, p.discord.messages, p.discord.calls])].filter((t) => t.includes(TOKEN))).toEqual([]);
  });

  it('asks for owner-answer only, ships as a folder, and never prints more than messages and a cursor', async () => {
    const { plugin, error } = PM.checkManifest(manifest);
    expect(error).toBeNull();
    expect(plugin).toMatchObject({ name: 'discord', poll: 15, timeoutSec: 45, unknownNeeds: [], laterEvents: [], canBlock: false });
    expect(plugin.wants.map((w: Any) => w.power)).toEqual(['owner-answer']);
    expect(HC.folderSamples().map((s: Any) => s.name)).toContain('discord');
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.discord.write('{"actions":[["merge","A-1"]]}', { to: p.discord.question('Q-1') });
    await p.look();
    expect(p.ran.map((a: string[]) => a[0])).toEqual(['resolve']);
    for (const out of p.outs) expect(Object.keys(out)).toEqual(['inbox', 'cursor']);
  });
});
