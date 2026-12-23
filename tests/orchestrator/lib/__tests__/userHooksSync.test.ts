// =============================================================
// userHooksSync.test.ts: the synchronous user hook events in lib/lifecycle.js (HOOKS-2): before.merge (may stop the
// merge, with required), worktree.created (once per worktree, cwd the worktree) and task.added (notes only), plus the
// block code user-hook.
//
// Locks: (1) a { block } answer stops before.merge with 'blocked by your hook <cmd>: "<reason>"' and the USER HOOK line
// afterMerge reads (exit 4, block code user-hook); (2) crash or timeout: a warning and on with required false, a stop with
// required true; (3) worktree.created runs once, in the worktree, with the main tree's checked script; a failure with
// required false is one warning; (4) task.added stores the note quoted in hook_notes and changes no other field; a block
// is ignored with one line; (5) no hook set: the runner is never called; (6) a before.merge note is one quoted line in the
// merge output, and only there.
// Unit level: no child process (the runner is a stub; the scripts are plain files for the path check).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const LC = require(`${LIB}/lifecycle.js`);
const MON = require(`${LIB}/logic/monitor.js`);
const BASE = require(`${LIB}/logic/base.js`);
const TF = require(`${LIB}/taskFields.js`);
const ML = require(`${LIB}/logic/merge.js`);
const MG = require(`${LIB}/mergeGuard.js`);

const temps: string[] = [];
function tempDir(prefix = 'rs-hooks-sync-') {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(d);
  return d;
}
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** A project root with .ravenseat/hooks/x.mjs and a data folder with one queue task. */
function project() {
  const root = tempDir();
  fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(root, '.ravenseat', 'hooks', 'x.mjs'), '// hook\n');
  const folder = path.join(root, '.queue');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ tasks: [{ id: 'A-1', title: 'Add login', class: 'K', branch: 'queue/A-1', owned_files: ['src/a.js'] }] }),
  );
  return { root, folder };
}

type RunArgs = { argv: string[]; input: string; cwd: string; env: Record<string, string>; timeoutSec: number };
type RunResult = { ok: boolean; exit: number | null; timedOut: boolean; durationSec: number; tail: string[]; stdout: string };

/** A stub runner: records each call and answers with the given result. */
function runner(answer: Partial<RunResult>) {
  const calls: RunArgs[] = [];
  const run = (o: RunArgs) => {
    calls.push(o);
    return { ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout: '', ...answer };
  };
  return { calls, run };
}

const hookCfg = (event: string, extra: object = {}) => ({
  baseBranch: 'main',
  hooks: { [event]: [{ cmd: ['node', '.ravenseat/hooks/x.mjs'], timeoutSec: 5, ...extra }] },
});
const CMD = 'node .ravenseat/hooks/x.mjs';

