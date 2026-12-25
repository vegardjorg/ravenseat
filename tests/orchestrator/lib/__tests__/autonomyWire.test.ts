// =============================================================
// autonomyWire.test.ts: transition #6 (GATE-AUTO-WIRE, PL-AUTONOMY-1 step 5): WIRE lines outside the protected paths
// applied in the merge staging copy, tested there, landed only on green.
//
// Locks: (1) a WIRE line in a protected path is never applied automatically (decideWire leaves it manual, autoWire
// refuses it even when passed); (2) a red targeted test (the quick gate in the copy) leaves the base untouched (no
// fast-forward, the copy reset) and the item open; a green one fast-forwards and closes the item with that sha;
// (3) only mode full acts, one attempt per (task, tip, 'wire').
// Pure logic, fakes and a temp folder only: no process is started (git and the gate are injected).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');
const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');
const WI = require('../../../../plugin/scripts/orchestrator/lib/wiringItems.js');

const PRE = 'a'.repeat(40);
const WIRED = 'b'.repeat(40);
const TIP = 'c'.repeat(40);
const SAFE = 'src/routes.js';
const PROT = '.claude/settings.json';
const REPORT = [
  `WIRE ${SAFE} | after \`const routes = [\`: \`  'reports',\``,
  `WIRE ${PROT} | after \`"hooks": {\`: \`"x": 1,\``,
].join('\n');
const SOURCE = "const routes = [\n  'home',\n];\n";

const itemsOf = (report = REPORT) => WI.mergeItems([], WI.parseWiring(report).items, { now: 't0' }).items;
const task = (report = REPORT) => ({ id: 'T-1', status: 'review', wiring: itemsOf(report) });

const temps: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'autowire-'));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('decideWire', () => {
  it('acts only in mode full', () => {
    expect(AU.decideWire(task(), { mode: 'off', tip: TIP })).toBeNull();
    expect(AU.decideWire(task(), { mode: 'safe', tip: TIP })).toBeNull();
    expect(AU.decideWire(task(), { mode: 'full', tip: TIP })?.kind).toBe('wire');
  });

  it('never takes a protected path: it stays manual with the reason', () => {
    const a = AU.decideWire(task(), { mode: 'full', tip: TIP });
    expect(a.items.map((x: { file: string }) => x.file)).toEqual([SAFE]);
    expect(a.manual).toEqual([{ id: 'W2', reason: expect.stringContaining('protected path') }]);
    const only = AU.decideWire(task(`WIRE ${PROT} | after \`a\`: \`b\``), { mode: 'full', tip: TIP });
    expect(only.kind).toBe('skip');
  });

  it('the floor holds even when the project empties protectedPaths', () => {
    expect(AU.wireDoubt({ status: 'open', file: 'queue.config.json' }, [])).toMatch(/protected/);
  });

  it('AUD-B6-6: a .ravenseat/guards.json item is never auto-wired (it waits for the owner\'s yes)', () => {
    const guard = `WIRE .ravenseat/guards.json | after \`"allow": [\`: \`"x",\``;
    // HOOKS-1 (af86b1dc1) put .ravenseat/ on the protected floor, so the protected-path reason now comes first.
    expect(AU.wireDoubt({ status: 'open', file: '.ravenseat/guards.json', text: 'x' }, [])).toMatch(/protected path/);
    // The guard-change branch still holds for a guard command on a path that is not protected.
    expect(AU.wireDoubt({ status: 'open', file: 'src/a.ts', text: 'guards set x' }, [])).toMatch(/guard change/);
    const a = AU.decideWire(task(`${REPORT.split('\n')[0]}\n${guard}`), { mode: 'full', tip: TIP, protectedPaths: [] });
    expect(a.kind).toBe('wire');
    expect(a.items.map((x: { file: string }) => x.file)).toEqual([SAFE]);
    expect(a.manual).toEqual([{ id: 'W2', reason: expect.stringMatching(/protected path/) }]);
    const only = AU.decideWire(task(guard), { mode: 'full', tip: TIP, protectedPaths: [] });
    expect(only.kind).toBe('skip');
  });

  it('one attempt per (task, tip, wire): the same key is a noop', () => {
    const key = AU.keyOf('T-1', TIP, 'wire');
    const a = AU.decideWire(task(), { mode: 'full', tip: TIP, memory: [{ idempotency_key: key }] });
    expect(a.kind).toBe('noop');
    expect(AU.decideWire(task(), { mode: 'full', tip: 'nope' }).kind).toBe('skip');
  });
});

