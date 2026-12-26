// =============================================================
// scripts/codeScanner.mjs: the code scanner of the Ravenseat test pick (a small JS/TS lexer and scanCode).
//
// Why its own module (PICK-TRIM-1, owner 15.12): prepare-track.mjs loads the scanner for the context pack. It loaded it
// from scripts/test-changed.mjs, so the chain merge.mjs -> evidence.mjs -> prepare-track.mjs -> test-changed.mjs made
// every change to the pick rules pull the merge and receive tests (mergeOnce, gateEvidenceRunFiles,
// receiveGateDeferred, receiveDedup: about 440 s in 4 of 5 logged runs). Both test-changed.mjs and prepare-track.mjs
// now load this file: a change to the pick rules no longer reaches merge and receive, and a change to the scanner
// still tests both.
//
// Pure: no file or process access. test-changed.mjs re-exports lex, scanCode, seamLines, runTimeArg and
// unreasonedSeam, so its importers keep working. Tested in scripts/__tests__/testChanged.test.mjs.
// =============================================================

// ---- Lexing --------------------------------------------------------------------------------------------------

/** Tokens after which a `/` starts a regular expression (not a division). */
const REGEX_AFTER_PUNC = new Set('( , = : [ ! & | ? { } ; + - * % < > ~ ^ =>'.split(' '));
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

/**
 * A small JS/TS lexer: enough to tell code from comments, strings, template literals and regular expressions.
 * Gives the tokens (id, str, tpl, punc, and regex and num with their `raw` text). A template literal is one token: its value is the raw text and `interp` says
 * whether it has a ${...} part. It does not need to be exact: a misread only changes which strings are seen, and the
 * test text is matched whole anyway. An id token has its start offset (`at`); a str or tpl token has its start (the
 * opening quote) and its end (just after the closing one) as `at` and `end` (codeOnly reads them).
 */
export function lex(text) {
  const tokens = [];
  let i = 0;
  const n = text.length;
  const last = () => tokens[tokens.length - 1];
  const regexAllowed = () => {
    const t = last();
    if (!t) return true;
    if (t.t === 'punc') return REGEX_AFTER_PUNC.has(t.v);
    if (t.t === 'id') return REGEX_AFTER_WORD.has(t.v);
    return false;
  };
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      const e = text.indexOf('\n', i);
      i = e < 0 ? n : e;
    } else if (c === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      let v = '';
      while (j < n && text[j] !== c && text[j] !== '\n') {
        if (text[j] === '\\') {
          v += text[j + 1] ?? '';
          j += 2;
        } else v += text[j++];
      }
      tokens.push({ t: 'str', v, at: i, end: Math.min(j + 1, n) });
      i = j + 1;
    } else if (c === '`') {
      // Read to the closing backtick; ${...} parts are skipped with a brace count (strings inside them included).
      let j = i + 1;
      let v = '';
      let interp = false;
      while (j < n && text[j] !== '`') {
        if (text[j] === '\\') {
          v += text[j + 1] ?? '';
          j += 2;
        } else if (text[j] === '$' && text[j + 1] === '{') {
          interp = true;
          let depth = 1;
          j += 2;
          v += '${';
          while (j < n && depth > 0) {
            const d = text[j];
            if (d === '{') depth++;
            else if (d === '}') depth--;
            else if (d === "'" || d === '"' || d === '`') {
              // a quoted part inside ${}: copy it as is
              const q = d;
              v += text[j++];
              while (j < n && text[j] !== q) {
                if (text[j] === '\\') v += text[j++];
                v += text[j++] ?? '';
              }
            }
            if (depth > 0) v += text[j] ?? '';
            j++;
          }
          v += '}';
        } else v += text[j++];
      }
      tokens.push({ t: 'tpl', v, interp, at: i, end: Math.min(j + 1, n) });
      i = j + 1;
    } else if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== '\n') {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '[') (inClass = true), j++;
        else if (text[j] === ']') (inClass = false), j++;
        else if (text[j] === '/' && !inClass) break;
        else j++;
      }
      j++;
      while (j < n && /[a-z]/i.test(text[j])) j++;
      tokens.push({ t: 'regex', raw: text.slice(i, j) });
      i = j;
    } else if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(text[j])) j++;
      tokens.push({ t: 'id', v: text.slice(i, j), at: i });
      i = j;
    } else if (/\s/.test(c)) {
      i++;
    } else if (/\d/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(text[j])) j++;
      tokens.push({ t: 'num', raw: text.slice(i, j) });
      i = j;
    } else {
      const two = text.slice(i, i + 2);
      if (two === '=>') {
        tokens.push({ t: 'punc', v: '=>' });
        i += 2;
      } else {
        tokens.push({ t: 'punc', v: c });
        i++;
      }
    }
  }
  return tokens;
}

