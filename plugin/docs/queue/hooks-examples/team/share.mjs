// share.mjs: the team's shared list, kept in a small private git repo. Everything that is sent or fetched goes through this
// file, so a server can take git's place later: list(), change(id, fn) and add(record), and join, leave and tick on top. side()
// is a branch of its own for what is no task.
//
// How two people never get the same task: every change is one commit on the newest list, sent without force. Git takes the
// first one and refuses the other, which then fetches, asks its rule again and tries again.
// The clone is bare and used by nothing else, so a process that dies leaves no half written file for the next one.
// What comes from the repo is data from others: recordOf() is the only way in and the only way out.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

/** A module of Ravenseat's own, from the folder of the command line that runs this plugin. */
export function core(name) {
  if (!process.env.RAVENSEAT_CLI) throw new Fault('RAVENSEAT_CLI is not set: this script is started by ravenseat');
  return require(path.join(path.dirname(process.env.RAVENSEAT_CLI), 'lib', name));
}

export const FORMAT = 1;
export const STATUSES = Object.freeze(['open', 'working', 'review', 'pr', 'delivered', 'dropped']);
const BRANCH = 'ravenseat-team';
const THEIRS = 'refs/team/theirs';
const MINE = 'refs/team/mine';
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ID = /^t-[a-z0-9]{8}$/;
const FILE = /^(?:team\.json|people\/[a-z0-9][a-z0-9-]{0,31}\.json|tasks\/t-[a-z0-9]{8}\.json)$/;
const FILE_MAX = 64 * 1024;
const LIST_MAX = 200;
const ANSWER_MS = 10_000;
const FIRST_MS = 30_000; // join: the person's git may have to look up a login
const LOCK_MS = 30_000;
const TRY_MS = 45_000; // five people at once took 28 s at most when it was measured
const SEEN_MS = 8 * 60 * 60_000; // how often a person's own file is written when nothing else is sent

/**
 * A failure with a text for the user: one line that says what is wrong and what to do. gone: set when the repo did answer and
 * the team's list is not in it any more, and says so in words for `leave`.
 */
export class Fault extends Error {
  constructor(message, { gone = null } = {}) {
    super(message);
    this.gone = gone;
  }
}

export const isName = (v) => typeof v === 'string' && NAME.test(v) && v !== 'none';
export const isStarted = (r) => r.startedBy !== null && ['working', 'review', 'pr'].includes(r.status);
export const isEnded = (r) => ['delivered', 'dropped'].includes(r.status);

