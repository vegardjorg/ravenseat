// =============================================================
// lib/backup.js: the queue's own data, copied to a separate private git repo by itself (QUEUE-BACKUP-1).
//
// WHY: the queue, the plans and the missions live on one disk, ignored by git. `ravenseat share on` can keep two of the
// files in the project's own repo, where everyone with access to it reads them. This keeps all that cannot be made again
// in a repo of its own, off unless the owner turns it on (cli/backup.mjs), and with no one having to remember it.
//
// WHAT GOES IN: only the storage families marked `offsite` in lib/store/families.js, so a new file stays out until someone
// marks it; the project's queue.config.json when git does not track it; the documents the plan register names when git
// ignores them; and the ignored folders the owner has chosen (lib/backupFolders.js, none from the start). Values the secret scan knows, and Ravenseat's own keys, are masked in the copy, never in the original.
// The default scratchpad (mission/tracks), a key file and a file that is no text stay out.
//
// WHERE: <repo>/projects/<project>/<machine>/ with a manifest.json. Each run writes a commit on top of what the repo has
// now, with only its own folder changed, so several projects and machines share one repo. A push the repo refuses because
// another one landed first is made again on top of that one, three times at most, and never forced.
//
// WHO STARTS IT: startDue(), called by the commands the leading session runs (queue.mjs) and by the waiter's beat
// (cli/wait.mjs). It reads two small files, and starts at most one hidden process. On a host that ends all a command
// started when the command ends (lib/waitMode.js endsWithCommand), the waiter carries it as its own child, and pulse-check
// runs it itself only after two missed intervals. The lock and the saved time make it one backup, whoever starts it.
//
// A FILE ANOTHER PROGRAM HOLDS is read again for a moment. One that stays held keeps the copy the repo has, the backup is
// marked as not complete, and the next try comes sooner (state.unread), though nothing has changed since.
//
// SAFETY: the address is read from backup.json each time and never from the clone, whose config is written anew each run; no
// git hook runs; git never asks for a login; every call has a time limit; a host that can be asked is asked before every
// upload whether the repo is private (lib/repoVisibility.js forBackup).
// Documented limits: an address another git setting rewrites (url.<x>.insteadOf) is checked as it is written, and a repo on
// a host that cannot be asked is private on the owner's word (confirmedHost). A key no pattern knows is not masked.
//
//   readChoice(folder)          { choice, problem }: the owner's choice, backup.json
//   startDue(o)                 starts a due backup: { started, reason }. The board calls it with carrier: true
//   status({ folder })          the state as an object (ravenseat backup status --json, and the board)
//   notice({ folder, cli })     the lines to say now; each kind of failure once
//   runBackup(o)                one backup now: { result: saved | unchanged | failed | running | off | not-due, failure }
//   plan(o) / turnOn(o)         what `backup on` would do, and doing it
//
// Used by: queue.mjs, cli/wait.mjs, cli/backup.mjs. Tested in: lib/__tests__/backup.test.ts, __tests__/backupFlow.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FAM = require('./store/families.js');
const { parseJson, RETRY_CODES, sleepMs } = require('./stateFile.js');

const CHOICE_FILE = FAM.family('backup-choice').file;
const STATE_FILE = FAM.family('backup-state').file;
const CLONE_DIR = FAM.family('backup-repo').dir;
const LOCK_NAME = 'backup.lock';
const MANIFEST = 'manifest.json';
/** The manifest's format. A restore refuses a higher one, so raise it only when an older restore would read it wrong. */
const FORMAT = 1;
/** The documents that go in when the plan register names them. */
const DOC = /\.(?:md|mdx|markdown|txt|rst|adoc|org)$/i;

const HOUR_MS = 3_600_000;
const EVERY_HOURS = 6;
/** The first gap after a failed try, or one that could not read a file; it doubles up to the interval. */
const RETRY_MS = 30 * 60_000;
/** One process does not start a second one within this time while the first has saved nothing. */
const START_GAP_MS = 5 * 60_000;
/** What pulse-check gives a backup it runs itself, and what that backup gives itself inside it. */
const INLINE_MS = 60_000;
const INLINE_OWN_MS = 50_000;
/** GitHub refuses a file over 100 MB. */
const MAX_FILE = 95 * 1024 * 1024;
const LARGE_BYTES = 2 ** 30;
/** Loose objects over this are packed: each backup adds a whole compressed queue.json until then. */
const PACK_KIB = 50 * 1024;
const PUSH_TRIES = 3;
/** The reads of a file another program holds, and what the waits between them may take in all in one run. */
const READ_TRIES = 8;
const HELD_MS = 16_000;
const LOOK_MS = 60_000;
const LOCAL_MS = 5 * 60_000;
const SEND_MS = 15 * 60_000;
const TRACKING = 'refs/remotes/backup';

/** A try that did not work, in words for the owner. `kind` is what is said once; `local`: the clone may be damaged. */
class BackupError extends Error {
  constructor(kind, text, { local = false } = {}) {
    super(text);
    this.kind = kind;
    this.local = local;
  }
}

// ---- The owner's choice and the state -----------------------------------------------------------------------------------

/** backup.json: { choice, problem }. choice is null when there is none, or when it cannot be read (problem says so). */
function readChoice(folder) {
  const file = path.join(folder, CHOICE_FILE);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return { choice: null, problem: e.code === 'ENOENT' ? null : `${CHOICE_FILE} could not be read (${e.code})` };
  }
  try {
    const c = parseJson(text);
    if (c && typeof c === 'object' && typeof c.on === 'boolean') return { choice: c, problem: null };
  } catch {
    // said below
  }
  return { choice: null, problem: `${CHOICE_FILE} is damaged, so no backup runs: turn it on again` };
}

/** backup-state.json, {} when missing or damaged: the backup is then due, which is the safe side. */
function readState(folder) {
  try {
    const s = parseJson(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8'));
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};
  }
}

const write = (folder, name, value) => require('./store/fileBackend.js').writeJson(path.join(folder, name), value, { mkdir: false });
/** The state with `patch` in it, read again just before, so what another process noted as said is kept. */
const patchState = (folder, patch) => write(folder, STATE_FILE, { ...readState(folder), ...patch });

const everyMs = (choice) => (Number.isFinite(choice?.everyHours) && choice.everyHours >= 1 ? choice.everyHours : EVERY_HOURS) * HOUR_MS;

/** A saved time in ms, or null (none, or one that cannot be read). */
function msOf(at) {
  const ms = Date.parse(at ?? '');
  return Number.isFinite(ms) ? ms : null;
}

/** When the next try is, ISO, or null for at once. */
function nextTry(choice, state) {
  const last = msOf(state?.lastTry);
  if (last == null) return null;
  const every = everyMs(choice);
  const failures = [state.failures, state.unread].find((n) => Number.isInteger(n) && n > 0) ?? 0;
  const gap = failures ? Math.min(RETRY_MS * 2 ** Math.min(failures - 1, 20), every) : every;
  return new Date(last + gap).toISOString();
}

/** Is a backup due? A saved time in the future (the clock was moved back) counts as none. */
function isDue(choice, state, now = Date.now()) {
  if (choice?.on !== true) return false;
  const last = msOf(state?.lastTry);
  if (last == null || last > now + LOOK_MS) return true;
  return now >= msOf(nextTry(choice, state));
}

/** Have two whole intervals passed without a backup? */
function missedTwo(choice, state, now) {
  const last = msOf(state?.lastSuccess);
  return last == null || last > now + LOOK_MS || now - last >= 2 * everyMs(choice);
}

// ---- What goes in -------------------------------------------------------------------------------------------------------

const slash = (p) => p.replace(/\\/g, '/');
const leftAlone = (name) => FAM.isTmpName(name) || /\.(?:prev|tmp|lock)$/.test(name);

