// =============================================================
// approval/setup.js: the approvals.ask setting, the permission modes, and the Permission prompts groups in force
// (queueWorkOn). Reads no file: the push guard (queueWorkInForce) hands in permissions-managed.json, read.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

/** The permission modes where a hook's "ask" does not reach a person: the guard denies instead, with the way out. */
const DENY_MODES = Object.freeze(['dontAsk', 'bypassPermissions']);

/** The setting: ask only when approvals.ask is exactly true; post (outbound-github asks) is always true today. */
function setupOf(cfg) {
  return { ask: cfg?.approvals?.ask === true, post: true };
}

/**
 * PERM-12: the Permission prompts groups in force (permissions.enabled and the group exactly true, permissionSync
 * switchesFor), as `{ queueWork, queueRead }`, or false when none. `record` (EX-S18, the parsed
 * permissions-managed.json, or null) adds every group whose allow rules Ravenseat wrote and has not removed: a hand
 * edit that turns a switch off without a sync leaves those rules in .claude/settings.local.json, so the override must
 * still ask (writtenGroupsOf).
 */
function queueWorkOn(cfg, queue, record = null) {
  const s = require('../permissionSync.js').switchesFor(cfg, queue);
  const on = s.enabled === true;
  const written = writtenGroupsOf(record);
  const groups = {
    queueWork: (on && s.queueWork === true) || written.queueWork,
    queueRead: (on && s.queueRead === true) || written.queueRead,
  };
  return groups.queueWork || groups.queueRead ? groups : false;
}

/**
 * The groups whose allow rules a permissions-managed.json record still lists ({ queueWork, queueRead }, each a boolean):
 * a rule of the group's own list (lib/permissionRules.js rulesFor with only that group on) in the record's allow. A
 * record that is not an object, or has no allow list, gives neither. Pure.
 */
function writtenGroupsOf(record) {
  const allow = record && typeof record === 'object' && Array.isArray(record.allow) ? record.allow.filter((x) => typeof x === 'string') : [];
  if (!allow.length) return { queueWork: false, queueRead: false };
  const has = new Set(allow);
  const of = (g) => require('../permissionRules.js').rulesFor({ switches: { enabled: true, [g]: true } }).allow.some((r) => has.has(r));
  return { queueWork: of('queueWork'), queueRead: of('queueRead') };
}

/** overrideFinding's queueWork option as groups, or null: true counts as both (fail closed), an object per exact field. */
function groupsOf(v) {
  if (v === true) return { queueWork: true, queueRead: true };
  if (!v || typeof v !== 'object') return null;
  const g = { queueWork: v.queueWork === true, queueRead: v.queueRead === true };
  return g.queueWork || g.queueRead ? g : null;
}

module.exports = {
  DENY_MODES,
  setupOf,
  queueWorkOn,
  writtenGroupsOf,
  groupsOf,
};
