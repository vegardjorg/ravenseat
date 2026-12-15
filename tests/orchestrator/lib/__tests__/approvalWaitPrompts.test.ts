// =============================================================
// approvalWaitPrompts.test.ts: the main session's own permission prompts are counted (PERM-1, plan
// orchestrator-permissions-2026-12-07 section 7, layer D: measure before and after a change).
//
// Locks: (1) a permission_prompt with no waiting subagent writes exactly one `permission-prompt` row to the time log
// with the tool, the first command word (two for git, ravenseat, npm, npx, gh, node) and the permission mode, and no
// argument, path or prompt text; (2) a secret-looking argument or an environment assignment never reaches the row;
// (3) a broken or missing transcript writes nothing, another notification writes nothing, and a waiting subagent is
// saved as before (no prompt row); (4) the hook exits 0 on any error and within 8 s, also when stdin never closes.
// Runs against a temporary project (QUEUE_FOLDER, QUEUE_ROOT, QUEUE_TIME_LOG). Never the main repo or the real log.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

const require = createRequire(import.meta.url);
const AW = require('../../../../plugin/scripts/orchestrator/lib/approvalWait.js');

const HOOK = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-approval-wait.mjs');

const temporary: string[] = [];
afterAll(() => {
  for (const f of temporary) fs.rmSync(f, { recursive: true, force: true });
});

const line = (o: unknown) => JSON.stringify(o);
const call = (id: string, name: string, input: Record<string, unknown> = {}) =>
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const answer = (id: string) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

