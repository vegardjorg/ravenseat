// =============================================================
// teamPlugin.test.ts: the team's shared list (TEAM-1), hooks-examples/team/share.mjs and index.mjs.
//
// Git is a function of the test: the repo is a few commits in memory, and a send can be refused, cut off or lost. So no process
// starts. The same two people with real git and a bare repo are in machinesHome.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as T from '../../../../plugin/docs/queue/hooks-examples/team/index.mjs';
import * as S from '../../../../plugin/docs/queue/hooks-examples/team/share.mjs';
import PM from '../../../../plugin/scripts/orchestrator/lib/pluginManifest.js';

type Obj = Record<string, any>;
const ROOT = path.join(__dirname, '..', '..', '..', '..');
const FOLDER = path.join(ROOT, 'plugin', 'docs', 'queue', 'hooks-examples', 'team');
const PROJECT = 'c0ffee'.padEnd(40, '0');
const URL_ = 'https://git.example/team/list.git';
const FIELDS = ['format', 'id', 'title', 'description', 'responsible', 'status', 'startedBy', 'localId', 'branch', 'files', 'db', 'shared', 'link', 'waitsFor', 'addedBy', 'since', 'updatedAt', 'mark'];
const FACTS = { localId: 'A-1', branch: 'queue/A-1', files: ['src/a.ts'], db: [], shared: [] };
const temps: string[] = [];
const cliBefore = process.env.RAVENSEAT_CLI;

