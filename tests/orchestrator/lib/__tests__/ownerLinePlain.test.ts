// OWNER-LINE-PLAIN-1 (owner 22.12): a plain owner yes passes again for reversible queue answers.
// Why: one digest-bound `decide --apply` round was held three times for nine reversible answers, the last time although
// the owner had typed every id. A real question id with a word after the dot (BOARD-KEY-1.read) was read as no id, and
// the hold blamed the owner's line for that and for a quote without the owner's closing remark. Such a quote still does
// not count (fix round 2, the owner's choice), but the hold now says so and prints the whole message to quote. The
// phrasing table below replays the owner's real answers, each with and without --reading.
// Unit level: temp files, the guard's own decision function, no process is started.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const AA = require(`${LIB}/approvalAsk.js`);
const OB = require(`${LIB}/opsBatch.js`);
const OC = require(`${LIB}/approval/ownerCall.js`);
const PG = require(`${LIB}/pushGuard.js`);
const ND = require(`${LIB}/noDialog.js`);
const SL = require(`${LIB}/secretLiterals.js`);

const R = 'raven' + 'seat';
type F = { decision?: string; reason: string; rule?: string } | null;

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'owner-plain-'));
  dirs.push(d);
  return d;
};

/** A reader of the queue's question records with these ids (any case), as ownerAnswerOptions gives the guard. */
const questions = (ids: string[], rec: object = { choices: ['Yes', 'No'] }) => (id: string) =>
  ids.some((k) => k.toLowerCase() === String(id).toLowerCase()) ? rec : null;

/** The default setup (approvals.ask off, the prompts groups on) with the owner's newest chat line. */
const opts = (line: string | null, extra: Record<string, unknown> = {}) => ({
  ask: false,
  queueWork: true,
  boardPort: 2000,
  ownerLine: () => line,
  ownerSpend: () => true,
  questionOf: questions(['BOARD-KEY-1', 'BOARD-KEY-1.read', 'A-1', 'B-2', 'C-1.read', 'D-3']),
  ...extra,
});

/** An answer file with these ids and the digest that binds it. */
function answers(ids: string[]) {
  const file = join(tempDir(), 'answers.json').replace(/\\/g, '/');
  writeFileSync(file, JSON.stringify(ids.map((id) => ({ id, answer: 'recommended' }))));
  return { file, digest: OB.boundEntries(readFileSync(file), undefined).digest as string };
}
const apply = (a: { file: string; digest: string | null }, said: string, reading: string | null = null) =>
  `${R} decide --apply "${a.file}"${a.digest ? ` --digest ${a.digest}` : ''} --by owner --owner-said "${said}"${reading ? ` --reading "${reading}"` : ''}`;

/** The guard's answer and the notes it left. */
function run(command: string, o: object): { f: F; notes: string } {
  AA.takeOwnerLineNotes();
  const f = AA.overrideFinding(command, o) as F;
  return { f, notes: AA.takeOwnerLineNotes().join('\n') };
}
const passed = (f: F) => f === null || f.decision === 'allow';

const NINE = ['INSP-72', 'INSP-73', 'BOARD-KEY-1', 'BOARD-KEY-1.read', 'INSP-75'];
const ANSWER = 'Ja til INSP-72, INSP-73, BOARD-KEY-1 og BOARD-KEY-1.read. Avslå INSP-75.';
const REMARK = '(Obs, dette må fikses. Enkle svar må fungere)';

describe('acceptance 1: a question id is read as the queue writes it', () => {
  it('a digest-bound decide --apply file with BOARD-KEY-1.read passes on an owner line that names every id', () => {
    expect(run(apply(answers(NINE), ANSWER), opts(ANSWER)).f).toBeNull();
  });

  // The questions are injected: the real questionOf over a queue file is covered in ownerLocks.test.ts (r5, tests M1).
  it('the same through the real transcript reader and spend record: the whole message passes, without its remark it is held', () => {
    const dir = tempDir();
    const data = join(dir, 'data');
    mkdirSync(data);
    const row = { type: 'user', uuid: 'u-1', timestamp: new Date(Date.now() - 60_000).toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: `${ANSWER} ${REMARK}` } };
    writeFileSync(join(dir, 'session.jsonl'), `${JSON.stringify(row)}\n`);
    const o = { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data), questionOf: questions(NINE) };
    const part = run(apply(answers(NINE), ANSWER), o).f;
    expect(part?.decision).toBe('deny');
    expect(part!.reason).toContain(`The whole message: "${ANSWER} ${REMARK}"`);
    expect(run(apply(answers(NINE), `${ANSWER} ${REMARK}`), o).f).toBeNull();
  });

  it('a dotted word the queue does not know is still no id: a file name in the file is a hold that names it', () => {
    const { f } = run(apply(answers(['A-1', 'my-file.ts']), 'ja til A-1 og my-file.ts'), opts('ja til A-1 og my-file.ts'));
    expect(f?.decision).toBe('ask');
    expect(f!.reason).toContain('"my-file.ts"');
    expect(AA.callIds({ name: 'approve', args: ['my-file.ts'], knownId: () => false }).ids).toEqual([]);
  });

  it('resolve reads the same id, so a FILE GRANT behind a dotted id is seen as a grant', () => {
    expect(run(`${R} resolve C-1.read --choice 1 --by owner --owner-said "Ja til C-1.read"`, opts('Ja til C-1.read'))).toEqual({ f: null, notes: '' });
    const grant = questions(['C-1.read'], { choices: ['Add', 'No'], actions: { Add: { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } });
    const { f } = run(`${R} resolve C-1.read --choice 1 --by owner --owner-said "Ja"`, opts('Ja', { questionOf: grant }));
    expect(f?.decision).toBe('ask');
    expect(f!.reason).toContain('grants a protected file');
  });
});

