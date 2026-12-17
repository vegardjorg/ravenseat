// =============================================================
// doctorFix.test.ts: the CLI paths of B7-BOM-SETUP-SAFETY (audit bolk 7 findings 2.1 and 2.6), run against a temporary
// queue. The pure BOM readers are in bomReaders.test.ts; this file starts the CLI, a few smoke runs only.
//
//   - doctor --fix with a queue.config.json that does not parse leaves .gitignore as it is (before, writeGitignore
//     rewrote it from the defaults and dropped what the real config asks for);
//   - ravenseat mode lite and kickstart gates --apply work on a BOM queue.config.json (both crashed with SyntaxError);
//   - kickstart gates --apply keeps the file's CRLF and BOM, and refuses a gates value that is not an object (a string
//     was spread into character keys);
//   - a BOM queue.json reads (cli/context.mjs read() said it does not parse).
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const BOM = '﻿';

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

/** A git repo (main, one commit), a data folder with a queue, and a config file with the given text. */
function project(configText: string, files: Record<string, string> = { 'package.json': '{}' }) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-doctor-fix-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const data = path.join(folder, 'data');
  fs.mkdirSync(repo);
  fs.mkdirSync(data);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, configText);
  const globalConfig = path.join(folder, 'global-gitconfig');
  fs.writeFileSync(globalConfig, '');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: folder,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: repo,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    RAVENSEAT_INSTRUCTIONS_TOP: repo,
    DISABLE_UPDATES: '1',
    QUEUE_DOCTOR_CHECKS: 'store', // the --fix step runs before the checks; one cheap check is enough here
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  copyRepo(repo, { branch: 'main', files, message: 'start' });
  seedQueue(data, { projects: { p: { title: 'P' } } });
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: repo, timeout: 60_000 });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  return { repo, data, configFile, run };
}

describe('doctor --fix and .gitignore', () => {
  it('leaves .gitignore unchanged when queue.config.json does not parse', () => {
    const p = project('{ "baseBranch": "main", ');
    const gitignore = path.join(p.repo, '.gitignore');
    const own = 'node_modules/\n# shared queue data\n!data/queue.json\n';
    fs.writeFileSync(gitignore, own);
    const r = p.run('doctor', '--fix');
    expect(r.all).toMatch(/\.gitignore left as it is: queue\.config\.json does not parse/);
    expect(fs.readFileSync(gitignore, 'utf8')).toBe(own);
  });

  it('with a config that parses, doctor --fix still writes .gitignore (the guard above is not a dead switch)', () => {
    const p = project(JSON.stringify({ baseBranch: 'main', mode: 'lite' }));
    const gitignore = path.join(p.repo, '.gitignore');
    fs.writeFileSync(gitignore, 'node_modules/\n');
    const r = p.run('doctor', '--fix', '--json');
    expect(JSON.parse(r.all.slice(r.all.indexOf('{'))).fixed).toBeTruthy();
    expect(fs.readFileSync(gitignore, 'utf8')).not.toBe('node_modules/\n');
  });
});

describe('a BOM queue.config.json and queue.json through the CLI', () => {
  it('ravenseat mode lite switches a BOM config and keeps the BOM', () => {
    const p = project(`${BOM}{\n  "baseBranch": "main",\n  "mode": "full"\n}\n`);
    const r = p.run('mode', 'lite', '--i-understand', '--by', 'owner');
    expect(r.code, r.all).toBe(0);
    const text = fs.readFileSync(p.configFile, 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(JSON.parse(text.slice(1)).mode).toBe('lite');
  });

  it('kickstart gates --apply writes the gates into a BOM CRLF config and keeps both', () => {
    const p = project(`${BOM}{\r\n  "baseBranch": "main",\r\n  "mode": "lite"\r\n}\r\n`, {
      'package.json': JSON.stringify({ scripts: { lint: 'eslint .', test: 'node --test' } }),
    });
    const r = p.run('kickstart', 'gates', '--apply');
    expect(r.code, r.all).toBe(0);
    const text = fs.readFileSync(p.configFile, 'utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    const own = JSON.parse(text.slice(1));
    expect(own).toMatchObject({ baseBranch: 'main', mode: 'lite' });
    expect(own.gates.quick.length).toBeGreaterThan(0);
  });

  it('kickstart gates --apply refuses a gates value that is not an object and writes nothing', () => {
    const before = JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: 'npm test' });
    const p = project(before, { 'package.json': JSON.stringify({ scripts: { lint: 'eslint .', test: 'node --test' } }) });
    const r = p.run('kickstart', 'gates', '--apply');
    expect(r.code).not.toBe(0);
    expect(r.all).toMatch(/gates in queue\.config\.json is not an object/);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);
  });

  it('a BOM queue.json reads (show), instead of "queue.json does not parse"', () => {
    const p = project(JSON.stringify({ baseBranch: 'main', mode: 'lite' }));
    const file = path.join(p.data, 'queue.json');
    fs.writeFileSync(file, `${BOM}${fs.readFileSync(file, 'utf8')}`);
    const r = p.run('show');
    expect(r.code, r.all).toBe(0);
    expect(r.all).not.toMatch(/does not parse/);
  });
});
