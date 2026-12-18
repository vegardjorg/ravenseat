#!/usr/bin/env node
// =============================================================
// scripts/precheck-guards.mjs: the cheap repo guards on the changed files only, for `ravenseat gates --precheck`.
//
// Usage (queue.config.json gates.precheck): node scripts/precheck-guards.mjs {changed}
//
// Runs hermeticEnv (HE-1), renameGuard, noRawQueueSeed (SEED-QUEUE-2), GATE-23 path lists on changed plugin/scripts
// files (PRECHECK-GUARDS-QUOTEPATH-1) and the e2eFiles count ratchet (E2E-RATCHET-1:
// the repo's E2E test files against e2eFiles.baseline.json, scripts/lib/e2eFiles.mjs) as plain text scans, with no vitest and no child
// process, so a small diff takes well under a second. These guards used to be caught only at receive, each costing a fix
// round (PRECHECK-GUARDS-1). The scans, allow lists and baselines are the ones the guard tests use (scripts/lib/
// repoGuardScans.mjs), so this check and the tests cannot disagree; the tests still run at receive and in the full gate.
// waitBounds is not here: its test and allowlist were removed in TC-0 (owner 12.12).
// Exit 0: green. Exit 1: a guard failed (the message names the file, line and the fix).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkE2eFiles } from './lib/e2eFiles.mjs';
import {
  PATH_LIST_ALLOWED,
  PATH_LIST_SCAN,
  rawRenameLines,
  rawQueueSeedCount,
  readHermeticBaseline,
  readQueueSeedBaseline,
  readRenameAllowed,
  scanHermetic,
  scanPathLists,
} from './lib/repoGuardScans.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CODE = /\.(ts|mts|cts|js|mjs|cjs)$/;

