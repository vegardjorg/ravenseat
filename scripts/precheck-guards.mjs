#!/usr/bin/env node
// =============================================================
// scripts/precheck-guards.mjs: the cheap repo guards on the changed files only, for `ravenseat gates --precheck`.
//
// Usage (queue.config.json gates.precheck): node scripts/precheck-guards.mjs {changed}
//
// Runs hermeticEnv (HE-1), renameGuard, noRawQueueSeed (SEED-QUEUE-2), GATE-23 path lists on changed plugin/scripts
// files (PRECHECK-GUARDS-QUOTEPATH-1), the settings doc row and sink register row on changed files
// (PRECHECK-REGISTERS-1: checkRegisters, which loads the two plugin registers from the repo only when triggered) and the e2eFiles count ratchet (E2E-RATCHET-1:
// the repo's E2E test files against e2eFiles.baseline.json, scripts/lib/e2eFiles.mjs) as plain text scans, with no vitest and no child
// process, so a small diff takes well under a second. These guards used to be caught only at receive, each costing a fix
// round (PRECHECK-GUARDS-1). The scans, allow lists and baselines are the ones the guard tests use (scripts/lib/
// repoGuardScans.mjs), so this check and the tests cannot disagree; the tests still run at receive and in the full gate.
// waitBounds is not here: its test and allowlist were removed in TC-0 (owner 12.12).
// Exit 0: green. Exit 1: a guard failed (the message names the file, line and the fix).
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkE2eFiles } from './lib/e2eFiles.mjs';
import {
  ORCH_DIR,
  PATH_LIST_ALLOWED,
  PATH_LIST_SCAN,
  SETTINGS_DOC,
  SINK_SKIP_DIRS,
  missingDocRows,
  unlistedSinks,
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
 * The canonical repo-relative path of an argv path, or null when it does not exist or leaves the repo. Resolved
 * through the file system (realpath), so `a/../b`, an absolute path and another letter case on Windows all give the
 * form the register triggers compare against (review PRECHECK-REGISTERS-1 security L2).
 */
function canonRel(repo, raw) {
  try {
    const root = fs.realpathSync.native(path.resolve(repo));
    const lexical = path.resolve(root, String(raw));
    const real = fs.realpathSync.native(lexical);
    // A link inside the repo that points out keeps its own (lexical) place, so it is still checked.
    const full = real.startsWith(root + path.sep) ? real : lexical;
    const rel = path.relative(root, full);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  } catch {
    return null; // error-ignored: a missing file is skipped, as before
  }
}

const SETTINGS_SRC = `${ORCH_DIR}/lib/settingsRegistry.js`;
const SINK_SRC = `${ORCH_DIR}/lib/sinkRegister.js`;

/**
 * The registers with no import edge (PRECHECK-REGISTERS-1; INSP-66, INSP-68), on the given files:
 * - a changed settings row (lib/settings/*.js, lib/settingsRegistry.js) or a changed SETTINGS_DOC: every registry key
 *   has its row in SETTINGS_DOC (settingsRegistry.test.ts);
 * - a changed orchestrator module that writes files and reads agent text has its row in lib/sinkRegister.js
 *   (sinkRegister.test.ts).
 * The registers are loaded from `repo` only when a file triggers them; one that cannot be loaded is a guard message
 * (fail closed), never a stack trace.
 * @param {string[]} files
 * @param {string} [repo]
 * @returns {string[]}
 */
export function checkRegisters(files, repo = REPO) {
  const problems = [];
  const rels = files.map((raw) => canonRel(repo, raw)).filter(Boolean);
  const settingsChanged = rels.some(
    (rel) => rel === SETTINGS_SRC || rel === SETTINGS_DOC || /^plugin\/scripts\/orchestrator\/lib\/settings\/[^/]+\.js$/.test(rel),
  );
  const modules = rels.filter((rel) => {
    if (!rel.startsWith(`${ORCH_DIR}/`) || !/\.(c?js|mjs)$/.test(rel)) return false;
    // The same skip list as sinkRegister.test.ts sources(): a dot folder is scanned there, so it is scanned here too.
    return !rel.split('/').some((seg) => SINK_SKIP_DIRS.includes(seg));
  });
  const load = (rel) => {
    try {
      return { mod: createRequire(path.join(path.resolve(repo), 'package.json'))(path.join(path.resolve(repo), ...rel.split('/'))) };
    } catch (e) {
      problems.push(`registers: cannot load ${rel}: ${String(e?.message ?? e).split('\n')[0]}`);
      return null;
    }
  };

  if (settingsChanged) {
    const reg = load(SETTINGS_SRC);
    let doc = null;
    try {
      doc = fs.readFileSync(path.join(path.resolve(repo), ...SETTINGS_DOC.split('/')), 'utf8');
    } catch (e) {
      problems.push(`registers: cannot read ${SETTINGS_DOC}: ${String(e?.message ?? e).split('\n')[0]}`);
    }
    if (reg && doc != null) {
      const rows = Array.isArray(reg.mod?.SETTINGS) ? reg.mod.SETTINGS : null;
      if (!rows) problems.push(`registers: ${SETTINGS_SRC} has no SETTINGS list`);
      const missing = rows ? missingDocRows(doc, rows) : [];
      if (missing.length) {
        for (const m of missing) problems.push(`settings doc: ${m}`);
        problems.push(
          `  Fix: add the row to the table of its category in ${SETTINGS_DOC} in the same change as the registry row ` +
            '(edit --add-files when the doc is not owned); tests/orchestrator/lib/__tests__/settingsRegistry.test.ts checks it.',
        );
      }
    }
  }

  if (modules.length) {
    const sr = load(SINK_SRC);
    const reg = sr?.mod;
    if (sr && !(reg?.WRITES instanceof RegExp && reg?.AGENT_TEXT instanceof RegExp && Array.isArray(reg?.SINKS))) {
      problems.push(`registers: ${SINK_SRC} has no WRITES, AGENT_TEXT and SINKS`);
    } else if (sr) {
      const texts = modules.map((rel) => ({ file: rel.slice(ORCH_DIR.length + 1), text: fs.readFileSync(inside(repo, rel), 'utf8') }));
      const unlisted = unlistedSinks(texts, reg);
      if (unlisted.length) {
        for (const u of unlisted) problems.push(`sink register: ${ORCH_DIR}/${u}`);
        problems.push(
          `  Fix: route the stored text through lib/storeText.js and add the module's row to ${SINK_SRC} (a metadata row ` +
            'when it stores no agent text); tests/orchestrator/lib/__tests__/sinkRegister.test.ts checks it.',
        );
      }
    }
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
  const e2eProblems = [...checkPathLists(files, repo), ...checkRegisters(files, repo), ...(e2e ? checkE2eFiles(repo, files) : [])];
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
  console.log('repo guards green (hermeticEnv, renameGuard, noRawQueueSeed, gate-23 path lists, settings doc and sink registers, e2eFiles)');
}
