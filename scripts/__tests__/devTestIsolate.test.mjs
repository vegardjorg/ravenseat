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
  // The real path: on macOS the temp folder is reached through a link (/var), and a script started through it is not "main".
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'devtest-isolate-')));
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
  // The scripts with what they load at start (the plugin modules: trackDiff.js, and projectRoot.js for the start guard).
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
    'scripts/lib/testWidth.mjs',
    'plugin/scripts/orchestrator/lib/trackDiff.js',
    'plugin/scripts/orchestrator/lib/projectRoot.js',
    'plugin/scripts/orchestrator/lib/productNames.js',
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

// BOARD-QA-READY-1: board QA keeps Playwright to its own folder and installs it there when it is missing. Run on a copy
// of the scripts with a fake npm on PATH, so nothing is downloaded and an installed Playwright does not matter.
describe('tools/board-qa/qa.mjs installs Playwright into its own folder on the first run', () => {
  const QA = path.join(ROOT, 'tools', 'board-qa');
  const INSTALLS = `fs.mkdirSync('node_modules/playwright', { recursive: true });
fs.writeFileSync('node_modules/playwright/package.json', JSON.stringify({ name: 'playwright', type: 'module', exports: './index.mjs' }));
fs.writeFileSync('node_modules/playwright/index.mjs', 'export const chromium = {};');`;

  /** A copy of board-qa with a stub seed that fails (the run stops there) and a fake npm that records its call. */
  function lab(npmBody) {
    const root = tmp();
    const here = path.join(root, 'tools', 'board-qa');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(here, { recursive: true });
    fs.mkdirSync(bin);
    for (const f of ['qa.mjs', 'package.json']) fs.copyFileSync(path.join(QA, f), path.join(here, f));
    fs.writeFileSync(path.join(here, 'seed-demo.mjs'), 'process.exit(7);\n');
    const js = path.join(bin, 'fake-npm.cjs');
    const seen = path.join(root, 'npm.json');
    fs.writeFileSync(js, `const fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));\n${npmBody}\n`);
    fs.writeFileSync(path.join(bin, 'npm.cmd'), `@"${process.execPath}" "${js}" %*\r\n`);
    fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
    const run = (extra = {}) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|BOARD_QA_.*)$/i.test(k)));
      return spawnSync(process.execPath, [path.join(here, 'qa.mjs')], { cwd: root, env: { ...env, PATH: bin, ...extra }, encoding: 'utf8', timeout: 50_000 });
    };
    return { here, run, npmCall: () => (fs.existsSync(seen) ? JSON.parse(fs.readFileSync(seen, 'utf8')) : null) };
  }

  it('missing: installs, says so, then runs; the second run installs nothing', () => {
    const l = lab(INSTALLS);
    const r = l.run();
    expect(r.stdout).toContain('Playwright is missing: installing it into');
    expect(r.stdout).toContain('Seeding the demo project');
    const call = l.npmCall();
    expect(fs.realpathSync(call.cwd)).toBe(fs.realpathSync(l.here));
    expect(call.args).toEqual(['install', '--no-package-lock', '--no-audit', '--no-fund']);
    const again = l.run();
    expect(again.stdout).not.toContain('Playwright is missing');
    expect(again.stdout).toContain('Seeding the demo project');
  });

  it('a failed install: exit 2, one line with the npm error, no run folder', () => {
    const l = lab("console.error('npm error code ENOTFOUND'); console.error('npm error network down'); process.exit(1);");
    const r = l.run();
    expect(r.status).toBe(2);
    expect(r.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^Playwright could not be installed .*npm error code ENOTFOUND/)]);
    expect(fs.existsSync(path.join(l.here, 'runs'))).toBe(false);
  });

  it('an install that ends well but leaves no Playwright: exit 2, one line', () => {
    const r = lab('').run();
    expect(r.status).toBe(2);
    expect(r.stderr.trim().split('\n')).toEqual([expect.stringContaining('Playwright could not be loaded after the install')]);
  });

  it('BOARD_QA_PLAYWRIGHT that does not load: exit 2 and no install', () => {
    const l = lab(INSTALLS);
    const r = l.run({ BOARD_QA_PLAYWRIGHT: path.join(l.here, 'nowhere') });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('BOARD_QA_PLAYWRIGHT');
    expect(l.npmCall()).toBe(null);
  });

  it('Playwright is no dependency of the repo', () => {
    expect(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).not.toContain('playwright');
  });
});
