// =============================================================
// gatePrecheckLint.test.ts: a green precheck says plainly when lint did not run (PRECHECK-LINT-1, PL-FINDING-45).
//
// PL-FINDING-45: `ravenseat gates --precheck` printed `PRECHECK GREEN in 0 s` while eslint was red on a new, changed
// file. The cause was gates.precheck [] (no check ran, fixed in PRE-LINT: the line says OFF). The same blind spot stays
// whenever the checks that ran do not lint: a custom gates.precheck without a lint check, or the standard checks in a
// project with an eslint config but no local eslint. Then the precheck is GREEN on what it ran, and it says plainly that
// lint did not run and how to run it. Locks: (1) the lint state in runPrecheck's result; (2) the lines; (3) end to end
// in a git fixture: a new committed file with a lint error is in the changed set, a lint check makes it RED, and
// without a lint check the final line never claims a plain GREEN.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { checksFrom, precheckLines, runPrecheck } from '../../../../plugin/scripts/orchestrator/lib/gatePrecheck';

const nothing = () => false;
const green = () => ({ status: 0, out: '' });

/** The child's env: the parent's without GIT_*, HOME and RAVENSEAT_* (hermeticEnv.test.ts), plus `extra`. */
const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return { ...env, ...extra };
};

describe('the lint state of a precheck', () => {
  it('code changed and no check that ran lints: lint "not run", and the lines say so plainly', async () => {
    const checks = checksFrom({ precheck: [{ name: 'syntax', command: 'node --check {file}', files: ['*.js'] }] }, nothing);
    const r = await runPrecheck({ checks, changed: ['lib/new.js'], run: green });
    expect(r).toMatchObject({ ok: true, status: 'GREEN', lint: 'not run' });
    const lines = precheckLines(r, { changedCount: 1, base: 'main', totalSec: 0 });
    expect(lines.join('\n')).toMatch(/^lint +NOT RUN \(no check that ran lints the 1 changed code file\(s\)/m);
    expect(lines.at(-1)).toMatch(/^PRECHECK GREEN in 0 s WITHOUT LINT: .*lint did not run/);
  });
  it('a lint check that ran green: lint "ran", the plain GREEN line', async () => {
    const checks = checksFrom({ precheck: [{ name: 'eslint', command: 'npx eslint {changed}', files: ['*.js'] }] }, nothing);
    const r = await runPrecheck({ checks, changed: ['lib/new.js'], run: green });
    expect(r).toMatchObject({ status: 'GREEN', lint: 'ran' });
    const lines = precheckLines(r, { changedCount: 1, base: 'main', totalSec: 2 });
    expect(lines.join('\n')).not.toMatch(/WITHOUT LINT|^lint +NOT RUN/m);
    expect(lines.at(-1)).toMatch(/^PRECHECK GREEN in 2 s: /);
  });
  it('a lint check found by its name or its command (npm run lint, biome, ruff)', async () => {
    for (const c of [{ name: 'style', command: 'npm run lint' }, { name: 'lint', command: 'node tools/check.js' }, { command: 'npx biome check {changed}' }, { command: 'ruff check {changed}' }]) {
      const r = await runPrecheck({ checks: checksFrom({ precheck: [c] }, nothing), changed: ['a.ts'], run: green });
      expect(r.lint, JSON.stringify(c)).toBe('ran');
    }
  });
  it('only non-code files changed: nothing to lint, the plain GREEN line', async () => {
    const r = await runPrecheck({ checks: checksFrom({ precheck: [{ command: 'markdownlint-free-check {changed}' }] }, nothing), changed: ['README.md'], run: green });
    expect(r).toMatchObject({ status: 'GREEN', lint: 'no code' });
    expect(precheckLines(r, { changedCount: 1, base: 'main', totalSec: 0 }).at(-1)).toMatch(/^PRECHECK GREEN in 0 s: /);
  });
  it('the standard checks with an eslint config but no local eslint: lint "not run"', async () => {
    const has = (f: string) => f === 'eslint.config.js';
    const r = await runPrecheck({ checks: checksFrom({ precheck: null }, has), changed: ['src/x.mjs'], run: green });
    expect(r.results.map((x: { name: string }) => x.name)).toEqual(['syntax (node --check)']);
    expect(r).toMatchObject({ status: 'GREEN', lint: 'not run' });
  });
  it('a red check stays RED, and a lint check stopped by it is not counted as run', async () => {
    const checks = checksFrom({ precheck: [{ name: 'syntax', command: 'node --check {file}' }, { name: 'eslint', command: 'eslint {changed}' }] }, nothing);
    const r = await runPrecheck({ checks, changed: ['a.js'], run: (c: string) => (c.startsWith('node') ? { status: 1, out: 'SyntaxError' } : green()) });
    expect(r).toMatchObject({ ok: false, status: 'RED', lint: 'not run' });
    expect(precheckLines(r, { changedCount: 1, base: 'main', totalSec: 0 }).at(-1)).toMatch(/^PRECHECK RED at "syntax"/);
  });
});

describe('gates.mjs --precheck: a lint error in a new committed file (end to end)', () => {
  const gates = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'gates.mjs');
  const eslint = path.resolve(__dirname, '..', '..', '..', '..', 'node_modules', 'eslint', 'bin', 'eslint.js');
  it('the new file is in the changed set: a lint check is RED; without one the final line is never a plain GREEN', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-precheck-nolint-'));
    try {
      const sh = (...a: string[]) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env: childEnv({}) });
      sh('init', '-q', '-b', 'main');
      sh('config', 'user.email', 't@example.com');
      sh('config', 'user.name', 'test');
      const config = (precheck: unknown) =>
        fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', gates: { quick: [], full: [], precheck } }));
      fs.writeFileSync(path.join(root, 'eslint.config.mjs'), "export default [{ rules: { 'no-unused-vars': 'error' } }];\n");
      fs.writeFileSync(path.join(root, '.gitignore'), 'queue.config.json\n');
      sh('add', '-A');
      sh('commit', '-q', '-m', 'init');
      sh('checkout', '-q', '-b', 'queue/N');
      // The finding's shape: a new file, committed on the track branch, syntax fine and lint red.
      fs.mkdirSync(path.join(root, 'lib'));
      fs.writeFileSync(path.join(root, 'lib', 'contextPack.js'), 'const unused = 1;\nmodule.exports = { a: 2 };\n');
      sh('add', '-A');
      sh('commit', '-q', '-m', 'new file');
      const env = childEnv({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_TIME_LOG: `${root}-times.jsonl` });
      const run = () => spawnSync(process.execPath, [gates, '--precheck'], { cwd: root, encoding: 'utf8', env });

      // A lint check on {changed}: the new committed file is linted, RED, exit 1.
      config([{ name: 'eslint', command: `"${process.execPath}" "${eslint}" {changed}`, files: ['*.js'] }]);
      const red = run();
      expect(red.status, red.stdout + red.stderr).toBe(1);
      expect(red.stdout).toMatch(/^precheck: 1 changed file\(s\) against main/m);
      expect(red.stdout).toContain("'unused' is assigned a value but never used");
      expect(red.stdout).toMatch(/PRECHECK RED at "eslint"/);

      // The standard checks with the eslint config but no local eslint in the fixture: only the syntax check runs. The
      // final line says plainly that lint did not run; exit stays 0 (nothing that ran is red).
      config(null);
      const nolint = run();
      expect(nolint.status, nolint.stdout + nolint.stderr).toBe(0);
      expect(nolint.stdout).toMatch(/^syntax \(node --check\) +GREEN/m);
      expect(nolint.stdout).toMatch(/^lint +NOT RUN/m);
      expect(nolint.stdout).toMatch(/PRECHECK GREEN in \d+ s WITHOUT LINT: /);
      expect(nolint.stdout).not.toMatch(/PRECHECK GREEN in \d+ s: /);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(`${root}-times.jsonl`, { force: true });
    }
  });
});
