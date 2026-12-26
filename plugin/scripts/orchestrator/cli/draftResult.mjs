// =============================================================
// cli/draftResult.mjs: `ravenseat draft-result`, the skeleton of a track's track-result.md from git and the gate runs.
//
//   ravenseat draft-result [<id>] [--scratchpad <root>] [--out <file>] [--log <file>]... [--force] [--print]
//        Writes <folder>/track-result.md with the facts a track used to type by hand: the RESULT line's branch, commits,
//        migr and gates (status, probe, ownerQuestions and edge stay TODO), the commit list, the changed files, the
//        gate run on the tip from the time log and the test counts from the gate log. The track then fills status,
//        summary, owner questions, assumptions and the acceptance lines. It never writes status=DONE.
//        <id>: default the task of the worktree's queue branch. <folder>: --out's file, otherwise the newest track folder
//        (<id> or <id>-r<N>) under the scratchpad root (--scratchpad, QUEUE_SCRATCHPAD or the root saved on the task;
//        for a task started with no scratchpad: the temp work root, and --judgement keeps a copy in the data folder).
//        --log: the log(s) to read the test counts from (default <folder>/gates.log, the precheck's --log file; the
//        last summary found wins). An existing track-result.md is kept unless --force (the owner's; the push guard
//        denies --force to queue agents, so the advice never names it); --print writes to stdout only.
//        <id> may be a fix round's track name <id>-r<N>: the queue task <id> is used (DRAFT-RESULT-FIX-1).
//   ravenseat draft-result [<id>] --judgement <json file> [same options]
//        DRAFT-WRITE-1: the whole report in one call. The track Writes one small JSON (status, summary, ownerQuestions,
//        assumptions, deviations, evidence, wire, gate, door, blast, probe, edge, acceptance, bonus, notRun,
//        suspicious, append) and this builds track-result.md from it and the facts above, then prints the RESULT line and any
//        warnings, so the track needs no Read or Edit of the file. A draft or an earlier judgement report is rebuilt;
//        a hand-written one is copied to track-result.hand.md first, then replaced. Rules: lib/draftResult.js buildReport.
// DRAFT-OWN-1: from a track's worktree only the worktree's own task is accepted, and --out and --scratchpad
// only in that task's own work folder (<id>/ or <id>-r<N>/ under ownRoots); a linked worktree on no task's branch is
// refused. The main checkout and a hand run (pick) have no such limit. The caller is read from git where the command runs: a rule for agents, not a sandbox.
// Known limit: a track that runs `cd <main checkout> && ravenseat draft-result <other id>` counts as the main checkout and
// is not refused, here or by the push guard (which lets a cd stand before this command). The owner kept it so (2026-12-25).
// The rules (what counts as proven, the format) are in lib/draftResult.js.
//
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/draftResult.test.ts and __tests__/receiveClaimsFlow.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { a, BASE, branchFor, CLI, die, git, MIGR, PREFIX, positional, read, require, TIME_LOG, val, values } from './context.mjs';
import { trackBranchHere } from './taskEdit.mjs';
import { DEFAULT_SCRATCH, keepResult, namedScratch, scratchpadFor, workRootFor } from './tracks.mjs';

const DR = require('./lib/draftResult.js');

/** `git rev-parse <args>` in `cwd` as lines, or null when git fails. GIT_DIR and friends are left out: they name another repo. */
function revParse(cwd, args) {
  const moved = require('./lib/gitHead.js').GIT_ENV;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !moved.includes(k.toUpperCase())));
  try {
    return lines(execFileSync('git', ['-C', cwd, 'rev-parse', ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 30_000 }));
  } catch {
    return null; // error-ignored: callerTask refuses inside a repository
  }
}

/**
 * The task draft-result is limited to: { any: true } for the main checkout, a folder in no repository and a hand run
 * (picked); { id } for a track's worktree; { id: null } for a linked worktree on no task's branch, or when git gives no
 * answer inside a repository (fail closed).
 */
export function callerTask(tasks, { cwd = process.cwd(), ask = revParse, inRepo = require('./lib/projectRoot.js').gitTree } = {}) {
  const [own, common, head] = ask(cwd, ['--git-dir', '--git-common-dir', '--symbolic-full-name', 'HEAD']) ?? [];
  if (!own || !common) return inRepo(cwd) ? { id: null } : { any: true };
  if (require('./lib/projectRoot.js').samePath(path.resolve(cwd, own), path.resolve(cwd, common))) return { any: true };
  const task = tasks.find((t) => `refs/heads/${t.branch ?? branchFor(t.id)}` === head);
  return task?.picked_by ? { any: true } : { id: task?.id ?? null };
}

