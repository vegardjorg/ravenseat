// Q-U3 (owner 12.12): every PreToolUse hook exits at once (status 0, no output) outside a Ravenseat project, before any
// module of ours but lib/outsideProject.js loads. hooks.json keeps `"onFailure": "block"` for the push and write
// guards, so a broken install must not be able to block calls in projects that never used Ravenseat.
//
// The proof: the hooks are copied into a "broken install" whose lib/ holds only outsideProject.js, so any other
// require throws. Outside a project each must still answer nothing with status 0. Inside a project (a queue.config.json)
// the same broken copy does fail, which shows the test reaches the hooks' real start-up.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const { outside } = createRequire(import.meta.url)(path.join(SRC, 'lib', 'outsideProject.js'));

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-outside-')));
const broken = path.join(base, 'plugin', 'scripts', 'orchestrator');
const elsewhere = path.join(base, 'elsewhere', 'sub');
const project = path.join(base, 'project');
fs.mkdirSync(path.join(broken, 'lib'), { recursive: true });
fs.mkdirSync(elsewhere, { recursive: true });
fs.mkdirSync(project, { recursive: true });
fs.copyFileSync(path.join(SRC, 'lib', 'outsideProject.js'), path.join(broken, 'lib', 'outsideProject.js'));
fs.writeFileSync(path.join(project, 'queue.config.json'), '{}');

afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

// A queue.config.json (or a .git file) left in a folder above the temp folder makes every temp folder part of "a
// project", and the outside tests cannot hold there (seen 12.12: a stray %TEMP%\queue.config.json from 05.11).
const polluted = (() => {
  for (let d = path.dirname(base); ; d = path.dirname(d)) {
    if (['queue.config.json', path.join('.ravenseat', 'queue.config.json'), '.git'].some((n) => fs.existsSync(path.join(d, n)))) {
      console.warn(`hooksOutsideProject: skipped, ${d} holds a queue config or .git; remove it or point TMP elsewhere`);
      return true;
    }
    if (path.dirname(d) === d) return false;
  }
})();

const HOOKS: Array<[string, object]> = [
  ['hook-push-guard.mjs', { tool_name: 'Bash', tool_input: { command: 'git push --force origin main' } }],
  ['hook-prompt-shape.mjs', { tool_name: 'Bash', tool_input: { command: 'echo $(whoami)' } }],
  ['hook-owner-first.mjs', { tool_name: 'Bash', tool_input: { command: 'ravenseat fill' } }],
  ['hook-read-guard.mjs', { agent_type: 'track', tool_name: 'Read', tool_input: { file_path: 'CLAUDE.md' } }],
  ['hook-write-guard.mjs', { agent_type: 'track', tool_name: 'Write', tool_input: { file_path: 'queue.config.json', content: '{}' } }],
  ['hook-skill-guard.mjs', { tool_name: 'Skill', tool_input: { skill: 'claude-api' } }],
];
for (const [file] of HOOKS) fs.copyFileSync(path.join(SRC, file), path.join(broken, file));

const cleanEnv = () => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('QUEUE_') || k.startsWith('RAVENSEAT_')) delete env[k];
  delete env.CLAUDE_PROJECT_DIR;
  delete env.VITEST;
  return env;
};

const run = (file: string, payload: object, cwd: string) =>
  spawnSync(process.execPath, [path.join(broken, file)], {
    cwd,
    input: JSON.stringify({ ...payload, cwd, session_id: 's', transcript_path: path.join(cwd, 't.jsonl') }),
    encoding: 'utf8',
    env: cleanEnv(),
    timeout: 20_000,
  });

