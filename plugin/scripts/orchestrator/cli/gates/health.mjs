// =============================================================
// cli/gates/health.mjs: `gates --health [--json]`, read-only: per gate command the runs, red, flaky and seconds from the
// time log (lib/gateHealth.js), then the inspection queue's last state. Runs no gate and exits 0.
//
// Why a module: gates.mjs is the entry point and the run's flow; its parts live in cli/gates/*.mjs (SPLIT-GATES-1, as
// cli/merge/ did). Moved as it was: same output and exit code.
//
// Used by: gates.mjs.
// =============================================================

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

/** The inspection queue's last state, read-only (no scan, no proposal): `ravenseat inspection` scans. Never stops --health. */
export function inspectionLines() {
  try {
    const QC = require('../../lib/queueConfig.js');
    const KC = QC.config();
    const I = require('../../lib/inspection.js');
    const GR = require('../../lib/guardRegistry.js');
    const read = (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    };
    const state = JSON.parse(read(path.join(QC.dataFolder(), 'inspection.json')) ?? 'null');
    const registry = GR.parse(read(path.join(KC.root, KC.inspection?.registryFile || GR.DEFAULT_FILE))).registry;
    console.log('');
    for (const l of I.lines(state, { setup: I.setupOf(KC), registry, cli: require('../../lib/projectRoot.js').cliCommand() })) console.log(l);
  } catch {
    // error-ignored: the summary is extra; the gate health above is the answer
  }
}

/** --health: read-only, runs no gate (lib/gateHealth.js). Before the mode check and the gate queue: it needs no slot. */
export function healthMode(args, { readTimeLog }) {
  const { config } = require('../../lib/queueConfig.js');
  const GH = require('../../lib/gateHealth.js');
  let text = '';
  try {
    // All the monthly archives: "never red over 50 runs" needs the whole history. `readTimeLog()`: gates.mjs's read
    // (lib/timeLogArchive.js readText), kept there beside its one other read so a guard test can count them.
    text = readTimeLog();
  } catch {
    text = ''; // no log yet
  }
  // A run counts as calm from the load guard's "all slots open" level (null on macOS by default: the default level).
  let calm = null;
  try {
    calm = Number(config().loadGuard?.allSlotsFreeMemoryPct);
  } catch {
    calm = null; // no readable config: the default level
  }
  const h = GH.gateHealth(GH.rowsFromText(text), { calmFreePct: calm > 0 ? calm : GH.CALM_FREE_PCT });
  if (args.includes('--json')) console.log(JSON.stringify(h, null, 2));
  else {
    for (const l of GH.healthLines(h)) console.log(l);
    inspectionLines();
  }
  process.exit(0);
}
