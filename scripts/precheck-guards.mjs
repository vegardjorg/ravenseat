#!/usr/bin/env node
// =============================================================
// scripts/precheck-guards.mjs: the cheap repo guards on the changed files only, for `ravenseat gates --precheck`.
//
// Usage (queue.config.json gates.precheck): node scripts/precheck-guards.mjs {changed}
//        npm run test:guards (scripts/test-phases.mjs) adds --store-register: the store register check whatever changed,
//        --register-cases: every case of the register test files (REGISTER_TESTS), without starting vitest (esbuild, which
//        reads the TypeScript, is a child process), and --changed: it asks git for the changed code files itself
//        (scripts/lib/guardChangedFiles.mjs), so their number has no limit from the command line.
//
// Runs hermeticEnv (HE-1), renameGuard, noRawQueueSeed (SEED-QUEUE-2), GATE-23 path lists on changed plugin/scripts
// files (PRECHECK-GUARDS-QUOTEPATH-1), the settings doc row and sink register row on changed files
// (PRECHECK-REGISTERS-1: checkRegisters, which loads the two plugin registers from the repo only when triggered), the
// skillSize and ownInstructionBudget limits on a changed SKILL.md, CLAUDE.queue.md or mission template
// (LINT-PACK-PROD-1 G3: checkInstructionBudgets), the setting keys and flags every doc and skill names (DOC-KEY-DRIFT-1:
// checkDocDrift, on the whole repo) and the e2eFiles count ratchet (E2E-RATCHET-1:
// the repo's E2E test files against e2eFiles.baseline.json, scripts/lib/e2eFiles.mjs) and, on a changed orchestrator file,
// the data folder register (PRECHECK-REGISTER-1: checkStoreRegister, scripts/lib/storeRegisterScan.mjs) as plain text scans, with no vitest and, on
// files given by name, no child process, so a small diff takes well under a second. These guards used to be caught only at
// receive, each costing a fix round (PRECHECK-GUARDS-1). The scans, allow lists and baselines are the ones the guard tests use (scripts/lib/
// repoGuardScans.mjs), so this check and the tests cannot disagree; the tests still run at receive and in the full gate.
// waitBounds is not here: its test and allowlist were removed in TC-0 (owner 12.12).
// Exit 0: green. Exit 1: a guard failed (the message names the file, line and the fix).
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { format } from 'node:util';
import { compileFunction } from 'node:vm';

