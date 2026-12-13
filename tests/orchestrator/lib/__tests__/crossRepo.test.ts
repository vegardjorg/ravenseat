// =============================================================
// crossRepo.test.ts: depends_on on a task in another repo's queue, `<repo>:<id>` (lib/crossRepo.js, XREPO-DEP-1).
//
// Locks: the entry is met only when the other task is done (also when it is archived as done); not done, unknown id,
// unknown repo name, a missing folder, config or queue file all keep the task waiting with one reason line that names
// the repo and task; add/edit refuses an unknown repo name with the known names; the other repo is never written.
// Real temp folders, no mocks of fs.
// =============================================================
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  parseRepoDep,
  reposOf,
  repoDepErrors,
  repoDepBlocker,
  clearCache,
} from '../../../../plugin/scripts/orchestrator/lib/crossRepo';

let base = '';
let root = '';
let other = '';
const queueFile = () => path.join(other, 'q-data', 'queue.json');
const writeQueue = (q: unknown) => fs.writeFileSync(queueFile(), JSON.stringify(q));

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
});
