// =============================================================
// receiveGateDeferred.test.ts: DEFER-MERGE-1 (owner 13.12). receive defers a quick gate whose plan is over the class's
// time budget (GATE DEFERRED (UNVERIFIED), no gate evidence); `ravenseat merge` on the same tip and gate setup then
// honours it: no quick gate runs inside the merge lock, one UNVERIFIED line says it is deferred to the batch/pre-push
// gate, and base-health stays unverified on the merge commit, so push-check never counts it green. A new commit on the
// tip after the deferral: the merge runs the gate as before.
// Also (QUEUE-FIX-2): a `git rev-list --count` that fails is no empty delivery (receive and merge stop with the retry
// line), and a receive gate run with no verdict is NOT COMPLETED, never RED (rules: lib/__tests__/receiveGateTimeout.test.ts).
// Temporary repos and queues only (redteam/project.ts, helpers/queueAttemptProject.ts). Never the main repo.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from './redteam/project';
import { merge } from './redteam/merge';
import { project as attempt, registerTempCleanup, RESULT, task as attemptTask } from './helpers/queueAttemptProject';

registerTempCleanup();

type Call = { argv: string[] };

/** A fake test-changed: --list prints a narrow pick with an estimate over the K budget; else a green gate. Calls logged. */
function fakeTestChanged() {
  const dir = tmp('defer-tc-');
  const file = path.join(dir, 'tc.cjs');
  fs.writeFileSync(
    file,
    [
      "const fs = require('fs'); const path = require('path');",
      'const argv = process.argv.slice(2);',
      "fs.appendFileSync(path.join(__dirname, 'calls'), JSON.stringify({ argv }) + '\\n');",
      "if (argv.includes('--list')) {",
      "  console.log('test:changed: 2 of 90 test files (1 changed files against abc; imports; 0.1 s)');",
      "  console.log('test:changed: estimate 100 s for 2 test files (medians)');",
      "  console.log('tests/a.test.ts  (imports lib/A.ts)');",
      '  process.exit(0);',
      '}',
      "console.log('all green');",
      '',
    ].join('\n'),
  );
  const calls = (): Call[] =>
    fs.existsSync(path.join(dir, 'calls'))
      ? fs.readFileSync(path.join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      : [];
  return { tc: `node "${file}"`, calls };
}

type Store = { entries: Array<Record<string, unknown>> };
/** GATE-STATE-1: ravenseat's evidence store of the temp queue, read and written as a fixture. */
const storeOf = (folder: string) => {
  const file = path.join(folder, 'gate-evidence.json');
  return {
    read: (): Store => JSON.parse(fs.readFileSync(file, 'utf8')),
    write: (s: Store) => fs.writeFileSync(file, JSON.stringify(s)),
  };
};
/** A quick run on the deferred tip, setup and commands that stopped only at its time budget (lib/baseHealth.js timeoutOnly). */
const timeoutEntry = (d: Record<string, unknown>) => {
  const commands = d.commands as string[];
  return {
    id: 'fake-timeout-1', time: new Date().toISOString(), writer: 'orchestrator', sha: d.sha, kind: 'quick', clean: true,
    setup_hash: d.gate_setup, gates: [...commands], ok: false, timed_out: true,
    timed_out_gates: [commands[commands.length - 1]], failed: [commands[commands.length - 1]],
  };
};

function setup(extra: object = {}) {
  const f = fakeTestChanged();
  const lint = 'node -e "process.exit(0)"';
  const gates = { quick: [lint, `${f.tc} --gate`], byClass: { K: [lint, `${f.tc} --gate --unit-only`] } };
  const p = project({
    gates: gates.quick,
    config: { gates, receiveChecks: { wideProbe: `${f.tc} --gate --list` }, baseGate: { enabled: true } },
    tasks: [task('A', { class: 'K', ...extra })],
  });
  p.localDelivers('A');
  // A green base on main (the base gate's guard before the merge then runs nothing): only the track's gate is counted.
  const baseTip = p.g(['rev-parse', 'main']);
  const entry = { tip: baseTip, branch: 'main', status: 'green', at: new Date().toISOString(), commands: gates.quick };
  fs.writeFileSync(path.join(p.folder, 'base-health.json'), JSON.stringify({ current: entry, history: [entry] }));
  const A =() => p.taskOf('A') as { status: string; gate_check?: Record<string, unknown> };
  const gateRuns = () => f.calls().filter((c) => !c.argv.includes('--list'));
  const health = () => {
    const file = path.join(p.folder, 'base-health.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  };
  return { p, A, gateRuns, health };
}

describe('DEFER-MERGE-1: a quick gate receive deferred never runs inside ravenseat merge', () => {
  it('A1/A3: merge on the deferred tip runs no quick gate, prints the UNVERIFIED line, and base-health stays unverified', () => {
    const { p, A, gateRuns, health } = setup();
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/GATE DEFERRED \(UNVERIFIED\)/);
    expect(A().gate_check).toMatchObject({ state: 'deferred', ok: null, ran: false });
    expect(A().gate_check?.setup_hash).toBeTruthy();
    expect(gateRuns()).toEqual([]);
    // GATE-COUNT-2: the deferral acted with no gate run, so it has its own gateLayer row in the time log.
    const layerRows = fs
      .readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('"gateLayer"'))
      .map((l) => JSON.parse(l));
    expect(layerRows).toHaveLength(1);
    expect(layerRows[0]).toMatchObject({ event: 'gateLayer', layer: 'deferral', source: 'receive', track: 'A', sha: A().gate_check?.tip });
    const m = merge(p, 'A');
    expect(m.code, m.out).toBe(0);
    expect(m.out).toMatch(/UNVERIFIED: A's quick gate at \w+ was deferred at receive .*deferred to the batch\/pre-push gate; push-check \/ CI proof covers it/);
    expect(m.out).not.toContain('GATES (merged tree)');
    expect(m.out).not.toContain('Verified: your checks passed');
    expect(m.out).toContain('NOT VERIFIED: the quick gates gave no verdict: they were deferred at receive');
    expect(gateRuns()).toEqual([]);
    expect(A().status).toBe('done');
    // A3: no green for the merge commit: base-health says unverified there, so push-check does not count it green.
    const head = p.g(['rev-parse', 'main']);
    const h = health();
    expect(h?.current?.tip).toBe(head);
    expect(h?.current?.status).toBe('unverified');
    // P2: a deferral is no time-budget stop: no timed_out (which kept the next merge off the staged gate, MERGE-ONCE-1).
    expect(h?.current?.timed_out).toBeUndefined();
    expect(h?.current?.not_completed).toBe(true);
    expect(m.out).toMatch(/BASE UNVERIFIED: main at \w+: the quick gate was deferred at receive/);
  }, 240_000);

  it('A2: a new commit on the tip after the deferral: merge runs the gate as before', () => {
    const { p, A, gateRuns } = setup();
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(A().gate_check).toMatchObject({ state: 'deferred' });
    const wt = path.join(p.repo, '.claude', 'worktrees', 'agent-A');
    fs.writeFileSync(path.join(wt, 'lib', 'A2.ts'), 'export const a2 = 2;\n');
    p.g(['add', '--', 'lib/A2.ts'], wt);
    p.g(['commit', '-q', '-m', 'feat: A more'], wt);
    const m = merge(p, 'A');
    expect(m.out).not.toMatch(/was deferred at receive/);
    expect(gateRuns().length).toBeGreaterThan(0);
  }, 240_000);

  it('M1: a gate_check deferral in queue.json with no record in the evidence store does not skip the gate', () => {
    const { p, A, gateRuns } = setup();
    const r = p.run('receive', 'A');
    expect(r.code, r.out).toBe(0);
    expect(A().gate_check).toMatchObject({ state: 'deferred', ok: null, ran: false });
    // receive recorded the deferral in ravenseat's own store; remove it, so only queue.json (a track can write it) says so.
    const storeFile = path.join(p.folder, 'gate-evidence.json');
    const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    expect(store.entries.some((e: { kind: string }) => e.kind === 'deferred')).toBe(true);
    store.entries = store.entries.filter((e: { kind: string }) => e.kind !== 'deferred');
    fs.writeFileSync(storeFile, JSON.stringify(store));
    const m = merge(p, 'A');
    expect(m.out).not.toMatch(/was deferred at receive/);
    expect(gateRuns().length).toBeGreaterThan(0);
  }, 240_000);
});

describe('GATE-STATE-1 (LOG-9, B3): the newest gate decision on the tip wins', () => {
  it('deferral then a time-out on the same tip: merge runs the gate (the old deferral does not cancel it)', () => {
    const { p, A, gateRuns } = setup();
    expect(p.run('receive', 'A').code).toBe(0);
    expect(A().gate_check).toMatchObject({ state: 'deferred' });
    const s = storeOf(p.folder);
    const store = s.read();
    const d = store.entries.find((e) => e.kind === 'deferred') as Record<string, unknown>;
    expect(d).toBeTruthy();
    store.entries.push(timeoutEntry(d));
    s.write(store);
    const m = merge(p, 'A');
    expect(m.out).toMatch(/stopped by the time budget .* merge runs them once now/);
    expect(m.out).not.toMatch(/was deferred at receive/);
    expect(gateRuns().length).toBeGreaterThan(0);
  }, 240_000);

  it('a time-out then a newer deferral: merge honours the deferral and runs no gate', () => {
    const { p, A, gateRuns } = setup();
    expect(p.run('receive', 'A').code).toBe(0);
    const s = storeOf(p.folder);
    const store = s.read();
    const at = store.entries.findIndex((e) => e.kind === 'deferred');
    expect(at).toBeGreaterThanOrEqual(0);
    store.entries.splice(at, 0, timeoutEntry(store.entries[at]));
    s.write(store);
    const m = merge(p, 'A');
    expect(m.code, m.out).toBe(0);
    expect(m.out).toMatch(/UNVERIFIED: A's quick gate at \w+ was deferred at receive/);
    expect(m.out).not.toMatch(/merge runs them once now/);
    expect(gateRuns()).toEqual([]);
    expect(A().status).toBe('done');
  }, 240_000);

  it('B3: a deferred receive keeps an open gate-red block open', () => {
    const { p, A } = setup({ blocks: [{ code: 'gate-red', from: '2026-12-13T00:00:00.000Z', note: 'fake red gate' }] });
    const r = p.run('receive', 'A');
    expect(r.out).toMatch(/GATE DEFERRED/);
    const open = ((A() as { blocks?: Array<{ code: string; to?: string }> }).blocks ?? []).find((b) => !b.to);
    expect(open?.code).toBe('gate-red');
  }, 240_000);
});

describe('a commit count git cannot make', () => {
  it('show, release, pick and set say "commits not counted" and keep the warning, never null', () => {
    const p = attempt([attemptTask('A'), attemptTask('B', { status: 'running', branch: 'queue/B' })]);
    p.run(['pick', 'A', '--by', 'Kim']);
    const first = p.branch('A');
    const tip = p.g(['commit-tree', 'queue/A^{tree}', '-p', first, '-m', 'more work']);
    for (const id of ['A', 'B']) p.g(['update-ref', `refs/heads/queue/${id}`, tip]);
    fs.rmSync(path.join(p.folder, 'repo', '.git', 'objects', first.slice(0, 2), first.slice(2)), { force: true });
    const said = (...args: string[]) => {
      const r = p.run(args);
      expect(r.out + r.error, args.join(' ')).not.toMatch(/null commit|no commits/);
      return r.out + r.error;
    };
    expect(said('show', '--all')).toContain('commits not counted on queue/A');
    expect(said('release', 'A')).toContain('WARNING: queue/A: commits not counted');
    expect(p.find('A').status).toBe('waiting');
    expect(said('pick', 'A', '--by', 'Kim')).toContain('Worktree on the existing branch (commits not counted, base main)');
    const done = said('set', 'B', 'done');
    expect(done).toContain('B is set done by hand, but commits not counted on branch queue/B');
    expect(done).toMatch(/set B review, then \S+ merge B/);
    const left = said('set', 'A', 'cancelled');
    expect(left).toContain('Left behind: branch queue/A, commits not counted (some may not be merged)');
    expect(left).toContain('git branch -D queue/A (any commits on it go with it)');
  }, 120_000);

  it('receive and merge stop with a retry line, never "no commits", and the task is as before', () => {
    const p = attempt([attemptTask('A')]);
    p.run(['start', 'A']);
    const first = p.branch('A');
    const tip = p.g(['commit-tree', 'queue/A^{tree}', '-p', first, '-m', 'more work']);
    p.g(['update-ref', 'refs/heads/queue/A', tip]);
    p.report('A', RESULT('A'));
    // The tip is still readable, but the walk to the base meets a missing commit: rev-list --count fails.
    fs.rmSync(path.join(p.folder, 'repo', '.git', 'objects', first.slice(0, 2), first.slice(2)), { force: true });
    expect(p.g(['rev-parse', '--verify', 'refs/heads/queue/A'])).toBe(tip);
    expect(() => p.g(['rev-list', '--count', 'main..queue/A'])).toThrow();

    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.out + r.error).toContain('git could not count the commits of queue/A');
    expect(r.error).toMatch(/run \S+ receive A again/);
    expect(r.out + r.error).not.toMatch(/Nothing to receive|no commits/i);
    expect(p.find('A').status).toBe('running');

    p.patch('A', (o) => {
      o.status = 'review';
    });
    for (const flags of [[], ['--dry']]) {
      const m = p.run(['merge', 'A', '--without-fill', ...flags]);
      expect(m.out + m.error, flags.join(' ')).toContain('git could not count the commits of queue/A');
      expect(m.out + m.error, flags.join(' ')).not.toMatch(/no commits|already merged/);
      expect(p.find('A').status, flags.join(' ')).toBe('review');
    }
  }, 120_000);
});

describe('a receive gate run with no verdict', () => {
  it('says NOT COMPLETED in the output, the summary and the gates file, never RED', () => {
    const p = attempt([attemptTask('A')], { gates: { quick: ['node -e "process.exit(0)"'] }, gateQueue: { maxWaitMin: 0.05 } });
    // Another run holds the only gate slot (a live pid: this test's own), so receive's gate run gives up its wait.
    const queue = path.join(p.folder, 'gq');
    fs.mkdirSync(path.join(queue, 'slot-0'), { recursive: true });
    fs.writeFileSync(
      path.join(queue, 'slot-0', 'holder.json'),
      JSON.stringify({ project: 'other', kind: 'quick', track: 'X', pid: process.pid, started: new Date().toISOString() }),
    );
    Object.assign(p.env, { QUEUE_GATE_QUEUE: 'on', QUEUE_GATE_QUEUE_DIR: queue });
    delete p.env.RAVENSEAT_GATE_PARENT;
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    // The last quick gate was a heavy one: a light run would not wait for the slot.
    fs.appendFileSync(p.timeLog, `${JSON.stringify({ event: 'gate', kind: 'quick', duration_s: 500 })}\n`);
    const r = p.run(['receive', 'A']);
    const said = r.out.split('\n').filter((l) => l.startsWith('Gates NOT COMPLETED at '));
    expect(said.length, r.out + r.error).toBe(2); // where it happened, and the copy in the summary
    expect(r.out + r.error).not.toMatch(/Gates RED/);
    const file = path.join(p.scratch, 'gates-A.md');
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^# Quick gates for A at [0-9a-f]{12}: NOT COMPLETED \(exit 3\)/);
  }, 120_000);
});
