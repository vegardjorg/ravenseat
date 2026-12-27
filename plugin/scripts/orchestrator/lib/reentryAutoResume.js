'use strict';
// =============================================================
// reentryAutoResume.js: a re-entry conflict gets its fix round prepared by the pulse (REENTRY-AUTO-RESUME-1).
//
// Why (owner review 16.12): HF-FLOW-A gave a review task back from a park with a conflicting trial merge a REENTRY
// CONFLICT item (lib/reviewIdle.js reentryConflictItems) whose next step is `resume <id> --reason fix`. Running that
// resume from the pulse risks the strand bug HF-FLOW-B fixed: resume reserves a round, and a round no agent takes holds
// a slot. So, under autonomy.transitions safe or full:
//   - prepare: a REENTRY CONFLICT task with fix-round budget left (doneCheck.js fixCap routed by lib/errorRoute.js: the
//     conflict is code, so past the cap only errorRoute.hardCap or mode ask stops it), a free run
//     slot, no owner block and a conflict that is not hard gets `resume <id> --reason fix` from the pulse, once per
//     conflict (key reentry-fix:<id>:<tip at the check>, in auto-transitions.json), and one START REENTRY FIX item that
//     wakes the session with the round's prompt, or with the command that runs the round when resume printed one, or says
//     that the round is started when resume launched its builder itself (LAUNCHED), so no one starts it twice;
//   - expire: a round prepared here that no agent took (the NO AGENT facts: cli/tracks.mjs findWithoutAgent, prepared)
//     once its reservation passed attempts.reservationTtlMin (logic/attempt.js, default 30 min) gets
//     `attempt close <id> --outcome abandoned`, so the task is back to waiting with its REENTRY CONFLICT line (the key
//     stays used: the pulse never prepares the same conflict twice; the orchestrator resumes it by hand).
// Off, no budget, no slot or a hard conflict: nothing is done and the REENTRY CONFLICT line stays as it is.
// A hard conflict: more than MAX_FILES files, or a file that is protected (mergeGuard.js) or a hotspot (hotspots.js)
// and not in the task's owned_files or hotspot_patch (the fix agent could not change it without the owner).
//
// Pure except for what the caller injects (`run`, `write`). Used by: cli/pulseCheck.mjs autoReentryStep.
// Tested in: tests/orchestrator/lib/__tests__/reentryAutoResume.test.ts.
// =============================================================

const RI = require('./reviewIdle.js');
const AT = require('./logic/attempt.js');
const DC = require('./doneCheck.js');
const ER = require('./errorRoute.js');
const AU = require('./autonomy.js');

/** The state entry kind (auto-transitions.json) of a prepared re-entry fix round. */
const KIND = 'auto-reentry-fix';
/** More conflicting files than this is a hard conflict (the owner or the orchestrator looks first). */
const MAX_FILES = 8;
const OWNER_CODES = new Set(['track-question', 'owner-question']);

// KS-S35 (autonomi-RV2 gap L1): the shared open-block reader (logic/base.js openBlockOf) and key shape (autonomy.js
// keyOf), not copies of them.
const { openBlockOf: openBlock } = require('./logic/base.js');

/** The once-key of one re-entry conflict: the branch tip the check saw (else the record time). */
function keyOf(o) {
  const mc = o?.merge_conflict ?? {};
  return AU.keyOf(o?.id, mc.tip_sha ?? mc.at ?? 'unknown', 'reentry-fix');
}

/**
 * Why the conflict is hard (a reason), or null. `cfg` gives protectedPaths and hotspots.
 * @param {object} o the task
 * @param {{ protectedPaths?: string[], hotspots?: string[] }} [cfg]
 */
