// =============================================================
// ciAnnotations.js (ECO-7): a red gate row's output as GitHub workflow commands, `::error file=<path>,line=<n>::<msg>`,
// so a failure shows inline on the PR and the commit instead of only in a log to scroll.
//
// Why: in CI a red gate is a long log. GitHub turns these lines into marks on the changed lines for free; it is the
// standard way (actions/toolkit "workflow commands").
//
// The shapes read (parse): vitest and jest failures (the FAIL or ● header, the first error line, the stack frame in the
// failing file), tsc ("file(line,col): error TSn: msg" and the pretty "file:line:col - error TSn: msg"), eslint stylish
// (a path line, then "  line:col  error  msg  rule") and unix ("file:line:col: msg [Error/rule]"). Warnings are left
// out. A red row whose output holds none of these gives one ::error without a file that names the row.
// The rules GitHub needs (formatLine): % CR LF escaped in the message, and also : and , in a property value; paths
// repo-relative (an absolute path outside every root is not named); at most MAX_LINES lines in all; a message cut to
// MAX_MESSAGE characters. The value of an environment variable whose name looks secret is masked as *** wherever it
// appears (the output of a tool may echo one); no other environment value is ever read into a line.
// emit prints only when GITHUB_ACTIONS is exactly 'true' and never throws, so the gate's exit code is never changed.
//
// Used by: gates.mjs (the WIRE line before its process.exit). Tested in tests/orchestrator/lib/__tests__/ciAnnotations.test.ts.
// =============================================================
'use strict';

/** GitHub shows at most 10 error annotations per step anyway; 50 keeps the log readable and covers a few steps. */
const MAX_LINES = 50;
/** A message longer than this is cut (before the escapes). */
const MAX_MESSAGE = 200;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const SECRET_NAME = /TOKEN|SECRET|PASSW|KEY|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE/i;

const LOCATION = /^\s*(?:❯|›|at)\s+(?:.*?\s\(|\S+\s+|\()?([^\s()]+?):(\d+):(\d+)\)?\s*$/;
const TSC_PLAIN = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
const TSC_PRETTY = /^(.+?):(\d+):(\d+) - error (TS\d+): (.*)$/;
const ESLINT_UNIX = /^(.+?):(\d+):(\d+): (.*?) \[Error(?:\/([^\]]+))?\]\s*$/;
const STYLISH_ROW = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}(\S+))?\s*$/;
const STYLISH_FILE = /^(?:[A-Za-z]:)?[^\s:][^:]*\.[A-Za-z0-9]+$|^[A-Za-z]:[\\/].*\.[A-Za-z0-9]+$/;

const slash = (p) => String(p ?? '').replace(/\\/g, '/');
const isAbsolute = (p) => p.startsWith('/') || /^[A-Za-z]:\//.test(p);

/**
 * The path repo-relative with forward slashes, or null when it is absolute outside every root, or climbs out ("..").
 * @param {string} p @param {string[]} roots
 */
function relative(p, roots = []) {
  // file:///C:/x or file:///x: the scheme off, and the slash before a drive letter.
  let s = slash(p).replace(/^file:\/\//, '').replace(/^\/+(?=[A-Za-z]:\/)/, '').replace(/^\.\//, '');
  if (isAbsolute(s)) {
    const lower = s.toLowerCase();
    const hit = (roots ?? [])
      .filter((r) => typeof r === 'string' && r)
      .map((r) => slash(r).replace(/\/+$/, ''))
      .sort((a, b) => b.length - a.length)
      .find((r) => lower.startsWith(`${r.toLowerCase()}/`));
    if (!hit) return null;
    s = s.slice(hit.length + 1);
  }
  if (!s || s.split('/').includes('..')) return null;
  return s;
}

/** Is this line no message (a location, a banner, a diff or code frame line)? */
const notMessage = (t) => !t || LOCATION.test(t) || /^[⎯─━=-]{3,}/.test(t) || /^[-+] (Expected|Received)/.test(t) || /^\d+\s*\|/.test(t) || /^[|>]/.test(t);

/**
 * The failures in one gate row's output: [{ file, line, message }] in output order (file null: not placeable). Pure.
 * @param {string} output @param {{ roots?: string[] }} [o]
 */
function parse(output, { roots = [] } = {}) {
  const lines = String(output ?? '').replace(ANSI, '').split(/\r?\n/);
  const out = [];
  let pending = null; // a vitest/jest failure waiting for its message and its location in the failing file
  let stylishFile = null;
  const flush = () => {
    if (pending && pending.file && !pending.idle) out.push({ file: pending.file, line: pending.line ?? null, message: pending.text() });
    pending = null;
  };
  const start = (file, name) => {
    pending = { file, name, message: null, line: null, text() { return [this.name, this.message].filter(Boolean).join(': ') || 'failed'; } };
  };
  for (const raw of lines) {
    const t = raw.trim();
    let m;
    if ((m = TSC_PLAIN.exec(t)) || (m = TSC_PRETTY.exec(t))) {
      out.push({ file: relative(m[1], roots), line: Number(m[2]), message: `${m[4]}: ${m[5]}` });
      continue;
    }
    if ((m = ESLINT_UNIX.exec(t))) {
      out.push({ file: relative(m[1], roots), line: Number(m[2]), message: m[5] ? `${m[4]} (${m[5]})` : m[4] });
      continue;
    }
    if (stylishFile && (m = STYLISH_ROW.exec(raw))) {
      if (m[3] === 'error') out.push({ file: stylishFile, line: Number(m[1]), message: m[5] ? `${m[4]} (${m[5]})` : m[4] });
      continue;
    }
    // A vitest or jest FAIL header: " FAIL  [project]  <file> [> describe > test]" (a suite failure has "[ file ]").
    if ((m = /^\s*FAIL\s+(.*)$/.exec(raw))) {
      flush();
      const [head, ...names] = m[1].replace(/\s*\[[^\]]*\]\s*$/, '').split(' > ');
      const file = relative(head.trim().split(/\s+/).pop(), roots);
      if (file) start(file, names.join(' > ').trim() || null);
      stylishFile = null;
      continue;
    }
    // A jest test header "● describe › test" under the FAIL line of its file.
    if ((m = /^\s*●\s+(.+)$/.exec(raw)) && pending) {
      const file = pending.file;
      if (pending.message || pending.name) flush();
      start(file, m[1].trim());
      continue;
    }
    if (pending) {
      const loc = LOCATION.exec(raw);
      if (loc) {
        if (relative(loc[1], roots) === pending.file) {
          pending.line = Number(loc[2]);
          const file = pending.file;
          flush();
          // jest: the next ● of the same file follows without a new FAIL line.
          pending = { file, name: null, message: null, line: null, idle: true, text() { return 'failed'; } };
        }
        continue;
      }
      if (/^\s*Test Files\s/.test(raw)) {
        if (!pending.idle) flush();
        pending = null;
        continue;
      }
      if (!pending.idle && !pending.message && !notMessage(t)) pending.message = t;
      continue;
    }
    if (!/^\s/.test(raw) && t && STYLISH_FILE.test(t)) {
      stylishFile = relative(t, roots);
    }
  }
  if (pending && !pending.idle) flush();
  return out;
}

