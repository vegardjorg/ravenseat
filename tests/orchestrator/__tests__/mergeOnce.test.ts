// =============================================================
// mergeOnce.test.ts: MERGE-ONCE-1 (owner 13.12: tests once at merge, once before push) through the real CLI.
//
// Locks: (A1) a merge where the base moved runs the quick gate list exactly once, on the merged tree in a staging copy,
// and the base moves (a fast-forward to exactly that merge commit) only after green; the evidence is recorded for the
// merge commit (A5), never for the tip; (A2) a red merged-tree run leaves the base where it was, opens a gate-red block
// and starts no done; (A3) a clean merge with no relevant base change runs no gate (MERGE-REUSE-1 kept); (A4) a base
// change that is only the package.json version does not widen the gate. FIXUSER-6 (FR-115): a fast-forward that fails
// after a green run is landed by merge --resume with no second gate run, and only while the base has not moved.
// MERGE-SAFE-PACK-1: merge stops while a receive of the task runs, and merge-track.mjs reuses a tip run that skipped a
// { cmd, paths } row only while the track changed nothing under those paths.
// Also single smoke tests of CLI lines that had only a unit test (the "smoke" blocks at the end), kept here so they need
// no E2E file of their own.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT) with a staged merge runner
// (QUEUE_MERGE_RUNNING exporting `staged = true`): merge-track.mjs and gates.mjs run for real, with a non-test git identity
// in their environment (merge-track.mjs refuses a test identity). Never the main repo or the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startOnce } from './fixtures/gitTemplate';
import { GATE, ORCH, RES, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { cleanEnv, runNode } from './helpers/runNode';
import { hookAnswer, stderrWords } from './redteam/hooks';
import { closeWindow, openWindow, readStore, storeFile } from '../../../plugin/scripts/orchestrator/lib/gateEvidence';

registerTempCleanup();

/**
 * What the staged runner does instead of a plain real run (MERGE-ONCE-1 r2, the new stops): green-no-entry (gates exit 0
 * and record nothing), capped (the gate step reaches its cap), tamper (a tampered entry for the track appears during a
 * red run), base-moves (a commit lands on the base during a green run), no-merge (the staging "merge" is a plain commit).
 */
type Mode = 'real' | 'green-no-entry' | 'capped' | 'tamper' | 'base-moves' | 'no-merge' | 'interrupt' | 'ff-blocked';

/** Marks every stored entry on `sha` as one that came through a sealed run file (or takes the mark off again). */
function sealEntries(folder: string, sha: string, on = true) {
  const file = storeFile(folder);
  const store = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Array<Record<string, unknown>> };
  const hit = store.entries.filter((e) => e.sha === sha);
  expect(hit.length).toBeGreaterThan(0);
  for (const e of hit) {
    if (on) e.via = 'sealed';
    else delete e.via;
  }
  fs.writeFileSync(file, JSON.stringify(store));
}

/** The staged runner: merge-track.mjs and gates.mjs run for real in the staging copy; every step is logged. */
function stagedProject(config: Record<string, unknown> = { gates: { quick: [GATE] } }) {
  const p = project(config);
  const steps = path.join(p.folder, 'steps.log');
  const modeFile = path.join(p.folder, 'runner-mode');
  fs.writeFileSync(
    path.join(p.folder, 'runner.mjs'),
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { spawnSync } from 'node:child_process';",
      'export const staged = true;',
      "const IDENT = { GIT_AUTHOR_NAME: 'Merge Once', GIT_AUTHOR_EMAIL: 'merge-once@test.local', GIT_COMMITTER_NAME: 'Merge Once', GIT_COMMITTER_EMAIL: 'merge-once@test.local' };",
      `const MODE_FILE = ${JSON.stringify(modeFile)};`,
      `const STORE = ${JSON.stringify(storeFile(p.folder))};`,
      `const REPO = ${JSON.stringify(p.repo)};`,
      'const gitIn = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...IDENT } });',
      'export default (x) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, x.step + '\\n');`,
      "  if (x.step !== 'staged-merge' && x.step !== 'staged-gates') return { code: 0, out: '' };",
      "  const mode = fs.existsSync(MODE_FILE) ? fs.readFileSync(MODE_FILE, 'utf8').trim() : 'real';",
      "  if (x.step === 'staged-merge' && mode === 'no-merge') { gitIn(x.cwd, ['commit', '-q', '--allow-empty', '-m', 'not a merge']); return { code: 0, out: 'merged' }; }",
      "  if (x.step === 'staged-gates' && mode === 'green-no-entry') return { code: 0, out: 'all green' };",
      "  if (x.step === 'staged-gates' && mode === 'capped') return { code: 1, out: '', timedOut: true };",
      "  if (x.step === 'staged-gates' && mode === 'interrupt') return { code: 1, out: '', signal: 'SIGINT' };",
      "  if (x.step === 'staged-gates' && mode === 'tamper') {",
      "    let s = { version: 1, entries: [] };",
      "    try { s = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch {}",
      "    s.entries.push({ id: 'tamper-1', writer: 'orchestrator', track: 'A', kind: 'quick', sha: '0'.repeat(40), ok: false, tampered: true, tamper_reason: 'the store was changed in the test', time: new Date().toISOString() });",
      '    fs.writeFileSync(STORE, JSON.stringify(s));',
      "    return { code: 1, out: 'red' };",
      '  }',
      '  const r = spawnSync(x.cmd, x.args, { cwd: x.cwd, encoding: "utf8", env: { ...process.env, ...IDENT } });',
      "  if (x.step === 'staged-gates' && mode === 'base-moves') {",
      "    fs.writeFileSync(path.join(REPO, 'moved.txt'), 'moved\\n');",
      "    gitIn(REPO, ['add', '--', 'moved.txt']);",
      "    gitIn(REPO, ['commit', '-q', '-m', 'base: moved during the run']);",
      '  }',
      // FIXUSER-6 (FR-115): a file in the way appears in the main tree during a green run, so the fast-forward fails.
      "  if (x.step === 'staged-gates' && mode === 'ff-blocked') {",
      "    fs.mkdirSync(path.join(REPO, 'lib'), { recursive: true });",
      "    fs.writeFileSync(path.join(REPO, 'lib', 'OK.ts'), 'in the way\\n');",
      '  }',
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
      '};',
      '',
    ].join('\n'),
  );
  const mode = (m: Mode) => fs.writeFileSync(modeFile, m);
  const head = () => p.g(['rev-parse', 'develop']);
  const entries = () => readStore(storeFile(p.folder)).entries as Array<Record<string, unknown>>;
  /** A commit on the base branch (the main checkout is on develop). */
  const baseCommit = (file: string, text: string) => {
    fs.writeFileSync(path.join(p.repo, file), text);
    p.g(['add', '--', file]);
    p.g(['commit', '-q', '-m', `base: ${file}`]);
  };
  const toReview = () => {
    const q = p.queue();
    q.tasks[0].status = 'review';
    p.setQueue(q);
  };
  /** receive on the tip (ravenseat's own green quick gate run: the tip's evidence). */
  const receive = () => {
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.out + r.error).toBe(0);
    expect(p.find().status).toBe('review');
  };
  /** The track commits lib/OK.ts and is received; done for real once per config (startOnce). */
  const delivered = () => startOnce(`staged ${JSON.stringify(config)}`, p.folder, () => (p.commitOk(), receive()));
  const mergeLog = () => fs.readFileSync(path.join(p.scratch, 'merge-A.log'), 'utf8');
  const seal = (sha: string, on = true) => sealEntries(p.folder, sha, on);
  return { ...p, head, entries, baseCommit, toReview, receive, delivered, mergeLog, mode, seal };
}