function hardReason(o, cfg = {}) {
  const files = (o?.merge_conflict?.files ?? []).map((f) => f?.file).filter(Boolean);
  if (!files.length) return 'the conflict names no file';
  if (files.length > MAX_FILES) return `${files.length} conflicting files (more than ${MAX_FILES})`;
  const G = require('./mergeGuard.js');
  const H = require('./hotspots.js');
  const { fileOverlap } = require('./logic/conflicts.js');
  const owned = [...(o.owned_files ?? []), ...(Array.isArray(o.hotspot_patch) ? o.hotspot_patch : [])].filter((x) => typeof x === 'string');
  const hot = H.hotspotsOf(cfg);
  for (const f of files) {
    if (owned.some((x) => fileOverlap(x, f))) continue;
    if (G.isProtected(f, Array.isArray(cfg.protectedPaths) ? cfg.protectedPaths : undefined)) return `${f} is a protected path the task does not own`;
    if (H.isHotspot(f, hot)) return `${f} is a hotspot the task does not own`;
  }
  return null;
}

/**
 * What to prepare this pulse. Pure. The tasks are the ones reviewIdle.js gives a REENTRY CONFLICT item (review, no
 * agent, not merge-held, no open attempt, not busy), minus the held ones.
 * @param {object} queue
 * @param {{ mode: string, memory: object[], busy?: Set<string>, heldIds?: Set<string>, slotsFree?: number,
 *   cfg?: object, now?: number }} facts
 * @returns {{ kind: 'prepare'|'skip'|'noop', taskId: string, key: string, headSha: string|null, reason?: string }[]}
 */
function decideReentry(queue, facts) {
  const { mode = 'off', memory = [], busy = new Set(), heldIds = new Set(), cfg = {}, now = Date.now() } = facts ?? {};
  if (!AU.MODES.includes(mode) || mode === 'off') return [];
  let slots = Number(facts?.slotsFree ?? 0);
  const ids = RI.reentryConflictItems(queue, { now, busy })
    .map((l) => /^REENTRY CONFLICT (\S+?):/.exec(l)?.[1])
    .filter((id) => id && !heldIds.has(id));
  const out = [];
  for (const id of ids) {
    const o = (queue?.tasks ?? []).find((x) => x.id === id);
    if (!o) continue;
    const key = keyOf(o);
    const headSha = o.merge_conflict?.tip_sha ?? null;
    const base = { taskId: id, key, headSha };
    if ((memory ?? []).some((e) => e?.idempotency_key === key)) {
      out.push({ ...base, kind: 'noop', reason: 'prepared once already for this conflict' });
      continue;
    }
    const block = openBlock(o);
    if (block && OWNER_CODES.has(block.code)) {
      out.push({ ...base, kind: 'skip', reason: `waits on the owner (${block.code})` });
      continue;
    }
    const hard = hardReason(o, cfg);
    if (hard) {
      out.push({ ...base, kind: 'skip', reason: `hard conflict: ${hard}` });
      continue;
    }
    // ERR-ROUTE-1 (lib/errorRoute.js): the conflict is code, so past the cap the round goes on (errorRoute.mode auto)
    // up to errorRoute.hardCap; an architecture or security-design cause on the task waits for the owner.
    // ERR-ROUTE-MC-1: the same causes `resume <id> --reason fix` computes (ER.resumeCauses adds the open merge conflict),
    // so the pulse never prepares a round that resume then routes to the owner (exit 8).
    // Without `fixed` (ASK-LESS-1: findings their own reviewer names as fixed): it only turns a skip into a carried round,
    // and the pulse leaves a carried round to the orchestrator too (below), so reading the reports here would change nothing.
    const cap = DC.fixCap(o, queue, cfg, { causes: ER.resumeCauses(o) });
    // FIXCAP-ONCE-1: a yes carried over from an earlier round is the owner's too, so the pulse leaves that round as well.
    if (!cap.allowed || cap.byOwner || cap.carried) {
      const why = cap.carried
        ? `the owner answered ${cap.questionId} already, so no answer is missing: resume ${id} --reason fix starts the round`
        : !cap.reached
          ? `a cause needs the owner first (${(cap.classes ?? []).join(', ')})`
          : cap.reason === 'hard-cap'
            ? `no fix-round budget left (${cap.used} of the hard ceiling ${cap.hardCap})`
            : `no fix-round budget left (${cap.used} of ${cap.max})`;
      out.push({ ...base, kind: 'skip', reason: why });
      continue;
    }
    if (!(slots > 0)) {
      out.push({ ...base, kind: 'skip', reason: 'no free run slot' });
      continue;
    }
    slots -= 1;
    out.push({ ...base, kind: 'prepare' });
  }
  return out;
}

