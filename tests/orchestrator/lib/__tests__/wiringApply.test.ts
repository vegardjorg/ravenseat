// =============================================================
// wiringApply.test.ts: exact-text WIRE lines made on a file (lib/wiringApply.js, WIRE-MAIN-1): applied, anchor missing,
// anchor twice, the forms that are and are not exact text, the full text from the report, and the merge guard's lines.
// The real command is in __tests__/wiringApplyFlow.test.ts.
// =============================================================
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');
/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const WI = require('../../../../plugin/scripts/orchestrator/lib/wiringItems.js');

/** The items receive records from a report. */
const itemsOf = (report: string) => WI.mergeItems([], WI.parseWiring(report).items, { now: 'x' }).items;

describe('parseEdit', () => {
  it('reads after, before and replace, with prose around the spans', () => {
    expect(WA.parseEdit('after `import x` add `import A`')).toEqual({ kind: 'after', anchor: 'import x', line: 'import A' });
    expect(WA.parseEdit('in the loop, before `return r;` in the add loop: `check(r);`')).toEqual({ kind: 'before', anchor: 'return r;', line: 'check(r);' });
    expect(WA.parseEdit("in `SC.warningLines(` options: replace `{ a, skip:` with `{ a, b, skip:`")).toEqual({
      kind: 'replace',
      anchor: '{ a, skip:',
      line: '{ a, b, skip:',
    });
  });
  it('reads a double-backtick span with a backtick inside', () => {
    expect(WA.parseEdit('after `const a = 1;`: `` const s = `x${a}`; ``')).toEqual({ kind: 'after', anchor: 'const a = 1;', line: 'const s = `x${a}`;' });
  });
  it('refuses prose and two edits in one line', () => {
    expect(WA.parseEdit('under "## Unreleased", in "### Added": `- a line`').error).toMatch(/not an exact-text WIRE line/);
    expect(WA.parseEdit('append `registry.push(A)` at the end').error).toMatch(/not an exact-text/);
    expect(WA.parseEdit('replace `a` with `b` and replace `c` with `d`').error).toMatch(/more than one edit/);
  });

  // WIRE-CUT-1 (FR-265): the new text was cut at its first inner backtick, and half a sentence was committed as applied.
  const NEW = 'on, no yes, yet. **A post to GitHub** (`issues report`, `pr` or `gist`) waits for a yes in your own terminal.';
  it('the new text runs to the last backtick on the line, in all three forms', () => {
    expect(WA.parseEdit(`replace \`on, no yes, yet.\` with \`${NEW}\``)).toEqual({ kind: 'replace', anchor: 'on, no yes, yet.', line: NEW });
    expect(WA.parseEdit(`under the table, after \`a row\`: \`${NEW}\``)).toEqual({ kind: 'after', anchor: 'a row', line: NEW });
    expect(WA.parseEdit(`before \`a row\` add \`${NEW}\``)).toEqual({ kind: 'before', anchor: 'a row', line: NEW });
    expect(WA.parseEdit('replace `a` with `see `b``')).toEqual({ kind: 'replace', anchor: 'a', line: 'see `b`' });
    expect(WA.parseEdit(`replace \`a\` with \`\`${NEW}\`\` in the list`)).toEqual({ kind: 'replace', anchor: 'a', line: NEW });
  });

  it.each([
    'replace `a` with `b` in `c`',
    'replace `a` with `b`; see also `c`',
    'replace `a` with `b (`c`) d` as in `e`',
    'replace `a` with `f(`, then `b`',
    'after `a`: `b` as `c` has it',
    'after `a` in the `loop`: `b`',
    'replace `a` with `see `b` now` in the list',
    'after `a`: ``b` is new`',
  ])('a line that can be read in two ways is not applied: %s', (text) => {
    const e = WA.parseEdit(text);
    expect(e.error).toMatch(/more than one way|not an exact-text/);
    const plan = WA.planApply({ items: itemsOf(`WIRE a.md | ${text}`), reportText: '', readFile: () => 'a\n' });
    expect(plan).toMatchObject({ applied: [], failures: [{ id: 'W1' }] });
    expect(plan.files.get('a.md')?.after ?? 'a\n').toBe('a\n');
  });

  // AGY-FIX-GUARDS-1: the real edit was dropped in silence, and a lone semicolon was written after the plus sign.
  it.each([
    'after `const x = 1;`: `const msg = `hello after` + `world`;`',
    'before `const x = 1;`: `const msg = `hello before` + `world`;`',
    'after `const x = 1;`: `const msg = tag`hello after` + `world`;`',
    'after `const x = 1;`: `const msg = `replace` + `with` + `world`;`',
  ])('an edit whose new text holds a second one is refused, and nothing is written: %s', (text) => {
    expect(WA.parseEdit(text).error).toMatch(/more than one/);
    const file = 'const x = 1;\nconst sum = a + b;\n';
    const plan = WA.planApply({ items: itemsOf(`WIRE a.ts | ${text}`), reportText: '', readFile: () => file });
    expect(plan).toMatchObject({ applied: [], failures: [{ id: 'W1' }] });
    expect(plan.files.get('a.ts')?.after ?? file).toBe(file);
  });
  // The place is told in prose, so the false reading inside the new text is the only one, and it was applied.
  it.each([
    'under the imports add `const msg = `hello after` + `world`;`',
    'under the imports add `const msg = `hello before` + `world`;`',
    'under the imports add `const msg = `hello after` + `world`;` in the top',
    'under the imports add `const msg = `replace` + `with` + `world`;`',
    'under the imports add `const msg = tag`hello after` + `world`;`',
    'under the imports add `const msg = tag`after`+`world`;`',
    'under the imports add `const msg = ` after` + `world`;`',
    'under the imports add `const msg = ` hello after ` + `world`;`',
    'in `load`, under the imports add `const msg = `hello after` + `world`;`',
  ])('a keyword inside a new text whose place is told in prose is no edit, and nothing is written: %s', (text) => {
    expect(WA.parseEdit(text)).toEqual({ error: expect.stringMatching(/more than one way/) });
    const file = 'const x = 1;\nconst sum = a + b;\n';
    const plan = WA.planApply({ items: itemsOf(`WIRE a.ts | ${text}`), reportText: '', readFile: () => file });
    expect(plan).toMatchObject({ applied: [], failures: [{ id: 'W1' }] });
    expect(plan.files.get('a.ts')?.after ?? file).toBe(file);
  });
  it.each([
    'in `load`, after `a`: `b`',
    'in `load` after `a`: `b`',
    'in the `load(` call, after `a`: `b`',
    'in the `load`s loop, after `a`: `b`',
    'in `x = ` after `a`: `b`',
    'in `` `x` `` after `a`: `b`',
    'in `load` after`a`: `b`',
  ])('code named before the keyword does not stop an edit: %s', (text) => {
    expect(WA.parseEdit(text)).toEqual({ kind: 'after', anchor: 'a', line: 'b' });
  });
  it('an anchor that starts with its indentation is read after code named before it', () => {
    expect(WA.parseEdit('in `load`, after `  a`: `b`')).toEqual({ kind: 'after', anchor: '  a', line: 'b' });
  });
  it('the same new text between double backticks is one edit', () => {
    expect(WA.parseEdit('after `const x = 1;`: `` const msg = `hello after` + `world`; ``')).toEqual({ kind: 'after', anchor: 'const x = 1;', line: 'const msg = `hello after` + `world`;' });
  });

  it.each(['replace `a` with `b', 'replace `a` with `b (`c`) d', 'after `a`: `see `b`', 'replace `a` with `b (`c'])('no closing backtick: not applied, and receive names the open item: %s', (text) => {
    const items = itemsOf(`WIRE a.md | ${text}`);
    expect(WA.planApply({ items, reportText: '', readFile: () => 'a\n' })).toMatchObject({ applied: [], failures: [{ id: 'W1' }] });
    expect(WA.receiveLines(items).join('\n')).toMatch(/^WIRE NOT EXACT W1 \(a\.md\): /);
    expect(items[0].status).toBe('open');
  });
});

