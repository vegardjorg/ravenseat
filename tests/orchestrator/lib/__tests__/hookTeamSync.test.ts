// =============================================================
// hookTeamSync.test.ts: the team hook samples linear-sync.mjs and jira-sync.mjs (plugin/docs/queue/hooks-examples/,
// HOOKS-TEAMS-1) when two events come at once or the service fails (PLUGIN-FIX-2). The rest is in hookCatalog.test.ts.
//
// Locks: (1) a push comment that fails keeps what was done before it, and at most 10 are sent per push; (2) two tasks
// added at the same time keep both links; (3) a create, a move or a comment that failed is done at the next event, and a
// create that may have worked is looked up first, so there is never a second issue; (4) one retry on 429 and 5xx after
// the service's own wait, when it fits; (5) a damaged link file is kept and named, a held lock leaves the work for the
// next event; (6) a 401 says what to do and never holds the token. Unit level: a fake service and a fake clock only, no
// child process, no network.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EX = '../../../../plugin/docs/queue/hooks-examples';
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PUSH1 = 'ffeeddccbbaa99887766554433221100ffeeddcc';
const PUSH2 = '0123456789abcdef0123456789abcdef01234567';

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

type Init = { method: string; body?: string };
const reply = (status: number, body: unknown, retryAfter?: string) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name: string) => (name.toLowerCase() === 'retry-after' ? (retryAfter ?? null) : null) },
  json: async () => body,
});

/** One sample: its env, how a link looks, and which issue a comment call targets. */
const SAMPLES = [
  {
    file: 'linear-sync.mjs',
    env: { LINEAR_API_KEY: 'fake-lin-api-key-123' },
    secrets: ['fake-lin-api-key-123'],
    link: (n: number) => ({ issue: `ENG-${n}`, issueId: `uuid-${n}`, merged: SHA }),
    /** The issue a comment call is for, or null when the call is not a comment. */
    target: (_url: string, init: Init) => {
      const b = JSON.parse(init.body ?? '{}');
      return String(b.query ?? '').includes('commentCreate') ? String(b.variables.input.issueId) : null;
    },
    issueOf: (n: number) => `uuid-${n}`,
  },
  {
    file: 'jira-sync.mjs',
    env: { JIRA_BASE_URL: 'https://acme.atlassian.net', JIRA_EMAIL: 'bot@example.com', JIRA_API_TOKEN: 'fake-jira-token-456', JIRA_PROJECT: 'ENG' },
    secrets: ['fake-jira-token-456', Buffer.from('bot@example.com:fake-jira-token-456').toString('base64')],
    link: (n: number) => ({ issue: `ENG-${n}`, merged: SHA }),
    target: (url: string, init: Init) => {
      const m = /\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(new URL(url).pathname);
      return init.method === 'POST' && m ? decodeURIComponent(m[1]) : null;
    },
    issueOf: (n: number) => `ENG-${n}`,
  },
];

function emptyRoot() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-teamsync-')));
  temps.push(root);
  return root;
}

/** A project folder whose link file holds merged, not yet pushed links for tasks T-01 .. T-<count>. */
function projectWith(mod: { linkFile: (root: string) => string }, link: (n: number) => object, count: number) {
  const root = emptyRoot();
  const tasks: Record<string, object> = {};
  for (let n = 1; n <= count; n += 1) tasks[`T-${String(n).padStart(2, '0')}`] = link(n);
  fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
  fs.writeFileSync(mod.linkFile(root), JSON.stringify({ tasks }));
  return root;
}

/** Fake HTTP: records the issue of each comment call; from the n-th comment on, failFrom(n) makes them answer HTTP 500. */
function fakeSend(target: (url: string, init: Init) => string | null, failFrom = Infinity) {
  const commented: string[] = [];
  let count = 0;
  const send = async (url: string, init: Init) => {
    const issue = target(url, init);
    if (issue === null) return reply(200, { data: {} });
    count += 1;
    if (count >= failFrom) return reply(500, {});
    commented.push(issue);
    return reply(201, { data: { commentCreate: { success: true } }, id: '1' });
  };
  return { commented, send };
}

/** A clock that only moves when the hook waits. */
function fakeClock() {
  let t = Date.now();
  const waits: number[] = [];
  return {
    waits,
    pass: (ms: number) => void (t += ms),
    now: () => t,
    sleep: async (ms: number) => {
      waits.push(ms);
      t += ms;
    },
  };
}

