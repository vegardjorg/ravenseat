// takeoverSmall1.test.ts: FR-194, which notes `handover show` marks (lib/queueHandover.js noteMark, tasksForNotes; pure).
// The real commands (handover show, push-check, takeover) are in queueHandover.test.ts, "TAKEOVER-SMALL-1".
import { describe, expect, it } from 'vitest';

const HO = require('../../../../plugin/scripts/orchestrator/lib/queueHandover.js') as {
  noteMark: (text: string, tasks: unknown) => string;
  tasksForNotes: (folder: string, fsx: { readFileSync: () => string }) => { tasks?: unknown[]; error?: string };
};

describe('handover show: the tasks a note names', () => {
  const tasks = [
    { id: 'A-1', status: 'done' },
    { id: 'B-2', status: 'cancelled' },
    { id: 'C-3', status: 'running' },
    { id: 'docs', status: 'done' },
  ];

  it('all done or cancelled is TASKS DONE, each task once', () => {
    expect(HO.noteMark('A-1 fix round, then B-2. A-1 again', tasks)).toBe(' [TASKS DONE: A-1, B-2 (cancelled)]');
  });

  it('one open task makes the note open, and only the open ones are named', () => {
    expect(HO.noteMark('A-1 waits for C-3', tasks)).toBe(' [open: C-3 (running)]');
  });

  it('done tasks next to an id the queue does not know: the mark names that id, so it does not read as all done', () => {
    expect(HO.noteMark('A-1, then X-9 and FR-7. X-9 again on 2026-12-25', tasks)).toBe(' [TASKS DONE: A-1; not in the queue: X-9, FR-7]');
  });

  it('no mark for an id the queue does not know, a plain word that is also an id, or no tasks', () => {
    expect(HO.noteMark('docs step, FR-9 only', tasks)).toBe('');
    expect(HO.noteMark('A-1', [])).toBe('');
    expect(HO.noteMark('A-1', null)).toBe('');
  });

  it('a missing queue.json is no tasks; one that cannot be read or parsed is an error, never empty', () => {
    const failing = (code: string) => ({
      readFileSync: () => {
        throw Object.assign(new Error(code), { code });
      },
    });
    expect(HO.tasksForNotes('no-such-folder', failing('ENOENT'))).toEqual({ tasks: [] });
    expect(HO.tasksForNotes('no-such-folder', failing('EACCES'))).toEqual({ error: 'queue.json could not be read' });
    expect(HO.tasksForNotes('no-such-folder', { readFileSync: () => '{broken' })).toEqual({ error: 'queue.json could not be read' });
  });
});