describe('Q-U3: PreToolUse hooks outside a Ravenseat project', () => {
  // skip-ok: a stray queue config above the temp folder makes it a project; the scan above warns and names it
  it.skipIf(polluted).each(HOOKS)('%s exits 0 with no output, even with its libraries missing', (file, payload) => {
    const r = run(file, payload, elsewhere);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('');
  });

  it('the same broken copy does fail inside a project (the test reaches the real start-up)', () => {
    const r = run('hook-write-guard.mjs', HOOKS[4][1], project);
    expect(r.status).not.toBe(0);
  });

  it('every PreToolUse hook in hooks.json is covered here', () => {
    const hooks = JSON.parse(fs.readFileSync(path.resolve(SRC, '..', '..', 'hooks', 'hooks.json'), 'utf8'));
    const files = (hooks.hooks.PreToolUse as Array<{ hooks: Array<{ args?: string[]; command?: string }> }>)
      .flatMap((m) => m.hooks)
      .map((h) => path.basename(String(h.args?.[0] ?? h.command ?? '').replace(/"/g, '')));
    // HOOK-MERGE-1: hook-prompt-shape.mjs runs inside the push guard now and is no longer listed, but it stays in HOOKS:
    // an older install's settings still start it, and the push guard's copy imports it.
    expect(new Set(files)).toEqual(new Set(HOOKS.map(([f]) => f).filter((f) => f !== 'hook-prompt-shape.mjs')));
  });
});

// SKILL-MAIN-1: the one smoke test of the real hook (the rules: skillGuard.test.ts). Here because this file already
// starts every PreToolUse hook.
it('hook-skill-guard in a project: refused in the bound session, silent for a subagent and for half a payload', () => {
  const data = path.join(base, 'skill-data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'orchestrator.json'), JSON.stringify({ session_id: 'orch' }));
  const ask = (input: string) => {
    const env = { ...cleanEnv(), QUEUE_ROOT: project, QUEUE_CONFIG: path.join(project, 'queue.config.json'), QUEUE_FOLDER: data };
    const r = spawnSync(process.execPath, [path.join(SRC, 'hook-skill-guard.mjs')], { cwd: project, input, encoding: 'utf8', env, timeout: 20_000, windowsHide: true });
    expect([r.status, r.stderr]).toEqual([0, '']);
    return r.stdout;
  };
  const transcript = path.join(data, 't.jsonl');
  fs.writeFileSync(transcript, '{}\n');
  const call = { hook_event_name: 'PreToolUse', session_id: 'orch', transcript_path: transcript, tool_name: 'Skill', tool_input: { skill: 'claude-api' } };
  expect(JSON.parse(ask(JSON.stringify(call))).hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
  expect(ask(JSON.stringify({ ...call, agent_id: 'a1' }))).toBe('');
  expect(ask('{"tool_name":')).toBe('');
});

// START-STATUS-1: the smoke test of the real SessionStart hook (the texts and rules: sessionStart.test.ts), here because
// this file already starts the hooks.
it('hook-session-start: one line for the user and the context for Claude; silent without a queue, in a track and on a broken queue.json', () => {
  const data = path.join(base, 'start-data');
  const file = path.join(data, 'queue.json');
  fs.mkdirSync(data, { recursive: true });
  const inProject = { ...cleanEnv(), QUEUE_ROOT: project, QUEUE_CONFIG: path.join(project, 'queue.config.json'), QUEUE_FOLDER: data };
  const start = (cwd: string, over: object = {}, env: NodeJS.ProcessEnv = inProject, raw?: string) => {
    const input = raw ?? JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: 's1', cwd, ...over });
    const r = spawnSync(process.execPath, [path.join(SRC, 'hook-session-start.mjs')], { cwd, input, encoding: 'utf8', env, timeout: 20_000, windowsHide: true });
    expect([r.status, r.stderr]).toEqual([0, '']);
    return r.stdout;
  };
  expect(start(project), 'no queue.json').toBe('');
  fs.writeFileSync(file, '{"tasks": [');
  expect(start(project), 'broken').toBe('');
  fs.writeFileSync(file, JSON.stringify({ tasks: [] }));
  const out = JSON.parse(start(project));
  expect(out.systemMessage).toBe("Ravenseat: the queue is empty. Say 'add one task to the queue' and describe it.");
  expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
  expect(out.hookSpecificOutput.additionalContext.split('\n')).toHaveLength(4); // no CLAUDE.md here: the import line too
  expect(fs.readdirSync(data), 'nothing written').toEqual(['queue.json']);
  expect(start(project, { agent_id: 'a1' }), 'a subagent').toBe('');
  for (const raw of ['', '{"source":']) expect(start(project, {}, inProject, raw), `stdin ${raw}`).toBe('');
  const badConfig = path.join(base, 'broken.config.json');
  fs.writeFileSync(badConfig, '{"dataFolder": ');
  expect(start(project, {}, { ...inProject, QUEUE_CONFIG: badConfig }), 'a broken queue.config.json').toBe('');
  // A linked worktree and a project without a queue config, as plain files (no git process).
  const admin = path.join(base, 'main', '.git', 'worktrees', 'track');
  const track = path.join(base, 'track');
  fs.mkdirSync(admin, { recursive: true });
  fs.mkdirSync(track);
  fs.writeFileSync(path.join(admin, 'commondir'), '../..\n');
  fs.writeFileSync(path.join(track, '.git'), `gitdir: ${admin}\n`);
  expect(start(track), 'a track').toBe('');
  expect(start(path.join(base, 'main'), {}, cleanEnv()), 'no queue project').toBe('');
});

describe('outsideProject.outside', () => {
  const noEnv = {};
  const scriptDir = broken;
  // skip-ok: a stray queue config above the temp folder makes it a project; the scan above warns and names it
  it.skipIf(polluted)('true in a plain folder with no queue config anywhere up', () => {
    expect(outside({ env: noEnv, cwd: elsewhere, scriptDir })).toBe(true);
  });
  it('false in a project folder or below it', () => {
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    expect(outside({ env: noEnv, cwd: path.join(project, 'src'), scriptDir })).toBe(false);
  });
  it('false with any QUEUE_* variable, or with CLAUDE_PROJECT_DIR in a project', () => {
    expect(outside({ env: { QUEUE_FOLDER: elsewhere }, cwd: elsewhere, scriptDir })).toBe(false);
    expect(outside({ env: { CLAUDE_PROJECT_DIR: project }, cwd: elsewhere, scriptDir })).toBe(false);
  });
  it('false inside a linked worktree (a .git file), so the full check finds its main tree', () => {
    const wt = path.join(base, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(path.join(wt, '.git'), 'gitdir: somewhere');
    expect(outside({ env: noEnv, cwd: wt, scriptDir })).toBe(false);
  });
  it('false for a vendored copy under a project', () => {
    expect(outside({ env: noEnv, cwd: elsewhere, scriptDir: path.join(project, 'scripts', 'orchestrator') })).toBe(false);
  });
});
