// Gate GATE-6: every vi.useFakeTimers() call in the vitest suite names its timers with a literal `toFake` list that
// leaves setImmediate out, because the shared setup (tests/orchestrator/__tests__/yieldBetweenTests.setup.mjs) awaits a
// real setImmediate in an afterEach after every test: with setImmediate faked that promise never settles, the hook hangs
// to its timeout and the whole file goes red (or stalls the gate) with every test of its own green.
// vitest 3's default toFake includes setImmediate, so a bare vi.useFakeTimers() (or options without toFake) is the bug.
// Seen in TIP-1 (tests/orchestrator/lib/__tests__/queueBoardTips.test.ts:42, fixed before its commit 5b35b68d): a plain
// vi.useFakeTimers() in beforeAll hung the shared afterEach yield; the fix names ['setTimeout', 'clearTimeout', 'Date'].
//
// A static check over the source text (no network, no git, no vitest run, well under a second). It scans the code files
// under tests/ (but not tests/guards, which runs under node --test), bench/, scripts/ and eslint-rules/, skipping
// comment lines. A minimal reproduction of the bug is kept below as a fixture, so the check is shown red on every run.
// Out of reach of a text check: a toFake list built at run time (a variable is flagged: inline the list or add an
// exception). Exceptions only in EXCEPTIONS, one reason each.
//
// Run: node --test tests/guards/fakeTimersKeepSetImmediate.test.mjs
// GATE6_ROOT points the scan at another copy of the repo's test folders, only for the red-first run on the code before
// the fix; the check says so on stderr, so a stray variable cannot quietly swap the tree under test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
function rootUnderTest(env = process.env) {
  if (!env.GATE6_ROOT) return REPO;
  console.error(`fakeTimersKeepSetImmediate: GATE6_ROOT is set, scanning ${env.GATE6_ROOT} instead of this tree`);
  return path.resolve(env.GATE6_ROOT);
}
const ROOT = rootUnderTest();
const SCAN_DIRS = ['tests', 'bench', 'scripts', 'eslint-rules'];
const SKIP_DIRS = new Set(['node_modules', '.git']);
// scripts/.queue holds the queue's data, including clean-gate staging copies of the repo.
const SKIP_PATHS = new Set(['tests/guards', 'scripts/.queue']);
const CODE = /\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/;

/** `<repo-relative file>:<line>` entries that may fake setImmediate, each with a reason. */
const EXCEPTIONS = new Map([]);

const CALL = /\b(?:vi|vitest)\s*\.\s*useFakeTimers\s*\(/g;

/** The text between the call's parentheses (balanced, strings skipped), or null when it does not close. */
function argsAt(src, open) {
  let depth = 1;
  let quote = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return src.slice(open, i);
  }
  return null;
}

/** Why the call's arguments fake setImmediate (or may), or null when they keep it real. */
export function problemOf(args) {
  const text = args.trim();
  if (!text) return 'vi.useFakeTimers() without arguments fakes setImmediate (vitest 3 default toFake)';
  const m = /\btoFake\s*:\s*/.exec(text);
  if (!m) return 'options without toFake fake setImmediate (vitest 3 default toFake)';
  const rest = text.slice(m.index + m[0].length);
  if (!rest.startsWith('[')) return 'toFake is not a literal list, so the check cannot see that setImmediate stays real';
  const end = rest.indexOf(']');
  if (end < 0) return 'toFake list does not close';
  if (/['"`]setImmediate['"`]/.test(rest.slice(0, end))) return "toFake names 'setImmediate'";
  return null;
}

/** Comment lines blanked (kept as empty lines, so line numbers stay right). */
const withoutComments = (src) =>
  src
    .split('\n')
    .map((l) => (/^\s*(?:\/\/|\/\*|\*)/.test(l) ? '' : l))
    .join('\n');

/** `{ line, problem }` for each call in `src` that fakes setImmediate. */
export function findings(src) {
  const code = withoutComments(src);
  const out = [];
  for (const m of code.matchAll(CALL)) {
    const open = m.index + m[0].length;
    const args = argsAt(code, open);
    const problem = args == null ? 'the call does not close' : problemOf(args);
    if (problem) out.push({ line: code.slice(0, m.index).split('\n').length, problem });
  }
  return out;
}

function codeFiles(dir, rel, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out; // a scan folder missing from this tree has nothing to check
  }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !SKIP_PATHS.has(r)) codeFiles(path.join(dir, e.name), r, out);
    } else if (CODE.test(e.name)) out.push(r);
  }
  return out;
}

// The original bug (TIP-1) and the shapes around it, as a minimal reproduction.
const BUGGY = `beforeAll(() => {
  vi.useFakeTimers();
  load();
});`;
const BUGGY_OPTIONS = 'beforeEach(() => { vi.useFakeTimers({ now: 0 }); });';
const BUGGY_LISTED = "vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });";
const BUGGY_VARIABLE = 'vi.useFakeTimers({ toFake: TIMERS });';
const FIXED = `beforeAll(() => {
  // a bare vi.useFakeTimers() here would fake setImmediate
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  load();
});`;

test('the reproduction: a bare vi.useFakeTimers() is caught, the fixed shape passes', () => {
  assert.deepEqual(
    findings(BUGGY).map((f) => f.line),
    [2],
  );
  assert.deepEqual(findings(FIXED), []);
});

test('the reproduction, other shapes: options without toFake, setImmediate listed, a list in a variable', () => {
  assert.equal(findings(BUGGY_OPTIONS).length, 1);
  assert.match(findings(BUGGY_LISTED)[0].problem, /setImmediate/);
  assert.match(findings(BUGGY_VARIABLE)[0].problem, /literal list/);
});

test('no test file fakes setImmediate under the shared afterEach yield', () => {
  const bad = [];
  const seen = new Set();
  for (const top of SCAN_DIRS) {
    for (const rel of codeFiles(path.join(ROOT, top), top, [])) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      if (!src.includes('useFakeTimers')) continue;
      for (const f of findings(src)) {
        const key = `${rel}:${f.line}`;
        seen.add(key);
        if (!EXCEPTIONS.has(key)) bad.push(`${key}: ${f.problem}`);
      }
    }
  }
  assert.deepEqual(
    bad,
    [],
    'Name the timers the code under test uses, for example vi.useFakeTimers({ toFake: [\'setTimeout\', \'clearTimeout\', \'Date\'] }): ' +
      'the shared afterEach in yieldBetweenTests.setup.mjs waits on a real setImmediate.',
  );
  const stale = [...EXCEPTIONS.keys()].filter((k) => !seen.has(k));
  assert.deepEqual(stale, [], 'an exception that no longer matches a call: remove it');
});
