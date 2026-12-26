// OWNER-SPENT-DENY-1 (FR-90, owner 17.12 NO-DIALOG-1): an owner call whose owner line already gave its one pass, and
// that would otherwise keep a dialog (a protected grant, a FILE GRANT resolve), is denied with one line that points to a
// call that can still run: one batched `decide --apply-recommended` for question answers, a new owner line for a task
// grant. The spend guard stays: a spent line never passes that call. A spend that could not be recorded says so.
import { describe, it, expect, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js');
const ND = require('../../../../plugin/scripts/orchestrator/lib/noDialog.js');
const OC = require('../../../../plugin/scripts/orchestrator/lib/approval/ownerCall.js');
const SP = require('../../../../plugin/scripts/orchestrator/lib/approval/spend.js');

const R = 'raven' + 'seat';
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = (tag: string) => {
  const d = mkdtempSync(join(tmpdir(), `owner-spent-${tag}-`));
  dirs.push(d);
  return d;
};

const GRANT = (id: string, line: string) =>
  `${R} edit ${id} --add-files plugin/hooks/hooks.json --by owner --owner-said "${line}" --reading "${id}: grant because '${line}'"`;

/** The default setup with a real spend record folder (spendOwnerLineWhy, as ownerAnswerOptions wires it). */
function withFolder() {
  const dir = tempDir('f');
  return (line: { text: string; key: string }, extra: Record<string, unknown> = {}) => ({
    ask: false,
    queueWork: true,
    boardPort: 2000,
    ownerLine: () => line,
    ownerSpend: (key: string) => SP.spendOwnerLineWhy(dir, key),
    ...extra,
  });
}

/** The command quoted in backticks in a deny reason. */
const quoted = (reason: string) => /`([^`]+)`/.exec(reason)?.[1] ?? '';

describe('OWNER-SPENT-DENY-1: a spent owner line on an owner call is a deny with a runnable pointer, never a dialog', () => {
  it('a task grant (the T-id case): first passes, a second on the spent line is denied (not asked) and points to a new owner line', () => {
    const opts = withFolder();
    const line = { text: 'T-1 ja', key: 'uuid:u-1' };
    expect(AA.overrideFinding(GRANT('T-1', line.text), opts(line))).toBeNull();
    const f = AA.overrideFinding(GRANT('T-1', line.text), opts(line));
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
    expect(f.reason).toMatch(/already gave its one pass/);
    // decide does not answer a task grant: no decide pointer, the way out is a short question naming T-1 and the file.
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
    expect(f.reason).toContain('"May T-1 change plugin/hooks/hooks.json?" (a plain yes or "ja" is what passes)');
    // NO-DIALOG-1 passes a deny on unchanged, also with approvals.dialog on: no dialog either way.
    expect(ND.held(f.decision, f.reason, { cfg: { approvals: { dialog: 'on' } }, env: {} }).decision).toBe('deny');
  });

  it('a spent line never passes a second owner call', () => {
    const line = { text: 'T-1 ja', key: 'uuid:u-9' };
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => line, ownerSpend: () => OC.SPENT };
    const f = AA.overrideFinding(GRANT('T-1', line.text), o);
    expect(f?.decision).toBe('deny');
    expect(f.reason).toMatch(/already gave its one pass/);
  });

  it('a new owner message passes again', () => {
    const opts = withFolder();
    const first = { text: 'T-1 ja', key: 'uuid:u-1' };
    expect(AA.overrideFinding(GRANT('T-1', first.text), opts(first))).toBeNull();
    expect(AA.overrideFinding(GRANT('T-1', first.text), opts(first))?.decision).toBe('deny');
    const next = { text: 'T-1 ja igjen', key: 'uuid:u-2' };
    expect(AA.overrideFinding(GRANT('T-1', next.text), opts(next))).toBeNull();
  });

  it('the loser of two parallel calls (the spent record exists: EEXIST) gets the spent deny', () => {
    const dir = tempDir('race');
    const line = { text: 'T-1 ja', key: 'uuid:u-7' };
    // The winner's exclusive create is first, the loser's create meets EEXIST.
    let winner = true;
    const ownerSpend = (key: string) => {
      if (winner) {
        winner = false;
        expect(SP.spendOwnerLineWhy(dir, key)).toBe(true);
      }
      return SP.spendOwnerLineWhy(dir, key);
    };
    const f = AA.overrideFinding(GRANT('T-1', line.text), { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => line, ownerSpend });
    expect(f?.decision).toBe('deny');
    expect(f.reason).toMatch(/already gave its one pass/);
  });

  it('r1 (tests M2): a spend that could not be recorded is a deny that says so (unwritable folder, no ownerSpend, a plain false)', () => {
    const dir = tempDir('blocked');
    const blocked = join(dir, 'blocked');
    writeFileSync(blocked, 'x'); // a file where the data folder should be: mkdir fails
    const line = { text: 'T-1 ja', key: 'uuid:u-4' };
    const base = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => line };
    for (const ownerSpend of [(key: string) => SP.spendOwnerLineWhy(blocked, key), undefined, () => false]) {
      const f = AA.overrideFinding(GRANT('T-1', line.text), { ...base, ownerSpend });
      expect(f?.decision).toBe('deny');
      expect(f.reason).toMatch(/could not be recorded \(/);
      expect(f.reason).toMatch(/ask the owner in chat/i);
      expect(f.reason).not.toMatch(/already gave its one pass/);
    }
    expect(String(SP.spendOwnerLineWhy(blocked, 'k'))).toMatch(/could not be written/);
    expect(SP.spendOwnerLineWhy(null, 'k')).toBe('no data folder is known');
  });

  it('two edit grants in one command stay a mixed line: the one dialog (security r7), not this deny', () => {
    const opts = withFolder();
    const line = { text: 'T-1 ja', key: 'uuid:u-5' };
    expect(AA.overrideFinding(`${GRANT('T-1', line.text)} && ${GRANT('T-1', line.text)}`, opts(line))?.decision).toBe('ask');
  });

  it('approvals.ownerLine ask keeps the dialog the owner chose', () => {
    const line = { text: 'T-1 ja', key: 'uuid:u-3' };
    const o = { ask: false, queueWork: true, boardPort: 2000, ownerLine: () => line, ownerSpend: () => OC.SPENT, ownerLineMode: 'ask' };
    expect(AA.overrideFinding(GRANT('T-1', line.text), o)?.decision).toBe('ask');
  });

  it('the reason: ids of every denied answer call, the line without double quotes, a placeholder for a run-time word', () => {
    const r = OC.ownerLineSpentDeny(
      [
        { call: { name: 'resolve', args: ['Q-2', '--choice', '1'] }, why: OC.SPENT },
        { call: { name: 'resolve', args: ['Q-3', '--choice', '1'] }, why: OC.SPENT },
      ],
      { text: 'As "recommend"' },
    );
    expect(r.decision).toBe('deny');
    expect(quoted(r.reason)).toBe(`${R} decide --apply-recommended --ids "Q-2,Q-3" --by owner --owner-said "As recommend"`);
    expect(r.reason).toMatch(/or wait for a new owner line/);
    const none = OC.ownerLineSpentDeny([{ call: { name: 'resolve', args: ['$X'] }, why: OC.SPENT }], { text: 'ok' });
    expect(none.reason).toContain('--ids "<nr list or ids>"');
  });
});

describe('OWNER-SPENT-DENY-1 r1 (gap M1): the FR-90 shape through the guard', () => {
  const QUESTIONS: Record<string, unknown> = {
    'Q-8': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-1', addFiles: ['plugin/hooks/hooks.json'] } } },
    'Q-9': { choices: ['Add it', 'No'], actions: { 'Add it': { task: 'T-2', addFiles: ['plugin/hooks/hooks.json'] } } },
  };
  const J = (o: object) => JSON.stringify(o);
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

  /** The push guard's own options over a transcript (assistant asks Q-8 and Q-9, the owner says "As recommend"). */
  function wiredFr90() {
    const dir = tempDir('fr90');
    const data = join(dir, 'data');
    mkdirSync(data, { recursive: true });
    const rows = [
      J({ type: 'assistant', timestamp: ago(2), message: { role: 'assistant', content: [{ type: 'text', text: 'Q-8 and Q-9: add plugin/hooks/hooks.json? Recommend: yes for both.' }] } }),
      J({ type: 'user', uuid: 'u-90', timestamp: ago(1), origin: { kind: 'human' }, message: { role: 'user', content: 'As recommend' } }),
    ];
    writeFileSync(join(dir, 'session.jsonl'), `${rows.join('\n')}\n`);
    const o: Record<string, unknown> = { ask: false, queueWork: true, boardPort: 2000, ...AA.ownerAnswerOptions(join(dir, 'session.jsonl'), () => data) };
    o.questionOf = (id: string) => Object.entries(QUESTIONS).find(([k]) => k.toLowerCase() === id.toLowerCase())?.[1] ?? null;
    return o;
  }
  const resolve = (id: string) =>
    `${R} resolve ${id} --choice 1 --by owner --owner-said "As recommend" --reading "${id}: choice 1, adds plugin/hooks/hooks.json, because 'As recommend'"`;
  const decide = (ids: string, reading: string) =>
    `${R} decide --apply-recommended --ids "${ids}" --by owner --owner-said "As recommend" --reading "${reading}"`;

  // HIGH-2138-1 H4 (owner 18.12 "Guard decide like resolve"): a FILE GRANT answer spends the line per ids, resolve and
  // decide alike, so the spent deny points to a new owner line, never to a decide that would be spent as well.
  it('a second resolve of the same FILE GRANT question on the spent line is denied without a dialog and points to a new owner line', () => {
    const o = wiredFr90();
    expect(AA.overrideFinding(resolve('Q-8'), o)).toBeNull();
    const f = AA.overrideFinding(resolve('Q-8'), o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
    expect(f.reason).toMatch(/"May Q-8 change plugin\/hooks\/hooks\.json with choice 1\?"/);
    // The decide over the same question on the same spent line is spent too (one pass per line and ids).
    const again = AA.overrideFinding(decide('Q-8', "Q-8: choice 1, adds plugin/hooks/hooks.json, because 'As recommend'"), o);
    expect(again?.decision).toBe('deny');
    expect(again.rule).toBe('owner-line-one-pass');
  });

  it('r1 (gap M2): two resolves on one spend key inside one command: the second is the same deny, not the old dialog', () => {
    const o = wiredFr90();
    const f = AA.overrideFinding(`${resolve('Q-8')} && ${resolve('Q-8')}`, o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
    expect(f.reason).toMatch(/"May Q-8 change plugin\/hooks\/hooks\.json with choice 1\?"/);
  });

  it('H4: a decide over FILE GRANT questions with no line or reading naming the ids and files is no pass', () => {
    const o = wiredFr90();
    const bare = AA.overrideFinding(`${R} decide --apply-recommended --ids "Q-8,Q-9" --by owner --owner-said "As recommend"`, o);
    expect(bare?.decision).toBe('ask');
    // A reading that names the ids but not the protected file is no pass either.
    expect(AA.overrideFinding(decide('Q-8,Q-9', "Q-8 and Q-9: recommended, because 'As recommend'"), o)?.decision).toBe('ask');
  });

  it('H4: a decide whose reading names the ids and each protected file passes once per line and ids', () => {
    const o = wiredFr90();
    const cmd = decide('Q-8,Q-9', "Q-8 and Q-9: recommended, adds plugin/hooks/hooks.json, because 'As recommend'");
    expect(AA.overrideFinding(cmd, o)).toBeNull();
    const second = AA.overrideFinding(cmd, o);
    expect(second?.decision).toBe('deny');
    expect(second.rule).toBe('owner-line-one-pass');
    expect(second.reason).toMatch(/"May Q-8 and Q-9 change plugin\/hooks\/hooks\.json\?"/);
  });

  it('H4: a decide over questions with no protected grant is unchanged (no grant guard)', () => {
    const o = wiredFr90();
    o.questionOf = () => ({ choices: ['Yes', 'No'] });
    const r = AA.overrideFinding(`${R} decide --apply-recommended --ids "Q-8,Q-9" --by owner --owner-said "As recommend"`, o);
    expect(r?.decision ?? null).not.toBe('ask');
    expect(r?.decision ?? null).not.toBe('deny');
  });

  // OWNER-SPENT-DECIDE-1 (acceptance 1): resolve and decide share one spent-line check, per question id.
  it('a line spent by resolve on Q-8 never answers Q-8 again through a decide that adds a new id', () => {
    const o = wiredFr90();
    expect(AA.overrideFinding(resolve('Q-8'), o)).toBeNull();
    const f = AA.overrideFinding(decide('Q-8,Q-9', "Q-8 and Q-9: recommended, adds plugin/hooks/hooks.json, because 'As recommend'"), o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
    expect(f.reason).toMatch(/"May Q-8 and Q-9 change plugin\/hooks\/hooks\.json\?"/);
  });

  it('a line spent by decide on Q-8 and Q-9 never answers Q-9 again through a second decide', () => {
    const o = wiredFr90();
    expect(AA.overrideFinding(decide('Q-8,Q-9', "Q-8 and Q-9: recommended, adds plugin/hooks/hooks.json, because 'As recommend'"), o)).toBeNull();
    const f = AA.overrideFinding(decide('Q-9', "Q-9: recommended, adds plugin/hooks/hooks.json, because 'As recommend'"), o);
    expect(f?.decision).toBe('deny');
    expect(f.rule).toBe('owner-line-one-pass');
  });

  it('one owner line answers Q-8 and Q-9 through two separate decide calls (once per id)', () => {
    const o = wiredFr90();
    expect(AA.overrideFinding(decide('Q-8', "Q-8: recommended, adds plugin/hooks/hooks.json, because 'As recommend'"), o)).toBeNull();
    expect(AA.overrideFinding(decide('Q-9', "Q-9: recommended, adds plugin/hooks/hooks.json, because 'As recommend'"), o)).toBeNull();
  });

  it('H4W: decide --ids "all" maps through the list decide printed last: a FILE GRANT reading must name the ids and file', () => {
    const o = wiredFr90();
    o.decideList = () => ({ ids: ['Q-8', 'Q-9'] });
    // No new dialog (owner's H4W choice): a word-id grant the reading does not name is a deny that names what to add.
    const bare = AA.overrideFinding(decide('all', "all: recommended, because 'As recommend'"), o);
    expect(bare?.decision).toBe('deny');
    expect(bare.reason).toMatch(/Q-8, Q-9/);
    expect(bare.reason).toMatch(/plugin\/hooks\/hooks\.json/);
    const named = decide('all', "Q-8 and Q-9: recommended, adds plugin/hooks/hooks.json, because 'As recommend'");
    expect(AA.overrideFinding(named, o)).toBeNull();
    // The same ids through a literal list on the same line are spent.
    const again = AA.overrideFinding(decide('Q-9', "Q-9: recommended, adds plugin/hooks/hooks.json, because 'As recommend'"), o);
    expect(again?.decision).toBe('deny');
    expect(again.reason).toMatch(/"May Q-9 change plugin\/hooks\/hooks\.json\?"/);
  });

  it('H4W: answerIds maps all, positions, ranges and "all except", and nothing for explain or without a list', () => {
    const list = () => ({ ids: ['Q-1', 'Q-2', 'Q-3', 'Q-4'] });
    const d = (ids: string) => ({ name: 'decide', args: ['--apply-recommended', '--ids', ids] });
    expect(OC.answerIds(d('all'), list).sort()).toEqual(['q-1', 'q-2', 'q-3', 'q-4']);
    expect(OC.answerIds(d('1-2,4'), list).sort()).toEqual(['q-1', 'q-2', 'q-4']);
    // FIX-APPROVAL-IDS-1 (M9): the ids decide skips are dropped, as cli/decide.mjs pickIds and bulkPlan skip them.
    expect(OC.answerIds(d('all except 2'), list).sort()).toEqual(['q-1', 'q-3', 'q-4']);
    // FIX-APPROVAL-IDS-1 (acceptance 1): a word decide cannot map (out of range, no list) yields no ids: null, fail closed.
    expect(OC.answerIds(d('9'), list)).toBeNull();
    expect(OC.answerIds(d('explain 2'), list)).toEqual([]);
    expect(OC.answerIds(d('all'), null)).toBeNull();
    expect(OC.answerIds({ name: 'decide', args: ['--ids', 'Q-1'] }, list)).toEqual([]);
    expect(OC.answerIds({ name: 'resolve', args: ['Q-1', '--choice', '1'] }, list)).toEqual(['q-1']);
  });

  // FIX-APPROVAL-IDS-1 (review M6, W1): the spent store's witness is a record like the store: a Write or Edit asks.
  it('ownerRecordWriteFinding: a Write or Edit of the spent witness asks; another .witness file stays free', () => {
    const root = tempDir('witness');
    mkdirSync(join(root, '.git'), { recursive: true });
    const data = join(root, 'data');
    mkdirSync(data, { recursive: true });
    const witness = SP.spentWitnessFile(data);
    expect(witness.startsWith(join(root, '.git'))).toBe(true);
    // The Write and Edit tools both give file_path to the same check.
    const f = SP.ownerRecordWriteFinding({ filePath: witness, folderOf: () => data });
    expect(f?.decision).toBe('ask');
    expect(f.reason).toMatch(/witness/);
    expect(SP.ownerRecordWriteFinding({ filePath: join(root, '.git', 'other.witness'), folderOf: () => data })).toBeNull();
    expect(SP.ownerRecordWriteFinding({ filePath: join(root, 'notes.witness'), folderOf: () => data })).toBeNull();
  });

  it('H4W: decideListAt reads the list file in the data folder, null when there is none', () => {
    const dir = tempDir('list');
    expect(OC.decideListAt(() => dir)).toBeNull();
    writeFileSync(join(dir, 'decide-last-list.json'), JSON.stringify({ at: 'x', from: 'decide', ids: ['Q-8', 'Q-9'] }));
    expect(OC.decideListAt(() => dir)).toEqual({ ids: ['Q-8', 'Q-9'] });
    expect(OC.decideListAt(() => { throw new Error('x'); })).toBeNull();
  });

  // OWNER-SPENT-DECIDE-1 (orchestrator 18.12, the owner's one-line answers): a line answers each id asked before it,
  // across several calls, and never a question asked after it.
  it('one line answers A and B through two separate decide calls, and is refused for a later question C', () => {
    const o = wiredFr90();
    const before = ago(3);
    const after = new Date(Date.now() + 1000).toISOString();
    const recs: Record<string, unknown> = {
      'Q-8': { choices: ['Yes', 'No'], added_at: before },
      'Q-9': { choices: ['Yes', 'No'], added_at: before },
      'Q-10': { choices: ['Yes', 'No'], added_at: after },
    };
    o.questionOf = (id: string) => recs[id.toUpperCase()] ?? null;
    expect(AA.overrideFinding(decide('Q-8', "Q-8: recommended, because 'As recommend'"), o)?.decision ?? null).toBeNull();
    expect(AA.overrideFinding(decide('Q-9', "Q-9: recommended, because 'As recommend'"), o)?.decision ?? null).toBeNull();
    const c = AA.overrideFinding(decide('Q-10', "Q-10: recommended, because 'As recommend'"), o);
    expect(c?.decision).toBe('deny');
    expect(c.rule).toBe('owner-line-one-pass');
    expect(c.reason).toMatch(/Q-10 was asked after this owner line/);
    expect(ND.held(c.decision, c.reason, { cfg: { approvals: { dialog: 'on' } }, env: {} }).decision).toBe('deny');
    // The same for a resolve, and for a FILE GRANT question.
    expect(AA.overrideFinding(resolve('Q-10'), o)?.decision).toBe('deny');
    recs['Q-10'] = { ...QUESTIONS['Q-8'] as object, added_at: after };
    expect(AA.overrideFinding(decide('Q-10', "Q-10: recommended, adds plugin/hooks/hooks.json, because 'As recommend'"), o)?.decision).toBe('deny');
  });

  it('lateQuestions: only ids registered after the line, nothing without a time', () => {
    const line = { text: 'ok', key: 'k', at: Date.parse('2026-12-18T10:00:00Z') };
    const qOf = (id: string) => ({ 'Q-1': { added_at: '2026-12-18T09:59:00Z' }, 'Q-2': { added_at: '2026-12-18T10:01:00Z' }, 'Q-3': {} } as Record<string, unknown>)[id.toUpperCase()] ?? null;
    const d = { name: 'decide', args: ['--apply-recommended', '--ids', 'Q-1,Q-2,Q-3'] };
    expect(OC.lateQuestions(d, line, qOf)).toEqual(['Q-2']);
    expect(OC.lateQuestions(d, { text: 'ok', key: 'k' }, qOf)).toEqual([]);
    expect(OC.lateQuestions(d, line, null)).toEqual([]);
  });

  it('H4: questionGrantFiles reads the literal --ids of decide --apply-recommended, and nothing for a plain decide', () => {
    const qOf = (id: string) => (QUESTIONS as Record<string, unknown>)[id.toUpperCase()] ?? null;
    const P = ['plugin/hooks/**'];
    expect(OC.questionGrantFiles({ name: 'decide', args: ['--apply-recommended', '--ids', 'Q-8,Q-9'] }, P, qOf)).toEqual(['plugin/hooks/hooks.json']);
    expect(OC.questionGrantFiles({ name: 'decide', args: ['--ids', 'Q-8'] }, P, qOf)).toEqual([]);
    expect(OC.questionGrantFiles({ name: 'decide', args: ['--apply-recommended', '--ids', 'Q-8'] }, P, null)).toEqual([]);
  });
});

// KS-S58 (review gap#1 L1, L2): the H4W helpers on their own, not only through overrideFinding.
describe('OWNER-SPENT-DECIDE-1: spendKeys, spendAll, keysSpentWhy, wordGrant, wordGrantDeny, ownerLineLateDeny', () => {
  const P = ['plugin/hooks/**'];
  const Q: Record<string, unknown> = {
    'Q-8': { actions: { 'Add it': { addFiles: ['plugin/hooks/hooks.json'] } } },
    'Q-9': { actions: { 'Add it': { addFiles: ['plugin/hooks/hooks.json'] } } },
  };
  const qOf = (id: string) => Q[id.toUpperCase()] ?? null;
  const list = () => ({ ids: ['Q-9', 'Q-8'] });
  /** A decide call marked as a FILE GRANT answer (questionGrantFiles fills ANSWER_IDS). */
  const granted = (ids: string) => {
    const call = { name: 'decide', args: ['--apply-recommended', '--ids', ids] };
    expect(OC.questionGrantFiles(call, P, qOf, list)).toEqual(['plugin/hooks/hooks.json']);
    return call;
  };

  it('spendKeys: one key per answered id (sorted, once each) on the line; the given key otherwise', () => {
    const call = granted('Q-9,Q-8,Q-8');
    expect(OC.spendKeys(call, 'L', 'K')).toEqual(['L\u0000grant\u0000q-8', 'L\u0000grant\u0000q-9']);
    expect(OC.spendKeys(call, '', 'K')).toEqual(['K']);
    expect(OC.spendKeys(null, 'L', 'K')).toEqual(['K']);
    expect(OC.spendKeys({ name: 'decide', args: ['--apply-recommended', '--ids', 'Q-8'] }, 'L', 'K')).toEqual(['K']);
  });

  it('spendAll and keysSpentWhy: a partial multi-id spend (Q-8 spent, Q-9 not) gives no pass and reads as spent', () => {
    const keys = OC.spendKeys(granted('Q-8,Q-9'), 'L', 'K');
    const asked: string[] = [];
    const ownerSpend = (k: string) => {
      asked.push(k);
      return k.endsWith('q-8') ? OC.SPENT : true;
    };
    const spent = new Map();
    expect(OC.spendAll(ownerSpend, keys, spent)).toBe(false);
    // Stops at the first key with no pass: Q-9 is never spent on this call.
    expect(asked).toEqual([keys[0]]);
    expect(OC.keysSpentWhy(spent, new Set(), keys)).toBe(OC.SPENT);
    // Q-8 free, Q-9 spent: Q-8 is spent first, then the call still gives no pass.
    const spent2 = new Map();
    expect(OC.spendAll((k: string) => (k.endsWith('q-9') ? OC.SPENT : true), keys, spent2)).toBe(false);
    expect(spent2.get(keys[0])).toBe(true);
    expect(OC.keysSpentWhy(spent2, new Set(), keys)).toBe(OC.SPENT);
    // All pass: true, and no reason.
    const spent3 = new Map();
    expect(OC.spendAll(() => true, keys, spent3)).toBe(true);
    expect(OC.keysSpentWhy(spent3, new Set(), keys)).toBeNull();
    // A key an earlier call of the same command took is spent, whatever the map says.
    expect(OC.keysSpentWhy(spent3, new Set([keys[1]]), keys)).toBe(OC.SPENT);
    // A record that could not be written keeps its own reason.
    const spent4 = new Map();
    expect(OC.spendAll(() => 'the spend record could not be written (EPERM)', keys, spent4)).toBe(false);
    expect(OC.keysSpentWhy(spent4, new Set(), keys)).toMatch(/could not be written/);
  });

  it('wordGrant: true only for a FILE GRANT decide named by decide words', () => {
    expect(OC.wordGrant(granted('all'))).toBe(true);
    expect(OC.wordGrant(granted('1-2'))).toBe(true);
    expect(OC.wordGrant(granted('Q-8,Q-9'))).toBe(false);
    // Not marked as a FILE GRANT answer: no.
    expect(OC.wordGrant({ name: 'decide', args: ['--apply-recommended', '--ids', 'all'] })).toBe(false);
    expect(OC.wordGrant(null)).toBe(false);
  });

  it('wordGrantDeny: names the mapped ids and files and a runnable literal --ids; a placeholder without ids', () => {
    const r = OC.wordGrantDeny(granted('all'), ['plugin/hooks/hooks.json']);
    expect(r.decision).toBe('deny');
    expect(r.rule).toBe('owner-line-one-pass');
    expect(r.reason).toMatch(/through Q-9, Q-8/);
    expect(r.reason).toContain('--ids "Q-9,Q-8"');
    expect(r.reason).toContain('plugin/hooks/hooks.json');
    expect(OC.wordGrantDeny({ name: 'decide', args: [] }, ['x.json']).reason).toContain('<the ids>');
  });

  it('ownerLineLateDeny: each late id once, a placeholder for none', () => {
    const r = OC.ownerLineLateDeny([{ late: ['Q-3', 'Q-4'] }, { late: ['Q-3'] }]);
    expect(r.decision).toBe('deny');
    expect(r.rule).toBe('owner-line-one-pass');
    expect(r.reason).toMatch(/^OWNER LINE: Q-3, Q-4 was asked after this owner line/);
    expect(OC.ownerLineLateDeny([]).reason).toMatch(/^OWNER LINE: the question was asked/);
    expect(OC.ownerLineLateDeny(null).reason).toMatch(/the question/);
  });
});
