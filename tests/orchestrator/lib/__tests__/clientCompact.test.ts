// =============================================================
// clientCompact.test.ts: where Codex and Antigravity compact a session of the queue (COMPACT-CLIENTS-1).
//
// Codex: `setup --client codex --apply` adds one line to the project's .codex/config.toml, keeps a limit the user has set, and undo
// takes only that line out. Antigravity: the runs Ravenseat starts get the variable, and setup prints the line for the user's own session.
// Temp folders and fake transports only: no process, no real client.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const SA = require(`${LIB}/clients/codex/setupApply.js`);
const { buildHookPlan, COMPACT_LINE } = require(`${LIB}/clients/codex/setupPlan.js`);
const AGY = require(`${LIB}/clients/antigravity/index.js`);
const AGP = require(`${LIB}/clients/antigravity/setupPlan.js`);
const PB = require(`${LIB}/clients/antigravity/packageBuild.js`);
const CR = require(`${LIB}/clientRunner.js`);
const { outsideEnv } = require(`${LIB}/outsideEnv.js`);
/* eslint-enable @typescript-eslint/no-require-imports */

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const NAME = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';
let tmp = '';
let home = '';
let project = '';
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-'));
  home = path.join(tmp, 'codex-home');
  project = path.join(tmp, 'project');
  fs.mkdirSync(home);
  fs.mkdirSync(project);
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const config = () => path.join(project, '.codex', 'config.toml');
const read = () => fs.readFileSync(config(), 'latin1');
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'latin1');
};
let clock = Date.parse('2026-12-28T12:00:00.000Z');
const setup = (...args: string[]) => {
  const lines: string[] = [];
  const say = (l: string) => lines.push(l);
  const plan = buildHookPlan({ node: '/usr/bin/node', bridge: '/opt/rs/bridge.cjs', policy: '/opt/rs/policy.js', platform: 'linux' });
  const code = SA.cli({ args: ['--client', 'codex', ...args], pluginRoot: PLUGIN, env: { CODEX_HOME: home }, home: tmp, projectRoot: project, dataFolder: '.queue', platform: 'linux', node: '/usr/bin/node', out: say, err: say, now: (clock += 1000), plan, policyReady: () => true });
  const text = lines.join('\n');
  expect(code, text).toBe(0);
  return { text, id: text.match(/--undo (\S+) --apply/)?.[1] ?? '' };
};

