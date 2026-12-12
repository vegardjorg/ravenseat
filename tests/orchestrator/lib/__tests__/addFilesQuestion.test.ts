// =============================================================
// addFilesQuestion.test.ts: add registers Q-<id>-FILES for the protected paths a mission names (OWN-ADDQ).
//
// The pure part (lib/startChecks.js protectedNamedPaths, filesQuestion, filesQuestionLine and the start/fill line in
// warningLines) and queue.mjs against a copy of the queue in a temporary folder (QUEUE_FOLDER, cwd outside any git
// tree): add of a task whose mission names a protected path registers the question with the action on option 1 and
// puts it on waiting_on; resolve --choice 1 --by owner adds the files and the task waits on nothing open.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

type Task = { id: string; title?: string; mission?: string; class?: string; done_when?: string; owned_files?: string[]; reads?: string[]; waiting_on?: string[]; status?: string };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks.js') as {
  protectedNamedPaths: (t: Task, p: string[], o?: Record<string, unknown>) => string[];
  forbiddenPaths: (t: Task, files: string[]) => string[];
  filesQuestion: (t: Task, files: string[]) => { id: string; question: Record<string, unknown>; actions: Record<string, { task: string; addFiles: string[] }> } | null;
  filesQuestionLine: (t: Task, files: string[], o?: { ravenseat?: string }) => string | null;
  warningLines: (t: Task, o?: Record<string, unknown>) => string[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const QA = require('../../../../plugin/scripts/orchestrator/lib/questionActions.js') as { actionsError: (a: unknown, c: string[], o?: { taskIds?: string[] }) => string[] };

const PROT = ['.github/', 'CLAUDE.md', 'package.json', 'plugin/scripts/orchestrator/'];

describe('startChecks: the ownership question for named protected paths', () => {
  it('finds the protected paths the mission and done_when name, not the owned, read or listed ones', () => {
    const t: Task = {
      id: 'T-1',
      title: 'Fix CI',
      mission: 'Change .github/workflows/ci.yml and src/app.js. Also edit package.json.\n\n## Do NOT touch\n- CLAUDE.md',
      done_when: 'node plugin/scripts/orchestrator/lib/x.js',
      owned_files: ['src/app.js'],
    };
    expect(SC.protectedNamedPaths(t, PROT)).toEqual(['plugin/scripts/orchestrator/lib/x.js', '.github/workflows/ci.yml', 'package.json']);
    expect(SC.protectedNamedPaths({ ...t, owned_files: ['.github/', 'package.json'], reads: ['plugin/scripts/orchestrator/lib/x.js'] }, PROT)).toEqual([]);
    expect(SC.protectedNamedPaths({ id: 'T-2', mission: 'Only src/a.js.' }, PROT)).toEqual([]);
  });

  it('filesQuestion is a full card whose first option adds the files to the task', () => {
    const q = SC.filesQuestion({ id: 'T-1' }, ['.github/workflows/ci.yml', 'package.json'])!;
    expect(q.id).toBe('Q-T-1-FILES');
    for (const k of ['text', 'category', 'context', 'if_yes', 'if_no', 'recommendation']) expect(String(q.question[k] ?? '')).not.toBe('');
    expect(q.question.choices).toEqual(['Add the files', 'Leave them out']);
    expect(q.actions).toEqual({ 'Add the files': { task: 'T-1', addFiles: ['.github/workflows/ci.yml', 'package.json'] } });
    expect(QA.actionsError(q.actions, q.question.choices as string[], { taskIds: ['T-1'] })).toEqual([]);
    expect(SC.filesQuestion({ id: 'T-1' }, [])).toBeNull();
  });

  it('M1: a path named only in a sentence that forbids a change gets "Leave them out" recommended', () => {
    const t: Task = { id: 'T-1', title: 'Speed up the build', mission: 'Make src/build.js faster. Do not edit .github/workflows/ci.yml.' };
    expect(SC.forbiddenPaths(t, ['.github/workflows/ci.yml'])).toEqual(['.github/workflows/ci.yml']);
    const q = SC.filesQuestion(t, ['.github/workflows/ci.yml'])!;
    expect(q.question.recommendation).toBe('Leave them out');
    expect(String(q.question.context)).toMatch(/forbids changing it/);
    expect(q.question.if_yes).toMatch(/stay unowned/);
    expect(q.question.if_no).toMatch(/owns them/);
    // The action stays on option 1 (the owner can still add them), checked as resolve would.
    expect(QA.actionsError(q.actions, q.question.choices as string[], { taskIds: ['T-1'] })).toEqual([]);
    // Named once to change and once to forbid: not forbidden, "Add the files" stays recommended.
    const both: Task = { id: 'T-2', mission: 'Change .github/workflows/ci.yml. Never touch .github/workflows/ci.yml on Fridays.' };
    expect(SC.forbiddenPaths(both, ['.github/workflows/ci.yml'])).toEqual([]);
    expect(SC.filesQuestion(both, ['.github/workflows/ci.yml'])!.question.recommendation).toBe('Add the files');
    // The start/fill command carries the same recommendation.
    expect(SC.filesQuestionLine(t, ['.github/workflows/ci.yml'])).toMatch(/--recommendation "Leave them out"/);
  });

  it('start and fill print the ready question command, unless the task already waits on it', () => {
    const t: Task = { id: 'T-1', class: 'K', mission: 'Edit .github/workflows/ci.yml.', owned_files: ['src/a.js'] };
    const lines = SC.warningLines(t, { config: { protectedPaths: PROT }, ravenseat: 'ravenseat' });
    const line = lines.find((l) => l.startsWith('OWNER QUESTION'));
    expect(line).toMatch(/ravenseat question Q-T-1-FILES .*--action "1=T-1:\.github\/workflows\/ci\.yml"/);
    expect(SC.filesQuestionLine({ ...t, waiting_on: ['Q-T-1-FILES'] }, ['.github/workflows/ci.yml'])).toBeNull();
    // Without a protected list in the config (a bare test config) the line is off.
    expect(SC.warningLines(t, { config: {} }).some((l) => l.startsWith('OWNER QUESTION'))).toBe(false);
  });
});

describe('queue.mjs: add registers Q-<id>-FILES and resolve applies it', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;

  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        cwd: folder,
        env: childEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
    }
  }
  const readQueue = () => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
  const task = (id: string) => readQueue().tasks.find((t: Task) => t.id === id);

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-own-addq-'));
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({ tasks: [], resolved: [], limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 }, next_migr: 100 }),
    );
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  const add = (o: Record<string, unknown>) =>
    run(['add', '--approved', '--json', JSON.stringify({ title: 'Fix the CI job', class: 'K', domain: 'ci', project: 'p', feature: 'f', ...o })]);

  it('a mission naming a protected path: the question with the action, the task waits, resolve 1 adds the file', () => {
    const r = add({ id: 'CI-1', mission: 'Change .github/workflows/ci.yml so the job runs on Node 22.', owned_files: ['src/a.js'] });
    expect(r.error).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/OWNER QUESTION Q-CI-1-FILES: CI-1 names protected path\(s\) it does not own \(\.github\/workflows\/ci\.yml\)/);
    const q = readQueue().question?.['Q-CI-1-FILES'];
    expect(q?.choices).toEqual(['Add the files', 'Leave them out']);
    expect(q?.actions).toEqual({ 'Add the files': { task: 'CI-1', addFiles: ['.github/workflows/ci.yml'] } });
    expect(task('CI-1').waiting_on).toEqual(['Q-CI-1-FILES']);

    const res = run(['resolve', 'Q-CI-1-FILES', '--choice', '1', '--by', 'owner']);
    expect(res.code).toBe(0);
    expect(res.out).toMatch(/ACTION Q-CI-1-FILES: added \.github\/workflows\/ci\.yml to CI-1 owned_files/);
    expect(task('CI-1').owned_files).toEqual(['src/a.js', '.github/workflows/ci.yml']);
    expect(readQueue().resolved).toContain('Q-CI-1-FILES');
  });

  it('M1 at add: "do not edit .github/workflows/ci.yml" registers the question with "Leave them out" recommended', () => {
    const r = add({ id: 'CI-4', mission: 'Make src/build.js faster. Do not edit .github/workflows/ci.yml.', owned_files: ['src/build.js'] });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/recommended: Leave them out/);
    const q = readQueue().question?.['Q-CI-4-FILES'];
    expect(q?.recommendation).toBe('Leave them out');
    expect(q?.actions).toEqual({ 'Add the files': { task: 'CI-4', addFiles: ['.github/workflows/ci.yml'] } });
  });

  it('L2: resolve without --by owner leaves owned_files unchanged', () => {
    add({ id: 'CI-5', mission: 'Change .github/workflows/ci.yml.', owned_files: ['src/a.js'] });
    const res = run(['resolve', 'Q-CI-5-FILES', '--choice', '1', '--by', 'orchestrator']);
    expect(res.code).toBe(0);
    expect(res.out).not.toMatch(/ACTION Q-CI-5-FILES: added/);
    expect(task('CI-5').owned_files).toEqual(['src/a.js']);
  });

  it('L1: an existing Q-<id>-FILES whose action names other files is left alone and named in the warning', () => {
    const q0 = readQueue();
    q0.question = {
      'Q-CI-6-FILES': {
        type: 'question', text: 'Old question?', category: 'technical', context: 'c', if_yes: 'y', if_no: 'n',
        recommendation: 'Add', choices: ['Add', 'No'], actions: { Add: { task: 'OLD-1', addFiles: ['package.json'] } },
        added_at: '2026-12-01T00:00:00.000Z',
      },
    };
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q0));
    const r = add({ id: 'CI-6', mission: 'Change .github/workflows/ci.yml.', owned_files: ['src/a.js'] });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Q-CI-6-FILES already exists \(open; its action adds package\.json to OLD-1; it does not cover \.github\/workflows\/ci\.yml\)/);
    expect(readQueue().question['Q-CI-6-FILES'].actions).toEqual({ Add: { task: 'OLD-1', addFiles: ['package.json'] } });
    expect(task('CI-6').waiting_on).toEqual([]);
  });

  it('nothing protected named, or the path owned: no question, nothing to wait on', () => {
    add({ id: 'CI-2', mission: 'Change src/a.js.', owned_files: ['src/a.js'] });
    add({ id: 'CI-3', mission: 'Change .github/workflows/ci.yml.', owned_files: ['.github/workflows/ci.yml'] });
    expect(readQueue().question?.['Q-CI-2-FILES']).toBeUndefined();
    expect(readQueue().question?.['Q-CI-3-FILES']).toBeUndefined();
    expect(task('CI-2').waiting_on).toEqual([]);
    expect(task('CI-3').waiting_on).toEqual([]);
  });
});