import { startedAs } from '../plugin/scripts/orchestrator/lib/projectRoot.js';
import { checkE2eFiles, testPaths } from './lib/e2eFiles.mjs';
import {
  DRIFT_DIRS,
  DRIFT_FILES,
  KNOWN_DOC_DRIFT,
  ORCH_DIR,
  PATH_LIST_ALLOWED,
  PATH_LIST_SCAN,
  SETTINGS_DOC,
  SINK_SKIP_DIRS,
  missingDocRows,
  staleDocFlags,
  staleDocKeys,
  unlistedSinks,
  usageFlags,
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
 * @param {{ realpath?: (p: string) => string }} [io] passed to canonRels (a test swaps realpath)
 * @returns {string[]}
 */
export function checkPathLists(files, repo = REPO, io = {}) {
  const problems = [];
  const readModule = (rel) => {
    const full = inside(repo, rel);
    try {
      return full ? fs.readFileSync(full, 'utf8') : '';
    } catch {
      return ''; // error-ignored: a missing module gives no definition, so its runner counts as unsafe
    }
  };
  const canon = canonAll(repo, files, io);
  for (const rel of canon.rels) {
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
  return [...canon.problems, ...problems];
}

/** True when a path.relative result stays inside its base (not empty, no `..` step out, not another drive). */
const staysInside = (rel) => Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);

/**
 * The repo-relative segments with each name's case as it is on disk (exact name first), or null when one is missing.
 * cicd-RV115 (PRECHECK-CANON-2 security L1): then the same name in another Unicode normal form (NFC from git, NFD on
 * disk), then ignoring case in either form, so a real file is found instead of blocking the precheck with ENOCANON.
 */
function caseOnDisk(root, segs, readdir = fs.readdirSync) {
  const out = [];
  let cur = root;
  const nfc = (s) => s.normalize('NFC');
  for (const seg of segs) {
    const names = readdir(cur);
    const pick = names.includes(seg)
      ? seg
      : (names.find((n) => nfc(n) === nfc(seg)) ?? names.find((n) => nfc(n).toLowerCase() === nfc(seg).toLowerCase()));
    if (!pick) return null;
    out.push(pick);
    cur = path.join(cur, pick);
  }
  return out.join('/');
}

/**
 * The canonical repo-relative paths of an argv path (forward slashes, the case on disk): its own place in the repo
 * (`a/../b`, an absolute path and another letter case on Windows all give the same form), and, when it is a link to
 * another file in the repo, that file's place too. A link that points out of the repo keeps its own place, so it is
 * still checked (fail closed). Empty when it does not exist or leaves the repo. Every guard here reads its files
 * through this, so the register triggers, the path lists and the hermetic, rename and seed scans see one form
 * (review PRECHECK-REGISTERS-1 security L2, KS-S62 r2).
 * Fails closed (KS-S62 r3 security L1): when the root or the path cannot be resolved (realpath or a directory read
 * throws), it throws an Error whose message is the problem line `precheck: cannot resolve <raw>: <reason>`, never an
 * empty list, so a volume where realpath fails cannot make every scan pass with nothing checked. canonAll collects it.
 * Only a path that is really absent (ENOENT or ENOTDIR, and no dangling link at that place) is a silent skip, as a
 * deleted file in the change list; any other stat error (EACCES, EPERM, EIO, ELOOP), a dangling link, or a path inside
 * the repo whose spelling on disk cannot be found (an 8.3 short name, another Unicode normal form) throws the line too
 * (KS-S62 r3 fix round 1, security L1 and L2).
 * `realpath`, `stat`, `lstat` and `readdir` are the fs functions, swappable for a test (as e2eFiles.mjs `read`).
 * @param {string} repo
 * @param {string} raw
 * @param {{ realpath?: (p: string) => string, stat?: Function, lstat?: Function, readdir?: Function }} [io]
 * @returns {string[]}
 */
export function canonRels(
  repo,
  raw,
  { realpath = fs.realpathSync.native, stat = fs.statSync, lstat = fs.lstatSync, readdir = fs.readdirSync } = {},
) {
  try {
    const rootLex = path.resolve(repo);
    const root = realpath(rootLex);
    const lexical = path.resolve(root, String(raw));
    if (!presentOnDisk(lexical, stat, lstat)) return [];
    const out = new Set();
    // The own place: against the real root, or the root as given (an absolute argv path in that spelling).
    for (const base of [root, rootLex]) {
      const rel = path.relative(base, lexical);
      if (!staysInside(rel)) continue;
      const fixed = caseOnDisk(root, rel.split(path.sep), readdir);
      // Inside the repo but no spelling on disk: never skipped silently (fail closed).
      if (!fixed) throw Object.assign(new Error('no spelling on disk'), { code: 'ENOCANON' });
      out.add(fixed);
      break;
    }
    // The target of a link, when it is in the repo too.
    const real = path.relative(root, realpath(lexical));
    if (staysInside(real)) out.add(real.split(path.sep).join('/'));
    return [...out];
  } catch (e) {
    throw new Error(`precheck: cannot resolve ${String(raw)}: ${e?.code ?? String(e?.message ?? e).split('\n')[0]}`);
  }
}

const ABSENT = new Set(['ENOENT', 'ENOTDIR']);

/**
 * True when the path exists (its target, through links); false only when it is really absent. Any other stat error,
 * and a link whose target is gone (stat ENOENT but lstat finds the link), throws, so canonRels names it.
 */
function presentOnDisk(full, stat, lstat) {
  try {
    stat(full);
    return true;
  } catch (e) {
    if (!ABSENT.has(e?.code)) throw e;
  }
  try {
    lstat(full);
  } catch (e) {
    if (ABSENT.has(e?.code)) return false;
    throw e;
  }
  throw Object.assign(new Error('dangling link'), { code: 'EDANGLING' });
}

/** True for the problem line canonRels throws. */
const UNRESOLVED = /^precheck: cannot resolve /;

/**
 * canonRels over every argv path, each repo path once, plus one problem line per path that cannot be resolved
 * (fail closed: such a path is never skipped silently).
 * @returns {{ rels: string[], problems: string[] }}
 */
function canonAll(repo, files, io) {
  const rels = new Set();
  const problems = [];
  for (const raw of files) {
    try {
      for (const rel of canonRels(repo, raw, io)) rels.add(rel);
    } catch (e) {
      problems.push(String(e?.message ?? e));
    }
  }
  return { rels: [...rels], problems };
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
export function checkRegisters(files, repo = REPO, io = {}) {
  const { rels, problems } = canonAll(repo, files, io);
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

const KEYS_SRC = `${ORCH_DIR}/lib/queueConfig.js`;
const USAGE_DIR = `${ORCH_DIR}/usage`;
/** The modules that take their own flags off any call: --until-done, and --owner-said with --reading. */
const ANY_CALL_FLAGS = [`${ORCH_DIR}/lib/waitMode.js`, `${ORCH_DIR}/lib/approval/ownerSaid.js`];
/** The plugins that ship with ours, one folder each (`ravenseat machines ...`); a file right in it is an example hook, with no command. */
const PLUGINS_DIR = 'plugin/docs/queue/hooks-examples';

/**
 * DOC-KEY-DRIFT-1: a doc or skill that names a setting key the registry no longer has, or a `ravenseat` flag no usage text
 * has. It reads the whole of DRIFT_DIRS and DRIFT_FILES, not the changed files: removing a setting or flag makes an
 * untouched doc wrong. The usage texts are the .txt files under usage/; many live flags (all of setup and gates,
 * --owner-said) are in none of them, so a flag in the code of the commands, the bundled plugins or ANY_CALL_FLAGS counts too. Anything it cannot read, or a folder with nothing in it, is a problem line (fail closed).
 * @param {string} [repo]
 * @param {Map<string, [number, string]>} [excused] KNOWN_DOC_DRIFT, swappable for a test
 * @returns {string[]}
 */
export function checkDocDrift(repo = REPO, excused = KNOWN_DOC_DRIFT) {
  const root = path.resolve(repo);
  const problems = [];
  const why = (e) => e?.code ?? String(e?.message ?? e).split('\n')[0];
  const full = (rel) => path.join(root, ...rel.split('/'));
  const list = (dir, ext, deep = true) => {
    const out = [];
    const walk = (rel) => {
      let entries;
      try {
        entries = fs.readdirSync(full(rel), { withFileTypes: true });
      } catch (e) {
        problems.push(`doc drift: cannot read ${rel}: ${why(e)}`);
        return;
      }
      for (const e of entries) {
        if (e.isDirectory()) {
          if (deep && e.name !== '__tests__' && e.name !== 'node_modules') walk(`${rel}/${e.name}`);
        } else if (ext.test(e.name)) out.push(`${rel}/${e.name}`);
      }
    };
    const before = problems.length;
    walk(dir);
    if (!out.length && problems.length === before) problems.push(`doc drift: no ${ext.source} file in ${dir}`);
    return out;
  };
  const read = (rel) => {
    try {
      return fs.readFileSync(full(rel), 'utf8');
    } catch (e) {
      problems.push(`doc drift: cannot read ${rel}: ${why(e)}`);
      return '';
    }
  };

  const docs = [...DRIFT_DIRS.flatMap((d) => list(d, /\.md$/)), ...DRIFT_FILES].map((rel) => ({ rel, text: read(rel) }));
  const flags = new Set(list(USAGE_DIR, /\.txt$/).flatMap((rel) => [...usageFlags(read(rel))]));
  // The code only for the flags no usage file has, and only until each is found.
  const open = new Set(docs.flatMap((d) => staleDocFlags(d.text, flags).map((h) => h.flag)));
  if (open.size) {
    const bundled = list(PLUGINS_DIR, /\.mjs$/).filter((rel) => rel.slice(PLUGINS_DIR.length + 1).includes('/'));
    for (const rel of [...ANY_CALL_FLAGS, ...list(ORCH_DIR, /\.mjs$/, false), ...list(`${ORCH_DIR}/cli`, /\.mjs$/), ...bundled]) {
      if (!open.size) break;
      for (const f of usageFlags(read(rel))) if (open.delete(f)) flags.add(f);
    }
  }
  let registry = null;
  try {
    const req = createRequire(path.join(root, 'package.json'));
    const { SETTINGS, INTERNAL } = req(full(SETTINGS_SRC));
    const { RETIRED_SETTINGS } = req(full(KEYS_SRC));
    if (!Array.isArray(SETTINGS) || !SETTINGS.length || !Array.isArray(INTERNAL) || !RETIRED_SETTINGS)
      throw new Error(`no SETTINGS and INTERNAL in ${SETTINGS_SRC}, or no RETIRED_SETTINGS in ${KEYS_SRC}`);
    registry = { rows: SETTINGS, internal: INTERNAL, retired: Object.keys(RETIRED_SETTINGS) };
  } catch (e) {
    problems.push(`doc drift: cannot load the settings registry: ${why(e)}`);
  }

  const before = problems.length;
  for (const { rel, text } of docs) {
    const hits = registry ? staleDocKeys(text, rel, registry) : [];
    for (const h of hits) {
      const allowed = excused.get(`${rel} ${h.key}`)?.[0] ?? 0;
      const found = hits.filter((x) => x.key === h.key).length;
      if (found <= allowed) continue;
      problems.push(
        `doc drift: ${rel}:${h.line} ${h.key}: ${h.retired ? 'a retired setting, named as live' : 'no such setting in the registry'}` +
          (allowed ? ` (${found} mentions, ${allowed} known)` : ''),
      );
    }
    for (const h of staleDocFlags(text, flags)) problems.push(`doc drift: ${rel}:${h.line} ${h.flag}: no usage text has this flag`);
  }
  if (problems.length > before) {
    problems.push(
      '  Fix: say what applies now instead of the old key or flag, or write "`<key>` is a retired setting". A dotted name that is ' +
        'no setting goes in NOT_SETTINGS (scripts/lib/repoGuardScans.mjs), with what it is.',
    );
  }
  return problems;
}

/**
 * LINT-PACK-PROD-1 G3: the budgets of tests/orchestrator/lib/__tests__/skillSize.test.ts and ownInstructionBudget.test.ts
 * (every red quick gate on 0.31 and 0.32 was one of them, after a green precheck). The numbers are the tests' own; a
 * test in scripts/__tests__/precheckInstructionBudget.test.mjs fails when a test's number moves and this one does not.
 * Not here: the writing-style byte count (it needs projectFiles.forMode; the test still runs at receive).
 */
export const INSTRUCTION_BUDGETS = Object.freeze({
  coreSkillBytes: 5500, // skillSize: queue, setup and add-to-queue SKILL.md at most this many bytes
  slimSkillChars: 2000, // skillSize: setup and add-to-queue SKILL.md at most this many characters
  oneDescriptionChars: 400, // skillSize: each skill description at most this many characters
  claudeQueueChars: 6800, // ownInstructionBudget: plugin/CLAUDE.queue.md under this many characters
  skillLines: 500, // each SKILL.md under this many lines
  descriptionChars: 6500, // the skill descriptions together under this many characters
  trackTextChars: 16550, // the common track text (missionText.js from plugin/docs/mission-template.md), largest class
});
const CORE_SKILLS = ['queue', 'setup', 'add-to-queue'];
const SLIM_SKILLS = ['setup', 'add-to-queue'];
const SKILL_MD = /^plugin\/skills\/[^/]+\/SKILL\.md$/;
const TRACK_TEXT_SRC = ['plugin/docs/mission-template.md', `${ORCH_DIR}/missionText.js`];

/** The description in a SKILL.md front matter (a folded or indented value counts with its continuation lines). */
function skillDescription(text) {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';
  return /^description:\s*(.*(?:\n[ \t]+.*)*)/m.exec(front)?.[1] ?? '';
}

/**
 * The instruction budgets (G3) when a file they measure changed: a SKILL.md, plugin/CLAUDE.queue.md, or the mission
 * template and missionText.js. Plain reads and length counts; the track text loads missionText.js from `repo`. A file
 * that cannot be read is a guard message (fail closed).
 * @param {string[]} files
 * @param {string} [repo]
 * @returns {string[]}
 */
export function checkInstructionBudgets(files, repo = REPO, io = {}) {
  const { rels, problems } = canonAll(repo, files, io);
  const B = INSTRUCTION_BUDGETS;
  const root = path.resolve(repo);
  const read = (rel) => {
    try {
      return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
    } catch (e) {
      problems.push(`instruction budget: cannot read ${rel}: ${e?.code ?? String(e?.message ?? e).split('\n')[0]}`);
      return null;
    }
  };
  const lf = (t) => t.replace(/\r\n/g, '\n');
  const fix = (test) => `  Fix: shorten the text, or raise the budget in ${test} with the owner's yes (and in INSTRUCTION_BUDGETS, scripts/precheck-guards.mjs).`;
  const before = problems.length;

  if (rels.some((r) => SKILL_MD.test(r))) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, 'plugin', 'skills'));
    } catch (e) {
      problems.push(`instruction budget: cannot list plugin/skills: ${e?.code ?? e}`);
    }
    let descriptions = 0;
    const long = [];
    for (const d of names) {
      const rel = `plugin/skills/${d}/SKILL.md`;
      if (!fs.existsSync(path.join(root, 'plugin', 'skills', d, 'SKILL.md'))) continue;
      const text = read(rel);
      if (text == null) continue;
      if (CORE_SKILLS.includes(d) && Buffer.byteLength(lf(text)) > B.coreSkillBytes)
        problems.push(`skillSize: ${rel} is ${Buffer.byteLength(lf(text))} bytes, at most ${B.coreSkillBytes}`);
      if (SLIM_SKILLS.includes(d) && lf(text).length > B.slimSkillChars)
        problems.push(`skillSize: ${rel} is ${lf(text).length} characters, at most ${B.slimSkillChars}`);
      const lines = text.split('\n').length;
      if (lines >= B.skillLines) problems.push(`ownInstructionBudget: ${rel} has ${lines} lines, under ${B.skillLines}`);
      const own = skillDescription(lf(text)).length;
      if (own > B.oneDescriptionChars) long.push(`skillSize: the description of ${rel} is ${own} characters, at most ${B.oneDescriptionChars}`);
      descriptions += own;
    }
    if (descriptions >= B.descriptionChars)
      problems.push(`ownInstructionBudget: the skill descriptions are ${descriptions} chars together, under ${B.descriptionChars}`);
    problems.push(...long);
  }
  if (rels.includes('plugin/CLAUDE.queue.md')) {
    const text = read('plugin/CLAUDE.queue.md');
    const n = text == null ? 0 : [...lf(text)].length;
    if (n >= B.claudeQueueChars) problems.push(`ownInstructionBudget: plugin/CLAUDE.queue.md is ${n} chars, under ${B.claudeQueueChars}`);
  }
  if (rels.some((r) => TRACK_TEXT_SRC.includes(r))) {
    const template = read('plugin/docs/mission-template.md');
    if (template != null) {
      try {
        const MT = createRequire(path.join(root, 'package.json'))(path.join(root, ...`${ORCH_DIR}/missionText.js`.split('/')));
        const common = MT.makeQueueCommon(template, '<ROOT>/scratch', { projectName: 'theProject' }, undefined, { tools: MT.toolCatalog({}) });
        const largest = Math.max(...[null, ...MT.CLASSES].map((k) => [...MT.filterClass(common, k)].length));
        if (largest >= B.trackTextChars) problems.push(`ownInstructionBudget: the common track text is ${largest} chars, under ${B.trackTextChars}`);
      } catch (e) {
        problems.push(`instruction budget: cannot build the track text: ${String(e?.message ?? e).split('\n')[0]}`);
      }
    }
  }
  if (problems.length > before) {
    const tests = 'tests/orchestrator/lib/__tests__/skillSize.test.ts or ownInstructionBudget.test.ts';
    problems.push(fix(tests));
  }
  return problems;
}

