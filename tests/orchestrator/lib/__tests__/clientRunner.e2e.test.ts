/* e2e-ok: runs client-runner.mjs with a fake client program and queue.mjs wait in temporary repos (HOST-WORK-1) */
// =============================================================
// clientRunner.e2e.test.ts: the builder runner as real processes, from the launch plan to `ravenseat wait`. The client is
// a fake `claude` that is first on PATH, so the real program is never started and no model is called.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { cleanGitEnv, copyRepoWithWorktree } from '../../__tests__/fixtures/gitTemplate';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const CR = require(`${LIB}/clientRunner.js`) as any;
const CLN = require(`${LIB}/clientLaunch.js`) as any;
const TL = require(`${LIB}/trackLauncher.js`) as any;
const CL = require(`${LIB}/clients/index.js`) as any;
const AT = require(`${LIB}/logic/attempt.js`) as any;
const MD = require(`${LIB}/logic/missionDescriptor.js`) as any;
const PI = require(`${LIB}/pidIdentity.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports */

const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* left for the OS */
    }
  }
});

/** The fake client: notes how it was started, then hangs or does the work, as the mission file says. */
const FAKE = `
const fs = require('fs'), path = require('path'), cp = require('child_process');
const report = process.env.RAVENSEAT_REPORT_FILE;
const input = fs.readFileSync(0, 'utf8');
const mission = fs.readFileSync(process.env.RAVENSEAT_PROMPT_FILE, 'utf8');
fs.writeFileSync(path.join(path.dirname(report), 'started.json'), JSON.stringify({ pid: process.pid, cwd: process.cwd(), args: process.argv.slice(2), input }));
const say = (o) => console.log(JSON.stringify(o));
say({ type: 'system', subtype: 'init', session_id: 'fake-session', model: 'fake-model' });
if (mission.includes('HANG')) setInterval(() => {}, 1000);
else {
  const git = (...a) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { windowsHide: true, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  fs.writeFileSync('new.txt', 'x');
  git('add', 'new.txt');
  git('commit', '-q', '-m', 'work');
  fs.writeFileSync(report, 'RESULT status=DONE branch=queue/T1 commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\\n');
  say({ type: 'result', subtype: 'success', is_error: false, session_id: 'fake-session', total_cost_usd: 0 });
}
`;

/** A queue with task T1 whose attempt a1 is launched through the plan of an orchestrator on another host. */
function launched(mission: string) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-builder-')));
  temps.push(dir);
  const bin = path.join(dir, 'bin');
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, FAKE);
  fs.writeFileSync(path.join(bin, 'claude.cmd'), '');
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${FAKE}`, { mode: 0o755 });

  const repo = path.join(dir, 'repo');
  const worktree = path.join(dir, 'wt');
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(scratch);
  // The branch has a commit from before: only what this run adds counts as its work.
  copyRepoWithWorktree(repo, worktree, { extraBranch: { name: 'queue/T1', files: { 'old.txt': 'old\n' }, message: 'before' } });
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const fakeFirst = `${bin}${path.delimiter}${process.env[pathKey]}`;
  const configFile =path.join(dir, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] } }));
  const env = cleanGitEnv({
    [pathKey]: fakeFirst, GIT_CONFIG_GLOBAL: '/dev/null',
    QUEUE_FOLDER: dir, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(dir, 'transcripts'),
  });

  const promptFile = path.join(scratch, 'prompt-T1.md');
  fs.writeFileSync(promptFile, mission);
  const task = { id: 'T1', class: 'K', branch: 'queue/T1' };
  const report = path.join(scratch, 'T1', 'a1', 'track-result.md');
  const d = { ...MD.missionDescriptor(task, { client: 'claude', promptFile, baseSha: 'abc1234', attemptId: 'a1' }), report_file: report };
  const otherHost = { ...CL, currentHost: () => 'codex', host: (id: string) => CL.clientFor(id), runsAsAgent: () => false };
  const [entry] = CLN.plan([d], {}, { clients: otherHost }).launch;
  const payload = TL.buildLaunchPayload(entry.d, { root: repo, scratchpad: scratch, worktree, baseBranch: 'main' });
  const start = () => CL.launchThroughClient(payload, entry.cfg, { root: repo, launchDir: scratch, envFrom: env });
  const res = start();
  expect(res.ok, res.error ?? '').toBe(true);

  const now = new Date().toISOString();
  const attempts = AT.markLaunched([{ id: 'a1', state: 'reserved', round: 0, reserved: now }], {
    attemptId: 'a1', now, pid: res.pid, heartbeatFile: res.heartbeatFile, ...CLN.launchFacts(payload, res),
  });
  seedQueue(dir, {
    projects: {},
    tasks: [{ id: 'T1', title: 'T1', domain: 'd', class: 'K', status: 'running', started: now, branch: 'queue/T1', mission: 'm', value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: ['new.txt'], added_by: 'owner', added_at: now }],
    after: (queue) => {
      queue.tasks[0].attempts = attempts;
    },
  });
  const wait = (hours = '0.01', ...a: string[]) => spawnSync(process.execPath, [RAVENSEAT, 'wait', '--timeout', hours,'--check-min', '5', '--scratchpad', scratch, ...a], { env, cwd: repo, encoding: 'utf8', windowsHide: true });
  const started = () => JSON.parse(fs.readFileSync(path.join(path.dirname(report), 'started.json'), 'utf8'));
  return { env, repo, worktree, report, res, start, wait, started, files: CR.runFiles(report, 'a1') };
}

