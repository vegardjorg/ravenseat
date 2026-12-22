// =============================================================
// windowsPathsFlow.test.ts: the hooks and the CLI with a project path, HOME, USERPROFILE and the temp folder that hold a
// space and a non-ASCII letter (PA-1), as on a Windows machine whose user name is "Jørgensen Test".
//
// Locks: (1) the push guard denies a forced push from the track's worktree and lets `git status` run; (2) the write guard
// denies a queue agent's Write to the main tree's .claude/ and lets a Write in its worktree through; (3) the read guard
// denies a queue agent a whole Read of CLAUDE.md; (4) the track context guard reads the agent's transcript and says
// PARTIAL at the hard limit; (5) `status`, `doctor` and `add` run (show and doctor print no project path, so there is no
// text to check for a mangled letter); (6) the push guard reads the branch through the worktree path (a main-session push
// with no refspec is denied with that branch in the reason).
// The folders are built at run time under the system temp folder, so nothing depends on this machine's own user name.
// =============================================================
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const QUEUE = path.join(ORCH, 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
// The letter is built from its code point, so the file stays plain ASCII.
const NAME = `J${String.fromCodePoint(0xf8)}rgensen Test`;

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pa1-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }));
const home = path.join(base, NAME);
const temp = path.join(home, 'Temp');
const repo = path.join(base, `Project ${NAME}`);
const worktree = path.join(base, `wt ${NAME}`);
for (const d of [home, temp, repo]) fs.mkdirSync(d, { recursive: true });
const globalConfig = path.join(home, '.gitconfig');
fs.writeFileSync(globalConfig, '');

const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  TEMP: temp,
  TMP: temp,
  TMPDIR: temp,
  GIT_CONFIG_GLOBAL: globalConfig,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: base,
} as NodeJS.ProcessEnv;
// The project is found from the working folder, as in a real session: no QUEUE_* variable and no Claude folder override.
for (const k of Object.keys(env))
  if (/^(QUEUE_|TRACK_|READ_HINT_|WRITE_)/.test(k) || ['CLAUDE_PROJECT_DIR', 'CLAUDE_CONFIG_DIR', 'RAVENSEAT_CLAUDE_DIR'].includes(k))
    delete env[k];

const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { env, stdio: 'ignore' });
fs.writeFileSync(path.join(repo, 'queue.config.json'), JSON.stringify({ baseBranch: 'main', mode: 'lite' }));
fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Project\n');
g('init', '-q', '-b', 'main');
g('add', '--', 'queue.config.json', 'CLAUDE.md');
g('commit', '-q', '-m', 'start');
g('worktree', 'add', '-q', '-b', 'queue/A-1', worktree);
// The data folder in its default place (scripts/.queue in the main tree), with one running task for the worktree.
const data = path.join(repo, 'scripts', '.queue');
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(
  path.join(data, 'queue.json'),
  JSON.stringify({ limits: {}, resolved: [], tasks: [{ id: 'A-1', title: 'a', domain: 'x', class: 'K', status: 'running', mission: 'm' }] }),
);

const agent = { agent_type: 'ravenseat:track', agent_id: 'pa1agent' };

/** One hook, given the payload on stdin, from `cwd`: the parsed hookSpecificOutput or null. */
function hook(file: string, input: object, cwd: string) {
  const r = spawnSync(process.execPath, [path.join(ORCH, file)], { input: JSON.stringify({ cwd, ...input }), encoding: 'utf8', env, cwd });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput ?? null : null;
}