beforeAll(() => {
  process.env.RAVENSEAT_CLI = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
});
afterAll(() => {
  if (cliBefore === undefined) delete process.env.RAVENSEAT_CLI;
  else process.env.RAVENSEAT_CLI = cliBefore;
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** The shared repo, and git as each person's computer calls it. */
function world() {
  const box = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'team-')));
  temps.push(box);
  const root = path.join(box, 'project');
  fs.mkdirSync(root);
  const commits = new Map<string, { parent: string | null; files: Map<string, string> }>();
  const blobs = new Map<string, string>();
  const remote = { tip: null as string | null, sends: 0, refused: 0, down: '' };
  let count = 0;
  const id = (n: number) => n.toString(16).padStart(40, '0');
  const ok = (stdout: string | Buffer = '') => ({ code: 0, stdout: String(stdout), bytes: Buffer.from(stdout), stderr: '', timedOut: false });
  const no = (stderr: string, code = 128, timedOut = false) => ({ code, stdout: '', bytes: Buffer.alloc(0), stderr, timedOut });
  const isIn = (a: string, tip: string | null) => {
    for (let c = tip; c; c = commits.get(c)!.parent) if (c === a) return true;
    return false;
  };
  /** One fast-import stream, as git reads it. */
  function take(stream: string) {
    const b = Buffer.from(stream);
    let at = 0;
    const line = () => {
      const end = b.indexOf(10, at);
      const l = b.subarray(at, end).toString();
      at = end + 1;
      return l;
    };
    const data = () => {
      const size = Number(/^data (\d+)$/.exec(line())![1]);
      const text = b.subarray(at, at + size).toString();
      at += size + 1;
      return text;
    };
    line();
    line();
    data();
    let l = line();
    const parent = l.startsWith('from ') ? l.slice(5) : null;
    if (parent) l = line();
    const files = new Map(parent ? commits.get(parent)!.files : []);
    for (; l !== 'done'; l = line()) {
      if (l.startsWith('D ')) files.delete(l.slice(2));
      else if (l) files.set(l.replace('M 100644 inline ', ''), data());
    }
    const commit = id(++count);
    commits.set(commit, { parent, files });
    return commit;
  }
  /** Puts files in the repo by hand, as another version or a broken program would. */
  const put = (files: Record<string, string>) => {
    const commit = id(++count);
    commits.set(commit, { parent: remote.tip, files: new Map([...(remote.tip ? commits.get(remote.tip)!.files : []), ...Object.entries(files)]) });
    remote.tip = commit;
  };
  const files = () => Object.fromEntries(remote.tip ? commits.get(remote.tip)!.files : []) as Record<string, string>;
  const tasks = () => Object.entries(files()).filter(([f]) => f.startsWith('tasks/')).map(([, text]) => JSON.parse(text) as Obj);

  /** A computer. next: what happens to its next send ('cut': it arrives and is never heard of, 'lost': it does not, 'dies': the process ends). */
  function computer(name: string) {
    const refs: Record<string, string> = {};
    const pc = { next: '' as '' | 'cut' | 'lost' | 'dies', down: false, home: path.join(box, name) };
    const git = async (args: string[], o: Obj = {}) => {
      await new Promise((r) => setImmediate(r)); // so that two people take turns, as two computers do
      const a = args[0] === '-c' ? args.slice(args.indexOf('--git-dir') + 2) : args[0] === '-C' ? args.slice(2) : args;
      switch (a[0]) {
        case 'rev-list':
          return ok(`${PROJECT}\n`);
        case 'remote':
          return ok('origin\thttps://git.example/team/shop.git (fetch)\norigin\thttps://git.example/team/shop.git (push)\n');
        case 'init':
          fs.mkdirSync(a.at(-1)!, { recursive: true });
          return ok();
        case 'fetch':
          if (pc.down) return no('', 128, true);
          if (remote.down) return no(remote.down);
          if (!remote.tip) return no("fatal: couldn't find remote ref refs/heads/ravenseat-team");
          refs['refs/team/theirs'] = remote.tip;
          return ok();
        case 'rev-parse':
          return refs[a[2]] ? ok(`${refs[a[2]]}\n`) : no('fatal: Needed a single revision');
        case 'ls-tree':
          return ok(
            [...commits.get(a.at(-1)!)!.files].map(([file, text]) => {
              const sha = Buffer.from(file + text).toString('hex').slice(-40).padStart(40, '0') + blobs.size.toString(16);
              blobs.set(sha, text);
              return `100644 blob ${sha} ${String(Buffer.byteLength(text)).padStart(7)}\t${file}\0`;
            }).join(''),
          );
        case 'cat-file':
          return ok(Buffer.concat(o.input.trim().split('\n').map((sha: string) => Buffer.from(`${sha} blob ${Buffer.byteLength(blobs.get(sha)!)}\n${blobs.get(sha)}\n`))));
        case 'fast-import':
          refs['refs/team/mine'] = take(o.input);
          return ok();
        case 'update-ref':
          refs[a[1]] = a[2];
          return ok();
        case 'merge-base':
          return isIn(a[2], a[3]) ? ok() : no('', 1);
        case 'push': {
          expect(a.join(' ')).not.toMatch(/--force|\s-f\s|\s\+/);
          expect(a[2]).toBe(URL_);
          remote.sends += 1;
          const how = pc.next;
          pc.next = '';
          if (how === 'lost') return no('', 128, true);
          if (remote.tip && !isIn(remote.tip, refs['refs/team/mine'])) {
            remote.refused += 1;
            return no(' ! [rejected] refs/team/mine -> ravenseat-team (fetch first)', 1);
          }
          remote.tip = refs['refs/team/mine'];
          if (how === 'dies') throw new Error('the process was ended');
          return how === 'cut' ? no('', 128, true) : ok();
        }
        default:
          throw new Error(`git ${args.join(' ')}`);
      }
    };
    const open = (o: Obj = {}) => S.openShare({ root, home: pc.home, git, host: { fetchJson: async () => ({ status: 404 }) }, wait: () => new Promise<void>((r) => setTimeout(r, 2)), ...o });
    const run = async (words: string[], o: Obj = {}) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await T.main(words, { env: {}, open, out: (l: string) => out.push(l), err: (l: string) => err.push(l), ...o });
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    return Object.assign(pc, { open, run });
  }
  return { root, remote, put, files, tasks, computer };
}

/** Two people in one team, and a task nobody has. */
async function team() {
  const w = world();
  const [kari, ola] = [w.computer('kari'), w.computer('ola')];
  expect((await kari.run(['join', URL_, '--name', 'kari'])).code).toBe(0);
  expect((await ola.run(['join', URL_, '--name', 'ola'])).code).toBe(0);
  expect((await kari.run(['add', 'Login form'])).code).toBe(0);
  return { ...w, kari, ola, id: w.tasks()[0].id as string };
}
const taking = async (pc: { open: () => Promise<Obj> }, name: string, id: string, facts: Obj = FACTS) => (await pc.open()).change(id, S.take(name, facts as typeof FACTS, new Date().toISOString()));

