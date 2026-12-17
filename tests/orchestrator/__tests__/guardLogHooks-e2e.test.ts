// =============================================================
// guardLogHooks-e2e.test.ts (GUARD-LOG-2): one smoke test per hook. hook-prompt-shape.mjs, hook-owner-first.mjs and
// hook-track-end.mjs, run as their own process, each write one guard-deny row to the time log (lib/guardLog.js) when
// they deny or block, with the guard, the rule word and never the command. The row builders are unit tested in
// tests/orchestrator/lib/__tests__/guardLogHooks.test.ts.
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';
import { seedQueue, type SeedTask } from './helpers/seedQueue';

const ORCH = path.resolve(__dirname, '../../../plugin/scripts/orchestrator');
const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const DATA = (dir: string) => path.join(dir, 'scripts', '.queue');

/** A queue project in a temp folder: queue.config.json and a queue.json (seedQueue) in the default data folder. */
function project(config: object = {}, tasks: SeedTask[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-log-2-'));
  made.push(dir);
  fs.writeFileSync(path.join(dir, 'queue.config.json'), JSON.stringify(config));
  seedQueue(DATA(dir), { tasks });
  return dir;
}

/** Runs one hook with the payload; the time log is the project's own times.jsonl. */
function run(file: string, dir: string, payload: object, extra: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [path.join(ORCH, file)], {
    cwd: dir,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 30_000,
    env: cleanEnv({
      TRACK_END_STATE: undefined,
      QUEUE_ROOT: dir,
      QUEUE_CONFIG: path.join(dir, 'queue.config.json'),
      QUEUE_FOLDER: DATA(dir),
      QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'),
      ...extra,
    }),
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

const rows = (dir: string) => {
  const f = path.join(dir, 'times.jsonl');
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.wave === 'guard');
};

const J = (o: object) => JSON.stringify(o);

describe('GUARD-LOG-2: the hooks write a guard row', () => {
  it('hook-prompt-shape: a command substitution is denied and logged with its kind, not the command', () => {
    const dir = project();
    const command = 'echo $(date) fake-secret-value';
    const out = run('hook-prompt-shape.mjs', dir, { tool_name: 'Bash', tool_input: { command } });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe('deny');
    const got = rows(dir);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ event: 'guard-deny', guard: 'prompt-shape', rule: 'command-substitution', agent_type: 'main' });
    expect(JSON.stringify(got[0])).not.toContain('fake-secret-value');
    // A plain line writes nothing.
    expect(run('hook-prompt-shape.mjs', dir, { tool_name: 'Bash', tool_input: { command: 'git status' } })).toBe('');
    expect(rows(dir)).toHaveLength(1);
  });

  // LOCK-GUARD-1 (owner 17.12): a track start runs with a note; only a push waits, and that deny is logged.
  it('hook-owner-first: a push while the owner says wait is denied and logged with the step; a track start runs with a note', () => {
    const dir = project();
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(
      tr,
      [
        J({ type: 'assistant', timestamp: '2026-12-14T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        J({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-14T10:01:00Z', message: { role: 'user', content: 'Vent litt?' } }),
      ].join('\n') + '\n',
    );
    const start = run('hook-owner-first.mjs', dir, { cwd: dir, transcript_path: tr, tool_name: 'Agent', tool_input: { subagent_type: 'ravenseat:track' } });
    expect(JSON.parse(start).hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(JSON.parse(start).hookSpecificOutput.additionalContext).toMatch(/^OWNER FIRST \(note\)/);
    expect(rows(dir)).toEqual([]);
    const out = run('hook-owner-first.mjs', dir, { cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'git push origin main' } });
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(rows(dir)).toEqual([expect.objectContaining({ event: 'guard-deny', guard: 'owner-first', rule: 'push', agent_type: 'main', track: null })]);
  });

  // OWNER-FIRST-SOFT-1 (review H1): the push guard's Bash path passes the owner-first note on as additionalContext. It
  // needs the WIRE line in hook-push-guard.mjs (applied at merge), so it is skipped until the guard calls ownerFirstNote.
  const guardSrc = fs.readFileSync(path.join(ORCH, 'hook-push-guard.mjs'), 'utf8');
  it.runIf(guardSrc.includes('ownerFirstNote'))('hook-push-guard: a routine fill while the owner waits runs with the OWNER FIRST note', () => {
    const dir = project();
    const tr = path.join(dir, 't.jsonl');
    fs.writeFileSync(
      tr,
      [
        J({ type: 'assistant', timestamp: '2026-12-14T10:00:00Z', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } }),
        J({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-14T10:01:00Z', message: { role: 'user', content: 'Hvorfor bare en?' } }),
      ].join('\n') + '\n',
    );
    const out = run('hook-push-guard.mjs', dir, { cwd: dir, transcript_path: tr, tool_name: 'Bash', tool_input: { command: 'ravenseat fill --scratchpad s' } });
    const h = JSON.parse(out).hookSpecificOutput;
    expect(h.permissionDecision).not.toBe('deny');
    expect(h.additionalContext).toMatch(/^OWNER FIRST \(note\)/);
  });

  it('hook-track-end: an empty track is blocked and logged with the task', () => {
    const dir = project({ baseBranch: 'trunk' });
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', env: cleanEnv() }).trim();
    git('init', '-q', '-b', 'trunk');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git('commit', '-q', '-m', 'start');
    const start = git('rev-parse', 'HEAD');
    git('branch', 'queue/T-EMPTY');
    seedQueue(DATA(dir), { tasks: [{ id: 'T-EMPTY', title: 'An empty track', domain: 'core', class: 'K', mission: 'm', branch: 'queue/T-EMPTY', head_start: start }] });
    const tp = path.join(dir, 'agent-b1.jsonl');
    fs.writeFileSync(tp, J({ type: 'user', message: { content: 'The mission is in C:\\x\\prompt-T-EMPTY.md' } }) + '\n');
    const payload = { hook_event_name: 'SubagentStop', agent_type: 'track', agent_id: 'b1', agent_transcript_path: tp, last_assistant_message: 'Done.' };
    const out = run('hook-track-end.mjs', dir, payload, { QUEUE_GIT: repo, TRACK_END_STATE: path.join(dir, 'end') });
    expect(JSON.parse(out).decision).toBe('block');
    expect(rows(dir)).toEqual([
      expect.objectContaining({ event: 'guard-deny', guard: 'track-end', rule: 'no-commit-no-result', agent_type: 'track', agent_id: 'b1', track: 'T-EMPTY' }),
    ]);
  });
});