describe('MERGE-ONCE-1: one gate run per merge, on the merged tree, before the base moves', () => {
  it('A1/A5: the base moved and the tip has no evidence: the gate list runs once, on the merge commit, and the base fast-forwards to it after green', () => {
    const p = stagedProject();
    p.commitOk();
    p.baseCommit('README.md', 'start\nbase moved\n');
    p.toReview();
    const before = p.head();
    const tip = p.tip();
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    // No separate run on the tip before the merge, and no second run after it.
    expect(m.out).not.toContain('GATES (merge) for A');
    expect(m.out).toContain('GATES (merged tree) for A');
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
    const after = p.head();
    expect(after).not.toBe(before);
    expect(p.g(['rev-parse', `${after}^1`])).toBe(before);
    expect(p.g(['rev-parse', `${after}^2`])).toBe(tip);
    // Exactly one gate run during the merge, recorded for the merge commit itself (push-check and base-health read it).
    const added = p.entries().slice(n0);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ sha: after, kind: 'quick', ok: true });
  }, 180_000);

  // H2 (review 17.12 21:38): with merge.strategy squash the staging copy holds a squash commit (one parent, Queue-Tip),
  // which the staged merge refused as NOT MERGED every time (it asked for HEAD^2 only).
  it('H2: a squash merge in the staging copy lands: one parent, Queue-Tip = the tip, gated once on that commit', () => {
    const p = stagedProject({ gates: { quick: [GATE] }, merge: { strategy: 'squash' } });
    p.commitOk();
    p.baseCommit('README.md', 'start\nbase moved\n');
    p.toReview();
    const before = p.head();
    const tip = p.tip();
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out + m.error).not.toContain('NOT MERGED');
    const after = p.head();
    expect(after).not.toBe(before);
    expect(p.g(['rev-list', '--parents', '-n', '1', after]).split(' ').slice(1)).toEqual([before]);
    expect(p.g(['log', '-1', '--format=%B', after])).toContain(`Queue-Tip: ${tip}`);
    expect(p.entries().some((e) => e.sha === after && e.kind === 'quick' && e.ok === true)).toBe(true);
  }, 180_000);

  it('A2: a red merged-tree run leaves the base where it was, opens a gate-red block and starts no done', () => {
    const p = stagedProject();
    // No lib/OK.ts on the tip: GATE is red on the merged tree.
    p.baseCommit('README.md', 'start\nbase moved\n');
    p.toReview();
    const before = p.head();
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).toBe(1);
    expect(m.error).toContain('STOP: A is not merged');
    expect(m.error).toContain(`develop is untouched at ${before.slice(0, 12)}`);
    expect(p.head()).toBe(before);
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates']);
    const t = p.find();
    expect(t.status).toBe('review');
    expect(t.gate_check).toMatchObject({ ok: false, tip: p.tip(), base: before });
    expect((t.blocks as Array<Record<string, unknown>>).some((b) => b.code === 'gate-red' && !b.closed)).toBe(true);
    // No merge state is left behind: the next merge is a plain one.
    expect(fs.existsSync(path.join(p.folder, 'merge-state-A.json'))).toBe(false);
  }, 180_000);

  it('A3: a clean merge with no relevant base change reuses the tip\'s green run and runs no gate', () => {
    const p = stagedProject();
    p.delivered();
    p.baseCommit('README.md', 'start\nbase moved\n');
    const before = p.head();
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain("reused the tip's green gate");
    expect(p.mergeLog()).toContain('REUSED TIP EVIDENCE');
    expect(p.stepsRun()).toEqual(['staged-merge', 'done']);
    expect(p.entries().length).toBe(n0);
    expect(p.g(['rev-parse', 'develop^1'])).toBe(before);
    // GATE-COUNT-2: the reuse acted with no gate run, so it has one gateLayer row in the time log (counted once).
    const layerRows = fs
      .readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l.includes('"gateLayer"'))
      .map((l) => JSON.parse(l));
    expect(layerRows).toHaveLength(1);
    expect(layerRows[0]).toMatchObject({ event: 'gateLayer', layer: 'reuseTip', source: 'merge', track: 'A' });
  }, 180_000);

  // The rules are in lib/__tests__/baseReuse.test.ts; this is the real merge, show, pulse-check and full gate.
  it('BASE-REUSE-1: after a reused gate show and pulse-check name the reuse, and a green full gate on the merge commit clears it', () => {
    const OK = 'node -e "process.exit(0)"';
    const p = stagedProject({ baseGate: { enabled: true }, gates: { quick: [OK], full: [OK] } });
    p.commitOk();
    p.receive();
    p.baseCommit('README.md', 'start\nbase moved\n');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain("the merge reused the tip's green gate");
    const show = p.run('show');
    expect(show.out).toMatch(/BASE develop: unverified at [0-9a-f]{12} \(reused gate\)/);
    expect(show.out + show.error).not.toMatch(/time budget/);
    const pulse = p.run('pulse-check');
    expect(pulse.out, pulse.error).toMatch(/STUCK unverified: .*reused the green gate/);
    expect(pulse.out).not.toMatch(/time budget|FIXED unverified/);

    const env = cleanEnv({ QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo });
    const full = runNode(path.join(ORCH, 'gates.mjs'), ['--full', '--evidence', '--cwd', p.repo], { env, cwd: p.folder });
    expect(full.code, full.out).toBe(0);
    expect(p.run('show').out).toMatch(/BASE develop: GREEN at [0-9a-f]{12} \(checked .* ago, the full gate\)/);
    expect(p.run('pulse-check', '--full').out).not.toContain('STUCK unverified');
  }, 180_000);

  it('A4: a base change that is only the package.json version does not widen the gate', () => {
    const p = stagedProject();
    const pkg = (version: string) => `${JSON.stringify({ name: 'demo', version, private: true, scripts: { test: 'node -v' } }, null, 2)}\n`;
    p.baseCommit('package.json', pkg('1.0.0'));
    // The track syncs the base, so package.json is in the merge base of both sides.
    p.g(['merge', '-q', '--no-edit', 'develop'], p.worktree);
    p.commitOk();
    p.receive();
    p.baseCommit('package.json', pkg('1.0.1'));
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain("reused the tip's green gate");
    // merge-track.mjs's own lines (in the merge log): no overlap from a release bump.
    expect(p.mergeLog()).toContain('REUSED TIP EVIDENCE');
    expect(p.mergeLog()).not.toContain('every run depends on');
    expect(p.stepsRun()).toEqual(['staged-merge', 'done']);
    expect(p.entries().length).toBe(n0);
  }, 180_000);

  it('A4: a base change that is only the package-lock.json version (top and packages[""]) does not widen the gate', () => {
    const p = stagedProject();
    const lock = (version: string) =>
      `${JSON.stringify({ name: 'demo', version, lockfileVersion: 3, requires: true, packages: { '': { name: 'demo', version } } }, null, 2)}\n`;
    p.baseCommit('package-lock.json', lock('1.0.0'));
    p.g(['merge', '-q', '--no-edit', 'develop'], p.worktree);
    p.commitOk();
    p.receive();
    p.baseCommit('package-lock.json', lock('1.0.1'));
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).toContain('REUSED TIP EVIDENCE');
    expect(p.mergeLog()).not.toContain('every run depends on');
    expect(p.stepsRun()).toEqual(['staged-merge', 'done']);
    expect(p.entries().length).toBe(n0);
  }, 180_000);

  it('A4 negative: a package.json change beyond the version widens the gate: the merged tree is tested', () => {
    const p = stagedProject();
    const pkg = (version: string, test: string) =>
      `${JSON.stringify({ name: 'demo', version, private: true, scripts: { test } }, null, 2)}\n`;
    p.baseCommit('package.json', pkg('1.0.0', 'node -v'));
    p.g(['merge', '-q', '--no-edit', 'develop'], p.worktree);
    p.commitOk();
    p.receive();
    p.baseCommit('package.json', pkg('1.0.1', 'node --version'));
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).not.toContain('REUSED TIP EVIDENCE');
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
    expect(p.entries().slice(n0)).toHaveLength(1);
  }, 180_000);
});

