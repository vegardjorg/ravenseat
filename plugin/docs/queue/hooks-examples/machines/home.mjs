// =============================================================
// machines/home.mjs: the border where work from another machine enters this repository (MACH-RETURN-1).
//
// The other machine is not trusted. It can give back two things only, and both are handled as data: one branch (bringHome) and
// one text (saveReport). Git does the checks: its object check on what is fetched, "is this commit in that history", and a
// fast-forward. Nothing is forced and nothing is guessed: what cannot be read is not brought home.
// The content of the files is not judged here: it is in the diff, which the gates, the review and the merge guard read.
// No filter set up on this machine runs, so a file under git-lfs comes home as its pointer, which is what the diff shows too.
// Known limit: a program on this machine that switches the branch of the worktree in the moment between the last check and the
// fast-forward is not seen in time. The other machine has no part in that moment: the fetch is over by then.
// Node built-ins and git only. Tested in tests/orchestrator/lib/__tests__/machinesHome.test.ts.
// =============================================================
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MB = 1024 * 1024;
/** One git call may take this long: a large history over a slow line, but not a connection that hangs for ever. */
const GIT_LIMIT_MIN = 30;
/** How much of git's own words goes into `why`. */
const WORDS_MAX = 600;

/** Every hook event that a fetch, a fast-forward or a changed ref can start. */
const EVENTS = ['reference-transaction', 'post-index-change', 'post-merge', 'post-checkout', 'pre-auto-gc'];

/**
 * For every git call here. No hook runs: not from a folder (the hooks folder is this file, and nothing can lie under a file)
 * and not from the settings (hook.<name>.command, newer git, which core.hooksPath does not turn off). No file monitor, no
 * housekeeping in the background, and no submodule is touched.
 */
const SAFE = [
  `core.hooksPath=${fileURLToPath(import.meta.url)}`,
  ...EVENTS.map((e) => `hook.${e}.enabled=false`),
  'core.fsmonitor=false',
  'gc.auto=0',
  'maintenance.auto=false',
  'submodule.recurse=false',
].flatMap((s) => ['-c', s]);

/**
 * Git's words when the returned content is wrong, so that a new try gives the same answer: its object check, an object it cannot
 * parse (here, or in the other machine's git before it is sent), and an object of another type than the one that names it.
 */
const BAD_OBJECT = /^(?:remote: )?(?:fatal|error): (?:fsck error in pack|invalid (?:commit|tree|tag|blob)\b|bogus commit object|bad (?:parents|tree pointer \S+) in commit|too-short tree object|malformed mode in tree entry|empty filename in tree entry|object \S+ (?:is a \w+, )?not a )/im;

/** Variables that point git at another repository than the folder it is started for. */
const POINTERS = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES']);

/** Control characters out, newline and tab kept. */
const plain = (text) => text.replace(/[^\P{Cc}\n\t]/gu, '');

/** Git's own words on one line. They can hold text from the other machine. */
const words = (r) => plain(r.err).replace(/\s+/g, ' ').trim().slice(-WORDS_MAX);

/** The environment for git: what the caller gives goes over ours, in English (the answer is read below), and never a prompt. */
function envFor(gitEnv) {
  const all = Object.entries({ ...process.env, ...gitEnv, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' });
  return Object.fromEntries(all.filter(([k]) => !POINTERS.has(k.toUpperCase())));
}

/**
 * Runs git and never throws.
 * @returns {Promise<{ code: number|null, out: string, err: string }>} code null: git did not start or was stopped
 */
function run(args, env) {
  return new Promise((resolve) => {
    const child = execFile('git', args, { env, windowsHide: true, timeout: GIT_LIMIT_MIN * 60_000, maxBuffer: MB }, (e, out, err) => {
      const code = e ? (typeof e.code === 'number' ? e.code : null) : 0;
      resolve({ code, out: out.trim(), err: `${err}${code === null ? ` (git was stopped or did not start: ${e.code ?? `over ${GIT_LIMIT_MIN} minutes`})` : ''}` });
    });
    child.stdin?.on('error', () => {}); // error-ignored: git did not start, and the callback above says so
    child.stdin?.end();
  });
}

const text = (v) => typeof v === 'string' && v !== '' && !v.startsWith('-');

/** Which of the values from the caller cannot be used, or null. */
async function badValue({ worktree, branch, sentSha, remoteUrl, remoteBranch, runId }, env) {
  if (!text(worktree) || !path.isAbsolute(worktree)) return 'worktree';
  if (!text(remoteUrl)) return 'remoteUrl';
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sentSha)) return 'sentSha';
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/.test(runId)) return 'runId';
  for (const [name, value] of Object.entries({ branch, remoteBranch, runId }))
    if (!text(value) || (await run(['check-ref-format', `refs/heads/${value}`], env)).code !== 0) return name;
  return null;
}

