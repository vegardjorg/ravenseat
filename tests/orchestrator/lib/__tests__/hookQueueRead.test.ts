// =============================================================
// hookQueueRead.test.ts: the in-track hooks' one cached read of queue.json (lib/hookQueueRead.js, HOOK-READ-1), and
// the two hooks that read through it (hook-write-guard.mjs, hook-track-end.mjs).
//
// Why: each hook call is a new process that parsed the whole queue.json for every place that wanted it. The helper
// reads it once through the Store's per-process mtime cache. A missing or broken queue must keep today's outcome:
// the write guard still denies the state files (fail-closed) and gives only the test warnings, the track end gate
// still lets the agent pass (fail-open).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const require = createRequire(import.meta.url);
const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const HQ = require(path.join(ORCH, 'lib', 'hookQueueRead.js')) as {
  queueOf: (folder: unknown, o?: { fs?: object }) => any;
  taskOf: (queue: unknown, id: unknown, o?: { rounds?: boolean }) => any;
};

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
function tmp(prefix: string) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
}

describe('queueOf', () => {
  it('reads the queue, and a second read of the unchanged file is the cached value (no second parse)', () => {
    const d = tmp('hqr-good-');
    seedQueue(d, { tasks: [{ id: 'A-1', title: 'A-1', domain: 'd', class: 'K', mission: 'm' }] });
    const a = HQ.queueOf(d);
    expect(a.tasks[0].id).toBe('A-1');
    expect(HQ.queueOf(d)).toBe(a);
  });

  it('a changed file is read again', () => {
    const d = tmp('hqr-change-');
    const f = path.join(d, 'queue.json');
    fs.writeFileSync(f, JSON.stringify({ tasks: [{ id: 'A-1' }] }));
    const a = HQ.queueOf(d);
    fs.writeFileSync(f, JSON.stringify({ tasks: [{ id: 'B-22' }] }));
    const b = HQ.queueOf(d);
    expect(b).not.toBe(a);
    expect(b.tasks[0].id).toBe('B-22');
  });

  it('missing, corrupt, a JSON null, no folder or an I/O error: null, never a throw', () => {
    const d = tmp('hqr-bad-');
    expect(HQ.queueOf(d)).toBeNull(); // no queue.json
    fs.writeFileSync(path.join(d, 'queue.json'), '{"tasks": [');
    expect(HQ.queueOf(d)).toBeNull();
    fs.writeFileSync(path.join(d, 'queue.json'), 'null');
    expect(HQ.queueOf(d)).toBeNull();
    expect(HQ.queueOf(null)).toBeNull();
    expect(HQ.queueOf('')).toBeNull();
    expect(HQ.queueOf(42)).toBeNull();
    const denied = {
      ...fs,
      statSync: fs.statSync,
      readFileSync: () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      },
    };
    expect(HQ.queueOf(d, { fs: denied })).toBeNull();
  });

  it('a corrupt file after a good one is null, not the old cached value', () => {
    const d = tmp('hqr-stale-');
    const f = path.join(d, 'queue.json');
    fs.writeFileSync(f, JSON.stringify({ tasks: [{ id: 'A-1' }] }));
    expect(HQ.queueOf(d)).not.toBeNull();
    fs.writeFileSync(f, '{"tasks": [{"id": "A-1"}, broken');
    expect(HQ.queueOf(d)).toBeNull();
  });
});

describe('weight', () => {
  it('a read loads the file backend only, not the whole Store (no lock or journal modules in a hook process)', () => {
    const d = tmp('hqr-weight-');
    fs.writeFileSync(path.join(d, 'queue.json'), '{"tasks":[]}');
    const code =
      `const H = require(${JSON.stringify(path.join(ORCH, 'lib', 'hookQueueRead.js'))});` +
      `if (!H.queueOf(${JSON.stringify(d)})) process.exit(3);` +
      `process.stdout.write(JSON.stringify(Object.keys(require.cache)));`;
    // node-options-ok: measures require.cache, which a preload would add its own modules to
    const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: cleanEnvNoGit({ NODE_OPTIONS: '' }) });
    expect(r.status, r.stderr).toBe(0);
    const mods = (JSON.parse(r.stdout) as string[]).map((f) => path.relative(ORCH, f).replace(/\\/g, '/'));
    expect(mods).toContain('lib/store/fileBackend.js');
    expect(mods).not.toContain('lib/store/index.js');
    expect(mods).not.toContain('lib/queueLock.js');
  });
});

