// =============================================================
// contextPack.js: the context pack prepare-track writes for a track (CTX-PACK-1): a short map of the owned files, made
// from code, so the track can start editing instead of searching.
//
// Why: measured in times.jsonl (10.12), a writing track made a median 18 tool calls (about 3 min) before its first
// edit, mostly searching, and its context grew from 16k to a 74k median, re-read as cache on every later turn. The map
// it searched for is cheap to make from code: per owned file its exported names with line numbers, the files that
// import it, its test files with the exact run command, and the last 5 commits touching it.
//
// How (no LLM, no network, about 3 process starts):
//   - exports: a plain line scan (exportNames): ESM `export function|const|class|...`, `export { a, b as c }`,
//     `export default`, TypeScript `interface|type|enum`, CommonJS `module.exports = { ... }`, `module.exports.x =` and
//     `exports.x =`. The line is the definition's line when the file has one, else the export line. Python, Go and
//     Rust files (CTX-MAP-LANG-1) list their public definitions from line patterns (LANG_DEFS) and match their tests
//     by the language's file names (test_x.py, x_test.py, x_test.go, tests/x.rs).
//   - importers: one `git grep -l -F` for the owned files' base names (tracked) gives the candidates; each
//     candidate's import specifiers come from scripts/test-changed.mjs's scanCode (the same lexer the test pick builds
//     its import graph with; loaded read-only by loadScanner, only from the plugin's own repo copy) or, without it, a
//     regex. A relative specifier is resolved from the file's folder and each folder above it, with the usual
//     extensions (the cli/context.mjs rule test-changed.mjs uses).
//   - tests: importers that are test files, test files that name the file (spawned scripts), and a test named after it
//     (<stem>.test.*). Only direct ones: the gate's pick (test-changed.mjs) may add more.
//   - commits (CTX-MAP-FIX-1): only for a fix round (<ID>-rN) or a regression mission, a short `git log -n 5` run
//     after the importer and test search (so history never eats the time for definitions, calls and tests), the
//     newest one per file. The default start runs no git log.
// CTX-MAP-FIX-1 (external review 13.12): an index file is searched by its folder name (an importer of `./orders`
// never names `index`); a plain relative resolution ranks before a parent-folder match (shown as a candidate);
// tests are also matched by file name (owned tests first, then one `git ls-files` name lookup in the time budget),
// a name-only match is a candidate; a file that was not read says why (missing, over 2 MiB, unreadable), never
// "new file" for all three; an unknown runner shows only the test files, never a guessed vitest command; a search cut
// by the time limit says "partly searched", apart from "none found".
// Capped (DEFAULT_MAX_CHARS, about 2,500 tokens at 4 characters a token): lists are capped first, then whole file
// sections are dropped from the end; the pack ends with a "Cut:" line that says what was left out. A time limit
// (DEFAULT_TIME_LIMIT_MS) stops the importer scan early and says so. The pack is a help, never a gate: prepare-track
// writes it best effort and a track works the same without it.
//
// Pure (buildPack and the scans) except writeContextPack and loadScanner. Tested in lib/__tests__/contextPack.test.ts.
// =============================================================
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MAX_CHARS = 10_000; // about 2,500 tokens
const DEFAULT_TIME_LIMIT_MS = 900;
const MAX_EXPORTS = 40;
const MAX_IMPORTERS = 12;
const MAX_CALLS = 8;
const MAX_SIGS = 6;
const MAX_TESTS = 10; // the mission's "at most 10 files per vitest call"
const MAX_COMMITS = 5;
// CTX-MAP-LANG-1: Python, Go and Rust files get the same map from line patterns (no AST): definitions, the candidate
// search and the test name lookup; their imports are not resolved (tests are found by name or by naming the file).
const CODE_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|mts|cts|py|go|rs|sql)$/;
const CODE_GLOBS = ['*.js', '*.mjs', '*.cjs', '*.ts', '*.tsx', '*.jsx', '*.mts', '*.cts', '*.py', '*.go', '*.rs', '*.sql'];
const RESOLVE_EXT = ['', '.ts', '.tsx', '.mjs', '.js', '.cjs', '.json', '/index.ts', '/index.mjs', '/index.js'];
// JS/TS: __tests__/ and *.test|spec.*; Python: test_*.py and *_test.py; Go: *_test.go; Rust: tests/*.rs.
const TEST_FILE =
  /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|(^|\/)tests\/(?:[^/]+\/)*[^/]+\.rs$/;
/** The test file base names (without the extension) a source file of the given extension is named by (pure). */
const LANG_TEST_STEMS = {
  py: (s) => [`test_${s}`, `${s}_test`],
  go: (s) => [`${s}_test`],
  rs: (s) => [s, `${s}_test`, `test_${s}`],
};
const ID = '[A-Za-z_$][\\w$]*';

const posix = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');
const isTestFile = (p) => TEST_FILE.test(posix(p));
const baseName = (p) => posix(p).split('/').pop();
const stemOf = (p) => baseName(p).replace(/\.[^.]+$/, '');
const dirOf = (p) => {
  const i = posix(p).lastIndexOf('/');
  return i < 0 ? '' : posix(p).slice(0, i);
};

/** The line (1-based) where `name` is defined in the file, or null. */
function definitionLine(lines, name) {
  const re = defRegex(name);
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) return i + 1;
  return null;
}

const DECL = new RegExp(
  `^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\*?|class|const|let|var|interface|type|enum)\\s+(${ID})`,
);

/** CTX-MAP-FIX-1: every declared name with its first line, in one pass over the lines (pure): Map(name -> line). */
function declLines(lines) {
  const by = new Map();
  for (let i = 0; i < lines.length; i++) {
    const m = DECL.exec(lines[i]);
    if (m && !by.has(m[1])) by.set(m[1], i + 1);
  }
  return by;
}

const { escapeRe } = require('./escapeRe.js');

