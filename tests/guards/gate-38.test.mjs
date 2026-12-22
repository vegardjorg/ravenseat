// Gate GATE-38: an inline style written as an attribute in the board's browser code. The board is served with
// `style-src 'self'` (queue-board.mjs), so a style attribute is refused: el(tag, { style: '...' }) ends in
// setAttribute('style', ...), and the browser drops it with a CSP error. The element then looks as if the style was
// never there (BOARD-QA-1912-1: the Dependencies chain pill had `hidden: true, style: 'display: none'` at
// plugin/scripts/orchestrator/queue-board/graph.js:849; the fix uses only the hidden attribute plus a [hidden] rule).
//
// How: every .js, .mjs and .html file under plugin/scripts/orchestrator/queue-board is scanned for three shapes: an
// object key `style:` (the attrs object of el() or mk()), setAttribute('style', ...), and a style="..." attribute in
// markup. Comment lines are skipped. CSSOM writes (x.style.display = 'none') pass: CSP does not cover them.
// Static, no child process, no network: a directory walk and a regex, well under a second.
//
// Not caught: a style key built at run time (attrs[name] = ... with name === 'style'), or one spread in from a variable.
//
// Run: node --test tests/guards/gate-38.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BOARD = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'queue-board');

/**
 * Known sites that may keep an inline style, each with its reason. Key: repo-relative path and the trimmed line text
 * (not the line number, so an edit above it does not break the list).
 */
const EXCEPTIONS = new Map([]);

const SKIP_DIRS = new Set(['node_modules', '.git', 'tests', '__tests__', 'fixtures', 'test', 'vendor']);
const SOURCE = /\.(mjs|cjs|js|html)$/;
const TEST_FILE = /\.(test|spec)\.(mjs|cjs|js)$/;

function* sourceFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* sourceFiles(full);
    } else if (SOURCE.test(e.name) && !TEST_FILE.test(e.name)) yield full;
  }
}

/**
 * An object key `style` (bare or quoted) followed by a colon, at the start of a line or after `{` or `,` (an object
 * literal), so a longer name (fontStyle:, styles:) and prose in a string ('menu style: the name') pass. The number
 * format styles of Intl.NumberFormat ({ style: 'currency' }) are no CSS and pass too.
 */
const STYLE_KEY = /(?:^|[{,])\s*(?:style|'style'|"style")\s*:(?!:|\s*['"`](?:currency|percent|unit|decimal)['"`])/i;
// HTML attribute names have no case: setAttribute('STYLE') and <p STYLE="..."> are refused the same way.
const SET_STYLE = /setAttribute\(\s*['"`]style['"`]/i;
const STYLE_ATTR = /\sstyle\s*=\s*\\?['"]/i;

/** The inline-style sites in `text`. Each: { line (1-based), text }. */
function inlineStyleSites(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    const code = line.replace(/\s\/\/\s.*$/, '');
    if (STYLE_KEY.test(code) || SET_STYLE.test(code) || STYLE_ATTR.test(code)) out.push({ line: i + 1, text: line.trim() });
  });
  return out;
}

test('reproduction: the original chain pill (graph.js:849 before BOARD-QA-1912-1) is flagged', () => {
  const original = [
    "    statusEl = el('p', {",
    "      class: 'graph-chain-status graph-chain-pill',",
    "      role: 'status',",
    "      'aria-live': 'polite',",
    '      hidden: true,',
    "      style: 'display: none',",
    '    });',
  ].join('\n');
  assert.deepEqual(inlineStyleSites(original), [{ line: 6, text: "style: 'display: none'," }]);
  assert.equal(inlineStyleSites("x.setAttribute('style', 'display:none');").length, 1);
  assert.equal(inlineStyleSites("x.setAttribute('STYLE', 'display:none');").length, 1);
  assert.equal(inlineStyleSites("const a = el('div', { 'style': 'color: red' });").length, 1);
  assert.equal(inlineStyleSites("el('p', { STYLE: 'color: red' });").length, 1);
  assert.equal(inlineStyleSites('main.innerHTML = \'<p STYLE="color:red">x</p>\';').length, 1);
  assert.equal(inlineStyleSites('main.innerHTML = \'<p style="color:red">x</p>\';').length, 1);
});

test('near misses pass: the hidden attribute, a class, CSSOM writes, longer key names and comments', () => {
  const ok = [
    "statusEl = el('p', { class: 'graph-chain-status', hidden: true });",
    'statusEl.hidden = !show;',
    "statusEl.style.display = show ? '' : 'none';",
    "bar.style.setProperty('--w', `${w}%`);",
    "const t = { fontStyle: 'italic', styles: [], lineStyle: 1 };",
    "x.setAttribute('class', 'muted');",
    "n.toLocaleString('en', { style: 'currency', currency: 'USD' });",
    "n.toLocaleString('en', { style: 'percent' });",
    "n.toLocaleString('en', { style: 'unit', unit: 'byte' });",
    "n.toLocaleString('en', { style: 'decimal' });",
    '// no inline style: style: is refused by the CSP',
    " * el('p', { style: 'x' }) is refused",
    "const s = 'the B23 menu style: the name';",
  ];
  for (const t of ok) assert.deepEqual(inlineStyleSites(t), [], t);
});

test('queue-board.mjs still serves the board with style-src self (the reason for this gate)', () => {
  const src = fs.readFileSync(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'queue-board.mjs'), 'utf8');
  assert.match(src, /style-src 'self';/, "the board CSP no longer has style-src 'self': revisit GATE-38");
});

test('no board browser file writes an inline style attribute (refused by style-src self)', () => {
  const found = [];
  const used = new Set();
  for (const file of sourceFiles(BOARD)) {
    const rel = path.relative(REPO, file).split(path.sep).join('/');
    for (const s of inlineStyleSites(fs.readFileSync(file, 'utf8'))) {
      const key = `${rel}|${s.text}`;
      if (EXCEPTIONS.has(key)) used.add(key);
      else found.push(`${rel}:${s.line}: ${s.text}`);
    }
  }
  assert.deepEqual(
    found,
    [],
    "An inline style in the board's browser code is refused by the board CSP (style-src 'self'): el(..., { style }) " +
      "and setAttribute('style') are dropped by the browser. Use the hidden attribute or a class in board.css instead, " +
      'or add the site to EXCEPTIONS in tests/guards/gate-38.test.mjs with a reason.',
  );
  const stale = [...EXCEPTIONS.keys()].filter((k) => !used.has(k));
  assert.deepEqual(stale, [], 'EXCEPTIONS entries that no longer match a site: remove them');
});
