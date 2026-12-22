/* e2e-ok: every test here reads a real git repo (the rule is about git's own ref files) or runs queue.mjs */
// =============================================================
// gitShare.test.ts: the check for tracks without an agent asks git once per command (GIT-SHARE-1).
//
// Why: pulse-check and show asked for the same worktree list and the same last commit several times in one command, and
// every ask is a new process. cli/tracks.mjs shareGit keeps an answer only while the ref files it came from are
// unchanged. Tested here: the rule against a real temporary repo with a counting runner, and the two commands through
// queue.mjs, where git's own trace (GIT_TRACE2_EVENT) says which git processes ran.
// The text test runs each command twice on the same data with the clock held still: once as shipped, once with a module
// hook that takes the sharing out of tracks.mjs again (the code as it was before).
// =============================================================
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Git = (args: string[]) => string | null;

const CLI = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', '-c', 'commit.gpgsign=false'];
const LIST = ['worktree', 'list', '--porcelain'];
const lastCommit = (branch: string) => ['log', '-1', '--format=%ct', `refs/heads/${branch}`, '--'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5 });
});

/** A repo with main, and queue/A in a worktree of its own (its commit two hours old). */
function makeRepo() {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-gitshare-')));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const old = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  const at = (cwd: string, args: string[], date = old) =>
    execFileSync('git', ['-C', cwd, ...ID, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
    }).trim();
  const g = (...args: string[]) => at(repo, args);
  g('init', '-q', '-b', 'main');
  g('commit', '-q', '--allow-empty', '-m', 'start');
  const wt = path.join(folder, 'wt-A');
  g('worktree', 'add', '-q', '-b', 'queue/A', wt);
  return { folder, repo, wt, old, g, at };
}

describe('shareGit: one answer per question while the refs stand still', () => {
  let shareGit: (git: Git, root: string) => Git;
  beforeAll(async () => {
    ({ shareGit } = await import(pathToFileURL(path.join(CLI, 'cli', 'tracks.mjs')).href));
  });

  /** A runner on the repo that counts, with a switch that makes it fail as makeGit does (null). */
  function counted(repo: string) {
    const state = { calls: 0, fail: false };
    const git: Git = (args) => {
      state.calls += 1;
      if (state.fail) return null;
      try {
        return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null;
      }
    };
    return { state, git };
  }

  it('asks once for the worktree list and once per branch, and never shares another question', () => {
    const { repo, g } = makeRepo();
    g('branch', 'queue/B');
    const { state, git } = counted(repo);
    const ask = shareGit(git, repo);
    const first = ask(LIST);
    expect(first).toContain('branch refs/heads/queue/A');
    expect(ask(LIST)).toBe(first);
    expect(state.calls).toBe(1);
    const commit = ask(lastCommit('queue/A'));
    expect(ask(lastCommit('queue/A'))).toBe(commit);
    ask(lastCommit('queue/B'));
    expect(state.calls).toBe(3);
    ask(['status', '--porcelain']);
    ask(['status', '--porcelain']);
    expect(state.calls).toBe(5);
  });

  it('asks again after a commit, a packed ref that moved, and a worktree added, switched or removed', () => {
    const { folder, repo, wt, g, at } = makeRepo();
    const { git } = counted(repo);
    const ask = shareGit(git, repo);
    const same = (args: string[]) => expect(ask(args)).toBe(git(args));
    const before = ask(lastCommit('queue/A'));
    at(wt, ['commit', '-q', '--allow-empty', '-m', 'new'], new Date().toISOString());
    expect(ask(lastCommit('queue/A'))).not.toBe(before);
    same(lastCommit('queue/A'));
    g('pack-refs', '--all');
    same(lastCommit('queue/A'));
    g('update-ref', 'refs/heads/queue/A', 'main');
    g('pack-refs', '--all');
    expect(ask(lastCommit('queue/A'))).toBe(before);

    ask(LIST);
    g('worktree', 'add', '-q', '-b', 'queue/B', path.join(folder, 'wt-B'));
    expect(ask(LIST)).toContain('refs/heads/queue/B');
    at(wt, ['switch', '-q', '--detach']);
    expect(ask(LIST)).not.toContain('refs/heads/queue/A');
    g('worktree', 'remove', path.join(folder, 'wt-B'));
    expect(ask(LIST)).not.toContain('refs/heads/queue/B');
    g('switch', '-q', '-c', 'side');
    expect(ask(LIST)).toContain('refs/heads/side');
  });

  it('works from a linked worktree too', () => {
    const { wt, at } = makeRepo();
    const { state, git } = counted(wt);
    const ask = shareGit(git, wt);
    ask(LIST);
    ask(LIST);
    expect(state.calls).toBe(1);
    at(wt, ['switch', '-q', '-c', 'queue/C']);
    expect(ask(LIST)).toContain('refs/heads/queue/C');
  });

  it('a failed git call is not kept: the next ask runs git again', () => {
    const { repo } = makeRepo();
    const { state, git } = counted(repo);
    const ask = shareGit(git, repo);
    state.fail = true;
    expect(ask(LIST)).toBeNull();
    expect(ask(lastCommit('queue/A'))).toBeNull();
    state.fail = false;
    expect(ask(LIST)).toContain('refs/heads/queue/A');
    expect(ask(lastCommit('queue/A'))).toMatch(/^\d+\s*$/);
    expect(state.calls).toBe(4);
  });

  it('asks every time when the ref files do not tell: no .git in the folder, or a reftable repo', () => {
    const { folder, repo } = makeRepo();
    const none = counted(repo);
    const askNone = shareGit(none.git, folder);
    askNone(LIST);
    askNone(LIST);
    expect(none.state.calls).toBe(2);
    fs.mkdirSync(path.join(repo, '.git', 'reftable'));
    const table = counted(repo);
    const askTable = shareGit(table.git, repo);
    askTable(LIST);
    askTable(LIST);
    expect(table.state.calls).toBe(2);
  });
});

