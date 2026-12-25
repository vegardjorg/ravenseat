// =============================================================
// questionActions.test.ts: an owner answer to an ownership question applies the owned_files change itself (OWN-APPLY).
//
// The pure rules (lib/questionActions.js: parse, validate, apply) and queue.mjs against a copy of the queue in a
// temporary folder (QUEUE_FOLDER, cwd outside any git tree), never the real one: resolve --choice --by owner applies
// the picked option's action in the same command; an option without an action, a non-owner answer and a question
// that was already answered change nothing; question --action is refused on an answered question.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { cleanEnvNoGit, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const QA = require('../../../../plugin/scripts/orchestrator/lib/questionActions.js') as {
  parseActionArg: (s: string) => { choice?: string; task?: string; addFiles?: string[]; error?: string };
  actionsError: (a: unknown, choices: string[], o?: { taskIds?: string[] | null }) => string[];
  actionFor: (q: unknown, choice: string) => { task: string; addFiles: string[] } | null;
  actionText: (a: unknown) => string;
  filesQuestionCommand: (id: string, files: string[], o?: { cli?: string }) => string;
  applyAction: (queue: Queue, act: { task: string; addFiles: string[] }, o?: Record<string, unknown>) => {
    error: string | null;
    add: string[];
    refused: { path: string; reason: string }[];
  };
  ungrantedFiles: (queue: unknown, id: string) => { question: string; answered: boolean; choice: string | null; option: number; files: string[] }[];
  answerRefusal: (id: string, pending: unknown[], o?: { cli?: string }) => string | null;
  grantOfText: (text: unknown) => { task: string; addFiles: string[] } | null;
  grantChoice: (text: unknown) => boolean;
  effectiveActions: (q: unknown) => Record<string, { task: string; addFiles: string[] }> | null;
  ACTION_MAX_FILES: number;
};

// GRANT-AUTO-3: a pure file question in another category went to the owner as a product or architecture choice.
it('the mission brief tells a track to ask for refused files in the category technical, with an action', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { missionAddendum } = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/mission.js') as { missionAddendum: () => { template: { GUARDS: string } } };
  const text = missionAddendum().template.GUARDS.replace(/\s+/g, ' ');
  expect(text).toContain('Need a file: `--add-files` first, ask only for the refused (`--category technical --action`).');
});

// KS-S61 (review of RESOLVE-GRANT-APPLY-1, reviewer-tests L2): the FILE GRANT text and choice patterns (GRANT_TEXT,
// GRANT_CHOICE in lib/questionActions.js) on the shapes their branches name, pure.
describe('grantOfText and grantChoice: the edges of the FILE GRANT patterns', () => {
  it('a possessive task id, a sentence-final period and an upper-case verb still read the task and the file', () => {
    expect(QA.grantOfText("Grant src/a.js to KS-1's fix round?")).toEqual({ task: 'KS-1', addFiles: ['src/a.js'] });
    expect(QA.grantOfText('Grant src/a.js to KS-1’s track?')).toEqual({ task: 'KS-1', addFiles: ['src/a.js'] });
    expect(QA.grantOfText('Grant src/a.js to KS-1.')).toEqual({ task: 'KS-1', addFiles: ['src/a.js'] });
    expect(QA.grantOfText('Grant src/a.js to KS-1. Then it can fix both.')).toEqual({ task: 'KS-1', addFiles: ['src/a.js'] });
    expect(QA.grantOfText('ADD src/a.js and lib/b.ts TO KS-1?')).toEqual({ task: 'KS-1', addFiles: ['src/a.js', 'lib/b.ts'] });
    // A dot inside the id is part of it (KS-1.2), not the end of the sentence.
    expect(QA.grantOfText('Grant src/a.js to KS-1.2?')).toEqual({ task: 'KS-1.2', addFiles: ['src/a.js'] });
  });

  it(`at most ACTION_MAX_FILES files: one more reads as no grant (fail closed), and a bad path anywhere too`, () => {
    const files = (n: number) => Array.from({ length: n }, (_, i) => `src/f${i}.js`);
    expect(QA.grantOfText(`Grant ${files(QA.ACTION_MAX_FILES).join(', ')} to KS-1?`)?.addFiles).toHaveLength(QA.ACTION_MAX_FILES);
    expect(QA.grantOfText(`Grant ${files(QA.ACTION_MAX_FILES + 1).join(', ')} to KS-1?`)).toBeNull();
    expect(QA.grantOfText('Grant src/a.js and ../b.js to KS-1?')).toBeNull();
    expect(QA.grantOfText('Grant access to KS-1?')).toBeNull(); // no word that looks like a path
  });

  it('grantChoice: Grant, Add the files, Add both files, ADD 2 PROTECTED PATHS; not Add a test or Leave as findings', () => {
    for (const c of ['Grant the file', 'grant', 'Add the files', 'Add both files', 'ADD 2 PROTECTED PATHS', 'add all paths'])
      expect(QA.grantChoice(c), c).toBe(true);
    for (const c of ['Add a test', 'Leave as findings', 'Granted already', '', null]) expect(QA.grantChoice(c), String(c)).toBe(false);
  });

  it('effectiveActions: stored actions win; two granting choices read as none (no guess)', () => {
    const stored = { 'Grant the file': { task: 'KS-2', addFiles: ['x/y.js'] } };
    expect(QA.effectiveActions({ text: 'Grant src/a.js to KS-1?', choices: ['Grant the file', 'No'], actions: stored })).toBe(stored);
    expect(QA.effectiveActions({ text: 'Grant src/a.js to KS-1?', choices: ['Grant the file', 'Grant it later'] })).toBeNull();
    expect(QA.effectiveActions({ text: 'Grant src/a.js to KS-1?', choices: ['Grant the file', 'No'] })).toEqual({
      'Grant the file': { task: 'KS-1', addFiles: ['src/a.js'] },
    });
  });
});

