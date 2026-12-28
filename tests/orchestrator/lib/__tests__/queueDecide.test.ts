// =============================================================
// queueDecide.test.ts: `ravenseat decide` (cli/decide.mjs), and `approve` / `qa ok` with --by, run as processes against a temporary queue (QUEUE_FOLDER, QUEUE_GIT, QUEUE_TIME_LOG), never the
// real one.
//
// Why: /ravenseat:decide only runs the commands `ravenseat decide --json` gives it, so the list, its order and the exact command
// per option are the contract. The owner's answers must be recorded as the owner's (--by owner), and the board's own
// switches must be settable from Claude Code (the Cloud tab is hidden by default).
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig') as any;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const DEC = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;

const QUEUE = resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');

let folder: string;
const env = () => ({
  ...process.env,
  QUEUE_FOLDER: folder,
  QUEUE_GIT: folder,
  QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
});
const run = (...args: string[]) => execFileSync(process.execPath, [QUEUE, ...args], { env: env(), encoding: 'utf8' });
const queue = () => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));

// The start queue of beforeEach, for the tests that seed it again with one more task (seedQueue, SEED-QUEUE-2).
const START_TASKS = [
  { id: 'T-1', title: 'Needs vendor', status: 'waiting', class: 'K', value: 3, waiting_on: ['Q-1'] },
  { id: 'T-2', title: 'After vendor', status: 'waiting', class: 'K', value: 3, depends_on: ['T-1'] },
  { id: 'T-5', title: 'Add export', status: 'proposed', class: 'K', value: 3 },
  { id: 'T-9', title: 'Login form', status: 'done', class: 'K', value: 2, qa_status: 'waiting' },
];
const START_QUESTION = { 'Q-1': { type: 'question', text: 'Which vendor?', recommendation: 'Vendor B', choices: ['Vendor A', 'Vendor B'] } };
const seedWith = (...more: Record<string, unknown>[]) =>
  seedQueue(folder, {
    // add needs a domain and a mission; the decide cards do not read them.
    tasks: [...START_TASKS, ...more].map((t) => ({ domain: 'client', mission: 'x', ...t })),
    extra: { question: START_QUESTION },
  });
