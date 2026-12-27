// =============================================================
// cli/codexHost.mjs: `ravenseat open-codex`, Codex in this terminal with a local server the queue can wake it through (CDX-WAKE-1).
//
// The owner types it instead of `codex`. It takes no arguments. The server, its token and the terminal are
// lib/clients/codex/wake.js openSession; this file gives it the terminal's folder and environment and stops the server when this
// command is ended from outside. Once Codex has the terminal, Ctrl+C is Codex's and does not end this command.
// Used by: queue.mjs (dispatch). Tested in: tests/orchestrator/__tests__/clientRunner.e2e.test.ts.
// =============================================================

import { a, CLI, die, require } from './context.mjs';

export async function cmdCodex() {
  if (a.length > 1) die(`${CLI} open-codex takes no arguments: it starts Codex in this folder. Set the model and the rest inside Codex.`);
  let stop = () => {};
  process.on('exit', () => stop());
  let open = false;
  process.on('SIGINT', () => open || process.exit(130));
  process.on('SIGTERM', () => process.exit(143));
  process.on('SIGHUP', () => process.exit(129));
  const code = await require('./lib/clients/codex/wake.js').openSession({
    env: process.env,
    cwd: process.cwd(),
    say: (line) => console.log(line),
    onStop: (f) => (stop = f),
    onTerminal: () => (open = true),
  });
  process.exit(code);
}
