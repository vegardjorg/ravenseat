// =============================================================
// ghWrite.test.ts: the GitHub writes, opt-in and asked (cli/ghWrite.mjs; GH-3 `issues report`, GH-4 `pr`, GH-5
// `release-notes`), against a temporary queue and git repo.
//
// Locks: (1) GH-3 is off by default and then makes no gh call; on, the preview lists the fixed comment for each merged
// and pushed task with an issue link, writes nothing to GitHub, and says when the repo is public; (2) --post needs the
// preview first and posts exactly it (comment, or close with the comment), records it, and never posts it twice; a
// task not yet on the remote is not reported; a gh failure is reported and nothing is recorded; (3) --post refuses when
// the approval dialog is off and no terminal can ask (approvals.ask false, not a TTY); (4) GH-4 needs the batch branch
// in push.allowBranches, makes the local branch, prints the push for the main session (the push guard judges it) and
// after that push opens ONE draft pull request with the fixed body; an open one is not opened again, and --name gives a second delivery of the day its own branch; (5) GH-5 drafts
// the notes grouped by the CHANGELOG's groups since a tag with no gh call, --save writes them under the data folder,
// and --github --post creates a DRAFT release, never a published one, only for pushed work.
// gh is replaced by a module (QUEUE_GH) that answers from a JSON file the test writes and logs every call. Never the
// real gh, the network or GitHub.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { done, setup } from './ghWriteFixture';
import * as GE from '../../../plugin/scripts/orchestrator/lib/gateEvidence';
import * as SHIP from '../../../plugin/scripts/orchestrator/lib/shipState';
import * as HO from '../../../plugin/scripts/orchestrator/lib/approval/hostOwner';
import * as AG from '../lib/__tests__/antigravitySessionRows';
import * as CX from '../lib/__tests__/codexSessionRows';

