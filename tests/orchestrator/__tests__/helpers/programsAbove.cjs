// Loaded with --require in every process of a test run (vitest.config.mjs, HOST-ID-1): lib/hostProcess.js then reads a made
// list of the programs above the command, not the machine's. So a test gives the same answer when the suite runs under
// Codex or Antigravity, and starts no process query (seconds on Windows).
//
// TEST_PROGRAMS_ABOVE: the program names, nearest first, with a comma between; 'real' keeps the machine's list; without it
// the command runs from a terminal. Only this file reads the variable: the product has no way to be handed a list.
'use strict';

const Module = require('node:module');

const names = process.env.TEST_PROGRAMS_ABOVE || 'WindowsTerminal.exe';
if (names !== 'real') {
  const load = Module._extensions['.js'];
  // Swapped when the product loads it, by its path's end, so a copy of the scripts in a temporary folder gets it too.
  Module._extensions['.js'] = function (module, filename) {
    load.call(this, module, filename);
    if (/[\\/]orchestrator[\\/]lib[\\/]hostProcess\.js$/.test(filename))
      module.exports.readProcesses = () =>
        names.split(',').map((name, i) => ({ pid: i ? 1e9 + i : process.ppid, ppid: 1e9 + i + 1, name, cmd: name }));
  };
}
