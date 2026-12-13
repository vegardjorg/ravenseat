// =============================================================
// queueCloudTracks-collect.test.ts: the cloud settings, cloud off, cloud collect, what stops cloud-go and
// merge removing the cloud branch, split from queueCloudTracks.test.ts (TEST-SPLIT-1). The pure parts (settings parser,
// setup script, cost figures) are in queueCloudTracksLogic.test.ts.
//
// Everything outward is a fake: a temporary bare origin and a small script for `claude`. No real session starts here.
// A task that only needs to be out in the cloud before the step under test is seeded through seedQueue with the same
// lib call `cloud start` makes (cloudStart); one test still runs the real `cloud start`.
// =============================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildQueue, seedQueue } from '../../__tests__/helpers/seedQueue';
import { o, project, registerCleanup, type Task } from './helpers/queueCloudTracksProject';

registerCleanup();

const LQ = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  cloudStart: (queue: object, ids: string[], opts: object) => { error?: string };
};
const PROJECTS = { app: { title: 'App', prefixes: [] } };

/** The queue `cloud start <id> --force` leaves, one start per id (as separate commands, so no bundle). */
function seedStarted(p: ReturnType<typeof project>, tasks: Task[], started: string[]) {
  const queue = buildQueue({ tasks, projects: PROJECTS });
  for (const id of started) {
    const r = LQ.cloudStart(queue, [id], { force: true });
    if (r.error) throw new Error(r.error);
  }
  seedQueue(p.folder, { tasks: queue.tasks, projects: PROJECTS });
  for (const id of started) {
    expect(p.task(id).status).toBe('picked');
    expect(p.task(id).cloud).toBeDefined();
    // The lib read this process's config for the branch; the CLI in the temporary repo uses the default prefix.
    expect(p.task(id).branch).toBe(`queue/${id}`);
  }
}

describe('the settings', () => {
  it('cloud set writes one setting and keeps the rest; a bad value changes nothing; settings shows it, also while off', () => {
    const p = project([o('A')], { features: { cloud: false }, maxConcurrent: 2, cloud: { maxSessions: 2 } });
    expect(p.run('cloud', 'set', 'collect', 'off').code).toBe(0);
    const c = JSON.parse(fs.readFileSync(p.configFile, 'utf8'));
    expect(c.cloud).toEqual({ maxSessions: 2, collect: 'off' });
    expect(c.maxConcurrent).toBe(2);
    const before = fs.readFileSync(p.configFile, 'utf8');
    const bad = p.run('cloud', 'set', 'collect', 'sometimes');
    expect(bad.code).toBe(1);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
    const j = JSON.parse(p.run('cloud', 'settings', '--json').out);
    expect(j.on).toBe(false);
    expect(j.settings.find((s: { key: string }) => s.key === 'collect').value).toBe('off');
    expect(p.run('cloud', 'settings').out).toMatch(/maxSessions/);
  }, 60_000);

  it('cloud.bundleMax decides the size of the bundles', () => {
    const tasks = ['A', 'B', 'C'].map((id) => o(id, { domain: 'same' }));
    const size = (p: ReturnType<typeof project>) =>
      Math.max(...JSON.parse(p.run('cloud-bundles', '--json').out).bundles.map((b: { ids: string[] }) => b.ids.length));
    expect(size(project(tasks, { cloud: { bundleMax: 1 } }))).toBe(1);
  }, 60_000);
});

describe('off hides it, but what is out there is not lost', () => {
  it('cloud off keeps the settings and names the tasks still out; check and cancel work while off; the pulse says so', () => {
    const p = project([o('A'), o('B')], { cloud: { collect: 'off' } });
    seedStarted(p, [o('A'), o('B')], ['A']);
    const off = p.run('cloud', 'off');
    expect(off.out).toMatch(/Still out there: A/);
    expect(JSON.parse(fs.readFileSync(p.configFile, 'utf8')).cloud.collect).toBe('off');
    expect(p.run('cloud', 'check').code).toBe(0);
    expect(p.run('orchestrator', 'pulse').out).toMatch(/Cloud is off, but still out there: A/);
    expect(p.run('cloud', 'cancel', 'A').code).toBe(0);
    expect(p.task('A').cloud).toBeUndefined();
    // Nothing out there: off says nothing in the pulse.
    fs.rmSync(path.join(p.folder, 'cloud-check.json'), { force: true });
    expect(p.run('orchestrator', 'pulse').out).not.toMatch(/still out there/);
    // And a start is still refused while it is off.
    p.run('cloud', 'start', 'B');
    expect(p.task('B').cloud).toBeUndefined();
  }, 120_000);
});

