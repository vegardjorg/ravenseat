// Gate GATE-5: the holder of a queue lock (lib/queueLock.js readState: tokens sorted newest generation first) must be
// read from the first token with a usable owner, never from tokens[0]. A newer token can be unreadable (half written,
// or vanished between the listing and the read), and reading tokens[0] then hides the live holder below it: the
// message names no holder, or a caller treats a held lock as free and retries or dies with a wrong reason.
// Seen in EX-S17 / RACE-3b (plugin/scripts/orchestrator/lib/mergeLock.js:171 before 14f9d153:
// `holderOf(got.state?.tokens?.[0]?.owner)`); the fix picks `tokens.find((t) => namedOwner(t.owner))`.
//
// A static check over the source text (no network, no git, well under a second): in plugin/scripts and scripts, no
// lock token list is read by its first entry (`tokens[0]`, `tokens?.[0]`, `tokens.at(0)`, `const [t] = ...tokens`).
// One use is right by design and allowed by the rule: `tokens[0]?.generation`, the highest generation in the folder
// (the list is sorted by it), which a new token must go above whether or not that token can be read.
// Still out of reach of a text check: the list copied to another name first (`const list = state.tokens; list[0]`);
// the reviewers check those.
// A minimal reproduction is kept below as a fixture, so the check is shown red on every run.
// Exceptions only in EXCEPTIONS, one reason each.
//
// Run: node --test tests/guards/lockHolderFirstToken.test.mjs
// GATE5_ROOT points the scan at another copy of plugin/scripts' parent, only for the red-first run on the code before
// the fix (for example a `git archive 14f9d153^ plugin/scripts` export).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE5_ROOT ? path.resolve(process.env.GATE5_ROOT) : REPO;
if (process.env.GATE5_ROOT) console.error(`lockHolderFirstToken: GATE5_ROOT is set, scanning ${ROOT} instead of this tree`);
const SCAN = ['plugin/scripts', 'scripts'];

/** `<repo-relative file> | <the matched text>` -> reason. Keyed on the text, not the line, so an edit nearby does not break it. */
// The doctor, wait, supervisor and queueLock heldMessage sites were fixed in LOCK-HOLDER-1 (QL.holderToken).
const EXCEPTIONS = new Map([]);

// `<expr>tokens[0]`, `tokens?.[0]`, `tokens.at(0)`, `tokens?.at(0)`, with the rest of the access chain after it.
const INDEX = /[\w$.?]*\btokens\s*(?:\?\.\s*)?(?:\[\s*0\s*\]|\.at\(\s*0\s*\))(?:\s*\?\.\s*[\w$]+|\s*\.\s*[\w$]+)?/g;
// `const [first] = ...tokens` (a destructured first entry).
const DESTRUCT = /\b(?:const|let|var)\s*\[\s*[\w$]+\s*(?:,[^\]]*)?\]\s*=\s*[\w$.?]*\btokens\b/g;
// The allowed read: the highest generation (the list is sorted by it).
const GENERATION = /\btokens\s*(?:\?\.\s*)?(?:\[\s*0\s*\]|\.at\(\s*0\s*\))\s*(?:\?\.|\.)\s*generation\b/;

/** The first-token reads in a source text, as the matched snippets (trimmed). */
function firstTokenReads(text) {
  const out = [];
  if (!text.includes('tokens')) return out;
  for (const re of [INDEX, DESTRUCT]) {
    for (const m of text.matchAll(re)) {
      const s = m[0].trim();
      if (GENERATION.test(s)) continue;
      out.push(s);
    }
  }
  return out;
}

/** The .js/.mjs/.cjs files under a folder, test folders left out. */
function sources(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    // .queue holds the queue's data, including clean-gate staging copies of the repo.
    if (e.name === 'node_modules' || e.name === '__tests__' || e.name === '.queue') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.(?:m|c)?js$/.test(e.name)) out.push(p);
  }
  return out;
}

