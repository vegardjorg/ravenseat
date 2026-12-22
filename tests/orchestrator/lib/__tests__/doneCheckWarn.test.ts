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

describe('doneWhenWarning', () => {
  it('a no-op done command warns and names the command', () => {
    for (const cmd of ['true', 'echo ok', 'exit 0', 'true && echo done']) {
      const w = DC.doneWhenWarning('T-1', cmd);
      expect(w, cmd).toMatch(/^WARNING T-1: done command checks nothing \(/);
      expect(w).toContain(cmd);
    }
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

  it('a silent check warns, names the part and suggests a form that prints why', () => {
    for (const [cmd, part] of [
      ['grep -q "x" src/a.js', 'grep -q "x" src/a.js'],
      ['grep -Eq foo a.txt', 'grep -Eq foo a.txt'],
      ['test -f dist/a.js', 'test -f dist/a.js'],
      ['[ -f dist/a.js ]', '[ -f dist/a.js ]'],
      ['cmp -s a b', 'cmp -s a b'],
      ['git diff --quiet', 'git diff --quiet'],
      ['npm run lint && grep --quiet x a.js', 'grep --quiet x a.js'],
      ['cat a.js | grep -q x', 'grep -q x'],
    ]) {
      const w = DC.doneWhenWarning('T-2', cmd);
      expect(w, cmd).toMatch(/^WARNING T-2: done command fails without saying why \(/);
      expect(w).toContain(`(${part})`);
      expect(w).toContain('|| (echo');
    }
  });

  it('a normal test command, or a quiet check that prints its own reason, does not warn', () => {
    for (const cmd of [
      'npx vitest run tests/a.test.ts',
      'npm test -- src/x.test.ts',
      'grep "x" src/a.js',
      'grep -e quux src/a.js',
      'grep -q x a.js || (echo "x missing in a.js" && exit 1)',
      'node scripts/check.mjs',
      'npm test',
    ])
      expect(DC.doneWhenWarning('T-3', cmd), cmd).toBeNull();
    expect(DC.doneWhenWarning('T-3', null)).toBeNull();
    expect(DC.doneWhenWarning('T-3', '')).toBeNull();
  });

  // Fix round 1, L1: the exit code comes from the last part; a no-op or a pass-through there masks the real check.
  it('a trailing no-op or pass-through that decides the exit code warns as checking nothing', () => {
    for (const cmd of ['npm test || true', 'npm test; true', 'npm test | tee log', 'npx vitest run a.test.ts || exit 0', 'npm test 2>&1 | cat', 'npm test; echo done && true']) {
      expect(DC.doneWhenWarning('T-4', cmd), cmd).toMatch(/^WARNING T-4: done command checks nothing \(/);
    }
    // The check still decides: no warning.
    for (const cmd of ['npm test && true', 'echo start; npm test', 'grep -q x a.js || (echo "x missing" && exit 1)', 'npm test || (echo failed; exit 1)'])
      expect(DC.doneWhenWarning('T-4', cmd), cmd).toBeNull();
  });

  // Fix round 1, L2: env prefixes, paths, grouping and sh -c are read through; an unreadable part warns (fail closed).
  it('reads env prefixes, a program path, grouping and sh -c; warns on a part it cannot read', () => {
    for (const cmd of ['/usr/bin/grep -q x a.js', 'LC_ALL=C grep -q x a.js', '( test -f x )', 'sh -c "test -f x"', "bash -c 'grep -q x a.js'", 'diff -q a b', '{ cmp -s a b; }'])
      expect(DC.doneWhenWarning('T-5', cmd), cmd).toMatch(/^WARNING T-5: done command fails without saying why \(/);
    for (const cmd of ['test -f $(ls dist)', 'eval "$CHECK"', 'grep -q "x a.js'])
      expect(DC.doneWhenWarning('T-5', cmd), cmd).toMatch(/^WARNING T-5: done command could not be read here \(/);
    for (const cmd of ['LC_ALL=C npx vitest run a.test.ts', 'sh -c "npm test"', 'diff a b'])
      expect(DC.doneWhenWarning('T-5', cmd), cmd).toBeNull();
  });

  // Review rest of EX-S3: the part that decides the exit code is read like the quiet forms (grouping, a program path,
  // .exe, env, sh -c), and more programs that only pass text on count.
  it('a no-op or a pass-through that decides is seen through grouping, a path, .exe, |& and sh -c', () => {
    for (const cmd of [
      '(npm test || true)', '{ npm test; true; }', 'npm test || (true)', 'npm test; /bin/true', 'npm test || CI=1 true',
      'sh -c "npm test || true"', "bash -c 'npm test; exit 0'", 'npm test || sh -c "true"',
      'npm test | tee.exe log', 'npm test |& tee log', 'sh -c "npm test | tee log"', 'npm test | (cat)',
      'npm test | sed s/a/b/', 'npm test | tr a b', 'npm test | cut -c1-80', "npm test | awk '{print $1}'", 'npm test | grep -v noise', 'npm test 2>&1 | grep -iv noise',
    ])
      expect(DC.doneWhenWarning('T-6', cmd), cmd).toMatch(/^WARNING T-6: done command checks nothing \(/);
    // The last part is a check of its own, or fails by itself: no "checks nothing".
    for (const cmd of [
      'npm test || ! true', '(npm test)', 'sh -c "npm test"', 'sh -c "true" && sh -c "npm test"', 'npm test |& grep passed',
      "npm test | awk '/fail/ { exit 1 }'", 'git diff --name-only | grep -v docs', 'cat a.txt | grep -v x', 'grep -v x a.txt', 'git ls-files | xargs npx eslint',
    ])
      expect(DC.doneWhenWarning('T-6', cmd), cmd).toBeNull();
    for (const cmd of ['grep.exe -q x a.js', 'npm test |& grep -q x'])
      expect(DC.doneWhenWarning('T-6', cmd), cmd).toMatch(/fails without saying why/);
  });

  // Review rest of EX-S20: every command that only gives text, and every way to write an inverted grep.
  it('grep -v is the check itself after a command that gives text, and a filter after any other', () => {
    for (const first of ['cat a.txt', 'git status', 'ls dist', 'find dist', 'printf x', 'head -5 a.txt', 'tail -5 a.txt'])
      expect(DC.doneWhenWarning('T-7', `${first} | grep -v x`), first).toBeNull();
    for (const last of ['egrep -v x', 'fgrep -v x', 'grep --invert-match x'])
      expect(DC.doneWhenWarning('T-7', `npm test | ${last}`), last).toMatch(/^WARNING T-7: done command checks nothing \(/);
    // Fixed text is no check at all, whatever reads it.
    expect(DC.doneWhenWarning('T-7', 'echo x | grep -v y')).toMatch(/checks nothing/);
    // Quiet as well as inverted: its exit code does decide, so only the missing reason is warned about.
    expect(DC.doneWhenWarning('T-7', 'npm test | grep -qv x')).toMatch(/fails without saying why \(grep -qv x\)/);
  });

  it('reads a pipe in an && chain by its own first command, not by the first word of the chain', () => {
    for (const cmd of ['echo start && npm test | grep -v noise', '(echo start && npm test) | grep -v noise', '(npm test && echo ok) | grep -v noise', 'echo start && npm test | sed s/a/b/'])
      expect(DC.doneWhenWarning('T-8', cmd), cmd).toMatch(/^WARNING T-8: done command checks nothing \(/);
    // The text command feeds the grep, or a check outside the pipe decides.
    for (const cmd of ['cd app && git diff --name-only | grep -v docs', 'npm test | tee log && npm run lint', 'cat a.txt && npm test'])
      expect(DC.doneWhenWarning('T-8', cmd), cmd).toBeNull();
  });

  it('with pipefail the check before a pass-through decides; a no-op after || still masks it', () => {
    for (const cmd of ['set -euo pipefail; npm test | tee log', 'set -o pipefail && npm test | grep -v noise'])
      expect(DC.doneWhenWarning('T-9', cmd), cmd).toBeNull();
    // A `;` inside the quotes is not read here, and the line says so: never "green whatever the code does".
    expect(DC.doneWhenWarning('T-9', 'bash -c "set -o pipefail; npm test | tee log"')).toMatch(/could not be read here/);
    for (const cmd of ['set -o pipefail; npm test | tee log || true', 'set -o pipefail; npm test; true'])
      expect(DC.doneWhenWarning('T-9', cmd), cmd).toMatch(/^WARNING T-9: done command checks nothing \(/);
  });

  // Review rest of EX-S22.
  it('a masked pipe followed by && and a no-op is still masked', () => {
    for (const cmd of ['npm test | tee log && echo ok', 'npm test | tee log && true && echo ok', 'npm test | grep -v noise && exit 0'])
      expect(DC.doneWhenWarning('T-10', cmd), cmd).toMatch(/^WARNING T-10: done command checks nothing \(/);
    for (const cmd of ['npm test && echo ok', 'cd app && echo ok', 'set -o pipefail && npm test | tee log && echo ok', 'npm test | tee log && npm run lint && echo ok'])
      expect(DC.doneWhenWarning('T-10', cmd), cmd).toBeNull();
  });

  it('pipefail helps only when a check feeds the pipe, or an earlier command decides', () => {
    for (const cmd of ['set -o pipefail; npm test; cat log | tail -5', 'set -o pipefail; true | tee log'])
      expect(DC.doneWhenWarning('T-11', cmd), cmd).toMatch(/^WARNING T-11: done command checks nothing \(/);
    for (const cmd of [
      'set -euo pipefail; npm test; cat log | tail -5', 'set -o pipefail && npm test && cat log | tail -5', 'set -o pipefail; cat in.txt | node check.js | tee log',
    ])
      expect(DC.doneWhenWarning('T-11', cmd), cmd).toBeNull();
  });

  // Review rest of KS-S74: a harmless command around `&&` hid a masked pipe.
  it('a masked pipe followed by && and a command that only reads its output back is still masked', () => {
    for (const cmd of ['npm test | tee log && cat log', 'npm test | tee log && tail -n 5 log', 'npm test | tee log && cat log && echo ok', 'sh -c "npm test | tee log && cat log"'])
      expect(DC.doneWhenWarning('T-13', cmd), cmd).toMatch(/^WARNING T-13: done command checks nothing \(/);
    for (const cmd of ['npm test | tee log && cat ./log', 'npm test | tee log && cat "log"', "npm test | tee './log' && cat log", 'npm test | tee log && cat < log', 'npm test | tee log && cat log 2>&1'])
      expect(DC.doneWhenWarning('T-13', cmd), cmd).toMatch(/^WARNING T-13: done command checks nothing \(/);
    // The command after `&&`, or the one before it, does check something.
    for (const cmd of ['npm test && cat log', 'npm test > log && cat log', 'npm test | tee log && cat dist/out.js', 'npm test | tee log && cat ./dist/log', 'npm test | tee log && git diff --exit-code', 'npm test | tee log && npm run lint && cat log'])
      expect(DC.doneWhenWarning('T-13', cmd), cmd).toBeNull();
  });

  it('pipefail: set, cd, cat or a no-op before the pipe is no earlier check', () => {
    for (const cmd of ['set -o pipefail && true | tee log', 'set -o pipefail && cd app && echo x | tee log', 'set -o pipefail && true && cat log | tail -5', 'set -euo pipefail; true | tee log'])
      expect(DC.doneWhenWarning('T-14', cmd), cmd).toMatch(/^WARNING T-14: done command checks nothing \(/);
    for (const cmd of ['set -o pipefail && cd app && npm test | tee log', 'set -o pipefail && git diff --exit-code && cat log | tail -5', 'set -euo pipefail; cd app; npm test; cat log | tail -5'])
      expect(DC.doneWhenWarning('T-14', cmd), cmd).toBeNull();
  });

  it('a group opened before a `;` is one pipe stage: every command in it feeds the pipe', () => {
    expect(DC.doneWhenWarning('T-12', '(echo x; npm test && cat a.txt) | grep -v noise')).toMatch(/^WARNING T-12: done command checks nothing \(/);
    expect(DC.doneWhenWarning('T-12', '(echo x; cat b.txt && cat a.txt) | grep -v noise')).toBeNull();
  });

  it('is a warning only: doneWhenErrors still accepts these commands', () => {
    expect(DC.doneWhenErrors({ done_when: 'true' })).toEqual([]);
    expect(DC.doneWhenErrors({ done_when: 'grep -q x a.js' })).toEqual([]);
  });
});
