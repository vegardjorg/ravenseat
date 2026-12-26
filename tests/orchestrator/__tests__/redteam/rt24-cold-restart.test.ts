// =============================================================
// redteam/rt24-cold-restart.test.ts: RT-24 "the orchestrator dies cold in the middle, and a new one finishes the work
// from what is on disk" (map rows 3 and 10).
//
// Why: rt07 kills a merge and rt21 fakes a crashed write, but the orchestrator itself had always ended cleanly. Here it
// does not: no handover note, no clean shutdown, its background `ravenseat wait` and the agent it started are killed
// without warning (taskkill /F, SIGKILL: no handler runs). A NEW orchestrator then has only the disk: queue.json, the
// worktrees and branches, the attempt record and the time log, the track folders, and the locks of dead processes. It
// must bring the task to done exactly once, with the user's things and the dead agent's work intact.
//
// What the real CLI offers for this, and what the scenarios use (nothing else):
//   - `ravenseat takeover` (queue-takeover.mjs): the picture a new session starts from.
//   - The attempt record: an agent with a start row and no stop row stays `running`, so `resume` and `fill` refuse a
//     second agent until `ravenseat attempt close <id> --outcome interrupted`.
//   - `ravenseat resume <id> --reason context`: the mission for a new agent on the same branch (prepare-track --continue).
//   - `ravenseat deliveries`: a report that was never received, found without the agent's notification.
//   - `receive` and `merge`, and the locks they and the loop leave: the queue lock, the gate evidence lock, the waiter lock (.waitLock).
// Only the agents are fake (scripts that commit and write their RESULT line); git, the CLI, prepare-track and the time
// hook (hook-time.mjs, fed the payload Claude Code sends) are the real ones.
//
// The second block (RESUME-PROOF-1, owner 24.12) asks more: is what the commands PRINT enough to go on without the old
// chat? There the facts and the next command are read out of the output, never written by hand, after a full restart, a
// merge killed in the middle and a review cut off with one of two reviewers reported. Its cases share one queue and go
// on from each other in order, so run that block whole; its last case is red when a scenario did not run to its end.
// =============================================================
import { beforeAll, describe, it, expect } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expectUserThingsIntact, snapshot, userMess } from './lab';
import { FIXTURE_CAP_MS, ownTree, pidsStillAlive, project, RUN_MARK, SCRIPTS, task, tmp } from './project';
import { cleanEnvNoGit } from '../helpers/runNode';

type P = ReturnType<typeof project>;
/** The text with LF line ends: a checkout with core.autocrlf=true writes CRLF. */
const lf = (s: string) => s.replace(/\r\n/g, '\n');
type Run = { code: number | null; out: string; ms: number };
type Attempt = { id: string; state: string; outcome?: string; round: number; session_id?: string };

/**
 * Kills a process of background() and everything it started, without warning: no signal handler and no exit handler
 * runs. On Windows only while that child has not exited: its pid is the identity only until then (a pid that ended is
 * given to the next process, and a taskkill /T /F on it ended another file's process: 9a32e7d7).
 */
function killTree(bg: { pid: number; running: () => boolean }) {
  if (process.platform === 'win32') {
    if (bg.running()) spawnSync('taskkill', ['/pid', String(bg.pid), '/T', '/F'], { stdio: 'ignore' });
  } else process.kill(-bg.pid, 'SIGKILL'); // the group: still reaches what it started after the leader exited
}

/**
 * How long one step may take before the test calls it stuck: a wait for a marker file, or one CLI run (runWithin).
 * FR-20: alone, receive takes about 4 s and the gate marker 5 s; with every core busy (a full run next to another
 * project's tracks, 05.12) they took 54 s and over 60 s, so the old 60 s limit killed a receive that was only slow. A
 * stuck one (a dead lock that is never taken over) waits for ever, so it still fails here, only later. Same last stop as
 * project.ts run.
 */
const STEP_MS = 170_000;
/** The time for one scenario: about 30 s alone, 265 s with every core busy, so 300 s had no room left. */
const SCENARIO_MS = 600_000;

