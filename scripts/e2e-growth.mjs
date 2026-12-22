// =============================================================
// scripts/e2e-growth.mjs: a new test in a slow end-to-end file needs a reason (E2E-GROWTH-GUARD-1).
//
// Why: the slowest E2E files (mergeOnce 594 s, reviewItemsFlow 525 s, queueTimedOutMerge 415 s; test audit 18.12) grow
// because fix rounds add each small edge case as one more full project()+receive+merge test instead of a 1 ms unit test.
//
// What: `node scripts/e2e-growth.mjs --base <ref> --head <ref> [--root <dir>] [--json]` reads the diff base...head,
// takes the test files whose newest measured time is over THRESHOLD_SEC, finds the it( / test( blocks the diff adds to
// them, and prints one line per added test that has no `// e2e-ok: <reason>` comment on the line above (blank lines
// between are skipped). The time is the newest row that has the file in <dataFolder>/test-file-times.jsonl (found
// through scripts/test-runs.mjs fileTimesPath, from the main tree, since a worktree has no data folder); a file with no
// measured time falls back to its median in scripts/slow-e2e.json, else it is not checked.
//
// A finding, never a refusal (owner 18.12: no new refusals): the exit code is always 0, also on bad arguments or a git
// failure (one `E2E-GROWTH skipped:` line then). --json prints { thresholdSec, hits, skipped } instead of lines.
// Tested in scripts/__tests__/e2eGrowth.test.mjs (pure parts and run() with an injected git and reader).
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeMask } from '../eslint-rules/no-spawn-in-unit-tests.mjs';
import { fileTimesPath, readRuns } from './test-runs.mjs';

