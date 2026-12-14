// =============================================================
// cloudAutoSend.js: opt-in automatic cloud routine dispatch during `ravenseat fill` (GitHub #8).
//
// Off by default (cloud.send: "off"). When cloud.send is "auto" (weakened guard: requires --i-understand --by owner),
// `fill` dispatches cloud-eligible tasks (matching cloud.sendClasses, always a subset of K and U) to the configured
// cloud routine before filling local slots, up to cloud.maxSessions.
//
// Safety invariants:
//   - Never runs when features.cloud is off, cloud.send !== "auto", cloud.start !== "routine", fireUrl is invalid,
//     RAVENSEAT_CLOUD_TOKEN is missing, --local-only is set, usageLimit pause is active, or local base has unpushed commits.
//   - Reserves the task in queue.json BEFORE calling fireRoutine (same lock invariant as `cloud send`).
//   - On clean HTTP refusal (r.created === false): cancels the cloud reservation so the task falls back to local `fill`,
//     logs cloud-send-fallback, and stops sending more tasks in this fill.
//   - On unclear response (r.created !== false, e.g. HTTP 5xx or timeout): NEVER cancels the cloud reservation and NEVER
//     falls back locally, because a cloud session may already have started. Stops sending more tasks in this fill.
//
// Pure / dependency-injected so lib/__tests__/queueCloudAutoSend.test.ts exercises every branch in-process.
// Used by: cli/cloud.mjs (tryAutoCloudSend -> cli/run.mjs cmdFill).
// =============================================================
'use strict';

const CF = require('./cloudFire.js');
const { holdOf } = require('./logic/base.js');

const DEFAULT_CLASSES = Object.freeze(['K', 'U']);
const ALLOWED_CLOUD_CLASSES = new Set(['K', 'U']);

/** Allowed classes for auto-send: always intersected with K and U (cloudSuitable enforces the same ceiling). */
function sendClassesOf(cfg) {
  const raw = Array.isArray(cfg?.cloud?.sendClasses) ? cfg.cloud.sendClasses : DEFAULT_CLASSES;
  const out = raw.map((c) => String(c ?? '').trim()).filter((c) => ALLOWED_CLOUD_CLASSES.has(c));
  return new Set(out);
}

/**
 * Pick cloud auto-send candidates from a queue snapshot, ranked by score descending (tie-break by id).
 * Leaves out batched tasks, triage-skipped tasks, uncommitted collisions, tasks outside cloud.sendClasses,
 * and anything cloudAssess marks unsuitable.
 */
function pickAutoCloudCandidates(queue, { cfg, L, assess, uncommitted = [], skip = new Set(), now = Date.now(), max = 0 }) {
  if (max <= 0) return [];
  const classes = sendClassesOf(cfg);
  if (!classes.size) return [];
  const tasks = queue?.tasks ?? [];
  // The same holds as a local start (logic/select.js selectNext): a full review column starts nothing new, and parked
  // tasks, paused projects and work outside the focus stay out. A cloud session spends the same plan quota.
  if (typeof L.spaceUse === 'function' && L.spaceUse(queue).reviewFull) return [];
  const k = typeof L.rankingContext === 'function' ? L.rankingContext(queue, now) : null;
  const candidates = [];
  for (const o of tasks) {
    if (o.status !== 'waiting') continue;
    // PULSE-HOLD-2: a task the owner holds is not sent, as selectNext does not start it locally.
    if (holdOf(o)) continue;
    if (k && L.ranking(o, queue, k).out) continue;
    if (typeof L.clientWait === 'function' && L.clientWait(o) != null) continue;
    if (L.isBatched(o)) continue;
    if (skip.has(o.id)) continue;
    if (!classes.has(o.class)) continue;
    if (L.uncommittedCollision(o, uncommitted)) continue;
    const assessed = assess(queue, o);
    if (!assessed?.suitability?.suitable) continue;
    const score = L.score(o, tasks, now, queue.projects ?? {});
    candidates.push({ o, score, ...assessed });
  }
  candidates.sort((a, b) => b.score - a.score || a.o.id.localeCompare(b.o.id));
  return candidates.slice(0, max);
}

/**
 * Attempt automatic cloud routine dispatch before local slot selection.
 * @returns {Promise<{ sent: { id: string, execution: string|null, sessionUrl: string|null }[],
 *   fallback: { id: string, status: number|null, message: string }[],
 *   unclear: { id: string, status: number|null, message: string }[],
 *   lines: string[], skippedReason: string|null }>}
 */