const guarded = (from: string, note: string) => ({ id: 'T-20', title: 'Guarded', status: 'review', class: 'K', blocks: [{ code: 'merge-guard', from, note }] });

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'ravenseat-decide-'));
  writeFileSync(
    join(folder, 'queue.json'),
    JSON.stringify({
      tasks: [
        { id: 'T-1', title: 'Needs vendor', status: 'waiting', class: 'K', value: 3, waiting_on: ['Q-1'] },
        { id: 'T-2', title: 'After vendor', status: 'waiting', class: 'K', value: 3, depends_on: ['T-1'] },
        { id: 'T-5', title: 'Add export', status: 'proposed', class: 'K', value: 3 },
        { id: 'T-9', title: 'Login form', status: 'done', class: 'K', value: 2, qa_status: 'waiting' },
      ],
      question: {
        'Q-1': { type: 'question', text: 'Which vendor?', recommendation: 'Vendor B', choices: ['Vendor A', 'Vendor B'] },
      },
      resolved: [],
    }),
  );
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('ravenseat decide', () => {
  it('--json: every item with its impact line and the exact command per option, the question first', () => {
    const j = JSON.parse(run('decide', '--json'));
    expect(j.count).toBe(3);
    expect(j.listening).toBe(false);
    expect(j.items.map((x: any) => x.key)).toEqual(['decide:Q-1', 'approve:T-5', 'check:T-9']);
    const q = j.items[0];
    expect(q.nr).toBe(1);
    expect(q.impact_line).toMatch(/^unlocks 2 tasks/);
    // The choices in their written order (B24): the number in the list is the --choice number; the recommended one is marked.
    expect(q.options.map((o: any) => [o.label, o.recommended, o.cli])).toEqual([
      ['Vendor A', false, 'ravenseat resolve Q-1 --choice 1 --by owner'],
      ['Vendor B', true, 'ravenseat resolve Q-1 --choice 2 --by owner'],
    ]);
    expect(q.free.cli).toBe('ravenseat resolve Q-1 --answer "<text>" --by owner');
    expect(j.items[1].options.map((o: any) => o.cli)).toEqual([
      'ravenseat approve T-5 --by owner',
      'ravenseat cancel T-5 --remark declined --by owner',
    ]);
    expect(j.items[2].options.map((o: any) => o.cli)).toEqual(['ravenseat qa ok T-9 --by owner', 'ravenseat qa deviation T-9 "<text>" --by owner']);
    expect(j.decided).toEqual([]);
  });

  it('prints the list for a human, and never writes', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const out = run('decide');
    expect(out).toContain('Waiting on you: 3 decisions, most impact first');
    // IN-17 #3b: the brief format is the default (ownerQuestions.format); the plain head line is tested below.
    expect(out).toContain('1. [Q-1] ');
    expect(out).toContain('   Question: Which vendor?');
    expect(out).toContain('As recommended: Vendor B');
    expect(out).not.toContain('(recommended) (recommended)');
    expect(out).toContain('ravenseat approve T-5 --by owner');
    expect(run('decide', '--max', '1')).toContain('... and 2 more');
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
  });

  it('AUTO-2b-RV1: the away hint names a queued-asks file that does not parse; a missing file prints no away line', () => {
    expect(run('decide')).not.toMatch(/Away mode:/);
    writeFileSync(join(folder, 'queued-asks.json'), '{"ask-1": {"status": "queued"');
    const out = run('decide');
    expect(out).toMatch(/Away mode: .*queued-asks\.json does not parse/);
    expect(out).toMatch(/the queued asks cannot be counted/);
  });

  it('a stopped merge in review gets a card with the next step; a running fix round does not', () => {
    const q = queue();
    const from = new Date().toISOString();
    q.tasks.push(
      { id: 'T-20', title: 'Guarded', status: 'review', class: 'K', blocks: [{ code: 'merge-guard', from, note: 'protected paths the task does not own' }] },
      { id: 'T-21', title: 'Fixing', status: 'running', class: 'K', start: from, blocks: [{ code: 'gate-red', from }] },
    );
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const j = JSON.parse(run('decide', '--json'));
    const card = j.items.find((x: any) => x.id === 'T-20');
    expect(card).toMatchObject({ verb: 'unstick', kind: 'stopped', kindName: 'Stopped by the merge guard' });
    expect(card.context[0]).toContain('protected paths');
    expect(card.context[1]).toContain('ravenseat merge T-20 --allow-guard');
    // U4: "Seen" is recorded (decide --seen), so the card stays gone until its facts change.
    expect(card.options.map((o: any) => [o.label, o.cli])).toEqual([['Seen', 'ravenseat decide --seen T-20 --by owner']]);
    expect(j.items.some((x: any) => x.id === 'T-21')).toBe(false);
  });

  it('"Seen" stays gone across lists until the facts change (U4, audit 4.2)', () => {
    const from = new Date().toISOString();
    seedWith(guarded(from, 'protected paths'));
    expect(JSON.parse(run('decide', '--json')).items.some((x: any) => x.id === 'T-20')).toBe(true);
    // An owner question cannot be marked Seen, and --by owner is needed.
    expect(() => run('decide', '--seen', 'Q-1', '--by', 'owner')).toThrow();
    expect(() => run('decide', '--seen', 'T-20')).toThrow();
    expect(run('decide', '--seen', 'T-20', '--by', 'owner')).toContain('Seen T-20: hidden until its facts change.');
    const after = JSON.parse(run('decide', '--json'));
    expect(after.items.some((x: any) => x.id === 'T-20')).toBe(false);
    expect(after.count).toBe(3);
    // Another stop on the same task is a new fact: the card is back.
    seedWith(guarded(from, 'another path now'));
    expect(JSON.parse(run('decide', '--json')).items.some((x: any) => x.id === 'T-20')).toBe(true);
  });

  it('--apply-recommended --ids all marks the Seen cards instead of refusing them (U4)', () => {
    seedWith(guarded(new Date().toISOString(), 'protected paths'));
    run('decide');
    const out = run('decide', '--apply-recommended', '--ids', 'all');
    expect(out).toContain('Seen T-20: hidden until its facts change.');
    expect(out.split('\n').filter((l) => /^Applied /.test(l)).length).toBe(3);
    expect(queue().tasks.find((o: any) => o.id === 'T-5').approved_by).toBe('owner');
    expect(JSON.parse(run('decide', '--json')).count).toBe(0);
  });

  it('the commands it lists record the owner, and the answers show under --today', () => {
    run('resolve', 'Q-1', '--choice', '2', '--by', 'owner');
    run('approve', 'T-5', '--by', 'owner');
    run('qa', 'ok', 'T-9', '--by', 'owner');
    const q = queue();
    expect(q.tasks.find((o: any) => o.id === 'T-5').approved_by).toBe('owner');
    expect(q.tasks.find((o: any) => o.id === 'T-9').qa_ok_by).toBe('owner');
    const j = JSON.parse(run('decide', '--json'));
    expect(j.count).toBe(0);
    expect(j.decided.map((d: any) => [d.verb, d.id]).sort()).toEqual([
      ['approve', 'T-5'],
      ['check', 'T-9'],
      ['decide', 'Q-1'],
    ]);
    expect(run('decide')).toContain('Nothing waiting on you.');
    expect(run('decide', '--today')).toContain('Decided today: 3');
  });

  // TSTL-8B: which stamps fall in the local day is tested with a fixed now in queueDecisions.test.ts; this test only checks
  // that the CLI prints the section. The stamps are now; a run that crossed local midnight is made once more.
  it('"Decided for you": an auto-accepted proposal and a delivery signal under --today and in --json, never in count', () => {
    const day = new Date().toDateString();
    const start = readFileSync(join(folder, 'queue.json'), 'utf8');
    try {
      decidedForYouPrints();
    } catch (e) {
      if (new Date().toDateString() === day) throw e;
      writeFileSync(join(folder, 'queue.json'), start);
      decidedForYouPrints();
    }
  });
  const decidedForYouPrints = () => {
    const q = queue();
    const now = new Date().toISOString();
    q.tasks.push(
      { id: 'T-7', title: 'Follow-up retry', status: 'waiting', class: 'K', value: 2, approved: now },
      {
        id: 'T-8',
        title: 'Export rework',
        status: 'review',
        class: 'K',
        value: 2,
        decision_signals: { at: now, tip: 'abc', signals: [{ category: 'dependency', what: '1 new package: date-fns', items: ['date-fns'], asked: false, told: false }], not_asked: ['dependency'] },
      },
    );
    q.auto_accepted = [{ id: 'T-7', at: now, reason: 'class K' }];
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const j = JSON.parse(run('decide', '--json'));
    expect(j.count).toBe(3);
    expect(j.decided_for_you.map((d: any) => [d.id, d.category])).toEqual([
      ['T-7', 'Follow-up tasks'],
      ['T-8', 'New package'],
    ]);
    const today = run('decide', '--today');
    expect(today).toContain('Decided for you: 2');
    expect(today).toContain('T-8: New package: 1 new package: date-fns (The agent decided, not asked)');
    expect(today).toMatch(/undo: \S+ proposals undo T-7/);
    expect(run('decide')).toContain('Decided for you: 2 (');
  };
});

