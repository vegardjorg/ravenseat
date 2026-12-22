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
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, cleanEnvNoGit } from './helpers/runNode';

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
      expect(ctx).toContain('Next decision: 1 waiting on you: Q-1, I recommend: Option A');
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
        tasks: [task('TR1', base), task('TR2', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef')],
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
    const ADVICE = 'The session log is 201 MB: restart Claude Code with continue today to keep compactions cheap.';
    const first = compactBig();
    expect(first.systemMessage).toBe(ADVICE);
    expect(first.hookSpecificOutput.additionalContext).toContain(ADVICE);
    const second = compactBig();
    expect(second.systemMessage).toBeUndefined();
    expect(second.hookSpecificOutput.additionalContext).not.toContain(ADVICE);
  }, 120_000);
});
