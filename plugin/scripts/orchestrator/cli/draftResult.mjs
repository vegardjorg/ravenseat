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
// The rules (what counts as proven, the format) are in lib/draftResult.js.
//
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/draftResult.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, BASE, branchFor, CLI, die, git, MIGR, PREFIX, positional, read, require, TIME_LOG, val, values } from './context.mjs';
import { trackBranchHere } from './taskEdit.mjs';
import { DEFAULT_SCRATCH, isDefaultScratch, namedScratch, scratchpadFor, workRootFor } from './tracks.mjs';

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

/**
 * SCRATCH-OUT-TEMP: a copy of the result (and of handover.md, when the track wrote one) in the data folder, so a reboot
 * that clears the temp work folder loses neither. Written before the track's own file, so that one stays the newest
 * (cli/tracks.mjs withWorkRoot). Only for a folder named as the task's or its fix round's. A copy that fails is one line,
 * never a stop: the report itself is still written. `root` is for the tests.
 */
export function keepInDataFolder(id, folder, text, root = DEFAULT_SCRATCH) {
  const name = path.basename(folder);
  if (name !== id && !(name.startsWith(`${id}-r`) && /^\d+$/.test(name.slice(id.length + 2)))) return;
  const kept = path.join(root, name);
  if (path.resolve(kept) === path.resolve(folder)) return;
  try {
    fs.mkdirSync(kept, { recursive: true });
    const handover = path.join(folder, 'handover.md');
    if (fs.existsSync(handover)) fs.writeFileSync(path.join(kept, 'handover.md'), fs.readFileSync(handover, 'utf8'));
    fs.writeFileSync(path.join(kept, 'track-result.md'), text);
  } catch (e) {
    console.error(`Warning: no copy of the result in ${kept}: ${e?.code ?? e?.message ?? e}`);
  }
}

function lines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((l) => l.trim());
}

export function cmdDraftResult() {
  const withValue = ['--scratchpad', '--out', '--log', '--judgement'];
  const fromBranch = trackBranchHere();
  const given = positional(1, withValue)[0] ?? (fromBranch ? fromBranch.slice(PREFIX.length) : null);
  if (!given) die(DR.ADVICE.usage(CLI));
  const queue = read();
  // DRAFT-RESULT-FIX-1: a fix round's mission names the track <id>-r<N>; the queue task is <id>.
  const resolved = DR.resolveTaskId(given, (x) => queue.tasks.some((t) => t.id === x));
  if (!resolved.id) die(DR.ADVICE.noTask(given));
  const id = resolved.id;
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
  const root = outArg ? null : namedScratch() != null ? scratchpadFor() : workRootFor(scratchpadFor(o.scratchpad ?? null));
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
    if (isDefaultScratch(o.scratchpad)) keepInDataFolder(id, folder, `${report.text}\n`);
    fs.writeFileSync(file, `${report.text}\n`);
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
