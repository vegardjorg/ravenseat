// Gate GATE-2: a queue command the permission rules treat as read-only (permissionRules.js QUEUE_READ, auto-allowed as
// `ravenseat <cmd> *`) must not take a flag its usage does not name, and Ravenseat must not start itself with a
// read-only command plus such a hidden flag. That is how a write step slips past the read-only allow: a merge run under
// a command everyone may run unasked.
// Seen in AUTO-BATCH (plugin/scripts/orchestrator/cli/pulseCheck.mjs:106, before f47cf3e5): pulse-check took a hidden
// `--auto-batch-run <ids>` in its WITH_VALUE table (not in USE), and autoBatchStep spawned
// `ravenseat.mjs pulse-check --auto-batch-run <ids>`, which merged tasks. The fix moved the run under `merge`.
//
// Two static checks over the source text (no network, no git, well under a second), and the same usage parity for takeover
// and projects, which have no usage string in cli/:
//   1. usage parity: a cli module whose usage names a read-only command declares no flag (WITH_VALUE / FLAGS table)
//      and tests for none in code (`args.includes('--x')`, `a === '--x'`, `case '--x':` ...) that its usage leaves out;
//   2. self-spawn: no argument list starts ravenseat.mjs or queue.mjs (a literal path or a name such as QUEUE_PATH) with
//      a read-only command word and a flag that the command's usage (the cli USE string, else its queue.mjs header
//      line) leaves out.
// Still out of reach of a text check: a flag built at run time (`'--' + name`) or a spawn whose arguments come from a
// variable; the reviewers check those.
// A minimal reproduction of both shapes is kept below as fixtures, so the check is shown red on every run.
// Exceptions only in EXCEPTIONS, one reason each.
//
// Run: node --test tests/guards/readOnlyHiddenWrite.test.mjs
// GATE2_ROOT points the scan at another copy of plugin/scripts' parent, only for the red-first run on the code before
// the fix (for example a `git archive f47cf3e5^ plugin/scripts` export).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE2_ROOT ? path.resolve(process.env.GATE2_ROOT) : REPO;
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');
// The read-only list always comes from this tree: it is the policy the check enforces.
const QUEUE_READ = new Set(require(path.join(REPO, 'plugin/scripts/orchestrator/lib/permissionRules.js')).GROUPS.queueRead);

/** `<command> <flag>` pairs that may stay hidden, each with a reason (`(read in code)`: a flag tested in code only). */
const EXCEPTIONS = new Map([
  [
    'pulse-check --auto-batch-run (read in code)',
    'cli/pulse/act.mjs hosts cmdAutoBatchRun (SPLIT-PULSE-1 moved it out of cli/pulseCheck.mjs), which runs under the queueWork command merge (cli/merge.mjs hands the flag over); pulse-check\'s own parser never reads it',
  ],
]);

const FLAG = /--[a-z][\w-]*/g;
const flagsIn = (text) => [...new Set(text.match(FLAG) ?? [])];
/** True when `flag` appears in `text` as a whole flag (not as the start of a longer one). */
const names = (text, flag) => new RegExp(`${flag.replace(/[-]/g, '\\-')}(?![\\w-])`).test(text);

/** The text of `const <NAME> = ...;` (to the first `;` at a line end), or null. */
function declaration(source, name) {
  const m = new RegExp(`const ${name}\\s*=([\\s\\S]*?);\\s*$`, 'm').exec(source);
  return m ? m[1] : null;
}