function project() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-prompt-'));
  temporary.push(folder);
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
  const timeLog = path.join(folder, 'times.jsonl');
  const env = cleanEnv({ QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_TIME_LOG: timeLog });
  const transcript = path.join(folder, 'transcripts', 'sess.jsonl');
  const sub = path.join(folder, 'transcripts', 'sess', 'subagents');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(transcript, '');
  const hook = (input: unknown) =>
    spawnSync(process.execPath, [HOOK], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env, cwd: folder, timeout: 20_000 });
  const rows = () => {
    try {
      return fs
        .readFileSync(timeLog, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { folder, env, transcript, sub, hook, rows, timeLog };
}

const prompt = (transcript: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: 'Notification',
  notification_type: 'permission_prompt',
  message: 'Claude needs your permission to use Bash',
  session_id: 'sess',
  transcript_path: transcript,
  permission_mode: 'default',
  ...extra,
});

describe('the first command word', () => {
  it('one word, two for git, ravenseat, npm, npx, gh and node, and never an argument or a path', () => {
    expect(AW.firstWords('cd /c/prosjekter/x && git status')).toBe('cd');
    expect(AW.firstWords('git commit -m "fix" -- a.txt')).toBe('git commit');
    expect(AW.firstWords('ravenseat gates --precheck')).toBe('ravenseat gates');
    expect(AW.firstWords('npx vitest run lib/a.test.ts')).toBe('npx vitest');
    expect(AW.firstWords('npm test')).toBe('npm test');
    expect(AW.firstWords('gh pr create --body "x"')).toBe('gh pr');
    // The second word only when it looks like a subcommand: a path, a file or a flag is left out.
    expect(AW.firstWords('node C:/secret/place/run.mjs --token abc')).toBe('node');
    expect(AW.firstWords('node -e "console.log(1)"')).toBe('node');
    expect(AW.firstWords('git -C /home/me/repo status')).toBe('git');
    // An environment assignment in front is skipped, its value never kept.
    expect(AW.firstWords('GITHUB_TOKEN=ghp_SECRET123 gh release create v1')).toBe('gh release');
    // A program given by its path keeps only its name; the PowerShell call operator is skipped.
    expect(AW.firstWords('/usr/bin/git log --oneline')).toBe('git log');
    expect(AW.firstWords('& "C:\\Program Files\\Git\\bin\\git.exe" status')).toBe('git status');
    // Something that is no program name is "?", never the text itself.
    expect(AW.firstWords('$env:SECRET="x"; npm run build')).toBe('?');
    expect(AW.firstWords('')).toBeNull();
    expect(AW.firstWords(undefined)).toBeNull();
  });

  it('promptRow keeps the tool, the first word and the mode, nothing else', () => {
    const row = AW.promptRow({ tool: 'Bash', input: { command: 'git push origin main', description: 'Push it' }, mode: 'acceptEdits', time: '2026-12-07T10:00:00.000Z' });
    expect(row).toEqual({ time: '2026-12-07T10:00:00.000Z', event: 'permission-prompt', tool: 'Bash', first: 'git push', mode: 'acceptEdits' });
    // A tool without a command has no first word; an odd mode or tool name is not kept as text.
    expect(AW.promptRow({ tool: 'Write', input: { file_path: 'C:/x/y.md', content: 'z' }, mode: 'not a mode', time: 't' })).toEqual({
      time: 't',
      event: 'permission-prompt',
      tool: 'Write',
      first: null,
      mode: null,
    });
    expect(AW.promptRow({ tool: 'a tool with spaces', input: {}, mode: 'auto', time: 't' }).tool).toBe('?');
  });

  it('mainPromptRow gives no row when the open call is an Agent or Task call (the prompt is the subagent\'s)', () => {
    const p = project();
    const now = Date.parse('2026-12-07T10:00:00.000Z');
    fs.writeFileSync(p.transcript, call('1', 'Agent', { prompt: 'Build it', subagent_type: 'general-purpose' }) + '\n');
    expect(AW.mainPromptRow(p.transcript, 'default', { now })).toBeNull();
    fs.writeFileSync(p.transcript, call('1', 'Task', { prompt: 'Build it' }) + '\n');
    expect(AW.mainPromptRow(p.transcript, 'default', { now })).toBeNull();
    // A finished Agent call followed by an open Bash call is the main session's own prompt.
    fs.writeFileSync(p.transcript, [call('1', 'Agent', { prompt: 'x' }), answer('1'), call('2', 'Bash', { command: 'git status' })].join('\n') + '\n');
    expect(AW.mainPromptRow(p.transcript, 'default', { now })).toEqual({
      time: '2026-12-07T10:00:00.000Z',
      event: 'permission-prompt',
      tool: 'Bash',
      first: 'git status',
      mode: 'default',
    });
  });
});

describe('the hook counts a main-session permission prompt', () => {
  it('a pending Bash call in the main transcript gives exactly one row with the four fields, and no argument', () => {
    const p = project();
    const command = 'GITHUB_TOKEN=ghp_SECRET123 gh pr create --title "Secret plan" --body-file C:/private/notes.md';
    fs.writeFileSync(p.transcript, [call('1', 'Read', { file_path: 'C:/a.md' }), answer('1'), call('2', 'Bash', { command, description: 'Open the PR' })].join('\n') + '\n');
    const r = p.hook(prompt(p.transcript, { message: 'Claude needs your permission to use Bash: gh pr create' }));
    expect(r.status).toBe(0);
    const rows = p.rows();
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['event', 'first', 'mode', 'time', 'tool']);
    expect(rows[0]).toMatchObject({ event: 'permission-prompt', tool: 'Bash', first: 'gh pr', mode: 'default' });
    expect(Number.isFinite(Date.parse(rows[0].time))).toBe(true);
    const text = fs.readFileSync(p.timeLog, 'utf8');
    for (const bit of ['ghp_', 'SECRET', 'Secret plan', '--title', 'private', 'notes.md', 'Open the PR', 'needs your permission'])
      expect(text).not.toContain(bit);
    // Nothing is saved as a waiting track.
    expect(fs.existsSync(path.join(p.folder, AW.FILE))).toBe(false);
  });

  it('a waiting subagent is saved as before and gives no prompt row', () => {
    const p = project();
    fs.writeFileSync(p.transcript, call('9', 'Bash', { command: 'ls' }) + '\n');
    fs.writeFileSync(path.join(p.sub, 'agent-aaa.jsonl'), call('2', 'Write', { file_path: 'x' }) + '\n');
    // The subagent's call is written after the main session's own open call (AW.promptWaits), so the prompt is its.
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(p.sub, 'agent-aaa.jsonl'), later, later);
    expect(p.hook(prompt(p.transcript)).status).toBe(0);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(p.folder, AW.FILE), 'utf8')))).toEqual(['aaa']);
    expect(p.rows()).toEqual([]);
  });

  it('a subagent call written before the main session\'s own open call is not the prompt: one prompt row, no wait saved', () => {
    const p = project();
    fs.writeFileSync(path.join(p.sub, 'agent-bbb.jsonl'), call('2', 'Write', { file_path: 'x' }) + '\n');
    const earlier = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(p.sub, 'agent-bbb.jsonl'), earlier, earlier);
    fs.writeFileSync(p.transcript, call('9', 'Bash', { command: 'npm test' }) + '\n');
    expect(p.hook(prompt(p.transcript)).status).toBe(0);
    const rows = p.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ event: 'permission-prompt', tool: 'Bash', first: 'npm test', mode: 'default' });
    expect(fs.existsSync(path.join(p.folder, AW.FILE))).toBe(false);
  });

  // PL-FINDING-9 (AUTO-1's report): a main-session guard ask's prompt was booked as a wait on every running agent.
  it('3 running agents with calls written after the main call, plus a main guard-ask row: 0 waits and 1 prompt row', () => {
    const p = project();
    fs.writeFileSync(p.transcript, call('9', 'Bash', { command: 'ravenseat merge X --allow-guard' }) + '\n');
    fs.writeFileSync(p.timeLog, line({ time: new Date(Date.now() - 6000).toISOString(), event: 'guard-ask', guard: 'push', rule: 'override-flag', agent_type: 'main' }) + '\n');
    const later = new Date(Date.now() + 5000);
    for (const id of ['aaa', 'bbb', 'ccc']) {
      fs.writeFileSync(path.join(p.sub, `agent-${id}.jsonl`), call('2', 'Bash', { command: 'npm test' }) + '\n');
      fs.utimesSync(path.join(p.sub, `agent-${id}.jsonl`), later, later);
    }
    expect(p.hook(prompt(p.transcript)).status).toBe(0);
    expect(fs.existsSync(path.join(p.folder, AW.FILE))).toBe(false);
    const prompts = p.rows().filter((r) => r.event === 'permission-prompt');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ tool: 'Bash', first: 'ravenseat merge' });
  });

  it('recentMainGuardAsk: only a main guard-ask row inside the window counts', () => {
    const p = project();
    const now = Date.now();
    const row = (agent: string, ago: number, event = 'guard-ask') => line({ time: new Date(now - ago).toISOString(), event, agent_type: agent });
    fs.writeFileSync(p.timeLog, [row('main', 30_000), row('track', 2000), row('main', 1000, 'guard-deny')].join('\n') + '\n');
    expect(AW.recentMainGuardAsk(p.timeLog, { now })).toBe(false);
    fs.appendFileSync(p.timeLog, row('main', 5000) + '\n');
    expect(AW.recentMainGuardAsk(p.timeLog, { now })).toBe(true);
    expect(AW.recentMainGuardAsk(null, { now })).toBe(false);
  });

  it('another notification, a missing notification type, or a main transcript with no pending call writes nothing', () => {
    const p = project();
    fs.writeFileSync(p.transcript, call('2', 'Bash', { command: 'ls' }) + '\n');
    expect(p.hook(prompt(p.transcript, { notification_type: 'idle_prompt' })).status).toBe(0);
    expect(p.hook(prompt(p.transcript, { notification_type: undefined })).status).toBe(0);
    expect(p.rows()).toEqual([]);
    fs.writeFileSync(p.transcript, [call('2', 'Bash', { command: 'ls' }), answer('2')].join('\n') + '\n');
    expect(p.hook(prompt(p.transcript)).status).toBe(0);
    expect(p.rows()).toEqual([]);
  });

  it('a broken or missing transcript writes nothing and exits 0', () => {
    const p = project();
    fs.writeFileSync(p.transcript, '{"type":"assistant","message":{"content":[{"type":"tool_use",\nnot json at all\n\u0000\u0001');
    expect(p.hook(prompt(p.transcript)).status).toBe(0);
    expect(p.hook(prompt(path.join(p.folder, 'nowhere', 'gone.jsonl'))).status).toBe(0);
    expect(p.hook(prompt(p.transcript, { transcript_path: 42 })).status).toBe(0);
    expect(p.hook('not json').status).toBe(0);
    expect(p.rows()).toEqual([]);
  });

  it('the hook exits 0 within 8 s even when stdin never closes', async () => {
    const p = project();
    const started = Date.now();
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [HOOK], { env: p.env, cwd: p.folder, stdio: ['pipe', 'ignore', 'ignore'] });
      child.stdin.write('{"hook_event_name":"Notif');
      child.on('exit', (c) => resolve(c));
    });
    expect(code).toBe(0);
    // Wall time on purpose: it catches a hook that waits on the open stdin past its 3 s read cutoff (the 8 s guard or
    // the 15 s test timeout ends it instead). Calm about 3.1 s (the cutoff itself), so 8 s is over 2x that.
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(p.rows()).toEqual([]);
  }, 15_000);
});