/**
 * PICK-TRIM-1: the text with the inside of every string literal blanked (same length, quotes kept), and of every
 * template literal apart from its ${...} code. Code a test writes into a string (a script it runs with node -e, a
 * child's source: `const require = createRequire(import.meta.url)`) is then not read as the test's own code: its
 * declarations and folder listings belong to another process, in a folder the test sets up. Pure.
 * Not the same contract as eslint-rules/no-spawn-in-unit-tests.mjs codeOnly (cicd-RV52): that one drops comments and
 * regex text and shortens strings, for a count of process starts; this one keeps every offset (the same length, lex's
 * tokens), which the listing scan needs, so the two stay apart.
 */
export function codeOnly(text) {
  const out = text.split('');
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  for (const t of lex(text)) {
    if (t.t === 'str') blank(t.at + 1, t.end - 1);
    else if (t.t === 'tpl') {
      // the literal parts only: the ${...} parts are code (a brace count, as lex reads them)
      let k = t.at + 1;
      let from = k;
      while (k < t.end - 1) {
        if (text[k] === '\\') k += 2;
        else if (text[k] === '$' && text[k + 1] === '{') {
          blank(from, k);
          let depth = 1;
          k += 2;
          while (k < t.end - 1 && depth > 0) {
            if (text[k] === '{') depth++;
            else if (text[k] === '}') depth--;
            k++;
          }
          from = k;
        } else k++;
      }
      blank(from, t.end - 1);
    }
  }
  return out.join('');
}

/**
 * The strings in a template literal: the text between the ${...} parts, and each quoted string inside them
 * (`node ${path.join(HERE, 'gates.mjs')}` gives "node ", "" and "gates.mjs").
 */
function templateParts(raw) {
  const out = [];
  let rest = raw;
  for (;;) {
    const i = rest.indexOf('${');
    if (i < 0) break;
    out.push(rest.slice(0, i));
    const e = rest.indexOf('}', i);
    const inner = rest.slice(i + 2, e < 0 ? rest.length : e);
    for (const m of inner.matchAll(/'([^']*)'|"([^"]*)"/g)) out.push(m[1] ?? m[2]);
    rest = e < 0 ? '' : rest.slice(e + 1);
  }
  out.push(rest);
  return out;
}

/** A literal module path: a quoted string, or a template literal without a ${...} part. */
export const literal = (t) => t && (t.t === 'str' || (t.t === 'tpl' && !t.interp));

/** Is the token a punctuation token with this value? */
export const isP = (t, v) => t?.t === 'punc' && t.v === v;

/**
 * What a code file says about its dependencies: the module specifiers (literal), the other string literals (for name
 * mentions), and every import()/require() whose argument is computed (except the known env seam and packageLoad).
 */
export function scanCode(text) {
  const tokens = lex(text);
  const specs = [];
  const strings = [];
  const computed = [];
  // PICK-PATHWORD-1: `words` is `strings` without the one-word literals that are a whole argument of a path builder
  // (path.join/resolve, join, resolve): path.resolve(__dirname, 'scripts', 'orchestrator', 'queue.mjs') names a folder,
  // it runs no 'orchestrator' command (513 such literals in 322 tests picked cli/orchestrator.mjs and its imports).
  const words = [];
  let seams = null; // PICK-SEAM-1: the lines a reasoned computed-load marker covers, read on the first computed load
  const seamed = []; // PICK-SEAM-1: computed loads a reasoned marker covers (honoured in source files only)
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.t === 'str') {
      strings.push(t.v);
      if (!pathPart(tokens, k)) words.push(t.v);
    } else if (t.t === 'tpl') {
      const parts = templateParts(t.v);
      strings.push(...parts);
      words.push(...parts);
    }
    if (t.t !== 'id') continue;
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    if ((t.v === 'from' || t.v === 'import') && literal(next)) specs.push(next.v);
    if ((t.v === 'import' || t.v === 'require') && next?.t === 'punc' && next.v === '(') {
      if (prev?.t === 'punc' && prev.v === '.') continue; // obj.require(...): a method, not the loader
      if (prev?.t === 'id' && prev.v === 'function') continue; // a function that happens to be called require
      const arg = tokens[k + 2];
      if (literal(arg)) specs.push(arg.v);
      else if (envSeam(tokens, k + 2) || packageLoad(tokens, k + 1)) continue;
      else if ((seams ??= seamLines(text)).has(lineOf(t.at)) && runTimeArg(tokens, k + 2, text)) seamed.push(t.v);
      else computed.push(t.v);
    }
  }
  return { specs, strings, computed, words, seamed };

  function lineOf(at) {
    let line = 0;
    for (let i = text.indexOf('\n'); i >= 0 && i < at; i = text.indexOf('\n', i + 1)) line++;
    return line;
  }
}

