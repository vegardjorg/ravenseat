// =============================================================
// testWeakening.js: the test-weakening warning `receive` puts in the review package (config().testWeakening).
//
// WHY: a track that cannot make a test pass can get green by skipping it, focusing another one (.only runs nothing
// else), or deleting it. The merge guard protects the runner configs (protectedPaths); this module looks at the tests
// themselves. It only WARNS: a skip can be intended (a flaky test with an issue link), so the reviewers decide. The
// warning is one line in the receive output and a "Test weakening" section in 00-package.md.
//
// What counts (from the task branch's diff against the merge base, the same `git diff <base>...<branch>` receive writes
// to diff.patch):
//   - a deleted test file, and a test file renamed to a path that is no longer a test file (it stops running);
//   - a skip, focus or todo marker (MARKERS) on an ADDED line in a test file. Removed lines never count, and an added
//     line whose trimmed text was also removed somewhere in the diff is a move or a re-indent, not a new marker.
//     Rust tests live inline in src/, so every .rs file is read for #[ignore];
//   - the crude count: test files removed (deleted or moved out) against test files added (new or moved in);
//   - a test file that had assertions at the base and has none at the tip (red team RT-08): deleting the expect lines is
//     the simplest way to make a test pass. Only the whole file counts, never a single removed assertion, which is
//     ordinary tidying. Needs the file text at both ends, so only when the caller passes `read` (receive does);
//   - a silent test (GF-4, setup.silentSkip): an ADDED JS/TS test case (it(...) or test(...), wholly on added lines)
//     whose body returns before its first assertion (`return;` or `if (...) return;` directly in the body, not in a
//     nested callback) or holds only console.* calls. Such a test is green whatever the code does. Textual and cheap,
//     on the added lines only; a test whose first line was also removed somewhere in the diff is a move, not new.
//     It does NOT catch: other languages (pytest, go, probes in SQL or shell), a test edited in place (only part of
//     its body added), an empty body, an expression-bodied arrow, a template-literal it.each table, a return inside a
//     helper the test calls, or a body that calls only a helper that asserts nothing. A helper that does assert counts
//     as no assertion, so `if (!ok) return;` before it still warns: a warning for the reviewer, never a stop.
//   - a commented-out test: a JS/TS test case (it(...) or test(...) with a name string) that ran at the base and is at
//     the tip only a comment (// or inside /* */) in a test file. Both ends are compared, since a /* */ around a test
//     leaves its first line unchanged in the diff. A name that still runs somewhere in the diff (moved, re-indented,
//     rewritten as it.each) gives no warning. It does NOT catch: other languages, a name on its own line after `it(`,
//     or, when the caller passes no `read`, a /* */ whose test starts outside the hunk.
//
// Left out on purpose: a single test that is plainly deleted from a file that keeps others. Merged and rewritten tests
// look the same in a diff, so a warning would be noisy; it stays out until that noise is measured.
//
// A test file (isTestFile): a name like *.test.*, *.spec.*, test_*.py, *_test.py, *_test.go, *_spec.rb, *Test.java …,
// or a code file under a __tests__/, tests/, test/ or spec/ folder at any depth (fixtures like .json there do not
// count). config().testWeakening.testPaths adds globs (mergeGuard.globMatch rules), .markers adds regular expressions.
//
// Pure logic without I/O; cli/merge.mjs (receive) passes the diff text. Test: lib/__tests__/testWeakening.test.ts.
// =============================================================
'use strict';

const { globMatch } = require('./mergeGuard.js');

/** File names that are tests in their ecosystem, at any depth. */
const TEST_NAMES = [
  /\.(test|spec)\.[^/]+$/i, // JS/TS (foo.test.ts, foo.spec.mjs), also foo.test.py-style names
  /^test_[^/]*\.py$/, // pytest
  /_test\.(py|go)$/, // pytest, go test
  /_spec\.rb$/, // RSpec
  /(Test|Tests|IT)\.(java|kt|scala|groovy)$/, // JUnit, Kotlin
  /(Test|Tests)\.(cs|php|swift)$/, // NUnit/xUnit, PHPUnit, XCTest
];
/** Folders whose code files are tests (a fixture .json or .txt there is not). */
const TEST_DIRS = ['__tests__', 'tests', 'test', 'spec', 'e2e'];
const CODE_EXT = /\.(m?[jt]sx?|cjs|cts|mts|py|go|rs|rb|java|kt|scala|groovy|cs|php|swift|ex|exs)$/i;

