// OWNER-NUMBERS-READY-1: an owner line that picks numbers in a few words ("1,3 som anbefalt") gets the same ready
// --reading to copy as a plain short yes. Only the text of the refusal changes: no call passes that was refused before,
// and a line that says no gets no ready step. Unit level: the guard's own decision function, no process is started.
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const AA = require(`${LIB}/approvalAsk.js`);
const OC = require(`${LIB}/approval/ownerCall.js`);
const PG = require(`${LIB}/pushGuard.js`);
const OB = require(`${LIB}/opsBatch.js`);
const ND = require(`${LIB}/noDialog.js`);

const R = 'raven' + 'seat';
const MERGE = `${R} merge T-1 ${'--allow' + '-guard'}`;
type F = { decision?: string; reason: string; rule?: string } | null;

/** The default setup (approvals.ask off, the prompts groups on) with the owner's newest chat line. */
const opts = (line: string, extra: Record<string, unknown> = {}) => ({
  ask: false,
  queueWork: true,
  boardPort: 2000,
  ownerLine: () => line,
  ownerSpend: () => true,
  ...extra,
});
const merge = (line: string, more = '', extra: Record<string, unknown> = {}) =>
  AA.overrideFinding(`${MERGE} --owner-said "${line}"${more}`, opts(line, extra)) as F;
const ready = (text: string) => OC.readyReading({ name: 'merge', args: ['T-1', '--allow' + '-guard'] }, { text });

const PICKS = ['1,3 som anbefalt', 'Som anbefalt på 1,2', '1 og 3 som anbefalt', '1, 2 og 4: ja takk', '1-3 comme conseillé', 'Ja 2.', '1,3 はい', '1,3 👍', '1,3 👍🏽', '1-8 som anbefalt', '1-8 as recommended', 'yes to 1,3', 'Ja till 1 och 3', 'godkjent 2',
  '1,3 - ja takk', '1 - 3 som anbefalt', 'Ja: 2', 'ja 1 - 3', 'ja 1-3, 5 - 7', '1-3 & 5 som anbefalt', '1 & 3 & 5 ja',
  // One for each other language of PICK_WORDS: German, Dutch, Spanish, Portuguese, Italian, Russian, Korean.
  '1,3 wie empfohlen', '1,3 zoals aanbevolen', '1,3 como recomendado', '1,3 sim obrigado', '1,3 come consigliato', '1,3 да', '1,3 네'];
/** Words the reader does not know beside the numbers: any of them may be an exception. */
const UNKNOWN = ['alla utom 2', 'alle undtagen 2', 'inget 2', 'alle minus 2', 'ja foruten 2', 'kaikki paitsi 2', 'yes barring 2', '1,3 som avtalt',
  // A mark between a word and a number can mean minus.
  'alle - 2', 'all - 2', 'alle / 2', 'alle – 2', 'alle − 2', 'alle- 2', '1-8 ja - 2',
  // So can one after a range, or between two numbers that make no range.
  'ja 1-8 - 2', 'ja 1-8 – 2', 'ja 1-8 / 2', 'ja 1 - 8 - 2', '1-8 - 2 ja', 'alle 8 - 2'];
const NOS = ['nei til 1,3', 'Nei 1', '1,3 nei', '1 ja, 2 nei', 'ikke 2', 'vent med 1,3', 'avslå 1 og 3', 'no to 1,3', "don't do 2", 'nein zu 1', 'pas le 2', '1,3 いいえ', '不要 1', '1,3 👎',
  'alle utenom 2', 'alt bortsett fra 2', 'kun 1', 'bare 1', 'glem 2', 'neppe 2', 'avvent 1,3', 'vente med 2', 'only 1', 'all unless 2', 'postpone 2', 'defer 1', 'exclude 2'];
/** Stands in every hold on a known owner line. */
const NO_WARNING = 'if it is a no or about something else, do not run it';
const READY_YES = 'yes to this call because';

