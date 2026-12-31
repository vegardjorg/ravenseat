// =============================================================
// userHooksMay.test.ts: the declared hook powers (HOOKS-3, lib/userHookPowers.js, the may list in lib/userHooks.js,
// the call points in lib/lifecycle.js).
//
// Locks: (1) a hook with no may word changes nothing for approve, grant or answer and gets ONE hooks.log row naming the
// missing word; (2) may approve on before.merge passes a review hold and the merge holds, recorded as hook:<name>,
// never owner; (3) may answer resolves an owner question as hook:<name>, and the board's "Decided" row and the task
// history show it as the hook's; (4) a push request runs the push guard's own checks (secret scan, push-check verdict)
// and is refused with the guard's reason; (5) doctor lists each hook with a may list and its powers; (6) the config
// check refuses an unknown may word.
// Unit level: no child process (the hook runner, the queue command, the guard and git push are stubs; the queue logic
// the stubs call is the real lib/queueLogic.js on an in-memory queue).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const UH = require(`${LIB}/userHooks.js`);
const UP = require(`${LIB}/userHookPowers.js`);
const LC = require(`${LIB}/lifecycle.js`);
const L = require(`${LIB}/queueLogic.js`);
const RH = require(`${LIB}/logic/reviewHold.js`);
const PG = require(`${LIB}/pushGuard.js`);
const DEC = require(`${LIB}/queueDecisions.js`);
const TH = require(`${LIB}/taskHistory.js`);

const temps: string[] = [];
function tempDir() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hookmay-')));
  temps.push(d);
  return d;
}
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

