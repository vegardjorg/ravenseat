// GATE-WD: the no-progress watchdog in gates.mjs (gates.noProgressMin). A step that prints once and then hangs is
// stopped after the limit and said as STALLED (not completed, never RED), and the run ends long before its time budget;
// a step that keeps printing runs to its end. The minute is shortened with QUEUE_GATE_MINUTE_MS, as the progress lines are.
// RV-GWD: a stall ends the run NOT COMPLETED (exit 3, as a wait that gave up), its evidence names the stopped and the
// skipped commands in timed_out_gates (so lib/baseHealth.js timeoutOnly, which receive and merge read, says "not
// completed" and never red), and a silent step whose process tree keeps using CPU counts as progress.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports */
const BH = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js') as {
  timeoutOnly: (a: { entry: unknown; log?: string | null }) => { only: boolean; reason: string; commands: string[] };
};
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEvidence.js') as {
  storeFile: (folder: string) => string;
  readStore: (file: string) => { entries: Array<Record<string, unknown>> };
};
/* eslint-enable @typescript-eslint/no-require-imports */

const GATES = path.join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'gates.mjs');
// SLEEPS-1: half a second (was 1 s), so a 2-minute limit waits 1 s of silence.
const MINUTE_MS = 500;

describe('gates.mjs no-progress watchdog', () => {
  const temporary: string[] = [];
  afterEach(() => {
    for (const f of temporary.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  });

  /** A repo with one commit, a fixture script per step, and a quick gate list that runs them. */
  function run(
    steps: Record<string, string>,
    {
      noProgressMin = 2,
      evidence = false,
      minuteMs = MINUTE_MS,
      worktree = false,
      timeRows = [],
      guards = null,
      phases = null,
      phasesCommand = 'node scripts/test-phases.mjs',
    }: { noProgressMin?: number; evidence?: boolean; minuteMs?: number; worktree?: boolean; timeRows?: object[]; guards?: string | null; phases?: string | null; phasesCommand?: string } = {},
  ) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-watchdog-'));
    temporary.push(folder);
    const main = path.join(folder, 'repo');
    fs.mkdirSync(main);
    const g = (...a: string[]) => spawnSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', env: cleanEnv() });
    g('init', '-q', '-b', 'develop');
    fs.writeFileSync(path.join(main, 'README.md'), 'x\n');
    // `guards`: the body of the project's own `npm run test:guards`, the first gate command.
    if (guards != null) {
      fs.writeFileSync(path.join(main, 'guards.js'), guards);
      fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { 'test:guards': 'node guards.js' } }));
      g('add', '--', 'guards.js', 'package.json');
    }
    // `phases`: the body of the project's own scripts/test-phases.mjs, run as the full gate runs it.
    if (phases != null) {
      fs.mkdirSync(path.join(main, 'scripts'));
      fs.writeFileSync(path.join(main, 'scripts', 'test-phases.mjs'), phases);
      fs.writeFileSync(path.join(main, 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { test: 'node scripts/test-phases.mjs' } }));
      g('add', '--', 'scripts/test-phases.mjs', 'package.json');
    }
    g('add', '--', 'README.md');
    g('commit', '-q', '-m', 'start');
    // A track's linked worktree: a run there records no evidence (gates.mjs evidenceWanted).
    const repo = worktree ? path.join(folder, 'wt') : main;
    if (worktree) g('worktree', 'add', '-q', '-b', 'queue/T-1', repo);
    const quick = Object.entries(steps).map(([name, body]) => {
      const file = path.join(folder, `${name}.js`);
      fs.writeFileSync(file, body);
      return `node "${file}"`;
    });
    if (guards != null) quick.unshift('npm run test:guards');
    if (phases != null) quick.unshift(phasesCommand);
    const log = path.join(folder, 'times.jsonl');
    if (timeRows.length) fs.writeFileSync(log, timeRows.map((x) => `${JSON.stringify(x)}\n`).join(''));
    const configFile = path.join(folder, 'queue.config.json');
    fs.writeFileSync(configFile, JSON.stringify({ gates: { quick, noProgressMin, flakyRerun: false } }));
    const t0 = Date.now();
    const gateLog = path.join(folder, 'gates.log');
    const extra = evidence ? ['--evidence', '--log', gateLog] : [];
    const r = spawnSync(process.execPath, [GATES, '--quick', '--cwd', repo, '--timeout-sec', '120', ...extra], {
      encoding: 'utf8',
      env: cleanEnv({
        QUEUE_FOLDER: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_ROOT: repo,
        QUEUE_GIT: repo,
        QUEUE_TIME_LOG: log,
        QUEUE_GATE_MINUTE_MS: String(minuteMs),
      }),
      timeout: 150_000,
    });
    const rows = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const store = GE.storeFile(folder);
    const entry = evidence && fs.existsSync(store) ? (GE.readStore(store).entries.at(-1) ?? null) : null;
    const logText = evidence && fs.existsSync(gateLog) ? fs.readFileSync(gateLog, 'utf8') : '';
    return { ...r, ms: Date.now() - t0, row: rows.filter((x) => x.event === 'gate').pop(), out: `${r.stdout}${r.stderr}`, entry, logText, quick };
  }

  it('stops a step that prints once and then hangs, says STALLED (not RED) and names the last test file', () => {
    const r = run(
      {
        hang: "console.log(' \\u2713 src/lib/__tests__/slow.test.ts (3 tests) 12ms'); setTimeout(() => {}, 120000);",
        after: "console.log('should not start');",
      },
      { noProgressMin: 2, evidence: true },
    );
    // Stopped after about 1 s of silence and two CPU samples (on a loaded Windows machine a sample can take seconds), far
    // below the 120 s the step would hang and the 120 s budget.
    expect(r.ms, r.out).toBeLessThan(60_000);
    expect(r.out).toMatch(/hang\.js" +STALLED \d+ s: no output and no child CPU for 2 min \(gates\.noProgressMin\)/);
    expect(r.out).toContain('last test file seen: src/lib/__tests__/slow.test.ts');
    expect(r.out).toMatch(/^STALLED: .*hang\.js" stalled .*1 not started after it; not completed, the slot was freed/m);
    expect(r.out).not.toMatch(/hang\.js" +RED/);
    expect(r.out).not.toContain('should not start');
    expect(r.out).not.toMatch(/^RED:/m);
    // RV-GWD: not completed, never red. Exit 3 (gates.mjs's NOT COMPLETED code, no verdict for merge --batch), and the
    // evidence names the stalled command in timed_out_gates. The command not started after it is not there (r1 L1: a later
    // budget stop on it is a first stop, not a second), but it stays in failed (r2: cli/baseHealth.mjs flakyRecheck reruns
    // entry.failed after a merge, so it is never taken for green unrun) and is named in not_started once
    // lib/gateEvidence.js writes that field (WIRE); until then timeoutOnly reads the entry as red (fail closed).
    expect(r.status, r.out).toBe(3);
    expect(r.row?.timed_out ?? r.row?.timedOut).toBe(true);
    expect(r.entry, r.out).toBeTruthy();
    expect(r.entry?.ok).toBe(false);
    expect(r.entry?.timed_out).toBe(true);
    expect(r.entry?.timed_out_gates).toEqual([r.quick[0]]);
    expect(r.entry?.failed).toEqual(r.quick);
    const t = BH.timeoutOnly({ entry: r.entry, log: r.logText });
    // The WIRE is in (lib/gateEvidence.js): the field must be written, so a missing or wrong WIRE fails here.
    expect(r.entry?.not_started).toEqual([r.quick[1]]);
    expect(t.only, t.reason).toBe(true);
    expect(t.reason).toMatch(/stalled/);
    expect(t.commands).toEqual([r.quick[0]]);
    // The same entry with the field the WIRE adds: unverified, and only the stalled command counts as stopped.
    const wired = BH.timeoutOnly({ entry: { ...r.entry, not_started: [r.quick[1]] }, log: r.logText });
    expect(wired.only, wired.reason).toBe(true);
    expect(wired.reason).toMatch(/stalled/);
    expect(wired.commands).toEqual([r.quick[0]]);
  }, 160_000);

  it('every --log write of a command output goes through logQuoted (run loop, stall, reruns, precheck, clean copy install)', () => {
    // r2: a postinstall or a precheck command could print gates.mjs's own NOT COMPLETED line too. Each `===== <what> =====`
    // section of the log holds a command's output; none may be written raw.
    const src = fs.readFileSync(GATES, 'utf8');
    const writes = src.split(/\r?\n/).filter((l) => /(?:append|write)FileSync\(logFile,.*=====/.test(l));
    expect(writes.length).toBeGreaterThanOrEqual(6);
    expect(writes.some((l) => l.includes('clean copy install'))).toBe(true);
    for (const l of writes) expect(l, l.trim()).toMatch(/=====\\n\$\{logQuoted\((?:r\.)?out\)\}/);
  });

  it("quotes a hung step's own NOT COMPLETED line in the log, so a stall (exit 3) never reads as a wait that gave up", () => {
    const r = run(
      {
        spoof:
          "console.log('NOT COMPLETED: the wait for a gate queue slot ran out'); process.stdout.write('x\\rNOT COMPLETED: again\\n  NOT COMPLETED: indented\\n'); setTimeout(() => {}, 120000);",
      },
      { noProgressMin: 2, evidence: true },
    );
    expect(r.status, r.out).toBe(3);
    expect(r.out).toMatch(/spoof\.js" +STALLED/);
    // The output is in the log, quoted; the readers of an exit 3 (mergeChecks notCompletedWhy: /^\s*NOT COMPLETED:/ per
    // line, receiveChecks waitGaveUp: /^NOT COMPLETED:/m) find no line of their own, in the log nor on stdout.
    expect(r.logText).toContain('> NOT COMPLETED: the wait for a gate queue slot ran out');
    for (const text of [r.logText, r.stdout]) {
      expect(text).not.toMatch(/^NOT COMPLETED:/m);
      expect(text.split(/\r?\n/).some((l) => /^\s*NOT COMPLETED:/.test(l))).toBe(false);
    }
    // A single stalled step, nothing after it: unverified today, with or without not_started.
    expect(BH.timeoutOnly({ entry: r.entry, log: r.logText }).only).toBe(true);
  }, 160_000);

  it('a red step before a stall keeps the run red (exit 1) and timeoutOnly says so', () => {
    const r = run(
      {
        red: "console.error('boom'); process.exit(1);",
        hang: "console.log('start'); setTimeout(() => {}, 120000);",
      },
      { noProgressMin: 2, evidence: true },
    );
    expect(r.out).toMatch(/hang\.js" +STALLED/);
    // The closing line's words are what lib/batchMerge.js STALL_LINE reads: keep them.
    expect(r.out).toMatch(/^RED: .* stalled \(no output for gates\.noProgressMin\)/m);
    expect(r.status, r.out).toBe(1);
    expect(BH.timeoutOnly({ entry: r.entry, log: r.logText }).only).toBe(false);
  }, 160_000);

  // GUARDS-STALL-ROW-1: `npm run test:guards` (scripts/test-phases.mjs runSteps) stops a silent step itself, and says so
  // with this line and exit 3 when it stood still twice.
  const GUARDS_LINE =
    'test:guards: STALLED: repo guards stood still twice, no output for 120 s (after a.test.mjs). No verdict: not green and not a failed test, so run it again';
  const says = (line: string, code: number) => `console.log(${JSON.stringify(line)}); process.exitCode = ${code};`;

  it('test:guards that stood still twice (its line and exit 3) is a STALLED row and exit 3, never red', () => {
    const r = run({ after: "console.log('should not start');" }, { noProgressMin: 0, evidence: true, guards: says(GUARDS_LINE, 3) });
    expect(r.out).toMatch(/^npm run test:guards +STALLED \d+ s: repo guards stood still twice, no output for 120 s \(after a\.test\.mjs\); it stopped itself, not completed, not red$/m);
    expect(r.out).toMatch(/^STALLED: npm run test:guards stalled .*1 not started after it/m);
    expect(r.out).not.toMatch(/^RED:|should not start/m);
    expect(r.status, r.out).toBe(3);
    // Receive and merge read it as not completed, as any stall.
    expect(r.entry?.timed_out_gates).toEqual(['npm run test:guards']);
    const t = BH.timeoutOnly({ entry: r.entry, log: r.logText });
    expect(t.only, t.reason).toBe(true);
  }, 160_000);

  it.each([
    ['the line with exit 1', says(GUARDS_LINE, 1)],
    ['exit 3 without the line', says('test:guards: repo guards RED in 2.0 s', 3)],
    ['the line, then a later verdict line', says(`${GUARDS_LINE}\ntest:guards: repo guards RED in 2.0 s`, 3)],
  ])('test:guards stays red: %s', (_what, guards) => {
    const r = run({}, { noProgressMin: 0, evidence: true, guards });
    expect(r.out).toMatch(/^npm run test:guards +RED/m);
    expect(r.out).not.toMatch(/^npm run test:guards +STALLED/m);
    expect(r.status, r.out).toBe(1);
    expect(BH.timeoutOnly({ entry: r.entry, log: r.logText }).only).toBe(false);
  }, 160_000);

  // STALL-NOT-RED-1: the full gate runs the guard tests through this command.
  it('node scripts/test-phases.mjs whose guard step stood still twice is a STALLED row and exit 3, never red', () => {
    const after = 'test-phases: the guard tests (npm run test:guards) stood still: no verdict; the consistency phase and the main suite were not started';
    const r = run({}, { noProgressMin: 0, evidence: true, phases: says(`${GUARDS_LINE}\n${after}`, 3) });
    expect(r.out).toMatch(/^node scripts\/test-phases\.mjs +STALLED \d+ s: repo guards stood still twice, .*not completed, not red$/m);
    expect(r.out).not.toMatch(/^RED:/m);
    expect(r.status, r.out).toBe(3);
    const t = BH.timeoutOnly({ entry: r.entry, log: r.logText });
    expect(t.only, t.reason).toBe(true);
  }, 160_000);

  it('node scripts/test-phases.mjs whose guard step exits 1 without a stall stays red', () => {
    const r = run({}, { noProgressMin: 0, evidence: true, phases: says('test:guards: the guard tests RED in 2.0 s', 1) });
    expect(r.out).toMatch(/^node scripts\/test-phases\.mjs +RED/m);
    expect(r.status, r.out).toBe(1);
    expect(BH.timeoutOnly({ entry: r.entry, log: r.logText }).only).toBe(false);
  }, 160_000);

  it.each(['npm test', 'node scripts/test-phases.mjs --consistency-only'])('only the exact command is read so: %s with the same line and exit 3 stays red', (phasesCommand) => {
    const r = run({}, { noProgressMin: 0, evidence: true, phases: says(GUARDS_LINE, 3), phasesCommand });
    expect(r.out).toMatch(new RegExp(`^${phasesCommand.replace(/\./g, '\\.')} +RED`, 'm'));
    expect(r.out).not.toMatch(/ STALLED \d+ s/);
    expect(r.status, r.out).toBe(1);
  }, 160_000);

  it('another command that prints the test:guards line and exits 3 stays red', () => {
    const r = run({ other: says(GUARDS_LINE, 3) }, { noProgressMin: 0, evidence: true });
    expect(r.out).toMatch(/other\.js" +RED/);
    expect(r.status, r.out).toBe(1);
  }, 160_000);

  it('lets a silent step whose process tree keeps using CPU run past the no-progress limit', () => {
    const r = run(
      {
        // No output for about 9 s, against a 6 s limit (2 minutes of 3 s), while one core is busy the whole time: the
        // check at 6 s, over a 3 s window, finds it busy and lets it run on. r1: 3 s windows, so ps's whole-second cputime
        // (Linux, macOS) still shows at least 2 s of CPU per window, far over the 5 % (0.15 s) that counts. SLEEPS-1: 9 s
        // (was 14 s, a second check at 12 s): one busy check past the limit proves it.
        crunch: "const end = Date.now() + 9000; let x = 0; while (Date.now() < end) x += Math.sqrt(x + 1); console.log('done ' + (x > 0));",
      },
      { noProgressMin: 2, minuteMs: 3000 },
    );
    expect(r.out).not.toContain('STALLED');
    expect(r.out).toMatch(/crunch\.js" +GREEN/);
    expect(r.status, r.out).toBe(0);
  }, 160_000);

  it('lets a step that keeps printing run to its end, past the no-progress limit', () => {
    const r = run(
      {
        busy:
          "let n = 0; const t = setInterval(() => { console.log(' \\u2713 a' + n + '.test.ts'); if (++n >= 15) { clearInterval(t); process.exit(0); } }, 200);",
      },
      { noProgressMin: 3 },
    );
    // About 3 s of output, a line every 0.2 s, against a 1.5 s limit: longer than the limit, never stopped.
    expect(r.out).not.toContain('STALLED');
    expect(r.out).toMatch(/busy\.js" +GREEN/);
    expect(r.out).toContain('ALL GREEN');
    expect(r.status, r.out).toBe(0);
  }, 160_000);

  it('gates.noProgressMin 0 turns the watchdog off', () => {
    // 1.5 s of silence: past the 1 s a 2-minute limit would allow.
    const r = run({ quiet: 'setTimeout(() => process.exit(0), 1500);' }, { noProgressMin: 0 });
    expect(r.out).not.toContain('STALLED');
    expect(r.status, r.out).toBe(0);
  }, 160_000);

  it('AUD-B2-3 (6a): a gate command gets QUEUE_EVIDENCE_LOCK only from a run that records evidence', () => {
    const seen = (worktree: boolean) => {
      const out = path.join(os.tmpdir(), `gate-watchdog-lock-${process.pid}-${worktree ? 'wt' : 'main'}.txt`);
      temporary.push(out);
      const body = `require('fs').writeFileSync(${JSON.stringify(out)}, process.env.QUEUE_EVIDENCE_LOCK ?? 'none');`;
      const r = run({ env: body }, { noProgressMin: 0, worktree, evidence: !worktree });
      expect(r.status, r.out).toBe(0);
      return fs.readFileSync(out, 'utf8');
    };
    // A track's own run (a linked worktree, no --evidence) holds no lock: no token.
    expect(seen(true)).toBe('none');
    // A recording run holds the lock: its commands carry the token, so a nested gates.mjs never waits for it.
    expect(seen(false)).toMatch(/^held:[0-9a-f]{16}$/);
  }, 160_000);

  it('AUD-B2-3 (8a): the guard pid is never killed once the guard has exited (a reused pid on Windows)', () => {
    const src = fs.readFileSync(GATES, 'utf8');
    const body = /function killTree\(child\) \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? '';
    // Checked before TR.killTree: on Windows nothing is killed, on POSIX only the group (never the bare-pid fallback).
    expect(body.indexOf('child.exitCode != null || child.signalCode != null')).toBeGreaterThanOrEqual(0);
    expect(body.indexOf('child.exitCode')).toBeLessThan(body.indexOf('TR.killTree'));
    expect(body).toMatch(/process\.platform === 'win32'\) return;/);
  });

  it('AUD-B2-3 (14g): the time log archives are read once per run (timeLogText), logRun included', () => {
    const src = fs.readFileSync(GATES, 'utf8');
    const reads = src.split(/\r?\n/).filter((l) => l.includes("timeLogArchive.js').readText("));
    // One in timeLogText (cached) and one in --health (a read-only command that runs no gate).
    expect(reads).toHaveLength(2);
    expect(reads.some((l) => l.includes('timeLogCache ='))).toBe(true);
    expect(src).toMatch(/TL\.gateAttempt\(`\$\{timeLogText\(\) \?\? ''\}\$\{timeLogOwnRows\}`/);
  });

  it('AUD-B2-3 (14g): logRun still counts earlier gate rows of the same branch as attempts', () => {
    const earlier = { event: 'gate', kind: 'quick', branch: 'develop' };
    const r = run({ ok: "console.log('ok');" }, { noProgressMin: 0, timeRows: [earlier, earlier, { ...earlier, kind: 'full' }] });
    expect(r.status, r.out).toBe(0);
    expect(r.row?.attempt).toBe(3);
  }, 160_000);

  it("AUD-B2-3 (11a): ravenseat.mjs reads a stall only from the wait runner's own line, never from the run's output", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js') as { stalledLine: (a: { what: string; id: string; stallSec: number }) => string };
    const src = fs.readFileSync(path.join(path.dirname(GATES), 'ravenseat.mjs'), 'utf8');
    const lit = /const STALL_MARK = \/(.*)\/([a-z]*);/.exec(src);
    expect(lit).toBeTruthy();
    const mark = new RegExp(lit![1], lit![2]);
    expect(mark.test(`${W.stalledLine({ what: 'ravenseat gates --quick (x)', id: 'gates-abc123', stallSec: 600 })}\n`)).toBe(true);
    // gates.mjs's own closing line and a command's output that starts with STALLED: are not the runner's marker.
    expect(mark.test('STALLED: `node hang.js` stalled (no output for gates.noProgressMin); not completed, the slot was freed (3 s)\n')).toBe(false);
    expect(mark.test('some output\nSTALLED: anything\n')).toBe(false);
  });
});
