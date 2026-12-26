// =============================================================
// queueBlockers.test.ts: blocker reasons with clustering (`ravenseat block`, `ravenseat unblock`, `ravenseat blockers`, merge auto-opening).
//
// Why: "why was the queue stuck last week" had no answer except reading logs. A task now records
// `blocks: [{ code, from, to?, note? }]` with codes from ONE fixed table (queueLogic.BLOCK_CODES), so the reasons can be
// counted and timed per code. The rules are in queueLogic (openBlock, closeBlock, blockerSummary); queue.mjs only does the
// I/O, and merge opens merge-conflict / gate-red when it stops there. Tested pure and against a temporary repo with an
// injected merge runner (QUEUE_MERGE_RUNNING: no real merge, push or gates; never the main repo or the real queue).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Block = { code: string; from: string; to?: string; note?: string };
type Task = Record<string, unknown> & { id: string; status: string; blocks?: Block[] };
type Row = { code: string; count: number; ms: number; open: number; median: number; largest: number };

/* eslint-disable @typescript-eslint/no-require-imports */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic') as {
  BLOCK_CODES: { code: string; text: string }[];
  openBlockOf: (o: Task) => Block | null;
  openBlock: (
    o: Task,
    code: string,
    option?: { now?: number; note?: string | null },
  ) => { block: Block; closed: Block | null; kept: boolean } | { error: string };
  closeBlock: (o: Task, option?: { now?: number }) => Block | null;
  blockerSummary: (queue: { tasks: Task[] }, option?: { now?: number; days?: number }) => Row[];
  setStatus: (o: Task, status: string, now?: string) => unknown;
  blockerLines: (summary: Row[], option?: { days?: number }) => string[];
};

const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

