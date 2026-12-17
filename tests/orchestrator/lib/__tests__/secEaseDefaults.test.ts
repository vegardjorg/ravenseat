// =============================================================
// secEaseDefaults.test.ts: SEC-EASE-3 (owner 17.12, plans/security-friction-inventory-2026-12-17.md items 6, 9 and 10):
// calmer shipped defaults. The fix-round plateau check is off (the round cap stays), gitSurface warns instead of
// stopping, and a guard hook that itself fails lets the call through (guards.onHookFailure allow), while the push
// guard's no-require fallback still denies a forced push, a branch delete and --mirror.
//
// Why: every recorded plateau was false (FR-110, FR-137); a normal global core.editor stopped push-check (FR-13); a
// guard timeout blocked harmless calls although lib/pushGuardFallback.js already covers the irreversible pushes.
// The defaults live in owner-protected files, so they land on main through WIRE lines. Each case here sets the new value
// in a temporary queue.config.json, so the branch is green on its own; the lines that check the shipped default itself
// ("the shipped default" markers below) are added by the same WIRE lines, next to the default they check.
// The push-check path of acceptance 2 (spies on the git reads) is in guardDefaults.test.ts, an E2E file already.
// Pure: no process is started and nothing is mocked.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const HF = require('../../../../plugin/scripts/orchestrator/lib/hookFailure.js') as any;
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
