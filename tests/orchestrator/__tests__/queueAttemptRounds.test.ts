// =============================================================
// queueAttemptRounds.test.ts: test round 3 (edit, PARTIAL, detached worktrees, answers), split from queueAttempt.test.ts
// (TSP-5). The rest of round 3 is in queueAttemptRounds-round3, round 4 in -round4, IN-16 and RES-CAUSE-1 in -in16
// (TEST-SPLIT-1).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  RESULT,
  SCRIPTS,
  project,
  registerTempCleanup,
  task,
} from './helpers/queueAttemptProject';

registerTempCleanup();

describe('ravenseat edit --files (test round 3: N11, N14)', () => {
  it('sets the files, takes backslashes, and an empty list empties it', () => {
    const p = project([task('A')]);
    expect(p.run(['edit', 'A', '--files', 'a.js, b\\c.js']).code).toBe(0);
    expect(p.find('A').owned_files).toEqual(['a.js', 'b/c.js']);
    expect(p.run(['edit', 'A', '--files', '']).code).toBe(0);
    expect(p.find('A').owned_files).toEqual([]);
  });
  it('an edit with nothing to write is an error, not "changed:"', () => {
    const p = project([task('A')]);
    const r = p.run(['edit', 'A', '--filez', 'a.js']);
    expect(r.code).not.toBe(0);
    expect(r.error).toContain('Nothing changed');
  });
  it('after the start the error says how the owner does it, and --by owner does', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    const r = p.run(['edit', 'A', '--files', 'a.js']);
    expect(r.code).not.toBe(0);
    expect(r.error).toContain('--by owner');
    expect(p.run(['edit', 'A', '--files', 'a.js', '--by', 'owner']).code).toBe(0);
    expect(p.find('A').owned_files).toEqual(['a.js']);
  });
  it('the card for a track question gives the command that works', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=1 edge=-\n\nOwner questions:\n1. May I change a file?');
    p.run(['receive', 'A']);
    expect(p.run(['decide']).out).toContain('--add-files <files> --by owner');
  });
});

describe('a PARTIAL delivery is not merged by mistake (test round 3: N17)', () => {
  // merge.autoAgreed false: the stop as before AUTO-MERGE-1 (on, the default, merges agreed work as partial-auto).
  const delivered = () => {
    const p = project([task('A')], { gates: { quick: ['node -e "process.exit(0)"'] }, merge: { autoAgreed: false } });
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A', 'PARTIAL'));
    return { p, received: p.run(['receive', 'A']) };
  };
  it('receive no longer shows the way to merge, and merge stops', () => {
    const { p, received } = delivered();
    expect(received.out).toContain('Do not merge it');
    expect(received.out).not.toContain('Merge (after');
    expect(received.out).not.toContain('receive checks the tip itself');
    const r = p.run(['merge', 'A']);
    expect(r.code).not.toBe(0);
    expect(r.error).toContain('PARTIAL');
    expect(r.error).toContain('--allow-partial');
    expect(p.find('A').status).toBe('review');
  });
  it('the next round delivering DONE clears the stop', () => {
    const { p } = delivered();
    p.report('A', RESULT('A'));
    const again = p.run(['receive', 'A']);
    expect(again.out).toContain('Merge (after');
    expect(p.find('A').delivered_partial).toBeUndefined();
  });
});

