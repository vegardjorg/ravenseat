// Gate GATE-22 (access control): every read of the Permission prompts groups in force must include the record of the
// allow rules Ravenseat wrote (the data folder's permissions-managed.json), because a group switched off by hand while
// its allow rules stay in .claude/settings.local.json still lets the main session pass an override without a question.
// Seen in EX-S18: plugin/scripts/orchestrator/hook-push-guard.mjs:572 (queueWorkInForce) called
// `queueWorkOn(k, queue)` with the config and queue.json alone, so `ravenseat merge A --allow-guard` passed silently
// with approvals.ask off, permissions.queueWork false and the written queueWork allow rules still in place.
// Two halves:
//   1. queueWorkInForce reads the record: written rules ask, a broken or unreadable record fails closed to ask;
//   2. every queueWorkOn call in plugin/scripts and scripts passes a third argument (the record), except the callers in
//      ALLOWED below, each with its reason.
// Pure: a temp folder and the source text, no process, no git, well under a second.
//
// Run: node --test tests/guards/gate-22.test.mjs
// GATE22_ROOT points the gate at another copy of plugin/scripts' parent, only for the red-first run on the code before
// the fix (a `git archive 23a501dc^1 plugin/scripts` export, the main tree before EX-S18).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE22_ROOT ? path.resolve(process.env.GATE22_ROOT) : REPO;
if (process.env.GATE22_ROOT) console.error(`gate-22: GATE22_ROOT is set, testing ${ROOT} instead of this tree`);
const ORCH = path.join(ROOT, 'plugin', 'scripts', 'orchestrator');
const RULES = createRequire(import.meta.url)(path.join(ORCH, 'lib', 'permissionRules.js'));
const SCAN = ['plugin/scripts', 'scripts'];

/**
 * Callers allowed to leave the record out, as `<repo-relative file> | <call>`, each with the reason. Keep it short:
 * a new entry needs a reason a reviewer accepts.
 */
const ALLOWED = new Map([
  [
    'plugin/scripts/orchestrator/hook-prompt-shape.mjs | AA.queueWorkOn(k, queue)',
    'a hint layer only (the --owner-said fix text); the push guard decides through queueWorkInForce with the record, ' +
      'so a group known only from the record still asks (fail closed). PL-FINDING-177 passes the record here too.',
  ],
]);

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'gate22-'));
after(() => fs.rmSync(BASE, { recursive: true, force: true }));

/** The push guard as a library (GT-M1): only its exports, no stdin, no exit. */
async function pushGuard() {
  globalThis.RAVENSEAT_HOOK_LIBRARY = true;
  return import(pathToFileURL(path.join(ORCH, 'hook-push-guard.mjs')).href);
}

/** Every group switched off in the config, as a hand edit without a sync leaves it. */
const OFF = { approvals: { ask: false }, permissions: { enabled: true, queueWork: false, queueRead: false } };

test('the reproduction: a switch turned off by hand while the written allow rules remain keeps the override asking', async () => {
  const { queueWorkInForce } = await pushGuard();
  assert.equal(typeof queueWorkInForce, 'function', 'hook-push-guard.mjs must export queueWorkInForce');
  const folder = fs.mkdtempSync(path.join(BASE, 'data-'));
  const c = { dataFolder: () => folder };
  const record = path.join(folder, 'permissions-managed.json');
  assert.equal(queueWorkInForce(OFF, c), false, 'no record: the switches alone');
  const written = RULES.rulesFor({ switches: { enabled: true, queueWork: true } }).allow;
  fs.writeFileSync(record, JSON.stringify({ version: 1, allow: written, ask: [], additionalDirectories: [] }));
  assert.ok(queueWorkInForce(OFF, c), 'the record still lists queueWork allow rules: the override must ask');
  fs.writeFileSync(record, JSON.stringify({ version: 1, allow: ['Bash(npm run build)'], ask: [], additionalDirectories: [] }));
  assert.equal(queueWorkInForce(OFF, c), false, 'only rules outside the groups: nothing to cover');
});

