// =============================================================
// queueApprovalWait.test.ts: a track that stands still on a permission prompt (lib/approvalWait.js).
//
// Locks: (1) which agent waits: the subagent transcript whose last tool call has no result; (2) the hook
// (hook-approval-wait.mjs) saves that agent, only for a permission prompt, never the prompt text, and saves nothing
// when the prompt is the main session's own; (3) the board shows the task until the agent's transcript moves, and the
// decision overview gives it its own card; (4) the pulse, the stuck sweep and the event pulse (`wait --pulse`) leave such a
// track alone, and take a stale wait, or one of an agent that was replaced, as none.
// The input shape is the one Claude Code sent in the feasibility test of 2026-11-08 (no agent_id in a Notification).
// Runs against a temporary project (QUEUE_FOLDER, QUEUE_ROOT). Never the main repo or the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepoWithWorktree } from './fixtures/gitTemplate';

const require = createRequire(import.meta.url);
const AW = require('../../../plugin/scripts/orchestrator/lib/approvalWait.js');
const T = require('../../../plugin/scripts/orchestrator/lib/queueBoard.js');
const DEC = require('../../../plugin/scripts/orchestrator/lib/queueDecisions.js');
const TC = require('../../../plugin/scripts/orchestrator/lib/timeCost.js');

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const HOOK = path.join(ROOT, 'scripts', 'orchestrator', 'hook-approval-wait.mjs');

const iso0 = '2026-01-01T00:00:00.000Z';
const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true });
});

const line = (o: unknown) => JSON.stringify(o);
const call = (id: string, name: string) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const answer = (id: string) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

