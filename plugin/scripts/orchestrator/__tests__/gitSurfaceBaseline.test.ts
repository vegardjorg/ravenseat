// =============================================================
// gitSurfaceBaseline.test.ts: the accepted baseline of what in git runs code (lib/gitSurfaceBaseline.js), against real
// git repos and real child processes (queue.mjs, gates.mjs, push-check.mjs).
//
// Locks: (1) a rerun on the same sha after a planted hook stays red, with no green entry; (2) a gate that plants a hook at
// receive is an owner stop, not a fix round: nothing in the queue changes, a rerun stops before running gates, and
// removing the hook or `ravenseat surface accept --by owner` lets it through; (3) a hook planted outside any gate run is seen at
// the next receive; (4) ravenseat merge refuses on drift and the planted post-merge hook does not fire; (5) push-check exits 2;
// (6) a gate that rewrites or removes the baseline file gets it back and is red; (7) accept is the owner's: refused
// from a track worktree, without --by owner, and denied to agents by the push guard; (8) config values are never stored
// or shown; (9) a worktree and the main checkout read the same surface, also with a relative core.hooksPath; (10) doctor
// warns and writes nothing; (11) a legitimate change (a hook manager, a global alias) gets the plain message, without
// the word TAMPERED or queue vocabulary, in lite mode too, and accept clears it in one command.
// The global and system git config are switched off (a temporary GIT_CONFIG_GLOBAL), never the developer's own.
//
// Split by theme (TEST-SPLIT-1): (1) to (5) here; known defaults, the baseline file (6, 8, 9) and the pure rules in
// gitSurfaceBaseline-defaults; ravenseat surface (7), the gitSurface setting and doctor (10) in -setting; (11) and the
// pre-push block in -legit. The project harness is helpers/gitSurfaceProject.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { GATES, ID, PLANT_GATE, expectFriendly, project, registerTempCleanup } from './helpers/gitSurfaceProject';

registerTempCleanup();

describe('the rerun is not green over a planted hook', () => {
  it('a rerun on the same sha stays red, and no green entry appears', () => {
    const p = project({ gates: { quick: ['node plant.cjs'] } }, { 'plant.cjs': PLANT_GATE });
    p.run(['surface', 'accept', '--by', 'owner']);
    const first = p.gates();
    expect(first.code).toBe(1);
    expect(first.out).toContain('hook added: post-merge');
    const second = p.gates();
    expect(second.code).toBe(1);
    expect(second.out).toContain('hook added: post-merge');
    expect(p.evidence().filter((e) => e.ok === true)).toEqual([]);
    expect(p.evidence().at(-1)).toMatchObject({ ok: false, tampered: true, exit: 0 });
  });

  it("a track's own run (no evidence) compares during the run only: an owner's new hook does not make it red", () => {
    const p = project();
    p.run(['surface', 'accept', '--by', 'owner']);
    p.plant();
    const r = spawnSync(process.execPath, [GATES, '--quick'], { cwd: p.worktree, encoding: 'utf8', env: p.env });
    expect(r.status).toBe(0);
    expect(p.evidence()).toEqual([]);
  });
});

