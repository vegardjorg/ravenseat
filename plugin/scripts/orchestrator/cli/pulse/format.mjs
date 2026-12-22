// =============================================================
// cli/pulse/format.mjs: the pulse's text (SPLIT-PULSE-1): the exit codes and the lines built from facts already read,
// with no read or write of their own (HELD, GONE, the not-a-delivery words, FOR THE OWNER, the held filter).
//
// Why a module: cli/pulseCheck.mjs mixed reading state, changing it (autonomy) and printing; its parts live in
// cli/pulse/*.mjs (collect: read only, act: every write, format: text), as cli/merge/ and cli/gates/ did. Moved as it
// was: same lines, same order of checks.
//
// Used by: cli/pulseCheck.mjs, cli/pulse/collect.mjs, cli/pulse/act.mjs.
// =============================================================

import { CLI, L, require } from '../context.mjs';

const AT = require('./lib/logic/attempt.js');

/** The exit code when something needs the orchestrator (0-7, 10-12 and 75 are taken; see the usage in queue.mjs). */
export const EXIT_ACTION = 13;
/** The exit code of a usage error. */
export const EXIT_USAGE = 2;

/**
 * PULSE-HOLD-1: the items without the ones that name a held task. An item names its task in its head, the words before
 * the first ": " (`RECEIVE <id>`, `STUCK <state> <id>`, `SILENT <id>` ...). Returns { items, hidden }.
 */
export function withoutHeld(items, heldIds) {
  if (!heldIds || !heldIds.size) return { items, hidden: [] };
  const kept = [];
  const hidden = [];
  for (const line of items) {
    // Hotfix 13.12 (P1-8b): a head can list ids with commas (`HUNG A, B:`).
    const head = String(line).split(': ')[0].split(/[\s,]+/);
    if (head.some((w) => heldIds.has(w))) hidden.push(line);
    else kept.push(line);
  }
  return { items: kept, hidden };
}

/** The one HELD display line for the held tasks ([{ id, reason }]), or null. */
export function heldLine(held) {
  if (!held || !held.length) return null;
  const cut = (s) => (s.length > 80 ? `${s.slice(0, 77)}...` : s);
  return `HELD: ${held.map((h) => `${h.id} (${cut(h.reason)})`).join(', ')}. Not reported until ${CLI} pulse-check --unhold <id>.`;
}

/** The words for a report that is not a delivery (notDeliveredReports). */
export function notDeliveryText(r) {
  return (
    `its track-result.md is not a delivery (first line "${r.first}"${r.status ? `, status=${r.status}` : ''}; a delivery ` +
    'starts with RESULT status=DONE or PARTIAL), so no RECEIVE line comes and it holds its slot and files'
  );
}

/** The next step for such a track: read the report, then receive it as written or start a new round. */
export function notDeliveryNext(id, r) {
  return (
    `read ${r.path ?? 'its track-result.md'}; if the track has ended, ${CLI} receive ${id} (it reads the report as written), ` +
    `else ${CLI} resume ${id} --reason context (or ${CLI} set ${id} waiting)`
  );
}

/**
 * AUD-B5-1: the GONE lines, without a track that waits in the gate queue or that the sweep acted on this pulse (its
 * FIXED line says what was done), so one task never prints both GONE and FIXED.
 */
export function goneLines(goneList, { waiting = new Set(), drop = new Set(), badReports = null } = {}) {
  return (goneList ?? [])
    .filter((x) => !waiting.has(x.id) && !drop.has(x.id))
    .map((x) => {
      const base = AT.goneLine(x.id, x, CLI, L.ageText);
      const bad = badReports?.get?.(x.id);
      return bad ? `${base} (${notDeliveryText(bad)}; ${notDeliveryNext(x.id, bad)})` : base;
    });
}

/**
 * AUD-B5-1: the silent tracks whose SILENT (and GONE) line the sweep replaced: those waiting in the gate queue and those
 * it acted on with success (SW.act's `acted`). A planned resume that failed stays visible.
 */
export function sweepDrop(waitingIds, acted) {
  return new Set([...(waitingIds ?? []), ...(acted ?? []).filter((a) => a?.state === 'silent' && a.task).map((a) => a.task)]);
}

/**
 * What waits on the owner, as counts for the morning: open questions, and finished cloud tracks that are collected
 * only on the owner's yes (cloud.collect ask).
 */
export function ownerLine(queue, cloudOwner) {
  const resolved = new Set(queue.resolved ?? []);
  const open = Object.keys(queue.question ?? {}).filter((id) => !resolved.has(id));
  const parts = [];
  if (open.length) parts.push(`${open.length} open question(s)`);
  if (cloudOwner.length) parts.push(`${cloudOwner.length} finished cloud track(s) to collect on your yes (${cloudOwner.join(', ')})`);
  return parts.length ? `FOR THE OWNER: ${parts.join(', ')}. Next (in the morning): ${CLI} decide` : null;
}
