// =============================================================
// historyFlow.test.ts: owner decision B5 through the CLI, against a temporary queue (lib/queueArchive.js,
// lib/timeLogArchive.js, history in queue.config.json).
//
//   - a queue write moves the old done and cancelled tasks to the archive (one file per month) and keeps their ids in
//     queue.archived;
//   - info and explain find an archived task read-only and say so; undo says a change to one cannot be undone;
//   - info --discussion gives the same entries as the board's /api/task (lib/taskDiscussion.js);
//   - a new task that depends on an archived task brings it back, and its dependency counts as done;
//   - an archived id is never given out again, and an explicit one is refused;
//   - the owner log stays consistent: archiving records nothing and nothing it moved makes a check stop;
//   - the plan tolerance counts a plan's archived tasks at add and set done, and a broken archive stops neither;
//   - `ravenseat cost` prints the same before and after the time log rotates;
//   - doctor: turning either setting off is an INFO line, never a WARN.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { seedQueue } from './helpers/seedQueue';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const OL = require('../../../plugin/scripts/orchestrator/lib/ownerLog.js') as any;
const TA = require('../../../plugin/scripts/orchestrator/lib/timeLogArchive.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
let root = '';
let env: NodeJS.ProcessEnv = {};
const folder = () => path.join(root, 'q');
const configFile = () => path.join(root, 'queue.config.json');
const timeLog = () => path.join(root, 'times.jsonl');
const queueFile = () => path.join(folder(), 'queue.json');
const archiveFile = () => path.join(folder(), 'queue-archive.json');
const monthOf = (at: string) => path.join(folder(), 'queue-archive', `${at.slice(0, 7)}.json`);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const tasksIn = (file: string): string[] => JSON.parse(fs.readFileSync(file, 'utf8')).tasks.map((t: any) => t.id);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const queue = (): any => JSON.parse(fs.readFileSync(queueFile(), 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ids = (q: any) => q.tasks.map((t: any) => t.id);

/** Runs queue.mjs async (spawnSync blocks the vitest worker on a loaded machine). */
const ravenseat = (args: string[]) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [QUEUE, ...args], { cwd: root, env });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
  });

const done = (id: string, o: Record<string, unknown> = {}) => ({
  id, title: `Task ${id}`, class: 'K', domain: 'general', status: 'done', value: 5, content_min: 30,
  added_at: ago(120), started: ago(101), done: ago(100), depends_on: [], ...o,
});

