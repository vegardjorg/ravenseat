// =============================================================
// capacityProvider.js: external quota / capacity provider seam and multi-account terms warning (HL-0 & SEAM-5).
//
// Config under capacity.*:
//   capacity.providerCommand               null (off) or string[] (argv-only, shell: false)
//   capacity.providerTimeoutSec            integer 1..30 (default 10)
//   capacity.acknowledgeMultiAccountTerms  boolean (default false)
//
// Strictly fail-open: errors, bad JSON or timeouts never stop ravenseat fill or capacity.
// RAVENSEAT_CLIENT is the client given, else the running host (currentHost, HN-6), never a fixed 'claude'.
// Multi-account terms warning (HL-0 must-hold): shown in doctor (and setup) when capacity.providerCommand or
// tracks.launch is configured; never a hard block; acknowledgeMultiAccountTerms downgrades WARN to INFO (--all).
//
// Tested in lib/__tests__/capacityProvider.test.ts.
// =============================================================
'use strict';

const { spawnSync } = require('node:child_process');
const { outsideEnv, parseArgvCommand } = require('./outsideEnv.js');

const DEFAULT_TIMEOUT_SEC = 10;
const MAX_TIMEOUT_SEC = 30;

const TERMS_WARNING_MESSAGE =
  'External launcher or capacity provider configured: rotating or pooling multiple personal consumer subscriptions ' +
  'may violate your AI provider terms of service. External scripts run on your own machine at your own responsibility.';
const TERMS_WARNING_FIX =
  'Review your provider terms of service; set capacity.acknowledgeMultiAccountTerms to true in queue.config.json to acknowledge.';

/** Resolved capacity provider config. */
function providerConfig(cfg) {
  const c = cfg?.capacity ?? {};
  const parsed = parseArgvCommand(c.providerCommand ?? null, 'capacity.providerCommand');
  const rawTimeout = c.providerTimeoutSec;
  const timeoutSec =
    Number.isInteger(rawTimeout) && rawTimeout >= 1 && rawTimeout <= MAX_TIMEOUT_SEC
      ? rawTimeout
      : DEFAULT_TIMEOUT_SEC;
  return {
    argv: parsed.ok ? parsed.argv : null,
    error: parsed.ok ? null : parsed.error,
    timeoutSec,
    acknowledged: c.acknowledgeMultiAccountTerms === true,
  };
}

/** Config validation problems for doctor. */
function setupProblems(capCfg) {
  if (capCfg == null) return [];
  if (typeof capCfg !== 'object' || Array.isArray(capCfg)) return ['capacity must be an object'];
  const problems = [];
  if (capCfg.providerCommand !== undefined) {
    const p = parseArgvCommand(capCfg.providerCommand, 'capacity.providerCommand');
    if (!p.ok) problems.push(p.error);
  }
  if (capCfg.providerTimeoutSec !== undefined && capCfg.providerTimeoutSec !== null) {
    const n = capCfg.providerTimeoutSec;
    if (!Number.isInteger(n) || n < 1 || n > MAX_TIMEOUT_SEC) {
      problems.push(`capacity.providerTimeoutSec must be a whole number between 1 and ${MAX_TIMEOUT_SEC}`);
    }
  }
  return problems;
}

/** Parses ravenseat.capacity.v1 JSON into a slot cap and summary message. */
function parseCapacityJson(stdout, { activeCount = 0, now = Date.now() } = {}) {
  const raw = String(stdout ?? '').trim();
  if (!raw) return { ok: false, error: 'capacity provider returned empty output', cap: null };
  let d;
  try {
    d = JSON.parse(raw);
  } catch (e) {
    return { ok: false, error: `capacity provider returned invalid JSON: ${e.message}`, cap: null };
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    return { ok: false, error: 'capacity provider must return a JSON object', cap: null };
  }
  let limit = null;
  const notes = [];
  if (typeof d.throttleUntil === 'string' && d.throttleUntil) {
    const untilMs = Date.parse(d.throttleUntil);
    if (Number.isFinite(untilMs) && untilMs > now) {
      limit = 0;
      notes.push(`throttled until ${d.throttleUntil}`);
    }
  }
  if (limit === null && Number.isInteger(d.availableSlots) && d.availableSlots >= 0) {
    limit = d.availableSlots;
    notes.push(`availableSlots=${d.availableSlots}`);
  }
  if (Number.isInteger(d.maxTotalSlots) && d.maxTotalSlots >= 0) {
    const remaining = Math.max(0, d.maxTotalSlots - activeCount);
    limit = limit == null ? remaining : Math.min(limit, remaining);
    notes.push(`maxTotalSlots=${d.maxTotalSlots}`);
  }
  if (typeof d.utilizationPct === 'number' && Number.isFinite(d.utilizationPct)) {
    notes.push(`utilization=${Math.round(d.utilizationPct)}%`);
  }
  if (typeof d.note === 'string' && d.note.trim()) notes.push(d.note.trim().slice(0, 160));
  const message = notes.length ? `Capacity provider: ${notes.join(', ')}` : null;
  return { ok: true, error: null, cap: { limit, message, raw: d } };
}