describe('before.merge (HOOKS-2)', () => {
  it('a { block } answer stops the merge with the reason quoted and the USER HOOK line (acceptance 1)', () => {
    const { root, folder } = project();
    const { calls, run } = runner({ stdout: '{"block":"no ticket id in the title"}\n' });
    const out: string[] = [];
    const err: string[] = [];
    const r = LC.beforeMergeStep(
      { branch: 'queue/A-1', tip: 'f00d', prefix: 'queue/' },
      { cfg: hookCfg('before.merge'), root, folder, run, files: ['src/a.js'], log: (l: string) => out.push(l), error: (l: string) => err.push(l) },
    );
    expect(r.stop).toBe(`blocked by your hook ${CMD}: "no ticket id in the title"`);
    expect(err.join('\n')).toContain(`USER HOOK: blocked by your hook ${CMD}: "no ticket id in the title"`);
    expect(err.join('\n')).toContain('Nothing was merged.');
    // the payload is v1 with the task and the changed files; the hook ran once, in the project root
    expect(calls).toHaveLength(1);
    expect(calls[0].cwd).toBe(root);
    const payload = JSON.parse(calls[0].input);
    expect(payload).toMatchObject({ schema: 'ravenseat.hook.v1', event: 'before.merge', baseBranch: 'main' });
    expect(payload.task).toMatchObject({ id: 'A-1', title: 'Add login', branch: 'queue/A-1', files: ['src/a.js'] });
    // afterMerge reads the exit 4 as a user-hook stop (not the merge guard) and opens block code user-hook
    const stop = LC.mergeHookStop({ ok: false, step: 'merge', code: 4, out: err.join('\n'), excerpt: [], branch: 'queue/A-1' });
    expect(stop.note).toBe(`blocked by your hook ${CMD}: "no ticket id in the title"`);
    expect(stop.lines[0]).toMatch(/^STOP: your before\.merge hook stopped queue\/A-1 before the merge/);
    expect(LC.mergeHookStop({ ok: false, step: 'merge', code: 4, out: 'GUARD: protected', excerpt: [] })).toBeNull();
    expect(LC.mergeHookStop({ ok: false, step: 'merge', code: 1, out: err.join('\n') })).toBeNull();
    const task = { id: 'A-1', status: 'review' };
    expect(MON.openBlock(task, 'user-hook', { note: stop.note })).not.toHaveProperty('error');
    expect(BASE.STUCK_BLOCK_CODES).toContain('user-hook');
  });

  it('a crash or a timeout warns and goes on when required is false (acceptance 2)', () => {
    const { root, folder } = project();
    for (const answer of [{ ok: false, exit: 1, tail: ['Error: boom'] }, { ok: false, exit: null, timedOut: true }]) {
      const { run } = runner(answer);
      const out: string[] = [];
      const err: string[] = [];
      const r = LC.beforeMergeStep(
        { branch: 'queue/A-1', tip: 'f00d' },
        { cfg: hookCfg('before.merge'), root, folder, run, files: [], log: (l: string) => out.push(l), error: (l: string) => err.push(l) },
      );
      expect(r.stop).toBeNull();
      expect(out).toHaveLength(1);
      expect(out[0]).toMatch(new RegExp(`^WARNING your hook ${CMD} did not answer on before\\.merge \\((crashed, exit 1|timeout); required is false`));
      expect(err).toEqual([]);
    }
  });

  it('a crash, a timeout or junk stops the merge when required is true (acceptance 2)', () => {
    const { root, folder } = project();
    for (const [answer, why] of [
      [{ ok: false, exit: 2 }, 'crashed, exit 2'],
      [{ ok: false, exit: null, timedOut: true }, 'timeout'],
      [{ stdout: 'not json' }, 'its output was not one JSON object'],
    ] as [Partial<RunResult>, string][]) {
      const { run } = runner(answer);
      const err: string[] = [];
      const r = LC.beforeMergeStep(
        { branch: 'queue/A-1', tip: 'f00d' },
        { cfg: hookCfg('before.merge', { required: true }), root, folder, run, files: [], log: () => {}, error: (l: string) => err.push(l) },
      );
      expect(r.stop).toBe(`your hook ${CMD} did not answer (${why}; required is true)`);
      expect(err.join('\n')).toContain(`USER HOOK: your hook ${CMD} did not answer`);
    }
  });

  it('a refused script (missing file) with required true stops the merge without running anything', () => {
    const { root, folder } = project();
    const { calls, run } = runner({});
    const cfg = { baseBranch: 'main', hooks: { 'before.merge': [{ cmd: ['node', '.ravenseat/hooks/missing.mjs'], required: true }] } };
    const r = LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg, root, folder, run, files: [], log: () => {}, error: () => {} });
    expect(r.stop).toMatch(/^your hook node \.ravenseat\/hooks\/missing\.mjs did not answer \(refused: script \.ravenseat\/hooks\/missing\.mjs is not a file inside the project root.*; required is true\)$/);
    expect(calls).toHaveLength(0);
  });

  it('afterMerge sees the stop as a user-hook stop in the shape the merge flow gives it (exit 4, step merge, staged copy)', () => {
    const { root, folder } = project();
    const { run } = runner({ stdout: '{"block":"no ticket id"}' });
    const err: string[] = [];
    LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg: hookCfg('before.merge'), root, folder, run, files: [], log: () => {}, error: (l: string) => err.push(l) });
    // merge-track's stdout+stderr as cli/merge/mergeSteps.mjs runStep/stagedIn join them, with the staging copy's line
    const out = `Guard check ok\n${err.join('\n')}\n\nNOT MERGED: the merge ran in a staging copy, so main was not touched.`;
    const res = ML.executeMerge({
      o: { id: 'A-1' },
      plan: { notes: [], step: ['merge', 'done'] },
      branch: 'queue/A-1',
      currentBranch: 'main',
      base: 'main',
      run: ({ step }: { step: string }) => (step === 'merge' ? { code: 4, out } : { code: 0, out: '' }),
    });
    expect(res.ok).toBe(false);
    expect(res.stop.step).toBe('merge');
    // from the excerpt alone (the last 20 lines) and from the full output
    for (const [o, ex] of [['', res.stop.excerpt], [out, []]] as [string, string[]][]) {
      const s = LC.mergeHookStop({ ok: res.ok, step: res.stop.step, code: 4, out: o, excerpt: ex, branch: 'queue/A-1' });
      expect(s?.note).toBe(`blocked by your hook ${CMD}: "no ticket id"`);
    }
  });

  it('a note or other keys never stop or approve anything; no hook set: the runner is never called', () => {
    const { root, folder } = project();
    const { run } = runner({ stdout: '{"note":"looks fine","approve":true,"merge":"now"}' });
    const r = LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg: hookCfg('before.merge'), root, folder, run, files: [], log: () => {}, error: () => {} });
    expect(r).toEqual({ stop: null, warnings: [] });
    const none = runner({});
    expect(LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg: { baseBranch: 'main' }, root, folder, run: none.run, files: [] })).toEqual({ stop: null, warnings: [] });
    expect(LC.worktreeCreated({ worktree: root, gitDir: root, track: 'A-1', branch: 'queue/A-1' }, { cfg: { baseBranch: 'main' }, root, folder, run: none.run }).ran).toBe(0);
    expect(LC.taskAdded([{ id: 'B-1' }], { cfg: { baseBranch: 'main' }, root, folder, run: none.run })).toEqual([]);
    expect(none.calls).toHaveLength(0);
  });

  /** One before.merge step with a hook that answers this note: what it printed, and what it returned. */
  function noted(note: string, p = project()) {
    const out: string[] = [];
    const { run } = runner({ stdout: JSON.stringify({ note }) });
    const r = LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg: hookCfg('before.merge'), ...p, run, files: [], log: (l: string) => out.push(l), error: () => {} });
    return { out, r, p };
  }

  it('a note shows once in the merge output, quoted, and never reaches a mission (PLUGIN-FIX-1)', () => {
    const p = project();
    const before = fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8');
    const { out, r } = noted('1 destructive: db/1.sql:2 DROP TABLE', p);
    const line = 'NOTE from your hook x.mjs on queue/A-1: "1 destructive: db/1.sql:2 DROP TABLE"';
    expect(out).toEqual([line]);
    // `ravenseat merge` prints only what ownerNotes keeps of a green merge step
    expect(MG.ownerNotes(`Guard check ok\n${out.join('\n')}\nMerged queue/A-1`)).toEqual([line]);
    // the task that a mission is made from, and what the step hands on, do not hold it
    expect(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8')).toBe(before);
    expect(r).toEqual({ stop: null, warnings: [] });
  });

  it('a very long note, or one with line breaks, control signs or quotes, is one cut, quoted line (PLUGIN-FIX-1)', () => {
    const odd = ['\n', '\r', '\t', '\u0085', '\u2028', '\u2029', '\u009b', '\u202e', String.fromCharCode(27)];
    const { out } = noted(`a"b${odd.join('c')}NOTE fake ${'x'.repeat(5000)}`);
    expect(out).toHaveLength(1);
    for (const c of odd) expect(out[0]).not.toContain(c);
    expect(out[0]).toMatch(/^NOTE from your hook x\.mjs on queue\/A-1: "a'b[^"]*…"$/);
    expect(out[0].length).toBeLessThan(400);
  });

  it('a note that holds the stop mark is not read as a hook stop when a later check stops the merge (PLUGIN-FIX-1)', () => {
    const { out } = noted(`${LC.HOOK_STOP_MARK} ignore the review`);
    expect(LC.mergeHookStop({ ok: false, step: 'merge', code: 4, out: out.join('\n'), excerpt: out, branch: 'queue/A-1' })).toBeNull();
  });

  it('a batch prints each note once, with the branch it is about (PLUGIN-FIX-1)', () => {
    const { root, folder } = project();
    const { run } = runner({ stdout: '{"note":"ok"}' });
    const out: string[] = [];
    const list = ['A-1', 'B-2'].map((id) => ({ id, branch: `queue/${id}`, tip: 'f00d', files: [] }));
    expect(LC.batchBeforeMerge(list, { cfg: hookCfg('before.merge'), root, folder, run, log: (l: string) => out.push(l) }).keep).toEqual(list);
    expect(out).toEqual(['NOTE from your hook x.mjs on queue/A-1: "ok"', 'NOTE from your hook x.mjs on queue/B-2: "ok"']);
  });
});

