// =============================================================
// pluginManifest.test.ts: the plugin format (lib/pluginManifest.js, PLUGIN-FORMAT-1) and a plugin folder through
// `ravenseat plugins` (cli/hooks.mjs hooksMain, lib/hookCatalog.js).
//
// Locks: (1) a folder plugin is listed, turned on, run on its event and turned off; (2) a broken or missing file, a higher
// format, a script outside the folder, a link and a second plugin with the same name each give one plain line and the
// others are still listed; (3) wants and may in the file never give a power, board is never run, an env value is never
// shown; (4) open for later: unknown events, needs and wants words are no error; (5) the plugin's name, not index.mjs, is its
// name in the list and the log; (6) a plugin that watches the time log is turned on from now, "*" and groups never reach a
// step that waits, and a paused one says why.
// Unit level: temp folders and a stubbed runner, no child process.
// =============================================================
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hooksMain } from '../../../../plugin/scripts/orchestrator/cli/hooks.mjs';
import { pluginMain } from '../../../../plugin/scripts/orchestrator/cli/pluginCommand.mjs';
import { hooksList } from '../../../../plugin/scripts/orchestrator/queue-board/api/hooks.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const PM = require(`${LIB}/pluginManifest.js`);
const HC = require(`${LIB}/hookCatalog.js`);
const UH = require(`${LIB}/userHooks.js`);

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const base = { format: 1, name: 'slack-merged', version: '1.0.0', title: 'Slack message on merge', run: ['node', 'index.mjs'], events: ['after.merge'] };
const HOOKS = ['.ravenseat', 'hooks'];

function project(config: Any = { baseBranch: 'main' }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugin-')));
  temps.push(root);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
  return { root, configFile };
}
/** Writes one plugin folder; manifest: an object, a raw text, or null for none. */
function plugin(root: string, folder: string, manifest: Any, script: string | null = 'index.mjs') {
  const dir = path.join(root, ...HOOKS, folder);
  fs.mkdirSync(dir, { recursive: true });
  if (manifest !== null) fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  if (script) fs.writeFileSync(path.join(dir, script), '// plugin\n');
  return dir;
}
const readConfig = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
function cli(p: { root: string; configFile: string }, args: string[], more: Any = {}) {
  const lines: string[] = [];
  const code = hooksMain(args, { cfg: readConfig(p.configFile), ...p, out: (l: string) => lines.push(l), env: {}, ...more });
  return { code, lines, text: lines.join('\n') };
}
const check = (extra: Any) => PM.checkManifest({ ...base, ...extra });
const names = (r: Any) => r.plugins.map((p: Any) => p.name);

