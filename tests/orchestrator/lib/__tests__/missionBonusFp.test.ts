// =============================================================
// missionBonusFp.test.ts: BONUS-FP-1 (FR-279). `edit --bonus` joins the added text to the end of the mission for its checks.
// On a mission that ends with "Failure paths" the text is not a line of that section, and a real line without a test is
// still named. Pure: no process, no file. The real command is tried in startChecksFlow.test.ts.
// =============================================================
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const MT = require(path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'missionText.js'));

const GOOD = 'Do it.\n\nFailure paths:\n- git exits 1 -> refused (test: a.test.ts)\n- no file -> red (test)';
const BAD = 'Do it.\n\nFailure paths:\n- git exits 1 -> refused (test: a.test.ts)\n- the file is locked -> waits';
const ADDED = 'Also look at the second list.\n\n- and at the third';

/** The task and the text as cli/taskEdit.mjs editCheckWarnings gives them: the added text is saved already. */
const joined = (mission: string, added: string, saved = added.trim()) => {
  const text = `${mission}\n\n${added}`;
  return [{ id: 'T-1', class: 'K', mission: text, bonus: [{ text: 'an older one' }, { text: saved }] }, text];
};
const lines = (mission: string, added: string, saved?: string): string[] => MT.failurePathsCheck(...joined(mission, added, saved)).lines;

describe('text added with edit --bonus and the "Failure paths" section', () => {
  it('a mission that ends with the section gets no FP2 for the added text', () => {
    expect(lines(GOOD, ADDED)).toEqual([]);
    expect(lines(GOOD, `  ${ADDED}\n`)).toEqual([]);
  });

  it('a real line without a test is still named, and only that one', () => {
    const [line, ...rest] = lines(BAD, ADDED);
    expect(rest).toEqual([]);
    expect(line).toContain('"Failure paths" line 2 names no test');
  });

  it("a plugin's text is saved on one line with its name in front, and is known too", () => {
    expect(lines(GOOD, ADDED, '(from hook:machines) Also look at the second list. - and at the third')).toEqual([]);
  });

  it('a mission without the section is as before: FP1, or the section in the added text is read', () => {
    expect(lines('Do it.', ADDED)[0]).toContain('FP1');
    expect(lines('Do it.', 'Failure paths:\n- a -> b (test)')).toEqual([]);
    expect(lines('Do it.', 'Failure paths:\n- a -> b')[0]).toContain('line 1 names no test');
    expect(lines('Do it.\n\n## Failure paths', '- a -> b (test)')).toEqual([]); // it fills the empty section
  });

  it('a mission whose text does not end with a bonus is read whole', () => {
    const task = { id: 'T-1', class: 'K', bonus: [{ text: 'something else' }, null] };
    expect(MT.failurePathsCheck(task, BAD).lines).toHaveLength(1);
    expect(MT.failurePathsCheck({ ...task, bonus: 'no list' }, BAD).lines).toHaveLength(1);
  });
});
