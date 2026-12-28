// =============================================================
// missionQueueRun.test.ts: a mission that asks the track to run a queue itself gets one WARNING (TRIAL-IN-TRACK-1).
// Pure logic, no process; `add`, `edit` and the prompt build print it (queueBatch.test.ts).
//
// Locks: (1) "from add to merge" warns, with or without a throwaway project; (2) so does a throwaway project with two or
// more queue commands the push guard refuses a track; (3) a mission that only mentions merge, uses allowed commands, or
// says that the orchestrator runs the round does not.
// =============================================================
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js') as {
  queueRunWarning: (id: string, text: string | null | undefined) => string | null;
};
const warn = (text: string | null | undefined) => MT.queueRunWarning('T-1', text);

describe('queueRunWarning', () => {
  it('warns on a round from add to merge in a throwaway project, and names who must run it', () => {
    const w = warn(
      'Try it in a new throwaway project under C:/work/trials: a small task from add to merge, a review, a fix round, merge. Never print a login.',
    );
    expect(w).toMatch(/^WARNING: T-1: the orchestrator must run the queue round this mission asks for \("from add to merge"\)/);
    expect(w).toContain('also in a throwaway project');
    expect(w).not.toContain('\n');
  });

  it.each([
    ['no throwaway project', 'Run one task from add to merge and time it.'],
    ['a line break inside the phrase', 'Run one task from add\nto merge and time it.'],
    ['command names in code', 'Run a round from `ravenseat init` through `ravenseat merge`.'],
    ['a list item', 'Steps:\n- Run a task from add until merge.\n- The orchestrator reads the report.'],
  ])('warns: %s', (_name, text) => {
    expect(warn(text)).toMatch(/^WARNING: T-1: /);
  });

  it('warns on a throwaway project with refused queue commands, and names them', () => {
    const w = warn('In a scratch project, run `ravenseat init --full`, then `ravenseat fill` and `ravenseat show`.');
    expect(w).toContain('(a throwaway project with ravenseat init, fill)');
  });

  it.each([
    ['only mentions merge', 'Fix the message ravenseat merge prints when the base branch moved. Check it with a unit test.'],
    ['add to merge as a place for code', 'Move the check we add to merge into its own function.'],
    ['a file name', 'Follow the lock from add to merge-track.mjs in the code.'],
    ['refused commands without a throwaway project', 'ravenseat fill and ravenseat merge print the same line twice.'],
    ['a throwaway project with one refused command', 'The guard refused ravenseat init in a throwaway project; correct its text.'],
    ['a throwaway project with allowed commands', 'In a throwaway project, run ravenseat show, ravenseat add and ravenseat gates.'],
    ['the orchestrator runs it', 'The orchestrator runs a task from add to merge in a throwaway project; write the docs from its report.'],
    ['a ban', 'Do not run a task from add to merge.'],
    ['an empty mission', ''],
    ['no mission', null],
  ])('is quiet: %s', (_name, text) => {
    expect(warn(text)).toBeNull();
  });
});
