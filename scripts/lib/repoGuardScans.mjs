// =============================================================
// repoGuardScans.mjs: the scans of the cheap repo guards, shared by the guard tests and scripts/precheck-guards.mjs.
//
// Why: hermeticEnv, renameGuard and noRawQueueSeed were caught only at receive, each costing a fix round (PRECHECK-GUARDS-1).
// The scans are pure text work (no vitest, no child process), so `ravenseat gates --precheck` can run them on the changed
// files in well under a second. The tests (hermeticEnv.test.ts, renameGuard.test.ts, noRawQueueSeed.test.ts) import from
// here, so the test and the precheck can never disagree. scripts/ does not import the plugin.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

// ---------- hermeticEnv (HE-1): see tests/orchestrator/__tests__/redteam/hermeticEnv.test.ts for the rules ----------

const CALL_NAMES = ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync', 'exec', 'fork'];
// `x.exec(` is nearly always RegExp#exec and `x.fork(` is never child_process here; the others count as member calls too.
const MEMBER_OK = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync']);

/** The source with strings, template text, comments and regex literals blanked to spaces (newlines kept, same length). */
export function blank(src) {
  const out = src.split('');
  const put = (i) => {
    if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ';
  };
  // A stack of open template literals; each holds the brace depth of its current ${...} (-1: in the template text).
  const tpl = [];
  let i = 0;
  let prev = ''; // the last code character that was not white space
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const inTplText = tpl.length > 0 && tpl[tpl.length - 1] === -1;
    if (inTplText) {
      if (c === '\\') {
        put(i);
        put(i + 1);
        i += 2;
        continue;
      }
      if (c === '`') {
        tpl.pop();
        i++;
        prev = '`';
        continue;
      }
      if (c === '$' && src[i + 1] === '{') {
        tpl[tpl.length - 1] = 0;
        i += 2;
        prev = '{';
        continue;
      }
      put(i);
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') put(i++);
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      while (i < stop) put(i++);
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      while (i < n && src[i] !== c && src[i] !== '\n') {
        if (src[i] === '\\') put(i++);
        put(i++);
      }
      i++;
      prev = c;
      continue;
    }
    if (c === '`') {
      tpl.push(-1);
      i++;
      continue;
    }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      // A regex literal: blank to the closing slash, honouring escapes and character classes.
      i++;
      let cls = false;
      while (i < n && src[i] !== '\n') {
        if (src[i] === '\\') {
          put(i++);
          put(i++);
          continue;
        }
        if (src[i] === '[') cls = true;
        else if (src[i] === ']') cls = false;
        else if (src[i] === '/' && !cls) break;
        put(i++);
      }
      i++;
      prev = '/';
      continue;
    }
    if (tpl.length > 0) {
      if (c === '{') tpl[tpl.length - 1]++;
      else if (c === '}') {
        if (tpl[tpl.length - 1] === 0) {
          tpl[tpl.length - 1] = -1;
          i++;
          continue;
        }
        tpl[tpl.length - 1]--;
      }
    }
    if (!/\s/.test(c)) prev = /[\w$]/.test(c) ? 'w' : c;
    i++;
  }
  return out.join('');
}

/** The index of the bracket that closes the one at `open` (in blanked code), or the end of the text. */
function closeOf(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return code.length - 1;
}

/** The env expression of a call (blanked call text), '' for none. Shorthand `{ env }` gives 'env'. */
function envExpr(call) {
  const m = /(^|[{,\s])env\s*(:|,|\})/.exec(call);
  if (!m) return '';
  if (m[2] !== ':') return 'env';
  let depth = 0;
  const from = m.index + m[0].length;
  for (let i = from; i < call.length; i++) {
    const c = call[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return call.slice(from, i).trim();
      depth--;
    } else if (c === ',' && depth === 0) return call.slice(from, i).trim();
  }
  return call.slice(from).trim();
}

/**
 * The hermeticEnv hits in one file's source (only files that use child_process have any).
 * @param {string} src
 * @returns {{ line: number, name: string, why: string }[]}
 */
