// DW-1: a WARNING line at add and edit when done_when checks nothing (a no-op, kickstart.js noOpCommands) or fails
// without saying why (test, [, grep -q, cmp -s, git diff --quiet). A warning, never an error. Pure: no process.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js');

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
});

/** What the warning says of a command, or null without one. One row per rule in doneWhenWarning, not per spelling. */
const NOTHING = 'checks nothing';
const SILENT = 'fails without saying why';
const UNREADABLE = 'could not be read here';
const COMMANDS: Record<string, string[]> = {
  [NOTHING]: [
    'true',
    // The last part decides the exit code: a no-op or a program that only passes text on.
    'npm test || true',
    'npm test; true',
    'npm test | tee log',
    "npm test | awk '{print $1}'",
    'npm test | grep -v noise',
    'npm test | egrep --invert-match x',
    'echo x | grep -v y',
    // Read through a group, a path, .exe, |& and sh -c.
    '{ npm test; true; }',
    'npm test; /bin/true',
    'npm test |& tee.exe log',
    'npm test || sh -c "true"',
    // A pipe is read by its own first command, and a group is one stage.
    'echo start && npm test | grep -v noise',
    '(echo x; npm test && cat a.txt) | grep -v noise',
    // A no-op, or reading the output back, after a masked pipe.
    'npm test | tee log && echo ok',
    'npm test | tee log && cat "./log"',
    // pipefail helps only when a check feeds the pipe, or an earlier command decides.
    'set -o pipefail; npm test | tee log || true',
    'set -o pipefail; npm test; cat log | tail -5',
    'set -o pipefail && cd app && echo x | tee log',
  ],
  [SILENT]: [
    'grep -q "x" src/a.js',
    'test -f dist/a.js',
    '[ -f dist/a.js ]',
    'cmp -s a b',
    'diff -q a b',
    'git diff --quiet',
    'npm run lint && grep --quiet x a.js',
    'LC_ALL=C /usr/bin/grep -q x a.js',
    'sh -c "test -f x"',
    'npm test | grep -qv x', // quiet as well as inverted: its exit code does decide
  ],
  [UNREADABLE]: ['test -f $(ls dist)', 'grep -q "x a.js'],
  none: [
    '',
    'npx vitest run tests/a.test.ts',
    'grep "x" src/a.js',
    'grep -q x a.js || (echo "x missing" && exit 1)',
    'npm test && true',
    'npm test || ! true',
    'sh -c "true" && sh -c "npm test"',
    "npm test | awk '/fail/ { exit 1 }'",
    'git diff --name-only | grep -v docs',
    '(echo x; cat b.txt && cat a.txt) | grep -v noise',
    'npm test | tee log && npm run lint',
    'npm test | tee log && cat dist/out.js',
    'set -o pipefail; npm test | tee log',
    'set -euo pipefail; npm test; cat log | tail -5',
    'set -o pipefail && npm test && cat log | tail -5',
  ],
};

describe('doneWhenWarning', () => {
  it.each(Object.entries(COMMANDS))('done command %s', (says, commands) => {
    for (const cmd of commands) {
      const w = DC.doneWhenWarning('T-1', cmd);
      if (says === 'none') expect(w, cmd).toBeNull();
      else expect(w, cmd).toMatch(new RegExp(`^WARNING T-1: done command ${says} \\(`));
    }
  });

  it('names the quiet part and a form that prints why', () => {
    const w = DC.doneWhenWarning('T-2', 'cat a.js | grep -q x');
    expect(w).toContain('(grep -q x)');
    expect(w).toContain('|| (echo');
  });

  it('a package script whose body is a no-op warns when package.json is given (as a text or through the root)', () => {
    const pkg = JSON.stringify({ scripts: { test: 'echo no tests' } });
    expect(DC.doneWhenWarning('T-1', 'npm test', { packageJson: pkg })).toMatch(/checks nothing \(npm test\)/);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw1-'));
    temps.push(root);
    fs.writeFileSync(path.join(root, 'package.json'), pkg);
    expect(DC.doneWhenWarning('T-1', 'npm test', { root })).toMatch(/checks nothing/);
    // No package.json: no guess.
    expect(DC.doneWhenWarning('T-1', 'npm test', { root: path.join(root, 'missing') })).toBeNull();
  });

  it('is a warning only: doneWhenErrors still accepts these commands', () => {
    expect(DC.doneWhenErrors({ done_when: 'true' })).toEqual([]);
    expect(DC.doneWhenErrors({ done_when: 'grep -q x a.js' })).toEqual([]);
  });
});
