// =============================================================
// queueUpdateNotice.test.ts: the update notice end to end (roadmap 0u3). Runs the real queue.mjs show, doctor and
// update dismiss in a temporary project. The "published manifest" is a local http server on 127.0.0.1
// (QUEUE_UPDATE_URL, honoured only for a loopback address), so no test goes on the network.
// =============================================================
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const QUEUE = path.join(PLUGIN, 'scripts', 'orchestrator', 'queue.mjs');
const INSTALLED = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8')).version as string;
const NEWER = `${Number(INSTALLED.split('.')[0]) + 1}.0.0`;
const temporary: string[] = [];

// The local "GitHub": answers the manifest with NEWER, and counts the requests.
let requests = 0;
let server: http.Server;
let url = '';
beforeAll(async () => {
  server = http.createServer((_req, res) => {
    requests += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ name: 'ravenseat', version: NEWER }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/plugin.json`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-update-notice-'));
  temporary.push(root);
  const g = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe', env: cleanEnvNoGit() });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
  g('add', 'README.md');
  g('commit', '-q', '-m', 'start');
  const data = path.join(root, 'data');
  fs.mkdirSync(data);
  seedQueue(data, { projects: {}, tasks: [{ id: 'A-1', title: 'A-1', domain: 'd', mission: 'm', status: 'waiting', class: 'K' }] });
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, '{}');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: data,
    QUEUE_CONFIG: configFile,
    QUEUE_GIT: root,
    QUEUE_HOOKS: path.join(PLUGIN, 'hooks', 'hooks.json'),
    QUEUE_TIME_LOG: path.join(data, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(data, 'transcripts'),
    QUEUE_UPDATE_URL: url,
  };
  delete env.CI;
  delete env.QUEUE_AGENT_ROLE;
  // Set inside a launched track, a plugin or a helper run, where the upgrade by itself is off.
  for (const name of ['RAVENSEAT_PLUGIN', 'RAVENSEAT_PLUGIN_CHAIN', 'RAVENSEAT_TASK_ID', 'RAVENSEAT_HELPER_RUN']) delete env[name];
  delete env.QUEUE_ROLE;
  delete env.QUEUE_HOOK;
  delete env.DISABLE_UPDATES;
  delete env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
  const cache = path.join(data, 'update-check.json');
  /** Sync run (fine where the server need not answer during the run). */
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}, cwd = root) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env: { ...env, ...extra }, cwd });
    return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
  };
  /** Async run, so the local server can answer while the command waits on it (doctor). */
  const runAsync = (args: string[], extra: NodeJS.ProcessEnv = {}, timeout = 0) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      execFile(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env: { ...env, ...extra }, cwd: root, timeout }, (e, out) =>
        resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: String(out ?? '') }),
      );
    });
  const writeCache = (o: object) => fs.writeFileSync(cache, JSON.stringify(o));
  const readCache = () => JSON.parse(fs.readFileSync(cache, 'utf8'));
  return { root, g, data, cache, run, runAsync, writeCache, readCache, configFile };
}

// UPGRADE-AUTO-1: through the real entry, with setup's real steps. The other rules are in upgradeFlow.test.ts.
describe('setup --upgrade by itself after an update', () => {
  it('acceptance 4: a track worktree, an agent role and show never run it; the first add does, once, also with --json', () => {
    const p = project();
    const record = path.join(p.data, 'setup.json');
    fs.writeFileSync(record, JSON.stringify({ pluginVersion: '0.0.1', settings: 'shared' }));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-update-home-'));
    temporary.push(home);
    const env = { CLAUDE_CONFIG_DIR: home, HOME: home, USERPROFILE: home, QUEUE_ROOT: undefined, QUEUE_GIT: undefined };
    const version = () => JSON.parse(fs.readFileSync(record, 'utf8')).pluginVersion;
    const add = (id: string, extra: NodeJS.ProcessEnv = {}, cwd = p.root) => p.run(['add', '--json', JSON.stringify({ id, title: id, domain: 'd', mission: 'm', class: 'K' })], { ...env, ...extra }, cwd);

    const worktree = path.join(p.root, '.claude', 'worktrees', 'agent-1');
    p.g('worktree', 'add', '-q', '--detach', worktree);
    expect(add('T-1', {}, worktree).error).not.toContain('Setup ');
    expect(add('T-2', { QUEUE_AGENT_ROLE: 'track' }).error).not.toContain('Setup ');
    expect(p.run(['show'], env).out).toContain('Setup is behind: ');
    expect(version()).toBe('0.0.1');

    const first = add('A-2');
    expect(first.code).toBe(0);
    expect(first.error.split('\n').filter((l) => l.startsWith('Setup '))).toEqual([expect.stringContaining(`Setup upgraded to ravenseat ${INSTALLED} (was 0.0.1)`)]);
    expect(first.out).not.toContain('Setup upgraded');
    expect(version()).toBe(INSTALLED);
    expect(add('A-3').error).not.toContain('Setup ');
  }, 60_000);

  it('UPGRADE-FIX-1 acceptance 1 and 2: a failed command, a read-only form and a plugin, task or helper process write nothing; the next successful fill upgrades', () => {
    const p = project();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-update-home-'));
    temporary.push(home);
    const record = path.join(p.data, 'setup.json');
    const behind = () => fs.writeFileSync(record, JSON.stringify({ pluginVersion: '0.0.1', settings: 'shared' }));
    const env = { CLAUDE_CONFIG_DIR: home, HOME: home, USERPROFILE: home };
    const add = (id: string) => ['add', '--json', JSON.stringify({ id, title: id, domain: 'd', mission: 'm', class: 'K' })];
    const rounds = ['fill', '--only-rounds', '--scratchpad', path.join(p.data, 'scratch')];
    const cases: [string, string[], NodeJS.ProcessEnv, number][] = [
      ['a failed add', ['add', '--json', '{'], {}, 1],
      ['a refused merge', ['merge', 'A-1'], {}, 1],
      ['add --rules', ['add', '--rules'], {}, 0],
      ['add --warnings', ['add', '--warnings', 'A-1'], {}, 0],
      ['fill --only-rounds', rounds, {}, 0],
      ['a plugin', add('B-1'), { RAVENSEAT_PLUGIN: 'demo' }, 0],
      ['a run a plugin led to', add('B-2'), { RAVENSEAT_PLUGIN_CHAIN: 'demo' }, 0],
      ['a task', add('B-3'), { RAVENSEAT_TASK_ID: 'A-1' }, 0],
      ['a helper', add('B-4'), { RAVENSEAT_HELPER_RUN: '1' }, 0],
    ];
    for (const [name, args, extra, code] of cases) {
      behind(); // each case starts behind, so one that upgrades does not hide the next
      const r = p.run(args, { ...env, ...extra });
      const version = JSON.parse(fs.readFileSync(record, 'utf8')).pluginVersion;
      expect.soft(`${name}: exit ${r.code}, setup line ${/^Setup /m.test(r.error)}, setup ${version}`).toBe(`${name}: exit ${code}, setup line false, setup 0.0.1`);
    }
    expect(fs.existsSync(path.join(p.root, 'CLAUDE.queue.md'))).toBe(false);
    const fill = p.run(['fill', '--scratchpad', path.join(p.data, 'scratch')], env);
    expect(fill.code, fill.error).toBe(0);
    expect(fill.error.split('\n').filter((l) => l.startsWith('Setup '))).toEqual([expect.stringContaining(`Setup upgraded to ravenseat ${INSTALLED} (was 0.0.1)`)]);
    expect(JSON.parse(fs.readFileSync(record, 'utf8')).pluginVersion).toBe(INSTALLED);
  }, 90_000);

  it('acceptance 2: setup\'s real merge: your edit in the place the plugin changed stays as it is and is named; an unedited copy is updated', () => {
    const p = project();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-update-home-'));
    temporary.push(home);
    fs.writeFileSync(path.join(p.data, 'setup.json'), JSON.stringify({ pluginVersion: '0.0.1', settings: 'shared' }));
    /** A project copy and the plugin text an earlier setup wrote there (its merge base, lib/setupMerge.js). */
    const copy = (rel: string, mine: string, base: string) => {
      for (const [file, text] of [[path.join(p.root, rel), mine], [path.join(p.data, 'setup-base', rel), base]]) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
    };
    copy('CLAUDE.queue.md', '# my own rule\n', '# old plugin rule\n');
    copy('docs/queue/mission-template.md', '# old plugin page\n', '# old plugin page\n');

    const r = p.run(['add', '--json', JSON.stringify({ id: 'A-2', title: 'A-2', domain: 'd', mission: 'm', class: 'K' })], { CLAUDE_CONFIG_DIR: home, HOME: home, USERPROFILE: home });
    expect(r.code).toBe(0);
    const line = r.error.split('\n').find((l) => l.startsWith('Setup ')) ?? '';
    expect(line).toContain('CONFLICT, left unchanged: CLAUDE.queue.md (');
    expect(line).toContain('data/setup-merge/');
    expect(line.split('Commit: ')[1]).not.toContain('CLAUDE.queue.md');
    expect(fs.readFileSync(path.join(p.root, 'CLAUDE.queue.md'), 'utf8')).toBe('# my own rule\n');
    expect(fs.readFileSync(path.join(p.data, 'setup-merge', 'CLAUDE.queue.md'), 'utf8')).toContain('<<<<<<<');
    expect(fs.readFileSync(path.join(p.root, 'docs', 'queue', 'mission-template.md'), 'utf8')).toBe(fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8'));
  }, 60_000);
});

const LINE = `ravenseat ${NEWER} is out (you have ${INSTALLED}): claude plugin update ravenseat@ravenseat, then ravenseat setup --upgrade`;

describe('ravenseat show', () => {
  it('prints the line from a fresh cache once a day, without starting a refresh', () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now(), latest: NEWER });
    const first = p.run(['show']);
    expect(first.code).toBe(0);
    expect(first.out).toContain(LINE);
    expect(p.readCache().refreshStartedAt).toBeUndefined();
    // Shown once: the next show the same day is quiet.
    expect(p.run(['show']).out).not.toContain('is out (you have');
  });

  it('a cache older than 24 h starts a background refresh; the answer is there next time', async () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now() - 25 * 3_600_000, latest: INSTALLED });
    const before = requests;
    const r = p.run(['show']);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain('is out (you have');
    // The detached refresh writes the cache by itself after show has exited.
    const until = Date.now() + 15_000;
    while (Date.now() < until && !(fs.existsSync(p.cache) && p.readCache().latest === NEWER))
      await new Promise((ok) => setTimeout(ok, 100));
    expect(p.readCache().latest).toBe(NEWER);
    expect(requests).toBeGreaterThan(before);
    expect(p.run(['show']).out).toContain(LINE);
  }, 30_000);

  it('is silent for an agent role, in CI and in a hook, and starts no refresh there', () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now() - 25 * 3_600_000, latest: NEWER });
    for (const extra of [{ QUEUE_AGENT_ROLE: 'track' }, { CI: 'true' }, { QUEUE_HOOK: '1' }]) {
      const r = p.run(['show'], extra);
      expect(r.code).toBe(0);
      expect(r.out).not.toContain('is out (you have');
    }
    expect(p.readCache().refreshStartedAt).toBeUndefined();
  });

  it('off with updates.check false and with the old board.updateCheck false', () => {
    for (const config of [{ updates: { check: false } }, { board: { updateCheck: false } }]) {
      const p = project();
      fs.writeFileSync(p.configFile, JSON.stringify(config));
      p.writeCache({ checkedAt: Date.now(), latest: NEWER });
      expect(p.run(['show']).out).not.toContain('is out (you have');
    }
  });

  it('ordinary commands never print it', () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now(), latest: NEWER });
    expect(p.run(['next']).out).not.toContain('is out (you have');
    expect(p.run(['state']).out).not.toContain('is out (you have');
  });

  // The rule "show never waits on the network" proven from the outside: a --require preload wraps globalThis.fetch in
  // every node process of the run and logs which command called it. show with an old cache must leave the fetch to
  // the detached `update refresh` child; a show that fetched (awaited or not) logs itself and fails here. doctor with
  // an old cache does fetch, so it is the positive control that the recorder works.
  it('never calls fetch itself, also with an old cache (the detached refresh does)', async () => {
    const p = project();
    const log = path.join(p.data, 'fetch-calls.jsonl');
    const preload = path.join(p.root, 'record-fetch.cjs');
    fs.writeFileSync(
      preload,
      [
        "const fs = require('node:fs');",
        'const real = globalThis.fetch;',
        'globalThis.fetch = function (...args) {',
        '  fs.appendFileSync(process.env.RAVENSEAT_TEST_FETCH_LOG, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");',
        '  return real.apply(this, args);',
        '};',
        '',
      ].join('\n'),
    );
    const extra = {
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${preload.replace(/\\/g, '/')}"`.trim(),
      RAVENSEAT_TEST_FETCH_LOG: log,
    };
    const calls = () =>
      fs.existsSync(log)
        ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).argv as string[])
        : [];
    p.writeCache({ checkedAt: Date.now() - 25 * 3_600_000, latest: INSTALLED });
    // Async, so the local server in this process can answer a show that fetched (a sync spawn would block it and hang
    // such a show instead of failing it); the 20 s kill is a backstop that turns any hang into a failure too.
    const r = await p.runAsync(['show'], extra, 20_000);
    expect(r.code).toBe(0);
    expect(calls().filter((argv) => argv[0] === 'show')).toEqual([]);
    // The refresh was handed to the background (recorded before the child started), and that child is the one that
    // fetched: wait until it has written the cache (it also leaves the temporary folder free for the cleanup).
    expect(typeof p.readCache().refreshStartedAt).toBe('number');
    const until = Date.now() + 15_000;
    while (Date.now() < until && p.readCache().latest !== NEWER) await new Promise((ok) => setTimeout(ok, 100));
    expect(p.readCache().latest).toBe(NEWER);
    expect(calls().some((argv) => argv[0] === 'update' && argv[1] === 'refresh')).toBe(true);
    // Positive control: doctor with an old cache checks directly, through the same recorder.
    const q = project();
    const doctor = await q.runAsync(['doctor'], extra);
    expect(doctor.out).toContain(LINE);
    expect(calls().some((argv) => argv[0] === 'doctor')).toBe(true);
    expect(calls().filter((argv) => argv[0] === 'show')).toEqual([]);
  }, 30_000);

  // IN-4 item 4: the line follows where the plugin was read from (CLAUDE_PLUGIN_ROOT and the install record).
  it('a project-scope install gets its own scope in the line', () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now(), latest: NEWER });
    const claude = path.join(p.root, 'claude-home');
    const installPath = path.join(claude, 'plugins', 'cache', 'ravenseat', 'ravenseat', INSTALLED);
    fs.mkdirSync(path.join(installPath, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(installPath, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ravenseat', version: INSTALLED }));
    fs.writeFileSync(
      path.join(claude, 'plugins', 'installed_plugins.json'),
      JSON.stringify({ version: 2, plugins: { 'ravenseat@ravenseat': [{ scope: 'project', version: INSTALLED, installPath, projectPath: p.root }] } }),
    );
    const out = p.run(['show'], { RAVENSEAT_CLAUDE_DIR: claude, CLAUDE_PLUGIN_ROOT: installPath }).out;
    expect(out).toContain(`ravenseat ${NEWER} is out (you have ${INSTALLED}): claude plugin update ravenseat@ravenseat --scope project, then /reload-plugins, then ravenseat setup --upgrade`);
  });

  // UPDATE-TELL-1: through the real entries. The brief has the line (never with --json) and counts as told, so the pulse
  // right after is quiet; 12 hours later the pulse asks once.
  it('since --brief has one line, and orchestrator pulse asks the agent to tell the user at most every 12 hours', () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now(), latest: NEWER });
    const news = `New version: ravenseat ${NEWER} is out (you have ${INSTALLED}). How to update: ravenseat update check`;
    expect(p.run(['since', '--brief', '--json']).out).not.toContain('is out (you have');
    expect(p.readCache().told).toBeUndefined();
    expect(p.run(['since', '--brief']).out.split(/\r?\n/).filter((l) => l === news)).toHaveLength(1);
    const pulse = () => p.run(['orchestrator', 'pulse', '--session', 't']);
    const quiet = pulse();
    expect(quiet.code, quiet.error).toBe(0);
    expect(quiet.out).not.toContain('UPDATE:');
    p.writeCache({ ...p.readCache(), told: { version: NEWER, at: Date.now() - 12 * 3_600_000 } });
    expect(pulse().out).toContain(`UPDATE: tell the user now, in one line in the chat: ravenseat ${NEWER} is out, they have ${INSTALLED}`);
    expect(pulse().out).not.toContain('UPDATE:');
  }, 60_000);

  // Lite mode (lib/settingsRegistry.js: modes both, no defaultByMode): the check is on in lite as in full. A new user is
  // the one who most needs to hear about a fix, and the line never stops any work.
  it('prints the line in lite mode as in full', () => {
    const p = project();
    fs.writeFileSync(p.configFile, JSON.stringify({ mode: 'lite' }));
    p.writeCache({ checkedAt: Date.now(), latest: NEWER });
    expect(p.run(['show']).out).toContain(LINE);
  });
});

