// =============================================================
// partialSplit.test.ts: merge.partialSplit, a green partial merge closes the task and splits the unfinished rest into
// <id>-REST (PARTIAL-SPLIT-1, lib/partialSplit.js). The pure rules: the setting, the rest id, the "Not done" part of the
// report, the owned files, the rest task's fields, the dependents and the focus. The merge itself (done + REST waiting,
// and off = today's state) is tested end to end in __tests__/queueMergeResume.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PS = require('../../../../plugin/scripts/orchestrator/lib/partialSplit.js');
const STANDARD = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD;
const RG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

type Task = Record<string, unknown> & { id: string; status: string };

const REPORT = [
  'RESULT status=PARTIAL branch=queue/A commits=2',
  '## Done',
  '- src/a.js: the parser',
  '## Not done',
  '- src/b.js: the writer is still missing; C needs it',
  '### Detail',
  'the writer needs the parser',
  '## Assumptions',
  'none',
].join('\n');

const A = (extra: Record<string, unknown> = {}): Task => ({
  id: 'A',
  title: 'Parser and writer',
  status: 'review',
  class: 'K',
  domain: 'core',
  project: 'P',
  feature: 'io',
  value: 7,
  content_min: 60,
  priority_bonus: 2,
  priority_reason: 'owner 15.12',
  mission: 'Build the parser and the writer.',
  owned_files: ['src/a.js', 'src/b.js', 'docs/'],
  depends_on: ['Z'],
  delivered_partial: true,
  ...extra,
});

describe('the setting', () => {
  it('is on by default in STANDARD and has a settings row that is no weakened guard', () => {
    expect(STANDARD.merge.partialSplit).toBe(true);
    expect(PS.on({})).toBe(true);
    expect(PS.on({ merge: { partialSplit: false } })).toBe(false);
    const row = RG.rowFor('merge.partialSplit');
    expect(row).toBeTruthy();
    expect(row.weakens).toBeFalsy();
  });
});

describe('restId', () => {
  it('<id>-REST, then -REST2 and on when taken', () => {
    expect(PS.restId('A', ['A'])).toBe('A-REST');
    expect(PS.restId('A', ['A', 'A-REST'])).toBe('A-REST2');
    expect(PS.restId('A', ['A-REST', 'A-REST2'])).toBe('A-REST3');
  });
});

/** A report as draft-result --judgement writes it: the RESULT line, then the acceptance answers. */
const judged = (status: string, answers: string[], extra = '') =>
  [
    `RESULT status=${status} branch=queue/A head=abc1234 commits=2 migr=- gates=TARGETED probe=- ownerQuestions=0 edge=-`,
    '',
    '## Summary',
    '',
    'What changed.',
    '',
    '## Acceptance criteria',
    '',
    ...answers.map((a, i) => `${i + 1}. ${a}`),
    '',
    '## Owner questions',
    '',
    'none',
    extra,
  ].join('\n');

