// PPM-1: the rules of push.mode per-merge (lib/autoPush.js), its storage families and the Settings warning. Pure: no
// process, no git, no file.
import { describe, expect, it } from 'vitest';

const AP = require('../../../../plugin/scripts/orchestrator/lib/autoPush.js');
const F = require('../../../../plugin/scripts/orchestrator/lib/store/families.js');
const SP = require('../../../../plugin/scripts/orchestrator/lib/settings/push.js');
const SV = require('../../../../plugin/scripts/orchestrator/lib/settingsView.js');
const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');

const READY = { mode: 'per-merge', mergeHold: false, baseHealth: 'green', secretHits: 0, behind: 0, ahead: 2, productionIsBase: false };

describe('shouldAutoPush', () => {
  it('pushes when every check passes, and says when the base is the production branch', () => {
    expect(AP.shouldAutoPush(READY)).toEqual({ push: true, reason: 'ready', text: 'ready to push', production: false });
    expect(AP.shouldAutoPush({ ...READY, productionIsBase: true })).toMatchObject({ push: true, production: true });
    expect(AP.shouldAutoPush({ ...READY, baseHealth: 'unknown' }).push).toBe(true);
    expect(AP.shouldAutoPush({ ...READY, secretHits: [] }).push).toBe(true);
  });
  it('says no with its own reason for each block', () => {
    const cases: [object, string][] = [
      [{ mode: 'owner' }, 'not-per-merge'],
      [{ mode: 'threshold' }, 'not-per-merge'],
      [{ mergeHold: true }, 'merge-hold'],
      [{ mergeHold: ['T-1.merge-hold-1'] }, 'merge-hold'],
      [{ baseHealth: 'red' }, 'base-red'],
      [{ secretHits: 1 }, 'secret-found'],
      [{ secretHits: [{ file: 'a.js' }] }, 'secret-found'],
      [{ behind: 3 }, 'remote-ahead'],
      [{ ahead: 0 }, 'nothing-to-push'],
    ];
    const seen = new Set();
    for (const [over, reason] of cases) {
      const r = AP.shouldAutoPush({ ...READY, ...over });
      expect(r, JSON.stringify(over)).toMatchObject({ push: false, reason });
      expect(r.text, reason).toBe(AP.TEXTS[reason]);
      seen.add(reason);
    }
    expect(seen.size).toBe(6);
  });
  it('fails closed on what it could not read', () => {
    expect(AP.shouldAutoPush({ ...READY, secretHits: null }).reason).toBe('secret-scan-missing');
    expect(AP.shouldAutoPush({ ...READY, secretHits: -1 }).reason).toBe('secret-scan-missing');
    expect(AP.shouldAutoPush({ ...READY, behind: null }).reason).toBe('remote-unknown');
    expect(AP.shouldAutoPush({ ...READY, behind: 1.5 }).reason).toBe('remote-unknown');
    expect(AP.shouldAutoPush({ ...READY, ahead: null }).reason).toBe('nothing-to-push');
    expect(AP.shouldAutoPush().reason).toBe('not-per-merge');
  });
  it('checks in a fixed order: the hold before a red base before the secret scan before the remote', () => {
    expect(AP.shouldAutoPush({ ...READY, mergeHold: true, baseHealth: 'red', secretHits: 2, behind: 1, ahead: 0 }).reason).toBe('merge-hold');
    expect(AP.shouldAutoPush({ ...READY, baseHealth: 'red', secretHits: 2, behind: 1 }).reason).toBe('base-red');
    expect(AP.shouldAutoPush({ ...READY, secretHits: 2, behind: 1 }).reason).toBe('secret-found');
    expect(AP.shouldAutoPush({ ...READY, behind: 1, ahead: 0 }).reason).toBe('remote-ahead');
  });
});

