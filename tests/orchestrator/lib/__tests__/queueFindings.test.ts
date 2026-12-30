// =============================================================
// queueFindings.test.ts: `ravenseat finding`, what a track reports outside its scope (lib/queueFindings.js, cli/finding.mjs).
//
// Locks: a finding lands as an idea in the plan register (PL-FINDING-<n>, priority later, set by agent), linked to the
// reporting task and its project; the same title (case, punctuation and spacing ignored) is deduplicated onto the
// existing entry; a finding counts as new until it is triaged; `orchestrator pulse`, `show` and `state` show the count.
// The CLI runs against a temporary queue folder, never the real queue.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Entry = Record<string, unknown> & {
  id: string;
  title: string;
  finding?: { tasks: string[]; files: string[]; count: number; reported: string; last: string };
};
type Reg = { entries: Entry[]; archive: Record<string, Entry>; changelog: unknown[] };

const FI = require('../../../../plugin/scripts/orchestrator/lib/queueFindings') as {
  findingKey: (t: string) => string;
  nextFindingId: (reg: Reg) => string;
  parseFiles: (raw: string | undefined) => { files: string[]; error: string[] };
  recordFinding: (
    reg: Reg,
    input: { title: string; detail?: string | null; task?: string | null; files?: string[]; project: string },
    ctx?: { projects?: object; now?: string; tasks?: object[] },
  ) => { error: string[]; warnings: string[]; entry?: Entry; created?: boolean; duplicate?: string; finding?: boolean; again?: string };
  isNewFinding: (e: Entry, tasks?: object[]) => boolean;
  findingsSummary: (reg: Reg, tasks?: object[]) => { new: number; ids: string[] };
  findingsLine: (s: { new: number; ids: string[] }, ravenseat?: string) => string | null;
  findingRows: (reg: Reg, tasks?: object[], o?: { all?: boolean }) => { id: string; causes: string[]; named_by: string[] }[];
};
const P = require('../../../../plugin/scripts/orchestrator/lib/queuePlan') as {
  emptyRegister: () => Reg;
  validateEntry: (e: object, ctx: object) => { error: string[] };
  editEntry: (reg: Reg, id: string, field: object, ctx?: object) => { error: string[] };
  prioritize: (reg: Reg, ids: string[], o: object, ctx?: object) => { error: string[]; changed: string[]; unchanged: string[] };
  verify: (reg: Reg, id: string, o: object, ctx?: object) => { error: string[] };
  combineTogether: (reg: Reg, to: string, from: string[]) => { error: string[] };
};

const PROJECTS = { app: { title: 'App', prefixes: ['A-'] }, web: { title: 'Web', prefixes: ['W-'] } };

