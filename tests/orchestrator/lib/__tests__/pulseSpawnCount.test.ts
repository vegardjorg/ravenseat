// =============================================================
// pulseSpawnCount.test.ts: WINHIDE-2. The pulse's per-task git reads (cli/pulse/collect.mjs endedItems, stuckFacts,
// autoReadyFacts, baseHead and the tip the autonomy steps take, taskTip) inside one pulse round cost one git call in
// all, not one per task and site. The git runner is a counting stub (lib/queueGit.js makeGit is replaced before the
// pulse modules load, so gitRead goes through it): no process starts. The data folder is a temporary one.
// Also the batched gitignore answer (cli/taskLinksCheck.mjs checkIgnoreBatch) with a stub runner.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QG = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js') as any;

const T = 10;
const sha = (n: number) => n.toString(16).padStart(40, '0');
const calls: string[][] = [];

/** The stub git: one answer per command word, every call counted. */
function stubGit(args: string[]) {
  calls.push(args);
  const [cmd] = args;
  if (cmd === 'for-each-ref') {
    const rows = [`refs/heads/main ${sha(999)} 0 0`];
    for (let i = 1; i <= T; i += 1) rows.push(`refs/heads/queue/T${i} ${sha(i)} 2 0`, `refs/heads/queue/R${i} ${sha(100 + i)} 0 3`);
    return `${rows.join('\n')}\n`;
  }
  if (cmd === 'rev-list') return /queue\/R/.test(args.at(-1) ?? '') ? '0\n' : '2\n';
  if (cmd === 'rev-parse') {
    const m = /refs\/heads\/queue\/([TR])(\d+)/.exec(args.at(-1) ?? '');
    return m ? `${sha((m[1] === 'R' ? 100 : 0) + Number(m[2]))}\n` : `${sha(999)}\n`;
  }
  return null;
}

let folder = '';
const saved = { makeGit: QG.makeGit as unknown };
let C: any;

