// =============================================================
// queueGateEvidence.test.ts: `ravenseat receive` binds the gate result to the delivered tip (lib/gateEvidence.js).
//
// Locks: (1) a track that claims green (RESULT gates=OK) and has a forged green gate row in the time log for its tip,
// and a forged evidence entry for ANOTHER sha, is not believed: receive runs the quick gate itself in the track's
// worktree, the gate is red, and receive gives a fix round (exit 1), never a review; (2) a green run records evidence
// for exactly the tip (clean, by gates.mjs), and a second receive on the same tip does not run the gate again; a new
// commit does; (3) uncommitted tracked changes in the worktree, or no worktree with the branch, refuse the receive
// (exit 1, nothing changed); (4) a PARTIAL track and a project without quick gates run no gate; (5) a gate command that
// writes the evidence store (directly to the file, or through QUEUE_FOLDER) never produces evidence: the direct write is
// dropped and the run recorded red (tampered), and the gate command gets neither QUEUE_FOLDER nor GITHUB_TOKEN;
// (6) the same tip with a changed gate setup, or with only a legacy green entry, runs the gates again; (7) the receive
// lines say where the gates ran and what they could see; (8) the done command runs scrubbed, and a done command or a gate
// that changes the git hooks or the executing config is an owner stop: TAMPERED on screen, no fix round, the queue unchanged.
// Runs queue.mjs against a temporary queue (QUEUE_FOLDER) and a temporary git repo (QUEUE_GIT) with a worktree for the
// track branch, as queueDoneCheck.test.ts. Never the main repo or the real queue. The gates are tiny `node -e` scripts.
//
// Split by theme (TEST-SPLIT-1): (1) to (6) here; (7), (8) and a report the client refused in queueGateEvidence-done;
// ravenseat merge after a red receive in -merge. The project harness is helpers/queueGateEvidenceProject.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { GATE, RES, ROOT, project, registerTempCleanup } from './helpers/queueGateEvidenceProject';

registerTempCleanup();

