// =============================================================
// queueAttemptReceive.test.ts: test round 2 end-to-end checks (M2-M22, L1, L3), split from queueAttempt.test.ts (TSP-5).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepo } from './fixtures/gitTemplate';
import { cleanEnv } from './helpers/runNode';
import {
  RESULT,
  SCRIPTS,
  project,
  registerTempCleanup,
  task,
  trackTemp,
} from './helpers/queueAttemptProject';

registerTempCleanup();

describe('what the track says reaches the owner (test round 2: M20, M21)', () => {
  const asks = (id: string, commits = 0, status = 'PARTIAL') =>
    [
      `RESULT status=${status} branch=queue/${id} commits=${commits} migr=- gates=- probe=- ownerQuestions=1 edge=-`,
      '',
      '## Owner questions',
      '',
      '- The mission needs .claude/settings.json, which the task does not own. Add it to the task? Recommended: yes.',
      '',
      '## Assumptions',
      '',
      '- none',
    ].join('\n');

  it('no commits: the status and the question are printed, and the question opens a card in ravenseat decide', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
    p.report('A', asks('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.error).toContain('Nothing to receive');
    expect(r.out).toContain('status=PARTIAL');
    expect(r.out).toContain('Add it to the task?');
    expect(r.out).not.toContain('## Assumptions');
    expect(p.find('A').status).toBe('running');
    const decide = JSON.parse(p.run(['decide', '--json']).out);
    const card = decide.items.find((x: { id: string }) => x.id === 'A');
    expect(card.kind).toBe('stopped');
    expect(card.context.join(' ')).toContain('Add it to the task?');
    expect(card.context.join(' ')).toContain('track-result.md');
    expect(card.context.join(' ')).toContain('resume A --reason context');
  });
  it('the card goes when the task is resumed, and an old report does not bring it back', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
    p.report('A', asks('A'));
    p.run(['receive', 'A']);
    expect(p.run(['resume', 'A', '--reason', 'context']).code).toBe(0);
    const open = () => JSON.parse(p.run(['decide', '--json']).out).items.filter((x: { kind: string }) => x.kind === 'stopped');
    expect(open()).toEqual([]);
    p.run(['receive', 'A']);
    expect(open()).toEqual([]);
  });
  it('no commits and no question: the same refusal as before, and no card', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    if (!p.g(['branch', '--list', 'queue/A'])) p.g(['branch', 'queue/A']);
    p.report('A', RESULT('A', 'PARTIAL').replace('commits=1', 'commits=0'));
    expect(p.run(['receive', 'A']).error).toContain('Nothing to receive');
    expect(JSON.parse(p.run(['decide', '--json']).out).items.filter((x: { kind: string }) => x.kind === 'stopped')).toEqual([]);
  });
  it('a PARTIAL delivery with commits: says it is unfinished and that nothing ran, shows the question, and the wrong commit count', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.report('A', asks('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/PARTIAL: unfinished/);
    expect(r.out).toContain('resume A --reason context');
    expect(r.out).toContain('Add it to the task?');
    expect(r.out).toMatch(/commits=0.*branch has/);
    expect(p.find('A').status).toBe('review');
    expect(JSON.parse(p.run(['decide', '--json']).out).items.find((x: { id: string }) => x.id === 'A').kind).toBe('stopped');
    // The count matches the one item: no note (PS-4, lib/startChecks.js).
    expect(r.out).not.toContain('NOTE: the RESULT line says ownerQuestions');
  });
  it('PS-4: a count that does not match the owner question section is a NOTE, with or without commits', () => {
    const two = asks('A').replace('Recommended: yes.', 'Recommended: yes.\n- And may the name change? Recommended: no.');
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.report('A', two);
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain("NOTE: the RESULT line says ownerQuestions=1, but the report's owner question section has 2 item(s).");
    const q = project([task('B')]);
    q.run(['start', 'B']);
    if (!q.g(['branch', '--list', 'queue/B'])) q.g(['branch', 'queue/B']);
    q.report('B', asks('B').replace('ownerQuestions=1', 'ownerQuestions=0'));
    expect(q.run(['receive', 'B']).out).toContain('NOTE: the RESULT line says ownerQuestions=0');
  });
  it('a DONE delivery without questions gets none of these lines', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/PARTIAL: unfinished|Owner question/);
    expect(r.out).not.toMatch(/branch has/);
  });
  it('no report file and a mission template older than the plugin: the warning points at ravenseat doctor', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    // The harness's project root is the folder (QUEUE_ROOT), not the repo.
    fs.mkdirSync(path.join(p.folder, 'docs', 'queue'), { recursive: true });
    fs.writeFileSync(path.join(p.folder, 'docs', 'queue', 'mission-template.md'), 'old\n');
    const r = p.run(['receive', 'A']);
    expect(r.out).toContain('has no track-result.md');
    expect(r.out).toMatch(/mission-template\.md differs.*ravenseat doctor/);
  });
});