describe('a folder plugin from the list to off (acceptance 1)', () => {
  it('is listed off, turned on, run on its event under its own name, and turned off with the folder kept', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, run: ['node', './index.mjs', '--quiet'], timeoutSec: 60 });
    const off = cli(p, []);
    expect(off.code).toBe(0);
    expect(off.lines).toContain('  slack-merged 1.0.0: Slack message on merge (events after.merge; off)');

    expect(cli(p, ['enable', 'slack-merged']).code).toBe(0);
    const cmd = ['node', '.ravenseat/hooks/slack-merged/index.mjs', '--quiet'];
    expect(readConfig(p.configFile).hooks).toEqual({ 'after.merge': [{ plugin: 'slack-merged', cmd, timeoutSec: 60, required: false }] });
    expect(cli(p, []).text).toContain('on for after.merge');
    const before = fs.readFileSync(p.configFile, 'utf8');
    expect(cli(p, ['enable', 'slack-merged']).text).toMatch(/already runs/);
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);

    const seen: Any[] = [];
    const run = (o: Any) => {
      seen.push(o);
      return { ok: true, exit: 0, timedOut: false, durationSec: 0.1, tail: [], stdout: '{"note":"sent"}' };
    };
    const test = cli(p, ['test', 'after.merge'], { run });
    expect(test.code).toBe(0);
    expect(seen[0]).toMatchObject({ argv: cmd, cwd: p.root, timeoutSec: 60 });
    expect(test.lines).toContain('hook slack-merged: exit 0 in 0.1 s');

    expect(cli(p, ['disable', 'slack-merged']).code).toBe(0);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
    expect(fs.existsSync(path.join(p.root, ...HOOKS, 'slack-merged', 'index.mjs'))).toBe(true);
    expect(cli(p, ['disable', 'slack-merged']).text).toMatch(/not enabled/);
  });

  it('is turned off also when its file is broken, and the user\'s other entries stay', () => {
    const own = { cmd: ['node', '.ravenseat/hooks/own.mjs'] };
    const p = project({ hooks: { 'after.merge': [own] } });
    const dir = plugin(p.root, 'slack-merged', base);
    cli(p, ['enable', 'slack-merged']);
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), '{');
    expect(cli(p, ['enable', 'slack-merged'])).toMatchObject({ code: 1 });
    expect(cli(p, ['disable', 'slack-merged']).code).toBe(0);
    expect(readConfig(p.configFile).hooks).toEqual({ 'after.merge': [own] });
  });

  it('--block is written only for a plugin with canBlock', () => {
    const p = project();
    plugin(p.root, 'rules', { ...base, name: 'rules', events: ['before.merge'], canBlock: true });
    plugin(p.root, 'slack-merged', base);
    expect(cli(p, ['enable', 'rules', '--block']).code).toBe(0);
    expect(readConfig(p.configFile).hooks['before.merge'][0].cmd).toContain('--block');
    expect(cli(p, ['enable', 'slack-merged', '--block']).code).toBe(2);
    expect(cli(p, ['enable', 'nope'])).toMatchObject({ code: 2 });
  });

  it.each(['before.merge', 'worktree.created'])('the list and enable say that a plugin on %s can stop that step, also without canBlock', (event) => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, events: ['after.merge', event] });
    const line = `Can stop a step: ${event} waits for this plugin, and its answer can stop it, with or without --block.`;
    expect(cli(p, []).lines).toContain(`    ${line}`);
    const refused = cli(p, ['enable', 'slack-merged', '--block']);
    expect(refused.code).toBe(2);
    expect(refused.text).not.toMatch(/never blocks/);
    expect(refused.lines).toContain(line);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
    expect(cli(p, ['enable', 'slack-merged']).lines).toContain(line);
  });

  it('a plugin only on events that never wait gets no such line', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, events: ['after.merge', 'task.added'] });
    expect(cli(p, []).text).not.toMatch(/Can stop a step/);
    expect(cli(p, ['enable', 'slack-merged']).text).not.toMatch(/Can stop a step/);
  });

  it('an update that drops an event: the list still says it can stop that step, and enable again takes the old entry away', () => {
    const own = { cmd: ['node', '.ravenseat/hooks/own.mjs'] };
    const p = project({ hooks: { 'before.merge': [own] } });
    plugin(p.root, 'slack-merged', { ...base, events: ['after.merge', 'before.merge'] });
    cli(p, ['enable', 'slack-merged']);
    plugin(p.root, 'slack-merged', base);
    expect(cli(p, []).text).toMatch(/Can stop a step: before\.merge/);
    const again = cli(p, ['enable', 'slack-merged']);
    expect(again.code).toBe(0);
    expect(again.text).toMatch(/hooks\.before\.merge no longer runs/);
    expect(again.text).not.toMatch(/Can stop a step/);
    const { hooks } = readConfig(p.configFile);
    expect(hooks['before.merge']).toEqual([own]);
    expect(hooks['after.merge']).toHaveLength(1);
  });

  it('enable keeps an entry the user wrote by hand on another event, and says that it can stop the step', () => {
    const byHand = { cmd: ['node', '.ravenseat/hooks/slack-merged/index.mjs'] };
    const p = project({ hooks: { 'before.merge': [byHand] } });
    plugin(p.root, 'slack-merged', base);
    expect(cli(p, ['enable', 'slack-merged']).text).toMatch(/Can stop a step: before\.merge/);
    expect(readConfig(p.configFile).hooks['before.merge']).toEqual([byHand]);
  });

  it('an entry the user wrote by hand on a listed event gets the name, and stays when an update drops that event', () => {
    const byHand = { cmd: ['node', '.ravenseat/hooks/slack-merged/index.mjs'] };
    const p = project({ hooks: { 'before.merge': [byHand] } });
    plugin(p.root, 'slack-merged', { ...base, events: ['after.merge', 'before.merge'] });
    cli(p, ['enable', 'slack-merged']);
    expect(readConfig(p.configFile).hooks['before.merge']).toEqual([{ ...byHand, plugin: 'slack-merged' }]);
    plugin(p.root, 'slack-merged', base);
    const again = cli(p, ['enable', 'slack-merged']);
    expect(again.text).toMatch(/Can stop a step: before\.merge/);
    expect(again.text).not.toMatch(/no longer runs/);
    expect(readConfig(p.configFile).hooks['before.merge']).toEqual([{ ...byHand, plugin: 'slack-merged' }]);
  });

  it('enable says one line for each event where an entry of the user\'s own stays, whatever the event', () => {
    const byHand = { cmd: ['node', '.ravenseat/hooks/slack-merged/index.mjs'] };
    const p = project({ hooks: { '*': [byHand], 'after.push': [byHand], 'before.merge': [byHand], 'after.merge': [byHand] } });
    plugin(p.root, 'slack-merged', base);
    const r = cli(p, ['enable', 'slack-merged']);
    expect(r.code).toBe(0);
    const kept = r.text.split('\n').filter((l: string) => l.includes('keeps the entry you wrote'));
    expect(kept.map((l: string) => l.trim().split(' ')[0])).toEqual(['hooks.*', 'hooks.after.push', 'hooks.before.merge']);
    const { hooks } = readConfig(p.configFile);
    for (const ev of ['*', 'after.push', 'before.merge']) expect(hooks[ev], ev).toEqual([byHand]);
  });

  it('a hand-written entry with required false counts as the plugin\'s own once enable put the name on it', () => {
    const byHand = { cmd: ['node', '.ravenseat/hooks/slack-merged/index.mjs'], required: false };
    const p = project({ hooks: { 'before.merge': [byHand] } });
    plugin(p.root, 'slack-merged', { ...base, events: ['after.merge', 'before.merge'] });
    cli(p, ['enable', 'slack-merged']);
    plugin(p.root, 'slack-merged', base);
    const again = cli(p, ['enable', 'slack-merged']);
    expect(again.text).toMatch(/hooks\.before\.merge no longer runs/);
    expect(again.text).not.toMatch(/keeps the entry you wrote/);
    expect(readConfig(p.configFile).hooks['before.merge']).toBeUndefined();
  });

  it('the board shows a plugin that is on under its own name, with its last run from the log', () => {
    const p = project();
    plugin(p.root, 'slack-merged', base);
    cli(p, ['enable', 'slack-merged']);
    const { hooks } = UH.readHooks(readConfig(p.configFile));
    const run = () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0, tail: [], stdout: '' });
    const rows = UH.runAll('after.merge', {}, { hooks, root: p.root, run }).map((r: Any) => JSON.stringify(UH.logRow(r)));
    const folder = path.join(p.root, '.queue');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, UH.LOG_FILE), `${rows.join('\n')}\n`);
    const { own } = hooksList({ ...p, folder, env: {} });
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ event: 'after.merge', name: 'slack-merged', last: { exit: 0 } });
  });
});