/** The usage string of a cli module and the command word it names, or null. */
function usageOf(source) {
  const text = declaration(source, 'USE') ?? declaration(source, 'USAGE');
  if (text == null) return null;
  const m = /(?:ravenseat|\$\{CLI\})\s+([a-z][a-z-]*)/.exec(text) ?? /['"`](?:Use:\s*)?([a-z][a-z-]*)/.exec(text);
  return m ? { command: m[1], text } : null;
}

/**
 * The flags a module tests for in code, outside its tables: `args.includes('--x')`, `argv.indexOf('--x')`,
 * `seen.has('--x')`, `a === '--x'`, `'--x' === a` and `case '--x':`. A hidden flag read that way is the same hole as
 * one in WITH_VALUE (review GATE-2 L2). Pure.
 */
export function flagsTested(source) {
  const out = new Set();
  const shapes = [
    /\.(?:includes|indexOf|has|startsWith)\(\s*['"`](--[a-z][\w-]*)/g,
    /[!=]==\s*['"`](--[a-z][\w-]*)['"`]/g,
    /['"`](--[a-z][\w-]*)['"`]\s*[!=]==/g,
    /\bcase\s+['"`](--[a-z][\w-]*)['"`]\s*:/g,
  ];
  for (const re of shapes) for (const m of source.matchAll(re)) out.add(m[1]);
  return [...out];
}

/**
 * Check 1: the flags a read-only command's module declares or tests for but its usage leaves out. Pure.
 * `useSource`: the module whose usage string counts (a part module under cli/<dir>/ has none of its own, so its command
 * module's usage is passed in; SPLIT-PULSE-1 review security L1).
 */
export function hiddenFlags(source, useSource = source) {
  const use = usageOf(useSource);
  if (!use || !QUEUE_READ.has(use.command)) return [];
  const tables = flagsIn(['WITH_VALUE', 'FLAGS'].map((n) => declaration(source, n) ?? '').join(' '));
  // A flag read only in code is named with ` (read in code)`, so an exception for it never hides the same flag in a table.
  const inCode = flagsTested(source).filter((f) => !tables.includes(f));
  return [...tables.map((f) => [f, `${use.command} ${f}`]), ...inCode.map((f) => [f, `${use.command} ${f} (read in code)`])]
    .filter(([f, key]) => !names(use.text, f) && !EXCEPTIONS.has(key))
    .map(([, key]) => key);
}

/** Check 2: self-spawns of a read-only command with a flag `documented(command)` leaves out. Pure but for the callback. */
export function hiddenSelfSpawns(source, documented) {
  const out = [];
  // The script as a literal path (`'ravenseat.mjs'`, `path.join(HERE, 'queue.mjs')`) or as a name for it (`QUEUE_PATH`,
  // `RAVENSEAT_CLI`, `queueScript`): a spawn built from a constant is the same shape (review GATE-2 L2).
  const re = /(?:(?:ravenseat|queue)\.mjs['"]\)?|\b\w*(?:QUEUE|RAVENSEAT|[Qq]ueue|[Rr]avenseat)\w*)\s*,\s*['"]([a-z][a-z-]*)['"]([^\]]*)\]/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    const command = m[1];
    if (!QUEUE_READ.has(command)) continue;
    const doc = documented(command) ?? '';
    for (const f of flagsIn(m[2])) {
      if (!names(doc, f) && !EXCEPTIONS.has(`${command} ${f}`)) out.push(`${command} ${f}`);
    }
  }
  return out;
}

/** Every non-test .js/.mjs file under `dir`. */
function sources(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== '__tests__' && e.name !== 'node_modules') out.push(...sources(p));
    } else if (/\.m?js$/.test(e.name)) out.push(p);
  }
  return out;
}

/** The documented usage per command: the cli module's usage string, else the command's queue.mjs header line. */
function usageBook(files) {
  const book = new Map();
  for (const f of files) {
    if (path.dirname(f) !== path.join(ORCH, 'cli')) continue;
    const u = usageOf(fs.readFileSync(f, 'utf8'));
    if (u) book.set(u.command, `${book.get(u.command) ?? ''} ${u.text}`);
  }
  const queue = path.join(ORCH, 'queue.mjs');
  const header = fs.existsSync(queue) ? fs.readFileSync(queue, 'utf8').split('\n') : [];
  return (command) => {
    if (book.has(command)) return book.get(command);
    const line = header.find((l) => new RegExp(`^//\\s+node \\S*queue\\.mjs ${command}(?![\\w-])`).test(l));
    return line ?? null;
  };
}

// Minimal reproduction of AUTO-BATCH, before and after the fix (f47cf3e5).
const BUGGY_MODULE = `
const USE = 'Use: ravenseat pulse-check [--session "<name>"] [--include-owner]';
const WITH_VALUE = { '--session': 'session', '--auto-batch-run': 'autoRun' };
const FLAGS = ['--include-owner'];
`;
const FIXED_MODULE = BUGGY_MODULE.replace(", '--auto-batch-run': 'autoRun'", '');
const BUGGY_SPAWN = "spawn(process.execPath, [path.join(HERE, 'ravenseat.mjs'), 'pulse-check', '--auto-batch-run', ids.join(',')], {});";
const FIXED_SPAWN = BUGGY_SPAWN.replace("'pulse-check'", "'merge'");
const fixtureDoc = (c) => (c === 'pulse-check' ? '[--session "<name>"] [--include-owner]' : null);
// The same hole in the shapes the tables miss (review GATE-2 L2): a flag read in code, and a spawn through a constant.
const FIXED_TABLES = FIXED_MODULE + "const auto = args.includes('--include-owner');\n";
// (`--write-now` stands for any hidden write flag; `--auto-batch-run` read in code has its own exception, see EXCEPTIONS.)
const BUGGY_IN_CODE = [
  "const auto = args.includes('--write-now');",
  "const at = argv.indexOf('--write-now');",
  "if (a === '--write-now') run();",
  "if ('--write-now' === a) run();",
  "switch (a) { case '--write-now': run(); }",
].map((line) => FIXED_MODULE + line);
const BUGGY_SPAWN_NAME = "spawnSync(process.execPath, [QUEUE_PATH, 'pulse-check', '--auto-batch-run', ids], {});";
const FIXED_SPAWN_NAME = BUGGY_SPAWN_NAME.replace("'pulse-check'", "'merge'");

test('the reproduction: a hidden write flag on a read-only command is caught, the fixed shape passes', () => {
  assert.deepEqual(hiddenFlags(BUGGY_MODULE), ['pulse-check --auto-batch-run']);
  assert.deepEqual(hiddenFlags(FIXED_MODULE), []);
  assert.deepEqual(hiddenSelfSpawns(BUGGY_SPAWN, fixtureDoc), ['pulse-check --auto-batch-run']);
  assert.deepEqual(hiddenSelfSpawns(FIXED_SPAWN, fixtureDoc), []);
});

test('the reproduction, other shapes: a flag read in code and a spawn through a named path are caught too', () => {
  for (const source of BUGGY_IN_CODE) assert.deepEqual(hiddenFlags(source), ['pulse-check --write-now (read in code)'], source);
  // The exception for the flag read in code never hides the same flag in a table (the AUTO-BATCH shape itself).
  assert.deepEqual(hiddenFlags(`${BUGGY_MODULE}const i = a.indexOf('--auto-batch-run');`), ['pulse-check --auto-batch-run']);
  assert.deepEqual(hiddenFlags(FIXED_TABLES), [], 'a documented flag read in code is fine');
  assert.deepEqual(hiddenSelfSpawns(BUGGY_SPAWN_NAME, fixtureDoc), ['pulse-check --auto-batch-run']);
  assert.deepEqual(hiddenSelfSpawns(FIXED_SPAWN_NAME, fixtureDoc), []);
});

test('no read-only queue command declares a flag its usage leaves out', () => {
  const found = sources(path.join(ORCH, 'cli')).flatMap((f) =>
    hiddenFlags(fs.readFileSync(f, 'utf8')).map((x) => `${path.relative(ROOT, f)}: ${x}`),
  );
  assert.deepEqual(found, [], `hidden flag on a read-only command (move the write step under a queueWork command, or list it in EXCEPTIONS with a reason):\n${found.join('\n')}`);
});

/** `function <name>` with its body (to the first `}` at a line start), or ''. */
const functionText = (source, name) => new RegExp(`^(?:export )?(?:async )?function ${name}\\([\\s\\S]*?^\\}`, 'm').exec(source)?.[0] ?? '';

/** The text of a function and of the module's own functions it calls, however deep. */
function withCalled(source, name, seen = new Set()) {
  if (seen.has(name)) return '';
  seen.add(name);
  const text = functionText(source, name);
  const called = [...text.matchAll(/\b([A-Za-z_$][\w$]*)\(/g)].map((m) => m[1]);
  return [text, ...called.map((n) => withCalled(source, n, seen))].join('\n');
}

/** The flags a source reads, also with val('--x') and values('--x'), that its documentation leaves out. Pure. */
export function undocumentedFlags(source, doc) {
  const read = [...flagsTested(source), ...[...source.matchAll(/\bval(?:ues)?\(\s*['"`](--[a-z][\w-]*)/g)].map((m) => m[1])];
  return [...new Set(read)].filter((f) => !names(doc, f));
}

// PERM-QUEUE-1 review (security L2): two read-only commands without a USE string, so the checks above pass them by
// default. takeover is a script beside cli/ (its header has the `Use:` line), projects is one function of a module with
// commands that write (its usage is usage/projects.txt).
test('takeover and projects read no flag their usage leaves out', () => {
  for (const c of ['takeover', 'projects']) assert.ok(QUEUE_READ.has(c), `${c} is a read-only command`);
  const takeover = fs.readFileSync(path.join(ORCH, 'queue-takeover.mjs'), 'utf8');
  const use = /^\/\/ Use: .*queue-takeover\.mjs.*$/m.exec(takeover)?.[0] ?? '';
  assert.match(use, /--json/, 'the usage line is found');
  assert.deepEqual(undocumentedFlags(takeover, use), []);
  const projects = withCalled(fs.readFileSync(path.join(ORCH, 'cli', 'projects.mjs'), 'utf8'), 'cmdProjects');
  assert.match(projects, /function printOthers/, 'the functions it calls are read too');
  assert.ok(flagsTested(projects).includes('--others'));
  assert.deepEqual(undocumentedFlags(projects, fs.readFileSync(path.join(ORCH, 'usage', 'projects.txt'), 'utf8')), []);
});

test('the reproduction: a hidden flag in a command without a USE string is caught, also in a function it calls', () => {
  const source = "function helper() {\n  if (val('--write-now')) write();\n}\nexport function cmdX() {\n  if (a.includes('--all')) return helper();\n}\nexport function cmdY() {\n  a.includes('--other');\n}\n";
  assert.deepEqual(undocumentedFlags(withCalled(source, 'cmdX'), 'x [--all]'), ['--write-now']);
  assert.deepEqual(undocumentedFlags(withCalled(source, 'cmdX'), 'x [--all] [--write-now]'), []);
});

// The bodies outside GROUPS (permissionRules.js EXACT) come from commands that also have a form that writes, so what
// guards them is that each is a whole command: a flag added later matches no rule and asks. One named exception:
// `resolutions --unlogged *`, the line `wait` prints with the answered ids (RESOLUTIONS-ALLOW-1). The only write behind it
// is --mark-logged, which sets the logged mark in the local queue and answers nothing.
const WILDCARD_READS = ['ravenseat resolutions --unlogged *'];
test('a queueRead rule with a wildcard is only for a command of the read-only list', () => {
  const { rulesFor } = require(path.join(REPO, 'plugin/scripts/orchestrator/lib/permissionRules.js'));
  const bodies = rulesFor({ switches: { enabled: true, queueRead: true } }).allow.map((r) => r.replace(/^\w+\((.*)\)$/, '$1'));
  const exact = bodies.filter((b) => !QUEUE_READ.has(b.split(' ')[1]));
  assert.ok(exact.includes('ravenseat push-check'), 'the exact bodies are seen');
  assert.deepEqual([...new Set(exact.filter((b) => b.includes('*')))], WILDCARD_READS);
});

/**
 * The part modules of a command: each cli/<dir>/*.mjs with the cli/*.mjs modules that import `./<dir>/` (the command
 * modules whose usage covers it). [{ file, parents: [file] }].
 */
function partModules(cliDir) {
  const tops = fs.readdirSync(cliDir, { withFileTypes: true }).filter((e) => e.isFile() && /\.m?js$/.test(e.name)).map((e) => path.join(cliDir, e.name));
  const out = [];
  for (const e of fs.readdirSync(cliDir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === '__tests__') continue;
    const parents = tops.filter((t) => fs.readFileSync(t, 'utf8').includes(`'./${e.name}/`));
    for (const file of sources(path.join(cliDir, e.name))) out.push({ file, parents });
  }
  return out;
}

// SPLIT-PULSE-1 review (security L1): a part module (cli/pulse/act.mjs) has no usage string, so the check above passes
// it by default. It is read against the usage of each command module that imports it, so a hidden flag read there is
// caught as in the command module itself.
test('no part module of a read-only command reads a flag the command usage leaves out', () => {
  const parts = partModules(path.join(ORCH, 'cli'));
  assert.ok(parts.some((p) => p.file.endsWith(path.join('pulse', 'act.mjs')) && p.parents.some((f) => f.endsWith('pulseCheck.mjs'))), 'cli/pulse/act.mjs is read against cli/pulseCheck.mjs');
  const found = parts.flatMap(({ file, parents }) =>
    parents.flatMap((parent) => hiddenFlags(fs.readFileSync(file, 'utf8'), fs.readFileSync(parent, 'utf8')).map((x) => `${path.relative(ROOT, file)}: ${x}`)),
  );
  assert.deepEqual(found, [], `hidden flag in a part module of a read-only command:\n${found.join('\n')}`);
});

test('a part module is read against its command usage: a hidden flag there is caught, the excepted one is not', () => {
  const parent = BUGGY_MODULE.replace(", '--auto-batch-run': 'autoRun'", '');
  assert.deepEqual(hiddenFlags("const i = a.indexOf('--write-now');", parent), ['pulse-check --write-now (read in code)']);
  assert.deepEqual(hiddenFlags("const i = a.indexOf('--auto-batch-run');", parent), []);
  assert.deepEqual(hiddenFlags("const i = a.indexOf('--write-now');"), [], 'without the command usage the part passes (the gap this closes)');
});

test('Ravenseat never starts itself with a read-only command and a hidden flag', () => {
  const files = sources(path.join(ROOT, 'plugin', 'scripts'));
  const doc = usageBook(files);
  const found = files.flatMap((f) =>
    hiddenSelfSpawns(fs.readFileSync(f, 'utf8'), doc).map((x) => `${path.relative(ROOT, f)}: ${x}`),
  );
  assert.deepEqual(found, [], `self-spawn of a read-only command with a hidden flag (start a queueWork command instead):\n${found.join('\n')}`);
});
