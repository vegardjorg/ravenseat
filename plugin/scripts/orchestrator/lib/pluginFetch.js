// =============================================================
// pluginFetch.js: adds a Ravenseat plugin from a GitHub link or a folder, updates it and removes it (PLUGIN-FETCH-1,
// owner 23.12). The user-facing reference is plugin/docs/queue/plugins.md.
//
// ORDER OF AN ADD: lookUp resolves the link to ONE commit and reads only its ravenseat-plugin.json; the user answers one
// trusted-source dialog (dialogLines is its text); addPlugin fetches exactly that commit and writes it. Only the user's yes
// gives a power: `may` is what the caller got from the dialog, and a word the plugin did not ask for, or that this version
// cannot give (userHookPowers.js MAY_WORDS), is refused.
//
// FETCHING RUNS NOTHING: plain GETs to GitHub's own hosts, without a token, a cookie or a word about the project; no git,
// no npm, no submodules. The archive is read in memory by readTar, every path in it is checked (pathProblem) before the
// first write, and the files go into a new folder next to the plugin's, which is then renamed into place.
//
// WHERE THE ANSWER IS KEPT: plugins.<name> in queue.config.json: { on, may, asked, source, commit, digest, types }. types:
// the mark of the task types the user said yes to, only with types. asked: the powers the user has answered about, yes or no, so an update asks about every other one. digest is the hash of
// the files as they were added, so an edited copy is known without the network. What RUNS is still the entries under
// hooks.<event>, written by hookCatalog.js; their `may` is what the hook runner reads. Entries, powers and the record go in
// one write, after the folder is in place, so a stop at any point leaves no powers for a plugin that is not there. A
// folder left by a stop is put back or removed by the next command (tidyUp).
//
// Every exported async function answers { ok: true, ... } or { ok: false, line }: one plain line, never a throw.
// Used by: cli/hooks.mjs, queue-board/api/hooks.mjs, lib/pluginCreate.js. Tested in tests/orchestrator/lib/__tests__/pluginFetch.test.ts (a stand-in for the network).
// =============================================================
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const HC = require('./hookCatalog.js');
const PM = require('./pluginManifest.js');
const { MAY_WORDS, NAMED_WORDS, hasPower, wordsOn } = require('./userHookPowers.js');
const { isWatch } = require('./pluginEvents.js');
const { parseJson, renameWithRetry } = require('./stateFile.js');

const SV = () => require('./settingsView.js');

/** The most that is read: a plugin is a small script, and an archive holds the whole repository. */
const LIMITS = Object.freeze({
  manifestBytes: 64 * 1024,
  archiveBytes: 20 * 1024 * 1024,
  unpackedBytes: 100 * 1024 * 1024,
  files: 500,
  pluginBytes: 10 * 1024 * 1024,
});
const LOOK_TIMEOUT_MS = 20_000;
const ARCHIVE_TIMEOUT_MS = 120_000;
/** A branch name may hold "/", so a link's branch is tried as its first part, its first two parts, up to this many. */
const REF_PARTS_MAX = 6;
const SHA = /^[0-9a-f]{40}$/i;

/** What each power does, in one sentence. The strong ones say what cannot be undone. */
const POWER_TEXT = Object.freeze({
  approve: 'passes the review hold and the merge holds of a task',
  'grant-files': 'adds free files to a task',
  answer: 'answers open owner questions',
  push: 'pushes the base branch after a merge, when your push rules allow it',
  queue: 'runs any ravenseat command, with merge and settings',
  'push-override': 'pushes any branch or tag with no checks, not even the secret scan: a published key or private file cannot be taken back',
  'push-force': 'force pushes and deletes remote branches: commits others have not fetched can be lost for good',
  'owner-answer': 'takes messages from your own paired chat user as yours: answers, approvals of proposed tasks, new proposals, pause and resume. You trust it to say truly who sent them',
  all: 'every power except push-force and owner-answer, with pushes that skip all checks: a published key or private file cannot be taken back',
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => (isObject(o) && Object.hasOwn(o, k) ? o[k] : undefined);

/** A refusal: its message is the one plain line the user gets. changed: something is not as it was, and the line says what. */
class Refused extends Error {
  constructor(line, { changed = false } = {}) {
    super(line);
    this.changed = changed;
  }
}
const refuse = (line, o) => {
  throw new Refused(line, o);
};

/** An exported step: { ok: true, ...its answer }, or { ok: false, line } on any refusal or error. */
const step =
  (fn) =>
  async (...args) => {
    try {
      return { ok: true, ...(await fn(...args)) };
    } catch (e) {
      const why = e instanceof Refused ? e.message : `It could not be done (${shown(e?.message ?? e)})`;
      return { ok: false, line: `${why.replace(/\.$/, '')}.${e?.changed ? '' : ' Nothing was changed.'}` };
    }
  };

// ---- Texts and names from outside --------------------------------------------------------------------------------------

/** Characters that change or hide what a terminal shows (the same classes as pluginManifest.js UNSHOWN). */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]/gu;

/** A text as it is printed: a hidden character is written out as <U+202E>, so it is seen and does nothing. A tab stays. */
function shown(text) {
  return String(text).replace(HIDDEN, (c) => (c === '\t' ? c : `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}>`));
}

const sizeText = (n) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`);

const UNSAFE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}<>:"\\|?*]/u;
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])\s*(\.|$)/i;

/** What is wrong with one file or folder name, on any system, or null. */
function nameProblem(name) {
  if (DEVICE.test(name)) return 'is a device name on Windows';
  if (/^(\.git|git~\d+)$/i.test(name)) return 'is a git folder';
  if (UNSAFE.test(name) || /[. ]$/.test(name) || name.length > 200) return 'has a name that is not safe on every system';
  return null;
}

/** What is wrong with a relative path from outside, or null. The path uses "/"; a backslash is never a separator here. */
function pathProblem(rel) {
  const parts = rel.split('/');
  if (/^[A-Za-z]:/.test(rel) || rel.split(/[\\/]/).some((p) => p === '..' || p === '.' || p === '')) return 'points outside the plugin\'s folder';
  for (const p of parts) {
    const problem = nameProblem(p);
    if (problem) return problem;
  }
  return null;
}

// ---- The source: a GitHub link or a folder -----------------------------------------------------------------------------

const ONLY_GITHUB = 'Only a link that starts with https://github.com/ works here, without a user name or a port. For anything else, use a folder on this machine';
const LINK_SHAPE = 'Use the link to a repository, or to a branch, a tag, a commit or a folder in it (https://github.com/<owner>/<repository>/tree/<branch>/<folder>)';
const NO_OTHER_REF = 'A short commit id or a pull request is not accepted: use a branch, a tag or the full commit id (40 characters)';

/**
 * A GitHub link read: { owner, repo, commit, kinds, rest, source }. commit: the full id the link names, else null. rest: the
 * branch or tag and then the folder, as parts; kinds: which of the two it can be ("heads", "tags").
 */
function parseLink(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    refuse(ONLY_GITHUB);
  }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.port || u.username || u.password) refuse(ONLY_GITHUB);
  let parts;
  try {
    parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    refuse(LINK_SHAPE);
  }
  const [owner = '', name = '', kind, ...more] = parts;
  const repo = name.replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo) || /^\.+$/.test(repo)) refuse(LINK_SHAPE);
  let rest = more;
  const release = kind === 'releases' && more[0] === 'tag';
  if (release) rest = more.slice(1);
  else if (kind === 'blob' && more.at(-1) === PM.MANIFEST_FILE) rest = more.slice(0, -1);
  else if (kind !== undefined && !['tree', 'commit'].includes(kind)) refuse(LINK_SHAPE);
  if ((kind !== undefined && !rest.length) || rest.some((p) => pathProblem(p))) refuse(LINK_SHAPE);
  const base = `https://github.com/${owner}/${repo}`;
  const source = rest.length ? `${base}/${release ? 'releases/tag' : 'tree'}/${rest.map(encodeURIComponent).join('/')}` : base;
  const src = { owner, repo, commit: null, kinds: release ? ['tags'] : ['heads', 'tags'], rest, source };
  if (release || !rest.length) return src;
  if (SHA.test(rest[0])) return { ...src, commit: rest[0].toLowerCase(), rest: rest.slice(1) };
  if (kind === 'commit') refuse(NO_OTHER_REF);
  if (rest[0] !== 'refs') return src;
  if (!['heads', 'tags'].includes(rest[1]) || rest.length < 3) refuse(NO_OTHER_REF);
  return { ...src, kinds: [rest[1]], rest: rest.slice(2) };
}

/**
 * What a GitHub link names, for a question about it (approval/calls.js): { repo: "owner/repository", name }, or null when it is
 * no link this command takes. name: the folder it ends in, else the repository. The part after a branch with a "/" reads as a folder.
 */
function linkNames(text) {
  try {
    const src = parseLink(String(text).trim());
    const folder = src.source.includes('/releases/tag/') ? [] : src.commit ? src.rest : src.rest.slice(1);
    return { repo: `${src.owner}/${src.repo}`, name: folder.at(-1) ?? src.repo };
  } catch {
    return null; // error-ignored: the answer
  }
}