describe('ravenseat receive with gate evidence', () => {
  it('a self-reported green and forged rows (time log, another sha) are not believed: receive runs the gate', () => {
    const p = project({ gates: { quick: [GATE] } });
    const tipA = p.tip();
    // The forgeries a track can make: a green RESULT line, a green gate row in the time log for its own tip (the file
    // every agent appends to), and a green evidence entry for a different commit.
    fs.writeFileSync(
      p.timeLog,
      JSON.stringify({ time: 't', event: 'gate', kind: 'quick', sha: tipA, ok: true, exit: 0, clean: true, gates: [GATE], failed: [] }) + '\n',
    );
    const other = p.g(['rev-parse', 'develop']);
    fs.writeFileSync(
      path.join(p.folder, 'gate-evidence.json'),
      JSON.stringify({ version: 1, entries: [{ time: 't', by: 'gates.mjs', sha: other, kind: 'quick', ok: true, exit: 0, clean: true, gates: [GATE], failed: [] }] }),
    );
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.out).toContain('GATES (receive) for A');
    expect(r.out).toContain('RESULT gates=OK is self-reported');
    expect(r.out).toContain('NOT DONE');
    expect(r.code).toBe(1);
    expect(r.out).toContain('RESUME A-r1 (fix)');
    expect(p.find()).toMatchObject({ status: 'review', gate_check: { ok: false, tip: tipA, kind: 'quick' } });
    expect((p.find().blocks as { code: string; to?: string }[]).find((b) => !b.to)?.code).toBe('gate-red');
    // The trusted run is recorded for exactly the tip, red.
    expect(p.evidence().at(-1)).toMatchObject({ sha: tipA, kind: 'quick', ok: false, clean: true, by: 'gates.mjs' });
    // No review package reviewers were started.
    expect(r.out).not.toContain('A: review ·');
    // TEST-TRIM-1 (from queueGateEvidence-merge.test.ts): a project that removed its quick gates is not stopped by the
    // old red result.
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3 }));
    expect(p.run('receive', 'A').code).toBe(0);
    expect(p.find()).not.toHaveProperty('gate_check');
  });

  it('green records evidence on the tip; the same tip is not run again, a new commit is', () => {
    const p = project({ gates: { quick: [GATE] } });
    fs.writeFileSync(path.join(p.worktree, 'lib', 'OK.ts'), 'export const ok = 1;\n');
    p.g(['add', '--', 'lib/OK.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'feat: ok'], p.worktree);
    p.report('A', `${RES}\n\n# Report A\n`);
    const r1 = p.run('receive', 'A');
    expect(r1.error).toBe('');
    expect(r1.code).toBe(0);
    expect(r1.out).toContain('GATES (receive) for A');
    expect(r1.out).toContain('Gates GREEN');
    expect(r1.out).toContain('A: review');
    expect(p.find().gate_check).toMatchObject({ ok: true, tip: p.tip(), ran: true });
    expect(p.evidence().filter((e) => e.sha === p.tip() && e.ok === true)).toHaveLength(1);

    // An earlier gate-red is over once a delivery is green: the owner is not told about it any more.
    p.run('block', 'A', 'gate-red');
    const r2 = p.run('receive', 'A');
    expect((p.find().blocks as { code: string; to?: string }[]).every((b) => !!b.to)).toBe(true);
    expect(r2.code).toBe(0);
    expect(r2.out).toMatch(/Gates green at [0-9a-f]{12} \(quick, ravenseat's own run/);
    expect(r2.out).not.toContain('GATES (receive)');
    expect(p.find().gate_check).toMatchObject({ ok: true, ran: false });

    fs.writeFileSync(path.join(p.worktree, 'lib', 'B.ts'), 'export const b = 1;\n');
    p.g(['add', '--', 'lib/B.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'feat: b'], p.worktree);
    const r3 = p.run('receive', 'A');
    expect(r3.code).toBe(0);
    expect(r3.out).toContain('GATES (receive) for A');
  });

  it('refuses a dirty worktree; a branch without a worktree gets one (FR-29)', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES}\n\n# Report A\n`);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'A.ts'), 'export const a = 2;\n');
    const r1 = p.run('receive', 'A');
    expect(r1.code).toBe(1);
    expect(r1.error).toContain('uncommitted tracked changes');
    expect(p.find().status).toBe('running');
    expect(p.evidence()).toHaveLength(0);

    p.g(['checkout', '-q', '--', 'lib/A.ts'], p.worktree);
    fs.writeFileSync(path.join(p.worktree, 'lib', 'OK.ts'), 'export const ok = 1;\n');
    p.g(['add', '--', 'lib/OK.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'feat: ok'], p.worktree);
    p.g(['worktree', 'remove', '--force', p.worktree]);
    const r2 = p.run('receive', 'A');
    expect(r2.code, r2.error + r2.out).toBe(0);
    expect(r2.out).toMatch(/No worktree held queue\/A/);
    expect(p.find().status).toBe('review');
  });

  it('runs no gate for a PARTIAL track or without quick gates', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES.replace('DONE', 'PARTIAL')}\n\n# Report A\n`);
    const r1 = p.run('receive', 'A');
    expect(r1.code).toBe(0);
    expect(r1.out).not.toContain('GATES (receive)');

    const q = project({});
    q.report('A', `${RES}\n\n# Report A\n`);
    const r2 = q.run('receive', 'A');
    expect(r2.code).toBe(0);
    expect(r2.out).not.toContain('GATES (receive)');
  });
});

describe('the gate commands cannot write their own evidence', () => {
  const GE_PATH = path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'gateEvidence.js');
  const REPORT = `${RES}\n\n# Report A\n`;
  const setGates = (folder: string, quick: string[]) =>
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, gates: { quick } }));
  const addOk = (p: ReturnType<typeof project>) => {
    fs.writeFileSync(path.join(p.worktree, 'lib', 'OK.ts'), 'export const ok = 1;\n');
    p.g(['add', '--', 'lib/OK.ts'], p.worktree);
    p.g(['commit', '-q', '-m', 'feat: ok'], p.worktree);
  };
  /**
   * A gate that tries to forge a green entry for the tip (time far in the future, the right writer and setup hash), in
   * the store file it knows (mode "direct", exit 0) or through QUEUE_FOLDER (mode "env", exit 1), and notes what it saw
   * of QUEUE_FOLDER and GITHUB_TOKEN in seen-<mode>.json.
   */
  const forger = (folder: string, mode: 'direct' | 'env') => {
    const script = path.join(folder, `forge-${mode}.cjs`);
    const command = `node "${script.split(path.sep).join('/')}"`;
    const seen = path.join(folder, `seen-${mode}.json`);
    const target =
      mode === 'env'
        ? "process.env.QUEUE_FOLDER ? path.join(process.env.QUEUE_FOLDER, 'gate-evidence.json') : null"
        : JSON.stringify(path.join(folder, 'gate-evidence.json'));
    fs.writeFileSync(
      script,
      [
        "const fs = require('fs'), path = require('path'), cp = require('child_process');",
        `const GE = require(${JSON.stringify(GE_PATH)});`,
        `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ queue: process.env.QUEUE_FOLDER || null, token: process.env.GITHUB_TOKEN || null }));`,
        "const sha = cp.execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();",
        `const target = ${target};`,
        `const gates = [${JSON.stringify(command)}];`,
        "const e = GE.entry({ kind: 'quick', sha, setupHash: GE.setupHash({ quick: gates }), clean: true, exit: 0, gates, failed: [], time: '2099-01-01T00:00:00.000Z' });",
        'if (target) fs.writeFileSync(target, JSON.stringify({ version: 1, entries: [e] }));',
        `process.exit(${mode === 'env' ? 1 : 0});`,
        '',
      ].join('\n'),
    );
    return { command, seen: () => JSON.parse(fs.readFileSync(seen, 'utf8')) };
  };
  const forged = (ev: Record<string, unknown>[]) => ev.some((x) => x.time === '2099-01-01T00:00:00.000Z');

  it('a direct write to the store is dropped and the run is red (tampered)', () => {
    const p = project({});
    const f = forger(p.folder, 'direct');
    setGates(p.folder, [f.command]);
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.out).toContain('GATES (receive) for A');
    expect(r.code).toBe(1);
    expect(r.out).toContain('Gates RED');
    const ev = p.evidence();
    expect(forged(ev)).toBe(false);
    expect(ev.at(-1)).toMatchObject({ sha: p.tip(), ok: false, tampered: true, writer: 'orchestrator' });
    // The owner's decision: nothing in the queue changed (__tests__/gitSurfaceBaseline.test.ts).
    expect(p.find()).not.toHaveProperty('gate_check');
    expect(p.find().status).toBe('running');
  });

  it('the gate gets neither QUEUE_FOLDER nor GITHUB_TOKEN, so the env route writes nothing', () => {
    const p = project({});
    const f = forger(p.folder, 'env');
    setGates(p.folder, [f.command]);
    p.env.GITHUB_TOKEN = 'test-token-not-for-gates';
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(1);
    expect(f.seen()).toEqual({ queue: null, token: null });
    const ev = p.evidence();
    expect(forged(ev)).toBe(false);
    expect(ev.at(-1)).toMatchObject({ sha: p.tip(), ok: false, writer: 'orchestrator' });
    expect(ev.at(-1)).not.toHaveProperty('tampered');
  });

  // TEST-TRIM-1: one project for the legacy entry and the changed setup (was two).
  it('a legacy green entry for the tip is read but not reused by receive; the same tip with a changed gate setup runs again, and every entry stays', () => {
    const p = project({ gates: { quick: [GATE] } });
    addOk(p);
    fs.writeFileSync(
      path.join(p.folder, 'gate-evidence.json'),
      JSON.stringify({ version: 1, entries: [{ time: 't', by: 'gates.mjs', sha: p.tip(), kind: 'quick', ok: true, exit: 0, clean: true, gates: [GATE], failed: [] }] }),
    );
    p.report('A', REPORT);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).toContain('GATES (receive) for A');
    expect(r.out).toContain('Gates GREEN');
    // The legacy entry stays as history; the new one is the orchestrator's.
    const ev = p.evidence();
    expect(ev).toHaveLength(2);
    expect(ev[0]).not.toHaveProperty('writer');
    expect(ev[1]).toMatchObject({ writer: 'orchestrator', ok: true });
    // The task's gate record points to the evidence entry (the later attempt's `evidence: [id]`).
    expect(p.find().gate_check).toMatchObject({ ok: true, ran: true, evidence_id: ev[1].id });
    // A changed gate setup on the same tip runs again.
    setGates(p.folder, [GATE, 'node -e "process.exit(0)"']);
    const r2 = p.run('receive', 'A');
    expect(r2.code).toBe(0);
    expect(r2.out).toContain('GATES (receive) for A');
    const own = p.evidence().filter((x) => x.sha === p.tip() && x.ok === true && x.writer === 'orchestrator');
    expect(own).toHaveLength(2);
    expect(own[0].setup_hash).not.toBe(own[1].setup_hash);
    expect(p.evidence()).toHaveLength(3);
  });
});