describe('MERGE-ONCE-1 P1-3: a staged run stopped only at the time budget leaves base-health naming the command', () => {
  // Green in the main checkout (the base check before the merge); in the staging copy it runs past the 2 s budget.
  const SLEEPY = 'node -e "if(/clean-gate/.test(process.cwd()))setTimeout(()=>{},20000)"';

  // MERGE-REUSE-1 (owner 13.12): the overlap rule in a real repo. A3 reuses with no shared file, A4 negative runs on a
  // manifest change; here a source file changed on both sides merges clean but is an overlap, so the merged tree runs.
  it('MERGE-REUSE-1: a file changed on both sides (a clean merge) runs the gate on the merged tree, never the tip run', () => {
    const p = stagedProject();
    const lines = (first: string, last: string) => `${first}\nb\nc\nd\n${last}\n`;
    p.baseCommit('shared.txt', lines('a', 'e'));
    p.g(['merge', '-q', '--no-edit', 'develop'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'shared.txt'), lines('track', 'e'));
    p.g(['add', '--', 'shared.txt'], p.worktree);
    p.commitOk();
    p.receive();
    p.baseCommit('shared.txt', lines('a', 'base'));
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).not.toContain('REUSED TIP EVIDENCE');
    expect(p.mergeLog()).toMatch(/changed on both sides or every run depends on \(shared\.txt\)/);
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
    expect(p.entries().slice(n0)).toHaveLength(1);
    // The merge holds both sides' lines (git may check it out with CRLF on Windows).
    expect(fs.readFileSync(path.join(p.repo, 'shared.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe(lines('track', 'base'));
  }, 180_000);

  // MERGE-REUSE-1 (owner 13.12): the GLOBAL list held only Node manifests, so a non-Node project reused the tip run after
  // its own manifest moved on the base.
  it('MERGE-REUSE-1: a pyproject.toml change on the base (a non-Node manifest) runs the gate on the merged tree', () => {
    const p = stagedProject();
    p.baseCommit('pyproject.toml', '[project]\nname = "demo"\ndependencies = []\n');
    p.g(['merge', '-q', '--no-edit', 'develop'], p.worktree);
    p.commitOk();
    p.receive();
    p.baseCommit('pyproject.toml', '[project]\nname = "demo"\ndependencies = ["requests"]\n');
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).not.toContain('REUSED TIP EVIDENCE');
    expect(p.mergeLog()).toMatch(/every run depends on \(pyproject\.toml\)/);
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
    expect(p.entries().slice(n0)).toHaveLength(1);
  }, 180_000);

  it('the unverified base-health entry carries timed_out_gates, so the next stop on the same command is red (JAM-1 M1)', () => {
    const p = stagedProject({ gates: { quick: [SLEEPY] }, baseGate: { enabled: true, timeoutSec: 2 } });
    p.commitOk();
    p.baseCommit('README.md', 'start\nbase moved\n');
    p.toReview();
    // FR-107: the base check before the merge ran SLEEPY in the main checkout under the same 2 s budget; on a loaded
    // machine a bare node start passed 2 s, base-health became unverified (time budget), the merge took the JAM-1 flow
    // (plain merge step, which this runner skips) and stopped NOT MERGED. The base is recorded green at its tip instead,
    // so only the staged run meets the budget.
    fs.writeFileSync(
      path.join(p.folder, 'base-health.json'),
      `${JSON.stringify({ current: { tip: p.head(), status: 'green', at: new Date().toISOString() }, history: [] }, null, 2)}\n`,
    );
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).not.toContain('checking it before the merge');
    // The staged run stopped at its budget: merged, never called verified.
    expect(m.out).not.toContain('Verified: your checks passed');
    expect(m.out).toMatch(/NOT VERIFIED: the quick gates gave no verdict: they stopped at the time budget \(\d+ s\)/);
    expect(p.stepsRun()).toContain('staged-gates');
    const h = JSON.parse(fs.readFileSync(path.join(p.folder, 'base-health.json'), 'utf8')) as { current: Record<string, unknown> };
    expect(h.current).toMatchObject({ status: 'unverified', timed_out: true, unverified_by: 'A', timed_out_gates: [SLEEPY] });
  }, 180_000);
});