/** A project root with one hook script, and a data folder. */
function project() {
  const root = tempDir();
  fs.mkdirSync(path.join(root, '.ravenseat', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(root, '.ravenseat', 'hooks', 'x.mjs'), '// hook\n');
  const folder = path.join(root, 'data');
  fs.mkdirSync(folder, { recursive: true });
  return { root, folder };
}
const CMD = ['node', '.ravenseat/hooks/x.mjs'];
const cfgOf = (event: string, extra: object = {}) => ({ baseBranch: 'main', remote: 'origin', hooks: { [event]: [{ cmd: CMD, ...extra }] } });
const answering = (obj: object) => () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout: `${JSON.stringify(obj)}\n` });
const readLog = (folder: string) =>
  fs.existsSync(path.join(folder, UH.LOG_FILE))
    ? fs.readFileSync(path.join(folder, UH.LOG_FILE), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
const NOW = Date.parse('2026-12-17T12:00:00Z');

/** A queue with A-1 held in review by the owner and one open merge hold. */
function heldQueue() {
  return {
    tasks: [
      {
        id: 'A-1',
        title: 'Add login',
        class: 'K',
        status: 'review',
        branch: 'queue/A-1',
        owned_files: ['src/a.js'],
        parked: { by: 'owner', at: '2026-12-17T10:00:00.000Z', reason: 'look first' },
        merge_waiting_on: ['A-1.merge-hold'],
      },
    ],
    question: { 'A-1.merge-hold': { text: 'Merge A-1?' }, 'Q-1': { text: 'Vendor A or B?' } },
    resolved: [] as string[],
    resolutions: {} as Record<string, { by: string | null; answer: string | null; time: string }>,
  };
}

/** The queue command, run with the real queue logic on the in-memory queue (what `ravenseat continue/resolve` call). */
function queueRunner(queue: ReturnType<typeof heldQueue>) {
  const calls: string[][] = [];
  const run = (args: string[]) => {
    calls.push(args);
    const by = args[args.indexOf('--by') + 1];
    if (args[0] === 'continue') {
      const s = L.continue(queue, [args[1]], { by, byHand: true });
      return { status: s.error.length ? 1 : 0, stderr: s.error.join('; ') };
    }
    if (args[0] === 'resolve') {
      const s = L.resolve(queue, [args[1]], { answer: args[args.indexOf('--answer') + 1], by, now: new Date(NOW).toISOString() });
      return { status: s.error.length ? 1 : 0, stderr: s.error.join('; ') };
    }
    return { status: 0 };
  };
  return { calls, run };
}

/** A payload file for the detached runner (fireMain). */
function jobFile(folder: string, root: string, event: string) {
  const file = path.join(folder, `job-${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(file, JSON.stringify({ event, payload: { schema: UH.SCHEMA, event }, folder, root }));
  return file;
}

describe('the may list in the config', () => {
  it('keeps the known words and refuses an unknown one (the entry is left out)', () => {
    const { hooks, errors } = UH.readHooks({
      hooks: {
        'before.merge': [{ cmd: CMD, may: ['answer', 'approve', 'approve'] }, { cmd: ['node', 'b.mjs'], may: ['approve', 'merge-anything'] }],
        'after.merge': [{ cmd: CMD, may: 'push' }],
      },
    });
    expect(hooks['before.merge']).toEqual([{ cmd: CMD, timeoutSec: 30, required: false, name: 'x.mjs', may: ['approve', 'answer'] }]);
    expect(errors.some((e: string) => e.includes('may has unknown word(s) "merge-anything"'))).toBe(true);
    expect(errors.some((e: string) => e.includes('hooks.after.merge[0].may must be a list'))).toBe(true);
    expect(hooks['after.merge']).toBeUndefined();
  });

  it('records a hook as hook:<name>, never as an owner name', () => {
    expect(UP.byOf('x.mjs')).toBe('hook:x.mjs');
    expect(UP.byOf('owner')).toBe('hook:owner');
    expect(['owner', 'theBoard']).not.toContain(UP.byOf('owner'));
    expect(RH.holdActorError(UP.byOf('x.mjs'), [])).toBeNull();
  });
});

describe('acceptance 1: no may word, nothing changes, one log line naming it', () => {
  it('before.merge: approve and grant change nothing; one hooks.log row names approve and grant-files', () => {
    const { root, folder } = project();
    const queue = heldQueue();
    const before = JSON.stringify(queue);
    const { calls, run: queueRun } = queueRunner(queue);
    const lines: string[] = [];
    const r = LC.beforeMergeStep(
      { branch: 'queue/A-1', tip: 'f00d' },
      { cfg: cfgOf('before.merge'), root, folder, run: answering({ approve: true, grant: ['src/b.js'] }), queueRun, files: [], log: (l: string) => lines.push(l), now: () => NOW },
    );
    expect(r.stop).toBeNull();
    expect(calls).toEqual([]);
    expect(JSON.stringify(queue)).toBe(before);
    const rows = readLog(folder).filter((x: { result: string }) => x.result === 'power-refused');
    expect(rows).toHaveLength(1);
    expect(rows[0].detail).toMatch(/its may list has no "approve", "grant-files": nothing changed/);
    expect(rows[0].by).toBe('hook:x.mjs');
    expect(lines.filter((l) => l.startsWith('NOTE your hook x.mjs answered approve, grant-files'))).toHaveLength(1);
  });

  it('beforeMergeApprove does not run a hook that has no approve or grant-files', () => {
    const { root, folder } = project();
    const queue = heldQueue();
    let ran = 0;
    const task = queue.tasks[0];
    const out = LC.beforeMergeApprove(task, { cfg: cfgOf('before.merge'), root, folder, run: () => (ran++, answering({ approve: true })()), read: () => queue, files: [] });
    expect(ran).toBe(0);
    expect(out).toBe(task);
    expect(RH.mergeRefusal(out, { now: NOW })).toMatch(/A held task does not merge/);
  });

  it('owner.needed: an answer from a hook with no may list changes nothing; one row names "answer"', async () => {
    const { root, folder } = project();
    const queue = heldQueue();
    const { calls, run: queueRun } = queueRunner(queue);
    await UH.fireMain(jobFile(folder, root, 'owner.needed'), {
      cfg: cfgOf('owner.needed'),
      run: answering({ answer: { id: 'Q-1', text: 'Vendor B' } }),
      powers: { run: queueRun, queue, now: () => NOW },
    });
    expect(calls).toEqual([]);
    expect(queue.resolved).toEqual([]);
    const rows = readLog(folder).filter((x: { result: string }) => x.result === 'power-refused');
    expect(rows).toHaveLength(1);
    expect(rows[0].detail).toMatch(/its may list has no "answer"/);
  });
});

describe('acceptance 2: may approve on before.merge passes the holds, as hook:<name>', () => {
  it('continues the review hold and resolves the merge hold with --by hook:x.mjs; nothing says owner', () => {
    const { root, folder } = project();
    const queue = heldQueue();
    const { calls, run: queueRun } = queueRunner(queue);
    const lines: string[] = [];
    const task = queue.tasks[0];
    expect(RH.mergeRefusal(task, { now: NOW })).not.toBeNull();
    const out = LC.beforeMergeApprove(task, {
      cfg: cfgOf('before.merge', { may: ['approve'] }),
      root,
      folder,
      run: answering({ approve: true, note: 'tests are green upstream' }),
      queueRun,
      read: () => queue,
      files: ['src/a.js'],
      log: (l: string) => lines.push(l),
      now: () => NOW,
    });
    expect(calls).toEqual([
      ['continue', 'A-1', '--by', 'hook:x.mjs'],
      ['resolve', 'A-1.merge-hold', '--answer', 'Approved by your hook x.mjs', '--by', 'hook:x.mjs'],
    ]);
    expect(RH.mergeRefusal(out, { now: NOW })).toBeNull();
    expect(queue.resolved).toContain('A-1.merge-hold');
    expect(queue.resolutions['A-1.merge-hold'].by).toBe('hook:x.mjs');
    expect(Object.values(queue.resolutions).map((x) => x.by)).not.toContain('owner');
    const rows = readLog(folder).filter((x: { result: string }) => x.result === 'power');
    expect(rows.map((x: { by: string }) => x.by)).toEqual(['hook:x.mjs', 'hook:x.mjs']);
    expect(lines.every((l) => l.startsWith('HOOK: your hook x.mjs (approve)'))).toBe(true);
    // The late run in merge-track only vets: no second change, no refusal row.
    const again = queueRunner(queue);
    LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg: cfgOf('before.merge', { may: ['approve'] }), root, folder, run: answering({ approve: true }), queueRun: again.run, files: [], log: () => undefined });
    expect(again.calls).toEqual([]);
    expect(readLog(folder).filter((x: { result: string }) => x.result === 'power-refused')).toHaveLength(0);
  });

  it('a grant on worktree.created goes through edit --add-files --by hook:<name>', () => {
    const { root, folder } = project();
    const wt = tempDir();
    const gitDir = tempDir();
    const { calls, run: queueRun } = queueRunner(heldQueue());
    const r = LC.worktreeCreated(
      { worktree: wt, gitDir, track: 'A-1', branch: 'queue/A-1' },
      { cfg: cfgOf('worktree.created', { may: ['grant-files'] }), root, folder, run: answering({ grant: ['src/new.js', 'tests/new.test.ts'] }), queueRun },
    );
    expect(r.stop).toBeNull();
    expect(calls).toEqual([['edit', 'A-1', '--add-files', 'src/new.js,tests/new.test.ts', '--by', 'hook:x.mjs']]);
  });
});

describe('acceptance 3: may answer resolves an owner question as hook:<name>', () => {
  it('resolves through resolve --by hook:x.mjs; the board and the history show it as the hook\'s', async () => {
    const { root, folder } = project();
    const queue = heldQueue();
    const { calls, run: queueRun } = queueRunner(queue);
    await UH.fireMain(jobFile(folder, root, 'owner.needed'), {
      cfg: cfgOf('owner.needed', { may: ['answer'] }),
      run: answering({ answer: { id: 'Q-1', text: 'Vendor B' } }),
      powers: { run: queueRun, queue, now: () => NOW },
    });
    expect(calls).toEqual([['resolve', 'Q-1', '--answer', 'Vendor B', '--by', 'hook:x.mjs']]);
    expect(queue.resolutions['Q-1']).toMatchObject({ answer: 'Vendor B', by: 'hook:x.mjs' });
    const decided = DEC.decidedToday(queue, { now: NOW + 1000 }).find((d: { id: string }) => d.id === 'Q-1');
    expect(decided.by).toBe('hook:x.mjs');
    expect(decided.what).toBe('Vendor B (answered by your hook x.mjs)');
    const byOwner = { resolutions: { 'Q-1': { ...queue.resolutions['Q-1'], answer: 'Vendor A', by: 'owner' } } };
    expect(DEC.decidedToday(byOwner, { now: NOW + 1000 })[0].what).toBe('Vendor A');
    const hist = JSON.stringify(TH.taskHistory({ task: { ...queue.tasks[0], waiting_on: ['Q-1'] }, queue, now: NOW + 1000 }));
    expect(hist).toMatch(/Q-1 answered/);
    expect(hist).not.toMatch(/Q-1 answered by you/);
  });

  it('an answer to a question that is not in the queue, or already resolved, changes nothing (one line)', () => {
    const queue = heldQueue();
    queue.resolved.push('Q-1');
    const { calls, run } = queueRunner(queue);
    const entry = { name: 'x.mjs', may: ['answer'] };
    const r = UP.applySync('owner.needed', [{ entry, stdout: JSON.stringify({ answer: { id: 'Q-1', text: 'B' } }) }, { entry, stdout: JSON.stringify({ answer: { id: 'Q-9', text: 'B' } }) }], { queue, run, log: () => undefined });
    expect(calls).toEqual([]);
    expect(r.lines).toEqual([
      'your hook x.mjs answered Q-1, which is already resolved: nothing changed',
      'your hook x.mjs answered Q-9, which is not a question in the queue: nothing changed',
    ]);
  });
});

describe('acceptance 4: a push request runs the push guard\'s checks', () => {
  const MIG = { pushCommand: null, environmentFile: null, allowedEnvironment: [] };
  const guard = (context: object) => (command: string) => PG.assess(command, { baseBranch: 'main', migrations: MIG, deployCommands: [], mainSession: true, ...context });
  const entry = { name: 'x.mjs', may: ['push'] };
  const asked = [{ entry, stdout: '{"push":true}' }];

  it('the secret scan finds something: refused with the guard\'s reason, nothing pushed', async () => {
    const pushed: string[][] = [];
    const rows: { result: string; detail: string }[] = [];
    const r = await UP.applyAll('after.merge', asked, {
      cfg: { baseBranch: 'main', remote: 'origin' },
      root: '/p',
      decide: guard({ secretQuestion: () => 'Possible secret: src/a.js:3 (aws key).' }),
      push: (argv: string[]) => (pushed.push(argv), { status: 0 }),
      log: (row: { result: string; detail: string }) => rows.push(row),
    });
    expect(pushed).toEqual([]);
    expect(r.lines[0]).toMatch(/the push guard refused it: .*Possible secret: src\/a\.js:3/);
    expect(rows).toHaveLength(1);
    expect(rows[0].result).toBe('power-refused');
  });

  it('push-check says BLOCKED (no green proof): refused with the guard\'s reason', async () => {
    const pushed: string[][] = [];
    const blocked = () => PG.pushVerdictReason({ verdict: { verdict: 'BLOCKED', reason: 'the full gate is red on the tip' }, base: 'main', tip: 'abcdef1234' });
    const r = await UP.applyAll('after.merge', asked, {
      cfg: { baseBranch: 'main' },
      root: '/p',
      decide: guard({ pushVerdict: blocked }),
      push: (argv: string[]) => (pushed.push(argv), { status: 0 }),
      log: () => undefined,
    });
    expect(pushed).toEqual([]);
    expect(r.lines[0]).toMatch(/push-check says BLOCKED for main at abcdef1: the full gate is red on the tip/);
  });

  it('the guard finds nothing: one plain push of the base (the guard\'s argv rules)', async () => {
    const pushed: string[][] = [];
    const seen: string[] = [];
    const r = await UP.applyAll('after.merge', [...asked, ...asked], {
      cfg: { baseBranch: 'main', remote: 'origin' },
      root: '/p',
      decide: (c: string) => (seen.push(c), guard({ secretQuestion: () => null, pushVerdict: () => null })(c)),
      push: (argv: string[]) => (pushed.push(argv), { status: 0 }),
      log: () => undefined,
    });
    expect(seen).toEqual(['git push origin main']);
    expect(pushed).toEqual([['push', 'origin', 'main']]);
    expect(r.changed).toBe(1);
  });

  it('a push without may push never reaches the guard', async () => {
    let judged = 0;
    const r = await UP.applyAll('after.merge', [{ entry: { name: 'x.mjs' }, stdout: '{"push":true}' }], {
      cfg: { baseBranch: 'main' },
      root: '/p',
      decide: () => (judged++, null),
      push: () => ({ status: 0 }),
      log: () => undefined,
    });
    expect(judged).toBe(0);
    expect(r.lines[0]).toMatch(/its may list has no "push"/);
  });

  it('through the detached runner (fireMain) on after.merge', async () => {
    const { root, folder } = project();
    const pushed: string[][] = [];
    await UH.fireMain(jobFile(folder, root, 'after.merge'), {
      cfg: cfgOf('after.merge', { may: ['push'] }),
      run: answering({ push: true }),
      powers: { decide: guard({ secretQuestion: () => 'Possible secret: x.' }), push: (argv: string[]) => (pushed.push(argv), { status: 0 }) },
    });
    expect(pushed).toEqual([]);
    expect(readLog(folder).some((x: { result: string; power: string }) => x.result === 'power-refused' && x.power === 'push')).toBe(true);
  });
});

describe('acceptance 5: doctor lists every hook with a may list', () => {
  it('one OK row per such hook, with its powers; none for a hook without one', () => {
    const { root } = project();
    const rows = UH.doctorRows(
      {
        hooks: {
          'before.merge': [{ cmd: [process.execPath, '.ravenseat/hooks/x.mjs'], may: ['approve', 'grant-files'] }],
          'owner.needed': [{ cmd: [process.execPath, '.ravenseat/hooks/x.mjs'], may: ['answer'] }],
          'after.merge': [{ cmd: [process.execPath, '.ravenseat/hooks/x.mjs'] }],
        },
      },
      root,
    );
    const may = rows.filter((r: { message: string }) => / may /.test(r.message));
    expect(may.map((r: { message: string }) => r.message)).toEqual([
      'before.merge: x.mjs may approve, grant-files (recorded as hook:x.mjs, never as you)',
      'owner.needed: x.mjs may answer (recorded as hook:x.mjs, never as you)',
    ]);
    expect(UP.setupLine(UH.readHooks({ hooks: { 'before.merge': [{ cmd: CMD, may: ['approve'] }] } }).hooks)).toMatch(/^Hooks that can approve: x\.mjs \(before\.merge; may approve\)/);
    expect(UP.setupLine({})).toBeNull();
  });
});

describe('fix round 1: hook output never becomes a CLI flag', () => {
  const entry = { name: 'x.mjs', may: ['answer', 'grant-files'] };
  const task = { id: 'A-1' };
  const tryOne = (event: string, obj: object) => {
    const queue = heldQueue();
    const { calls, run } = queueRunner(queue);
    const rows: { result: string; detail: string }[] = [];
    UP.applySync(event, [{ entry, stdout: JSON.stringify(obj) }], { queue, task, run, log: (r: { result: string; detail: string }) => rows.push(r), now: () => NOW });
    return { calls, rows, queue };
  };

  it.each(['--by', ' --by', '--early', '--keep', '-x owner'])('answer text %j is refused: no queue command, one power-refused row', (text) => {
    const { calls, rows, queue } = tryOne('owner.needed', { answer: { id: 'Q-1', text } });
    expect(calls).toEqual([]);
    expect(queue.resolved).toEqual([]);
    expect(rows).toHaveLength(1);
    expect(rows[0].result).toBe('power-refused');
    expect(rows[0].detail).toMatch(/neither may start with "-"/);
  });

  it.each(['-Q', '--by', ' -Q-1'])('question id %j is refused', (id) => {
    const { calls, rows } = tryOne('owner.needed', { answer: { id, text: 'Vendor B' } });
    expect(calls).toEqual([]);
    expect(rows.map((r) => r.result)).toEqual(['power-refused']);
  });

  it.each([[[' --x']], [['src/a.js', '--by']], [['-']]])('grant %j is refused as a whole', (grant) => {
    const { calls, rows } = tryOne('worktree.created', { grant });
    expect(calls).toEqual([]);
    expect(rows.map((r) => r.result)).toEqual(['power-refused']);
    expect(rows[0].detail).toMatch(/none may start with "-"/);
  });

  it('argValue is the one gate: trims, refuses empty and a leading dash; the id pattern never starts with "-"', () => {
    expect(UP.argValue('  src/a.js ')).toBe('src/a.js');
    expect(UP.argValue(' --by')).toBeNull();
    expect(UP.argValue('')).toBeNull();
    expect(UP.argValue(7)).toBeNull();
    expect(UP.QUESTION_ID.test('-Q')).toBe(false);
    expect(UP.QUESTION_ID.test('Q-1')).toBe(true);
    // planOf refuses a hand-made request too (a later caller that skips requestsOf).
    const queue = heldQueue();
    expect(UP.planOf('answer', entry, { answer: { id: 'Q-1', text: '--early' } }, { queue }).commands).toEqual([]);
    expect(UP.planOf('grant', entry, { grant: ['--by'] }, { task }).commands).toEqual([]);
  });

  it('a clean answer and grant still run (trimmed)', () => {
    expect(tryOne('owner.needed', { answer: { id: ' Q-1 ', text: '  Vendor B ' } }).calls).toEqual([['resolve', 'Q-1', '--answer', 'Vendor B', '--by', 'hook:x.mjs']]);
    expect(tryOne('worktree.created', { grant: [' src/n.js '] }).calls).toEqual([['edit', 'A-1', '--add-files', 'src/n.js', '--by', 'hook:x.mjs']]);
  });
});

describe('fix round 1: a hook answer enters the mission as HOOK_ANSWER, never OWNER_ANSWER', () => {
  const waiting = () => ({ tasks: [{ id: 'B-1', status: 'waiting', waiting_on: ['Q-1'], bonus: [] as { text: string }[] }] });
  const texts = (q: ReturnType<typeof waiting>) => q.tasks[0].bonus.map((b) => b.text);

  it('by hook:<name>: HOOK_ANSWER <q> (hook:<name>): <text>, once', () => {
    const q = waiting();
    expect(L.ownerAnswerBonus(q, ['Q-1'], 'Vendor B', '2026-12-17T12:00:00.000Z', { by: 'hook:x.mjs' })).toEqual([{ id: 'B-1', sp: 'Q-1' }]);
    expect(L.ownerAnswerBonus(q, ['Q-1'], 'Vendor B', '2026-12-17T12:00:00.000Z', { by: 'hook:x.mjs' })).toEqual([]);
    expect(texts(q)).toEqual(['HOOK_ANSWER Q-1 (hook:x.mjs): Vendor B']);
  });

  it('the owner (or no by) is unchanged: OWNER_ANSWER <q> (<date>): <text>', () => {
    for (const by of ['owner', null]) {
      const q = waiting();
      L.ownerAnswerBonus(q, ['Q-1'], 'Vendor A', '2026-12-17T12:00:00.000Z', { by });
      expect(texts(q)).toEqual(['OWNER_ANSWER Q-1 (2026-12-17): Vendor A']);
    }
    const q = waiting();
    L.ownerAnswerBonus(q, ['Q-1'], 'Vendor A', '2026-12-17T12:00:00.000Z');
    expect(texts(q)).toEqual(['OWNER_ANSWER Q-1 (2026-12-17): Vendor A']);
  });
});

describe('fix round 1: a hook vetted by beforeMergeApprove gets one refusal row, not two', () => {
  it('may approve, answers approve and grant: the early run logs grant-files once; the late merge-track run adds none', () => {
    const { root, folder } = project();
    const queue = heldQueue();
    const { run: queueRun } = queueRunner(queue);
    const cfg = cfgOf('before.merge', { may: ['approve'] });
    const run = answering({ approve: true, grant: ['src/b.js'] });
    LC.beforeMergeApprove(queue.tasks[0], { cfg, root, folder, run, queueRun, read: () => queue, files: [], log: () => undefined, now: () => NOW });
    const refused = () => readLog(folder).filter((x: { result: string }) => x.result === 'power-refused');
    expect(refused()).toHaveLength(1);
    expect(refused()[0].detail).toMatch(/no "grant-files"/);
    LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg, root, folder, run, queueRun, files: [], log: () => undefined, now: () => NOW + 60_000 });
    expect(refused()).toHaveLength(1);
    // Without the early run (or long after it), the late run logs its own row.
    LC.beforeMergeStep({ branch: 'queue/A-1', tip: 'f00d' }, { cfg, root, folder, run, queueRun, files: [], log: () => undefined, now: () => NOW + 3_600_000 });
    expect(refused()).toHaveLength(2);
  });
});

describe('HOOKS-5: a hook that crashes or blocks runs none of its powers', () => {
  const crashed = (obj: object) => () => ({ ok: false, exit: 1, timedOut: false, durationSec: 0.1, tail: ['boom'], stdout: `${JSON.stringify(obj)}\n` });
  const powered = (extra: object = {}) => cfgOf('before.merge', { may: ['approve', 'grant-files'], ...extra });

  it.each([
    ['blocks', answering({ approve: true, grant: ['src/b.js'], block: 'not yet' })],
    ['crashes', crashed({ approve: true, grant: ['src/b.js'] })],
  ])('beforeMergeApprove: a powered hook that %s approves and grants nothing; the queue is unchanged', (_what, run) => {
    const { root, folder } = project();
    const queue = heldQueue();
    const before = JSON.stringify(queue);
    const { calls, run: queueRun } = queueRunner(queue);
    const task = queue.tasks[0];
    const out = LC.beforeMergeApprove(task, { cfg: powered({ required: true }), root, folder, run, queueRun, read: () => queue, files: [], log: () => undefined, now: () => NOW });
    expect(calls).toEqual([]);
    expect(JSON.stringify(queue)).toBe(before);
    expect(RH.mergeRefusal(out, { now: NOW })).toMatch(/A held task does not merge/);
    expect(readLog(folder).filter((x: { result: string }) => x.result === 'power')).toHaveLength(0);
  });

  it('beforeMergeStep: a blocking hook stops and vets no power (no power row)', () => {
    const { root, folder } = project();
    const lines: string[] = [];
    const r = LC.beforeMergeStep(
      { branch: 'queue/A-1', tip: 'f00d' },
      { cfg: cfgOf('before.merge'), root, folder, run: answering({ approve: true, block: 'no' }), files: [], log: (l: string) => lines.push(l), error: () => undefined, now: () => NOW + 3_600_000 },
    );
    expect(r.stop).toMatch(/blocked by your hook node \.ravenseat\/hooks\/x\.mjs: "no"/);
    expect(readLog(folder).filter((x: { result: string }) => x.result.startsWith('power'))).toHaveLength(0);
    expect(lines.filter((l) => l.startsWith('NOTE'))).toEqual([]);
  });

  it('worktree.created: a crashed hook with may grant-files (required false) grants nothing', () => {
    const { root, folder } = project();
    const { calls, run: queueRun } = queueRunner(heldQueue());
    const r = LC.worktreeCreated(
      { worktree: tempDir(), gitDir: tempDir(), track: 'A-1', branch: 'queue/A-1' },
      { cfg: cfgOf('worktree.created', { may: ['grant-files'] }), root, folder, run: crashed({ grant: ['src/new.js'] }), queueRun },
    );
    expect(r.stop).toBeNull();
    expect(calls).toEqual([]);
  });

  it('owner.needed (fireMain): a crashed hook with may answer resolves nothing', async () => {
    const { root, folder } = project();
    const queue = heldQueue();
    const { calls, run: queueRun } = queueRunner(queue);
    await UH.fireMain(jobFile(folder, root, 'owner.needed'), {
      cfg: cfgOf('owner.needed', { may: ['answer'] }),
      run: crashed({ answer: { id: 'Q-1', text: 'Vendor B' } }),
      powers: { run: queueRun, queue, now: () => NOW },
    });
    expect(calls).toEqual([]);
    expect(queue.resolved).toEqual([]);
  });

  it('runSync: runs holds only hooks that answered and did not block', () => {
    const { root, folder } = project();
    const cfg = { baseBranch: 'main', hooks: { 'before.merge': [{ cmd: CMD }, { cmd: ['node', '.ravenseat/hooks/x.mjs', 'b'] }] } };
    const answers = [crashed({ approve: true }), answering({ approve: true })];
    let i = 0;
    const r = LC.runSync('before.merge', { task: { id: 'A-1' } }, { cfg, root, folder, run: () => answers[i++]() });
    expect(r.ran).toBe(2);
    expect(r.runs).toHaveLength(1);
    expect(r.runs[0].entry.cmd).toEqual(['node', '.ravenseat/hooks/x.mjs', 'b']);
  });
});

describe('HOOKS-5: merge --batch runs before.merge for each task (batchBeforeMerge)', () => {
  const two = [
    { id: 'A-1', branch: 'queue/A-1', tip: 'a1', files: ['src/a.js'] },
    { id: 'B-1', branch: 'queue/B-1', tip: 'b1', files: ['src/b.js'] },
  ];
  const input = (o: { input?: string }) => JSON.parse(String(o.input ?? '{}'));

  it('a required hook that fails stops its task: it leaves the batch with the hook\'s reason, the other stays', () => {
    const { root, folder } = project();
    const seen: string[] = [];
    const run = (o: { input?: string }) => {
      const id = input(o).task?.id;
      seen.push(id);
      return id === 'A-1'
        ? { ok: false, exit: 2, timedOut: false, durationSec: 0.1, tail: ['red'], stdout: '' }
        : { ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout: '{}\n' };
    };
    const r = LC.batchBeforeMerge(two, { cfg: cfgOf('before.merge', { required: true }), root, folder, run, log: () => undefined });
    expect(seen).toEqual(['A-1', 'B-1']);
    expect(r.keep.map((c: { id: string }) => c.id)).toEqual(['B-1']);
    expect(r.stopped).toHaveLength(1);
    expect(r.stopped[0].id).toBe('A-1');
    expect(r.stopped[0].reason).toMatch(/USER HOOK: your hook node \.ravenseat\/hooks\/x\.mjs did not answer \(crashed, exit 2; required is true\)/);
  });

  it('a block stops the task too; a failing hook with required false only warns and the task stays', () => {
    const { root, folder } = project();
    const blocked = LC.batchBeforeMerge(two, { cfg: cfgOf('before.merge'), root, folder, run: answering({ block: 'freeze' }), log: () => undefined });
    expect(blocked.keep).toEqual([]);
    expect(blocked.stopped.map((s: { id: string }) => s.id)).toEqual(['A-1', 'B-1']);
    const warned: string[] = [];
    const soft = LC.batchBeforeMerge(two, { cfg: cfgOf('before.merge'), root, folder, run: () => ({ ok: false, exit: 1, timedOut: false, durationSec: 0, tail: [], stdout: '' }), log: (l: string) => warned.push(l) });
    expect(soft.keep).toEqual(two);
    expect(soft.stopped).toEqual([]);
    expect(warned.filter((l) => l.startsWith('WARNING'))).toHaveLength(2);
  });

  it('no before.merge hook: the batch is unchanged and no hook runs', () => {
    let ran = 0;
    const r = LC.batchBeforeMerge(two, { cfg: { baseBranch: 'main' }, run: () => (ran++, answering({})()) });
    expect(r.keep).toBe(two);
    expect(ran).toBe(0);
  });
});