describe('queueFindings (pure)', () => {
  it('normalizes titles for the duplicate check', () => {
    expect(FI.findingKey('  The Login  form: leaks the e-mail!! ')).toBe('the login form leaks the e mail');
    expect(FI.findingKey('Café crash')).toBe(FI.findingKey('cafe CRASH'));
  });

  it('a new finding is an idea, priority later as an agent, with the task, the files and the next id', () => {
    const reg = P.emptyRegister();
    reg.archive['PL-FINDING-4'] = { id: 'PL-FINDING-4', title: 'old' }; // ids are never reused
    const r = FI.recordFinding(
      reg,
      { title: 'Date parsing ignores the time zone', detail: 'utils/date.js line 40', task: 'A-1', files: ['utils/date.js'], project: 'app' },
      { projects: PROJECTS, now: '2026-11-02T10:00:00.000Z' },
    );
    expect(r.error).toEqual([]);
    expect(r.created).toBe(true);
    expect(r.entry).toMatchObject({
      id: 'PL-FINDING-5',
      title: 'Date parsing ignores the time zone',
      summary: 'utils/date.js line 40',
      project: 'app',
      priority: 'later',
      priority_set_by: 'agent',
      maturity: 'idea',
      finding: { tasks: ['A-1'], files: ['utils/date.js'], count: 1, reported: '2026-11-02T10:00:00.000Z' },
    });
    expect(P.validateEntry(r.entry!, { projects: PROJECTS }).error).toEqual([]);
    expect(FI.findingsSummary(reg)).toEqual({ new: 1, ids: ['PL-FINDING-5'] });
    expect(FI.findingsLine(FI.findingsSummary(reg))).toBe(
      'FINDINGS: 1 new from the tracks, not triaged (PL-FINDING-5): ravenseat finding list',
    );
    expect(FI.findingsLine({ new: 0, ids: [] })).toBeNull();
  });

  it('the same title again adds the task and files to the entry instead of a new one', () => {
    const reg = P.emptyRegister();
    FI.recordFinding(reg, { title: 'Flaky test in cart', task: 'A-1', files: ['a.ts'], project: 'app' }, { projects: PROJECTS });
    const again = FI.recordFinding(
      reg,
      { title: 'flaky TEST in cart.', task: 'W-2', files: ['a.ts', 'b.ts'], project: 'web' },
      { projects: PROJECTS, now: '2026-11-02T12:00:00.000Z' },
    );
    expect(again).toMatchObject({ duplicate: 'PL-FINDING-1', finding: true });
    expect(reg.entries).toHaveLength(1);
    expect(reg.entries[0].finding).toMatchObject({ tasks: ['A-1', 'W-2'], files: ['a.ts', 'b.ts'], count: 2, last: '2026-11-02T12:00:00.000Z' });
    // A plan entry that is not a finding with the same title: matched, and left alone.
    reg.entries.push({ id: 'PL-X-1', title: 'Export to CSV', project: 'app', priority: 'now', maturity: 'planned' });
    const known = FI.recordFinding(reg, { title: 'export to csv', task: 'A-1', project: 'app' }, { projects: PROJECTS });
    expect(known).toMatchObject({ duplicate: 'PL-X-1', finding: false });
    expect(reg.entries.find((p) => p.id === 'PL-X-1')).not.toHaveProperty('finding');
  });

  describe('SCAN-QUEUE-1: reported again after it was closed', () => {
    const T2 = '2026-11-05T12:00:00.000Z';
    const start = () => {
      const reg = P.emptyRegister();
      FI.recordFinding(reg, { title: 'Slow query', detail: 'first', task: 'A-1', project: 'app' }, { projects: PROJECTS });
      return reg;
    };
    const again = (reg: Reg, tasks: object[], detail = 'second') =>
      FI.recordFinding(reg, { title: 'slow query', detail, task: 'A-2', project: 'app' }, { projects: PROJECTS, tasks, now: T2 });
    const fix = (id: string, status: string, x: object = {}) => ({ id, status, plan: 'PL-FINDING-1', ...x });

    it('after a drop it is new again, with the new detail and its date, and still a valid entry', () => {
      const reg = start();
      const drop = { priority: 'drop', drop_reason: 'Not a problem.', priority_reason: 'Checked.' };
      expect(P.editEntry(reg, 'PL-FINDING-1', drop, { projects: PROJECTS, role: 'owner' }).error).toEqual([]);
      expect(again(reg, [])).toMatchObject({ duplicate: 'PL-FINDING-1', finding: true, again: 'it was dropped (Not a problem.)' });
      expect(FI.findingsSummary(reg, []).ids).toEqual(['PL-FINDING-1']);
      expect(reg.entries[0].summary).toBe('first\n\nReported again 2026-11-05 by A-2, after it was dropped (Not a problem.): second');
      expect(reg.entries[0].finding).toMatchObject({ count: 2, tasks: ['A-1', 'A-2'] });
      expect(P.validateEntry(reg.entries[0], { projects: PROJECTS }).error).toEqual([]);
    });

    it('after its fix tasks are done it is new again, until a new task is linked, and so on for the next fix', () => {
      const reg = start();
      const done = [fix('A-8', 'done'), fix('A-9', 'done')];
      expect(again(reg, done).again).toBe('A-8, A-9');
      expect(FI.findingsSummary(reg, done).new).toBe(1);
      // Still new: the next report only counts.
      expect(again(reg, done, 'third').again).toBeUndefined();
      expect(reg.entries[0].summary).not.toContain('third');
      expect(FI.findingsSummary(reg, [...done, fix('A-10', 'waiting')]).new).toBe(0);
      expect(again(reg, [...done, fix('A-10', 'done')]).again).toBe('A-10');
    });

    it('failure path: a fix task still open, also inside a pack: only the counter rises', () => {
      const open = [
        [fix('A-8', 'done'), fix('A-9', 'waiting')],
        [fix('A-9', 'cancelled'), { id: 'A-S1', status: 'running', merged_from: ['A-9', 'A-7'] }],
      ];
      for (const tasks of open) {
        const reg = start();
        expect(again(reg, tasks).again).toBeUndefined();
        expect(FI.findingsSummary(reg, tasks).new).toBe(0);
        expect(reg.entries[0]).toMatchObject({ summary: 'first', finding: { count: 2 } });
      }
      const dropped = start();
      Object.assign(dropped.entries[0], { priority: 'drop', drop_reason: 'x' });
      expect(again(dropped, open[0]).again).toBeUndefined();
      const packDone =[fix('A-9', 'cancelled'), { id: 'A-S1', status: 'done', merged_from: ['A-9', 'A-7'] }];
      expect(again(start(), packDone).again).toBe('A-9');
    });
  });

  describe('SCAN-HIST-1: kept for later, covered, combined, and named by a finished task', () => {
    const report = (reg: Reg, title: string, task: string, x: object = {}, tasks: object[] = []) =>
      FI.recordFinding(reg, { title, task, project: 'app', ...x }, { projects: PROJECTS, tasks });
    const start = (...titles: string[]) => {
      const reg = P.emptyRegister();
      for (const t of titles) report(reg, t, 'A-1');
      return reg;
    };
    const ONE = 'PL-FINDING-1';

    it.each(['agent', 'owner'])('later said by the %s takes it off the list; reported again only the counter rises', (role) => {
      const reg = start('Slow query');
      const keep = () => P.prioritize(reg, [ONE], { priority: 'later', reason: 'Rare.' }, { role, projects: PROJECTS });
      expect(keep()).toMatchObject({ error: [], changed: [ONE] });
      expect(FI.findingsSummary(reg).new).toBe(0);
      expect(keep().unchanged).toEqual([ONE]);
      expect(report(reg, 'slow query', 'A-2').again).toBeUndefined();
      expect(FI.findingsSummary(reg).new).toBe(0);
      expect(reg.entries[0].finding?.count).toBe(2);
    });

    it('COVERED and the board\'s Keep take it off the list, NOT COVERED does not; a covered one reported again is new', () => {
      const after = (findings: string) => {
        const reg = start('Slow query');
        expect(P.verify(reg, ONE, { findings }, { projects: PROJECTS }).error).toEqual([]);
        return reg;
      };
      expect(FI.findingsSummary(after('NOT COVERED: nothing yet')).new).toBe(1);
      expect(FI.findingsSummary(after('Kept at plan cleanup on the board: ...')).new).toBe(0);
      const reg = after('COVERED: src/db.js:4');
      expect(FI.findingsSummary(reg).new).toBe(0);
      expect(report(reg, 'slow query', 'A-2').again).toBe('it was marked covered (COVERED: src/db.js:4)');
      expect(FI.findingsSummary(reg).new).toBe(1);
      expect(reg.entries[0]).not.toHaveProperty('verified');
    });

    it('combine keeps the tasks, files, causes and count of both; the other title counts on it, and its tasks still link', () => {
      const reg = P.emptyRegister();
      report(reg, 'Slow query', 'A-1', { files: ['a.js'], causes: ['A-7'] });
      report(reg, 'Query is slow', 'A-2', { files: ['a.js', 'b.js'], causes: ['A-8'] });
      report(reg, 'Query is slow', 'A-3');
      expect(P.combineTogether(reg, ONE, ['PL-FINDING-2']).error).toEqual([]);
      const both = { tasks: ['A-1', 'A-2', 'A-3'], files: ['a.js', 'b.js'], causes: ['A-7', 'A-8'] };
      expect(reg.entries[0].finding).toMatchObject({ ...both, count: 3 });
      expect(P.validateEntry(reg.entries[0], { projects: PROJECTS }).error).toEqual([]);
      expect(report(reg, 'query is SLOW', 'A-1')).toMatchObject({ duplicate: ONE, finding: true });
      expect(reg.entries).toHaveLength(1);
      expect(reg.entries[0].finding?.count).toBe(4);
      expect(FI.findingsSummary(reg, [{ id: 'A-9', status: 'waiting', plan: 'PL-FINDING-2' }]).new).toBe(0);
    });

    it('combined into a plan: the plan is no new finding, and a report after it is built does not reset the plan', () => {
      const reg = start('Slow query');
      reg.entries.push({ id: 'PL-X-1', title: 'Faster pages', project: 'app', priority: 'later', priority_set_by: 'agent', maturity: 'idea' });
      expect(P.combineTogether(reg, 'PL-X-1', [ONE]).error).toEqual([]);
      expect(reg.entries[0].finding).toMatchObject({ tasks: ['A-1'], count: 1 });
      expect(FI.findingsSummary(reg).new).toBe(0);
      expect(report(reg, 'slow query', 'A-2').duplicate).toBe('PL-X-1');
      const plan = JSON.stringify(reg.entries[0]);
      expect(report(reg, 'slow query', 'A-3', {}, [{ id: 'A-9', status: 'done', plan: 'PL-X-1' }]).entry?.id).toBe('PL-FINDING-2');
      expect(JSON.stringify(reg.entries[0])).toBe(plan);
    });

    it('a closed plan with the same title as an open finding: the report counts on the open one', () => {
      const reg = start('Slow query');
      reg.entries.push({ id: 'PL-X-1', title: 'Faster pages', project: 'app', priority: 'later', priority_set_by: 'agent', maturity: 'idea' });
      expect(P.combineTogether(reg, 'PL-X-1', [ONE]).error).toEqual([]);
      reg.entries[0].title = 'Slow query';
      const built = [{ id: 'A-9', status: 'done', plan: 'PL-X-1' }];
      expect(report(reg, 'slow query', 'A-2', {}, built)).toMatchObject({ created: true, entry: { id: 'PL-FINDING-2' } });
      expect(report(reg, 'slow query', 'A-3', {}, built)).toMatchObject({ duplicate: 'PL-FINDING-2', finding: true });
      expect(reg.entries.map((p) => p.id)).toEqual(['PL-X-1', 'PL-FINDING-2']);
    });

    it('named_by: the finished tasks that name a new finding in the title or mission, by its whole id', () => {
      const reg = start('Slow query', 'Lost row');
      for (let i = 3; i <= 10; i++) report(reg, `Other ${i}`, 'A-1');
      const tasks = [
        { id: 'A-8', status: 'done', title: 'Fix PL-FINDING-10', mission: 'm' },
        { id: 'A-9', status: 'done', title: 't', mission: 'See PL-FINDING-2, then PL-FINDING-2.' },
        { id: 'A-10', status: 'waiting', title: 'PL-FINDING-1', mission: 'm' },
      ];
      const named = () => FI.findingRows(reg, tasks, { all: true }).filter((r) => r.named_by.length).map((r) => [r.id, r.named_by]);
      expect(named()).toEqual([['PL-FINDING-2', ['A-9']], ['PL-FINDING-10', ['A-8']]]);
      P.prioritize(reg, ['PL-FINDING-2'], { priority: 'later' }, { role: 'owner', projects: PROJECTS });
      expect(named()).toEqual([['PL-FINDING-10', ['A-8']]]);
    });
  });

  it('causes: the merged task(s) a finding is a defect of, kept apart from the reporting task and merged on a duplicate', () => {
    const reg = P.emptyRegister();
    const first = FI.recordFinding(reg, { title: 'Off by one', task: 'W-2', causes: ['A-1', 'A-1'], project: 'app' }, { projects: PROJECTS });
    expect(first.entry.finding).toMatchObject({ tasks: ['W-2'], causes: ['A-1'] });
    FI.recordFinding(reg, { title: 'off by ONE', task: 'W-3', causes: ['B-1'], project: 'app' }, { projects: PROJECTS });
    expect(reg.entries[0].finding.causes).toEqual(['A-1', 'B-1']);
    // Without --cause no field is written (older findings look the same), and the list row has an empty list.
    const plain = FI.recordFinding(reg, { title: 'Another', task: 'W-2', project: 'app' }, { projects: PROJECTS });
    expect(plain.entry.finding).not.toHaveProperty('causes');
    expect(FI.findingRows(reg, [], { all: true }).map((r: { causes: string[] }) => r.causes)).toEqual([['A-1', 'B-1'], []]);
  });

  it('stops being new when triaged: prioritized, matured, dropped or turned into queue tasks', () => {
    const fresh = () => {
      const reg = P.emptyRegister();
      FI.recordFinding(reg, { title: 'Slow query', task: 'A-1', project: 'app' }, { projects: PROJECTS });
      return reg;
    };
    let reg = fresh();
    expect(FI.isNewFinding(reg.entries[0])).toBe(true);
    expect(FI.isNewFinding(reg.entries[0], [{ id: 'A-9', plan: 'PL-FINDING-1' }])).toBe(false);
    expect(P.editEntry(reg, 'PL-FINDING-1', { maturity: 'investigated' }, { projects: PROJECTS }).error).toEqual([]);
    expect(FI.findingsSummary(reg).new).toBe(0);
    reg = fresh();
    const drop = { priority: 'drop', drop_reason: 'Not a problem.', priority_reason: 'Checked: works as intended.' };
    expect(P.editEntry(reg, 'PL-FINDING-1', drop, { projects: PROJECTS }).error).toEqual([]);
    expect(FI.findingsSummary(reg).new).toBe(0);
    // The tool owns the field: plan edit cannot set it.
    expect(P.editEntry(fresh(), 'PL-FINDING-1', { finding: null }, { projects: PROJECTS }).error.join()).toMatch(/finding is set by the tool/);
  });

  it('--files takes relative paths only, deduplicated', () => {
    expect(FI.parseFiles('src/a.ts, ./src/b.ts,src/a.ts,')).toEqual({ files: ['src/a.ts', 'src/b.ts'], error: [] });
    expect(FI.parseFiles('src\\c.ts').files).toEqual(['src/c.ts']);
    expect(FI.parseFiles('/etc/passwd,../x').error).toHaveLength(2);
    expect(FI.parseFiles(undefined)).toEqual({ files: [], error: [] });
    expect(FI.recordFinding(P.emptyRegister(), { title: '  !! ', project: 'app' }).error[0]).toMatch(/title is empty/);
  });
});