type Issue = { key: string; uuid: string; title: string; done: boolean; comments: string[] };
type Op = 'create' | 'get' | 'find' | 'team' | 'states' | 'move' | 'comment';
/** What a call does instead of working: a status, a status with Retry-After, or a time-out before or after the work. */
type Fault = number | [number, string] | 'timeout' | 'timeout-after';

/** A fake service with the issues it holds. faults[op] are used up in order; `down` is the answer to every call. */
function fakeService() {
  const s = { issues: [] as Issue[], ops: [] as Op[], faults: {} as Partial<Record<Op, Fault[]>>, down: null as Fault | null, busyMs: 0 };
  const timeout = () => {
    throw Object.assign(new Error('timed out with the header in it'), { name: 'TimeoutError' });
  };
  const answer = async (op: Op, work: () => unknown) => {
    s.ops.push(op);
    if (s.busyMs) await new Promise((r) => setTimeout(r, s.busyMs));
    const fault = s.down ?? s.faults[op]?.shift();
    if (typeof fault === 'number') return reply(fault, {});
    if (Array.isArray(fault)) return reply(fault[0], {}, fault[1]);
    if (fault === 'timeout') return timeout();
    const body = work();
    if (fault === 'timeout-after') return timeout();
    return reply(200, body);
  };
  const add = (title: string, uuid?: string): Issue => {
    const n = s.issues.length + 1;
    const issue = { key: `ENG-${n}`, uuid: uuid ?? `uuid-${n}`, title, done: false, comments: [] };
    s.issues.push(issue);
    return issue;
  };
  const linear = async (_url: string, init: Init) => {
    const { query: q, variables: v } = JSON.parse(init.body ?? '{}');
    const by = (id: string) => s.issues.find((i) => i.uuid === id || i.key === id);
    const wire = (i: Issue) => ({ id: i.uuid, identifier: i.key, title: i.title });
    const none = { errors: [{ message: 'Entity not found' }] };
    if (q.includes('issueCreate'))
      return answer('create', () => (by(v.input.id) ? none : { data: { issueCreate: { success: true, issue: wire(add(v.input.title, v.input.id)) } } }));
    if (q.includes('issueUpdate'))
      return answer('move', () => {
        by(v.id)!.done = true;
        return { data: { issueUpdate: { success: true } } };
      });
    if (q.includes('commentCreate'))
      return answer('comment', () => {
        by(v.input.issueId)!.comments.push(v.input.body);
        return { data: { commentCreate: { success: true } } };
      });
    if (q.includes('states')) return answer('states', () => ({ data: { issue: { team: { states: { nodes: [{ id: 'state-done' }] } } } } }));
    if (q.includes('teams')) return answer('team', () => ({ data: { teams: { nodes: [{ id: 'team-1' }] } } }));
    if (q.includes('issues(')) return answer('find', () => ({ data: { issues: { nodes: s.issues.filter((i) => i.title.startsWith(v.title)).map(wire) } } }));
    return answer('get', () => (by(v.id) ? { data: { issue: wire(by(v.id)!) } } : none));
  };
  const jira = async (url: string, init: Init) => {
    const p = new URL(url).pathname.replace(/^.*\/rest\/api\/3\//, '');
    const body = JSON.parse(init.body ?? '{}');
    const by = () => s.issues.find((i) => i.key === p.split('/')[1])!;
    if (p === 'issue') return answer('create', () => ({ key: add(body.fields.summary).key }));
    if (p === 'search/jql') return answer('find', () => ({ issues: s.issues.map((i) => ({ key: i.key, fields: { summary: i.title } })) }));
    if (p.endsWith('/transitions') && init.method === 'GET') return answer('states', () => ({ transitions: [{ id: '31', to: { statusCategory: { key: 'done' } } }] }));
    if (p.endsWith('/transitions'))
      return answer('move', () => {
        by().done = true;
        return null;
      });
    if (p.endsWith('/comment'))
      return answer('comment', () => {
        by().comments.push(body.body.content[0].content[0].text);
        return { id: '1' };
      });
    return answer('get', () => ({ key: by().key }));
  };
  const count = (op: Op) => s.ops.filter((o) => o === op).length;
  return Object.assign(s, { linear, jira, count });
}

const payload = (root: string, event: string, extra: object) => ({ schema: 'ravenseat.hook.v1', event, projectRoot: root, ...extra });
const push = (root: string, sha: string) => payload(root, 'after.push', { push: { sha, branch: 'main' } });
const added = (root: string, id: string) => payload(root, 'task.added', { task: { id, title: `Do ${id}`, class: 'K' } });
const merged = (root: string, id: string) => payload(root, 'after.merge', { task: { id, title: `Do ${id}`, mergeSha: SHA } });
const readTasks = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')).tasks;

describe('linear-sync.mjs beside the linear plugin (PLUGIN-LINEAR-1)', () => {
  const env = { LINEAR_API_KEY: 'fake-lin-api-key-123' };
  const plugin = (root: string, text: string) => {
    fs.mkdirSync(path.join(root, '.ravenseat', 'linear'), { recursive: true });
    fs.writeFileSync(path.join(root, '.ravenseat', 'linear', 'linear.json'), text);
  };
  const links = JSON.stringify({ links: { 'uuid-9': { issue: 'ENG-9', task: 'LIN-ENG-9' } } });

  it('makes no issue for a task the plugin imported, links no issue the plugin has, and does the rest as before', async () => {
    const LS = await import(`${EX}/linear-sync.mjs`);
    const root = emptyRoot();
    plugin(root, links);
    const s = fakeService();
    const o = { env, send: s.linear, root };
    expect(await LS.run(added(root, 'LIN-ENG-9'), o)).toBe('linear-sync: LIN-ENG-9 belongs to the linear plugin, nothing sent');
    expect(await LS.run(payload(root, 'task.added', { task: { id: 'T-1', title: 'Do it [ENG-9]', class: 'K' } }), o)).toBe('linear-sync: ENG-9 belongs to the linear plugin, nothing sent');
    expect(await LS.run(merged(root, 'LIN-ENG-9'), o)).toBe('linear-sync: no linked issue for LIN-ENG-9, nothing sent');
    expect(s.ops).toEqual([]);
    expect(await LS.run(added(root, 'T-2'), o)).toMatch(/created ENG-1 for T-2/);
  });

  it('with a damaged file of the plugin, a task with an id of the plugin is still left alone', async () => {
    const LS = await import(`${EX}/linear-sync.mjs`);
    const root = emptyRoot();
    plugin(root, '{ half');
    const s = fakeService();
    expect(await LS.run(added(root, 'LIN-ENG-9'), { env, send: s.linear, root })).toMatch(/belongs to the linear plugin/);
    expect(await LS.run(added(root, 'T-2'), { env, send: s.linear, root })).toMatch(/created ENG-1 for T-2/);
  });
});

describe.each(SAMPLES)('$file writeLinks', ({ file }) => {
  const quiet = { mkdirSync: () => undefined, writeFileSync: () => undefined, rename: async () => undefined, rmSync: () => undefined };

  it('gives each write its own temp file, also many in the same millisecond', async () => {
    const { writeLinks } = await import(`${EX}/${file}`);
    const names: string[] = [];
    const io = { ...quiet, writeFileSync: (f: string) => void names.push(f) };
    await Promise.all(Array.from({ length: 200 }, () => writeLinks('links.json', { tasks: {} }, io)));
    expect(new Set(names).size).toBe(200);
  });

  it('a cleanup that fails too does not hide why the write failed', async () => {
    const { writeLinks } = await import(`${EX}/${file}`);
    const fail = (m: string) => () => {
      throw new Error(m);
    };
    await expect(writeLinks('links.json', { tasks: {} }, { ...quiet, writeFileSync: fail('disk full'), rmSync: fail('cleanup busy') })).rejects.toThrow('disk full');
  });
});

describe.each(SAMPLES)('$file after.push', ({ file, env, link, target, issueOf }) => {
  it('keeps the first comment when the second fails, and the next push retries only the second', async () => {
    const mod = await import(`${EX}/${file}`);
    const root = projectWith(mod, link, 2);
    const first = fakeSend(target, 2);
    expect(await mod.run(push(root, PUSH1), { env, send: first.send, root, ...fakeClock() })).toMatch(/HTTP 500$/);
    expect(first.commented).toEqual([issueOf(1)]);
    const tasks = readTasks(mod.linkFile(root));
    expect(tasks['T-01'].pushed).toBe(PUSH1);
    expect(tasks['T-02'].pushed).toBeUndefined();

    const again = fakeSend(target);
    expect(await mod.run(push(root, PUSH2), { env, send: again.send, root })).toMatch(/commented the push 0123456 on 1 issue$/);
    expect(again.commented).toEqual([issueOf(2)]);
    expect(readTasks(mod.linkFile(root))['T-02'].pushed).toBe(PUSH2);
    expect(readTasks(mod.linkFile(root))['T-01'].pushed).toBe(PUSH1);
  });

  it('comments at most 10 issues per push, says how many wait, and comments the 11th on the next push', async () => {
    const mod = await import(`${EX}/${file}`);
    const root = projectWith(mod, link, 11);
    const first = fakeSend(target);
    expect(await mod.run(push(root, PUSH1), { env, send: first.send, root })).toMatch(/commented the push ffeeddc on 10 issues \(1 on the next push\)$/);
    expect(first.commented).toEqual(Array.from({ length: 10 }, (_, i) => issueOf(i + 1)));
    expect(readTasks(mod.linkFile(root))['T-11'].pushed).toBeUndefined();

    const next = fakeSend(target);
    expect(await mod.run(push(root, PUSH2), { env, send: next.send, root })).toMatch(/commented the push 0123456 on 1 issue$/);
    expect(next.commented).toEqual([issueOf(11)]);
    const third = fakeSend(target);
    expect(await mod.run(push(root, PUSH1), { env, send: third.send, root })).toMatch(/no merged issue waits/);
    expect(third.commented).toEqual([]);
  });
});

describe.each(SAMPLES)('$file keeps the links and the work (PLUGIN-FIX-2)', ({ file, env, secrets, link }) => {
  /** One project with a fake service and clock; run(e) gives the note. */
  async function setup() {
    const mod = await import(`${EX}/${file}`);
    const root = emptyRoot();
    const svc = fakeService();
    const clock = fakeClock();
    const send = file === 'linear-sync.mjs' ? svc.linear : svc.jira;
    const run = (e: object, over: object = {}): Promise<string> => mod.run(e, { env, send, root, now: clock.now, sleep: clock.sleep, ...over });
    const links = mod.linkFile(root) as string;
    return { mod, root, svc, clock, send, run, links, dir: path.dirname(links), state: () => JSON.parse(fs.readFileSync(links, 'utf8')) };
  }
  const realTime = { now: Date.now, sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)) };

  it('two tasks added at the same time keep both links', async () => {
    const s = await setup();
    s.svc.busyMs = 20;
    const notes = await Promise.all(['A-1', 'B-2', 'C-3'].map((id) => s.run(added(s.root, id), realTime)));
    expect(Object.keys(s.state().tasks).sort()).toEqual(['A-1', 'B-2', 'C-3']);
    for (const n of notes) expect(n).toMatch(/created ENG-\d for [ABC]-\d$/);
    expect(s.svc.issues).toHaveLength(3);
    expect(fs.readdirSync(s.dir)).toEqual([path.basename(s.links)]);
  });

  it('a 503 on create and then a merge gives one issue that is moved to done', async () => {
    const s = await setup();
    s.svc.faults.create = [503, 503];
    expect(await s.run(added(s.root, 'A-1'))).toMatch(/A-1 waits for the next event: (Linear|Jira) answered HTTP 503$/);
    expect(s.svc.count('create')).toBe(2);
    expect(s.state()).toMatchObject({ tasks: {}, waiting: { 'A-1': { title: 'Do A-1' } } });
    expect(await s.run(merged(s.root, 'A-1'))).toMatch(/created ENG-1 for A-1; ENG-1 moved to done \(a1b2c3d\)$/);
    expect(s.svc.issues).toMatchObject([{ title: 'A-1: Do A-1', done: true, comments: [`Merged in ${SHA}.`] }]);
    expect(s.state().waiting).toBeUndefined();
    expect(s.state().tasks['A-1'].merged).toBe(SHA);
  });

  it('a time-out after the service did create the issue never makes a second one', async () => {
    const s = await setup();
    s.svc.faults.create = ['timeout-after'];
    expect(await s.run(added(s.root, 'A-1'))).toMatch(/A-1 waits for the next event: the request failed \(TimeoutError\)$/);
    expect(s.svc.issues).toHaveLength(1);
    expect(await s.run(merged(s.root, 'A-1'))).toMatch(/found ENG-1 for A-1; ENG-1 moved to done/);
    expect(s.svc.count('create')).toBe(1);
    expect(s.svc.issues).toMatchObject([{ done: true }]);
  });

  it('a time-out where nothing was created is created at a later event, once', async () => {
    const s = await setup();
    s.svc.faults.create = ['timeout'];
    await s.run(added(s.root, 'A-1'));
    s.clock.pass(61_000);
    expect(await s.run(added(s.root, 'B-2'))).toMatch(/created ENG-1 for B-2; created ENG-2 for A-1$/);
    expect(s.svc.issues.map((i) => i.title)).toEqual(['B-2: Do B-2', 'A-1: Do A-1']);
  });

  it('a create that answers 500 after it worked is looked up before the retry', async () => {
    const s = await setup();
    const real = s.send;
    let first = true;
    const send = async (url: string, init: Init) => {
      const before = s.svc.issues.length;
      const res = await real(url, init);
      if (s.svc.issues.length === before || !first) return res;
      first = false;
      return reply(500, {});
    };
    expect(await s.run(added(s.root, 'A-1'), { send })).toMatch(/found ENG-1 for A-1$/);
    expect(s.svc.count('create')).toBe(1);
  });

  it('a move that worked stays done when the comment fails, and only the comment is tried again', async () => {
    const s = await setup();
    await s.run(added(s.root, 'A-1'));
    s.svc.faults.comment = [503, 503];
    expect(await s.run(merged(s.root, 'A-1'))).toMatch(/ENG-1 moved to done \(a1b2c3d\); A-1 waits for the next event: .*HTTP 503$/);
    expect(s.state().tasks['A-1'].merged).toBe(SHA);
    expect(s.svc.issues[0]).toMatchObject({ done: true, comments: [] });
    expect(await s.run(added(s.root, 'B-2'))).toMatch(/created ENG-2 for B-2; commented the merge on ENG-1$/);
    expect(s.svc.count('move')).toBe(1);
    expect(s.svc.issues[0].comments).toEqual([`Merged in ${SHA}.`]);
    expect(s.state().tasks['A-1']).not.toHaveProperty('comment');
  });

  it('a move that failed is done at the next event', async () => {
    const s = await setup();
    await s.run(added(s.root, 'A-1'));
    s.svc.faults.states = ['timeout'];
    expect(await s.run(merged(s.root, 'A-1'))).toMatch(/A-1 waits for the next event/);
    expect(s.state().tasks['A-1'].merged).toBeUndefined();
    expect(await s.run(added(s.root, 'B-2'))).toMatch(/ENG-1 moved to done/);
    expect(s.svc.issues[0]).toMatchObject({ done: true, comments: [`Merged in ${SHA}.`] });
  });

  it('a 429 with Retry-After 1 waits one second and gives exactly two requests', async () => {
    const s = await setup();
    fs.mkdirSync(s.dir, { recursive: true });
    fs.writeFileSync(s.links, JSON.stringify({ tasks: { 'A-1': link(1) } }));
    s.svc.issues.push({ key: 'ENG-1', uuid: 'uuid-1', title: 'A-1: x', done: true, comments: [] });
    s.svc.faults.comment = [[429, '1']];
    expect(await s.run(push(s.root, PUSH1))).toMatch(/commented the push ffeeddc on 1 issue$/);
    expect(s.svc.ops).toEqual(['comment', 'comment']);
    expect(s.clock.waits).toEqual([1000]);
  });

  it('does not wait when the time the service asks for does not fit', async () => {
    const s = await setup();
    s.svc.down = [429, '60'];
    expect(await s.run(added(s.root, 'A-1'))).toMatch(/HTTP 429$/);
    expect(s.svc.ops).toHaveLength(1);
    expect(s.clock.waits).toEqual([]);
  });

  it.each([['503', 503 as Fault], ['no answer', 'timeout' as Fault]])('a dead service (%s) gives one note and exit 0 on each event, and the work is done when it is back', async (_name, fault) => {
    const s = await setup();
    s.svc.down = fault;
    for (const e of [added(s.root, 'A-1'), added(s.root, 'B-2'), merged(s.root, 'A-1'), push(s.root, PUSH1)]) {
      const lines: string[] = [];
      expect(await s.mod.main({ input: JSON.stringify(e), env, send: s.send, root: s.root, now: s.clock.now, sleep: s.clock.sleep, out: (l: string) => lines.push(l) })).toBe(0);
      expect(lines).toHaveLength(1);
      expect(Object.keys(JSON.parse(lines[0]))).toEqual(['note']);
    }
    s.svc.down = null;
    s.clock.pass(61_000);
    await s.run(added(s.root, 'C-3'));
    expect(s.svc.issues.map((i) => i.title).sort()).toEqual(['A-1: Do A-1', 'B-2: Do B-2', 'C-3: Do C-3']);
    expect(s.svc.issues.find((i) => i.title.startsWith('A-1'))!.done).toBe(true);
  });

  it('a damaged link file is kept beside the new one and named in the note', async () => {
    for (const text of ['{ "tasks": { "A-1"', '{ "tasks": null }', '[]']) {
      const s = await setup();
      fs.mkdirSync(s.dir, { recursive: true });
      fs.writeFileSync(s.links, text);
      const note = await s.run(added(s.root, 'B-2'));
      const kept = fs.readdirSync(s.dir).find((f) => f.includes('.damaged-'))!;
      expect(note).toContain(`created ENG-1 for B-2; the damaged link file is kept as ${kept}`);
      expect(fs.readFileSync(path.join(s.dir, kept), 'utf8')).toBe(text);
      expect(Object.keys(s.state().tasks)).toEqual(['B-2']);
    }
  });

  it('a link file that cannot be read is no empty one: nothing is sent and it stays', async () => {
    const s = await setup();
    fs.mkdirSync(s.links, { recursive: true }); // a folder in its place: the read fails with a code
    expect(await s.run(added(s.root, 'A-1'))).toMatch(/the link file could not be used \(E[A-Z]+\)/);
    expect(s.svc.ops).toEqual([]);
    expect(fs.statSync(s.links).isDirectory()).toBe(true);
  });

  it('a lock that is held too long gives a note, and the work is done at the next event', async () => {
    const s = await setup();
    await s.run(added(s.root, 'A-1'));
    const lock = `${s.links}.lock`;
    fs.writeFileSync(lock, 'another run');
    const before = s.svc.ops.length;
    expect(await s.run(added(s.root, 'B-2'))).toMatch(/another run holds the link file, B-2 waits for the next event$/);
    expect(await s.run(merged(s.root, 'A-1'))).toMatch(/another run holds the link file, A-1 waits for the next event$/);
    expect(s.svc.ops).toHaveLength(before);
    expect(fs.readFileSync(lock, 'utf8')).toBe('another run');
    fs.rmSync(lock);
    const note = await s.run(added(s.root, 'C-3'));
    expect(note).toMatch(/created ENG-2 for C-3; /);
    expect(s.svc.issues.map((i) => [i.title.slice(0, 3), i.done])).toEqual([['A-1', true], ['C-3', false], ['B-2', false]]);
    expect(fs.readdirSync(s.dir)).toEqual([path.basename(s.links)]);
  });

  it('a push that met a held lock is commented later on the issues of that push only', async () => {
    const s = await setup();
    for (const id of ['A-1', 'B-2']) await s.run(added(s.root, id));
    await s.run(merged(s.root, 'A-1'));
    const lock = `${s.links}.lock`;
    fs.writeFileSync(lock, 'another run');
    expect(await s.run(push(s.root, PUSH1))).toMatch(/another run holds the link file, the push waits for the next event$/);
    fs.rmSync(lock);
    expect(await s.run(merged(s.root, 'B-2'))).toMatch(/commented the push ffeeddc on 1 issue$/);
    expect(s.svc.issues.map((i) => i.comments.length)).toEqual([2, 1]);
  });

  it('a lock left by a run that died is taken over after a minute', async () => {
    const s = await setup();
    fs.mkdirSync(s.dir, { recursive: true });
    const lock = `${s.links}.lock`;
    fs.writeFileSync(lock, 'a dead run');
    const old = new Date(Date.now() - 61_000);
    fs.utimesSync(lock, old, old);
    expect(await s.run(added(s.root, 'A-1'))).toMatch(/created ENG-1 for A-1$/);
    expect(fs.readdirSync(s.dir)).toEqual([path.basename(s.links)]);
  });

  it('work the service refuses ten times is given up, and does not hold back the rest', async () => {
    const s = await setup();
    await s.run(added(s.root, 'A-1'));
    s.svc.faults.states = Array(10).fill(404);
    expect(await s.run(merged(s.root, 'A-1'))).toMatch(/A-1 waits for the next event: .*HTTP 404$/);
    let note = '';
    for (let i = 0; i < 9; i += 1) note = await s.run(added(s.root, `N-${i}`));
    expect(note).toMatch(/created ENG-10 for N-8; A-1 is given up after 10 tries: .*HTTP 404$/);
    const states = s.svc.count('states');
    await s.run(added(s.root, 'N-9'));
    expect(s.svc.count('states')).toBe(states);
  });

  it('a 401 says the token is wrong or has expired, and the token is in no note and no file', async () => {
    const s = await setup();
    s.svc.down = 401;
    const notes = [await s.run(added(s.root, 'A-1')), await s.run(merged(s.root, 'A-1')), await s.run(added(s.root, 'B-2'))];
    for (const n of notes) expect(n).toMatch(/HTTP 401: (LINEAR_API_KEY|JIRA_API_TOKEN or JIRA_EMAIL) is wrong or .*has expired/);
    expect(s.svc.ops).toHaveLength(3);
    const written = fs.readdirSync(s.dir).map((f) => fs.readFileSync(path.join(s.dir, f), 'utf8'));
    for (const secret of secrets) expect([...notes, ...written].join('\n')).not.toContain(secret);
  });
});