describe('failure paths', () => {
  it('a broken file and a missing one give one plain line each, and the others are still listed', () => {
    const p = project();
    plugin(p.root, 'broken', '{ "token": "fake-secret-in-broken-file"');
    plugin(p.root, 'empty', null);
    plugin(p.root, 'slack-merged', base);
    const r = cli(p, []);
    expect(r.code).toBe(1);
    expect(r.lines).toContain('PLUGIN: .ravenseat/hooks/broken: ravenseat-plugin.json is not valid JSON');
    expect(r.lines).toContain('PLUGIN: .ravenseat/hooks/empty: has no ravenseat-plugin.json, so it is not read as a plugin');
    expect(r.text).toContain('slack-merged 1.0.0');
    expect(r.text).not.toContain('fake-secret');
  });

  it('a folder without the file is no error on its own, and no hooks folder at all is empty', () => {
    const p = project();
    expect(PM.readPlugins(p.root)).toEqual({ plugins: [], problems: [] });
    plugin(p.root, 'helpers', null);
    expect(cli(p, []).code).toBe(0);
  });

  it('a hooks folder that cannot be read is a line, never an empty list', () => {
    const p = project();
    fs.mkdirSync(path.join(p.root, '.ravenseat'));
    fs.writeFileSync(path.join(p.root, ...HOOKS), 'a file');
    expect(PM.readPlugins(p.root).problems).toHaveLength(1);
  });

  it('a higher format is refused with a line that says to update Ravenseat, before any other field is read', () => {
    expect(PM.checkManifest({ format: 2, shape: 'new' }).error).toMatch(/format 2.*update Ravenseat/);
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, format: 2 });
    expect(cli(p, ['enable', 'slack-merged']).text).toMatch(/update Ravenseat.*Nothing was changed/);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
    expect(check({ format: '1' }).error).toMatch(/needs "format": 1/);
  });

  it.each([
    [['node', '../other/index.mjs']],
    [['node', 'lib/../../x.mjs']],
    [['node', '/opt/x.mjs']],
    [['node', 'C:/x.mjs']],
    [['node', 'lib\\x.mjs']],
    [['/usr/bin/node', 'index.mjs']],
    [['./index.mjs', 'index.mjs']],
    [['node', 'index.mjs', '../../x.json']],
    [['node', 'index.mjs', '--config=../x.json']],
    [['node', 'index.mjs', '--block']],
    [['node', '--eval', 'index.mjs', '..']],
    [['node']],
    ['node index.mjs'],
  ])('run %j is refused', (run) => {
    expect(check({ run }).error).toMatch(/run/);
  });

  // NUL, newline, escape, C1 CSI, zero width space, right-to-left override and isolate, line separator, byte order mark;
  // shown as nothing without being a format character: grapheme joiner, Hangul filler, variation selector, blank
  // braille, a lone high and a lone low surrogate.
  it.each([0, 0x0a, 0x1b, 0x9b, 0x200b, 0x202e, 0x2066, 0x2028, 0xfeff, 0x034f, 0x3164, 0xfe0f, 0x2800, 0xd800, 0xdc00])('run with character %i is refused, and the character is never printed', (code) => {
    const ch = String.fromCharCode(code);
    for (const run of [['node', 'index.mjs', `--a${ch}b`], ['node', `index${ch}.mjs`], [`node${ch}`, 'index.mjs']]) expect(check({ run }).error).toMatch(/run must not hold control/);
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, run: ['node', 'index.mjs', `--a${ch}b`] });
    for (const r of [cli(p, ['enable', 'slack-merged']), cli(p, [])]) {
      expect(r.code).toBe(1);
      expect(r.lines.some((l) => l.includes(ch))).toBe(false);
    }
    expect(readConfig(p.configFile).hooks).toBeUndefined();
  });

  it('run keeps ordinary arguments, also with spaces and letters outside ASCII', () => {
    expect(check({ run: ['node', 'index.mjs', '--title', 'Ny oppgave på tavla', String.fromCodePoint(0x1f600)] }).error).toBeNull();
  });

  it('an entry that cannot be looked up gives one line, and the other plugins are still listed', () => {
    const p = project();
    plugin(p.root, 'slack-merged', base);
    const loop = path.join(p.root, ...HOOKS, 'loop');
    fs.symlinkSync(loop, loop, 'junction');
    const r = PM.readPlugins(p.root);
    expect(names(r)).toEqual(['slack-merged']);
    expect(r.problems).toEqual([{ folder: 'loop', line: expect.stringMatching(/^\.ravenseat\/hooks\/loop: could not be read \(\w+\)$/), missing: false }]);
  });

  it('a script or a plugin folder reached through a link is refused, and so is a missing script', () => {
    const p = project();
    const outside = path.join(p.root, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'index.mjs'), '');
    fs.writeFileSync(path.join(outside, 'ravenseat-plugin.json'), JSON.stringify({ ...base, name: 'linked' }));
    // A junction needs no rights on Windows; elsewhere the type is ignored.
    fs.symlinkSync(outside, path.join(plugin(p.root, 'inner', { ...base, name: 'inner', run: ['node', 'lib/index.mjs'] }), 'lib'), 'junction');
    fs.symlinkSync(outside, path.join(p.root, ...HOOKS, 'linked'), 'junction');
    plugin(p.root, 'gone', { ...base, name: 'gone' }, null);
    const r = PM.readPlugins(p.root);
    expect(names(r)).toEqual([]);
    const line = (folder: string) => r.problems.find((x: Any) => x.folder === folder).line;
    expect(line('inner')).toMatch(/lib\/index\.mjs is a link/);
    expect(line('linked')).toMatch(/folder is a link/);
    expect(line('gone')).toMatch(/index\.mjs is missing/);
  });

  it('two plugins with one name: the second is refused; a sample\'s name is taken too', () => {
    const p = project();
    plugin(p.root, 'slack-merged', base);
    plugin(p.root, 'slack-merged-2', base);
    plugin(p.root, 'commitlint', { ...base, name: 'commitlint' });
    const r = HC.installedPlugins({ root: p.root });
    expect(names(r)).toEqual(['slack-merged']);
    expect(r.problems.map((x: Any) => x.line)).toEqual([
      '.ravenseat/hooks/commitlint: the name commitlint is already used by a sample that ships with Ravenseat',
      '.ravenseat/hooks/slack-merged-2: the name slack-merged is already used by the plugin in .ravenseat/hooks/slack-merged',
    ]);
  });

  it('wrong fields are named in one line; unknown fields are ignored', () => {
    const { error } = check({ name: 'Bad Name', homepage: ['java', 'script:x'].join(''), env: [{ name: 'A=fake-value' }], board: [], timeoutSec: 0 });
    for (const word of ['name', 'homepage', 'env', 'board', 'timeoutSec']) expect(error).toContain(word);
    expect(error).not.toContain('fake-value');
    expect(check({ later: { x: 1 } }).error).toBeNull();
    expect(check({ timeoutSec: 9999 }).plugin.timeoutSec).toBe(600);
  });
});

