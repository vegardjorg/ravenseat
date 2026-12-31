// folders.mjs: the git-ignored folders the owner shares with the team, both ways. The list of folders and the rule for what may
// go in are the backup's own (lib/backupFolders.js), and share.mjs side() is the way to the team's repo.
//
// How no text is lost: for each file the version last exchanged is remembered by its git hash, and decide() is the one place
// that says what happens. A file here is written over only when it is that very version, read again right before. Otherwise the
// colleague's version is put beside it. Nothing here deletes a file of the user's.
// What comes from the repo is data from others: whyNotShared() judges each path, going out and coming in, git is asked about each
// file before it is written, and put() follows no link.
// Limit: a program that changes a file between the last read and the rename, a moment later, is not seen.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { Fault, core, isName } from './share.mjs';

const FORMAT = 1;
const FILES = 'files/';
const PEOPLE = /^people\/([a-z0-9][a-z0-9-]{0,31})\.([a-z0-9]{8})\.json$/;
export const LIMITS = Object.freeze({ file: 2 ** 20, files: 2000, folder: 50 * 2 ** 20, round: 20 * 2 ** 20 });
const EXCHANGE_MS = 60_000;
/** A file changed this shortly before it was read can change again within the same time stamp, so its hash is not kept. */
const FRESH_MS = 2000;
const NAMED_MAX = 50;
/** What a file another program holds gives. It is tried again at the next look. */
const HELD = new Set(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY']);

/** The hash git gives a file with this content, so a version in the repo is compared without getting it. */
export const shaOf = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
/** Two names of one file on Windows or a Mac are one file for the team, on every system. */
const keyOf = (p) => p.normalize('NFC').toLowerCase();
const under = (p, dir) => p === dir || p.startsWith(`${dir}/`);
/** "a.md is", or "a.md, b.md are", for a line to the user. */
const named = (list) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''} ${list.length === 1 ? 'is' : 'are'}`;
/**
 * Did this computer send the file, going by what is remembered of it? byMe: a send went through. trying: the hash of one whose
 * answer may never have come, so it is mine when that very version lies in the repo.
 */
const isMine = (was, sha) => Boolean(was?.byMe || (was?.trying && was.trying === sha));
/** The path and each folder above it. */
const upwards = (p) => p.split('/').map((_, i, all) => all.slice(0, all.length - i).join('/'));

// ---- What is never shared ----------------------------------------------------------------------------------------------------

// eslint-disable-next-line no-misleading-character-class
const ODD = /[<>:"|?*\\\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/u;
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[\d\u00b9\u00b2\u00b3])(?:[ .]|$)/i;
const SHORT_NAME = /~\d+(?:\.|$)/; // CLAUDE~1.MD opens CLAUDE.local.md on Windows
const AGENT_FILE = /^(?:claude|agents?|gemini|skill|qwen|copilot-instructions)(?:\.[^/]+)*\.md$|\.mdc$|\.(?:instructions|prompt|agent)\.md$/;
const KEY_NAME = /^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:ppk|p12|pfx|jks|keystore|kdbx|gpg)$/;
const KEY_TEXT = /^\s*(?:-----BEGIN [A-Z ]*PRIVATE KEY|PuTTY-User-Key-File)/;
/** Characters no text file has. A colour code of a log (0x1b) may be there. */
// eslint-disable-next-line no-control-regex
const BINARY = /[\0-\x08\x0e-\x1a\x1c-\x1f]/;
/** A stricter fold than any file system's: a name that some system takes for CLAUDE.md is that name here. */
const strict = (s) => s.normalize('NFKC').toUpperCase().toLowerCase();

/** Why this path is no name for a file on every system, or null. */
export function whyOdd(rel) {
  const bad = rel.length > 400 || rel.split('/').some((n) => !n || n === '.' || n === '..' || Buffer.byteLength(n) > 200 || ODD.test(n) || /^ |[ .]$/.test(n) || DEVICE.test(n) || SHORT_NAME.test(n));
  return bad ? 'a name that is not the same file on every system' : null;
}

/**
 * Why a file is neither sent nor taken in, or null. The same rule both ways. `entry`: the ticked folder it lies in;
 * `rules`: backupFolders.js rulesOf(), with the private paths, the key files and what can be made again.
 */
export function whyNotShared(rules, entry, rel) {
  const odd = whyOdd(rel);
  if (odd) return odd;
  if (!under(keyOf(rel), keyOf(entry))) return 'it is outside the folder';
  const names = strict(rel).split('/');
  // Any dot name, the ticked folder's own too: a list of the programs that have one is never whole.
  if (names.some((n) => n.startsWith('.'))) return 'a name that starts with a dot, as a settings file or folder of a program does';
  if (AGENT_FILE.test(names.at(-1))) return 'an instruction file for agents';
  if (KEY_NAME.test(names.at(-1))) return 'a key file';
  for (const [i, p] of upwards(rel).entries()) {
    const why = rules.whyNot(p, i > 0) ?? rules.whyNot(strict(p), i > 0);
    if (why) return why;
  }
  return null;
}

/** Why a folder or file cannot be ticked, by its path alone, or null. */
function whyNotTicked(rules, { path: p, dir }) {
  return dir ? whyNotShared(rules, p, `${p}/x`) : whyNotShared(rules, p, p);
}

// ---- What happens to one file --------------------------------------------------------------------------------------------------

/**
 * What to do with one file. Hashes: `here` { raw: as it is, sent: with its known keys masked }, or null when it is gone from
 * here; `base`: the version last exchanged; `there`: the repo's; each null for none. `waiting`: their version that lies beside
 * mine since both changed, { theirs, beside: is it still there }.
 * @returns {'same'|'send'|'write'|'both'|'wait'|'drop'|'keep'|'forget'} same: nothing to do; write: theirs over mine, which is
 *   the version last exchanged; both: theirs beside mine; drop: I deleted it, so it leaves the shared set; keep: someone else
 *   took it out, and mine stays and is not sent again; forget: gone everywhere
 */
export function decide({ here, base = null, there, waiting = null }) {
  if (!here) {
    if (!there) return 'forget';
    return there === base ? 'drop' : 'write';
  }
  const is = (sha) => sha !== null && (here.raw === sha || here.sent === sha);
  if (!there) return is(base) ? 'keep' : 'send';
  if (is(there)) return 'same';
  if (there === base) return 'send';
  // Mine holds a key that theirs has masked: writing theirs over it would lose the key.
  if (here.raw === base) return 'write';
  if (waiting?.theirs !== there) return 'both';
  return waiting.beside ? 'wait' : 'send';
}

/** notes.md and kari: notes.kari.md, and notes.kari-2.md for n 2. */
export function besideName(rel, by, n = 1) {
  const ext = path.posix.extname(rel);
  return `${rel.slice(0, rel.length - ext.length)}.${by}${n > 1 ? `-${n}` : ''}${ext}`;
}

// ---- The files here -------------------------------------------------------------------------------------------------------------

/** This one file is left as it is, with the reason. The others go on. */
class Left extends Error {}

const statOf = (at) => {
  try {
    return fs.lstatSync(at);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  }
};

/**
 * Writes a file in the project through a temporary one. expected: the hash the file has now, or null when none may be there.
 * No link is followed. Throws Left when what is there is something else.
 */
export function put(base, rel, bytes, expected) {
  const names = rel.split('/');
  let dir = base;
  for (const n of names.slice(0, -1)) {
    dir = path.join(dir, n);
    const st = statOf(dir);
    if (!st) fs.mkdirSync(dir);
    else if (!st.isDirectory()) throw new Left('a link or a file is where its folder should be');
  }
  const at = path.join(dir, names.at(-1));
  const temp = path.join(dir, `.${randomBytes(6).toString('hex')}.ravenseat.tmp`);
  try {
    fs.writeFileSync(temp, bytes, { flag: 'wx' });
    if (expected === null) {
      try {
        fs.linkSync(temp, at); // a rename would write over a file that came there just now
      } catch (e) {
        if (e.code === 'EEXIST') throw e;
        fs.copyFileSync(temp, at, fs.constants.COPYFILE_EXCL); // a disk without hard links
      }
      return;
    }
    const st = statOf(at);
    if (!st?.isFile() || shaOf(fs.readFileSync(at)) !== expected) throw new Left('it was changed just now');
    fs.chmodSync(temp, st.mode);
    core('stateFile.js').renameWithRetry(temp, at);
  } catch (e) {
    if (e.code === 'EEXIST') throw new Left('another file came there just now');
    throw e;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** A reason in words for a file that could not be read or written, or the error again when it is about no file. */
function whyFailed(e) {
  if (e instanceof Left) return `${e.message}. It is tried again at the next look`;
  if (!e.code) throw e;
  if (HELD.has(e.code)) return `another program holds it (${e.code}). It is tried again at the next look`;
  return e.code === 'ENOSPC' ? 'the disk is full' : `it could not be read or written (${e.code})`;
}

// ---- The exchange --------------------------------------------------------------------------------------------------------------

/**
 * The shared folders of this checkout.
 * @param {{ share: object, side?: object, folder: string, cfg?: object, configFile?: string|null, now?: () => number }} o
 *   folder: the queue's data folder; side: the way to the repo (a test's own)
 */
export function openFolders({ share, side = share.side('folders'), folder, cfg = {}, configFile = null, now = Date.now }) {
  const B = core('backup.js');
  const BF = core('backupFolders.js');
  const { root } = share;
  const at = (args, { ms, ...o } = {}) => share.git(args, { timeoutMs: ms, ...o });
  function rulesNow() {
    const bad = B.configProblem(cfg);
    if (bad) throw new Fault(`${bad}, so the private paths are not known and no folder was exchanged`);
    return BF.rulesOf({ root, folder, cfg, configFile });
  }

  /** What is remembered here. Files go by keyOf(path). */
  function load() {
    const s = side.read();
    if (s && s.format !== FORMAT) throw new Fault(`what is remembered of the shared folders here is from another version of Ravenseat, so nothing was exchanged`);
    return {
      format: FORMAT, computer: randomBytes(4).toString('hex'), seen: false, folders: [], offers: [], leftOut: [], leftOutMore: 0, lastExchange: null, lastFault: null, ...s,
      files: new Map((s?.files ?? []).map((f) => [keyOf(f.path), f])),
      copies: new Map(s?.copies ?? []),
    };
  }
  const save = (s) => side.write({ ...s, files: [...s.files.values()], copies: [...s.copies] });

  /** What is in a file, judged the same going out and coming in: backup.js decode(), or { why } it is not shared. */
  function textOf(bytes) {
    if (bytes.length > LIMITS.file) return { why: 'over 1 MB' };
    const d = B.decode(bytes);
    if (!d || BINARY.test(d.text)) return { why: 'it is no text' };
    return KEY_TEXT.test(d.text) ? { why: 'a key file' } : d;
  }

  /** A file as it is and as it would be sent: { raw, sent, bytes }, or { why }. */
  function readFile(rel, from, keys) {
    const bytes = fs.readFileSync(from);
    const d = textOf(bytes);
    if (d.why) return d;
    const { text } = B.maskFile(rel, d.text, keys);
    if (keys.some((k) => text.includes(k))) return { why: 'it still held a key' };
    const out = d.encode(text);
    return { raw: shaOf(bytes), sent: shaOf(out), bytes: out };
  }

  /**
   * The files here in the ticked folders: { here: key -> { path, raw, sent, size, mtime }, shut: keys that nothing is done to, with
   * all below them, state: ticked path -> why the whole folder is left alone, or null }. A name that is left out is shut and not
   * missing, so it is never taken for deleted.
   */
  async function scan(s, keys) {
    const got = { here: new Map(), shut: new Set(), state: new Map(), left: [] };
    const out = (rel, why) => {
      got.left.push({ path: rel, why });
      got.shut.add(keyOf(rel));
    };
    if (!s.folders.length) return got;
    const rules = rulesNow();
    const there = s.folders.filter((f) => statOf(path.join(rules.base, f.path)));
    const taken = await BF.take({ at, root, folder, cfg, configFile, choice: { folders: there.map((f) => ({ path: f.path, all: false })) }, read: (f) => f(), skip: out });
    const relOf = (x) => x.file.slice('project/'.length);
    for (const x of taken.leftOut) out(relOf(x), x.why);
    for (const f of s.folders) {
      const sum = { files: 0, bytes: 0, over: 0 };
      for (const t of taken.files.filter((x) => x.folder === f.path)) {
        const rel = t.to.slice('project/'.length);
        const key = keyOf(rel);
        const why = whyNotShared(rules, f.path, rel);
        if (why) {
          out(rel, why);
          continue;
        }
        if (got.here.has(key)) {
          if (got.here.get(key).path !== rel) got.left.push({ path: rel, why: 'only its case differs from another file' });
          continue;
        }
        try {
          const st = fs.statSync(t.from);
          sum.files += 1;
          sum.bytes += st.size;
          if (sum.files > LIMITS.files || sum.bytes > LIMITS.folder) {
            sum.over += 1;
            got.shut.add(key);
            continue;
          }
          const was = s.files.get(key);
          const known = was?.raw && was.size === st.size && was.mtime === st.mtimeMs;
          const r = known ? was : st.size > LIMITS.file ? { why: 'over 1 MB' } : readFile(rel, t.from, keys);
          if (r.why) out(rel, r.why);
          else got.here.set(key, { path: rel, from: t.from, raw: r.raw, sent: r.sent, size: st.size, mtime: now() - st.mtimeMs > FRESH_MS ? st.mtimeMs : null });
        } catch (e) {
          out(rel, whyFailed(e));
        }
      }
      if (sum.over) got.left.push({ path: f.path, why: `it is over the limit of ${LIMITS.files} files and 50 MB, so ${sum.over} files are left out` });
      const key = keyOf(f.path);
      const any = [...got.here.keys(), ...got.shut].some((k) => under(k, key));
      const had = [...s.files.entries()].some(([k, x]) => under(k, key) && x.base && !x.out);
      const whole = taken.leftOut.find((x) => keyOf(relOf(x)) === key);
      got.state.set(f.path, whole ? whole.why : !any && had ? `it is empty or not here any more, so nothing is taken for deleted. To get it again: ravenseat team folders remove "${f.path}", then add` : null);
    }
    return got;
  }

  /**
   * What the repo has: the people with their folders, and the files by key for `folders`, each with why it is not taken in.
   * barred: the ones that whyNotShared() keeps out by their path.
   */
  function readView(view, folders) {
    const json = (bytes) => {
      try {
        return core('stateFile.js').parseJson(bytes.toString('utf8'));
      } catch {
        return null; // error-ignored: shown as unreadable, or refused below
      }
    };
    const head = view.tip ? json(view.texts.get('folders.json') ?? Buffer.alloc(0)) : null;
    if (view.tip && !Number.isInteger(head?.format)) throw new Fault('the shared folders have no readable folders.json in the repo, so nothing was exchanged');
    if (head && head.format > FORMAT) throw new Fault('the shared folders need a newer Ravenseat: update it first. Nothing was exchanged');
    if (head && head.project !== share.project) throw new Fault('the shared folders in this repo are of another project. Nothing was exchanged');
    const people = [...view.files.keys()].flatMap((file) => {
      const m = PEOPLE.exec(file);
      if (!m) return [];
      const raw = view.texts.has(file) ? json(view.texts.get(file)) : null;
      const ok = raw?.format === FORMAT && Array.isArray(raw.folders);
      const list = ok ? raw.folders.filter((f) => typeof f?.path === 'string').slice(0, 200).map((f) => ({ path: f.path, dir: f.dir !== false })) : [];
      return [{ file, name: m[1], computer: m[2], ok, folders: list }];
    });
    const rules = folders.length ? rulesNow() : null;
    const files = new Map();
    const left = [];
    const barred = [];
    const sums = new Map(folders.map((f) => [f.path, { files: 0, bytes: 0 }]));
    for (const [file, x] of [...view.files].filter(([f]) => f.startsWith(FILES)).sort(([a], [b]) => (a < b ? -1 : 1))) {
      const rel = file.slice(FILES.length);
      const key = keyOf(rel);
      const f = folders.find((y) => under(key, keyOf(y.path)));
      if (!f) continue;
      const sum = sums.get(f.path);
      const rule = whyNotShared(rules, f.path, rel);
      if (rule) barred.push({ key, file, sha: x.sha, why: rule });
      let why = rule ?? (x.plain ? null : 'it is no ordinary file') ?? (x.size > LIMITS.file ? 'over 1 MB' : null);
      if (!why && files.has(key)) why = 'only its case differs from another file';
      if (!why && (++sum.files > LIMITS.files || (sum.bytes += x.size) > LIMITS.folder)) why = 'the folder is over the limit';
      // An odd name is shown without what could change the terminal.
      if (why) left.push({ path: rel.replace(/[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/gu, '?').slice(0, 200), why: `from the team: ${why}` });
      // name: in the repo. path: here, where the ticked folder can be written with other capitals.
      const local = [...f.path.split('/'), ...rel.split('/').slice(f.path.split('/').length)].join('/');
      if (!files.has(key)) files.set(key, { name: rel, path: local, sha: x.sha, why });
    }
    return { people, files, left, barred };
  }

  /** The offers of the others, for the list. */
  function offersOf(view, people, s) {
    const sized = [...view.files].filter(([f]) => f.startsWith(FILES)).map(([f, x]) => [keyOf(f.slice(FILES.length)), x.size]);
    return people.filter((p) => p.computer !== s.computer).flatMap((p) =>
      p.folders.filter((f) => !whyOdd(f.path)).map((f) => {
        const in_ = sized.filter(([k]) => under(k, keyOf(f.path)));
        return { name: p.name, computer: p.computer, path: f.path, dir: f.dir, files: in_.length, bytes: in_.reduce((n, [, size]) => n + size, 0) };
      }),
    );
  }

  /** Of these paths, the ones git ignores one by one. A tracked file is not among them. */
  async function ignoredOf(rels) {
    if (!rels.length) return new Set();
    const r = await at(['-C', root, 'check-ignore', '-z', '--stdin'], { ms: 30_000, input: rels.map((p) => `${p}\0`).join('') });
    if (r.code !== 0 && r.code !== 1) throw new Fault(`git could not say what it ignores, so nothing was written: ${B.said(r)}`);
    return new Set(r.stdout.split('\0').filter(Boolean));
  }

  /**
   * One exchange: sends what changed here, then writes what changed there. The files here are written after the send, so a send that is
   * refused has changed nothing. A process that ends half way is put right by the next one: a file that is the same on both
   * sides is `same`, whoever wrote it.
   * @param {{ until?: number, leaving?: boolean }} [o] leaving: only takes this computer's name away
   * @returns {Promise<{ news: string[] }>} lines about what the user should know, each said once
   */
  async function exchange({ until = now() + EXCHANGE_MS, leaving = false } = {}) {
    return side.exclusive(async () => {
      const s = load();
      try {
        const news = await exchanged(s, until, leaving);
        s.lastExchange = new Date(now()).toISOString();
        s.lastFault = null;
        save(s);
        return { news };
      } catch (e) {
        s.lastFault = e.message;
        try {
          save(s);
        } catch {
          // error-ignored: a full disk, say; what went wrong first is what is told
        }
        throw e;
      }
    });
  }

  async function exchanged(s, until, leaving) {
    const folders = leaving ? [] : s.folders;
    const keys = B.ownKeys(folder);
    const local = await scan({ ...s, folders }, keys);
    const mine = `people/${share.me()}.${s.computer}.json`;
    const beside = (w) => (w ? { theirs: w.theirs, beside: statOf(path.join(root, w.copy)) !== null } : null);

    const { value: plan, tip } = await side.exchange(async (view) => {
      if (!view.tip && s.seen && folders.length) throw new Fault('the shared folders are not in the repo any more. If they were removed on purpose, remove each one here too: ravenseat team folders remove <path>. To add them again sends your own copies, so first take out of them what the team is not to have');
      const { people, files: there, left, barred } = readView(view, folders);
      const files = {};
      // What I sent and a rule keeps out now, such as a path made private since, leaves the newest commit, as in a backup (mayKeep).
      // What I only received stays there: my private paths are no rule for the others.
      const hidden = barred.filter((x) => isMine(s.files.get(x.key), x.sha));
      for (const x of hidden) files[x.file] = null;
      const todo = [];
      const later = { bytes: 0 };
      const old = people.find((p) => p.file === mine);
      // Ticked again after everyone had left it: what was last exchanged is no sign that someone took a file out.
      const anew = folders.filter((f) => !old?.folders.some((x) => keyOf(x.path) === keyOf(f.path)) && ![...there.keys()].some((k) => under(k, keyOf(f.path))));
      for (const key of new Set([...local.here.keys(), ...there.keys(), ...s.files.keys()])) {
        const f = folders.find((x) => under(key, keyOf(x.path)));
        if (!f || local.state.get(f.path) || upwards(key).some((k) => local.shut.has(k)) || there.get(key)?.why) continue;
        const [here, theirs, was] = [local.here.get(key) ?? null, there.get(key) ?? null, s.files.get(key) ?? null];
        if (s.copies.has(key) && !theirs) continue; // a colleague's version beside mine is not sent on
        const act = decide({ here, base: anew.includes(f) ? null : (was?.base ?? null), there: theirs?.sha ?? null, waiting: beside(was?.waiting) });
        if (!here && act !== 'forget' && statOf(path.join(root, was?.path ?? theirs.path))) {
          left.push({ path: was?.path ?? theirs.path, why: 'what is there on this computer is not shared' });
          continue;
        }
        const row = { key, entry: f.dir ? f.path : null, act, here, theirs, was, path: here?.path ?? was?.path ?? theirs.path };
        if (act === 'send') {
          // In git a name is a file or a folder, never both: this file would take the place of a colleague's.
          const inTheWay = !theirs && (upwards(key).slice(1).some((k) => there.has(k)) || [...there.keys()].some((k) => k.startsWith(`${key}/`)));
          if (inTheWay) {
            left.push({ path: row.path, why: 'a colleague has a folder where you have a file, or the other way' });
            continue;
          }
          if (later.bytes > LIMITS.round) continue; // the rest at the next look
          let r;
          try {
            r = readFile(here.path, here.from, keys);
          } catch (e) {
            r = { why: whyFailed(e) };
          }
          if (r.why) {
            left.push({ path: row.path, why: r.why });
            continue;
          }
          later.bytes += r.bytes.length;
          row.sent = r.sent;
          files[`${FILES}${theirs?.name ?? here.path}`] = r.bytes;
        } else if (act === 'drop') files[`${FILES}${theirs.name}`] = null;
        todo.push(row);
      }
      // Who has which folder. What I had and nobody has any more leaves the repo with me, so a new tick begins clean.
      const list = folders.map(({ path: p, dir }) => ({ path: p, dir }));
      if (!list.length ? old : JSON.stringify(old?.folders) !== JSON.stringify(list)) {
        files[mine] = list.length ? { format: FORMAT, name: share.me(), folders: list } : null;
        const others = people.filter((p) => p !== old);
        const gone = (old?.folders ?? []).filter((f) => !list.some((x) => keyOf(x.path) === keyOf(f.path)));
        const has = [...list, ...others.flatMap((p) => p.folders)].map((f) => keyOf(f.path));
        if (gone.length && others.every((p) => p.ok))
          for (const file of view.files.keys()) {
            const key = file.startsWith(FILES) ? keyOf(file.slice(FILES.length)) : null;
            if (key && gone.some((f) => under(key, keyOf(f.path))) && !has.some((f) => under(key, f))) files[file] = null;
          }
      }
      if (Object.keys(files).length) {
        if (!view.tip) files['folders.json'] = { format: FORMAT, project: share.project };
        if (Object.values(files).some((v) => Buffer.isBuffer(v))) await share.checkRepo(share.url()); // a repo made public since the join gets nothing
        const sends = todo.filter((r) => r.act === 'send');
        for (const r of sends) s.files.set(r.key, { path: r.path, ...r.was, trying: r.sent });
        if (sends.length) save(s); // before the send, whose answer may never come
      }
      return { files, value: { todo, anew, hidden, left: [...local.left, ...left], offers: offersOf(view, people, s) } };
    }, { until });

    if (tip) s.seen = true;
    else if (!leaving) {
      // The branch was removed, and no folder is ticked here: what was exchanged on it says nothing about a new one.
      s.seen = false;
      s.files.clear();
    }
    s.offers = plan.offers;
    // Also for a file this round passed over, or the next one would take it for a file that someone took out.
    for (const key of [...s.files.keys()]) if (plan.anew.some((f) => under(key, keyOf(f.path)))) s.files.delete(key);
    for (const x of plan.hidden) s.files.delete(x.key);
    const news = settle(s, plan.todo);
    if (plan.hidden.length) news.push(`${named(plan.hidden.map((x) => x.file.slice(FILES.length)))} taken out of what the team shares: ${plan.hidden[0].why}. What was sent stays in the repo's history, and the others keep their copy`);
    save(s);
    if (!leaving) await takeIn(s, plan, { tip, until, news });
    const left = [...plan.left, ...[...local.state].filter(([, why]) => why).map(([p, why]) => ({ path: p, why }))];
    const once = [...new Map(left.map((x) => [x.path, x])).values()];
    s.leftOut = once.slice(0, NAMED_MAX);
    s.leftOutMore = once.length - s.leftOut.length;
    for (const [key, x] of s.copies) if (!statOf(path.join(root, x.path))) s.copies.delete(key);
    return news;
  }

  /** What is known now for each file that is not to be written here. */
  function settle(s, todo) {
    const out = [];
    for (const { key, act, here, theirs, was, path: rel, sent } of todo) {
      const now_ = here ? { path: rel, raw: here.raw, sent: here.sent, size: here.size, mtime: here.mtime } : null;
      if (act === 'forget' || act === 'drop') s.files.delete(key);
      else if (act === 'same') s.files.set(key, { ...now_, base: theirs.sha, byMe: isMine(was, theirs.sha) });
      else if (act === 'send') s.files.set(key, { ...now_, base: sent, byMe: true });
      else if (act === 'keep') {
        s.files.set(key, { ...now_, base: was.base, byMe: was.byMe, out: true });
        if (!was.out) out.push(rel);
      } else if (now_) s.files.set(key, { ...was, ...now_, base: was?.base ?? null });
    }
    if (!out.length) return [];
    return [`${named(out)} not shared any more: someone else deleted or took out what they had. Your own copy stays`];
  }

  /** Writes the colleagues' versions here: over the version last exchanged, or beside a file that was changed here too. */
  async function takeIn(s, plan, { tip, until, news }) {
    const rows = plan.todo.filter((r) => r.act === 'write' || r.act === 'both');
    if (!rows.length) return;
    const { base } = rulesNow();
    const left = (r, why) => plan.left.push({ path: r.path, why });
    const ignored = await ignoredOf(rows.map((r) => r.path));
    for (const r of rows.filter((x) => !ignored.has(x.path))) left(r, 'git does not ignore it here, so it would land in the project\'s repo');
    const good = rows.filter((x) => ignored.has(x.path));
    while (good.length && now() < until) {
      const part = good.splice(0, 20); // each is at most 1 MB
      const texts = await side.contents(part.map((r) => r.theirs.sha));
      for (const [i, r] of part.entries()) {
        const bytes = texts[i];
        const { why } = textOf(bytes);
        if (why) {
          left(r, `from the team: ${why}`);
          continue;
        }
        try {
          if (r.act === 'write') {
            put(base, r.path, bytes, r.here?.raw ?? null);
            s.files.set(r.key, { path: r.path, base: r.theirs.sha, byMe: isMine(r.was, r.theirs.sha) });
          } else await putBeside(s, r, bytes, { base, tip, news });
        } catch (e) {
          left(r, whyFailed(e));
        }
      }
    }
  }

  async function putBeside(s, r, bytes, { base, tip, news }) {
    const by = (await side.lastBy(`${FILES}${r.theirs.name}`, tip)) ?? 'colleague';
    let copy;
    for (let n = 1; !copy; n += 1) {
      const name = besideName(r.path, isName(by) ? by : 'colleague', n);
      const st = statOf(path.join(base, name));
      const known = s.copies.get(keyOf(name));
      const sha = st?.isFile() && st.size <= LIMITS.file ? shaOf(fs.readFileSync(path.join(base, name))) : null;
      if (!st || sha === r.theirs.sha || (known && sha === known.sha)) copy = { name, sha };
    }
    if (whyNotShared(rulesNow(), r.entry ?? copy.name, copy.name) || !(await ignoredOf([copy.name])).has(copy.name)) throw new Left(`${copy.name} cannot be made beside it`);
    // Noted before it is written, so it is never sent on; and `waiting` after, since a copy that is gone means that the user is done with it.
    s.copies.set(keyOf(copy.name), { path: copy.name, sha: r.theirs.sha });
    save(s);
    if (copy.sha !== r.theirs.sha) put(base, copy.name, bytes, copy.sha);
    s.files.set(r.key, { ...s.files.get(r.key), waiting: { theirs: r.theirs.sha, copy: copy.name, by } });
    save(s);
    const why = r.here.sent === r.was?.base ? `${r.path} was changed by ${by}, and yours holds a key that the team's version does not` : `${r.path} was changed both by you and by ${by}`;
    news.push(`${why}. Yours is as you left it, and the other version is in ${copy.name}. Take what you want from it into yours and delete ${copy.name}: then yours is sent`);
  }

  // ---- The choice ----

  /** The ticks as they are now, changed by fn while no exchange runs. */
  const change = (fn) =>
    side.exclusive(async () => {
      const s = load();
      const r = await fn(s);
      save(s);
      return r;
    });

  /** The folder a word names, checked: { path, dir, from, row }. row: what the backup's list says is in it. */
  async function toTick(word, s) {
    const p = core('privatePaths.js').projectPath(word);
    if (!p) throw new Fault(`${word} is no path in the project`);
    if (s.folders.some((f) => keyOf(f.path) === keyOf(p))) throw new Fault(`${p} is shared already`);
    const rules = rulesNow();
    const [row] = await BF.rows({ at, root, folder, cfg, configFile, choice: null, only: p });
    const offer = s.offers.find((o) => keyOf(o.path) === keyOf(p));
    if (!row && !offer) return null;
    const f = row ? { path: row.path, dir: row.dir } : { path: offer.path, dir: offer.dir };
    const why = row?.why ?? whyNotTicked(rules, f) ?? (row ? null : whyNotHere(rules, f));
    if (why) throw new Fault(`${f.path} cannot be shared: ${why}`);
    if (!row && !(await ignoredOf([f.dir ? `${f.path}/` : f.path])).size) throw new Fault(`git does not ignore ${f.path} in this project, so its files would land in the project's repo. Add it to .gitignore first`);
    return { ...f, from: offer ? 'offered' : 'mine', row };
  }

  /** An offered folder can lie inside a folder here that git ignores as a whole, so the list does not name it. */
  function whyNotHere(rules, { path: p, dir }) {
    return statOf(path.join(rules.base, p)) ? rules.headWhy({ rel: p, dir }) : null;
  }

  async function add(word) {
    let f = await toTick(word, load());
    if (!f) {
      await exchange(); // offered since the last look?
      f = await toTick(word, load());
    }
    if (!f) throw new Fault(`${word} is no folder that git ignores here, and nobody offers it. See the folders with: ravenseat backup folders, and what is offered with: ravenseat team folders`);
    await change((s) => {
      if (s.folders.some((x) => keyOf(x.path) === keyOf(f.path))) return;
      if (!s.folders.length) s.seen = false; // the first tick may make the branch, also after it was removed
      s.folders.push({ path: f.path, dir: f.dir, from: f.from });
      // What was exchanged before and is not here now is received again, not taken for deleted.
      for (const [key, x] of s.files) if (under(key, keyOf(f.path)) && !statOf(path.join(root, x.path))) s.files.set(key, { path: x.path, byMe: x.byMe, trying: x.trying });
    });
    return f;
  }

  /** Takes the tick away. Nothing here is deleted, and what was last exchanged stays known for a new tick. */
  const remove = (word) =>
    change((s) => {
      const p = core('privatePaths.js').projectPath(word) ?? word;
      const f = s.folders.find((x) => keyOf(x.path) === keyOf(p));
      if (!f) throw new Fault(`${p} is not shared`);
      s.folders = s.folders.filter((x) => x !== f);
      return f;
    });

  /** The state for `team folders --json`, without the network. */
  function status() {
    const s = load();
    const names = (p) => [...new Set(s.offers.filter((o) => keyOf(o.path) === keyOf(p)).map((o) => o.name))].sort();
    const mine = s.folders.map((f) => {
      const files = [...s.files.entries()].filter(([k, x]) => under(k, keyOf(f.path)) && x.base && !x.out);
      return { path: f.path, dir: f.dir, from: f.from, files: files.length, with: names(f.path), problem: s.leftOut.find((x) => x.path === f.path)?.why ?? null };
    });
    const ticked = (k) => s.folders.some((f) => under(k, keyOf(f.path)));
    const offered = [];
    for (const o of s.offers) if (!s.folders.some((f) => keyOf(f.path) === keyOf(o.path)) && !offered.some((x) => keyOf(x.path) === keyOf(o.path))) offered.push({ path: o.path, dir: o.dir, files: o.files, bytes: o.bytes, by: names(o.path) });
    const files = [...s.files.entries()].filter(([k]) => ticked(k)).map(([, x]) => x);
    return {
      format: 1,
      folders: mine,
      offered,
      twoVersions: files.filter((x) => x.waiting).map((x) => ({ path: x.path, copy: x.waiting.copy, by: x.waiting.by })),
      notSharedAnyMore: files.filter((x) => x.out).map((x) => x.path),
      leftOut: s.leftOut,
      leftOutMore: s.leftOutMore,
      lastExchange: s.lastExchange,
      lastFault: s.lastFault,
    };
  }

  return { exchange, add, remove, status };
}
