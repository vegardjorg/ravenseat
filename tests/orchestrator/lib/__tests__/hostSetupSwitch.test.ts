// =============================================================
// hostSetupSwitch.test.ts: Codex and Antigravity as the orchestrator stay behind clients.hostSetup until they are tried in
// a real run (HOST-SETUP-OFF-1). Runs setup.mjs clientSetup, which `ravenseat setup --client` calls, on temp folders with
// the shipped plugin; no process is started. The board's side is in boardClients.test.ts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { clientSetup, PLUGIN_ROOT } from '../../../../plugin/scripts/orchestrator/setup.mjs';
import { clientRows } from '../../../../plugin/scripts/orchestrator/lib/clientPresence.js';

const DATA = 'data';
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

function setup(client: string, args: string[], config: object = {}) {
  const lines: string[] = [];
  const say = (l: string) => lines.push(l);
  const env = { CODEX_HOME: path.join(home, '.codex') };
  const pluginRoot = client === 'antigravity' ? smallPlugin() : PLUGIN_ROOT;
  const code = clientSetup({ args: ['--client', client, ...args], config, pluginRoot, projectRoot: project, dataFolder: DATA, env, home, policyReady: () => true, out: say, err: say });
  return { code, lines, text: lines.join('\n') };
}

/** The files an install made outside the queue's own data folder. */
const installed = () => Object.keys(files()).filter((f) => !f.startsWith(path.join(project, DATA)));
const undoId = (text: string) => /--undo (\S+) --apply/.exec(text)![1];

describe.each(['codex', 'antigravity'])('setup --client %s and clients.hostSetup', (client) => {
  it.each([
    ['missing', {}],
    ['false', { clients: { hostSetup: false } }],
    ['the text true', { clients: { hostSetup: 'true' } }],
    ['1', { clients: { hostSetup: 1 } }],
    ['a clients block that is null', { clients: null }],
  ])('%s is off: --apply writes nothing and says why in one line', (_what, config) => {
    const r = setup(client, ['--apply'], config);
    expect(r.code).toBe(1);
    expect(r.lines).toHaveLength(1);
    expect(r.text).toMatch(NOT_READY);
    expect(r.text).toMatch(/An earlier setup stays as it is.*--undo <id> --apply/);
    expect(files()).toEqual({});
  });

  it('off: a run without --apply, or with --dry, still shows the plan, with the same line last', () => {
    const refused = setup(client, ['--apply']).text;
    for (const args of [[], ['--apply', '--dry']]) {
      const r = setup(client, args);
      expect(r.code, r.text).toBe(0);
      expect(r.text).toContain('[DRY]');
      expect(r.lines.at(-1)).toBe(refused);
      expect(installed()).toEqual([]);
    }
  });

  it('on: --apply installs and says nothing about the setting', () => {
    const r = setup(client, ['--apply'], ON);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toContain('clients.hostSetup');
    expect(installed().length).toBeGreaterThan(0);
  });

  it('off: --undo of an earlier install shows its preview and then runs as before', () => {
    const own = path.join(home, '.codex', 'hooks.json');
    fs.writeFileSync(own, '{"hooks":{}}\n');
    const id = undoId(setup(client, ['--apply'], ON).text);
    expect(installed().length).toBeGreaterThan(1);
    const preview = setup(client, ['--undo', id]);
    expect(preview.code, preview.text).toBe(0);
    expect(preview.text).toContain('Nothing changed');
    const r = setup(client, ['--undo', id, '--apply']);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toContain('clients.hostSetup');
    expect(installed()).toEqual([own]);
    expect(fs.readFileSync(own, 'utf8')).toBe('{"hooks":{}}\n');
  });
});

// The file names and the marker are the setup's own: this goes red when it writes another part.
it('codex: after an undo that stopped once the hook file was back, the row still says there is a setup to undo', () => {
  setup('codex', ['--apply'], ON);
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
