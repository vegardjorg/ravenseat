// quotepathNames.e2e.test.ts (cicd-RV47, QUOTEPATH-2 review light L1): the behaviour the GATE-23 source scan
// (tests/guards/gate-23.test.mjs) stands in for. A path with a non-ASCII letter comes back from git's path lists as
// written when the runner sets core.quotepath=off (lib/queueGit.js makeGit, the shared runner the scan trusts), and
// C-quoted without it, so a path rule would never match it. Runs git in a temporary repo: an end-to-end file.
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const G = require('../../../../plugin/scripts/orchestrator/lib/queueGit.js');

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('a non-ASCII file name in a git path list', { timeout: 60_000 }, () => {
  it('makeGit lists it as written; plain git C-quotes it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-quotepath-'));
    dirs.push(dir);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    git('init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'a\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    const name = 'src/blåbær-ø.js';
    fs.writeFileSync(path.join(dir, name), 'b\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'two');
    const run = G.makeGit(dir);
    const listed = String(run(['diff', '--name-only', 'HEAD~1', 'HEAD'])).split(/\r?\n/).filter(Boolean);
    expect(listed).toEqual([name]);
    expect(String(run(['ls-files'])).split(/\r?\n/).filter(Boolean)).toContain(name);
    // Without core.quotepath=off the same list holds a C-quoted name that no path rule matches.
    const quoted = git('-c', 'core.quotepath=on', 'diff', '--name-only', 'HEAD~1', 'HEAD').trim();
    expect(quoted).not.toBe(name);
    expect(quoted.startsWith('"')).toBe(true);
  });
});