/** A fake staging copy and base: files in memory, the base head a variable. */
function fakeIo(gateOk: boolean | 'notrun') {
  const files = new Map([[SAFE, SOURCE]]);
  const s = { head: PRE, ff: [] as string[], resets: 0, gates: 0, files };
  const io = {
    readFile: (f: string) => files.get(f) ?? null,
    writeFile: (f: string, t: string) => files.set(f, t),
    commit: () => WIRED,
    gate: () => {
      s.gates += 1;
      return gateOk === 'notrun' ? { ok: false, notRun: true } : { ok: gateOk };
    },
    headNow: () => s.head,
    fastForward: (sha: string) => {
      s.ff.push(sha);
      s.head = sha;
      return { ok: true };
    },
    reset: () => {
      s.resets += 1;
      files.set(SAFE, SOURCE);
    },
  };
  return { s, io };
}

describe('autoWire (the executor)', () => {
  const safeItems = () => itemsOf().filter((x: { file: string }) => x.file === SAFE);

  it('refuses a protected path even when the caller passes it, and touches nothing', () => {
    const { s, io } = fakeIo(true);
    const r = WA.autoWire({ id: 'T-1', items: itemsOf(), reportText: REPORT, preSha: PRE, io });
    expect(r.kind).toBe('refused');
    expect(s.gates).toBe(0);
    expect(s.ff).toEqual([]);
  });

  it('red: the base is untouched (no fast-forward) and the copy is reset', () => {
    const { s, io } = fakeIo(false);
    const r = WA.autoWire({ id: 'T-1', items: safeItems(), reportText: REPORT, preSha: PRE, io });
    expect(r.kind).toBe('red');
    expect(s.ff).toEqual([]);
    expect(s.head).toBe(PRE);
    expect(s.resets).toBe(1);
  });

  it('a gate that did not complete is no green either', () => {
    const { s, io } = fakeIo('notrun');
    expect(WA.autoWire({ id: 'T-1', items: safeItems(), reportText: REPORT, preSha: PRE, io }).kind).toBe('notrun');
    expect(s.ff).toEqual([]);
  });

  it('green: the tested commit is fast-forwarded', () => {
    const { s, io } = fakeIo(true);
    const r = WA.autoWire({ id: 'T-1', items: safeItems(), reportText: REPORT, preSha: PRE, io });
    expect(r).toMatchObject({ kind: 'applied', sha: WIRED, applied: ['W1'], files: [SAFE] });
    expect(s.ff).toEqual([WIRED]);
    expect(s.files.get(SAFE)).toContain("  'reports',");
  });

  it('a base that moved during the gate lands nothing (CAS on pre_sha)', () => {
    const { s, io } = fakeIo(true);
    const gate = io.gate;
    io.gate = () => {
      s.head = TIP;
      return gate();
    };
    expect(WA.autoWire({ id: 'T-1', items: safeItems(), reportText: REPORT, preSha: PRE, io }).kind).toBe('moved');
    expect(s.ff).toEqual([]);
  });

  it('green: the commit carries the default auto message (items, why it is safe, the orchestrator trailer)', () => {
    // KS-S26 (review gap#1 L2): autoCommitMessage was never run; the commit in the copy gets it when no message is passed.
    const { io } = fakeIo(true);
    const seen: { files: string[]; message: string }[] = [];
    io.commit = ((files: string[], message: string) => {
      seen.push({ files, message });
      return WIRED;
    }) as typeof io.commit;
    expect(WA.autoWire({ id: 'T-1', items: safeItems(), reportText: REPORT, preSha: PRE, io }).kind).toBe('applied');
    expect(seen).toHaveLength(1);
    expect(seen[0].files).toEqual([SAFE]);
    expect(seen[0].message).toBe(WA.autoCommitMessage('T-1', ['W1']));
    expect(seen[0].message.split('\n')[0]).toBe('chore(T-1): auto-apply wiring W1');
    expect(seen[0].message).toContain('after a green quick gate');
    expect(seen[0].message.trimEnd().endsWith('Queue: orchestrator')).toBe(true);
  });

  it('an anchor that is not there exactly once refuses before anything is written', () => {
    const { s, io } = fakeIo(true);
    s.files.set(SAFE, 'nothing here\n');
    expect(WA.autoWire({ id: 'T-1', items: safeItems(), reportText: REPORT, preSha: PRE, io }).kind).toBe('refused');
    expect(s.gates).toBe(0);
  });
});

