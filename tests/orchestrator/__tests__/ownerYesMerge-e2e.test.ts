// OWNER-YES-RUN-1: a merge guard stop (merge-track.mjs in a temporary repo) prints one owner question with the exact
// files and the command for after the yes, and never a "!" line. One smoke test per stop.
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';

const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'merge-track.mjs');
const SAID = `--owner-said "<the owner's line, word for word>"`;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** merge-track on queue/A, whose one commit changes `file`; the stop's stderr. */
function stopOn(file: string, tasks: object[], config: object = {}) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-yes-merge-'));
  dirs.push(repo);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', env: cleanEnv() });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Owner Yes Test');
  g('config', 'user.email', 'owner-yes@test.local');
  g('config', 'commit.gpgsign', 'false');
  g('commit', '-q', '--allow-empty', '-m', 'base');
  g('switch', '-q', '-c', 'queue/A');
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), '{}\n');
  g('add', file);
  g('commit', '-q', '-m', 'track');
  g('switch', '-q', 'main');
  const data = path.join(repo, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'queue.json'), JSON.stringify({ tasks }));
  const configFile = path.join(data, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify(config));
  const r = spawnSync(process.execPath, [SCRIPT, 'queue/A', '--keep-worktree'], {
    cwd: repo,
    encoding: 'utf8',
    env: cleanEnv({ QUEUE_ROOT: repo, QUEUE_CONFIG: configFile, QUEUE_FOLDER: data, QUEUE_TIME_LOG: path.join(data, 'times.jsonl') }),
  });
  expect(r.status, r.stdout + r.stderr).toBe(4);
  expect(r.stderr.match(/Ask the owner in chat/g)).toHaveLength(1);
  expect(r.stderr).not.toMatch(/! ?ravenseat/);
  return r.stderr;
}
const a = (extra: object = {}) => ({ id: 'A', status: 'review', branch: 'queue/A', owned_files: ['a.txt'], shared_patch: [], ...extra });

describe('the merge guard stop asks one owner question', () => {
  it('a protected path: add the file to the task', () => {
    const err = stopOn('.claude/settings.json', [a()]);
    expect(err).toContain('Ask the owner in chat: "May A own .claude/settings.json?');
    expect(err).toContain(`edit A --add-files .claude/settings.json --by owner ${SAID}`);
  });

  it("another active task's file: names that task and recommends merging it first", () => {
    const err = stopOn('b.txt', [a(), { id: 'B', status: 'running', branch: 'queue/B', owned_files: ['b.txt'] }]);
    expect(err).toContain('Ask the owner in chat: "May A merge with its change to b.txt? Active work in B owns it');
    expect(err).toContain(`merge A --allow-guard ${SAID}`);
  });

  it('a hotspot that was not agreed', () => {
    const err = stopOn('src/routes.js', [a({ owned_files: ['src/routes.js'] })], { hotspots: ['src/routes.js'] });
    expect(err).toContain('Ask the owner in chat: "May A merge with its change to src/routes.js? It is shared config');
    expect(err).toContain(`merge A --allow-guard ${SAID}`);
  });
});
