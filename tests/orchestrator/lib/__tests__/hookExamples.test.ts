// =============================================================
// hookExamples.test.ts: the notify sample user hooks in plugin/docs/queue/hooks-examples/ (ECO-5, PLUGIN-FIX-2):
// ntfy-owner-needed.mjs (owner.needed), slack-queue-idle.mjs and notify-discord.mjs (both owner.needed and queue.idle).
//
// Locks: (1) each sample reads a ravenseat.hook.v1 payload from stdin and builds ONE short request with counts only:
// no task ids, titles, file names, project paths or the secret URL in the body or the note; (2) the URL comes only from
// the environment variable; without it the sample sends nothing and answers one line, and resolves 0; (3) a URL that is
// not https (or carries a password) is refused; redirects are never followed; (4) a failed send is one note without the
// URL. Unit level: no child process, no network (the send function is a stub; stdin is a stream).
// =============================================================
import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';

const EX = '../../../../plugin/docs/queue/hooks-examples';

const SECRET_TOPIC = 'fake-topic-abc123';
const SECRET_SLACK = 'https://hooks.slack.com/services/fake-T000/fake-B000/fake-secret';
const payload = (event: string, waitingOnOwner = 2) => ({
  schema: 'ravenseat.hook.v1',
  event,
  projectRoot: '/home/me/secret-project',
  baseBranch: 'main',
  task: { id: 'A-1', title: 'Add login', files: ['src/login.js'] },
  counts: { waitingOnOwner, active: 0, startable: 0 },
});

type Call = { url: string; init: Record<string, unknown> };
function stub(status = 200) {
  const calls: Call[] = [];
  const send = async (url: string, init: Record<string, unknown>) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status };
  };
  return { calls, send };
}
async function run(mod: { main: (o: object) => Promise<number> }, input: string, env: Record<string, string>, send: unknown) {
  const out: string[] = [];
  const code = await mod.main({ input, env, send, out: (l: string) => out.push(l) });
  return { code, out };
}
const LEAKS = [/A-1/, /Add login/, /login\.js/, /secret-project/, /fake-topic/, /fake-secret/, /hooks\.slack\.com/];

const SAMPLES = [
  { file: 'ntfy-owner-needed.mjs', event: 'owner.needed', env: { NTFY_TOPIC: SECRET_TOPIC }, envName: 'NTFY_TOPIC' },
  { file: 'slack-queue-idle.mjs', event: 'queue.idle', env: { SLACK_WEBHOOK_URL: SECRET_SLACK }, envName: 'SLACK_WEBHOOK_URL' },
  { file: 'notify-discord.mjs', event: 'owner.needed', env: { DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/fake-secret' }, envName: 'DISCORD_WEBHOOK_URL' },
];

describe.each(SAMPLES)('$file', ({ file, event, env, envName }) => {
  const load = () => import(`${EX}/${file}`);

  it('reads the v1 payload from stdin and builds one short request with counts only', async () => {
    const mod = await load();
    const input = await mod.readInput(Readable.from([JSON.stringify(payload(event)).slice(0, 20), JSON.stringify(payload(event)).slice(20)]));
    const { calls, send } = stub();
    const { code, out } = await run(mod, input, env, send);
    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    const { init } = calls[0];
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    const body = String(init.body);
    expect(body.length).toBeLessThan(200);
    expect(body).toMatch(/Ravenseat/);
    expect(body).toMatch(/2 questions wait on you/);
    for (const re of LEAKS) expect(body).not.toMatch(re);
    expect(JSON.stringify(init.headers)).not.toMatch(/fake-/);
    expect(out).toHaveLength(1);
    for (const re of LEAKS) expect(out[0]).not.toMatch(re);
    expect(JSON.parse(out[0]).note).toMatch(/sent/);
  });

  it('takes the URL only from the environment variable: without it nothing is sent, one line, exit 0', async () => {
    const mod = await load();
    const { calls, send } = stub();
    const { code, out } = await run(mod, JSON.stringify(payload(event)), {}, send);
    expect(code).toBe(0);
    expect(calls).toHaveLength(0);
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]).note).toBe(`${file.replace('.mjs', '')}: ${envName} is not set, nothing sent`);
    // The payload never names a URL: one in it is not used.
    const withUrl = { ...payload(event), url: 'https://evil.example/x', webhook: 'https://evil.example/y' };
    expect(mod.requestFor(withUrl, {})).toEqual({ skip: `${file.replace('.mjs', '')}: ${envName} is not set, nothing sent` });
  });

  it('refuses a plain http URL and one with a password, and sends nothing for another event or schema', async () => {
    const mod = await load();
    expect(mod.requestFor(payload(event), { [envName]: 'http://example.com/x' })).toHaveProperty('skip');
    expect(mod.requestFor(payload(event), { [envName]: 'https://user:pw@example.com/x' })).toHaveProperty('skip');
    expect(mod.requestFor(payload('after.merge'), env)).toHaveProperty('skip');
    expect(mod.requestFor({ ...payload(event), schema: 'other' }, env)).toHaveProperty('skip');
    const { calls, send } = stub();
    const { code, out } = await run(mod, 'not json', env, send);
    expect([code, calls.length, out.length]).toEqual([0, 0, 1]);
  });

  it('a failed send is one note without the URL, and still exit 0', async () => {
    const mod = await load();
    const send = async (url: string) => {
      throw new TypeError(`fetch failed for ${url}`);
    };
    const { code, out } = await run(mod, JSON.stringify(payload(event)), env, send);
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/failed \(TypeError\)/);
    for (const re of LEAKS) expect(out[0]).not.toMatch(re);
  });

  /** main with a clock that only moves when the hook waits, against the answers in order (the last one repeats). */
  async function against(answers: { status: number; after?: string }[], sent: string = event) {
    const mod = await load();
    let t = Date.now();
    let n = 0;
    const waits: number[] = [];
    const out: string[] = [];
    const send = async () => {
      const a = answers[Math.min(n, answers.length - 1)];
      n += 1;
      return { ok: a.status < 300, status: a.status, headers: { get: (h: string) => (h.toLowerCase() === 'retry-after' ? (a.after ?? null) : null) } };
    };
    const sleep = async (ms: number) => {
      waits.push(ms);
      t += ms;
    };
    const code = await mod.main({ input: JSON.stringify(payload(sent)), env, send, now: () => t, sleep, out: (l: string) => out.push(l) });
    expect(code).toBe(0);
    expect(out).toHaveLength(1);
    for (const re of LEAKS) expect(out[0]).not.toMatch(re);
    return { requests: n, waits, note: JSON.parse(out[0]).note as string };
  }

  it('a 429 with Retry-After 1 gives exactly two requests, one second apart (PLUGIN-FIX-2)', async () => {
    const r = await against([{ status: 429, after: '1' }, { status: 200 }]);
    expect(r).toMatchObject({ requests: 2, waits: [1000] });
    expect(r.note).toMatch(/ sent$/);
    const date = await against([{ status: 503, after: new Date(Date.now() + 5_000).toUTCString() }, { status: 200 }]);
    expect(date.requests).toBe(2);
    expect(date.waits[0]).toBeGreaterThan(2_000);
    expect(date.waits[0]).toBeLessThanOrEqual(5_000);
  });

  it('a dead service gives two requests, one note and exit 0; a refusal or a wait that does not fit gives one (PLUGIN-FIX-2)', async () => {
    const dead = await against([{ status: 503 }]);
    expect(dead).toMatchObject({ requests: 2, waits: [1000] });
    expect(dead.note).toMatch(/HTTP 503$/);
    expect(await against([{ status: 429, after: '10' }])).toMatchObject({ requests: 1, waits: [] });
    expect((await against([{ status: 401 }])).requests).toBe(1);
  });

  it('each event in the catalog gives a message (PLUGIN-FIX-2)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { sampleFor } = require('../../../../plugin/scripts/orchestrator/lib/hookCatalog.js');
    const { events } = sampleFor(file.replace('.mjs', ''));
    expect(events).toHaveLength(file.startsWith('ntfy') ? 1 : 2);
    for (const ev of events) expect((await against([{ status: 200 }], ev)).note).toMatch(/ sent$/);
  });
});

