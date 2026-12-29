// =============================================================
// gateEvidenceFlow.test.ts: owner decision B2 through the real CLI. receive and merge run the gates themselves and
// confirm the owner rows a task relies on against the owner log; gateEvidence.mode external and off change that.
//
// Locks: (1) own: merge does not believe a green gate_check written into queue.json; the trusted evidence on the tip
// decides, and a red one stops the merge before any step; (2) own: merge runs the quick gates itself when there is no
// evidence for the tip, and runs nothing when receive already did on the same tip and setup (no double run); (3) off:
// a track that says gates=OK is taken at its word at receive and merge; without that claim receive still runs them;
// (4) own: an owner row in queue.json that no ravenseat write recorded (a forged answer or edit) stops receive and merge,
// nothing changed; `ravenseat owner-log accept <id> --by owner` lets it go on; off does not check; the first use takes
// the rows there are as the baseline; (5) external: `gates.mjs --full` in the main checkout counts a green CI run of the
// listed checks on exactly the same commit as the full gate and runs nothing, runs locally otherwise, and says so when
// the list is empty; own never asks GitHub.
// Runs queue.mjs and gates.mjs against a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT), an injected merge runner
// (QUEUE_MERGE_RUNNING) and a fake gh (QUEUE_CI_GH). Never the main repo, the real queue or GitHub.
//
// Split by theme (TEST-SPLIT-1): (1) to (3) here; the done command at merge and (4) in gateEvidenceFlow-done; (5), the
// evidence lock and runNode in -lock. The project harness is helpers/gateEvidenceFlowProject.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { GATE, ORCH, RES, RES_NO_GATES, project, registerTempCleanup } from './helpers/gateEvidenceFlowProject';
import { cleanEnvNoGit, runNode } from './helpers/runNode';

registerTempCleanup();