describe('coalescePlan', () => {
  it('before a round: the lock busy leaves the tip pending, else take the lock', () => {
    expect(AP.coalescePlan({ lockBusy: true, pendingTip: 'b' })).toMatchObject({ action: 'leave-pending', tip: 'b' });
    expect(AP.coalescePlan({ lockBusy: false, pendingTip: 'b' })).toMatchObject({ action: 'take-lock' });
    expect(AP.coalescePlan()).toMatchObject({ action: 'take-lock', tip: null });
  });
  it('after a round: one more round per newer tip, at most three rounds in all', () => {
    expect(AP.coalescePlan({ pendingTip: 'a', pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'done' });
    expect(AP.coalescePlan({ pendingTip: null, pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'done' });
    expect(AP.coalescePlan({ pendingTip: 'b', pushedSha: 'a', rounds: 1 })).toMatchObject({ action: 'run-again', tip: 'b' });
    expect(AP.coalescePlan({ pendingTip: 'c', pushedSha: 'b', rounds: 2 })).toMatchObject({ action: 'run-again', tip: 'c' });
    expect(AP.coalescePlan({ pendingTip: 'd', pushedSha: 'c', rounds: 3 })).toMatchObject({ action: 'stop', tip: 'd' });
    // An unreadable round count is the limit, so a broken state file never loops.
    expect(AP.coalescePlan({ pendingTip: 'd', pushedSha: 'c', rounds: 'x' })).toMatchObject({ action: 'stop' });
    expect(AP.MAX_ROUNDS).toBe(3);
  });
  it('a whole run: three merges during pushes give three rounds, the fourth tip waits', () => {
    let rounds = 0;
    let pushed = null;
    const tips = ['t1', 't2', 't3', 't4'];
    expect(AP.coalescePlan({ lockBusy: false, pendingTip: tips[0] }).action).toBe('take-lock');
    for (let i = 0; ; i++) {
      pushed = tips[i];
      rounds++;
      const plan = AP.coalescePlan({ pendingTip: tips[i + 1] ?? pushed, pushedSha: pushed, rounds });
      if (plan.action !== 'run-again') {
        expect(plan).toMatchObject({ action: 'stop', tip: 't4' });
        break;
      }
    }
    expect(rounds).toBe(3);
  });
});

describe('backoffDue', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  it('due without failures, after five minutes, and paused after three failures in a row', () => {
    expect(AP.backoffDue({ attempts: 0, now })).toEqual({ due: true, paused: false, waitMs: 0 });
    expect(AP.backoffDue({ attempts: 1, lastAt: now - 60_000, now })).toEqual({ due: false, paused: false, waitMs: 4 * 60_000 });
    expect(AP.backoffDue({ attempts: 2, lastAt: new Date(now - 5 * 60_000).toISOString(), now })).toMatchObject({ due: true });
    expect(AP.backoffDue({ attempts: 3, lastAt: now - 3_600_000, now })).toEqual({ due: false, paused: true, waitMs: 0 });
    expect(AP.backoffDue({ attempts: 1, lastAt: 'not a date', now }).due).toBe(true);
    expect(AP.BACKOFF_MS).toBe(300_000);
  });
});

describe('statusLine', () => {
  it('the lines push-check and the board show', () => {
    expect(AP.statusLine(null)).toBeNull();
    expect(AP.statusLine({ status: 'pushing' })).toBe('Push: pushing');
    expect(AP.statusLine({ status: 'ok', sha: 'abcdef1234' })).toBe('Push: pushed abcdef1');
    expect(AP.statusLine({ status: 'failed', attempts: 1 })).toBe('Push: failed, will retry');
    expect(AP.statusLine({ status: 'failed', attempts: 3 })).toBe('Push: paused: remote is ahead, pull and push by hand');
    expect(AP.statusLine({ status: 'blocked', reason: 'remote-ahead' })).toBe('Push: paused: remote is ahead, pull and push by hand');
    expect(AP.statusLine({ status: 'blocked', reason: 'secret-found' })).toBe('Push: blocked: secret found');
    expect(AP.statusLine({ status: 'blocked', reason: 'merge-hold' })).toMatch(/^Push: blocked: a merge hold/);
    expect(AP.statusLine({ status: 'odd' })).toBeNull();
  });
});

describe('the push argv', () => {
  it('is always push <remote> <base>, and refuses a name that is not plain', () => {
    expect(AP.pushArgs({ remote: 'origin', base: 'main' })).toEqual(['push', 'origin', 'main']);
    expect(AP.pushArgs({ base: 'release/1.x' })).toEqual(['push', 'origin', 'release/1.x']);
    for (const bad of ['--force', '-f', '+main', ':main', 'a..b', 'main:prod', 'a b', '', undefined])
      expect(() => AP.pushArgs({ remote: 'origin', base: bad }), String(bad)).toThrow(/not a plain name/);
    expect(() => AP.pushArgs({ remote: '--receive-pack=x', base: 'main' })).toThrow(/remote/);
  });
  it('verifyPushArgs fails closed without the push guard parser, and judges what the parser reads', () => {
    const argv = ['push', 'origin', 'main'];
    expect(AP.verifyPushArgs(argv, { base: 'main', template: null })).toMatchObject({ ok: false });
    const read = (t: object) => () => ({ force: false, all: false, tags: false, deletes: [], template: ['main'], sources: ['main'], ...t });
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({}) })).toMatchObject({ ok: true });
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ force: true }) }).reason).toBe('a forced push');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ all: true }) }).reason).toBe('a push of all branches');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ tags: true }) }).reason).toBe('a tag push');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ deletes: ['main'] }) }).reason).toBe('a delete');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ template: ['prod'] }) }).reason).toBe('a branch other than the base');
    expect(AP.verifyPushArgs(argv, { base: 'main', template: read({ sources: ['feat'] }) }).reason).toBe('another source than the base');
    expect(AP.verifyPushArgs(['fetch'], { base: 'main', template: read({}) }).reason).toBe('not a git push');
  });
});

