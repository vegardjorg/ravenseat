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
    "plugin/scripts/orchestrator/lib/tidy.js | (['worktree', 'list', '--porcelain'])",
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