describe('openPoints: what is left after a delivery, from its newest report (MERGE-NEWEST-RESULT-1)', () => {
  it('the Not done part and the handover of a PARTIAL', () => {
    const p = PS.openPoints({ report: REPORT, handover: 'Next: write src/b.js' });
    expect(p.open).toBe(true);
    expect(p.text).toMatch(/Not done[\s\S]*Next: write src\/b\.js/);
    expect(p.text).not.toContain('src/a.js: the parser');
  });

  it('the acceptance criteria that are not met, never the met ones, with their numbers', () => {
    const report = judged('PARTIAL', [
      'The parser reads A (test): 1 MET src/a.js:4, and a test named PARTIAL',
      'The writer writes B (test): 2 NOT MET: src/b.js is missing',
      'The docs name it (manual): UNCLEAR: nobody looked',
      'Never: a crash (test): TODO MET|NOT MET|UNCLEAR, and how',
      'The log is written (test): half of it is there',
    ]);
    const p = PS.openPoints({ report });
    expect(p.open).toBe(true);
    expect(p.unmet).toEqual([2, 3, 4, 5]);
    expect(p.text).toContain('2. The writer writes B (test): 2 NOT MET: src/b.js is missing');
    expect(p.text).not.toContain('The parser reads A');
  });

  it('a wrapped answer stays with its criterion, and a criterion the PARTIAL report does not answer is open', () => {
    const report = judged('PARTIAL', ['One (test): MET tests/x.test.ts', 'Two (test): NOT MET:\n   the second line says why']);
    const p = PS.openPoints({ report, acceptance: ['One (test)', 'Two (test)', 'Three (test)'] });
    expect(p.text).toContain('the second line says why');
    expect(p.text).toContain('3. Three (test): the report has no answer');
    expect(p.unmet).toEqual([2, 3]);
  });

  it('reads the verdict where the answer starts, not a word of the criterion', () => {
    const open = (status: string, line: string) => PS.openPoints({ report: `RESULT status=${status} commits=1\n## Acceptance\n${line}` }).open;
    expect(open('DONE', '3. PARTIAL-KEEP-1: the result stays: 3. PARTIAL-KEEP-1: x.test.ts')).toBe(false);
    expect(open('DONE', '17. Claim: CATCHES/PARTIAL/BLIND recorded -> usage/guards.txt:6')).toBe(false);
    expect(open('DONE', '3. UNCLEAR. Nobody could measure it')).toBe(true);
    expect(open('DONE', '3. A3 NOT MET here, by design')).toBe(true);
    expect(open('PARTIAL', '- **MET**: x.test.ts')).toBe(false);
    expect(open('PARTIAL', '1. **MISSING**: not built')).toBe(true);
  });

  it('a bonus line that is not done is open, and is no acceptance number', () => {
    const p = PS.openPoints({ report: judged('PARTIAL', ['One: MET x'], '\n## Bonus lines\n\n1. FR-1 the pack: MISSING, not owned\n2. FR-2: MET y') });
    expect(p.text).toContain('FR-1 the pack: MISSING, not owned');
    expect(p.text).not.toContain('FR-2');
    expect(p.unmet).toEqual([]);
  });

  it('nothing is open: DONE, or a PARTIAL whose every criterion is met (its question is its own item)', () => {
    expect(PS.openPoints({ report: judged('DONE', ['One: MET x']) })).toMatchObject({ open: false, text: '' });
    expect(PS.openPoints({ report: 'RESULT status=DONE branch=queue/A commits=2\n## Not done\n\nnone' })).toMatchObject({ open: false, text: '' });
    expect(PS.openPoints({ report: judged('PARTIAL', ['One: MET x']), acceptance: ['One'] })).toMatchObject({ open: false, text: '' });
  });

  it('a DONE report makes an older handover void, but not a point it names itself', () => {
    const done = judged('DONE', ['One: MET x']);
    expect(PS.openPoints({ report: done, handover: 'Remaining: all of it' })).toMatchObject({ open: false, text: '' });
    expect(PS.openPoints({ report: `${done}\n## Not done\n- src/b.js`, handover: 'old' })).toMatchObject({ open: true, text: '## Not done\n- src/b.js' });
  });

  // Fix round 1 (reviewer M2): a "not met" in any wording is open, and a MET that is not where the answer starts is not met.
  it('"not MET", "NOT YET MET" and "PARTIALLY MET" are open, also on a DONE; a MET the reader is not sure of is open on a PARTIAL', () => {
    const unmet = (status: string, answer: string, acceptance: string[] | null = ['One (test)']) =>
      PS.openPoints({ report: judged(status, [`One (test): ${answer}`]), acceptance }).unmet;
    for (const answer of ['not MET: why', 'NOT YET MET', 'Not yet met: why', 'PARTIALLY MET', 'partially MET: half', '1 NOT FULLY MET'])
      for (const status of ['PARTIAL', 'DONE']) expect(unmet(status, answer), `${status} ${answer}`).toEqual([1]);
    for (const answer of ['not MET: why', 'NOT YET MET', 'PARTIALLY MET']) expect(unmet('PARTIAL', answer, null), answer).toEqual([1]);
    for (const answer of ['the tests say MET', 'half of it: MET for A', 'MET except the docs', 'MET, partly', 'MET|NOT MET|UNCLEAR'])
      expect(unmet('PARTIAL', answer), answer).toEqual([1]);
    for (const answer of ['MET: x.test.ts', '1 MET x.test.ts "NOT MET is read"', '**MET** x', 'MET. The rest is evidence'])
      expect(unmet('PARTIAL', answer), answer).toEqual([]);
  });

  // Fix round 1 (reviewer L1): the criterion's own words are never its verdict, also as draft-result rewrites them.
  it('takes the known criterion or bonus text off before it reads the verdict', () => {
    const acceptance = ['PARTIAL deliveries stay', 'PARTIAL deliveries stay open: MISSING files too', 'A RESULT status=PARTIAL line is read', 'Never: UNCLEAR counts as MET'];
    const met = acceptance.map((c, i) => `${c.replace('status=', 'status: ')}: ${i + 1} MET x.test.ts`);
    expect(PS.openPoints({ report: judged('DONE', met), acceptance })).toMatchObject({ open: false, unmet: [] });
    expect(PS.openPoints({ report: judged('PARTIAL', met), acceptance })).toMatchObject({ open: false, unmet: [] });
    const last = [...met.slice(0, 3), `${acceptance[3]}: NOT MET: no test`];
    expect(PS.openPoints({ report: judged('DONE', last), acceptance }).unmet).toEqual([4]);
    // The answer may repeat the criterion, and a text between it and the colon is no verdict.
    expect(PS.openPoints({ report: judged('PARTIAL', ['TODO lines go: 1. TODO lines go: MET x']), acceptance: ['TODO lines go'] }).unmet).toEqual([]);
    expect(PS.openPoints({ report: judged('PARTIAL', ['TODO lines go (test): MET x']), acceptance: ['TODO lines go'] }).unmet).toEqual([]);
    const bonus = `MISSING: the pack ${'x'.repeat(300)}`;
    const report = judged('DONE', ['One: MET x'], `\n## Bonus lines\n\n1. ${bonus.slice(0, 200)}: MET y`);
    expect(PS.openPoints({ report, bonus: [bonus] }).open).toBe(false);
  });

  // Fix round 1 (reviewer L2).
  it('a leading "none" or "nothing" with punctuation is nothing open, but an exception or a list after it is', () => {
    const open = (body: string, status = 'DONE') => PS.openPoints({ report: judged(status, ['One: MET x'], `\n## Not done\n\n${body}`) }).open;
    for (const body of ['Nothing left.', 'Nothing remains.', 'Nothing is missing', 'Nothing, all criteria are met.','None. All of it is built.', '- None: see above', '**None.** Done.', 'nothing (all built)', 'None - all built'])
      for (const status of ['DONE', 'PARTIAL']) expect(open(body, status), body).toBe(false);
    for (const body of ['Nothing, except src/b.js', 'None of the docs are written', 'none-such.js is missing', 'None.\n- src/b.js is missing', 'Nothing is tested', 'Nothing left but src/b.js', 'Nothing remains of the old docs'])
      expect(open(body), body).toBe(true);
  });

  // Fix round 2 (reviewer L1).
  it('a MET with a reservation is an open point, also on a DONE', () => {
    for (const status of ['DONE', 'PARTIAL'])
      for (const answer of ['MET except the docs', 'MET, partly', '1 MET, but not on Windows', '**MET** (apart from the docs)', 'MET, however the docs are missing'])
        expect(PS.openPoints({ report: judged(status, [`One: ${answer}`]), acceptance: ['One'] }), `${status} ${answer}`).toMatchObject({ open: true, unmet: [1] });
    expect(PS.openPoints({ report: judged('DONE', ['One: MET: x.test.ts, all but one case is new']), acceptance: ['One'] }).open).toBe(false);
  });

  // Fix round 2 (reviewer L2): a sentence after "none" can be work, so a PARTIAL closes only on words that are known.
  it('on a PARTIAL only a bare none or known closing words under Not done are nothing open', () => {
    const open = (body: string, status = 'PARTIAL') => PS.openPoints({ report: judged(status, ['One: MET x'], `\n## Not done\n\n${body}`) }).open;
    for (const body of ['None. The docs still need writing', 'Nothing, the writer waits on C', 'None: see below', 'None. Done. The docs still need writing'])
      expect(open(body), body).toBe(true);
    for (const body of ['None', '- none.', 'n/a', 'None. Done.', 'Nothing, everything is merged.', 'None (all the criteria are met)', '- none\n- none'])
      expect(open(body), body).toBe(false);
    expect(open('None. The docs were already there', 'DONE')).toBe(false);
  });

  // Fix round 2 (reviewer L3): draft-result writes this line when the task has no criteria.
  it('the skeleton line "None set on the task." is no criterion, so a bare PARTIAL still does not say what is left', () => {
    const report = 'RESULT status=PARTIAL branch=queue/A commits=1\n## Acceptance criteria\n\nNone set on the task.\n';
    expect(PS.openPoints({ report })).toMatchObject({ open: null, text: '' });
    expect(PS.openPoints({ report, acceptance: ['One'] })).toMatchObject({ open: true, unmet: [1] });
  });

  it('not known is null, never "nothing open": no report, no RESULT line, a bare PARTIAL, or a DONE for a tip that did not merge', () => {
    for (const o of [{}, { report: '# Report A\n\nNo result line.' }, { report: 'RESULT status=PARTIAL branch=queue/A commits=1' }, { report: judged('DONE', ['One: MET x']), landed: false }])
      expect(PS.openPoints(o)).toMatchObject({ open: null, text: '' });
  });
});