describe('one task, two people', () => {
  it('two take the same task at the same time, and exactly one gets it', async () => {
    const w = await team();
    for (let round = 0; round < 5; round++) {
      await w.kari.run(['add', `Task ${round}`]);
      const id = w.tasks().find((t) => t.title === `Task ${round}`)!.id;
      const got = await Promise.all([taking(w.kari, 'kari', id), taking(w.ola, 'ola', id)]);
      expect(got.filter((r) => r.ok)).toHaveLength(1);
      const winner = got[0].ok ? 'kari' : 'ola';
      expect(w.tasks().find((t) => t.id === id)).toMatchObject({ status: 'working', startedBy: winner, responsible: winner });
      expect(got.find((r) => !r.ok)!.why).toContain(`${winner} has started "Task ${round}" since `);
    }
    expect(w.remote.refused).toBeGreaterThan(0); // they did meet at the repo
  });

  it('a start and a new responsible person at the same time end in one of the two, never in both', async () => {
    const w = await team();
    const [start, given] = await Promise.all([taking(w.kari, 'kari', w.id), (await w.ola.open()).change(w.id, S.assignTo('ola'))]);
    expect(start.ok).not.toBe(given.ok);
    expect(w.tasks()[0]).toMatchObject(start.ok ? { startedBy: 'kari', responsible: 'kari' } : { startedBy: null, responsible: 'ola' });
  });

  it('two exchanges on one computer take turns', async () => {
    const w = await team();
    const share = await w.kari.open();
    await Promise.all([share.add({ title: 'One' }), share.add({ title: 'Two' })]);
    expect(w.tasks().map((t) => t.title).sort()).toEqual(['Login form', 'One', 'Two']);
    expect(w.remote.refused).toBe(0);
  });
});

describe('the responsible person', () => {
  it('anyone can set it on a task nobody has started, and take it away', async () => {
    const w = await team();
    expect(await w.ola.run(['assign', w.id, 'kari'])).toMatchObject({ code: 0, out: `${w.id} "Login form": kari is responsible.` });
    expect(await w.ola.run(['assign', w.id, 'ola'])).toMatchObject({ code: 0 });
    expect(w.tasks()[0].responsible).toBe('ola');
    expect(await w.kari.run(['assign', w.id, 'none'])).toMatchObject({ code: 0, out: `${w.id} "Login form": nobody is responsible.` });
    expect(w.tasks()[0].responsible).toBeNull();
  });

  it('nobody can on a started one, also not who started it, and the answer says who has it and since when', async () => {
    const w = await team();
    await taking(w.kari, 'kari', w.id);
    const before = w.files();
    for (const pc of [w.ola, w.kari]) {
      const r = await pc.run(['assign', w.id, 'ola']);
      expect(r).toMatchObject({ code: 1, out: '' });
      expect(r.err).toMatch(/^team: kari has started "Login form" since \d\d:\d\d, so the responsible person cannot be changed$/);
    }
    expect(w.files()).toEqual(before);
  });

  it.each([
    [['assign', 'ID', 'per'], 'there is no per in the team. The team: kari, ola'],
    [['assign', 't-22222222', 'ola'], 'there is no shared task t-22222222'],
    [['assign', 'ID', 'Per Hansen'], 'a name in the team has a-z, 0-9 and -'],
    [['add', 'X', '--responsible', 'per'], 'there is no per in the team'],
    [['add', 'X', '--link', 'file:///etc/passwd'], '--link must be'],
  ])('%j is refused and changes nothing', async (words, why) => {
    const w = await team();
    const before = w.files();
    const r = await w.kari.run(words.map((x) => (x === 'ID' ? w.id : x)));
    expect(r.code).toBe(1);
    expect(r.err).toContain(why);
    expect(w.files()).toEqual(before);
  });

  it('another person cannot start what I am responsible for', async () => {
    const w = await team();
    await w.kari.run(['assign', w.id, 'kari']);
    expect(await taking(w.ola, 'ola', w.id)).toMatchObject({ ok: false, why: 'kari is responsible for "Login form"' });
  });

  it('drop takes away what nobody has started and my own, never what another has', async () => {
    const w = await team();
    await taking(w.kari, 'kari', w.id);
    expect((await w.ola.run(['drop', w.id])).err).toContain('only kari can drop it');
    expect((await w.kari.run(['drop', w.id])).out).toContain('A-1 in your own queue is not touched');
    expect(w.tasks()[0].status).toBe('dropped');
    expect((await w.ola.run(['drop', w.id])).err).toContain('is already dropped');
  });
});