/** Runs a script of the plugin on the project, with every git process it starts, by git's own trace (a git started by git is left out). */
function traced(p: ReturnType<typeof project>, script: string, args: string[], cwd = p.folder) {
  const trace = fs.mkdtempSync(path.join(p.folder, 'trace-'));
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: p.folder,
    QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'),
    QUEUE_ROOT: p.folder,
    QUEUE_GIT: p.repo,
    QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'),
    GIT_TRACE2_EVENT: trace,
  });
  const r = runNode(path.join(ORCH, script), args, { env, cwd });
  const calls = fs.readdirSync(trace).flatMap((f) => {
    const start = fs.readFileSync(path.join(trace, f), 'utf8').split('\n').find((l) => l.includes('"event":"start"'));
    const row = start ? (JSON.parse(start) as { sid: string; argv: string[] }) : null;
    return row && !row.sid.includes('/') ? [row.argv.slice(1).join(' ')] : [];
  });
  return { ...r, calls };
}
const lastGateRow = (p: ReturnType<typeof project>) =>
  fs.readFileSync(path.join(p.folder, 'times.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((r) => r.event === 'gate').at(-1);

/** A git identity merge-track's identity guard takes, in the temporary repo. */
function owner(p: ReturnType<typeof project>) {
  for (const [k, v] of [['user.name', 'Merge Track Owner'], ['user.email', 'owner@ravenseat.dev'], ['commit.gpgsign', 'false']]) p.g(['config', k, v]);
}

// MERGE-GATE-GIT-1: a fixed git fact is asked once per run; what a step can change is asked anew after it.
describe('the git calls of one run', () => {
  const quick = ['--quick', '--evidence', '--track', 'A'];

  it('gates.mjs asks each fixed fact once: at most 11 git calls (14 before), HEAD and the tracked changes before and after the commands', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    const r = traced(p, 'gates.mjs', [...quick, '--cwd', p.worktree]);
    expect(r.code, r.out).toBe(0);
    expect(r.calls.length, r.calls.join('\n')).toBeLessThanOrEqual(11);
    expect(r.calls.filter((c) => c.includes('status --porcelain --untracked-files=no')), 'the tree is checked before and after').toHaveLength(2);
    expect(r.calls.filter((c) => /rev-parse .*\bHEAD\b/.test(c)), r.calls.join('\n')).toHaveLength(2);
    expect(r.calls.filter((c) => c.includes('--git-path hooks')), 'the hooks path is checked before and after').toHaveLength(2);
    expect(lastGateRow(p)).toMatchObject({ sha: p.tip(), branch: 'queue/A', clean: true });
  });

  it('gates.mjs: a commit on a new branch made while the gate runs is seen, and no evidence stands for either commit', () => {
    const move = 'git switch -q -c moved && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m moved';
    const p = project({ gates: { quick: [move] } });
    const before = p.tip();
    const r = traced(p, 'gates.mjs', [...quick, '--cwd', p.worktree]);
    const after = p.g(['rev-parse', 'moved']);
    expect(after, r.out).not.toBe(before);
    expect(lastGateRow(p)).toMatchObject({ branch: 'moved' });
    expect(lastGateRow(p)?.sha ?? null).toBeNull();
    const file = path.join(p.folder, 'gate-evidence.json');
    const store = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''; // nothing recorded: no file
    expect(store).not.toContain(before);
    expect(store).not.toContain(after);
  });

  it('gates.mjs outside a git repo, and in one with no commit yet: the gates run, and the row names no commit', () => {
    const p = project({ gates: { quick: [`node -e "process.exit(0)"`] } });
    const plain = path.join(p.folder, 'plain');
    fs.mkdirSync(plain);
    p.g(['switch', '-q', '--orphan', 'empty'], p.worktree); // HEAD on a branch with no commit
    for (const [name, dir] of [['plain', plain], ['empty', p.worktree]]) {
      const r = traced(p, 'gates.mjs', ['--quick', '--track', 'A', '--cwd', dir]);
      expect(r.code, `${name}: ${r.out}`).toBe(0);
      const row = lastGateRow(p);
      expect(row, name).toMatchObject({ track: 'A', exit: 0 });
      expect(row?.sha ?? null, name).toBeNull();
      expect(row?.branch ?? null, name).toBeNull();
    }
  });

  it('merge-track.mjs merges a clean track with at most 14 git calls (30 before), and a branch that is gone stops as before', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.commitOk();
    owner(p);
    const gone = traced(p, 'merge-track.mjs', ['queue/B', '--keep-worktree'], p.repo);
    expect(gone.code, gone.out).toBe(2);
    expect(gone.stderr).toContain('Not merged: queue/B is not a branch or commit here.');
    const tip = p.tip();
    const r = traced(p, 'merge-track.mjs', ['queue/A', '--tip', tip, '--keep-worktree'], p.repo);
    expect(r.code, r.out).toBe(0);
    expect(p.g(['rev-parse', 'HEAD^2'])).toBe(tip);
    expect(r.stdout).toContain(`Merged and committed by git merge: ${p.g(['log', '--oneline', '-1'])}`);
    expect(r.calls.length, r.calls.join('\n')).toBeLessThanOrEqual(14);
  });

  it('merge-track.mjs: a before.merge hook that commits moves HEAD, and the user\'s work is checked against the files of the new HEAD', () => {
    const hook = path.join('.ravenseat', 'hooks', 'commit.mjs');
    const p = project({ gates: { quick: [GATE] }, hooks: { 'before.merge': [{ cmd: [process.execPath, hook], required: true }] } });
    owner(p);
    // The branch changes README.md and takes it back: HEAD...tip does not name it until the first of the two is in HEAD.
    const readme = path.join(p.worktree, 'README.md');
    fs.writeFileSync(readme, 'changed\n');
    p.g(['commit', '-q', '-am', 'change'], p.worktree);
    const first = p.tip();
    fs.writeFileSync(readme, 'start\n');
    p.g(['commit', '-q', '-am', 'back'], p.worktree);
    expect(p.g(['diff', '--name-only', 'develop...queue/A'])).toBe('lib/A.ts');
    // The hook puts that first commit into HEAD with a merge commit, and leaves the user's README.md alone.
    fs.mkdirSync(path.join(p.folder, '.ravenseat', 'hooks'), { recursive: true });
    fs.writeFileSync(
      path.join(p.folder, hook),
      [
        "import { execFileSync } from 'node:child_process';",
        `const g = (...a) => execFileSync('git', ['-C', ${JSON.stringify(p.repo)}, ...a], { encoding: 'utf8' }).trim();`,
        `const sha = g('commit-tree', '${first}^{tree}', '-p', 'HEAD', '-p', '${first}', '-m', 'from the hook');`,
        "g('reset', '-q', sha);",
        "g('checkout', '-q', '--', 'lib/A.ts');",
        "console.log('{}');",
        '',
      ].join('\n'),
    );
    const before = p.g(['rev-parse', 'HEAD']);
    const mine = path.join(p.repo, 'README.md');
    fs.writeFileSync(mine, 'my own work\n');
    const r = traced(p, 'merge-track.mjs', ['queue/A', '--tip', p.tip(), '--keep-worktree'], p.repo);
    expect(p.g(['rev-parse', 'HEAD^1']), r.out).toBe(before); // the hook's commit, and no merge on top of it
    expect(p.g(['log', '-1', '--format=%s'])).toBe('from the hook');
    expect(r.code, r.out).toBe(1);
    expect(r.stderr).toContain('Not merged: queue/A changes files that have uncommitted work in this checkout: README.md.');
    expect(r.calls.filter((c) => / merge(-tree)? /.test(c)), 'git merge never starts').toEqual([]);
    expect(fs.readFileSync(mine, 'utf8')).toBe('my own work\n');
  });

  it('merge-track.mjs: a file the branch renames counts by its new name only, spaces and all, in the check of the user\'s work', () => {
    const p = project({ gates: { quick: [GATE] } });
    owner(p);
    p.g(['mv', 'README.md', ' GUIDE.md'], p.worktree);
    p.g(['commit', '-q', '-m', 'rename'], p.worktree);
    const args = ['queue/A', '--tip', p.tip(), '--keep-worktree'];
    const mine = path.join(p.repo, ' GUIDE.md');
    fs.writeFileSync(mine, 'my own guide\n');
    const stopped = traced(p, 'merge-track.mjs', args, p.repo);
    expect(stopped.code, stopped.out).toBe(1);
    expect(stopped.stderr).toContain('uncommitted work in this checkout:  GUIDE.md (untracked).');
    expect(fs.readFileSync(mine, 'utf8')).toBe('my own guide\n');
    // The old file deleted on disk is in nobody's way: git merges, and so does this.
    fs.rmSync(mine);
    fs.rmSync(path.join(p.repo, 'README.md'));
    const merged = traced(p, 'merge-track.mjs', args, p.repo);
    expect(merged.code, merged.out).toBe(0);
    expect(p.g(['rev-parse', 'HEAD^2'])).toBe(p.tip());
    expect(fs.existsSync(mine)).toBe(true);
  });
});

