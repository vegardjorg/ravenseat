// =============================================================
// clients/hookSurface.js: the client whose hook entry scripts and status line this plugin ships (form C in
// plans/host-neutral-2026-12.md section 0). The hook libraries (form P: lib/contextGuard.js, lib/trackGuard.js,
// lib/approvalWait.js, lib/toolTrouble.js, lib/readFirstReminder.js, lib/eventRows.js sessionReading,
// lib/awayMode.js reassess, lib/userHookPowers.js decideWithGuard, lib/rateLimits.js, lib/usageLimit.js) default to it. A hook that passes no adapter then
// reads its own payload and transcript in its own format, whatever host the orchestrator runs (RAVENSEAT_HOST or a
// takeover). A Codex or Antigravity bridge passes its own adapter.
//
// This is not the host (lib/hostSession.js): the host is the orchestrator's own session, and a hook payload belongs to
// the client that fired the hook. HN-10 fix round 2 (review M1). Lives in lib/clients/, where the HN-0 lint rule
// (eslint-rules/client-for-host.mjs) allows clientFor() without an id. The same rule lets only the hook libraries above
// (its HOOK_LIBRARIES) use hookClient(): a new one is added there.
// =============================================================
'use strict';

/**
 * The adapter of the client whose hooks this plugin registers: the same one the hook entry scripts read their payload
 * with (clientFor() without an id, the registry's default). Never null.
 * @returns {object}
 */
function hookClient() {
  return require('./index.js').clientFor();
}

module.exports = { hookClient };