describe('no power, no board, no env value (acceptance 3)', () => {
  it('wants and may in the file give no may on the entry, and the hook has no power', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, events: ['before.merge'], wants: ['approve', { power: 'grant-files', why: 'to add tests' }], may: ['approve'] });
    const on = cli(p, ['enable', 'slack-merged']);
    expect(on.text).toMatch(/Asks for: approve, grant-files \(to add tests\)\. The plugin cannot turn that on/);
    const cfg = readConfig(p.configFile);
    expect(JSON.stringify(cfg)).not.toContain('"may"');
    expect(UH.readHooks(cfg).hooks['before.merge'][0].may).toBeUndefined();
  });

  it('board parts are shown as needing a newer Ravenseat and never reach the config', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, board: { panels: [{ title: 'Merges', run: ['node', 'panel.mjs'] }] } });
    expect(cli(p, []).text).toMatch(/Needs a newer Ravenseat.*board parts/);
    cli(p, ['enable', 'slack-merged']);
    expect(fs.readFileSync(p.configFile, 'utf8')).not.toContain('panel.mjs');
    expect(check({ board: { panels: ['x'] } }).error).toMatch(/board/);
    expect(check({ board: { panels: [], pages: [] } }).plugin.boardParts).toBe(false);
  });

  it('a missing env name is listed, a set one is not, and no value is printed', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, env: [{ name: 'A_URL', required: true }, { name: 'B_URL', required: true }, { name: 'C_URL' }] });
    const r = cli(p, [], { env: { B_URL: 'fake-value-b' } });
    expect(r.lines).toContain('    Not set in your environment: A_URL');
    expect(r.text).not.toContain('fake-value-b');
  });

  it('a text from the file cannot write control codes to the terminal', () => {
    expect(check({ title: `A${String.fromCharCode(27, 10, 0x9b, 0x202e)}B` }).plugin.title).toBe('A B');
  });
});