describe('which agent waits on a tool call', () => {
  it('the last call without a result counts; an answered call does not', () => {
    expect(AW.pendingToolUse([call('a', 'Read'), answer('a'), call('b', 'Write')].join('\n'))).toEqual({ id: 'b', tool: 'Write' });
    expect(AW.pendingToolUse([call('a', 'Read'), answer('a')].join('\n'))).toBeNull();
    // A first line cut in half by the tail is skipped, not an error.
    expect(AW.pendingToolUse(`{"type":"assis\n${call('c', 'Bash')}`)).toEqual({ id: 'c', tool: 'Bash' });
    expect(AW.pendingToolUse('')).toBeNull();
  });

  it('the subagent folder sits next to the main transcript', () => {
    expect(AW.subagentDir(path.join('x', 'sess.jsonl'))).toBe(path.join('x', 'sess', 'subagents'));
    expect(AW.subagentDir(undefined)).toBeNull();
  });

  it('merge drops waits older than a day and keeps the rest', () => {
    const now = Date.parse('2026-11-08T12:00:00Z');
    const out = AW.merge(
      { old: { at: '2026-11-07T11:00:00Z', tool: 'Bash' }, keep: { at: '2026-11-08T11:00:00Z', tool: 'Read' } },
      [{ agent_id: 'new', tool: 'Write' }],
      now,
    );
    expect(Object.keys(out).sort()).toEqual(['keep', 'new']);
    expect(out.new).toEqual({ at: '2026-11-08T12:00:00.000Z', tool: 'Write' });
  });

  it('a wait counts until the transcript is written after it, and only for an agent of a known task', () => {
    const at = '2026-11-08T12:00:00.000Z';
    const t = Date.parse(at);
    const waits = { ag1: { at, tool: 'Write' }, ag2: { at, tool: 'Bash' }, stray: { at, tool: 'Read' } };
    const agentTask = new Map([
      ['ag1', 'A-1'],
      ['ag2', 'B-1'],
    ]);
    const mtime: Record<string, number> = { ag1: t - 6000, ag2: t + 60_000 };
    const rows = AW.waitingTasks(waits, { agentTask, mtimeOf: (a: string) => mtime[a] ?? null, now: t + 120_000 });
    expect(rows).toEqual([{ id: 'A-1', tool: 'Write', since: at }]);
    // A day later the wait is no longer news.
    expect(AW.waitingTasks(waits, { agentTask, mtimeOf: () => t, now: t + AW.MAX_AGE_MS })).toEqual([]);
  });

  // Live run 2026-11-10: the start row in the time log had the agent id as track (the transcript was not on disk when
  // the agent started), so the time log alone tied the waiting agent to no task and the card never showed.
  it('an agent the time log does not tie to a task is tied by the mission at the start of its transcript', () => {
    const at = '2026-11-08T12:00:00.000Z';
    const t = Date.parse(at);
    const heads: Record<string, string> = {
      ag1: line({ type: 'user', message: { content: 'You are track LIVE-2. Use the Write tool.' } }),
      ag2: line({ type: 'user', message: { content: 'Read the mission in C:/s/prompt-B-1.md and do it.' } }),
      ag3: line({ type: 'user', message: { content: 'You are track Z-9.' } }),
    };
    const taskOf = (a: string) => AW.missionTask(heads[a] ?? '', ['LIVE-2', 'B-1'], TC);
    const waits = { ag1: { at, tool: 'Write' }, ag2: { at, tool: 'Bash' }, ag3: { at, tool: 'Read' } };
    const rows = AW.waitingTasks(waits, { agentTask: new Map(), taskOf, mtimeOf: () => t, now: t + 60_000 });
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['B-1', 'LIVE-2']);
    // The time log wins when it has the task.
    const tied = AW.waitingTasks({ ag1: waits.ag1 }, { agentTask: new Map([['ag1', 'B-1']]), taskOf, mtimeOf: () => t, now: t + 60_000 });
    expect(tied.map((r: { id: string }) => r.id)).toEqual(['B-1']);
  });

  it('pendingToolUse clears stale open calls on later text turns, turn_duration, and ignores SubagentHandback', () => {
    const textTurn = line({ type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'Done.' }] } });
    const turnDone = line({ type: 'system', subtype: 'turn_duration', durationMs: 1200 });
    const handback = line({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'hb', name: 'SubagentHandback', input: { message: 'Report' } }] },
    });
    expect(AW.pendingToolUse([call('a', 'Bash'), textTurn].join('\n'))).toBeNull();
    expect(AW.pendingToolUse([call('a', 'Bash'), turnDone].join('\n'))).toBeNull();
    expect(AW.pendingToolUse([call('a', 'Bash'), handback].join('\n'))).toBeNull();
    expect(AW.pendingToolUse(handback)).toBeNull();
    // Same streamed messageId with tool_use followed by text stays open.
    const sameMsgTool = line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: {} }] } });
    const sameMsgText = line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Writing...' }] } });
    expect(AW.pendingToolUse([sameMsgTool, sameMsgText].join('\n'))).toEqual({ id: 't1', tool: 'Write' });
  });

  it('waitingAgents ignores stale subagent transcripts older than MAX_IDLE_MS', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-approval-idle-'));
    temporary.push(dir);
    const fresh = path.join(dir, 'agent-fresh.jsonl');
    const stale = path.join(dir, 'agent-stale.jsonl');
    fs.writeFileSync(fresh, call('1', 'Write') + '\n');
    fs.writeFileSync(stale, call('2', 'Bash') + '\n');
    const now = Date.now();
    const oldSec = (now - AW.MAX_IDLE_MS - 60_000) / 1000;
    fs.utimesSync(stale, oldSec, oldSec);
    expect(AW.waitingAgents(dir, { now })).toEqual([{ agent_id: 'fresh', tool: 'Write', call: '1', ms: expect.any(Number) }]);
  });

  it('merge preserves the original timestamp when the same agent and call stay open', () => {
    const firstAt = '2026-11-08T11:00:00.000Z';
    const now = Date.parse('2026-11-08T12:00:00.000Z');
    const out = AW.merge({ ag1: { at: firstAt, tool: 'Bash', call: 'c1' } }, [{ agent_id: 'ag1', tool: 'Bash', call: 'c1' }], now);
    expect(out.ag1).toEqual({ at: firstAt, tool: 'Bash', call: 'c1' });
    const changed = AW.merge({ ag1: { at: firstAt, tool: 'Bash', call: 'c1' } }, [{ agent_id: 'ag1', tool: 'Write', call: 'c2' }], now);
    expect(changed.ag1).toEqual({ at: '2026-11-08T12:00:00.000Z', tool: 'Write', call: 'c2' });
  });

  it('waitingTasks drops finished agents (done row in time log) unless resumed afterward', () => {
    const doneMs = Date.parse('2026-11-08T12:05:00.000Z');
    const laterWaitAt = '2026-11-08T12:20:00.000Z';
    const agentTask = new Map([
      ['finished', 'A-1'],
      ['resumed', 'B-1'],
      ['reviewer', 'A-1'],
    ]);
    const waits = {
      finished: { at: laterWaitAt, tool: 'Bash' },
      resumed: { at: laterWaitAt, tool: 'Write' },
      reviewer: { at: laterWaitAt, tool: 'Read' },
    };
    const endedAt = new Map([
      ['finished', doneMs],
      ['resumed', doneMs],
    ]);
    const mtime: Record<string, number> = {
      finished: doneMs, // never wrote again after done
      resumed: Date.parse('2026-11-08T12:19:55.000Z'), // resumed and wrote after done
      reviewer: Date.parse('2026-11-08T12:19:55.000Z'), // active reviewer with no done row
    };
    const rows = AW.waitingTasks(waits, {
      agentTask,
      endedAt,
      mtimeOf: (a: string) => mtime[a] ?? null,
      now: Date.parse('2026-11-08T12:21:00.000Z'),
    });
    expect(rows).toEqual([
      { id: 'A-1', tool: 'Read', since: laterWaitAt },
      { id: 'B-1', tool: 'Write', since: laterWaitAt },
    ]);
  });

  it('readHead gives the start of a file, and empty text for a missing one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-approval-head-'));
    temporary.push(dir);
    const f = path.join(dir, 'a.jsonl');
    fs.writeFileSync(f, 'abcdef');
    expect(AW.readHead(f, 3)).toBe('abc');
    expect(AW.readHead(path.join(dir, 'none.jsonl'))).toBe('');
  });
});