function defRegex(name) {
  return new RegExp(
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function\\*?|class|const|let|var|interface|type|enum)\\s+${escapeRe(name)}\\b`,
  );
}

/**
 * CTX-START-1: where a `name` that was at `line` of a file is now (pure). A name is only trusted when exactly one
 * declaration of it is in the same file: 'same' (still at the line), 'moved' (one match elsewhere), 'ambiguous'
 * (several: `candidates`), 'gone' (none). The result only updates navigation, never the validity of an approval.
 * @param {string} text the file's current text
 * @param {string} name
 * @param {number} line the 1-based line the reference named
 * @returns {{ status: 'same' | 'moved' | 'ambiguous' | 'gone', line?: number, candidates?: number[] }}
 */
function resolveMoved(text, name, line) {
  const lines = String(text ?? '').split(/\r?\n/);
  const re = defRegex(name);
  const hits = [];
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i + 1);
  if (hits.includes(line)) return { status: 'same', line };
  if (hits.length === 1) return { status: 'moved', line: hits[0] };
  if (hits.length > 1) return { status: 'ambiguous', candidates: hits.slice(0, 3) };
  return { status: 'gone' };
}

const REF_FILE = '[\\w@./-]+\\.(?:js|mjs|cjs|ts|tsx|jsx|mts|cts)';

/**
 * `file:line name` references in a mission or review text (pure): [{ file, line, name }]. The name is the identifier
 * right after the line number (optionally in backticks or after `(`); a reference without a name is not listed.
 * @param {string} text
 */
function parseRefs(text) {
  const re = new RegExp(`(${REF_FILE}):(\\d+)(?:[\\s:,(\`'"]+)(${ID})`, 'g');
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(String(text ?? '')))) {
    const key = `${m[1]}:${m[2]}:${m[3]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: posix(m[1]), line: Number(m[2]), name: m[3] });
  }
  return out;
}

/** Code files named in a text (the mission and the read-first list), as navigation candidates only (pure). */
const REF_FILE_G = new RegExp(REF_FILE, 'g');
function missionCodeFiles(text, exists, max = 3) {
  const out = [];
  for (const m of String(text ?? '').matchAll(REF_FILE_G)) {
    const p = posix(m[0]);
    // Never a path outside the worktree: absolute (`/x`, `C:/x`) or climbing (`../x`).
    if (p.startsWith('..') || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.split('/').includes('..')) continue;
    if (!out.includes(p) && !isTestFile(p) && exists(p)) out.push(p);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * CTX-START-1 (review M2): the extra reference text of a fix round or continuation, so the `file:line name` references
 * in its prompt and in the findings file it names ("The findings to fix: <path>") are resolved by name like the
 * mission's own. Pure over `read` (a path -> text or null); a missing prompt gives ''. Never throws.
 * @param {string | null} promptText the round's prompt-<TRACK>.md
 * @param {(p: string) => string | null} read
 */
function roundRefText(promptText, read) {
  const prompt = String(promptText ?? '');
  if (!prompt) return '';
  // AUD-B1-2 (12d): a quoted path ("..." or `...`) may hold spaces (a Windows user folder); a bare one ends at a space.
  const m = /The findings to fix: (?:"([^"\n]+)"|`([^`\n]+)`|(\S+))/.exec(prompt);
  let findings = null;
  try {
    findings = m ? read(m[1] ?? m[2] ?? m[3].replace(/[.,;:]+$/, '')) : null;
  } catch {
    findings = null; // error-ignored: an unreadable findings file only loses its references
  }
  return [prompt, findings].filter((s) => typeof s === 'string' && s).join('\n');
}

/**
 * AUD-B1-2 (12a): the mission text the pack reads (pure over `readMission`): a long mission is stored as a one-line
 * path (<dataFolder>/mission/<id>.md), so the file's text when the reader gives one, else the field as it is.
 * @param {unknown} mission the task's mission field
 * @param {(m: string) => string | null} readMission lib/missionPath.js readMissionText with the caller's roots
 * @returns {string | null}
 */
function missionBody(mission, readMission) {
  if (typeof mission !== 'string' || !mission) return null;
  if (mission.includes('\n')) return mission;
  let text = null;
  try {
    text = readMission(mission);
  } catch {
    text = null; // error-ignored: an unreadable mission file leaves the field as the text, as before
  }
  return typeof text === 'string' && text ? text : mission;
}

/** The owned files, or (none owned) the mission's code files as navigation candidates only (pure). */
function ownedOrCandidates(owned, missionText, exists) {
  if (owned.length) return { owned, navOnly: false };
  const cand = missionCodeFiles(missionText, exists);
  return cand.length ? { owned: cand, navOnly: true } : { owned, navOnly: false };
}

/** Known root files that exist only in the main tree (pure over the two existence checks). */
function mainOnlyFiles(inMain, inWorktree, known = ['queue.config.json', '.env', 'plans']) {
  return known.filter((p) => inMain(p) && !inWorktree(p)).map((p) => (p === 'plans' ? 'plans/' : p));
}

/** The READY answer: the first line unchanged (parsers match ^READY <ID>:), the start block on the lines below. */
function readyOutput(readyLine, startLines) {
  return [readyLine, ...(startLines ?? [])].join('\n');
}

// CTX-MAP-LANG-1: the public definitions of Python, Go and Rust, one line pattern each (no AST, no nesting).
// Python: a top-level def/async def/class whose name does not start with `_`. Go: a top-level func (also a method,
// `func (r T) Name`) or type whose name starts upper case (Go's export rule). Rust: `pub` (also `pub(crate)`) fn,
// struct, enum, trait, type, const, static or mod, at any indent (impl methods too).
const LANG_DEFS = {
  py: { re: /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/, keep: (n) => !n.startsWith('_') },
  go: { re: /^(?:func\s+(?:\([^)]*\)\s*)?|type\s+)([A-Za-z_]\w*)/, keep: (n) => /^[A-Z]/.test(n) },
  rs: {
    re: /^\s*pub(?:\([^)]*\))?\s+(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*(?:fn|struct|enum|trait|type|const|static|mod|union)\s+([A-Za-z_]\w*)/,
    keep: () => true,
  },
  sql: {
    re: /^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(?:unique\s+)?(?:table|materialized\s+view|view|function|procedure|trigger|policy|type|index)\s+(?:if\s+not\s+exists\s+)?(?:(?:"([^"]+)"|([A-Za-z_]\w*))\.)?(?:"([^"]+)"|([A-Za-z_]\w*))/i,
    keep: () => true,
  },
};

/** The public definitions of a Python, Go, Rust or SQL file: [{ name, line }] in file order, each name once (pure). */
function langDefs(text, ext) {
  const spec = LANG_DEFS[ext];
  const out = [];
  const seen = new Set();
  const lines = String(text ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = spec.re.exec(lines[i]);
    let name = null;
    if (m) {
      if (ext === 'sql') {
        const schema = m[1] ?? m[2] ?? '';
        const obj = m[3] ?? m[4] ?? '';
        name = schema && obj ? `${schema}.${obj}` : obj;
      } else {
        name = m[1] ?? m[2] ?? null;
      }
    }
    if (name && spec.keep(name) && !seen.has(name)) {
      seen.add(name);
      out.push({ name, line: i + 1 });
    }
  }
  return out;
}

/**
 * The exported names of a code file with their line: [{ name, line }] in file order, each name once. With a `file`
 * path ending in .py, .go or .rs (CTX-MAP-LANG-1) the language's public definitions instead of the JS/TS scan.
 * @param {string} text
 * @param {string} [file]
 */
function exportNames(text, file) {
  const ext = file ? /\.([^.]+)$/.exec(posix(file))?.[1] : null;
  if (ext && LANG_DEFS[ext]) return langDefs(text, ext);
  const lines = String(text ?? '').split(/\r?\n/);
  const out = [];
  const seen = new Set();
  // One pass collects the declarations; the per-name rescan stays only as the reserve for a name it did not catch.
  const decls = declLines(lines);
  const add = (name, exportLine) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    const def = name === 'default' ? null : (decls.get(name) ?? definitionLine(lines, name));
    out.push({ name, line: def || exportLine });
  };
  const decl = new RegExp(
    `^\\s*export\\s+(?:declare\\s+)?(?:async\\s+)?(?:abstract\\s+)?(?:function\\*?|class|const|let|var|interface|type|enum)\\s+(${ID})`,
  );
  const named = /^\s*export\s*(?:type\s*)?\{(.*)$/;
  const cjsBlock = /^\s*module\.exports\s*=\s*\{/;
  const cjsOne = new RegExp(`^\\s*(?:module\\.)?exports\\.(${ID})\\s*=`);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if ((m = decl.exec(line))) add(m[1], i + 1);
    else if (/^\s*export\s+default\b/.test(line)) add('default', i + 1);
    else if ((m = named.exec(line))) {
      // AUD-B1-2 (12g): a multi-line `export {` list runs to its closing brace; each name keeps its own line.
      let j = i;
      let body = m[1];
      const parts = [];
      for (;;) {
        const close = body.indexOf('}');
        for (const part of (close < 0 ? body : body.slice(0, close)).split(',')) parts.push({ part, line: j + 1 });
        if (close >= 0 || j + 1 >= lines.length) break;
        body = lines[++j];
      }
      for (const { part, line: at } of parts) {
        const words = part.replace(/\/\/.*$/, '').trim().split(/\s+as\s+/);
        const name = (words[1] ?? words[0]).trim();
        if (new RegExp(`^${ID}$`).test(name)) add(name, at);
      }
      i = j;
    } else if (cjsBlock.test(line)) {
      // Collect the block to its closing brace (depth 0), keeping the line of each top-level entry.
      let depth = 0;
      let j = i;
      let started = false;
      let cur = '';
      let curLine = i + 1;
      const entries = [];
      for (; j < lines.length; j++) {
        const text0 = j === i ? line.slice(line.indexOf('{')) : lines[j];
        const t = text0.replace(/\/\/.*$/, '');
        for (const ch of t) {
          if (ch === '{' || ch === '[' || ch === '(') {
            depth++;
            if (!started) {
              started = true;
              continue;
            }
          } else if (ch === '}' || ch === ']' || ch === ')') {
            depth--;
            if (depth === 0) break;
          }
          if (depth === 1 && ch === ',') {
            entries.push({ text: cur, line: curLine });
            cur = '';
            continue;
          }
          if (!cur.trim() && /\S/.test(ch)) curLine = j + 1;
          cur += ch;
        }
        if (started && depth === 0) break;
        cur += '\n';
      }
      if (cur.trim()) entries.push({ text: cur, line: curLine });
      for (const e of entries) {
        const m2 = new RegExp(`^\\s*(?:async\\s+)?(?:\\.\\.\\.)?(?:['"]([^'"]+)['"]|(${ID}))`).exec(e.text);
        if (m2 && !/^\s*\.\.\./.test(e.text)) add(m2[1] ?? m2[2], e.line);
      }
      i = j;
    } else if ((m = cjsOne.exec(line))) add(m[1], i + 1);
  }
  return out;
}

/**
 * BYO-MULTILANG-1: parses `compilerOptions.baseUrl` and `compilerOptions.paths` from a `tsconfig.json` (tolerating
 * JSONC comments and trailing commas). Returns `{ baseUrl, aliases }` or null when absent/invalid. Pure, no I/O.
 */
function parseTsconfigPaths(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    // Strip // and /* */ comments outside string literals, then trailing commas before } or ].
    let clean = '';
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        clean += ch;
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        clean += ch;
        continue;
      }
      if (ch === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
        clean += '\n';
        continue;
      }
      if (ch === '/' && text[i + 1] === '*') {
        i += 2;
        while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
        i++;
        continue;
      }
      clean += ch;
    }
    const obj = JSON.parse(clean.replace(/,\s*([}\]])/g, '$1'));
    const co = obj?.compilerOptions;
    if (!co || typeof co !== 'object') return null;
    const baseUrl = typeof co.baseUrl === 'string' ? posix(co.baseUrl).replace(/\/+$/, '') : '';
    const aliases = [];
    if (co.paths && typeof co.paths === 'object') {
      for (const [pattern, rawTargets] of Object.entries(co.paths)) {
        if (!Array.isArray(rawTargets) || !rawTargets.length) continue;
        const star = pattern.indexOf('*');
        const prefix = star >= 0 ? pattern.slice(0, star) : pattern;
        const suffix = star >= 0 ? pattern.slice(star + 1) : '';
        const targets = rawTargets.filter((t) => typeof t === 'string').map((t) => posix(t));
        if (targets.length) aliases.push({ prefix, suffix, wildcard: star >= 0, targets });
      }
    }
    if (!baseUrl && !aliases.length) return null;
    return { baseUrl, aliases };
  } catch {
    return null;
  }
}

