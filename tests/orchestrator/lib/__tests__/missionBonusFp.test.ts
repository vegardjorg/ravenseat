/* e2e-ok: one smoke test runs the real `edit --bonus` in a temporary queue; the other tests start no process */
// =============================================================
// missionBonusFp.test.ts: BONUS-FP-1 (FR-279). `edit --bonus` joins the added text to the end of the mission for its checks.
// On a mission that ends with "Failure paths" the text is not a line of that section, and a real line without a test is
// still named.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { copyRepo } from '../../__tests__/fixtures/gitTemplate';
import { cleanEnvNoGit, runNode } from '../../__tests__/helpers/runNode';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const MT = require(path.join(ORCH, 'missionText.js'));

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

describe('the real command', () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bonus-fp-')));
  afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it('edit --bonus names the line without a test and not the added text', () => {
    const repo = path.join(base, 'repo');
    const data = path.join(base, 'data');
    copyRepo(repo);
    fs.mkdirSync(data);
    const task = (id: string, mission: string) => ({ id, title: 'A task', class: 'K', domain: 'test', content_min: 10, status: 'waiting', mission, owned_files: ['README.md'] });
    seedQueue(data, { tasks: [task('G-1', GOOD), task('B-1', BAD)] });
    const config = path.join(data, 'queue.config.json');
    fs.writeFileSync(config, JSON.stringify({ baseBranch: 'main' }));
    const env = cleanEnvNoGit({ QUEUE_FOLDER: data, QUEUE_CONFIG: config, QUEUE_ROOT: repo, QUEUE_GIT: repo });
    const edit = (id: string) => runNode(path.join(ORCH, 'queue.mjs'), ['edit', id, '--bonus', ADDED], { cwd: repo, env });
    const good = edit('G-1');
    expect(good.code, good.out).toBe(0);
    expect(good.out).toContain('G-1 changed: bonus');
    expect(good.out).not.toContain('FP2');
    const bad = edit('B-1');
    expect(bad.code, bad.out).toBe(0);
    expect(bad.out).toContain('"Failure paths" line 2 names no test');
  });
});