describe('gateEvidence.mode own (the default)', () => {
  // TEST-TRIM-1: one red receive feeds three merges (was three projects). The green paths (merge runs the gates itself
  // with no evidence for the tip, and no double run) are in gateEvidenceFlow-done.test.ts "own: no double run".
  it('red at receive stops the merge; a green gate_check forged into queue.json is not believed; with no evidence merge runs the gates itself, red stops it before any step', () => {
    const p = project({ gates: { quick: [GATE] } });
    p.report('A', `${RES}\n\n# Report A\n`);
    expect(p.run('receive', 'A').code).toBe(1); // red: a fix round
    // Merge right after the red receive: stopped, with the override named.
    const plain = p.run('merge', 'A', '--without-fill');
    expect(plain.code).toBe(1);
    expect(plain.error).toContain('The quick gates were red on this exact commit');
    expect(plain.error).toContain('--force-red-gate');
    expect(p.stepsRun()).toEqual([]);
    // The forgery: the record receive wrote, turned green by hand, and the blocker closed.
    const q = p.queue();
    q.tasks[0].gate_check = { ok: true, kind: 'quick', tip: p.tip(), at: new Date().toISOString(), ran: true };
    q.tasks[0].blocks = [];
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(1);
    expect(r.error).toContain('The quick gates were red on this exact commit');
    expect(p.stepsRun()).toEqual([]);
    // No evidence and no record: merge runs the quick gates itself, and red stops it with the record in the queue.
    fs.rmSync(path.join(p.folder, 'gate-evidence.json'));
    const q2 = p.queue();
    delete q2.tasks[0].gate_check;
    q2.tasks[0].blocks = [];
    p.setQueue(q2);
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.out).toContain('GATES (merge) for A');
    expect(m.code).toBe(1);
    expect(m.error).toContain('STOP: A is not merged');
    expect(p.stepsRun()).toEqual([]);
    expect(p.find().gate_check).toMatchObject({ ok: false, tip: p.tip() });
  });
});

describe('gateEvidence.mode own and the base gate', () => {
  it('a red base stops the merge first (exit 9); the track\'s own gate run waits until the base is settled', () => {
    // GATE is red on the base branch (no lib/OK.ts there), so the base gate's check before the merge is red.
    const p = project({ gates: { quick: [GATE] }, baseGate: { enabled: true } });
    p.commitOk();
    const q = p.queue();
    q.tasks[0].status = 'review';
    p.setQueue(q);
    const r = p.run('merge', 'A', '--without-fill');
    expect(r.code).toBe(9);
    expect(r.out).toContain('BASE RED');
    expect(r.out).not.toContain('GATES (merge)');
    expect(p.stepsRun()).toEqual([]);
  });
});

describe('gateEvidence.mode off', () => {
  it('the track\'s gates=OK is taken at its word at receive and merge; without the claim receive runs them', () => {
    const p = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    p.report('A', `${RES}\n\n# Report A\n`);
    const r = p.run('receive', 'A');
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('GATES (receive)');
    expect(r.out).toContain('gateEvidence.mode off');
    expect(p.find()).toMatchObject({ status: 'review', gate_check: { ok: true, ran: false, source: 'track', tip: p.tip() } });
    const m = p.run('merge', 'A', '--without-fill');
    expect(m.code).toBe(0);
    expect(m.out).not.toContain('GATES (');
    expect(p.stepsRun()).toContain('merge');

    const p2 = project({ gates: { quick: [GATE] }, gateEvidence: { mode: 'off' } });
    p2.report('A', `${RES_NO_GATES}\n\n# Report A\n`);
    const r2 = p2.run('receive', 'A');
    expect(r2.out).toContain('GATES (receive) for A');
    expect(r2.code).toBe(1);
  });
});
