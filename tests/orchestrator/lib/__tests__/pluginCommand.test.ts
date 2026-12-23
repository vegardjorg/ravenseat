// =============================================================
// pluginCommand.test.ts: a plugin's own commands (cli/pluginCommand.mjs, PLUGIN-CMD-1).
//
// Locks: (1) `ravenseat <plugin> <command>` starts the command's script with the arguments as typed and gives back its exit
// code; (2) a built-in word is answered before the plugin list is read; (3) a plugin that is off has no commands, also not
// in the help; (4) the failure paths: a built-in command's name is refused at enable, an unknown command gives the
// plugin's own list, a script that is gone gives a plain line; (5) a `commands` field that is wrong is an error line.
// Unit level: temp folders and a stubbed start, no child process. The real CLI: queueDispatch.test.ts.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hooksMain } from '../../../../plugin/scripts/orchestrator/cli/hooks.mjs';
import { pluginMain, pluginsWithCommands } from '../../../../plugin/scripts/orchestrator/cli/pluginCommand.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const PM = require('../../../../plugin/scripts/orchestrator/lib/pluginManifest.js');

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const temps: string[] = [];
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const REPORT = { name: 'report', run: ['node', 'report.mjs', '--from-file'], help: 'Prints the numbers' };
const base = { format: 1, name: 'my-stats', version: '1.0.0', title: 'My numbers', run: ['node', 'index.mjs'], events: ['after.merge'], commands: [REPORT] };

/** A project with one plugin folder; on: turned on with the real `plugins enable`. */
function project({ manifest = base as Any, on = true, scripts = ['index.mjs', 'report.mjs'] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rs-plugin-cmd-')));
  temps.push(root);
  const configFile = path.join(root, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify({ baseBranch: 'main' }));
  const dir = path.join(root, '.ravenseat', 'hooks', manifest.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify(manifest));
  for (const s of scripts) fs.writeFileSync(path.join(dir, s), '// plugin\n');
  const readHooks = () => JSON.parse(fs.readFileSync(configFile, 'utf8')).hooks;
  const enabled: string[] = [];
  const enable = () => hooksMain(['enable', manifest.name], { cfg: {}, root, configFile, out: (l: string) => enabled.push(l), env: {} });
  if (on) expect(enable(), enabled.join('\n')).toBe(0);
  return { root, dir, enable, enabled, readHooks };
}

/** pluginMain with a stubbed start: what was started, what was printed, and the exit code. */
function call(p: { root: string; readHooks: () => Any }, args: string[], answer: Any = { status: 0 }) {
  const started: Any[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = pluginMain(args, {
    root: p.root,
    hooks: p.readHooks(),
    cli: 'ravenseat',
    env: { KEPT: 'yes' },
    out: (l: string) => out.push(l),
    err: (l: string) => err.push(l),
    start: (program: string, argv: string[], options: Any) => {
      started.push({ program, argv, options });
      return answer;
    },
  });
  return { code, started, out: out.join('\n'), err: err.join('\n') };
}

describe('a plugin command runs (acceptance 1)', () => {
  it('gets its own arguments and then the typed ones, untouched, and gives back its exit code', () => {
    const p = project();
    const r = call(p, ['my-stats', 'report', '--since', '7d', 'two words', '--help', ''], { status: 7 });
    expect(r.code).toBe(7);
    expect(r.started).toHaveLength(1);
    expect(r.started[0].program).toBe('node');
    expect(r.started[0].argv).toEqual([path.join(p.dir, 'report.mjs'), '--from-file', '--since', '7d', 'two words', '--help', '']);
    expect(r.started[0].options).toMatchObject({ stdio: 'inherit', env: { KEPT: 'yes', RAVENSEAT_PLUGIN_CHAIN: 'my-stats' } });
    expect(r.out + r.err).toBe('');
  });

  it('a program that cannot start is a plain line, and one ended by a signal is no success', () => {
    const p = project();
    const gone = call(p, ['my-stats', 'report'], { status: null, error: Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }) });
    expect(gone.code).toBe(1);
    expect(gone.err).toBe('my-stats report: could not start node (ENOENT). Is it installed and on your PATH?');
    expect(call(p, ['my-stats', 'report'], { status: null, signal: 'SIGTERM' }).code).toBe(143);
  });
});

describe('a built-in command never reads the plugin list (acceptance 2)', () => {
  it('a built-in word is answered before the project is looked at', () => {
    const unread = {
      get root(): string {
        throw new Error('the plugin list was read');
      },
    };
    for (const word of ['show', 'merge', 'board', 'gates', 'help']) expect(pluginMain([word, 'report'], unread as Any), word).toBeNull();
    expect(() => pluginMain(['my-stats', 'report'], unread as Any)).toThrow('the plugin list was read');
  });
});

