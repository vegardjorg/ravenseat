// migration-safety 1.2.0: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Reads the lines the task's branch adds (git diff <base>...<branch>) in .sql files and in migration folders
// (migrations/, migration/, migrate/, alembic/) and names, as file:line, the ones that destroy data:
//   SQL      DROP TABLE, DROP COLUMN, TRUNCATE, ALTER TABLE ... DROP <column>, and DELETE FROM without a WHERE
//   Knex     dropTable, dropColumn        Rails    drop_table, remove_column
//   Alembic  drop_table, drop_column      Django   DeleteModel, RemoveField
//   Laravel  dropIfExists, drop, dropColumn, and renameColumn, which keeps the data but breaks code that uses the old name
// It looks for these words line by line. It does not run or understand the migration, so another way to write it is not
// found. Comment lines are skipped, and so is the rollback part of a code migration (down, downgrade): it does not run on
// the way forward. DROP CONSTRAINT, INDEX and the like delete no data and give no alarm. A file git shows no text for (such
// as one saved as UTF-16) is named as not checked.
// By default it answers { "note": ... }: the merge goes on, and the note is shown in the merge output and in hooks.log.
// With the argument --block (ravenseat hooks enable migration-safety --block) it answers { "block": ... } instead when it
// found something, which stops the merge. It never approves, pushes or changes anything. Plain Node, no imports from
// Ravenseat: edit it freely.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MIGRATION_FILE = /\.sql$|(^|\/)(migrations?|migrate|alembic)\//i;
/** The same files for git, from the top of the repository. */
const PATHSPECS = ['*.sql', 'migrations/**', 'migration/**', 'migrate/**', 'alembic/**'].map((p) => `:(top,icase,glob)**/${p}`);
const COMMENT = /^\s*(--|\/\*|\/\/|\*|#)/;
const RULES = [
  { label: 'DROP TABLE', re: /\bDROP\s+TABLE\b/i },
  { label: 'DROP COLUMN', re: /\bDROP\s+COLUMN\b/i },
  { label: 'TRUNCATE', re: /\bTRUNCATE\b/i },
  { label: 'ALTER ... DROP', re: /\bALTER\s+TABLE\b.*\bDROP\b(?!\s+(CONSTRAINT|INDEX|KEY|PRIMARY|FOREIGN|CHECK|DEFAULT|NOT\s+NULL|IDENTITY|EXPRESSION)\b)/i },
  { label: 'Knex dropTable', re: /\.\s*dropTable(IfExists)?\s*\(/, ext: /\.[cm]?[jt]s$/i },
  { label: 'Knex dropColumn', re: /\.\s*dropColumns?\s*\(/, ext: /\.[cm]?[jt]s$/i },
  { label: 'Rails drop_table', re: /\bdrop_table\b/, ext: /\.rb$/i },
  { label: 'Rails remove_column', re: /\bremove_columns?\b/, ext: /\.rb$/i },
  { label: 'Alembic drop_table', re: /\.\s*drop_table\s*\(/, ext: /\.py$/i },
  { label: 'Alembic drop_column', re: /\.\s*drop_column\s*\(/, ext: /\.py$/i },
  { label: 'Django DeleteModel', re: /\bDeleteModel\s*\(/, ext: /\.py$/i },
  { label: 'Django RemoveField', re: /\bRemoveField\s*\(/, ext: /\.py$/i },
  { label: 'Laravel dropIfExists', re: /(->|::)\s*dropIfExists\s*\(/, ext: /\.php$/i },
  { label: 'Laravel drop', re: /(->|::)\s*drop\s*\(/, ext: /\.php$/i },
  { label: 'Laravel dropColumn', re: /(->|::)\s*dropColumns?\s*\(/, ext: /\.php$/i },
  { label: 'Laravel renameColumn', re: /(->|::)\s*renameColumn\s*\(/, ext: /\.php$/i },
];
/** The start of a rollback: exports.down =, async down(, function down(, down:, dir.down do, def down, def downgrade. */
const ROLLBACK = /^\s*(((export|const|let|var|public|static|async|function)\s+)*(\w+\.)*down\s*([(=:{]|do\b)|def\s+(self\.)?(down|downgrade)\b)/;
const SHOWN = 8;
const SHOWN_UNREAD = 3;

/** The files of a `git diff` text: [{ file, readable, lines: [{ line, text, added }] }], with the lines of the new side. */
export function filesOf(diff) {
  const out = [];
  let at = null;
  let line = 0;
  let afterMinus = false;
  const open = (name, readable) => {
    const p = name.trim().replace(/^"(.*)"$/, '$1');
    at = p === '/dev/null' ? null : { file: p.replace(/^b\//, ''), readable, lines: [] };
    if (at) out.push(at);
  };
  for (const raw of String(diff).split(/\r?\n/)) {
    if (afterMinus && raw.startsWith('+++ ')) {
      open(raw.slice(4), true);
      afterMinus = false;
      continue;
    }
    afterMinus = raw.startsWith('--- ');
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    const binary = /^Binary files .* and (.+) differ$/.exec(raw);
    if (hunk) line = Number(hunk[1]);
    else if (binary) open(binary[1], false);
    else if (at && (raw.startsWith('+') || raw.startsWith(' '))) at.lines.push({ line: line++, text: raw.slice(1), added: raw.startsWith('+') });
  }
  return out;
}

/** The lines without the rollback part: from its first line to the next line that is not indented deeper. */
function forward(lines) {
  let down = null;
  return lines.filter(({ text }) => {
    if (!text.trim() || COMMENT.test(text)) return true;
    const indent = /^\s*/.exec(text)[0].length;
    if (down !== null && indent <= down && !/^\s*(\{|\)\s*[:={])/.test(text)) down = null;
    if (down === null && ROLLBACK.test(text)) down = indent;
    return down === null;
  });
}

const code = (text) => (COMMENT.test(text) ? '' : text.replace(/--.*/, ''));

/** True when lines[i] starts a DELETE FROM that ends, at a later line too, without a WHERE. */
function deletesAll(lines, i, sql) {
  const text = code(lines[i].text);
  return [...text.matchAll(/\bDELETE\s+FROM\b/gi)].some((m) => {
    const rest = [text.slice(m.index), ...lines.slice(i + 1).map((l) => code(l.text))].join('\n');
    if (sql) return !/\bWHERE\b/i.test(rest.split(/;|^\s*GO\s*$/im)[0]);
    // In code the statement ends with its string. Two strings that are put together ("a " + "b") are one.
    const quote = /("""|'''|["'`])[^"'`]*$/.exec(text.slice(0, m.index))?.[1];
    const joined = rest.replace(/(?<!["'\\])(["'])\s*[+.\\]?\s*\1(?!["'])/g, '');
    return !/\bWHERE\b/i.test(joined.split(quote ? new RegExp(`;|(?<!\\\\)${quote}`) : /;|`|"""|'''/)[0]);
  });
}

/** The answer for a diff: { note } by default, { block } with block true when something was found. */
export function answerFor(diff, { block = false } = {}) {
  const files = filesOf(diff).filter((f) => MIGRATION_FILE.test(f.file));
  const found = [];
  for (const { file, lines: all } of files) {
    const sql = /\.sql$/i.test(file);
    const lines = sql ? all : forward(all);
    const rules = RULES.filter((r) => !r.ext || r.ext.test(file));
    lines.forEach(({ line, text, added }, i) => {
      if (!added || COMMENT.test(text)) return;
      const label = rules.find((r) => r.re.test(text))?.label ?? (deletesAll(lines, i, sql) ? 'DELETE without WHERE' : null);
      if (label) found.push(`${file}:${line} ${label}`);
    });
  }
  const list = (items, max) => `${items.slice(0, max).join(', ')}${items.length > max ? `, and ${items.length - max} more` : ''}`;
  const unread = files.filter((f) => !f.readable).map((f) => f.file);
  const first = `migration-safety: ${unread.length ? `not checked (no readable text): ${list(unread, SHOWN_UNREAD)}. ` : ''}`;
  if (!found.length) return { note: `${first}nothing found in the added migration lines. It can read SQL, Knex, Rails, Alembic, Django and Laravel, not their rollbacks` };
  const text = `${first}${found.length} destructive: ${list(found, SHOWN)}`;
  return block ? { block: text } : { note: text };
}

/** The default git call: stdout text. */
function gitText(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

/**
 * The hook on one payload text: the answer object. Never throws.
 * @param {{ input: string, block?: boolean, git?: (args: string[], cwd: string) => string, cwd?: string }} o
 */
export function run({ input, block = false, git = gitText, cwd = process.cwd() }) {
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    return { note: 'migration-safety: stdin was not one JSON object' };
  }
  const ref = (v) => typeof v === 'string' && v !== '' && !v.startsWith('-');
  const [branch, base] = [e?.task?.branch, e?.baseBranch];
  if (!ref(branch) || !ref(base)) return { note: 'migration-safety: no usable branch in the payload' };
  try {
    // The whole file as context: a WHERE or the start of a rollback can be on a line the task did not change.
    const shape = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '-U1000000'];
    return answerFor(git(['-c', 'core.quotePath=false', 'diff', ...shape, `${base}...${branch}`, '--', ...PATHSPECS], e.projectRoot || cwd), { block });
  } catch (err) {
    return { note: `migration-safety: nothing checked: could not read the diff (${String(err?.stderr || err?.message).split('\n')[0].trim()})` };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => process.stdout.write(`${JSON.stringify(run({ input, block: process.argv.includes('--block') }))}\n`));
}
