// =============================================================
// afterCompactSessions-e2e.test.ts (TOKEN-17): one smoke test with the hooks as their own processes against a temporary
// queue. Two Claude Code sessions share the data folder; the bound orchestrator (s1) is compacted twice. Each compaction
// gives s1 the active tasks and the next decision in the after-compact text, acknowledges that reminder under the
// session key hook-context.mjs uses (so the next unchanged turn does not repeat it), and forgets only s1's quiet
// records, so s2 is not reminded again. The pure parts are unit tested in
// tests/orchestrator/lib/__tests__/afterCompactBudget.test.ts.
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';

const ORCH = path.resolve(__dirname, '../../../plugin/scripts/orchestrator');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'token17-sessions-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const env = () =>
  cleanEnv({
    QUEUE_FOLDER: folder,
    QUEUE_GIT: folder,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    RAVENSEAT_CLAUDE_DIR: path.join(folder, 'claude'),
    RAVENSEAT_MANAGED_CLAUDE_MD: '',
    RAVENSEAT_INSTRUCTIONS_TOP: folder,
    CONTEXT_BLOCK_OTHERS: '',
    COST_GUARD_BY: '1',
  });

function run(file: string, args: string[], input?: string): string {
  return execFileSync(process.execPath, [path.join(ORCH, file), ...args], {
    env: env(),
    encoding: 'utf8',
    input,
    stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    timeout: 60_000,
  });
}

let nr = 0;
/** A small transcript; with `call`, an orchestrator pulse call (binds the session to the cursor). */
function transcript(call: boolean, compactions = 0): string {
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
      // The reminder that fitted counts as given under the hook's key: the next unchanged turn of s1 does not repeat it.
      expect(turn('s1')).not.toMatch(/waiting on you/);
      // s2's record survived s1's compaction: no new reminder for s2.
      expect(turn('s2')).not.toMatch(/waiting on you/);
    }
  }, 120_000);
});