/** A folder read: { folder, source }. source is relative to the project, so the config names no home folder when it can. */
function parseFolder(text, { root, cwd }) {
  const folder = path.resolve(cwd, text);
  let real;
  try {
    real = fs.realpathSync(folder);
  } catch {
    refuse(`There is no folder ${shown(text)}, and it is no https://github.com/ link`);
  }
  if (!fs.statSync(real).isDirectory()) refuse(`${shown(text)} is not a folder`);
  const inHooks = path.relative(realOr(path.join(root, ...PM.PLUGIN_DIR.split('/'))), real);
  if (!inHooks.startsWith('..') && !path.isAbsolute(inHooks)) refuse(`${shown(text)} is already in ${PM.PLUGIN_DIR}: turn it on with ravenseat plugins enable <name>`);
  const rel = path.relative(root, folder).split(path.sep).join('/');
  return { folder: real, source: path.isAbsolute(rel) ? folder : rel.startsWith('.') ? rel : `./${rel}` };
}

const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Which of the two a text is. A drive ("C:\x") is a folder: a scheme has two letters or more. */
function parseSource(text, where) {
  const t = String(text ?? '').trim();
  if (!t) refuse('Name a GitHub link or a folder');
  return /^[a-z][a-z0-9+.-]+:\/\//i.test(t) || /^(git@|github\.com\/)/i.test(t) ? parseLink(t) : parseFolder(t, where);
}

// ---- GitHub ------------------------------------------------------------------------------------------------------------

/** One GET, cut off at `max` bytes. Answers { status, body }; the body only for a 200. */
async function get(url, { accept, max, what, timeoutMs = LOOK_TIMEOUT_MS, fetchImpl = fetch }) {
  try {
    const res = await fetchImpl(url, { headers: { accept, 'user-agent': 'ravenseat' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200) {
      await res.body?.cancel();
      return { status: res.status, body: Buffer.alloc(0) };
    }
    const chunks = [];
    let size = 0;
    for await (const c of res.body ?? []) {
      size += c.length;
      if (size > max) refuse(`${what} is more than ${sizeText(max)}, the most that is fetched`);
      chunks.push(Buffer.from(c));
    }
    return { status: 200, body: Buffer.concat(chunks) };
  } catch (e) {
    if (e instanceof Refused) throw e;
    return refuse('Could not reach GitHub (no network, or no answer in time)');
  }
}

/** The line for an answer that is neither a hit nor "not found". */
function statusLine(status, link) {
  if (status >= 300 && status < 400) return `${link} has moved: open it in a browser and use the new link`;
  if (status === 403 || status === 429) return 'GitHub\'s limit for requests without a login is reached: try again in an hour, or use a folder';
  return `GitHub answered ${status}: try again later`;
}

const NO_COMMIT = 'GitHub did not answer with a commit: try again later';

/** One answer from the repository's address at api.github.com: { status, body }. */
const ask = (src, rest, io, { accept = 'application/vnd.github+json', max = 512 * 1024 } = {}) =>
  get(`https://api.github.com/repos/${src.owner}/${src.repo}/${rest}`, { accept, max, what: 'The answer from GitHub', fetchImpl: io.fetchImpl });

/** The JSON object of an answer; {} for one that is none, so every field that is looked for is missing. */
function objectIn(body) {
  try {
    const v = parseJson(body.toString('utf8'));
    return isObject(v) ? v : {};
  } catch {
    return {}; // error-ignored: the caller looks for a commit id and finds none
  }
}

/** The commit a branch or tag points at; a signed or annotated tag is an object of its own that is followed. */
async function commitOf(src, object, io) {
  let at = object;
  for (let i = 0; i < 5; i += 1) {
    const [type, sha] = [own(at, 'type'), String(own(at, 'sha'))];
    if (!SHA.test(sha)) break;
    if (type === 'commit') return sha.toLowerCase();
    if (type !== 'tag') break;
    const r = await ask(src, `git/tags/${sha}`, io);
    if (r.status !== 200) refuse(statusLine(r.status, src.source));
    at = own(objectIn(r.body), 'object');
  }
  return refuse(NO_COMMIT);
}

/** True when the default branch holds the commit. False also when that could not be found out. */
async function onDefaultBranch(src, commit, io) {
  try {
    const r = await ask(src, `compare/HEAD...${commit}?per_page=1`, io);
    return own(own(objectIn(r.body), 'merge_base_commit'), 'sha') === commit;
  } catch {
    return false; // error-ignored: the dialog then says that the commit may come from a fork
  }
}

/**
 * The one commit a link means, and the folder in it: { commit, dir, mayBeFork }.
 * WHOSE COMMIT IT IS: GitHub serves the commits of every fork, and of every pull request, at the address of the repository
 * too. So a name is looked up only as a branch or a tag, by its exact name (git/ref), which only the repository's owner can
 * make; the commits address, which also takes short ids, pull requests and "x-1-g<id>", is asked about HEAD alone. A full
 * commit id is the user's own choice, and mayBeFork is true for it unless the default branch holds that commit.
 */
async function resolveCommit(src, io) {
  if (src.commit) return { commit: src.commit, dir: src.rest.join('/'), mayBeFork: !(await onDefaultBranch(src, src.commit, io)) };
  const missing = (status) => [404, 409, 422].includes(status) || refuse(statusLine(status, src.source));
  if (!src.rest.length) {
    const r = await ask(src, 'commits/HEAD', io, { accept: 'application/vnd.github.sha', max: 4096 });
    const sha = r.body.toString('utf8').trim();
    if (r.status === 200) return SHA.test(sha) ? { commit: sha.toLowerCase(), dir: '', mayBeFork: false } : refuse(NO_COMMIT);
    missing(r.status);
  }
  for (let n = 1; n <= Math.min(src.rest.length, REF_PARTS_MAX); n += 1) {
    const name = src.rest.slice(0, n);
    for (const kind of src.kinds) {
      const r = await ask(src, `git/ref/${kind}/${name.map(encodeURIComponent).join('/')}`, io);
      if (r.status !== 200) {
        missing(r.status);
        continue;
      }
      const found = objectIn(r.body);
      if (own(found, 'ref') !== `refs/${kind}/${name.join('/')}`) continue;
      return { commit: await commitOf(src, own(found, 'object'), io), dir: src.rest.slice(n).join('/'), mayBeFork: false };
    }
  }
  return refuse(`GitHub shows no public repository${src.rest.length ? ', branch or tag' : ''} at ${src.source}. ${src.rest.length ? `${NO_OTHER_REF}. ` : ''}A private repository goes through a local folder: clone it, then ravenseat plugins add <folder>`);
}

// ---- The archive -------------------------------------------------------------------------------------------------------

const broken = () => refuse('The archive from GitHub could not be read');

/** An octal number field of a tar header. */
function octal(h, at, length) {
  const t = h.toString('latin1', at, at + length).replace(/[\0 ]+$/, '').trim();
  return /^[0-7]+$/.test(t) ? parseInt(t, 8) : broken();
}

const utf8 = (bytes) => {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return broken();
  }
};

/** The records of a pax header: { key: value }. */
function paxRecords(data) {
  const out = {};
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(32, at);
    const digits = space < 0 ? '' : data.toString('latin1', at, space);
    const end = at + Number(digits);
    if (!/^[1-9]\d*$/.test(digits) || end > data.length || end <= space || data[end - 1] !== 10) broken();
    const text = utf8(data.subarray(space + 1, end - 1));
    const eq = text.indexOf('=');
    if (eq < 1) broken();
    out[text.slice(0, eq)] = text.slice(eq + 1);
    at = end;
  }
  return out;
}

/**
 * A tar as `git archive` writes it (ustar with pax headers), read in memory: { commit, entries: [{ name, type, data }] }.
 * commit is the one git wrote in the global header. Anything it does not know, or a wrong checksum, is a refusal.
 */
function readTar(buf) {
  const entries = [];
  let commit = null;
  let longName = null;
  let at = 0;
  for (;;) {
    if (at + 512 > buf.length) broken(); // no end mark: the archive was cut
    const h = buf.subarray(at, at + 512);
    if (h.every((b) => b === 0)) return { commit, entries };
    let sum = 8 * 32; // the checksum field counts as spaces
    for (let i = 0; i < 512; i += 1) if (i < 148 || i >= 156) sum += h[i];
    if (octal(h, 148, 8) !== sum) broken();
    const size = octal(h, 124, 12);
    const data = buf.subarray(at + 512, at + 512 + size);
    if (data.length !== size) broken();
    at += 512 + Math.ceil(size / 512) * 512;
    const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]);
    if (type === 'g' || type === 'x') {
      const pax = paxRecords(data);
      if (Object.keys(pax).some((k) => k === 'size' || k.startsWith('GNU.') || (type === 'g' && k !== 'comment'))) broken();
      if (type === 'g') commit = pax.comment ?? commit;
      else longName = pax.path ?? null;
      continue;
    }
    const field = (from, length) => {
      const f = h.subarray(from, from + length);
      const end = f.indexOf(0);
      return utf8(end < 0 ? f : f.subarray(0, end));
    };
    const prefix = h.toString('latin1', 257, 263) === 'ustar\0' ? field(345, 155) : '';
    entries.push({ name: longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100)), type, data });
    longName = null;
  }
}

