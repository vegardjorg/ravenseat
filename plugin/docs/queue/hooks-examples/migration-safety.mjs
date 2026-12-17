// migration-safety: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Reads the lines the task's branch adds (git diff <base>...<branch>) in .sql files and in migration folders
// (migrations/, migration/, migrate/) and names, as file:line, the ones that destroy data: DROP TABLE, DROP COLUMN,
// TRUNCATE and ALTER TABLE ... DROP. SQL comment lines are skipped.
// By default it answers { "note": ... }: the merge goes on and the note is shown in hooks.log.
// With the argument --block (ravenseat hooks enable migration-safety --block) it answers { "block": ... } instead, which
// stops the merge. It never approves, pushes or changes anything. Plain Node, no imports from Ravenseat: edit it freely.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MIGRATION_FILE = /\.sql$|(^|\/)(migrations?|migrate)\//i;
const COMMENT = /^\s*(--|\/\*|\*|#)/;
const RULES = [
  { label: 'DROP TABLE', re: /\bDROP\s+TABLE\b/i },
  { label: 'DROP COLUMN', re: /\bDROP\s+COLUMN\b/i },
  { label: 'TRUNCATE', re: /\bTRUNCATE\b/i },
  { label: 'ALTER ... DROP', re: /\bALTER\s+TABLE\b.*\bDROP\b/i },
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

/** The answer for a diff: { note } by default, { block } with block true when something was found. */
export function answerFor(diff, { block = false } = {}) {
  const found = [];
  for (const a of addedLines(diff)) {
    if (!MIGRATION_FILE.test(a.file) || COMMENT.test(a.text)) continue;
    const rule = RULES.find((r) => r.re.test(a.text));
    if (rule) found.push(`${a.file}:${a.line} ${rule.label}`);
  }
  if (!found.length) return { note: 'migration-safety: nothing found in the added migration lines' };
  const more = found.length > SHOWN ? `, and ${found.length - SHOWN} more` : '';
  const text = `migration-safety: ${found.length} destructive: ${found.slice(0, SHOWN).join(', ')}${more}`;
  return block ? { block: text } : { note: text };
}

function main() {
  const block = process.argv.includes('--block');
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => {
    const e = JSON.parse(input);
    const branch = e.task?.branch;
    if (!branch || !e.baseBranch) return process.stdout.write(`${JSON.stringify({ note: 'migration-safety: no branch in the payload' })}\n`);
    let diff;
    try {
      diff = execFileSync('git', ['diff', '--no-color', '--no-ext-diff', '-U0', `${e.baseBranch}...${branch}`], {
        cwd: e.projectRoot || process.cwd(),
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      });
    } catch (err) {
      return process.stdout.write(`${JSON.stringify({ note: `migration-safety: could not read the diff (${String(err.message).split('\n')[0]})` })}\n`);
    }
    process.stdout.write(`${JSON.stringify(answerFor(diff, { block }))}\n`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
