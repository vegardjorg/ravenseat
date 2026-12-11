// =============================================================
// lib/sharedProtocol.js: the review copy of a track prompt without its shared protocol (PERF, 11.12).
// The shared protocol (make-mission.mjs, from docs/mission-template.md) is about 4,000 tokens of rules for the track.
// Reviewers do not follow it, and its numbered points are not the mission's (reviewer-gap and the helper condition
// minMissionItems read mission.md), so `ravenseat receive` writes mission.md without it.
// Test: lib/__tests__/sharedProtocol.test.ts.
// =============================================================
'use strict';

/** The prompt without the section from "## SHARED PROTOCOL" to the next "## TRACK" heading; unchanged without both. */
function stripSharedProtocol(text, id) {
  const lines = String(text).split('\n');
  const from = lines.findIndex((l) => /^## SHARED PROTOCOL\b/.test(l));
  if (from < 0) return text;
  const rel = lines.slice(from + 1).findIndex((l) => /^## TRACK\b/.test(l));
  if (rel < 0) return text;
  const note = `(The shared track protocol is left out of this review copy; prompt-${id}.md in the scratchpad has it.)`;
  return [...lines.slice(0, from), note, '', ...lines.slice(from + 1 + rel)].join('\n');
}

module.exports = { stripSharedProtocol };
