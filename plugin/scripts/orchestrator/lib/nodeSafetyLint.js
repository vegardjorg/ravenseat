// =============================================================
// nodeSafetyLint.js: four unsafe Node patterns, flagged on the lines a branch ADDS (LINT-NODE-1).
//
// WHY: fix rounds kept finding the same Node mistakes by hand. A repo-wide ESLint rule is not possible now (hundreds
// of old sites), so `gates --precheck` checks only the lines the branch adds against the base branch
// (cli/gates/precheck.mjs nodeSafetyCheck). The rules:
//   spawn-windows-hide  spawn, spawnSync, execFile, execFileSync, execSync without windowsHide in an options object
//                       (or with no options at all). A call through hiddenStart(...) or a spread options object is
//                       skipped: the helper may set it.
//   spawn-unchecked     the .stdout of a spawnSync/execFileSync result read on the same or the next statement, with no
//                       other use of the result (a .status/.error test, a helper call) in the block and no try around it.
//   json-bom            JSON.parse straight over a readFileSync, or over a name a readFileSync was stored in (two
//                       steps, LINT-PACK-PROD-1 G2): a UTF-8 BOM breaks the parse.
//   date-parse-nan      Date.parse without Number.isFinite/isNaN in the same expression, or on the name or dotted
//                       path it is assigned to (also through a ternary) in the next statement (past an `else` branch
//                       that sets the same name, G4), or as the first use of a name declared with it, or a list that goes straight
//                       into .filter(Number.isFinite) (INSP-89).
//   detached-no-error   a detached start (`detached: true` in the options of a spawn-like call, also inside
//                       hiddenStart or in a variable the call takes) whose child gets no 'error' listener: a missing binary throws ENOENT in the parent
//                       later, uncaught (LINT-PACK-PROD-1 P2; hook-time.mjs H1). A child handed on (returned, passed to
//                       a call) is skipped: the receiver may listen.
// A deliberate case ends the line with `// node-safety-ok: <reason>`. False positives are worse than misses: a shape
// the rules cannot read for sure is skipped. Comments, strings and regex literals are blanked before matching.
//
// Pure: text in, findings out (the caller reads the files and the diff). Tests: nodeSafetyLint.test.ts.
// =============================================================
'use strict';

const globs = (dirs) => dirs.flatMap((d) => ['js', 'mjs', 'cjs'].map((e) => `${d}/**/*.${e}`));
/** The files the check reads in any project: Ravenseat's own scripts. */
const FILES = globs(['plugin/scripts']);
/**
 * LINT-PACK-PROD-1 G1: in the Ravenseat repo itself also its repo scripts and guard tests (tests/guards runs without
 * the Vitest hide preload, so a spawn there opens a window). Never in a user project (review r1 security M1): its own
 * scripts/ folder is not Ravenseat code and the hints name Ravenseat helpers. Test files under __tests__/ run with the
 * preload and are left out (lintFiles, SKIP).
 */
const RAVENSEAT_FILES = globs(['scripts', 'tests/guards']);
/** The marker of the Ravenseat repo: this file at its source place (a user project has the plugin elsewhere). */
const RAVENSEAT_MARK = 'plugin/scripts/orchestrator/lib/nodeSafetyLint.js';
/**
 * The globs for the project at `root`: FILES, plus RAVENSEAT_FILES in the Ravenseat repo.
 * @param {string} root
 * @param {(rel: string) => boolean} exists whether a repo-relative path exists under root (the caller's fs)
 */
function filesFor(root, exists) {
  return root && exists(RAVENSEAT_MARK) ? [...FILES, ...RAVENSEAT_FILES] : FILES;
}
const SKIP = /(^|\/)__tests__\//;

/** The escape hatch on a line. */
const OK_MARK = /\/\/\s*node-safety-ok:/;

const HINTS = {
  'spawn-windows-hide': 'add windowsHide: true to the options (a console window opens on Windows without it)',
  'spawn-unchecked': 'check the result first: if (r.error || r.status !== 0) ... before reading r.stdout',
  'json-bom':
    'a UTF-8 BOM breaks this parse: use parseJson from lib/stateFile.js on the text, or readJson from lib/store/fileBackend.js',
  'date-parse-nan': 'Date.parse gives NaN on a bad date: check it with Number.isFinite (or isNaN) on the same line or the next statement, or drop it from a list with .filter(Number.isFinite)',
  'detached-no-error': "add child.on('error', ...) to the detached child: a failed start (ENOENT) is thrown uncaught otherwise",
};

const KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'delete', 'throw', 'new', 'yield', 'await']);
const WORD = /[A-Za-z0-9_$]/;

/** May a `/` here start a regex literal (not a division)? */
function regexAllowed(prev, word) {
  if (word) return KEYWORDS.has(word);
  return !prev || !/[)\]}a-zA-Z0-9_$'"`]/.test(prev);
}

/**
 * The text with only its comments blanked to spaces (strings, templates and regexes stay): for a rule that looks for a
 * word in a string or a regex and must not find it in a comment. Same length, same line breaks.
 */
const blankComments = (text) => blankCode(text, { commentsOnly: true });

/**
 * The text with comments, string contents, template text and regex bodies blanked to spaces. Same length, same line
 * breaks, so a position maps to the same line. Code inside `${...}` stays.
 */
function blankCode(text, { commentsOnly = false } = {}) {
  const s = String(text);
  const n = s.length;
  const out = s.split('');
  const wipeComment = (a, b) => {
    for (let k = a; k < Math.min(b, n); k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const wipe = commentsOnly ? () => {} : wipeComment;
  const stack = [];
  let tpl = false;
  let prev = '';
  let word = '';
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (tpl) {
      if (c === '\\') {
        wipe(i, i + 2);
        i += 2;
      } else if (c === '`') {
        tpl = false;
        prev = '`';
        word = '';
        i++;
      } else if (c === '$' && s[i + 1] === '{') {
        stack.push(0);
        tpl = false;
        prev = '{';
        word = '';
        i += 2;
      } else {
        wipe(i, i + 1);
        i++;
      }
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      let e = s.indexOf('\n', i);
      if (e < 0) e = n;
      wipeComment(i, e);
      i = e;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      const e = s.indexOf('*/', i + 2);
      const end = e < 0 ? n : e + 2;
      wipeComment(i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && s[j] !== c && s[j] !== '\n') j += s[j] === '\\' ? 2 : 1;
      wipe(i + 1, j);
      i = j + 1;
      prev = c;
      word = '';
      continue;
    }
    if (c === '`') {
      tpl = true;
      i++;
      continue;
    }
    if (c === '/' && regexAllowed(prev, word)) {
      let j = i + 1;
      let cls = false;
      while (j < n && s[j] !== '\n') {
        if (s[j] === '\\') {
          j += 2;
          continue;
        }
        if (s[j] === '[') cls = true;
        else if (s[j] === ']') cls = false;
        else if (s[j] === '/' && !cls) break;
        j++;
      }
      wipe(i + 1, j);
      i = j + 1;
      prev = 'a';
      word = '';
      continue;
    }
    if (stack.length && c === '{') stack[stack.length - 1]++;
    else if (stack.length && c === '}') {
      if (stack[stack.length - 1] === 0) {
        stack.pop();
        tpl = true;
        i++;
        continue;
      }
      stack[stack.length - 1]--;
    }
    if (WORD.test(c)) {
      let j = i;
      while (j < n && WORD.test(s[j])) j++;
      word = s.slice(i, j);
      prev = 'a';
      i = j;
      continue;
    }
    if (!/\s/.test(c)) {
      prev = c;
      word = '';
    }
    i++;
  }
  return out.join('');
}

/** The index of the `)` that closes the `(` at `open` in blanked text b, or -1. */
function closeParen(b, open) {
  let depth = 0;
  for (let i = open; i < b.length; i++) {
    const c = b[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return c === ')' ? i : -1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** The top-level arguments between `(` at open and `)` at close: [{ text }] (blanked text). */
function splitArgs(b, open, close) {
  const out = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i <= close; i++) {
    const c = b[i];
    if (i === close || (c === ',' && depth === 0)) {
      const text = b.slice(start, i).trim();
      if (text) out.push({ text });
      start = i + 1;
    } else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
  }
  return out;
}

/** The end of the block that holds pos (the index of its unmatched `}`), or the text's end. */
function blockEnd(b, pos) {
  let depth = 0;
  for (let i = pos; i < b.length; i++) {
    if (b[i] === '{') depth++;
    else if (b[i] === '}') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return b.length;
}

/** Is pos inside a `try { ... }` block (any level up)? */
function insideTry(b, pos) {
  let depth = 0;
  for (let i = pos - 1; i >= 0; i--) {
    if (b[i] === '}') depth++;
    else if (b[i] === '{') {
      if (depth > 0) depth--;
      else if (/\btry\s*$/.test(b.slice(Math.max(0, i - 20), i))) return true;
    }
  }
  return false;
}

/** The end of the n-th statement after pos: after n top-level `;` or at the end of the block. */
function statementsEnd(b, pos, n) {
  let depth = 0;
  let seen = 0;
  for (let i = pos; i < b.length; i++) {
    const c = b[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return i;
      depth--;
    } else if (c === ';' && depth === 0 && ++seen >= n) return i + 1;
  }
  return b.length;
}

const isObject = (t) => t.startsWith('{');
const isArray = (t) => t.startsWith('[');
const isCallback = (t) => /^(async\s+)?(function\b|[\w$]+\s*=>|\([^()]*\)\s*=>)/.test(t);

/**
 * Does the call miss windowsHide? true = flag, false = fine or unknown.
 * `form`: 'file' (file, args?, options?, callback?) or 'command' (command, options?).
 */
function missesWindowsHide(args, form) {
  const list = args.map((a) => a.text);
  if (list.some((t) => /\bhiddenStart\s*\(/.test(t) || /\bwindowsHide\b/.test(t))) return false;
  if (list.length && isCallback(list[list.length - 1])) list.pop();
  let opt;
  if (form === 'command') opt = list[1];
  else if (list[1] !== undefined && isObject(list[1])) opt = list[1];
  else if (list.length >= 3) opt = list[2];
  else if (list[1] !== undefined && !isArray(list[1]) && /opt|^o$/i.test(list[1])) return false;
  if (opt === undefined) return true;
  if (!isObject(opt)) return false; // a variable or a helper call: unknown, skipped
  return !spreadsAtTop(opt);
}

/** LINT-NODE-2 (M5): does the object literal spread another object at its own top level (`{ ...base }`)? A nested
 * spread (`{ env: { ...process.env } }`) cannot carry windowsHide in. */
function spreadsAtTop(obj) {
  let depth = 0;
  for (let i = 0; i < obj.length; i++) {
    const c = obj[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 1 && obj.startsWith('...', i)) return true;
  }
  return false;
}

const CALL = /(^|[^\w$.])((?:cp|CP|childProcess|child_process|ChildProcess)\.)?(spawnSync|spawn|execFileSync|execFile|execSync)\s*\(/g;

/** The line number (1-based) of each position: a function over the line starts. */
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** The spawn rules (windowsHide, unchecked result) for one file's blanked text. */
function spawnFindings(b, push) {
  for (const m of b.matchAll(CALL)) {
    const name = m[3];
    const start = m.index + m[1].length;
    const open = m.index + m[0].length - 1;
    if (/\bfunction\s*\*?\s*$/.test(b.slice(Math.max(0, start - 30), start))) continue;
    const close = closeParen(b, open);
    if (close < 0) continue;
    if (/^\s*\{/.test(b.slice(close + 1, close + 40))) continue; // a method definition, not a call
    const form = name === 'execSync' ? 'command' : 'file';
    if (missesWindowsHide(splitArgs(b, open, close), form)) push(start, 'spawn-windows-hide');
    if ((name === 'spawnSync' || name === 'execFileSync') && readsStdoutUnchecked(b, start, close, name)) push(start, 'spawn-unchecked');
  }
}

/**
 * Is the result of the sync call (start..close) read for .stdout with no check? An outer try covers only
 * execFileSync, which throws on a bad exit; spawnSync never throws there, so it needs its status check (LINT-NODE-2 M6).
 */
function readsStdoutUnchecked(b, start, close, name = 'spawnSync') {
  const before = b.slice(Math.max(0, start - 200), start);
  const after = b.slice(close + 1, close + 40);
  if (name !== 'spawnSync' && insideTry(b, start)) return false;
  if (/^\s*(\?\.|\.)\s*stdout\b/.test(after)) return true;
  const destructure = /\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*$/.exec(before);
  if (destructure) return /\bstdout\b/.test(destructure[1]) && !/\b(status|error)\b/.test(destructure[1]);
  const named = /(?:\b(?:const|let|var)\s+|[;{}\n]\s*)([A-Za-z_$][\w$]*)\s*=\s*$/.exec(before);
  if (!named) return false;
  const x = named[1].replace(/\$/g, '\\$');
  const near = b.slice(close + 1, statementsEnd(b, close + 1, 2));
  if (!new RegExp(`\\b${x}\\s*(\\?\\.|\\.)\\s*stdout\\b`).test(near)) return false;
  const block = b.slice(close + 1, blockEnd(b, close + 1));
  for (const u of block.matchAll(new RegExp(`(?<![\\w$.])${x}(?![\\w$])`, 'g'))) {
    const rest = block.slice(u.index + u[0].length, u.index + u[0].length + 30);
    if (!/^\s*(\?\.|\.)\s*(stdout|stderr|output|pid|signal)\b/.test(rest)) return false; // checked, or handed on
  }
  return true;
}

/** A BOM strip in source text (a u+FEFF escape, stripBom, a BOM helper). */
// A name that only contains "bom" (sbom.json, bomPath) is no strip; a regex constant (BOM_RE) is.
const BOM_STRIP = /ufeff|(?:strip|remove|drop|without|no)_?bom|(?<![A-Za-z_])bom(?:_re(?:gexp?)?)?(?![A-Za-z_.])/i;
const esc = (name) => name.replace(/\$/g, '\\$');

/**
 * The JSON.parse-over-readFileSync rule: in one expression, and in two steps through a name (G2). `text` is the source
 * without its comments (blankComments): the word BOM in a comment is no strip.
 */
function bomFindings(b, text, push) {
  for (const m of b.matchAll(/\bJSON\s*\.\s*parse\s*\(\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)?readFileSync\s*\(/g)) {
    const open = b.indexOf('(', m.index);
    const close = closeParen(b, open);
    // M14 (review 18.12): only the text after readFileSync(...) counts as a strip; its own arguments (sbom.json,
    // bomPath) say nothing about the BOM. A call that cannot be closed is flagged.
    const readOpen = m.index + m[0].length - 1;
    const readClose = closeParen(b, readOpen);
    const inner = readClose < 0 ? '' : text.slice(readClose + 1, close < 0 ? readClose + 400 : close);
    if (BOM_STRIP.test(inner)) continue;
    push(m.index, 'json-bom');
  }
  // G2: `const s = readFileSync(...); ... JSON.parse(s)` in the same block, with no strip in the read's statement, no
  // strip between the two and no new value for the name in between.
  for (const m of b.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:[A-Za-z_$][\w$]*\s*\.\s*)?readFileSync\s*\(/g)) {
    const readClose = closeParen(b, m.index + m[0].length - 1);
    if (readClose < 0) continue;
    const end = statementsEnd(b, readClose + 1, 1);
    if (BOM_STRIP.test(text.slice(readClose + 1, end))) continue;
    const x = esc(m[1]);
    const scope = b.slice(end, blockEnd(b, end));
    const parse = new RegExp(`\\bJSON\\s*\\.\\s*parse\\s*\\(\\s*${x}\\s*[),]`).exec(scope);
    if (!parse) continue;
    const between = end + parse.index;
    if (BOM_STRIP.test(text.slice(end, between))) continue;
    if (new RegExp(`(?<![\\w$.])${x}\\s*[-+*/%&|^?]*=(?!=)`).test(b.slice(end, between))) continue; // a new value
    push(between, 'json-bom');
  }
}

/**
 * The assignment target right before an `=`: a name or a dotted path (`this.t`, `o.at`). cicd-RV100: also after a
 * brace-less `if (c)` or `else`, so a guarded `if (c) t = Date.parse(s);` is read. A computed target (`o[k] =`) is not
 * read and stays flagged (the safe side).
 */
// KS-S62 (review KS-S57 light L1): only an `if (...)` head counts before the target (two paren levels in its
// condition), never any `)`: `foo(x) t = ` or a `while (...)`/`for (...)` head is not read as a guarded target.
const TARGET = /(?:\b(?:const|let|var)\s+|\belse\s+|\bif\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*|[\n;{}(,]\s*)((?:[A-Za-z_$][\w$]*)(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*$/;

/**
 * LINT-NODE-2 (H3, r1 H1/M1): the target the value at `pos` is assigned to, or null. Walks back over the same
 * expression (bracket depth counted, so a ternary condition with `?.`, `??`, a call with an object argument or a
 * nested ternary is read): the first top-level `=` that is an assignment gives the target (`const x = `, `x = `,
 * `this.x = `). It stops (null) at a statement or block edge, an arrow `=>`, or an open bracket that is a call or
 * a condition (`f(`, `if (`): there the value is handed on, not stored. A comparison (`===`, `<=`) is passed.
 */
function assignedTarget(b, pos) {
  const floor = Math.max(0, pos - 300);
  let depth = 0;
  for (let i = pos - 1; i >= floor; i--) {
    const c = b[i];
    if (c === ')' || c === ']') depth++;
    else if (c === '}') {
      if (depth === 0) return null;
      depth++;
    } else if (c === '(' || c === '[' || c === '{') {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (c !== '(') return null;
      const prev = b.slice(floor, i).replace(/\s+$/, '').slice(-1);
      if (prev && /[\w$)\]]/.test(prev)) return null; // a call or a condition: the value is handed on
    } else if (depth > 0) continue;
    else if (c === ';' || c === ',') return null;
    else if (c === '=') {
      if (b[i + 1] === '>') return null; // an arrow: the value is returned, not stored
      let j = i;
      while (j > floor && b[j - 1] === '=') j--;
      if (j < i || /[!<>]/.test(b[j - 1] ?? '')) {
        i = j; // a comparison (==, ===, !=, <=, >=): pass it
        continue;
      }
      let k = j;
      while (k > floor && /[-+*/%&|^?]/.test(b[k - 1])) k--; // a compound assignment (+=, ??=)
      const t = TARGET.exec(`\n${b.slice(floor, k)}`);
      return t ? t[1].replace(/\s+/g, '') : null;
    }
  }
  return null;
}

/** The Date.parse rule. */
function dateFindings(b, push) {
  const checked = /\b(isFinite|isNaN)\s*\(/;
  for (const m of b.matchAll(/\bDate\s*\.\s*parse\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = closeParen(b, open);
    if (close < 0) continue;
    if (/^\s*\|\|/.test(b.slice(close + 1, close + 20))) continue; // NaN || fallback
    const lineStart = b.lastIndexOf('\n', m.index) + 1;
    let end = b.indexOf('\n', close);
    if (end < 0) end = b.length;
    if (checked.test(b.slice(lineStart, end))) continue;
    if (nanFiltered(b, m.index)) continue;
    const target = assignedTarget(b, m.index);
    if (target) {
      const x = target
        .split('.')
        .map((p) => p.replace(/\$/g, '\\$'))
        .join('\\s*\\.\\s*');
      // the guard window starts past the group parens the value sits in (`x = a ? (b ? HERE : 1) : 0`)
      let from = close + 1;
      for (let e = statementsEnd(b, from, 1); e < b.length && /[)\]]/.test(b[e]); e = statementsEnd(b, from, 1)) from = e + 1;
      // G4: an `else` branch right after is part of the same if statement (`if (c) t = Date.parse(a);\nelse t = ...;`),
      // so the guard window reaches one statement further.
      const twoOn = /^\s*else\b/.test(b.slice(statementsEnd(b, from, 1))) ? 3 : 2;
      const near = b.slice(from, statementsEnd(b, from, twoOn));
      if (new RegExp(`\\b(isFinite|isNaN)\\s*\\(\\s*${x}(?![\\w$])(?!\\s*\\.)`).test(near)) continue;
      if (checkedAtFirstUse(b, m.index, from, x)) continue;
    }
    push(m.index, 'date-parse-nan');
  }
}

/**
 * INSP-89: is the value at pos an element of a list (an array literal, or what a `.map(...)` gives) that goes straight
 * into `.filter(Number.isFinite)`? Then no NaN is left. A value used on the way (`use(HERE)`, `{ ms: HERE }`) is not.
 */
function nanFiltered(b, pos) {
  for (let at = pos; ; ) {
    const open = enclosingOpen(b, at);
    if (open < 0 || b[open] === '{') return false;
    if (b[open] === '(' && calleeAt(b, open)?.name !== 'map') return false;
    if (b[open] === '[' && /[\w$)\]]\s*$/.test(b.slice(Math.max(0, open - 20), open))) return false; // a lookup, x[HERE]
    const close = statementsEnd(b, at, Infinity);
    if (/^\s*\.\s*filter\s*\(\s*(?:Number\s*\.\s*)?isFinite\s*\)/.test(b.slice(close + 1, close + 200))) return true;
    at = open;
  }
}

/**
 * Is a name declared with the value at pos (`const t = Date.parse(s);`) first used, further down in the same block, in
 * an isFinite/isNaN check at the block's own level? Then the statements between never saw the bad value. A name only
 * assigned here (`t = `, `this.t = `) may be read by a call in between, so it keeps the short window. `x`: the name as
 * a regular expression source; `from`: just past the value.
 * Known limit: the text order is read, so a hoisted function written below the check but called above it is missed.
 */
function checkedAtFirstUse(b, pos, from, x) {
  if (!new RegExp(`\\b(?:const|let|var)\\s+${x}\\s*=(?!=)[^;]*$`).test(b.slice(Math.max(0, pos - 300), pos))) return false;
  const block = b.slice(from, blockEnd(b, from));
  const use = new RegExp(`(?<![\\w$.])${x}(?![\\w$])`).exec(block);
  if (!use) return false;
  const before = block.slice(0, use.index);
  if (!/\b(?:isFinite|isNaN)\s*\(\s*$/.test(before) || /^\s*(?:\?\.|\.|\[)/.test(block.slice(use.index + use[0].length))) return false;
  return before.split('{').length === before.split('}').length;
}

/** The index of the unmatched opener (`(`, `[` or `{`) before pos in blanked text b, or -1. */
function enclosingOpen(b, pos) {
  let depth = 0;
  for (let i = pos - 1; i >= 0; i--) {
    const c = b[i];
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

/** The callee before the `(` at open: { name (the last part), start (where its dotted path starts) }, or null. */
function calleeAt(b, open) {
  const from = Math.max(0, open - 120);
  const m = /((?:[A-Za-z_$][\w$]*\s*(?:\?\.|\.)\s*)*)([A-Za-z_$][\w$]*)\s*(?:\?\.)?\s*$/.exec(b.slice(from, open));
  return m ? { name: m[2], start: from + m.index } : null;
}

const ERROR_LISTENER = String.raw`\s*(?:\?\.|\.)\s*(?:on|once|addListener|prependListener)\s*(?:\?\.)?\s*\(\s*['"\x60]error['"\x60]`;
const ERROR_LISTENER_AT_START = new RegExp(`^${ERROR_LISTENER}`);
const CHILD_MEMBERS = /^\s*(?:\?\.|\.)\s*(?:unref|ref|pid|stdout|stderr|stdin|kill|exitCode|connected)\b/;

/**
 * Does the detached child (the call start..close) get an 'error' listener, or is it handed on (unknown: true)?
 * false only for a child that is surely left without one: a bare statement or a chain without it, or a name whose
 * every use in its block is a plain child member (unref, pid, stdout, ...).
 */
function listensOrHandedOn(b, text, start, close) {
  // a chain on the call itself: spawn(...).on('error', f), spawn(...).unref() ...
  for (let at = close + 1; ; ) {
    if (ERROR_LISTENER_AT_START.test(text.slice(at, at + 120))) return true;
    const link = /^\s*(?:\?\.|\.)\s*[A-Za-z_$][\w$]*\s*(?:\?\.)?\s*\(/.exec(b.slice(at, at + 120));
    if (!link) break;
    const c = closeParen(b, at + link[0].length - 1);
    if (c < 0) return true;
    at = c + 1;
  }
  const before = b.slice(Math.max(0, start - 200), start);
  const named = /(?:\b(?:const|let|var)\s+|[;{}\n]\s*)([A-Za-z_$][\w$]*)\s*=\s*$/.exec(before);
  if (!named) return !/(?:^|[;{}\n])\s*$/.test(before); // a bare statement is surely left alone; else handed on
  const x = esc(named[1]);
  // A name declared here lives to the end of its block; one only assigned here (`child = spawn(...)` in a try, its
  // `let` further up) may be used after the block, so the rest of the text is read (a miss, never a false red).
  const end = /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*$/.test(before) ? blockEnd(b, close + 1) : b.length;
  if (new RegExp(`(?<![\\w$.])${x}${ERROR_LISTENER}`).test(text.slice(close + 1, end))) return true;
  const block = b.slice(close + 1, end);
  for (const u of block.matchAll(new RegExp(`(?<![\\w$.])${x}(?![\\w$])`, 'g'))) {
    if (!CHILD_MEMBERS.test(block.slice(u.index + u[0].length, u.index + u[0].length + 30))) return true; // handed on
  }
  return false;
}

/**
 * The async start (spawn, spawnImpl, fork ...) that takes the value at pos as an argument, also through hiddenStart(...):
 * { start, close }, or null. spawnSync and execFileSync end before they return, so they are none.
 */
function startTaking(b, pos) {
  let open = enclosingOpen(b, pos);
  if (open < 0 || b[open] !== '(') return null;
  let callee = calleeAt(b, open);
  if (callee?.name === 'hiddenStart') {
    open = enclosingOpen(b, callee.start);
    if (open < 0 || b[open] !== '(') return null;
    callee = calleeAt(b, open);
  }
  if (!callee || !/^(?:spawn|fork)/i.test(callee.name) || /Sync$/.test(callee.name)) return null;
  const close = closeParen(b, open);
  if (close < 0 || /^\s*\{/.test(b.slice(close + 1, close + 40))) return null; // a definition, not a call
  return { start: callee.start, close };
}

/**
 * The positions where the options object at obj, stored in a name (`const o = { detached: true }`, also through
 * hiddenStart), is a whole argument later in its block; [] when it is not stored. It stops where the name gets a new
 * value, a new detached, or another meaning (a parameter or declaration of the same name): a miss, never a false red.
 */
function storedOptionUses(b, obj) {
  const decl = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?:[A-Za-z_$][\w$]*\s*\.\s*)?hiddenStart\s*\(\s*)?$/.exec(b.slice(Math.max(0, obj - 200), obj));
  if (!decl) return [];
  const x = esc(decl[1]);
  const from = blockEnd(b, obj + 1) + 1;
  const scope = b.slice(from, blockEnd(b, from));
  const other = new RegExp(
    `(?<![\\w$.])${x}\\s*(?:=(?!=)|\\.\\s*detached\\b)|\\b(?:const|let|var)\\s+${x}(?![\\w$])|[({,]\\s*${x}(?![\\w$])[^()]*\\)\\s*(?:=>|\\{)`,
  ).exec(scope);
  const end = other ? other.index : scope.length;
  return [...scope.slice(0, end).matchAll(new RegExp(`(?<=[(,]\\s*)${x}(?=\\s*[,)])`, 'g'))].map((u) => from + u.index);
}

/** P2: a detached start with no 'error' listener on its child. `text`: the source without its comments (blankComments). */
function detachedFindings(b, text, push) {
  for (const m of b.matchAll(/\bdetached\s*:\s*true\b/g)) {
    const obj = enclosingOpen(b, m.index);
    if (obj < 0 || b[obj] !== '{') continue;
    for (const at of [obj, ...storedOptionUses(b, obj)]) {
      const call = startTaking(b, at);
      if (!call || listensOrHandedOn(b, text, call.start, call.close)) continue;
      push(call.start, 'detached-no-error', m.index); // the added line may be only the one with `detached`
    }
  }
}

/**
 * The findings in one file's text on the added lines.
 * @param {string} text the file's content
 * @param {Set<number>|'all'|null|undefined} added the added line numbers (1-based); 'all' for a new file; none: no lines
 * @param {{ file?: string }} [o]
 * @returns {{ file: string, line: number, rule: string, hint: string }[]}
 */
function lintText(text, added, { file = '' } = {}) {
  if (!added || (added !== 'all' && added.size === 0)) return [];
  const src = String(text ?? '');
  const b = blankCode(src);
  const lineOf = lineIndex(src);
  const lines = src.split('\n');
  const out = [];
  const seen = new Set();
  // `cause`: a second position whose line may be the added one; the finding still names the line of `pos`.
  const push = (pos, rule, cause = pos) => {
    const line = lineOf(pos);
    if (added !== 'all' && !added.has(line) && !added.has(lineOf(cause))) return;
    if (OK_MARK.test(lines[line - 1] ?? '')) return;
    const key = `${line}:${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ file, line, rule, hint: HINTS[rule] });
  };
  if (/child_process/.test(src)) spawnFindings(b, push);
  const code = blankComments(src);
  bomFindings(b, code, push);
  dateFindings(b, push);
  if (/\bdetached\b/.test(b)) detachedFindings(b, code, push);
  return out.sort((x, y) => x.line - y.line || x.rule.localeCompare(y.rule));
}

/** A path from a diff header (`+++ b/x`, possibly quoted), without the b/ prefix; null for /dev/null. */
function headerPath(raw) {
  let p = raw.trim();
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (p === '/dev/null') return null;
  return p.replace(/^b\//, '');
}

/**
 * The added line numbers per file from `git diff -U0` output.
 * cicd-RV98: a hunk's body is counted from its @@ header (old and new line counts), so an added source line that
 * starts with "++ " (in the diff "+++ ...") or a removed one that starts with "-- " is read as content, never as a
 * file header. A header is only read between hunks.
 * @param {string} diff
 * @returns {Map<string, Set<number>>}
 */
function parseAddedLines(diff) {
  const out = new Map();
  let cur = null;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of String(diff ?? '').split(/\r?\n/)) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('\\')) continue; // "\ No newline at end of file"
      if (line.startsWith('-') && oldLeft > 0) {
        oldLeft--;
        continue;
      }
      if (line.startsWith('+') && newLeft > 0) {
        newLeft--;
        continue;
      }
      oldLeft = newLeft = 0; // a body shorter than its header said: read this line as a header or hunk
    }
    if (line.startsWith('+++ ')) {
      const p = headerPath(line.slice(4));
      cur = p ? out.get(p) ?? new Set() : null;
      if (p) out.set(p, cur);
      continue;
    }
    const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) {
      oldLeft = h[1] === undefined ? 1 : Number(h[1]);
      const from = Number(h[2]);
      const count = h[3] === undefined ? 1 : Number(h[3]);
      newLeft = count;
      if (cur) for (let k = 0; k < count; k++) cur.add(from + k);
    }
  }
  return out;
}

/**
 * The findings over several files. `added`: parseAddedLines' map (a file's value may be 'all' for a new file);
 * `readText(file)`: the content or null.
 */
function lintFiles({ files, added, readText }) {
  const out = [];
  for (const f of files ?? []) {
    if (SKIP.test(String(f).replace(/\\/g, '/'))) continue;
    const lines = added?.get(f);
    if (!lines) continue;
    const text = readText(f);
    if (typeof text !== 'string') continue;
    out.push(...lintText(text, lines, { file: f }));
  }
  return out;
}

/** The output lines for findings (the precheck prints them under the red check). */
function formatFindings(findings) {
  if (!findings.length) return [];
  return [
    `node safety failed: ${findings.length} finding(s) on added lines (a deliberate case: end the line with // node-safety-ok: <reason>)`,
    ...findings.map((x) => `${x.file}:${x.line} ${x.rule}: ${x.hint}`),
  ];
}

module.exports = { FILES, RAVENSEAT_FILES, filesFor, SKIP, HINTS, blankCode, blankComments, lintText, lintFiles, parseAddedLines, formatFindings };
