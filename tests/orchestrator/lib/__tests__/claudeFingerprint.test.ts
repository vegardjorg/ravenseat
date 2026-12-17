// =============================================================
// claudeFingerprint.test.ts: the fingerprint of the owner's own Claude setup (lib/claudeFingerprint.js).
//
// Why: a track runs as the owner, so it can write outside its worktree, also in ~/.claude (settings, hooks, agents,
// skills, plugin manifests). git never sees that folder, so no merge guard catches it. start records hashes of a
// narrow list, receive compares and names what changed. Only hashes are stored, never the content.
// =============================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const FP = require('../../../../plugin/scripts/orchestrator/lib/claudeFingerprint.js');

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function claudeDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-fp-'));
  made.push(d);
  fs.writeFileSync(path.join(d, 'settings.json'), '{"env":{"TOKEN":"tok-value-1"}}');
  fs.mkdirSync(path.join(d, 'agents'));
  fs.writeFileSync(path.join(d, 'agents', 'helper.md'), 'an agent');
  fs.mkdirSync(path.join(d, 'plugins'));
  fs.writeFileSync(path.join(d, 'plugins', 'installed_plugins.json'), '{}');
  // Not on the list: transcripts and the plugin cache change all the time.
  fs.mkdirSync(path.join(d, 'projects', 'x'), { recursive: true });
  fs.writeFileSync(path.join(d, 'projects', 'x', 'a.jsonl'), 'row');
  return d;
}

describe('the fingerprint', () => {
  it('holds only hashes for the listed entries, null for a missing one', () => {
    const d = claudeDir();
    const f = FP.fingerprint({ dir: d });
    expect(f.entries['settings.json']).toMatch(/^[0-9a-f]{64}$/);
    expect(f.entries['agents/']).toMatch(/^[0-9a-f]{64}$/);
    expect(f.entries['settings.local.json']).toBeNull();
    expect(Object.keys(f.entries)).not.toContain('projects/');
    expect(JSON.stringify(f)).not.toContain('tok-value-1');
  });

  it('names a changed, an added and a removed entry, and nothing when all is the same', () => {
    const d = claudeDir();
    const before = FP.fingerprint({ dir: d });
    expect(FP.compare(before, FP.fingerprint({ dir: d }))).toEqual([]);
    fs.writeFileSync(path.join(d, 'settings.json'), '{"hooks":{"PreToolUse":[]}}');
    fs.writeFileSync(path.join(d, 'settings.local.json'), '{}');
    fs.rmSync(path.join(d, 'plugins', 'installed_plugins.json'));
    fs.writeFileSync(path.join(d, 'projects', 'x', 'b.jsonl'), 'row');
    expect(FP.compare(before, FP.fingerprint({ dir: d }))).toEqual([
      // IN-12 #9: the changed fields by name (never their values).
      { name: 'settings.json', change: 'changed', fields: ['env.TOKEN', 'hooks.PreToolUse'] },
      { name: 'settings.local.json', change: 'added' },
      { name: 'plugins/installed_plugins.json', change: 'removed' },
    ]);
  });

  it('a new or changed file in a listed folder changes the folder', () => {
    const d = claudeDir();
    const before = FP.fingerprint({ dir: d });
    fs.mkdirSync(path.join(d, 'agents', 'sub'));
    fs.writeFileSync(path.join(d, 'agents', 'sub', 'new.md'), 'x');
    expect(FP.compare(before, FP.fingerprint({ dir: d }))).toEqual([{ name: 'agents/', change: 'changed' }]);
  });

  // FR-128: the Claude app syncs its own skills into skills/synced/<uuid>/ (with .staging and .last files).
  it('a change only under the app-managed skills/synced/ is no change', () => {
    const d = claudeDir();
    fs.mkdirSync(path.join(d, 'skills', 'mine'), { recursive: true });
    fs.writeFileSync(path.join(d, 'skills', 'mine', 'SKILL.md'), 'mine');
    const before = FP.fingerprint({ dir: d });
    const synced = path.join(d, 'skills', 'synced', 'a1b2c3', 'widget-builder');
    fs.mkdirSync(synced, { recursive: true });
    fs.writeFileSync(path.join(synced, 'SKILL.md'), 'app skill');
    fs.writeFileSync(path.join(d, 'skills', 'synced', 'a1b2c3', '.staging'), 'x');
    fs.writeFileSync(path.join(d, 'skills', 'synced', '.last'), 'y');
    expect(FP.compare(before, FP.fingerprint({ dir: d }))).toEqual([]);
  });

  it('a change under any other skills/<name>/ still changes skills/', () => {
    const d = claudeDir();
    fs.mkdirSync(path.join(d, 'skills', 'synced', 'u'), { recursive: true });
    fs.writeFileSync(path.join(d, 'skills', 'synced', 'u', 'SKILL.md'), 'app');
    const before = FP.fingerprint({ dir: d });
    // A user skill folder that only contains "synced" deeper down is still the user's.
    fs.mkdirSync(path.join(d, 'skills', 'other', 'synced'), { recursive: true });
    fs.writeFileSync(path.join(d, 'skills', 'other', 'synced', 'SKILL.md'), 'user');
    expect(FP.compare(before, FP.fingerprint({ dir: d }))).toEqual([{ name: 'skills/', change: 'changed' }]);
    // A file named synced at the top of skills/ is not the app's folder either.
    const mid = FP.fingerprint({ dir: d });
    fs.writeFileSync(path.join(d, 'skills', 'synced.md'), 'user');
    expect(FP.compare(mid, FP.fingerprint({ dir: d }))).toEqual([{ name: 'skills/', change: 'changed' }]);
  });

  it('a fingerprint from another folder, or none, compares to nothing', () => {
    const a = FP.fingerprint({ dir: claudeDir() });
    const b = FP.fingerprint({ dir: claudeDir() });
    expect(FP.compare(a, { ...b, dir: 'elsewhere' })).toEqual([]);
    expect(FP.compare(null, b)).toEqual([]);
  });

  it('the warning names the entries, the folder and the other tracks that ran', () => {
    const lines = FP.warningLines('A', [{ name: 'settings.json', change: 'changed' }], { dir: '/h/.claude', others: ['B'] });
    expect(lines[0]).toMatch(/^CLAUDE SETUP CHANGED A: settings\.json \(changed\) in \/h\/\.claude since the track started/);
    expect(lines.join('\n')).toMatch(/B ran at the same time/);
    expect(FP.warningLines('A', [], { dir: 'x' })).toEqual([]);
  });

  it('the folder is RAVENSEAT_CLAUDE_DIR, then CLAUDE_CONFIG_DIR, then ~/.claude', () => {
    expect(FP.claudeDir({ RAVENSEAT_CLAUDE_DIR: '/a', CLAUDE_CONFIG_DIR: '/b' })).toBe('/a');
    expect(FP.claudeDir({ CLAUDE_CONFIG_DIR: '/b' })).toBe('/b');
    expect(FP.claudeDir({})).toBe(path.join(os.homedir(), '.claude'));
  });
});