async function waitFor(file: string, ms = STEP_MS) {
  const until = Date.now() + ms;
  while (!fs.existsSync(file)) {
    if (Date.now() > until) throw new Error(`waited ${ms} ms for ${file}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * A process of its own (its own group on POSIX, so killTree reaches what it starts). Also ended with its tree after the
 * file (ownTree), so a scenario that fails before its own kill leaves nothing running.
 */
function background(p: P, args: string[], cwd = p.repo, env = p.env) {
  const child = spawn(process.execPath, args, { cwd, env, detached: process.platform !== 'win32', stdio: 'ignore' });
  ownTree(child);
  const exited = new Promise((r) => child.on('exit', r));
  return { pid: child.pid!, exited, running: () => child.exitCode === null && child.signalCode === null };
}

/**
 * A CLI run with its own time limit, so a lock that is never released fails the test on the time, not on vitest's.
 * Not spawnSync (FR-20): under load a few CLI runs in a row held the worker's event loop past vitest's 60 s RPC limit
 * ("Timeout calling onTaskUpdate", exit 1 with every test green). Every CLI run in this file goes through here.
 */
function runWithin(p: P, ms: number, ...args: string[]): Promise<Run> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), ...args], { env: p.env, cwd: p.repo, timeout: ms });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out, ms: Date.now() - t0 }));
  });
}
/** Any CLI run of a scenario: the same limit as a step. */
const cli = (p: P, ...args: string[]) => runWithin(p, STEP_MS, ...args);

/**
 * The project the orchestrator works on, with the user's mess, a scratchpad and a transcript folder. The time log and the
 * transcripts are what the attempt record is derived from.
 */
function lab(opts: Parameters<typeof project>[0] = {}) {
  const p = project(opts);
  userMess(p.repo);
  const scratch = path.join(p.folder, 'scratch');
  const transcripts = path.join(p.folder, 'transcripts');
  p.env.QUEUE_TRANSCRIPTS = transcripts;
  /** The time hook as Claude Code runs it at SubagentStart and SubagentStop, with a transcript that names the prompt. */
  const hook = (event: 'SubagentStart' | 'SubagentStop', agent: string, trackId: string) => {
    const dir = path.join(transcripts, 'session', 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `agent-${agent}.jsonl`);
    if (!fs.existsSync(file))
      fs.writeFileSync(
        file,
        JSON.stringify({
          type: 'user',
          timestamp: new Date().toISOString(),
          message: { role: 'user', content: `Read ${path.join(scratch, `prompt-${trackId}.md`)} and follow it.` },
        }) + '\n',
      );
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'hook-time.mjs')], {
      input: JSON.stringify({ hook_event_name: event, agent_id: agent, agent_type: 'ravenseat:track', agent_transcript_path: file }),
      encoding: 'utf8',
      env: p.env,
      cwd: p.repo,
    });
    expect(r.status, r.stderr).toBe(0);
  };
  /** What the Agent tool and the mission's first step do: a worktree under .claude/worktrees, then prepare-track. */
  const agentWorktree = (name: string, trackId: string, extra: string[] = []) => {
    const wt = path.join(p.repo, '.claude', 'worktrees', name);
    p.g(['worktree', 'add', '-q', '--detach', wt, 'main']);
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'prepare-track.mjs'), trackId, '--scratchpad', scratch, ...extra], {
      cwd: wt,
      env: p.env,
      encoding: 'utf8',
    });
    expect(r.stdout, r.stderr).toMatch(new RegExp(`^READY ${trackId}:`, 'm'));
    return wt;
  };
  const report = (trackId: string, id = 'A') => {
    fs.mkdirSync(path.join(scratch, trackId), { recursive: true });
    fs.writeFileSync(
      path.join(scratch, trackId, 'track-result.md'),
      `RESULT status=DONE branch=queue/${id} commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n`,
    );
  };
  /** The attempts as the CLI derives them from the time log (attempt list), not as queue.json last stored them. */
  const attempts = async (id = 'A') => {
    const r = await cli(p, 'attempt', 'list', id, '--json');
    expect(r.code, r.out).toBe(0);
    return JSON.parse(r.out).attempts as Attempt[];
  };
  const merges = (id = 'A') => p.g(['log', '--merges', '--format=%s', 'main']).split('\n').filter((s) => s.includes(`queue/${id}`));
  return { ...p, scratch, hook, agentWorktree, report, attempts, merges };
}

/** A fake agent: runs `body` (plain JS, cwd = its worktree), writes a marker, then works on for ever until it is killed. */
function agentScript(body: string) {
  const dir = tmp('rt24-agent-');
  const marker = path.join(dir, 'working');
  const file = path.join(dir, 'agent.cjs');
  fs.writeFileSync(
    file,
    `const { execFileSync } = require('child_process'); const fs = require('fs');\n` +
      `const git = (...a) => execFileSync('git', a, { stdio: 'ignore' });\n` +
      `${body}\nfs.writeFileSync(${JSON.stringify(marker)}, 'x');\nsetInterval(() => {}, 1000);\nsetTimeout(() => process.exit(1), ${FIXTURE_CAP_MS});\n`,
  );
  return { file, marker };
}

describe('RT-24: the orchestrator dies cold in the middle, and a new one finishes the work from the disk', () => {
  it('agent killed mid-work with the orchestrator: the new one closes the attempt, continues the branch, and merges once', async () => {
    const p = lab();
    const before = snapshot(p.repo, p.folder);

    // ---- The first orchestrator: fills A, waits for the owner in the background, and its agent starts working. ----
    const fill = await cli(p, 'fill', '--ids', 'A', '--scratchpad', p.scratch);
    expect(fill.code, fill.out).toBe(0);
    const waiter = background(p, [path.join(SCRIPTS, 'queue.mjs'), 'wait', '--check-min', '0']);
    await waitFor(path.join(p.folder, '.waitLock'));
    const wt1 = p.agentWorktree('agent-A', 'A');
    p.hook('SubagentStart', 'dead1', 'A');
    const work = agentScript(
      `fs.mkdirSync('lib', { recursive: true });\n` +
        `fs.writeFileSync('lib/A.ts', 'part 1\\n'); git('add', '--', 'lib/A.ts'); git('commit', '-q', '-m', 'wip: A part 1');\n` +
        `fs.appendFileSync('lib/A.ts', 'part 2, never committed\\n');\n` +
        `fs.writeFileSync('lib/A.helper.ts', 'a new file, never added\\n');`,
    );
    const agent = background(p, [work.file], wt1);
    await waitFor(work.marker);

    // ---- Cold death: the agent and the orchestrator's waiter are killed. No handover note, no stop row, no RESULT. ----
    killTree(agent);
    killTree(waiter);
    await Promise.all([agent.exited, waiter.exited]);
    const waitLock = path.join(p.folder, '.waitLock');
    const token = fs.readdirSync(waitLock).find((n) => /^owner-\d+\.json$/.test(n))!;
    expect(JSON.parse(fs.readFileSync(path.join(waitLock, token), 'utf8')).pid).toBe(waiter.pid);
    const deadWork = { 'lib/A.ts': fs.readFileSync(path.join(wt1, 'lib/A.ts'), 'utf8'), 'lib/A.helper.ts': fs.readFileSync(path.join(wt1, 'lib/A.helper.ts'), 'utf8') };

    // ---- A new orchestrator, with only the disk. ----
    // The picture it starts from: A running, one commit on its branch, two uncommitted changes in the old worktree, no
    // delivery and no handover note.
    const take = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue-takeover.mjs'), '--json'], { cwd: p.repo, env: p.env, encoding: 'utf8' });
    const picture = JSON.parse(take.stdout);
    expect(picture.handoverNote).toBeNull();
    expect(picture.activeOnes).toMatchObject([{ id: 'A', status: 'running', commits: 1, uncommitted: 2, report: null }]);
    expect(picture.activeOnes[0].assessment).not.toMatch(/DELIVERED/);
    // The dead orchestrator's waiter is not taken for a live one: the new waiter takes its lock over (not ALREADY WAITING).
    const wait = await runWithin(p, STEP_MS, 'wait', '--check-min', '0', '--timeout', '0.0005');
    expect(wait.out).not.toMatch(/ALREADY WAITING/);
    // FEEDBACK #69 (fb1): a wait that times out with nothing changed says TIMEOUT and exits 0.
    expect(wait.code, wait.out).toBe(0);
    expect(wait.out).toMatch(/TIMEOUT, nothing changed/);
    expect(fs.existsSync(path.join(p.folder, '.waitLock'))).toBe(false);

    // SAFETY: the dead agent's attempt is still running on record, so no second agent is started on its branch, by any
    // path, until someone says it is gone. Neither refusal writes a new attempt.
    expect((await p.attempts()).map((x) => [x.id, x.state])).toEqual([['a1', 'running']]);
    const resumeEarly = await cli(p, 'resume', 'A', '--reason', 'context', '--scratchpad', p.scratch);
    expect(resumeEarly.code).not.toBe(0);
    expect(resumeEarly.out).toMatch(/A: attempt a1 is running \(agent dead1\), so a new one cannot start\. If that agent is gone: ravenseat attempt close A --outcome interrupted/);
    const fillEarly = await cli(p, 'fill', '--ids', 'A', '--scratchpad', p.scratch);
    expect(fillEarly.code).not.toBe(0);
    expect(fillEarly.out).toMatch(/attempt a1 is running/);
    expect((await p.attempts()).map((x) => x.id)).toEqual(['a1']);
    expect(fs.existsSync(path.join(p.scratch, 'prompt-A-r1.md'))).toBe(false);

    // The documented way on: close the attempt, then a continuation on the same branch.
    expect((await cli(p, 'attempt', 'close', 'A', '--outcome', 'interrupted')).code).toBe(0);
    const resume = await cli(p, 'resume', 'A', '--reason', 'context', '--scratchpad', p.scratch);
    expect(resume.code, resume.out).toBe(0);
    expect(resume.out).toMatch(/RESUME A-r1 \(context\)/);
    expect(resume.out).toMatch(/NOTE: queue\/A is checked out in .*agent-A\. If the old agent is done: git -C ".*agent-A" switch --detach/);
    // SAFETY (finding 12): the work the dead agent never committed is named, with how to keep it. Before the fix the new
    // agent started without it and nothing said it was there.
    expect(resume.out).toMatch(/WARNING: .*agent-A has 2 uncommitted change\(s\) the old agent left; the new agent will not see them/);
    // Nothing was touched by resume: the dead agent's files are as it left them.
    for (const [f, text] of Object.entries(deadWork)) expect(fs.readFileSync(path.join(wt1, f), 'utf8')).toBe(text);

    // The orchestrator does what the lines say: keeps the work on the branch, frees the branch.
    p.g(['add', '-A'], wt1);
    p.g(['commit', '-q', '-m', 'wip: A (interrupted agent)'], wt1);
    p.g(['switch', '-q', '--detach'], wt1);

    // The new agent continues the branch in a worktree of its own, and delivers.
    const wt2 = p.agentWorktree('agent-A-r1', 'A-r1', ['--branch', 'queue/A', '--continue']);
    p.hook('SubagentStart', 'live2', 'A-r1');
    expect(lf(fs.readFileSync(path.join(wt2, 'lib/A.ts'), 'utf8'))).toBe(deadWork['lib/A.ts']);
    fs.appendFileSync(path.join(wt2, 'lib/A.ts'), 'part 3, by the new agent\n');
    p.g(['add', '--', 'lib/A.ts'], wt2);
    p.g(['commit', '-q', '-m', 'feat: A done'], wt2);
    p.report('A-r1');
    p.hook('SubagentStop', 'live2', 'A-r1');
    expect((await p.attempts()).map((x) => [x.id, x.state, x.outcome])).toEqual([
      ['a1', 'ended', 'interrupted'],
      ['a2', 'ended', 'stopped'],
    ]);

    const recv = await cli(p, 'receive', 'A', '--scratchpad', p.scratch);
    expect(recv.code, recv.out).toBe(0);
    expect(p.taskOf('A')?.status).toBe('review');
    const merge = await cli(p, 'merge', 'A', '--scratchpad', p.scratch);
    expect(merge.code, merge.out).toBe(0);
    expect(p.taskOf('A')?.status).toBe('done');
    // A merge started again (a second session, or the orchestrator not sure it ran) merges nothing.
    const again = await cli(p, 'merge', 'A', '--scratchpad', p.scratch);
    expect(again.code).not.toBe(0);
    expect(again.out).toMatch(/A has status done/);

    // Done once, merged once, and every line of work is in main: the dead agent's commit, its uncommitted work, the new one.
    expect(p.merges()).toHaveLength(1);
    expect(p.g(['show', 'main:lib/A.ts'])).toBe('part 1\npart 2, never committed\npart 3, by the new agent');
    expect(p.g(['show', 'main:lib/A.helper.ts'])).toBe('a new file, never added');
    expectUserThingsIntact(before, {
      untracked: ['.claude/'],
      branches: ['queue/A', 'queue/B'],
      done: ['A'],
      files: ['lib/A.ts', 'lib/A.helper.ts'],
    });
  }, SCENARIO_MS);

  it('the orchestrator dies in the middle of receive, after the agent delivered: a new one receives and merges once', async () => {
    // A gate that holds while the hold file exists, so receive can be killed in the middle of it. FIXUSER-4 (4d547c13a)
    // runs receive's recording gate in a detached worker that outlives its caller on purpose (on POSIX the group kill
    // does not reach it), so the gate ends green once the hold file is gone: that worker then finishes instead of
    // holding its slot until the fixture cap.
    const dir = tmp('rt24-gate-');
    const hold = path.join(dir, 'hold');
    const started = path.join(dir, 'started');
    const gate = path.join(dir, 'gate.cjs');
    fs.writeFileSync(
      gate,
      `const fs = require('fs');\nconst hold = ${JSON.stringify(hold)};\nif (fs.existsSync(hold)) { fs.writeFileSync(${JSON.stringify(started)}, 'x'); setInterval(() => { if (!fs.existsSync(hold)) process.exit(0); }, 200); setTimeout(() => process.exit(1), ${FIXTURE_CAP_MS}); }\n`,
    );
    const p = lab({ gates: [`node "${gate}"`] });
    const before = snapshot(p.repo, p.folder);

    // The agent runs and delivers; its stop row is written, so the attempt has ended.
    expect((await cli(p, 'fill', '--ids', 'A', '--scratchpad', p.scratch)).code).toBe(0);
    const wt = p.agentWorktree('agent-A', 'A');
    p.hook('SubagentStart', 'agent1', 'A');
    fs.mkdirSync(path.join(wt, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(wt, 'lib/A.ts'), 'from the track\n');
    p.g(['add', '--', 'lib/A.ts'], wt);
    p.g(['commit', '-q', '-m', 'feat: A'], wt);
    p.report('A');
    p.hook('SubagentStop', 'agent1', 'A');

    // The orchestrator starts receive, and dies with it in the middle of the gate (receive is its own process tree here,
    // as when the session's Bash call is killed with it).
    fs.writeFileSync(hold, 'x');
    const recv1 = background(p, [path.join(SCRIPTS, 'queue.mjs'), 'receive', 'A', '--scratchpad', p.scratch]);
    await waitFor(started);
    killTree(recv1);
    await recv1.exited;
    fs.rmSync(hold);
    // What it leaves: the task not received. EVIDENCE-LOCK-1: the gate evidence lock is held only to open a run's window
    // and to record, so a run killed in the middle of its gate leaves none held; any lock slot or run window left in the
    // data folder belongs to a process that is gone.
    expect(p.taskOf('A')?.status).toBe('running');
    const lockDirs = fs.readdirSync(p.folder).filter((n) => n.endsWith('.lock') && fs.statSync(path.join(p.folder, n)).isDirectory());
    const windows = path.join(p.folder, 'gate-evidence.d', 'windows');
    const leftPids = [
      ...lockDirs.map((d) => path.join(p.folder, d, 'slot-0', 'holder.json')),
      ...(fs.existsSync(windows) ? fs.readdirSync(windows).map((n) => path.join(windows, n)) : []),
    ]
      .filter((f) => fs.existsSync(f))
      .map((f) => JSON.parse(fs.readFileSync(f, 'utf8')).pid as number);
    // CI-d010707: a holder can be a child of the killed tree that takes a moment to die after its parent has exited, so
    // wait (at most 60 s) for them to be gone, then assert that they are. The verdict is pidsStillAlive's (ownLive): a
    // pid Windows gave to another process meanwhile is not this run's, so it is not called a live holder.
    const pidList = path.join(tmp('rt24-holders-'), 'pids');
    fs.writeFileSync(pidList, leftPids.join('\n'));
    expect(await pidsStillAlive(pidList, 60_000), 'a holder of the killed receive outlived it').toEqual([]);

    // ---- A new orchestrator. It finds the delivery without the agent's notification. ----
    const deliveries = await cli(p, 'deliveries', '--json');
    expect(deliveries.code, deliveries.out).toBe(0);
    expect(JSON.parse(deliveries.out).map((x: { id: string }) => x.id)).toEqual(['A']);
    // SAFETY: the dead receive's evidence lock does not hold the new one (it would wait for ever: no time budget applies
    // to the wait for the lock).
    const recv2 = await runWithin(p, STEP_MS, 'receive', 'A', '--scratchpad', p.scratch);
    expect(recv2.code, recv2.out).toBe(0);
    expect(recv2.out).not.toMatch(/EVIDENCE: another gate run/);
    expect(p.taskOf('A')?.status).toBe('review');
    expect(JSON.parse((await cli(p, 'deliveries', '--json')).out)).toEqual([]);

    // And that orchestrator dies too, between receive and merge (nothing runs then, so nothing to kill). The next one merges.
    const merge = await cli(p, 'merge', 'A', '--scratchpad', p.scratch);
    expect(merge.code, merge.out).toBe(0);
    expect(p.taskOf('A')?.status).toBe('done');
    expect((await cli(p, 'merge', 'A', '--scratchpad', p.scratch)).out).toMatch(/A has status done/);
    expect(p.merges()).toHaveLength(1);
    expectUserThingsIntact(before, { untracked: ['.claude/'], branches: ['queue/A', 'queue/B'], done: ['A'], files: ['lib/A.ts'] });
  }, SCENARIO_MS);

  it('locks: one left by a dead process never blocks the new orchestrator, one held by a live process always does', async () => {
    const p = lab({ tasks: [task('A'), task('B'), task('C')] });
    // Only shortens the wait for the queue lock (lib/queueLock.js waitMsFrom), so a refusal comes in seconds.
    p.env.QUEUE_LOCK_WAIT_MS = '1500';
    const before = snapshot(p.repo, p.folder);
    const queueFile = path.join(p.folder, 'queue.json');

    /** A process that takes the queue lock with the lock module every CLI command uses, and keeps it until killed. */
    const holder = () => {
      const d = tmp('rt24-holder-');
      const marker = path.join(d, 'holding');
      const file = path.join(d, 'hold.cjs');
      fs.writeFileSync(
        file,
        `const QL = require(${JSON.stringify(path.join(SCRIPTS, 'lib', 'queueLock.js'))});\n` +
          `QL.acquire(${JSON.stringify(path.join(p.folder, '.lockState'))});\n` +
          `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');\nsetInterval(() => {}, 1000);\nsetTimeout(() => process.exit(1), ${FIXTURE_CAP_MS});\n`,
      );
      return { proc: background(p, [file]), marker };
    };

    // The queue lock of a process that died holding it (the orchestrator's command killed in the middle of a write).
    const dead = holder();
    await waitFor(dead.marker);
    killTree(dead.proc);
    await dead.proc.exited;
    expect(fs.readdirSync(path.join(p.folder, '.lockState'))).toEqual(['owner-1.json']);
    const start = await runWithin(p, STEP_MS, 'start', 'A');
    expect(start.code, start.out).toBe(0);
    expect(p.taskOf('A')?.status).toBe('running');
    expect(fs.existsSync(path.join(p.folder, '.lockState'))).toBe(false);

    // The queue lock of a live process (an old session that is still running): refused, with who holds it, and nothing
    // written. The new orchestrator does not decide that the old one is dead.
    const live = holder();
    await waitFor(live.marker);
    const was = fs.readFileSync(queueFile, 'utf8');
    const refused = await runWithin(p, STEP_MS, 'start', 'B');
    expect(refused.code).not.toBe(0);
    expect(refused.out).toMatch(new RegExp(`pid ${live.proc.pid}`));
    expect(refused.out).toMatch(/ravenseat unlock/);
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(was);
    // Once that process is gone, its lock is taken over like any dead one.
    killTree(live.proc);
    await live.proc.exited;
    const after = await runWithin(p, STEP_MS, 'start', 'B');
    expect(after.code, after.out).toBe(0);

    // The waiter: a live one is never replaced (the second says ALREADY WAITING with its pid); a dead one's lock is taken.
    const w1 = background(p, [path.join(SCRIPTS, 'queue.mjs'), 'wait', '--check-min', '0']);
    await waitFor(path.join(p.folder, '.waitLock'));
    const second = await runWithin(p, STEP_MS, 'wait', '--check-min', '0', '--timeout', '0.0005');
    expect(second.code).toBe(0);
    expect(second.out).toMatch(new RegExp(`ALREADY WAITING \\(pid ${w1.pid}\\)`));
    killTree(w1);
    await w1.exited;
    const third = await runWithin(p, STEP_MS, 'wait', '--check-min', '0', '--timeout', '0.0005');
    expect(third.out).not.toMatch(/ALREADY WAITING/);
    expect(third.code, third.out).toBe(0);
    expect(third.out).toMatch(/TIMEOUT, nothing changed/);

    expect(p.taskOf('C')?.status).toBe('waiting');
    expectUserThingsIntact(before, { untracked: ['.claude/'] });
  }, SCENARIO_MS);
});

