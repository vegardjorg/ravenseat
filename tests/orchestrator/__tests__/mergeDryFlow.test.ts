// =============================================================
// mergeDryFlow.test.ts: `ravenseat merge <id> --dry` merges nothing, and an unknown flag stops the merge (MERGE-DRY-1).
// 17.12: `ravenseat merge AUD-B3-2 --without-fill --dry` merged for real, since merge ignored the flag. One CLI smoke
// test against a temporary repo; the rules are unit tested in lib/__tests__/mergeFlags.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from './fixtures/gitTemplate';
import { cleanEnv } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'core.autocrlf=false'];
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* left for the OS */
    }
  }
});

describe('merge --dry and unknown flags (MERGE-DRY-1)', () => {
  it('--dry prints the plan and merges nothing; an unknown flag stops; the task is still in review', () => {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-merge-dry-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    copyRepo(repo, {
      branch: 'main',
      files: { 'README.md': 'init\n' },
      message: 'init',
      gitConfig: { 'user.name': 'queue-test', 'user.email': 'queue-test@queue-test.test' },
    });
    const gitEnv = cleanGitEnv();
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
    g(['checkout', '-q', '-b', 'queue/MD1']);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'change\n');
    fs.writeFileSync(path.join(repo, 'other.txt'), 'drift\n');
    g(['add', 'a.txt', 'other.txt']);
    g(['commit', '-q', '-m', 'MD1: change']);
    g(['checkout', '-q', 'main']);
    const mainBefore = g(['rev-parse', 'main']).trim();

    const tasks = [
      { id: 'MD1', title: 'Dry merge', domain: 'x', class: 'K', status: 'review', branch: 'queue/MD1', mission: 'Work.', value: 6, owned_files: ['a.txt'] },
    ];
    seedQueue(folder, { limits: { maxConcurrent: 5, maxDPlus: 1, maxPerDomain: 7, maxDb: 6 }, extra: { next_migr: 100 }, tasks });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ gateEvidence: { mode: 'off' }, review: { requireFindings: false }, baseGate: { enabled: false }, gitSurface: 'off' }));
    const env = cleanEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_WAIT: 'off',
      TZ: 'UTC',
    });
    const run = (args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: repo, timeout: 30_000 });
      return { code: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
    };
    const status = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks.find((t: { id: string }) => t.id === 'MD1').status;

    const typo = run(['merge', 'MD1', '--without-fill', '--dyr']);
    expect(typo.code, typo.out).not.toBe(0);
    expect(typo.out).toContain('does not know --dyr; nothing was done');
    expect(g(['rev-parse', 'main']).trim()).toBe(mainBefore);

    const dry = run(['merge', 'MD1', '--without-fill', '--dry']);
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toContain('DRY RUN:');
    expect(dry.out).toMatch(/ownership drift \(a warning\): 1 file\(s\) outside owned_files: other\.txt/);
    expect(dry.out).toContain('steps: merge-track -> gates -> base gate -> done');
    expect(g(['rev-parse', 'main']).trim()).toBe(mainBefore);
    expect(fs.existsSync(path.join(repo, 'a.txt'))).toBe(false);
    expect(status()).toBe('review');
  }, 60_000);
});
