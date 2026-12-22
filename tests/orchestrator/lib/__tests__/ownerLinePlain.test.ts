// OWNER-LINE-PLAIN-1 (owner 22.12): a plain owner yes passes again for reversible queue answers.
// Why: one digest-bound `decide --apply` round was held three times for nine reversible answers, the last time although
// the owner had typed every id. A real question id with a word after the dot (BOARD-KEY-1.read) was read as no id, a
// quote without the owner's closing remark did not count, and the hold blamed the owner's line for both. The phrasing
// table below replays the owner's real answers, each with and without --reading, so this cannot come back unnoticed.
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
  it('the same through the real transcript reader and spend record, with the closing remark left out', () => {
    const dir = tempDir();
    const data = join(dir, 'data');
    mkdirSync(data);
    const row = { type: 'user', uuid: 'u-1', timestamp: new Date(Date.now() - 60_000).toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: `${ANSWER} ${REMARK}` } };
    writeFileSync(join(dir, 'session.jsonl'), `${JSON.stringify(row)}\n`);
    const o = { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data), questionOf: questions(NINE) };
    expect(run(apply(answers(NINE), ANSWER), o).f).toBeNull();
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
    expect(f!.reason).toContain(`names ${missing}: add --reading "${missing}: <choice>"`);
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
    expect(f!.reason).toMatch(/names B-2: add --reading "B-2: <choice>"/);
  });
});