// FR-63: resume --answer refuses while an answered question that grants files to the task has not put them in owned_files.
describe('ungrantedFiles and answerRefusal (FR-63)', () => {
  const question = {
    'Q-OF1-FILES': {
      text: 'Add them?',
      choices: ['Add both files', 'Keep as is'],
      actions: { 'Add both files': { task: 'OF-1', addFiles: ['src/b.js', 'src/d.js'] } },
    },
    'Q-OTHER': { text: 'Other?', choices: ['Yes'], actions: { Yes: { task: 'OF-2', addFiles: ['src/z.js'] } } },
  };
  const queueWith = (owned: string[], answer: string | null) => ({
    tasks: [{ id: 'OF-1', status: 'review', owned_files: owned }],
    question,
    resolutions: answer == null ? {} : { 'Q-OF1-FILES': { answer } },
  });

  it('a yes whose files are not owned yet is pending, with only the missing files', () => {
    const p = QA.ungrantedFiles(queueWith(['src/a.js', 'src/b.js'], 'Add both files (note: ok)'), 'OF-1');
    expect(p).toEqual([{ question: 'Q-OF1-FILES', answered: true, choice: 'Add both files', option: 1, files: ['src/d.js'] }]);
    const line = QA.answerRefusal('OF-1', p, { cli: 'rs' }) ?? '';
    expect(line).toMatch(/OF-1: resume --answer refused/);
    expect(line).toContain('rs edit OF-1 --add-files src/d.js --by owner');
  });

  it('an open file question is listed but never refuses; beside it an answered grant still does, alone (FRIC-CARDS-1)', () => {
    const p = QA.ungrantedFiles(queueWith(['src/a.js'], null), 'OF-1');
    expect(p).toEqual([{ question: 'Q-OF1-FILES', answered: false, choice: null, option: 1, files: ['src/b.js', 'src/d.js'] }]);
    expect(QA.answerRefusal('OF-1', p, { cli: 'rs' })).toBeNull();

    const both = queueWith(['src/a.js'], 'Add both files');
    const open = { text: 'More?', choices: ['Add it', 'No'], actions: { 'Add it': { task: 'OF-1', addFiles: ['src/open.js'] } } };
    const line = QA.answerRefusal('OF-1', QA.ungrantedFiles({ ...both, question: { ...both.question, 'Q-OPEN': open } }, 'OF-1'), { cli: 'rs' });
    expect(line).toContain('rs edit OF-1 --add-files src/b.js,src/d.js --by owner');
    expect(line).not.toContain('Q-OPEN');
  });

  it('nothing pending: files already owned, a no, another task, or no question', () => {
    expect(QA.ungrantedFiles(queueWith(['src/b.js', 'src/d.js'], 'Add both files'), 'OF-1')).toEqual([]);
    expect(QA.ungrantedFiles(queueWith([], 'Keep as is'), 'OF-1')).toEqual([]);
    expect(QA.ungrantedFiles(queueWith([], 'Add both files'), 'OF-3')).toEqual([]);
    expect(QA.ungrantedFiles({ tasks: [] }, 'OF-1')).toEqual([]);
    expect(QA.answerRefusal('OF-1', [])).toBeNull();
  });
});

type Task = { id: string; status: string; owned_files?: string[]; remarks?: string[]; class?: string; title?: string };
type Queue = {
  tasks: Task[];
  resolved?: string[];
  question?: Record<string, Record<string, unknown>>;
  resolutions?: Record<string, { answer: string | null }>;
  changelog?: { action: string }[];
  limits?: Record<string, unknown>;
  next_migr?: number;
};

const CHOICES = ['Add both files', 'Keep as is'];
const ACTIONS = { 'Add both files': { task: 'OF-1', addFiles: ['src/b.js', 'src/d.js'] } };
const card = (extra: Record<string, unknown> = {}) => ({
  type: 'question',
  text: 'OF-1 needs two files it does not own. Add them?',
  category: 'technical',
  context: 'The branch changes src/b.js and src/d.js.',
  if_yes: 'OF-1 owns them and merges.',
  if_no: 'The merge stops on them.',
  recommendation: 'Add both files',
  choices: CHOICES,
  added_at: '2026-12-10T00:00:00.000Z',
  ...extra,
});
const baseQueue = (): Queue => ({
  tasks: [
    { id: 'OF-1', status: 'running', class: 'K', title: 'x', owned_files: ['src/a.js'] },
    { id: 'OTHER', status: 'running', class: 'K', title: 'y', owned_files: ['src/c.js'] },
  ],
  resolved: [],
  question: { 'Q-OF1-FILES': card({ actions: ACTIONS }) },
  limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 },
  next_migr: 100,
});