/** The plugin's files from the archive of one commit: [{ rel, data }]. Every entry of the archive is checked first. */
function filesFromArchive(gz, { commit, dir }, limits) {
  let tar;
  try {
    tar = zlib.gunzipSync(gz, { maxOutputLength: limits.unpackedBytes });
  } catch (e) {
    if (e?.code === 'ERR_BUFFER_TOO_LARGE') refuse(`The repository is more than ${sizeText(limits.unpackedBytes)} unpacked, the most that is read`);
    broken();
  }
  const read = readTar(tar);
  if (read.commit !== commit) refuse(`The archive GitHub sent is not commit ${commit}`);
  const files = [];
  let top = null;
  for (const e of read.entries) {
    const name = e.type === '5' ? e.name.replace(/\/$/, '') : e.name;
    const say = (why) => refuse(`${shown(name)} in the repository ${why}, so the plugin is refused`);
    const problem = pathProblem(name);
    if (problem) say(problem);
    if (e.type === '1' || e.type === '2') say('is a link');
    if (e.type !== '0' && e.type !== '5') say('is not a plain file');
    const [first, ...rest] = name.split('/');
    top ??= first;
    if (first !== top || (e.type === '0' && !rest.length)) say('points outside the plugin\'s folder');
    const inRepo = rest.join('/');
    if (e.type === '5' || (dir && !inRepo.startsWith(`${dir}/`))) continue;
    files.push({ rel: dir ? inRepo.slice(dir.length + 1) : inRepo, data: e.data });
  }
  return files;
}

// ---- A folder's files --------------------------------------------------------------------------------------------------

/** A file or folder with the user's own environment values: .env, .env.local, .envrc, prod.env. */
const ENV_FILE = /^\.env(rc$|[^a-z]|$)|\.env$/i;
/**
 * A key or a file with passwords, by its name: the pattern of lib/ownedFilesAdd.js TRACK_SECRET_FILE, less its .env part
 * (ENV_FILE takes more), and with the password files of git and PostgreSQL. It is not exported there; pluginFetch.test.ts
 * holds the two together.
 */
const KEY_FILE = /^([^/]+\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)[^/]*|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.pgpass|\.yarnrc(\.yml)?|\.pnpmfile\.cjs|secrets\.json|credentials\.json)$/i;

/** True for a path that holds private values, by a name in it. */
const isPrivate = (rel) => rel.split('/').some((p) => ENV_FILE.test(p)) || KEY_FILE.test(path.posix.basename(rel));

/**
 * Every file under a folder: [{ rel, data }]. A link, a special file or an unsafe name is a refusal. leftOut (an array, for a
 * source folder, which is often a clone in use): a .git folder at the top and every private file (isPrivate) is left out,
 * and the private ones are named in it. Without it, a .git folder is a refusal.
 */
function filesFromFolder(folder, limits, { leftOut = null } = {}) {
  const files = [];
  let bytes = 0;
  const walk = (dir, at) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = at ? `${at}/${d.name}` : d.name;
      if (leftOut && !at && d.name.toLowerCase() === '.git') continue;
      if (leftOut && (d.isDirectory() ? ENV_FILE.test(d.name) : isPrivate(d.name))) {
        leftOut.push(rel);
        continue;
      }
      const say = (why) => refuse(`${shown(rel)} ${why}, so the plugin is refused`);
      if (d.isSymbolicLink()) say('is a link');
      const problem = nameProblem(d.name);
      if (problem) say(problem);
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full, rel);
      else if (d.isFile()) {
        bytes += fs.statSync(full).size;
        checkSize(files.length + 1, bytes, limits);
        files.push({ rel, data: fs.readFileSync(full) });
      } else say('is not a plain file');
    }
  };
  walk(folder, '');
  return files;
}

function checkSize(count, bytes, limits) {
  if (count > limits.files) refuse(`The plugin has more than ${limits.files} files, the most that is added`);
  if (bytes > limits.pluginBytes) refuse(`The plugin is more than ${sizeText(limits.pluginBytes)}, the most that is added`);
}

/** The hash of a plugin's files: names and contents, in a fixed order. */
function digestOf(files) {
  const h = crypto.createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.rel < b.rel ? -1 : 1))) h.update(`${f.rel}\0${f.data.length}\0`).update(f.data);
  return `sha256:${h.digest('hex')}`;
}

// ---- The look ----------------------------------------------------------------------------------------------------------

/** The manifest text checked: { raw, plugin }. */
function readManifest(text, where) {
  let raw;
  try {
    raw = parseJson(text);
  } catch {
    refuse(`${PM.MANIFEST_FILE} in ${where} is not valid JSON`);
  }
  const r = PM.checkManifest(raw);
  if (r.error) refuse(`${PM.MANIFEST_FILE} in ${where}: ${shown(r.error)}`);
  if (HC.sampleFor(r.plugin.name)) refuse(`The plugin is named ${r.plugin.name}, and a sample that ships with Ravenseat has that name`);
  const problem = nameProblem(r.plugin.name);
  if (problem) refuse(`The plugin's name ${r.plugin.name} ${problem}`);
  return { raw, plugin: r.plugin };
}

/** The powers a plugin asks for, one row each: { power, why, what, known }. known: this version can give it. */
function powersOf(plugin) {
  const rows = new Map();
  for (const w of plugin.wants) if (!rows.has(w.power)) rows.set(w.power, { power: w.power, why: w.why, what: own(POWER_TEXT, w.power) ?? '', known: MAY_WORDS.includes(w.power) });
  return [...rows.values()];
}

/** Why this version cannot turn the plugin on (the same two reasons as hookCatalog.js enable), or null. */
function cannotTurnOn(plugin) {
  if (plugin.unknownNeeds.length) return `it needs a newer Ravenseat (${plugin.unknownNeeds.join(', ')})`;
  if (!HC.entryNames(plugin).length) return `it needs a newer Ravenseat (this one does not send ${plugin.laterEvents.join(', ')})`;
  return null;
}

/** The address of one file of a plugin on GitHub, at exactly the commit in `at`. */
const rawUrl = (src, at, rel) =>
  `https://raw.githubusercontent.com/${src.owner}/${src.repo}/${at.commit}/${[...(at.dir ? at.dir.split('/') : []), ...rel.split('/')].map(encodeURIComponent).join('/')}`;

/** What the dialog shows of the plugin's agent files (lib/helperFiles.js agentFacts). dataOf: a file's bytes, or null. */
async function agentsOf(plugin, dataOf) {
  const out = [];
  for (const r of plugin.reviewers) {
    const data = await dataOf(r.file);
    if (!data) refuse(`The agent file ${r.file} is missing`);
    out.push(require('./helperFiles.js').agentFacts(r, data));
  }
  return out;
}
const dataIn = (files) => (rel) => files.find((f) => f.rel === rel)?.data ?? null;

/** One agent file of a link, read before the yes. */
const agentFrom = (l, io) => async (rel) => {
  const r = await get(rawUrl(l.src, l, rel), { accept: 'text/plain', max: require('./helperFiles.js').AGENT_BYTES, what: rel, fetchImpl: io.fetchImpl });
  if (r.status === 404) return null;
  if (r.status !== 200) refuse(statusLine(r.status, l.source));
  return r.body;
};

/** Reads one source as far as every look needs it: the commit and the manifest. */
async function look(text, { root, cwd = process.cwd(), io = {} }) {
  const limits = { ...LIMITS, ...io.limits };
  const src = parseSource(text, { root, cwd });
  const over = `${PM.MANIFEST_FILE} is more than ${sizeText(limits.manifestBytes)}, the most that is read`;
  let at = { commit: null, dir: '' };
  let body;
  if (src.folder) {
    const file = path.join(src.folder, PM.MANIFEST_FILE);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) refuse(`${shown(text)} has no ${PM.MANIFEST_FILE}, so it is not a Ravenseat plugin`);
    if (stat.size > limits.manifestBytes) refuse(over);
    body = fs.readFileSync(file, 'utf8');
  } else {
    at = await resolveCommit(src, io);
    const r = await get(rawUrl(src, at, PM.MANIFEST_FILE), { accept: 'text/plain', max: limits.manifestBytes, what: PM.MANIFEST_FILE, fetchImpl: io.fetchImpl });
    if (r.status === 404) refuse(`${src.source} has no ${PM.MANIFEST_FILE} at commit ${at.commit}, so it is not a Ravenseat plugin. Is the plugin in a folder of the repository? Then use the link to that folder`);
    if (r.status !== 200) refuse(statusLine(r.status, src.source));
    body = r.body.toString('utf8');
  }
  const { raw, plugin } = readManifest(body, src.source);
  return { ...at, src, source: src.source, raw, plugin, powers: powersOf(plugin), cannotTurnOn: cannotTurnOn(plugin) };
}

/**
 * All files of what was looked at, from exactly that commit, checked: the manifest must be the one that was shown.
 * Answers { files, leftOut, agents }; leftOut: the private files of a source folder that are not taken along; agents: agentsOf.
 */
