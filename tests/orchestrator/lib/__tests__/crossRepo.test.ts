// =============================================================
// crossRepo.test.ts: depends_on on a task in another repo's queue, `<repo>:<id>` (lib/crossRepo.js, XREPO-DEP-1).
//
// Locks: the entry is met only when the other task is done (also when it is archived as done); not done, unknown id,
// unknown repo name, a missing folder, config or queue file all keep the task waiting with one reason line that names
// the repo and task; add/edit refuses an unknown repo name with the known names; the other repo is never written.
// Real temp folders, no mocks of fs.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { parallelDiagnose } from '../../../../plugin/scripts/orchestrator/lib/queueDiagnose';
import {
  parseRepoDep,
  isRepoDep,
  looksLikeRepoDep,
  blockerFromConfig,
  errorsFromConfig,
  reposOf,
  repoDepErrors,
  repoDepBlocker,
  repoDepLookup,
  readOtherQueue,
  repoFolder,
  clearCache,
} from '../../../../plugin/scripts/orchestrator/lib/crossRepo';

let base = '';
let root = '';
let other = '';
const queueFile = () => path.join(other, 'q-data', 'queue.json');
/** The other repo's queue, seeded as add stores it (SEED-QUEUE-2): each task gets the fields add requires. */
const writeQueue = (q: { tasks: Record<string, unknown>[]; archived?: Record<string, string> }) =>
  seedQueue(path.dirname(queueFile()), {
    tasks: q.tasks.map((t) => ({ title: String(t.id), domain: 'b', class: 'K', mission: 'm', ...t })),
    extra: q.archived ? { archived: q.archived } : {},
  });

beforeAll(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'xrepo-'));
  root = path.join(base, 'repo-a');
  other = path.join(base, 'repo-b');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(other, 'q-data'), { recursive: true });
  fs.writeFileSync(path.join(other, 'queue.config.json'), JSON.stringify({ dataFolder: 'q-data' }));
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
beforeEach(() => clearCache());

const repos = { 'repo-b': '../repo-b' };

describe('parseRepoDep and reposOf', () => {
  it('splits repo:id, and a plain id is no repo entry', () => {
    expect(parseRepoDep('repo-b:T-012')).toEqual({ repo: 'repo-b', id: 'T-012' });
    expect(parseRepoDep('T-012')).toBeNull();
    expect(parseRepoDep('a:b:c')).toBeNull();
  });
  it('strict syntax: lower-case repo names up to 32 characters, and a Windows path never parses', () => {
    expect(parseRepoDep('Repo-B:T-1')).toBeNull();
    expect(parseRepoDep(`${'a'.repeat(33)}:T-1`)).toBeNull();
    expect(parseRepoDep(`${'a'.repeat(32)}:T-1`)).not.toBeNull();
    expect(parseRepoDep('C:\\repo\\x')).toBeNull();
    expect(parseRepoDep('c:\\repo')).toBeNull();
    expect(repoDepErrors({ depends_on: ['C:\\repo'] }, repos)[0]).toMatch(/is not <repo>:<id>/);
  });
  it('the repos path is resolved from the given main-tree root, not cwd', () => {
    expect(repoFolder('../repo-b', root)).toBe(path.resolve(root, '../repo-b'));
  });
  it('keeps only string paths; unset or wrong shape is {}', () => {
    expect(reposOf({})).toEqual({});
    expect(reposOf({ repos: ['x'] })).toEqual({});
    expect(reposOf({ repos: { a: '../a', b: 3 } })).toEqual({ a: '../a' });
  });
});