/**
 * The marked files of the data folder, queue.json first: a task that moves to the archive while this reads is then in one
 * of the two. No link is followed. `onDir` gets each marked folder (a deleted file changes only its folder's time).
 * Out of a marked folder stay a key file (.env, *.key, *.pem) and the default scratchpad, which lies in the missions folder:
 * review packages with copies of the code, and gate logs.
 * @returns {{ from: string, to: string }[]}
 */
function dataFiles(folder, onDir = () => {}) {
  const out = [];
  const { fileRule } = require('./secretReads.js');
  const scratch = require('./scratchRoots.js').defaultScratch(folder);
  const walk = (dir, to) => {
    if (path.relative(scratch, dir) === '') return;
    onDir(dir);
    for (const e of list(dir)) {
      if (leftAlone(e.name) || fileRule(e.name)) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), `${to}/${e.name}`);
      else if (e.isFile()) out.push({ from: path.join(dir, e.name), to: `${to}/${e.name}` });
    }
  };
  const first = FAM.family('queue').file;
  for (const e of list(folder).sort((a, b) => (b.name === first) - (a.name === first))) {
    if (leftAlone(e.name) || !(e.isDirectory() || e.isFile()) || !FAM.classify(e.name, e.isDirectory())?.offsite) continue;
    if (e.isDirectory()) walk(path.join(folder, e.name), `data/${e.name}`);
    else out.push({ from: path.join(folder, e.name), to: `data/${e.name}` });
  }
  return out;
}

/**
 * What `read` gives, tried again while another program holds the file, with the waits of lib/stateFile.js renameWithRetry.
 * `wait.ms`: what the waits may still take, shared by the files of one run; 0 for no wait.
 */
function steady(read, wait = { ms: HELD_MS }) {
  for (let i = 1, ms = 25; ; i += 1, ms *= 2) {
    try {
      return read();
    } catch (e) {
      if (i >= READ_TRIES || !RETRY_CODES.has(e?.code) || wait.ms < ms) throw e;
      wait.ms -= ms;
      sleepMs(ms);
    }
  }
}