describe('ravenseat receive: tampered is an owner stop, not a fix round', () => {
  const noFixRound = (p: ReturnType<typeof project>, all: string) => {
    expect(p.find().status).toBe('running');
    expect(JSON.stringify(p.find())).not.toContain('gate-red');
    expect(p.find()).not.toHaveProperty('gate_check');
    expect(p.find()).not.toHaveProperty('resumed');
    expect(all).not.toMatch(/fix round in the SAME turn/);
    expect(all).not.toContain('NOT DONE');
    expect(fs.existsSync(path.join(p.scratch, 'prompt-A-r1.md'))).toBe(false);
  };

  it('a gate plants a hook: stop, status unchanged; a harmless gate still stops first; removing the hook lets it through', () => {
    const p = project({ gates: { quick: ['node plant.cjs'] } }, { 'plant.cjs': PLANT_GATE });
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.all).toContain('hook added: post-merge');
    expect(r.all).toContain('TAMPERED');
    noFixRound(p, r.all);
    expect(p.evidence().at(-1)).toMatchObject({ ok: false, tampered: true });

    // Rerun with a harmless gate: stopped before any gate runs.
    const ran = path.join(p.folder, 'gate-ran.txt');
    const marker = `node -e "require('fs').writeFileSync(${JSON.stringify(ran).replace(/"/g, "'")},'x')"`;
    p.setConfig({ gates: { quick: [marker] } });
    const again = p.run(['receive', 'A']);
    expect(again.code).toBe(1);
    expectFriendly(again.err);
    expect(again.err).toContain('hook added: post-merge');
    expect(fs.existsSync(ran)).toBe(false);
    noFixRound(p, again.all);

    // The owner removes it: receive runs the gates again.
    fs.rmSync(path.join(p.hooksDir(), 'post-merge'));
    const ok = p.run(['receive', 'A']);
    expect(ok.code).toBe(0);
    expect(fs.existsSync(ran)).toBe(true);
    expect(p.find().status).toBe('review');
  });

  it('the same flow with ravenseat surface accept --by owner instead of removal', () => {
    const p = project({ gates: { quick: ['node plant.cjs'] } }, { 'plant.cjs': PLANT_GATE });
    expect(p.run(['receive', 'A']).code).toBe(1);
    expect(p.run(['receive', 'A']).code).toBe(1);
    const a = p.run(['surface', 'accept', '--by', 'owner']);
    expect(a.code).toBe(0);
    // The hook is now the accepted one; re-planting it changes nothing, so the gate is green.
    const ok = p.run(['receive', 'A']);
    expect(ok.code).toBe(0);
    expect(p.find().status).toBe('review');
    expect(JSON.parse(fs.readFileSync(p.baselineFile, 'utf8'))).toMatchObject({ v: 1, by: 'owner' });
  });

  it('a done command that changes the executing git config: the same owner stop', () => {
    const p = project({});
    const q = JSON.parse(fs.readFileSync(path.join(p.folder, 'queue.json'), 'utf8'));
    q.tasks[0].done_when = 'git config core.pager cat';
    fs.writeFileSync(path.join(p.folder, 'queue.json'), JSON.stringify(q));
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.all).toContain('TAMPERED: git hooks or config changed during the run (git config changed: core.pager)');
    noFixRound(p, r.all);
    expect(p.find()).not.toHaveProperty('done_check');
  });

  it('a store-only tamper is an owner stop too; the rerun simply runs again', () => {
    const p = project({});
    const store = path.join(p.folder, 'gate-evidence.json');
    const flag = path.join(p.folder, 'forged-once');
    fs.writeFileSync(
      path.join(p.worktree, 'forge.cjs'),
      [
        "const fs = require('fs');",
        `if (!fs.existsSync(${JSON.stringify(flag)})) {`,
        `  fs.writeFileSync(${JSON.stringify(flag)}, 'x');`,
        `  fs.writeFileSync(${JSON.stringify(store)}, '{"version":1,"entries":[]}');`,
        '}',
        '',
      ].join('\n'),
    );
    p.g(['add', '--', 'forge.cjs'], p.worktree);
    p.g(['commit', '-q', '-m', 'forge'], p.worktree);
    p.setConfig({ gates: { quick: ['node forge.cjs'] } });
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.all).toContain('the evidence store changed during the run');
    noFixRound(p, r.all);
    const again = p.run(['receive', 'A']);
    expect(again.code).toBe(0);
    expect(p.find().status).toBe('review');
  });

  it('a hook planted outside any gate run (an agent\'s Bash) is caught at the next receive', () => {
    const p = project();
    expect(p.run(['receive', 'A']).code).toBe(0);
    p.plant();
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('hook added: post-merge');
    expectFriendly(r.err);
  });

  it('start, fill and resume record the baseline silently, and only when it is missing', () => {
    const p = project();
    p.run(['surface']);
    expect(fs.existsSync(p.baselineFile)).toBe(false);
    p.run(['resume', 'A', '--reason', 'context', '--scratchpad', p.scratch]);
    expect(fs.existsSync(p.baselineFile)).toBe(true);
    const text = fs.readFileSync(p.baselineFile, 'utf8');
    p.plant();
    p.run(['resume', 'A', '--reason', 'context', '--scratchpad', p.scratch]);
    expect(fs.readFileSync(p.baselineFile, 'utf8')).toBe(text);
  });
});