// Fix round 1: BOARD-KEY-1.write is not BOARD-KEY-1.read, and neither is BOARD-KEY-1. Only the bare base id names both.
describe('a dotted id the queue knows is one word wherever names are matched', () => {
  const KNOWN = ['X-1', 'X-1.read', 'X-1.write'];
  const o = (line: unknown, rec?: object, extra: object = {}) => opts(line as string, { questionOf: questions(KNOWN, rec), ...extra });
  const resolve = (id: string, line: string) => `${R} resolve ${id} --choice 1 --by owner --owner-said "${line}"`;

  it.each([
    ['a sibling', ['X-1.read'], 'Ja til X-1.write', null, 'X-1.READ'],
    ['the dotted id for its base id', ['X-1'], 'Ja til X-1.read', null, 'X-1'],
    ['a sibling in the reading', ['X-1.read'], 'Ja', 'X-1.write: yes', 'X-1.READ'],
    ['the base id missing from the reading', ['X-1', 'X-1.read'], 'Ja', 'X-1.read: yes', 'X-1'],
  ])('an answer file is held on %s, and the hold names the id that is missing', (_name, ids, line, reading, missing) => {
    const { f } = run(apply(answers(ids), line, reading), o(line));
    expect(f?.decision).toBe('ask');
    expect(f!.reason).toMatch(new RegExp(`names ${missing}: only if .*, add --reading "${missing}: <choice>"`));
  });

  it.each([
    [['X-1.read'], 'Ja til X-1.read.'],
    [['X-1.read', 'X-1.write'], 'Ja til X-1.read og X-1.write'],
    [['X-1.read', 'X-1'], 'Ja til X-1'],
  ])('%j passes on %j', (ids, line) => {
    expect(run(apply(answers(ids), line), o(line)).f).toBeNull();
  });

  it.each(['resolve', 'decide'])('%s: a line on the sibling or the dotted id leaves the note, the id itself and its base do not', (name) => {
    const call = (id: string, line: string) =>
      name === 'resolve' ? resolve(id, line) : `${R} decide --apply-recommended --ids "${id}" --by owner --owner-said "${line}"`;
    const NOTE = 'no owner line of the last 30 minutes names what it acts on';
    for (const [id, line] of [['X-1.read', 'Ja til X-1.write'], ['X-1', 'Ja til X-1.read']]) {
      const { f, notes } = run(call(id, line), o(line));
      expect(passed(f), `${id} on ${line}`).toBe(true);
      expect(notes, `${id} on ${line}`).toContain(NOTE);
    }
    for (const line of ['Ja til X-1.read', 'Ja til X-1']) expect(run(call('X-1.read', line), o(line)).notes, line).toBe('');
  });

  it('a command word before the dotted id is still a command word', () => {
    expect(run(resolve('X-1.read', 'approve X-1.read'), o('approve X-1.read')).notes).toContain('names what it acts on');
  });

  it('a yes to a question about X-1.read answers X-1.read, not X-1', () => {
    const yes = o({ text: 'Yes', key: 'k', asked: 'Take the recommended choice for X-1.read?' });
    expect(run(resolve('X-1.read', 'Yes'), yes).notes).toBe('');
    expect(run(resolve('X-1', 'Yes'), yes).notes).toContain('names what it acts on');
  });

  // Fix round 3: X-1.gone is a sibling the queue no longer holds (archived, or mistyped).
  it('a dotted sibling the queue does not hold names neither the dotted id nor its base id', () => {
    for (const id of ['X-1', 'X-1.read']) {
      const { f } = run(apply(answers([id]), 'Ja til X-1.gone'), o('Ja til X-1.gone'));
      expect(f?.decision, id).toBe('ask');
      expect(f!.reason, id).toMatch(new RegExp(`names ${id.toUpperCase()}: only if .*, add --reading`));
      expect(run(resolve(id, 'Ja til X-1.gone'), o('Ja til X-1.gone')).notes, id).toContain('names what it acts on');
    }
    const asked = (text: string) => o({ text: 'Yes', key: 'k', asked: text });
    expect(run(resolve('X-1', 'Yes'), asked('Take the recommended choice for X-1.gone?')).notes).toContain('names what it acts on');
    // A file named after the task is no other id: the yes still answers X-1.
    expect(run(resolve('X-1', 'Yes'), asked('Take the recommended choice for X-1? See changelog.d/X-1.md.')).notes).toBe('');
  });

  it('a FILE GRANT behind a dotted id is not marked by a line on its sibling', () => {
    const grant = { choices: ['Add', 'No'], actions: { Add: { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } };
    const on = (line: string) => run(resolve('X-1.read', line), o(line, grant)).f;
    expect(on('Ja til X-1.write med plugin/hooks/hooks.json')?.decision).toBe('ask');
    expect(passed(on('Ja til X-1.read med plugin/hooks/hooks.json'))).toBe(true);
  });

  it('a question asked after the line is not named by a sibling, or by a dotted id of its task', () => {
    const at = Date.now() - 60_000;
    const rec = { choices: ['Yes', 'No'], added_at: new Date(at + 30_000).toISOString() };
    const on = (line: string) => run(resolve('X-1.read', line), o({ text: line, key: 'k', at }, rec)).f;
    expect(on('Ja til X-1.write')?.decision).toBe('deny');
    expect(passed(on('Ja til X-1.read'))).toBe(true);
    const call = { name: 'resolve', args: ['Q-9'], knownId: (id: string) => id === 'x-1.read' };
    expect(OC.lateNamed({ text: 'Ja til X-1.read', key: 'k' }, 'q-9', { task: 'X-1' }, call)).toBe(false);
    expect(OC.lateNamed({ text: 'Ja til X-1', key: 'k' }, 'q-9', { task: 'X-1' }, call)).toBe(true);
  });

  it('only a dotted word that could name the call is looked up, so a long line costs no queue read per file name', () => {
    const asked: string[] = [];
    const questionOf = (id: string) => (asked.push(id), questions(KNOWN)(id));
    run(resolve('X-1.read', 'Ja til X-1.read, se board.js og my-file.ts'), opts('Ja til X-1.read, se board.js og my-file.ts', { questionOf }));
    expect(asked).toContain('x-1.read');
    expect(asked.filter((id) => /board|file/.test(id))).toEqual([]);
  });
});

describe('acceptance 2: a plain yes passes with a reading that names every id', () => {
  const reading = NINE.map((id) => `${id}: recommended`).join(', ');

  it('the note prints the id and answer pairs of the file, so a reading that differs from it is seen', () => {
    const file = join(tempDir(), 'answers.json').replace(/\\/g, '/');
    writeFileSync(file, JSON.stringify([{ id: 'A-1', answer: 'No' }, { id: 'B-2', answer: 'recommended' }]));
    const digest = OB.boundEntries(readFileSync(file), undefined).digest as string;
    const { f, notes } = run(apply({ file, digest }, 'Som anbefalt', 'A-1: yes, B-2: yes'), opts('Som anbefalt'));
    expect(f).toBeNull();
    expect(notes).toContain('A-1 = "No"; B-2 = "recommended"');
  });

  it("'Som anbefalt' with a full --reading passes, and the note shows the owner's line and the whole reading", () => {
    const { f, notes } = run(apply(answers(NINE), 'Som anbefalt', reading), opts('Som anbefalt'));
    expect(f).toBeNull();
    expect(notes).toContain('Som anbefalt');
    expect(notes).toContain(reading);
  });

  it('a reading that misses an id is a hold that names only the missing id', () => {
    const { f } = run(apply(answers(['A-1', 'B-2']), 'Som anbefalt', 'A-1: recommended'), opts('Som anbefalt'));
    expect(f?.decision).toBe('ask');
    expect(f!.reason).toMatch(/names B-2: only if .*, add --reading "B-2: <choice>"/);
  });
});

// Fix round 2 (owner 22.12): a part of the message does not count. The hold prints the whole message to run it on.
describe('acceptance 3: only the whole owner message counts, and a part of it is held with the whole text', () => {
  const COND = 'Ja til A-1, men vent til CI er grønn';
  const single = (said: string) => `${R} resolve A-1 --choice 1 --by owner --owner-said "${said}"`;

  /** The hold for a part quote as the hook writes it (approvals.dialog off, the default): never the owner's to answer. */
  const NEXT =
    'Read the whole message. Run the same call again with all of it, word for word, only if it says yes to this call, and follow any condition in it; if it is a no, a question or about something else, do not run it';
  const heldPart = (command: string, line: string, extra: Record<string, unknown> = {}, why = "is only a part of the owner's message") => {
    const { f } = run(command, opts(line, extra));
    const h = ND.held(f?.decision, f?.reason, { cfg: {}, rule: f?.rule, env: {} }) as { decision: string; reason: string };
    expect(h.decision).toBe('deny');
    expect(h.reason).toContain(why);
    expect(h.reason).toContain(NEXT);
    expect(h.reason).not.toMatch(/dialog|ask the owner|Wait for the answer|has answered already/i);
    return h.reason;
  };

  it.each([
    ['the closing remark left out', `${ANSWER} ${REMARK}`, ANSWER],
    ['a condition left out', COND, 'Ja til A-1'],
    ['a "not" left out', 'Du må ikke godkjenne A-1', 'godkjenne A-1'],
    ['a "not" on the line before', 'Ikke disse:\nA-1 og B-2', 'A-1 og B-2'],
    ['a question', 'Skal vi ta A-1 nå!?', 'Skal vi ta A-1'],
    ['one word', 'Ja til A-1 og B-2, resten venter', 'Ja'],
    ['other punctuation', 'Som anbefalt! Takk', 'Som anbefalt.'],
  ])('%s: held with the whole message, and that message then passes', (_name, line, said) => {
    const file = answers(['A-1']);
    const whole = line.replace(/\s+/g, ' ');
    expect(heldPart(apply(file, said, 'A-1: yes'), line)).toContain(`The whole message: "${whole}"`);
    expect(run(apply(file, whole, 'A-1: yes'), opts(line)).f).toBeNull();
  });

  // Fix round 3: the message may be a no, so no hold says to just run again.
  it.each([
    ['a no', 'Ikke merge T-1 med --allow-guard', 'merge T-1 med --allow-guard'],
    ['a question', 'Skal vi merge T-1 med --allow-guard?', 'merge T-1 med --allow-guard'],
    ['one word', 'Ja, men bare B-2. Vent med T-1', 'Ja'],
  ])('a merge override quoted from %s: the hold says to run it only if the whole message is a yes', (_name, line, said) => {
    const reason = heldPart(`${R} merge T-1 --allow-guard --owner-said "${said}" --reading "T-1: merge because '${said}'"`, line);
    expect(reason).toContain(`The whole message: "${line}"`);
  });

  // SHORT-YES-ANY-1 (owner 22.12: case and punctuation never matter): these were held for another run before.
  it.each([
    ['other punctuation', 'Som anbefalt', 'Som anbefalt.'],
    ['other case', 'Ja til A-1', 'ja til a-1'],
    ['a question mark left out', 'Ja til A-1?', 'Ja til A-1'],
    ['other spacing', 'Ja til A-1,B-2', 'Ja  til A-1, B-2'],
    ['a message of several lines', 'Ja til A-1.\n\nTakk!', 'ja til A-1 takk'],
    ['an accent typed in two parts', 'Oui, d’accord, déjà vu', 'oui d accord déjà vu'],
  ])('every word but %s: passes at the first try', (_name, line, said) => {
    const file = answers(['A-1']);
    expect(run(apply(file, said, 'A-1: yes'), opts(line)).f).toBeNull();
    expect(run(single(said), opts(line, { ownerRecord: () => expect.unreachable('recorded as unverified') })).notes).not.toContain("not one of the owner's");
  });

  it.each([
    ['a thumbs down left out', 'A-1 \u{1F44E}', 'A-1'],
    ['a percent sign left out', 'Ja til A-1, 50 %', 'Ja til A-1, 50'],
    ['another word', 'Nei', 'Ja'],
    ['a word cut in two', 'Ja til A-12', 'Ja til A-1 2'],
    ['another vowel sign', 'नहीं', 'नाह'],
  ])('%s is another line, never the same', (_name, line, said) => {
    expect(AA.sameOwnerLine(said, line)).toBe(false);
    expect(run(apply(answers(['A-1']), said, 'A-1: yes'), opts(line)).f?.decision).toMatch(/deny|ask/);
  });

  it.each(['...', '?!', ' " ', ''])('a line with no word in it (%j) equals nothing, itself included, so the call stays held', (line) => {
    expect(AA.sameOwnerLine(line, line)).toBe(false);
    const said = line.replace(/"/g, "'");
    expect(run(apply(answers(['A-1']), said, "A-1: yes because '...'"), opts(line)).f?.decision).toBe('ask');
    const merge = `${R} merge T-1 --allow-guard --owner-said "${said}" --reading "T-1: merge because '${said}'"`;
    expect(run(merge, opts(line)).f?.decision).toBe('deny');
  });

  it.each([
    ['a dollar sign', 'Ja til A-1, maks $5. Takk', 'Ja til A-1, maks $5. Takk'],
    ['a backslash', 'Ja til A-1 i C:\\temp\\x. Takk', 'Ja til A-1 i C:\\temp\\x. Takk'],
    ['a dollar sign and quote marks', 'Ja til "A-1", don\'t use $(cat x). Takk', 'Ja til A-1 , don t use $(cat x). Takk'],
    ['a leading @', '@bot ja til A-1. Takk', '@bot ja til A-1. Takk'],
  ])('a message with %s is printed for single quotes, and passes in them as printed', (_name, line, shown) => {
    const file = answers(['A-1']);
    const reason = heldPart(apply(file, 'Takk', 'A-1: yes'), line);
    expect(reason).toContain(`The whole message (quote it in single quotes, its own quote marks left out, because it holds a $, a \\ or a leading @): '${shown}'`);
    const whole = apply(file, 'SAID', 'A-1: yes').replace('"SAID"', () => `'${shown}'`);
    expect(run(whole, opts(line)).f).toBeNull();
  });

  it('the printed message can be quoted as it stands when the owner used quote marks', () => {
    const line = 'Ja til "A-1" og `B-2`. Takk';
    const reason = heldPart(apply(answers(['A-1', 'B-2']), 'Ja til A-1'), line);
    const whole = /The whole message: "([^"]*)"/.exec(reason)![1];
    expect(run(apply(answers(['A-1', 'B-2']), whole), opts(line)).f).toBeNull();
  });

  it('a part of an older line of the window is held with that older line', () => {
    const now = Date.now();
    const newest = { text: 'Takk', key: 'k2', at: now - 1000, loose: { asked: null, earlier: [{ text: COND, key: 'k1', at: now - 60_000 }] } };
    expect(heldPart(apply(answers(['A-1']), 'Ja til A-1'), newest as never)).toContain(COND);
  });

  it('a long message, or one with a secret-looking value, is not printed: the hold says where to read it', () => {
    const at = Date.parse('2026-12-22T03:15:00Z');
    const long = `Ja til A-1. ${'Mer tekst her. '.repeat(60)}Men vent til CI er grønn`;
    const reason = heldPart(apply(answers(['A-1']), 'Ja til A-1'), { text: long, key: 'k', at } as never, { now: at + 60_000 });
    expect(reason).toContain("read all of it in this session's chat, the owner's message of 03:15 UTC that starts \"Ja til A-1.");
    expect(reason).not.toContain('The whole message: "');
    expect(reason).not.toContain('single quotes');
    expect(heldPart(apply(answers(['A-1']), 'Ja til A-1'), `${long}, maks $5`)).toContain('(quote it in single quotes');
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    const masked = heldPart(apply(answers(['A-1']), 'Ja til A-1'), `Ja til A-1. Token: ${secret}`);
    expect(masked).not.toContain(secret);
    expect(masked).toContain("read all of it in this session's chat");
  });

  it('a project secret with a quote mark in it is redacted as the owner wrote it, before quote marks are changed', () => {
    const dir = tempDir();
    writeFileSync(join(dir, '.env'), 'DB_PASSWORD=fake-ab"cd`ef\n');
    SL.reset({ mainTree: dir, enabled: true });
    try {
      const reason = heldPart(apply(answers(['A-1']), 'Ja til A-1'), 'Ja til A-1. Passord: fake-ab"cd`ef');
      expect(reason).not.toMatch(/fake-ab|cd.ef/);
      expect(reason).toContain("read all of it in this session's chat");
    } finally {
      SL.reset();
    }
  });

  it('approvals.ownerLine ask keeps the question the owner chose, with the whole message in it', () => {
    const { f } = run(apply(answers(['A-1']), 'Ja til A-1'), opts(COND, { ownerLineMode: 'ask' }));
    expect(f?.decision).toBe('ask');
    expect(f!.reason).toContain("its --owner-said is only a part of the owner's message");
    expect(f!.reason).toContain(`a question or a condition). ${NEXT}. The whole message: "${COND}"`);
  });

  it('one reversible answer on a part still runs, as on main: recorded as unverified, and the note prints the whole message', () => {
    const rows: object[] = [];
    const { f, notes } = run(single('Ja til A-1'), opts(COND, { ownerRecord: (e: object) => rows.push(e) }));
    expect(passed(f)).toBe(true);
    expect(rows).toMatchObject([{ said: 'Ja til A-1', owner_said_unverified: true }]);
    expect(notes).toContain(`The whole message: "${COND}"`);
    expect(notes).toContain('if it is a no, a question or about something else, this call should not have run, so undo it and tell the owner');
    expect(notes).not.toMatch(/dialog|ask the owner/i);
  });

  it('the whole message with its condition passes with no note, and the record keeps the condition', () => {
    const rows: object[] = [];
    expect(run(single(COND), opts(COND, { ownerRecord: (e: object) => rows.push(e) }))).toEqual({ f: null, notes: '' });
    expect(rows).toEqual([]); // no unverified row, so the change log keeps the line without that mark
    expect(AA.ownerSaidEntry('owner', COND, { folder: tempDir() })).toEqual({ owner_said: COND });
  });

  it.each([
    ['invented words', 'Ja til A-1', 'Ja til A-1 og B-2'],
    ['two parts put together', 'Ja til A-1. Vent med B-2. Ta D-3', 'Ja til A-1. Ta D-3'],
    ['a number cut short', 'Ja til A-12', 'Ja til A-1'],
    ['a piece of a word', 'Jada, ta A-1', 'Ja'],
    ['nothing', 'Ja til A-1', ''],
    ['the whole message', 'Ja til A-1', ' Ja til A-1 '],
  ])('not called a part: %s', (_why, line, said) => {
    expect(OC.quotesPart(said, line)).toBe(false);
  });

  it('a single word is enough when it is the whole message', () => {
    expect(run(apply(answers(['A-1']), 'Ja', 'A-1: recommended'), opts('Ja')).f).toBeNull();
  });

  it('invented words hold the file even when they name every id', () => {
    const { f } = run(apply(answers(['A-1', 'B-2']), 'Ja til A-1 og B-2', 'A-1: yes, B-2: yes'), opts('Ja til A-1'));
    expect(f?.decision).toBe('ask');
  });
});

