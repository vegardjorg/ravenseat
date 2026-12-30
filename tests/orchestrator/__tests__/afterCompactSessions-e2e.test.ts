// =============================================================
// afterCompactSessions-e2e.test.ts (TOKEN-17): one smoke test with the hooks as their own processes against a temporary
// queue. Two Claude Code sessions share the data folder; the bound orchestrator (s1) is compacted twice. Each compaction
// gives s1 the active tasks and the next decision in the after-compact text, acknowledges that reminder under the
// session key hook-context.mjs uses (so the next unchanged turn does not repeat it), and forgets only s1's quiet
// records, so s2 is not reminded again. The pure parts are unit tested in
// tests/orchestrator/lib/__tests__/afterCompactBudget.test.ts.
//
// CLEAR-WINDOW-1 (second smoke, its own data folder): a push of the base branch by the bound orchestrator with a session
// log over 150 MB and an empty queue ends with the line that offers /clear (CLEAR-WINDOW-2: a systemMessage the owner
// sees; `git -C <path> push` records too); the fresh session after /clear gets the clear resume text and orchestrator.json
// names it; outside the window a clear gets nothing. The pure parts are unit
// tested in tests/orchestrator/lib/__tests__/clearWindow.test.ts.
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, cleanEnvNoGit } from './helpers/runNode';
import { project, registerTempCleanup, SCRIPTS, task } from './helpers/queueAttemptProject';
import { seedQueue } from './helpers/seedQueue';

registerTempCleanup();

const ORCH = path.resolve(__dirname, '../../../plugin/scripts/orchestrator');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'token17-sessions-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const env = (dir = folder) =>
  cleanEnv({
    QUEUE_FOLDER: dir,
    QUEUE_GIT: dir,
    QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'),
    RAVENSEAT_CLAUDE_DIR: path.join(dir, 'claude'),
    RAVENSEAT_MANAGED_CLAUDE_MD: '',
    RAVENSEAT_INSTRUCTIONS_TOP: dir,
    CONTEXT_BLOCK_OTHERS: '',
    COST_GUARD_BY: '1',
  });

function run(file: string, args: string[], input?: string, dir = folder, extra: Record<string, string> = {}): string {
  return execFileSync(process.execPath, [path.join(ORCH, file), ...args], {
    env: { ...env(dir), ...extra },
    encoding: 'utf8',
    input,
    stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    timeout: 60_000,
  });
}