/** import(pathToFileURL(path.resolve(process.env.X)).href): a module the test names in an env variable. */
function envSeam(tokens, from) {
  const words = tokens.slice(from, from + 16).map((t) => t.v ?? '');
  const s = words.join(' ');
  return /^pathToFileURL \( path \. resolve \( process \. env \. [A-Z_]+ \) \) \. href \)/.test(s);
}

/** A package name written out ('chai', '@vitest/expect', 'vitest/package.json'), never a relative or absolute path. */
export const isPackageName = (v) => /^(@[\w.-]+\/)?\w[\w.-]*(\/[\w-][\w.-]*)*$/.test(v);

/** The index of the ) that closes the ( at `open`; -1 when there is none. */
export function closeOf(tokens, open) {
  let depth = 0;
  for (let k = open; k < tokens.length; k++) {
    if (isP(tokens[k], '(')) depth++;
    else if (isP(tokens[k], ')') && --depth === 0) return k;
  }
  return -1;
}

/**
 * TEST-PICK-2612: is the loader call whose ( is at `open` a load of an installed package, resolved by its written-out
 * name: import(pathToFileURL(req.resolve('chai')).href), with or without the URL part? `req` must be a require of this
 * file (packageResolver): path.resolve('chai') names a repo folder. Such a load reaches no repo module, as import 'chai'.
 */
function packageLoad(tokens, open) {
  let from = open + 1;
  let to = closeOf(tokens, open);
  if (to < 0) return false;
  if (tokens[from]?.v === 'pathToFileURL' && isP(tokens[from + 1], '(') && closeOf(tokens, from + 1) === to - 3 && isP(tokens[to - 2], '.') && tokens[to - 1].v === 'href') {
    from += 2;
    to -= 3;
  }
  const dot = to - 5; // <req> . resolve ( 'name' )
  if (dot <= from || !isP(tokens[dot], '.') || tokens[dot + 1].v !== 'resolve' || !isP(tokens[dot + 2], '(') || !isP(tokens[dot + 4], ')')) return false;
  const name = tokens[dot + 3];
  return literal(name) && isPackageName(name.v) && packageResolver(tokens, from, dot);
}

/** Do the tokens [from, to) give a require: `require`, a call of createRequire or of a local arrow that returns one, or a const of it? */
function packageResolver(tokens, from, to) {
  const first = tokens[from];
  if (first?.t !== 'id') return false;
  if (to === from + 1) {
    if (first.v === 'require') return true;
    const at = onlyConst(tokens, first.v);
    const close = at < 0 || !isP(tokens[at + 1], '(') ? -1 : closeOf(tokens, at + 1);
    const after = tokens[close + 1];
    return close > 0 && (!after || after.t !== 'punc' || after.v === ';') && makesRequire(tokens, at);
  }
  return isP(tokens[from + 1], '(') && closeOf(tokens, from + 1) === to - 1 && makesRequire(tokens, from);
}

/** Is the called name at `at` createRequire, or a const arrow `(...) => createRequire(...)`? */
function makesRequire(tokens, at) {
  if (tokens[at].v === 'createRequire') return true;
  const fn = onlyConst(tokens, tokens[at].v);
  const arrow = fn < 0 || !isP(tokens[fn], '(') ? -1 : closeOf(tokens, fn) + 1;
  if (arrow < 1 || !isP(tokens[arrow], '=>') || tokens[arrow + 1]?.v !== 'createRequire' || !isP(tokens[arrow + 2], '(')) return false;
  return isP(tokens[closeOf(tokens, arrow + 2) + 1], ';');
}

/** Where the value of `const name = ...` starts, when that is the only place the file gives the name a value; else -1. */
function onlyConst(tokens, name) {
  const at = tokens.flatMap((t, k) => (t.t === 'id' && t.v === name && isP(tokens[k + 1], '=') && !isP(tokens[k + 2], '=') && !isP(tokens[k - 1], '.') ? [k] : []));
  return at.length === 1 && tokens[at[0] - 1]?.v === 'const' ? at[0] + 2 : -1;
}

