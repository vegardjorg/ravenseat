// =============================================================
// lib/backupFolders.js: the git-ignored folders and files of the project the owner has chosen for the backup (lib/backup.js).
//
// WHY: a project keeps notes, plans and drafts git does not have, and they are lost with the disk. Nothing is chosen from the
// start. The choice is `folders` in backup.json, [{ path, all }]; a version that does not know the field passes over it.
//
// WHAT CAN BE CHOSEN is git's own answer: an ignored folder as a whole, or an ignored file at the top. whyNot() is the one
// rule for what never goes in, asked of the entry and of each name in it, so a tick on a folder never brings a key file with it.
//
// SAFETY: no link is followed, a folder that cannot be read is said (never read as empty), and git failing is a failed try.
//
// Used by: lib/backup.js, lib/backupRestore.js, cli/backup.mjs, the team plugin (hooks-examples/team/folders.mjs). Tested in: lib/__tests__/backupFolders.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PK = require('./pathKey.js');
const PP = require('./privatePaths.js');

/** The most files counted in one folder, and in one list: a count must not take minutes on a folder of a million files. */
const COUNT_MAX = 5000;
const COUNT_ALL_MAX = 20_000;
/** The most names looked at for a change. Past it the backup itself runs and finds out, once an interval. */
const LOOK_MAX = 2000;
/** How many of the names left out of one folder are given. */
const INSIDE_MAX = 10;
/** How much of a file says whether it is text. */
const HEAD_BYTES = 4096;
const LIST_MS = 60_000;

/** Does a path lead out of the folder it is put in, or into git's own, on any system? The restore stops at such a name. */
const leadsOut = (rel) => /[\\\u0000-\u001f]|^[A-Za-z]:|^\//.test(rel) || rel.split('/').some((p) => p === '' || p === '.' || p === '..' || /^(?:\.git|git~\d)$/i.test(p));
/** More names git refuses to store, though this file system can hold them: one would fail the whole backup. */
const NOT_IN_GIT = /(?:^|\/)(?:\.git[ .]*(?::|\/|$)|git~\d)/i;
const TEMP = /\.(?:tmp|swp)$|~$|^~\$/i;
/** A cache by its name. One that carries the standard's CACHEDIR.TAG is seen by that (walk). */
const CACHE = /^(?:\.[\w-]*cache|__\w+cache__)$/i;

const plain = (p) => p.normalize('NFC').toLowerCase();
const under = (p, dir) => p === dir || p.startsWith(`${dir}/`);
/** Two names of one file here: in any case where the file system folds it. */
const form = (p) => (PK.folds() ? plain(p) : p);

// ---- The choice ---------------------------------------------------------------------------------------------------------