describe('MERGE-ONCE-1 r2: every stop of the staged merge leaves the base where it was', () => {
  /** A track whose merged tree needs a gate run (no tip evidence, the base moved), ready to merge. */
  const ready = (mode: Mode) => {
    const p = stagedProject();
    p.commitOk();
    p.baseCommit('README.md', 'start\nbase moved\n');
    p.toReview();
    p.mode(mode);
    return { p, before: p.head() };
  };

  it('M1: gates that exit 0 but record no evidence for the merge commit are not green: GATE NOT RUN, no fast-forward', () => {
    const { p, before } = ready('green-no-entry');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(3);
    expect(m.error).toContain('GATE NOT RUN: A is not merged');
    expect(m.error).toContain('left no evidence');
    expect(p.head()).toBe(before);
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates']);
    expect(p.find().status).toBe('review');
  }, 180_000);

  it('a gate that rewrites a tracked file only on the merged tree is no proof: the merge and a resume stop and name the file', () => {
    // Exit 0 everywhere; it writes only where the track's file and the base's new README meet.
    const REWRITES = `node -e "const fs=require('fs');if(fs.existsSync('lib/OK.ts')&&fs.readFileSync('README.md','utf8').includes('base moved'))fs.appendFileSync('README.md','x')"`;
    const p = stagedProject({ gates: { quick: [REWRITES] } });
    p.commitOk();
    p.baseCommit('README.md', 'start\nbase moved\n');
    p.toReview();
    const before = p.head();
    const m = p.run('merge', 'A', '--without-fill');
    expect(p.head()).toBe(before);
    expect(m.code, m.out + m.error).toBe(3);
    expect(m.error).toContain('GATE NOT CLEAN: A is not merged');
    expect(m.error).toContain('tracked files changed while the gates ran: README.md');
    expect(m.error).toContain(`develop is untouched at ${before.slice(0, 12)}`);
    expect(m.error).not.toContain('never completed');
    expect(p.entries().at(-1)).toMatchObject({ kind: 'quick', ok: true, clean: false });
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates']);
    expect(p.find().status).toBe('review');
    const r = p.run('merge', 'A', '--resume', '--without-fill');
    expect(p.head()).toBe(before);
    expect(r.code).not.toBe(0);
    expect(r.error).toContain('tracked files changed while the gates ran: README.md');
    expect(p.stepsRun()).not.toContain('done');
  }, 180_000);

  it.each([
    ['on the merged tree', { status: 'green' }, ['staged-merge', 'staged-gates']],
    // A base left unverified by a time-out keeps the older flow: the run is on the track tip, before the merge.
    ['on the track tip', { status: 'unverified', timed_out: true }, []],
  ])('a gate %s that rewrites a tracked file and then stops at the time budget is not merged unverified: exit 3, the file named', (_name, health, steps) => {
    const SLOW_FIXER = `node -e "const fs=require('fs');if(fs.existsSync('lib/OK.ts')){fs.appendFileSync('README.md','x');setTimeout(()=>{},20000)}"`;
    const p = stagedProject({ gates: { quick: [SLOW_FIXER] }, baseGate: { enabled: true, timeoutSec: 4 } });
    p.commitOk();
    p.baseCommit('README.md', 'start\nbase moved\n');
    p.toReview();
    const before = p.head();
    fs.writeFileSync(path.join(p.folder, 'base-health.json'), JSON.stringify({ current: { tip: before, at: new Date().toISOString(), ...health }, history: [] }));
    const m = p.run('merge', 'A', '--without-fill');
    expect(p.head()).toBe(before);
    expect(m.code, m.out + m.error).toBe(3);
    expect(m.error).toContain('GATE NOT CLEAN: A is not merged');
    expect(m.error).toContain('tracked files changed while the gates ran: README.md');
    expect(p.stepsRun()).toEqual(steps);
    expect(p.find().status).toBe('review');
  }, 180_000);

  it('a gate run that reaches its cap is not run: exit 3, no fast-forward, no done', () => {
    const { p, before } = ready('capped');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(3);
    expect(m.error).toContain('GATE NOT RUN: A is not merged');
    expect(p.head()).toBe(before);
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates']);
  }, 180_000);

  it('a tampered gate run stops for the owner: no fast-forward, no done', () => {
    const { p, before } = ready('tamper');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(1);
    expect(m.out + m.error).toContain('the store was changed in the test');
    expect(p.head()).toBe(before);
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates']);
    expect(p.find().status).toBe('review');
  }, 180_000);

  it('the base moved during the gate run: not merged, the tested merge commit never lands', () => {
    const { p, before } = ready('base-moves');
    const tip = p.tip();
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    expect(m.out + m.error).toContain('moved during the merge');
    // The base holds only its own new commit, never the track.
    expect(p.g(['rev-parse', 'develop^'])).toBe(before);
    expect(() => p.g(['merge-base', '--is-ancestor', tip, 'develop'])).toThrow();
    expect(p.stepsRun()).not.toContain('done');
  }, 180_000);

  it('P2: uncommitted work in the main tree on a file the merge changes stops it before the staging copy, with the old text', () => {
    const { p, before } = ready('real');
    // An untracked lib/OK.ts in the main checkout: the fast-forward that brings the track's lib/OK.ts would fail.
    fs.mkdirSync(path.join(p.repo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, 'lib', 'OK.ts'), 'export const local = 1;\n');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    // The same stop as a merge in the main checkout (lib/mergeUserWork.js, red team RT-01): nothing runs, not even the
    // staged merge, and the user's file is as it was.
    expect(m.out + m.error).toMatch(/uncommitted work in this checkout: lib\/OK\.ts \(untracked\)[^\n]*\n[^\n]*Nothing was touched/);
    expect(p.stepsRun()).toEqual([]);
    expect(p.head()).toBe(before);
    expect(fs.readFileSync(path.join(p.repo, 'lib', 'OK.ts'), 'utf8')).toBe('export const local = 1;\n');
  }, 180_000);

  it('a staged change in the main tree stops the merge before the staging copy, with the old text (red team flow 3)', () => {
    const { p, before } = ready('real');
    fs.writeFileSync(path.join(p.repo, 'staged.txt'), 'staged by the user\n');
    p.g(['add', '--', 'staged.txt']);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    expect(m.out + m.error).toMatch(/staged changes that are not committed: staged\.txt[^\n]*\n[^\n]*Nothing was touched/);
    expect(p.stepsRun()).toEqual([]);
    expect(p.head()).toBe(before);
    expect(p.g(['diff', '--cached', '--name-only'])).toBe('staged.txt');
  }, 180_000);

  it('P2: Ctrl-C during the staged gate (exit 130) removes the staging copy', () => {
    const { p, before } = ready('interrupt');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).toBe(130);
    expect(p.head()).toBe(before);
    expect(p.g(['worktree', 'list', '--porcelain'])).not.toMatch(/clean-gate/);
  }, 180_000);

  // FIXUSER-6 (FR-115): the gates on the merged tree were green, but the fast-forward of the base failed (17.12 "unable
  // to write new index file"). --resume refused ("not in develop") and the next plain merge ran the gate again.
  it('a failed fast-forward after a green gate: --resume retries it to the tested merge commit, with no second gate run', () => {
    const { p, before } = ready('ff-blocked');
    const tip = p.tip();
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    expect(m.out + m.error).toContain('the fast-forward of develop');
    expect(m.out + m.error).toContain('merge A --resume');
    expect(p.head()).toBe(before);
    fs.rmSync(path.join(p.repo, 'lib', 'OK.ts'));
    p.mode('real');
    // EVIDENCE-SIMPLIFY-2: a sealed green on the merge commit never lands it in a new process; the plain one does.
    const sha = String(p.entries().at(-1)?.sha);
    p.seal(sha);
    const no = p.run('merge', 'A', '--resume', '--without-fill');
    expect(no.code).not.toBe(0);
    expect(no.error).toContain('was recorded while another gate run was open');
    expect(p.head()).toBe(before);
    p.seal(sha, false);
    const r = p.run('merge', 'A', '--resume', '--without-fill');
    expect(r.code, r.out + r.error).toBe(0);
    expect(r.out).toContain('FAST-FORWARD RETRIED');
    const after = p.head();
    expect(p.g(['rev-parse', `${after}^1`])).toBe(before);
    expect(p.g(['rev-parse', `${after}^2`])).toBe(tip);
    // One gate run in all, on the merge commit that landed; the resume ran no gate.
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
    const added = p.entries().slice(n0);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ sha: after, ok: true });
  }, 180_000);

  it('a failed fast-forward, then the base moves: --resume does not land the old merge commit and says to merge again', () => {
    const { p, before } = ready('ff-blocked');
    const tip = p.tip();
    p.run('merge', 'A', '--without-fill');
    fs.rmSync(path.join(p.repo, 'lib', 'OK.ts'));
    p.baseCommit('later.txt', 'later\n');
    const moved = p.head();
    expect(moved).not.toBe(before);
    const r = p.run('merge', 'A', '--resume', '--without-fill');
    expect(r.code).not.toBe(0);
    expect(r.error).toContain('is not in develop');
    expect(r.error).toContain('merge A (without --resume)');
    expect(p.head()).toBe(moved);
    expect(() => p.g(['merge-base', '--is-ancestor', tip, 'develop'])).toThrow();
  }, 180_000);

  it('a staging merge without the track tip as its second parent never lands', () => {
    const { p, before } = ready('no-merge');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).not.toBe(0);
    expect(m.out + m.error).toContain('as its second parent');
    expect(p.head()).toBe(before);
    expect(p.stepsRun()).toEqual(['staged-merge']);
  }, 180_000);
});

