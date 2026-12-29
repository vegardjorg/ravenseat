// =============================================================
// pluginInstall.test.ts: the doctor section "plugin" (lib/pluginInstall.js, IN-2): which Ravenseat installs Claude Code
// knows of, which one runs here, two on at once, a running copy older than the marketplace clone, and files that
// cannot be read.
//
// Locks: never FAIL; a missing file is INFO; an old project install of another folder is INFO "other project"; two
// installs on here is one WARN with the enabledPlugins line and nothing is written; a pinned copy is never told to run
// `claude plugin update ravenseat@ravenseat`; the section is always on. Fixture Claude folders only
// (RAVENSEAT_CLAUDE_DIR), never the real ~/.claude.
// =============================================================
import { describe, expect, it, afterAll } from 'vitest';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const PI = require('../../../../plugin/scripts/orchestrator/lib/pluginInstall.js') as any;
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});
const tempDir = (prefix: string) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporary.push(d);
  return d;
};
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

/** A plugin folder with a manifest of the given version. */
const pluginAt = (dir: string, version: string) => {
  writeJson(path.join(dir, '.claude-plugin', 'plugin.json'), { name: 'ravenseat', version });
  return dir;
};

type Install = { key: string; scope: string; version: string; projectPath?: string };

/**
 * A fixture Claude folder and a project folder. Each install gets a plugin folder in the cache; the ravenseat
 * marketplace clone offers `offered` in plugin/, or `sourceOffered` in the folder a git-subdir `source` names.
 */
function fixture({
  installs = [] as Install[],
  userEnabled = {},
  localEnabled = {},
  offered = '0.20.0',
  source = './plugin' as string | { source: string; url: string; path: string },
  sourceOffered = null as string | null,
} = {}) {
  const dir = tempDir('pi-claude-');
  const project = tempDir('pi-project-');
  const paths: Record<string, string> = {};
  const plugins: Record<string, object[]> = {};
  for (const i of installs) {
    const [, mk] = i.key.split('@');
    const installPath = pluginAt(path.join(dir, 'plugins', 'cache', mk, 'ravenseat', i.version), i.version);
    paths[`${i.key}:${i.scope}`] = installPath;
    // projectPath 'HERE' names the fixture's own project folder (made above, so a test cannot name it beforehand).
    const projectPath = i.projectPath === 'HERE' ? project : i.projectPath;
    (plugins[i.key] ??= []).push({ scope: i.scope, version: i.version, installPath, ...(projectPath ? { projectPath } : {}) });
  }
  writeJson(path.join(dir, 'plugins', 'installed_plugins.json'), { version: 2, plugins });
  const clone = path.join(dir, 'plugins', 'marketplaces', 'ravenseat');
  writeJson(path.join(clone, '.claude-plugin', 'marketplace.json'), { name: 'ravenseat', plugins: [{ name: 'ravenseat', source }] });
  pluginAt(path.join(clone, 'plugin'), offered);
  // A git-subdir source's `path` folder in the same clone offers its own version.
  if (typeof source === 'object' && sourceOffered) pluginAt(path.join(clone, source.path), sourceOffered);
  const pinned = path.join(project, '.ravenseat');
  writeJson(path.join(dir, 'plugins', 'known_marketplaces.json'), {
    ravenseat: { source: { source: 'github', repo: 'example/ravenseat' }, installLocation: clone },
    'ravenseat-pinned': { source: { source: 'directory', path: pinned }, installLocation: pinned },
  });
  writeJson(path.join(dir, 'settings.json'), { enabledPlugins: userEnabled });
  writeJson(path.join(project, '.claude', 'settings.local.json'), { enabledPlugins: localEnabled });
  const facts = (running: string) => PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: dir, CLAUDE_PLUGIN_ROOT: paths[running] }, projectDir: project });
  return { dir, project, paths, facts };
}

const statuses = (rows: { status: string }[]) => rows.map((r) => r.status);