async function fetchFiles(l, io) {
  const limits = { ...LIMITS, ...io.limits };
  const leftOut = [];
  let files;
  if (l.src.folder) files = filesFromFolder(l.src.folder, limits, { leftOut });
  else {
    const url = `https://codeload.github.com/${l.src.owner}/${l.src.repo}/tar.gz/${l.commit}`;
    const r = await get(url, { accept: 'application/x-gzip', max: limits.archiveBytes, what: 'The repository', timeoutMs: ARCHIVE_TIMEOUT_MS, fetchImpl: io.fetchImpl });
    if (r.status !== 200) refuse(statusLine(r.status, l.source));
    files = filesFromArchive(r.body, l, limits);
  }
  checkSize(files.length, files.reduce((n, f) => n + f.data.length, 0), limits);
  const seen = new Set();
  for (const f of files) {
    const key = f.rel.normalize('NFC').toLowerCase();
    if (seen.has(key)) refuse(`${shown(f.rel)} is there twice when upper and lower case count as the same, so the plugin is refused`);
    seen.add(key);
  }
  const manifest = files.find((f) => f.rel === PM.MANIFEST_FILE);
  if (!manifest || JSON.stringify(readManifest(manifest.data.toString('utf8'), l.source).raw) !== JSON.stringify(l.raw))
    refuse(`${PM.MANIFEST_FILE} in the fetched files is not the one that was shown`);
  if (!files.some((f) => f.rel === l.plugin.script)) refuse(`The script ${l.plugin.script} is missing`);
  return { files, leftOut: leftOut.sort(), agents: await agentsOf(l.plugin, dataIn(files)) };
}

// ---- queue.config.json -------------------------------------------------------------------------------------------------

/** The config file's text (null when there is none yet) and its object. */
function readConfig(configFile) {
  let text = null;
  try {
    text = fs.readFileSync(configFile, 'utf8');
  } catch (e) {
    if (e?.code !== 'ENOENT') refuse(`Could not read ${configFile} (${e?.code ?? 'error'})`);
  }
  let obj = {};
  try {
    if (String(text ?? '').trim()) obj = parseJson(text);
  } catch {
    refuse(`${configFile} is not valid JSON`);
  }
  if (!isObject(obj) || (own(obj, 'plugins') !== undefined && !isObject(obj.plugins))) refuse(`${configFile} must be a JSON object, and so must "plugins" in it`);
  return { text, obj };
}

/** The user's answer for a plugin: { on, may, asked, source, commit, digest }, or null. */
const recordOf = (obj, name) => {
  const r = own(own(obj, 'plugins'), name);
  return isObject(r) ? r : null;
};

/** The test for an entry of this plugin; a sample that is one file has its own. */
const runsOf = (name, root) => (HC.sampleFor(name) ? HC.runsSample : HC.runsPlugin)(root, name);

/** The plugin's entries, in every spelling (hookCatalog.js runsPlugin): [{ event, entry }]. */
function entriesOf(obj, name, root) {
  const runs = runsOf(name, root);
  return Object.entries(isObject(obj.hooks) ? obj.hooks : {}).flatMap(([event, list]) => (Array.isArray(list) ? list.filter(runs).map((entry) => ({ event, entry })) : []));
}

/** Refuses a name that is not, letter for letter, a plugin here (hookCatalog.js findName). */
function checkName(name, root, obj) {
  hooksDir(root);
  const { known, near } = HC.findName(name, root, obj);
  if (!known || nameProblem(name)) refuse(`There is no plugin named ${shown(name)}${near ? `. Did you mean ${shown(near)}?` : ''}`);
}

const onlyKnown = (words) => MAY_WORDS.filter((w) => Array.isArray(words) && words.includes(w));

/**
 * The powers a new entry of the plugin starts from, and what the record says: when it is on, the words every entry of it has
 * (an entry the user narrowed by hand narrows this too, so nothing here ever widens one); when it is off, the stored ones.
 * An entry on a watched event says nothing about a word that does not count there (userHookPowers.js wordsOn).
 */
function givenPowers(obj, name, root) {
  const entries = entriesOf(obj, name, root);
  const stored = onlyKnown(recordOf(obj, name)?.may);
  return onlyKnown(MAY_WORDS).filter((w) => {
    const on = entries.filter((x) => wordsOn([w], isWatch(x.event)).length);
    return on.length ? on.every(({ entry }) => onlyKnown(entry.may).includes(w)) : stored.includes(w);
  });
}

/**
 * The powers to tell the user about: every one that any entry has, also when only one has it. events: the ones of a new
 * version; an entry that the update takes away is then not counted.
 */
function heldPowers(obj, name, root, events = null) {
  const stays = entriesOf(obj, name, root).filter(({ event, entry }) => !events || events.includes(event) || !HC.writtenByEnable(entry, name));
  return onlyKnown([...givenPowers(obj, name, root), ...stays.flatMap(({ entry }) => onlyKnown(entry.may))]);
}

/** The config text with `more` added to the plugin's entries; an entry on an event not in `before` starts from `given`. */
function withPowers(text, name, root, { before, given, more }) {
  const { hooks } = parseJson(text ?? '{}');
  const runs = runsOf(name, root);
  let out = text;
  for (const [event, list] of Object.entries(isObject(hooks) ? hooks : {})) {
    if (!Array.isArray(list)) continue;
    const next = list.map((e) => {
      if (!runs(e)) return e;
      const { may, ...rest } = e;
      // A watched entry with a power that does not count there is a config error (userHooks.js), and then never runs.
      const all = wordsOn(onlyKnown([...(before.includes(event) ? onlyKnown(may) : given), ...more]), isWatch(event));
      return all.length ? { ...rest, may: all } : rest;
    });
    if (JSON.stringify(next) === JSON.stringify(list)) continue;
    // A changed list makes setJsonText lay the whole file out again; one that enable just added is put in anew instead.
    if (!before.includes(event) && list.every(runs)) out = SV().removeJsonText(out, ['hooks', event]);
    out = SV().setJsonText(out, ['hooks', event], next);
  }
  return out;
}

const writeAtomic = (file, text) => require('./store/fileBackend.js').writeText(file, text, { mkdir: false });

/**
 * One write of all a change means in the config: the entries (hookCatalog.js enable or disable, its write caught here),
 * their powers and plugins.<name>. record null takes the record away, and with it every entry that runs the plugin. Where a
 * plugin that watches starts or stops in the time log is set after the write: a write that fails leaves it as it was.
 * @returns {string[]} the powers it has now (heldPowers)
 */
function saveConfig(name, { root, configFile, io }, { on, more = [], block = false, record }) {
  const cfg = readConfig(configFile);
  const before = entriesOf(cfg.obj, name, root).map((x) => x.event);
  const given = givenPowers(cfg.obj, name, root);
  let { text } = cfg;
  const afterWrite = [];
  const grab = { root, configFile, write: (_file, t) => { text = t; }, after: (fn) => afterWrite.push(fn) };
  const r = on ? HC.enableSample(name, { ...grab, block }) : before.length ? HC.disableSample(name, grab) : { code: 0 };
  if (r.code !== 0) refuse(r.lines.join(' '));
  if (on) text = withPowers(text, name, root, { before, given, more });
  const at = ['plugins', name];
  text = record ? SV().setJsonText(text, at, record) : SV().removeJsonText(text ?? '', at);
  if (text !== (cfg.text ?? '')) (io.write ?? writeAtomic)(configFile, text);
  for (const fn of afterWrite) fn();
  return heldPowers(parseJson(text.trim() ? text : '{}'), name, root);
}

/** True when the plugin's folder holds exactly the files that were added. False also when that could not be found out. */
function isAsAdded(name, root, record) {
  try {
    const now = folderState(name, root, record);
    return now.kind === 'folder' && !now.edited;
  } catch {
    return false; // error-ignored: the powers are then not given back, and the user is told
  }
}

const editedText = (name) => `The files of ${name} are not as they were added`;

/**
 * For `plugins enable|disable <name>`: { write, notes }. write is the writer hookCatalog.js gets: for a plugin that was added
 * here, the same write also keeps plugins.<name> true to what happened. Off keeps the powers the user had given. On gives
 * those back to the files they were given to; when the folder holds other files, an entry that is new gets none. notes
 * (filled by the write) says so, and also when the powers in `more` go to other files. more and point (turnOn, checked there): the powers and the place (pluginDecide.js)
 * the user gives now, also to a plugin that has no record.
 */
function switchWriter(name, on, { root, configFile, write = writeAtomic, more = [], point = null }) {
  const notes = [];
  let was;
  try {
    was = readConfig(configFile).obj;
  } catch {
    was = {}; // error-ignored: enable and disable read the same file and say what is wrong with it
  }
  const record = HC.sampleFor(name) ? null : recordOf(was, name);
  if (!record && !more.length && !point) return { write, notes };
  const given = record ? givenPowers(was, name, root) : [];
  const before = entriesOf(was, name, root).map((x) => x.event);
  const switched = (file, text) => {
    let [next, may] = [text, given];
    if (on) {
      const edited = record && given.length + more.length > 0 && !isAsAdded(name, root, record);
      next = withPowers(text, name, root, { before, given: edited ? [] : given, more });
      const now = parseJson(next);
      may = givenPowers(now, name, root);
      const lost = given.filter((w) => !hasPower(more, w));
      if (edited && lost.length && entriesOf(now, name, root).some((x) => !before.includes(x.event)))
        notes.push(`${editedText(name)}, so it does not get its powers back (${lost.join(', ')}). To give them anyway: ravenseat plugins enable ${name} --may ${lost.join(',')}`);
      else if (edited && more.length) notes.push(`${editedText(name)}. The powers you gave now (${more.join(', ')}) are for the files as they are.`);
    }
    if (point) next = SV().setJsonText(next, ['pluginDecides', point], name);
    return write(file, record ? SV().setJsonText(next, ['plugins', name], { ...record, on, may }) : next);
  };
  return { write: switched, notes };
}

