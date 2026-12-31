// =============================================================
// cli/backupRestore.mjs: `ravenseat backup restore`, a backup brought back into this project (lib/backupRestore.js).
//
//   ravenseat backup restore <repo or path> [--project <name>] [--machine <name>] [--yes]
//       Shows what it found and what is here now, and changes nothing without --yes. Works before `ravenseat init`.
//
// Refused in a track worktree, a hook, a helper run and a builder, like backup on. Under Codex and Antigravity the owner
// runs it in a terminal of their own (lib/pluginActions.js OWNER_ONLY).
//
// Used by: queue.mjs. Tested in: __tests__/backupRestore.test.ts.
// =============================================================

import path from 'node:path';

import { a, CLI, CONFIG, die, FOLDER, KK, require, TIME_LOG } from './context.mjs';
import { trackBranchHere } from './settings.mjs';

const B = require('./lib/backup.js');
const R = require('./lib/backupRestore.js');
const NOTHING = 'Nothing was changed.';
const USE = `Use: ${CLI} backup restore <repo or path> [--project <name>] [--machine <name>] [--yes]`;
const few = (list) => (list.length > 12 ? `${list.slice(0, 12).join(', ')} and ${list.length - 12} more` : list.join(', '));
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const quoted = (s) => (/[^\w@%+=:,./~-]/.test(s) ? `"${s}"` : s);

/** The words after `backup restore`: { address, project, machine, yes }. An unknown one stops it: a mistyped flag must not be passed over. */
function wordsOf() {
  const o = { address: null, project: null, machine: null, yes: false };
  for (let i = 2; i < a.length; i += 1) {
    const w = a[i];
    if (w === '--yes') o.yes = true;
    else if (w === '--project' || w === '--machine') {
      const v = a[(i += 1)];
      if (!v || v.startsWith('--')) die(`backup restore: ${w} needs a name. ${NOTHING}`);
      o[w.slice(2)] = v;
    } else if (w.startsWith('--') || o.address) die(`backup restore: ${R.show(w)} is not understood. ${NOTHING} ${USE}`);
    else o.address = w;
  }
  if (!o.address) die(USE);
  return o;
}

function ageOf(time) {
  const made = Date.parse(time);
  if (!Number.isFinite(made)) return 'of unknown age';
  const h = Math.max(0, (Date.now() - made) / 3_600_000);
  return h < 1 ? 'less than an hour old' : h < 48 ? `${count(Math.round(h), 'hour')} old` : `${count(Math.round(h / 24), 'day')} old`;
}

/** The chosen folders, each with its number of files, and the ones git would let into the project's own repo. */
function folderLines(f, folders) {
  if (!folders.length) return [];
  const one = (x) => `${R.show(x.path)} (${count(x.files, 'file')}${x.here ? `, ${x.here} of them here already, which stay as they are` : ''})`;
  const out = [`chosen folders written into the project: ${folders.map(one).join(', ')}.`];
  if (f.open.length) out.push(`git does not ignore all of ${f.open.map(R.show).join(', ')} in this clone: add it to .gitignore, or a commit can take it into the project's own repo.`);
  return out;
}

/**
 * What is not brought back, one by one and never "and 3 more": the owner decides on --yes from this. Only the files behind a
 * folder that is a link here (lib/backupRestore.js keepNamedDocs) are one entry with their number: they share one reason.
 */
function skippedText(skipped) {
  const linked = new Map();
  const out = [];
  for (const x of skipped) {
    const link = /^(.+) here is a link to another place$/.exec(x.why)?.[1];
    if (link) linked.set(link, { n: (linked.get(link)?.n ?? 0) + 1, why: x.why });
    else out.push(`${R.show(x.file)} (${x.why})`);
  }
  for (const [link, { n, why }] of linked) out.push(`${count(n, 'file')} in project/${link} (${why})`);
  return out.join(', ');
}

/** What was found, for the preview and the end. */
function foundLines(f, docs, folders) {
  const out = [
    `Backup of ${R.show(f.project)} from the computer ${R.show(f.machine)}, ${f.time} (${ageOf(f.time)}), found by ${f.foundBy}.`,
    `It holds ${count(f.counts.tasks, 'task')}, ${count(f.counts.plans, 'plan')} and ${f.counts.archived} in the archive. ${f.complete ? 'The backup is complete.' : `The backup is NOT complete, missing: ${few(f.leftOut.map((x) => `${R.show(x.file)} (${R.show(x.why)})`))}.`}`,
  ];
  if (f.others.length) out.push(`also in the repo: ${few(f.others.map((x) => `${R.show(x.machine)} (${x.time})`))}. Only one is taken; --machine <name> takes another.`);
  if (f.masked.length) out.push(`Keys were masked in the copy, and do not come back: ${few(f.masked.map((x) => R.show(x.file)))}.`);
  if (f.skipped.length) out.push(`not brought back: ${skippedText(f.skipped)}.`);
  if (f.untrusted.length) out.push(`The security check of issues was turned off for ${few(f.untrusted)} on the other computer. That choice does not come back: turn it off again on the board's Issues page, or with ${CLI} issues security-check <source> off.`);
  if (docs.length) out.push(`plan documents written into the project: ${docs.map(R.show).join(', ')}.`);
  out.push(...folderLines(f, folders));
  return out;
}

const backLine = (back) => `waiting again: ${few(back.map((x) => R.show(x.id)))} (they ran on the other computer, or their branch is not in this clone).`;