// ---- The records --------------------------------------------------------------------------------------------------------

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cut = (s, max) => [...s].slice(0, max).join('');
/** One line without the characters that can change or hide what a terminal or a page shows. */
const line = (v, max) => (typeof v === 'string' ? cut(v.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]+/gu, ' ').trim(), max) : '');
const lines = (v, max) => (typeof v === 'string' ? cut(v.split(/\r?\n/).map((l) => line(l, max)).join('\n').trim(), max) : '');
const words = (v) => (Array.isArray(v) ? v.map((x) => line(x, 300)).filter(Boolean).slice(0, LIST_MAX) : []);
/** A full path, a drive, a file address, a parent step anywhere, or a home variable. */
const OUTSIDE = /^[\\/~]|^[a-z]:|(?:^|[^a-z])[a-z]:[\\/]|\bfile:|(?:^|[\\/])\.\.(?:[\\/]|$)|\$(?:\{|env:|(?:HOME(?:PATH|DRIVE)?|USERPROFILE)(?:[\\/]|$))|%[^%\\/]+%/i;
/** Paths in the project only: a full path would tell the others about this computer. */
const paths = (v) => words(v).filter((p) => !OUTSIDE.test(p));
const nameOr = (v) => (isName(v) ? v : null);
function timeOr(v) {
  const at = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}
export const linkOr = (v) => (typeof v === 'string' && v.length <= 500 && /^https?:\/\/[^\s"'<>]+$/i.test(v) && line(v, 500) === v ? v : null);

/** A shared task built field by field: nothing but these fields is ever sent, and nothing else is taken in. */
export const recordOf = (o) => ({
  format: FORMAT,
  id: ID.test(o.id) ? o.id : null,
  title: line(o.title, 200),
  description: lines(o.description, 2000),
  responsible: nameOr(o.responsible),
  status: STATUSES.includes(o.status) ? o.status : 'open',
  startedBy: nameOr(o.startedBy),
  localId: line(o.localId, 80) || null,
  branch: line(o.branch, 200) || null,
  files: paths(o.files),
  db: words(o.db),
  shared: paths(o.shared),
  link: linkOr(o.link),
  waitsFor: isMap(o.waitsFor) && ID.test(o.waitsFor.id) ? { id: o.waitsFor.id, name: nameOr(o.waitsFor.name), since: timeOr(o.waitsFor.since) } : null,
  addedBy: nameOr(o.addedBy),
  since: timeOr(o.since),
  updatedAt: timeOr(o.updatedAt),
  mark: line(o.mark, 40) || null,
});

const mask = (text) => core('backup.js').maskFile('text', text).text;
/**
 * The title and description of a task: secrets masked as in the backup, before the cut, which could split one.
 * Only for a person's own text: the values of this computer's .env must not rewrite what a colleague wrote.
 */
const masked = ({ title, description }) => ({ title: line(mask(line(title, Infinity)), 200).trim(), description: lines(mask(lines(description, Infinity)), 2000).trim() });

/** The object in a file of the repo and its state: 'ok', 'newer' (a later format) or 'unreadable'. text null: too large, or no plain file. */
function parsed(text) {
  let raw = null;
  try {
    raw = text === null ? null : core('stateFile.js').parseJson(text);
  } catch {
    // error-ignored: shown as unreadable, the others still count
  }
  if (!isMap(raw)) return { raw: {}, state: 'unreadable' };
  if (raw.format === FORMAT) return { raw, state: 'ok' };
  return { raw, state: Number.isInteger(raw.format) && raw.format > FORMAT ? 'newer' : 'unreadable' };
}

/** A task as it lies in the repo, with its state. A bad name in a started task is unreadable, never a task nobody has. */
function readTask(id, text) {
  const { raw, state } = parsed(text);
  const nameOk = (v) => v === null || isName(v);
  const good = raw.id === id && line(raw.title, 200) && STATUSES.includes(raw.status) && nameOk(raw.responsible) && nameOk(raw.startedBy);
  if (state === 'ok' && good) return { ...recordOf(raw), state };
  return { ...recordOf({ title: raw.title }), id, status: null, state: state === 'ok' ? 'unreadable' : state };
}

function readPerson(name, text) {
  const { raw, state } = parsed(text);
  return { name, updatedAt: state === 'ok' ? timeOr(raw.updatedAt) : null, state: state === 'ok' && raw.name !== name ? 'unreadable' : state };
}

// ---- The rules: what change() asks each time, on the newest list. A text is a no, null is nothing to change ----------------

/** A time as this computer's clock says it: 10:20, or with the date when it is not today. */
export function when(iso, now = Date.now()) {
  const [d, today] = [new Date(iso), new Date(now)];
  const two = (n) => String(n).padStart(2, '0');
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return d.toDateString() === today.toDateString() ? clock : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${clock}`;
}
const since = (r) => (r.since ? ` since ${when(r.since)}` : '');

/** Is the one who started a task away? (name, view) => since when, or null. By default nobody is, so a started task is theirs. */
const nobodyAway = () => null;

/**
 * Sets who is responsible (null: nobody). On a started task only when the one who started it is away: it is then open again.
 * The new person has no task for it in their queue yet.
 */
export const assignTo = (name, away = nobodyAway) => (r, view) => {
  const { people } = view;
  const free = isStarted(r) && away(r.startedBy, view) !== null;
  if (isStarted(r) && !free) return `${r.startedBy} has started "${r.title}"${since(r)}, so the responsible person cannot be changed`;
  if (isEnded(r)) return `"${r.title}" is ${r.status}, so nobody can be made responsible for it`;
  if (name !== null && !people.some((p) => p.name === name)) return `there is no ${name} in the team. The team: ${people.map((p) => p.name).join(', ')}`;
  return r.responsible === name && !free ? null : { ...r, status: 'open', startedBy: null, responsible: name, localId: null, waitsFor: null };
};

/** I start this task. facts: localId, branch, files, db, shared. */
export const take = (me, facts, at) => (r) => {
  if (isEnded(r)) return `"${r.title}" is ${r.status}`;
  if (r.startedBy !== null) return r.startedBy === me && r.localId === facts.localId ? null : `${r.startedBy} has started "${r.title}"${since(r)}`;
  if (r.responsible !== null && r.responsible !== me) return `${r.responsible} is responsible for "${r.title}"`;
  const { localId, branch, files, db, shared } = facts;
  return { ...r, localId, branch, files, db, shared, status: 'working', startedBy: me, responsible: me, waitsFor: null, since: at };
};

/** Takes away a task that nobody has started, that I have, or that someone who is away has. */
export const drop = (me, away = nobodyAway) => (r, view) => {
  if (isEnded(r)) return `"${r.title}" is already ${r.status}`;
  if (isStarted(r) && r.startedBy !== me && away(r.startedBy, view) === null) return `${r.startedBy} has started "${r.title}"${since(r)}, so only ${r.startedBy} can drop it`;
  return { ...r, status: 'dropped', waitsFor: null };
};

/** A task of mine with what my queue says of it now. What is null there is not known, and stays. A parked one is let go. */
export function updated(r, facts) {
  const next = recordOf({ ...r, ...Object.fromEntries(Object.entries(facts ?? {}).filter(([, v]) => v !== null && v !== undefined)) });
  return next.status === 'open' ? { ...next, startedBy: null } : next;
}

// ---- Git ----------------------------------------------------------------------------------------------------------------

/** What went wrong with a call to the repo, in one line. next: what that means for the user's change. */
function faultOf(r, ms, next) {
  if (r.timedOut) return new Fault(`no answer from the team's repo in ${Math.round(ms / 1000)} seconds. ${next}`);
  const said = core('backup.js').said(r);
  if (/\b40[134]\b|not found|does not (?:exist|appear)|permission denied|access denied|authentication|could not read (?:username|password)|terminal prompts disabled/i.test(r.stderr))
    return new Fault(`the team's repo is gone, or your git may not use it (${said}). Check it with: git ls-remote <the repo>. ${next}`);
  if (/could not resolve|unable to access|connection|network|unreachable|timed out/i.test(r.stderr)) return new Fault(`no contact with the team's repo (${said}). ${next}`);
  return new Fault(`git could not exchange with the team's repo: ${said}. ${next}`);
}

/**
 * A path as every line of the stream has it, in git's own quotes. A name can come from the repo, and a line break in it would
 * begin a command of its own.
 */
const quoted = (file) => `"${file.replace(/["\\\p{Cc}]/gu, (c) => [...Buffer.from(c)].map((b) => `\\${b.toString(8).padStart(3, '0')}`).join(''))}"`;

/** One commit for git fast-import. files: { path: object or bytes to write, or null to remove }. */
function commitStream({ tip, who, at, about, files }) {
  const data = (value) => {
    const bytes = Buffer.from(value);
    return Buffer.concat([Buffer.from(`data ${bytes.length}\n`), bytes, Buffer.from('\n')]);
  };
  const parts = [`commit ${MINE}\ncommitter ${who} <${who}@team.invalid> ${Math.floor(at / 1000)} +0000\n`, data(about), tip ? `from ${tip}\n` : ''];
  // What goes, first: a folder can take the place of a file in the same commit.
  for (const [file, value] of Object.entries(files)) if (value === null) parts.push(`D ${quoted(file)}\n`);
  for (const [file, value] of Object.entries(files)) if (value !== null) parts.push(`M 100644 inline ${quoted(file)}\n`, data(Buffer.isBuffer(value) ? value : `${JSON.stringify(value, null, 1)}\n`));
  return Buffer.concat([...parts, '\ndone\n'].map((p) => Buffer.from(p)));
}

/** The answer of `git cat-file --batch`: the bytes of each, in the order they were asked for. */
function batchBytes(bytes, count) {
  const texts = [];
  let at = 0;
  while (texts.length < count) {
    const end = bytes.indexOf(10, at);
    const size = Number(/^\S+ blob (\d+)$/.exec(bytes.subarray(at, Math.max(at, end)).toString())?.[1]);
    if (!Number.isInteger(size)) throw new Fault('the copy of the team\'s list on this computer could not be read. Run ravenseat team join again');
    texts.push(bytes.subarray(end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return texts;
}

/**
 * The team of one project.
 * @param {{ root: string, home?: string, git?: Function, host?: object, now?: () => number, wait?: (ms: number) => Promise<void> }} o
 *   root: the project's main folder; git: one git call, as runGit in lib/backup.js; host: how repoVisibility.js asks the Git host
 */
export async function openShare({ root, home = os.homedir(), git = core('backup.js').runGit, host = {}, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const B = core('backup.js');
  const FB = core('store/fileBackend.js');
  const project = await B.firstCommit({ at: (args) => git(args) }, root);
  if (!project) throw new Fault('the project needs git and at least one commit before it can have a team');
  const dir = path.join(home, '.ravenseat', 'team', project);
  const repo = path.join(dir, 'list.git');
  const at = (name) => path.join(dir, name);
  const readJson = (name) => {
    if (!fs.existsSync(at(name))) return null;
    let v = null;
    try {
      v = core('stateFile.js').parseJson(fs.readFileSync(at(name), 'utf8'));
    } catch {
      // error-ignored: said below
    }
    if (!isMap(v)) throw new Fault(`${at(name)} is damaged. Delete the folder ${dir} and join again`);
    return v;
  };
  const writeJson = (name, value) => FB.writeJson(at(name), value);
  let joined = readJson('joined.json'); // { url, name }
  const stamp = () => new Date(now()).toISOString();

  // hooksPath and gc: the person's own git settings must neither run something here nor leave a process behind.
  const inClone = (where) => (args, o) => git(['-c', `core.hooksPath=${at('no-hooks').replaceAll('\\', '/')}`, '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '--git-dir', where, ...args], o);
  const mustIn = (where) => async (args, o) => {
    const r = await inClone(where)(args, o);
    if (r.code !== 0) throw new Fault(`git ${args[0]} failed in ${where}: ${B.said(r)}`);
    return r;
  };
  const inRepo = inClone(repo);
  const must = mustIn(repo);
  /** The files at a commit: [{ file, sha, size, plain }]. plain: an ordinary file, no link and no repo. */
  const treeOf = async (run, tip) =>
    (await run(['ls-tree', '-r', '-z', '-l', tip])).stdout.split('\0').flatMap((l) => {
      const m = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t([^]*)$/.exec(l);
      return m ? [{ file: m[5], sha: m[3], size: Number(m[4]), plain: m[2] === 'blob' && m[1] !== '120000' }] : [];
    });
  /** The bytes behind these hashes, in their order. */
  const bytesOf = async (run, shas) => (shas.length ? batchBytes((await run(['cat-file', '--batch'], { input: shas.map((s) => `${s}\n`).join('') })).bytes, shas.length) : []);
  async function makeClone(where) {
    if (fs.existsSync(where)) return;
    fs.mkdirSync(dir, { recursive: true });
    const r = await git(['init', '-q', '--bare', '--template=', where]);
    if (r.code !== 0) throw new Fault(`git init failed: ${B.said(r)}`);
  }

  /** The list as it is at a commit. */
  async function read(tip) {
    const rows = (await treeOf(must, tip)).filter((r) => FILE.test(r.file));
    const plain = rows.filter((r) => r.plain && r.size <= FILE_MAX);
    const texts = await bytesOf(must, plain.map((r) => r.sha));
    const textOf = new Map(plain.map((r, i) => [r.file, texts[i].toString('utf8')]));
    const under = (folder, make) => rows.filter((r) => r.file.startsWith(folder)).map((r) => make(r.file.slice(folder.length, -'.json'.length), textOf.get(r.file) ?? null));
    return { team: rows.some((r) => r.file === 'team.json') ? parsed(textOf.get('team.json') ?? null) : null, people: under('people/', readPerson), tasks: under('tasks/', readTask) };
  }

  function checkTeam({ team }) {
    if (!team || team.state === 'unreadable') throw new Fault('the repo has no readable team.json, so nothing was changed there');
    if (team.state === 'newer') throw new Fault('the team\'s list needs a newer Ravenseat: update it first. Nothing was changed there');
    if (team.raw.project !== project) throw new Fault(`this repo is the list of another project (its first commit is not the same). Each project has its own${joined ? '. To leave it: ravenseat team leave' : ''}`, { gone: 'the repo is the list of another project now' });
  }

  const sideLock = (name) => `${dir}.${name}.lock`;
  /** Runs `work` while no other process has this lock. It lies beside the folder, since leave removes that. */
  async function locked(work, lock = `${dir}.lock`) {
    const L = core('queueLock.js');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    for (const end = now() + LOCK_MS; ; await wait(200)) {
      const got = L.acquire(lock, { waitMs: 0 });
      if (got.ok)
        try {
          return await work();
        } finally {
          L.release(lock, got.me);
        }
      if (now() >= end) throw new Fault('another exchange with the team is still going on in this computer. Try again in a moment');
    }
  }

  /** Refuses a repo that is used for something else. The team's own branches do not count: a colleague may have joined just now. */
  async function mustBeEmpty(url, next) {
    const r = await inRepo(['ls-remote', '--heads', url], { timeoutMs: FIRST_MS });
    if (r.code !== 0) throw faultOf(r, FIRST_MS, next());
    const others = r.stdout.split('\n').map((l) => l.split('\trefs/heads/')[1]?.trim()).filter((b) => b && b !== BRANCH && !b.startsWith(`${BRANCH}-`));
    if (others.length) throw new Fault(`this repo has branches (${line(others.slice(0, 3).join(', '), 100)}${others.length > 3 ? ' and more' : ''}) but no team list, so it is used for something else. Use an empty one. Nothing was written to it`);
  }

  /** Gets the newest list. The tip, or null when the repo has no list yet, which only a first join accepts, in an empty repo. */
  async function fetchTip({ url, first, next }) {
    const timeoutMs = first ? FIRST_MS : ANSWER_MS;
    const r = await inRepo(['fetch', '-q', '--no-tags', '--no-recurse-submodules', url, `+refs/heads/${BRANCH}:${THEIRS}`], { timeoutMs });
    if (r.code === 0) return (await must(['rev-parse', '--verify', THEIRS])).stdout.trim();
    if (!/couldn't find remote ref/i.test(r.stderr)) throw faultOf(r, timeoutMs, next());
    if (first) return mustBeEmpty(url, next).then(() => null);
    throw new Fault('the team\'s list is not in the repo any more. If it was removed on purpose: ravenseat team leave', { gone: 'the team\'s list is not in the repo any more' });
  }

  /**
   * What became of the last send, if this computer never heard: it is in the list when its commit is. The commit and not only
   * the task's mark, since a colleague may have changed the task after it arrived.
   * A command of an earlier run is kept in earlier.json until a command has used it: the timer may well come first.
   */
  async function settle(tip, run) {
    const sent = readJson('sending.json');
    if (!sent) return null;
    let arrived = tip === sent.commit;
    if (tip && !arrived) {
      const r = await inRepo(['merge-base', '--is-ancestor', sent.commit, tip]);
      if (r.code > 1) throw new Fault(`git merge-base failed in ${repo}: ${B.said(r)}`);
      arrived = r.code === 0;
    }
    if (sent.run !== run && !sent.retried) writeJson('earlier.json', { ...sent, arrived });
    fs.rmSync(at('sending.json'), { force: true });
    return { ...sent, arrived };
  }

  /**
   * Fetch, ask, write, send, and again when someone else was first.
   * @param {(view: object, earlier: object|null) => { files?: object, value: unknown }} edit asked on each newest list. No files:
   *   nothing is sent. earlier: a command of an earlier run that was cut off, with `arrived` and its value
   * @param {{ after?: (value: unknown) => void, retried?: boolean }} [o] after: runs when it went well, while no other exchange
   *   can. retried: the next look does the same again by itself, so there is no change of the user's that can be lost
   */
  async function exchange(edit, { url = joined?.url, me = joined?.name, first = false, after = () => {}, retried = false } = {}) {
    const run = randomBytes(6).toString('hex');
    const done = (result) => {
      after(result.value);
      writeJson('state.json', { lastExchange: stamp(), lastFault: null });
      if (!retried) fs.rmSync(at('earlier.json'), { force: true });
      return result;
    };
    const next = () => {
      if (retried) return 'Your own work goes on; it is tried again by itself';
      if (readJson('sending.json')?.run === run) return 'It is not known whether the change arrived, so run the command again: it is not made twice';
      return first ? 'You have not joined. Check the address, and that you may use the repo, and join again' : 'The change was not sent, so run the command again';
    };
    if (!url) throw new Fault('you have not joined a team in this project. Start with: ravenseat team join <repo url> --name <your name>');
    return locked(async () => {
      try {
        const end = now() + TRY_MS;
        let last = null;
        for (let n = 1; ; n++) {
          const tip = await fetchTip({ url, first, next });
          const sent = await settle(tip, run);
          const earlier = readJson('earlier.json');
          if (sent?.run === run && sent.arrived) return done({ value: sent.value, earlier });
          // The same list and still refused: not a race but a rule at the host, such as a protected branch.
          if (last && last.tip === tip && !last.answer.timedOut && ++last.same > 3) throw faultOf(last.answer, ANSWER_MS, next());
          if (n > 1 && now() >= end) throw new Fault('the others send so often that the change did not get through. Try again in a moment');
          const view = tip ? await read(tip) : { team: null, people: [], tasks: [] };
          if (tip || !first) checkTeam(view);
          const { files, value } = edit(view, earlier);
          if (!files || !Object.keys(files).length) return done({ value, earlier });
          await must(['fast-import', '--quiet', '--force', '--done'], { input: commitStream({ tip, who: me, at: now(), about: Object.keys(files).join(' ').slice(0, 200), files }) });
          const commit = (await must(['rev-parse', '--verify', MINE])).stdout.trim();
          writeJson('sending.json', { run, commit, url, value, retried }); // before the send: a process that dies here is settled by the next one
          const answer = await inRepo(['push', '-q', url, `${MINE}:refs/heads/${BRANCH}`], { timeoutMs: ANSWER_MS });
          if (answer.code === 0) {
            await must(['update-ref', THEIRS, commit]);
            fs.rmSync(at('sending.json'), { force: true });
            return done({ value, earlier });
          }
          last = { tip, answer, same: last?.tip === tip ? last.same : 0 };
          await wait(Math.random() * 400 * Math.min(n, 5));
        }
      } catch (e) {
        if (joined) writeJson('state.json', { ...readJson('state.json'), lastFault: e.message });
        throw e;
      }
    });
  }

  const newId = () => `t-${Array.from(randomBytes(8), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('')}`;
  const person = (name) => ({ format: FORMAT, name, updatedAt: stamp() });
  const sealed = (r) => recordOf({ ...r, updatedAt: stamp(), mark: randomBytes(5).toString('hex') });
  /** The tasks started on this computer, { shared id: local id }: the same name can be used on two of them. */
  const here = () => readJson('here.json') ?? {};
  /** This task is not started here after all. Only inside an exchange, whose lock guards the file. */
  const notHere = (id) => {
    const { [id]: was, ...rest } = here();
    if (was !== undefined) writeJson('here.json', rest);
  };

  /**
   * What the checks (check.mjs) remember on this computer. Never sent. fn changes it while no other process can; without fn it
   * is only read. All but `seen` go by the task's id in this queue: ids (its shared id), stops, allowed, late, lines, sent (the
   * record of one that is started here), lost (the shared id of one that was started here and is not mine any more), before (the
   * times its record had before my starts). proposed: { shared id: local id }.
   */
  function memory(fn) {
    const get = () => ({ ids: {}, stops: {}, allowed: {}, late: {}, lines: {}, sent: {}, lost: {}, before: {}, proposed: {}, seen: {}, ...readJson('memory.json') });
    if (!fn) return get();
    const L = core('queueLock.js');
    const got = L.acquire(`${dir}.memory.lock`);
    if (!got.ok) throw new Fault('another look at the team\'s list is still going on in this computer. Try again in a moment');
    try {
      const m = get();
      fn(m);
      writeJson('memory.json', m);
      return m;
    } finally {
      L.release(`${dir}.memory.lock`, got.me);
    }
  }

  /** The record of a task that began in this queue. The text is masked, since it is new to the others. */
  const draft = ({ title, description }) => ({ ...masked({ title, description }), responsible: joined.name, startedBy: null, status: 'open', link: null, addedBy: joined.name, since: stamp() });

  /**
   * Changes one task by a rule. fn gets the task and the whole list, and gives the new task, a text (why not) or null (nothing
   * to change). id null: a new task. isNew: with this id it may not be in the list yet, and fn then gets null as the task.
   * @returns {Promise<{ ok: boolean, why?: string, record: object|null, earlier: object|null }>}
   */
  async function change(id, fn, { isNew = id === null, retried = false } = {}) {
    const made = id ?? newId();
    let claimed = false;
    const { value, earlier } = await exchange((view, before) => {
      if (claimed) {
        // The send of my start was refused, and this newer list may say no.
        notHere(made);
        claimed = false;
      }
      const old = view.tasks.find((t) => t.id === made) ?? null;
      const no = (why) => ({ value: { ok: false, why, record: old } });
      if (!isNew && !old) return no(`there is no shared task ${line(String(id), 40)}. See them with: ravenseat team status`);
      if (old?.state === 'newer') return no(`${made} needs a newer Ravenseat, so it was not changed`);
      if (old && old.state !== 'ok') return no(`${made} is unreadable in the repo, so it was not changed`);
      const next = fn(old, view, before);
      if (typeof next === 'string') return no(next);
      if (!next) return { value: { ok: true, record: old } };
      const record = sealed({ ...next, id: made });
      if (isStarted(record) && record.startedBy === joined.name && record.localId) {
        writeJson('here.json', { ...here(), [made]: record.localId });
        claimed = true;
      }
      return { files: { [`tasks/${made}.json`]: record }, value: { ok: true, record } };
    }, { retried, after: ({ ok, record }) => { if (ok && record && isEnded(record)) notHere(made); } }); // my own drop, so the timer need not wonder where it went
    return { ...value, earlier };
  }

  /** A new task. The same one again after a send that was cut off, but did arrive, is not added twice. */
  async function add({ title, description = '', responsible = null, link = null }) {
    if (link !== null && (/^https?:\/\/[^/?#]*@/i.test(link) || mask(link) !== link)) throw new Fault('the link holds a login, a known secret or a value from this project\'s .env, so the task was not added. Give a link without it');
    let twin = null;
    const same = masked({ title, description });
    const r = await change(null, (_, view, earlier) => {
      const was = earlier?.arrived ? earlier.value?.record : null;
      const ended = view.tasks.some((t) => t.id === was?.id && isEnded(t));
      twin = was && !ended && was.title === same.title && was.description === same.description ? was : null;
      if (twin) return null;
      if (responsible !== null && !view.people.some((p) => p.name === responsible)) return `there is no ${responsible} in the team. The team: ${view.people.map((p) => p.name).join(', ')}`;
      return { ...same, responsible, link, status: 'open', addedBy: joined.name, since: stamp() };
    });
    return twin ? { ...r, record: twin } : r;
  }

  /** The list as it was fetched last, without the network. */
  async function picture() {
    if (!joined) return { me: null, joined: false, lastExchange: null, lastFault: null, people: [], tasks: [], here: {} };
    const { lastExchange = null, lastFault = null } = readJson('state.json') ?? {};
    const tip = (await must(['rev-parse', '--verify', THEIRS])).stdout.trim();
    const { people, tasks } = await read(tip);
    return { me: joined.name, joined: true, lastExchange, lastFault, people, tasks, here: here() };
  }

  /** Why this repo cannot hold the list, or the address to use and a note for the user. Nothing is sent. */
  async function checkRepo(address) {
    const bad = B.addressProblem(address);
    if (bad) throw new Fault(bad.replace(' for a backup', ''));
    const remotes = await git(['-C', root, 'remote', '-v']);
    if (remotes.code !== 0) throw new Fault(`git could not say which remotes the project has: ${B.said(remotes)}`);
    const own = remotes.stdout.split('\n').map((l) => l.split('\t')[1]?.replace(/ \((?:fetch|push)\).*$/, '')).filter(Boolean);
    const wrong = B.targetProblem(address, { root, folder: path.join(root, '.ravenseat'), remotes: own });
    if (wrong) throw new Fault(`the list needs a repo of its own: ${wrong}`);
    if (!B.hostOf(address)) return { url: B.localPath(address), note: null };
    const { visibility } = await core('repoVisibility.js').detect({ remoteUrl: address, ...host });
    if (visibility === 'public') throw new Fault('this repo is public, so everyone could read the list. Make it private, then join again. Nothing was sent');
    return { url: address, note: visibility === 'private' ? null : 'Could not check that the repo is private. Make sure that it is.' };
  }

  /** Joins, or makes the list in an empty repo. mine: the name is mine already, on another computer. */
  async function join({ url, name, mine = false }) {
    if (joined && (joined.url !== url || joined.name !== name)) throw new Fault(`you are ${joined.name} in ${joined.url} already. To change it: ravenseat team leave`);
    // A join that was cut off is settled by the clone it left; any other leftover is made again.
    if (!joined && readJson('sending.json')?.url !== url) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await makeClone(repo);
    const again = joined !== null;
    try {
      const { value } = await exchange(
        (view, earlier) => {
          const known = new Set(view.people.map((p) => p.name));
          const cutOff = earlier?.arrived && earlier.value?.joined === name;
          if (known.has(name) && !mine && !again && !cutOff) {
            let n = 2;
            while (known.has(`${name.slice(0, 28)}-${n}`)) n += 1;
            return { value: { why: `the name ${name} is in use in this team. Choose another, such as ${name.slice(0, 28)}-${n}. If it is you on another computer, add --mine` } };
          }
          return { files: { ...(view.team ? {} : { 'team.json': { format: FORMAT, project } }), [`people/${name}.json`]: person(name) }, value: { joined: name } };
        },
        { url, me: name, first: true },
      );
      if (value.why) throw new Fault(value.why);
    } catch (e) {
      // Kept while a send may have arrived: the next join looks for it.
      if (!again && !fs.existsSync(at('sending.json'))) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      throw e;
    }
    joined = { url, name };
    writeJson('joined.json', joined);
  }

  /**
   * Hands back my open tasks and forgets the team here. Refused while I have a started task: { why, tasks }. When the repo
   * answers and the list is gone there is nothing to hand back: { gone }, in words. No answer or no access is a fault as ever.
   * @param {{ last?: () => Promise<void> }} [o] last: what is to be done before the folder with the clones goes
   */
  async function leave({ last = async () => {} } = {}) {
    const handBack = (view) => {
      const mine = view.tasks.filter((t) => t.state === 'ok' && isStarted(t) && t.startedBy === joined.name);
      if (mine.length) return { value: { why: 'you have started tasks', tasks: mine } };
      const back = view.tasks.filter((t) => t.state === 'ok' && !isEnded(t) && t.responsible === joined.name);
      const known = view.people.some((p) => p.name === joined.name);
      return { files: { ...Object.fromEntries(back.map((t) => [`tasks/${t.id}.json`, sealed({ ...t, responsible: null, localId: null, waitsFor: null })])), ...(known ? { [`people/${joined.name}.json`]: null } : {}) }, value: { back: back.length } };
    };
    const { value } = await exchange(handBack).catch((e) => {
      if (!e.gone) throw e;
      return { value: { back: 0, gone: e.gone } };
    });
    if (value.why) return value;
    await last();
    // With the lock of the folders too: an exchange that runs now would put its memory back, and with it the ticks.
    await locked(async () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }), sideLock('folders'));
    joined = null;
    return value;
  }

  /**
   * The timer's turn: gets the list, and sends what has changed in the tasks started on this computer. A parked one is let go
   * and leaves here.json: only a check (start() in check.mjs) makes it mine again, since a colleague may have taken its files.
   * @param {(localId: string) => Promise<object|null>} factsOf the task's status, branch, files, db, shared and link now. null:
   *   not known, so the shared task stays as it is
   * @param {(view: object) => object[]} [also] other tasks to send, asked on each newest list. One that is started by me is kept
   *   as started here
   * @returns {Promise<{ people: object[], tasks: object[] }>} the list it went by
   */
  async function tick(factsOf, also = () => []) {
    const facts = {};
    for (const [id, localId] of Object.entries(here())) facts[id] = await factsOf(localId);
    let newest;
    await exchange((view) => {
      newest = view;
      const keep = {};
      const files = {};
      for (const r of also(view)) {
        files[`tasks/${r.id}.json`] = sealed(r);
        if (isStarted(r) && r.startedBy === joined.name) keep[r.id] = r.localId;
      }
      for (const [id, localId] of Object.entries(here())) {
        const t = view.tasks.find((x) => x.id === id);
        if (t?.state === 'newer' || t?.state === 'unreadable') keep[id] = localId;
        if (t?.state !== 'ok' || !isStarted(t) || t.startedBy !== joined.name || t.localId !== localId) continue;
        const next = updated(t, facts[id]);
        if (isStarted(next)) keep[id] = localId;
        if (JSON.stringify(next) !== JSON.stringify(recordOf(t))) files[`tasks/${id}.json`] = sealed(next);
      }
      const me = view.people.find((p) => p.name === joined.name);
      const seen = me?.updatedAt ? Date.parse(me.updatedAt) : NaN;
      if (me?.state !== 'newer' && !(Number.isFinite(seen) && Math.abs(now() - seen) < SEEN_MS)) files[`people/${joined.name}.json`] = person(joined.name);
      return { files, value: keep };
    }, { retried: true, after: (keep) => writeJson('here.json', keep) });
    return newest;
  }

  /**
   * A branch of its own in the team's repo for what is no task, such as the shared folders (folders.mjs). It has its own
   * clone and its own lock, so a large or slow one never holds the list, and an older Ravenseat never sees it.
   */
  function side(name) {
    const clone = at(`${name}.git`);
    const branch = `${BRANCH}-${name}`;
    const run = mustIn(clone);
    // By checkout: two copies of the project on one computer have their own files, so their own memory of them.
    const memory = `${name}-${createHash('sha256').update(core('pathKey.js').key(root)).digest('hex').slice(0, 12)}.json`;
    const net = async (args, until) => {
      const timeoutMs = until - now();
      if (timeoutMs <= 0) throw new Fault('there was no time left for it. It goes on at the next look');
      return { timeoutMs, ...(await inClone(clone)(args, { timeoutMs })) };
    };
    const again = 'It is tried again by itself';
    return {
      read: () => readJson(memory),
      write: (value) => writeJson(memory, value),
      exclusive: (work) =>
        locked(() => {
          if (!readJson('joined.json')) throw new Fault('you have left the team, so nothing was exchanged');
          return work();
        }, sideLock(name)),
      /**
       * Fetch, ask, write, send, and again when someone else was first. Never forced.
       * @param {(view: { tip: string|null, files: Map<string, { sha: string, size: number, plain: boolean }>, texts: Map<string, Buffer> }) =>
       *   Promise<{ files: object, value: unknown }>} edit asked on each newest commit. texts: the small files outside `files/`
       * @returns {Promise<{ value: unknown, tip: string|null }>} tip: the commit both sides have now
       */
      async exchange(edit, { until }) {
        await makeClone(clone);
        for (let n = 1, last = null; ; n++) {
          const got = await net(['fetch', '-q', '--no-tags', '--no-recurse-submodules', joined.url, `+refs/heads/${branch}:${THEIRS}`], until);
          if (got.code !== 0 && !/couldn't find remote ref/i.test(got.stderr)) throw faultOf(got, got.timeoutMs, again);
          const tip = got.code === 0 ? (await run(['rev-parse', '--verify', THEIRS])).stdout.trim() : null;
          // The same commit and still refused: not a race but a rule at the host.
          if (last && last.tip === tip && ++last.same > 3) throw faultOf(last.answer, last.answer.timeoutMs, again);
          const files = tip ? await treeOf(run, tip) : [];
          const small = files.filter((f) => !f.file.startsWith('files/') && f.plain && f.size <= FILE_MAX);
          const texts = await bytesOf(run, small.map((f) => f.sha));
          const { files: changes, value } = await edit({ tip, files: new Map(files.map(({ file, ...f }) => [file, f])), texts: new Map(small.map((f, i) => [f.file, texts[i]])) });
          if (!Object.keys(changes).length) return { value, tip };
          await run(['fast-import', '--quiet', '--force', '--done'], { input: commitStream({ tip, who: joined.name, at: now(), about: `${Object.keys(changes).length} files`, files: changes }) });
          const commit = (await run(['rev-parse', '--verify', MINE])).stdout.trim();
          const answer = await net(['push', '-q', joined.url, `${MINE}:refs/heads/${branch}`], until);
          if (answer.code === 0) return { value, tip: commit };
          // It may have arrived all the same. The next fetch shows it, and what both sides have is then no change.
          last = { tip, answer, same: last?.tip === tip ? last.same : 0 };
          await wait(Math.random() * 400 * Math.min(n, 5));
        }
      },
      contents: (shas) => bytesOf(run, shas),
      /** Who sent the newest version of a file, or null. */
      async lastBy(file, tip) {
        const name_ = (await run(['--literal-pathspecs', 'log', '-1', '--format=%cn', tip, '--', file])).stdout.trim();
        return isName(name_) ? name_ : null;
      },
    };
  }

  return {
    dir, root, git, project, side,
    url: () => joined?.url ?? null,
    me: () => joined?.name ?? null,
    /** The newest list: { people, tasks }. */
    list: async () => (await exchange((view) => ({ value: { people: view.people, tasks: view.tasks } }), { retried: true })).value,
    here, memory, newId, draft, change, add, picture, checkRepo, join, leave, tick,
  };
}