describe('questionActions: the pure rules', () => {
  it('parses --action "<n|text>=<task>:a,b"', () => {
    expect(QA.parseActionArg('1=OF-1:src/b.js,src/d.js')).toEqual({ choice: '1', task: 'OF-1', addFiles: ['src/b.js', 'src/d.js'] });
    expect(QA.parseActionArg('OF-1:src/b.js').error).toMatch(/missing "="/);
    expect(QA.parseActionArg('1=src/b.js').error).toMatch(/<task>:/);
  });

  it('validates the actions against the choices and the tasks', () => {
    expect(QA.actionsError(ACTIONS, CHOICES, { taskIds: ['OF-1'] })).toEqual([]);
    expect(QA.actionsError(ACTIONS, CHOICES, { taskIds: ['X'] })[0]).toMatch(/unknown task OF-1/);
    expect(QA.actionsError({ Other: ACTIONS['Add both files'] }, CHOICES)[0]).toMatch(/not one of the choices/);
    expect(QA.actionsError({ 'Add both files': { task: 'OF-1', addFiles: ['../x'] } }, CHOICES)[0]).toMatch(/climbs out/);
    expect(QA.actionsError(ACTIONS, [])[0]).toMatch(/need choices/);
  });

  it('actionFor finds only the picked option; actionText reads "adds 2 files to OF-1"', () => {
    const q = card({ actions: ACTIONS });
    expect(QA.actionFor(q, 'Add both files')).toEqual(ACTIONS['Add both files']);
    expect(QA.actionFor(q, 'Keep as is')).toBeNull();
    expect(QA.actionText(ACTIONS['Add both files'])).toBe('adds 2 files to OF-1');
  });

  it('applyAction appends, never replaces, and refuses a hotspot and another task\'s file', () => {
    const queue = baseQueue();
    const r = QA.applyAction(queue, { task: 'OF-1', addFiles: ['src/b.js', 'src/c.js', 'nav.js', 'src/a.js'] }, {
      isHotspot: (p: string) => p === 'nav.js',
    });
    expect(r.error).toBeNull();
    expect(r.add).toEqual(['src/b.js']);
    expect(r.refused.map((x) => x.path)).toEqual(['src/c.js', 'nav.js']);
    expect(queue.tasks[0].owned_files).toEqual(['src/a.js', 'src/b.js']);
  });
});

