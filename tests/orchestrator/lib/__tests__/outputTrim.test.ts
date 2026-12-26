// =============================================================
// outputTrim.test.ts: the short output `ravenseat heavy` prints for agents (lib/outputTrim.js, OUT-TRIM-1).
//
// Locks, with real vitest output (the installed vitest runs fixture tests in a temp folder, colours forced on):
// ANSI is stripped; no passing-test line and no console block of a passing test is left; every FAIL block stays with
// its test name and first error lines; the error list is deduplicated; the last line is the one summary line with the
// full log path; a green run is that one line. When unsure the line stays: output with no FAIL header keeps every
// console block, an unknown command's output is kept as it is, a long FAIL block keeps its head. --verbose (before
// `--`) passes the output through byte for byte; otherwise the log file holds all of it.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cleanEnv } from '../../__tests__/helpers/runNode';

const T = require('../../../../plugin/scripts/orchestrator/lib/outputTrim.js');

const made: string[] = [];
afterAll(() => {
  for (const m of made) {
    try {
      fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* left for the OS */
    }
  }
});
const tempDir = (prefix: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(d);
  return d;
};

const VITEST = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');

/** Runs the installed vitest on the given test files in a temp folder: its real output (ANSI on) and exit code. */
function realVitest(files: Record<string, string>) {
  const dir = tempDir('out-trim-');
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  // NO_COLOR wins over FORCE_COLOR even when empty, so it is removed, not blanked. NODE_OPTIONS stays as the run set it:
  // blanking it dropped the hidden-window preload (lib/hideWindows.cjs) from the nested vitest and every worker it
  // starts, so they opened console windows on Windows (TEST-HYGIENE-BUGS-1, audit 18.12 1.5).
  const { NO_COLOR: _noColor, ...base } = process.env;
  const r = spawnSync(process.execPath, [VITEST, 'run', '--globals', '--root', dir], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...base, FORCE_COLOR: '1', CI: '', VITEST: '', VITEST_MODE: '', VITEST_POOL_ID: '', VITEST_WORKER_ID: '' },
    windowsHide: true,
  });
  return { out: (r.stdout ?? '') + (r.stderr ?? ''), code: r.status };
}

const RED = {
  'a.test.js': [
    "describe('math', () => {",
    "  it('adds', () => { expect(1 + 1).toBe(2); });",
    "  it('subtracts', () => { console.log('noise from a passing test'); expect(2 - 1).toBe(1); });",
    "  it('multiplies wrong', () => { console.log('debug before failing'); expect(2 * 2).toBe(5); });",
    "  it('throws', () => { throw new TypeError('boom is not a function'); });",
    '});',
    '',
  ].join('\n'),
  'b.test.js': [
    "describe('other', () => {",
    "  it('ok one', () => { expect(true).toBe(true); });",
    "  it('also wrong', () => { expect(2 * 2).toBe(5); });",
    '});',
    "it('fine', () => { expect(1).toBe(1); });",
    '',
  ].join('\n'),
};

