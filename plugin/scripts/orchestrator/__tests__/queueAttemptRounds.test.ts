// =============================================================
// queueAttemptRounds.test.ts: test rounds 3 & 4 and IN-16 end-to-end checks, split from queueAttempt.test.ts (TSP-5).
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boardOpen, keyFileArgs } from '../lib/__tests__/boardKey';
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

// The board never prints its key (0l bolk 5): it writes the link to this file.
const KF = keyFileArgs();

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
    const KB = require('../lib/knownBugGate.js');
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
    expect(item.options[0].label).toContain('Answer');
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

describe('when nothing can start (test round 3: N6, N7, N23)', () => {
  const dirty = () => {
    const p = project([task('A', { owned_files: ['new/deep.txt'] })]);
    fs.mkdirSync(path.join(p.repo, 'new'));
    fs.writeFileSync(path.join(p.repo, 'new', 'deep.txt'), 'x\n');
    return p;
  };
  it('names the file the task owns, not the folder git shows', () => {
    const r = dirty().run(['fill']);
    expect(r.out).toContain('A  file new/deep.txt');
  });
  it('a full machine does not hide what is held back', () => {
    const p = dirty();
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'fill', '--scratchpad', p.scratch], { encoding: 'utf8', env: { ...p.env, QUEUE_LOAD: 'free=1' }, cwd: p.folder });
    expect(r.status).toBe(7);
    expect(r.stdout).toContain('Held back 1');
    expect(r.stderr).toContain('THE MACHINE IS FULL');
  });
  // JAM-3: a task in review holds no run slot, so with one slot B starts and review is not named as a holder.
  it('with few slots a task in review holds none, so the ready task starts', () => {
    const p = project([task('A', { status: 'review', branch: 'queue/A', started: new Date().toISOString() }), task('B')]);
    p.g(['branch', 'queue/A']);
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'fill', '--scratchpad', p.scratch], { encoding: 'utf8', env: { ...p.env, QUEUE_LOAD: 'free=11' }, cwd: p.folder });
    expect(r.stdout).toContain('FILLED 1 track(s)');
    expect(r.stdout).not.toContain('The slots are held by: A (review)');
  });
});

describe('rounds and briefs (test round 3: N15, N20)', () => {
  it('a continuation made twice with no agent between is one round', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    expect(p.run(['resume', 'A', '--reason', 'context']).out).toContain('RESUME A-r1');
    const again = p.run(['resume', 'A', '--reason', 'context']);
    expect(again.out).toContain('RESUME A-r1');
    expect(again.out).toContain('never started');
    expect(p.find('A').resumed).toHaveLength(1);
  });
  it('after a red gate at receive the brief points at no package', () => {
    const p = project([task('A')], { gates: { quick: ['node -e "process.exit(3)"'] } });
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    p.run(['receive', 'A']);
    p.run(['resume', 'A', '--reason', 'fix']);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-A-r1.md'), 'utf8')).not.toContain('00-package.md first');
  });
});

describe('false signals (test round 3: N1, N31, N32)', () => {
  it('setup --settings leaves settings.json as it was when nothing in it changes', () => {
    const folder = trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-setup-')));
    copyRepo(folder, { branch: 'main', files: {}, message: 'start' });
    const setup = () =>
      spawnSync(process.execPath, [path.join(SCRIPTS, 'setup.mjs'), '--target', folder, '--settings'], {
        encoding: 'utf8',
        env: cleanEnv({ QUEUE_WAIT: 'off' }),
        cwd: folder,
      });
    expect(setup().status).toBe(0);
    const file = path.join(folder, '.claude', 'settings.json');
    const crlf = fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n');
    fs.writeFileSync(file, crlf);
    setup();
    expect(fs.readFileSync(file, 'utf8')).toBe(crlf);
  });
  it('setup names what is uncommitted', () => {
    const folder = trackTemp(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-setup-')));
    copyRepo(folder, { branch: 'main', files: {}, message: 'start' });
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'setup.mjs'), '--target', folder], {
      encoding: 'utf8',
      env: cleanEnv({ QUEUE_WAIT: 'off' }),
      cwd: folder,
    });
    expect(r.stdout).toMatch(/uncommitted here \(.*queue\.config\.json/);
  });
  it('a block left open on a cancelled task is not open and does not grow', () => {
    const L = require('../lib/queueLogic.js');
    const from = new Date(Date.now() - 3_600_000).toISOString();
    const [row] = L.blockerSummary({ tasks: [{ id: 'A', status: 'cancelled', blocks: [{ code: 'gate-red', from }] }] });
    expect(row).toMatchObject({ code: 'gate-red', count: 1, open: 0, ms: 0 });
  });
  it('ravenseat <command> --help is the help, and runs nothing', () => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'ravenseat.mjs'), 'decide', '--help'], {
      encoding: 'utf8',
      env: cleanEnv({ QUEUE_WAIT: 'off' }),
      cwd: os.tmpdir(),
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('ravenseat decide');
    expect(r.stdout).not.toContain('Waiting on you');
    expect(r.stdout).not.toContain('Nothing waiting');
  });
});

