// =============================================================
// slackPlugin.test.ts: the shipped plugin folder hooks-examples/slack (PLUGIN-SLACK-1): owner questions as Slack messages,
// answered with a reply in the thread.
//
// The whole way is run in memory, as in telegramPlugin.test.ts: the real background reader (lib/pluginPump.js) with the test's
// clock, the real inbox (lib/pluginInbox.js), the plugin's own run(), and a fake Slack. The queue commands are recorded and done on
// a queue in memory. The one run with real processes and a server is in queueAnswer.test.ts. No request leaves this machine.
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
const SL = await import('../../../../plugin/docs/queue/hooks-examples/slack/index.mjs');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const START = Date.parse('2026-12-24T10:00:00.000Z');
const MIN = 60_000;
const SECRET = 'fake-slack-token';
const TOKEN = ['xoxb', SECRET].join('-');
const OWNER = 'U0OWNER';
const OTHER = 'U0OTHER';
const BOT = 'U0BOT';
const ROOM = 'C0ROOM';
const manifest = JSON.parse(fs.readFileSync(path.join(HC.SAMPLE_DIR, 'slack', PM.MANIFEST_FILE), 'utf8'));
/** The scopes of the app manifest that plugins.md tells you to paste. */
const SCOPES: string[] = JSON.parse(/"oauth_config": (.*),\r?\n/.exec(fs.readFileSync(path.join(HC.SAMPLE_DIR, '..', 'plugins.md'), 'utf8'))![1]).scopes.bot;

/** A Slack in memory, as its pages describe it: messages in threads, pages of replies, and refusals with status 200. */
function fakeSlack(clock: { now: number }) {
  // scopes: the app's, from the manifest in plugins.md; members: the channels the bot is in.
  const s: Any = { messages: [], calls: [], tooFast: 0, fail: null, page: 1_000, n: 0, lastPost: -Infinity, token: TOKEN, bot: BOT, scopes: [...SCOPES], members: [ROOM] };
  /** The refusal for a call in this channel, or null. */
  const refusal = (channel: string, scope: string) => {
    if (!s.scopes.includes(scope)) return { error: 'missing_scope', needed: scope };
    return /^[UD]/.test(channel) || s.members.includes(channel) ? null : { error: 'not_in_channel' };
  };
  const json = (status: number, body: Any, headers: Record<string, string> = {}) => ({ status, headers: { get: (h: string) => headers[h.toLowerCase()] ?? null }, json: async () => body });
  const stamp = () => `${Math.floor(clock.now / 1000)}.${String(++s.n).padStart(6, '0')}`;
  const put = (m: Any) => (s.messages.push({ type: 'message', ts: stamp(), ...m }), s.messages.at(-1));
  const methods: Record<string, (a: Any) => Any> = {
    'auth.test': () => ({ user_id: s.bot, bot_id: 'B0BOT' }),
    'chat.postMessage': (a) => {
      expect(a.text.length).toBeLessThan(4_000);
      expect(a).toMatchObject({ parse: 'none', mrkdwn: false, unfurl_links: false, unfurl_media: false });
      expect(a).not.toHaveProperty('link_names');
      const no = refusal(a.channel, 'chat:write');
      if (no) return no;
      if (clock.now - s.lastPost < 1_000) s.tooFast += 1;
      s.lastPost = clock.now;
      const channel = a.channel.startsWith('U') ? `D${a.channel.slice(1)}` : a.channel;
      return { channel, ts: put({ channel, user: s.bot, bot_id: 'B0BOT', text: a.text, ...(a.thread_ts ? { thread_ts: a.thread_ts } : {}) }).ts };
    },
    'chat.update': (a) => {
      expect(a.parse).toBe('none');
      expect(a.text.length).toBeLessThan(4_000);
      const m = s.messages.find((x: Any) => x.ts === a.ts && x.channel === a.channel);
      if (!m) return { error: 'message_not_found' };
      if (m.user !== s.bot) return { error: 'cant_update_message' };
      m.text = a.text;
      return {};
    },
    'conversations.replies': (a) => {
      const no = refusal(a.channel, a.channel.startsWith('D') ? 'im:history' : 'groups:history');
      if (no) return no;
      const inThread = s.messages.filter((m: Any) => m.channel === a.channel && (m.ts === a.ts || m.thread_ts === a.ts));
      if (!inThread.some((m: Any) => m.ts === a.ts)) return { error: 'thread_not_found' };
      const list = inThread.filter((m: Any) => m.ts === a.ts || m.ts > a.oldest); // the parent always, as on Slack's own page
      const from = Number(/^next:(\d+)=$/.exec(a.cursor ?? 'next:0=')![1]);
      const size = Math.min(Number(a.limit), s.page);
      return { messages: list.slice(from, from + size).map(({ channel: _c, ...m }: Any) => m), ...(from + size < list.length ? { response_metadata: { next_cursor: `next:${from + size}=` } } : {}) };
    },
  };
  s.send = async (url: string, init: Any) => {
    const u = new URL(url);
    expect(u.origin).toBe('https://slack.com');
    expect(url).not.toContain(SECRET);
    expect(String(init.body ?? '')).not.toContain(SECRET);
    expect(init.redirect).toBe('error');
    const method = u.pathname.replace('/api/', '');
    if (method === 'conversations.replies') expect([init.method, init.body]).toEqual(['GET', undefined]);
    else expect([init.method, init.headers['content-type']]).toEqual(['POST', 'application/json; charset=utf-8']);
    const args = init.body ? JSON.parse(init.body) : Object.fromEntries(u.searchParams);
    s.calls.push({ method, args, at: clock.now });
    const f = typeof s.fail === 'function' ? s.fail(method, args) : s.fail;
    if (f === 'down') throw new TypeError(`fetch failed with ${init.headers.authorization}`);
    if (f) return json(f.status ?? 200, { ok: false, ...f.body, note: init.headers.authorization }, f.headers);
    if (init.headers.authorization !== `Bearer ${s.token}`) return json(200, { ok: false, error: 'invalid_auth' });
    const r = methods[method](args);
    return json(200, r.error ? { ok: false, ...r } : { ok: true, ...r });
  };
  /** A reply in the thread of the message m. */
  s.reply = (m: Any, text: string | undefined, { user = OWNER, ...more }: Any = {}) => put({ channel: m.channel, user, text, thread_ts: m.ts, ...more });
  s.find = (text: string) => s.messages.filter((m: Any) => [BOT, s.bot].includes(m.user) && m.text.includes(text));
  s.question = (id: string) => s.messages.find((m: Any) => m.user === BOT && m.text.startsWith(`Question ${id}`));
  s.of = (method: string) => s.calls.filter((c: Any) => c.method === method);
  /** The most calls of a method in any minute. */
  s.most = (method: string) => Math.max(0, ...s.of(method).map((c: Any) => s.of(method).filter((x: Any) => x.at >= c.at && x.at < c.at + MIN).length));
  return s;
}

