// =============================================================
// countFail.test.ts: COUNT-FAIL-1 through the real entries, one run each.
//
// Locks: (1) push-check says "could not count" and BLOCKED, never READY or 0, when `git rev-list --count` fails;
// (2) `ravenseat receive` names a reviewer a signal asked for that is blocked, also in its summary.
// The rules: lib/__tests__/ownCommitsHold.test.ts and lib/__tests__/queueHelpers.test.ts. Temporary repos only.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanGitEnv, copyRepoWithOrigin } from './fixtures/gitTemplate';
import { OK_GATE, project, PUSH_CHECK, registerTempCleanup } from './helpers/gitSurfaceProject';

registerTempCleanup();
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'count-fail-cli-')));
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('COUNT-FAIL-1: the real entries', () => {
  it('push-check is READY when git counts, and says could not count and BLOCKED when it cannot', () => {
    const work = path.join(root, 'work');
    copyRepoWithOrigin(work, path.join(root, 'origin.git'), { files: { 'a.txt': 'a\n' } });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'docs: a note'], { cwd: work, env: cleanGitEnv(), windowsHide: true });
    const config = path.join(root, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', remote: 'origin', branchPrefix: 'queue/', push: { mode: 'owner', minTasks: 0 } }));
    // Only the count fails, as a git that dies on that one call.
    const preload = path.join(root, 'no-count.cjs');
    fs.writeFileSync(
      preload,
      "const cp = require('node:child_process');\nconst real = cp.execFileSync;\n" +
        "cp.execFileSync = (file, args, o) => {\n  if (Array.isArray(args) && args.includes('rev-list') && args.includes('--count')) throw new Error('no count');\n  return real(file, args, o);\n};\n",
    );
    const env = cleanGitEnv({ QUEUE_ROOT: work, QUEUE_FOLDER: path.join(root, 'q'), QUEUE_CONFIG: config, QUEUE_GIT: work, QUEUE_TIME_LOG: path.join(root, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(root, 'transcripts') });
    const pushCheck = (node: string[], ...args: string[]) => {
      const r = spawnSync(process.execPath, [...node, PUSH_CHECK, ...args], { encoding: 'utf8', env, cwd: work, windowsHide: true });
      return `${r.stdout}${r.stderr}`;
    };
    expect(pushCheck([])).toContain('Verdict: READY');
    const failed = pushCheck(['--require', preload]);
    expect(failed).toMatch(/Verdict: BLOCKED \(.*could not count the commits origin\/main has that are not in main/);
    expect(failed).toContain('NB: could not count');
    expect(failed).toContain('/ could not count the commits unpushed');
    expect(failed).not.toMatch(/READY|\b0 (?:in total|commit\(s\))/);
    expect(JSON.parse(pushCheck(['--require', preload], '--json'))).toMatchObject({ commits_total: null, back_origin: null, batch: { commits: null, verdict: 'BLOCKED' } });
  }, 60_000);

  it('receive names the blocked reviewer a signal asked for, above and in the summary', () => {
    const p = project(
      { gates: { quick: [OK_GATE] }, review: { classK: false, signals: { auth: { reviewer: 'mine' } } }, helpers: { mine: { source: 'custom', path: 'agents/mine.md' } } },
      { 'src/Login.tsx': 'export const go = () => supabase.auth.signInWithPassword({ email, password });\n' },
    );
    const r = p.run(['receive', 'A']);
    const lines = r.all.split(/\r?\n/).filter((l) => l.startsWith('REVIEWER BLOCKED: '));
    expect(lines, r.all).toHaveLength(2);
    expect(lines[0]).toMatch(/asked for but not started: mine \(signal auth/);
    expect(r.all).not.toContain('No reviewer: ');
  }, 60_000);
});