export function scanHermetic(src) {
  if (!/child_process/.test(src)) return [];
  const code = blank(src);
  const lines = src.split('\n');
  const lineOf = (idx) => code.slice(0, idx).split('\n').length;
  const hits = [];
  const re = new RegExp(`(^|[^\\w$])(${CALL_NAMES.join('|')})\\s*\\(`, 'g');
  let m;
  while ((m = re.exec(code))) {
    const name = m[2];
    const at = m.index + m[1].length;
    const before = code.slice(Math.max(0, at - 20), at);
    if (/function\s+$/.test(before)) continue; // a declaration, not a call
    if (m[1] === '.' && !MEMBER_OK.has(name)) continue;
    const open = code.indexOf('(', at);
    const close = closeOf(code, open);
    const line = lineOf(at);
    const marked = lines.slice(Math.max(0, line - 3), lineOf(close)).some((l) => /hermetic-env:\s*\S/.test(l));
    if (marked) continue;
    const call = code.slice(open, close + 1);
    const expr = envExpr(call);
    let why = '';
    if (!expr) why = 'no env option: inherits process.env';
    else if (/process\.env\b/.test(expr)) why = `env passes process.env through: ${expr.replace(/\s+/g, ' ').slice(0, 60)}`;
    else {
      const id = /^([A-Za-z_$][\w$]*)(\s+as\s+[\w.<>[\]\s|,]+)?$/.exec(expr)?.[1];
      if (id && id !== 'undefined') {
        const decl = new RegExp(`(?:const|let|var)\\s+${id}\\b[^=;]*=([^;]*)`).exec(code);
        const deletes = new RegExp(`delete\\s+${id}\\s*[.[]`).test(code);
        if (decl && /process\.env\b/.test(decl[1]) && !deletes) why = `env variable ${id} copies process.env and drops nothing`;
      }
    }
    if (why) hits.push({ line, name, why });
  }
  return hits;
}

/** The hermeticEnv baseline: hits allowed per file (keys relative to tests/orchestrator). */
export function readHermeticBaseline(repo) {
  const f = path.join(repo, 'tests', 'orchestrator', '__tests__', 'redteam', 'hermeticEnv.baseline.json');
  return JSON.parse(fs.readFileSync(f, 'utf8')).files;
}

// ---------- renameGuard: no raw renameSync outside lib/stateFile.js and a short allow list ----------
// The data (baselines and allow list) lives next to the guard tests, not in scripts/, so lowering an entry is a test-side
// change. A missing or unreadable data file throws: the guard fails closed.

const REDTEAM = ['tests', 'orchestrator', '__tests__', 'redteam'];

/** The rename allow list: file (repo-relative, forward slashes) -> { count, why }. */
export function readRenameAllowed(repo) {
  return JSON.parse(fs.readFileSync(path.join(repo, ...REDTEAM, 'renameAllowed.baseline.json'), 'utf8')).files;
}

// Built from two pieces so this line is not itself a raw rename for the scan (it reads scripts/ too).
export const RENAME_RAW = new RegExp(`\\brename${'Sync'}\\s*\\(`);

/** The 1-based line numbers of raw renames in a source text, comment lines left out. */
export function rawRenameLines(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*')) return;
    if (RENAME_RAW.test(line)) out.push(i + 1);
  });
  return out;
}

// ---------- noRawQueueSeed (SEED-QUEUE-2): no new test writes raw queue JSON ----------

