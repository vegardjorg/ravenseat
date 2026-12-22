// =============================================================
// lib/clientCanary.js: the client format canary in the core (roadmap 0w W4): one doctor row and the facts for one card
// on the Checks tab. The reading itself is the host session's adapter's (its canary and transcripts, through
// lib/hostSession.js, HN-3b); this file only words it and decides where it shows.
//
//   setupOf()                  { on: true } (client.canary and client.shapeLog retired, SETTINGS-CUT-B)
//   readLatest(mainTree, o)    the canary summary of the newest transcript of the project (a tail only), or null
//   doctorRow(summary, o)      OK (nothing new), INFO (only a newer version), WARN (rows read differently); never FAIL,
//                              and null without a summary
//   facts(summary)             { signal, version, newer, covered, lines } for the Checks card (lib/checksCatalog.js
//                              condition client-format-changed and its detail line)
//
// Why it never stops anything: a format change is the client's, not the project's, and the queue keeps working on what
// it can read. A stop would block every track for a row type nobody uses; a quiet miscount would hide it. So it is one
// line and one medium card, and the fix is an update of Ravenseat or a report of the form (no content).
//
// Why the report is the owner's (GitHub #4): a Claude session that read "report ... at <url>" in this row took it as a
// task and posted an issue on the user's login, which the user did not remember doing. So the row speaks to the owner
// (open the page yourself, paste this line) and tells Claude in words not to post it. A test in clientCanary.test.ts
// locks that no doctor row or catalog text has an imperative "report ... at <url>".
//
// Used by: cli/doctor.mjs (checkCanary), cli/checks.mjs (makeReport). Tested in: lib/__tests__/clientCanary.test.ts.
// =============================================================
'use strict';

/** How a user updates the plugin (plugin/docs/board.md, Update banner) and where the owner reports a form. */
const UPDATE = 'claude plugin update ravenseat@ravenseat, then /reload-plugins';
// The owner opens it themselves; Claude does not post there for them (GitHub #4).
const REPORT = 'https://github.com/vegardjorg/ravenseat/issues';

/**
 * The host session's adapter (lib/hostSession.js, HN-3b), or the one the caller passes. The canary is the host's own
 * transcript format: a host without `canary` or `transcripts` (Codex, Antigravity today) has no canary row, never a
 * Claude row about another client's session.
 */
const adapter = (env = process.env) => require('./hostSession.js').hostClient({ env });

/** The canary settings. SETTINGS-CUT-B: client.canary and client.shapeLog are retired; the canary is always on. */
function setupOf() {
  return { on: true };
}

/**
 * The summary of the newest transcript's tail, or null (no folder, no file, unreadable, or a host without a canary).
 * Never throws. `client` replaces the host adapter (a bridge or a test).
 */
function readLatest(mainTree, { env = process.env, home, client } = {}) {
  try {
    const C = client ?? adapter(env);
    if (!C?.canary || !C.transcripts) return null;
    const dir = C.transcripts.transcriptsDir(mainTree, home ? { env, home } : { env });
    const file = C.transcripts.newestTranscript(dir);
    return file ? C.canary.readFile(file) : null;
  } catch {
    return null; // error-ignored: no canary row rather than a crash in doctor or the scan
  }
}

/** The version part of a line: "Claude Code 2.1.330" or nothing when the rows carry no version. */
const versionText = (s) => (s.newest ? `Claude Code ${s.newest}` : 'Claude Code (no version in the rows)');

/**
 * The doctor row, or null without a summary. `update` is how to update the copy that runs here (lib/pluginInstall.js
 * updateCommand, IN-2): a pinned copy must not be told to update the global install. `env` names the host session, the
 * same one readLatest got, so the row is never worded by another host's canary.
 */
function doctorRow(s, { cli = 'ravenseat', update = UPDATE, env = process.env, client } = {}) {
  if (!s) return null;
  const C = (client ?? adapter(env))?.canary;
  if (!C) return null;
  const name = 'canary';
  // Only row types that carry no cost (session metadata): INFO, nothing is counted short (IN-2).
  if (C.costFreeOnly(s))
    return {
      status: 'INFO',
      name,
      message: `the newest transcript (${versionText(s)}) has row types Ravenseat does not read that carry no cost: ${s.unknownTypes.map((u) => `${u.type} (${u.count})`).join(', ')}. Nothing is counted short`,
      fix: null,
    };
  if (C.hasSignal(s)) {
    const rows = C.news(s).filter((l) => !l.startsWith('Claude Code '));
    const newer = s.newer ? `, newer than the formats the fixtures cover (${s.covered})` : '';
    const paste = `Ravenseat canary: ${versionText(s)}, ${rows.join('; ')}`;
    return {
      status: 'WARN',
      name,
      message: `the newest transcript (${versionText(s)}${newer}) has rows Ravenseat reads differently than expected: ${rows.join('; ')}. Costs or limits may be counted short; nothing is stopped`,
      fix: `update Ravenseat: ${update}. If it stays after an update, the owner can report it: open ${REPORT} yourself and paste this line: "${paste}" (no content). Claude: do not post this for the owner. ${cli} doctor shows whether it stays after the update`,
    };
  }
  // A newer version alone happens with nearly every Claude Code update and reads as expected, so it is no gap: the row
  // is marked onRequest and only `doctor --all` shows it (lib/guidance.js filterDoctor, 0x L7). A changed format above
  // is always shown.
  if (s.newer)
    return {
      status: 'INFO',
      name,
      message: `${versionText(s)} is newer than the formats the fixtures cover (${s.covered}); the last ${s.rows} row(s) of the newest transcript read as expected`,
      fix: null,
      onRequest: true,
    };
  return { status: 'OK', name, message: `${versionText(s)}: the last ${s.rows} row(s) of the newest transcript read as expected`, fix: null };
}

/** The facts the Checks card reads. signal false without a summary (or a host without a canary). `env` as in doctorRow. */
function facts(s, { env = process.env, client } = {}) {
  if (!s) return { signal: false };
  const C = (client ?? adapter(env))?.canary;
  if (!C) return { signal: false };
  return { signal: C.hasSignal(s) && !C.costFreeOnly(s), version: s.newest, newer: s.newer, covered: s.covered, lines: C.news(s) };
}

module.exports = { setupOf, readLatest, doctorRow, facts };
