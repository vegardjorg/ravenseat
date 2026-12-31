// =============================================================
// readGuardFailClosed.test.ts: SEC-EASE-3A (owner 17.12, "As recommend" on SEC-EASE-3). The read guard fails closed
// whatever guards.onHookFailure says (a broken read guard must not let a private file reach an agent); the push and
// write guards follow the setting. Pure functions of lib/hookFailure.js: the onFailure value a vendored install gets
// (applyOnFailure, which setup writes) and what each guard gets for a config object (settingOf, wantFor, FAIL_CLOSED).
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

  it('from a config with allow: the read guard blocks, push and write continue', () => {
    const setting = HF.settingOf({ guards: { onHookFailure: 'allow' } });
    expect(setting).toBe('allow');
    expect(HF.wantFor('hook-read-guard.mjs', setting)).toBe('block');
    expect(HF.wantFor('hook-push-guard.mjs', setting)).toBe('continue');
    expect(HF.wantFor('hook-write-guard.mjs', setting)).toBe('continue');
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
    for (const s of HF.GUARD_SCRIPTS) expect(HF.wantFor(s, HF.settingOf({ guards: { onHookFailure: 'block' } })), s).toBe('block');
  });

  it('a missing or unknown setting reads as block for every guard', () => {
    for (const s of HF.GUARD_SCRIPTS) {
      expect(HF.wantFor(s, HF.settingOf({})), s).toBe('block');
      expect(HF.wantFor(s, HF.settingOf({ guards: { onHookFailure: 'continue' } })), s).toBe('block');
    }
  });
});

// TEST-CONSOLIDATE-2 (merged in): SEC-EASE-3 (owner 17.12, plans/security-friction-inventory-2026-12-17.md
// items 6, 9 and 10): calmer shipped defaults. The fix-round plateau check is off (the round cap stays), gitSurface warns
// instead of stopping, and a guard hook that itself fails lets the call through (guards.onHookFailure allow), while the
// push guard's no-require fallback still denies a forced push, a branch delete and --mirror.
// Why: every recorded plateau was false (FR-110, FR-137); a normal global core.editor stopped push-check (FR-13); a
// guard timeout blocked harmless calls although lib/pushGuardFallback.js already covers the irreversible pushes. Each
// case sets the value in a temporary queue.config.json; the lines marked "the shipped default" check the shipped default
// itself. The push-check path of acceptance 2 (spies on the git reads) is in guardDefaults.test.ts, an E2E file already.
// Nothing is mocked.
describe('SEC-EASE-3: calmer shipped defaults', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
  const FB = require('../../../../plugin/scripts/orchestrator/lib/pushGuardFallback.js') as any;
  const FP = require('../../../../plugin/scripts/orchestrator/lib/fixPlateau.js') as any;

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-ease-defaults-'));
  afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
  let n = 0;
  /** The config a project with this queue.config.json gets (full mode unless it says lite), past the process's buffer. */
  const configOf = (own: unknown = {}) => {
    const root = path.join(folder, `p${n++}`);
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(own));
    return QC.config({ root });
  };

  describe('acceptance 1: a failing guard hook lets a plain call through; the fallback still denies the irreversible pushes', () => {
    it('allow gives the guard hooks onFailure "continue"', () => {
      // the shipped default: onHookFailure
      expect([QC.STANDARD.guards.onHookFailure, HF.settingOf(configOf())]).toEqual(['allow', 'allow']);
      const setting = HF.settingOf(configOf({ guards: { onHookFailure: 'allow' } }));
      expect(setting).toBe('allow');
      expect(HF.onFailureFor(setting)).toBe('continue');
      // What setup writes into a vendored install's settings for the push guard (Bash, PowerShell, Monitor).
      const hooks = {
        PreToolUse: [
          { matcher: 'Bash|PowerShell|Monitor', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/scripts/orchestrator/hook-push-guard.mjs'], onFailure: 'block' }] },
        ],
      };
      expect(HF.applyOnFailure(hooks, setting)).toEqual(['hook-push-guard.mjs']);
      expect(hooks.PreToolUse[0].hooks[0].onFailure).toBe('continue');
    });

    it('block stays one setting away', () => {
      expect(HF.settingOf(configOf({ guards: { onHookFailure: 'block' } }))).toBe('block');
    });

    it('the guard\'s internal error: a plain Bash call gets no decision, a forced push, a delete and --mirror are denied', () => {
      const err = new Error('a module did not load');
      for (const plain of ['ls -la', 'git status', 'git push', 'git push -u origin feat-docs', 'npm run lint'])
        expect(FB.fallbackAnswer(plain, err), plain).toBeNull();
      for (const bad of ['git push --force origin main', 'git push -f origin main', 'git push origin --delete feat', 'git push --mirror backup', 'git push origin +main'])
        expect(FB.fallbackAnswer(bad, err), bad).toMatchObject({ decision: 'deny' });
    });
  });

  describe('acceptance 2: push-check with a global core.editor set warns and goes on', () => {
    it('warn in full mode and in lite; stop stays one setting away', () => {
      // the shipped default: gitSurface
      expect([QC.STANDARD.gitSurface, configOf().gitSurface, configOf({ mode: 'full' }).gitSurface]).toEqual(['warn', 'warn', 'warn']);
      expect(configOf({ mode: 'full', gitSurface: 'warn' }).gitSurface).toBe('warn');
      expect(configOf({ mode: 'lite' }).gitSurface).toBe('warn');
      expect(configOf({ gitSurface: 'stop' }).gitSurface).toBe('stop');
    });
  });

  // The real resume path (receive and resume through cli/run.mjs on a temporary queue) is in
  // tests/orchestrator/__tests__/redteam/fixPlateau-cli.test.ts ('SEC-EASE-3: the shipped config on the plateau pattern').
  describe('acceptance 3: a track on the plateau pattern gets another fix round until the round cap', () => {
    it('plateau check off; maxFixRounds stays 3; true turns it back on', () => {
      // the shipped default: fixPlateau
      expect([QC.STANDARD.fixPlateau, FP.plateauOn(configOf()), configOf().maxFixRounds]).toEqual([false, false, 3]);
      const cfg = configOf({ fixPlateau: false });
      expect(FP.plateauOn(cfg)).toBe(false);
      expect(cfg.maxFixRounds).toBe(3);
      expect(FP.plateauOn(configOf({ fixPlateau: true }))).toBe(true);
    });
  });
});