/** The queue after init, with these tasks; every finished one first seen finished 90 days ago. */
function seed(tasks: object[], extra: Record<string, unknown> = {}) {
  const terminal_since = Object.fromEntries(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tasks.filter((t: any) => ['done', 'cancelled'].includes(t.status)).map((t: any) => [t.id, ago(90)]),
  );
  seedQueue(folder(), { mode: 'lite', tasks, extra: { terminal_since, ...extra } });
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-history-'));
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder(),
    QUEUE_CONFIG: configFile(),
    QUEUE_TIME_LOG: timeLog(),
    QUEUE_GIT: root,
    DISABLE_UPDATES: '1',
  };
  delete env.QUEUE_SESSION;
  fs.writeFileSync(configFile(), '{\n  "mode": "lite"\n}\n');
  expect((await ravenseat(['init'])).code).toBe(0);
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('the archive of done tasks through the CLI', () => {
  it('a write archives the old finished tasks; info and explain find them read-only; a dependency brings one back', async () => {
    seed([done('OLD', { added_by: 'owner' }), done('GONE', { status: 'cancelled' }), done('NEW', { done: ago(2) })]);
    const add = await ravenseat(['add', 'Trigger a write', '--id', 'T-001']);
    expect(add.code, add.err).toBe(0);
    let q = queue();
    expect(ids(q)).toEqual(['NEW', 'T-001']);
    expect(q.archived).toEqual({ OLD: 'done', GONE: 'cancelled' });
    expect(tasksIn(monthOf(ago(0)))).toEqual(['OLD', 'GONE']);
    expect(JSON.parse(fs.readFileSync(archiveFile(), 'utf8'))).toMatchObject({ version: 2, layout: 'months' });

    const info = await ravenseat(['info', 'OLD']);
    expect(info.code, info.err).toBe(0);
    expect(info.out).toMatch(/^ARCHIVED \(read-only\): OLD is done/);
    expect(info.out).toContain('Task OLD');
    expect((await ravenseat(['info', 'OLD', '--field', 'status'])).out.trim()).toBe('done');
    const unknown = await ravenseat(['info', 'OLD', '--field', 'questions']);
    expect(unknown.code).toBe(1);
    expect(unknown.err).toMatch(/OLD does not have the field questions\. It has: .*\bstatus, .*\btitle\b/);
    const explain = await ravenseat(['explain', 'GONE']);
    expect(explain.code, explain.err).toBe(0);
    expect(explain.out).toContain('GONE (cancelled): archived (read-only)');
    expect((await ravenseat(['info', 'NOPE'])).err).toContain('Unknown task NOPE');

    // The owner log: the archiving write recorded nothing for the moved tasks, and no check stops on them.
    expect(OL.check(folder(), q, 'T-001').missing).toEqual([]);
    expect(OL.check(folder(), q, 'NEW').missing).toEqual([]);

    // A new task that depends on OLD: OLD comes back, the dependency counts as done.
    const dep = await ravenseat(['add', 'After the old one', '--id', 'T-002', '--depends', 'OLD']);
    expect(dep.code, dep.err).toBe(0);
    q = queue();
    expect(ids(q)).toContain('OLD');
    expect(q.archived).toEqual({ GONE: 'cancelled' });
    const why = await ravenseat(['explain', 'T-002']);
    expect(why.out).not.toMatch(/unknown OLD|waiting on OLD/);
    // Restoring records no owner row for it as new (its rows were never written by this write).
    expect(OL.check(folder(), q, 'T-002').missing).toEqual([]);
  });

  it('info --discussion --json and the board\'s /api/task give the same entries, for a task in the queue and an archived one', async () => {
    const said = (id: string) => done(id, {
      mission: 'Do the thing.',
      review_items: [{
        key: 'reviewer#1:M1', severity: 'M', file: 'src/a.js', line: 4, text: `Lost${String.fromCharCode(27)}[2J error`, reviewer: 'reviewer', round: 1,
        added: ago(103), status: 'closed', disposition: { kind: 'rejected', ref: 'wont-fix', note: 'The caller logs it.' }, closed: ago(102),
      }],
    });
    seed([said('EX-1')], {
      archived: { FAR: 'done' },
      question: { 'EX-1.a': { type: 'question', text: 'Keep the name?', added_at: ago(110) } },
      resolved: ['EX-1.a'],
      resolutions: { 'EX-1.a': { time: ago(109), answer: 'Yes', by: 'owner', logged: true } },
    });
    fs.writeFileSync(archiveFile(), `${JSON.stringify({ version: 1, tasks: [{ ...said('FAR'), archived_at: ago(70) }] })}\n`);
    const { taskRoutes } = await import('../../../plugin/scripts/orchestrator/queue-board/api/tasks.mjs');
    for (const [id, kinds] of [['EX-1', ['plan', 'question', 'answer', 'finding']], ['FAR', ['plan', 'finding']]] as const) {
      const cli = await ravenseat(['info', id, '--discussion', '--json']);
      expect(cli.code, cli.err).toBe(0);
      const got = JSON.parse(cli.out);
      expect(got.entries.map((e: { kind: string }) => e.kind)).toEqual(kinds);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const answers: any[] = [];
      taskRoutes({
        FILE: queueFile(), FOLDER: folder(), json: (_res: unknown, _code: number, body: unknown) => answers.push(body),
        branchFor: () => 'queue/x', branchInfo: () => ({}), historyFor: () => null, missionFor: () => null,
      }).getTask({}, {}, new URL(`http://x/api/task?id=${id}`));
      expect(answers[0].discussion).toEqual(got);
    }
    const text = await ravenseat(['info', 'EX-1', '--discussion']);
    expect(text.code, text.err).toBe(0);
    expect(text.out).toMatch(/-> rejected as wont-fix on \d{4}-\d\d-\d\d: The caller logs it\./);
    expect(text.out).not.toContain(String.fromCharCode(27));
    const none = await ravenseat(['info', 'NOPE', '--discussion']);
    expect(none.code).not.toBe(0);
    expect(none.err).toContain('--discussion is for tasks');
  });

  it('ARCHIVE-SHARDS-1: a write splits the old archive; info and cost say the same, and info names the month file', async () => {
    seed([done('OLD')], { archived: { FAR: 'done', NEAR: 'done' } });
    const old = `${JSON.stringify({ version: 1, tasks: [done('FAR', { archived_at: ago(70) }), done('NEAR', { archived_at: ago(35) })] })}\n`;
    fs.writeFileSync(archiveFile(), old);
    const says = async () => {
      const lines = (await ravenseat(['info', 'FAR', '--json'])).out;
      return [lines, (await ravenseat(['cost'])).out];
    };
    const before = await says();
    const pass = await ravenseat(['archive']); // a write that adds nothing, so the cost report has nothing new to say
    expect(pass.code, pass.err).toBe(0);
    expect(pass.out).toContain('Archive moved 1 task(s) to the archive (queue-archive/): OLD');
    expect(fs.readFileSync(path.join(folder(), 'queue-archive-before-months.json'), 'utf8')).toBe(old);
    expect(tasksIn(monthOf(ago(70)))).toEqual(['FAR']);
    expect(tasksIn(monthOf(ago(35)))).toEqual(['NEAR']);
    expect(tasksIn(monthOf(ago(0)))).toEqual(['OLD']);
    expect(await says()).toEqual(before);

    expect((await ravenseat(['info', 'FAR'])).out).toContain(` to ${monthOf(ago(70))} (history.`);
  }, 60_000);

  it('ARCHIVE-SHARDS-1: a restored task stays in its month file until it is archived again, and counts once', async () => {
    seed([done('OLD')], { archived: { FAR: 'done', NEAR: 'done' } });
    const far = done('FAR', { labels: ['gate'], archived_at: ago(70) });
    fs.writeFileSync(archiveFile(), `${JSON.stringify({ version: 1, tasks: [far, done('NEAR', { archived_at: ago(35) })] })}\n`);
    expect((await ravenseat(['archive'])).code).toBe(0);
    const gates = async () => JSON.parse((await ravenseat(['checks', '--json'])).out).knownBugs.done;
    // Without the inflow line: it counts the task this test adds.
    const costNow = async () => (await ravenseat(['cost'])).out.replace(/^ *inflow: .*$/m, '');
    const cost = await costNow();
    expect(await gates()).toBe(1);

    const archive = () => [monthOf(ago(70)), monthOf(ago(35)), monthOf(ago(0)), archiveFile()].map((f) => fs.readFileSync(f, 'utf8'));
    const files = archive();
    const backup = fs.readFileSync(queueFile(), 'utf8');
    const dep = await ravenseat(['add', 'After the far one', '--id', 'T-002', '--depends', 'FAR']);
    expect(dep.code, dep.err).toBe(0);
    expect(dep.err).not.toContain('WARNING');
    expect(ids(queue())).toContain('FAR');
    // In the queue and in its month file: counted once.
    expect(await gates()).toBe(1);
    expect(await costNow()).toBe(cost);

    // The documented recovery: a queue.json from before the restore. The task is still in the archive.
    const now = queue();
    fs.writeFileSync(queueFile(), backup);
    const info = await ravenseat(['info', 'FAR']);
    expect(info.code, info.err).toBe(0);
    expect(info.out).toMatch(/^ARCHIVED \(read-only\): FAR is done/);
    expect(archive()).toEqual(files);

    // Archived again: this month's file has the newest content; the older month keeps its row, and the task counts once.
    seed([{ ...now.tasks.find((t: { id: string }) => t.id === 'FAR'), title: 'Changed since' }], { archived: now.archived });
    const again = await ravenseat(['archive']);
    expect(again.out).toContain('Archive moved 1 task(s) to the archive (queue-archive/): FAR');
    expect(archive().slice(0, 2)).toEqual(files.slice(0, 2));
    expect(tasksIn(monthOf(ago(0)))).toEqual(['OLD', 'FAR']);
    const newest = (await ravenseat(['info', 'FAR'])).out;
    expect(newest).toContain('Changed since');
    expect(newest).toContain(` to ${monthOf(ago(0))} (history.`);
    expect(await gates()).toBe(1);
  }, 60_000);

  it('an archived id is never given out again, and an explicit one is refused', async () => {
    seed([done('T-001'), done('T-002', { status: 'cancelled' })]);
    expect((await ravenseat(['add', 'First write'])).code).toBe(0);
    let q = queue();
    expect(Object.keys(q.archived)).toEqual(['T-001', 'T-002']);
    expect(ids(q)).toEqual(['T-003']);
    const dup = await ravenseat(['add', 'Same id', '--id', 'T-002']);
    expect(dup.code).not.toBe(0);
    expect(dup.err).toContain('T-002: the id belongs to an archived task (cancelled');
    q = queue();
    expect(ids(q)).toEqual(['T-003']);
  });

  it('undo of a change to an archived task says it is archived, not gone', async () => {
    const old = done('OLD');
    seed([done('KEEP', { done: ago(1) })], {
      archived: { OLD: 'done' },
      changelog: [{ nr: 1, at: ago(95), by: 'owner', action: 'edit', changes: [{ id: 'OLD', field: 'value', before: 3, after: 5 }] }],
    });
    fs.writeFileSync(archiveFile(), JSON.stringify({ version: 1, tasks: [{ ...old, archived_at: ago(10) }] }));
    const r = await ravenseat(['undo', '--by', 'owner']);
    expect(r.code).not.toBe(0);
    expect(`${r.out}${r.err}`).toContain('OLD: archived (done, read-only), so this change cannot be undone');
  });

  it('resume writes through the same path: the resumed task stays, the old done task it depends on stays, others move', async () => {
    seed([
      done('DEP'),
      done('OLD'),
      done('R-1', { status: 'running', done: undefined, started: ago(0.1), depends_on: ['DEP'] }),
    ]);
    // resume continues a branch that exists.
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('init', '-q', '-b', 'main', '.');
    git('-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    git('branch', 'queue/R-1');
    const scratch = path.join(root, 'scratch');
    fs.mkdirSync(scratch);
    const r = await ravenseat(['resume', 'R-1', '--reason', 'context', '--scratchpad', scratch]);
    expect(r.out).toContain('RESUME R-1-r1 (context)');
    expect(r.code, `${r.out}${r.err}`).toBe(0);
    expect(r.err).not.toMatch(/ReferenceError|keepArchiveConsistent/);
    const q = queue();
    expect(ids(q)).toEqual(['DEP', 'R-1']);
    expect(q.archived).toEqual({ OLD: 'done' });
  });

  it('archiveDoneAfterDays null: nothing moves', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "lite",\n  "history": { "archiveDoneAfterDays": null }\n}\n');
    seed([done('OLD')]);
    expect((await ravenseat(['add', 'A write'])).code).toBe(0);
    expect(ids(queue())).toContain('OLD');
    expect(fs.existsSync(archiveFile())).toBe(false);
  });
});

