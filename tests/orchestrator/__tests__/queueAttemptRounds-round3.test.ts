// =============================================================
// queueAttemptRounds-round3.test.ts: test round 3 (start, rounds, false signals, the board's answer, P2), split from
// queueAttemptRounds.test.ts (TEST-SPLIT-1).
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
    const L = require('../../../plugin/scripts/orchestrator/lib/queueLogic.js');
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
    const PB = require('../../../plugin/scripts/orchestrator/lib/pushBatch.js');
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
    const SC = require('../../../plugin/scripts/orchestrator/lib/shellCommands.js');
    const PG = require('../../../plugin/scripts/orchestrator/lib/pushGuard.js');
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
