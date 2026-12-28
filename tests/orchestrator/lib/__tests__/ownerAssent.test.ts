// =============================================================
// ownerAssent.test.ts: HF-FLOW-C (owner 16.12). A bare owner assent ("yes", "ok", "as recommended") passes one owner
// call when the main session's last text before it asked about exactly the call's ids. Hand-backs, notifications and
// later text never count as the question. LOCK-GUARD-1 (owner 17.12): a line that answers nothing no longer denies the
// call; it runs with an OWNER LINE note, and a fresh line has no one-use rule for a local reversible call.
// =============================================================
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const OS = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerSaid.js');

const R = 'raven' + 'seat';
const row = (o: object) => JSON.stringify(o);
const owner = (text: unknown, uuid: string, extra: object = {}) =>
  row({ type: 'user', uuid, origin: { kind: 'human' }, message: { role: 'user', content: text }, ...extra });
const assistant = (text: string, id = `m-${text.length}-${text.slice(0, 8)}`) =>
  row({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } });
const toolUse = (id: string) => row({ type: 'assistant', message: { id, content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: {} }] } });
const toolResult = (text: string) => row({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: text }] } });

function withDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'hf-flow-c-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const wired = (dir: string) => ({
  ask: false,
  queueWork: true,
  boardPort: 2000,
  ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => join(dir, 'data')),
});
const transcript = (dir: string, rows: string[]) => writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
const approve = (id: string, said = 'yes') => `${R} approve ${id} --by owner --owner-said "${said}"`;
/**
 * LOCK-GUARD-1 (owner 17.12: "Its not a bank, its git"): a line that does not answer the call no longer denies it; the
 * call runs with an OWNER LINE note that tells the orchestrator to report what ran (the old owner-line-stale deny).
 */
const noted = (f: () => unknown, label = '') => {
  AA.takeOwnerLineNotes();
  expect((f() as { decision?: string } | null)?.decision ?? 'none', label).not.toMatch(/deny|ask/);
  expect(AA.takeOwnerLineNotes().join('\n'), label).toMatch(/OWNER LINE \(note\)/);
};