const NOW = Date.parse('2026-10-31T10:00:00.000Z');
const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('blocker reasons (pure)', () => {
  it('the fixed table has exactly the agreed codes', () => {
    expect(L.BLOCK_CODES.map((b) => b.code)).toEqual([
      'merge-conflict',
      'merge-guard',
      'merge-stopped',
      'merge-hold',
      'gate-red',
      'context',
      'quota',
      'owner-question',
      'track-question',
      'dependency',
      'no-agent',
      'silent',
      'secret-found',
      'user-hook',
      'other',
    ]);
  });

  it('opens and closes one block; an unknown code is refused', () => {
    const o: Task = { id: 'A', status: 'running' };
    expect(L.openBlock(o, 'nope')).toHaveProperty('error');
    const r = L.openBlock(o, 'context', { now: NOW, note: '  ran   out ' });
    expect(r).toMatchObject({ kept: false, closed: null, block: { code: 'context', from: iso(NOW), note: 'ran out' } });
    expect(L.openBlockOf(o)?.code).toBe('context');
    const c = L.closeBlock(o, { now: NOW + H });
    expect(c).toEqual({ code: 'context', from: iso(NOW), to: iso(NOW + H), note: 'ran out' });
    expect(L.openBlockOf(o)).toBeNull();
    expect(L.closeBlock(o)).toBeNull();
  });

  it('at most one open: the same code keeps the start, another code closes the open one', () => {
    const o: Task = { id: 'A', status: 'running' };
    L.openBlock(o, 'quota', { now: NOW });
    const same = L.openBlock(o, 'quota', { now: NOW + H }) as { block: Block; kept: boolean };
    expect(same.kept).toBe(true);
    expect(same.block.from).toBe(iso(NOW));
    const other = L.openBlock(o, 'dependency', { now: NOW + 2 * H }) as { closed: Block };
    expect(other.closed).toMatchObject({ code: 'quota', to: iso(NOW + 2 * H) });
    expect(o.blocks!.filter((b) => !b.to).map((b) => b.code)).toEqual(['dependency']);
  });

  it('the summary: count and time inside the window per code, open ones up to now, top first', () => {
    const tasks: Task[] = [
      // 2 h of gate-red, closed.
      { id: 'A', status: 'running', blocks: [{ code: 'gate-red', from: iso(NOW - 5 * H), to: iso(NOW - 3 * H) }] },
      // An open context block of 4 h, and an old one outside the window.
      {
        id: 'B',
        status: 'running',
        blocks: [
          { code: 'context', from: iso(NOW - 4 * H) },
          { code: 'quota', from: iso(NOW - 20 * 24 * H), to: iso(NOW - 19 * 24 * H) },
        ],
      },
      // Started before the window: only the part inside counts (1 day).
      { id: 'C', status: 'waiting', blocks: [{ code: 'gate-red', from: iso(NOW - 8 * 24 * H), to: iso(NOW - 6 * 24 * H) }] },
      // Left open on a task that is done: stops counting at done.
      { id: 'D', status: 'done', done: iso(NOW - 2 * H), blocks: [{ code: 'silent', from: iso(NOW - 3 * H) }] },
    ];
    const s = L.blockerSummary({ tasks }, { now: NOW, days: 7 });
    expect(s).toEqual([
      { code: 'gate-red', count: 2, ms: 2 * H + 24 * H, open: 0, median: 13 * H, largest: 24 * H },
      { code: 'context', count: 1, ms: 4 * H, open: 1, median: 4 * H, largest: 4 * H },
      { code: 'silent', count: 1, ms: H, open: 0, median: H, largest: H },
    ]);
    const lines = L.blockerLines(s, { days: 7 });
    expect(lines[0]).toMatch(/last 7 days/);
    expect(lines[1]).toMatch(/^\s+gate-red\s+2\s+26 h 0 min {2}\(median 13 h 0 min, largest 24 h 0 min\)$/);
    expect(lines[2]).toContain('(1 open)');
    expect(L.blockerLines([], { days: 3 })).toEqual(['No blockers recorded in the last 3 days.']);
  });

  it('one long block shows as the largest beside the median, and a part day shows its hours', () => {
    const block = (id: string, hours: number): Task => ({ id, status: 'waiting', blocks: [{ code: 'gate-red', from: iso(NOW - hours * H), to: iso(NOW) }] });
    const s = L.blockerSummary({ tasks: [block('A', 111), block('B', 1), block('C', 1)] }, { now: NOW, days: 7 });
    expect(s).toEqual([{ code: 'gate-red', count: 3, ms: 113 * H, open: 0, median: H, largest: 111 * H }]);
    expect(L.blockerLines(s, { days: 7 })[1]).toMatch(/ 3 {2}4 d 17 h {2}\(median 1 h 0 min, largest 4 d 15 h\)$/);
    // A whole number of days has no hours, and one block alone has no median to show.
    const one = L.blockerSummary({ tasks: [block('A', 72)] }, { now: NOW, days: 7 });
    expect(L.blockerLines(one, { days: 7 })[1]).toMatch(/ 1 {2}3 d$/);
  });

  it('STATS-MEASURE-1: a task that goes done with an open block closes it at done, and no further days count', () => {
    const o: Task = { id: 'A', status: 'review', blocks: [{ code: 'gate-red', from: iso(NOW - 3 * H) }] };
    L.setStatus(o, 'done', iso(NOW - H));
    expect(o.blocks).toEqual([{ code: 'gate-red', from: iso(NOW - 3 * H), to: iso(NOW - H) }]);
    for (const now of [NOW, NOW + 48 * H])
      expect(L.blockerSummary({ tasks: [o] }, { now, days: 7 })).toEqual([{ code: 'gate-red', count: 1, ms: 2 * H, open: 0, median: 2 * H, largest: 2 * H }]);
  });

  it('STATS-MEASURE-1: the block ends at the first step out of it when a fix round ran before done, closed or left open', () => {
    const task = (): Task => ({
      id: 'A',
      status: 'review',
      // The first round came before the block and does not end it.
      resumed: [{ time: iso(NOW - 40 * H) }, { time: iso(NOW - 29 * H) }, { time: iso(NOW - 10 * H) }],
      blocks: [{ code: 'gate-red', from: iso(NOW - 30 * H) }],
    });
    const closed = task();
    L.setStatus(closed, 'done', iso(NOW));
    expect(closed.blocks![0].to).toBe(iso(NOW - 29 * H));
    // An old done task whose block was never closed gives the same time.
    const old = { ...task(), status: 'done', done: iso(NOW) };
    for (const o of [closed, old]) expect(L.blockerSummary({ tasks: [o] }, { now: NOW, days: 7 })[0].ms).toBe(H);
  });

  it('openBlockEnd: every step source ends the block; a step at the block start or after done does not', () => {
    const { openBlockEnd } = require('../../../../plugin/scripts/orchestrator/lib/logic/monitor.js') as {
      openBlockEnd: (o: object, from: number, finished: number) => number;
    };
    const from = NOW - 10 * H;
    const sources: [string, (t: string) => object][] = [
      ['resumed', (t) => ({ resumed: [{ time: t }] })],
      ['attempts.reserved', (t) => ({ attempts: [{ reserved: t }] })],
      ['attempts.started', (t) => ({ attempts: [{ started: t }] })],
      ['delivered', (t) => ({ delivered: t })],
      ['t_receive', (t) => ({ t_receive: t })],
      ['review_at', (t) => ({ review_at: t })],
    ];
    for (const [name, o] of sources) {
      expect(openBlockEnd(o(iso(from + H)), from, NOW), name).toBe(from + H);
      expect(openBlockEnd(o(iso(from)), from, NOW), `${name} at the block start`).toBe(NOW);
      expect(openBlockEnd(o(iso(NOW + H)), from, NOW), `${name} after done`).toBe(NOW);
    }
    // The earliest step wins, whatever source it comes from.
    expect(openBlockEnd({ delivered: iso(from + 3 * H), review_at: iso(from + 2 * H) }, from, NOW)).toBe(from + 2 * H);
  });

  it('a block opened after done counts no time', () => {
    const o: Task = { id: 'A', status: 'done', done: iso(NOW - 2 * H), blocks: [{ code: 'gate-red', from: iso(NOW - H) }] };
    expect(L.blockerSummary({ tasks: [o] }, { now: NOW, days: 7 })).toEqual([{ code: 'gate-red', count: 1, ms: 0, open: 0, median: 0, largest: 0 }]);
  });
});

