// =============================================================
// doorShow.js: the switch for door and blast radius (mergeDanger.show, friction review 22.11 Top 4).
//
// WHY: door and blast radius (MS-1, lib/mergeDanger.js) cost a few tokens per track report and per review. It is
//   display only and never stops work: it is what makes a one-way door visible. Always on since SETTINGS-CUT-B (the
//   mergeDanger.show switch is retired; doctor names a leftover value in one INFO line). The functions stay so the
//   callers (missions, reviewer prompt, receive, board, decide, PR body) need no change; a later clean-up can inline them.
//
//   on()                     always true
//   hideStored(queue)        the queue as it is
//   trimTemplate(text)       the mission template text without the door and blast radius sentence
//   OFF_TRACK, OFF_REVIEWER  the one line each agent got while the switch was off (no caller reaches them now)
//
// Pure: no files, no git.
// =============================================================
'use strict';

const OFF_TRACK = 'Door and blast radius are off in this project: leave the `Door:` and `Blast radius:` lines out of the report.';
const OFF_REVIEWER = 'Door and blast radius are off in this project: write no `Door:` or `Blast radius:` lines.';

// The sentence in docs/mission-template.md (Report section), with the whitespace before it. Lenient on line breaks, so
// a project copy that was rewrapped still matches; a copy without it is left as it is.
const SENTENCE = /[ \t]*\n?[ \t]*Also `Door: one-way` or `Door: two-way`[\s\S]{0,300}?never a guard\./;

/** Always on since SETTINGS-CUT-B (mergeDanger.show is a retired setting); kept so its callers stay as they are. */
function on() {
  return true;
}

/** The queue as it is: door and blast radius are always shown since SETTINGS-CUT-B. */
function hideStored(queue) {
  return queue;
}

function trimTemplate(text) {
  return String(text).replace(SENTENCE, '');
}

module.exports = { on, hideStored, trimTemplate, OFF_TRACK, OFF_REVIEWER };
