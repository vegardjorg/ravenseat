// =============================================================
// projectsGlance.test.ts (PROJECTS-GLANCE-1): the glance at your other projects (lib/projectsGlance.js), the board's part
// of the state.
// The rules that matter most: a project writes only its own file, with counts and times only, and the board only shows.
// The page's list is in queueBoardTips.test.ts; the real pulse and `projects --others` are in
// tests/orchestrator/__tests__/pulseHungFlow.test.ts.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs module without types
import { stateData } from '../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */
const require = createRequire(__filename);
const PG = require('../../../../plugin/scripts/orchestrator/lib/projectsGlance.js') as any;

const made: string[] = [];
afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'glance-')));
  made.push(d);
  return d;
};

const NOW = Date.parse('2026-12-23T12:00:00Z');
const [MIN, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const ago = (ms: number) => new Date(NOW - ms).toISOString();

/** A queue with this many open questions, the oldest `oldest` ago, and texts that must never leave the project. */
const queueWith = (waiting: number, oldest = HOUR, over: object = {}) => ({
  tasks: [
    { id: 'T-1', title: 'SECRET TITLE', status: 'running', mission: 'SECRET MISSION' },
    { id: 'T-2', title: 'SECRET TITLE 2', status: 'waiting', added_at: ago(oldest), waiting_on: waiting ? ['T-2.q0'] : [] },
  ],
  question: Object.fromEntries(Array.from({ length: waiting }, (_, i) => [`T-2.q${i}`, { text: 'SECRET QUESTION', added_at: ago(oldest - i * MIN) }])),
  ...over,
});

let dir: string;
/** A project folder that exists, and what it does at its pulse. */
function projectNamed(name: string) {
  const folder = path.join(temp(), name);
  fs.mkdirSync(folder);
  const write = (queue: object, o: object = {}) => PG.writeOwn({ dir, folder, queue, now: NOW, ...o });
  const file = PG.fileFor(dir, folder) as string;
  return { folder, file, write, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const others = (folder: string, o: object = {}) => PG.readOthers({ dir, folder, now: NOW, ...o }) as any[];
/** Every file under the machine folder with its content. */
const snapshot = () => {
  const root = path.join(dir, 'projects');
  return Object.fromEntries((fs.existsSync(root) ? fs.readdirSync(root) : []).map((n) => [n, fs.readFileSync(path.join(root, n), 'utf8')]));
};

beforeEach(() => {
  dir = temp();
});

describe('writing: a project writes only its own summary file', () => {
  it('the file holds counts and times, never a title, a question text or the key', () => {
    const a = projectNamed('alpha');
    expect(a.write(queueWith(2), { port: 2001, config: { projectName: 'Alpha', board: { key: 'fake-board-key' } } })).toBe('written');
    expect(a.read()).toEqual({ name: 'Alpha', folder: a.folder, waiting: 2, since: ago(HOUR), running: 1, stopped: false, port: 2001, written: ago(0) });
    expect(fs.readFileSync(a.file, 'utf8')).not.toMatch(/SECRET|fake-board-key|T-1|T-2/);
  });

  it('another project\'s file is the same after a write, an off setting and a read', () => {
    const [a, b] = [projectNamed('alpha'), projectNamed('beta')];
    b.write(queueWith(1), { now: NOW - 40 * DAY }); // so old that the list leaves it out
    const before = snapshot();
    a.write(queueWith(3));
    expect(Object.keys(snapshot()).sort()).toEqual([path.basename(a.file), path.basename(b.file)].sort());
    expect(others(a.folder)).toEqual([]);
    expect(a.write(queueWith(3), { config: { projectsGlance: { enabled: false } } })).toBe('off');
    expect(snapshot()).toEqual(before);
  });

  it('writes again only when something changed or 10 minutes have passed', () => {
    const a = projectNamed('alpha');
    a.write(queueWith(1));
    expect(a.write(queueWith(1), { now: NOW + 9 * MIN })).toBe('same');
    expect(a.read().written).toBe(ago(0));
    expect(a.write(queueWith(1), { now: NOW + 10 * MIN })).toBe('written');
    expect(a.write(queueWith(2), { now: NOW + 11 * MIN })).toBe('written');
    expect(a.write(queueWith(2, HOUR, { drain: { since: ago(MIN) } }), { now: NOW + 12 * MIN })).toBe('written');
    expect(a.read()).toMatchObject({ waiting: 2, stopped: true });
  });

  it('a machine folder that cannot be written gives no error, and no half file is left', () => {
    const a = projectNamed('alpha');
    fs.writeFileSync(path.join(dir, 'projects'), 'a file where the folder should be');
    expect(a.write(queueWith(1))).toBe('failed');
    fs.rmSync(path.join(dir, 'projects'));
    const full = { ...fs, renameSync: () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); } };
    expect(a.write(queueWith(1), { fsImpl: full })).toBe('failed');
    expect(snapshot()).toEqual({});
    expect(PG.writeOwn({ dir: null, folder: a.folder, queue: queueWith(1) })).toBe('off');
  });

  it('two projects that write at the same time both have a whole file', () => {
    const [a, b] = [projectNamed('alpha'), projectNamed('beta')];
    // b's whole write lands between a's temporary file and a's rename.
    const between = { ...fs, renameSync: (from: string, to: string) => { b.write(queueWith(2)); fs.renameSync(from, to); } };
    expect(a.write(queueWith(1), { fsImpl: between })).toBe('written');
    expect([a.read().waiting, b.read().waiting]).toEqual([1, 2]);
    expect(Object.keys(snapshot())).toHaveLength(2);
  });

  it('the port is the running board\'s, and none when the process that noted it has ended', () => {
    const data = temp();
    expect(PG.portNow(data)).toBeNull();
    PG.notePort(data, 2005);
    expect(PG.portNow(data)).toBe(2005);
    expect(PG.portNow(data, { alive: () => false })).toBeNull();
    expect(() => PG.notePort(path.join(data, 'gone'), 2005)).not.toThrow();
  });
});

// On POSIX the machine folder has a fixed name under the shared temp folder. The user id and the owner are stand-ins.
describe('a machine folder that is not this user\'s own', () => {
  const ME = 1000;
  /** The real files, with what lstat says about the machine folder (at '') or its projects folder. */
  const as = (at: string, over: object) => ({
    ...fs,
    lstatSync: (p: string) => Object.assign(fs.lstatSync(p), { uid: ME, mode: 0o40700 }, path.resolve(p) === path.join(dir, at) ? over : {}),
  });

  it.each([
    ['owned by another user', '', { uid: 1001 }],
    ['a link', '', { isSymbolicLink: () => true }],
    ['with a projects folder of another user', 'projects', { uid: 1001 }],
    ['with a projects folder that is a link', 'projects', { isSymbolicLink: () => true }],
  ])('%s: nothing is written, read or removed', (_name, at, over) => {
    const [me, b] = [projectNamed('me'), projectNamed('beta')];
    b.write(queueWith(1));
    me.write(queueWith(1));
    const before = snapshot();
    const o = { uid: ME, fsImpl: as(at, over) };
    expect(me.write(queueWith(2), o)).toBe('failed');
    expect(me.write(queueWith(2), { ...o, config: { projectsGlance: { enabled: false } } })).toBe('off');
    expect(others(me.folder, o)).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  it('its own folder works, also when neither folder is there yet', () => {
    const [me, b] = [projectNamed('me'), projectNamed('beta')];
    const o = { uid: ME, fsImpl: as('', {}) };
    fs.rmSync(dir, { recursive: true });
    expect(others(me.folder, o)).toEqual([]);
    expect(b.write(queueWith(1), o)).toBe('written');
    expect(others(me.folder, o)).toMatchObject([{ name: 'beta', waiting: 1 }]);
  });
});

describe('reading: the other projects', () => {
  it('sorted by the oldest waiting question, then the ones where nothing waits, and never this project', () => {
    const [me, quiet, young, old] = ['me', 'a-quiet', 'b-young', 'c-old'].map(projectNamed);
    me.write(queueWith(9, 9 * DAY));
    quiet.write(queueWith(0));
    young.write(queueWith(5, HOUR));
    old.write(queueWith(1, 3 * DAY), { port: 2001 });
    const rows = others(me.folder);
    expect(rows.map((r) => [r.name, r.waiting, r.since])).toEqual([['c-old', 1, ago(3 * DAY)], ['b-young', 5, ago(HOUR)], ['a-quiet', 0, null]]);
    expect(rows.map((r) => r.command)).toEqual(['ravenseat board open --port 2001', 'ravenseat board open', 'ravenseat board open']);
  });

  it('none when there are no others, and none when the setting is off', () => {
    const [me, b] = [projectNamed('me'), projectNamed('beta')];
    expect(others(me.folder)).toEqual([]);
    me.write(queueWith(1));
    expect(others(me.folder)).toEqual([]);
    b.write(queueWith(1));
    expect(others(me.folder)).toHaveLength(1);
    expect(others(me.folder, { config: { projectsGlance: { enabled: false } } })).toEqual([]);
  });

  it('a broken, half-written, odd or huge file is left out and the rest are shown', () => {
    const [me, b, c] = [projectNamed('me'), projectNamed('beta'), projectNamed('gamma')];
    b.write(queueWith(1));
    c.write(queueWith(1));
    const good = c.read();
    const put = (n: string, text: string) => fs.writeFileSync(path.join(dir, 'projects', `${n}.json`), text);
    put('half', fs.readFileSync(b.file, 'utf8').slice(0, 60));
    put('empty', '');
    put('null', 'null');
    put('huge', JSON.stringify({ ...good, name: 'huge', more: 'x'.repeat(9000) }));
    for (const [n, over] of Object.entries({ count: { waiting: -1 }, text: { running: '2' }, when: { written: 'soon' }, where: { folder: 'not/absolute' }, name: { name: 7 } })) put(n, JSON.stringify({ ...good, ...over }));
    fs.mkdirSync(path.join(dir, 'projects', 'folder.json'));
    expect(others(me.folder).map((r) => r.name)).toEqual(['beta', 'gamma']);
  });

  it('older than 24 hours is not active, older than 30 days is left out and stays on disk', () => {
    const [me, b, c, d] = ['me', 'beta', 'gamma', 'delta'].map(projectNamed);
    b.write(queueWith(1), { now: NOW - 23 * HOUR });
    c.write(queueWith(1), { now: NOW - 25 * HOUR, port: 2001 });
    d.write(queueWith(1), { now: NOW - 31 * DAY });
    expect(others(me.folder).map((r) => [r.name, r.active, r.command])).toEqual([['beta', true, 'ravenseat board open'], ['gamma', false, 'ravenseat board open']]);
    expect(fs.existsSync(d.file)).toBe(true);
  });

  it('a project folder that is gone is not active', () => {
    const [me, b] = [projectNamed('me'), projectNamed('beta')];
    b.write(queueWith(1));
    fs.rmSync(b.folder, { recursive: true });
    expect(others(me.folder)[0]).toMatchObject({ name: 'beta', active: false, gone: true });
  });

  it('a project on a network path or another drive is never looked at, so a drive that does not answer holds up nothing', () => {
    const me = projectNamed('me');
    fs.mkdirSync(path.join(dir, 'projects'));
    const looked: string[] = [];
    const fsImpl = { ...fs, existsSync: (p: string) => { looked.push(p); throw new Error('the drive does not answer'); } };
    const used = [dir, me.folder].map((p) => p[0].toLowerCase());
    const drive = ['q', 'r', 's'].find((d) => !used.includes(d));
    // A summary as another project on this machine wrote it. A folder with a drive letter is only absolute on Windows.
    const unc = process.platform === 'win32' ? '\\\\fake-server\\share\\far' : '//fake-server/share/far';
    const far = [unc, ...(process.platform === 'win32' ? [`${drive}:\\work\\mapped`] : [])];
    far.forEach((folder, i) => fs.writeFileSync(path.join(dir, 'projects', `far${i}.json`), JSON.stringify({ name: `far${i}`, folder, waiting: 1, since: ago(HOUR), running: 0, stopped: false, port: null, written: ago(0) })));
    expect(others(me.folder, { fsImpl }).map((r) => [r.folder, r.active, r.gone]).sort()).toEqual(far.map((f) => [f, true, false]).sort());
    expect(looked).toEqual([]);
  });

  it('the lines of projects --others: the same order, no control characters', () => {
    const [me, b, c] = [projectNamed('me'), projectNamed('beta'), projectNamed('gamma')];
    b.write(queueWith(0));
    c.write(queueWith(2, 3 * HOUR), { config: { projectName: 'gam\u001b[31mma' } });
    expect(PG.othersLines(others(me.folder), { now: NOW })).toEqual([
      'gam [31mma · 2 waiting for 3 h 0 min · 1 running · last seen 0 min ago',
      `  ${c.folder} · ravenseat board open`,
      'beta · nothing waiting · 1 running · last seen 0 min ago',
      `  ${b.folder} · ravenseat board open`,
    ]);
    expect(PG.othersLines([])[0]).toMatch(/^No other project/);
    expect(PG.othersLines([], { config: { projectsGlance: { enabled: false } } })[0]).toMatch(/is off/);
  });
});

describe('the board', () => {
  it('GET /api/state has the list, with a new version when another project writes', () => {
    const [me, b] = [projectNamed('me'), projectNamed('beta')];
    const config = path.join(me.folder, 'queue.config.json');
    fs.writeFileSync(config, '{}');
    // Put back in the finally below: nothing in this test is awaited.
    const env = ['QUEUE_CONFIG', 'QUEUE_ROOT'].map((k) => [k, process.env[k]] as const);
    try {
      process.env.QUEUE_CONFIG = config;
      process.env.QUEUE_ROOT = me.folder;
      const known: Record<string, unknown> = {
        CONFIG: {}, FEATURES: {}, MAIN_TREE: me.folder, ROOT: me.folder, GIT_ROOT: me.folder, FOLDER: me.folder, FILE: path.join(me.folder, 'queue.json'), BASE: 'main', TITLE: 'test',
        MASCOT_MODE: 'off', MASCOT_FILE: path.join(me.folder, 'none.json'), demoOn: false, BRANCH_PREFIX: 'queue/', isFile: () => false, usage: () => [], machineDir: dir, now: () => NOW,
        uncommitted: () => ({ time: 1, uncommitted: [], sincePush: [], pushedHead: null, error: false }), timeLogRows: () => ({ events: [], gates: [] }), branchFor: () => 'queue/x',
        ...Object.fromEntries(['silentNow', 'spinningNow', 'reviewsNow', 'withoutAgentNow', 'approvalNow', 'toolTroubleNow'].map((k) => [k, () => []])),
        queueMjs: () => Promise.resolve({ ok: false, out: '' }),
      };
      const s = stateData(new Proxy(known, { get: (o, k: string) => (k in o ? o[k] : () => null) }));
      const first = s.state();
      expect(first.data.otherProjects).toEqual([]);
      b.write(queueWith(1));
      const second = s.state();
      expect(second.data.otherProjects).toMatchObject([{ name: 'beta', waiting: 1 }]);
      expect(second.version).not.toBe(first.version);
      expect(JSON.stringify(second.data)).not.toContain('SECRET');
      known.demoOn = true;
      expect(s.state().data.otherProjects).toEqual([]);
    } finally {
      for (const [k, v] of env) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
});
