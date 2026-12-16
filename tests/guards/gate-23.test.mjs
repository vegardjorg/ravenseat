// Gate GATE-23 (path lists): a git path list (--name-only, --name-status, ls-files) read line by line must come
// from a git run with -z or core.quotepath=off, because with git's default quotepath a path with a non-ASCII letter
// (or a quote, a backslash, a tab) comes back C-quoted ("\"src/\\303\\270.js\""), and no owned_files, protected path
// or queue data rule ever matches that name: a guard or a merge check then passes or blocks the wrong file.
// Seen in BATCH-S22: plugin/scripts/orchestrator/hook-push-guard.mjs:475 (the push guard's git log --name-only, fixed
// in HF-6 with -c core.quotepath=off); the same class was open at many cli/ and lib/ sites (triage 16.12).
//
// How: every call in plugin/scripts whose argument list names --name-only, --name-status or ls-files is found by its
// enclosing call. The call is safe when its own arguments carry -z or quotepath, or when the runner it calls is
// defined in the same file with core.quotepath off (or is lib/queueGit.js makeGit / lib/conflictPredict.js
// makeRunner), or is imported from context.mjs (git, gitRead) or tracks.mjs (gitLarge), whose definitions are checked
// for quotepath here too. Anything else must be in ALLOWED below with a reason.
// Pure: reads source text, no process, no git, well under a second.
//
// Run: node --test tests/guards/gate-23.test.mjs
// GATE23_ROOT points the gate at another copy of the repo (only for a red-first run on the code before a fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE23_ROOT ? path.resolve(process.env.GATE23_ROOT) : REPO;
if (process.env.GATE23_ROOT) console.error(`gate-23: GATE23_ROOT is set, testing ${ROOT} instead of this tree`);
const SCAN = 'plugin/scripts';

/**
 * The git arguments that print a path list, one path per line unless -z is given. KS-S29 (GATE-23 review, gap L1):
 * --numstat, --raw and diff-tree too (no call site today, so a new one is caught). QUOTEPATH-3: --porcelain (status
 * and worktree list) and ls-tree too; the 27 sites found were triaged into ALLOWED (none matches a quoted name
 * against a path rule).
 */
