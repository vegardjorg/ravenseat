// =============================================================
// deltaClass.js: is a change since a fully proven commit small enough for a delta proof (DP-1)?
//
// Why (owner 05.12.2026, "35 minutter er en evighet"): a fix that touched only three test files on top of a tip with a
// green full suite (41a924a3 -> 0de6b486) still needed a new 36-minute full run before push, because the push proof was
// "a green full gate on exactly the tip". When the code under test is byte for byte the code of a fully green commit A
// and only tests and docs changed, running the changed tests (and lint) on the tip T proves what the full run would add.
// This module answers only the first half: given the change A..T, `delta` (tests and docs only) or `full`.
//
// The rule (strict on purpose; anything unclear is full, the safe direction):
//   delta  every path is
//            - a test file: base name *.test.<js|mjs|cjs|ts|mts|cts|jsx|tsx>, added or modified, not inside a fixture
//              folder (fixtures, __fixtures__, __snapshots__, __mocks__, mocks, helpers, testdata), matched by the
//              `include` of the vitest config at the tip when it has one (r1 #4; read from git), and its added lines
//              add no only/skip/todo/skipIf/runIf/fails marker (read from the diff; a weakened test is no proof), or
//            - a plain doc, added or modified: README.md, CHANGELOG.md, INSTALL.md, ARCHITECTURE.md or CONTRIBUTING.md
//              at the repo root, nothing else (an allow list, r1 #1: other md files can be missions, agent instructions,
//              docs setup copies into projects, or data the scripts read).
//   full   everything else, with one reason per path, always including: the test runner's config (vitest, vite, jest
//          and the like), package.json, lockfiles, tsconfig, .npmrc/.nvmrc, setup files (by name and the configured
//          `setupFiles`), scripts/test-env*, any file under __tests__ that is not a test (helpers, fixtures,
//          snapshots), a deleted, renamed, copied or retyped file, a symlink or submodule (by the file mode `git diff
//          --raw` gives), a quoted path, an unknown status, a test change whose diff cannot be read or has no header of
//          its own, and a change with no files.
//
// Trust: the input is git's own answer for A..T (readDelta, called by gates.mjs --delta before the run and by the push
// verdict, lib/gateEvidence.js pushProof, again at push time), never a list from a track's report or an evidence
// field. A track can name a fixture like a test or put a marker in a test; both are full here.
// Pure except readDelta (git through an injected runner). Tested in lib/__tests__/deltaClass.test.ts.
// =============================================================
'use strict';

const { LABEL } = require('./outputTrim.js');

/** A test file by its base name. */
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
/** Folders whose files are data for tests, never tests themselves, whatever their names say. */
const FIXTURE_DIRS = new Set(['fixtures', 'fixture', '__fixtures__', '__snapshots__', '__mocks__', 'mocks', 'helpers', 'helper', 'testdata', 'test-data', 'node_modules']);
/** Folders whose md files are instructions for agents, not docs. */
const INSTRUCTION_DIRS = new Set(['agents', 'skills', 'commands', '.claude']);
/** The only docs (r1 #1): these names at the repo root, compared in lower case. */
const PLAIN_DOCS = new Set(['readme.md', 'changelog.md', 'install.md', 'architecture.md', 'contributing.md']);
/** Instruction files by base name (CLAUDE.md, CLAUDE.queue.md, AGENTS.md, SKILL.md). */
const INSTRUCTION_FILE = /^(claude|agents|gemini|skill)(\.[^/]*)?\.md$/i;

/** Always full, by base name or path, with the reason. Checked before the test and doc rules. */
const ALWAYS_FULL = [
  [/^(vitest|vite|jest|playwright|karma|mocha|ava|babel|eslint|webpack|rollup)\.(config|workspace)\.[^/]+$/i, 'the test runner or build config'],
  [/^vitest\.workspace(\.[^/]+)?$/i, 'the test runner config'],
  [/^package\.json$/i, 'package.json (scripts and dependencies)'],
  [/^(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|bun\.lockb?)$/i, 'a lockfile'],
  [/^[tj]sconfig[^/]*\.json$/i, 'a tsconfig'],
  [/^\.(npmrc|nvmrc|yarnrc[^/]*|node-version|mocharc[^/]*|babelrc[^/]*)$/i, 'a file that changes how the tests run'],
  [/(^|[.\-_])setup([.\-_]|$)|^setuptests\./i, 'a test setup file'],
];
/** The test environment script(s) the config loads (this repo: scripts/test-env.mjs). */
const TEST_ENV = /(^|\/)scripts\/test-env[^/]*$/i;
/**
 * A marker that makes a test not run, run alone or pass by failing (only, skip, todo, skipIf, runIf, fails), in the dot
 * or bracket form, or (dp1 r2 #5) as a key of vitest's options object, it('x', { fails: true }, fn). Any such key counts,
 * whatever its value: `skip: false` is read as a marker too, which only costs a full run. dp1 r3 #2: the key also at the
 * start of a line (a multi-line object), after a comment, as a shorthand (`{ skip }`, then `,` `}` or `)`), and a call
 * of skip() or todo() (the test context's, `({ skip }) => skip()`). When in doubt it is a marker: a full run, never a guess.
 * A comment stops at its first end, or n comments cost 2^n steps (GATE-40). It also stops where another start with a comment
 * stands in it: both comments have the same end, so the match from the inner one gives the same answer, and n starts do
 * not each read the rest of the line (n^2 steps). An inner comment that opens with its own end is the exception: not a stop.
 */
