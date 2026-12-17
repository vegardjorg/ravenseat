// =============================================================
// queueBoardFocusGraph.test.ts (UXD-4): the pure parts of the Focus and Dependencies changes, with no DOM.
//   - "How focus works" is closed by default: plan.js stores 'closed' under the key board/views.js reads, before views.js
//     loads, and never overwrites a choice the user made.
//   - The Dependencies graph's warning stripe (graph.js sweepStripe) speaks only when the queue sweep
//     (lib/queueSweep.js sweepFindings) finds a dependency cycle or a deadlock (a task waiting on work that never runs).
// The browser scripts run in a Function with a fake window and storage, so no global is touched. The DOM cases (step
// buttons, area menu, Legend and Display folds, zoom, the question popover, one stripe in view) are in the E2E file
// queueBoardTips.test.ts.
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const CLIENT = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board');
const QS = require('../../../../plugin/scripts/orchestrator/lib/queueSweep.js') as any;
const source = (f: string) => readFileSync(join(CLIENT, f), 'utf8');

/** A Map-backed localStorage. */
function fakeStorage(start: Record<string, string> = {}) {
  const m = new Map(Object.entries(start));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
  };
}

/** Runs a browser script with the given window, localStorage and document; returns the window. */
function run(file: string, storage = fakeStorage()) {
  const win: any = {};
  const doc = { addEventListener() {} };
  new Function('window', 'localStorage', 'document', source(file))(win, storage, doc);
  return win;
}

describe('UXD-4: "How focus works" closed by default', () => {
  const key = /FOCUS_HOW_KEY = '([^']+)'/.exec(source('board/views.js'))?.[1];

  it('plan.js stores closed under the key views.js reads, when nothing is stored yet', () => {
    expect(key).toBeTruthy();
    const storage = fakeStorage();
    run('plan.js', storage);
    expect(storage.getItem(key!)).toBe('closed');
  });

  it('a choice the user made is kept', () => {
    const storage = fakeStorage({ [key!]: 'open' });
    run('plan.js', storage);
    expect(storage.getItem(key!)).toBe('open');
  });
});

describe('UXD-4 (G-10): the graph warning stripe follows the queue sweep', () => {
  const { sweepStripe } = run('graph.js').QueueGraphView;
  const found = (q: any) => QS.sweepFindings(q, { blockerParts: () => [] });
  const cycleQueue = {
    tasks: [
      { id: 'X', status: 'waiting', depends_on: ['Y'] },
      { id: 'Y', status: 'waiting', depends_on: ['X'] },
    ],
  };
  const calmQueue = { tasks: [{ id: 'X', status: 'waiting', depends_on: ['Y'] }, { id: 'Y', status: 'waiting' }] };
  const deadQueue = { tasks: [{ id: 'X', status: 'waiting', depends_on: ['Y'] }, { id: 'Y', status: 'cancelled' }] };

  it('no stripe when the sweep finds no lock, or when the server sends no sweep', () => {
    expect(sweepStripe(found(calmQueue))).toBeNull();
    expect(sweepStripe(undefined)).toBeNull();
    expect(sweepStripe([])).toBeNull();
  });

  it('a stripe for a dependency cycle and for a deadlock, with every finding and its fix in the tooltip', () => {
    const cycle = sweepStripe(found(cycleQueue));
    expect(cycle.text).toMatch(/^Queue locked: 1 dependency cycle\. X -> Y wait on each other/);
    expect(cycle.text.match(/dependency cycle/gi)).toHaveLength(1);
    expect(cycle.title).toContain('Fix: ravenseat edit X');
    const dead = sweepStripe(found(deadQueue));
    expect(dead.text).toContain('1 task that waits on work that never runs. X depends on Y');
    const both = sweepStripe([...found(cycleQueue), ...found(deadQueue)]);
    expect(both.text).toContain('1 dependency cycle and 1 task that waits on work that never runs');
    expect(both.text).toContain('(and 1 more)');
  });

  it('other sweep kinds (a question that holds tasks, a stuck slot) are no lock in the graph', () => {
    expect(sweepStripe([{ kind: 'question-blocks', ids: ['SP-1'], text: 'x', fix: 'y' }])).toBeNull();
    expect(sweepStripe([{ kind: 'no-agent', ids: ['A'], text: 'x', fix: 'y' }])).toBeNull();
  });
});