describe('real vitest output, a red run (acceptance 1 and 3)', () => {
  let raw = '';
  let code: number | null = null;
  let short = '';
  let r: ReturnType<typeof T.trim>;
  beforeAll(() => {
    ({ out: raw, code } = realVitest(RED));
    r = T.trim(raw, { exitCode: code, logPath: '/logs/heavy-1.log' });
    short = r.text;
  }, 90_000);

  it('the fixture is a real red vitest run with colours', () => {
    expect(code, raw).toBe(1);
    expect(raw).toContain('\u001b[');
    expect(raw).toMatch(/\u2713/); // vitest printed pass lines
  });

  it('ANSI is stripped and no passing-test line is left', () => {
    expect(short).not.toContain('\u001b');
    expect(short).not.toMatch(/^\s*[\u2713\u221a]/m);
    expect(short).not.toMatch(/(math > adds|other > ok one|^\s*fine) \d+ms/m);
    // The console block of a passing test goes (the source line in a failure's code frame may still show the text).
    expect(raw).toContain('stdout');
    expect(short).not.toContain('stdout | a.test.js > math > subtracts');
    expect(short).not.toMatch(/^noise from a passing test$/m);
  });

  it('every FAIL block stays, with its test name and first error lines right after it', () => {
    expect(r.failNames).toEqual(['a.test.js > math > multiplies wrong', 'a.test.js > math > throws', 'b.test.js > other > also wrong']);
    const lines = short.split('\n');
    const after = (name: string) => {
      const i = lines.findIndex((l) => /^\s*FAIL\s/.test(l) && l.includes(name));
      expect(i, `FAIL header for ${name}`).toBeGreaterThanOrEqual(0);
      return lines.slice(i + 1, i + 4).join('\n');
    };
    expect(after('math > multiplies wrong')).toMatch(/^AssertionError: expected 4 to be 5/);
    expect(after('math > throws')).toMatch(/^TypeError: boom is not a function/);
    expect(after('other > also wrong')).toMatch(/^AssertionError: expected 4 to be 5/);
    // The code frame of the failure stays too.
    expect(short).toMatch(/a\.test\.js:4:\d+/);
    // The console output of the failing test stays.
    expect(short).toContain('debug before failing');
  });

  it('a deduplicated error list and one summary line with the full log path, last', () => {
    expect(r.errors).toEqual([
      { line: 'AssertionError: expected 4 to be 5 // Object.is equality', count: 2 },
      { line: 'TypeError: boom is not a function', count: 1 },
    ]);
    expect(short).toMatch(/Errors \(2 unique of 3\):\n {2}2x AssertionError: expected 4 to be 5/);
    const lines = short.trimEnd().split('\n');
    const last = lines[lines.length - 1];
    expect(last).toMatch(/^ravenseat heavy: command exit 1; Test Files 2 failed \(2\); Tests 3 failed \| 4 passed \(7\); Duration \S+;/);
    expect(last).toContain('full log: /logs/heavy-1.log');
    expect(lines.filter((l) => l.startsWith('ravenseat heavy:'))).toHaveLength(1);
    // The summary block itself is folded into that line.
    expect(short).not.toMatch(/^\s*(Test Files|Start at)\s/m);
  });

  it('is shorter than the raw output', () => {
    expect(short.length).toBeLessThan(T.stripAnsi(raw).length);
  });
});

describe('real vitest output, a green run', () => {
  it('is one summary line', () => {
    const { out, code } = realVitest({
      'g.test.js': "it('one', () => { console.log('chatty'); expect(1).toBe(1); });\nit('two', () => expect(2).toBe(2));\n",
    });
    expect(code, out).toBe(0);
    const short = T.trim(out, { exitCode: 0, logPath: 'L.log' }).text;
    expect(short.trimEnd().split('\n'), short).toHaveLength(1);
    expect(short).toMatch(/^ravenseat heavy: command exit 0; Test Files 1 passed \(1\); Tests 2 passed \(2\);.*full log: L\.log/);
  }, 90_000);
});

// OUTPUT-REPEAT-1: npm's own update notice is noise in every run; nothing else that npm says is.
describe("npm's update notice", () => {
  const NOTICE = [
    'npm notice',
    'npm notice New major version of npm available! 10.9.2 -> 11.6.0',
    'npm notice Changelog: https://github.com/npm/cli/releases/tag/v11.6.0',
    'npm notice To update run: npm install -g npm@11.6.0',
    'npm notice',
  ];

  it('is left out, and every other line stays', () => {
    const out = T.trim(['built in 3 s', 'npm notice publishing as x', ...NOTICE, 'npm warn deprecated y'].join('\n'), { exitCode: 0 }).text;
    expect(out).not.toMatch(/version of npm|Changelog:|To update run/);
    for (const l of ['built in 3 s', 'npm notice publishing as x', 'npm warn deprecated y']) expect(out).toContain(l);
  });

  it('a red heavy run keeps all its error lines', () => {
    const errors = ['Error: boom', 'npm error code ELIFECYCLE', 'npm error Changelog: not a notice', '    at x (a.js:1:2)'];
    const out = T.trim([errors[0], ...NOTICE, ...errors.slice(1)].join('\n'), { exitCode: 1 }).text;
    for (const l of errors) expect(out).toContain(l);
    expect(out).not.toMatch(/version of npm/);
  });
});

