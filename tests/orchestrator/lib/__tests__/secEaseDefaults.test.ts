// =============================================================
// secEaseDefaults.test.ts: SEC-EASE-3 (owner 17.12, plans/security-friction-inventory-2026-12-17.md items 6, 9 and 10):
// calmer shipped defaults. The fix-round plateau check is off (the round cap stays), gitSurface warns instead of
// stopping, and a guard hook that itself fails lets the call through (guards.onHookFailure allow), while the push
// guard's no-require fallback still denies a forced push, a branch delete and --mirror.
//
// Why: every recorded plateau was false (FR-110, FR-137); a normal global core.editor stopped push-check (FR-13); a
// guard timeout blocked harmless calls although lib/pushGuardFallback.js already covers the irreversible pushes.
// Each case reads the defaults as a project with an empty queue.config.json gets them (QC.config on a temporary root).
// No process is started; the git reads of lib/gitSurfaceBaseline.js are replaced with spies.
// =============================================================
/* e2e-ok: vi.spyOn replaces the config and the git reads behind push-check's gitSurface check, so no git process runs */
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const HF = require('../../../../plugin/scripts/orchestrator/lib/hookFailure.js') as any;
const FB = require('../../../../plugin/scripts/orchestrator/lib/pushGuardFallback.js') as any;
const FP = require('../../../../plugin/scripts/orchestrator/lib/fixPlateau.js') as any;
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js') as any;
const GB = require('../../../../plugin/scripts/orchestrator/lib/gitSurfaceBaseline.js') as any;
const GX = require('../../../../plugin/scripts/orchestrator/lib/gitExecSurface.js') as any;

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-ease-defaults-'));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());
let n = 0;
/** The config a project with this queue.config.json gets (full mode unless it says lite), past the process's buffer. */
const configOf = (own: unknown = {}) => {
  const root = path.join(folder, `p${n++}`);
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'queue.config.json'), JSON.stringify(own));
  return QC.config({ root });
};

describe('acceptance 1: a failing guard hook lets a plain call through; the fallback still denies the irreversible pushes', () => {
  it('the shipped default is allow, which the guard hooks get as onFailure "continue"', () => {
    expect(QC.STANDARD.guards.onHookFailure).toBe('allow');
    const setting = HF.settingOf(configOf());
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
  it('the shipped default is warn, in full mode and in lite; stop stays one setting away', () => {
    expect(QC.STANDARD.gitSurface).toBe('warn');
    expect(configOf().gitSurface).toBe('warn');
    expect(configOf({ mode: 'full' }).gitSurface).toBe('warn');
    expect(configOf({ mode: 'lite' }).gitSurface).toBe('warn');
    expect(configOf({ gitSurface: 'stop' }).gitSurface).toBe('stop');
  });

  it('a core.editor that is not in the accepted baseline: one WARNING line, and the check push-check stops on gives null', () => {
    const data = path.join(folder, `surface${n++}`);
    const repo = path.join(folder, `repo${n++}`);
    const hooksDir = path.join(repo, '.git', 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    const before = { hooksDir, hooks: {}, config: { 'user.name': ['someone'] } };
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'git-surface.json'), JSON.stringify({ v: 1, ...GB.toBaseline(before), accepted_at: '2026-12-01T00:00:00.000Z', by: 'first use' }));
    const cfg = configOf();
    vi.spyOn(QC, 'config').mockReturnValue(cfg);
    vi.spyOn(GX, 'gitOut').mockReturnValue('');
    vi.spyOn(GX, 'readSurface').mockReturnValue({ ...before, config: { ...before.config, 'core.editor': ['code --wait'] } });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});

    // push-check.mjs: `const surfaceDrift = GB.stopDetail(...)`; null means it goes on to the push checks.
    expect(GB.mode()).toBe('warn');
    expect(GB.stopDetail(data, repo, { ravenseat: 'ravenseat' })).toBeNull();
    const lines = err.mock.calls.map((c) => String(c[0]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^WARNING \(gitSurface is warn, nothing stopped\): git hooks or config differ from the accepted baseline/);
    expect(lines[0]).toContain('core.editor');
  });

  it('the same difference with gitSurface stop still stops (the setting decides, not the change)', () => {
    const data = path.join(folder, `surface${n++}`);
    const repo = path.join(folder, `repo${n++}`);
    const hooksDir = path.join(repo, '.git', 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    const before = { hooksDir, hooks: {}, config: {} };
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data, 'git-surface.json'), JSON.stringify({ v: 1, ...GB.toBaseline(before), accepted_at: '2026-12-01T00:00:00.000Z', by: 'first use' }));
    vi.spyOn(QC, 'config').mockReturnValue(configOf({ gitSurface: 'stop' }));
    vi.spyOn(GX, 'gitOut').mockReturnValue('');
    vi.spyOn(GX, 'readSurface').mockReturnValue({ ...before, config: { 'core.editor': ['code --wait'] } });
    const detail = GB.stopDetail(data, repo, { ravenseat: 'ravenseat' });
    expect(detail?.reason).toContain('core.editor');
  });
});

describe('acceptance 3: a track on the plateau pattern gets another fix round until the round cap', () => {
  /** A task after `rounds` fix rounds that each ran and committed nothing (the same tip every time). */
  const stuck = (rounds: number) => ({
    id: 'A',
    resumed: Array.from({ length: rounds }, (_, i) => ({ round: i + 1, reason: 'fix', tip: 'aaa', signature: 's1' })),
    attempts: Array.from({ length: rounds }, (_, i) => ({ round: i + 1, state: 'ended', started: '2026-12-17T10:00:00Z', ended: '2026-12-17T10:30:00Z' })),
  });
  /** cli/run.mjs cmdResume's order: the cap first, then the plateau only while plateauOn. */
  const nextRound = (o: object, cfg: object) => {
    const cap = DC.fixCap(o, { resolved: [] }, cfg);
    if (!cap.allowed) return { started: false, why: 'cap', question: cap.questionId };
    const p = FP.plateauOn(cfg) && !cap.byOwner ? FP.plateauOf(o, { tip: 'aaa', signature: 's1' }) : null;
    return p ? { started: false, why: 'plateau', question: p.questionId } : { started: true };
  };

  it('the shipped default is off; maxFixRounds stays 3', () => {
    expect(QC.STANDARD.fixPlateau).toBe(false);
    const cfg = configOf();
    expect(FP.plateauOn(cfg)).toBe(false);
    expect(cfg.maxFixRounds).toBe(3);
  });

  it('rounds 2 and 3 start although each is the plateau pattern; round 4 is the cap question', () => {
    const cfg = configOf();
    // The pattern itself is still seen: the check is off, not blind.
    expect(FP.plateauOf(stuck(1), { tip: 'aaa', signature: 's1' })).toMatchObject({ kind: 'tip' });
    expect(nextRound(stuck(1), cfg)).toEqual({ started: true });
    expect(nextRound(stuck(2), cfg)).toEqual({ started: true });
    expect(nextRound(stuck(3), cfg)).toEqual({ started: false, why: 'cap', question: 'A.fixcap3' });
  });

  it('"fixPlateau": true brings the plateau question back', () => {
    expect(nextRound(stuck(1), configOf({ fixPlateau: true }))).toEqual({ started: false, why: 'plateau', question: 'A.plateau1' });
  });
});