// ---- The CLI against a temporary queue folder ----
const QUEUE_MJS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

describe('ravenseat finding (against a temporary queue)', () => {
  it('works in a fresh project with no projects registered, without asking an agent for anything it may not run', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-finding-'));
    temporary.push(folder);
    const { file: queueFile } = seedQueue(folder, { projects: {} });
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const env = cleanEnvNoGit({ QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl') });
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], { encoding: 'utf8', env, cwd: folder });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const projects = () => JSON.parse(fs.readFileSync(queueFile, 'utf8')).projects;
    // A preview writes nothing.
    expect(run('finding', 'Only a look', '--dry').code).toBe(0);
    expect(projects()).toEqual({});
    const first = run('finding', 'No linter in this project', '--detail', 'Why');
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/FINDING PL-FINDING-1: .* \(project general\)/);
    expect(first.out).not.toMatch(/WARNING/);
    expect(Object.keys(projects())).toEqual(['general']);
    // The next one lands in the same project, and it can be triaged.
    expect(run('finding', 'No tests either').out).toMatch(/PL-FINDING-2/);
    expect(run('plan', 'prioritize', 'PL-FINDING-1', 'owner', '--reason', 'Looked at it', '--set-by', 'owner').code).toBe(0);
  });
  it('records, deduplicates, lists, and shows the count in pulse, show and state', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-finding-'));
    temporary.push(folder);
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        projects: PROJECTS,
        resolved: [],
        tasks: [
          { id: 'A-1', title: 'a', domain: 'x', class: 'K', status: 'running', mission: 'm' },
          { id: 'Z-1', title: 'z', domain: 'x', class: 'K', status: 'waiting', mission: 'm' },
          { id: 'A-2', title: 'd', domain: 'x', class: 'K', status: 'done', mission: 'Fixes PL-FINDING-1.' },
          { id: 'A-3', title: 'PL-FINDING-1', domain: 'x', class: 'K', status: 'done', mission: 'm' },
        ],
      }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const env = cleanEnvNoGit({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: folder,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    });
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [QUEUE_MJS, ...args], { encoding: 'utf8', env, cwd: folder });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const reg = () => JSON.parse(fs.readFileSync(path.join(folder, 'plans.json'), 'utf8')) as Reg;

    const first = run('finding', 'Retry loop has no backoff', '--detail', 'net/retry.js', '--task', 'A-1', '--files', 'net/retry.js');
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/^FINDING PL-FINDING-1: "Retry loop has no backoff" from A-1, an idea in the plan register \(project app\)\./m);
    expect(reg().entries[0]).toMatchObject({ project: 'app', finding: { tasks: ['A-1'], files: ['net/retry.js'] } });

    const dup = run('finding', 'retry loop has NO backoff', '--task', 'Z-1', '--project', 'web');
    expect(dup.out).toMatch(/^Already reported as PL-FINDING-1: now 2 report\(s\) from A-1, Z-1\. Nothing new created\.$/m);
    expect(reg().entries).toHaveLength(1);

    // Z-1 has no registered project and there are two: the command asks for --project.
    const which = run('finding', 'Another thing', '--task', 'Z-1');
    expect(which.code).toBe(1);
    expect(which.error).toMatch(/Which project\? Z-1 has no registered project\. Give --project <pid> \(app, web\)/);
    expect(run('finding', 'Some bug', '--task', 'NOPE').error).toMatch(/Unknown task NOPE/);
    expect(run('finding', 'Some bug', '--cause', 'A-1,NOPE').error).toMatch(/Unknown task NOPE \(--cause/);
    expect(run('finding').error).toMatch(/Use: ravenseat finding "<title>"/);

    expect(run('finding', 'Second issue', '--task', 'A-1', '--dry').out).toMatch(/^Preview \(nothing written\): FINDING PL-FINDING-2/m);
    expect(reg().entries).toHaveLength(1);

    const line = /^COUNTS: 1 new finding \(ravenseat finding list\)$/m;
    expect(run('orchestrator', 'pulse', '--session', 'test').out).toMatch(line);
    expect(run('show').out).toMatch(line); // show has its own record, apart from the pulse's
    expect(run('show').out).not.toMatch(/^COUNTS:/m); // the same count in the same session: printed once
    expect(run('show', '--full').out).toMatch(/^FINDINGS: 1 new from the tracks, not triaged \(PL-FINDING-1\): ravenseat finding list$/m);
    expect(JSON.parse(run('state').out).findings).toEqual({ new: 1, ids: ['PL-FINDING-1'] });
    const listed = run('finding', 'list').out;
    expect(listed).toMatch(/^NEW PL-FINDING-1\s+later\s+Retry loop has no backoff from A-1, Z-1 x2$/m);
    // SCAN-HIST-1: once, on one line, also with two finished tasks that name it.
    expect(listed.match(/^Named by a finished task.*$/gm)).toEqual([
      'Named by a finished task, so maybe fixed (1; look, then close): PL-FINDING-1 (A-2, A-3)',
    ]);

    // Triage (drop) through the plan register: no longer new, still listed with --all.
    expect(run('plan', 'prioritize', 'PL-FINDING-1', 'drop', '--reason', 'Backoff is in the client.').code).toBe(0);
    expect(run('show', '--full').out).not.toMatch(/^FINDINGS:/m);
    expect(JSON.parse(run('state').out).findings).toEqual({ new: 0, ids: [] });
    expect(run('finding', 'list').out).toMatch(/^No new findings/m);
    expect(run('finding', 'list', '--all').out).toMatch(/^ {4}PL-FINDING-1\s+drop/m);
    // Reported again after the drop: new again, and the answer says after what.
    expect(run('finding', 'Retry loop has no backoff', '--task', 'A-1', '--detail', 'still there').out).toMatch(
      /^FINDING PL-FINDING-1 reported again after it was dropped \(.*\): new again, now 3 report\(s\) from A-1, Z-1\./m,
    );
    expect(JSON.parse(run('state').out).findings).toEqual({ new: 1, ids: ['PL-FINDING-1'] });
    // Each write is in the plan changelog, so plan undo rolls back the report, then the drop.
    expect(run('plan', 'undo').code).toBe(0);
    expect(JSON.parse(run('state').out).findings.new).toBe(0);
    expect(run('plan', 'undo').code).toBe(0);
    expect(JSON.parse(run('state').out).findings.new).toBe(1);
    // --cause: the merged task(s) the finding is a defect of, saved as finding.causes and shown in the list.
    expect(run('finding', 'Totals are off by one', '--task', 'Z-1', '--cause', 'A-1', '--project', 'app').code).toBe(0);
    expect(reg().entries.find((p) => p.title === 'Totals are off by one')?.finding).toMatchObject({ tasks: ['Z-1'], causes: ['A-1'] });
    expect(run('finding', 'list').out).toMatch(/Totals are off by one from Z-1, caused by A-1$/m);
  }, 120_000);
});