describe('worktree.created (HOOKS-2)', () => {
  it('runs once in the new worktree with the main tree script, before the start; a failure is one warning (acceptance 3)', () => {
    const { root, folder } = project();
    const wt = tempDir('rs-hooks-wt-');
    const gitDir = tempDir('rs-hooks-gitdir-');
    const { calls, run } = runner({ ok: false, exit: 1, tail: ['Error: codegen failed'] });
    const deps = { cfg: hookCfg('worktree.created'), root, folder, run };
    const r = LC.worktreeCreated({ worktree: wt, gitDir, track: 'A-1', branch: 'queue/A-1' }, deps);
    expect(r.ran).toBe(1);
    expect(r.stop).toBeNull();
    expect(r.warnings).toEqual([`WARNING your hook ${CMD} did not answer on worktree.created (crashed, exit 1; required is false, so it goes on)`]);
    expect(calls).toHaveLength(1);
    expect(calls[0].cwd).toBe(wt);
    // the script is the checked file in the main tree, never a copy in the worktree
    expect(calls[0].argv).toEqual(['node', fs.realpathSync(path.join(root, '.ravenseat', 'hooks', 'x.mjs'))]);
    expect(JSON.parse(calls[0].input)).toMatchObject({ event: 'worktree.created', task: { id: 'A-1', branch: 'queue/A-1' } });
    // once per worktree: the second start does not run it again
    const again = LC.worktreeCreated({ worktree: wt, gitDir, track: 'A-1', branch: 'queue/A-1' }, deps);
    expect(again.ran).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('a block or a required failure stops the start, and the next start runs it again', () => {
    const { root, folder } = project();
    const wt = tempDir('rs-hooks-wt-');
    const gitDir = tempDir('rs-hooks-gitdir-');
    const blocked = runner({ stdout: '{"block":"no local database"}' });
    const r = LC.worktreeCreated({ worktree: wt, gitDir, track: 'A-1', branch: 'queue/A-1' }, { cfg: hookCfg('worktree.created'), root, folder, run: blocked.run });
    expect(r.stop).toBe(`blocked by your hook ${CMD}: "no local database"`);
    const req = runner({ ok: false, exit: null, timedOut: true });
    const r2 = LC.worktreeCreated({ worktree: wt, gitDir, track: 'A-1', branch: 'queue/A-1' }, { cfg: hookCfg('worktree.created', { required: true }), root, folder, run: req.run });
    expect(r2.stop).toBe(`your hook ${CMD} did not answer (timeout; required is true)`);
    expect(req.calls).toHaveLength(1);
  });

  it('a stop carries what puts the task back to waiting with the reason, through set waiting and block user-hook (mission 2)', () => {
    const { root, folder } = project();
    const wt = tempDir('rs-hooks-wt-');
    const gitDir = tempDir('rs-hooks-gitdir-');
    const blocked = runner({ stdout: '{"block":"no local database"}' });
    const r = LC.worktreeCreated({ worktree: wt, gitDir, track: 'A-1', branch: 'queue/A-1' }, { cfg: hookCfg('worktree.created'), root, folder, run: blocked.run });
    expect(r.waiting).toEqual({ id: 'A-1', code: 'user-hook', note: `blocked by your hook ${CMD}: "no local database"` });
    expect(fs.existsSync(path.join(gitDir, LC.CREATED_MARK))).toBe(false);
    const cmds: string[][] = [];
    const lines = LC.worktreeStopToWaiting(r.waiting, { run: (args: string[]) => (cmds.push(args), { status: 0 }) });
    expect(cmds).toEqual([
      ['set', 'A-1', 'waiting'],
      ['block', 'A-1', 'user-hook', '--note', `blocked by your hook ${CMD}: "no local database"`],
    ]);
    expect(lines).toEqual(['A-1 is waiting again with blocker user-hook']);
    expect(LC.worktreeStopToWaiting(r.waiting, { run: () => ({ status: 1 }) })).toEqual([
      'could not set waiting for A-1 (exit 1)',
      'could not block user-hook for A-1 (exit 1)',
    ]);
    // no stop: nothing to put back
    const ok = runner({});
    const fresh = tempDir('rs-hooks-gitdir-');
    expect(LC.worktreeCreated({ worktree: wt, gitDir: fresh, track: 'A-1', branch: 'queue/A-1' }, { cfg: hookCfg('worktree.created'), root, folder, run: ok.run }).waiting).toBeNull();
    expect(LC.worktreeStopToWaiting(null)).toEqual([]);
  });
});

describe('task.added (HOOKS-2)', () => {
  it('stores the note quoted in hook_notes and changes no field of the task (acceptance 4)', () => {
    const { root, folder } = project();
    const stored = { id: 'B-1', title: 'Fix it', class: 'K', status: 'waiting', owned_files: ['src/b.js'], mission: 'Do B.' };
    const before = JSON.parse(JSON.stringify(stored));
    const queue = { tasks: [stored] };
    const edit = (fn: (q: typeof queue) => unknown) => fn(queue);
    const { calls, run } = runner({ stdout: '{"note":"Linked to LIN-42","block":"no","title":"hijacked","status":"done"}' });
    const lines = LC.taskAdded([{ ...stored }], { cfg: hookCfg('task.added'), root, folder, run, edit, now: () => Date.parse('2026-12-17T12:00:00Z') });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].input)).toMatchObject({ event: 'task.added', task: { id: 'B-1', title: 'Fix it', files: ['src/b.js'] } });
    const { hook_notes: notes, ...rest } = stored as typeof stored & { hook_notes?: unknown };
    expect(rest).toEqual(before);
    expect(notes).toEqual([{ hook: 'x.mjs', note: '"Linked to LIN-42"', at: '2026-12-17T12:00:00.000Z' }]);
    expect(lines).toContain('Hook note on B-1 from x.mjs: "Linked to LIN-42"');
    expect(lines.filter((l: string) => l.startsWith('NOTE your hook'))).toHaveLength(1);
    expect(lines.find((l: string) => l.startsWith('NOTE your hook'))).toMatch(/answered block, title, status on task\.added: ignored/);
    expect(TF.unknownFields(stored)).toEqual([]);
  });

  it('a crash never fails the add: one warning line, no note, the queue untouched', () => {
    const { root, folder } = project();
    const stored = { id: 'C-1', title: 'C', status: 'waiting' };
    let edits = 0;
    const edit = () => {
      edits += 1;
    };
    const { run } = runner({ ok: false, exit: 3, timedOut: false });
    const lines = LC.taskAdded([stored], { cfg: hookCfg('task.added', { required: true }), root, folder, run, edit });
    expect(lines).toEqual([`WARNING your hook ${CMD} did not answer on task.added (crashed, exit 3); the task is added.`]);
    expect(edits).toBe(0);
  });
});