// Fix round 1 (reviewer M1): partialStopText tells the owner to answer and merge, so the answer is newer than the report.
describe('ownerPoints and openPoints: an owner answer newer than the report is an open point', () => {
  const REPORTED = Date.parse('2026-01-02T00:00:00.000Z');
  const EARLY = '2026-01-01T00:00:00.000Z';
  const LATE = '2026-01-03T00:00:00.000Z';
  const asks = A({ blocks: [{ code: 'track-question', from: EARLY, to: LATE, registered: ['Q-1'] }] });
  const answered = (time?: string) => ({
    question: { 'Q-1': { text: 'Which format?' } }, resolved: ['Q-1'], resolutions: { 'Q-1': { time, answer: 'Use B', by: 'owner' } },
  });
  const met = (questions: number, status = 'PARTIAL') => judged(status, ['One: MET x']).replace('ownerQuestions=0', `ownerQuestions=${questions}`);
  const read = (task: Task, queue: unknown, report = met(1), since: number | null = REPORTED) =>
    PS.openPoints({ report, acceptance: ['One'], owner: PS.ownerPoints(task, queue, since) });

  it('an all-MET PARTIAL whose question was answered after the report: the answer is the rest, and the rest gets the question id', () => {
    const p = read(asks, answered(LATE));
    expect(p).toMatchObject({ open: true, unmet: [], questions: ['Q-1'], named: false });
    expect(p.text).toMatch(/## Owner answers given after the report\n- Q-1 "Which format\?" Answer: "Use B" \(owner, 2026-01-03/);
    const q = { tasks: [asks] as Task[] };
    PS.applySplit(q, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: [], text: p.text, unmet: p.unmet, questions: p.questions });
    expect(q.tasks[1].waiting_on).toEqual(['Q-1']);
  });

  it('an answer from before the report is known to it; one whose time or report cannot be read is kept', () => {
    expect(PS.ownerPoints(asks, answered(EARLY), REPORTED)).toMatchObject({ answers: [], waiting: [] });
    expect(PS.ownerPoints(asks, answered(undefined), REPORTED).answers).toHaveLength(1);
    expect(PS.ownerPoints(asks, answered(EARLY), null).answers).toHaveLength(1);
  });

  it('reads a question on waiting_on or registered by the track, and a resume --answer; never one that only holds the merge', () => {
    const q = answered(LATE);
    expect(PS.ownerPoints(A({ waiting_on: ['Q-1'] }), q, REPORTED).answers).toHaveLength(1);
    expect(PS.ownerPoints(A(), { ...q, question: { 'Q-1': { text: 'x', track: 'A' } } }, REPORTED).answers).toHaveLength(1);
    expect(PS.ownerPoints(A({ merge_waiting_on: ['Q-1'] }), q, REPORTED)).toMatchObject({ answers: [], waiting: [] });
    const resumed = A({ resumed: [{ answer: 'old', answered_at: EARLY }, { answer: 'Use C', answered_at: LATE, by: 'owner' }] });
    expect(PS.ownerPoints(resumed, {}, REPORTED).answers).toEqual([{ id: null, text: expect.stringContaining('Use C') }]);
  });

  it('a PARTIAL question with no answer after the report is open; on a DONE the question is its own item', () => {
    const open = { question: { 'Q-1': { text: 'Which format?' } } };
    expect(read(asks, open)).toMatchObject({ open: true, questions: ['Q-1'], text: expect.stringContaining('Which format?') });
    expect(read(A(), {}, met(2))).toMatchObject({ open: true, questions: [], text: expect.stringContaining('asks 2 owner question(s)') });
    expect(read(asks, open, met(1, 'DONE'))).toMatchObject({ open: false, text: '' });
    expect(read(asks, answered(LATE), met(1, 'DONE'))).toMatchObject({ open: true, questions: ['Q-1'] });
  });

  // Fix round 2 (reviewer M1): the ids under Owner questions decide which answer belongs to which question.
  const lists = (items: string, questions = 1, status = 'PARTIAL') => met(questions, status).replace('## Owner questions\n\nnone', `## Owner questions\n\n${items}`);

  it('a listed question answered before the report was written goes to the rest as an answer, never as unanswered', () => {
    for (const items of ['- Q-1', '1. **Q-1**: Which format?', 'Q-1 (which format)', '### Q-1', '[Q-1] Which format?', '- [Q-1]']) {
      const p = read(asks, answered(EARLY), lists(items));
      expect(p, items).toMatchObject({ open: true, questions: ['Q-1'] });
      expect(p.text, items).toMatch(/- Q-1 "Which format\?" Answer: "Use B" \(owner, 2026-01-01/);
      expect(p.text, items).not.toContain('with no answer');
    }
    // Also when the task no longer names the question; one the report does not list, and one on a DONE, stay out.
    expect(read(A(), answered(EARLY), lists('- Q-1')).text).toContain('Use B');
    expect(read(asks, answered(EARLY), met(0))).toMatchObject({ open: false, text: '' });
    expect(read(asks, answered(EARLY), lists('- Q-1', 1, 'DONE'))).toMatchObject({ open: false, text: '' });
    // Resolved without an answer text, and listed but still open on a question the task does not name.
    expect(read(A(), { resolved: ['Q-1'] }, lists('- Q-1')).text).toContain('resolved, but its text is not in the queue');
    expect(read(A(), { question: { 'Q-1': { text: 'Which format?' } } }, lists('- Q-1'))).toMatchObject({ open: true, questions: ['Q-1'], text: expect.stringContaining('not answered yet') });
  });

  it('an unrelated answer never hides a question the report asks in free text', () => {
    const free = '- Which colour, as in Q-1?';
    for (const [report, n] of [[lists(free), 1], [lists(`- Q-1\n${free}`, 2), 2], [lists(`- Q-1\n${free}`), 2]] as [string, number][])
      for (const time of [EARLY, LATE]) {
        const p = read(asks, answered(time), report);
        expect(p.open).toBe(true);
        expect(p.text).toContain(`asks ${n} owner question(s), and 1 of them`);
        expect(p.text).toContain('Which colour');
      }
    const resumed = A({ resumed: [{ answer: 'Go on', answered_at: LATE, by: 'owner' }] });
    expect(read(resumed, {}, lists('- Which colour?')).text).toMatch(/Go on[\s\S]*Which colour/);
  });

  it('beside a report that does not say what is left, the answer does not hide that', () => {
    const p = read(asks, answered(LATE), 'RESULT status=PARTIAL branch=queue/A commits=1');
    expect(p.open).toBeNull();
    const m = PS.restMission({ task: A(), rest: p.text, known: p.open === true });
    expect(m).toMatch(/does not say what is left[\s\S]*Use B/);
  });
});

// PLUGIN-INBOX-1: the rest keeps an answer from a chat, but a file only that answer (or its question) names is not granted to it.
describe('an answer from a chat in the rest task', () => {
  const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision.js');
  const FILE = 'docs/CLAUDE.md';
  const diff = `diff --git a/${FILE} b/${FILE}\n--- a/${FILE}\n+++ b/${FILE}\n@@ -1 +1 @@\n-Old words.\n+New words.\n`;
  const rest = (via?: object) => {
    const task = A({ waiting_on: ['Q-1'] });
    const time = '2026-10-10T10:00:00.000Z';
    const queue = { question: { 'Q-1': { text: `Which one?\n${FILE}?` } }, resolved: ['Q-1'], resolutions: { 'Q-1': { time, answer: `Yes\nadd ${FILE}`, by: 'owner', ...(via ? { via } : {}) } } };
    const p = PS.openPoints({ report: '', owner: PS.ownerPoints(task, queue, null) });
    return PS.buildRest(task, { id: 'A-REST', mission: PS.restMission({ task, rest: p.text, known: p.open === true }), questions: p.questions });
  };
  const decide = (o: object) => GD.grantDecision(o, FILE, { config: {}, protectedPaths: ['CLAUDE.md'], diff, realPath: (x: string) => x, readText: () => null, readMission: () => null });

  it('is there with its mark and gives no file; the same answer from the board gives it as before', () => {
    const chat = rest({ service: 'chat', messageId: '1' });
    expect(chat.waiting_on).toEqual(['Q-1']);
    expect(chat.mission).toContain(`- OWNER_ANSWER Q-1 (2026-10-10, chat): "Yes add ${FILE}"`);
    expect(decide(chat)).toMatchObject({ decision: 'ask' });
    expect(rest().mission).toContain(`Answer: "Yes\nadd ${FILE}" (owner, `);
    expect(decide(rest())).toMatchObject({ decision: 'grant', rule: 'text-edit' });
  });
});

describe('restSection', () => {
  it('takes the Not done section with its subsections, up to the next heading of its level', () => {
    const s = PS.restSection(REPORT);
    expect(s).toContain('src/b.js: the writer is still missing');
    expect(s).toContain('the writer needs the parser');
    expect(s).not.toContain('Assumptions');
    expect(s).not.toContain('the parser\n## Done');
  });

  it('is empty without such a section, or when the section says none', () => {
    expect(PS.restSection('## Done\nall')).toBe('');
    expect(PS.restSection('## Not done\n\n- None.\n\n## Done\nall')).toBe('');
  });
});

describe('restOwned', () => {
  it('drops the merged files when the report names the rest; a merged file the rest names and a folder stay', () => {
    const text = PS.restSection(REPORT);
    expect(PS.restOwned(['src/a.js', 'src/b.js', 'docs/'], ['src/a.js', 'src/b.js'], text)).toEqual(['src/b.js', 'docs/']);
    expect(PS.restOwned(['src/a.js', 'src/b.js'], ['src/a.js'], text)).toEqual(['src/b.js']);
  });

  it('the original list when the report names no rest, or when nothing would be left', () => {
    expect(PS.restOwned(['src/a.js', 'src/b.js'], ['src/a.js'], '')).toEqual(['src/a.js', 'src/b.js']);
    expect(PS.restOwned(['src/a.js'], ['src/a.js'], 'more tests')).toEqual(['src/a.js']);
  });
});

describe('buildRest and applySplit', () => {
  const queue = () => ({
    tasks: [
      A(),
      { id: 'C', status: 'waiting', depends_on: ['A'] },
      { id: 'D', status: 'waiting', depends_on: ['A', 'Y'] },
      { id: 'E', status: 'done', depends_on: ['A'] },
    ] as Task[],
    focus: { order: ['project:Q', 'task:A', 'task:D'] },
    archived: {} as Record<string, unknown>,
  });
  const text = PS.restSection(REPORT);

  it('the rest task: waiting, "(rest)", split_from, the same placement and priority, no depends_on', () => {
    const r = PS.buildRest(A(), { id: 'A-REST', mission: 'm', owned_files: ['src/b.js'], now: 'T', sha: '0123456789abcdef' });
    expect(r).toMatchObject({
      id: 'A-REST', title: 'Parser and writer (rest)', status: 'waiting', split_from: 'A', mission: 'm',
      owned_files: ['src/b.js'], depends_on: [], waiting_on: [], class: 'K', domain: 'core', project: 'P', feature: 'io',
      value: 7, content_min: 60, priority_bonus: 2, priority_reason: 'owner 15.12', added_by: PS.ADDED_BY, added_at: 'T',
    });
    expect(r.delivered_partial).toBeUndefined();
    expect(r.remarks[0]).toMatch(/split from A after a partial merge at 0123456789ab/);
  });

  it('the rest keeps the clients the task named for its reviews (ROUTE-HELPERS-1)', () => {
    const client_routes = { review: { client: 'codex', model: 'm-9' } };
    expect(PS.buildRest({ ...A(), client_routes }, { id: 'A-REST', mission: 'm' }).client_routes).toEqual(client_routes);
    expect(PS.buildRest(A(), { id: 'A-REST', mission: 'm' })).not.toHaveProperty('client_routes');
  });

  it('the rest keeps the type of the task (TYPE-DATA-1)', () => {
    expect(PS.buildRest({ ...A(), type: 'payments' }, { id: 'A-REST', mission: 'm' })).toMatchObject({ type: 'payments', class: 'K' });
    expect(PS.buildRest(A(), { id: 'A-REST', mission: 'm' })).not.toHaveProperty('type');
  });

  it('adds A-REST, moves only the dependent the rest names, puts it in the focus and clears delivered_partial', () => {
    const q = queue();
    const r = PS.applySplit(q, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: ['src/b.js'], text, now: 'T', sha: 'abc', how: 'as partial-auto' });
    expect(r).toEqual({ rest: 'A-REST', moved: ['C'] });
    const find = (id: string) => q.tasks.find((t) => t.id === id) as Task;
    expect(find('A-REST')).toMatchObject({ status: 'waiting', split_from: 'A' });
    expect(find('C').depends_on).toEqual(['A-REST']);
    // D is not named in the rest: it waits on A, released by A's done.
    expect(find('D').depends_on).toEqual(['A', 'Y']);
    expect(find('E').depends_on).toEqual(['A']);
    expect(q.focus.order).toEqual(['project:Q', 'task:A', 'task:A-REST', 'task:D']);
    expect(find('A').delivered_partial).toBeUndefined();
    expect((find('A').remarks as string[]).join('\n')).toMatch(/the unfinished rest is A-REST.*depends_on moved to it: C/);
  });

  it('a taken rest id (queue or archive) gets the next free one', () => {
    const q = queue();
    q.archived['A-REST'] = {};
    expect(PS.applySplit(q, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: [], text: '' })?.rest).toBe('A-REST2');
    expect(PS.applySplit({ tasks: [] }, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: [], text: '' })).toBeNull();
  });

  it('never a rest task when the newest report has no open point: the merged part closes and nothing is added', () => {
    const q = queue();
    const r = PS.applySplit(q, { id: 'A', rest: null, text: '', now: 'T', sha: 'abc', how: 'as partial-auto' });
    expect(r).toEqual({ rest: null, moved: [] });
    expect(q.tasks.map((t) => t.id)).toEqual(['A', 'C', 'D', 'E']);
    const a = q.tasks[0];
    expect(a.delivered_partial).toBeUndefined();
    expect((a.remarks as string[]).join('\n')).toMatch(/merged as partial-auto at abc; the newest report has no open point, so no rest task/);
    // The dependents stay on A and are released by its done; the focus is untouched.
    expect(q.tasks[1].depends_on).toEqual(['A']);
    expect(q.focus.order).toEqual(['project:Q', 'task:A', 'task:D']);
  });

  it('the rest task keeps only the acceptance criteria that are not met; all of them when the report does not say', () => {
    const a = A({ acceptance: ['One', 'Two', 'Three'] });
    expect(PS.buildRest(a, { id: 'A-REST', mission: 'm', unmet: [2] }).acceptance).toEqual(['Two']);
    expect(PS.buildRest(a, { id: 'A-REST', mission: 'm', unmet: [] }).acceptance).toBeUndefined();
    expect(PS.buildRest(a, { id: 'A-REST', mission: 'm', unmet: null }).acceptance).toEqual(['One', 'Two', 'Three']);
    const q = { tasks: [a] as Task[] };
    PS.applySplit(q, { id: 'A', rest: 'A-REST', mission: 'm', owned_files: [], text: 'x', unmet: [3] });
    expect(q.tasks[1].acceptance).toEqual(['Three']);
  });

  it('a word match only: A does not match A-2 or XA', () => {
    expect(PS.requiredFor('needed by C.', 'C')).toBe(true);
    expect(PS.requiredFor('needed by C-2 and XC', 'C')).toBe(false);
  });
});

