// =============================================================
// lib/bisect.js: `ravenseat bisect --cmd "<command>" [--good <rev>] [--bad <rev>]` (GIT-BISECT-1, owner 13.12 git
// review #4). After a batch push turns CI red, which queue merge broke the base was found by hand. This runs
// `git bisect --first-parent` between a good and a bad commit of the base, in a STAGING COPY (a `git clone --shared` in
// the temp folder), never in the main checkout: the main checkout's files, index, HEAD and refs are only read. The first
// bad commit on the first-parent line is mapped to its queue task (the merge subject "Merge branch 'queue/<id>'", or a
// task's recorded merge_commit), with its title and owned files, and the ready `ravenseat undo <id>` line is printed.
//
// The steps (runBisect):
//   1. resolve the bad end (default the base branch) and the good end (default the 20th first-parent commit back), and
//      check good is an ancestor of bad;
//   2. clone --shared --no-checkout into <tmp>/bisect-copy-*/copy (objects are borrowed, nothing is written to the
//      main repo), with an empty hooks folder, and link the main tree's untracked dependency folders (node_modules) so
//      the command can run;
//   3. the command on the bad end (must be red) and on the good end (must be green): otherwise nothing is bisected;
//   4. `git bisect start --first-parent <bad> <good>`, then the command on each commit git checks out: exit 0 good,
//      125 skip (as git bisect run), any other exit bad; a time-out stops the run;
//   5. the links are removed first (a junction removed with the copy could empty the main folder), then the copy.
// merge --batch (lib/batchMerge.js) finds a culprit inside a batch that is not merged yet, with gate runs on rebuilt
// chains; here the merges are already on the base, so git's own bisect over the first-parent line is the tool. Its
// task reader (lib/pushBatch.js taskIdFromCommit: the Queue-Task trailer, then the merge subject) is shared with lib/undoMerge.js.
//
// Pure parts: parseFirstBad, culpritOf, resultLines, and (BISECT-BASE-1) sharedRed, baseRedHow, confirmOnBase: the base
// check lib/batchMerge.js runBatch runs before a batch culprit is blamed (BASE-RED). The I/O is runBisect (git and the
// command through spawnSync).
// Used by: cli/bisect.mjs, lib/batchMerge.js (confirmOnBase). Tested in: lib/__tests__/bisect.test.ts (pure), __tests__/queueUndoMerge.test.ts (a seeded repo).
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { taskIdFromCommit, TASK_TRAILER_FORMAT } = require('./pushBatch.js');

const short = (sha) => String(sha ?? '').slice(0, 12);
/** How far back the good end goes when none is given: this many first-parent commits before the bad end. */
const DEFAULT_BACK = 20;
/** git bisect run's skip code. */
const SKIP = 125;
/** The environment names that would point git at another repository or index (the main checkout's). */
const GIT_POINTERS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES'];

/** The sha git names in `<sha> is the first bad commit`, or null. Pure. */
function parseFirstBad(text) {
  return /^([0-9a-f]{40}) is the first bad commit/m.exec(String(text ?? ''))?.[1] ?? null;
}

/**
 * The queue task of a commit on the base's first-parent line, or null (a commit by hand): the Queue-Task trailer
 * (GITFLOW-1, also a one-parent squash merge) or a merge whose subject is a queue branch merge, else a task whose
 * recorded merge_commit is this sha. Pure.
 * @param {{ sha: string, parents: string[], subject: string, trailer?: string }} row
 * @param {object[]} tasks the queue's tasks (with the archive)
 * @returns {{ id: string, title: string, files: string[], known: boolean } | null}
 */
function culpritOf(row, tasks = [], prefix = 'queue/') {
  const list = Array.isArray(tasks) ? tasks : [];
  const fromSubject = row ? taskIdFromCommit(row, prefix) : null;
  const task = fromSubject ? list.find((t) => t?.id === fromSubject) : list.find((t) => t?.merge_commit && t.merge_commit === row?.sha);
  const id = fromSubject ?? task?.id ?? null;
  if (!id) return null;
  const files = Array.isArray(task?.owned_files) ? task.owned_files : Array.isArray(task?.files) ? task.files : [];
  return { id, title: task?.title ?? '', files, known: Boolean(task) };
}