// autonomi-RV15 (AUD-B6-6): a write or commit that throws leaves every file as it was.
describe('writeOrRestore (cli/wiring.mjs)', () => {
  const setup = async () => {
    const { writeOrRestore } = await import('../../../../plugin/scripts/orchestrator/cli/wiring.mjs');
    const disk: Record<string, string> = { a: 'A', b: 'B', c: 'C' };
    const files = new Map(Object.entries(disk).map(([k, v]) => [k, { before: v, after: `${v}2` }]));
    return { disk, files, writeOrRestore };
  };
  it('writes, commits, and gives null', async () => {
    const { disk, files, writeOrRestore } = await setup();
    expect(writeOrRestore(files, { write: (f: string, t: string) => void (disk[f] = t), commit: () => {} })).toBeNull();
    expect(disk).toEqual({ a: 'A2', b: 'B2', c: 'C2' });
  });
  it('a write that throws, or a commit that fails, restores every file and gives the error', async () => {
    for (const at of ['write', 'commit']) {
      const { disk, files, writeOrRestore } = await setup();
      const r = writeOrRestore(files, {
        write: (f: string, t: string) => {
          if (at === 'write' && f === 'b' && t === 'B2') throw new Error('EACCES b');
          disk[f] = t;
        },
        commit: () => {
          throw new Error('hook said no');
        },
      });
      expect(disk, at).toEqual({ a: 'A', b: 'B', c: 'C' });
      expect(r?.notRestored).toEqual([]);
      expect(String(r?.error)).toContain(at === 'write' ? 'EACCES b' : 'hook said no');
    }
  });
  it('a file that cannot be put back is named, and the others are still restored', async () => {
    const { disk, files, writeOrRestore } = await setup();
    const r = writeOrRestore(files, {
      write: (f: string, t: string) => {
        if (f === 'a' && t === 'A') throw new Error('locked');
        disk[f] = t;
      },
      commit: () => {
        throw new Error('no');
      },
    });
    expect(r?.notRestored).toEqual(['a']);
    expect(disk).toEqual({ a: 'A2', b: 'B', c: 'C' });
  });
});