/**
 * The prepared rounds to give back. Pure. An entry of KIND with status done whose task's current attempt is still the
 * one reserved for it, that the NO AGENT facts list as a prepared round no agent took, and whose reservation is past
 * `ttlMin`.
 * @param {object} queue
 * @param {{ memory: object[], noAgent: { id: string, prepared?: boolean }[], ttlMin: number, now?: number }} facts
 * @returns {{ taskId: string, key: string, attempt: string }[]}
 */
function expireReentry(queue, facts) {
  const { memory = [], noAgent = [], ttlMin, now = Date.now() } = facts ?? {};
  const untaken = new Set((noAgent ?? []).filter((x) => x?.prepared).map((x) => x.id));
  const out = [];
  for (const e of memory ?? []) {
    if (e?.kind !== KIND || e.status !== 'done' || !e.attempt) continue;
    const o = (queue?.tasks ?? []).find((x) => x.id === e.task_id);
    const cur = AT.current(o);
    if (!o || !cur || cur.id !== e.attempt || cur.state !== 'reserved') continue;
    if (!untaken.has(o.id)) continue;
    if (!AT.isExpired(cur, { now, ttlMin })) continue;
    out.push({ taskId: o.id, key: e.idempotency_key, attempt: cur.id });
  }
  return out;
}

/** The prompt path from resume's output (`RESUME <track> (fix): prompt <file>`), or null. Pure. */
function promptOf(out) {
  const m = /^RESUME \S+ \(fix\): prompt (.+?)(?:\s{2}WARNING:.*)?$/m.exec(String(out ?? ''));
  return m ? m[1].trim() : null;
}

/**
 * The command that runs the round, from resume's output, or null: a host that cannot leave a run behind gets one on a line
 * of its own (AGY-FOREGROUND-1, lib/clientLaunch.js commandLines), and the pulse prints nothing else of that output. Pure.
 */
function commandOf(out, id) {
  const lines = String(out ?? '').split(/\r?\n/).map((l) => /^ {2}(\S.* start (\S+) --run a\d+)$/.exec(l));
  return lines.find((m) => m?.[2] === id)?.[1] ?? null;
}

/** Did resume launch the round's builder itself (lib/trackLauncher.js launchedLine, for `<id>` or `<id>-r<N>`)? Pure. */
function launchedIn(out, id) {
  return [...String(out ?? '').matchAll(/^LAUNCHED (\S+)/gm)].some((m) => m[1].replace(/-r\d+$/, '') === id || m[1] === id);
}

/**
 * The step: expire, then prepare. `d` is injected: { mode, memory, write(entries), read() -> entries|null (optional),
 * run(args) -> { code, out },
 * attemptOf(id) -> attempt|null (after the resume), noAgent() -> list, ttlMin, slotsFree, busy, heldIds, cfg, now, cli,
 * scratchArgs }. Each key is written before its command runs (AU.attemptOnce), so a key acts once.
 * @returns {{ items: string[], lines: string[], decisions: object[], changed: boolean, entries: object[] }}
 */
