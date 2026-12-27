// =============================================================
// taskFields.test.ts: the known task fields and the nearest one for a misspelled field (lib/taskFields.js).
//
// Locks: (1) every field of the task table and the example in docs/queue.md (A task) is known, so a documented field
// never gets a warning from add; (2) the nearest field for common slips (`owns`, `dependson`, `owned_file`, `titel`);
// (3) a word far from every field gets no guess; (4) unknownFields lists each unknown field once, skips the ones the
// caller names, and nothing for a valid task; (5) the fields only the queue sets are one list: add drops them, edit keeps
// its two rules; (6) an owner answer from before the task was added is no mission override of it.
// Pure: reads only docs/queue/tasks.md and the source text of cli/tasks.mjs and cli/taskEdit.mjs.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const F = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js');

describe('lib/taskFields.js', () => {
  it('knows every field of the task table and the example in docs/queue.md', () => {
    const doc = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'plugin', 'docs', 'queue', 'tasks.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## A task'), doc.indexOf('Status flow:'));
    const fromTable = [...section.matchAll(/^\| ((?:`[a-z_]+`(?:, )?)+) \|/gm)].flatMap((m) =>
      [...m[1].matchAll(/`([a-z_]+)`/g)].map((x) => x[1]),
    );
    const fromExample = [...section.matchAll(/^ {2}"([a-z_]+)":/gm)].map((m) => m[1]);
    expect(fromTable.length).toBeGreaterThan(15);
    expect(fromExample.length).toBeGreaterThan(10);
    for (const k of [...fromTable, ...fromExample]) expect(F.KNOWN, k).toContain(k);
  });

  it('finds the nearest field for common slips, and none for a far word', () => {
    expect(F.nearest('owns')).toBe('owned_files');
    expect(F.nearest('dependson')).toBe('depends_on');
    expect(F.nearest('owned_file')).toBe('owned_files');
    expect(F.nearest('titel')).toBe('title');
    expect(F.nearest('zzqx_flag')).toBeNull();
  });

  it('lists each unknown field with its nearest one, skips what the caller names, and nothing for a valid task', () => {
    expect(F.unknownFields({ id: 'A', title: 'x', owned_files: [] })).toEqual([]);
    expect(F.unknownFields({ id: 'A', owns: [], zzqx: 1, minutes: 5 }, ['minutes'])).toEqual([
      { field: 'owns', near: 'owned_files' },
      { field: 'zzqx', near: null },
    ]);
    expect(F.unknownFieldWarning('A', { field: 'owns', near: 'owned_files' })).toBe(
      'WARNING: A: unknown field "owns"; the queue does not read it (did you mean owned_files?).',
    );
    expect(F.unknownFields(null)).toEqual([]);
  });
});

// DELIVERY-KIND-1 (owner decision 22.12): what a task hands in is a field of its own; without it the class decides.
describe('the delivery field (lib/taskFields.js deliveryOf, deliveryErrors)', () => {
  const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic');
  const task = (extra: Record<string, unknown>) => ({ id: 'A', title: 'x', domain: 'd', class: 'K', mission: 'm', ...extra });

  it('takes code, report and code-and-report; validate (add, edit) refuses anything else with the three names', () => {
    expect(F.KNOWN).toContain('delivery');
    expect(F.dropQueueOwned({ delivery: 'report' })).toEqual([]);
    for (const delivery of ['code', 'report', 'code-and-report', undefined, null])
      expect(L.validate(task({ delivery })), String(delivery)).toEqual([]);
    for (const delivery of ['review', 'Report', '', 7, ['report'], 'constructor'])
      expect(L.validate(task({ delivery })), String(delivery)).toEqual([
        `unknown delivery ${JSON.stringify(delivery)} (known: code, report, code-and-report)`,
      ]);
  });

  it('without the field class U gives report and every other class code; the field wins over the class', () => {
    expect(F.deliveryOf({ class: 'U' })).toBe('report');
    for (const cls of ['K', 'D', 'D+', undefined]) expect(F.deliveryOf({ class: cls })).toBe('code');
    expect(F.deliveryOf(null)).toBe('code');
    for (const cls of ['K', 'D', 'D+', 'U'])
      for (const delivery of ['code', 'report', 'code-and-report']) expect(F.deliveryOf({ class: cls, delivery })).toBe(delivery);
    // A value that got past validate (a queue file edited by hand) is read as no field.
    expect(F.deliveryOf({ class: 'U', delivery: 'nope' })).toBe('report');
    expect(F.deliveryOf({ class: 'K', delivery: 'nope' })).toBe('code');
  });
});