// IN-17 #3b: the owner answers in bulk ("as recommended", "all except 2; 2: ..."), so the text list is numbered with the
// id next to the number, one context line, Question: and Recommendation:, and one closing line. ownerQuestions.format
// plain gives the old output.
describe('ravenseat decide: the brief question format (IN-17)', () => {
  const lines = () => run('decide').split('\n');

  it('brief (default): "<n>. [<id>] <context>", Question:, Recommendation:, and the closing line', () => {
    const out = lines();
    const head = out.findIndex((l) => l.startsWith('1. [Q-1] '));
    expect(out[head]).toMatch(/^1\. \[Q-1\] .*T-1.*unlocks 2 tasks/);
    expect(out[head + 1]).toBe('   Question: Which vendor?');
    expect(out[head + 2]).toBe('   Recommendation: Vendor B');
    // The other kinds of decision follow the same three lines, with their recommended option.
    const two = out.findIndex((l) => l.startsWith('2. [T-5] '));
    expect(out[two]).toContain('Add export');
    expect(out[two + 1]).toBe('   Question: Approve or Decline?');
    expect(out[two + 2]).toBe('   Recommendation: Approve');
    // The recommendation is said once, and the per-option commands are still there.
    expect(out.filter((l) => l.includes('Recommendation: Vendor B')).length).toBe(1);
    expect(out.join('\n')).toContain('ravenseat resolve Q-1 --choice 2 --by owner');
    expect(out).toContain('Answer "as recommended", or for example "all except 2; 2: <your answer>".');
  });

  it('a question with no recommendation says so (never applied in bulk)', () => {
    const q = queue();
    q.question['Q-1'] = { type: 'question', text: 'Which vendor?' };
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const out = lines();
    const head = out.findIndex((l) => l.startsWith('1. [Q-1] '));
    // "No recommendation: <reason>" (audit gap 5); a question without a reason gets the default one.
    expect(out[head + 2]).toBe('   No recommendation: none was given, so this needs your call');
  });

  // SETTINGS-CUT-B: ownerQuestions.format is retired; brief is the only format, and a leftover "plain" changes nothing.
  it('a leftover ownerQuestions.format plain changes nothing: still the brief head and the closing line', () => {
    const cfg = join(folder, 'queue.config.json');
    writeFileSync(cfg, JSON.stringify({ ownerQuestions: { format: 'plain' } }));
    const out = execFileSync(process.execPath, [QUEUE, 'decide'], { env: { ...env(), QUEUE_CONFIG: cfg }, encoding: 'utf8' });
    expect(out).toContain('1. [Q-1] ');
    expect(out).toContain('Answer "as recommended"');
    expect(out).not.toContain('1. DECIDE  Q-1');
  });

  it('the setting is retired: no default, no row', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
    expect(KK.STANDARD.ownerQuestions.format).toBeUndefined();
    expect(R.rowFor('ownerQuestions.format')).toBeFalsy();
    expect(Object.hasOwn(KK.RETIRED_SETTINGS, 'ownerQuestions.format')).toBe(true);
  });
});