export const QUEUE_SEED_RAW = /writeFileSync\(.*('queue\.json'|\bqueueFile\b|\bqf\b|\bqueuePath\b|\bqPath\b).*JSON\.stringify\(/;

/** The number of lines in a test file that write raw queue JSON. */
export function rawQueueSeedCount(text) {
  return text.split('\n').filter((l) => QUEUE_SEED_RAW.test(l)).length;
}

/** The raw queue seed baseline: lines allowed per file (keys repo-relative, forward slashes). */
export function readQueueSeedBaseline(repo) {
  const f = path.join(repo, ...REDTEAM, 'rawQueueSeed.baseline.json');
  return JSON.parse(fs.readFileSync(f, 'utf8')).files;
}

// ---------- GATE-23 (path lists): a git path list must come from a run with -z or core.quotepath=off ----------
// See tests/guards/gate-23.test.mjs for the why and the tests; the scan and ALLOWED live here so the precheck
// (scripts/precheck-guards.mjs) runs the same check on the changed plugin/scripts files (PRECHECK-GUARDS-QUOTEPATH-1).

/** The folder GATE-23 scans (repo-relative). */
export const PATH_LIST_SCAN = 'plugin/scripts';

/**
 * The git arguments that print a path list, one path per line unless -z is given. KS-S29 (GATE-23 review, gap L1):
 * --numstat, --raw and diff-tree too (no call site today, so a new one is caught). QUOTEPATH-3: --porcelain (status
 * and worktree list) and ls-tree too; the 27 sites found were triaged into ALLOWED (none matches a quoted name
 * against a path rule).
 */
const PATH_LIST = /(['"])(--name-only|--name-status|ls-files|--numstat|--raw|diff-tree|--porcelain(?:=v[12])?|ls-tree)\1/g;
/** Arguments that make the list safe to read: NUL separated, or printed plainly. */
const SAFE_ARGS = /(['"])-z\1|quotepath|QUOTE_OFF|PINNED/;
/** A runner built by a shared helper that adds core.quotepath=off (each checked in the gate-23 self-test). */
const SAFE_FACTORIES = /\b(makeGit|makeRunner)\(/;
/** Runners imported from these modules: name → module file (each definition checked for quotepath in gate-23). */
export const PATH_LIST_IMPORTED = new Map([
  ['git', 'plugin/scripts/orchestrator/cli/context.mjs'],
  ['gitRead', 'plugin/scripts/orchestrator/cli/context.mjs'],
  ['gitLarge', 'plugin/scripts/orchestrator/cli/tracks.mjs'],
]);
/**
 * Calls that hold a path-list word but run no git: a set of read-only git subcommands, for example, or the
 * lib/auditLedger.js fail('unit', 'ls-tree', ...) error helper that only names the check.
 */
const NOT_A_RUN = new Set(['Set', 'fail']);

/**
 * Calls allowed to read a quoted list, as `<repo-relative file> | <callee>(<first 60 characters of the arguments>`,
 * each with the reason. Keep it short: a new entry needs a reason a reviewer accepts.
 */
export const PATH_LIST_ALLOWED = new Map([
  [
    "plugin/scripts/orchestrator/setup.mjs | run(['ls-files', '--error-unmatch', '--', rel])",
    'only the exit code is read (is the file tracked), never the printed list',
  ],
  [
    "plugin/scripts/orchestrator/cli/doctorRepo.mjs | gitRun(['diff', '--name-only', '--diff-filter=U'])",
    'the list is only counted (unresolved files in an unfinished merge), never matched against a path',
  ],
  [
    "plugin/scripts/orchestrator/lib/agentPushBlock.js | gitOut(worktree, ['ls-files', '--', rel.split(path.sep).join('/')]",
    'only "is anything printed" is read (is the hook tracked), never the names',
  ],
  [
    "plugin/scripts/orchestrator/lib/gitSurfaceBaseline.js | GX.gitOut(main, ['-c', 'core.fsmonitor=false', 'ls-files', '--', ...a",
    'only "is anything printed" is read (is the path tracked), never the names',
  ],
  [
    "plugin/scripts/orchestrator/lib/gitShow.js | run(['ls-tree', '--full-tree', '--name-only', String(rev), '--'",
    'only "is the output empty" is read; the runner is injected, the default (defaultRun) adds core.quotepath=off',
  ],
  [
    "plugin/scripts/orchestrator/lib/conflictPredict.js | run(['diff', '--name-only', '--no-renames', fork, tip])",
    'the runner is injected; the real one is makeRunner, which adds core.quotepath=off (checked in gate-23)',
  ],
  [
    "plugin/scripts/orchestrator/lib/conflictPredict.js | run(['diff', '--name-only', '--no-renames', fork, base])",
    'the runner is injected; the real one is makeRunner, which adds core.quotepath=off (checked in gate-23)',
  ],
  [
    "plugin/scripts/orchestrator/lib/conflictPredict.js | run(['diff', '--name-only', '--diff-filter=U'])",
    'the runner is injected; the real one is makeRunner, which adds core.quotepath=off (checked in gate-23)',
  ],
  // QUOTEPATH-3 triage (16.12): git worktree list --porcelain prints the worktree path raw (only a lock or prune
  // reason is C-quoted), so core.quotepath does not apply to the paths these sites read.
  ...[
    'plugin/scripts/orchestrator/cleanup-worktree.mjs | git([\'worktree\', \'list\', \'--porcelain\'], main)',
    "plugin/scripts/orchestrator/cli/testRun.mjs | git(['worktree', 'list', '--porcelain'])",
    "plugin/scripts/orchestrator/lib/allowlistSecrets.js | execFileSync('git', ['-C', mainTree, 'worktree', 'list', '--porcelain'],",
    "plugin/scripts/orchestrator/lib/gateClean.js | runGit(['-C', gitCwd, 'worktree', 'list', '--porcelain'], { cwd: g",
    "plugin/scripts/orchestrator/lib/gitSurfaceBaseline.js | GX.gitOut(cwd, ['worktree', 'list', '--porcelain'])",
    "plugin/scripts/orchestrator/prepare-track.mjs | git('worktree', 'list', '--porcelain')",
    "plugin/scripts/orchestrator/queue-takeover.mjs | git(['worktree', 'list', '--porcelain'])",
  ].map((k) => [k, 'worktree list --porcelain prints worktree paths raw; core.quotepath does not quote them']),
  // git status --porcelain where only "is anything printed" (clean or dirty) or the line count is read.
  ...[
    "plugin/scripts/orchestrator/cleanup-worktree.mjs | git(['-C', filePath, 'status', '--porcelain', '--', '.'], main)",
    "plugin/scripts/orchestrator/cli/audit.mjs | git(root, ['status', '--porcelain', '--untracked-files=no', '--",
    "plugin/scripts/orchestrator/cli/baseHealth.mjs | spawnSync('git', ['-C', GIT_ROOT, 'status', '--porcelain', '--untrack",
    "plugin/scripts/orchestrator/cli/merge/evidence.mjs | spawnSync('git', ['-C', cwd, 'status', '--porcelain', '--untracked-fi",
    "plugin/scripts/orchestrator/cli/merge/receiveChecks.mjs | g(['status', '--porcelain', '--untracked-files=no'])",
    "plugin/scripts/orchestrator/gates.mjs | run('status', '--porcelain', '--untracked-files=no')",
    "plugin/scripts/orchestrator/lib/wiringApply.js | git(['status', '--porcelain', '--', ...files], { cwd: c.root })",
    "plugin/scripts/orchestrator/prepare-track.mjs | git('status', '--porcelain', '--untracked-files=no')",
    "plugin/scripts/orchestrator/queue-takeover.mjs | git(['status', '--porcelain'], wtPath)",
  ].map((k) => [k, 'git status is only read as clean or dirty (or counted), never matched against a path']),
  [
    "plugin/scripts/orchestrator/cleanup-worktree.mjs | git(['-C', w.path, 'status', '--porcelain'], main)",
    'names are only compared with IGNORE_UNTRACKED (ASCII names); a quoted name counts as dirty, so the worktree is kept',
  ],
  [
    "plugin/scripts/orchestrator/lib/tidy.js | (['status', '--porcelain'])",
    'names are only compared with IGNORE_UNTRACKED (ASCII names); a quoted name counts as dirty, so the worktree is kept',
  ],
  [
    "plugin/scripts/orchestrator/prepush.mjs | git(['status', '--porcelain', '--untracked-files=all'])",
    'dirtyPaths keeps every tracked change and matches only the ASCII first folder or root config name; a quoted ' +
      'name under an ASCII folder still counts as dirty (fail closed); the names are shown, never used as a rule',
  ],
  [
    "plugin/scripts/orchestrator/setup.mjs | spawnSync('git', ['-C', target, 'status', '--porcelain'], { encoding:",
    'the uncommitted paths are counted and shown in a note only; a quoted name is shown quoted, no rule matches it',
  ],
]);

/** Index of the unmatched `(` before `at`, or -1. Strings are not parsed: good enough for argument lists. */
function openParen(text, at) {
  let depth = 0;
  for (let i = at; i >= 0; i--) {
    const c = text[i];
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0 && c === '(') return i;
      if (depth > 0) depth--;
    }
  }
  return -1;
}
/** Index just after the `)` that closes the `(` at `open`. */
function closeParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The definition text from `start` to its end: the body of a function, or a const up to its `;`. */
function definitionBody(text, start) {
  let depth = 0;
  let entered = false;
  let content = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') {
      if (c === '{' && depth === 0) entered = true;
      depth++;
    } else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && c === '=' && text[i + 1] === '>') entered = true;
    if (depth === 0 && c === ';') return text.slice(start, i + 1);
    if (depth === 0 && entered && c === '}') return text.slice(start, i + 1);
    if (entered && !/\s|>|=/.test(c)) content = true;
    if (depth === 0 && entered && content && c === '\n') return text.slice(start, i);
    if (depth < 0) return text.slice(start, i);
  }
  return text.slice(start);
}
/**
 * The text of the local runner definition `name` (function or const) in scope at `at`: the nearest one before it,
 * else the first one in the file; null when there is none.
 */
const DEFS = new Map(); // text → name → definition starts (the scan asks the same names many times)
export function localDefinition(text, name, at = Infinity) {
  let byName = DEFS.get(text);
  if (!byName) DEFS.set(text, (byName = new Map()));
  let all = byName.get(name);
  if (!all) {
    const re = new RegExp(`(?:function\\s+${escapeRe(name)}\\s*\\(|(?:const|let)\\s+${escapeRe(name)}\\s*=)`, 'g');
    byName.set(name, (all = [...text.matchAll(re)].map((m) => ({ index: m.index }))));
  }
  if (!all.length) return null;
  const before = all.filter((m) => m.index < at);
  return definitionBody(text, (before.length ? before[before.length - 1] : all[0]).index);
}
/**
 * Is a runner definition safe: it adds -z or quotepath itself, comes from a safe factory, or calls another runner
 * (local, or imported from PATH_LIST_IMPORTED) that is safe, one level deep.
 */
export function definitionSafe(def, text = '', readModule = () => '', depth = 0) {
  if (def == null) return false;
  if (SAFE_ARGS.test(def) || SAFE_FACTORIES.test(def)) return true;
  if (depth >= 2) return false;
  const start = text.indexOf(def);
  for (const [, called] of def.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const local = localDefinition(text, called, start < 0 ? Infinity : start);
    if (local != null && local !== def && definitionSafe(local, text, readModule, depth + 1)) return true;
    if (local == null && PATH_LIST_IMPORTED.has(called) && definitionSafe(localDefinition(readModule(PATH_LIST_IMPORTED.get(called)), called))) return true;
  }
  return false;
}

/**
 * The unsafe path-list calls in one file's text: [{ line, callee, key }]. `file` is repo-relative (for imports and
 * the ALLOWED key). `readModule(rel)` gives another module's text (for an imported runner).
 */
export function scanPathLists(text, file, readModule = () => '') {
  const out = [];
  const seen = new Set();
  for (const m of text.matchAll(PATH_LIST)) {
    const open = openParen(text, m.index);
    if (open < 0) continue;
    if (seen.has(open)) continue;
    seen.add(open);
    const args = text.slice(open, closeParen(text, open));
    const callee = (/([A-Za-z_$][\w$.]*)\s*$/.exec(text.slice(Math.max(0, open - 80), open)) ?? [])[1] ?? '';
    const name = callee.split('.').pop();
    if (NOT_A_RUN.has(name)) continue;
    if (SAFE_ARGS.test(args)) continue;
    if (name !== 'spawnSync' && name !== 'execFileSync' && name !== 'spawn' && name !== 'execFile') {
      const local = localDefinition(text, name, open);
      if (local != null) {
        if (definitionSafe(local, text, readModule)) continue;
      } else if (PATH_LIST_IMPORTED.has(name) && definitionSafe(localDefinition(readModule(PATH_LIST_IMPORTED.get(name)), name))) continue;
    }
    const line = text.slice(0, m.index).split('\n').length;
    const key = `${file} | ${callee}${args.replace(/\s+/g, ' ').slice(0, 60)}`;
    out.push({ line, callee, key });
  }
  return out;
}

// ---------- registers with no import edge (INSP-66, INSP-68; PRECHECK-REGISTERS-1) ----------
// settingsRegistry.test.ts (a registry key with no configuration.md row) and sinkRegister.test.ts (a module that writes
// files and reads agent text with no lib/sinkRegister.js row) read a doc table or the whole tree, so no import edge
// brings them into a track's targeted run. These are the scans pinned in tests/guards/insp-66.test.mjs and
// insp-68.test.mjs, pure over text and the registers' own data (no second list); the precheck runs them on changed files.

/** The settings doc whose tables must name every registry key. */
export const SETTINGS_DOC = 'plugin/docs/queue/configuration.md';
/** The orchestrator source root; sink register rows are relative to it. */
export const ORCH_DIR = 'plugin/scripts/orchestrator';
/** Folders under ORCH_DIR the sink register test does not walk. */
export const SINK_SKIP_DIRS = Object.freeze(['__tests__', 'node_modules', 'vendor', 'review-packs', 'checks-catalog']);

/** The keys named in the first cell of a doc table row (`| \`key\` ... |`), the way settingsRegistry.test.ts reads them. */
export function docKeys(text) {
  const keys = new Set();
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    if (!line.startsWith('| `')) continue;
    const first = line.split(/(?<!\\)\|/)[1] ?? '';
    for (const m of first.matchAll(/`([^`]+)`/g)) keys.add(m[1]);
  }
  return keys;
}

/**
 * The registry keys with no row in the doc, each as one line that names the fix. Pure.
 * @param {string} docText the text of SETTINGS_DOC
 * @param {{ key: string }[]} rows the registry rows (settingsRegistry.SETTINGS)
 * @returns {string[]}
 */
export function missingDocRows(docText, rows) {
  const have = docKeys(docText);
  return rows.filter((r) => !have.has(r.key)).map((r) => `${r.key}: no row in ${SETTINGS_DOC}`);
}

// ---------- docs that name a setting key or flag that is gone (DOC-KEY-DRIFT-1) ----------
// The reverse of missingDocRows. settingsRegistry.test.ts already fails on a table key of SETTINGS_DOC with no registry
// row; these scans cover the prose of every doc and skill, and the flags. Known gaps, left to a reviewer: a shortened key
// (`.allSlotsCpuPct`), a nested JSON example, a flag outside a `ravenseat` command, and a flag that another command has.

/** The folders and the file the doc drift check reads. */
export const DRIFT_DIRS = Object.freeze(['plugin/docs', 'plugin/skills']);
export const DRIFT_FILES = Object.freeze(['plugin/CLAUDE.queue.md']);

const STALE = 'names a retired setting as live; a doc fix is proposed (DOC-KEY-DRIFT-1)';
const NO_ROW = 'lib/waitMode.js reads it from the config, but it has no registry row (DOC-KEY-DRIFT-1)';

/** Dotted names that share their first word with a setting but are something else. */
export const NOT_SETTINGS = new Map([
  ['permissions.allow', "a key of Claude Code's own settings.json"],
  ['worktree.baseRef', "a key of Claude Code's own settings.json"],
  ['worktree.created', 'a hook event (docs/queue/user-hooks.md)'],
  ['queue.idle', 'a hook event (docs/queue/user-hooks.md)'],
  ['focus.finished_at', 'a field in queue.json'],
  ['cost.phases', 'a field of a task'],
  ['cost.usd', 'a field of a task'],
  ['cost.total_cost_usd', 'a field of the status line input'],
  ['protectedPaths.remove', 'the object form of the protectedPaths setting'],
  ['wait.hardSec', 'a value lib/waitMode.js works out itself, not read from the config'],
]);

/**
 * Drift in docs that DOC-KEY-DRIFT-1 did not own: `<file> <key>` → [mentions, reason]. More mentions than listed is a
 * fault. Fewer is fine, so a doc fix can land alone; drop the entry then.
 */
export const KNOWN_DOC_DRIFT = new Map([
  ['plugin/docs/catalog.md zones.detect', [1, STALE]],
  ['plugin/docs/catalog.md mission.riskFirst', [1, STALE]],
  ['plugin/docs/catalog.md scopeNotes.dependencies', [1, STALE]],
  ['plugin/docs/checks.md client.canary', [2, STALE]],
  ['plugin/docs/checks.md catalog.stackFacts', [1, STALE]],
  ['plugin/docs/cli-parity.md board.mascot', [1, STALE]],
  ['plugin/docs/orchestration.md triage.minAgeDays', [1, STALE]],
  ['plugin/docs/orchestration.md wait.blockSec', [1, STALE]],
  ['plugin/docs/orchestration.md baseGate.tailLines', [1, STALE]],
  ['plugin/docs/orchestration.md doneCheck.tailLines', [1, STALE]],
  ['plugin/docs/plan-register.md shape.nudge', [1, STALE]],
  ['plugin/docs/plan-register.md plans.postCheck', [1, STALE]],
  ['plugin/docs/queue/done-command.md doneCheck.tailLines', [1, STALE]],
  ['plugin/docs/queue/done-command.md gates.brokenVerdict', [1, STALE]],
  ['plugin/docs/queue/limits-and-safety.md wait.blockSec', [4, STALE]],
  ['plugin/docs/queue/limits-and-safety.md gates.brokenVerdict', [1, STALE]],
  ['plugin/docs/queue/plan-quality.md mission.riskFirst', [1, STALE]],
  ['plugin/docs/queue/plan-quality.md planChecks.maxTaskMin', [1, STALE]],
  ['plugin/docs/queue/plan-quality.md planChecks.criteriaClasses', [1, STALE]],
  ['plugin/docs/queue/plan-quality.md mergeDanger.show', [1, STALE]],
  ['plugin/docs/queue/tasks.md shape.nudge', [1, STALE]],
  ['plugin/docs/queue/tasks.md client.waitingLine', [1, STALE]],
  ['plugin/docs/queue/tasks.md issues.refsTrailer', [1, STALE]],
  ['plugin/docs/queue/configuration.md planChecks.addChecks', [1, 'no code reads it; a doc fix is proposed (DOC-KEY-DRIFT-1)']],
  ['plugin/docs/orchestration.md wait.cacheTtlSec', [1, NO_ROW]],
  ['plugin/docs/queue/limits-and-safety.md wait.cacheTtlSec', [2, NO_ROW]],
  ['plugin/docs/queue/limits-and-safety.md wait.stallSec', [1, NO_ROW]],
]);

const FILE_PART = /\.(?:[cm]?js|json|jsonl|md|css|lock|txt|ts|prev)(?:\.|$)/;
const DOTTED = /(?<![\w./-])[A-Za-z]\w*(?:\.\w+)+(?![\w-])/g;
/** What follows a key that the text itself calls gone. */
const SAID_GONE = /^`?\s+(?:is|was)\s+(?:a\s+retired\s+setting|retired|no\s+longer\s+a\s+setting|no\s+setting\s+any\s+more)\b/;
const GONE_LIST = /^Settings that are gone\b/m;
const FLAG = /(?<![\w-])--[a-z][a-z0-9-]*/g;
const OWN_COMMAND = /^(?:ravenseat|node\s+\S*queue\.mjs)\s/;

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

/**
 * The code in a markdown text: [{ code, index }], one per inline span (which may wrap, but not over a blank line) and one
 * per line of a fenced block.
 */
function codeParts(text) {
  const out = [];
  let prose = '';
  let fence = null;
  let at = 0;
  for (const line of text.split('\n')) {
    const mark = /^\s*(?:>\s*)?(`{3,}|~{3,})/.exec(line)?.[1];
    let blank = false;
    if (fence) {
      blank = true;
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      else out.push({ code: line.trimStart(), index: at + line.length - line.trimStart().length });
    } else if (mark) {
      blank = true;
      fence = mark;
    }
    prose += `${blank ? ' '.repeat(line.length) : line}\n`;
    at += line.length + 1;
  }
  for (const m of prose.matchAll(/(`+)((?:(?!\n[ \t]*\n)[^`])+)\1/g)) out.push({ code: m[2], index: m.index + m[1].length });
  return out;
}

/**
 * The setting keys a doc presents as live although the registry has no such row: [{ key, line, retired }]. A retired key
 * counts wherever it stands, except in the "Settings that are gone" paragraph of SETTINGS_DOC and where the text calls it
 * retired. Any other key counts when it is code and starts with the first word of a real setting. Pure.
 * @param {string} text
 * @param {string} file repo-relative
 * @param {{ rows: { key: string, type?: string }[], internal?: string[], retired: string[] }} registry
 */
export function staleDocKeys(text, file, { rows, internal = [], retired }) {
  const t = String(text).replace(/\r\n/g, '\n');
  const gone = new Set(retired);
  const live = new Set(rows.map((r) => r.key));
  const parents = [...rows.filter((r) => r.type === 'object').map((r) => r.key), ...internal];
  const heads = new Set([...live, ...internal, ...gone].map((k) => k.split('.')[0]));
  const isLive = (k) =>
    live.has(k) || live.has(`features.${k}`) || internal.includes(k) || parents.some((p) => k.startsWith(`${p}.`)) || [...live].some((r) => r.startsWith(`${k}.`));

  let from = -1;
  let to = -1;
  if (file === SETTINGS_DOC) {
    from = t.search(GONE_LIST);
    to = from < 0 ? -1 : t.indexOf('\n\n', from);
    if (from >= 0 && to < 0) to = t.length;
  }
  const out = [];
  for (const m of t.matchAll(DOTTED)) {
    if (!gone.has(m[0]) || (m.index >= from && m.index < to)) continue;
    if (SAID_GONE.test(t.slice(m.index + m[0].length, m.index + m[0].length + 80))) continue;
    out.push({ key: m[0], line: lineAt(t, m.index), retired: true });
  }
  for (const { code, index } of codeParts(t)) {
    const key = /^[A-Za-z]\w*(?:\.\w+)+(?=$|[:=\s])/.exec(code)?.[0];
    if (!key || gone.has(key) || !heads.has(key.split('.')[0]) || FILE_PART.test(key) || NOT_SETTINGS.has(key) || isLive(key)) continue;
    if (SAID_GONE.test(t.slice(index + key.length, index + key.length + 80))) continue;
    out.push({ key, line: lineAt(t, index), retired: false });
  }
  return out.sort((a, b) => a.line - b.line);
}

/** The flags a usage text or a command's source names. Whole comment lines do not count: they may tell of a removed flag. */
export function usageFlags(text) {
  const code = String(text).split('\n').filter((l) => !/^\s*(?:\/\/|\/?\*)/.test(l)).join('\n');
  return new Set(code.match(FLAG) ?? []);
}

/**
 * The flags of `ravenseat` commands in a doc that are not in `known`: [{ flag, line }]. Only a code span or fenced line
 * that starts with our command is read, up to a ` -- `, pipe, `&&`, `;` or comment, so another tool's flag gives no row. Pure.
 */
export function staleDocFlags(text, known) {
  const t = String(text).replace(/\r\n/g, '\n');
  const out = [];
  for (const { code, index } of codeParts(t)) {
    const lead = /^\$\s+/.exec(code)?.[0].length ?? 0;
    if (!OWN_COMMAND.test(code.slice(lead))) continue;
    const own = code.split(/\s(?:--|\||\|\||&&|#)\s|;\s/)[0];
    for (const m of own.matchAll(FLAG)) if (!known.has(m[0])) out.push({ flag: m[0], line: lineAt(t, index + m.index) });
  }
  return out.sort((a, b) => a.line - b.line);
}

/**
 * The modules that write files and read agent text but have no sink register row. Pure.
 * @param {{ file: string, text: string }[]} modules file is relative to ORCH_DIR (forward slashes)
 * @param {{ WRITES: RegExp, AGENT_TEXT: RegExp, SINKS: { file: string }[] }} register lib/sinkRegister.js
 * @returns {string[]}
 */
export function unlistedSinks(modules, register) {
  const listed = new Set(register.SINKS.map((s) => s.file));
  return modules
    .filter(({ file, text }) => register.WRITES.test(text) && register.AGENT_TEXT.test(text) && !listed.has(file) && file !== 'lib/sinkRegister.js')
    .map(({ file }) => `${file}: writes files and reads agent text, but has no row in lib/sinkRegister.js`);
}
