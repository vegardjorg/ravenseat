// =============================================================
// parkedDependencyJson-e2e.test.ts: cicd-RV62 (review of FRICTION-SMALL-1, tests#1 L1). the --answer-json
// answers of add and edit carry the `parkedDependency` key (cli/tasks.mjs, cli/taskEdit.mjs) when a new depends_on names a parked
// task, and leave it out otherwise. The warning text itself is unit-tested in lib/__tests__/parkDeps.test.ts; this file
// is the one CLI smoke test, against a temporary queue, never the real one.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-parked-dep-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { stdio: 'ignore' });
  const parked = { by: 'owner', at: new Date().toISOString(), reason: 'scope freeze' };
  const task = (id: string, extra: object = {}) => ({ id, title: `Task ${id}`, domain: 'dom', class: 'K', mission: 'Do it.', value: 5, content_min: 120, ...extra });
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: '2026-11-01T00:00:00.000Z', limits: {}, resolved: [], tasks: [{ ...task('PARK-1'), status: 'waiting', parked }] }),
  );
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ injection: { ownerMark: false } }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  };
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  return { run, task };
}

/** The last JSON line of a command's answer. */
const lastJson = (out: string) => JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? 'null');

describe('the parkedDependency key in the add and edit --json answers', () => {
  it('add and edit name a new dependency on a parked task; without one the key is absent', () => {
    const p = project();
    const dep = p.run('add', '--json', JSON.stringify(p.task('NEW-1', { depends_on: ['PARK-1'] })), '--answer-json');
    expect(dep.code, dep.err).toBe(0);
    const a = lastJson(dep.out);
    expect(a.parkedDependency).toEqual([expect.stringContaining('PARK-1')]);

    const free = p.run('add', '--json', JSON.stringify(p.task('NEW-2')), '--answer-json');
    expect(free.code, free.err).toBe(0);
    expect(lastJson(free.out)).not.toHaveProperty('parkedDependency');

    const edit = p.run('edit', 'NEW-2', '--json', JSON.stringify({ depends_on: ['PARK-1'] }), '--answer-json');
    expect(edit.code, edit.err).toBe(0);
    expect(lastJson(edit.out).parkedDependency).toEqual([expect.stringContaining('PARK-1')]);
  }, 60_000);
});