/** Where the queue goes, when that is not the default data folder: before init the backup's own settings may name it. */
function placeLines(folder) {
  const standard = path.join(CONFIG.root, require('./lib/queueConfig.js').STANDARD.dataFolder);
  return require('./lib/projectRoot.js').samePath(folder, standard) ? [] : [`The queue goes into ${R.show(require('./lib/pathKey.js').shown(folder, CONFIG.root))}, not the default folder.`];
}

function hereLine(here) {
  if (here.tasks === null) return 'The queue here cannot be read. It would be replaced; its files are copied first.';
  if (!here.files) return 'There is no queue here yet.';
  return `${here.tasks === 1 ? '1 task is' : `${here.tasks} tasks are`} here now${here.running ? `, ${here.running} of them under way` : ''}. The whole queue here is replaced, never mixed with the backup; its files are copied first.`;
}

/** The audit row in the time log of the restored queue. */
function logRestore(folder, row) {
  const file = folder === FOLDER ? TIME_LOG : path.join(folder, 'times.jsonl');
  try {
    require('./lib/timeLogArchive.js').appendText(file, `${JSON.stringify({ time: new Date().toISOString(), event: 'backup-restore', ...row })}\n`);
  } catch (e) {
    console.log(`WARNING: the backup-restore row could not be written to the time log (${e.message}).`);
  }
}

/** The .gitignore lines init writes, from the config as it is now: a fresh clone has none, and the queue would be committed. */
async function ignoreLines(folder) {
  const { ignoreQueueFiles } = await import('../setup.mjs');
  const r = ignoreQueueFiles(CONFIG.root, KK.config({ root: CONFIG.root }), folder);
  return r?.note ? [r.note] : [];
}

/** `ravenseat backup restore` (usage/backup.txt). */
export async function cmdBackupRestore() {
  const track = trackBranchHere();
  if (track) die(`${CLI} backup restore cannot be run from inside a track worktree (branch ${track}); ask the owner. ${NOTHING}`);
  const blocked = B.blockedHere();
  if (blocked) die(`${CLI} backup restore is for the owner's own session, not for a ${blocked}. ${NOTHING}`);
  if (require('./lib/projectRoot.js').noProjectFolder()) die(`This folder is not under git yet, so there is no project to restore into. Clone the project first. ${NOTHING}`);
  const o = wordsOf();
  const at = { root: CONFIG.root, cfg: CONFIG, configFile: KK.configFile() };
  try {
    const found = await R.look({ ...at, folder: FOLDER, address: o.address, project: o.project, machine: o.machine });
    const folder = R.placeFor({ ...at, found, folder: FOLDER });
    const here = R.hereNow(folder);
    const lines = [...foundLines(found, R.newDocs({ ...at, found }), R.newFolders({ ...at, found })),...placeLines(folder), hereLine(here)];
    if (!o.yes) {
      if (found.back.length) lines.push(backLine(found.back));
      if (found.config) lines.push('The backup also has a queue.config.json. It names commands the queue runs, such as the gates; one that is here already stays.');
      const more = [o.project && `--project ${quoted(o.project)}`, o.machine && `--machine ${quoted(o.machine)}`].filter(Boolean).map((x) => ` ${x}`).join('');
      die(`${lines.join('\n')}\n\n${NOTHING} To restore it: ${CLI} backup restore ${quoted(o.address)}${more} --yes`);
    }
    for (const l of lines) console.log(l);
    const waitMs = require('./lib/queueLock.js').waitMsFrom(process.env.QUEUE_LOCK_WAIT_MS);
    const r = R.putBack({ ...at, found, folder, waitMs, ravenseat: CLI });
    logRestore(folder, { from: `${found.project}/${found.machine}`, backup: found.time, tasks: found.counts.tasks, replaced: here.tasks });
    console.log(`\nRestored to ${folder}: ${count(found.counts.tasks, 'task')}, ${found.counts.archived} in the archive, ${count(found.counts.plans, 'plan')}.`);
    if (found.back.length) console.log(backLine(found.back));
    if (r.kept) console.log(`The files from before are in ${r.kept.replace(/\\/g, '/')}.`);
    if (r.config?.placed) console.log(`The settings came back too: ${r.config.placed}. Look through the commands in it.`);
    if (r.config?.beside) console.log(`The settings here stay as they are. The backup's are in ${r.config.beside}.`);
    // Each one named: the copy in the backup may be the newer.
    if (r.docsKept.length) console.log(`Files here that differ from the backup's were left as they are: ${r.docsKept.map(R.show).join(', ')}.`);
    for (const l of await ignoreLines(folder)) console.log(l);
    if (!found.config && !require('node:fs').existsSync(at.configFile)) console.log(`There is no queue.config.json here or in the backup: run ${CLI} init.`);
    console.log(`Next, turn the backup on for this computer (it gets a folder of its own there): ${CLI} backup on ${quoted(found.remote)} --yes`);
    if (found.chosen.size) console.log(`No folder is chosen for this computer's own backup yet: ${CLI} backup folders`);
  } catch (e) {
    // A file error (a full disk, a file that is held) comes before the journal, so nothing is replaced then either.
    if (!(e instanceof B.BackupError) && !/^E[A-Z]+$/.test(e?.code ?? '')) throw e;
    die(`backup restore: ${e.message}.${e.kind === 'half' ? '' : ` ${NOTHING}`}`);
  }
}