describe('the hook saves the waiting agent', () => {
  function project() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-approval-'));
    temporary.push(folder);
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
    const env = { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder } as NodeJS.ProcessEnv;
    const transcript = path.join(folder, 'transcripts', 'sess.jsonl');
    const sub = path.join(folder, 'transcripts', 'sess', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(transcript, '');
    const hook = (input: unknown) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env, cwd: folder });
    const saved = () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(folder, AW.FILE), 'utf8'));
      } catch {
        return null;
      }
    };
    return { folder, transcript, sub, hook, saved };
  }
  const prompt = (transcript: string, type = 'permission_prompt') => ({
    hook_event_name: 'Notification',
    notification_type: type,
    message: 'Claude needs your permission to use Write',
    session_id: 'sess',
    transcript_path: transcript,
  });

  it('a permission prompt saves the agent whose call has no result, with the tool and no prompt text', () => {
    const p = project();
    fs.writeFileSync(path.join(p.sub, 'agent-aaa.jsonl'), [call('1', 'Read'), answer('1'), call('2', 'Write')].join('\n') + '\n');
    fs.writeFileSync(path.join(p.sub, 'agent-bbb.jsonl'), [call('3', 'Read'), answer('3')].join('\n') + '\n');
    const r = p.hook(prompt(p.transcript));
    expect(r.status).toBe(0);
    const s = p.saved();
    expect(Object.keys(s)).toEqual(['aaa']);
    expect(s.aaa.tool).toBe('Write');
    expect(JSON.stringify(s)).not.toContain('permission');
  });

  it('another notification, or a prompt in the main session itself, saves nothing', () => {
    const p = project();
    fs.writeFileSync(path.join(p.sub, 'agent-aaa.jsonl'), call('2', 'Write') + '\n');
    expect(p.hook(prompt(p.transcript, 'idle_prompt')).status).toBe(0);
    expect(p.saved()).toBeNull();
    fs.writeFileSync(path.join(p.sub, 'agent-aaa.jsonl'), [call('2', 'Write'), answer('2')].join('\n') + '\n');
    expect(p.hook(prompt(p.transcript)).status).toBe(0);
    expect(p.saved()).toBeNull();
  });

  it('when the main session transcript itself has a fresh pending tool call, older subagent calls are not blamed', () => {
    const p = project();
    fs.writeFileSync(p.transcript, call('m1', 'Bash') + '\n');
    const sub = path.join(p.sub, 'agent-aaa.jsonl');
    fs.writeFileSync(sub, call('s1', 'Write') + '\n');
    // The subagent's call was written before the main session's (GitHub #6 review: a later one may be the prompt).
    const older = (Date.now() - 60_000) / 1000;
    fs.utimesSync(sub, older, older);
    expect(p.hook(prompt(p.transcript)).status).toBe(0);
    expect(p.saved()).toBeNull();
  });

  it('unreadable input fails open', () => {
    const p = project();
    const r = spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8', env: { ...process.env, QUEUE_FOLDER: p.folder, QUEUE_ROOT: p.folder, QUEUE_CONFIG: path.join(p.folder, 'queue.config.json') } });
    expect(r.status).toBe(0);
  });
});