describe('RT-24, the printed state (RESUME-PROOF-1): a new session goes on from what the commands print', () => {
  const PARK_REASON = 'waits for the new price list';
  const RULE = `No new settings without the owner (${RUN_MARK})`;
  const SCENARIOS = ['full restart', 'crash in a merge', 'cut-off review'];
  /** The scenarios that ran to their last line. */
  const proved: string[] = [];
  let p: ReturnType<typeof lab>;
  let gate: { hold: string; started: string };
  /** What the new session reads first, before it does anything. */
  let first: { takeover: string; show: string; state: string; resolutions: string; handover: string };

  /** A script other than queue.mjs (takeover, a hook), with its stdin. */
  const script = (file: string, input = '') =>
    new Promise<{ code: number | null; out: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(SCRIPTS, file)], { cwd: p.repo, env: p.env, timeout: STEP_MS, windowsHide: true });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, out }));
      child.stdin.end(input);
    });
  const ok = async (...args: string[]) => {
    const r = await cli(p, ...args);
    expect(r.code, `${args.join(' ')}\n${r.out}`).toBe(0);
    return r.out;
  };
  /** The words after `ravenseat` in the command a text prints: `head` is its start, a --scratchpad path stays one word. */
  const printedCommand = (out: string, head: string, flags = '') => {
    const m = out.match(new RegExp(`ravenseat (${head})${flags}`));
    expect(m, `no printed command "${head}${flags}" in:\n${out}`).not.toBeNull();
    return [...m![1].split(' '), ...(m![2] ? ['--scratchpad', m![2].trim()] : [])];
  };
  const at = () => new Date().toISOString();
  const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  /** A reviewer of REV started with `message`; without an `answer` it was cut off: a start row and no report. */
  const reviewer = (type: string, agent: string, message: string, answer?: string) => {
    expect(message, type).toMatch(/Review binding: commit [0-9a-f]{40}, review round 1/);
    const row = { time: at(), wave: 'queue', track: 'REV', agent_id: agent, agent_type: type };
    const done = { ...row, event: 'done', tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' };
    fs.appendFileSync(path.join(p.folder, 'times.jsonl'), jsonl([{ ...row, event: 'start' }, ...(answer ? [done] : [])]));
    fs.writeFileSync(
      path.join(p.folder, 'transcripts', 'session', 'subagents', `agent-${agent}.jsonl`),
      jsonl([
        { type: 'user', timestamp: at(), message: { role: 'user', content: message } },
        ...(answer ? [{ type: 'assistant', timestamp: at(), message: { content: [{ type: 'text', text: answer }] } }] : []),
      ]),
    );
  };
  const runAttempts = async () => (await p.attempts('RUN')).map((x) => [x.id, x.state]);
  const main = () => p.g(['rev-parse', 'main']);
  /** The locks and merge states left in the data folder. */
  const leftHeld = () => fs.readdirSync(p.folder).filter((n) => /^(\.mergeLock|merge\.lock|\.lockState|merge-state-.*)$/.test(n));

  // The queue a full restart leaves: RUN runs (a started agent, no stop row), DEL has delivered and is not received, PARK
  // is parked, the owner said yes to one question and no to another, MRG is received, and REV is received with one of its
  // two reviewers reported.
  beforeAll(async () => {
    // The base gate: green, but while the hold file exists and MRG's file is on main it says so and waits to be killed.
    const dir = tmp('rt24-base-gate-');
    gate = { hold: path.join(dir, 'hold'), started: path.join(dir, 'started') };
    const gateFile = path.join(dir, 'gate.cjs');
    fs.writeFileSync(
      gateFile,
      `const fs = require('fs');\nif (fs.existsSync(${JSON.stringify(gate.hold)}) && fs.existsSync('lib/MRG.ts')) { fs.writeFileSync(${JSON.stringify(gate.started)}, 'x'); setInterval(() => {}, 1000); setTimeout(() => process.exit(1), ${FIXTURE_CAP_MS}); }\n`,
    );
    p = lab({
      // missingStop: the merge stops for a reviewer that has not reported (the default only warns, and then merges).
      config: { baseGate: { commands: [`node "${gateFile}"`] }, review: { missingStop: true } },
      tasks: [task('RUN'), task('DEL'), task('MRG'), task('REV', { class: 'D+' }), task('PARK'), task('ASK', { depends_on: ['DEL'] })],
    });
    // Only this queue's own QUEUE_ values, and a Claude folder of its own: the hooks run here too.
    const clean = cleanEnvNoGit({
      ...Object.fromEntries(Object.entries(p.env).filter(([k]) => k.startsWith('QUEUE_'))),
      QUEUE_LOAD: 'free=100,cpu=5',
      RAVENSEAT_CLAUDE_DIR: path.join(p.folder, 'claude'),
      RAVENSEAT_MANAGED_CLAUDE_MD: '',
      RAVENSEAT_INSTRUCTIONS_TOP: p.folder,
    });
    for (const k of Object.keys(p.env)) delete (p.env as NodeJS.ProcessEnv)[k];
    Object.assign(p.env, clean);

    await ok('orchestrator', 'pulse', '--session', 'old');
    await ok('start', 'RUN', '--scratchpad', p.scratch);
    p.agentWorktree('agent-RUN', 'RUN');
    p.hook('SubagentStart', 'run1', 'RUN');
    for (const id of ['MRG', 'REV', 'DEL']) p.localDelivers(id);
    // localDelivers writes the report before the start time; a real report is newer than its start.
    const later = Date.now() / 1000 + 5;
    fs.utimesSync(path.join(p.scratch, 'DEL', 'track-result.md'), later, later);
    await ok('receive', 'MRG', '--scratchpad', p.scratch);
    const received = await ok('receive', 'REV', '--scratchpad', p.scratch);
    const messageOf = (type: string) => received.match(new RegExp(`subagent_type=ravenseat:${type} [^\\r\\n]*?message: ([^\\r\\n]+)`))?.[1] ?? '';
    reviewer('reviewer', 'rev1', messageOf('reviewer'), 'FINDINGS H=0 M=0 L=0');
    reviewer('reviewer-security', 'rev2', messageOf('reviewer-security'));
    await ok('park', 'PARK', '--reason', PARK_REASON, '--by', 'owner');
    for (const [id, text, answer] of [
      ['Q-FORMAT', 'Which export format?', 'Yes, build csv'],
      ['Q-CLOUD', 'Send the export to a cloud store too?', 'No, nothing leaves this machine'],
    ]) {
      await ok('question', id, '--text', text, '--category', 'product', '--context', 'The export needs it.', '--if-yes', 'it is built', '--if-no', 'it is not built', '--recommendation', 'yes');
      await ok('resolve', id, '--answer', answer, '--by', 'owner');
    }
    await ok('handover', 'rule', RULE);

    const [takeover, show, state, resolutions, handover] = await Promise.all([
      script('queue-takeover.mjs').then((r) => r.out),
      ok('show'),
      ok('state'),
      ok('resolutions'),
      ok('handover', 'show'),
    ]);
    first = { takeover, show, state, resolutions, handover };
  }, SCENARIO_MS);

  it('full restart: takeover, show and the injected session text name the running and the delivered tasks', async () => {
    expect(first.takeover).toMatch(/^ +RUN +running .*uncommitted 0 +→ (?!.*DELIVERED)/m);
    expect(first.takeover).toMatch(/^ +DEL +running .*→ DELIVERED \(track-result\.md DONE\)/m);
    expect(first.takeover).toMatch(/^ +MRG +review .*→ DELIVERED \(review\)/m);
    expect(first.show).toMatch(/^ACTIVE \(4\):/m);
    for (const [id, status] of [['RUN', 'running'], ['DEL', 'running'], ['MRG', 'review'], ['REV', 'review']])
      expect(first.show).toMatch(new RegExp(`^ +${id} +${status} `, 'm'));

    // The new session takes the role with its first pulse (hook-context binds the session that ran it); from then on the
    // SessionStart hook injects the state. Before that it gives the owner's rules only.
    const file = path.join(p.folder, 'new-session.jsonl');
    // A session whose own transcript has the newest pulse is bound at a compaction too (BIND-KEEP-1), so the unbound one has
    // run something else.
    const ran = (command: string) =>
      fs.writeFileSync(file, jsonl([{ type: 'assistant', timestamp: at(), message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } }]));
    ran('git status');
    const session = { session_id: 'new-session', transcript_path: file, cwd: p.repo };
    const injected = async () => {
      const r = await script('hook-after-compact.mjs', JSON.stringify({ ...session, hook_event_name: 'SessionStart', source: 'compact' }));
      expect(r.code, r.out).toBe(0);
      return JSON.parse(r.out).hookSpecificOutput.additionalContext as string;
    };
    const unbound = await injected();
    expect(unbound).toContain('Not the bound orchestrator');
    expect(unbound).toContain(RULE);
    ran('ravenseat orchestrator pulse');
    await ok('orchestrator', 'pulse', '--session', `new ${RUN_MARK}`);
    expect((await script('hook-context.mjs', JSON.stringify({ ...session, hook_event_name: 'UserPromptSubmit', prompt: 'go on' }))).code).toBe(0);
    const text = await injected();
    expect(text).toContain('Active tasks (4): RUN (running) Task RUN; DEL (running) Task DEL; MRG (review) Task MRG; REV (review) Task REV');
    expect(text).toContain(RULE);
  }, SCENARIO_MS);

  it('full restart: state names the parked task with its reason; resolutions and the handover give what the owner decided and refused', () => {
    expect(first.show).toMatch(/1 parked/);
    const state = JSON.parse(first.state) as { parked: number; blocked: { id: string; blockers: string[] }[] };
    expect(state.parked).toBe(1);
    expect(state.blocked.find((b) => b.id === 'PARK')?.blockers).toEqual([`parked by owner: ${PARK_REASON} (ravenseat continue PARK)`]);
    expect(first.resolutions).toMatch(/^Q-FORMAT .* by owner .*\n +question: Which export format\?\r?\n +answer: Yes, build csv/m);
    expect(first.resolutions).toMatch(/^Q-CLOUD .* by owner .*\n +question: Send the export to a cloud store too\?\r?\n +answer: No, nothing leaves this machine/m);
    expect(first.handover).toContain(RULE);
  });

  it('full restart: a second session that starts RUN again is refused, and RUN keeps its one attempt', async () => {
    expect(await runAttempts()).toEqual([['a1', 'running']]);
    const start = await cli(p, 'start', 'RUN');
    expect(start.code).not.toBe(0);
    expect(start.out).toMatch(/RUN cannot be started: status running/);
    const fill = await cli(p, 'fill', '--ids', 'RUN', '--scratchpad', p.scratch);
    expect(fill.code).not.toBe(0);
    expect(fill.out).toMatch(/RUN: attempt a1 is running \(agent run1\), so a new one cannot start/);
    expect(await runAttempts()).toEqual([['a1', 'running']]);
    expect(p.taskOf('RUN')?.status).toBe('running');
  }, SCENARIO_MS);

  it('full restart: the printed next step receives the delivered task, and nothing else starts', async () => {
    const pulse = await cli(p, 'pulse-check');
    await ok(...printedCommand(pulse.out, 'receive DEL', ' --scratchpad ([^\\r\\n]+)'));
    expect(p.taskOf('DEL')?.status).toBe('review');
    expect(await ok('deliveries')).not.toMatch(/^DEL /m);
    expect(['RUN', 'PARK', 'ASK'].map((id) => p.taskOf(id)?.status)).toEqual(['running', 'waiting', 'waiting']);
    proved.push('full restart');
  }, SCENARIO_MS);

  it('crash in a merge: the printed next step finishes the merge once, with no lost or doubled commit and no lock held by nothing', async () => {
    // main moved on while the track ran: this commit must survive, and the merged tree is new, so the gates really run.
    fs.writeFileSync(path.join(p.repo, 'tsconfig.base.json'), '{}\n');
    p.g(['add', '--', 'tsconfig.base.json']);
    p.g(['commit', '-q', '-m', 'main moved on', '--', 'tsconfig.base.json']);
    const moved = main();
    const tip = p.g(['rev-parse', 'queue/MRG']);

    fs.writeFileSync(gate.hold, 'x');
    const merge = background(p, [path.join(SCRIPTS, 'queue.mjs'), 'merge', 'MRG', '--scratchpad', p.scratch]);
    try {
      await waitFor(gate.started);
    } finally {
      if (merge.running()) killTree(merge);
    }
    await merge.exited;
    fs.rmSync(gate.hold);
    // The crash is real: the merge commit is on main, the task is not done, and the dead merge left its lock and state.
    expect(p.merges('MRG')).toHaveLength(1);
    expect(p.taskOf('MRG')?.status).toBe('review');
    expect(leftHeld()).toEqual(expect.arrayContaining(['.mergeLock', 'merge-state-MRG.json']));
    const merged = main();

    // The new session sees MRG in review and merges it; the refusal prints the command that finishes it.
    expect(await ok('show')).toMatch(/^ +MRG +review /m);
    const again = await cli(p, 'merge', 'MRG', '--scratchpad', p.scratch);
    expect(again.code).not.toBe(0);
    expect(again.out).toMatch(/MRG is still in review: the merge was cut off before the end/);
    expect(main()).toBe(merged);
    const next = printedCommand(again.out, 'merge MRG --resume');
    await ok(...next);

    expect(p.taskOf('MRG')?.status).toBe('done');
    expect(main()).toBe(merged);
    expect(p.merges('MRG')).toHaveLength(1);
    for (const sha of [moved, tip]) expect(p.g(['merge-base', '--is-ancestor', sha, 'main'])).toBe('');
    expect(p.g(['log', '--format=%s', 'main']).split('\n').filter((s) => s === 'feat: MRG')).toHaveLength(1);
    expect(p.g(['show', 'main:lib/MRG.ts'])).toBe('from the track');
    expect(leftHeld()).toEqual([]);
    // Followed once more, the same step changes nothing.
    expect(await ok(...next)).toContain('MRG is done; nothing to resume.');
    expect(main()).toBe(merged);
    expect(await runAttempts()).toEqual([['a1', 'running']]);
    proved.push('crash in a merge');
  }, SCENARIO_MS);

  it('cut-off review: the merge asks only for the missing reviewer, and with its report the task merges once', async () => {
    const before = main();
    const stop = await cli(p, 'merge', 'REV', '--scratchpad', p.scratch);
    expect(stop.code).not.toBe(0);
    const asked = /no FINDINGS report after the last receive from ([^(]+) \(/.exec(stop.out)?.[1].split(', ');
    expect(asked, stop.out).toEqual(['reviewer-security']);
    expect(main()).toBe(before);
    expect(p.taskOf('REV')?.status).toBe('review');

    // "run each and let it answer": the package `show` names holds that reviewer's prompt with the review binding.
    const pkg = /^review_package: (.+)$/m.exec(await ok('show', 'REV'))![1].trim();
    const prompt = path.join(pkg, `reviewer-${asked![0]}.md`);
    const binding = /Review binding: [^\r\n]+/.exec(fs.readFileSync(prompt, 'utf8'))?.[0] ?? '';
    reviewer(asked![0], 'rev3', `Your review task is in ${prompt}: read it first and follow it. ${binding}`, 'FINDINGS H=0 M=0 L=0');

    await ok('merge', 'REV', '--scratchpad', p.scratch);
    expect(p.taskOf('REV')?.status).toBe('done');
    expect(p.merges('REV')).toHaveLength(1);
    expect(p.g(['show', 'main:lib/REV.ts'])).toBe('from the track');
    expect(leftHeld()).toEqual([]);
    proved.push('cut-off review');
  }, SCENARIO_MS);

  it('the proof itself: every scenario ran to its end, and nothing was written to a real queue', () => {
    expect(proved, 'a scenario that was skipped or stopped is not proved').toEqual(SCENARIOS);
    // Every place the commands were given is in this run's temporary folder.
    for (const key of ['QUEUE_FOLDER', 'QUEUE_CONFIG', 'QUEUE_GIT', 'QUEUE_ROOT', 'QUEUE_TIME_LOG', 'QUEUE_SCRATCHPAD', 'QUEUE_TRANSCRIPTS'])
      expect((p.env as NodeJS.ProcessEnv)[key], key).toContain(RUN_MARK);
    // The run's mark is in what this block wrote (the control), and in no data file of the checkout's own queue: the main
    // tree's and this worktree's. Other sessions may write there meanwhile, so the mark is looked for, not a change.
    const holdsMark = (file: string) => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(RUN_MARK);
    const names = ['queue.json', 'handover.json', 'orchestrator.json'];
    expect(names.map((n) => holdsMark(path.join(p.folder, n)))).toEqual([true, true, true]);
    const tree = path.resolve(__dirname, '..', '..', '..', '..');
    const common = execFileSync('git', ['-C', tree, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { env: cleanEnvNoGit(), encoding: 'utf8', windowsHide: true });
    const real = [tree, path.dirname(common.trim())].flatMap((root) => ['scripts/.queue', '.ravenseat'].flatMap((d) => names.map((n) => path.join(root, d, n))));
    expect(real.filter(holdsMark)).toEqual([]);
  });
});
