// =============================================================
// mergeHooks.test.ts: hardened merge hooks (SEAM-4: argv-only, env allowlist, hold/fail/timeout/missing, async postPush).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const MH = require('../../../../plugin/scripts/orchestrator/lib/mergeHooks.js');
const OE = require('../../../../plugin/scripts/orchestrator/lib/outsideEnv.js');
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEnv.js');
const ML = require('../../../../plugin/scripts/orchestrator/lib/logic/merge.js');
const GL = require('../../../../plugin/scripts/orchestrator/lib/guardLog.js');
const MON = require('../../../../plugin/scripts/orchestrator/lib/logic/monitor.js');
/* eslint-enable @typescript-eslint/no-require-imports */

const basePayload = (step = 'preGate') =>
  MH.buildHookPayload({
    step,
    task: { id: 'T-1', class: 'K' },
    branch: 'queue/T-1',
    baseBranch: 'main',
    trackTip: 'aaaa1111',
    mergeCommit: 'bbbb2222',
    changedFiles: ['src/auth.ts'],
    root: process.cwd(),
  });

describe('AUD-B6-4 (verify-B 2.5): the pre-gate payload names the track tip', () => {
  it('pre-gate gets no merge commit, so its range is base..track tip and never empty', () => {
    // cli/merge/mergeSteps.mjs hookMergeCommit passes null for pre-gate (the merge has not happened yet).
    const p = MH.buildHookPayload({ step: 'preGate', baseBranch: 'main', trackTip: 'aaaa1111', mergeCommit: null });
    expect(p.merge_commit).toBeNull();
    expect(p.sha).toBe('aaaa1111');
    expect(p.merge_range).toBe('main..aaaa1111');
    // Before the fix HEAD (the base tip itself) came in as the merge commit: base..base, an empty range.
    const head = MH.buildHookPayload({ step: 'preGate', baseBranch: 'main', trackTip: 'aaaa1111', mergeCommit: 'main' });
    expect(head.merge_range).toBe('main..main');
  });
});

