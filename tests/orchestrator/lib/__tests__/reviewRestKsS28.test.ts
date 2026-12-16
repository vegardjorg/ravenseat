// =============================================================
// reviewRestKsS28.test.ts: the deferred review findings KS-S28 fixed, pinned (unit, no process):
//   - wiringItems.js: a WIRE line over MAX_FULL never stores its cut display text as `full` (review WIRE-BATCH-1);
//   - prepushEvidence.js: ROOT_CONFIG names the root files a test run reads, not every file that starts the same way
//     (review KS-S23);
//   - tidy.js: STATE_MIN_AGE_MS is the floor for a finished task's merge-state file, at the boundary (review KS-S20).
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const W = require('../../../../plugin/scripts/orchestrator/lib/wiringItems.js');
const PE = require('../../../../plugin/scripts/orchestrator/lib/prepushEvidence.js');
const T = require('../../../../plugin/scripts/orchestrator/lib/tidy.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = '2026-12-16T10:00:00.000Z';

describe('wiringItems: a WIRE line over MAX_FULL', () => {
  it('keeps the cut display text but stores no full, so an apply reads the report or refuses', () => {
    const over = `after \`a\`: \`${'x'.repeat(W.MAX_FULL + 10)}\``;
    const parsed = W.parseWiring(`WIRE src/a.ts | ${over}\nWIRE src/b.ts | add B`).items;
    expect(parsed[0]).toMatchObject({ file: 'src/a.ts', long: true });
    expect(parsed[0].full).toBeUndefined();
    const { items } = W.mergeItems([], parsed, { now: NOW });
    expect(items[0].text.length).toBe(W.MAX_TEXT);
    expect(items[0]).not.toHaveProperty('full');
    expect(items[0]).not.toHaveProperty('long');
    // A short line still gets its text as full.
    expect(items[1].full).toBe('add B');
  });

  it('a line of exactly MAX_FULL characters is still stored whole', () => {
    const exact = 'y'.repeat(W.MAX_FULL);
    const { items } = W.mergeItems([], W.parseWiring(`WIRE src/a.ts | ${exact}`).items, { now: NOW });
    expect(items[0].full).toBe(exact);
  });
});

describe('prepushEvidence: ROOT_CONFIG', () => {
  it('an untracked root config a test run reads makes the tree dirty', () => {
    for (const f of [
      'package.json',
      'tsconfig.json',
      'tsconfig.build.json',
      'jsconfig.json',
      'vitest.config.mjs',
      'vite.config.ts',
      'eslint.config.js',
      'babel.config.cjs',
      'vitest.workspace.ts',
      '.eslintrc.json',
      '.babelrc',
      '.npmrc',
      '.env',
      '.env.local',
      '.env.test.local',
    ])
      expect(PE.dirtyPaths(`?? ${f}\n`), f).toEqual([f]);
  });

  it('an untracked root file that only starts like one does not', () => {
    for (const f of ['package-notes.md', 'packages.txt', 'vite-run.log', 'eslint-report.json', 'tsconfig-notes.md', 'babel.txt', '.envrc', 'app.config.bak'])
      expect(PE.dirtyPaths(`?? ${f}\n`), f).toEqual([]);
    // A tracked change to any of them still counts.
    expect(PE.dirtyPaths(' M package-notes.md\n')).toEqual(['package-notes.md']);
  });
});

describe('tidy: STATE_MIN_AGE_MS', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('is ten minutes, and a done task\'s merge-state file goes only once it is that old', () => {
    expect(T.STATE_MIN_AGE_MS).toBe(10 * 60 * 1000);
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-s28-tidy-'));
    made.push(data);
    const file = path.join(data, 'merge-state-DONE-1.json');
    fs.writeFileSync(file, '{}\n');
    const mtime = fs.statSync(file).mtimeMs;
    const tasks = [{ id: 'DONE-1', status: 'done' }];
    const at = (now: number) => T.staleStateFiles({ dataFolder: data, tasks, now }).map((x: { name: string }) => x.name);
    expect(at(mtime + T.STATE_MIN_AGE_MS - 1)).toEqual([]);
    expect(at(mtime + T.STATE_MIN_AGE_MS)).toEqual(['merge-state-DONE-1.json']);
  });
});
