// =============================================================
// upgradeFlow.test.ts: `ravenseat setup --upgrade` (lib/upgradeFlow.js, B7-UPGRADE-SIMPLIFY): one idempotent run after a
// plugin update, the stale-session guard, the two update steps, and the status line trampoline.
//
// Why: an update took 5 to 7 hand steps because the status line named the versioned cache folder; a session that still
// ran the old copy could record the old version over the new one.
// In process only: setup's real settings, permission and record steps run on a temp folder; setupProject (which asks
// git about .gitignore) and the commit check are passed in as plain functions, so no process starts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PLUGIN_ROOT,
  mergeSettings,
  removeLocalHookDuplicates,
  syncPermissions,
  settingsChoice,
  recordSetupVersion,
  setupRecordFile,
  copyPairs,
} from '../../../../plugin/scripts/orchestrator/setup.mjs';

const require = createRequire(import.meta.url);
const UF = require('../../../../plugin/scripts/orchestrator/lib/upgradeFlow.js');

const VERSION: string = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const OLD_LINE = 'node "/old/cache/ravenseat/ravenseat/0.0.1/scripts/orchestrator/statusline.mjs" --no-cost';

/** Every file under `dir` with its content, keyed by the relative path. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

describe('setup --upgrade (runUpgrade)', () => {
  let target: string;
  let home: string;
  const saved = process.env.QUEUE_FOLDER;
  const env = () => ({ CLAUDE_CONFIG_DIR: path.join(home, '.claude') });
  const rulesCopy = () => path.join(target, 'CLAUDE.queue.md');
  const pluginRules = () => fs.readFileSync(path.join(PLUGIN_ROOT, 'CLAUDE.queue.md'), 'utf8');
  let committed: string[][];

  /** setup.mjs's steps; setupProject is a stand-in that brings the one copy up to the plugin (the real one asks git). */
  const steps = () => ({
    mergeSettings,
    removeLocalHookDuplicates,
    syncPermissions,
    settingsChoice,
    recordSetupVersion,
    setupRecordFile,
    copyPairs,
    setupProject: (o: { target: string; dry?: boolean }) => {
      const log = { copied: [], replaced: [], same: [], skipped: [], notes: [], updated: [] as string[], merged: [], ownEdits: [], conflicts: [], noBase: [], tips: [], refreshed: [], edited: [] };
      if (fs.readFileSync(rulesCopy(), 'utf8') !== pluginRules()) {
        log.updated.push('CLAUDE.queue.md');
        if (!o.dry) fs.writeFileSync(rulesCopy(), pluginRules());
      }
      return log;
    },
    committable: (_t: string, rels: string[]) => {
      committed.push(rels);
      return rels.filter((r) => !r.endsWith('settings.local.json'));
    },
  });
  const run = (o: Record<string, unknown> = {}) =>
    UF.runUpgrade({ target, pluginRoot: PLUGIN_ROOT, steps: steps(), facts: null, home, env: env(), ...o });

  beforeEach(() => {
    target = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-upgrade-'));
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-upgrade-home-'));
    delete process.env.QUEUE_FOLDER;
    committed = [];
    // A project set up by an older plugin: its config, an older rules copy, the record and the versioned status line.
    fs.writeFileSync(path.join(target, 'queue.config.json'), '{\n  "projectName": "demo"\n}\n');
    fs.writeFileSync(rulesCopy(), '# old rules\n');
    fs.mkdirSync(path.join(target, 'scripts', '.queue'), { recursive: true });
    fs.writeFileSync(path.join(target, 'scripts', '.queue', 'setup.json'), JSON.stringify({ pluginVersion: '0.0.1', at: '2026-01-01T00:00:00.000Z', settings: 'shared' }));
    fs.mkdirSync(path.join(target, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(target, '.claude', 'settings.local.json'), JSON.stringify({ statusLine: { type: 'command', command: OLD_LINE, padding: 0 } }, null, 2) + '\n');
  });
  afterEach(() => {
    fs.rmSync(target, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
    if (saved === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = saved;
  });

  it('acceptance 1: run twice in a row, the second run changes nothing and says so', () => {
    const first = run();
    expect(first.exit).toBe(0);
    expect(first.changed).toContain('CLAUDE.queue.md');
    expect(first.changed).toContain('.claude/settings.json');
    // setup.json is written last, with the running version.
    const record = JSON.parse(fs.readFileSync(path.join(target, 'scripts', '.queue', 'setup.json'), 'utf8'));
    expect(record.pluginVersion).toBe(VERSION);
    // One commit line, naming only files git would commit.
    const commit = first.lines.filter((l: string) => l.trim().startsWith('commit:'));
    expect(commit).toHaveLength(1);
    // The permission count line, not the hundreds of rules one by one.
    expect(first.lines.some((l: string) => /^\s+\+ allow /.test(l))).toBe(false);
    expect(first.lines.some((l: string) => /permissions \(.*\): add \d+/.test(l))).toBe(true);
    expect(commit[0]).toContain('CLAUDE.queue.md');
    expect(commit[0]).not.toContain('settings.local.json');

    const afterFirst = tree(target);
    const second = run();
    expect(second.exit).toBe(0);
    expect(second.changed).toEqual([]);
    expect(tree(target)).toEqual(afterFirst);
    expect(second.lines.join('\n')).toContain('Nothing to change');
    expect(second.lines.some((l: string) => l.trim().startsWith('commit:'))).toBe(false);
  });

  it('points the status line at the trampoline, keeps --no-cost, and the old versioned line still counts as ours', () => {
    run();
    const local = JSON.parse(fs.readFileSync(path.join(target, '.claude', 'settings.local.json'), 'utf8'));
    const command: string = local.statusLine.command;
    expect(command).toMatch(/statusline-run\.mjs" scripts\/orchestrator\/statusline\.mjs --no-cost$/);
    expect(command).not.toMatch(/\d+\.\d+\.\d+/);
    // The trampoline is in the data folder and names the project and this plugin as the fallback.
    const tramp = fs.readFileSync(path.join(target, 'scripts', '.queue', UF.TRAMPOLINE), 'utf8');
    expect(tramp).toContain(JSON.stringify(target));
    expect(tramp).toContain(JSON.stringify(PLUGIN_ROOT));
    // The checks that know the queue's status line by its text still do (setup isOurStatusLine, eventRows).
    for (const c of [command, OLD_LINE]) expect(c.replace(/\\/g, '/')).toContain('scripts/orchestrator/statusline.mjs');
  });

  it('a second run with --no-cost prints no statusLine change next to "Nothing to change" (review L3)', () => {
    run();
    const second = run();
    expect(second.changed).toEqual([]);
    expect(second.lines.join('\n')).toContain('Nothing to change');
    expect(second.lines.filter((l: string) => /statusLine(=| runs )/.test(l))).toEqual([]);
  });

  it('--dry writes nothing', () => {
    const before = tree(target);
    const r = run({ dry: true });
    expect(r.exit).toBe(0);
    expect(r.lines[0]).toMatch(/^\[DRY\]/);
    expect(tree(target)).toEqual(before);
  });

  it('acceptance 2: refuses when the running copy is older than the installed one, and records nothing', () => {
    const before = tree(target);
    const facts = { running: { root: PLUGIN_ROOT, version: '0.30.0', installed: { version: '0.31.0', scope: 'user' } } };
    const r = run({ facts });
    expect(r.exit).toBe(2);
    expect(r.lines.join(' ')).toMatch(/runs ravenseat 0\.30\.0, but Claude Code has 0\.31\.0 installed/);
    expect(r.lines.join(' ')).toMatch(/restart Claude Code/);
    expect(tree(target)).toEqual(before);
  });

  it('refuses when setup.json already records a newer version than the copy that runs', () => {
    fs.writeFileSync(path.join(target, 'scripts', '.queue', 'setup.json'), JSON.stringify({ pluginVersion: '999.0.0', settings: 'shared' }));
    const before = tree(target);
    const r = run();
    expect(r.exit).toBe(2);
    expect(r.lines.join(' ')).toContain('999.0.0');
    expect(tree(target)).toEqual(before);
  });

  it('refuses a project that is not set up yet', () => {
    fs.rmSync(path.join(target, 'queue.config.json'));
    const r = run();
    expect(r.exit).toBe(2);
    expect(r.lines.join(' ')).toMatch(/no queue\.config\.json/);
  });

  // UPGRADE-AUTO-1: the first queue command after a plugin update runs the same flow by itself and says one line.
  describe('by itself (autoUpgrade)', () => {
    const dataDir = () => path.join(target, 'scripts', '.queue');
    const auto = (o: Record<string, unknown> = {}): string | null =>
      UF.autoUpgrade({ target, dataDir: dataDir(), pluginRoot: PLUGIN_ROOT, steps: steps(), facts: null, home, env: env(), ...o });
    /** setupProject that reports the rules copy as `kind` and leaves it alone, as the real one does. */
    const kept = (kind: 'conflicts' | 'noBase') => ({
      ...steps(),
      setupProject: () => ({ copied: [], updated: [], merged: [], notes: [], tips: [], refreshed: [], conflicts: [], noBase: [], [kind]: ['CLAUDE.queue.md'] }),
    });

    it('acceptance 1: after a version change it upgrades the setup and returns one line with the commit command', () => {
      const line = auto() as string;
      expect(line).toMatch(new RegExp(`^Setup upgraded to ravenseat ${VERSION.replace(/\./g, '\\.')} \\(was 0\\.0\\.1\\): \\d+ file\\(s\\) changed\\.`));
      expect(line).not.toContain('\n');
      expect(line).toMatch(/Commit: git add -- .*CLAUDE\.queue\.md.* then git commit -m /);
      expect(fs.readFileSync(rulesCopy(), 'utf8')).toBe(pluginRules());
      expect(JSON.parse(fs.readFileSync(path.join(dataDir(), 'setup.json'), 'utf8')).pluginVersion).toBe(VERSION);
      expect(fs.existsSync(path.join(dataDir(), UF.AUTO_LOCK))).toBe(false);
    });

    // START-RULES-1: a running session keeps the skill text it loaded, so the line says how to load the new one.
    describe('the running session and the old skill text', () => {
      const KEEPS = 'A session already running keeps the old skill text until /ravenseat:queue is run again.';
      /** A plugin cache with this version and, when `old` is given, 0.0.1 beside it; returns this version's root. */
      const cache = (old: string | null) => {
        const root = path.join(home, 'cache', VERSION);
        const skill = (dir: string, text: string) => {
          fs.mkdirSync(path.join(dir, 'skills', 'queue'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'skills', 'queue', 'SKILL.md'), text);
        };
        skill(root, 'new text\n');
        if (old !== null) skill(path.join(home, 'cache', '0.0.1'), old);
        fs.mkdirSync(path.join(root, '.claude-plugin'));
        fs.writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: VERSION }));
        return root;
      };

      it('START-RULES-1 acceptance 3: changed skills give the sentence, before the commit command', () => {
        const line = auto({ pluginRoot: cache('old text\n') }) as string;
        expect(line).toContain(KEEPS);
        expect(line.indexOf(KEEPS)).toBeLessThan(line.indexOf('Commit: '));
      });

      it('failure path: the old skills cannot be read, so the line still comes, with the sentence', () => {
        const line = auto({ pluginRoot: cache(null) }) as string;
        expect(line).toMatch(/^Setup upgraded to ravenseat /);
        expect(line).toContain(KEEPS);
      });

      it('the same skills in both versions: no sentence', () => {
        const line = auto({ pluginRoot: cache('new text\n') }) as string;
        expect(line).toMatch(/^Setup upgraded to ravenseat /);
        expect(line).not.toContain('old skill text');
      });
    });

    // Only the words: that the real merge leaves the copy unchanged is in queueUpdateNotice.test.ts (acceptance 2).
    it('a conflict setup reports is named with the next step', () => {
      const line = auto({ steps: kept('conflicts') }) as string;
      expect(line).toContain('CONFLICT, left unchanged: CLAUDE.queue.md');
      expect(line).toContain('scripts/.queue/setup-merge/');
      expect(line).not.toContain('\n');
    });

    it('names a copy that could not be merged because no base is recorded', () => {
      expect(auto({ steps: kept('noBase') })).toContain('Not merged (no record of what setup wrote): CLAUDE.queue.md');
    });

    it('names the settings file it could not read, once, and leaves it as it was', () => {
      const file = path.join(target, '.claude', 'settings.local.json');
      fs.writeFileSync(file, '{ broken');
      const line = auto() as string;
      expect(line).toMatch(/Not done: .*settings\.local\.json/);
      expect(line.match(/permissions \(/g)).toHaveLength(1);
      expect(line).not.toContain('permission rules not written');
      expect(fs.readFileSync(file, 'utf8')).toBe('{ broken');
    });

    it('acceptance 3: a second run changes nothing and says nothing', () => {
      auto();
      const before = tree(target);
      expect(auto()).toBeNull();
      expect(tree(target)).toEqual(before);
    });

    it('a session older than the installed version writes nothing and says restart', () => {
      const before = tree(target);
      const line = auto({ facts: { running: { root: PLUGIN_ROOT, version: '0.30.0', installed: { version: '0.31.0', scope: 'user' } } } }) as string;
      expect(line).toMatch(/^Setup is behind: .*0\.31\.0 installed.*restart Claude Code/);
      expect(tree(target)).toEqual(before);
    });

    it('a project without queue.config.json, or never set up, is left alone', () => {
      fs.rmSync(path.join(target, 'queue.config.json'));
      const before = tree(target);
      expect(auto()).toBeNull();
      expect(tree(target)).toEqual(before);
      fs.writeFileSync(path.join(target, 'queue.config.json'), '{}\n');
      fs.rmSync(path.join(dataDir(), 'setup.json'));
      expect(auto()).toBeNull();
    });

    it('two sessions at once: the one that finds the lock held changes nothing and says nothing', () => {
      const QL = require('../../../../plugin/scripts/orchestrator/lib/queueLock.js');
      const lock = path.join(dataDir(), UF.AUTO_LOCK);
      const other = QL.acquire(lock, { waitMs: 0 });
      const before = tree(target);
      expect(auto()).toBeNull();
      expect(tree(target)).toEqual(before);
      QL.release(lock, other.me);
      // The other session finished between this one's first look and its lock: the record is read again under the lock.
      let runs = 0;
      const s = { ...steps(), setupProject: () => { runs += 1; throw new Error('must not run'); } };
      const done = () => fs.writeFileSync(path.join(dataDir(), 'setup.json'), JSON.stringify({ pluginVersion: VERSION, settings: 'shared' }));
      expect(auto({ steps: s, onLocked: done })).toBeNull();
      expect(runs).toBe(0);
    });

    it('an upgrade that throws gives the old line with the reason, and the lock is free again', () => {
      const line = auto({ steps: { ...steps(), setupProject: () => { throw new Error('disk\nfull'); } } }) as string;
      expect(line).toMatch(/^Setup is behind: ravenseat .* Not upgraded by itself: disk full\. Run: ravenseat setup --upgrade$/);
      expect(fs.existsSync(path.join(dataDir(), UF.AUTO_LOCK))).toBe(false);
    });

    it('a record that could not be written keeps the old line, so it is not called done', () => {
      const line = auto({ steps: { ...steps(), recordSetupVersion: () => 'setup record: could not write setup.json (EPERM)' } }) as string;
      expect(line).toMatch(/^Setup is behind: .*could not write setup\.json/);
    });

    it('a host that may not run setup writes nothing and gives its reason', () => {
      const before = tree(target);
      expect(auto({ refused: () => 'the owner runs setup here' })).toMatch(/^Setup is behind: .*the owner runs setup here\. Run: /);
      expect(tree(target)).toEqual(before);
    });
  });
});

