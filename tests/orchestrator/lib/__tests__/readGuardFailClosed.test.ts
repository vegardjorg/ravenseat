// =============================================================
// readGuardFailClosed.test.ts: SEC-EASE-3A (owner 17.12, "As recommend" on SEC-EASE-3). The read guard fails closed
// whatever guards.onHookFailure says (a broken read guard must not let a private file reach an agent); the push and
// write guards follow the setting. Pure functions of lib/hookFailure.js: the onFailure value a vendored install gets
// (applyOnFailure, which setup writes) and the setting a guard's own error and timer paths read (settingFor).
// =============================================================
import { describe, it, expect } from 'vitest';

const HF = require('../../../../plugin/scripts/orchestrator/lib/hookFailure.js');

const GUARD = (script: string, onFailure?: string) => ({
  type: 'command',
  command: 'node',
  args: [`\${CLAUDE_PROJECT_DIR}/scripts/orchestrator/${script}`],
  ...(onFailure ? { onFailure } : {}),
});

/** A vendored install's hooks with the three guards, each with the given onFailure (or none). */
const installed = (onFailure?: string) => ({
  PreToolUse: [
    { matcher: 'Bash|PowerShell|Monitor', hooks: [GUARD('hook-push-guard.mjs', onFailure)] },
    { matcher: 'Write|Edit|NotebookEdit', hooks: [GUARD('hook-write-guard.mjs', onFailure)] },
    { matcher: 'Read', hooks: [GUARD('hook-read-guard.mjs', onFailure)] },
  ],
});

const byScript = (hooks: ReturnType<typeof installed>) =>
  Object.fromEntries(hooks.PreToolUse.flatMap((g) => g.hooks).map((h: any) => [HF.scriptOf(h), h.onFailure]));

describe('guards.onHookFailure allow (acceptance 1 and 2)', () => {
  it('a failing read-guard hook still denies: its hook gets onFailure "block"', () => {
    const h = installed();
    HF.applyOnFailure(h, 'allow');
    expect(byScript(h)['hook-read-guard.mjs']).toBe('block');
  });

  it('an older install whose read guard carries "continue" is put back to "block"', () => {
    const h = installed('continue');
    expect(HF.applyOnFailure(h, 'allow')).toEqual(['hook-read-guard.mjs (block)']);
    expect(byScript(h)['hook-read-guard.mjs']).toBe('block');
  });

  it('the push and write guard follow the setting: "continue"', () => {
    const h = installed('block');
    expect(HF.applyOnFailure(h, 'allow')).toEqual(['hook-push-guard.mjs', 'hook-write-guard.mjs']);
    expect(byScript(h)).toEqual({ 'hook-push-guard.mjs': 'continue', 'hook-write-guard.mjs': 'continue', 'hook-read-guard.mjs': 'block' });
  });

  it("the guards' own error and timer paths: the read guard reads block, push and write read allow", () => {
    const cfg = { guards: { onHookFailure: 'allow' } };
    expect(HF.settingFor('hook-read-guard.mjs', cfg)).toBe('block');
    expect(HF.settingFor('hook-push-guard.mjs', cfg)).toBe('allow');
    expect(HF.settingFor('hook-write-guard.mjs', cfg)).toBe('allow');
    expect(HF.FAIL_CLOSED).toEqual(['hook-read-guard.mjs']);
  });

  it('doctor does not flag a read guard that blocks under allow, but does flag one that continues', () => {
    expect(HF.mismatches(installed('block'), 'allow')).toEqual(['hook-push-guard.mjs', 'hook-write-guard.mjs']);
    const h = installed();
    HF.applyOnFailure(h, 'allow');
    expect(HF.doctorLine({ hooks: h, setting: 'allow', mode: 'vendored' })).toBeNull();
    const line = HF.doctorLine({ hooks: installed('continue'), setting: 'allow', mode: 'vendored' });
    expect(line.status).toBe('WARN');
    expect(line.message).toContain('hook-read-guard.mjs (want "block")');
    expect(line.message).not.toContain('hook-push-guard.mjs');
  });

  // KS-S56 (RV92 L2): wantFor directly, for every guard and both settings (applyOnFailure and mismatches use it).
  it('wantFor: the read guard wants "block" under both settings; push and write follow the setting', () => {
    expect(HF.wantFor('hook-read-guard.mjs', 'allow')).toBe('block');
    expect(HF.wantFor('hook-read-guard.mjs', 'block')).toBe('block');
    for (const s of ['hook-push-guard.mjs', 'hook-write-guard.mjs']) {
      expect(HF.wantFor(s, 'allow'), s).toBe('continue');
      expect(HF.wantFor(s, 'block'), s).toBe('block');
      expect(HF.wantFor(s, 'nonsense'), s).toBe('block');
      expect(HF.wantFor(s, undefined), s).toBe('block');
    }
  });

  it("the read guard's failure text does not point at the setting as the way past", () => {
    const t = HF.failureText({ script: 'hook-read-guard.mjs', cause: 'boom', mode: 'vendored' });
    expect(t).not.toMatch(/onHookFailure to "allow"/);
    expect(t).toMatch(/always blocks when it fails/);
  });
});

// The read guard's own deny paths (the budget timer and decideFailed) read the setting themselves. The 4 WIRE lines of
// KS-S51 make each "allow" early exit check FAIL_CLOSED, so they deny under allow too. This reads the guard's source (no
// spawn) and pins the line shape; the behaviour under allow is run for real (timer and decideFailed, spawned) in
// tests/orchestrator/__tests__/writeGuardFailClosed.test.ts (KS-S56).
describe("the read guard's own deny paths under allow (WIRE lines of KS-S51)", () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src: string = fs.readFileSync(
    path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'hook-read-guard.mjs'),
    'utf8',
  );
  const allowExits = src.split('\n').filter((l) => /mode === 'allow'/.test(l));

  it('the timer and decideFailed each have one allow exit, and each consults FAIL_CLOSED for the read guard', () => {
    expect(allowExits).toHaveLength(2);
    for (const l of allowExits) expect(l, l.trim()).toContain(".FAIL_CLOSED.includes('hook-read-guard.mjs')");
    expect(src).not.toMatch(/if \(mode === 'allow'\) (?:process\.exit\(0\)|return);/);
  });

  it('no deny reason tells the agent that allow lets such reads through', () => {
    expect(src).not.toContain('"allow" lets such reads through');
  });
});

describe('guards.onHookFailure block (acceptance 2)', () => {
  it('all three guards block, and every guard reads block', () => {
    const h = installed('continue');
    expect(HF.applyOnFailure(h, 'block')).toEqual(['hook-push-guard.mjs', 'hook-read-guard.mjs', 'hook-write-guard.mjs']);
    expect(Object.values(byScript(h))).toEqual(['block', 'block', 'block']);
    for (const s of HF.GUARD_SCRIPTS) expect(HF.settingFor(s, { guards: { onHookFailure: 'block' } }), s).toBe('block');
  });

  it('a missing or unknown setting reads as block for every guard', () => {
    for (const s of HF.GUARD_SCRIPTS) {
      expect(HF.settingFor(s, {}), s).toBe('block');
      expect(HF.settingFor(s, { guards: { onHookFailure: 'continue' } }), s).toBe('block');
    }
  });
});
