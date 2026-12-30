// OWNER-ASK-FIX-1 (owner 26.12: "short questions, a recommendation and yes / as recommended"): a short yes, English or
// Norwegian, covers each question just asked once, a file grant whose question named the task and the file too. It never
// covers what the questions did not name, never runs the same call twice, and never counts from an agent, a REPL result or
// quoted text; a no, a question or a condition in the message holds.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const A = require('../../../../plugin/scripts/orchestrator/lib/approval/assent.js');
const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');
const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd.js');
const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');
const FI = require('../../../../plugin/scripts/orchestrator/lib/approval/findings.js');

const R = 'raven' + 'seat';
const HOOKS = 'plugin/hooks/hooks.json';
const GUARDS = 'plugin/hooks/guards.json';
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const row = (o: object) => JSON.stringify(o);
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const assistant = (text: string) => row({ type: 'assistant', timestamp: ago(2), message: { role: 'assistant', id: `m-${text.length}`, content: [{ type: 'text', text }] } });
const owner = (text: string, extra: object = {}) =>
  row({ type: 'user', uuid: 'u-1', timestamp: ago(1), origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra });

/** The push guard's options as shipped (approvals.assent loose) over a transcript of these rows, with a real spend record. */
function chat(...rows: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'owner-short-yes-'));
  dirs.push(dir);
  const data = join(dir, 'data');
  writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
  const o = {
    ask: false,
    queueWork: true,
    boardPort: 2000,
    ownerAssent: 'loose',
    ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data),
    questionOf: (id: string) => QUESTIONS[id.toUpperCase()] ?? null,
  };
  return { data, run: (command: string, more: object = {}) => AA.overrideFinding(command, { ...o, ...more }) as { decision: string; rule: string; reason: string } | null };
}
const QUESTIONS: Record<string, unknown> = {
  'Q-7': { choices: ['Keep', 'Change'], recommendation: 'Keep' },
  'Q-8': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-1', addFiles: [HOOKS] } } },
  'Q-10': { choices: ['No', 'Add it'], recommendation: 'No', actions: { 'Add it': { task: 'T-1', addFiles: [HOOKS] } } },
  'Q-9': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-2', addFiles: [HOOKS] } } },
};
const grant = (id: string, files = HOOKS, said = '') => `${R} edit ${id} --add-files ${files} --by owner${said && ` --owner-said "${said}"`}`;
const merge = (id: string) => `${R} merge ${id} --allow-guard`;
const mergeSaid = (id: string, said: string) => `${merge(id)} --owner-said "${said}"`;
const passes = (f: { decision: string } | null) => f === null || f.decision === 'allow';

describe('a short yes covers what the questions just asked named', () => {
  it.each(['ja', 'Ja!', 'som anbefalt', 'Som anbefalt.', 'yes', 'ok', 'as recommended', 'ja takk', '👍'])('%j passes the file grant the question named', (said) => {
    expect(passes(chat(assistant(`May T-1 change ${HOOKS}? Recommend: yes.`), owner(said)).run(grant('T-1')))).toBe(true);
  });

  it('quoted in --owner-said, by its file name alone, in inline code, and with the statement before a bare "OK?"', () => {
    expect(passes(chat(assistant('Kan T-1 endre hooks.json?'), owner('ja')).run(grant('T-1', HOOKS, 'ja')))).toBe(true);
    expect(passes(chat(assistant(`Kan T-1 endre \`${HOOKS}\`?`), owner('ja')).run(grant('T-1')))).toBe(true);
    expect(passes(chat(assistant(`T-1 needs ${HOOKS} for the fix. OK?`), owner('ja')).run(grant('T-1')))).toBe(true);
  });

  it('a merge override and a FILE GRANT answer pass on it too', () => {
    expect(passes(chat(assistant('Merge T-12 with --allow-guard?'), owner('ja')).run(mergeSaid('T-12', 'ja')))).toBe(true);
    const o = chat(assistant(`Q-8 and Q-9: add ${HOOKS}? Recommend: yes for both.`), owner('som anbefalt'));
    expect(passes(o.run(`${R} decide --apply-recommended --ids "Q-8,Q-9" --by owner`))).toBe(true);
  });
});

describe('one yes to several questions, or one line per answer, passes each once', () => {
  const asked = `1. May T-1 change ${HOOKS}?\n2. May T-2 change ${GUARDS}?\n3. Merge T-3 with --allow-guard?\n\nRecommend: yes to all.`;
  const calls = [grant('T-1'), grant('T-2', GUARDS), mergeSaid('T-3', 'SAID')];
  it.each(['ja', 'som anbefalt', '1-3 ja', '1, 2 og 3: ja', 'ja til alle'])('%j passes all three, each once', (said) => {
    const o = chat(assistant(asked), owner(said));
    for (const c of calls) expect(passes(o.run(c.replace('SAID', said))), c).toBe(true);
    for (const c of calls) expect(o.run(c.replace('SAID', said))?.decision, `again: ${c}`).toBe('deny');
  });

  it('one line per answer', () => {
    for (const said of ['1 ja\n2 ja\n3 ja', 'ja\nja\nja', 'T-1: ja\nT-2: ja\nT-3: ja']) {
      const o = chat(assistant(asked), owner(said));
      for (const c of calls.slice(0, 2)) expect(passes(o.run(c)), `${said}: ${c}`).toBe(true);
    }
  });

  it('two questions on one task with a file each pass one file each', () => {
    const o = chat(assistant(`1. May T-1 change ${HOOKS}?\n2. May T-1 change ${GUARDS}?`), owner('ja'));
    expect([grant('T-1'), grant('T-1', GUARDS)].map((c) => passes(o.run(c)))).toEqual([true, true]);
    expect([grant('T-1'), grant('T-1', GUARDS)].map((c) => passes(o.run(c)))).toEqual([false, false]);
  });

  it('a picked number covers only its own question', () => {
    const o = chat(assistant(asked), owner('2 ja'));
    expect(passes(o.run(grant('T-1')))).toBe(false);
    expect(passes(o.run(grant('T-2', GUARDS)))).toBe(true);
  });

  it('FR-216: one line of a pasted several-line answer is a quote of the owner for the call it names', () => {
    const o = chat(assistant('Three questions above.'), owner(`Ja, dropp den nye sjekken\nJa, T-1 kan endre ${HOOKS}\nJa, T-2 kan endre ${GUARDS}`));
    expect(passes(o.run(grant('T-1', HOOKS, `Ja, T-1 kan endre ${HOOKS}`)))).toBe(true);
    expect(passes(o.run(grant('T-2', HOOKS, `Ja, T-2 kan endre ${GUARDS}`)))).toBe(false);
  });
});

