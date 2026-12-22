/* e2e-ok: runs the two Claude hook entries (hook-time.mjs, hook-session-end.mjs) as Claude Code does, on stdin */
// =============================================================
// hostAuditFix.e2e.test.ts (HOST-AUDIT-FIX-1): the Claude hooks through their real entry under RAVENSEAT_HOST=codex keep
// the row's track and cost and the main session's usage. The rules are unit tested in hostAuditFix.test.ts.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, expect, it } from 'vitest';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-host-audit-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (name: string, mission: string) => {
  const file = path.join(dir, name);
  const rows = [
    { type: 'user', timestamp: '2026-12-22T10:00:00.000Z', message: { role: 'user', content: mission } },
    {
      type: 'assistant',
      timestamp: '2026-12-22T10:00:05.000Z',
      message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 2000 }, content: [{ type: 'text', text: 'ok' }] },
    },
  ];
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return file;
};

const run = (hook: string, input: object) => {
  const r = spawnSync(process.execPath, [path.join(ORCH, hook)], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    cwd: dir,
    timeout: 60_000,
    env: cleanEnvNoGit({
      QUEUE_FOLDER: dir,
      QUEUE_CONFIG: path.join(dir, 'none.json'),
      QUEUE_TIME_LOG: path.join(dir, 'times.jsonl'),
      RAVENSEAT_HOST: 'codex',
    }),
  });
  expect(r.status).toBe(0);
};
const usage = () => JSON.parse(fs.readFileSync(path.join(dir, 'session-usage.json'), 'utf8')).sessions;

it('SubagentStop and SessionEnd under RAVENSEAT_HOST=codex keep the track, the cost and the session usage', () => {
  const agent = write('agent-a1.jsonl', 'You are track T-1. Read prompt-T-1.md');
  const parent = write('S1.jsonl', 'hello');
  run('hook-time.mjs', { hook_event_name: 'SubagentStop', session_id: 'S1', transcript_path: parent, agent_id: 'a1', agent_type: 'track', agent_transcript_path: agent });
  const row = JSON.parse(fs.readFileSync(path.join(dir, 'times.jsonl'), 'utf8').trim());
  expect(row).toMatchObject({ event: 'done', client: 'claude', track: 'T-1', modelTurns: 1 });
  expect(row.cost_usd).toBeGreaterThan(0);
  expect(usage().S1).toMatchObject({ file: parent, offset: fs.statSync(parent).size });

  const ended = write('S2.jsonl', 'hello');
  run('hook-session-end.mjs', { hook_event_name: 'SessionEnd', session_id: 'S2', transcript_path: ended, reason: 'exit' });
  expect(usage().S2).toMatchObject({ file: ended, offset: fs.statSync(ended).size });
});