/**
 * What the user can say yes to when the plugin is turned on: { plugin, powers, places, warning }. powers: powersOf's rows it
 * does not have; places: { point, by } for each place (pluginDecide.js pointsOf) it does not have, by: the plugin that has it,
 * or null; warning: the lines to show above a question about powers: the files of an added plugin are not the ones added.
 * Null when there is no such plugin or it cannot be turned on: enable then says why. Throws when the config cannot be read.
 */
function openAt(name, { root, configFile, obj = readConfig(configFile).obj }) {
  const plugin = HC.toEnable(name, root);
  if (!plugin || cannotTurnOn(plugin)) return null;
  const PD = require('./pluginDecide.js');
  const record = recordOf(obj, name);
  const edited = record !== null && !isAsAdded(name, root, record);
  // Stored powers come back only to the files that were added (switchWriter).
  const has = edited && !entriesOf(obj, name, root).length ? [] : heldPowers(obj, name, root);
  const places = PD.pointsOf(plugin).map((point) => ({ point, by: PD.pickOf(obj, point) }));
  return { plugin, powers: powersOf(plugin).filter((p) => !hasPower(has, p.power)), places: places.filter((x) => x.by !== name), warning: edited ? [`${editedText(name)}.`] : [] };
}

/** openAt for a text only: null also when the config cannot be read, which the write that follows says. */
function tryOpen(name, at) {
  try {
    return openAt(name, at);
  } catch {
    return null; // error-ignored: see above
  }
}

/**
 * The rows of the question at enable: the powers and, for a plugin that is for one place, that place. taken: another plugin has
 * it, so it is not ticked.
 */
function enableRows({ powers, places }) {
  const [only, second] = places;
  if (!only || second) return powers;
  const { WHAT } = require('./pluginDecide.js');
  const taken = only.by === null ? '' : `. ${shown(only.by)} decides that now, and a tick replaces it`;
  return [...powers, { power: only.point, why: '', what: `decides the ${WHAT[only.point]} ("pluginDecides" in queue.config.json)${taken}`, known: true, taken: only.by !== null, place: only }];
}

/**
 * `plugins enable <name>` with what the user said yes to, in one write: { code, lines }. Nothing is changed when a part of it is
 * refused: a power the plugin does not ask for, a place it is not for, or one another plugin has.
 * @param {{ may?: string[], decides?: string|null, over?: string|null|true, block?: boolean }} yes decides: the place; over:
 *   the plugin the user was told it takes the place from, or true for whichever has it
 */
function turnOn(name, { may = [], decides = null, over = null, block = false }, { root, configFile }) {
  const plain = !may.length && !decides;
  let [more, keepBlock] = [[], false];
  try {
    const open = plain ? null : openAt(name, { root, configFile });
    if (open) {
      more = checkMay(powersOf(open.plugin), may);
      if (decides) checkPlace(open, decides, over);
      const { obj } = readConfig(configFile);
      keepBlock = open.plugin.canBlock && entriesOf(obj, name, root).some(({ entry }) => entry.cmd.includes('--block'));
    } else if (!plain) decides = null; // enable says why it cannot be turned on
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    return { code: 1, lines: [`${e.message.replace(/\.$/, '')}. Nothing was changed.`] };
  }
  const { write, notes } = switchWriter(name, true, { root, configFile, more, point: decides });
  const r = HC.enableSample(name, { root, configFile, block: block || keepBlock, write, more: more.length > 0 || decides !== null });
  if (r.code !== 0) return r;
  return { code: 0, lines: [...r.lines, ...notes, ...placeLines(name, { root, configFile, decides })] };
}

/** Refuses a place the plugin is not for, or one that another plugin has when that was not named to the user. */
function checkPlace({ plugin, places }, point, over) {
  const PD = require('./pluginDecide.js');
  const { name } = plugin;
  if (!PD.pointsOf(plugin).includes(point)) refuse(`${name} does not decide the ${PD.WHAT[point]}, so --decides ${point} does not apply`);
  const by = places.find((x) => x.point === point)?.by ?? null;
  if (by !== null && over !== true && over !== by) refuse(`${shown(by)} decides the ${PD.WHAT[point]} now. To let ${name} do it instead: ravenseat plugins enable ${name} --decides ${point} --yes`);
}

/** What enable says about places, also on the board: the one that was given, and how to give one the plugin does not have. */
function placeLines(name, { root, configFile, decides = null }) {
  const PD = require('./pluginDecide.js');
  const open = tryOpen(name, { root, configFile });
  const lines = decides ? [`${name} decides the ${PD.WHAT[decides]} now (pluginDecides.${decides} in queue.config.json).`] : [];
  if (!open) return lines;
  const points = PD.pointsOf(open.plugin);
  // Its file does not say which place it is for, or if it is for one of these.
  // One command for each place: a "|" between them would be a pipe in a shell.
  if (points.length > 1) return open.places.length < points.length ? lines : [...lines, ...points.map((x) => `Its file says that it can decide something. If that is the ${PD.WHAT[x]}: ravenseat plugins enable ${name} --decides ${x}`)];
  for (const { point, by } of open.places)
    lines.push(`It can decide the ${PD.WHAT[point]}, and does not now${by === null ? '' : `: ${shown(by)} does`}. To let it: ravenseat plugins enable ${name} --decides ${point}${by === null ? '' : ' --yes'}`);
  return lines;
}

/** The powers the question at enable would ask about, for the check on who answers it (approval/hostOwner.js). */
function askedAtEnable(name, config, root) {
  return (openAt(name, { root, obj: config })?.powers ?? []).filter((p) => p.known).map((p) => p.power);
}

// ---- The plugin's folder -----------------------------------------------------------------------------------------------

/** The hooks folder of the project; refused when it, or .ravenseat, is a link that leads elsewhere. */
function hooksDir(root) {
  let at = root;
  for (const part of PM.PLUGIN_DIR.split('/')) {
    at = path.join(at, part);
    const stat = fs.lstatSync(at, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) refuse(`${at} is a link or a file, and it must be a plain folder`);
  }
  return at;
}

const kindOf = (p) => {
  const s = fs.lstatSync(p, { throwIfNoEntry: false });
  return !s ? 'none' : s.isDirectory() ? 'folder' : 'other';
};
const tmpName = (name, what) => `.${name}.${what}-${crypto.randomBytes(6).toString('hex')}.tmp`;

/** The part of a digest that an old version's folder name holds: which files were to take its place. */
const digestMark = (digest) => String(digest).replace('sha256:', '').slice(0, 12);

/**
 * After a stop halfway, or a rollback that a held file stopped. An old version that was moved aside (".<name>.old-<mark>-...")
 * is out of use only when the config says the files of <mark> are in; until then it is put back, unless the plugin's folder
 * now holds files of yours, and then both stay. Any other left folder of this plugin goes.
 */
function tidyUp(name, root, obj) {
  const base = hooksDir(root);
  if (kindOf(base) === 'none') return;
  const dest = path.join(base, name);
  const record = recordOf(obj, name);
  for (const f of fs.readdirSync(base).filter((n) => n.startsWith(`.${name}.`) && n.endsWith('.tmp'))) {
    const left = path.join(base, f);
    const mark = f.startsWith(`.${name}.old-`) ? f.slice(`.${name}.old-`.length).split('-')[0] : null;
    if (mark === null || !record || digestMark(record.digest) === mark) {
      dropLater(left);
      continue;
    }
    if (kindOf(dest) !== 'none') {
      const files = installedFiles(name, root);
      if (!files || digestMark(digestOf(files)) !== mark) continue;
      const aside = path.join(base, tmpName(name, 'new'));
      renameWithRetry(dest, aside);
      renameWithRetry(left, dest);
      dropLater(aside);
    } else renameWithRetry(left, dest);
  }
}

/**
 * Puts the files in place and then calls `then` (the config write). The files are written to a new folder first; when
 * anything fails, the folder is as it was before. The rollback deletes nothing before the old version is back; when a file
 * that is held open stops it, the old version is kept, the line says where, and tidyUp puts it back.
 */
function place(name, root, files, io, then) {
  const f = io.fsImpl ?? fs;
  const base = hooksDir(root);
  const dest = path.join(base, name);
  const fresh = path.join(base, tmpName(name, 'new'));
  const old = path.join(base, tmpName(name, `old-${digestMark(digestOf(files))}`));
  let moved = false;
  let placed = false;
  try {
    f.mkdirSync(fresh, { recursive: true });
    for (const { rel, data } of files) {
      const problem = pathProblem(rel); // checked again at the write itself, whatever read the files
      if (problem) refuse(`${shown(rel)} ${problem}`);
      const file = path.join(fresh, ...rel.split('/'));
      f.mkdirSync(path.dirname(file), { recursive: true });
      f.writeFileSync(file, data, { flag: 'wx', mode: 0o644 });
    }
    if (kindOf(dest) !== 'none') {
      renameWithRetry(dest, old, { fs: f });
      moved = true;
    }
    renameWithRetry(fresh, dest, { fs: f });
    placed = true;
    then();
  } catch (e) {
    try {
      if (placed) renameWithRetry(dest, fresh, { fs: f });
      if (moved) renameWithRetry(old, dest, { fs: f });
    } catch {
      // error-ignored: said in the line below. An add has no old version, and its files are off: the same add finishes it.
      if (moved) refuse(`It could not be done (${shown(e?.message ?? e)}), and a file in ${PM.PLUGIN_DIR}/${name} is held open. The old version is kept in ${old}, and the next ravenseat plugins update ${name} puts it back`, { changed: true });
    }
    dropLater(fresh, f);
    throw e;
  }
  if (moved) dropLater(old, f);
}

