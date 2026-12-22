// =============================================================
// afterCompactHost-e2e.test.ts (HOST-AUDIT-FIX-1): the real hook-after-compact.mjs with another host recorded. The hook
// reads its own client's transcript, so the owner's last messages come back after a compaction whatever RAVENSEAT_HOST
// says. The reading itself is locked in lib/__tests__/compactRestore.test.ts.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, expect, it } from 'vitest';

import { cleanEnv } from './helpers/runNode';

const HOOK = path.resolve(__dirname, '../../../plugin/scripts/orchestrator/hook-after-compact.mjs');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-host-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

it('the owner\'s last message is in the text after a compaction, also with RAVENSEAT_HOST=codex', () => {
  const at = new Date().toISOString();
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ tasks: [{ id: 'R1', title: 'Running one', domain: 'client', class: 'K', status: 'running', mission: 'x' }], limits: { maxConcurrent: 5 }, next_migr: 100 }),
  );
  // An orchestrator pulse call binds the session; then one message from the owner.
  const rows = [
    { type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'node scripts/orchestrator/queue.mjs orchestrator pulse' } }] } },
    { type: 'user', timestamp: at, message: { role: 'user', content: 'merge it when green' } },
  ];
  const transcript = path.join(folder, 't.jsonl');
  fs.writeFileSync(transcript, `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  fs.writeFileSync(path.join(folder, 'orchestrator.json'), JSON.stringify({ session: 's1', session_id: 's1' }));
  const out = execFileSync(process.execPath, [HOOK], {
    env: cleanEnv({
      QUEUE_FOLDER: folder,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      RAVENSEAT_CLAUDE_DIR: path.join(folder, 'claude'),
      RAVENSEAT_MANAGED_CLAUDE_MD: '',
      RAVENSEAT_INSTRUCTIONS_TOP: folder,
      RAVENSEAT_HOST: 'codex',
    }),
    encoding: 'utf8',
    input: JSON.stringify({ session_id: 's1', source: 'compact', transcript_path: transcript, cwd: folder }),
    timeout: 60_000,
  });
  expect(JSON.parse(out).hookSpecificOutput.additionalContext).toContain('- "merge it when green"');
}, 90_000);
