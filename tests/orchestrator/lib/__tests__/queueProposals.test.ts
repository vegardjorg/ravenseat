// =============================================================
// queueProposals.test.ts: auto-accept of agent proposals by the owner's rules (lib/queueProposals.js). Default off.
//
// The rule is enforced in queueProposals.autoAcceptDecision (pure; the hard rules no setting overrides) and applied by
// queue.mjs add and `orchestrator pulse`, with `proposals log` and `proposals undo`. Both are tested here: every hard
// rule, the owner's rules, the log and undo, and queue.mjs against a temporary queue and repo (never the real queue).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { cleanGitEnv, copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

type Task = Record<string, unknown> & { id: string; status: string };
type Rules = { enabled: boolean; classes: string[]; maxEstimateMin: number | null; maxValue: number | null };
type Queue = { tasks: Task[]; auto_accepted?: { id: string; at: string; reason: string; undone?: string }[]; proposals?: unknown };

// eslint-disable-next-line @typescript-eslint/no-require-imports
const PR = require('../../../../plugin/scripts/orchestrator/lib/queueProposals.js') as {
  DEFAULT_RULES: Rules;
  LOG_CAP: number;
  rulesFor: (configRules: unknown, queue: unknown) => Rules;
  rulesError: (change: unknown) => string[];
  autoAcceptDecision: (task: Task, rules: Rules, ctx?: Record<string, unknown>) => { accept: boolean; reason: string };
  openLegalPlans: (reg: unknown) => Set<string>;
  applyAutoAccept: (queue: Queue, rules: Rules, ctx?: Record<string, unknown>, o?: Record<string, unknown>) => { id: string; reason: string }[];
  undoAutoAccept: (queue: Queue, id: string, now?: string) => string | null;
  boardData: (configRules: unknown, queue: unknown) => { rules: Rules; log: { id: string; canUndo: boolean }[] };
  boardArgs: (b: unknown) => { args?: string[]; error?: string };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CF = require('../../../../plugin/scripts/orchestrator/lib/controlFiles.js');
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const ON: Rules = { enabled: true, classes: ['K', 'U'], maxEstimateMin: 120, maxValue: null };
const CTX = { protectedPaths: KK.STANDARD.protectedPaths, openLegalPlans: new Set(['PL-LEGAL']) };
const proposal = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  class: 'K',
  status: 'proposed',
  content_min: 30,
  value: 5,
  waiting_on: [],
  owned_files: ['src/feature.ts'],
  added_by: 'rev-1',
  ...extra,
});