describe('cloud collect', () => {
  it('check says what comes next, by the setting', () => {
    // One repo and one finished branch; check reads cloud.collect from the config file on each run.
    const p = project([o('A')]);
    seedStarted(p, [o('A')], ['A']);
    p.cloudPush('queue/A', 'lib/A.ts', 'CLOUD-DONE A');
    const line = (collect: string) => {
      fs.writeFileSync(p.configFile, JSON.stringify({ features: { cloud: true }, cloud: { collect } }));
      return p.run('cloud', 'check').out;
    };
    expect(line('off')).not.toContain('cloud collect');
    expect(line('ask')).toMatch(/once the owner says yes: .*cloud collect A/);
    expect(line('auto')).toMatch(/Run now .*cloud collect A/);
  }, 120_000);

  it('--dry-run changes nothing; a real run brings the finished one home and leaves the other in the cloud', () => {
    const p = project([o('A'), o('B')], { gates: { quick: ['node -e "process.exit(0)"'] } });
    // The real `cloud start` runs of this file; the other tests seed the state it leaves.
    expect(p.run('cloud', 'start', 'A', '--force').code).toBe(0);
    expect(p.task('A').status).toBe('picked');
    expect(p.task('A').cloud).toBeDefined();
    p.run('cloud', 'start', 'B', '--force');
    const sha = p.cloudPush('queue/A', 'lib/A.ts', 'CLOUD-DONE A');
    p.cloudPush('queue/B', 'lib/B.ts', null);

    const dry = p.run('cloud', 'collect', '--dry-run');
    expect(dry.out).toMatch(/Would collect A/);
    expect(p.task('A').status).toBe('picked');

    const r = p.run('cloud', 'collect');
    expect(`${r.out}${r.error}`).toMatch(/Gates GREEN/);
    expect(r.code).toBe(0);
    expect(p.task('A').status).toBe('review');
    expect(p.task('B').status).toBe('picked');
    expect(fs.existsSync(path.join(p.repo, '.claude', 'worktrees', 'cloud-A', 'lib', 'A.ts'))).toBe(true);
    // The evidence store is gate-evidence.json plus the run files in gate-evidence.d/ (EVIDENCE-LOCK-1): read every file.
    const store = fs
      .readdirSync(p.folder, { recursive: true })
      .map(String)
      .filter((f) => /evidence/i.test(f) && fs.statSync(path.join(p.folder, f)).isFile());
    expect(store.length).toBeGreaterThan(0);
    expect(store.map((f) => fs.readFileSync(path.join(p.folder, f), 'utf8')).join('\n')).toContain(sha);
    p.g(['worktree', 'remove', '--force', path.join(p.repo, '.claude', 'worktrees', 'cloud-A')]);
  }, 180_000);

  it('red gates stop that task with a non-zero exit, and nothing is merged', () => {
    const p = project([o('A')], { gates: { quick: ['node -e "process.exit(1)"'] } });
    seedStarted(p, [o('A')], ['A']);
    p.cloudPush('queue/A', 'lib/A.ts', 'CLOUD-DONE A');
    const before = p.g(['rev-parse', 'main']);
    const r = p.run('cloud', 'collect');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Stopped: A/);
    expect(p.g(['rev-parse', 'main'])).toBe(before);
    p.g(['worktree', 'remove', '--force', path.join(p.repo, '.claude', 'worktrees', 'cloud-A')]);
  }, 180_000);

  it('says so when nothing has finished', () => {
    const p = project([o('A')]);
    seedStarted(p, [o('A')], ['A']);
    const r = p.run('cloud', 'collect');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/Nothing finished/);
  }, 60_000);
});

describe('cloud-go says what would stop it before the owner leaves', () => {
  const ahead = (p: ReturnType<typeof project>) => {
    fs.writeFileSync(path.join(p.repo, 'local.txt'), 'x\n');
    p.g(['add', '--', 'local.txt']);
    p.g(['commit', '-q', '-m', 'not pushed']);
  };

  it('--dry-run warns about an unpushed base, and a real run stops', () => {
    const p = project([o('A')]);
    ahead(p);
    const dry = p.script('cloud-go.mjs', ['--dry-run']);
    expect(dry.code).toBe(0);
    expect(dry.out).toMatch(/1 commit\(s\) not on origin/);
    const real = p.script('cloud-go.mjs', []);
    expect(real.code).toBe(1);
    expect(real.out).toMatch(/Nothing started/);
    expect(p.task('A').status).not.toBe('picked');
  }, 60_000);
});

describe('merge removes the cloud branch', () => {
  const mergeAll = (config: object) => {
    const p = project([o('A')], { gates: { quick: ['node -e "process.exit(0)"'] }, ...config });
    seedStarted(p, [o('A')], ['A']);
    p.cloudPush('claude/A', 'lib/A.ts', 'CLOUD-DONE A');
    const c = p.run('cloud', 'collect');
    expect(`${c.out}${c.error}`).toMatch(/Gates GREEN/);
    p.g(['config', 'user.name', 'Project Owner']);
    p.g(['config', 'user.email', 'owner@ravenseat.dev']);
    const wt = path.join(p.repo, '.claude', 'worktrees', 'cloud-A');
    const m = p.run('merge', 'A', '--scratchpad', wt);
    expect(m.code, `${m.out}${m.error}`).toBe(0);
    const out = `${m.out}${m.error}`;
    return { out, listed: p.g(['ls-remote', '--heads', 'origin', 'claude/A']), status: p.task('A').status };
  };

  it('removes it from the remote after a whole merge', () => {
    const r = mergeAll({});
    expect(r.status).toBe('done');
    expect(r.out).toMatch(/Cloud branch: claude.A removed/);
    expect(r.listed).toBe('');
  }, 240_000);

  it('cloud.deleteBranch false keeps it', () => {
    const r = mergeAll({ cloud: { deleteBranch: false } });
    expect(r.status).toBe('done');
    expect(r.listed).not.toBe('');
  }, 240_000);
});
