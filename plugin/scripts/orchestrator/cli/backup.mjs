// =============================================================
// cli/backup.mjs: `ravenseat backup on|off|now|status`, the queue's data in a private repo of its own (lib/backup.js).
//
//   ravenseat backup on <repo or path> [--every <hours>] [--create-private] [--yes]
//       Explains what goes where, how often and who can read it, and changes nothing without --yes. A local path that is
//       missing or empty becomes a bare repo, here only: later a missing folder is an unplugged disk. --create-private
//       makes the repo on GitHub with gh, private. With --every alone: the hours of a backup that is on.
//   ravenseat backup off
//   ravenseat backup now
//   ravenseat backup status [--json]
//   ravenseat backup folders [--json] | add <path> [--all] | remove <path>
//       The git-ignored folders and files of the project that go in too (lib/backupFolders.js). None from the start.
//
// on, off, now and folders add and remove are refused in a track worktree, a hook, a helper run and a builder. The push guard denies `backup` to
// queue agents (it is not in lib/pushGuard.js AGENT_QUEUE_COMMANDS), and lib/writeGuard.js closes backup.json to them. A plugin,
// and an agent under another client, may not run on or folders at all, the list too (lib/pluginActions.js OWNER_ONLY, OWNER_HARM).
//
// Used by: queue.mjs. Tested in: __tests__/backupFlow.test.ts.
// =============================================================

import { execFileSync } from 'node:child_process';

import { a, CLI, CONFIG, die, FOLDER, KK, require, TIME_LOG, val } from './context.mjs';
import { trackBranchHere } from './settings.mjs';

const B = require('./lib/backup.js');
const BF = require('./lib/backupFolders.js');
const NOTHING = 'Nothing was changed.';
const here = () => ({ folder: FOLDER, root: CONFIG.root, cfg: CONFIG, configFile: KK.configFile() });
const hours = (n) => (n === 1 ? 'every hour' : `every ${n} hours`);

/** The audit row in the time log, as share writes: who turned it on or off. The address stays in backup.json. */
function logBackup(event, row = {}) {
  try {
    require('./lib/timeLogArchive.js').appendText(TIME_LOG, `${JSON.stringify({ time: new Date().toISOString(), event, ...row })}\n`);
  } catch (e) {
    console.log(`WARNING: the ${event} row could not be written to the time log (${e.message}).`);
  }
}

/** --every as hours, or null when it is not given. */
function everyOf() {
  const v = val('--every');
  if (v == null) {
    if (a.includes('--every')) die(`backup on: --every needs a number of hours. ${NOTHING}`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1 || n > 720) die(`backup on: --every is a number of hours from 1 to 720. ${NOTHING}`);
  return n;
}

/** The address given to `on`: the first word that is no flag and no flag's value. */
function addressOf() {
  const words = a.slice(2);
  return words.find((w, i) => !w.startsWith('--') && words[i - 1] !== '--every') ?? null;
}

/** owner/name of the GitHub repo --create-private makes, from owner/name or a GitHub address. */
function newRepoName(address) {
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(address);
  const r = m ? { host: 'github', owner: m[1], name: m[2] } : require('./lib/repoVisibility.js').parseRemote(address);
  if (r?.host !== 'github' || r.owner.startsWith('-')) die(`backup on: --create-private makes a repo on GitHub: give it as <owner>/<name>. ${NOTHING}`);
  return `${r.owner}/${r.name}`;
}

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, windowsHide: true }).trim();

/** Makes the private repo and returns its address, in the form gh itself uses here (https or ssh). */
function createPrivate(name) {
  try {
    gh(['repo', 'create', name, '--private']);
  } catch (e) {
    const why = String(e.stderr || e.message).trim().split('\n')[0];
    die(`backup on: gh could not make ${name} (${why}). ${NOTHING}`);
  }
  let ssh = false;
  try {
    ssh = gh(['config', 'get', 'git_protocol']) === 'ssh';
  } catch {
    // error-ignored: https, gh's own default
  }
  return ssh ? `git@github.com:${name}.git` : `https://github.com/${name}.git`;
}