describe('what a short yes never passes', () => {
  it('a task, a file or a step the questions did not name', () => {
    const q = assistant(`May T-1 change ${HOOKS}?`);
    for (const c of [grant('T-2'), grant('T-1', GUARDS), grant('T-1', `${HOOKS},${GUARDS}`), mergeSaid('T-1', 'ja'), `${grant('T-1')} --class U`])
      expect(passes(chat(q, owner('ja')).run(c)), c).toBe(false);
    // The task in one question and the file in another is no question about both.
    expect(passes(chat(assistant(`1. Approve T-1?\n2. May T-2 change ${HOOKS}?`), owner('ja')).run(grant('T-1')))).toBe(false);
    // A question about a merge that mentions the file is no file grant.
    expect(passes(chat(assistant(`Merge T-1, which has ${HOOKS}?`), owner('ja')).run(grant('T-1')))).toBe(false);
    expect(passes(chat(assistant(`May T-1 change everything except ${HOOKS}?`), owner('ja')).run(grant('T-1')))).toBe(false);
  });

  it('"som anbefalt" to a question that recommends no', () => {
    for (const q of [`May T-1 change ${HOOKS}? Recommend: no, it is a guard.`, `Anbefaler: nei.\n\nKan T-1 endre ${HOOKS}?`])
      for (const said of ['som anbefalt', 'ja']) expect(passes(chat(assistant(q), owner(said)).run(grant('T-1'))), `${said}: ${q}`).toBe(false);
  });

  it('"som anbefalt" when the advice does not start with yes or ja, or there is none; a plain ja answers the question itself', () => {
    for (const advice of ['I recommend against it.', "Recommend: don't.", 'Rec: keep it out.', 'I do not recommend it.', '']) {
      const q = assistant(`May T-1 change ${HOOKS}? ${advice}`);
      for (const said of ['som anbefalt', 'as recommended', 'ja, som anbefalt']) expect(passes(chat(q, owner(said)).run(grant('T-1'))), `${said}: ${advice}`).toBe(false);
      expect(passes(chat(q, owner('ja')).run(grant('T-1'))), advice).toBe(true);
    }
    const merges = assistant('Merge T-1 with --allow-guard? I recommend against it.');
    for (const said of ['som anbefalt', 'as recommended']) expect(passes(chat(merges, owner(said)).run(mergeSaid('T-1', said))), said).toBe(false);
    for (const advice of ['Rec: yes, because it is small. If no, it waits.', 'Rec: yes because it is small', '**Anbefaler:** ja.', 'Recommendation: yes', '\nRec: yes\nReply: som anbefalt / nei', 'Rec: yes. **Reply:** as recommended / no']) expect(passes(chat(assistant(`May T-1 change ${HOOKS}? ${advice}`), owner('som anbefalt')).run(grant('T-1'))), advice).toBe(true);
    // One no among several numbered questions holds only its own.
    const two = chat(assistant(`1. May T-1 change ${HOOKS}?\nRec: yes.\n2. May T-2 change ${GUARDS}?\nRec: no.`), owner('som anbefalt'));
    expect([grant('T-1'), grant('T-2', GUARDS)].map((c) => passes(two.run(c)))).toEqual([true, false]);
  });

  it('"som anbefalt" to an advice that is more than a plain yes, or that belongs to another question (reviewer-security#2:M1)', () => {
    const two = `1. May T-1 change ${HOOKS}?\n2. May T-2 change ${GUARDS}?`;
    const cases: [string, string][] = [
      [`${two}\n\nRecommend: yes to 1, no to 2.`, grant('T-2', GUARDS)],
      [`May T-1 change ${HOOKS}? Recommend: yes for A only, not B.`, grant('T-1')],
      ['Merge T-1 with --allow-guard? Recommend: yes, but without --allow-guard.', mergeSaid('T-1', 'som anbefalt')],
      [`1. May T-1 change ${HOOKS}?\nRec: yes.\n2. May T-2 change ${GUARDS}? I am against this one.`, grant('T-2', GUARDS)],
    ];
    for (const [q, call] of cases) expect(passes(chat(assistant(q), owner('som anbefalt')).run(call)), q).toBe(false);
  });

  describe('an advice belongs to the question it stands after, up to the next one ("som anbefalt")', () => {
    const [q1, q2] = [`1. May T-1 change ${HOOKS}?`, `2. May T-2 change ${GUARDS}?`];
    const both = (text: string) => {
      const o = chat(assistant(text), owner('som anbefalt'));
      return [grant('T-1'), grant('T-2', GUARDS)].map((c) => passes(o.run(c)));
    };
    it('in its own paragraph or bullet after one question', () => {
      for (const advice of ['\n\nRecommend: yes.', '\n\n- Rec: yes', '\n- Rec: yes', '\n\nIt is one line.\n\nRecommend: yes.'])
        expect(passes(chat(assistant(`May T-1 change ${HOOKS}?${advice}`), owner('som anbefalt')).run(grant('T-1'))), advice).toBe(true);
    });
    it('each numbered question takes the advice before the next number', () => {
      expect(both(`${q1}\n\nRec: yes.\n\n${q2}\n\nRec: no.`)).toEqual([true, false]);
      expect(both(`${q1}\n\nRec: no.\n\n${q2}\n\nRec: yes.`)).toEqual([false, true]);
    });
    it('at the end, a plain yes is the last question\'s only, and "yes to all" or "to both" is everyone\'s', () => {
      expect(both(`${q1}\n${q2}\n\nRecommend: yes.`)).toEqual([false, true]);
      for (const all of ['all', 'both']) expect(both(`${q1}\n${q2}\n\nRecommend: yes to ${all}.`), all).toEqual([true, true]);
    });
    it('the house format, with a comma before because or fordi', () => {
      for (const advice of ['Recommend: yes, because the fix is there.', 'Rec: ja, fordi feilen er der.'])
        expect(passes(chat(assistant(`May T-1 change ${HOOKS}?\n\n${advice}`), owner('som anbefalt')).run(grant('T-1'))), advice).toBe(true);
    });
    it('the file question the product prints passes the command it is about', () => {
      const [, question] = /chat: "(.+)" After a yes/.exec(OFA.ownerAddQuestion('T-1', [HOOKS])) ?? [];
      expect(question).toContain('Recommend: yes, because the task needs them.');
      expect(passes(chat(assistant(question), owner('som anbefalt')).run(grant('T-1')))).toBe(true);
    });
  });

  it.each(['ja', 'som anbefalt'])('three questions with one shared "Recommend: no to all" (%s)', (said) => {
    const o = chat(assistant(`1. May T-1 change ${HOOKS}?\n2. May T-2 change ${GUARDS}?\n3. Merge T-3 with --allow-guard?\n\nRecommend: no to all.`), owner(said));
    for (const c of [grant('T-1'), grant('T-2', GUARDS), mergeSaid('T-3', said)]) expect(passes(o.run(c)), c).toBe(false);
  });

  it('a file named outside the question sentence, beside a not or another step', () => {
    for (const text of [`T-1 must not touch ${HOOKS}. May T-1 go on?`, `T-1 can merge without ${HOOKS}. OK?`, `T-1 changes ${HOOKS}, so I park it. OK?`])
      expect(passes(chat(assistant(text), owner('ja')).run(grant('T-1'))), text).toBe(false);
  });

  it.each(['ja', 'yes'])('a merge override whose flag the question does not name (%s)', (said) => {
    for (const [q, ok] of [['Merge T-1?', false], ['Merge T-1 with --allow-unreviewed?', false], ['Merge T-1 without --allow-guard?', false], ['1. Merge T-1?\n2. Merge T-3 with --allow-guard?', false], ['Merge T-1 with `--allow-guard`?', true]] as const)
      expect(passes(chat(assistant(q), owner(said)).run(mergeSaid('T-1', said))), q).toBe(ok);
  });

  it('an answer to a question asked as another step, and a trust setting the question does not name in full', () => {
    const yes = (q: string, name: string, args: string[], more: object) => A.yesCovers({ text: 'ja', asked: q }, { name, args: [...args, '--by', 'owner'] }, more);
    expect(yes('Q-5: go with choice 2?', 'resolve', ['Q-5', '--choice', '2'], { ids: ['q-5'] })).toBe(true);
    expect(yes('Cancel Q-5?', 'resolve', ['Q-5', '--choice', '2'], { ids: ['q-5'] })).toBe(false);
    const helper = (q: string) => yes(q, 'helpers', ['approve', 'reviewer-x'], { ids: ['reviewer-x'], trusted: true });
    expect(['Helpers approve reviewer-x?', 'Helpers approve reviewer-y?', 'Approve reviewer-x?', 'Helpers approve reviewer-x is next. Go on?'].map(helper)).toEqual([true, false, false, false]);
  });

  it('the same grant twice', () => {
    const o = chat(assistant(`May T-1 change ${HOOKS}?`), owner('ja'));
    expect(passes(o.run(grant('T-1')))).toBe(true);
    const again = o.run(grant('T-1'));
    expect(again).toMatchObject({ decision: 'deny', rule: 'owner-line-one-pass' });
    expect(passes(o.run(`${grant('T-1', HOOKS, 'ja')} --reading "T-1: yes, files ${HOOKS}"`))).toBe(false);
  });

  it('a yes from an agent, a REPL result or a notification, and a question only quoted', () => {
    const q = assistant(`May T-1 change ${HOOKS}?`);
    const others = [
      owner('ja', { origin: { kind: 'peer' } }),
      owner('ja', { isSidechain: true }),
      owner('<task-notification>ja</task-notification>', { origin: { kind: 'task-notification' } }),
      row({ type: 'user', uuid: 'u-1', timestamp: ago(1), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ja' }] } }),
    ];
    for (const said of others) expect(passes(chat(q, said).run(grant('T-1', HOOKS, 'ja'))), said).toBe(false);
    for (const shown of [`The report says "May T-1 change ${HOOKS}?" Go on?`, `> May T-1 change ${HOOKS}?\n\nGo on?`, `\`\`\`\nMay T-1 change ${HOOKS}?\n\`\`\``])
      expect(passes(chat(assistant(shown), owner('ja')).run(grant('T-1'))), shown).toBe(false);
    expect(passes(chat(q, owner('> ja')).run(grant('T-1')))).toBe(false);
  });

  it.each(['nei', 'ja, men ikke hooks.json', 'ja?', 'ja hvis testene er grønne', 'yes but wait', 'ja\nnei', 'vent', 'ja "ja"', '1 ja\n2 nei', '4 ja'])(
    'a no, a question or a condition holds: %j',
    (said) => {
      const o = chat(assistant(`1. May T-1 change ${HOOKS}?\n2. May T-2 change ${GUARDS}?`), owner(said));
      expect([passes(o.run(grant('T-1'))), passes(o.run(grant('T-2', GUARDS)))]).toEqual([false, false]);
    },
  );
});

describe('a held step prints a question a plain yes answers', () => {
  const questionIn = (reason: string) => /ask the owner in chat: "([^"]+)"/.exec(reason)?.[1] ?? '';

  it.each([
    ['a grant on a line that is no answer', 'ok, carry on with the rest', grant('T-1')],
    ['a merge override that already ran', 'merge T-1', mergeSaid('T-1', 'merge T-1')],
    ['a grant that already ran', `T-1 may have ${HOOKS}`, grant('T-1')],
  ])('%s', (_, said, command) => {
    const o = chat(assistant('Done.'), owner(said));
    let f = o.run(command);
    if (passes(f)) f = o.run(command);
    expect(passes(f)).toBe(false);
    const q = questionIn(f!.reason);
    expect(q).toContain('T-1');
    expect(f!.reason).not.toMatch(/line that names/);
    expect(passes(chat(assistant(q), owner('ja')).run(command.replace(/--owner-said "[^"]*"/, '--owner-said "ja"'))), q).toBe(true);
  });

  it('the merge question the product prints passes the command it prints on a plain ja (reviewer#2:M1)', () => {
    const text = OFA.guardStopAsk('T-1', { out: '' }) as string;
    const [, question, command] = /chat: "(.+)" After a yes, run the command: (.+)$/.exec(text) ?? [];
    const run = command.replace(/<the owner's line, word for word>/, 'ja');
    expect(run).toBe(mergeSaid('T-1', 'ja'));
    for (const said of ['ja', 'som anbefalt']) expect(passes(chat(assistant(question), owner(said)).run(mergeSaid('T-1', said))), said).toBe(true);
    expect(passes(chat(assistant(question.replace('--allow-guard', 'the flag')), owner('ja')).run(run))).toBe(false);
  });

  it('a yes to the recommendation is no yes to another choice, unless the question names it (reviewer#2:L2)', () => {
    const q = { choices: ['Keep', 'Change'], recommendation: 'Keep' };
    const asks = (asked: string, n: string, question: unknown = q) => A.choiceAsked({ text: 'ja', asked }, { name: 'resolve', args: ['Q-5', '--choice', n, '--by', 'owner'] }, question);
    expect([asks('Q-5: go with the recommendation?', '1'), asks('Q-5: go with the recommendation?', '2'), asks('Q-5: go with choice 2?', '2'), asks('Q-5: go on?', '2', { choices: q.choices })]).toEqual([true, false, true, true]);
    // Through the guard: only the recommended choice runs with no note.
    const o = chat(assistant('Q-7: go with the recommendation?'), owner('ja'));
    const noted = (n: number) => (AA.takeOwnerLineNotes(), o.run(`${R} resolve Q-7 --choice ${n} --by owner --owner-said "ja"`), AA.takeOwnerLineNotes().length > 0);
    expect([noted(1), noted(2)]).toEqual([false, true]);
  });

  it('the guard change question the product prints passes the command it prints (reviewer-gap#3:H1)', () => {
    const text = WA.guardAsk('T-1', { id: 'W1', file: '.ravenseat/guards.json', text: 'after `a`: `b`' }, 'it adds a guard rule') as string;
    const [, question, command] = /chat: "(.+)" After a yes, run: (.+)$/.exec(text) ?? [];
    for (const said of ['ja', 'som anbefalt']) {
      const o = chat(assistant(question), owner(said));
      AA.takeOwnerLineNotes();
      expect(passes(o.run(command.replace(/<the owner's line, word for word>/, said))), said).toBe(true);
      expect(AA.takeOwnerLineNotes(), said).toEqual([]);
    }
  });

  const picks = (asked: string, ...choice: string[]) =>
    A.choiceAsked({ text: 'ja', asked }, { name: 'resolve', args: ['Q-5', ...choice, '--by', 'owner'] }, { choices: ['Keep', 'Change', 'Change all'], recommendation: 'Keep' });
  it('a choice given as text is read as resolve reads it, and an unknown one holds (reviewer-security#3:M2)', () => {
    const go = 'Q-5: go with the recommendation?';
    expect([picks(go, '--choice', 'keep'), picks(go, '--choice', 'Change'), picks(go, '--choice', 'Other'), picks(go, '--choice', '9')]).toEqual([true, false, false, false]);
    expect([picks('Q-5: go with choice Change?', '--choice', 'change'), picks('Q-5: go with choice 2?', '--choice', 'Change'), picks('Q-5: go with choice Change all?', '--choice', 'Change')]).toEqual([true, true, false]);
  });
  it('a choice that is only mentioned is not asked for (reviewer-security#4:M1, reviewer#4:L2)', () => {
    const both = (asked: string) => [picks(asked, '--choice', '1'), picks(asked, '--choice', '2')];
    for (const t of ['Q-5: go on? Rec: 1, because choice 2 would change a file.', 'Q-5: go on? Rec: 1. Choice 2 is wider.', 'Q-5: go on? With choice 2 a file changes.', 'Q-5: go with choice 1 or 2?', 'Q-5: go with choice 2? Rec: 1.'])
      expect(both(t), t).toEqual([true, false]);
    expect(both('Q-5: go with choice 2?')).toEqual([false, true]);
    // The record has no recommendation: once the question names a choice, only one that is asked for passes.
    const bare = (asked: string, n: string) => A.choiceAsked({ text: 'ja', asked }, { name: 'resolve', args: ['Q-5', '--choice', n] }, { choices: ['Keep', 'Change'] });
    expect([bare('Q-5: go on? Rec: 1, because choice 2 would change a file.', '2'), bare('Q-5: go on? Rec: 1.', '1'), bare('Q-5: go on? With choice 2 a file changes.', '2'), bare('Q-5: go with choice 1 or 2?', '2')]).toEqual([false, true, false, false]);
    // Through the guard, on an answer that grants a file.
    const o = (asked: string) => passes(chat(assistant(asked), owner('ja')).run(`${R} resolve Q-10 --choice 2 --by owner --owner-said "ja"`));
    expect([o(`Q-10: may it change ${HOOKS}? Rec: 1, because choice 2 would change a file.`), o(`Q-10: may it change ${HOOKS}? Rec: 2.`)]).toEqual([false, true]);
  });
  it.each(['Rec: 2', 'Recommend: 2', 'I recommend choice 2.', 'Anbefaler 2', 'Anbefaler: valg 2'])('%j advises choice 2 (reviewer-security#4:L1)', (advice) => {
    expect([picks(`Q-5: which one? ${advice}`, '--choice', '2'), picks(`Q-5: which one? ${advice}`, '--choice', '1')]).toEqual([true, false]);
  });
  it('the short question leaves out the note beside a choice, so its words never hold the ja (reviewer#4:L1)', () => {
    const command = `${R} resolve Q-10 --choice 2 --answer "this file or none, not the rest" --by owner --owner-said "ja"`;
    const q = questionIn(chat(assistant('Done.'), owner('T-9 is fine')).run(command.replace('"ja"', '"T-9 is fine"'))?.reason ?? '');
    expect(q).toBe(`May Q-10 change ${HOOKS} with choice 2?`);
    expect(passes(chat(assistant(q), owner('ja')).run(command))).toBe(true);
  });
  it('known limit: a limit written after the advice\'s first sentence is not read (reviewer-tests#4:L1)', () => {
    expect(passes(chat(assistant(`May T-1 change ${HOOKS}? Rec: yes. Only tonight.`), owner('som anbefalt')).run(grant('T-1')))).toBe(true);
  });

  it('--choice=2 is read too, and a second --choice holds', () => {
    expect([picks('Q-5: go with the recommendation?', '--choice=2'), picks('Q-5: go with choice 2?', '--choice=2'), picks('Q-5: go with choice 2?', '--choice=2', '--choice', '3')]).toEqual([false, true, false]);
  });
  it('another question\'s "Rec: 2" names no choice of this one (reviewer#3:L1)', () => {
    expect(picks('1. Q-5: go with the recommendation?\n2. Q-6: which one?\nRec: 2', '--choice', '2')).toBe(false);
    expect(picks('1. Q-6: go on?\n2. Q-5: which one?\nRec: 2', '--choice', '2')).toBe(true);
  });
  it('a held answer that grants files asks with its choice, and a plain ja to that passes it (reviewer#3:L2)', () => {
    const command = `${R} resolve Q-10 --choice 2 --by owner --owner-said "ja"`;
    const q = questionIn(chat(assistant('Done.'), owner('T-9 is fine')).run(command.replace(/"ja"/, '"T-9 is fine"'))?.reason ?? '');
    expect(q).toBe(`May Q-10 change ${HOOKS} with choice 2?`);
    expect(passes(chat(assistant(q), owner('ja')).run(command))).toBe(true);
    expect(passes(chat(assistant(q.replace(' with choice 2', '')), owner('ja')).run(command))).toBe(false);
  });

  it('a held resolve names its own choice or answer; a trust setting names all of its call, and a plain yes passes it', () => {
    const text = (command: string) => questionIn(chat(assistant('Done.'), owner('T-9 is fine')).run(command)?.reason ?? '');
    const resolve = (args: string) => FI.shortAsk({ name: 'resolve', args: ['Q-5', ...args.split('|').filter(Boolean), '--by', 'owner'] }, ['Q-5']);
    expect(resolve('--choice|2')).toContain('"Q-5: go with choice 2?"');
    expect(resolve('--answer|Keep "a" for now?')).toContain("\"Q-5: go with the answer 'Keep 'a' for now''?\"");
    expect(resolve('')).toContain('"Q-5: go with the recommendation?"');
    const accept = `${R} surface accept --by owner`;
    const q = text(accept);
    expect(q).toBe('Surface accept?');
    expect(passes(chat(assistant(q), owner('ja')).run(accept))).toBe(true);
    expect(passes(chat(assistant('Go on?'), owner('ja')).run(accept))).toBe(false);
  });

  it.each(['', 'Som anbefalt'])('PL-FINDING-346: a held grant prints the whole call and it passes as printed (--owner-said %j)', (said) => {
    const o = chat(assistant('All of it is in the list above. Shall I?'), owner('Som anbefalt'));
    const f = o.run(grant('T-1', HOOKS, said));
    const call = /run (\S+ edit .+? --reading "[^"]+")/.exec(f!.reason)?.[1];
    expect(call).toBe(`${grant('T-1', HOOKS, 'Som anbefalt')} --reading "T-1: yes, files ${HOOKS}"`);
    expect(passes(o.run(call!))).toBe(true);
  });

  it('four numbered questions with a recommendation each, answered "Som anbefalt" (live case 26.12)', () => {
    const ids = ['PUSH-AUTO-SECRET-1', 'cicd-RV135', 'T-3', 'T-4'];
    const text = ids.map((id, i) => `**${i + 1}. ${id}: may it change \`${HOOKS}\`?**\nRec: yes, because the fix is there. If no, the task stays partial.\nReply: yes / no`).join('\n\n');
    const o = chat(assistant(`Four questions.\n\n${text}`), owner('Som anbefalt'));
    for (const id of ids) expect(passes(o.run(grant(id, HOOKS, 'Som anbefalt'))), id).toBe(true);
    for (const id of ids) expect(passes(o.run(grant(id, HOOKS, 'Som anbefalt'))), `again ${id}`).toBe(false);
  });
});

describe('MERGE-YES-PLAIN-1 (FR-268): a short yes to a plain merge question after the merge guard stopped the task', () => {
  const TIP = 'abcdef1234567890abcdef1234567890abcdef12';
  const PLAIN = 'Can T-1 be merged with the test count raised from 3 to 4?';
  const STOPPED = { code: 'merge-guard', from: ago(9), stop: { tip: TIP, at: ago(5) } };
  type Setup = { q?: string; said?: string; block?: object | null; tip?: string | null; queue?: string | null; mode?: string; command?: string; rows?: string[] };
  const setup = ({ q = PLAIN, said = 'Ja', block = STOPPED, tip = TIP.slice(0, 7), queue, mode = 'loose', rows }: Setup) => {
    const dir = mkdtempSync(join(tmpdir(), 'merge-yes-'));
    dirs.push(dir);
    const text = queue === undefined ? JSON.stringify({ tasks: [{ id: 'T-1', status: 'review', blocks: block ? [block] : [] }, { id: 'T-2', status: 'review' }] }) : queue;
    if (text !== null) writeFileSync(join(dir, 'queue.json'), text);
    writeFileSync(join(dir, 'session.jsonl'), `${(rows ?? [assistant(q), owner(said)]).join('\n')}\n`);
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerAssent: mode, ownerLineMode: 'log', ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => dir), tipOf: (id: string) => (id === 'T-1' ? tip : null) };
    return (command: string) => AA.overrideFinding(command, o) as { decision: string; rule: string; reason: string } | null;
  };
  const ask = (s: Setup) => setup(s)(s.command ?? mergeSaid('T-1', s.said ?? 'Ja'));
  const refused = (s: Setup, lacked: RegExp) => {
    const f = ask(s);
    expect(f, JSON.stringify(s)).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).toMatch(lacked);
    expect(f!.reason).not.toContain('--reading');
  };

  it('the case of FR-268 passes on the first short yes, once', () => {
    const run = setup({});
    expect(run(mergeSaid('T-1', 'Ja'))?.decision).toBe('allow');
    expect(run(mergeSaid('T-1', 'Ja'))).toMatchObject({ decision: 'deny', rule: 'owner-line-one-pass' });
  });

  it.each([
    'Merge T-1 with the count raised?', 'Shall I merge T-1?', 'Is it ok to merge T-1 now?', '**1. T-1: merge it with the count raised?**\nRec: yes, because it is one test.',
    'The merge guard stopped T-1 on one count. Merge it with the count raised?', 'T-1 can go in. May T-1 be merged with the higher count?', 'Kan T-1 merges med tallet hevet?', 'Skal jeg merge T-1 med tallet hevet fra 3 til 4?', 'T-2 is done. Merge T-1 with the count raised?',
    'Merge T-1 with hooks.json as it is?', 'Merge T-1 with `plugin/hooks/hooks.json` accepted?', 'Merge T-1 now with the file plugin/hooks/hooks.json as is?', 'Can T-1 be merged now?', 'Kan T-1 merges nå med det høyere antallet?', 'Merge T-1 med fila hooks.json som den er?', 'Skal jeg merge T-1 med hooks.json godtatt?',
    'Merge T-1 with the count raised?\nRec: yes, because it is one test. If no, it waits.\nReply: yes / no',
  ])('passes: %s', (q) => {
    expect(ask({ q })?.decision).toBe('allow');
  });

  // reviewer-security#1:H1: the yes is for the question it answers, not for another one about the same task.
  it('a yes with a number or an id counts only for the question it answers', () => {
    const two = '1. Merge T-1 with the count raised?\n2. Shall I start a fix round for T-1?';
    expect(ask({ q: two, said: '1 ja' })?.decision).toBe('allow');
    for (const said of ['2 ja', '2: yes']) refused({ q: two, said }, /does not plainly ask to merge T-1/);
    for (const said of ['ja', '1-2 ja', '1 ja\n2 ja']) refused({ q: two, said }, /is more than one question.*by its number \(1 ja\).*must name --allow-guard/);
    refused({ q: '1. Merge T-1?\n2. Merge T-2?', said: '2 ja' }, /names T-2, not T-1 alone/);
    expect(ask({ q: '1. Merge T-1?\n2. Merge T-2?', said: '1 ja' })?.decision).toBe('allow');
    // An id before the yes picks its questions too (the guard also reads such a line as one that names the task).
    const byId = (asked: string) => A.yesCovers({ text: 'T-1: ja', asked }, { name: 'merge', args: ['T-1', '--allow-guard'] }, { ids: ['t-1'], stopped: true });
    expect(['1. Merge T-1?\n2. Merge T-2?', 'Merge T-1 and T-2?', two].map(byId)).toEqual([true, false, false]);
    refused({ q: '1. Merge T-1?\nRec: yes.\n2. Merge T-1 with the count raised?\nRec: no.', said: '2 ja' }, /its advice is no plain yes/);
    expect(ask({ q: two, said: '2 yes', mode: 'rigid' })?.decision).toBe('deny');
  });

  it.each(['Shall I merge main into T-1?', 'Shall I start a fix round for T-1 before the merge?', 'Shall I ask a reviewer to read T-1 again and merge T-1 with its fixes?'])('"2 ja" to another question with a merge in it: %s', (other) => {
    refused({ q: `1. Merge T-1 with the count raised?\n2. ${other}`, said: '2 ja' }, /does not plainly ask to merge T-1/);
  });

  // reviewer-security#2:M1: a yes that answers more than one question, with or without an id in it, is no plain yes to the merge.
  it.each([
    '1. Merge T-1 with the count raised?\n2. Shall I drop the log test first?', '1. Shall I drop the log test?\n2. Merge T-1?', 'Shall I drop the log test?\n\nMerge T-1?', 'Merge T-1?\n\nShall I drop the log test too?',
    'Merge T-1? Shall I drop the log test too?', 'Shall I drop the log test? Merge T-1?', 'Merge T-1?\n- Drop the log test too?', 'Shall I drop the log test?\n\nIt is slow.\n\nMerge T-1?', '1. Merge T-1?\n2. Merge it with the count raised?', 'Merge T-1? With the log dropped?',
  ])('more than one question needs a picked number or the flag: %s', (q) => {
    for (const said of ['Ja', 'yes']) refused({ q, said }, /is more than one question.*by its number \(1 ja\).*must name --allow-guard/);
    expect(ask({ q, said: 'yes', mode: 'rigid' })?.decision).toBe('deny');
  });

  it('a picked number passes the plain merge question beside one with no id, and never the other', () => {
    const q = '1. Merge T-1 with the count raised?\n2. Shall I drop the log test?';
    for (const said of ['1 ja', '1: yes']) expect(ask({ q, said })?.decision, said).toBe('allow');
    refused({ q, said: '2 ja' }, /does not name T-1/);
    refused({ q, said: '1-2 ja' }, /is more than one question/);
    expect(ask({ q: `Shall I start the next one?\n\nIt is small.\n\n${q}`, said: '1 ja' })?.decision).toBe('allow');
    // The flag's name outside the question sentence names it for no question.
    expect(ask({ q: '1. The stop is allow-guard. Merge T-1?\n2. Shall I drop the log test?' })?.decision).toBe('deny');
    expect(ask({ q: '1. Merge T-1 with --allow-guard?\n2. Shall I drop the log test?' })?.decision).toBe('allow');
  });

  // reviewer-security#1:M1: any other ending may be a changed or a different merge.
  it.each([
    // Each way to ask (merge T-1, can T-1 be merged, T-1: merge it) with an ending of its own.
    'Merge T-1 into release?', 'Can T-1 be merged with the log test dropped?', 'T-1: merge it and drop the log?',
    // Near an ending of the closed set, in English and Norwegian.
    'Merge T-1 with the count raised and the log dropped?', 'Merge T-1 with the count?', 'Merge T-1 with hooks.json changed?', 'Merge T-1 med tallet senket?',
    // Words in quotes or on another line, and a word before the id.
    'Merge T-1 "with the log dropped"?', 'Shall I "drop the log and" merge T-1?', 'Merge T-1\nwith the log dropped?', 'Merge past T-1?',
  ])('an ending outside the closed set needs the flag: %s', (q) => {
    refused({ q }, /does not plainly ask to merge T-1.*other words.*must name --allow-guard/);
  });

  it.each([
    'Merge T-1? I drop the log first.', 'Merge T-1 with the count raised? But the log goes out.', "T-1 shouldn't go in as it stands. Merge T-1?", 'Merge T-1?\n\nI wait until CI is green.', 'Merge T-1? Rec: yes, because it runs after the fix.', 'Kan T-1 merges? Jeg venter til CI er ferdig, men det går fort.', 'Merge T-1? It goes in tomorrow.', 'Merge T-1? If yes, I drop the log.',
  ])('a hold word anywhere in the question holds: %s', (q) => {
    refused({ q }, /does not plainly ask to merge T-1/);
  });

  it('the flag in the question still passes any ending', () => {
    expect(ask({ q: 'Merge T-1 with --allow-guard and delete the branch?' })?.decision).toBe('allow');
  });

  it('passes in the rigid mode on its own short yes, and holds on one it does not know', () => {
    expect(ask({ mode: 'rigid', said: 'yes' })?.decision).toBe('allow');
    expect(ask({ mode: 'rigid', said: 'Ja' })?.decision).toBe('deny');
    refused({ mode: 'rigid', said: 'yes', block: null }, /no open merge guard stop/);
  });

  it.each(['yes', 'Ja', 'som anbefalt'])('two tasks in the question (%s)', (said) => {
    for (const q of ['Merge T-1 and T-2 with the count raised? Rec: yes.', '1. Merge T-1 with the count raised?\nRec: yes.\n2. Merge T-2?\nRec: yes.', 'Merge T-1, which T-2 waits for? Rec: yes.'])
      refused({ q, said }, /names T-1 and T-2, not T-1 alone/);
  });

  it.each([
    'Shall I start a fix round for T-1 before the merge?', 'Is T-1 merged?', 'Merge T-1 when CI is green?', 'Merge T-1 tomorrow?', 'Should I ask who can merge T-1?',
    'Shall I merge it into T-1?', "Merge T-1's findings?", 'Merge T-1.md?',
  ])('another subject: %s', (q) => {
    refused({ q }, /does not plainly ask to merge T-1/);
  });

  it('a question that does not name the task, or names another override', () => {
    refused({ q: 'Shall I start the next one?' }, /does not name T-1/);
    refused({ q: 'Merge T-2 with the count raised?' }, /names T-2, not T-1 alone/);
    refused({ q: 'Merge T-1 with --allow-unreviewed?' }, /does not name --allow-guard/);
  });

  it.each(['Nei', 'no', 'ja, men vent', 'Ja?', 'ja hvis CI er grønn'])('a no, a condition or a question holds: %j', (said) => {
    expect(ask({ said })?.decision).toBe('deny');
  });

  it('a question whose advice is no holds', () => {
    refused({ q: `${PLAIN} Recommend: no.` }, /its advice is no plain yes/);
    refused({ q: `${PLAIN} Rec: not sure.`, said: 'som anbefalt' }, /its advice is no plain yes/);
  });

  it('an owner line over 30 minutes old holds', () => {
    const old = [row({ type: 'assistant', timestamp: ago(33), message: { role: 'assistant', id: 'm-1', content: [{ type: 'text', text: PLAIN }] } }), owner('Ja', { timestamp: ago(31) })];
    expect(ask({ rows: old, block: { ...STOPPED, stop: { tip: TIP, at: ago(40) } } })).toMatchObject({ decision: 'deny', rule: 'owner-line-old' });
  });

  it.each<[string, Setup, RegExp]>([
    ['no blocker recorded', { block: null }, /no open merge guard stop of T-1 is known/],
    ['a closed one', { block: { ...STOPPED, to: ago(3) } }, /no open merge guard stop of T-1 is known/],
    ['another blocker', { block: { ...STOPPED, code: 'gate-red' } }, /no open merge guard stop of T-1 is known/],
    ['one set by hand, with no stopped merge behind it', { block: { code: 'merge-guard', from: ago(9), note: `tip ${TIP}` } }, /no open merge guard stop of T-1 is known/],
    ['an older commit of the branch', { tip: '1234567' }, /the merge guard stopped an older commit of T-1/],
    ['a branch that cannot be read', { tip: null }, /the commit of T-1 cannot be read/],
    ['a stop after the question', { block: { ...STOPPED, stop: { tip: TIP, at: ago(1.5) } } }, /was asked before the merge guard stopped T-1/],
    ['a stop after the answer', { block: { ...STOPPED, stop: { tip: TIP, at: ago(0.5) } } }, /was asked before the merge guard stopped T-1/],
    ['no queue file', { queue: null }, /no open merge guard stop of T-1 is known/],
    ['a queue that does not parse', { queue: '{ "tasks": [' }, /no open merge guard stop of T-1 is known/],
  ])('no open stop for the tip that is merged: %s', (_, s, lacked) => {
    refused(s, lacked);
  });

  it('--allow-unreviewed has no such stop, alone or beside --allow-guard', () => {
    for (const flags of ['--allow-unreviewed', '--allow-guard --allow-unreviewed']) refused({ command: `${R} merge T-1 ${flags} --owner-said "Ja"` }, /does not name --allow-/);
  });

  it('a --reading a refusal does print passes as printed', () => {
    for (const rows of [[owner('Ja')], [assistant('Status only.'), owner('Som anbefalt')]]) {
      const said = rows.length === 1 ? 'Ja' : 'Som anbefalt';
      const run = setup({ rows });
      const reading = /--reading "([^"]+)"/.exec(run(mergeSaid('T-1', said))?.reason ?? '')?.[1];
      expect(reading).toBeTruthy();
      expect(run(`${mergeSaid('T-1', said)} --reading "${reading}"`)?.decision).toBe('allow');
    }
  });
});

describe('YES-READING-1 (FR-288): a plain yes to a question that names the task and --allow-guard opens that merge', () => {
  const NO = 'Kan T-1 merges med `--allow-guard`, så tallet på tillatte ende-til-ende-testfiler øker fra 369 til 370?';
  const EN = 'May T-1 merge with `--allow-guard`, raising the limit from 369 to 370? Rec: yes.';
  const ask = (q: string, said: string) => chat(assistant(q), owner(said)).run(mergeSaid('T-1', said));

  it.each([
    [NO, 'Ja'],
    [`T-2 is parked and T-3 is in review.\n\n${NO}`, 'Ja'],
    [EN, 'As recommend'],
    ['Can T-1 be merged with --allow-guard, which raises the limit?', 'yes'],
    ['T-1: merge it with --allow-guard, to raise the limit?', 'ok'],
  ])('passes once: %s', (q, said) => {
    const o = chat(assistant(q), owner(said));
    expect(o.run(mergeSaid('T-1', said))?.decision).toBe('allow');
    expect(o.run(mergeSaid('T-1', said))).toMatchObject({ decision: 'deny', rule: 'owner-line-one-pass' });
  });

  it.each(['Nei', 'Ja?', 'Hvorfor øker tallet?', 'ja, men vent', 'Start neste oppgave'])('a no, a question back or another subject holds: %j', (said) => {
    for (const q of [NO, EN]) expect(ask(q, said)?.decision, q).toBe('deny');
  });

  it.each([
    ['another task', NO.replace('T-1', 'T-2'), /names T-2, not T-1 alone/],
    ['two tasks in the question', 'May T-1 and T-2 merge with --allow-guard?', /names T-1 and T-2, not T-1 alone/],
    ['two tasks, merge first', 'Merge T-1 and T-2 with --allow-guard?', /names T-1 and T-2, not T-1 alone/],
    ['a second task beside the question', `T-2 waits for this. ${EN}`, /names T-1 and T-2, not T-1 alone/],
    ['a question about a merge that ran', 'Was T-1 merged with --allow-guard, raising the limit?', /does not plainly ask to merge T-1/],
    ['another step', 'Shall I park T-1, merged with --allow-guard?', /does not plainly ask to merge T-1/],
  ])('%s holds, with no --reading to copy', (_, q, lacked) => {
    const f = ask(q, 'Ja');
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).toMatch(lacked);
    expect(f!.reason).not.toContain('--reading');
  });

  it.each([
    ['a condition', 'Can T-1 be merged with --allow-guard when CI is green?'],
    ['a condition after the reason', 'May T-1 merge with --allow-guard, raising the limit, once CI is green?'],
    ['a condition in the advice', `${EN.replace('Rec: yes.', 'Rec: yes, if CI is green.')}`],
    ['a condition in Norwegian', 'Kan T-1 merges med --allow-guard hvis CI er grønn?'],
    ['a later time', 'Can T-1 be merged with --allow-guard tomorrow?'],
    ["an n't", "Can T-1 be merged with --allow-guard, since the limit isn't raised?"],
    ['another step for the task in a second sentence', `${EN} Shall I drop T-1?`],
    ['another step for the task before it', `Shall I park T-1? ${EN}`],
    ['another step for the task in a numbered list', `1. ${EN}\n2. Shall I cancel T-1?`],
  ])('%s: the rule of main holds it: %s', (_, q) => {
    expect(ask(q, 'Ja')).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
  });

  it.each([
    ['a condition main lets through', 'Merge T-1 with --allow-guard when CI is green?', 'Ja'],
    ['the merge picked by its number', `1. ${EN}\n2. Shall I cancel T-1?`, '1 ja'],
    ['a hyphenated word with a digit', 'Merge T-1 with --allow-guard, raising the e2e-file count?', 'Ja'],
    ['a lower case word that ends in a number', `${EN} The log is utf-8.`, 'Ja'],
    ['a friction id', `${EN} It closes FR-288.`, 'Ja'],
    ['the first question of FR-288 with an advice', `${NO} Rec: ja.`, 'Ja'],
    ['what happens on a no', `${EN} If no, it waits. Reply: yes / no`, 'Ja'],
  ])('%s passes: %s', (_, q, said) => {
    expect(ask(q, said)?.decision).toBe('allow');
  });

  it.each(['May T-1 and t-2 merge with --allow-guard?', `${EN} cicd-RV135 waits.`, `${EN} TOKEN-POLL-HINT waits.`])('a word that reads as a task id is a second task: %s', (q) => {
    expect(ask(q, 'Ja')?.decision).toBe('deny');
  });

  it('no question before the yes: held with a question that names the id, and the --reading it prints passes word for word', () => {
    const o = chat(assistant('T-1 is in review.'), owner('Ja'));
    const f = o.run(mergeSaid('T-1', 'Ja'));
    expect(f?.decision).toBe('deny');
    expect(f!.reason).toContain('"Merge T-1 with --allow-guard?"');
    const flag = /--reading "[^"]+"/.exec(f!.reason)?.[0];
    expect(flag).toBe(`--reading "T-1: yes to this call because 'Ja'"`);
    expect(o.run(`${mergeSaid('T-1', 'Ja')} ${flag}`)?.decision).toBe('allow');
    // The second call of FR-288 as it was typed in Bash: the same text in single quotes, its own quote marks escaped.
    const typed = `${merge('T-1')} --owner-said 'Ja' --reading 'T-1: yes to this call because '\\''Ja'\\'''`;
    expect(passes(chat(assistant('T-1 is in review.'), owner('Ja')).run(typed, { tool: 'Bash' }))).toBe(true);
  });

  it('a yes from an agent or a hook is no owner line', () => {
    for (const extra of [{ origin: { kind: 'peer' } }, { origin: { kind: 'task-notification' } }, { isSidechain: true }])
      expect(chat(assistant(NO), owner('Ja', extra)).run(mergeSaid('T-1', 'Ja'))?.decision, JSON.stringify(extra)).toBe('deny');
  });
});

describe('SCAN-YES-1: a plain answer passes the first time', () => {
  /** What the owner's line covers: an approve or park it does not cover runs with a note that says so. */
  const covers = (asked: string, said: string, ...calls: string[]) =>
    calls.map((c) => {
      AA.takeOwnerLineNotes();
      const f = chat(assistant(asked), owner(said)).run(`${R} ${c} --by owner --owner-said "${said}"`);
      return passes(f) && AA.takeOwnerLineNotes().length === 0;
    });
  const TWO = '1. Approve T-1?\n2. Approve T-2?';

  it.each([
    ['yes to 2', false, true], ['Approve 2', false, true], ['ok 2', false, true], ['yes to question 2.', false, true], ['Ja: 2', false, true], ['som anbefalt på 2', false, false],
    ['yes to 1', true, false], ['yes to 1 and 2', true, true], ['yes to 1-2', true, true],
    ['yes on 2 questions', true, true], ['yes to all 2', true, true], ['approve both', true, true],
    ['yes to 3', false, false], ['yes to all - 2', false, false],['yes to all but 2', false, false], ['no to 2', false, false],
  ])('%j to two numbered questions covers T-1: %s, T-2: %s', (said, one, two) => {
    expect(covers(TWO, said, 'approve T-1', 'approve T-2')).toEqual([one, two]);
  });

  it('a number to one question is read as before, and to two questions with no numbers it names neither', () => {
    expect(covers('Approve T-1 and T-2?', 'yes to 2', 'approve T-1 T-2')).toEqual([true]);
    expect(covers('Approve T-1?', 'yes to 2', 'approve T-1')).toEqual([false]);
    expect(covers('Approve T-1?', 'yes to 1', 'approve T-1')).toEqual([true]);
    expect(covers('Approve T-1?\n\nApprove T-2?', 'yes to 2', 'approve T-1', 'approve T-2')).toEqual([false, false]);
  });

  it.each(['yes to all - 2', 'yes to all -2', 'yes to all / 2', 'yes to both - 2', 'yes to all questions - 2', 'approve all – 2', 'yes - 2', 'yes to all - two'])('%j to one question with two tasks approves none: the number may take one away', (said) => {
    expect(covers('Approve T-1 and T-2?', said, 'approve T-1', 'approve T-2', 'approve T-1 T-2')).toEqual([false, false, false]);
  });

  it('"yes to 2" opens the merge of question 2 only', () => {
    const o = chat(assistant('1. Merge T-1 with --allow-guard?\n2. Merge T-2 with --allow-guard?'), owner('yes to 2'));
    expect(['T-1', 'T-2'].map((id) => o.run(mergeSaid(id, 'yes to 2'))?.decision)).toEqual(['deny', 'allow']);
  });

  it('"approve both" is for the questions that ask to approve', () => {
    expect(covers('1. Approve T-1?\n2. Park T-2?', 'approve both', 'approve T-1', 'park T-2')).toEqual([true, false]);
  });

  const answer = (label: string) => `${R} resolve Q-5 --choice "${label}" --by owner`;
  const record = (label: string, recommendation: string) => ({ questionOf: () => ({ choices: [label, 'No'], recommendation, actions: { [label]: { task: 'T-1', addFiles: [HOOKS] } } }) });
  it.each(['Add it', 'Approve', 'Yes, add it before the merge', 'Add the file, not the folder', 'Yes. Merge or park later', "Don't merge it yet", `Add ${HOOKS}, never the rest`])('a yes to the question the guard dictates passes with the choice %j', (label) => {
    for (const recommendation of [label, 'No']) {
      const held = chat(assistant('Done.'), owner('carry on')).run(answer(label), record(label, recommendation));
      const q = /in chat: "([^"]+)"/.exec(held!.reason)?.[1] ?? '';
      expect(q).toContain(`with choice ${label}?`);
      for (const said of ['yes', 'ja']) expect(passes(chat(assistant(q), owner(said)).run(answer(label), record(label, recommendation))), `${said}, advised ${recommendation}`).toBe(true);
      expect(passes(chat(assistant(q), owner('no')).run(answer(label), record(label, recommendation)))).toBe(false);
    }
  });

  it('only the choice the call runs is left out of the question: another step or a "not" beside it still holds', () => {
    for (const q of [`May Q-5 not change ${HOOKS} with choice Approve?`, `Merge Q-5, which has ${HOOKS}, with choice Approve?`, `May Q-5 change ${HOOKS} with choice Park?`])
      expect(passes(chat(assistant(q), owner('yes')).run(answer('Approve'), record('Approve', 'Approve'))), q).toBe(false);
  });

  it.each(['as recommended', 'som anbefalt'])('%j takes the advice in a paragraph above the one question', (said) => {
    const run = (text: string) => passes(chat(assistant(text), owner(said)).run(grant('T-1')));
    const q = `May T-1 change ${HOOKS}?`;
    expect(run(`Recommend: yes, because the fix is there.\n\n${q}`)).toBe(true);
    expect(run(`Recommend: yes, because the fix is there.\n\nIt is one line.\n\n${q}`)).toBe(true);
    for (const held of [
      `Recommend: no, because it is a guard.\n\n${q}`,
      `Recommend: yes, but wait for CI.\n\n${q}`,
      `Recommend: yes.\n\n1. ${q}\n2. May T-2 change ${GUARDS}?`,
      `Shall I start T-9?\n\nRecommend: yes.\n\nT-9 is small.\n\n${q}`,
      `> Shall I start T-9?\n\nRecommend: yes.\n\n${q}`,
    ])
      expect(run(held), held).toBe(false);
  });

  const ONE = 'Merge T-1 with --allow-guard?';
  const opens = (asked: string, said: string) => chat(assistant(asked), owner(said)).run(mergeSaid('T-1', said))?.decision === 'allow';
  it.each(['Yes, merge it', 'Yep, merge', 'Ja, merge den', 'approved', 'Approved!', 'go', 'ok go', 'yes go', 'Yes please do', 'ja gjør det', 'Ja, kjør på'])('%j opens the merge the question names', (said) => {
    expect(opens(ONE, said)).toBe(true);
    expect(opens('Can T-1 be merged with --allow-guard?', said)).toBe(true);
    expect(opens(ONE.replace('T-1', 'T-2'), said)).toBe(false);
  });

  it.each(['Yes, but wait with the merge', 'Yes, park it', 'Yes, merge it and park it', 'merge?', 'Yes, merge it?', 'do not', 'ja, ikke gjør det', 'no go', 'go if CI is green', 'Yes, merge T-2', 'yes to 2', 'hold', 'yes, hold'])('%j opens none', (said) => {
    expect(opens(ONE, said)).toBe(false);
  });

  it.each(['Ok, hold', 'Yes, pause', 'Cancel it, ok', 'Ok, cancel it', 'Ok, park it', 'Yes, drop it'])('"Yes, merge T-1" with %j on the next line opens none', (stop) => {
    const run = (next: string) => chat(assistant('Status.'), owner(`Yes, merge T-1\n${next}`)).run(mergeSaid('T-1', 'Yes, merge T-1'))?.decision;
    expect(run('Ok, thanks')).toBe('allow');
    expect(run(stop)).toBe('deny');
  });

  it.each(['go to question 2', 'Go to 2', 'ok, go on to question 2', 'ok, on to question 2', 'Ok, on to 2', 'go ahead to question 2', 'yes, go ahead to 2'])('%j moves on to question 2 and is no yes to it', (said) => {
    const o = chat(assistant('1. Merge T-1 with --allow-guard?\n2. Merge T-2 with --allow-guard?'), owner(said));
    expect(['T-1', 'T-2'].map((id) => o.run(mergeSaid(id, said))?.decision)).toEqual(['deny', 'deny']);
    expect(opens(ONE, 'go to the question')).toBe(false);
  });

  it.each(['go ahead', 'go ahead to both', 'go ahead on both'])('%j is still a yes to both questions', (said) => {
    const o = chat(assistant('1. Merge T-1 with --allow-guard?\n2. Merge T-2 with --allow-guard?'), owner(said));
    expect(['T-1', 'T-2'].map((id) => o.run(mergeSaid(id, said))?.decision)).toEqual(['allow', 'allow']);
  });

  it('"approved" in an agent or hook text is no owner line', () => {
    for (const extra of [{ origin: { kind: 'peer' } }, { origin: { kind: 'task-notification' } }, { isSidechain: true }])
      expect(chat(assistant(ONE), owner('approved', extra)).run(mergeSaid('T-1', 'approved'))?.decision).toBe('deny');
  });
});