describe('acceptance 4: a hold names its real cause and one next step', () => {
  const LINE = 'Ja til A-1 og B-2';
  const why = (command: string, line = LINE, extra: Record<string, unknown> = {}) => {
    const { f } = run(command, opts(line, extra));
    expect(f?.decision).toBe('ask');
    return f!.reason;
  };
  const LACKS_IDS = /names every id|names A-1|names B-2|no owner line of the last 30 minutes names/;

  it.each([
    ['an id it cannot read', () => apply(answers(['A-1', 'x.y']), LINE), /the id "x\.y"/, /new --digest/],
    ['no --digest', () => apply({ ...answers(['A-1', 'B-2']), digest: null }, LINE), /not bound/, /add --digest [0-9a-f]{12}/],
    ['a digest of another file', () => apply({ ...answers(['A-1', 'B-2']), digest: 'a'.repeat(12) }, LINE), /does not match --digest a{12}/, /show the owner the changed answers first, then run it with --digest [0-9a-f]{12}/],
    ['a digest that is no sha256', () => apply({ ...answers(['A-1']), digest: 'nothex' }, LINE), /not a sha256/, /add --digest [0-9a-f]{12}/],
    ['a file that is not there', () => apply({ file: `${tempDir().replace(/\\/g, '/')}/none.json`, digest: 'a'.repeat(12) }, LINE), /cannot be read/, /check the path/],
    ['an empty file', () => apply(answers([]), LINE), /holds no answers/, /write the answers/],
    ['other ids beside the file', () => `${apply(answers(['A-1', 'B-2']), LINE)} --ids D-3`, /other ids/, /alone/],
    ['a quote the owner never wrote', () => apply(answers(['A-1', 'B-2']), 'Ja til alt', 'A-1: yes, B-2: yes'), /--owner-said is not one of the owner's whole chat lines/, /quote the line word for word, all of it/],
    ['a task id of a shape the guard cannot tell from a file name', () => apply(answers(['A-1', 'CLEANUP']), LINE), /the id "CLEANUP", which is no question in the queue, and the guard cannot tell from its shape whether it is a task/, /answer it in a call of its own; then run the file without it/],
    ['bulk with no ids', () => `${R} decide --apply-recommended --by owner --owner-said "${LINE}"`, /cannot read which questions/, /--ids "Q-1,Q-2"/],
  ])('%s', (_name, command, cause, next) => {
    const reason = why(command());
    expect(reason).toMatch(cause);
    expect(reason).toMatch(next);
    expect(reason).not.toMatch(LACKS_IDS);
  });

  // Fix round 3: a `$` in double quotes was held as "no call an owner line can pass" (the word byhand).
  it.each([
    ['an answer file', (said: string) => apply(answers(['A-1', 'B-2']), said, 'A-1: yes, B-2: yes')],
    ['one answer', (said: string) => `${R} resolve A-1 --choice 1 --by owner --owner-said "${said}"`],
    ['a trust-setting call', (said: string) => `${R} surface accept --by owner --owner-said "${said}"`],
    ['a merge override', (said: string) => `${R} merge T-1 --allow-guard --owner-said "${said}"`],
  ])('%s with the whole message in double quotes and a $ in it: the hold names the $ and single quotes', (_name, call) => {
    const line = 'Ja til A-1, B-2, T-1 og surface accept, maks $5';
    const { f } = run(call(line), opts(line));
    expect(passed(f)).toBe(false);
    expect(f!.reason).toContain('its --owner-said holds a $ or a leading @ outside single quotes');
    expect(f!.reason).toMatch(/if the message says yes to this call, run the same call with it in single quotes/i);
    expect(f!.reason).not.toMatch(/their own terminal|not one of the owner's|names A-1|names what it acts on/);
  });

  it('no reading: the hold names the ids and the --reading to add', () => {
    const line = 'Ja, men ikke i dag takk';
    expect(why(apply(answers(['A-1', 'B-2']), line), line)).toMatch(/names A-1, B-2: only if .*, add --reading "A-1: <choice>, B-2: <choice>"/);
  });

  // SHORT-YES-ANY-1: a short line in words the code does not know gets one --reading to copy, and it works as printed.
  it.each(['Ja', 'Som anbefalt.', 'Oui', "D'accord", 'はい'])('a short line (%s) gives one ready --reading, which passes as it stands', (line) => {
    for (const command of [apply(answers(['A-1', 'B-2']), line), `${R} merge T-1 --allow-guard --owner-said "${line}"`]) {
      const { f } = run(command, opts(line));
      expect(f?.decision).toMatch(/deny|ask/);
      expect(f!.reason).toMatch(/says yes to this call \(if it is a no or about something else, do not run it\), run it again with /);
      const flag = /--reading "[^"]*"/.exec(f!.reason)![0];
      expect(flag).toContain(`because '${line}'`);
      expect(passed(run(`${command} ${flag}`, opts(line)).f)).toBe(true);
    }
    const { notes } = run(`${R} resolve A-1 --choice 1 --by owner --owner-said "${line}"`, opts(line));
    expect(notes).toContain(`--reading "A-1: yes to this call because '${line}'" if that line says yes to this call (if it is a no, undo this call)`);
  });

  it('approvals.ownerLine ask: the ready --reading ends its sentence before the text says to ask the owner', () => {
    const { f } = run(`${R} resolve A-1 --choice 1 --by owner --owner-said "Ja"`, opts('Ja', { ownerLineMode: 'ask' }));
    expect(f?.decision).toBe('ask');
    expect(f!.reason).toMatch(/because 'Ja'"\. Else ask the owner in chat: "A-1: go with the recommendation\?"/);
    expect(f!.reason).toContain('if it is a no or about something else, do not run it');
  });

  it('a merge override with no --owner-said gets the ready flags in the text only: it never passes, and an old line gives none', () => {
    const now = Date.now();
    const merge = `${R} merge T-1 --allow-guard`;
    const line = (min: number) => ({ text: 'Ja', key: 'k', at: now - min * 60_000 }) as never;
    const spend = { now, ownerSpend: () => expect.unreachable('spent the line') };
    const { f } = run(merge, opts(line(1), spend));
    expect(f).toMatchObject({ decision: 'deny', rule: 'owner-flag-line' });
    expect(f!.reason).toContain('it has no --owner-said');
    const flags = /--owner-said "Ja" --reading "[^"]*"/.exec(f!.reason)![0];
    expect(passed(run(`${merge} ${flags}`, opts(line(1), { now })).f)).toBe(true);
    for (const old of [line(40), null]) {
      const none = run(merge, opts(old, spend)).f;
      expect(none?.decision).toBe('deny');
      expect(none!.reason).not.toContain('--reading');
      expect(none!.reason).toContain('Ask the owner in chat');
    }
  });

  it.each([
    ['a pick', '1 og 4'],
    ['a question', 'Nå?'],
    ['a sign a shell may change', 'Maks $'],
    ['an English assent, which the code knows', 'Yes'],
    ['a longer line', 'Ja men ikke nå'],
  ])('no ready --reading for %s', (_name, text) => {
    expect(OC.readyReading({ name: 'resolve', args: ['A-1'] }, { text })).toBeNull();
    expect(OC.readyReading({ name: 'resolve', args: ['A-1', '--reading', 'A-1: yes'] }, { text: 'Ja' })).toBeNull();
    expect(OC.readyReading({ name: 'pause', args: [] }, { text: 'Ja' })).toBeNull();
  });

  it('every id is on the line but so is another command word: the hold says that, not that ids are missing', () => {
    const line = 'Yes, add A-1 and B-2';
    const reason = why(apply(answers(['A-1', 'B-2']), line), line);
    expect(reason).toMatch(/another command word/);
    expect(reason).not.toMatch(LACKS_IDS);
    // The reading is the way through.
    expect(run(apply(answers(['A-1', 'B-2']), line, 'A-1: yes, B-2: yes'), opts(line)).f).toBeNull();
  });

  it('a file over a FILE GRANT question: the hold says what is missing, the names or the reading', () => {
    const FILES = { choices: ['Add', 'No'], actions: { Add: { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } };
    const q = { questionOf: questions(['Q-8'], FILES) };
    const both = 'yes Q-8, add plugin/hooks/hooks.json';
    expect(why(apply(answers(['Q-8']), both), both, q)).toMatch(/another command word/);
    expect(why(apply(answers(['Q-8']), 'yes Q-8'), 'yes Q-8', q)).toMatch(/names Q-8 and every file it grants/);
  });

  it('a grant or a trust-setting call with a quote that is not the owner line says so', () => {
    const grant = why(`${R} edit T-1 --add-files plugin/hooks/hooks.json --by owner --owner-said "T-1 ok"`, 'T-1 ja, plugin/hooks/hooks.json');
    expect(grant).toMatch(/--owner-said is not one of the owner's whole chat lines/);
    const trust = why(`${R} surface accept --by owner --owner-said "surface accept ok"`, 'surface accept');
    expect(trust).toMatch(/--owner-said is not one of the owner's whole chat lines/);
  });
});

describe('acceptance 5: what cannot be undone keeps exactly its rules', () => {
  const LINE = 'Ja til T-1 med plugin/hooks/hooks.json, surface accept og merge. Takk for det';
  const PART = 'Ja til T-1 med plugin/hooks/hooks.json, surface accept og merge';
  const FILES = { choices: ['Add', 'No'], actions: { Add: { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } };

  it('the part quote is a real part, and never the same line', () => {
    expect(OC.quotesPart(PART, LINE)).toBe(true);
    expect(AA.sameOwnerLine(PART, LINE)).toBe(false);
    expect(AA.sameOwnerLine(LINE, LINE)).toBe(true);
  });

  it.each([
    ['a protected-file grant', `edit T-1 --add-files plugin/hooks/hooks.json --by owner`, 'T-1: grant plugin/hooks/hooks.json'],
    ['a guard override', `merge T-1 --allow-guard --by owner`, "T-1: merge because 'surface accept'"],
    ['a trust-setting call', `surface accept --by owner`, 'surface accept'],
  ])('%s never passes on a part of the line: held with the whole line, which passes as before', (_name, call, reading) => {
    const part = run(`${R} ${call} --owner-said "${PART}" --reading "${reading}"`, opts(LINE)).f;
    expect(part?.decision).toBe('deny');
    expect(part!.reason).toContain(`The whole message: "${LINE}"`);
    expect(part!.reason).not.toMatch(/dialog|ask the owner/i);
    expect(passed(run(`${R} ${call} --owner-said "${LINE}" --reading "${reading}"`, opts(LINE)).f)).toBe(true);
  });

  it('a FILE GRANT question takes no part quote, whatever approvals.protectedGrantDialog says', () => {
    const line = 'Ja til Q-8 med plugin/hooks/hooks.json. Takk';
    const said = 'Ja til Q-8 med plugin/hooks/hooks.json';
    const call = `${R} resolve Q-8 --choice 1 --by owner --owner-said`;
    const q = { questionOf: questions(['Q-8'], FILES) };
    expect(run(`${call} "${said}"`, opts(line, q)).f?.decision).toBe('deny');
    expect(passed(run(`${call} "${line}"`, opts(line, q)).f)).toBe(true);
    // Setting off: the quote is recorded as unverified as before (the note), never as the owner's line.
    expect(run(`${call} "${said}"`, opts(line, { ...q, protectedGrantDialog: 'off' })).notes).toContain('recorded as unverified');
  });

  it('a push beside an owner answer gets the same question as the push alone', () => {
    const line = 'Ja til A-1 og push';
    const answer = `${R} resolve A-1 --choice 1 --by owner --owner-said "Ja til A-1 og push"`;
    const ctx = { baseBranch: 'main', branch: 'main', mainSession: true, ownerPushQuestion: () => 'Push main?', approvals: opts(line) };
    expect(PG.assess(answer, ctx)).toBeNull();
    const alone = PG.assess('git push origin main', ctx);
    expect(alone?.decision).toBe('ask');
    expect(PG.assess(`${answer} && git push origin main`, ctx)).toEqual(alone);
  });

  it('a push is no owner line call: it stays on the critical list', () => {
    for (const x of ['push', 'protected-file-grant', 'override-flag', 'override-weaken', 'permission-grant']) expect(AA.CRITICAL).toContain(x);
    expect(AA.OWNER_ANSWER_COMMANDS.has('push')).toBe(false);  });
});

// FRICTION-READS-1: the FR-175 call of 22.12, word for word but for the line's text. The owner had said yes to the task
// and its question more than 30 minutes before, in a line that names no file, and was asked again for its three files.
describe('FR-175: an approved task gets its own wiring files without a second owner yes', () => {
  const FILES = ['lib/secretReads.js', 'hook-read-guard.mjs', 'hook-push-guard.mjs'].map((f) => `plugin/scripts/orchestrator/${f}`);
  const YES = 'Ja til BOARD-KEY-1 og BOARD-KEY-1.read';
  const edit = `${R} edit BOARD-KEY-1 --add-files ${FILES.join(',')}`;
  const said = `--by owner --owner-said "${YES}"`;
  const reading = `--reading "BOARD-KEY-1: grant ${FILES.join(', ')}"`;
  /** The guard's options over a real transcript file: the yes 40 minutes ago, and any later owner lines. */
  const wired = (later: string[] = []) => {
    const dir = tempDir();
    const data = join(dir, 'data');
    mkdirSync(data);
    const row = (text: string, i: number, min: number) =>
      JSON.stringify({ type: 'user', uuid: `u-${i}`, timestamp: new Date(Date.now() - min * 60_000).toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: text } });
    writeFileSync(join(dir, 'session.jsonl'), `${[row(YES, 0, 40), ...later.map((t, i) => row(t, i + 1, 1))].join('\n')}\n`);
    return { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data), questionOf: questions(['BOARD-KEY-1.read']) };
  };

  it('the call as it was typed is still held on main: the old line names no file', () => {
    for (const command of [`${edit} --by owner`, `${edit} ${said}`]) {
      const { f } = run(command, wired());
      expect(passed(f), command).toBe(false);
      expect(f!.reason, command).toContain('names BOARD-KEY-1 and every file it grants');
    }
  });

  it('the same old yes passes when --reading names the task and its files', () => {
    expect(passed(run(`${edit} ${said} ${reading}`, wired()).f)).toBe(true);
  });

  it('with no --by owner the guard lets the call through, and the grant rules add two of the three files by themselves', () => {
    expect(run(edit, wired()).f).toBeNull();
    const task = {
      id: 'BOARD-KEY-1', status: 'review', approved_by: 'owner', approved: '2026-12-12T00:00:00.000Z',
      mission: 'Make it a setting board.key, guarded from agent reads as the key file is now.',
      owned_files: ['plugin/scripts/orchestrator/lib/boardKey.js'],
    };
    const protectedPaths = require(`${LIB}/queueConfig.js`).STANDARD.protectedPaths;
    const autoGrant = require(`${LIB}/autoAgreed.js`).grantFor(task, { config: {}, protectedPaths });
    const plan = require(`${LIB}/ownedFilesAdd.js`).addFilesPlan(task, FILES, { protectedPaths, autoGrant });
    expect(plan.add).toEqual(FILES.slice(0, 2));
    // The push guard stays the owner's (grantDecision.js stillAsked): the reading above is its way through.
    expect(plan.refused).toMatchObject([{ path: FILES[2], owner: true }]);
  });
});

// The owner's real phrasings against one digest-bound file. `alone`: the outcome with no --reading; every one passes
// with a reading that names each id and its choice.
describe('regression table: the owner phrasings, with and without --reading', () => {
  const IDS = ['A-1', 'B-2', 'C-1.read', 'D-3'];
  const READING = 'A-1: yes, B-2: yes, C-1.read: yes, D-3: no';
  // `hold`: the --reading the hold gives, word for word. A short line in words the code does not know gets one to copy
  // (SHORT-YES-ANY-1); any other line gets a choice to fill in for each id it does not name.
  it.each([
    ['Som anbefalt', 'held', `--reading "A-1, B-2, C-1.READ, D-3: yes to this call because 'Som anbefalt'"`],
    ['Som anbefalt.', 'held', `--reading "A-1, B-2, C-1.READ, D-3: yes to this call because 'Som anbefalt.'"`],
    ['Ja', 'held', `--reading "A-1, B-2, C-1.READ, D-3: yes to this call because 'Ja'"`],
    ['Ja takk', 'held', `--reading "A-1, B-2, C-1.READ, D-3: yes to this call because 'Ja takk'"`],
    ['Ja til A-1, B-2 og C-1.read. Avslå D-3', 'passes', ''],
    ['1, 2 og 4', 'held', 'add --reading "A-1: <choice>, B-2: <choice>, C-1.READ: <choice>, D-3: <choice>"'],
    ['Yes', 'held', 'add --reading "A-1: <choice>, B-2: <choice>, C-1.READ: <choice>, D-3: <choice>"'],
    // Quoted whole, so the condition stays with the answer; quoted in part it is held (acceptance 3, 'a condition left out').
    ['Ja til A-1, men vent til CI er grønn', 'held', 'add --reading "B-2: <choice>, C-1.READ: <choice>, D-3: <choice>"'],
  ])('%j: with a reading it passes; alone it is %s', (line, alone, hold) => {
    const file = answers(IDS);
    expect(run(apply(file, line, READING), opts(line)).f).toBeNull();
    const { f } = run(apply(file, line), opts(line));
    if (alone === 'passes') expect(f).toBeNull();
    else {
      expect(f?.decision).toBe('ask');
      expect(f!.reason).toContain(hold);
    }
    // One reversible answer is never held, with or without a reading (LOCK-GUARD-1).
    for (const r of ['', ' --reading "A-1: yes"']) expect(passed(run(`${R} resolve A-1 --choice 1 --by owner --owner-said "${line}"${r}`, opts(line)).f)).toBe(true);
  });
});