describe('the board answers a track through the same command (test round 3: N12)', () => {
  it('POST /api/action { type: track-answer } starts the new round; an empty answer gives 400', async () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=1 edge=-\n\nOwner questions:\n1. Which name?');
    p.run(['receive', 'A']);
    const net = require('node:net');
    const port = await new Promise<number>((done) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const free = s.address().port;
        s.close(() => done(free));
      });
    });
    const board = spawn(process.execPath, [path.join(SCRIPTS, 'queue-board.mjs'), '--port', String(port), ...KF.args], { cwd: p.folder, env: p.env });
    let said = '';
    board.stderr.on('data', (d: Buffer) => (said += String(d)));
    try {
      const open = await new Promise<RegExpExecArray>((done, fail) => {
        let out = '';
        const timer = setTimeout(() => fail(new Error(`no start line: ${out} ${said}`)), 60_000);
        board.stdout.on('data', (d: Buffer) => {
          out += String(d);
          const m = boardOpen(out, KF.file);
          if (m) { clearTimeout(timer); done(m); }
        });
      });
      const post = (text: string) =>
        fetch(`${open[1]}/api/action`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: open[1], 'x-queue-key': open[2] },
          body: JSON.stringify({ type: 'track-answer', id: 'A', text }),
        });
      const empty = await post('  ');
      expect(empty.status).toBe(400);
      expect(p.find('A').resumed).toBeUndefined();
      const ok = await post('Call it halv2');
      expect(ok.status, await ok.clone().text()).toBe(200);
      expect(JSON.stringify(p.find('A').bonus)).toContain('Call it halv2');
      expect(p.find('A').resumed).toHaveLength(1);
      // Marked as the owner's, which is what wakes ravenseat wait.
      expect(p.find('A').resumed[0]).toMatchObject({ by: 'owner', answer: 'Call it halv2' });
    } finally {
      const gone = new Promise((done) => board.once('exit', done));
      board.kill();
      await gone;
    }
  }, 120_000);
});