/** A project with the plugin on, a queue in memory and a paired owner. */
async function project({ paired = true, channel = OWNER, tasks = [{ id: 'A-1', status: 'running', title: 'One' }] as Any[], log = [] as Any[] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-slack-')));
  temps.push(root);
  const folder = path.join(root, 'q');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'times.jsonl'), log.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const dir = path.join(root, '.ravenseat', 'hooks', 'slack');
  fs.cpSync(path.join(HC.SAMPLE_DIR, 'slack'), dir, { recursive: true });
  const may = ['owner-answer'];
  const entry = { plugin: 'slack', cmd: ['node', '.ravenseat/hooks/slack/index.mjs'], timeoutSec: 45, required: false, may };
  const hooks = Object.fromEntries(manifest.events.map((e: string) => [e, [entry]]));
  const p: Any = { root, folder, now: START, env: { SLACK_BOT_TOKEN: TOKEN, SLACK_CHANNEL: channel }, ran: [], outs: [], errs: [], batches: [], queue: { tasks, question: {}, resolved: [], resolutions: {} } };
  const slack = fakeSlack(p);
  p.slack = slack;
  if (channel === ROOM) slack.scopes.push('groups:history'); // as plugins.md says for a private channel
  /** The queue command of a message, done on the queue in memory. */
  const command = (args: string[]) => {
    p.ran.push(args);
    if (p.commandFails) return { status: 1 };
    const [, id, how, value] = args;
    p.answer(id, how === '--choice' ? p.queue.question[id].choices[Number(value) - 1] : value.trim());
    return { status: 0 };
  };
  p.ask = (id: string, more: Any = {}) => (p.queue.question[id] = { text: `The text of ${id}?`, choices: ['Blue', 'Red'], recommendation: 'Red', track: 'A-1', ...more });
  p.answer = (id: string, answer: string) => {
    p.queue.resolved.push(id);
    p.queue.resolutions[id] = { answer, by: 'owner' };
  };
  const readQueue = () => ({ queue: structuredClone(p.queue), plans: null, mark: crypto.createHash('sha1').update(JSON.stringify(p.queue)).digest('hex') });
  p.apply = (out: Any) => IB.apply({ name: 'slack', plugin: 'slack', may }, { list: out.inbox, cursor: out.cursor }, { root, folder, now: () => p.now, queueOf: () => p.queue, runOne: command, log: (r: Any) => UH.appendLog(folder, r) });
  p.plugin = (batch: Any, more: Any = {}) => SL.run(batch, { env: p.env, dir, send: slack.send, now: () => p.now, sleep: async (ms: number) => void (p.now += ms), ...more });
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
  /** Looks as the reader does, for `ms`. A long time goes in longer steps, at most one poll, so the test is quick. */
  p.look = async (ms = 60_000) => {
    const step = ms > 5 * MIN ? 15_000 : PP.LOOK_MS;
    for (const end = p.now + ms; p.now < end; ) {
      p.now += step;
      expect(p.pump.tick()).toBeNull();
      await p.pump.settle();
    }
  };
  p.rows = () => (fs.existsSync(path.join(folder, UH.LOG_FILE)) ? fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  p.said = () => p.rows().filter((r: Any) => r.event === 'events' && r.stderr).map((r: Any) => r.stderr);
  p.stateFile = path.join(root, '.ravenseat', 'slack', 'state.json');
  p.state = () => JSON.parse(fs.readFileSync(p.stateFile, 'utf8'));
  p.pair = async (user = OWNER) => {
    const { code } = IB.pair(folder, 'slack', { now: p.now });
    slack.reply(slack.find('to pair, run').at(-1), code, { user });
    await p.look();
  };
  await p.look(30_000);
  if (paired) await p.pair();
  return p;
}

describe('acceptance 1: a reply in the thread answers the question once', () => {
  it('a number is the choice; the message shows the answer, and a second reply changes nothing', async () => {
    const p = await project();
    expect(p.slack.find('You are paired.')).toHaveLength(1);
    p.ask('Q-1', { context: 'Blue is <cheaper> & <!channel>.' });
    await p.look();
    const m = p.slack.question('Q-1');
    expect(m.channel).toBe('D0OWNER'); // a direct message, from the user's id
    expect(m.text).toBe('Question Q-1 (A-1)\nThe text of Q-1?\n\n1. Blue\n2. Red (recommended)\n\nBlue is &lt;cheaper&gt; &amp; &lt;!channel&gt;.\n\nReply in this thread with a number, or with your own words.');
    p.slack.reply(m, '2');
    p.slack.reply(m, '1'); // before the first was read
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '2', '--by', 'owner']]);
    expect(m.text).toMatch(/&gt;\.\n\nAnswered: Red$/);
    expect(p.slack.find('Answered Q-1.').map((x: Any) => x.thread_ts)).toEqual([m.ts]);
    expect(p.slack.find('That was answered already.')).toHaveLength(1);
    expect(p.slack.find('Question Q-1')).toHaveLength(1);
    expect(p.slack.tooFast).toBe(0);
  });

  it('own words answer as they were typed, also with a link; a number that is not in the list is refused and never the answer', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2', { choices: [], recommendation: null });
    p.ask('Q-3', { choices: [], recommendation: 'Raven' });
    await p.look();
    expect(p.slack.question('Q-3').text).toMatch(/with ok to take the recommendation\.$/);
    p.slack.reply(p.slack.question('Q-1'), '7');
    p.slack.reply(p.slack.question('Q-2'), '7');
    p.slack.reply(p.slack.question('Q-3'), 'ok');
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-2', '--answer', ' 7', '--by', 'owner'], ['resolve', 'Q-3', '--choice', '1', '--by', 'owner']]);
    expect(p.slack.find('That is not one of the choices.')).toHaveLength(1);
    p.slack.reply(p.slack.question('Q-1'), 'Green &amp; &lt;b&gt;, see <http://a.example|a.example>', { subtype: 'thread_broadcast' });
    await p.look();
    expect(p.ran.at(-1)).toEqual(['resolve', 'Q-1', '--answer', ' Green & <b>, see a.example', '--by', 'owner']);
    expect(SL.plain('<https://a.example/x|the page> <@U1> <!here> <#C1|general> &amp;lt;')).toBe('the page (https://a.example/x) @U1 @here #general &lt;');
  });

  it('a reply the queue did not take is read again, and one that was taken is not', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.lose = true; // the plugin printed its answer, and it was lost
    p.slack.reply(p.slack.question('Q-1'), '1');
    await p.look(20_000);
    expect(p.outs.at(-1).inbox).toHaveLength(1);
    expect(p.ran).toEqual([]);
    p.lose = false;
    p.commandFails = true; // the queue was busy: Ravenseat keeps the cursor
    await p.look(16_000);
    p.commandFails = false;
    await p.look();
    expect(p.ran).toEqual(Array(2).fill(['resolve', 'Q-1', '--choice', '1', '--by', 'owner']));
    expect(p.queue.resolved).toEqual(['Q-1']);
    const n = p.outs.length;
    await p.look(2 * MIN);
    expect(p.outs).toHaveLength(n);
  });

  it('what cannot be read is said in the thread, and a page that is not the last is followed', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const m = p.slack.question('Q-1');
    p.slack.reply(m, 'x'.repeat(2_001));
    p.slack.reply(m, '', { subtype: 'file_share' });
    await p.look();
    expect(p.slack.find('longer than 2000 characters')).toHaveLength(1);
    expect(p.slack.find('Only plain text')).toHaveLength(1);
    p.slack.page = 2;
    for (let i = 0; i < 5; i += 1) p.slack.reply(m, `talk ${i}`, { user: OTHER });
    p.slack.reply(m, 'Blue');
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '1', '--by', 'owner']]);
  });

  it('an answer on the board shows in the message; one answered before it was sent is never shown', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.answer('Q-1', 'Blue, but later');
    await p.look();
    expect(p.slack.question('Q-1').text).toMatch(/\n\nAnswered: Blue, but later$/);
    expect(p.state().items).toEqual({});
    p.slack.fail = 'down';
    p.ask('Q-2');
    await p.look();
    p.answer('Q-2', 'Red');
    await p.look();
    p.slack.fail = null;
    await p.look(6 * MIN);
    expect(p.slack.find('Q-2')).toEqual([]);
  });

  it('a long question is cut, says so and stays under the limit, also when every character is escaped', () => {
    const q = SL.questionText('A-1', { question: 'Q-1', text: '&'.repeat(9_000), choices: Array.from({ length: 80 }, () => '<'.repeat(300)), context: '>'.repeat(9_000) });
    expect(q.text.length).toBeLessThanOrEqual(3_200);
    expect(q.text).toMatch(/Read all of it on the board first\.$/);
    expect(q.text.replace(/&(amp|lt|gt);/g, '')).not.toContain('&');
    expect(SL.cut(`${'a'.repeat(8)}\u{1F426}b`, 10)).toBe(`${'a'.repeat(8)}…`);
  });
});