// FR-247: an applied line that changed a test file names it, with the command to run where it is known.
describe('testFilesLine (cli/wiring.mjs)', () => {
  const line = async (o: object) => (await import('../../../../plugin/scripts/orchestrator/cli/wiring.mjs')).testFilesLine(o);
  const files = ['src/a.ts', 'tests/a.test.ts', 'src/b.spec.mjs'];

  it('names only the test files, in the form of tests.runFiles, with and without {files}', async () => {
    const out = 'Test files changed: tests/a.test.ts, src/b.spec.mjs. Run: npm run unit -- tests/a.test.ts src/b.spec.mjs';
    expect(await line({ files, runFiles: 'npm run unit -- {files}' })).toBe(out);
    expect(await line({ files, runFiles: 'npm run unit --' })).toBe(out);
  });
  it('null (a Vitest project with nothing set) gives the Vitest command', async () => {
    expect(await line({ files, runFiles: null })).toMatch(/ Run: npx vitest run tests\/a\.test\.ts src\/b\.spec\.mjs$/);
  });
  it('no known runner gives the file names alone', async () => {
    expect(await line({ files, runFiles: '' })).toBe('Test files changed: tests/a.test.ts, src/b.spec.mjs.');
  });
  it('no test file gives null', async () => {
    expect(await line({ files: ['src/a.ts', 'docs/test.md'], runFiles: null })).toBeNull();
  });
  it('a file the runner cannot run is named but not in the command', async () => {
    expect(await line({ files: ['tests/helpers/seed.ts', 'tests/test_a.py', 'tests/a.test.ts'], runFiles: null })).toBe(
      'Test files changed: tests/helpers/seed.ts, tests/test_a.py, tests/a.test.ts. Run: npx vitest run tests/a.test.ts',
    );
    expect(await line({ files: ['tests/helpers/seed.ts'], runFiles: null })).toBe('Test files changed: tests/helpers/seed.ts.');
    expect(await line({ files: ['tests/test_a.py'], runFiles: 'pytest {files}' })).toMatch(/ Run: pytest tests\/test_a\.py$/);
  });
  it('a name a shell can read as more than a name gives no command', async () => {
    for (const f of ['src/[id].test.ts', 'src/a b.test.ts', 'src/$(x).test.ts', '-a.test.ts'])
      expect(await line({ files: [f], runFiles: null })).toBe(`Test files changed: ${f}.`);
  });
});

