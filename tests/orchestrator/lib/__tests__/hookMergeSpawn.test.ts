/* e2e-ok: runs hook-push-guard.mjs as a process in a temporary git project (the folded OWNER-ACK exit path) */
// =============================================================
// hookMergeSpawn.test.ts: HOOK-MERGE-1 end to end (review L2). The push guard as a process answers a call without a
// command (Monitor) through the folded OWNER-ACK check and its own exit path (writeThenExit). LOCK-GUARD-1 (owner
// 17.12): the receipt is a note now, never a deny. The decision logic itself is unit-tested in hookMerge.test.ts; this only proves the wiring.
// The project is a temporary folder in os.tmpdir(), never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, runNode } from '../../__tests__/helpers/runNode';

// hook-env-ok: runs with its cwd and CLAUDE_PROJECT_DIR in a temp git project, and cleanEnv keeps VITEST (no guard row)
const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const J = (o: object) => JSON.stringify(o);

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('HOOK-MERGE-1: the push guard process answers a call without a command with OWNER-ACK', () => {
  it('Monitor with ownerQuestions.ack on and an owner message with no receipt: one note, never a deny (LOCK-GUARD-1)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-merge-spawn-'));
    dirs.push(dir);
    // The push guard finds its project through git (lib/projectRoot.js roots), as in every real checkout.
    execFileSync('git', ['init', '-q', dir], { env: cleanEnv(), stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'queue.config.json'), J({ ownerQuestions: { ack: true } }));
    fs.mkdirSync(path.join(dir, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', '.queue', 'queue.json'), '{"tasks":[]}');
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(
      tr,
      [
        J({ type: 'assistant', timestamp: '2026-12-14T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        J({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-14T10:01:00Z', message: { role: 'user', content: 'Ser du dette?' } }),
      ].join('\n') + '\n',
    );
    const input = J({ session_id: 's', cwd: dir, transcript_path: tr, hook_event_name: 'PreToolUse', tool_name: 'Monitor', tool_input: {} });
    const env = cleanEnv({ CLAUDE_PROJECT_DIR: dir });
    const first = runNode(HOOK, [], { cwd: dir, env, input, timeoutMs: 30_000 });
    expect(first.code, first.out).toBe(0);
    // LOCK-GUARD-1 (owner 17.12): the receipt is a note once per owner message; the call runs, never a deny to retry.
    // The push guard's no-command exit path writes no additionalContext, so the call runs with an empty answer.
    expect(first.stdout).not.toContain('"deny"');
    // The mark is written: the next call for the same owner message passes too.
    const second = runNode(HOOK, [], { cwd: dir, env, input, timeoutMs: 30_000 });
    expect(second.code, second.out).toBe(0);
    expect(second.stdout).toBe('');
  });
});
