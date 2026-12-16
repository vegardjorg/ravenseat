// =============================================================
// lib/sharedProtocol.js: the review copy of a track prompt without its shared protocol (PERF, 11.12).
// The shared protocol (make-mission.mjs, from docs/mission-template.md) is about 4,000 tokens of rules for the track.
// Reviewers do not follow it, and its numbered points are not the mission's (reviewer-gap and the helper condition
// minMissionItems read mission.md), so `ravenseat receive` writes mission.md without it.
// Test: lib/__tests__/sharedProtocol.test.ts.
// =============================================================
'use strict';

/**
 * The prompt without its "## SHARED PROTOCOL" sections; unchanged without a "## TRACK" heading after the first one.
 * A section ends at the next "# " title, "## TRACK" or "## SHARED PROTOCOL" heading (cicd-RV18): the prompt puts the
 * common part first, then the "# TRACK" title and the read-first list, then the part for the class, then "## TRACK", so
 * the title and the read-first list between the two parts stay in the review copy. One note line names where it is.
 */
function stripSharedProtocol(text, id) {
  const lines = String(text).split('\n');
  const isProtocol = (l) => /^## SHARED PROTOCOL\b/.test(l);
  const from = lines.findIndex(isProtocol);
  if (from < 0) return text;
  if (!lines.slice(from + 1).some((l) => /^## TRACK\b/.test(l))) return text;
  const ends = (l) => /^# /.test(l) || /^## TRACK\b/.test(l) || isProtocol(l);
  const note = `(The shared track protocol is left out of this review copy; prompt-${id}.md in the scratchpad has it.)`;
  const out = [];
  let noted = false;
  for (let i = 0; i < lines.length; i++) {
    if (!isProtocol(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    if (!noted) out.push(note, '');
    noted = true;
    while (i + 1 < lines.length && !ends(lines[i + 1])) i++;
  }
  return out.join('\n');
}

module.exports = { stripSharedProtocol };