describe('autoReceiveEndStep: the live branch tip decides whether the reviewer lines are printed', () => {
  const MOVED = 'd'.repeat(40);
  const REVIEWER = 'subagent_type=ravenseat:reviewer';

  /** One ended automatic receive at TIP; `tip` is the live branch head the step reads; `clean`: no reviewer to start. */
  const ended = async (tip: () => string | null, clean = false) => {
    const { autoReceiveEndStep } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
    const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');
    const folder = tmp();
    AU.writeState(folder, [{ kind: 'auto-receive', status: 'started', task_id: 'T-1', head_sha: TIP, run: 'r-1' }]);
    const queue = { tasks: [{ id: 'T-1', class: 'K', status: 'review', review_sha: TIP, result: { status: 'DONE', head: TIP } }] };
    const start = clean ? ['Class K: no review (docs only)'] : L.concurrentBlock([{ subagent_type: 'reviewer', prompt: '/x/reviewer-reviewer.md' }]);
    const text = [...start, `Merge (${clean ? '' : 'after an approved review, '}from Bash): ravenseat merge T-1`, ''].join('\n');
    const marked: string[] = [];
    const deps = {
      mode: 'safe', folder, fromTrack: () => false, queue: () => queue, state: () => ({ done: true, exit: 0 }), tip,
      output: () => ({ text, read: false, out: 1, err: 0 }), mark: (run: string) => marked.push(run), note: () => {}, logEvent: () => {},
    };
    const r = autoReceiveEndStep(queue, { deps } as never) as unknown as { items: string[]; show: (() => void)[] };
    for (const m of r.show) m();
    return { text: r.items.join('\n'), marked, state: AU.readState(folder)[0].status };
  };

  it('a moved head prints no reviewer lines, says the head moved, and leaves the output unread', async () => {
    const same = await ended(() => TIP);
    expect(same.text).toContain(REVIEWER); // the control: the head stands, so the reviewers are printed
    expect(same.marked).toEqual(['r-1']);
    const r = await ended(() => MOVED);
    expect(r.text).not.toContain(REVIEWER);
    expect(r.text).toContain(`but the head moved: the branch is now at ${'d'.repeat(12)}, not ${'c'.repeat(12)}`);
    expect(r.marked).toEqual([]);
    expect(r.state).toBe('completed');
  });

  it('a moved head gives no READY TO MERGE either', async () => {
    expect((await ended(() => TIP, true)).text).toMatch(/^READY TO MERGE T-1: /);
    const r = await ended(() => MOVED, true);
    expect(r.text).toMatch(/^AUTO RECEIVE T-1: .*the head moved/);
    expect(r.text).not.toContain('ravenseat merge T-1');
  });

  it('a branch tip that cannot be read: the reviewers are printed as today', async () => {
    const same = (await ended(() => TIP)).text;
    expect((await ended(() => null)).text).toBe(same);
    const broken = await ended(() => {
      throw new Error('fake-git');
    });
    expect(broken.text).toBe(same);
  });
});