/** Where a write to `file` ends up, links followed; null when that is not known (a link to nowhere, no access). */
function realTarget(file) {
  const rest = [];
  for (let dir = path.resolve(file); ; dir = path.dirname(dir)) {
    try {
      return path.join(fs.realpathSync.native(dir), ...rest);
    } catch {
      // error-ignored: not there yet, so its parent decides; there but unreadable is null below
    }
    try {
      if (fs.lstatSync(dir, { throwIfNoEntry: false })) return null;
    } catch {
      return null; // error-ignored: not known, so the caller refuses
    }
    if (dir === path.dirname(dir)) return null;
    rest.unshift(path.basename(dir));
  }
}

/** Is `file` inside task `id`'s own folder (<id>/ or a fix round's <id>-r<N>/) under one of `roots`? */
export function inOwnFolder(file, roots, id, isTask) {
  const real = realTarget(file);
  return roots.some((r) => {
    const root = realTarget(r);
    if (!real || !root) return false;
    const [folder, ...rest] = path.relative(root, real).split(path.sep);
    return rest.length > 0 && DR.resolveTaskId(folder, isTask).id === id;
  });
}

/**
 * The roots task `o`'s own folder may be under, all from the task: the scratchpad saved on it, that one's work root, and the
 * root its current attempt's mission names (cli/tracks.mjs reserveAttempt), which is last. Never the --scratchpad the
 * caller names. On a shared temp folder a work root can have a random name (scratchRoots.js ownRunFolder): it is then only
 * looked for, and a new one is made only when the mission names none.
 */
export function ownRoots(o, workRoot = workRootFor) {
  const saved = o.scratchpad || DEFAULT_SCRATCH;
  return [saved, workRootOf(o, saved, workRoot), o.attempts?.at(-1)?.work_root].filter((r) => typeof r === 'string' && r);
}

/** The work root of scratchpad `scratch` for task `o`: the one that is there, else its mission's, else a new one. */
export const workRootOf = (o, scratch, workRoot = workRootFor) => workRoot(scratch, { make: false }) ?? (o.attempts?.at(-1)?.work_root || workRoot(scratch));

/** The newest track folder for id under root: <id>-r<N> with the highest N (never another task's own id), else <id>. */
export function trackFolder(root, id, isTask) {
  let best = { round: 0, name: id };
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    // error-ignored: no root yet, the default folder below is created on write
  }
  for (const n of names) {
    const m = n.startsWith(`${id}-r`) ? /^(\d+)$/.exec(n.slice(id.length + 2)) : null;
    if (m && Number(m[1]) > best.round && !isTask(n)) best = { round: Number(m[1]), name: n };
  }
  return path.join(root, best.name);
}

function lines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((l) => l.trim());
}

/** The refusal of a file outside task `id`'s own folder: the way out is its newest root (ownRoots, last). */
export const outsideText = ({ file, id, roots, out = false }) =>
  `Nothing written: ${file} is outside the work folder of ${id}. Run: ${CLI} draft-result ${id} ` +
  (out ? `without --out, or name a file in ${path.join(roots.at(-1), id)}` : `--scratchpad "${roots.at(-1)}"`);

