// =============================================================
// chatPluginProject.ts: what the tests of the chat plugins (telegram, slack, discord) share: a project with the plugin on, run by the
// real background reader (lib/pluginPump.js) with the test's clock and the real inbox (lib/pluginInbox.js), and a queue in memory.
//
// Its files are in memory too (memoryFiles): a case plays minutes of looks, each look reads and writes about ten small files and takes
// a lock, and that was nine tenths of the time of these tests. The code under test calls the same node:fs and sees no difference.
// =============================================================
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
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

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export const START = Date.parse('2026-12-24T10:00:00.000Z');
export const MIN = 60_000;

// ---- Files in memory --------------------------------------------------------------------------------------------------------

const MEMORY = path.join(os.tmpdir(), 'rs-chat-in-memory');
/** Path -> its content, null for a folder. at: the time of the last write, never the same twice. */
const nodes = new Map<string, { data: Buffer | null; at: number }>();
const open = new Map<number, string>();
let lastWrite = 0;
/** path.resolve, kept: the same few paths are asked for thousands of times. */
const resolved = new Map<string, string>();
const full = (p: string) => resolved.get(p) ?? resolved.set(p, path.resolve(p)).get(p)!;

/** Without a stack: a missing file is normal here, and the stacks were a tenth of the time. */
const fail = (code: string, p: string) => {
  const { stackTraceLimit } = Error;
  Error.stackTraceLimit = 0;
  const e = Object.assign(new Error(`${code}: ${p}`), { code, path: p });
  Error.stackTraceLimit = stackTraceLimit;
  return e;
};
const node = (p: string) => nodes.get(full(p)) ?? expect.fail(`${p} is not there`);
const need = (p: string, folder: boolean) => {
  if (!nodes.has(full(p))) throw fail('ENOENT', p);
  if ((node(p).data === null) !== folder) throw fail(folder ? 'ENOTDIR' : 'EISDIR', p);
  return node(p);
};
const put = (p: string, data: Buffer | null) => {
  need(path.dirname(full(p)), true);
  lastWrite = Math.max(Date.now(), lastWrite + 1);
  nodes.set(full(p), { data, at: lastWrite });
};
const under = (p: string) => {
  const start = full(p) + path.sep;
  return [...nodes.keys()].filter((k) => k.startsWith(start));
};
const statOf = (p: string) => {
  const { data, at } = node(p);
  return { size: data?.length ?? 0, mtimeMs: at, ctimeMs: at, mode: 0o600, isFile: () => data !== null, isDirectory: () => data === null, isSymbolicLink: () => false };
};
/** Of node:fs, what the code under test calls, with the same error codes. A call that is not here goes to the disk, and fails there. */
const inMemory: Record<string, (...a: Any[]) => Any> = {
  existsSync: (p) => nodes.has(full(p)),
  readFileSync: (p, o) => {
    const data = Buffer.from(need(p, false).data!);
    return (o?.encoding ?? o) && typeof (o.encoding ?? o) === 'string' ? data.toString(o.encoding ?? o) : data;
  },
  writeFileSync: (p, data, o) => {
    if (nodes.has(full(p))) {
      if (o?.flag === 'wx') throw fail('EEXIST', p);
      need(p, false);
    }
    put(p, Buffer.from(data));
  },
  appendFileSync: (p, data) => put(p, Buffer.concat([nodes.has(full(p)) ? need(p, false).data! : Buffer.alloc(0), Buffer.from(data)])),
  mkdirSync: (p, o) => {
    if (nodes.has(full(p))) {
      if (!o?.recursive || node(p).data !== null) throw fail('EEXIST', p);
      return;
    }
    if (o?.recursive && full(p) !== MEMORY) inMemory.mkdirSync(path.dirname(full(p)), o);
    put(p, null);
  },
  renameSync: (from, to) => {
    put(to, need(from, false).data);
    nodes.delete(full(from));
  },
  rmSync: (p, o) => {
    if (!nodes.has(full(p))) {
      if (o?.force) return;
      throw fail('ENOENT', p);
    }
    if (node(p).data === null && !o?.recursive) throw fail('ERR_FS_EISDIR', p);
    for (const k of [...under(p), full(p)]) nodes.delete(k);
  },
  rmdirSync: (p) => {
    need(p, true);
    if (under(p).length) throw fail('ENOTEMPTY', p);
    nodes.delete(full(p));
  },
  readdirSync: (p, o) => {
    need(p, true);
    const found = under(p).filter((k) => o?.recursive || path.dirname(k) === full(p));
    return found.map((k) => (o?.withFileTypes ? { name: path.basename(k), parentPath: path.dirname(k), ...statOf(k) } : path.relative(p, k)));
  },
  statSync: (p, o) => {
    if (nodes.has(full(p))) return statOf(p);
    if (o?.throwIfNoEntry === false) return undefined;
    throw fail('ENOENT', p);
  },
  lstatSync: (p, o) => inMemory.statSync(p, o),
  realpathSync: (p) => (inMemory.statSync(p), full(p)),
  openSync: (p) => {
    need(p, false);
    const fd = 1_000_000 + open.size;
    open.set(fd, p);
    return fd;
  },
  fstatSync: (fd) => statOf(open.get(fd)!),
  readSync: (fd, buf, at, length, from) => node(open.get(fd)!).data!.copy(buf, at, from, from + length),
  closeSync: () => undefined,
};