describe('acceptance 2: only the paired user, and never the bot itself', () => {
  it("a colleague's reply changes nothing and gets no answer", async () => {
    const p = await project({ channel: ROOM });
    p.ask('Q-1');
    await p.look();
    const m = p.slack.question('Q-1');
    const n = p.slack.messages.length;
    p.slack.reply(m, '1', { user: OTHER });
    p.slack.reply(m, 'Blue', { user: OTHER });
    await p.look();
    expect([p.ran, p.queue.resolved]).toEqual([[], []]);
    expect(p.slack.messages).toHaveLength(n + 2);
    expect(p.outs.at(-1).inbox).toEqual([]); // the plugin passes none of it on; the queue's own check is in the next test
    p.slack.reply(m, '2');
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-1', '--choice', '2', '--by', 'owner']]);
  });

  it('when the plugin does not know who you are, the queue itself refuses the colleague', async () => {
    const p = await project({ channel: ROOM });
    p.ask('Q-1');
    await p.look();
    fs.writeFileSync(p.stateFile, JSON.stringify({ ...p.state(), user: null }));
    p.slack.reply(p.slack.question('Q-1'), '1', { user: OTHER });
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.rows().filter((r: Any) => /the sender is not the paired user/.test(r.detail))).toHaveLength(1);
    expect(p.state().user).toBeNull();
    p.slack.reply(p.slack.question('Q-1'), '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.state().user).toBe(OWNER);
  });

  it.each([
    ['its user id', { user: BOT }],
    ['a bot id', { bot_id: 'B1' }],
    ['a bot profile', { bot_profile: { id: 'B1' } }],
    ['the subtype of an app', { subtype: 'bot_message' }],
  ])('a message of an app is never an answer, told by %s alone', async (_what, sign) => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const m = p.slack.question('Q-1');
    const thread = { channel: m.channel, ts: m.ts };
    // Also when the plugin knows no paired user, and when the paired user is the one who seems to write.
    for (const user of [OWNER, null]) expect(SL.readReply({ type: 'message', ts: '9.000001', thread_ts: m.ts, user: OWNER, text: '1', ...sign }, 'K', { me: BOT, user, items: { K: { ...thread, choices: 2 } } }, true)).toBeNull();
    p.slack.reply(m, '1', sign);
    await p.look();
    expect([p.ran, p.outs.at(-1).inbox]).toEqual([[], []]);
  });

  it('unpaired: only a pair code goes on; after unpair another user can pair, and gets the next question', async () => {
    const p = await project({ paired: false, channel: ROOM });
    p.ask('Q-0');
    const [hello] = p.slack.find('to pair, run');
    p.slack.reply(hello, 'pause');
    await p.look();
    expect(p.slack.find('to pair, run')).toHaveLength(1);
    expect(p.slack.question('Q-0')).toBeUndefined();
    expect(p.outs.flatMap((o: Any) => o.inbox)).toEqual([]);
    await p.pair();
    p.ask('Q-1');
    await p.look();
    expect(p.slack.question('Q-1')).toBeDefined();
    IB.unpair(p.folder, 'slack');
    await p.look();
    expect(p.state()).toMatchObject({ user: null, items: {} });
    expect(p.slack.find('to pair, run')).toHaveLength(2);
    await p.pair(OTHER);
    p.ask('Q-2');
    await p.look();
    p.slack.reply(p.slack.question('Q-2'), '1');
    p.slack.reply(p.slack.question('Q-2'), '2', { user: OTHER });
    await p.look();
    expect(p.ran).toEqual([['resolve', 'Q-2', '--choice', '2', '--by', 'owner']]);
  });
});