describe('staleSession', () => {
  it('names the restart for a running copy older than the install, and nothing when they match', () => {
    const facts = (running: string, installed: string) => ({ running: { root: '/p', version: running, installed: { version: installed } } });
    expect(UF.staleSession({ facts: facts('1.0.0', '1.1.0'), runningVersion: '1.0.0' })?.fix).toMatch(/restart Claude Code.*setup --upgrade/);
    expect(UF.staleSession({ facts: facts('1.1.0', '1.1.0'), runningVersion: '1.1.0' })).toBeNull();
    expect(UF.staleSession({ facts: null, runningVersion: '1.1.0', recordedVersion: '1.2.0' })?.reason).toContain('1.2.0');
    expect(UF.staleSession({ facts: null, runningVersion: '1.2.0', recordedVersion: '1.1.0' })).toBeNull();
    expect(UF.staleSession({ facts: null, runningVersion: '1.2.0', recordedVersion: 'garbage' })).toBeNull();
  });
});

describe('upgradeSteps (ravenseat update)', () => {
  const facts = (running: Record<string, unknown>) => ({ running: { root: '/c/ravenseat/1.0.0', version: '1.0.0', ...running }, globalPlugin: null });

  it('acceptance 3: exactly two numbered steps with the exact plugin key and scope', () => {
    for (const [key, scope] of [['ravenseat@ravenseat', 'user'], ['ravenseat@ravenseat', 'project'], ['ravenseat@other-market', 'local']]) {
      const s = UF.upgradeSteps(facts({ key, scope, marketplace: key.split('@')[1] }));
      expect(s).toHaveLength(2);
      expect(s[0]).toBe(`1. claude plugin update ${key} --scope ${scope}`);
      expect(s[1]).toBe('2. restart Claude Code (claude --continue keeps the session), then run ravenseat setup --upgrade');
    }
  });

  it('a pinned copy gets the refresh and its local update in step 1; unknown facts the plain user install', () => {
    const pinned = UF.upgradeSteps({ running: { root: '/proj/.ravenseat/plugin', pinLocal: '.ravenseat', pinMarketplace: 'ravenseat-proj', marketplace: 'ravenseat-proj' }, globalPlugin: null });
    expect(pinned).toHaveLength(2);
    expect(pinned[0]).toMatch(/^1\. claude plugin marketplace update ravenseat, then node ".*" pin-local --refresh, then claude plugin update ravenseat@ravenseat-proj --scope local$/);
    expect(UF.upgradeSteps(null)).toEqual([
      '1. claude plugin update ravenseat@ravenseat --scope user',
      '2. restart Claude Code (claude --continue keeps the session), then run ravenseat setup --upgrade',
    ]);
  });
});

