// =============================================================
// resolveGrantInfer.test.ts: RESOLVE-GRANT-APPLY-1 (FR-146), the pure rules. A FILE GRANT question registered without
// --action gets the action its text names (lib/questionActions.js effectiveActions), and the owner-line guard
// (lib/approval/ownerCall.js) judges it as the same protected grant, so a line that does not name the question and the
// file never passes it. No process is started; the CLI runs are in questionActions.test.ts.
// =============================================================
import { describe, it, expect } from 'vitest';

type Act = { task: string; addFiles: string[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QA = require('../../../../plugin/scripts/orchestrator/lib/questionActions.js') as {
  grantChoice: (t: unknown) => boolean;
  grantOfText: (t: unknown) => Act | null;
  effectiveActions: (q: unknown) => Record<string, Act> | null;
  grantWithoutAction: (q: unknown, c: string) => boolean;
  actionFor: (q: unknown, c: string) => Act | null;
  grantInfoLine: (q: unknown) => string | null;
  ungrantedFiles: (queue: unknown, id: string) => { question: string; files: string[] }[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js') as {
  questionGrantFiles: (call: unknown, p: string[], qOf: ((id: string) => unknown) | null) => string[];
  questionGrantMarked: (call: unknown, files: string[], line: string) => boolean;
  questionTaskIds: (id: string, q: unknown) => string[];
};

const FILE = 'plugin/scripts/orchestrator/queue-board/api/hooks.mjs';
const KS = {
  text: `Grant ${FILE} to KS-S57 for the two HOOKS-BOARD-1 security findings?`,
  recommendation: 'Grant the file',
  choices: ['Grant the file', 'Leave as findings'],
  track: 'KS-S57',
};

describe('questionActions: a FILE GRANT without --action', () => {
  it('reads the task and the file from the text on the one granting choice (the FR-146 card)', () => {
    expect(QA.effectiveActions(KS)).toEqual({ 'Grant the file': { task: 'KS-S57', addFiles: [FILE] } });
    expect(QA.actionFor(KS, 'Grant the file')).toEqual({ task: 'KS-S57', addFiles: [FILE] });
    expect(QA.actionFor(KS, 'Leave as findings')).toBeNull();
    expect(QA.grantInfoLine(KS)).toMatch(/File grant: plugin\/scripts\/orchestrator\/queue-board\/api\/hooks\.mjs to KS-S57/);
  });

  it('reads several files, quotes and "and"; stored actions always win', () => {
    expect(QA.grantOfText('Add `src/a.js`, src/b.ts and docs/c.md to OF-1?')).toEqual({ task: 'OF-1', addFiles: ['src/a.js', 'src/b.ts', 'docs/c.md'] });
    expect(QA.grantOfText("Grant src/a.js to OF-1's owned_files?")).toEqual({ task: 'OF-1', addFiles: ['src/a.js'] });
    const stored = { ...KS, actions: { 'Grant the file': { task: 'X-1', addFiles: ['a/b.js'] } } };
    expect(QA.effectiveActions(stored)).toBe(stored.actions);
  });

  it('no grant read: no path in the text, no granting choice, two granting choices, or a bad path', () => {
    expect(QA.effectiveActions({ ...KS, text: 'Grant more time to KS-S57?' })).toBeNull();
    expect(QA.effectiveActions({ ...KS, choices: ['Yes', 'No'] })).toBeNull();
    expect(QA.effectiveActions({ ...KS, choices: ['Grant the file', 'Grant both files'] })).toBeNull();
    expect(QA.effectiveActions({ ...KS, text: 'Grant ../etc/x.js to KS-S57?' })).toBeNull();
    expect(QA.grantChoice('Add a retry')).toBe(false);
    expect(QA.grantChoice('Add the files')).toBe(true);
  });

  it('grantWithoutAction: a grant-shaped pick whose files cannot be read (resolve refuses it); never a plain question', () => {
    expect(QA.grantWithoutAction({ ...KS, text: 'Grant ../x.js to KS-S57?' }, 'Grant the file')).toBe(true);
    expect(QA.grantWithoutAction(KS, 'Grant the file')).toBe(false);
    expect(QA.grantWithoutAction(KS, 'Leave as findings')).toBe(false);
    expect(QA.grantWithoutAction({ ...KS, text: 'Grant more time to KS-S57?' }, 'Grant the file')).toBe(false);
  });

  it('acceptance 3: an answered grant whose file is not owned is still listed as ungranted (ungrantedFiles)', () => {
    const queue = {
      tasks: [{ id: 'KS-S57', owned_files: ['src/a.js'] }],
      question: { 'KS-S57': KS },
      resolutions: { 'KS-S57': { answer: 'Grant the file' } },
    };
    expect(QA.ungrantedFiles(queue, 'KS-S57')).toMatchObject([{ question: 'KS-S57', files: [FILE] }]);
    expect(QA.ungrantedFiles({ ...queue, tasks: [{ id: 'KS-S57', owned_files: [FILE] }] }, 'KS-S57')).toEqual([]);
  });
});

describe('ownerCall: the guard reads the same grant', () => {
  const P = ['plugin/scripts/orchestrator/'];
  const qOf = (id: string) => (id.toUpperCase() === 'KS-S57' ? KS : null);
  const call = { name: 'resolve', args: ['KS-S57', '--choice', '1', '--by', 'owner'] };

  it('questionGrantFiles names the protected file of an actionless grant; questionTaskIds names its task', () => {
    expect(OC.questionGrantFiles(call, P, qOf)).toEqual([FILE]);
    expect(OC.questionTaskIds('KS-S57', KS)).toContain('ks-s57');
  });

  it('acceptance 4: a line that does not name the question and the file does not mark the grant', () => {
    expect(OC.questionGrantMarked(call, [FILE], 'Som anbefalt')).toBe(false);
    expect(OC.questionGrantMarked(call, [FILE], 'KS-S57: grant hooks.mjs, som anbefalt')).toBe(true);
  });
});