describe('acceptance 3: only the threads of open questions are read', () => {
  it('no open question: no call at all. An answered one is not read again, and the channel itself never is', async () => {
    const p = await project();
    p.slack.calls.length = 0;
    await p.look(2 * MIN);
    expect(p.slack.calls).toEqual([]);
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    p.answer('Q-1', 'Red');
    await p.look(20_000);
    p.slack.calls.length = 0;
    await p.look(2 * MIN);
    const read = p.slack.of('conversations.replies');
    expect(read.length).toBeGreaterThan(5);
    expect([...new Set(read.map((c: Any) => c.args.ts))]).toEqual([p.slack.question('Q-2').ts]);
    expect([...new Set(p.slack.calls.map((c: Any) => c.method))]).toEqual(['conversations.replies']);
    // Answered here, and the queue's own event about it never came; not sent yet; open, waiting longest; open.
    const items = { A: { ts: '1.1', closed: 'reply', readAt: 0 }, B: { ts: null, closed: null, readAt: 0 }, C: { ts: '1.3', closed: null, readAt: 5 }, D: { ts: '1.4', closed: null, readAt: 1 } };
    expect(SL.threadsOf({ items, pairing: { ts: '1.0', readAt: 0 } }, true)).toEqual(['D', 'C']);
    expect(SL.threadsOf({ items, pairing: { ts: '1.0', readAt: 0 } }, false)).toEqual(['pair']);
  });

  it('20 open threads take turns: at most 30 calls a minute, and each is read within a minute', async () => {
    const p = await project();
    for (let i = 1; i <= 20; i += 1) p.ask(`Q-${i}`);
    await p.look(3 * MIN);
    p.slack.calls.length = 0;
    await p.look(MIN);
    expect(new Set(p.slack.of('conversations.replies').map((c: Any) => c.args.ts)).size).toBe(20);
    await p.look(3 * MIN);
    expect(p.slack.most('conversations.replies')).toBeLessThanOrEqual(30);
    const at = p.slack.of('conversations.replies').map((c: Any) => c.at);
    expect(Math.min(...at.slice(1).map((t: number, i: number) => t - at[i]))).toBeGreaterThanOrEqual(1_000);
    expect(p.slack.tooFast).toBe(0);
  });

  it('a message you deleted is not read any more, and the board is named', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.messages.splice(p.slack.messages.indexOf(p.slack.question('Q-1')), 1);
    await p.look();
    expect(p.slack.find('The message of question Q-1 is gone. Answer it on the board.')).toHaveLength(1);
    expect(p.state().items).toEqual({});
    expect(p.errs).toEqual([]);
  });

  it('with another SLACK_CHANNEL the open question is sent there and answered there', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.env.SLACK_CHANNEL = ROOM;
    p.slack.scopes.push('groups:history');
    await p.look();
    const [, there] = p.slack.find('Question Q-1');
    expect(there.channel).toBe(ROOM);
    p.slack.reply(there, '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });
});

describe('acceptance 4: the idle message, and slack-queue-idle beside it', () => {
  const idle = (n: number) => ({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: { waitingOnOwner: n } });

  it('sends counts only, also before anyone is paired, and touches no state', async () => {
    const p = await project({ paired: false });
    const before = fs.readFileSync(p.stateFile, 'utf8');
    expect(await p.plugin(idle(2))).toEqual({ code: 0, out: { note: 'slack: message sent' } });
    expect(p.slack.find('idle').map((m: Any) => m.text)).toEqual(['Ravenseat: the queue is idle, nothing active or startable. 2 questions wait on you.']);
    expect(SL.idleText(idle(1))).toMatch(/ 1 question waits on you\.$/);
    expect(SL.idleText(idle(0))).toMatch(/startable\.$/);
    expect(fs.readFileSync(p.stateFile, 'utf8')).toBe(before);
  });

  it('a failure is one note and exit 0; a 429 is waited for once when it fits', async () => {
    const p = await project({ paired: false });
    p.slack.fail = { body: { error: 'not_in_channel' } };
    expect(await p.plugin(idle(0))).toEqual({ code: 0, out: { note: SL.LINES.channel('not_in_channel') } });
    p.slack.fail = { status: 429, headers: { 'retry-after': '90' } };
    expect((await p.plugin(idle(0))).out.note).toMatch(/asks to wait 90 s.*was not sent/);
    let n = 0;
    p.slack.fail = () => (n++ === 0 ? { status: 429, headers: { 'retry-after': '7' } } : null);
    const at = p.now;
    expect((await p.plugin(idle(0))).out.note).toBe('slack: message sent');
    expect(p.now - at).toBe(7_000);
    expect((await p.plugin(idle(0), { env: {} })).out.note).toBe(SL.LINES.noToken());
  });

  it('slack-queue-idle is turned on, sends and stays on as before when slack is on too', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-slack-idle-')));
    temps.push(root);
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, '{}\n');
    const env = { SLACK_WEBHOOK_URL: 'https://hooks.example.com/fake-hook', SLACK_BOT_TOKEN: TOKEN, SLACK_CHANNEL: OWNER };
    expect(HC.enableSample('slack-queue-idle', { root, configFile, env }).code).toBe(0);
    expect(HC.enableSample('slack', { root, configFile, env }).code).toBe(0);
    const { hooks } = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    expect(hooks['queue.idle'].map((e: Any) => e.cmd[1])).toEqual(['.ravenseat/hooks/slack-queue-idle.mjs', '.ravenseat/hooks/slack/index.mjs']);
    expect(hooks['owner.needed']).toHaveLength(1);
    const { main } = await import('../../../../plugin/docs/queue/hooks-examples/slack-queue-idle.mjs');
    const sent: Any[] = [];
    const out: string[] = [];
    await main({ input: JSON.stringify(idle(1)), env, send: (async (url: string, init: Any) => (sent.push([url, JSON.parse(init.body).text]), { ok: true, status: 200 })) as Any, out: (l: string) => out.push(l) });
    expect(sent).toEqual([[env.SLACK_WEBHOOK_URL, 'Ravenseat: the queue is idle, nothing active or startable. 1 question waits on you.']]);
    expect(out.join()).toMatch(/message sent/);
  });
});

describe('acceptance 5: the token is nowhere', () => {
  it('not in a file, a log, a message, an answer or an error, whatever fails', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    const failures: [Any, string][] = [
      ['down', SL.LINES.down()],
      [{ status: 503 }, SL.LINES.down()],
      [{ body: { error: 'missing_scope', needed: TOKEN } }, SL.LINES.scope('a history scope for this kind of channel')],
      [{ body: { error: `bad ${TOKEN}` } }, SL.LINES.down()],
      [{ body: { error: 'invalid_auth' } }, SL.LINES.token('invalid_auth')],
      [{ status: 404 }, SL.LINES.refused('HTTP 404')],
    ];
    for (const [fail, line] of failures) {
      p.slack.fail = fail;
      const looks = { schema: 'ravenseat.events.v1', events: [], inbox: { paired: true, cursor: 1_000, replies: [] } };
      if ((await p.run(looks)).exit === 0) await p.run(looks); // the first of another kind says that Slack answers
      expect(p.errs.at(-1), JSON.stringify(fail)).toBe(line);
      p.outs.push(await p.plugin({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: {} }));
    }
    // The lines of a message Slack will not change, and of a limit that lasts.
    const looks = { schema: 'ravenseat.events.v1', events: [], inbox: { paired: true, cursor: 1_000, replies: [] } };
    const state = p.state();
    const [code] = Object.keys(state.items);
    fs.writeFileSync(p.stateFile, JSON.stringify({ ...state, trouble: null, tell: [], items: { [code]: { ...state.items[code], dirty: true } } }));
    p.slack.fail = (m: string) => (m === 'chat.update' ? { status: 400, body: { error: `bad ${TOKEN}` } } : null);
    await p.run(looks);
    expect(p.errs.at(-1)).toBe(SL.LINES.update('HTTP 400'));
    p.slack.fail = { status: 429, body: { error: `bad ${TOKEN}` }, headers: { 'retry-after': '0' } };
    for (let i = 0; i < 4; i += 1) await p.run(looks);
    expect(p.errs.at(-1)).toBe(SL.LINES.limit('HTTP 429'));
    await p.look(10 * MIN); // the reader logs it too
    expect(p.said().length).toBeGreaterThan(0);
    const files = fs.readdirSync(p.root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => fs.readFileSync(path.join(d.parentPath, d.name), 'utf8'));
    expect(files.length).toBeGreaterThan(4);
    expect([...files, JSON.stringify([p.errs, p.outs, p.slack.messages])].filter((t) => t.includes(SECRET))).toEqual([]);
  });

  it('is sent to slack.com only: the variable tests had for another server is ignored', () => {
    for (const server of ['http://127.0.0.1:8080', 'https://example.com', '']) {
      expect(SL.placeOf({ SLACK_BOT_TOKEN: TOKEN, RAVENSEAT_SLACK_TEST_SERVER: server }).api, server).toBe('https://slack.com/api/');
    }
  });
});

