// =============================================================
// reviewItemShortFlow.test.ts: the short code in a commit message (L1: ...) with real git and the real command
// (REVIEW-CLOSE-SHORT-1): --round with the tip closes what an earlier commit fixed, and a green delta review closes the
// LOW a commit names. The rules themselves are unit tested in lib/__tests__/reviewItems.test.ts.
// =============================================================
import { afterAll, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepoWithWorktree } from './fixtures/gitTemplate';
/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const RI = require('../../../plugin/scripts/orchestrator/lib/reviewItems.js');

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

type Item = { key: string; status: string; disposition: { ref: string } | null };

/** Task A on queue/A with a reviewed commit, then two fix commits: the first names L1, the tip names M1. */
function project(over: (tip: string) => object = () => ({})) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-short-code-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const worktree = path.join(folder, 'wt-A');
  copyRepoWithWorktree(repo, worktree, {
    branch: 'develop',
    files: { 'src/routes.ts': 'export const routes = [];\n' },
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  const g = (...args: string[]) => execFileSync('git', ['-C', worktree, ...ID, ...args], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const reviewed = g('rev-parse', 'HEAD');
  const commit = (text: string, message: string) => {
    fs.writeFileSync(path.join(worktree, 'lib', 'A.ts'), text);
    g('commit', '-q', '-m', message, '--', 'lib/A.ts');
    return g('rev-parse', 'HEAD');
  };
  const first = commit('export const a = 2;\n', 'fix(A): fix round 1\n\nL1: a is two');
  const tip = commit('export const a = 3;\n', 'fix(A): the rest\n\nM1: a is three');
  const item = (code: string) => ({
    key: `reviewer#1:${code}`, code, severity: code[0], mark: 'defer', class: 'other', file: 'lib/A.ts', line: 1, text: 'about a',
    status: 'open', disposition: null, reviewer: 'reviewer', round: 1, sha: reviewed,
  });
  const task = {
    id: 'A', title: 'Task A', domain: 'd', class: 'D', status: 'review', mission: 'm', value: 5, content_min: 60, depends_on: [], waiting_on: [],
    owned_files: ['lib/A.ts'], started: '2026-01-01T00:00:00.000Z', branch: 'queue/A', migr_block: null, scratchpad: folder,
    review_items: [item('L1'), item('M1'), item('L2')], ...over(tip),
  };
  const queueFile = path.join(folder, 'queue.json');
  fs.writeFileSync(queueFile, JSON.stringify({ created: task.started, limits: {}, next_migr: 1, resolved: [], tasks: [task] }));
  fs.writeFileSync(path.join(folder, 'queue.config.json'), JSON.stringify({ baseBranch: 'develop' }));
  const env = {
    ...cleanGitEnv(), QUEUE_FOLDER: folder, QUEUE_CONFIG: path.join(folder, 'queue.config.json'), QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, ...args], { encoding: 'utf8', env, cwd: folder, windowsHide: true });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const closed = () =>
    Object.fromEntries((JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks[0].review_items as Item[]).filter((x) => x.status === 'closed').map((x) => [x.key, x.disposition?.ref]));
  return { folder, first, tip, run, closed };
}

it('--round 1 with the tip sha closes a finding an earlier commit of the fix round names, each with its own commit', () => {
  const p = project();
  const r = p.run('review-item', 'A', '--round', '1', '--commit', p.tip);
  expect(r.code, r.all).toBe(0);
  expect(p.closed(), r.all).toEqual({ 'reviewer#1:L1': p.first, 'reviewer#1:M1': p.tip });
  expect(r.all).toMatch(/not closed: reviewer#1:L2 .*not named in the commit message/);
  expect(r.all).toContain(`2 of 3 open item(s) of round 1 closed with ${p.tip.slice(0, 12)} and the commits before it.`);
});

it.each([
  ['closes the LOW a commit of the fix round names, and leaves the one no commit names', '', ['reviewer#1:L1', 'reviewer#1:M1']],
  ['leaves the LOW a commit names when the review says it is not fixed', 'Checked reviewer#1:L1 not fixed: still two\n', ['reviewer#1:M1']],
])('a green delta review %s', (_name, said, keys) => {
  const p = project((tip) => ({
    review_sha: tip, review_at: '2026-01-01T02:00:00.000Z', review_reviewers: ['reviewer'], resumed: [{ reason: 'fix', time: '2026-01-01T01:00:00.000Z' }],
  }));
  const time = '2026-01-01T03:00:00.000Z';
  fs.writeFileSync(
    path.join(p.folder, 'times.jsonl'),
    `${JSON.stringify({ time, wave: 'queue', track: 'A', event: 'done', agent_id: 'r2', agent_type: 'reviewer', tokens: { input: 1, output: 1 }, model: 'claude-opus-5-5' })}\n`,
  );
  const dir = path.join(p.folder, 'transcripts', 'sess-1', 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  const mission = RI.reviewerMessage(path.join(p.folder, 'rev-A', 'reviewer-reviewer.md'), RI.bindingLine({ sha: p.tip, round: 2 }));
  fs.writeFileSync(
    path.join(dir, 'agent-r2.jsonl'),
    `${JSON.stringify({ type: 'user', message: { content: mission } })}\n${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `${said}FINDINGS H=0 M=0 L=0` }] } })}\n`,
  );
  const r = p.run('review-item', 'A');
  expect(r.code, r.all).toBe(0);
  expect(Object.keys(p.closed()), r.all).toEqual(keys);
  if (!said) expect(p.closed()).toEqual({ 'reviewer#1:L1': p.first, 'reviewer#1:M1': p.tip });
});
