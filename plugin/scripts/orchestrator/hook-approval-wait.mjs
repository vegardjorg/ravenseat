#!/usr/bin/env node
// =============================================================
// hook-approval-wait.mjs: Notification hook (matcher permission_prompt). Saves which track agent waits on an approval.
//
// Why: a background track that hits a permission prompt stands still until the owner answers it, and nothing on the
// board said so; it looked like a slow or silent track. Claude Code sends the prompt's Notification to the MAIN
// session's hooks without an agent_id, so the agent is found from the session's subagent transcripts: the one whose last
// tool call has no result yet (lib/approvalWait.js). The board shows it in "Waiting on you" until the transcript moves.
//
// Kept: the agent id, the tool name and the time, in <dataFolder>/approval-waits.json. Never the prompt text.
// A prompt with no waiting subagent is the main session's own: it is counted as one `permission-prompt` time log row
// (tool, first command word, permission mode, time; PERM-1, lib/approvalWait.js mainPromptRow). Never the arguments.
// The hook must never get in the way: everything is in try/catch, it always exits 0, and a guard exits after 8 s.
//
// Smoke test: echo '{"hook_event_name":"Notification","notification_type":"permission_prompt","transcript_path":"<file>"}' | node hook-approval-wait.mjs
// =============================================================

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (!require('./lib/projectRoot.js').queueActive()) process.exit(0);

const guard = setTimeout(() => process.exit(0), 8000);
guard.unref();

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const done = () => resolve(data);
    const t = setTimeout(done, 3000);
    t.unref();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (data += d));
    process.stdin.on('end', () => {
      clearTimeout(t);
      done();
    });
    process.stdin.on('error', done);
  });
}

async function main() {
  // The payload in the core's names (lib/clients/claude/hookInput.js, through the adapter).
  const input = require('./lib/clients/index.js').clientFor().hooks.read(JSON.parse((await readStdin()) || '{}'));
  // The matcher already narrows it; a hooks setup without the matcher still only acts on a permission prompt.
  if (input.notification && input.notification !== 'permission_prompt') return;
  const AW = require('./lib/approvalWait.js');
  const dir = AW.subagentDir(input.transcript);
  if (!dir) return;
  // A prompt in the main session itself is for the owner looking at that session: never attribute it to a subagent.
  // Only a subagent call written after the main session's own open call can be this prompt (AW.promptWaits).
  // PL-FINDING-9: a main-session guard ask in the last 20 s with the main session's own call open makes this prompt
  // the main session's, whatever the running agents have open (one main prompt was booked on every running agent).
  const main = AW.mainSessionPending(input.transcript);
  const mainAsk = main && AW.recentMainGuardAsk(require('./lib/queueConfig.js').timeLog());
  const found = mainAsk ? [] : AW.promptWaits(AW.waitingAgents(dir), main);
  if (!found.length) {
    // No subagent is this prompt, so it is the main session's own: the owner is looking at that session already, so
    // nothing goes on the board, but it is counted (PERM-1): one time log row with the tool, the first command word
    // and the permission mode, never the arguments or the prompt text. Only for an explicit permission prompt.
    if (input.notification !== 'permission_prompt') return;
    const row = AW.mainPromptRow(input.transcript, input.permissionMode);
    if (row) require('./lib/timeLogRows.js').appendRows(require('./lib/queueConfig.js').timeLog(), row);
    return;
  }
  const { dataFolder } = require('./lib/queueConfig.js');
  const folder = dataFolder();
  AW.write(folder, AW.merge(AW.read(folder), found));
}

main()
  .catch(() => {
    /* never in the way: nothing is saved */
  })
  .finally(() => process.exit(0));
