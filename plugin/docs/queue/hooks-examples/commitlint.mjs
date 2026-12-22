// commitlint: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Reads the subjects of the commits the task's branch adds (git log <base>..<branch>) and names each one that does not
// follow Conventional Commits: "<type>(<scope>)!: <text>", scope and "!" optional, with a type from TYPES below.
// Merge commits and git's own "fixup!"/"squash!" subjects are skipped.
// By default it answers { "note": ... }: the merge goes on and the note is shown in hooks.log.
// With the argument --block (ravenseat hooks enable commitlint --block) it answers { "block": ... } instead, which stops
// the merge. It never approves, pushes or changes anything. Plain Node, no imports from Ravenseat: edit it freely.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'];
const CONVENTIONAL = new RegExp(`^(${TYPES.join('|')})(\\([^()\\s][^()]*\\))?!?: \\S`);
const SKIP = /^(Merge (branch|pull request|remote-tracking branch) |(fixup|squash|amend)! )/;
const SHOWN = 5;

/** The subjects that do not follow the convention, in order. */
export function badSubjects(subjects) {
  return subjects.map((s) => String(s).trim()).filter((s) => s && !SKIP.test(s) && !CONVENTIONAL.test(s));
}

/** The answer for a list of subjects: { note } by default, { block } with block true when one is off. */
export function answerFor(subjects, { block = false } = {}) {
  const bad = badSubjects(subjects);
  if (!bad.length) return { note: `commitlint: all ${subjects.length} commit subject(s) follow Conventional Commits` };
  const head = `commitlint: ${bad.length} subject(s) do not follow Conventional Commits (${TYPES.join(', ')})`;
  // The block reason holds the count only: a subject is the branch author's text, and a block reason is shown as ours.
  if (block) return { block: `${head}; see git log on the branch` };
  const shown = bad.slice(0, SHOWN).map((s) => JSON.stringify(s.slice(0, 72)));
  const more = bad.length > SHOWN ? `, and ${bad.length - SHOWN} more` : '';
  return { note: `${head}: ${shown.join(', ')}${more}` };
}

/** The default git call: stdout text. */
function gitText(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true });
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
    return { note: 'commitlint: stdin was not one JSON object' };
  }
  const branch = e?.task?.branch;
  const base = e?.baseBranch;
  const ref = (v) => typeof v === 'string' && v !== '' && !v.startsWith('-');
  if (!ref(branch) || !ref(base)) return { note: 'commitlint: no usable branch in the payload' };
  let log;
  try {
    log = git(['log', '--no-color', '--format=%s', `${base}..${branch}`], e.projectRoot || cwd);
  } catch {
    return { note: 'commitlint: could not read the log' };
  }
  return answerFor(String(log).split(/\r?\n/).filter(Boolean), { block });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => process.stdout.write(`${JSON.stringify(run({ input, block: process.argv.includes('--block') }))}\n`));
}
