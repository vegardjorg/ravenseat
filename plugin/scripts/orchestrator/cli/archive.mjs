// =============================================================
// cli/archive.mjs: `ravenseat archive [--dry-run] [--json]`, the archive pass of done tasks on request (QUEUE-ARCHIVE-2,
// acceptance criterion 1 of QUEUE-ARCHIVE-1). The rules are in lib/queueArchive.js (history.archiveDoneAfterDays).
//
//   ravenseat archive             one queue write (cli/context.mjs edit): the write runs the archive pass as every write
//                                 does (stamps the newly finished tasks, moves the due ones to this month's file in
//                                 queue-archive/, under the lock, in the same store transaction as queue.json), then
//                                 prints what moved and when the next pass moves something
//   ravenseat archive --dry-run   reads only: what a pass would move now, and the next date. Nothing is written, not
//                                 even the first-seen stamps
//   --json                        the same as one JSON object
//
// Why a command: every queue write already archives, but nobody could see why nothing moved (the N-day clock starts
// when the archive first sees a task finished, queue.terminal_since). This shows it and runs it now.
// Refused from a track's worktree (the write never archives there) and a no-op line when the setting is null.
// The push guard denies it to queue agents (it is not in lib/pushGuard.js AGENT_QUEUE_COMMANDS).
//
// Used by: queue.mjs. Tested in: lib/__tests__/queueArchive.test.ts.
// =============================================================

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { a, ARCHIVE_DAYS, CLI, FILE, FOLDER, die, edit, queueBranchId, read, require } from './context.mjs';

const QA = require('./lib/queueArchive.js');

/** Prints the result as text or JSON. */
function report({ dryRun, moved, next, newer = null }) {
  if (a.includes('--json')) {
    console.log(JSON.stringify({ ok: true, dryRun, days: ARCHIVE_DAYS, moved, next, ...(newer ? { newer } : {}) }));
    return;
  }
  if (newer) {
    console.log(`Archive would move nothing: ${newer}`);
    return;
  }
  const verb = dryRun ? 'would move' : 'moved';
  if (moved.length) console.log(`Archive ${verb} ${moved.length} task(s) to the archive (${QA.MONTHS_DIR}/): ${moved.join(', ')}`);
  else console.log(`Archive ${verb} nothing (history.archiveDoneAfterDays: ${ARCHIVE_DAYS}).`);
  console.log(`Next: ${QA.nextPassText(next, CLI)}`);
  if (dryRun && moved.length) console.log(`Run \`${CLI} archive\` to move them now.`);
}

export function cmdArchive() {
  const dryRun = a.includes('--dry-run') || a.includes('--dry');
  if (ARCHIVE_DAYS == null) {
    if (a.includes('--json')) console.log(JSON.stringify({ ok: true, dryRun, days: null, moved: [], next: { off: true } }));
    else console.log(`Archiving is off (history.archiveDoneAfterDays: none): nothing moves. ${CLI} settings set history.archiveDoneAfterDays 30 turns it on.`);
    return;
  }
  if (!fs.existsSync(FILE)) die(`No queue yet (${FILE}): nothing to archive.`);
  if (dryRun) {
    // A copy, stamped as the next write would stamp it: the real queue is not touched.
    const copy = JSON.parse(JSON.stringify(read()));
    const now = Date.now();
    QA.stamp(copy, now);
    const { newer } = QA.stats(FOLDER); // an archive a newer Ravenseat wrote: every pass is refused
    const moved = newer ? [] : QA.candidates(copy, { days: ARCHIVE_DAYS, now }).map((o) => String(o.id));
    report({ dryRun, moved, newer, next: QA.nextPass(copy, { days: ARCHIVE_DAYS, now }) });
    return;
  }
  if (queueBranchId() !== null) die(`${CLI} archive runs in the main tree only (a track's worktree never archives).`);
  let before = new Set();
  // The write itself runs the pass (cli/context.mjs write, keepArchiveConsistent); the queue object is the one it wrote.
  const queue = edit((q) => {
    before = new Set(QA.archivedIds(q));
    return q;
  });
  const moved = QA.archivedIds(queue).filter((id) => !before.has(id));
  report({ dryRun, moved, next: QA.nextPass(queue, { days: ARCHIVE_DAYS, now: Date.now() }) });
}

// Run directly (`node cli/archive.mjs archive ...`, the same argv shape as queue.mjs): the test uses this.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) cmdArchive();