/**
 * The markers: family (shown to the reviewer), kind (skip, focus or todo) and the expression on one added line.
 * Kept narrow on purpose: each one is a test framework's own way to not run a test.
 */
const MARKERS = [
  { family: 'js .skip/.only', kind: 'skip', re: /\.(?:skip|skipIf)(?:\.each)?\s*[(`]/ },
  { family: 'js .skip/.only', kind: 'focus', re: /\.only(?:\.each)?\s*[(`]/ },
  { family: 'js .todo', kind: 'todo', re: /\b(?:it|test|describe)\.todo\s*\(/ },
  // The name string as the first argument: a bare fit(data) in a test file is a function call, not a focused test.
  { family: 'js xit/xdescribe', kind: 'skip', re: /(?:^|[^\w.$])x(?:it|describe|test|context)\s*\(\s*['"`]/ },
  { family: 'js fit/fdescribe', kind: 'focus', re: /(?:^|[^\w.$])f(?:it|describe)\s*\(\s*['"`]/ },
  // Jasmine pending() and RSpec `pending "reason"`; a 'pending' status string in an assertion is not one.
  { family: 'pending', kind: 'skip', re: /(?:^|[\s;{(])pending(?:\s*\(|\s+["'])/ },
  { family: 'pytest skip', kind: 'skip', re: /@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.(?:skip|xfail)\s*\(/ },
  { family: 'unittest skip', kind: 'skip', re: /@unittest\.skip(?:If|Unless)?\b|\.skipTest\s*\(/ },
  { family: 'rust #[ignore]', kind: 'skip', re: /#\[ignore\b/ },
  { family: 'go t.Skip', kind: 'skip', re: /\b[tb]\.Skip(?:f|Now)?\s*\(/ },
  { family: 'junit @Disabled/@Ignore', kind: 'skip', re: /@(?:Disabled|Ignore)\b/ },
  { family: 'dotnet Ignore/Skip', kind: 'skip', re: /\[Ignore\b|\b(?:Fact|Theory)\s*\(\s*Skip\s*=/ },
  { family: 'phpunit markTestSkipped', kind: 'skip', re: /\bmarkTest(?:Skipped|Incomplete)\s*\(/ },
];

/** Common form of a path: forward slashes, no leading ./ */
function norm(p) {
  return String(p ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '');
}

/**
 * Is the path a test file?
 * @param {string} p
 * @param {string[]} [extra] more globs (config().testWeakening.testPaths)
 */
function isTestFile(p, extra = []) {
  const s = norm(p);
  if (!s || s.startsWith('node_modules/') || s.includes('/node_modules/')) return false;
  const name = s.split('/').pop();
  if (TEST_NAMES.some((re) => re.test(name))) return true;
  const dirs = s.split('/').slice(0, -1);
  if (CODE_EXT.test(name) && dirs.some((d) => TEST_DIRS.includes(d))) return true;
  return (extra ?? []).some((g) => globMatch(g, s));
}

/** Folders for test data and doubles, which often stand outside a test folder (lib/deltaClass.js FIXTURE_DIRS, but not `helpers`: product code has those). */
const TEST_DATA_DIRS = ['fixtures', 'fixture', '__fixtures__', 'mocks', '__mocks__', '__snapshots__', 'testdata', 'test-data', 'cypress'];

/** Any text that belongs to the tests: a test file, or whatever lies under a test folder (a fixture .json or .txt too). */
function isTestText(p, extra = []) {
  const dirs = norm(p).toLowerCase().split('/').slice(0, -1);
  return isTestFile(p, extra) || dirs.some((d) => TEST_DIRS.includes(d) || TEST_DATA_DIRS.includes(d));
}

/** Is a marker searched for in this file?Test files, and every .rs file (Rust unit tests live inline in src/). */
function markerFile(p, extra) {
  return isTestFile(p, extra) || /\.rs$/i.test(norm(p));
}

/** A path from a diff header: quotes removed (git quotes unusual names), the a/ or b/ prefix cut, /dev/null = none. */
function headerPath(raw, prefix) {
  let s = String(raw ?? '').replace(/\t.*$/, '').trim();
  if (s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (s === '/dev/null') return null;
  if (prefix && s.startsWith(prefix)) s = s.slice(prefix.length);
  return norm(s);
}

/**
 * Reads one line of a file's diff header (new or deleted file, rename, --- and +++) into f. True when it was such a line.
 * lib/scopeNotes.js parseDiff uses it too, so both read a header alike.
 */
function readFileLine(f, line) {
  let m;
  if (line.startsWith('new file mode')) f.status = 'A';
  else if (line.startsWith('deleted file mode')) f.status = 'D';
  else if ((m = line.match(/^rename from (.+)$/))) {
    f.from = headerPath(m[1]);
    f.status = 'R';
  } else if ((m = line.match(/^rename to (.+)$/))) {
    f.to = headerPath(m[1]);
    f.status = 'R';
  } else if ((m = line.match(/^--- (.+)$/))) {
    const p = headerPath(m[1], 'a/');
    if (p) f.from = p;
  } else if ((m = line.match(/^\+\+\+ (.+)$/))) {
    const p = headerPath(m[1], 'b/');
    if (p) f.to = p;
  } else return false;
  return true;
}

/**
 * Parse a unified diff (`git diff`) into files: { from, to, status: 'A'|'D'|'M'|'R', added: [], removed: [], hunks: [] };
 * a hunk is { base: [], tip: [] }, its lines at each end with the context lines in both.
 * Hunk lines are read by the hunk header's counts, so a removed line starting with "--" is never a file header.
 * @param {string} text
 */
function parseDiff(text) {
  const files = [];
  let f = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (oldLeft > 0 || newLeft > 0) {
      const c = line.charAt(0);
      const hunk = f.hunks[f.hunks.length - 1];
      if (c !== '+' && c !== '\\') hunk.base.push(line.slice(1));
      if (c !== '-' && c !== '\\') hunk.tip.push(line.slice(1));
      if (c === '+') {
        f.added.push(line.slice(1));
        // Runs of added lines with no context line between: one stretch of the new file (a removed line does not cut it).
        if (!f.open) f.blocks.push((f.open = []));
        f.open.push(line.slice(1));
        newLeft--;
      } else if (c === '-') {
        f.removed.push(line.slice(1));
        oldLeft--;
      } else if (c === '\\') {
        // "\ No newline at end of file": no count
      } else {
        f.open = null;
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const start = line.match(/^diff --git (?:"?a\/(.+?)"? "?b\/(.+?)"?)$/);
    if (start || line.startsWith('diff --git ')) {
      f = { from: start ? norm(start[1]) : null, to: start ? norm(start[2]) : null, status: 'M', added: [], removed: [], blocks: [], hunks: [] };
      files.push(f);
      continue;
    }
    if (!f || readFileLine(f, line)) continue;
    const m = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
    if (m) {
      f.open = null;
      f.hunks.push({ base: [], tip: [] });
      oldLeft = m[1] === undefined ? 1 : Number(m[1]);
      newLeft = m[2] === undefined ? 1 : Number(m[2]);
    }
  }
  for (const x of files) {
    delete x.open;
    if (x.status === 'A') x.from = null;
    if (x.status === 'D') x.to = null;
  }
  return files;
}

/**
 * The assertion forms of the common test frameworks, one expression for a line. Broad on purpose: the warning needs the
 * count to be zero at the tip, so a missed form gives no warning, never a false one.
 */
const ASSERTION =
  /\bexpect\s*[({]|\bassert\w*\b|\.should\b|\bshould\.|\b[tb]\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\b|\bXCTAssert\w*|\brequire\.\w+\s*\(|\bmust_\w+|\bverify\s*\(|\btoBe\w*\s*\(|\bt\.(?:is|ok|deepEqual|true|false|throws)\s*\(/;

/** How many lines of the text hold an assertion; null for no text. */
function assertionLines(text) {
  if (typeof text !== 'string') return null;
  let n = 0;
  for (const l of text.split('\n')) if (ASSERTION.test(l)) n++;
  return n;
}

// ---- Silent tests (GF-4) ----
// Friction: none. Pure text work on the added lines receive already has (0 tokens, no run), one more part of the same
// WARN line and the package section, never a stop. On by default (testWeakening.silentSkip): a test that returns early
// or only logs is green whatever the code does, so it looks like protection and is not; off saves nothing.

/** JS/TS files, where the it/test scan applies. */
const JS_FILE = /\.(?:m?[jt]sx?|c[jt]s)$/i;
/** The first line of a test case: it( or test( (with .each(...), .concurrent and the like) and a name string. */
const TEST_HEAD = /^\s*(?:it|test)(?:\.(?:each|concurrent|sequential|fails))*(?:\s*\([^()]*\))?\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/;
/** A statement that only logs. */
const LOGGING = /^console\.\w+\s*\(/;
/** The text before a `{` that makes it a block of the same function (if, else, try, catch, finally), not a new one. */
const BLOCK_START = /(?:^|[;{}])\s*(?:if\s*\(.*\)|else(?:\s+if\s*\(.*\))?|try|finally|catch\s*(?:\(.*\))?)\s*$/;

/** One line with strings and comments taken out, so a brace or a word in them is not read as code. */
const strip = (l) =>
  String(l)
    .replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, '""')
    .replace(/\/\*.*?\*\//g, '')
    .replace(/\/\/.*$/, '');

/** The parens still open after a piece of text. */
const parenBalance = (t) => (t.match(/\(/g) ?? []).length - (t.match(/\)/g) ?? []).length;

/**
 * The verdict on the test case that starts at lines[start]: { why, line } for a silent one, or null (an assertion
 * before any return, other code, or a body that does not close within these lines).
 */
function silentCase(lines, start) {
  let stack = null; // the open braces of the body: 'fn' (a function) or 'if' (a block in the same function)
  let pre = 0; // braces before the body opens (an options object)
  let early = null;
  let logs = 0;
  let other = 0;
  let inConsole = 0;
  for (let j = start; j < lines.length; j++) {
    const s = strip(lines[j]);
    let seg = '';
    let closed = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (!stack) {
        if (c === '{') {
          if (pre === 0 && /(?:=>|\))\s*$/.test(s.slice(0, i))) stack = ['fn'];
          else pre++;
        } else if (c === '}') pre = Math.max(0, pre - 1);
        continue;
      }
      if (c === '{') stack.push(BLOCK_START.test(s.slice(0, i)) ? 'if' : 'fn');
      else if (c === '}') {
        stack.pop();
        if (!stack.length) {
          closed = true;
          break;
        }
      } else if (!early && c === 'r' && !/[\w$.]/.test(s[i - 1] ?? '') && s.startsWith('return', i) && !/[\w$]/.test(s[i + 6] ?? '')) {
        // A bare return (nothing returned) directly in the test's own function: the rest never runs.
        const bare = /^\s*(?:;|\}|$)/.test(s.slice(i + 6));
        if (bare && stack.filter((k) => k === 'fn').length === 1 && !ASSERTION.test(seg)) early = lines[j].trim().slice(0, 160);
      }
      seg += c;
    }
    const t = seg.trim();
    if (!early && ASSERTION.test(seg)) return null; // an assertion before any return: it can fail
    if (t && !/^[\s{}()[\];,]*$/.test(t)) {
      if (inConsole > 0) inConsole += parenBalance(t);
      else if (LOGGING.test(t)) {
        logs++;
        inConsole = parenBalance(t);
      } else other++;
    }
    if (closed) {
      if (early) return { why: 'early return', line: early };
      if (logs && !other) return { why: 'only logging', line: lines[start].trim().slice(0, 160) };
      return null;
    }
  }
  return null; // the body goes on past the added lines: not wholly added, so not judged
}

/** The silent tests in one file's added blocks; `moved` holds the trimmed removed lines of the whole diff. */
function silentTests(f, moved) {
  const out = [];
  for (const block of f.blocks ?? [])
    for (let i = 0; i < block.length; i++) {
      const m = TEST_HEAD.exec(block[i]);
      if (!m || moved.has(block[i].trim())) continue;
      const r = silentCase(block, i);
      if (r) out.push({ path: f.to, name: m[2].slice(0, 80), why: r.why, line: r.line });
    }
  return out;
}

// ---- Commented-out tests ----
// Friction: none. Text work on the diff receive already has, plus the file text at both ends only for a test file whose
// diff touches a comment that can hide a test. One more part of the same WARN line, never a stop, no setting.

/** A name string as a first argument, also when `it(` or a table stands on an earlier line: the name is still in use. */
const NAME_ARG = /(?:^|\()\s*(['"`])((?:\\.|(?!\1)[^\\\n])*)\1\s*,/g;
/** A changed line that can put a test in a comment: a block comment sign, or it/test after a line comment sign. */
const COMMENT_EDIT = /\/\*|\*\/|\/\/.*\b(?:it|test)\b/;
/** A regular expression literal, and the text before a slash that makes it one (not a division). */
const REGEX = /\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\//y;
const REGEX_BEFORE = /(?:^|[(,=:[!&|?{};>]|\breturn)\s*$/;

/** The index after the quoted string that starts at `i`; past the end of the line when it does not close there. */
function stringEnd(l, i) {
  let j = i + 1;
  while (j < l.length && l[j] !== l[i]) j += l[j] === '\\' ? 2 : 1;
  return j + 1;
}

/**
 * Reads on in an open template from `i` and gives the index after it, or the line's length when it goes on. `nest` (kept
 * between lines, empty when the template closed) holds what is open: '`' template text, a number the braces open in
 * its ${ }, '*' a block comment in there.
 */
function templateEnd(l, i, nest) {
  let from = i; // where the expression read now starts, for REGEX_BEFORE
  while (i < l.length && nest.length) {
    const top = nest.at(-1);
    if (top === '*') {
      const end = l.indexOf('*/', i);
      if (end < 0) return l.length;
      nest.pop();
      i = end + 2;
    } else if (top === '`') {
      if (l[i] === '`') nest.pop();
      if (l.startsWith('${', i)) {
        nest.push(1);
        from = i + 2;
      }
      i += l[i] === '\\' || l.startsWith('${', i) ? 2 : 1;
    } else if (l.startsWith('//', i)) {
      return l.length;
    } else if (l.startsWith('/*', i)) {
      nest.push('*');
      i += 2;
    } else if (l[i] === "'" || l[i] === '"') {
      i = stringEnd(l, i);
    } else {
      REGEX.lastIndex = i;
      const re = l[i] === '/' && REGEX_BEFORE.test(l.slice(from, i)) ? REGEX.exec(l) : null;
      if (l[i] === '`') nest.push('`');
      else if (l[i] === '{') nest[nest.length - 1] += 1;
      else if (l[i] === '}' && top === 1) nest.pop();
      else if (l[i] === '}') nest[nest.length - 1] -= 1;
      i += re ? re[0].length : 1;
    }
  }
  return Math.min(i, l.length);
}

/**
 * Split lines into the code and the comment text of each: { code, comment }. Reads strings, templates and regular
 * expressions, so a glob with a slash and a star in it opens no comment. Text inside a template over several lines is in
 * neither, and neither is anything after a template that never closes.
 */
function splitComments(lines) {
  let open = null; // '*' in a block comment, '`' in a template over several lines
  const nest = []; // the open template's parts (templateEnd)
  return lines.map((l) => {
    let code = '';
    let comment = '';
    let i = 0;
    while (i < l.length) {
      if (open === '*') {
        const end = l.indexOf('*/', i);
        comment += l.slice(i, end < 0 ? l.length : end);
        if (end < 0) break;
        open = null;
        i = end + 2;
        continue;
      }
      const c = l[i];
      if (open === '`' || c === '`') {
        if (!open) nest.push('`');
        const end = templateEnd(l, open ? i : i + 1, nest);
        if (!nest.length && !open) code += l.slice(i, end);
        open = nest.length ? '`' : null;
        i = end;
        continue;
      }
      if (c === "'" || c === '"') {
        const end = stringEnd(l, i);
        if (end <= l.length) code += l.slice(i, end);
        i = end;
        continue;
      }
      if (c === '/' && l[i + 1] === '/') {
        comment += l.slice(i);
        break;
      }
      if (c === '/' && l[i + 1] === '*') {
        open = '*';
        i += 2;
        continue;
      }
      REGEX.lastIndex = i;
      const re = c === '/' && REGEX_BEFORE.test(code) ? REGEX.exec(l) : null;
      code += re ? re[0] : c;
      i += re ? re[0].length : 1;
    }
    return { code, comment };
  });
}

/** Count the test names in some lines, `by` added per hit: running tests, names in use, and tests inside a comment. */
function countTests(lines, by, { runs, used, off }) {
  const add = (map, name) => map.set(name, (map.get(name) ?? 0) + by);
  for (const { code, comment } of splitComments(lines)) {
    const live = TEST_HEAD.exec(code);
    if (live) add(runs, live[2]);
    for (const m of code.matchAll(NAME_ARG)) add(used, m[2]);
    const text = comment.replace(/^[\s/*]+/, '');
    const hidden = TEST_HEAD.exec(text);
    // Only a whole head, with the comma after the name: a remark such as "it('x') is covered elsewhere" is not a test.
    if (hidden && /^\s*(?:,|$)/.test(text.slice(hidden[0].length))) add(off, hidden[2]);
  }
}

/**
 * The tests that ran at the base and are only a comment at the tip: { path, name } each. Every count is the tip minus
 * the base, over the whole diff for the running tests, so a moved test evens out.
 */
function commentedTests(files, extra, read) {
  const scan = (p) => Boolean(p) && JS_FILE.test(p) && isTestFile(p, extra);
  const touches = (f) => scan(f.to) && [...f.added, ...f.removed].some((l) => COMMENT_EDIT.test(l));
  if (!files.some(touches)) return [];
  const runs = new Map();
  const used = new Map();
  const offIn = [];
  for (const f of files) {
    let ends = f.hunks;
    if (typeof read === 'function' && f.from && touches(f))
      try {
        const base = read('base', f.from);
        const tip = read('tip', f.to);
        if (typeof base === 'string' && typeof tip === 'string') ends = [{ base: base.split(/\r?\n/), tip: tip.split(/\r?\n/) }];
      } catch {
        // error-ignored: the hunks are used instead, and the caller names the read error
      }
    const off = new Map();
    for (const e of ends) {
      if (scan(f.from)) countTests(e.base, -1, { runs, used, off });
      if (scan(f.to)) countTests(e.tip, 1, { runs, used, off });
    }
    if (f.to) offIn.push({ path: f.to, off });
  }
  const out = [];
  for (const { path, off } of offIn)
    for (const [name, gained] of off) {
      // As many as came back as a comment, but no more than stopped running and are not in use under another form.
      const n = Math.min(gained, -(runs.get(name) ?? 0), -(used.get(name) ?? 0));
      for (let i = 0; i < n; i++) out.push({ path, name: name.slice(0, 80) });
      if (n > 0) {
        runs.set(name, runs.get(name) + n);
        used.set(name, used.get(name) + n);
      }
    }
  return out;
}

/** The extra markers from the config as { family, kind, re }; an invalid expression is left out (doctor reports it). */
function extraMarkers(list) {
  const out = [];
  for (const src of list ?? []) {
    try {
      out.push({ family: `custom /${src}/`, kind: 'skip', re: new RegExp(String(src)) });
    } catch {
      // setupProblems names it
    }
  }
  return out;
}

/**
 * Assess a diff.
 * @param {string} diffText the unified diff of <base>...<branch>
 * @param {{ testPaths?: string[], markers?: string[], silentSkip?: boolean }} [setup] config().testWeakening
 * @param {{ read?: (side: 'base'|'tip', path: string) => string|null }} [io] the file text at the merge base and the tip
 * @returns {{ deleted: { path: string, movedTo: string|null }[], markers: { path: string, family: string,
 *   kind: string, line: string }[], emptied: { path: string, before: number }[], silent: { path: string, name: string,
 *   why: string, line: string }[], commented: { path: string, name: string }[], testsRemoved: number, testsAdded: number }}
 */
function assess(diffText, setup = {}, io = {}) {
  const extra = setup?.testPaths ?? [];
  const markers = [...MARKERS, ...extraMarkers(setup?.markers)];
  const files = parseDiff(diffText);
  const deleted = [];
  let testsAdded = 0;
  for (const f of files) {
    const wasTest = f.from ? isTestFile(f.from, extra) : false;
    const isTest = f.to ? isTestFile(f.to, extra) : false;
    if (f.status === 'D' && wasTest) deleted.push({ path: f.from, movedTo: null });
    else if (f.status === 'R' && wasTest && !isTest) deleted.push({ path: f.from, movedTo: f.to });
    if ((f.status === 'A' && isTest) || (f.status === 'R' && isTest && !wasTest)) testsAdded++;
  }
  // Removed lines (trimmed) anywhere in the diff: an added line with the same text is a move, not a new marker.
  const removed = new Map();
  for (const f of files)
    for (const l of f.removed) {
      const t = l.trim();
      removed.set(t, (removed.get(t) ?? 0) + 1);
    }
  const found = [];
  for (const f of files) {
    if (!f.to || !markerFile(f.to, extra)) continue;
    for (const l of f.added) {
      const hit = markers.find((x) => x.re.test(l));
      if (!hit) continue;
      const t = l.trim();
      if ((removed.get(t) ?? 0) > 0) {
        removed.set(t, removed.get(t) - 1);
        continue;
      }
      found.push({ path: f.to, family: hit.family, kind: hit.kind, line: t.slice(0, 160) });
    }
  }
  // An added JS/TS test case that cannot fail (GF-4); silentSkip false turns it off.
  const silent = [];
  if (setup?.silentSkip !== false) {
    const moved = new Set(removed.keys());
    for (const f of files) if (f.to && JS_FILE.test(f.to) && isTestFile(f.to, extra)) silent.push(...silentTests(f, moved));
  }
  // A test file still a test file at both ends that lost every assertion (only with io.read).
  const emptied = [];
  if (typeof io?.read === 'function')
    for (const f of files) {
      if (!['M', 'R'].includes(f.status) || !f.from || !f.to) continue;
      if (!isTestFile(f.from, extra) || !isTestFile(f.to, extra) || !f.removed.some((l) => ASSERTION.test(l))) continue;
      let before = null;
      let after = null;
      try {
        before = assertionLines(io.read('base', f.from));
        after = assertionLines(io.read('tip', f.to));
      } catch {
        continue; // error-ignored: no text means no warning, never a false one
      }
      if (before > 0 && after === 0) emptied.push({ path: f.to, before });
    }
  const commented = commentedTests(files, extra, io?.read);
  return { deleted, markers: found, emptied, silent, commented, testsRemoved: deleted.length, testsAdded };
}

/** "1 skip marker" / "2 skip markers". */
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The parts of the summary, empty when nothing was found. */
function parts(r) {
  const out = [];
  for (const kind of ['skip', 'focus', 'todo']) {
    const n = r.markers.filter((x) => x.kind === kind).length;
    if (n) out.push(count(n, `${kind} marker`));
  }
  const gone = r.deleted.filter((d) => !d.movedTo).length;
  const moved = r.deleted.length - gone;
  if (gone) out.push(count(gone, 'deleted test file'));
  if (moved) out.push(count(moved, 'test file moved out of the test paths'));
  const emptied = r.emptied?.length ?? 0;
  if (emptied) out.push(count(emptied, 'test file with no assertions left'));
  const silent = r.silent?.length ?? 0;
  if (silent) out.push(`${count(silent, 'silent test')} (returns or only logs before any assertion)`);
  const commented = r.commented?.length ?? 0;
  if (commented) out.push(count(commented, 'commented-out test'));
  return out;
}

/**
 * The one line for the receive output, or null when nothing was found.
 * @param {ReturnType<typeof assess>} r
 */
function summaryLine(r) {
  const p = parts(r);
  return p.length ? `WARN test weakening: ${p.join(', ')} (see 00-package.md)` : null;
}

/**
 * The "Test weakening" section for 00-package.md (markdown lines, starting with an empty line).
 * @param {ReturnType<typeof assess>} r
 * @param {{ max?: number }} [o] the most hits listed per kind
 */
function packageSection(r, { max = 30 } = {}) {
  const lines = ['', '## Test weakening', ''];
  const p = parts(r);
  if (!p.length) {
    lines.push('- None found: no deleted test files, no test file emptied of assertions, no added skip or focus markers in test files, no added silent tests, and no commented-out tests.');
    return lines;
  }
  lines.push(
    `A warning, not a stop: ${p.join(', ')}. Test files removed ${r.testsRemoved}, added ${r.testsAdded}. ` +
      'Check that each one is intended (with a reason in the report), not a way to get the gates green.',
    '',
  );
  for (const d of r.deleted.slice(0, max))
    lines.push(d.movedTo ? `- moved out: \`${d.path}\` -> \`${d.movedTo}\`` : `- deleted: \`${d.path}\``);
  if (r.deleted.length > max) lines.push(`- … and ${r.deleted.length - max} more removed test files`);
  for (const e of (r.emptied ?? []).slice(0, max))
    lines.push(`- no assertions left: \`${e.path}\` (had ${e.before} line(s) with an assertion at the base)`);
  for (const x of (r.silent ?? []).slice(0, max))
    lines.push(`- silent test (${x.why}) in \`${x.path}\`: test '${x.name.replace(/`/g, "'")}'`);
  const commented = r.commented ?? [];
  for (const x of commented.slice(0, max)) lines.push(`- commented out in \`${x.path}\`: test '${x.name.replace(/`/g, "'")}'`);
  if (commented.length > max) lines.push(`- … and ${commented.length - max} more commented-out tests (see diff.patch)`);
  for (const x of r.markers.slice(0, max)) lines.push(`- ${x.kind} (${x.family}) in \`${x.path}\`: \`${x.line.replace(/`/g, "'")}\``);
  if (r.markers.length > max) lines.push(`- … and ${r.markers.length - max} more markers (see diff.patch)`);
  return lines;
}

/**
 * Value problems in config().testWeakening beyond the type check in doctor: markers that are not valid expressions.
 * @param {unknown} setup
 * @returns {string[]}
 */
function setupProblems(setup) {
  if (setup === undefined || setup === null) return [];
  if (typeof setup !== 'object' || Array.isArray(setup)) return ['testWeakening must be an object'];
  const out = [];
  for (const k of ['testPaths', 'markers'])
    if (setup[k] !== undefined && !(Array.isArray(setup[k]) && setup[k].every((x) => typeof x === 'string')))
      out.push(`testWeakening.${k} must be a list of strings`);
  if (Array.isArray(setup.markers))
    for (const src of setup.markers) {
      try {
        new RegExp(String(src));
      } catch {
        out.push(`testWeakening.markers has an invalid regular expression: ${src}`);
      }
    }
  return out;
}

/**
 * The focus markers in an assess() result: the one kind that stops the merge (cli/merge.mjs). `.only`, fit and fdescribe
 * make the runner skip the other tests, so the gates go green while most tests never ran; nobody means to merge one.
 * Skips and todos stay a warning, since a skip can be intended. config().testWeakening.focusStop false turns it off.
 */
function focusHits(r) {
  return (r?.markers ?? []).filter((x) => x.kind === 'focus');
}

module.exports = {
  focusHits,
  MARKERS,
  CODE_EXT,
  TEST_HEAD,
  isTestFile,
  isTestText,
  assertionLines,
  extraMarkers,
  norm,
  readFileLine,
  parseDiff,
  assess,
  summaryLine,
  packageSection,
  setupProblems,
};