/** Call it once at the top of a test file: until its last test, the files of chatProject are in memory. All other files are on the disk. */
export function memoryFiles() {
  const mine = (p: Any) => open.has(p) || (typeof p === 'string' && full(p).startsWith(MEMORY));
  const real: Record<string, Any> = {};
  const { rename } = fs.promises;
  const { scryptSync } = crypto;
  beforeAll(() => {
    nodes.set(path.dirname(MEMORY), { data: null, at: 0 });
    for (const [name, fn] of Object.entries(inMemory)) {
      real[name] = (fs as Any)[name];
      (fs as Any)[name] = Object.assign((...a: Any[]) => (mine(a[0]) ? fn(...a) : real[name](...a)), real[name]);
    }
    fs.promises.rename = async (from, to) => (mine(from) ? fs.renameSync(from, to) : rename(from, to));
    // The hash of a pair code is slow on purpose, and every case pairs. A fast one here: how strong it is is not tested in these files.
    crypto.scryptSync = ((code: string, salt: string, size: number) => crypto.createHash('sha512').update(`${salt}:${code}`).digest().subarray(0, size)) as typeof scryptSync;
  });
  afterEach(() => {
    inMemory.rmSync(MEMORY, { recursive: true, force: true });
    open.clear();
    resolved.clear();
  });
  afterAll(() => {
    Object.assign(fs, real);
    fs.promises.rename = rename;
    crypto.scryptSync = scryptSync;
    nodes.clear();
  });
}

// ---- The project ------------------------------------------------------------------------------------------------------------

/**
 * A project with the plugin on, a queue in memory and a paired owner. service: the fake service, made with the project as its clock;
 * hello: how long is looked before the pairing;
 * say: sends the pair code as a user.
 */
