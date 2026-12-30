// =============================================================
// fairSharePlugin.test.ts: one number of tracks for all the projects on a PC (hooks-examples/fair-share/).
//
// The split is pure. The rest runs the plugin's own main() on real files in a temporary home folder, never the real one.
// Two fills at the same moment are one that starts while the other is deciding. No process starts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as F from '../../../../plugin/docs/queue/hooks-examples/fair-share/index.mjs';
import * as S from '../../../../plugin/docs/queue/hooks-examples/fair-share/split.mjs';
import PM from '../../../../plugin/scripts/orchestrator/lib/pluginManifest.js';

type Obj = Record<string, any>;
const ROOT = path.join(__dirname, '..', '..', '..', '..');
const FOLDER = path.join(ROOT, 'plugin', 'docs', 'queue', 'hooks-examples', 'fair-share');
const CLI = path.join(ROOT, 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const T0 = Date.parse('2026-12-30T10:00:00Z');
const MIN = 60_000;
const temps: string[] = [];
const cliBefore = process.env.RAVENSEAT_CLI;

beforeAll(() => {
  process.env.RAVENSEAT_CLI = CLI;
});
afterAll(() => {
  if (cliBefore === undefined) delete process.env.RAVENSEAT_CLI;
  else process.env.RAVENSEAT_CLI = cliBefore;
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const tasks = (running: number, waiting: number) => [
  ...Array.from({ length: running }, (_, i) => ({ id: `R-${i}`, title: `R ${i}`, status: 'running', class: 'K' })),
  ...Array.from({ length: waiting }, (_, i) => ({ id: `W-${i}`, title: `Secret plan ${i}`, status: 'waiting', class: 'K' })),
];

/** A PC with its own home folder and clock. */
function pc() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fair-share-')));
  temps.push(home);
  const dir = path.join(home, '.ravenseat', 'fair-share');
  const clock = { now: T0 };
  function project(name: string, running: number, waiting: number, { limit = 5, picked = true } = {}) {
    const p = { queue: { tasks: tasks(running, waiting), limits: { maxConcurrent: limit } } as Obj | null, pulse: true };
    const root = path.join(home, name);
    const run = (words: string[], event?: string, payload: Obj = {}, now = () => clock.now) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = F.main(words, {
        env: { RAVENSEAT_HOOK_EVENT: event },
        home,
        now,
        lockMs: 0,
        input: () => JSON.stringify(payload),
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        project: { root, name, picked, queue: () => p.queue, pulse: () => p.pulse },
      });
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    return Object.assign(p, {
      root,
      run,
      set: (r: number, w: number) => (p.queue!.tasks = tasks(r, w)),
      /** One fill. Moves the clock a second, so that no two have waited equally long. */
      fill(now?: () => number) {
        clock.now += 1000;
        const r = run([], 'decide', { point: 'slots', limit, max: 20 }, now);
        return r.code === 0 ? (JSON.parse(r.out).slots as number) : r.err;
      },
      timer: () => run([], 'events', { events: [] }),
      event: () => run([], 'events', { events: [{ name: 'task.status-changed' }] }),
    });
  }
  const files = () => fs.readdirSync(path.join(dir, 'projects')).map((f) => path.join(dir, 'projects', f));
  const fileOf = (name: string) => files().find((f) => fs.readFileSync(f, 'utf8').includes(`"name": "${name}"`))!;
  const status = (p: { run: (w: string[]) => { out: string } }) => JSON.parse(p.run(['status', '--json']).out) as Obj;
  return { home, dir, clock, project, files, fileOf, status };
}

/** A PC where these projects have all been counted. */
function counted(rows: [string, number, number][]) {
  const m = pc();
  const all = rows.map(([name, r, w]) => {
    m.clock.now += 1000;
    const p = m.project(name, r, w);
    expect(p.event()).toMatchObject({ code: 0, err: '' });
    return p;
  });
  return { ...m, all };
}

describe('the split', () => {
  const of = (id: string, running: number, waiting: number, o: Obj = {}) => ({ id, running, waiting, limit: 20, granted: 0, grantedAt: null, since: waiting ? T0 : null, time: T0, ...o });
  const split = (projects: Obj[], total: number) => [...S.parts(projects as never, total).values()];

  it.each([
    ['one project has it all', [of('a', 0, 9)], 5, [5]],
    ['two, and the remainder to the one that has waited longest', [of('a', 0, 9), of('b', 0, 9, { since: T0 - 1 })], 5, [2, 3]],
    ['three get 2, 2 and 1', [of('a', 0, 9), of('b', 0, 9), of('c', 0, 9)], 5, [2, 2, 1]],
    ['an unused part is lent out', [of('a', 0, 9), of('b', 0, 1), of('c', 0, 0)], 5, [4, 1, 0]],
    ['a part is never more than the project\'s own limit', [of('a', 0, 9, { limit: 1 }), of('b', 0, 9)], 5, [1, 4]],
    ['a promise is not counted beside the tasks it is for', [of('a', 0, 2, { granted: 2 }), of('b', 0, 9)], 5, [2, 3]],
    ['more projects than tracks: one each, nobody is starved', [of('a', 0, 9), of('b', 0, 9), of('c', 0, 9)], 2, [1, 1, 1]],
  ])('%s', (_, projects, total, expected) => {
    expect(split(projects, total)).toEqual(expected);
  });

  it('takes no file with a field that is wrong', () => {
    const good = { format: 1, name: 'shop', folder: '/shop', ...of('x', 1, 2) };
    expect(S.projectOf(good, 'a')).toMatchObject({ id: 'a', running: 1, waiting: 2 });
    for (const bad of [null, [], 'x', { ...good, format: 2 }, { ...good, running: -1 }, { ...good, waiting: 1.5 }, { ...good, time: '10:00' }, { ...good, time: 1e300 }, { ...good, since: 'x' }, { ...good, name: '' }]) expect(S.projectOf(bad, 'a')).toBeNull();
  });
});

describe('fills in several projects', () => {
  it('three with ready work and the number 5 get 2, 2 and 1', () => {
    const { all } = counted([['a', 0, 5], ['b', 0, 5], ['c', 0, 5]]);
    expect(all.map((p) => p.fill())).toEqual([2, 2, 1]);
  });

  it('an unused part is lent out, and comes back when a track of the borrower ends', () => {
    const { all: [a, b], } = counted([['a', 0, 9], ['b', 0, 0]]);
    expect(a.fill()).toBe(5);
    a.set(5, 4);
    a.event();
    b.set(0, 9);
    expect(b.fill()).toBe(1); // all five are lent, and nothing is stopped: the soft one
    b.set(1, 8);
    a.set(3, 4);
    a.event();
    expect(a.fill()).toBeLessThanOrEqual(3); // no new one for the borrower
    expect(b.fill()).toBe(2);
  });

  it('the project\'s own limit is the highest answer', () => {
    const m = pc();
    expect(m.project('a', 0, 9, { limit: 2 }).fill()).toBe(2);
  });

  it('a promise counts at once, and is replaced by the count after the fill', () => {
    const { all: [a, b], clock, status } = counted([['a', 2, 5], ['b', 2, 5]]);
    expect(a.fill()).toBe(3);
    a.event(); // the queue is not written yet: the promise stands
    expect(b.fill()).toBe(2);
    clock.now += 3 * MIN;
    a.event(); // it started nothing after all
    expect(status(a).projects.map((p: Obj) => p.promised)).toEqual([0, 0]);
    expect(b.fill()).toBe(3);
  });

  it('two at the same moment never both take the last free track', () => {
    const { all: [a, b], clock } = counted([['a', 2, 5], ['b', 2, 5]]); // one of the five is free
    // b asks after a has read the numbers and before a has written its promise: at every moment a looks at the clock.
    const during: unknown[] = [];
    let looks = 0;
    const answer = a.fill(() => {
      looks += 1;
      if (looks === 2) during.push(b.fill()); // the second look is under the lock
      return clock.now;
    });
    expect(looks).toBe(2);
    expect(answer).toBe(3);
    expect(during).toEqual(['fair-share: another project is using the shared numbers right now']); // it waits, it does not read
    expect(b.fill()).toBe(2);
  });
});

describe('a file that cannot be used', () => {
  it('a project that crashed stops counting after 30 minutes, and never keeps another from a track', () => {
    const { all: [a, b], clock, status } = counted([['a', 5, 5], ['b', 0, 5]]);
    a.pulse = false; // it crashed with five running
    expect(b.fill()).toBe(1);
    clock.now += 31 * MIN;
    a.timer();
    expect(b.fill()).toBe(5);
    expect(status(b).projects.find((p: Obj) => p.name === 'a')).toMatchObject({ counts: false, part: null });
    expect(b.run(['status']).out).toContain('a: does not count now, last seen 31 min ago');
  });

  it('a long track keeps counting while the pulse is alive', () => {
    const { all: [a, b], clock } = counted([['a', 4, 0], ['b', 0, 9]]);
    for (let i = 0; i < 30; i++) {
      clock.now += 2 * MIN;
      expect(a.timer()).toEqual({ code: 0, out: '{"cursor":0}', err: '' });
    }
    expect(b.fill()).toBe(1);
  });

  it('a file from the future does not count: the clock was set back', () => {
    const { all: [a, b], clock, status } = counted([['a', 5, 0], ['b', 0, 9]]);
    clock.now -= 24 * 60 * MIN;
    expect(b.fill()).toBe(5);
    expect(status(b).projects.map((p: Obj) => [p.name, p.counts])).toEqual([['b', true], ['a', false]]);
    a.event(); // writes its own file again
    expect(status(b).projects.map((p: Obj) => [p.name, p.counts])).toEqual([['a', true], ['b', true]]);
  });

  it.each([['broken', '{ "format": 1, "na'], ['empty', ''], ['not a project', '[]']])('a file that is %s leaves that project out, with one line, and is not touched', (_, text) => {
    const { all: [a, b, c], fileOf, status } = counted([['a', 0, 9], ['b', 0, 9], ['c', 5, 9]]);
    const file = fileOf('c');
    fs.writeFileSync(file, text);
    expect([a.fill(), b.fill()]).toEqual([3, 2]);
    expect(a.event()).toEqual({ code: 0, out: '{"cursor":0}', err: `fair-share: ${file} cannot be read, so that project is left out until its own Ravenseat writes it again` });
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(status(a).leftOut).toHaveLength(1);
    expect(c.event()).toEqual({ code: 0, out: '{"cursor":0}', err: '' }); // its own project mends it
    expect(status(a).leftOut).toEqual([]);
  });

  it('a missing folder is made, and one that cannot be made leaves the project\'s own limit', () => {
    const m = pc();
    expect(m.project('a', 0, 9).fill()).toBe(5);
    fs.rmSync(m.dir, { recursive: true });
    fs.writeFileSync(m.dir, 'in the way');
    const r = m.project('a', 0, 9).run([], 'decide', { point: 'slots', limit: 5 });
    expect(r).toMatchObject({ code: 1, out: '' }); // exit 1: Ravenseat uses the project's own limit
    expect(r.err).toMatch(/^fair-share: [^\n]+$/);
  });

  it('a lock another project holds, a damaged number and a queue that cannot be read leave the own limit too', () => {
    const { all: [a], dir } = counted([['a', 0, 9]]);
    const L = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');
    const got = L.acquire(path.join(dir, 'lock'), { waitMs: 0 });
    expect(a.fill()).toBe('fair-share: another project is using the shared numbers right now');
    L.release(path.join(dir, 'lock'), got.me);
    fs.writeFileSync(path.join(dir, 'limit.json'), '{');
    expect(a.fill()).toMatch(/^fair-share: .*limit\.json cannot be read\. Set the number again with: ravenseat fair-share limit <n>$/);
    expect(a.run(['status']).out).toMatch(/^Each project uses its own limit: /);
    expect(a.run(['limit', '4']).code).toBe(0);
    expect(a.fill()).toBe(4);
    a.queue = null;
    expect(a.fill()).toBe('fair-share: this project\'s queue could not be read');
    expect(a.event()).toMatchObject({ code: 0, out: '{"cursor":0}', err: 'fair-share: this project\'s queue could not be read' });
  });
});

describe('the commands', () => {
  it('status shows each project\'s running, waiting and part, and limit sets the number for all', () => {
    const { all: [a, b], fileOf, status } = counted([['a', 2, 3], ['b', 1, 0]]);
    expect(a.run(['status']).out.split('\n')).toEqual([
      'Limit for this PC: 5. Running now: 3.',
      '  a (this project): 2 running, 3 waiting, part 4, last seen 0 min ago',
      `    ${a.root}`,
      '  b: 1 running, 0 waiting, part 1, last seen 0 min ago',
      `    ${b.root}`,
    ]);
    expect(b.run(['limit', '3'])).toMatchObject({ code: 0, out: 'The limit for this PC is 3. Each project uses it from its next fill, and nothing that runs is stopped.' });
    expect(status(a)).toMatchObject({ limit: 3, asks: true, projects: [{ name: 'a', running: 2, waiting: 3, part: 2, thisProject: true }, { name: 'b', running: 1, waiting: 0, part: 1 }] });
    expect(a.fill()).toBe(2);
    expect(fs.readFileSync(fileOf('a'), 'utf8')).not.toContain('Secret plan'); // counts, never a title
  });

  it('refuses a wrong number and a wrong command, and changes nothing', () => {
    const { all: [a], dir } = counted([['a', 0, 1]]);
    for (const words of [['limit', '0'], ['limit', '21'], ['limit', '2.5'], ['limit', 'x'], ['limit'], ['status', 'x'], ['status', '--all'], ['stop']]) expect(a.run(words), words.join(' ')).toMatchObject({ code: 2, out: '' });
    expect(fs.existsSync(path.join(dir, 'limit.json'))).toBe(false);
  });

  it('status says when the project does not ask for its part', () => {
    const m = pc();
    const { out } = m.project('a', 0, 1, { picked: false }).run(['status']);
    expect(out).toContain('This project has no numbers here yet.');
    expect(out).toContain('Add "pluginDecides": { "slots": "fair-share" } to its queue.config.json.');
  });
});

describe('what the queue is counted as', () => {
  it('only tasks that can start now wait for a track, and a stopped queue wants none', () => {
    const queue: Obj = { limits: { maxConcurrent: 4 }, tasks: [...tasks(1, 2), { id: 'D-1', title: 'D', status: 'waiting', class: 'K', depends_on: ['W-0'] }] };
    expect(F.countOf(queue, T0)).toEqual({ running: 1, waiting: 2, limit: 4 });
    expect(F.countOf({ ...queue, limits: { maxConcurrent: 0 } }, T0)).toEqual({ running: 1, waiting: 0, limit: 0 });
  });

  it('the plugin\'s file passes the format', () => {
    const r = PM.checkManifest(JSON.parse(fs.readFileSync(path.join(FOLDER, 'ravenseat-plugin.json'), 'utf8')));
    expect(r.error).toBeNull();
    expect(r.plugin).toMatchObject({ name: 'fair-share', poll: 120, laterEvents: [], unknownNeeds: [] });
  });
});