describe('ravenseat update dismiss', () => {
  it('hides the version in show and doctor, stored where the board reads it', async () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now(), latest: NEWER });
    const d = p.run(['update', 'dismiss']);
    expect(d.code).toBe(0);
    expect(d.out).toContain(NEWER);
    expect(p.readCache().dismissed).toBe(NEWER);
    expect(p.run(['show']).out).not.toContain('is out (you have');
    expect((await p.runAsync(['doctor'])).out).not.toContain('is out (you have');
  }, 30_000);

  it('with nothing known it says so and exits 0', () => {
    const p = project();
    const d = p.run(['update', 'dismiss']);
    expect(d.code).toBe(0);
    expect(d.out).toMatch(/no newer version/i);
    expect(fs.existsSync(p.cache)).toBe(false);
  });
});

describe('ravenseat doctor', () => {
  it('an INFO row every time (not once a day), never WARN or FAIL', async () => {
    const p = project();
    p.writeCache({ checkedAt: Date.now(), latest: NEWER, shown: { version: NEWER, at: Date.now() } });
    const r = await p.runAsync(['doctor']);
    const row = r.out.split('\n').find((l) => l.includes('is out (you have'));
    expect(row).toMatch(/^INFO\s+update\s+/);
    expect(row).toContain(LINE);
    expect((await p.runAsync(['doctor'])).out).toContain(LINE);
  }, 30_000);

  it('checks directly when the cache is old (3 s timeout) and writes the cache', async () => {
    const p = project();
    const before = requests;
    const r = await p.runAsync(['doctor']);
    expect(requests).toBe(before + 1);
    expect(r.out).toContain(LINE);
    expect(p.readCache().latest).toBe(NEWER);
  }, 30_000);

  it('--json has no update row and does not go on the network', async () => {
    const p = project();
    const before = requests;
    const r = await p.runAsync(['doctor', '--json']);
    const j = JSON.parse(r.out) as { checks: { name: string }[] };
    expect(j.checks.some((c) => c.name === 'update')).toBe(false);
    expect(requests).toBe(before);
  }, 30_000);
});