describe('repoDepBlocker: met only when done', () => {
  it('met (null) when the task is done in the other queue', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'done' }] });
    expect(repoDepBlocker('repo-b:T-012', { root, repos })).toBeNull();
  });

  it('met when the task is archived as done there', () => {
    writeQueue({ tasks: [], archived: { 'T-012': 'done' } });
    expect(repoDepBlocker('repo-b:T-012', { root, repos })).toBeNull();
  });

  it('waits when the task is not done, with the repo, task and status in the line', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'review' }] });
    const b = repoDepBlocker('repo-b:T-012', { root, repos });
    expect(b).toMatchObject({ type: 'depends_on', id: 'repo-b:T-012', repo: 'repo-b', status: 'review' });
    expect(b?.text).toBe('waiting on repo-b:T-012 (review)');
  });

  it('waits when the task is cancelled or archived as cancelled', () => {
    writeQueue({ tasks: [], archived: { 'T-012': 'cancelled' } });
    expect(repoDepBlocker('repo-b:T-012', { root, repos })?.text).toBe('waiting on repo-b:T-012 (cancelled)');
  });

  it('waits on an unknown id', () => {
    writeQueue({ tasks: [{ id: 'T-001', status: 'done' }] });
    expect(repoDepBlocker('repo-b:T-012', { root, repos })?.text).toBe('waiting on repo-b:T-012 (unknown task in repo-b)');
  });

  it('waits on a repo name not in repos', () => {
    const b = repoDepBlocker('repo-c:T-012', { root, repos });
    expect(b?.status).toBeNull();
    expect(b?.text).toMatch(/^waiting on repo-c:T-012 \(repo-c is not in repos/);
  });

  it('waits when the repo folder is missing', () => {
    const b = repoDepBlocker('gone:T-1', { root, repos: { gone: '../nowhere' } });
    expect(b?.text).toMatch(/^waiting on gone:T-1 \(cannot read gone's queue: folder .*nowhere not found\)$/);
  });

  it('waits when the queue file is missing or broken', () => {
    fs.rmSync(queueFile(), { force: true });
    expect(repoDepBlocker('repo-b:T-012', { root, repos })?.text).toMatch(/cannot read repo-b's queue: its queue\.json cannot be read/);
    clearCache();
    fs.writeFileSync(queueFile(), '{ broken');
    expect(repoDepBlocker('repo-b:T-012', { root, repos })?.text).toMatch(/its queue\.json cannot be read/);
  });

  it('waits when the other repo has no queue.config.json', () => {
    const bare = path.join(base, 'bare');
    fs.mkdirSync(bare, { recursive: true });
    expect(repoDepBlocker('bare:T-1', { root, repos: { bare: '../bare' } })?.text).toMatch(/no queue\.config\.json there/);
  });

  it('reads queue-archive.json: done there is met, cancelled there waits, an id in neither file is unknown', () => {
    writeQueue({ tasks: [] });
    const archive = path.join(other, 'q-data', 'queue-archive.json');
    fs.writeFileSync(archive, JSON.stringify({ version: 1, tasks: [{ id: 'T-A', status: 'done' }, { id: 'T-C', status: 'cancelled' }] }));
    try {
      expect(repoDepBlocker('repo-b:T-A', { root, repos })).toBeNull();
      expect(repoDepBlocker('repo-b:T-C', { root, repos })?.text).toBe('waiting on repo-b:T-C (cancelled)');
      expect(repoDepBlocker('repo-b:T-X', { root, repos })?.text).toBe('waiting on repo-b:T-X (unknown task in repo-b)');
    } finally {
      fs.rmSync(archive, { force: true });
    }
  });

  it('reads the other repo\'s month files (ARCHIVE-SHARDS-1); an unreadable one only means unknown ids', () => {
    writeQueue({ tasks: [] });
    const data = path.join(other, 'q-data');
    const put = (name: string, text: string) => {
      fs.mkdirSync(path.join(data, 'queue-archive'), { recursive: true });
      fs.writeFileSync(path.join(data, name), text);
    };
    put('queue-archive.json', JSON.stringify({ version: 2, layout: 'months' }));
    put('queue-archive/2026-11.json', JSON.stringify({ version: 1, tasks: [{ id: 'T-A', status: 'done' }] }));
    put('queue-archive/2026-12.json', JSON.stringify({ version: 1, tasks: [{ id: 'T-C', status: 'cancelled' }] }));
    try {
      expect(repoDepBlocker('repo-b:T-A', { root, repos })).toBeNull();
      expect(repoDepBlocker('repo-b:T-C', { root, repos })?.text).toBe('waiting on repo-b:T-C (cancelled)');
      clearCache();
      put('queue-archive/2026-11.json', '{ broken');
      expect(repoDepBlocker('repo-b:T-A', { root, repos })?.text).toBe('waiting on repo-b:T-A (unknown task in repo-b)');
    } finally {
      fs.rmSync(path.join(data, 'queue-archive'), { recursive: true, force: true });
      fs.rmSync(path.join(data, 'queue-archive.json'), { force: true });
    }
  });

  it('keeps only id and status of the other repo, never a title or mission', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'review', title: 'secret title', mission: 'secret mission' }] });
    const r = readOtherQueue(other);
    expect([...r.statuses.entries()]).toEqual([['T-012', 'review']]);
    expect(JSON.stringify(repoDepBlocker('repo-b:T-012', { root, repos }))).not.toMatch(/secret/);
  });

  it('a change to the other queue is seen at once (mtime cache)', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'review' }] });
    expect(repoDepBlocker('repo-b:T-012', { root, repos, now: 1 })).not.toBeNull();
    writeQueue({ tasks: [{ id: 'T-012', status: 'done' }] });
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(queueFile(), later, later);
    expect(repoDepBlocker('repo-b:T-012', { root, repos, now: 2 })).toBeNull();
  });

  it('repoDepLookup gives one entry per external dep for a pure caller', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'done' }, { id: 'T-013', status: 'running' }] });
    const m = repoDepLookup([{ depends_on: ['A-1', 'repo-b:T-012'] }, { depends_on: ['repo-b:T-013', 'repo-b:T-012'] }], { root, repos });
    expect([...m.keys()]).toEqual(['repo-b:T-012', 'repo-b:T-013']);
    expect(m.get('repo-b:T-012')).toBeNull();
    expect(m.get('repo-b:T-013')?.text).toBe('waiting on repo-b:T-013 (running)');
  });

  it('never writes to the other repo', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'waiting' }] });
    const before = fs.readdirSync(other, { recursive: true }).sort();
    const text = fs.readFileSync(queueFile(), 'utf8');
    repoDepBlocker('repo-b:T-012', { root, repos });
    expect(fs.readdirSync(other, { recursive: true }).sort()).toEqual(before);
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe(text);
  });
});