// FINDING-SHOW-1: every natural form of "show this entry" prints what `plan get` prints and writes nothing; a one-word
// title (a mistyped sub-command, an id) is refused, and a title in several words is recorded as before.
describe('showing a finding or plan by its id', () => {
  const setUp = () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-finding-show-'));
    temporary.push(folder);
    seedQueue(folder, { projects: PROJECTS, tasks: [{ id: 'A-1', title: 'a', domain: 'x', class: 'K', status: 'waiting', mission: 'm' }] });
    const config = path.join(folder, 'queue.config.json');
    fs.writeFileSync(config, '{}');
    const env = cleanEnvNoGit({
      QUEUE_FOLDER: folder, QUEUE_CONFIG: config, QUEUE_ROOT: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    });
    const bytes = () => ['plans.json', 'queue.json', 'findings.jsonl'].map((f) => path.join(folder, f)).map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null));
    return { run: runIn(folder, env), bytes, folder };
  };

  it('finding show, finding get, plan show and info print the entry like plan get, and write nothing', async () => {
    const { run, bytes } = setUp();
    const made = await run('finding', 'Retry loop has no backoff', '--detail', 'See net/retry.js', '--project', 'app');
    expect(made.out).toMatch(/^FINDING PL-FINDING-1: "Retry loop has no backoff"/m);
    const before = bytes();
    const id = 'PL-FINDING-1';
    const want = await run('plan', 'get', id);
    expect(want.code, want.out).toBe(0);
    expect(want.out).toContain('See net/retry.js');
    const forms = [
      ['finding', 'show', id], ['finding', 'show', id, '--project', 'app'], ['finding', 'show', '--project', 'app', id],
      ['finding', 'get', id], ['plan', 'show', id], ['info', id], ['show', id],
    ];
    for (const args of forms) expect(await run(...args), args.join(' ')).toEqual(want);
    const json = await run('plan', 'get', id, '--json');
    for (const args of [['finding', 'show', id], ['plan', 'show', '--json', id], ['info', id]]) expect(await run(...args, '--json'), args.join(' ')).toEqual(json);
    // Without an id, plan show is still the list, also with a filter value after a flag; info still finds a task first.
    expect((await run('plan', 'show', '--project', 'app')).out).toMatch(/1 of 1 entries\./);
    expect((await run('plan', 'show', '--priority', 'now', 'later')).out).toMatch(/1 of 1 entries\./);
    expect((await run('info', 'A-1')).out).toMatch(/A-1/);
    expect(bytes()).toEqual(before);
  }, 120_000);

  it('refuses an unknown id, a missing id and a one-word title, and writes nothing', async () => {
    const { run, bytes } = setUp();
    await run('finding', 'Retry loop has no backoff', '--project', 'app');
    const before = bytes();
    const refused: [RegExp, string[]][] = [
      [/PL-NOPE-9/, ['finding', 'show', 'PL-NOPE-9']],
      [/PL-NOPE-9/, ['finding', 'get', 'PL-NOPE-9', '--project', 'app']],
      [/PL-NOPE-9/, ['plan', 'show', 'PL-NOPE-9']],
      [/^Unknown task PL-NOPE-9$/m, ['info', 'PL-NOPE-9']],
      [/^Unknown task app$/m, ['info', 'app']],
      [/PL-FINDING-1 is a plan entry/, ['info', 'PL-FINDING-1', '--field', 'title']],
      [/PL-FINDING-1 is a plan entry/, ['info', 'PL-FINDING-1', '--history']],
      [/^Use: ravenseat finding show <id>/m, ['finding', 'show']],
      [/^Use: ravenseat finding show <id>/m, ['finding', 'show', '--project', 'app']],
      [/^Use: ravenseat finding get <id>/m, ['finding', 'get', '--json']],
      [/one word.*list, show, get, stages, stats, log, lows, outcome/s, ['finding', 'delete', 'PL-FINDING-1', '--project', 'app']],
      [/one word/, ['finding', ' PL-FINDING-1 ', '--project', 'app']],
    ];
    for (const [why, args] of refused) {
      const r = await run(...args);
      expect(r.code, `${args.join(' ')}: ${r.out}`).toBe(1);
      expect(r.out, args.join(' ')).toMatch(why);
    }
    expect(bytes()).toEqual(before);
    // A script that puts no spaces between words (Han, Hiragana, Katakana, Thai, or mixed with Latin): not one word.
    for (const title of ['登录页面崩溃', 'ひらがなです', 'ログイン', 'เข้าสู่ระบบไม่ได้', 'Login画面'])
      expect((await run('finding', title, '--project', 'app', '--dry')).out, title).toMatch(/^Preview \(nothing written\): FINDING PL-FINDING-2/m);
    expect(bytes()).toEqual(before);
  }, 120_000);

  it('an entry merged into another names the one it is in, in every form', async () => {
    const { run, folder } = setUp();
    await run('finding', 'Retry loop has no backoff', '--project', 'app');
    await run('finding', 'Retries never wait', '--project', 'app');
    expect((await run('plan', 'combine', 'PL-FINDING-1', 'PL-FINDING-2')).code).toBe(0);
    const reg = JSON.parse(fs.readFileSync(path.join(folder, 'plans.json'), 'utf8')) as Reg;
    expect(Object.keys(reg.archive)).toEqual(['PL-FINDING-2']);
    const want = await run('plan', 'get', 'PL-FINDING-2');
    expect(want).toEqual({ code: 1, out: expect.stringContaining('PL-FINDING-2 is merged into PL-FINDING-1') });
    for (const args of [['info'], ['finding', 'show'], ['plan', 'show']]) expect(await run(...args, 'PL-FINDING-2'), args.join(' ')).toEqual(want);
  }, 120_000);

  it('a plans.json that does not parse stops every form with the way back, not a stack trace, and is left as it is', async () => {
    const { run, bytes, folder } = setUp();
    await run('finding', 'Retry loop has no backoff', '--project', 'app');
    fs.writeFileSync(path.join(folder, 'plans.json'), '{"entries": [');
    const before = bytes();
    for (const args of [['finding', 'show'], ['finding', 'get'], ['plan', 'show'], ['info']]) {
      const r = await run(...args, 'PL-FINDING-1');
      expect(r.code, args.join(' ')).toBe(1);
      expect(r.out, args.join(' ')).toMatch(/^plans\.json does not parse/);
      expect(r.out, args.join(' ')).not.toMatch(/^\s+at /m);
    }
    expect(bytes()).toEqual(before);
  }, 120_000);
});