describe('ravenseat merge and push-check on drift', () => {
  /** A real merge with plain git in the main checkout, for a task in review; the other steps as ravenseat merge would run them. */
  const runner = (p: ReturnType<typeof project>) => {
    const f = path.join(p.folder, 'runner.mjs');
    fs.writeFileSync(
      f,
      [
        "import { spawnSync } from 'node:child_process';",
        `const ID = ${JSON.stringify(ID)};`,
        'export default ({ step, cmd, args }) => {',
        '  const repo = process.env.QUEUE_GIT;',
        "  const r = step === 'merge'",
        "    ? spawnSync('git', ['-C', repo, ...ID, 'merge', '--no-ff', '--no-edit', args[1]], { encoding: 'utf8' })",
        "    : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });",
        "  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };",
        '};',
        '',
      ].join('\n'),
    );
    return { QUEUE_MERGE_RUNNING: f } as NodeJS.ProcessEnv;
  };

  it('ravenseat merge refuses, the planted post-merge did not fire and the branch is not merged', () => {
    const p = project();
    expect(p.run(['receive', 'A']).code).toBe(0);
    const { marker } = p.plant();
    const m = p.run(['merge', 'A', '--without-fill'], { extraEnv: runner(p) });
    expect(m.code).toBe(1);
    expect(m.err).toContain('hook added: post-merge');
    expectFriendly(m.err);
    expect(fs.existsSync(marker)).toBe(false);
    expect(spawnSync('git', ['-C', p.repo, 'merge-base', '--is-ancestor', 'queue/A', 'develop'], { env: p.env }).status).not.toBe(0);
    expect(p.find().status).toBe('review');
    expect(JSON.stringify(p.find())).not.toContain('gate-red');

    // Removed: the merge goes through.
    fs.rmSync(path.join(p.hooksDir(), 'post-merge'));
    expect(p.run(['merge', 'A', '--without-fill'], { extraEnv: runner(p) }).code).toBe(0);
    expect(p.find().status).toBe('done');
  });

  it('a merge cut off part-way still gets a clear message, and --resume stops the same way', () => {
    const p = project();
    expect(p.run(['receive', 'A']).code).toBe(0);
    // As a cut-off merge leaves it: merged, the state lists the merge step.
    p.g(['merge', '-q', '--no-ff', '--no-edit', 'queue/A']);
    fs.writeFileSync(
      path.join(p.folder, 'merge-state-A.json'),
      JSON.stringify({ task: 'A', branch: 'queue/A', base: 'develop', plan: ['merge', 'done'], steps_done: ['merge'], current: 'done' }),
    );
    p.plant();
    const m = p.run(['merge', 'A', '--resume', '--without-fill'], { extraEnv: runner(p) });
    expect(m.code).toBe(1);
    expect(m.err).toContain('hook added: post-merge');
    expect(m.err).toContain('merge A --resume');
    expect(p.find().status).toBe('review');
    fs.rmSync(path.join(p.hooksDir(), 'post-merge'));
    expect(p.run(['merge', 'A', '--resume', '--without-fill'], { extraEnv: runner(p) }).code).toBe(0);
    expect(p.find().status).toBe('done');
  });

  it('push-check exits 2 on drift, before its report; normal output has no word about it', () => {
    const p = project();
    const clean = p.pushCheck();
    p.run(['surface', 'accept', '--by', 'owner']);
    const same = p.pushCheck();
    expect(same.code).toBe(0);
    expect(same.out).toBe(clean.out);
    p.plant();
    const r = p.pushCheck();
    expect(r.code).toBe(2);
    expect(r.out).toContain('hook added: post-merge');
    expectFriendly(r.out);
    const json = p.pushCheck('--json');
    expect(json.code).toBe(2);
    expect(JSON.parse(json.out).surface_drift).toContain('hook added: post-merge');
  });
});