describe('a refusal says why (PLUG-SMALL-1)', () => {
  const [LINEAR, JIRA] = SAMPLES;
  /** The note of one event when the calls for which `refuse` gives an answer get it, and the rest of the service works. */
  async function noteOf(sample: (typeof SAMPLES)[number], event: string, refuse: (url: string, init: Init) => unknown) {
    const mod = await import(`${EX}/${sample.file}`);
    const root = emptyRoot();
    const svc = fakeService();
    const o = { env: sample.env, root, ...fakeClock() };
    const real = sample === LINEAR ? svc.linear : svc.jira;
    if (event === 'after.merge') await mod.run(added(root, 'A-1'), { ...o, send: real });
    const send = async (url: string, init: Init) => refuse(url, init) ?? real(url, init);
    return (await mod.run(event === 'after.merge' ? merged(root, 'A-1') : added(root, 'A-1'), { ...o, send })) as string;
  }
  const onJira = (path: string, body: unknown, status = 400) => (url: string, init: Init) => (init.method === 'POST' && url.endsWith(path) ? reply(status, body) : null);
  const onLinear = (mutation: string, error: object, status = 200) => (_url: string, init: Init) => (String(init.body).includes(mutation) ? reply(status, { errors: [error] }) : null);

  it('jira: the field names and messages of a refused create, and the variable of a refused issue type', async () => {
    const body = { errorMessages: ['The project is archived.'], errors: { issuetype: 'Specify a valid issue type', priority: 'Priority is required.' } };
    expect(await noteOf(JIRA, 'task.added', onJira('/issue', body))).toBe(
      'jira-sync: A-1 waits for the next event: Jira answered HTTP 400: The project is archived.; issuetype: Specify a valid issue type; priority: Priority is required. (JIRA_ISSUE_TYPE sets the issue type)',
    );
    expect(await noteOf(JIRA, 'task.added', onJira('/issue', { errors: { summary: 'Too long.' } }))).toMatch(/HTTP 400: summary: Too long\.$/);
    expect(await noteOf(JIRA, 'task.added', onJira('/issue', { message: 'scope does not match' }, 403))).toMatch(/HTTP 403: scope does not match$/);
  });

  it('jira: a refused move has the reason too', async () => {
    expect(await noteOf(JIRA, 'after.merge', onJira('/transitions', { errors: { resolution: 'Resolution is required.' } }))).toMatch(/HTTP 400: resolution: Resolution is required\.$/);
  });

  it('linear: the text for a user when there is one, else the message, for a create and a move', async () => {
    const error = { message: 'Argument Validation Error', extensions: { userPresentableMessage: 'teamId must be a UUID.' } };
    expect(await noteOf(LINEAR, 'task.added', onLinear('issueCreate', error))).toMatch(/Linear answered with an error: teamId must be a UUID\.$/);
    expect(await noteOf(LINEAR, 'task.added', onLinear('issueCreate', error, 400))).toMatch(/Linear answered HTTP 400: teamId must be a UUID\.$/);
    expect(await noteOf(LINEAR, 'after.merge', onLinear('issueUpdate', { message: 'State is archived' }))).toMatch(/with an error: State is archived$/);
    const no = (_url: string, init: Init) => (String(init.body).includes('issueUpdate') ? reply(200, { data: { issueUpdate: { success: false } } }) : null);
    expect(await noteOf(LINEAR, 'after.merge', no)).toMatch(/ENG-1 was not moved by Linear, commented only/);
  });

  it.each(SAMPLES)('$file: never a key, a user or a query of an address, or the rest of the body; one line of at most 200 characters', async (sample) => {
    const text = (s: string) =>
      sample === LINEAR ? onLinear('issueCreate', { message: s, extensions: { other: 'the-rest' } }) : onJira('/issue', { errorMessages: [s], other: 'the-rest' });
    for (const secret of [...sample.secrets, ...(sample === JIRA ? ['bot@example.com'] : [])]) {
      // Also where the text is cut: half a key is a leak too.
      for (const s of [`bad key ${secret}.`, `${'x'.repeat(195)} ${secret}`, `${'x'.repeat(1995)} ${secret}`]) {
        const note = await noteOf(sample, 'task.added', text(s));
        expect(note).not.toContain(secret.slice(0, 6));
        expect(note).toMatch(/bad key \[hidden\]\.$|x{190}/);
      }
    }
    const note = await noteOf(sample, 'task.added', text('See\r\n\u001b[31mhttps://me:pw-1@x.example/rest?jql=secret-q&t=1 or\u2028/rest/api?token=secret-t now'));
    expect(note).toMatch(/: See \[31mhttps:\/\/x\.example\/rest or \/rest\/api now$/);
    expect(note).not.toMatch(/the-rest/);
    // An @ after the host: in the query, or in a password that is not escaped. What is what cannot be told, so nothing is kept.
    for (const s of ['a.example/b?email=x@y.example&token=z-1', 'me:z-1/q@a.example/b', 'me:z-1?q@a.example/b', 'me:z-1#q@a.example/b', 'me:p@z-1/q@a.example/b?t=1'])
      expect(await noteOf(sample, 'task.added', text(`See https://${s} now`)), s).toMatch(/: See https:\/\/\[hidden\] now$/);
    expect(await noteOf(sample, 'task.added', text('See https://me@corp:z-1@a.example/b?email=x@y.example&token=z-1 now'))).toMatch(/: See https:\/\/\[hidden\] now$/);
    const long = await noteOf(sample, 'task.added', text('y'.repeat(5000)));
    expect(/y+$/.exec(long)?.[0]).toHaveLength(200);
  });
});

describe('the parts of one service only (PLUGIN-FIX-2)', () => {
  it('jira: after a time-out it does not create again until a minute has passed, since the search can lag behind', async () => {
    const mod = await import(`${EX}/jira-sync.mjs`);
    const root = emptyRoot();
    const svc = fakeService();
    const clock = fakeClock();
    const o = { env: SAMPLES[1].env, send: svc.jira, root, now: clock.now, sleep: clock.sleep };
    svc.faults.create = ['timeout-after'];
    await mod.run(added(root, 'A-1'), o);
    const hidden = svc.issues.splice(0); // the search does not show it yet
    expect(await mod.run(merged(root, 'A-1'), o)).toMatch(/A-1 waits for the next event: it is not clear yet if Jira created the issue$/);
    svc.issues.push(...hidden);
    clock.pass(61_000);
    expect(await mod.run(added(root, 'B-2'), o)).toMatch(/found ENG-1 for A-1; ENG-1 moved to done/);
    expect(svc.count('create')).toBe(2);
    expect(svc.issues).toHaveLength(2);
  });

  it('jira: the address for a token with scopes is used as it is, and the help names it', async () => {
    const mod = await import(`${EX}/jira-sync.mjs`);
    const cfg = mod.configFrom({ ...SAMPLES[1].env, JIRA_BASE_URL: 'https://api.atlassian.com/ex/jira/11111111-2222-3333-4444-555555555555' });
    expect(cfg.base).toBe('https://api.atlassian.com/ex/jira/11111111-2222-3333-4444-555555555555');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { sampleFor } = require('../../../../plugin/scripts/orchestrator/lib/hookCatalog.js');
    expect(sampleFor('jira-sync').env[0].help).toContain('https://api.atlassian.com/ex/jira/<cloudId>');
  });

  it.each([
    'https://jira.example.com',
    'https://acme.atlassian.net.example.com',
    'https://a.b.atlassian.net',
    'https://acme.atlassian.net:8443',
    'https://acme.atlassian.net/wiki',
    'https://api.atlassian.com',
    'https://api.atlassian.com/ex/jira/11111111-2222/../../x',
  ])('jira: %s is not an address of Jira Cloud, so the token is sent nowhere', async (url) => {
    const mod = await import(`${EX}/jira-sync.mjs`);
    const cfg = mod.configFrom({ ...SAMPLES[1].env, JIRA_BASE_URL: url });
    expect(cfg).toEqual({ skip: expect.stringMatching(/JIRA_BASE_URL is not https:.*nothing sent$/) });
  });

  it('linear: a rate limit that comes as HTTP 400 with a code is tried again as a 429', async () => {
    const mod = await import(`${EX}/linear-sync.mjs`);
    const root = projectWith(mod, SAMPLES[0].link, 1);
    const clock = fakeClock();
    let n = 0;
    const send = async () => (++n === 1 ? reply(400, { errors: [{ extensions: { code: 'RATELIMITED' } }] }, '2') : reply(200, { data: { commentCreate: { success: true } } }));
    expect(await mod.run(push(root, PUSH1), { env: SAMPLES[0].env, send, root, now: clock.now, sleep: clock.sleep })).toMatch(/on 1 issue$/);
    expect(clock.waits).toEqual([2000]);
  });
});
