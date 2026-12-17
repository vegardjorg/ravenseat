// =============================================================
// gitSurfaceWatchRed.test.ts: SEC-EASE-3B (owner 17.12 on SEC-EASE-3). Under gitSurface "warn" a git hook or git config
// written during a gate or track run stays red: watch records what the run changed (lib/gitSurfaceBaseline.js, the
// watched record), and stopDetail (push-check, receive, merge) stops on a difference that record names. A difference
// that was there before any run (the owner's own husky, a global alias) stays a warning.
// Pure rules and the record file only; the spawned flow (receive, push-check) is in
// tests/orchestrator/__tests__/gitSurfaceBaseline-setting.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const GB = require('../../../../plugin/scripts/orchestrator/lib/gitSurfaceBaseline.js');

const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const tempFolder = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-watch-'));
  made.push(d);
  return d;
};

const surface = (hooks: Record<string, string>, config: Record<string, string[]>, hooksDir = '/repo/.git/hooks') => ({ hooksDir, hooks, config });

describe('changedNames: what a run changed, names only', () => {
  it('names an added or changed hook and a changed config key, never a value', () => {
    const before = surface({ 'pre-commit': 'a' }, { 'core.editor': ['vi'] });
    const after = surface({ 'pre-commit': 'b', 'post-merge': 'c' }, { 'core.editor': ['vi'], 'core.fsmonitor': ['fake-secret-cmd'] });
    const names = GB.changedNames(before, after);
    expect(names).toEqual({ hooks: ['post-merge', 'pre-commit'], config: ['core.fsmonitor'], whole: false });
    expect(JSON.stringify(names)).not.toContain('fake-secret-cmd');
  });

  it('a moved hooks folder or a config that no longer reads counts as the whole surface', () => {
    const before = surface({}, {});
    expect(GB.changedNames(before, surface({}, {}, '/elsewhere')).whole).toBe(true);
    expect(GB.changedNames(before, { ...before, config: null }).whole).toBe(true);
    expect(GB.changedNames(before, before)).toEqual({ hooks: [], config: [], whole: false });
  });
});

describe('watchedHits: which differences from the baseline a run made', () => {
  const list = [
    { kind: 'hook added', name: 'post-merge', where: 'x' },
    { kind: 'hook changed', name: 'pre-commit', where: 'x' },
    { kind: 'git config changed', name: 'alias.co', where: 'global' },
    { kind: 'git config added', name: 'core.fsmonitor', where: 'local' },
  ];

  it('acceptance 3: a hook and a config key written during a run are hits', () => {
    const watched = { hooks: ['post-merge'], config: ['core.fsmonitor'], whole: false };
    expect(GB.watchedHits(watched, list).map((d: { name: string }) => d.name)).toEqual(['post-merge', 'core.fsmonitor']);
  });

  it('acceptance 4: a difference from before any run is no hit (it stays a warning)', () => {
    expect(GB.watchedHits(null, list)).toEqual([]);
    expect(GB.watchedHits({ hooks: ['pre-push'], config: [], whole: false }, list)).toEqual([]);
  });

  it('a hook name does not match a config key of the same text, and whole matches everything', () => {
    expect(GB.watchedHits({ hooks: ['alias.co'], config: [], whole: false }, list)).toEqual([]);
    expect(GB.watchedHits({ hooks: [], config: [], whole: true }, list)).toHaveLength(4);
  });
});

describe('the watched record file', () => {
  it('records once per name, survives a second run, and clears', () => {
    const folder = tempFolder();
    expect(GB.readWatched(folder)).toBeNull();
    GB.recordWatched(folder, { hooks: ['post-merge'], config: [], whole: false });
    GB.recordWatched(folder, { hooks: ['post-merge', 'pre-push'], config: ['core.hooksPath'], whole: false });
    expect(GB.readWatched(folder)).toMatchObject({ v: 1, hooks: ['post-merge', 'pre-push'], config: ['core.hooksPath'], whole: false });
    GB.clearWatched(folder);
    expect(GB.readWatched(folder)).toBeNull();
    expect(fs.existsSync(path.join(folder, GB.WATCHED_FILE))).toBe(false);
  });

  it('lostWatched names what a later run took out of the record, and nothing when it only grew', () => {
    const before = { hooks: ['post-merge'], config: ['core.fsmonitor'], whole: false };
    expect(GB.lostWatched(before, null)).toEqual({ hooks: ['post-merge'], config: ['core.fsmonitor'], whole: false });
    expect(GB.lostWatched(before, { hooks: ['post-merge', 'pre-push'], config: ['core.fsmonitor'], whole: false })).toBeNull();
    expect(GB.lostWatched(null, null)).toBeNull();
    expect(GB.lostWatched({ hooks: [], config: [], whole: true }, { hooks: [], config: [], whole: false })).toMatchObject({ whole: true });
  });

  it('a record that does not parse reads as the whole surface (fail closed)', () => {
    const folder = tempFolder();
    fs.writeFileSync(path.join(folder, GB.WATCHED_FILE), '{ not json');
    expect(GB.readWatched(folder)).toMatchObject({ whole: true });
  });
});

describe('driftMessage for a change made during a run', () => {
  it('names it, says warn does not cover it, and offers no "set warn" way out', () => {
    const text = GB.driftMessage({ changes: ['hook added: post-merge'], ravenseat: 'ravenseat', watched: ['post-merge'] });
    expect(text).toContain('Made during a run of the code under test: post-merge');
    expect(text).toContain('gitSurface "warn" does not cover');
    expect(text).not.toContain('Set "gitSurface": "warn"');
    const plain = GB.driftMessage({ changes: ['hook added: post-merge'], ravenseat: 'ravenseat' });
    expect(plain).toContain('Set "gitSurface": "warn"');
    expect(plain).not.toContain('Made during a run');
  });
});
