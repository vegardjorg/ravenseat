// Gate GATE-2: a queue command the permission rules treat as read-only (permissionRules.js QUEUE_READ, auto-allowed as
// `ravenseat <cmd> *`) must not take a flag its usage does not name, and Ravenseat must not start itself with a
// read-only command plus such a hidden flag. That is how a write step slips past the read-only allow: a merge run under
// a command everyone may run unasked.
// Seen in AUTO-BATCH (plugin/scripts/orchestrator/cli/pulseCheck.mjs:106, before f47cf3e5): pulse-check took a hidden
// `--auto-batch-run <ids>` in its WITH_VALUE table (not in USE), and autoBatchStep spawned
// `ravenseat.mjs pulse-check --auto-batch-run <ids>`, which merged tasks. The fix moved the run under `merge`.
//
// Two static checks over the source text (no network, no git, well under a second):
//   1. usage parity: a cli module whose usage names a read-only command declares no flag (WITH_VALUE / FLAGS table)
//      that its usage string leaves out;
//   2. self-spawn: no argument list starts ravenseat.mjs or queue.mjs with a read-only command word and a flag that the
//      command's usage (the cli USE string, else its queue.mjs header line) leaves out.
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

/** `<command> <flag>` pairs that may stay hidden, each with a reason. Empty today. */
const EXCEPTIONS = new Map([
  // ['show --example', 'why this hidden flag on a read-only command writes nothing'],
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

/** Check 1: the flags a read-only command's module declares but its usage leaves out. Pure. */
export function hiddenFlags(source) {
  const use = usageOf(source);
  if (!use || !QUEUE_READ.has(use.command)) return [];
  const tables = ['WITH_VALUE', 'FLAGS'].map((n) => declaration(source, n) ?? '').join(' ');
  return flagsIn(tables)
    .filter((f) => !names(use.text, f) && !EXCEPTIONS.has(`${use.command} ${f}`))
    .map((f) => `${use.command} ${f}`);
}

/** Check 2: self-spawns of a read-only command with a flag `documented(command)` leaves out. Pure but for the callback. */
export function hiddenSelfSpawns(source, documented) {
  const out = [];
  const re = /(?:ravenseat|queue)\.mjs['"]\)?\s*,\s*['"]([a-z][a-z-]*)['"]([^\]]*)\]/g;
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

test('the reproduction: a hidden write flag on a read-only command is caught, the fixed shape passes', () => {
  assert.deepEqual(hiddenFlags(BUGGY_MODULE), ['pulse-check --auto-batch-run']);
  assert.deepEqual(hiddenFlags(FIXED_MODULE), []);
  assert.deepEqual(hiddenSelfSpawns(BUGGY_SPAWN, fixtureDoc), ['pulse-check --auto-batch-run']);
  assert.deepEqual(hiddenSelfSpawns(FIXED_SPAWN, fixtureDoc), []);
});

test('no read-only queue command declares a flag its usage leaves out', () => {
  const found = sources(path.join(ORCH, 'cli')).flatMap((f) =>
    hiddenFlags(fs.readFileSync(f, 'utf8')).map((x) => `${path.relative(ROOT, f)}: ${x}`),
  );
  assert.deepEqual(found, [], `hidden flag on a read-only command (move the write step under a queueWork command, or list it in EXCEPTIONS with a reason):\n${found.join('\n')}`);
});

test('Ravenseat never starts itself with a read-only command and a hidden flag', () => {
  const files = sources(path.join(ROOT, 'plugin', 'scripts'));
  const doc = usageBook(files);
  const found = files.flatMap((f) =>
    hiddenSelfSpawns(fs.readFileSync(f, 'utf8'), doc).map((x) => `${path.relative(ROOT, f)}: ${x}`),
  );
  assert.deepEqual(found, [], `self-spawn of a read-only command with a hidden flag (start a queueWork command instead):\n${found.join('\n')}`);
});
