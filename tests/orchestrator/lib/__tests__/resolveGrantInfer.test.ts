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

// DECIDE-GRANT-1 (FR-166): a design question whose recommended choice adds a file, with the edit command in if_yes.
const HN = {
  text: 'Which client should the hook libraries default to?',
  recommendation: 'Add hookSurface.js (hookClient accessor)',
  choices: ['Add hookSurface.js (hookClient accessor)', 'Leave the default'],
  if_yes: `Run: ravenseat edit HN-10 --add-files ${FILE} --by owner. A round 2 adds hookClient() there.`,
  track: 'HN-10',
};

describe('questionActions: a grant whose files stand in the if_yes command (DECIDE-GRANT-1)', () => {
  const withYes = (if_yes: string) => QA.effectiveActions({ ...HN, if_yes });

  it('reads the task and exactly the listed files, on the recommended choice only', () => {
    expect(QA.effectiveActions(HN)).toEqual({ [HN.choices[0]]: { task: 'HN-10', addFiles: [FILE] } });
    expect(QA.actionFor(HN, 'Leave the default')).toBeNull();
    expect(QA.grantInfoLine(HN)).toContain(`File grant: ${FILE} to HN-10`);
    expect(withYes('Run `ravenseat edit HN-10 --add-files src/a.js,src/b.js --by owner`; src/c.js stays out.')).toEqual({
      [HN.choices[0]]: { task: 'HN-10', addFiles: ['src/a.js', 'src/b.js'] },
    });
  });

  it('reads nothing when the grant is unclear: no command, no --by owner, two commands, a bad path or a placeholder', () => {
    expect(withYes(`Round 2 changes ${FILE}.`)).toBeNull();
    expect(withYes('Run: ravenseat edit HN-10 --add-files src/a.js')).toBeNull();
    expect(withYes('Run: ravenseat edit HN-10 --add-files src/a.js --by owner, then ravenseat edit X-1 --add-files src/b.js --by owner')).toBeNull();
    expect(withYes('Run: ravenseat edit HN-10 --add-files src/a.js,../b.js --by owner')).toBeNull();
    expect(withYes('Run: ravenseat edit HN-10 --add-files <file> --by owner')).toBeNull();
    expect(withYes('Run: ravenseat edit HN-10 --add-files src/a.js and more work --by owner')).toBeNull();
  });

  it('reads nothing when the recommended choice does not say it adds or grants, or when the text is a grant it cannot read', () => {
    expect(QA.effectiveActions({ ...HN, recommendation: 'Leave the default' })).toBeNull();
    expect(QA.effectiveActions({ ...HN, recommendation: undefined })).toBeNull();
    expect(QA.effectiveActions({ ...HN, text: 'Grant ../x.js to HN-10?' })).toBeNull();
  });

  it('quotes and backticks round the list or a path are not part of the file names', () => {
    const both = { [HN.choices[0]]: { task: 'HN-10', addFiles: ['src/a.js', 'src/b.js'] } };
    expect(withYes('Run: ravenseat edit HN-10 --add-files "src/a.js,src/b.js" --by owner')).toEqual(both);
    expect(withYes("Run: ravenseat edit HN-10 --add-files 'src/a.js', `src/b.js` --by owner")).toEqual(both);
  });

  it('an if_yes on an answered question is no grant the owner approved: ungrantedFiles reads it only while it is open', () => {
    const queue = { tasks: [{ id: 'HN-10', owned_files: [] }], question: { 'HN-10': HN } };
    expect(QA.ungrantedFiles(queue, 'HN-10')).toMatchObject([{ question: 'HN-10', files: [FILE] }]);
    const answered = { ...queue, resolutions: { 'HN-10': { answer: HN.choices[0] } } };
    expect(QA.ungrantedFiles(answered, 'HN-10')).toEqual([]);
    const stored = { ...HN, actions: { [HN.choices[0]]: { task: 'HN-10', addFiles: ['src/a.js'] } } };
    expect(QA.ungrantedFiles({ ...answered, question: { 'HN-10': stored } }, 'HN-10')).toMatchObject([{ files: ['src/a.js'] }]);
  });

  it('stored actions win over the command', () => {
    const actions = { [HN.choices[0]]: { task: 'X-1', addFiles: ['a/b.js'] } };
    expect(QA.effectiveActions({ ...HN, actions })).toBe(actions);
  });

  it('the guard sees the protected file, and the reading of the owner line that names id and file marks it', () => {
    const call = { name: 'decide', args: ['--apply-recommended', '--ids', 'HN-10', '--by', 'owner'] };
    expect(OC.questionGrantFiles(call, ['plugin/scripts/orchestrator/'], (id) => (id.toUpperCase() === 'HN-10' ? HN : null))).toEqual([FILE]);
    expect(OC.questionGrantMarked(call, [FILE], 'Som anbefalt')).toBe(false);
    expect(OC.questionGrantMarked(call, [FILE], 'HN-10: add hooks.mjs, som anbefalt')).toBe(true);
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
