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
// Q-U3 (owner 12.12): surely outside a Ravenseat project (lib/outsideProject.js, node builtins only): exit at once.
try {
  if (require('./lib/outsideProject.js').outside()) process.exit(0);
} catch {
  // error-ignored: not sure, so the full check below decides
}
// Not a queue project (no queue.config.json, or no queue.json yet; U3): do nothing. A plugin's hooks run in every
// project the user opens.
if (!require('./lib/projectRoot.js').hasQueue()) process.exit(0);

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
} catch {
  // error-ignored: unreadable input lets the call through
  process.exit(0);
}
const HK = require('./lib/clients/index.js').clientFor().hooks;
const tool = HK.read(input)?.tool;
if (tool?.name !== 'Bash') process.exit(0);
const shape = require('./lib/promptShape.js').shapeOf(tool.input?.command);
if (!shape) process.exit(0);
process.stdout.write(
  JSON.stringify(
    HK.deny(
      'PreToolUse',
      `DIALOG GUARD: a ${shape.kind} makes Claude Code ask the owner for approval, which stops the work until they answer. Instead: ${shape.fix}.`,
    ),
  ),
);