describe('repoDepErrors: add and edit refuse an unknown repo name', () => {
  it('refuses an unknown repo with the list of known names', () => {
    expect(repoDepErrors({ depends_on: ['repo-c:T-1'] }, { 'repo-b': '../b', x: '../x' })).toEqual([
      'depends_on repo-c:T-1 names unknown repo repo-c (known repos: repo-b, x)',
    ]);
  });
  it('says none are set when repos is empty', () => {
    expect(repoDepErrors({ depends_on: ['repo-c:T-1'] }, {})[0]).toMatch(/known repos: none \(set repos in queue\.config\.json\)/);
  });
  it('accepts a known repo and plain ids, refuses a malformed entry', () => {
    expect(repoDepErrors({ depends_on: ['repo-b:T-1', 'A-1'] }, repos)).toEqual([]);
    expect(repoDepErrors({ depends_on: ['repo-b:'] }, repos)).toEqual(['depends_on repo-b: is not <repo>:<id>']);
  });
  it('errorsFromConfig takes the repos from a config (the validate.js call)', () => {
    expect(errorsFromConfig({ depends_on: ['repo-c:T-1'] }, { repos })[0]).toMatch(/unknown repo repo-c \(known repos: repo-b\)/);
    expect(errorsFromConfig({ depends_on: ['repo-b:T-1'] }, { repos })).toEqual([]);
    expect(errorsFromConfig({ depends_on: ['repo-b:T-1'] }, {})[0]).toMatch(/known repos: none/);
  });
});