describe('what is shared', () => {
  /** A task as the queue has it, with things nobody else should see. */
  const QUEUE_TASK = {
    id: 'A-1', status: 'running', branch: 'queue/A-1', owned_files: ['src/a.ts', 'C:\\Users\\kari\\notes.txt', '/home/kari/x', '../other/y'], owner_db: ['public.users'], shared_patch: ['fn_a'],
    mission: 'fake-mission', bonus: [{ text: 'fake-bonus' }], scratchpad: 'C:\\fake-scratch', attempts: [{ session_id: 'fake-session' }], remarks: ['fake-remark'], cost: 12, pr: { state: 'open', url: 'https://git.example/pr/1', checks: 'fake-checks' },
  };

  it('only the listed fields are sent, and paths outside the project are left out', async () => {
    const w = await team();
    const share = await w.kari.open();
    await share.change(w.id, (r: Obj) => ({ ...r, ...QUEUE_TASK, ...S.take('kari', FACTS, new Date().toISOString())(r as never), mission: 'fake-mission' }));
    await share.tick(async () => T.factsOf({ ...QUEUE_TASK, status: 'review' }));
    const t = w.tasks()[0];
    expect(Object.keys(t)).toEqual(FIELDS);
    expect(t).toMatchObject({ id: w.id, status: 'pr', localId: 'A-1', files: ['src/a.ts'], db: ['public.users'], shared: ['fn_a'], link: 'https://git.example/pr/1' });
    expect(Object.keys(JSON.parse(w.files()['people/kari.json']))).toEqual(['format', 'name', 'updatedAt']);
    expect(JSON.parse(w.files()['team.json'])).toEqual({ format: 1, project: PROJECT });
    expect(Object.keys(w.files()).sort()).toEqual(['people/kari.json', 'people/ola.json', `tasks/${w.id}.json`, 'team.json']);
    expect(JSON.stringify(w.files())).not.toMatch(/fake-|Users|home\/kari|owner/);
  });

  it('a file or shared path that is not plainly inside the project is left out', () => {
    const outside = ['C:\\Users\\kari\\a.sql', '/home/kari/a.sql', '~/a.sql', '../a.sql', 'src/../../kari/a.sql', 'src\\..\\a.sql', 'src/..', 'file:///home/kari/a.sql', 'at file:a.sql', '$HOME/a.sql', '${HOME}/a.sql', '$env:USERPROFILE\\a.sql', '%USERPROFILE%\\a.sql', 'see C:\\Users\\kari\\a.sql'];
    const inside = ['src/a.ts', 'fn_a', 'src/[...all]/$home.tsx', 'docs/a..b.md', '.github/x.yml'];
    const r = S.recordOf({ files: [...outside, ...inside], shared: [...outside, ...inside] } as never);
    expect(r.files).toEqual(inside);
    expect(r.shared).toEqual(inside);
  });

  it('a secret in a title or a description is masked before it is sent, also where the cut would have split it', async () => {
    const w = await team();
    const token = `ghp_${'a1B2'.repeat(9)}`;
    const r = await w.kari.run(['add', `Use ${token}`, '--description', `first\npassword: ${'q7'.repeat(10)}\n${'x '.repeat(970)}${token}`]);
    expect(r).toMatchObject({ code: 0, out: expect.stringContaining('"Use [REDACTED:github-token]"') });
    const t = w.tasks().find((x) => x.title.startsWith('Use '))!;
    expect(t.description).toMatch(/^first\npassword: \[REDACTED:generic-secret\]\nx /);
    expect(JSON.stringify(w.files())).not.toMatch(/ghp_|q7q7/);
  });

  it('only a new task is masked: no command or timer run of mine rewrites the text of a colleague', async () => {
    const w = await team();
    await w.kari.run(['add', 'Upgrade postgres', '--description', 'postgres 17']);
    const id = w.tasks().find((t) => t.title === 'Upgrade postgres')!.id;
    const now = () => w.tasks().find((t) => t.id === id)!;
    const text = { title: 'Upgrade postgres', description: 'postgres 17' };
    fs.writeFileSync(path.join(w.root, '.env'), 'DB_USER=postgres\n');
    S.core('secretLiterals.js').reset({ mainTree: w.root });
    try {
      expect((await w.ola.run(['assign', id, 'ola'])).code).toBe(0);
      expect(now()).toMatchObject({ ...text, responsible: 'ola' });
      expect((await w.ola.run(['leave'])).code).toBe(0);
      expect(now()).toMatchObject({ ...text, responsible: null });
      await taking(w.kari, 'kari', id);
      await (await w.kari.open()).tick(async () => ({ status: 'review' }));
      expect(now()).toMatchObject({ ...text, status: 'review' });
      expect((await w.kari.run(['drop', id])).code).toBe(0);
      expect(now()).toMatchObject({ ...text, status: 'dropped' });
      expect((await w.kari.run(['add', 'Move postgres'])).out).toContain('"Move [REDACTED:env-value]"');
    } finally {
      S.core('secretLiterals.js').reset();
    }
  });

  it('a link with a login or a known secret is refused, and a plain one is sent', async () => {
    const w = await team();
    const before = w.files();
    for (const link of ['https://kari:fake-pass@git.example/x', 'https://fake-login@git.example/x', `https://git.example/x?t=ghp_${'a1B2'.repeat(9)}`]) {
      const r = await w.kari.run(['add', 'X', '--link', link]);
      expect(r).toMatchObject({ code: 1, out: '', err: expect.stringContaining('the link holds a login') });
      expect(r.err).not.toMatch(/fake-|ghp_/);
    }
    expect(w.files()).toEqual(before);
    await w.kari.run(['add', 'X', '--link', 'https://git.example/x/@kari?to=a@b']);
    expect(w.tasks().find((t) => t.title === 'X')!.link).toBe('https://git.example/x/@kari?to=a@b');
  });

  it('a text that is cut at a space is known again after a send that was cut off', async () => {
    const w = await team();
    const words = ['add', `${'x'.repeat(199)} y`, '--description', `first\n${'x'.repeat(1993)} y`];
    w.kari.next = 'dies';
    expect((await w.kari.run(words)).code).toBe(1);
    expect((await w.kari.run(words)).code).toBe(0);
    expect(w.tasks().filter((t) => t.title.startsWith('xx'))).toHaveLength(1);
  });

  it('what comes in is cleaned and cut', async () => {
    const w = await team();
    const evil = `${String.fromCharCode(27)}[2JTitle${String.fromCharCode(0x202e)}\nx`;
    w.put({ 'tasks/t-33333333.json': JSON.stringify({ format: 1, id: 't-33333333', title: evil, description: 'd'.repeat(9000), responsible: null, status: 'open', startedBy: null, link: 'javascript:1', extra: 'x' }) });
    const t = (await (await w.ola.open()).list()).tasks.find((x: Obj) => x.id === 't-33333333');
    expect(t).toMatchObject({ title: '[2JTitle x', link: null, state: 'ok' });
    expect(t.description).toHaveLength(2000);
    expect(t).not.toHaveProperty('extra');
  });

  it('a broken, huge or newer record is shown as that, never written over, and the others still count', async () => {
    const w = await team();
    const record = (id: string, more: Obj) => JSON.stringify({ ...w.tasks()[0], id, ...more });
    w.put({
      'tasks/t-44444444.json': '{ "format": 1,',
      'tasks/t-55555555.json': record('t-55555555', { description: 'x'.repeat(70_000) }),
      'tasks/t-66666666.json': record('t-66666666', { format: 2, title: 'Later' }),
      'tasks/t-77777777.json': record('t-77777777', { status: 'working', startedBy: { name: 'ola' } }),
    });
    const before = w.files();
    const list = await (await w.kari.open()).list();
    expect(Object.fromEntries(list.tasks.map((t: Obj) => [t.id, t.state]))).toEqual({ [w.id]: 'ok', 't-44444444': 'unreadable', 't-55555555': 'unreadable', 't-66666666': 'newer', 't-77777777': 'unreadable' });
    expect((await w.kari.run(['assign', 't-66666666', 'kari'])).err).toContain('t-66666666 needs a newer Ravenseat');
    expect((await w.kari.run(['drop', 't-77777777'])).err).toContain('t-77777777 is unreadable');
    expect(w.files()).toEqual(before);
    const { out } = await w.kari.run(['status']);
    expect(out).toContain('Later (needs a newer Ravenseat)');
    expect(out).toContain('Login form (open)');
    w.put({ 'team.json': JSON.stringify({ format: 2, project: PROJECT }) });
    expect((await w.kari.run(['add', 'X'])).err).toContain("the team's list needs a newer Ravenseat");
  });
});