// EVIDENCE-SIMPLIFY-2: a green that came through a sealed run file (nothing checked who wrote it) never replaces a merge's
// own gate run, unless this merge wrote it. The plain green's side (no gate run) is A3 above and FIX-CORE-WIRE-1 below.
describe('EVIDENCE-SIMPLIFY-2: a sealed green on the tip runs the gate at merge', () => {
  it('the staged merge, base moved: no REUSED TIP line, one gate run on the merged tree', () => {
    const p = stagedProject();
    p.delivered();
    p.seal(p.tip());
    p.baseCommit('README.md', 'start\nbase moved\n');
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).not.toContain('REUSED');
    // The miss line merge --batch reads too (lib/batchMerge.js reuseVerdict), with the reason.
    expect(p.mergeLog()).toMatch(/^GATE SCOPE base-delta .*recorded while another gate run was open/m);
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
    expect(p.entries().slice(n0)).toHaveLength(1);
  }, 180_000);

  it('the staged merge, base not moved: no REUSED RECEIVE line, one gate run on the merged tree', () => {
    const p = stagedProject();
    p.delivered();
    p.seal(p.tip());
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).not.toContain('REUSED');
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
    expect(p.entries().slice(n0)).toHaveLength(1);
  }, 180_000);

  it('the merge that runs its gate on the tip runs it once, and uses its own run even when that was sealed', () => {
    // The base gate is on (its command is green on the base too), so the gates step after the merge reads the tip's run.
    const p = project({ gates: { quick: ['node --version'] }, baseGate: { enabled: true } });
    const entries = () => (readStore(storeFile(p.folder)).entries as Array<Record<string, unknown>>).filter((e) => e.sha === p.tip());
    p.commitOk();
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code, r.out + r.error).toBe(0);
    const tip = p.tip();
    sealEntries(p.folder, tip);
    const n0 = entries().length;
    // Another run's window is open for the whole merge, so merge's own run is sealed too.
    const other = openWindow(storeFile(p.folder), { env: {} });
    const m = p.run('merge', 'A', '--without-fill');
    closeWindow(other.window);
    expect(m.code, m.out + m.error).toBe(0);
    expect(m.out).toContain('GATES (merge) for A');
    const added = entries().slice(n0);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ sha: tip, ok: true, via: 'sealed' });
    expect(p.stepsRun()).not.toContain('gates');
  }, 180_000);

  // e2e-ok: the merge command clears the variable at its start and hands its environment to merge-track; only the real processes show it
  it('a run id that was in the environment before the merge started is not its own: the gate runs again', () => {
    const p = repoRootProject({ gates: { quick: [GATE] } });
    p.delivered();
    p.seal(p.tip());
    p.extraEnv.QUEUE_MERGE_OWN_RUNS = p.entries().map((e) => String(e.id)).join(',');
    expect(p.extraEnv.QUEUE_MERGE_OWN_RUNS).not.toBe('');
    const n0 = p.entries().length;
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).not.toContain('REUSED');
    expect(p.entries().slice(n0)).toHaveLength(1);
  }, 180_000);

  // cicd-RV133 (cicd-RV129 tests#3:L2): the other side of the case above, in merge-track.mjs's own gateReuseLine.
  // e2e-ok: merge-track.mjs reads the variable from its own environment; only its process shows it
  it('merge-track.mjs reuses a sealed green on the tip only when the id is one of this merge\'s own runs', () => {
    const ident = { GIT_AUTHOR_NAME: 'Merge Once', GIT_AUTHOR_EMAIL: 'merge-once@test.local', GIT_COMMITTER_NAME: 'Merge Once', GIT_COMMITTER_EMAIL: 'merge-once@test.local' };
    const p = repoRootProject({ gates: { quick: [GATE] } });
    p.delivered();
    p.seal(p.tip());
    const before = p.head();
    const own = p.entries().filter((e) => e.sha === p.tip()).map((e) => String(e.id)).join(',');
    const mergeTrack = (ids: string) => {
      p.g(['reset', '-q', '--hard', before]);
      const r = runNode(path.join(ORCH, 'merge-track.mjs'), ['queue/A', '--keep-worktree'], { env: { ...p.env, ...ident, QUEUE_MERGE_OWN_RUNS: ids }, cwd: p.repo });
      expect(r.code, r.out).toBe(0);
      return r.out;
    };
    expect(mergeTrack('someone-else')).not.toContain('REUSED');
    expect(mergeTrack(own)).toContain(`REUSED RECEIVE EVIDENCE ${p.tip()}`);
  }, 180_000);

  // TYPE-REVIEW-1, e2e-ok: gateReuseLine is in the merge-track.mjs script; only its process shows which gates it asks for
  it('merge-track.mjs reuses a green run of the gates of a task type only for that type', () => {
    const p = repoRootProject({ gates: { quick: ['node --version'] }, taskTypes: { site: { base: 'D', gates: [GATE] } } });
    const file = path.join(p.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    Object.assign(q.tasks.find((t: { id: string }) => t.id === 'A'), { class: 'D', type: 'site' });
    fs.writeFileSync(file, JSON.stringify(q));
    p.commitOk();
    p.receive();
    const before = p.head();
    const mergeTrack = (...cls: string[]) => {
      p.g(['reset', '-q', '--hard', before]);
      return runNode(path.join(ORCH, 'merge-track.mjs'), ['queue/A', '--keep-worktree', ...cls], { env: { ...p.env, GIT_AUTHOR_NAME: 'Merge Once', GIT_AUTHOR_EMAIL: 'merge-once@test.local', GIT_COMMITTER_NAME: 'Merge Once', GIT_COMMITTER_EMAIL: 'merge-once@test.local' }, cwd: p.repo }).out;
    };
    expect(mergeTrack('--gate-class', 'type:site')).toContain(`REUSED RECEIVE EVIDENCE ${p.tip()}`);
    expect(mergeTrack()).not.toContain('REUSED');
    expect(mergeTrack('--gate-class', 'type:other')).toContain('the gates of type:other are not in the config');
  }, 180_000);
});

