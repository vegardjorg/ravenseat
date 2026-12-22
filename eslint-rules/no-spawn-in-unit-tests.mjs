// =============================================================
// eslint-rules/no-spawn-in-unit-tests.mjs: keep unit logic out of the E2E fork pool (TEST-LEVEL-1).
//
// Why: owner 13.12, 9 of the 12 newest test files in tests/orchestrator/lib/__tests__ landed in the E2E fork pool,
// often from one spawnSync or one redteam/ or helpers/ import in an otherwise pure file (grantDecision.test.ts: 14
// pure tests and 1 execFileSync; receiveDedup.test.ts: 2 pure stuck-sweep tests beside 4 receive runs). The pool is
// chosen per file by scripts/test-pools.mjs (UNIT_SIGNS), so one sign moves every test of the file to a fork.
//
// Two rules, for tests/orchestrator/lib/__tests__/*.test.(ts|mjs):
//   - no-spawn-in-unit-tests (error): every UNIT_SIGNS match in code (signMatches: as the pool split reads it, a sign
//     word in a comment or a string is no sign; LINT-SIGN-CODE-1) (a child_process import, a spawn or exec call, an import
//     from helpers/, fixtures/ or redteam, a fake timer, ...) is an error unless the file says it is an E2E file with a
//     /* e2e-ok: <reason> */ comment. The signs are read from scripts/test-pools.mjs, never copied, so the rule and the
//     pool split agree. Files that were in the E2E pool when the rule came are listed in BASELINE (no mass edits).
//     A BASELINE file with no sign left is reported as a stale entry (cicd-RV4), so the list only shrinks.
//   - unit-test-size (warn): a test file past 600 lines or with more than 5 process starts (in code: a start in a
//     string or a comment is not counted, codeOnly).
// The .ts tests have no TypeScript parser in this repo, so textParser hands ESLint an empty program and the rules read
// the file's text, as the pool split does. `configs` is the flat-config block for eslint.config.js.
// =============================================================
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import { codeOnly as poolCodeOnly, LIB_TESTS, UNIT_SIGNS } from '../scripts/test-pools.mjs';

const MAX_LINES = 600;
const MAX_STARTS = 5;
// The reason may hold a * (a glob such as **/*.ts); it ends at the comment's first */ (P2, review 13.12).
const E2E_OK = /\/\*\s*e2e-ok:\s*(?!\*\/)\S(?:(?!\*\/)[\s\S])*\*\//;

/** A regex source split at its top-level `|` (outside groups and character classes). */
export function topLevelAlternatives(source) {
  const out = [];
  let depth = 0;
  let inClass = false;
  let start = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\') i++;
    else if (inClass) inClass = c !== ']';
    else if (c === '[') inClass = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '|' && depth === 0) {
      out.push(source.slice(start, i));
      start = i + 1;
    }
  }
  out.push(source.slice(start));
  return out;
}

/** The UNIT_SIGNS alternative that is a process start (spawn, exec, fork, runNode, ...): the one that matches `spawnSync(`. */
const STARTS = new RegExp(
  topLevelAlternatives(UNIT_SIGNS.source).find((a) => new RegExp(a).test('spawnSync(') && !new RegExp(a).test("'node:child_process'")),
  'g',
);
const SIGNS = new RegExp(UNIT_SIGNS.source, 'g');

/** This repo's root (the folder above eslint-rules/). */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The repo path of the linted file, with forward slashes: relative to the repo root, not to where eslint was started
 * (P2, review 13.12: from a subfolder every path began with ../ and the rules said nothing). A relative filename is
 * taken from context.cwd first.
 */
export function repoPath(context) {
  return path.relative(REPO_ROOT, path.resolve(context.cwd ?? process.cwd(), context.filename)).replace(/\\/g, '/');
}

/**
 * The code of a JS/TS text without its comments and the insides of its strings, regex literals and template text
 * (the code in a template's ${...} stays), so unit-test-size counts only real process starts (P2, review 13.12). A
 * regex literal is told from a division by what comes before it. Pure.
 */