describe('test round 3, P2', () => {
  it('M3: ravenseat show <id> shows that task, and an unknown id says so', () => {
    const p = project([task('A', { title: 'the first one' }), task('B', { title: 'the other one' })]);
    const r = p.run(['show', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('the first one');
    expect(r.out).not.toContain('the other one');
    expect(p.run(['show', 'NOPE']).code).not.toBe(0);
    expect(p.run(['show', '--all']).code).toBe(0);
  });
  it('M9: the board text says BLOCKED and why, as push-check does', () => {
    const PB = require('../lib/pushBatch.js');
    const batch = { taskCount: 3, firstParent: 3, tip: 'abcdef0', oldestAt: new Date().toISOString() };
    const setup = { mode: 'owner', minTasks: 10, warnTasks: 0, maxAgeHours: null };
    expect(PB.boardBatch({ batch, setup }).text).toBe('3 of 10 tasks, NOT YET');
    const blocked = PB.blockedTexts({ external: 1 });
    const board = PB.boardBatch({ batch, setup, blocked });
    expect(board.verdict).toBe(PB.batchVerdict({ batch, setup, blocked }).verdict);
    expect(board.text).toBe('3 of 10 tasks, BLOCKED (1 external commit(s): ask the owner first)');
    expect(PB.boardBatch({ batch, setup, fullGate: 'missing' }).verdict).toBe('BLOCKED');
  });
  it('M10: ravenseat set does not revive an orchestrator whose time ran out, and keeps a live one fresh', () => {
    const file = (p: ReturnType<typeof project>) => path.join(p.folder, 'orchestrator.json');
    const old = new Date(Date.now() - 5 * 3_600_000).toISOString();
    const stale = project([task('A')]);
    fs.writeFileSync(file(stale), JSON.stringify({ session: 'gone', updated: old, event: 'pulse' }));
    expect(stale.run(['set', 'A', 'cancelled']).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(file(stale), 'utf8')).updated).toBe(old);
    const live = project([task('A')]);
    const recent = new Date(Date.now() - 60_000).toISOString();
    fs.writeFileSync(file(live), JSON.stringify({ session: 'here', updated: recent, event: 'pulse' }));
    expect(live.run(['set', 'A', 'cancelled']).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(file(live), 'utf8')).event).toBe('set A cancelled');
  });
  describe('L8: text in a heredoc', () => {
    const SC = require('../lib/shellCommands.js');
    const PG = require('../lib/pushGuard.js');
    const denied = (command: string) => PG.assess(command, { branch: 'main', baseBranch: 'main', environment: null })?.decision === 'deny';
    const FORCE = ['git', 'push', '--force', 'origin', 'main'].join(' ');
    it('written to a file or a commit message, it is not a command', () => {
      expect(denied(`cat >> report.md <<'EOF'\n${FORCE}\nEOF`)).toBe(false);
      expect(denied(`cd docs && cat > report.md <<'EOF'\n${FORCE}\nEOF`)).toBe(false);
      expect(denied(`git commit -F - <<'EOF'\n${FORCE}\nEOF`)).toBe(false);
      expect(denied(`cat <<-'EOF' > a.md\n	${FORCE}\n	EOF`)).toBe(false);
    });
    it('anything that could run it still stops', () => {
      expect(denied(FORCE)).toBe(true);
      expect(denied(`cat > a.md <<'EOF'\ntext\nEOF\n${FORCE}`)).toBe(true);
      expect(denied(`${FORCE} && cat > a.md <<'EOF'\ntext\nEOF`)).toBe(true);
      // Unquoted delimiter (substitutions run), a pipe, no redirect, no end: the text stays visible to the guard.
      expect(denied(`cat > a.md <<EOF\n${FORCE}\nEOF`)).toBe(true);
      expect(denied(`cat <<'EOF' | bash\n${FORCE}\nEOF`)).toBe(true);
      expect(denied(`cat <<'EOF'\n${FORCE}\nEOF`)).toBe(true);
      expect(denied(`bash <<'EOF'\n${FORCE}\nEOF`)).toBe(true);
      expect(denied(`cat > a.md <<'EOF'\n${FORCE}`)).toBe(true);
    });
    it('reading the list still works', () => {
      // pcv item 3: the raw and the heredoc-stripped reading both see cat at the same place, so it is listed once; the
      // body never.
      const words = SC.commandList(`cat > a.md <<'EOF'\nrm -rf x\nEOF`).commands.map((c: { word: string }) => c.word);
      expect(words).toEqual(['cat']);
    });
  });
});