/** Removes a folder that is already out of use; one that is held open now is removed by the next command (tidyUp). */
function dropLater(p, f = fs) {
  try {
    f.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    return true;
  } catch {
    return false; // error-ignored: the folder has a dot name, so nothing reads it
  }
}

/** The installed files, or null when they cannot be compared (a link, a .git folder, over the limits). */
function installedFiles(name, root) {
  try {
    return filesFromFolder(path.join(hooksDir(root), name), LIMITS);
  } catch (e) {
    if (e instanceof Refused) return null;
    throw e;
  }
}

/** The state of a plugin's folder: { kind, files, edited }. edited: it is not what was added (or that is not known). */
function folderState(name, root, record) {
  const kind = kindOf(path.join(hooksDir(root), name));
  const files = kind === 'folder' ? installedFiles(name, root) : null;
  return { kind, files, edited: kind !== 'none' && (!files || digestOf(files) !== record?.digest) };
}

// ---- Add, update, remove -----------------------------------------------------------------------------------------------

/** The powers the user can answer about now: the ones this version can give, of a plugin that can be turned on. */
const askable = (l) => (l.cannotTurnOn ? [] : l.powers.filter((p) => p.known));

/** The powers the user said yes to, checked against what the plugin asks for and what this version can give. */
function checkMay(powers, may) {
  for (const w of may) {
    if (!powers.some((p) => p.power === w)) refuse(`The plugin does not ask for ${shown(w)}`);
    if (!MAY_WORDS.includes(w)) refuse(`This version cannot give ${shown(w)}: leave it out`);
  }
  return onlyKnown(may);
}

/** Refuses an add on a name that is in use. An old entry for the folder would turn the new plugin on with its powers. */
function checkFree(name, { root, configFile }) {
  const { obj } = readConfig(configFile);
  if (recordOf(obj, name)) refuse(`${name} is already added: ravenseat plugins update ${name}, or remove it first`);
  const [other] = entriesOf(obj, name, root);
  if (other) refuse(`An entry under hooks.${shown(other.event)} in queue.config.json already runs a script in the folder of ${name}. Turn that off first: ravenseat plugins disable ${name}`);
  const base = hooksDir(root);
  if (kindOf(path.join(base, name)) !== 'none' && !fs.readdirSync(base).includes(name))
    refuse(`${PM.PLUGIN_DIR} already has a folder that this disk reads as ${name}, spelled in another way. Move or delete it first`);
  return obj;
}

const HERE_ALREADY = (name) => `${PM.PLUGIN_DIR}/${name} is already there with other files, and it is never overwritten. Move or delete it first`;

/**
 * The look before an add. Reads the commit, the manifest and the agent files it names, nothing else of a link.
 * @param {string} text a GitHub link or a folder
 * @param {{ root: string, configFile: string, cwd?: string, io?: { fetchImpl?: Function, limits?: object } }} o
 * @returns {Promise<{ ok: true, look: { source: string, commit: string|null, plugin: object, powers: object[],
 *   cannotTurnOn: string|null, digest: string|null, agents: object[] } } | { ok: false, line: string }>} plugin:
 *   pluginManifest.checkManifest's fields; agents: agentsOf; digest: the hash of a folder's files (null for a link, whose commit says it)
 */
const lookUp = step(async (text, o) => {
  const l = await look(text, o);
  checkFree(l.plugin.name, o);
  // A folder has no commit that holds its files, so the yes is bound to all of them as they are now.
  const files = l.src.folder ? filesFromFolder(l.src.folder, { ...LIMITS, ...o.io?.limits }, { leftOut: [] }) : null;
  const agents = await agentsOf(l.plugin, files ? dataIn(files) : agentFrom(l, o.io ?? {}));
  return { look: { ...l, digest: files && digestOf(files), agents } };
});

/** What the record keeps of the yes to a plugin's task types (pluginManifest.js pluginTypes compares it), or nothing. */
const typesOf = (plugin) => (plugin.types ? { types: PM.typesMark(plugin.types) } : {});

/**
 * The plugin's agent files made reviewers here (lib/helperFiles.js setPluginReviewers), as lines for the user. It comes after
 * the config write, so a stop in between leaves a plugin without its reviewers, never an approved agent without its plugin.
 */
function takeReviewers(plugin, files, { root, folder = null, configFile }, yes) {
  const wanted = plugin.reviewers.map((r) => ({ name: r.name, text: files.find((f) => f.rel === r.file).data.toString('utf8') }));
  if (!folder && !wanted.length) return [];
  try {
    if (!folder) throw new Error('the queue\'s folder is not known');
    return require('./helperFiles.js').setPluginReviewers(plugin.name, wanted, { root, folder, config: readConfig(configFile).obj, yes });
  } catch (e) {
    const byHand = plugin.reviewers.map((r) => `ravenseat helpers add ${PM.PLUGIN_DIR}/${plugin.name}/${r.file}`);
    return [`The reviewers of ${plugin.name} could not be updated now (${shown(e?.message ?? e)}). ${byHand.length ? `Add them yourself: ${byHand.join(', ')}` : 'See which are left with: ravenseat helpers'}`];
  }
}

/**
 * The yes: fetches exactly what was looked at and writes it. on false is Add only: off, with no powers.
 * @param {object} l lookUp's look
 * @param {{ on: boolean, may?: string[], agents?: boolean }} choice may: the powers left ticked; agents: the user was shown
 *   the plugin's agent files and answered, so a yes that turns it on also approves them as reviewers
 * @returns {Promise<object>} name, on, may, leftOut, and reviewers: lines about its agent files
 */
const addPlugin = step(async (l, { on, may = [], agents = false }, { root, configFile, folder = null, io = {} }) => {
  const { name } = l.plugin;
  const given = on ? checkMay(l.powers, may) : [];
  if (on && l.cannotTurnOn) refuse(`${name} cannot be turned on: ${l.cannotTurnOn}. It can be added and left off`);
  checkFree(name, { root, configFile });
  const { files, leftOut, agents: fetched } = await fetchFiles(l, io);
  const digest = digestOf(files);
  if ((l.digest && l.digest !== digest) || JSON.stringify(fetched) !== JSON.stringify(l.agents)) refuse(`The files in ${shown(l.source)} are not the ones you were shown any more: look at it again`);
  tidyUp(name, root, checkFree(name, { root, configFile })); // again: the fetch took time
  const asked = askable(l).map((p) => p.power);
  const save = () => saveConfig(name, { root, configFile, io }, { on, more: given, record: { on, may: given, asked, source: l.source, commit: l.commit, digest, ...typesOf(l.plugin) } });
  const now = folderState(name, root, { digest });
  if (now.edited) refuse(HERE_ALREADY(name));
  if (now.kind === 'folder') save(); // the same files, left by a stop before the config was written
  else place(name, root, files, io, save);
  return { name, on, may: given, leftOut, reviewers: takeReviewers(l.plugin, files, { root, folder, configFile }, on && agents) };
});

/**
 * The look before an update: the new commit's files are read into memory and compared, nothing is written. A plugin with a
 * power that has no answer yet is not up to date, also when its files are.
 * @returns {Promise<object>} upToDate (with look, given and edited), or look, changes ([{ rel, change, diff }]), given
 *   (every power it keeps on any entry: heldPowers), fresh (the powers to ask about: every one the user has not answered, also one an older version could not give),
 *   later (the ones that cannot be given now), asked (what is answered after a yes), leftOut, edited, on, from
 *   ({ version, commit }), had and hadIssues (the events in the copy that is there now, and if it fetches issues; [] and
 *   false when it cannot be read)
 */