const escapeData = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** One `::error` line: the properties GitHub reads (file, line) when known, the message cut and escaped. Pure. */
function formatLine({ file = null, line = null, message = '' }) {
  const props = [];
  if (file) props.push(`file=${escapeProperty(file)}`);
  if (file && Number.isInteger(line) && line > 0) props.push(`line=${line}`);
  const text = String(message ?? '').trim().slice(0, MAX_MESSAGE);
  return `::error${props.length ? ` ${props.join(',')}` : ''}::${escapeData(text)}`;
}

/** The values to mask: those of variables whose name looks secret, longest first (6 characters or more). Pure. */
function secretValues(env) {
  return Object.entries(env ?? {})
    .filter(([k, v]) => SECRET_NAME.test(k) && typeof v === 'string' && v.length >= 6)
    .map(([, v]) => v)
    .sort((a, b) => b.length - a.length);
}

function mask(text, secrets) {
  let s = String(text ?? '');
  for (const v of secrets) s = s.split(v).join('***');
  return s;
}

/**
 * The ::error lines for the red rows [{ row, output }]: one per failure found, one without a file for a row whose output
 * holds none, each finding once, at most MAX_LINES in all. Pure.
 * @param {{ row: string, output?: string }[]} rows @param {{ roots?: string[], env?: object }} [o]
 */
function annotationLines(rows, { roots = [], env = {} } = {}) {
  const secrets = secretValues(env);
  const seen = new Set();
  const out = [];
  for (const { row, output } of rows ?? []) {
    const found = parse(output, { roots });
    const list = found.length
      ? found
      : [{ file: null, line: null, message: `Gate row "${String(row ?? '').trim()}" failed; no file location in its output (see the gate log)` }];
    for (const f of list) {
      const line = formatLine({ file: f.file ? mask(f.file, secrets) : null, line: f.line, message: mask(f.message, secrets) });
      if (seen.has(line)) continue;
      seen.add(line);
      out.push(line);
      if (out.length >= MAX_LINES) return out;
    }
  }
  return out;
}

/**
 * Prints the lines for the red rows when GITHUB_ACTIONS is exactly 'true'; the number printed. Never throws: a failure
 * here prints nothing more and returns 0, so the gate's exit code stays the gate's.
 * @param {{ failed: string[], outputOf: (row: string) => string|undefined, roots?: string[], env?: object,
 *   print?: (line: string) => void }} x
 */
function emit({ failed, outputOf, roots = [], env = process.env, print = (l) => console.log(l) }) {
  try {
    if (env?.GITHUB_ACTIONS !== 'true' || !Array.isArray(failed) || !failed.length) return 0;
    const lines = annotationLines(
      failed.map((row) => ({ row, output: outputOf(row) ?? '' })),
      { roots, env },
    );
    for (const l of lines) print(l);
    return lines.length;
  } catch {
    return 0; // error-ignored: annotations are an extra; the gate's own lines and exit code stand
  }
}

module.exports = { MAX_LINES, MAX_MESSAGE, relative, parse, formatLine, annotationLines, emit };