export function cmdDraftResult() {
  const withValue = ['--scratchpad', '--out', '--log', '--judgement'];
  const queue = read();
  const isTask = (x) => queue.tasks.some((t) => t.id === x);
  const caller = callerTask(queue.tasks);
  if (!caller.any && !caller.id)
    die(`Nothing written: this worktree is on no queue task's branch, so its task is not known. Run: git switch ${branchFor('<id>')} (your task's branch), then ${CLI} draft-result <id> again.`);
  const fromBranch = trackBranchHere();
  const given = positional(1, withValue)[0] ?? caller.id ?? (fromBranch ? fromBranch.slice(PREFIX.length) : null);
  if (!given) die(DR.ADVICE.usage(CLI));
  // DRAFT-RESULT-FIX-1: a fix round's mission names the track <id>-r<N>; the queue task is <id>.
  const resolved = DR.resolveTaskId(given, isTask);
  if (!resolved.id) die(DR.ADVICE.noTask(given));
  const id = resolved.id;
  if (!caller.any && id !== caller.id)
    die(`Nothing written: this worktree belongs to ${caller.id}, so it cannot write the result of ${id}. Run: ${CLI} draft-result ${caller.id}`);
  if (resolved.note) console.log(resolved.note);
  const o = queue.tasks.find((t) => t.id === id);

  const branch = o.branch ?? branchFor(id);
  const tip = git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`]);
  if (!tip) die(`Branch ${branch} does not exist, so there is nothing to draft.`);
  const commits = lines(git(['log', '--format=%H%x09%s', `${BASE}..${tip}`])).map((l) => {
    const [sha, ...rest] = l.split('\t');
    return { sha, subject: rest.join('\t') };
  });
  const changed = lines(git(['diff', '--name-status', '--no-renames', `${BASE}...${tip}`])).map((l) => {
    const [status, ...rest] = l.split('\t');
    return { status, path: rest.join('\t') };
  });

  let logText = '';
  try {
    // Across the monthly archives (lib/timeLogArchive.js), as gates.mjs reads it.
    logText = require('./lib/timeLogArchive.js').readText(TIME_LOG);
  } catch {
    // error-ignored: no time log yet, so no gate run: gates=TODO
  }
  const gate = DR.gatesValue({ cls: o.class, runs: DR.gateRuns(logText), track: id, branch, sha: tip });

  const outArg = val('--out');
  // SCRATCH-OUT-TEMP: with no root named, a task in the data folder default has its work folder in the temp folder.
  const root = outArg ? null : namedScratch() != null ? scratchpadFor() : workRootOf(o, scratchpadFor(o.scratchpad ?? null));
  if (!outArg && !root) die('No scratchpad root: pass --scratchpad <root> (the one in your mission) or --out <file>.');
  const file = path.resolve(outArg ?? path.join(trackFolder(root, id, isTask), 'track-result.md'));
  const folder = path.dirname(file);
  // --out and --scratchpad (QUEUE_SCRATCHPAD) are both held against the task's own roots, never one against the other.
  const roots = caller.any ? [] : ownRoots(o);
  if (!caller.any && !inOwnFolder(file, roots, id, isTask))
    die(outsideText({ file, id, roots, out: Boolean(outArg) }));

  const logs = values('--log').length ? values('--log') : [path.join(folder, 'gates.log')];
  let tests = null;
  for (const l of logs) {
    let text = null;
    try {
      text = fs.readFileSync(l, 'utf8');
    } catch {
      continue; // error-ignored: a missing log has no counts; the draft says so
    }
    const counts = DR.testCounts(text);
    if (counts) tests = { source: l, counts };
    else if (!tests) tests = { source: l, counts: null };
  }

  const facts = {
    id,
    branch,
    base: BASE,
    tip,
    commits,
    changed,
    gate,
    tests,
    migr: DR.migrRange(changed, MIGR.folder ?? null),
    acceptance: o.acceptance ?? null,
    bonus: require('./lib/receiveClaims.js').bonusAsks(o),
    cls: o.class,
  };

  const judgementFile = val('--judgement');
  if (a.includes('--judgement') && !judgementFile) die('--judgement needs the JSON file the track wrote.');
  if (judgementFile) {
    let raw;
    try {
      raw = fs.readFileSync(path.resolve(judgementFile), 'utf8');
    } catch (e) {
      die(`Cannot read the judgement file ${judgementFile}: ${e.code ?? e.message}`);
    }
    const parsed = DR.parseJudgement(raw);
    if (parsed.errors.length) die(DR.ADVICE.badJudgement(parsed.errors));
    const report = DR.buildReport(facts, parsed.judgement);
    const warnings = [...parsed.warnings, ...report.warnings];
    if (a.includes('--print')) {
      process.stdout.write(`${report.text}\n`);
      for (const w of warnings) console.error(`Warning: ${w}`);
      return;
    }
    // A draft (status TODO) or an earlier judgement report is rebuilt. DRAFT-RESULT-FIX-1: a hand-written report is
    // copied aside (track-result.hand.md, then .hand-2.md ...) and replaced, so the track needs no --force (the push
    // guard denies it to queue agents) and nothing it wrote is lost. --force (the owner's) replaces without a copy.
    let kept = null;
    if (fs.existsSync(file) && !a.includes('--force')) {
      let old = null;
      try {
        old = fs.readFileSync(file, 'utf8');
      } catch {
        // error-ignored: unreadable counts as hand-written; the copy below fails loudly if it cannot be read
      }
      const draft = old != null && (/^RESULT status=TODO\b/.test(old) || old.includes(DR.JUDGED_MARK));
      if (!draft) {
        const stem = file.replace(/\.md$/i, '');
        kept = `${stem}.hand.md`;
        for (let n = 2; fs.existsSync(kept); n++) kept = `${stem}.hand-${n}.md`;
        fs.copyFileSync(file, kept);
      }
    }
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, `${report.text}\n`);
    keepResult(o, [file, path.join(folder, 'handover.md')]); // SCRATCH-OUT-TEMP
    console.log(`Report written: ${file}`);
    if (kept) console.log(DR.ADVICE.handKept(kept));
    console.log(report.result);
    for (const w of warnings) console.log(`Warning: ${w}`);
    return;
  }

  const text = DR.buildDraft(facts);

  if (a.includes('--print')) {
    process.stdout.write(`${text}\n`);
    return;
  }
  if (fs.existsSync(file) && !a.includes('--force')) die(DR.ADVICE.draftExists(file, id));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, `${text}\n`);
  console.log(`Draft written: ${file} (commits=${commits.length}, gates=${gate.value}${tests?.counts ? `, tests ${tests.counts.tests.passed}/${tests.counts.tests.total} passed` : ''}).`);
  console.log('Fill every TODO, then set status=DONE or PARTIAL on the RESULT line yourself.');
}