describe('the failure paths', () => {
  it('a 429 waits as long as Retry-After says, and nothing is lost or logged', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.reply(p.slack.question('Q-1'), '1');
    p.slack.fail = { status: 429, headers: { 'retry-after': '90' } };
    p.slack.calls.length = 0;
    await p.look(20_000);
    p.slack.fail = null;
    await p.look(3 * MIN);
    const [first, second] = p.slack.calls;
    expect(second.at - first.at).toBeGreaterThanOrEqual(90_000);
    expect(second.at - first.at).toBeLessThan(110_000);
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.errs).toEqual([]);
  });

  it('what was read before a 429 still counts', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    p.slack.reply(p.slack.question('Q-1'), '1');
    p.slack.reply(p.slack.question('Q-2'), '2');
    let n = 0;
    p.slack.fail = (method: string) => (method === 'conversations.replies' && n++ > 0 ? { status: 429, headers: { 'retry-after': '60' } } : null);
    await p.look(20_000);
    expect(p.queue.resolved).toHaveLength(1);
    p.slack.fail = null;
    await p.look(2 * MIN);
    expect(p.queue.resolved.sort()).toEqual(['Q-1', 'Q-2']);
  });

  it('200 with ok: false is an error with its reason, and the message counts as not sent', async () => {
    const p = await project();
    p.slack.fail = { body: { error: 'restricted_action' } };
    p.ask('Q-1');
    await p.look();
    expect(p.said()).toEqual([expect.stringContaining('slack: Slack refuses a request (restricted_action).')]);
    expect(Object.values(p.state().items)).toEqual([expect.objectContaining({ id: 'Q-1', dirty: true, ts: null })]);
    p.slack.fail = null;
    await p.look(6 * MIN);
    expect(p.slack.find('Question Q-1')).toHaveLength(1);
  });

  it.each([
    ['chat.postMessage', { error: 'missing_scope', needed: 'chat:write' }, /lacks the scope chat:write\. Add it/],
    ['chat.postMessage', { error: 'missing_scope' }, /lacks the scope chat:write\./],
    ['conversations.replies', { error: 'missing_scope' }, /lacks a history scope for this kind of channel\. Add it/],
    ['conversations.replies', { error: 'missing_scope', needed: 'channels:history' }, /lacks the scope channels:history\./],
    ['chat.postMessage', { error: 'not_in_channel' }, /the bot is not in the channel, or SLACK_CHANNEL is wrong \(not_in_channel\).*\/invite/],
    ['conversations.replies', { error: 'channel_not_found' }, /the bot is not in the channel.*\(channel_not_found\)/],
    ['auth.test', { error: 'token_revoked' }, /refuses the bot token \(token_revoked\)/],
  ])('%s with %j gives one line that names it', async (method, body, line) => {
    const p = await project({ paired: false, channel: ROOM });
    if (method !== 'auth.test') await p.pair();
    else fs.writeFileSync(p.stateFile, JSON.stringify({ ...p.state(), me: null }));
    p.ask('Q-1');
    p.slack.fail = (m: string) => (m === method ? { body } : null);
    await p.look(12 * MIN);
    expect(p.said()).toEqual([expect.stringMatching(line)]);
  });

  it('Slack is down for 10 minutes: every question comes once, a reply is not lost, and there are two log lines', async () => {
    const p = await project();
    p.ask('Q-0');
    await p.look();
    p.slack.fail = 'down';
    p.slack.reply(p.slack.question('Q-0'), '1');
    for (let i = 1; i <= 5; i += 1) {
      p.ask(`Q-${i}`);
      await p.look(2 * MIN);
    }
    p.slack.fail = null;
    await p.look(7 * MIN);
    for (let i = 1; i <= 5; i += 1) expect(p.slack.find(`Question Q-${i} `), `Q-${i}`).toHaveLength(1);
    expect(p.queue.resolved).toEqual(['Q-0']);
    expect(p.rows().filter((r: Any) => r.event === 'events').map((r: Any) => r.stderr ?? r.note)).toEqual([expect.stringContaining(SL.LINES.down()), expect.stringContaining('the service answers again')]);
    expect(PP.pausedBy(p.folder, 'slack')).toBeNull();
    expect(p.batches.filter((b: Any) => b.n > 0 && b.code !== 0)).toEqual([]);
  });

  it('a question Slack refuses does not hold up the others', async () => {
    const p = await project();
    p.slack.fail = (_m: string, a: Any) => (a.text?.startsWith('Question Q-1 ') ? { body: { error: 'msg_blocked' } } : null);
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look(3 * MIN);
    expect(p.slack.question('Q-2')).toBeDefined();
    p.slack.reply(p.slack.question('Q-2'), '1');
    await p.look(6 * MIN);
    expect(p.queue.resolved).toEqual(['Q-2']);
  });

  it.each(['channel_not_found', 'msg_blocked'])('a thread that fails for good (%s) does not stop the others, and is said once', async (error) => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    const bad = p.slack.question('Q-1').ts;
    p.slack.fail = (m: string, a: Any) => (m === 'conversations.replies' && a.ts === bad ? { body: { error } } : null);
    p.slack.reply(p.slack.question('Q-2'), '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-2']);
    p.ask('Q-3');
    await p.look(3 * MIN);
    p.slack.calls.length = 0;
    await p.look(2 * MIN);
    expect(p.slack.of('conversations.replies').filter((c: Any) => c.args.ts === p.slack.question('Q-3').ts).length).toBeGreaterThanOrEqual(6); // not slowed down
    expect(p.said()).toEqual([expect.stringContaining(`(${error})`)]);
    p.slack.fail = null;
    p.slack.reply(p.slack.question('Q-1'), '2');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-2', 'Q-1']);
  });

  it.each([['no answer', 'down'], ['a 503', { status: 503 }], ['internal_error', { body: { error: 'internal_error' } }]])('a thread that always ends in %s does not stop the others, and is said once', async (_what, fail) => {
    const p = await project();
    for (const id of ['Q-1', 'Q-2', 'Q-3', 'Q-4']) p.ask(id);
    await p.look();
    const bad = ['Q-1', 'Q-2'].map((id) => p.slack.question(id).ts); // two, and they are first in the turn
    p.slack.fail = (m: string, a: Any) => (m === 'conversations.replies' && bad.includes(a.ts) ? fail : null);
    p.slack.reply(p.slack.question('Q-3'), '1');
    await p.look(3 * MIN);
    expect(p.queue.resolved).toEqual(['Q-3']);
    p.slack.calls.length = 0;
    await p.look(2 * MIN);
    expect(p.slack.of('conversations.replies').filter((c: Any) => c.args.ts === p.slack.question('Q-4').ts).length).toBeGreaterThanOrEqual(6); // not slowed down
    expect(p.said()).toEqual([expect.stringContaining(SL.LINES.down())]);
    p.slack.fail = null;
    p.slack.reply(p.slack.question('Q-1'), '2');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-3', 'Q-1']);
  });

  it('when Slack is down for all threads, a look stops after two of them', async () => {
    const p = await project();
    for (let i = 1; i <= 5; i += 1) p.ask(`Q-${i}`);
    await p.look();
    p.slack.fail = (m: string) => (m === 'conversations.replies' ? 'down' : null);
    p.slack.calls.length = 0;
    const looks = { schema: 'ravenseat.events.v1', events: [], inbox: { paired: true, cursor: 1_000, replies: [] } };
    expect(await p.plugin(looks)).toEqual({ code: 1, err: SL.LINES.down() });
    expect(p.slack.of('conversations.replies')).toHaveLength(2);
  });

  it('a question Slack refuses is said once, and the threads of the others are read as often as before', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.fail = (_m: string, a: Any) => (/^Question Q-[23] /.test(a.text) ? { body: { error: a.text.startsWith('Question Q-2') ? 'msg_blocked' : 'restricted_action' } } : null);
    p.ask('Q-2');
    p.ask('Q-3');
    await p.look(3 * MIN);
    p.slack.calls.length = 0;
    await p.look(2 * MIN);
    expect(p.slack.of('conversations.replies').length).toBeGreaterThanOrEqual(6);
    // Each refusal has its own line, whichever was tried first.
    expect(p.said().map((l: string) => /\((\w+)\)/.exec(l)?.[1]).sort()).toEqual(['msg_blocked', 'restricted_action']);
    p.slack.reply(p.slack.question('Q-1'), '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
    p.slack.fail = null;
    await p.look(6 * MIN);
    for (const id of ['Q-2', 'Q-3']) expect(p.slack.find(`Question ${id} `), id).toHaveLength(1);
  });

  it.each([false, true])('a question Slack refuses for good waits longer before each new try, and its line is logged once (another thread is read: %s)', async (other) => {
    const p = await project();
    if (other) p.ask('Q-1');
    await p.look();
    p.slack.fail = (_m: string, a: Any) => (/^Question Q-2 /.test(a.text) ? { body: { error: 'msg_blocked' } } : null);
    p.ask('Q-2');
    p.slack.calls.length = 0;
    await p.look(30 * MIN);
    const tries = p.slack.of('chat.postMessage').map((c: Any) => c.at);
    expect(tries.length).toBeGreaterThanOrEqual(5);
    expect(tries.length).toBeLessThanOrEqual(9); // 1, 2, 4 and then 5 minutes apart
    expect(tries[1] - tries[0]).toBeGreaterThanOrEqual(MIN);
    expect(tries[3] - tries[2]).toBeGreaterThanOrEqual(4 * MIN);
    expect(p.said()).toEqual([expect.stringContaining('(msg_blocked)')]);
    expect(p.rows().filter((r: Any) => r.stderr)).toHaveLength(1);
    p.slack.fail = null;
    await p.look(6 * MIN);
    expect(p.slack.find('Question Q-2 ')).toHaveLength(1);
  });

  it('two questions Slack refuses with different words, and no thread to read: one row for each, not one for each try', async () => {
    const p = await project();
    p.slack.fail = (_m: string, a: Any) => (/^Question Q-[12] /.test(a.text) ? { body: { error: a.text.startsWith('Question Q-1') ? 'msg_blocked' : 'restricted_action' } } : null);
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look(40 * MIN);
    expect(p.said().map((l: string) => /\((\w+)\)/.exec(l)?.[1]).sort()).toEqual(['msg_blocked', 'restricted_action']);
  });

  it('the token of another bot is asked who it is before anything is sent or read, so no line comes about the old messages', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    const old = new Set(p.slack.messages.map((m: Any) => m.ts));
    p.answer('Q-2', 'Red'); // its message is to be changed, and the new bot may not
    p.slack.token = p.env.SLACK_BOT_TOKEN = ['xoxb', 'fake', 'bot2'].join('-');
    p.slack.bot = 'U0BOT2';
    p.slack.fail = (_m: string, a: Any) => (old.has(a.ts) ? { body: { error: 'channel_not_found' } } : null);
    p.slack.calls.length = 0;
    await p.look(3 * MIN);
    expect(p.slack.calls[0].method).toBe('auth.test');
    expect(p.said()).toEqual([]);
    const asked = p.slack.messages.filter((m: Any) => m.text.startsWith('Question Q-1'));
    expect(asked.map((m: Any) => m.user)).toEqual([BOT, 'U0BOT2']);
    p.slack.reply(asked[1], '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-2', 'Q-1']);
  });

  it.each([false, true])('the token of another bot: the pairing message and the open questions are sent again (the old token was refused first: %s)', async (refused) => {
    const p = await project({ paired: false });
    const swap = async (bot: string) => {
      const old = new Set(p.slack.messages.map((m: Any) => m.ts));
      p.slack.token = p.env.SLACK_BOT_TOKEN = ['xoxb', 'fake', bot].join('-');
      if (refused) {
        p.env.SLACK_BOT_TOKEN = TOKEN;
        if (p.slack.token !== TOKEN) await p.look(30_000);
        p.env.SLACK_BOT_TOKEN = p.slack.token;
      }
      p.slack.bot = bot;
      p.slack.fail = (m: string, a: Any) => (m === 'conversations.replies' && old.has(a.ts) ? { body: { error: 'channel_not_found' } } : null);
      await p.look(3 * MIN);
    };
    await swap('U0BOT2');
    expect(p.slack.find('to pair, run').map((m: Any) => m.user)).toEqual([BOT, 'U0BOT2']);
    await p.pair();
    p.ask('Q-1');
    await p.look();
    await swap('U0BOT3');
    const asked = p.slack.messages.filter((m: Any) => m.text.startsWith('Question Q-1'));
    expect(asked.map((m: Any) => m.user)).toEqual(['U0BOT2', 'U0BOT3']);
    p.slack.reply(asked[1], '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('a bare 1 on a question without choices is not taken as the recommendation: the thread says what to write', async () => {
    const p = await project();
    p.ask('Q-1', { choices: [], recommendation: 'Raven' });
    p.ask('Q-2', { choices: [], recommendation: null });
    await p.look();
    p.slack.reply(p.slack.question('Q-1'), '1');
    p.slack.reply(p.slack.question('Q-2'), '1.');
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.slack.find('This question has no numbered choices.').map((m: Any) => [m.thread_ts, m.text])).toEqual([
      [p.slack.question('Q-1').ts, 'This question has no numbered choices. Reply with ok to take the recommendation, or with a fuller answer. Nothing was changed.'],
      [p.slack.question('Q-2').ts, 'This question has no numbered choices. Reply with a fuller answer. Nothing was changed.'],
    ]);
    p.slack.reply(p.slack.question('Q-1'), 'ok');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it('a reply with a file is not an answer, also when it has text and no subtype', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.reply(p.slack.question('Q-1'), 'See the picture', { files: [{ id: 'F1' }] });
    await p.look();
    expect(p.ran).toEqual([]);
    expect(p.slack.find('Only plain text')).toHaveLength(1);
    p.slack.reply(p.slack.question('Q-1'), '1', { files: [] });
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
  });

  it.each([['no answer', 'down'], ['a 503', { status: 503 }], ['internal_error', { body: { error: 'internal_error' } }]])('SLACK-API-FIX-1: a new question whose post always ends in %s does not stop the reading of the other threads, and is said once', async (_what, fail) => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    p.slack.fail = (_m: string, a: Any) => (/^Question Q-[34] /.test(a.text) ? fail : null);
    p.ask('Q-3');
    p.ask('Q-4');
    p.slack.reply(p.slack.question('Q-1'), '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-1']);
    p.ask('Q-5'); // and a newer question is still sent
    await p.look(3 * MIN);
    expect(p.slack.question('Q-5')).toBeDefined();
    p.slack.calls.length = 0;
    await p.look(5 * MIN);
    expect(p.slack.of('conversations.replies').filter((c: Any) => c.args.ts === p.slack.question('Q-2').ts).length).toBeGreaterThanOrEqual(15); // not slowed down
    expect(p.slack.of('chat.postMessage').length).toBeLessThanOrEqual(6); // Slack may have taken it each time: not every 15 seconds
    expect(p.said()).toEqual([expect.stringContaining(SL.LINES.down())]);
    p.slack.fail = null;
    await p.look(6 * MIN);
    for (const id of ['Q-3', 'Q-4']) expect(p.slack.find(`Question ${id} `), id).toHaveLength(1);
  });

  it('a note or a change of a message that always ends in a 503 stops nothing either', async () => {
    const p = await project();
    for (const id of ['Q-1', 'Q-2', 'Q-3']) p.ask(id);
    await p.look();
    p.slack.fail = (m: string, a: Any) => (m === 'chat.update' || /Only plain text/.test(a.text) ? { status: 503 } : null);
    p.slack.reply(p.slack.question('Q-1'), '', { subtype: 'file_share' });
    p.answer('Q-2', 'Red');
    await p.look();
    p.slack.reply(p.slack.question('Q-3'), '1');
    await p.look();
    expect(p.queue.resolved).toEqual(['Q-2', 'Q-3']);
    await p.look(20 * MIN);
    expect(p.state().notes).toEqual([]); // given up
    p.slack.fail = null;
    await p.look(6 * MIN);
    expect(p.slack.question('Q-2').text).toMatch(/Answered: Red$/);
  });

  it('SLACK-API-FIX-1: one 429 with a long Retry-After is said at once, and nothing is sent before it ends', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.fail = { status: 429, headers: { 'retry-after': '3600' } };
    p.slack.calls.length = 0;
    await p.look();
    expect(p.said()).toEqual([expect.stringContaining('Slack asks this app to wait 60 minutes')]);
    const from = p.slack.calls[0].at;
    p.slack.fail = null;
    p.ask('Q-2');
    const idle = { schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: {} };
    expect((await p.plugin(idle)).out.note).toMatch(/asks to wait.*was not sent/);
    await p.look(55 * MIN);
    expect(p.slack.calls).toHaveLength(1);
    await p.look(12 * MIN);
    expect(p.slack.calls[1].at - from).toBeGreaterThanOrEqual(3_600_000);
    expect(p.slack.question('Q-2')).toBeDefined();
    expect(p.said()).toHaveLength(1);
  });

  it('a long wait after some short ones is said too, and another SLACK_CHANNEL does not wait for it', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.fail = { status: 429, headers: { 'retry-after': '30' } };
    await p.look(5 * MIN);
    p.slack.fail = { status: 429, headers: { 'retry-after': '7200' } };
    await p.look(15 * MIN);
    expect(p.said()).toEqual([expect.stringContaining('keeps telling this app to wait'), expect.stringContaining('to wait 120 minutes')]);
    p.slack.fail = null;
    p.slack.scopes.push('groups:history');
    p.env.SLACK_CHANNEL = ROOM;
    await p.look(6 * MIN);
    expect(p.slack.question('Q-1')).toBeDefined();
    expect(p.slack.find('Question Q-1').at(-1).channel).toBe(ROOM);
  });

  it('the token of another app does not wait for the old one; the same token does, also with a state from before this was kept', async () => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.fail = { status: 429, headers: { 'retry-after': '7200' } };
    await p.look(5 * MIN);
    p.slack.fail = null;
    const { app, ...old } = p.state();
    expect(app).toMatch(/^[0-9a-f]{16}$/);
    fs.writeFileSync(p.stateFile, JSON.stringify(old));
    p.slack.calls.length = 0;
    p.ask('Q-2');
    await p.look(5 * MIN);
    expect(p.slack.calls).toEqual([]);
    expect(p.state().app).toBe(app);
    p.slack.token = p.env.SLACK_BOT_TOKEN = ['xoxb', 'fake', 'other-app'].join('-');
    const idle = { schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: {} };
    expect((await p.plugin(idle)).out.note).toBe('slack: message sent'); // before the reader has looked
    await p.look(6 * MIN);
    expect(p.slack.question('Q-2')).toBeDefined();
    expect(p.state()).toMatchObject({ notBefore: 0, limited: null });
    expect(fs.readFileSync(p.stateFile, 'utf8')).not.toContain('other-app');
  });

  it('SLACK-API-FIX-1: the line about a wrong token says that the background reader must be restarted, and never holds the token', async () => {
    const p = await project();
    p.slack.fail = { body: { error: 'invalid_auth', needed: TOKEN } };
    p.ask('Q-1');
    await p.look();
    expect(p.said()).toEqual([expect.stringMatching(/refuses the bot token \(invalid_auth\).*restart the background reader \(see plugins\.md\)\.$/)]);
    expect(p.said().join()).not.toContain(SECRET);
    for (const kind of ['noToken', 'noChannel', 'channel']) expect(SL.LINES[kind]('x')).toContain('restart the background reader');
    for (const line of Object.values(SL.LINES) as Any[]) expect(line('message_limit_exceeded').length).toBeLessThan(300); // hooks.log cuts there
  });

  it('the scopes of the manifest in plugins.md are enough for a direct message; a private channel says which one it needs', async () => {
    const p = await project();
    expect(p.slack.scopes).toEqual(['chat:write', 'im:history']);
    p.env.SLACK_CHANNEL = ROOM;
    p.ask('Q-1');
    await p.look();
    expect(p.said()).toEqual([expect.stringContaining('the app lacks the scope groups:history.')]);
    p.slack.members = [];
    p.slack.scopes.push('groups:history');
    await p.look(6 * MIN);
    expect(p.said().at(-1)).toContain('the bot is not in the channel');
  });

  it('a thread of more pages than one look reads is read on from where it stopped, and the others get their turn', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    p.slack.page = 1;
    for (let i = 0; i < 20; i += 1) p.slack.reply(p.slack.question('Q-1'), `talk ${i}`, { user: OTHER });
    p.slack.reply(p.slack.question('Q-1'), '1');
    p.slack.reply(p.slack.question('Q-2'), '2');
    await p.look(3 * MIN);
    expect(p.queue.resolved.sort()).toEqual(['Q-1', 'Q-2']);
    expect(p.errs).toEqual([]);
  });

  it('an app with 1 read a minute: pages are not read twice, and one line says why it is slow', async () => {
    const p = await project();
    p.ask('Q-1');
    p.ask('Q-2');
    await p.look();
    p.slack.page = 2;
    for (let i = 0; i < 5; i += 1) p.slack.reply(p.slack.question('Q-1'), `talk ${i}`, { user: OTHER });
    let last = -Infinity;
    p.slack.fail = (m: string) => {
      if (m !== 'conversations.replies') return null;
      const left = last + MIN - p.now;
      if (left > 0) return { status: 429, body: { error: 'ratelimited' }, headers: { 'retry-after': `${Math.ceil(left / 1000)}` } };
      last = p.now;
      return null;
    };
    await p.look(20 * MIN);
    expect(p.said()).toEqual([expect.stringContaining('Slack keeps telling this app to wait (ratelimited)')]);
    p.slack.reply(p.slack.question('Q-1'), '1');
    p.slack.reply(p.slack.question('Q-2'), '1');
    await p.look(5 * MIN);
    expect(p.queue.resolved.sort()).toEqual(['Q-1', 'Q-2']); // each has its turn, also when the other was the one that was read
    expect(p.said()).toHaveLength(1);
  });

  it.each([
    [{ status: 429, headers: { 'retry-after': '30' } }, 'Slack keeps telling this app to wait (HTTP 429)'],
    [{ body: { error: 'message_limit_exceeded' } }, 'the workspace sends too many messages (message_limit_exceeded). It is tried again by itself.'],
  ])('a limit that lasts (%j) is said once, and the work goes on after it', async (fail, line) => {
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.reply(p.slack.question('Q-1'), '1');
    p.slack.fail = fail;
    await p.look(20 * MIN);
    expect(p.said()).toEqual([expect.stringContaining(line)]);
    p.slack.fail = null;
    await p.look(6 * MIN);
    expect(p.queue.resolved).toEqual(['Q-1']);
    expect(p.said()).toHaveLength(1);
  });

  it('a message Slack will not change is said once, and holds nothing up', async () => {
    const p = await project();
    for (const id of ['Q-1', 'Q-2', 'Q-3']) p.ask(id);
    await p.look();
    p.slack.fail = (m: string) => (m === 'chat.update' ? { body: { error: 'cant_update_message' } } : null);
    p.answer('Q-1', 'Red');
    await p.look(2 * MIN);
    p.answer('Q-2', 'Red');
    p.slack.reply(p.slack.question('Q-3'), '1');
    await p.look(2 * MIN);
    expect(p.queue.resolved).toEqual(['Q-1', 'Q-2', 'Q-3']);
    expect(p.said()).toEqual([expect.stringContaining('Slack did not change a message (cant_update_message)')]);
    expect(p.state().items).toEqual({});
  });

  it('without a token, a channel, the power or a batch it says which, and sends nothing', async () => {
    const p = await project();
    p.slack.calls.length = 0;
    const look = { schema: 'ravenseat.events.v1', events: [], inbox: { paired: true, cursor: 1, replies: [] } };
    expect(await p.plugin(look, { env: { SLACK_CHANNEL: ROOM } })).toEqual({ code: 1, err: SL.LINES.noToken() });
    expect(await p.plugin(look, { env: { ...p.env, SLACK_BOT_TOKEN: 'fake-no-bot' } })).toEqual({ code: 1, err: SL.LINES.noToken() });
    expect(await p.plugin(look, { env: { ...p.env, SLACK_CHANNEL: '#general' } })).toEqual({ code: 1, err: SL.LINES.noChannel() });
    expect(await p.plugin({ ...look, inbox: undefined })).toEqual({ code: 1, err: SL.LINES.noPower() });
    expect(await p.plugin({ schema: 'x' })).toEqual({ code: 1, err: SL.LINES.noBatch() });
    expect(p.slack.calls).toEqual([]);
  });

  it('a state file that cannot be saved gives one line, and leaves no tmp file', async () => {
    const p = await project();
    const event = { id: 'e', name: 'question.opened', task: null, data: { question: 'Q-9', text: 'x', code: 'ABCD2345', choices: [] } };
    const batch = { schema: 'ravenseat.events.v1', events: [event], inbox: { paired: true, cursor: 1, replies: [] } };
    const rename = async () => Promise.reject(Object.assign(new Error('no'), { code: 'EBUSY' }));
    expect(await p.plugin(batch, { rename })).toEqual({ code: 1, err: SL.LINES.state() });
    expect(fs.readdirSync(path.dirname(p.stateFile)).sort()).toEqual(['.gitignore', 'state.json']);
  });
});