// OUTPUT-REPEAT-1: one smoke test of scripts/friction-open.mjs --hook as a process (stdin, --root, the record file). It
// lives here because the number of E2E test files is capped; the rules are in scripts/__tests__/friction-open.test.ts.
describe('the friction hook as a process', () => {
  it('shows the list to the main session once; a helper agent or a grep gets nothing and leaves the record alone', () => {
    const root = tempDir('friction-hook-');
    const record = path.join(root, 'plans', '.friction-shown.json');
    fs.mkdirSync(path.dirname(record));
    fs.writeFileSync(path.join(root, 'plans', 'friction-log.md'), '| FR-2 | 05.12.2025 | An open row | cause | USER | open |\n');
    const script = path.resolve(__dirname, '..', '..', '..', '..', 'scripts', 'friction-open.mjs');
    const hook = (command: string, more: object = {}) => {
      const r = spawnSync(process.execPath, [script, '--root', root, '--hook'], {
        encoding: 'utf8',
        env: cleanEnv(),
        input: JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_input: { command }, ...more }),
        windowsHide: true,
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    expect(hook('ravenseat pulse-check', { agent_id: 'agent-1' })).toBe('');
    expect(hook('grep -rn pulse-check docs')).toBe('');
    expect(fs.existsSync(record)).toBe(false);
    expect(JSON.parse(hook('ravenseat pulse-check')).hookSpecificOutput.additionalContext).toContain('FRICTION NO TASK: FR-2');
    expect(JSON.parse(fs.readFileSync(record, 'utf8')).lines).toEqual(['FRICTION NO TASK: FR-2 An open row']);
    expect(hook('ravenseat pulse-check')).toBe('');
  });
});

describe('when unsure, the line stays', () => {
  it('no FAIL header: every console block is kept (a crash before the report)', () => {
    const text = 'stdout | x.test.ts > a\nhello\n\nError: Cannot find module "y"\n    at load (z.js:1:1)\n';
    const short = T.trim(text, { exitCode: 1 }).text;
    expect(short).toContain('stdout | x.test.ts > a\nhello');
    expect(short).toContain('Error: Cannot find module "y"\n    at load (z.js:1:1)');
    expect(short).toMatch(/Errors \(1 unique of 1\):/);
  });

  it("another command's output is kept as it is (only ANSI and blank runs go)", () => {
    const text = '\u001b[4mC:\\x\\a.js\u001b[24m\n  3:7  \u001b[31merror\u001b[39m  x is unused  no-unused-vars\n\n\n\n1 problem\n';
    const short = T.trim(text, { exitCode: 1, logPath: 'L' }).text;
    expect(short).toBe('C:\\x\\a.js\n  3:7  error  x is unused  no-unused-vars\n\n1 problem\n\nravenseat heavy: command exit 1; full log: L (--verbose prints it all)\n');
  });

  it('a summary-like line outside the summary block stays', () => {
    const short = T.trim('Tests  were skipped by the user\nDuration 5 days\n', { exitCode: 0 }).text;
    expect(short).toContain('Tests  were skipped by the user\nDuration 5 days');
  });

  it('a long FAIL block keeps its header and first lines, and says how much is in the log', () => {
    const frame = Array.from({ length: 100 }, (_, i) => `    at f${i} (x.js:${i}:1)`);
    const text = [' FAIL  x.test.ts > big', 'RangeError: too deep', ...frame, '\u23af\u23af\u23af\u23af[1/1]\u23af', ''].join('\n');
    const r = T.trim(text, { exitCode: 1, blockMax: 10 });
    expect(r.text).toContain(' FAIL  x.test.ts > big\nRangeError: too deep\n    at f0 (x.js:0:1)');
    expect(r.text).not.toContain('at f50 ');
    expect(r.text).toContain('... 92 more lines of this block in the full log');
    expect(r.text).toContain('\u23af\u23af\u23af[1/1]');
  });

  it('a console block of a failed suite or file stays; of a passing test it goes', () => {
    const text = [
      'stdout | f.test.ts > s',
      'suite log',
      '',
      'stdout | f.test.ts',
      'file log',
      '',
      'stdout | g.test.ts > ok',
      'passing log',
      '',
      ' FAIL  f.test.ts > s > t',
      'Error: no',
      '',
    ].join('\n');
    const short = T.trim(text, { exitCode: 1 }).text;
    expect(short).toContain('suite log');
    expect(short).toContain('file log');
    expect(short).not.toContain('passing log');
  });
});

// TRIM-GENERIC-1: an unknown runner's long output (pytest, cargo, go, tsc, a build) gets error slices, never its middle.
// OUT-TRIM-CAP-1: a total limit for the FAIL blocks and one for the error list. Vitest's text form, built here.
describe('many failures: the total limits', () => {
  /** A vitest red report: `n` failed tests, each FAIL block with `pad` extra lines and its own error. */
  const report = (n: number, pad = 12) => {
    const blocks = Array.from({ length: n }, (_, i) =>
      [
        ` FAIL  tests/f${i % 5}.test.ts > suite > case ${i + 1}`,
        `AssertionError: expected ${i + 1} to be 0`,
        ...Array.from({ length: pad }, (_x, k) => `    detail ${k} of case ${i + 1} ${'.'.repeat(50)}`),
        '',
        `⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[${i + 1}/${n}]⎯`,
        '',
      ].join('\n'),
    );
    return [` RUN  v3.2.4 C:/x`, '', `⎯⎯⎯⎯⎯⎯⎯ Failed Tests ${n} ⎯⎯⎯⎯⎯⎯⎯`, '', ...blocks, ' Test Files  5 failed (5)', `      Tests  ${n} failed | 3 passed (${n + 3})`, '   Duration  1.00s', ''].join('\n');
  };
  const trim = (text: string, over: object = {}) => T.trim(text, { exitCode: 1, logPath: 'L.log', ...over });

  it('40 failed tests: the first blocks in full, then every other name on one line, and the full log path', () => {
    const r = trim(report(40));
    const lines: string[] = r.text.split('\n');
    const heads = lines.filter((l) => /^ FAIL {2}/.test(l));
    expect(heads).toEqual(Array.from({ length: 40 }, (_, i) => ` FAIL  tests/f${i % 5}.test.ts > suite > case ${i + 1}`));
    const full = lines.filter((l) => /^ {4}detail 11 of/.test(l)).length;
    expect(full).toBeGreaterThan(5);
    expect(full).toBeLessThan(40);
    // The last detail line of the last full block comes before the pointer line, and only names follow it.
    const at = lines.findIndex((l) => l.includes('by name only'));
    expect(lines[at]).toBe(`... the next ${40 - full} failures by name only (the FAIL blocks above fill the limit of 16 KB); their blocks are in the full log: L.log`);
    expect(lines.slice(at + 1, at + 1 + 40 - full)).toEqual(heads.slice(full));
    expect(Buffer.byteLength(lines.slice(0, at).join('\n'))).toBeLessThan(17 * 1024);
    expect(r.summary).toContain(`${full} FAIL blocks above, ${40 - full} more by name`);
    expect(r.summary).toContain('full log: L.log');
  });

  it('failNames, the KIND line, the exit code and the error list data are the same as without the limit', () => {
    const cut = trim(report(40));
    const whole = trim(report(40), { logPath: null });
    expect(cut.failNames).toEqual(whole.failNames);
    expect(cut.failNames).toHaveLength(40);
    expect(cut.kindLine).toBe(whole.kindLine);
    expect(cut.kind).toEqual(whole.kind);
    expect(cut.errors).toEqual(whole.errors);
    expect(cut.summary).toContain('command exit 1');
  });

  it('the error list is limited too and says how many more unique errors the full log holds', () => {
    const lines: string[] = trim(report(40)).text.split('\n');
    const at = lines.indexOf('Errors (40 unique of 40):');
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 30]).toBe('  AssertionError: expected 30 to be 0');
    expect(lines[at + 31]).toBe('  ... 10 more unique errors in the full log: L.log');
    expect(lines[at + 32]).toBe('');
  });

  it('few failures: the same text with a log path as the uncut form, block for block', () => {
    const r = trim(report(5));
    expect(r.text).not.toMatch(/by name only|more unique errors|more by name/);
    expect(r.text).toBe(trim(report(5), { logPath: null }).text.replace('run with --verbose for the full output', 'full log: L.log (--verbose prints it all)'));
    expect(r.summary).toContain('5 FAIL blocks above;');
  });

  it('failure path: without a log file no block and no error is cut, and the last line says how to see it all', () => {
    const r = trim(report(40), { logPath: null });
    for (let i = 1; i <= 40; i++) expect(r.text).toContain(`detail 11 of case ${i} `);
    expect(r.text).toContain('  AssertionError: expected 40 to be 0');
    expect(r.text).not.toMatch(/by name only|more unique errors/);
    expect(r.text.trimEnd()).toMatch(/run with --verbose for the full output$/);
  });

  it('failure path: one very long FAIL block keeps the limit of 40 lines, however many bytes it has', () => {
    const lines: string[] = trim(report(1, 600)).text.split('\n');
    expect(lines.filter((l) => /^ {4}detail /.test(l))).toHaveLength(38);
    expect(lines.some((l) => /^ {2}\.\.\. \d+ more lines of this block in the full log$/.test(l))).toBe(true);
    const wide = trim(report(1, 38).replace(/\.{50}/g, '.'.repeat(900))).text;
    expect(wide.split('\n').filter((l: string) => /^ {4}detail /.test(l))).toHaveLength(38);
  });

  it('tests that share one error block, and text after the blocks, stay', () => {
    const shared = report(40).replace(' FAIL  tests/f4.test.ts > suite > case 40\n', ' FAIL  tests/f3.test.ts > suite > case 39b\n FAIL  tests/f4.test.ts > suite > case 40\n');
    const r = trim(shared.replace(' Test Files', '⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯\n\nError: late and unhandled\n\n Test Files'));
    expect(r.text).toContain(' FAIL  tests/f3.test.ts > suite > case 39b\n FAIL  tests/f4.test.ts > suite > case 40\n');
    expect(r.text).toContain('⎯⎯⎯ Unhandled Errors ⎯⎯⎯\n\nError: late and unhandled');
  });

  it.each(['track.md', 'track-d.md'])('%s: a track without tests.runFiles runs its targeted tests through heavy --now, with the runners it takes', (agent) => {
    const text = fs.readFileSync(path.resolve(__dirname, '../../../../plugin/agents', agent), 'utf8').replace(/\s+/g, ' ');
    const line = 'otherwise `ravenseat heavy --now -- <command>` (only a targeted run of vitest, jest, pytest, go test, cargo test or dotnet test; any other command runs as it is)';
    expect(text.includes(line), line).toBe(true);
  });
});