describe('a send that is cut off', () => {
  it.each(['cut', 'lost'] as const)('%s: the task is there once, and the answer is right', async (how) => {
    const w = await team();
    w.ola.next = how;
    expect(await w.ola.run(['add', 'Once'])).toMatchObject({ code: 0 });
    expect(w.tasks().filter((t) => t.title === 'Once')).toHaveLength(1);
  });

  it('the process dies after the send: the next run sees that it arrived, also when a colleague has changed the task since', async () => {
    const w = await team();
    w.ola.next = 'dies';
    expect((await w.ola.run(['add', 'Once'])).code).toBe(1);
    const { id } = w.tasks().find((t) => t.title === 'Once')!;
    await w.kari.run(['assign', id, 'kari']);
    const again = await w.ola.run(['add', 'Once']);
    expect(again).toMatchObject({ code: 0 });
    expect(again.out).toContain(`Added ${id} "Once"`);
    expect(w.tasks().filter((t) => t.title === 'Once')).toHaveLength(1);
  });

  it.each(['Once', `Use ghp_${'a1B2'.repeat(9)}`])('the timer runs before I add %s again: it is still not added twice', async (title) => {
    const w = await team();
    w.ola.next = 'dies';
    await w.ola.run(['add', title]);
    const { id } = w.tasks().find((t) => t.addedBy === 'ola')!;
    const timer = () => w.ola.run([], { env: { RAVENSEAT_HOOK_EVENT: 'events' }, input: () => '{}', ask: () => null });
    for (let n = 0; n < 2; n++) expect(await timer()).toMatchObject({ code: 0 });
    expect((await w.ola.run(['add', title])).out).toMatch(new RegExp(`^Added ${id} "`));
    expect(w.tasks().filter((t) => t.addedBy === 'ola')).toHaveLength(1);
    // Asked for once: the same title later is a new task.
    expect((await w.ola.run(['add', title])).code).toBe(0);
    expect(w.tasks().filter((t) => t.addedBy === 'ola')).toHaveLength(2);
  });

  it("the timer's own cut-off send is not told as a change of mine", async () => {
    const w = await team();
    await taking(w.ola, 'ola', w.id);
    w.ola.next = 'dies';
    await w.ola.run([], { env: { RAVENSEAT_HOOK_EVENT: 'events' }, input: () => '{}', ask: () => T.factsOf({ status: 'review' } as never) });
    expect(w.tasks()[0].status).toBe('review');
    expect((await w.ola.run(['add', 'Next'])).out).toMatch(/^Added [^\n]*$/);
  });

  it('no contact on a command: it says that the change was not sent and must be run again', async () => {
    const w = await team();
    w.kari.down = true;
    const before = w.files();
    for (const words of [['add', 'X'], ['assign', w.id, 'ola'], ['drop', w.id]]) {
      const r = await w.kari.run(words);
      expect(r).toMatchObject({ code: 1, out: '' });
      expect(r.err).toBe("team: no answer from the team's repo in 10 seconds. The change was not sent, so run the command again");
    }
    expect(w.files()).toEqual(before);
  });

  it('contact is lost after the send: it says that this is not known, and the same command again adds nothing twice', async () => {
    const w = await team();
    w.kari.next = 'cut';
    const open = () => w.kari.open({ wait: async () => void (w.kari.down = true) });
    const r = await w.kari.run(['add', 'Once'], { open });
    expect(r.err).toContain('It is not known whether the change arrived, so run the command again');
    w.kari.down = false;
    expect((await w.kari.run(['add', 'Once'])).code).toBe(0);
    expect(w.tasks().filter((t) => t.title === 'Once')).toHaveLength(1);
  });

  it('a start that was cut off is still mine', async () => {
    const w = await team();
    w.kari.next = 'dies';
    await expect(taking(w.kari, 'kari', w.id)).rejects.toThrow('ended');
    expect(await taking(w.kari, 'kari', w.id)).toMatchObject({ ok: true });
    expect(w.tasks()[0].startedBy).toBe('kari');
  });
});