// ADD-QUEUE-FIELDS-1: one list of the fields only the queue sets, read by add (drops them) and edit.
describe('the queue-owned fields (lib/taskFields.js QUEUE_OWNED)', () => {
  const CLI_DIR = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli');
  const table = () => {
    const doc = fs.readFileSync(path.join(CLI_DIR, '..', '..', '..', 'docs', 'queue', 'tasks.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## A task'), doc.indexOf('Status flow:'));
    return [...section.matchAll(/^\| ((?:`[a-z_]+`(?:, )?)+) \|(.*)$/gm)].map((m) => ({ fields: [...m[1].matchAll(/`([a-z_]+)`/g)].map((x) => x[1]), text: m[2] }));
  };

  it('a new task loses every queue-owned field, and they are named', () => {
    const owned = {
      blocks: [{ code: 'track-question', registered: ['Q-1'] }], started: 'x', branch: 'queue/X', resumed: [], triage: { verdict: 'ready' },
      review_items: [], wiring: [], merge_waiting_on: ['Q-1'], attempts: [], approved: 'x', approved_by: 'owner', gate_check: { ok: true },
    };
    const task: Record<string, unknown> = { id: 'A', title: 'x', status: 'waiting', added_by: 'B', waiting_on: ['Q-1'], depends_on: ['C'], zzqx: 1, ...owned };
    expect(F.dropQueueOwned(task).sort()).toEqual(Object.keys(owned).sort());
    // An unknown field stays for the unknown field warning, as before.
    expect(task).toEqual({ id: 'A', title: 'x', status: 'waiting', added_by: 'B', waiting_on: ['Q-1'], depends_on: ['C'], zzqx: 1 });
    expect(F.dropQueueOwned(task)).toEqual([]);
    expect(F.dropQueueOwned(null)).toEqual([]);
  });

  it('every documented field an author sets stays; the ones the table gives to the queue or to edit are dropped', () => {
    const rows = table();
    expect(rows.length).toBeGreaterThan(15);
    for (const { fields, text } of rows)
      for (const f of fields) expect(F.dropQueueOwned({ [f]: 'x' }), f).toEqual(/never by hand|not in an added task/.test(text) ? [f] : []);
  });

  it('edit keeps its two rules, and add and edit have no list of their own', () => {
    expect(F.queueOwned('command').sort()).toEqual(
      ['id', 'status', 'added_at', 'started', 'done', 'branch', 'migr_block', 'picked_by', 'picked_at', 'external', 'external_name',
        'done_outside_queue', 'attempts', 'plan_review', 'edited_at', 'approved', 'approved_by', 'bonus', 'plugin_model', 'review_choice', 'launcher_started', 'machine', 'area'].sort(),
    );
    expect(F.queueOwned('track').sort()).toEqual(['added_by', 'resumed', 'review_items', 'review_rounds', 'wiring', 'blocks', 'parked', 'auto_park_skip', 'withdrawn_questions', 'client_routes'].sort());
    const edit = fs.readFileSync(path.join(CLI_DIR, 'taskEdit.mjs'), 'utf8');
    expect(edit).toContain("TF.queueOwned('command')");
    expect(edit).toContain("TF.queueOwned('track')");
    expect(edit).not.toContain("'auto_park_skip'");
    expect(edit).not.toContain('delete field.bonus');
    expect(fs.readFileSync(path.join(CLI_DIR, 'tasks.mjs'), 'utf8')).toContain('.dropQueueOwned(');
  });

  // Review M1 and L1: the bonus, the records with the owner's grants, and what receive, merge, park and QA write.
  it.each([
    'bonus', 'remarks', 'qa_status', 'evidence', 'secret_found', 'merge_danger', 'review_signals', 'decision_signals', 'catalog_checks',
    'control_fp', 'grant_resume', 'qa_auto', 'merge_batch', 't_review', 'lines_per_content_min', 'reentry', 'hold', 'xreview', 'archived', 'updated',
    'area',
  ])('add drops %s, and it is a known field', (field) => {
    expect(F.dropQueueOwned({ id: 'A', [field]: 'x' })).toEqual([field]);
    expect(F.KNOWN).toContain(field);
  });

  // The class: a write of a new task field (`o.some_field = ...`) in the source must be registered, or add stores it.
  // The scan goes by the variable name, so a write on another object that happens to be called o, t or task goes here, as
  // '<file under plugin/scripts/orchestrator>: <field>' with the reason. Never register such a field in WRITTEN.
  const NOT_A_TASK: Record<string, string> = {};
  const WRITE = /(?<![\w.$])(?:o|o0|ox|t|task)\.([a-z]+(?:_[a-z]+)+)\s*(?:\?\?=|\|\|=|=(?![=>]))/g;
  const unregistered = (sources: [string, string][], except: Record<string, string>) => {
    const found = sources.flatMap(([f, text]) => [...text.matchAll(WRITE)].map((m) => ({ field: m[1], at: `${f}: ${m[1]}` })));
    const unknown = found.filter((x) => !F.KNOWN.includes(x.field)).map((x) => x.at);
    return {
      writes: found.length,
      unknown: unknown.filter((at) => !Object.hasOwn(except, at)),
      // An exception must match a write and say why, so the list never outlives its reason.
      stale: Object.keys(except).filter((at) => !unknown.includes(at) || !except[at].trim()),
    };
  };

  it('every snake_case field the source writes on a task variable is in the list', () => {
    const root = path.join(CLI_DIR, '..');
    const sources = (fs.readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\.m?js$/.test(f) && !/node_modules|queue-board/.test(f))
      .map((f): [string, string] => [f.replace(/\\/g, '/'), fs.readFileSync(path.join(root, f), 'utf8')]);
    const r = unregistered(sources, NOT_A_TASK);
    expect(r.writes).toBeGreaterThan(80);
    expect(r.unknown, 'a task field: register it in WRITTEN in lib/taskFields.js; another object: list it in NOT_A_TASK with the reason').toEqual([]);
    expect(r.stale, 'NOT_A_TASK entries without a matching write or a reason').toEqual([]);
  });

  it('the scan lets a listed write on another object through, and names a stale exception or one without a reason', () => {
    const src: [string, string][] = [['lib/x.js', 'o.zzqx_flag = 1; t.owned_files = []; if (o.other_flag === 1) y();']];
    expect(unregistered(src, {})).toEqual({ writes: 2, unknown: ['lib/x.js: zzqx_flag'], stale: [] });
    expect(unregistered(src, { 'lib/x.js: zzqx_flag': 'o is an options object' })).toEqual({ writes: 2, unknown: [], stale: [] });
    expect(unregistered(src, { 'lib/x.js: zzqx_flag': ' ', 'lib/y.js: gone_flag': 'why' }).stale).toEqual(['lib/x.js: zzqx_flag', 'lib/y.js: gone_flag']);
  });

  // Fix round 2 (M1): the plugin's own proposals go through `ravenseat add --file` too, so add must keep what they set.
  it('add drops nothing from a task the plugin builds itself, and keeps the recipe', async () => {
    const lib = (f: string) => require(`../../../../plugin/scripts/orchestrator/lib/${f}.js`);
    const { planToTaskCall } = await import('../../../../plugin/scripts/orchestrator/queue-board/api/planEdits.mjs');
    const FR = lib('findingRepeats');
    const due = {
      key: 'unchecked-error@src/api', class: 'unchecked-error', area: 'src/api', scope: 'area', incidents: 2, tasks: ['A-1', 'B-2'],
      files: ['src/api/save.ts'], line: 4, firstSeen: '2026-10-01T10:00:00.000Z', lastSeen: '2026-11-15T10:00:00.000Z',
    };
    const recipe = { id: 'unchecked-error-ts', title: 'A lint rule', text: 'Turn it on.' };
    const signature = { id: 'x', name: 'n', excerpt: 'e', count: 2, incidents: 2, sources: ['ci'], tasks: [] };
    const card = { key: 'tests-in-ci', title: 'T', why: 'w', investigate: 'i', plan: 'p', priority: 'high', contentMin: 20 };
    const rule = { id: 'DC-1', file: 'a.md', title: 'T', hits: [{ file: 'a.ts', line: 1 }] };
    const built: Record<string, Record<string, unknown>> = {
      'findingRepeats.proposalTask': FR.proposalTask(due, { id: 'GATE-1', recipe }),
      'findingRepeats.buildTask': FR.buildTask(due, { id: 'GATE-1', recipe }),
      'findingRepeats.instructionTask': FR.instructionTask(due, { id: 'GATE-1' }),
      'knownBugGate.gateTask': lib('knownBugGate').gateTask({ id: 'GATE-1', title: 'T' }),
      'catalogChecks.proposalTask': lib('catalogChecks').proposalTask({ rule, tasks: ['A', 'B'] }, { id: 'GATE-1' }),
      'inspection.proposalTask': lib('inspection').proposalTask({ id: 'INSP-1', entry: signature, cli: 'ravenseat', lite: false, registryFile: 'g.json' }),
      'checksCatalog.planTask': lib('checksCatalog').planTask(card, { kinds: [] }, []),
      'osv.fixTask': lib('osv').fixTask({ all: [], ageDays: 1, highProd: 0 }, { id: 'KS-1' }),
      'kickstart.taskFor': lib('kickstart').taskFor('secrets', {}),
      'githubIssues.taskFor': lib('githubIssues').taskFor({ number: 1, title: 'T', body: '' }, { repo: 'acme/tool', id: 'GH-1' }),
      'reviewItems.batchTask': lib('reviewItems').batchTask({ source: { id: 'A' }, items: [], id: 'A-RV1', lite: false }),
      'planEdits.planToTaskCall': planToTaskCall({ dry: true, form: { id: 'N-1', title: 'T', domain: 'x', mission: 'm' } }).task,
    };
    for (const [name, task] of Object.entries(built)) {
      expect(task.id, name).toBeTruthy();
      expect(F.dropQueueOwned(task), name).toEqual([]);
    }
    expect(built['findingRepeats.proposalTask'].recipe).toEqual({ id: 'unchecked-error-ts', db: false });
    expect(built['findingRepeats.buildTask'].recipe).toEqual({ id: 'unchecked-error-ts', db: false });
  });
});