describe('the status line trampoline', () => {
  const plugins = (list: Record<string, unknown[]>) => ({ version: 2, plugins: list });
  const yes = () => true;

  it('pickInstallRoot: the install turned on here wins, then the most specific scope; another project never', () => {
    const installed = plugins({
      'ravenseat@ravenseat': [
        { scope: 'user', installPath: '/cache/ravenseat/2.0.0' },
        { scope: 'project', projectPath: 'C:\\Proj', installPath: '/cache/ravenseat/1.9.0' },
        { scope: 'local', projectPath: '/elsewhere', installPath: '/cache/ravenseat/1.0.0' },
      ],
      'other@ravenseat': [{ scope: 'user', installPath: '/cache/other' }],
    });
    expect(UF.pickInstallRoot(installed, { 'ravenseat@ravenseat': true }, 'c:/proj/', yes, true)).toBe('/cache/ravenseat/1.9.0');
    // Case matters off Windows: the project install is not this folder, so the user install runs.
    expect(UF.pickInstallRoot(installed, { 'ravenseat@ravenseat': true }, 'c:/proj/', yes, false)).toBe('/cache/ravenseat/2.0.0');
    // A key turned on beats one that is not.
    const two = plugins({
      'ravenseat@ravenseat': [{ scope: 'user', installPath: '/a' }],
      'ravenseat@pinned': [{ scope: 'local', projectPath: '/p', installPath: '/b' }],
    });
    expect(UF.pickInstallRoot(two, { 'ravenseat@ravenseat': true, 'ravenseat@pinned': false }, '/p', yes, false)).toBe('/a');
    expect(UF.pickInstallRoot(two, { 'ravenseat@ravenseat': true, 'ravenseat@pinned': true }, '/p', yes, false)).toBe('/b');
    // A folder that is gone, a broken file, an unknown scope: no pick.
    expect(UF.pickInstallRoot(two, {}, '/p', () => false, false)).toBeNull();
    expect(UF.pickInstallRoot(null, {}, '/p', yes, false)).toBeNull();
    expect(UF.pickInstallRoot(plugins({ 'ravenseat@x': [{ scope: 'toString', installPath: '/z' }] }), {}, '/p', yes, false)).toBeNull();
  });

  it('stableStatusCommand writes the file once and returns a command with no version folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-tramp-'));
    try {
      const data = path.join(dir, 'data');
      expect(UF.stableStatusCommand({ dataDir: data, projectDir: dir, pluginRoot: PLUGIN_ROOT, dry: true })).toContain(UF.STATUS_SCRIPT);
      expect(fs.existsSync(path.join(data, UF.TRAMPOLINE))).toBe(false);
      const command = UF.stableStatusCommand({ dataDir: data, projectDir: dir, pluginRoot: PLUGIN_ROOT });
      expect(command).toBe(`node "${path.join(data, UF.TRAMPOLINE).split(path.sep).join('/')}" scripts/orchestrator/statusline.mjs`);
      const file = path.join(data, UF.TRAMPOLINE);
      const text = fs.readFileSync(file, 'utf8');
      // The pick is the same function the tests above run, copied in; the script name is checked before it is run.
      expect(text).toContain('const pickInstallRoot = function pickInstallRoot(');
      expect(text).toContain(String.raw`/^scripts\/orchestrator\/[\w-]+\.mjs$/`);
      expect(text).toBe(UF.trampolineSource({ projectDir: dir, fallbackRoot: PLUGIN_ROOT }));
      // Set the file 60 s back first: two calls inside one file-system tick would keep the same mtime even when the
      // second call rewrote the file (TEST-LEAKS-1).
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(file, old, old);
      const mtime = fs.statSync(file).mtimeMs;
      UF.stableStatusCommand({ dataDir: data, projectDir: dir, pluginRoot: PLUGIN_ROOT });
      expect(fs.statSync(file).mtimeMs).toBe(mtime);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
