// =============================================================
// cli/relay.mjs: `ravenseat relay`, an owner decision for a track that is already running (RELAY-1).
//
//   ravenseat relay <id> "<owner chat line>" --by owner
//        prints the message for the orchestrator to send to the running track with SendMessage:
//        `Owner (mark <m>): <line>`, where <m> is the owner mark of the task's current mission (task and round,
//        lib/ownerMark.js). The tool computes the mark from the local key; the key is never printed. The owner's words
//        are recorded on the task (bonus and remarks, so a later round's mission carries them under its own mark) and
//        in the changelog (`ravenseat undo` takes it back).
//        Refused (exit 1, nothing written): without --by owner, from a track worktree, for a task that is not running,
//        for an empty line, a line over 2000 characters or a line with a mark in it, and when the mission has no
//        mark (injection.ownerMark off, or no key).
//
// Why: a track reads only text with its mission's mark as the owner's word, so a decision the orchestrator relayed
// in a plain message was rightly ignored. The marked route existed only between rounds (resume --answer --by owner).
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/ownerMark.test.ts.
// =============================================================

import { CLI, die, editLogged, L, lastEntry, positional, queueBranchId, require, val } from './context.mjs';
import { missionMark } from './tracks.mjs';

const OM = require('./lib/ownerMark.js');
const AT = require('./lib/logic/attempt.js');

export function cmdRelay() {
  const usage = `${CLI} relay <id> "<owner chat line>" --by owner`;
  const [id, ...words] = positional(1, ['--by']);
  if (!id) die(`relay: no task. Usage: ${usage}`);
  // Only the owner's own words: the CLI cannot see who typed the command, so --by owner is the caller's statement,
  // and the permission rules ask the owner for it (an override with --by owner always asks).
  if (String(val('--by') ?? '').trim() !== 'owner')
    die(
      `relay ${id}: refused: a relay carries the owner's own words, so it needs --by owner (${usage}). ` +
        'For your own note to the track, send it without a mark: the track reads it as the orchestrator\'s word.',
    );
  // A track never relays: its branch says who it is, whatever --by says.
  const inTrack = queueBranchId();
  if (inTrack) die(`relay ${id}: refused: run from a track worktree (${inTrack}); only the main session relays the owner's words.`);
  const line = words.join(' ');
  const lineError = OM.relayLineError(line);
  if (lineError) die(`relay ${id}: refused: ${lineError}. Usage: ${usage}`);

  const now = new Date().toISOString();
  const r = editLogged('relay', (queue) => {
    const o = (queue.tasks ?? []).find((x) => x.id === id);
    if (!o) die(`relay ${id}: refused: unknown task ${id}.`);
    if (o.status !== 'running')
      die(
        `relay ${id}: refused: the task is ${o.status}, not running, so no track is there to receive it. ` +
          `A decision for its next mission: ${CLI} edit ${id} --bonus "<line>".`,
      );
    const round = AT.current(o)?.round ?? 0;
    const mark = missionMark(o, round);
    if (!mark)
      die(
        `relay ${id}: refused: this mission has no owner mark (injection.ownerMark is off, or the data folder has no key), ` +
          'so the track could not tell the line from anyone else\'s.',
      );
    const bonusError = L.addToBonus(o, OM.relayRecord(line, round, now), now);
    if (bonusError) die(`relay ${id}: refused: ${bonusError}.`);
    return { round, message: OM.relayMessage(mark, line) };
  });

  console.log(
    `RELAY ${id} (round ${r.round}): recorded on the task (bonus and remarks${lastEntry ? `, changelog no. ${lastEntry.nr}` : ''}). ` +
      'Send the next line to the running track with SendMessage, exactly as it is:',
  );
  console.log(r.message);
}
