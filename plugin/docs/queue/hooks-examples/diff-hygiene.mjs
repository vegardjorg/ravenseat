// diff-hygiene 1.1.0: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Reads the lines the task's branch adds (git diff <base>...<branch>) and names, as file:line:
//   - "DO NOT MERGE" and git's conflict marks in any text file
//   - debugger statements, focused tests (.only( ) and console.log in JavaScript; console.log only outside test files
//   - breakpoint() and pdb.set_trace() in Python, var_dump() and dd() in PHP, binding.pry and byebug in Ruby
// It reads words, not code. A document that shows a conflict mark, or says one of these words in an example, is a known false
// hit: name it in DIFF_HYGIENE_IGNORE, a comma-separated list of files and folders from the top of the repository to leave
// out, where * is anything within a folder and ** anything (docs/git.md,examples,**/fixtures/**).
// By default it answers { "note": ... }: the merge goes on and the note is shown in hooks.log.
// With the argument --block (ravenseat hooks enable diff-hygiene --block) it answers { "block": ... } instead, which stops
// the merge. It never approves, pushes or changes anything. Plain Node, no imports from Ravenseat: edit it freely.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ENV_IGNORE = 'DIFF_HYGIENE_IGNORE';
const CODE = /\.(c|m)?[jt]sx?$|\.(vue|svelte)$/i;
const TEST = /(^|\/)(__tests__|__mocks__|tests?|spec|e2e)\/|\.(test|spec|e2e)\.[cm]?[jt]sx?$/i;
const PYTHON = /\.py$/i;
const PHP = /\.(php|phtml)$/i;
const RUBY = /\.(rb|rake|erb)$/i;
const RULES = [
  { label: 'DO NOT MERGE', re: /DO NOT MERGE/i, applies: () => true },
  // Not the "=======" between the two sides: it is also how Markdown and reStructuredText underline a heading.
  { label: 'conflict mark', re: /^(<{7}|>{7}|\|{7})( |$)/, applies: () => true },
  { label: 'debugger', re: /(^|[;{}\s])debugger\s*(;|$)/, applies: (f) => CODE.test(f) },
  { label: '.only(', re: /\.only\s*\(/, applies: (f) => CODE.test(f) },
  { label: 'console.log', re: /\bconsole\.log\s*\(/, applies: (f) => CODE.test(f) && !TEST.test(f) },
  { label: 'breakpoint()', re: /(?<![\w.]|def )breakpoint\s*\(/, applies: (f) => PYTHON.test(f) },
  { label: 'pdb.set_trace', re: /\bi?pdb\.set_trace\b/, applies: (f) => PYTHON.test(f) },
  { label: 'var_dump(', re: /(?<![\w$])var_dump\s*\(/, applies: (f) => PHP.test(f) },
  { label: 'dd(', re: /(?<![\w$]|function )dd\s*\(/, applies: (f) => PHP.test(f) },
  { label: 'binding.pry', re: /\bbinding\.pry\b/, applies: (f) => RUBY.test(f) },
  // As a statement of its own: require 'byebug' and a text that says the word are none.
  { label: 'byebug', re: /(^|[;{\s])byebug\s*($|[;}]|(if|unless)\b|%>)/, applies: (f) => RUBY.test(f) },
];
const SHOWN = 8;

/** The added lines of a `git diff -U0` text: [{ file, line, text }]. */
export function addedLines(diff) {
  const out = [];
  let file = null;
  let line = 0;
  let afterMinus = false;
  for (const raw of String(diff).split(/\r?\n/)) {
    if (afterMinus && raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      afterMinus = false;
      continue;
    }
    afterMinus = raw.startsWith('--- ');
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) line = Number(hunk[1]);
    else if (raw.startsWith('+') && file) out.push({ file, line: line++, text: raw.slice(1) });
    else if (raw.startsWith(' ')) line++;
  }
  return out;
}

/** The test for "is this file left out", from the text of DIFF_HYGIENE_IGNORE. A folder leaves out all that is in it. */
export function ignoreFrom(value) {
  const glob = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' };
  const patterns = String(value ?? '')
    .split(',')
    .map((p) => p.trim().replace(/\\/g, '/').replace(/^(\.?\/)+|\/+$/g, ''))
    .filter(Boolean)
    .map((p) => new RegExp(`^${p.replace(/\*\*\/|\*\*|\*|[.+?^${}()|[\]\\]/g, (m) => glob[m] ?? `\\${m}`)}(/|$)`));
  return (file) => patterns.some((re) => re.test(file));
}

/** The answer for a diff: { note } by default, { block } with block true when something was found. */
export function answerFor(diff, { block = false, ignore = '' } = {}) {
  const isIgnored = ignoreFrom(ignore);
  const found = [];
  const leftOut = new Set();
  for (const a of addedLines(diff)) {
    if (isIgnored(a.file)) {
      leftOut.add(a.file);
      continue;
    }
    const rule = RULES.find((r) => r.applies(a.file) && r.re.test(a.text));
    if (rule) found.push(`${a.file}:${a.line} ${rule.label}`);
  }
  const out = leftOut.size ? ` (${leftOut.size} file(s) left out by ${ENV_IGNORE})` : '';
  if (!found.length) return { note: `diff-hygiene: nothing found in the added lines${out}` };
  const more = found.length > SHOWN ? `, and ${found.length - SHOWN} more` : '';
  const text = `diff-hygiene: ${found.length} found: ${found.slice(0, SHOWN).join(', ')}${more}${out}`;
  return block ? { block: text } : { note: text };
}

function main() {
  const block = process.argv.includes('--block');
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => {
    const e = JSON.parse(input);
    const branch = e.task?.branch;
    if (!branch || !e.baseBranch) return process.stdout.write(`${JSON.stringify({ note: 'diff-hygiene: no branch in the payload' })}\n`);
    let diff;
    try {
      // The names as they are, whatever the user's git config says: DIFF_HYGIENE_IGNORE is held against them.
      const shape = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '-U0'];
      diff = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', ...shape, `${e.baseBranch}...${branch}`], {
        cwd: e.projectRoot || process.cwd(),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      });
    } catch (err) {
      return process.stdout.write(`${JSON.stringify({ note: `diff-hygiene: could not read the diff (${String(err.message).split('\n')[0]})` })}\n`);
    }
    process.stdout.write(`${JSON.stringify(answerFor(diff, { block, ignore: process.env[ENV_IGNORE] }))}\n`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
