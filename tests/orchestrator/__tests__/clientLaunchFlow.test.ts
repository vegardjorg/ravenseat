// =============================================================
// clientLaunchFlow.test.ts (CLIENT-LAUNCH-WIRE-TEST-1): the fill sites of cli/run.mjs through the CLI with
// clients.codex.autoLaunch on: clientWaitLines (next) and refuseOtherClient (fill --ids, start) let the launchable Codex
// task through and still hold the writing one, and pick keeps the plain clientWait. The launch, start and resume of a
// launchable task are in queueClient.test.ts; the select.js and cloud.js sites in lib/__tests__/clientLaunch.test.ts.
// Runs queue.mjs against a temporary queue and git repo with a `node -e` launcher, never a real codex.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedQueue } from './helpers/seedQueue';

const CLI = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

function setup() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'client-launch-flow-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const id = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...id, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  g('init', '-q', '-b', 'develop');
  g('commit', '-q', '--allow-empty', '-m', 'start');
  seedQueue(folder, { projects: {}, extra: { next_migr: 3600 }, now: '2026-01-01T00:00:00.000Z' });
  const configFile = path.join(folder, 'queue.config.json');
  const launch = [process.execPath, '-e', "console.log(JSON.stringify({sessionId:'cx-1'}))"];
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', tracks: { launchPrepareWorktree: false }, clients: { codex: { autoLaunch: true, launch } } }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    RAVENSEAT_HOST: 'claude',
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const statusOf = (taskId: string) =>
    (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: { id: string; status: string }[] }).tasks.find((t) => t.id === taskId)?.status;
  const task = (taskId: string, cls: string) => ({
    id: taskId, title: `Task ${taskId}`, domain: `dom-${taskId}`, class: cls, client: 'codex', mission: `The mission for ${taskId}.`, value: 6, content_min: 100, done_when: 'node -v',
  });
  const added = run('add', '--approved', '--json', JSON.stringify({ tasks: [task('CXU', 'U'), task('CXK', 'K')] }));
  expect(added.code, added.text).toBe(0);
  return { run, statusOf, scratch: path.join(folder, 'scratch') };
}

describe('the run.mjs fill sites with clients.codex.autoLaunch on', () => {
  it('next offers the launchable task and lists only the other as waiting; --ids and start refuse that one; pick still prints the hand run', () => {
    const p = setup();
    const next = p.run('next');
    expect(next.code, next.text).toBe(0);
    expect(next.text).toMatch(/^CXU /m);
    expect(next.text).not.toContain('WAITING FOR CLIENT CXU');
    expect(next.text).toContain('WAITING FOR CLIENT CXK: waiting for codex');

    for (const args of [['fill', '--ids', 'CXK', '--scratchpad', p.scratch], ['start', 'CXK', '--scratchpad', p.scratch]]) {
      const refused = p.run(...args);
      expect(refused.code, args.join(' ')).not.toBe(0);
      expect(refused.text).toContain('CXK cannot be started as an agent: waiting for codex');
    }
    expect(p.statusOf('CXK')).toBe('waiting');

    const pick = p.run('pick', 'CXU', '--by', 'owner', '--scratchpad', p.scratch);
    expect(pick.code, pick.text).toBe(0);
    expect(pick.text).toContain('codex exec --sandbox read-only');
    expect(pick.text).not.toContain('LAUNCHED');
    expect(p.statusOf('CXU')).toBe('picked');
  }, 120_000);
});