describe('taskOf', () => {
  const queue = { tasks: [null, { id: 'A-1' }, { id: 'B-2' }] };
  it('the exact id; rounds only with the option', () => {
    expect(HQ.taskOf(queue, 'B-2')).toEqual({ id: 'B-2' });
    expect(HQ.taskOf(queue, 'A-1-r2')).toBeNull();
    expect(HQ.taskOf(queue, 'A-1-r2', { rounds: true })).toEqual({ id: 'A-1' });
    expect(HQ.taskOf(queue, 'A-1-round3', { rounds: true })).toEqual({ id: 'A-1' });
    expect(HQ.taskOf(queue, 'C-9', { rounds: true })).toBeNull();
  });
  it('no queue, no id or tasks that are not a list: null', () => {
    expect(HQ.taskOf(null, 'A-1')).toBeNull();
    expect(HQ.taskOf(queue, '')).toBeNull();
    expect(HQ.taskOf(queue, null)).toBeNull();
    expect(HQ.taskOf({ tasks: { id: 'A-1' } }, 'A-1')).toBeNull();
  });
});

describe('hook-write-guard.mjs reads the task through the helper', () => {
  const HOOK = path.join(ORCH, 'hook-write-guard.mjs');
  const QUEUE = JSON.stringify({
    created: '2026-01-01T00:00:00.000Z',
    limits: {},
    resolved: [],
    tasks: [{ id: 'A-1', title: 'a', status: 'running', class: 'K', domain: 'd', value: 5, content_min: 30, depends_on: [], waiting_on: [], owned_files: ['src/a.ts'], mission: 'x' }],
  });

  /** A project with the queue file as given (null: no queue.json), and a track A-1 transcript. */
  function project(queueText: string | null) {
    const folder = tmp('hqr-write-');
    const repo = path.join(folder, 'wt');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    const data = path.join(folder, 'data');
    fs.mkdirSync(data);
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
    if (queueText !== null) fs.writeFileSync(path.join(data, 'queue.json'), queueText);
    const sess = path.join(folder, 'tr', 'sess', 'subagents');
    fs.mkdirSync(sess, { recursive: true });
    fs.writeFileSync(path.join(sess, 'agent-ag1.jsonl'), JSON.stringify({ type: 'user', message: { content: 'You are track A-1. Read prompt-A-1.md.' } }) + '\n');
    const env = cleanEnvNoGit({ QUEUE_FOLDER: data, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, WRITE_WARN_STATE: path.join(folder, 'state'), QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
    const run = (file: string, content = 'x') => {
      const r = spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({ agent_type: 'track', agent_id: 'ag1', session_id: 'sess', transcript_path: path.join(folder, 'tr', 'sess.jsonl'),
          cwd: repo, tool_name: 'Write', tool_input: { file_path: path.isAbsolute(file) ? file : path.join(repo, file), content } }),
        encoding: 'utf8', env, cwd: repo,
      });
      return r.stdout ? JSON.parse(r.stdout) : null;
    };
    return { data, run };
  }

  it('a readable queue: the task is found (the protected path warning names it)', () => {
    const p = project(QUEUE);
    // SEC-EASE-2 (b210c87aa): a protected path outside the merge stop floor (vitest.config.ts) is only a merge warning
    // now, so the write warning comes from a path on the floor (package.json).
    expect(p.run('package.json').hookSpecificOutput.additionalContext).toContain('task A-1');
    // An eased path gets no write warning (lib/writeWarn.js reads violations only; PL-FINDING-267).
    expect(p.run('vitest.config.ts')).toBeNull();
  });

  for (const [name, text] of [['missing', null], ['corrupt', '{"tasks": [ broken']] as const) {
    it(`a ${name} queue: the state files stay denied (fail-closed), only the test warnings remain`, () => {
      const p = project(text);
      expect(p.run('gate-evidence.json').hookSpecificOutput.permissionDecision).toBe('deny');
      expect(p.run(path.join(p.data, 'queue.json')).hookSpecificOutput.permissionDecision).toBe('deny');
      // No task: no protected path warning, as when the inline parse threw before.
      expect(p.run('package.json')).toBeNull();
      // The skip marker is built from parts, so this file itself carries no marker.
      const marker = p.run('src/b.test.ts', ['it', 'skip'].join('.') + "('b', () => { expect(2).toBe(2); });\n");
      expect(marker.hookSpecificOutput.permissionDecision).toBeUndefined();
      expect(marker.hookSpecificOutput.additionalContext).toMatch(/skip|focus|marker/i);
    });
  }
});

