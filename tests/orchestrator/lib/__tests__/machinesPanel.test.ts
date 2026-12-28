// =============================================================
// machinesPanel.test.ts: the other machines on the board (MACH-BOARD-1), hooks-examples/machines/panel.mjs.
//
// The machines are folders in a temporary home, and what one answers is a function of the test: no SSH and no network. Each answer
// is read with the board's own reader (lib/pluginPanels.js readAnswer), so one the board would refuse fails here.
// The page machines.html runs in jsdom with answers of the test; what the board gives it is in boardPlugins.test.ts.
// One test asks through the real ssh.mjs, with a stand-in for the ssh program. The real entry is started in machinesWorker.test.ts.
// =============================================================
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VERBS as WORKER_VERBS } from '../../../../plugin/docs/queue/hooks-examples/machines/worker.mjs';
import PP from '../../../../plugin/scripts/orchestrator/lib/pluginPanels.js';
import PM from '../../../../plugin/scripts/orchestrator/lib/pluginManifest.js';
import QB from '../../../../plugin/scripts/orchestrator/lib/queueBoard.js';
import { pagesProblem } from '../../../../plugin/scripts/orchestrator/queue-board/api/pluginPages.mjs';

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const CLI = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const FOLDER = path.join(ROOT, 'plugin', 'docs', 'queue', 'hooks-examples', 'machines');
const GB = 1024 ** 3;
const MINUTE = 60_000;

type Obj = Record<string, any>;
let P: { panel: (name: string, o?: Obj) => Promise<Obj>; stepOf: (e: unknown) => string | null };
const cliBefore = process.env.RAVENSEAT_CLI;
const temps: string[] = [];

