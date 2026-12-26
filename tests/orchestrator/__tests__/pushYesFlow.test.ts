// pushYesFlow.test.ts: TAG-YES-1 through the real hook process and real git (the rules are in lib/__tests__/pushYes.test.ts):
// the owner's yes lets one tag push through once, and a yes about main holds once main has moved (git's own reflog).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { cleanEnvNoGit } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const HOOK = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-push-guard.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

it('a yes to the tag question passes once; a yes about main holds after a new commit, and passes while main stands', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'push-yes-flow-'));
  temporary.push(root);
  const repo = path.join(root, 'repo');
  const data = path.join(root, 'data');
  for (const d of [repo, data]) fs.mkdirSync(d);
  const base = cleanEnvNoGit();
  const g = (args: string[], env: object = {}) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', ...args], { encoding: 'utf8', env: { ...base, ...env } }).trim();
  g(['init', '-q', '-b', 'main']);
  // The reflog row's time is the committer's: an hour ago, before the question.
  const hourAgo = { GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000) - 3600} +0000` };
  g(['commit', '-q', '--allow-empty', '-m', 'start'], hourAgo);
  g(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  g(['tag', 'v0.35.0']);
  g(['commit', '-q', '--allow-empty', '-m', 'next'], hourAgo);
  seedQueue(data, { projects: {} });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', secretScan: { enabled: false }, gates: { full: [] }, push: { controlsWarning: false, minTasks: 0, fullGateAsk: false, verdictAsk: false } }));
  const transcript = path.join(root, 'session.jsonl');
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  let n = 0;
  const chat = (question: string) =>
    fs.appendFileSync(transcript, [
      { type: 'assistant', uuid: `a${++n}`, timestamp: at(10), message: { id: `m${n}`, role: 'assistant', content: [{ type: 'text', text: question }] } },
      { type: 'user', origin: { kind: 'human' }, uuid: `u${n}`, timestamp: at(5), message: { role: 'user', content: 'Yes' } },
      // The session answers the owner before it pushes (hook ownerFirst); the yes still counts.
      { type: 'assistant', uuid: `b${n}`, timestamp: at(4), message: { id: `n${n}`, role: 'assistant', content: [{ type: 'text', text: 'I push it now.' }] } },
    ].map((r) => `${JSON.stringify(r)}\n`).join(''));
  const push = (command: string) => {
    const env = { ...base, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, CQ_TEST_DIALOG: 'off' };
    const r = spawnSync(process.execPath, [HOOK], { cwd: repo, env, encoding: 'utf8', timeout: 60_000, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo, session_id: 's', transcript_path: transcript }) });
    const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : {};
    return { decision: out.permissionDecision, text: `${out.permissionDecisionReason ?? ''}${out.additionalContext ?? ''}${r.stderr}` };
  };

  chat('Create the tag v0.35.0, push the tag, publish a release?');
  const first = push('git push origin v0.35.0');
  expect(first.text).toContain('I pushed tag v0.35.0');
  expect(first.decision).toBeUndefined();
  expect(push('git push origin v0.35.0')).toMatchObject({ decision: 'deny', text: expect.stringContaining('already let one push through') });

  chat('Did you mean push of main?');
  const ok = push('git push origin main');
  expect(ok.text).toContain('I pushed main');
  expect(ok.decision).toBeUndefined();
  chat('Did you mean push of main?');
  g(['commit', '-q', '--allow-empty', '-m', 'later']);
  expect(push('git push origin main')).toMatchObject({ decision: 'deny', text: expect.stringContaining('the question named no commit') });
}, 120_000);
