#!/usr/bin/env node
// =============================================================
// hook-prompt-shape.mjs: PreToolUse (Bash) deny for command shapes that open an approval dialog (DIALOG-1).
//
// lib/promptShape.js lists the shapes and the way around each. A deny goes back to the agent at once with that way;
// the dialog it replaces would wait for the owner. QUEUE_PROMPT_SHAPE=off turns it off. Never in the way otherwise:
// a parse error or a missing command lets the call through.
//
// Smoke test: echo '{"tool_name":"Bash","tool_input":{"command":"echo $(date)"}}' | node hook-prompt-shape.mjs
// =============================================================

import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
if (process.env.QUEUE_PROMPT_SHAPE === 'off') process.exit(0);
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (!require('./lib/projectRoot.js').queueActive()) process.exit(0);

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  // error-ignored: unreadable input lets the call through
  process.exit(0);
}
if (input.tool_name !== 'Bash') process.exit(0);
const shape = require('./lib/promptShape.js').shapeOf(input.tool_input?.command);
if (!shape) process.exit(0);
process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `DIALOG GUARD: a ${shape.kind} makes Claude Code ask the owner for approval, which stops the work until they answer. Instead: ${shape.fix}.`,
    },
  }),
);