describe('pulse-check and show through queue.mjs', { timeout: 240_000 }, () => {
  /** The queue: A is silent in its worktree, B has a branch and no worktree, C is a round no agent took. */
  function makeQueue() {
    const r = makeRepo();
    r.g('branch', 'queue/B');
    r.g('branch', 'queue/C');
    const data = path.join(r.folder, 'data');
    fs.mkdirSync(data);
    const hooks = { sandbox: false, network: 'hook', hooks: true };
    const task = (id: string, extra: object = {}) => ({
      id, title: `Task ${id}`, domain: `dom-${id}`, class: 'K', status: 'running', branch: `queue/${id}`, started: r.old,
      value: 5, content_min: 60, migr_tens: 0, depends_on: [], waiting_on: [], owned_files: [`lib/${id}.ts`], ...extra,
    });
    const reserved = (id: string) => ({ attempts: [{ id: `${id}-a1`, round: 0, state: 'reserved', reserved: r.old, guard: hooks }] });
    fs.writeFileSync(
      path.join(data, 'queue.json'),
      JSON.stringify({ created: r.old, limits: { silentMin: 20 }, next_migr: 1, resolved: [], tasks: [task('A', reserved('A')), task('B'), task('C', reserved('C'))] }),
    );
    fs.writeFileSync(path.join(data, 'queue.config.json'), '{}');
    // The start hook works in this project: an older agent has a start row (reservedWithoutAgent needs one).
    fs.writeFileSync(
      path.join(data, 'times.jsonl'),
      `${JSON.stringify({ time: new Date(Date.parse(r.old) - 600_000).toISOString(), track: 'OLD', event: 'start', agent_id: 'x1', agent_type: 'track' })}\n` +
        `${JSON.stringify({ time: new Date(Date.parse(r.old) - 500_000).toISOString(), track: 'OLD', event: 'done', agent_id: 'x1', agent_type: 'track' })}\n`,
    );
    // The worktree's files are old too, so A has no sign of life.
    const old = new Date(r.old);
    fs.utimesSync(path.join(r.wt, '.git'), old, old);
    fs.utimesSync(r.wt, old, old);
    return { ...r, data };
  }

  /** The preload: a clock that stands still, and (unshared) tracks.mjs with every ask going to git, as before. */
  function writePreload(folder: string, now: number, unshared: boolean) {
    const file = path.join(folder, `preload-${unshared ? 'before' : 'after'}.mjs`);
    const hooks = path.join(folder, 'hooks.mjs');
    fs.writeFileSync(
      hooks,
      `export async function load(url, context, next) {
  const r = await next(url, context);
  if (!url.endsWith('/cli/tracks.mjs')) return r;
  const text = String(Buffer.from(r.source));
  const source = text.replace('(gitSharer ??= shareGit(gitRead, GIT_ROOT))(args)', 'gitRead(args)');
  if (source === text) throw new Error('gitShare.test: the sharing line was not found in tracks.mjs');
  return { ...r, source };
}
`,
    );
    fs.writeFileSync(
      file,
      `import { register } from 'node:module';
const Real = Date;
globalThis.Date = class extends Real {
  constructor(...a) { if (a.length) super(...a); else super(${now}); }
  static now() { return ${now}; }
};
${unshared ? `register(${JSON.stringify(pathToFileURL(hooks).href)});` : ''}
`,
    );
    return pathToFileURL(file).href;
  }

  async function run(q: ReturnType<typeof makeQueue>, args: string[], preload: string) {
    const trace = path.join(q.folder, `trace-${fs.readdirSync(q.folder).length}.jsonl`);
    const options = {
      cwd: q.repo,
      encoding: 'utf8' as const,
      timeout: 100_000,
      env: {
        ...process.env,
        QUEUE_FOLDER: q.data,
        QUEUE_CONFIG: path.join(q.data, 'queue.config.json'),
        QUEUE_ROOT: q.data,
        QUEUE_GIT: q.repo,
        QUEUE_TIME_LOG: path.join(q.data, 'times.jsonl'),
        QUEUE_TRANSCRIPTS: path.join(q.data, 'transcripts'),
        QUEUE_STUCK_PIGGYBACK: 'off',
        QUEUE_LOAD: 'free=80,cpu=5',
        GIT_TRACE2_EVENT: trace,
        NODE_OPTIONS: `--import=${preload}`,
      },
    };
    // Not spawnSync: it would hold the test worker still for the whole run, and vitest calls that a hang.
    const r = await new Promise<{ code: number | string; out: string; error: string }>((done) => {
      execFile(process.execPath, [path.join(CLI, 'queue.mjs'), ...args], options, (e, out, error) => done({ code: e ? (e.code ?? 'killed') : 0, out, error }));
    });
    // The reads through lib/queueGit.js makeGit only (its --no-optional-locks), without git's own child processes.
    const argv = (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '')
      .split('\n')
      .filter((l) => l.includes('"event":"start"') && l.includes('--no-optional-locks'))
      .map((l) => (JSON.parse(l) as { argv: string[] }).argv.join(' '));
    const count = (part: string) => argv.filter((l) => l.endsWith(part)).length;
    return { ...r, argv, count };
  }

  // The pulse has one worktree list more: the stuck sweep's own look for an empty worktree (lib/stuckSweep.js
  // noAgentFacts), a check of its own that asks through the pulse round and not through tracks.mjs.
  it.each([['show', 1], ['pulse-check', 2]])('%s asks once for the worktree list and each last commit, and prints the same text as without the sharing', async (command, lists) => {
    const q = makeQueue();
    const now = Date.now();
    const start = path.join(q.folder, 'data-start');
    fs.cpSync(q.data, start, { recursive: true, preserveTimestamps: true });
    const before = await run(q, [command], writePreload(q.folder, now, true));
    // The first run changed the data (the sweep acts, the pulse remembers what it said): start from the same data again.
    fs.rmSync(q.data, { recursive: true, force: true, maxRetries: 5 });
    fs.cpSync(start, q.data, { recursive: true, preserveTimestamps: true });
    const after = await run(q, [command], writePreload(q.folder, now, false));
    expect(before.out).toMatch(/WITHOUT AGENT|NO AGENT/);
    expect(after.out).toBe(before.out);
    expect(after.error).toBe('');
    expect(after.code).toBe(before.code);
    for (const id of ['A', 'B', 'C']) {
      expect(before.count(lastCommit(`queue/${id}`).join(' '))).toBeGreaterThan(1);
      expect(after.count(lastCommit(`queue/${id}`).join(' ')), after.argv.join('\n')).toBe(1);
    }
    expect(before.count(LIST.join(' '))).toBeGreaterThan(lists);
    expect(after.count(LIST.join(' ')), after.argv.join('\n')).toBe(lists);
  });
});
