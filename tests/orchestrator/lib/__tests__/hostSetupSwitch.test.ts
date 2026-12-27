// =============================================================
// hostSetupSwitch.test.ts: `ravenseat setup --client` through setup.mjs clientSetup, on temp folders with the shipped plugin.
// Antigravity as the orchestrator stays behind clients.hostSetup until it is tried in a real run (HOST-SETUP-OFF-1). Codex
// needs no switch: --apply sets up the project and the Codex folder, and --undo takes both away (SELF-SETUP-1). The board's
// side is in boardClients.test.ts; the whole path in a new shell is in __tests__/esmProject.test.ts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { clientSetup, PLUGIN_ROOT } from '../../../../plugin/scripts/orchestrator/setup.mjs';
import { clientRows } from '../../../../plugin/scripts/orchestrator/lib/clientPresence.js';

const DATA = 'scripts/.queue';
const ON = { clients: { hostSetup: true } };
const NOT_READY = /not finished.*not been tried in a real run yet.*clients\.hostSetup to true/;

let tmp: string;
let project: string;
let home: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-setup-'));
  project = path.join(tmp, 'project');
  home = path.join(tmp, 'home');
  for (const d of [project, path.join(home, '.codex')]) fs.mkdirSync(d, { recursive: true });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A small plugin for Antigravity, whose setup refuses a plugin folder in a worktree (where this test may run). */
function smallPlugin(): string {
  const root = path.join(tmp, 'rs');
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('.claude-plugin/plugin.json', JSON.stringify({ name: 'ravenseat', version: '9.9.9' }));
  put('skills/queue/SKILL.md', '---\nname: queue\ndescription: Take over the queue.\n---\n\nRun it.\n');
  put('agents/track.md', '---\nname: track\ndescription: A track.\ntools: Read\n---\n\nBody.\n');
  put('scripts/orchestrator/lib/clients/antigravity/ORCHESTRATOR.md', '# Rules\n');
  return root;
}

