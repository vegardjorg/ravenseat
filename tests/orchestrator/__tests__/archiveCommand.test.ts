// =============================================================
// archiveCommand.test.ts: `ravenseat archive [--dry-run]` and doctor's next-archive line (QUEUE-ARCHIVE-2), against a
// temporary queue, plus lib/queueArchive.js nextPass on its own.
//
//   - --dry-run lists what would move and writes nothing (not even the first-seen stamps);
//   - the real run moves the due tasks through the queue write, and info still finds them (read-only);
//   - doctor prints "next archive pass moves N task(s) on <date>" when nothing is due yet;
//   - nextPass: off, due now, the first date and how many become due that day.
//
// The command runs as `node cli/archive.mjs archive ...` (the argv shape queue.mjs gives it), so the test does not
// depend on the queue.mjs dispatch line.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QA = require('../../../plugin/scripts/orchestrator/lib/queueArchive.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const QUEUE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const ARCHIVE = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'archive.mjs');
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
let root = '';
let env: NodeJS.ProcessEnv = {};
const folder = () => path.join(root, 'q');
const configFile = () => path.join(root, 'queue.config.json');
const queueFile = () => path.join(folder(), 'queue.json');
const archiveFile = () => path.join(folder(), 'queue-archive.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const queue = (): any => JSON.parse(fs.readFileSync(queueFile(), 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ids = (q: any) => q.tasks.map((t: any) => t.id);

/** Runs a script async (spawnSync blocks the vitest worker on a loaded machine). */
const run = (script: string, args: string[]) =>
  new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const p = spawn(process.execPath, [script, ...args], { cwd: root, env });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => resolve({ code, out, err }));
  });
const ravenseat = (args: string[]) => run(QUEUE, args);
const archive = (args: string[]) => run(ARCHIVE, ['archive', ...args]);

const done = (id: string, o: Record<string, unknown> = {}) => ({
  id, title: `Task ${id}`, class: 'K', domain: 'general', status: 'done', value: 5, content_min: 30,
  added_at: ago(120), started: ago(101), done: ago(100), depends_on: [], ...o,
});

/** The queue after init, with these tasks and these first-seen times (days ago). */
function seed(tasks: object[], seen: Record<string, number>) {
  const q = queue();
  q.tasks = tasks;
  q.terminal_since = Object.fromEntries(Object.entries(seen).map(([id, d]) => [id, ago(d)]));
  fs.writeFileSync(queueFile(), JSON.stringify(q, null, 2));
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-archive-cmd-'));
  env = {
    ...process.env,
    QUEUE_ROOT: root,
    QUEUE_FOLDER: folder(),
    QUEUE_CONFIG: configFile(),
    QUEUE_TIME_LOG: path.join(root, 'times.jsonl'),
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

describe('ravenseat archive', () => {
  it('--dry-run moves nothing; the real run moves the due task and info still finds it', async () => {
    seed([done('OLD'), done('NEW', { done: ago(2) })], { OLD: 90 });
    const text = fs.readFileSync(queueFile(), 'utf8');

    const dry = await archive(['--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toContain('Archive would move 1 task(s) to queue-archive.json: OLD');
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe(text);
    expect(fs.existsSync(archiveFile())).toBe(false);

    const real = await archive([]);
    expect(real.code, real.err).toBe(0);
    expect(real.out).toContain('Archive moved 1 task(s) to queue-archive.json: OLD');
    // NEW was stamped now by this write: it becomes due 30 days from now.
    expect(real.out).toMatch(/Next: next archive pass moves 1 task\(s\) on \d{4}-\d{2}-\d{2}/);
    const q = queue();
    expect(ids(q)).toEqual(['NEW']);
    expect(q.archived).toEqual({ OLD: 'done' });
    expect(JSON.parse(fs.readFileSync(archiveFile(), 'utf8')).tasks.map((t: { id: string }) => t.id)).toEqual(['OLD']);

    const info = await ravenseat(['info', 'OLD']);
    expect(info.code, info.err).toBe(0);
    expect(info.out).toMatch(/^ARCHIVED \(read-only\): OLD is done/);

    const again = await archive(['--json']);
    expect(again.code, again.err).toBe(0);
    const j = JSON.parse(again.out);
    expect(j).toMatchObject({ ok: true, dryRun: false, days: 30, moved: [] });
    expect(j.next.count).toBe(1);
  });

  it('says it is off when the setting is null, and writes nothing', async () => {
    fs.writeFileSync(configFile(), '{\n  "mode": "lite",\n  "history": { "archiveDoneAfterDays": null }\n}\n');
    seed([done('OLD')], { OLD: 90 });
    const text = fs.readFileSync(queueFile(), 'utf8');
    const r = await archive([]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('Archiving is off');
    expect(fs.readFileSync(queueFile(), 'utf8')).toBe(text);
  });
});

describe('doctor: the next archive pass', () => {
  it('names how many tasks move and on which date', async () => {
    seed([done('A', { done: ago(1) }), done('B', { done: ago(1) })], { A: 3, B: 3 });
    const r = await ravenseat(['doctor']);
    const day = new Date(Date.now() + 29 * DAY).toISOString().slice(0, 10);
    expect(r.out).toContain(`next archive pass moves 2 task(s) on ${day}`);
  });
});

describe('nextPass', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  const at = (d: string) => new Date(Date.parse(d)).toISOString();
  it('off, nothing, due now, and the first date with its count', () => {
    expect(QA.nextPass({ tasks: [] }, { days: null, now })).toEqual({ off: true });
    expect(QA.nextPass({ tasks: [] }, { days: 30, now })).toEqual({ count: 0 });
    const q = {
      tasks: [
        { id: 'A', status: 'done', done: at('2026-10-01T00:00:00Z') },
        { id: 'B', status: 'done', done: at('2026-12-01T00:00:00Z') },
        { id: 'C', status: 'cancelled', done: at('2026-12-01T09:00:00Z') },
        { id: 'D', status: 'done', done: at('2026-12-02T00:00:00Z') },
        { id: 'G', status: 'done', labels: ['gate'], done: at('2026-10-01T00:00:00Z') },
      ],
      terminal_since: { A: at('2026-11-01T00:00:00Z'), B: at('2026-12-01T00:00:00Z'), C: at('2026-12-01T00:00:00Z'), D: at('2026-12-02T00:00:00Z'), G: at('2026-10-01T00:00:00Z') },
    };
    expect(QA.nextPass(q, { days: 30, now })).toEqual({ now: 1, ids: ['A'] });
    q.tasks.shift();
    // B and C become due on 2026-12-31 (C was touched later that day), D a day later.
    expect(QA.nextPass(q, { days: 30, now })).toEqual({ at: '2026-12-31T00:00:00.000Z', count: 2, ids: ['B', 'C'] });
    expect(QA.nextPassText(QA.nextPass(q, { days: 30, now }))).toBe('next archive pass moves 2 task(s) on 2026-12-31');
    // An unstamped finished task counts as seen now.
    expect(QA.nextPass({ tasks: [{ id: 'X', status: 'done', done: at('2026-01-01T00:00:00Z') }] }, { days: 7, now }))
      .toMatchObject({ at: '2026-12-18T12:00:00.000Z', count: 1 });
  });
});
