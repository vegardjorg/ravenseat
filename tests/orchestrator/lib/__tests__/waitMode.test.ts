// =============================================================
// waitMode.test.ts: the wait mode's setup and texts (lib/waitMode.js), and that the instructions say how to use it.
//
// Locks: the default budget (280 s, under the 5 minute prompt cache), the cap (590 s), 0 and QUEUE_WAIT=off as off, the
// Bash timeout never over Claude Code's 600 s maximum, which commands use it, the setting in the registry (Advanced), and
// that the common track text and CLAUDE.queue.md tell agents to run these in the foreground and follow the RUNNING line.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const W = require('../../../../plugin/scripts/orchestrator/lib/waitMode.js');
const { STANDARD } = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
const REG = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');

describe('wait mode setup', () => {
  it('blocks 280 s (wait.blockSec retired, a leftover is ignored); QUEUE_WAIT=off and QUEUE_WAIT_BLOCK_SEC still apply', () => {
    expect(STANDARD.wait).toBeUndefined();
    expect(W.setupFrom({}, {}).blockSec).toBe(280);
    expect(W.setupFrom({ wait: { blockSec: 0 } }, {}).blockSec).toBe(280);
    expect(W.setupFrom({}, { QUEUE_WAIT_BLOCK_SEC: '900' }).blockSec).toBe(590);
    expect(W.setupFrom({}, { QUEUE_WAIT: 'off' }).blockSec).toBe(0);
    expect(W.setupFrom({}, { QUEUE_WAIT_BLOCK_SEC: '2' }).blockSec).toBe(2);
  });

  it('the Bash timeout covers the budget and never passes 600000 ms', () => {
    expect(W.bashTimeoutMs(280)).toBeGreaterThan(280_000);
    expect(W.bashTimeoutMs(280)).toBeLessThanOrEqual(300_000);
    expect(W.bashTimeoutMs(590)).toBe(600_000);
  });

  it('the hard cap is generous over the gate budgets, and the env overrides it', () => {
    expect(W.setupFrom({}, {}).hardSec).toBeGreaterThanOrEqual(2 * 900);
    expect(W.setupFrom({}, { QUEUE_WAIT_HARD_SEC: '5' }).hardSec).toBe(5);
  });

  // HEAVY-WAIT-SLICES-1, acceptance 4 (the terminal and the rules; the real CLI is in __tests__/heavyFlow.test.ts).
  it('heavy uses it only from a track, not in a terminal, with QUEUE_WAIT=off, inside another run or without a command', () => {
    const track = { command: 'heavy', args: ['--', 'npm', 'test'], isTTY: false, setup: { blockSec: 170 }, track: true, inside: false };
    expect(W.wanted(track)).toBe(true);
    expect(W.wanted({ ...track, track: false })).toBe(false);
    expect(W.wanted({ ...track, isTTY: true })).toBe(false);
    expect(W.wanted({ ...track, inside: true })).toBe(false);
    expect(W.wanted({ ...track, setup: { blockSec: 0 } })).toBe(false);
    expect(W.wanted({ ...track, args: [] })).toBe(false);
    // The words after -- are the command's own, never heavy's.
    expect(W.wanted({ ...track, args: ['--', 'x', '--help'] })).toBe(true);
    expect(W.wanted({ ...track, track: false, args: ['--', 'x', '--wait', 'heavy-abc', '--until-done'] })).toBe(false);
    expect(W.waitArgs({ args: ['--', 'x', '--until-done'] })).toMatchObject({ untilDone: false, args: ['--', 'x', '--until-done'] });
    // --wait <id> always waits.
    expect(W.wanted({ command: 'heavy', args: ['--wait', 'heavy-abc'], isTTY: true, setup: { blockSec: 0 } })).toBe(true);
    expect(W.insideRun({})).toBe(false);
    for (const k of [W.INSIDE_ENV, W.RUN_ENV, 'RAVENSEAT_GATE_PARENT']) expect(W.insideRun({ [k]: 'x' }), k).toBe(true);
    // The mark survives the scrubbed environment a done command gets, where QUEUE_WAIT=off is dropped.
    const { trackCodeEnv } = require('../../../../plugin/scripts/orchestrator/lib/gateEnv.js');
    expect(trackCodeEnv({ [W.INSIDE_ENV]: '1', QUEUE_WAIT: 'off' }).env).toMatchObject({ [W.INSIDE_ENV]: '1' });
  });

  // PL-FINDING-349 (a real worktree and the real CLI are in testRun.test.ts).
  it('test uses it only from a track, not in a terminal, with QUEUE_WAIT=off, inside another run or without arguments', () => {
    const track = { command: 'test', args: ['T', 'a.test.ts'], isTTY: false, setup: { blockSec: 280 }, track: true, inside: false };
    expect(W.wanted(track)).toBe(true);
    expect(W.wanted({ ...track, isTTY: true })).toBe(false);
    expect(W.wanted({ ...track, inside: true })).toBe(false);
    expect(W.wanted({ ...track, setup: { blockSec: 0 } })).toBe(false);
    expect(W.wanted({ ...track, args: [] })).toBe(false);
    expect(W.wanted({ ...track, isTTY: true, args: ['--wait', 'test-abc'] })).toBe(true);
  });

  it('a call from a track blocks 170 s, under the 180 s after which Claude Code moves a command to the background', () => {
    const track = { mainTree: 'C:/x', readSettings: () => ({ values: {} }) };
    expect(W.setupFrom({}, {}, track).blockSec).toBe(170);
    expect(W.setupFrom({}, { QUEUE_WAIT_BLOCK_SEC: '2' }, track).blockSec).toBe(2);
    expect(W.setupFrom({}, { QUEUE_WAIT: 'off' }, track).blockSec).toBe(0);
  });

  it('only gates, receive and merge use it, never --health, --help or a terminal', () => {
    const on = { blockSec: 280 };
    expect(W.wanted({ command: 'gates', args: ['--quick'], isTTY: false, setup: on })).toBe(true);
    expect(W.wanted({ command: 'receive', args: ['X-1'], isTTY: false, setup: on })).toBe(true);
    expect(W.wanted({ command: 'merge', args: ['X-1'], isTTY: false, setup: on })).toBe(true);
    expect(W.wanted({ command: 'gates', args: ['--health'], isTTY: false, setup: on })).toBe(false);
    expect(W.wanted({ command: 'gates', args: ['--help'], isTTY: false, setup: on })).toBe(false);
    expect(W.wanted({ command: 'gates', args: ['--quick'], isTTY: true, setup: on })).toBe(false);
    expect(W.wanted({ command: 'gates', args: ['--quick'], isTTY: false, setup: { blockSec: 0 } })).toBe(false);
    expect(W.wanted({ command: 'show', args: [], isTTY: false, setup: on })).toBe(false);
    // --wait <id> is always the wait mode, also from a terminal.
    expect(W.wanted({ command: 'gates', args: ['--wait', 'gates-x'], isTTY: true, setup: { blockSec: 0 } })).toBe(true);
  });

  it('the RUNNING line names the next command and the Bash timeout', () => {
    const line = W.runningLine({ what: 'ravenseat gates --quick', id: 'gates-abc', startedAt: '2026-11-13T10:00:00.000Z', command: 'gates', cli: 'ravenseat', blockSec: 280 });
    expect(line).toMatch(/^RUNNING: ravenseat gates --quick \(run gates-abc\), started .*10:00:00.*\. Next: ravenseat gates --wait gates-abc \(Bash timeout \d+\)$/);
  });

  // Salvaged from hard2ProcessKeys.test.ts (TC-1c): a new commit on the track must never attach to the old receive run.
  it('the run key of receive and merge includes the track tips; other commands keep the old key', () => {
    const crypto = require('node:crypto');
    const dir = require('node:os').tmpdir();
    const sha = 'a'.repeat(40);
    const folder = process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir);
    const old = (command: string, args: string[]) =>
      crypto.createHash('sha256').update(JSON.stringify([command, args, folder, sha])).digest('hex').slice(0, 24);
    expect(W.runKey({ command: 'gates', args: ['--quick'], cwd: dir, sha })).toBe(old('gates', ['--quick']));
    expect(W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha, trackTips: [] })).toBe(old('receive', ['A']));
    const tipOne = W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha, trackTips: ['b'.repeat(40)] });
    const tipTwo = W.runKey({ command: 'receive', args: ['A'], cwd: dir, sha, trackTips: ['c'.repeat(40)] });
    expect(tipOne).not.toBe(old('receive', ['A']));
    expect(tipOne).not.toBe(tipTwo);
    expect(W.runKey({ command: 'merge', args: ['A'], cwd: dir, sha, trackTips: [sha] })).not.toBe(old('merge', ['A']));
  });

  // GL-2 (12.12): the stuck sweep's `receive A` and the orchestrator's `receive A --scratchpad C:\...` started two runs.
  it('receive and merge key on the task id, without --scratchpad or path words; gates keeps its arguments', () => {
    const dir = require('node:os').tmpdir();
    const sha = 'a'.repeat(40);
    const key = (command: string, args: string[]) => W.runKey({ command, args, cwd: dir, sha, trackTips: [] });
    const bare = key('receive', ['HOOK-READ-1']);
    expect(key('receive', ['HOOK-READ-1', '--scratchpad', 'C:\\Users\\x\\scratchpad'])).toBe(bare);
    expect(key('receive', ['--scratchpad', '/tmp/s', 'HOOK-READ-1'])).toBe(bare);
    expect(key('receive', ['HOOK-READ-1', '--scratchpad=/tmp/s'])).toBe(bare);
    expect(key('merge', ['A', '--scratchpad', 'D:/s'])).toBe(key('merge', ['A']));
    expect(key('receive', ['OQ-LINE-REC'])).not.toBe(bare);
    expect(key('merge', ['A', '--resume'])).not.toBe(key('merge', ['A']));
    expect(key('gates', ['--cwd', 'C:\\w'])).not.toBe(key('gates', []));
  });

  // GL-2b: GL-2 dropped every word with a slash, so calls that differed only in such a word shared one run.
  it('receive and merge keep every argument with a slash that is not a --scratchpad value', () => {
    const dir = require('node:os').tmpdir();
    const sha = 'a'.repeat(40);
    const key = (command: string, args: string[]) => W.runKey({ command, args, cwd: dir, sha, trackTips: [] });
    expect(key('receive', ['A', '--result', 'RESULT DONE queue/MY-TASK'])).not.toBe(key('receive', ['A', '--result', 'RESULT DONE queue/OTHER']));
    expect(key('receive', ['A', 'queue/MY-TASK'])).not.toBe(key('receive', ['A']));
    expect(key('merge', ['A', '--done-cwd', 'C:/w/one'])).not.toBe(key('merge', ['A', '--done-cwd', 'C:/w/two']));
    expect(key('receive', ['A', 'queue/MY-TASK', '--scratchpad', 'C:\\s'])).toBe(key('receive', ['A', 'queue/MY-TASK']));
  });

  it('the sweep of old runs keeps 12 h and reads the folder at most every 15 min', () => {
    const os = require('node:os');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wait-sweep-'));
    const HOUR = 3_600_000;
    const now = Date.now();
    const plant = (id: string, ageMs: number) => {
      for (const ext of ['json', 'out', 'done.json']) {
        const f = path.join(folder, `${id}.${ext}`);
        fs.writeFileSync(f, ext.endsWith('json') ? JSON.stringify({ startedAt: new Date(now - ageMs).toISOString(), exit: 0 }) : 'x');
        fs.utimesSync(f, (now - ageMs) / 1000, (now - ageMs) / 1000);
      }
    };
    try {
      expect(W.KEEP_MS).toBe(12 * HOUR);
      plant('gates-old', 13 * HOUR);
      plant('gates-new', 1 * HOUR);
      expect(W.sweep(folder, { now })).toBe(true);
      expect(fs.existsSync(path.join(folder, 'gates-old.json'))).toBe(false);
      expect(fs.existsSync(path.join(folder, 'gates-new.json'))).toBe(true);
      // Within 15 min the next start does not read the folder: a run that has aged out stays until the next sweep.
      plant('gates-later', 13 * HOUR);
      expect(W.sweep(folder, { now: now + 10 * 60_000 })).toBe(false);
      expect(fs.existsSync(path.join(folder, 'gates-later.json'))).toBe(true);
      expect(W.sweep(folder, { now: now + 16 * 60_000 })).toBe(true);
      expect(fs.existsSync(path.join(folder, 'gates-later.json'))).toBe(false);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('is no setting any more (SETTINGS-CUT-B)', () => {
    expect(REG.rowFor('wait.blockSec')).toBeFalsy();
  });
});

// MERGE-REUSE-1 (owner 13.12): BATCH-S19's merge was ended by this hard cap (1.5 x 3600 + 900 = 6300 s) after a green gate,
// because the cap counted the time the run queued for the gate slot. The cap now adds the time credited by the gate
// queue's waits (lib/gateQueue.js creditWait), at most one more hardSec, and every reader of the cap follows it.
// HEAVY-WAIT-SLICES-1: a command line can hold a token (FOO=... npm test), and a run file is on disk.
describe('a heavy command in the run files', () => {
  it('is masked and cut short', () => {
    expect(W.shownCommand('API_KEY=fake-value npm test')).toBe('API_KEY=… npm test');
    expect(W.shownCommand('x'.repeat(500)).length).toBeLessThan(130);
  });
});

describe('MERGE-REUSE-1: the hard cap counts gate time, not time queued for the slot', () => {
  const os = require('node:os');
  const GQ = require('../../../../plugin/scripts/orchestrator/lib/gateQueue.js');

  it('the 6300 s cap is the one a 3600 s budget gives', () => {
    expect(W.setupFrom({ gates: { timeoutSec: 3600 } }, {}).hardSec).toBe(6300);
  });

  it('capSec adds the credited wait, at most one more hardSec; capLeftMs counts from the start', () => {
    expect(W.capSec(6300, 0)).toBe(6300);
    expect(W.capSec(6300, 1800)).toBe(8100);
    expect(W.capSec(6300, 99_999)).toBe(12_600);
    expect(W.capSec(6300, Number.NaN)).toBe(6300);
    expect(W.capSec(6300, -5)).toBe(6300);
    expect(W.capLeftMs({ startMs: 0, hardSec: 100, creditSec: 30, now: 120_000 })).toBe(10_000);
    expect(W.capLeftMs({ startMs: 0, hardSec: 100, creditSec: 0, now: 120_000 })).toBe(-20_000);
  });

  it('a run past its hard cap whose gate-queue wait covers it is running, not lost, and its meta carries the cap', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wait-credit-'));
    try {
      const id = 'merge-cred1';
      const start = Date.now();
      fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, command: 'merge', args: ['A'], startedAt: new Date(start).toISOString(), hardSec: 6300 }));
      fs.writeFileSync(path.join(folder, `${id}.pid`), String(process.pid));
      // 6300 s of gate time plus the 10 min lost margin plus a minute: lost without the credit.
      const later = start + (6300 + 600 + 60) * 1000;
      expect(W.runState(folder, id, { now: later }).lost).toBe(true);
      const creditFile = path.join(folder, `${id}.wait`);
      fs.writeFileSync(creditFile,`${30 * 60 * 1000}\n`);
      const s = W.runState(folder, id, { now: later });
      expect(s.running).toBe(true);
      expect(s.meta.hardSec).toBe(6300 + 1800);
      expect(GQ.creditSec(creditFile)).toBe(1800);
      // Past the cap with the credit, plus the margin: lost again.
      expect(W.runState(folder, id, { now: start + (8100 + 600 + 60) * 1000 }).lost).toBe(true);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('the instructions say how to wait', () => {
  it('the common track text and CLAUDE.queue.md: foreground, the named Bash timeout, RUNNING, no run_in_background', () => {
    // The common track text gets it from the Claude addendum (the core template stays client-neutral).
    const template = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/mission.js').missionAddendum().template.READING;
    const queue = fs.readFileSync(path.join(PLUGIN, 'CLAUDE.queue.md'), 'utf8');
    for (const text of [template, queue]) {
      expect(text).toMatch(/RUNNING/);
      expect(text).toMatch(/run_in_background/);
      expect(text).toMatch(/Bash timeout/);
    }
    // HEAVY-WAIT-SLICES-1, acceptance 7: the track text covers heavy, and the turn never ends on a background test run.
    const flat = template.replace(/\s+/g, ' ');
    expect(flat).toMatch(/`heavy` in the foreground with Bash timeout 600000, never `run_in_background`/);
    expect(flat).toMatch(/run its `Next:` command .*never end the turn on a background test run/);
  });
});

describe('a wait ends as soon as the run is done (rest4 item 8)', () => {
  // A wait on a run that is already done, or that becomes done while waiting, ends at once with its exit code, never
  // at the block budget. The budget here is 60 s; the test fails long before that if the wait sits it out.
  const os = require('node:os');
  const sink = { write: (_s: string, cb?: () => void) => (cb?.(), true) };
  const plant = (id: string) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-wait-done-'));
    fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ startedAt: new Date().toISOString(), what: 'gates' }));
    fs.writeFileSync(path.join(folder, `${id}.out`), 'out\n');
    fs.writeFileSync(path.join(folder, `${id}.pid`), String(process.pid));
    return folder;
  };

  it('already done: returns at once with the exit code', async () => {
    const folder = plant('gates-aaaa');
    try {
      fs.writeFileSync(path.join(folder, 'gates-aaaa.done.json'), JSON.stringify({ exit: 3 }));
      // Record what the wait prints, so the final read of the output after done is checked too.
      let printed = '';
      const out = { write: (s: string, cb?: () => void) => ((printed += s), cb?.(), true) };
      const t0 = Date.now();
      const r = await W.waitFor({ folder, id: 'gates-aaaa', blockSec: 60, stdout: out, stderr: sink });
      expect(r).toEqual({ done: true, exit: 3 });
      // Wall time on purpose: it catches a wait that sleeps a poll (or the 60 s budget) before it reads a done file
      // that is already there. Calm under 50 ms; 5 s is far over 2x that.
      expect(Date.now() - t0).toBeLessThan(5000);
      expect(printed).toContain('out\n');
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  it('done while waiting: returns within a poll, not at the budget', async () => {
    const folder = plant('gates-bbbb');
    setTimeout(() => fs.writeFileSync(path.join(folder, 'gates-bbbb.done.json'), JSON.stringify({ exit: 0 })), 300);
    const t0 = Date.now();
    const r = await W.waitFor({ folder, id: 'gates-bbbb', blockSec: 60, stdout: sink, stderr: sink });
    expect(r).toEqual({ done: true, exit: 0 });
    // Wall time on purpose: it catches a wait that only sees the done file at the 60 s block budget instead of the
    // next poll. Calm about 430 ms (the 300 ms timer plus a poll); 10 s is far over 2x that.
    expect(Date.now() - t0).toBeLessThan(10_000);
    fs.rmSync(folder, { recursive: true, force: true });
  }, 20_000);
});

// TOKEN-3: a backgrounded wait (`--wait <id> --until-done`, Bash run_in_background) lasts until the run ends and exits
// once with its result; the foreground wait keeps its block budget and exit 75; the RUNNING line names the background
// form when the prompt cache outlives 5 min. The block budget here is 1 s and the run takes about 2.5 s, so "longer
// than the budget" is the same case as a run over 280 s under the default budget.
describe('TOKEN-3: the backgrounded wait lasts until the run ends', () => {
  const os = require('node:os');
  const sink = { write: (_s: string, cb?: () => void) => (cb?.(), true) };
  const plant = (id: string) => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-until-done-'));
    const folder = W.runsFolder(data);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, command: 'gates', startedAt: new Date().toISOString(), what: 'ravenseat gates --quick' }));
    fs.writeFileSync(path.join(folder, `${id}.out`), 'out\n');
    fs.writeFileSync(path.join(folder, `${id}.pid`), String(process.pid));
    return { data, folder };
  };
  const setup = (more: object = {}) => ({ blockSec: 1, hardSec: 3600, stallSec: 1800, cacheTtlSec: 3600, ...more });
  const call = async (args: string[], data: string, more: object = {}) => {
    let printed = '';
    const stdout = { write: (s: string, cb?: () => void) => ((printed += s), cb?.(), true) };
    const code = await W.main({ command: 'gates', args, childArgv: [], setup: setup(more), cwd: data, dataFolder: data, cli: 'ravenseat', stdout, stderr: sink });
    return { code, printed };
  };

  it('the cache TTL: 1 h by default, 5 min with an API key, Bedrock or Vertex; a setting wins', () => {
    expect(W.cacheTtlFrom({}, {})).toBe(3600);
    expect(W.cacheTtlFrom({}, { ANTHROPIC_API_KEY: 'fake-key' })).toBe(300);
    expect(W.cacheTtlFrom({}, { CLAUDE_CODE_USE_BEDROCK: '1' })).toBe(300);
    expect(W.cacheTtlFrom({}, { CLAUDE_CODE_USE_VERTEX: '1' })).toBe(300);
    expect(W.cacheTtlFrom({}, { ANTHROPIC_API_KEY: '' })).toBe(3600);
    expect(W.cacheTtlFrom({ wait: { cacheTtlSec: 300 } }, {})).toBe(300);
    expect(W.cacheTtlFrom({ wait: { cacheTtlSec: 3600 } }, { ANTHROPIC_API_KEY: 'fake-key' })).toBe(3600);
    expect(W.cacheTtlFrom({ wait: { cacheTtlSec: 3600 } }, { QUEUE_CACHE_TTL_SEC: '300' })).toBe(300);
    expect(W.setupFrom({}, {})).toMatchObject({ stallSec: 1800, cacheTtlSec: 3600 });
    expect(W.setupFrom({ wait: { stallSec: 60 } }, { QUEUE_WAIT_STALL_SEC: '5' }).stallSec).toBe(5);
    expect(W.backgroundPays({ cacheTtlSec: 3600 })).toBe(true);
    expect(W.backgroundPays({ cacheTtlSec: 300 })).toBe(false);
  });

  // HEAVY-WAIT-SLICES-1, acceptance 6.
  it('the cache TTL of a call from a track is 5 min with subagentPromptCacheTtl 5m; the orchestrator and unreadable settings keep 1 h', () => {
    const read = (ttl: unknown) => ({ mainTree: 'C:/main', readSettings: () => ({ values: { subagentPromptCacheTtl: ttl } }) });
    expect(W.cacheTtlFrom({}, {}, read('5m'))).toBe(300);
    expect(W.backgroundPays(W.setupFrom({}, {}, read('5m')))).toBe(false);
    expect(W.cacheTtlFrom({}, {}, read('1h'))).toBe(3600);
    expect(W.cacheTtlFrom({}, {}, read(null))).toBe(3600);
    expect(W.cacheTtlFrom({ wait: { cacheTtlSec: 3600 } }, {}, read('5m'))).toBe(3600);
    // The orchestrator session: the settings are not even read.
    const never = () => {
      throw new Error('read');
    };
    expect(W.cacheTtlFrom({}, {}, { mainTree: null, readSettings: never })).toBe(3600);
    // Settings that cannot be read: the value of today.
    expect(W.cacheTtlFrom({}, {}, { mainTree: 'C:/main', readSettings: never })).toBe(3600);
    expect(W.cacheTtlFrom({}, { ANTHROPIC_API_KEY: 'fake-key' }, { mainTree: 'C:/main', readSettings: never })).toBe(300);
  });

  it('acceptance 3: the RUNNING line names the background form; the foreground Next: stays last and unchanged', () => {
    const o = { what: 'ravenseat gates --quick', id: 'gates-abc', startedAt: '2026-11-13T10:00:00.000Z', command: 'gates', cli: 'ravenseat', blockSec: 280 };
    const bg = W.runningLine({ ...o, background: true });
    expect(bg).toContain('In the background: ravenseat gates --wait gates-abc --until-done (Bash run_in_background');
    // The parse the flow tests and agents use still finds the foreground command.
    const m = /^RUNNING: .+, started .+\. Next: ravenseat (.+) \(Bash timeout (\d+)\)$/.exec(bg);
    expect(m?.[1]).toBe('gates --wait gates-abc');
    expect(W.runningLine(o)).not.toMatch(/until-done/);
    expect(W.wanted({ command: 'gates', args: ['--until-done'], isTTY: true, setup: { blockSec: 0 } })).toBe(true);
  });

  it('acceptance 1: --wait <id> --until-done on a run longer than the block budget exits once, with the final result', async () => {
    const { data, folder } = plant('gates-cccc');
    setTimeout(() => fs.writeFileSync(path.join(folder, 'gates-cccc.done.json'), JSON.stringify({ exit: 4 })), 2500);
    try {
      const t0 = Date.now();
      const { code, printed } = await call(['--wait', 'gates-cccc', '--until-done'], data);
      expect(code).toBe(4);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(2000);
      expect(printed).toContain('out\n');
      expect(printed).not.toMatch(/RUNNING/);
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  }, 20_000);

  it('acceptance 2: the foreground --wait keeps the block budget, exits 75 and prints both forms', async () => {
    const { data } = plant('gates-dddd');
    try {
      const t0 = Date.now();
      const { code, printed } = await call(['--wait', 'gates-dddd'], data);
      expect(code).toBe(75);
      // Wall time on purpose: it catches a foreground wait that ignores the 1 s block budget and keeps waiting on a run
      // that never ends. Calm about 1.05 s; 10 s is far over 2x that.
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(printed).toMatch(/RUNNING: .*In the background: ravenseat gates --wait gates-dddd --until-done .*Next: ravenseat gates --wait gates-dddd \(Bash timeout \d+\)/);
      // With a 5 min cache the 280 s cadence stays: the line names only the foreground form.
      const short = await call(['--wait', 'gates-dddd'], data, { cacheTtlSec: 300 });
      expect(short.code).toBe(75);
      expect(short.printed).not.toMatch(/until-done/);
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  }, 30_000);

  it('PL-FINDING-349: a test run longer than one step gives RUNNING and the exact next command, then the exit code of the run', async () => {
    const { data, folder } = plant('test-hhhh');
    const meta = { id: 'test-hhhh', command: 'test', startedAt: new Date().toISOString(), what: 'ravenseat test T a.test.ts', keyCwd: data };
    fs.writeFileSync(path.join(folder, 'test-hhhh.json'), JSON.stringify(meta));
    const test = async (id: string) => {
      let printed = '';
      const stdout = { write: (s: string, cb?: () => void) => ((printed += s), cb?.(), true) };
      const code = await W.main({ command: 'test', args: ['--wait', id], childArgv: [], setup: setup({ cacheTtlSec: 300 }), cwd: data, dataFolder: data, cli: 'ravenseat', stdout, stderr: stdout });
      return { code, printed };
    };
    try {
      const first = await test('test-hhhh');
      expect(first.code).toBe(W.RUNNING_EXIT);
      expect(first.printed).toMatch(/^RUNNING: ravenseat test T a\.test\.ts \(run test-hhhh\), started .+ UTC\. Next: ravenseat test --wait test-hhhh \(Bash timeout 21000\)$/m);
      // A call cut off before its RUNNING line never gave its id: the error names it.
      const none = await test('test-nosuchrun');
      expect(none.code).toBe(2);
      expect(none.printed).toContain('Running from this folder: test-hhhh.');
      fs.writeFileSync(path.join(folder, 'test-hhhh.done.json'), JSON.stringify({ exit: 7 }));
      expect((await test('test-hhhh')).code).toBe(7);
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  }, 20_000);

  it('a backgrounded wait on a run that prints nothing ends STALLED with exit 75, never green', async () => {
    const { data } = plant('gates-eeee');
    try {
      const { code, printed } = await call(['--wait', 'gates-eeee', '--until-done'], data, { stallSec: 1 });
      expect(code).toBe(75);
      expect(printed).toMatch(/STALLED: ravenseat gates --quick \(run gates-eeee\) printed nothing/);
      expect(printed).toMatch(/RUNNING: /);
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  }, 20_000);

  it('an interrupt ends the wait not done, and the shown offsets are saved so a restarted wait resumes', async () => {
    const { data, folder } = plant('gates-ffff');
    try {
      const signal = { aborted: false };
      setTimeout(() => (signal.aborted = true), 500);
      const r = await W.waitFor({ folder, id: 'gates-ffff', blockSec: 1, untilDone: true, signal, stdout: sink, stderr: sink, fromStart: true });
      expect(r).toEqual({ done: false, interrupted: true });
      expect(JSON.parse(fs.readFileSync(path.join(folder, 'gates-ffff.shown.json'), 'utf8')).out).toBe(4);
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  }, 20_000);

  // cicd-RV11 (review gap from TOKEN-3): the first-call flag, the signal handler in main and a resume through main.
  it('first call: --until-done is out of the arguments, the run key and the command the runner starts', () => {
    const w = W.waitArgs({ args: ['--quick', '--until-done'], childArgv: ['queue.mjs', 'gates', '--quick', '--until-done'] });
    expect(w).toEqual({ untilDone: true, args: ['--quick'], childArgv: ['queue.mjs', 'gates', '--quick'] });
    const key = (args: string[]) => W.runKey({ command: 'gates', args, cwd: os.tmpdir(), sha: 'abc', trackTips: [] });
    // The same key as the foreground call: a backgrounded first call attaches to a run already going, never a second one.
    expect(key(w.args)).toBe(key(['--quick']));
    expect(W.waitArgs({ args: ['--quick'] })).toEqual({ untilDone: false, args: ['--quick'], childArgv: [] });
  });

  // CLI-FRICTION-2: the pulse and the batch texts print `merge <id> --wait`.
  it('merge and receive: --wait without a value beside a task id is taken out; every other --wait stays a run id to look up', () => {
    const w = (command: string, args: string[]) => W.waitArgs({ command, args, childArgv: ['ravenseat.mjs', command, ...args] });
    for (const command of ['merge', 'receive']) {
      for (const [args, left] of [
        [['X-1', '--wait'], ['X-1']],
        [['--wait', '--scratchpad', 'C:/s', 'X-1'], ['--scratchpad', 'C:/s', 'X-1']],
        [['X-1', '--wait', '--resume'], ['X-1', '--resume']],
      ])
        expect(w(command, args), args.join(' ')).toEqual({ untilDone: false, args: left, childArgv: ['ravenseat.mjs', command, ...left] });
      expect(w(command, ['X-1', '--wait', '--until-done'])).toMatchObject({ untilDone: true, args: ['X-1'] });
      // A value, no task id (a flag's value is none), an empty value or two --wait: as before.
      for (const args of [['--wait', `${command}-ab1`], ['X-1', '--wait', `${command}-ab1`], ['--wait'], ['--scratchpad', 'temp', '--wait'], ['--batch', '--max', '5', '--wait'], ['X-1', '--wait', ''], ['X-1', '--wait', '--wait', 'y']])
        expect(w(command, args).args, args.join(' ')).toEqual(args);
    }
    expect(w('gates', ['X-1', '--wait']).args).toEqual(['X-1', '--wait']);
  });

  it('main: merge X --wait and receive X --wait join the live run for X; --wait <id> collects it; an unknown id exits 2', async () => {
    for (const command of ['merge', 'receive']) {
      const id = `${command}-hhhh`;
      const { data, folder } = plant(id);
      try {
        fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, command, startedAt: new Date().toISOString(), what: `ravenseat ${command} X-1` }));
        // The key `<command> X-1` itself gives here: no git repo, so no HEAD and no branch for X-1.
        fs.writeFileSync(path.join(folder, `key-${W.runKey({ command, args: ['X-1'], cwd: data, sha: null })}.run`), id);
        const main = async (args: string[]) => {
          let printed = '';
          const stdout = { write: (s: string, cb?: () => void) => ((printed += s), cb?.(), true) };
          const code = await W.main({ command, args, childArgv: [], setup: setup(), cwd: data, dataFolder: data, cli: 'ravenseat', stdout, stderr: stdout });
          return { code, printed };
        };
        const joined = await main(['X-1', '--wait']);
        expect(joined.printed).toContain(`ALREADY RUNNING: the same ravenseat ${command} X-1 is already running on this commit (run ${id}`);
        expect(joined.code).toBe(W.RUNNING_EXIT);
        fs.writeFileSync(path.join(folder, `${id}.done.json`), JSON.stringify({ exit: 4 }));
        expect((await main(['--wait', id])).code).toBe(4);
        const none = await main(['--wait', `${command}-nosuchrun`]);
        expect(none.code).toBe(2);
        expect(none.printed).toContain(`no run ${command}-nosuchrun`);
        expect((await main(['--wait'])).code).toBe(2);
      } finally {
        fs.rmSync(data, { recursive: true, force: true });
      }
    }
  }, 20_000);

  it('main: a signal ends the backgrounded wait with RUNNING (exit 75), removes its listeners, and a restarted call resumes the same run', async () => {
    const { EventEmitter } = require('node:events');
    const { data, folder } = plant('gates-gggg');
    const signals = new EventEmitter();
    try {
      let printed = '';
      const stdout = { write: (s: string, cb?: () => void) => ((printed += s), cb?.(), true) };
      const input = { command: 'gates', childArgv: [], setup: setup(), cwd: data, dataFolder: data, cli: 'ravenseat', stdout, stderr: sink, signals };
      setTimeout(() => signals.emit('SIGTERM'), 500);
      const first = await W.main({ ...input, args: ['--wait', 'gates-gggg', '--until-done'] });
      expect(first).toBe(W.RUNNING_EXIT);
      expect(printed).toContain('out\n');
      expect(printed).toMatch(/RUNNING: .*\(run gates-gggg\)/);
      for (const sig of W.SIGNALS) expect(signals.listenerCount(sig)).toBe(0);
      // The run goes on while nobody waits; the restarted call shows only what is new, then the result.
      fs.appendFileSync(path.join(folder, 'gates-gggg.out'), 'more\n');
      fs.writeFileSync(path.join(folder, 'gates-gggg.done.json'), JSON.stringify({ exit: 0 }));
      printed = '';
      const again = await W.main({ ...input, args: ['--wait', 'gates-gggg', '--until-done'] });
      expect(again).toBe(0);
      expect(printed).toBe('more\n');
    } finally {
      fs.rmSync(data, { recursive: true, force: true });
    }
  }, 20_000);
});

