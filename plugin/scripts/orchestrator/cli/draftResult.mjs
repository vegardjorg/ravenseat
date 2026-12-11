// =============================================================
// cli/draftResult.mjs: `ravenseat draft-result`, the skeleton of a track's track-result.md from git and the gate runs.
//
//   ravenseat draft-result [<id>] [--scratchpad <root>] [--out <file>] [--log <file>]... [--force] [--print]
//        Writes <folder>/track-result.md with the facts a track used to type by hand: the RESULT line's branch, commits,
//        migr and gates (status, probe, ownerQuestions and edge stay TODO), the commit list, the changed files, the
//        gate run on the tip from the time log and the test counts from the gate log. The track then fills status,
//        summary, owner questions, assumptions and the acceptance lines. It never writes status=DONE.
//        <id>: default the task of the worktree's queue branch. <folder>: --out's file, otherwise the newest track folder
//        (<id> or <id>-r<N>) under the scratchpad root (--scratchpad, QUEUE_SCRATCHPAD or the root saved on the task).
//        --log: the log(s) to read the test counts from (default <folder>/gates.log, the precheck's --log file; the
//        last summary found wins). An existing track-result.md is kept unless --force; --print writes to stdout only.
// The rules (what counts as proven, the format) are in lib/draftResult.js.
//
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/draftResult.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, branchFor, CLI, die, git, MIGR, PREFIX, positional, read, require, TIME_LOG, val, values } from './context.mjs';
import { trackBranchHere } from './taskEdit.mjs';
import { scratchpadFor } from './tracks.mjs';

const DR = require('./lib/draftResult.js');

/** The newest track folder for id under root: <id>-r<N> with the highest N, else <id>. */
function trackFolder(root, id) {
  let best = { round: 0, name: id };
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    // error-ignored: no root yet, the default folder below is created on write
  }
  for (const n of names) {
    const m = n.startsWith(`${id}-r`) ? /^(\d+)$/.exec(n.slice(id.length + 2)) : null;
    if (m && Number(m[1]) > best.round) best = { round: Number(m[1]), name: n };
  }
  return path.join(root, best.name);
}

function lines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((l) => l.trim());
}

export function cmdDraftResult() {
  const withValue = ['--scratchpad', '--out', '--log'];
  const fromBranch = trackBranchHere();
  const id = positional(1, withValue)[0] ?? (fromBranch ? fromBranch.slice(PREFIX.length) : null);
  if (!id) die(`Use: ${CLI} draft-result <id> [--scratchpad <root>] [--out <file>] [--log <file>] [--force] [--print]`);
  const queue = read();
  const o = queue.tasks.find((t) => t.id === id);
  if (!o) die(`No task ${id} in the queue.`);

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
  const root = outArg ? null : scratchpadFor(o.scratchpad ?? null);
  if (!outArg && !root) die('No scratchpad root: pass --scratchpad <root> (the one in your mission) or --out <file>.');
  const file = path.resolve(outArg ?? path.join(trackFolder(root, id), 'track-result.md'));
  const folder = path.dirname(file);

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

  const text = DR.buildDraft({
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
    cls: o.class,
  });

  if (a.includes('--print')) {
    process.stdout.write(`${text}\n`);
    return;
  }
  if (fs.existsSync(file) && !a.includes('--force'))
    die(`${file} exists; kept as it is. --force replaces it with a fresh draft, --print shows the draft only.`);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, `${text}\n`);
  console.log(`Draft written: ${file} (commits=${commits.length}, gates=${gate.value}${tests?.counts ? `, tests ${tests.counts.tests.passed}/${tests.counts.tests.total} passed` : ''}).`);
  console.log('Fill every TODO, then set status=DONE or PARTIAL on the RESULT line yourself.');
}
