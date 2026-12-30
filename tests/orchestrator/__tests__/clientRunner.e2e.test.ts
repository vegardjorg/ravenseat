// =============================================================
// clientRunner.e2e.test.ts: the runs Ravenseat starts itself, as real processes: a reviewer (lib/reviewerStart.js) and a
// detached builder (client-runner.mjs), from the launch plan to what `ravenseat wait` says, and stopping one. The unit
// tests are in lib/__tests__/clientRunner.test.ts and reviewerStart.test.ts. Last: Codex as the host, the whole path from setup to
// merge (CODEX-PATH-TEST-1), then `ravenseat open-codex` and the wake message (CDX-WAKE-1; unit tests in lib/__tests__/codexWake.test.ts).
// Each case runs in its own temporary folder, queue and git repo. Never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo, copyRepoWithWorktree } from './fixtures/gitTemplate';
import { codexHostProject, codexOnlyProject, serverAnswers } from './helpers/codexHostProject';
import { seedQueue } from './helpers/seedQueue';
import { THREAD } from '../lib/__tests__/codexSessionRows';

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

// HOST-WORK-1: the builder runner as real processes, from the launch plan to `ravenseat wait`. The client is a fake
// `claude` that is first on PATH, so the real program is never started and no model is called.
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../plugin/scripts/orchestrator/lib';
const CR = require(`${LIB}/clientRunner.js`) as any;
const RVS = require(`${LIB}/reviewerStart.js`) as any;
const CLN = require(`${LIB}/clientLaunch.js`) as any;
const TL = require(`${LIB}/trackLauncher.js`) as any;
const CL = require(`${LIB}/clients/index.js`) as any;
const AT = require(`${LIB}/logic/attempt.js`) as any;
const MD = require(`${LIB}/logic/missionDescriptor.js`) as any;
const PI = require(`${LIB}/pidIdentity.js`) as any;
const GU = require(`${LIB}/logic/guards.js`) as any;
const { findProgram } = require(`${LIB}/advReview.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RAVENSEAT = path.join(ROOT, 'scripts', 'orchestrator', 'ravenseat.mjs');

/** The fake client: notes how it was started, then hangs or does the work, as the mission file says. */
const FAKE = `
const fs = require('fs'), path = require('path'), cp = require('child_process');
const report = process.env.RAVENSEAT_REPORT_FILE;
const input = fs.readFileSync(0, 'utf8');
const mission = fs.readFileSync(process.env.RAVENSEAT_PROMPT_FILE, 'utf8');
fs.writeFileSync(path.join(path.dirname(report), 'started.json'), JSON.stringify({ pid: process.pid, cwd: process.cwd(), args: process.argv.slice(2), input }));
const say = (o) => console.log(JSON.stringify(o));
say({ type: 'system', subtype: 'init', session_id: 'fake-session', model: 'fake-model', agents: ['general-purpose', 'track', 'track-d', 'ravenseat:track', 'ravenseat:track-d'] });
if (mission.startsWith('FAKE HANGS')) setTimeout(() => {}, 300_000);
else if (mission.startsWith('FAKE CRASHES')) {
  fs.writeFileSync('half [1].txt', 'the fix\\n');
  fs.writeFileSync(report, 'RESULT status=DONE branch=queue/T1 commits=1\\n');
  process.exitCode = 1;
} else if (mission.startsWith('FAKE LIMIT ')) {
  say({ type: 'result', subtype: 'success', is_error: true, session_id: 'fake-session', result: mission.slice(11).trim() });
  process.exitCode = 1;
} else {
  const git = (...a) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { windowsHide: true, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  fs.appendFileSync('new.txt', process.pid + '\\n');
  git('add', 'new.txt');
  git('commit', '-q', '-m', 'work');
  const head = git('rev-parse', 'HEAD').toString().trim();
  const go = /^WAIT FOR (.+)$/m.exec(mission);
  for (const end = Date.now() + 60_000; go && !fs.existsSync(go[1]) && Date.now() < end; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  fs.writeFileSync(report, 'RESULT status=DONE branch=queue/T1 head=' + head + ' commits=1 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-\\n');
  say({ type: 'result', subtype: 'success', is_error: false, session_id: 'fake-session', total_cost_usd: 0 });
}
`;

/**
 * A queue with task T1 whose attempt a1 is launched through the plan of an orchestrator on another host. `more`: for its start
 * file. `config`: the project's own, there before the launch, since the runner reads it once, as early as it needs it.
 */
function launched(mission: string, more: object = {}, config: object | null = null) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-builder-')));
  temporary.push(dir);
  const bin = path.join(dir, 'bin');
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, FAKE);
  fs.writeFileSync(path.join(bin, 'claude.cmd'), '');
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${FAKE}`, { mode: 0o755 });

  const repo = path.join(dir, 'repo');
  const worktree = TL.worktreePathFor(repo, 'T1'); // where the queue itself makes it
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(scratch);
  // The branch has a commit from before: only what this run adds counts as its work.
  copyRepoWithWorktree(repo, worktree, { extraBranch: { name: 'queue/T1', files: { 'old.txt': 'old\n' }, message: 'before' } });
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const fakeFirst = `${bin}${path.delimiter}${process.env[pathKey]}`;
  const configFile = path.join(dir, 'queue.config.json');
  // The first round goes through the plan of another host (below). The CLI can only run on a Claude Code host until HN-9,
  // so for the rounds `resume` starts, the setting names the same runner.
  const tracks = { launch: [process.execPath, CR.RUNNER] };
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] }, tracks }));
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
  const payload = { ...TL.buildLaunchPayload(entry.d, { root: repo, scratchpad: scratch, worktree, baseBranch: 'main' }), ...more };
  if (config) fs.writeFileSync(path.join(repo, 'queue.config.json'), JSON.stringify(config));
  const start = () => CL.launchThroughClient(payload, entry.cfg, { root: repo, launchDir: scratch, envFrom: env });
  const res = start();
  expect(res.ok, res.error ?? '').toBe(true);

  const now = new Date().toISOString();
  const attempts = AT.markLaunched([{ id: 'a1', state: 'reserved', round: 0, reserved: now, artifacts: { report, handover: null } }], {
    attemptId: 'a1', now, pid: res.pid, heartbeatFile: res.heartbeatFile, ...CLN.launchFacts(payload, res),
  });
  seedQueue(dir, {
    projects: {},
    tasks: [{ id: 'T1', title: 'T1', domain: 'd', class: 'K', status: 'running', started: now, branch: 'queue/T1', mission: 'm', value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: ['new.txt', '.mcp.json'], added_by: 'owner', added_at: now }],
    after: (queue) => {
      queue.tasks[0].attempts = attempts;
      queue.tasks[0].scratchpad = scratch; // as `ravenseat start` saves it
    },
  });
  const wait = (hours = '0.01', ...a: string[]) => spawnSync(process.execPath, [RAVENSEAT, 'wait', '--timeout', hours, '--check-min', '5', '--scratchpad', scratch, ...a], { env, cwd: repo, encoding: 'utf8', windowsHide: true });
  /** A queue command, as the orchestrator runs it from the main checkout. */
  const cli = (...a: string[]) => {
    const r = spawnSync(process.execPath, [RAVENSEAT, ...a], { env, cwd: repo, encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const git = (...a: string[]) => execFileSync('git', ['-C', worktree, ...a], { env, encoding: 'utf8', windowsHide: true }).trim();
  const started = () => JSON.parse(fs.readFileSync(path.join(path.dirname(report), 'started.json'), 'utf8'));
  return { env, dir, repo, scratch, worktree, report, res, start, wait, cli, git, started, files: CR.runFiles(report, 'a1') };
}

const until = async (what: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; !what() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  expect(what()).toBe(true);
};

/** Lets the test worker answer its parent between the blocking commands: after 60 s without that vitest reports an error. */
const breathe = () => new Promise((r) => setTimeout(r, 20));

describe('HOST-REV-1: the reviewers Ravenseat starts itself, as processes', () => {
  it('a reviewer leaves its report file; one that is replaced is stopped with its client and leaves none', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-reviewer-')));
    temporary.push(dir);
    // The fake client notes its start beside its prompt, then answers, or hangs as the security reviewer.
    const fake = `
const fs = require('fs'), path = require('path');
const input = fs.readFileSync(0, 'utf8');
const args = process.argv.slice(2), agent = args[args.indexOf('--agent') + 1];
const hangs = agent.endsWith('reviewer-security');
fs.writeFileSync(path.join(${JSON.stringify(dir)}, hangs ? 'hangs.json' : 'answers.json'), JSON.stringify({ pid: process.pid, cwd: process.cwd(), args, input, helper: process.env.RAVENSEAT_HELPER_RUN }));
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake-session', agents: [agent], tools: ['Read', 'Grep', 'Glob'] }));
if (hangs) setTimeout(() => {}, 300_000);
else console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'FINDINGS H=0 M=0 L=0' }));
`;
    const bin = path.join(dir, 'bin');
    const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, fake);
    fs.writeFileSync(path.join(bin, 'claude.cmd'), '');
    fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${fake}`, { mode: 0o755 });
    const agents = ['reviewer', 'reviewer-security'].map((role) => {
      const prompt = path.join(dir, `reviewer-${role}.md`);
      fs.writeFileSync(prompt, `the task of ${role}\n`);
      return { role, prompt };
    });
    const noted = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    const state = () => noted('reviewer-reviewer-security.state.json');
    // A host with no agents of its own, whose client is the fake Claude Code.
    const clients = { ...CL, currentHost: () => 'claude', host: () => CL.clientFor('claude'), runsAsAgent: () => false };
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const before = process.env[pathKey];
    process.env[pathKey] = `${bin}${path.delimiter}${before}`;
    try {
      const lines = RVS.reviewerLines(agents, { id: 'T1', root: dir }, { clients });
      expect(lines.join('\n')).not.toContain('NOT STARTED');
      const report = path.join(dir, 'review-reviewer-claude.md');
      await until(() => fs.existsSync(report) && fs.existsSync(path.join(dir, 'hangs.json')));
      expect(fs.readFileSync(report, 'utf8')).toBe('FINDINGS H=0 M=0 L=0\n');
      const s = noted('answers.json');
      expect(fs.realpathSync.native(s.cwd)).toBe(dir);
      expect(s.input).toContain('the task of reviewer');
      expect(s.args[s.args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');

      expect(s.helper).toBe('1');

      // HOST-REV-2: ravenseat wait says the one that ended, once, and nothing about the one that still runs.
      const folder = path.join(dir, 'queue');
      const config = path.join(folder, 'queue.config.json');
      fs.mkdirSync(folder);
      fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] } }));
      const at = new Date().toISOString();
      seedQueue(folder, {
        projects: {},
        tasks: [{ id: 'T1', title: 'T1', domain: 'd', class: 'K', status: 'review', started: at, review_at: at, review_package: dir, branch: 'queue/T1', mission: 'm', value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: ['new.txt'], added_by: 'owner', added_at: at }],
      });
      const env = cleanGitEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: dir, QUEUE_GIT: dir, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts') });
      const wait = (hours: string) => spawnSync(process.execPath, [RAVENSEAT, 'wait', '--timeout', hours], { env, cwd: dir, encoding: 'utf8', windowsHide: true });
      const said = wait('0.01');
      expect(said.stdout, said.stderr).toContain(`REVIEWER DONE T1 reviewer: it answered. Next: read ${report} (1 other reviewer of T1 still running)`);
      expect(said.status).toBe(0);
      await breathe();
      expect(wait('0.001').stdout).not.toContain('REVIEWER');
      await breathe();

      // The next receive replaces the prompt's run file: the old runner stops its own client and ends.
      const { pid } = noted('hangs.json');
      const runner = state().pid;
      expect(PI.pidAlive(pid)).toBe(true);
      fs.writeFileSync(path.join(dir, 'reviewer-reviewer-security.run.json'), JSON.stringify({ run: 'a newer one' }));
      await until(() => !PI.pidAlive(pid) && !PI.pidAlive(runner));
      expect(fs.existsSync(path.join(dir, 'review-reviewer-security-claude.md'))).toBe(false);
    } finally {
      if (before === undefined) delete process.env[pathKey];
      else process.env[pathKey] = before;
      // Whatever the test left ends itself: a runner without its run file stops its client.
      for (const a of agents) fs.rmSync(a.prompt.replace(/\.md$/, '.run.json'), { force: true });
    }
  }, 120_000);
});

// e2e-ok: the printed command itself, with a fake client: its answer is the review file when the command has ended.
describe('AGY-FOREGROUND-1: a reviewer of a host that cannot leave a run behind, as processes', () => {
  it('the command receive printed runs the reviewer to its end and its answer is the review file; run again it starts none', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-incommand-')));
    temporary.push(dir);
    const fake = `
const fs = require('fs'), path = require('path');
fs.readFileSync(0, 'utf8');
fs.appendFileSync(path.join(${JSON.stringify(dir)}, 'starts.txt'), 'x');
const args = process.argv.slice(2);
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake-session', agents: [args[args.indexOf('--agent') + 1]], tools: ['Read', 'Grep', 'Glob'] }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'FINDINGS H=0 M=0 L=0' }));
`;
    const bin = path.join(dir, 'bin');
    const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, fake);
    fs.writeFileSync(path.join(bin, 'claude.cmd'), '');
    fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${fake}`, { mode: 0o755 });
    const folder = path.join(dir, 'queue');
    const pack = path.join(dir, 'review');
    fs.mkdirSync(folder);
    fs.mkdirSync(pack);
    const prompt = path.join(pack, 'reviewer-reviewer.md');
    fs.writeFileSync(prompt, 'the task\n');
    const config = path.join(folder, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] } }));
    const at = new Date().toISOString();
    seedQueue(folder, {
      projects: {},
      tasks: [{ id: 'T1', title: 'T1', domain: 'd', class: 'K', status: 'review', started: at, review_at: at, review_package: pack, branch: 'queue/T1', mission: 'm', value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: ['new.txt'], added_by: 'owner', added_at: at }],
    });
    // A host with the fact, whose client is the fake Claude Code.
    const clients = { ...CL, currentHost: () => 'claude', host: () => ({ ...CL.clientFor('claude'), runsEndWithCommand: true }), runsAsAgent: () => false };
    const lines = RVS.reviewerLines([{ role: 'reviewer', prompt }], { id: 'T1', root: dir }, { clients, findProgram: () => ({ command: 'fake', pre: [] }) }) as string[];
    const command = /^ {2}ravenseat (start T1 --run reviewer) {2}# /.exec(lines[1]);
    expect(command, lines.join('\n')).not.toBeNull();

    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const env = cleanGitEnv({ [pathKey]: `${bin}${path.delimiter}${process.env[pathKey]}`, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: dir, QUEUE_GIT: dir, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts') });
    const run = () => spawnSync(process.execPath, [RAVENSEAT, ...command![1].split(' ')], { env, cwd: dir, encoding: 'utf8', windowsHide: true });
    const first = run();
    await breathe();
    expect(first.stdout, first.stderr).toMatch(/^REVIEWER DONE T1 reviewer: it answered\. Next: \S.* pulse-check$/m);
    expect(first.status).toBe(0);
    expect(fs.readFileSync(path.join(pack, 'review-reviewer-claude.md'), 'utf8')).toBe('FINDINGS H=0 M=0 L=0\n');
    expect(run().stdout).toMatch(/^T1 reviewer was started before, and has ended \(it answered\)\. Nothing new was started\./);
    expect(fs.readFileSync(path.join(dir, 'starts.txt'), 'utf8')).toBe('x');
    await breathe();

    // The same for a triage helper: its command names the folder its prompt is in, and nothing starts without it.
    const triage = path.join(pack, 'triage-T1.md');
    fs.writeFileSync(triage, 'the triage task\n');
    const said = RVS.triageLines([{ id: 'T1', role: 'triage', prompt: triage }], { root: dir }, { clients, findProgram: () => ({ command: 'fake', pre: [] }) }) as string[];
    expect(said[1]).toContain(`ravenseat start T1 --run triage --scratchpad "${pack}"  # `);
    const cli = async (...a: string[]) => {
      const r = spawnSync(process.execPath, [RAVENSEAT, 'start', 'T1', '--run', ...a], { env, cwd: dir, encoding: 'utf8', windowsHide: true });
      await breathe();
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };
    expect(await cli('triage')).toMatchObject({ code: 1, out: expect.stringContaining('needs the --scratchpad its line was printed with') });
    expect(await cli('triage', '--scratchpad', pack)).toMatchObject({ code: 0, out: expect.stringMatching(/^TRIAGE DONE T1 triage: it answered\. Next: \S.* pulse-check$/m) });
    expect(fs.readFileSync(path.join(pack, 'triage-T1.answer.md'), 'utf8')).toBe('FINDINGS H=0 M=0 L=0\n');
    // A name that is no run of this task, or a path, starts nothing.
    expect(await cli('../reviewer')).toMatchObject({ code: 1, out: expect.stringContaining('start <id> --run <attempt|reviewer|triage>') });
    expect(await cli('reviewer-tests')).toMatchObject({ code: 1, out: expect.stringContaining('no reviewer or triage helper is prepared for this') });
    expect(await cli('a7')).toMatchObject({ code: 1, out: expect.stringContaining('T1 has no attempt a7') });
    expect(fs.readFileSync(path.join(dir, 'starts.txt'), 'utf8')).toBe('xx');
  }, 120_000);
});

