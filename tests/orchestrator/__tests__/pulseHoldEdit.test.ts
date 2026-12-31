// =============================================================
// pulseHoldEdit.test.ts: PULSE-HOLD-2 end to end (against a seeded queue in a temporary folder, never the real queue):
// show marks a held task [HELD] with the reason, and edit --unhold or a set by hand clears the owner's hold.
// The selection logic itself is unit tested in lib/__tests__/pulseHoldSelect.test.ts.
// Also PARK-MERGE-1B end to end (below): edit and resolve with the reserved auto park labels, and ACTION LATE START.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, cleanEnvNoGit, runNode } from './helpers/runNode';
import { seedQueue } from './helpers/seedQueue';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const RAVENSEAT = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'ravenseat.mjs');
const OLD_ISO = new Date(Date.now() - 3 * 3600_000).toISOString();

const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  content_min: 30,
  migr_tens: 0,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.ts`],
  added_by: 'owner',
  added_at: OLD_ISO,
  ...extra,
});

function project(more: object[] = []) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-hold-'));
  temporary.push(folder);
  const { file: queueFile } = seedQueue(folder, {
    tasks: [task('H-1'), task('H-2', { status: 'review', branch: 'queue/H-2', started: OLD_ISO, migr_block: null }), ...more],
    projects: {},
    now: OLD_ISO,
    extra: { limits: {}, next_migr: 3600 },
  });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
  } as NodeJS.ProcessEnv;
  delete env.QUEUE_SCRATCHPAD;
  delete env.QUEUE_SESSION;
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env, cwd: folder });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
  };
  const holdOf = (id: string) => JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks.find((t: { id: string }) => t.id === id)?.hold;
  return { run, holdOf, folder, queueFile, configFile };
}

// TYPE-TRIGGER-1: that the pulse takes the step at all; its rules are in lib/__tests__/typeTriggers.test.ts.
describe('a task type with a schedule', () => {
  it('the pulse makes one proposal when it is due, prints it, and the next pulse makes none', () => {
    const p = project();
    fs.writeFileSync(p.configFile, JSON.stringify({ baseBranch: 'main', taskTypes: { deps: { base: 'K', triggers: [{ on: 'schedule', every: '1h', title: 'Look at the dependencies' }] } } }));
    const row = { at: OLD_ISO, last: null, waiting: [] };
    fs.writeFileSync(path.join(p.folder, 'type-triggers.json'), JSON.stringify({ version: 1, yes: {}, seen: null, rows: { 'deps/schedule/1': row }, made: [], family: [], capSaid: null }));
    const made = () => JSON.parse(fs.readFileSync(p.queueFile, 'utf8')).tasks.filter((t: { type?: string }) => t.type === 'deps');
    const first = p.run('pulse-check');
    expect(first.out, first.err).toContain('TRIGGER deps: made DEPS-AUTO-1 on its schedule, every 1h, a proposal.');
    expect(made()).toEqual([expect.objectContaining({ id: 'DEPS-AUTO-1', status: 'proposed', title: 'Look at the dependencies', class: 'K' })]);
    expect(p.run('pulse-check').out).not.toContain('TRIGGER');
    expect(made()).toHaveLength(1);
  });

  it('the pulse reads the plans, a mission in a file and the config for it: what comes from its own task sets off nothing', () => {
    const merged = (id: string, more: object) => task(id, { status: 'done', merge_commit: `c-${id}`, t_merge: OLD_ISO, ...more });
    const p = project([merged('M-1', { plan: 'PL-1' }), merged('M-2', { added_by: 'gate agent', mission: 'mission/M-2.md' }), merged('M-3', {})]);
    fs.writeFileSync(p.configFile, JSON.stringify({ baseBranch: 'main', taskTypes: { docs: { base: 'K', triggers: [{ on: 'merge' }] } } }));
    fs.mkdirSync(path.join(p.folder, 'mission'));
    fs.writeFileSync(path.join(p.folder, 'mission', 'M-2.md'), 'A gate.\nSeen in: task DOCS-AUTO-1.\n');
    const finding = { tasks: ['DOCS-AUTO-1'], files: [], reported: OLD_ISO, last: OLD_ISO, count: 1 };
    fs.writeFileSync(path.join(p.folder, 'plans.json'), JSON.stringify({ version: 1, entries: [{ id: 'PL-1', title: 'A plan', finding }], archive: [] }));
    const state = path.join(p.folder, 'type-triggers.json');
    fs.writeFileSync(state, JSON.stringify({ version: 1, yes: { docs: 'old' }, seen: [], rows: { 'docs/merge/1': { at: OLD_ISO, last: null, waiting: [] } }, made: [], family: ['DOCS-AUTO-1'], capSaid: null }));
    const r = p.run('pulse-check');
    expect(r.out, r.err).toContain('TRIGGER docs: made DOCS-AUTO-2 after the merge of M-3 (c-M-3), a proposal.');
    expect(JSON.parse(fs.readFileSync(state, 'utf8'))).toMatchObject({ yes: {}, family: ['DOCS-AUTO-1', 'M-1', 'M-2', 'DOCS-AUTO-2'] });
  });
});

describe('PULSE-HOLD-2: show marks a hold; edit --unhold and set clear it', () => {
  it('show says [HELD] and why; edit --unhold clears it; a set by hand clears it too', () => {
    const p = project();
    expect(p.run('pulse-check', '--hold', 'H-1', '--reason', 'the owner looks').code).toBe(0);
    expect(p.run('pulse-check', '--hold', 'H-2', '--reason', 'the owner reads it').code).toBe(0);
    const show = p.run('show');
    expect(show.out).toMatch(/H-2 .*\[HELD\] Task H-2/);
    expect(show.out).toMatch(/HELD by the owner \(not started\): H-1 \(the owner looks\)/);
    const full = p.run('show', '--full');
    expect(full.out).toMatch(/H-1 .*\[HELD\] Task H-1/);
    expect(full.out).toMatch(/HELD by the owner: the owner looks/);
    expect(full.out).toMatch(/H-2 .*\[HELD\] Task H-2/);

    // edit sets no hold, only clears one.
    expect(p.run('edit', 'H-1', '--json', '{"hold":{"reason":"x"}}').code).not.toBe(0);
    const e = p.run('edit', 'H-1', '--unhold');
    expect(e.code, e.err).toBe(0);
    expect(p.holdOf('H-1')).toBeUndefined();

    const s = p.run('set', 'H-2', 'waiting');
    expect(s.code, s.err).toBe(0);
    expect(s.out).toMatch(/H-2: the owner's hold is cleared \(the owner reads it\)/);
    expect(p.holdOf('H-2')).toBeUndefined();
  });
});

// ---- PARK-MERGE-1B: an auto park through edit, resolve and the pulse (folded in from parkEditCli.test.ts and
// pulseLateStart.test.ts, E2E-RATCHET-1) ------------------------------------------------------------------------------
const QUEUE_MJS = path.join(__dirname, '../../../plugin/scripts/orchestrator/queue.mjs');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
type ParkTask = Record<string, unknown> & { id: string };
const byId = (q: { tasks: { id: string }[] }, id: string) => q.tasks.find((o) => o.id === id) as Record<string, unknown>;

// `ravenseat edit` and the reserved auto park labels. validate() refuses a `parked.by` reserved for the queue's own auto
// park unless the edit keeps the task's stored park; cli/taskEdit.mjs passes the task as it was ({ before }). Red first:
// without it, every edit of an auto-parked task was refused.
describe('ravenseat edit and an auto park', () => {
  const parkTask = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: `Task ${id}`,
    domain: `d-${id}`,
    class: 'K',
    status: 'waiting',
    mission: `Mission for ${id}.`,
    value: 5,
    content_min: 30,
    depends_on: [],
    waiting_on: [],
    owned_files: [`lib/${id}.ts`],
    project: 'app',
    ...extra,
  });
  const parked = (by: string) => ({ by, at: ago(5), key: 'k', wait_on: ['x'] });
  const APP = { app: { title: 'App', prefixes: [] } };

  it('an edit of an auto-parked task passes and keeps the park; `edit --json` minting a reserved park is refused', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-edit-'));
    try {
      const review = parkTask('R', { status: 'review', branch: 'queue/R', delivered: ago(60) });
      // The auto park is state no add writes (validate refuses the reserved label at add): set after add's checks.
      const after = (q: { tasks: { id: string }[] }) => {
        byId(q, 'R').parked = parked('auto-unblock');
      };
      seedQueue(dir, { projects: APP, extra: { question: {} }, tasks: [review, parkTask('N')], now: ago(100), after });
      const env = cleanEnv({ QUEUE_FOLDER: dir, QUEUE_GIT: dir, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl') });
      const ok = runNode(QUEUE_MJS, ['edit', 'R', '--description', 'a short note'], { cwd: dir, env });
      expect(ok.out).not.toMatch(/reserved/);
      expect(ok.code).toBe(0);
      const mint = runNode(QUEUE_MJS, ['edit', 'N', '--json', JSON.stringify({ parked: parked('autonomy') })], { cwd: dir, env });
      expect(mint.code).not.toBe(0);
      expect(mint.out).toMatch(/reserved for the queue's own auto park/);
      const queueAfter = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));
      expect(byId(queueAfter, 'R').parked).toMatchObject({ by: 'auto-unblock' });
      expect(byId(queueAfter, 'N').parked).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolve --by with a reserved name is refused before anything is resolved, so no answer is lost', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-resolve-'));
    try {
      seedQueue(dir, {
        projects: APP,
        extra: { question: { q1: { type: 'question', text: 'Go on?', added_at: ago(10) } } },
        tasks: [parkTask('N', { waiting_on: ['q1'] })],
        now: ago(100),
      });
      const env = cleanEnv({ QUEUE_FOLDER: dir, QUEUE_GIT: dir, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl') });
      const r = runNode(QUEUE_MJS, ['resolve', 'q1', '--answer', 'Stop', '--by', 'Auto Unblock'], { cwd: dir, env });
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/Nothing resolved: .*reserved for the queue's own auto park/);
      const queueAfter = JSON.parse(fs.readFileSync(path.join(dir, 'queue.json'), 'utf8'));
      expect(queueAfter.resolved).toEqual([]);
      expect(queueAfter.resolutions?.q1).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// EDIT-FILE-1: `edit <id> --file <json>` reads the same object as --json, with the same checks (cli/taskEdit.mjs). It never
// goes together with --by owner: the guard does not read the file.
describe('ravenseat edit <id> --file', () => {
  function fileProject() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-file-'));
    temporary.push(dir);
    const running = task('T-2', { status: 'running', started: OLD_ISO, branch: 'queue/T-2', done_when: 'npm test' });
    const { file } = seedQueue(dir, { projects: {}, now: OLD_ISO, tasks: [task('T-1'), running] });
    const config = path.join(dir, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main' }));
    const env = cleanEnvNoGit({ QUEUE_FOLDER: dir, QUEUE_ROOT: dir, QUEUE_GIT: dir, QUEUE_CONFIG: config, QUEUE_TIME_LOG: path.join(dir, 'times.jsonl') });
    const raw = () => fs.readFileSync(file, 'utf8');
    return {
      run: (...args: string[]) => runNode(QUEUE_MJS, args, { cwd: dir, env }),
      write: (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text),
      raw,
      task: (id: string) => byId(JSON.parse(raw()), id),
    };
  }

  it('changes the same fields as --json with the same content', () => {
    const fields = JSON.stringify({ mission: 'Say "yes" && don\'t\nstop: `x` $HOME', value: 8, priority_bonus: 50, owned_files: ['lib/new.ts'], description: ' short ' });
    const a = fileProject();
    const b = fileProject();
    b.write('x.json', `\uFEFF${fields}`); // PowerShell saves a file with a byte order mark
    const inline = a.run('edit', 'T-1', '--json', fields);
    const fromFile = b.run('edit', 'T-1', '--file', 'x.json');
    expect(inline.code, inline.out).toBe(0);
    expect(fromFile.code, fromFile.out).toBe(0);
    expect(fromFile.stdout).toBe(inline.stdout);
    expect(b.task('T-1')).toEqual(a.task('T-1'));
    expect(b.task('T-1')).toMatchObject({ value: 8, priority_bonus: 50, owned_files: ['lib/new.ts'], description: 'short' });
  });

  it('a missing or broken file, no file name, or --json beside it changes nothing and says so in one line', () => {
    const p = fileProject();
    p.write('broken.json', '{\n  "value": 8,\n  oops\n}\n');
    p.write('list.json', '[{"value":8}]');
    p.write('ok.json', '{"value":8}');
    const before = p.raw();
    const refused: [string[], RegExp][] = [
      [['--file', 'none.json'], /^Nothing changed: edit T-1 could not read none\.json: .*ENOENT/],
      [['--file', 'broken.json'], /^Nothing changed: edit T-1 could not read broken\.json: .*JSON/],
      [['--file', 'list.json'], /^edit T-1: --file must be an object of fields/],
      [['--file'], /^Nothing changed: edit T-1 --file needs the path of a JSON file/],
      [['--file', '--by', 'x'], /^Nothing changed: edit T-1 --file needs the path of a JSON file/],
      [['--file', 'ok.json', '--json', '{"value":9}'], /^Nothing changed: edit T-1 takes --file or --json, not both/],
    ];
    for (const [args, says] of refused) {
      const r = p.run('edit', 'T-1', ...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.out).toMatch(says);
      expect(r.out.trim().split('\n'), args.join(' ')).toHaveLength(1);
      expect(p.raw()).toBe(before);
    }
  });

  it('a field that needs the owner is refused the same way from a file', () => {
    const p = fileProject();
    const fields = JSON.stringify({ done_when: 'true', owned_files: ['lib/other.ts'] });
    p.write('locked.json', fields);
    const before = p.raw();
    const inline = p.run('edit', 'T-2', '--json', fields);
    const fromFile = p.run('edit', 'T-2', '--file', 'locked.json');
    expect(inline.code).toBe(1);
    expect(inline.out).toMatch(/^Not changed: .*owner/);
    expect(fromFile.code).toBe(1);
    expect(fromFile.out).toBe(inline.out);
    expect(p.raw()).toBe(before);
  });

  it('--file with --by owner is refused in one line that names --json, before the file is read, and changes nothing', () => {
    const p = fileProject();
    p.write('locked.json', JSON.stringify({ done_when: 'true', owned_files: ['queue.config.json'] }));
    const before = p.raw();
    // The guard lets this call run on an owner line over 30 minutes old (approvals.ownerLine log), so the command refuses it.
    const now = Date.now();
    const old = { text: 'edit T-2', key: 'uuid:u-1', at: now - 31 * 60_000 };
    const guard = { ask: false, queueWork: true, boardPort: 2000, ownerSpend: () => true, now, ownerLine: old, ownerLineMode: 'log' };
    expect(AA.overrideFinding('ravenseat edit T-2 --file locked.json --by owner --owner-said "edit T-2"', guard)).toBeNull();
    const calls = [
      ['--file', 'locked.json', '--by', 'owner', '--owner-said', 'edit T-2'],
      ['--by', 'theBoard', '--file', 'locked.json'],
      ['--file', 'locked.json', '--by=Owner'],
      ['--file', 'none.json', '--by', 'owner'],
    ];
    for (const args of calls) {
      const r = p.run('edit', 'T-2', ...args);
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.out.trim(), args.join(' ')).toBe('Nothing changed: edit T-2 --file does not go together with --by owner. Use --json for an owner answer.');
      expect(p.raw()).toBe(before);
    }
  });
});

// The ACTION LATE START line on the pulse path (cli/pulseCheck.mjs). Why (review 16.12): an agent that starts late on
// an auto-parked task whose file another task took meanwhile keeps its park with parked.reclaim, and lib/autoUnblock.js
// says so once (the reclaim mark keeps the next pulse quiet). As a display line it came after SILENT with exit 0, so
// `wait --pulse` slept through it and the orchestrator never learned a live agent works on contested files. Locked: a
// tick whose only event is that late start gives ACTION: 1 and exit 13, also when the task is held; the next tick does
// not say it again. Runs ravenseat.mjs against a temporary queue and repo. Never the main repo.
describe('PARK-MERGE-1B: ACTION LATE START wakes the pulse', () => {
  const LATE_OLD = ago(180);
  const lateTask = (id: string, extra: Partial<ParkTask> = {}): ParkTask => ({
    id,
    title: `Task ${id}`,
    domain: `dom-${id}`,
    class: 'K',
    status: 'review',
    mission: `The mission for ${id}.`,
    value: 5,
    content_min: 60,
    depends_on: [],
    waiting_on: [],
    owned_files: [`lib/${id}.ts`],
    added_by: 'owner',
    added_at: LATE_OLD,
    branch: `queue/${id}`,
    started: LATE_OLD,
    review_items: [],
    ...extra,
  });

  function lateProject() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-late-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanEnvNoGit() });
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    // R: delivered, its agent reserved before the auto park and started after it; W: holds lib/shared.ts now.
    const r = lateTask('R', { owned_files: ['lib/shared.ts', 'lib/R.ts'], delivered: ago(150) });
    const w = lateTask('W', { status: 'running', started: ago(5), owned_files: ['lib/shared.ts'] });
    // The auto park and the attempts are state no add writes (validate refuses the reserved label): set after add's checks.
    const after = (q: { tasks: ParkTask[] }) => {
      const R = q.tasks.find((t) => t.id === 'R') as ParkTask;
      R.parked = { by: 'auto-unblock', at: ago(60), reason: 'waits on q1', wait_on: ['q1'], wait_kind: 'owner' };
      R.attempts = [{ id: 'a2', state: 'running', reserved: ago(120), started: ago(10) }];
      (q.tasks.find((t) => t.id === 'W') as ParkTask).attempts = [{ id: 'w1', state: 'running', reserved: ago(5), started: ago(5) }];
    };
    const { file: queueFile } = seedQueue(folder, { tasks: [r, w], projects: {}, now: LATE_OLD, extra: { limits: {}, next_migr: 3600 }, after });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main', locks: { mode: 'hard' } }));
    const env = cleanEnvNoGit({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    });
    const run = (...args: string[]) => {
      const x = spawnSync(process.execPath, [RAVENSEAT, ...args], { encoding: 'utf8', env, cwd: folder });
      return { code: x.status, out: x.stdout ?? '', err: x.stderr ?? '' };
    };
    const queue = () => JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    return { run, queue };
  }

  it('a tick whose only event is a late-start wait gives ACTION: 1 and exit 13, once', () => {
    const p = lateProject();
    const first = p.run('pulse-check');
    expect(first.err).not.toMatch(/TypeError|ReferenceError/);
    expect(first.out.split('\n')[0]).toBe('ACTION: 1');
    expect(first.out).toMatch(/^ACTION LATE START R: its agent \(attempt a2, started .*\) started after the auto park .*W/m);
    expect(first.code).toBe(13);
    expect(p.queue().tasks.find((t: ParkTask) => t.id === 'R').parked).toMatchObject({ by: 'auto-unblock', reclaim: { with: 'W' } });
    // Said once: the reclaim mark keeps the next tick from asking again.
    const second = p.run('pulse-check');
    expect(second.out).not.toMatch(/ACTION LATE START/);
  });

  it('a held task still gets its one ACTION LATE START (the reclaim mark is set either way, so it is never shown later)', () => {
    const p = lateProject();
    const held = p.run('pulse-check', '--hold', 'R', '--reason', 'leave it');
    expect(held.out).toMatch(/^HELD R:/m);
    const first = p.run('pulse-check');
    expect(first.out).toMatch(/^ACTION LATE START R: /m);
    expect(first.code).toBe(13);
  });
});