describe('watched events (PLUGIN-EVENTS-1)', () => {
  const PP = require(`${LIB}/pluginPump.js`);
  const watcher = { ...base, events: ['*'], needs: ['events.all'] };

  it('a plugin that only watches is listed, turned on with one entry per name, and turned off', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, events: ['*', 'gate.*', 'log.undone'], needs: ['events.all'] });
    const on = cli(p, ['enable', 'slack-merged']);
    expect(on.code).toBe(0);
    expect(on.text).not.toMatch(/newer Ravenseat|hooks test/);
    expect(on.lines).toContain('It gets every new event it watches from now on, in batches. Nothing older is sent.');
    const { hooks } = readConfig(p.configFile);
    const entry = { plugin: 'slack-merged', cmd: ['node', '.ravenseat/hooks/slack-merged/index.mjs'], required: false };
    expect(hooks).toEqual({ '*': [entry], 'gate.*': [entry], 'log.undone': [entry] });
    expect(UH.readHooks({ hooks })).toEqual({ hooks: {}, errors: [] });
    expect(cli(p, []).code).toBe(0);
    expect(cli(p, []).text).toContain('on for *, gate.*, log.undone');
    expect(cli(p, ['disable', 'slack-merged']).code).toBe(0);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
  });

  it('enable writes the start position in the project\'s own data folder; a second enable leaves it', () => {
    const p = project({ dataFolder: 'q' });
    plugin(p.root, 'slack-merged', watcher);
    const folder = path.join(p.root, 'q');
    fs.mkdirSync(folder);
    const log = path.join(folder, 'times.jsonl');
    fs.writeFileSync(log, '{"time":"2026-12-23T10:00:00.000Z","event":"gate"}\n');
    cli(p, ['enable', 'slack-merged']);
    const first = PP.readState(folder, 'slack-merged');
    expect(first.pos.offset).toBe(fs.statSync(log).size);
    fs.appendFileSync(log, '{"time":"2026-12-23T10:00:01.000Z","event":"gate"}\n');
    cli(p, ['enable', 'slack-merged']);
    expect(PP.readState(folder, 'slack-merged')).toEqual(first);
  });

  it('the list shows why a plugin is paused, and enable starts it again from now', () => {
    const p = project({ dataFolder: 'q' });
    plugin(p.root, 'slack-merged', watcher);
    cli(p, ['enable', 'slack-merged']);
    const folder = path.join(p.root, 'q');
    const file = path.join(folder, 'plugin-events', 'slack-merged.json');
    fs.writeFileSync(file, JSON.stringify({ ...readConfig(file), fails: 5, paused: { at: 'x', reason: '5 batches in a row failed, the last one: exit 1' } }));
    expect(cli(p, []).lines).toContain('    Paused, gets no events: 5 batches in a row failed, the last one: exit 1. Start it again with: ravenseat plugins enable slack-merged');
    expect(cli(p, ['enable', 'slack-merged']).code).toBe(0);
    expect(PP.readState(folder, 'slack-merged')).toMatchObject({ paused: null, fails: 0 });
    expect(cli(p, []).text).not.toMatch(/Paused/);
  });

  it('turned off and on again: it starts at the end of the log, not where it was', () => {
    const p = project({ dataFolder: 'q' });
    plugin(p.root, 'slack-merged', watcher);
    const folder = path.join(p.root, 'q');
    const log = path.join(folder, 'times.jsonl');
    const row = '{"time":"2026-12-23T10:00:00.000Z","event":"gate"}\n';
    fs.mkdirSync(folder);
    fs.writeFileSync(log, row);
    cli(p, ['enable', 'slack-merged']);
    const old = PP.readState(folder, 'slack-merged');
    cli(p, ['disable', 'slack-merged']);
    expect(PP.readState(folder, 'slack-merged')).toBeNull();
    fs.appendFileSync(log, row);
    // Also when an older state is still there (it was taken out by hand).
    fs.writeFileSync(path.join(folder, 'plugin-events', 'slack-merged.json'), JSON.stringify(old));
    cli(p, ['enable', 'slack-merged']);
    expect(PP.readState(folder, 'slack-merged').pos.offset).toBe(2 * row.length);
  });

  it('a config that cannot be written: the position and the pause stay as they were', () => {
    const p = project({ dataFolder: 'q' });
    plugin(p.root, 'slack-merged', watcher);
    cli(p, ['enable', 'slack-merged']);
    const folder = path.join(p.root, 'q');
    const file = path.join(folder, 'plugin-events', 'slack-merged.json');
    const paused = JSON.stringify({ ...readConfig(file), fails: 5, paused: { at: 'x', reason: 'why' } });
    fs.writeFileSync(file, paused);
    fs.writeFileSync(p.configFile, JSON.stringify({ dataFolder: 'q' }));
    const write = () => {
      throw new Error('disk full');
    };
    expect(HC.enableSample('slack-merged', { ...p, write })).toMatchObject({ code: 1 });
    expect(fs.readFileSync(file, 'utf8')).toBe(paused);
  });

  it('enable says that a watcher gets whole log rows and texts from the queue; a plugin with only direct events gets no such line', () => {
    const p = project();
    plugin(p.root, 'slack-merged', watcher);
    const said = [
      'It gets whole rows of the time log, also owner decisions, setting values and reasons.',
      '"*" and the task, question, review and plan events also send task titles, question texts, the owner\'s answers and review findings.',
    ];
    expect(cli(p, ['enable', 'slack-merged']).lines).toEqual(expect.arrayContaining(said));
    const q = project();
    plugin(q.root, 'slack-merged', base);
    const direct = cli(q, ['enable', 'slack-merged']).lines;
    for (const line of said) expect(direct).not.toContain(line);
  });

  it('"*" and groups only watch: they never put a plugin on a step that waits for it', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, events: ['*', 'before.*', 'worktree.*', 'task.*'] });
    const on = cli(p, ['enable', 'slack-merged']);
    expect(on.code).toBe(0);
    expect(on.text).not.toMatch(/Can stop a step/);
    expect(on.text).toMatch(/Needs a newer Ravenseat.*event before\.\*, event worktree\.\*/);
    const cfg = readConfig(p.configFile);
    expect(Object.keys(cfg.hooks)).toEqual(['*', 'task.*']);
    expect(UH.readHooks(cfg).hooks).toEqual({});
    expect(check({ events: ['*', 'before.merge'] }).plugin.events).toEqual(['*', 'before.merge']);
  });
});