describe('the board and the decision overview', () => {
  const base = { domain: 'dom', class: 'K', value: 5, content_min: 30, depends_on: [], waiting_on: [] };
  const queue = {
    created: '2026-01-01T00:00:00.000Z',
    limits: {},
    resolved: [],
    tasks: [{ ...base, id: 'RUN', title: 'Running', status: 'running', mission: 'Run it.', owned_files: ['r.txt'], started: new Date().toISOString(), branch: 'queue/RUN' }],
  };

  it('a task whose agent waits on an approval is in "Waiting on you" with its own card', () => {
    const since = new Date().toISOString();
    const b = T.board(queue, { approval: [{ id: 'RUN', tool: 'Write', since }] });
    const h = b.inbox.stuck.find((x: { id: string }) => x.id === 'RUN');
    expect(h?.awaiting_approval).toEqual({ tool: 'Write', since });
    const items = DEC.decisions(b.inbox, queue);
    const item = items.find((x: { id: string }) => x.id === 'RUN');
    expect(item?.kind).toBe('stuck-approval');
    expect(item?.context.join(' ')).toContain('approve a Write call');
  });

  it('without a wait the young running task is not in the list', () => {
    const b = T.board(queue, {});
    expect(b.inbox.stuck.find((x: { id: string }) => x.id === 'RUN')).toBeUndefined();
  });
});