/** Every first-token read in the scanned tree that EXCEPTIONS does not list, as `<file> | <snippet>`. */
function findings(root = ROOT) {
  const out = [];
  for (const base of SCAN) {
    for (const file of sources(path.join(root, base))) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      for (const s of firstTokenReads(fs.readFileSync(file, 'utf8'))) {
        const key = `${rel} | ${s}`;
        if (!EXCEPTIONS.has(key)) out.push(key);
      }
    }
  }
  return out;
}

// The reproduction: the shape before the fix, and the fixed shape from mergeLock.js.
const BUGGY = 'const holder = holderOf(got.state?.tokens?.[0]?.owner);\n';
const FIXED = 'const holder = holderOf((got.state?.tokens ?? []).find((t) => namedOwner(t.owner))?.owner);\n';

test('the reproduction: the holder read from tokens[0] is caught, the first usable token passes', () => {
  assert.deepEqual(firstTokenReads(BUGGY), ['got.state?.tokens?.[0]?.owner']);
  assert.deepEqual(firstTokenReads(FIXED), []);
});

test('the reproduction, other shapes: plain index, .at(0) and a destructured first token are caught', () => {
  assert.equal(firstTokenReads('const owner = state.tokens[0]?.owner ?? null;\n').length, 1);
  assert.equal(firstTokenReads('return holderText(state.tokens.at(0));\n').length, 1);
  assert.equal(firstTokenReads('const [top] = state.tokens;\n').length, 1);
});

test('the highest generation from tokens[0] is allowed (the list is sorted by generation)', () => {
  assert.deepEqual(firstTokenReads('newOwner({ generation: (state.tokens[0]?.generation ?? 0) + 1 });\n'), []);
});

// The shared helper the fixed sites use (LOCK-HOLDER-1): pure, no lock folder, no process.
const QL = createRequire(import.meta.url)(path.join(REPO, 'plugin/scripts/orchestrator/lib/queueLock.js'));
const LIVE = { pid: 4242, hostname: 'box', started: '2026-12-14T00:00:00Z' };
const HIDDEN = { ageMs: 5000, tokens: [{ generation: 3, owner: null }, { generation: 2, owner: { pid: 'x' } }, { generation: 1, owner: LIVE }], other: [] };

test('holderToken skips unreadable newer tokens and returns the live holder below them', () => {
  assert.equal(QL.holderToken(HIDDEN)?.owner, LIVE);
  assert.equal(QL.holderToken({ ageMs: 0, tokens: [{ generation: 1, owner: null }], other: [] }), null);
  assert.equal(QL.holderToken(null), null);
  assert.equal(QL.holderToken({}), null);
});

test('heldMessage names the live holder below an unreadable newer token', () => {
  const msg = QL.heldMessage({ folder: 'q', state: HIDDEN, verdict: { holderAlive: true }, waitedMs: 1000 });
  assert.match(msg, /pid 4242 on box/);
  assert.doesNotMatch(msg, /no readable owner/);
  assert.match(QL.heldMessage({ folder: 'q', state: { ageMs: 0, tokens: [{ generation: 1, owner: null }], other: [] } }), /no readable owner/);
});

test('no lock holder is read from the first token (pick the first usable token)', () => {
  const found = findings();
  assert.deepEqual(
    found,
    [],
    `a lock holder read from the first token (an unreadable newer token hides a live holder below it; use ` +
      `tokens.find((t) => usable(t.owner)), or list it in EXCEPTIONS with a reason):\n${found.join('\n')}`,
  );
});

// skip-ok: GATE5_ROOT is set by hand only, for a red-first run on older code, which has other exceptions
test('every exception still matches a read in the tree (a fixed site leaves the list)', { skip: !!process.env.GATE5_ROOT }, () => {
  const seen = new Set();
  for (const base of SCAN) {
    for (const file of sources(path.join(REPO, base))) {
      const rel = path.relative(REPO, file).split(path.sep).join('/');
      for (const s of firstTokenReads(fs.readFileSync(file, 'utf8'))) seen.add(`${rel} | ${s}`);
    }
  }
  const stale = [...EXCEPTIONS.keys()].filter((k) => !seen.has(k));
  assert.deepEqual(stale, [], `exceptions with no read left (remove them):\n${stale.join('\n')}`);
});
