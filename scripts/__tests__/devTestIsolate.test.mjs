// DEVTEST-ISOLATE-1 (owner 12.12): Ravenseat's own dev test suite (scripts/test-phases.mjs, scripts/test-changed.mjs,
// vitest.config.mjs) refuses with one line outside Ravenseat's repo, and the shipped plugin/ holds no test file.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { devRepoRefusal, DEV_REPO_NAME } from '../test-changed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const temps = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'devtest-isolate-'));
  temps.push(d);
  return d;
}
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

describe('devRepoRefusal: the dev scripts run only in the Ravenseat repo', () => {
  it('gives null in this repo', () => {
    expect(DEV_REPO_NAME).toBe('ravenseat');
    expect(devRepoRefusal(ROOT)).toBe(null);
  });

  it('gives one line naming the package found, or none', () => {
    const other = tmp();
    fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ name: 'my-app' }));
    const line = devRepoRefusal(other, 'test-phases');
    expect(line).toMatch(/^test-phases: refused: .*Ravenseat repository.*found "my-app".*your project's own test command\.$/);
    expect(line).not.toContain('\n');
    expect(devRepoRefusal(tmp())).toMatch(/^test-changed: refused: .*found none/);
  });
});

describe('a copy of the dev scripts in another project refuses before it runs anything', () => {
  // The scripts with what they load at start (trackDiff.js is test-changed's only plugin module at load time).
  const COPY = [
    'scripts/test-phases.mjs',
    'scripts/test-changed.mjs',
    'scripts/test-sequencer.mjs',
    'scripts/test-runs.mjs',
    'scripts/test-run-reporter.mjs',
    'scripts/test-pools.mjs',
    'scripts/codeScanner.mjs',
    'scripts/lib/e2eFiles.mjs',
    'scripts/test-load.mjs',
    'plugin/scripts/orchestrator/lib/trackDiff.js',
  ];
  function project() {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'my-app', private: true }));
    for (const f of COPY) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
    }
    return dir;
  }

  for (const script of ['test-phases', 'test-changed']) {
    it(`${script}.mjs exits 2 with one refusal line`, () => {
      const dir = project();
      const r = spawnSync(process.execPath, [path.join(dir, 'scripts', `${script}.mjs`), '--gate'], { cwd: dir, encoding: 'utf8', timeout: 60_000 });
      expect(r.status, r.stderr).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr.trim().split(/\r?\n/)).toEqual([expect.stringMatching(new RegExp(`^${script}: refused: .*found "my-app"`))]);
    });
  }
});

describe('vitest.config.mjs: loads in this repo, and finds test files under plugin/', () => {
  function inConfig(body) {
    const code = [`const c = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'vitest.config.mjs')).href)});`, body].join('\n');
    return spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
  }

  it('this repo: the config loads and plugin/ holds no test file', () => {
    const r = inConfig('console.log(JSON.stringify(c.pluginTestFiles()));');
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1))).toEqual([]);
  });

  it('pluginTestFiles names a test file, a __tests__ folder and a vitest config, never node_modules or dot folders', () => {
    const root = tmp();
    const put = (f) => {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), '');
    };
    for (const f of [
      'plugin/scripts/lib/a.js',
      'plugin/scripts/lib/a.test.ts',
      'plugin/x/__tests__/helper.js',
      'plugin/vitest.config.mjs',
      'plugin/node_modules/dep/b.test.js',
      'plugin/.cache/c.spec.mjs',
      'tests/orchestrator/__tests__/d.test.ts',
    ])
      put(f);
    const r = inConfig(`console.log(JSON.stringify(c.pluginTestFiles(${JSON.stringify(root)}).sort()));`);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').at(-1))).toEqual(['plugin/scripts/lib/a.test.ts', 'plugin/vitest.config.mjs', 'plugin/x/__tests__/']);
  });
});
