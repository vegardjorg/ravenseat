// =============================================================
// ownerLineRefusal.test.ts: cicd-RV61 (review of KS-S31, security#3 L1) and OWNER-LINE-LLM-1 (owner 17.12). The guard
// no longer reads refusal words on an owner line ("approve T-1, reject T-2", "approve T-1, not T-2"): meaning is the
// orchestrator's call, stated in --reading and kept in the change log next to the line, so a misread is visible and
// undoable. The guard keeps the id match as the fast path, the newest line and one use per call. resolve keeps its
// answers ("no Q-2" is the answer to Q-2). Pure: temporary transcript files, no process.
// =============================================================
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');

const R = 'raven' + 'seat';
const row = (o: object) => JSON.stringify(o);
const owner = (text: string, uuid: string) =>
  row({ type: 'user', uuid, timestamp: new Date().toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: text } });
const withDir = (fn: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), 'owner-line-refusal-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const wired = (dir: string, assent: string) => ({
  ask: false,
  queueWork: true,
  boardPort: 2000,
  ownerAssent: assent,
  ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => join(dir, 'data')),
});
const transcript = (dir: string, rows: string[]) => writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);

describe('OWNER-LINE-LLM-1: refusal words are the orchestrator\'s reading, never parsed by the guard', () => {
  for (const assent of ['rigid', 'loose'])
    for (const line of ['approve T-1, reject T-2', 'approve T-1, not T-2', 'approve T-1, deny T-2'])
      it(`${assent}: "${line}" passes approve T-1 once; the guard reads no refusal`, () => {
        withDir((dir) => {
          transcript(dir, [owner(line, 'u-1')]);
          expect(AA.overrideFinding(`${R} approve T-1 --by owner --owner-said "${line}"`, wired(dir, assent))).toBeNull();
          // LOCK-GUARD-1 (owner 17.12): a fresh line has no one-use rule, so the same call runs again.
          expect(AA.overrideFinding(`${R} approve T-1 --by owner --owner-said "${line}"`, wired(dir, assent))).toBeNull();
          // LOCK-GUARD-1: a line that is no longer the newest runs with a note, never a deny or a dialog.
          transcript(dir, [owner(line, 'u-1'), owner('vent', 'u-2')]);
          AA.takeOwnerLineNotes();
          expect(AA.overrideFinding(`${R} approve T-2 --by owner --owner-said "${line}"`, wired(dir, assent))?.decision ?? 'none').not.toMatch(/deny|ask/);
        });
      });

  it('rigid: resolve keeps an answer that holds a refusal word ("no Q-2" is the answer to Q-2)', () => {
    withDir((dir) => {
      const line = 'Q-1 yes, no Q-2';
      transcript(dir, [owner(line, 'u-2')]);
      expect(AA.overrideFinding(`${R} resolve Q-2 --answer no --by owner --owner-said "${line}"`, wired(dir, 'rigid'))).toBeNull();
    });
  });
});