describe('the sample specifics', () => {
  it('ntfy: a topic name goes to ntfy.sh, an https URL or a local http server is taken as is', async () => {
    const N = await import(`${EX}/ntfy-owner-needed.mjs`);
    expect(N.requestFor(payload('owner.needed'), { NTFY_TOPIC: SECRET_TOPIC }).url).toBe(`https://ntfy.sh/${SECRET_TOPIC}`);
    expect(N.topicUrl('https://ntfy.example.org/fake-t')).toBe('https://ntfy.example.org/fake-t');
    expect(N.topicUrl('http://localhost:8080/fake-t')).toBe('http://localhost:8080/fake-t');
    expect(N.topicUrl('bad topic/../x')).toBeNull();
    expect(N.messageFor({ counts: { waitingOnOwner: 1 } })).toBe('Ravenseat: 1 question waits on you');
    expect(N.messageFor({ counts: { waitingOnOwner: 'A-1 secret' } })).toBe('Ravenseat: the queue needs you');
  });

  // FIX-REVIEW-1812C-1: run() says it never throws; a payload with an odd type killed the hook with no output.
  it('auto-approve-rules: a projectRoot or class of the wrong type is a note and no approval, never a throw', async () => {
    const A = await import(`${EX}/auto-approve-rules.mjs`);
    const task = { class: 'K', branch: 'queue/A', files: ['docs/a.md'] };
    const git = () => '1\t1\tdocs/a.md\n';
    for (const e of [
      { projectRoot: 42, baseBranch: 'main', task },
      { projectRoot: { a: 1 }, baseBranch: 'main', task },
      { baseBranch: 'main', task: { ...task, class: { toString: 1, valueOf: 1 } } },
    ]) {
      const r = A.run({ input: JSON.stringify(e), git, env: {} });
      expect(r.approve).toBeUndefined();
      expect(r.note).toBe('auto-approve-rules: the payload could not be checked, not approved');
    }
  });

  it('discord: the request says who sends it, in the form Discord asks for', async () => {
    const D = await import(`${EX}/notify-discord.mjs`);
    const { init } = D.requestFor(payload('queue.idle'), { DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/fake-secret' });
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'User-Agent': expect.stringMatching(/^DiscordBot \(https:\S+, [\d.]+\)$/) });
  });

  it('slack: the body is {text} JSON with counts only', async () => {
    const S = await import(`${EX}/slack-queue-idle.mjs`);
    const r = S.requestFor(payload('queue.idle', 0), { SLACK_WEBHOOK_URL: SECRET_SLACK });
    expect(r.url).toBe(SECRET_SLACK);
    expect(r.init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(r.init.body)).toEqual({ text: 'Ravenseat: the queue is idle, nothing active or startable.' });
    expect(S.messageFor(payload('owner.needed', 1))).toBe('Ravenseat: 1 question waits on you.');
    expect(S.messageFor({ event: 'owner.needed' })).toBe('Ravenseat: questions wait on you.');
  });
});
