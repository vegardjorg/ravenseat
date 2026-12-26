// =============================================================
// cli/taskLinksCheck.mjs: the task link checks of add, edit and doctor (roadmap 0p2 step B2, guards V1 and V2).
//
// lib/taskLinks.js is pure: it finds a task's links (plan sources, its own `sources`, paths in `source`) and checks
// them through helpers it is given. This module gives it the real ones:
//   readFile(rel)   the text of a repo-relative file, from this tree first and then the main tree (the same roots as
//                   the mission's repoFileExists), or null when it is missing, outside the roots or too large;
//   isIgnored(rel)  `git check-ignore -q` in the root the file was found in, cached per run; WINHIDE-2: a dry
//                   pass collects the paths first, and one `git check-ignore --stdin` per root answers them all.
// Both are read-only: no lock, no write, no git command that writes. A helper that throws gives "missing" or "not
// ignored", never an error: a link check must never stop add, edit or doctor.
//
// taskLinks reads private (privatePaths read: false) files to check them. That is fine here (the owner's CLI and
// doctor); it must never run inside a track agent, so nothing a track calls imports this module for that purpose.
//
//   linkProblems(tasks)   [{ id, plan, problems }] for the tasks given (add and edit)
//   printLinkWarning(rows, verb)  prints the ONE WARNING line (nothing when there is no problem)
//   checkLinks()          the doctor row `links` (INFO, counts only), [] without a finding or with links.doctor off
//   missionLinkLines(tasks)  the READ and PRIVATE header lines of each track block (B3; make-mission.mjs reads them)
//
// Used by: cli/tasks.mjs (add), cli/taskEdit.mjs (edit), cli/doctor.mjs, cli/tracks.mjs (makeTrackBlocks).
// Tested in: lib/__tests__/taskLinksCli.test.ts, lib/__tests__/missionLinks.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { CLI, CONFIG, FILE, MAIN_TREE, readPlans, require, ROOT } from './context.mjs';

const TL = require('./lib/taskLinks.js');

/** A document larger than this is not read for the check (plan documents are small; this keeps doctor fast). */
const READ_MAX_BYTES = 2 * 1024 * 1024;

/**
 * The context for taskLinks: the plan register, the file reader, the gitignore test, the main tree and the config.
 * The reader and the gitignore answers are cached, so a path shared by many tasks costs one read and one git call.
 */
function linkContext() {
  const roots = [...new Set([ROOT, MAIN_TREE].filter(Boolean))];
  const found = new Map(); // rel -> { text, root } | null
  const ignored = new Map(); // rel -> boolean

  /** The file's text and the root it lies in, only for a real file inside one of the roots (symlinks resolved). */
  const locate = (rel) => {
    if (found.has(rel)) return found.get(rel);
    let hit = null;
    if (typeof rel === 'string' && rel && !path.isAbsolute(rel) && !/^[A-Za-z]:/.test(rel)) {
      for (const root of roots) {
        try {
          const base = fs.realpathSync(root);
          const full = fs.realpathSync(path.resolve(base, rel));
          const r = path.relative(base, full);
          if (!r || path.isAbsolute(r) || r.split(path.sep)[0] === '..') continue;
          const st = fs.statSync(full);
          if (!st.isFile() || st.size > READ_MAX_BYTES) continue;
          hit = { text: fs.readFileSync(full, 'utf8'), root: base };
          break;
        } catch {
          // error-ignored: not in this root; try the next one
        }
      }
    }
    found.set(rel, hit);
    return hit;
  };

  let register = { entries: [], archive: {} };
  try {
    register = readPlans();
  } catch {
    // error-ignored: a broken plans.json is plan check's and doctor's queue row's finding; the plan links then count
    // as unknown here
  }

  return {
    register,
    config: CONFIG,
    mainRoot: MAIN_TREE,
    readFile: (rel) => locate(rel)?.text ?? null,
    // Exit 0 = ignored, 1 = not ignored, anything else (no git, not a repo) = not ignored. Asked only for files that
    // exist (taskLinks), in the root the file was found in. A tracked file is never reported as ignored.
    isIgnored: (rel) => {
      if (ignored.has(rel)) return ignored.get(rel);
      const at = locate(rel);
      let yes = false;
      if (at) {
        const r = spawnSync('git', ['check-ignore', '-q', '--', rel], { cwd: at.root, stdio: 'ignore', windowsHide: true });
        yes = r.status === 0;
      }
      ignored.set(rel, yes);
      return yes;
    },
    // WINHIDE-2: the answers for many paths with one `git check-ignore --stdin` per root (not one spawn per path);
    // isIgnored then answers from the cache. A failed batch caches nothing, so isIgnored asks per path as before.
    prime: (rels) => {
      const byRoot = new Map();
      for (const rel of new Set(rels)) {
        if (ignored.has(rel)) continue;
        const at = locate(rel);
        if (!at) {
          ignored.set(rel, false);
          continue;
        }
        if (!byRoot.has(at.root)) byRoot.set(at.root, []);
        byRoot.get(at.root).push(rel);
      }
      for (const [root, list] of byRoot) {
        for (const [rel, yes] of checkIgnoreBatch(list, (input) => spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd: root, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 16 * 1024 * 1024 }))) ignored.set(rel, yes);
      }
    },
  };
}

const slashPath = (p) => String(p).replace(/\\/g, '/').replace(/^(\.\/)+/, '');

