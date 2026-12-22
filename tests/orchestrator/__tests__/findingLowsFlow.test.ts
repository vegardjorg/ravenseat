// =============================================================
// findingLowsFlow.test.ts: `ravenseat finding lows` and `finding outcome` through the real CLI (cli/finding.mjs).
//
// Locks: lows lists a Low whose rest task is done as unknown; outcome refuses a commit that is not on the base branch, an
// unknown task, a row that is no deferred Low and a track worktree, and writes nothing then; a recorded outcome leaves
// the default list and stays in --all. Runs queue.mjs against a temporary queue and git repo, never the real queue.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

function setup() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lows-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(repo);
  const g = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'develop');
  g('commit', '-q', '--allow-empty', '-m', 'start');
  const onBase = g('rev-parse', 'HEAD');
  g('checkout', '-q', '-b', 'queue/A-1');
  g('commit', '-q', '--allow-empty', '-m', 'not merged');
  const offBase = g('rev-parse', 'HEAD');
  const task = {
    id: 'app-RV1', title: 'Rest', domain: 'dom-a', class: 'K', mission: 'The mission.', value: 6, content_min: 30,
    status: 'done', depends_on: [], waiting_on: [], owned_files: [],
  };
  fs.writeFileSync(
    path.join(folder, 'queue.json'),
    JSON.stringify({ created: '2026-01-01T00:00:00.000Z', limits: {}, next_migr: 3600, resolved: [], tasks: [task] }),
  );
  const row = (n: number, severity: string) => ({
    id: `F-${n}`, time: '2026-12-20T10:00:00Z', class: 'data-loss', where: { files: ['src/a.js'], line: 3, area: 'src' },
    caught_by: 'review:reviewer', severity, task: 'T-1', item: `reviewer#1:${severity}${n}`, excerpt: 'an edit is lost',
    disposition: { kind: 'batch', ref: 'app-RV1' }, fixed_by: null,
  });
  const log = path.join(folder, 'findings.jsonl');
  fs.writeFileSync(log, `${JSON.stringify(row(1, 'L'))}\n${JSON.stringify(row(2, 'M'))}\n`);
  const config = path.join(folder, 'queue.config.json');
  fs.writeFileSync(config, JSON.stringify({ baseBranch: 'develop' }));
  const env = {
    ...process.env, QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const runIn = (cwd: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [QUEUE, 'finding', ...args], { encoding: 'utf8', env, cwd });
    return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  return { run: (...args: string[]) => runIn(folder, ...args), runIn, repo, log, onBase, offBase };
}

describe('finding lows and finding outcome', () => {
  it('lists an unknown Low of a done rest task, refuses weak evidence, and records a real one', () => {
    const p = setup();
    const lows = (...args: string[]) => {
      const r = p.run('lows', '--json', ...args);
      expect(r.code, r.out).toBe(0);
      return JSON.parse(r.out);
    };
    expect(lows()).toMatchObject({
      deferred: 1,
      unknown: 1,
      groups: [{ file: 'src/a.js', score: 5, rows: [{ id: 'F-1', state: 'finished', held_by: 'app-RV1', outcome: 'unknown' }] }],
    });
    const before = fs.readFileSync(p.log, 'utf8');
    const refused: [RegExp, string[]][] = [
      [/not a commit on develop/, ['F-1', 'fixed', '--evidence', p.offBase]],
      [/evidence of fixed/, ['F-1', 'fixed', '--evidence', 'the last pack']],
      [/unknown task NOPE-1/, ['F-1', 'covered', '--evidence', 'NOPE-1']],
      [/not a deferred Low/, ['F-2', 'left', '--evidence', 'x']],
      [/Unknown finding F-9/, ['F-9', 'left', '--evidence', 'x']],
      [/Use: /, ['F-1', 'left']],
    ];
    for (const [why, args] of refused) {
      const r = p.run('outcome', ...args);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(why);
    }
    const track = p.runIn(p.repo, 'outcome', 'F-1', 'left', '--evidence', 'x');
    expect(track.code).not.toBe(0);
    expect(track.out).toMatch(/inside a track worktree/);
    expect(fs.readFileSync(p.log, 'utf8')).toBe(before);

    const ok = p.run('outcome', 'F-1', 'fixed', '--evidence', p.onBase);
    expect(ok.code, ok.out).toBe(0);
    expect(fs.readFileSync(p.log, 'utf8').startsWith(before)).toBe(true);
    expect(lows()).toMatchObject({ deferred: 1, unknown: 0, recorded: { fixed: 1 }, groups: [] });
    expect(lows('--all').groups[0].rows).toMatchObject([{ id: 'F-1', outcome: 'fixed', evidence: p.onBase }]);
  }, 120_000);
});
