// =============================================================
// trackLauncher.test.ts: tracks.launch seam (HL-0 & SEAM-5: argv-only, RAVENSEAT_LAUNCH_FILE, env allowlist, cloud mode, liveness).
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const TL = require('../../../../plugin/scripts/orchestrator/lib/trackLauncher.js');
const AT = require('../../../../plugin/scripts/orchestrator/lib/logic/attempt.js');
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

const mkTemp = () => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-launcher-')));
  temps.push(d);
  return d;
};

describe('lib/trackLauncher.js (SEAM-5)', () => {
  it('validates argv-only config and rejects shell strings', () => {
    expect(TL.setupProblems({ launch: 'node launch.mjs' })).toEqual([expect.stringContaining('argv list')]);
    expect(TL.setupProblems({ launch: ['node', 'launch.mjs'], launchTimeoutSec: 60, launchRoles: ['track', 'reviewer'] })).toEqual([]);
    expect(TL.setupProblems({ launchRoles: ['invalid'] })).toEqual([expect.stringContaining('tracks.launchRoles')]);
    expect(TL.isEnabled({ tracks: { launch: ['node', 'x.mjs'], launchRoles: ['track', 'reviewer'] } }, 'reviewer')).toBe(true);
    expect(TL.isEnabled({ tracks: { launch: ['node', 'x.mjs'] } }, 'reviewer')).toBe(false);
  });

  it('writes RAVENSEAT_LAUNCH_FILE, passes opt-in launchEnvPass, and strips secrets/internal vars', () => {
    const dir = mkTemp();
    const script =
      "const fs=require('fs');const f=process.env.RAVENSEAT_LAUNCH_FILE;const d=JSON.parse(fs.readFileSync(f,'utf8'));" +
      "console.log(JSON.stringify({pid:12345,sessionId:'sess-1',sessionUrl:'https://example.invalid/s/1',note:d.schema+'|'+process.env.RAVENSEAT_LAUNCH_MODE+'|'+(process.env.MY_PROVIDER_KEY??'none')+'|'+(process.env.RAVENSEAT_CLOUD_TOKEN??'clean')+'|'+(process.env.RAVENSEAT_TRACK??'clean')}));";
    const cfg = {
      tracks: {
        launch: [process.execPath, '-e', script],
        launchTimeoutSec: 15,
        launchEnvPass: ['MY_PROVIDER_KEY', 'RAVENSEAT_CLOUD_TOKEN', 'QUEUE_FOLDER'],
      },
    };
    const payload = TL.buildLaunchPayload(
      { task_id: 'T1', track_id: 'T1', class: 'K', model: 'gpt-5', effort: 'high', branch: 'queue/T1', prompt_file: path.join(dir, 'prompt-T1.md') },
      { root: dir, scratchpad: dir, worktree: dir, mode: 'cloud', role: 'track' },
    );
    const res = CL.launchThroughClient(payload, cfg, {
      root: dir,
      launchDir: dir,
      envFrom: { ...process.env, MY_PROVIDER_KEY: 'allowed-key', RAVENSEAT_CLOUD_TOKEN: 'must-strip', RAVENSEAT_TRACK: 'must-strip', QUEUE_FOLDER: 'must-strip' },
    });
    expect(res.ok, res.error ?? '').toBe(true);
    expect(res.pid).toBe(12345);
    expect(res.sessionId).toBe('sess-1');
    expect(res.sessionUrl).toBe('https://example.invalid/s/1');
    expect(res.note).toBe('ravenseat.launch.v1|cloud|allowed-key|clean|clean');
    expect(fs.existsSync(res.launchFile)).toBe(true);
  });

  it('CLIENT-AUDIT-FIX-1: the payload report is the caller\'s, else the descriptor\'s own (the attempt\'s path receive reads), else the track folder', () => {
    const own = path.join('/s', 'T1', 'a2', 'track-result.md');
    const d = { task_id: 'T1', track_id: 'T1-r1', attempt_id: 'a2', client: 'codex', class: 'U', report_file: own };
    expect(TL.buildLaunchPayload(d, { scratchpad: '/s' }).report_file).toBe(own);
    expect(TL.buildLaunchPayload(d, { scratchpad: '/s', reportFile: '/given.md' }).report_file).toBe('/given.md');
    expect(TL.buildLaunchPayload({ ...d, report_file: undefined }, { scratchpad: '/s' }).report_file).toBe(path.join('/s', 'T1-r1', 'track-result.md'));
    // SCRATCH-OUT-TEMP: the one folder outside the worktree the run may write in.
    expect(TL.buildLaunchPayload(d, { scratchpad: '/s' }).work_folder).toBe(path.join('/s', 'T1-r1'));
    expect(TL.buildLaunchPayload(d, {}).work_folder).toBeNull();
  });

  it('HOST-WORK-1: the payload says what the task hands in, so a run without a commit can be told from a report task', () => {
    expect(TL.buildLaunchPayload({ task_id: 'T1', class: 'U', delivery: 'report' }).delivery).toBe('report');
    expect(TL.buildLaunchPayload({ task_id: 'T1', class: 'K' }).delivery).toBeNull();
  });

  it('kills a timed-out launcher and reports failure cleanly so caller can roll back', () => {
    const dir = mkTemp();
    const cfg = { tracks: { launch: [process.execPath, '-e', 'setTimeout(() => {}, 60000);'], launchTimeoutSec: 1 } };
    const payload = TL.buildLaunchPayload({ task_id: 'T2', class: 'K' }, { root: dir, scratchpad: dir });
    const res = TL.launchTrack(payload, cfg, { root: dir, launchDir: dir });
    expect(res.ok).toBe(false);
    expect(res.timedOut).toBe(true);
    expect(res.code).toBe(124);
    // Its agent may run: the caller must not say for certain that nothing started.
    expect(res).toMatchObject({ ran: true, unclear: true });
  }, 15_000);

  // PLUGIN-DECIDE-2: `ran` = the program's process started, so it may have started its agent; `unclear` = no exit status says so.
  it('says whether the program ran at all, and whether its end is certain', () => {
    const dir = mkTemp();
    const go = (launch: unknown, launchDir = dir) =>
      TL.launchTrack(TL.buildLaunchPayload({ task_id: 'T3', class: 'K' }, { root: dir, scratchpad: dir }), { tracks: { launch } }, { root: dir, launchDir });
    expect(go([process.execPath, '-e', 'process.exit(4)'])).toMatchObject({ ok: false, code: 4, ran: true, unclear: false });
    expect(go([process.execPath, '-e', ''])).toMatchObject({ ok: true, ran: true, unclear: false });
    expect(go(['no-such-program-here'])).toMatchObject({ ok: false, ran: false, unclear: false });
    expect(go(null)).toMatchObject({ ok: false, ran: false, unclear: false });
    expect(go('node x.mjs')).toMatchObject({ ok: false, ran: false, unclear: false });
    const file = path.join(dir, 'a-file');
    fs.writeFileSync(file, '');
    expect(go([process.execPath, '-e', ''], file)).toMatchObject({ ok: false, ran: false, unclear: false });
  });

  it('launcherHold: the one rule for every automatic merge, on the task and not on what the config starts now', () => {
    const at = '2026-12-23T12:00:00.000Z';
    const held = [{ attempts: [{ launched: { at, mode: 'local' } }, { state: 'ended' }] }, TL.markStarted({ id: 'C' }, { now: at, mode: 'cloud' })];
    expect(held[1]).toEqual({ id: 'C', launcher_started: { at, mode: 'cloud' } });
    for (const o of held) {
      for (const config of [{}, null, { tracks: { autoMerge: 'on' } }, { tracks: { launch: null, autoMerge: false } }]) expect(TL.launcherHold(config, o)).toMatch(/^a launcher started it/);
      expect(TL.launcherHold({ tracks: { autoMerge: true } }, o)).toBeNull();
    }
    for (const o of [{}, null, { attempts: [{ state: 'ended', outcome: 'launch-failed' }] }]) expect(TL.launcherHold({}, o)).toBeNull();
  });

  it('markLaunched & markLaunchFailed manage attempt state', () => {
    const reserved = [{ id: 'a1', state: 'reserved', round: 0, reserved: '2026-12-08T10:00:00.000Z' }];
    const running = AT.markLaunched(reserved, { attemptId: 'a1', now: new Date().toISOString(), pid: 999999, sessionId: 'ext-1', mode: 'local', role: 'track' });
    expect(running[0]).toMatchObject({ state: 'running', session_id: 'ext-1', launched: { pid: 999999, mode: 'local', role: 'track' } });

    const failed = AT.markLaunchFailed(reserved, { attemptId: 'a1', now: '2026-12-08T10:01:00.000Z' });
    expect(failed[0]).toMatchObject({ state: 'ended', outcome: 'launch-failed' });
  });

  // LIVE-WIRE (PL-FINDING-8): launchedLiveness had no caller outside this test, so nothing ever judged a launched
  // track by it. The GONE check (lib/trackActivity.js goneAttempts, lib/logic/attempt.js goneAgent) is where it would
  // belong, and that is a design change of its own (a third gone sign, its line and resume text), so it was removed.
  // The launch still records pid and heartbeat_file on the attempt (markLaunched) for that later check.
  it('has no launchedLiveness export (removed: no caller)', () => {
    expect('launchedLiveness' in TL).toBe(false);
  });
});
