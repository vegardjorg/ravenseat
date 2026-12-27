/* e2e-ok: runs queue.mjs orchestrator pulse in a temporary repo (the CLI smoke of the takeover line) */
// =============================================================
// antigravityTakeover.e2e.test.ts: `orchestrator pulse --host antigravity` says once per takeover which guards are not there
// (SELF-LIVE-AGY), and a Claude Code takeover says nothing of the kind. The words are unit tested in antigravityHostLive.test.ts.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { cleanEnvNoGit } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-agy-takeover-')));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));

it('the takeover line comes once per session, only for Antigravity, and follows whether the hooks are set up', { timeout: 180_000 }, () => {
  const repo = path.join(folder, 'repo');
  const home = path.join(folder, 'home');
  fs.mkdirSync(repo);
  fs.mkdirSync(home);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { env: cleanEnvNoGit(), stdio: 'ignore' });
  seedQueue(folder, {});
  const config = path.join(folder, 'queue.config.json');
  fs.writeFileSync(config, JSON.stringify({ gateEvidence: { mode: 'off' }, baseGate: { enabled: false }, gitSurface: 'off' }));
  const env = cleanEnvNoGit({
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: config,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_WAIT: 'off',
    RAVENSEAT_HOST: '',
    QUEUE_SESSION: '',
    HOME: home,
    USERPROFILE: home,
  });
  const pulse = (session: string, host: string) =>
    execFileSync(process.execPath, [QUEUE_MJS, 'orchestrator', 'pulse', '--session', session, '--host', host], { cwd: repo, env, encoding: 'utf8', timeout: 90_000 });
  const NOT_SET_UP = /Good to know: Ravenseat's hooks are not set up for Antigravity here/g;

  expect(pulse('one', 'claude')).not.toContain('Good to know');
  expect(pulse('two', 'antigravity').match(NOT_SET_UP)).toHaveLength(1);
  expect(pulse('two', 'antigravity')).not.toContain('Good to know');

  // Installed for the user (`--scope global`): the session has the hooks, a builder may not.
  const hooks = path.join(home, '.gemini', 'config', 'plugins', 'ravenseat', 'hooks.json');
  fs.mkdirSync(path.dirname(hooks), { recursive: true });
  fs.writeFileSync(hooks, '{}');
  const third = pulse('three', 'antigravity');
  expect(third).not.toMatch(NOT_SET_UP);
  expect(third).toContain("Good to know: Ravenseat's hooks reach a builder only when its worktree has .agents too");
});