// GRANT-AUTO-3: a track's file grant goes through the grant rules before the owner is asked.
describe('settleGrants: only the files the rules do not grant reach the owner', () => {
  type Settled = { granted: { task: string; add: string[]; auto: { path: string; reason: string }[] }[]; dropped: string[] };
  const { settleGrants, settledLines } = QA as unknown as {
    settleGrants: (q: Queue, ids: string[], o: Record<string, unknown>) => Settled;
    settledLines: (s: Settled) => string[];
  };
  // An addFilesPlan answer: src/b.js is a review-grant, src/free.js a plain one, the rest is asked or refused.
  const plan = (o: Task, files: string[]) => {
    const already = files.filter((p) => o.owned_files?.includes(p));
    const add = files.filter((p) => !already.includes(p) && ['src/b.js', 'src/free.js'].includes(p));
    return { error: null, add, already, granted: add.filter((p) => p === 'src/b.js').map((p) => ({ path: p, reason: 'review-grant: a guard' })) };
  };
  const QID = 'Q-OF1-FILES';
  const withFiles = (addFiles: string[], extra: Record<string, unknown> = {}) => ({
    ...baseQueue(),
    question: { [QID]: card({ actions: { 'Add both files': { task: 'OF-1', addFiles } }, ...extra }) },
  });
  const decide = () => ({ decision: 'grant' });
  const settle = (queue: Queue, o: Record<string, unknown> = {}) => settleGrants(queue, [QID], { taskIds: ['OF-1'], decide, plan, now: '2026-12-22T00:00:00.000Z', ...o });

  it('acceptance 5: a pure file question keeps only the asked and refused files, and the granted ones are recorded', () => {
    const queue = withFiles(['src/b.js', 'src/free.js', 'src/d.js', 'src/c.js']);
    const r = settle(queue);
    expect(r).toEqual({ granted: [{ task: 'OF-1', add: ['src/b.js', 'src/free.js'], auto: [{ path: 'src/b.js', reason: 'review-grant: a guard' }] }], dropped: [] });
    expect(queue.question?.[QID].actions).toEqual({ 'Add both files': { task: 'OF-1', addFiles: ['src/d.js', 'src/c.js'] } });
    expect(queue.question?.[QID].context).toMatch(/Granted by the rules already, not part of this question: src\/b\.js, src\/free\.js\.$/);
    expect(queue.tasks[0].owned_files).toEqual(['src/a.js', 'src/b.js', 'src/free.js']);
    expect(queue.tasks[0].remarks).toEqual([
      expect.stringMatching(/^2026-12-22T00:00:00\.000Z files added during the track: src\/b\.js, src\/free\.js/),
      expect.stringMatching(/files auto-granted \(during the track, by auto-grant\): src\/b\.js \[review-grant: a guard\]/),
    ]);
  });

  // The real add plan and the real grant rules: none of these paths is protected, so the add alone would take each one.
  it.each(['config/secrets.yml', 'config/credentials.yml', 'config/settings.json', 'config/settings.local.json', 'tools/hooks.json'])(
    'a file the grant rules ask for stays in the question, also when it is unprotected and the add takes it: %s',
    (file) => {
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { grantDecision } = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
      const { addFilesPlan } = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');
      /* eslint-enable @typescript-eslint/no-require-imports */
      const queue = withFiles([file, 'src/free.js']);
      const ctx = { tasks: queue.tasks, protectedPaths: ['guards/'], config: {}, readText: () => '', realPath: (p: string) => p };
      const added = (o: Task, files: string[]) => addFilesPlan(o, files, { ...ctx, isHotspot: () => false });
      const r = settle(queue, { decide: (o: Task, p: string) => grantDecision(o, p, ctx), plan: added });
      expect(r.granted).toEqual([{ task: 'OF-1', add: ['src/free.js'], auto: [] }]);
      expect(r.dropped).toEqual([]);
      expect(queue.question?.[QID].actions).toEqual({ 'Add both files': { task: 'OF-1', addFiles: [file] } });
      expect(queue.tasks[0].owned_files).not.toContain(file);
    },
  );

  it('acceptance 5: no file left, no question, and the track is told to go on', () => {
    const queue = withFiles(['src/b.js', 'src/a.js']);
    const r = settle(queue);
    expect(r.dropped).toEqual([QID]);
    expect(queue.question).toEqual({});
    expect(settledLines(r).join('\n')).toMatch(/GRANTED: OF-1 owns src\/b\.js now[^\n]*\nNOT ASKED: Q-OF1-FILES is not registered.*Go on with the work\./);
  });

  it.each(['architecture', 'security', 'database', 'delete', 'product'])('acceptance 4: a question of category %s stays, also when every file is granted', (category) => {
    const queue = withFiles(['src/b.js'], { category });
    const r = settle(queue);
    expect(r.dropped).toEqual([]);
    expect(r.granted).toHaveLength(1);
    expect(queue.question?.[QID]).toMatchObject({ category, choices: CHOICES, recommendation: 'Add both files' });
    expect(queue.question?.[QID].actions).toBeUndefined();
  });

  it('a kept question whose text reads as a file grant keeps its action, so resolve can still take the pick', () => {
    const queue = withFiles(['src/b.js'], { category: 'architecture', text: 'Grant src/b.js to OF-1?', choices: ['Grant the file', 'No'], actions: undefined });
    settle(queue);
    expect(QA.effectiveActions(queue.question?.[QID])).toEqual({ 'Grant the file': { task: 'OF-1', addFiles: ['src/b.js'] } });
  });

  it('the same file asked twice gives one grant and one record', () => {
    const queue = withFiles(['src/b.js']);
    queue.question!['Q-2'] = card({ actions: { 'Add both files': { task: 'OF-1', addFiles: ['src/b.js'] } } });
    const o = { taskIds: ['OF-1'], decide, plan };
    expect(settleGrants(queue, [QID, 'Q-2'], o).granted).toEqual([{ task: 'OF-1', add: ['src/b.js'], auto: [expect.objectContaining({ path: 'src/b.js' })] }]);
    queue.question![QID] = card({ actions: { 'Add both files': { task: 'OF-1', addFiles: ['src/b.js'] } } });
    expect(settleGrants(queue, [QID], o)).toEqual({ granted: [], dropped: [QID] });
    expect(queue.tasks[0].remarks).toHaveLength(2);
  });

  it.each([
    ['the grant record cannot be written', { record: () => { throw new Error('no record'); } }],
    ['the add plan cannot be made', { plan: () => { throw new Error('no plan'); } }],
    ['the rules cannot decide', { decide: () => { throw new Error('no rules'); } }],
    ['no grant rules are given', { decide: undefined }],
    ['the plan is refused as a whole', { plan: () => ({ error: 'OF-1 is done', add: [], already: [], granted: [] }) }],
    ['the new file list is not valid', { ownershipErrors: () => ['a hotspot'] }],
    ['the task is not the track\'s own', { taskIds: ['OTHER'] }],
  ])('no grant and the normal question: %s', (_label, o) => {
    const queue = withFiles(['src/b.js']);
    const before = structuredClone(queue);
    expect(settle(queue, o)).toEqual({ granted: [], dropped: [] });
    expect(queue).toEqual(before);
  });

  it('a queue write that fails leaves neither the grant nor the question: both are in the one queue that is saved', () => {
    const stored = JSON.stringify(baseQueue());
    let disk = stored;
    const edit = (fn: (q: Queue) => void, save: (text: string) => void) => {
      const queue = JSON.parse(disk) as Queue;
      fn(queue);
      save(JSON.stringify(queue));
    };
    const ask = (queue: Queue) => {
      queue.question![QID] = card({ actions: { 'Add both files': { task: 'OF-1', addFiles: ['src/b.js', 'src/d.js'] } } });
      settle(queue);
    };
    expect(() => edit(ask, () => { throw new Error('ENOSPC'); })).toThrow('ENOSPC');
    expect(disk).toBe(stored);
    edit(ask, (text) => { disk = text; });
    const saved = JSON.parse(disk) as Queue;
    expect(saved.tasks[0].owned_files).toContain('src/b.js');
    expect(saved.question?.[QID].actions).toEqual({ 'Add both files': { task: 'OF-1', addFiles: ['src/d.js'] } });
  });

  it('a question that was there before and that a task waits on is kept, an answered one is never touched', () => {
    const waits = withFiles(['src/b.js']);
    (waits.tasks[0] as Task & { waiting_on: string[] }).waiting_on = [QID];
    expect(settle(waits, { isNew: () => false }).dropped).toEqual([]);
    expect(waits.question?.[QID]).toBeTruthy();
    const answered = { ...withFiles(['src/b.js']), resolved: [QID] };
    expect(settle(answered)).toEqual({ granted: [], dropped: [] });
  });
});

