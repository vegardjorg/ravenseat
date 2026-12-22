// Gate GATE-19: the "(by <who>)" tail of a "files added during the track:" remark (lib/ownedFilesAdd.js addedRemark)
// must be cut at the last " (by ", never at the first ")". <who> can hold parentheses of its own: an owner answer's
// action writes "owner (answer to Q-X-FILES)" (cli/owner.mjs via lib/questionActions.js). A first-")" parse then finds
// no owner, so an owner grant reads as an automatic one (grantDecision.js and the receive lines count it against the
// track), and the last file comes back as "b.js (by owner (answer to Q-X-FILES))", a path that is not there.
// Seen in BATCH-S21 (GRANT-FILTER-1 review L1): plugin/scripts/orchestrator/lib/ownedFilesAdd.js:273 before 5430ef5e
// parsed the tail with /\(by ([^)]*)\)\s*$/ and stripped it with /\s*\(by [^)]*\)\s*$/.
//
// Two halves, both pure (no process, no git, no network, well under a second):
//   1. behaviour: every `by` the writers use, nested parentheses included, round-trips through addedRemark and
//      addedDuringTrack, and notByOwner drops exactly the owner's adds;
//   2. source: no regex in plugin/scripts or scripts parses a "(by ...)" tail with [^)] (the shape of the bug).
// A minimal reproduction of the old parse is kept below as a fixture, so the check is shown red on every run.
// Exceptions only in EXCEPTIONS, one reason each.
//
// Run: node --test tests/guards/remarkTailNestedParens.test.mjs
// GATE19_ROOT points the gate at another copy of plugin/scripts' parent, only for the red-first run on the code before
// the fix (for example a `git archive 5430ef5e^ plugin/scripts` export).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = process.env.GATE19_ROOT ? path.resolve(process.env.GATE19_ROOT) : REPO;
if (process.env.GATE19_ROOT) console.error(`remarkTailNestedParens: GATE19_ROOT is set, testing ${ROOT} instead of this tree`);
const OFA = createRequire(import.meta.url)(path.join(ROOT, 'plugin/scripts/orchestrator/lib/ownedFilesAdd.js'));
const SCAN = ['plugin/scripts', 'scripts'];

/** `<repo-relative file> | <the matched text>` -> reason. Keyed on the text, not the line, so an edit nearby does not break it. */
const EXCEPTIONS = new Map([]);

// A regex source that reads a "(by <who>)" tail up to the first ")": `\(by [^)]`, `\(by ([^)]`, `\(by\s+([^)]`.
const FIRST_PAREN_BY = /\\\(by(?:\s|\\s[*+]?)\(?\[\^\)\]/g;

/** The first-")" "(by ...)" parses in a source text, as the matched snippets. */
function firstParenByParses(text) {
  if (!text.includes('(by')) return [];
  return [...text.matchAll(FIRST_PAREN_BY)].map((m) => m[0]);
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

/** Every first-")" "(by" parse in a tree, as `<file> | <snippet>`, EXCEPTIONS left out unless `all`. */
function findings(root = ROOT, { all = false } = {}) {
  const out = [];
  for (const base of SCAN) {
    for (const file of sources(path.join(root, base))) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      for (const s of firstParenByParses(fs.readFileSync(file, 'utf8'))) {
        const key = `${rel} | ${s}`;
        if (all || !EXCEPTIONS.has(key)) out.push(key);
      }
    }
  }
  return out;
}

// The reproduction: the parse before 5430ef5e, word for word, and the source line it came from.
function oldAddedDuringTrack(task, { notByOwner = false } = {}) {
  const out = [];
  for (const r of task?.remarks ?? []) {
    const s = String(r ?? '');
    const at = s.indexOf(OFA.FILES_ADDED_PREFIX);
    if (at < 0) continue;
    const tail = s.slice(at + OFA.FILES_ADDED_PREFIX.length);
    const by = /\(by ([^)]*)\)\s*$/.exec(tail)?.[1] ?? '';
    if (notByOwner && /^owner\b/i.test(by.trim())) continue;
    const rest = tail.replace(/\s*\(by [^)]*\)\s*$/, '');
    for (const p of OFA.splitFiles(rest)) if (!out.includes(p)) out.push(p);
  }
  return out;
}
const BUGGY_SOURCE = "    const by = /\\(by ([^)]*)\\)\\s*$/.exec(tail)?.[1] ?? '';\n    const rest = tail.replace(/\\s*\\(by [^)]*\\)\\s*$/, '');\n";
const FIXED_SOURCE = "    const cut = tail.endsWith(')') ? tail.lastIndexOf(' (by ') : -1;\n";

const FILES = ['src/a.js', 'src/b.js'];
const ANSWER = 'owner (answer to Q-X-FILES)';
const remark = (by) => OFA.addedRemark(FILES, { by });

test('the reproduction: the old first-")" parse misreads an owner answer\'s add, the source check catches its shape', () => {
  const task = { remarks: [remark(ANSWER)] };
  assert.deepEqual(oldAddedDuringTrack(task, { notByOwner: true }), ['src/a.js', `src/b.js (by ${ANSWER})`]);
  assert.deepEqual(firstParenByParses(BUGGY_SOURCE), ['\\(by ([^)]', '\\(by [^)]']);
  assert.deepEqual(firstParenByParses(FIXED_SOURCE), []);
  assert.deepEqual(firstParenByParses('const by = /\\(by\\s+([^)]*)\\)$/.exec(s);\n').length, 1);
});

test('every writer\'s "(by <who>)" round-trips, nested parentheses included', () => {
  for (const by of ['track', 'owner', ANSWER, 'auto-grant', 'owner (answer to Q-1 (round 2))']) {
    assert.deepEqual(OFA.addedDuringTrack({ remarks: [remark(by)] }), FILES, `by ${by}`);
  }
});

test('notByOwner drops the owner\'s adds, an owner answer\'s too, and keeps the track\'s', () => {
  const task = { remarks: [remark(ANSWER), OFA.addedRemark(['src/c.js'], { by: 'track' }), OFA.addedRemark(['src/d.js'], { by: 'owner' })] };
  assert.deepEqual(OFA.addedDuringTrack(task, { notByOwner: true }), ['src/c.js']);
  assert.deepEqual(OFA.addedDuringTrack(task), [...FILES, 'src/c.js', 'src/d.js']);
});

test('no "(by <who>)" tail is parsed up to the first ")" (cut at the last " (by ")', () => {
  const found = findings();
  assert.deepEqual(
    found,
    [],
    `a "(by <who>)" remark tail parsed with [^)] (<who> can hold parentheses, "owner (answer to Q-X)"; cut at ` +
      `tail.lastIndexOf(' (by '), or list it in EXCEPTIONS with a reason):\n${found.join('\n')}`,
  );
});

// skip-ok: GATE19_ROOT is set by hand only, for a red-first run on older code, which has other exceptions
test('every exception still matches a parse in the tree (a fixed site leaves the list)', { skip: !!process.env.GATE19_ROOT }, () => {
  const seen = new Set(findings(REPO, { all: true }));
  const stale = [...EXCEPTIONS.keys()].filter((k) => !seen.has(k));
  assert.deepEqual(stale, [], `exceptions with no parse left (remove them):\n${stale.join('\n')}`);
});