describe('the timer', () => {
  const EVENTS = { RAVENSEAT_HOOK_EVENT: 'events' };
  const look = (pc: { run: (w: string[], o: Obj) => Promise<Obj> }, facts: Obj | null, events: Obj[] = []) => pc.run([], { env: EVENTS, input: () => JSON.stringify({ events }), ask: () => facts && T.factsOf(facts as never) });

  it.each([
    [{ status: 'running' }, 'working', false],
    [{ status: 'review' }, 'review', true],
    [{ status: 'review', pr: { state: 'open', url: 'https://git.example/pr/2' } }, 'pr', true],
    [{ status: 'done' }, 'delivered', true],
    [{ status: 'cancelled' }, 'dropped', true],
    [{ status: 'waiting' }, 'working', false],
    [null, 'working', false],
  ])('my task %j is shared as %s, and is sent only when it changed', async (facts, status, sent) => {
    const w = await team();
    await taking(w.kari, 'kari', w.id);
    const before = w.remote.sends;
    expect(await look(w.kari, facts)).toEqual({ code: 0, out: '{"cursor":0}', err: '' });
    expect(w.tasks()[0].status).toBe(status);
    await look(w.kari, facts);
    expect(w.remote.sends - before).toBe(sent ? 1 : 0);
  });

  it('looks up only what was started on this computer, not what I started on another', async () => {
    const w = await team();
    const laptop = w.computer('laptop');
    expect((await laptop.run(['join', URL_, '--name', 'kari', '--mine'])).code).toBe(0);
    await taking(laptop, 'kari', w.id);
    await look(w.kari, { status: 'done' });
    expect(w.tasks()[0].status).toBe('working');
    expect((await w.kari.run(['status'])).out).toContain('on another computer of yours');
    expect((await laptop.run(['status'])).out).toContain('A-1 in this queue');
  });

  it('no answer: one line, the last list stays, and status says what is wrong until it works again', async () => {
    const w = await team();
    await look(w.kari, null);
    w.kari.down = true;
    const r = await look(w.kari, null);
    expect(r).toMatchObject({ code: 1, out: '' });
    expect(r.err).toBe("team: no answer from the team's repo in 10 seconds. Your own work goes on; it is tried again by itself");
    const s = JSON.parse((await w.kari.run(['status', '--json'])).out);
    expect(s).toMatchObject({ joined: true, lastFault: expect.stringContaining('no answer'), tasks: [{ title: 'Login form' }] });
    expect(await look(w.kari, null, [{ id: '1' }])).toMatchObject({ code: 0 }); // a batch of events must not pause the plugin
    w.kari.down = false;
    await look(w.kari, null);
    expect(JSON.parse((await w.kari.run(['status', '--json'])).out).lastFault).toBeNull();
  });

  it.each([
    ["remote: Repository not found.\nfatal: repository 'x' not found", 'gone, or your git may not use it'],
    ["fatal: unable to access 'x': Could not resolve host: git.example", 'no contact'],
    ["fatal: couldn't find remote ref refs/heads/ravenseat-team", 'not in the repo any more'],
  ])('%j is said in plain words', async (stderr, text) => {
    const w = await team();
    w.remote.down = stderr;
    expect((await w.kari.run(['add', 'X'])).err).toContain(text);
  });

  it('does nothing before a join, and nothing on an event it does not know', async () => {
    const w = world();
    const pc = w.computer('kari');
    expect(await look(pc, null)).toEqual({ code: 0, out: '{"cursor":0}', err: '' });
    expect(await pc.run([], { env: { RAVENSEAT_HOOK_EVENT: 'decide' } })).toEqual({ code: 0, out: '', err: '' });
    expect(w.remote.sends).toBe(0);
  });
});