// LOWS-LIST-1: a Low of a done rest task is listed as unknown; weak evidence and a track worktree are refused with nothing
// written; a recorded outcome leaves the default list and stays in --all.
describe('ravenseat finding lows and finding outcome (against a temporary queue)', () => {
  it('lists an unknown Low of a done rest task, refuses weak evidence, and records a real one', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lows-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const g = (...args: string[]) => {
      const id = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
      const r = spawnSync('git', ['-C', repo, ...id, ...args], { encoding: 'utf8', env: cleanEnvNoGit() });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    g('init', '-q', '-b', 'develop');
    g('commit', '-q', '--allow-empty', '-m', 'start');
    const onBase = g('rev-parse', 'HEAD');
    g('checkout', '-q', '-b', 'queue/A-1');
    g('commit', '-q', '--allow-empty', '-m', 'not merged');
    const offBase = g('rev-parse', 'HEAD');
    seedQueue(folder, { tasks: [{ id: 'app-RV1', title: 'Rest', domain: 'x', class: 'K', status: 'done', mission: 'm' }] });
    const row = (n: number, severity: string) =>
      JSON.stringify({
        id: `F-${n}`, time: '2026-12-20T10:00:00Z', class: 'data-loss', where: { files: ['src/a.js'], line: 3, area: 'src' },
        caught_by: 'review:reviewer', severity, task: 'T-1', item: `reviewer#1:${severity}${n}`, excerpt: 'an edit is lost',
        disposition: { kind: 'batch', ref: 'app-RV1' }, fixed_by: null,
      });
    const log = path.join(folder, 'findings.jsonl');
    fs.writeFileSync(log, `${row(1, 'L')}\n${row(2, 'M')}\n`);
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'develop' }));
    const lowsEnv = cleanEnvNoGit({
      QUEUE_FOLDER: folder, QUEUE_CONFIG: configFile, QUEUE_ROOT: folder, QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    });
    // Async, so the test worker answers vitest between the calls (a long run of spawnSync made its RPC time out).
    const runIn = (cwd: string, ...args: string[]) =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const p = spawn(process.execPath, [QUEUE_MJS, 'finding', ...args], { env: lowsEnv, cwd });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', (code) => resolve({ code, out }));
      });
    const lows = async (...args: string[]) => {
      const r = await runIn(folder, 'lows', '--json', ...args);
      expect(r.code, r.out).toBe(0);
      return JSON.parse(r.out);
    };

    expect(await lows()).toMatchObject({
      deferred: 1,
      unknown: 1,
      groups: [{ file: 'src/a.js', score: 5, rows: [{ id: 'F-1', state: 'finished', held_by: 'app-RV1', outcome: 'unknown' }] }],
    });
    const before = fs.readFileSync(log, 'utf8');
    const refused: [RegExp, string, string[]][] = [
      [/not a commit on develop/, folder, ['F-1', 'fixed', '--evidence', offBase]],
      [/unknown task NOPE-1/, folder, ['F-1', 'covered', '--evidence', 'NOPE-1']],
      [/not a deferred Low/, folder, ['F-2', 'left', '--evidence', 'x']],
      [/Unknown finding F-9/, folder, ['F-9', 'left', '--evidence', 'x']],
      [/Use: /, folder, ['F-1', 'left']],
      [/^Use: /m, folder, ['F-1', 'left', '--evidence', '  ']],
      [/inside a track worktree/, repo, ['F-1', 'left', '--evidence', 'x']],
    ];
    for (const [why, cwd, args] of refused) {
      const r = await runIn(cwd, 'outcome', ...args);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(why);
    }
    expect(fs.readFileSync(log, 'utf8')).toBe(before);

    // LOWS-REVIEW-1: the two writing forms of `finding lows` refuse in a track worktree too, before they read or write.
    const scratch = path.join(folder, 'scratch');
    for (const args of [['--brief', '--scratchpad', scratch], ['--record', path.join(folder, 'answer.txt')]]) {
      const r = await runIn(repo, 'lows', ...args);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toMatch(/finding lows cannot run from inside a track worktree \(branch queue\/A-1\)/);
    }
    expect([scratch, `${log}.lows.idx`].filter((f) => fs.existsSync(f))).toEqual([]);

    // OUTSIDE-FIX-1: spaces around the evidence are not part of it.
    const ok = await runIn(folder, 'outcome', 'F-1', 'fixed', '--evidence', ` ${onBase} `);
    expect(ok.code, ok.out).toBe(0);
    expect(fs.readFileSync(log, 'utf8').startsWith(before)).toBe(true);
    expect(await lows()).toMatchObject({ deferred: 1, unknown: 0, recorded: { fixed: 1 }, groups: [] });
    expect((await lows('--all')).groups[0].rows).toMatchObject([{ id: 'F-1', outcome: 'fixed', evidence: onBase }]);
  }, 120_000);
});