describe('FR-217: a grant that added nothing gives the yes back', () => {
  it('the receipt of the grant returns its one pass, once', () => {
    const o = chat(assistant(`May T-1 change ${HOOKS}?`), owner('ja'));
    expect(passes(o.run(grant('T-1')))).toBe(true);
    expect(passes(o.run(grant('T-1')))).toBe(false);
    const receipt = OC.callKey({ name: 'edit', args: ['T-1', '--add-files', HOOKS, '--by', 'owner'] });
    expect(SP.refundReceipt(o.data, receipt)).toBeGreaterThan(0);
    expect(passes(o.run(grant('T-1')))).toBe(true);
    SP.dropReceipt(o.data, receipt);
    expect(passes(o.run(grant('T-1')))).toBe(false);
    expect(SP.refundReceipt(o.data, receipt)).toBe(0);
  });
});

describe('assent.js askedItems and answerLines', () => {
  it('reads a numbered list back to number 1, with text between, and only the last questions', () => {
    const items = A.askedItems('Old: approve T-9?\n\nStatus.\n\n1. Approve T-1?\nBecause it is green.\n\n**2.** Approve T-2?\n\nThanks.');
    expect(items.map((x: { n: number }) => x.n)).toEqual([1, 2]);
    expect(A.askedItems('See https://x.example/?q=1 for T-1.')).toEqual([]);
  });

  it('a message with a no, a question or a quoted line in it has no answer lines', () => {
    expect(A.answerLines('Ja, T-1 kan endre a.js\nJa, T-2 også')).toHaveLength(2);
    for (const t of ['Ja, T-1', 'Ja, T-1\nNei, T-2', 'Ja, T-1\nJa, T-2?', '> Ja, T-1\nJa, T-2', 'Ja, T-1\nJa, men vent med T-2']) expect(A.answerLines(t), t).toEqual([]);
  });
});
