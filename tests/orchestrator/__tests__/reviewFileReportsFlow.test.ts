// =============================================================
// reviewFileReportsFlow.test.ts: a reviewer run by hand in another client answers in a file (CLW-3), through the real
// CLI. receive writes the review folder (<scratch>/rev-<id>, review_package); the file review-<type>-<client>.md there,
// with the binding line of the reviewer's prompt copied in, feeds the merge gate and the review items as a transcript
// report does. The rules themselves are unit tested in lib/__tests__/reviewFileReports.test.ts.
// Runs queue.mjs against a temporary queue and repo, as reviewItemsFlow.test.ts. Never the main repo or queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyRepoWithWorktree } from './fixtures/gitTemplate';

type Task = Record<string, unknown> & { id: string; status: string; review_package?: string; review_items?: { key: string }[] };

const ROOT = path.resolve(__dirname, '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const RES = 'RESULT status=DONE branch=queue/A commits=1 migr=- gates=OK probe=- ownerQuestions=0 edge=-';

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/** A temporary project with class D task A delivered on queue/A, received once. */
function received() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-review-files-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(path.join(scratch, 'A'), { recursive: true });
  copyRepoWithWorktree(repo, path.join(folder, 'wt-A'), {
    branch: 'develop',
    files: { 'src/routes.ts': 'export const routes = [];\n' },
    message: 'start',
    extraBranch: { name: 'queue/A', files: { 'lib/A.ts': 'export const a = 1;\n' }, message: 'feat: A' },
  });
  const task = {
    id: 'A', title: 'Task A', domain: 'dom-A', class: 'D', status: 'running', mission: 'The mission for A.', value: 5,
    content_min: 60, depends_on: [], waiting_on: [], owned_files: ['lib/A.ts'], started: '2026-01-01T00:00:00.000Z',
    branch: 'queue/A', migr_block: null, scratchpad: scratch,
  };
  fs.writeFileSync(path.join(folder, 'queue.json'), JSON.stringify({ created: task.started, limits: {}, next_migr: 3600, resolved: [], tasks: [task] }));
  const configFile = path.join(folder, 'queue.config.json');
  // The old stop on a missing report (SEC-EASE-2 made it a warning), so an uncounted file report shows as a stop.
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop', review: { missingStop: true } }));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const runner = path.join(folder, 'runner.mjs');
  fs.writeFileSync(
    runner,
    [
      "import { spawnSync } from 'node:child_process';",
      'export default (x) => {',
      "  if (x.step === 'merge') spawnSync('git', ['-C', process.env.QUEUE_GIT, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'merge', '--no-ff', '--no-edit', x.args[1]], { encoding: 'utf8' });",
      "  if (x.step === 'done') { const r = spawnSync(x.cmd, x.args, { encoding: 'utf8', env: process.env }); return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }; }",
      "  return { code: 0, out: '' };",
      '};',
      '',
    ].join('\n'),
  );
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'), QUEUE_MERGE_RUNNING: runner,
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const find = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).tasks as Task[]).find((x) => x.id === 'A') as Task;
  const f = path.join(scratch, 'A', 'track-result.md');
  fs.writeFileSync(f, `${RES}\n\n# Report A\n`);
  const later = Date.now() / 1000 + 60;
  fs.utimesSync(f, later, later);
  const rec = run(['receive', 'A']);
  expect(rec.code, rec.all).toBe(0);
  const pkg = String(find().review_package);
  const binding = fs.readFileSync(path.join(pkg, 'reviewer-reviewer.md'), 'utf8').match(/Review binding: commit [0-9a-f]{40}, review round \d+/)?.[0] ?? '';
  expect(binding).not.toBe('');
  /** The hand-run reviewer's answer, written after the receive (mtime a minute ahead). */
  const answer = (name: string, text: string) => {
    const file = path.join(pkg, name);
    fs.writeFileSync(file, text);
    const t = Date.now() / 1000 + 120;
    fs.utimesSync(file, t, t);
  };
  return { run, find, answer, binding, tip: () => execFileSync('git', ['-C', repo, ...ID, 'rev-parse', 'develop'], { encoding: 'utf8' }).trim() };
}

describe('reviewer FINDINGS from a file feed the merge gate (CLW-3)', () => {
  it('a bound HIGH in review-reviewer-codex.md stops the merge and becomes an item; an unbound one is not counted', () => {
    const p = received();
    p.answer('review-reviewer-codex.md', 'FINDINGS H=0 M=0 L=0');
    const unbound = p.run(['merge', 'A', '--without-fill']);
    expect(unbound.code).not.toBe(0);
    expect(unbound.all).toMatch(/reviewer answered in review-reviewer-codex\.md with no review binding line/);
    p.answer('review-reviewer-codex.md', `${p.binding}\n\nFINDINGS H=1 M=0 L=0\nFINDING H1 H fix-round access-control @ lib/A.ts:1 | no check`);
    const tip = p.tip();
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code).not.toBe(0);
    expect(m.all).toMatch(/HIGH finding\(s\) in the newest review: reviewer H=1/);
    expect(p.tip()).toBe(tip);
    expect((p.find().review_items ?? []).map((x) => x.key)).toContain('reviewer#1:H1');
  });

  it('a bound clean report in the file passes the gate, and a file of a client the host runs as an agent is ignored', () => {
    const p = received();
    p.answer('review-reviewer-claude.md', `${p.binding}\n\nFINDINGS H=0 M=0 L=0`);
    expect(p.run(['merge', 'A', '--without-fill']).all).toMatch(/no FINDINGS report after the last receive from reviewer/);
    p.answer('review-reviewer-antigravity.md', `${p.binding}\n\nFINDINGS H=0 M=0 L=0`);
    const m = p.run(['merge', 'A', '--without-fill']);
    expect(m.code, m.all).toBe(0);
    expect(m.all).not.toMatch(/no FINDINGS report/);
    expect(p.find().status).toBe('done');
  });
});