describe('ravenseat add warns about a protected path in the mission (test round 2: M22)', () => {
  it('names it, and points at --files', () => {
    const p = project([], { mode: 'lite' });
    const r = p.run(['add', 'Change the settings', '--mission', 'Set autoCompactWindow in .claude/settings.json']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/names the protected path \.claude\/ without owning it/);
    expect(r.out).toContain('--files');
    const owned = p.run(['add', 'Change them again', '--mission', 'Set a key in .claude/settings.json', '--files', '.claude/settings.json']);
    expect(owned.out).not.toMatch(/names the protected path/);
    expect(owned.out).toMatch(/owns the protected path/);
  });
});

describe('long lines outside a terminal (test round 2: L1)', () => {
  it('ravenseat decide keeps the whole title and command when the output is piped', () => {
    const title = `Long title ${'x'.repeat(200)} the end`;
    const p = project([task('A', { status: 'proposed', title, added_by: 'agent' })]);
    const r = p.run(['decide']);
    expect(r.out).toContain(`${title}`);
    expect(r.out).not.toContain('…');
  });
});

describe('the first run (test round 2: M5, M6, M7)', () => {
  it('takeover without a queue says what to do, with no stack trace', () => {
    const empty = trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-empty-')));
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue-takeover.mjs')], {
      encoding: 'utf8',
      env: cleanEnv({ QUEUE_FOLDER: empty, QUEUE_ROOT: empty, QUEUE_GIT: empty, QUEUE_WAIT: 'off' }),
      cwd: empty,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/The queue does not exist\. Run: .* init/);
    expect(r.stderr).not.toContain('    at ');
  });
  it('a task that owns an uncommitted file: fill, show and decide say so', () => {
    const p = project([task('A', { owned_files: ['README.md'] })]);
    fs.writeFileSync(path.join(p.repo, 'README.md'), 'changed\n');
    const fill = p.run(['fill']);
    expect(fill.out).toContain('Held back 1');
    expect(fill.out).toContain('A  file README.md');
    const show = p.run(['show']);
    expect(show.out).not.toContain('OUT OF WORK');
    expect(show.out).toContain('NOTHING CAN START');
    const decide = p.run(['decide']);
    expect(decide.out).toContain('Held back 1');
    expect(decide.out).toContain('Nothing waiting on you.');
  });
  it('an empty queue is still out of work', () => {
    expect(project([]).run(['show']).out).toContain('OUT OF WORK');
  });
  it('setup says what is uncommitted and that the queue comes next', () => {
    const folder = trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-setup-')));
    copyRepo(folder, { branch: 'main', files: {}, message: 'start' });
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'setup.mjs'), '--target', folder], {
      encoding: 'utf8',
      env: cleanEnv({ QUEUE_WAIT: 'off' }),
      cwd: folder,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/path\(s\) are uncommitted here/);
    expect(r.stdout).toContain('Next: ravenseat init');
  });
});

