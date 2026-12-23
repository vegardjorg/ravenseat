// =============================================================
// loggedOwnerLine.test.ts: the owner's chat line for an answer that quoted none (cli/owner.mjs loggedOwnerLine), read from
// the push guard's log (lib/approval/spend.js AUTO_SAID_FILE). FIXCAP-ONCE-1, reviewer-security#5:M1.
// Pure reads of a temporary folder, no process. The real guard, resolve and decide together: reviewItemsFlow.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { childOwnerLine, LINE_UNKNOWN, runChild } from '../../../../plugin/scripts/orchestrator/cli/decide.mjs';
import { loggedOwnerLine } from '../../../../plugin/scripts/orchestrator/cli/owner.mjs';

const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js') as {
  fixCap: (o: object, q: object, c: object, x: object) => { allowed: boolean };
  capQuestion: (o: object, cap: object) => object;
};

const AA = require('../../../../plugin/scripts/orchestrator/lib/approvalAsk.js') as { AUTO_SAID_FILE: string };
type Row = { command?: string; ids: string[] };
type Opts = { since?: string | null; typed?: string[]; folder?: string; now?: number };
const logged = loggedOwnerLine as unknown as (match: (r: Row) => boolean, o: Opts) => string | null;

const NOW = Date.parse('2026-12-23T20:00:00.000Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const row = (min: number, said: string, over: object = {}) => JSON.stringify({ at: at(min), command: 'resolve', ids: ['a-1.fixcap0'], key: 'k', said, ...over });
const DAMAGED = '[the log of owner lines is damaged]';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const folderWith = (text: string | null) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'logged-line-'));
  dirs.push(d);
  if (text !== null) fs.writeFileSync(path.join(d, AA.AUTO_SAID_FILE), text);
  return d;
};
const line = (rows: string[] | null, o: Opts = {}) =>
  logged((r) => r.ids.includes('a-1.fixcap0'), { folder: folderWith(rows && `${rows.join('\n')}\n`), typed: ['resolve', 'A-1.fixcap0', '--choice', '1'], now: NOW, ...o });

describe('loggedOwnerLine', () => {
  it('gives the newest recent line logged for the question', () => {
    expect(line([row(3, 'ja'), row(1, 'ja, men bare i kveld'), row(0, 'other', { ids: ['b-1'] })])).toBe('ja, men bare i kveld');
    // A line that looks like a flag is still the line.
    expect(line([row(1, '--only tonight')])).toBe('--only tonight');
  });

  it('gives null when no such line was logged, so a board or terminal answer stays as it was', () => {
    for (const rows of [
      null,
      [row(1, 'ja', { ids: ['b-1'] })],
      [row(11, 'ja')],
      [row(1, 'ja', { at: 'never' })],
      [row(1, 'ja', { owner_said_unverified: true })],
      [row(1, 'ja', { said: undefined })],
      [row(1, 'ja', { ids: undefined })],
      ['null', '7'],
    ])
      expect(line(rows), JSON.stringify(rows)).toBeNull();
    expect(logged(() => true, { folder: folderWith(''), typed: [], now: NOW })).toBeNull();
  });

  it('a line from before the last answer to the question belongs to that answer', () => {
    expect(line([row(3, 'ja, men bare i kveld')], { since: at(2) })).toBeNull();
    expect(line([row(1, 'ja')], { since: at(2) })).toBe('ja');
  });

  it("the call's --reading is stored with the line, as with --owner-said", () => {
    const reading = "A-1.fixcap0: 1 because 'ja'";
    for (const flag of [['--reading', reading], [`--reading=${reading}`]])
      expect(line([row(1, 'ja')], { typed: ['resolve', 'A-1.fixcap0', ...flag, '--by', 'owner'] })).toBe(`ja [read as: ${reading}]`);
  });

  it('a log that cannot be read, or with a damaged last row, gives a text that is no plain yes; an older damaged row is skipped', () => {
    const dir = folderWith(null);
    fs.mkdirSync(path.join(dir, AA.AUTO_SAID_FILE));
    fs.writeFileSync(path.join(dir, AA.AUTO_SAID_FILE, 'x'), 'x');
    // A folder in the log's place: Windows gives it size 0, so only a system that gives it a size reads as damaged.
    expect([DAMAGED, null]).toContain(logged(() => true, { folder: dir, typed: [], now: NOW }));
    expect(line([row(1, 'ja'), '{"at":'])).toBe(DAMAGED);
    expect(line(['{"at":', row(1, 'ja')])).toBe('ja');
  });

  // FIXCAP-APPLY-1. The real commands: reviewItemsFlow.test.ts.
  describe('the line a decide or apply gives its resolve children', () => {
    const FINDING = { key: 'reviewer#1:M1', code: 'M1', status: 'open', mark: 'fix-round', class: 'access-control', text: '[security-design] Lets the guard allow a push.' };
    const task = (n: number) => ({ id: 'A', title: 'Task A', review_items: [FINDING], resumed: Array.from({ length: n }, (_, i) => ({ round: i + 1, reason: 'fix' })) });
    const cap = (n: number, q: object) => DC.fixCap(task(n), q, {}, { route: true });
    /** Allowed in its own round, and in the next one, for choice 1 stored with this line. */
    const rounds = (said: string) => {
      const q = { question: DC.capQuestion(task(0), cap(0, {})), resolved: ['A.fixcap0'], resolutions: { 'A.fixcap0': { time: 't', answer: 'Keep the guard as it is today', by: 'owner', owner_said: said } } };
      return [cap(0, q).allowed, cap(1, q).allowed];
    };
    const given = (command: string, rows: string[] | null, typed: string[] = []) =>
      childOwnerLine(command, { typed: [command, '--by', 'owner', ...typed], folder: folderWith(rows && `${rows.join('\n')}\n`), now: NOW } as object) as string | null;

    it('an apply with no quoted and no logged line, or a damaged log, gives a text that covers its own round only', () => {
      expect(rounds('ja')).toEqual([true, true]);
      for (const rows of [null, [row(1, 'ja', { command: 'decide' })], [row(1, 'ja'), '{"at":']]) {
        const line = given('apply', rows);
        expect([LINE_UNKNOWN, DAMAGED]).toContain(line);
        expect(rounds(String(line)), String(line)).toEqual([true, false]);
      }
    });

    it('a quoted line is given as it is, with its reading, and a logged one to a decide; a decide with none gives none', () => {
      for (const command of ['apply', 'decide']) expect(given(command, null, ['--owner-said', 'ja', '--reading', "A: 1 because 'ja'"])).toBe("ja [read as: A: 1 because 'ja']");
      expect(given('decide', [row(1, 'ja, men bare i kveld', { command: 'decide', ids: [] })])).toBe('ja, men bare i kveld');
      expect(given('decide', null)).toBeNull();
    });

    it('runChild gives it to a resolve as --owner-said, and to no other command', () => {
      const ran: string[][] = [];
      const exec = (_node: string, argv: string[]) => (ran.push(argv.slice(1)), '');
      for (const args of [['resolve', 'A.fixcap0', '--choice', '1'], ['edit', 'A']]) expect(runChild({ id: 'x', args }, { exec, applied: { n: 0, unsure: false }, said: 'ja' } as object)).toBe(true);
      expect(ran).toEqual([['resolve', 'A.fixcap0', '--choice', '1', '--owner-said=ja'], ['edit', 'A']]);
    });
  });

  it('an --owner-said with no text says so', () => {
    for (const typed of [['--owner-said'], ['--owner-said', ''], ['--owner-said=']]) expect(line(null, { typed })).toBe('[--owner-said was empty]');
  });
});
