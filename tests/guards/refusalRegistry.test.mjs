// =============================================================
// refusalRegistry.test.mjs: every deny the owner-message guards can give is listed, with a written reason
// (LOCK-GUARD-1, owner 17.12: "Its not a bank, its git, rollback a click away").
//
// It scans the sources in lib/refusalRegistry.js SOURCES for deny sites (`decision: 'deny'` in any quote, a hook's
// `return { reason ... }` refusal, a `.deny(` that sends one on) and fails when:
//   1. a deny site has no `refusal: <key>` marker (or `refusal-emit: <what>` for a site that only sends a reason on);
//   2. a marker names a key that is not in the registry, or one of the removed owner locks;
//   3. a registry entry has no file or written why, an entry aimed at the owner's messages (owner lines, owner-first,
//      stop words) is not irreversible and has no written ownerDecision, or an entry is never used. A deny that keeps a dialog away (aim 'dialog') may stay.
// The scan itself is a pure function (denySites); the planted sources below show it red on each bad case.
//
// Run: node --test tests/guards/refusalRegistry.test.mjs (npm run test:guards runs every file in this folder).
// =============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RR = require('../../plugin/scripts/orchestrator/lib/refusalRegistry.js');

/**
 * A line that is a deny site: a deny decision, a hook refusal object, or a deny sent on. A guard log row is no site.
 * GUARD-SCAN-FIX-1: the deny decision in any quote (single, double, template literal), with a quoted key too.
 */
