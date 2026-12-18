// =============================================================
// afterCompactTrackRow-e2e.test.ts (COMPACT-ROW-1): hook-after-compact.mjs as its own process against a temporary data
// folder. A track subagent shares the orchestrator's session_id; its SessionStart(compact) carries an agent_id and must
// write no scope:"session" compaction row (nor the session cost row), so the orchestrator's compaction rate is not
// inflated (COMPACT-PAIR-1, 17.12: 75 session rows from 48 real compactions). A main session (no agent_id) keeps its row.
// =============================================================
import { afterAll, describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from './helpers/runNode';

const ORCH = path.resolve(__dirname, '../../../plugin/scripts/orchestrator');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-row-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const TIMES = path.join(folder, 'times.jsonl');

function compact(payload: Record<string, unknown>): void {
  const transcript = path.join(folder, `t-${String(payload.agent_id ?? 'main')}.jsonl`);
  fs.writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'ok' }] } })}\n`);
  execFileSync(process.execPath, [path.join(ORCH, 'hook-after-compact.mjs')], {
    env: cleanEnv({
      QUEUE_FOLDER: folder,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: TIMES,
      RAVENSEAT_CLAUDE_DIR: path.join(folder, 'claude'),
      RAVENSEAT_MANAGED_CLAUDE_MD: '',
      RAVENSEAT_INSTRUCTIONS_TOP: folder,
      CONTEXT_BLOCK_OTHERS: '',
    }),
    encoding: 'utf8',
    input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', transcript_path: transcript, cwd: folder, ...payload }),
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 60_000,
  });
}

/** The time log's session compaction rows. */
function sessionRows(): Array<Record<string, unknown>> {
  if (!fs.existsSync(TIMES)) return [];
  return fs
    .readFileSync(TIMES, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.event === 'compact' && r.scope === 'session');
}

describe('COMPACT-ROW-1: the session compaction row is a main session row only', () => {
  it('a track compaction (agent_id, the orchestrator session id) writes no session row; a main-session compaction keeps its row', () => {
    fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ tasks: [] }));
    compact({ session_id: 's-orch', agent_id: 'a-track-1', agent_type: 'track' });
    expect(sessionRows()).toEqual([]);
    compact({ session_id: 's-orch' });
    const rows = sessionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: 'session', session_id: 's-orch' });
  }, 120_000);
});