/** A folder's entries by name; one that is gone is empty. */
function list(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

/**
 * The text documents the plan register's sources name, inside the project only: never the data folder (the marks decide
 * there) and never under a private path (any case). git has not been asked yet whether it ignores them. A register that is
 * there and cannot be read stops the backup: read as "none", every document would leave the repo.
 * No link is followed to another file of the project: the plan named the link, not that file (a .env, private notes), and a
 * restore takes back only a document the register names.
 */
function namedDocs({ folder, root, cfg = {}, wait }) {
  const file = FAM.family('plans').file;
  let text;
  try {
    text = steady(() => fs.readFileSync(path.join(folder, file), 'utf8'), wait);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw new BackupError('files', `${file} could not be read (${e.code}), so the documents it names are not known`);
  }
  let entries;
  try {
    entries = parseJson(text)?.entries;
  } catch {
    return []; // error-ignored: a damaged register, which is copied as it is
  }
  const { sourcePathError } = require('./queuePlan.js');
  const PP = require('./privatePaths.js');
  const PK = require('./pathKey.js');
  const { fileRule } = require('./secretReads.js');
  const hidden = PP.entries(cfg).map((e) => e.path.toLowerCase());
  const plain = (p) => p.normalize('NFC').toLowerCase();
  const out = new Map();
  for (const s of (Array.isArray(entries) ? entries : []).flatMap((e) => (Array.isArray(e?.sources) ? e.sources : []))) {
    if (sourcePathError(s?.path) || !DOC.test(s.path)) continue;
    let real;
    try {
      real = fs.realpathSync.native(path.join(root, s.path));
      if (!fs.statSync(real).isFile()) continue;
    } catch {
      continue; // error-ignored: a dead link in the register, which doctor names
    }
    const rel = slash(path.relative(fs.realpathSync.native(root), real));
    if (!rel || rel.startsWith('../') || path.isAbsolute(rel) || under(PK.key(real), PK.key(folder))) continue;
    if (plain(rel) !== plain(PP.projectPath(s.path) ?? '') || !DOC.test(rel) || fileRule(rel)) continue;
    if (hidden.some((h) => under(rel.toLowerCase(), h) || under(s.path.toLowerCase(), h))) continue;
    out.set(rel, { from: real, to: `project/${rel}`, rel });
  }
  return [...out.values()];
}

const under = (p, dir) => slash(p) === slash(dir) || slash(p).startsWith(`${slash(dir).replace(/\/+$/, '')}/`);

/** Has a file that goes in changed since `since` (ISO)? Times only, so it is cheap enough for every beat of the waiter. */
function changedSince({ folder, root, configFile }, since) {
  const from = msOf(since);
  if (from == null) return true;
  const newer = (p) => {
    try {
      return fs.statSync(p).mtimeMs >= from;
    } catch {
      return false; // error-ignored: gone since it was listed; its folder's time says so
    }
  };
  const dirs = [];
  const files = dataFiles(folder, (d) => dirs.push(d)).map((f) => f.from);
  if (configFile) files.push(configFile);
  const { choice } = readChoice(folder);
  if (choice?.folders) files.push(path.join(folder, CHOICE_FILE));
  if (dirs.some(newer) || files.some(newer)) return true;
  if (!root) return false;
  try {
    return namedDocs({ folder, root, wait: { ms: 0 } }).some((d) => newer(d.from)) || require('./backupFolders.js').changed({ root, folder, configFile, choice }, newer);
  } catch {
    return true; // error-ignored: something is held right now; the backup itself reads it again, and says so if it cannot
  }
}

// ---- Masking -----------------------------------------------------------------------------------------------------------

const MASK = '[REDACTED:';
const HINT = /:\/\/|pass|secret|token|key/i;
/** A masked value, kept whole when the text around it is read once more. */
const MASKED = /(\[REDACTED:[\w-]+\])/;
/** The scan's context rules read a line of at most 4000 characters. A longer one is read in windows that overlap by half. */
const WINDOW = 4000;
/** The rest of a value the generic rule read only the first 512 characters of. */
const REST = '[^\\s"\'`,;]*';
/** What follows a masked BEGIN line when the block's END is missing or far away: the key itself, line by line. */
const KEY_BODY = /(\[REDACTED:private-key\])(?:(?:\s|\\[rn])+[A-Za-z0-9+/=]{16,})+/g;
/** The board's link carries its key; a key of an earlier board stands in no key file any more. */
const LINK_KEY = /([#?&]key=)[A-Za-z0-9_-]{16,}/g;

/**
 * Ravenseat's own keys, as they are now: every *.key file in the data folder (the board, the owner mark, the away bind).
 * They have no form a pattern knows. One that is there and cannot be read stops the backup: the copies could not be
 * checked for it.
 */
function ownKeys(folder) {
  const out = new Set();
  for (const e of list(folder)) {
    if (e.isDirectory() || !/\.key$/i.test(e.name)) continue;
    let text;
    try {
      text = steady(() => fs.readFileSync(path.join(folder, e.name), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw new BackupError('files', `${e.name} could not be read (${err.code}), so the copies cannot be checked for that key`);
    }
    for (const l of text.split(/\r?\n/)) if (l.trim().length >= 8) out.add(l.trim());
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** The values the scan's rules find in a text of at most WINDOW characters, all of them, into `found` (value: rule). */
function valuesIn(text, found) {
  if (!HINT.test(text)) return;
  const hit = require('./secretScan.js').matchValue(text, 'backup');
  if (!hit?.value) return;
  found.set(hit.value, hit.rule);
  for (const part of text.split(hit.value)) valuesIn(part, found);
}

/** One line's text with no mask in it, every value the scan's rules find masked: { text, count }. */
function maskPlain(text) {
  const found = new Map();
  for (let i = 0; i === 0 || i + WINDOW / 2 < text.length; i += WINDOW / 2) valuesIn(text.slice(i, i + WINDOW), found);
  if (!found.size) return { text, count: 0 };
  let count = 0;
  const values = [...found].sort(([a], [b]) => b.length - a.length);
  const any = new RegExp(values.map(([v, rule]) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (rule === 'generic-secret' ? REST : '')).join('|'), 'g');
  const masked = text.replace(any, (m) => {
    count += 1;
    return `${MASK}${values.find(([v]) => m.startsWith(v))[1]}]`;
  });
  return { text: masked, count };
}

/** Every value in `text` that is one of `keys`, or that the secret scan or the project's own .env values know, masked. */
function maskText(text, keys = []) {
  let count = 0;
  let s = text;
  for (const k of keys) {
    const parts = s.split(k);
    count += parts.length - 1;
    s = parts.join(`${MASK}ravenseat-key]`);
  }
  s = s.replace(LINK_KEY, (_, name) => {
    count += 1;
    return `${name}${MASK}board-key]`;
  });
  const r = require('./askBundle.js').redact(s);
  count += r.count;
  s = r.text.replace(KEY_BODY, '$1');
  if (!HINT.test(s)) return { text: s, count };
  const one = (part) => {
    const m = maskPlain(part);
    count += m.count;
    return m.text;
  };
  const lines = s.split('\n').map((l) => (HINT.test(l) ? l.split(MASKED).map((part, i) => (i % 2 ? part : one(part))).join('') : l));
  return { text: lines.join('\n'), count };
}

/** A value under a name: `"password": "..."` is known by its name, which the value alone does not show. */
function maskNamed(name, value, keys) {
  const r = maskText(value, keys);
  if (!HINT.test(name) || /[\r\n]/.test(name)) return r;
  const head = `${name}: `;
  const both = maskText(head + r.text);
  return both.count && both.text.startsWith(head) ? { text: both.text.slice(head.length), count: r.count + both.count } : r;
}

/** Masks every string in a parsed value in place, names too. Returns how many were masked. */
function maskValue(node, keys) {
  let count = 0;
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (typeof v === 'string') {
      const r = Array.isArray(node) ? maskText(v, keys) : maskNamed(k, v, keys);
      if (r.count) node[k] = r.text;
      count += r.count;
    } else if (v && typeof v === 'object') count += maskValue(v, keys);
    if (Array.isArray(node)) continue;
    const name = maskText(k, keys);
    if (!name.count) continue;
    const kept = node[k];
    delete node[k];
    node[name.text] = kept;
    count += name.count;
  }
  return count;
}

/** One JSON text masked so that it still parses; the text itself when there is nothing to mask or it does not parse. */
function maskJson(text, keys) {
  let v;
  try {
    v = parseJson(text);
  } catch {
    return maskText(text, keys);
  }
  if (typeof v === 'string') v = [v];
  if (!v || typeof v !== 'object') return { text, count: 0 };
  const count = maskValue(v, keys);
  if (!count) return { text, count };
  const indent = /^\s*[[{]\r?\n( +|\t+)/.exec(text)?.[1];
  return { text: `${JSON.stringify(v, null, indent)}${text.endsWith('\n') ? '\n' : ''}`, count };
}

/** A file's text as it goes in the backup: { text, count }. JSON and JSON Lines still parse. `keys`: ownKeys(). */
function maskFile(name, text, keys = []) {
  if (/\.json$/i.test(name)) return maskJson(text, keys);
  if (!/\.jsonl$/i.test(name)) return maskText(text, keys);
  let count = 0;
  const rows = text.split('\n').map((l) => {
    if (!l.trim()) return l;
    const r = maskJson(l, keys);
    count += r.count;
    return r.text;
  });
  return { text: rows.join('\n'), count };
}

/**
 * A file's bytes as text the masking can read: { text, encode }, or null when they are no text. UTF-16 (what an older
 * PowerShell writes) is read as such: read byte by byte, a key in it matches no pattern. Other bytes that are no UTF-8 are
 * read one to one, so they come out as they went in.
 */
function decode(raw) {
  const utf16 = raw[0] === 0xff && raw[1] === 0xfe;
  if (utf16 ? raw.length % 2 : raw.includes(0)) return null;
  const enc = utf16 ? 'utf16le' : Buffer.from(raw.toString('utf8'), 'utf8').equals(raw) ? 'utf8' : 'latin1';
  const all = raw.toString(enc);
  const mark = all.startsWith('\ufeff') ? '\ufeff' : '';
  return { text: all.slice(mark.length), encode: (text) => Buffer.from(mark + text, enc) };
}

// ---- git ----------------------------------------------------------------------------------------------------------------

/** The environment of every git call here: none of git's own variables, no login prompt, a fixed name, English messages. */
function gitEnv(env = process.env) {
  const drop = new Set([...require('./gitHead.js').GIT_ENV, 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_ASKPASS', 'SSH_ASKPASS']);
  const who = { NAME: 'Ravenseat backup', EMAIL: 'backup@ravenseat.invalid' };
  return {
    ...Object.fromEntries(Object.entries(env).filter(([k]) => !drop.has(k.toUpperCase()))),
    ...Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((r) => Object.entries(who).map(([k, v]) => [`GIT_${r}_${k}`, v]))),
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_ALLOW_PROTOCOL: 'file:https:ssh',
    GIT_DEFAULT_HASH: 'sha1',
    GIT_DEFAULT_REF_FORMAT: 'files',
    LC_ALL: 'C',
  };
}

/**
 * One git call: { code, stdout, stderr, bytes (stdout as it came), timedOut }. Never throws; past its time the call and all it started is
 * ended. `spawn` and `kill`: the tests' own.
 */
function runGit(args, { env = process.env, input = null, timeoutMs = LOCAL_MS, cwd, spawn = require('node:child_process').spawn, kill = require('./treeRun.js').killTree } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', args, { cwd, env: gitEnv(env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    } catch (e) {
      resolve({ code: 128, stdout: '', stderr: e.message });
      return;
    }
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      // Only while it runs: 'close' can come long after its exit, and by then its number can be another program's.
      if (child.exitCode == null && child.signalCode == null) kill(child.pid);
      // Something it started may still hold the output: this process does not wait for it.
      for (const s of [child.stdout, child.stderr]) s.destroy();
      done(128, true);
    }, timeoutMs);
    const done = (code, timedOut = false) => {
      clearTimeout(timer);
      const bytes = Buffer.concat(out);
      resolve({ code: code ?? 128, bytes, stdout: bytes.toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), timedOut });
    };
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      err.push(Buffer.from(e.message));
      done(128);
    });
    child.on('close', (code) => done(code));
    child.stdin.on('error', () => {}); // error-ignored: git ended before it read all; its exit code says why
    child.stdin.end(input ?? '');
  });
}

/** What git said, in one short line with no secret in it. */
function said(r) {
  const lines = String(r.stderr || r.stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => l.includes('[remote rejected]')) ?? lines.find((l) => /^(?:fatal|error|remote):/i.test(l)) ?? lines[0] ?? `exit ${r.code}`;
  return maskText(line).text.slice(0, 200);
}

/** A failed call to the repo, as the kind of failure the owner is told once. */
function sendFailure(r, what) {
  if (r.timedOut) return new BackupError('time', `${what} took too long and was ended`);
  const s = r.stderr;
  if (/could not resolve|unable to access|timed out|connection|network|unreachable/i.test(s) && !/\b40[134]\b/.test(s)) return new BackupError('network', `no contact with the repo: ${said(r)}`);
  if (/authentication|permission denied|could not read (?:username|password)|\b40[13]\b|terminal prompts disabled/i.test(s))
    return new BackupError('access', `git may not use the repo from this machine: ${said(r)}. Sign in once with git in a terminal`);
  if (/not found|does not (?:exist|appear)/i.test(s)) return new BackupError('missing', `the repo was not found: ${said(r)}`);
  return new BackupError('git', `${what} failed: ${said(r)}`);
}

/** What the repo answers when another push moved the branch between its look and its write (git before 2.50, and since). */
const REF_MOVED = /cannot lock ref|failed to (?:update|lock) ref|incorrect old value|reference already exists/i;

/** Did another push land first? Only then is the same backup made again on top of it. A refusal's own words never count. */
function raced(stderr) {
  const refused = stderr.split('\n').find((l) => l.includes('[remote rejected]'));
  return refused ? REF_MOVED.test(/\((.*)\)\s*$/.exec(refused)?.[1] ?? '') : require('./autoPush.js').movedOn(stderr);
}

/**
 * The calls of one run: `git(args)` in the clone, `at(args)` elsewhere, each with a time limit inside the run's own.
 * The clone is always named with --git-dir: a damaged one is then an error, never the project's repo around it.
 */
function caller({ folder, git = runGit, env, limitMs = null }) {
  const dir = path.join(folder, CLONE_DIR);
  const end = limitMs == null ? Infinity : Date.now() + limitMs;
  const at = async (args, { ms = LOCAL_MS, ...o } = {}) => {
    const left = end - Date.now();
    if (left <= 0) throw new BackupError('time', 'the time was up before the backup was done; it goes on at the next try');
    return git(args, { env, timeoutMs: Math.min(ms, left), ...o });
  };
  // The hook folder is named here too: a setting in the environment goes before the clone's own config.
  const inClone = (args, o) => at(['-c', `core.hooksPath=${slash(path.join(dir, '.git', 'no-hooks'))}`, '--git-dir', path.join(dir, '.git'), '--work-tree', dir, ...args], { cwd: dir, ...o });
  /** A step in the clone that must work: its output, or a failure that has the clone made again. */
  const must = async (args, o) => {
    const r = await inClone(args, o);
    if (r.code !== 0) throw new BackupError(r.timedOut ? 'time' : 'git', `git ${args[0]} in ${CLONE_DIR} failed: ${said(r)}`, { local: true });
    return r.stdout.trim();
  };
  return { dir, at, inClone, must };
}

/** The clone's own config, written anew at every run: what another process put there is gone (a hook folder, another address). */
const cloneConfig = (dir) =>
  `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tfilemode = false\n\tsymlinks = false\n\tautocrlf = false\n\tsafecrlf = false\n` +
  `\tlongpaths = true\n\tfsmonitor = false\n\tquotePath = false\n\thooksPath = "${slash(path.join(dir, '.git', 'no-hooks'))}"\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n`;

/** Makes the clone ready: made when there is none, else its config, attributes and leftover locks put right. */
async function openClone(c, { anew = false } = {}) {
  const meta = path.join(c.dir, '.git');
  if (anew || !fs.existsSync(path.join(meta, 'HEAD')) || !fs.existsSync(path.join(meta, 'objects'))) {
    fs.rmSync(c.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.mkdirSync(c.dir, { recursive: true });
    const r = await c.at(['init', '-q', '--template=', c.dir], { cwd: c.dir });
    if (r.code !== 0) throw new BackupError('git', `git init of ${CLONE_DIR} failed: ${said(r)}`);
  }
  // The lock of a run that ended half way. No other run is in here: this one holds the backup lock.
  fs.rmSync(path.join(meta, 'index.lock'), { force: true });
  fs.mkdirSync(path.join(meta, 'info'), { recursive: true });
  fs.writeFileSync(path.join(meta, 'config'), cloneConfig(c.dir));
  fs.writeFileSync(path.join(meta, 'info', 'attributes'), '* -text -filter -ident !working-tree-encoding\n');
}

/** What the repo has now: { branch, tip }; tip is null for an empty repo or a branch with no commit. */
async function lookAt(c, remote) {
  const r = await c.at(['ls-remote', '--symref', remote], { ms: LOOK_MS });
  if (r.code !== 0) throw sendFailure(r, 'asking the repo');
  const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(r.stdout)?.[1] ?? 'main';
  const tip = r.stdout.split('\n').map((l) => l.split('\t')).find(([, name]) => name === `refs/heads/${branch}`)?.[0] ?? null;
  return { branch, tip };
}

/** What git says of a clone that is damaged, or that a killed run left a lock in. */
const DAMAGED = /bad object|unable to read|missing (?:blob|tree|commit)|corrupt|invalid object|did not send all necessary objects|not a git repository: |bad shallow line|unexpected line in|cannot lock ref|unable to create '.*\.lock'/i;
/** Does git itself say the clone is bad? What the repo's side says, and a download cut short, is not about the clone. */
const cloneIsBad = (stderr) => stderr.split('\n').some((l) => DAMAGED.test(l) && !/^remote:|pack has bad object/i.test(l));

/**
 * Gets the tip into the clone when it is not there. `extra`: more words for the fetch (a restore needs no history). A
 * failed fetch has the clone made again only when the clone is bad: a short network fault must not cost a whole download.
 */
async function fetchTip(c, remote, { branch, tip }, extra = []) {
  if (!tip || (await c.inClone(['cat-file', '-e', `${tip}^{commit}`])).code === 0) return;
  const r = await c.inClone(['fetch', '-q', '--no-tags', '--no-recurse-submodules', ...extra, remote, `+refs/heads/${branch}:${TRACKING}/${branch}`], { ms: SEND_MS });
  if (r.code !== 0) throw Object.assign(sendFailure(r, 'reading the repo'), { local: cloneIsBad(r.stderr) });
}

// ---- The address ---------------------------------------------------------------------------------------------------------

/** The host of an address, or null for a path on this machine. */
function hostOf(address) {
  const a = String(address);
  const url = /^([a-z][a-z0-9+.-]+):\/\/(?:[^@/]*@)?([^/:]*)/i.exec(a);
  if (url) return url[1].toLowerCase() === 'file' ? null : url[2].toLowerCase();
  const scp = /^(?:[^@/\\:]+@)?([^/\\:]{2,}):/.exec(a);
  return scp ? scp[1].toLowerCase() : null;
}

const localPath = (address, base = process.cwd()) => (/^file:/i.test(address) ? require('node:url').fileURLToPath(address) : path.resolve(base, address));

/** Can no path be read from this file: address (an encoded slash, another computer's name, a bad % code)? */
function badFileAddress(address) {
  if (!/^file:/i.test(address)) return false;
  try {
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u001f]/.test(localPath(address));
  } catch {
    return true;
  }
}

/** Why an address is never used, or null. */
function addressProblem(address) {
  const a = String(address ?? '');
  if (!a.trim()) return 'no address was given';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(a) || a.startsWith('-') || /^[a-z][\w+.-]*::/i.test(a)) return 'this is not the address of a repo';
  const scheme = /^([a-z][a-z0-9+.-]+):\/\//i.exec(a)?.[1].toLowerCase();
  if (scheme && !['https', 'ssh', 'file'].includes(scheme)) return `${scheme}:// is not used for a backup: give an https or ssh address`;
  if (scheme === 'https' && /^https:\/\/[^/]*@/i.test(a)) return 'an address with a login in it would keep the login in a file: leave it out, git asks its own store for it';
  if (scheme === 'ssh' && /^ssh:\/\/[^/@]*:[^/@]*@/i.test(a)) return 'an address with a password in it would keep the password in a file: leave it out';
  if (badFileAddress(a)) return 'this file:// address names no path on this computer: give the path itself';
  const host = hostOf(a);
  if (host && /(?:^|\.)(?:github|gitlab)\.com$/.test(host) && !require('./repoVisibility.js').parseRemote(a)) return `write the address as https://${/github/.test(host) ? 'github' : 'gitlab'}.com/<owner>/<name>.git, so its host can be asked whether it is private`;
  return null;
}