describe('MERGE-BUSY-TREE-1: a live run in the task\'s worktree holds its automatic merge', () => {
  const TREE = 'C:/work/repo/.claude/worktrees/agent-a1';
  const PORCELAIN = [
    `worktree C:/work/repo\nHEAD ${PRE}\nbranch refs/heads/main\n`,
    `worktree ${TREE}\nHEAD ${TIP}\nbranch refs/heads/queue/T-1\n`,
    `worktree ${TREE}2\nHEAD ${WIRED}\nbranch refs/heads/queue/T-2\n`,
  ].join('\n');
  type Meta = { keyCwd?: string; args?: string[] };
  const act = () => import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
  /** A data folder with one run file; `pid` is the runner's (this test's own: it lives). */
  const withRun = ({ keyCwd = 'C:/work/repo', args = [] }: Meta, { pid = process.pid, id = 'heavy-abc123' } = {}) => {
    const folder = tmp();
    const file = (ext: string) => path.join(folder, 'runs', `${id}${ext}`);
    fs.mkdirSync(path.join(folder, 'runs'));
    fs.writeFileSync(file('.json'), JSON.stringify({ id, command: 'heavy', args, keyCwd, cwd: keyCwd, startedAt: new Date().toISOString(), hardSec: 600 }));
    fs.writeFileSync(file('.pid'), String(pid));
    return { folder, file };
  };
  /** `rows`: the live rows of the machine's gate queue, never the real ones. */
  const busy = async (folder: string, worktrees: () => string | null = () => PORCELAIN, rows: object[] = []) =>
    (await act()).busyTrees([{ id: 'T-1' }, { id: 'T-2' }], { folder, worktrees, tipOf: () => null, rows } as never) as Map<string, string>;

  it('a run started in the worktree, or with it in its command, holds that task only, and the reason names the run', async () => {
    for (const meta of [{ keyCwd: TREE }, { keyCwd: `${TREE}/tests` }, { args: ['--now', '--', `npx vitest run --root ${TREE} a.test.ts`] }]) {
      const r = await busy(withRun(meta).folder);
      expect([...r.keys()], JSON.stringify(meta)).toEqual(['T-1']);
      expect(r.get('T-1')).toContain('run heavy-abc123 still uses its worktree');
    }
  });

  it('a run in another worktree or in the main checkout holds nothing', async () => {
    expect([...(await busy(withRun({ keyCwd: `${TREE}2` }).folder)).keys()]).toEqual(['T-2']);
    for (const keyCwd of ['C:/work/repo', `${TREE}-old`, `${TREE}.bak`, 'C:/work/other']) expect((await busy(withRun({ keyCwd }).folder)).size, keyCwd).toBe(0);
    // A branch checked out in the main checkout has no worktree a merge removes.
    const main = PORCELAIN.replace('refs/heads/main', 'refs/heads/queue/T-3');
    expect(((await act()).busyTrees([{ id: 'T-3' }], { folder: withRun({}).folder, worktrees: () => main, tipOf: () => null, rows: [] } as never) as Map<string, string>).size).toBe(0);
  });

  it('a finished run, a run whose process is gone and a run file that cannot be read hold nothing, also when git cannot list the worktrees', async () => {
    const done = withRun({ keyCwd: TREE });
    fs.writeFileSync(done.file('.done.json'), JSON.stringify({ exit: 0 }));
    const gone = withRun({ keyCwd: TREE }, { pid: 2 ** 30 });
    const broken = withRun({ keyCwd: TREE });
    fs.writeFileSync(broken.file('.json'), '{"id": "heavy-');
    for (const folder of [done.folder, gone.folder, broken.folder, tmp()])
      for (const list of [PORCELAIN, null]) expect((await busy(folder, () => list)).size).toBe(0);
    // No task is ready: git is not asked.
    const never = () => {
      throw new Error('git was asked');
    };
    expect(((await act()).busyTrees([], { folder: done.folder, worktrees: never } as never) as Map<string, string>).size).toBe(0);
  });

  it('a relative worktree path and one cut at the end of a stored command are seen too', async () => {
    // The cut one fits T-1's worktree alone (MERGE-BUSY-REST-1: a cut name that fits two holds neither, pulseCheck.test.ts).
    const alone = PORCELAIN.replaceAll(`${TREE}2`, 'C:/work/repo/.claude/worktrees/agent-b2');
    for (const command of ['npx vitest run .claude/worktrees/agent-a1/tests/a.test.ts', 'npx vitest run --root C:\\work\\repo\\.claude\\worktrees\\agent-a…']) {
      const r = await busy(withRun({ args: ['--now', '--', command] }).folder, () => alone);
      expect(r.get('T-1'), command).toContain('run heavy-abc123 still uses its worktree');
    }
  });

  it('with no run file, a live row of the gate queue holds the task it works on, by folder, whole command or task', async () => {
    const row = { pid: 2 ** 30, kind: 'heavy', command: 'npx vitest run a-long-list…', cwd: 'C:/work/repo' };
    for (const own of [{ cwd: `${TREE}/tests` }, { worktrees: [TREE] }]) {
      const r = await busy(tmp(), undefined, [{ ...row, ...own }]);
      expect([...r.keys()], JSON.stringify(own)).toEqual(['T-1']);
      expect(r.get('T-1')).toMatch(/^a live heavy run \(pid \d+\) still uses its worktree; merged by a pulse after the run has ended$/);
    }
    const { CONFIG } = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
    const project = CONFIG.projectName ?? path.basename(CONFIG.root);
    expect([...(await busy(tmp(), undefined, [{ ...row, track: 'T-2', project }])).keys()]).toEqual(['T-2']);
    expect((await busy(tmp(), undefined, [row])).size).toBe(0);
  });

  it('a live run and a git that cannot list the worktrees: the merges wait for the next pulse', async () => {
    const r = await busy(withRun({ keyCwd: 'C:/work/repo' }).folder, () => null);
    expect(r.get('T-1')).toMatch(/git could not list the worktrees/);
  });

  it('a command that spells the path with \\, in other case or in Git Bash form names the same worktree', async () => {
    for (const command of ['npx vitest --root="C:\\work\\repo\\.claude\\worktrees\\Agent-A1"', 'npx vitest --root /c/work/repo/.claude/worktrees/agent-a1/']) {
      const r = await busy(withRun({ args: ['--', command] }).folder);
      expect([...r.keys()], command).toEqual(['T-1']);
    }
  });

  it('the held task is in no automatic merge, gets one AUTO SKIP line with the run\'s id, and is no launcher\'s', async () => {
    const A = await act();
    const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
    const reason = (await busy(withRun({ keyCwd: TREE }).folder)).get('T-1');
    const all = A.withReports([{ id: 'T-1', task: { id: 'T-1', status: 'review' }, tip: TIP, busy: reason }] as never, undefined, {} as never);
    const { facts, left } = BM.autoReviewed(all);
    expect(facts).toEqual([]);
    expect(A.launchedOnly(all)).toEqual([]);
    const folder = tmp();
    const say = () => {
      A.note('merge', { task: left[0].id, head: left[0].tip, kind: 'skip', reason: left[0].reason });
      return A.autonomyLogLines({ folder, mode: 'safe' } as never);
    };
    expect(say()).toEqual([expect.stringMatching(/^AUTO SKIP .*T-1.*run heavy-abc123 still uses its worktree/)]);
    expect(say()).toEqual([]); // the same run at the next pulse: said already
  });
});