/** The chosen entries, each path once, and the ones that are no path in the project: { list: [{ path, all }], bad: [{ file, why }] }. */
function chosen(choice) {
  const list = [];
  const bad = [];
  const raw = choice?.folders ?? [];
  if (!Array.isArray(raw)) return { list, bad: [{ file: 'folders', why: 'the list of chosen folders cannot be read' }] };
  for (const e of raw) {
    const p = PP.projectPath(e?.path);
    if (!p || leadsOut(p)) bad.push({ file: String(e?.path ?? '?').replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').slice(0, 200), why: 'it is no path in the project' });
    else if (!list.some((x) => form(x.path) === form(p))) list.push({ path: p, all: e.all === true });
  }
  return { list, bad };
}

/** The list with `path` as { path, all }, or without it (`all` null). */
function withFolder(choice, p, all) {
  const rest = chosen(choice).list.filter((x) => form(x.path) !== form(p));
  return all === null ? rest : [...rest, { path: p, all }];
}

// ---- What never goes in ---------------------------------------------------------------------------------------------------

/**
 * The rule for one project: { base, whyNot(rel, dir), headWhy({ rel, dir, inside }) }. whyNot says why a name is never copied, or
 * null; headWhy asks it of an entry itself and looks at the disk too. An entry that can be made again is one catalog.js passes
 * over or one of the config's sharedLinks. Inside a folder the owner ticked, a build/ or vendor/ is theirs: only node_modules
 * and caches stay out there. `inside`: git names the entry by itself, but it lies in a ticked folder.
 */
function rulesOf({ root, folder = null, cfg = {}, configFile = null }) {
  const base = fs.realpathSync.native(root);
  const { fileRule } = require('./secretReads.js');
  const { MADE_AGAIN } = require('./catalog.js');
  const isTmp = require('./store/families.js').isTmpName;
  const here = (p) => (p && PK.rel(p, base) ? plain(PK.rel(p, base)) : null);
  const [data, config] = [here(folder), here(configFile)];
  const hidden = PP.entries(cfg).map((e) => plain(e.path));
  const links = (Array.isArray(cfg.sharedLinks) ? cfg.sharedLinks : []).map((l) => PP.projectPath(l)).filter(Boolean).map(plain);
  const whyNot = (rel, dir) => {
    const p = plain(rel);
    const name = path.posix.basename(rel);
    if (hidden.some((h) => under(p, h))) return 'a private path';
    if (leadsOut(rel) || NOT_IN_GIT.test(rel)) return 'a name a backup cannot store';
    if (data && under(p, data)) return 'the data folder: the backup has what it needs of it';
    if (p === config) return 'the backup has it already';
    if (fileRule(name)) return 'a key file';
    if (!dir) return isTmp(name) || TEMP.test(name) ? 'a temporary file' : null;
    return /^node_modules$/i.test(name) || CACHE.test(name) ? 'can be made again' : null;
  };
  const headWhy = ({ rel, dir, inside = false }) => {
    // The choice is kept as projectPath() writes it, so a name it changes (a space at the end) could never be found again.
    const why = PP.projectPath(rel) === rel ? whyNot(rel, dir) : 'a name a backup cannot store';
    if (why) return why;
    if (dir && !inside && (MADE_AGAIN.test(`${plain(rel)}/`) || links.includes(plain(rel)))) return 'can be made again';
    const at = path.join(base, rel);
    if (fs.lstatSync(at).isSymbolicLink() || plain(path.relative(base, fs.realpathSync.native(at)).replace(/\\/g, '/')) !== plain(rel)) return 'a link to another place';
    if (!dir) return null;
    if (fs.existsSync(path.join(at, '.git'))) return 'another git repo';
    if (fs.existsSync(path.join(at, 'CACHEDIR.TAG'))) return 'can be made again';
    return worktreeFolders(base).includes(PK.key(at)) ? 'the working copies of the agents' : null;
  };
  return { base, whyNot, headWhy };
}

/** The folders git's linked worktrees lie in. */
function worktreeFolders(base) {
  const meta = path.join(base, '.git', 'worktrees');
  try {
    return fs.readdirSync(meta).map((n) => PK.key(path.dirname(path.dirname(fs.readFileSync(path.join(meta, n, 'gitdir'), 'utf8').trim()))));
  } catch {
    return []; // error-ignored: it only gives a better reason; each worktree is left out as another git repo anyway
  }
}

/**
 * Every file below a folder, by name. `on.file(rel, at)` and `on.dir(at)` may give false to stop; `on.skip(rel, why)`: a name
 * left out; `on.unread(rel, code)`: a folder that is there and cannot be read. `read`: how a folder is read (backup.js steady).
 */
function walk({ base, whyNot }, start, on, read = (f) => f()) {
  const stack = [start];
  while (stack.length) {
    const rel = stack.pop();
    const at = path.join(base, rel);
    let names;
    try {
      names = read(() => fs.readdirSync(at, { withFileTypes: true }));
    } catch (e) {
      if (e.code !== 'ENOENT') on.unread(rel, e.code);
      continue;
    }
    if (names.some((e) => /^\.git$/i.test(e.name))) {
      on.skip(rel, 'another git repo');
      continue;
    }
    if (names.some((e) => e.name === 'CACHEDIR.TAG')) {
      on.skip(rel, 'can be made again');
      continue;
    }
    if (on.dir?.(at) === false) return;
    const below = [];
    for (const e of names.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = `${rel}/${e.name}`;
      let kind = e;
      // A file a cloud drive keeps elsewhere is listed as a link on Windows; lstat knows it for a file.
      if (!e.isFile() && !e.isDirectory())
        try {
          kind = fs.lstatSync(path.join(at, e.name));
        } catch {
          continue; // error-ignored: gone since it was listed
        }
      const dir = kind.isDirectory();
      const why = kind.isSymbolicLink() ? 'a link to another place' : !dir && !kind.isFile() ? 'no ordinary file' : whyNot(r, dir);
      if (why) on.skip(r, why);
      else if (dir) below.push(r);
      else if (on.file(r, path.join(at, e.name)) === false) return;
    }
    stack.push(...below.reverse());
  }
}

/** Is a file text, by its first bytes? The same test as backup.js decode(), which reads all of it before it is copied. */
function looksText(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(HEAD_BYTES);
    const head = b.subarray(0, fs.readSync(fd, b, 0, HEAD_BYTES, 0));
    return (head[0] === 0xff && head[1] === 0xfe) || !head.includes(0);
  } finally {
    fs.closeSync(fd);
  }
}

// ---- What git ignores -------------------------------------------------------------------------------------------------------

/**
 * What git ignores in the project: [{ rel, dir }], a folder it ignores as a whole as one entry. `at(args, o)`: one git call
 * (backup.js caller). No answer is an error, never "nothing": the chosen folders would leave the repo.
 */
async function ignored(at, root) {
  const r = await at(['-C', root, 'ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z'], { ms: LIST_MS });
  if (r.code !== 0) {
    const B = require('./backup.js');
    throw new B.BackupError(r.timedOut ? 'time' : 'git', `git could not say which folders it ignores: ${r.timedOut ? 'it took too long' : B.said(r)}`);
  }
  const all = r.stdout.split('\0').filter(Boolean).map((p) => ({ rel: p.replace(/\/$/, ''), dir: p.endsWith('/') }));
  // git names a folder and also what lies in it when a pattern such as notes/* ignores each file.
  const dirs = new Set(all.filter((x) => x.dir).map((x) => x.rel));
  const covered = (rel) => {
    for (let up = path.posix.dirname(rel); up !== '.'; up = path.posix.dirname(up)) if (dirs.has(up)) return true;
    return false;
  };
  return all.filter((x) => !covered(x.rel));
}

/**
 * What of git's list a chosen path stands for: itself, itself in a folder that is now ignored as a whole, or, when git has
 * started to track some of it, the rest. A string: why there is nothing.
 */
function sourcesOf(items, p, base) {
  const f = form(p);
  const same = items.find((x) => form(x.rel) === f);
  if (same) return [same];
  const below = items.filter((x) => under(form(x.rel), f));
  if (below.length) return below.map((x) => ({ ...x, inside: true }));
  let st;
  try {
    st = fs.lstatSync(path.join(base, p));
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return 'it is not there any more';
    throw e;
  }
  return items.some((x) => x.dir && under(f, form(x.rel))) ? [{ rel: p, dir: st.isDirectory() }] : 'git does not ignore it any more';
}

/**
 * The files of the chosen folders for one backup: { files: [{ from, to, folder, all }], folders: [{ path, all }], leftOut:
 * [{ file, why }], unread: [name], mayKeep }. leftOut: chosen, but not in this backup. unread: there, and could not be read;
 * of the repo's last copy of such a folder only what mayKeep(name) allows stays, so a path made private since then goes.
 * `skip(rel, why)`: each name in a chosen folder that never goes in.
 */
async function take({ at, root, folder, cfg, configFile, choice, read, skip = () => {} }) {
  const { list, bad } = chosen(choice);
  const got = { files: [], folders: [], leftOut: bad.map((x) => ({ ...x, file: `project/${x.file}` })), unread: [], mayKeep: () => false };
  if (!list.length) return got;
  const rules = rulesOf({ root, folder, cfg, configFile });
  got.mayKeep = (name) => name.startsWith('project/') && !rules.whyNot(name.slice('project/'.length), false);
  const items = await ignored(at, root);
  const left = (rel, why) => got.leftOut.push({ file: `project/${rel}`, why });
  for (const { path: p, all } of list) {
    const unread = (rel, code) => {
      left(rel, `could not be read (${code})`);
      got.unread.push(`project/${rel}`);
    };
    const file = (rel, from) => {
      got.files.push({ from, to: `project/${rel}`, folder: p, all });
    };
    try {
      const from = sourcesOf(items, p, rules.base);
      if (typeof from === 'string') {
        left(p, from);
        continue;
      }
      got.folders.push({ path: p, all });
      for (const s of from) {
        const why = rules.headWhy(s);
        if (why) left(s.rel, why);
        else if (s.dir) walk(rules, s.rel, { file, skip, unread }, read);
        else file(s.rel, path.join(rules.base, s.rel));
      }
    } catch (e) {
      if (!e.code) throw e;
      if (e.code !== 'ENOENT') unread(p, e.code);
    }
  }
  return got;
}

/** Has something in a chosen folder changed? `newer(path)` looks at a time. No file is read and git is not asked. */
function changed({ root, folder, configFile, choice }, newer) {
  const { list } = chosen(choice);
  if (!list.length) return false;
  let left = LOOK_MAX;
  let yes = false;
  const look = (at) => {
    left -= 1;
    yes ||= left < 0 || newer(at);
    return !yes;
  };
  const rules = rulesOf({ root, folder, configFile });
  for (const { path: p } of list) {
    const at = path.join(rules.base, p);
    look(at);
    if (!yes && fs.existsSync(at) && fs.lstatSync(at).isDirectory()) walk(rules, p, { file: (_, f) => look(f), dir: look, skip: () => {}, unread: () => (yes = true) });
    if (yes) return true;
  }
  return false;
}

// ---- The list the owner chooses from ------------------------------------------------------------------------------------------

/** How many files these are and how large, in words: "12 text files, 3.4 MB". None found before the count stopped is no number. */
function words({ files, bytes }, kind, more) {
  if (more && !files) return `${kind} files not counted`;
  return `${more ? 'more than ' : ''}${files} ${kind} file${files === 1 ? '' : 's'}${files ? `, ${require('./backup.js').sizeText(bytes)}` : ''}`;
}

/**
 * What is in these entries: { text, other: { files, bytes, words }, more, big, inside, insideMore }. `inside`: the names in it
 * that never go in. `left`: what may still be counted in all.
 */
function measure(rules, from, left) {
  const { MAX_FILE } = require('./backup.js');
  const m = { text: { files: 0, bytes: 0 }, other: { files: 0, bytes: 0 }, more: false, big: [], inside: [], insideMore: 0 };
  const out = (p, why) => {
    if (m.inside.length < INSIDE_MAX) m.inside.push({ path: p, why });
    else m.insideMore += 1;
  };
  const unread = (p, code) => out(p, `cannot be read now (${code})`);
  let n = Math.min(COUNT_MAX, left.files);
  const file = (rel, at) => {
    if (n <= 0) {
      m.more = true;
      return false;
    }
    n -= 1;
    left.files -= 1;
    try {
      const { size } = fs.statSync(at);
      const kind = looksText(at) ? m.text : m.other;
      kind.files += 1;
      kind.bytes += size;
      if (size > MAX_FILE) m.big.push(rel);
    } catch (e) {
      if (e.code !== 'ENOENT') unread(rel, e.code);
    }
    return true;
  };
  for (const s of from) {
    const why = rules.headWhy(s);
    if (why) out(s.rel, why);
    else if (s.dir) walk(rules, s.rel, { file, skip: out, unread });
    else file(s.rel, path.join(rules.base, s.rel));
  }
  for (const [kind, name] of [['text', 'text'], ['other', 'other']]) m[kind].words = words(m[kind], name, m.more);
  return m;
}

/**
 * The folders and files the owner can choose from, the chosen ones among them: [{ path, dir, chosen, all, why, ... }], the
 * ones with `why` last. why: it cannot be chosen, or it is chosen and not in the next backup. The others carry measure().
 * `only`: this path alone. `countMax`: the most files counted in all.
 */
async function rows({ at, root, folder, cfg, configFile, choice, only = null, countMax = COUNT_ALL_MAX }) {
  const { list } = chosen(choice);
  const rules = rulesOf({ root, folder, cfg, configFile });
  const items = await ignored(at, root);
  const wanted = (p) => only === null || form(p) === form(only);
  const mine = (p) => list.find((x) => form(x.path) === form(p));
  const left = { files: countMax };
  const row = (p, dir, from) => {
    const c = mine(p);
    const head = { path: p, dir, chosen: !!c, all: c?.all === true };
    let why;
    try {
      why = typeof from === 'string' ? from : from.length === 1 ? rules.headWhy(from[0]) : null;
    } catch (e) {
      why = `cannot be read now (${e.code ?? 'error'})`;
    }
    return why ? { ...head, why } : { ...head, why: null, ...measure(rules, from, left) };
  };
  const out = items.filter((x) => (x.dir || !x.rel.includes('/')) && wanted(x.rel)).map((x) => row(x.rel, x.dir, [x]));
  for (const { path: p } of list) {
    if (!wanted(p) || out.some((r) => form(r.path) === form(p))) continue;
    out.push(row(p, true, sourcesOf(items, p, rules.base)));
  }
  return out.sort((a, b) => !!a.why - !!b.why || (a.path < b.path ? -1 : 1));
}

module.exports = { leadsOut, chosen, withFolder, rulesOf, walk, looksText, take, changed, rows, form, under, COUNT_MAX };