/** The repo-relative form of an argv path (forward slashes, no leading ./). */
const relOf = (raw) => String(raw).replace(/\\/g, '/').replace(/^\.\//, '');

/** The full path of a repo-relative file inside `repo`, or null when it leaves the repo. */
function inside(repo, rel) {
  const root = path.resolve(repo);
  const full = path.resolve(root, rel);
  return full.startsWith(root + path.sep) ? full : null;
}

/**
 * GATE-23 (path lists) on the given files: the same scan and ALLOWED list as tests/guards/gate-23.test.mjs, only on
 * files under plugin/scripts that exist (PRECHECK-GUARDS-QUOTEPATH-1). A runner imported from another module is read
 * from `repo`; a module that is missing makes its runner count as unsafe (fail closed, as in the test).
 * @param {string[]} files
 * @param {string} [repo]
 * @returns {string[]}
 */
export function checkPathLists(files, repo = REPO) {
  const problems = [];
  const readModule = (rel) => {
    const full = inside(repo, rel);
    try {
      return full ? fs.readFileSync(full, 'utf8') : '';
    } catch {
      return ''; // error-ignored: a missing module gives no definition, so its runner counts as unsafe
    }
  };
  for (const raw of files) {
    const rel = relOf(raw);
    if (!rel.startsWith(`${PATH_LIST_SCAN}/`) || !/\.(m?js|cjs)$/.test(rel)) continue;
    if (rel.split('/').some((seg) => seg === 'node_modules' || seg.startsWith('.'))) continue;
    const full = inside(repo, rel);
    if (!full || !fs.existsSync(full)) continue;
    for (const f of scanPathLists(fs.readFileSync(full, 'utf8'), rel, readModule)) {
      if (PATH_LIST_ALLOWED.has(f.key)) continue;
      problems.push(`gate-23 (path lists): ${rel}:${f.line} ${f.key.split(' | ')[1]}`);
    }
  }
  if (problems.length) {
    problems.push(
      '  Fix: add -c core.quotepath=off (or -z) to the git call or its runner, so a non-ASCII path is not C-quoted; ' +
        'or add an entry with a reason to PATH_LIST_ALLOWED in scripts/lib/repoGuardScans.mjs (tests/guards/gate-23.test.mjs).',
    );
  }
  return problems;
}

/**
 * The guard failures for the given repo-relative files (forward slashes). Files that do not exist are skipped.
 * @param {string[]} files
 * @param {string} [repo]
 * @param {{ e2e?: boolean }} [opts] e2e: also run the e2eFiles count ratchet. It counts the whole repo, not the given
 *   files, so the command (every precheck) turns it on; a caller that checks single files in a throw-away repo leaves it off.
 * @returns {string[]}
 */
export function checkFiles(files, repo = REPO, { e2e = false } = {}) {
  const problems = [];
  // e2eFiles: the count ratchet; a missing or broken baseline is a guard message from checkE2eFiles, never a stack trace.
  // GATE-23 path lists need no baseline, so they run (and report) even when a baseline below is unreadable.
  const e2eProblems = [...checkPathLists(files, repo), ...(e2e ? checkE2eFiles(repo, files) : [])];
  // A missing or corrupt baseline is a guard message, never a raw stack trace (review M2 of round 1).
  const baseline = (name, read) => {
    try {
      return read(repo) ?? {};
    } catch (e) {
      problems.push(`baseline unreadable: ${name}: ${e.message.split('\n')[0]}`);
      return null;
    }
  };
  const hermeticBase = baseline('hermeticEnv.baseline.json', readHermeticBaseline);
  const seedBase = baseline('rawQueueSeed.baseline.json', readQueueSeedBaseline);
  const renameAllowed = baseline('renameAllowed.baseline.json', readRenameAllowed);
  if (!hermeticBase || !seedBase || !renameAllowed) return [...problems, ...e2eProblems];
  for (const raw of files) {
    const rel = String(raw).replace(/\\/g, '/').replace(/^\.\//, '');
    if (!CODE.test(rel) || /(^|\/)(node_modules|\.git|\.claude)\//.test(rel)) continue;
    // Containment: an argv path that leaves the repo (../x, an absolute path elsewhere) is skipped, never read.
    const root = path.resolve(repo);
    const full = path.resolve(root, rel);
    if (!full.startsWith(root + path.sep)) continue;
    if (!fs.existsSync(full)) continue;
    const inTests = /(^|\/)__tests__\//.test(rel);

    // hermeticEnv: a test under tests/orchestrator that spawns a child must hand it a scrubbed env.
    if (inTests && rel.startsWith('tests/orchestrator/')) {
      const key = rel.slice('tests/orchestrator/'.length);
      const hits = scanHermetic(fs.readFileSync(full, 'utf8'));
      const allowed = hermeticBase[key] ?? 0;
      if (hits.length > allowed) {
        problems.push(`hermeticEnv: ${rel}: ${hits.length} hit(s), baseline ${allowed}`);
        for (const h of hits) problems.push(`  ${rel}:${h.line} ${h.name}: ${h.why}`);
        problems.push(
          '  Fix: give the child an explicit env without GIT_*, HOME and RAVENSEAT_* (see hermeticEnv in processGuard.test.ts), ' +
            'or mark a deliberate pass-through with `// hermetic-env: <reason>`.',
        );
      }
    }

    // renameGuard: no raw rename in the plugin's or scripts' source outside lib/stateFile.js and the allow list.
    if (!inTests && (rel.startsWith('plugin/') || rel.startsWith('scripts/')) && /\.(c|m)?js$/.test(rel)) {
      const lines = rawRenameLines(fs.readFileSync(full, 'latin1'));
      const allowed = renameAllowed[rel]?.count ?? 0;
      if (lines.length > allowed) {
        problems.push(`renameGuard: ${rel}:${lines.join(',')}: ${lines.length} raw rename(s), allowed ${allowed}`);
        problems.push('  Fix: write through renameWithRetry (lib/stateFile.js) or lib/store/fileBackend.js writeJson/writeText; only a rename where one attempt is the meaning goes on the allow list in tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json, with a reason.');
      } else if (rel in renameAllowed && lines.length < allowed) {
        problems.push(`renameGuard: ${rel}: ${lines.length} raw rename(s) but the allow list says ${allowed}: lower the entry in tests/orchestrator/__tests__/redteam/renameAllowed.baseline.json`);
      }
    }

    // noRawQueueSeed: no new test hand-writes raw queue JSON.
    if (inTests && /\.(ts|js|mjs|cjs)$/.test(rel) && path.basename(rel) !== 'noRawQueueSeed.test.ts') {
      const n = rawQueueSeedCount(fs.readFileSync(full, 'utf8'));
      const allowed = seedBase[rel] ?? 0;
      if (n > allowed) {
        problems.push(`noRawQueueSeed: ${rel}: ${n} raw queue write(s), baseline ${allowed}`);
        problems.push('  Fix: seed the queue with seedQueue from __tests__/helpers/seedQueue.ts, not writeFileSync + JSON.stringify.');
      }
    }
  }
  return [...problems, ...e2eProblems];
}

/**
 * INSP-64: the red output lines. The first line names the first problem ("REPO GUARDS RED: e2eFiles: ..."), so the
 * first error line a gate row keeps (orchestratorHelp.firstErrorLine, the test:guards gate) is the failure itself.
 * A bare header made every repo guard red (e2eFiles, hermeticEnv, renameGuard, noRawQueueSeed) one signature.
 * @param {string[]} problems checkFiles' problems, at least one
 * @returns {string[]}
 */
export function redLines(problems) {
  return [
    `REPO GUARDS RED: ${problems[0]}`,
    `(the same checks the guard tests make, caught here before commit; ${problems.length} line(s):)`,
    ...problems,
  ];
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const problems = checkFiles(process.argv.slice(2), REPO, { e2e: true });
  if (problems.length) {
    for (const l of redLines(problems)) console.error(l);
    process.exit(1);
  }
  console.log('repo guards green (hermeticEnv, renameGuard, noRawQueueSeed, gate-23 path lists, e2eFiles)');
}