/** The step around it, with git, the gate, the queue and the copy faked (a temp folder for the copy and the state). */
function stepFixture(gateOk: boolean) {
  const data = tmp();
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, SAFE), SOURCE);
  const queue = { tasks: [task()] };
  const s = { head: PRE, ff: [] as string[], removed: 0, calls: [] as string[], untracked: new Set<string>() };
  const git = (args: string[], { cwd }: { cwd: string }) => {
    s.calls.push(`${cwd === dir ? 'copy' : 'main'}: ${args.join(' ')}`);
    if (args[0] === 'ls-files') {
      const f = args.at(-1) as string;
      return { code: 0, out: s.untracked.has(f) ? '' : f, err: '' };
    }
    if (args[0] === 'rev-parse' && args.includes('HEAD')) return { code: 0, out: WIRED, err: '' };
    if (args[0] === 'rev-parse') return { code: 0, out: s.head, err: '' };
    if (args[0] === 'symbolic-ref') return { code: 0, out: 'main', err: '' };
    if (args[0] === 'merge') {
      s.ff.push(args.at(-1) as string);
      s.head = args.at(-1) as string;
    }
    return { code: 0, out: '', err: '' };
  };
  const ctx = {
    id: 'T-1',
    trackTip: TIP,
    root: 'MAIN',
    base: 'main',
    config: { autonomy: { transitions: 'full' } },
    folder: data,
    copy: () => ({ at: () => dir, remove: () => (s.removed += 1) }),
    read: () => queue,
    edit: (fn: (q: unknown) => unknown) => fn(queue),
    report: (() => REPORT) as (t: unknown) => string | null,
    git,
    gate: () => ({ ok: gateOk, why: gateOk ? undefined : 'the quick gate was red (exit 1)' }),
    log: () => {},
  };
  return { ctx, s, queue, data };
}

