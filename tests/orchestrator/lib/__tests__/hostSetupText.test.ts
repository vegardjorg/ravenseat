// =============================================================
// hostSetupText.test.ts: what `ravenseat setup --client codex|antigravity` says, and that it runs in a project where
// scripts/install.mjs put Ravenseat's files (HOST-SETUP-TEXT-1).
//
// With --apply no line reads as a plan, the Codex text says what was tried and what was not, and a version that cannot be
// read stops nothing. Temp folders, no process: the real install and the installed setup.mjs are in
// __tests__/esmProject.test.ts.
// =============================================================
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error: a plain .mjs module without types
import { clientSetup, PLUGIN_ROOT } from '../../../../plugin/scripts/orchestrator/setup.mjs';

/* eslint-disable @typescript-eslint/no-require-imports */
const { AGENTS, SKILLS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/setupPlan.js');
/* eslint-enable @typescript-eslint/no-require-imports */

/** Words of a plan: a line with one of them says that nothing was written yet. */
const PLAN_WORDS = /\bDRY\b|\bwould\b(?! be denied)/;
const AG = 'scripts/orchestrator/lib/clients/antigravity';

let tmp = '';
let project = '';
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'host-text-'));
  project = path.join(tmp, 'project');
  fs.mkdirSync(project);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function write(root: string, files: Record<string, string>) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
}

function setup(client: string, args: string[], pluginRoot: string = PLUGIN_ROOT) {
  const lines: string[] = [];
  const say = (l: string) => lines.push(l);
  const env = { CODEX_HOME: path.join(tmp, 'codex') };
  const code = clientSetup({ args: ['--client', client, ...args], pluginRoot, projectRoot: project, dataFolder: 'scripts/.queue', env, home: path.join(tmp, 'home'), policyReady: () => true, out: say, err: say });
  return { code, text: lines.join('\n') };
}

const skill = (name: string) => `---\nname: ${name}\ndescription: A skill.\n---\n\nRun it.\n`;
const agent = (name: string) => `---\nname: ${name}\ndescription: An agent.\ntools: Read\n---\n\nBody.\n`;
const inPlugin = (...rel: string[]) => path.join(project, '.agents', 'plugins', 'ravenseat', ...rel);
const manifest = () => JSON.parse(fs.readFileSync(inPlugin('plugin.json'), 'utf8'));