describe('queue.mjs: resolve applies the picked option\'s action', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;

  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        cwd: folder,
        env: cleanEnvNoGit({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
    }
  }
  const readQueue = (): Queue => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
  const writeQueue = ({ tasks, limits, ...extra }: Queue) =>
    seedQueue(folder, { limits, extra, tasks: tasks.map((t) => ({ domain: 'd', mission: 'm', ...t })) });
  const owned = () => readQueue().tasks.find((t) => t.id === 'OF-1')?.owned_files;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-own-apply-'));
    writeQueue(baseQueue());
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('the option with the action: owned_files gets the files (append), one ACTION line, a changelog entry', () => {
    const r = run(['resolve', 'Q-OF1-FILES', '--choice', '1', '--by', 'owner']);
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    expect(owned()).toEqual(['src/a.js', 'src/b.js', 'src/d.js']);
    expect(r.out).toMatch(/ACTION Q-OF1-FILES: added src\/b\.js, src\/d\.js to OF-1 owned_files/);
    expect(readQueue().changelog?.some((c) => c.action === 'resolve-action')).toBe(true);
  });

  it('an option without the action changes nothing', () => {
    const r = run(['resolve', 'Q-OF1-FILES', '--choice', '2', '--by', 'owner']);
    expect(r.code).toBe(0);
    expect(owned()).toEqual(['src/a.js']);
    expect(r.out).not.toMatch(/ACTION/);
  });

  // Test change on record (RESOLVE-GRANT-APPLY-1, acceptance 3): a grant answer that adds nothing used to be stored with
  // a "not applied" line; now the resolve is refused, so the grant is never closed while its files are not owned.
  it('not the owner, or a question that was already answered: nothing is applied and the grant stays open', () => {
    const notOwner = run(['resolve', 'Q-OF1-FILES', '--choice', '1', '--by', 'orchestrator']);
    expect(notOwner.code).toBe(1);
    expect(owned()).toEqual(['src/a.js']);
    expect(notOwner.error).toMatch(/Nothing resolved: ACTION Q-OF1-FILES: not applied: only an answer --by owner/);
    expect(readQueue().resolutions?.['Q-OF1-FILES']).toBeUndefined();

    // Answered before (a "no" first): a later grant pick applies nothing and is refused too.
    expect(run(['resolve', 'Q-OF1-FILES', '--choice', '2', '--by', 'owner']).code).toBe(0);
    const again = run(['resolve', 'Q-OF1-FILES', '--choice', '1', '--by', 'owner']);
    expect(again.code).toBe(1);
    expect(owned()).toEqual(['src/a.js']);
    expect(again.error).toMatch(/answered before/);
    expect(readQueue().resolutions?.['Q-OF1-FILES']?.answer).toBe('Keep as is');
  });

  it('resume --answer stops on an answered grant whose files are not owned, and goes on past an open one (FRIC-CARDS-1)', () => {
    const resume = () => run(['resume', 'OF-1', '--reason', 'context', '--answer', 'Use the short name', '--by', 'owner']);
    // Open: the call gets as far as the next stop, the branch this test leaves out (a scratchpad is always found since
    // SCRATCH-OUT-TEMP: the default one in the data folder).
    expect(resume().error).toMatch(/^Branch queue\/OF-1 does not exist; resume continues a branch that exists/);
    writeQueue({ ...baseQueue(), resolved: ['Q-OF1-FILES'], resolutions: { 'Q-OF1-FILES': { answer: 'Add both files' } } });
    const before = readQueue();
    const r = resume();
    expect(r.code).toBe(1);
    expect(r.error).toContain('OF-1: resume --answer refused');
    expect(r.error).toContain('edit OF-1 --add-files src/b.js,src/d.js --by owner');
    expect(readQueue()).toEqual(before);
  });

  it('filesQuestionCommand is a valid question whose first option adds the files', () => {
    const q = baseQueue();
    delete q.question;
    writeQueue(q);
    const cmd = QA.filesQuestionCommand('OF-1', ['src/b.js', 'src/d.js'], { cli: 'ravenseat' });
    const args = [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]).slice(1);
    const r = run(args);
    expect(r.error).toBe('');
    expect(readQueue().question?.['Q-OF-1-FILES'].actions).toEqual({ 'Add the files': ACTIONS['Add both files'] });
    run(['resolve', 'Q-OF-1-FILES', '--choice', '1', '--by', 'owner']);
    expect(owned()).toEqual(['src/a.js', 'src/b.js', 'src/d.js']);
  });

  it('question --action writes the action; it is refused on an answered question', () => {
    const q = baseQueue();
    delete q.question;
    writeQueue(q);
    const args = ['question', 'Q-OF1-FILES', '--text', 'Add them?', '--category', 'technical', '--context', 'ctx', '--if-yes', 'owns them', '--if-no', 'merge stops', '--recommendation', 'Add both files', '--choice', 'Add both files', '--choice', 'Keep as is'];
    const ok = run([...args, '--action', '1=OF-1:src/b.js,src/d.js']);
    expect(ok.error).toBe('');
    expect(readQueue().question?.['Q-OF1-FILES'].actions).toEqual(ACTIONS);
    expect(run(['question']).out).toMatch(/1\. Add both files \(recommended\) · adds 2 files to OF-1/);

    const bad = run([...args, '--action', '1=OF-1:../x']);
    expect(bad.code).toBe(1);

    run(['resolve', 'Q-OF1-FILES', '--choice', '2', '--by', 'owner']);
    const late = run(['question', 'Q-OF1-FILES', '--action', '1=OF-1:src/e.js']);
    expect(late.code).toBe(1);
    expect(late.error).toMatch(/already answered/);
  });
});