// FAULT-PLAN-2: the rules themselves are in lib/__tests__/planTolerance.test.ts.
describe('the plan tolerance counts archived tasks', () => {
  const plan = 'PL-PX-1';
  const doneTasks = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => done(`T-${from + i}`, { plan, started: ago(1), done: ago(1) }));
  const archiveOf = (tasks: object[]) => fs.writeFileSync(archiveFile(), JSON.stringify({ version: 1, tasks }));
  const register = () =>
    fs.writeFileSync(path.join(folder(), 'plans.json'), JSON.stringify({ version: 1, entries: [{ id: plan, title: 'Plan PX', size: 'L' }] }));
  /** `add` with new tasks of the plan, from a file. */
  const add = (from: number, to: number) => {
    const file = path.join(root, 'new.json');
    const list = Array.from({ length: to - from + 1 }, (_, i) => ({
      id: `T-${from + i}`, title: `New part ${from + i}`, class: 'K', domain: 'general', plan, mission: `Build part ${from + i}.`,
    }));
    fs.writeFileSync(file, JSON.stringify(list));
    return ravenseat(['add', '--file', file]);
  };

  it('add: nine archived tasks and three new ones ask once, and a task in both files counts once', async () => {
    seed(doneTasks(109, 109));
    register();
    archiveOf(doneTasks(101, 109));
    const r = await add(110, 112);
    expect(r.code, r.err).toBe(0);
    const q = queue();
    expect(Object.keys(q.question ?? {})).toEqual([`TOL-${plan}`]);
    expect(q.question[`TOL-${plan}`].text).toContain('has used 12 of 7 tracks');
    expect(ids(q)).toEqual(['T-109', 'T-110', 'T-111', 'T-112']);
    expect(q.tasks.slice(1).every((o: { waiting_on: string[] }) => o.waiting_on.includes(`TOL-${plan}`))).toBe(true);
  });

  it('set done counts them too, and an archive that does not parse stops neither add nor set done', async () => {
    seed([done('T-110', { plan, status: 'running', done: undefined }), done('T-111', { plan, status: 'waiting', started: undefined, done: undefined })]);
    register();
    fs.writeFileSync(archiveFile(), '{ broken');
    const a = await add(112, 112);
    expect(a.code, a.err).toBe(0);
    const d = await ravenseat(['set', 'T-112', 'done']);
    expect(d.code, d.err).toBe(0);
    expect(queue().question ?? {}).toEqual({});
    archiveOf(doneTasks(101, 109));
    const s = await ravenseat(['set', 'T-110', 'done']);
    expect(s.code, s.err).toBe(0);
    expect(s.out).toContain(`Plan ${plan} passed its tolerance (factor 1.5): owner question TOL-${plan}. T-111 waits on it`);
    expect(queue().tasks.find((o: { id: string }) => o.id === 'T-111').waiting_on).toEqual([`TOL-${plan}`]);
  });
});

