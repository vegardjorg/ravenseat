// =============================================================
// queueBoardDecideTidy.test.ts (BOARD-DECIDE-TIDY-1): an answer counts as logged when it is given.
//   - queue-board/data/state.mjs earlierDecisionsOf: the answered questions for "Earlier decisions", newest first, with
//     the owner's line; an old queue with logged: false rows reads like any other.
//   - board/decide.js strongSortIds: only a confident proposal for a task without a project is accepted by itself.
//   - cli/decide.mjs prints no "Not in the decision log yet" line; `resolutions --unlogged` and --mark-logged stay.
// The room itself (closed section, pages, search, the auto-accept POST) runs in queueBoardDecideRefresh.test.ts, and one
// page of earlier decisions (earlierBody: hover text, fallbacks, Previous and Next) in queueBoardStatsS1.test.ts (jsdom).
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const decideBoard = readFileSync(join(ORCH, 'queue-board', 'board', 'decide.js'), 'utf8');
const decideCli = readFileSync(join(ORCH, 'cli', 'decide.mjs'), 'utf8');
const ownerCli = readFileSync(join(ORCH, 'cli', 'owner.mjs'), 'utf8');
const fnOf = (src: string, name: string) => new RegExp(`\\r?\\nfunction ${name}\\([\\s\\S]*?\\r?\\n}\\r?\\n`).exec(src)?.[0];

// eslint-disable-next-line no-new-func
const strongSortIds = new Function(`${fnOf(decideBoard, 'strongSortIds')}\nreturn strongSortIds;`)() as (
  rows: unknown,
  can?: (id: string) => boolean,
) => string[];

describe('earlierDecisionsOf', () => {
  it('newest first, answered only, question text in one line, the owner line kept', async () => {
    const { earlierDecisionsOf } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs');
    const queue = {
      question: { 'Q-1': { text: 'Which\n  vendor?' }, 'Q-2': { text: 'Ship it?' } },
      resolutions: {
        'Q-1': { time: '2026-12-01T10:00:00Z', answer: 'B', by: 'owner', owner_said: 'ja, B', logged: true },
        'Q-2': { time: '2026-12-03T10:00:00Z', answer: 'yes', by: 'owner', logged: false },
        'Q-3': { time: '2026-12-04T10:00:00Z', answer: null, by: 'owner' },
        'Q-4': { time: '2026-12-02T10:00:00Z', answer: 'later' },
      },
    };
    const rows = earlierDecisionsOf(queue);
    expect(rows.map((r: any) => r.id)).toEqual(['Q-2', 'Q-4', 'Q-1']);
    expect(rows[2]).toEqual({ id: 'Q-1', at: '2026-12-01T10:00:00Z', question: 'Which vendor?', answer: 'B', by: 'owner', said: 'ja, B' });
    // An old queue's logged: false row is an earlier decision like any other; an archived question has no text.
    expect(rows[0].answer).toBe('yes');
    expect(rows[1].question).toBeNull();
    expect(earlierDecisionsOf({})).toEqual([]);
    expect(earlierDecisionsOf(queue, { max: 1 })).toHaveLength(1);
  });

  it('answers of the same time come in the order of their ids, whatever order the queue has them in', async () => {
    const { earlierDecisionsOf } = await import('../../../../plugin/scripts/orchestrator/queue-board/data/state.mjs');
    const time = '2026-12-01T10:00:00Z';
    const resolutions = { 'Q-3': { time, answer: 'c' }, 'Q-1': { time, answer: 'a' }, 'Q-2': { time, answer: 'b' } };
    expect(earlierDecisionsOf({ resolutions }).map((r: any) => r.id)).toEqual(['Q-1', 'Q-2', 'Q-3']);
  });

  it('the state sends it to the board', () => {
    const state = readFileSync(join(ORCH, 'queue-board', 'data', 'state.mjs'), 'utf8');
    expect(state).toContain('data.earlierDecisions = earlierDecisionsOf(queue);');
  });
});

describe('strongSortIds: what the board accepts by itself', () => {
  const rows = [
    { id: 'A', type: 'move', proposed: 'web' },
    { id: 'B', type: 'disagree', proposed: 'api' },
    { id: 'C', type: 'sort', proposed: 'web' },
    { id: 'D', type: 'sort', proposed: null },
    { id: 'E', type: 'move', proposed: null },
    { id: 'F', type: 'move', proposed: 'web' },
  ];
  it('only a confident proposal for a task without a project; a conflict or a weak one stays for the owner', () => {
    expect(strongSortIds(rows)).toEqual(['A', 'F']);
  });
  it('a row the board cannot change (or already tried) is left alone', () => {
    expect(strongSortIds(rows, (id) => id !== 'A')).toEqual(['F']);
    expect(strongSortIds(null)).toEqual([]);
  });
});

describe('the CLI: no "Not in the decision log yet" for the owner', () => {
  it('decide prints no such line; resolutions --unlogged and --mark-logged still work for old scripts', () => {
    expect(decideCli).not.toContain('Not in the decision log yet');
    expect(ownerCli).toContain("a.includes('--mark-logged')");
    expect(ownerCli).toContain("a.includes('--unlogged')");
  });
});
