// =============================================================
// commitSignGit.test.ts: ravenseat's commits under commit signing with a real git, and the doctor row (GIT-SIGN-1).
//
// Locks, in temporary repos with the caller's GIT_* stripped (the test run itself sets commit.gpgsign=false through
// GIT_CONFIG_*, scripts/test-env.mjs): (1) with commit.gpgsign=true and a signer that cannot run, a ravenseat commit
// (lib/commitSign.js commitRun) stops within seconds with a COMMIT SIGNING line, not a time-out; (2) a configured trailer
// lands on the merge commit built from ravenseat's merge message (lib/batchMerge.js messageFor); (3) `ravenseat doctor`
// has a commit-signing row that names the setting. The pure logic is in lib/__tests__/commitSign.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const CS = require('../../../plugin/scripts/orchestrator/lib/commitSign.js') as any;
const BM = require('../../../plugin/scripts/orchestrator/lib/batchMerge.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const PLUGIN = path.resolve(__dirname, '..', '..', '..', 'plugin');
const QUEUE = path.join(PLUGIN, 'scripts', 'orchestrator', 'queue.mjs');
const MERGE_TRACK = path.join(PLUGIN, 'scripts', 'orchestrator', 'merge-track.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

/** The env without the caller's GIT_* (so the repo's own commit.gpgsign counts) and without QUEUE_* / RAVENSEAT_*. */
const gitEnv = (set: Record<string, string | undefined> = {}) =>
  cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));

function repo(config: [string, string][] = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-commit-sign-'));
  temporary.push(root);
  const env = gitEnv();
  const g = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Fake Owner');
  g('config', 'user.email', 'fake-owner@yourdomain.test');
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  g('add', 'README.md');
  g('commit', '-q', '-m', 'start');
  for (const [k, v] of config) g('config', k, v);
  return { root, env, g };
}

describe('a ravenseat commit with commit.gpgsign=true and no usable signer', () => {
  it('stops within seconds with a line that names signing', () => {
    const { root, env } = repo([
      ['commit.gpgsign', 'true'],
      ['gpg.program', 'fake-no-such-signer'],
    ]);
    const t0 = Date.now();
    const r = CS.commitRun(['commit', '-q', '--allow-empty', '-m', 'saved work'], { cwd: root, env, cfg: {}, what: 'the save commit' });
    const ms = Date.now() - t0;
    expect(r.status).not.toBe(0);
    expect(r.signing).toMatch(/^COMMIT SIGNING FAILED: the save commit could not be signed \(commit\.gpgsign=true, gpg\.format=openpgp\)/);
    expect(r.signing).toMatch(/git config commit\.gpgsign false/);
    expect(r.signing).not.toMatch(/did not finish/);
    expect(ms).toBeLessThan(10_000);
  }, 60_000);

  it('a commit with signing off runs as before, with no signing line', () => {
    const { root, env } = repo();
    const r = CS.commitRun(['commit', '-q', '--allow-empty', '-F', '-'], { cwd: root, env, input: 'plain\n' });
    expect(r.status).toBe(0);
    expect(r.signing).toBeNull();
  }, 60_000);
});

describe('the configured trailer on ravenseat\'s merge commit', () => {
  it('appears on the merge commit made from messageFor', () => {
    const { root, env, g } = repo();
    g('switch', '-q', '-c', 'queue/X');
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
    g('add', 'a.txt');
    g('commit', '-q', '-m', 'work');
    g('switch', '-q', 'main');
    const cfg = { commits: { trailers: ['Signed-off-by: Fake Owner <fake-owner@yourdomain.test>'] } };
    const message = BM.messageFor({ branch: 'queue/X' }, { into: 'main', config: cfg });
    const r = CS.commitRun(['merge', '--no-ff', '-m', message, 'queue/X'], { cwd: root, env, cfg, what: 'the merge commit' });
    expect(r.status).toBe(0);
    const trailers = g('log', '-1', '--format=%(trailers:only)').trim();
    expect(trailers).toBe('Signed-off-by: Fake Owner <fake-owner@yourdomain.test>');
    expect(g('log', '-1', '--format=%s').trim()).toBe("Merge branch 'queue/X'");
  }, 60_000);
});