/**
 * The lines the command prints for a result of runBisect. Pure.
 * @param {object} r the result of runBisect
 * @param {{ cli?: string }} [o]
 */
function resultLines(r, { cli = 'ravenseat' } = {}) {
  if (!r?.ok) {
    const lines = [`BISECT: no culprit named. ${r?.reason ?? 'unknown reason'}`];
    if (Array.isArray(r?.candidates) && r.candidates.length) lines.push(`Could be any of: ${r.candidates.map(short).join(', ')}`);
    lines.push('The main checkout was not touched.');
    return lines;
  }
  const lines = [
    `BISECT: first bad commit on the first-parent line: ${short(r.sha)} "${r.subject}" (good ${short(r.good)}, bad ${short(r.bad)}, ${r.steps} step(s) in a staging copy)`,
  ];
  const c = r.culprit;
  if (c) {
    lines.push(`Task: ${c.id}${c.title ? ` "${c.title}"` : ''}${c.known ? '' : ' (not in the queue file)'}`);
    if (c.files.length) lines.push(`Owned files: ${c.files.join(', ')}`);
    lines.push(`Undo it: ${cli} undo ${c.id}`);
  } else {
    lines.push(`Not a queue merge (a commit by hand), so there is no ${cli} undo for it. Undo it by hand: git revert ${short(r.sha)}`);
  }
  lines.push('The main checkout was not touched.');
  return lines;
}

/** spawnSync of git, with the environment cleaned of repository pointers. */
function gitIn(cwd, args, env) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return { code: r.status ?? 1, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
}

/** The environment for git and the command in the copy: no pointer back to the main checkout. */
function cleanEnv(env) {
  const out = { ...(env ?? process.env) };
  for (const k of GIT_POINTERS) delete out[k];
  return out;
}

/** Removes a link (symlink or junction) and never what it points at; true when it is gone. */
function unlinkOnly(p) {
  try {
    if (!fs.lstatSync(p).isSymbolicLink()) return false;
  } catch {
    return true; // nothing there
  }
  try {
    fs.unlinkSync(p);
  } catch {
    try {
      fs.rmdirSync(p); // a Windows junction
    } catch {
      return false;
    }
  }
  try {
    fs.lstatSync(p);
    return false;
  } catch {
    return true;
  }
}

/**
 * The bisect. Never writes to `gitRoot` (only rev-parse, log, merge-base and a clone that reads it).
 * @param {{ gitRoot: string, cmd: string, base?: string, good?: string|null, bad?: string|null, tasks?: object[],
 *   prefix?: string, link?: string[], timeoutSec?: number, tmpRoot?: string, env?: object, onStep?: (line: string) => void }} o
 * @returns {{ ok: boolean, reason?: string, sha?: string, subject?: string, culprit?: object|null, good?: string,
 *   bad?: string, steps?: number, candidates?: string[], copy?: string|null }}
 */