describe('lib/outsideEnv.js & lib/mergeHooks.js config hardening (SEAM-4)', () => {
  it('accepts argv arrays and rejects shell strings with a clear doctor message', () => {
    expect(OE.parseArgvCommand(null, 'merge.hooks.preGate')).toEqual({ ok: true, argv: null, error: null });
    expect(OE.parseArgvCommand(['node', 'check.mjs'], 'merge.hooks.preGate')).toEqual({ ok: true, argv: ['node', 'check.mjs'], error: null });
    const bad = OE.parseArgvCommand('node check.mjs', 'merge.hooks.preGate');
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('argv list');
    expect(MH.setupProblems({ preGate: 'echo hi', timeoutSec: 999 })).toEqual([
      expect.stringContaining('argv list'),
      expect.stringContaining('between 1 and 300'),
    ]);
    expect(MH.setupProblems({ preGate: ['node', '-e', '0'], timeoutSec: 60 })).toEqual([]);
  });

  it('strips secrets and internal Ravenseat/Queue vars from the hook environment', () => {
    const dirtyFrom = {
      PATH: process.env.PATH,
      RAVENSEAT_CLOUD_TOKEN: 'secret-token-1',
      RAVENSEAT_CLOUD_TOKEN_ALT: 'secret-token-2',
      RAVENSEAT_TRACK: 'T-99',
      RAVENSEAT_GUARD_META: '{"agent":"track"}',
      QUEUE_FOLDER: '/secret/queue',
      GITHUB_TOKEN: 'ghp_secret',
      GIT_DIR: '/wrong/.git',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
    };
    const env = MH.buildHookEnv(basePayload('preGate'), { from: dirtyFrom });
    expect(env.RAVENSEAT_TASK_ID).toBe('T-1');
    expect(env.RAVENSEAT_BASE).toBe('main');
    expect(env.RAVENSEAT_SHA).toBe('bbbb2222');
    expect(env.RAVENSEAT_MERGE_RANGE).toBe('main..bbbb2222');
    expect(env.RAVENSEAT_MERGE_STEP).toBe('preGate');
    for (const leaked of ['RAVENSEAT_CLOUD_TOKEN', 'RAVENSEAT_CLOUD_TOKEN_ALT', 'RAVENSEAT_TRACK', 'RAVENSEAT_GUARD_META', 'QUEUE_FOLDER', 'GITHUB_TOKEN', 'GIT_DIR', 'ANTHROPIC_API_KEY']) {
      expect(env[leaked], leaked).toBeUndefined();
    }
  });

  // CDX-AUTO-RECEIVE-1: a builder and the receive after it run the gates in this environment, so the tools must be found.
  it('keeps the plain tool names the gates keep, and only names the gates do not count as secret', () => {
    const names = ['CI', 'JAVA_HOME', 'ProgramData', 'SystemDrive', 'ProgramFiles(x86)', 'CommonProgramFiles(x86)', 'GOPATH', 'DOTNET_ROOT'];
    const from = Object.fromEntries(names.map((n) => [n, 'x']));
    expect(OE.outsideEnv({ from: { ...from, NPM_TOKEN: 'fake-token', JAVA_HOME_TOKEN: 'fake-token', MY_TOOL_HOME: 'x' } })).toEqual(from);
    for (const n of OE.TOOL_ALLOWLIST) expect(GE.dropReason(n, 'x'), n).toBeNull();
  });

  it('registers merge-hold in BLOCK_CODES and audits command-bearing config keys outside CLI', () => {
    expect(MON.BLOCK_CODES.some((b: { code: string }) => b.code === 'merge-hold')).toBe(true);
    const cfg = { merge: { hooks: { preGate: ['node', 'h.mjs'], postGate: null, postPush: null, timeoutSec: 60 } } };
    expect(GL.outsideCliFindings({ cfg, rows: [] }).map((x: { key: string }) => x.key)).toEqual(['merge.hooks.preGate']);
    expect(GL.outsideCliFindings({ cfg, rows: [{ event: 'setting-weakened', key: 'merge.hooks.preGate', to: ['node', 'h.mjs'] }] })).toEqual([]);
  });
});