// WIRING-LINT-1 (FR-153): a wiring line that breaks lint is never committed.
describe('the lint check before the wiring commit (cli/wiring.mjs lintProblem)', () => {
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/wiring.mjs');
  const items = [{ id: 'W1', file: 'src/a.mjs' }, { id: 'W2', file: 'docs/b.md' }];
  const files = ['src/a.mjs', 'docs/b.md'];
  const exists = (f: string) => ['eslint.config.js', 'node_modules/.bin/eslint'].includes(f);
  const report = (severity: number) =>
    JSON.stringify([{ filePath: 'C:\\repo\\src\\a.mjs', messages: [{ severity, line: 3, column: 5, message: "'x' is not defined.", ruleId: 'no-undef' }] }]);

  it('a check that finds a problem: no commit, every file back, and lint is true', async () => {
    const { writeOrRestore } = await load();
    const disk: Record<string, string> = { a: 'A' };
    let commits = 0;
    const r = writeOrRestore(new Map([['a', { before: 'A', after: 'A2' }]]), {
      write: (f: string, t: string) => void (disk[f] = t),
      check: () => (disk.a === 'A2' ? 'W1: bad' : null),
      commit: () => void commits++,
    });
    expect(r).toMatchObject({ lint: true, notRestored: [] });
    expect(commits).toBe(0);
    expect(disk).toEqual({ a: 'A' });
  });

  it('an error is named with its W id; only the code files are linted; a clean run, or warnings alone, is no problem', async () => {
    const { lintProblem } = await load();
    const asked: string[][] = [];
    const run = (status: number, severity: number) => (f: string[]) => (asked.push(f), { status, stdout: report(severity), stderr: '' });
    expect(lintProblem({ items, files, exists, run: run(1, 2) })).toBe("W1: src/a.mjs:3:5 'x' is not defined. (no-undef)\nFix the line, apply by hand and close with --commit.");
    expect(asked).toEqual([['src/a.mjs']]);
    expect(lintProblem({ items, files, exists, run: run(0, 1) })).toBeNull();
  });

  it('an eslint that cannot run or times out is a problem (fail closed)', async () => {
    const { lintProblem } = await load();
    expect(lintProblem({ items, files, exists, run: () => ({ status: 2, stdout: '', stderr: 'config broken\n' }) })).toMatch(/^W1,W2: eslint could not check src\/a\.mjs: config broken/);
    expect(lintProblem({ items, files, exists, run: () => ({ status: null, stdout: '', stderr: '', error: new Error('ETIMEDOUT') }) })).toMatch(/ETIMEDOUT/);
  });

  it('an eslint that timed out or could not run commits nothing, blames no line and says run --apply again', async () => {
    const { lintProblem, writeOrRestore } = await load();
    const late = { status: null, stdout: '', stderr: '', error: new Error('spawnSync node ETIMEDOUT') };
    for (const r of [late, { status: 2, stdout: '', stderr: 'config broken\n' }]) {
      const said = lintProblem({ items, files, exists, run: () => r });
      expect(said).toMatch(/run --apply again/);
      expect(said).not.toContain('Fix the line');
    }
    let commits = 0;
    const r = writeOrRestore(new Map([['a', { before: 'A', after: 'A2' }]]), {
      write: () => {},
      check: () => lintProblem({ items, files, exists, run: () => late }),
      commit: () => void commits++,
    });
    expect(r).toMatchObject({ lint: true });
    expect(commits).toBe(0);
  });

  it('eslint runs with the scrubbed environment of track code: no token, no path to the evidence store', async () => {
    const { runEslint } = await load();
    const { FOLDER } = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
    const GE = await import('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    let seen: { args: string[]; env: Record<string, string> } = { args: [], env: {} };
    const spawn = (_file: string, args: string[], o: { env: Record<string, string> }) => ((seen = { args, env: o.env }), { status: 0, stdout: '[]', stderr: '' });
    runEslint(['src/a.mjs'], { spawn, env: { GITHUB_TOKEN: 'fake-token', STORE: GE.default.storeFile(FOLDER), KEEP_ME: 'yes' } });
    expect(seen.args.slice(-2)).toEqual(['--', 'src/a.mjs']);
    expect(seen.env).toEqual({ KEEP_ME: 'yes', FORCE_COLOR: '0' });
  });

  it('no eslint in the project, or no code file: eslint is not run', async () => {
    const { lintProblem } = await load();
    const run = () => { throw new Error('ran'); };
    expect(lintProblem({ items, files, exists: () => false, run })).toBeNull();
    expect(lintProblem({ items, files: ['docs/b.md'], exists, run })).toBeNull();
  });
});

// FR-130: the project's own gates.precheck entries read the written files before the wiring commit.
describe("the project's own precheck before the wiring commit (cli/wiring.mjs precheckProblem)", () => {
  const load = () => import('../../../../plugin/scripts/orchestrator/cli/wiring.mjs');
  const items = [{ id: 'W1', file: 'src/a.mjs' }, { id: 'W2', file: 'docs/b.md' }];
  const files = ['src/a.mjs', 'docs/b.md'];
  const gates = { precheck: [{ name: 'guards', command: 'check {changed}', files: ['*.mjs'] }, 'second {file}'] };
  const green = { status: 0, stdout: '', stderr: '' };

  it('runs each entry on its files, and is null when all are green', async () => {
    const { precheckProblem } = await load();
    const ran: string[] = [];
    expect(precheckProblem({ items, files, gates, run: (c: string) => (ran.push(c), green) })).toBeNull();
    expect(ran).toEqual(['check "src/a.mjs"', 'second "src/a.mjs"', 'second "docs/b.md"']);
  });

  it('a red entry names the W ids, the check, the exit and its error lines, and stops there', async () => {
    const { precheckProblem } = await load();
    const ran: string[] = [];
    const said = precheckProblem({ items, files, gates, run: (c: string) => (ran.push(c), { status: 1, stdout: 'src/a.mjs:3 error: raw rename\n', stderr: '' }) });
    expect(said).toBe('W1,W2: precheck "guards" is red (exit 1):\n  src/a.mjs:3 error: raw rename\nFix the line, apply by hand and close with --commit.');
    expect(ran).toHaveLength(1);
  });

  it('an entry that times out or cannot run is a problem too (fail closed)', async () => {
    const { precheckProblem } = await load();
    expect(precheckProblem({ items, files, gates, run: () => ({ status: null, timedOut: true }) })).toMatch(/precheck "guards" did not finish within 120 s/);
    expect(precheckProblem({ items, files, gates, run: () => ({ status: null, stdout: '', stderr: '', error: new Error('spawn ENOENT') }) })).toMatch(/precheck "guards" could not run: spawn ENOENT/);
    expect(precheckProblem({ items, files, gates, run: () => ({ status: 0, stdout: '', error: new Error('output lost') }) })).toMatch(/could not run: output lost/);
  });

  it('a check that gave no result blames no line: run it again, or raise budgetSec after a time-out', async () => {
    const { precheckProblem } = await load();
    const late = precheckProblem({ items, files, gates, run: () => ({ status: null, timedOut: true }) });
    expect(late).toMatch(/run --apply again, or raise budgetSec/i);
    const dead = precheckProblem({ items, files, gates, run: () => ({ status: null, error: new Error('spawn ENOENT') }) });
    expect(dead).toMatch(/run --apply again/i);
    for (const said of [late, dead]) expect(said).not.toContain('Fix the line');
  });

  it('the commands run with the scrubbed environment of track code: no token, no path to the evidence store', async () => {
    const { runPrecheckCommand } = await load();
    const { FOLDER } = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
    const GE = await import('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js');
    let seen: Record<string, string> = {};
    const spawn = (_file: string, _args: string[], o: { env: Record<string, string> }) => ((seen = o.env), { status: 0, stdout: '', stderr: '', output: [] });
    runPrecheckCommand('check a', { timeoutMs: 1000, spawn, env: { GITHUB_TOKEN: 'fake-token', STORE: GE.default.storeFile(FOLDER), KEEP_ME: 'yes' } });
    expect(seen).toEqual({ KEEP_ME: 'yes', FORCE_COLOR: '0' });
  });

  it('no own entries (unset, null or an empty list): nothing runs', async () => {
    const { precheckProblem } = await load();
    const run = () => { throw new Error('ran'); };
    for (const g of [undefined, {}, { precheck: null }, { precheck: [] }]) expect(precheckProblem({ items, files, gates: g, run })).toBeNull();
  });
});

describe('applyEdit', () => {
  const file = 'export const a = [\n  one,\n  two,\n];\n';
  it('applied: adds after and before the anchor line with its indentation, and replaces', () => {
    expect(WA.applyEdit(file, { kind: 'after', anchor: 'one,', line: 'A,' }, 'f.ts')).toEqual({ text: 'export const a = [\n  one,\n  A,\n  two,\n];\n' });
    expect(WA.applyEdit(file, { kind: 'before', anchor: 'two,', line: 'A,' }, 'f.ts')).toEqual({ text: 'export const a = [\n  one,\n  A,\n  two,\n];\n' });
    expect(WA.applyEdit(file, { kind: 'replace', anchor: 'two,', line: 'two, three,' }, 'f.ts')).toEqual({ text: 'export const a = [\n  one,\n  two, three,\n];\n' });
  });
  it('applied: keeps CRLF line endings and adds after a last line without a newline', () => {
    expect(WA.applyEdit('a\r\nb', { kind: 'after', anchor: 'a', line: 'x' }).text).toBe('a\r\nx\r\nb');
    expect(WA.applyEdit('a\nb', { kind: 'after', anchor: 'b', line: 'x' }).text).toBe('a\nb\nx');
  });
  it('anchor missing: refused', () => {
    expect(WA.applyEdit(file, { kind: 'after', anchor: 'three,', line: 'A,' }, 'f.ts').error).toBe('the anchor `three,` is not in f.ts');
  });
  it('anchor twice: refused', () => {
    expect(WA.applyEdit('x\nx\n', { kind: 'after', anchor: 'x', line: 'y' }, 'f.ts').error).toBe('the anchor `x` is in f.ts 2 times (it must be there once)');
  });
  it('a line already in the file is refused (a second apply adds nothing)', () => {
    expect(WA.applyEdit(file, { kind: 'after', anchor: 'one,', line: 'two,' }, 'f.ts').error).toMatch(/already in f\.ts/);
  });
});

describe('planApply', () => {
  const long = `after \`const start = 1;\`: \`const value = ${'x'.repeat(220)};\``;
  const report = ['RESULT status=DONE', 'WIRE src/a.ts | after `const start = 1;`: `const b = 2;`', `- WIRE src/a.ts | ${long.replace('start = 1', 'b = 2')}`, 'WIRE src/c.ts | replace `old` with `new`'].join('\n');
  const files: Record<string, string> = { 'src/a.ts': 'const start = 1;\n', 'src/c.ts': 'old\nold\n' };
  const readFile = (f: string) => files[f] ?? null;
  it('applied: the full text from the report (not the item cut to 200 characters), in item order on one file', () => {
    const items = itemsOf(report).slice(0, 2);
    expect(items[1].text.length).toBeLessThanOrEqual(200);
    const plan = WA.planApply({ items, reportText: report, readFile });
    expect(plan.failures).toEqual([]);
    expect(plan.applied).toEqual(['W1', 'W2']);
    expect(plan.files.get('src/a.ts').after).toBe(`const start = 1;\nconst b = 2;\nconst value = ${'x'.repeat(220)};\n`);
  });
  it('anchor twice in one item fails it, and the other items are still checked', () => {
    const plan = WA.planApply({ items: itemsOf(report), reportText: report, readFile });
    expect(plan.failures).toEqual([{ id: 'W3', error: 'the anchor `old` is in src/c.ts 2 times (it must be there once)' }]);
  });
  it('applied from the whole text stored on the item (WIRE-BATCH-1), with no report at all', () => {
    const items = itemsOf(report).slice(0, 2);
    const plan = WA.planApply({ items, reportText: null, readFile });
    expect(plan.failures).toEqual([]);
    expect(plan.files.get('src/a.ts').after).toBe(`const start = 1;\nconst b = 2;\nconst value = ${'x'.repeat(220)};\n`);
  });
  it('an item not in the report (recorded before the whole text was stored), or a missing file, fails', () => {
    const items = itemsOf(report);
    const older = { ...items[0], full: undefined };
    expect(WA.planApply({ items: [older], reportText: 'nothing', readFile }).failures[0].error).toMatch(/not in the track report/);
    expect(WA.planApply({ items: [items[0]], reportText: report, readFile: () => null }).failures[0].error).toBe('src/a.ts does not exist');
  });
});

describe('batchWiring and receiveLines (WIRE-BATCH-1)', () => {
  const exact = 'WIRE src/a.ts | after `const start = 1;`: `const b = 2;`';
  const free = 'WIRE src/cli.mjs | line 286 in cmdQuestion, replace with: the new flag text';
  const guard = 'WIRE .ravenseat/guards.json | run `ravenseat guards add push-x --pattern "x"`';
  const guardExact = 'WIRE src/g.ts | after `a`: `b` then ravenseat guards add x';
  it('all exact text: ok, with each item and its whole text', () => {
    const w = WA.batchWiring({ items: itemsOf(exact) });
    expect(w).toEqual({ ok: true, items: [{ id: 'W1', file: 'src/a.ts', full: 'after `const start = 1;`: `const b = 2;`' }] });
  });
  it('a free-text item keeps the task solo, with the reason', () => {
    const w = WA.batchWiring({ items: itemsOf([exact, free].join('\n')) });
    expect(w).toEqual({ ok: false, reason: 'W2 is free text, not exact text' });
  });
  it('a guard change is never taken, even written in an exact form or on another file', () => {
    expect(WA.batchWiring({ items: itemsOf(guard) }).reason).toMatch(/W1 is a guard change/);
    expect(WA.batchWiring({ items: itemsOf(guardExact) }).reason).toMatch(/W1 is a guard change/);
    expect(WA.isGuardChange({ file: '.ravenseat/guards.json', text: 'after `a`: `b`' })).toBe(true);
    expect(WA.isGuardChange({ file: 'src/a.ts', text: 'after `guards`: `b`' })).toBe(false);
  });
  it('a protected path or an item without a file is refused; a closed item is not looked at', () => {
    expect(WA.batchWiring({ items: itemsOf(exact), isProtected: () => true }).reason).toMatch(/W1 targets a protected path/);
    expect(WA.batchWiring({ items: itemsOf('WIRE ../x.ts | after `a`: `b`') }).reason).toMatch(/no valid target file/);
    const closed = itemsOf([exact, free].join('\n')).map((x: { id: string }) => (x.id === 'W2' ? { ...x, status: 'rejected' } : x));
    expect(WA.batchWiring({ items: closed }).ok).toBe(true);
  });
  it('an older item without the whole text is read from the report, and refused without one', () => {
    const older = itemsOf(exact).map((x: object) => ({ ...x, full: undefined }));
    expect(WA.batchWiring({ items: older, reportText: exact }).ok).toBe(true);
    expect(WA.batchWiring({ items: older, reportText: null }).reason).toMatch(/neither on the item nor in the track report/);
  });
  it('receive names each item that is not exact text with the forms, and each guard change; exact items say nothing', () => {
    const lines = WA.receiveLines(itemsOf([exact, free, guard].join('\n')));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('WIRE NOT EXACT W2 (src/cli.mjs): not an exact-text WIRE line. Write it as one of: after `<anchor>`');
    expect(lines[0]).toContain('replace `<old>` with `<new>`');
    expect(lines[1]).toMatch(/^WIRE GUARD W3: a guard change/);
    expect(WA.receiveLines(itemsOf(exact))).toEqual([]);
  });
});

describe('copyIo', () => {
  it('reads only a plain file git tracks: a link in the branch could point the write outside the copy', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const file = path.basename(fileURLToPath(import.meta.url));
    // `plain`: what lstat says of the target; a link to a file is not one, though the file behind it can be read.
    const read = ({ tracked = true, plain = true }) =>
      WA.copyIo({ git: () => ({ code: 0, out: tracked ? file : '' }), dir: here, preSha: '', config: {}, lstat: () => ({ isFile: () => plain }) }).readFile(file);
    expect(read({})).toContain('copyIo');
    expect(read({ plain: false })).toBeNull();
    expect(read({ tracked: false })).toBeNull();
  });
});