describe('generic fallback for an unknown runner', () => {
  const filler = (from: number, n: number) => Array.from({ length: n }, (_, i) => `tests/test_mod.py::test_case_${from + i} PASSED  [ ${String(i % 100).padStart(3)}%]`);
  const pytest = () => {
    const lines = [
      '============================= test session starts ==============================',
      'platform win32 -- Python 3.12.1, pytest-8.0.0',
      ...filler(0, 450),
      'tests/test_db.py::test_connect',
      '    def test_connect():',
      'Traceback (most recent call last):',
      '  File "app/db.py", line 12, in connect',
      '    raise ConnectionRefused("db down")',
      'app.db.ConnectionRefused: db down',
      ...filler(450, 450),
      '=========================== short test summary info ============================',
      '1 broken, 899 passed in 3.21s',
    ];
    return `${lines.join('\n')}\n`;
  };

  it('a 40 KB pytest-like output keeps the head, the Traceback with context, the tail and one pointer line', () => {
    const text = pytest();
    expect(text.length).toBeGreaterThan(40 * 1024);
    const r = T.trim(text, { exitCode: 1, logPath: 'L.log' });
    expect(r.text).toContain('============================= test session starts');
    expect(r.text).toContain('tests/test_mod.py::test_case_0 PASSED');
    // Three lines of context on each side of the Traceback line, a gap line on each side of the slice.
    expect(r.text).toContain(
      ['[... 431 lines left out ...]', 'tests/test_mod.py::test_case_449 PASSED  [  49%]', 'tests/test_db.py::test_connect', '    def test_connect():', 'Traceback (most recent call last):', '  File "app/db.py", line 12, in connect', '    raise ConnectionRefused("db down")', 'app.db.ConnectionRefused: db down', '[... 432 lines left out ...]'].join('\n'),
    );
    expect(r.text).toContain('1 broken, 899 passed in 3.21s');
    expect(r.text).not.toContain('test_case_150 ');
    expect(r.text).not.toContain('test_case_450 ');
    expect(r.text).not.toContain('test_case_650 ');
    expect(r.text).toMatch(/^\[trimmed 4\d\.\d KB -> \d+\.\d KB \| full log: L\.log\]$/m);
    expect(r.text.length).toBeLessThan(text.length / 4);
    expect(r.text.trimEnd().split('\n').pop()).toMatch(/^ravenseat heavy: command exit 1;.*full log: L\.log/);
  });

  it('a 10 KB unknown output is unchanged (only ANSI and blank runs go)', () => {
    const text = `${filler(0, 220).join('\n')}\nE   assert 1 == 2\n`;
    expect(text.length).toBeGreaterThan(9 * 1024);
    expect(text.length).toBeLessThan(T.GENERIC_MAX);
    const r = T.trim(text, { exitCode: 1, logPath: 'L' });
    expect(r.text).toBe(`${text}\nravenseat heavy: command exit 1; full log: L (--verbose prints it all)\n`);
  });

  it('a non-zero exit with no matching line keeps a longer tail; exit 0 a short one', () => {
    const text = `${Array.from({ length: 1500 }, (_, i) => `line ${i} of a quiet build step`).join('\n')}\n`;
    const red = T.trim(text, { exitCode: 2, logPath: 'L' }).text;
    const green = T.trim(text, { exitCode: 0, logPath: 'L' }).text;
    expect(red).toContain('line 1499 of');
    expect(red).toContain(`line ${1500 - T.GENERIC_TAIL_RED} of`);
    expect(green).not.toContain(`line ${1500 - T.GENERIC_TAIL_RED} of`);
    expect(green).toContain(`line ${1500 - T.GENERIC_TAIL} of`);
    expect(red).not.toContain('line 700 of');
  });

  it('vitest output of any size keeps the vitest path (no generic slicing)', () => {
    const pass = Array.from({ length: 900 }, (_, i) => ` \u2713 src/f${i}.test.ts (3 tests) 12ms`);
    const text = [' RUN  v3.2.4 C:/x', ...pass, '', ' Test Files  900 passed (900)', '      Tests  2700 passed (2700)', '   Duration  9.1s', ''].join('\n');
    expect(text.length).toBeGreaterThan(T.GENERIC_MAX);
    const r = T.trim(text, { exitCode: 0, logPath: 'L' });
    expect(r.text).not.toContain('[trimmed');
    expect(r.text).toBe('ravenseat heavy: command exit 0; Test Files 900 passed (900); Tests 2700 passed (2700); Duration 9.1s; 904 passing or noise lines left out; full log: L (--verbose prints it all)\n');
  });
});

