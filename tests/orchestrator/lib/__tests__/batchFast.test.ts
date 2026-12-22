/* e2e-ok: runs queue.mjs merge --batch, merge-track.mjs and push-check.mjs in a temporary repo (BATCH-FAST-1 through the real CLI) */
// =============================================================
// batchFast.test.ts: BATCH-FAST-1 (owner 22.12: tests at merge must go fast). A merge --batch lands on the green quick
// gates its tasks already have, by the single merge's own reuse rule (merge-track.mjs itself is asked), and otherwise
// runs one quick gate over the batch's diff; the full gate stays before a push only.
// Temporary queues and repos only (QUEUE_FOLDER, QUEUE_GIT). The gate is injected (QUEUE_MERGE_RUNNING), the reuse rule
// is the real one. Never the main repo.
// =============================================================

import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js');
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];
const sha = (c: string) => c.repeat(40);

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|QUEUE_|RAVENSEAT_)/.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    GIT_AUTHOR_NAME: 'queue-test', GIT_AUTHOR_EMAIL: 'queue-test@example.invalid',
    GIT_COMMITTER_NAME: 'queue-test', GIT_COMMITTER_EMAIL: 'queue-test@example.invalid',
    ...extra,
  };
}

type Gates = { quick: string[]; full: string[]; byClass?: Record<string, string[]>; raisePaths?: string[] };
const GATES: Gates = { quick: ['node check.js'], full: ['node check.js', 'node suite.js'] };
/** Lines far enough apart for two tracks to change one file without a conflict. */
const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}`);
const changed = (at: number, text: string) => `${LINES.map((l, i) => (i === at ? text : l)).join('\n')}\n`;

/**
 * A temporary project on develop with trusted gate evidence on (mode own) and push.ciProof off. track() makes a task in
 * review; `green` is the command list of its green quick entry on the tip (null: no entry). The injected runner is the
 * batch gate only (red on a tip with broken.txt); its reuse step starts the real merge-track.mjs.
 */
function project({ gates = GATES, config = {} }: { gates?: Gates; config?: Record<string, unknown> } = {}) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-bf-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnv({}), windowsHide: true }).trim();
  g(['init', '-q', '-b', 'develop']);
  fs.writeFileSync(path.join(repo, 'shared.txt'), `${LINES.join('\n')}\n`);
  g(['add', '--', 'shared.txt']);
  g(['commit', '-q', '-m', 'start']);
  execFileSync('git', ['init', '-q', '--bare', path.join(folder, 'origin.git')], { env: cleanEnv({}), windowsHide: true });
  g(['remote', 'add', 'origin', path.join(folder, 'origin.git')]);
  g(['push', '-q', 'origin', 'develop']);
  const tasks: Record<string, unknown>[] = [];
  const entries: Record<string, unknown>[] = [];
  const store = path.join(folder, 'gate-evidence.json');
  const addGreen = (tip: string, commands: string[]) => {
    entries.push({
      id: `ge-${entries.length}`, sha: tip, kind: 'quick', ok: true, clean: true, setup_hash: GE.setupHash(gates), writer: 'orchestrator',
      commands, gates: commands, time: '2026-01-01T00:00:00.000Z',
    });
    fs.writeFileSync(store, JSON.stringify({ version: 1, entries }));
  };
  const writeQueue = () => seedQueue(folder, { tasks, projects: {}, now: '2026-01-01T00:00:00.000Z', extra: { limits: {}, next_migr: 3600 } });
  writeQueue();
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    baseBranch: 'develop', gates, baseGate: { enabled: false }, gateEvidence: { mode: 'own' },
    identity: { allow: ['queue-test@example.invalid'] }, ...config,
  }));
  const steps = path.join(folder, 'steps.jsonl');
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(runner, [
    "import { spawnSync } from 'node:child_process';",
    "import fs from 'node:fs';",
    'export default ({ step, cmd, args, tip, at }) => {',
    `  fs.appendFileSync(${JSON.stringify(steps)}, JSON.stringify({ step, tip, args: args ?? [] }) + '\\n');`,
    "  if (step === 'batch-reuse') {",
    "    const r = spawnSync(cmd, args, { cwd: at(), encoding: 'utf8', windowsHide: true });",
    '    return { code: r.status, out: r.stdout + r.stderr };',
    '  }',
    "  const broken = spawnSync('git', ['-C', process.env.QUEUE_GIT, 'cat-file', '-e', tip + ':broken.txt'], { windowsHide: true }).status === 0;",
    "  return broken ? { code: 1, out: 'RED: 1 of 1 gate(s) failed\\n' } : { code: 0, out: 'ALL GREEN' };",
    '};',
    '',
  ].join('\n'));
  const env = cleanEnv({
    QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    QUEUE_LOAD: 'free=100,cpu=5', QUEUE_WAIT: 'off', QUEUE_GATE_QUEUE: 'off', QUEUE_GATE_QUEUE_DIR: path.join(folder, 'gate-queue'),
    RAVENSEAT_TEST_RUNS_LOG: path.join(folder, 'test-runs.jsonl'), QUEUE_MERGE_RUNNING: runner,
  });
  const node = (script: string, ...args: string[]) =>
    new Promise<{ code: number | null; out: string }>((resolve) => {
      // hermetic-env: env is cleanEnv's, built above
      const child = spawn(process.execPath, [path.join(ORCH, script), ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = '';
      const timer = setTimeout(() => child.kill(), 200_000);
      child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
      child.stderr.setEncoding('utf8').on('data', (d: string) => { out += d; });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    });
  const gateArgs = () =>
    (fs.existsSync(steps) ? fs.readFileSync(steps, 'utf8') : '')
      .split('\n').filter(Boolean).map((l) => JSON.parse(l) as { step: string; args: string[] })
      .filter((s) => s.step === 'batch-gate').map((s) => s.args);
  const statusOf = (id: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: { id: string; status: string }[] }).tasks.find((t) => t.id === id)?.status;
  const track = (id: string, files: Record<string, string>, { cls = 'K', green = gates.quick, more = {} }: { cls?: string; green?: string[] | null; more?: Record<string, unknown> } = {}) => {
    g(['switch', '-q', '-c', `queue/${id}`, 'develop']);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), text);
    }
    g(['add', '--', ...Object.keys(files)]);
    g(['commit', '-q', '-m', `feat: ${id}`]);
    g(['switch', '-q', 'develop']);
    const tip = g(['rev-parse', `queue/${id}`]);
    if (green) addGreen(tip, green);
    tasks.push({
      id, title: `Task ${id}`, domain: 'dom', class: cls, status: 'review', mission: `The mission for ${id}.`, value: 5,
      depends_on: [], waiting_on: [], owned_files: Object.keys(files), started: '2026-01-01T00:00:00.000Z',
      delivered: `2026-01-01T00:0${tasks.length}:00.000Z`, branch: `queue/${id}`, gate_check: { ok: true, tip }, ...more,
    });
    writeQueue();
    return tip;
  };
  return { folder, g, node, gateArgs, statusOf, track, addGreen, merge: (...args: string[]) => node('queue.mjs', 'merge', '--batch', ...args), head: () => g(['rev-parse', 'develop']) };
}

describe('BATCH-FAST-1: the pure rules', () => {
  it('AC1: gateKindFor never asks for the full gate for U, K and D tasks, and knows no push setting', () => {
    const k = BM.gateKindFor([{ id: 'A', class: 'U' }, { id: 'B', class: 'K' }, { id: 'C', class: 'D' }]);
    expect(k).toMatchObject({ kind: 'quick', cls: 'D' });
    expect(k.why).toContain('the full run before push stays');
  });

  it('AC4: gateKindFor: a raised path runs the D+ list, class D+, a migration and an unknown class the full gate', () => {
    expect(BM.gateKindFor([{ id: 'A', class: 'K' }, { id: 'B', class: 'D', raised: 'x/y.js (x/)' }])).toMatchObject({ kind: 'quick', cls: 'D+' });
    expect(BM.gateKindFor([{ id: 'A', class: 'D+' }]).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K', migr_block: 'M3600' }]).kind).toBe('full');
    expect(BM.gateKindFor([{ id: 'A', class: 'K', raised: 'x (x)' }, { id: 'B', class: null }]).kind).toBe('full');
  });

  it('reuseVerdict: only a REUSED line for exactly the tip, from a merge that finished, is a pass', () => {
    const tip = sha('a');
    expect(BM.reuseVerdict({ code: 0, out: `x\nREUSED TIP EVIDENCE ${tip} | clean merge (3 ms)\n` }, tip)).toEqual({ ok: true, layer: 'reuseTip', why: 'clean merge (3 ms)' });
    expect(BM.reuseVerdict({ code: 0, out: `REUSED RECEIVE EVIDENCE ${tip} | same tree` }, tip)).toMatchObject({ ok: true, layer: 'reuseReceive' });
    // A green gate on an older tip, a merge that stopped, and no line at all.
    expect(BM.reuseVerdict({ code: 0, out: `REUSED TIP EVIDENCE ${sha('b')} | clean merge` }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 1, out: `REUSED TIP EVIDENCE ${tip} | clean merge` }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: null, out: '' }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 0, out: 'merged' }, tip).ok).toBe(false);
    expect(BM.reuseVerdict({ code: 0, out: `GATE SCOPE base-delta ${tip} ${sha('c')} | the base moved and 1 file(s) changed on both sides` }, tip))
      .toEqual({ ok: false, why: 'the base moved and 1 file(s) changed on both sides' });
  });

  it('chainReuse: each task is asked on the chain before it; a missing or older gate is never a pass and is not asked', () => {
    const base = sha('0');
    const chain = [{ id: 'A', tip: sha('a'), commit: sha('1'), gate: 'green' }, { id: 'B', tip: sha('b'), commit: sha('2'), gate: 'green' }];
    const asked: string[] = [];
    const yes = (prev: string, c: { id: string }) => { asked.push(`${c.id} on ${prev.slice(0, 1)}`); return { ok: true, layer: 'reuseTip', why: 'ok' }; };
    expect(BM.chainReuse({ base, chain, reuse: yes })).toMatchObject({ all: true, reused: [{ id: 'A' }, { id: 'B' }] });
    expect(asked).toEqual(['A on 0', 'B on 1']);
    for (const gate of ['missing', 'stale', 'deferred', 'timeout', undefined]) {
      asked.length = 0;
      const r = BM.chainReuse({ base, chain: [{ ...chain[0], gate }, chain[1]], reuse: yes });
      expect(r.all, String(gate)).toBe(false);
      expect(r.why).toContain('A: no green quick gate on its tip to reuse');
      expect(r.missed).toEqual(['A']);
      expect(asked).toEqual(['B on 1']);
    }
    expect(BM.chainReuse({ base, chain: [{ ...chain[0], wired: ['w1'] }], reuse: yes }).all).toBe(false);
    expect(BM.chainReuse({ base, chain, reuse: () => null }).all).toBe(false);
    expect(BM.chainReuse({ base, chain: [], reuse: yes }).all).toBe(false);
  });

  it('AC6: gateUsedText names the gate, how long and why; an older state still reads', () => {
    expect(BM.gateUsedText({ gate_runs: 0, gate_kind: 'reused', gate_sec: 4, gate_why: 'all green' })).toBe("no new gate run (reused the tasks' green quick gates) in 4 s: all green");
    expect(BM.gateUsedText({ gate_runs: 1, gate_kind: 'quick', gate_sec: 300, gate_why: 'B: shared' })).toBe('1 quick gate run(s) in 5.0 min: B: shared');
    expect(BM.gateUsedText({ gate_runs: 2 })).toBe('2 full gate run(s)');
  });

  it('batchCost: a batch with a quick gate never costs more than one at a time, so it pays', () => {
    expect(BM.batchCost({ shares: [0.1, 0.1], Q: 600, F: 6000, kind: 'quick' })).toMatchObject({ solo: 120, batch: 120, pays: true });
    expect(BM.batchCost({ shares: [1, 1, 1], Q: 600, F: 6000, kind: 'quick' })).toMatchObject({ solo: 1800, batch: 600, pays: true });
    expect(BM.batchCost({ shares: [1, 1], Q: null, F: null, kind: 'quick' }).pays).toBe(true);
  });
});

describe('BATCH-FAST-1: merge --batch in a temp repo, push.ciProof off', { concurrent: true, timeout: 240_000 }, () => {
  it('AC1, AC2, AC5, AC6: green U, K and D tasks with no shared file land with no gate run, and push-check still asks for the full gate', async () => {
    const p = project();
    const tips = [p.track('A', { 'a.txt': 'A\n' }, { cls: 'U' }), p.track('B', { 'b.txt': 'B\n' }), p.track('C', { 'c.txt': 'C\n' }, { cls: 'D' })];
    // The base moved since the gates, in a file no task has.
    fs.writeFileSync(path.join(p.g(['rev-parse', '--show-toplevel']), 'other.txt'), 'base\n');
    p.g(['add', '--', 'other.txt']);
    p.g(['commit', '-q', '-m', 'the base moves']);
    const r = await p.merge('A', 'B', 'C');
    expect(r.code, r.out).toBe(0);
    expect(p.gateArgs()).toEqual([]);
    expect(r.out).toMatch(/BATCH DONE: 3 task\(s\) on develop at \w+ with no new gate run \(reused the tasks' green quick gates\) in [\d.]+ (s|min): the green quick gates of A, B, C hold/);
    expect(['A', 'B', 'C'].map(p.statusOf)).toEqual(['done', 'done', 'done']);
    for (const t of tips) expect(() => p.g(['merge-base', '--is-ancestor', t, 'develop'])).not.toThrow();
    // AC5: neither the reuse nor a green quick run on the very tip is a proof for the push.
    expect((await p.node('push-check.mjs')).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
    p.addGreen(p.head(), GATES.quick);
    expect((await p.node('push-check.mjs')).out).toContain('Verdict: BLOCKED (no green full gate recorded on');
  });

  it('AC3, AC6: tasks that share a file get one quick gate, which picks its tests from what they change on top of the reused ones', async () => {
    const p = project();
    p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'shared.txt': changed(25, 'B') });
    const tipC = p.track('C', { 'c.txt': 'C\n' });
    const r = await p.merge('A', 'B', 'C');
    expect(r.code, r.out).toBe(0);
    // A and C may land on their own gates, B shares shared.txt with A: B goes last and its changes pick the tests.
    const base = p.g(['rev-parse', 'develop^1']);
    expect(() => p.g(['merge-base', '--is-ancestor', tipC, base])).not.toThrow();
    expect(p.g(['diff', '--name-only', base, 'develop'])).toBe('shared.txt');
    const runs = p.gateArgs();
    expect(runs.length).toBe(1);
    expect(runs[0]).toContain('--quick');
    expect(runs[0]).not.toContain('--full');
    expect(runs[0][runs[0].indexOf('--track-base') + 1]).toBe(base);
    expect(runs[0][runs[0].indexOf('--track-tip') + 1]).toBe(p.head());
    expect(r.out).toMatch(/BATCH DONE: 3 task\(s\) on develop at \w+ with 1 quick gate run\(s\) in [\d.]+ (s|min): B: .*changed on both sides.*\(shared\.txt\).*the green gates of A, C are reused, so the tests are picked from the changes of B\b/);
  });

  it('a task whose file the base changed since its gate is gated again, and a red one is found with quick gates only', async () => {
    const p = project();
    p.track('A', { 'shared.txt': changed(2, 'A') });
    p.track('B', { 'b.txt': 'B\n', 'broken.txt': 'red\n' });
    p.track('C', { 'c.txt': 'C\n' });
    fs.writeFileSync(path.join(p.g(['rev-parse', '--show-toplevel']), 'shared.txt'), changed(25, 'base'));
    p.g(['commit', '-q', '-m', 'the base changes shared.txt', '--', 'shared.txt']);
    const r = await p.merge('A', 'B', 'C');
    expect(r.out).toMatch(/CULPRIT B/);
    expect(p.gateArgs().length).toBeGreaterThan(2);
    for (const a of p.gateArgs()) {
      expect(a).toContain('--quick');
      expect(a).not.toContain('--full');
    }
    expect(['A', 'B', 'C'].map(p.statusOf)).toEqual(['done', 'review', 'done']);
  });

  it('with the base gate on, a batch that ran no gate records the base as unverified, never green', async () => {
    const p = project({ config: { baseGate: { enabled: true } } });
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const health = path.join(p.folder, 'base-health.json');
    const entry = { tip: p.head(), branch: 'develop', status: 'green', at: new Date().toISOString(), commands: GATES.quick };
    fs.writeFileSync(health, JSON.stringify({ current: entry, history: [entry] }));
    const r = await p.merge('A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(p.gateArgs()).toEqual([]);
    expect(r.out).toContain('BASE UNVERIFIED: develop at');
    expect(JSON.parse(fs.readFileSync(health, 'utf8')).current).toMatchObject({ tip: p.head(), status: 'unverified' });
  });

  it('with before.merge hooks no trial merge asks the reuse rule (it would run each hook a second time), so the quick gate runs', async () => {
    const p = project({ config: { hooks: { 'before.merge': [{ cmd: ['node', '-e', '0'] }] } } });
    p.track('A', { 'a.txt': 'A\n' });
    p.track('B', { 'b.txt': 'B\n' });
    const r = await p.merge('A', 'B');
    expect(r.code, r.out).toBe(0);
    expect(p.gateArgs().length).toBe(1);
    expect(r.out).toContain('which a trial merge would run twice');  });

  it('AC4: a raised path reuses only a green D+ list, and class D+ and a migration stay out of the batch', async () => {
    const gates: Gates = { ...GATES, byClass: { K: ['node k.js'], 'D+': ['node dplus.js'] }, raisePaths: ['special/'] };
    const K = ['node k.js'];
    // R is raised with only its class K list green: no reuse of it, whatever receive's record says; the D+ list runs.
    const weak = project({ gates });
    weak.track('A', { 'a.txt': 'A\n' }, { green: K });
    weak.track('R', { 'special/r.txt': 'R\n' }, { green: K });
    weak.track('C', { 'c.txt': 'C\n' }, { green: K });
    const r1 = await weak.merge('A', 'R', 'C');
    expect(r1.code, r1.out).toBe(0);
    expect(weak.gateArgs().length).toBe(1);
    expect(weak.gateArgs()[0]).toEqual(expect.arrayContaining(['--quick', '--class', 'D+']));
    expect(r1.out).toMatch(/BATCH DONE: .* with 1 quick gate run\(s\) .*: R: no green quick gate on its tip to reuse/);

    // With the D+ list green on its tip it may, as in its single merge. D+ and a migration are single merges.
    const strong = project({ gates });
    strong.track('A', { 'a.txt': 'A\n' }, { green: K });
    strong.track('R', { 'special/r.txt': 'R\n' }, { green: ['node dplus.js'] });
    strong.track('P', { 'p.txt': 'P\n' }, { cls: 'D+', green: ['node dplus.js'] });
    strong.track('M', { 'm.txt': 'M\n' }, { green: K, more: { migr_block: 'M3600' } });
    const r2 = await strong.merge('A', 'R', 'P', 'M');
    expect(r2.code, r2.out).toBe(0);
    expect(r2.out).toContain('class D+ always merges solo');
    expect(r2.out).toContain('a migration (M3600) merges solo');
    expect(r2.out).toContain('the green quick gates of A, R hold');
    expect(['A', 'R', 'P', 'M'].map(strong.statusOf)).toEqual(['done', 'done', 'review', 'review']);
  });
});