/* e2e-ok: replaces lib/queueGit.js makeGit before the pulse modules load, so it needs a module graph of its own (an isolated fork) */
// TEST-LEAKS-1, TEST-HYGIENE-BUGS-1 (audit 18.12 1.3): cli/context.mjs fixes its data folder at load and caches its git
// reader at its first use, so this file needs pulse modules of its own with the stub in them. It ran on the shared unit
// thread (isolate: false) with vi.resetModules before and after, which emptied the module cache under every other file
// in that thread. Now it runs in an e2e fork with isolation (vi.stubEnv is a pool sign, scripts/test-pools.mjs
// UNIT_SIGNS): the modules it loads are its own, and nothing it sets reaches another file.
beforeAll(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-spawncount-'));
  vi.stubEnv('QUEUE_FOLDER', folder);
  QG.makeGit = () => stubGit;
  C = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
});
afterAll(() => {
  QG.makeGit = saved.makeGit;
  vi.unstubAllEnvs();
  if (folder) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
beforeEach(() => {
  calls.length = 0;
  C.endPulseRound();
});

const delivered = (i: number) => new Date(Date.UTC(2026, 11, 17, 10, i)).toISOString();
/** 10 tasks in review, each with a delivery, and 10 running tasks whose attempts have all ended. */
function fixture() {
  const review = Array.from({ length: T }, (_, k) => ({ id: `T${k + 1}`, title: `Task ${k + 1}`, status: 'review', branch: `queue/T${k + 1}`, delivered: delivered(k), attempts: [] }));
  const running = Array.from({ length: T }, (_, k) => ({ id: `R${k + 1}`, title: `Run ${k + 1}`, status: 'running', branch: `queue/R${k + 1}`, attempts: [{ id: 'a1', state: 'ended', outcome: 'ended' }] }));
  const queue = { tasks: [...review, ...running] };
  const found = review.map((o) => ({ id: o.id, status: 'DONE', mtimeMs: Date.now() }));
  return { queue, found, review };
}

/** The per-task sites one pulse reads git in (cli/pulseCheck.mjs order), with their answers. */
function pulseSites() {
  const { queue, found, review } = fixture();
  const ended = C.endedItems(queue);
  const facts = C.stuckFacts(queue, { found });
  const ready = C.autoReadyFacts(queue, found, { entries: () => [] });
  const tips = review.map((o) => C.taskTip(o)); // autoDeferStep / autoFixStep deps.tip
  const base = C.baseHead();
  return { ended: ended.map((x: any) => x.id), ahead: facts.deliveries.map((d: any) => d.ahead), ready: ready.map((x: any) => x.tip), tips, base };
}

const gitCalls = (words: string[]) => calls.filter((a) => words.includes(a[0])).length;
const BRANCH_READS = ['for-each-ref', 'rev-list', 'rev-parse'];

describe('WINHIDE-2: one pulse over 10 tasks in review reads the branch heads with a fixed number of git calls', () => {
  it('before (no round, as every pulse did): one spawn per task and site; after (one round): one for-each-ref', () => {
    const before = pulseSites();
    const beforeCount = gitCalls(BRANCH_READS);
    // stuckFacts 10 rev-list, endedItems 10 rev-list, autoReadyFacts 10 rev-parse, 10 tips, 1 base head.
    expect(beforeCount).toBe(4 * T + 1);

    calls.length = 0;
    C.beginPulseRound();
    const after = pulseSites();
    const afterCount = gitCalls(BRANCH_READS);
    C.endPulseRound();
    expect(afterCount).toBe(1);
    expect(calls.filter((a) => a[0] === 'for-each-ref')).toHaveLength(1);
    // The same answers either way.
    expect(after).toEqual(before);
    expect(after.ended).toEqual(Array.from({ length: T }, (_, k) => `R${k + 1}`));
    expect(after.ahead).toEqual(Array(T).fill(2));
    expect(after.tips).toEqual(Array.from({ length: T }, (_, k) => sha(k + 1)));
    console.log(`WINHIDE-2 spawn count, ${T} tasks in review: before ${beforeCount}, after ${afterCount}`);
  });

  it('the count does not grow with the number of tasks, and a refresh reads once more only when asked again', () => {
    C.beginPulseRound();
    pulseSites();
    pulseSites();
    expect(gitCalls(BRANCH_READS)).toBe(1);
    C.refreshPulseRound();
    expect(gitCalls(BRANCH_READS)).toBe(1); // lazy: nothing read until a branch fact is asked
    C.taskTip({ id: 'T1', branch: 'queue/T1' });
    expect(gitCalls(BRANCH_READS)).toBe(2);
  });

  it('a failed batched read (old git, no base branch) falls back to the per-branch reads with the same answers', () => {
    const before = pulseSites();
    calls.length = 0;
    C.beginPulseRound({ git: (args: string[]) => (args[0] === 'for-each-ref' ? (calls.push(args), null) : stubGit(args)) });
    expect(pulseSites()).toEqual(before);
    C.endPulseRound();
  });

  it('parseRefRows: refname, sha and ahead; a row without a sha is skipped; null output is null', () => {
    const m = C.parseRefRows(`refs/heads/a ${sha(1)} 3 1\nrefs/heads/b ${sha(2)}\ngarbage\n`);
    expect(m.get('refs/heads/a')).toEqual({ tip: sha(1), ahead: 3 });
    expect(m.get('refs/heads/b')).toEqual({ tip: sha(2), ahead: null });
    expect(m.size).toBe(2);
    expect(C.parseRefRows(null)).toBeNull();
  });
});

// Fix round 1 (review M1): the real act.mjs path (stuckSweep: stuckFacts and noAgentFacts) through the counting stub,
// and a pin on the pulse sources, so a per-task site left outside the round or a missing round fails here.
describe('WINHIDE-2: the real pulse path in a round reads git a fixed number of times', () => {
  let A: any;
  beforeAll(async () => {
    A = await import('../../../../plugin/scripts/orchestrator/cli/pulse/act.mjs');
  });

  /** stuckSweep over n tasks in review with a delivery each; the deps record any action instead of starting it. */
  function sweepCount(n: number) {
    const review = Array.from({ length: n }, (_, k) => ({ id: `T${k + 1}`, title: `Task ${k + 1}`, status: 'review', branch: `queue/T${k + 1}`, delivered: delivered(k), attempts: [] }));
    const found = review.map((o) => ({ id: o.id, status: 'DONE', mtimeMs: Date.now() }));
    const acted: unknown[] = [];
    const deps = new Proxy({}, { get: () => (...args: unknown[]) => (acted.push(args), null) });
    calls.length = 0;
    C.beginPulseRound();
    try {
      A.stuckSweep({ tasks: review }, { scratch: null, found, silentAll: [], gate: {}, deps });
    } finally {
      C.endPulseRound();
    }
    return { branchReads: gitCalls(BRANCH_READS), forEachRef: calls.filter((a) => a[0] === 'for-each-ref').length };
  }

  it('stuckSweep over 10 and over 3 tasks in review: the same git count, one for-each-ref', () => {
    const ten = sweepCount(T);
    const three = sweepCount(3);
    expect(ten.forEachRef).toBe(1);
    expect(ten.branchReads).toBe(1);
    expect(ten).toEqual(three);
  });

  it('WEEKEND-REVIEW-1: a GONE track that is found as delivered, or has no worktree git can name, is resumed neither as gone nor as silent', () => {
    const ran: string[][] = [];
    const deps = { runSync: (args: string[]) => (ran.push(args), { code: 0, out: '' }), startRun: () => ({ id: 'r' }), log: () => {}, editQueue: () => null, spawn: () => {} };
    const o = { id: 'R1', title: 'Run 1', status: 'running', branch: 'queue/R1', started: delivered(0), attempts: [{ id: 'a1', state: 'running', reserved: delivered(0) }] };
    const row = { id: 'R1', quietMs: 3_600_000, silent_ms: 3_600_000 };
    const sweep = (found: unknown[]) => A.stuckSweep({ tasks: [o] }, { scratch: folder, found, silentAll: [row], goneList: [row], gate: {}, deps });
    sweep([{ id: 'R1', status: 'DONE', mtimeMs: Date.now() }]);
    sweep([]); // the stub git knows no worktree
    expect(ran.filter((args) => args[0] === 'resume')).toEqual([]);
  });

  it('noAgentFacts takes the ahead count from the round (no rev-list per track); undefined falls back to git', () => {
    const SW = require('../../../../plugin/scripts/orchestrator/lib/stuckSweep.js') as any;
    const list = Array.from({ length: T }, (_, k) => ({ id: `R${k + 1}`, branch: `queue/R${k + 1}`, age_ms: 1 }));
    calls.length = 0;
    C.beginPulseRound({ git: stubGit });
    const rows = SW.noAgentFacts(list, { base: 'main', git: stubGit, ahead: C.roundAhead });
    C.endPulseRound();
    expect(rows.map((r: any) => r.commits)).toEqual(Array(T).fill(0));
    expect(gitCalls(['rev-list', 'rev-parse'])).toBe(0);
    expect(gitCalls(['for-each-ref'])).toBe(1);
    calls.length = 0;
    const legacy = SW.noAgentFacts(list, { base: 'main', git: stubGit, ahead: C.roundAhead }); // no round: per track
    expect(legacy.map((r: any) => r.commits)).toEqual(Array(T).fill(0));
    expect(gitCalls(['rev-list'])).toBe(T);
  });

  it('pin: cmdPulseCheck runs the pulse inside one round, and no per-task branch read is left outside it', () => {
    const root = path.resolve(__dirname, '../../../../plugin/scripts/orchestrator');
    const src = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
    expect(src('cli/pulseCheck.mjs')).toMatch(/beginPulseRound\(\);\s*try\s*\{\s*pulseRound\([^)]*\);\s*\}\s*finally\s*\{\s*endPulseRound\(\);/);
    const reads = (rel: string) => (src(rel).match(/'rev-(parse|list)'/g) ?? []).length;
    // collect.mjs: branchTip and branchAhead's fallbacks, and fromTrackWorktree's two reads of its own cwd (once per pulse).
    expect(reads('cli/pulse/collect.mjs')).toBe(4);
    // act.mjs: startRun's main tree HEAD (once per started run, not per task), and autoReceiveEndStep's live branch head
    // (once per automatic receive that has just ended well; no started auto-receive entry, no read).
    expect(reads('cli/pulse/act.mjs')).toBe(2);
    expect(reads('cli/pulseCheck.mjs')).toBe(0);
    // stuckSweep.js: noAgentFacts' fallback without a round (rev-list, and missingBranch's rev-parse).
    expect(reads('lib/stuckSweep.js')).toBe(2);
    expect(src('cli/pulse/collect.mjs')).toMatch(/noAgentFacts\(findWithoutAgent\(queue, \{ rows \}\), \{[^}]*ahead: roundAhead \}\)/);
  });
});

describe('WINHIDE-2: checkIgnoreBatch answers many paths with one git check-ignore --stdin', () => {
  let TLC: any;
  beforeAll(async () => {
    TLC = await import('../../../../plugin/scripts/orchestrator/cli/taskLinksCheck.mjs');
  });

  it('one call for every path; exit 0 marks the printed ones, exit 1 none, anything else gives no answer', () => {
    const inputs: string[] = [];
    const rels = ['docs/a.md', 'plans/b.md', 'docs/c.md'];
    const r = TLC.checkIgnoreBatch(rels, (input: string) => (inputs.push(input), { status: 0, stdout: 'plans/b.md\0' }));
    expect(inputs).toEqual(['docs/a.md\0plans/b.md\0docs/c.md\0']);
    expect([...r.entries()]).toEqual([['docs/a.md', false], ['plans/b.md', true], ['docs/c.md', false]]);
    expect([...TLC.checkIgnoreBatch(rels, () => ({ status: 1, stdout: '' })).values()]).toEqual([false, false, false]);
    expect(TLC.checkIgnoreBatch(rels, () => ({ status: 128 })).size).toBe(0);
    expect(TLC.checkIgnoreBatch(rels, () => { throw new Error('no git'); }).size).toBe(0);
    expect(TLC.checkIgnoreBatch([], () => { throw new Error('never called'); }).size).toBe(0);
  });
});
