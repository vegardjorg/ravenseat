// =============================================================
// foundPathRun.e2e.test.ts (ROUTE-RESTART-1): a client that is only on the saved user PATH is started from there, with a
// stand-in program in a real process. What can be chosen: lib/__tests__/clientRoutes.test.ts.
// =============================================================
import { afterAll, expect, it } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noSavedPath } from './helpers/noSavedPath';
import { cleanEnvNoGit } from './helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const AR = require('../../../plugin/scripts/orchestrator/lib/advReview.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'found-path-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

it('a review by Codex runs the program in the saved folder; when that is gone at the start, one line says so', async () => {
  const saved = path.join(root, 'saved');
  const js = path.join(saved, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(js), { recursive: true });
  fs.writeFileSync(path.join(saved, 'codex.cmd'), '');
  // The stand-in answers in the file Codex is told to write its last message to.
  fs.writeFileSync(js, "const a = process.argv; require('node:fs').writeFileSync(a[a.indexOf('--output-last-message') + 1], 'NONE\\nstand-in ' + __filename);");

  const review = async (id: string) => {
    const folder = path.join(root, id);
    fs.mkdirSync(path.join(folder, 'adv-review', id), { recursive: true });
    fs.writeFileSync(path.join(folder, 'adv-review.json'), JSON.stringify({ seq: 1, running: { id, status: 'running', agents: { codex: { state: 'waiting' } } } }));
    return AR.runAgent({
      folder,
      base: 'main',
      now: () => Date.now(),
      resolve: (bin: string, script: string) => AR.findProgram(bin, { script, env: { PATH: root }, platform: 'win32', savedPath: () => saved }),
      exec: (command: string, args: string[], { cwd }: { cwd: string }) =>
        new Promise((done) => execFile(command, args, { cwd, env: cleanEnvNoGit(), windowsHide: true, timeout: 30_000 }, (e, out, err) => done({ code: e ? 1 : 0, tail: `${out}${err}`, timedOut: false }))),
    }, id, 'codex');
  };

  const r = await review('AR-1');
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true, state: 'answered' });
  expect(fs.readFileSync(r.file, 'utf8')).toContain('stand-in ');

  fs.rmSync(saved, { recursive: true, force: true });
  expect(await review('AR-2')).toMatchObject({ state: 'missing', reason: 'codex is not installed (no codex to start on PATH)' });
}, 60_000);

it.runIf(process.platform === 'win32')('a builder\'s program is looked for with the environment of its own process, and found in the folder npm installs to', () => {
  const home = path.join(root, 'home');
  const js = path.join(home, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(js), { recursive: true });
  fs.writeFileSync(js, '');
  fs.writeFileSync(path.join(home, 'npm', 'codex.cmd'), '');
  const env = Object.fromEntries(Object.entries(cleanEnvNoGit()).filter(([k]) => k.toUpperCase() !== 'PATH'));
  // As lib/clientRunner.js programFor asks.
  const lib = path.resolve(__dirname, '../../../plugin/scripts/orchestrator/lib');
  const script = path.join(home, 'ask.cjs');
  fs.writeFileSync(script, `const { builder } = require(${JSON.stringify(path.join(lib, 'clients/index.js'))}).clientFor('codex');
console.log(JSON.stringify(require(${JSON.stringify(path.join(lib, 'advReview.js'))}).findProgram(builder.program, { script: builder.script, env: process.env })));`);
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...env, PATH: home, ...noSavedPath(home) }, windowsHide: true, timeout: 30_000 });
  expect(JSON.parse(r.stdout), r.stderr).toEqual({ command: process.execPath, pre: [js] });
}, 60_000);