/**
 * The guard failures for the given repo-relative files (forward slashes). Files that do not exist are skipped.
 * @param {string[]} files
 * @param {string} [repo]
 * @param {{ e2e?: boolean }} [opts] e2e: also run the e2eFiles count ratchet. It counts the whole repo, not the given
 *   files, so the command (every precheck) turns it on; a caller that checks single files in a throw-away repo leaves it off.
 *   The other keys (realpath, stat, lstat, readdir) go to canonRels, for a test.
 * @returns {string[]}
 */
export function checkFiles(files, repo = REPO, { e2e = false, ...io } = {}) {
  const problems = [];
  // e2eFiles: the count ratchet; a missing or broken baseline is a guard message from checkE2eFiles, never a stack trace.
  // GATE-23 path lists need no baseline, so they run (and report) even when a baseline below is unreadable.
  const e2eProblems = [
    ...checkPathLists(files, repo, io),
    ...checkRegisters(files, repo, io),
    ...checkInstructionBudgets(files, repo, io),
    ...(e2e ? checkE2eFiles(repo, files) : []),
  ];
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
  if (!hermeticBase || !seedBase || !renameAllowed) return onceUnresolved([...problems, ...e2eProblems]);
  // canonRels: one form for `..`, absolute and case spellings; a path that leaves the repo is never read.
  const canon = canonAll(repo, files, io);
  problems.push(...canon.problems);
  for (const rel of canon.rels) {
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
  return onceUnresolved([...problems, ...e2eProblems]);
}

/** The problems with each `precheck: cannot resolve` line once (checkPathLists, checkRegisters and checkFiles each name it). */
function onceUnresolved(problems) {
  const seen = new Set();
  return problems.filter((p) => !UNRESOLVED.test(p) || (!seen.has(p) && seen.add(p)));
}

/** test:guards' argument: also check every changed code file (scripts/lib/guardChangedFiles.mjs). */
export const CHANGED_FLAG = '--changed';

/** test:guards' argument: run the store register check whatever changed. */
export const STORE_REGISTER_FLAG = '--store-register';
const STORE_REGISTER_OWN = ['scripts/lib/storeRegisterScan.mjs', 'tests/orchestrator/lib/__tests__/storeRegister.test.ts'];

/**
 * PRECHECK-REGISTER-1: the data folder register against the code (storeRegisterScan.mjs, the code storeRegister.test.ts
 * tests), when an orchestrator file, the scan or its test changed, or with `always`. Always on this repo: the scan loads
 * the register it lies beside. Imported only when it runs; a scan that cannot load or read is a problem line (fail closed).
 * Once per gate run (storeRegisterOnce).
 * @param {string[]} files
 * @param {{ always?: boolean, scan?: () => Promise<{ problems: string[], reused: boolean }>, say?: (line: string) => void }} [opts] scan: for a test
 * @returns {Promise<string[]>}
 */
export async function checkStoreRegister(files, { always = false, scan = async () => (await import('./lib/storeRegisterScan.mjs')).storeRegisterOnce(), say = () => {} } = {}) {
  // A path that cannot be resolved is already a problem of checkFiles.
  if (!always && !canonAll(REPO, files, {}).rels.some((rel) => rel.startsWith(`${ORCH_DIR}/`) || STORE_REGISTER_OWN.includes(rel))) return [];
  let problems;
  try {
    const r = await scan();
    problems = r.problems;
    say(`store register: ${r.reused ? 'green earlier in this gate run, not checked again' : 'checked'}`);
  } catch (e) {
    return [`store register: cannot scan: ${String(e?.message ?? e).split('\n')[0]}`];
  }
  if (!problems.length) return [];
  return [
    ...problems.map((p) => `store register: ${p}`),
    `  Fix: add the file's family with a trust mark to ${ORCH_DIR}/lib/store/families.js, and a track-denied one to PROTECTED in ` +
      'lib/writeGuard.js; a name that is not in the data folder goes in ELSEWHERE (scripts/lib/storeRegisterScan.mjs).',
  ];
}

/** test:guards' argument: run the cases of REGISTER_TESTS (checkRegisterCases). */
export const REGISTER_CASES_FLAG = '--register-cases';

/**
 * TEST-P0-1: the register tests the merge gate runs whatever changed: a new sink write site, a setting, an instruction over
 * budget (TESTRAM-2: skillSize too). The full run and CI run the same files in vitest.
 */
export const REGISTER_TESTS = [
  'tests/orchestrator/lib/__tests__/sinkRegister.test.ts',
  'tests/orchestrator/lib/__tests__/settingsRegistry.test.ts',
  'tests/orchestrator/lib/__tests__/ownInstructionBudget.test.ts',
  'tests/orchestrator/lib/__tests__/skillSize.test.ts',
];

/** Vitest's own expect (the @vitest/expect package) and esbuild, both parts of the vitest installed here; no vitest is started. */
async function registerTools() {
  const from = (req, id) => createRequire(req.resolve(id));
  const vitest = from(createRequire(import.meta.url), 'vitest/package.json');
  const E = await import(pathToFileURL(vitest.resolve('@vitest/expect')).href);
  const chai = await import(pathToFileURL(from(vitest, '@vitest/expect').resolve('chai')).href);
  for (const plugin of [E.JestExtend, E.JestChaiExpect, E.JestAsymmetricMatchers]) chai.use(plugin);
  return { expect: chai.expect, esbuild: from(vitest, 'vite')('esbuild') };
}

/** The cases a test file declares: `api` is what the file gets as 'vitest' (describe, it, it.each, expect and no more). */
function caseCollector(expect) {
  const cases = [];
  const open = [];
  const it = (name, run) => cases.push({ name: [...open, name].join(' > '), run });
  it.each = (rows) => (name, run) => {
    for (const row of rows) {
      const args = Array.isArray(row) ? row : [row];
      // As vitest: the name takes only the values it has a place for.
      it(format(name, ...args.slice(0, name.match(/%[a-z]/g)?.length ?? 0)), () => run(...args));
    }
  };
  const describe = (name, body) => {
    open.push(name);
    if (body() !== undefined) throw new Error(`describe "${name}" gives a value: an async one is not read here`);
    open.pop();
  };
  return { cases, api: { describe, it, expect } };
}

/**
 * Every case of the register test files, run in this process: the files themselves, so a rule in them is a rule here and
 * the two cannot differ. Fails closed: a file that cannot be read or loaded, one without cases, and a call this small
 * runner does not have (it.skip, vi, a hook) are problem lines. The QUEUE_, RAVENSEAT_ and CLAUDE_ variables are taken away
 * meanwhile, as vitest.config.mjs does.
 * @param {string[]} [files]
 * @param {string} [repo]
 * @param {{ say?: (line: string) => void, ran?: (name: string) => void, swap?: (id: string, real: any) => any, env?: Record<string, string | undefined>, problems?: string[], at?: (where: string) => void }} [opts]
 *   problems and at: the list to fill and the file (and case) that starts now, for a caller that must know when this process
 *   is ended in the middle. The rest is for a test: ran gets each case's name, swap gives another module than the real one a test file requires
 * @returns {Promise<string[]>}
 */
export async function checkRegisterCases(files = REGISTER_TESTS, repo = REPO, { say = () => {}, ran = () => {}, swap = (id, real) => real, env = process.env, problems = [], at = () => {} } = {}) {
  const why = (e) => String(e?.message ?? e).split('\n')[0] + (e?.path && !String(e.message).includes(e.path) ? ` (${e.path})` : '');
  const held = Object.entries(env).filter(([k]) => /^(RAVENSEAT|QUEUE|CLAUDE)_/i.test(k));
  for (const [k] of held) delete env[k];
  let count = 0;
  try {
    const { expect, esbuild } = await registerTools();
    for (const file of files) {
      const full = path.join(path.resolve(repo), ...file.split('/'));
      const { cases, api } = caseCollector(expect);
      at(file);
      try {
        const { code } = await esbuild.transform(fs.readFileSync(full, 'utf8'), {
          loader: 'ts',
          format: 'cjs',
          target: 'node20',
          define: { 'import.meta.url': JSON.stringify(pathToFileURL(full).href) },
        });
        const load = createRequire(full);
        const mod = { exports: {} };
        compileFunction(code, ['require', 'module', 'exports', '__dirname', '__filename'], { filename: full })(
          (id) => (id === 'vitest' ? api : swap(id, load(id))), mod, mod.exports, path.dirname(full), full,
        );
        if (!cases.length) throw new Error('it has no cases');
      } catch (e) {
        problems.push(`register tests: cannot run ${file}: ${why(e)}`);
        continue;
      }
      for (const c of cases) {
        count++;
        ran(c.name);
        at(`${file}: ${c.name}`);
        try {
          await c.run();
        } catch (e) {
          problems.push(`register tests: ${file}: ${c.name}: ${why(e)}`);
        }
      }
    }
  } catch (e) {
    problems.push(`register tests: cannot start: ${why(e)}`);
  } finally {
    Object.assign(env, Object.fromEntries(held));
  }
  if (problems.length) problems.push('  Fix: `npx vitest run <the file>` shows the whole difference; the case and its comments say what to change.');
  else say(`register tests: ${count} cases in ${files.length} files green`);
  return problems;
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

const READERS = 4;

/**
 * PRECHECK-COLD-READ-1: reads the files the whole-repo checks need (the test files, the docs and skills, the
 * orchestrator's scripts and usage texts) four at a time and drops the text. The first read of a file in a new worktree is
 * slow on Windows, and one by one the first run took 60 to 110 s; after this the checks read them as fast as in a second
 * run. Node has four file threads, so more readers are no faster (as in vitest.config.mjs, GUARDS-STALL-1). Never a
 * problem line: a file or folder it cannot read is met again, and named, by the check that needs it.
 * @param {string} [repo]
 * @param {{ read?: (file: string) => Promise<unknown> }} [io] for a test
 */
export async function readAhead(repo = REPO, { read = fs.promises.readFile } = {}) {
  const files = [...testPaths(repo), ...DRIFT_FILES];
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(repo, rel), { withFileTypes: true });
    } catch {
      return; // error-ignored: checkDocDrift and the store register scan name a folder they cannot read
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '__tests__') walk(`${rel}/${e.name}`);
      } else if (/\.(md|txt|[cm]?js)$/.test(e.name)) files.push(`${rel}/${e.name}`);
    }
  };
  for (const dir of [...DRIFT_DIRS, ORCH_DIR]) walk(dir);
  await Promise.all(
    Array.from({ length: READERS }, async () => {
      // error-ignored: the check that needs the file reads it again and names it
      for (let f = files.pop(); f; f = files.pop()) await read(path.join(repo, f)).catch(() => null);
    }),
  );
}