/**
 * The module specifiers a code file names: from the injected scanner (test-changed.mjs scanCode) when there is one,
 * else a regex over import/export from, import() and require() with a string literal (plus Python/Go imports when `file` ends in .py/.go).
 * @param {string} text
 * @param {((text: string) => { specs: string[] }) | null} [scan]
 * @param {string} [file]
 */
function importSpecs(text, scan, file = '') {
  const ext = file ? /\.([^.]+)$/.exec(posix(file))?.[1] : null;
  if (ext === 'py') {
    const out = [];
    for (const line of String(text ?? '').split(/\r?\n/)) {
      const mFrom = /^\s*from\s+(\.{0,4}[A-Za-z0-9_.]*)\s+import\s+(.+)$/.exec(line);
      if (mFrom && mFrom[1]) {
        const raw = mFrom[1];
        const dots = raw.match(/^\.+/)?.[0].length ?? 0;
        const mod = raw.slice(dots).replace(/\./g, '/');
        const prefix = dots > 0 ? (dots > 1 ? '../'.repeat(dots - 1) : './') : '';
        if (mod) {
          out.push(`${prefix}${mod}`);
        } else if (prefix) {
          // `from . import a, b` -> `./a`, `./b`
          const rhs = mFrom[2].replace(/#.*$/, '').replace(/[()]/g, '');
          for (const part of rhs.split(',')) {
            const sym = part.trim().split(/\s+as\s+/)[0].trim();
            if (/^[A-Za-z_]\w*$/.test(sym)) out.push(`${prefix}${sym}`);
          }
        }
        continue;
      }
      const mImp = /^\s*import\s+(.+)$/.exec(line);
      if (mImp) {
        const rhs = mImp[1].replace(/#.*$/, '');
        for (const part of rhs.split(',')) {
          const mod = part.trim().split(/\s+as\s+/)[0].trim();
          if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(mod)) out.push(mod.replace(/\./g, '/'));
        }
      }
    }
    return out;
  }
  if (ext === 'go') {
    const out = [];
    let inBlock = false;
    for (const line of String(text ?? '').split(/\r?\n/)) {
      const stripped = line.replace(/\/\/.*$/, '').trim();
      if (!stripped) continue;
      if (inBlock) {
        if (stripped.startsWith(')')) {
          inBlock = false;
          continue;
        }
        const m = /^(?:[A-Za-z_.]\w*\s+)?"([^"\n]+)"/.exec(stripped);
        if (m) out.push(m[1]);
        continue;
      }
      if (/^import\s*\(/.test(stripped)) {
        inBlock = !stripped.includes(')');
        const inline = /"([^"\n]+)"/.exec(stripped);
        if (inline) out.push(inline[1]);
        continue;
      }
      const single = /^import\s+(?:[A-Za-z_.]\w*\s+)?"([^"\n]+)"/.exec(stripped);
      if (single) out.push(single[1]);
    }
    return out;
  }
  if (typeof scan === 'function') {
    try {
      return [...(scan(String(text ?? '')).specs ?? [])];
    } catch {
      // error-ignored: the scanner is a better reading, the regex below still gives the common forms
    }
  }
  const out = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"`])([^'"`\n]+)\1/gm;
  let m;
  while ((m = re.exec(String(text ?? '')))) out.push(m[2]);
  return out;
}

const PY_RESOLVE_EXT = Object.freeze(['', '.py', '/__init__.py']);

/** Tries a normalized candidate path with standard JS/TS (or Python) extensions + emitted `.js` -> `.ts`/`.tsx` swap. */
function probeJoined(joined, exists, extHint = null) {
  if (!joined || joined.startsWith('..')) return null;
  if (extHint === 'py') {
    return PY_RESOLVE_EXT.map((ext) => joined + ext).find((p) => exists(p)) ?? null;
  }
  const swap = /\.([mc]?)js$/.exec(joined);
  const tries = RESOLVE_EXT.map((ext) => joined + ext);
  if (swap) tries.push(`${joined.slice(0, -swap[0].length)}.${swap[1]}ts`, ...(swap[1] ? [] : [`${joined.slice(0, -3)}.tsx`]));
  return tries.find((p) => exists(p)) ?? null;
}

/**
 * The repo files a relative (or tsconfig alias / Python module) specifier can mean, tried from the file's folder and
 * each folder above it (the cli/context rule in scripts/test-changed.mjs), with the usual extensions.
 */
function resolveSpec(from, spec, exists, tsPaths = null) {
  return resolveRanked(from, spec, exists, tsPaths).map((r) => r.path);
}

/**
 * CTX-MAP-FIX-1 + BYO-MULTILANG-1: resolveSpec with the rank of each match (pure): the plain relative resolution from
 * the file's own folder first (`parent: false`), then Python root/src modules or tsconfig `paths`/`baseUrl` aliases
 * (`parent: false`), then parent folders (`parent: true`, candidate only).
 * @returns {{ path: string, parent: boolean }[]}
 */
function resolveRanked(from, spec, exists, tsPaths = null) {
  const fromExt = from ? /\.([^.]+)$/.exec(posix(from))?.[1] ?? null : null;
  if (/^\.\.?\//.test(spec)) {
    const out = [];
    let dir = dirOf(from);
    let level = 0;
    for (;;) {
      const joined = path.posix.normalize(path.posix.join(dir || '.', spec));
      const hit = probeJoined(joined, exists, fromExt);
      if (hit) out.push({ path: hit, parent: level > 0 });
      if (!dir) break;
      dir = dirOf(dir);
      level++;
    }
    return out;
  }
  if (fromExt === 'py') {
    const out = [];
    for (const root of ['', 'src']) {
      const joined = path.posix.normalize(root ? path.posix.join(root, spec) : spec);
      const hit = probeJoined(joined, exists, 'py');
      if (hit && !out.some((x) => x.path === hit)) out.push({ path: hit, parent: false });
    }
    return out;
  }
  if (!tsPaths) return [];
  const out = [];
  const base = tsPaths.baseUrl && tsPaths.baseUrl !== '.' ? tsPaths.baseUrl : '';
  for (const al of tsPaths.aliases ?? []) {
    if (al.wildcard) {
      if (
        spec.length < al.prefix.length + al.suffix.length ||
        !spec.startsWith(al.prefix) ||
        (al.suffix && !spec.endsWith(al.suffix))
      )
        continue;
      const mid = spec.slice(al.prefix.length, al.suffix ? spec.length - al.suffix.length : spec.length);
      for (const tgt of al.targets) {
        const expanded = tgt.replace('*', mid);
        const joined = path.posix.normalize(base ? path.posix.join(base, expanded) : expanded);
        const hit = probeJoined(joined, exists);
        if (hit && !out.some((x) => x.path === hit)) out.push({ path: hit, parent: false });
      }
    } else if (spec === al.prefix) {
      for (const tgt of al.targets) {
        const joined = path.posix.normalize(base ? path.posix.join(base, tgt) : tgt);
        const hit = probeJoined(joined, exists);
        if (hit && !out.some((x) => x.path === hit)) out.push({ path: hit, parent: false });
      }
    }
  }
  if (!out.length && base && !spec.startsWith('node:')) {
    const joined = path.posix.normalize(path.posix.join(base, spec));
    const hit = probeJoined(joined, exists);
    if (hit) out.push({ path: hit, parent: false });
  }
  return out;
}

/**
 * The exact command that runs the given test files, or null when the runner is unknown (CTX-MAP-FIX-1: never a
 * guessed vitest command). `runFiles` (tests.runFiles, `{files}` placeholder) is the project's confirmed form and wins.
 */
function runCommand(tests, runner, runFiles = null) {
  const files = tests.join(' ');
  if (runFiles) return runFiles.replace('{files}', files);
  if (!runner) return null;
  if (runner === 'jest') return `npx jest ${files}`;
  if (runner === 'vitest') return `npx vitest run ${files}`;
  return `${runner} ${files}`;
}

/** The name an owned code file is searched and test-matched by: its stem, or for `<dir>/index.*` the folder name. */
function nameStem(p) {
  const s = stemOf(p);
  return s === 'index' && dirOf(p) ? baseName(dirOf(p)) : s;
}

/**
 * Whether test file `c` is named after source file `f` (pure): `<stem>.test.*` for JS/TS; for Python, Go and Rust
 * (CTX-MAP-LANG-1) the language's own form with the same extension: test_<stem>.py, <stem>_test.py, <stem>_test.go,
 * tests/<stem>.rs.
 */
function testNamedAfter(c, f) {
  const stem = nameStem(f);
  const base = baseName(c);
  if (base.startsWith(`${stem}.`)) return true;
  const ext = /\.([^.]+)$/.exec(posix(f))?.[1];
  const forms = LANG_TEST_STEMS[ext];
  return Boolean(forms) && base.endsWith(`.${ext}`) && forms(stem).includes(stemOf(c));
}

/**
 * The git ls-files patterns that find the tests named after the given stems (pure). A form that starts with a word
 * (test_, tests/) is anchored on a path separator, at the root or below a folder (cicd-RV45 bonus, CTX-MAP-LANG-1
 * review): `*tests/x.rs` also matched contests/x.rs, and `*test_x.py` latest_x.py.
 */
function testNamePatterns(stems) {
  const anchored = (p) => [p, `*/${p}`];
  return stems.flatMap((s) => [
    `*${s}.test.*`,
    `*${s}.spec.*`,
    ...anchored(`test_${s}.py`),
    `*${s}_test.py`,
    `*${s}_test.go`,
    ...anchored(`tests/${s}.rs`),
    `*${s}_test.rs`,
    ...anchored(`test_${s}.rs`),
  ]);
}

/** CTX-MAP-FIX-1: the words the candidate search looks for (pure): stems, the folder name instead of `index`. */
function searchStems(codeFiles) {
  return [...new Set((codeFiles ?? []).map(posix).filter((p) => CODE_EXT.test(p)).map(nameStem))];
}

const MAX_READ_BYTES = 2 * 1024 * 1024;

/**
 * CTX-MAP-FIX-1: the file reads of writeContextPack (fs only, no process): `read(p)` gives the text or null, and
 * `status(p)` says why a file was not read: 'missing', 'large' (over 2 MiB) or 'unreadable' ('ok' when read).
 * @param {string} root
 */
function fileReader(root) {
  const cache = new Map();
  const load = (p) => {
    if (cache.has(p)) return cache.get(p);
    let r;
    try {
      const st = fs.statSync(path.join(root, p));
      if (!st.isFile()) r = { text: null, status: 'unreadable' };
      else if (st.size >= MAX_READ_BYTES) r = { text: null, status: 'large' };
      else r = { text: fs.readFileSync(path.join(root, p), 'utf8'), status: 'ok' };
    } catch (e) {
      r = { text: null, status: e && e.code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    cache.set(p, r);
    return r;
  };
  return { read: (p) => load(p).text, status: (p) => load(p).status };
}

const NOT_READ = {
  missing: '- new file (not in the tree yet)',
  large: '- large file (over 2 MiB, exists, not read here): open it with Read offset/limit',
  unreadable: '- exists but could not be read: open it yourself, do not create it',
};

/** `git log --format=%x1e%h %ad %s --date=short --name-only` output to Map(file -> [{ sha, date, subject }]). */
function parseLog(out) {
  const by = new Map();
  for (const rec of String(out ?? '').split('\u001e')) {
    const lines = rec.split(/\r?\n/);
    const head = lines.shift()?.trim();
    if (!head) continue;
    const m = /^(\S+)\s+(\S+)\s+(.*)$/.exec(head);
    if (!m) continue;
    for (const f of lines.map((l) => posix(l.trim())).filter(Boolean)) {
      if (!by.has(f)) by.set(f, []);
      by.get(f).push({ sha: m[1], date: m[2], subject: m[3] });
    }
  }
  return by;
}

/**
 * CTX-MAP-FIX-1: whether the pack shows git history (pure): a fix round (<ID>-rN) or a mission about a regression.
 * The default start runs no git log.
 */
function historyWanted(track, mission) {
  return /-r\d+$/i.test(String(track ?? '')) || /\bregress(ion|ions|ed)?\b/i.test(String(mission ?? ''));
}

const TIME_LIMIT_WHY = 'the time limit stopped the search';
const isPattern = (p) => /[*?[\]{}]/.test(p) || /\/$/.test(p);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

/**
 * The pack text for a track, from injected reads (pure).
 * @param {object} o
 * @param {string} o.track
 * @param {string[]} o.owned the task's owned_files (and shared_patch)
 * @param {(p: string) => string | null} o.read the text of a repo file, null when it does not exist
 * @param {(stems: string[]) => string[]} o.grep candidate files that contain one of the stems
 * @param {(files: string[]) => string} [o.log] git log output (see parseLog); none: no commits shown
 * @param {(p: string) => string} [o.status] why read gave null: 'missing' | 'large' | 'unreadable' (fileReader)
 * @param {(stems: string[]) => string[] | null} [o.listTests] tracked test files by name; null: no time or failed
 * @param {string | null} [o.runFiles] tests.runFiles (`{files}` placeholder), the confirmed command form
 * @param {number} [o.maxCommits] commits shown per file (default 5; writeContextPack shows 1)
 * @param {string[]} [o.files] the repo's files (else exists() asks read)
 * @param {(p: string) => boolean} [o.exists]
 * @param {Function | null} [o.scan] test-changed.mjs scanCode
 * @param {string | null} [o.runner] 'vitest', 'jest' or a command
 * @param {number} [o.maxChars]
 * @param {() => number} [o.now]
 * @param {number} [o.deadline] a now() value after which the scanner no longer confirms the regex reading
 * @param {number} [o.stopAt] a now() value after which the importer search stops reading candidates
 * @param {string} [o.scanner] how the import specifiers were read, for the header
 * @returns {{ text: string, cut: string[] }}
 */
function buildPack(o) {
  const maxChars = o.maxChars ?? DEFAULT_MAX_CHARS;
  const now = o.now ?? Date.now;
  const fileSet = o.files ? new Set(o.files.map(posix)) : null;
  const exists = o.exists ?? ((p) => (fileSet ? fileSet.has(p) : o.read(p) !== null));
  const cut = [];
  const owned = [...new Set((o.owned ?? []).map(posix).filter(Boolean))];
  const files = owned.filter((p) => !isPattern(p));
  const patterns = owned.filter(isPattern);
  const codeOwned = files.filter((p) => CODE_EXT.test(p));

  // Importers and tests: candidates from one grep, then the specifiers of each candidate.
  const importers = new Map(files.map((f) => [f, new Set()]));
  const tests = new Map(files.map((f) => [f, new Set()]));
  const nameTests = new Map(files.map((f) => [f, new Set()])); // matched by file name only: candidates
  const parentOnly = new Map(files.map((f) => [f, new Set()])); // importers via a parent-folder match: candidates
  const stems = searchStems(codeOwned);
  const times = {};
  const tScan = now();
  let partial = false;
  let partialWhy = TIME_LIMIT_WHY; // why the search is partial, said beside "partly searched"
  let candidates = [];
  if (stems.length) {
    try {
      candidates = (o.grep(stems) ?? []).map(posix).filter((p) => CODE_EXT.test(p));
    } catch {
      // cicd-RV40: a failed or timed-out search is a partial search, so the pack says "partly searched", not "none found".
      cut.push('importers (the search for them failed)');
      partial = true;
      partialWhy = 'the search for importers failed or ran out of time';
    }
  }
  const ownedSet = new Set(codeOwned);
  // Only a specifier whose last part can name an owned file (or exact tsconfig alias / Go package dir) is resolved.
  const specNames = new Set(stems);
  for (const f of codeOwned) if ((stemOf(f) === 'index' || stemOf(f) === '__init__') && dirOf(f)) specNames.add(baseName(dirOf(f)));
  const tsPaths = o.tsPaths !== undefined ? o.tsPaths : parseTsconfigPaths(o.read('tsconfig.json'));
  const exactAliases = new Set((tsPaths?.aliases ?? []).filter((a) => !a.wildcard).map((a) => a.prefix));
  const ownedGoDirs = new Map();
  for (const f of codeOwned) {
    if (!f.endsWith('.go')) continue;
    const d = dirOf(f);
    if (!d) continue;
    if (!ownedGoDirs.has(d)) ownedGoDirs.set(d, []);
    ownedGoDirs.get(d).push(f);
  }
  // Map(owned file -> 'direct' | 'parent'): the plain relative resolution wins; a parent-folder match counts only
  // when the plain one finds no file, and is then a candidate.
  const hitsIn = (c, specs) => {
    const hits = new Map();
    const isGo = c.endsWith('.go');
    for (const spec of specs) {
      if (isGo && ownedGoDirs.size) {
        const cleanSpec = spec.replace(/\/+$/, '');
        for (const [d, goFiles] of ownedGoDirs) {
          if (cleanSpec === d || cleanSpec.endsWith(`/${d}`)) {
            for (const gf of goFiles) if (gf !== c) hits.set(gf, 'direct');
          }
        }
        continue;
      }
      if (!exactAliases.has(spec) && !specNames.has(stemOf(spec.replace(/\/+$/, '')))) continue;
      const ranked = resolveRanked(c, spec, exists, tsPaths);
      const use = ranked.length && !ranked[0].parent ? [ranked[0]] : ranked;
      for (const r of use) {
        if (!ownedSet.has(r.path) || r.path === c) continue;
        if (!r.parent) hits.set(r.path, 'direct');
        else if (!hits.has(r.path)) hits.set(r.path, 'parent');
      }
    }
    return hits;
  };
  const nameMatch = (c, f) => c !== f && isTestFile(c) && testNamedAfter(c, f);
  // The regex reads every candidate (cheap); the scanner (it skips comments and strings) confirms the files the regex
  // links to an owned file, while the time allows. Past the time limit the regex reading stands, said in the Cut line.
  // Past the hard limit (stopAt) the reading stops, also said there (a hub file can have hundreds of candidates).
  let regexOnly = 0;
  let readCount = 0;
  for (const c of candidates) {
    if (o.stopAt !== undefined && now() > o.stopAt) {
      cut.push(`the importer search at the time limit (${readCount} of ${candidates.length} candidate files read)`);
      partial = true;
      break;
    }
    readCount++;
    const text = o.read(c);
    if (text === null || text === undefined) continue;
    let hits = hitsIn(c, importSpecs(text, null, c));
    if (hits.size && typeof o.scan === 'function') {
      if (o.deadline === undefined || now() <= o.deadline) hits = hitsIn(c, importSpecs(text, o.scan, c));
      else regexOnly++;
    }
    for (const f of codeOwned) {
      if (f === c) continue;
      if (hits.has(f)) {
        if (hits.get(f) === 'parent') parentOnly.get(f).add(c);
        importers.get(f).add(c);
        if (isTestFile(c)) tests.get(f).add(c);
      } else if (isTestFile(c) && text.includes(baseName(f))) {
        tests.get(f).add(c);
      } else if (nameMatch(c, f)) {
        nameTests.get(f).add(c);
      }
    }
  }
  if (regexOnly) cut.push(`the scanner check of ${regexOnly} importer(s) at the time limit (the regex reading is shown)`);
  times.scan = now() - tScan;
  // A test named after the file is a candidate even before it imports it (a new file in red first): the owned test
  // paths first, then the known files, then (still missing, time left) one tracked-file name lookup.
  const tNames = now();
  const sources = [...codeOwned, ...(fileSet ?? candidates)];
  for (const f of codeOwned) {
    if (isTestFile(f)) continue;
    for (const c of sources) if (nameMatch(c, f) && !tests.get(f).has(c)) nameTests.get(f).add(c);
  }
  const lacking = codeOwned.filter((f) => !isTestFile(f) && !tests.get(f).size && !nameTests.get(f).size);
  if (lacking.length && typeof o.listTests === 'function') {
    let listed = null;
    if (o.stopAt === undefined || now() <= o.stopAt) {
      try {
        listed = o.listTests(searchStems(lacking));
      } catch {
        listed = null;
      }
    }
    if (!Array.isArray(listed)) {
      partial = true;
      cut.push('the test name lookup (time limit or git failed)');
    } else for (const f of lacking) for (const c of listed.map(posix)) if (nameMatch(c, f)) nameTests.get(f).add(c);
  }
  times.names = now() - tNames;

  // History last (CTX-MAP-FIX-1): only when a log is given, after definitions, importers and tests.
  const tLog = now();
  let logBy = new Map();
  if (files.length && typeof o.log === 'function') {
    try {
      logBy = parseLog(o.log(files));
    } catch {
      cut.push('commits (git log failed)');
    }
  }
  times.log = now() - tLog;
  const maxCommits = o.maxCommits ?? MAX_COMMITS;
  const ownedTests = new Set(codeOwned.filter(isTestFile));
  // Owned test paths first, then the rest in path order.
  const ordered = (set) => [...set].sort((a, b) => Number(ownedTests.has(b)) - Number(ownedTests.has(a)) || (a < b ? -1 : a > b ? 1 : 0));
  const importerList = (f) => {
    const all = [...importers.get(f)].filter((p) => !isTestFile(p));
    return [...all.filter((p) => !parentOnly.get(f).has(p)).sort(), ...all.filter((p) => parentOnly.get(f).has(p)).sort()];
  };
  const cmdFor = (ts) => runCommand(ts, o.runner ?? null, o.runFiles ?? null);
  const unknownRunner = (ts) => `${ts.join(', ')} (test runner unknown: run them with the project's test command)`;
  const ownedPrefixes = [...patterns].filter((p) => p.endsWith('/')).map((p) => p);
  const readsList = [...new Set((o.reads ?? []).map(posix).filter(Boolean))];
  const readsSet = new Set(readsList.filter((p) => !p.endsWith('/')));
  const readsPrefixes = readsList.filter((p) => p.endsWith('/'));
  const pathTag = (p) => {
    if (ownedSet.has(p) || ownedPrefixes.some((d) => p.startsWith(d))) return '[owned]';
    if (readsSet.has(p) || readsPrefixes.some((d) => p.startsWith(d))) return '[reads]';
    return '[UNOWNED!]';
  };
  const missionText = String(o.mission ?? '');
  const helperImportsOf = (testText, srcFile) => {
    const out = [];
    const seen = new Set();
    const re = /(?:^\s*import\s[^;'"]*?from\s+|require\s*\(\s*)['"](\.[^'"]+)['"]/gm;
    let m;
    while ((m = re.exec(String(testText ?? '')))) {
      const spec = m[1];
      if (stemOf(spec) === stemOf(srcFile) || seen.has(spec)) continue;
      seen.add(spec);
      out.push(spec);
      if (out.length >= 4) break;
    }
    return out;
  };

  // Sections, one per owned file.
  const sections = [];
  const facts = new Map(); // CTX-START-1: what readyStartBlock shows, per owned code file
  const notes = new Map(); // CTX-MAP-FIX-1: owned files that exist but were not read: 'large' | 'unreadable'
  for (const f of files) {
    const lines = [`## ${f}`];
    const text = o.read(f);
    const ex = text !== null && text !== undefined && CODE_EXT.test(f) ? exportNames(text, f) : [];
    if (text !== null && text !== undefined && CODE_EXT.test(f) && !isTestFile(f)) {
      facts.set(f, {
        lineCount: text.replace(/\r?\n$/, '').split(/\r?\n/).length,
        exports: ex,
        importers: importerList(f),
        tests: [...ordered(tests.get(f)), ...ordered(nameTests.get(f))],
        nameOnly: ordered(nameTests.get(f)),
        partial,
        partialWhy,
        imports: importSpecs(text, o.scan ?? null, f).filter((s) => /^\.\.?\//.test(s)),
      });
    }
    if (text === null || text === undefined) {
      let st = 'missing';
      try {
        st = typeof o.status === 'function' ? o.status(f) : 'missing';
      } catch {
        st = 'unreadable';
      }
      lines.push(NOT_READ[st] ?? NOT_READ.missing);
      if (st === 'large' || st === 'unreadable') notes.set(f, st);
    }
    const srcLines = text !== null && text !== undefined && CODE_EXT.test(f) ? text.split(/\r?\n/) : null;
    const nonDefault = srcLines ? ex.filter((e) => e.name !== 'default') : [];
    const named = srcLines && missionText ? nonDefault.filter((e) => new RegExp(`\\b${escapeRe(e.name)}\\b`).test(missionText)) : [];
    if (CODE_EXT.test(f) && isTestFile(f)) {
      const cmd = cmdFor([f]);
      lines.push(cmd ? `- test file, run it: \`${cmd}\`` : `- test file: ${unknownRunner([f])}`);
    } else if (srcLines) {
      const shown = ex.slice(0, MAX_EXPORTS).map((e) => `${e.name}:${e.line}`);
      let extra = '';
      if (ex.length > MAX_EXPORTS) {
        extra = ` (+${ex.length - MAX_EXPORTS} more exports not shown)`;
        cut.push(`${f}: ${ex.length - MAX_EXPORTS} exports`);
      }
      lines.push(`- exports (${ex.length}): ${shown.length ? shown.join(', ') : 'none'}${extra}`);
      // CONTEXTPACK-CALLERS-1: 1-line signatures for key exported functions/classes (mission-named first).
      const isKeyDecl = (e) => /\bfunction\b|\bclass\b|=>/.test(srcLines[e.line - 1] ?? '');
      const keySyms = [...named, ...nonDefault.filter((e) => !named.includes(e) && isKeyDecl(e))].slice(0, MAX_SIGS);
      if (keySyms.length) {
        lines.push('- signatures:');
        for (const sym of keySyms) {
          const sig = (srcLines[sym.line - 1] ?? '').replace(/^\s*export\s+(default\s+)?/, '');
          lines.push(`  - ${sym.name}:${sym.line}  ${lineClip(sig || sym.name, 90)}`);
        }
      }
    }
    if (CODE_EXT.test(f) && !isTestFile(f)) {
      const imp = importerList(f);
      let extra = '';
      if (imp.length > MAX_IMPORTERS) {
        extra = ` (+${imp.length - MAX_IMPORTERS} more importers not shown)`;
        cut.push(`${f}: ${imp.length - MAX_IMPORTERS} importers`);
      }
      const shownImp = imp
        .slice(0, MAX_IMPORTERS)
        .map((p) => (parentOnly.get(f).has(p) ? `${p} (candidate: via a parent folder)` : p));
      const noImp = partial ? `none found so far (partly searched: ${partialWhy})` : 'none found';
      lines.push(`- imported by (${imp.length}): ${imp.length ? shownImp.join(', ') : noImp}${extra}`);
      // CONTEXTPACK-CALLERS-1: up to MAX_CALLS tagged call sites across importers within stopAt.
      if (imp.length && srcLines && nonDefault.length && (o.stopAt === undefined || now() <= o.stopAt)) {
        const fnSyms = nonDefault.filter((e) => !named.includes(e) && /\bfunction\b|=>/.test(srcLines[e.line - 1] ?? ''));
        const callSyms = [...named, ...fnSyms].slice(0, MAX_SIGS);
        if (callSyms.length) {
          const callRes = callSyms.map((s) => ({ name: s.name, call: new RegExp(`\\b${escapeRe(s.name)}\\s*\\(`), def: defRegex(s.name) }));
          const calls = [];
          const seenSite = new Set();
          let totalCalls = 0;
          let capped = false;
          const scanList = imp.slice(0, Math.max(MAX_IMPORTERS, 25));
          for (const c of scanList) {
            if (o.stopAt !== undefined && now() > o.stopAt) {
              capped = true;
              break;
            }
            const ct = o.read(c);
            if (!ct) continue;
            const cl = ct.split(/\r?\n/);
            const tag = pathTag(c);
            for (let i = 0; i < cl.length; i++) {
              const line = cl[i];
              if (/^\s*(?:\/\/|\*|import\b)/.test(line)) continue;
              const hit = callRes.find((r) => r.call.test(line) && !r.def.test(line));
              if (!hit) continue;
              const siteKey = `${c}:${i + 1}`;
              if (seenSite.has(siteKey)) continue;
              seenSite.add(siteKey);
              totalCalls++;
              if (calls.length < MAX_CALLS) calls.push(`  - ${tag} ${c}:${i + 1}  ${lineClip(line, 80)}`);
              if (totalCalls >= MAX_CALLS * 4) {
                capped = true;
                break;
              }
            }
            if (capped) break;
          }
          if (imp.length > scanList.length) capped = true;
          if (calls.length) {
            const more =
              totalCalls > calls.length
                ? ` (+${totalCalls - calls.length}${capped ? '+' : ''} more callers)`
                : capped
                  ? ' (+more importers not scanned)'
                  : '';
            lines.push(`- callers (${totalCalls}${capped ? '+' : ''}):${more}`, ...calls);
          }
        }
      }
      const ts = ordered(tests.get(f));
      const byName = ordered(nameTests.get(f));
      if (!ts.length && !byName.length)
        lines.push(
          partial
            ? `- tests: partly searched (${partialWhy}), none found so far`
            : '- tests: none found (direct imports, name mentions and file names)',
        );
      if (ts.length) {
        let more = '';
        if (ts.length > MAX_TESTS) {
          more = ` (+${ts.length - MAX_TESTS} more tests not shown; the gate's pick runs them)`;
          cut.push(`${f}: ${ts.length - MAX_TESTS} tests from the command`);
        }
        const cmd = cmdFor(ts.slice(0, MAX_TESTS));
        lines.push(`- tests (${ts.length}): ${cmd ? `\`${cmd}\`` : unknownRunner(ts.slice(0, MAX_TESTS))}${more}`);
        const helpers = helperImportsOf(o.read(ts[0]), f);
        if (helpers.length) lines.push(`- test helpers: ${helpers.join(', ')}`);
      }
      if (byName.length) {
        const shown = byName.slice(0, MAX_TESTS);
        const cmd = cmdFor(shown);
        lines.push(
          `- test candidates by file name only (${byName.length}; they do not import or name the file): ${cmd ? `\`${cmd}\`` : unknownRunner(shown)}`,
        );
      }
    }
    const commits = (logBy.get(f) ?? []).slice(0, maxCommits);
    if (commits.length) {
      lines.push('- last commits:');
      for (const c of commits) lines.push(`  - ${c.sha} ${c.date} ${clip(c.subject, 90)}`);
    } else if (text !== null && text !== undefined && typeof o.log === 'function') lines.push('- last commits: none');
    sections.push({ file: f, text: lines.join('\n') });
  }

  const header = [
    `# Context pack: ${o.track}`,
    '',
    'Made by prepare-track from code (export scan, imports' +
      `${o.scanner ? ` via ${o.scanner}` : ''}${typeof o.log === 'function' ? ', git log' : ''}), not by a model. A map to start from: open a file before you ` +
      'edit it, and the gate may pick more tests than listed here.',
  ];
  if (o.navOnly)
    header.push('', 'The files below are not owned by this task: they are named in its mission, shown for navigation only.');
  if (patterns.length) header.push('', ...patterns.map((p) => `- ${p}: a folder or pattern, not mapped`));
  const head = `${header.join('\n')}\n`;

  // The cap: whole sections from the end, then a hard cut.
  const footer = () => (cut.length ? `\nCut: ${cut.join('; ')}.\n` : '');
  let body = sections.map((s) => s.text);
  let dropped = [];
  const total = () =>
    `${head}\n${body.join('\n\n')}\n${dropped.length ? `\nnot shown: ${dropped.join(', ')}\n` : ''}${footer()}`;
  let text = total();
  while (text.length > maxChars && body.length > 0) {
    body = body.slice(0, -1);
    const f = sections[body.length].file;
    dropped = [f, ...dropped];
    if (!cut.some((c) => c.startsWith('file sections over the cap'))) cut.push('file sections over the cap');
    cut[cut.findIndex((c) => c.startsWith('file sections over the cap'))] =
      `file sections over the cap (about ${Math.round(maxChars / 4)} tokens): ${dropped.join(', ')}`;
    text = total();
  }
  if (text.length > maxChars) {
    cut.push('the text past the cap');
    const end = footer();
    text = `${text.slice(0, Math.max(0, maxChars - end.length - 2))}\n${end}`.slice(0, maxChars);
  }
  return { text, cut, facts, notes, times, partial };
}

const START_MAX_CHARS = 1100;
// The mission's "about 12-15 lines": the whole block, the cut note included, never more than this many lines.
const START_MAX_LINES = 15;
// AUD-B1-2 (12b): at most this many Moved lines are checked and listed (the cap trims the block afterwards).
const MAX_MOVED = 6;
const lineClip = (s, n) => clip(String(s).trim().replace(/\s+/g, ' '), n);

/** The `describe/it/test` title line (1-based line, title) of a test text that best fits `name`, or null (pure). */
function pickTest(text, name) {
  const lines = String(text ?? '').split(/\r?\n/);
  const re = /^\s*(?:it|test)(?:\.\w+)?\(\s*(['"`])(.+?)\1/;
  let first = null;
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i]);
    if (!m) continue;
    if (m[2].includes(name)) return { line: i + 1, title: m[2] };
    first = first ?? { line: i + 1, title: m[2] };
  }
  return first;
}

/**
 * CTX-START-1: the start block under the READY line (pure; lines, about 1,000 characters at most): roots, files that
 * exist only in the main tree, per owned file its size and local imports, per symbol the definition (file:line and
 * signature), one real call, one related test with the exact run command, moved references and the map's path.
 * No mandatory read, no model: it only repeats what buildPack already read.
 * @param {object} o
 * @param {Map<string, object>} o.facts from buildPack
 * @param {(p: string) => string | null} o.read
 * @param {string[]} [o.mainOnly] known root files that exist in the main tree and are missing in the worktree
 * @param {string} [o.mainTree] the main tree's path, for the main-only line
 * @param {string} [o.mission] mission text (symbol preference, moved references)
 * @param {string | null} [o.runFiles] tests.runFiles of queue.config.json, `{files}` placeholder
 * @param {string | null} [o.runner] detectRunner result
 * @param {string} [o.packPath]
 * @param {boolean} [o.navOnly] the files are candidates from the mission, not owned
 * @returns {string[]}
 */
function readyStartBlock(o) {
  const out = [];
  const facts = [...(o.facts ?? new Map())];
  const mission = String(o.mission ?? '');
  if (facts.length) {
    const dirs = facts.map(([f]) => dirOf(f));
    let root = dirs[0];
    for (const d of dirs) while (root && d !== root && !d.startsWith(`${root}/`)) root = dirOf(root);
    out.push(`Root  ${root || '.'}/ (all paths relative to the worktree root)${o.navOnly ? '; candidates from the mission, not owned' : ''}`);
  }
  if (o.mainOnly?.length)
    out.push(`Main tree only (missing here, read by absolute path${o.mainTree ? ` under ${o.mainTree}` : ''}): ${o.mainOnly.join(', ')}`);
  // CTX-MAP-FIX-1: an owned file that exists but was not read is never shown as new.
  for (const [f, st] of o.notes ?? new Map())
    out.push(`File  ${f} ${st === 'large' ? 'over 2 MiB, exists, not read: open it with Read offset/limit' : 'exists but could not be read'}`);
  // CTX-START-BUDGET-1: per owned-file line, its file (g) and its rank inside the file, so a multi-file cut can share
  // the budget round-robin (rank 0 of every file, then rank 1 of every file, ...): File 0, first Def 1, Test 2, Run 3,
  // first Use 4, later Def/Use pairs 5 and up, the "+n more symbols" note last.
  const tag = [];
  let g = -1;
  const put = (line, rank) => {
    out.push(line);
    tag[out.length - 1] = { g, rank };
  };
  for (const [f, fact] of facts) {
    g++;
    const imp = [...new Set(fact.imports)].slice(0, 4).join(', ');
    put(`File  ${f} ${fact.lineCount} lines${imp ? `; imports ${imp}` : ''}`, 0);
    const ex = fact.exports.filter((e) => e.name !== 'default');
    const fileLines = (o.read(f) ?? '').split(/\r?\n/);
    const isFn = (e) => /\bfunction\b|=>/.test(fileLines[e.line - 1] ?? '');
    const named = ex.filter((e) => new RegExp(`\\b${escapeRe(e.name)}\\b`).test(mission));
    // Every symbol the mission names (up to 3), else one: the first function, else the first export.
    const syms = named.length ? named.slice(0, 3) : [ex.find(isFn) ?? ex[0]].filter(Boolean);
    // AUD-B1-2 (12c): a script or a default-only module has no symbol lines, but still gets its Test and Run lines.
    if (named.length > 3)
      put(`      +${named.length - 3} more symbols named in the mission, not shown: ${named.slice(3).map((e) => e.name).join(', ')}`, 99);
    for (const [k, sym] of syms.entries()) {
      const sig = (fileLines[sym.line - 1] ?? '').replace(/^\s*export\s+(default\s+)?/, '');
      put(`Def   ${f}:${sym.line}  ${lineClip(sig || sym.name, 90)}`, k ? 3 + 2 * k : 1);
      const call = new RegExp(`\\b${escapeRe(sym.name)}\\s*\\(`);
      const def = defRegex(sym.name);
      let use = null;
      let totalUses = 0;
      for (const c of fact.importers) {
        const ct = o.read(c);
        if (!ct) continue;
        const cl = ct.split(/\r?\n/);
        for (let i = 0; i < cl.length; i++) {
          if (call.test(cl[i]) && !/^\s*(\/\/|\*|import\b)/.test(cl[i]) && !def.test(cl[i])) {
            totalUses++;
            if (!use) use = `Use   ${c}:${i + 1}  ${lineClip(cl[i], 80)}`;
            break;
          }
        }
      }
      const moreUse = use && totalUses > 1 ? ` (+${totalUses - 1} more in context-pack.md)` : '';
      put(
        use ? `${use}${moreUse}` : (fact.importers.length ? `Use   (import only, no visible call) ${fact.importers[0]}` : 'Use   none found (an unexported or new symbol: search by name)'),
        4 + 2 * k,
      );
    }
    const sym = syms[0];
    const t = fact.tests[0];
    if (t) {
      const tt = o.read(t);
      const pick = tt ? pickTest(tt, sym?.name ?? stemOf(f)) : null;
      const cand = fact.nameOnly?.includes(t) ? ' (name match only: a candidate)' : '';
      put(`Test  ${t}${pick ? `:${pick.line}  ${lineClip(pick.title, 70)}` : ''}${cand}`, 2);
      // Only real import statements (a string literal in a test body is not a helper).
      const helper = tt
        ? [...tt.matchAll(/^\s*import\s[^;'"]*?from\s+['"](\.[^'"]+)['"]/gm)].map((m) => m[1]).find((s) => stemOf(s) !== stemOf(f))
        : null;
      const cmd = o.runFiles
        ? o.runFiles.replace('{files}', t)
        : o.runner
          ? runCommand([t], o.runner)
          : null;
      put(`Run   ${cmd ?? 'test runner unknown: run the test file with the project command'}${helper ? `  (helper: ${helper})` : ''}`, 3);
    } else
      put(
        fact.partial
          ? `Test  partly searched (${fact.partialWhy ?? TIME_LIMIT_WHY}), none found so far`
          : 'Test  none found (direct imports, name mentions and file names)',
        2,
      );
  }
  // Moved references: `file:line name` in the mission, checked against the current text of the same file. AUD-B1-2
  // (12b): the cap counts Moved lines, not the whole block (a long block checked only the first reference).
  let movedCount = 0;
  for (const r of parseRefs(mission)) {
    if (movedCount >= MAX_MOVED) break;
    const t = o.read(r.file);
    if (!t) continue;
    const m = resolveMoved(t, r.name, r.line);
    if (m.status === 'moved') out.push(`Moved ${r.file}:${r.line} ${r.name} -> :${m.line}`);
    else if (m.status === 'ambiguous') out.push(`Moved? ${r.file}:${r.line} ${r.name}: several matches at :${m.candidates.join(', :')}`);
    else continue;
    movedCount++;
  }
  if (o.packPath) out.push(`Map   ${o.packPath}`);
  const note = (n) => `+${n} more lines not shown (cap; the map has the rest)`;
  if ((out.join('\n').length > START_MAX_CHARS || out.length > START_MAX_LINES) && facts.length > 1)
    return shareStartBudget(out, tag, note);
  if (out.join('\n').length > START_MAX_CHARS || out.length > START_MAX_LINES) {
    // The first Test and Run lines, the first two Moved lines (a moved reference is what a stale line number needs)
    // and the Map line stay; later lines go from the end first, until both the character and the line cap hold.
    const firstTest = out.findIndex((l) => l.startsWith('Test'));
    const firstRun = out.findIndex((l) => l.startsWith('Run'));
    const moved = out.map((l, i) => (l.startsWith('Moved') ? i : -1)).filter((i) => i >= 0).slice(0, 2);
    const kept = out.map((l, i) => ({ l, i, pin: l.startsWith('Map') || i === firstTest || i === firstRun || moved.includes(i) }));
    let dropped = 0;
    const text = () => [...kept.map((k) => k.l), `+${dropped} more lines not shown (cap; the map has the rest)`].join('\n');
    const over = () => text().length > START_MAX_CHARS || kept.length + 1 > START_MAX_LINES;
    for (let j = kept.length - 1; j >= 0 && over(); j--) {
      if (kept[j].pin) continue;
      kept.splice(j, 1);
      dropped++;
    }
    const lines = kept.map((k) => k.l);
    const mapAt = lines.findIndex((l) => l.startsWith('Map'));
    lines.splice(mapAt < 0 ? lines.length : mapAt, 0, `+${dropped} more lines not shown (cap; the map has the rest)`);
    return lines;
  }
  return out;
}

/**
 * CTX-START-BUDGET-1: the over-cap cut for a start block with two or more owned files (pure). The same 15-line /
 * 1,100-character budget, shared round-robin: the Map line and the first two Moved lines first (as in the one-file
 * cut), then the head lines (Root, main-only, unread files), then rank 0 of every file, rank 1 of every file and so on,
 * then the later Moved lines. A file whose next line does not fit takes no more lines, so each file keeps a prefix of
 * its ranks (never a Use without its Def). Kept lines keep their order; the cut note goes right above the Map line.
 * @param {string[]} out the full block
 * @param {Array<{g: number, rank: number} | undefined>} tag per line of `out`: its owned file and rank, or none
 * @param {(n: number) => string} note the cut note for n lines not shown
 * @returns {string[]}
 */
function shareStartBudget(out, tag, note) {
  const moved = out.map((l, i) => (l.startsWith('Moved') ? i : -1)).filter((i) => i >= 0);
  const idx = out.map((_, i) => i);
  const pins = idx.filter((i) => !tag[i] && (out[i].startsWith('Map') || moved.slice(0, 2).includes(i)));
  const head = idx.filter((i) => !tag[i] && !out[i].startsWith('Map') && !out[i].startsWith('Moved'));
  const files = idx.filter((i) => tag[i]).sort((a, b) => tag[a].rank - tag[b].rank || tag[a].g - tag[b].g || a - b);
  const later = moved.slice(2);
  const kept = new Set(pins);
  const closed = new Set();
  const fits = (i) => {
    const lines = [...kept, i].map((j) => out[j]);
    const n = out.length - lines.length;
    return lines.length + 1 <= START_MAX_LINES && [...lines, note(n)].join('\n').length <= START_MAX_CHARS;
  };
  for (const i of [...head, ...files, ...later]) {
    const g = tag[i]?.g;
    if (g !== undefined && closed.has(g)) continue;
    if (fits(i)) kept.add(i);
    else if (g !== undefined) closed.add(g);
  }
  const lines = [...kept].sort((a, b) => a - b).map((i) => out[i]);
  const mapAt = lines.findIndex((l) => l.startsWith('Map'));
  lines.splice(mapAt < 0 ? lines.length : mapAt, 0, note(out.length - kept.size));
  return lines;
}

/**
 * The test-changed.mjs scanCode, loaded read-only from the given file when it is the Ravenseat test pick (its head and
 * export are checked first, so a project's own script with the same name is never run). Null otherwise.
 * @param {string} file
 */
async function loadScanner(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    if (!/scripts\/test-changed\.mjs: runs only the test files/.test(text) || !/export function scanCode\(/.test(text))
      return null;
    const { pathToFileURL } = require('node:url');
    const mod = await import(pathToFileURL(file).href);
    return typeof mod.scanCode === 'function' ? mod.scanCode : null;
  } catch {
    return null;
  }
}

/** The project's test runner from package.json: 'vitest', 'jest' or null. */
function detectRunner(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    if (deps.vitest) return 'vitest';
    if (deps.jest) return 'jest';
  } catch {
    // error-ignored: no package.json means an unknown runner: the pack shows the test files, no guessed command
  }
  return null;
}

/**
 * Writes <folder>/context-pack.md for the owned files of a track, best effort. Never throws.
 * @param {object} o
 * @param {string} o.root the worktree
 * @param {string} o.track
 * @param {string[]} o.owned
 * @param {string} o.folder the track's scratchpad folder
 * @param {Function | null} [o.scan]
 * @param {number} [o.maxChars]
 * @param {number} [o.timeLimitMs]
 * @param {number} [o.started] Date.now() when the work started (to count the scanner load)
 * @param {string} [o.mission] CTX-START-1: mission text (symbol choice and moved references in the start block)
 * @param {string[]} [o.mainOnly] known root files that exist only in the main tree
 * @param {string} [o.mainTree]
 * @param {string | null} [o.runFiles] tests.runFiles of queue.config.json
 * @param {boolean} [o.navOnly] the files are mission candidates, not owned
 * @returns {Promise<{ file?: string, ms: number, cut: string[], error?: string }>}
 */
async function writeContextPack(o) {
  const t0 = o.started ?? Date.now();
  const limit = o.timeLimitMs ?? DEFAULT_TIME_LIMIT_MS;
  // The two git calls run side by side (a git start alone can take 200 ms on a busy Windows machine).
  const git = (args) =>
    new Promise((resolve) => {
      let out = '';
      let done = false;
      const finish = (v) => {
        if (!done) (done = true), resolve(v);
      };
      try {
        // core.quotepath=off: git grep -l prints a non-ASCII path plainly, not C-quoted (GATE-23).
        const child = spawn('git', ['-c', 'core.quotepath=off', ...args], { cwd: o.root, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
        const timer = setTimeout(() => {
          child.kill();
          finish(null);
        }, Math.max(300, limit - (Date.now() - t0)));
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (d) => (out += d));
        child.on('error', () => (clearTimeout(timer), finish(null)));
        child.on('close', (code) => (clearTimeout(timer), finish({ status: code, out })));
      } catch {
        finish(null);
      }
    });
  const owned = [...new Set((o.owned ?? []).map(posix).filter(Boolean))];
  const codeStems = searchStems(owned.filter((p) => !isPattern(p)));
  // CTX-MAP-FIX-1: only the candidate search starts here; git history no longer runs beside it (it ate the time
  // limit, which counts from the start, before importers and tests were read).
  const grepArgs = ['grep', '-l', '-F', ...codeStems.flatMap((s) => ['-e', s])];
  grepArgs.push('--', ...CODE_GLOBS);
  const tGrep = Date.now();
  const g = codeStems.length ? await git(grepArgs) : { status: 1, out: '' };
  const grepMs = Date.now() - tGrep;
  const stopAt = t0 + limit;
  // Later git calls run inside buildPack, after the importer scan, on what is left of the time limit.
  const gitSync = (args, ms) => {
    // core.quotepath=off: the ls-files and log --name-only lists print a non-ASCII path plainly (GATE-23).
    const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
      cwd: o.root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: Math.max(1, Math.round(ms)),
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return r.error || r.status !== 0 ? null : r.stdout;
  };
  const listTests = (stems) => {
    const left = stopAt - Date.now();
    if (left < 50) return null;
    const out = gitSync(['ls-files', '--', ...testNamePatterns(stems)], left);
    return out === null ? null : out.split(/\r?\n/).filter(Boolean);
  };
  const history = o.history ?? historyWanted(o.track, o.mission);
  const log = (fs0) => {
    const out = gitSync(
      ['log', '-n', '5', '--format=%x1e%h %ad %s', '--date=short', '--name-only', '--', ...fs0],
      Math.max(300, stopAt - Date.now()),
    );
    if (out === null) throw new Error('git log failed or took too long');
    return out;
  };
  const { read, status } = fileReader(o.root);
  const existsCache = new Map();
  const exists = (p) => {
    if (!existsCache.has(p)) {
      let ok = false;
      try {
        ok = fs.statSync(path.join(o.root, p)).isFile();
      } catch {
        ok = false;
      }
      existsCache.set(p, ok);
    }
    return existsCache.get(p);
  };
  try {
    const runner = detectRunner(o.root);
    const pack = buildPack({
      track: o.track,
      owned: o.owned,
      reads: o.reads,
      mission: o.mission,
      read,
      status,
      exists,
      scan: o.scan ?? null,
      scanner: o.scan ? 'scripts/test-changed.mjs scanCode' : 'a regex',
      navOnly: o.navOnly,
      runner,
      runFiles: o.runFiles ?? null,
      maxChars: o.maxChars,
      deadline: t0 + Math.round(limit * 0.7),
      stopAt,
      // Tracked files only: prepare-track runs on a fresh branch, and `--untracked` made the search five times slower.
      grep: () => {
        if (!g || (g.status !== 0 && g.status !== 1)) throw new Error('git grep failed or took too long');
        return g.out.split(/\r?\n/).filter(Boolean);
      },
      listTests,
      log: history ? log : undefined,
      maxCommits: 1,
    });
    const ms = Date.now() - t0;
    const t = pack.times ?? {};
    const phases = `grep ${grepMs} ms, scan ${t.scan ?? 0} ms, test names ${t.names ?? 0} ms${history ? `, log ${t.log ?? 0} ms` : ''}`;
    const text = pack.text.replace(/^(# Context pack: .*)$/m, `$1 (made in ${ms} ms: ${phases})`);
    fs.mkdirSync(o.folder, { recursive: true });
    const file = path.join(o.folder, 'context-pack.md');
    fs.writeFileSync(file, text);
    let start = [];
    try {
      start = readyStartBlock({
        facts: pack.facts,
        read,
        mainOnly: o.mainOnly,
        mainTree: o.mainTree,
        mission: o.mission,
        runFiles: o.runFiles,
        runner,
        packPath: file,
        navOnly: o.navOnly,
        notes: pack.notes,
      });
    } catch (e) {
      // error-ignored: the start block is a help; the map itself is written (RAVENSEAT_DEBUG=1 shows why it failed)
      if (process.env.RAVENSEAT_DEBUG) console.error(`[contextPack] start block failed: ${String(e?.message ?? e)}`);
    }
    return { file, ms, cut: pack.cut, start, phases: { grep: grepMs, ...t } };
  } catch (e) {
    return { ms: Date.now() - t0, cut: [], error: String(e?.message ?? e) };
  }
}

/**
 * Synchronous variant of writeContextPack for external launchers (cli/run.mjs launchDescriptors).
 * Best effort, bounded by timeLimitMs, never throws.
 */
function writeContextPackSync(o) {
  const t0 = o.started ?? Date.now();
  const limit = o.timeLimitMs ?? DEFAULT_TIME_LIMIT_MS;
  const stopAt = t0 + limit;
  const gitSync = (args, ms) => {
    const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
      cwd: o.root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: Math.max(1, Math.round(ms)),
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 16 * 1024 * 1024,
    });
    return r.error || (r.status !== 0 && r.status !== 1) ? null : { status: r.status, out: r.stdout ?? '' };
  };
  try {
    const outFile = path.join(o.folder, 'context-pack.md');
    if (o.skipExisting && fs.existsSync(outFile)) return { file: outFile, ms: 0, cut: [] };
    const owned = [...new Set((o.owned ?? []).map(posix).filter(Boolean))];
    if (!owned.length) return { ms: 0, cut: [] };
    const codeStems = searchStems(owned.filter((p) => !isPattern(p)));
    const tGrep = Date.now();
    const g = codeStems.length
      ? gitSync(['grep', '-l', '-F', ...codeStems.flatMap((s) => ['-e', s]), '--', ...CODE_GLOBS], Math.max(300, stopAt - Date.now()))
      : { status: 1, out: '' };
    const grepMs = Date.now() - tGrep;
    const { read, status } = fileReader(o.root);
    const existsCache = new Map();
    const exists = (p) => {
      if (!existsCache.has(p)) {
        let ok = false;
        try {
          ok = fs.statSync(path.join(o.root, p)).isFile();
        } catch {
          ok = false;
        }
        existsCache.set(p, ok);
      }
      return existsCache.get(p);
    };
    const listTests = (stems) => {
      const left = stopAt - Date.now();
      if (left < 50) return null;
      const r = gitSync(['ls-files', '--', ...testNamePatterns(stems)], left);
      return r && r.status === 0 ? r.out.split(/\r?\n/).filter(Boolean) : null;
    };
    const runner = detectRunner(o.root);
    const pack = buildPack({
      track: o.track,
      owned,
      reads: o.reads,
      mission: o.mission,
      read,
      status,
      exists,
      scan: null,
      scanner: 'a regex',
      navOnly: o.navOnly,
      runner,
      runFiles: o.runFiles ?? null,
      maxChars: o.maxChars,
      deadline: t0 + Math.round(limit * 0.7),
      stopAt,
      grep: () => {
        if (!g) throw new Error('git grep failed or took too long');
        return g.out.split(/\r?\n/).filter(Boolean);
      },
      listTests,
      maxCommits: 1,
    });
    const ms = Date.now() - t0;
    const t = pack.times ?? {};
    const phases = `grep ${grepMs} ms, scan ${t.scan ?? 0} ms, test names ${t.names ?? 0} ms`;
    const text = pack.text.replace(/^(# Context pack: .*)$/m, `$1 (made in ${ms} ms: ${phases})`);
    fs.mkdirSync(o.folder, { recursive: true });
    const file = path.join(o.folder, 'context-pack.md');
    fs.writeFileSync(file, text);
    return { file, ms, cut: pack.cut };
  } catch (e) {
    return { ms: Date.now() - t0, cut: [], error: String(e?.message ?? e) };
  }
}

module.exports = {
  DEFAULT_MAX_CHARS,
  DEFAULT_TIME_LIMIT_MS,
  exportNames,
  parseTsconfigPaths,
  importSpecs,
  resolveSpec,
  resolveRanked,
  searchStems,
  testNamePatterns,
  testNamedAfter,
  declLines,
  fileReader,
  historyWanted,
  resolveMoved,
  parseRefs,
  missionCodeFiles,
  roundRefText,
  missionBody,
  ownedOrCandidates,
  mainOnlyFiles,
  readyOutput,
  readyStartBlock,
  isTestFile,
  runCommand,
  parseLog,
  buildPack,
  loadScanner,
  detectRunner,
  writeContextPack,
  writeContextPackSync,
};