describe('secretFiles', () => {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const { redact } = require('../../../../plugin/scripts/orchestrator/lib/askBundle.js');
  const hits = (t: string) => redact(t).count;
  it('a WIRE line that adds a secret-looking value refuses its file (the --apply check); a plain line passes', () => {
    const report = ['WIRE src/a.ts | after `const start = 1;`: `const API_KEY = "fake-a1b2c3d4e5f6g7h8i9j0";`', 'WIRE src/b.ts | after `const b = 1;`: `const c = 2;`'].join('\n');
    const files: Record<string, string> = { 'src/a.ts': 'const start = 1;\n', 'src/b.ts': 'const b = 1;\n' };
    const plan = WA.planApply({ items: itemsOf(report), reportText: report, readFile: (f: string) => files[f] ?? null });
    expect(plan.failures).toEqual([]);
    expect(WA.secretFiles(plan, hits)).toEqual(['src/a.ts']);
  });
  it('a secret already in the file before is not counted again', () => {
    const plan = { files: new Map([['x', { before: 'const API_KEY = "fake-a1b2c3d4e5f6g7h8i9j0";\n', after: 'const API_KEY = "fake-a1b2c3d4e5f6g7h8i9j0";\nconst c = 2;\n' }]]) };
    expect(WA.secretFiles(plan, hits)).toEqual([]);
  });
});