/**
 * The provider's limit under the queue lock (PLUGIN-DECIDE-1): it is asked before the lock, so the tracks another fill
 * started since then are taken off. null stays null: no limit.
 */
function limitNow(limit, askedActive, active) {
  return limit == null ? null : Math.max(0, limit - Math.max(0, active - askedActive));
}

/**
 * What fill does with the provider's answer under the lock: the limit (null: none) and one line for the user. A provider that
 * is set but was not asked (answer null: a stop held the queue when fill started, and was gone under the lock) is said too.
 * @param {object|null} answer readCapacityProvider's
 * @param {{ configured: boolean, askedActive: number, active: number }} now
 * @returns {{ limit: number|null, message: string|null }}
 */
function answerNow(answer, { configured, askedActive, active }) {
  if (!answer) return { limit: null, message: configured ? '(Capacity provider not asked, so its limit does not count in this fill. The next fill asks it.)' : null };
  if (answer.ok && answer.cap) return { limit: limitNow(answer.cap.limit, askedActive, active), message: answer.cap.message };
  return { limit: null, message: answer.enabled && answer.error ? `(Capacity provider failed: ${answer.error})` : null };
}

/**
 * The client id the provider is told (RAVENSEAT_CLIENT): the one given, else the running host (lib/clients/index.js
 * currentHost, HN-6), never a fixed 'claude' (a Codex or Antigravity host gets its own quota answer).
 * @param {string|null|undefined} client
 * @param {{ env?: object, cursor?: object|null, folder?: string }} [opts] currentHost's options
 */
function providerClient(client, opts = {}) {
  const given = typeof client === 'string' ? client.trim() : '';
  if (given) return given;
  return require('./clients/index.js').currentHost(opts);
}

/** Executes capacity.providerCommand with allowlisted env and bounded timeout (strictly fail-open). Never under the queue lock. */
function readCapacityProvider(cfg, { root = process.cwd(), client = null, activeCount = 0, envFrom = process.env, now = Date.now() } = {}) {
  const c = providerConfig(cfg);
  if (c.error) return { enabled: true, ok: false, error: c.error, cap: null };
  if (!c.argv) return { enabled: false, ok: true, error: null, cap: null };
  let clientId;
  try {
    clientId = providerClient(client, { env: envFrom });
  } catch {
    clientId = ''; // error-ignored: fail-open; the provider then gets no client name instead of a wrong one
  }
  const env = outsideEnv({
    from: envFrom,
    extra: {
      RAVENSEAT_ROLE: 'capacity',
      RAVENSEAT_CLIENT: clientId,
      RAVENSEAT_ACTIVE_TRACKS: String(activeCount),
    },
  });
  const r = spawnSync(c.argv[0], c.argv.slice(1), {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: c.timeoutSec * 1000,
    killSignal: 'SIGKILL',
    shell: false,
    windowsHide: true,
  });
  if (r.error?.code === 'ETIMEDOUT') {
    return { enabled: true, ok: false, error: `capacity provider timed out after ${c.timeoutSec} s`, cap: null };
  }
  if (r.error) {
    return { enabled: true, ok: false, error: `failed to start ${c.argv[0]}: ${r.error.message}`, cap: null };
  }
  if (r.status !== 0) {
    return { enabled: true, ok: false, error: `capacity provider exited ${r.status ?? 1}`, cap: null };
  }
  const parsed = parseCapacityJson(r.stdout, { activeCount, now });
  return { enabled: true, ...parsed };
}

/**
 * Multi-account terms warning for doctor / setup (HL-0 must-hold).
 * Returns null when neither tracks.launch nor capacity.providerCommand is configured.
 * Never a FAIL or hard block: WARN until acknowledged, then INFO (--all).
 */
function multiAccountTermsWarning(cfg) {
  const hasProvider = Array.isArray(providerConfig(cfg).argv);
  const hasLauncher = parseArgvCommand(cfg?.tracks?.launch ?? null).argv !== null;
  if (!hasProvider && !hasLauncher) return null;
  const acknowledged = cfg?.capacity?.acknowledgeMultiAccountTerms === true;
  return {
    status: acknowledged ? 'INFO' : 'WARN',
    name: 'external-terms',
    message: acknowledged
      ? 'External launcher/capacity provider active (provider terms warning acknowledged by owner).'
      : TERMS_WARNING_MESSAGE,
    fix: acknowledged ? null : TERMS_WARNING_FIX,
  };
}

module.exports = {
  DEFAULT_TIMEOUT_SEC,
  MAX_TIMEOUT_SEC,
  TERMS_WARNING_MESSAGE,
  TERMS_WARNING_FIX,
  providerConfig,
  setupProblems,
  parseCapacityJson,
  limitNow,
  answerNow,
  providerClient,
  readCapacityProvider,
  multiAccountTermsWarning,
};