describe('CLIENT-SIGNIN-1 and SWEEP-APPROVAL-1: a quiet track that waits for an approval', () => {
  const HOUR = 3_600_000;
  const started = Date.now() - 4 * HOUR;
  const at = Date.now() - 3 * HOUR;
  const iso = (ms: number) => new Date(ms).toISOString();
  const plain = /^SILENT A: no sign of life for .+ \(limit \d+ min\)\. Next: \S+ explain A, then \S+ resume A --reason context \(or \S+ set A waiting\)$/;

  /** A running task A, quiet since `started`, with its worktree, time log and transcript on disk. `stuck`: the sweep's settings. */
  function quietProject(stuck: object) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-approval-pulse-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const wt = path.join(folder, 'wt-A');
    copyRepoWithWorktree(repo, wt, { branch: 'main', extraBranch: { name: 'queue/A', files: { 'a.txt': 'a\n' }, message: 'work' } });
    // The newest commit is a sign of life too, so it gets the old time.
    const dated = spawnSync('git', ['-C', wt, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'commit', '-q', '--amend', '--no-edit', '--date', iso(started)], {
      encoding: 'utf8', env: cleanGitEnv({ GIT_COMMITTER_DATE: iso(started) }), windowsHide: true,
    });
    expect(dated.status, dated.stderr).toBe(0);
    const transcripts = path.join(folder, 'transcripts');
    const timeLog = path.join(folder, 'times.jsonl');
    fs.mkdirSync(path.join(transcripts, 'sess', 'subagents'), { recursive: true });
    /** An agent's start row and its transcript, last written at `wrote`. */
    const agent = (id: string, start: number, wrote: number, { track = 'A', type = 'track', rows = [call('w1', 'Write')] } = {}) => {
      fs.appendFileSync(timeLog, `${line({ time: iso(start), event: 'start', agent_id: id, track, agent_type: type })}\n`);
      fs.writeFileSync(path.join(transcripts, 'sess', 'subagents', `agent-${id}.jsonl`), `${rows.join('\n')}\n`);
      touch(id, wrote);
    };
    const old = (p: string, ms: number) => fs.utimesSync(p, ms / 1000, ms / 1000);
    const touch = (id: string, wrote: number) => old(path.join(transcripts, 'sess', 'subagents', `agent-${id}.jsonl`), wrote);
    const queueFile = path.join(folder, 'queue.json');
    fs.writeFileSync(
      queueFile,
      line({
        created: iso(started), limits: {}, next_migr: 3600, resolved: [],
        tasks: [{ id: 'A', title: 'Task A', domain: 'dom-a', class: 'K', status: 'running', branch: 'queue/A', started: iso(started), value: 5, content_min: 60, depends_on: [], waiting_on: [], owned_files: ['a.txt'] }],
      }),
    );
    // A snapshot would list the processes here.
    fs.writeFileSync(path.join(folder, 'queue.config.json'), line({ baseBranch: 'main', stuck, silentSnapshot: { enabled: false } }));
    const env = {
      ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: path.join(folder, 'queue.config.json'), QUEUE_ROOT: folder, QUEUE_GIT: repo,
      QUEUE_TIME_LOG: timeLog, QUEUE_TRANSCRIPTS: transcripts,
    };
    const run = (...args: string[]) => {
      // Everything lastActivity looks at is old: the files of the worktree too.
      for (const f of fs.readdirSync(wt)) old(path.join(wt, f), started);
      old(wt, started);
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args, '--scratchpad', folder], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
      return r.stdout + r.stderr;
    };
    const silentIn = (out: string) => out.split('\n').find((l) => l.startsWith('SILENT A:'))?.trim();
    return {
      agent, touch, run, silentIn,
      pulse: () => run('pulse-check', '--session', 'test'),
      /** The hook's saved wait of agentA, from `at`. */
      wait: () => fs.writeFileSync(path.join(folder, AW.FILE), line({ agentA: { at: iso(at), tool: 'Write', call: 'w1' } })),
      task: () => JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks[0],
    };
  }
  /** The SILENT line of a pulse. */
  const silent = (p: ReturnType<typeof quietProject>) => {
    const out = p.pulse();
    const found = p.silentIn(out);
    expect(found, out).toBeDefined();
    return String(found);
  };

  // e2e-ok: the line as the real pulse-check prints it, with the track's worktree, time log and transcript on disk
  it('names the tool and the wait; without a wait, and with a stale one, the line is as before', () => {
    const p = quietProject({ silent: false }); // the sweep would resume a silent track
    p.agent('agentA', started, started);
    expect(silent(p)).toMatch(plain);
    p.wait();
    const clock = `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`;
    p.touch('agentA', at - 6000);
    const waits = silent(p);
    expect(waits).toMatch(new RegExp(`^SILENT A: .*it waits for the owner to approve a Write call, since ${clock} \\(3 h \\d+ min ago\\)`));
    expect(waits).not.toMatch(/explain|resume|set A waiting/);
    // The agent moved on after the prompt, and is quiet for another reason.
    p.touch('agentA', at + HOUR);
    expect(silent(p)).toMatch(plain);
  }, 120_000);

  // e2e-ok: the real sweep of pulse-check and the real waiter, which each read the wait from disk
  it('the sweep (stuck.silent on, a scratchpad) and the event pulse leave a waiting track alone; a stale wait is resumed', () => {
    const p = quietProject({ silent: true });
    p.agent('agentA', started, at - 6000);
    p.wait();
    const before = p.task();
    expect(silent(p)).toMatch(/it waits for the owner to approve a Write call/);
    expect(p.task()).toEqual(before);
    const woke = p.run('wait', '--pulse', '--check-min', '0.01', '--timeout', '0.01');
    expect(p.silentIn(woke), woke).toMatch(/it waits for the owner to approve a Write call, since .* start no new agent for it$/);
    expect(p.task()).toEqual(before);

    p.touch('agentA', at + HOUR);
    const out = p.pulse();
    expect(p.silentIn(out), out).toBeUndefined();
    expect(p.task().resumed, out).toHaveLength(1);
  }, 120_000);

  // e2e-ok: the lines as the real `orchestrator pulse` prints them, with the wait read from disk
  it('orchestrator pulse gives a waiting track no resume advice; a stale wait gets the general text (CLIENT-RESTS-1)', () => {
    const p = quietProject({ silent: false });
    p.agent('agentA', started, at - 6000);
    p.wait();
    const pulse = () => p.run('orchestrator', 'pulse', '--session', 'test');
    const out = pulse();
    expect(p.silentIn(out), out).toMatch(/it waits for the owner to approve a Write call, since .* start no new agent for it$/);
    expect(out).not.toMatch(/^SILENT \(|resume (A|<id>)/m);
    p.touch('agentA', at + HOUR);
    const stale = pulse();
    expect(p.silentIn(stale), stale).toBeUndefined();
    expect(stale).toMatch(/^SILENT \(1\): .*resume <id> --reason context/m);
  }, 120_000);

  // e2e-ok: the time log and the transcripts of both agents are read from disk by the real pulse-check
  it('an unanswered prompt of a stopped first agent does not count once a later agent has started on the task', () => {
    // The second row lacks the task, as a start row written before the transcript exists does: the mission names it.
    for (const track of ['A', 'agentB']) {
      const p = quietProject({ silent: false });
      p.agent('agentA', started, at - 6000);
      p.wait();
      p.agent('agentR', at + HOUR / 2, at + HOUR / 2, { type: 'ravenseat:reviewer-security' }); // a reviewer replaces nobody
      expect(silent(p)).toMatch(/it waits for the owner to approve a Write call/);
      p.agent('agentB', at + HOUR, at + HOUR, { track, rows: [line({ type: 'user', message: { content: 'You are track A.' } })] });
      expect(silent(p), track).toMatch(plain);
    }
  }, 120_000);
});