describe('the plugin install section', () => {
  it('one install: the running version and the install, both OK', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }], userEnabled: { 'ravenseat@ravenseat': true } });
    const rows = PI.doctorRows(f.facts('ravenseat@ravenseat:user'));
    expect(statuses(rows)).toEqual(['OK', 'OK']);
    expect(rows[0].message).toContain('running ravenseat 0.20.0 from');
    expect(rows[0].message).toContain('ravenseat@ravenseat, scope user');
    expect(rows[1].message).toMatch(/ravenseat@ravenseat 0\.20\.0 \(scope user\) at .*: active here$/);
    expect(rows.every((r: { name: string }) => r.name === 'plugin')).toBe(true);
  });

  // UPDATE-TELL-1: the copy `node scripts/install.mjs --user` made (Codex or Antigravity alone) has install.json beside it.
  it('the copy of install.mjs --user is never told to run a claude plugin command', () => {
    const f = fixture();
    const home = path.join(tempDir('pi-home-'), '.ravenseat');
    const root = pluginAt(path.join(home, 'plugin'), '0.19.0');
    const facts = () => PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir }, projectDir: f.project, codeRoot: root });
    expect(PI.updateHow(facts())).toBeNull();
    writeJson(path.join(home, 'install.json'), { name: 'ravenseat', version: '0.19.0', profiles: [] });
    expect(PI.updateHow(facts())).toEqual({ kind: 'user-folder' });
    const UF = require('../../../../plugin/scripts/orchestrator/lib/upgradeFlow.js');
    for (const text of [PI.pinnedUpdate(facts()), UF.upgradeSteps(facts()).join('\n')]) {
      expect(text).toContain('git pull in your Ravenseat folder, then node scripts/install.mjs --user there');
      expect(text).not.toMatch(/claude/i);
    }
    expect(UF.upgradeSteps(facts())[1]).toBe('2. run ravenseat setup --upgrade in this project');
  });

  // KS-S42 (review B7-UPGRADE-HOOKS tests#1 L2): norm() takes the real path (audit 1.2: 8.3 short names and junctions
  // named one folder two ways). The running copy is named through a junction (a dir symlink elsewhere) to the cache
  // folder, and the project folder through another; without the realpath step neither would match its install.
  it('a running copy and a project folder named through a link still match their install', () => {
    const f = fixture({
      installs: [{ key: 'ravenseat@ravenseat', scope: 'local', version: '0.20.0', projectPath: 'HERE' }],
      localEnabled: { 'ravenseat@ravenseat': true },
    });
    const links = tempDir('pi-links-');
    const rootLink = path.join(links, 'root');
    const projectLink = path.join(links, 'project');
    fs.symlinkSync(f.paths['ravenseat@ravenseat:local'], rootLink, 'junction');
    fs.symlinkSync(f.project, projectLink, 'junction');
    const facts = PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir, CLAUDE_PLUGIN_ROOT: rootLink }, projectDir: projectLink });
    expect(facts.running).toMatchObject({ key: 'ravenseat@ravenseat', scope: 'local' });
    expect(facts.installs[0].mark).toBe('active here');
  });

  it('an old project install for another folder is INFO "other project", never a WARN', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'project', version: '0.8.25', projectPath: path.join(os.tmpdir(), 'some-other-folder') },
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
    });
    const rows = PI.doctorRows(f.facts('ravenseat@ravenseat:user'));
    expect(statuses(rows)).toEqual(['OK', 'INFO', 'OK']);
    expect(rows[1].message).toContain('0.8.25 (scope project, ');
    expect(rows[1].message).toMatch(/some-other-folder\) at .*: other project$/);
  });

  it('two installs on here: one WARN with the enabledPlugins line for the one that does not run, and nothing is written', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat-pinned', scope: 'local', version: '0.20.0', projectPath: '' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
      localEnabled: { 'ravenseat@ravenseat-pinned': true },
    });
    // The local install names this project folder.
    const file = path.join(f.dir, 'plugins', 'installed_plugins.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.plugins['ravenseat@ravenseat-pinned'][0].projectPath = f.project;
    fs.writeFileSync(file, JSON.stringify(data));
    const before = fs.readFileSync(path.join(f.project, '.claude', 'settings.local.json'), 'utf8');
    const rows = PI.doctorRows(f.facts('ravenseat@ravenseat-pinned:local'));
    const w = rows.filter((r: { status: string }) => r.status === 'WARN');
    expect(w).toHaveLength(1);
    expect(w[0].message).toContain('2 Ravenseat installs are on for this folder (ravenseat@ravenseat, ravenseat@ravenseat-pinned)');
    expect(w[0].fix).toContain('"enabledPlugins": { "ravenseat@ravenseat": false } in .claude/settings.local.json');
    expect(w[0].fix).not.toContain('"ravenseat@ravenseat-pinned": false');
    expect(w[0].fix).toContain('never writes it');
    expect(fs.readFileSync(path.join(f.project, '.claude', 'settings.local.json'), 'utf8')).toBe(before);
  });

  it('one turned off here is INFO "turned off here", and no WARN', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat-pinned', scope: 'local', version: '0.20.0' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
      localEnabled: { 'ravenseat@ravenseat': false },
    });
    const rows = PI.doctorRows(f.facts('ravenseat@ravenseat:user'));
    expect(statuses(rows)).not.toContain('WARN');
    expect(rows[1].message).toMatch(/: turned off here$/);
  });

  it('a running copy older than the marketplace clone offers: WARN with the exact update commands', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }], userEnabled: { 'ravenseat@ravenseat': true }, offered: '0.21.0' });
    const rows = PI.doctorRows(f.facts('ravenseat@ravenseat:user'), { cli: 'rs' });
    expect(rows[0]).toMatchObject({ status: 'WARN', name: 'plugin' });
    expect(rows[0].message).toContain('running ravenseat 0.20.0');
    expect(rows[0].message).toContain('the ravenseat marketplace clone offers 0.21.0');
    expect(rows[0].fix).toBe('claude plugin update ravenseat@ravenseat, then /reload-plugins; then rs setup --settings');
  });

  it('a git-subdir source in the marketplace clone: the offered version comes from its path (SZ-4)', () => {
    // `path` names a folder other than plugin/, so the test fails when pluginDirOf ignores it and falls back.
    const f = fixture({
      installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }],
      userEnabled: { 'ravenseat@ravenseat': true },
      offered: '0.20.0',
      source: { source: 'git-subdir', url: 'https://github.com/example/ravenseat.git', path: 'pkg' },
      sourceOffered: '0.21.0',
    });
    const rows = PI.doctorRows(f.facts('ravenseat@ravenseat:user'), { cli: 'rs' });
    expect(rows[0]).toMatchObject({ status: 'WARN', name: 'plugin' });
    expect(rows[0].message).toContain('the ravenseat marketplace clone offers 0.21.0');
  });

  it('a pinned copy is never told to update ravenseat@ravenseat (finding #18)', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat-pinned', scope: 'local', version: '0.20.0' }] });
    const cmd = PI.updateCommand(f.facts('ravenseat@ravenseat-pinned:local'));
    expect(cmd.startsWith(`update the copy in ${path.join(f.project, '.ravenseat')}, then claude plugin update ravenseat@ravenseat-pinned`)).toBe(true);
    expect(cmd).not.toMatch(/^claude plugin update ravenseat@ravenseat,/);
    // A copy inside the project with no install entry.
    const inside = pluginAt(path.join(f.project, 'vendor', 'ravenseat'), '0.19.0');
    const g = PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir, CLAUDE_PLUGIN_ROOT: inside }, projectDir: f.project });
    expect(g.running.inProject).toBe(true);
    expect(PI.updateCommand(g)).toMatch(/^update the copy in .*vendor.ravenseat, which is read from inside the project/);
    // The global install keeps the plain command.
    const h = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }] });
    expect(PI.updateCommand(h.facts('ravenseat@ravenseat:user'))).toBe('claude plugin update ravenseat@ravenseat, then /reload-plugins');
    // The other rows' fix texts (canary, update) get a command only for a pinned copy.
    expect(PI.pinnedUpdate(h.facts('ravenseat@ravenseat:user'))).toBeNull();
    expect(PI.pinnedUpdate(f.facts('ravenseat@ravenseat-pinned:local'))).toContain('ravenseat@ravenseat-pinned');
    expect(PI.pinnedUpdate(g)).toMatch(/^update the copy in /);
  });

  // IN-4 item 2: a user install and a project or local install for this folder at the same time.
  it('the same name at user and project scope here: one WARN with both and the uninstall lines, and the running one named', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat', scope: 'project', version: '0.19.0', projectPath: 'HERE' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
      offered: '0.19.0', // the running copy is not behind, so the only WARN is the one on two scopes
    });
    const rows = PI.doctorRows(f.facts('ravenseat@ravenseat:project'));
    const w = rows.filter((r: { status: string }) => r.status === 'WARN');
    expect(w).toHaveLength(1);
    expect(w[0].message).toContain('ravenseat@ravenseat is installed at scope user and at scope project for this folder');
    expect(w[0].message).toContain('0.20.0');
    expect(w[0].message).toContain('0.19.0');
    // CLAUDE_PLUGIN_ROOT names one of them, so the session's own copy is known.
    expect(w[0].message).toContain('this session runs the project one');
    expect(w[0].fix).toContain('claude plugin uninstall ravenseat@ravenseat --scope user');
    expect(w[0].fix).toContain('claude plugin uninstall ravenseat@ravenseat --scope project');
    // The rule for which one Claude Code loads is not claimed in the install rows.
    expect(rows.map((r: { message: string }) => r.message).join('\n')).not.toContain('is used)');
  });

  it('the same name and version at user and local scope: the WARN says to check with /plugin', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat', scope: 'local', version: '0.20.0', projectPath: 'HERE' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
    });
    const w = PI.doctorRows(f.facts('ravenseat@ravenseat:user')).filter((r: { status: string }) => r.status === 'WARN');
    expect(w).toHaveLength(1);
    expect(w[0].message).toContain('check which one is loaded with /plugin');
    expect(w[0].fix).toContain('claude plugin uninstall ravenseat@ravenseat --scope local');
  });

  it('a user install and a pinned local install both on: the WARN also names the uninstall of the user one', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat-pinned', scope: 'local', version: '0.20.0', projectPath: 'HERE' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
      localEnabled: { 'ravenseat@ravenseat-pinned': true },
    });
    const w = PI.doctorRows(f.facts('ravenseat@ravenseat-pinned:local')).filter((r: { status: string }) => r.status === 'WARN');
    expect(w).toHaveLength(1);
    expect(w[0].fix).toContain('"enabledPlugins": { "ravenseat@ravenseat": false } in .claude/settings.local.json');
    expect(w[0].fix).toContain('claude plugin uninstall ravenseat@ravenseat --scope user');
  });

  it('a user install turned off here next to a local one: no WARN', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat-pinned', scope: 'local', version: '0.20.0', projectPath: 'HERE' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
      localEnabled: { 'ravenseat@ravenseat': false, 'ravenseat@ravenseat-pinned': true },
    });
    expect(statuses(PI.doctorRows(f.facts('ravenseat@ravenseat-pinned:local')))).not.toContain('WARN');
  });

  // IN-4 item 4: the update command follows where the plugin was read from.
  it('a project or local install is told to update at its own scope; a user install keeps today\'s text', () => {
    for (const scope of ['project', 'local']) {
      const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope, version: '0.20.0', projectPath: 'HERE' }] });
      const facts = f.facts(`ravenseat@ravenseat:${scope}`);
      expect(PI.updateCommand(facts)).toBe(`claude plugin update ravenseat@ravenseat --scope ${scope}, then /reload-plugins`);
      expect(PI.pinnedUpdate(facts)).toBe(`claude plugin update ravenseat@ravenseat --scope ${scope}, then /reload-plugins`);
      expect(PI.updateHow(facts)).toEqual({ kind: 'scope', key: 'ravenseat@ravenseat', scope });
    }
    const u = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }] });
    expect(PI.updateHow(u.facts('ravenseat@ravenseat:user'))).toBeNull();
    expect(PI.pinnedUpdate(u.facts('ravenseat@ravenseat:user'))).toBeNull();
  });

  it('a pin-local copy is told to refresh with pin-local from the newer copy', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }] });
    // The copy pin-local writes: <project>/.ravenseat/plugin with pin-local.json next to it, read straight from there.
    const copy = pluginAt(path.join(f.project, '.ravenseat', 'plugin'), '0.19.0');
    writeJson(path.join(f.project, '.ravenseat', 'pin-local.json'), { version: '0.19.0', marketplace: 'ravenseat-pinned' });
    const facts = PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir, CLAUDE_PLUGIN_ROOT: copy }, projectDir: f.project });
    const clonePlugin = path.join(f.dir, 'plugins', 'marketplaces', 'ravenseat', 'plugin');
    const refresh = `node "${path.join(clonePlugin, 'scripts', 'orchestrator', 'ravenseat.mjs')}" pin-local --refresh`;
    const update = 'claude plugin update ravenseat@ravenseat-pinned --scope local';
    expect(PI.updateHow(facts)).toEqual({ kind: 'pin-local', refresh, update });
    const cmd = PI.updateCommand(facts);
    expect(cmd).toContain(refresh);
    // B7-UPGRADE-HOOKS (audit 1.3): after the refresh, Claude Code's cached copy is updated at local scope, then reload.
    expect(cmd.indexOf(refresh)).toBeLessThan(cmd.indexOf(update));
    expect(cmd.indexOf(update)).toBeLessThan(cmd.indexOf('/reload-plugins'));
    expect(cmd).not.toMatch(/^claude plugin update ravenseat@ravenseat/);
    expect(PI.pinnedUpdate(facts)).toBe(cmd);
  });

  // SZ-5: `marketplace add <raw marketplace.json URL>` leaves only the marketplace file, no clone with plugin/ in it.
  const urlAdd = (f: { dir: string }, entryVersion: string | null) => {
    const loc = path.join(f.dir, 'plugins', 'marketplaces', 'ravenseat');
    fs.rmSync(path.join(loc, 'plugin'), { recursive: true, force: true });
    const source = { source: 'git-subdir', url: 'https://github.com/example/ravenseat.git', path: 'plugin' };
    writeJson(path.join(loc, '.claude-plugin', 'marketplace.json'), {
      name: 'ravenseat',
      plugins: [{ name: 'ravenseat', source, ...(entryVersion ? { version: entryVersion } : {}) }],
    });
    const known = path.join(f.dir, 'plugins', 'known_marketplaces.json');
    const data = JSON.parse(fs.readFileSync(known, 'utf8'));
    data.ravenseat.source = { source: 'url', url: 'https://raw.githubusercontent.com/example/ravenseat/main/.claude-plugin/marketplace.json' };
    fs.writeFileSync(known, JSON.stringify(data));
  };

  it('a URL-added marketplace: the offered version comes from the plugin entry in marketplace.json (SZ-5)', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }], userEnabled: { 'ravenseat@ravenseat': true } });
    urlAdd(f, '0.21.0');
    const facts = f.facts('ravenseat@ravenseat:user');
    expect(facts.offered).toMatchObject({ marketplace: 'ravenseat', version: '0.21.0' });
    // The missing plugin.json of a clone that never existed is not an unreadable file.
    expect(facts.unread.map((u: { file: string }) => u.file).filter((x: string) => x.endsWith('plugin.json'))).toEqual([]);
    const rows = PI.doctorRows(facts, { cli: 'rs' });
    expect(rows[0]).toMatchObject({ status: 'WARN', name: 'plugin' });
    expect(rows[0].message).toContain('offers 0.21.0');
  });

  it('a URL-added marketplace without a version in its entry: the newest copy in the plugin cache (SZ-5)', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }], userEnabled: { 'ravenseat@ravenseat': true } });
    urlAdd(f, null);
    // A newer copy Claude Code fetched into the cache, not yet the installed one; a folder that is no version is skipped.
    pluginAt(path.join(f.dir, 'plugins', 'cache', 'ravenseat', 'ravenseat', '0.21.0'), '0.21.0');
    fs.mkdirSync(path.join(f.dir, 'plugins', 'cache', 'ravenseat', 'ravenseat', 'temp'), { recursive: true });
    const facts = f.facts('ravenseat@ravenseat:user');
    expect(facts.offered?.version).toBe('0.21.0');
    expect(PI.doctorRows(facts)[0].status).toBe('WARN');
    // Only the installed copy in the cache: the same version, so no WARN.
    const g = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }], userEnabled: { 'ravenseat@ravenseat': true } });
    urlAdd(g, null);
    expect(statuses(PI.doctorRows(g.facts('ravenseat@ravenseat:user')))).toEqual(['OK', 'OK']);
  });

  it('a pin-local copy beside a URL-added marketplace: the refresh names the placeholder, not a folder that does not exist (SZ-5)', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }] });
    urlAdd(f, '0.21.0');
    const copy = pluginAt(path.join(f.project, '.ravenseat', 'plugin'), '0.19.0');
    writeJson(path.join(f.project, '.ravenseat', 'pin-local.json'), { version: '0.19.0', marketplace: 'ravenseat-pinned' });
    const facts = PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir, CLAUDE_PLUGIN_ROOT: copy }, projectDir: f.project });
    expect(facts.globalPlugin).toBeNull();
    expect(PI.updateHow(facts)).toEqual({
      kind: 'pin-local',
      refresh: 'node "<your Ravenseat clone>/plugin/scripts/orchestrator/ravenseat.mjs" pin-local --refresh',
      update: 'claude plugin update ravenseat@ravenseat-pinned --scope local',
    });
  });

  // pinMarketplace fallback: a pin-local.json without a marketplace, and no install entry naming one, gives the placeholder.
  it('a pin-local copy whose pin-local.json names no marketplace: the update step names the placeholder', () => {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }] });
    const copy = pluginAt(path.join(f.project, '.ravenseat', 'plugin'), '0.19.0');
    writeJson(path.join(f.project, '.ravenseat', 'pin-local.json'), { version: '0.19.0' });
    const facts = PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir, CLAUDE_PLUGIN_ROOT: copy }, projectDir: f.project });
    expect(facts.running.pinMarketplace).toBeNull();
    expect(PI.updateHow(facts)).toMatchObject({ kind: 'pin-local', update: 'claude plugin update ravenseat@<pinned marketplace> --scope local' });
  });

  // B7-UPGRADE-HOOKS (audit 1.2): user, project and local installs of one version share one cache folder. The first
  // entry with that path (the user install, or another project's) named the wrong scope in the update command.
  it('installs on one cache path: the update command names the scope active here', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat', scope: 'project', version: '0.20.0', projectPath: path.join(os.tmpdir(), 'some-other-folder') },
        { key: 'ravenseat@ravenseat', scope: 'project', version: '0.20.0', projectPath: 'HERE' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
    });
    writeJson(path.join(f.project, '.claude', 'settings.json'), { enabledPlugins: { 'ravenseat@ravenseat': true } });
    // One folder for all three, as Claude Code's cache keeps it.
    const facts = f.facts('ravenseat@ravenseat:user');
    expect(facts.installs.map((i: { installPath: string }) => i.installPath)).toEqual(Array(3).fill(f.paths['ravenseat@ravenseat:user']));
    expect(facts.running.scope).toBe('project');
    expect(PI.updateCommand(facts)).toBe('claude plugin update ravenseat@ravenseat --scope project, then /reload-plugins');
  });

  it('an unknown scope (managed) never counts as more specific than a known one', () => {
    const f = fixture({
      installs: [
        { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
        { key: 'ravenseat@ravenseat', scope: 'managed', version: '0.20.0', projectPath: 'HERE' },
      ],
      userEnabled: { 'ravenseat@ravenseat': true },
    });
    const facts = f.facts('ravenseat@ravenseat:user');
    expect(facts.installs.find((i: { scope: string }) => i.scope === 'user').mark).toBe('active here');
  });

  // IN-4 item 1: setup's PRECHECK names the scope it runs from; from user scope one INFO line recommends project scope.
  it('setup names the scope; from user scope one INFO line points to "Which scope?"', () => {
    const u = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' }] });
    const user = PI.scopeLines(u.facts('ravenseat@ravenseat:user'));
    expect(user).toHaveLength(2);
    expect(user[0]).toMatch(/^PRECHECK: Ravenseat runs from the user-scope install \(ravenseat@ravenseat\)/);
    expect(user[1]).toMatch(/^INFO: project scope is recommended/);
    expect(user[1]).toContain('Which scope?');
    expect(user[1]).toContain('stops nothing');
    for (const scope of ['project', 'local']) {
      const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope, version: '0.20.0', projectPath: 'HERE' }] });
      const lines = PI.scopeLines(f.facts(`ravenseat@ravenseat:${scope}`));
      expect(lines).toEqual([expect.stringMatching(new RegExp(`^PRECHECK: Ravenseat runs from the ${scope}-scope install`))]);
    }
    // A copy Claude Code does not list (for example --plugin-dir): named, no INFO.
    const loose = PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: u.dir, CLAUDE_PLUGIN_ROOT: pluginAt(path.join(u.dir, 'loose'), '0.20.0') }, projectDir: u.project });
    expect(PI.scopeLines(loose)).toEqual([expect.stringContaining('not from an install Claude Code lists')]);
  });

  // FEEDBACK #80: a local copy in <project>/.ravenseat/plugin, its directory marketplace (here ravenseat-pinned, in the
  // entry ravenseat-ads) installed with --scope local. `ravenseat setup` from a shell runs that folder (no
  // CLAUDE_PLUGIN_ROOT), while installed_plugins.json names the cache copy, or has no entry at all: setup said "not
  // from an install Claude Code lists" and doctor did not name the local install.
  describe('a local copy run from its directory marketplace (#80)', () => {
    const shape = (withEntry: boolean) => {
      const f = fixture({
        installs: [
          { key: 'ravenseat@ravenseat', scope: 'project', version: '0.8.25', projectPath: path.join(os.tmpdir(), 'some-other-folder') },
          { key: 'ravenseat@ravenseat', scope: 'user', version: '0.20.0' },
          ...(withEntry ? [{ key: 'ravenseat@ravenseat-pinned', scope: 'local', version: '0.21.0', projectPath: 'HERE' }] : []),
        ],
        localEnabled: { 'ravenseat@ravenseat-pinned': true },
        offered: '0.21.0',
      });
      const root = pluginAt(path.join(f.project, '.ravenseat', 'plugin'), '0.21.0');
      return { f, facts: PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir }, projectDir: f.project, codeRoot: root }), root };
    };
    for (const withEntry of [true, false]) {
      it(`setup and doctor name ravenseat@ravenseat-pinned at scope local (${withEntry ? 'cache copy in installed_plugins.json' : 'no installed_plugins.json entry, enabledPlugins in settings.local.json'})`, () => {
        const { facts } = shape(withEntry);
        expect(facts.running).toMatchObject({ key: 'ravenseat@ravenseat-pinned', marketplace: 'ravenseat-pinned', scope: 'local', version: '0.21.0' });
        expect(PI.scopeLines(facts)).toEqual(['PRECHECK: Ravenseat runs from the local-scope install (ravenseat@ravenseat-pinned).']);
        const rows = PI.doctorRows(facts);
        expect(rows[0]).toMatchObject({ status: 'OK' });
        expect(rows[0].message).toContain('(ravenseat@ravenseat-pinned, scope local)');
      });
    }
    it('a folder that is not a directory marketplace\'s plugin folder stays "not from an install Claude Code lists"', () => {
      const { f } = shape(false);
      const other = pluginAt(path.join(f.project, 'elsewhere', 'plugin'), '0.21.0');
      expect(PI.scopeLines(PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir }, projectDir: f.project, codeRoot: other }))).toEqual([
        expect.stringContaining('not from an install Claude Code lists'),
      ]);
    });
  });

  it('missing files: one INFO, never WARN or FAIL', () => {
    const dir = tempDir('pi-empty-');
    const project = tempDir('pi-project-');
    const rows = PI.doctorRows(PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: dir }, projectDir: project }));
    expect(statuses(rows)).toEqual(['INFO']);
    expect(rows[0].message).toContain('installed_plugins.json (missing)');
    // A file that does not parse is INFO too.
    writeJson(path.join(dir, 'plugins', 'known_marketplaces.json'), {});
    fs.writeFileSync(path.join(dir, 'plugins', 'installed_plugins.json'), '{ not json');
    const again = PI.doctorRows(PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: dir }, projectDir: project }));
    expect(statuses(again)).toEqual(['INFO']);
    expect(again[0].message).toContain('installed_plugins.json (does not parse)');
  });
});