// IN-17 #3c: "as recommended" / "all except 2" in one command, by ids (never list numbers), through the same per-item
// commands decide prints, so the queue and the logs get exactly what the single answers would write.
describe('ravenseat decide --apply-recommended (IN-17)', () => {
  const tryRun = (...args: string[]) => {
    try {
      return { code: 0, out: run(...args) };
    } catch (e: any) {
      return { code: e.status as number, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  };
  const approved = (id: string) => queue().tasks.find((o: any) => o.id === id).approved_by ?? null;
  const qaOk = (id: string) => queue().tasks.find((o: any) => o.id === id).qa_ok_by ?? null;
  const resolvedIds = () => (queue().resolved ?? []).map((r: any) => (typeof r === 'string' ? r : r.sp ?? r.id));

  it('applies the recommendation of every listed id, one line each', () => {
    const r = tryRun('decide', '--apply-recommended', '--ids', 'Q-1,T-5,T-9');
    expect(r.code).toBe(0);
    expect(resolvedIds()).toContain('Q-1');
    expect(approved('T-5')).toBe('owner');
    expect(qaOk('T-9')).toBe('owner');
    const applied = r.out.split('\n').filter((l) => /^Applied /.test(l));
    expect(applied.length).toBe(3);
    expect(applied.join('\n')).toContain('ravenseat resolve Q-1 --choice 2 --by owner');
  });

  it('all except one, ending with what was applied and what is still open (OQ-PARTIAL-ECHO)', () => {
    const r = tryRun('decide', '--apply-recommended', '--ids', 'Q-1,T-5,T-9', '--except', 'T-5');
    expect(r.code).toBe(0);
    expect(approved('T-5')).toBeNull();
    expect(resolvedIds()).toContain('Q-1');
    expect(qaOk('T-9')).toBe('owner');
    const tail = r.out.trimEnd().split('\n').slice(-2);
    expect(tail).toEqual(['Applied: Q-1, T-9', 'Still open: T-5 (Approve)']);
  });

  // OQ-GROUP: more than six items are grouped by theme in a table; the numbers stay the list's own.
  it('a long list prints themes with a table, --full the cards; answers by number still map', () => {
    const more = [30, 31, 32, 33, 34].map((n) => ({ id: `T-${n}`, title: `Proposal ${n}`, status: 'proposed', class: 'K', value: 3 }));
    seedWith(...more);
    const out = run('decide').split('\n');
    expect(out.join('\n')).toContain('Waiting on you: 8 decisions');
    const head = out.indexOf('Proposed tasks (6)');
    expect(head).toBeGreaterThan(-1);
    expect(out[head + 1]).toBe('  Recommendation for all 6: Approve');
    expect(out[head + 2]).toMatch(/^ {2}Nr \| Id +\| What +\| Recommendation$/);
    expect(out.some((l) => /^ {2}1 +\| Q-1 +\| Which vendor\? +\| Vendor B$/.test(l))).toBe(true);
    expect(out.some((l) => l.startsWith('1. [Q-1] '))).toBe(false);
    expect(out.join('\n')).toContain('decide --full');
    expect(run('decide', '--full')).toContain('1. [Q-1] ');
    run('decide');
    const r = tryRun('decide', '--apply-recommended', '--ids', '1');
    expect(r.code, r.out).toBe(0);
    expect(resolvedIds()).toContain('Q-1');
  });

  it('refuses a question without a recommendation and applies nothing; --partial applies the rest', () => {
    const q = queue();
    q.question['Q-1'] = { type: 'question', text: 'Which vendor?' };
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const r = tryRun('decide', '--apply-recommended', '--ids', 'Q-1,T-5');
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/Q-1.*no recommendation/);
    expect(approved('T-5')).toBeNull();
    const p = tryRun('decide', '--apply-recommended', '--ids', 'Q-1,T-5', '--partial');
    expect(p.code).not.toBe(0); // something was refused, so not a clean exit
    expect(approved('T-5')).toBe('owner');
    expect(resolvedIds()).not.toContain('Q-1');
    // An id that is not waiting on the owner is refused by name too.
    expect(tryRun('decide', '--apply-recommended', '--ids', 'T-404').out).toContain('T-404');
  });

  // DECIDE-ID-COLLIDE-1 (FR-159): a track whose question id is its task id gives two entries under one id: the
  // delivery's ANSWER notice (nothing recommended) and the registered question with its recommendation.
  describe('one id with a delivery notice and a question (DECIDE-ID-COLLIDE-1)', () => {
    const delivery = (block: Record<string, unknown> = {}) => ({
      id: 'T-20', title: 'Delivered', status: 'review', class: 'K',
      blocks: [{ code: 'track-question', from: new Date().toISOString(), note: 'the track asks', registered: ['T-20'], ...block }],
    });
    const seedBoth = (question: Record<string, unknown> | null, block: Record<string, unknown> = {}) =>
      seedQueue(folder, {
        // T-21 waits on the delivery, so its notice has more impact than the question and comes first (as in FR-159).
        tasks: [...START_TASKS, delivery(block), { id: 'T-21', title: 'After it', status: 'waiting', class: 'K', depends_on: ['T-20'] }].map((t) => ({ domain: 'client', mission: 'x', ...t })),
        extra: { question: { ...START_QUESTION, ...(question ? { 'T-20': question } : {}) } },
      });
    const DESIGN = { type: 'question', text: 'Keep the launch key?', recommendation: 'Keep it', choices: ['Drop it', 'Keep it'] };

    // ASK-ONCE-1 (FR-235): the registered question is the only card, so there is no notice to count as Seen.
    it('shows the registered question alone, and applies it', () => {
      seedBoth(DESIGN);
      const kinds = JSON.parse(run('decide', '--json')).items.filter((x: any) => x.id === 'T-20').map((x: any) => x.verb);
      expect(kinds).toEqual(['decide']);
      const r = tryRun('decide', '--apply-recommended', '--ids', 'T-20,T-5');
      expect(r.code, r.out).toBe(0);
      expect(queue().resolutions['T-20'].answer).toBe('Keep it');
      expect(r.out).not.toContain('Seen T-20');
      expect(approved('T-5')).toBe('owner');
      expect(JSON.parse(run('decide', '--json')).items.some((x: any) => x.id === 'T-20')).toBe(false);
    });

    it('a question the track wrote as free text is not answered: the notice stays and the output says so', () => {
      seedBoth(DESIGN, { unfilled: 1 });
      const r = tryRun('decide', '--apply-recommended', '--ids', 'T-20');
      expect(r.code, r.out).toBe(0);
      expect(queue().resolutions['T-20'].answer).toBe('Keep it');
      expect(r.out).toMatch(/T-20: .*free text.*still waits/);
      expect(r.out).not.toContain('Seen T-20');
      expect(JSON.parse(run('decide', '--json')).items.filter((x: any) => x.id === 'T-20').map((x: any) => x.verb)).toEqual(['unstick']);
    });

    it('a lone notice, or one beside a question with no recommendation, is still refused', () => {
      seedBoth(null);
      const lone = tryRun('decide', '--apply-recommended', '--ids', 'T-20');
      expect(lone.code).toBe(1);
      expect(lone.out).toMatch(/Refused T-20: no recommendation/);
      seedBoth({ type: 'question', text: 'Keep the launch key?', choices: ['Drop it', 'Keep it'] });
      const open = tryRun('decide', '--apply-recommended', '--ids', 'T-20');
      expect(open.code).toBe(1);
      expect(open.out).toMatch(/Refused T-20: no recommendation/);
      expect(queue().resolutions?.['T-20']).toBeUndefined();
    });

    it('bulkCard: only a notice with no other safe choice than Seen steps aside, and "recommended" in a file follows it', () => {
      const keep = { label: 'Seen', recommended: false, action: { type: 'keep', id: 'A' } };
      const text = { label: 'Write', recommended: false, needsText: 'x', action: { type: 'track-answer', id: 'A', text: null } };
      const question = { id: 'A', verb: 'decide', options: [{ label: 'Yes', recommended: true, action: { type: 'resolve', sp: 'A', choice: 1 } }] };
      const notice = { id: 'A', verb: 'unstick', options: [text, keep] };
      const requeue = { id: 'A', verb: 'unstick', options: [{ label: 'Requeue', recommended: true, action: { type: 'requeue', id: 'A' } }, keep] };
      expect(DEC.bulkCard([notice, question], 'A')).toEqual({ card: question, notices: [notice] });
      expect(DEC.bulkCard([notice], 'A')).toEqual({ card: notice, notices: [] });
      expect(DEC.bulkCard([requeue, question], 'A')).toEqual({ card: requeue, notices: [] });
      expect(DEC.bulkCard([notice], 'B')).toEqual({ card: null, notices: [] });
      const plan = DEC.answerPlan([notice, question], [{ id: 'A', answer: 'recommended' }]);
      expect(plan.errors).toEqual([]);
      expect(plan.apply[0].args).toEqual(['resolve', 'A', '--choice', '1', '--by', 'owner']);
    });
  });

  // FIXCAP-ANSWERED-1 (FR-171), through the real entries: set done, set waiting again, and cancel.
  it('set done and cancel close the round question of the task, said as system and not as decided by the owner', () => {
    const ask = (id: string) => ({ type: 'question', text: `${id}: another fix round?`, recommendation: 'Another fix round', choices: ['Another fix round', 'Take it over'] });
    seedQueue(folder, {
      tasks: [...START_TASKS, { id: 'T-40', title: 'Merged', status: 'review', class: 'K' }].map((t) => ({ domain: 'client', mission: 'x', ...t })),
      extra: { question: { ...START_QUESTION, 'T-40.fixcap1': ask('T-40'), 'T-40.layout': ask('T-40'), 'T-5.plateau1': ask('T-5') } },
    });
    const listed = () => JSON.parse(run('decide', '--json')).items.map((x: any) => x.id);
    expect(listed()).toEqual(expect.arrayContaining(['T-40.fixcap1', 'T-40.layout', 'T-5.plateau1']));
    expect(run('set', 'T-40', 'done', '--without-cost')).toContain('Closed T-40.fixcap1 (system: task done, no round needed).');
    expect(run('cancel', 'T-5')).toContain('Closed T-5.plateau1 (system: task cancelled, no round needed).');
    expect(queue().resolutions['T-40.fixcap1'].by).toBe('system');
    const after = listed();
    expect(after).toContain('T-40.layout');
    expect(after).not.toContain('T-40.fixcap1');
    expect(after).not.toContain('T-5.plateau1');
    expect(run('decide', '--today')).not.toContain('fixcap1');
    run('set', 'T-40', 'waiting');
    expect(listed()).toContain('T-40.fixcap1');
  });

  // IN-20 FL-2: the owner answers by list position ("1-5,7", "all except 4", "explain 2"). The positions map through the
  // ids of the list `decide` printed last, and a list that changed since is refused by id.
  describe('list positions from the list just printed (IN-20 FL-2)', () => {
    it('a range: "2-3" applies the second and third item only', () => {
      run('decide');
      const r = tryRun('decide', '--apply-recommended', '--ids', '2-3');
      expect(r.code, r.out).toBe(0);
      expect(resolvedIds()).not.toContain('Q-1');
      expect(approved('T-5')).toBe('owner');
      expect(qaOk('T-9')).toBe('owner');
    });

    it('"all except 2" applies every item but the second; positions and ids mix', () => {
      run('decide', '--json');
      expect(tryRun('decide', '--apply-recommended', '--ids', 'all except 2').code).toBe(0);
      expect(approved('T-5')).toBeNull();
      expect(resolvedIds()).toContain('Q-1');
      expect(qaOk('T-9')).toBe('owner');
    });

    it('"explain 2" prints item 2 in full and applies nothing', () => {
      run('decide');
      const before = readFileSync(join(folder, 'queue.json'), 'utf8');
      const r = tryRun('decide', '--apply-recommended', '--ids', 'explain 2');
      expect(r.code).toBe(0);
      expect(r.out).toContain('2. [T-5] ');
      expect(r.out).toContain('Question: Approve or Decline?');
      expect(r.out).toContain('ravenseat approve T-5 --by owner');
      expect(r.out).not.toContain('[Q-1]');
      expect(r.out).not.toMatch(/^Applied /m);
      expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
    });

    it('a stale list is refused, naming the ids that changed; nothing is applied', () => {
      run('decide');
      const q = queue();
      q.question['Q-2'] = { type: 'question', text: 'Which port?', recommendation: '8080', choices: ['80', '8080'] };
      q.tasks.push({ id: 'T-3', title: 'Port', status: 'waiting', class: 'K', value: 5, waiting_on: ['Q-2'] });
      writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
      const r = tryRun('decide', '--apply-recommended', '--ids', '1-2');
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/changed since/);
      expect(r.out).toContain('Q-2');
      expect(resolvedIds()).toEqual([]);
      expect(approved('T-5')).toBeNull();
      // Plain ids need no printed list and still work.
      expect(tryRun('decide', '--apply-recommended', '--ids', 'T-5').code).toBe(0);
    });

    // FL-3: `ravenseat since` numbers its grouped digest 1..n in its own order. An answer by those numbers right after
    // `since` must map through the list since printed, not decide's, and a number that is no decision is refused.
    it('numbers from the since digest map through the list since printed', () => {
      const groups = JSON.parse(run('since', '--json')).groups as { items: { nr: number; id: string }[] }[];
      const nrOf = (id: string) => groups.flatMap((g) => g.items).find((i) => i.id === id)!.nr;
      const r = tryRun('decide', '--apply-recommended', '--ids', String(nrOf('T-9')));
      expect(r.code, r.out).toBe(0);
      expect(qaOk('T-9')).toBe('owner');
      expect(approved('T-5')).toBeNull();
      expect(resolvedIds()).not.toContain('Q-1');
    });

    it('a since number that is no decision (the batch queue) is refused by id; nothing is applied', () => {
      const q = queue();
      q.tasks.push({ id: 'B-1', title: 'Small', status: 'waiting', class: 'K', value: 3, batched: true });
      writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
      const groups = JSON.parse(run('since', '--json')).groups as { items: { nr: number; id: string }[] }[];
      const all = groups.flatMap((g) => g.items);
      const batchNr = all.find((i) => i.id === 'batch')!.nr;
      const r = tryRun('decide', '--apply-recommended', '--ids', all.map((i) => i.nr).join(','));
      expect(r.code).not.toBe(0);
      expect(r.out).toContain(`${batchNr} is [batch]`);
      expect(approved('T-5')).toBeNull();
      expect(qaOk('T-9')).toBeNull();
    });

    it('positions with no list printed yet are refused', () => {
      const r = tryRun('decide', '--apply-recommended', '--ids', '1');
      expect(r.code).not.toBe(0);
      expect(r.out).toMatch(/ravenseat decide/);
      expect(approved('T-5')).toBeNull();
    });
  });

  it('writes the same rows as the single commands (queue and time log)', () => {
    const strip = (v: any): any =>
      Array.isArray(v)
        ? v.map(strip)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).filter(([k]) => !/(^|_)(at|time|ts|pid)$|^(at|time|date|from|updated)$/i.test(k)).map(([k, x]) => [k, strip(x)]))
          : typeof v === 'string'
            ? v.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>')
            : v;
    const snapshot = () => {
      const log = (() => {
        try {
          return readFileSync(join(folder, 'times.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => strip(JSON.parse(l)));
        } catch {
          return [];
        }
      })();
      const q = queue();
      return strip({ resolved: q.resolved, tasks: q.tasks, question: q.question, log });
    };
    const start = readFileSync(join(folder, 'queue.json'), 'utf8');
    run('resolve', 'Q-1', '--choice', '2', '--by', 'owner');
    run('approve', 'T-5', '--by', 'owner');
    const single = snapshot();
    writeFileSync(join(folder, 'queue.json'), start);
    rmSync(join(folder, 'times.jsonl'), { force: true });
    run('decide', '--apply-recommended', '--ids', 'Q-1,T-5');
    expect(snapshot()).toEqual(single);
  });
});