describe('a worktree the agent detached when it delivered (test round 3: N18, N2, N4)', () => {
  const started = (id: string, extra = {}) => task(id, { status: 'running', branch: `queue/${id}`, started: new Date().toISOString(), ...extra });
  const detached = (p: ReturnType<typeof project>, name: string, at: string) => {
    const wt = path.join(p.repo, '.claude', 'worktrees', name);
    p.g(['worktree', 'add', '-q', '--detach', wt, at]);
    return wt;
  };
  const cleanup = (p: ReturnType<typeof project>, ...args: string[]) =>
    spawnSync(process.execPath, [path.join(SCRIPTS, 'cleanup-worktree.mjs'), ...args, '--against', 'main'], {
      encoding: 'utf8',
      env: p.env,
      cwd: p.repo,
    });

  it('cancelling names it, and --abandon finds and removes it without calling it merged', () => {
    const p = project([started('A')]);
    p.branch('A');
    const wt = detached(p, 'agent-a', 'queue/A');
    const cancelled = p.run(['set', 'A', 'cancelled']);
    expect(cancelled.out).toContain('agent-a');
    expect(cancelled.out).toContain('--abandon --execute');
    const dry = cleanup(p, 'queue/A', '--abandon');
    expect(dry.stdout).toContain('would remove');
    expect(dry.stdout).not.toContain('merged, clean');
    cleanup(p, 'queue/A', '--abandon', '--execute');
    expect(fs.existsSync(wt)).toBe(false);
    expect(p.g(['branch', '--list', 'queue/A'])).toContain('queue/A');
  });
  it('a detached worktree on a commit the base has is not the branch\'s', () => {
    const p = project([started('A')]);
    p.branch('A');
    const wt = detached(p, 'agent-b', 'main');
    const dry = cleanup(p, 'queue/A', '--abandon');
    expect(dry.stdout).toContain('no worktree for queue/A');
    expect(dry.stdout).toContain('kept: 1 × no worktree for queue/A');
    expect(fs.existsSync(wt)).toBe(true);
  });
  it('merge --resume removes the merged worktrees of the task and leaves the others', () => {
    const p = project([task('A', { status: 'done', branch: 'queue/A' })]);
    const start = p.g(['rev-parse', 'HEAD']);
    p.patch('A', (o) => { (o as Record<string, unknown>).head_start = start; });
    p.branch('A');
    const own = detached(p, 'agent-c', 'queue/A');
    const other = detached(p, 'agent-d', start);
    p.g(['merge', '-q', '--no-ff', '-m', 'merge A', 'queue/A']);
    const r = p.run(['merge', 'A', '--resume']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('Worktree: removed');
    expect(fs.existsSync(own)).toBe(false);
    expect(fs.existsSync(other)).toBe(true);
  });
  it('doctor names both kinds, and leaves a task still in work alone', () => {
    const p = project([task('A', { status: 'cancelled', branch: 'queue/A' }), started('B')]);
    p.branch('A');
    p.branch('B');
    detached(p, 'agent-e', 'queue/A');
    detached(p, 'agent-f', 'queue/B');
    detached(p, 'agent-g', 'main');
    const out = p.run(['doctor']).out;
    expect(out).toMatch(/1 detached worktree\(s\) hold nothing the base lacks: agent-g/);
    expect(out).toMatch(/still hold the work of finished or cancelled: queue\/A/);
    expect(out).not.toContain('agent-f');
  });
});

describe('a long failure class (test round 3: N9)', () => {
  const long = `a failure class ${'that goes on '.repeat(20)}and ends here`;
  it('ravenseat gate cuts the title and keeps the whole class in the mission', () => {
    const p = project([]);
    p.run(['gate', long]);
    const o = p.queue().tasks[0];
    expect(o.title.length).toBeLessThan(110);
    expect(o.mission).toContain('and ends here');
  });
  it('a GATE line keeps its whole class too', () => {
    const KB = require('../../../plugin/scripts/orchestrator/lib/knownBugGate.js');
    expect(KB.parseGate(`GATE ${long} @ src/a.js:1`)).toEqual({ title: long.trim(), where: 'src/a.js:1' });
  });
});

describe('answering what a track asked (test round 3: N12, N22)', () => {
  const asked = () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=1 edge=-\n\nOwner questions:\n1. Which name?');
    p.run(['receive', 'A']);
    return p;
  };
  it('the card offers answering under its own heading, and says the free-text question has no recommendation (OQ-2)', () => {
    const p = asked();
    const item = JSON.parse(p.run(['decide', '--json']).out).items.find((x: { id: string }) => x.id === 'A');
    expect(item.options[0].label).toMatch(/answer/i);
    expect(item.options[0].recommended).toBe(false);
    expect(item.options[0].cli).toContain('--answer');
    expect(item.options[1].recommended).toBe(false);
    // IN-17 #3b: the default brief format numbers each card with its id; a question the track did not register has no
    // recommendation (the reason is on the card, item.noRecommendation; the brief stop line says none).
    expect(item.noRecommendation).toBe('the track did not register this question');
    const out = p.run(['decide']).out;
    expect(out).toMatch(/^\d+\. \[A\] /m);
    expect(out).toContain('the track did not register this question'); // oq2 + the decide.mjs WIRE: the reason, not "none"
  });
  it('resume --answer puts it first in the brief, keeps it for later rounds and closes the card', () => {
    const p = asked();
    const r = p.run(['resume', 'A', '--reason', 'context', '--answer', 'Call it halv2']);
    expect(r.code, r.error).toBe(0);
    const brief = fs.readFileSync(path.join(p.scratch, 'prompt-A-r1.md'), 'utf8');
    expect(brief).toContain("The owner answers the track's question:** Call it halv2");
    expect(JSON.stringify(p.find('A').bonus)).toContain('Call it halv2');
    expect(JSON.parse(p.run(['decide', '--json']).out).items.find((x: { id: string }) => x.id === 'A')).toBeUndefined();
  });
  it('the same round written again keeps the answer first, once (test round 4: P6)', () => {
    const p = asked();
    expect(p.run(['resume', 'A', '--reason', 'context', '--answer', 'Call it halv2']).code).toBe(0);
    const again = p.run(['resume', 'A', '--reason', 'context']);
    expect(again.code, again.error).toBe(0);
    expect(again.out).toContain('this is the same round');
    const brief = () => fs.readFileSync(path.join(p.scratch, 'prompt-A-r1.md'), 'utf8');
    expect(brief()).toContain("The owner answers the track's question:** Call it halv2");
    expect(p.find('A').resumed).toHaveLength(1);
    expect(JSON.stringify(p.find('A').bonus).split('Call it halv2')).toHaveLength(2);
    // A new answer replaces it.
    expect(p.run(['resume', 'A', '--reason', 'context', '--answer', 'Call it halv3']).code).toBe(0);
    expect(brief()).toContain("The owner answers the track's question:** Call it halv3");
    expect(brief()).not.toContain("question:** Call it halv2");
    expect(p.run(['resume', 'A', '--reason', 'context']).code).toBe(0);
    expect(brief()).toContain("The owner answers the track's question:** Call it halv3");
  });
  it('an open question makes the next step carry --answer (test round 4: P7)', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=1 edge=-\n\nOwner questions:\n1. Which name?');
    expect(p.run(['receive', 'A']).out).toContain('resume A --reason context --answer "<text>".');
    const stop = p.run(['merge', 'A']);
    expect(stop.code).not.toBe(0);
    expect(stop.out + stop.error).toContain('resume A --reason context --answer "<text>", then');
  });
  it('without commits, the question still makes the next step carry --answer (test round 4: P7)', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.g(['branch', 'queue/A']);
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=0 migr=- gates=- probe=- ownerQuestions=1 edge=-\n\nOwner questions:\n1. Which name?');
    const r = p.run(['receive', 'A']);
    expect(r.code).toBe(1);
    expect(r.out + r.error).toContain('resume A --reason context --answer "<text>" for a new round');
  });
  it('a PARTIAL with no question has no answer to carry', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=0 edge=-');
    const r = p.run(['receive', 'A']);
    expect(r.out).toContain('resume A --reason context.');
    expect(r.out).not.toContain('--answer');
  });
  it('an empty answer stops before any round is made', () => {
    const p = asked();
    expect(p.run(['resume', 'A', '--reason', 'context', '--answer', '']).code).not.toBe(0);
    expect(p.find('A').resumed).toBeUndefined();
  });
  it('another stop still says Seen', () => {
    const p = project([task('A', { status: 'review', branch: 'queue/A', started: new Date().toISOString() })]);
    p.g(['branch', 'queue/A']);
    p.patch('A', (o) => { (o as Record<string, unknown>).blocks = [{ code: 'merge-guard', from: new Date().toISOString() }]; });
    const item = JSON.parse(p.run(['decide', '--json']).out).items.find((x: { id: string }) => x.id === 'A');
    expect(item.options[0].label).toBe('Seen');
  });
});