const planUpdate = step(async (name, { root, configFile, io = {} }) => {
  if (HC.sampleFor(name)) refuse(`${name} is a sample that ships with Ravenseat, so a new version comes with Ravenseat itself`);
  const { obj } = readConfig(configFile);
  checkName(name, root, obj);
  const record = recordOf(obj, name);
  if (!record || typeof record.source !== 'string') refuse(`${shown(name)} was not added from a link or a folder, so there is nothing to update from`);
  tidyUp(name, root, obj);
  const l = await look(record.source, { root, cwd: root, io });
  if (l.plugin.name !== name) refuse(`The plugin at ${l.source} is now named ${l.plugin.name}: remove ${name} and add it again`);
  const now = folderState(name, root, record);
  const missing = now.kind === 'none';
  const given = heldPowers(obj, name, root, HC.entryNames(l.plugin));
  const answered = [...given, ...(Array.isArray(record.asked) ? record.asked : [])];
  const open = l.powers.filter((p) => !answered.includes(p.power));
  const fresh = askable(l).filter((p) => open.includes(p));
  // Types with no yes on record: an older Ravenseat added the plugin, and could not ask about them.
  const settled = !missing && !fresh.length && (!l.plugin.types || record.types === PM.typesMark(l.plugin.types));
  const upToDate = { upToDate: true, look: l, given, edited: now.edited };
  if (settled && l.commit && l.commit === record.commit) return upToDate;
  const { files, leftOut, agents } = await fetchFiles(l, io);
  if (settled && !l.commit && digestOf(files) === record.digest) return upToDate;
  const installed = now.files?.find((f) => f.rel === PM.MANIFEST_FILE);
  let was = null;
  try {
    was = installed ? readManifest(installed.data.toString('utf8'), name).plugin : null;
  } catch {
    was = null; // error-ignored: only the version it is updated from is not known then
  }
  return {
    upToDate: false,
    look: { ...l, agents },
    files,
    leftOut,
    record,
    changes: changesOf(now.files ?? [], files, [l.plugin.script, ...[...l.plugin.commands, ...l.plugin.panels, ...(l.plugin.issues ? [l.plugin.issues] : [])].map((c) => c.script),...l.plugin.pages.map((x) => x.file)]),
    given,
    fresh,
    later: open.filter((p) => !fresh.includes(p)).map((p) => ({ ...p, known: false })),
    asked: l.powers.filter((p) => fresh.includes(p) || answered.includes(p.power)).map((p) => p.power),
    edited: now.edited,
    on: entriesOf(obj, name, root).length > 0,
    from: { version: was?.version ?? null, commit: record.commit ?? null },
    had: was ? [...was.events, ...was.laterEvents] : [],
    hadIssues: Boolean(was?.issues),
  };
});

/**
 * The yes to an update. may: new powers the user said yes to; the ones given before are kept.
 * @param {object} plan planUpdate's answer
 * @param {{ may?: string[], discardEdits?: boolean, agents?: boolean }} choice agents: as addPlugin's
 */
const applyUpdate = step(async (plan, { may = [], discardEdits = false, agents = false }, { root, configFile, folder = null, io = {} }) => {
  const { look: l } = plan;
  const { name } = l.plugin;
  const more = checkMay(l.powers, may);
  const { obj } = readConfig(configFile);
  if (JSON.stringify(recordOf(obj, name)) !== JSON.stringify(plan.record)) refuse(`${name} was changed in the meantime: run the update again`);
  const entries = entriesOf(obj, name, root);
  const on = entries.length > 0;
  if (on && l.cannotTurnOn) refuse(`The new version cannot be turned on: ${l.cannotTurnOn}`);
  const now = folderState(name, root, plan.record);
  if (now.edited && !discardEdits) refuse(`You have changed files in ${PM.PLUGIN_DIR}/${name}, and the update overwrites them. Add --discard-edits to do that`);
  const block = l.plugin.canBlock && entries.some(({ entry }) => entry.cmd.includes('--block'));
  const given = onlyKnown([...givenPowers(obj, name, root), ...more]);
  const digest = digestOf(plan.files);
  const record = { on, may: given, asked: plan.asked, source: plan.record.source, commit: l.commit, digest, ...typesOf(l.plugin) };
  let held = given;
  const save = () => {
    held = saveConfig(name, { root, configFile, io }, { on, more, block, record });
  };
  if (now.files && digestOf(now.files) === digest) save(); // only an answer is new
  else place(name, root, plan.files, io, save);
  return { name, on, may: held, reviewers: takeReviewers(l.plugin, plan.files, { root, folder, configFile }, on && agents) };
});

/** What a remove will meet: { edited, exists }. Refuses a name that is no plugin here. */
const removeState = step(async (name, { root, configFile }) => {
  if (HC.sampleFor(name)) refuse(`${name} is a sample that ships with Ravenseat: ravenseat plugins disable ${name} turns it off`);
  const { obj } = readConfig(configFile);
  checkName(name, root, obj);
  tidyUp(name, root, obj);
  const state = folderState(name, root, recordOf(obj, name));
  return { edited: state.edited, exists: state.kind !== 'none' };
});

/**
 * Turns a plugin off, takes its powers and its record away, and removes its folder. An edited copy is kept unless
 * discardEdits. The config goes first, so a stop halfway leaves no powers. folder (the data folder): its paired chat user is
 * forgotten too, so another plugin with the same name does not start with that user, and its reviewers are taken out.
 * @returns {Promise<object>} name, kept (the folder is still there because it was edited), stuck (it could not be removed),
 *   reviewers (lines about its agent files)
 */
const removePlugin = step(async (name, { discardEdits = false }, o) => {
  const { root, configFile, folder = null, io = {} } = o;
  const state = await removeState(name, o);
  if (!state.ok) refuse(state.line.replace(/ Nothing was changed\.$/, ''));
  saveConfig(name, { root, configFile, io }, { on: false, record: null });
  if (folder && !require('./pluginInbox.js').forget(folder, name))
    refuse(`${name} is off and has no powers, but its paired chat user could not be forgotten now, and its folder is still there. Try again: ravenseat plugins unpair ${name}, then remove it again`, { changed: true });
  const reviewers = takeReviewers({ name, reviewers: [] }, [], { root, folder, configFile }, false);
  const kept = state.exists && state.edited && !discardEdits;
  let stuck = false;
  if (state.exists && !kept) {
    const base = hooksDir(root);
    const old = path.join(base, tmpName(name, 'gone'));
    try {
      renameWithRetry(path.join(base, name), old);
      stuck = !dropLater(old);
    } catch {
      stuck = true; // error-ignored: said in the answer; the plugin is off and has no powers
    }
  }
  return { name, kept, stuck, reviewers };
});

// ---- The texts ---------------------------------------------------------------------------------------------------------

/**
 * The files whose diff may be left out when they hold a NUL byte: pictures, fonts, sound, film, archives and compiled code.
 * A NUL byte alone is no reason: it also fits in a comment, and node reads a file with any other ending as code.
 */
const NOT_TEXT = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|mp3|mp4|ogg|wav|webm|wasm|node|exe|dll|so|dylib)$/i;

/** True when every byte is text (UTF-8). Any other byte is printed as the same sign, so a change in it cannot be seen. */
function isText(d) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(d);
    return true;
  } catch {
    return false; // error-ignored: the answer
  }
}

/**
 * The rows of a file comparison: [{ rel, change: 'added'|'removed'|'changed', diff: string[] }]. scripts: the files the
 * plugin runs and its pages, whose diff is always shown. The lines the user has in a private file are never shown, only the plugin's new
 * ones. Where the diff cannot show a change, its first line says so: a changed file never has an empty diff.
 */
function changesOf(before, after, scripts) {
  const a = new Map(before.map((f) => [f.rel, f.data]));
  const b = new Map(after.map((f) => [f.rel, f.data]));
  const rows = [];
  for (const rel of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const [x, y] = [a.get(rel), b.get(rel)];
    if (x && y && x.equals(y)) continue;
    const lines = (d) => (d?.length ? d.toString('utf8').replace(/\n$/, '').split('\n') : []);
    let diff;
    if (NOT_TEXT.test(rel) && !scripts.includes(rel) && [x, y].some((d) => d?.includes(0))) diff = [y ? `(not a text file, now ${sizeText(y.length)}. What changed is not shown, and it may hold code)` : '(not a text file)'];
    else {
      const hidden = x && isPrivate(rel);
      diff = diffLines(hidden ? [] : lines(x), lines(y));
      if (hidden) diff.unshift('(the lines in your copy are not shown)');
      if ([x, y].some((d) => d && !isText(d))) diff.unshift('(this file has bytes that are not text. A change in them is not shown, and it may hold code)');
      else if (x && y && !diff.length) diff = ['(only the line break at the end is different)'];
    }
    rows.push({ rel, change: !x ? 'added' : !y ? 'removed' : 'changed', diff });
  }
  return rows;
}

/** Past this many pairs of lines the changed middle is shown as all old lines and then all new ones. */
const DIFF_CELLS_MAX = 4_000_000;
const DIFF_CONTEXT = 3;

/** A line diff: "- ", "+ " and "  " lines with 3 lines around each change, and "@@ line N" where lines are left out. */
function diffLines(a, b) {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const rows = b.slice(0, head).map((l) => [' ', l]);
  let [i, j] = [0, 0];
  if (x.length * y.length <= DIFF_CELLS_MAX) {
    // The longest common subsequence, counted from the end, so the walk below goes forward.
    const w = y.length + 1;
    const n = new Uint32Array((x.length + 1) * w);
    for (let p = x.length - 1; p >= 0; p -= 1) for (let q = y.length - 1; q >= 0; q -= 1) n[p * w + q] = x[p] === y[q] ? n[(p + 1) * w + q + 1] + 1 : Math.max(n[(p + 1) * w + q], n[p * w + q + 1]);
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) {
        rows.push([' ', x[i]]);
        i += 1;
        j += 1;
      } else if (n[(i + 1) * w + j] >= n[i * w + j + 1]) rows.push(['-', x[i++]]);
      else rows.push(['+', y[j++]]);
    }
  }
  for (; i < x.length; i += 1) rows.push(['-', x[i]]);
  for (; j < y.length; j += 1) rows.push(['+', y[j]]);
  for (const l of b.slice(b.length - tail)) rows.push([' ', l]);
  const keep = new Uint8Array(rows.length);
  rows.forEach(([sign], k) => {
    if (sign !== ' ') keep.fill(1, Math.max(0, k - DIFF_CONTEXT), k + DIFF_CONTEXT + 1);
  });
  const out = [];
  let line = 1;
  rows.forEach(([sign, text], k) => {
    if (keep[k] && k > 0 && !keep[k - 1]) out.push(`@@ line ${line}`);
    if (keep[k]) out.push(`${sign} ${shown(text.replace(/\r$/, ''))}`);
    if (sign !== '-') line += 1;
  });
  return out;
}