describe('join and leave', () => {
  it('says what the others will see before anything is sent', async () => {
    const w = world();
    const pc = w.computer('kari');
    const sendsAt: number[] = [];
    const lines: string[] = [];
    await pc.run(['join', URL_, '--name', 'kari'], { out: (l: string) => (lines.push(l), sendsAt.push(w.remote.sends)) });
    expect(lines[0]).toMatch(/title, description, .*file, database and branch names/);
    expect(lines[1]).toContain('history');
    expect(lines[2]).toContain('Secrets with a known form are masked');
    expect(lines[3]).toContain('Could not check that the repo is private');
    expect(sendsAt.slice(0, 4)).toEqual([0, 0, 0, 0]);
    expect(w.remote.sends).toBe(1);
  });

  it.each([
    ['a public repo', ['https://github.com/example/list.git', '--name', 'per'], 'this repo is public'],
    ["the project's own remote", ['git@git.example:team/shop.git', '--name', 'per'], "one of this project's own remotes"],
    ['a login in the address', ['https://fake-token@git.example/team/list.git', '--name', 'per'], 'leave it out'],
    ['a name in use', [URL_, '--name', 'kari'], 'the name kari is in use in this team. Choose another, such as kari-2'],
    ['no name', [URL_], 'give your name'],
    ['a name with other letters', [URL_, '--name', 'Per'], 'give your name'],
  ])('%s is refused, and nothing is sent or left behind', async (_, words, why) => {
    const w = await team();
    const pc = w.computer('per');
    const sends = w.remote.sends;
    const open = () => pc.open({ host: { gh: () => ({ status: 0, stdout: '{"visibility":"PUBLIC"}' }) } });
    const r = await pc.run(['join', ...words], { open });
    expect(r.code).toBe(1);
    expect(r.err).toContain(why);
    expect(w.remote.sends).toBe(sends);
    expect(JSON.parse((await pc.run(['status', '--json'])).out)).toEqual({ format: 1, me: null, joined: false, lastExchange: null, lastFault: null, people: [], tasks: [], overlaps: [], waitingOnMe: [] });
  });

  it("another project's list is refused", async () => {
    const w = world();
    w.put({ 'team.json': JSON.stringify({ format: 1, project: 'other' }) });
    expect((await w.computer('kari').run(['join', URL_, '--name', 'kari'])).err).toContain('the list of another project');
  });

  it('two who join an empty repo at the same time are both in', async () => {
    const w = world();
    const got = await Promise.all(['kari', 'ola'].map((n) => w.computer(n).run(['join', URL_, '--name', n])));
    expect(got.map((r) => r.code)).toEqual([0, 0]);
    expect(Object.keys(w.files()).sort()).toEqual(['people/kari.json', 'people/ola.json', 'team.json']);
  });

  it('a join that was cut off can be done again with the same name', async () => {
    const w = world();
    const pc = w.computer('kari');
    pc.next = 'dies';
    expect((await pc.run(['join', URL_, '--name', 'kari'])).code).toBe(1);
    expect(await pc.run(['join', URL_, '--name', 'kari'])).toMatchObject({ code: 0, err: '' });
  });

  it('leave is refused with the list while I have a started task, then hands back my open ones and removes the clone', async () => {
    const w = await team();
    await taking(w.kari, 'kari', w.id);
    await w.ola.run(['add', 'Later', '--responsible', 'kari']);
    expect((await w.kari.run(['leave'])).err).toContain(`you have started ${w.id} "Login form"`);
    await w.kari.run(['drop', w.id]);
    const { dir } = await w.kari.open();
    expect(await w.kari.run(['leave'])).toMatchObject({ code: 0, out: expect.stringContaining('1 open tasks have nobody responsible now') });
    expect(fs.existsSync(dir)).toBe(false);
    expect(w.tasks().find((t) => t.title === 'Later')!.responsible).toBeNull();
    expect(w.files()).not.toHaveProperty('people/kari.json');
  });

  it('leave without contact keeps everything and names the folder', async () => {
    const w = await team();
    w.kari.down = true;
    const { dir } = await w.kari.open();
    const r = await w.kari.run(['leave']);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`delete the folder ${dir}`);
    expect(fs.existsSync(dir)).toBe(true);
  });
});

