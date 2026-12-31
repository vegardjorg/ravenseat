// lib/testRoom.js: how many new test lines a task has room for, and the precheck's verdict on it. The stop and the warning
// at receive are in testWeakening.test.ts, which has the receive setup.
import os from 'node:os';
import { describe, expect, it } from 'vitest';

import { precheckMode } from '../../../../plugin/scripts/orchestrator/cli/gates/precheck.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const TR = require('../../../../plugin/scripts/orchestrator/lib/testRoom.js');

const patch = (file: string, added: string[], removed: string[] = []) =>
  [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,${removed.length} +1,${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join('\n');
const many = (n: number, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${i};`);

describe('testRoom', () => {
  it.each<[string, string[], number, number, number]>([
    ['no code: the floor', [patch('src/a.test.ts', many(30))], 0, 100, 30],
    ['half of the new code, blank lines left out', [patch('src/a.ts', [...many(300), '', '  '])], 0, 150, 0],
    ['each recorded fix round gives 40', [patch('src/a.ts', many(300))], 2, 230, 0],
    ['moved code gives no room', [patch('src/a.ts', many(300)), patch('src/b.ts', [], many(300).map((l) => `  ${l}`))], 0, 100, 0],
    ['fixtures under a test folder count, any file type', [patch('tests/fixtures/a.json', many(7)), patch('pkg/__tests__/b.txt', many(5))], 0, 100, 12],
    ['test data folders outside a test folder count', ['src/__fixtures__/a.ts', '__mocks__/b.ts', 'pkg/testdata/c.go', 'cypress/d.ts', 'src/fixtures/e.ts', 'pkg/mocks/f.go', 'pkg/test-data/g.py'].map((f) => patch(f, many(3))), 0, 100, 21],
    ['a test file in a snapshot folder counts', [patch('src/__snapshots__/a.test.ts', many(6))], 0, 100, 6],
    ['NUL bytes hide no code file, an image is left out', [patch('src/a.test.ts', many(9).map((l) => [...l].join('\0'))), patch('tests/a.png', ['\0x', 'y'])], 0, 100, 9],
    ['a long line counts once per started 120 characters', [patch('src/a.test.ts', ['x'.repeat(120), 'x'.repeat(241)])], 0, 100, 4],
    ['deleted tests give room back', [patch('src/a.test.ts', many(50)), patch('src/b.test.ts', [], many(80))], 0, 100, -30],
    ['lock files, snapshots, docs and data count on neither side', ['tests/x/yarn.lock', 'src/__snapshots__/a.snap', 'src/__snapshots__/b.AMBR','CHANGELOG.md', 'docs/a.md', 'data.json'].map((f) => patch(f, many(400))), 0, 100, 0],
  ])('%s', (_name, diffs, fixRounds, room, use) => {
    expect(TR.fromDiff(diffs.join('\n'), { fixRounds })).toMatchObject({ room, use, over: use > room });
  });

  it('knows its own block from one a red gate opened or took over', () => {
    const own = { code: 'gate-red', from: 't1', note: `${TR.BLOCK_NOTE} (130 lines)` };
    const is = (block: object) => TR.isSizeBlock({ test_room: { block: 't1' } }, { ...own, ...block });
    expect([is({}), is({ from: 't0' }), is({ note: 'quick gates red at receive' })]).toEqual([true, false, false]);
  });

  it('the message fits in 8 lines and names the three largest new cases or files; a deleted title is listed, a moved one is not', () => {
    const block = (name: string, n: number) => [`it('${name}', () => {`, ...many(n, name), '});'];
    const added = [...block('small', 2), ...block('big', 60), ...block('mid', 40), ...block('third', 20)];
    const diff = [patch('src/a.test.ts', added, ["  it('gone', () => {", "it('small', () => {"]), patch('tests/data.json', many(50)), patch('tests/a.png', ['\0'])];
    const r = TR.fromDiff(diff.join('\n'));
    const lines: string[] = TR.message(r, { stop: true });
    expect(lines.length).toBeLessThanOrEqual(8);
    expect(lines.filter((l) => l.startsWith('  - ')).map((l) => /'(\w+)'|data/.exec(l)?.slice().filter(Boolean).pop())).toEqual(['big', 'data', 'mid']);
    expect(r.deleted).toEqual([{ path: 'src/a.test.ts', name: 'gone' }]);
    expect(TR.packageSection(r)).toContain('Not counted, binary test files: `tests/a.png`.');
  });
});

describe('the precheck', () => {
  /** precheckMode on a branch with these new test lines; `task` is what the queue says about the branch. */
  const run = async (room: string, { text = patch('src/a.test.ts', many(130)) as string | null, task = () => ({}) as object | null } = {}) => {
    const out: string[] = [];
    const log = console.log;
    console.log = (l: unknown) => void out.push(String(l));
    const changed = () => ({ base: 'main', files: ['src/a.test.ts'], ownDiff: () => ({ text, fresh: [], branch: 'queue/A' }) });
    const exit = await precheckMode({
      args: [], cwd: os.tmpdir(), K: { root: os.tmpdir(), gates: { precheck: [] }, testWeakening: { room } }, logFile: null, changed,
      readScripts: () => null, readTask: task, runShell: async () => ({ status: 0, out: '' }), writeGateLog: () => null, logRun: () => {}, logCommand: () => {},
    }).finally(() => {
      console.log = log;
    });
    return { exit, out: out.join('\n') };
  };
  const fixed = { resumed: [{ reason: 'fix' }, { reason: 'context' }] };

  it.each<[string, string, Parameters<typeof run>[1], number, RegExp | null]>([
    ['stop: red over the room', 'stop', {}, 1, /TEST SIZE: .*130 .*room for 100/],
    ['warn: one warning, not red', 'warn', {}, 0, /WARN test size: .*130 .*room for 100/],
    ['off: silent', 'off', {}, 0, null],
    ['a fix round in the queue gives 40', 'stop', { task: () => fixed }, 0, null],
    ['a round the stop started gives nothing, the next one 40', 'stop', { task: () => ({ resumed: [{ reason: 'fix' }, { reason: 'fix' }], test_room: { stops: [0] } }) }, 0, null],
    ['a branch with no task: silent', 'stop', { task: () => null }, 0, null],
    ['a diff that cannot be read: said, no stop', 'stop', { text: null }, 0, /test size: not checked/i],
    ['a queue that cannot be read: said, no stop', 'stop', { task: () => { throw new Error('x'); } }, 0, /test size: not checked/i],
  ])('%s', async (_name, room, o, exit, says) => {
    const r = await run(room, o);
    expect(r.exit).toBe(exit);
    if (says) expect(r.out).toMatch(says);
    else expect(r.out).not.toMatch(/test size/i);
    expect(r.out.match(/room for/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