/**
 * Brings one branch home from the other machine: fetches it into refs/ravenseat/machines/<runId>, checks that it is built on
 * the commit that was sent, and moves the task's branch and its worktree forward to it. No other ref is made or moved.
 * Our ref is removed when the work is home, and kept when it is refused, so the owner can look at it. Never throws. The
 * same call can be made again after any answer, also when the work is home already.
 * @param {{ worktree: string, branch: string, sentSha: string, remoteUrl: string, remoteBranch: string, runId: string, gitEnv?: object }} o
 *   worktree: the task's own, on `branch`; gitEnv: what git needs to reach the machine
 * @returns {Promise<{ ok: true, tip: string, note?: string } | { ok: false, outcome: 'refused-work'|'not-home', why: string }>}
 *   refused-work: the content is wrong. not-home: it can be tried again.
 */
export async function bringHome({ worktree, branch, sentSha, remoteUrl, remoteBranch, runId, gitEnv } = {}) {
  const refused = (why) => ({ ok: false, outcome: 'refused-work', why });
  const notHome = (why) => ({ ok: false, outcome: 'not-home', why });
  const env = envFor(gitEnv);
  const bad = await badValue({ worktree, branch, sentSha, remoteUrl, remoteBranch, runId }, env);
  if (bad) return notHome(`bringHome was not called right: ${bad} cannot be used`);

  const git = (...args) => run(['-C', worktree, ...SAFE, ...args], env);
  const ref = `refs/ravenseat/machines/${runId}`;
  const local = `refs/heads/${branch}`;

  // unpackLimit=1: a small fetch is stored as one pack too, after every check has passed. Unpacked object by object, an older
  // git may have stored some before the last check, and the next fetch does not check what is there already.
  // The "+" is for our own ref only: it may hold an earlier try of this run.
  const fetched = await git('-c', 'fetch.fsckObjects=true', '-c', 'fetch.unpackLimit=1', 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-prune', '--no-write-fetch-head', '--refmap=', '--', remoteUrl, `+refs/heads/${remoteBranch}:${ref}`);
  if (fetched.code !== 0)
    return BAD_OBJECT.test(fetched.err) ? refused(`git found a bad object in the returned work: ${words(fetched)}`) : notHome(`the work could not be fetched: ${words(fetched)}`);

  const got = await git('rev-parse', '--verify', ref);
  const type = await git('cat-file', '-t', ref);
  if (got.code !== 0 || type.code !== 0) return notHome(`the fetched work cannot be read: ${words(got)} ${words(type)}`);
  if (type.out !== 'commit') return refused(`the returned branch points at a ${type.out}, not a commit. It is kept as ${ref}`);
  const tip = got.out;

  const built = await git('merge-base', '--is-ancestor', sentSha, tip);
  if (built.code === 1) return refused(`the returned work is not built on the commit that was sent (${sentSha.slice(0, 10)}). It is kept as ${ref}`);
  if (built.code !== 0) return notHome(`git could not compare the returned work with the commit that was sent: ${words(built)}`);

  const on = await git('symbolic-ref', '--quiet', 'HEAD');
  if (on.out !== local) return notHome(`the worktree is not on ${branch}: ${worktree}`);
  const now = await git('rev-parse', '--verify', local);
  if (now.code !== 0) return notHome(`git could not read ${branch}: ${words(now)}`);
  // Equal to the returned tip: home already, from a call that was stopped before it could answer.
  if (now.out !== tip) {
    if (now.out !== sentSha) return notHome(`${branch} has moved since the work was sent, so nothing was changed`);
    // The returned .gitattributes chooses which filter (git-lfs, for example) a checkout starts, so every one is turned off.
    const set = await git('config', '--null', '--name-only', '--get-regexp', '^filter\\.');
    if (set.code !== 0 && set.code !== 1) return notHome(`git could not read which filters are set up here: ${words(set)}`); // 1: none
    const keys = set.out.split('\0').filter(Boolean);
    // "-c" ends the name at the first "=".
    const odd = keys.find((k) => k.includes('='));
    if (odd) return notHome(`a filter with "=" in its name cannot be turned off, so nothing was checked out: ${odd}`);
    const filters = [...new Set(keys.map((k) => k.slice(0, k.lastIndexOf('.'))))];
    const noFilters = filters.flatMap((f) => ['smudge=', 'clean=', 'process=', 'required=false'].flatMap((s) => ['-c', `${f}.${s}`]));
    // Files git does not track are left to the merge: it stops when one of them, ignored or not, would be overwritten.
    const changed = await git(...noFilters, 'status', '--porcelain', '--untracked-files=no');
    if (changed.code !== 0) return notHome(`git could not read the worktree: ${words(changed)}`);
    if (changed.out) return notHome(`the worktree has changes that are not committed: ${worktree}`);
    const moved = await git(...noFilters, 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '--quiet', tip);
    if (moved.code !== 0) return notHome(`${branch} could not be moved forward: ${words(moved)}`);
    if ((await git('rev-parse', '--verify', local)).out !== tip) return notHome(`${branch} is not on the returned work after the merge`);
  }

  const removed = await git('update-ref', '-d', ref, tip);
  return { ok: true, tip, ...(removed.code !== 0 && { note: `${ref} could not be removed: ${words(removed)}` }) };
}

/** Bytes as clean text of at most 1 MB. A character that the limit cuts in two is left out. */
function clean(bytes) {
  const first = (b) => new TextDecoder().decode(b.subarray(0, MB), { stream: b.length > MB });
  const whole = Buffer.from(plain(first(bytes)));
  return { data: whole.length > MB ? Buffer.from(first(whole)) : whole, cut: bytes.length > MB || whole.length > MB };
}

/**
 * Saves the report from the other machine at the path the caller chose, in one step (a temp file beside it, then a rename).
 * Nothing in the content is read as a path, a name or an order. Never throws: a report that is missing or cannot be saved
 * says nothing about the branch, which comes home by itself.
 * @param {Uint8Array|null|undefined} bytes
 * @param {string} file an absolute path
 * @returns {Promise<{ ok: true, note?: string } | { ok: false, why: string }>} note: the report was cut
 */
export async function saveReport(bytes, file) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) return { ok: false, why: 'there is no report from the other machine' };
  if (!text(file) || !path.isAbsolute(file)) return { ok: false, why: 'the report could not be saved: its path is not absolute' };
  const { data, cut } = clean(bytes);
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, data, { flag: 'wx' });
    for (let i = 1; ; i++) {
      try {
        await fs.promises.rename(tmp, file);
        break;
      } catch (e) {
        // On Windows a rename fails while a reader holds the target: a few tries.
        if (i === 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
        await new Promise((r) => setTimeout(r, 50 * i));
      }
    }
  } catch (e) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {}); // error-ignored: the answer below says what went wrong
    return { ok: false, why: `the report could not be saved: ${e?.code ?? 'error'} at ${file}` };
  }
  return { ok: true, ...(cut && { note: 'the report was over 1 MB, so only the first part of it is saved' }) };
}