describe('test round 4, P1', () => {
  const ASKS = 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=1 edge=-\n\nOwner questions:\n1. Which name?';
  const inWorktree = () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    return { p, wt: p.worktree('A') };
  };
  const onBranch = (p: ReturnType<typeof project>, wt: string) => p.g(['branch', '--show-current'], wt);

  it('resume frees the branch when the old agent reported and its worktree is clean', () => {
    const { p, wt } = inWorktree();
    const tip = p.g(['rev-parse', 'queue/A']);
    p.report('A', ASKS);
    p.run(['receive', 'A']);
    const r = p.run(['resume', 'A', '--reason', 'context', '--answer', 'Call it halv2']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('freed for the new agent');
    expect(r.out).not.toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, wt)).toBe('');
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
  });
  it('resume leaves a worktree with uncommitted work alone', () => {
    const { p, wt } = inWorktree();
    p.report('A', ASKS);
    p.run(['receive', 'A']);
    fs.writeFileSync(path.join(wt, 'half.txt'), 'half\n');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.out).toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, wt)).toBe('queue/A');
    expect(fs.existsSync(path.join(wt, 'half.txt'))).toBe(true);
  });
  it('resume leaves the branch where it is when no report says the old agent is done', () => {
    const { p, wt } = inWorktree();
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.out).toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, wt)).toBe('queue/A');
  });
  // WT-FREE-B (S10): a fix round with a new agent was refused at prepare-track --continue, because the finished agent's
  // worktree still held the branch. The "fixed right there" case is the continue mode now, which never gets here.
  it("a new-agent fix round frees the branch when receive read the old agent's report and its worktree is clean", () => {
    const { p, wt } = inWorktree();
    const tip = p.g(['rev-parse', 'queue/A']);
    p.report('A', RESULT('A'));
    p.run(['receive', 'A']);
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('freed for the new agent');
    expect(r.out).toContain('receive read its DONE report');
    expect(r.out).not.toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, wt)).toBe('');
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
  });
  it('a new-agent fix round leaves a worktree with an untracked file alone', () => {
    const { p, wt } = inWorktree();
    p.report('A', RESULT('A'));
    p.run(['receive', 'A']);
    fs.writeFileSync(path.join(wt, 'stray.txt'), 'stray\n');
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, wt)).toBe('queue/A');
    expect(fs.existsSync(path.join(wt, 'stray.txt'))).toBe(true);
  });
  it('a new-agent fix round never frees the branch while a continued agent has not delivered again', () => {
    const { p, wt } = inWorktree();
    p.report('A', RESULT('A'));
    p.run(['receive', 'A']);
    p.patch('A', (o) => {
      const later = new Date(Number(o.report_received ?? Date.now()) + 60_000).toISOString();
      o.resumed = [{ round: 1, reason: 'fix', mode: 'continue', time: later }];
    });
    const r = p.run(['resume', 'A', '--reason', 'fix', '--new-agent']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, wt)).toBe('queue/A');
  });
  it('a fix round with no received report leaves the worktree on the branch', () => {
    const { p, wt } = inWorktree();
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.out).toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, wt)).toBe('queue/A');
  });
  it('resume never detaches the main checkout', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', ASKS);
    p.run(['receive', 'A']);
    p.g(['checkout', '-q', 'queue/A']);
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.out).toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, p.repo)).toBe('queue/A');
  });
  it('a new-agent fix round never detaches the main checkout', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', RESULT('A'));
    p.run(['receive', 'A']);
    p.g(['checkout', '-q', 'queue/A']);
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.out).toContain('NOTE: queue/A is checked out');
    expect(onBranch(p, p.repo)).toBe('queue/A');
  });
  it('the takeover warning says what it saw (F9), and the expiry is in English (F3)', () => {
    const p = project([task('A')]);
    expect(p.run(['start', 'A']).code).toBe(0);
    const text = () => spawnSync(process.execPath, [path.join(SCRIPTS, 'queue-takeover.mjs')], { encoding: 'utf8', env: p.env, cwd: p.folder }).stdout;
    expect(text()).toContain('another orchestrator may be alive (seen: start A, session "orchestrator"; if that was you, carry on)');
    p.patch('A', (o) => { (o as Record<string, unknown>).status = 'running'; });
    fs.writeFileSync(path.join(p.folder, 'orchestrator.json'), JSON.stringify({ session: 'gone', updated: new Date(Date.now() - 5 * 3_600_000).toISOString(), event: 'pulse' }));
    expect(text()).toContain('(seen: running: A; if that was you, carry on)');
    expect(text()).toContain('expired (over 2 h)');
  });
  it('an answer to a track counts as decided today (F11)', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', ASKS);
    p.run(['receive', 'A']);
    expect(p.run(['decide', '--today']).out).not.toContain('Call it halv2');
    expect(p.run(['resume', 'A', '--reason', 'context', '--answer', 'Call it halv2']).code).toBe(0);
    expect(p.run(['decide', '--today']).out).toContain('Call it halv2');
  });
  it('a continuation without a handover does not point at one (F12)', () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    p.report('A', ASKS);
    p.run(['receive', 'A']);
    expect(p.run(['resume', 'A', '--reason', 'context', '--answer', 'Call it halv2']).code).toBe(0);
    const brief = fs.readFileSync(path.join(p.scratch, 'prompt-A-r1.md'), 'utf8');
    expect(brief).toContain('its report and commits show what is left');
    expect(brief).not.toContain('from the handover, with');
  });
  it('the merge line mentions a review only when one starts (F14)', () => {
    const receive = (helperOff: boolean) => {
      const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
      p.branch('A');
      p.report('A', RESULT('A'));
      if (helperOff) expect(p.run(['helpers', 'off', 'reviewer-light']).code).toBe(0);
      return p.run(['receive', 'A']).out;
    };
    const none = receive(true);
    expect(none).toContain('no review');
    expect(none).toContain('Merge (from Bash): ');
    expect(none).not.toContain('after an approved review');
    expect(receive(false)).toContain('Merge (after an approved review, from Bash): ');
  });
  it('ravenseat add names a field the queue does not read (F4)', () => {
    const p = project([task('A')]);
    const wrong = p.run(['add', '--json', JSON.stringify(task('B', { minutes: 10 }))]);
    expect(wrong.code, wrong.error).toBe(0);
    expect(wrong.out).toContain('WARNING: B: the queue does not read "minutes"; the field is content_min.');
    expect(p.run(['add', '--json', JSON.stringify(task('C', { content_min: 40 }))]).out).not.toContain('does not read');
  });
  it('ravenseat edit names the flag it did not understand (F5)', () => {
    const p = project([task('A')]);
    const r = p.run(['edit', 'A', '--filez', 'x']);
    expect(r.code).toBe(1);
    expect(r.out + r.error).toContain('Nothing changed: edit does not know --filez. edit A needs');
    expect(p.run(['edit', 'A']).error + p.run(['edit', 'A']).out).toContain('Nothing changed: edit A needs');
  });
});