// AUD-B3-5 (B11) through the real CLI: cmdResolve (cli/owner.mjs) reads the FILE GRANT action result with grantResultOf
// and passes it into grantAnswer (the pure rules are in autoParkGrant.test.ts). A parked task waiting on a grant card
// whose every file is refused stays parked (GRANT NOT APPLIED); a partial grant lists only the granted file.
describe('queue.mjs resolve: a FILE GRANT answer reads what the action granted', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const AUTO_BY = (require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js') as { AUTO_PARK_BY: string }).AUTO_PARK_BY;
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  let folder: string;

  const run = (args: string[]) =>
    runNode(QUEUE_MJS, args, {
      cwd: folder,
      env: cleanEnvNoGit({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
    });
  const task = (id: string) =>
    (JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')).tasks as (Task & { parked?: unknown; grant_resume?: { files: string[] } })[]).find(
      (o) => o.id === id,
    );
  // G: in review, waits on the grant card g1. OTHER: running, owns the files the grant must refuse.
  const seed = (files: string[], otherOwns: string[]) => {
    const grant = card({
      text: `Add ${files.join(', ')} to G?`,
      recommendation: 'Add the files',
      choices: ['Add the files', 'Leave them out'],
      actions: { 'Add the files': { task: 'G', addFiles: files } },
    });
    const { file, queue } = seedQueue(folder, {
      tasks: [
        { id: 'G', title: 'Task G', domain: 'd-G', class: 'K', status: 'review', mission: 'm', owned_files: ['lib/G.ts'], branch: 'queue/G', waiting_on: ['g1'] },
        { id: 'OTHER', title: 'Task OTHER', domain: 'd-O', class: 'K', status: 'running', mission: 'm', owned_files: otherOwns },
      ],
      extra: { question: { g1: grant } },
    });
    // add refuses the queue's own park name, so the auto park goes on G after the seed (as the pulse would set it).
    queue.tasks.find((o: { id: string }) => o.id === 'G').parked ={ by: AUTO_BY, at: ago(15), reason: 'waits on the owner', wait_on: ['g1'], wait_kind: 'owner' };
    writeFileSync(file, `${JSON.stringify(queue, null, 2)}\n`);
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-resolve-grant-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  // Test change on record (RESOLVE-GRANT-APPLY-1, acceptance 3): a refused or partial grant used to close the card
  // (GRANT NOT APPLIED, or GRANT APPROVED for the part); now the resolve is refused and nothing is stored or added, so
  // the card stays open and the task stays parked (the pure park rules stay in autoParkGrant.test.ts).
  it('every file refused: nothing resolved, the task stays parked with no grant_resume', () => {
    seed(['lib/x.ts', 'lib/y.ts'], ['lib/x.ts', 'lib/y.ts']);
    const r = run(['resolve', 'g1', '--choice', 'Add the files', '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Nothing resolved: ACTION g1: .*NOT ADDED/);
    expect(r.out).not.toMatch(/GRANT APPROVED/);
    const g = task('G');
    expect(g?.owned_files).toEqual(['lib/G.ts']);
    expect(g?.parked).toMatchObject({ by: AUTO_BY, wait_on: ['g1'] });
    expect(g?.grant_resume).toBeUndefined();
  });

  it('a partial grant: nothing resolved and no file added, since lib/y.ts would stay unowned', () => {
    seed(['lib/x.ts', 'lib/y.ts'], ['lib/y.ts']);
    const r = run(['resolve', 'g1', '--choice', 'Add the files', '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/The file grant stays open: lib\/y\.ts is not in G's owned_files/);
    const g = task('G');
    expect(g?.owned_files).toEqual(['lib/G.ts']);
    expect(g?.grant_resume).toBeUndefined();
  });
});

// RESOLVE-GRANT-APPLY-1 (FR-146) end to end: a FILE GRANT registered without --action ("Grant <file> to <task> ...?",
// choices "Grant the file" / "Leave as findings") answered with resolve --choice 1 --by owner or decide
// --apply-recommended adds the file in the same call, so no second `edit --add-files --by owner` is needed. The pure
// reading is in resolveGrantInfer.test.ts.
describe('queue.mjs: resolve and decide apply a FILE GRANT registered without --action', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const FILE = 'src/board/hooks.mjs';
  let folder: string;
  const run = (args: string[]) =>
    runNode(QUEUE_MJS, args, {
      cwd: folder,
      env: cleanEnvNoGit({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
    });
  const readQ = (): Queue => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
  const ownedKs = () => readQ().tasks.find((t) => t.id === 'KS-1')?.owned_files;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-grant-apply-'));
    seedQueue(folder, {
      tasks: [{ id: 'KS-1', title: 'Review rest', domain: 'd', class: 'K', status: 'review', mission: 'm', owned_files: ['src/a.js'], branch: 'queue/KS-1' }],
      extra: {
        question: {
          'KS-1': card({
            text: `Grant ${FILE} to KS-1 for the two security findings?`,
            category: 'security',
            recommendation: 'Grant the file',
            choices: ['Grant the file', 'Leave as findings'],
            track: 'KS-1',
          }),
        },
      },
    });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('acceptance 1: resolve --choice 1 --by owner adds the file in the same call and says so', () => {
    const r = run(['resolve', 'KS-1', '--choice', '1', '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(ownedKs()).toEqual(['src/a.js', FILE]);
    expect(r.out).toMatch(/ACTION KS-1: added src\/board\/hooks\.mjs to KS-1 owned_files/);
    expect(readQ().resolutions?.['KS-1']?.answer).toBe('Grant the file');
  });

  it('acceptance 2: decide --apply-recommended does the same', () => {
    const r = run(['decide', '--apply-recommended', '--ids', 'KS-1']);
    expect(r.out).toMatch(/Applied KS-1/);
    expect(ownedKs()).toEqual(['src/a.js', FILE]);
    expect(readQ().resolutions?.['KS-1']?.answer).toBe('Grant the file');
  });

  it('acceptance 3 and 4: not the owner: refused, nothing stored, no file added', () => {
    const r = run(['resolve', 'KS-1', '--choice', '1', '--by', 'orchestrator']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Nothing resolved/);
    expect(ownedKs()).toEqual(['src/a.js']);
    expect(readQ().resolutions?.['KS-1']).toBeUndefined();
  });

  /** Re-seeds KS-1 with the given questions (the grant card is KS-1's own unless replaced). */
  const reseed = (questions: Record<string, Record<string, unknown>>) =>
    seedQueue(folder, {
      tasks: [{ id: 'KS-1', title: 'Review rest', domain: 'd', class: 'K', status: 'review', mission: 'm', owned_files: ['src/a.js'], branch: 'queue/KS-1' }],
      extra: { question: questions },
    });

  it('a grant among several ids with one --choice: refused, answer it on its own, nothing stored for any id', () => {
    reseed({
      'KS-1': card({ text: `Grant ${FILE} to KS-1?`, recommendation: 'Grant the file', choices: ['Grant the file', 'Leave as findings'], track: 'KS-1' }),
      'Q-PLAIN': card({ text: 'Keep the retry?', recommendation: 'Yes', choices: ['Yes', 'No'] }),
    });
    const r = run(['resolve', 'KS-1', 'Q-PLAIN', '--choice', '1', '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Nothing resolved: KS-1 is a file grant; answer it on its own/);
    expect(ownedKs()).toEqual(['src/a.js']);
    expect(readQ().resolutions?.['KS-1']).toBeUndefined();
    expect(readQ().resolutions?.['Q-PLAIN']).toBeUndefined();
  });

  it('a grant-shaped pick whose path cannot be read: refused (register its action first), nothing stored', () => {
    reseed({ 'KS-1': card({ text: 'Grant ../x.js to KS-1?', recommendation: 'Grant the file', choices: ['Grant the file', 'Leave as findings'], track: 'KS-1' }) });
    const r = run(['resolve', 'KS-1', '--choice', '1', '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Nothing resolved: KS-1 reads as a file grant .*Register its action first/);
    expect(ownedKs()).toEqual(['src/a.js']);
    expect(readQ().resolutions?.['KS-1']).toBeUndefined();
  });

  // KS-S61 (review of RESOLVE-GRANT-APPLY-1, reviewer-tests L1 and reviewer-gap L2): the refused grant through decide.
  it('decide --apply-recommended on a grant whose file another task owns: Failed with the reason, nothing stored, no file', () => {
    seedQueue(folder, {
      tasks: [
        { id: 'KS-1', title: 'Review rest', domain: 'd', class: 'K', status: 'review', mission: 'm', owned_files: ['src/a.js'], branch: 'queue/KS-1' },
        { id: 'OT-1', title: 'Other', domain: 'd', class: 'K', status: 'running', mission: 'm', owned_files: [FILE], branch: 'queue/OT-1' },
      ],
      extra: {
        question: {
          'KS-1': card({ text: `Grant ${FILE} to KS-1?`, recommendation: 'Grant the file', choices: ['Grant the file', 'Leave as findings'], track: 'KS-1' }),
        },
      },
    });
    const r = run(['decide', '--apply-recommended', '--ids', 'KS-1']);
    expect(r.out).toMatch(/Failed KS-1: .*resolve KS-1 .*Nothing resolved/);
    expect(r.out).not.toMatch(/Applied KS-1/);
    expect(ownedKs()).toEqual(['src/a.js']);
    expect(readQ().resolutions?.['KS-1']).toBeUndefined();
  });

  it('a grant with a STORED action among several ids is refused too, since resolve applies an action for one id only', () => {
    reseed({
      'KS-1': card({
        text: 'Which files may KS-1 have?',
        recommendation: 'Both',
        choices: ['Both', 'None'],
        track: 'KS-1',
        actions: { Both: { task: 'KS-1', addFiles: [FILE] } },
      }),
      'Q-PLAIN': card({ text: 'Keep the retry?', recommendation: 'Yes', choices: ['Yes', 'No'] }),
    });
    const r = run(['resolve', 'Q-PLAIN', 'KS-1', '--choice', '1', '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Nothing resolved: KS-1 is a file grant; answer it on its own/);
    expect(ownedKs()).toEqual(['src/a.js']);
    expect(readQ().resolutions?.['Q-PLAIN']).toBeUndefined();
  });

  // DECIDE-GRANT-1 (FR-166): the HN-10 card. The question asks about a design, its recommended choice says "Add ...", and
  // the files stand in the edit command under "If you follow the recommendation", which the owner sees.
  const hn10 = (extra: Record<string, unknown> = {}) =>
    card({
      text: 'Which client should the hook libraries default to?',
      recommendation: 'Add hooks.mjs (hookClient accessor)',
      choices: ['Add hooks.mjs (hookClient accessor)', 'Leave the default'],
      if_yes: `Run: ravenseat edit KS-1 --add-files ${FILE} --by owner. A round 2 adds hookClient() there.`,
      track: 'KS-1',
      ...extra,
    });

  it('DECIDE-GRANT-1: --apply-recommended on a grant question grants the listed files to the named task with no further call', () => {
    reseed({ 'KS-1': hn10() });
    const r = run(['decide', '--apply-recommended', '--ids', 'KS-1']);
    expect(r.code, r.out).toBe(0);
    // DECIDE-GRANT-1: a file not on the question's list is not granted (the list is exactly the card's).
    expect(ownedKs()).toEqual(['src/a.js', FILE]);
    expect(readQ().resolutions?.['KS-1']?.answer).toBe('Add hooks.mjs (hookClient accessor)');
    expect(r.out).toMatch(/ACTION KS-1: added src\/board\/hooks\.mjs to KS-1 owned_files/);
  });

  it('DECIDE-GRANT-1: a list of more than 6 items (a table) says which files the answer adds', () => {
    const others = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`Q-${n}`, hn10({ if_yes: 'It is added.', track: undefined })]));
    reseed({ 'KS-1': hn10(), ...others });
    const r = run(['decide']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/Nr +\| Id/);
    expect(r.out).toContain(`File grant: ${FILE} to KS-1`);
  });

  it('DECIDE-GRANT-1: a question without a grant behaves as today', () => {
    reseed({ 'KS-1': hn10({ if_yes: 'A round 2 adds hookClient() to src/board/hooks.mjs.' }) });
    const r = run(['decide', '--apply-recommended', '--ids', 'KS-1']);
    expect(r.code, r.out).toBe(0);
    expect(ownedKs()).toEqual(['src/a.js']);
    expect(readQ().resolutions?.['KS-1']?.answer).toBe('Add hooks.mjs (hookClient accessor)');
    expect(r.out).not.toMatch(/ACTION/);
  });

  it('acceptance 4: the non-grant choice (Leave as findings) adds no file', () => {
    const r = run(['resolve', 'KS-1', '--choice', '2', '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(ownedKs()).toEqual(['src/a.js']);
    expect(r.out).not.toMatch(/ACTION/);
  });
});