describe('the plugin section is always on (doctor.installCheck retired in SETTINGS-CUT-B)', () => {
  it('has no setting', () => {
    expect(QC.STANDARD.doctor).toBeUndefined();
    expect(PI.setupOf({})).toEqual({ on: true });
    expect(PI.setupOf({ doctor: { installCheck: false } })).toEqual({ on: true });
  });

  it('doctor shows the section, also with a leftover installCheck false', () => {
    const QUEUE = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
    const root = tempDir('pi-doctor-');
    const g = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe' });
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(root, 'README.md'), 'x\n');
    g('add', 'README.md');
    g('commit', '-q', '-m', 'start');
    const data = path.join(root, 'data');
    writeJson(path.join(data, 'queue.json'), { tasks: [], projects: {} });
    const run = (config: object) => {
      writeJson(path.join(root, 'queue.config.json'), config);
      const env = { ...process.env, QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_GIT: root,
        QUEUE_TIME_LOG: path.join(data, 'times.jsonl'), QUEUE_TRANSCRIPTS: path.join(data, 'transcripts'), RAVENSEAT_CLAUDE_DIR: path.join(root, 'no-claude') };
      delete (env as Record<string, string | undefined>).CLAUDE_PLUGIN_ROOT;
      const r = spawnSync(process.execPath, [QUEUE, 'doctor', '--json'], { encoding: 'utf8', env, cwd: root });
      return (JSON.parse(r.stdout).checks as { name: string; status: string }[]).filter((c) => c.name === 'plugin');
    };
    const on = run({ baseBranch: 'main' });
    expect(on.length).toBeGreaterThan(0);
    expect(on.map((c) => c.status)).not.toContain('FAIL');
    expect(run({ baseBranch: 'main', doctor: { installCheck: false } }).length).toBeGreaterThan(0);
  }, 60_000);
});

