// =============================================================
// eventStream.js: non-blocking external event sink (SEAM-5, architecture rule 5).
//
// Config under events.*:
//   events.onEventCommand   null (off, default) or string[] (argv-only, shell: false)
//   events.filter           string[] of event names (empty = all events)
//   events.timeoutSec       integer 1..30 (default 5)
//
// Guarantees:
//   - Strictly async and non-blocking: spawns with unref(), bounded timeout (SIGKILL), and max concurrent cap (4).
//   - Strictly fail-open: never throws, never delays or fails any Ravenseat command.
//   - Named env allowlist via lib/outsideEnv.js (never leaks tokens or internal guard vars).
//
// Tested in lib/__tests__/eventStream.test.ts.
// =============================================================
'use strict';

const { spawn } = require('node:child_process');
const { outsideEnv, parseArgvCommand } = require('./outsideEnv.js');

const DEFAULT_TIMEOUT_SEC = 5;
const MAX_TIMEOUT_SEC = 30;
const MAX_CONCURRENT = 4;

let inFlight = 0;

/** Resolved events.* config. */
function eventStreamConfig(cfg) {
  const e = cfg?.events ?? {};
  const parsed = parseArgvCommand(e.onEventCommand ?? null, 'events.onEventCommand');
  const rawTimeout = e.timeoutSec;
  const timeoutSec =
    Number.isInteger(rawTimeout) && rawTimeout >= 1 && rawTimeout <= MAX_TIMEOUT_SEC
      ? rawTimeout
      : DEFAULT_TIMEOUT_SEC;
  const filter = Array.isArray(e.filter) ? e.filter.filter((x) => typeof x === 'string' && x.trim()) : [];
  return {
    argv: parsed.ok ? parsed.argv : null,
    error: parsed.ok ? null : parsed.error,
    filter,
    timeoutSec,
  };
}

/** Config validation problems for doctor. */
function setupProblems(eventsCfg) {
  if (eventsCfg == null) return [];
  if (typeof eventsCfg !== 'object' || Array.isArray(eventsCfg)) return ['events must be an object'];
  const problems = [];
  if (eventsCfg.onEventCommand !== undefined) {
    const p = parseArgvCommand(eventsCfg.onEventCommand, 'events.onEventCommand');
    if (!p.ok) problems.push(p.error);
  }
  if (eventsCfg.filter !== undefined && eventsCfg.filter !== null) {
    if (!Array.isArray(eventsCfg.filter) || eventsCfg.filter.some((x) => typeof x !== 'string')) {
      problems.push('events.filter must be a list of event names');
    }
  }
  if (eventsCfg.timeoutSec !== undefined && eventsCfg.timeoutSec !== null) {
    const n = eventsCfg.timeoutSec;
    if (!Number.isInteger(n) || n < 1 || n > MAX_TIMEOUT_SEC) {
      problems.push(`events.timeoutSec must be a whole number between 1 and ${MAX_TIMEOUT_SEC}`);
    }
  }
  return problems;
}

/** Wraps matching rows in the ravenseat.event.v1 envelope. */
function matchingEnvelopes(rows, cfg) {
  const c = eventStreamConfig(cfg);
  const list = [].concat(rows ?? []).filter((r) => r && typeof r === 'object');
  const keep = c.filter.length ? list.filter((r) => c.filter.includes(r.event)) : list;
  const project = typeof cfg?.projectName === 'string' && cfg.projectName ? cfg.projectName : undefined;
  return keep.map((r) => ({
    schema: 'ravenseat.event.v1',
    schema_v: r.schema_v ?? 1,
    ...(project ? { project } : {}),
    ...r,
  }));
}

/**
 * Dispatches matching rows asynchronously to events.onEventCommand. Never blocks or throws.
 * Returns { dispatched: boolean, count: number, skipped?: string }.
 */
function dispatchEvents(rows, cfg, { root = process.cwd(), envFrom = process.env } = {}) {
  try {
    const c = eventStreamConfig(cfg);
    if (!c.argv) return { dispatched: false, count: 0, skipped: c.error ? 'invalid-config' : 'disabled' };
    const batch = matchingEnvelopes(rows, cfg);
    if (!batch.length) return { dispatched: false, count: 0, skipped: 'filtered' };
    if (inFlight >= MAX_CONCURRENT) return { dispatched: false, count: 0, skipped: 'cap' };
    const env = outsideEnv({
      from: envFrom,
      extra: {
        RAVENSEAT_EVENT_SCHEMA: 'ravenseat.event.v1',
        RAVENSEAT_EVENT_COUNT: String(batch.length),
        RAVENSEAT_EVENT_NAME: batch.length === 1 ? String(batch[0].event ?? 'event') : 'batch',
      },
    });
    const child = spawn(c.argv[0], c.argv.slice(1), {
      cwd: root,
      env,
      stdio: ['pipe', 'ignore', 'ignore'],
      shell: false,
      windowsHide: true,
    });
    inFlight += 1;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      inFlight = Math.max(0, inFlight - 1);
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already exited */
      }
      finish();
    }, c.timeoutSec * 1000);
    timer.unref?.();
    child.once('exit', finish);
    child.once('error', finish);
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(`${batch.map((r) => JSON.stringify(r)).join('\n')}\n`);
    child.unref?.();
    return { dispatched: true, count: batch.length };
  } catch {
    return { dispatched: false, count: 0, skipped: 'error' };
  }
}

module.exports = {
  DEFAULT_TIMEOUT_SEC,
  MAX_TIMEOUT_SEC,
  MAX_CONCURRENT,
  eventStreamConfig,
  setupProblems,
  matchingEnvelopes,
  dispatchEvents,
};
