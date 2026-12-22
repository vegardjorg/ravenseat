// BOARD-QA-READY-1: `node tools/board-qa/qa.mjs` installs Playwright into its own folder when it is missing. Run on a copy
// of the scripts in a temp folder with a fake npm on PATH, so nothing is downloaded and an installed Playwright in
// tools/board-qa does not matter.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const QA = path.join(REPO, 'tools', 'board-qa');
const temps = [];
afterEach(() => {
  for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A copy of board-qa in <temp>/tools/board-qa, with a stub seed that fails (the run stops there), and a fake npm. */
function lab(npmBody) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-qa-ready-'));
  temps.push(root);
  const here = path.join(root, 'tools', 'board-qa');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(here, { recursive: true });
  fs.mkdirSync(bin);
  for (const f of fs.readdirSync(QA).filter((x) => x.endsWith('.mjs') || x === 'package.json')) fs.copyFileSync(path.join(QA, f), path.join(here, f));
  fs.writeFileSync(path.join(here, 'seed-demo.mjs'), 'process.exit(7);\n');
  const js = path.join(bin, 'fake-npm.cjs');
  fs.writeFileSync(js, `const fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(path.join(root, 'npm.json'))}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));\n${npmBody}\n`);
  fs.writeFileSync(path.join(bin, 'npm.cmd'), `@"${process.execPath}" "${js}" %*\r\n`);
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
  const run = (extra = {}) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|BOARD_QA_.*)$/i.test(k)));
    return spawnSync(process.execPath, [path.join(here, 'qa.mjs')], { cwd: root, env: { ...env, PATH: bin, ...extra }, encoding: 'utf8', timeout: 50000 });
  };
  const npmCall = () => (fs.existsSync(path.join(root, 'npm.json')) ? JSON.parse(fs.readFileSync(path.join(root, 'npm.json'), 'utf8')) : null);
  return { here, run, npmCall };
}

const INSTALLS = `fs.mkdirSync('node_modules/playwright', { recursive: true });
fs.writeFileSync('node_modules/playwright/package.json', JSON.stringify({ name: 'playwright', type: 'module', exports: './index.mjs' }));
fs.writeFileSync('node_modules/playwright/index.mjs', 'export const chromium = {};');`;

describe('board QA installs Playwright on the first run', () => {
  it('missing: installs into its own folder, says so, then runs; the second run installs nothing', () => {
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
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toMatch(/^Playwright could not be installed .*npm error code ENOTFOUND/);
    expect(fs.existsSync(path.join(l.here, 'runs'))).toBe(false);
  });

  it('an install that ends well but leaves no Playwright: exit 2, one line', () => {
    const r = lab('').run();
    expect(r.status).toBe(2);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toContain('Playwright could not be loaded');
  });

  it('BOARD_QA_PLAYWRIGHT that does not load: exit 2 and no install', () => {
    const l = lab(INSTALLS);
    const r = l.run({ BOARD_QA_PLAYWRIGHT: path.join(l.here, 'nowhere') });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('BOARD_QA_PLAYWRIGHT');
    expect(l.npmCall()).toBe(null);
  });

  it('Playwright is not a dependency of the repo', () => {
    expect(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).not.toContain('playwright');
  });
});