describe('HF-FLOW-C: a bare assent answers the question right before it', () => {
  it('bare yes after a question about T-12 passes approve T-12; the same call again runs silently (LOCK-GUARD-1)', () => {
    withDir((dir) => {
      transcript(dir, [assistant('T-12 is ready. Recommend: approve T-12, because the review is green. Approve T-12?'), owner('yes', 'u-1')]);
      expect(AA.overrideFinding(approve('T-12'), wired(dir))).toBeNull();
      // LOCK-GUARD-1 (owner 17.12 freshness rule): a fresh line has no one-use rule for a local reversible call.
      AA.takeOwnerLineNotes();
      expect(AA.overrideFinding(approve('T-12'), wired(dir))).toBeNull();
      expect(AA.takeOwnerLineNotes()).toEqual([]);
      // Another verb on the same yes was not asked about: it runs with a note, never a deny.
      noted(() => AA.overrideFinding(`${R} continue T-12 --by owner --owner-said "yes"`, wired(dir)));
    });
  });

  it('the English short forms pass, case and end punctuation aside', () => {
    for (const [said, n] of [['Yes.', 1], ['ok', 2], ['OK!', 3], ['as recommended', 4], ['go ahead', 5]] as const)
      withDir((dir) => {
        transcript(dir, [assistant('Approve T-12?'), owner(said, `u-${n}`)]);
        expect(AA.overrideFinding(approve('T-12', said), wired(dir)), said).toBeNull();
      });
  });

  it('LANG-WORDS-1: a yes in another language is no bare assent: it runs with the note that names --reading', () => {
    for (const [said, n] of [['ja', 1], ['Som anbefalt.', 2], ['kjør på', 3], ['jepp', 4]] as const)
      withDir((dir) => {
        transcript(dir, [assistant('Approve T-12?'), owner(said, `u-${n}`)]);
        AA.takeOwnerLineNotes();
        expect(AA.overrideFinding(approve('T-12', said), wired(dir))?.decision ?? 'none', said).not.toMatch(/deny|ask/);
        const note = AA.takeOwnerLineNotes().join('\n');
        expect(note, said).toMatch(/OWNER LINE \(note\)/);
        expect(note, said).toContain('--reading');
      });
  });

  // SHORT-YES-ANY-1 (owner 22.12): a merge override needs a line that binds, so it shows what a short answer counts for.
  const mergeOf = (said: string, reading = '') => `${R} merge T-12 --allow-guard --owner-said "${said}"${reading && ` --reading "${reading}"`}`;
  const onLine = (line: string, command: string): string => {
    let decision = '';
    withDir((dir) => {
      transcript(dir, [assistant('Merge T-12 with --allow-guard?'), owner(line, 'u-1')]);
      decision = AA.overrideFinding(command, wired(dir))?.decision ?? 'none';
    });
    return decision;
  };

  it.each(['Ja', 'Ok', 'Oui', 'Som anbefalt', "D'accord", '好'])('SHORT-YES-ANY-1: a --reading with the id and the whole line %j quoted binds it', (line) => {
    expect(onLine(line, mergeOf(line, `T-12: merge because '${line}'`))).toBe('allow');
    expect(onLine(`${line}!`, mergeOf(line.toLowerCase(), `T-12: merge because '${line.toUpperCase()}.'`)), 'case and punctuation').toBe('allow');
    expect(OS.readingBindsLine(`T-13: merge because '${line}'`, line, ['t-12']), 'another id').toBe(false);
  });

  it.each(['Nei', 'Nein', 'Vent', 'Ja'])('SHORT-YES-ANY-1: %s is no yes on its own: no merge without a --reading; one answer runs only with the note, on a no not at all', (line) => {
    expect(onLine(line, mergeOf(line))).toBe('deny');
    expect(onLine(line, mergeOf(line, 'T-12: merge'))).toBe('deny');
    withDir((dir) => {
      transcript(dir, [assistant('Approve T-12?'), owner(line, 'u-1')]);
      // YES-LIST-1: a no approves nothing.
      if (line !== 'Ja') expect(AA.overrideFinding(approve('T-12', line), wired(dir))?.decision).toBe('ask');
      else noted(() => AA.overrideFinding(approve('T-12', line), wired(dir)));
    });
  });

  it.each([
    ['a part of the line', 'Ja, men ikke T-12', 'Ja'],
    ['a word the owner never wrote', 'Nei', 'Ja'],
    ['a piece of the word', 'Jada', 'Ja'],
    ['no word', 'Ja', '.'],
  ])('SHORT-YES-ANY-1: a --reading that quotes %s never binds', (_name, line, quote) => {
    expect(OS.readingBindsLine(`T-12: merge because '${quote}'`, line, ['t-12'])).toBe(false);
    expect(onLine(line, mergeOf(quote, `T-12: merge because '${quote}'`))).toBe('deny');
  });

  // FR-178: the question named the task, and `resume` registered its fixcap question after the owner's yes.
  it('SHORT-YES-ANY-1: a hand-back between the question and the yes keeps the task it named for a later fixcap question', () => {
    withDir((dir) => {
      const handback = owner('<agent-message from="hf">RESULT DONE</agent-message>', 'h-1');
      const at = (s: number) => ({ timestamp: new Date(Date.now() - s * 1000).toISOString() });
      transcript(dir, [assistant('Give T-12 one last fix round?'), handback, owner('yes', 'u-1', at(5))]);
      const o = { ...wired(dir), questionOf: () => ({ choices: ['Continue', 'Stop'], added_at: at(1).timestamp }) };
      const resolve = (id: string) => AA.overrideFinding(`${R} resolve ${id} --choice 1 --by owner --owner-said "yes"`, o);
      expect(resolve('T-12.fixcap1')?.decision ?? 'none').not.toMatch(/deny|ask/);
      expect(resolve('T-13.fixcap1')?.decision).toBe('deny');
      // With nothing in between, the yes binds it with no note.
      transcript(dir, [assistant('Give T-12 one last fix round?'), owner('yes', 'u-2', at(5))]);
      AA.takeOwnerLineNotes();
      expect(resolve('T-12.fixcap1')).toBeNull();
      expect(AA.takeOwnerLineNotes()).toEqual([]);
      expect(resolve('T-13.fixcap1')?.decision).toBe('deny');
    });
  });

  // FR-178 (22.12): the orchestrator wrote status lines between its question and the owner's short yes.
  it.each(['rigid', 'loose'])('SHORT-YES-ANY-1: a question, two status lines and a yes bind a fixcap question registered later (%s)', (ownerAssent) => {
    withDir((dir) => {
      const at = (s: number) => ({ timestamp: new Date(Date.now() - s * 1000).toISOString() });
      const status = [assistant('T-13 is merged.', 'm-2'), toolUse('m-2'), toolResult('ok'), assistant('T-14 runs now, see https://x.example/?id=T-14', 'm-3')];
      const o = { ...wired(dir), ownerAssent, questionOf: () => ({ choices: ['Continue', 'Stop'], added_at: at(1).timestamp }) };
      const resolve = (id: string) => AA.overrideFinding(`${R} resolve ${id} --choice 1 --by owner --owner-said "yes"`, o);
      transcript(dir, [assistant('Give T-12 one last fix round?', 'm-1'), ...status, owner('yes', 'u-1', at(5))]);
      AA.takeOwnerLineNotes();
      expect(resolve('T-12.fixcap1')).toBeNull();
      expect(AA.takeOwnerLineNotes()).toEqual([]);
      // Only a task that question names counts, never one of a status line.
      for (const id of ['T-13.fixcap1', 'T-14.fixcap1', 'T-99.fixcap1']) expect(resolve(id)?.decision, id).toBe('deny');
      // A question the owner has answered before is not asked again: the look-back ends at the previous owner line.
      transcript(dir, [assistant('Give T-12 one last fix round?', 'm-1'), owner('wait', 'u-2', at(9)), ...status, owner('yes', 'u-3', at(5))]);
      expect(resolve('T-12.fixcap1')?.decision).toBe('deny');
      // The newest question wins over an older one.
      transcript(dir, [assistant('Give T-12 one last fix round?', 'm-1'), assistant('Or give T-15 one?', 'm-4'), ...status, owner('yes', 'u-4', at(5))]);
      expect(resolve('T-12.fixcap1')?.decision).toBe('deny');
      expect(resolve('T-15.fixcap1')).toBeNull();
    });
  });

  // Fix round 2: what a bare yes to these texts (newest last) does for a merge override of each id, the strictest reader.
  const mergeAfter = (rows: string[], id: string): string => {
    let decision = '';
    withDir((dir) => {
      transcript(dir, [...rows, owner('yes', 'u-1')]);
      decision = AA.overrideFinding(`${R} merge ${id} --allow-guard --owner-said "yes"`, wired(dir))?.decision ?? 'none';
    });
    return decision;
  };

  it.each([
    ['bold with words after it', '**Merge T-12 with --allow-guard?**: I recommend yes.'],
    ['brackets in the middle of a sentence', 'T-12 with --allow-guard (yes/no?), else I wait'],
    ['a full-width mark', 'With --allow-guard: merge T-12？I recommend yes.'],
    ['an Arabic mark', 'With --allow-guard: merge T-12؟ I recommend yes.'],
    ['an emoji mark', 'With --allow-guard: merge T-12 ❓ I recommend yes.'],
    ['a Greek mark (cicd-RV132)', 'With --allow-guard: merge T-12\u{37e} I recommend yes.'],
    ['a URL right before the mark','Merge T-12 with --allow-guard as in https://x.example/pr/7?'],
    ['a linked id right before the mark', 'With --allow-guard: merge [T-12](https://x.example/pr/7)?**Recommend: yes**'],
    ['a URL with a query beside the question', 'T-12 with --allow-guard (merge it?): see https://x.example/?tab=1'],
  ])('SHORT-YES-ANY-1: the newest question is never skipped for an older one: %s', (_name, newer) => {
    const rows = [assistant('Merge T-15 with --allow-guard?', 'm-1'), assistant(newer, 'm-2'), assistant('T-13 is merged.', 'm-3')];
    expect(AA.ownerAnswerOf([...rows, owner('yes', 'u-1')].join('\n'))).toMatchObject({ asked: newer, loose: { asked: newer } });
    expect(mergeAfter(rows, 'T-12'), 'the newer task').toBe('allow');
    expect(mergeAfter(rows, 'T-15'), 'the older task').toBe('deny');
  });

  it('SHORT-YES-ANY-1: a question mark only in a URL query asks nothing, so the question before it stands', () => {
    const rows = [assistant('Merge T-15 with --allow-guard?', 'm-1'), assistant('T-12 is up, see https://x.example/?id=T-12 and www.x.example/a?b=1&c=2.', 'm-2')];
    expect(mergeAfter(rows, 'T-15')).toBe('allow');
    expect(mergeAfter(rows, 'T-12')).toBe('deny');
    expect(mergeAfter(rows.slice(1), 'T-12'), 'the status text alone').toBe('deny');
  });

  // cicd-RV134: whether a quoted question is the session's own cannot be told, so it ends the search as a block quote does.
  it.each([
    ['double quotes', 'The agent wrote "Merge T-12 with --allow-guard?" in its report.'],
    ['curly quotes', 'My question: “Merge T-12 with --allow-guard?”'],
    ['inline code', 'My question: `merge T-12?`'],
    ['a fence', 'My question:\n\n```\nMerge T-12 with --allow-guard?\n```\n'],
    ['a tilde fence that never closes', '~~~\nMerge T-12？'],
  ])('SHORT-YES-ANY-1: a newer question wholly in %s is the newest one: a yes passes neither task', (_name, newer) => {
    const rows = [assistant('Merge T-15 with --allow-guard?', 'm-1'), assistant(newer, 'm-2'), assistant('T-13 is merged.', 'm-3')];
    expect(AA.ownerAnswerOf([...rows, owner('yes', 'u-1')].join('\n'))).toMatchObject({ asked: newer, loose: { asked: newer } });
    expect(mergeAfter(rows, 'T-15')).toBe('deny');
    expect(mergeAfter(rows, 'T-12')).toBe('deny');
  });

  it('SHORT-YES-ANY-1: a newer question set as a block quote is the newest one: a yes passes neither task (cicd-RV132)', () => {
    const rows = (newer: string) => [assistant('Merge T-15 with --allow-guard?', 'm-1'), assistant(newer, 'm-2')];
    for (const newer of ['My question:\n\n> Merge T-12 with --allow-guard?', '  > T-12: merge it？\n']) {
      expect(mergeAfter(rows(newer), 'T-15'), newer).toBe('deny');
      expect(mergeAfter(rows(newer), 'T-12'), newer).toBe('deny');
    }
    // A quoted line that asks nothing hides no question.
    for (const status of ['> T-12 is merged.', '> see https://x.example/?id=T-12']) expect(mergeAfter(rows(status), 'T-15'), status).toBe('allow');
  });

  it('SHORT-YES-ANY-1: a merge override passes on a question, a status line and yes; a task of the status line never, nor after a hand-back', () => {
    const [question, status] = [assistant('Merge T-12 with --allow-guard?', 'm-1'), assistant('T-13 is merged.', 'm-2')];
    const handback = owner('<agent-message from="hf">RESULT DONE</agent-message>', 'h-1');
    expect(mergeAfter([question, status], 'T-12')).toBe('allow');
    expect(mergeAfter([question, status], 'T-13')).toBe('deny');
    expect(mergeAfter([question, handback, status], 'T-12')).toBe('deny');
    expect(mergeAfter([question, status, handback], 'T-12')).toBe('deny');
  });

  it('SHORT-YES-ANY-1: a question counts as the 20th newest text, and no more as the 21st', () => {
    const texts = (statuses: number) => [assistant('Merge T-12 with --allow-guard?', 'm-0'), ...Array.from({ length: statuses }, (_, i) => assistant(`Step ${i + 1} is done.`, `m-${i + 1}`))];
    expect(mergeAfter(texts(19), 'T-12')).toBe('allow');
    expect(mergeAfter(texts(20), 'T-12')).toBe('deny');
    const loose = (statuses: number) => AA.ownerAnswerOf([...texts(statuses), owner('yes', 'u-1')].join('\n')).loose.asked;
    expect([loose(19), loose(20)]).toEqual(['Merge T-12 with --allow-guard?', 'Step 20 is done.']);
  });

  it('SHORT-YES-ANY-1: a question the owner could not have read yet is not looked back to', () => {
    const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    const said = (text: string, id: string, s: number) => row({ type: 'assistant', timestamp: at(s), message: { id, content: [{ type: 'text', text }] } });
    const queued = row({ type: 'attachment', uuid: 'u-1', attachment: { type: 'queued_command', humanTurn: true, prompt: 'yes', timestamp: at(20) } });
    const rows = [said('Approve T-12?', 'm-1', 40), said('T-13 is merged.', 'm-2', 30), said('Approve T-14?', 'm-3', 10), queued];
    expect(AA.ownerAnswerOf(rows.join('\n')).loose.asked).toBe('Approve T-12?');
    expect(AA.ownerAnswerOf(rows.join('\n')).asked).toBeUndefined();
    // No question at all: the newest text, as before.
    expect(AA.ownerAnswerOf([rows[1], queued].join('\n')).loose.asked).toBe('T-13 is merged.');
  });

  it('SHORT-YES-ANY-1: every id the question names covers an id of the call, so two rounds of T-1 are no answer to T-1 and T-2', () => {
    withDir((dir) => {
      const decide = (ids: string) => AA.overrideFinding(`${R} approve ${ids} --by owner --owner-said "yes"`, wired(dir));
      transcript(dir, [assistant('Approve T-1 and T-2?'), owner('yes', 'u-1')]);
      noted(() => decide('T-1.fixcap1 T-1.plateau1'), 'both of T-1');
      noted(() => decide('T-1 T-1.fixcap1'), 'T-1 and its round');
      AA.takeOwnerLineNotes();
      expect(decide('T-1.fixcap1 T-2.plateau1')).toBeNull();
      expect(decide('T-1 T-2')).toBeNull();
      expect(AA.takeOwnerLineNotes()).toEqual([]);
    });
  });

  it('LANG-WORDS-1: the assent word lists hold English words only', () => {
    const NORWEGIAN = ['ja', 'takk', 'jepp', 'jo', 'greit', 'enig', 'kjør', 'gjør', 'det', 'som', 'anbefalt', 'godkjenn', 'godkjent',
      'til', 'på', 'de', 'dem', 'og', 'alle', 'spørsmål', 'punkt', 'begge', 'tre', 'fire', 'fem'];
    const L = AA.ASSENT_WORDS;
    const words = [
      ...L.bare.flatMap((p: string) => p.split(' ')),
      ...L.heads.flat(),
      ...Object.keys(L.headVerbs),
      ...L.filler,
      ...Object.keys(L.counts),
    ];
    expect(words.length).toBeGreaterThan(20);
    for (const w of words) {
      expect(w, w).toMatch(/^[a-z]+$/);
      expect(NORWEGIAN, w).not.toContain(w);
    }
  });

  it('tool results between the question and the answer keep it; text blocks of one message are read together', () => {
    withDir((dir) => {
      transcript(dir, [
        assistant('Merged T-11.', 'm-1'),
        toolUse('m-1'),
        toolResult('ok'),
        assistant('T-12 is next.', 'm-2'),
        assistant('Approve T-12?', 'm-2'),
        owner('yes', 'u-1'),
      ]);
      expect(AA.ownerAnswerOf([assistant('T-12 is next.', 'm-2'), assistant('Approve T-12?', 'm-2'), owner('yes', 'u-1')].join('\n')).asked).toBe(
        'T-12 is next.\nApprove T-12?',
      );
      expect(AA.overrideFinding(approve('T-12', 'yes'), wired(dir))).toBeNull();
    });
  });

  it('a question naming T-12 and T-13 passes neither a call on T-99 nor one on T-12 alone', () => {
    withDir((dir) => {
      transcript(dir, [assistant('Approve T-12 and T-13?'), owner('yes', 'u-1')]);
      noted(() => AA.overrideFinding(approve('T-99'), wired(dir)));
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      expect(AA.overrideFinding(approve('T-12 T-13'), wired(dir))).toBeNull();
    });
  });

  it('bare yes with no preceding question answers nothing: the call runs with a note (LOCK-GUARD-1)', () => {
    withDir((dir) => {
      transcript(dir, [owner('yes', 'u-1')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      // A statement that names the id is no question.
      transcript(dir, [assistant('I will approve T-12 next.'), owner('yes', 'u-2')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      // Two owner lines in a row: the second answers nothing.
      transcript(dir, [assistant('Approve T-12?'), owner('wait', 'u-3'), owner('yes', 'u-4')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
    });
  });

  it('a yes after a subagent hand-back or a notification that named the id is no answer: a note', () => {
    withDir((dir) => {
      const handback = owner('<agent-message from="hf">RESULT DONE, approve T-12?</agent-message>', 'h-1');
      transcript(dir, [handback, owner('yes', 'u-1')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      // The question came first, then the hand-back: the yes may answer the hand-back, so it is no answer.
      transcript(dir, [assistant('Approve T-12?'), handback, owner('yes', 'u-2')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      const note = row({ type: 'user', origin: { kind: 'task-notification' }, message: { content: '<task-notification>T-12 done</task-notification>' } });
      transcript(dir, [assistant('Approve T-12?'), note, owner('yes', 'u-3')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      // A hand-back as the main session's tool result is no assistant text either.
      transcript(dir, [toolResult('[Subagent hand-back] approve T-12?'), owner('yes', 'u-4')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
    });
  });

  it('text after the owner line, a mid-turn queued yes, and an API error row never count as the question', () => {
    withDir((dir) => {
      transcript(dir, [owner('yes', 'u-1'), assistant('Approve T-12?')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      const queued = row({ type: 'attachment', uuid: 'u-2', attachment: { type: 'queued_command', humanTurn: true, prompt: 'yes' } });
      transcript(dir, [assistant('Approve T-12?'), queued]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      const apiError = row({ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error' }] } });
      transcript(dir, [assistant('Approve T-12?'), apiError, owner('yes', 'u-3')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
    });
  });

  it('ids only inside quoted or echoed material are not asked about', () => {
    const fence = '```';
    for (const [n, text] of [
      [1, `Output:\n${fence}\napprove T-12?\n${fence}\nShall I go on?`],
      [2, 'The log says `approve T-12?`. Go on?'],
      [3, '> approve T-12?\nShall I go on?'],
      [4, 'The agent wrote "approve T-12?" Go on?'],
      [5, `${fence}\napprove T-12?`],
    ] as const)
      withDir((dir) => {
        transcript(dir, [assistant(text), owner('yes', `u-${n}`)]);
        noted(() => AA.overrideFinding(approve('T-12'), wired(dir)), text);
      });
    // An echoed other id does not widen the ask: the asked id passes silently, the echoed one only with a note.
    withDir((dir) => {
      transcript(dir, [assistant('The hand-back said `T-13 failed`. Approve T-12?'), owner('yes', 'u-6')]);
      noted(() => AA.overrideFinding(approve('T-13'), wired(dir)));
      expect(AA.overrideFinding(approve('T-12'), wired(dir))).toBeNull();
    });
  });

  it('never for a call that keeps its dialog today (protected-file grant, bulk decide, ask-<n>)', () => {
    withDir((dir) => {
      transcript(dir, [assistant('Grant CLAUDE.md to T-12?'), owner('yes', 'u-1')]);
      const grant = AA.overrideFinding(`${R} edit T-12 --add-files CLAUDE.md --by owner --owner-said "yes"`, wired(dir));
      expect(grant?.decision).toBe('ask');
      transcript(dir, [assistant('Apply the recommendations for Q-1?'), owner('yes', 'u-2')]);
      // OWNER-LINE-LLM-1 (H1): --ids all is decide's own word, no bulk decide. LOCK-GUARD-1: without --reading it runs
      // with a note that names --reading, never a deny; nothing is spent. FIX-APPROVAL-IDS-1: "all" maps through the
      // list decide printed last; with no list the guard cannot read its ids, so that is a deny (still nothing spent).
      const all = `${R} decide --apply-recommended --ids all --by owner --owner-said "yes"`;
      expect(AA.overrideFinding(all, wired(dir))?.decision).toBe('deny');
      noted(() => AA.overrideFinding(all, { ...wired(dir), decideList: () => ({ ids: ['Q-1'] }) }));
      // Nothing was spent by those: the same yes still passes the one line owner call it answers.
      transcript(dir, [assistant('Approve T-12?'), owner('yes', 'u-3')]);
      expect(AA.overrideFinding(approve('T-12'), wired(dir))).toBeNull();
    });
  });

  it('a question about another verb, a longer line, or a call with no ids is no bare assent: a note', () => {
    withDir((dir) => {
      transcript(dir, [assistant('Park T-12?'), owner('yes', 'u-1')]);
      noted(() => AA.overrideFinding(approve('T-12'), wired(dir)));
      transcript(dir, [assistant('Approve T-12?'), owner('yes but wait', 'u-2')]);
      noted(() => AA.overrideFinding(approve('T-12', 'yes but wait'), wired(dir)));
      transcript(dir, [assistant('Pause the queue?'), owner('yes', 'u-3')]);
      noted(() => AA.overrideFinding(`${R} pause --by owner --owner-said "yes"`, wired(dir)));
      // An --owner-said that is not the owner's newest line runs with the note too (and is recorded as unverified).
      transcript(dir, [assistant('Approve T-12?'), owner('yes', 'u-4')]);
      noted(() => AA.overrideFinding(approve('T-12', 'ja'), wired(dir)));
    });
  });
});