describe('isRepoDep is as strict as parseRepoDep (review r0 L2)', () => {
  it('a colon that does not parse is no repo entry, but repoDepErrors still names it', () => {
    for (const d of ['repo-b:T-1', 'x:1']) expect(isRepoDep(d)).toBe(true);
    for (const d of ['C:\\repo', 'Repo-B:T-1', 'repo-b:', 'a:b:c', 'T-1', 42, null]) expect(isRepoDep(d)).toBe(false);
    expect(looksLikeRepoDep('C:\\repo')).toBe(true);
    expect(looksLikeRepoDep('T-1')).toBe(false);
    for (const d of ['C:\\repo', 'Repo-B:T-1', 'repo-b:', 'a:b:c'])
      expect(repoDepErrors({ depends_on: [d] }, repos)[0]).toBe(`depends_on ${d} is not <repo>:<id>`);
  });
  it('repoDepLookup only takes parsed entries', () => {
    expect([...repoDepLookup([{ depends_on: ['C:\\repo', 'repo-b:T-012'] }], { root, repos }).keys()]).toEqual(['repo-b:T-012']);
  });
});

describe('blockerFromConfig: the blockerParts call', () => {
  it('takes repos and the main-tree root from the config', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'review' }, { id: 'T-013', status: 'done' }] });
    const config = { root, repos };
    expect(blockerFromConfig('repo-b:T-012', config)?.text).toBe('waiting on repo-b:T-012 (review)');
    expect(blockerFromConfig('repo-b:T-013', config)).toBeNull();
    expect(blockerFromConfig('repo-b:T-013', {})?.text).toMatch(/repo-b is not in repos/);
  });
});