describe('Codex: the limit in the project config', () => {
  it('AC1: an apply writes 200000, a dry run nothing, and undo removes the file and folder it made', () => {
    expect(setup().text).toContain('model_auto_compact_token_limit = 200000');
    expect(fs.existsSync(config())).toBe(false);
    const { id } = setup('--apply');
    expect(read()).toBe(`${COMPACT_LINE}\n`);
    expect(COMPACT_LINE).toMatch(/^model_auto_compact_token_limit = 200000 #/);
    setup('--undo', id, '--apply');
    expect(fs.existsSync(path.dirname(config()))).toBe(false);
  });

  it.each([
    ['in the project', () => config(), 'model_auto_compact_token_limit = 90000\n'],
    ['in a table of the project config', () => config(), 'model = "x"\r\n[profiles.big]\r\n  "model_auto_compact_token_limit"=90000\r\n'],
    ['in their Codex folder', () => path.join(home, 'config.toml'), 'model = "x"\nmodel_auto_compact_token_limit = 90000\n'],
    ['in a profile file of their Codex folder', () => path.join(home, 'work.config.toml'), 'model_auto_compact_token_limit = 90000\n'],
  ])("AC1: the user's own limit %s is kept", (_name, file, text) => {
    put(file(), text);
    const { text: said } = setup('--apply');
    expect(said).toContain(`the limit you have set in ${file()} is kept`);
    expect(fs.readFileSync(file(), 'latin1')).toBe(text);
    if (file() !== config()) expect(fs.existsSync(config())).toBe(false);
  });

  it.each([
    ['tables', 'model = "x"\n[features]\nhooks = true'],
    ['CRLF', '# mine\r\n[mcp_servers.a]\r\ncommand = "b"\r\n'],
    ['a BOM and letters beyond ASCII', '\u00EF\u00BB\u00BF# \u00C3\u00A6\nmodel = "x"\n'],
    ['the key in a comment only', '# model_auto_compact_token_limit = 1\nmodel = "x"\n'],
  ])('other content (%s) stays byte for byte, and undo gives the old file back', (_name, before) => {
    put(config(), before);
    const { id } = setup('--apply');
    const after = read();
    const at = after.indexOf(COMPACT_LINE);
    expect(at).toBe(before.startsWith('\u00EF') ? 3 : 0); // before any table
    expect(after.replace(new RegExp(`${COMPACT_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\r?\n`), '')).toBe(before);
    setup('--undo', id, '--apply');
    expect(read()).toBe(before);
  });

  it('setup run twice: the key stands once', () => {
    put(config(), 'model = "x"\n');
    setup('--apply');
    const once = read();
    setup('--apply');
    expect(read()).toBe(once);
    expect(once.split('model_auto_compact_token_limit')).toHaveLength(2);
  });

  it('undo takes only our line when the user added to the file since, and leaves a number they changed', () => {
    const first = setup('--apply').id;
    fs.appendFileSync(config(), 'model = "y"\n');
    setup('--undo', first, '--apply');
    expect(read()).toBe('model = "y"\n');

    const second = setup('--apply').id;
    const changed = read().replace('200000', '150000');
    put(config(), changed);
    expect(setup('--undo', second, '--apply').text).toContain('keep, it was changed after setup: .codex/config.toml');
    expect(read()).toBe(changed);
    expect(fs.existsSync(path.join(home, 'hooks.json'))).toBe(false); // the rest was undone
  });

  it('a config that cannot be read as text, or a link on the way, gets no limit, with a line that says so', () => {
    put(config(), '\u00FF\u00FEm\u0000');
    expect(setup('--apply').text).toContain('Automatic compaction: no limit was set');
    expect(read()).toBe('\u00FF\u00FEm\u0000');
    fs.rmSync(path.dirname(config()), { recursive: true });
    const elsewhere = path.join(tmp, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.dirname(config()), 'junction');
    expect(setup('--apply').text).toContain('Automatic compaction: no limit was set');
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it("a project whose .codex is the user's own Codex folder gets no limit: every project reads that one", () => {
    home = path.join(project, '.codex');
    expect(setup('--apply').text).toContain('your own Codex folder');
    expect(fs.existsSync(config())).toBe(false);
  });
});

describe('Antigravity: the variable', () => {
  /** The environment a builder gets from the runner, whose own environment has `value` or no such variable. */
  const builderEnv = async (value?: string) => {
    const old = process.env[NAME];
    if (value === undefined) delete process.env[NAME];
    else process.env[NAME] = value;
    let env: Record<string, string> = {};
    const transport = (t: { env: Record<string, string> }) => {
      env = t.env;
      return { start: async () => {}, stop: () => {}, errorText: () => '', finish: async () => ({ code: 1, signal: null }) };
    };
    const payload = { client: 'antigravity', task_id: 'T1', track: 'T1', role: 'track', attempt_id: 'a1', root: project, worktree: project, branch: 'queue/T1', prompt_file: path.join(tmp, 'prompt-T1.md'), report_file: path.join(tmp, 'T1', 'a1', 'track-result.md') };
    fs.mkdirSync(path.dirname(payload.report_file), { recursive: true });
    try {
      await CR.runBuilder(payload, { adapter: { ...AGY, builder: { ...AGY.builder, program: 'agy', command: () => ({ args: [], input: '' }) } }, program: { command: 'agy', pre: [] }, transport, pollMs: 5, tipOf: () => 'a', newCommits: () => 0, commitWork: () => null, uncommitted: () => [] });
    } finally {
      if (old === undefined) delete process.env[NAME];
      else process.env[NAME] = old;
    }
    return env;
  };

  it("AC2: a builder Ravenseat starts gets 300000, or the user's own value", async () => {
    expect((await builderEnv())[NAME]).toBe('300000');
    expect((await builderEnv('80%'))[NAME]).toBe('80%');
  });

  it("the user's own value passes the launcher's list of names, for a builder and a reviewer", () => {
    for (const run of [AGY.builder, AGY.helper]) {
      expect(outsideEnv({ allowPass: run.envPass, from: { [NAME]: '80%' } })).toEqual({ [NAME]: '80%' });
      expect(run.envDefaults).toEqual({ [NAME]: '300000' });
    }
    expect(AGY.reviewRun({ prompt: 'p', model: null }).envPass).toEqual([]); // xreview: one short package, no limit of ours
  });

  it('AC2: setup prints the line for the session the user starts, and says so when they have set it', () => {
    expect(AGP.compactLine({ env: {}, platform: 'win32' })).toContain(`start it with: $env:${NAME}="300000"; agy`);
    expect(AGP.compactLine({ env: {}, platform: 'linux' })).toContain(`start it with: ${NAME}=300000 agy`);
    expect(AGP.compactLine({ env: { [NAME]: '80%' }, platform: 'linux' })).toBe(`Automatic compaction: your own ${NAME} is kept.`);
    // A small plugin folder: the setup refuses one inside a worktree, where this test may run.
    const rs = path.join(tmp, 'rs');
    put(path.join(rs, 'skills', 'setup', 'SKILL.md'), '---\nname: setup\ndescription: d\n---\nText.\n');
    put(path.join(rs, 'agents', 'track.md'), '---\nname: track\ndescription: d\n---\nText.\n');
    put(path.join(rs, 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity', 'ORCHESTRATOR.md'), '# Rules\n');
    const lines: string[] = [];
    const code = PB.cli({ args: ['--client', 'antigravity'], pluginRoot: rs, projectRoot: project, dataFolder: '.queue', home: tmp, env: {}, out: (l: string) => lines.push(l), err: (l: string) => lines.push(l) });
    expect(code, lines.join('\n')).toBe(0);
    expect(lines.join('\n')).toContain('Automatic compaction: setup cannot set it for a session you start yourself');
  });
});