/** stagedProject with the repo itself as the project root (the helper's root is no checkout, where no row is path-skipped). */
function repoRootProject(config: Record<string, unknown>) {
  const p = stagedProject(config);
  const env = cleanEnv({
    QUEUE_FOLDER: p.folder,
    QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'),
    QUEUE_ROOT: p.repo,
    QUEUE_GIT: p.repo,
    QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: path.join(p.folder, 'runner.mjs'),
  });
  /** Variables a test adds to the later commands. */
  const extraEnv: Record<string, string> = {};
  const run = (...args: string[]) => {
    const r = runNode(path.join(ORCH, 'queue.mjs'), args, { env: { ...env, ...extraEnv }, cwd: p.folder });
    return { code: r.code, out: r.timedOut ? r.out : r.stdout, error: r.stderr };
  };
  const receive = () => {
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = run('receive', 'A');
    expect(r.code, r.out + r.error).toBe(0);
    return r;
  };
  const delivered = () => startOnce(`repo root ${JSON.stringify(config)}`, p.folder, () => (p.commitOk(), receive()));
  return { ...p, run, receive, delivered, extraEnv, env };
}

describe('MERGE-RECEIVE-RUNNING-1 (FR-165): merge waits for a running receive', () => {
  it('receive prints its light review decision once, last; merge, --dry and --batch stop on a live receive and pass a dead one', () => {
    const tests = `node -e "console.log('Tests  3 passed (3)')"`;
    const p = repoRootProject({ gates: { quick: [tests] } });
    fs.mkdirSync(path.join(p.repo, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, '.github', 'workflows', 'ci.yml'), 'on: push\n');
    const r = p.receive();
    expect(r.out.split('No light review for A').length - 1).toBe(1);
    expect(r.out.indexOf('No light review for A')).toBeGreaterThan(r.out.indexOf('A: review'));
    expect(r.out.indexOf('No light review for A')).toBeGreaterThan(r.out.indexOf('Class K:'));

    // Receive removed its own claim when it ended.
    const claims = path.join(p.folder, 'receive-claims');
    expect(fs.readdirSync(claims)).toEqual([]);
    const claim = (pid: number) => {
      const now = new Date().toISOString();
      fs.writeFileSync(path.join(claims, 'p--A.json'), JSON.stringify({ pid, id: 'A', started: now, at: now }));
    };
    claim(process.pid);
    const before = p.head();
    const held = p.run('merge', 'A', '--without-fill');
    expect(held.code).toBe(1);
    expect(held.error).toContain(`RECEIVE RUNNING: A is not merged: its receive is still running (pid ${process.pid}`);
    expect(p.head()).toBe(before);
    expect(p.stepsRun()).toEqual([]);
    expect(p.run('merge', 'A', '--dry').out).toContain('its receive is still running');
    // A plain git identity in the repo, so the batch's own identity stop does not answer first.
    p.g(['config', 'user.name', 'Merge Once']);
    p.g(['config', 'user.email', 'merge-once@test.local']);
    expect(p.run('merge', '--batch', '--plan', 'A').out).toContain('its receive is still running');

    // A receive that died left its claim: its pid is no longer alive.
    const gone = spawnSync(process.execPath, ['--version'], { env: cleanEnv({}), windowsHide: true });
    claim(gone.pid);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.stepsRun()).toContain('staged-merge');
  }, 180_000);
});

