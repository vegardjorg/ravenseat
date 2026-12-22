// =============================================================
// cli/relay.mjs: `ravenseat relay`, an owner decision for a track that is already running (RELAY-1).
//
//   ravenseat relay <id> "<owner chat line>" --by owner
//        prints the message for the orchestrator to send to the running track with the host's message tool
//        (lib/clients/index.js relayWord: SendMessage for Claude Code, HN-4):
//        `Owner (mark <m>): <line>`, where <m> is the owner mark of the task's current mission (task and round,
//        lib/ownerMark.js). The tool computes the mark from the local key; the key is never printed. The owner's words
//        are recorded on the task (bonus and remarks, so a later round's mission carries them under its own mark) and
//        in the changelog (`ravenseat undo` takes it back).
//        Every word after the id is the line, words that start with `--` too, except the `--by <who>` pair.
//        Refused (exit 1, nothing written): without --by owner, from a track worktree, for a task that is not running
//        (a fix round in continue mode, still in review, counts as running), for a cloud task, for an empty line, a line over 2000 characters or a line with a mark in it, and when the mission has no
//        mark (injection.ownerMark off, or no key).
//
// Why: a track reads only text with its mission's mark as the owner's word, so a decision the orchestrator relayed
// in a plain message was rightly ignored. The marked route existed only between rounds (resume --answer --by owner).
//
// Used by: queue.mjs (dispatch).
// Tested in: lib/__tests__/ownerMark.test.ts.
// =============================================================

import { a, CLI, die, editLogged, L, lastEntry, queueBranchId, require, val } from './context.mjs';
import { missionMark } from './tracks.mjs';

const OM = require('./lib/ownerMark.js');
const AT = require('./lib/logic/attempt.js');

export function cmdRelay() {
  const usage = `${CLI} relay <id> "<owner chat line>" --by owner`;
  // Every word after the id is the owner's line, words that start with `--` too (fix round 1, L1), except `--by <who>`.
  const { id, line } = OM.relayArgs(a.slice(1));
  if (!id) die(`relay: no task. Usage: ${usage}`);
  // Only the owner's own words: the CLI cannot see who typed the command, so --by owner is the caller's statement,
  // and the permission rules ask the owner for it (an override with --by owner always asks).
  if (String(val('--by') ?? '').trim() !== 'owner')
    die(
      `relay ${id}: refused: a relay carries the owner's own words, so it needs --by owner (${usage}). ` +
        "From chat: --by owner with the owner's chat line in --owner-said passes it (no board or terminal step). " +
        'For your own note to the track, send it without a mark: the track reads it as the orchestrator\'s word.',
    );
  // A track never relays: its branch says who it is, whatever --by says.
  const inTrack = queueBranchId();
  if (inTrack) die(`relay ${id}: refused: run from a track worktree (${inTrack}); only the main session relays the owner's words.`);
  const lineError = OM.relayLineError(line);
  if (lineError) die(`relay ${id}: refused: ${lineError}. Usage: ${usage}`);

  const now = new Date().toISOString();
  const r = editLogged('relay', (queue) => {
    const o = (queue.tasks ?? []).find((x) => x.id === id);
    // Running, or a fix round in continue mode (still review); never a cloud task (lib/ownerMark.js relayRefusal).
    const refusal = OM.relayRefusal(o);
    if (refusal)
      die(`relay ${id}: refused: ${refusal}.${o && !o.cloud ? ` A decision for its next mission: ${CLI} edit ${id} --bonus "<line>".` : ''}`);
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
      `Send the next line to the running track with ${require('./lib/clients/index.js').relayWord()}, exactly as it is:`,
  );
  console.log(r.message);
}