test('a broken or unreadable record fails closed to ask', async () => {
  const { queueWorkInForce } = await pushGuard();
  const folder = fs.mkdtempSync(path.join(BASE, 'data-'));
  const c = { dataFolder: () => folder };
  const record = path.join(folder, 'permissions-managed.json');
  fs.writeFileSync(record, '{ broken');
  assert.equal(queueWorkInForce(OFF, c), true, 'a record that does not parse');
  fs.rmSync(record);
  fs.mkdirSync(record); // a folder where the record should be: a read error other than ENOENT
  assert.equal(queueWorkInForce(OFF, c), true, 'a record that cannot be read');
});

/** The .js/.mjs/.cjs files under a folder, test folders and queue data left out. */
function sources(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '__tests__' || e.name === '.queue') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(?:m|c)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

const CALL = /\bqueueWorkOn\s*\(/g;

/** The argument text of the call whose opening parenthesis is at `open`, to the matching one. */
function argsAt(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(' || text[i] === '[' || text[i] === '{') depth++;
    else if ((text[i] === ')' || text[i] === ']' || text[i] === '}') && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** The number of top-level arguments in an argument text (brackets, braces and parentheses nest). */
function countArgs(args) {
  if (!args.trim()) return 0;
  let depth = 0;
  let n = 1;
  for (const ch of args) {
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) n++;
  }
  return args.trim().endsWith(',') ? n - 1 : n;
}

/** The queueWorkOn calls in a source text without the record (fewer than three arguments), as trimmed snippets. */
function callsWithoutRecord(text) {
  const out = [];
  for (const m of text.matchAll(CALL)) {
    const before = text.slice(Math.max(0, m.index - 9), m.index);
    if (/function\s+$/.test(before)) continue; // the definition itself
    const open = m.index + m[0].length - 1;
    const args = argsAt(text, open);
    if (countArgs(args) < 3) {
      const start = text.lastIndexOf('\n', m.index) + 1;
      const head = text.slice(start, m.index).match(/[\w.$]*$/)[0]; // the receiver, `AA.` or `require(...).`
      out.push(`${head}queueWorkOn(${args.replace(/\s+/g, ' ').trim()})`);
    }
  }
  return out;
}

test('the reproduction for the callers: a call without the record is caught, one with it passes', () => {
  // EX-S18's original line (hook-push-guard.mjs before 23a501dc).
  assert.equal(callsWithoutRecord("    return require('./lib/approvalAsk.js').queueWorkOn(k, queue);").length, 1);
  assert.equal(callsWithoutRecord('AA.queueWorkOn(cfg, { permissions: { a: 1, b: 2 } })').length, 1);
  assert.deepEqual(callsWithoutRecord("return (aa ?? require('./lib/approvalAsk.js')).queueWorkOn(k, queue, record);"), []);
  assert.deepEqual(callsWithoutRecord('function queueWorkOn(cfg, queue, record = null) {'), []);
});

test('every reader of the Permission prompts groups passes the written-rules record', () => {
  const found = [];
  for (const base of SCAN) {
    for (const file of sources(path.join(ROOT, base))) {
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes('queueWorkOn')) continue;
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      for (const s of callsWithoutRecord(text)) {
        const key = `${rel} | ${s}`;
        if (!ALLOWED.has(key)) found.push(key);
      }
    }
  }
  assert.deepEqual(
    found,
    [],
    `a read of the groups in force without the permissions-managed.json record (a switch turned off by hand while ` +
      `its allow rules remain would pass an override without asking; pass the parsed record as the third argument, ` +
      `or read through hook-push-guard.mjs queueWorkInForce):\n${found.join('\n')}`,
  );
});

test('every allowed exception still exists, so the list does not grow stale', () => {
  for (const key of ALLOWED.keys()) {
    const [rel, call] = key.split(' | ');
    const file = path.join(ROOT, rel);
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    assert.ok(callsWithoutRecord(text).includes(call), `stale ALLOWED entry, remove it: ${key}`);
  }
});