const COMMAND = { name: 'report', run: ['node', 'report.mjs'] };

describe('a plugin with no events', () => {
  const PANEL = { name: 'merges', title: 'Merges', run: ['node', 'panel.mjs'] };
  const PAGE = { name: 'week', title: 'Week', file: 'week.html' };
  const NONE = [undefined, []];

  it.each([
    ['command', { commands: [COMMAND] }],
    ['panel', { board: { panels: [PANEL] } }],
    ['page', { board: { pages: [PAGE] } }],
  ])('with only a %s is accepted and has an empty list of events', (_kind, part) => {
    for (const events of NONE) expect(check({ ...part, events })).toMatchObject({ error: null, plugin: { events: [], laterEvents: [] } });
  });

  it('with only an issue source is accepted, when needs names it', () => {
    const issues = { run: ['node', 'issues.mjs'], every: '1h' };
    for (const events of NONE) expect(check({ events, needs: ['issues'], issues })).toMatchObject({ error: null, plugin: { issues: { ...issues, script: 'issues.mjs' } } });
    expect(check({ events: [], issues }).error).toBe('issues needs the word "issues" in needs: add "needs": ["issues"]');
    expect(check({ needs: ['issues'], issues: { ...issues, every: '5s' } }).error).toMatch(/^issues: every must be a time/);
    expect(check({ needs: ['issues'], issues: { run: ['node', '../x.mjs'] } }).error).toMatch(/^issues: the script in run must be a file in the plugin's own folder/);
    expect(check({ name: 'github', needs: ['issues'], issues }).error).toMatch(/that is the built-in one/);
  });

  it('with no command, panel, page or issue source is refused with one sentence', () => {
    const error = 'the plugin needs at least one event ("after.merge"), group ("gate.*") or "*" in events, or a command, panel, page or issue source';
    for (const events of NONE)
      for (const part of [{}, { commands: [] }, { board: {} }, { board: { panels: [], pages: [] } }]) expect(check({ ...part, events }).error).toBe(error);
  });

  it('with a broken command names only the command', () => {
    expect(check({ events: [], commands: [{ name: 'report', run: ['node'] }] }).error).toMatch(/^command report: run must be a list[^;]*$/);
  });

  it('with poll is refused: poll needs an event to watch', () => {
    for (const events of NONE) expect(check({ events, commands: [COMMAND], needs: ['poll'], poll: 5 }).error).toBe('poll needs an event to watch in events, such as "question.opened"');
  });

  it('is read from its folder', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, events: undefined, needs: ['commands'], commands: [COMMAND] });
    expect(PM.readPlugins(p.root)).toMatchObject({ plugins: [{ name: 'slack-merged', events: [] }], problems: [] });
  });

  const only = { ...base, events: undefined, needs: ['commands'], commands: [COMMAND] };
  const cmd = ['node', '.ravenseat/hooks/slack-merged/index.mjs'];
  /** What `ravenseat slack-merged report` starts, and what it says. */
  function runReport(p: Any) {
    const started: string[][] = [];
    const said: string[] = [];
    const say = (l: string) => said.push(l);
    const start = (_program: string, argv: string[]) => (started.push(argv), { status: 0 });
    const code = pluginMain(['slack-merged', 'report', '--since', '7d'], { root: p.root, hooks: readConfig(p.configFile).hooks, env: {}, out: say, err: say, start });
    return { code, started, said: said.join('\n') };
  }

  it('is turned on under hooks.no-event, its command runs, nothing runs on an event, and it is turned off again', () => {
    const p = project();
    const dir = plugin(p.root, 'slack-merged', only);
    fs.writeFileSync(path.join(dir, 'report.mjs'), '// report\n');
    expect(cli(p, []).lines).toContain('  slack-merged 1.0.0: Slack message on merge (events none; off)');
    expect(runReport(p)).toMatchObject({ code: 1, started: [] });

    const on = cli(p, ['enable', 'slack-merged']);
    expect(on.code, on.text).toBe(0);
    expect(on.lines[0]).toBe('slack-merged is on. It runs on no event: only its commands, panels, pages and issues are used (hooks.no-event in queue.config.json updated).');
    expect(on.lines).toContain('Nothing ran. Try it with: ravenseat slack-merged report');
    expect(readConfig(p.configFile).hooks).toEqual({ 'no-event': [{ plugin: 'slack-merged', cmd, required: false }] });
    expect(runReport(p)).toEqual({ code: 0, started: [[path.join(dir, 'report.mjs'), '--since', '7d']], said: '' });

    const list = cli(p, []);
    expect(list).toMatchObject({ code: 0 });
    expect(list.lines).toContain('  slack-merged 1.0.0: Slack message on merge (events none; on)');
    expect(list.text).not.toMatch(/CONFIG|no-event/);

    const before = fs.readFileSync(p.configFile, 'utf8');
    expect(cli(p, ['enable', 'slack-merged']).lines[0]).toBe('slack-merged is on already (queue.config.json not changed).');
    expect(fs.readFileSync(p.configFile, 'utf8')).toBe(before);

    expect(cli(p, ['disable', 'slack-merged']).code).toBe(0);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
    expect(runReport(p)).toMatchObject({ code: 1, started: [] });
  });

  it('enable follows a file that gets its first event, and one that loses its last', () => {
    const p = project();
    plugin(p.root, 'slack-merged', only);
    cli(p, ['enable', 'slack-merged']);
    plugin(p.root, 'slack-merged', { ...only, events: ['after.merge'] });
    const gets = cli(p, ['enable', 'slack-merged']);
    expect(gets.lines).toContain('hooks.no-event no longer names slack-merged: its file names an event now (queue.config.json updated).');
    expect(readConfig(p.configFile).hooks).toEqual({ 'after.merge': [{ plugin: 'slack-merged', cmd, required: false }] });
    plugin(p.root, 'slack-merged', only);
    cli(p, ['enable', 'slack-merged']);
    expect(readConfig(p.configFile).hooks).toEqual({ 'no-event': [{ plugin: 'slack-merged', cmd, required: false }] });
  });

  it('--block is refused with a whole sentence, and one with only events from a later version is still not turned on', () => {
    const p = project();
    plugin(p.root, 'slack-merged', only);
    expect(cli(p, ['enable', 'slack-merged', '--block'])).toMatchObject({ code: 2, lines: ['slack-merged does not read --block (no "canBlock" in its file), so --block does not apply. It runs on no event. Nothing was changed.'] });
    plugin(p.root, 'slack-merged', { ...only, events: ['task.nope'] });
    expect(cli(p, ['enable', 'slack-merged'])).toMatchObject({ code: 1, lines: ['slack-merged needs a newer Ravenseat: this one does not send it task.nope. Nothing was changed.'] });
    expect(readConfig(p.configFile).hooks).toBeUndefined();
  });
});

