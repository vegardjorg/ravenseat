// =============================================================
// queueTaskTrailer.test.ts (GITFLOW-1): the "Queue-Task: <id>" trailer rules, pure (no repo, no process).
//
// Locks: the writer (lib/pushBatch.js withTaskTrailer: once, in the closing trailer block, the subject untouched, on
// the message merge-track.mjs writes) and the reader (taskIdFromTrailer, taskIdFromCommit: the trailer first, then the
// old merge subject on a two-parent commit). The equality with logic/commits.js is in pushBatch.test.ts; the same
// rules against a temporary repo (git's own trailer parser, merge, revert) are at the end of pushBatch.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');

describe('withTaskTrailer (the merge message)', () => {
  it('adds the trailer after a blank line and keeps the subject', () => {
    const subject = BM.messageFor({ branch: 'queue/A-1' }, { into: 'develop', config: {} });
    const m = PB.withTaskTrailer(subject, 'A-1');
    expect(m.split('\n')[0]).toBe("Merge branch 'queue/A-1' into develop");
    expect(m).toBe(`${subject}\n\nQueue-Task: A-1`);
  });
  it('joins an existing trailer block (Refs, commits.trailers) instead of opening a new one', () => {
    const subject = BM.messageFor({ branch: 'queue/A-1' }, { into: 'main', config: { commits: { trailers: ['Signed-off-by: A <a@b.invalid>'] } } });
    const m = PB.withTaskTrailer(subject, 'A-1');
    expect(m).toBe("Merge branch 'queue/A-1'\n\nSigned-off-by: A <a@b.invalid>\nQueue-Task: A-1");
    expect(PB.withTaskTrailer("Merge branch 'queue/A-1'\n\nRefs: #12", 'A-1')).toBe("Merge branch 'queue/A-1'\n\nRefs: #12\nQueue-Task: A-1");
  });
  it('once: a message that has it already is unchanged; no id or an unsafe id adds nothing', () => {
    expect(PB.withTaskTrailer("Merge branch 'queue/A-1'\n\nQueue-Task: A-1\n", 'A-1')).toBe("Merge branch 'queue/A-1'\n\nQueue-Task: A-1");
    expect(PB.withTaskTrailer('subject', null)).toBe('subject');
    expect(PB.withTaskTrailer('subject', 'bad id')).toBe('subject');
    expect(PB.withTaskTrailer('subject', "it's")).toBe('subject');
  });
  it('what it writes, the reader reads back', () => {
    const m = PB.withTaskTrailer('feat: a reworded subject', 'B-2');
    expect(PB.taskIdFromCommit({ subject: 'feat: a reworded subject', body: m, parents: ['p'] }, 'queue/')).toBe('B-2');
  });
});

describe('taskIdFromCommit (the reader)', () => {
  it('the trailer value from git (first of several) wins over the subject, on any number of parents', () => {
    expect(PB.taskIdFromCommit({ subject: 'feat: x', parents: ['p'], trailer: 'S-1' }, 'queue/')).toBe('S-1');
    expect(PB.taskIdFromCommit({ subject: 'feat: x', parents: ['p'], trailer: 'S-1,S-2' }, 'queue/')).toBe('S-1');
    expect(PB.taskIdFromCommit({ subject: "Merge branch 'queue/OLD-1'", parents: ['p', 'q'], trailer: 'NEW-1' }, 'queue/')).toBe('NEW-1');
  });
  it('an old merge without the trailer: the subject on a two-parent commit, never on one parent', () => {
    expect(PB.taskIdFromCommit({ subject: "Merge branch 'queue/O-1' into develop", parents: ['p', 'q'], trailer: '' }, 'queue/')).toBe('O-1');
    expect(PB.taskIdFromCommit({ subject: "Merge branch 'queue/O-1'", parents: ['p'] }, 'queue/')).toBeNull();
    expect(PB.taskIdFromCommit({ subject: 'fix: by hand', parents: ['p'], trailer: '' }, 'queue/')).toBeNull();
  });
  it('from the body: only the closing paragraph, never the subject or a paragraph in between', () => {
    expect(PB.taskIdFromTrailer(undefined, 'feat: x\n\nbody\n\nSigned-off-by: a <a@b>\nQueue-Task: E-5')).toBe('E-5');
    expect(PB.taskIdFromTrailer(undefined, 'Queue-Task: F-6')).toBeNull();
    expect(PB.taskIdFromTrailer(undefined, 'feat: x\n\nQueue-Task: G-7\n\nmore text')).toBeNull();
    expect(PB.taskIdFromTrailer(undefined, 'feat: x\r\n\r\nqueue-task:  H-8  ')).toBe('H-8');
    expect(PB.taskIdFromTrailer(undefined, '')).toBeNull();
  });
});