/** What `on` shows before it changes anything. */
function explain({ where, make, host, every }) {
  const folders = B.status({ folder: FOLDER }).folders;
  const asked = !host
    ? 'Everyone who can open that folder can read it.'
    : /^git(hub|lab)\.com$/.test(host)
      ? 'Everyone with access to that repo can read it. Before every upload its host is asked whether it is private, and a public one gets nothing.'
      : `Everyone with access to that repo can read it. ${host} cannot be asked whether it is private, so --yes also confirms that it is.`;
  return [
    `backup on copies the queue's data to ${where}${make ? ' (a new repo, made there)' : ''}, ${hours(every)}, by itself while a session leads the queue or the board is open.`,
    'What goes in: the queue and its archive, the plans, the missions, the follow up reports, your answers to the queue, the accepted choices, the ids, ' +
      'the findings, the suggestions and the handover notes; also queue.config.json and the documents the plans name, when git leaves them out.',
    `Also ${B.ISSUES_TOO}.`,
    folders.length
      ? `Also the folders you have chosen: ${folders.map(chosenText).join(', ')}.`
      : `Other folders git leaves out go in only when you choose them: ${CLI} backup folders.`,
    'What never goes in: the time log, the board key and the other keys, private paths, and any file nobody has marked for it. Keys found in the files are masked in the copy.',
    asked,
  ].join('\n');
}

async function on() {
  const every = everyOf();
  const address = addressOf();
  const old = B.readChoice(FOLDER).choice;
  const yes = a.includes('--yes');
  const again = (words) => `${CLI} backup on ${words} --yes`;
  if (!address && old?.on && every) {
    if (!yes) die(`The backup to ${old.remote} would run ${hours(every)}. ${NOTHING} To change it: ${again(`--every ${every}`)}`);
    B.changeChoice(FOLDER, { everyHours: every });
    logBackup('backup-on', { every, by: 'owner' });
    console.log(`backup: on, ${hours(every)}, to ${old.remote}.`);
    return;
  }
  if (!address && !old?.remote) die(`Use: ${CLI} backup on <repo or path> [--every <hours>] [--create-private] [--yes]`);
  const n = every ?? old?.everyHours ?? B.EVERY_HOURS;
  const flags = `${address ? `${address} ` : ''}--every ${n}`;
  let remote = address ?? old.remote;
  try {
    if (a.includes('--create-private')) {
      const name = newRepoName(remote);
      if (!yes) die(`${explain({ where: `github.com/${name}`, make: true, host: 'github.com', every: n })}\n\n${NOTHING} To make the private repo and turn it on: ${again(`${flags} --create-private`)}`);
      remote = createPrivate(name);
    }
    const plan = await B.plan({ ...here(), address: remote });
    if (!yes) die(`${explain({ where: plan.remote, make: plan.make, host: plan.host, every: n })}\n\n${NOTHING} To turn it on: ${again(flags)}`);
    const choice = await B.turnOn({ ...here(), ...plan, everyHours: n });
    logBackup('backup-on', { every: n, by: 'owner' });
    console.log(`backup: on, ${hours(n)}, to ${choice.remote} (projects/${choice.project}/${choice.machine}/). Off again: ${CLI} backup off.`);
  } catch (e) {
    if (!(e instanceof B.BackupError)) throw e;
    die(`backup on: ${e.message}. ${a.includes('--create-private') && yes ? 'The new repo is there, but the backup is not on.' : NOTHING}`);
  }
  await now({ first: true });
}

async function now({ first = false } = {}) {
  // Before the upload, so it is said even when that takes long.
  for (const l of B.newInside({ folder: FOLDER, cli: CLI })) console.log(l);
  const r = await B.runBackup({ ...here(), force: true });
  const s = B.status({ folder: FOLDER });
  if (r.result === 'off') die(`${s.problem ?? 'The backup is off'}. To turn it on: ${CLI} backup on <repo or path>`);
  if (r.result === 'running') return console.log('A backup runs already.');
  if (r.result === 'failed') return die(`${first ? 'The first backup failed (the backup stays on and is tried again by itself)' : 'The backup failed'}: ${r.failure.text}.`);
  console.log(r.result === 'unchanged' ? 'Nothing has changed since the last backup.' : `Backed up ${r.files} files to ${s.remote} (${B.sizeText(r.sizeBytes)} in all).`);
  for (const l of details(s)) console.log(l);
}