describe('stripAnsi', () => {
  it('removes colour and OSC codes, and keeps the last state of a line rewritten by carriage returns', () => {
    expect(T.stripAnsi('\u001b[1m\u001b[31mred\u001b[39m\u001b[22m')).toBe('red');
    expect(T.stripAnsi('\u001b]8;;http://x\u0007link\u001b]8;;\u0007')).toBe('link');
    expect(T.stripAnsi('10%\r50%\r100%\r\nnext')).toBe('100%\nnext');
  });
});

describe('phaseFailFiles with a project label', () => {
  const run = (fail: string) =>
    T.phaseFailFiles(
      [
        fail,
        'test-phases: KIND tests-failed 1 | timeout 0 | unhandled 0 () | vitest-rpc 0 | infra no',
        'test-phases: RED in the main suite (1 failed tests, 9 s), after a green consistency phase',
        ' Test Files  1 failed | 3 passed (4)',
      ].join('\n'),
    );
  it.each(['unit', '@org/pkg', 'my unit'])('names the file, never the label: %s', (name) => {
    expect(run(`\u001b[41m FAIL \u001b[49m \u001b[46m ${name} \u001b[49m tests/a.test.ts > s > t`)).toEqual(['tests/a.test.ts']);
    expect(run(` FAIL  |${name}| tests/a.test.ts > s > t`)).toEqual(['tests/a.test.ts']);
  });
  it('two spaces in a test name are no label', () => {
    expect(run(' FAIL  tests/a.test.ts > s > reads  b.test.ts')).toEqual(['tests/a.test.ts']);
  });
});