export function codeOnly(text) {
  const s = String(text ?? '');
  let out = '';
  let i = 0;
  const stack = []; // open template literals: the brace depth inside each ${...}
  let prev = ''; // the last significant character of code
  const regexCanStart = () => prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev);
  const skipString = (q) => {
    i++;
    while (i < s.length && s[i] !== q && s[i] !== '\n') i += s[i] === '\\' ? 2 : 1;
    i++;
    out += `${q}${q}`;
    prev = q;
  };
  const templateText = () => {
    // in a template's text: up to its end (`) or the next ${
    while (i < s.length) {
      if (s[i] === '\\') i += 2;
      else if (s[i] === '`') {
        i++;
        out += '`';
        prev = '`';
        return;
      } else if (s[i] === '$' && s[i + 1] === '{') {
        i += 2;
        out += '${';
        stack.push(0);
        prev = '{';
        return;
      } else i++;
    }
  };
  while (i < s.length) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '/' && d === '/') {
      while (i < s.length && s[i] !== '\n') i++;
    } else if (c === '/' && d === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end < 0 ? s.length : end + 2;
      out += ' ';
    } else if (c === "'" || c === '"') skipString(c);
    else if (c === '`') {
      i++;
      out += '`';
      templateText();
    } else if (c === '/' && regexCanStart()) {
      i++;
      let inClass = false;
      while (i < s.length && s[i] !== '\n' && (inClass || s[i] !== '/')) {
        if (s[i] === '\\') i++;
        else if (s[i] === '[') inClass = true;
        else if (s[i] === ']') inClass = false;
        i++;
      }
      i++;
      out += '/r/';
      prev = '/';
    } else if (c === '}' && stack.length && stack[stack.length - 1] === 0) {
      stack.pop();
      i++;
      out += '}';
      templateText();
    } else {
      if (stack.length && c === '{') stack[stack.length - 1]++;
      else if (stack.length && c === '}') stack[stack.length - 1]--;
      out += c;
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  return out;
}

const blank = (x) => x.replace(/[^\r\n]/g, ' ');

/**
 * codeOnly with every position kept (LINT-SIGN-CODE-1): comments, string insides, regex literals and template text are
 * blanked with spaces (line breaks stay), so a UNIT_SIGNS match on the mask sits at the same index as in the file and
 * is reported there. A string the pool split keeps (a module specifier, a bare process module name) stays as written:
 * which ones is asked of scripts/test-pools.mjs codeOnly itself, on the string and the code just before it, so the two
 * never disagree on what is a sign. Pure.
 */
export function codeMask(text) {
  const s = String(text ?? '');
  const parts = [];
  let tail = ''; // the last few characters of the mask, for the pool's specifier check
  const emit = (x) => {
    parts.push(x);
    tail = (tail + x).slice(-16);
  };
  let i = 0;
  const stack = []; // open template literals: the brace depth inside each ${...}
  let prev = ''; // the last significant character of code
  const regexCanStart = () => prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev);
  const skipString = (q) => {
    const from = i;
    i++;
    while (i < s.length && s[i] !== q && s[i] !== '\n') i += s[i] === '\\' ? 2 : 1;
    i = Math.min(i + 1, s.length);
    const lit = s.slice(from, i);
    // Only plain code (words, spaces, an open parenthesis) goes before the string, so the pool's scan reads no half token.
    const head = /[\w$\s(]*$/.exec(tail)[0];
    emit(poolCodeOnly(head + lit) === head + lit ? lit : blank(lit));
    prev = q;
  };
  const templateText = () => {
    // in a template's text: up to its end (`) or the next ${
    const from = i;
    while (i < s.length) {
      if (s[i] === '\\') i += 2;
      else if (s[i] === '`') {
        emit(blank(s.slice(from, i)) + '`');
        i++;
        prev = '`';
        return;
      } else if (s[i] === '$' && s[i + 1] === '{') {
        emit(blank(s.slice(from, i)) + '${');
        i += 2;
        stack.push(0);
        prev = '{';
        return;
      } else i++;
    }
    i = s.length;
    emit(blank(s.slice(from)));
  };
  while (i < s.length) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '/' && d === '/') {
      const end = s.indexOf('\n', i);
      const to = end < 0 ? s.length : end;
      emit(blank(s.slice(i, to)));
      i = to;
    } else if (c === '/' && d === '*') {
      const end = s.indexOf('*/', i + 2);
      const to = end < 0 ? s.length : end + 2;
      emit(blank(s.slice(i, to)));
      i = to;
    } else if (c === "'" || c === '"') skipString(c);
    else if (c === '`') {
      i++;
      emit('`');
      templateText();
    } else if (c === '/' && regexCanStart()) {
      const from = i;
      i++;
      let inClass = false;
      while (i < s.length && s[i] !== '\n' && (inClass || s[i] !== '/')) {
        if (s[i] === '\\') i++;
        else if (s[i] === '[') inClass = true;
        else if (s[i] === ']') inClass = false;
        i++;
      }
      i = Math.min(i + 1, s.length);
      emit(blank(s.slice(from, i)));
      prev = '/';
    } else if (c === '}' && stack.length && stack[stack.length - 1] === 0) {
      stack.pop();
      i++;
      emit('}');
      templateText();
    } else {
      if (stack.length && c === '{') stack[stack.length - 1]++;
      else if (stack.length && c === '}') stack[stack.length - 1]--;
      emit(c);
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  return parts.join('');
}