const PATH_LIST = /(['"])(--name-only|--name-status|ls-files|--numstat|--raw|diff-tree|--porcelain(?:=v[12])?|ls-tree)\1/g;
/** Arguments that make the list safe to read: NUL separated, or printed plainly. */
const SAFE_ARGS = /(['"])-z\1|quotepath|QUOTE_OFF|PINNED/;
/** A runner built by a shared helper that adds core.quotepath=off (each checked in the self-test below). */
const SAFE_FACTORIES = /\b(makeGit|makeRunner)\(/;
/** Runners imported from these modules: name → module file (each definition checked for quotepath below). */
const IMPORTED = new Map([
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
const ALLOWED = new Map([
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
    'the runner is injected; the real one is makeRunner, which adds core.quotepath=off (checked in the test above)',
  ],
  [
    "plugin/scripts/orchestrator/lib/conflictPredict.js | run(['diff', '--name-only', '--no-renames', fork, base])",
    'the runner is injected; the real one is makeRunner, which adds core.quotepath=off (checked in the test above)',
  ],
  [
    "plugin/scripts/orchestrator/lib/conflictPredict.js | run(['diff', '--name-only', '--diff-filter=U'])",
    'the runner is injected; the real one is makeRunner, which adds core.quotepath=off (checked in the test above)',
  ],
  // Open: real instances of the class, fixed by the follow-up task QUOTEPATH-2 (which removes these entries).
  [
    "plugin/scripts/orchestrator/gates.mjs | git('diff', '--name-only', '--relative', '--diff-filter=d', for",
    'open: QUOTEPATH-2 (the precheck file list; git() at gates.mjs has no quotepath)',
  ],
  [
    "plugin/scripts/orchestrator/gates.mjs | git('ls-files', '--others', '--exclude-standard')",
    'open: QUOTEPATH-2 (the precheck untracked file list)',
  ],
  [
    "plugin/scripts/orchestrator/lib/contextPack.js | gitSync(['ls-files', '--', ...testNamePatterns(stems)], left)",
    'open: QUOTEPATH-2 (the context pack test file list; a map for the agent, no guard decision)',
  ],
  [
    "plugin/scripts/orchestrator/lib/contextPack.js | gitSync( ['log', '-n', '5', '--format=%x1e%h %ad %s', '--date=short",
    'open: QUOTEPATH-2 (the context pack last-commit list; a map for the agent, no guard decision)',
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
    "plugin/scripts/orchestrator/gates.mjs | git('status', '--porcelain', '--untracked-files=normal')",
    '--delta compares the whole status text before and after the run; a quoted name is the same text both times',
  ],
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
function localDefinition(text, name, at = Infinity) {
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
 * (local, or imported from IMPORTED) that is safe, one level deep.
 */
function definitionSafe(def, text = '', readModule = () => '', depth = 0) {
  if (def == null) return false;
  if (SAFE_ARGS.test(def) || SAFE_FACTORIES.test(def)) return true;
  if (depth >= 2) return false;
  const start = text.indexOf(def);
  for (const [, called] of def.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const local = localDefinition(text, called, start < 0 ? Infinity : start);
    if (local != null && local !== def && definitionSafe(local, text, readModule, depth + 1)) return true;
    if (local == null && IMPORTED.has(called) && definitionSafe(localDefinition(readModule(IMPORTED.get(called)), called))) return true;
  }
  return false;
}

/**
 * The unsafe path-list calls in one file's text: [{ line, callee, key }]. `file` is repo-relative (for imports and
 * the ALLOWED key). `readModule(rel)` gives another module's text (for an imported runner).
 */
export function scanText(text, file, readModule = () => '') {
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
      } else if (IMPORTED.has(name) && definitionSafe(localDefinition(readModule(IMPORTED.get(name)), name))) continue;
    }
    const line = text.slice(0, m.index).split('\n').length;
    const key = `${file} | ${callee}${args.replace(/\s+/g, ' ').slice(0, 60)}`;
    out.push({ line, callee, key });
  }
  return out;
}

function sourceFiles(dir) {
  const found = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p);
      } else if (/\.(m?js|cjs)$/.test(e.name)) found.push(p);
    }
  };
  walk(dir);
  return found;
}
const readRel = (rel) => {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
  } catch {
    return ''; // error-ignored: a module that is missing gives no definition, so its runner counts as unsafe
  }
};

// The pre-HF-6 push guard form (hook-push-guard.mjs:473 before the fix): the original finding, kept as a fixture.
const PRE_HF6 = `
    const r = spawnSync('git', ['-C', cwd, 'log', '--format=', '--name-only', '--diff-filter=ACMR', range, '--'], {
      encoding: 'utf8',
    });
    const files = [...new Set(String(r.stdout ?? '').split(/\\r?\\n/).filter(Boolean))];
`;

test('red fixture: the pre-HF-6 push guard path list is flagged, the fixed form is not', () => {
  const red = scanText(PRE_HF6, 'fixture/hook-push-guard.mjs');
  assert.equal(red.length, 1, 'the unquoted git log --name-only must be flagged');
  assert.equal(red[0].callee, 'spawnSync');
  const fixed = PRE_HF6.replace("['-C', cwd, 'log'", "['-C', cwd, '-c', 'core.quotepath=off', 'log'");
  assert.deepEqual(scanText(fixed, 'fixture/hook-push-guard.mjs'), []);
  assert.deepEqual(scanText(PRE_HF6.replace("range, '--']", "range, '-z', '--']"), 'f.mjs'), [], '-z is safe too');
  for (const form of ['--numstat', '--raw']) assert.equal(scanText(PRE_HF6.replace("'--name-only'", `'${form}'`), 'f.mjs').length, 1, `${form} prints paths too`);
  assert.equal(scanText("spawnSync('git', ['diff-tree', '-r', sha]);", 'f.mjs').length, 1, 'diff-tree prints paths too');
  for (const args of ["'status', '--porcelain'", "'status', '--porcelain=v1'", "'worktree', 'list', '--porcelain'", "'ls-tree', '-r', 'HEAD'"]) {
    assert.equal(scanText(`spawnSync('git', [${args}]);`, 'f.mjs').length, 1, `${args} prints paths too`);
    assert.deepEqual(scanText(`spawnSync('git', ['-c', 'core.quotepath=off', ${args}]);`, 'f.mjs'), [], `${args} with quotepath off is safe`);
  }
  assert.deepEqual(scanText("spawnSync('git', ['ls-tree', '-r', '-z', 'HEAD']);", 'f.mjs'), [], 'ls-tree -z is safe');
  assert.deepEqual(scanText("throw fail('unit', 'ls-tree', 'has a quoted path');", 'f.mjs'), [], 'an error helper runs no git');
});

test('runners: a local wrapper without quotepath is flagged, with it or from a safe factory it is not', () => {
  const bare = "function git(a) { return execFileSync('git', a); }\nconst x = git(['diff', '--name-only', 'a...b']);\n";
  assert.equal(scanText(bare, 'f.mjs').length, 1);
  const off = bare.replace("execFileSync('git', a)", "execFileSync('git', ['-c', 'core.quotepath=off', ...a])");
  assert.deepEqual(scanText(off, 'f.mjs'), []);
  assert.deepEqual(scanText("const run = CP.makeRunner(ROOT);\nrun(['diff', '--name-only']);\n", 'f.mjs'), []);
  assert.deepEqual(scanText("const READ = new Set(['log', 'ls-files']);\n", 'f.mjs'), []);
  const imported = "import { git } from './context.mjs';\ngit(['diff', '--name-only', r]);\n";
  assert.deepEqual(scanText(imported, 'f.mjs', () => "export function git(args) { return run(['-c', 'core.quotepath=off', ...args]); }"), []);
  assert.equal(scanText(imported, 'f.mjs', () => 'export function git(args) { return run(args); }').length, 1);
});

test('the shared runners the scan trusts really add core.quotepath=off', () => {
  for (const [name, rel] of IMPORTED) assert.ok(definitionSafe(localDefinition(readRel(rel), name)), `${rel} ${name} lost core.quotepath=off`);
  assert.match(localDefinition(readRel('plugin/scripts/orchestrator/lib/queueGit.js'), 'makeGit') ?? '', /quotepath=off/);
  assert.match(readRel('plugin/scripts/orchestrator/lib/conflictPredict.js'), /function makeRunner[\s\S]{0,400}quotepath=off/);
});

test('every path list read in plugin/scripts is NUL separated or unquoted (or allowed with a reason)', () => {
  const bad = [];
  const used = new Set();
  for (const file of sourceFiles(SCAN)) {
    for (const f of scanText(readRel(file), file, readRel)) {
      if (ALLOWED.has(f.key)) used.add(f.key);
      else bad.push(`${file}:${f.line} ${f.key.split(' | ')[1]}`);
    }
  }
  assert.deepEqual(
    bad,
    [],
    'a git path list without -z or core.quotepath=off gives C-quoted names (non-ASCII, quotes) that no path rule ' +
      'matches; add -c core.quotepath=off (or -z) to the call or its runner, or add an ALLOWED entry with a reason',
  );
  const stale = [...ALLOWED.keys()].filter((k) => !used.has(k));
  assert.deepEqual(stale, [], 'ALLOWED entries that no longer match a call: remove them');
});