describe('queue.mjs block, unblock, blockers and merge (against a temporary repo)', () => {
  it('records blockers by hand and from a stopped merge, and the next merge closes them', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-blockers-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    const scratch = path.join(folder, 'scratch');
    fs.mkdirSync(repo);
    fs.mkdirSync(scratch);
    const g = (args: string[]) =>
      execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    const head = g(['rev-parse', 'main']);
    g(['switch', '-q', '-c', 'queue/K']);
    fs.mkdirSync(path.join(repo, 'lib'));
    fs.writeFileSync(path.join(repo, 'lib', 'k.ts'), 'export const k = 1;\n');
    g(['add', '--', 'lib/k.ts']);
    g(['commit', '-q', '-m', 'K']);
    g(['switch', '-q', 'main']);
    const created = new Date(Date.now() - 86_400_000).toISOString();
    const task = (id: string, extra: Record<string, unknown>) => ({
      id,
      title: `Task ${id}`,
      domain: `dom-${id}`,
      class: 'K',
      value: 5,
      content_min: 60,
      migr_tens: 0,
      depends_on: [],
      waiting_on: [],
      owned_files: [`lib/${id}.ts`],
      added_at: created,
      ...extra,
    });
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        created,
        limits: {},
        next_migr: 3600,
        resolved: [],
        tasks: [
          task('K', { status: 'review', branch: 'queue/K', head_start: head, scratchpad: scratch, started: created }),
          task('W', { status: 'waiting' }),
        ],
      }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({}));
    const scenarioFile = path.join(folder, 'scenario.json');
    const runningFile = path.join(folder, 'running.mjs');
    fs.writeFileSync(
      runningFile,
      [
        "import fs from 'node:fs';",
        "import { spawnSync } from 'node:child_process';",
        'export default function run(x) {',
        "  const sc = JSON.parse(fs.readFileSync(process.env.MERGE_TEST_SCENARIO, 'utf8'));",
        "  const r = sc[x.step] ?? { code: 0, out: 'ok' };",
        "  // A green merge step merges for real: ravenseat merge checks that the track tip is in the base (review 2026-11-02, M6).",
        "  if (x.step === 'merge' && r.code === 0) spawnSync('git', ['-C', process.env.QUEUE_GIT, '-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid', 'merge', '--no-ff', '--no-edit', x.args[1]], { encoding: 'utf8' });",
        "  return r;",
        '}',
      ].join('\n'),
    );
    const scenario = (s: Record<string, { code: number; out: string }>) =>
      fs.writeFileSync(scenarioFile, JSON.stringify(s));
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      QUEUE_MERGE_RUNNING: runningFile,
      MERGE_TEST_SCENARIO: scenarioFile,
    };
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        env,
      });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const blocksOf = (id: string) =>
      (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: Task[] }).tasks.find(
        (o) => o.id === id,
      )?.blocks ?? [];

    // By hand: block, the same again, unblock; an unknown code is refused and nothing is written.
    expect(run('block', 'W', 'nope').code).not.toBe(0);
    expect(blocksOf('W')).toEqual([]);
    const b = run('block', 'W', 'owner-question', '--note', 'which provider');
    expect(b.code).toBe(0);
    expect(b.out).toContain('W: blocked by owner-question');
    expect(run('block', 'W', 'owner-question').out).toContain('already blocked');
    // by_hand: no answer to a question closes it (OWNER-ASK-FIX-1; the rule is a unit test in fixcapEarly.test.ts).
    expect(blocksOf('W')).toEqual([expect.objectContaining({ code: 'owner-question', note: 'which provider', by_hand: true })]);
    expect(run('unblock', 'W').out).toContain('owner-question closed');
    expect(blocksOf('W')[0].to).toBeTruthy();
    expect(run('unblock', 'W').out).toContain('no open blocker');

    // merge stops in the gates: gate-red is opened.
    scenario({ merge: { code: 0, out: 'Merged' }, gates: { code: 1, out: 'FAIL lint' } });
    const m1 = run('merge', 'K', '--without-fill');
    expect(m1.code).toBe(1);
    expect(m1.out).toContain('Blocker gate-red opened on K');
    expect(blocksOf('K').map((x) => [x.code, !!x.to])).toEqual([['gate-red', false]]);
    // The merge went in before the red gates; undo it, so the next merges of K have a branch to merge.
    g(['reset', '-q', '--hard', head]);
    // merge stops in the merge step: gate-red is closed, merge-conflict opened (one open at a time).
    scenario({ merge: { code: 1, out: 'CONFLICT (content): lib/k.ts' } });
    expect(run('merge', 'K', '--without-fill').code).toBe(1);
    expect(blocksOf('K').map((x) => [x.code, !!x.to])).toEqual([
      ['gate-red', true],
      ['merge-conflict', false],
    ]);
    // A stop in the merge step without a conflict (the identity guard): merge-stopped, and no conflict row.
    const conflictRows = () => fs.readFileSync(path.join(folder, 'times.jsonl'), 'utf8').split('mergeConflict').length - 1;
    const before = conflictRows();
    expect(before).toBeGreaterThan(0);
    scenario({ merge: { code: 3, out: 'STOP: git identity' } });
    expect(run('merge', 'K', '--without-fill').code).not.toBe(0);
    expect(blocksOf('K').at(-1)).toMatchObject({ code: 'merge-stopped' });
    expect(conflictRows()).toBe(before);
    // The next merge goes through: the open one is closed.
    scenario({ merge: { code: 0, out: 'Merged' }, gates: { code: 0, out: 'gates: OK' }, done: { code: 0, out: 'done' } });
    const m3 = run('merge', 'K', '--without-fill');
    expect(m3.code).toBe(0);
    expect(blocksOf('K').every((x) => !!x.to)).toBe(true);

    // blockers: one row per code, as text and JSON.
    const text = run('blockers', '--days', '7');
    expect(text.out).toMatch(/^\s+owner-question\s+1\s/m);
    expect(text.out).toMatch(/^\s+gate-red\s+1\s/m);
    expect(text.out).toMatch(/^\s+merge-conflict\s+1\s/m);
    const json = JSON.parse(run('blockers', '--json').out) as { days: number; blockers: Row[] };
    expect(json.days).toBe(7);
    expect(json.blockers.map((r) => r.code).sort()).toEqual(['gate-red', 'merge-conflict', 'merge-stopped', 'owner-question']);
    expect(run('blockers', '--days', '0').code).not.toBe(0);

    // FORECAST-ARCHIVE-1: the same rows before and after K moves to the archive, and K is not written back.
    const QA = require('../../../../plugin/scripts/orchestrator/lib/queueArchive.js');
    const file = path.join(folder, 'queue.json');
    const rows = () => (JSON.parse(run('blockers', '--json').out) as { blockers: Row[] }).blockers;
    const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
    // The injected runner replaces the step that sets K done, so it is set here.
    Object.assign(queue.tasks.find((o: Task) => o.id === 'K'), { status: 'done', done: new Date().toISOString() });
    fs.writeFileSync(file, JSON.stringify(queue));
    const beforeMove = rows();
    expect(beforeMove.map((r) => r.code)).toContain('gate-red');
    queue.terminal_since = { K: created };
    expect(QA.archiveDone(queue, { folder, days: 0, now: Date.now() + 60_000 }).moved).toEqual(['K']);
    fs.writeFileSync(file, JSON.stringify(queue));
    expect(rows()).toEqual(beforeMove);
    expect(blocksOf('K')).toEqual([]);
    expect(run('blockers').out).not.toContain('archive could not be read');

    // An unreadable archive: the counts are the live queue's alone, and both forms say so.
    fs.writeFileSync(path.join(folder, QA.FILE_NAME), '{ "tasks": [');
    const unread = run('blockers');
    expect(unread.code).toBe(0);
    expect(unread.out).not.toMatch(/^\s+gate-red\s/m);
    expect(unread.out).toContain('The archive could not be read, so only the tasks still in the queue are counted.');
    expect(JSON.parse(run('blockers', '--json').out)).toMatchObject({ days: 7, archiveUnread: true, blockers: [{ code: 'owner-question' }] });
  });
});