describe('OWNER-NUMBERS-READY-1: a numbered owner answer gets a ready next step', () => {
  it.each(PICKS)('merge with a guard override on "%s" is refused with one ready --reading, which works as printed', (line) => {
    const f = merge(line);
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).toContain(`--reading "T-1: yes to this call because '${line}'"`);
    expect(f!.reason).toContain('if it is a no or about something else, do not run it');
    const flag = /--reading "[^"]*"/.exec(f!.reason)![0];
    expect(merge(line, ` ${flag}`)?.decision).toBe('allow');
  });

  it('with no --owner-said the refusal gives both flags and spends nothing', () => {
    const line = '1,3 som anbefalt';
    const now = Date.now();
    const f = AA.overrideFinding(MERGE, opts(line, {
      now,
      ownerLine: () => ({ text: line, key: 'k', at: now - 60_000 }),
      ownerSpend: () => expect.unreachable('spent the line'),
    })) as F;
    expect(f?.decision).toBe('deny');
    expect(f!.reason).toContain(`--owner-said "${line}" --reading "T-1: yes to this call because '${line}'"`);
  });

  it.each(NOS)('a no with numbers ("%s") gets no ready step', (line) => {
    const f = merge(line);
    expect(f?.decision).toBe('deny');
    expect(f!.reason).not.toContain('--reading');
    expect(f!.reason).toContain(`Ask the owner in chat "Merge T-1 with ${'--allow' + '-guard'}?" (a plain yes to it is enough`);
    expect(f!.reason).toContain("If the owner's line is a no to this call, do not run it.");
    expect(ready(line)?.flag ?? '').not.toContain(READY_YES);
  });

  it.each(UNKNOWN)('a word the reader does not know beside the numbers ("%s") gets no ready yes', (line) => {
    const f = merge(line);
    expect(f?.decision).toBe('deny');
    expect(f!.reason).not.toContain(READY_YES);
    expect(f!.reason).not.toContain('its numbers pick');
    expect(ready(line)?.flag ?? '').not.toContain(READY_YES);
  });

  it('a long answer file: the no-dialog cut keeps what to do on a no, with and without a ready yes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-numbers-'));
    try {
      const file = join(dir, 'answers.json').replace(/\\/g, '/');
      const ids = Array.from({ length: 30 }, (_, i) => `LONG-TASK-NAME-${i + 10}`);
      writeFileSync(file, JSON.stringify(ids.map((id) => ({ id, answer: 'recommended' }))));
      const { digest } = OB.boundEntries(readFileSync(file), undefined);
      for (const line of ['1-30 som anbefalt', 'alla utom 2']) {
        const f = AA.overrideFinding(
          `${R} decide --apply "${file}" --digest ${digest} --by owner --owner-said "${line}"`,
          opts(line, { questionOf: () => ({ choices: ['Yes', 'No'] }) }),
        ) as F;
        const shown = ND.heldStep(f!.reason) as string;
        expect(shown.endsWith('...'), line).toBe(true);
        expect(shown, line).toContain(NO_WARNING);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['Nei', 'Nein, danke', 'Vent', '👎'])('a no without numbers ("%s") gets none either', (line) => {
    expect(ready(line).flag).not.toContain(READY_YES);
  });

  it('a numbered line says the call must be one of the picked items; "Ja, nu" keeps the plain ready step', () => {
    expect(merge('1,3 som anbefalt')!.reason).toContain('says yes to this call, which must be one of the items its numbers pick (if it is a no or about something else, do not run it), run it again');
    expect(merge('Ja, nu')!.reason).toContain(`--reading "T-1: yes to this call because 'Ja, nu'"`);
    expect(merge('Ja, nu')!.reason).not.toContain('its numbers pick');
  });

  it.each(['Nei', 'nei til 1,3'])('"%s" on resolve: the note on the call that ran says to undo it on a no, and a hold says not to run it', (line) => {
    const command = `${R} resolve A-1 --choice 1 --by owner --owner-said "${line}"`;
    AA.takeOwnerLineNotes();
    expect(AA.overrideFinding(command, opts(line))?.decision ?? 'none').not.toMatch(/deny|ask/);
    const note = AA.takeOwnerLineNotes().join('\n');
    expect(note).toContain('if it is a no, undo this call');
    expect(note).not.toContain(READY_YES);
    const held = AA.overrideFinding(command, opts(line, { ownerLineMode: 'ask' })) as F;
    expect(held?.decision).toBe('ask');
    expect(held!.reason).toContain(NO_WARNING);
    expect(held!.reason).not.toContain(READY_YES);
  });

  it.each(['Nei', 'nei til 1,3', 'Nei, ikke i dag, vi tar det en annen gang'])('"%s" on decide --apply: the hold says not to run it on a no', (line) => {
    const dir = mkdtempSync(join(tmpdir(), 'owner-numbers-'));
    try {
      const file = join(dir, 'answers.json').replace(/\\/g, '/');
      writeFileSync(file, JSON.stringify(['A-1', 'B-2'].map((id) => ({ id, answer: 'recommended' }))));
      const { digest } = OB.boundEntries(readFileSync(file), undefined);
      const f = AA.overrideFinding(
        `${R} decide --apply "${file}" --digest ${digest} --by owner --owner-said "${line}"`,
        opts(line, { questionOf: () => ({ choices: ['Yes', 'No'] }) }),
      ) as F;
      expect(f?.decision).toBe('ask');
      expect(f!.reason).toContain('add --reading "A-1: <choice>, B-2: <choice>"');
      expect(f!.reason).toContain(NO_WARNING);
      expect(f!.reason).not.toContain(READY_YES);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['a long line', '1,3 som anbefalt, og så tar vi resten i morgen'],
    ['over 40 characters', '1,3 gjennomføringsbestemmelsesansvarlighet'],
    ['numbers alone', '1,3'],
    ['numbers and a joining word alone', '1 og 4'],
    ['a task id', 'T-2 først'],
    ['a time', 'Møte 14:30'],
    ['a version', 'Versjon 2.1 ute'],
    ['a large number', 'Budsjett 500 kroner'],
    ['a question', '1,3 som anbefalt?'],
  ])('%s ("%s") keeps the general text', (_name, line) => {
    const f = merge(line);
    expect(f?.decision).toBe('deny');
    expect(f!.reason).not.toContain('--reading');
  });

  it.each([
    ['Merge T-1 and then start T-2', 'start'],
    ['Merge T-1, add a changelog line', 'add'],
    ['ok merge T-1 now, set T-2 as next', 'set'],
  ])('SCAN-YES-1: "%s" names T-1 beside another command word: the refusal says so, and its --reading works as printed', (line, words) => {
    const f = merge(line);
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).toContain(`the owner's line that names T-1 also holds another command word (${words})`);
    expect(f!.reason).not.toContain('no owner line');
    expect(f!.reason).toContain(NO_WARNING);
    const flag = /--reading "[^"]*"/.exec(f!.reason)![0];
    expect(flag).toBe(`--reading "T-1: merge because '${line}'"`);
    // No finding for a line with "start" (a word that can run text): no hold, but the permission rules decide, not this guard.
    expect(merge(line, ` ${flag}`)?.decision).toBe(words === 'start' ? undefined : 'allow');
  });

  it.each(["Don't merge T-1, park it", "Merge T-1, don't start T-2", 'ok merge T-1 now, set T-2 on hold'])('SCAN-YES-1: "%s" has a no in it: the refusal names the cause, with the form to fill in only', (line) => {
    const { reason } = merge(line)!;
    expect(reason).toContain("the owner's line that names T-1 also holds another command word");
    expect(reason).toContain(`--reading "T-1: merge because '<the owner's words>'"`);
    expect(reason).not.toContain(`because '${line}'`);
  });

  it.each(['Park T-1, merge T-2', 'Merge T-2, block T-1', 'Cancel merge T-1', 'Merge T-1 and later on park T-1', 'Merge T-2 and T-1, then start T-3'])('SCAN-YES-1: "%s" does not order just the merge of T-1: the form to fill in only', (line) => {
    const { reason } = merge(line)!;
    expect(reason).toContain(`--reading "T-1: merge because '<the owner's words>'"`);
    expect(reason).not.toContain(`because '${line}'`);
  });

  it('SCAN-YES-1: the same for ids without a number, which a short line may name', () => {
    const run = (line: string) => AA.overrideFinding(`${MERGE.replace('T-1', 'KEEP-IT')} --owner-said "${line}"`, opts(line)) as F;
    expect(run('Park KEEP-IT')!.reason).toContain(`--reading "KEEP-IT: merge because '<the owner's words>'"`);
    expect(run('Park KEEP-IT')!.reason).not.toContain(READY_YES);
  });

  it('SCAN-YES-1: a line with a question mark gets the form to fill in, and one without the id keeps "no owner line"', () => {
    expect(merge('Merge T-1 and start T-2?')!.reason).toContain(`--reading "T-1: merge because '<the owner's words>'"`);
    expect(merge('Merge T-2 and then start T-3')!.reason).toContain('no owner line of the last 30 minutes names T-1');
  });

  it('SCAN-YES-1: the note on a call that ran, and the hold of a file grant, name the other command word too', () => {
    const line = 'Approve T-1 and park T-2';
    AA.takeOwnerLineNotes();
    AA.overrideFinding(`${R} approve T-1 --by owner --owner-said "${line}"`, opts(line));
    const note = AA.takeOwnerLineNotes().join('\n');
    expect(note).toContain('also holds another command word (park)');
    expect(note).toContain('--reading');
    expect(note).not.toContain('no owner line');
    const both = 'Edit T-1 and park T-2';
    const held = AA.overrideFinding(`${R} edit T-1 --add-files plugin/hooks/hooks.json --by owner --owner-said "${both}"`, opts(both)) as F;
    expect(held?.decision).toBe('ask');
    expect(held!.reason).toContain('also holds another command word (park)');
    expect(held!.reason).toContain('--reading "T-1: yes, files plugin/hooks/hooks.json"');
    expect(held!.reason).not.toContain('no owner line');
  });

  it('a queue agent is refused as an agent, with no ready step, also with the ready --reading on its call', () => {
    // Two of the queue's own types (a user's own subagent is not guarded by default, queueAgentGuard.test.ts).
    for (const agentType of ['track', 'reviewer-security']) {
      const ctx = { baseBranch: 'main', branchPrefix: 'queue/', mainSession: false, agentType, tool: 'Bash', branch: 'queue/T-9' };
      const line = '1,3 som anbefalt';
      const plain = PG.assess(`${MERGE} --owner-said "${line}"`, ctx);
      const withReading = PG.assess(`${MERGE} --owner-said "${line}" --reading "T-1: ${READY_YES} '${line}'"`, ctx);
      for (const f of [plain, withReading]) {
        expect(f?.decision, agentType).toBe('deny');
        expect(f.reason, agentType).toContain('A queue agent never speaks for the owner');
      }
      expect(plain.reason, agentType).not.toContain('--reading');
    }
  });

  it('a trust-setting call never gets the ready step, and never passes on it', () => {
    const line = '1,3 som anbefalt';
    const trust = `${R} surface accept --by owner --owner-said "${line}"`;
    for (const command of [trust, `${trust} --reading "surface accept: yes because '${line}'"`]) {
      const f = AA.overrideFinding(command, opts(line)) as F;
      expect(f?.decision).toBe('ask');
      expect(f!.reason).toContain('never on --reading');
      expect(f!.reason).not.toContain('yes to this call');
    }
  });
});