function runStep(queue, d) {
  const cli = d.cli ?? 'ravenseat';
  const mode = d.mode ?? 'off';
  const now = d.now ?? Date.now();
  const items = [];
  const lines = [];
  const decisions = [];
  let state = Array.isArray(d.memory) ? d.memory : [];
  let changed = false;
  if (!AU.MODES.includes(mode) || mode === 'off') return { items, lines, decisions, changed, entries: state };

  const ours = state.filter((e) => e?.kind === KIND && e.status === 'done' && e.attempt);
  const expire = ours.length ? expireReentry(queue, { memory: state, noAgent: d.noAgent ? d.noAgent() : [], ttlMin: d.ttlMin, now }) : [];
  for (const x of expire) {
    const r = d.run(['attempt', 'close', x.taskId, '--outcome', 'abandoned']);
    const ok = r?.code === 0;
    const entry = state.find((e) => e?.idempotency_key === x.key);
    state = AU.withEntry(state, { ...entry, status: ok ? 'expired' : 'expire-failed', ended_at: new Date(now).toISOString() });
    d.write(state);
    changed = changed || ok;
    decisions.push({ task: x.taskId, head: entry?.head_sha ?? null, kind: 'expire', outcome: ok ? 'round given back' : `close failed (exit ${r?.code})` });
    lines.push(
      ok
        ? `REENTRY ROUND EXPIRED ${x.taskId}: no agent took the prepared fix round (attempt ${x.attempt}) within ${d.ttlMin} min; closed it (abandoned), so the task waits again with its REENTRY CONFLICT line (${cli} resume ${x.taskId} --reason fix by hand).`
        : `REENTRY ROUND EXPIRED ${x.taskId}: ${cli} attempt close ${x.taskId} --outcome abandoned failed (exit ${r?.code}); the reservation stays (its TTL frees the slot).`,
    );
  }

  const plan = decideReentry(queue, { mode, memory: state, busy: d.busy, heldIds: d.heldIds, slotsFree: d.slotsFree, cfg: d.cfg, now });
  for (const act of plan) {
    if (act.kind !== 'prepare') {
      decisions.push({ task: act.taskId, head: act.headSha, kind: act.kind, reason: act.reason });
      continue;
    }
    let out = '';
    let code = 1;
    const entry = { ...AU.entryFor({ kind: 'reentry', key: act.key, taskId: act.taskId, headSha: act.headSha }, { now }), kind: KIND };
    const res = AU.attemptOnce(
      state,
      entry,
      () => {
        // AUD-B6-2: always a new agent, so the round has a reservation (attempt, expiry) and a prompt line; a warm
        // deliverer would give a continue round with neither.
        const r = d.run(['resume', act.taskId, '--reason', 'fix', '--new-agent', ...(d.scratchArgs ?? [])]);
        code = Number.isInteger(r?.code) ? r.code : 1;
        out = String(r?.out ?? '');
        if (code !== 0) return { status: 'failed', error: out.split(/\r?\n/).filter(Boolean).at(-1)?.slice(0, 300) || `exit ${code}` };
        const at = d.attemptOf ? d.attemptOf(act.taskId) : null;
        return { status: 'done', attempt: at?.state === 'reserved' ? at.id : null, round: at?.round ?? null };
      },
      (s) => d.write(s),
      // autonomi-RV12: the second write reads the state again when the caller gives `read`, so an entry another step
      // wrote while the resume ran is kept (AU.attemptOnce falls back to the in-memory state on null).
      typeof d.read === 'function' ? () => d.read() : null,
    );
    state = res.entries;
    changed = changed || res.ok;
    decisions.push({ task: act.taskId, head: act.headSha, kind: 'prepare', outcome: res.ok ? 'round prepared' : `failed: ${res.error ?? `exit ${code}`}` });
    if (res.ok) {
      const prompt = promptOf(out);
      const command = commandOf(out, act.taskId);
      const from = `START REENTRY FIX ${act.taskId}: back from a park with a conflict;`;
      const what = `${from} the fix round is prepared (autonomy.transitions ${mode})`;
      const back = `Not taken within ${d.ttlMin} min, it goes back to waiting.`;
      items.push(
        launchedIn(out, act.taskId)
          ? `${from} resume started the fix round itself (autonomy.transitions ${mode}). Nothing to start.`
          : command
            ? `${what}. ${back} Start it as its own background command, then end your turn: ${command}`
            : `${what}, start its agent with the prompt ${prompt ?? `in its scratchpad (${cli} fill --only-rounds prints the line)`}. ${back}`,
      );
    } else {
      lines.push(`AUTO REENTRY ${act.taskId}: ${cli} resume ${act.taskId} --reason fix failed (exit ${code}): ${res.error ?? ''}; not tried again for this conflict, its REENTRY CONFLICT line stays.`);
    }
  }
  return { items, lines, decisions, changed, entries: state };
}

module.exports = { KIND, MAX_FILES, keyOf, hardReason, decideReentry, expireReentry, promptOf, commandOf, runStep };
