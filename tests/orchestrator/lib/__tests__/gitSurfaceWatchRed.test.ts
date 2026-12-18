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

describe('stopDetail under gitSurface "warn" (injected detail, no git)', () => {
  const warn = { modeNow: () => 'warn' };
  const detail = (names: string[]) => ({
    reason: 'git hooks or config differ',
    changes: names.map((n) => `hook added: ${n}`),
    differences: names.map((n) => ({ kind: 'hook added', name: n, where: 'x' })),
    hint: null,
  });

  it('a record that does not parse stops on every difference (fail closed)', () => {
    const folder = tempFolder();
    fs.writeFileSync(path.join(folder, GB.WATCHED_FILE), '{ not json');
    const r = GB.stopDetail(folder, folder, { ...warn, detailOf: () => detail(['pre-push']) });
    expect(r.reason).toContain('which gitSurface "warn" does not cover');
    expect(r.watched).toEqual(['pre-push']);
    expect(fs.existsSync(path.join(folder, GB.WATCHED_FILE))).toBe(true);
  });

  it('a whole record with no differences left: null, and the record goes', () => {
    const folder = tempFolder();
    GB.recordWatched(folder, { hooks: [], config: [], whole: true });
    expect(GB.stopDetail(folder, folder, { ...warn, detailOf: () => null })).toBeNull();
    expect(GB.readWatched(folder)).toBeNull();
  });

  it('a named hit stops; a difference the record does not name only warns and clears the record', () => {
    const folder = tempFolder();
    GB.recordWatched(folder, { hooks: ['post-merge'], config: [], whole: false });
    expect(GB.stopDetail(folder, folder, { ...warn, detailOf: () => detail(['post-merge', 'pre-commit']) }).watched).toEqual(['post-merge']);
    expect(GB.stopDetail(folder, folder, { ...warn, detailOf: () => detail(['pre-commit']) })).toBeNull();
    expect(GB.readWatched(folder)).toBeNull();
  });
});

// KS-S56 (RV92 L2 of reviewer-tests#3): the "stop" branch of stopDetail with the injected mode.
describe('stopDetail under gitSurface "stop" (injected detail, no git)', () => {
  const stop = { modeNow: () => 'stop' };

  it('no difference left: null, and the watched record goes', () => {
    const folder = tempFolder();
    GB.recordWatched(folder, { hooks: ['post-merge'], config: [], whole: false });
    expect(GB.stopDetail(folder, folder, { ...stop, detailOf: () => null })).toBeNull();
    expect(GB.readWatched(folder)).toBeNull();
  });

  it('a difference: the detail as it is, and the record stays', () => {
    const folder = tempFolder();
    GB.recordWatched(folder, { hooks: ['post-merge'], config: [], whole: false });
    const d = { reason: 'git hooks or config differ', changes: ['hook added: post-merge'], differences: [], hint: null };
    expect(GB.stopDetail(folder, folder, { ...stop, detailOf: () => d })).toBe(d);
    expect(GB.readWatched(folder)).toMatchObject({ hooks: ['post-merge'] });
  });
});

describe('watch.finish and recordWatched failures', () => {
  it('a run that empties the record gets the lost names written back', () => {
    const same = surface({ 'pre-commit': 'a' }, {});
    const folder = tempFolder();
    GB.recordWatched(folder, { hooks: ['post-merge'], config: ['core.fsmonitor'], whole: false });
    const w = GB.watch(folder, folder, { modeNow: () => 'warn', surfaceOf: () => same });
    GB.clearWatched(folder); // the run takes the record out
    expect(w.finish()).toBeNull();
    expect(GB.readWatched(folder)).toMatchObject({ hooks: ['post-merge'], config: ['core.fsmonitor'] });
  });

  it('a hook a run writes is recorded and is the reason under warn', () => {
    const folder = tempFolder();
    let now = surface({}, {});
    const w = GB.watch(folder, folder, { modeNow: () => 'warn', surfaceOf: () => now });
    now = surface({ 'post-merge': 'x' }, {});
    expect(w.finish()).toContain('gitSurface "warn" does not cover a change made during a run');
    expect(GB.readWatched(folder)).toMatchObject({ hooks: ['post-merge'], whole: false });
  });

  // KS-S56 (RV92 L3): a track's own run (drift: false) and a run under "stop" record the names too.
  it('a track run (drift: false) under warn records the hook and names it as the reason', () => {
    const folder = tempFolder();
    let now = surface({}, {});
    const w = GB.watch(folder, folder, { modeNow: () => 'warn', surfaceOf: () => now });
    now = surface({ 'pre-push': 'x' }, {});
    expect(w.finish({ drift: false })).toContain('git hooks or config changed during the run');
    expect(GB.readWatched(folder)).toMatchObject({ hooks: ['pre-push'], config: [], whole: false });
  });

  it('a run under stop (drift: false) records the hook and the config key and names them in the reason', () => {
    const folder = tempFolder();
    let now = surface({}, { 'core.editor': ['vi'] });
    const w = GB.watch(folder, folder, { modeNow: () => 'stop', surfaceOf: () => now });
    now = surface({ 'post-merge': 'x' }, { 'core.editor': ['vi'], 'core.fsmonitor': ['fake-cmd'] });
    const reason = w.finish({ drift: false });
    expect(reason).toContain('git hooks or config changed during the run');
    expect(reason).not.toContain('gitSurface "warn" does not cover');
    expect(GB.readWatched(folder)).toMatchObject({ hooks: ['post-merge'], config: ['core.fsmonitor'], whole: false });
  });

  it('recordWatched that cannot write never throws and leaves no record', () => {
    const parent = tempFolder();
    const notAFolder = path.join(parent, 'file');
    fs.writeFileSync(notAFolder, 'x');
    expect(() => GB.recordWatched(notAFolder, { hooks: ['post-merge'], config: [], whole: false })).not.toThrow();
    expect(GB.readWatched(notAFolder)).toBeNull();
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