export async function chatProject(o: { name: string; plugin: Any; service: (p: Any) => Any; env: Any; owner: Any; say: (p: Any, code: string, user: Any) => void; hello?: number }, { paired = true, may = ['owner-answer'] as string[], tasks = [{ id: 'A-1', status: 'running', title: 'One' }] as Any[], log = [] as Any[] } = {}) {
  const { name } = o;
  const root = path.join(MEMORY, crypto.randomUUID());
  const folder = path.join(root, 'q');
  const dir = path.join(root, '.ravenseat', 'hooks', name);
  const sample = path.join(HC.SAMPLE_DIR, name);
  for (const d of [folder, dir]) fs.mkdirSync(d, { recursive: true });
  for (const f of fs.readdirSync(sample)) fs.writeFileSync(path.join(dir, f), fs.readFileSync(path.join(sample, f)));
  const times = path.join(folder, 'times.jsonl');
  fs.writeFileSync(times, log.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const { events } = JSON.parse(fs.readFileSync(path.join(dir, PM.MANIFEST_FILE), 'utf8'));
  const entry = { plugin: name, cmd: ['node', `.ravenseat/hooks/${name}/index.mjs`], timeoutSec: 45, required: false, may };
  const hooks = Object.fromEntries(events.map((e: string) => [e, [entry]]));
  const p: Any = { root, folder, dir, now: START, env: o.env, ran: [], outs: [], errs: [], batches: [], queue: { tasks, question: {}, resolved: [], resolutions: {} } };
  p.service = o.service(p);
  /** The queue command of a message, done on the queue in memory. */
  const command = (args: string[]) => {
    p.ran.push(args);
    if (p.commandFails) return { status: 1 };
    const [word, id, how, value] = args;
    const q = p.queue.question[id];
    if (word === 'resolve') p.answer(id, how === '--choice' ? (q.choices[Number(value) - 1] ?? q.recommendation) : value.trim());
    else if (word === 'approve') Object.assign(p.queue.tasks.find((x: Any) => x.id === id), { status: 'waiting', approved_by: 'owner in chat' });
    else if (word === 'pause') p.queue.drain = { by: 'owner' };
    else if (word === 'resume') delete p.queue.drain;
    else if (word === 'add') p.queue.tasks.push({ ...JSON.parse(value), status: 'proposed' });
    return { status: 0 };
  };
  p.ask = (id: string, more: Any = {}) => (p.queue.question[id] = { text: `The text of ${id}?`, choices: ['Blue', 'Red'], recommendation: 'Red', track: 'A-1', ...more });
  p.answer = (id: string, answer: string) => {
    p.queue.resolved.push(id);
    p.queue.resolutions[id] = { answer, by: 'owner' };
  };
  const readQueue = () => ({ queue: structuredClone(p.queue), plans: null, mark: crypto.createHash('sha1').update(JSON.stringify(p.queue)).digest('hex') });
  p.apply = (out: Any) => IB.apply({ name, plugin: name, may }, { list: out.inbox, cursor: out.cursor }, { root, folder, now: () => p.now, queueOf: () => p.queue, runOne: command, log: (r: Any) => UH.appendLog(folder, r) });
  p.plugin = (batch: Any, more: Any = {}) => o.plugin.run(batch, { env: p.env, dir, send: p.service.send, now: () => p.now, sleep: async (ms: number) => void (p.now += ms), ...more });
  /** The plugin's run, as the reader starts it: with its answer taken by the inbox. */
  p.run = async (batch: Any) => {
    const r = await p.plugin(batch);
    p.batches.push({ at: p.now, n: batch.events.length, code: r.code });
    if (r.out) p.outs.push(r.out);
    if (r.err) p.errs.push(r.err);
    if (r.out && !p.lose) p.apply(r.out);
    return { exit: r.code, timedOut: false, durationSec: 0, tail: r.err ? [r.err] : [], refused: null, stdout: '' };
  };
  p.makePump = () => PP.makePump({ root, folder, log: times, hooks: () => hooks, now: () => p.now, readQueue, runOne: (_w: Any, batch: Any) => p.run(batch) });
  p.pump = p.makePump();
  /** Looks as the reader does, for `ms`. A longer time goes in longer steps, at most one poll, so the test is quick. */
  p.look = async (ms = MIN) => {
    for (const end = p.now + ms; p.now < end; ) {
      p.now += ms > 2 * MIN ? 15_000 : ms >= MIN ? 5_000 : PP.LOOK_MS;
      const error = p.pump.tick();
      if (error !== null) expect.fail(`the look said ${JSON.stringify(error)}`);
      await p.pump.settle();
    }
  };
  p.rows = () => (fs.existsSync(path.join(folder, UH.LOG_FILE)) ? fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  p.said = () => p.rows().filter((r: Any) => r.event === 'events' && r.stderr).map((r: Any) => r.stderr);
  p.stateFile = path.join(root, '.ravenseat', name, 'state.json');
  p.state = () => JSON.parse(fs.readFileSync(p.stateFile, 'utf8'));
  p.put = (more: Any) => fs.writeFileSync(p.stateFile, JSON.stringify({ ...p.state(), ...more }));
  /** A row in the time log, and a task that changes its status. */
  p.write = (row: Any) => fs.appendFileSync(times, `${JSON.stringify({ time: new Date(p.now).toISOString(), ...row })}\n`);
  p.set = (id: string, status: string) => void (p.queue.tasks.find((x: Any) => x.id === id).status = status);
  p.pair = async (user = o.owner) => {
    o.say(p, IB.pair(folder, name, { now: p.now }).code, user);
    await p.look();
  };
  await p.look(o.hello ?? 30_000);
  if (paired) await p.pair();
  return p;
}

// ---- News: the plugins have the same texts and share no code -------------------------------------------------------------------

export const idleEvent = (n: number) => ({ schema: 'ravenseat.hook.v1', event: 'queue.idle', counts: { waitingOnOwner: n } });

/**
 * The cases of the news, for one plugin. texts: all the bot wrote; title: a title with a line break and formatting, and how it is shown;
 * proposes: a proposed task is news, and not a message of its own with a button. Returns `news`: what the bot wrote since the last call.
 */
export function newsCases({ name, project, texts, title, proposes }: { name: string; project: (o?: Any) => Promise<Any>; texts: (p: Any) => string[]; title: [string, string]; proposes: boolean }) {
  const news = (p: Any) => {
    const all = texts(p);
    const fresh = all.slice(p.told ?? 0);
    p.told = all.length;
    return fresh;
  };
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `A-${i + 1}`, status: 'running', title: `Task ${i + 1}` }));
  const ci = { event: 'ciWatch', sha: 'abc', verdict: 'check', task: 'CI-1' };

  it('each is one short line, and a start, a step or a finished review says nothing', async () => {
    const p = await project({ tasks: [{ id: 'A-1', status: 'waiting', title: title[0] }] });
    const told = async (...lines: string[]) => {
      await p.look();
      expect(news(p)).toEqual(lines);
    };
    news(p);
    p.set('A-1', 'running');
    await told();
    p.set('A-1', 'review');
    await told(`Ready for review: A-1 ${title[1]}`);
    for (const event of ['merge-gate-red', 'batch-culprit']) {
      p.write({ event, task: 'A-1' });
      await told(`Merge is red: A-1 ${title[1]}`);
    }
    p.write({ ...ci, runs: 3, red: 1 });
    await told('CI is red. The task that fixes it: CI-1');
    for (const verdict of ['green', 'infra', 'none', 'timeout']) p.write({ event: 'ciWatch', sha: 'abd', verdict });
    p.set('A-1', 'done');
    await told();
    for (const [n, more] of [[2, ' 2 questions wait on you.'], [1, ' 1 question waits on you.'], [0, '']] as const) {
      expect(await p.plugin(idleEvent(n))).toEqual({ code: 0, out: { note: `${name}: message sent` } });
      expect(news(p)).toEqual([`Ravenseat: the queue is idle, nothing active or startable.${more}`]);
    }
  });

  if (proposes) it('a proposed task is told with its title and that it is approved on the board; one decided before it was sent is not', async () => {
    const p = await project();
    news(p);
    p.queue.tasks.push({ id: 'B-1', status: 'proposed', title: 'A new page' });
    await p.look();
    expect(news(p)).toEqual(['Proposed: B-1 A new page (approve it on the board)']);
    p.service.fail = 'down';
    p.queue.tasks.push({ id: 'B-2', status: 'proposed', title: 'Another' });
    await p.look();
    p.set('B-2', 'waiting');
    await p.look();
    p.service.fail = null;
    await p.look(6 * MIN);
    expect(news(p)).toEqual([]);
  });

  it('several in one look are one message, and a restart or the same events again tell nothing twice', async () => {
    const p = await project({ tasks: many(3) });
    const batches: Any[] = [];
    const { run } = p;
    p.run = (b: Any) => (b.events.length && batches.push(b), run(b));
    news(p);
    for (const id of ['A-1', 'A-2']) p.set(id, 'review');
    p.write({ event: 'merge-gate-red', task: 'A-3' });
    p.write(ci);
    await p.look();
    const [text, ...more] = news(p);
    expect(more).toEqual([]);
    expect(text.split('\n').sort()).toEqual(['CI is red. The task that fixes it: CI-1', 'Merge is red: A-3', 'Ready for review: A-1 Task 1', 'Ready for review: A-2 Task 2']);
    p.pump = p.makePump();
    await p.look();
    expect(batches.length).toBeGreaterThan(0);
    for (const b of [...batches]) await run(b); // it was stopped before its position was saved
    p.write(ci); // the same commit was watched again
    await p.look();
    expect(news(p)).toEqual([]);
  });

  it('after a long time without an answer it is one message with counts, without what is no longer true', async () => {
    const p = await project({ tasks: many(9) });
    news(p);
    p.service.fail = 'down';
    for (let i = 1; i <= 9; i += 1) {
      p.set(`A-${i}`, 'review');
      await p.look();
    }
    for (const task of ['A-1', 'A-2']) p.write({ event: 'merge-gate-red', task });
    if (proposes) p.queue.tasks.push({ id: 'B-1', status: 'proposed', title: 'A new page' });
    p.set('A-9', 'running');
    await p.look();
    p.set('A-2', 'done');
    await p.look();
    p.service.fail = null;
    await p.look(10 * MIN);
    expect(news(p)).toEqual([`News from the queue: 7 tasks are ready for review, 1 merge is red${proposes ? ', 1 task is proposed (approve it on the board)' : ''}. See the board.`]);
  });

  it('nothing is told of what happened before the plugin was on, or before you paired', async () => {
    const time = new Date(START - MIN).toISOString();
    const tasks = [{ id: 'A-1', status: 'review', title: 'One' }, { id: 'A-2', status: 'running', title: 'Two' }, ...(proposes ? [{ id: 'B-1', status: 'proposed', title: 'New' }] : [])];
    const p = await project({ paired: false, tasks, log: [{ time, event: 'merge-gate-red', task: 'A-1' }, { time, ...ci }] });
    p.set('A-2', 'review');
    await p.look();
    await p.pair();
    await p.look();
    expect(texts(p).filter((t) => /is red|Ready|News|Proposed/.test(t))).toEqual([]);
    p.set('A-2', 'running');
    await p.look();
    p.set('A-2', 'review');
    await p.look();
    expect(texts(p).filter((t) => t.includes('Ready for review'))).toEqual(['Ready for review: A-2 Two']);
  });
  return news;
}
