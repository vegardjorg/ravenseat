/* e2e-ok: who runs draft-result is read from the real worktree the command runs in (DRAFT-OWN-1); the path rule is in draftResult.test.ts */
// =============================================================
// draftResult.e2e.test.ts: `ravenseat draft-result` from a track's worktree writes only that track's own result.
//
// Locks: (1) from the worktree of W: another task's id, an --out outside W's own folder and a GIT_DIR that names the main
// checkout are refused, and a linked worktree on no task's branch is refused with one line, all with nothing written;
// (2) W's own result works in the default folder and in its fix round folder, and the main checkout and a hand run (pick)
// have no limit. Runs queue.mjs against a temporary queue and git repo.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanGitEnv, copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');

let base = '';
let repo = '';
let data = '';
let scratch = '';
let judgement = '';
beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'draft-own-')));
  repo = path.join(base, 'repo');
  data = path.join(base, 'data');
  scratch = path.join(base, 'scratch');
  judgement = path.join(base, 'judgement.json');
  copyRepo(repo);
  for (const id of ['W', 'V', 'P']) git('worktree', 'add', '-q', '-b', `queue/${id}`, path.join(base, `wt-${id}`));
  git('worktree', 'add', '-q', '-b', 'other', path.join(base, 'wt-other'));
  git('worktree', 'add', '-q', '--detach', path.join(base, 'wt-detached'));
  const task = (id: string, status: string) => ({ id, title: `Task ${id}`, mission: 'Change one line.', class: 'K', domain: id.toLowerCase(), project: 'example', status });
  seedQueue(data, {
    tasks: [task('W', 'running'), task('V', 'running'), task('P', 'picked')],
    after: (queue) => {
      for (const t of queue.tasks) t.scratchpad = scratch;
      queue.tasks.find((t: { id: string }) => t.id === 'P').picked_by = 'someone';
    },
  });
  fs.writeFileSync(path.join(data, 'queue.config.json'), JSON.stringify({ baseBranch: 'main' }));
  fs.writeFileSync(judgement, JSON.stringify({ status: 'PARTIAL', summary: 'the new text' }));
  put(prompt(), 'the prompt of V\n');
  put(result('V'), 'the result of V\n');
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env: cleanGitEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file: string) => fs.readFileSync(file, 'utf8');
const prompt = () => path.join(scratch, 'prompt-V.md');
const result = (folder: string) => path.join(scratch, folder, 'track-result.md');
/** draft-result with a judgement file, run in `where` (a folder under base). */
const draft = (where: string, args: string[], set: Record<string, string> = {}) =>
  runNode(QUEUE, ['draft-result', ...args, '--judgement', judgement], {
    cwd: path.join(base, where),
    env: cleanEnvNoGit({ QUEUE_ROOT: repo, QUEUE_FOLDER: data, QUEUE_CONFIG: path.join(data, 'queue.config.json'), QUEUE_GIT: repo, QUEUE_TIME_LOG: path.join(data, 'times.jsonl'), TEMP: base, TMP: base, TMPDIR: base, ...set }),
  });

describe('draft-result writes only the result of the task whose worktree it runs in', { timeout: 180_000 }, () => {
  it('refuses another task, an --out outside the own folder, and a linked worktree with no known task', () => {
    const cases: [string, string[], RegExp, Record<string, string>?][] = [
      ['wt-W', ['V'], /belongs to W.*draft-result W/],
      ['wt-W', ['V'], /belongs to W/, { GIT_DIR: path.join(repo, '.git') }],
      ['wt-W', ['W', '--out', prompt()], /outside the work folder of W/],
      ['wt-W', ['W', '--out', result('V')], /outside the work folder of W/],
      ['wt-other', ['V'], /on no queue task's branch.*git switch/],
      ['wt-detached', ['W'], /on no queue task's branch.*git switch/],
    ];
    for (const [where, args, says, set] of cases) {
      const r = draft(where, args, set);
      const name = `${where} ${args.join(' ')}: ${r.out}`;
      expect.soft(r.code, name).toBe(1);
      expect.soft(r.stderr.trim(), name).toMatch(says);
      expect.soft(r.stderr.trim().split('\n'), name).toHaveLength(1);
      expect.soft(read(prompt()), name).toBe('the prompt of V\n');
      expect.soft(read(result('V')), name).toBe('the result of V\n');
      expect.soft(fs.existsSync(result('W')), name).toBe(false);
      put(prompt(), 'the prompt of V\n');
      put(result('V'), 'the result of V\n');
      fs.rmSync(path.join(scratch, 'W'), { recursive: true, force: true });
    }
  });

  it('writes the own result in the default and the fix round folder; the main checkout and a hand run have no limit', () => {
    const wrote = (where: string, args: string[], file: string) => {
      const r = draft(where, args);
      expect(r.code, r.out).toBe(0);
      expect(read(file)).toContain('the new text');
    };
    wrote('wt-W', ['W'], result('W'));
    wrote('wt-W', ['W', '--out', path.join(scratch, 'W', 'again.md')], path.join(scratch, 'W', 'again.md'));
    fs.mkdirSync(path.join(scratch, 'W-r1'));
    wrote('wt-W', ['W-r1', '--scratchpad', scratch], result('W-r1'));
    const elsewhere = path.join(base, 'elsewhere');
    wrote('repo', ['V'], result('V'));
    wrote('repo', ['V', '--out', path.join(elsewhere, 'main.md')], path.join(elsewhere, 'main.md'));
    wrote('wt-P', ['P', '--out', path.join(elsewhere, 'hand.md')], path.join(elsewhere, 'hand.md'));
  });
});
