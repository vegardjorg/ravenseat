#!/usr/bin/env node
// =============================================================
// client-runner.mjs: starts a client program as a builder for one attempt, detached (HOST-WORK-1). The code and the files
// it writes are described in lib/clientRunner.js.
//
//   node client-runner.mjs                      the launcher, run by lib/trackLauncher.js with RAVENSEAT_LAUNCH_FILE set: prints
//                                               one JSON line { pid, heartbeat_file, note } and exits 0, else says why on
//                                               stderr and exits 1. Works as tracks.launch or clients.<id>.launch too.
//   node client-runner.mjs --run <start file>   the detached runner (started by the launcher only). A run that is done starts
//                                               its own receive when autonomy.transitions is on (lib/autoReceiveStart.js),
//                                               unless a command stays with it (command_pid in the start file)
//   node client-runner.mjs --stop <start file>  asks that runner to stop its client; <start file> is run-start-<attempt>.json
//                                               next to the report
//
// It refuses a project Ravenseat is copied into, and a worktree where a .claude/ (in any folder) or .mcp.json is not as in
// the main checkout or on the base branch (a task may change one it owns). A project's own hook and MCP scripts outside .claude are not
// compared.
//
// Tested in __tests__/clientRunner.e2e.test.ts. For users: plugin/docs/headless.md, "The launcher that comes with Ravenseat".
// =============================================================
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('./lib/hideWindows.cjs').installHideDefault();
const CR = require('./lib/clientRunner.js');

const [mode, file] = process.argv.slice(2);
try {
  if (mode === '--run') {
    const record = await CR.runStarted(file, { onStop: CR.stopSignals });
    // The finish file is written, so what happens here changes nothing about the run (it never throws).
    const { started, reason } = CR.readObject(file)?.command_pid
      ? { started: false, reason: 'the command that stays with this run ends now, and wakes the orchestrator' }
      : require('./lib/autoReceiveStart.js').autoReceiveFromRun(record);
    CR.appendEvent(record.events_file, 'auto_receive', { started, reason });
  } else if (mode === '--stop') {
    CR.requestStop(file);
    console.log('Stop asked for; the finish file says when it has ended.');
  } else if (mode === undefined) {
    console.log(JSON.stringify(await CR.launchRun(process.env.RAVENSEAT_LAUNCH_FILE)));
  } else throw new Error(`unknown argument ${mode} (use --run or --stop with a start file)`);
  process.exit(0);
} catch (e) {
  console.error(e?.message ?? String(e));
  process.exit(1);
}