describe('guardLines', () => {
  it('names orchestrator commits on the track branch and says to apply WIRE on the base after the merge', () => {
    const lines = WA.guardLines({
      commits: [
        { sha: 'a'.repeat(40), message: 'feat: track work' },
        { sha: 'b'.repeat(40), message: 'chore: wire\n\nQueue: orchestrator' },
      ],
      branch: 'queue/X',
      base: 'main',
      id: 'X',
    });
    expect(lines[0]).toContain('apply WIRE on main after the merge');
    expect(lines[0]).toContain('bbbbbbbbbbbb');
    expect(lines[0]).not.toContain('aaaa');
    expect(lines[1]).toContain('ravenseat wiring X --apply');
  });
  it('guardStopLines (the afterMerge.mjs call): printed for a protected-path stop with an orchestrator commit, not for a foreign or hotspot stop', () => {
    expect(WA.GUARD_LOG_FORMAT).toBe('%H%x1f%B%x1e');
    // What `git log --format=%H%x1f%B%x1e` prints: sha, US, the whole message, RS, a newline between records.
    const log = `${'a'.repeat(40)}\x1ffeat: track work\n\x1e\n${'b'.repeat(40)}\x1fchore(X): apply wiring W1\n\nQueue: orchestrator\n\x1e`;
    let asked = 0;
    const readLog = () => {
      asked += 1;
      return log;
    };
    const x = { readLog, branch: 'queue/X', base: 'main', id: 'X', cli: 'ravenseat' };
    const lines = WA.guardStopLines({ ...x, foreign: false, hotspot: false });
    expect(lines[0]).toContain('1 commit(s) on queue/X carry the orchestrator trailer (bbbbbbbbbbbb): apply WIRE on main after the merge');
    expect(WA.guardStopLines({ ...x, foreign: true, hotspot: false })).toEqual([]);
    expect(WA.guardStopLines({ ...x, foreign: false, hotspot: true })).toEqual([]);
    expect(asked).toBe(1);
    expect(WA.guardStopLines({ ...x, readLog: () => null, foreign: false, hotspot: false })).toEqual([]);
  });
  it('says nothing without orchestrator commits', () => {
    expect(WA.guardLines({ commits: [{ sha: 'a', message: 'x' }], branch: 'b', base: 'main', id: 'X' })).toEqual([]);
  });
  it('the commit message carries the orchestrator trailer', () => {
    expect(WA.commitMessage('X', ['W1', 'W2'])).toMatch(/\n\nQueue: orchestrator$/);
  });
});