describe('--apply says what it did', () => {
  it('codex: a first apply, and one that replaces the hooks of an earlier Ravenseat, have no line that reads as a plan', () => {
    const first = setup('codex', ['--apply']);
    expect(first.code, first.text).toBe(0);
    expect(first.text).not.toMatch(PLAN_WORDS);
    expect(first.text).toMatch(/hooks\.json: added 3 hook entries \(a new file\)/);
    expect(first.text).toMatch(/ravenseat\.rules: wrote the command rules/);
    expect(first.text).toMatch(/AGENTS\.md: wrote the queue instructions/);
    expect(first.text).toMatch(/^Wrote the project files: .*queue\.config\.json/m);

    const hooks = path.join(tmp, 'codex', 'hooks.json');
    fs.writeFileSync(hooks, fs.readFileSync(hooks, 'utf8').replaceAll(/[^"' ]*bridge\.cjs/g, (p) => p.replace('scripts', 'old/scripts')));
    const again = setup('codex', ['--apply']);
    expect(again.code, again.text).toBe(0);
    expect(again.text).not.toMatch(PLAN_WORDS);
    expect(again.text).toMatch(/hooks\.json: added 3 hook entries \(your own entries stay; the old file is backed up\)/);
  });

  it('codex: without --apply the same lines are a plan', () => {
    const r = setup('codex', []);
    expect(r.text).toMatch(/\[DRY\] \S*.*hooks\.json: would add 3 hook entries \(a new file\)/);
    expect(r.text).toMatch(/\[DRY\] .*ravenseat\.rules: would write the command rules/);
    expect(r.text).toContain('Nothing written. Add --apply');
  });

  it('codex: an apply that fails names no file as written', () => {
    // A project with no queue files: the apply writes them first, then fails in the Codex folder and takes them back.
    expect(setup('codex', []).text).toMatch(/^\[DRY\] would write the project files: .*queue\.config\.json/m);
    fs.mkdirSync(path.join(tmp, 'codex'));
    fs.writeFileSync(path.join(tmp, 'codex', 'rules'), 'a file where the rules folder goes');
    const r = setup('codex', ['--apply']);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/^setup --client codex: /m);
    expect(r.text).not.toMatch(/added \d|wrote /i);
    expect(fs.existsSync(path.join(project, 'queue.config.json'))).toBe(false);
  });

  it('antigravity', () => {
    const root = path.join(tmp, 'rs');
    write(root, { '.claude-plugin/plugin.json': '{"name":"ravenseat","version":"9.9.9"}', 'skills/queue/SKILL.md': skill('queue'), 'agents/track.md': agent('track'), [`${AG}/ORCHESTRATOR.md`]: '# Rules\n' });
    const r = setup('antigravity', ['--apply'], root);
    expect(r.code, r.text).toBe(0);
    expect(r.text).not.toMatch(PLAN_WORDS);
    expect(r.text).toMatch(/^Installed to /m);
  });
});

describe('--apply ends with the real next step for that client (CODEX-ONLY-START-1)', () => {
  const START = { codex: 'start Codex with ravenseat open-codex', antigravity: 'start agy in the project' };
  const miniRoot = () => {
    const root = path.join(tmp, 'rs');
    write(root, { '.claude-plugin/plugin.json': '{"name":"ravenseat","version":"9.9.9"}', 'skills/queue/SKILL.md': skill('queue'), 'agents/track.md': agent('track'), [`${AG}/ORCHESTRATOR.md`]: '# Rules\n' });
    return root;
  };
  const apply = (client: string) => setup(client, ['--apply'], client === 'codex' ? PLUGIN_ROOT : miniRoot());
  const last = (text: string) => text.split('\n').at(-1) ?? '';

  it.each(Object.entries(START))('%s: init when the project has no queue, then the start, also when it is run again', (client, start) => {
    for (const r of [apply(client), apply(client)]) {
      expect(r.code, r.text).toBe(0);
      expect(last(r.text)).toMatch(/^Next: .*run ravenseat init/);
      expect(last(r.text)).toContain(`${start} and ask it to take over the queue.`);
      expect(r.text).not.toContain('/ravenseat:');
    }
  });

  it('codex: only the apply that wrote project files says to commit them', () => {
    const commit = 'commit the new project files, ';
    expect(last(apply('codex').text)).toContain(`Next: ${commit}run ravenseat init`);
    expect(last(apply('codex').text)).not.toContain(commit); // nothing left to write
    // The hooks are written again, the project files are not.
    fs.rmSync(path.join(tmp, 'codex', 'hooks.json'));
    const hooksOnly = apply('codex');
    expect(hooksOnly.text).toMatch(/hooks\.json: added 3 hook entries/);
    expect(last(hooksOnly.text)).toMatch(/^Next: run ravenseat init/);
  });

  it('antigravity: it writes no project files, so it never says to commit them', () => {
    expect(last(apply('antigravity').text)).toMatch(/^Next: run ravenseat init/);
  });

  it.each(Object.entries(START))('%s: a project that has a queue is not told to run init', (client, start) => {
    write(project, { 'queue.config.json': '{}\n', 'scripts/.queue/queue.json': '{"tasks":[]}\n' });
    expect(last(apply(client).text)).toBe(`Next: ${start} and ask it to take over the queue.`);
  });

  it.each(Object.keys(START))('%s: an apply that fails, a dry run and an undo print no next step', (client) => {
    expect(setup(client, [], client === 'codex' ? PLUGIN_ROOT : miniRoot()).text).not.toContain('Next:');
    const done = apply(client);
    const undo = /--undo (\S+) --apply/.exec(done.text)?.[1] ?? '';
    expect(setup(client, ['--undo', undo, '--apply']).text).not.toContain('Next:');
    // A file where a folder goes: the write fails.
    if (client === 'codex') {
      fs.rmSync(path.join(tmp, 'codex'), { recursive: true, force: true });
      write(tmp, { 'codex/rules': 'a file where the rules folder goes' });
    } else {
      fs.rmSync(path.join(project, '.agents'), { recursive: true, force: true });
      write(project, { '.agents': 'a file where the plugins folder goes' });
    }
    const failed = apply(client);
    expect(failed.code, failed.text).toBe(1);
    expect(failed.text).not.toContain('Next:');
  });
});

it('the Codex text says what was tried in a real Codex and what was not', () => {
  const { text } = setup('codex', []);
  expect(text).not.toMatch(/NOT VERIFIED|not from a real Codex run/);
  expect(text).toMatch(/^Tried in a real Codex \(0\.179\.0 on Windows, 2026-12-27\): .*command line.*hooks\.json.*/m);
  expect(text).toMatch(/Not tried: .*\/hooks.*macOS and Linux/);
});

describe('antigravity in a project with copied files (no .claude-plugin/plugin.json)', () => {
  const copied = (version: string | null) =>
    write(project, {
      ...(version === null ? {} : { 'scripts/orchestrator/ravenseat-version.json': version }),
      '.claude/skills/queue/SKILL.md': skill('queue'),
      '.claude/skills/mine/SKILL.md': skill('mine'),
      '.claude/agents/track.md': agent('track'),
      '.claude/agents/my-agent.md': agent('my-agent'),
      'skills/other/SKILL.md': skill('other'),
      [`${AG}/ORCHESTRATOR.md`]: '# Rules\n',
    });

  it('takes the version and the skills and agents from where the install put them, and leaves your own out with a note', () => {
    copied('{"name":"ravenseat","version":"9.9.9"}');
    const r = setup('antigravity', ['--apply'], project);
    expect(r.code, r.text).toBe(0);
    expect(manifest().version).toBe('9.9.9');
    expect(fs.readdirSync(inPlugin('skills'))).toEqual(['queue']);
    expect(fs.readdirSync(inPlugin('agents'))).toEqual(['track.md']);
    const notes = fs.readFileSync(inPlugin('PORT-NOTES.md'), 'utf8');
    for (const own of ['skill mine', 'agent my-agent']) expect(notes).toContain(`- ${own}: not one of Ravenseat's`);
  });

  it('a project that is a plugin of its own does not lend its version', () => {
    copied('{"name":"ravenseat","version":"9.9.9"}');
    write(project, { '.claude-plugin/plugin.json': '{"name":"theirs","version":"1.0.0"}' });
    expect(setup('antigravity', ['--apply'], project).code).toBe(0);
    expect(manifest().version).toBe('9.9.9');
    expect(fs.readdirSync(inPlugin('skills'))).toEqual(['queue']);
  });

  it.each([['missing', null], ['not JSON', '{'], ['without a version', '{"name":"ravenseat"}'], ['with one that is no version', '{"version":"new"}']])(
    'a version file that is %s: the setup goes on and says the version is unknown',
    (_what, version) => {
      copied(version);
      const r = setup('antigravity', ['--apply'], project);
      expect(r.code, r.text).toBe(0);
      expect(r.text).toMatch(/^The Ravenseat version is unknown/m);
      expect(manifest()).toMatchObject({ name: 'ravenseat' });
      expect(manifest()).not.toHaveProperty('version');
    },
  );

  it('every skill and agent Ravenseat ships is in the lists that tell them from your own', () => {
    expect(fs.readdirSync(path.join(PLUGIN_ROOT, 'skills')).filter((n) => !SKILLS.includes(n))).toEqual([]);
    expect(fs.readdirSync(path.join(PLUGIN_ROOT, 'agents')).filter((n) => !AGENTS.includes(n.slice(0, -3)))).toEqual([]);
  });
});