const MARKER =
  /\.\s*(only|skip|todo|skipIf|runIf|fails)\b|\[\s*['"`](only|skip|todo|skipIf|runIf|fails)['"`]\s*\]|\b(xit|xtest|xdescribe|fit|fdescribe)\s*\(|(?:^|[{,(])\s*(?:\/\*(?:(?!\*\/|[{,(]\s*\/\*(?!\/)).)*\*\/\s*)*['"`]?(only|skip|todo|fails)['"`]?\s*[:,})]|\b(skip|todo)\s*\(/;

const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirs = (p) => p.split('/').slice(0, -1);

/**
 * Parses `git diff --name-status` or `git diff --raw` text into { status, path, to?, mode? } rows (R and C give both
 * paths; `mode` is the new side's file mode, from --raw only).
 */
function parseNameStatus(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [head, a, b] = line.split('\t');
    if (String(head).startsWith(':')) {
      // --raw: ":<old mode> <new mode> <old sha> <new sha> <status>".
      const f = String(head).slice(1).trim().split(/\s+/);
      rows.push({ status: String(f[4] ?? '').trim(), path: a ?? '', to: b ?? null, mode: f[1] ?? null });
    } else rows.push({ status: String(head ?? '').trim(), path: a ?? '', to: b ?? null, mode: null });
  }
  return rows;
}

/** Why a new-side file mode is no plain file (r1 L4: a symlink or submodule can carry a test's name), or null. */
function modeProblem(mode) {
  if (mode === '100644' || mode === '100755') return null;
  if (mode === '120000') return 'a symlink, not a file (what it points to is not in the diff)';
  if (mode === '160000') return 'a submodule, not a file';
  return mode ? `file mode ${mode}, not a plain file` : 'git gave no file mode for it';
}

/**
 * The added lines per file of a unified diff ({ path: [lines] }). A `+++ b/<path>` line names the file only in a file's
 * header (after `diff --git` and its `---` line, before the first hunk): an added line whose text starts with "++ b/"
 * shows as `+++ b/...` too, and must stay an added line of the file it is in (r1 #2).
 */
function addedLines(diff) {
  const out = new Map();
  let file = null;
  let state = 'none';
  for (const line of String(diff ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      file = null;
      state = 'header';
    } else if (state === 'header' && line.startsWith('--- ')) state = 'minus';
    else if (state === 'minus' && line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      file = p.startsWith('b/') ? p.slice(2) : null;
      if (file && !out.has(file)) out.set(file, []);
      state = 'body';
    } else if (state === 'body' && file && line.startsWith('+')) out.get(file).push(line.slice(1));
  }
  return out;
}