describe('a plugin that is off has no commands (acceptance 3)', () => {
  it('nothing starts, one line says how to turn it on, and the help does not list it', () => {
    const p = project({ on: false });
    const r = call(p, ['my-stats', 'report']);
    expect(r.code).toBe(1);
    expect(r.started).toEqual([]);
    expect(r.err).toBe('my-stats is a plugin that is off, so it has no commands. Turn it on: ravenseat plugins enable my-stats');
    expect(pluginsWithCommands({ root: p.root, hooks: p.readHooks() })).toEqual([]);

    expect(p.enable()).toBe(0);
    expect(call(p, ['my-stats', 'report']).started).toHaveLength(1);
    expect(pluginsWithCommands({ root: p.root, hooks: p.readHooks() }).map((x: Any) => x.name)).toEqual(['my-stats']);
  });

  it('a word that is no plugin is left to the unknown command line', () => {
    expect(call(project(), ['shwo']).code).toBeNull();
  });
});

describe('failure paths', () => {
  it('a plugin with the name of a built-in command is refused when it is turned on', () => {
    // A queue command, a script of its own, a short name and help.
    for (const name of ['stats', 'gates', 'board', 'help']) {
      const p = project({ manifest: { ...base, name }, on: false });
      expect(p.enable(), name).toBe(1);
      expect(p.enabled.join('\n')).toBe(`.ravenseat/hooks/${name}: ${name} is a ravenseat command, so a plugin cannot have that name. Nothing was changed.`);
      expect(p.readHooks()).toBeUndefined();
    }
  });

  it('an unknown command of a known plugin gives its own command list', () => {
    const p = project();
    const r = call(p, ['my-stats', 'reprot']);
    expect(r.code).toBe(1);
    expect(r.started).toEqual([]);
    expect(r.err.split('\n')).toEqual(['my-stats has no command "reprot".', 'my-stats (My numbers) has these commands:', '  ravenseat my-stats report  Prints the numbers']);
  });

  it('no command, help and --help print the list and are no error', () => {
    const p = project();
    for (const more of [[], ['help'], ['--help'], ['-h']]) {
      const r = call(p, ['my-stats', ...more]);
      expect(r.code).toBe(0);
      expect(r.out).toContain('ravenseat my-stats report  Prints the numbers');
      expect(r.err).toBe('');
    }
  });

  it('a plugin that is on and has no commands says so', () => {
    const p = project({ manifest: { ...base, commands: undefined } });
    expect(call(p, ['my-stats', 'report'])).toMatchObject({ code: 1, started: [], err: 'my-stats is a plugin without commands.' });
  });

  it('the script is gone: a plain line, and nothing starts', () => {
    const p = project();
    fs.rmSync(path.join(p.dir, 'report.mjs'));
    const r = call(p, ['my-stats', 'report']);
    expect(r.code).toBe(1);
    expect(r.started).toEqual([]);
    expect(r.err).toBe('my-stats report: the script report.mjs is missing');
  });

  it("the plugin's file is broken: its line from the plugin list", () => {
    const p = project();
    fs.writeFileSync(path.join(p.dir, 'ravenseat-plugin.json'), '{');
    expect(call(p, ['my-stats', 'report'])).toMatchObject({ code: 1, started: [], err: '.ravenseat/hooks/my-stats: ravenseat-plugin.json is not valid JSON' });
  });
});

describe('the commands field', () => {
  const check = (commands: Any) => PM.checkManifest({ ...base, commands });
  it('is optional, and a good one is kept with cleaned help', () => {
    expect(check(undefined).plugin.commands).toEqual([]);
    expect(check([{ ...REPORT, help: 'a\nb' }]).plugin.commands).toEqual([{ name: 'report', run: REPORT.run, script: 'report.mjs', help: 'a b' }]);
    expect(PM.checkManifest({ ...base, needs: ['commands'] }).plugin.unknownNeeds).toEqual([]);
  });

  it('a wrong one is an error line', () => {
    for (const bad of [{}, ['report'], [{ run: REPORT.run }], [{ ...REPORT, name: 'Re port' }], [{ ...REPORT, help: 1 }]]) expect(check(bad).error).toMatch(/^commands must be a list/);
    expect(check([REPORT, REPORT]).error).toBe('commands names report twice');
    expect(check([{ ...REPORT, run: ['node', '../x.mjs'] }]).error).toMatch(/^command report: the script in run must be a file in the plugin's own folder/);
    expect(check([{ name: 'report' }]).error).toMatch(/^command report: run must be a list/);
  });
});