describe('GH-3: issues report after a push', () => {
  it('is off by default: one line, no gh call', () => {
    const p = setup();
    const r = p.rs(['issues', 'report']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/issues\.onPush is off/);
    expect(p.ghCalls()).toEqual([]);
  });

  it('comment: the preview lists the fixed comment for a merged and pushed linked task, and posts nothing', () => {
    const p = setup({ issues: { onPush: 'comment' } }, { visibility: 'public' });
    const sha = p.merge('A-1');
    const later = p.merge('A-2');
    p.pushed();
    p.merge('A-3'); // merged, not pushed
    p.writeQueue([
      done('A-1', sha, { issue: { repo: 'acme/tool', number: 12 } }),
      done('A-2', later), // no issue link
      done('A-3', 'c'.repeat(40), { issue: { repo: 'acme/tool', number: 13 } }),
    ]);
    const r = p.rs(['issues', 'report']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('acme/tool#12');
    expect(r.out).not.toContain('acme/tool#13');
    expect(r.out).toContain(sha);
    expect(r.out).toContain('Posted by Ravenseat');
    expect(r.out).toMatch(/PUBLIC repo/);
    expect(r.out).toMatch(/--post/);
    expect(p.writes()).toEqual([]);
    expect(fs.existsSync(path.join(p.folder, 'outbound-preview.json'))).toBe(true);
  });

  it('--post needs the preview first, then posts exactly it once, and records it', () => {
    const p = setup({ issues: { onPush: 'comment' } });
    const sha = p.merge('A-1');
    p.pushed();
    p.writeQueue([done('A-1', sha, { issue: { repo: 'acme/tool', number: 12 } })]);
    const first = p.rs(['issues', 'report', '--post']);
    expect(first.code).toBe(1);
    expect(first.out).toMatch(/no preview/);
    expect(p.writes()).toEqual([]);
    expect(p.rs(['issues', 'report']).code).toBe(0);
    const post = p.rs(['issues', 'report', '--post']);
    expect(post.code, post.out).toBe(0);
    expect(post.out).toMatch(/POSTED comment acme\/tool#12/);
    const w = p.writes();
    expect(w.length).toBe(1);
    expect(w[0].slice(0, 5)).toEqual(['issue', 'comment', '12', '--repo', 'acme/tool']);
    expect(w[0][w[0].indexOf('--body') + 1]).toContain(sha);
    const again = p.rs(['issues', 'report']);
    expect(again.out).toMatch(/nothing to report/i);
    expect(p.rs(['issues', 'report', '--post']).code).toBe(0);
    expect(p.writes().length).toBe(1);
  });

  it('close: closes the issue with the same fixed comment', () => {
    const p = setup({ issues: { onPush: 'close' } });
    const sha = p.merge('A-1');
    p.pushed();
    p.writeQueue([done('A-1', sha, { issue: { repo: 'acme/tool', number: 12 } })]);
    p.rs(['issues', 'report']);
    const r = p.rs(['issues', 'report', '--post']);
    expect(r.code, r.out).toBe(0);
    const w = p.writes();
    expect(w[0].slice(0, 5)).toEqual(['issue', 'close', '12', '--repo', 'acme/tool']);
    expect(w[0][w[0].indexOf('--comment') + 1]).toMatch(/issues\.onPush is close/);
  });

  it('a gh failure is reported, exit 1, nothing recorded, so the next run tries again', () => {
    const p = setup({ issues: { onPush: 'comment' } });
    const sha = p.merge('A-1');
    p.pushed();
    p.writeQueue([done('A-1', sha, { issue: { repo: 'acme/tool', number: 12 } })]);
    p.rs(['issues', 'report']);
    p.setGh({ fail: true });
    const r = p.rs(['issues', 'report', '--post']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/NOT POSTED/);
    expect(r.out).not.toMatch(/502/); // gh's own output is never shown
    p.setGh({});
    expect(p.rs(['issues', 'report']).out).toContain('acme/tool#12');
  });

  it('--post with approvals.ask off: the push guard dialog is the yes (ASK-OFF), so the CLI posts', () => {
    const p = setup({ issues: { onPush: 'comment' }, approvals: { ask: false } });
    const sha = p.merge('A-1');
    p.pushed();
    p.writeQueue([done('A-1', sha, { issue: { repo: 'acme/tool', number: 12 } })]);
    p.rs(['issues', 'report']);
    const r = p.rs(['issues', 'report', '--post']);
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/approvals\.ask is off/);
    expect(p.writes().length).toBeGreaterThan(0);
  });
});

// ISSUE-LINK-KEEP-1: a pack's parts are cancelled, so their issue links are read through merged_from.
describe('GH-3: the issues of the parts of a merged pack', () => {
  const link = (number: number) => ({ issue: { repo: 'acme/tool', number } });
  const part = (id: string, over: Record<string, unknown> = {}) => ({ ...done(id, ''), merge_commit: undefined, status: 'cancelled', ...over });
  const targets = (out: string) => [...out.matchAll(/--- \w+ (\S+)/g)].map((m) => m[1]).sort();

  it('previews one comment for each issue with the merge commit of the pack, and lists none after the post', () => {
    const p = setup({ issues: { onPush: 'comment' } });
    const sha = p.merge('P-1');
    p.pushed();
    // Two parts share #12, one has #13, one has no link; the pack itself has none.
    p.writeQueue([done('P-1', sha, { title: 'The whole pack', merged_from: ['A-1', 'A-2', 'A-3', 'A-4'] }), part('A-1', link(12)), part('A-2', link(12)), part('A-3', link(13)), part('A-4')]);
    const r = p.rs(['issues', 'report']);
    expect(r.code, r.out).toBe(0);
    expect(targets(r.out)).toEqual(['acme/tool#12', 'acme/tool#13']);
    expect(r.out.split(sha)).toHaveLength(3);
    // The comment names the part, never the titles of the other parts.
    expect(r.out).toContain('Task A-3');
    expect(r.out).not.toContain('The whole pack');
    expect(p.writes()).toEqual([]);
    const post = p.rs(['issues', 'report', '--post']);
    expect(post.code, post.out).toBe(0);
    expect(p.writes()).toHaveLength(2);
    expect(p.rs(['issues', 'report']).out).toMatch(/nothing to report/i);
  });

  it('an issue the pack has itself is one comment, also when it was reported before this change', () => {
    const p = setup({ issues: { onPush: 'comment' } });
    const sha = p.merge('P-1');
    p.pushed();
    p.writeQueue([done('P-1', sha, { ...link(12), merged_from: ['A-1', 'A-2'] }), part('A-1', link(12)), part('A-2', link(12))]);
    expect(targets(p.rs(['issues', 'report']).out)).toEqual(['acme/tool#12']);
    fs.writeFileSync(path.join(p.folder, 'issue-reports.json'), JSON.stringify({ reported: { [`P-1@${sha}`]: { target: 'acme/tool#12' } } }));
    expect(p.rs(['issues', 'report']).out).toMatch(/nothing to report/i);
  });

  it('reads a pack inside a pack', () => {
    const p = setup({ issues: { onPush: 'comment' } });
    const sha = p.merge('P-2');
    p.pushed();
    p.writeQueue([done('P-2', sha, { merged_from: ['P-1', 'A-3'] }), part('P-1', { merged_from: ['A-1', 'A-2'] }), part('A-1', link(12)), part('A-2'), part('A-3', link(13))]);
    expect(targets(p.rs(['issues', 'report']).out)).toEqual(['acme/tool#12', 'acme/tool#13']);
  });
});

describe('GH-4: one draft pull request per batch', () => {
  // The batch branch is read from the first pr output, never from today's date: a run across midnight UTC would
  // compare two days (TSTL-8A).
  const branchOf = (out: string) => {
    const m = /git push origin (ravenseat\/batch-\d{4}-\d{2}-\d{2})\b/.exec(out);
    expect(m, out).not.toBeNull();
    return (m as RegExpExecArray)[1];
  };

  it('needs the batch branch in push.allowBranches, and says how', () => {
    const p = setup();
    const sha = p.merge('A-1');
    p.writeQueue([done('A-1', sha)]);
    const r = p.rs(['pr']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/push\.allowBranches/);
    expect(r.out).toMatch(/ravenseat\/batch-\*/);
  });

  it('makes the local branch, prints the push, and after the push opens one draft pull request', () => {
    const p = setup({ push: { allowBranches: ['ravenseat/batch-*'] } });
    const one = p.merge('A-1');
    const two = p.merge('A-2');
    p.writeQueue([done('A-1', one, { title: 'First thing' }), done('A-2', two, { title: 'Second thing' })]);
    const r = p.rs(['pr']);
    expect(r.code, r.out).toBe(0);
    const branch = branchOf(r.out);
    expect(p.g(['rev-parse', `refs/heads/${branch}`])).toBe(p.g(['rev-parse', 'refs/heads/main']));
    expect(r.out).toContain('`A-1`: `First thing`');
    expect(r.out).toContain('`A-2`: `Second thing`');
    // Not pushed yet: --post stops.
    const early = p.rs(['pr', '--post']);
    expect(early.code).toBe(1);
    expect(early.out).toMatch(/push the branch first/);
    // The main session's push (through the push guard), simulated by its remote ref.
    p.g(['update-ref', `refs/remotes/origin/${branch}`, `refs/heads/${branch}`]);
    expect(p.rs(['pr']).code).toBe(0);
    const post = p.rs(['pr', '--post']);
    expect(post.code, post.out).toBe(0);
    expect(post.out).toMatch(/pull\/7/);
    const creates = p.writes().filter((c) => c[0] === 'pr' && c[1] === 'create');
    expect(creates.length).toBe(1);
    const c = creates[0];
    expect(c).toContain('--draft');
    expect(c[c.indexOf('--head') + 1]).toBe(branch);
    expect(c[c.indexOf('--base') + 1]).toBe('main');
    expect(c[c.indexOf('--body') + 1]).toContain('`A-1`: `First thing`');
  });

  it('an open pull request for the branch is not opened again', () => {
    const p = setup({ push: { allowBranches: ['ravenseat/batch-*'] } });
    const one = p.merge('A-1');
    p.writeQueue([done('A-1', one)]);
    const branch = branchOf(p.rs(['pr']).out);
    p.g(['update-ref', `refs/remotes/origin/${branch}`, `refs/heads/${branch}`]);
    p.setGh({ prs: [{ number: 5, url: 'https://github.com/acme/tool/pull/5' }] });
    const r = p.rs(['pr']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/already open/);
    expect(p.rs(['pr', '--post']).out).toMatch(/already open/);
    expect(p.writes()).toEqual([]);
  });

  // FLOW-SHIP-1. The day is cut from the branch, so a run across midnight UTC compares names only.
  it('--name: a second delivery the same day gets its own branch, and the preview says it contains the first one', () => {
    const p = setup({ push: { allowBranches: ['ravenseat/batch-*'] } });
    const one = p.merge('A-1');
    p.writeQueue([done('A-1', one)]);
    const branchIn = (out: string) => /git push origin (ravenseat\/batch-[\w-]+)/.exec(out)?.[1] ?? out;
    const first = p.rs(['pr', '--name', 'Login-page']);
    expect(first.code, first.out).toBe(0);
    const login = branchIn(first.out);
    expect(login).toMatch(/^ravenseat\/batch-\d{4}-\d{2}-\d{2}-login-page$/);
    expect(first.out).toMatch(/title: Ravenseat batch \d{4}-\d{2}-\d{2}, login page: 1 task\(s\)/);
    expect(first.out).toMatch(/pr --name login-page --post/);
    expect(first.out).not.toMatch(/also contains/);

    p.g(['update-ref', `refs/remotes/origin/${login}`, one]);
    const two = p.merge('A-2');
    p.writeQueue([done('A-1', one), done('A-2', two)]);
    const open = { number: 5, url: 'https://github.com/acme/tool/pull/5', headRefName: login, headRefOid: one };
    p.setGh({ prs: [open] });
    const second = p.rs(['pr', '--name', 'export']);
    expect(second.code, second.out).toBe(0);
    expect(branchIn(second.out)).toMatch(/-export$/);
    expect(p.g(['rev-parse', `refs/heads/${login}`])).toBe(one);
    // A-1's merge and its one commit.
    expect(second.out).toContain(`this branch also contains 2 commit(s) of the open pull request #5 (${login}), so merging this one merges those too`);

    // A pull request whose commits are not here is said too, and so is a gh that fails.
    const away = { ...open, headRefOid: 'c'.repeat(40) };
    p.setGh({ prs: [{ ...away, headRefName: 'ravenseat/batch-2026-01-01-gone' }, { ...away, number: 6, headRefName: 'someone' }] });
    const unsure = p.rs(['pr', '--name', 'export']).out;
    expect(unsure).toMatch(/pull request #5 could not be compared/);
    expect(unsure).toMatch(/not fetched here: the open pull request\(s\) #6/);
    p.setGh({ fail: true });
    expect(p.rs(['pr', '--name', 'export']).out).toMatch(/open pull requests could not be read/);
    expect(p.writes()).toEqual([]);
  });

  it('--name with a wrong or missing value stops with exit 2, and makes no branch', () => {
    const p = setup({ push: { allowBranches: ['ravenseat/batch-*'] } });
    p.writeQueue([done('A-1', p.merge('A-1'))]);
    for (const args of [['--name', 'a/b'], ['--name'], ['--name', '--json']]) {
      const r = p.rs(['pr', ...args]);
      expect([r.code, r.out]).toEqual([2, expect.stringMatching(/letters, digits and "-"/)]);
    }
    expect(p.g(['branch', '--list', 'ravenseat/*'])).toBe('');
    expect(p.ghCalls()).toEqual([]);
  });

  // FLOW-SHIP-1: lib/shipState.js deliveryNow on real git, and the board's /api/task with it (the rules: shipState.test.ts).
  it('how far a task has come: on GitHub and CI passed only with the commit that proves it, and the board says the same', async () => {
    const p = setup();
    const one = p.merge('A-1');
    p.pushed();
    const two = p.merge('A-2');
    const tasks = [done('A-1', one), done('A-2', two), done('A-3', two, { status: 'running' })];
    p.writeQueue(tasks);
    const row = { event: 'ciWatch', sha: one, verdict: 'green', time: new Date().toISOString() };
    const timeLog = path.join(p.folder, 'ci-times.jsonl');
    fs.writeFileSync(timeLog, `not json "ciWatch"\n${JSON.stringify(row)}\n`);
    const where = { folder: p.folder, root: p.repo, base: 'main', remote: 'origin' };
    const says = (i: number, over: object = {}) => SHIP.deliveryNow(tasks[i], { ...where, timeLog, ...over });
    const short = (sha: string) => sha.slice(0, 7);
    const pushed = `merged here (${short(one)}), on GitHub (in origin/main as last fetched), CI passed (run on ${short(one)}), published: not known`;
    const local = `merged here (${short(two)}), not on GitHub yet (origin/main as last fetched), CI not known, published: not known`;
    expect([says(0), says(1), says(2)]).toEqual([pushed, local, null]);
    expect(says(0, { timeLog: path.join(p.folder, 'none.jsonl') })).toMatch(/, CI not known, /);
    expect(p.rs(['info', 'A-2']).out).toContain(`delivery: ${local}`);

    const { taskRoutes } = await import('../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs');
    const answers: { delivery: string | null }[] = [];
    const routes = taskRoutes({
      FILE: path.join(p.folder, 'queue.json'), FOLDER: p.folder, GIT_ROOT: p.repo, BASE: 'main', REMOTE: 'origin',
      timeLogRows: () => ({ events: [row] }), json: (_r: unknown, _c: number, body: { delivery: string | null }) => answers.push(body),
      branchFor: () => 'queue/A', branchInfo: () => ({}), historyFor: () => null, missionFor: () => null,
    } as never) as unknown as { getTask: (...x: unknown[]) => void };
    for (const t of tasks) routes.getTask({}, {}, new URL(`http://x/api/task?id=${t.id}`));
    expect(answers.map((x) => x.delivery)).toEqual([pushed, local, null]);

    // The remote base has the same work in another commit (a squash merge or a rebase on GitHub), or was never fetched.
    p.g(['update-ref', 'refs/remotes/origin/main', p.g(['commit-tree', `${two}^{tree}`, '-m', 'squashed'])]);
    expect(says(0)).toMatch(/^merged here \([0-9a-f]{7}\), GitHub not known, /);
    p.g(['update-ref', '-d', 'refs/remotes/origin/main']);
    expect(says(0)).toMatch(/^merged here \([0-9a-f]{7}\), GitHub not known, /);
  });
});

describe('GH-5: release notes', () => {
  it('drafts the notes since the last tag, grouped, with no gh call; --save writes them under the data folder', () => {
    const p = setup();
    const a = p.merge('A-1');
    const b = p.merge('A-2');
    p.writeQueue([done('A-1', a, { labels: ['feature'], title: 'A new view' }), done('A-2', b, { fixes: ['A-1'], title: 'The view shows dates' })]);
    const r = p.rs(['release-notes']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/since v1\.0\.0/);
    expect(r.out).toMatch(/### Added\n- \*\*A new view\*\* \(A-1\)/);
    expect(r.out).toMatch(/### Fixed\n- \*\*The view shows dates\*\* \(A-2\)/);
    expect(p.ghCalls()).toEqual([]);
    const s = p.rs(['release-notes', 'v1.0.0', '--save']);
    expect(s.code).toBe(0);
    const dir = path.join(p.folder, 'release-notes');
    const files = fs.readdirSync(dir);
    expect(files.length).toBe(1);
    expect(fs.readFileSync(path.join(dir, files[0]), 'utf8')).toMatch(/### Added/);
  });

  it('an unknown tag stops', () => {
    const p = setup();
    expect(p.rs(['release-notes', 'v9.9.9']).code).toBe(1);
  });

  it('--github needs pushed work and a tag name, previews, and --post makes a DRAFT release', () => {
    const p = setup();
    const a = p.merge('A-1');
    p.writeQueue([done('A-1', a, { labels: ['feature'] })]);
    expect(p.rs(['release-notes', '--github']).out).toMatch(/--tag/);
    const unpushed = p.rs(['release-notes', '--github', '--tag', 'v1.1.0']);
    expect(unpushed.code).toBe(1);
    expect(unpushed.out).toMatch(/push/);
    p.pushed();
    const prev = p.rs(['release-notes', '--github', '--tag', 'v1.1.0']);
    expect(prev.code, prev.out).toBe(0);
    expect(prev.out).toMatch(/GITHUB WRITE PREVIEW/);
    expect(p.writes()).toEqual([]);
    const post = p.rs(['release-notes', '--github', '--tag', 'v1.1.0', '--post']);
    expect(post.code, post.out).toBe(0);
    const w = p.writes();
    expect(w.length).toBe(1);
    expect(w[0].slice(0, 3)).toEqual(['release', 'create', 'v1.1.0']);
    expect(w[0]).toContain('--draft');
    expect(w[0]).not.toContain('--latest');
    expect(w[0][w[0].indexOf('--target') + 1]).toBe(a);
  });
});

// GH-POST-SPLIT-1 (ASK-OFF security review 11.12): the push guard asks for a post only when the shell line Claude Code
// ran holds a literal --post, so a --post built at run time (`a=--po; ravenseat pr ${a}st`) got no dialog and posted
// with no TTY. ghWrite now reads that line from the process tree (QUEUE_POST_PROCESSES: a list file, honoured only
// with QUEUE_GH, tests) and refuses a --post it does not hold. The words are built at run time.
describe('GH-POST-SPLIT-1: --post must be literal in the command line Claude Code ran', () => {
  // The process-list folders are removed after the block (TEST-HYGIENE-BUGS-1: 9 were left per run), and carry the
  // rs- prefix the temp sweep knows (redteam/project.ts SWEEP_NAME) if a killed run leaves one.
  const postSplitDirs: string[] = [];
  afterAll(() => {
    for (const d of postSplitDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const R = 'raven' + 'seat';
  const P = '--po' + 'st';
  const CLAUDE = { pid: 4242, ppid: 1, name: 'claude.exe', cmd: 'claude --continue' };
  /** setup() with the process list (the CLI's parent is this process) and CLAUDECODE as given. */
  type Proc = { pid: number; ppid: number; name: string; cmd: string };
  const withTree = (shell: { name: string; cmd: string } | Proc[] | null, { claudeCode = '1' as string | null, config = {} as Record<string, unknown> } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs-gh-post-split-'));
    postSplitDirs.push(dir);
    const file = path.join(dir, 'processes.json');
    const list = Array.isArray(shell)
      ? shell
      : shell
        ? [{ pid: process.pid, ppid: CLAUDE.pid, ...shell }, CLAUDE]
        : [{ pid: process.pid, ppid: 1, name: 'node', cmd: 'node vitest' }];
    fs.writeFileSync(file, JSON.stringify(list));
    const before = { list: process.env.QUEUE_POST_PROCESSES, cc: process.env.CLAUDECODE };
    process.env.QUEUE_POST_PROCESSES = file;
    if (claudeCode == null) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = claudeCode;
    try {
      const p = setup({ issues: { onPush: 'comment' }, ...config });
      const sha = p.merge('A-1');
      p.pushed();
      p.writeQueue([done('A-1', sha, { issue: { repo: 'acme/tool', number: 12 } })]);
      expect(p.rs(['issues', 'report']).code).toBe(0);
      return p;
    } finally {
      for (const [k, v] of [['QUEUE_POST_PROCESSES', before.list], ['CLAUDECODE', before.cc]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
  const bash = (line: string) => ({ name: 'bash.exe', cmd: `"C:\\Program Files\\Git\\bin\\bash.exe" -c "source /c/x.sh && eval '${line}' < /dev/null"` });

  it('a --post built from split tokens is refused: no gh write', () => {
    const p = withTree(bash(`a=--po; ${R} issues report \${a}st`));
    const r = p.rs(['issues', 'report', P]);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/not written as one literal word/);
    expect(r.out).toMatch(/Nothing posted/);
    expect(p.writes()).toEqual([]);
  });

  it('a literal --post in the line posts (the push guard asked for it)', () => {
    const p = withTree(bash(`${R} issues report ${P}`));
    const r = p.rs(['issues', 'report', P]);
    expect(r.code, r.out).toBe(0);
    expect(p.writes().length).toBe(1);
  });

  it('a shell copy named claude below the tool line does not count: the outermost Claude Code process does', () => {
    const p = withTree([
      { pid: process.pid, ppid: 5150, name: 'claude.exe', cmd: `./claude.exe -c "${R} issues report ${P}"` },
      { pid: 5150, ppid: CLAUDE.pid, ...bash(`cp /usr/bin/bash.exe claude.exe; a=--po; ./claude.exe -c "${R} issues report \${a}st"`) },
      CLAUDE,
    ]);
    const r = p.rs(['issues', 'report', P]);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/not written as one literal word/);
    expect(p.writes()).toEqual([]);
  });

  it('a line that cannot be seen (the PowerShell tool runs its script from an env value) is refused', () => {
    const p = withTree({
      name: 'powershell.exe',
      cmd: 'powershell.exe -NoProfile -NonInteractive -Command "$__claudeCodeScript = $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT; Invoke-Expression -Command $__claudeCodeScript"',
    });
    const r = p.rs(['issues', 'report', P]);
    expect(r.code, r.out).toBe(1);
    expect(p.writes()).toEqual([]);
  });

  it('run by Claude Code (CLAUDECODE=1) with no Claude Code process to read is refused', () => {
    const p = withTree(null);
    const r = p.rs(['issues', 'report', P]);
    expect(r.code, r.out).toBe(1);
    expect(p.writes()).toEqual([]);
  });

  // Review r1 M1: `a=--po; (sleep 1; CLAUDECODE= ravenseat pr ${a}st) >/dev/null 2>&1 &` orphans the call: no TTY, no
  // Claude Code process above it, CLAUDECODE empty. Both are the caller's to set, so that is no proof of "not Claude".
  it('an orphaned call (no TTY, no Claude Code process, CLAUDECODE empty) is refused', () => {
    for (const claudeCode of [null, '']) {
      const p = withTree(null, { claudeCode });
      const r = p.rs(['issues', 'report', P]);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(/no Claude Code process was found/);
      expect(r.out).toMatch(/Nothing posted/);
      expect(p.writes()).toEqual([]);
    }
  });

  it('a script or CI posts with no terminal and no Claude Code only with approvals.postOutsideClaude true', () => {
    const p = withTree(null, { claudeCode: null, config: { approvals: { postOutsideClaude: true } } });
    const r = p.rs(['issues', 'report', P]);
    expect(r.code, r.out).toBe(0);
    expect(p.writes().length).toBe(1);
    const off = withTree(null, { claudeCode: null, config: { approvals: { postOutsideClaude: 'yes' } } });
    expect(off.rs(['issues', 'report', P]).code).toBe(1);
    expect(off.writes()).toEqual([]);
  });
});

// The rules are in lib/__tests__/hostOwner.test.ts (postRefusal) and the hooks' own files: here, that the real command follows them.
describe("CLIENT-GH-POST-1: a session Codex or Antigravity leads posts with the owner's yes in its chat", () => {
  const P = '--po' + 'st';
  const command = ['issues', 'report', P];
  const text = `raven${'seat'} ${command.join(' ')}`;
  const QUESTION = `May I run \`${text}\`?`;
  const slash = (f: string) => f.split(path.sep).join('/');
  const CLIENTS = {
    codex: {
      program: 'codex.exe',
      env: { CODEX_THREAD_ID: CX.THREAD },
      chat: (home: string, said: string, at: number) => CX.writeSession(home, [CX.asks(QUESTION, at), ...CX.says(said, { at: at + 1 }), CX.runs(text, at + 2)]),
    },
    antigravity: {
      program: 'agy.exe',
      env: { ANTIGRAVITY_CONVERSATION_ID: AG.CONV, ANTIGRAVITY_ROOT_CONVERSATION_ID: AG.CONV },
      chat: (home: string, said: string, at: number) => AG.writeTranscript(home, [AG.asks(QUESTION, at), AG.says(said, { at: at + 1 }), AG.runs(text, at + 2)]),
    },
  };
  /** A project with one issue to report, in a session of the client: `post` runs the command below a shell with that line. */
  const project = (client: keyof typeof CLIENTS, said = 'yes', { hook = true, config = {} } = {}) => {
    const { program, env, chat } = CLIENTS[client];
    const p = setup({ issues: { onPush: 'comment' }, ...config });
    const sha = p.merge('A-1');
    p.pushed();
    /** The preview, of the task with this title. */
    const preview = (title = 'Task A-1') => {
      p.writeQueue([done('A-1', sha, { title, issue: { repo: 'acme/tool', number: 12 } })]);
      expect(p.rs(['issues', 'report']).code).toBe(0);
    };
    preview();
    const home = path.join(p.folder, 'home');
    const transcript = chat(home, said, Date.now());
    // What the client's hook does before the call runs.
    if (hook) HO.saidYes(text, { transcript, folder: p.folder, use: true });
    const own = path.join(p.folder, 'home.cjs');
    fs.writeFileSync(own, `const os = require('node:os'); const info = os.userInfo; os.userInfo = (...a) => ({ ...info(...a), homedir: ${JSON.stringify(home)} });\n`);
    const file = path.join(p.folder, 'processes.json');
    const post = (ran: string, list = true) => {
      const rows = [
        { pid: process.pid, ppid: 4242, name: 'powershell.exe', cmd: `powershell.exe -NoProfile -Command "${ran}"` },
        { pid: 4242, ppid: 4243, name: program, cmd: program },
        { pid: 4243, ppid: 1, name: 'WindowsTerminal.exe', cmd: 'wt' },
      ];
      fs.writeFileSync(file, list ? JSON.stringify(rows) : 'not a list');
      const more = { ...env, QUEUE_POST_PROCESSES: file, TEST_PROGRAMS_ABOVE: `powershell.exe,${program},WindowsTerminal.exe`, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${slash(own)}"`.trim() };
      return p.rs(command, { more });
    };
    return { ...p, post, preview };
  };

  // e2e-ok: only the real command shows that the chat file, the hook's mark, the process list, the saved preview and gh fit together
  it.each(['codex', 'antigravity'] as const)('%s: the post goes out once; a word built in the line, and a list nobody can read, post nothing', (client) => {
    const p = project(client);
    for (const [r, why] of [[p.post('a=--po; x ${a}st'), /one literal word/], [p.post(text, false), /process tree could not be read/]] as const) {
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(why);
      expect(r.out).toMatch(/own terminal.*Nothing posted/s);
      expect(p.writes()).toEqual([]);
      // Where the programs are hidden, neither a new yes nor another way to write the line helps.
      if (String(why).includes('tree')) expect(r.out).not.toMatch(/dialog|tool line|ask one question/);
    }
    p.preview(); // the same preview again keeps the yes
    const r = p.post(text);
    expect(r.code, r.out).toBe(0);
    expect(p.writes().length).toBe(1);
    const again = p.post(text);
    expect(again.code, again.out).toBe(1);
    expect(p.writes().length).toBe(1);
  });

  // e2e-ok: that nothing reaches gh, and that the command hands the time of its own saved preview on, shows only in the command
  it('without the yes, with one no hook has checked, with a preview that changed after it, or with the recorded host hidden, nothing is posted', () => {
    const changed = project('codex');
    changed.preview('Another title');
    // approvals.postOutsideClaude is for a script with no client: it opens nothing while Codex is the host.
    const hidden = project('codex', 'yes', { config: { approvals: { postOutsideClaude: true } } });
    fs.writeFileSync(path.join(hidden.folder, 'orchestrator.json'), JSON.stringify({ host: 'codex' }));
    for (const [p, why] of [
      [hidden, /recorded host is "codex".*cannot be checked here.*own terminal.*Nothing posted/s],
      [project('codex', 'no'), /is the owner's to say.*own terminal/s],
      [project('antigravity', 'yes', { hook: false }), /is the owner's to say.*own terminal/s],
      [changed, /first previewed after your newest line.*Nothing posted/s],
    ] as const) {
      const r = p.post(text, p !== hidden);
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(why);
      expect(p.writes()).toEqual([]);
    }
  });
});

describe('dp1 r1 #10: the checks on a pushed tip read the push proof, as push-check does', () => {
  it('a tip proven by a delta run is said as a delta proof, not "not run"', () => {
    const gates = { quick: ['node q.mjs'], full: ['node f.mjs'] };
    const p = setup({ issues: { onPush: 'comment' }, gates });
    const A = p.merge('A-1');
    fs.mkdirSync(path.join(p.repo, 'src', '__tests__'), { recursive: true });
    fs.writeFileSync(path.join(p.repo, 'src', '__tests__', 'a.test.ts'), 'x\n');
    p.g(['add', '--', 'src/__tests__/a.test.ts']);
    p.g(['commit', '-q', '-m', 'test: a']);
    const T = p.g(['rev-parse', 'HEAD']);
    p.pushed();
    const S = GE.setupHash(gates);
    const file = GE.storeFile(p.folder);
    GE.append(file, GE.entry({ kind: 'full', sha: A, clean: true, exit: 0, gates: gates.full, setupHash: S }));
    GE.append(file, GE.entry({ kind: 'delta', sha: T, base: A, clean: true, cleanAfter: true, exit: 0, gates: gates.quick, testsSeen: 3, ranFiles: ['src/__tests__/a.test.ts'], setupHash: S }));
    p.writeQueue([done('A-1', A, { issue: { repo: 'acme/tool', number: 12 } })]);
    const r = p.rs(['issues', 'report']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`full gate by delta proof: full GREEN at ${A.slice(0, 7)}, only tests/docs since (delta GREEN at ${T.slice(0, 7)}, 3 tests)`);
    expect(r.out).not.toContain('full gate not run on this commit');
  });
});