describe('autoWireStep (the done step of merge)', () => {
  it('red: main untouched, the item open, WIRE_TEST_RED recorded, the copy removed', () => {
    const { ctx, s, queue, data } = stepFixture(false);
    const r = WA.autoWireStep(ctx);
    expect(r.kind).toBe('red');
    expect(s.ff).toEqual([]);
    expect(s.head).toBe(PRE);
    expect(s.calls.some((c) => c.startsWith('main:') && /checkout|reset/.test(c))).toBe(false);
    expect(s.removed).toBe(1);
    expect(WI.openItems(queue.tasks[0]).map((x: { id: string }) => x.id)).toEqual(['W1', 'W2']);
    const entry = AU.readState(data).find((e: { idempotency_key: string }) => e.idempotency_key === AU.keyOf('T-1', TIP, 'wire'));
    expect(entry).toMatchObject({ kind: 'auto-wire', status: 'red', code: 'WIRE_TEST_RED', base_sha: PRE });
    // One attempt per key: the next run is a noop, nothing runs again.
    expect(WA.autoWireStep(ctx).kind).toBe('noop');
  });

  it('green: fast-forwarded, the safe item closed with that sha, the protected one left open', () => {
    const { ctx, s, queue } = stepFixture(true);
    const r = WA.autoWireStep(ctx);
    expect(r).toMatchObject({ kind: 'applied', sha: WIRED, closed: ['W1'] });
    expect(s.ff).toEqual([WIRED]);
    const [w1, w2] = queue.tasks[0].wiring;
    expect(w1).toMatchObject({ status: 'done', commit: WIRED, by: 'auto-wire' });
    expect(w2.status).toBe('open');
  });

  it('the gate gets what gateRun needs: the copy folder, the base head, the wired commit and a log in the data folder', () => {
    // KS-S26 (review gap#1 L2): the arguments the real gateRun reads (it starts gates.mjs, so it is not run here).
    const { ctx, data, s } = stepFixture(true);
    const got: Record<string, unknown>[] = [];
    ctx.gate = ((a: Record<string, unknown>) => {
      got.push(a);
      return { ok: true, why: undefined };
    }) as typeof ctx.gate;
    expect(WA.autoWireStep(ctx).kind).toBe('applied');
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: 'T-1', preSha: PRE, sha: WIRED, log: path.join(data, 'auto-wire-T-1.log') });
    expect(typeof got[0].folder).toBe('string');
    expect(got[0].timeoutMs).toBeGreaterThan(0);
    // The commit in the copy carries autoCommitMessage's subject, and lands only that file.
    expect(s.calls.some((c) => c.startsWith('copy: commit') && c.includes('chore(T-1): auto-apply wiring W1') && c.endsWith(`-- ${SAFE}`))).toBe(true);
  });

  it('off unless autonomy.transitions is full: nothing is called', () => {
    const { ctx, s } = stepFixture(true);
    expect(WA.autoWireStep({ ...ctx, config: { autonomy: { transitions: 'safe' } } }).kind).toBe('off');
    expect(s.calls).toEqual([]);
  });

  it('uncommitted changes on the target file in the main checkout refuse before the copy is made', () => {
    const { ctx, s } = stepFixture(true);
    const git = ctx.git;
    ctx.git = (args: string[], o: { cwd: string }) => (args[0] === 'status' ? { code: 0, out: ` M ${SAFE}`, err: '' } : git(args, o));
    expect(WA.autoWireStep(ctx).kind).toBe('refused');
    expect(s.removed).toBe(0);
    expect(s.ff).toEqual([]);
  });

  it('AUD-B6-6: a target git does not track in the copy is skipped; nothing is written or landed, the item stays open', () => {
    const { ctx, s, queue } = stepFixture(true);
    s.untracked.add(SAFE);
    const lines: string[] = [];
    ctx.log = (l: string) => lines.push(l);
    const r = WA.autoWireStep(ctx);
    expect(r.kind).toBe('refused');
    expect(s.calls.some((c) => c === `copy: ls-files -z -- ${SAFE}`)).toBe(true);
    expect(s.calls.some((c) => c.startsWith('copy: commit'))).toBe(false);
    expect(s.ff).toEqual([]);
    expect(s.removed).toBe(1);
    expect(lines.some((l) => l.includes('W1: by hand') && l.includes('not a tracked file'))).toBe(true);
    expect(WI.openItems(queue.tasks[0]).map((x: { id: string }) => x.id)).toEqual(['W1', 'W2']);
  });

  it('AUD-B6-6: with one tracked and one untracked target, only the tracked item is applied; the other stays open', () => {
    const MENU = 'src/menu.js';
    const report = `${REPORT.split('\n')[0]}\nWIRE ${MENU} | after \`const menu = [\`: \`  'reports',\``;
    for (const lsFails of [false, true]) {
      const { ctx, s, queue } = stepFixture(true);
      queue.tasks[0] = task(report);
      ctx.report = () => report;
      const dir = ctx.copy().at();
      fs.writeFileSync(path.join(dir, MENU), "const menu = [\n  'home',\n];\n");
      if (lsFails) {
        // A git ls-files that fails counts as untracked too.
        const git = ctx.git;
        ctx.git = (args: string[], o: { cwd: string }) => (args[0] === 'ls-files' && args.at(-1) === MENU ? { code: 128, out: '', err: 'fatal' } : git(args, o));
      } else s.untracked.add(MENU);
      const r = WA.autoWireStep(ctx);
      expect(r).toMatchObject({ kind: 'applied', applied: ['W1'], closed: ['W1'] });
      expect(s.ff).toEqual([WIRED]);
      expect(s.calls.some((c) => c.startsWith('copy: commit') && c.endsWith(`-- ${SAFE}`))).toBe(true);
      expect(fs.readFileSync(path.join(dir, MENU), 'utf8')).not.toContain("'reports'");
      expect(WI.openItems(queue.tasks[0]).map((x: { id: string }) => x.id)).toEqual(['W2']);
    }
  });

  it('AUD-B6-6: items that all carry full need no report text; one without full still does', () => {
    const { ctx } = stepFixture(true);
    let asked = 0;
    ctx.report = () => {
      asked += 1;
      return null;
    };
    expect(WA.autoWireStep(ctx)).toMatchObject({ kind: 'applied', closed: ['W1'] });
    expect(asked).toBe(0);
    const second = stepFixture(true);
    delete second.queue.tasks[0].wiring[0].full;
    second.ctx.report = () => null;
    expect(WA.autoWireStep(second.ctx)).toMatchObject({ kind: 'refused', reason: expect.stringContaining('no track report') });
  });
});