// The real installer: only it shows what the documented update of a copied-in install does to the user's files.
describe('an update of a copied-in install (install.mjs --overwrite)', () => {
  it("keeps the user's own lines, names the replaced files, and leaves a copy alone when the edits conflict", () => {
    const target = tempDir('pi-vendored-');
    const install = (...flags: string[]) => {
      const r = spawnSync(process.execPath, [path.resolve(__dirname, '..', '..', '..', '..', 'scripts', 'install.mjs'), target, ...flags], { encoding: 'utf8', env: cleanEnvNoGit(), timeout: 60_000, windowsHide: true });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    const at = (rel: string) => path.join(target, ...rel.split('/'));
    const read = (rel: string) => fs.readFileSync(at(rel), 'utf8').replace(/\r\n/g, '\n'); // git may have changed the line endings
    const RULES = 'CLAUDE.queue.md';
    const TEMPLATE = 'docs/queue/mission-template.md';
    const SKILL = '.claude/skills/queue/SKILL.md';
    const base = (rel: string) => at(`scripts/.queue/setup-base/${rel}`);
    install();
    const shipped = { [RULES]: read(RULES), [TEMPLATE]: read(TEMPLATE), [SKILL]: read(SKILL) };

    // As installed from an older version, which had one line less at the end; then the user's own line at the top.
    for (const rel of [RULES, TEMPLATE]) {
      const older = `${shipped[rel].trimEnd().split('\n').slice(0, -1).join('\n')}\n`;
      fs.writeFileSync(base(rel), older);
      fs.writeFileSync(at(rel), `my own line\n${older}`);
    }
    fs.writeFileSync(at(SKILL), 'my skill\n');
    // The first read of a thousand files that were just written can take most of a minute; without them they are copied again.
    const noScripts = () => fs.rmSync(at('scripts/orchestrator'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    noScripts();
    const dry = install('--overwrite', '--dry');
    expect(read(SKILL)).toBe('my skill\n');
    const out = install('--overwrite');
    for (const rel of [RULES, TEMPLATE]) expect(read(rel)).toBe(`my own line\n${shipped[rel]}`);
    expect(dry).toContain(`would replace: ${SKILL}\n`); // and none that was the same already
    expect(out).toContain(`replaced: ${SKILL}\n`);
    expect(read(SKILL)).toBe(shipped[SKILL]);

    // The same line changed by the user and by the new version, and a copy without a record of what was installed.
    const [first, ...rest] = shipped[RULES].split('\n');
    fs.writeFileSync(base(RULES), [`${first} old`, ...rest].join('\n'));
    const mine = [`${first} mine`, ...rest].join('\n');
    fs.writeFileSync(at(RULES), mine);
    fs.rmSync(base(TEMPLATE));
    noScripts();
    const again = install('--overwrite');
    expect(read(RULES)).toBe(mine);
    expect(read(TEMPLATE)).toBe(`my own line\n${shipped[TEMPLATE]}`);
    expect(again).toContain(`scripts/.queue/setup-merge/${RULES}`);
    expect(read(`scripts/.queue/setup-merge/${RULES}`)).toContain('<<<<<<< your copy');
    expect(again).toMatch(new RegExp(`not merged .*${TEMPLATE}`));
  }, 120_000);
});

// FX-3 (FR-43, FR-48): a session keeps the plugin folder it started with, so after an update the running copy can be
// older than the install. doctor warns and the pulse says it once per installed version; equal versions stay quiet.
describe('the running copy older than the installed one (FX-3)', () => {
  /** One user install of `installed`; the session runs the old cache folder of `running` (no entry of its own). */
  function drift(running: string, installed: string) {
    const f = fixture({ installs: [{ key: 'ravenseat@ravenseat', scope: 'user', version: installed }], userEnabled: { 'ravenseat@ravenseat': true }, offered: installed });
    const root = running === installed ? f.paths['ravenseat@ravenseat:user'] : pluginAt(path.join(f.dir, 'plugins', 'cache', 'ravenseat', 'ravenseat', running), running);
    return { ...f, facts: PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: f.dir, CLAUDE_PLUGIN_ROOT: root }, projectDir: f.project }), root };
  }

  it('running < installed: doctor WARNs with the restart, and the offered-update WARN does not double it', () => {
    const d = drift('0.20.0', '0.22.1');
    const rows = PI.doctorRows(d.facts);
    const w = rows.filter((r: { status: string }) => r.status === 'WARN');
    expect(w).toHaveLength(1);
    expect(w[0].message).toBe('running ravenseat 0.20.0, installed 0.22.1: restart Claude Code (claude --continue keeps the session)');
    expect(w[0].fix).toContain('claude --continue');
    expect(PI.versionDrift(d.facts)).toEqual([{ kind: 'restart', running: '0.20.0', installed: '0.22.1' }]);
  });

  it('equal versions: no drift, no WARN, no pulse line', () => {
    const d = drift('0.22.1', '0.22.1');
    expect(PI.versionDrift(d.facts)).toEqual([]);
    expect(statuses(PI.doctorRows(d.facts))).not.toContain('WARN');
    expect(PI.pulseLines(d.facts).lines).toEqual([]);
  });

  it('the pulse names it once per installed version, and again for a newer install', () => {
    const d = drift('0.20.0', '0.22.1');
    const first = PI.pulseLines(d.facts);
    expect(first.lines).toEqual(['RAVENSEAT VERSION: running ravenseat 0.20.0, installed 0.22.1: restart Claude Code (claude --continue keeps the session).']);
    expect(PI.pulseLines(d.facts, { seen: first.seen }).lines).toEqual([]);
    const newer = drift('0.20.0', '0.23.0');
    expect(PI.pulseLines(newer.facts, { seen: first.seen }).lines).toHaveLength(1);
  });

  it('pulseVersionLines keeps the shown versions in its state file', () => {
    const d = drift('0.20.0', '0.22.1');
    const stateFile = path.join(d.project, 'data', 'version-drift.json');
    const opts = { env: { RAVENSEAT_CLAUDE_DIR: d.dir, CLAUDE_PLUGIN_ROOT: d.root }, projectDir: d.project, stateFile };
    expect(PI.pulseVersionLines(opts)).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).shown).toEqual(['installed:0.22.1']);
    expect(PI.pulseVersionLines(opts)).toEqual([]);
    expect(PI.pulseVersionLines({ ...opts, stateFile: path.join(d.project, 'data', 'other.json'), config: { doctor: { installCheck: false } } })).not.toEqual([]);
  });

  it('the repo plugin.json newer than the install: an INFO in doctor with the update and the repair-mode pointer', () => {
    const d = drift('0.22.1', '0.22.1');
    pluginAt(path.join(d.project, 'plugin'), '0.23.3');
    const facts = PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: d.dir, CLAUDE_PLUGIN_ROOT: d.root }, projectDir: d.project });
    expect(PI.versionDrift(facts)).toEqual([{ kind: 'repo', installed: '0.22.1', repo: '0.23.3' }]);
    const info = PI.doctorRows(facts).filter((r: { message: string }) => r.message.includes('plugin.json is 0.23.3'));
    expect(info.map((r: { status: string }) => r.status)).toEqual(['INFO']);
    expect(info[0].fix).toContain('Repair mode');
    // A repo manifest that names another plugin is not this repo.
    writeJson(path.join(d.project, 'plugin', '.claude-plugin', 'plugin.json'), { name: 'other', version: '9.0.0' });
    expect(PI.versionDrift(PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: d.dir, CLAUDE_PLUGIN_ROOT: d.root }, projectDir: d.project }))).toEqual([]);
  });
});
