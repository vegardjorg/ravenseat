// =============================================================
// queueBoardDecideChoices.test.ts (UXD-3): the pure parts behind the quieter Decisions room.
//   - queue-board/data/state.mjs: awayView ("N approved ready": only the asks the owner answered "Run it"),
//     questionLinesOf (the why-now and file grant lines of a question) and autoDecidedRows (the pulse's auto-merges and
//     auto-defers for "Decided for you").
//   - "Seen" recorded in decide-seen.json (what the board's decide-seen action runs) hides the stuck card in the inbox
//     the board server and `ravenseat decide` both read (lib/decideSeen.js hideSeen).
// The board itself (every choice as a button, the folded lines, the away pills) is mounted in jsdom in
// queueBoardDecideRefresh.test.ts. No process is started here.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autoDecidedRows, awayView, questionLinesOf } from '../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const DEC = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
const DSEEN = require('../../../../plugin/scripts/orchestrator/lib/decideSeen.js') as any;
const AW = require('../../../../plugin/scripts/orchestrator/lib/awayMode.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

describe('Seen is kept on the server', () => {
  it('a recorded Seen hides the stuck card in the inbox the board and ravenseat decide both read', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'uxd3-seen-'));
    try {
      const box = { stuck: [{ id: 'T-8', title: 'Long run', status: 'running', no_agent_round: { round: 2, reason: 'fix' } }], count: 1 };
      const card = DSEEN.stuckCards(box, DEC)[0];
      expect(card.key).toBe('unstick:T-8');
      expect(DSEEN.markSeen(folder, [{ key: card.key, fp: card.fp }]).ok).toBe(true);
      const after = DSEEN.hideSeen(box, DSEEN.readSeen(folder), DEC);
      expect(after.stuck).toEqual([]);
      expect(DEC.fromInbox(after).map((x: any) => x.key)).not.toContain('unstick:T-8');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('the state parts (queue-board/data/state.mjs)', () => {
  it('awayView counts only the asks answered "Run it" by the owner', () => {
    const rec = { status: 'queued', tool: 'Bash', rule: 'push', command: 'git push origin main', at: '2026-12-17T08:00:00.000Z', question: true };
    const asks = { 'ask-1': rec, 'ask-2': { ...rec } };
    const text = AW.questionFor('ask-1', rec)['ask-1'].text;
    const queue = {
      question: { 'ask-1': { text }, 'ask-2': { text } },
      resolved: ['ask-1', 'ask-2'],
      resolutions: {
        'ask-1': { answer: 'Run it', by: 'owner', time: '2026-12-17T09:00:00.000Z' },
        'ask-2': { answer: 'Leave it', by: 'owner', time: '2026-12-17T09:00:00.000Z' },
      },
    };
    expect(awayView({ on: true, why: 'switch' }, asks, queue)).toEqual({ on: true, why: 'switch', ready: 1 });
    expect(awayView({ on: false }, {}, queue)).toEqual({ on: false, why: null, ready: 0 });
  });

  it('questionLinesOf keeps the why-now and file grant lines that are set', () => {
    const lines = questionLinesOf({
      'Q-1': { text: 'a', why_now: ' Friday ' },
      'Q-2': { text: 'b', actions: { 1: { task: 'EX-1', addFiles: ['src/a.ts'] } } },
      'Q-3': { text: 'c' },
    });
    expect(lines['Q-1']).toEqual({ whyNow: 'Friday', grant: null });
    expect(lines['Q-2'].grant).toMatch(/^File grant: src\/a\.ts to EX-1/);
    expect(lines['Q-3']).toBeUndefined();
  });

  it('autoDecidedRows takes started auto-merges and done auto-defers, newest first', () => {
    const now = Date.parse('2026-12-17T12:00:00.000Z');
    const rows = [
      { time: '2026-12-17T10:00:00.000Z', step: 'merge', task: 'EX-1', kind: 'merge', outcome: 'started' },
      { time: '2026-12-17T11:00:00.000Z', step: 'defer', task: 'EX-2', kind: 'defer', outcome: 'done: 2 items deferred' },
      { time: '2026-12-17T11:30:00.000Z', step: 'defer', task: 'EX-3', kind: 'defer', outcome: 'failed' },
      { time: '2026-12-17T11:40:00.000Z', step: 'merge', task: 'EX-4', kind: 'skip', reason: 'red' },
      { time: '2026-11-01T11:40:00.000Z', step: 'merge', task: 'EX-5', kind: 'merge', outcome: 'started' },
    ];
    const out = autoDecidedRows(rows, { tasks: [{ id: 'EX-1', title: 'One', status: 'done' }] }, { now });
    expect(out.map((r) => [r.id, r.category])).toEqual([
      ['EX-2', 'Auto-defer'],
      ['EX-1', 'Auto-merge'],
    ]);
    expect(out[1].undo_parts.cli).toBe('ravenseat undo EX-1');
    expect(out[0].why).toContain('2 items deferred');
  });
});
