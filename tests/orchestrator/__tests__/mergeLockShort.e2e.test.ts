// =============================================================
// mergeLockShort.e2e.test.ts: MERGE-LOCK-SHORT-1 through the real `ravenseat merge`: who holds the merge lock in each step.
//
// Locks: (1) the lock is held in merge, gates and done, and is back in fill and in the remote branch delete; while fill
// runs another task merges, and a second run or an undo of the same task is refused; (2) a merge that dies in fill, after
// the release, is finished by `merge <id> --resume` (fill, the done record, the cleanup), and so is a cleanup that never ran.
// Runs queue.mjs on a temporary queue (QUEUE_FOLDER) and git repo (QUEUE_GIT) with an injected merge runner
// (QUEUE_MERGE_RUNNING) that notes the lock in each step. The rules alone: lib/__tests__/mergeLockShort.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Task = Record<string, unknown> & { id: string; status: string };

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) {
    try { fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* left for the OS */ }
  }
});

/** The runner: notes `<task> <step> held|free <base head>`; fill runs the extra commands, or throws (a crash). */
const RUNNER = `
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const F = process.env.QUEUE_FOLDER;
const repo = process.env.QUEUE_GIT;
const git = (...args) => spawnSync('git', ['-C', repo, ...${JSON.stringify(ID)}, ...args], { encoding: 'utf8' });
export default ({ step, cmd, args }) => {
  const lock = fs.existsSync(path.join(F, '.mergeLock')) ? 'held' : 'free';
  const head = git('rev-parse', 'develop').stdout.trim();
  fs.appendFileSync(path.join(F, 'steps.log'), [process.argv[3], step, lock, head].join(' ') + '\\n');
  if (step === 'fill') {
    const during = JSON.parse(fs.readFileSync(path.join(F, 'fill.json'), 'utf8'));
    if (during === 'crash') throw new Error('the test runner crashed in fill');
    const ran = during.map((x) => {
      const r = spawnSync(process.execPath, [process.argv[1], ...x], { encoding: 'utf8', env: process.env, cwd: F });
      return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
    });
    fs.writeFileSync(path.join(F, 'during.json'), JSON.stringify(ran));
    return { code: 0, out: 'Nothing can be started now' };
  }
  const r = step === 'merge' ? git('merge', '--no-ff', '--no-edit', args[1]) : spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: process.env });
  return { code: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };
};
`;

