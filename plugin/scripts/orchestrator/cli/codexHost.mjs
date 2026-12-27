// =============================================================
// cli/codexHost.mjs: `ravenseat open-codex`, Codex in this terminal with a local server the queue can wake it through (CDX-WAKE-1).
//
// The owner types it instead of `codex`. It takes no arguments. The server, its token and the terminal are
// lib/clients/codex/wake.js openSession; this file gives it the terminal's folder and environment and stops the server when this
// command is ended from outside. Once Codex has the terminal, Ctrl+C is Codex's and does not end this command.
// Used by: queue.mjs (dispatch). Tested in: tests/orchestrator/lib/__tests__/codexWake.test.ts (stopAtEnd) and
// tests/orchestrator/__tests__/clientRunner.e2e.test.ts.
// =============================================================

import { a, CLI, die, require } from './context.mjs';

/** Stops the server however this command ends. `proc` is the process; the tests give one of their own. */
export function stopAtEnd(proc) {
  let stop = () => {};
  let open = false;
  proc.on('exit', () => stop());
  proc.on('SIGINT', () => open || proc.exit(130));
  proc.on('SIGTERM', () => proc.exit(143));
  proc.on('SIGHUP', () => proc.exit(129)); // the owner closed the terminal
  return { onStop: (f) => (stop = f), onTerminal: () => (open = true) };
}

export async function cmdCodex() {
  if (a.length > 1) die(`${CLI} open-codex takes no arguments: it starts Codex in this folder. Set the model and the rest inside Codex.`);
  const code = await require('./lib/clients/codex/wake.js').openSession({
    env: process.env,
    cwd: process.cwd(),
    say: (line) => console.log(line),
    ...stopAtEnd(process),
  });
  process.exit(code);
}
