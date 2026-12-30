// =============================================================
// prTeam.ts: a project with merge.deliver "pull-request" for prFlow.test.ts and prFlowFinish.test.ts. The GitHub-looking
// origin is a local bare repo (a stand-in for ssh runs git's own server side on it), gh is the QUEUE_GH stand-in, and
// mergeOnGitHub does what a colleague's click on the merge button does. Never the network.
// =============================================================
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { cleanEnv, cleanEnvNoGit, runNode } from './runNode';
import { GATE, ORCH, project, RES } from './gateEvidenceFlowProject';

type Pr = { number: number; url: string };
/** `view` is what `gh pr view` answers over the open pull request it gives by itself; a string is printed as it is. */
type Gh = { prs: Pr[]; missing?: boolean; createFails?: boolean; view?: Record<string, unknown> | string; viewFails?: string };

export const PR_URL = 'https://github.com/acme/tool/pull/7';

/** The project of gateEvidenceFlowProject with a GitHub-looking origin whose pushes land in `bare`. */
export function team(config: Record<string, unknown> = {}, { deliver = 'pull-request' }: { deliver?: string } = {}) {
  const merge = { deliver };
  const full = { gates: { quick: [GATE] }, merge, ...config };
  const p = project(full);
  const bare = path.join(p.folder, 'bare.git');
  const git = (args: string[]) => execFileSync('git', args, { encoding: 'utf8', env: cleanEnvNoGit(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(['clone', '-q', '--bare', '--single-branch', '--branch', 'develop', p.repo, bare]);
  p.g(['remote', 'add', 'origin', 'git@github.com:acme/tool.git']);
  p.g(['update-ref', 'refs/remotes/origin/develop', 'develop']);
  const ssh = path.join(p.folder, 'ssh.mjs');
  fs.writeFileSync(
    ssh,
    [
      "import { spawnSync } from 'node:child_process';",
      "const service = /git-?\\s?(upload-pack|receive-pack)/.exec(process.argv.at(-1))[1];",
      `const r = spawnSync('git', ['-C', ${JSON.stringify(bare)}, service, '.'], { stdio: 'inherit', windowsHide: true });`,
      'process.exit(r.status ?? 1);',
      '',
    ].join('\n'),
  );
  const state = path.join(p.folder, 'gh-state.json');
  const calls = path.join(p.folder, 'gh-calls.jsonl');
  const gh = path.join(p.folder, 'gh.mjs');
  fs.writeFileSync(calls, '');
  fs.writeFileSync(
    gh,
    [
      "import fs from 'node:fs';",
      'export default (args) => {',
      `  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');`,
      `  const file = ${JSON.stringify(state)};`,
      "  const s = JSON.parse(fs.readFileSync(file, 'utf8'));",
      "  if (s.missing) return { missing: true, code: 1, out: '', err: '' };",
      "  if (args[0] === 'repo') return { code: 0, out: JSON.stringify({ visibility: 'PRIVATE' }), err: '' };",
      "  if (args[1] === 'list') return { code: 0, out: JSON.stringify(s.prs), err: '' };",
      "  if (args[1] === 'view') {",
      "    if (s.viewFails) return { code: 1, out: '', err: s.viewFails };",
      "    if (typeof s.view === 'string') return { code: 0, out: s.view, err: '' };",
      "    const open = { number: Number(args[2]), state: 'OPEN', headRefOid: 'e'.repeat(40), baseRefName: 'develop', mergeCommit: null, reviewDecision: '', statusCheckRollup: [], body: s.body };",
      "    return { code: 0, out: JSON.stringify({ ...open, ...s.view }), err: '' };",
      '  }',
      "  if (args[1] === 'create' && s.createFails) return { code: 1, out: '', err: 'HTTP 502: Bad Gateway' };",
      "  if (args[1] !== 'create' && args[1] !== 'edit') return { code: 1, out: '', err: 'unknown gh call' };",
      '  s.body = args.at(-1);',
      `  if (args[1] === 'create') s.prs.push({ number: 7, url: ${JSON.stringify(PR_URL)} });`,
      '  fs.writeFileSync(file, JSON.stringify(s));',
      `  return { code: 0, out: ${JSON.stringify(`${PR_URL}\n`)}, err: '' };`,
      '};',
      '',
    ].join('\n'),
  );
  const setGh = (s: Gh) => fs.writeFileSync(state, JSON.stringify(s));
  setGh({ prs: [] });
  const env = cleanEnv({
    QUEUE_FOLDER: p.folder,
    QUEUE_CONFIG: path.join(p.folder, 'queue.config.json'),
    QUEUE_ROOT: p.folder,
    QUEUE_GIT: p.repo,
    QUEUE_TIME_LOG: path.join(p.folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(p.folder, 'transcripts'),
    QUEUE_MERGE_RUNNING: path.join(p.folder, 'runner.mjs'),
    QUEUE_GH: gh,
    GIT_SSH_COMMAND: `"${process.execPath.replace(/\\/g, '/')}" "${ssh.replace(/\\/g, '/')}"`,
    GIT_SSH_VARIANT: 'simple',
    GIT_AUTHOR_NAME: 'Pr Flow',
    GIT_AUTHOR_EMAIL: 'pr-flow@test.local',
    GIT_COMMITTER_NAME: 'Pr Flow',
    GIT_COMMITTER_EMAIL: 'pr-flow@test.local',
  });
  const run = (...args: string[]) => {
    const r = runNode(path.join(ORCH, 'queue.mjs'), args, { env, cwd: p.folder });
    return { code: r.code, out: `${r.stdout}${r.stderr}` };
  };
  /** Commits a file on the task's branch (or in `cwd`). */
  const commit = (file: string, text: string, cwd = p.worktree) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
    p.g(['add', '--', file], cwd);
    p.g(['commit', '-q', '-m', `feat: ${file}`], cwd);
  };
  /** Takes the delivery in; `wire` are the WIRE lines of its report. */
  const receive = (n = 1, wire: string[] = []) => {
    p.report('A', [...wire, RES.replace('commits=1', `commits=${n}`)].join('\n'));
    const r = run('receive', 'A');
    expect(p.find().status, r.out).toBe('review');
    return r.out;
  };
  /** Every ref of the bare repo, as name to commit. */
  const remote = () => Object.fromEntries(git(['--git-dir', bare, 'for-each-ref', '--format=%(refname:short) %(objectname)']).split('\n').filter(Boolean).map((l) => l.split(' ')));
  const ghCalls = () => fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
  const creates = () => ghCalls().filter((c) => c[0] === 'pr' && c[1] === 'create');
  const merge1 = (...more: string[]) => run('merge', 'A', '--without-fill', ...more);
  const configure = (c: Record<string, unknown>) =>
    fs.writeFileSync(path.join(p.folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop', maxFixRounds: 3, baseGate: { enabled: false }, ...full, ...c }));

  /** A clone of the remote where the colleague works. */
  const colleague = path.join(p.folder, 'colleague');
  /** A colleague's own commit lands on the remote base. */
  const colleagueCommit = (file: string) => {
    if (!fs.existsSync(colleague)) git(['clone', '-q', '--branch', 'develop', bare, colleague]);
    p.g(['pull', '-q', '--ff-only', 'origin', 'develop'], colleague);
    commit(file, 'by a colleague\n', colleague);
    p.g(['push', '-q', 'origin', 'develop'], colleague);
  };
  /** The merge button, one of GitHub's three ways, after a colleague's commit; gh then answers MERGED. The merge commit. */
  const mergeOnGitHub = (how: 'merge' | 'squash' | 'rebase') => {
    colleagueCommit(`${how}.txt`);
    const g = (...args: string[]) => p.g(args, colleague);
    g('fetch', '-q', 'origin');
    const head = remote()['queue/A'];
    if (how === 'merge') g('merge', '-q', '--no-ff', '-m', 'Merge pull request #7', head);
    if (how === 'squash') {
      g('merge', '-q', '--squash', head);
      g('commit', '-q', '-m', 'Task A (#7)');
    }
    if (how === 'rebase') g('cherry-pick', `develop..${head}`);
    g('push', '-q', 'origin', 'develop');
    const commitOnBase = g('rev-parse', 'develop');
    setGh({ prs: [], view: { state: 'MERGED', headRefOid: head, mergeCommit: { oid: commitOnBase } } });
    return commitOnBase;
  };
  return { ...p, env, bare, git, setGh, run, commit, receive, remote, ghCalls, creates, merge1, configure, colleagueCommit, mergeOnGitHub };
}

/** Between the steps of a long test: vitest's worker must read its messages within 60 s (yieldBetweenTests.setup.mjs). */
export async function loopTurn() {
  for (let i = 0; i < 2; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Nothing left the machine: the bare repo holds the base as it was, and gh was never asked to open anything. */
export function nothingSent(t: ReturnType<typeof team>, base: string) {
  expect(t.remote()).toEqual({ develop: base });
  expect(t.creates()).toEqual([]);
  expect(t.find().status).toBe('review');
  expect((t.find().pr as { number?: number } | undefined)?.number ?? null).toBeNull();
}
