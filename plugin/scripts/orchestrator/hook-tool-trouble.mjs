#!/usr/bin/env node
// =============================================================
// hook-tool-trouble.mjs: PermissionDenied and PostToolUseFailure hook. Saves that a track agent's tool call was refused
// by auto mode, or failed, so the board can show a track that is refused or loops on a failing tool (lib/toolTrouble.js).
//
// Kept: the agent id, the tool name and the time, in <dataFolder>/tool-trouble.json. Never the reason, the tool input
// or the error text. The main session (no agent_id) is left out: the owner is looking at it already.
// The loop line (A1, lib/loopHint.js, setting loopHint.enabled/.repeats): a failure is also keyed by its normalized
// signature (only the 12-hex id is kept), and when the same one has come back loopHint.repeats times with file edits
// between (hook-track-context.mjs counts a track's edits), the hook answers once per signature with one neutral
// additionalContext line that mirrors what failed and how many times. It never stops or denies anything.
// The hook must never get in the way: it prints nothing else, everything is in try/catch, it always exits 0, and a guard
// exits after 8 s.
//
// Smoke test: echo '{"hook_event_name":"PostToolUseFailure","agent_id":"a1","tool_name":"Bash"}' | node hook-tool-trouble.mjs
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
  const input = JSON.parse((await readStdin()) || '{}');
  // The payload in the core's names (lib/clients/claude/hookInput.js); record takes it as sent and reads it the same way.
  const HK = require('./lib/clients/index.js').clientFor().hooks;
  const h = HK.read(input);
  if (!h.agent.id) return null;
  const TT = require('./lib/toolTrouble.js');
  const { dataFolder, config } = require('./lib/queueConfig.js');
  const folder = dataFolder();
  // Always compute the normalized failure signature and gate flag for PostToolUseFailure so the board can tell
  // distinct red-gate fix-loop failures apart from a stuck loop (GitHub #10), even when loopHint.enabled is false.
  let loop = null;
  let meta = null;
  let sig = null;
  try {
    const LH = require('./lib/loopHint.js');
    const set = LH.setting(config());
    if (h.event === 'PostToolUseFailure' && h.tool.interrupted !== true) {
      sig = LH.signature(h);
      const editCount = LH.edits(h.agent.id);
      if (sig) {
        meta = { sig: sig.id, edits: editCount, gate: LH.isExpectedCheckCommand(h.tool.input?.command) };
        if (set.on) loop = { id: sig.id, edits: editCount, repeats: set.repeats };
      }
    }
  } catch {
    loop = null;
    meta = null; // never in the way: the row is still saved, without the loop count or signature metadata
  }
  // Read, add and write under the store lock, so two agents failing at once both keep their rows (A4).
  const state = TT.update(folder, input, { loop, meta });
  if (!loop || !TT.loopHintDue(state, h.agent.id, loop.id)) return null;
  const n = state[h.agent.id].loop[loop.id].n;
  return JSON.stringify(HK.context('PostToolUseFailure', require('./lib/loopHint.js').text(sig, n)));
}

main()
  .catch(() => null /* never in the way: nothing is saved */)
  // The answer is flushed before the exit (a pipe write can be async).
  .then((out) => (out ? process.stdout.write(out, () => process.exit(0)) : process.exit(0)));