// RUN-STOP-1: stopRun ends a live run's tree (the kill is injected here: no process starts) and writes exit "stopped";
// a reused pid (the identity check says it is not the runner) is never killed; staleRuns finds the run a call on a moved
// tip supersedes. The real tree kill is in __tests__/receiveChecks.test.ts.
describe('RUN-STOP-1: stop a run by its id', () => {
  const os = require('node:os');
  const sink = { write: (_s: string, cb?: () => void) => (cb?.(), true) };
  const made: string[] = [];
  const plant = (id: string, meta: object = {}) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-'));
    made.push(folder);
    fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, command: 'receive', args: ['A'], what: 'ravenseat receive A', startedAt: new Date().toISOString(), hardSec: 3600, ...meta }));
    fs.writeFileSync(path.join(folder, `${id}.out`), '');
    fs.writeFileSync(path.join(folder, `${id}.pid`), '424242');
    return folder;
  };
  const cleanup = () => {
    for (const f of made.splice(0)) fs.rmSync(f, { recursive: true, force: true });
  };

  it('acceptance 1: a live run is killed by its pid, gets exit "stopped" with the reason, its key is free and a wait returns at once', async () => {
    try {
      const folder = plant('receive-aaaa');
      let live = true;
      const killed: number[] = [];
      const alive = () => live;
      const kill = (pid: number) => {
        killed.push(pid);
        live = false;
      };
      expect(W.runState(folder, 'receive-aaaa', { alive }).running).toBe(true);
      const r = W.stopRun({ folder, id: 'receive-aaaa', reason: 'botched', alive, kill });
      expect(r.stopped).toBe(true);
      expect(killed).toEqual([424242]);
      const done = JSON.parse(fs.readFileSync(path.join(folder, 'receive-aaaa.done.json'), 'utf8'));
      expect(done).toMatchObject({ exit: 'stopped', reason: 'botched' });
      // The done file frees the key: the run is over for every reader (startOrAttach attaches only to a running run).
      const s = W.runState(folder, 'receive-aaaa', { alive: () => true });
      expect(s).toMatchObject({ done: true, stopped: true, exit: 'stopped', reason: 'botched' });
      expect(W.liveRuns(folder, { alive: () => true })).toEqual([]);
      let err = '';
      const stderr = { write: (t: string, cb?: () => void) => ((err += t), cb?.(), true) };
      // No wall-clock bound (INSP-34): a wait that slept to its 60 s budget on a stopped run would hit the test timeout.
      const w = await W.waitFor({ folder, id: 'receive-aaaa', blockSec: 60, stdout: sink, stderr });
      expect(w).toEqual({ done: true, exit: 1, stopped: true });
      expect(err).toMatch(/^STOPPED: the run receive-aaaa was stopped \(botched\); it gave no result\. Not green\./);
      // Asked again: already stopped, nothing killed.
      expect(W.stopRun({ folder, id: 'receive-aaaa', alive, kill })).toMatchObject({ already: 'stopped' });
      expect(killed).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it('acceptance 2: a reused pid (pidIdentity says it is not the runner) is never killed', () => {
    try {
      const folder = plant('receive-bbbb');
      const killed: number[] = [];
      const r = W.stopRun({ folder, id: 'receive-bbbb', alive: () => false, kill: (pid: number) => killed.push(pid) });
      expect(r).toMatchObject({ already: 'lost' });
      expect(killed).toEqual([]);
      expect(fs.existsSync(path.join(folder, 'receive-bbbb.done.json'))).toBe(false);
      // The identity is asked once more right before the kill: alive for the state read, not the runner at the kill.
      let calls = 0;
      const flips = () => ++calls === 1;
      expect(W.stopRun({ folder, id: 'receive-bbbb', alive: flips, kill: (pid: number) => killed.push(pid) })).toMatchObject({ already: 'lost' });
      expect(killed).toEqual([]);
    } finally {
      cleanup();
    }
  });

  // Windows and macOS: holderAlive cannot see a start time there, so any living process with the number passes it.
  it.each([
    ['started later: another program has the number, so the run is lost and its key is free', () => Date.now() + 3_600_000, { already: 'lost' }, true],
    ['has a start time that cannot be read: it is not stopped, and that is said', () => NaN, { survived: true, unsure: true, pid: 424242 }, false],
  ])('a living holder that %s; nothing is ended', (_what, startTimeOf, answer, done) => {
    try {
      const folder = plant('receive-gggg');
      const killed: number[] = [];
      const kill = (pid: number, o: object) => W.killRunTree(pid, { ...o, platform: 'win32', killTree: (p: number) => killed.push(p) });
      const r = W.stopRun({ folder, id: 'receive-gggg', alive: () => true, startTimeOf, kill, goneMs: 0 });
      expect(killed).toEqual([]);
      expect(r).toMatchObject(answer);
      expect(r.stopped).toBeUndefined();
      expect(fs.existsSync(path.join(folder, 'receive-gggg.done.json'))).toBe(done);
      expect(W.liveRuns(folder, { alive: () => true })).toHaveLength(done ? 0 : 1);
      if (r.unsure) expect(W.survivedLine(r, 'receive-gggg')).toMatch(/^NOT STOPPED: .*start time of pid 424242 could not be read.*Nothing was ended/);
    } finally {
      cleanup();
    }
  });

  it('a holder with the start time of the run is ended; a result it wrote meanwhile stays when the number is another\'s', () => {
    try {
      const folder = plant('receive-hhhh');
      let live = true;
      const killed: number[] = [];
      const kill = (pid: number, o: object) => W.killRunTree(pid, { ...o, platform: 'win32', killTree: (p: number) => (killed.push(p), (live = false)) });
      expect(W.stopRun({ folder, id: 'receive-hhhh', alive: () => live, startTimeOf: () => Date.now(), kill })).toMatchObject({ stopped: true });
      expect(killed).toEqual([424242]);

      const other = plant('receive-iiii');
      const file = path.join(other, 'receive-iiii.done.json');
      const startTimeOf = () => (fs.writeFileSync(file, JSON.stringify({ exit: 0 })), Date.now() + 3_600_000);
      expect(W.stopRun({ folder: other, id: 'receive-iiii', alive: () => true, startTimeOf, kill })).toMatchObject({ already: 'finished', exit: 0 });
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ exit: 0 });
      expect(killed).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it('a finished run and an unknown id kill nothing', () => {
    try {
      const folder = plant('receive-cccc');
      fs.writeFileSync(path.join(folder, 'receive-cccc.done.json'), JSON.stringify({ exit: 0 }));
      const kill = () => {
        throw new Error('must not kill');
      };
      expect(W.stopRun({ folder, id: 'receive-cccc', alive: () => true, kill })).toMatchObject({ already: 'finished', exit: 0 });
      expect(W.stopRun({ folder, id: 'receive-zzzz', alive: () => true, kill })).toEqual({ unknown: true });
      expect(W.stopRun({ folder, id: '../x', alive: () => true, kill })).toEqual({ unknown: true });
    } finally {
      cleanup();
    }
  });

  it('AUD-B2-2 (8b): a runner that outlives the kill is reported, and no done file marks it stopped', () => {
    try {
      const folder = plant('receive-eeee');
      const killed: number[] = [];
      const r = W.stopRun({ folder, id: 'receive-eeee', reason: 'x', alive: () => true, kill: (pid: number) => killed.push(pid), goneMs: 0 });
      expect(r).toMatchObject({ survived: true, pid: 424242 });
      expect(r.stopped).toBeUndefined();
      expect(killed).toEqual([424242]);
      expect(fs.existsSync(path.join(folder, 'receive-eeee.done.json'))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('AUD-B2-2 (3): a result written while the pid check ran is not read as lost', () => {
    try {
      const folder = plant('receive-ffff');
      // The runner writes its done file and ends during alive(): the state is running (the next read has the result).
      const alive = () => {
        fs.writeFileSync(path.join(folder, 'receive-ffff.done.json'), JSON.stringify({ exit: 0 }));
        return false;
      };
      const s = W.runState(folder, 'receive-ffff', { alive });
      expect(s.lost).toBeUndefined();
      expect(s.running).toBe(true);
      expect(W.runState(folder, 'receive-ffff', { alive })).toMatchObject({ done: true, exit: 0 });
    } finally {
      cleanup();
    }
  });

  it('AUD-B2-2 (9b): a waiter whose lock was taken over stops beating and says so; one failed read is no loss', () => {
    let writes = 0;
    const write = () => {
      writes++;
    };
    expect(W.lockedBeat({ held: () => true, write })).toBe(true);
    expect(writes).toBe(1);
    // Taken over by a newer waiter: no write over its heartbeat, and the caller must stop.
    expect(W.lockedBeat({ held: () => false, write })).toBe(false);
    expect(writes).toBe(1);
    // One read that fails (a throw or a miss) and then sees its own token: still held.
    let n = 0;
    expect(W.lockedBeat({ held: () => ++n > 1, write })).toBe(true);
    expect(writes).toBe(2);
    // A write that fails is not a loss.
    expect(W.lockedBeat({ held: () => true, write: () => { throw new Error('disk'); } })).toBe(true);
  });

  it('one failed read of the auto-transitions lock never says the pulse step gave it back: only a missing file or another pid does', async () => {
    const { stepHoldsLock } = await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs');
    const fail = (code: string) => () => { throw Object.assign(new Error(`${code}: read`), { code }); };
    const own = () => JSON.stringify({ pid: 41, at: new Date().toISOString(), token: 'x' });
    // One look per read, as the waiter's 200 ms loop does: busy, not written yet, half written, readable, given back.
    const reads = [fail('EBUSY'), () => '', () => '{"pid":4', fail('EPERM'), own, fail('ENOENT')];
    expect(reads.map((read) => stepHoldsLock({ pid: 41, read }))).toEqual([true, true, true, true, true, false]);
    expect(stepHoldsLock({ pid: 42, read: own })).toBe(false);
  });

  it('the heartbeat says which waiter beats: only wait --pulse holds a review answer, a plain wait lets it through', async () => {
    const { heartbeat } = await import('../../../../plugin/scripts/orchestrator/cli/wait.mjs');
    const AR = require('../../../../plugin/scripts/orchestrator/lib/advReview.js');
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-beat-mode-'));
    made.push(folder);
    const at = new Date().toISOString();
    fs.writeFileSync(path.join(folder, 'adv-review.json'), JSON.stringify({ seq: 1, running: { id: 'AR-1', at, status: 'running', agents: { claude: { state: 'waiting', at, told: at, session: true } } } }));
    const mission = 'Read C:/q/assignment-claude.md and follow it. Adversarial review AR-1 of main, read-only.';
    const held = (pulse: boolean) => {
      fs.writeFileSync(path.join(folder, W.HEARTBEAT_FILE ?? 'wait-heartbeat.json'), JSON.stringify(heartbeat({ startedAt: at, pulse })));
      return AR.holdHandBack({ folder, mission, typeOf: () => 'reviewer-challenger' });
    };
    expect(heartbeat({ startedAt: at, pulse: false })).toMatchObject({ pid: process.pid, startedAt: at, mode: 'plain' });
    expect(held(false)).toBeNull();
    expect(held(true)).toMatch(/AR-1/);
    cleanup();
  });

  it('AUD-B2-2 (11c): a stopped run with unread output wakes nobody; a finished one still does', () => {
    const PR = require('../../../../plugin/scripts/orchestrator/lib/pulseRuns.js');
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-run-stop-data-'));
    made.push(data);
    const folder = W.runsFolder(data);
    fs.mkdirSync(folder, { recursive: true });
    const put = (id: string, done: object) => {
      fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, command: 'receive', args: ['A'], what: 'ravenseat receive A', startedAt: new Date().toISOString(), hardSec: 3600 }));
      fs.writeFileSync(path.join(folder, `${id}.out`), 'some output\n');
      fs.writeFileSync(path.join(folder, `${id}.done.json`), JSON.stringify(done));
    };
    try {
      put('receive-gggg', { exit: 'stopped', reason: 'superseded' });
      put('receive-hhhh', { exit: 0 });
      const { items } = PR.finishedRuns(data);
      expect(items.map((x: { id: string }) => x.id)).toEqual(['receive-hhhh']);
    } finally {
      cleanup();
    }
  });

  it('acceptance 3 (unit): staleRuns names a live receive of the same task on another tip, never the same tip or a run without one', () => {
    try {
      const folder = plant('receive-dddd', { keyCwd: '/repo', tips: ['a'.repeat(40)] });
      const live = { alive: () => true };
      const call = (tips: (string | null)[], more: object = {}) =>
        W.staleRuns({ folder, command: 'receive', args: ['A', '--scratchpad', 'C:\\s'], keyCwd: '/repo', tips, ...live, ...more });
      const moved = call(['b'.repeat(40)]);
      expect(moved.map((x: { id: string }) => x.id)).toEqual(['receive-dddd']);
      expect(W.staleLine(moved[0])).toBe(`STOPPED stale run receive-dddd (gated ${'a'.repeat(12)}, tip is now ${'b'.repeat(12)})`);
      expect(call(['a'.repeat(40)])).toEqual([]);
      expect(call([null])).toEqual([]);
      expect(W.staleRuns({ folder, command: 'receive', args: ['B'], keyCwd: '/repo', tips: ['b'.repeat(40)], ...live })).toEqual([]);
      expect(W.staleRuns({ folder, command: 'merge', args: ['A'], keyCwd: '/repo', tips: ['b'.repeat(40)], ...live })).toEqual([]);
      const old = plant('receive-eeee', { keyCwd: '/repo' });
      expect(W.staleRuns({ folder: old, command: 'receive', args: ['A'], keyCwd: '/repo', tips: ['b'.repeat(40)], ...live })).toEqual([]);
      // gates: only in a track worktree (linked), on a moved HEAD
      const g = plant('gates-ffff', { command: 'gates', args: ['--quick'], keyCwd: '/wt', sha: 'c'.repeat(40), linked: true });
      const gcall = (sha: string, linked: boolean) => W.staleRuns({ folder: g, command: 'gates', args: ['--quick'], keyCwd: '/wt', sha, linked, ...live });
      expect(gcall('d'.repeat(40), true).map((x: { id: string }) => x.id)).toEqual(['gates-ffff']);
      expect(gcall('c'.repeat(40), true)).toEqual([]);
      expect(gcall('d'.repeat(40), false)).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it('the POSIX tree kill signals the runner, every process below it and their groups, and nothing else', () => {
    const list = [
      { pid: 10, ppid: 1 },
      { pid: 11, ppid: 10 },
      { pid: 12, ppid: 11 },
      { pid: 20, ppid: 1 },
    ];
    expect(W.descendantsOf(10, list)).toEqual([11, 12]);
    const sent: number[] = [];
    W.killRunTree(10, { platform: 'linux', list: () => list, signal: (p: number) => sent.push(p) });
    expect(sent.sort((x, y) => x - y)).toEqual([-12, -11, -10, 10, 11, 12]);
    const win: number[] = [];
    W.killRunTree(10, { platform: 'win32', killTree: (p: number) => win.push(p) });
    expect(win).toEqual([10]);
  });
});
