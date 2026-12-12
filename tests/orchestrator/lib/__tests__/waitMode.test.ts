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
  it('blocks 280 s by default, at most 590 s; 0 and QUEUE_WAIT=off turn it off', () => {
    expect(STANDARD.wait.blockSec).toBe(280);
    expect(W.setupFrom({}, {}).blockSec).toBe(280);
    expect(W.setupFrom({ wait: { blockSec: 900 } }, {}).blockSec).toBe(590);
    expect(W.setupFrom({ wait: { blockSec: 0 } }, {}).blockSec).toBe(0);
    expect(W.setupFrom({ wait: { blockSec: 'x' } }, {}).blockSec).toBe(280);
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

  it('is an Advanced setting under gates', () => {
    const row = REG.rowFor('wait.blockSec');
    expect(row).toMatchObject({ level: 'advanced', category: 'gates', type: 'integer' });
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
    expect(Date.now() - t0).toBeLessThan(10_000);
    fs.rmSync(folder, { recursive: true, force: true });
  }, 20_000);
});