describe('FIX-CORE-WIRE-1: merge-track.mjs asks for the tip evidence with the { cmd, paths } rows and the changed files', () => {
  const DOCS_CMD = 'node --version';
  const quick = [GATE, { cmd: DOCS_CMD, paths: ['docs/'] }];

  it('a row skipped for paths the track did not touch: the tip run is reused after the base moved', () => {
    const p = repoRootProject({ gates: { quick } });
    p.delivered();
    expect(p.entries().find((e) => e.sha === p.tip())).toMatchObject({ ok: true, path_skipped: [DOCS_CMD] });
    p.baseCommit('README.md', 'start\nbase moved\n');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).toContain('REUSED TIP EVIDENCE');
    expect(p.stepsRun()).toEqual(['staged-merge', 'done']);
  }, 180_000);

  it('the base did not move: the same tree reuses the run with the skipped row too', () => {
    const p = repoRootProject({ gates: { quick } });
    p.delivered();
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).toContain('REUSED RECEIVE EVIDENCE');
    expect(p.stepsRun()).toEqual(['staged-merge', 'done']);
  }, 180_000);

  it('a row skipped although the track changed a file under its paths: no reuse, the merged tree is tested', () => {
    const p = repoRootProject({ gates: { quick } });
    fs.mkdirSync(path.join(p.worktree, 'docs'));
    fs.writeFileSync(path.join(p.worktree, 'docs', 'a.md'), 'a\n');
    p.g(['add', '--', 'docs/a.md'], p.worktree);
    p.commitOk();
    p.receive();
    // The stored run is rewritten as one that skipped the docs row.
    const file = storeFile(p.folder);
    const store = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: Array<Record<string, unknown>> };
    const entry = store.entries.find((e) => e.sha === p.tip()) as Record<string, unknown>;
    expect(entry.gates).toContain(DOCS_CMD);
    entry.gates = (entry.gates as string[]).filter((c) => c !== DOCS_CMD);
    entry.path_skipped = [DOCS_CMD];
    fs.writeFileSync(file, JSON.stringify(store));
    p.baseCommit('README.md', 'start\nbase moved\n');
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code, m.out + m.error).toBe(0);
    expect(p.mergeLog()).not.toContain('REUSED');
    expect(p.stepsRun()).toEqual(['staged-merge', 'staged-gates', 'done']);
  }, 180_000);
});