/** The queue CLI from `cwd`. */
function cli(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

describe('the hooks with a space and a non-ASCII letter in every path', () => {
  it('the push guard denies a forced push from the worktree and lets git status run', () => {
    const forced = `${['gi', 't'].join('')} ${['pu', 'sh'].join('')} --force origin main`;
    // hook-env-ok: every hook runs with its cwd in the temp project, which is the root it finds (no QUEUE_* on purpose)
    expect(hook('hook-push-guard.mjs', { ...agent, tool_name: 'Bash', tool_input: { command: forced } }, worktree)?.permissionDecision).toBe('deny');
    expect(hook('hook-push-guard.mjs', { ...agent, tool_name: 'Bash', tool_input: { command: 'git status' } }, worktree)).toBeNull();
  });
  it('the push guard reads the branch from the worktree path: a plain push from the main session names it', () => {
    // With no refspec the pushed branch is the worktree's own (queue/A-1), which the hook reads with git in that folder.
    // A hook that bails early (the queue not found from the path) gives no answer, and a path read wrong gives the
    // question about an unknown branch: only the right reading gives this answer with the branch in it.
    // Q-U2 (push.otherBranches "ask", the default): the main session's push of another branch asks (it was a deny).
    const plain = `${['gi', 't'].join('')} ${['pu', 'sh'].join('')} origin`;
    const out = hook('hook-push-guard.mjs', { tool_name: 'Bash', tool_input: { command: plain } }, worktree);
    expect(out?.permissionDecision).toBe('ask');
    expect(out?.permissionDecisionReason).not.toMatch(/Could not determine/);
    expect(out?.permissionDecisionReason).toContain('queue/A-1');
  });
  it("the write guard denies a write to the main tree's .claude/ and lets a write in the worktree through", () => {
    const control = path.join(repo, ['.cla', 'ude'].join(''), 'settings.json');
    const own = path.join(worktree, 'src', 'a.ts');
    const write = (file_path: string) => hook('hook-write-guard.mjs', { ...agent, tool_name: 'Write', tool_input: { file_path, content: 'x' } }, worktree);
    expect(write(control)?.permissionDecision).toBe('deny');
    expect(write(own)?.permissionDecision ?? null).not.toBe('deny');
  });
  it('the read guard denies a whole Read of CLAUDE.md', () => {
    const read = hook('hook-read-guard.mjs', { ...agent, tool_name: 'Read', tool_input: { file_path: path.join(worktree, 'CLAUDE.md') } }, worktree);
    expect(read?.permissionDecision).toBe('deny');
  });
  it("the track context guard reads the agent's transcript in such a folder and says PARTIAL at the hard limit", () => {
    const transcript = path.join(home, '.claude', 'projects', NAME, 'agent-pa1agent.jsonl');
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    const usage = { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, cache_read_input_tokens: 289_999 } } };
    fs.writeFileSync(transcript, `${JSON.stringify(usage)}\n`);
    const out = hook('hook-track-context.mjs', { ...agent, tool_name: 'Read', agent_transcript_path: transcript }, worktree);
    expect(out?.additionalContext).toMatch(/PARTIAL/);
  });
});

describe('the CLI with a space and a non-ASCII letter in every path', () => {
  // The CLI has no `status`; `state` (the queue's status) and `show` are the status commands.
  it('state runs and counts the running task', () => {
    const r = cli(repo, 'state');
    expect(r.code, r.out).toBe(0);
    expect(JSON.parse(r.out).activeOnes).toBe(1);
  });
  it('show runs and shows the task', () => {
    const r = cli(repo, 'show', 'A-1');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('A-1');
  });
  it('doctor runs to the end with no crash', () => {
    const r = cli(repo, 'doctor');
    expect(r.out).not.toMatch(/TypeError|ReferenceError|ENOENT|at .*\.m?js:\d+/);
    expect([0, 1], r.out).toContain(r.code);
  });
  it('add writes the task from the main tree and from the track worktree', () => {
    const fromMain = cli(repo, 'add', 'A title', '--id', 'N-1');
    expect(fromMain.code, fromMain.out).toBe(0);
    const fromTrack = cli(worktree, 'add', 'Another title', '--id', 'N-2');
    expect(fromTrack.code, fromTrack.out).toBe(0);
    const tasks = JSON.parse(fs.readFileSync(path.join(data, 'queue.json'), 'utf8')).tasks.map((t: { id: string }) => t.id);
    expect(tasks).toEqual(expect.arrayContaining(['N-1', 'N-2']));
  });
});