// IN-12 #9: the app restarting rewrote only lastUpdated in known_marketplaces.json, and receive warned.
describe('timestamp fields', () => {
  const market = (lastUpdated: string, repo = 'owner/market') =>
    JSON.stringify({ market: { source: { source: 'github', repo }, installLocation: '/m', lastUpdated } }, null, 2);

  it('a change only to lastUpdated-style fields is no change', () => {
    const d = claudeDir();
    const file = path.join(d, 'plugins', 'known_marketplaces.json');
    fs.writeFileSync(file, market('2026-12-01T10:00:00.000Z'));
    const before = FP.fingerprint({ dir: d });
    fs.writeFileSync(file, market('2026-12-03T08:00:00.000Z'));
    expect(FP.compare(before, FP.fingerprint({ dir: d }))).toEqual([]);
  });

  it('a real change names the fields that changed, never their values', () => {
    const d = claudeDir();
    const file = path.join(d, 'plugins', 'known_marketplaces.json');
    fs.writeFileSync(file, market('2026-12-01T10:00:00.000Z'));
    const before = FP.fingerprint({ dir: d });
    fs.writeFileSync(file, market('2026-12-03T08:00:00.000Z', 'someone/else'));
    const after = FP.fingerprint({ dir: d });
    expect(JSON.stringify(after)).not.toContain('someone/else');
    const changes = FP.compare(before, after);
    expect(changes).toEqual([{ name: 'plugins/known_marketplaces.json', change: 'changed', fields: ['market.source'] }]);
    expect(FP.warningLines('A', changes, { dir: d })[0]).toContain('plugins/known_marketplaces.json (changed: market.source)');
  });
});