/** A temp repo with a queue and one track branch queue/X (no issue link), for a solo merge-track.mjs run. */
function trackRepo(config: object, gitConfig: [string, string][] = []) {
  const { root, g } = repo();
  const data = path.join(root, '.queue-data');
  seedQueue(data);
  const configFile = path.join(data, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', identity: { allow: ['fake-owner@yourdomain.test'] }, ...config }));
  fs.writeFileSync(path.join(root, '.git', 'info', 'exclude'), '.queue-data/\n');
  g('switch', '-q', '-c', 'queue/X');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  g('add', 'a.txt');
  g('commit', '-q', '-m', 'work');
  g('switch', '-q', 'main');
  for (const [k, v] of gitConfig) g('config', k, v);
  const env = gitEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_GIT: root, QUEUE_TIME_LOG: path.join(data, 'times.jsonl') });
  const mergeTrack = () => {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [MERGE_TRACK, 'queue/X', '--keep-worktree'], { cwd: root, env, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, ms: Date.now() - t0 };
  };
  return { root, g, mergeTrack };
}

describe('merge-track.mjs: a solo merge with commits.trailers and with signing', () => {
  it('a task with no issue link gets the configured trailer on its merge commit', () => {
    const p = trackRepo({ commits: { trailers: ['Signed-off-by: Fake Owner <fake-owner@yourdomain.test>'] } });
    const r = p.mergeTrack();
    expect(r.code, r.out).toBe(0);
    expect(p.g('log', '-1', '--format=%s').trim()).toBe("Merge branch 'queue/X'");
    // GITFLOW-1: the Queue-Task trailer joins the same closing trailer block, after the configured one.
    expect(p.g('log', '-1', '--format=%(trailers:only)').trim()).toBe('Signed-off-by: Fake Owner <fake-owner@yourdomain.test>\nQueue-Task: X');
    expect(p.g('log', '-1', '--format=%(trailers:key=Queue-Task,valueonly)').trim()).toBe('X');
  }, 120_000);

  it('a signing failure in the merge commit stops within seconds with the COMMIT SIGNING line', () => {
    const p = trackRepo({}, [
      ['commit.gpgsign', 'true'],
      ['gpg.program', 'fake-no-such-signer'],
    ]);
    const head = p.g('rev-parse', 'HEAD').trim();
    const r = p.mergeTrack();
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/COMMIT SIGNING FAILED: the merge commit could not be signed \(commit\.gpgsign=true, gpg\.format=openpgp\)/);
    expect(r.out).toMatch(/git config commit\.gpgsign false/);
    expect(p.g('rev-parse', 'HEAD').trim()).toBe(head);
    expect(r.ms).toBeLessThan(60_000);
  }, 120_000);
});

describe('ravenseat doctor: the commit-signing row', () => {
  it('names commit.gpgsign and the format', () => {
    const { root } = repo([
      ['commit.gpgsign', 'true'],
      ['gpg.format', 'ssh'],
    ]);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-commit-sign-home-'));
    temporary.push(home);
    const data = path.join(root, 'data');
    seedQueue(data);
    const configFile = path.join(root, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', loadGuard: { minFreeMemoryPct: null } }));
    const env = gitEnv({
      QUEUE_ROOT: root,
      QUEUE_FOLDER: data,
      QUEUE_CONFIG: configFile,
      QUEUE_GIT: root,
      QUEUE_HOOKS: path.join(PLUGIN, 'hooks', 'hooks.json'),
      QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
      QUEUE_DOCTOR_CHECKS: 'checkCommitSigning',
      HOME: home,
      USERPROFILE: home,
    });
    const r = spawnSync(process.execPath, [QUEUE, 'doctor', '--json'], { encoding: 'utf8', env, cwd: root });
    const rows = (JSON.parse(r.stdout) as { checks: { name: string; status: string; message: string; fix: string | null }[] }).checks.filter(
      (c) => c.name === 'commit-signing',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('WARN');
    expect(rows[0].message).toMatch(/commit\.gpgsign=true \(gpg\.format ssh, signing key not set\)/);
    expect(rows[0].fix).toMatch(/git config commit\.gpgsign false/);
  }, 60_000);
});