function runBisect({ gitRoot, cmd, base = 'main', good = null, bad = null, tasks = [], prefix = 'queue/', link = ['node_modules'], timeoutSec = 1800, tmpRoot = os.tmpdir(), env = process.env, onStep = () => {} }) {
  if (!String(cmd ?? '').trim()) return { ok: false, reason: 'No --cmd given: the command that is green on a good commit and red on a bad one.' };
  const E = cleanEnv(env);
  const main = (args) => gitIn(gitRoot, args, E);
  const badRef = bad ?? `refs/heads/${base}`;
  const badSha = main(['rev-parse', '--verify', '--quiet', `${badRef}^{commit}`]);
  if (badSha.code !== 0 || !badSha.out) return { ok: false, reason: `The bad end ${badRef} is not a commit here.` };
  let goodSha;
  if (good) {
    const g = main(['rev-parse', '--verify', '--quiet', `${good}^{commit}`]);
    if (g.code !== 0 || !g.out) return { ok: false, reason: `The good end ${good} is not a commit here.` };
    goodSha = g.out;
  } else {
    const back = main(['rev-list', '--first-parent', `--max-count=${DEFAULT_BACK + 1}`, badSha.out]);
    const shas = back.out.split(/\r?\n/).filter(Boolean);
    if (shas.length < 2) return { ok: false, reason: 'The bad end has no earlier commit to compare with: give --good <rev>.' };
    goodSha = shas[shas.length - 1];
    onStep(`No --good given: the good end is ${short(goodSha)}, ${shas.length - 1} first-parent commit(s) before the bad end.`);
  }
  if (goodSha === badSha.out) return { ok: false, reason: 'The good and the bad end are the same commit.' };
  if (main(['merge-base', '--is-ancestor', goodSha, badSha.out]).code !== 0)
    return { ok: false, reason: `The good end ${short(goodSha)} is not an ancestor of the bad end ${short(badSha.out)}.` };

  // Not a ravenseat-/rs-/queue- name: the test run's temp sweep (TSTL-7) takes those; this copy removes itself.
  const top = fs.mkdtempSync(path.join(tmpRoot, 'bisect-copy-'));
  const copy = path.join(top, 'copy');
  const hooks = path.join(top, 'no-hooks');
  fs.mkdirSync(hooks);
  const links = [];
  let keep = false;
  const result = (r) => ({ good: goodSha, bad: badSha.out, ...r });
  try {
    const cl = gitIn(top, ['clone', '-q', '--shared', '--no-checkout', gitRoot, copy], E);
    if (cl.code !== 0) return result({ ok: false, reason: `The staging copy could not be made: ${cl.err || cl.out}` });
    const inCopy = (args) => gitIn(copy, ['-c', `core.hooksPath=${hooks}`, ...args], E);
    inCopy(['config', 'core.hooksPath', hooks]);
    for (const name of link ?? []) {
      const from = path.join(gitRoot, name);
      const to = path.join(copy, name);
      if (!fs.existsSync(from) || fs.existsSync(to)) continue;
      try {
        fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
        links.push(to);
      } catch {
        onStep(`Could not link ${name} into the staging copy; the command runs without it.`);
      }
    }
    // The link is untracked in the copy, so a checkout never touches it; it is kept out of status as well.
    if (links.length) {
      try {
        fs.appendFileSync(path.join(copy, '.git', 'info', 'exclude'), `\n${links.map((l) => `/${path.basename(l)}`).join('\n')}\n`);
      } catch {
        /* only status noise */
      }
    }
    const runAt = (sha) => {
      const co = inCopy(['checkout', '-q', '--detach', '--force', sha]);
      if (co.code !== 0) return { code: null, why: `checkout of ${short(sha)} failed: ${co.err}` };
      const t0 = Date.now();
      const r = spawnSync(cmd, { cwd: copy, env: E, shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutSec * 1000, windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
      const sec = Math.round((Date.now() - t0) / 100) / 10;
      if (r.error?.code === 'ETIMEDOUT' || (r.status == null && r.signal)) return { code: null, why: `the command stopped at its time limit (${timeoutSec} s) on ${short(sha)}` };
      if (r.status == null) return { code: null, why: `the command could not run on ${short(sha)}: ${r.error?.message ?? 'no exit code'}` };
      return { code: r.status, sec };
    };
    const verdict = (code) => (code === 0 ? 'good' : code === SKIP ? 'skip' : 'bad');

    const atBad = runAt(badSha.out);
    if (atBad.code == null) return result({ ok: false, reason: `On the bad end: ${atBad.why}.` });
    onStep(`bad end ${short(badSha.out)}: exit ${atBad.code} (${atBad.sec} s)`);
    if (verdict(atBad.code) !== 'bad') return result({ ok: false, reason: `The command is not red on the bad end ${short(badSha.out)} (exit ${atBad.code}): nothing to bisect.` });
    const atGood = runAt(goodSha);
    if (atGood.code == null) return result({ ok: false, reason: `On the good end: ${atGood.why}.` });
    onStep(`good end ${short(goodSha)}: exit ${atGood.code} (${atGood.sec} s)`);
    if (atGood.code !== 0) return result({ ok: false, reason: `The command is red on the good end ${short(goodSha)} too (exit ${atGood.code}): give an older --good.` });

    const start = inCopy(['bisect', 'start', '--first-parent', badSha.out, goodSha]);
    if (start.code !== 0) return result({ ok: false, reason: `git bisect start failed: ${start.err || start.out}` });
    let text = `${start.out}\n${start.err}`;
    let steps = 0;
    // log2 of a long line is small; the cap only guards against a loop on output git never gave before.
    for (let i = 0; i < 64; i++) {
      const first = parseFirstBad(text);
      if (first) {
        const row = main(['log', '-1', `--format=%H%x1f%P%x1f%s%x1f${TASK_TRAILER_FORMAT}`, first]).out.split('\x1f');
        const parents = (row[1] ?? '').trim() ? row[1].trim().split(/\s+/) : [];
        const subject = (row[2] ?? '').trim();
        const trailer = (row[3] ?? '').trim();
        return result({ ok: true, sha: first, subject, steps, culprit: culpritOf({ sha: first, parents, subject, trailer }, tasks, prefix) });
      }
      if (/only 'skip'ped commits left to test/.test(text)) {
        const candidates = [...text.matchAll(/^([0-9a-f]{40})$/gm)].map((m) => m[1]);
        return result({ ok: false, reason: 'Only skipped commits are left (exit 125 on each).', candidates, steps });
      }
      const head = inCopy(['rev-parse', 'HEAD']).out;
      const at = runAt(head);
      if (at.code == null) return result({ ok: false, reason: `Stopped: ${at.why}.`, steps });
      steps++;
      const v = verdict(at.code);
      onStep(`step ${steps}: ${short(head)} exit ${at.code} (${at.sec} s): ${v}`);
      // runAt checked the commit out again; bisect marks it by name.
      const mark = inCopy(['bisect', v, head]);
      if (mark.code !== 0 && !parseFirstBad(mark.out)) return result({ ok: false, reason: `git bisect ${v} failed: ${mark.err || mark.out}`, steps });
      text = `${mark.out}\n${mark.err}`;
      // A git whose done line parseFirstBad does not read (CI git 2.56) leaves HEAD where it was: when the mark is
      // taken and HEAD did not move, bisect is over and refs/bisect/bad is the first bad commit, whatever the wording.
      if (!parseFirstBad(text) && inCopy(['rev-parse', 'HEAD']).out === head) {
        const bad = inCopy(['rev-parse', '--verify', '--quiet', 'refs/bisect/bad']).out;
        if (/^[0-9a-f]{40}$/.test(bad)) text = `${bad} is the first bad commit\n${text}`;
      }
    }
    return result({ ok: false, reason: 'git bisect gave no result within 64 steps.', steps });
  } finally {
    // Links first: a junction removed with the copy could take the main tree's folder with it.
    const left = links.filter((l) => !unlinkOnly(l));
    if (left.length) keep = true;
    if (!keep) {
      try {
        fs.rmSync(top, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      } catch {
        onStep(`The staging copy ${top} could not be removed in full; it is in the temp folder only.`);
      }
    } else onStep(`The staging copy ${top} was left in place: its link ${left.join(', ')} could not be removed safely.`);
  }
}

// ---- BISECT-BASE-1: the base check before a batch culprit search blames a task -----------------------------------------
// On 16.12 a batch stood 2.3 hours over 6 full gate runs: each round was red on one order-dependent test file that was
// red on the base too in a full run, and the search blamed each task in turn (gate-red blocks on all three). The search's
// own base check either ran the red files alone (an order-dependent test is green that way) or was skipped on trusted
// evidence. confirmOnBase runs between findCulprit and the blame in lib/batchMerge.js runBatch: before a task is named,
// the base gets ONE run of the same gate (the full-run shape: the same command, test order and shared workers) and the
// tip's red files are compared with the base's. Red there too is BASE-RED: no task is blamed, so no gate-red block.

/** The test files red on both sides (case and slash folded, as Windows paths differ only in those). Pure. */
function sharedRed(tipFiles, baseFiles) {
  const key = (f) => String(f ?? '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  const onBase = new Set((Array.isArray(baseFiles) ? baseFiles : []).map(key));
  return (Array.isArray(tipFiles) ? tipFiles : []).filter((f) => onBase.has(key(f)));
}

/** The BASE-RED line: the files, the base, and the next step for the orchestrator. Pure. */
function baseRedHow(base, files) {
  const what = files.length ? `${files.slice(0, 5).join(', ')}${files.length > 5 ? ` (+${files.length - 5} more)` : ''}` : 'the full gate';
  return (
    `BASE-RED: ${what} red on the base ${short(base)} too under the same gate: the base, not a task, so no task is blamed. ` +
    'Fix or quarantine the test on the base, then merge the batch again.'
  );
}

/**
 * The base check before a culprit is named (BISECT-BASE-1). `c` is lib/batchMerge.js findCulprit's result. When it names
 * no task, or its own search already proved the base red (atBase) or green under the full gate (baseChecked), it is
 * returned as is, with no run. Otherwise `gate(base)` runs once (memo: a Map the caller keeps across rounds, keyed by the
 * base sha, so one batch pays it once) and:
 *   - green: the blame stands (base green for the same files), baseChecked;
 *   - no verdict (notRun): nobody is blamed (a green base is not proven), notRun;
 *   - red with a tip red file among the base's red files, or with either list unknown: BASE-RED, atBase, no task;
 *   - red on other files only: the tip's files are green on the base, so the blame stands.
 * Pure apart from the gate it is given.
 * @param {object} c findCulprit's result
 * @param {{ base: string, gate: (sha: string) => { ok: boolean, files?: string[], notRun?: string|null },
 *   tipFiles?: string[], memo?: Map<string, object>, log?: (line: string) => void }} o
 * @returns {object} c, or c with the verdict of the base check (id null on BASE-RED or no verdict)
 */
function confirmOnBase(c, { base, gate, tipFiles = [], memo = null, log = () => {} }) {
  if (!c?.id || c.atBase || c.baseChecked || typeof gate !== 'function') return c;
  const cached = memo?.get(base);
  const r = cached ?? gate(base);
  if (!cached) memo?.set(base, r);
  const fullRuns = (c.fullRuns ?? 0) + (cached ? 0 : 1);
  if (r?.ok) return { ...c, fullRuns, baseChecked: true, how: `${c.how}; the base ${short(base)} is green under the same gate` };
  if (!r || r.notRun)
    return {
      id: null, index: -1, runs: c.runs ?? 0, fullRuns, notRun: true,
      how: `the base check on ${short(base)} (same gate) did not complete (no verdict), so ${c.id} is not blamed`,
    };
  const tip = Array.isArray(tipFiles) ? tipFiles : [];
  const onBase = Array.isArray(r.files) ? r.files : [];
  const both = sharedRed(tip, onBase);
  if (tip.length && onBase.length && !both.length)
    return { ...c, fullRuns, how: `${c.how}; its red files are green on the base ${short(base)} (the base is red on other files)` };
  const files = both.length ? both : tip.length ? tip : onBase;
  const how = baseRedHow(base, files);
  log(how);
  return { id: null, index: -1, runs: c.runs ?? 0, fullRuns, atBase: true, baseRed: true, baseFiles: files, cleared: c.id, how };
}

module.exports = { DEFAULT_BACK, parseFirstBad, culpritOf, resultLines, runBisect, cleanEnv, sharedRed, baseRedHow, confirmOnBase };