describe('the time log rotation through the CLI', () => {
  it('`ravenseat cost` prints the same before and after the log rotates', async () => {
    seed([done('T-001', { done: ago(3), t_merge: ago(3), merge_commit: 'abc1234' })]);
    const rows = [1, 2, 3].map((n) => ({
      time: ago(3 + n / 10), wave: 'w', track: 'T-001', event: 'done', agent_id: `a${n}`, agent_type: 'track',
      model: 'claude-opus-4-1', input_tokens: 1000 * n, output_tokens: 500 * n, cache_read_tokens: 0, cache_creation_tokens: 0,
    }));
    fs.writeFileSync(timeLog(), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const before = await ravenseat(['cost']);
    expect(before.code, before.err).toBe(0);
    // Last written last month: the next write rotates it.
    const lastMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1) - DAY);
    fs.utimesSync(timeLog(), lastMonth, lastMonth);
    expect(TA.rotateIfDue(timeLog(), { mode: 'monthly' }).rotated).toBe(true);
    expect(fs.existsSync(timeLog())).toBe(false);
    expect(TA.archives(timeLog())).toHaveLength(1);
    const after = await ravenseat(['cost']);
    expect(after.code, after.err).toBe(0);
    expect(after.out).toBe(before.out);
  });
});

describe('doctor', () => {
  it('turning either setting off is an INFO line on the history row, never a WARN', async () => {
    fs.writeFileSync(
      configFile(),
      '{\n  "mode": "lite",\n  "history": { "rotateTimeLog": "off", "archiveDoneAfterDays": null }\n}\n',
    );
    const r = await ravenseat(['doctor']);
    const lines = r.out.split('\n').filter((l) => /history/i.test(l));
    expect(lines.join('\n')).toContain('TIME LOG ROTATION OFF');
    expect(lines.join('\n')).toContain('DONE TASKS STAY IN queue.json');
    expect(lines.some((l) => /WARN|FAIL/.test(l))).toBe(false);
  });

  it('a wrong value is named in the config row', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "lite",\n  "history": { "rotateTimeLog": "weekly" }\n}\n');
    const r = await ravenseat(['doctor']);
    expect(r.out).toContain('history.rotateTimeLog must be "monthly" or "off"');
  });
});
