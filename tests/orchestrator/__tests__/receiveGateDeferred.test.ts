// =============================================================
// receiveGateDeferred.test.ts: DEFER-MERGE-1 (owner 13.12). receive defers a quick gate whose plan is over the class's
// time budget (GATE DEFERRED (UNVERIFIED), no gate evidence); `ravenseat merge` on the same tip and gate setup then
// honours it: no quick gate runs inside the merge lock, one UNVERIFIED line says it is deferred to the batch/pre-push
// gate, and base-health stays unverified on the merge commit, so push-check never counts it green. A new commit on the
// tip after the deferral: the merge runs the gate as before.
// Temporary repos and queues only (redteam/project.ts). Never the main repo.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { project, task, tmp } from './redteam/project';
import { merge } from './redteam/merge';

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

function setup() {
  const f = fakeTestChanged();
  const lint = 'node -e "process.exit(0)"';
  const gates = { quick: [lint, `${f.tc} --gate`], byClass: { K: [lint, `${f.tc} --gate --unit-only`] } };
  const p = project({
    gates: gates.quick,
    config: { gates, receiveChecks: { wideProbe: `${f.tc} --gate --list` }, baseGate: { enabled: true } },
    tasks: [task('A', { class: 'K' })],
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
    const m = merge(p, 'A');
    expect(m.code, m.out).toBe(0);
    expect(m.out).toMatch(/UNVERIFIED: A's quick gate at \w+ was deferred at receive .*deferred to the batch\/pre-push gate; push-check \/ CI proof covers it/);
    expect(m.out).not.toContain('GATES (merged tree)');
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