describe('--verbose (acceptance 2)', () => {
  it('is read only before `--`', () => {
    expect(T.verboseFlag(['--verbose', '--', 'npm', 'test'])).toBe(true);
    expect(T.verboseFlag(['-v', '--', 'npm', 'test'])).toBe(true);
    expect(T.verboseFlag(['--', 'npx', 'vitest', 'run', '--verbose'])).toBe(false);
    expect(T.verboseFlag(['--', 'npm', 'test'])).toBe(false);
  });

  it('verbose: the output passes through byte for byte and no log file is made', () => {
    const dir = tempDir('out-trim-log-');
    const got: string[] = [];
    const s = T.sink({ verbose: true, dir, stdout: { write: (d: unknown) => got.push(`O:${d}`) }, stderr: { write: (d: unknown) => got.push(`E:${d}`) } });
    s.out('\u001b[32m\u2713\u001b[39m a\n');
    s.err('warn\n');
    expect(s.end(0)).toBe(null);
    expect(got).toEqual(['O:\u001b[32m\u2713\u001b[39m a\n', 'E:warn\n']);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('default: the log file holds all of it in arrival order, and the short form is printed once at the end', () => {
    const dir = tempDir('out-trim-log-');
    const got: string[] = [];
    const s = T.sink({ dir, stdout: { write: (d: unknown) => got.push(String(d)) }, stderr: { write: (d: unknown) => got.push(String(d)) } });
    s.out(' \u2713 a.test.ts (2 tests) 3ms\n');
    s.err(Buffer.from('Error: on stderr\n'));
    s.out('\n Test Files  1 passed (1)\n      Tests  2 passed (2)\n');
    expect(got).toEqual([]);
    const log = s.end(1);
    expect(log).toBe(s.logPath);
    expect(fs.readFileSync(log, 'utf8')).toBe(' \u2713 a.test.ts (2 tests) 3ms\nError: on stderr\n\n Test Files  1 passed (1)\n      Tests  2 passed (2)\n');
    expect(got).toHaveLength(1);
    expect(got[0]).toContain('Error: on stderr');
    expect(got[0]).not.toContain('\u2713');
    expect(got[0]).toContain(`full log: ${log}`);
    expect(s.end(1)).toBe(log); // a second end prints nothing more
    expect(got).toHaveLength(1);
  });

  it('a log folder that cannot be made: the output passes through, with one line saying so', () => {
    const dir = tempDir('out-trim-log-');
    const file = path.join(dir, 'a-file');
    fs.writeFileSync(file, 'x');
    const got: string[] = [];
    const s = T.sink({ dir: path.join(file, 'sub'), stdout: { write: (d: unknown) => got.push(`O:${d}`) }, stderr: { write: (d: unknown) => got.push(`E:${d}`) } });
    s.out('all of it\n');
    expect(got[0]).toMatch(/^E:ravenseat heavy: no log file/);
    expect(got[1]).toBe('O:all of it\n');
  });

  it('logs older than a week are pruned when a new one is made, others stay', () => {
    const dir = tempDir('out-trim-log-');
    const old = path.join(dir, 'heavy-old.log');
    const fresh = path.join(dir, 'heavy-fresh.log');
    const other = path.join(dir, 'keep.txt');
    for (const f of [old, fresh, other]) fs.writeFileSync(f, 'x');
    const longAgo = (Date.now() - 8 * 24 * 3600 * 1000) / 1000;
    fs.utimesSync(old, longAgo, longAgo);
    fs.utimesSync(other, longAgo, longAgo);
    expect(T.prune(dir)).toBe(1);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(other)).toBe(true);
  });
});