describe('open for later', () => {
  it('an event this version does not know is valid and shown as needing a newer Ravenseat', () => {
    const r = check({ events: ['after.merge', 'task.nope', 'gate.*', '*'] });
    expect(r.error).toBeNull();
    expect(r.plugin).toMatchObject({ events: ['after.merge', 'gate.*', '*'], laterEvents: ['task.nope'] });
    for (const bad of [[''], ['a b'], ['*.merge'], [1], 'after.merge', null]) {
      expect(check({ events: bad }).error, JSON.stringify(bad)).toMatch(/events must be a list/);
      expect(check({ events: bad, commands: [COMMAND] }).error, JSON.stringify(bad)).toMatch(/events must be a list/);
    }
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, events: ['task.nope'] });
    expect(cli(p, [])).toMatchObject({ code: 0 });
    expect(cli(p, []).text).toMatch(/Needs a newer Ravenseat.*event task\.nope/);
    expect(cli(p, ['enable', 'slack-merged']).text).toMatch(/needs a newer Ravenseat/);
    expect(readConfig(p.configFile).hooks).toBeUndefined();
  });

  it('a needs word this version does not know: listed, but not turned on, with a plain line', () => {
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, needs: ['events.all', 'from-a-later-version'] });
    expect(cli(p, [])).toMatchObject({ code: 0 });
    const r = cli(p, ['enable', 'slack-merged']);
    expect(r).toMatchObject({ code: 1, lines: ['slack-merged needs a newer Ravenseat (it needs from-a-later-version). Nothing was changed.'] });
    expect(readConfig(p.configFile).hooks).toBeUndefined();
    expect(check({ needs: 'events.all' }).error).toMatch(/needs/);
  });

  it('poll is a number of seconds, 5 or more, needs an event to watch, and is a needs word (PLUGIN-POLL-1)', () => {
    const watch = { events: ['question.opened'], needs: ['events.all', 'poll'] };
    expect(check({ ...watch, poll: 5 })).toMatchObject({ error: null, plugin: { poll: 5 } });
    expect(check(watch).plugin.poll).toBeNull();
    for (const poll of [4, 0, -5, '5', true, null]) expect(check({ ...watch, poll }).error, String(poll)).toMatch(/poll must be a number of seconds, 5 or more/);
    expect(check({ needs: ['poll'], poll: 5 }).error).toMatch(/poll needs an event to watch/);
    // Without the word an older Ravenseat would turn it on without the timer and say nothing.
    for (const needs of [undefined, ['events.all']]) expect(check({ ...watch, needs, poll: 5 }).error).toMatch(/poll needs the word "poll" in needs: add "needs": \["events\.all", "poll"\]/);
    const p = project();
    plugin(p.root, 'slack-merged', { ...base, ...watch, poll: 7 });
    expect(PM.pollOf(p.root, 'slack-merged')).toBe(7);
    expect(cli(p, ['enable', 'slack-merged']).text).toMatch(/every 7 seconds while it is on/);
  });

  it('wants takes unknown words, as a text or as { power, why }', () => {
    const r = check({ wants: ['fly', 'queue', { power: 'push-force', why: 'to rebase' }] });
    expect(r.plugin.wants).toEqual([{ power: 'fly', why: '' }, { power: 'queue', why: '' }, { power: 'push-force', why: 'to rebase' }]);
    expect(HC.noticeLines({ ...r.plugin, missingEnv: [] }).join('\n')).toMatch(/Needs a newer Ravenseat[^,\n]*power fly(?!, power)/);
    // What a power implies is not asked for again.
    expect(HC.noticeLines({ ...r.plugin, may: ['all'], missingEnv: [] }).join('\n')).toMatch(/Asks for: push-force \(to rebase\)\./);
    expect(check({ wants: [{ why: 'x' }] }).error).toMatch(/wants/);
  });

  it('two plugins that both run index.mjs keep their own names in the config, the run and the log', () => {
    const p = project();
    for (const name of ['one', 'two']) {
      plugin(p.root, name, { ...base, name });
      cli(p, ['enable', name]);
    }
    const { hooks } = UH.readHooks(readConfig(p.configFile));
    expect(hooks['after.merge'].map((h: Any) => h.name)).toEqual(['one', 'two']);
    const run = () => ({ ok: true, exit: 0, timedOut: false, durationSec: 0, tail: [], stdout: '' });
    const rows = UH.runAll('after.merge', {}, { hooks, root: p.root, run }).map((r: Any) => UH.logRow(r).hook);
    expect(rows).toEqual(['one', 'two']);
    cli(p, ['disable', 'one']);
    expect(readConfig(p.configFile).hooks['after.merge'].map((e: Any) => e.plugin)).toEqual(['two']);
  });
});