beforeAll(async () => {
  process.env.RAVENSEAT_CLI = CLI;
  P = (await import('../../../../plugin/docs/queue/hooks-examples/machines/panel.mjs')) as unknown as typeof P;
});
afterAll(() => {
  if (cliBefore === undefined) delete process.env.RAVENSEAT_CLI;
  else process.env.RAVENSEAT_CLI = cliBefore;
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const before = (ms: number) => new Date(Date.now() - ms).toISOString();
const stats = (over: Obj = {}) => ({ ok: true, platform: 'linux', load: 1.24, cores: 8, memory: { free: 12 * GB, total: 16 * GB }, disk: { free: 200 * GB, total: 500 * GB }, runs: [], ...over });
const AWAY = { ok: false, code: 'unreachable', why: 'it did not answer in time.' };
const OLD = { ok: false, code: 'input', why: 'unknown verb; the verbs are check, prepare' };

function world() {
  const box = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mpanel-')));
  temps.push(box);
  const home = path.join(box, 'home');
  const root = path.join(box, 'project');
  fs.mkdirSync(root);
  const dirOf = (name: string) => path.join(home, '.ravenseat', 'machines', name);
  const put = (file: string, value: unknown) => fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  const add = (name: string, { ready = true } = {}) => {
    const dir = dirOf(name);
    fs.mkdirSync(dir, { recursive: true });
    put(path.join(dir, 'machine.json'), { v: 1, name, user: 'ola', host: '192.168.1.20', main: 'pc-1', fingerprint: `SHA256:${'A'.repeat(43)}`, public_key: 'ssh-ed25519 AAAA' });
    if (ready) put(path.join(dir, 'ready.json'), { v: 1, at: before(3 * 60 * MINUTE), clients: ['claude'] });
    return dir;
  };
  /** A task on a machine, with the files its follower writes. */
  const task = (machine: string, id: string, { client = 'claude', events = [] as unknown[], contact = 1000, of = root } = {}) => {
    const run = path.join(box, `run-${id}`);
    fs.mkdirSync(run);
    const at = (name: string, ext = 'json') => path.join(run, `run-${name}-a1.${ext}`);
    put(at('start'), { task_id: id, attempt_id: 'a1', client, report_file: path.join(run, 'report.md'), remote: { run: `${id}-a1` } });
    put(at('remote'), { v: 1, started_at: before(10 * MINUTE), contact_at: before(contact), home: null });
    put(at('events', 'jsonl'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
    put(at('output', 'jsonl'), '{"text":"raw"}\n');
    put(path.join(dirOf(machine), 'run.json'), { v: 1, run: `${id}-a1`, task: id, start: at('start'), root: of, at: before(11 * MINUTE) });
    return { at };
  };
  const show = async (name: string, answers: Obj | ((name: string) => unknown) = {}, o: Obj = {}) => {
    const ask = async (link: Obj) => (typeof answers === 'function' ? answers(link.name) : (answers[link.name] ?? stats()));
    const r = PP.readAnswer(JSON.stringify(await P.panel(name, { home, root, ...(!o.start && { ask }), ...o }))) as Obj;
    expect(r.error).toBeUndefined();
    return r.data as Obj;
  };
  return { box, home, root, dirOf, put, add, task, show };
}

describe('acceptance 1: the panel Machines', () => {
  it('has a row per machine with online or not, task, time, load, memory and disk', async () => {
    const w = world();
    w.add('free-one');
    w.add('mac-mini');
    w.task('mac-mini', 'T-1');
    const d = await w.show('machines', { 'mac-mini': stats({ platform: 'darwin', runs: [{ run: 'T-1-a1', status: 'running', started_at: before(MINUTE), commits: 2 }] }) });
    expect(d.columns).toEqual(['Machine', 'Online', 'Works on', 'For', 'Load', 'Free']);
    expect(d.rows).toEqual([
      ['free-one', 'yes', 'free', '', '1.2 on 8 cores', 'memory 12 of 16 GB, disk 200 of 500 GB'],
      ['mac-mini', 'yes', 'T-1', '10 min', '1.2 on 8 cores', 'memory at least 12 of 16 GB, disk 200 of 500 GB'],
    ]);
    expect(d.note).toContain('On a Mac, free memory is only what is unused right now');
  });

  it('one machine that hangs or throws never delays or hides the others, and all are asked at the same time', async () => {
    const w = world();
    for (const n of ['a-hangs', 'b-throws', 'c-fine']) w.add(n);
    let asked = 0;
    let all = () => {};
    const together = new Promise<void>((resolve) => (all = resolve));
    const d = await w.show(
      'machines',
      async (name: string) => {
        if (++asked === 3) all();
        await together; // never comes when they are asked one by one
        if (name === 'a-hangs') return new Promise(() => {});
        if (name === 'b-throws') throw new Error('odd');
        return stats();
      },
      { askMs: 1 },
    );
    expect(d.rows.map((r: string[]) => r.slice(0, 2))).toEqual([['a-hangs', 'no, last answered 3 h 0 min ago'], ['b-throws', 'not known: odd'], ['c-fine', 'yes']]);
  });

  it('a machine that is off says when it last answered, also when that was to this panel', async () => {
    const w = world();
    const dir = w.add('mac-mini', { ready: false });
    expect((await w.show('machines', { 'mac-mini': AWAY })).rows[0][1]).toBe('no, and it has not answered before');
    await w.show('machines');
    const seen = JSON.parse(fs.readFileSync(path.join(dir, 'seen.json'), 'utf8'));
    w.put(path.join(dir, 'seen.json'), { ...seen, at: before(20 * MINUTE) });
    expect((await w.show('machines', { 'mac-mini': AWAY })).rows[0][1]).toBe('no, last answered 20 min ago');
  });

  it('says not ready, busy with another project, ended but not home, and a run this computer does not know', async () => {
    const w = world();
    for (const n of ['b', 'c', 'd']) w.add(n);
    w.add('a', { ready: false });
    w.task('b', 'X-1', { of: w.box });
    w.task('c', 'T-1');
    const d = await w.show('machines', { c: stats({ runs: [{ run: 'T-1-a1', status: 'gone' }] }), d: stats({ runs: [{ run: 'Z-1-a1', status: 'running', started_at: before(5 * MINUTE) }] }) });
    expect(d.rows.map((r: string[]) => r.slice(2, 4))).toEqual([
      ['not ready. To go on: ravenseat machines add a ola@192.168.1.20', ''],
      ['busy with another project', '11 min'],
      ['T-1: ended there, not home yet. Next: ravenseat machines sync T-1', '10 min'],
      ['Z-1-a1, which is not known here. To stop it: ravenseat machines stop Z-1-a1 --machine d', '5 min'],
    ]);
    expect(JSON.stringify(d)).not.toContain('X-1');
  });

  it('a broken run.json is never shown as free, and damaged settings do not hide the others', async () => {
    const w = world();
    w.put(path.join(w.add('a'), 'run.json'), '{"run":');
    w.put(path.join(w.add('b'), 'machine.json'), '{');
    w.add('c');
    const d = await w.show('machines');
    expect(d.rows[0][2]).toMatch(/^not known: its run\.json here cannot be read\. If nothing runs there, delete it: /);
    expect(d.rows[1][1]).toMatch(/^not known: its settings here are damaged\. Add it again: ravenseat machines add/);
    expect(d.rows[2].slice(0, 3)).toEqual(['c', 'yes', 'free']);
    expect((await w.show('going-on')).items[1]).toContain('cannot be read: a.');
  });

  it('more than 20 machines: 20 rows, the rest is a count in the note and is not asked', async () => {
    const w = world();
    for (let i = 10; i < 33; i++) w.add(`m-${i}`);
    let asked = 0;
    const d = await w.show('machines', () => (asked++, stats()));
    expect([d.rows.length, asked]).toEqual([20, 20]);
    expect(d.note).toBe('3 more machines are not shown or asked.');
  });

  it('figures that are missing or no numbers are not known, never zero', async () => {
    const w = world();
    w.add('a');
    expect((await w.show('machines', { a: stats({ load: 'x', memory: null, disk: null, runs: 'x' }) })).rows[0].slice(4)).toEqual(['not known', 'memory not known, disk not known']);
  });
});

describe('acceptance 2: the panel Going on there', () => {
  const SECRET = 'cat /home/ola/private.txt';
  const row = (over: Obj) => ({ at: before(1000), type: 'client_event', ...over });

  it('shows client, last sign of life, commits and last step per task, and asks no machine', async () => {
    const w = world();
    for (const n of ['a', 'b', 'c']) w.add(n);
    w.task('a', 'T-1', { events: [row({ kind: 'assistant', tools: ['Read', 'Bash'] }), row({ kind: 'user' })] });
    w.task('b', 'T-2', { client: 'codex', contact: 20 * MINUTE, events: [row({ kind: 'item.started', item: 'command_execution' })] });
    w.task('c', 'T-3', { client: 'antigravity', events: [row({ kind: 'step_update', item: 'view_file' })] });
    w.put(path.join(w.dirOf('a'), 'seen.json'), { v: 1, at: before(1000), runs: [{ run: 'T-1-a1', commits: 2 }] });
    const d = await w.show('going-on', () => {
      throw new Error('asked');
    });
    expect(d.columns).toEqual(['Task', 'Machine', 'Client', 'Last sign of life', 'Commits', 'Last step']);
    expect(d.rows.map((r: string[]) => r.filter((_, i) => i !== 3))).toEqual([
      ['T-1', 'a', 'Claude Code', '2', 'uses Read, Bash'],
      ['T-2', 'b', 'Codex', 'not known', 'runs a command'],
      ['T-3', 'c', 'Antigravity', 'not known', 'uses view_file'],
    ]);
    expect(d.rows[0][3]).toMatch(/^\d+ s ago$/);
    expect(d.rows[1][3]).toMatch(/^\d+ s ago, and no contact with the machine for 20 min$/);
  });

  it('never shows the text of a command, a prompt or an answer, wherever it stands in an event', async () => {
    const w = world();
    w.add('a');
    const { at } = w.task('a', 'T-1');
    w.put(at('output', 'jsonl'), `${JSON.stringify({ text: SECRET })}\n`);
    const events = [
      row({ kind: SECRET }),
      row({ kind: 'assistant', tools: [SECRET], text: SECRET }),
      row({ kind: 'item.started', item: SECRET, command: SECRET }),
      row({ kind: 'step_update', item: SECRET }),
      row({ kind: 'assistant', text: SECRET, message: { content: SECRET } }),
      { at: before(1000), type: 'note', text: SECRET },
      { at: before(1000), type: SECRET },
      { at: before(1000), type: 'prompt_sent', prompt_file: SECRET },
    ];
    for (const e of events) {
      w.put(at('events', 'jsonl'), `${JSON.stringify(e)}\n`);
      expect(JSON.stringify(await w.show('going-on')), JSON.stringify(e)).not.toContain('private');
    }
    expect(events.map((e) => P.stepOf(e))).toEqual([null, 'uses a tool', null, 'uses a tool', 'writes', null, null, 'starts']);
  });

  it('a half written last row, a full list of steps, an end that is not home and a lost start file are each said', async () => {
    const w = world();
    for (const n of ['a', 'b', 'c', 'd']) w.add(n);
    const a = w.task('a', 'T-1', { events: [row({ kind: 'assistant', tools: ['Edit'] })] });
    fs.appendFileSync(a.at('events', 'jsonl'), '{"at":"2');
    w.task('b', 'T-2', { events: [row({ at: before(30 * MINUTE), kind: 'assistant' })] });
    const c = w.task('c', 'T-3');
    w.put(c.at('finish'), { outcome: 'done' });
    fs.rmSync(w.task('d', 'T-4').at('start'));
    expect((await w.show('going-on')).rows.map((r: string[]) => r[5])).toEqual([
      'uses Edit',
      'not known: its list of steps is full',
      'has ended, but is not home yet. Next: ravenseat machines sync T-3',
      'not known: its start file cannot be read here. Next: ravenseat machines sync T-4',
    ]);
  });

  it('a task of another project is only counted', async () => {
    const w = world();
    w.add('a');
    w.task('a', 'X-1', { of: w.box });
    expect(await w.show('going-on')).toEqual({ kind: 'list', items: ['No task of this project runs on another machine.', '1 busy with another project.'] });
  });
});

describe('acceptance 3: a plain line with what to do', () => {
  it('a worker without the verb is online, and its figures say how to update it', async () => {
    const w = world();
    w.add('a');
    expect((await w.show('machines', { a: OLD })).rows[0]).toEqual(['a', 'yes', 'free', '', 'not known: the script there is older. This updates it: ravenseat machines add a ola@192.168.1.20', '']);
  });

  it('a changed host key is said, does not count as an answer, and nothing goes on', async () => {
    const w = world();
    const dir = w.add('a');
    let asked = 0;
    const d = await w.show('machines', () => (asked++, { ok: false, code: 'identity-changed', why: 'The identity of a has changed' }));
    expect(d.rows[0][1]).toBe('not known: its identity (host key) has CHANGED, so nothing was sent. Only if you know why: ravenseat machines remove a, then add it again');
    expect([asked, fs.existsSync(path.join(dir, 'seen.json'))]).toEqual([1, false]);
  });

  it('no machine: both panels say how to add one', async () => {
    const w = world();
    const none = { kind: 'list', items: ['No machine is added. Add one: ravenseat machines add <name> <user@host>'] };
    expect([await w.show('machines'), await w.show('going-on')]).toEqual([none, none]);
  });

  it('no sign-in, no script and no node there each name the next command', async () => {
    const w = world();
    for (const n of ['a', 'b', 'c']) w.add(n);
    const no = (code: string) => ({ ok: false, code, why: 'x' });
    const { rows } = await w.show('machines', { a: no('sign-in'), b: no('no-worker'), c: no('no-node') });
    expect([rows[0][1], rows[1][4], rows[2][4]]).toEqual([
      'yes, but it does not let us in. Next: ravenseat machines add a ola@192.168.1.20',
      'not known: our script was not found there. Next: ravenseat machines add b ola@192.168.1.20',
      'not known: node was not found there. Next: ravenseat machines add c ola@192.168.1.20',
    ]);
  });
});

describe('the real way to ask, and the rest of the answers', () => {
  it('asks through run in ssh.mjs: a stand-in for the ssh program runs the verb of worker.mjs, and the row has its figures', async () => {
    const w = world();
    w.put(path.join(w.add('a'), 'config'), 'Host x\n');
    const started: string[] = [];
    const start = (program: string, args: string[]) => {
      started.push(program);
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
      const verb = /worker\.mjs (\S+)'$/.exec(args.at(-1)!)![1] as keyof typeof WORKER_VERBS;
      const answer = { ok: true, ...(WORKER_VERBS[verb] as (ctx: Obj) => Obj)({ root: w.home }) };
      child.stdout.end(`RVS1 ${JSON.stringify(answer)}\n`);
      child.stdout.on('end', () => setImmediate(() => child.emit('close', 0)));
      return child;
    };
    const { rows } = await w.show('machines', {}, { start });
    expect(rows[0].slice(0, 4)).toEqual(['a', 'yes', 'free', '']);
    expect(rows[0][4]).toMatch(/^\d+\.\d on \d+ cores$/);
    expect(rows[0][5]).toMatch(/^memory (at least )?[\d.]+ of [\d.]+ GB, disk [\d.]+ of [\d.]+ GB$/);
    expect(started).toEqual(['ssh']);
  });

  it('a machine that is removed while it is asked is not made again', async () => {
    const w = world();
    const dir = w.add('a');
    const { rows } = await w.show('machines', () => {
      fs.rmSync(dir, { recursive: true });
      return stats();
    });
    expect(rows[0].slice(0, 2)).toEqual(['a', 'yes']);
    expect(fs.existsSync(dir)).toBe(false);
    expect((await w.show('machines')).kind).toBe('list');
  });

  const failed = (code: string) => ({ ok: false, code, why: `why ${code}` });
  const online = (d: Obj) => d.rows[0][1];
  const figures = (d: Obj) => [d.rows[0][1], d.rows[0][4]];
  const life = (d: Obj) => d.rows[0][3];
  type Files = { at: (name: string, ext?: string) => string };
  it.each([
    ['place', 'machines', failed('place'), () => {}, figures, ['yes', 'not known: why place']],
    ['no-answer', 'machines', failed('no-answer'), () => {}, figures, ['yes', 'not known: why no-answer']],
    ['bad-answer', 'machines', failed('bad-answer'), () => {}, figures, ['yes', 'not known: why bad-answer']],
    ['failed', 'machines', failed('failed'), () => {}, figures, ['yes', 'not known: why failed']],
    ['unreachable, and the last contact was by its task', 'machines', AWAY, () => {}, online, 'no, last answered 20 min ago'],
    ['the client has said nothing: an empty file', 'going-on', AWAY, (f: Files) => fs.writeFileSync(f.at('output', 'jsonl'), ''), life, 'none yet, and no contact with the machine for 20 min'],
    ['the client has said nothing: no file', 'going-on', AWAY, (f: Files) => fs.rmSync(f.at('output', 'jsonl')), life, 'none yet, and no contact with the machine for 20 min'],
  ])('%s', async (_what, name, answer, change, pick, text) => {
    const w = world();
    w.add('a'); // ready since 3 hours, so an older time than the contact
    change(w.task('a', 'T-1', { contact: 20 * MINUTE }));
    expect(pick(await w.show(name, { a: answer }))).toEqual(text);
  });
});

describe('the panel Machine details (MACH-BOARD-2)', () => {
  const ended = (id: string, machine: string, ms: number, outcome: string, over: Obj = {}) => ({ id, attempts: [{ id: 'a1', state: 'ended', ended: before(ms), outcome, launched: { machine }, ...over }] });
  const row = (over: Obj) => ({ at: before(1000), type: 'client_event', ...over });

  it('has the clients with the age of the check, the last steps and the last runs, and asks no machine', async () => {
    const w = world();
    const dir = w.add('a');
    w.put(path.join(dir, 'checked.json'), { v: 1, at: before(2 * 60 * MINUTE), clients: { claude: { found: 'yes', signed_in: 'yes' }, codex: { found: 'yes', signed_in: 'no' }, antigravity: { found: 'no', signed_in: 'unknown' } } });
    w.task('a', 'T-1', { events: [row({ kind: 'assistant' }), row({ kind: 'assistant', tools: ['Read'] }), row({ kind: 'assistant', tools: ['Read'] }), row({ kind: 'user' }), row({ kind: 'assistant', tools: ['Bash'] })] });
    w.add('b'); // ready since 3 hours, from before the check was kept
    w.add('c', { ready: false });
    const tasks = [
      ended('T-2', 'a', 60 * MINUTE, 'failed'),
      ended('T-3', 'a', 10 * MINUTE, 'delivered'),
      ended('T-4', 'b', 5 * MINUTE, '<b>x</b>'),
      ended('T-5', 'a', MINUTE, 'delivered', { state: 'running' }),
      ended('T-6', 'a', MINUTE, 'delivered', { launched: undefined }),
      { id: 'T-7' },
    ];
    const d = await w.show('details', () => { throw new Error('asked'); }, { readQueue: () => ({ tasks }) });
    expect(d.columns).toEqual(['Machine', 'Clients', 'Checked', 'Last steps', 'Last runs']);
    expect(d.rows).toEqual([
      ['a', 'Claude Code: signed in, test task passed; Codex: found, not signed in; Antigravity: not found', '2 h 0 min ago', 'uses Bash; uses Read; writes', 'T-3: delivered, 10 min ago; T-2: failed, 60 min ago'],
      ['b', 'Claude Code: signed in, test task passed; Codex: not known; Antigravity: not known', '3 h 0 min ago', '', 'T-4: ended, 5 min ago'],
      ['c', 'not checked yet. Next: ravenseat machines add c ola@192.168.1.20', '', '', ''],
    ]);
  });

  it('says it when the queue cannot be read, and damaged settings do not hide the others', async () => {
    const w = world();
    w.put(path.join(w.add('a'), 'machine.json'), '{');
    w.add('b');
    const { rows } = await w.show('details', {}, { readQueue: () => null });
    expect(rows[0][1]).toBe('not known: its settings here are damaged');
    expect(rows[1][4]).toBe('not known: the queue could not be read');
  });

  it('twenty machines with long names and full lists stay within what the board takes, and no run is cut in two', async () => {
    const w = world();
    const names = Array.from({ length: 21 }, (_, i) => `m-${i + 10}-${'x'.repeat(27)}`);
    const events = Array.from({ length: 8 }, (_, i) => row({ kind: 'assistant', tools: [`${i}`.replace(/\d/, (n) => 'abcdefgh'[Number(n)]) + 't'.repeat(70)] }));
    for (const [i, n] of names.entries()) {
      w.add(n);
      w.task(n, `T-${i}`, { events });
    }
    const tasks = names.flatMap((n) => Array.from({ length: 6 }, (_, i) => ended(`${'L'.repeat(60)}-${i}`, n, (i + 1) * MINUTE, 'delivered')));
    const d = await w.show('details', {}, { readQueue: () => ({ tasks }) }); // over 16 KB would be an error
    expect([d.rows.length, d.note]).toEqual([20, '1 more machines are not shown.']);
    expect(d.rows[0][4].split('; ')).toEqual([0, 1].map((i) => `${'L'.repeat(60)}-${i}: delivered, ${i ? '2 min' : '60 s'} ago`));
    expect(d.rows[0][3].split('; ')).toHaveLength(2);
  });
});

describe('the page machines.html (MACH-BOARD-2)', () => {
  const HTML = fs.readFileSync(path.join(FOLDER, 'machines.html'), 'utf8');
  const MACHINES = ['Machine', 'Online', 'Works on', 'For', 'Load', 'Free'];
  const GOING = ['Task', 'Machine', 'Client', 'Last sign of life', 'Commits', 'Last step'];
  const DETAILS = ['Machine', 'Clients', 'Checked', 'Last steps', 'Last runs'];
  const table = (name: string, columns: string[], rows: string[][], over: Obj = {}) => ({ name, title: name, data: { kind: 'table', columns, rows }, ageSec: 0, error: null, running: false, ...over });
  const MINI = ['mac-mini', 'yes', 'T-1', '10 min', '1.2 on 8 cores', 'memory 12 of 16 GB, disk 200 of 500 GB'];
  const BOX = ['box', 'no, last answered 3 h 0 min ago', 'nothing from here', '', '', ''];
  const answers = () => [
    table('machines', MACHINES, [BOX, MINI]),
    table('going-on', GOING, [['T-1', 'mac-mini', 'Codex', '4 s ago', '2', 'runs a command']]),
    table('details', DETAILS, [['box', '', '', '', ''], ['mac-mini', 'Claude Code: not found; Codex: signed in, test task passed', '2 h 0 min ago', 'runs a command; thinks', 'T-0: delivered, 3 h 0 min ago; T-9: failed, 5 h 0 min ago']]),
  ];
  const windows: { close: () => void }[] = [];
  afterAll(() => windows.forEach((x) => x.close()));

  /** The page, with what it asked the board for. give: an answer from the board. */
  function page({ hidden = false } = {}) {
    const asked: Obj[] = [];
    const { window } = new JSDOM(HTML, { runScripts: 'dangerously', pretendToBeVisual: !hidden, beforeParse: (win) => void Object.assign(win, { postMessage: (m: Obj) => asked.push(m), scrollTo: () => {} }) });
    windows.push(window);
    const doc = window.document;
    const give = (data: unknown, over: Obj = {}) => window.dispatchEvent(new window.MessageEvent('message', { data: { ravenseat: 1, get: 'panels', id: null, data }, source: window as never, ...over }));
    const text = () => doc.body.querySelector('main')!.textContent!.replace(/\s+/g, ' ').trim();
    const card = (name: string) => doc.querySelector<HTMLElement>(`.card[data-machine="${name}"]`)!;
    const part = (title: string) => [...doc.querySelectorAll('section')].find((s) => s.querySelector('h2')!.textContent === title)!;
    const items = (title: string) => [...part(title).querySelectorAll('li')].map((x) => x.textContent);
    const state = () => doc.getElementById('state')!.textContent;
    return { window, doc, asked, give, text, card, part, items, state };
  }

  it('acceptance 1: a click on a machine shows its figures, run now, last steps, clients and last runs', () => {
    const p = page();
    expect(p.asked).toEqual([{ get: 'panels' }]);
    expect(page({ hidden: true }).asked).toEqual([]); // in the background it asks for nothing
    p.give(answers());
    expect(p.card('mac-mini').textContent).toContain('Online');
    expect(p.card('box').textContent).toContain('Not online');
    expect(p.card('mac-mini').tagName).toBe('BUTTON'); // so Enter and Space are a click, by the browser itself
    p.card('mac-mini').click();
    expect(p.doc.activeElement!.textContent).toBe('mac-mini');
    expect(p.part('Figures').textContent).toContain('1.2 on 8 cores');
    expect(p.part('Figures').textContent).toContain('disk 200 of 500 GB');
    expect([...p.part('Run now').querySelectorAll('dd')].map((x) => x.textContent)).toEqual(['T-1', '10 min', 'Codex', '4 s ago', '2', 'runs a command']);
    expect(p.items('Last steps')).toEqual(['runs a command', 'thinks']);
    expect(p.items('Clients')).toEqual(['Claude Code: not found', 'Codex: signed in, test task passed']);
    expect(p.part('Clients').textContent).toContain('From the setup check, 2 h 0 min ago.');
    expect(p.items('Last runs')).toEqual(['T-0: delivered, 3 h 0 min ago', 'T-9: failed, 5 h 0 min ago']);
  });

  it('goes back with the button or Escape to the card it came from, and a new answer leaves the focus', () => {
    const p = page();
    p.give(answers());
    for (const back of [() => p.doc.getElementById('back')!.click(), () => p.window.dispatchEvent(new p.window.KeyboardEvent('keydown', { key: 'Escape' }))]) {
      p.card('mac-mini').click();
      back();
      expect((p.doc.activeElement as HTMLElement).dataset.machine).toBe('mac-mini');
    }
    const next = answers();
    next[0].data.rows[1] = [...MINI.slice(0, 4), '7.0 on 8 cores', ''];
    p.give(next);
    expect(p.doc.activeElement).toBe(p.card('mac-mini'));
    expect(p.text()).toContain('7.0 on 8 cores');
  });

  it('acceptance 3: text from a machine that holds HTML is shown as text', () => {
    const tag = ['im', 'g'].join('');
    const markup = `<${tag} src=x><b>bold</b>`;
    const p = page();
    p.give([
      table('machines', MACHINES, [['m', markup, markup, markup, markup, markup]], { title: markup, error: markup, data: { kind: 'table', columns: MACHINES, rows: [['m', markup, markup, markup, markup, markup]], note: markup } }),
      table('going-on', GOING, [[markup, 'm', markup, markup, markup, markup]]),
      table('details', DETAILS, [['m', markup, markup, markup, markup]]),
    ]);
    const clean = () => expect(p.doc.body.querySelector(`${tag}, b`)).toBeNull();
    expect(p.text()).toContain(markup);
    clean();
    p.card('m').click();
    for (const title of ['Figures', 'Run now', 'Last steps', 'Clients', 'Last runs']) expect(p.part(title).textContent, title).toContain(markup);
    expect(p.state()).toContain(markup);
    clean();
  });

  it('no answer yet, no machine, no panels and a failed panel each say what they are', () => {
    const p = page();
    expect(p.text()).toBe('Waiting for the first answer …');
    p.give(null);
    expect(p.state()).toBe('The board has no answer now. This page asks again by itself.');
    p.give([table('machines', [], [], { data: null, ageSec: null, running: true })]);
    expect([p.text(), p.state()]).toEqual(['Waiting for the first answer …', '']);
    p.give([table('machines', [], [], { data: null, ageSec: null, error: 'it did not answer' })]);
    expect([p.text(), p.state()]).toEqual(['', 'machines could not be updated: it did not answer.']);
    p.give([table('machines', [], [], { data: { kind: 'list', items: ['No machine is added.'] } })]);
    expect(p.text()).toBe('No machine is added.');
    p.give([]);
    expect(p.text()).toContain('the plugin is off');
  });

  it('a machine that goes away while it is open is said, and old figures say how old they are', () => {
    const p = page();
    p.give(answers());
    p.card('mac-mini').click();
    p.give(null); // keeps what it has
    expect(p.part('Figures').textContent).toContain('1.2 on 8 cores');
    p.give([table('machines', MACHINES, [BOX], { ageSec: 600 })]);
    expect(p.text()).toContain('mac-mini is not among your machines any more');
    expect(p.state()).toBe('machines: from 10 min ago.');
    p.doc.getElementById('back')!.click();
    expect(p.doc.activeElement).toBe(p.card('box'));
  });

  it('a message that is not from the board is not looked at', () => {
    const p = page();
    p.give(answers(), { source: null });
    p.window.dispatchEvent(new p.window.MessageEvent('message', { data: { get: 'panels', data: answers() }, source: p.window as never }));
    expect(p.text()).toBe('Waiting for the first answer …');
  });

  it('its colours are those of the board, light and dark', () => {
    const [light, dark] = HTML.split('@media (prefers-color-scheme: dark)').map((css) => [...css.matchAll(/--color-([\w-]+): (#\w+);/g)].map((m) => [m[1], m[2]]));
    expect(light.length).toBeGreaterThan(5);
    expect(dark.map(([name]) => name)).toEqual(light.map(([name]) => name));
    for (const [mode, all] of [['light', light], ['dark', dark]] as const) for (const [name, value] of all) expect(value, `${mode} ${name}`).toBe((QB.PALETTE as Obj)[mode][name]);
    expect(HTML.replace(/--color-[\w-]+: #\w+;/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
});

describe('on the board', () => {
  it('the plugin file names the panels and the page, the board may show them, and each panel is one panel.mjs knows', async () => {
    const plugin = PM.checkManifest(JSON.parse(fs.readFileSync(path.join(FOLDER, 'ravenseat-plugin.json'), 'utf8'))).plugin as Obj;
    expect(PP.mayRun(plugin)).toBe(true);
    expect(pagesProblem(plugin)).toBeNull();
    expect(plugin.pages.map((p: Obj) => p.file)).toEqual(['machines.html']);
    expect(plugin.panels.map((p: Obj) => p.name)).toEqual(['machines', 'going-on', 'details']);
    const w = world();
    for (const p of plugin.panels) {
      expect(p.run.slice(0, 2)).toEqual(['node', 'panel.mjs']);
      expect((await w.show(p.run[2])).kind).toBe('list');
    }
    await expect(P.panel('other', { home: w.home, root: w.root })).rejects.toThrow('there is no panel other');
  });
});
