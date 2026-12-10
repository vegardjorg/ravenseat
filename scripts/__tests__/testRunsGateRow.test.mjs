// =============================================================
// testRunsGateRow.test.mjs: the gate note of the local test run log (scripts/test-runs.mjs gateRowNote, QUICK-FAIL,
// FR-26). Under a gate command (RAVENSEAT_GATE_ROW_OUT, set by gates.mjs) appendRun notes the log's path and the exact
// line it wrote, so gates.mjs can add the run's failing test files to that row; without it nothing is noted, and a note
// that cannot be written never fails the row.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendRun, gateRowNote } from '../test-runs.mjs';

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-test-runs-gate-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('gateRowNote', () => {
  it('under a gate: the log path and the exact line, one JSON line per row', () => {
    const out = path.join(root, 'note.jsonl');
    const env = { RAVENSEAT_GATE_ROW_OUT: out };
    expect(appendRun({ time: 't1', via: 'test:changed', exit: 1, tests: null }, { root, env })).toBe(true);
    const log = path.join(root, 'scripts/.queue', 'test-runs.jsonl');
    const notes = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(notes).toEqual([{ file: path.resolve(log), line: '{"time":"t1","via":"test:changed","exit":1}' }]);
    expect(fs.readFileSync(log, 'utf8')).toBe(`${notes[0].line}\n`);
  });

  it('no gate: nothing noted; an unwritable note gives false and the row is still written', () => {
    expect(gateRowNote(path.join(root, 'log.jsonl'), { a: 1 }, {})).toBe(false);
    const blocker = path.join(root, 'blocker');
    fs.writeFileSync(blocker, 'x');
    const env = { RAVENSEAT_GATE_ROW_OUT: path.join(blocker, 'note.jsonl') };
    expect(appendRun({ time: 't2' }, { root, env })).toBe(true);
    expect(fs.readFileSync(path.join(root, 'scripts/.queue', 'test-runs.jsonl'), 'utf8')).toBe('{"time":"t2"}\n');
  });
});