describe('the fix round after a red gate (test round 2: M11, M12)', () => {
  const red = { gates: { quick: ['node -e "console.log(\'the gate says no\');process.exit(3)"'] } };
  it('resume after receive is the same round, counts once, and the brief names the gate', () => {
    const p = project([task('A')], red);
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    const received = p.run(['receive', 'A']);
    expect(received.out).toContain('RESUME A-r1');
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('RESUME A-r1');
    expect(r.out).toContain('never started');
    expect(p.find('A').resumed.length).toBe(1);
    const brief = fs.readFileSync(path.join(p.scratch, 'prompt-A-r1.md'), 'utf8');
    expect(brief).toContain('quick gates are RED');
    expect(brief).toContain('the gate says no');
    expect(brief).not.toContain('Fix the review findings');
  });
  it('a resume with reviewers behind it still says to fix their findings', () => {
    const p = project([task('A', { status: 'review', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    expect(p.run(['resume', 'A', '--reason', 'fix']).code).toBe(0);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-A-r1.md'), 'utf8')).toContain('Fix the review findings');
  });
  // CI-d9312cb fix round 1 (M2): a findings file is machine output only when every cause of the round is done_when
  // (cli/run.mjs findingsFromMachine, .every): a mixed cause keeps the review-findings text, and so does a findings
  // file with no --from (FR-134). Each case is a first round on a task whose quick gates were red at receive.
  const redGateBrief = (from: string | null) => {
    const p = project([
      task('A', { status: 'review', branch: 'queue/A', started: new Date().toISOString(), gate_check: { ok: false, exit: 3, file: path.join(os.tmpdir(), 'fake-gone-gate.md') } }),
    ]);
    p.branch('A');
    const findings = path.join(p.scratch, 'gate-tail.md');
    fs.mkdirSync(p.scratch, { recursive: true });
    fs.writeFileSync(findings, 'the gate says no\n');
    const r = p.run(['resume', 'A', '--reason', 'fix', '--findings-file', findings, ...(from ? ['--from', from] : [])]);
    expect(r.code, r.error).toBe(0);
    return fs.readFileSync(path.join(p.scratch, 'prompt-A-r1.md'), 'utf8');
  };
  it('M2: --from done_when alone: the red gate is the work, no review findings', () => {
    const brief = redGateBrief('done_when');
    expect(brief).toContain('quick gates are RED');
    expect(brief).not.toContain('Fix the review findings');
    expect(brief).toContain('There are no review findings for this round');
  });
  it('M2: --from done_when plus a reviewer keeps "Fix the review findings" (fails if the rule were .some)', () => {
    expect(redGateBrief('done_when,reviewer-security')).toContain('Fix the review findings');
  });
  it('M2: --findings-file without --from keeps the review-findings text (FR-134)', () => {
    expect(redGateBrief(null)).toContain('Fix the review findings');
  });
  it('resume warns about a merge left open in the main tree (M13)', () => {
    const p = project([task('A', { status: 'review', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    fs.writeFileSync(path.join(p.repo, '.git', 'MERGE_HEAD'), `${p.g(['rev-parse', 'HEAD'])}\n`);
    expect(p.run(['resume', 'A', '--reason', 'fix']).out).toMatch(/unfinished merge.*git merge --abort/);
  });
});

describe('ravenseat decide gives the advice that fits (test round 2: M16, M17)', () => {
  const items = (p: ReturnType<typeof project>) => JSON.parse(p.run(['decide', '--json']).out).items;
  it('a task started without an agent is put back in the queue, not flagged', () => {
    const started = new Date(Date.now() - 3_600_000).toISOString();
    const p = project([task('A', { status: 'running', branch: 'queue/A', started })]);
    const item = items(p).find((x: { id: string }) => x.id === 'A');
    expect(item.kind).toBe('stuck-no-agent');
    // U2 (P0-5.1): the advice guards the status it saw, so a task that changed meanwhile is not moved back.
    expect(item.options[0].cli).toMatch(/set A waiting --expect-status running$/);
  });
  it('a gate task with no file and line recommends declining; one with a place recommends approving', () => {
    const gate = (id: string, seen: string) =>
      task(id, { status: 'proposed', labels: ['gate'], added_by: 'gate agent', mission: `Stop it.\nSeen in: ${seen}.` });
    const list = items(project([gate('G1', 'task T-1'), gate('G2', 'task T-1: src/api.js:42')]));
    const of = (id: string) => list.find((x: { id: string }) => x.id === id);
    expect(of('G1').options[0].label).toBe('Decline');
    expect(of('G1').options[0].recommended).toBe(true);
    expect(of('G1').context.join(' ')).toContain('No file and line');
    expect(of('G2').options[0].label).toBe('Approve');
    expect(of('G2').options[0].recommended).toBe(true);
  });
  it('a GATE line can carry its place, and the class stays the class', () => {
    const KB = require('../../../plugin/scripts/orchestrator/lib/knownBugGate.js');
    expect(KB.parseGate('GATE a fetch result unchecked @ src/api.js:42')).toEqual({ title: 'a fetch result unchecked', where: 'src/api.js:42' });
    expect(KB.parseGate('GATE a fetch result unchecked')).toEqual({ title: 'a fetch result unchecked', where: null });
    expect(KB.parseGateLine('GATE a fetch result unchecked @ src/api.js:42')).toBe('a fetch result unchecked');
    expect(KB.parseGate('GATE none')).toBeNull();
  });
});

// MACH-MERGE-1: receive asks the owner about work from another machine, and every merge command stops until the yes. The
// rules are in lib/__tests__/machineHold.test.ts.
describe('a task built on another machine, with tracks.autoMerge on', () => {
  const QID = 'A.machine-merge';
  const launched = (machine?: string) => ({
    status: 'running',
    attempts: [{ id: 'a1', state: 'running', round: 0, launched: { at: '2026-12-27T12:00:00.000Z', mode: 'local', ...(machine ? { machine } : {}) } }],
  });

  it('is asked about once, stops on no answer and on Do not merge, and merges on the owner\'s yes; one built here just merges', () => {
    const p = project([task('A', launched('mac-mini')), task('B', launched())], { tracks: { autoMerge: true } });
    p.g(['config', 'user.name', 'Queue Owner']); // a batch takes no task under a test identity
    p.g(['config', 'user.email', 'owner@company.no']);
    for (const id of ['A', 'B']) {
      p.branch(id);
      p.worktree(id);
      p.report(id, RESULT(id));
    }
    const merge = (id: string, ...more: string[]) => {
      const r = p.run(['merge', id, '--without-fill', ...more]);
      return { code: r.code, all: `${r.out}\n${r.error}` };
    };
    const inMain = (id: string) => p.g(['ls-tree', '--name-only', 'main']).split('\n').includes(`${id}.txt`);
    const question = () => (p.queue() as unknown as { question?: Record<string, unknown> }).question ?? {};

    const b = p.run(['receive', 'B']);
    expect(b.code, b.error).toBe(0);
    expect(b.out).not.toContain('another machine');
    expect(question()).toEqual({});
    const a = p.run(['receive', 'A']);
    expect(a.code, a.error).toBe(0);
    expect(a.out).toMatch(/^MERGE WAITS: A was built on another machine \(mac-mini\) and waits for the owner's answer to A\.machine-merge\./m);
    expect(Object.keys(question())).toEqual([QID]);
    expect(p.find('A').merge_waiting_on).toEqual([QID]);

    expect(merge('A')).toMatchObject({ code: 1, all: expect.stringMatching(/STOP: A was built on another machine \(mac-mini\) and waits/) });
    expect(merge('A', '--dry').all).toMatch(/A was built on another machine \(mac-mini\) and waits/);

    expect(p.run(['resolve', QID, '--choice', '2', '--by', 'owner']).code).toBe(0);
    expect(merge('A')).toMatchObject({ code: 1, all: expect.stringMatching(/STOP: A was built .* is "Do not merge"/) });
    expect(p.run(['merge', '--batch', '--plan', 'A', 'B']).out).toMatch(/^SOLO A: A was built .* is "Do not merge"/m);
    expect(p.run(['receive', 'A']).out).toMatch(/^MERGE WAITS: .* is "Do not merge"/m); // the answer stays
    // The step underneath, run by hand as receive's last line names it.
    const direct = spawnSync(process.execPath, [path.join(SCRIPTS, 'merge-track.mjs'), 'queue/A'], { encoding: 'utf8', env: p.env, cwd: p.repo });
    expect(`${direct.status} ${direct.stderr}`).toMatch(/^2 STOP: A was built .* is "Do not merge"/);
    expect(inMain('A')).toBe(false);

    expect(p.run(['resolve', QID, '--choice', '1', '--by', 'owner']).code).toBe(0);
    const yes = merge('A');
    expect(yes.code, yes.all).toBe(0);
    const local = merge('B');
    expect(local.code, local.all).toBe(0);
    expect([inMain('A'), inMain('B')]).toEqual([true, true]);
  }, 120_000);

  // reviewer-security#1:M1: the hold follows the commits, not the name the merge was given.
  it('is not merged under another name, or inside another task\'s branch, before the yes', () => {
    const p = project([task('A', launched('mac-mini')), task('B', launched())], { tracks: { autoMerge: true } });
    p.g(['config', 'user.name', 'Queue Owner']);
    p.g(['config', 'user.email', 'owner@company.no']);
    const tipA = p.branch('A');
    p.branch('B');
    p.g(['checkout', '-q', 'queue/B']);
    p.g(['merge', '-q', '--no-edit', 'queue/A']);
    p.g(['checkout', '-q', 'main']);
    for (const id of ['A', 'B']) {
      p.worktree(id);
      p.report(id, RESULT(id));
      const r = p.run(['receive', id]);
      expect(r.code, r.error).toBe(0);
    }
    const head = p.g(['rev-parse', 'main']);
    const STOP = /STOP: (the commits to merge hold the work of A\. )?A was built on another machine \(mac-mini\) and waits/;
    const direct = (ref: string) => spawnSync(process.execPath, [path.join(SCRIPTS, 'merge-track.mjs'), ref, '--keep-worktree'], { encoding: 'utf8', env: p.env, cwd: p.repo });
    const seen = [tipA, 'queue/A^0', 'refs/heads/queue/A', 'queue/B'].map((ref) => {
      const r = direct(ref);
      return `${r.status} ${STOP.test(r.stderr)}`;
    });
    expect(seen).toEqual(['2 true', '2 true', '2 true', '2 true']);
    const merge = () => {
      const r = p.run(['merge', 'B', '--without-fill']);
      return { code: r.code, all: `${r.out}\n${r.error}` };
    };
    expect(merge()).toMatchObject({ code: 1, all: expect.stringMatching(STOP) });
    expect(p.run(['merge', '--batch', '--plan', 'A', 'B']).out).toMatch(/^SOLO B: the commits to merge hold the work of A\./m);
    expect(p.g(['rev-parse', 'main'])).toBe(head);

    expect(p.run(['resolve', QID, '--choice', '1', '--by', 'owner']).code).toBe(0);
    const yes = merge();
    expect(yes.code, yes.all).toBe(0);
    expect(p.g(['merge-base', '--is-ancestor', tipA, 'main'])).toBe('');
  }, 120_000);
});

describe('what is left behind (test round 2: M2, M4, M8, L3)', () => {
  it('merge --resume on a done task removes the merged branches an earlier cleanup left', () => {
    const p = project([task('A', { status: 'done', branch: 'queue/A' })]);
    p.g(['branch', 'queue/A']);
    p.g(['branch', 'worktree-agent-x']);
    const r = p.run(['merge', 'A', '--resume']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('nothing to resume');
    expect(r.out).toContain('Branch: queue/A deleted');
    expect(r.out).toContain('Agent branches: 1 merged');
    expect(p.g(['branch', '--list', 'worktree-agent-x'])).toBe('');
  });
  it('an agent branch with its own work stays', () => {
    const p = project([task('A', { status: 'done', branch: 'queue/A' })]);
    p.g(['branch', 'queue/A']);
    p.g(['switch', '-q', '-c', 'worktree-agent-y']);
    p.g(['commit', '-q', '--allow-empty', '-m', 'work']);
    p.g(['switch', '-q', 'main']);
    p.run(['merge', 'A', '--resume']);
    expect(p.g(['branch', '--list', 'worktree-agent-y'])).toContain('worktree-agent-y');
  });
  it('cancelling says what stays and how to drop it, and deletes nothing', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    const r = p.run(['set', 'A', 'cancelled']);
    expect(r.out).toMatch(/Left behind: branch queue\/A with 1 commit/);
    expect(r.out).toContain('git branch -D queue/A');
    expect(p.g(['branch', '--list', 'queue/A'])).toContain('queue/A');
  });
  it('cancelling a task with no branch says nothing about it', () => {
    const p = project([task('A')]);
    expect(p.run(['set', 'A', 'cancelled']).out).not.toContain('Left behind');
  });
  it('cleanup-worktree --abandon removes the worktree of unmerged work and keeps the branch', () => {
    const p = project([task('A')]);
    p.branch('A');
    const wt = path.join(p.repo, '.claude', 'worktrees', 'agent-a');
    p.g(['worktree', 'add', '-q', wt, 'queue/A']);
    const cleanup = (...args: string[]) =>
      spawnSync(process.execPath, [path.join(SCRIPTS, 'cleanup-worktree.mjs'), 'queue/A', '--execute', '--against', 'main', ...args], {
        encoding: 'utf8',
        env: p.env,
        cwd: p.repo,
      });
    expect(cleanup().stdout).toContain('not merged');
    expect(fs.existsSync(wt)).toBe(true);
    cleanup('--abandon');
    expect(fs.existsSync(wt)).toBe(false);
    expect(p.g(['branch', '--list', 'queue/A'])).toContain('queue/A');
  });
  it('doctor names every branch in its advice, and treats one with a worktree differently', () => {
    const ids = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const p = project(ids.map((id) => task(id, { status: 'done', branch: `queue/${id}` })));
    for (const id of ids) p.g(['branch', `queue/${id}`]);
    const wt = path.join(p.repo, '.claude', 'worktrees', 'agent-a');
    p.g(['worktree', 'add', '-q', wt, 'queue/A']);
    const out = p.run(['doctor']).out;
    expect(out).toMatch(/1 branch\(es\) of done or cancelled tasks still have a worktree: queue\/A/);
    expect(out).toContain('ravenseat cleanup-worktree --all --execute');
    expect(out).toContain('git branch -d queue/B queue/C queue/D queue/E queue/F queue/G');
  });
});
