// =============================================================
// cli/runOnce.mjs: `ravenseat run --once` stateless headless orchestrator tick (HL-0 & SEAM-5).
//
// Runs one bounded round: pulse -> receive deliveries -> optional --auto-merge -> fill (invoking tracks.launch).
// Holds a single-tick lock (.lockRunOnce with pidIdentity.holderAlive), bounds every child process with timeout +
// SIGKILL, and never passes --force, --allow-partial or --by owner.
// Exit codes: 0 work left, 3 idle, 14 waiting on owner, 1 error.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { a, CLI, die, FOLDER, HERE, MAIN_TREE, read, require, val } from './context.mjs';
import { logEvent } from './events.mjs';

const SUP = require('./lib/supervisor.js');
const QUEUE_MJS = path.join(HERE, 'queue.mjs');

const TIMEOUT_PULSE_MS = 30_000;
const TIMEOUT_RECEIVE_MS = 300_000;
const TIMEOUT_MERGE_MS = 300_000;
const TIMEOUT_FILL_MS = 120_000;

function runStep(args, timeoutMs) {
  const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], {
    cwd: MAIN_TREE,
    env: { ...process.env, QUEUE_WAIT: 'off' },
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    windowsHide: true,
  });
  const timedOut = r.error?.code === 'ETIMEDOUT';
  return {
    code: timedOut ? 124 : (r.status ?? 1),
    out: r.stdout ?? '',
    err: r.stderr ?? '',
    timedOut,
  };
}

export function cmdRunOnce() {
  if (!a.includes('--once')) {
    die(`Use: ${CLI} run --once [--auto-merge] [--dry-run] [--no-launch] [--scratchpad <dir>] [--json]`, 1);
  }
  const autoMerge = a.includes('--auto-merge');
  const dryRun = a.includes('--dry-run');
  const noLaunch = a.includes('--no-launch');
  const asJson = a.includes('--json');
  const scratch = val('--scratchpad') ?? process.env.QUEUE_SCRATCHPAD ?? path.join(os.tmpdir(), 'ravenseat-run-once');
  fs.mkdirSync(scratch, { recursive: true });

  const lock = SUP.acquireTickLock(FOLDER);
  if (!lock.ok) {
    if (asJson) console.log(JSON.stringify({ schema: 'ravenseat.runOnce.v1', ok: false, error: lock.reason, exit_code: SUP.EXIT_ERROR }));
    else console.error(`STOP: ${lock.reason}`);
    process.exit(SUP.EXIT_ERROR);
  }

  const summary = {
    schema: 'ravenseat.runOnce.v1',
    received: [],
    merged: [],
    filled: 0,
    errors: [],
    waiting_on_owner: [],
    exit_code: SUP.EXIT_WORK_LEFT,
  };

  try {
    // 1. Pulse (detect deliveries & status)
    if (!dryRun) {
      const pulse = runStep(['pulse-check'], TIMEOUT_PULSE_MS);
      if (pulse.timedOut) summary.errors.push('pulse-check timed out');
    }

    // 2. Receive finished deliveries (running tasks whose branch has commits & a report)
    const deliv = runStep(['deliveries', '--json'], TIMEOUT_PULSE_MS);
    let readyReceive = [];
    if (deliv.code === 0) {
      try {
        const parsed = JSON.parse(deliv.out);
        readyReceive = (Array.isArray(parsed?.ready) ? parsed.ready : []).map((x) => x.id).filter(Boolean);
      } catch {
        readyReceive = [];
      }
    }
    for (const id of readyReceive) {
      if (dryRun) {
        summary.received.push({ id, dryRun: true });
        continue;
      }
      const r = runStep(['receive', id, '--scratchpad', scratch], TIMEOUT_RECEIVE_MS);
      if (r.code === 0) summary.received.push({ id, ok: true });
      else summary.errors.push(`receive ${id} exited ${r.code}`);
    }

    // 3. Optional --auto-merge (strict night-run rules: never --force, --allow-partial or --by owner)
    if (autoMerge) {
      const candidates = SUP.findReadyToMerge(read());
      for (const id of candidates) {
        if (dryRun) {
          summary.merged.push({ id, dryRun: true });
          continue;
        }
        const r = runStep(['merge', id, '--without-fill'], TIMEOUT_MERGE_MS);
        if (r.code === 0) summary.merged.push({ id, ok: true });
        else if (r.code !== 2) summary.errors.push(`merge ${id} exited ${r.code}`);
      }
    }

    // 4. Fill (invokes tracks.launch when configured unless --no-launch)
    if (!dryRun) {
      const fillArgs = ['fill', '--scratchpad', scratch, ...(noLaunch ? ['--no-launch'] : [])];
      const f = runStep(fillArgs, TIMEOUT_FILL_MS);
      const m = /FILLED (\d+) track/.exec(f.out);
      if (m) summary.filled = Number(m[1]);
      if (f.timedOut) summary.errors.push('fill timed out');
    }

    const finalQueue = read();
    summary.waiting_on_owner = SUP.findOwnerWaiting(finalQueue);
    const advanced = summary.received.length + summary.merged.length + summary.filled;
    summary.exit_code = SUP.decideTickExit({ queue: finalQueue, advanced, errors: summary.errors.length });
    logEvent(
      SUP.runTickRow({
        received: summary.received.length,
        merged: summary.merged.length,
        filled: summary.filled,
        waitingOnOwner: summary.waiting_on_owner.length,
        exitCode: summary.exit_code,
      }),
    );

    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(
        `RUN --once: received ${summary.received.length}, merged ${summary.merged.length}, filled ${summary.filled}, ` +
          `waiting_on_owner ${summary.waiting_on_owner.length}, exit ${summary.exit_code}.`,
      );
      for (const e of summary.errors) console.error(`  error: ${e}`);
    }
    process.exit(summary.exit_code);
  } finally {
    lock.release();
  }
}