/**
 * Is this power ticked before the user has answered? Every one that can be given, but push-force and owner-answer: those
 * the user ticks (owner 23.12). The board's dialog has the same rule. Nor is a place that another plugin has (enableRows).
 */
const isTicked = (p) => p.known && !NAMED_WORDS.includes(p.power) && !p.taken;

/** The powers as lines, one each: a number for the ones that can be given, and a tick for the ones a plain Enter gives. */
function powerLines(powers) {
  let n = 0;
  return powers.map((p) => {
    const what = [p.what, p.why ? `Why: ${p.why}` : ''].filter(Boolean).join('. ');
    if (!p.known) return `  [ ] ${p.power}: ${what ? `${what} ` : ''}(needs a newer Ravenseat, not given)`;
    n += 1;
    return `  [${isTicked(p) ? 'x' : ' '}] ${n}. ${p.power}: ${what}`;
  });
}

/** What the dialog and an update say under a commit id that the user named and the default branch does not hold. */
const forkLines = (l) => (l.mayBeFork ? ['  This commit may come from a fork of that repository: GitHub shows the commits of forks at the same address, and this one was not found on its default branch.'] : []);

/** The line that names the files that are not taken along from a source folder, or none. */
const leftOutLines = (leftOut) => (leftOut.length ? [`Left out: ${leftOut.map(shown).join(', ')} (such files often hold secrets).`] : []);

/**
 * What `update --yes` was told and did not do: { lines, missed }. missed: something the user asked for is not so.
 * @param {object} plan planUpdate's answer
 * @param {{ may?: string[], discardEdits?: boolean }} choice
 */
function unusedOptions(plan, { may = [], discardEdits = false }) {
  const { name } = plan.look.plugin;
  const lines = [];
  let missed = false;
  const say = (option, why, isMissed) => {
    lines.push(`${option} was not used: ${why}.`);
    missed ||= isMissed;
  };
  if (discardEdits && !plan.edited) say('--discard-edits', `you have changed no file of ${name}`, false);
  if (!plan.upToDate) return { lines, missed };
  if (discardEdits && plan.edited) say('--discard-edits', `there is no new version, so the files you changed are still there. To get the original ones, remove ${name} and add it again`, true);
  for (const w of may) {
    const power = plan.look.powers.find((p) => p.power === w);
    if (hasPower(plan.given, w)) say(`--may ${w}`, `${name} already has it`, false);
    else if (!power) say(`--may ${shown(w)}`, 'the plugin does not ask for it', true);
    else if (!power.known) say(`--may ${w}`, 'it needs a newer Ravenseat', true);
    else if (plan.look.cannotTurnOn) say(`--may ${w}`, `${name} cannot be turned on now, ${plan.look.cannotTurnOn}`, true);
    else say(`--may ${w}`, `there is no new version, and you have answered no to it before (ravenseat plugins enable ${name} --may ${w} gives it)`, true);
  }
  return { lines, missed };
}

const eventText = (events, later) => [...events, ...later.map((e) => `${e} (needs a newer Ravenseat)`)].join(', ');
/** What a plugin with one of these events also gets, or none. The board's dialogs say the same (board/hooks.js timeLogWarning). */
const timeLogLines = (events) =>
  events.some(require('./pluginEvents.js').isWatch) ? ['  It gets whole rows of the time log, which can hold your decisions and answers, setting values and reasons.'] : [];

/** What an issue source runs by itself, and how often. */
const issuesText = (issues) => `${issues.run.join(' ')}, by itself every ${require('./issueSources.js').intervalOf({ plugin: issues.every }).every} while it is on`;

/** The task types and agent files a plugin brings, as the dialog and an update name them, or none. yes: what approves the files. */
const bringsLines = ({ plugin: p, agents }, yes) => [
  ...Object.entries(p.types ?? {}).flatMap(([name, t]) => [`  Task type: ${name}, on top of ${shown(PM.clean(t.base))}`, ...require('./taskTypes.js').changeLines(t).map((c) => `    ${c}`)]),
  ...agents.flatMap((r) => [`  Reviewer: ${r.name}, an agent file (${r.file})`, `    tools: ${r.tools}`, `    scan: ${r.level}`, ...r.notes.map((n) => `      ${n}`)]),
  ...(agents.length && yes ? [`  ${yes} also approves these agent files as reviewers${agents.some((r) => r.level === 'red') ? ', except one with a red scan' : ''}. One that changes later needs a new yes.`] : []),
];

/** The trusted-source dialog as text. The board shows the same facts. */
function dialogLines(l, { env = process.env } = {}) {
  const p = l.plugin;
  const lines = [`${p.title} (${p.name} ${p.version})`];
  if (p.description) lines.push(`  ${p.description}`);
  lines.push(`  Author: ${p.author || 'not named'}`, `  Source: ${shown(l.source)}`, `  Commit: ${l.commit ?? 'none (a folder on this machine)'}`, ...forkLines(l), `  Runs: ${p.run.join(' ')}`);
  for (const x of p.panels) lines.push(`  Panel: ${x.title}: ${x.run.join(' ')}`);
  for (const x of p.pages) lines.push(`  Page: ${x.title}: ${x.file}`);
  const events = eventText(p.events, p.laterEvents);
  // An issue source runs by itself, so "Events: none" alone would say that it never does.
  if (events || !p.issues) lines.push(`  Events: ${events || 'none'}`, ...timeLogLines(p.events));
  if (p.issues) lines.push(`  Fetches issues: ${issuesText(p.issues)}`);
  if (p.poll) lines.push(`  On a timer: every ${p.poll} seconds while it is on`);
  for (const e of p.env) lines.push(`  Environment: ${e.name}${e.required ? ' (required)' : ''}${env[e.name] ? '' : ', not set'}${e.help ? `: ${e.help}` : ''}`);
  lines.push(...bringsLines(l, l.cannotTurnOn ? null : 'Your answer here, when it turns the plugin on,'));
  if (l.powers.length) lines.push('Powers it asks for:', ...powerLines(l.powers));
  lines.push('The plugin runs with your rights on this machine.');
  if (l.cannotTurnOn) lines.push(`It cannot be turned on now: ${l.cannotTurnOn}.`);
  return lines;
}

/** An update as text: from and to, the files, the diff, the powers kept and the new ones. */
function updateLines(plan) {
  const { look: l, from } = plan;
  const short = (c) => (c ? ` at ${c}` : '');
  const lines = [`${l.plugin.title} (${l.plugin.name}): ${from.version ?? 'unknown version'}${short(from.commit)} to ${l.plugin.version}${short(l.commit)}`, `  Source: ${shown(l.source)}`, ...forkLines(l)];
  // Only what is new: the user has said yes to the events it has.
  const [events, later] = [l.plugin.events, l.plugin.laterEvents].map((list) => list.filter((e) => !plan.had.includes(e)));
  if (events.length + later.length) lines.push(`  New events: ${eventText(events, later)}`, ...timeLogLines(events));
  if (l.plugin.issues && !plan.hadIssues) lines.push(`  New: fetches issues: ${issuesText(l.plugin.issues)}`);
  lines.push(...bringsLines(l, plan.on ? 'Your answer here' : null));
  if (!plan.changes.length) lines.push('No file is different.');
  for (const c of plan.changes) lines.push(`  ${c.change} ${shown(c.rel)}`);
  for (const c of plan.changes) lines.push('', `--- ${shown(c.rel)} (${c.change})`, ...c.diff);
  lines.push('', ...leftOutLines(plan.leftOut), `Powers it keeps: ${plan.given.join(', ') || 'none'}`);
  if (plan.fresh.length + plan.later.length) lines.push('Powers it asks for that you have not answered:',...powerLines([...plan.fresh, ...plan.later]));
  if (plan.edited) lines.push('You have changed files in this copy. The update overwrites your changes.');
  return lines;
}

/**
 * The powers a plugin has now, on an entry or stored while it is off: what an update keeps (the push guard asks about some of
 * them, hook-push-guard.mjs). name null: the ones any plugin has.
 */
function powersNow(cfg, name, root) {
  if (name !== null) return heldPowers(cfg, name, root);
  const lists = [...Object.values(isObject(cfg.plugins) ? cfg.plugins : {}), ...Object.values(isObject(cfg.hooks) ? cfg.hooks : {}).flat()];
  return onlyKnown(lists.flatMap((x) => onlyKnown(x?.may)));
}

module.exports = { POWER_TEXT, powersNow, linkNames, LIMITS, refuse, step, shown, nameProblem, isPrivate, isText, hooksDir, checkFree, place, digestOf,lookUp, addPlugin, planUpdate, applyUpdate, removeState, removePlugin, switchWriter, tryOpen, enableRows, turnOn, placeLines, askedAtEnable, powerLines, dialogLines, updateLines, leftOutLines, isTicked, unusedOptions };