describe('HOST-WORK-1: the builder runner, as processes', () => {
  it('a fake builder run writes events, report and finish file, and ravenseat wait reports it as done, once', async () => {
    const t = launched('do the work');
    await breathe();
    const r = t.wait();
    await breathe();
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
    await breathe();

    // The settings the client would load from the worktree, through the real launcher, git and queue. An allowed start gets
    // as far as "was started before".
    const start = () => t.start().error;
    const put = (root: string, file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    };
    put(t.worktree, '.claude/settings.json', '{"mine":1}\n');
    expect(start()).toContain('.claude/settings.json is not the same');
    // As on the base branch, also when the main checkout does not have it.
    const main = (...a: string[]) => execFileSync('git', ['-C', t.repo, ...ID, ...a], { env: t.env, windowsHide: true, stdio: 'pipe' });
    put(t.repo, '.claude/settings.json', '{"mine":1}\n');
    main('add', '.claude/settings.json');
    main('commit', '-q', '-m', 'settings');
    fs.rmSync(path.join(t.repo, '.claude', 'settings.json'));
    expect(start()).toContain('was started before');
    await breathe();
    // A file the task owns: refused while the launcher finds no queue, allowed once the main checkout says where it is.
    put(t.worktree, '.mcp.json', '{}\n');
    expect(start()).toContain('.mcp.json is not the same');
    put(t.repo, 'queue.config.json', JSON.stringify({ baseBranch: 'main', dataFolder: '..' }));
    expect(start()).toContain('was started before');
    // One it does not own is still refused.
    put(t.worktree, '.claude/settings.json', '{"mine":2}\n');
    expect(start()).toContain('.claude/settings.json is not the same');
    // A project Ravenseat is copied into.
    put(t.repo, 'scripts/orchestrator/ravenseat.mjs', '');
    expect(start()).toContain('Ravenseat is copied into this project');
    await breathe();
  }, 120_000);

  it('SELF-CORE-1: a stand-in client that cannot commit: the runner commits the task\'s own file, once, with no hook, then leaves its message as the report', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-standin-')));
    temporary.push(dir);
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    copyRepoWithWorktree(repo, worktree, { extraBranch: { name: 'queue/T1', files: { 'old.txt': 'old\n' }, message: 'before' } });
    const git = (...a: string[]) => execFileSync('git', ['-C', worktree, ...a], { env: cleanGitEnv({}), encoding: 'utf8', windowsHide: true }).trim();
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@example.invalid');
    // A hook the builder could have written: it would stop every commit.
    git('config', 'core.hooksPath', 'hooks');
    fs.mkdirSync(path.join(worktree, 'hooks'));
    fs.writeFileSync(path.join(worktree, 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // REL-SMALL-1: and hooks named in git's settings, which core.hooksPath does not turn off. Each writes its name.
    const ran = path.join(dir, 'ran.txt');
    for (const event of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'post-checkout', 'post-index-change', 'reference-transaction', 'pre-auto-gc']) {
      git('config', `hook.own-${event}.command`, `echo ${event} >> "${ran.replace(/\\/g, '/')}"`);
      git('config', `hook.own-${event}.event`, event);
    }
    const hooksRan = () => {
      const names = fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '';
      fs.rmSync(ran, { force: true });
      return names;
    };
    const script = path.join(dir, 'standin.cjs');
    fs.writeFileSync(script, `
const fs = require('fs');
fs.readFileSync(0, 'utf8');
fs.writeFileSync('old.txt', 'changed\\n');
fs.writeFileSync('new [1].txt', 'new\\n');
fs.writeFileSync('other.txt', 'not mine\\n');
console.log(JSON.stringify({ ok: true, said: 'RESULT status=DONE branch=queue/T1 commits=0' }));
`);
    const adapter = { id: 'standin', builder: { program: 'standin', proves: [], command: () => ({ args: [], input: 'go' }), readEvent: (raw: { ok: boolean; said: string }) => ({ log: { kind: 'row' }, work: true, finished: true, success: raw.ok, text: raw.said }) } };
    const report = path.join(dir, 'T1', 'a1', 'track-result.md');
    const payload = { task_id: 'T1', track_id: 'T1', attempt_id: 'a1', role: 'track', class: 'K', branch: 'queue/T1', base_branch: 'main', root: repo, worktree, prompt_file: script, report_file: report };
    const before = git('rev-parse', 'HEAD');
    const ownedFiles = () => ['old.txt', 'new [1].txt'];
    const record = await CR.runBuilder(payload, { adapter, program: { command: process.execPath, pre: [script] }, commitWork: (p: object) => CR.commitWork(p, { ownedFiles }) });
    expect(hooksRan()).toBe('');
    expect(record).toMatchObject({ done: true, outcome: 'done', commits: 1, client: 'standin', head: git('rev-parse', 'HEAD') });
    // The same for the switch back to the branch. The plain git call before it runs them, on a git that knows such hooks.
    git('switch', '--quiet', '--detach');
    const [major, minor] = git('--version').split(/[ .]/).slice(2).map(Number);
    if (major > 2 || (major === 2 && minor >= 54)) expect(hooksRan()).toContain('post-checkout');
    expect(CR.takeBranch(payload)).toBeNull();
    expect(hooksRan()).toBe('');
    expect(git('diff', '--name-only', before, 'HEAD').split('\n').sort()).toEqual(['new [1].txt', 'old.txt']);
    expect(git('status', '--porcelain').split('\n').sort()).toEqual(['?? hooks/', '?? other.txt']);
    expect(fs.readFileSync(report, 'utf8')).toBe('RESULT status=DONE branch=queue/T1 commits=0\n');
    // Asked again, there is nothing to commit, so no commit is made.
    expect(CR.commitWork(payload, { ownedFiles })).toBe(0);
    expect(git('rev-parse', 'HEAD')).toBe(record.head);

    // SELF-REPORT-1: a fix round whose builder says DONE and crashes. The branch has the round before; git says what is left.
    const fix = path.join(dir, 'fix.cjs');
    const end = async (attempt: string) => {
      const file = path.join(dir, 'T1', attempt, 'track-result.md');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(fix, `require('fs').writeFileSync(${JSON.stringify(file)}, 'RESULT status=DONE branch=queue/T1\\n'); process.exitCode = 1;`);
      const at = new Date(Date.now() - 1000).toISOString();
      const r = await CR.runBuilder({ ...payload, attempt_id: attempt, report_file: file }, { adapter, program: { command: process.execPath, pre: [fix] } });
      const tasks = [{ id: 'T1', class: 'K', attempts: [{ id: attempt, state: 'running', launched: { at, pid: 1, heartbeat_file: CR.runFiles(file, attempt).beat, report_file: file } }] }];
      return { r, line: CR.builderItems(CR.builderRuns({ tasks }, { isAlive: () => false, sleeps: () => [] }), { cli: 'ravenseat' })[0].line as string };
    };
    const dirty = await end('a2');
    expect(dirty.r).toMatchObject({ outcome: 'crashed', commits: 0, ahead: 2, uncommitted: true });
    expect(dirty.line).toMatch(/uncommitted work in its worktree\)\. Next: ravenseat resume T1 --reason context \(/);
    fs.rmSync(path.join(worktree, 'hooks'), { recursive: true });
    fs.rmSync(path.join(worktree, 'other.txt'));
    const clean = await end('a3');
    expect(clean.r).toMatchObject({ outcome: 'crashed', commits: 0, ahead: 2, uncommitted: false });
    expect(clean.line).toMatch(/ Next: ravenseat receive T1$/);
  }, 60_000);

  // e2e-ok: only a real process shows that an agent which stays alive after its answer, or ignores a cancel, is gone afterwards.
  it('ACP-CORE-1: an agent that speaks ACP builds from the start file and one reviews; neither ends by itself, and none is left', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-acp-')));
    temporary.push(dir);
    const [repo, worktree] = [path.join(dir, 'repo'), path.join(dir, 'wt')];
    copyRepoWithWorktree(repo, worktree, { extraBranch: { name: 'queue/T1', files: { 'old.txt': 'old\n' }, message: 'before' } });
    const agent = path.resolve(__dirname, '..', '..', 'fixtures', 'clients', 'acp', 'fakeAgent.cjs');
    const { acpLines } = require(`${LIB}/clients/acp/transport.js`) as any; // eslint-disable-line @typescript-eslint/no-require-imports
    const { readEvent } = require(`${LIB}/clients/acp/events.js`) as any; // eslint-disable-line @typescript-eslint/no-require-imports
    const transport = (o: object) => acpLines({ ...o, cancelMs: 200, closeMs: 200 });
    const program = { command: process.execPath, pre: [agent] };
    const say = (text: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    const command = (script: object) => (p: { prompt_file: string }) => ({ args: [JSON.stringify(script)], input: p.prompt_file, access: 'full' });
    const pidIn = (file: string) => Number(fs.readFileSync(path.join(dir, file), 'utf8'));

    const prompt = path.join(dir, 'prompt-T1.md');
    fs.writeFileSync(prompt, 'the mission\n');
    const report = path.join(dir, 'T1', 'a1', 'track-result.md');
    const { start } = CR.runFiles(report, 'a1');
    fs.mkdirSync(path.dirname(report), { recursive: true });
    fs.writeFileSync(start, JSON.stringify({ schema: 'ravenseat.launch.v1', mode: 'local', role: 'track', task_id: 'T1', track_id: 'T1', attempt_id: 'a1', client: 'claude', class: 'K', delivery: 'code', branch: 'queue/T1', base_branch: 'main', root: repo, worktree, prompt_file: prompt, report_file: report, scratchpad: dir }));
    const works = { note: path.join(dir, 'builder.pid'), ignoresEof: true, turn: [{ write: ['new.txt', 'new\n'], commit: 'new.txt' }, say('RESULT status=DONE branch=queue/T1 commits=1')] };
    const builder = { id: 'claude', builder: { program: 'x', proves: [], transport, command: command(works), readEvent } };
    const record = await CR.runStarted(start, { adapter: builder, program });
    expect(record).toMatchObject({ done: true, outcome: 'done', exit_code: 0, commits: 1, report_status: 'DONE' });
    expect(PI.pidAlive(pidIn('builder.pid'))).toBe(false);

    // The reviewer is stopped in the middle of its prompt.
    const asked = path.join(dir, 'reviewer-reviewer.md');
    fs.writeFileSync(asked, 'the review\n');
    const hangs = { note: path.join(dir, 'reviewer.pid'), ignoresCancel: true, turn: [{ write: [path.join(dir, 'asked.txt'), 'x'] }, { hang: true }] };
    const reviewer = { id: 'claude', helper: { program: 'x', proves: [], transport, settings: () => ({}), command: command(hangs), readEvent } };
    const clients = { ...CL, currentHost: () => 'claude', host: () => reviewer, runsAsAgent: () => false, clientFor: () => reviewer };
    let file = '';
    const spawnRunner = (f: string) => {
      file = f;
      const { run, state_file } = JSON.parse(fs.readFileSync(f, 'utf8'));
      fs.writeFileSync(state_file, JSON.stringify({ run })); // it says that it runs, as the real process does
      return { pid: 0 };
    };
    RVS.reviewerLines([{ role: 'reviewer', prompt: asked }], { id: 'T1', root: dir }, { clients, spawnRunner, findProgram: () => program });
    let stop = () => {};
    const run = RVS.runHelper(file, { clients, program, onStop: (f: () => void) => (stop = f) });
    try {
      await until(() => fs.existsSync(path.join(dir, 'asked.txt')));
    } finally {
      stop();
    }
    expect((await run).outcome).toBe('stopped');
    expect(PI.pidAlive(pidIn('reviewer.pid'))).toBe(false);
  }, 60_000);

  // e2e-ok: the takeover script and the deliveries command themselves; both must follow the rule of the GONE line.
  it('SELF-REPORT-1: a crashed fix round with uncommitted work is not DELIVERED in the takeover, nor listed by deliveries; a clean one is', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-takeover-')));
    temporary.push(dir);
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    copyRepoWithWorktree(repo, worktree, { extraBranch: { name: 'queue/T1', files: { 'old.txt': 'old\n' }, message: 'round 0' } });
    fs.writeFileSync(path.join(worktree, 'fix.txt'), 'the fix\n');
    const configFile = path.join(dir, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', mode: 'lite', gates: { quick: [], full: [] } }));
    const env = cleanGitEnv({
      GIT_CONFIG_GLOBAL: '/dev/null', QUEUE_FOLDER: dir, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(dir, 'transcripts'), QUEUE_SCRATCHPAD: path.join(dir, 'scratch'),
    });
    const report = path.join(dir, 'scratch', 'T1', 'a2', 'track-result.md'); // TAKEOVER-ATTEMPT-1: the attempt's own folder
    const files = CR.runFiles(report, 'a2');
    fs.mkdirSync(path.dirname(report), { recursive: true });
    fs.writeFileSync(report, 'RESULT status=DONE branch=queue/T1 commits=1\n');
    const at = new Date(Date.now() - 600_000).toISOString();
    fs.writeFileSync(files.beat, JSON.stringify({ beatAt: at }));
    const task = { id: 'T1', title: 'T1', domain: 'd', class: 'K', status: 'review', started: at, branch: 'queue/T1', mission: 'm', value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: ['fix.txt'], added_by: 'owner', added_at: at };
    const seed = (file: string, more: object = {}) => seedQueue(dir, {
      projects: {},
      tasks: [{ ...task, ...more }],
      after: (queue) => {
        queue.tasks[0].attempts = [{ id: 'a2', client: 'claude', role: 'track', state: 'running', round: 1, reserved: at, started: at, artifacts: { report: file, handover: null }, launched: { at, mode: 'local', heartbeat_file: CR.runFiles(file, 'a2').beat, report_file: file } }];
      },
    });
    seed(report);
    const node = (script: string, ...a: string[]) => spawnSync(process.execPath, [script, ...a], { env, cwd: repo, encoding: 'utf8', windowsHide: true });
    const says = async (uncommitted: boolean) => {
      fs.writeFileSync(files.finish, JSON.stringify({ schema: 'ravenseat.run.v1', task_id: 'T1', attempt_id: 'a2', done: false, outcome: 'crashed', exit_code: 1, commits: 0, ahead: 1, uncommitted, report_status: 'DONE', finished_at: at }));
      const t = node(path.join(ROOT, 'scripts', 'orchestrator', 'queue-takeover.mjs'), '--json');
      expect(t.status, t.stderr).toBe(0);
      await breathe();
      const d = node(RAVENSEAT, 'deliveries');
      await breathe();
      const { activeOnes: [one], gone } = JSON.parse(t.stdout) as { activeOnes: { assessment: string; report: object | null }[]; gone: string[] };
      return { one, gone, deliveries: `${d.stdout}${d.stderr}` };
    };
    const dirty = await says(true);
    expect(dirty.one.assessment).not.toContain('DELIVERED');
    expect(dirty.one.report).toBeNull();
    expect(dirty.gone).toEqual([expect.stringMatching(/^GONE T1: .*uncommitted work in its worktree.* resume T1 /)]);
    expect(dirty.deliveries).not.toContain('receive T1');
    const clean = await says(false);
    expect(clean.one).toMatchObject({ assessment: expect.stringMatching(/^DELIVERED \(track-result\.md DONE/), report: { path: report } });
    expect(clean.gone).toEqual([]);
    expect(clean.deliveries).toContain('receive T1');

    // TAKEOVER-ATTEMPT-1: an attempt that names no report file (an agent in the chat) has it in the task's ordinary folder.
    const ordinary = path.join(dir, 'scratch', 'T1', 'track-result.md');
    fs.writeFileSync(ordinary, 'RESULT status=DONE branch=queue/T1 commits=1\n');
    seedQueue(dir, {
      projects: {},
      tasks: [task],
      after: (queue) => {
        queue.tasks[0].attempts = [{ id: 'a1', client: 'claude', role: 'track', state: 'running', round: 0, reserved: at, started: at, artifacts: { report: null, handover: null } }];
      },
    });
    const usual = node(path.join(ROOT, 'scripts', 'orchestrator', 'queue-takeover.mjs'), '--json');
    expect(JSON.parse(usual.stdout).activeOnes[0]).toMatchObject({ assessment: expect.stringMatching(/^DELIVERED \(track-result\.md DONE/), report: { path: ordinary } });
    await breathe();

    // reviewer#2:M1: the temp folder was cleared, so the run cannot be found; the copy kept in the data folder is the delivery.
    const kept = path.join(dir, 'mission', 'tracks');
    const cleared = path.join(os.tmpdir(), `queue-track-gone${process.pid}`, 'T1-r1', 'track-result.md'); // never made
    fs.mkdirSync(kept, { recursive: true });
    fs.renameSync(path.dirname(report), path.join(kept, 'T1-r1'));
    for (const f of Object.values(CR.runFiles(path.join(kept, 'T1-r1', 'track-result.md'), 'a2')) as string[]) fs.rmSync(f, { force: true });
    seed(cleared, { scratchpad: kept });
    expect(node(RAVENSEAT, 'deliveries').stdout).toContain('receive T1');
    await breathe();
    const t = node(path.join(ROOT, 'scripts', 'orchestrator', 'queue-takeover.mjs'), '--json');
    expect(JSON.parse(t.stdout).activeOnes[0].assessment).toMatch(/^DELIVERED \(track-result\.md DONE/);
  }, 60_000);

  // e2e-ok: the runner, wait and resume with real git: one command must leave nothing of the crashed builder behind.
  it('SELF-REPORT-1: a builder that says DONE and crashes with uncommitted work: the one command wait prints saves the work and starts the next run', async () => {
    const t = launched('FAKE CRASHES');
    t.git('config', 'user.name', 'queue-test'); // resume makes the save commit as the user
    t.git('config', 'user.email', 'queue-test@example.invalid');
    const said = t.wait().stdout;
    const next = /^BUILDER NOT DONE T1: .*uncommitted work in its worktree.* Next: \S+ (resume T1 --reason context .+?) \(it ends the attempt/m.exec(said);
    expect(next, said).not.toBeNull();
    expect(said).not.toContain('attempt close');
    await breathe();
    const r = t.cli(...next![1].split(' '));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Saved 1 uncommitted file(s)');
    await breathe();
    expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: .*1 new commit/m);
    expect(t.git('show', 'queue/T1:half [1].txt')).toBe('the fix');
    expect(t.git('log', '--format=%s', '-3', 'queue/T1').split('\n')).toEqual(['work', expect.stringMatching(/^wip: T1 /), 'before']);
    expect(t.git('status', '--porcelain')).toBe('');
  }, 240_000);

  type Task = { id: string; class: string; status: string; client?: string; attempts: { id: string; state: string; outcome?: string; client: string; guard: object; launched?: { report_file: string; pid: number } }[] };

  /**
   * A project whose orchestrator is this client, with one waiting task per class. A file each process loads first gives this
   * client a stand-in builder, and lets it host only where the shipped registry does not; nothing in the product is
   * switched. `hangs`: the stand-in notes its pid and then waits. `fails`: it ends with exit code 1 and no work.
   */
  function hostedBy(id: string, classes: Record<string, string>, { hangs = false, fails = false } = {}) {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-fill-')));
    temporary.push(dir);
    const repo = path.join(dir, 'repo');
    const scratch = path.join(dir, 'scratch');
    const bin = path.join(dir, 'bin');
    copyRepo(repo, { gitConfig: { 'user.name': 'queue-test', 'user.email': 'queue-test@example.invalid' } });
    const standin = `
const fs = require('fs');
fs.readFileSync(0, 'utf8');
if (${hangs}) {
  fs.writeFileSync(${JSON.stringify(path.join(dir, 'builder.pid'))}, String(process.pid));
  setTimeout(() => {}, 300_000);
} else if (${fails}) process.exitCode = 1;
else {
  fs.appendFileSync(process.env.RAVENSEAT_TASK_ID + '.txt', 'work\\n');
  console.log(JSON.stringify({ ok: true, said: 'RESULT status=DONE branch=' + process.env.RAVENSEAT_BRANCH + ' commits=0' }));
}
`;
    fs.mkdirSync(path.join(bin, 'node_modules', 'standin'), { recursive: true });
    fs.writeFileSync(path.join(bin, 'node_modules', 'standin', 'cli.js'), standin);
    fs.writeFileSync(path.join(bin, 'standin.cmd'), '');
    fs.writeFileSync(path.join(bin, 'standin'), `#!${process.execPath}\n${standin}`, { mode: 0o755 });
    const preload = path.join(dir, 'registry.cjs');
    const lib = path.join(ROOT, 'scripts', 'orchestrator', 'lib', 'clients');
    fs.writeFileSync(preload, `
const CL = require(${JSON.stringify(path.join(lib, 'index.js'))});
const file = require.resolve(${JSON.stringify(path.join(lib, id, 'index.js'))});
const builder = {
  program: 'standin', script: 'standin/cli.js', proves: [], command: () => ({ args: [], input: 'go' }),
  readEvent: (raw) => ({ log: { kind: 'row' }, work: true, finished: true, success: raw.ok, text: raw.said }),
};
const adapter = require(file); // may be frozen, so a copy takes its place
require.cache[file].exports = { ...adapter, builder };
const { host } = CL;
if (!CL.execution('${id}').host) CL.host = (x) => ((x || CL.currentHost()) === '${id}' ? CL.clientFor('${id}') : host(x));
`);

    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const noClaude = String(process.env[pathKey]).split(path.delimiter).filter((x) => !['claude', 'claude.exe', 'claude.cmd'].some((f) => fs.existsSync(path.join(x, f))));
    const configFile = path.join(repo, 'queue.config.json');
    // Without the plan review a D+ task gets first: this fill starts all three.
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', dataFolder: '..', mode: 'lite', gates: { quick: [], full: [] }, planReview: { classes: [] }, tracks: { launchEnvPass: ['NODE_OPTIONS'] } }));
    const env = cleanGitEnv({
      [pathKey]: [bin, ...noClaude].join(path.delimiter), GIT_CONFIG_GLOBAL: '/dev/null', RAVENSEAT_HOST: id,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${preload.replace(/\\/g, '/')}"`.trim(),
      QUEUE_FOLDER: dir, QUEUE_CONFIG: configFile, QUEUE_ROOT: repo, QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(dir, 'transcripts'),
    });
    expect(findProgram('claude', { script: CL.clientFor('claude').builder.script, env })).toBeNull();
    const at = new Date().toISOString();
    seedQueue(dir, {
      projects: {},
      limits: { maxConcurrent: 9, maxDPlus: 9 },
      tasks: Object.entries(classes).map(([task, cls]) => ({ id: task, title: task, domain: `d-${task}`, class: cls, status: 'waiting', mission: `Write ${task}.txt.`, value: 5, content_min: 60, owned_files: [`${task}.txt`], added_by: 'owner', added_at: at })),
    });

    const cli = async (...a: string[]) => {
      const r = spawnSync(process.execPath, [RAVENSEAT, ...a], { env, cwd: repo, encoding: 'utf8', windowsHide: true });
      await breathe();
      return { code: r.status, out: `${r.stdout}${r.stderr}` };
    };
    /** A command as the host runs it: in the background, to its end. */
    const background = (...a: string[]) => {
      const child = spawn(process.execPath, [RAVENSEAT, ...a], { env, cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      for (const s of [child.stdout, child.stderr]) s.on('data', (x) => (out += x));
      return { child, ended: new Promise<{ code: number | null; out: string }>((done) => child.on('close', (code) => done({ code, out }))) };
    };
    const tasks = () => JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8')).tasks as Task[];
    return { dir, repo, scratch, cli, background, tasks, fill: () => cli('fill', '--over-load', '--scratchpad', scratch) };
  }
  /** The commands a host is told to run, as arguments: the lines `  <ravenseat> start <id> --run <attempt>`. */
  const commandsIn = (out: string) => [...out.matchAll(/^ {2}\S.* (start \S+ --run \S+)$/gm)].map((m) => m[1].split(' '));
  const CLASSES = { T1: 'K', T2: 'D', T3: 'D+' };
  const finishOf = (t: Task) => CR.runFiles(t.attempts[0].launched!.report_file, t.attempts[0].id).finish as string;
  const allDone = (tasks: Task[], id: string) => {
    for (const t of tasks) {
      expect(JSON.parse(fs.readFileSync(finishOf(t), 'utf8'))).toMatchObject({ task_id: t.id, done: true, client: id, commits: 1 });
      // The attempt belongs to the client that ran, with what that client can do.
      expect(t.attempts).toHaveLength(1);
      expect(t.attempts[0]).toMatchObject({ client: id, guard: AT.guardFor(CL.clientFor(id).capabilities) });
    }
  };
  const allRunning = Object.entries(CLASSES).map(([task, cls]) => [task, cls, 'running', undefined]);

  // e2e-ok: the fill command itself, from the queue to the finish files.
  it('SELF-CORE-1: fill on a codex host starts its own client for K, D and D+, with no Claude Code on the machine', async () => {
    const h = hostedBy('codex', CLASSES);
    const { code, out } = await h.fill();
    expect(code, out).toBe(0);
    expect(out).not.toMatch(/LAUNCH FAILED|subagent_type=/);
    expect(commandsIn(out)).toEqual([]);
    const tasks = h.tasks();
    expect(tasks.map((t) => [t.id, t.class, t.status, t.client]), out).toEqual(allRunning);
    await until(() => tasks.every((t) => fs.existsSync(finishOf(t))), 60_000);
    allDone(tasks, 'codex');
  }, 240_000);

  // e2e-ok: the commands fill prints, as an Antigravity host runs them: in parallel, each to its end.
  it('AGY-FOREGROUND-1: fill on an antigravity host starts nothing and prints one command per builder; each runs its builder to the end, once', async () => {
    const h = hostedBy('antigravity', CLASSES);
    const { code, out } = await h.fill();
    expect(code, out).toBe(0);
    expect(out).not.toMatch(/LAUNCHED|LAUNCH FAILED|subagent_type=/);
    const commands = commandsIn(out);
    expect(commands, out).toEqual(['T1', 'T2', 'T3'].map((t) => ['start', t, '--run', 'a1']));
    expect(h.tasks().map((t) => [t.id, t.class, t.status, t.client]), out).toEqual(allRunning);
    // Nothing runs, and no worktree hides from the pulse that nothing does.
    expect(h.tasks().map((t) => [t.attempts[0].state, t.attempts[0].launched])).toEqual(Array(3).fill(['reserved', undefined]));
    expect(fs.existsSync(path.join(h.repo, '.claude', 'worktrees'))).toBe(false);

    // The first command twice at the same time: one builder.
    const [again, ...ran] = await Promise.all([commands[0], ...commands].map((c) => h.background(...c).ended));
    const [one, other] = [again, ran[0]].sort((x) => (x.out.includes('BUILDER DONE') ? -1 : 1));
    expect(other, one.out).toMatchObject({ code: 0, out: expect.stringMatching(/^T1 a1 was started before .*Nothing new was started\./) });
    for (const [i, r] of [one, ...ran.slice(1)].entries()) {
      expect(r.code, r.out).toBe(0);
      expect(r.out).toMatch(new RegExp(`^BUILDER DONE T${i + 1}: .*1 new commit.* Next: \\S.* pulse-check`, 'm'));
    }
    allDone(h.tasks(), 'antigravity');
    for (const t of h.tasks()) expect(PI.pidAlive(t.attempts[0].launched!.pid)).toBe(false);
    // After the end: one line and no new run.
    const after = await h.cli(...commands[0]);
    expect(after).toEqual({ code: 0, out: expect.stringMatching(/^T1 a1 was started before .*Nothing new was started\..*\n$/) });
    expect(execFileSync('git', ['-C', h.repo, 'show', 'queue/T1:T1.txt'], { env: cleanGitEnv(), encoding: 'utf8', windowsHide: true })).toBe('work\n');
  }, 240_000);

  // e2e-ok: the failure path: only real processes show that a command that is killed takes its builder with it.
  it('AGY-FOREGROUND-1: a command that is stopped stops its builder, and resume prints the command of the next run', async () => {
    const h = hostedBy('antigravity', { T1: 'K' }, { hangs: true });
    const [command] = commandsIn((await h.fill()).out);
    const { child, ended } = h.background(...command);
    const pidFile = path.join(h.dir, 'builder.pid');
    await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '', 60_000);
    await until(() => h.tasks()[0].attempts[0].state === 'running');
    const [t] = h.tasks();
    child.kill('SIGKILL');
    await until(() => fs.existsSync(finishOf(t)));
    expect(JSON.parse(fs.readFileSync(finishOf(t), 'utf8'))).toMatchObject({ done: false, outcome: 'stopped' });
    await ended;
    await until(() => ![Number(fs.readFileSync(pidFile, 'utf8')), t.attempts[0].launched!.pid].some((p) => PI.pidAlive(p)));
    const resumed = await h.cli('resume', 'T1', '--reason', 'context', '--scratchpad', h.scratch);
    expect(resumed.code, resumed.out).toBe(0);
    expect(commandsIn(resumed.out), resumed.out).toEqual([['start', 'T1', '--run', 'a2']]);
    expect((await h.cli(...command)).out).toMatch(/^T1 a1 has ended .*Nothing new was started\./);
  }, 240_000);

  // e2e-ok: the exit code and the last line are all the host sees of a run that failed; only the real command shows them.
  it('AGY-FOREGROUND-1: a builder that fails, and one that cannot start: exit 1, the reason in one line, and the attempt closed', async () => {
    const h = hostedBy('antigravity', { T1: 'K', T2: 'K' }, { fails: true });
    const [first, second] = commandsIn((await h.fill()).out);
    const failed = await h.cli(...first);
    expect(failed.out).toMatch(/^BUILDER NOT DONE T1: .* Next: \S.* pulse-check$/m);
    expect(failed.code).toBe(1);
    const t1 = () => h.tasks().find((t) => t.id === 'T1')!;
    expect(JSON.parse(fs.readFileSync(finishOf(t1()), 'utf8'))).toMatchObject({ done: false, exit_code: 1, commits: 0 });
    // The attempt is closed by the next step, and the next run is a command again.
    const resumed = await h.cli('resume', 'T1', '--reason', 'context', '--scratchpad', h.scratch);
    expect(resumed.code, resumed.out).toBe(0);
    expect(commandsIn(resumed.out), resumed.out).toEqual([['start', 'T1', '--run', 'a2']]);
    expect(t1().attempts.map((x) => x.state)).toEqual(['ended', 'reserved']);

    // The runner refuses a project Ravenseat is copied into: the command itself says so and gives the task back.
    fs.mkdirSync(path.join(h.repo, 'scripts', 'orchestrator'), { recursive: true });
    fs.writeFileSync(path.join(h.repo, 'scripts', 'orchestrator', 'ravenseat.mjs'), '');
    const refused = await h.cli(...second);
    expect(refused.out).toMatch(/^LAUNCH FAILED T2: .*Ravenseat is copied into this project/m);
    expect(refused.out).not.toContain('BUILDER');
    expect(refused.code).toBe(1);
    const t2 = h.tasks().find((t) => t.id === 'T2')!;
    expect([t2.status, t2.attempts.map((x) => [x.state, x.outcome])], refused.out).toEqual(['waiting', [['ended', 'launch-failed']]]);
  }, 240_000);

  /** Takes the attempt as `start --run` does, `sec` seconds ago, by a command that was gone before it launched anything. */
  function takenAgo(h: ReturnType<typeof hostedBy>, attempt: string, sec: number) {
    const file = path.join(h.dir, 'queue.json');
    const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
    const x = queue.tasks[0].attempts.find((y: { id: string }) => y.id === attempt);
    const now = new Date(Date.now() - sec * 1000).toISOString();
    if (x.prepared.taken) x.prepared.taken = now;
    else expect(CLN.takePrepared(queue.tasks[0], attempt, { now })).toHaveProperty('prepared');
    fs.writeFileSync(file, JSON.stringify(queue, null, 2));
  }
  const attemptsOf = (h: ReturnType<typeof hostedBy>) => h.tasks()[0].attempts.map((x) => [x.id, x.state, x.outcome]);

  // e2e-ok: the advised way out, with the real fill: only the command itself shows that it reserves and prints a new attempt.
  it('AGY-FOREGROUND-1: a first start whose command died before the launch: fill gives a new attempt after the launch limit, not before', async () => {
    const h = hostedBy('antigravity', { T1: 'K' });
    const [first] = commandsIn((await h.fill()).out);
    const again = () => h.cli('fill', '--ids', 'T1', '--over-load', '--scratchpad', h.scratch);
    takenAgo(h, 'a1', 5);
    const early = await again();
    expect(commandsIn(early.out), early.out).toEqual([first]);
    expect((await h.cli(...first)).out).toMatch(/^T1 a1 was started before .*Nothing new was started\./);
    expect(attemptsOf(h)).toEqual([['a1', 'reserved', undefined]]);

    takenAgo(h, 'a1', 90);
    expect((await h.cli('set', 'T1', 'waiting')).code).toBe(0);
    const late = await again();
    expect(late.code, late.out).toBe(0);
    expect(commandsIn(late.out), late.out).toEqual([['start', 'T1', '--run', 'a2']]);
    expect(attemptsOf(h)).toEqual([['a1', 'ended', 'launch-failed'], ['a2', 'reserved', undefined]]);
    expect((await h.cli(...first)).out).toMatch(/^T1 a1 has ended \(launch-failed\)\. Nothing new was started\./);
    const ran = await h.cli('start', 'T1', '--run', 'a2');
    expect(ran.out).toMatch(/^BUILDER DONE T1: /m);
    expect(ran.code).toBe(0);
  }, 240_000);

  // e2e-ok: the same for a round, with the real resume.
  it('AGY-FOREGROUND-1: a round whose command died before the launch: resume gives the same round a new attempt after the launch limit, not before', async () => {
    const h = hostedBy('antigravity', { T1: 'K' });
    await h.fill();
    execFileSync('git', ['-C', h.repo, 'branch', 'queue/T1'], { env: cleanGitEnv(), windowsHide: true });
    const resume = () => h.cli('resume', 'T1', '--reason', 'context', '--scratchpad', h.scratch);
    // The first start's command is still starting its builder: no round beside it.
    takenAgo(h, 'a1', 5);
    const refused = await resume();
    expect(refused.code, refused.out).not.toBe(0);
    expect(refused.out).toMatch(/T1: the command of attempt a1 was run at .* and is starting its builder/);
    expect(attemptsOf(h)).toEqual([['a1', 'reserved', undefined]]);

    takenAgo(h, 'a1', 90);
    const round = await resume();
    expect(commandsIn(round.out), round.out).toEqual([['start', 'T1', '--run', 'a2']]);
    takenAgo(h, 'a2', 5);
    expect(commandsIn((await resume()).out)).toEqual([['start', 'T1', '--run', 'a2']]);
    expect((await h.cli('start', 'T1', '--run', 'a2')).out).toMatch(/^T1 a2 was started before /);
    takenAgo(h, 'a2', 90);
    const late = await resume();
    expect(late.code, late.out).toBe(0);
    expect(commandsIn(late.out), late.out).toEqual([['start', 'T1', '--run', 'a3']]);
    expect(attemptsOf(h)).toEqual([['a1', 'ended', 'launch-failed'], ['a2', 'ended', 'launch-failed'], ['a3', 'reserved', undefined]]);
    expect(h.tasks()[0].attempts.map((x) => (x as unknown as { round: number }).round)).toEqual([0, 2, 2]);
    expect((await h.cli('start', 'T1', '--run', 'a3')).out).toMatch(/^BUILDER DONE T1: /m);
  }, 240_000);

  /**
   * A launched run whose client waits for release(). The project's own config turns the automatic steps on and names a data
   * folder outside the project: the runner has no QUEUE_ variable, so that file is its only way to the queue.
   */
  function launchedSafe(more: object = {}) {
    const go = path.join(os.tmpdir(), `rs-go-${process.pid}-${temporary.length}`);
    temporary.push(go);
    const t = launched(`do the work\nWAIT FOR ${go}`, more, { baseBranch: 'main', dataFolder: '..', mode: 'lite', gates: { quick: [], full: [] }, autonomy: { transitions: 'safe' } });
    const read = (name: string) => JSON.parse(fs.readFileSync(path.join(t.dir, name), 'utf8'));
    return { ...t, release: () => fs.writeFileSync(go, ''), read, status: () => read('queue.json').tasks[0].status as string };
  }

  // e2e-ok: the runner's own end starts the receive; only the real processes show that nobody else has to.
  it('CDX-AUTO-RECEIVE-1: a DONE builder is received with no command run, once, and its slot is free', async () => {
    const t = launchedSafe();
    expect(GU.spaceUse(t.read('queue.json')).agents).toBe(1);
    t.release();
    for (const end = Date.now() + 90_000; t.status() === 'running' && Date.now() < end; ) await new Promise((r) => setTimeout(r, 200));
    const runs = path.join(t.dir, 'runs');
    const logs = fs.existsSync(runs) ? fs.readdirSync(runs).filter((n) => n.endsWith('.log')).map((n) => `${n}: ${fs.readFileSync(path.join(runs, n), 'utf8')}`) : ['no receive was started'];
    expect(t.status(), logs.join('\n')).toBe('review');
    expect(GU.spaceUse(t.read('queue.json'), { busy: null }).agents).toBe(0);
    const receives = () => t.read('auto-transitions.json').entries.filter((e: { kind: string }) => e.kind === 'auto-receive');
    expect(receives()).toEqual([expect.objectContaining({ task_id: 'T1', head_sha: t.git('rev-parse', 'queue/T1') })]);
    // The Claude Code hook's own start for the same delivery finds it handled.
    const again = spawnSync(process.execPath, [path.resolve(RAVENSEAT, '..', 'hook-time.mjs'), '--auto-receive', 'T1', '--scratchpad', t.scratch], { env: cleanGitEnv(), cwd: t.repo, encoding: 'utf8', windowsHide: true });
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).not.toContain('receive started');
    expect(receives()).toHaveLength(1);
    await breathe();
  }, 120_000);

  // e2e-ok: the choice is made in client-runner.mjs itself, after the run; the same settings as above, so only command_pid differs.
  it('AGY-FOREGROUND-1: a run that a command stays with starts no receive of its own', async () => {
    const t = launchedSafe({ command_pid: process.pid });
    t.release();
    await until(() => fs.existsSync(t.files.finish) && !PI.pidAlive(t.res.pid));
    expect(JSON.parse(fs.readFileSync(t.files.finish, 'utf8'))).toMatchObject({ done: true, outcome: 'done' });
    const events = fs.readFileSync(t.files.events, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(events.at(-1)).toMatchObject({ type: 'auto_receive', started: false, reason: expect.stringContaining('the command that stays with this run') });
    expect(fs.existsSync(path.join(t.dir, 'auto-transitions.json')) ? t.read('auto-transitions.json').entries.filter((e: { kind: string }) => e.kind === 'auto-receive') : []).toEqual([]);
    expect(t.status()).toBe('running');
    await breathe();
  }, 120_000);

  // e2e-ok: the failure path through the real runner: a receive that cannot start leaves the finished run as it was.
  it('CDX-AUTO-RECEIVE-1: when the receive cannot start, the run stays done and wait names it', async () => {
    const t = launchedSafe();
    fs.writeFileSync(path.join(t.dir, 'runs'), 'a file where the runs folder should be');
    t.release();
    await until(() => fs.existsSync(t.files.finish) && !PI.pidAlive(t.res.pid));
    expect(JSON.parse(fs.readFileSync(t.files.finish, 'utf8'))).toMatchObject({ done: true, outcome: 'done' });
    expect(t.status()).toBe('running');
    const events = fs.readFileSync(t.files.events, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(events.at(-1)).toMatchObject({ type: 'auto_receive', started: false, reason: expect.stringMatching(/^error: EEXIST/) });
    fs.rmSync(path.join(t.dir, 'runs'));
    expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: .* Next: .+ receive T1 --scratchpad /m);
    await breathe();
  }, 120_000);

  // e2e-ok: that the runner itself saves the pause, and that a waiting command sees it end, only shows between real processes.
  it('CODEX-QUOTA-PAUSE-1 acceptance 1 and 3: the leading client ends at its limit: a pause until its time, and wait --pulse ends after it', async () => {
    const reset = new Date(Date.now() + 26 * 3600_000);
    const until = new Date(new Date(reset).setSeconds(59, 0)).toISOString();
    const words = `${reset.toLocaleString('en-US', { month: 'short' })} ${reset.getDate()}th, ${reset.getFullYear()} ${reset.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
    // No RAVENSEAT_HOST and no takeover in this data folder: Claude Code leads, and the fake is its program.
    const t = launched(`FAKE LIMIT You've hit your usage limit, try again at ${words}.`, {}, { baseBranch: 'main', dataFolder: '..', mode: 'lite', gates: { quick: [], full: [] } });
    const when = new Date(until).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const said = t.wait('0.01', '--pulse');
    expect(said.stdout, said.stderr).toContain(` Next: wait until ${when}, when the usage limit resets`);
    const file = path.join(t.dir, 'usage-limit.json');
    const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(rec).toMatchObject({ until, source: 'client' });
    await breathe();
    const refused = t.cli('resume', 'T1', '--reason', 'context', '--scratchpad', t.scratch);
    expect([refused.code, refused.out.includes('USAGE LIMIT')]).toEqual([12, true]);
    await breathe();
    // The same pause, but over in a few seconds: the wait that saw it on ends by itself.
    fs.writeFileSync(file, JSON.stringify({ ...rec, until: new Date(Date.now() + 8000).toISOString() }));
    const over = t.wait('0.01', '--pulse');
    expect(over.stdout, over.stderr).toMatch(/^USAGE LIMIT OVER: .*\nrun: \S+ pulse-check$/m);
    expect(over.stdout).not.toContain('TIMEOUT');
    await breathe();
  }, 120_000);

  it('a second round through resume runs in the worktree resume detached, on the branch again', async () => {
    const t = launched('do the work');
    expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: /m);
    await breathe();
    const received = t.cli('receive', 'T1', '--scratchpad', t.scratch);
    expect(received.code, received.out).toBe(0);
    await breathe();
    const findings = path.join(t.dir, 'findings.md');
    fs.writeFileSync(findings, '- H1: say it better in new.txt\n');
    const first = t.git('rev-parse', 'queue/T1');
    // A hook in a folder the builder can write notes the branch it runs on: nothing when resume detaches, and the runner's
    // own switch back must not run it.
    const noted = path.join(t.dir, 'hook-ran');
    fs.mkdirSync(path.join(t.worktree, '.husky'));
    fs.writeFileSync(path.join(t.worktree, '.husky', 'post-checkout'), `#!/bin/sh\ngit symbolic-ref -q HEAD >> '${noted.replace(/\\/g, '/')}'\nexit 0\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(t.repo, '.git', 'info', 'exclude'), '\n.husky/\n');
    t.git('config', 'core.hooksPath', '.husky');
    const resumed = t.cli('resume', 'T1', '--reason', 'fix', '--new-agent', '--findings-file', findings, '--scratchpad', t.scratch);
    expect(resumed.out).toContain('freed for the new agent (git switch --detach)');
    expect(resumed.out).not.toContain('LAUNCH FAILED');
    expect(resumed.code, resumed.out).toBe(0);
    expect(fs.readFileSync(noted, 'utf8')).toBe('');
    await breathe();
    expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: .*1 new commit/m);
    expect(t.git('symbolic-ref', '--short', 'HEAD')).toBe('queue/T1');
    expect(t.git('rev-parse', 'queue/T1^')).toBe(first);
    await breathe();
  }, 240_000);

  // e2e-ok: resume writes the mission file and start --run looks for it; only the two real commands show that they agree on where.
  it('ACP-CLIENT-1: a round for OpenCode made with another scratchpad: the command resume prints finds its mission file', async () => {
    const t = launched('do the work');
    expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: /m);
    await breathe();
    const received = t.cli('receive', 'T1', '--scratchpad', t.scratch);
    expect(received.code, received.out).toBe(0);
    await breathe();
    const file = path.join(t.dir, 'queue.json');
    const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
    queue.tasks[0].client = 'opencode';
    fs.writeFileSync(file, JSON.stringify(queue, null, 2));
    const other = path.join(t.dir, 'other');
    fs.mkdirSync(other);
    const resumed = t.cli('resume', 'T1', '--reason', 'context', '--scratchpad', other);
    expect(resumed.code, resumed.out).toBe(0);
    expect(resumed.out).toMatch(/ start T1 --run a2$/m);
    await breathe();
    // A stand-in that cannot run comes first on PATH, so a real OpenCode on the machine is never started.
    const bin = path.join(t.dir, 'bin');
    const program = path.join(bin, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    for (const f of [program, path.join(bin, 'opencode.cmd')]) fs.writeFileSync(f, '');
    fs.writeFileSync(path.join(bin, 'opencode'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const { code, out } = t.cli('start', 'T1', '--run', 'a2');
    expect(out).toMatch(/^BUILDER NOT DONE T1: /m);
    expect(code).toBe(1);
    const task = JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0];
    expect(task.scratchpad).toBe(t.scratch);
    expect(fs.existsSync(path.join(other, 'prompt-T1-r1.md'))).toBe(true);
  }, 240_000);

  it('stopping a run stops only the process the runner started, wait says it is not done, and its next command starts a new run', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, env: cleanGitEnv() });
    try {
      const t = launched('FAKE HANGS');
      await until(() => fs.existsSync(path.join(path.dirname(t.report), 'started.json')));
      const { pid } = t.started();
      expect(PI.pidAlive(pid)).toBe(true);
      const stop = spawnSync(process.execPath, [path.resolve(RAVENSEAT, '..', 'client-runner.mjs'), '--stop', t.files.start], { env: t.env, encoding: 'utf8', windowsHide: true });
      expect(stop.status, stop.stderr).toBe(0);
      await until(() => fs.existsSync(t.files.finish));
      expect(JSON.parse(fs.readFileSync(t.files.finish, 'utf8'))).toMatchObject({ done: false, outcome: 'stopped' });
      await until(() => !PI.pidAlive(pid) && !PI.pidAlive(t.res.pid));
      expect(PI.pidAlive(other.pid)).toBe(true);
      const said = t.wait('0.01', '--pulse').stdout;
      const next = /^BUILDER NOT DONE T1: it was stopped\. Next: \S+ (resume T1 --reason context .+?) \(it ends the attempt/m.exec(said);
      expect(next, said).not.toBeNull();
      const r = t.cli(...next![1].split(' '));
      expect(r.code, r.out).toBe(0);
      await breathe();
      // The new prompt does not ask the fake to hang, so this round does the work.
      expect(t.wait().stdout).toMatch(/^BUILDER DONE T1: .*1 new commit/m);
    } finally {
      other.kill();
    }
  }, 240_000);
});

describe('CODEX-PATH-TEST-1: the whole queue with only a stand-in Codex on PATH', () => {
  /** One project for both cases, made by the first that runs: setup, init, takeover and the leader's first pulse, each as printed. */
  let made: ReturnType<typeof lead> | null = null;
  const led = () => (made ??= lead());
  async function lead() {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-codex-path-')));
    temporary.push(folder);
    const p = codexOnlyProject(folder);
    for (const name of ['claude', 'agy']) expect(findProgram(name, { script: CL.clientFor('claude').builder.script, env: p.env }), name).toBeNull();
    const scratch = path.join(folder, 'scratch');
    const git = (...a: string[]) => execFileSync('git', ['-C', p.repo, ...a], { env: p.env, encoding: 'utf8', windowsHide: true }).trim();
    /** A command that must succeed; gives what it printed. pulse-check ends with 13 when it lists something to do. */
    const ok = async (...a: string[]) => {
      const r = await p.run(...a);
      expect(a[0] === 'pulse-check' ? [0, 13] : [0], `${a.join(' ')}\n${r.out}\n${JSON.stringify(p.runs())}`).toContain(r.code);
      return r.out;
    };
    const wait = () => ok('wait', '--pulse', '--timeout', '0.03', '--scratchpad', scratch);
    const add = (id: string) => ok('add', '--json', JSON.stringify({ id, title: `Write ${id}`, mission: `Write ${id}.txt.`, domain: `d-${id}`, class: 'K', owned_files: [`${id}.txt`] }));
    const fill = (id: string) => ok('fill', '--ids', id, '--over-load', '--scratchpad', scratch);
    const task = (id: string) => JSON.parse(fs.readFileSync(path.join(p.data, 'queue.json'), 'utf8')).tasks.find((t: { id: string }) => t.id === id);
    /** The next command a printed line names for this task, as arguments. */
    const next = (out: string, line: RegExp) => {
      const said = line.exec(out)?.[1];
      expect(said, out).toBeDefined();
      return said!.split(' ');
    };

    expect(await ok('setup', '--client', 'codex', '--apply')).toMatch(/^Next: commit .* run ravenseat init .* ravenseat open-codex and ask it to take over the queue\.$/m);
    git('add', '-A');
    git('commit', '-q', '-m', 'queue files');
    expect(await ok('init')).toMatch(/^Next: ravenseat add .* ravenseat open-codex and ask it to take over the queue\.$/m);
    git('commit', '-q', '-am', 'queue mode');
    expect(await ok('takeover')).toContain('Orchestrator cursor: none');
    expect(await ok('orchestrator', 'pulse', '--session', 'codex-1', '--host', 'codex')).toContain('host codex');
    return { ...p, scratch, git, ok, wait, add, fill, task, next };
  }

  /**
   * What was printed so far that names Claude Code or one of its commands. Left out: this checkout's own path, two names of files
   * and folders, and the one agreed form, a second choice in brackets after the ravenseat command (CODEX-ONLY-START-1).
   */
  const claudeLines = (said: string) =>
    said
      .replaceAll(path.dirname(ROOT), '')
      .replaceAll('CLAUDE.queue.md', '')
      .replace(/\.claude([\\/])worktrees\1/g, '')
      .replace(/ \(in Claude Code: \/ravenseat:[a-z-]+\)/g, '')
      .split('\n')
      .filter((l) => /claude|\/ravenseat:/i.test(l));

  // e2e-ok: the commands a user and a Codex session run, one after the other; only the real ones show that each finds the last one's work.
  it('acceptance 1 and 3: setup, init, takeover, fill, receive, review, one fix round and merge, and no line names a Claude Code step', async () => {
    const q = await led();
    await q.add('T1');
    expect(await q.fill('T1')).toMatch(/^LAUNCHED T1 .*builder codex\)$/m);
    await q.ok(...q.next(await q.wait(), /^BUILDER DONE T1: .* Next: \S+ (receive T1 .+)$/m));
    expect(await q.wait()).toMatch(/^REVIEWER DONE T1 reviewer-light: /m);
    expect(await q.ok('resume', 'T1', '--reason', 'fix', '--from', 'reviewer-light', '--new-agent', '--scratchpad', q.scratch)).toMatch(/^LAUNCHED T1-r1 .*builder codex\)$/m);
    await q.ok(...q.next(await q.wait(), /^BUILDER DONE T1: .* Next: \S+ (receive T1 .+)$/m));
    expect(await q.wait()).toMatch(/^REVIEWER DONE T1 reviewer-light: /m);
    expect(await q.ok('merge', 'T1')).toMatch(/^T1: 1 review item\(s\) closed by .*: reviewer-light#1:codex-M1 fixed /m);

    expect(q.git('show', 'main:T1.txt')).toBe('first\nfixed');
    expect(q.task('T1').status).toBe('done');
    expect(q.task('T1').attempts.map((x: { client: string }) => x.client)).toEqual(['codex', 'codex']);
    const review = { as: 'reviewer-light', id: 'T1' };
    expect(q.runs().filter((r) => r.id === 'T1')).toEqual([{ as: 'builder', id: 'T1' }, { ...review, fixed: false }, { as: 'builder', id: 'T1' }, { ...review, fixed: true }]);
    expect(claudeLines(q.said())).toEqual([]);
  }, 240_000);

  // e2e-ok: the pause is saved by the run's own process and read by the next leader's commands; only real processes show both.
  it('acceptance 2 and 3: a quota stop pauses the queue, a new leader takes over from one that was killed, and the work goes on after the reset', async () => {
    const q = await led();
    await q.add('T2');
    const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
    fs.writeFileSync(q.limit, String(reset));
    await q.fill('T2');
    const when = new Date(reset * 1000).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const again = q.next(await q.wait(), new RegExp(`^BUILDER NOT DONE T2: .* Next: wait until ${when}, when the usage limit resets .*After that: \\S+ (resume T2 --reason context.*?)(?: \\(.*)?$`, 'm'));
    const pause = path.join(q.data, 'usage-limit.json');
    const rec = JSON.parse(fs.readFileSync(pause, 'utf8'));
    expect(rec).toMatchObject({ until: new Date(reset * 1000).toISOString(), type: 'five_hour', source: 'client' });
    const early = await q.run(...again);
    expect([early.code, early.out.includes(`reached until ${when}`)], early.out).toEqual([12, true]);

    // The leader is killed while it waits. The next one sees who led, the task and the pause.
    const leader = q.start('wait', '--pulse', '--timeout', '0.1', '--scratchpad', q.scratch);
    await until(() => leader.out().includes('Waiting for the owner'), 60_000);
    leader.kill();
    await leader.ended;
    const takeover = await q.ok('takeover');
    expect(takeover).toMatch(/another orchestrator may be alive .*codex-1/);
    expect(takeover).toContain('T2');
    expect(await q.ok('orchestrator', 'pulse', '--session', 'codex-2', '--host', 'codex')).toContain(`USAGE LIMIT: the session limit is reached until ${when}`);

    // The reset: Codex has quota again, and the pause this wait saw on is over in a few seconds.
    fs.rmSync(q.limit);
    const waiting = q.start('wait', '--pulse', '--timeout', '0.03', '--scratchpad', q.scratch);
    await until(() => waiting.out().includes('Waiting for the owner'), 60_000);
    fs.writeFileSync(pause, JSON.stringify({ ...rec, until: new Date(Date.now() + 6000).toISOString() }));
    expect((await waiting.ended).out).toMatch(/^USAGE LIMIT OVER: /m);
    expect(await q.ok('pulse-check')).toMatch(/The usage limit has reset\. Tracks that were running when it hit: T2\./);
    await q.ok(...again);
    await q.ok(...q.next(await q.wait(), /^BUILDER DONE T2: .* Next: \S+ (receive T2 .+)$/m));
    // The reviewer that receive started ends too: it holds files in the folder the cleanup removes.
    const state = path.join(q.scratch, 'rev-T2', 'reviewer-reviewer-light.state.json');
    await until(() => q.runs().some((r) => r.id === 'T2' && r.as === 'reviewer-light') && !PI.pidAlive(JSON.parse(fs.readFileSync(state, 'utf8')).pid), 60_000);
    expect(q.task('T2').status).toBe('review');
    expect(q.git('show', 'queue/T2:T2.txt')).toBe('first');
    expect(q.runs().filter((r) => r.id === 'T2')).toEqual([{ as: 'limit', id: 'T2' }, { as: 'builder', id: 'T2' }, { as: 'reviewer-light', id: 'T2', fixed: false }]);
    expect(claudeLines(q.said())).toEqual([]);
  }, 240_000);
});

describe('CDX-WAKE-1: ravenseat open-codex and the wake message, with a fake codex program', () => {
  const folder = () => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-codex-host-'));
    temporary.push(made);
    return made;
  };

  // e2e-ok: only separate, real processes show who gets the token, who gets the message and what outlives the server.
  it('acceptance 1 and 2: the terminal is on a local server with a token; a wait that ends sends one message, a stopped one none', async () => {
    const p = codexHostProject(folder());
    const r = await p.run(['open-codex']);
    const rows = p.rows();
    expect(rows.map((x) => x.as), r.out).toEqual(['server', 'terminal', 'stopped wait', 'queue', 'wait']);
    const [server, terminal, stopped, queue, wait] = rows;
    const url = server.args[server.args.indexOf('--listen') + 1];
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+$/);
    expect(server.args.slice(-3)).toEqual(['capability-token', '--ws-token-sha256', createHash('sha256').update(server.auth).digest('hex')]);
    expect(terminal.args).toEqual(['--remote', url, '--remote-auth-token-env', 'RAVENSEAT_CODEX_AUTH']);
    expect(terminal.auth).toBe(server.auth);
    expect(stopped.out).toContain('Waiting for the owner');
    expect(queue.args).toEqual([
      'queue', '--remote', url, '--remote-auth-token-env', 'RAVENSEAT_CODEX_AUTH', '--thread', THREAD, '--message', 'Ravenseat: the queue changed. Run ravenseat pulse-check.',
    ]);
    expect(queue.auth).toBe(server.auth);
    expect(wait.out).toContain('Wakeup: leave ravenseat wait running and end the turn');
    expect(wait.out).toMatch(/TIMEOUT, nothing changed[\s\S]*Wakeup: the message was sent\./);
    expect(wait.code).toBe(0);
    // The token is in no argument and no output, the exit code is the terminal's, and the server is gone.
    expect(JSON.stringify(rows.map((x) => [x.args, x.out])) + r.out).not.toContain(server.auth);
    expect(r.code).toBe(3);
    for (let i = 0; i < 50 && (await serverAnswers(url)); i++) await new Promise((f) => setTimeout(f, 100));
    expect(await serverAnswers(url)).toBe(false);
    // Only the server: a command that ran below it goes on. This one is a wait, which sees that its session is over and ends.
    const over = 'Wakeup: the local Codex server has ended, and the session with it.';
    for (let i = 0; i < 300 && !p.leftOut().includes(over); i++) await new Promise((f) => setTimeout(f, 100));
    expect(p.leftOut()).toContain(over);
    expect(p.rows()).toHaveLength(5);
  }, 120_000);

  // e2e-ok: the finish file, the poll and the exit are in the running wait command; the rule itself is unit-tested (handRunEnds).
  it('a run started by hand that ends wakes the wait within seconds, not at the next check', async () => {
    const started = new Date(Date.now() - 60_000).toISOString();
    const scratch = folder();
    const report = path.join(scratch, 'A', 'track-result.md');
    const task = { id: 'A', title: 'Task A', domain: 'dom-A', class: 'K', status: 'running', branch: 'queue/A', started, mission: 'x', owned_files: ['a.ts'], added_by: 'owner', added_at: started };
    const p = codexHostProject(folder(), [task], (q) => (q.tasks[0].attempts = [{ id: 'A-1', n: 1, state: 'running', client: 'claude', started, artifacts: { report } }]));
    let wrote = false;
    const r = await p.run(['wait', '--pulse', '--timeout', '0.02', '--scratchpad', scratch], { RAVENSEAT_HOST: 'claude' }, (all) => {
      if (wrote || !all.includes('Waiting for the owner')) return;
      wrote = true;
      fs.mkdirSync(path.dirname(report), { recursive: true });
      fs.writeFileSync(report, 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-\n\nThe report.\n');
      fs.writeFileSync(path.join(path.dirname(report), 'run-finish-A-1.json'), '{}');
    });
    expect(r.out).toContain('RECEIVE A: track-result.md DONE');
    expect(r.out).not.toMatch(/TIMEOUT|Wakeup/);
    expect(r.code).toBe(0);
    expect(r.sec).toBeLessThan(40);
    // Once: the file is still there for the next wait, which looks at once too, and the item is in wait-pulse-seen.json.
    const again = await p.run(['wait', '--pulse', '--timeout', '0.002', '--scratchpad', scratch], { RAVENSEAT_HOST: 'antigravity' });
    expect(again.out).toContain('TIMEOUT, nothing changed');
    expect(again.out).not.toMatch(/RECEIVE A|PULSE ACTION/);
    expect(again.code).toBe(0);
    expect(p.rows()).toEqual([]);
  }, 90_000);
});
