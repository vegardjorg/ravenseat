// commitlint 1.1.0: a sample user hook for before.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Reads the subjects of the commits the task's branch adds (git log <base>..<branch>) and names, with its short id, each
// one that does not follow Conventional Commits: "<type>(<scope>)!: <text>", scope and "!" optional, with a type from TYPES below.
// Merge commits and git's own "fixup!"/"squash!" subjects are skipped.
// By default it answers { "note": ... }: the merge goes on and the note is shown in hooks.log.
// With the argument --block (ravenseat hooks enable commitlint --block) it answers { "block": ... } with the ids alone, which
// stops the merge. It never approves, pushes or changes anything. Plain Node, no imports from Ravenseat: edit it freely.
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

/**
 * The answer for the commits, each { id, subject } or a subject alone: { note } by default, { block } with block true when
 * one is off.
 */
export function answerFor(commits, { block = false } = {}) {
  const all = commits.map((c) => (typeof c === 'string' ? { id: '', subject: c } : c));
  const bad = all.filter((c) => badSubjects([c.subject]).length);
  if (!bad.length) return { note: `commitlint: all ${all.length} commit subject(s) follow Conventional Commits` };
  const head = `commitlint: ${bad.length} subject(s) do not follow Conventional Commits (${TYPES.join(', ')})`;
  const more = bad.length > SHOWN ? `, and ${bad.length - SHOWN} more` : '';
  const shown = bad.slice(0, SHOWN);
  // The block reason holds ids and no subject: a subject is the branch author's text, and a block reason is shown as ours.
  const ids = shown.map((c) => c.id).filter(Boolean);
  if (block) return { block: `${head}${ids.length ? `: ${ids.join(', ')}${more}` : ''}; see git log on the branch` };
  return { note: `${head}: ${shown.map((c) => `${c.id} ${JSON.stringify(c.subject.trim().slice(0, 72))}`.trim()).join(', ')}${more}` };
}

/** The commits of a `git log --format="%h %s"` text; one without a subject is left out. */
function commitsOf(log) {
  return log
    .split(/\r?\n/)
    .map((line) => {
      const m = /^([0-9a-f]{4,64}) (.*)$/.exec(line);
      return m ? { id: m[1], subject: m[2] } : { id: '', subject: line };
    })
    .filter((c) => c.subject.trim());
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
    log = git(['log', '--no-color', '--format=%h %s', `${base}..${branch}`], e.projectRoot || cwd);
  } catch {
    return { note: 'commitlint: could not read the log' };
  }
  return answerFor(commitsOf(String(log)), { block });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => process.stdout.write(`${JSON.stringify(run({ input, block: process.argv.includes('--block') }))}\n`));
}
