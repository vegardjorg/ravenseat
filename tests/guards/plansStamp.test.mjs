// stampOf and NO_STAMP (queue-board/data/plans.mjs, shared with data/state.mjs): the cache key of a file is its time and
// size, `<mtimeMs>:<size>`, so a rewrite in the same millisecond with another length still changes it; a missing or
// unreadable path gives NO_STAMP ('0') and never throws (cicd-RV102, review rest of KS-S50).
//
// A unit check (no process; a throw-away folder). Run: node --test tests/guards/plansStamp.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { NO_STAMP, stampOf } from '../../plugin/scripts/orchestrator/queue-board/data/plans.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plans-stamp-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('NO_STAMP is the string 0, and a missing file gives it without throwing', () => {
  assert.equal(NO_STAMP, '0');
  assert.equal(stampOf(path.join(dir, 'missing.json')), NO_STAMP);
  assert.equal(stampOf(''), NO_STAMP);
});

test('a file stamps as <mtimeMs>:<size>', () => {
  const f = path.join(dir, 'plans.json');
  fs.writeFileSync(f, '{"a":1}');
  const st = fs.statSync(f);
  assert.equal(stampOf(f), `${st.mtimeMs}:${st.size}`);
  assert.match(stampOf(f), /^\d+(\.\d+)?:7$/);
});

test('the same time with another size is another stamp', () => {
  const f = path.join(dir, 'queue.json');
  const when = new Date('2026-12-18T10:00:00Z');
  fs.writeFileSync(f, 'abc');
  fs.utimesSync(f, when, when);
  const first = stampOf(f);
  fs.writeFileSync(f, 'abcd');
  fs.utimesSync(f, when, when);
  const second = stampOf(f);
  assert.equal(first.split(':')[0], second.split(':')[0], 'the time is the same');
  assert.notEqual(first, second);
});