describe('restMission and splitLine', () => {
  it('only the open points and the report path, never the original mission', () => {
    const m = PS.restMission({ task: A(), rest: '## Not done\n- b', sha: 'abcdef0123456789', reportPath: '/s/A/track-result.md', cli: 'rs' });
    expect(m).toMatch(/^## The rest of A: Parser and writer/);
    expect(m).not.toContain('Build the parser and the writer.');
    expect(m).toContain('merged at abcdef012345');
    expect(m).toContain('/s/A/track-result.md');
    expect(m).toContain('rs info A --field mission');
    expect(m).toContain('- b');
  });

  it('a report that does not say what is left: the rest task says so and points to it, still without the mission', () => {
    const m = PS.restMission({ task: A(), rest: '' });
    expect(m).toMatch(/does not say what is left/);
    expect(m).not.toContain('Build the parser and the writer.');
  });

  it('the merge output line', () => {
    expect(PS.splitLine('A', null)).toBe('SPLIT A: merged part done; the newest report has no open point, so no rest task');
    expect(PS.splitLine('A', null, { done: false })).toMatch(/stays in review until its open items close.*so no rest task/);
    expect(PS.splitLine('A', 'A-REST')).toBe('SPLIT A: merged part done; rest is A-REST (waiting)');
    expect(PS.splitLine('A', 'A-REST', { done: false })).toMatch(/stays in review until its open items close/);
  });
});

// FIXUSER-6 (memory no-allow-partial-flag): --allow-partial is an override flag and asks the owner (lib/approvalAsk.js),
// so the stop leads with the way that needs no dialog and names the flag last, as the owner's choice only.
describe('partialStopText: the merge stop on a PARTIAL delivery', () => {
  const AS = require('../../../../plugin/scripts/orchestrator/lib/awayStops.js');
  const off = { merge: { autoAgreed: false } };

  it('leads with the resume to DONE, then receive and merge; --allow-partial comes last, as the owner\'s word', () => {
    const t = PS.partialStopText('A', { cli: 'rs', task: A({ status: 'review' }), config: off });
    expect(t).toMatch(/^STOP: A is not merged\. Its last receive was a PARTIAL delivery/);
    const next = t.indexOf('rs resume A --reason context');
    const flag = t.indexOf('--allow-partial');
    expect(next).toBeGreaterThan(0);
    expect(flag).toBeGreaterThan(next);
    expect(t).toContain('no owner dialog');
    expect(t).toContain('to DONE');
    expect(t).toContain('rs receive A and rs merge A');
    expect(t).toMatch(/On the owner's word only \(an override flag: it asks the owner\): rs merge A --allow-partial/);
    expect(t.trimEnd().endsWith('Nothing was done.')).toBe(true);
  });

  it('says why partial-auto does not take the finished part: merge.autoAgreed off, not agreed, or an open owner question', () => {
    expect(PS.partialStopText('A', { cli: 'rs', task: A({ status: 'review' }), config: off })).toContain('merge.autoAgreed is off');
    expect(PS.partialStopText('A', { cli: 'rs', task: A({ status: 'proposed' }), config: {} })).toContain('A is not agreed work (status proposed)');
    const asks = A({ status: 'review', blocks: [{ code: 'track-question', note: 'which name?' }] });
    const t = PS.partialStopText('A', { cli: 'rs', task: asks, config: {} });
    expect(t).toContain('rs resume A --reason context --answer "<text>"');
    expect(t).toContain('waits on the owner\'s answer');
  });

  it('the away item still reads it as the partial stop with its override (lib/awayStops.js parseStop)', () => {
    const t = PS.partialStopText('A-1', { cli: 'ravenseat', task: A({ id: 'A-1', status: 'review' }), config: off });
    expect(AS.parseStop({ text: t, exitCode: 1 })).toMatchObject({ task: 'A-1', kind: 'partial', override: 'ravenseat merge A-1 --allow-partial' });
  });
});