describe('the agent died with the app (IN-16)', () => {
  const OLD = Date.now() - 3 * 3_600_000;
  const OLD_ISO = new Date(OLD).toISOString();
  /** A running attempt whose agent wrote its last row and transcript line three hours ago, in a worktree of its own. */
  function died(p: ReturnType<typeof project>, sign: 'end' | 'cursor' | 'none') {
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.patch('A', (o) => {
      o.attempts![0].reserved = new Date(OLD - 60_000).toISOString();
      o.started = new Date(OLD - 60_000).toISOString();
    });
    const t = p.transcript('agent1', 'A');
    fs.utimesSync(t, OLD / 1000, OLD / 1000);
    const rows = [{ time: OLD_ISO, wave: 'queue', track: 'A', event: 'start', agent_id: 'agent1', agent_type: 'track' }];
    if (sign === 'end') rows.push({ time: new Date(OLD + 60_000).toISOString(), event: 'session', session_id: 'session', trigger: 'end' } as never);
    fs.appendFileSync(p.timeLog, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    if (sign === 'cursor')
      fs.writeFileSync(
        path.join(p.folder, 'orchestrator.json'),
        JSON.stringify({ session: 'new', updated: new Date().toISOString(), event: 'pulse', session_id: 'other', session_id_time: Date.now() - 60_000 }),
      );
    return wt;
  }
  const takeover = (p: ReturnType<typeof project>) =>
    spawnSync(process.execPath, [path.join(SCRIPTS, 'queue-takeover.mjs')], { encoding: 'utf8', env: p.env, cwd: p.folder }).stdout;

  it('pulse-check and takeover say GONE, one line with the command, when its session ended', () => {
    const p = project([task('A')]);
    died(p, 'end');
    const r = p.run(['pulse-check']);
    expect(r.out).toMatch(/^GONE A: attempt a1's agent agent1 has written nothing for .+ and its session ended/m);
    expect(r.out).toContain('Next: ravenseat resume A --reason context');
    // GONE replaces the task's SILENT line.
    expect(r.out).not.toMatch(/^SILENT A:/m);
    expect(takeover(p)).toMatch(/GONE A: .*its session ended.*resume A --reason context/);
    // Read only: the attempt is still running.
    expect(p.find('A').attempts![0].state).not.toBe('ended');
  });

  it('and when a new session took over the queue after the agent went quiet', () => {
    const p = project([task('A')]);
    died(p, 'cursor');
    expect(p.run(['pulse-check']).out).toMatch(/^GONE A: .*a new session took over the queue/m);
  });

  it('still working (a fresh transcript write) or no sign the session is over: no GONE line', () => {
    const p = project([task('A')]);
    died(p, 'end');
    const t = path.join(p.folder, 'transcripts', 'session', 'subagents', 'agent-agent1.jsonl');
    fs.utimesSync(t, new Date(), new Date());
    expect(p.run(['pulse-check']).out).not.toMatch(/GONE/);
    const q = project([task('A')]);
    died(q, 'none');
    expect(q.run(['pulse-check']).out).not.toMatch(/GONE/);
    expect(takeover(q)).not.toMatch(/GONE/);
  });

  /** The identity the WIP commit is made with (the test machine may have none). */
  const identity = (p: ReturnType<typeof project>) =>
    Object.assign(p.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });

  it('resume of a dead attempt with uncommitted work: ends it and saves the work as one WIP commit (pathspec, no ignored file)', () => {
    const p = project([task('A')]);
    identity(p);
    const wt = died(p, 'end');
    const tip = p.g(['rev-parse', 'queue/A']);
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    fs.mkdirSync(path.join(wt, 'src'));
    fs.writeFileSync(path.join(wt, 'src', 'new file.ts'), 'export {};\n');
    fs.appendFileSync(path.join(p.repo, '.git', 'info', 'exclude'), 'ignored.log\n');
    fs.writeFileSync(path.join(wt, 'ignored.log'), 'noise\n');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/A: attempt a1's agent is gone \(its session ended\): ended it/);
    expect(r.out).toMatch(/Saved 2 uncommitted file\(s\) in .+ as one WIP commit on queue\/A/);
    expect(p.g(['rev-parse', 'queue/A~1'])).toBe(tip);
    expect(p.g(['log', '-1', '--format=%s', 'queue/A'])).toMatch(/^wip: A/);
    expect(p.g(['show', '--name-only', '--format=', 'queue/A']).split('\n').sort()).toEqual(['A.txt', 'src/new file.ts']);
    expect(fs.existsSync(path.join(wt, 'ignored.log'))).toBe(true);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.outcome ?? null])).toEqual([
      ['a1', 'ended', 'interrupted'],
      ['a2', 'reserved', null],
    ]);
  });

  it('resume of a dead attempt with nothing uncommitted: ends it, no commit', () => {
    const p = project([task('A')]);
    identity(p);
    died(p, 'cursor');
    const tip = p.g(['rev-parse', 'queue/A']);
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/ended it/);
    expect(r.out).not.toMatch(/Saved \d+ uncommitted/);
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
    expect(p.find('A').attempts![0]).toMatchObject({ state: 'ended', outcome: 'interrupted' });
  });

  it('resume.saveUncommitted false: the dead attempt is ended, the work stays in the worktree with the warning', () => {
    const p = project([task('A')], { resume: { saveUncommitted: false } });
    identity(p);
    const wt = died(p, 'end');
    const tip = p.g(['rev-parse', 'queue/A']);
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
    expect(r.out).toMatch(/uncommitted change\(s\) the old agent left/);
  });

  it('resume of a live attempt is still refused, and nothing is committed', () => {
    const p = project([task('A')]);
    identity(p);
    const wt = died(p, 'end');
    fs.utimesSync(path.join(p.folder, 'transcripts', 'session', 'subagents', 'agent-agent1.jsonl'), new Date(), new Date());
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    const tip = p.g(['rev-parse', 'queue/A']);
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/a1 is running/);
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
  });

  it('no transcript known: says nothing', () => {
    const p = project([task('A')]);
    died(p, 'end');
    fs.rmSync(path.join(p.folder, 'transcripts'), { recursive: true, force: true });
    // The attempt was synced to running already when the row was read with the transcript: keep it running in the file.
    p.patch('A', (o) => {
      Object.assign(o.attempts![0], { state: 'running', session_id: 'agent1', started: OLD_ISO });
    });
    expect(p.run(['pulse-check']).out).not.toMatch(/GONE/);
  });
  it('receive: commits without track-result.md is a missing report, not an unfinished track, and names uncommitted files', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    fs.writeFileSync(path.join(wt, 'left behind.ts'), 'x\n');
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/^REPORT MISSING: A has 1 commit\(s\) on queue\/A; only track-result\.md is missing/m);
    expect(r.out).toMatch(/ask the agent for its report, or write it from the commits \(git log main\.\.queue\/A\)/);
    expect(r.out).toMatch(/not ravenseat resume A --reason context/);
    expect(r.out).toMatch(/^UNCOMMITTED in .*wt-A: left behind\.ts/m);
  });

  it('receive: a PARTIAL report is unfinished (no REPORT MISSING line) and still names uncommitted files', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.report('A', RESULT('A', 'PARTIAL'));
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/REPORT MISSING/);
    expect(r.out).toMatch(/delivered PARTIAL/);
    expect(r.out).toMatch(/next: ravenseat resume A --reason context/);
    expect(r.out).toMatch(/^UNCOMMITTED in .*wt-A: A\.txt/m);
  });

  // FL-9 #4 (IN-16 leftover): PARTIAL given without track-result.md on a branch with commits (the app closed, the
  // orchestrator passed the status) may only lack the report: the advice matches REPORT MISSING, not resume.
  it('receive: PARTIAL without track-result.md on a branch with commits says to get the report, not resume', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const r = p.run(['receive', 'A', '--result', RESULT('A', 'PARTIAL')]);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/delivered PARTIAL/);
    expect(r.out).toMatch(/ask the agent for its report, or write it from the commits \(git log main\.\.queue\/A\)/);
    expect(r.out).not.toMatch(/next: ravenseat resume A --reason context/);
    expect(r.out).toMatch(/ravenseat resume A --reason context only when work is left/);
  });
});

