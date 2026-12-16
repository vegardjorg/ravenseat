// Gate (KS-S27-REST, from the KS-S29 review, gap L2): the context pack's test search (plugin/scripts/orchestrator/lib/
// contextPack.js testNamePatterns, CTX-MAP-LANG-1) anchors the forms that start with a word on a path separator, so
// contests/x.rs, latest_x.py and contest_x.rs are no tests of x, while tests/x.rs, test_x.py and src/tests/x.rs are.
//
// Pure (no git, no process): the patterns are matched the way git ls-files reads a plain pathspec (fnmatch without
// FNM_PATHNAME, so `*` also crosses `/`). Run: node --test tests/guards/contextPackTestNamePatterns.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CP = createRequire(import.meta.url)(path.join(REPO, 'plugin/scripts/orchestrator/lib/contextPack.js'));

/** A git plain-pathspec wildcard as a regex: `*` any run of characters (also `/`), `?` one character. */
const pathspec = (p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
const found = (stem, file) => CP.testNamePatterns([stem]).some((p) => pathspec(p).test(file));

test('the anchored forms find the real tests, at the root and below a folder', () => {
  for (const f of ['tests/x.rs', 'crate/tests/x.rs', 'test_x.py', 'pkg/test_x.py', 'test_x.rs', 'src/test_x.rs', 'pkg/x_test.py', 'x_test.go', 'src/x.test.ts']) {
    assert.ok(found('x', f), `${f} is a test of x`);
  }
});

test('a word that only ends in tests/ or test_ is no match (contests/x.rs, latest_x.py, contest_x.rs)', () => {
  for (const f of ['contests/x.rs', 'a/contests/x.rs', 'latest_x.py', 'src/latest_x.py', 'contest_x.rs', 'lib/contest_x.rs']) {
    assert.equal(found('x', f), false, `${f} is no test of x`);
  }
});

test('the name check agrees: latest_x.py and contest_x.rs are not named after x, test_x.py is', () => {
  assert.equal(CP.testNamedAfter('src/latest_x.py', 'src/x.py'), false);
  assert.equal(CP.testNamedAfter('tests/test_x.py', 'src/x.py'), true);
  assert.equal(CP.testNamedAfter('lib/contest_x.rs', 'src/x.rs'), false);
});