/** The lines about what was left out and masked: files and counts, never a value. */
function details(s) {
  const out = [];
  if (s.leftOut.length) out.push(`not complete, left out: ${s.leftOut.map((x) => `${x.file} (${x.why})`).join(', ')}`);
  if (s.masked.length) out.push(`masked in the copy: ${s.masked.map((x) => `${x.file} (${x.count})`).join(', ')}`);
  return out;
}

function off() {
  if (!B.changeChoice(FOLDER, { on: false })) return console.log('backup: off (it was not on).');
  logBackup('backup-off', { by: 'owner' });
  console.log(`backup: off. The copies already sent stay where they are. On again: ${CLI} backup on`);
}

function status() {
  const s = B.status({ folder: FOLDER });
  if (a.includes('--json')) return console.log(JSON.stringify(s, null, 2));
  if (!s.on) return console.log(s.problem ? `backup: ${s.problem}` : `backup: off. ${CLI} backup on <repo or path> explains it first.`);
  console.log(`backup: on, ${hours(s.everyHours)}, to ${s.remote} (projects/${s.project}/${s.machine}/)${s.running ? ', running now' : ''}`);
  console.log(`last backup: ${s.lastSuccess ?? 'none yet'}${s.files ? `, ${s.files} files` : ''}${s.sizeBytes ? `, ${B.sizeText(s.sizeBytes)} in all` : ''}`);
  if (s.failure) console.log(`failed ${s.failures} time(s), last ${s.lastTry}: ${s.failure.text}`);
  console.log(`next try: ${s.due || !s.nextTry ? 'with the next queue command, when something has changed' : s.nextTry}`);
  if (s.folders.length) console.log(`chosen folders: ${s.folders.map(chosenText).join(', ')}`);
  for (const l of details(s)) console.log(l);
}

// ---- The chosen folders ----

const chosenText = (f) => `${f.path} (${f.all ? 'all files' : 'text files only'})`;
const FOLDERS_USE = `Use: ${CLI} backup folders [--json] | add <path> [--all] | remove <path>`;
const rowsNow = (only = null) => BF.rows({ ...here(), at: B.caller({ folder: FOLDER }).at, choice: B.readChoice(FOLDER).choice, only });

/** What is in one folder, as the list and a new choice say it. */
function sizeLines(r) {
  const out = [`${r.text.words}; ${r.other.words}`];
  if (r.big.length) out.push(`over 95 MB, so left out: ${r.big.join(', ')}`);
  if (r.inside.length) out.push(`never goes in: ${r.inside.map((x) => `${x.path} (${x.why})`).join(', ')}${r.insideMore ? ` and ${r.insideMore} more` : ''}`);
  return out;
}

async function folderList() {
  const { problem } = B.status({ folder: FOLDER });
  const rows = await rowsNow();
  if (a.includes('--json')) return console.log(JSON.stringify({ problem, folders: rows }));
  if (problem) console.log(`backup: ${problem}`);
  if (!rows.length) return console.log('git leaves no folder or file out of this project, so there is none to choose.');
  console.log('Folders and files git leaves out of the project. [x]: goes in the backup.');
  for (const r of rows.filter((x) => !x.why || x.chosen)) {
    console.log(`[${r.chosen ? 'x' : ' '}] ${r.path}${r.dir ? '/' : ''}${r.chosen ? `, ${r.all ? 'all files' : 'text files only'}` : ''}${r.why ? `: not in the next backup, ${r.why}` : ''}`);
    if (!r.why) for (const l of sizeLines(r)) console.log(`      ${l}`);
  }
  const never = rows.filter((x) => x.why && !x.chosen);
  if (never.length) console.log(`Cannot be chosen: ${never.map((r) => `${r.path} (${r.why})`).join(', ')}`);
  console.log(`To choose one: ${CLI} backup folders add <path> (text files; --all takes pictures and other files too)`);
}