describe('receive: a worktree detached at the branch tip (IN-16)', () => {
  const GREEN = { gates: { quick: ['node -e "process.exit(0)"'] } };

  it('no worktree has the branch, one is detached at exactly its tip: receive uses it and says so in one line', () => {
    const p = project([task('A')], GREEN);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.g(['checkout', '-q', '--detach'], wt);
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    const told = r.out.split(/\r?\n/).filter((l) => /whose HEAD is detached at its tip/.test(l));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^No worktree has queue\/A checked out; using .*wt-A/);
    expect(p.find('A').gate_check).toMatchObject({ ok: true });
  });

  it('detached at another commit: that worktree is not used; receive adds one for the branch (FR-29)', () => {
    const p = project([task('A')], GREEN);
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.g(['checkout', '-q', '--detach', 'main'], wt);
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error + r.out).toBe(0);
    expect(r.out).toMatch(/No worktree held queue\/A/);
    expect(r.out).not.toMatch(/whose HEAD is detached/);
  });
});

// RES-CAUSE-1: every extra round records its cause, the findings' severity counts, and the round before it gets its
// agent and cost (lib/roundCause.js). reason=context alone said nothing: 14 of 15 such rounds were ownership stops.
describe('RES-CAUSE-1: the cause of every extra round', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const RC = require('../lib/roundCause.js') as {
    CAUSES: string[];
    severityCounts: (t: string | null) => { H: number; M: number; L: number } | null;
    inferCause: (x: Record<string, unknown>) => { cause: string; why: string };
    roundCost: (x: Record<string, unknown>) => { agent: string; usd: number } | null;
    causeSummary: (tasks: object[]) => { cause: string; rounds: number; tasks: number; usd: number; unpriced: number; H: number; M: number; L: number }[];
    causeLines: (s: object[]) => string[];
  };
  const running = () => {
    const p = project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);
    p.branch('A');
    return p;
  };

  it('counts the severities of a findings file in its usual forms', () => {
    const text = ['# Findings', 'H1 a.js:1: bad', '- M1 b.js:2: x', '**M2** c.js:3', '[L] d', 'HIGH: e', 'Merge notes are not findings', 'Mostly fine'].join('\n');
    expect(RC.severityCounts(text)).toEqual({ H: 2, M: 2, L: 1 });
    expect(RC.severityCounts('')).toBeNull();
  });

  it('a fix round: HIGH before MEDIUM before a red check; a time-out is gate-infra', () => {
    expect(RC.inferCause({ reason: 'fix', severity: { H: 1, M: 3, L: 0 } }).cause).toBe('review-H');
    expect(RC.inferCause({ reason: 'fix', severity: { H: 0, M: 1, L: 2 } }).cause).toBe('review-M');
    expect(RC.inferCause({ reason: 'fix', doneCheck: { exit: 1, tail: ['expected 2 got 3'] } }).cause).toBe('gate-red');
    expect(RC.inferCause({ reason: 'fix', doneCheck: { exit: null, timedOut: true, tail: [] } }).cause).toBe('gate-infra');
    expect(RC.inferCause({ reason: 'fix', gateCheck: { exit: 1, tail: ['Error: spawn npx ENOENT'] } }).cause).toBe('gate-infra');
    expect(RC.inferCause({ reason: 'fix' }).cause).toBe('unclear');
  });

  it('a continuation is context only when a compaction or a turn limit ended the track', () => {
    expect(RC.inferCause({ reason: 'context', handoverText: 'Context cap reached at about 300k; remaining: tests' }).cause).toBe('context');
    expect(RC.inferCause({ reason: 'context', reportText: 'PARTIAL: needs lib/x.js, not owned; please --add-files it' }).cause).toBe('ownership');
    expect(RC.inferCause({ reason: 'context', reportText: 'RESULT status=PARTIAL', answer: 'Call it halv2' }).cause).toBe('unclear');
    expect(RC.inferCause({ reason: 'context', reportText: 'RESULT status=PARTIAL' }).cause).toBe('unclear');
  });

  it('the cost of a continued round is its agent since the round began; a new-agent round is the round agents in full', () => {
    const cost: Record<string, [string, number][]> = {
      ag1: [['2026-12-10T10:00:00Z', 2], ['2026-12-10T12:00:00Z', 5]],
      ag2: [['2026-12-10T12:00:00Z', 1.5]],
      ag3: [['2026-12-10T12:00:00Z', 0.25]],
    };
    const costBefore = (_rows: object[], agent: string, time: string) => {
      const seen = (cost[agent] ?? []).filter(([t]) => Date.parse(t) <= Date.parse(time));
      return seen.length ? seen[seen.length - 1][1] : null;
    };
    const now = '2026-12-10T13:00:00Z';
    expect(RC.roundCost({ entry: { round: 1, mode: 'continue', agent: 'ag1', time: '2026-12-10T11:00:00Z' }, taskId: 'A', rows: [], now, costBefore })).toEqual({ agent: 'ag1', usd: 3 });
    const rows = [{ track: 'A-r2', agent_id: 'ag2' }, { track: 'A-r2', agent_id: 'ag3' }, { track: 'A', agent_id: 'ag1' }];
    expect(RC.roundCost({ entry: { round: 2, mode: 'new' }, taskId: 'A', rows, now, costBefore })).toEqual({ agent: 'ag2,ag3', usd: 1.75 });
    expect(RC.roundCost({ entry: { round: 3 }, taskId: 'A', rows, now, costBefore })).toBeNull();
  });

  it('the summary counts rounds, tasks, cost and severities by cause; old entries are unrecorded', () => {
    const s = RC.causeSummary([
      { id: 'A', resumed: [{ round: 1, cause: 'review-H', severity: { H: 1, M: 2, L: 0 }, usd: 1.2 }, { round: 2, cause: 'ownership' }] },
      { id: 'B', resumed: [{ round: 1, cause: 'review-H', severity: { H: 2, M: 0, L: 1 }, usd: 0.8 }, { round: 2, reason: 'context' }] },
    ]);
    expect(s.map((x) => x.cause)).toEqual(['review-H', 'ownership', 'unrecorded']);
    expect(s[0]).toMatchObject({ rounds: 2, tasks: 2, usd: 2, unpriced: 0, H: 3, M: 2, L: 1 });
    expect(s[1]).toMatchObject({ rounds: 1, unpriced: 1 });
    expect(RC.causeLines(s)[1]).toContain('review-H');
    expect(RC.causeLines([])).toEqual(['Extra rounds by cause: none recorded.']);
  });

  it('resume --reason context after an ownership PARTIAL records cause ownership and says it is not a context stop', () => {
    const p = running();
    p.report('A', 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=0 edge=-\n\nNeeds lib/x.js, which the track does not own (--add-files).');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').resumed[0]).toMatchObject({ reason: 'context', cause: 'ownership' });
    expect(r.out).toContain('Round cause: ownership');
    expect(r.out).toContain('Not a context stop');
  });

  it('resume --reason fix with findings records review-H and the severity counts', () => {
    const p = running();
    const f = path.join(p.scratch, 'findings-in.md');
    fs.mkdirSync(p.scratch, { recursive: true });
    fs.writeFileSync(f, 'H1 a.js:1: the check is missing\nM1 b.js:2: no test\nL1 c.js:3: a typo\n');
    const r = p.run(['resume', 'A', '--reason', 'fix', '--findings-file', f, '--from', 'reviewer']);
    expect(r.code, r.error + r.out).toBe(0);
    expect(p.find('A').resumed.at(-1)).toMatchObject({ reason: 'fix', cause: 'review-H', severity: { H: 1, M: 1, L: 1 } });
  });

  it('--cause sets the cause, and an unknown cause stops before any round is made', () => {
    const p = running();
    const bad = p.run(['resume', 'A', '--reason', 'context', '--cause', 'tired']);
    expect(bad.code).not.toBe(0);
    expect(bad.out + bad.error).toContain('--cause takes one of');
    expect(p.find('A').resumed).toBeUndefined();
    const ok = p.run(['resume', 'A', '--reason', 'context', '--cause', 'context']);
    expect(ok.code, ok.error).toBe(0);
    expect(p.find('A').resumed[0].cause).toBe('context');
    expect(ok.out).not.toContain('Not a context stop');
  });

  it('a red quick gate at receive gives a gate-red fix round', () => {
    const p = project([task('A')], { gates: { quick: ['node -e "process.exit(3)"'] } });
    p.run(['start', 'A']);
    p.branch('A');
    p.worktree('A');
    p.report('A', RESULT('A'));
    p.run(['receive', 'A']);
    p.run(['resume', 'A', '--reason', 'fix']);
    expect(p.find('A').resumed.at(-1).cause).toBe('gate-red');
  });
});