// PICK-SEAM-1: a computed import()/require() that loads a path chosen at run time (one a caller passes on argv, a test
// seam a worker gets), never a repo module the pick could follow, says so with a marker on its own line or the line
// just above it:
//   const TR = require(treeRun); // test-pick: computed load of <what> (<reason>)
// That load is then not "computed" (it gives no FULL). Fail closed, as the "stop at" marker: a marker without a
// "what" or a reason in parentheses does nothing (the FULL reason says so), and it covers only those two lines. It is
// honoured only for a load of a bare run-time value (runTimeArg: names, dots, brackets, no literal, no __dirname, no
// path.join/resolve, which would point into the repo), and only in source files: a marked test still counts as one that
// can load any file (computedReaders).
const SEAM_MARKER = /\/\/[ \t]*test-pick:[ \t]*computed load of\b([^\n]*)/g;
const SEAM_REASONED = /^[ \t]+[^(\s][^(]*\(\s*[^)\s][^)]*\)\s*$/;

/** The 0-based lines a reasoned computed-load marker covers: its own line, and the next one when it is alone on its line. */
export function seamLines(text) {
  const lines = new Set();
  if (!text.includes('computed load of')) return lines;
  for (const m of text.matchAll(SEAM_MARKER)) {
    if (!SEAM_REASONED.test(m[1])) continue;
    const start = text.lastIndexOf('\n', m.index) + 1;
    const line = text.slice(0, start).split('\n').length - 1;
    lines.add(line);
    if (!text.slice(start, m.index).trim()) lines.add(line + 1);
  }
  return lines;
}

/**
 * PICK-SEAM-1: is a loader's argument (from tokens[from] to its closing ")") a bare run-time value the marker may cover?
 * No call inside it (a helper such as pluginPath(n) can build a repo path), and, for a single name, no assignment in
 * the file (`text`) from a literal, a template, __dirname, path.join/resolve, new URL or import.meta.
 */
export function runTimeArg(tokens, from, text = '') {
  let depth = 1;
  for (let k = from; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.t === 'punc' && t.v === '(') return false;
    if (t.t === 'punc' && t.v === '[') depth++;
    else if (t.t === 'punc' && (t.v === ')' || t.v === ']')) {
      if (--depth === 0) return k > from && !(k === from + 1 && repoBound(text, tokens[from].v));
    } else if (t.t === 'id') {
      if (t.v === '__dirname' || t.v === '__filename' || t.v === 'join' || t.v === 'resolve' || t.v === 'import') return false;
    } else if (t.t !== 'punc' || !['.', '?'].includes(t.v)) return false; // a literal, a number, a regex, an operator
  }
  return false;
}

const REPO_BOUND = /['"`]|\b__dirname\b|\b__filename\b|\bjoin\s*\(|\bresolve\s*\(|\bnew\s+URL\b|\bimport\s*\.\s*meta\b/;

/** Is the name `id` assigned anywhere in the text (a declaration or a plain "=") from something that can name a repo file? */
function repoBound(text, id) {
  if (!id || !/^[A-Za-z_$][\w$]*$/.test(id)) return true;
  const esc = id.replace(/\$/g, '\\$');
  // PICK-SEAM-1 review L1: `\s*` after the "=" lets the value start on the next line (`const x =\n  path.join(...)`).
  for (const m of text.matchAll(new RegExp(`(?:^|[^\\w$.])${esc}\\s*=(?![=>])\\s*([^;\\n]*)`, 'g'))) if (REPO_BOUND.test(m[1])) return true;
  return false;
}

/** Does the text have a computed-load marker that does nothing (no "what", or no reason in parentheses)? */
export const unreasonedSeam = (text) => [...text.matchAll(SEAM_MARKER)].some((m) => !SEAM_REASONED.test(m[1]));

/** Path builders whose one-word arguments are path parts (path.join, path.posix.resolve, join, resolve). */
const PATH_BUILDER = new Set(['join', 'resolve']);

/**
 * Is the string token at k a whole argument of a path builder call: join(ROOT, 'orchestrator', 'queue.mjs')? The token
 * must stand alone between ( or , and , or ), and the call's ( must follow `join` or `resolve` (a.join or a bare call).
 */
function pathPart(tokens, k) {
  if (!(isP(tokens[k - 1], '(') || isP(tokens[k - 1], ','))) return false;
  if (!(isP(tokens[k + 1], ')') || isP(tokens[k + 1], ','))) return false;
  // walk back to the ( that opens this argument list
  let depth = 0;
  for (let j = k - 1; j >= 0; j--) {
    const t = tokens[j];
    if (t.t !== 'punc') continue;
    if (t.v === ')' || t.v === ']' || t.v === '}') depth++;
    else if (t.v === '[' || t.v === '{') {
      if (depth === 0) return false; // an array or object literal, not a call's arguments
      depth--;
    } else if (t.v === '(') {
      if (depth > 0) {
        depth--;
        continue;
      }
      const callee = tokens[j - 1];
      return callee?.t === 'id' && PATH_BUILDER.has(callee.v);
    }
  }
  return false;
}
