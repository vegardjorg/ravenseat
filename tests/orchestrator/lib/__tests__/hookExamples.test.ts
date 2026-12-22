// =============================================================
// hookExamples.test.ts: the two notify sample user hooks in plugin/docs/queue/hooks-examples/ (ECO-5):
// ntfy-owner-needed.mjs (owner.needed) and slack-queue-idle.mjs (queue.idle).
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
    const bad = await run(mod, JSON.stringify(payload(event)), env, stub(500).send);
    expect(JSON.parse(bad.out[0]).note).toMatch(/HTTP 500/);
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

  it('slack: the body is {text} JSON with counts only', async () => {
    const S = await import(`${EX}/slack-queue-idle.mjs`);
    const r = S.requestFor(payload('queue.idle', 0), { SLACK_WEBHOOK_URL: SECRET_SLACK });
    expect(r.url).toBe(SECRET_SLACK);
    expect(r.init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(r.init.body)).toEqual({ text: 'Ravenseat: the queue is idle, nothing active or startable.' });
  });
});
