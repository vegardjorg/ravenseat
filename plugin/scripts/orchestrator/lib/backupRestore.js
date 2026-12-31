// =============================================================
// lib/backupRestore.js: the queue's data back from the backup repo (lib/backup.js) into this project (QUEUE-BACKUP-3).
//
// WHY: the backup is for the day the computer is gone. Then there is a fresh clone, no queue and no config, and the queue
// that comes back was cut off in the middle of its work on a computer that no longer answers.
//
// TWO STEPS. look() reads the whole backup into memory, checks all of it and writes nothing here (it reads through a clone
// in the temp folder, removed again). putBack() then writes, under the queue lock and the store lock.
//
// THE REPO'S CONTENT IS DATA from elsewhere. Only names the backup itself would send are read (the families marked `offsite`,
// queue.config.json, the documents the plan register names, the folders the manifest says were chosen). A path that leads out, a link or a damaged state file stops it
// all; a name that is not on the list is passed over and said. No folder here that is a link is written through.
//
// ALL OR NOTHING: every new file is written beside its place first, then one journal in the store's own format
// (lib/store/index.js) names them all, then store.recover() moves them in place. A process that ends before the journal has
// changed nothing; one that ends after it is finished by the next command that takes the queue lock. The config goes first:
// it says where the data folder is, and so where the journal is looked for.
//
// TWO QUEUES ARE NEVER MIXED: a file of the queue here that the backup does not have is taken away in the same step, but for
// the families older backups did not hold (EXTRA), when the backup has none of that family. All of them are copied to
// before-restore/<time>/ first. The log of GitHub posts alone is joined and never taken away (joinPosts).
//
// TRUST DOES NOT COME FROM THE REPO: an issue source the owner lets in without a check is chosen again here (dropTrust).
//
// WHAT THE OLD COMPUTER KNEW IS NOT TRUE HERE: a running task has no agent, a delivered one may have no branch, and saved
// paths lead nowhere. fitQueue() sends such tasks back to waiting and drops the paths.
//
//   look(o)       { manifest, others, foundBy, queue, back, archived, files, ... }, or throws B.BackupError
//   newDocs(o)    the plan documents a restore would write into the project; newFolders(o): the chosen folders
//   hereNow(folder)   { tasks, running }: what a restore would replace; tasks null when it cannot be read
//   placeFor(o)   the data folder to restore into (before init the backup's config may name another one), or throws
//   putBack(o)    { kept, config, docsKept }, or throws
//
// Used by: cli/backupRestore.mjs. Tested in: __tests__/backupRestore.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const B = require('./backup.js');
const BF = require('./backupFolders.js');
const FAM = require('./store/families.js');
const FB = require('./store/fileBackend.js');
const { parseJson } = require('./stateFile.js');
const { leadsOut } = BF;

const QUEUE = `data/${FAM.family('queue').file}`;
const PLANS = `data/${FAM.family('plans').file}`;
const CONFIG = 'project/queue.config.json';
/** The backup's config beside the one that is here: queue.config.from-backup.json, in the project and not in the data folder. */
const besideOf = (configFile) => `${configFile.replace(/\.json$/i, '')}.from-backup.json`;
/** The log of GitHub posts (cli/ghWrite.mjs). */
const POSTS = 'gh-write-ledger';
/**
 * Families the first backups did not hold, with what a broken file of one means. Such a file is left out and named, where a
 * broken queue or plan register stops the restore. Of one the backup has no file of, what is here stays.
 */
const EXTRA = new Map([
  ['issues', 'the issues start empty'],
  [POSTS, 'a report posted from the other computer can be offered again'],
  ['direction-approved', 'no project direction is approved'],
  ['secret-scan-ignore', 'the false alarms of the secret scan show again'],
]);
const TRUSTED = ['issues', 'check', 'trusted'];
const KEPT = FAM.family('before-restore').dir;
const FETCH_MS = 15 * 60_000;

const stop = (kind, text) => {
  throw new B.BackupError(kind, text);
};
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const listOf = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
/** A name from the repo as it may be printed: no control characters. */
const show = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').slice(0, 200);

// ---- Reading the repo ---------------------------------------------------------------------------------------------------

/** The files of the tip under projects/: { mode, type, oid, path }. */
async function rowsOf(c, tip) {
  const out = await c.must(['ls-tree', '-r', '-z', tip, '--', 'projects/']);
  return out.split('\0').map((r) => /^(\d+) (\w+) ([0-9a-f]+)\t([^]+)$/.exec(r)).filter(Boolean).map(([, mode, type, oid, p]) => ({ mode, type, oid, path: p }));
}