/** A test file measured over this many seconds is a slow E2E file. */
export const THRESHOLD_SEC = 100;
/** The hit line's prefix (receive's summary copies lines that start with it). */
export const PREFIX = 'E2E-GROWTH:';

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
// it( / test( at the start of a line, with modifiers such as .only, .skip, .concurrent, .each([...]) or .runIf(x).
const TEST_START = /^\s*(?:it|test)(?:\s*\.\s*[A-Za-z]+(?:\([^)]*\))?)*\s*\(\s*(?:(['"`])((?:\\.|(?!\1).)*)\1)?/;
// The same start read on the masked line (the name's string is blank there).
const TEST_CALL = /^\s*(?:it|test)(?:\s*\.\s*[A-Za-z]+(?:\([^)]*\))?)*\s*\(/;
const OK_COMMENT =/^\s*\/\/\s*e2e-ok:\s*\S/;

/** Is this path a test file? Pure. */
export function isTestFile(file) {
  return TEST_FILE.test(String(file ?? ''));
}

/**
 * The added line numbers (in the new file) per file of a unified diff (`git diff -U0` or any context). Pure.
 * @returns {Map<string, Set<number>>}
 */
export function addedLines(diffText) {
  const out = new Map();
  let file = null;
  let line = 0;
  // The old and new lines the current hunk still has: while either is left, a line is the hunk's body, so an added
  // line '++ x' (shown as '+++ x') or a removed '-- x' (shown as '--- x') is never read as a file header.
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of String(diffText ?? '').split(/\r?\n/)) {
    if (oldLeft > 0 || newLeft > 0) {
      const c = raw[0];
      if (c === '+' && newLeft > 0) {
        if (file && line) out.get(file).add(line);
        line++;
        newLeft--;
        continue;
      }
      if (c === '-' && oldLeft > 0) {
        oldLeft--;
        continue;
      }
      if (c === ' ' && oldLeft > 0 && newLeft > 0) {
        line++;
        oldLeft--;
        newLeft--;
        continue;
      }
      if (c === '\\') continue; // '\ No newline at end of file'
      oldLeft = 0; // a line the counts do not allow: the hunk ended early, read it as a header line
      newLeft = 0;
    }
    if (raw.startsWith('diff --git ')) {
      file = null;
      continue;
    }
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      if (file && !out.has(file)) out.set(file, new Set());
      continue;
    }
    if (raw.startsWith('--- ')) continue;
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hunk) {
      oldLeft = hunk[1] === undefined ? 1 : Number(hunk[1]);
      line = Number(hunk[2]);
      newLeft = hunk[3] === undefined ? 1 : Number(hunk[3]);
    }
    // anything else outside a hunk body (index, mode, '\ No newline') is skipped
  }
  return out;
}

/** The `// e2e-ok: <reason>` reason on the nearest non-blank line above `index` (0-based), or null. Pure. */
export function okReason(lines, index) {
  for (let i = index - 1; i >= 0; i--) {
    const l = String(lines[i] ?? '');
    if (!l.trim()) continue;
    return OK_COMMENT.test(l) ? l.replace(/^\s*\/\/\s*e2e-ok:\s*/, '').trim() : null;
  }
  return null;
}

/**
 * The tests a change adds to one file: each added line (1-based numbers in `added`) that starts an it( or test( block.
 * Gives [{ line, name, reason }] (reason null when there is no e2e-ok comment). Pure.
 */
export function addedTests(fileText, added) {
  const text = String(fileText ?? '');
  const lines = text.split(/\r?\n/);
  // The same lines with comments, strings and template text blanked (positions kept): a line inside a template string or
  // a block comment that reads like it( is no test start.
  const code = codeMask(text).split(/\r?\n/);
  const out = [];
  for (const n of [...(added ?? [])].sort((a, b) => a - b)) {
    if (!TEST_CALL.test(code[n - 1] ?? '')) continue;
    const m = TEST_START.exec(lines[n - 1] ?? '');
    if (!m) continue;
    out.push({ line: n, name: m[2] ?? '', reason: okReason(lines, n - 1) });
  }
  return out;
}

/**
 * Each file's newest measured time (seconds) from the test-file-times rows (newest by `time`), then the slow list's
 * medians for files no row has. A row marked `overloaded` (scripts/test-runs.mjs fileTimesRow: little free memory) counts
 * last, only for a file nothing else has: a starved machine makes a quick file look slow. Pure.
 * @returns {Map<string, number>}
 */
export function latestTimes(rows, slowList = null) {
  const out = new Map();
  const put = (f, s) => {
    if (seconds(s) != null) out.set(f, seconds(s));
  };
  const ordered = [...(rows ?? [])].filter((r) => r && r.files && typeof r.files === 'object').sort((a, b) => String(a.time).localeCompare(String(b.time)));
  // The later one wins: overloaded rows, then the slow list, then the calm rows (oldest first).
  for (const r of ordered) if (r.overloaded) for (const [f, s] of Object.entries(r.files)) put(f, s);
  for (const f of slowList?.files ?? []) if (f?.file) put(f.file, f.medianSec);
  for (const r of ordered) if (!r.overloaded) for (const [f, s] of Object.entries(r.files)) put(f, s);
  return out;
}

/** A time in seconds: a finite number or a numeric string, else null (Number(null), Number('') and Number(false) are 0). Pure. */
function seconds(v) {
  if (typeof v !== 'number' && !(typeof v === 'string' && v.trim() !== '')) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * The hits: added tests without an e2e-ok reason in test files measured over `thresholdSec`. `readAt(file)` gives the
 * file's text at the head (null when it cannot be read). Pure apart from readAt.
 */
export function growthHits(added, times, readAt, { thresholdSec = THRESHOLD_SEC } = {}) {
  const hits = [];
  for (const [file, set] of added) {
    if (!isTestFile(file) || !set.size) continue;
    const sec = times.get(file);
    if (!(sec > thresholdSec)) continue;
    const text = readAt(file);
    if (text == null) continue;
    for (const t of addedTests(text, set)) if (!t.reason) hits.push({ file, line: t.line, name: t.name, sec });
  }
  return hits;
}

/** One line per hit. Pure. */
export function hitLine(h, { thresholdSec = THRESHOLD_SEC } = {}) {
  const name = h.name ? ` "${h.name.slice(0, 120)}"` : '';
  return (
    `${PREFIX} ${h.file}:${h.line} adds test${name} to a file measured at ${Math.round(h.sec)} s (over ${thresholdSec} s): ` +
    'put the edge case in a unit test, or add "// e2e-ok: <reason>" on the line above.'
  );
}

/** The arguments: { base, head, root, json }; unknown words are ignored. Pure. */
export function parseArgs(argv) {
  const a = [...(argv ?? [])];
  const val = (name) => {
    const i = a.indexOf(name);
    const v = i >= 0 ? a[i + 1] : undefined;
    return v && !v.startsWith('--') ? v : null;
  };
  return { base: val('--base'), head: val('--head') ?? 'HEAD', root: val('--root'), json: a.includes('--json') };
}

// A leading '-' would read as an option to git.
const REF = /^(?!-)[\w./@^~{}-]+$/;

/**
 * The whole check. `deps`: git(args) -> stdout (throws on failure), readText(path) -> text or null, rows(root) -> the
 * file-times rows, mainTree() -> the main worktree's root. Gives { code: 0, out: string[] }: never another code.
 */
export function run(argv, deps) {
  const o = parseArgs(argv);
  const skipped = (why) => ({ code: 0, out: o.json ? [JSON.stringify({ thresholdSec: THRESHOLD_SEC, hits: [], skipped: why })] : [`${PREFIX.slice(0, -1)} skipped: ${why}`] });
  try {
    if (!o.base) return skipped('no --base <ref> given');
    if (!REF.test(o.base) || !REF.test(o.head)) return skipped('a ref with characters a git ref does not use');
    // core.quotepath=off: a path with non-ASCII characters comes as written, not quoted and octal-escaped.
    // --no-ext-diff, --no-textconv: the user's own diff tool or filter never changes the text read here.
    const diff = deps.git(['-c', 'core.quotepath=off', 'diff', '-U0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv','--diff-filter=AM', `${o.base}...${o.head}`]);
    const added = addedLines(diff);
    const root = o.root ?? deps.mainTree();
    let slow = null;
    try {
      slow = JSON.parse(deps.readText(path.join(root, 'scripts', 'slow-e2e.json')) ?? 'null');
    } catch {
      slow = null; // error-ignored: no slow list, the log alone decides
    }
    const times = latestTimes(deps.rows(root), slow);
    const readAt = (file) => {
      try {
        return deps.git(['show', `${o.head}:${file}`, '--no-textconv']);
      } catch {
        return null; // error-ignored: an unreadable file is not checked
      }
    };
    const hits = growthHits(added, times, readAt);
    if (o.json) return { code: 0, out: [JSON.stringify({ thresholdSec: THRESHOLD_SEC, hits, skipped: null })] };
    return { code: 0, out: hits.map((h) => hitLine(h)) };
  } catch (err) {
    return skipped(String(err?.message ?? err).split(/\r?\n/)[0].slice(0, 200));
  }
}

/** The real dependencies (git in the current folder, the file system, the file-times log). */
function realDeps() {
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  return {
    git,
    readText: (p) => {
      try {
        return fs.readFileSync(p, 'utf8');
      } catch {
        return null; // error-ignored: a missing file reads as none
      }
    },
    rows: (root) => readRuns(fileTimesPath(root)),
    mainTree: () => {
      try {
        return path.dirname(path.resolve(git(['rev-parse', '--git-common-dir']).trim()));
      } catch {
        return process.cwd(); // error-ignored: outside git, the current folder
      }
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  let r;
  try {
    r = run(process.argv.slice(2), realDeps());
  } catch (err) {
    r = { code: 0, out: [`E2E-GROWTH skipped: ${String(err?.message ?? err).slice(0, 200)}`] };
  }
  for (const l of r.out) console.log(l);
  process.exitCode = 0;
}