describe('the storage register', () => {
  it('push-async.json is a public cache that skips when corrupt, and .pushLock is a lock apart from .mergeLock', () => {
    expect(F.family('push-async')).toMatchObject({ trust: 'public', file: AP.STATUS_FILE, kind: 'cache', onCorrupt: 'skip' });
    expect(F.classify('push-async.json', false)?.name).toBe('push-async');
    expect(F.classify(AP.LOCK_NAME, false)?.name).toBe('locks');
    expect(AP.LOCK_NAME).not.toBe('.mergeLock');
  });
});

describe('Settings: push.mode per-merge', () => {
  const row = R.SETTINGS.find((r: { key: string }) => r.key === 'push.mode');
  it('offers per-merge with its label, owner stays the default', () => {
    expect(row.choices).toEqual(['owner', 'threshold', 'per-merge']);
    expect(row.choiceLabels['per-merge']).toBe('Automatically after each merge');
    expect(SV.standardOf(row, { config: {} })).toBe('owner');
  });
  it('choosing per-merge opens the weaken warning like threshold', () => {
    expect(SV.needsConfirm(row, 'per-merge', { now: 'owner', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'per-merge', { now: 'threshold', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'threshold', { now: 'owner', standard: 'owner' })).toBe(true);
    expect(SV.needsConfirm(row, 'owner', { now: 'per-merge', standard: 'owner' })).toBe(false);
    // Back from per-merge to a stricter mode never asks.
    expect(SV.needsConfirm(row, 'threshold', { now: 'per-merge', standard: 'owner' })).toBe(false);
    expect(SV.needsConfirm(row, 'owner', { now: 'threshold', standard: 'owner' })).toBe(false);
    expect(row.protects && row.whyNot && row.changes).toBeTruthy();
  });
  it('the warning has the production line only when the production branch is the base branch', () => {
    expect(SP.pushModeChanges({ productionBranch: 'main', baseBranch: 'main' })).toBe(`${row.changes} ${SP.PRODUCTION_LINE}`);
    expect(SP.pushModeChanges({ productionBranch: 'main' })).toContain(SP.PRODUCTION_LINE);
    expect(SP.pushModeChanges({ productionBranch: 'prod', baseBranch: 'main' })).toBe(row.changes);
    expect(SP.pushModeChanges({ productionBranch: null, baseBranch: 'main' })).toBe(row.changes);
    expect(SP.pushModeChanges()).toBe(row.changes);
    expect(SP.PRODUCTION_LINE).toMatch(/every merge then goes straight to production/);
    expect(SP.changesFor(row, { productionBranch: 'main', baseBranch: 'main' })).toContain(SP.PRODUCTION_LINE);
    const other = R.SETTINGS.find((r: { key: string }) => r.key === 'push.ownerAsk');
    expect(SP.changesFor(other, { productionBranch: 'main', baseBranch: 'main' })).toBe(other.changes);
  });
});
