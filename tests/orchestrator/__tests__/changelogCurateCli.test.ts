// =============================================================
// changelogCurateCli.test.ts: CHANGELOG-CURATE-1 smoke test of `ravenseat changelog` (cli/changelog.mjs) against a temp
// project: flagged lists the fragment merge left, fold --as writes the owner's line into CHANGELOG.md and deletes the
// fragment, drop deletes one. The rules themselves are unit tested in lib/__tests__/changelogFragCurate.test.ts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The child's env: the parent's without GIT_*, HOME and RAVENSEAT_* (hermeticEnv.test.ts), plus `extra`. */
const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return { ...env, ...extra };
};

describe('ravenseat changelog (cli/changelog.mjs against a temp project)', () => {
  const CLI = pathToFileURL(join(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'changelog.mjs')).href;
  let root: string;
  const run = (args: string[]) =>
    spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `await (await import(${JSON.stringify(CLI)})).cmdChangelog();`, 'queue.mjs', 'changelog', ...args],
      {
        env: childEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: root, QUEUE_GIT: root, QUEUE_TIME_LOG: join(root, 'times.jsonl') }),
        encoding: 'utf8',
      },
    );

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'queue-changelog-'));
    mkdirSync(join(root, 'changelog.d'));
    writeFileSync(join(root, 'changelog.d', 'T-1.md'), 'Changed: the test suite runs faster (T-1).\n');
    writeFileSync(join(root, 'changelog.d', 'T-2.md'), 'Changed: CI runs on every push.\n');
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## Unreleased\n\n## 1.0.0\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('flagged lists both with the reason; fold --as writes the owner line and deletes the fragment; drop deletes', () => {
    const listed = run(['flagged']);
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain('CHANGELOG FLAGGED: 2 of 2 fragment(s) in changelog.d/ wait for the release step.');
    expect(listed.stdout).toContain('why: "The test suite runs faster.": own tests');

    const folded = run(['fold', 'T-1', '--as', 'Changed: Gates finish sooner, so a merge waits less.']);
    expect(folded.stderr).toBe('');
    expect(folded.status).toBe(0);
    expect(folded.stdout).toMatch(/^FOLDED: changelog\.d\/T-1\.md into CHANGELOG\.md/);
    expect(readFileSync(join(root, 'CHANGELOG.md'), 'utf8')).toContain('### Changed\n- Gates finish sooner, so a merge waits less.');
    expect(existsSync(join(root, 'changelog.d', 'T-1.md'))).toBe(false);

    const dropped = run(['drop', 'changelog.d/T-2.md']);
    expect(dropped.status).toBe(0);
    expect(existsSync(join(root, 'changelog.d', 'T-2.md'))).toBe(false);
    expect(run(['flagged']).stdout).toContain('CHANGELOG: no flagged fragment in changelog.d/ (0 fragment(s) there).');
  });

  it('refuses a path outside changelog.d/, a missing fragment and a bad --as line, and changes nothing', () => {
    const before = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
    expect(run(['drop', '../CHANGELOG']).status).not.toBe(0);
    expect(run(['fold', 'NOPE-1']).stderr).toMatch(/No fragment changelog\.d\/NOPE-1\.md/);
    const bad = run(['fold', 'T-1', '--as', 'just words']);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toMatch(/NOT FOLDED: changelog\.d\/T-1\.md/);
    expect(readFileSync(join(root, 'CHANGELOG.md'), 'utf8')).toBe(before);
    expect(existsSync(join(root, 'changelog.d', 'T-1.md'))).toBe(true);
  });
});