/**
 * WINHIDE-2: the gitignore answer of every path in `rels` from one `git check-ignore -z --stdin` call (`run(input)`
 * gives spawnSync's result). Exit 0: the paths it printed are ignored, the rest not; exit 1: none is ignored; anything
 * else (no git, not a repo, a crash): an empty map, so the caller asks per path as before.
 * @param {string[]} rels
 * @param {(input: string) => { status: number|null, stdout?: string }} run
 * @returns {Map<string, boolean>}
 */
export function checkIgnoreBatch(rels, run) {
  const out = new Map();
  if (!rels.length) return out;
  let r;
  try {
    r = run(`${rels.join('\0')}\0`);
  } catch {
    return out; // error-ignored: the per-path read answers
  }
  if (r?.status !== 0 && r?.status !== 1) return out;
  const hit = new Set(r.status === 0 ? String(r.stdout ?? '').split('\0').filter(Boolean).map(slashPath) : []);
  for (const rel of rels) out.set(rel, hit.has(slashPath(rel)));
  return out;
}

/**
 * The link context with the gitignore answers of every path the tasks ask about read in one batch: a dry pass of
 * taskLinks records the paths (answering "not ignored"), prime reads them with one git call per root, and the real pass
 * answers from the cache. A path the dry pass did not see still gets its own read.
 */
function primedContext(walk) {
  const ctx = linkContext();
  const asked = [];
  try {
    walk({ ...ctx, isIgnored: (rel) => (asked.push(rel), false) });
  } catch {
    // error-ignored: the real pass meets the same tasks and handles them as before
  }
  ctx.prime(asked);
  return ctx;
}

/**
 * The link problems of the tasks just added or edited, one row per task (also the ones without a problem, so the JSON
 * answer can show "checked, fine"). Never throws.
 * @param {object[]} tasks
 * @returns {{ id: string, plan: string|null, problems: object[] }[]}
 */
export function linkProblems(tasks) {
  try {
    const list = (tasks ?? []).filter((t) => t && typeof t === 'object');
    const ctx = primedContext((dry) => list.forEach((t) => TL.taskLinks(t, dry)));
    return list.map((t) => ({ id: t.id, plan: t.plan ?? null, problems: TL.taskLinks(t, ctx).problems }));
  } catch {
    return []; // error-ignored: a link check never stops add or edit
  }
}

/** Does the task link to reading material (a plan id, or its own sources)? Only those cost a lookup at all. */
const linksSomewhere = (t) =>
  (typeof t?.plan === 'string' && t.plan !== '') || (Array.isArray(t?.sources) && t.sources.length > 0);

/**
 * The read-first header lines of each task's track block (roadmap 0p2 step B3): READ and PRIVATE lines from
 * taskLinks (lib/taskLinks.js missionLines), which make-mission.mjs puts first in the mission's read-first list.
 * A task without a plan or sources gets no entry and costs no I/O, so its track block (and mission) stays byte for
 * byte as before. Runs in the orchestrator when it writes the track file, never in a track agent (taskLinks reads
 * private files to check them). Never throws: a failed lookup gives no lines, and the mission still has its own paths.
 * @param {object[]} tasks
 * @returns {Map<string, string[]>} task id -> lines (only tasks with at least one line)
 */
export function missionLinkLines(tasks) {
  const out = new Map();
  const linked = (tasks ?? []).filter((t) => t && typeof t === 'object' && linksSomewhere(t));
  if (!linked.length) return out;
  try {
    const ctx = primedContext((dry) => linked.forEach((t) => TL.taskLinks(t, dry)));
    for (const t of linked) {
      const lines = TL.missionLines(TL.taskLinks(t, ctx));
      if (lines.length) out.set(t.id, lines);
    }
  } catch {
    // error-ignored: the links are an addition; the mission keeps its own read-first paths without them
  }
  return out;
}

/** The rows with at least one problem, without the plan id (the JSON answer's `linkProblems`). */
export const linkProblemsJson = (rows) =>
  rows.filter((r) => r.problems.length).map((r) => ({ id: r.id, problems: r.problems }));

/** The ONE WARNING line for the rows, or null when no task has a problem. */
export const linkWarningLine = (rows, verb) => TL.warningLine(rows, { verb, cli: CLI });

/** Prints the ONE WARNING line for the rows (nothing when no task has a problem). */
export function printLinkWarning(rows, verb) {
  const line = linkWarningLine(rows, verb);
  if (line) console.log(line);
}

/**
 * The doctor row `links` (V2): one INFO row with counts over the open tasks, only when there is a finding. Counts only,
 * never a path, an id or a title. Nothing with links.doctor off, without a queue, or without a finding.
 */
export function checkLinks() {
  if (!TL.linksSetup(CONFIG).doctor) return [];
  let tasks = [];
  try {
    tasks = JSON.parse(fs.readFileSync(FILE, 'utf8')).tasks ?? [];
  } catch {
    return []; // no queue yet, or a broken one: the queue row says so
  }
  const ctx = primedContext((dry) => TL.doctorTotals(tasks, (t) => TL.taskLinks(t, dry)));
  const totals = TL.doctorTotals(tasks, (t) => TL.taskLinks(t, ctx));
  const message = TL.doctorMessage(totals);
  if (!message) return [];
  return [
    {
      status: 'INFO',
      name: 'links',
      message,
      fix: `${CLI} plan check names the plan sources and anchors; ${CLI} add and edit name a task's own links when written`,
      counts: totals,
    },
  ];
}