describe('lite add --depends (cli/tasks.mjs)', () => {
  const DIR = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  it('takes repo-b:T-1 with a known repo, refuses an unknown repo with the known names, still refuses a local typo', () => {
    const q = fs.mkdtempSync(path.join(os.tmpdir(), 'xrepo-cli-'));
    try {
      const configFile = path.join(q, 'queue.config.json');
      const env = cleanEnvNoGit(
        {
          QUEUE_ROOT: q,
          QUEUE_FOLDER: path.join(q, 'q'),
          QUEUE_CONFIG: configFile,
          QUEUE_TIME_LOG: path.join(q, 'times.jsonl'),
          QUEUE_GIT: q,
          DISABLE_UPDATES: '1',
        },
        { dropHome: true },
      );
      const run = (...args: string[]) => spawnSync(process.execPath, [path.join(DIR, 'queue.mjs'), ...args], { cwd: q, env, encoding: 'utf8' });
      expect(run('init').status).toBe(0);
      fs.writeFileSync(configFile, JSON.stringify({ mode: 'lite', repos }));
      const ok = run('add', 'After the API', '--depends', 'repo-b:T-1');
      expect(ok.status, ok.stderr).toBe(0);
      const tasks = JSON.parse(fs.readFileSync(path.join(q, 'q', 'queue.json'), 'utf8')).tasks;
      expect(tasks.at(-1).depends_on).toEqual(['repo-b:T-1']);
      const bad = run('add', 'Later', '--depends', 'repo-c:T-1');
      expect(bad.status).not.toBe(0);
      expect(bad.stderr + bad.stdout).toContain('names unknown repo repo-c (known repos: repo-b)');
      const typo = run('add', 'Later', '--depends', 'T-999');
      expect(typo.stderr + typo.stdout).toContain('unknown task(s): T-999');
      // edit goes through validate (logic/validate.js): an unknown repo name is refused, a known one is kept.
      const id = tasks.at(-1).id;
      const editBad = run('edit', id, '--json', JSON.stringify({ depends_on: ['repo-c:T-2'] }));
      expect(editBad.status).not.toBe(0);
      expect(editBad.stderr + editBad.stdout).toContain('names unknown repo repo-c (known repos: repo-b)');
      const editOk = run('edit', id, '--json', JSON.stringify({ depends_on: ['repo-b:T-2'] }));
      expect(editOk.status, editOk.stderr + editOk.stdout).toBe(0);
      // Full add (--json) also goes through validate.
      const jsonBad = run('add', '--json', JSON.stringify({ title: 'J', depends_on: ['repo-c:T-3'] }));
      expect(jsonBad.status).not.toBe(0);
      expect(jsonBad.stderr + jsonBad.stdout).toContain('names unknown repo repo-c');
    } finally {
      fs.rmSync(q, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 60000);
});

describe('wired: blockerParts and validate read repos from queue.config.json', () => {
  type Blocker = { type: string; id?: string; text: string };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
    blockerParts: (o: object, tasks: object[], resolved?: string[]) => Blocker[];
    validate: (o: object, existing?: object[], register?: object) => string[];
    resetConfig: () => void;
  };
  const saved = { root: process.env.QUEUE_ROOT, config: process.env.QUEUE_CONFIG };
  const put = (k: 'QUEUE_ROOT' | 'QUEUE_CONFIG', v: string | undefined) => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  beforeAll(() => {
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ repos }));
    put('QUEUE_ROOT', root);
    put('QUEUE_CONFIG', path.join(root, 'queue.config.json'));
    L.resetConfig();
  });
  afterAll(() => {
    put('QUEUE_ROOT', saved.root);
    put('QUEUE_CONFIG', saved.config);
    L.resetConfig();
  });
  const task = (depends_on: string[]) => ({ id: 'A-1', title: 'a', domain: 'a', class: 'K', mission: 'm', status: 'waiting', depends_on });
  const deps = (o: object) => L.blockerParts(o, [o]).filter((b) => b.type === 'depends_on');

  it('blockerParts: waits with the repo and status while not done, nothing once done', () => {
    writeQueue({ tasks: [{ id: 'T-012', status: 'review' }, { id: 'T-013', status: 'done' }] });
    expect(deps(task(['repo-b:T-012'])).map((b) => b.text)).toEqual(['waiting on repo-b:T-012 (review)']);
    expect(deps(task(['repo-b:T-013']))).toEqual([]);
  });
  it('blockerParts: an unknown repo or id waits with its reason, never "met"', () => {
    writeQueue({ tasks: [{ id: 'T-013', status: 'done' }] });
    expect(deps(task(['repo-c:T-013']))[0]?.text).toMatch(/repo-c is not in repos/);
    expect(deps(task(['repo-b:T-999']))[0]?.text).toBe('waiting on repo-b:T-999 (unknown task in repo-b)');
  });
  it('validate (add and edit): refuses an unknown repo name with the known ones, takes a known one', () => {
    expect(L.validate(task(['repo-c:T-1']))).toContain('depends_on repo-c:T-1 names unknown repo repo-c (known repos: repo-b)');
    expect(L.validate(task(['repo-b:T-1']))).toEqual([]);
    expect(L.validate(task(['Repo-B:T-1']))).toContain('depends_on Repo-B:T-1 is not <repo>:<id>');
  });
});

describe('doctor and diagnose: a repo entry is never an unknown dependency', () => {
  it('no depends-on-unknown finding for repo-b:T-1, while a mistyped local id still gets one', () => {
    const up = (id: string, f: Record<string, unknown> = {}) => ({ id, status: 'waiting', title: id, domain: id, class: 'K', ...f });
    const d = parallelDiagnose(
      { tasks: [up('R-1', { status: 'running' }), up('A-1', { depends_on: ['repo-b:T-1', 'A-ZZZ'] })], limits: { maxConcurrent: 6 }, resolved: [] },
      { now: Date.parse('2026-10-10T12:00:00.000Z') },
    ) as { findings: { type: string; id: string; dep?: string }[] };
    const unknown = d.findings.filter((f) => f.type === 'depends-on-unknown' && f.id === 'A-1').map((f) => f.dep);
    expect(unknown).toEqual(['A-ZZZ']);
  });
});