const until = async (what: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; !what() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  expect(what()).toBe(true);
};

describe('the builder runner, as processes', () => {
  it('a fake builder run writes events, report and finish file, and ravenseat wait reports it as done, once', () => {
    const t = launched('do the work');
    const r = t.wait();
    expect(r.stdout, r.stderr).toMatch(/^BUILDER DONE T1: .*1 new commit.* Next: .+ receive T1 --scratchpad /m);
    expect(r.status).toBe(0);
    for (const f of [t.files.events, t.files.finish, t.report]) expect(fs.existsSync(f)).toBe(true);
    // Started in the task's own worktree, as the track agent, with the prompt on stdin.
    const s = t.started();
    expect(fs.realpathSync.native(s.cwd)).toBe(fs.realpathSync.native(t.worktree));
    expect(s.args).toContain('--agent');
    expect(s.input).toContain('prompt-T1.md');
    // The same attempt is never run twice, and the same end wakes nobody twice.
    expect(t.start()).toMatchObject({ ok: false, error: expect.stringContaining('was started before') });
    expect(t.wait('0.001').stdout).not.toContain('BUILDER');
  }, 120_000);

  it('stopping a run stops only the process the runner started, and wait says it is not done', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, env: cleanGitEnv() });
    try {
      const t = launched('HANG');
      await until(() => fs.existsSync(path.join(path.dirname(t.report), 'started.json')));
      const { pid } = t.started();
      expect(PI.pidAlive(pid)).toBe(true);
      const stop = spawnSync(process.execPath, [path.resolve(RAVENSEAT, '..', 'client-runner.mjs'), '--stop', t.files.start], { env: t.env, encoding: 'utf8', windowsHide: true });
      expect(stop.status, stop.stderr).toBe(0);
      await until(() => fs.existsSync(t.files.finish));
      expect(JSON.parse(fs.readFileSync(t.files.finish, 'utf8'))).toMatchObject({ done: false, outcome: 'stopped' });
      await until(() => !PI.pidAlive(pid) && !PI.pidAlive(t.res.pid));
      expect(PI.pidAlive(other.pid)).toBe(true);
      expect(t.wait('0.01', '--pulse').stdout).toMatch(/^BUILDER NOT DONE T1: it was stopped\. Next: .+ resume T1 --reason context$/m);
    } finally {
      other.kill();
    }
  }, 120_000);
});
