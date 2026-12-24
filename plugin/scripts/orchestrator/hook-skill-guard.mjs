#!/usr/bin/env node
// =============================================================
// hook-skill-guard.mjs: PreToolUse hook (matcher Skill). Refuses a known large outside skill in the bound orchestrator
// session and says to ask a helper agent instead (lib/skillGuard.js decides; SKILL-MAIN-1).
//
// Its own file: hook-owner-first.mjs also sees Skill calls, but it sees every other tool too and has its own on/off
// settings. The matcher keeps the cost to one short process per Skill call. Fails OPEN: any error gives no decision.
// Smoke test: echo '{"tool_name":"Skill","tool_input":{"skill":"claude-api"},"session_id":"x"}' | node hook-skill-guard.mjs
// =============================================================
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Surely outside a Ravenseat project (lib/outsideProject.js, node builtins only): exit before anything else loads.
try {
  if (require('./lib/outsideProject.js').outside()) process.exit(0);
} catch {
  // error-ignored: not sure, the bound session decides below
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const out = require('./lib/skillGuard.js').answer(raw, { folder: () => require('./lib/queueConfig.js').dataFolder() });
    if (out) process.stdout.write(out);
  } catch {
    // error-ignored: no decision, the call passes
  }
  // exitCode, not exit(): a piped stdout on Windows is written asynchronously, and exit() can cut the decision off.
  process.exitCode = 0;
});