/** Every file in the project and home folder with its text. */
function files(): Record<string, string> {
  const all = [project, home].flatMap((d) => fs.readdirSync(d, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
  return Object.fromEntries(all.map((e) => path.join(e.parentPath, e.name)).sort().map((f) => [f, fs.readFileSync(f, 'utf8')]));
}

function setup(client: string, args: string[], config: object | null = {}, over: object = {}) {
  const lines: string[] = [];
  const say = (l: string) => lines.push(l);
  const env = { CODEX_HOME: path.join(home, '.codex') };
  const pluginRoot = client === 'antigravity' ? smallPlugin() : PLUGIN_ROOT;
  const code = clientSetup({ args: ['--client', client, ...args], config, pluginRoot, projectRoot: project, dataFolder: DATA, env, home, policyReady: () => true, out: say, err: say, ...over });
  return { code, lines, text: lines.join('\n') };
}

/** The files an install made outside the queue's own data folder. */
const installed = () => Object.keys(files()).filter((f) => !f.startsWith(path.join(project, DATA)));
const undoId = (text: string) => /--undo (\S+) --apply/.exec(text)![1];
const inProject = (...rel: string[]) => path.join(project, ...rel);

const OFF: [string, object][] = [
  ['missing', {}],
  ['false', { clients: { hostSetup: false } }],
  ['the text true', { clients: { hostSetup: 'true' } }],
  ['1', { clients: { hostSetup: 1 } }],
  ['a clients block that is null', { clients: null }],
];

describe('setup --client antigravity and clients.hostSetup', () => {
  it.each(OFF)('%s is off: --apply writes nothing and says why in one line', (_what, config) => {
    const r = setup('antigravity', ['--apply'], config);
    expect(r.code).toBe(1);
    expect(r.lines).toHaveLength(1);
    expect(r.text).toMatch(NOT_READY);
    expect(r.text).toMatch(/An earlier setup stays as it is.*--undo <id> --apply/);
    expect(files()).toEqual({});
  });

  it('off: a run without --apply, or with --dry, still shows the plan, with the same line last', () => {
    const refused = setup('antigravity', ['--apply']).text;
    for (const args of [[], ['--apply', '--dry']]) {
      const r = setup('antigravity', args);
      expect(r.code, r.text).toBe(0);
      expect(r.text).toContain('[DRY]');
      expect(r.lines.at(-1)).toBe(refused);
      expect(installed()).toEqual([]);
    }
  });

  it('on: --apply installs and says nothing about the setting', () => {
    const r = setup('antigravity', ['--apply'], ON);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toContain('clients.hostSetup');
    expect(installed().length).toBeGreaterThan(0);
  });

  it('off: --undo of an earlier install shows its preview and then runs as before', () => {
    const id = undoId(setup('antigravity', ['--apply'], ON).text);
    expect(installed().length).toBeGreaterThan(0);
    const preview = setup('antigravity', ['--undo', id]);
    expect(preview.code, preview.text).toBe(0);
    expect(preview.text).toContain('Nothing changed');
    const r = setup('antigravity', ['--undo', id, '--apply']);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toContain('clients.hostSetup');
    expect(installed()).toEqual([]);
  });
});

describe('setup --client codex needs no switch', () => {
  it.each([...OFF, ['true', ON] as [string, object]])('clients.hostSetup %s: --apply sets it up, with no word about the setting', (_what, config) => {
    fs.writeFileSync(inProject('queue.config.json'), '{}\n'); // the project's own files are the tests below
    const r = setup('codex', ['--apply'], config);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(/hostSetup|not finished/);
    expect(fs.existsSync(path.join(home, '.codex', 'hooks.json'))).toBe(true);
  });

  it('ends with the approval in Codex on one line, how a yes is recognised, and then what to do next', () => {
    const { lines } = setup('codex', ['--apply']);
    expect(lines.at(-3)).toMatch(/^In Codex: .*approve each Ravenseat hook.*\/hooks/);
    expect(lines.at(-2)).toMatch(/^Ravenseat takes your yes from what you type in the Codex chat/);
    expect(lines.at(-1)).toMatch(/^Next: .*ravenseat init/);
  });

  it('a dry run names the project files and writes nothing', () => {
    const r = setup('codex', []);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toMatch(/\[DRY\] would write the project files: .*queue\.config\.json.*CLAUDE\.queue\.md.*\.gitignore/);
    expect(files()).toEqual({});
  });

  it('a new project gets its queue files, and --undo gives every byte back but for the ignore line of the data folder', () => {
    fs.writeFileSync(inProject('.gitignore'), 'dist/');
    fs.writeFileSync(path.join(home, '.codex', 'hooks.json'), '{"hooks":{}}\n');
    const before = files();
    const r = setup('codex', ['--apply']);
    expect(r.code, r.text).toBe(0);
    for (const f of ['queue.config.json', 'CLAUDE.queue.md', 'docs/queue/mission-template.md']) expect(fs.existsSync(inProject(f)), f).toBe(true);
    expect(fs.readFileSync(inProject('.gitignore'), 'utf8')).toMatch(/^dist\/\n[^]*scripts\/\.queue\//);

    const id = undoId(r.text);
    const dry = setup('codex', ['--undo', id]);
    expect(dry.text).toContain('[DRY] remove the project file setup made: queue.config.json');
    expect(fs.existsSync(inProject('queue.config.json'))).toBe(true);

    const undo = setup('codex', ['--undo', id, '--apply']);
    expect(undo.code, undo.text).toBe(0);
    const kept = files();
    const backups = Object.keys(kept).filter((f) => f.startsWith(inProject(DATA, 'codex', 'backups')));
    for (const f of backups) delete kept[f];
    // The queue and the backups stay in the data folder, so git still ignores it.
    expect(kept).toEqual({ ...before, [inProject('.gitignore')]: `dist/\n${DATA}/\n` });
    for (const text of [dry.text, undo.text]) expect(text).toMatch(/\.gitignore, but keep scripts\/\.queue\/ in it: that folder stays/);
    expect(fs.existsSync(inProject('docs'))).toBe(false);
    expect(undo.text).toContain(`${DATA}/codex`); // where the backups stay
  });

  it('--undo keeps a project file you changed after setup and names it, and a file of your own in a folder setup made', () => {
    const id = undoId(setup('codex', ['--apply']).text);
    fs.appendFileSync(inProject('queue.config.json'), '\n');
    fs.writeFileSync(inProject('docs', 'queue', 'mine.md'), 'mine');
    const r = setup('codex', ['--undo', id, '--apply']);
    expect(r.code, r.text).toBe(0);
    expect(r.text).toContain('keep, it was changed after setup: queue.config.json');
    expect(installed()).toEqual([inProject('.gitignore'), inProject('docs', 'queue', 'mine.md'), inProject('queue.config.json')]);
    expect(fs.readFileSync(inProject('.gitignore'), 'utf8')).toBe(`${DATA}/\n`); // setup made it, so only that line is left
  });

  it('a project that has its config keeps its files as they are: only the Codex folder is written', () => {
    fs.writeFileSync(inProject('queue.config.json'), '{}\n');
    const r = setup('codex', ['--apply']);
    expect(r.code, r.text).toBe(0);
    expect(installed().filter((f) => f.startsWith(project))).toEqual([inProject('queue.config.json')]);
    expect(fs.readFileSync(inProject('queue.config.json'), 'utf8')).toBe('{}\n');
  });

  it('a second project, with the Codex folder set up already, gets its files and an undo that leaves that folder alone', () => {
    setup('codex', ['--apply']);
    const codex = () => Object.fromEntries(Object.entries(files()).filter(([f]) => f.startsWith(home)));
    const first = codex();
    project = path.join(tmp, 'second');
    fs.mkdirSync(project);
    const r = setup('codex', ['--apply']);
    expect(r.code, r.text).toBe(0);
    expect(fs.existsSync(inProject('queue.config.json'))).toBe(true);
    const undo = setup('codex', ['--undo', undoId(r.text), '--apply']);
    expect(undo.code, undo.text).toBe(0);
    expect(fs.existsSync(inProject('queue.config.json'))).toBe(false);
    expect(codex()).toEqual(first);
  });

  it('an apply that fails after the project files are written takes them back, and the folders made for them', () => {
    fs.writeFileSync(inProject('.gitignore'), 'dist/');
    const now = Date.parse('2026-12-27T10:00:00Z');
    const id = undoId(setup('codex', ['--apply'], {}, { now }).text);
    setup('codex', ['--undo', id, '--apply']);
    fs.writeFileSync(inProject('.gitignore'), 'dist/');
    const before = files();
    // The same time gives the same id: its backup folder is there, which the apply finds once the project files are written.
    const r = setup('codex', ['--apply'], {}, { now });
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/A backup with this id exists already/);
    expect(files()).toEqual(before);
    expect(fs.existsSync(inProject('docs'))).toBe(false);
  });

  describe('an apply that fails once its backups are written', () => {
    const now = Date.parse('2026-12-27T10:00:00Z');
    const id = '2026-12-27T10-00-00-000Z';
    /** A temp file of this name is in the way of the write of `file` with this id. */
    const block = (file: string, tag = id) => fs.writeFileSync(path.join(home, '.codex', `.${file}.ravenseat-${tag}.tmp`), '');
    beforeEach(() => {
      fs.writeFileSync(inProject('.gitignore'), 'dist/');
      fs.writeFileSync(path.join(home, '.codex', 'hooks.json'), '{"hooks":{}}\n');
      block('AGENTS.md'); // the hook file is written first, then this one stops
    });

    it('puts every file back and leaves no copy of them in the project', () => {
      const before = files();
      const r = setup('codex', ['--apply'], {}, { now });
      expect(r.code).toBe(1);
      expect(r.text).toMatch(/could not be finished/);
      expect(files()).toEqual(before);
      expect(fs.existsSync(inProject(DATA, 'codex', 'backups', id))).toBe(false);
    });

    it('keeps the backup when a file could not be put back, and git still ignores it', () => {
      block('hooks.json', `${id}-back`);
      const r = setup('codex', ['--apply'], {}, { now });
      expect(r.code).toBe(1);
      expect(r.text).toMatch(/could not be put back: .*hooks\.json.*Their old bytes are in/);
      expect(fs.readFileSync(inProject(DATA, 'codex', 'backups', id, 'previous'), 'utf8')).toBe('{"hooks":{}}\n');
      expect(fs.readFileSync(inProject('.gitignore'), 'utf8')).toBe(`dist/\n${DATA}/\n`);
      expect(fs.existsSync(inProject('queue.config.json'))).toBe(false);
    });
  });

  it('an apply that cannot write the Codex folder or the backups stops before it writes a project file', () => {
    fs.writeFileSync(path.join(home, '.codex', 'rules'), 'a file where the rules folder goes');
    const before = files();
    const r = setup('codex', ['--apply']);
    expect(r.code).toBe(1);
    expect(files()).toEqual(before);
    fs.rmSync(path.join(home, '.codex', 'rules'));
    fs.mkdirSync(inProject(DATA), { recursive: true });
    fs.mkdirSync(inProject(DATA, 'codex'));
    fs.writeFileSync(inProject(DATA, 'codex', 'backups'), '');
    const again = files();
    expect(setup('codex', ['--apply']).code).toBe(1);
    expect(files()).toEqual(again);
  });

  it('an undo record that names a file outside the project, or behind a link, changes nothing', () => {
    const id = undoId(setup('codex', ['--apply']).text);
    const file = inProject(DATA, 'codex', 'backups', id, 'apply.json');
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const bad of ['../outside.txt', path.join(tmp, 'outside.txt'), '']) {
      fs.writeFileSync(file, JSON.stringify({ ...record, project: { ...record.project, files: [{ ...record.project.files[0], file: bad }] } }));
      const before = files();
      const r = setup('codex', ['--undo', id, '--apply']);
      expect(r.code, r.text).toBe(1);
      expect(r.text).toMatch(/not in this project/);
      expect(files()).toEqual(before);
    }
    fs.writeFileSync(file, JSON.stringify(record));
    fs.renameSync(inProject('docs'), path.join(tmp, 'moved'));
    fs.symlinkSync(path.join(tmp, 'moved'), inProject('docs'), 'junction');
    const r = setup('codex', ['--undo', id, '--apply']);
    expect(r.code, r.text).toBe(1);
    expect(r.text).toMatch(/link/);
    expect(fs.existsSync(path.join(tmp, 'moved', 'queue', 'mission-template.md'))).toBe(true);
  });
});

// The file names and the marker are the setup's own: this goes red when it writes another part.
it('codex: after an undo that stopped once the hook file was back, the row still says there is a setup to undo', () => {
  setup('codex', ['--apply']);
  const codex = path.join(home, '.codex');
  const row = () => clientRows({ tasks: [], config: {}, projectRoot: project, cli: 'ravenseat', configFile: 'c.json', env: { CODEX_HOME: codex }, home })[0];
  expect(row()).toMatchObject({ hooks: true, setupLeft: true });
  fs.rmSync(path.join(codex, 'hooks.json'));
  expect(row()).toMatchObject({ hooks: false, setupLeft: true });
  fs.rmSync(path.join(codex, 'rules'), { recursive: true });
  expect(row().setupLeft).toBe(true); // the block in the instruction file
  for (const f of installed()) fs.rmSync(f);
  expect(row().setupLeft).toBe(false);
});

it('an unknown client gets the usage error, not the line about the setting', () => {
  const r = setup('nobody', ['--apply']);
  expect(r.code).toBe(2);
  expect(r.text).not.toContain('clients.hostSetup');
});
