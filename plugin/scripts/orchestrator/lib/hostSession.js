// =============================================================
// lib/hostSession.js: the adapter of the running orchestrator's own session (form H in plans/host-neutral-2026-12.md,
// HN-3b). The readers of the host's own session (cli/ask.mjs, cli/doctor.mjs, lib/askBundle.js, lib/compactRestore.js,
// lib/sessionLogSize.js, lib/doctorSummary.js, lib/approval/transcript.js, lib/clientCanary.js) ask this instead of
// clientFor() without an id: with RAVENSEAT_HOST=codex (or a takeover that recorded codex) they read through the codex
// adapter, and with no host recorded they read through the default client exactly as before.
//
// Why clientFor(currentHost()) and not host(currentHost()): these are readers. host() throws for a client without
// `host: true`, so a reader would crash instead of saying "not measured". A reader only reads the host's own session, and
// a part the adapter lacks (Codex and Antigravity have no transcripts or entries yet) gives null: the caller then shows
// nothing (or "not measured") instead of reading Claude data. Starting agents still goes through host() and keeps its
// refusal (lib/clients/index.js sameTurnLines, runsAsAgent).
//
//   hostClient(opts)       the adapter of currentHost(opts), or null for an unknown id. Never throws.
//   hostPart(name, opts)   one part of it (transcripts, entries, hooks, canary), or null when the adapter has none.
//
// opts are currentHost's ({ env, cursor, folder }), so a test needs no data folder. Tested in
// tests/orchestrator/lib/__tests__/hostSession.test.ts.
// =============================================================
'use strict';

/**
 * The adapter of the running orchestrator (currentHost()), or null when the recorded or given id names no client.
 * @param {{ env?: object, cursor?: object|null, folder?: string }} [opts]
 * @returns {object|null}
 */
function hostClient(opts) {
  try {
    const C = require('./clients/index.js');
    return C.clientFor(C.currentHost(opts));
  } catch {
    return null; // error-ignored: an unknown host id reads nothing, never another client's format
  }
}

/**
 * One part of the host adapter (transcripts, entries, hooks, canary), or null when the host has none (the caller says
 * "not measured" or shows nothing). Never throws.
 * @param {string} name
 * @param {{ env?: object, cursor?: object|null, folder?: string }} [opts]
 * @returns {object|null}
 */
function hostPart(name, opts) {
  const a = hostClient(opts);
  if (!a) return null;
  try {
    const part = a[name];
    return part && typeof part === 'object' ? part : null;
  } catch {
    return null; // error-ignored: a part that cannot load is a part the host does not have
  }
}

module.exports = { hostClient, hostPart };
