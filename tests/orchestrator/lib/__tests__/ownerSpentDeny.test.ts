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
    // decide does not answer a task grant: no decide pointer, the way out is a new owner line naming T-1 and the file.
    expect(f.reason).not.toMatch(/decide --apply-recommended/);
    expect(f.reason).toMatch(/new line that names T-1 and each protected file/);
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
    expect(f.reason).toMatch(/new line that names Q-8 and each protected file/);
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
    expect(f.reason).toMatch(/new line that names Q-8 and each protected file/);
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
    expect(second.reason).toMatch(/new line that names Q-8, Q-9 and each protected file/);
  });

  it('H4: a decide over questions with no protected grant is unchanged (no grant guard)', () => {
    const o = wiredFr90();
    o.questionOf = () => ({ choices: ['Yes', 'No'] });
    const r = AA.overrideFinding(`${R} decide --apply-recommended --ids "Q-8,Q-9" --by owner --owner-said "As recommend"`, o);
    expect(r?.decision ?? null).not.toBe('ask');
    expect(r?.decision ?? null).not.toBe('deny');
  });

  it('H4: questionGrantFiles reads the literal --ids of decide --apply-recommended, and nothing for a plain decide', () => {
    const qOf = (id: string) => (QUESTIONS as Record<string, unknown>)[id.toUpperCase()] ?? null;
    const P = ['plugin/hooks/**'];
    expect(OC.questionGrantFiles({ name: 'decide', args: ['--apply-recommended', '--ids', 'Q-8,Q-9'] }, P, qOf)).toEqual(['plugin/hooks/hooks.json']);
    expect(OC.questionGrantFiles({ name: 'decide', args: ['--ids', 'Q-8'] }, P, qOf)).toEqual([]);
    expect(OC.questionGrantFiles({ name: 'decide', args: ['--apply-recommended', '--ids', 'Q-8'] }, P, null)).toEqual([]);
  });
});