// LOWS-REVIEW-1: the pulse names a due review once; a half answer changes no byte of the queue or the log; a whole one
// makes at most 3 tasks, all proposed, also with auto-accept on for everything; the moved rows are noted on the rest task
// and not offered again.
type LowTask = Record<string, unknown> & { id: string; status: string; owned_files: string[]; bonus?: { text: string }[] };

function setUpLows(folder: string) {
  const repo = path.join(folder, 'repo');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(repo, 'src', `f${i}.js`), 'one\ntwo\n');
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

const lowTasks = (folder: string) => (JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: LowTask[] }).tasks;
/** queue.mjs in `folder`. Async, so the test worker answers vitest between the calls. */
const runIn = (folder: string, env: NodeJS.ProcessEnv) => (...args: string[]) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    // hermetic-env: every caller passes setUpLows' cleanEnvNoGit
    const p = spawn(process.execPath, [QUEUE_MJS, ...args], { env, cwd: folder });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });

describe('the Low review through the commands', () => {
  it('one proposal made and a later one refused: the review stays open, and a rerun adds only what is missing', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lows-part-'));
    temporary.push(folder);
    const run = runIn(folder, setUpLows(folder));
    const made = await run('finding', 'lows', '--brief');
    const [, brief, answerFile] = /prompt: Read (\S+) and follow it\. You may write only (\S+)\.$/m.exec(made.out) ?? [];
    const text = fs.readFileSync(brief, 'utf8');
    const ids = [...text.matchAll(/^(F-\d+) \(/gm)].map((m) => m[1]);
    const review = /^LOWS-REVIEW (\S+)$/m.exec(text)?.[1];
    // Row 16 to 30, the second task's rows, come from T-2, which has no domain: that proposal is refused.
    const second = ids.slice(15, 30);
    const log = path.join(folder, 'findings.jsonl');
    const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { id: string; task: string });
    fs.writeFileSync(log, `${rows.map((r) => JSON.stringify(second.includes(r.id) ? { ...r, task: 'T-2' } : r)).join('\n')}\n`);
    const setDomain = (domain: string) => {
      const file = path.join(folder, 'queue.json');
      const q = JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: LowTask[] };
      const t2 = q.tasks.find((t) => t.id === 'T-2') ?? { ...(q.tasks.find((t) => t.id === 'T-1') as LowTask), id: 'T-2' };
      q.tasks = [...q.tasks.filter((t) => t.id !== 'T-2'), { ...t2, domain }];
      fs.writeFileSync(file, JSON.stringify(q));
    };
    setDomain('');
    const fileOf = (id: string) => `src/f${(Number(id.slice(2)) - 1) % 20}.js`;
    fs.writeFileSync(answerFile, [`LOWS-REVIEW ${review}`, ...ids.map((id) => `${id} | fix | ${fileOf(id)}:2 | an edit is lost`), `END ${review}`].join('\n'));
    const state = () => fs.readFileSync(path.join(folder, 'findings.jsonl.lows.idx'), 'utf8');
    const open = state();
    const rowsOf = () => lowTasks(folder).filter((t) => t.id.startsWith('LOWS-')).map((t) => String(t.source).split(': ')[1].split(', '));

    const part = await run('finding', 'lows', '--record', answerFile);
    expect(part.code, part.out).toBe(1);
    expect(part.out).toMatch(/^PROPOSED LOWS-1: 15 finding\(s\)/m);
    expect(part.out).toMatch(/^NOT PROPOSED LOWS-2: /m);
    expect(state()).toBe(open);
    expect(rowsOf()).toEqual([ids.slice(0, 15), ids.slice(30, 45)]);

    setDomain('x');
    const rest = await run('finding', 'lows', '--record', answerFile);
    expect(rest.code, rest.out).toBe(0);
    // No row twice, no fourth task, and the review is closed now.
    expect(rowsOf()).toEqual([ids.slice(0, 15), ids.slice(30, 45), second]);
    expect((await run('finding', 'lows', '--record', answerFile)).out).toContain('no Low review waits for an answer');
  }, 120_000);

  it('names a due review once, refuses a half answer, and turns a whole one into at most 3 proposals', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-lows-flow-'));
    temporary.push(folder);
    const env = setUpLows(folder);
    const run = runIn(folder, env);
    const tasks = () => lowTasks(folder);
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
    // OUTSIDE-FIX-1: every proposal is refused (their source task has no domain): the brief and the last review time stay,
    // so the same command below, with the cause fixed, makes the proposals.
    const state = () => fs.readFileSync(path.join(folder, 'findings.jsonl.lows.idx'), 'utf8');
    const open = state();
    seedQueue(folder, {
      tasks: [
        { id: 'T-1', title: 'Source', domain: 'x', class: 'K', status: 'done', mission: 'm' },
        { id: 'app-RV1', title: 'Rest', domain: 'x', class: 'K', status: 'waiting', mission: 'm' },
      ],
      after: (q) => void (q.tasks[0].domain = ''),
    });
    const refused = await run('finding', 'lows', '--record', answerFile);
    expect(refused.code, refused.out).toBe(1);
    expect(refused.out).toContain('NOT PROPOSED LOWS-1');
    expect(state()).toBe(open);
    fs.writeFileSync(path.join(folder, 'queue.json'), before[0]);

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