// HOOKS-2: the before.merge step (lib/lifecycle.js beforeMergeStep) with a real git repo and a real hook script run by
// the real runner. Its { block } answer stops the step with the USER HOOK line afterMerge turns into the user-hook
// blocker, and the base branch does not move. merge-track.mjs calls the step the same way (the WIRE line before
// checkBaselinesAtMerge and git merge), so a stop there exits 4 before git touches anything. The pure cases are in
// userHooksSync.test.ts.
const USER_HOOK = `let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const { task } = JSON.parse(input);
  if (task.files.some((f) => f.startsWith('db/')))
    return console.log(JSON.stringify({ block: 'a db change needs a ticket id; files: ' + task.files.join(',') }));
  console.log(JSON.stringify({ note: 'ok' }));
});
`;

describe('user-hook blocker: before.merge with a real repo and hook (HOOKS-2)', () => {
  it('a blocking hook stops the step and the base branch does not move', () => {
    const LC = require('../../../../plugin/scripts/orchestrator/lib/lifecycle.js');
    const gitEnv: Record<string, string | undefined> = { ...process.env };
    for (const k of Object.keys(gitEnv)) if (k.startsWith('GIT_')) delete gitEnv[k];
    const g = (cwd: string, ...args: string[]) => execFileSync('git', [...ID, '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, env: gitEnv }).trim();
    const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-hooks-e2e-')));
    temporary.push(repo);
    g(repo, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(repo, '.ravenseat', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.ravenseat', 'hooks', 'rules.cjs'), USER_HOOK);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'base');
    g(repo, 'switch', '-q', '-c', 'queue/A-1');
    fs.mkdirSync(path.join(repo, 'db'));
    fs.writeFileSync(path.join(repo, 'db', 'm1.sql'), 'select 1;\n');
    g(repo, 'add', '-A');
    g(repo, 'commit', '-q', '-m', 'track');
    const tip = g(repo, 'rev-parse', 'HEAD');
    g(repo, 'switch', '-q', 'main');
    const mainBefore = g(repo, 'rev-parse', 'main');

    const folder = path.join(repo, '.queue');
    const err: string[] = [];
    const r = LC.beforeMergeStep(
      { branch: 'queue/A-1', tip, prefix: 'queue/' },
      {
        cfg: { baseBranch: 'main', hooks: { 'before.merge': [{ cmd: [process.execPath, '.ravenseat/hooks/rules.cjs'], timeoutSec: 60 }] } },
        root: repo,
        folder,
        gitCwd: repo,
        log: () => {},
        error: (l: string) => err.push(l),
      },
    );
    expect(r.stop).toBe(`blocked by your hook ${path.basename(process.execPath)} .ravenseat/hooks/rules.cjs: "a db change needs a ticket id; files: db/m1.sql"`);
    expect(err.join('\n')).toContain('USER HOOK: blocked by your hook');
    expect(LC.mergeHookStop({ ok: false, step: 'merge', code: 4, out: err.join('\n'), branch: 'queue/A-1' })?.note).toBe(r.stop);
    expect(g(repo, 'rev-parse', 'main')).toBe(mainBefore);
    expect(spawnSync('git', ['merge-base', '--is-ancestor', tip, 'main'], { cwd: repo, windowsHide: true, env: gitEnv }).status).toBe(1);
    // one hooks.log row for the run
    expect(fs.readFileSync(path.join(folder, 'hooks.log'), 'utf8').trim().split('\n')).toHaveLength(1);
  }, 60_000);
});
