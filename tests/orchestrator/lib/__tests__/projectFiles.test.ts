// =============================================================
// projectFiles.test.ts: after a plugin update the project still has its own copies of the docs and the mission template,
// and a status line path with the old version in it. Locks what ravenseat doctor, ravenseat setup and the pure rules say about them.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv } from '../../__tests__/helpers/runNode';
import { copyPairs, setupRecordFile } from '../../../../plugin/scripts/orchestrator/setup.mjs';

const require = createRequire(import.meta.url);
const PF = require('../../../../plugin/scripts/orchestrator/lib/projectFiles.js');
const CG = require('../../../../plugin/scripts/orchestrator/lib/contextGuard.js');
const SCRIPTS = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const PLUGIN = path.resolve(SCRIPTS, '..', '..');
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const tmp = () => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-pf-')));
  temporary.push(d);
  return d;
};
const put = (root: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
/** A small plugin folder, and a project set up from it. */
function pair() {
  const plugin = tmp();
  const project = tmp();
  put(plugin, '.claude-plugin/plugin.json', JSON.stringify({ version: '1.2.3' }));
  put(plugin, 'docs/mission-template.md', 'new template\nline two\n');
  put(plugin, 'docs/guide.md', 'new guide\n');
  put(plugin, 'CLAUDE.queue.md', 'rules\n');
  put(project, 'docs/queue/mission-template.md', 'new template\nline two\n');
  put(project, 'docs/queue/guide.md', 'new guide\n');
  put(project, 'CLAUDE.queue.md', 'rules\n');
  return { plugin, project };
}

describe('staleFiles', () => {
  it('nothing to say when the copies match, also with other line endings', () => {
    const { plugin, project } = pair();
    put(project, 'docs/queue/mission-template.md', 'new template\r\nline two\r\n');
    expect(PF.staleFiles(plugin, project)).toMatchObject({ version: '1.2.3', changed: [], missing: [], mission: false });
    expect(PF.staleMessage(PF.staleFiles(plugin, project))).toBeNull();
  });
  it('names a mission template that differs, and says what it means and how to replace it', () => {
    const { plugin, project } = pair();
    put(project, 'docs/queue/mission-template.md', 'old template\n');
    const s = PF.staleFiles(plugin, project);
    expect(s.mission).toBe(true);
    expect(s.changed).toEqual(['docs/queue/mission-template.md']);
    expect(PF.staleMessage(s)).toMatch(/mission-template\.md differs from plugin 1\.2\.3/);
    expect(PF.staleMessage(s)).toMatch(/old instructions/);
    expect(PF.STALE_FIX).toContain('ravenseat setup --overwrite');
    expect(PF.STALE_FIX).toMatch(/edits .* lost/);
    expect(PF.STALE_FIX).toMatch(/commit/);
  });
  // IN-21 #2: the copies setup --settings will not update itself (the owner edited them, or no base was recorded).
  it('editedCopies names edited copies and copies without a base, never an unedited one', () => {
    const { plugin, project } = pair();
    const data = path.join(project, 'scripts', '.queue');
    put(data, 'setup-base/CLAUDE.queue.md', 'old rules\n');
    put(project, 'CLAUDE.queue.md', 'old rules\n'); // unedited: setup updates it
    put(data, 'setup-base/docs/queue/mission-template.md', 'old template\n');
    put(project, 'docs/queue/mission-template.md', 'old template\nmine\n'); // edited, and the plugin moved on
    expect(PF.editedCopies(plugin, project, data)).toEqual(['docs/queue/mission-template.md']);
    // olderOnly leaves out a copy with only the owner's edits (the plugin text is still its base).
    put(data, 'setup-base/docs/queue/mission-template.md', 'new template\nline two\n');
    expect(PF.editedCopies(plugin, project, data, { olderOnly: true })).toEqual([]);
    expect(PF.editedCopies(plugin, project, data)).toEqual(['docs/queue/mission-template.md']);
    // No base recorded (an install from before bases were kept): named too.
    fs.rmSync(path.join(data, 'setup-base', 'docs'), { recursive: true });
    expect(PF.editedCopies(plugin, project, data, { olderOnly: true })).toEqual(['docs/queue/mission-template.md']);
  });
  it('a differing CLAUDE.queue.md and a missing mission template are named too', () => {
    const { plugin, project } = pair();
    put(project, 'CLAUDE.queue.md', 'old rules\n');
    fs.rmSync(path.join(project, 'docs/queue/mission-template.md'));
    const s = PF.staleFiles(plugin, project);
    expect(s).toMatchObject({ mission: false, changed: ['CLAUDE.queue.md'], missing: ['docs/queue/mission-template.md'] });
    expect(PF.staleMessage(s)).toContain('CLAUDE.queue.md');
    expect(PF.staleMessage(s)).toContain('docs/queue/mission-template.md');
  });
  // SETUP-SRC-2: only the mission template of the plugin's docs is copied; the other docs and queue.md's topic files
  // (docs/queue/*.md) stay in the plugin, so an old copy of them is not compared, refreshed or required.
  it('compares only the mission template of the docs; an old doc copy is not named', () => {
    const { plugin, project } = pair();
    put(plugin, 'docs/new.md', 'x\n');
    put(plugin, 'docs/queue/commands.md', 'commands\n');
    put(project, 'docs/queue/guide.md', 'old guide\n');
    put(project, 'docs/queue/queue/commands.md', 'old commands\n');
    expect(PF.pluginDocFiles(plugin)).toEqual(['mission-template.md']);
    expect(PF.COPIED_DOCS).toEqual(['mission-template.md']);
    const s = PF.staleFiles(plugin, project);
    expect(s).toMatchObject({ changed: [], missing: [], mission: false });
    expect(PF.staleMessage(s)).toBeNull();
    const data = path.join(project, 'scripts', '.queue');
    expect(PF.editedCopies(plugin, project, data)).toEqual([]);
    fs.rmSync(path.join(plugin, 'docs/mission-template.md'));
    expect(PF.pluginDocFiles(plugin)).toEqual([]);
  });
  it('setup copies only the mission template and CLAUDE.queue.md', () => {
    const project = tmp();
    const to = copyPairs(project).map(([, b]: string[]) => path.relative(project, b).split(path.sep).join('/'));
    expect(to).toEqual(['docs/queue/mission-template.md', 'CLAUDE.queue.md']);
  });
  it('says nothing for a project that is not set up, or an install without a plugin manifest', () => {
    const { plugin, project } = pair();
    expect(PF.staleFiles(plugin, tmp())).toBeNull();
    fs.rmSync(path.join(plugin, '.claude-plugin'), { recursive: true });
    expect(PF.staleFiles(plugin, project)).toBeNull();
  });
});

describe('staleStatusLines', () => {
  const line = (v: string) => JSON.stringify({ statusLine: { type: 'command', command: `node "C:/x/plugins/cache/ravenseat/ravenseat/${v}/scripts/orchestrator/statusline.mjs"` } });
  it('finds an old version in the shared and in the local settings', () => {
    const { plugin, project } = pair();
    put(project, '.claude/settings.json', line('0.8.14'));
    put(project, '.claude/settings.local.json', line('1.2.3'));
    expect(PF.staleStatusLines(plugin, project)).toEqual([{ file: '.claude/settings.json', version: '0.8.14' }]);
  });
  it('is quiet on the current version, a status line of your own and broken or missing files', () => {
    const { plugin, project } = pair();
    expect(PF.staleStatusLines(plugin, project)).toEqual([]);
    put(project, '.claude/settings.json', line('1.2.3'));
    put(project, '.claude/settings.local.json', '{ not json');
    expect(PF.staleStatusLines(plugin, project)).toEqual([]);
    put(project, '.claude/settings.json', JSON.stringify({ statusLine: { command: 'my-own.sh' } }));
    expect(PF.staleStatusLines(plugin, project)).toEqual([]);
  });
  // B7-UPGRADE-HOOKS (audit 2.3): a clone named ravenseat/ runs .../ravenseat/plugin/..., which read as version "plugin".
  it('only a version folder counts: a clone named ravenseat is not a stale version', () => {
    const { plugin, project } = pair();
    const clone = JSON.stringify({ statusLine: { command: 'node "C:\\src\\ravenseat\\plugin\\scripts\\orchestrator\\statusline.mjs"' } });
    put(project, '.claude/settings.local.json', clone);
    expect(PF.staleStatusLines(plugin, project)).toEqual([]);
    put(project, '.claude/settings.local.json', line('0.9.0-beta.1'));
    expect(PF.staleStatusLines(plugin, project)).toEqual([{ file: '.claude/settings.local.json', version: '0.9.0-beta.1' }]);
  });
  // KS-S42 (review B7-UPGRADE-HOOKS tests#2 L1): Windows PowerShell 5 Set-Content writes a BOM; setup's refreshStatusLine
  // gates on this list, so a BOM file read as "not JSON" would never be refreshed.
  it('a settings file that starts with a BOM is read: its old status line is found', () => {
    const { plugin, project } = pair();
    put(project, '.claude/settings.local.json', `﻿${line('0.8.14')}`);
    expect(PF.staleStatusLines(plugin, project)).toEqual([{ file: '.claude/settings.local.json', version: '0.8.14' }]);
  });
});

describe('through the commands', () => {
  function project() {
    const root = tmp();
    const g = (...a: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', env: cleanEnv() });
    g('init', '-q', '-b', 'main');
    put(root, 'README.md', 'x\n');
    g('add', 'README.md');
    g('commit', '-qm', 'start');
    return root;
  }
  it('ravenseat doctor warns about an old mission template and an old status line', () => {
    const root = project();
    put(root, 'docs/queue/mission-template.md', 'old template\n');
    put(root, '.claude/settings.json', JSON.stringify({ statusLine: { command: 'node "C:/x/ravenseat/0.0.1/scripts/orchestrator/statusline.mjs"' } }));
    const data = path.join(root, 'data');
    put(data, 'queue.json', JSON.stringify({ tasks: [], projects: {} }));
    put(root, 'queue.config.json', JSON.stringify({ baseBranch: 'main' }));
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'doctor', '--json'], {
      encoding: 'utf8',
      env: cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_GIT: root }),
    });
    const checks = JSON.parse(r.stdout).checks as { name: string; status: string; message: string; fix?: string }[];
    const files = checks.find((c) => c.name === 'project files' && /mission-template/.test(c.message));
    expect(files?.status).toBe('WARN');
    expect(files?.fix).toContain('ravenseat setup --overwrite');
    const status = checks.find((c) => c.name === 'project files' && /status line/.test(c.message));
    expect(status?.status).toBe('WARN');
    expect(status?.message).toContain('0.0.1');
    expect(status?.fix).toContain('ravenseat setup --settings');
  });
  // IN-21 #3: an imported CLAUDE.queue.md from before IN-17 has no rule block, and the rules came back only after the
  // first compaction (the plugin's copy). Doctor warns with the fix; a project that does not import the file is quiet.
  it('rulesMissing and ravenseat doctor: an imported CLAUDE.queue.md without the orchestrator rules is a WARN', () => {
    const root = project();
    put(root, 'CLAUDE.queue.md', '# Queue\n\nold rules only\n');
    expect(PF.rulesMissing(root)).toBeNull();
    put(root, 'CLAUDE.md', 'Mine\n\n@CLAUDE.queue.md\n');
    expect(PF.rulesMissing(root)).toEqual({ importer: 'CLAUDE.md' });
    const data = path.join(root, 'data');
    put(data, 'queue.json', JSON.stringify({ tasks: [], projects: {} }));
    put(root, 'queue.config.json', JSON.stringify({ baseBranch: 'main' }));
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'doctor', '--json'], {
      encoding: 'utf8',
      env: cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_GIT: root }),
    });
    const checks = JSON.parse(r.stdout).checks as { name: string; status: string; message: string; fix?: string }[];
    const rules = checks.find((c) => c.name === 'project files' && /Orchestrator rules/.test(c.message));
    expect(rules?.status).toBe('WARN');
    expect(rules?.fix).toContain('ravenseat setup --update --dry');
    // The plugin's own file has the block, so a current copy is quiet.
    put(root, 'CLAUDE.queue.md', fs.readFileSync(path.join(PLUGIN, 'CLAUDE.queue.md'), 'utf8'));
    expect(PF.rulesMissing(root)).toBeNull();
  });
  it('ravenseat setup names a kept file that differs, and says nothing about it after --overwrite', () => {
    const root = project();
    const setup = (...a: string[]) =>
      spawnSync(process.execPath, [path.join(SCRIPTS, 'setup.mjs'), '--target', root, ...a], { encoding: 'utf8', env: cleanEnv() });
    expect(setup().status).toBe(0);
    put(root, 'docs/queue/mission-template.md', 'old template\n');
    const again = setup();
    expect(again.stdout).toMatch(/mission-template\.md differs from plugin/);
    expect(again.stdout).toContain('ravenseat setup --overwrite');
    expect(setup('--overwrite').stdout).not.toMatch(/differs from plugin/);
    expect(fs.readFileSync(path.join(root, 'docs/queue/mission-template.md'), 'utf8')).toBe(fs.readFileSync(path.join(PLUGIN, 'docs/mission-template.md'), 'utf8'));
  });
  // SETUP-SRC-2: setup writes no copy of the plugin's docs (they went stale in the project while agents read them);
  // only the mission template (the project's own, missions are built from it) and CLAUDE.queue.md are copied.
  it('ravenseat setup writes no doc copy; an old copy is left alone, not refreshed and not required', () => {
    const root = project();
    const setup = (...a: string[]) =>
      spawnSync(process.execPath, [path.join(SCRIPTS, 'setup.mjs'), '--target', root, ...a], { encoding: 'utf8', env: cleanEnv() });
    expect(setup().status).toBe(0);
    expect(fs.readdirSync(path.join(root, 'docs', 'queue')).filter((f) => f.endsWith('.md'))).toEqual(['mission-template.md']);
    expect(fs.existsSync(path.join(root, 'docs', 'queue', 'queue'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'CLAUDE.queue.md'))).toBe(true);
    // A copy from an earlier setup stays as it is, through setup, --overwrite and --update, and no check names it.
    put(root, 'docs/queue/guide.md', 'an old copy\n');
    put(root, 'docs/queue/queue/commands.md', 'an old topic\n');
    for (const a of [[], ['--overwrite'], ['--update']]) {
      const r = setup(...a);
      expect(r.status).toBe(0);
      expect(r.stdout).not.toContain('guide.md');
      expect(r.stdout).not.toContain('queue/commands.md');
    }
    expect(fs.readFileSync(path.join(root, 'docs/queue/guide.md'), 'utf8')).toBe('an old copy\n');
    expect(fs.readFileSync(path.join(root, 'docs/queue/queue/commands.md'), 'utf8')).toBe('an old topic\n');
    expect(PF.staleMessage(PF.staleFiles(PLUGIN, root))).toBeNull();
    expect(PF.editedCopies(PLUGIN, root, path.dirname(setupRecordFile(root)))).toEqual([]);
  });
});