async function autoCloudSend({
  cfg,
  env = process.env,
  cli = 'ravenseat',
  featureOn,
  L,
  readQueue,
  editQueue,
  assess,
  logTime = () => {},
  fireRoutine = CF.fireRoutine,
  unpushed = 0,
  usagePaused = false,
  localOnly = false,
  uncommitted = [],
  skip = new Set(),
  now = Date.now(),
  cap = Infinity,
}) {
  const result = { sent: [], fallback: [], unclear: [], lines: [], skippedReason: null };
  if (localOnly) return { ...result, skippedReason: 'local-only' };
  if (!featureOn) return { ...result, skippedReason: 'cloud-off' };
  const own = cfg?.cloud ?? {};
  if (own.send !== 'auto') return { ...result, skippedReason: 'send-off' };
  if (own.start !== 'routine') return { ...result, skippedReason: 'start-not-routine' };
  const allowLoopback = env.QUEUE_CLOUD_ALLOW_LOOPBACK === '1';
  if (!CF.validFireUrl(own.fireUrl, { allowLoopback })) return { ...result, skippedReason: 'invalid-fire-url' };
  const token = env[CF.TOKEN_ENV];
  if (!token) return { ...result, skippedReason: 'missing-token' };
  if (usagePaused) return { ...result, skippedReason: 'usage-limit' };
  if (unpushed > 0) {
    result.lines.push(
      `CLOUD AUTO-SEND: skipped (${unpushed} unpushed commit(s) on the base branch; push first so cloud sessions see them).`,
    );
    return { ...result, skippedReason: 'unpushed' };
  }

  const queue0 = readQueue();
  // The injected cfg decides (not the process config), so a caller and a test see the same limit.
  const n = cfg?.cloud?.maxSessions;
  const maxSessions = Number.isInteger(n) && n > 0 ? n : L.cloudMax();
  const activeSessions = L.cloudSessions(queue0);
  // `cap` is fill's own ceiling (--max and the weekly quota cap): a cloud session spends the same plan quota.
  const freeSlots = Math.max(0, Math.min(maxSessions - activeSessions, Number.isFinite(cap) ? cap : Infinity));
  if (freeSlots <= 0) return { ...result, skippedReason: 'max-sessions' };

  const candidates = pickAutoCloudCandidates(queue0, {
    cfg,
    L,
    assess,
    uncommitted,
    skip,
    now,
    max: freeSlots,
  });
  if (!candidates.length) return { ...result, skippedReason: 'no-candidates' };

  for (const cand of candidates) {
    const id = cand.o.id;
    const pkg = L.cloudPackage(cand.o, queue0, { text: cand.text, ownPath: cand.ownPath });
    if (pkg.length > CF.FIRE_TEXT_MAX) {
      result.lines.push(
        `CLOUD AUTO-SEND ${id}: skipped (package is ${pkg.length} chars, over ${CF.FIRE_TEXT_MAX}; will run locally).`,
      );
      continue;
    }
    let started;
    try {
      started = editQueue((queue) => {
        const s = L.cloudStart(queue, [id], { suitability: { [id]: cand.suitability }, force: false });
        if (s.error) return { error: s.error };
        return s;
      });
    } catch (e) {
      result.lines.push(`CLOUD AUTO-SEND ${id}: could not reserve (${e?.message ?? e}); stopping auto-send.`);
      break;
    }
    if (!started || started.error || !started.newOnes?.length) continue;

    logTime(id, 'cloud-start', 'cloud.send auto');
    let r;
    try {
      r = await fireRoutine({ url: own.fireUrl, token, text: pkg });
    } catch (e) {
      r = { ok: false, created: null, status: null, message: e?.message ?? String(e) };
    }

    if (r?.ok) {
      const execution = r.sessionId ?? r.sessionUrl ?? null;
      if (execution) {
        try {
          editQueue((queue) => void L.cloudStart(queue, [id], { execution, force: true }));
        } catch {
          // Best-effort execution recording: session already started.
        }
      }
      result.sent.push({ id, execution, sessionUrl: r.sessionUrl ?? null });
      const ref = r.sessionUrl ?? execution;
      result.lines.push(`CLOUD AUTO-SEND ${id}: started in the cloud${ref ? ` (${ref})` : ''}. ${cli} cloud check says when it has finished.`);
      continue;
    }

    if (r?.created === false) {
      editQueue((queue) => {
        L.cloudCancel(queue, id, { commits: 0 });
      });
      logTime(id, 'cloud-send-fallback', `HTTP ${r.status ?? '?'}`);
      result.fallback.push({ id, status: r.status ?? null, message: String(r.message ?? 'refused') });
      result.lines.push(
        `CLOUD AUTO-SEND ${id}: endpoint refused (HTTP ${r.status ?? '?'}: ${r.message ?? 'refused'}), falling back locally.`,
      );
      break;
    }

    // Unclear answer (5xx, timeout, network error, bad JSON): NEVER cancel and NEVER fall back locally!
    logTime(id, 'cloud-send-unclear', r?.status ? `HTTP ${r.status}` : 'unclear');
    result.unclear.push({ id, status: r?.status ?? null, message: String(r?.message ?? 'unclear response') });
    result.lines.push(
      `CLOUD AUTO-SEND ${id}: unclear response (${r?.status ? `HTTP ${r.status}: ` : ''}${r?.message ?? 'unknown'}), keeping cloud reservation (not falling back locally; check https://claude.ai/code or run ${cli} cloud cancel ${id}).`,
    );
    break;
  }

  return result;
}

module.exports = { DEFAULT_CLASSES, sendClassesOf, pickAutoCloudCandidates, autoCloudSend };
