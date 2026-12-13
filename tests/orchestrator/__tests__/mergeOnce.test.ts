// =============================================================
// mergeOnce.test.ts: MERGE-ONCE-1 (owner 13.12: tests once at merge, once before push) through the real CLI.
//
// Locks: (A1) a merge where the base moved runs the quick gate list exactly once, on the merged tree in a staging copy,
// and the base moves (a fast-forward to exactly that merge commit) only after green; the evidence is recorded for the
// merge commit (A5), never for the tip; (A2) a red merged-tree run leaves the base where it was, opens a gate-red block
// and starts no done; (A3) a clean merge with no relevant base change runs no gate (MERGE-REUSE-1 kept); (A4) a base
// change that is only the package.json version does not widen the gate.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT) with a staged merge runner
// (QUEUE_MERGE_RUNNING exporting `staged = true`): merge-track.mjs and gates.mjs run for real, with a non-test git identity
// in their environment (merge-track.mjs refuses a test identity). Never the main repo or the real queue.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { GATE, RES, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { readStore, storeFile } from '../../../plugin/scripts/orchestrator/lib/gateEvidence';

registerTempCleanup();

/** The staged runner: merge-track.mjs and gates.mjs run for real in the staging copy; every step is logged. */
function stagedProject() {
  const p = project({ gates: { quick: [GATE] } });
  const steps = path.join(p.folder, 'steps.log');
  fs.writeFileSync(
    path.join(p.folder, 'runner.mjs'),
    [
      "import fs from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      'export const staged = true;',
      "const IDENT = { GIT_AUTHOR_NAME: 'Merge Once', GIT_AUTHOR_EMAIL: 'merge-once@test.local', GIT_COMMITTER_NAME: 'Merge Once', GIT_COMMITTER_EMAIL: 'merge-once@test.local' };",
      'export default (x) => {',
      `  fs.appendFileSync(${JSON.stringify(steps)}, x.step + '\\n');`,
      "  if (x.step !== 'staged-merge' && x.step !== 'staged-gates') return { code: 0, out: '' };",
      '  const r = spawnSync(x.cmd, x.args, { cwd: x.cwd, encoding: "utf8", env: { ...process.env, ...IDENT } });',
      "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
      '};',
      '',
    ].join('\n'),
  );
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
  const mergeLog = () => fs.readFileSync(path.join(p.scratch, 'merge-A.log'), 'utf8');
  return { ...p, head, entries, baseCommit, toReview, receive, mergeLog };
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
    p.commitOk();
    p.receive();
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
});