describe('mergeHooks real execution red-team cases (pass, hold, fail, timeout, missing, env-leak, async postPush)', () => {
  it('pass (exit 0): delivers stdin JSON and exact 5 RAVENSEAT_* vars without leaking parent tokens', () => {
    const script =
      "const fs=require('fs');const d=JSON.parse(fs.readFileSync(0,'utf8'));" +
      "console.log(JSON.stringify({schema:d.schema,id:process.env.RAVENSEAT_TASK_ID,base:process.env.RAVENSEAT_BASE,sha:process.env.RAVENSEAT_SHA,range:process.env.RAVENSEAT_MERGE_RANGE,step:process.env.RAVENSEAT_MERGE_STEP,leak:process.env.RAVENSEAT_CLOUD_TOKEN??null,track:process.env.RAVENSEAT_TRACK??null}));";
    const cfg = { merge: { hooks: { preGate: [process.execPath, '-e', script], timeoutSec: 15 } } };
    const r = MH.runMergeHook('preGate', basePayload('preGate'), cfg, {
      envFrom: { ...process.env, RAVENSEAT_CLOUD_TOKEN: 'leaked', RAVENSEAT_TRACK: 'bad' },
    });
    expect(r.ok).toBe(true);
    expect(r.outcome).toBe('pass');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual({
      schema: 'ravenseat.mergeHook.v1',
      id: 'T-1',
      base: 'main',
      sha: 'bbbb2222',
      range: 'main..bbbb2222',
      step: 'preGate',
      leak: null,
      track: null,
    });
  });

  it('hold (exit 2): returns hold outcome and cuts long stdout to a sane owner question', () => {
    const cfg = { merge: { hooks: { preGate: [process.execPath, '-e', "console.log('Approve auth diff: ' + 'x'.repeat(600)); process.exit(2);"], timeoutSec: 15 } } };
    const r = MH.runMergeHook('preGate', basePayload('preGate'), cfg);
    expect(r.ok).toBe(false);
    expect(r.outcome).toBe('hold');
    expect(r.code).toBe(2);
    const q = MH.holdQuestionText(r.stdout, { step: 'preGate', taskId: 'T-1' });
    expect(q.startsWith('Approve auth diff:')).toBe(true);
    expect(q.length).toBeLessThanOrEqual(MH.MAX_HOLD_TEXT);
  });

  it('fail (exit 1) and missing command: both fail cleanly', () => {
    const failCfg = { merge: { hooks: { postGate: [process.execPath, '-e', "console.error('bad'); process.exit(1);"], timeoutSec: 15 } } };
    const f = MH.runMergeHook('postGate', basePayload('postGate'), failCfg);
    expect(f.ok).toBe(false);
    expect(f.outcome).toBe('fail');
    expect(f.code).toBe(1);

    const missingCfg = { merge: { hooks: { preGate: ['definitely-not-a-real-binary-xyz-999'], timeoutSec: 15 } } };
    const m = MH.runMergeHook('preGate', basePayload('preGate'), missingCfg);
    expect(m.ok).toBe(false);
    expect(m.outcome).toBe('fail');
    expect(m.out).toContain('failed to start');
  });

  it('timeout: kills a sleeping hook within its configured timeoutSec', () => {
    const cfg = { merge: { hooks: { preGate: [process.execPath, '-e', 'setTimeout(() => {}, 60000);'], timeoutSec: 1 } } };
    const t0 = Date.now();
    const r = MH.runMergeHook('preGate', basePayload('preGate'), cfg);
    const elapsed = Date.now() - t0;
    expect(r.ok).toBe(false);
    expect(r.outcome).toBe('fail');
    expect(r.timedOut).toBe(true);
    expect(r.code).toBe(124);
    expect(elapsed).toBeLessThan(10_000);
  }, 15_000);

  it('postPush runs asynchronously and never blocks the caller', () => {
    const cfg = { merge: { hooks: { postPush: [process.execPath, '-e', 'setTimeout(() => {}, 5000);'], timeoutSec: 2 } } };
    const t0 = Date.now();
    const r = MH.runPostPushAsync(basePayload('postPush'), cfg);
    expect(r.started).toBe(true);
    // Wall time on purpose: it catches a postPush run in the caller's thread (spawnSync), which waits for the hook's
    // 2 s timeout. Calm about 10 ms; 1.5 s is far over 2x that and still under the 2 s timeout.
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('mergePlan and executeMerge run pre-gate/post-gate in order and pause cleanly on exit 2', () => {
    const plan = ML.mergePlan({
      o: { id: 'T-1' },
      changedFiles: ['src/a.ts'],
      withoutFill: true,
      mergeHooks: { preGate: true, postGate: true },
    });
    // SEAM fix: preGate runs on the track tip before the merge commit, so a hold leaves the base untouched.
    expect(plan.step).toEqual(['pre-gate', 'merge', 'gates', 'post-gate', 'done']);
    const ran: string[] = [];
    const res = ML.executeMerge({
      plan,
      base: 'main',
      currentBranch: 'main',
      dirty: [],
      run: ({ step }: { step: string }) => {
        ran.push(step);
        if (step === 'pre-gate') return { code: 2, out: 'Needs security review', stdout: 'Needs security review' };
        return { code: 0, out: 'ok' };
      },
    });
    expect(res.ok).toBe(false);
    expect(res.hold).toBe(true);
    expect(res.stop.step).toBe('pre-gate');
    expect(ran).toEqual(['pre-gate']);
  });
});