const SITE = [/\bdecision['"]?\s*:\s*(['"`])deny\1/,/\breturn\s*\{\s*reason\b/, /\.deny\(/];
/** A hook refusal object written over two lines: `return {` then `reason:` (the marker may sit between them). */
const OPEN_RETURN = /\breturn\s*\{\s*$/;
const MARK = /\brefusal:\s*([a-z][a-z0-9-]*)/;
const EMIT = /\brefusal-emit:/;

/**
 * The deny sites of one source text: { line, key, emit }, key null when no marker is found on the line or up to two
 * lines above it. Pure.
 */
export function denySites(text) {
  const lines = String(text).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (/recordHook\(/.test(l)) continue; // a guard log row names the decision, it gives none
    const multi = OPEN_RETURN.test(l) && lines.slice(i + 1, i + 3).some((n) => /^\s*reason\s*:/.test(n));
    if (!multi && !SITE.some((re) => re.test(l))) continue;
    let key = null;
    let emit = false;
    for (let j = i; j >= Math.max(0, i - 2) && key == null && !emit; j -= 1) {
      emit = EMIT.test(lines[j]);
      key = MARK.exec(lines[j])?.[1] ?? null;
    }
    // A two-line refusal may carry its marker on the line right after `return {`.
    if (key == null && !emit && multi) key = MARK.exec(lines[i + 1])?.[1] ?? null;
    if (multi) i += 1; // the `reason:` line of the same object is not a second site
    out.push({ line: i + 1, key, emit });
  }
  return out;
}

/** The problems of a set of sources ({ file, text }) against a registry. Empty = green. Pure. */
export function registryProblems(sources, refusals = RR.REFUSALS, removed = RR.REMOVED) {
  const problems = [];
  const used = new Set();
  for (const { file, text } of sources) {
    for (const s of denySites(text)) {
      if (s.emit) continue;
      if (s.key == null) {
        problems.push(`${file}:${s.line}: a deny site with no "refusal: <key>" marker; add the key to lib/refusalRegistry.js with its reason`);
        continue;
      }
      if (removed.includes(s.key)) {
        problems.push(`${file}:${s.line}: "${s.key}" is an owner lock LOCK-GUARD-1 removed; make it a note or at most one dialog`);
        continue;
      }
      const entry = refusals.find((r) => r.key === s.key);
      if (!entry) {
        problems.push(`${file}:${s.line}: refusal "${s.key}" is not in lib/refusalRegistry.js`);
        continue;
      }
      used.add(s.key);
      if (!entry.file || typeof entry.why !== 'string' || !entry.why.trim())
        problems.push(`${file}:${s.line}: refusal "${s.key}" has no file or no written why in lib/refusalRegistry.js`);
      else if (!RR.mayDeny(entry))
        problems.push(`${file}:${s.line}: refusal "${s.key}" is aimed at the owner's messages but not irreversible: a lock; make it a note or at most one dialog`);
    }
  }
  for (const r of refusals) if (!used.has(r.key)) problems.push(`registry entry "${r.key}" is used by no deny site; remove it`);
  return problems;
}

const realSources = () => RR.SOURCES.map((file) => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }));

// Scope (r4): the owner-message guards in RR.SOURCES only. The push guard's own denies (lib/pushGuard.js,
// hook-push-guard.mjs) and the write guard (hook-write-guard.mjs) guard commands and files, not owner messages, and are
// not scanned here.
test('every deny site in the owner-message guards (RR.SOURCES, not the push or write guard) is in the registry, with a reason, and none is a lock', () => {
  const problems = registryProblems(realSources());
  assert.deepEqual(problems, [], `\n${problems.join('\n')}`);
});

test('every registry entry has its fields; only a push guard is irreversible here', () => {
  for (const r of RR.REFUSALS) {
    assert.match(r.key, /^[a-z][a-z0-9-]*$/, JSON.stringify(r));
    assert.ok(RR.SOURCES.includes(r.file), `${r.key}: ${r.file} is not a scanned source`);
    assert.ok(typeof r.why === 'string' && r.why.length > 20, `${r.key}: why is missing`);
    assert.equal(typeof r.irreversible, 'boolean', r.key);
    assert.ok(r.aim === 'owner' || r.aim === 'dialog', `${r.key}: aim is owner or dialog`);
    assert.ok(RR.mayDeny(r), r.key);
    assert.ok(!/—/.test(r.why), `${r.key}: no em dash`);
  }
  assert.deepEqual(RR.REFUSALS.filter((r) => r.irreversible).map((r) => r.key), ['owner-first-push']);
  assert.equal(RR.refusalOf('owner-said-missing'), null);
});

// Minimal reproductions: each planted shape is found, so the check is red on the bad case on every run.
const ENTRY = { key: 'fake-ok', file: 'x', why: 'a planted entry for the test only', aim: 'dialog', irreversible: false };

test('red on a deny site with no marker (each shape)', () => {
  for (const text of [
    "return { decision: 'deny', reason: 'x' };",
    "return { reason: 'x', rule: 'y' };",
    "return {\n  reason: 'x',\n  rule: 'y',\n};",
    "process.stdout.write(JSON.stringify(H.deny('PreToolUse', r)));",
    // GUARD-SCAN-FIX-1: double quotes, a template literal and a quoted key were never seen.
    'const out = { decision: "deny", why: x };',
    'const out = { decision: `deny`, why: x };',
    'const out = { "decision": "deny", why: x };',
  ]) {
    const problems = registryProblems([{ file: 'planted.js', text }], [], []);
    assert.equal(problems.length, 1, `${text}\n${problems.join('\n')}`);
    assert.match(problems[0], /no "refusal: <key>" marker/);
  }
});

test('red on an unknown key, a removed lock, an owner lock, a missing why and an unused entry; green on a dialog deny', () => {
  const site = (key) => [{ file: 'planted.js', text: `return { decision: 'deny', reason: 'x' }; // refusal: ${key}` }];
  assert.match(registryProblems(site('fake-new'), [], []).join('\n'), /"fake-new" is not in lib\/refusalRegistry\.js/);
  assert.match(registryProblems(site('owner-said-missing'), [], ['owner-said-missing']).join('\n'), /owner lock LOCK-GUARD-1 removed/);
  const lock = { ...ENTRY, aim: 'owner' };
  assert.match(registryProblems(site('fake-ok'), [lock], []).join('\n'), /aimed at the owner's messages but not irreversible: a lock/);
  assert.match(registryProblems(site('fake-ok'), [{ ...ENTRY, why: ' ' }], []).join('\n'), /no file or no written why/);
  assert.match(registryProblems([], [ENTRY], []).join('\n'), /"fake-ok" is used by no deny site/);
  assert.deepEqual(registryProblems(site('fake-ok'), [ENTRY], []), []);
  assert.deepEqual(registryProblems(site('fake-ok'), [{ ...lock, irreversible: true }], []), []);
  // An owner-approved exception (ownerDecision with an owner mark) may deny; an empty one, or text with no mark, is
  // still a lock (r4: free text alone is no approval).
  assert.deepEqual(registryProblems(site('fake-ok'), [{ ...lock, ownerDecision: 'owner 17.12 planted rule [om-0123456789ab]' }], []), []);
  assert.match(registryProblems(site('fake-ok'), [{ ...lock, ownerDecision: ' ' }], []).join('\n'), /not irreversible: a lock/);
  assert.match(registryProblems(site('fake-ok'), [{ ...lock, ownerDecision: 'owner 17.12 planted rule' }], []).join('\n'), /not irreversible: a lock/);
});

test('the owner-line freshness deny is the one owner-approved, reversible exception', () => {
  const owned = RR.REFUSALS.filter((r) => r.aim === 'owner' && !r.irreversible);
  assert.deepEqual(owned.map((r) => r.key), ['owner-line-old']);
  assert.match(owned[0].ownerDecision, /17\.12/);
  assert.match(owned[0].ownerDecision, /\bom-[0-9a-f]{8,}\b/);
});

test('a marker up to two lines above counts; a guard log row and a sent-on deny are no new site', () => {
  const text = [
    '// refusal: fake-ok',
    '',
    "return { decision: 'deny', reason: 'x' };",
    "GL.recordHook({ guard: 'g', decision: 'deny' });",
    "write(H.deny('PreToolUse', d.reason)); // refusal-emit: d",
  ].join('\n');
  assert.deepEqual(registryProblems([{ file: 'planted.js', text }], [ENTRY], []), []);
  const far = ['// refusal: fake-ok', '', '', "return { decision: 'deny', reason: 'x' };"].join('\n');
  assert.equal(registryProblems([{ file: 'planted.js', text: far }], [ENTRY], []).length, 2);
});