describe('autoAcceptDecision: the hard rules (no setting overrides them)', () => {
  const cases: [string, Partial<Task>, RegExp][] = [
    ['class D', { class: 'D' }, /class D is never/],
    ['class D+', { class: 'D+' }, /class D\+ is never/],
    ['waiting_on', { waiting_on: ['Q-1'] }, /waits on Q-1/],
    ['a legal label', { labels: ['legal'] }, /label legal/],
    ['an owner label', { labels: ['owner-task'] }, /label owner-task/],
    ['a label starting with legal', { labels: ['legal-review'] }, /label legal-review/],
    ['a plan entry with open legal points', { plan: 'PL-LEGAL' }, /PL-LEGAL has open legal points; closing one is the owner's decision/],
    ['a protected file', { owned_files: ['.claude/settings.json'] }, /protected path \.claude\/settings\.json/],
    ['a protected bare name', { owned_files: ['web/package.json'] }, /protected path web\/package\.json/],
    ['a folder that covers a protected one', { owned_files: ['plugin/'] }, /protected path plugin\//],
    ['a protected shared_patch', { shared_patch: ['scripts/orchestrator/queue.mjs'] }, /protected path/],
    // The inspection queue asks the owner whether a guard is worth building; its proposals never pass by a rule.
    ['a proposal from the inspection queue', { added_by: 'inspection agent' }, /inspection queue/],
    // GH-1: an imported GitHub issue's text is anyone's, so only the owner accepts it.
    ['an imported GitHub issue', { added_by: 'issue import agent' }, /imported GitHub issue/],
    // PLUGIN-LINEAR-1: what a plugin proposes comes from outside the queue (a Linear issue, a chat), so the same holds.
    ['a proposal from a plugin', { added_by: 'hook:linear' }, /proposal from a plugin/],
  ];
  for (const [name, extra, why] of cases)
    it(`never ${name}, even with the most permissive rules`, () => {
      const d = PR.autoAcceptDecision(proposal('A', extra), { ...ON, classes: ['K', 'U', 'D', 'D+'], maxEstimateMin: null }, CTX);
      expect(d.accept).toBe(false);
      expect(d.reason).toMatch(why);
    });

  it('never a task whose auto-accept the owner undid', () => {
    const d = PR.autoAcceptDecision(proposal('A'), ON, { ...CTX, undone: new Set(['A']) });
    expect(d).toEqual({ accept: false, reason: 'the owner undid an earlier auto-accept' });
  });

  it('never a pack or a host that holds a proposal from a plugin or a GitHub issue, at any depth', () => {
    const pack = (id: string, merged_from: string[], status = 'proposed') => proposal(id, { status, merged_from, added_by: 'ravenseat batch pack' });
    const gone = (id: string, extra: Partial<Task> = {}) => proposal(id, { status: 'cancelled', ...extra });
    const tasks = [
      gone('H-1', { added_by: 'hook:linear' }),
      gone('G-1', { added_by: 'issue import agent', folded_into: 'HOST' }),
      gone('A-1'),
      gone('A-2'),
      pack('INNER', ['A-1', 'H-1'], 'cancelled'),
      pack('OUTER', ['A-2', 'INNER']),
      proposal('HOST', { merged_from: ['G-1'] }),
      pack('FINE', ['A-1', 'A-2']),
      pack('LOST', ['A-1', 'NOT-THERE']),
      pack('RING', ['RING-2']),
      pack('RING-2', ['RING'], 'cancelled'),
    ];
    const decide = (id: string, ctx: object = { ...CTX, tasks }) => PR.autoAcceptDecision(tasks.find((t) => t.id === id)!, { ...ON, maxEstimateMin: null }, ctx as Record<string, unknown>);
    expect(decide('OUTER')).toEqual({ accept: false, reason: 'holds H-1, a proposal from a plugin: its text can come from outside, so the owner accepts it' });
    expect(decide('HOST').reason).toMatch(/^holds G-1, an imported GitHub issue/);
    expect(decide('LOST').reason).toBe('holds NOT-THERE, which is not in the queue any more, so the owner accepts it');
    expect(decide('FINE', CTX).accept, 'without the tasks, a part cannot be checked').toBe(false);
    expect([decide('FINE').accept, decide('RING').accept]).toEqual([true, true]);
    const queue: Queue = { tasks };
    expect(PR.applyAutoAccept(queue, ON, CTX).map((x) => x.id)).toEqual(['FINE', 'RING']);
  });

  it('a pack never brings back an acceptance the owner undid, and waits for the owner with an inspection proposal, at any depth', () => {
    const gone = (id: string, extra: Partial<Task> = {}) => proposal(id, { status: 'cancelled', ...extra });
    const tasks = [
      gone('U-1'),
      gone('I-1', { added_by: 'inspection agent' }),
      gone('A-1'),
      gone('INNER', { merged_from: ['A-1', 'U-1'] }),
      proposal('UNDID', { merged_from: ['A-1', 'U-1'] }),
      proposal('DEEP', { merged_from: ['INNER'] }),
      proposal('GUARD', { merged_from: ['A-1', 'I-1'] }),
      proposal('LOST', { merged_from: ['A-1', 'NOT-THERE'] }),
      proposal('FINE', { merged_from: ['A-1'] }),
    ];
    const ctx = { ...CTX, tasks, undone: new Set(['U-1']) };
    const reason = (id: string) => PR.autoAcceptDecision(tasks.find((t) => t.id === id)!, ON, ctx).reason;
    expect(reason('UNDID')).toBe('holds U-1, the owner undid an earlier auto-accept');
    expect(reason('DEEP')).toBe('holds U-1, the owner undid an earlier auto-accept');
    expect(reason('GUARD')).toMatch(/^holds I-1, a proposal from the inspection queue/);
    expect(reason('LOST')).toMatch(/^holds NOT-THERE, which is not in the queue any more/);
    const queue: Queue = { tasks, auto_accepted: [{ id: 'U-1', at: 'x', reason: 'r', undone: 'y' }] };
    expect(PR.applyAutoAccept(queue, ON, CTX).map((x) => x.id)).toEqual(['FINE']);
  });

  it('only proposals', () => {
    expect(PR.autoAcceptDecision(proposal('A', { status: 'waiting' }), ON, CTX).accept).toBe(false);
  });
});

describe('autoAcceptDecision: the owner\'s rules', () => {
  it('off by default (the config default and an empty queue)', () => {
    const r = PR.rulesFor(KK.STANDARD.proposals.autoAccept, {});
    expect(r).toEqual({ enabled: false, classes: ['K'], maxEstimateMin: 60, maxValue: null });
    expect(PR.autoAcceptDecision(proposal('A'), r, CTX)).toEqual({ accept: false, reason: 'auto-accept is off' });
  });

  it('the queue\'s rules win over the config field by field, and D is dropped from a rule list', () => {
    const r = PR.rulesFor(KK.STANDARD.proposals.autoAccept, {
      proposals: { autoAccept: { enabled: true, classes: ['U', 'D'] } },
    });
    expect(r).toEqual({ enabled: true, classes: ['U'], maxEstimateMin: 60, maxValue: null });
  });

  it('class, estimate (content_min x class weight) and value', () => {
    const rules: Rules = { enabled: true, classes: ['K'], maxEstimateMin: 60, maxValue: 6 };
    expect(PR.autoAcceptDecision(proposal('A', { class: 'U' }), rules, CTX).reason).toMatch(/class U is not in the rules/);
    expect(PR.autoAcceptDecision(proposal('A', { content_min: 90 }), rules, CTX).reason).toMatch(/estimate 90 min is over 60/);
    expect(PR.autoAcceptDecision(proposal('A', { value: 8 }), rules, CTX).reason).toBe('value 8 is over 6');
    const ok = PR.autoAcceptDecision(proposal('A'), rules, CTX);
    expect(ok).toEqual({ accept: true, reason: 'class K, estimate 30 min <= 60, value 5 <= 6' });
  });

  it('rulesError refuses D, D+, unknown fields and bad numbers', () => {
    expect(PR.rulesError({ classes: ['K', 'D+'] })).toEqual(['class D+ is never auto-accepted (a hard rule)']);
    expect(PR.rulesError({ maxValue: 11 })[0]).toMatch(/maxValue must be a whole number 1-10/);
    expect(PR.rulesError({ maxEstimateMin: 'x' })[0]).toMatch(/maxEstimateMin/);
    expect(PR.rulesError({ nope: 1 })).toEqual(['unknown field nope']);
    expect(PR.rulesError({ enabled: true, classes: [], maxEstimateMin: null, maxValue: 3 })).toEqual([]);
  });

  it('openLegalPlans finds the entries with an open, AI-assessed or to-lawyer point', () => {
    const reg = {
      entries: [
        { id: 'P1', legal: { points: [{ id: 'J1', status: 'resolved' }] } },
        { id: 'P2', legal: { points: [{ id: 'J2', status: 'to-lawyer' }] } },
        { id: 'P3', legal: { points: [{ id: 'J3' }] } },
        { id: 'P4' },
      ],
    };
    expect([...PR.openLegalPlans(reg)]).toEqual(['P2', 'P3']);
  });
});

describe('applyAutoAccept and undoAutoAccept', () => {
  it('approves through the approve path, adds a remark and a log entry; undo goes back to proposed once', () => {
    const queue: Queue = { tasks: [proposal('A'), proposal('B', { class: 'D' }), proposal('C')] };
    const now = '2026-10-31T10:00:00.000Z';
    const acc = PR.applyAutoAccept(queue, ON, CTX, { now, ids: ['A', 'B'] });
    expect(acc.map((x) => x.id)).toEqual(['A']);
    const a = queue.tasks[0];
    expect(a.status).toBe('waiting');
    expect(a.approved).toBe(now);
    expect((a.remarks as string[])[0]).toMatch(/auto-accepted by the owner's rules: class K/);
    expect(queue.tasks[1].status).toBe('proposed');
    expect(queue.tasks[2].status).toBe('proposed'); // not in ids
    expect(queue.auto_accepted).toEqual([{ id: 'A', at: now, reason: acc[0].reason }]);
    expect(PR.boardData({}, queue).log).toEqual([expect.objectContaining({ id: 'A', canUndo: true })]);

    expect(PR.undoAutoAccept(queue, 'A', now)).toBeNull();
    expect(a.status).toBe('proposed');
    expect(a.approved).toBeUndefined();
    expect(queue.auto_accepted![0].undone).toBe(now);
    expect(PR.undoAutoAccept(queue, 'A')).toMatch(/already undone/);
    // Never accepted again by itself.
    expect(PR.applyAutoAccept(queue, ON, CTX)).toEqual([{ id: 'C', reason: expect.any(String) }]);
    expect(a.status).toBe('proposed');
  });

  it('undo refuses a task that has been started, and one that was never auto-accepted', () => {
    const queue: Queue = { tasks: [proposal('A')] };
    PR.applyAutoAccept(queue, ON, CTX);
    queue.tasks[0].status = 'running';
    queue.tasks[0].started = '2026-10-31T11:00:00.000Z';
    expect(PR.undoAutoAccept(queue, 'A')).toMatch(/has moved on \(status running, started\)/);
    expect(PR.boardData({}, queue).log[0].canUndo).toBe(false);
    expect(PR.undoAutoAccept(queue, 'Z')).toMatch(/was not auto-accepted/);
  });

  it('nothing happens while off, and the log keeps the last LOG_CAP entries', () => {
    const queue: Queue = { tasks: [proposal('A')] };
    expect(PR.applyAutoAccept(queue, { ...ON, enabled: false }, CTX)).toEqual([]);
    expect(queue.tasks[0].status).toBe('proposed');
    queue.auto_accepted = Array.from({ length: PR.LOG_CAP }, (_, i) => ({ id: `old-${i}`, at: 'x', reason: 'r' }));
    PR.applyAutoAccept(queue, ON, CTX);
    expect(queue.auto_accepted).toHaveLength(PR.LOG_CAP);
    expect(queue.auto_accepted.at(-1)!.id).toBe('A');
  });

  it('boardArgs turns the board\'s save into queue.mjs arguments, and refuses what queue.mjs would refuse', () => {
    expect(PR.boardArgs({ enabled: true, classes: ['K', 'U'], maxEstimateMin: 90, maxValue: null }).args).toEqual([
      'proposals', 'auto', 'on', '--classes', 'K,U', '--max-estimate', '90', '--max-value', 'none',
    ]);
    expect(PR.boardArgs({ enabled: false, classes: [], maxEstimateMin: null, maxValue: 4 }).args).toEqual([
      'proposals', 'auto', 'off', '--classes', 'none', '--max-estimate', 'none', '--max-value', '4',
    ]);
    expect(PR.boardArgs({ enabled: true, classes: ['D'] }).error).toMatch(/never auto-accepted/);
    expect(PR.boardArgs({ enabled: 'yes', classes: [] }).error).toMatch(/enabled must be/);
  });
});

describe('queue.mjs proposals, add and orchestrator pulse (against a temporary repo)', () => {
  const temporary: string[] = [];
  afterAll(() => {
    for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
  });

  it('pulse accepts older proposals that fit, add accepts new ones, log lists them and undo puts one back', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-proposals-'));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    fs.mkdirSync(repo);
    const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
    const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: 'pipe' });
    g(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
    g(['add', '--', 'README.md']);
    g(['commit', '-q', '-m', 'start']);
    const base = { domain: 'd', mission: 'm', value: 5, content_min: 30, migr_tens: 0, depends_on: [], waiting_on: [] };
    fs.writeFileSync(
      path.join(folder, 'queue.json'),
      JSON.stringify({
        limits: {},
        resolved: [],
        tasks: [
          { ...base, id: 'A-1', title: 'fits', class: 'K', status: 'proposed', owned_files: ['src/a.ts'], added_by: 'rev-x' },
          { ...base, id: 'A-2', title: 'hooks', class: 'K', status: 'proposed', owned_files: ['.claude/settings.json'] },
          { ...base, id: 'A-3', title: 'db', class: 'D', status: 'proposed', owned_files: ['src/c.ts'] },
        ],
      }),
    );
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, '{}');
    const env = {
      ...process.env,
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: configFile,
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
    };
    const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
    const run = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], {
        encoding: 'utf8',
        cwd: repo,
        env,
      });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    const status = (id: string) => queue().tasks.find((o: Task) => o.id === id).status;

    // Off by default: the pulse leaves everything proposed.
    expect(run('proposals').out).toMatch(/Auto-accept of proposals: off: classes K, estimate <= 60 min, any value/);
    run('orchestrator', 'pulse', '--session', 'test');
    expect(status('A-1')).toBe('proposed');

    // The board's form of the save; D is refused before anything is written.
    expect(run('proposals', 'auto', 'on', '--classes', 'K,D').code).toBe(1);
    expect(queue().proposals).toBeUndefined();
    // Switching it on weakens a guard (the settings registry): the owner's flags, as `settings set` needs them.
    expect(run('proposals', 'auto', 'on', '--classes', 'K,U').code).toBe(1);
    expect(queue().proposals).toBeUndefined();
    const on = run('proposals', 'auto', 'on', '--classes', 'K,U', '--max-estimate', '90', '--max-value', 'none', '--i-understand', '--by', 'owner');
    expect(on.code).toBe(0);
    expect(on.out).toContain('1 proposal(s) fit the rules now: A-1');
    expect(on.out).toContain('\n  A-3 waits for you: class D is never auto-accepted\n');
    expect(queue().proposals.autoAccept).toEqual({ enabled: true, classes: ['K', 'U'], maxEstimateMin: 90, maxValue: null });

    const pulse = run('orchestrator', 'pulse', '--session', 'test');
    expect(pulse.out).toMatch(/Auto-accepted A-1 by the owner's rules \(class K, estimate 30 min <= 90\)/);
    expect([status('A-1'), status('A-2'), status('A-3')]).toEqual(['waiting', 'proposed', 'proposed']);

    // A new agent proposal is accepted in the same write as the add.
    const add = run('add', '--json', JSON.stringify({ ...base, id: 'A-4', title: 'new', class: 'U', feature: 'f', own_track: 'test', owned_files: ['src/d.ts'], added_by: 'A-1' }));
    expect(add.error).toBe('');
    expect(add.code).toBe(0);
    expect(add.out).toContain('Auto-accepted A-4');
    expect(status('A-4')).toBe('waiting');

    expect(run('proposals', 'log').out.split('\n')[0]).toMatch(/A-4 {2}class U/);
    const undo = run('proposals', 'undo', 'A-1');
    expect(undo.code).toBe(0);
    expect(status('A-1')).toBe('proposed');
    expect(queue().tasks.find((o: Task) => o.id === 'A-1').remarks.at(-1)).toMatch(/auto-accept undone/);
    // The next pulse does not take it again, and a second undo is refused.
    run('orchestrator', 'pulse', '--session', 'test');
    expect(status('A-1')).toBe('proposed');
    expect(run('proposals', 'undo', 'A-1').code).toBe(1);
    expect(run('proposals', 'log', '--json').out).toContain('"undone"');

    // PLUGIN-LINEAR-1: packing a plugin's proposal does not make it one the rules may take. A pack of two agents' is one.
    for (const [id, by] of [['H-1', 'hook:linear'], ['A-5', 'rev-x'], ['A-6', 'rev-x'], ['A-7', 'rev-x']]) {
      const q = queue();
      q.tasks.push({ ...base, id, title: id, class: 'K', status: 'proposed', owned_files: [`src/${id}.ts`], added_by: by, own_track: 'test' });
      seedQueue(folder, { extra: q });
    }
    expect(run('batch', 'pack', 'H-1', 'A-5', '--id', 'PACK-H').error).toBe('');
    expect(run('batch', 'pack', 'A-6', 'A-7', '--id', 'PACK-A').error).toBe('');
    expect([status('PACK-H'), status('PACK-A')]).toEqual(['proposed', 'proposed']);
    expect(run('proposals').out).toMatch(/1 proposal\(s\) fit the rules now: PACK-A /);
    run('orchestrator', 'pulse', '--session', 'test');
    expect([status('PACK-H'), status('PACK-A')]).toEqual(['proposed', 'waiting']);

    // A-1's acceptance was undone above: a pack that holds it stays a proposal too.
    const q = queue();
    q.tasks.push({ ...base, id: 'A-8', title: 'A-8', class: 'K', status: 'proposed', owned_files: ['src/A-8.ts'], added_by: 'rev-x', own_track: 'test' });
    seedQueue(folder, { extra: q });
    expect(run('batch', 'pack', 'A-1', 'A-8', '--id', 'PACK-U').error).toBe('');
    run('orchestrator', 'pulse', '--session', 'test');
    expect(status('PACK-U')).toBe('proposed');
  });

  // PLUGIN-LINEAR-1: the real script and the real command line, with a fake Linear loaded in front of the script only.
  it('the Linear plugin imports one issue as one proposal with auto-accept on, and the issue follows the task after Linear was down', () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-linear-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    copyRepo(repo);
    const extra = { proposals: { autoAccept: { enabled: true, classes: ['K'], maxEstimateMin: 600 } } };
    const { file: queueFile } = seedQueue(folder, { extra });
    fs.writeFileSync(path.join(folder, 'queue.config.json'), '{}');
    const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
    const dir = path.join(repo, '.ravenseat', 'hooks', 'linear');
    fs.cpSync(path.join(PLUGIN, 'docs', 'queue', 'hooks-examples', 'linear'), dir, { recursive: true });
    const world = path.join(folder, 'linear-world.json');
    const setWorld = (w: object) => fs.writeFileSync(world, JSON.stringify(w));
    const issue = { id: '11111111-2222-4333-8444-555555555555', identifier: 'ENG-12', title: 'Totals are wrong', updatedAt: '2026-12-24T08:00:00.000Z', state: { type: 'unstarted' } };
    const fake = path.join(folder, 'fake-linear.mjs');
    fs.writeFileSync(
      fake,
      [
        "import fs from 'node:fs';",
        `const file = ${JSON.stringify(world)};`,
        'globalThis.fetch = async (url, init) => {',
        "  const w = JSON.parse(fs.readFileSync(file, 'utf8'));",
        '  const { query, variables } = JSON.parse(init.body);',
        "  const reply = (status, body) => ({ ok: status === 200, status, headers: { get: () => null }, json: async () => body });",
        '  if (w.down) return reply(503, {});',
        "  if (query.includes('issueUpdate')) {",
        '    fs.writeFileSync(file, JSON.stringify({ ...w, moves: [...(w.moves ?? []), variables] }));',
        '    return reply(200, { data: { issueUpdate: { success: true } } });',
        '  }',
        "  if (query.includes('states')) return reply(200, { data: { issue: { id: variables.id, state: { type: 'unstarted' }, team: { states: { nodes: [{ id: 'state-1', name: 'Doing', position: 1 }] } } } } });",
        '  return reply(200, { data: { issues: { nodes: w.issues, pageInfo: { hasNextPage: false, endCursor: null } } } });',
        '};',
      ].join('\n'),
    );
    const childEnv = cleanGitEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      RAVENSEAT_PLUGIN: 'linear',
      RAVENSEAT_PLUGIN_DIR: dir,
      RAVENSEAT_CLI: path.join(PLUGIN, 'scripts', 'orchestrator', 'ravenseat.mjs'),
      LINEAR_API_KEY: 'fake-lin-key-1',
      LINEAR_LABEL: '',
      LINEAR_TEAM_ID: '',
    });
    const plugin = (events: object[]) => {
      const input = JSON.stringify({ schema: 'ravenseat.events.v1', plugin: 'linear', dropped: 0, events, poll: { cursor: null } });
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(fake).href, path.join(dir, 'index.mjs')], { encoding: 'utf8', cwd: repo, env: childEnv, input });
      return { code: r.status, out: r.stdout ?? '', error: r.stderr ?? '' };
    };
    const tasks = () => JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks as Task[];

    setWorld({ issues: [issue] });
    const before = CF.fingerprint({ mainTree: repo });
    for (let i = 0; i < 2; i++) {
      const r = plugin([]);
      expect(r.code, r.error).toBe(0);
    }
    // What it writes gives no other track a control file warning, and git ignores it.
    expect(fs.existsSync(path.join(repo, '.ravenseat', 'linear', 'linear.json'))).toBe(true);
    expect(Object.keys(before.files)).toContain('.ravenseat/hooks/linear/index.mjs');
    expect(CF.fingerprint({ mainTree: repo }).files).toEqual(before.files);
    const seen = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', env: childEnv });
    expect(seen).toContain('.ravenseat/hooks/linear/index.mjs');
    expect(seen).not.toContain('.ravenseat/linear/');
    expect(tasks().map((t) => [t.id, t.status, t.added_by, t.class])).toEqual([['LIN-ENG-12', 'proposed', 'hook:linear', 'K']]);

    const [task] = tasks();
    seedQueue(folder, { extra, after: (q) => void (q.tasks = [{ ...task, status: 'running' }]) });
    setWorld({ issues: [issue], down: true });
    const down = plugin([{ id: 'e1', name: 'task.status-changed', task: 'LIN-ENG-12', data: { from: 'proposed', to: 'running' } }]);
    expect(down.code, down.error).toBe(0);
    setWorld({ issues: [issue] });
    const back = plugin([]);
    expect(back.code, back.error).toBe(0);
    expect(JSON.parse(fs.readFileSync(world, 'utf8')).moves).toEqual([{ id: issue.id, input: { stateId: 'state-1' } }]);
    expect(tasks()).toHaveLength(1);
  });

  // PLUGIN-JIRA-1: the same for Jira. The answers are real Response objects, so a 204 has no body to read.
  it('the Jira plugin imports one issue as one proposal with auto-accept on, and the issue follows the task after Jira was down', () => {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-jira-')));
    temporary.push(folder);
    const repo = path.join(folder, 'repo');
    copyRepo(repo);
    const extra = { proposals: { autoAccept: { enabled: true, classes: ['K'], maxEstimateMin: 600 } } };
    const { file: queueFile } = seedQueue(folder, { extra });
    fs.writeFileSync(path.join(folder, 'queue.config.json'), '{}');
    const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
    const dir = path.join(repo, '.ravenseat', 'hooks', 'jira');
    fs.cpSync(path.join(PLUGIN, 'docs', 'queue', 'hooks-examples', 'jira'), dir, { recursive: true });
    const world = path.join(folder, 'jira-world.json');
    const setWorld = (w: object) => fs.writeFileSync(world, JSON.stringify(w));
    const fake = path.join(folder, 'fake-jira.mjs');
    fs.writeFileSync(
      fake,
      [
        "import fs from 'node:fs';",
        `const file = ${JSON.stringify(world)};`,
        'globalThis.fetch = async (url, init) => {',
        "  const w = JSON.parse(fs.readFileSync(file, 'utf8'));",
        '  const reply = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status });',
        '  const no = (status, message) => reply(status, { errorMessages: [message], errors: {} });',
        "  if (w.down) return no(503, 'down');",
        "  const login = 'Basic ' + Buffer.from('me@example.com:fake-jira-token-1').toString('base64');",
        "  if (init.headers.Authorization !== login) return no(401, 'login');",
        "  if (init.method === 'POST' && init.headers['Content-Type'] !== 'application/json') return no(415, 'type');",
        '  const { origin, pathname, searchParams: q } = new URL(url);',
        "  if (origin !== 'https://acme.atlassian.net' || !pathname.startsWith('/rest/api/3/')) return no(404, 'address');",
        "  const at = pathname.replace('/rest/api/3/', '');",
        "  const status = { statusCategory: { key: 'new' } };",
        "  if (at === 'mypermissions' && q.get('projectKey') !== 'ENG') return no(404, 'project');",
        "  if (at === 'mypermissions' && q.get('permissions') !== 'BROWSE_PROJECTS,TRANSITION_ISSUES') return no(400, 'permission');",
        "  if (at === 'mypermissions') return reply(200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, TRANSITION_ISSUES: { havePermission: true } } });",
        "  if (at === 'search/jql') return reply(200, { issues: [{ id: '10012', key: 'ENG-12', fields: { summary: 'Totals are wrong', labels: ['ravenseat-import'], status } }], isLast: true });",
        "  if (init.method === 'POST' && at === 'issue/10012/transitions') {",
        "    if (JSON.parse(init.body).transition.id !== '21') return no(400, 'step');",
        '    fs.writeFileSync(file, JSON.stringify({ ...w, moves: [...(w.moves ?? []), [at, JSON.parse(init.body)]] }));',
        '    return reply(204);',
        '  }',
        "  if (init.method === 'GET' && at === 'issue/10012/transitions') return reply(200, { transitions: [{ id: '21', to: { statusCategory: { key: 'indeterminate' } } }] });",
        "  if (init.method === 'GET' && at === 'issue/10012') return reply(200, { fields: { status } });",
        "  return no(404, 'path');",
        '};',
      ].join('\n'),
    );
    const childEnv = cleanGitEnv({
      QUEUE_FOLDER: folder,
      QUEUE_CONFIG: path.join(folder, 'queue.config.json'),
      QUEUE_ROOT: folder,
      QUEUE_GIT: repo,
      QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
      QUEUE_TRANSCRIPTS: path.join(folder, 'transcripts'),
      RAVENSEAT_PLUGIN: 'jira',
      RAVENSEAT_PLUGIN_DIR: dir,
      RAVENSEAT_CLI: path.join(PLUGIN, 'scripts', 'orchestrator', 'ravenseat.mjs'),
      JIRA_BASE_URL: 'https://acme.atlassian.net',
      JIRA_EMAIL: 'me@example.com',
      JIRA_API_TOKEN: 'fake-jira-token-1',
      JIRA_PROJECT: 'ENG',
      JIRA_LABEL: '',
    });
    const plugin = (events: object[]) => {
      const input = JSON.stringify({ schema: 'ravenseat.events.v1', plugin: 'jira', dropped: 0, events, poll: { cursor: null } });
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(fake).href, path.join(dir, 'index.mjs')], { encoding: 'utf8', cwd: repo, env: childEnv, input, windowsHide: true });
      return { code: r.status, error: r.stderr ?? '' };
    };
    const tasks = () => JSON.parse(fs.readFileSync(queueFile, 'utf8')).tasks as Task[];

    setWorld({});
    for (let i = 0; i < 2; i++) {
      const r = plugin([]);
      expect(r.code, r.error).toBe(0);
    }
    expect(tasks().map((t) => [t.id, t.status, t.added_by, t.class])).toEqual([['JIRA-ENG-12', 'proposed', 'hook:jira', 'K']]);
    const seen = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', env: childEnv, windowsHide: true });
    expect(seen).toContain('.ravenseat/hooks/jira/index.mjs');
    expect(seen).not.toContain('.ravenseat/jira/');

    const [task] = tasks();
    seedQueue(folder, { extra, after: (q) => void (q.tasks = [{ ...task, status: 'running' }]) });
    setWorld({ down: true });
    const down = plugin([{ id: 'e1', name: 'task.status-changed', task: 'JIRA-ENG-12', data: { from: 'proposed', to: 'running' } }]);
    expect(down.code, down.error).toBe(0);
    setWorld({});
    const back = plugin([]);
    expect(back.code, back.error).toBe(0);
    expect(JSON.parse(fs.readFileSync(world, 'utf8')).moves).toEqual([['issue/10012/transitions', { transition: { id: '21' } }]]);
    expect(tasks()).toHaveLength(1);
  });
});