const isMain = startedAs(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const files = args.filter((a) => ![STORE_REGISTER_FLAG, REGISTER_CASES_FLAG, CHANGED_FLAG].includes(a));
  await readAhead();
  // INSP-86: status lines wait for a green end. The precheck joins stdout and stderr and keeps the first line as the
  // failure, so a red run prints its problems only.
  const notes = [];
  const problems = [];
  const cases = [];
  let where = '';
  let verdict = false;
  // The register cases run in this process, so a process.exit(0) in a module or a case would end the gate green. Until the
  // verdict every end is red, with what was found so far. writeSync: an exit handler cannot wait for a stream.
  process.on('exit', () => {
    if (verdict) return;
    process.exitCode = 1;
    const ended = `repo guards: the process ended before the verdict${where && `, in ${where}`}`;
    fs.writeSync(2, `${redLines([...problems, ...cases, ended]).join('\n')}\n`);
  });
  if (args.includes(CHANGED_FLAG)) {
    const changed = (await import('./lib/guardChangedFiles.mjs')).changedCodeFiles(REPO);
    problems.push(...changed.problems);
    files.push(...changed.files);
    notes.push(`changed files: ${changed.files.length} code files checked, ${changed.base ? `all since ${changed.base}` : 'only the uncommitted ones: no origin/main or main here'}`);
  }
  problems.push(...checkFiles(files, REPO, { e2e: true }), ...checkDocDrift());
  problems.push(...(await checkStoreRegister(files, { always: args.includes(STORE_REGISTER_FLAG), say: (l) => notes.push(l) })));
  if (args.includes(REGISTER_CASES_FLAG)) await checkRegisterCases(REGISTER_TESTS, REPO, { say: (l) => notes.push(l), problems: cases, at: (w) => (where = w) });
  problems.push(...cases);
  verdict = true;
  if (problems.length) {
    for (const l of redLines(problems)) console.error(l);
    process.exit(1);
  }
  for (const l of notes) console.log(l);
  console.log('repo guards green (hermeticEnv, renameGuard, noRawQueueSeed, gate-23 path lists, settings doc, sink and store registers, instruction budgets, e2eFiles, doc drift)');
}
