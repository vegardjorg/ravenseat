// sessionStart-e2e.test.ts: hook-session-start.mjs as Claude Code runs it (START-STATUS-1). Two smoke tests: a new session
// in a queue project, and the silent cases through the real entry. The texts and rules: lib/__tests__/sessionStart.test.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { cleanGitEnv, copyRepoWithWorktree } from './fixtures/gitTemplate';
import { seedQueue } from './helpers/seedQueue';

const HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-session-start.mjs');
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'session-start-e2e-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const repo = path.join(base, 'repo');
const worktree = path.join(base, 'wt');
copyRepoWithWorktree(repo, worktree, {
  files: { 'queue.config.json': '{}\n', 'CLAUDE.md': '@CLAUDE.queue.md\n' },
  extraBranch: { name: 'queue/EX-1', files: { 'a.txt': 'a\n' }, message: 'track' },
});
const data = path.join(repo, 'scripts', '.queue');

function start(cwd: string, over: object = {}, root: string | undefined = repo) {
  const env = { ...cleanGitEnv({ CLAUDE_PROJECT_DIR: undefined }), ...(root ? { QUEUE_ROOT: root } : {}) };
  const input = JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 's1', transcript_path: path.join(base, 't.jsonl'), cwd, ...over });
  const r = spawnSync(process.execPath, [HOOK], { cwd, input, encoding: 'utf8', env, timeout: 20_000, windowsHide: true });
  expect([r.status, r.stderr]).toEqual([0, '']);
  return r.stdout;
}

it('a new session in a queue project: one line for the user, the context for Claude, nothing written', () => {
  seedQueue(data);
  const before = fs.readdirSync(data);
  const out = JSON.parse(start(repo));
  expect(out.systemMessage).toBe("Ravenseat: the queue is empty. Say 'add one task to the queue' and describe it.");
  expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
  expect(out.hookSpecificOutput.additionalContext.split('\n')).toHaveLength(3);
  expect(fs.readdirSync(data)).toEqual(before);
});

it('no output and exit 0: no queue project, a subagent, a linked worktree, a broken queue.json, no queue.json', () => {
  const plain = path.join(base, 'plain'); // no queue config and no QUEUE_ variable: the hook's first check ends it
  fs.mkdirSync(path.join(plain, '.git'), { recursive: true });
  expect(start(plain, {}, '')).toBe('');
  seedQueue(data);
  expect(start(repo, { agent_id: 'a1' })).toBe('');
  expect(start(worktree)).toBe('');
  fs.writeFileSync(path.join(data, 'queue.json'), '{"tasks": [');
  expect(start(repo)).toBe('');
  fs.rmSync(path.join(data, 'queue.json'));
  expect(start(repo)).toBe('');
});