describe('hook-track-end.mjs reads the task through the helper', () => {
  function project(queueKind: 'good' | 'missing' | 'corrupt') {
    const folder = tmp('hqr-end-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', env: cleanEnvNoGit() }).trim();
    git('init', '-q', '-b', 'trunk');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'start');
    const start = git('rev-parse', 'HEAD');
    git('branch', 'queue/T-EMPTY');
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'trunk' }));
    const q = path.join(folder, 'queue.json');
    if (queueKind === 'good') fs.writeFileSync(q, JSON.stringify({ tasks: [{ id: 'T-EMPTY', branch: 'queue/T-EMPTY', head_start: start }] }));
    if (queueKind === 'corrupt') fs.writeFileSync(q, '{"tasks": [ broken');
    const tp = path.join(folder, 'agent-e1.jsonl');
    fs.writeFileSync(tp, JSON.stringify({ type: 'user', message: { content: 'The mission is in C:\\x\\prompt-T-EMPTY.md' } }) + '\n');
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-track-end.mjs')], {
      input: JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: 'track', agent_id: 'e1', agent_transcript_path: tp, last_assistant_message: 'Done.' }),
      encoding: 'utf8',
      env: cleanEnvNoGit({
        QUEUE_ROOT: folder,
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
        QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
        QUEUE_GIT: repo,
        TRACK_END_STATE: path.join(folder, 'end'),
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  }

  it('a readable queue: an empty track is blocked', () => {
    expect(JSON.parse(project('good')).decision).toBe('block');
  });
  it('a missing or corrupt queue: the gate lets it pass (fail-open, as before)', () => {
    expect(project('missing')).toBe('');
    expect(project('corrupt')).toBe('');
  });

  // AUD-B5-2: a fix round's mission names "T-R-r2"; the gate finds T-R and counts from the round's base_sha.
  function fixRound(newCommit: boolean) {
    const folder = tmp('hqr-round-');
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', env: cleanEnvNoGit() }).trim();
    git('init', '-q', '-b', 'trunk');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'start');
    const start = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'queue/T-R');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'round 1\n');
    git('add', 'b.txt');
    git('commit', '-q', '-m', 'round 1 work');
    const roundBase = git('rev-parse', 'HEAD');
    if (newCommit) {
      fs.writeFileSync(path.join(repo, 'c.txt'), 'round 2\n');
      git('add', 'c.txt');
      git('commit', '-q', '-m', 'round 2 fix');
    }
    git('checkout', '-q', 'trunk');
    fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'trunk' }));
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          {
            id: 'T-R',
            branch: 'queue/T-R',
            head_start: start,
            attempts: [
              { id: 'a1', round: 1, state: 'ended', base_sha: start },
              { id: 'a2', round: 2, state: 'running', base_sha: roundBase },
            ],
          },
        ],
      }),
    );
    const tp = path.join(folder, 'agent-r2.jsonl');
    fs.writeFileSync(tp, JSON.stringify({ type: 'user', message: { content: 'The mission is in C:\\x\\prompt-T-R-r2.md' } }) + '\n');
    const r = spawnSync(process.execPath, [path.join(ORCH, 'hook-track-end.mjs')], {
      input: JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: 'track', agent_id: 'r2', agent_transcript_path: tp, last_assistant_message: 'Done.' }),
      encoding: 'utf8',
      env: cleanEnvNoGit({
        QUEUE_ROOT: folder,
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
        QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
        QUEUE_GIT: repo,
        TRACK_END_STATE: path.join(folder, 'end'),
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout;
  }

  it('a -r2 fix round with no commits since its round base is blocked (round-1 commits do not count)', () => {
    expect(JSON.parse(fixRound(false)).decision).toBe('block');
  });
  it('a -r2 fix round with a commit since its round base passes', () => {
    expect(fixRound(true)).toBe('');
  });
});