// EM-2: communication.mode picks the writing-style lines in the project's CLAUDE.queue.md. default: none (0 tokens);
// coworker (the default): the engineer rules plus one voice line; engineer: the engineer rules only.
describe('communication.mode (EM-2)', () => {
  const R = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry.js');
  const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
  it('the setting: a choice row next to the owner question rows, STANDARD coworker, a docs table row', () => {
    expect(KK.STANDARD.communication.mode).toBe('coworker');
    const row = R.rowFor('communication.mode');
    // SU-1 item 2: Basic, since it shapes every reply to the owner.
    expect(row).toMatchObject({ type: 'choice', title: 'Writing style', level: 'basic', weakens: null });
    expect(row.choices).toEqual(['default', 'coworker', 'engineer']);
    expect(PF.MODES).toEqual(row.choices);
    expect(fs.readFileSync(path.join(PLUGIN, 'docs', 'queue', 'configuration.md'), 'utf8')).toMatch(/^\| `communication\.mode` \| `coworker` \|.*\| Basic \|$/m);
  });
  it('ravenseat doctor FAILs a value that is not one of the three', () => {
    const root = tmp();
    const data = path.join(root, 'data');
    put(data, 'queue.json', JSON.stringify({ tasks: [], projects: {} }));
    const doctor = (mode: string) => {
      put(root, 'queue.config.json', JSON.stringify({ baseBranch: 'main', communication: { mode } }));
      const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'doctor', '--json'], {
        encoding: 'utf8',
        env: cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_GIT: root }),
      });
      return (JSON.parse(r.stdout).checks as { name: string; status: string; message: string }[]).filter((c) => c.name === 'config');
    };
    const bad = doctor('chatty').find((c) => c.status === 'FAIL');
    expect(bad?.message).toContain('communication.mode is "chatty", expected default, coworker or engineer');
    expect(doctor('engineer').some((c) => c.status === 'FAIL')).toBe(false);
  });
  const plugin = () => fs.readFileSync(path.join(PLUGIN, 'CLAUDE.queue.md'), 'utf8');
  it('forMode: coworker is the plugin text, engineer drops the voice line, default drops both; CRLF stays CRLF', () => {
    const t = plugin().replace(/\r\n/g, '\n');
    const rules = (x: string) => CG.orchestratorRules(x) as string;
    expect(rules(t)).toMatch(/\*\*To the owner:\*\* line one: the answer or verdict/);
    expect(rules(t)).toMatch(/\*\*Voice:\*\* calm, loyal coworker/);
    const eng = PF.forMode(t, 'engineer');
    expect(rules(eng)).toContain('**To the owner:**');
    expect(eng).not.toContain('**Voice:**');
    const none = PF.forMode(t, 'default');
    expect(none).not.toMatch(/\*\*(To the owner|Voice):\*\*/);
    expect(rules(none)).toContain('**Away loop:**');
    // Back again from the plugin's text, and the same from any mode to any mode.
    for (const m of PF.MODES) for (const n of PF.MODES) expect(PF.forMode(PF.forMode(t, m), n, t)).toBe(PF.forMode(t, n));
    expect(PF.forMode(t.replace(/\n/g, '\r\n'), 'engineer')).toBe(eng.replace(/\n/g, '\r\n'));
    // The style lines stand last in the section, before the next heading.
    expect(rules(t).trimEnd().split('\n').at(-1)).toMatch(/serious events\.$/);
  });
  it('after compaction the rule block read from the project copy carries the mode-correct lines', () => {
    const root = tmp();
    put(root, 'CLAUDE.queue.md', PF.forMode(plugin(), 'engineer'));
    const rules = CG.readOrchestratorRules([path.join(root, 'CLAUDE.queue.md'), path.join(PLUGIN, 'CLAUDE.queue.md')]);
    const text = CG.afterCompactText({ show: '', question: [], unpushed: 0, compactions: 1, g: CG.limits({}), rules });
    expect(text).toContain('**To the owner:** line one: the answer or verdict');
    expect(text).not.toContain('**Voice:**');
    put(root, 'CLAUDE.queue.md', PF.forMode(plugin(), 'default'));
    const none = CG.readOrchestratorRules([path.join(root, 'CLAUDE.queue.md'), path.join(PLUGIN, 'CLAUDE.queue.md')]);
    expect(none).toContain('**Away loop:**');
    expect(none).not.toContain('**To the owner:**');
  });
  it('setup writes the mode-correct copy; settings set switches it both ways; no drift is reported for it', () => {
    const root = tmp();
    const g = (...a: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', env: cleanEnv() });
    g('init', '-q', '-b', 'main');
    put(root, 'README.md', 'x\n');
    g('add', 'README.md');
    g('commit', '-qm', 'start');
    put(root, 'queue.config.json', JSON.stringify({ baseBranch: 'main', communication: { mode: 'engineer' } }));
    const setup = spawnSync(process.execPath, [path.join(SCRIPTS, 'setup.mjs'), '--target', root], { encoding: 'utf8', env: cleanEnv() });
    expect(setup.status).toBe(0);
    // The closing tip names the setting once, on the run that wrote the copy, not on later runs.
    expect(setup.stdout.split('communication.mode').length - 1).toBe(1);
    expect(setup.stdout).toMatch(/Writing style: engineer .*ravenseat settings set communication\.mode/);
    expect(spawnSync(process.execPath, [path.join(SCRIPTS, 'setup.mjs'), '--target', root], { encoding: 'utf8', env: cleanEnv() }).stdout).not.toContain('communication.mode');
    const copy = () => fs.readFileSync(path.join(root, 'CLAUDE.queue.md'), 'utf8').replace(/\r\n/g, '\n');
    const want = (m: string) => PF.forMode(plugin().replace(/\r\n/g, '\n'), m);
    expect(copy()).toBe(want('engineer'));
    const data = path.join(root, 'data');
    put(data, 'queue.json', JSON.stringify({ tasks: [], projects: {} }));
    const set = (m: string) =>
      spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'settings', 'set', 'communication.mode', m], {
        encoding: 'utf8',
        cwd: root,
        env: cleanEnv({ QUEUE_ROOT: root, QUEUE_FOLDER: data, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_GIT: root }),
      });
    const off = set('default');
    expect(off.status).toBe(0);
    expect(off.stdout).toContain('CLAUDE.queue.md: writing-style lines set to default');
    expect(copy()).toBe(want('default'));
    expect(copy()).not.toMatch(/\*\*(To the owner|Voice):\*\*/);
    expect(set('coworker').status).toBe(0);
    expect(copy()).toBe(want('coworker'));
    expect(set('engineer').status).toBe(0);
    expect(copy()).toBe(want('engineer'));
    // A mode-correct copy is no drift: the rules check and the unedited-copy check both stay quiet.
    expect(PF.rulesMissing(root)).toBeNull();
    const fake = tmp();
    put(fake, '.claude-plugin/plugin.json', JSON.stringify({ version: '9.9.9' }));
    put(fake, 'CLAUDE.queue.md', plugin());
    for (const f of fs.readdirSync(path.join(PLUGIN, 'docs')).filter((x) => x.endsWith('.md')))
      put(fake, `docs/${f}`, fs.readFileSync(path.join(PLUGIN, 'docs', f), 'utf8'));
    expect(PF.staleFiles(fake, root)?.changed).not.toContain('CLAUDE.queue.md');
    const setupData = path.dirname(setupRecordFile(root));
    expect(PF.editedCopies(PLUGIN, root, setupData)).not.toContain('CLAUDE.queue.md');
    // The owner's own edit elsewhere in the copy survives a switch.
    fs.appendFileSync(path.join(root, 'CLAUDE.queue.md'), '\n## Mine\n- keep me\n');
    expect(set('default').status).toBe(0);
    expect(copy()).toContain('- keep me');
    expect(copy()).not.toContain('**To the owner:**');
  });
});