describe('CLIENT-SIGNIN-1: doctor asks the clients in use if they are signed in', () => {
  // e2e-ok: the rows of the real doctor command; the clients are stand-ins that come first on PATH, so no real one runs
  it('signed in, and not signed in with the command, and nothing a client answered is printed or saved', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-signin-doctor-'));
    temporary.push(folder);
    const person = 'fake-person@example.invalid';
    const bin = path.join(folder, 'bin');
    fs.mkdirSync(bin);
    /** A client program: on Windows what an npm install puts there, elsewhere one file node runs. */
    const standIn = (name: string, script: string, body: string) => {
      const js = path.join(bin, 'node_modules', ...script.split('/'));
      fs.mkdirSync(path.dirname(js), { recursive: true });
      fs.writeFileSync(js, body);
      fs.writeFileSync(path.join(bin, `${name}.cmd`), '');
      fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\n${body}`, { mode: 0o755 });
    };
    standIn('claude', '@anthropic-ai/claude-code/cli.js', `console.log(JSON.stringify({ loggedIn: true, email: '${person}' }));\n`);
    standIn('codex', '@openai/codex/bin/codex.js', `console.error('Not logged in, was ${person}');\nprocess.exitCode = 1;\n`);
    fs.writeFileSync(path.join(folder, 'queue.config.json'), '{}');
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      line({ created: iso0, limits: {}, resolved: [], tasks: [{ id: 'A', title: 'A', domain: 'd', class: 'K', status: 'waiting', client: 'codex', value: 5, content_min: 5, depends_on: [], waiting_on: [], owned_files: ['a.txt'] }] }),
    );
    const env: NodeJS.ProcessEnv = { ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: path.join(folder, 'queue.config.json'), QUEUE_ROOT: folder, QUEUE_DOCTOR_CHECKS: 'sign-in' };
    for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY']) delete env[k];
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    env[key] = `${bin}${path.delimiter}${env[key]}`;
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), 'doctor', '--all'], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^OK +sign-in +Claude Code is signed in$/m);
    expect(r.stdout).toMatch(/^WARN +sign-in +Codex is not signed in.*\n +fix: .*: codex login$/m);
    expect(r.stdout + r.stderr).not.toContain(person);
    fs.rmSync(bin, { recursive: true, force: true });
    for (const f of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) if (f.isFile()) expect(fs.readFileSync(path.join(f.parentPath, f.name), 'utf8'), f.name).not.toContain(person);
  }, 60_000);
});