/** One name for the forms of an address (ssh and https, with and without .git, any case; a path as it really is). */
function addressKey(address, base) {
  const host = hostOf(address);
  // Only a remote of the project can be such an address here: addressProblem() has refused it as the target.
  if (!host && badFileAddress(address)) return String(address);
  if (!host) return `path:${require('./pathKey.js').key(localPath(address, base))}`;
  const rest = String(address).replace(/^[a-z][a-z0-9+.-]+:\/\//i, '').replace(/^[^@/]*@/, '').replace(/^[^/:]*(?::\d+(?=\/))?[:/]/, '');
  return `${host}/${rest.replace(/\/+$/, '').replace(/\.git$/i, '')}`.toLowerCase();
}

/** Why the backup may not go to this address in this project, or null. `remotes`: the project's own remote addresses. */
function targetProblem(address, { root, folder, remotes = [] }) {
  const key = addressKey(address, root);
  if (remotes.some((r) => addressKey(r, root) === key)) return "it is one of this project's own remotes, where everyone with access to the project reads it";
  if (hostOf(address)) return null;
  const PK = require('./pathKey.js');
  const p = key.slice('path:'.length);
  if ([root, folder].some((d) => under(p, PK.key(d)) || under(PK.key(d), p))) return 'it is in the project folder or around it: give a folder outside the project, best on another disk';
  return null;
}

/** An answer git could not give about the project is a failed try, never read as "none". A project without git has none. */
function mustAnswer(r, what, ok = [0]) {
  if (!ok.includes(r.code) && !/not a git repository/i.test(r.stderr)) throw new BackupError(r.timedOut ? 'time' : 'git', `git could not say ${what}: ${said(r)}`);
  return r;
}

/** The addresses of the project's remotes, for fetch and for push. */
async function remotesOf(c, root) {
  const r = mustAnswer(await c.at(['-C', root, 'remote', '-v'], { ms: LOOK_MS }), "which remotes the project has");
  return r.code === 0 ? [...new Set(r.stdout.split('\n').map((l) => l.split('\t')[1]?.replace(/ \((?:fetch|push)\)(?: \[.*\])?$/, '')).filter(Boolean))] : [];
}

/** What is at a local path: 'missing' (or an empty folder), 'bare' (a bare repo) or 'other'. */
async function localState(c, address) {
  const p = localPath(address);
  if (!fs.existsSync(p) || (fs.statSync(p).isDirectory() && !fs.readdirSync(p).length)) return 'missing';
  const r = await c.at(['--git-dir', p, 'rev-parse', '--is-bare-repository'], { ms: LOOK_MS });
  return r.code === 0 && r.stdout.trim() === 'true' ? 'bare' : 'other';
}

/** Throws unless the repo may get the backup now: asked before every upload, after git has reached the repo. */
async function mustBePrivate(remote, confirmedHost, host = {}) {
  const name = hostOf(remote);
  if (!name) return;
  const r = await require('./repoVisibility.js').forBackup({ remoteUrl: remote, lsRemote: async () => true, ...host });
  if (r.verdict === 'private') return;
  if (r.verdict === 'public') throw new BackupError('public', `the repo ${remote} is public, so nothing was sent: make it private, or turn the backup off`);
  if (r.verdict === 'failed') throw new BackupError('network', `${name} did not say whether the repo is private (${r.reason}), so nothing was sent`);
  if (confirmedHost !== name) throw new BackupError('unconfirmed', `${name} cannot be asked whether the repo is private: confirm it once by turning the backup on again`);
}

// ---- One backup -----------------------------------------------------------------------------------------------------------

/** A name as a folder in the repo: a-z, 0-9, dot, dash and underscore. */
function slug(name, fallback) {
  const s = String(name ?? '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60);
  if (!s) return fallback;
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/.test(s) ? `x-${s}` : s;
}

/**
 * The folder names of this project on this machine. The first commit says which project it is, so a second machine joins
 * the folder its project has; `place` (the machine and where the project lies) says which copy, so none is written over.
 */
function chooseNames({ manifests = [], project, machine, projectId = null, place }) {
  const same = (m) => (projectId ? m.projectId === projectId : !m.projectId && m.place === place);
  const free = (base, taken) => {
    for (let i = 1; ; i += 1) if (!taken(i === 1 ? base : `${base}-${i}`)) return i === 1 ? base : `${base}-${i}`;
  };
  const mine = manifests.find(same);
  const p = mine ? mine.project : free(slug(project, 'project'), (n) => manifests.some((m) => m.project === n));
  return { project: p, machine: free(slug(machine, 'machine'), (n) => manifests.some((m) => m.project === p && m.machine === n && m.place !== place)) };
}

const placeOf = (root) => require('node:crypto').createHash('sha256').update(`${os.hostname()}\0${require('./pathKey.js').key(root)}`).digest('hex').slice(0, 12);

/** The id of the project's first commit, or null. */
async function firstCommit(c, root) {
  const r = await c.at(['-C', root, 'rev-list', '--max-parents=0', 'HEAD'], { ms: LOOK_MS });
  return r.code === 0 ? r.stdout.trim().split('\n').pop() || null : null;
}

/**
 * Every file that goes in, `files`: { from, to }, with what backupFolders.js take() says of the chosen folders. git is asked
 * which project files it leaves out.
 */
async function filesOf(c, { folder, root, cfg, configFile, choice }) {
  const out = dataFiles(folder);
  if (configFile && fs.existsSync(configFile)) {
    const tracked = await c.at(['-C', root, 'ls-files', '--error-unmatch', '--', configFile], { ms: LOOK_MS });
    if (tracked.code !== 0) out.push({ from: configFile, to: 'project/queue.config.json' });
  }
  const docs = namedDocs({ folder, root, cfg });
  if (docs.length) {
    const input = docs.map((d) => `${d.rel}\0`).join('');
    // 1: git ignores none of them.
    const r = mustAnswer(await c.at(['-C', root, 'check-ignore', '-z', '--stdin'], { ms: LOOK_MS, input }), 'which documents it ignores', [0, 1]);
    const ignored = new Set(r.code === 0 ? r.stdout.split('\0') : []);
    out.push(...docs.filter((d) => ignored.has(d.rel)));
  }
  const BF = require('./backupFolders.js');
  const wait = { ms: HELD_MS };
  const taken = await BF.take({ at: c.at, root, folder, cfg, configFile, choice, read: (f) => steady(f, wait) });
  const has = new Set(out.map((f) => BF.form(f.to)));
  for (const f of taken.files) {
    if (has.has(BF.form(f.to))) continue; // a plan document, or a file two choices hold
    has.add(BF.form(f.to));
    out.push(f);
  }
  return { ...taken, files: out };
}

/**
 * Copies the files, masked, into this project's folder of the clone. Returns what the manifest and the state say of them;
 * `unread`: the files that are there and could not be read, for keepLast(). In a chosen folder a file that is no text is
 * passed over without a word, or with its second tick (`all`) copied as it is: only this machine's own keys are looked for.
 */
function copyIn({ files, leftOut, unread }, own, keys) {
  fs.rmSync(own, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const wait = { ms: HELD_MS };
  const { looksText } = require('./backupFolders.js');
  const got = { files: [], leftOut: [...leftOut], unread: [...unread], masked: [], counts: { tasks: null, plans: null, missions: 0 } };
  const lengthOf = (text, field) => {
    try {
      return parseJson(text)?.[field]?.length ?? null;
    } catch {
      return null; // error-ignored: a damaged file is copied as it is, with no count
    }
  };
  for (const f of files) {
    const textOnly = !!f.folder && !f.all;
    let raw;
    try {
      raw = steady(() => (fs.statSync(f.from).size > MAX_FILE ? null : fs.readFileSync(f.from)), wait);
      if (!raw && textOnly && !looksText(f.from)) continue;
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      got.leftOut.push({ file: f.to, why: `could not be read (${e.code})` });
      got.unread.push(f.to);
      continue;
    }
    if (!raw) {
      got.leftOut.push({ file: f.to, why: 'over 95 MB' });
      continue;
    }
    const d = decode(raw);
    if (!d && textOnly) continue;
    if (!d && !f.all) {
      got.leftOut.push({ file: f.to, why: 'no text, so it could not be checked for keys' });
      continue;
    }
    const m = d ? maskFile(f.to, d.text, keys) : { count: 0 };
    // The last look, at what goes in: a key of this machine that stands in the text in a form the masking did not see.
    if (keys.some((k) => (d ? m.text.includes(k) : raw.includes(k) || raw.includes(k, 0, 'utf16le')))) {
      got.leftOut.push({ file: f.to, why: 'it still held a key' });
      continue;
    }
    const bytes = d ? d.encode(m.text) : raw;
    if (bytes.length > MAX_FILE) {
      got.leftOut.push({ file: f.to, why: 'over 95 MB' });
      continue;
    }
    const to = path.join(own, f.to);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, bytes);
    got.files.push({ path: f.to, bytes: bytes.length });
    if (m.count) got.masked.push({ file: f.to, count: m.count });
    if (f.to === `data/${FAM.family('queue').file}`) got.counts.tasks = lengthOf(m.text, 'tasks');
    if (f.to === `data/${FAM.family('plans').file}`) got.counts.plans = lengthOf(m.text, 'entries');
    if (f.to.startsWith(`data/${FAM.family('missions').dir}/`)) got.counts.missions += 1;
  }
  return got;
}

/**
 * Puts the copies the repo has of the files that could not be read back in the index: without them the new commit would
 * delete the last good copy. Returns their manifest rows; a file the repo has no copy of has none. Of a chosen folder that
 * could not be read, the files `mayKeep(name)` allows.
 */
async function keepLast(c, tip, ownPath, unread, mayKeep) {
  if (!tip || !unread.length) return [];
  const want = new Set(unread);
  const kept = [];
  const rows = [];
  for (const row of (await c.must(['ls-tree', '-r', '-l', '-z', tip, '--', `${ownPath}/`])).split('\0')) {
    const m = /^(\d+) blob ([0-9a-f]+) +(\d+)\t([^]+)$/.exec(row);
    const name = m?.[4].slice(ownPath.length + 1);
    if (!m || !(want.has(name) || (mayKeep(name) && unread.some((d) => under(name, d))))) continue;
    rows.push(`${m[1]} blob ${m[2]}\t${m[4]}\0`);
    kept.push({ path: name, bytes: Number(m[3]), kept: true });
  }
  if (rows.length) await c.must(['update-index', '-z', '--index-info'], { input: rows.join('') });
  return kept;
}

/** The clone's size in bytes, packed first when much of it is loose. */
async function sizeOf(c) {
  const read = async () => {
    const r = await c.inClone(['count-objects', '-v']);
    const kib = (name) => Number(new RegExp(`^${name}: (\\d+)`, 'm').exec(r.stdout)?.[1] ?? 0);
    return { loose: kib('size'), all: (kib('size') + kib('size-pack')) * 1024 };
  };
  const s = await read();
  if (s.loose <= PACK_KIB) return s.all;
  await c.inClone(['gc', '--quiet', '--prune=now']); // error-ignored: packing saves space only, and is tried after the next one
  return (await read()).all;
}

/** Does the manifest the repo has name these chosen folders? A restore takes back only what it names. None from before the list. */
function sameFolders(shown, folders) {
  try {
    return shown.code === 0 && JSON.stringify(parseJson(shown.stdout).folders ?? []) === JSON.stringify(folders);
  } catch {
    return false; // error-ignored: a damaged manifest is written anew
  }
}

/** The whole way: look, copy, commit on top, ask, push. Returns the state to save. */
async function backupOnce(c, o) {
  const { folder, root, choice, now, host } = o;
  const { remote } = choice;
  const bad = addressProblem(remote) ?? targetProblem(remote, { root, folder, remotes: await remotesOf(c, root) });
  if (bad) throw new BackupError('target', `the backup may not go to ${remote}: ${bad}`);
  if (!hostOf(remote) && (await localState(c, remote)) !== 'bare') throw new BackupError('disk', `the backup folder ${remote} is not there (is the disk connected?)`);
  const all = await filesOf(c, o);
  const ownPath = `projects/${choice.project}/${choice.machine}`;
  let got = null;
  let asked = false;
  let anew = false;
  for (let tries = 1; ; ) {
    try {
      await openClone(c, { anew });
      if (!got || anew) {
        fs.rmSync(path.join(c.dir, 'projects'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        got = copyIn(all,path.join(c.dir, ownPath), ownKeys(folder));
        if (!got.files.length) throw new BackupError('files', 'no file could be read');
      }
      const at = await lookAt(c, remote);
      await fetchTip(c, remote, at);
      // The whole repo as it is now, with this project's folder put on top. No other project's file is written to disk.
      await c.must(['read-tree', ...(at.tip ? [at.tip] : ['--empty'])]);
      await c.must(['add', '-A', '-f', '--', ownPath, `:(exclude)${ownPath}/${MANIFEST}`]);
      const kept = await keepLast(c, at.tip, ownPath, got.unread, all.mayKeep);
      const leftOut = got.leftOut.map((x) => (kept.some((k) => under(k.path, x.file)) ? { ...x, why: `${x.why}, so the repo keeps its last copy` } : x));
      const sum = { complete: !leftOut.length, leftOut, masked: got.masked, files: got.files.length, unread: got.unread.length };
      if (at.tip && sameFolders(await c.inClone(['show', `${at.tip}:${ownPath}/${MANIFEST}`]), all.folders)) {
        const d = await c.inClone(['diff', '--cached', '--quiet', '--no-ext-diff', at.tip, '--', ownPath, `:(exclude)${ownPath}/${MANIFEST}`]);
        if (d.code === 0) return { result: 'unchanged', ...sum, sizeBytes: await sizeOf(c) };
      }
      const manifest = {
        format: FORMAT, time: new Date(now).toISOString(), version: require('./projectFiles.js').pluginVersion(path.resolve(__dirname, '..', '..', '..')),
        project: choice.project, machine: choice.machine, projectId: await firstCommit(c, root), place: placeOf(root),
        complete: sum.complete, counts: { ...got.counts, files: got.files.length + kept.length }, leftOut, masked: got.masked, folders: all.folders, files: [...got.files, ...kept],
      };
      fs.writeFileSync(path.join(c.dir, ownPath, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
      await c.must(['add', '-f', '--', `${ownPath}/${MANIFEST}`]);
      const tree = await c.must(['write-tree']);
      const commit = await c.must(['commit-tree', tree, ...(at.tip ? ['-p', at.tip] : []), '-m', `backup ${choice.project}/${choice.machine} ${manifest.time}`]);
      if (!asked) await mustBePrivate(remote, choice.confirmedHost, host);
      asked = true;
      const push = await c.inClone(['push', '-q', '--no-recurse-submodules', remote, `${commit}:refs/heads/${at.branch}`], { ms: SEND_MS });
      if (push.code === 0) {
        await c.must(['update-ref', `${TRACKING}/${at.branch}`, commit]);
        return { result: 'saved', ...sum, sizeBytes: await sizeOf(c) };
      }
      if (raced(push.stderr)) {
        if (tries >= PUSH_TRIES) throw new BackupError('busy', 'the repo changed each time while the backup was sent');
        tries += 1;
        continue;
      }
      const refusal = require('./autoPush.js').rejectionOf(push.stderr);
      if (refusal) throw new BackupError('refused', `the repo refused the backup: ${refusal}`);
      const lost = /bad object|unable to read|missing (?:blob|tree|commit)|corrupt|invalid object/i.test(push.stderr);
      throw Object.assign(sendFailure(push, 'sending the backup'), { local: lost });
    } catch (e) {
      // A step in the clone failed: it may be damaged. It is only a copy, so it is made again from the repo, once.
      if (!(e instanceof BackupError) || !e.local || e.kind === 'time' || anew) throw e;
      anew = true;
    }
  }
}

/**
 * Why the private paths are not known, or null: a config that cannot be read gives the default, no private path, and an
 * entry that cannot be used is passed over. A document of the owner's would then go in the backup.
 */
function configProblem(cfg) {
  const e = cfg.configError;
  if (e) return `queue.config.json could not be read${e.line ? ` (line ${e.line})` : ''}`;
  if (cfg.privatePaths != null && !Array.isArray(cfg.privatePaths)) return 'privatePaths in queue.config.json is no list';
  return require('./privatePaths.js').problems(cfg)[0] ?? null;
}

/**
 * One backup in this process. `force` runs it before it is due (backup now). Never throws: what went wrong is in the
 * result and in the state, and the next try is later. `git`, `host` (gh, fetchJson) and `now` are for the tests.
 */
async function runBackup({ folder, root, cfg = {}, configFile = null, force = false, limitMs = null, git, env, host, now = Date.now }) {
  const QL = require('./queueLock.js');
  const lock = path.join(folder, LOCK_NAME);
  const held = QL.acquire(lock, { waitMs: 0, meta: { command: 'backup' } });
  if (!held.ok) return { result: 'running' };
  try {
    const { choice } = readChoice(folder);
    if (choice?.on !== true) return { result: 'off' };
    const before = readState(folder);
    if (!force && !isDue(choice, before, now())) return { result: 'not-due' };
    const started = now();
    const lastTry = new Date(started).toISOString();
    let next;
    try {
      const unknown = configProblem(cfg);
      if (unknown) throw new BackupError('config', `${unknown}, so the private paths are not known and nothing was sent`);
      const c = caller({ folder, git, env, limitMs });
      const r = await backupOnce(c, { folder, root, cfg, configFile, choice, host, now: started });
      // unread: how many tries in a row could not read a file.
      next = { ...r, unread: r.unread ? (Number.isInteger(before.unread) ? before.unread : 0) + 1 : 0, lastTry, lastSuccess: lastTry, failure: null, failures: 0, said: null };
      if (!r.leftOut.length) next.saidLeft = null;
    } catch (e) {
      const failure = { kind: e instanceof BackupError ? e.kind : 'error', text: maskText(String(e?.message ?? e)).text.slice(0, 400) };
      next = { result: 'failed', lastTry, failure, failures: (Number.isInteger(before.failures) ? before.failures : 0) + 1 };
    }
    patchState(folder, next);
    return next;
  } finally {
    QL.release(lock, held.me);
  }
}

// ---- Turning it on ------------------------------------------------------------------------------------------------------

/**
 * What `backup on` would do with this address, before anything is changed: { remote, make, host }. `make`: a bare repo is
 * made at that path. Throws with the reason when it may not go there.
 */
async function plan({ folder, root, address, git, env }) {
  const c = caller({ folder, git, env });
  const wrong = addressProblem(address);
  if (wrong) throw new BackupError('target', wrong);
  const host = hostOf(address);
  const remote = host ? address : slash(localPath(address));
  const bad = targetProblem(remote, { root, folder, remotes: await remotesOf(c, root) });
  if (bad) throw new BackupError('target', bad);
  const local = host ? null : await localState(c, remote);
  if (local === 'other') throw new BackupError('target', `${remote} is not empty and is no bare repo: give an empty or a new folder`);
  return { remote, make: local === 'missing', host };
}

/** Turns the backup on for a plan() the owner has said yes to: the repo made or asked, the names chosen, the choice saved. */
async function turnOn({ folder, root, remote, make, everyHours, git, env, host }) {
  const QL = require('./queueLock.js');
  const lock = path.join(folder, LOCK_NAME);
  const held = QL.acquire(lock, { waitMs: 10_000, meta: { command: 'backup on' } });
  if (!held.ok) throw new BackupError('busy', 'a backup runs now: try again when it is done');
  try {
    const c = caller({ folder, git, env });
    if (make) {
      fs.mkdirSync(remote, { recursive: true });
      const r = await c.at(['init', '-q', '--bare', '--template=', remote], { cwd: remote });
      if (r.code !== 0) throw new BackupError('git', `the repo could not be made: ${said(r)}`);
      fs.writeFileSync(path.join(remote, 'HEAD'), 'ref: refs/heads/main\n');
      // git keeps each changed file whole until it packs, by default at about 6700 objects: a 20 MB archive adds about 6 MB a
      // backup until then, and next to nothing once packed. A host packs its repos itself.
      fs.appendFileSync(path.join(remote, 'config'), '[gc]\n\tauto = 256\n');
    }
    const old = readChoice(folder).choice;
    const same = !!old?.remote && addressKey(old.remote) === addressKey(remote);
    // Another repo, or a new one at the same path: nothing of the old one's size, notices and last success is true of it.
    const fresh = make || !same;
    await openClone(c, { anew: fresh });
    const at = await lookAt(c, remote);
    const confirmedHost = hostOf(remote);
    await mustBePrivate(remote, confirmedHost, host);
    let names = same && old.project && old.machine ? { project: old.project, machine: old.machine } : null;
    if (!names) {
      await fetchTip(c, remote, at);
      const manifests = [];
      const all = at.tip ? await c.must(['ls-tree', '-r', '-z', '--name-only', at.tip, '--', 'projects/']) : '';
      for (const f of all.split('\0')) {
        const [, project, machine, last, more] = f.split('/');
        if (last !== MANIFEST || more !== undefined) continue;
        let m = {};
        try {
          m = parseJson(await c.must(['show', `${at.tip}:${f}`])) ?? {};
        } catch {
          // error-ignored: a damaged manifest still holds its two folder names, so they are not taken
        }
        manifests.push({ projectId: m.projectId ?? null, place: m.place ?? null, project, machine });
      }
      names = chooseNames({ manifests, project: path.basename(root), machine: os.hostname(), projectId: await firstCommit(c, root), place: placeOf(root) });
    }
    const asks = confirmedHost && !require('./repoVisibility.js').parseRemote(remote);
    const choice = { on: true, remote, everyHours, ...names, confirmedHost: asks ? confirmedHost : null, issuesToo: true, ...(old?.folders ? { folders: old.folders } : {}) };
    if (fresh) write(folder, STATE_FILE, {});
    write(folder, CHOICE_FILE, choice);
    return choice;
  } finally {
    QL.release(lock, held.me);
  }
}

/** The owner's choice with some fields changed (off, another interval). Needs a choice that can be read. */
function changeChoice(folder, fields) {
  const { choice } = readChoice(folder);
  if (!choice) return null;
  const next = { ...choice, ...fields };
  write(folder, CHOICE_FILE, next);
  return next;
}

// ---- Starting it --------------------------------------------------------------------------------------------------------

/** Why no backup is started from here, or null: a hook, a helper run, a builder, or a linked worktree. */
function blockedHere({ env = process.env, cwd = process.cwd() } = {}) {
  if (env.QUEUE_HOOK) return 'hook';
  if (require('./ownerWait.js').isHelperRun(env)) return 'helper';
  if (env.RAVENSEAT_TASK_ID) return 'task';
  const PRT = require('./projectRoot.js');
  const here = PRT.gitTree(cwd);
  return here && !PRT.samePath(here.top, here.main) ? 'worktree' : null;
}

function isRunning(folder) {
  const QL = require('./queueLock.js');
  try {
    const t = QL.holderToken(QL.readState(path.join(folder, LOCK_NAME)));
    return !!t && QL.tokenAlive(t.owner.pid, t.owner);
  } catch {
    return false; // error-ignored: the process that starts takes the lock itself, or ends
  }
}

/** The last start of this process per data folder: a waiter looks every 30 s, also while the one it started gets going. */
const started = new Map();

/**
 * Starts a backup when one is due and this is a place that may start it. It never waits for it, but for `inline`.
 * @param {{ root: string, folder: string, configFile?: string|null, cwd?: string, env?: object, now?: number,
 *   carrier?: boolean, inline?: boolean, again?: boolean, endsWithCommand?: Function, spawn?: Function, spawnSync?: Function }} o
 *   carrier: this process lives on (the waiter, the board), so it can hold the backup as its child where the host ends all
 *   a command started; inline: on such a host, run it here when two intervals passed without one. The rest is for tests.
 * @returns {{ started: boolean, reason?: string }}
 */
function startDue({ root, folder, configFile = null, cwd = process.cwd(), env = process.env, now = Date.now(), carrier = false, inline = false, again = false, endsWithCommand, spawn, spawnSync }) {
  const no = (reason) => ({ started: false, reason });
  const { choice } = readChoice(folder);
  if (choice?.on !== true) return no('off');
  const blocked = blockedHere({ env, cwd });
  if (blocked) return no(blocked);
  const state = readState(folder);
  if (!isDue(choice, state, now)) return no('not-due');
  const ends = (endsWithCommand ?? require('./waitMode.js').endsWithCommand)(folder);
  const here = ends && inline && missedTwo(choice, state, now);
  if (ends && !carrier && !here) return no('host');
  const last = started.get(folder);
  if (!again && last && now - last.at < START_GAP_MS && last.lastTry === state.lastTry) return no('started');
  if (!changedSince({ folder, root, configFile }, state.unread ? null : state.lastSuccess)) return no('unchanged');
  if (isRunning(folder)) return no('running');
  started.set(folder, { at: now, lastTry: state.lastTry });
  const args = [__filename, 'run', JSON.stringify({ root, folder, configFile, limitMs: here ? INLINE_OWN_MS : null })];
  const opts = require('./hideWindows.cjs').hiddenStart({ cwd: root, stdio: 'ignore', env: require('./pluginPump.js').readerEnv(env) });
  if (here) {
    (spawnSync ?? require('node:child_process').spawnSync)(process.execPath, args, { ...opts, timeout: INLINE_MS });
    return { started: true };
  }
  const child = (spawn ?? require('node:child_process').spawn)(process.execPath, args, { ...opts, detached: !ends });
  child.on('error', () => {}); // error-ignored: the backup stays due, and the next command tries again
  child.unref();
  return { started: true };
}

// ---- What it says --------------------------------------------------------------------------------------------------------

/** The state for `backup status --json` and the board. Never a masked value: files and counts only. */
function status({ folder, now = Date.now() }) {
  const { choice, problem } = readChoice(folder);
  const s = readState(folder);
  const on = choice?.on === true;
  return {
    on, problem,
    remote: choice?.remote ?? null, everyHours: choice ? everyMs(choice) / HOUR_MS : null, project: choice?.project ?? null, machine: choice?.machine ?? null, confirmedHost: choice?.confirmedHost ?? null,
    folders: require('./backupFolders.js').chosen(choice).list,
    running: isRunning(folder), due: isDue(choice, s, now), nextTry: on ? nextTry(choice, s) : null,
    lastTry: s.lastTry ?? null, lastSuccess: s.lastSuccess ?? null, result: s.result ?? null, failure: s.failure ?? null, failures: s.failures ?? 0,
    complete: s.complete ?? null, leftOut: s.leftOut ?? [], masked: s.masked ?? [], files: s.files ?? null, sizeBytes: s.sizeBytes ?? null, large: (s.sizeBytes ?? 0) > LARGE_BYTES,
  };
}

const sizeText = (bytes) => (bytes >= LARGE_BYTES ? `${(bytes / LARGE_BYTES).toFixed(1)} GB` : `${Math.max(0.1, bytes / 2 ** 20).toFixed(1)} MB`);

/** What went in after the first version, in the words `backup on` explains it with. */
const ISSUES_TOO =
  'the fetched issues with their texts (written by others), your marks on them and their checks, the log of what was posted to GitHub, ' +
  'the approved project direction, and the false alarms of the secret scan (as hashes, with the salt they are made with)';

/** For a backup turned on before ISSUES_TOO went in (no issuesToo in backup.json): one line that says so, once. */
function newInside({ folder, cli }) {
  const { choice } = readChoice(folder);
  if (choice?.on !== true || choice.issuesToo || readState(folder).saidIssues) return [];
  try {
    patchState(folder, { saidIssues: true });
  } catch {
    // error-ignored: the line is shown now, and once more next time
  }
  return [`BACKUP: it now also includes ${ISSUES_TOO}. Keys found in them are masked. To stop the backup: ${cli} backup off.`];
}

/** The lines a leader command shows now: what is new in it, a new kind of failure, files left out and a large repo, each once. */
function notice({ folder, cli }) {
  if (readChoice(folder).choice?.on !== true) return [];
  const lines = newInside({ folder, cli });
  const said = lines.length;
  const s = readState(folder);
  const mark = {};
  if (s.failure && s.said !== s.failure.kind) {
    lines.push(`BACKUP FAILED: ${s.failure.text}. It is tried again by itself; ${cli} backup status shows it.`);
    mark.said = s.failure.kind;
  }
  const left = (s.leftOut ?? []).map((x) => x.file).join(', ');
  if (left && s.saidLeft !== left) {
    lines.push(`BACKUP NOT COMPLETE: left out ${s.leftOut.map((x) => `${x.file} (${x.why})`).join(', ')}.`);
    mark.saidLeft = left;
  }
  if ((s.sizeBytes ?? 0) > LARGE_BYTES && !s.saidLarge) {
    lines.push(`BACKUP LARGE: the backup repo is ${sizeText(s.sizeBytes)}. Turn it on with a new repo to start again small; the old one keeps its copies.`);
    mark.saidLarge = true;
  }
  if (lines.length > said)
    try {
      patchState(folder, mark);
    } catch {
      // error-ignored: the line is shown now, and once more next time
    }
  return lines;
}

module.exports = {
  CHOICE_FILE, STATE_FILE, CLONE_DIR, LOCK_NAME, EVERY_HOURS, BackupError,
  readChoice, changeChoice, isDue, nextTry, dataFiles, namedDocs, maskFile, addressProblem, targetProblem, hostOf, chooseNames, runGit, ownKeys, decode,
  plan, turnOn, runBackup, blockedHere, startDue, status, sizeText, notice, newInside, ISSUES_TOO, configProblem, MAX_FILE, LARGE_BYTES,
  // For lib/backupRestore.js, which reads the same repo with the same git rules.
  MANIFEST, FORMAT, DOC, caller, openClone, lookAt, fetchTip, firstCommit, localPath, leftAlone, slug, said,
};

// `node backup.js run <json>`: the hidden process startDue starts.
if (require.main === module && process.argv[2] === 'run' && process.argv[3]) {
  require('./hideWindows.cjs').installHideDefault();
  const o = JSON.parse(process.argv[3]);
  runBackup({ ...o, cfg: require('./queueConfig.js').config() }).then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