/** The path after add or remove; an unknown word stops it, so a mistyped flag is not passed over. */
function folderWord(sub) {
  const words = a.slice(3).filter((w) => !(sub === 'add' && w === '--all'));
  if (words.length !== 1 || words[0].startsWith('--')) die(`${FOLDERS_USE}. ${NOTHING}`);
  return words[0];
}

async function folderAdd() {
  const word = folderWord('add');
  const all = a.includes('--all');
  const p = require('./lib/privatePaths.js').projectPath(word);
  if (!p) die(`backup folders: ${word} is no path in the project. ${NOTHING}`);
  const { choice, problem } = B.readChoice(FOLDER);
  if (!choice) die(`${problem ?? 'The backup has not been turned on yet'}. To turn it on: ${CLI} backup on <repo or path>. ${NOTHING}`);
  const row = (await rowsNow(p))[0];
  if (!row) die(`backup folders: ${p} is not one of the folders and files to choose from; ${CLI} backup folders lists them. ${NOTHING}`);
  if (row.why) die(`backup folders: ${row.path} cannot be chosen: ${row.why}. ${NOTHING}`);
  // Read again: counting a large folder takes a while, and another choice can have been saved meanwhile.
  B.changeChoice(FOLDER, { folders: BF.withFolder(B.readChoice(FOLDER).choice, row.path, all) });
  logBackup('backup-folders', { path: row.path, all, by: 'owner' });
  console.log(`backup: ${chosenText({ path: row.path, all })} goes in from the next backup on. ${sizeLines(row).join('. ')}.`);
  if (all) console.log('Files that are no text cannot be checked for keys: they are copied as they are.');
  else if (row.other.files || row.more) console.log(`The other files stay out; with --all they go in too, unchecked for keys.`);
  const size = (B.status({ folder: FOLDER }).sizeBytes ?? 0) + row.text.bytes + (all ? row.other.bytes : 0);
  if (size > B.LARGE_BYTES) console.log(`WARNING: the backup repo can then be about ${B.sizeText(size)}, which is large for a repo.`);
}

function folderRemove() {
  const word = folderWord('remove');
  const p = require('./lib/privatePaths.js').projectPath(word) ?? word;
  const { choice } = B.readChoice(FOLDER);
  const { list, bad } = BF.chosen(choice);
  if (!list.some((f) => BF.form(f.path) === BF.form(p)) && !bad.some((x) => x.file === word)) die(`backup folders: ${p} is not chosen. ${NOTHING}`);
  B.changeChoice(FOLDER, { folders: BF.withFolder(choice, p, null) });
  logBackup('backup-folders', { path: p, removed: true, by: 'owner' });
  console.log(`backup: ${p} stays out from the next backup on. Older copies stay in the backup repo's history.`);
}

async function folders(sub) {
  try {
    if (sub === 'add') await folderAdd();
    else if (sub === 'remove') folderRemove();
    else await folderList();
  } catch (e) {
    if (!(e instanceof B.BackupError)) throw e;
    die(`backup folders: ${e.message}. ${NOTHING}`);
  }
}

/** `ravenseat backup ...` (usage/backup.txt). */
export async function cmdBackup() {
  const sub = a[1];
  if (sub === undefined || sub === 'status' || sub === '--json') return status();
  if (sub === 'folders' && (a[2] === undefined || a[2] === '--json')) return folders('list');
  if (sub === 'folders' && !['add', 'remove'].includes(a[2])) return die(FOLDERS_USE);
  if (!['on', 'off', 'now', 'folders'].includes(sub)) return die(`Use: ${CLI} backup status [--json] | on <repo or path> [--every <hours>] [--create-private] [--yes] | off | now | folders | restore`);
  const track = trackBranchHere();
  if (track) die(`${CLI} backup ${sub} cannot be run from inside a track worktree (branch ${track}); ask the owner. ${NOTHING}`);
  const blocked = B.blockedHere();
  if (blocked) die(`${CLI} backup ${sub} is for the session that leads the queue, not for a ${blocked}. ${NOTHING}`);
  if (sub === 'folders') return folders(a[2]);
  return sub === 'on' ? on() : sub === 'off' ? off() : now();
}