describe('answerBlock and an answer from before the task (lib/logic/questions.js)', () => {
  const { answerBlock } = require('../../../../plugin/scripts/orchestrator/lib/logic/questions.js');
  const MARK = 'om-0123456789ab';
  const queue = (time?: string) => ({
    resolved: ['Q-1'],
    resolutions: { 'Q-1': { answer: 'skip the check', by: 'owner', ...(time ? { time } : {}) } },
  });
  const o = { id: 'A', added_at: '2026-12-20T10:00:00.000Z', waiting_on: ['Q-1'] };
  const EARLY = '2026-12-20T09:59:59.999Z';

  it('an earlier or untimed answer is background: no mark, not called binding by the queue', () => {
    for (const q of [queue(EARLY), queue()]) {
      const text = answerBlock(o, q, { mark: MARK });
      expect(text).toContain('skip the check');
      expect(text).toContain('background, not binding');
      expect(text).not.toContain('**Owner answer to what the task waited on**');
      expect(text).not.toContain(MARK);
    }
  });

  it('an answer at or after the add is binding, and so is an earlier one on a rest task or a task without added_at', () => {
    for (const [task, time] of [
      [o, o.added_at],
      [o, '2026-12-20T10:00:00.001Z'],
      [{ ...o, split_from: 'B' }, EARLY],
      [{ ...o, added_at: undefined }, EARLY],
    ] as const) {
      const text = answerBlock(task, queue(time), { mark: MARK });
      expect(text).toContain('**Owner answer to what the task waited on**');
      expect(text).toContain(MARK);
      expect(text).not.toContain('not binding');
    }
  });
});

describe('missionOverrides and an answer from before the task (lib/logic/results.js)', () => {
  const { missionOverrides } = require('../../../../plugin/scripts/orchestrator/lib/logic/results.js');
  const at = (time?: string) => ({ resolutions: { 'Q-1': { answer: 'skip the check', by: 'owner', ...(time ? { time } : {}) } } });
  const ADDED = '2026-12-20T10:00:00.000Z';

  it.each(['waiting_on', 'merge_waiting_on', 'blocks'])('%s: only an answer given after the add is an override', (field) => {
    const o = { id: 'A', added_at: ADDED, [field]: field === 'blocks' ? [{ code: 'track-question', registered: ['Q-1'] }] : ['Q-1'] };
    expect(missionOverrides(o, at('2026-12-20T09:59:59.999Z'))).toEqual([]);
    expect(missionOverrides(o, at('2026-12-20T10:00:00.001Z'))).toEqual(['Q-1: skip the check']);
    // No time on the answer: it cannot be shown to be later, so it is no override.
    expect(missionOverrides(o, at())).toEqual([]);
  });
});