describe('what the other parts read', () => {
  it('status --json has exactly the fields of the shared fixture', () => {
    const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'team-status.json'), 'utf8'));
    const without = (o: Obj, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
    const { me, joined, lastExchange, lastFault } = fixture;
    const picture = { me, joined, lastExchange, lastFault, people: fixture.people.map((p: Obj) => without(p, 'old')), tasks: fixture.tasks.map((t: Obj) => without(t, 'mine', 'old')) };
    expect(T.statusOf(picture as never, Date.parse('2026-12-30T10:30:00.000Z'))).toEqual({ ...fixture, overlaps: [] });
    for (const t of fixture.tasks) expect(Object.keys(t)).toEqual([...FIELDS, 'state', 'mine', 'old']);
    for (const t of fixture.tasks.filter((x: Obj) => x.state === 'ok')) expect(S.recordOf(t)).toEqual(without(t, 'state', 'mine', 'old'));
  });

  it('the manifest is good, and each of its commands exists', async () => {
    const { plugin, error } = PM.checkManifest(JSON.parse(fs.readFileSync(path.join(FOLDER, 'ravenseat-plugin.json'), 'utf8')));
    expect(error).toBeNull();
    expect(plugin!.unknownNeeds).toEqual([]);
    const said: string[] = [];
    expect(await T.main(['nope'], { err: (l: string) => said.push(l) })).toBe(2);
    expect(said[0]).toContain(`It has: ${plugin!.commands.map((c: Obj) => c.name).join(', ')}.`);
  });
});