/** The content of many blobs, byte for byte, in one git call: a Map of id to Buffer. */
async function blobs(c, oids) {
  const out = new Map();
  if (!oids.length) return out;
  const r = await c.inClone(['cat-file', '--batch'], { input: `${oids.join('\n')}\n`, ms: FETCH_MS });
  if (r.code !== 0) stop('git', `the backup could not be read: ${B.said(r)}`);
  let at = 0;
  for (const oid of oids) {
    const end = r.bytes.indexOf(10, at);
    const size = Number(/^[0-9a-f]+ blob (\d+)$/.exec(r.bytes.toString('latin1', at, end))?.[1] ?? NaN);
    if (end < 0 || !Number.isFinite(size)) stop('git', 'the backup could not be read: a file in it is missing');
    out.set(oid, r.bytes.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return out;
}

const textOf = (bytes) => bytes.toString('utf8');

/** Why a manifest cannot be used, or null. A restore by an older version could read a newer layout wrong. */
function manifestProblem({ m, where }) {
  const file = `${show(where)}/${B.MANIFEST}`;
  if (Number.isFinite(m?.format) && m.format > B.FORMAT) return `the backup in ${show(where)} was made by a newer Ravenseat: update Ravenseat here first, then restore`;
  if (!isObj(m) || !Number.isInteger(m.format) || m.format < 1 || !Number.isFinite(Date.parse(m.time ?? ''))) return `${file} cannot be read, so it is not known what the backup holds`;
  return null;
}

/** When a backup was made, in ms; manifestProblem() has refused one with no time that can be read. */
function when(x) {
  const ms = Date.parse(x.m.time);
  return Number.isFinite(ms) ? ms : 0;
}
/** The same as text, never the repo's own words: Date.parse takes a time with other text in brackets behind it. */
const isoOf = (x) => new Date(when(x)).toISOString();

/**
 * The backup to take: the newest of this project's, found by the first commit, else by the folder's name, or the ones
 * --project and --machine name. { it, others, foundBy }
 */
function choose({ all, projectId, name, project, machine }) {
  const names = [...new Set(all.map((x) => x.project))].sort();
  const listed = names.map(show).join(', ');
  if (!names.length) stop('none', 'there is no backup in that repo');
  let foundBy = 'the name you gave';
  let mine = project ? all.filter((x) => x.project === project) : [];
  if (project && !mine.length) stop('none', `the repo has no project ${show(project)}. It has: ${listed}`);
  if (!project) {
    const byId = projectId ? new Set(all.filter((x) => x.m?.projectId === projectId).map((x) => x.project)) : new Set();
    // One that cannot be read says no id: it counts with its folder, and is named below.
    mine = all.filter((x) => byId.has(x.project) && (x.m?.projectId === projectId || manifestProblem(x)));
    foundBy = 'its first commit';
    if (!mine.length) {
      mine = all.filter((x) => x.project === name);
      foundBy = 'the name of this folder only: its first commit is another one';
    }
    if (!mine.length) stop('none', `the repo has no backup of this project. It has: ${listed}. To take one of them, add --project <name>`);
  }
  if (machine) {
    const machines = mine.map((x) => show(x.machine)).join(', ');
    mine = mine.filter((x) => x.machine === machine);
    if (!mine.length) stop('none', `there is no backup from the computer ${show(machine)}. There is one from: ${machines}`);
  }
  for (const x of mine) {
    const bad = manifestProblem(x);
    if (bad) stop('manifest', bad);
  }
  mine.sort((a, b) => when(b) - when(a));
  return { it: mine[0], others: mine.slice(1).map((x) => ({ project: x.project, machine: x.machine, time: isoOf(x) })), foundBy };
}

// ---- Which files come back -----------------------------------------------------------------------------------------------

/** Names Windows cannot make as written: they would open another file, or none. */
const NOT_HERE = /[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

/**
 * Why a name is not brought back though it is in the backup, or null. The same rules as what goes in (lib/backup.js).
 * `inFolder(rel)`: does the manifest say it lies in a folder the owner had chosen?
 */
function notListed(rel, inFolder) {
  const parts = rel.split('/');
  if (process.platform === 'win32' && parts.some((p) => NOT_HERE.test(p))) return 'this computer cannot store a file of that name';
  const { fileRule } = require('./secretReads.js');
  if (parts[0] === 'data' && parts.length > 1) {
    const own = parts.slice(1);
    const known = FAM.classify(own[0], own.length > 1)?.offsite && !own.some((p) => B.leftAlone(p) || fileRule(p));
    const scratch = path.relative('x', require('./scratchRoots.js').defaultScratch('x')).split(path.sep).join('/');
    return known && !`${own.join('/')}/`.startsWith(`${scratch}/`) ? null : 'no file a backup holds';
  }
  if (rel === CONFIG) return null;
  if (parts[0] === 'project' && inFolder(rel)) return parts.some((p) => fileRule(p)) ? 'a key file' : null;
  return parts[0] === 'project' && B.DOC.test(rel) ? null : 'no file a backup holds';
}

/** The family of a file of the backup (`data/...`), or null for one of the project. */
const familyOf = (rel) => {
  const [top, name, ...rest] = rel.split('/');
  return top === 'data' ? (FAM.classify(name, rest.length > 0)?.name ?? null) : null;
};

/** Why a file of an EXTRA family is left out, or null: its own reader must take it (a check list it stops on ends every check). */
function brokenExtra(rel, bytes) {
  const family = familyOf(rel);
  if (!EXTRA.has(family) || !/\.json$/i.test(rel)) return null;
  const text = textOf(bytes);
  let v = null;
  try {
    v = parseJson(text);
  } catch {
    // error-ignored: v stays null, which is said below
  }
  const name = path.posix.basename(rel).toLowerCase();
  const ST = require('./issueStore.js');
  if (family === 'issues' && name === require('./issueCheck.js').RUNS_FILE) return isObj(v) && Array.isArray(v.runs) ? null : 'it cannot be read, so the checks of the last day are not counted';
  const ok = family === 'issues' && name === ST.STORE_FILE ? ST.parseStore(text) !== null : isObj(v);
  return ok ? null : `it cannot be read, so ${EXTRA.get(family)}`;
}

/**
 * Takes the issue sources trusted without a check out of the config that comes back, in place, and returns them: only the
 * owner gives that trust, here and not through the repo. Nothing is taken out of a config that is here already, byte for byte.
 */
function dropTrust(files, config, configFile) {
  const bytes = files.get(CONFIG);
  if (!bytes || config?.issues?.check?.trusted === undefined || bytesAt(configFile)?.equals(bytes)) return [];
  files.set(CONFIG, Buffer.from(require('./settingsView.js').removeJsonText(textOf(bytes), TRUSTED), 'utf8'));
  return require('./issueStore.js').trustedSources(config);
}

/** Stops when a state file does not parse. A mission, a report or a file of a chosen folder is the owner's own, kept as it was. */
function mustParse(rel, bytes) {
  const parts = rel.split('/');
  if (!/\.json$/i.test(rel) || (parts[0] !== 'data' && rel !== CONFIG)) return null;
  const text = textOf(bytes);
  try {
    return rel === CONFIG ? require('./queueConfig.js').parseConfigText(text) : parseJson(text);
  } catch (e) {
    if (parts[0] === 'data' && FAM.classify(parts[1], parts.length > 2)?.kind === 'blob') return null; // error-ignored: no code reads it as state
    return stop('files', `${show(rel)} in the backup does not parse (${show(e.message)})`);
  }
}

/**
 * The backup for this project, read and checked; nothing here is changed.
 * @param {{ root: string, folder: string, configFile: string, address: string, project?: string|null, machine?: string|null,
 *   cfg?: object, git?: Function, env?: object, now?: number }} o
 */
async function look({ root, folder, configFile, address,project = null, machine = null, cfg = {}, git, env, now = Date.now() }) {
  const wrong = B.addressProblem(address);
  if (wrong) stop('target', wrong);
  const remote = B.hostOf(address) ? address : B.localPath(address).replace(/\\/g, '/');
  if (!B.hostOf(address) && !fs.existsSync(remote)) stop('missing', `there is no repo at ${remote} (is the disk connected?)`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-restore-'));
  try {
    const c = B.caller({ folder: temp, git, env });
    await B.openClone(c);
    const at = await B.lookAt(c, remote);
    if (!at.tip) stop('none', 'there is no backup in that repo');
    await B.fetchTip(c, remote, at, ['--depth=1']);
    const rows = await rowsOf(c, at.tip);
    const heads = rows.filter((r) => r.type === 'blob' && r.path.split('/').length === 4 && r.path.endsWith(`/${B.MANIFEST}`));
    const texts = await blobs(c, heads.map((r) => r.oid));
    const all = heads.map((r) => {
      const [, p, m] = r.path.split('/');
      let man = null;
      try {
        man = parseJson(textOf(texts.get(r.oid)));
      } catch {
        // error-ignored: manifestProblem() names it when it is this project's
      }
      return { project: p, machine: m, where: `projects/${p}/${m}`, m: man };
    });
    const { it, others, foundBy } = choose({ all, projectId: await B.firstCommit(c, root), name: B.slug(path.basename(root), 'project'), project, machine });

    const own = rows.filter((r) => r.path.startsWith(`${it.where}/`)).map((r) => ({ ...r, rel: r.path.slice(it.where.length + 1) })).filter((r) => r.rel !== B.MANIFEST);
    const skipped = [];
    const take = [];
    // The list comes from the repo too: each file is still held to every rule below, and none that is here is written over.
    const folders = BF.chosen(it.m).list;
    const folderOf = (rel) => folders.find((f) => BF.under(BF.form(rel), BF.form(`project/${f.path}`)))?.path;
    const places = new Set();
    for (const r of own) {
      if (leadsOut(r.rel)) stop('path', `the backup holds the path ${show(r.rel)}, which leads outside the project`);
      if (r.type !== 'blob' || !/^100(?:644|755)$/.test(r.mode)) stop('path', `${show(r.rel)} in the backup is a link, not a file`);
      let why = notListed(r.rel, folderOf);
      // Two names on the old computer can be one here; a chosen folder must not stop the queue from coming back.
      if (!why && folderOf(r.rel) && places.has(BF.form(r.rel))) why = 'another file in the backup has the same name on this computer';
      if (why) skipped.push({ file: r.rel, why });
      else take.push(r);
      places.add(BF.form(r.rel));
    }
    const got = await blobs(c, take.map((r) => r.oid));
    const files = new Map(take.map((r) => [r.rel, got.get(r.oid)]));
    for (const [rel, bytes] of files) {
      const why = brokenExtra(rel, bytes);
      if (!why) continue;
      files.delete(rel);
      skipped.push({ file: rel, why });
    }
    const parsed = new Map([...files].map(([rel, bytes]) => [rel, mustParse(rel, bytes)]));

    const queue = parsed.get(QUEUE);
    if (!files.has(QUEUE)) stop('files', 'there is no queue.json in the backup');
    if (!isObj(queue) || !Array.isArray(queue.tasks)) stop('files', `${QUEUE} in the backup holds no task list`);
    const { newerFormat } = require('./formatVersion.js');
    for (const rel of [QUEUE, PLANS]) {
      const newer = newerFormat(parsed.get(rel), path.basename(rel));
      if (newer) stop('files', newer.replace(/\.? The file was not changed\.$/, ''));
    }
    const config = parsed.get(CONFIG) ?? null;
    if (config !== null && !isObj(config)) stop('files', `${CONFIG} in the backup holds no settings`);
    const untrusted = dropTrust(files, config, configFile);
    const has = new Set(own.map((r) => familyOf(r.rel)));
    const stays = [...EXTRA.keys()].filter((name) => !has.has(name));
    const place = placeFor({ found: { config, files }, folder, root, configFile, cfg, env });
    keepNamedDocs(files, parsed.get(PLANS), { root, cfg, config, folders: [folder, place], folderOf }, skipped);
    const chosen = new Map([...files.keys()].filter((rel) => rel !== CONFIG && folderOf(rel)).map((rel) => [rel, folderOf(rel)]));
    const open = await notIgnored(c, root, chosen);

    // The prefix in force after the restore: the backup's when its config is put in place, else the one here (cfg has a default).
    const placed = !fs.existsSync(configFile) && !namesOther({ found: { config }, folder: place, root, env });
    const prefix = (placed && typeof config?.branchPrefix === 'string' ? config.branchPrefix : cfg.branchPrefix) ?? 'queue/';
    const fit = fitQueue(queue, { ...(await branchesOf(c, root)), prefix, now: new Date(now).toISOString() });
    files.set(QUEUE, Buffer.from(`${JSON.stringify(queue)}\n`, 'utf8'));
    const gone = listOf(it.m.files).map((f) => f.path).filter((f) => typeof f === 'string' && !own.some((r) => r.rel === f));
    return {
      remote, project: it.project, machine: it.machine, time: isoOf(it), foundBy, others,
      complete: it.m.complete === true && !gone.length, leftOut: [...listOf(it.m.leftOut), ...gone.map((file) => ({ file, why: 'named in the backup, but not there' }))],
      masked: listOf(it.m.masked), counts: countsOf(queue, parsed), back: fit, skipped, files, config, chosen, open, untrusted, stays,
    };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/**
 * The paths in the project nothing of a backup is written to, asked of a path below the root: `isHidden` (a private path of
 * either config) and `steers` (protected by the merge guard, or in node_modules). Only the config here may loosen the list.
 */
function keptOut({ cfg, config }) {
  const MG = require('./mergeGuard.js');
  const hidden = [cfg, config].filter(Boolean).flatMap((k) => require('./privatePaths.js').entries(k)).map((e) => `${e.path.toLowerCase()}/`);
  return {
    isHidden: (p) => hidden.some((h) => `${p}/`.startsWith(h)),
    // The guard passes over node_modules/, but a skill or agent folder can hold a folder of that name. It does not name the
    // two files either: Codex reads AGENTS.override.md before AGENTS.md, and every mission is made from mission-template.md.
    steers: (p) => MG.isProtected(p, cfg.protectedPaths) || /(?:^|\/)(?:node_modules\/|(?:AGENTS\.override|mission-template)\.md$)/i.test(p),
  };
}

/**
 * The chosen folders with a file git does not ignore in this clone, such as when the old computer ignored them in a file of
 * its own: they come back, and the owner is told before they are committed. `chosen`: file to folder.
 */
async function notIgnored(c, root, chosen) {
  if (!chosen.size) return [];
  const name = (rel) => rel.slice('project/'.length);
  const r = await c.at(['-C', root, 'check-ignore', '-z', '--stdin'], { input: [...chosen.keys()].map((rel) => `${name(rel)}\0`).join('') });
  // 1: git ignores none of them.
  if (r.code !== 0 && r.code !== 1) stop('git', `git could not say which files it ignores: ${B.said(r)}`);
  const ignored = new Set(r.stdout.split('\0'));
  return [...new Set([...chosen].filter(([rel]) => !ignored.has(name(rel))).map(([, folder]) => folder))];
}

/**
 * Takes out what is no plan document and in no chosen folder (`folderOf`), and of both what is under a private path of either
 * config, in the data folder (`folders`), or protected by the merge guard, such as CLAUDE.md or a skill: both lists come from
 * the repo too, and those files steer the agents here. Only the config of this project may loosen that list. Of a chosen folder
 * also what lies behind a link here.
 */
function keepNamedDocs(files, plans, { root, cfg, config, folders, folderOf }, skipped) {
  const { sourcePathError } = require('./queuePlan.js');
  const PK = require('./pathKey.js');
  const { isHidden, steers } = keptOut({ cfg, config });
  const named = new Set(listOf(plans?.entries).flatMap((e) => listOf(e.sources)).map((s) => s.path).filter((p) => !sourcePathError(p)).map((p) => p.toLowerCase()));
  for (const rel of [...files.keys()]) {
    if (!rel.startsWith('project/') || rel === CONFIG) continue;
    const doc = rel.slice('project/'.length).toLowerCase();
    const at = path.join(root, rel.slice('project/'.length));
    // Also as the disk names it: CLAUDE~1/ can be .claude/ on Windows.
    const forms = [doc, ...PK.rels(at, root)];
    let why = null;
    if (!named.has(doc) && !folderOf(rel)) why = 'no plan names it';
    else if (forms.some(isHidden)) why = 'it is under a private path';
    else if (folders.some((f) => PK.inside(at, f))) why = 'it is in the data folder, not a plan document';
    else if (forms.some(steers)) why = 'it is a protected file, such as agent instructions, not a plan document';
    else if (folderOf(rel)) {
      // A chosen folder can be linked to a cloud drive here: it is left out, and must not stop the queue from coming back.
      const link = linkAt(root, at);
      if (link) why = `${link} here is a link to another place`;
    }
    if (!why) continue;
    files.delete(rel);
    skipped.push({ file: rel, why });
  }
}

/** The plan documents a restore would write into the project: those that are not here. What the preview lists. */
const newDocs = ({ found, root }) =>
  [...found.files.keys()].filter((rel) => rel.startsWith('project/') && rel !== CONFIG && !found.chosen.has(rel)).map((rel) => rel.slice('project/'.length)).filter((doc) => bytesAt(path.join(root, doc)) === null);

/** The chosen folders a restore would write: [{ path, files, here }], `here` of them with something at that place already. */
function newFolders({ found, root }) {
  const out = new Map();
  for (const [rel, folder] of found.chosen) {
    const row = out.get(folder) ?? { path: folder, files: 0, here: 0 };
    row.files += 1;
    if (taken(root, rel.slice('project/'.length))) row.here += 1;
    out.set(folder, row);
  }
  return [...out.values()];
}

/** What is at a place in the project: null, 'file', or 'other' (a folder, a link, or a file where one of its folders would be). */
function taken(root, rel) {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const st = fs.lstatSync(path.join(root, ...parts.slice(0, i)), { throwIfNoEntry: false });
    if (!st) return null;
    if (i === parts.length) return st.isFile() ? 'file' : 'other';
    // A link on the way is not judged here: look() left the file out, and mustLieIn() stops at one made since.
    if (st.isFile()) return 'other';
  }
  return null;
}

/** How many tasks, archived tasks and plans come back. A task in both the queue and the archive counts in the queue. */
function countsOf(queue, parsed) {
  const live = new Set(queue.tasks.map((t) => t?.id));
  const archived = new Set();
  const files = [`data/${FAM.family('queue-archive').file}`, ...[...parsed.keys()].filter((rel) => rel.startsWith(`data/${FAM.family('archive-months').dir}/`))];
  for (const rel of files) for (const t of listOf(parsed.get(rel)?.tasks)) if (!live.has(t.id)) archived.add(t.id);
  return { tasks: live.size, archived: archived.size, plans: listOf(parsed.get(PLANS)?.entries).length };
}

// ---- The queue made true for this computer ---------------------------------------------------------------------------------

/** The branches in this clone: { local, remote }, sets of names. An answer git could not give is never read as "none". */
async function branchesOf(c, root) {
  const r = await c.at(['-C', root, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']);
  if (r.code !== 0) stop('git', `git could not say which branches this clone has: ${B.said(r)}`);
  const names = r.stdout.split('\n').map((l) => l.trim());
  const under = (p) => new Set(names.filter((n) => n.startsWith(p)).map((n) => n.slice(p.length)));
  return { local: under('refs/heads/'), remote: under('refs/remotes/') };
}

const isPath = (v) => typeof v === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\|\/)[^\r\n]*$/.test(v);

/** Drops what a task remembers of places on the old computer. */
function dropPlaces(o) {
  for (const k of ['scratchpad', 'claude_fp', 'control_fp', 'review_package']) delete o[k];
  const drop = (node, k) => isPath(node[k]) && delete node[k];
  for (const x of listOf(o.attempts)) {
    delete x.work_root;
    if (isObj(x.artifacts)) for (const k of Object.keys(x.artifacts)) drop(x.artifacts, k);
  }
  for (const x of listOf(o.resumed)) drop(x, 'findings');
  for (const x of listOf(o.blocks)) drop(x, 'file');
}

/**
 * Changes the queue in place to what is true in this clone, and returns the tasks sent back to waiting: { id, why }.
 * Every open attempt is closed: its agent ran on the other computer.
 */
function fitQueue(queue, { local, remote, prefix, now }) {
  const { setStatus } = require('./logic/pick.js');
  const AT = require('./logic/attempt.js');
  const back = [];
  for (const o of listOf(queue.tasks)) {
    if (isObj(queue.archived)) delete queue.archived[o.id];
    dropPlaces(o);
    while (listOf(o.attempts).some((x) => x.state !== 'ended')) {
      const r = AT.close(o.attempts, { outcome: 'interrupted', now });
      if (r.error) break;
      o.attempts = r.attempts;
    }
    const branch = o.branch ?? `${prefix}${o.id}`;
    let why = null;
    if (o.status === 'running' || o.status === 'picked') why = `was ${o.status} on the other computer`;
    else if (o.status === 'review' && !local.has(branch)) {
      const there = [...remote].find((n) => n.endsWith(`/${branch}`));
      why = `was delivered, but its branch ${branch} is not in this clone${there ? ` (${there} has it)` : ''}`;
    }
    if (!why) continue;
    const r = setStatus(o, 'waiting', now);
    if (r.error) stop('files', `${show(o.id)} could not be set waiting: ${r.error}`);
    o.remarks = [...(Array.isArray(o.remarks) ? o.remarks : []), `${now} restored from the backup: it ${why}, so it waits again`];
    back.push({ id: o.id, why });
  }
  return back;
}

// ---- Writing it here ---------------------------------------------------------------------------------------------------------

/** What a restore would replace in this data folder: { files, tasks, running }; tasks is null when it cannot be read. */
function hereNow(folder) {
  const files = fs.existsSync(folder) ? B.dataFiles(folder).length : 0;
  const file = path.join(folder, FAM.family('queue').file);
  if (!fs.existsSync(file)) return { files, tasks: 0, running: 0 };
  try {
    const tasks = listOf(parseJson(fs.readFileSync(file, 'utf8')).tasks);
    return { files, tasks: tasks.length, running: tasks.filter((t) => t.status === 'running' || t.status === 'picked').length };
  } catch {
    return { files, tasks: null, running: 0 };
  }
}

/**
 * The data folder to restore into. With no config and no queue here (before init), the backup's config decides, or the
 * restored queue would lie where nobody looks for it. Only a folder inside the project counts. One the plan documents are
 * kept out of stops the restore: the missions are .md files, and in .claude/rules/ every agent would read them as rules.
 */
function placeFor({ found, folder, root, configFile, cfg = {}, env = process.env }) {
  const named = found.config?.dataFolder;
  if (env.QUEUE_FOLDER != null || typeof named !== 'string' || fs.existsSync(configFile) || hereNow(folder).files) return folder;
  const rel = require('./privatePaths.js').projectPath(named);
  if (typeof rel !== 'string' || !rel || leadsOut(rel)) return folder;
  const place = path.join(root, rel);
  const { isHidden, steers } = keptOut({ cfg, config: found.config });
  const names = [rel, ...require('./pathKey.js').rels(place, root)].map((f) => f.toLowerCase());
  // .ravenseat/ is protected for its hooks and its config, but .ravenseat/data is the data folder of the one-folder layout.
  // Only for that check: a private path is compared with the folder's own name.
  const forms = names.map((f) => f.replace(/^\.ravenseat\/data(?=\/|$)/, 'data'));
  const files = [...(found.files?.keys() ?? [])].filter((f) => f.startsWith('data/')).map((f) => f.slice('data/'.length).toLowerCase());
  // Asked of each folder written in, not of the file names: the default data folder takes those as they are.
  const dirs = new Set(['', ...files.map((f) => f.slice(0, f.lastIndexOf('/') + 1))]);
  const why = names.some((f) => isHidden(f) || files.some((x) => isHidden(`${f}/${x}`))) ? 'which is or holds a private path'
    : forms.some((f) => leadsOut(f) || steers(f) || [...dirs].some((d) => steers(`${f}/${d}x`))) ? 'which is a protected place, such as the folders agents read their rules from'
      : null;
  if (why) stop('path', `the settings in the backup put the queue in ${show(rel)}, ${why}. To restore into this project's own data folder, run init here first`);
  return place;
}

/** Would the backup's config, put in place, name another data folder than the one restored into? */
function namesOther({ found, folder, root, env = process.env }) {
  if (env.QUEUE_FOLDER != null) return false;
  const named = found.config?.dataFolder ?? require('./queueConfig.js').STANDARD.dataFolder;
  return typeof named !== 'string' || !require('./projectRoot.js').samePath(path.join(root, named), folder);
}

/** The first link from `file` up to `base`, `file` itself among them, as a path in `base`; null when there is none. */
function linkAt(base, file) {
  const linked = (p) => {
    try {
      return fs.lstatSync(p).isSymbolicLink();
    } catch (e) {
      // ENOTDIR: a file lies where one of its folders would be. That file is looked at further up.
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false;
      throw e;
    }
  };
  for (let p = file; path.relative(base, p) !== ''; p = path.dirname(p)) {
    if (path.dirname(p) === p) stop('path', `${file} is not in ${base}`);
    if (linked(p)) return path.relative(base, p).replace(/\\/g, '/');
  }
  return null;
}

/** Stops unless `file` lies in `base` when every link on the way is followed, and is itself no link. */
function mustLieIn(base, file) {
  const link = linkAt(base, file);
  if (link) stop('path', `${link} here is a link to another place, so nothing is written through it`);
}

const sha = (bytes) => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const bytesAt = (file) => {
  try {
    return fs.readFileSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
};

/** Copies the queue's files here to before-restore/<time>/. Returns the folder, or null when there is nothing to keep. */
function keepOld(folder, files, now) {
  if (!files.length) return null;
  const to = path.join(folder, KEPT, new Date(now).toISOString().replace(/[:.]/g, '-'));
  mustLieIn(folder, to);
  for (const f of files) {
    const at = path.join(to, f.to.slice('data/'.length));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.copyFileSync(f.from, at);
  }
  return to;
}

/**
 * The backup's log of GitHub posts with the rows of the one here added, or its own bytes when there is nothing to add. A row
 * says what was posted already, whichever computer did it, so none may be lost: it would be offered again.
 */
function joinPosts(bytes, here) {
  const rows = (b) => {
    try {
      const v = parseJson(textOf(b));
      return isObj(v?.reported) ? v : { reported: {} };
    } catch {
      return { reported: {} }; // error-ignored: read as empty, as cli/ghWrite.mjs does; the file is kept in before-restore/
    }
  };
  const mine = here ? rows(here) : { reported: {} };
  if (!Object.keys(mine.reported).length) return bytes;
  const theirs = rows(bytes);
  return Buffer.from(`${JSON.stringify({ ...theirs, ...mine, reported: { ...theirs.reported, ...mine.reported } }, null, 2)}\n`, 'utf8');
}

/** What is to be written and taken away: { puts: [{ family, path, bytes }], removes: [{ family, path }], config, docsKept }. */
function changes({ found, folder, root, configFile, old }) {
  const puts = [];
  const docsKept = [];
  let config = null;
  const bytes = found.files.get(CONFIG);
  if (bytes) {
    const here = bytesAt(configFile);
    const beside = besideOf(configFile);
    if (here === null && !namesOther({ found, folder, root })) config = { placed: configFile };
    else if (!here?.equals(bytes)) config = { beside };
    if (config) puts.push({ family: 'queue', base: path.dirname(configFile), path: config.placed ?? config.beside, bytes });
  }
  for (const [rel, b] of found.files) {
    const [top, ...rest] = rel.split('/');
    if (top === 'data') {
      const at = path.join(folder, ...rest);
      const family = familyOf(rel);
      puts.push({ family, base: folder, path: at, bytes: family === POSTS ? joinPosts(b, bytesAt(at)) : b });
    } else if (rel !== CONFIG) {
      const at = path.join(root, ...rest);
      if (found.chosen.has(rel) && taken(root, rest.join('/')) === 'other') {
        docsKept.push(rest.join('/'));
        continue;
      }
      const here = bytesAt(at);
      // A document of the project that is here is the owner's, newer or not: it stays.
      if (here === null) puts.push({ family: 'plans', base: root, path: at, bytes: b });
      else if (!here.equals(b)) docsKept.push(rest.join('/'));
    }
  }
  const PK = require('./pathKey.js');
  const places = new Set();
  for (const p of puts) {
    const key = PK.key(p.path);
    if (places.has(key)) stop('path', `the backup holds two files for the same place here, ${path.basename(p.path)}`);
    places.add(key);
  }
  const stays = [...found.stays, POSTS];
  const removes = old.filter((f) => !places.has(PK.key(f.from)) && !stays.includes(familyOf(f.to))).map((f) => ({ family: familyOf(f.to), base: folder, path: f.from }));
  return { puts, removes, config, docsKept };
}

/**
 * Puts what look() found in place, all or nothing. `step(name)` is for the tests: 'staged' (the new files lie beside their
 * places, nothing is replaced) and 'journal' (from here the next command finishes it).
 */
function putBack({ found, folder, root, configFile, waitMs, ravenseat = 'ravenseat', now = Date.now(), step = () => {} }) {
  const QL = require('./queueLock.js');
  if (path.relative(root, folder) && !path.relative(root, folder).startsWith('..') && !path.isAbsolute(path.relative(root, folder))) mustLieIn(root, folder);
  fs.mkdirSync(folder, { recursive: true });
  const lock = path.join(folder, '.lockState');
  const got = QL.acquire(lock, { waitMs });
  if (!got.ok) stop('busy', QL.heldMessage({ folder, ravenseat, ...got }).replace(/\.$/, ''));
  const store = require('./store/index.js').openStore({ folder, outerLocks: { queue: () => got.me } });
  try {
    // A commit that stopped part way is finished first: its renames would else land on top of the restored files.
    store.recover();
    const families = FAM.all().filter((f) => f.offsite).map((f) => f.name);
    try {
      store.refuseOpen(families);
    } catch (e) {
      stop('journal', e.message.replace(/\.$/, ''));
    }
    return store.withLock(() => {
      const old = B.dataFiles(folder);
      const todo = changes({ found, folder, root, configFile, old });
      for (const x of [...todo.puts, ...todo.removes]) mustLieIn(x.base, x.path);
      const kept = keepOld(folder, old, now);
      const id = `${now}-${process.pid}-${require('node:crypto').randomBytes(4).toString('hex')}`;
      const dir = path.join(folder, FAM.family('journal').dir);
      const journal = path.join(dir, `${id}.json`);
      const targets = [];
      try {
        for (const p of todo.puts) {
          const was = bytesAt(p.path);
          const before = was === null ? null : sha(was);
          const after = sha(p.bytes);
          if (before === after) continue;
          fs.mkdirSync(path.dirname(p.path), { recursive: true });
          const tmp = FB.tmpName(p.path);
          targets.push({ family: p.family, path: p.path, op: 'put', tmp, before, after });
          fs.writeFileSync(tmp, p.bytes);
          if (was !== null && /\.json$/.test(p.path)) FB.keepPrevious(p.path, { bytes: was });
        }
        for (const r of todo.removes) targets.push({ family: r.family, path: r.path, op: 'remove', before: sha(fs.readFileSync(r.path)), after: null, trash: path.join(dir, `${id}.${targets.length}.removed`) });
        step('staged');
        fs.mkdirSync(dir, { recursive: true });
        if (targets.length) FB.writeJson(journal, { version: 1, id, at: new Date(now).toISOString(), pid: process.pid, families: [...new Set(['queue', ...targets.map((t) => t.family)])], targets });
      } catch (e) {
        for (const t of targets) if (t.tmp) fs.rmSync(t.tmp, { force: true });
        throw e;
      }
      step('journal');
      const bad = store.recover().results.find((r) => r.id === id && r.outcome === 'failed');
      if (bad) stop('half', `the restore stopped part way (${bad.reason}). The next ${ravenseat} command finishes it, and ${ravenseat} doctor shows it when it cannot. The files from before are in ${kept ?? folder}`);
      return { folder, kept, config: todo.config, docsKept: todo.docsKept };
    });
  } finally {
    QL.release(lock, got.me);
  }
}

module.exports = { look, hereNow, newDocs, newFolders,placeFor, namesOther, putBack, show };