let nr = 0;
/** A small transcript; with `call`, an orchestrator pulse call (binds the session to the cursor); `bytes` pads it. */
function transcript(call: boolean, compactions = 0, bytes = 0): string {
  const at = new Date().toISOString();
  const lines = [
    ...Array.from({ length: compactions }, () => ({ type: 'system', subtype: 'compact_boundary', timestamp: at })),
    ...(call
      ? [{ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'node scripts/orchestrator/queue.mjs orchestrator pulse' } }] } }]
      : []),
    { type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, cache_read_input_tokens: 999 } } },
  ];
  const file = path.join(folder, `t-${nr++}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  if (bytes) fs.truncateSync(file, bytes);
  return file;
}

/** The additionalContext of a hook-context.mjs turn, '' when the hook is silent. */
function turn(session: string, call = false): string {
  const out = run('hook-context.mjs', [], JSON.stringify({ session_id: session, transcript_path: transcript(call), prompt: 'hello', cwd: folder }));
  return out ? (JSON.parse(out).hookSpecificOutput?.additionalContext ?? '') : '';
}

/** The additionalContext after a compaction of `session`. */
function compact(session: string, compactions: number): string {
  const out = run('hook-after-compact.mjs', [], JSON.stringify({ session_id: session, source: 'compact', transcript_path: transcript(true, compactions), cwd: folder }));
  return out ? (JSON.parse(out).hookSpecificOutput?.additionalContext ?? '') : '';
}

describe('after-compact reminders per session (TOKEN-17)', () => {
  it('two sessions, two compactions: s1 gets the core and is not repeated next turn; s2 keeps its quiet record', () => {
    const NOW = Date.now();
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          { id: 'T1', title: 'T1', domain: 'client', class: 'K', status: 'waiting', mission: 'x', waiting_on: ['Q-1'] },
          { id: 'R1', title: 'Running one', domain: 'client', class: 'K', status: 'running', mission: 'x' },
        ],
        question: { 'Q-1': { text: 'Pick?', recommendation: 'Option A', added_at: new Date(NOW - 60_000).toISOString() } },
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue A']);
    expect(turn('s1', true)).toMatch(/1 waiting on you: Q-1/); // binds s1, first reminder
    expect(turn('s2')).toMatch(/1 waiting on you: Q-1/);
    expect(turn('s2')).not.toMatch(/waiting on you/); // quiet on the same set
    for (const n of [1, 2]) {
      const ctx = compact('s1', n);
      expect(ctx).toMatch(/^\[hook-after-compact\]/);
      expect(ctx).toContain('Next decision: 1 waiting on you: Q-1, I recommend "as recommended", or answer by id\n  - Q-1: Recommend: Option A');
      expect(ctx).toContain('Active tasks (1): R1 (running) Running one');
      expect(ctx.length).toBeLessThanOrEqual(9_500);
      // COMPACT-INJECT-1: the track file lines never reach the orchestrator's text.
      expect(ctx).not.toMatch(/Owned files \(|Edited on the branch|readHint guard/);
      // The reminder that fitted counts as given under the hook's key: the next unchanged turn of s1 does not repeat it.
      expect(turn('s1')).not.toMatch(/waiting on you/);
      // s2's record survived s1's compaction: no new reminder for s2.
      expect(turn('s2')).not.toMatch(/waiting on you/);
    }
  }, 120_000);
});

describe('the clear window after a push (CLEAR-WINDOW-1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-window-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const STATE = path.join(dir, 'clear-window.json');
  const ctx = (out: string): string => (out ? (JSON.parse(out).hookSpecificOutput?.additionalContext ?? '') : '');
  const hook = (payload: object, extra: Record<string, string> = {}) =>
    ctx(run('hook-after-compact.mjs', [], JSON.stringify({ cwd: dir, ...payload }), dir, extra));
  const queue = (status: string) =>
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({
        tasks: [{ id: 'T1', title: 'T1', domain: 'client', class: 'K', status, mission: 'x' }],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );
  const shell = (session: string, file: string, command: string, stderr: string) =>
    hook({ hook_event_name: 'PostToolUse', session_id: session, transcript_path: file, tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr } });
  const push = (session: string, file: string) => shell(session, file, 'git push origin main', 'To example:o/r.git\n   1a2b3c4..5d6e7f8  main -> main\n');
  const start = (session: string, source: string, file: string, over: object = {}, extra: Record<string, string> = {}) =>
    hook({ hook_event_name: 'SessionStart', session_id: session, source, transcript_path: file, ...over }, extra);

  it('offers /clear over 150 MB with an empty queue, and the clear resumes like a compaction', () => {
    queue('done');
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue B'], undefined, dir);
    run('hook-context.mjs', [], JSON.stringify({ session_id: 's1', transcript_path: transcript(true), prompt: 'hello', cwd: dir }), dir);
    // Only stat reads its size on a push (hook-after-compact.mjs afterPush): the 151 MB are a size, never read.
    const big = transcript(true, 0, 151 * 1024 * 1024);

    // Work active (the hook reads the live queue.json): no line, even over 150 MB.
    queue('running');
    expect(push('s1', big)).toBe('');
    queue('done');
    // TEST-SPEED-CLEAN-1: a small log, a shell call that is no push and `git -C <path> push` are each one
    // hook process less here; they are unit tested on the same decision (lib/contextGuard.js afterPushClearWindow and
    // lib/clearWindow.js offerClear, workCounts) in tests/orchestrator/lib/__tests__/clearWindow.test.ts.
    // CLEAR-WINDOW-3 (L2): an env-prefixed and a path-qualified git push record the window too (the match is in the hook).
    for (const command of ['GIT_DIR=.git git push origin main', '/usr/bin/git push origin main']) {
      fs.rmSync(STATE, { force: true });
      expect(shell('s1', transcript(true), command, 'To example:o/r.git\n   1a2b3c4..5d6e7f8  main -> main\n')).toBe('');
      expect(JSON.parse(fs.readFileSync(STATE, 'utf8'))).toMatchObject({ session: 's1', usedAt: null });
    }

    const OFFER =
      'Clear window: the session log is 151 MB and the queue is empty; type /clear now if you want a fresh context. The queue resumes from handover.json.';
    // The offer reaches the owner as a visible line (systemMessage), and the model sees the same line.
    const raw = run(
      'hook-after-compact.mjs',
      [],
      JSON.stringify({ cwd: dir, hook_event_name: 'PostToolUse', session_id: 's1', transcript_path: big, tool_name: 'Bash', tool_input: { command: 'git push origin main' }, tool_response: { stdout: '', stderr: 'To example:o/r.git\n   1a2b3c4..5d6e7f8  main -> main\n' } }),
      dir,
    );
    expect(JSON.parse(raw).systemMessage).toBe(OFFER);
    expect(ctx(raw)).toBe(OFFER);
    // A foreign session (another cwd) and a track session (RAVENSEAT_TASK_ID) that clear get nothing and leave the
    // window unused.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-window-other-'));
    expect(start('sx', 'clear', transcript(false), { cwd: other })).toBe('');
    fs.rmSync(other, { recursive: true, force: true });
    expect(start('st', 'clear', transcript(false), {}, { RAVENSEAT_TASK_ID: 'T1' })).toBe('');
    expect(JSON.parse(fs.readFileSync(STATE, 'utf8')).usedAt).toBeNull();

    // CLEAR-WINDOW-3: a /clear in a second main session (its SessionEnd names s9, not the holder s1) inside the window
    // prints the hint and changes nothing: orchestrator.json and the window stay as they were.
    const CURSOR = path.join(dir, 'orchestrator.json');
    const cursorBefore = fs.readFileSync(CURSOR, 'utf8');
    const end = (session: string, reason = 'clear') => hook({ hook_event_name: 'SessionEnd', session_id: session, reason, transcript_path: transcript(false) });
    expect(end('s9')).toBe('');
    const hintRaw = run('hook-after-compact.mjs', [], JSON.stringify({ cwd: dir, hook_event_name: 'SessionStart', session_id: 's9b', source: 'clear', transcript_path: transcript(false) }), dir);
    expect(JSON.parse(hintRaw).systemMessage).toMatch(/orchestrator role is held by session s1, .*nothing was changed.*orchestrator pulse/);
    expect(ctx(hintRaw)).not.toContain('RESUME NOW');
    expect(fs.readFileSync(CURSOR, 'utf8')).toBe(cursorBefore);
    expect(JSON.parse(fs.readFileSync(STATE, 'utf8')).usedAt).toBeNull();
    // A logout (SessionEnd without reason clear) of the holder records nothing, so a clear after it still gets the hint.
    end('s1', 'logout');
    expect(start('s9c', 'clear', transcript(false))).toMatch(/held by session s1/);
    expect(fs.readFileSync(CURSOR, 'utf8')).toBe(cursorBefore);

    // The holder's own /clear: SessionEnd(clear) names s1, then the fresh session continues as before.
    expect(end('s1')).toBe('');
    // The fresh session after /clear (a new id, an empty log) gets the clear-specific resume text, and the cursor
    // (orchestrator.json) names it at once (CLEAR-WINDOW-2).
    const cleared = start('s2', 'clear', transcript(false));
    expect(cleared).toMatch(/^\[hook-after-compact\] The owner cleared the context with \/clear/);
    expect(cleared).not.toMatch(/has been compacted|continues by itself/);
    expect(cleared).toContain('RESUME NOW');
    // M2: the state taken at the clear (hook clearRestore), not the pushing session's PreCompact snapshot.
    expect(cleared).toContain('State at the clear');
    expect(cleared).not.toContain('Snapshot before the compaction');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'orchestrator.json'), 'utf8')).session_id).toBe('s2');
    // Used once: a second clear right after gets nothing.
    expect(start('s2b', 'clear', transcript(false))).toBe('');

    // Outside the window (the push over 1 h ago, no offer): a clear gets nothing; a startup never does.
    const rec = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    expect(rec.usedAt).toEqual(expect.any(Number));
    fs.writeFileSync(STATE, JSON.stringify({ ...rec, usedAt: null, offeredAt: null, pushAt: Date.now() - 2 * 3_600_000 }));
    expect(start('s3', 'clear', transcript(false))).toBe('');
    expect(start('s4', 'startup', transcript(false))).toBe('');

    // WEEKEND-REVIEW-1: the holder's own /clear with an idle queue and no open window resumes too, and its text does
    // not claim a push.
    expect(end('s2')).toBe('');
    const idle = start('s5', 'clear', transcript(false));
    expect(idle).toMatch(/^\[hook-after-compact\] The owner cleared the context with \/clear while the queue was idle; /);
    expect(idle).not.toContain('after a push');
    expect(idle).toContain('RESUME NOW');
  }, 120_000);
});

// COMPACT-ROW-1 (third smoke, its own data folder): a track subagent shares the orchestrator's session_id; its
// SessionStart(compact) carries an agent_id and writes no scope:"session" compaction row (nor the session cost row), so
// the orchestrator's compaction rate is not inflated (COMPACT-PAIR-1, 17.12: 75 session rows from 48 real compactions).
// A main session (no agent_id) keeps its row.
describe('the session compaction row is a main session row only (COMPACT-ROW-1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-row-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const times = path.join(dir, 'times.jsonl');
  const compactOf = (payload: object) =>
    run('hook-after-compact.mjs', [], JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: transcript(false), cwd: dir, ...payload }), dir);
  const sessionRows = () =>
    (fs.existsSync(times) ? fs.readFileSync(times, 'utf8').split('\n').filter(Boolean) : [])
      .map((l) => JSON.parse(l))
      .filter((r) => r.event === 'compact' && r.scope === 'session');

  it('a track compaction (agent_id, the orchestrator session id) writes no session row; a main-session compaction keeps its row', () => {
    // autonomi-RV15: the session cost row too. The status line has saved a reading, so a row would be written.
    fs.writeFileSync(path.join(dir, 'session-cost.json'), JSON.stringify({ sessions: { 's-orch': { session_id: 's-orch', usd: 1.5, time: new Date().toISOString() } } }));
    const costRows = () => (fs.existsSync(times) ? fs.readFileSync(times, 'utf8').split('\n').filter(Boolean) : []).map((l) => JSON.parse(l)).filter((r) => r.event === 'session');
    compactOf({ session_id: 's-orch', agent_id: 'a-track-1', agent_type: 'track' });
    expect(sessionRows()).toEqual([]);
    expect(costRows()).toEqual([]);
    compactOf({ session_id: 's-orch' });
    expect(costRows()).toEqual([expect.objectContaining({ session_id: 's-orch', usd: 1.5, trigger: 'compact' })]);
    const rows = sessionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: 'session', session_id: 's-orch' });
  }, 120_000);
});

// BIND-KEEP-1 (its own data folder), the order of 26.12: the orchestrator is idle for over 2 h, its next queue command
// updates the expired marker (which drops the session id), and the compaction comes before any message. The compaction
// binds the session again from its own transcript. A session another one replaced, and a subagent, never get the role.
describe('the orchestrator keeps its role after a long pause and a compaction (BIND-KEEP-1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bind-keep-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const CURSOR = path.join(dir, 'orchestrator.json');
  const marker = () => JSON.parse(fs.readFileSync(CURSOR, 'utf8'));
  const compacted = (session: string, file: string, over: object = {}): string => {
    const out = run('hook-after-compact.mjs', [], JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: session, transcript_path: file, cwd: dir, ...over }), dir);
    return out ? (JSON.parse(out).hookSpecificOutput?.additionalContext ?? '') : '';
  };

  it('an expired marker, a queue command and a compaction before any message: the full resume text; not for a subagent or a replaced session', () => {
    const old = Date.now() - 3 * 3_600_000;
    seedQueue(dir);
    fs.writeFileSync(CURSOR, JSON.stringify({ session: 'queue A', updated: new Date(old).toISOString(), event: 'receive T1', session_id: 's1', session_id_time: old }));
    const s1 = transcript(true); // the tool call is written before the command runs
    run('queue.mjs', ['orchestrator', 'pulse'], undefined, dir);
    expect(marker().session_id).toBeUndefined(); // the command dropped the id of the expired marker

    // A subagent shares the session id and the transcript, and takes nothing.
    expect(compacted('s1', s1, { agent_id: 'a-track-1', agent_type: 'track' })).not.toContain('RESUME NOW');
    expect(marker().session_id).toBeUndefined();

    const text = compacted('s1', s1);
    expect(text).toMatch(/^\[hook-after-compact\]/);
    expect(text).toContain('RESUME NOW');
    expect(marker()).toMatchObject({ session: 'queue A', session_id: 's1' });

    // Another session takes the marker under its own name; s1 compacts before that session gets its next message.
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue B'], undefined, dir);
    const taken = fs.readFileSync(CURSOR, 'utf8');
    expect(compacted('s1', s1)).not.toContain('RESUME NOW');
    expect(fs.readFileSync(CURSOR, 'utf8')).toBe(taken);
  }, 120_000);
});

// COMPACT-INJECT-1 (fourth smoke, its own data folder and a temporary git repo): a track compaction (RAVENSEAT_TASK_ID,
// an agent id) gets every owned file, the files edited on the branch since head_start (40 shown, then "N more"), the
// mission and handover.md paths and the re-read rule; a base git cannot read leaves the owned list and still injects.
describe('the track injection after a compaction (COMPACT-INJECT-1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-inject-'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-inject-repo-'));
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
      env: cleanEnvNoGit(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const scratch = path.join(dir, 'scratch');
  // M3 (review 18.12): two paths with `$` patterns ($id, $&) stay as written in the injection.
  const owned = [...Array.from({ length: 12 }, (_, i) => `src/owned-${i}.ts`), 'routes/$id.tsx', 'lib/$&-x.ts'];
  const task = (id: string, headStart: string) => ({
    id, title: id, domain: 'client', class: 'K', status: 'running', mission: 'x', branch: `queue/${id}`,
    owned_files: owned, head_start: headStart, scratchpad: scratch,
  });
  const compactTrack = (id: string): string => {
    const out = run(
      'hook-after-compact.mjs',
      [],
      JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: 's-orch', agent_id: 'a-1', transcript_path: transcript(false), cwd: repo }),
      dir,
      { RAVENSEAT_TASK_ID: id },
    );
    return out ? (JSON.parse(out).hookSpecificOutput?.additionalContext ?? '') : '';
  };

  it('names every owned file, the edited files (40 + N more), the mission and handover paths; a git error keeps the owned list', () => {
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    for (let i = 0; i < 45; i++) fs.writeFileSync(path.join(repo, `f${String(i).padStart(2, '0')}.txt`), `${i}\n`);
    git('add', '-A');
    git('commit', '-qm', 'edits');
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({
        tasks: [
          task('TR1', base),
          task('TR2', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'),
          { ...task('TR3', base), scratchpad: path.join(dir, 'mission', 'tracks') },
        ],
        limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 },
        next_migr: 100,
      }),
    );

    const ctx = compactTrack('TR1');
    expect(ctx).toMatch(/^\[hook-after-compact\] Your queue track after the compaction/);
    // 1. Every owned file, no cut at 8.
    expect(ctx).toContain(`- Owned files (14): ${owned.join(', ')}`);
    expect(ctx).not.toContain('- Owned files: none');
    // 2 and 4. The edited files on the branch: 40 named, then the rest as one count.
    expect(ctx).toContain('- Edited on the branch (45): f00.txt, f01.txt,');
    expect(ctx).toContain('f39.txt +5 more');
    expect(ctx).not.toContain('f40.txt');
    // 3. The mission and handover.md paths, and the re-read rule.
    expect(ctx).toContain(`- Mission: ${path.join(scratch, 'prompt-TR1.md')}; handover: ${path.join(scratch, 'TR1', 'handover.md')}`);
    expect(ctx).toContain('re-read only what you will change');
    // SCRATCH-OUT-TEMP: a task in the default scratchpad has its handover under the temp work root, not in the data folder.
    // Where users share the temp folder and no work root is there yet, the hook only looks and names the data folder.
    const moved = compactTrack('TR3');
    expect(moved).toContain(`- Mission: ${path.join(dir, 'mission', 'tracks', 'prompt-TR3.md')}; handover: `);
    if (process.platform === 'win32') expect(moved).toMatch(/handover: .*[\\/]queue-track[\\/][^\\/]+-[0-9a-f]{8}[\\/]TR3[\\/]handover\.md/);

    // 6. A base git cannot read: the owned list only, and the hook still injects.
    const bad = compactTrack('TR2');
    expect(bad).toContain(`- Owned files (14): ${owned.join(', ')}`);
    expect(bad).toContain('- Edited on the branch: unknown (git did not answer)');
    expect(bad).toContain(path.join(scratch, 'prompt-TR2.md'));
  }, 120_000);
});

// SESSION-SIZE-WARN-1, M4 (review 18.12; fifth smoke, its own data folder): the bound orchestrator's compaction with a
// session log over 200 MB gives the restart advice as a systemMessage the owner sees, not only in the model's text.
describe('the session log size warning after a compaction reaches the owner (M4)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'size-warn-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('a 201 MB log: the advice is a systemMessage and in the context, once a day', () => {
    fs.writeFileSync(
      path.join(dir, 'queue.json'),
      JSON.stringify({ tasks: [], limits: { maxConcurrent: 5, maxDPlus: 2, maxPerDomain: 7, maxDb: 5 }, next_migr: 100 }),
    );
    run('queue.mjs', ['orchestrator', 'pulse', '--session', 'queue W'], undefined, dir);
    run('hook-context.mjs', [], JSON.stringify({ session_id: 'sw', transcript_path: transcript(true), prompt: 'hello', cwd: dir }), dir);
    const big = transcript(true, 1, 201 * 1024 * 1024);
    // TEST-SPEED-CLEAN-1: the compaction count cache (lib/trackGuard.js cachedCompactions, the same file and key the hook
    // uses) already holds the whole log, so the hook does not read 201 MB of padding; the size warning reads the size only.
    fs.writeFileSync(path.join(dir, 'compact-count.json'), JSON.stringify({ [path.resolve(big)]: { pos: fs.statSync(big).size, n: 1, at: Date.now() } }));
    const compactBig = () =>
      JSON.parse(run('hook-after-compact.mjs', [], JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'sw', source: 'compact', transcript_path: big, cwd: dir }), dir));
    const ADVICE =
      'The session log is 201 MB, which costs disk space and reading time. What a compaction carries over costs tokens on every turn. ' +
      'A new session (/clear when no task runs) drops the summary, the kept messages and the loaded skills; a restart with continue keeps them.';
    const first = compactBig();
    expect(first.systemMessage).toBe(ADVICE);
    expect(first.hookSpecificOutput.additionalContext).toContain(ADVICE);
    const second = compactBig();
    expect(second.systemMessage).toBeUndefined();
    expect(second.hookSpecificOutput.additionalContext).not.toContain(ADVICE);

    // BASE-CONTEXT-1: a high start is not in the brief (it would be the start of the period that just ended), and the day
    // stays free. After the pulse the hook gives the owner the line the pulse printed to the model, once.
    const record = path.join(dir, 'session-log-warn.json');
    fs.rmSync(record);
    const high = path.join(folder, 'high-start.jsonl');
    fs.writeFileSync(high, [
      { type: 'system', subtype: 'compact_boundary', timestamp: new Date().toISOString() },
      { type: 'user', isCompactSummary: true, message: { content: 'x'.repeat(51_000) } },
      { type: 'assistant', message: { content: [], usage: { input_tokens: 136_000 } } },
    ].map((r) => JSON.stringify(r) + '\n').join(''));
    const hook = (payload: object) => run('hook-after-compact.mjs', [], JSON.stringify({ session_id: 'sw', transcript_path: high, cwd: dir, ...payload }), dir);
    const brief = hook({ hook_event_name: 'SessionStart', source: 'compact' });
    expect(brief).not.toContain('context started at');
    expect(JSON.parse(brief).systemMessage).toBeUndefined();
    expect(fs.existsSync(record)).toBe(false);
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    const printed = (kind: string) => fs.writeFileSync(record, JSON.stringify({ day, kind, session: 'sw', owner: false }));
    printed('start');
    const pulse = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ravenseat orchestrator pulse' }, tool_response: { stdout: '' } };
    expect(hook({ ...pulse, agent_id: 'a1' })).toBe('');
    expect(JSON.parse(hook(pulse)).systemMessage).toMatch(/context started at about 136k tokens \(over 110k\).* Largest parts: summary \(51k characters\)\./);
    expect(hook(pulse)).toBe('');

    // One call that both pushes the base branch and runs the pulse: both lines, and the push is recorded.
    printed('log');
    const both = JSON.parse(hook({
      ...pulse,
      transcript_path: big,
      tool_input: { command: 'git push origin main; ravenseat orchestrator pulse' },
      tool_response: { stdout: '', stderr: 'To example:o/r.git\n   1a2b3c4..5d6e7f8  main -> main\n' },
    }));
    expect(both.systemMessage.split('\n')).toEqual([ADVICE, expect.stringMatching(/^Clear window: the session log is 201 MB/)]);
    expect(both.hookSpecificOutput.additionalContext).toMatch(/^Clear window/);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'clear-window.json'), 'utf8'))).toMatchObject({ session: 'sw', usedAt: null });
  }, 120_000);
});

// REPORT-JOIN-1: the text and its limit are unit tested in lib/__tests__/reportJoin.test.ts; here that the hook passes it on.
describe('the held reviewer reports after a compaction (REPORT-JOIN-1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'after-compact-held-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it('the orchestrator session gets which reports are in and which reviewer is waited for', () => {
    const put = (name: string, value: object) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
    const at = new Date().toISOString();
    const sha = 'a'.repeat(40);
    const chosen = ['reviewer', 'reviewer-tests'];
    put('orchestrator.json', { session_id: 'orch' });
    put('queue.json', { tasks: [{ id: 'A-4', title: 'A-4', status: 'review', review_reviewers: chosen, review_sha: sha, review_at: at }] });
    const held = { agent: 'r1', type: 'reviewer', path: '/t/r1.jsonl', counts: { H: 0, M: 0, L: 1 }, lines: [], at };
    put('report-join.json', {
      records: { [`A-4|1|${sha}`]: { task: 'A-4', round: 1, sha, chosen, arrived: [{ agent: 'r1', type: 'reviewer', at }], held: [held], given: [], updated: at } },
    });
    const out = run('hook-after-compact.mjs', [], JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch', cwd: dir }), dir);
    const text = JSON.parse(out).hookSpecificOutput.additionalContext;
    expect(text).toContain('HELD REVIEWER REPORTS: in, not dead.');
    expect(text).toContain('- A-4: 1 of 2 in, waiting for reviewer-tests. reviewer: FINDINGS H=0 M=0 L=1');
  }, 60_000);
});

// BATCH-S31: the few checks of autonomi-RV14 and autonomi-RV15 that need a real process or a real git repo, here so the
// batch adds no E2E file. The rules are unit tested in tests/orchestrator/lib/__tests__ (morningBrief, ownershipHints,
// precheckGuardTests).
const H = 3_600_000;

describe('autonomi-RV14: the morning brief as printed, and who the hook counts as the owner', () => {
  // e2e-ok: the printed text and the --json form of the real command
  it('since --brief prints the short brief, and with --json gives { window, brief }', () => {
    const p = project([task('A', { status: 'done', done: new Date(Date.now() - H).toISOString() })]);
    const text = p.run(['since', '--window', '24h', '--brief']);
    expect(text.code, text.error).toBe(0);
    expect(text.out).toMatch(/^Morning brief/);
    expect(text.out.trim().split(/\r?\n/).length).toBeLessThanOrEqual(14);
    const json = JSON.parse(p.run(['since', '--window', '24h', '--brief', '--json']).out);
    expect(Object.keys(json).sort()).toEqual(['brief', 'window']);
    expect(json.brief[0]).toMatch(/^Morning brief/);
  }, 60_000);

  // e2e-ok: the hook process decides from its stdin and the record file who the owner is
  it('hook-context: a track session, a system message and a loop prompt get no brief and leave the record; the owner gets it once', () => {
    const p = project([task('A')]);
    const active = path.join(p.folder, 'owner-active.json');
    const old = JSON.stringify({ at: new Date(Date.now() - 6 * H).toISOString() });
    fs.writeFileSync(active, old);
    const log = p.transcript('main', 'A', path.join(p.folder, 'session'));
    const ownerTurn = (prompt: string, over: Record<string, unknown> = {}, mark: Record<string, string> = {}) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'hook-context.mjs')], {
        input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', transcript_path: log, prompt, cwd: p.repo, ...over }),
        encoding: 'utf8',
        env: { ...p.env, ...mark },
        cwd: p.folder,
      });
      return r.stdout ?? '';
    };
    p.branch('A');
    expect(ownerTurn('hello', { cwd: p.worktree('A') })).not.toContain('Morning brief');
    expect(ownerTurn('hello', { agent_id: 'a-1' })).not.toContain('Morning brief');
    expect(ownerTurn('<task-notification>x</task-notification>')).not.toContain('Morning brief');
    expect(ownerTurn('Run ravenseat pulse-check --until 07:00 and act on it.')).not.toContain('Morning brief');
    // HOST-REV-1: a reviewer Ravenseat started itself, in the main checkout. Its payload is like the one of an owner who
    // starts the orchestrator with --agent; only the runner's mark tells them apart.
    const seen = path.join(p.folder, 'seen.json');
    const seenBefore = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : null;
    const asAgent = { agent_type: 'ravenseat:reviewer', effort: { level: 'low' } };
    expect(ownerTurn('Read the review prompt.', asAgent, { RAVENSEAT_HELPER_RUN: '1' })).toBe('');
    expect(fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8') : null).toBe(seenBefore);
    expect(fs.existsSync(path.join(p.folder, 'effort.json'))).toBe(false);
    expect(fs.readFileSync(active, 'utf8')).toBe(old);
    expect(ownerTurn('hello', asAgent)).toContain('Morning brief');
    fs.writeFileSync(active, old);
    expect(ownerTurn('hello')).toContain('Morning brief');
    expect(ownerTurn('hello again')).not.toContain('Morning brief');
    // After a compaction the owner's rules come back in the owner's session, not in the reviewer's.
    fs.writeFileSync(path.join(p.folder, 'handover.json'), JSON.stringify({ version: 1, rules: [{ date: '2026-12-17', text: 'a rule of the owner' }], notes: [] }));
    const compacted = (mark: Record<string, string>) =>
      spawnSync(process.execPath, [path.join(SCRIPTS, 'hook-after-compact.mjs')], {
        input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: 's1', transcript_path: log, cwd: p.repo, ...asAgent }),
        encoding: 'utf8',
        env: { ...p.env, ...mark },
        cwd: p.folder,
      }).stdout;
    expect(compacted({ RAVENSEAT_HELPER_RUN: '1' })).toBe('');
    expect(compacted({})).toContain('a rule of the owner');
    // A file that cannot be read is said, so missing rules never look like no rules.
    fs.writeFileSync(path.join(p.folder, 'handover.json'), '{ broken');
    const text = JSON.parse(compacted({})).hookSpecificOutput.additionalContext as string;
    expect(text.split('\n').filter((l) => l.startsWith('WARNING: the owner rules and notes are missing here: ') && l.includes(path.join(p.folder, 'handover.json')))).toHaveLength(1);
    expect(text).not.toContain('No owner rules or notes.');
  }, 60_000);
});

describe('autonomi-RV15: the precheck reads real git from a gate folder that is a subfolder', () => {
  // e2e-ok: only real git shows the paths a diff gives from a subfolder
  it('a deleted and a renamed-away file are touched, relative to the folder, and the scripts come from the base', async () => {
    const { changedFiles, packageScripts } = await import('../../../plugin/scripts/orchestrator/cli/gates/precheck.mjs');
    const p = project([]);
    const app = path.join(p.repo, 'app');
    fs.mkdirSync(path.join(app, 'lib'), { recursive: true });
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    for (const f of ['aGuard.js', 'bGuard.js']) fs.writeFileSync(path.join(app, 'lib', f), `${f}\n${lines}\n`);
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ scripts: { 'test:guards': 'base' } }));
    p.g(['add', '-A']);
    p.g(['commit', '-q', '-m', 'app']);
    p.g(['checkout', '-q', '-b', 'queue/A']);
    p.g(['rm', '-q', 'app/lib/aGuard.js']);
    p.g(['mv', 'app/lib/bGuard.js', 'app/lib/plain.js']);
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ scripts: { lint: 'own' } }));
    fs.writeFileSync(path.join(p.repo, 'outside.txt'), 'x\n');
    p.g(['add', '-A']);
    p.g(['commit', '-q', '-m', 'work']);
    const git = (...a: string[]) => {
      try {
        return p.g(a, app);
      } catch {
        return null;
      }
    };
    const ch = changedFiles({ git, cwd: app, K: { baseBranch: 'main', remote: 'origin' }, option: () => null }) as { files: string[]; touched: string[] };
    expect(ch.files).toEqual(['lib/plain.js', 'package.json']);
    expect(ch.touched).toEqual(['lib/aGuard.js', 'lib/bGuard.js', 'lib/plain.js', 'package.json']);
    expect(packageScripts(app, 'main')).toEqual({ 'test:guards': 'base' });
    expect(packageScripts(app, 'no-such-branch')).toEqual({ lint: 'own' });
  }, 60_000);
});

describe.runIf(process.platform === 'win32')('autonomi-RV15: ravenseat heavy refuses a word cmd.exe cannot be given', () => {
  // e2e-ok: the exit code of the real command, and that nothing started
  it('exit 2 with the reason and the fix, before anything starts', () => {
    const p = project([]);
    const mark = path.join(p.folder, 'ran.txt');
    const r = p.run(['heavy', '--', 'echo', 'a"b', '>', mark]);
    expect(r.code).toBe(2);
    expect(r.error).toContain('ravenseat heavy: the word "a\\"b" holds a double quote');
    expect(r.error).toContain('nothing ran. Fix:');
    expect(fs.existsSync(mark)).toBe(false);
  }, 60_000);
});

// WT-RELEASE-1: the decision is unit tested in orchestratorHelp.test.ts; here the three entries that use it, with real git.
describe('WT-RELEASE-1: a worktree that holds queue/<id> and the next start', () => {
  const setup = (over: Record<string, unknown> = {}) => {
    const p = project([task('A', over)]);
    const tip = p.branch('A');
    const held = p.worktree('A');
    const at = (wt: string) => p.g(['branch', '--show-current'], wt);
    return { p, tip, held, at };
  };

  // e2e-ok: prepare-track switches branches between real worktrees
  it('prepare-track refuses a dirty holder with its path, and detaches a clean one and goes on, with and without --continue', () => {
    const { p, tip, held, at } = setup();
    const next = path.join(p.folder, 'wt-next');
    p.g(['worktree', 'add', '-q', '--detach', next, 'main']);
    const prepare = (cwd: string, ...extra: string[]) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'prepare-track.mjs'), 'A', '--scratchpad', p.scratch, ...extra], { encoding: 'utf8', env: p.env, cwd });
      return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
    };
    const note = path.join(held, 'note.txt');
    fs.writeFileSync(note, 'not committed\n');
    for (const extra of [[], ['--continue']]) {
      const no = prepare(next, ...extra);
      expect(no.code, no.out).toBe(1);
      expect(no.out).toMatch(/DENIES A: .*wt-A.*it has uncommitted or untracked files/);
      expect(at(held)).toBe('queue/A');
    }
    fs.rmSync(note);
    const yes = prepare(next);
    expect(yes.code, yes.out).toBe(0);
    expect(yes.out).toMatch(/READY A: branch queue\/A .*queue\/A was checked out in .*wt-A, which is clean: freed it/);
    expect([at(held), at(next)]).toEqual(['', 'queue/A']);
    expect(p.g(['rev-parse', 'queue/A'])).toBe(tip);
    // The other way round with --continue: the first worktree takes the branch back.
    const back = prepare(held, '--continue');
    expect(back.code, back.out).toBe(0);
    expect([at(held), at(next)]).toEqual(['queue/A', '']);
  }, 90_000);

  // e2e-ok: the set command itself detaches the worktree, with real git
  it('set waiting frees a clean holder, but not while an attempt is open', () => {
    const ended = [{ id: 'A-1', round: 0, state: 'ended', outcome: 'delivered' }];
    const done = setup({ status: 'review', attempts: ended });
    const r = done.p.run(['set', 'A', 'waiting']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/queue\/A was checked out in .*wt-A, which is clean: freed it/);
    expect(done.at(done.held)).toBe('');

    const live = setup({ status: 'running', attempts: [{ id: 'A-1', round: 0, state: 'running', started: new Date().toISOString() }] });
    const no = live.p.run(['set', 'A', 'waiting']);
    expect(no.code, no.error).toBe(0);
    expect(no.out).toMatch(/NOTE: queue\/A is checked out in .*wt-A: an agent may still run there/);
    expect(live.at(live.held)).toBe('queue/A');

    // autonomi-RV18 (tests M1): the other half of the rule, a running task with no attempts on record.
    const old = setup({ status: 'running' });
    const noRecord = old.p.run(['set', 'A', 'waiting']);
    expect(noRecord.code, noRecord.error).toBe(0);
    expect(noRecord.out).toMatch(/NOTE: queue\/A is checked out in .*wt-A: an agent may still run there/);
    expect(old.at(old.held)).toBe('queue/A');
  }, 90_000);

  // e2e-ok: the release command itself detaches the worktree, with real git
  it('release frees a clean holder, but not while an attempt is open', () => {
    const picked = { status: 'picked', picked_by: 'me', picked_at: new Date().toISOString() };
    const { p, held, at } = setup(picked);
    const r = p.run(['release', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/queue\/A was checked out in .*wt-A, which is clean: freed it/);
    expect(at(held)).toBe('');

    // autonomi-RV18 (sec L3): set waiting under a running agent, then picked and released.
    const live = setup({ ...picked, attempts: [{ id: 'A-1', round: 0, state: 'running', started: new Date().toISOString() }] });
    const no = live.p.run(['release', 'A']);
    expect(no.code, no.error).toBe(0);
    expect(no.out).toMatch(/NOTE: queue\/A is checked out in .*wt-A: an agent may still run there/);
    expect(live.at(live.held)).toBe('queue/A');
  }, 90_000);
});

describe('autonomi-RV19: the terminal and clients rows of doctor', () => {
  // e2e-ok: the rows as the real doctor command gives them (the row texts are unit tested in clientPresence.test.ts)
  it('a client a task names that is installed nowhere is one INFO row, and the terminal row is there', () => {
    const p = project([task('A', { client: 'antigravity' })]);
    // An agy on this machine's own PATH does not count: no program with an extension is found (PATHEXT, Windows), and a
    // PATH folder with a plain `agy` (the only name elsewhere) is left out. Such a folder may hold git and node too
    // (/usr/local/bin), so there a folder of links to those two takes its place.
    const key = Object.keys(p.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const dirs = String((p.env as Record<string, string | undefined>)[key] ?? '').split(path.delimiter).filter(Boolean);
    const links = path.join(p.folder, 'bin-without-agy');
    fs.mkdirSync(links);
    const PATH = dirs.map((d) => {
      if (!fs.existsSync(path.join(d, 'agy'))) return d;
      for (const name of ['git', 'node'])
        if (fs.existsSync(path.join(d, name)) && !fs.existsSync(path.join(links, name))) fs.symlinkSync(path.join(d, name), path.join(links, name));
      return links;
    }).join(path.delimiter);
    const env = { ...p.env, [key]: PATH, PATHEXT: '.NONE', LOCALAPPDATA: p.folder, QUEUE_DOCTOR_CHECKS: 'terminal,clients' };
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'doctor', '--json', '--all'], { encoding: 'utf8', env, cwd: p.folder });
    expect(r.status, r.stderr).toBe(0);
    const rows = JSON.parse(r.stdout).checks as { name: string; status: string; message: string }[];
    expect(rows.map((x) => [x.name, x.status])).toEqual([['terminal', 'OK'], ['clients', 'INFO']]);
    expect(rows[0].message).toContain('ravenseat.mjs" <command>');
    expect(rows[1].message).toBe('agy (client antigravity) is not found on PATH, and tasks name that client');
  }, 60_000);

  it('a vendored install (its command is already the node command) has no terminal row', async () => {
    const { terminalRows } = await import('../../../plugin/scripts/orchestrator/cli/doctor.mjs');
    expect(terminalRows('node scripts/orchestrator/ravenseat.mjs')).toEqual([]);
    expect(terminalRows('ravenseat')).toHaveLength(1);
  }, 60_000);
});

describe('autonomi-RV14: the hints of add and edit in a real repo', () => {
  const files = {
    'lib/widgetCore.js': 'function widgetSize() { return 1; }\nmodule.exports = { widgetSize };\n',
    'cli/show.mjs': "import W from '../lib/widgetCore.js';\nconsole.log(W.widgetSize());\n",
    'tests/panel.test.ts': "import w from '../lib/widgetCore.js';\nit('x', () => w);\n",
  };
  const withFiles = (tasks: ReturnType<typeof task>[]) => {
    const p = project(tasks);
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(p.repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(p.repo, rel), text);
    }
    p.g(['add', '-A']);
    p.g(['commit', '-q', '-m', 'files']);
    return p;
  };

  // e2e-ok: the edit command reads the importers from a real repo, and knows a track branch by its worktree
  it('edit of the mission names the test file that imports an owned source, as add does; from a track branch it prints no hint', () => {
    const p = withFiles([task('W1', { status: 'running', owned_files: ['lib/widgetCore.js'] })]);
    const edit = (mission: string, cwd = p.folder) => p.run(['edit', 'W1', '--json', JSON.stringify({ mission })], cwd);
    const r = edit('Change the widget width.');
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('NOTE: W1: test files that import its owned source files directly and the task does not own: tests/panel.test.ts.');
    p.branch('W1');
    const inTrack = edit('Change the widget height.', p.worktree('W1'));
    expect(inTrack.out).not.toContain('NOTE: W1: test files that import');
  }, 90_000);

  // e2e-ok: callerHints reads the callers with real git grep
  it('autonomi-RV15: callerHints with its real readers names the file that calls an export the mission names', async () => {
    const p = withFiles([]);
    const { callerHints } = await import('../../../plugin/scripts/orchestrator/cli/add.mjs');
    const t = { ...task('W2'), mission: 'Change widgetSize to take a unit.', owned_files: ['lib/widgetCore.js'] };
    const lines = callerHints([t], { root: p.repo });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('cli/show.mjs');
    expect(callerHints([t], { root: path.join(p.folder, 'no-such-folder') })).toEqual([]);
  }, 60_000);
});