describe('ravenseat decide: the card fields (section 6.1 of plans/autonomi-nivaa-utredning.md)', () => {
  it('a new-format question prints its category, both consequence lines and why, in the board order; an approval gets its lines from code', () => {
    const q = queue();
    q.question['Q-1'] = {
      ...q.question['Q-1'],
      category: 'product',
      context: 'Both vendors cover the export.',
      if_yes: 'Vendor B is set up this round.',
      if_no: 'Vendor A needs one more round for its login.',
    };
    writeFileSync(join(folder, 'queue.json'), JSON.stringify(q));
    const j = JSON.parse(run('decide', '--json'));
    expect(j.items[0]).toMatchObject({ category: 'product', categoryTitle: 'What a feature should do', ifYes: 'Vendor B is set up this round.' });
    const out = run('decide').split('\n');
    const at = (s: string) => out.findIndex((l) => l.includes(s));
    expect(at('   Category: What a feature should do')).toBeGreaterThan(-1);
    expect(at('   If you follow the recommendation: Vendor B is set up this round.')).toBeGreaterThan(at('Recommendation: Vendor B'));
    expect(at('   If you choose something else: Vendor A needs one more round')).toBeGreaterThan(at('If you follow the recommendation'));
    expect(at('   Why: Both vendors cover the export.')).toBeGreaterThan(at('If you choose something else'));
    expect(at('If you choose something else: Nothing changes, and it stays declined.')).toBeGreaterThan(at('APPROVE'));
  });

  it('OQ-WHYNOW: a question with why_now prints "Why now:" right after the recommendation, and has whyNow in --json', () => {
    seedQueue(folder, {
      tasks: START_TASKS.map((t) => ({ domain: 'client', mission: 'x', ...t })),
      extra: { question: { 'Q-1': { ...START_QUESTION['Q-1'], why_now: 'T-1 and T-2 stand still until it is answered.' } } },
    });
    expect(JSON.parse(run('decide', '--json')).items[0].whyNow).toBe('T-1 and T-2 stand still until it is answered.');
    const out = run('decide').split('\n');
    const rec = out.indexOf('   Recommendation: Vendor B');
    expect(out[rec + 1]).toBe('   Why now: T-1 and T-2 stand still until it is answered.');
  });

  it('an old post prints no category and no consequence lines', () => {
    const out = run('decide');
    expect(out).not.toContain('Why now:');
    expect(out).not.toContain('Category:');
    expect(out.split('\n').filter((l) => l.includes('If you follow the recommendation')).length).toBe(2); // the two machine cards (approval, QA check) only
  });
});