/** A repo on develop with a bare remote whose hook notes the lock at a push, and tasks A and B in review. */
function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-mergelockshort-'));
  temporary.push(folder);
  const at = (...p: string[]) => path.join(folder, ...p);
  const repo = at('repo');
  fs.mkdirSync(repo);
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'develop');
  g('commit', '-q', '--allow-empty', '-m', 'start');
  execFileSync('git', ['init', '-q', '--bare', at('remote.git')]);
  g('remote', 'add', 'origin', at('remote.git'));
  const tasks = ['A', 'B'].map((id) => {
    g('switch', '-q', '-c', `queue/${id}`, 'develop');
    fs.writeFileSync(path.join(repo, `${id}.txt`), `from ${id}\n`);
    g('add', '--', `${id}.txt`);
    g('commit', '-q', '-m', `feat: ${id}`);
    g('switch', '-q', 'develop');
    return {
      id, title: `Task ${id}`, domain: 'dom', class: 'K', status: 'review', mission: `The mission for ${id}.`, value: 5, content_min: 30,
      depends_on: [], waiting_on: [], owned_files: [`${id}.txt`], started: '2026-01-01T00:00:00.000Z', branch: `queue/${id}`,
      ...(id === 'A' ? { cloud: { branch: 'cloud/a' } } : {}),
    };
  });
  g('push', '-q', 'origin', 'queue/A:refs/heads/cloud/a');
  const slash = (p: string) => p.replace(/\\/g, '/');
  fs.writeFileSync(
    at('remote.git', 'hooks', 'pre-receive'),
    `#!/bin/sh\nif [ -d "${slash(at('.mergeLock'))}" ]; then echo held; else echo free; fi > "${slash(at('delete.log'))}"\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(at('queue.json'), JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks }));
  fs.writeFileSync(at('queue.config.json'), JSON.stringify({ baseBranch: 'develop' }));
  fs.writeFileSync(at('runner.mjs'), RUNNER);
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder, QUEUE_CONFIG: at('queue.config.json'), QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: at('times.jsonl'), QUEUE_TRANSCRIPTS: at('transcripts'), QUEUE_MERGE_RUNNING: at('runner.mjs'),
    QUEUE_LOAD: 'free=100,cpu=5',
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const fill = (x: 'crash' | string[][]) => fs.writeFileSync(at('fill.json'), JSON.stringify(x));
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const steps = () => {
    const rows = fs.readFileSync(at('steps.log'), 'utf8').trim().split('\n').map((l) => l.split(' '));
    fs.rmSync(at('steps.log'));
    return rows.map(([task, step, lock, head]) => ({ task, step, lock, head }));
  };
  const json = (f: string) => JSON.parse(fs.readFileSync(at(f), 'utf8'));
  const find = (id: string) => (json('queue.json') as { tasks: Task[] }).tasks.find((t) => t.id === id) as Task;
  const hasBranch = (id: string) => g('branch', '--list', `queue/${id}`) !== '';
  return { at, g, fill, run, steps, json, find, hasBranch, scratch: at('scratch') };
}

describe('MERGE-LOCK-SHORT-1: the merge lock covers the steps that write to the base, and no more', () => {
  it('held in merge, gates and done; back in fill and the remote delete, where another task can merge', () => {
    const p = project();
    p.fill([['merge', 'A', '--resume', '--without-fill'], ['undo', 'A', '--yes'], ['merge', 'B', '--without-fill']]);
    const m = p.run('merge', 'A', '--scratchpad', p.scratch);
    expect(m.code, m.out).toBe(0);
    const rows = p.steps();
    expect(rows.filter((r) => r.task === 'A').map((r) => `${r.step} ${r.lock}`)).toEqual(['merge held', 'gates held', 'done held', 'fill free']);
    expect(fs.readFileSync(p.at('delete.log'), 'utf8').trim()).toBe('free');
    expect(m.out).toContain('Cloud branch: cloud/a removed from origin.');
    // While A filled: a second run and an undo of A were refused, and B merged on top of A.
    const [again, undo, other] = p.json('during.json') as { code: number; out: string }[];
    expect(again.code).not.toBe(0);
    expect(again.out).toMatch(/A is merged, and that merge \(pid \d+ on .+\) is still running its last steps/);
    expect(undo.code).not.toBe(0);
    expect(undo.out).toContain('Finish it first');
    expect(other.code, other.out).toBe(0);
    expect(p.find('B').status).toBe('done');
    // Nothing of A wrote to the base after its lock was back: its head is still B's merge.
    expect(p.g('rev-parse', 'develop')).toBe(p.find('B').merge_commit);
    expect(p.find('A')).toMatchObject({ status: 'done', t_merge: expect.any(String) });
    expect(p.hasBranch('A')).toBe(false);
    expect(fs.existsSync(p.at('.mergeLock'))).toBe(false);
    expect(fs.existsSync(p.at('merge-state-A.json'))).toBe(false);
  }, 180_000);

  it('a crash in fill, after the release: --resume runs fill, the record and the cleanup; a missed cleanup too', () => {
    const p = project();
    const tip = p.g('rev-parse', 'queue/A');
    p.fill('crash');
    expect(p.run('merge', 'A', '--scratchpad', p.scratch).code).not.toBe(0);
    expect(p.steps().at(-1)).toMatchObject({ step: 'fill', lock: 'free' });
    expect(p.json('merge-state-A.json')).toMatchObject({ current: 'fill', steps_done: ['merge', 'gates', 'done'], lock_released: { pid: expect.any(Number) } });
    expect(p.find('A').t_merge).toBeUndefined();
    p.fill([]);
    const r = p.run('merge', 'A', '--resume', '--scratchpad', p.scratch);
    expect(r.code, r.out).toBe(0);
    expect(p.steps().map((x) => `${x.step} ${x.lock}`)).toEqual(['fill free']);
    expect(p.find('A')).toMatchObject({ status: 'done', t_merge: expect.any(String), merge_commit: p.g('rev-parse', 'develop') });
    expect(p.hasBranch('A')).toBe(false);
    expect(fs.existsSync(p.at('merge-state-A.json'))).toBe(false);
    // Cut off in the cleanup: the record is written and the state is gone, but the branch is still there.
    p.g('branch', 'queue/A', tip);
    const c = p.run('merge', 'A', '--resume', '--scratchpad', p.scratch);
    expect(c.out).toContain('A is done; nothing to resume.');
    expect(c.code).toBe(0);
    expect(p.hasBranch('A')).toBe(false);
  }, 180_000);
});
