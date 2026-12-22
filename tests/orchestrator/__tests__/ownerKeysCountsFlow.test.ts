// =============================================================
// ownerKeysCountsFlow.test.ts: the owner keys write() keeps from read(), and the queue counts file (OWNER-KEYS-READ-T).
//
// Why: OWNER-KEYS-READ (load review 10.12, 6.3) made cli/context.mjs write() take the owner row keys of queue.json from
// what read() parsed under the lock (keysAtRead, kept only while the file's stat is unchanged) instead of parsing the
// whole file again, and made every write leave <dataFolder>/queue-counts.json (running and review counts, key
// "<mtimeMs>:<size>" of queue.json) for statusline.mjs. That track owned no test. Two quiet ways it can go wrong:
//   - stale kept keys: a write after an outside change of queue.json would compare against the keys of the old file and
//     record an owner row the file already had as new (or, the other way, miss one), so receive and merge would judge
//     owner rows against the wrong log;
//   - a wrong counts key: the status line would show counts of an older queue, or never use the file.
// End to end: context.mjs reads its config and folders at import, and statusline.mjs's trackCount is not exported, so
// both run in a child process against a temporary data folder (one child for context.mjs, two status line runs).
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const OL = require('../../../plugin/scripts/orchestrator/lib/ownerLog.js');

let root = '';
let data = '';
let result: {
  firstLog: number;
  addedLogged: boolean;
  outsideLogged: boolean;
  counts: { key: string; running: number; review: number };
  stat: string;
};

const env = () => {
  const e: Record<string, string | undefined> = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_GIT: root };
  delete e.RAVENSEAT_TRACK;
  return e;
};

// The child: three writes through the real edit()/withLock()/read()/write() of cli/context.mjs.
//   1. a plain edit(): no owner log yet, so it writes the baseline;
//   2. an edit() that adds an owner row (C added_by owner): read() kept the keys, the file is unchanged, the row is new;
//   3. under the lock, read(), then queue.json is changed from outside (B gets added_by owner, so the size differs), then
//      write() of a queue that has the same row: the kept keys no longer stand for the file, so write() parses the
//      file, finds the row there and records nothing for B. With the stale keys it would record B as a new owner row.
const CHILD = (ownerLogLib: string) => `
  const c = await import(${JSON.stringify(pathToFileURL(path.join(ORCH, 'cli', 'context.mjs')).href)});
  const fs = await import('node:fs');
  const { createRequire } = await import('node:module');
  const OL = createRequire(import.meta.url)(${JSON.stringify(ownerLogLib)});
  const logOf = () => OL.load(c.FOLDER).log.entries;
  c.edit((q) => { q.note = 'first'; });
  const firstLog = logOf().length;
  c.edit((q) => { q.tasks.find((o) => o.id === 'C').added_by = 'owner'; });
  const addedLogged = logOf().some((e) => e.task === 'C' && e.kind === 'added' && !e.baseline);
  c.withLock(() => {
    const q = c.read();
    const outside = JSON.parse(fs.readFileSync(c.FILE, 'utf8'));
    outside.tasks.find((o) => o.id === 'B').added_by = 'owner';
    fs.writeFileSync(c.FILE, JSON.stringify(outside) + '\\n');
    q.tasks.find((o) => o.id === 'B').added_by = 'owner';
    c.write(q);
  });
  const outsideLogged = logOf().some((e) => e.task === 'B');
  const counts = JSON.parse(fs.readFileSync(c.COUNTS_FILE, 'utf8'));
  const st = fs.statSync(c.FILE);
  console.log(JSON.stringify({ firstLog, addedLogged, outsideLogged, counts, stat: st.mtimeMs + ':' + st.size }));
`;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-okr-'));
  data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(
    path.join(data, 'queue.json'),
    JSON.stringify({
      version: 1,
      tasks: [
        { id: 'A', status: 'running' },
        { id: 'B', status: 'review' },
        { id: 'C', status: 'waiting' },
        { id: 'D', status: 'done' },
      ],
      // Two open owner questions and a resolved one, so the counts file's `owner` is a real count (general-RV6 M1).
      question: { 'Q-1': { sp: 'First?' }, 'Q-2': { sp: 'Second?' }, 'Q-3': { sp: 'Third?' } },
      resolved: ['Q-3'],
    }) + '\n',
  );
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD(path.join(ORCH, 'lib', 'ownerLog.js'))], {
    encoding: 'utf8',
    env: env(),
    cwd: root,
    timeout: 60_000,
  });
  expect(r.status, r.stderr).toBe(0);
  result = JSON.parse(r.stdout.trim().split('\n').pop() as string);
}, 90_000);

afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe('write() with the owner keys kept from read() (OWNER-KEYS-READ)', () => {
  it('the first write records the baseline (no owner rows yet: an empty log file)', () => {
    expect(result.firstLog).toBe(0);
    expect(fs.existsSync(OL.logFile(data))).toBe(true);
  });

  it('an edit() that adds an owner row records it in the owner log', () => {
    expect(result.addedLogged).toBe(true);
  });

  it('after an outside change of queue.json (another stat) write() parses the file, so a row already there is not new', () => {
    expect(result.outsideLogged).toBe(false);
  });
});

describe('the queue counts file (OWNER-KEYS-READ)', () => {
  it('holds the running, review and open question counts and the key mtimeMs:size of queue.json as the last write left it', () => {
    // cicd-RV78 (KS-S43 W-wiring): `owner` is the open owner question count for `ravenseat status --bar` (Q-3 is resolved).
    expect(result.counts).toEqual({ key: result.stat, running: 1, review: 1, owner: 2 });
  });

  it('statusline.mjs uses it while the key matches, and counts from queue.json when it does not', () => {
    const counts = path.join(data, 'queue-counts.json');
    const line = (cache: string) =>
      execFileSync(process.execPath, [path.join(ORCH, 'statusline.mjs'), '--no-cost'], {
        encoding: 'utf8',
        input: '{}',
        env: { ...env(), QUEUE_STATUSLINE_CACHE: path.join(root, cache) },
        cwd: root,
        timeout: 30_000,
      });
    // Matching key, made-up counts: only the counts file can give them.
    fs.writeFileSync(counts, JSON.stringify({ key: result.stat, running: 7, review: 3 }) + '\n');
    expect(line('cache-1.json')).toContain('tracks 7 (+3 review)');
    // A key of another queue.json: counted from the file (A running, B review).
    fs.writeFileSync(counts, JSON.stringify({ key: '0:0', running: 7, review: 3 }) + '\n');
    expect(line('cache-2.json')).toContain('tracks 1 (+1 review)');
  }, 60_000);
});