describe('a mission that names a protected path the task does not own (test round 2: M22)', () => {
  const names = (PR as unknown as { missionNamesProtected: (t: unknown, l: string[]) => string | null }).missionNamesProtected;
  const list = ['.claude/', '**/.claude/', '.github/workflows/', 'lefthook.yml', 'tsconfig*.json'];
  it('is named, in the title or the mission, also with backslashes', () => {
    expect(names({ title: 'x', mission: 'Change .claude/settings.json so it runs' }, list)).toBe('.claude/');
    expect(names({ title: 'Update .github/workflows/ci.yml', mission: '' }, list)).toBe('.github/workflows/');
    expect(names({ mission: 'Edit .claude\\settings.json' }, list)).toBe('.claude/');
    expect(names({ mission: 'Add a hook to lefthook.yml' }, list)).toBe('lefthook.yml');
  });
  it('is quiet when the task owns it, when nothing is named, on a similar name and on globs', () => {
    expect(names({ mission: 'Change .claude/settings.json', owned_files: ['.claude/settings.json'] }, list)).toBeNull();
    expect(names({ mission: 'Fix the parser', owned_files: ['src/a.ts'] }, list)).toBeNull();
    expect(names({ mission: 'See my.claude/notes and x.github/workflows/' }, list)).toBeNull();
    expect(names({ mission: 'tsconfig.json needs a look' }, list)).toBeNull();
    expect(names({ mission: 'Change .claude/settings.json' }, [])).toBeNull();
  });
});