/** The reason a path is not a test or a doc, or { test } / { doc } when it is. */
function place(p, setupFiles, include = null) {
  if (!p || p.startsWith('"')) return { why: 'a quoted path (git could not print it plainly), so it cannot be placed' };
  const name = baseName(p);
  if (setupFiles.has(p)) return { why: 'a setup file of the test config' };
  if (TEST_ENV.test(p)) return { why: 'the test environment script' };
  for (const [re, why] of ALWAYS_FULL) if (re.test(name)) return { why };
  const folders = dirs(p);
  if (TEST_FILE.test(name)) {
    const fixture = folders.find((d) => FIXTURE_DIRS.has(d.toLowerCase()));
    if (fixture) return { why: `named like a test but inside a fixture folder (${fixture}): data for tests, not a test` };
    // r1 #4: a test the runner never runs proves nothing, whatever its name.
    if (include === UNREADABLE) return { why: "the test config's include could not be read, so it is unknown whether this test runs" };
    if (Array.isArray(include) && !include.some((re) => re.test(p))) {
      if (include[PARTIAL]) return { why: "no literal include of the test config runs it and another include could not be read, so it is unknown whether this test runs" };
      return { why: "named like a test, but the test config's include does not run it" };
    }
    return { test: true };
  }
  if (folders.includes('__tests__')) return { why: 'a file under __tests__ that is not a test (a helper, fixture or snapshot)' };
  if (/\.md$/i.test(name)) {
    if (/^plugin\/scripts\//i.test(p)) return { why: 'an md file under plugin/scripts is data the scripts read' };
    if (INSTRUCTION_FILE.test(name) || folders.some((d) => INSTRUCTION_DIRS.has(d.toLowerCase())))
      return { why: 'instructions for agents, not docs' };
    // r1 #1: an allow list, not a deny list. Mission templates, docs/queue/**, .github/*-instructions.md and plugin/docs
    // (copied into projects by setup) are read by agents or shipped; only the named plain docs at the root are text.
    if (folders.length || !PLAIN_DOCS.has(name.toLowerCase()))
      return { why: `not one of the plain docs (${[...PLAIN_DOCS].join(', ')} at the root): another md file can be a mission, agent instructions or text a project gets` };
    return { doc: true };
  }
  return { why: 'cannot place it as a test or a doc' };
}

const STATUS_WORDS = { D: 'deleted', R: 'renamed', C: 'copied', T: 'its type changed' };

/**
 * The class of a change. `nameStatus` is `git diff --name-status -M A T`; `diff` is the unified diff of the test files
 * (null: it could not be read); `setupFiles` are the test config's setup files (repo paths); `pathsOnly` places the
 * paths and skips the diff (readDelta's first pass); `needModes` asks for --raw rows; `include` is the test config's
 * include as regexes (null: the name rule alone; UNREADABLE: no test counts). Pure.
 * @param {{ nameStatus: string, diff: string|null, setupFiles?: string[], pathsOnly?: boolean, needModes?: boolean,
 *   include?: RegExp[]|null|symbol }} x
 * @returns {{ kind: 'delta'|'full', reasons: string[], tests: string[], docs: string[] }}
 */
function classify({ nameStatus, diff, setupFiles = [], pathsOnly = false, needModes = false, include = null }) {
  const rows = parseNameStatus(nameStatus);
  const setup = new Set((setupFiles ?? []).map((s) => String(s).replace(/\\/g, '/').replace(/^\.\//, '')));
  const reasons = [];
  const tests = [];
  const docs = [];
  if (!rows.length) return { kind: 'full', reasons: ['no file changed since the base, so a delta run has nothing to prove'], tests, docs };
  for (const r of rows) {
    const s = r.status.charAt(0);
    if (s !== 'A' && s !== 'M') {
      const word = STATUS_WORDS[s];
      const what = r.to ? `${r.path} -> ${r.to}` : r.path;
      reasons.push(word ? `${what}: ${word} (a deleted or moved file is no delta)` : `${what}: unknown status ${r.status}`);
      continue;
    }
    const bad = needModes || r.mode != null ? modeProblem(r.mode) : null;
    if (bad) {
      reasons.push(`${r.path}: ${bad}`);
      continue;
    }
    const at = place(r.path, setup, include);
    if (at.why) reasons.push(`${r.path}: ${at.why}`);
    else if (at.test) tests.push(r.path);
    else docs.push(r.path);
  }
  if (tests.length && !pathsOnly) {
    if (diff == null) reasons.push(`the diff of the changed tests could not be read (${tests.length} file(s))`);
    else {
      const added = addedLines(diff);
      for (const t of tests) {
        // r1 #3: a changed test git printed under another name (a prefix or a relative path from user config) has
        // added lines nobody read.
        if (!added.has(t)) {
          reasons.push(`${t}: not in the diff of the changed tests (git printed it otherwise), so its added lines cannot be read`);
          continue;
        }
        const hit = (added.get(t) ?? []).find((l) => MARKER.test(l));
        if (hit) {
          const m = MARKER.exec(hit);
          reasons.push(`${t}: adds a ${m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]} marker (a test that no longer runs, or runs alone, is no proof)`);
        }
      }
    }
  }
  return { kind: reasons.length ? 'full' : 'delta', reasons, tests, docs };
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
/**
 * Before every git call here (r1 #3): paths printed plainly (core.quotepath off, like lib/queueGit.js) and every path
 * read literally (a file named like pathspec magic, ":(exclude)...", is a name). With --no-relative and fixed a/ b/
 * prefixes on the diff, user config (diff.relative, diff.noprefix, diff.srcPrefix/dstPrefix) cannot change the paths.
 */
const PINNED = ['-c', 'core.quotepath=off', '--literal-pathspecs'];

/** The test config's include could not be read (r1 #4). */
const UNREADABLE = Symbol('unreadable include');
/** On an include list: some of the config's include lists could not be read, so a miss is unknown (AUD-B1-5). */
const PARTIAL = Symbol('partly read include');
/** The vitest config files, in the order vitest looks for them (a vite config only when there is no vitest one). */
const CONFIG_NAMES = ['vitest.config.ts', 'vitest.config.mts', 'vitest.config.cts', 'vitest.config.js', 'vitest.config.mjs', 'vitest.config.cjs', 'vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

/** A glob of vitest's include (`**`, `*`, `?`, `{a,b}`) as a regex over repo paths. Pure. */
function globRe(glob) {
  const conv = (g) => {
    let out = '';
    for (let i = 0; i < g.length; i++) {
      const ch = g[i];
      if (ch === '*' && g[i + 1] === '*') {
        if (g[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else if (ch === '*') out += '[^/]*';
      else if (ch === '?') out += '[^/]';
      else if (ch === '{') {
        const end = g.indexOf('}', i);
        if (end < 0) return null;
        const parts = g.slice(i + 1, end).split(',').map(conv);
        if (parts.some((x) => x == null)) return null;
        out += `(?:${parts.join('|')})`;
        i = end;
      } else if (/[()[\]!+@]/.test(ch)) return null;
      else out += ch.replace(/[.^$|\\]/g, '\\$&');
    }
    return out;
  };
  const body = conv(String(glob).replace(/^\.\//, ''));
  return body == null ? null : new RegExp(`^${body}$`);
}

/**
 * The include and setupFiles of a vitest config's text (r1 #4). `include` is a list of regexes, null when the config
 * sets none (vitest's default, which the name rule covers), or UNREADABLE when it is set but not as a list of plain
 * strings (a variable, a spread, an extglob). Pure.
 */
function testConfig(text) {
  const src = String(text ?? '');
  const strings = (body) => [...body.matchAll(/(['"`])([^'"`]*)\1/g)].map((m) => m[2]);
  const listOf = (key) => {
    const hits = [...src.matchAll(new RegExp(`\\b${key}\\s*:`, 'g'))];
    if (!hits.length) return null;
    // Two of them (coverage.include beside test.include, or a workspace): which one runs is not read here.
    if (hits.length > 1) return UNREADABLE;
    const at = hits[0].index;
    const m = /^\w+\s*:\s*(\[([^\]]*)\]|(['"`])([^'"`]*)\3)/.exec(src.slice(at));
    if (!m) return UNREADABLE;
    if (m[4] != null) return [m[4]];
    const body = m[2];
    // Only string literals and commas: anything else (a name, a spread, a call) cannot be followed.
    if (body.replace(/(['"`])[^'"`]*\1/g, '').replace(/\/\/[^\n]*/g, '').replace(/[\s,]/g, '') !== '') return UNREADABLE;
    return strings(body);
  };
  const setup = listOf('setupFiles');
  return { include: includeOf(src, strings), setupFiles: Array.isArray(setup) ? setup : [] };
}

/**
 * AUD-B1-5 (8a): the include of a config with several `include:` keys (vitest projects: one list per project, some of
 * them a variable built at load time). The union of the literal lists, marked PARTIAL when some list is not literal: a
 * test that none of the literal lists runs is then unknown (fail closed), not "not run". UNREADABLE when no list is
 * literal, when a glob is not readable, or when the config also has a coverage, typecheck or benchmark block (their
 * include is not a test list, so the union would be wrong). One key: the old reading, unchanged. Pure.
 */
function includeOf(src, strings) {
  const hits = [...src.matchAll(/\binclude\s*:/g)];
  if (!hits.length) return null;
  if (hits.length > 1 && /\b(?:coverage|typecheck|benchmark)\s*:/.test(src)) return UNREADABLE;
  // FINDINGS-PARSE-1 (AUD-B1-5 low b): with several keys, an include under any other named block (optimizeDeps,
  // deps.optimizer, browser, server ...) is no test list either: fail closed unless every include sits only under
  // `test` and `projects` (and unnamed array entries).
  if (hits.length > 1 && hits.some((h) => enclosingKeys(src, h.index).some((k) => k !== 'test' && k !== 'projects'))) return UNREADABLE;
  const globs = [];
  let partial = false;
  for (const h of hits) {
    const m = /^\w+\s*:\s*(\[([^\]]*)\]|(['"`])([^'"`]*)\3)/.exec(src.slice(h.index));
    // Only string literals and commas: anything else (a name, a spread, a call) cannot be followed.
    const plain = m && (m[4] != null || m[2].replace(/(['"`])[^'"`]*\1/g, '').replace(/\/\/[^\n]*/g, '').replace(/[\s,]/g, '') === '');
    if (!plain) {
      if (hits.length === 1) return UNREADABLE;
      partial = true;
      continue;
    }
    globs.push(...(m[4] != null ? [m[4]] : strings(m[2])));
  }
  if (!globs.length && partial) return UNREADABLE;
  const res = globs.map(globRe);
  if (res.some((r) => r == null)) return UNREADABLE;
  if (partial) res[PARTIAL] = true;
  return res;
}

/**
 * The named keys of the objects and arrays around `at`, innermost first (`{ test: { projects: [{ test: { include` gives
 * test, projects, test). An opener after `(`, `=` or nothing (the config root) ends the walk; an opener with no key in
 * front (an array entry) adds no name. A bracket in a string or comment can mislead the walk; the caller treats any
 * unexpected name as a reason to fail closed. Pure.
 */
function enclosingKeys(src, at) {
  const keys = [];
  let depth = 0;
  for (let i = at - 1; i >= 0; i -= 1) {
    const c = src[i];
    if (c === '}' || c === ']' || c === ')') depth += 1;
    else if (c === '{' || c === '[' || c === '(') {
      if (depth > 0) {
        depth -= 1;
        continue;
      }
      if (c === '(') break;
      const key = /(?:['"`]?)([\w$.-]+)(?:['"`]?)\s*:\s*$/.exec(src.slice(Math.max(0, i - 200), i));
      if (key) keys.push(key[1]);
      else if (!/[,[]\s*$/.test(src.slice(Math.max(0, i - 200), i))) break;
    }
  }
  return keys;
}

/** The test config at a commit (the first of CONFIG_NAMES git has there), or null when there is none. */
function readTestConfig(git, sha) {
  for (const name of CONFIG_NAMES) {
    let text = null;
    try {
      text = git([...PINNED, 'show', `${sha}:${name}`]);
    } catch {
      text = null;
    }
    if (text != null) return testConfig(text);
  }
  return null;
}

/**
 * The class of base..tip read from git: the name-status, then the diff of the test files only. `git` takes an argument
 * list and gives stdout or null. No external diff and no textconv: a .gitattributes in the change must not run a
 * program or rewrite what is read. Full (with the reason) when git cannot answer or a ref is not a full sha.
 */
function readDelta({ git, base, tip, setupFiles = [] }) {
  const no = (why) => ({ kind: 'full', reasons: [why], tests: [], docs: [] });
  if (!SHA.test(String(base ?? '')) || !SHA.test(String(tip ?? ''))) return no('the base or the tip is not a full commit sha');
  let nameStatus = null;
  try {
    nameStatus = git([...PINNED, 'diff', '--no-ext-diff', '--no-relative', '--raw', '-M', base, tip]);
  } catch {
    nameStatus = null;
  }
  if (nameStatus == null) return no(`git cannot give the change ${base.slice(0, 12)}..${tip.slice(0, 12)}`);
  // r1 #4: which files the runner runs, and its setup files, from the config at the tip (a config change is full anyway,
  // so it is the base's config too).
  const conf = readTestConfig(git, tip);
  const setup = [...setupFiles, ...(conf?.setupFiles ?? [])];
  const include = conf ? conf.include : null;
  const first = classify({ nameStatus, diff: null, setupFiles: setup, pathsOnly: true, needModes: true, include });
  if (first.kind === 'full' || !first.tests.length) return first;
  let diff = null;
  try {
    diff = git([
      ...PINNED, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/',
      '-U0', base, tip, '--', ...first.tests,
    ]);
  } catch {
    diff = null;
  }
  return classify({ nameStatus, diff, setupFiles: setup, needModes: true, include });
}

// The reporter's lines about a file, each with or without a project label (lib/outputTrim.js LABEL).
/** What ends a console block: a file line, a separator or the summary. */
const BLOCK_ENDS = new RegExp(String.raw`^\s*(?:[✓√❯>×↓]\s+${LABEL}\S+\s+\(\d+ tests?\b|⎯|Test Files\s)`);
const FAILED_FILE = new RegExp(String.raw`^\s*[❯>×]\s+${LABEL}(\S+)\s+\((\d+) tests?((?:\s*\|\s*\d+ \w+)*)\)`);
const FAIL_FILE = new RegExp(String.raw`^\s*FAIL\s+${LABEL}(\S+)(\s+\[\s*(\S+)\s*\])?`);
const RAN_FILE = new RegExp(String.raw`^\s*[✓√]\s+${LABEL}(\S+\.test\.[cm]?[jt]sx?)\s+\(`);

/**
 * The lines of a vitest run's output that are the reporter's own (rf1 fix round 1, SEC-M1): ANSI colours removed, and
 * every line of a console block left out. Vitest prints a test's console output as a `stdout | <file> > <test>` (or
 * `stderr | ...`) header and the text after it, so a test could print a line that looks like the reporter's (a FAIL or
 * a check mark line for a file that never failed). A block runs until the reporter's next own line after an empty
 * line: a file line (check mark, ❯ or ↓ with "(n tests"), another console header, a ⎯ separator or the "Test Files"
 * summary. A test that prints an empty line and such a line itself ends its block early; the counts in
 * failingTestFiles then catch it (a real failing file is always named, so a printed one makes the count too high). Pure.
 * @param {string} output
 * @returns {string[]}
 */
function reporterLines(output) {
  const out = [];
  let inConsole = false;
  let prev = '';
  for (const line of String(output ?? '').replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const blankBefore = !prev.trim();
    prev = line;
    if (/^(stdout|stderr) \| /.test(line)) {
      inConsole = true;
      continue;
    }
    // Vitest closes a console block with an empty line, so only a reporter line after an empty line ends it.
    if (inConsole && !(blankBefore && BLOCK_ENDS.test(line))) continue;
    inConsole = false;
    out.push(line);
  }
  return out;
}

/** A vitest file line with failures (" ❯ path (3 tests | 1 failed) 9ms"): the path, else null. */
function failedFileLine(line) {
  const m = FAILED_FILE.exec(line);
  if (!m) return null;
  const failed = /\|\s*(\d+) failed\b/.exec(m[3]);
  return failed && Number(failed[1]) > 0 ? m[1].replace(/\\/g, '/').replace(/^\.\//, '') : null;
}

/**
 * The failing test files of a red vitest run's output (dp1 r1 #8, recorded in a red full entry so a later delta can
 * fix them; rf1 reruns only them): the paths of its FAIL lines, once each, in the order seen. Null unless the output
 * accounts for every failure: the summary's "Test Files  n failed" must equal the number of files, and no unhandled
 * error or "Errors" line may be in it (a failure outside a test file). Any other runner's output (a linter, a type
 * check) is null. rf1 fix round 1 (SEC-M1): only the reporter's own lines count (reporterLines: a test's console
 * output is left out); a FAIL line names any path (a .spec file too), so a failing file is never left out while a
 * printed one fills its place in the count; and each file must also be confirmed by the reporter: its file line with
 * failures (" ❯ path (n tests | k failed)") or, for a file that failed before any test ran, the suite form of the FAIL
 * line ("FAIL  path [ path ]"). A file line with failures and no FAIL line, or the other way round: null. Pure.
 * @param {string} output
 * @returns {string[] | null}
 */
function failingTestFiles(output) {
  const text = String(output ?? '').replace(/\u001b\[[0-9;]*m/g, '');
  if (!summaryLast(text) || cutShort(text)) return null;
  const files = [];
  const confirmed = new Set();
  const marked = new Set();
  for (const line of reporterLines(text)) {
    const fileLine = failedFileLine(line);
    if (fileLine) marked.add(fileLine);
    const m = FAIL_FILE.exec(line);
    if (!m) continue;
    const p = m[1].replace(/\\/g, '/').replace(/^\.\//, '');
    if (!files.includes(p)) files.push(p);
    // The suite form: the file failed before any test ran, so vitest prints no file line for it.
    if (m[3] && m[3].replace(/\\/g, '/').replace(/^\.\//, '') === p) confirmed.add(p);
  }
  for (const p of marked) confirmed.add(p);
  // dp1 r3 #1: one "Test Files" line whose parts add up to its total, so no file was left out (a bail set where this
  // module cannot see it leaves the total above the parts), and whose failed count is the number of FAIL files.
  const count = testFilesCount(text);
  if (!files.length || !count || count.failed !== files.length) return null;
  // rf1 SEC-M1: every FAIL file confirmed by the reporter, and every file line with failures among the FAIL files.
  if (!files.every((f) => confirmed.has(f)) || [...marked].some((f) => !files.includes(f))) return null;
  return files;
}

/**
 * dp1 r2 #2: the vitest summary is the last block: after the last "Test Files" line only its own lines and npm's exit
 * lines. npm's own notices count as exit lines too (10.12: npm's once-a-day "new major version" notice after the summary
 * made every red full run lose its failing files). `text` without colours. Pure.
 */
function summaryLast(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const last = lines.findLastIndex((l) => /^\s*Test Files\s/.test(l));
  if (last < 0) return false;
  const tailOk = (l) => !l.trim() || /^\s*(Tests|Snapshots|Start at|Duration)\s/.test(l) || /^\s*npm (error|ERR!|notice)(\s|$)/.test(l);
  return lines.slice(last + 1).every(tailOk);
}

/**
 * dp1 r2 #2 and #6: what vitest itself prints when a run has a failure its FAIL lines miss, or was cut short: an
 * unhandled error or rejection (its banner, "Vitest caught n unhandled errors", the summary's "Errors  n errors"), a type
 * error block, a startup or source error, and a cancelled, interrupted or aborted run. RP-1 (FR-52): each only as the
 * start of a line. These words used to count anywhere in the output, so a test file or a slow test whose NAME holds
 * "interrupted" or "aborted" (vitest lists both on a passed line: rt07-interrupted.test.ts, "a conflicting revert is
 * aborted") made every red full run of this repo lose its failing files, and a red full run then needed a second full
 * run where a delta run would do. A bail is shut out where it is set (bareVitest, configBails); the count checks in
 * failingTestFiles still catch a run that left files out.
 */
const CUT_SHORT = [
  /^\s*(?:⎯+\s*)?Unhandled (?:Errors?|Rejections?)\b/i,
  /^\s*Vitest caught \d+ unhandled errors?\b/i,
  /^\s*(?:Type )?Errors\s+\d+\s+errors?\b/,
  /^\s*(?:⎯+\s*)?(?:Startup|Collect|Source) Errors?\b/,
  /^\s*(?:Test run (?:was )?(?:interrupted|cancell?ed|canceled|aborted)|Cancelling test run|The test run was aborted|CANCELLED\b)/i,
  /^\s*(?:⎯+\s*)?Bail(?:ed)?\b/i,
];

/** Whether a vitest output (without colours) shows a failure outside the FAIL lines or a run cut short (CUT_SHORT). */
function cutShort(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .some((l) => CUT_SHORT.some((re) => re.test(l)));
}

/** The one "Test Files" count of an output (without colours) as testFilesParts gives it, or null (none, or more than one). */
function testFilesCount(text) {
  const counts = [...String(text ?? '').matchAll(/^\s*Test Files\s+(.*)$/gim)].map((m) => testFilesParts(m[1]));
  return counts.length === 1 ? counts[0] : null;
}

/** A path as the reporter or the cache gives it, in one form: forward slashes, no leading "./". */
const normPath = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * RP-1 (FR-53): vitest's own results cache, the `results` of each node_modules/.vite/vitest/<hash>/results.json under
 * `root` (vitest 3 keeps `[ "<project>:<file>", { duration, failed } ]` per test file there and rewrites it after a
 * run), as one object keyed "<hash>/<project>:<file>". {} when there is no cache; null when a cache file cannot be read
 * or parsed (then nothing can be compared). `fsMod` is for tests.
 * @param {string} root
 * @returns {Record<string, { duration?: number, failed?: boolean }> | null}
 */
function readVitestResults(root, fsMod = require('node:fs')) {
  const pathMod = require('node:path');
  const dir = pathMod.join(String(root ?? ''), 'node_modules', '.vite', 'vitest');
  let hashes = [];
  try {
    hashes = fsMod.readdirSync(dir);
  } catch {
    return {}; // no cache folder: vitest has not run here, or keeps its cache elsewhere
  }
  const out = {};
  for (const h of hashes) {
    const file = pathMod.join(dir, h, 'results.json');
    let text = null;
    try {
      text = fsMod.readFileSync(file, 'utf8');
    } catch {
      continue; // a folder without a results file
    }
    try {
      const results = JSON.parse(text)?.results;
      if (!Array.isArray(results)) return null;
      for (const r of results) if (Array.isArray(r) && typeof r[0] === 'string') out[`${h}/${r[0]}`] = r[1];
    } catch {
      return null;
    }
  }
  return out;
}

/**
 * RP-1 (FR-53): the failing test files of a red plain vitest run read from vitest's results cache (readVitestResults
 * before and after the run), for when failingTestFiles cannot confirm them from the output alone (a file line lost in
 * a test's console block). Only entries this run wrote count: an entry new since `before`, or changed (vitest writes
 * each file's run time again). The cache is shared (node_modules is linked into every worktree, and another run may
 * write it at the same time), so it is never believed alone: null unless the output is a whole vitest run (the summary
 * last, nothing cut short), its one "Test Files" count adds up and its failed count is exactly the number of files, and
 * every file is one the reporter marked as failing (a FAIL line or a file line with failures) and the other way round.
 * Pure.
 * @param {{ before: object|null, after: object|null, output: string }} q
 * @returns {string[] | null}
 */
function cacheFailingFiles({ before, after, output }) {
  const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
  if (!isObj(before) || !isObj(after)) return null;
  const text = String(output ?? '').replace(/\u001b\[[0-9;]*m/g, '');
  if (!summaryLast(text) || cutShort(text)) return null;
  const files = [];
  for (const [key, v] of Object.entries(after)) {
    if (!isObj(v) || v.failed !== true) continue;
    const was = before[key];
    if (isObj(was) && JSON.stringify(was) === JSON.stringify(v)) continue; // not written by this run
    const colon = key.indexOf(':');
    if (colon < 0) continue;
    const p = normPath(key.slice(colon + 1));
    if (p && !files.includes(p)) files.push(p);
  }
  const count = testFilesCount(text);
  if (!files.length || !count || count.failed !== files.length) return null;
  const marked = new Set();
  for (const line of reporterLines(text)) {
    const f = failedFileLine(line);
    if (f) marked.add(f);
    const m = FAIL_FILE.exec(line);
    if (m) marked.add(normPath(m[1]));
  }
  if (!files.every((f) => marked.has(f)) || [...marked].some((f) => !files.includes(f))) return null;
  return files;
}

/**
 * RP-1 (FR-23 rest): the line a red full run prints when its failing test files are not known, instead of naming one
 * file from the first error: where the whole output is. Pure.
 */
function unknownFilesText(logFile) {
  return `Red test files: unknown (the output does not account for every failure), see ${logFile ? String(logFile) : 'the output above'}.`;
}

/**
 * QUICK-FAIL (FR-26): whether an output holds a vitest run: one of the reporter's own lines (reporterLines), a "Test
 * Files" summary, a FAIL line or a file line with failures. A red command without one (a linter, a script that stopped
 * before its tests) is not a test run, and a red --quick run names no test files for it. Pure.
 */
function vitestOutput(output) {
  return reporterLines(output).some((l) => /^\s*Test Files\s/.test(l) || /^\s*FAIL\s+\S/.test(l) || failedFileLine(l) != null);
}

/** "a, b, c (+N more)": the first `max` entries, then the count of the rest. */
const listText = (files, max) => `${files.slice(0, max).join(', ')}${files.length > max ? ` (+${files.length - max} more)` : ''}`;

/**
 * QUICK-FAIL (FR-26): the lines a red --quick run prints about its failing test files, from `[command, files|null]` for
 * each red command whose output holds a vitest run (vitestOutput). Every known file once (the first ten, then "+N more"
 * and where the whole list is); a command whose files are not known says "not known" and where its whole output is, never
 * a line of that output (the last line of a red run can be a passing test's). [] when no red command ran tests. Pure.
 * @param {Array<[string, string[]|null]>} byCommand
 * @param {string|null} logFile
 * @returns {string[]}
 */
function quickFilesLines(byCommand, logFile) {
  const where = logFile ? String(logFile) : 'the output above';
  const known = [];
  const unknown = [];
  for (const [command, files] of byCommand ?? []) {
    if (!Array.isArray(files) || !files.length) {
      unknown.push(command);
      continue;
    }
    for (const f of files) if (!known.includes(f)) known.push(f);
  }
  const out = [];
  if (known.length) out.push(`Red test files (${known.length}): ${listText(known, 10)}${known.length > 10 ? `; all of them in ${where}` : ''}.`);
  for (const c of unknown) out.push(`Red test files of \`${c}\`: not known (its output does not account for every failure), see ${where}.`);
  return out;
}

/**
 * QUICK-FAIL (FR-26): the short failure text of a red --quick command's result line when its output holds a vitest run:
 * its failing files (three, then "+N more"), or "not known". Never a line of the output. Pure.
 * @param {string[]|null} files
 */
function quickFirstText(files) {
  return Array.isArray(files) && files.length ? `failing test files: ${listText(files, 3)}` : 'failing test files not known (see the Red test files line)';
}

/**
 * QUICK-FAIL (FR-26): the test run log (test-runs.jsonl) with `fields` added to the newest line that is exactly `line`,
 * or null (no such line, it is not a JSON object, or its time is before `since`). Only adds: a field the row already has
 * keeps its value, and an undefined or null value is left out. Pure.
 * @param {string} text  the log file's text
 * @param {string} line  the row as its writer wrote it (scripts/test-runs.mjs appendRun reports it to gates.mjs)
 * @param {Record<string, unknown>} fields
 * @param {{ since?: number|null }} [opts]
 * @returns {string|null}
 */
function addRunRowFields(text, line, fields, { since = null } = {}) {
  const lines = String(text ?? '').split('\n');
  const at = lines.lastIndexOf(String(line ?? ''));
  if (!line || at < 0) return null;
  let row = null;
  try {
    row = JSON.parse(lines[at]);
  } catch {
    return null;
  }
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (since != null && !(Date.parse(row.time) >= since)) return null;
  const add = Object.entries(fields ?? {}).filter(([k, v]) => v !== undefined && v !== null && !Object.prototype.hasOwnProperty.call(row, k));
  if (!add.length) return null;
  lines[at] = JSON.stringify({ ...row, ...Object.fromEntries(add) });
  return lines.join('\n');
}

/** "1 failed | 2 passed | 1 skipped (4)" as { failed, passed, ... }, or null unless the parts add up to the total. */
function testFilesParts(text) {
  const m = /^((?:\d+ (?:failed|passed|skipped|todo)(?: \| |\s+(?=\()))+)\((\d+)\)$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const parts = { failed: 0, passed: 0, skipped: 0, todo: 0 };
  for (const p of m[1].matchAll(/(\d+) (failed|passed|skipped|todo)/g)) parts[p[2]] += Number(p[1]);
  return parts.failed + parts.passed + parts.skipped + parts.todo === Number(m[2]) ? parts : null;
}

/**
 * dp1 r2 #2: whether a gate command is a single plain vitest run, the only output failingTestFiles can account for.
 * `npm test`, `npm run x` (and pnpm, yarn) are followed through package.json `scripts` (no pre or post script, at most
 * 3 deep). Anything else is false: a shell list or pipe, another tool, watch mode, and the flags that add failures the
 * FAIL lines miss or change the output (--coverage, --typecheck, --bail, --reporter, --silent). Pure.
 * @param {string} command
 * @param {Record<string, string> | null} [scripts] package.json scripts
 */
function bareVitest(command, scripts = null, depth = 0) {
  // base1: the targeted form `--changed {base}` (fillBase) counts by its fallback, the plain run it is without a base:
  // gates.mjs never fills {base} in a --full run, so a full run of it is the whole suite. Only in the gate command itself
  // (depth 0): gates.mjs never fills a package.json script, so a {base} there reaches vitest as text. Any other {base} is
  // not plain.
  const raw = String(command ?? '').trim();
  const c = depth === 0 ? raw.replace(TARGETED, '') : raw;
  if (!c || depth > 3 || /[;&|`$<>(){}\r\n]/.test(c)) return false;
  const npm = /^(?:npm|pnpm|yarn)\s+(?:run\s+|run-script\s+)?([\w:.-]+)$/.exec(c);
  if (npm) {
    const name = npm[1] === 't' ? 'test' : npm[1];
    if (/^(run|run-script|exec|x|install|i|ci|add)$/.test(name) || !scripts) return false;
    const own = (k) => Object.prototype.hasOwnProperty.call(scripts, k);
    if (!own(name) || own(`pre${name}`) || own(`post${name}`)) return false;
    return bareVitest(scripts[name], scripts, depth + 1);
  }
  const v = /^(?:npx\s+(?:--no(?:-install)?\s+)?)?vitest(?:\s+(.*))?$/.exec(c);
  if (!v) return false;
  const args = String(v[1] ?? '').split(/\s+/).filter(Boolean);
  if (!args.includes('run') && !args.includes('--run')) return false;
  // dp1 r3 #1: and the flags that load a config, root or project this module never reads (where a bail may hide), or
  // run only a part (--shard; base1: a literal --changed or --related, which a full run would also run only in part).
  return !args.some((a) => /^--(coverage|typecheck|bail|reporter|silent|watch|ui|config|root|dir|project|workspace|shard|changed|related)\b|^-[cr](=|$)/.test(a));
}

/** base1: vitest's targeted part in a gate command, `--changed {base}` or `--changed={base}`, with the space before it. */
const TARGETED = /\s+--changed(?:=|\s+)\{base\}(?=\s|$)/g;
/** base1: any flag with {base} as its value: what the fallback removes. */
const BASE_FLAG = /\s+-{1,2}[A-Za-z][\w-]*(?:=|\s+)\{base\}(?=\s|$)/g;
/** base1: a base gates.mjs fills in: a full 40-hex commit id, nothing else (never a ref, a range or shell text). */
const BASE_SHA = /^[0-9a-f]{40}$/i;

/**
 * base1 (DP-3 rest, OQ-dp3-1 = yes, owner 06.12): the `{base}` placeholder in a gate command. gates.mjs calls this right
 * before it starts a command; the gate keeps its configured text everywhere else (the result line, the evidence, the
 * setup hash).
 *   - With a base (QUEUE_GATE_BASE of the run: the proven base of a --delta run, the fork point or --track-base of a
 *     --quick run) that is exactly 40 hex characters: every `{base}` becomes that sha, in lower case. Hex only, so the
 *     text is the same word in cmd and sh and needs no quoting; nothing else is ever put into the command.
 *   - Without one (or a value that is not 40 hex): the fallback, the same command with each `<flag> {base}` or
 *     `<flag>={base}` removed, so `npx vitest run --changed {base} --passWithNoTests` runs `npx vitest run
 *     --passWithNoTests`, the whole suite. A `{base}` that is not the value of a flag has no fallback: an error, and
 *     gates.mjs shows the gate red with it, never a guess at what the command would mean without it.
 * Pure.
 * @param {string} command
 * @param {unknown} base
 * @returns {{ command: string|null, filled: boolean, fallback?: true, error?: string }}
 */
function fillBase(command, base) {
  const c = String(command ?? '');
  if (!c.includes('{base}')) return { command: c, filled: false };
  if (typeof base === 'string' && BASE_SHA.test(base)) return { command: c.split('{base}').join(base.toLowerCase()), filled: true };
  const out = c.replace(BASE_FLAG, '');
  if (out.includes('{base}'))
    return {
      command: null,
      filled: false,
      error: 'the gate has {base} outside a flag value (`--changed {base}` or `--changed={base}`), so it has no form without a base to diff against',
    };
  return { command: out, filled: false, fallback: true };
}

/**
 * dp1 r2 #3: the test files a green vitest run shows as passed (" ✓ path (n tests) 5ms", the check mark or √), once
 * each. Null unless they account for the run: one "Test Files  n passed (n)" line with nothing failed or skipped, and n
 * equal to the number of files. Recorded in a delta entry, so a delta proof shows which tests it really ran. Pure.
 * @param {string} output
 * @returns {string[] | null}
 */
function ranTestFiles(output) {
  const text = String(output ?? '').replace(/\u001b\[[0-9;]*m/g, '');
  // dp1 r3 #3: a skipped or todo test, in a file's line or the "Tests" line, is a test that did not run: no proof.
  if (/^\s*[✓√]\s.*\(.*\b(skipped|todo)\b/im.test(text) || /^\s*Tests\s+.*\b(skipped|todo)\b/im.test(text)) return null;
  const files = [];
  for (const line of text.split(/\r?\n/)) {
    const m = RAN_FILE.exec(line);
    if (!m) continue;
    const p = m[1].replace(/\\/g, '/').replace(/^\.\//, '');
    if (!files.includes(p)) files.push(p);
  }
  const counts = [...text.matchAll(/^\s*Test Files\s+(.*)$/gim)].map((m) => m[1].trim());
  if (!files.length || counts.length !== 1) return null;
  const all = /^(\d+) passed \((\d+)\)$/.exec(counts[0]);
  if (!all || Number(all[1]) !== Number(all[2]) || Number(all[1]) !== files.length) return null;
  return files;
}

/** dp1 r2 #6: whether a vitest config's text sets `bail` (a run then stops early and leaves failing files uncounted). */
const configBails = (text) => /\bbail\s*:/.test(String(text ?? ''));

/** The class in a few words for a line: "3 test file(s), 1 doc(s)" or the first reasons. */
function summary(c) {
  if (c.kind === 'delta') return `${c.tests.length} test file(s), ${c.docs.length} doc(s)`;
  const more = c.reasons.length > 3 ? ` (+${c.reasons.length - 3} more)` : '';
  return `${c.reasons.slice(0, 3).join('; ')}${more}`;
}

module.exports = {
  classify,
  readDelta,
  summary,
  parseNameStatus,
  addedLines,
  globRe,
  testConfig,
  failingTestFiles,
  cacheFailingFiles,
  readVitestResults,
  unknownFilesText,
  vitestOutput,
  quickFilesLines,
  quickFirstText,
  addRunRowFields,
  cutShort,
  reporterLines,
  ranTestFiles,
  bareVitest,
  fillBase,
  configBails,
  CONFIG_NAMES,
  UNREADABLE,
  PARTIAL,
};