describe('acceptance 3: a clear part of the owner message counts as that message', () => {
  it('the closing remark left out: passes, and the note prints the left-out part', () => {
    const { f, notes } = run(apply(answers(NINE), ANSWER), opts(`${ANSWER} ${REMARK}`));
    expect(f).toBeNull();
    expect(notes).toContain(REMARK);
  });

  it('a condition the quote left out is in the note, for a single answer too', () => {
    const { f, notes } = run(`${R} resolve A-1 --choice 1 --by owner --owner-said "Ja til A-1"`, opts('Ja til A-1, men vent til CI er grønn'));
    expect(passed(f)).toBe(true);
    expect(notes).toContain('men vent til CI er grønn');
    expect(notes).not.toContain('is not one of the owner');
  });

  it.each([
    ['Ja til A-1. Avslå B-2', 'Ja til A-1. Avslå B-2', ''],
    ['Ja til A-1. Avslå B-2', 'Ja til A-1.', 'Avslå B-2'],
    ['Hei.\nJa til A-1\nTakk', 'Ja til A-1', 'Hei. ... Takk'],
    ['Som anbefalt. Takk', 'Som anbefalt', 'Takk'],
    ['Ja til A-1\nHva med B-2?', 'Ja til A-1', 'Hva med B-2?'],
    ['Ja til A-1. Hva med B-2?', 'Ja til A-1', 'Hva med B-2?'],
    ['Ja til A-1 (hva med B-2?)', 'Ja til A-1', '(hva med B-2?)'],
    ['Hva med B-2?\nJa til A-1', 'Ja til A-1', 'Hva med B-2?'],
  ])('%j quoted as %j leaves out %j', (line, said, left) => {
    expect(OC.ownerLinePart(said, line)).toBe(left);
  });

  it.each([
    ['one common word of a long message', 'Ja til A-1 og B-2, resten venter', 'Ja'],
    ['two very short words', 'Ja takk. Men ikke B-2', 'Ja takk'],
    ['a start inside a sentence (the "ikke" is cut off)', 'Du må ikke godkjenne A-1 og B-2', 'godkjenne A-1 og B-2'],
    ['an id cut short', 'Ja til BOARD-KEY-1.read', 'Ja til BOARD-KEY-1'],
    ['a number cut short', 'Ja til A-12', 'Ja til A-1'],
    ['the owner asking, not answering', 'Skal vi ta A-1 og B-2? Nei, vent', 'Skal vi ta A-1 og B-2'],
    ['a question with a bracket in it', 'Skal vi ta A-1 (og B-2)?', 'Skal vi ta A-1'],
    ['a question over two lines', 'Skal vi ta\nA-1 og B-2?', 'Skal vi ta A-1 og B-2'],
    ['a question mark on its own line', 'Skal vi ta A-1\n?', 'Skal vi ta A-1'],
    ['a question with an abbreviation', 'Skal vi ta A-1, f.eks. nå?', 'Skal vi ta A-1'],
    ['a "not" before an abbreviation', 'Ikke f.eks. godkjenn A-1', 'godkjenn A-1'],
    ['a "not" before a line break', 'Du må ikke\ngodkjenne A-1', 'godkjenne A-1'],
    ['a "not" before a bracket', 'Ikke (godkjenn A-1)', '(godkjenn A-1)'],
    ['invented words', 'Ja til A-1', 'Ja til A-1 og B-2'],
    ['two parts put together', 'Ja til A-1. Vent med B-2. Ta D-3', 'Ja til A-1. Ta D-3'],
    ['nothing', 'Ja til A-1', ''],
  ])('no part: %s', (_why, line, said) => {
    expect(OC.ownerLinePart(said, line)).toBeNull();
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
    ['a quote the owner never wrote', () => apply(answers(['A-1', 'B-2']), 'Ja til alt', 'A-1: yes, B-2: yes'), /--owner-said is neither/, /at least 2 words and 8 characters, from the start of a sentence, and not from a question\): quote the line word for word/],
    ['bulk with no ids', () => `${R} decide --apply-recommended --by owner --owner-said "${LINE}"`, /cannot read which questions/, /--ids "Q-1,Q-2"/],
  ])('%s', (_name, command, cause, next) => {
    const reason = why(command());
    expect(reason).toMatch(cause);
    expect(reason).toMatch(next);
    expect(reason).not.toMatch(LACKS_IDS);
  });

  it('no reading: the hold names the ids and the --reading to add', () => {
    expect(why(apply(answers(['A-1', 'B-2']), 'Ja'), 'Ja')).toMatch(/names A-1, B-2: add --reading "A-1: <choice>, B-2: <choice>"/);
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

  it('the part quote is a real part, and sameOwnerLine itself stays exact', () => {
    expect(OC.ownerLinePart(PART, LINE)).toBe('Takk for det');
    expect(AA.sameOwnerLine(PART, LINE)).toBe(false);
    expect(AA.sameOwnerLine(LINE, LINE)).toBe(true);
  });

  it.each([
    ['a protected-file grant', `edit T-1 --add-files plugin/hooks/hooks.json --by owner`, 'T-1: grant plugin/hooks/hooks.json', 'ask'],
    ['a guard override', `merge T-1 --allow-guard --by owner`, "T-1: merge because 'surface accept'", 'deny'],
    ['a trust-setting call', `surface accept --by owner`, 'surface accept', 'ask'],
  ])('%s never passes on a part of the line, and passes on the whole line as before', (_name, call, reading, held) => {
    for (const protectedGrantDialog of ['on', 'off']) {
      const part = run(`${R} ${call} --owner-said "${PART}" --reading "${reading}"`, opts(LINE, { protectedGrantDialog })).f;
      expect(part?.decision, protectedGrantDialog).toBe(held);
    }
    expect(passed(run(`${R} ${call} --owner-said "${LINE}" --reading "${reading}"`, opts(LINE)).f)).toBe(true);
  });

  it('a FILE GRANT question takes no part quote, whatever approvals.protectedGrantDialog says', () => {
    const line = 'Ja til Q-8 med plugin/hooks/hooks.json. Takk';
    const said = 'Ja til Q-8 med plugin/hooks/hooks.json';
    const call = `${R} resolve Q-8 --choice 1 --by owner --owner-said`;
    const q = { questionOf: questions(['Q-8'], FILES) };
    expect(run(`${call} "${said}"`, opts(line, q)).f?.decision).toBe('ask');
    expect(passed(run(`${call} "${line}"`, opts(line, q)).f)).toBe(true);
    // Setting off: the quote is unverified as before (the note), never the owner's line.
    expect(run(`${call} "${said}"`, opts(line, { ...q, protectedGrantDialog: 'off' })).notes).toContain('is not one of the owner');
  });

  it('a push beside an answer that passes on a part quote gets the same question as the push alone', () => {
    const line = 'Ja til A-1 og push. Takk';
    const answer = `${R} resolve A-1 --choice 1 --by owner --owner-said "Ja til A-1 og push"`;
    const ctx = { baseBranch: 'main', branch: 'main', mainSession: true, ownerPushQuestion: () => 'Push main?', approvals: opts(line) };
    expect(PG.assess(answer, ctx)).toBeNull();
    const alone = PG.assess('git push origin main', ctx);
    expect(alone?.decision).toBe('ask');
    expect(PG.assess(`${answer} && git push origin main`, ctx)).toEqual(alone);
  });

  it('a push is no owner line call: it stays on the critical list and pushGuard.js reads no part quote', () => {
    for (const x of ['push', 'protected-file-grant', 'override-flag', 'override-weaken', 'permission-grant']) expect(AA.CRITICAL).toContain(x);
    expect(AA.OWNER_ANSWER_COMMANDS.has('push')).toBe(false);
    const source = readFileSync(join(__dirname, '../../../../plugin/scripts/orchestrator/lib/pushGuard.js'), 'utf8');
    expect(source).not.toMatch(/ownerLinePart|recordedOwnerAnswer/);
  });
});

// The owner's real phrasings against one digest-bound file. `alone`: the outcome with no --reading; every one passes
// with a reading that names each id and its choice.
describe('regression table: the owner phrasings, with and without --reading', () => {
  const IDS = ['A-1', 'B-2', 'C-1.read', 'D-3'];
  const READING = 'A-1: yes, B-2: yes, C-1.read: yes, D-3: no';
  it.each([
    ['Som anbefalt', 'held'],
    ['Som anbefalt.', 'held'],
    ['Ja', 'held'],
    ['Ja takk', 'held'],
    ['Ja til A-1, B-2 og C-1.read. Avslå D-3', 'passes'],
    ['1, 2 og 4', 'held'],
    ['Yes', 'held'],
  ])('%j: with a reading it passes; alone it is %s', (line, alone) => {
    const file = answers(IDS);
    expect(run(apply(file, line, READING), opts(line)).f).toBeNull();
    const { f } = run(apply(file, line), opts(line));
    if (alone === 'passes') expect(f).toBeNull();
    else {
      expect(f?.decision).toBe('ask');
      expect(f!.reason).toContain('add --reading "A-1: <choice>, B-2: <choice>, C-1.READ: <choice>, D-3: <choice>"');
    }
    // One reversible answer is never held, with or without a reading (LOCK-GUARD-1).
    for (const r of ['', ' --reading "A-1: yes"']) expect(passed(run(`${R} resolve A-1 --choice 1 --by owner --owner-said "${line}"${r}`, opts(line)).f)).toBe(true);
  });
});