// PERM-10: a whole /decide round in one call, so the owner's permission dialog comes once per round, not once per item.
describe('ravenseat decide --apply <file> --by owner (PERM-10)', () => {
  const tryRun = (...args: string[]) => {
    try {
      return { code: 0, out: run(...args) };
    } catch (e: any) {
      return { code: e.status as number, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  };
  const task = (id: string) => queue().tasks.find((o: any) => o.id === id);
  const answers = (list: unknown) => {
    const f = join(folder, 'answers.json');
    writeFileSync(f, JSON.stringify(list));
    return f;
  };
  const logRows = () => {
    try {
      return readFileSync(join(folder, 'times.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };

  it('applies three answers in one call, each as its own owner row with the same actor', () => {
    // A deviation makes a fix task, which needs the domain and mission of the task it comes from.
    seedWith();
    const f = answers([
      { id: 'Q-1', answer: 'Vendor A', note: 'cheaper this year' },
      { id: 'T-5', answer: 'recommended' },
      { id: 'T-9', answer: '2', note: 'the button is cut off on mobile' },
    ]);
    const r = tryRun('decide', '--apply', f, '--by', 'owner');
    expect(r.code, r.out).toBe(0);
    expect(r.out.split('\n').filter((l) => /^Applied /.test(l))).toEqual([
      'Applied Q-1: ravenseat resolve Q-1 --choice 1 --answer "cheaper this year" --by owner',
      'Applied T-5: ravenseat approve T-5 --by owner',
      'Applied T-9: ravenseat qa deviation T-9 "the button is cut off on mobile" --by owner',
    ]);
    // YES-LIST-1: one line per id with the answer in words, and whether it is the recommended one.
    expect(r.out.slice(r.out.indexOf('Recorded (3)')).trim().split('\n').slice(1)).toEqual([
      '  Q-1 = "Vendor A" (NOT the recommendation: "Vendor B")',
      '  T-5 = "Approve" (as recommended)',
      '  T-9 = "Deviation" (NOT the recommendation: "QA ok")',
    ]);
    // Three writes, each recorded as the owner's, exactly as the three single commands record them.
    expect(queue().resolved).toContain('Q-1');
    expect(task('T-5').approved_by).toBe('owner');
    expect(task('T-9')).toMatchObject({ qa_status: 'deviation', qa_note: 'the button is cut off on mobile' });
    // Three decision rows in the time log, one per answer, all with the same actor (owner) from the cli.
    const rows = logRows().filter((x: any) => x.event === 'decision');
    expect(rows.map((x: any) => [x.key, x.chosen, x.by, x.surface])).toEqual([
      ['decide:Q-1', 'Vendor A', 'owner', 'cli'],
      ['approve:T-5', 'Approve', 'owner', 'cli'],
      ['check:T-9', 'Deviation', 'owner', 'cli'],
    ]);
  });

  it('writes the same rows as the single commands (queue and time log)', () => {
    const strip = (v: any): any =>
      Array.isArray(v)
        ? v.map(strip)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).filter(([k]) => !/(^|_)(at|time|ts|pid)$|^(at|time|date|from|updated)$/i.test(k)).map(([k, x]) => [k, strip(x)]))
          : typeof v === 'string'
            ? v.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>')
            : v;
    const snapshot = () => {
      const q = queue();
      return strip({ resolved: q.resolved, tasks: q.tasks, question: q.question, log: logRows() });
    };
    const start = readFileSync(join(folder, 'queue.json'), 'utf8');
    run('resolve', 'Q-1', '--choice', '2', '--by', 'owner');
    run('cancel', 'T-5', '--remark', 'declined: not now', '--by', 'owner');
    run('qa', 'ok', 'T-9', '--by', 'owner');
    const single = snapshot();
    writeFileSync(join(folder, 'queue.json'), start);
    rmSync(join(folder, 'times.jsonl'), { force: true });
    const f = answers([
      { id: 'Q-1', answer: 'recommended' },
      { id: 'T-5', answer: 'Decline', note: 'not now' },
      { id: 'T-9', answer: 'QA ok' },
    ]);
    expect(tryRun('decide', '--apply', f, '--by', 'owner').code).toBe(0);
    expect(snapshot()).toEqual(single);
  });

  it('one bad answer stops before any write and is named by its place and id', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const bad = [
      [{ id: 'Q-1', answer: 'recommended' }, { id: 'T-404', answer: 'recommended' }, { id: 'T-9', answer: 'QA ok' }, /answer 2 \(T-404\): not waiting on you/],
      [{ id: 'Q-1', answer: 'recommended' }, { id: 'T-5', answer: 'Maybe' }, { id: 'T-9', answer: 'QA ok' }, /answer 2 \(T-5\): "Maybe" is not one of its options/],
      [{ id: 'Q-1', answer: 'recommended' }, { id: 'T-9', answer: 'Deviation' }, { id: 'T-5', answer: '1' }, /answer 2 \(T-9\): "Deviation" needs a note/],
      [{ id: 'Q-1', answer: 'recommended' }, { id: 'T-5', answer: '7' }, { id: 'T-9', answer: '1' }, /answer 2 \(T-5\): has no option 7/],
      [{ id: 'Q-1', answer: 'recommended' }, { id: 'Q-1', answer: '1' }, { id: 'T-9', answer: '1' }, /answer 2 \(Q-1\): answered twice/],
      [{ id: 'Q-1', answer: 'recommended' }, { id: 'T-5', answer: 'Approve', note: 'nice' }, { id: 'T-9', answer: '1' }, /answer 2 \(T-5\): "Approve" takes no note/],
    ] as const;
    for (const [one, two, three, why] of bad) {
      const r = tryRun('decide', '--apply', answers([one, two, three]), '--by', 'owner');
      expect(r.code, r.out).toBe(1);
      expect(r.out).toMatch(why);
      expect(r.out).toContain('Nothing applied');
      expect(r.out).not.toMatch(/^Applied /m);
      expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
    }
  });

  it('an answer in the own words of a question; list numbers map through the list decide printed', () => {
    run('decide', '--json');
    const r = tryRun('decide', '--apply', answers([{ id: '1', answer: 'Vendor C, both are too slow' }, { id: '3', answer: 'recommended' }]), '--by', 'owner');
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Applied Q-1: ravenseat resolve Q-1 --answer "Vendor C, both are too slow" --by owner');
    expect(r.out).toContain('Applied T-9: ravenseat qa ok T-9 --by owner');
    expect(task('T-5').approved_by ?? null).toBeNull();
  });

  it('needs --by owner and a readable JSON list; refuses without writing', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const f = answers([{ id: 'T-5', answer: 'recommended' }]);
    expect(tryRun('decide', '--apply', f).code).toBe(2);
    const bad = join(folder, 'bad.json');
    writeFileSync(bad, '{ not json');
    expect(tryRun('decide', '--apply', bad, '--by', 'owner').out).toMatch(/Nothing applied: .*not readable JSON/);
    expect(tryRun('decide', '--apply', answers({ id: 'T-5' }), '--by', 'owner').out).toMatch(/JSON list of answers/);
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
  });
});

describe('answerSummary: the answer file in one line for the permission dialog (PERM-10)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const DEC = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
  it('lists every id with its answer, cut, and only "+ note" for a note', () => {
    const s = DEC.answerSummary([
      { id: 'Q-1', answer: 'Vendor A', note: 'a secret reason' },
      { id: 'T-5', answer: 'recommended' },
      { id: '$(rm -rf /)', answer: 'x'.repeat(80) },
    ]);
    expect(s).toMatch(/^3 answers: Q-1 = "Vendor A" \+ note; T-5 = "recommended"; \? = "x{39}…"$/);
    expect(s).not.toContain('secret');
    expect(DEC.answerSummary({})).toBe('not a list of answers');
    expect(DEC.answerSummary(Array.from({ length: 14 }, (_, i) => ({ id: `T-${i}`, answer: '1' })))).toMatch(/; and 2 more$/);
  });
});

// PERM-10 criterion 3: several tasks in one `add --file` with one --by owner is one call (so one dialog), and adds all.
describe('add --file with several tasks and one --by owner (PERM-10)', () => {
  it('adds every task of the file in the one call', () => {
    const f = join(folder, 'tasks.json');
    writeFileSync(
      f,
      JSON.stringify({
        tasks: [
          { id: 'N-1', title: 'First', class: 'K', domain: 'client', mission: 'x' },
          { id: 'N-2', title: 'Second', class: 'K', domain: 'client', mission: 'x' },
        ],
      }),
    );
    const out = run('add', '--file', f, '--by', 'owner');
    expect(out).toMatch(/N-1/);
    const ids = queue().tasks.map((o: any) => o.id);
    expect(ids).toEqual(expect.arrayContaining(['N-1', 'N-2']));
  });
});

// DECIDE-ZERO-REFUND-2 (review tests H1/M1, gap M2): the real decide process settles the owner line's spend on every
// exit. The spend is made the way the hook makes it (spend.js spendOwnerLinesWhy with the receipt its own shell parser,
// lineCallKeys, reads from the same command line), never with a key built by hand here.
describe('ravenseat decide: an owner line spent on a decide that applies nothing comes back (DECIDE-ZERO-REFUND-2)', () => {
  const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js') as any;
  const { hashOf } = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerSaid.js') as any;
  const R = 'raven' + 'seat';
  const KEY = 'uuid:u-77\u0000grant\u0000Q-1';
  const quote = (x: string) => (/^[\w.,-]+$/.test(x) ? x : `"${x}"`);
  /** The hook's spend for this command line: the line's key, plus the call's one-use receipt. */
  const spendFor = (args: string[]) => {
    const keys = SP.lineCallKeys(`${R} ${args.map(quote).join(' ')}`);
    expect(keys).toHaveLength(1);
    expect(SP.spendOwnerLinesWhy(folder, [KEY], { receipt: keys[0] })).toBe(true);
    SP.settleOwnerSpends('allow');
  };
  const runWith = (extra: Record<string, string>, args: string[]) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [QUEUE, ...args], { env: { ...env(), ...extra }, encoding: 'utf8' }) };
    } catch (e: any) {
      return { code: e.status as number, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  };
  /** Spends as the hook does, runs the decide, and answers whether the line came back (and the receipt is gone). */
  const decideAfterSpend = (args: string[], extra: Record<string, string> = {}) => {
    spendFor(args);
    expect(existsSync(join(folder, 'owner-said-spent', hashOf(KEY).slice(0, 40)))).toBe(true);
    const r = runWith(extra, args);
    const receipts = join(folder, 'owner-said-spent', 'receipts');
    expect(existsSync(receipts) ? readdirSync(receipts) : [], r.out).toEqual([]);
    return { ...r, back: SP.ownerLineUnspentWhy(folder, KEY) === true };
  };
  /** A live holder of the queue lock (this test process), so a child decide runs cannot get it. */
  const holdLock = () => {
    const dir = join(folder, '.lockState');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'owner-1.json'), JSON.stringify({ generation: 1, pid: process.pid, nonce: 'test', hostname: hostname(), started: new Date().toISOString() }));
  };
  const staleList = () => {
    run('decide');
    seedWith({ id: 'T-30', title: 'New one', status: 'proposed', class: 'K', value: 3 });
  };
  const approved = (id: string) => queue().tasks.find((o: any) => o.id === id).approved_by ?? null;

  it('a stale list: nothing applied, the line comes back and answers once more', () => {
    staleList();
    const args = ['decide', '--apply-recommended', '--ids', '1', '--by', 'owner'];
    const r = decideAfterSpend(args);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/list changed/);
    expect(r.back, r.out).toBe(true);
    // The same line answers once more: the hook's spend passes again.
    expect(SP.spendOwnerLinesWhy(folder, [KEY])).toBe(true);
    SP.settleOwnerSpends('allow');
  });

  it('every picked item refused without --partial: the line comes back', () => {
    const r = decideAfterSpend(['decide', '--apply-recommended', '--ids', 'T-404', '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Nothing applied/);
    expect(r.back, r.out).toBe(true);
  });

  it('a decide that applies an answer: the receipt is deleted and the line stays spent', () => {
    const r = decideAfterSpend(['decide', '--apply-recommended', '--ids', 'T-5', '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(approved('T-5')).toBe('owner');
    expect(r.back).toBe(false);
  });

  it('--partial that applies some items keeps the line spent', () => {
    // Q-1 without a recommendation: refused, so --partial applies T-5 only.
    seedQueue(folder, { tasks: START_TASKS.map((t) => ({ domain: 'client', mission: 'x', ...t })), extra: { question: { 'Q-1': { type: 'question', text: 'Which vendor?' } } } });
    const r = decideAfterSpend(['decide', '--apply-recommended', '--ids', 'Q-1,T-5', '--partial', '--by', 'owner']);
    expect(approved('T-5'), r.out).toBe('owner');
    expect(r.back).toBe(false);
  });

  it('every child failing (not at its time cap) applied nothing: the line comes back', () => {
    holdLock();
    const r = decideAfterSpend(['decide', '--apply-recommended', '--ids', 'T-5', '--by', 'owner'], { QUEUE_LOCK_WAIT_MS: '0' });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Failed T-5/);
    expect(r.out).not.toMatch(/time cap/);
    expect(r.back, r.out).toBe(true);
  });

  it('a child stopped at its time cap may have applied: the line stays spent', () => {
    holdLock();
    const r = decideAfterSpend(['decide', '--apply-recommended', '--ids', 'T-5', '--by', 'owner'], { QUEUE_DECIDE_CHILD_TIMEOUT_MS: '1500' });
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/time cap/);
    expect(r.back).toBe(false);
  });

  it('--apply <file> with a stale list number: nothing applied, the line comes back', () => {
    staleList();
    const f = join(folder, 'answers.json');
    writeFileSync(f, JSON.stringify([{ id: '1', answer: 'recommended' }]));
    const r = decideAfterSpend(['decide', '--apply', f, '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toMatch(/Nothing applied/);
    expect(r.back, r.out).toBe(true);
  });

  // reviewer-tests#2:M1: the stays-spent paths, each counted where it is written (a dropped count would refund a line
  // whose answer was carried out, so one line could answer twice).
  it('--seen on a fresh list number records Seen: the line stays spent', () => {
    seedWith(guarded(new Date().toISOString(), 'protected paths'));
    const n = JSON.parse(run('decide', '--json')).items.findIndex((x: any) => x.id === 'T-20') + 1;
    expect(n).toBeGreaterThan(0);
    const r = decideAfterSpend(['decide', '--seen', String(n), '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Seen T-20');
    expect(r.back).toBe(false);
  });

  it('--apply <file> whose child applies the answer: the line stays spent', () => {
    const f = join(folder, 'answers.json');
    writeFileSync(f, JSON.stringify([{ id: 'T-5', answer: 'recommended' }]));
    const r = decideAfterSpend(['decide', '--apply', f, '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(approved('T-5')).toBe('owner');
    expect(r.back).toBe(false);
  });

  it('--apply <file> with one leave-as-is answer: the owner answer is carried out, so the line stays spent', () => {
    const old = new Date(Date.now() - 5 * 24 * 3600_000).toISOString();
    seedWith({ id: 'T-40', title: 'Old pick', status: 'picked', class: 'K', value: 3, picked_by: 'someone', picked_at: old });
    const f = join(folder, 'answers.json');
    writeFileSync(f, JSON.stringify([{ id: 'T-40', answer: 'Keep it picked' }]));
    const r = decideAfterSpend(['decide', '--apply', f, '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Left T-40 as is');
    expect(r.back).toBe(false);
  });

  it('a Seen mark made through --apply-recommended: the line stays spent', () => {
    seedWith(guarded(new Date().toISOString(), 'protected paths'));
    const r = decideAfterSpend(['decide', '--apply-recommended', '--ids', 'T-20', '--by', 'owner']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Seen T-20');
    expect(r.back).toBe(false);
  });

  it('reviewer-tests#2:L1: --apply-recommended with no --ids (usage, exit 2): the line comes back', () => {
    const r = decideAfterSpend(['decide', '--apply-recommended', '--by', 'owner']);
    expect(r.code, r.out).toBe(2);
    expect(r.back, r.out).toBe(true);
  });

  it('FIX-REVIEW-1812B-1: a queue.json that does not parse: nothing applied, the line comes back', () => {
    writeFileSync(join(folder, 'queue.json'), '{ not json');
    const r = decideAfterSpend(['decide', '--apply-recommended', '--ids', 'T-5', '--by', 'owner']);
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toMatch(/does not parse/);
    expect(r.back, r.out).toBe(true);
  });

  it('--seen with a stale list number: nothing recorded, the line comes back', () => {
    staleList();
    const r = decideAfterSpend(['decide', '--seen', '1', '--by', 'owner']);
    expect(r.code, r.out).toBe(1);
    expect(r.back, r.out).toBe(true);
  });
});