describe('queue.mjs: an add from a queue/ track branch registers no question (L2)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder: string;
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('the proposal is stored, with no Q-<id>-FILES and nothing on waiting_on', () => {
    folder = mkdtempSync(join(tmpdir(), 'queue-own-addq-track-'));
    const repo = join(folder, 'repo');
    const wt = join(folder, 'wt');
    mkdirSync(repo);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: childEnv() });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    git(repo, 'config', 'user.name', 'test');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'start');
    git(repo, 'worktree', 'add', '-q', '-b', 'queue/TR-1', wt);
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [{ id: 'TR-1', title: 't', class: 'K', domain: 'ci', status: 'running', owned_files: ['src/t.js'], mission: 'm', value: 5, content_min: 30, migr_tens: 0, depends_on: [], waiting_on: [] }],
        resolved: [],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 6 },
        next_migr: 100,
      }),
    );
    const out = execFileSync(
      process.execPath,
      [QUEUE_MJS, 'add', '--json', JSON.stringify({ id: 'TR-P1', title: 'Fix CI', mission: 'Change .github/workflows/ci.yml.' })],
      {
        cwd: wt,
        env: childEnv({ QUEUE_ROOT: repo, QUEUE_FOLDER: folder, QUEUE_GIT: repo, QUEUE_TIME_LOG: join(folder, 'times.jsonl') }),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const queue = JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
    const p = queue.tasks.find((t: Task) => t.id === 'TR-P1');
    expect(p?.status).toBe('proposed');
    expect(queue.question?.['Q-TR-P1-FILES']).toBeUndefined();
    expect(p?.waiting_on ?? []).toEqual([]);
    expect(out).not.toMatch(/OWNER QUESTION/);
  });
});
