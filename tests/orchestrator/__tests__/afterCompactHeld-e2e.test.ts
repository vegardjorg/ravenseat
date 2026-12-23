// =============================================================
// afterCompactHeld-e2e.test.ts: the real hook-after-compact.mjs process names the held reviewer reports after a compaction.
// The text itself and its limit are tested in lib/__tests__/reportJoin.test.ts; this proves that the hook passes it on.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { cleanEnvNoGit } from './helpers/runNode';

const HOOK = path.resolve(__dirname, '../../../plugin/scripts/orchestrator/hook-after-compact.mjs');
let dir = '';
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'after-compact-held-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('the orchestrator session gets the held reviewer reports after a compaction', () => {
  const put = (name: string, value: object) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const at = new Date().toISOString();
  const sha = 'a'.repeat(40);
  const round = 1;
  put('queue.config.json', {});
  put('orchestrator.json', { session_id: 'orch' });
  put('queue.json', { tasks: [{ id: 'A-4', title: 'A-4', status: 'review', review_reviewers: ['reviewer', 'reviewer-tests'], review_sha: sha, review_at: at }] });
  const held = { agent: 'r1', type: 'reviewer', path: '/t/r1.jsonl', counts: { H: 0, M: 0, L: 1 }, lines: [], at };
  put('report-join.json', {
    records: { [`A-4|${round}|${sha}`]: { task: 'A-4', round, sha, chosen: ['reviewer', 'reviewer-tests'], arrived: [{ agent: 'r1', type: 'reviewer', at }], held: [held], given: [], updated: at } },
  });
  const out = execFileSync(process.execPath, [HOOK], {
    // QUEUE_GIT is a folder with no repo, so nothing is read from the real one.
    env: cleanEnvNoGit({ QUEUE_ROOT: dir, QUEUE_FOLDER: dir, QUEUE_GIT: dir, QUEUE_CONFIG: path.join(dir, 'queue.config.json'), QUEUE_TIME_LOG: path.join(dir, 'times.jsonl') }),
    input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: 'orch', cwd: dir }),
    encoding: 'utf8',
    windowsHide: true,
  });
  const text = JSON.parse(out).hookSpecificOutput.additionalContext;
  expect(text).toContain('HELD REVIEWER REPORTS: in, not dead.');
  expect(text).toContain('- A-4: 1 of 2 in, waiting for reviewer-tests. reviewer: FINDINGS H=0 M=0 L=1');
}, 60_000);