/**
 * The UNIT_SIGNS matches that move the file in the pool split (scripts/test-pools.mjs isUnitFile): the ones in code
 * (codeMask), and a @vitest-environment DOM docblock, which is a sign in its comment. Sorted by index. Pure.
 */
export function signMatches(text) {
  const t = String(text ?? '');
  if (!UNIT_SIGNS.test(t)) return [];
  const found = [...codeMask(t).matchAll(SIGNS)];
  for (const m of t.matchAll(SIGNS)) if (m[0].startsWith('@vitest-environment') && !found.some((f) => f.index === m.index)) found.push(m);
  return found.sort((a, b) => a.index - b.index);
}

function inLibTests(p) {
  return p.startsWith(`${LIB_TESTS}/`) && /^[^/]+\.test\.(ts|mjs)$/.test(p.slice(LIB_TESTS.length + 1));
}

const noSpawn = {
  meta: {
    type: 'problem',
    docs: { description: 'A unit-pool test file in tests/orchestrator/lib/__tests__ starts no process and imports no shared E2E fixture' },
    schema: [{ type: 'object', properties: { baseline: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
    messages: {
      sign: '{{sign}} moves every test in this file to the E2E fork pool (scripts/test-pools.mjs UNIT_SIGNS): move the test that needs it to an E2E test file, or mark this file /* e2e-ok: <reason> */',
      stale: '{{file}} has no UNIT_SIGNS sign any more, so it is in the unit pool: remove it from BASELINE in eslint-rules/no-spawn-in-unit-tests.mjs, so the list only shrinks',
    },
  },
  create(context) {
    const p = repoPath(context);
    if (!inLibTests(p)) return {};
    const baseline = new Set(context.options[0]?.baseline ?? []);
    const text = context.sourceCode.text;
    const name = p.slice(LIB_TESTS.length + 1);
    // cicd-RV4 (TEST-LEVEL-1 review): a baseline file that lost its last sign is a stale entry; left in, it would
    // exempt the file again the day a sign comes back. Reported once, at the top of the file.
    if (baseline.has(name)) {
      if (signMatches(text).length) return {};
      return { Program() { context.report({ loc: { line: 1, column: 0 }, messageId: 'stale', data: { file: name } }); } };
    }
    if (E2E_OK.test(text)) return {};
    return {
      Program() {
        // LINT-SIGN-CODE-1: only signs in code, as the pool split reads them; a sign word in a comment or a string is prose.
        for (const m of signMatches(text)) {
          const start = context.sourceCode.getLocFromIndex(m.index);
          const end = context.sourceCode.getLocFromIndex(m.index + m[0].length);
          context.report({ loc: { start, end }, messageId: 'sign', data: { sign: m[0].trim() } });
        }
      },
    };
  },
};

const size = {
  meta: {
    type: 'suggestion',
    docs: { description: `A test file in tests/orchestrator/lib/__tests__ stays under ${MAX_LINES} lines and ${MAX_STARTS} process starts` },
    schema: [],
    messages: {
      size: '{{lines}} lines and {{starts}} process starts (past ' + MAX_LINES + ' lines or ' + MAX_STARTS + ' starts): split the file so it stays quick to read and to run',
    },
  },
  create(context) {
    if (!inLibTests(repoPath(context))) return {};
    const text = context.sourceCode.text;
    return {
      Program() {
        const lines = context.sourceCode.lines.length;
        const starts = [...codeOnly(text).matchAll(STARTS)].length;
        if (lines > MAX_LINES || starts > MAX_STARTS) context.report({ loc: { line: 1, column: 0 }, messageId: 'size', data: { lines, starts } });
      },
    };
  },
};

// ESLint 9 keys its cache on the plugin's name@version: a hash of this file and of the pool's signs, so `eslint --cache`
// drops cached results when either changes (as eslint-rules/index.js does for the local plugin).
const VERSION =
  '0.0.0-' +
  crypto
    .createHash('sha256')
    .update(fs.readFileSync(fileURLToPath(import.meta.url)))
    .update(UNIT_SIGNS.source)
    .digest('hex')
    .slice(0, 12);

/** No TypeScript parser in the dev dependencies: an empty program over the text; the rules read the text itself. */
export const textParser = {
  meta: { name: 'test-level-text', version: VERSION },
  parse(text) {
    const lines = text.split(/\r\n|\r|\n/);
    return {
      type: 'Program',
      body: [],
      sourceType: 'module',
      range: [0, text.length],
      loc: { start: { line: 1, column: 0 }, end: { line: lines.length, column: lines[lines.length - 1].length } },
      tokens: [],
      comments: [],
    };
  },
};

export const plugin = { meta: { name: 'test-level', version: VERSION }, rules: { 'no-spawn-in-unit-tests': noSpawn, 'unit-test-size': size } };

/** Lib test files in the E2E pool when the rule came (13.12). A file here may keep its signs; split it when you touch it. */
export const BASELINE = [
  'addFilesQuestion.test.ts',
  'agentGuard.test.ts',
  'allowlistSecrets.test.ts',
  'approvalWaitPrompts.test.ts',
  'askBundle.test.ts',
  'atomicWriteCleanup.test.ts',
  'auditFlow.test.ts',
  'autoAgreed.test.ts',
  'awayLoop.test.ts',
  'awayMode.test.ts',
  'batchByFile.test.ts',
  'batchMerge.test.ts',
  'batchMergeAudit.test.ts',
  'boardKeyHidden.test.ts',
  'catalogDesign.test.ts',
  'catalogExcerpt.test.ts',
  'claudeFolder.test.ts',
  'claudeOwnerPending.test.ts',
  'claudeTranscriptPaths.test.ts',
  'commsStats.test.ts',
  'compactCount.test.ts',
  'configDuplicateKeys.test.ts',
  'configUnreadable.test.ts',
  'conflictPredict.test.ts',
  'contextGuard.test.ts',
  'contextGuardTrack.test.ts',
  'costEstimate.test.ts',
  'costLink.test.ts',
  'costMeasures.test.ts',
  'crossRepo.test.ts',
  'decisionRows.test.ts',
  'decisionSignals.test.ts',
  'devilsAdvocateCli.test.ts',
  'doctorBaseline.test.ts',
  'doctorMainModules.test.ts',
  'doctorRepo.test.ts',
  'efficiencyStatistics.test.ts',
  'findingLog.test.ts',
  'fixLinks.test.ts',
  'fold.test.ts',
  'gateBudget.test.ts',
  'gateBudgetOwnRows.test.ts',
  'gateEnv.test.ts',
  'gateEvidenceAppendLock.test.ts',
  'gateHealth.test.ts',
  'gatePrecheck.test.ts',
  'gatePrecheckLint.test.ts',
  'gateQueue.test.ts',
  'gatesWatchdog.test.ts',
  'gitShow.test.ts',
  'guardDefaults.test.ts',
  'guardLog.test.ts',
  'guardProve.test.ts',
  'heavyCommand.test.ts',
  'helperCustom.test.ts',
  'hideWindows.test.ts',
  'hookFailMode.test.ts',
  'hookFailure.test.ts',
  'hookQueueRead.test.ts',
  'hookWeight.test.ts',
  'hooksOutsideProject.test.ts',
  'hotspots.test.ts',
  'instructionsCli.test.ts',
  'liteMode.test.ts',
  'loadSlots.test.ts',
  'logBackend.test.ts',
  'mainTreeReads.test.ts',
  'mergeGuard.test.ts',
  'mergeWaitingOn.test.ts',
  'missionInlineMax.test.ts',
  'missionLinks.test.ts',
  'outputTrim.test.ts',
  'ownedFilesAdd.test.ts',
  'ownedGlobs.test.ts',
  'ownerMark.test.ts',
  'ownerWait.test.ts',
  'pidIdentity.test.ts',
  'pinLocal.test.ts',
  'planCheckpointCli.test.ts',
  'planCleanup.test.ts',
  'planGateCli.test.ts',
  'planInbox.test.ts',
  'planPostCheckCli.test.ts',
  'planProposal.test.ts',
  'pluginInstall.test.ts',
  'processGuard.test.ts',
  'projectFiles.test.ts',
  'projectRoot.test.ts',
  'projectsAreas.test.ts',
  'pushBatch.test.ts',
  'pushGuard.test.ts',
  'pushGuardDeadline.test.ts',
  'questionActions.test.ts',
  'queueAgentGuard.test.ts',
  'queueAnswer.test.ts',
  'queueArchive.test.ts',
  'queueBatch.test.ts',
  'queueBlockers.test.ts',
  'queueBoardBulk.test.ts',
  'queueBoardDecideRefresh.test.ts',
  'queueBoardDemo.test.ts',
  'queueBoardLimitBelow.test.ts',
  'queueBoardNoQueueFile.test.ts',
  'queueBoardPlan.test.ts',
  'queueBoardPlanToTask.test.ts',
  'queueBoardServe.test.ts',
  'queueBoardState.test.ts',
  'queueBoardStateCache.test.ts',
  'queueBoardTimelineDrag.test.ts',
  'queueBoardTips.test.ts',
  'queueBulk.test.ts',
  'queueCloud.test.ts',
  'queueCloudTracks-check.test.ts',
  'queueCloudTracks-collect.test.ts',
  'queueCloudTracks.test.ts',
  'queueCycles.test.ts',
  'queueDecide.test.ts',
  'queueDoctor.test.ts',
  'queueExternal.test.ts',
  'queueFeatures.test.ts',
  'queueFindings.test.ts',
  'queueFocus.test.ts',
  'queueFocusEnd.test.ts',
  'queueFocusLimit.test.ts',
  'queueFollow.test.ts',
  'queueForecast.test.ts',
  'queueHandover.test.ts',
  'queueHelpers.test.ts',
  'queueIndex.test.ts',
  'queueLoadLimit.test.ts',
  'queueLock.test.ts',
  'queueMigrBlock.test.ts',
  'queueNight.test.ts',
  'queueNoAgent.test.ts',
  'queueOrchestrator.test.ts',
  'queuePlan.test.ts',
  'queuePlanDoc.test.ts',
  'queuePlanMap.test.ts',
  'queuePlanRead.test.ts',
  'queuePlanWork.test.ts',
  'queueProposals.test.ts',
  'queueQaEvidence.test.ts',
  'queueQuestion.test.ts',
  'queueQuestionRegistered.test.ts',
  'queueSchedule.test.ts',
  'queueSilent.test.ts',
  'queueStateSafety.test.ts',
  'queueTaskEdit.test.ts',
  'queueTriage.test.ts',
  'queueUpdateNotice.test.ts',
  'readOutline.test.ts',
  'renameRetrySites.test.ts',
  'repoSecretScan.test.ts',
  'researcherAgent.test.ts',
  'reviewHold.test.ts',
  'reviewIndex.test.ts',
  'rootFolder.test.ts',
  'rulesStamp.test.ts',
  'runOnce.test.ts',
  'scopeDriftOptIn.test.ts',
  'scopeNotes.test.ts',
  'secretReads.test.ts',
  'secretScan.test.ts',
  'settingsPermissionSync.test.ts',
  'setupMerge.test.ts',
  'shellCommands.test.ts',
  'silentSnapshot.test.ts',
  'slotFree.test.ts',
  'store.test.ts',
  'taskLinksCli.test.ts',
  'taskSources.test.ts',
  'testRun.test.ts',
  'testWeakening.test.ts',
  'tidy.test.ts',
  'timeLogArchive.test.ts',
  'toolTroubleConcurrent.test.ts',
  'trackDiff.test.ts',
  'trackGuard.test.ts',
  'transcriptMetrics.test.ts',
  'turnTools.test.ts',
  'wholeReads.test.ts',
  'writeGuard.test.ts',
  'writeWarn.test.ts',
];

const LIB_GLOB = `${LIB_TESTS}/*.test.{ts,mjs}`;

/** The flat-config block for eslint.config.js: lint the lib tests (the .ts ones with textParser) with the two rules. */
export const configs = [
  // The repo ignores **/*.ts (no TypeScript parser); these files are read as text, so they come back in.
  { ignores: [`!${LIB_TESTS}/*.test.ts`] },
  // The program is empty, so the recommended rules have nothing to read; the text-based ones (no-irregular-whitespace)
  // would read TypeScript the repo never linted. Off for these files: only the two rules below run on them.
  {
    files: [`${LIB_TESTS}/*.test.ts`],
    languageOptions: { parser: textParser },
    rules: Object.fromEntries(Object.keys(js.configs.recommended.rules).map((r) => [r, 'off'])),
  },
  {
    files: [LIB_GLOB],
    plugins: { 'test-level': plugin },
    rules: {
      'test-level/no-spawn-in-unit-tests': ['error', { baseline: BASELINE }],
      'test-level/unit-test-size': 'warn',
    },
  },
];

// The CommonJS eslint.config.js loads this file with import() (require of an ES module throws on Node 20).
export default noSpawn;