describe('news: proposed, ready for review, a red merge or CI, and idle', () => {
  const write = (p: Any, row: Any) => fs.appendFileSync(path.join(p.folder, 'times.jsonl'), `${JSON.stringify({ time: new Date(p.now).toISOString(), ...row })}\n`);
  const set = (p: Any, id: string, status: string) => void (p.queue.tasks.find((x: Any) => x.id === id).status = status);
  /** What the bot wrote since the last call. */
  const news = (p: Any) => {
    const all = p.slack.find('').map((m: Any) => m.text);
    const fresh = all.slice(p.told ?? 0);
    p.told = all.length;
    return fresh;
  };
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `A-${i + 1}`, status: 'running', title: `Task ${i + 1}` }));

  it('each is one short line, and a start, a step or a finished review says nothing', async () => {
    const p = await project({ tasks: [{ id: 'A-1', status: 'waiting', title: 'Fix\nthe <login>' }] });
    news(p);
    set(p, 'A-1', 'running');
    await p.look();
    expect(news(p)).toEqual([]);
    set(p, 'A-1', 'review');
    await p.look();
    expect(news(p)).toEqual(['Ready for review: A-1 Fix the &lt;login&gt;']);
    write(p, { event: 'merge-gate-red', task: 'A-1' });
    await p.look();
    expect(news(p)).toEqual(['Merge is red: A-1 Fix the &lt;login&gt;']);
    write(p, { event: 'batch-culprit', task: 'A-1' });
    await p.look();
    expect(news(p)).toEqual(['Merge is red: A-1 Fix the &lt;login&gt;']);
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
    p.slack.fail = 'down';
    p.queue.tasks.push({ id: 'B-2', status: 'proposed', title: 'Another' });
    await p.look();
    set(p, 'B-2', 'waiting');
    await p.look();
    p.slack.fail = null;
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
    p.slack.fail = 'down';
    for (let i = 1; i <= 9; i += 1) {
      set(p, `A-${i}`, 'review');
      await p.look();
    }
    write(p, { event: 'merge-gate-red', task: 'A-1' });
    p.queue.tasks.push({ id: 'B-1', status: 'proposed', title: 'A new page' });
    set(p, 'A-9', 'running');
    await p.look();
    p.slack.fail = null;
    await p.look(10 * MIN);
    expect(news(p)).toEqual(['News from the queue: 8 tasks are ready for review, 1 merge is red, 1 task is proposed (approve it on the board). See the board.']);
  });

  it('nothing is told of what happened before the plugin was on, or before you paired', async () => {
    const time = new Date(START - MIN).toISOString();
    const p = await project({ paired: false, tasks: [{ id: 'A-1', status: 'review', title: 'One' }, { id: 'A-2', status: 'running', title: 'Two' }, { id: 'B-1', status: 'proposed', title: 'New' }], log: [{ time, event: 'merge-gate-red', task: 'A-1' }, { time, event: 'ciWatch', sha: 'abc', verdict: 'check', task: 'CI-1' }] });
    set(p, 'A-2', 'review');
    await p.look();
    await p.pair();
    await p.look();
    expect(p.slack.messages.filter((m: Any) => /is red|Ready|News|Proposed/.test(m.text))).toEqual([]);
    set(p, 'A-2', 'running');
    await p.look();
    set(p, 'A-2', 'review');
    await p.look();
    expect(p.slack.find('Ready for review').map((m: Any) => m.text)).toEqual(['Ready for review: A-2 Two']);
  });

  it('a state file from the version before still counts, and long titles stay short', async () => {
    const p = await project({ tasks: [{ id: 'A-1', status: 'running', title: '&'.repeat(500) }] });
    news(p);
    const { told: _told, titles: _titles, ...old } = p.state();
    fs.writeFileSync(p.stateFile, JSON.stringify(old));
    set(p, 'A-1', 'review');
    await p.look();
    expect(news(p)).toEqual([`Ready for review: A-1 ${'&amp;'.repeat(15)}…`]);
  });
});

describe('the file of the plugin', () => {
  it('asks for owner-answer only, ships as a folder, and never prints more than messages and a cursor', async () => {
    const { plugin, error } = PM.checkManifest(manifest);
    expect(error).toBeNull();
    expect(plugin).toMatchObject({ name: 'slack', poll: 15, timeoutSec: 45, unknownNeeds: [], laterEvents: [], canBlock: false });
    expect(plugin.wants.map((w: Any) => w.power)).toEqual(['owner-answer']);
    expect(HC.folderSamples().map((s: Any) => s.name)).toContain('slack');
    const p = await project();
    p.ask('Q-1');
    await p.look();
    p.slack.reply(p.slack.question('Q-1'), '{"actions":[["merge","A-1"]]}');
    await p.look();
    expect(p.ran.map((a: string[]) => a[0])).toEqual(['resolve']);
    for (const out of p.outs) expect(Object.keys(out)).toEqual(['inbox', 'cursor']);
  });

  it('a path below it or another case is not the plugin', () => {
    for (const name of ['slack/lib', 'Slack', '../slack']) expect(HC.folderSample(name), name).toBeNull();
  });
});
