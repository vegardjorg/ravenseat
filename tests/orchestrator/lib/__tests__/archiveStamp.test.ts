// =============================================================
// archiveStamp.test.ts: the caches that read the queue's archive see a changed month file (ARCHIVE-STAMP-1;
// lib/queueArchive.js cacheStamp). queue-archive.json is a fixed marker after the split into month files, so a month
// file that is repaired, deleted or damaged while queue.json stays the same must change every key by itself, and a
// month folder that cannot be listed is never served as fresh.
// The demo offer's count (queue-board.mjs) is tested on a running board in queueBoardNoQueueFile.test.ts.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { statisticsData } from '../../../../plugin/scripts/orchestrator/queue-board/data/statistics.mjs';
import { plansData } from '../../../../plugin/scripts/orchestrator/queue-board/data/plans.mjs';
import { viewRoutes } from '../../../../plugin/scripts/orchestrator/queue-board/api/views.mjs';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QA = require('../../../../plugin/scripts/orchestrator/lib/queueArchive.js') as any;
const X = require('../../../../plugin/scripts/orchestrator/lib/crossRepo.js') as any;
const SF = require('../../../../plugin/scripts/orchestrator/lib/stateFile.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

let dir = '';
const before = process.env.QUEUE_CONFIG;
const NOW = Math.floor(Date.now() / 600_000) * 600_000;
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const done = (id: string) => ({
  id, title: id, class: 'K', status: 'done', domain: 'd', mission: 'm', content_min: 30, owned_files: ['a.js'],
  added_at: ago(4), started: ago(3), done: ago(2), archived_at: ago(1),
});
const at = (...names: string[]) => path.join(dir, ...names);
const month = (name: string, ids: string[]) => fs.writeFileSync(at('queue-archive', name), JSON.stringify({ version: 1, tasks: ids.map(done) }));
/** The month folder replaced by a file with its name: it is there, and it cannot be listed. */
function unlistable() {
  fs.rmSync(at('queue-archive'), { recursive: true, force: true });
  fs.writeFileSync(at('queue-archive'), 'not a folder');
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-stamp-'));
  fs.writeFileSync(at('queue.config.json'), JSON.stringify({ dataFolder: '.', board: { timeline: true } }));
  SF.writeState(at('queue.json'), JSON.stringify({ version: 1, limits: { maxConcurrent: 3 }, resolved: [], projects: {}, tasks: [] }));
  fs.writeFileSync(at('times.jsonl'), '');
  fs.writeFileSync(at('plans.json'), JSON.stringify({ entries: [] }));
  fs.writeFileSync(at('queue-archive.json'), JSON.stringify({ version: 2, layout: 'months' }));
  fs.mkdirSync(at('queue-archive'));
  month('2026-11.json', ['A-1']);
  month('2026-12.json', ['B-1']);
  process.env.QUEUE_CONFIG = at('queue.config.json');
});
afterEach(() => {
  if (before === undefined) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = before;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Each way a month file changes while queue.json and the marker stay the same. */
const CHANGES: [string, () => void][] = [
  ['repaired', () => month('2026-11.json', ['A-1', 'A-2'])],
  ['deleted', () => fs.rmSync(at('queue-archive', '2026-12.json'))],
  ['damaged', () => fs.writeFileSync(at('queue-archive', '2026-11.json'), '{ broken')],
];

const statistics = () =>
  statisticsData({
    ROOT: dir, MAIN_TREE: dir, FOLDER: dir, REAL: { FOLDER: dir }, FILE: at('queue.json'), PLAN_FILE: at('plans.json'),
    TIME_LOG: at('times.jsonl'), revertedNow: () => new Set(), STAT_WORKER: false,
    CLOCK: { now: () => NOW, later: () => () => {} },
  } as any) as any;

/** The caches: each gives a function whose answer is the same (toBe) as long as the cache is used. */
const CACHES: [string, () => () => unknown][] = [
  ['statistics', () => {
    const st = statistics();
    return () => st.statistics(14);
  }],
  ['timeline', () => {
    const st = statistics();
    return () => st.schedulePart('bars').data;
  }],
  ['plans', () => {
    const p = plansData({ FEATURES: { plans: true }, SOURCE_ROOT: dir, PLAN_FILE: at('plans.json'), FILE: at('queue.json'), FOLDER: dir, demoOn: true, now: () => NOW } as any) as any;
    return () => p.plans();
  }],
  ['since you left', () => {
    let built = 0;
    let last: any = null;
    const routes = viewRoutes({
      FILE: at('queue.json'), FOLDER: dir, TIME_LOG: at('times.jsonl'), now: () => NOW, state: () => ({ version: 'v1' }),
      sinceData: () => ({ n: ++built }), json: (_r: unknown, _s: number, body: unknown) => (last = body),
    } as any) as any;
    return () => {
      routes.getSince({}, {}, new URL('http://x/api/since'));
      return last.n;
    };
  }],
  ["another repo's queue", () => {
    X.clearCache();
    return () => X.readOtherQueue(dir, { now: NOW });
  }],
];

describe.each(CACHES)('the %s cache', (_name, make) => {
  it.each(CHANGES)('is built again when a month file is %s, and kept while nothing changes', (_what, change) => {
    const ask = make();
    const first = ask();
    expect(ask()).toBe(first);
    change();
    const next = ask();
    expect(next).not.toBe(first);
    expect(ask()).toBe(next);
  });

  it('a month folder that cannot be listed is never served as fresh', () => {
    const ask = make();
    ask();
    unlistable();
    const first = ask();
    expect(ask()).not.toBe(first);
  });
});

describe('cacheStamp', () => {
  it('is one short text whatever the number of months, and the same while no file changes', () => {
    const s = QA.cacheStamp(dir);
    expect(QA.cacheStamp(dir)).toBe(s);
    for (let y = 2000; y < 2020; y += 1) month(`${y}-01.json`, []);
    expect(QA.cacheStamp(dir)).not.toBe(s);
    expect(QA.cacheStamp(dir)).toHaveLength(s.length);
  });

  it('never reads a file: one listing, and one stat per archive file', () => {
    const calls: string[] = [];
    const seen = (name: 'readdirSync' | 'statSync') => (f: string) => {
      calls.push(name);
      return fs[name](f);
    };
    expect(QA.cacheStamp(dir, { fsImpl: { readdirSync: seen('readdirSync'), statSync: seen('statSync') } })).toBe(QA.cacheStamp(dir));
    expect(calls).toEqual(['readdirSync', 'statSync', 'statSync', 'statSync']);
  });

  it('no archive at all has a stamp that stays', () => {
    const empty = at('empty');
    fs.mkdirSync(empty);
    expect(QA.cacheStamp(empty)).toBe(QA.cacheStamp(empty));
  });

  it.each(['readdirSync', 'statSync'])('a %s that is refused gives a new stamp each time', (name) => {
    const refused = { ...fs, [name]: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } };
    expect(QA.cacheStamp(dir, { fsImpl: refused })).not.toBe(QA.cacheStamp(dir, { fsImpl: refused }));
  });
});
