// =============================================================
// lowFindingsFlow.test.ts: the periodic Low review through the real commands (LOWS-REVIEW-1, cli/finding.mjs).
//
// Locks: the pulse names a due review once; `finding lows --brief` writes the brief and `--record` its answer; a half
// answer changes no byte of the queue or the log; a whole one makes at most 3 tasks, all proposed, also with auto-accept
// on for everything; the moved rows are noted on the rest task and not offered again. A temporary queue, never the real one.
// =============================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanEnvNoGit } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

const QUEUE_MJS = path.resolve(__dirname, '../../../plugin/scripts/orchestrator/queue.mjs');
const FILES = 25;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lows-flow-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

type Task = Record<string, unknown> & { id: string; status: string; owned_files: string[]; bonus?: { text: string }[] };

function setUp() {
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  for (let i = 0; i < FILES; i++) fs.writeFileSync(path.join(repo, 'src', `f${i}.js`), 'one\ntwo\n');
  const g = (...args: string[]) => {
    const who = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
    const r = spawnSync('git', ['-C', repo, ...who, ...args], { encoding: 'utf8', env: cleanEnvNoGit() });
    expect(r.status, r.stderr).toBe(0);
  };
  g('init', '-q', '-b', 'develop');
  g('add', '.');
  g('commit', '-q', '-m', 'start');
  seedQueue(folder, {
    tasks: [
      { id: 'T-1', title: 'Source', domain: 'x', class: 'K', status: 'done', mission: 'm' },
      { id: 'app-RV1', title: 'Rest', domain: 'x', class: 'K', status: 'waiting', mission: 'm' },
    ],
  });
  // 100 rows, 8 days old, 5 in each of 20 files: due by age, and 12 files of 5 rows are offered (more than 3 tasks hold).
  const rows = Array.from({ length: 100 }, (_, i) =>
    JSON.stringify({
      id: `F-${i + 1}`, time: new Date(Date.now() - 8 * 86_400_000).toISOString(), class: 'data-loss',
      where: { files: [`src/f${i % 20}.js`], line: 1, area: 'src' }, caught_by: 'review:reviewer', severity: 'L', task: 'T-1',
      item: `reviewer#1:L${i + 1}`, excerpt: `an edit is lost ${i + 1}`, disposition: { kind: 'batch', ref: 'app-RV1' }, fixed_by: null,
    }),
  );
  fs.writeFileSync(path.join(folder, 'findings.jsonl'), `${rows.join('\n')}\n`);
  const config = path.join(folder, 'queue.config.json');
  const autoAccept = { enabled: true, classes: ['K', 'U'], maxEstimateMin: null, maxValue: null };
  fs.writeFileSync(config, JSON.stringify({ baseBranch: 'develop', proposals: { autoAccept } }));
  return cleanEnvNoGit({
    QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: folder, QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'), QUEUE_SCRATCHPAD: path.join(folder, 'scratch'),
  });
}

describe('the Low review through the commands', () => {
  it('names a due review once, refuses a half answer, and turns a whole one into at most 3 proposals', async () => {
    const env = setUp();
    // Async, so the test worker answers vitest between the calls.
    const run = (...args: string[]) =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const p = spawn(process.execPath, [QUEUE_MJS, ...args], { env, cwd: folder });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', (code) => resolve({ code, out }));
      });
    const tasks = () => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks;
    const bytes = () => ['queue.json', 'findings.jsonl'].map((f) => fs.readFileSync(path.join(folder, f), 'utf8'));

    const pulse = await run('orchestrator', 'pulse', '--session', 's');
    expect(pulse.out).toMatch(/^LOWS REVIEW DUE: 100 deferred Low finding\(s\) since the last review \(8 day\(s\)\)/m);
    expect((await run('orchestrator', 'pulse', '--session', 's')).out).not.toContain('LOWS REVIEW DUE');

    const made = await run('finding', 'lows', '--brief');
    expect(made.code, made.out).toBe(0);
    const [, brief, answerFile] = /prompt: Read (\S+) and follow it\. You may write only (\S+)\.$/m.exec(made.out) ?? [];
    const text = fs.readFileSync(brief, 'utf8');
    const ids = [...text.matchAll(/^(F-\d+) \(/gm)].map((m) => m[1]);
    expect(ids).toHaveLength(60);
    const review = /^LOWS-REVIEW (\S+)$/m.exec(text)?.[1];
    const fileOf = (id: string) => `src/f${(Number(id.slice(2)) - 1) % 20}.js`;
    const answer = (list: string[]) =>
      fs.writeFileSync(answerFile, [`LOWS-REVIEW ${review}`, ...list.map((id) => `${id} | fix | ${fileOf(id)}:2 | an edit is lost`), `END ${review}`].join('\n'));

    answer(ids.slice(1));
    const before = bytes();
    const half = await run('finding', 'lows', '--record', answerFile);
    expect(half.code).toBe(1);
    expect(half.out).toContain(`no answer for 1 row(s): ${ids[0]}`);
    expect(bytes()).toEqual(before);

    answer(ids);
    const whole = await run('finding', 'lows', '--record', answerFile);
    expect(whole.code, whole.out).toBe(0);
    const added = tasks().filter((t) => t.id.startsWith('LOWS-'));
    // 60 rows to fix, 15 per task: three tasks and 15 rows for later. Auto-accept is on for every class.
    expect(added.map((t) => [t.id, t.status, t.owned_files.length])).toEqual([1, 2, 3].map((n) => [`LOWS-${n}`, 'proposed', 3]));
    await run('orchestrator', 'pulse', '--session', 's');
    expect(tasks().filter((t) => t.id.startsWith('LOWS-')).map((t) => t.status)).toEqual(['proposed', 'proposed', 'proposed']);
    expect(tasks().find((t) => t.id === 'app-RV1')?.bonus?.[0].text).toContain(`(${ids[0]}) moved to LOWS-1`);

    const left = JSON.parse((await run('finding', 'lows', '--json')).out) as { unknown: number; groups: { rows: { id: string }[] }[] };
    expect(left.unknown).toBe(55);
    // Only the 15 rows that got no task are still offered; the 45 moved ones are not.
    expect(left.groups.flatMap((x) => x.rows.map((r) => r.id)).filter((id) => ids.includes(id)).sort()).toEqual(ids.slice(45).sort());
    const again = await run('finding', 'lows', '--record', answerFile);
    expect([again.code, again.out]).toEqual([1, expect.stringContaining('no Low review waits for an answer')]);
  }, 120_000);
});