describe('smoke: lines that had only a unit test', () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-nogit-'));
  afterAll(() => fs.rmSync(bare, { recursive: true, force: true }));

  it('fill reads the power once for the session and still answers', () => {
    const p = project({});
    // The machine's own folder is never used: the mark goes in the test's gate queue folder.
    const dir = path.join(p.folder, 'gate-queue');
    const env = cleanEnv({
      QUEUE_FOLDER: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'), QUEUE_ROOT: p.folder, QUEUE_GIT: p.repo,
      QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'), QUEUE_GATE_QUEUE_DIR: dir,
    });
    const r = runNode(path.join(ORCH, 'queue.mjs'), ['fill', '--max', '0', '--scratchpad', p.scratch], { env, cwd: p.folder });
    expect(r.code, r.out).toBe(0);
    // Whether the line shows depends on this machine's battery; the noted session shows that fill asked.
    expect(fs.readFileSync(path.join(dir, 'sleep-power-sessions'), 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('a launchable task: a launch written as a shell string is named by doctor; with an empty scratchpad name a plain start starts nothing and says how to launch it', () => {
    const bad = project({ clients: { codex: { launch: 'codex exec' } } });
    expect(bad.run('doctor').out).toMatch(/clients\.codex\.launch/);

    const p = project({ clients: { codex: { autoLaunch: true, launch: [process.execPath, '-e', '0'] } } });
    const q = p.queue();
    q.tasks.push({ ...q.tasks[0], id: 'CX1', title: 'Task CX1', client: 'codex', class: 'U', status: 'waiting', owned_files: ['docs/x.md'], started: undefined, branch: undefined, scratchpad: undefined });
    p.setQueue(q);
    const r = p.run('start', 'CX1', '--scratchpad', ''); // an empty name; with none named the default folder is used (SCRATCH-OUT-TEMP)
    expect(r.code, r.out + r.error).toBe(1);
    expect(r.out + r.error).toContain('ravenseat fill --ids CX1 --scratchpad <dir>');
    expect(r.out + r.error).toContain('Nothing was started');
    expect(p.queue().tasks.find((t: { id: string }) => t.id === 'CX1').status).toBe('waiting');
    expect(r.out).not.toMatch(/^LAUNCHED/m);
  });

  it('setup --client in a folder without git: exit 2, the git message, nothing written', () => {
    const r = runNode(path.join(ORCH, 'setup.mjs'), ['--client', 'antigravity'], { env: cleanEnv({ CLAUDE_PROJECT_DIR: undefined }), cwd: bare });
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain('this folder is not under git yet');
    expect(fs.readdirSync(bare)).toEqual([]);
  });
});

// How the red team reads one hook run (redteam/hooks.ts); here since that file starts processes.
describe('smoke: hookAnswer', () => {
  const ran = (x: object) => ({ error: undefined, status: 0, signal: null, stdout: '', stderr: '', ...x });
  const WARNING = "(node:123) ExperimentalWarning: a feature\n(node:9) [DEP0040] DeprecationWarning: the module\n(Use `node --trace-warnings ...` to show where the warning was created)\n";

  it('nothing on stdout and stderr is no decision; so is a Node warning alone', () => {
    expect(hookAnswer(ran({}), 'guard')).toBeNull();
    expect(stderrWords(WARNING)).toBe('');
    expect(hookAnswer(ran({ stderr: WARNING }), 'guard')).toBeNull();
  });

  it('exit 0 with no decision but words on stderr is a crash, also beside a warning', () => {
    for (const stderr of ['push guard: internal error', `${WARNING}push guard: internal error\n`])
      expect(() => hookAnswer(ran({ stderr }), 'guard')).toThrow('hook crashed: guard exited 0 with no decision but wrote on stderr: push guard: internal error');
  });

  it('a decision on stdout is read whatever stderr says', () => {
    expect(hookAnswer(ran({ stdout: '{"decision":"block"}', stderr: 'a note' }), 'guard')).toEqual({ decision: 'block' });
  });
});
