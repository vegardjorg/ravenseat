// =============================================================
// antigravityPackage.test.ts: the Antigravity plugin package (lib/clients/antigravity/packageBuild.js, AG-HOST-SETUP-1).
//
// The build ports every skill and agent and lists each Claude-only name it could not map in PORT-NOTES; a run without
// --apply writes only the build folder; an install backs up the folder it replaces and undo puts it back; an unsafe
// install folder (outside the two bases, a link on the way, a link inside, overlapping the build) is refused.
// Temp folders only: no process, no network.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const PB = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/packageBuild.js');
const { buildHookPlan, buildPluginPlan, SKILLS, AGENTS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/setupPlan.js');
const { TOOLS } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/facts.js');
const AG_HOOKS = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/hooks.js');
const { createPolicy } = require('../../../../plugin/scripts/orchestrator/lib/clients/antigravity/policy.js');
const yaml = require('js-yaml') as { load: (text: string) => unknown };
/* eslint-enable @typescript-eslint/no-require-imports */

const REAL_PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const AG_FOLDER = ['scripts', 'orchestrator', 'lib', 'clients', 'antigravity'];
const REAL_HOST = path.join(REAL_PLUGIN, ...AG_FOLDER, 'policyAntigravity.js');
const hostIn = (root: string) => path.join(root, 'rs', ...AG_FOLDER, 'policyAntigravity.js');
const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const ID = '2026-12-18T12-00-00-000Z';

let tmp = '';
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pkg-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** Every file and folder under dir (forward slashes) with the file text, for a before/after compare. */
function snapshot(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (e.isDirectory()) {
      out[`${rel}/`] = '';
      Object.assign(out, snapshot(full, base));
    } else out[rel] = fs.readFileSync(full, 'utf8');
  }
  return out;
}

/** A plan whose hook paths are in the temp folder (the real plugin may sit in a worktree, which the plan refuses). */
function planIn(root: string) {
  const ag = path.join(root, 'rs', 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity');
  const hookPlan = buildHookPlan({ node: process.execPath, bridge: path.join(ag, 'bridge.cjs'), policy: path.join(ag, 'policy.js'), worktrees: [] });
  return buildPluginPlan({ version: '1.2.3', hookPlan, cliPath: path.join(root, 'rs', 'scripts', 'orchestrator', 'ravenseat.mjs') });
}

/** A small plugin: one skill, one agent with a Claude-only tool, the manifest and the rule source. */
function fixturePlugin(root: string) {
  const rs = path.join(root, 'rs');
  write(path.join(rs, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ravenseat', version: '9.9.9' }));
  write(path.join(rs, 'skills', 'queue', 'SKILL.md'), '---\nname: queue\ndescription: Take over the queue.\n---\n\nRun $ARGUMENTS.\n');
  write(path.join(rs, 'agents', 'track.md'), '---\nname: track\ndescription: A track.\nmodel: opus\ntools: Read, Edit, Bash, SubagentHandback\n---\n\nBody.\n');
  write(path.join(rs, 'scripts', 'orchestrator', 'lib', 'clients', 'antigravity', 'ORCHESTRATOR.md'), '# Rules\n');
  return rs;
}

const cliIn = (root: string, args: string[], extra: Record<string, unknown> = {}) => {
  const lines: string[] = [];
  const code = PB.cli({
    args,
    pluginRoot: path.join(root, 'rs'),
    projectRoot: path.join(root, 'project'),
    dataFolder: '.ravenseat/data',
    home: path.join(root, 'home'),
    git: () => '',
    out: (l: string) => lines.push(l),
    err: (l: string) => lines.push(`ERR ${l}`),
    now: NOW,
    // The fixture plugin has no policy host; the --apply tests below pass undefined for the real check.
    policyReady: () => true,
    ...extra,
  });
  return { code, lines };
};
/**
 * The tools of a ported file's front matter, read by a real YAML parser (js-yaml, which eslint brings along), not by a
 * copy of the writer's format: the `tools` key with the lines under it. Anything but a list of strings throws (AGW-FIX-1).
 */
function toolsOf(text: string): string[] {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!fm) throw new Error('no front matter');
  const lines = fm[1].split('\n');
  const at = lines.findIndex((l) => /^tools:/.test(l));
  if (at < 0) throw new Error('no tools key');
  const next = lines.findIndex((l, i) => i > at && /^[^\s-]/.test(l));
  const { tools } = yaml.load(lines.slice(at, next < 0 ? undefined : next).join('\n')) as { tools: unknown };
  if (!Array.isArray(tools) || !tools.every((x) => typeof x === 'string')) throw new Error(`tools is not a list of strings: ${JSON.stringify(tools)}`);
  return tools;
}
const all_ = (r: { notes: { note: string }[] }) => r.notes.map((n) => n.note).join('\n');

const buildDirIn = (root: string) => path.join(root, 'project', '.ravenseat', 'data', 'antigravity', 'build', 'ravenseat');
const workspaceTarget = (root: string) => path.join(root, 'project', '.agents', 'plugins', 'ravenseat');

describe('antigravity tool names from facts.js, through the policy (review rest of AGW-FIX-1)', () => {
  const cwd = path.resolve('/repo/fake-worktree');
  /** One PreToolUse call through hooks.evaluate, with the callbacks that were asked. */
  const call = async (role: string, name: string, args: object) => {
    const asked: string[] = [];
    const ask = (label: string, kind: string) => () => {
      asked.push(label);
      return { kind, reason: label };
    };
    const runContext = { client: 'antigravity', session: 'conv-1', role, attempt: 'a1' };
    const mod = createPolicy({
      lookupRun: () => runContext,
      assessWrite: ask('write', 'pass'),
      assessShell: ask('shell', 'pass'),
      assessOtherTool: ask('other', 'deny'),
    });
    const raw = { hookEventName: 'PreToolUse', conversationId: 'conv-1', cwd, workspacePaths: [cwd], toolCall: { id: 'tc-1', name, args } };
    return { answer: await AG_HOOKS.evaluate(raw, { policy: mod.decide, runContext }), asked };
  };

  it('every write name of agy 1.6.1 and 1.6.4 meets the write guard, never assessOtherTool, and one without a known path is an error', async () => {
    for (const name of TOOLS.write) {
      const r = await call('track', name, { TargetFile: path.join(cwd, 'src', 'a.js'), Content: 'x' });
      expect([name, r.asked]).toEqual([name, ['write']]);
      // The bridge answers an error with a deny.
      await expect(call('track', name, { Content: 'x' })).rejects.toThrow(`Missing target path for Antigravity write tool ${name}`);
    }
  });

  it('swarm is behind the delegation guard: denied for a track before any callback, passed on for the orchestrator', async () => {
    const track = await call('track', 'swarm', {});
    expect(track.answer.decision).toBe('deny');
    expect(track.answer.reason).toMatch(/^Delegation guard: role "track" may not invoke swarm/);
    expect(track.asked).toEqual([]);
    expect((await call('orchestrator', 'swarm', {})).asked).toEqual(['other']);
  });
});

describe('antigravity package: the build (acceptance 1, 4b)', () => {
  it('every tool name it maps to is an Antigravity tool from facts.js', () => {
    const known = new Set(Object.values(TOOLS).flat());
    for (const to of Object.values(PB.TOOL_MAP)) expect(known.has(to)).toBe(true);
  });

  it('writes every skill and agent of the real plugin, and each unmapped Claude tool is a PORT-NOTES line', () => {
    const out = path.join(tmp, 'build');
    const built = PB.buildPackage({ plan: planIn(tmp), pluginRoot: REAL_PLUGIN, outDir: out });
    const skills = fs.readdirSync(path.join(REAL_PLUGIN, 'skills'));
    const agents = fs.readdirSync(path.join(REAL_PLUGIN, 'agents')).filter((n) => n.endsWith('.md'));
    for (const s of skills) expect(fs.existsSync(path.join(out, 'skills', s, 'SKILL.md'))).toBe(true);
    for (const a of agents) expect(fs.existsSync(path.join(out, 'agents', a))).toBe(true);
    const notes = fs.readFileSync(path.join(out, PB.NOTES_FILE), 'utf8');
    expect(notes).toContain(PB.UNVERIFIED);
    // Each tools name in the source that TOOL_MAP lacks has its own line for that file.
    for (const [kind, dir, files] of [['agent', 'agents', agents], ['skill', 'skills', skills]] as const) {
      for (const f of files) {
        const file = kind === 'agent' ? path.join(REAL_PLUGIN, dir, f) : path.join(REAL_PLUGIN, dir, f, 'SKILL.md');
        const m = /^(?:tools|allowed-tools):(.*)$/m.exec(fs.readFileSync(file, 'utf8'));
        const name = kind === 'agent' ? f.slice(0, -3) : f;
        for (const t of (m?.[1] ?? '').split(/[\s,]+/).filter(Boolean)) {
          if (!PB.TOOL_MAP[t]) expect(notes).toContain(`- ${kind} ${name}: Claude-only tool ${t} has no Antigravity counterpart`);
        }
      }
    }
    const track = fs.readFileSync(path.join(out, 'agents', 'track.md'), 'utf8');
    expect(toolsOf(track)).toEqual(['read_file', 'edit_file', 'write_file', 'run_command', 'send_message']);
    // AGW-FIX-1: every built agent's tools is a YAML list of strings (agy plugin validate --strict rejects a string).
    for (const a of agents) {
      const text = fs.readFileSync(path.join(out, 'agents', a), 'utf8');
      // The whole front matter is YAML too, not only the tools list.
      expect(yaml.load(/^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? ''), a).toMatchObject({ name: a.slice(0, -3) });
      if (/^tools:/m.test(text)) expect(toolsOf(text), a).toEqual(expect.arrayContaining([expect.stringMatching(/^[a-z_]+$/)]));
    }
    expect(track).toMatch(/^model: pro$/m);
    expect(track).not.toMatch(/^(effort|maxTurns|isolation):/m);
    const hooks = JSON.parse(fs.readFileSync(path.join(out, 'hooks.json'), 'utf8'));
    expect(hooks['ravenseat-guards'].PreToolUse[0].hooks[0].command).toContain('bridge.cjs');
    expect(built.files).toContain('rules/AGENTS.md');
    // A skill or agent the plan's lists (setupPlan.js SKILLS, AGENTS) lack is still ported, with a note.
    for (const s of skills.filter((n) => !SKILLS.includes(n))) expect(notes).toContain(`- skill ${s}: not in the plan`);
    for (const a of agents.map((n) => n.slice(0, -3)).filter((n) => !AGENTS.includes(n))) expect(notes).toContain(`- agent ${a}: not in the plan`);
  });

  it('a skill the plan names but the plugin lacks, and a skill folder without SKILL.md, each get a note (never dropped silently)', () => {
    const rs = fixturePlugin(tmp);
    fs.mkdirSync(path.join(rs, 'skills', 'empty'), { recursive: true });
    write(path.join(rs, 'skills', 'loose.md'), 'x');
    write(path.join(rs, 'agents', 'notes.txt'), 'x');
    fs.symlinkSync(path.join(rs, 'agents'), path.join(rs, 'skills', 'linked'), 'junction');
    const out = path.join(tmp, 'build');
    const built = PB.buildPackage({ plan: planIn(tmp), pluginRoot: rs, outDir: out });
    const notes = fs.readFileSync(path.join(out, PB.NOTES_FILE), 'utf8');
    for (const s of SKILLS) {
      const ported = fs.existsSync(path.join(out, 'skills', s, 'SKILL.md'));
      expect(ported || notes.includes(`- skill ${s}: in the plan but not in the plugin`)).toBe(true);
    }
    for (const a of AGENTS) {
      const ported = fs.existsSync(path.join(out, 'agents', `${a}.md`));
      expect(ported || notes.includes(`- agent ${a}: in the plan but not in the plugin`)).toBe(true);
    }
    expect(notes).toContain('- skill empty: no SKILL.md');
    for (const n of ['skill loose.md: not a skill folder', 'skill linked: not a skill folder', 'agent notes.txt: not an agent .md file']) expect(notes).toContain(`- ${n}`);
    expect(notes).toContain('- agent track: Claude-only tool SubagentHandback');
    expect(built.notes.length).toBeGreaterThan(0);
  });

  it('portMarkdown maps tools and model, and notes each key, tool and placeholder it cannot carry', () => {
    const src = '---\nname: x\ndescription: d: with colon\nmodel: weird\neffort: high\nallowed-tools: Bash Grep WebFetch mcp__srv__tool\n---\nSee ${CLAUDE_PLUGIN_ROOT}/docs and $ARGUMENTS; call SubagentHandback, then TodoWrite.\n';
    const r = PB.portMarkdown(src, { kind: 'skill', name: 'x', pluginRoot: 'C:\\rs' });
    expect(r.text).toContain('description: d: with colon');
    expect(toolsOf(r.text)).toEqual(['run_command']);
    expect(r.text).not.toMatch(/^tools: \S/m);
    expect(all_(r)).toContain('Claude-only tool Grep has no Antigravity counterpart');
    const none = PB.portMarkdown('---\nname: z\ntools: SubagentHandback\n---\nBody.\n', { kind: 'agent', name: 'z' });
    expect(none.text).toMatch(/^tools: \[\]$/m);
    expect(toolsOf(none.text)).toEqual([]);
    expect(r.text).toContain('See C:/rs/docs');
    expect(r.text).not.toMatch(/^(effort|model):/m);
    const all = r.notes.map((n: { note: string }) => n.note).join('\n');
    for (const bit of ['WebFetch', 'mcp__srv__tool', 'key effort', 'model weird', '$ARGUMENTS', 'CLAUDE_PLUGIN_ROOT', 'Claude-only SubagentHandback', 'TodoWrite (Antigravity: update_steps)']) {
      expect(all).toContain(bit);
    }
    expect(PB.portMarkdown('# no front matter\n', { kind: 'skill', name: 'y' }).text).toBe('# no front matter\n');
  });

  it('refuses to clear a build folder that holds something else', () => {
    const rs = fixturePlugin(tmp);
    const out = path.join(tmp, 'other');
    write(path.join(out, 'keep.txt'), 'mine');
    expect(() => PB.buildPackage({ plan: planIn(tmp), pluginRoot: rs, outDir: out })).toThrow(/not empty/);
    expect(fs.readFileSync(path.join(out, 'keep.txt'), 'utf8')).toBe('mine');
    // An earlier build is replaced.
    const again = path.join(tmp, 'build');
    PB.buildPackage({ plan: planIn(tmp), pluginRoot: rs, outDir: again });
    expect(() => PB.buildPackage({ plan: planIn(tmp), pluginRoot: rs, outDir: again })).not.toThrow();
  });
});

describe('antigravity package: dry run and --apply (acceptance 2, 4a)', () => {
  it('without --apply only the build folder is written, for both scopes, also over an existing install', () => {
    fixturePlugin(tmp);
    write(path.join(workspaceTarget(tmp), 'plugin.json'), '{"name":"ravenseat","old":true}');
    write(path.join(tmp, 'home', '.gemini', 'settings.json'), '{}');
    const before = snapshot(tmp);
    for (const args of [['--client', 'antigravity'], ['--client', 'antigravity', '--scope', 'global'], ['--client', 'antigravity', '--apply', '--dry']]) {
      const r = cliIn(tmp, args);
      expect(r.code).toBe(0);
      expect(r.lines.join('\n')).toContain('[DRY] install to');
      // The dry run names each file it would write.
      for (const f of ['plugin.json', 'hooks.json', 'PORT-NOTES.md', 'skills/queue/SKILL.md', 'agents/track.md']) expect(r.lines).toContain(`  ${f}`);
    }
    const build = path.relative(tmp, buildDirIn(tmp)).split(path.sep).join('/');
    // The build folder and the folders above it are the only change.
    const outside = (snap: Record<string, string>) =>
      Object.fromEntries(Object.entries(snap).filter(([k]) => !k.startsWith(`${build}/`) && !`${build}/`.startsWith(k)));
    expect(outside(snapshot(tmp))).toEqual(outside(before));
    expect(Object.keys(before).length - Object.keys(outside(before)).length).toBe(1);
    expect(fs.existsSync(path.join(tmp, 'home', '.gemini', 'config'))).toBe(false);
    expect(fs.existsSync(path.join(buildDirIn(tmp), 'PORT-NOTES.md'))).toBe(true);
  });

  it('installPackage without apply returns the file list and creates no backup folder', () => {
    fixturePlugin(tmp);
    const plan = planIn(tmp);
    const buildDir = path.join(tmp, 'build');
    PB.buildPackage({ plan, pluginRoot: path.join(tmp, 'rs'), outDir: buildDir });
    const bases = PB.installBases({ projectRoot: path.join(tmp, 'project'), home: path.join(tmp, 'home') });
    const backupRoot = path.join(tmp, 'backups');
    const r = PB.installPackage({ buildDir, target: workspaceTarget(tmp), backupRoot, bases, pluginName: 'ravenseat' });
    expect(r.applied).toBe(false);
    expect(r.files).toContain('plugin.json');
    expect(fs.existsSync(backupRoot)).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'project'))).toBe(false);
  });

  it('the shipped policy host is one the bridge can load; policy.js alone is not (AGW-POLICY-HOST-1)', () => {
    expect(PB.policyHostReady(REAL_HOST)).toBe(true);
    expect(PB.policyHostReady(path.join(path.dirname(REAL_HOST), 'policy.js'))).toBe(false);
  });

  it('--apply with the shipped host installs into a temp folder, and hooks.json names that host (AGW-POLICY-HOST-1)', () => {
    fixturePlugin(tmp);
    // The plugin under test may sit in a worktree, which the plan refuses, so the temp plugin's host hands on the real one.
    write(hostIn(tmp), `module.exports = require(${JSON.stringify(REAL_HOST)});\n`);
    const r = cliIn(tmp, ['--client', 'antigravity', '--apply'], { policyReady: undefined });
    expect(r.lines.filter((l) => l.startsWith('ERR '))).toEqual([]);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(path.join(workspaceTarget(tmp), 'hooks.json'), 'utf8')).toContain('policyAntigravity.js');
  });

  it('--apply refuses when the policy host is missing or fails to load, with one line why; the build and the dry run still work', () => {
    fixturePlugin(tmp);
    const refused = () => {
      const r = cliIn(tmp, ['--client', 'antigravity', '--apply'], { policyReady: undefined });
      expect(r.code).toBe(1);
      const errors = r.lines.filter((l) => l.startsWith('ERR '));
      expect(errors).toEqual([expect.stringContaining('cannot load the policy host')]);
      expect(errors[0]).toContain('policyAntigravity.js');
      expect(fs.existsSync(workspaceTarget(tmp))).toBe(false);
    };
    refused();
    write(hostIn(tmp), "throw new Error('fake-load-failure');\n");
    refused();
    expect(fs.existsSync(path.join(buildDirIn(tmp), 'PORT-NOTES.md'))).toBe(true);
    expect(cliIn(tmp, ['--client', 'antigravity'], { policyReady: undefined }).code).toBe(0);
  });

  it('usage errors: an unknown flag or another client is exit 2', () => {
    fixturePlugin(tmp);
    expect(cliIn(tmp, ['--client', 'antigravity', '--force']).code).toBe(2);
    expect(cliIn(tmp, ['--client', 'codex']).code).toBe(2);
    expect(cliIn(tmp, ['--client', 'antigravity', '--scope', 'machine']).code).toBe(2);
  });

  it('a plugin inside a linked worktree is refused before anything is built', () => {
    fixturePlugin(tmp);
    const git = () => `worktree ${path.join(tmp, 'main')}\nHEAD abc\n\nworktree ${path.join(tmp, 'rs')}\nHEAD def\n`;
    const r = cliIn(tmp, ['--client', 'antigravity'], { git });
    expect(r.code).toBe(1);
    expect(fs.existsSync(buildDirIn(tmp))).toBe(false);
    expect(PB.linkedWorktrees(git)).toEqual([path.join(tmp, 'rs')]);
  });
});

describe('antigravity package: install, backup and undo (acceptance 3)', () => {
  it('--apply backs up the folder it replaces, and undo restores it exactly', () => {
    fixturePlugin(tmp);
    const target = workspaceTarget(tmp);
    write(path.join(target, 'plugin.json'), '{"name":"ravenseat","old":true}');
    write(path.join(target, 'notes', 'mine.md'), 'my own file');
    const before = snapshot(target);
    const r = cliIn(tmp, ['--client', 'antigravity', '--apply']);
    expect(r.code).toBe(0);
    expect(r.lines.join('\n')).toContain(`--undo ${ID} --apply`);
    expect(JSON.parse(fs.readFileSync(path.join(target, 'plugin.json'), 'utf8')).version).toBe('9.9.9');
    expect(fs.existsSync(path.join(target, 'notes'))).toBe(false);
    const backup = path.join(tmp, 'project', '.ravenseat', 'data', 'antigravity', 'backups', ID);
    expect(snapshot(path.join(backup, 'previous'))).toEqual(before);

    // Undo without --apply changes nothing; with it the old folder is back.
    const installed = snapshot(target);
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID]).code).toBe(0);
    expect(snapshot(target)).toEqual(installed);
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(0);
    expect(snapshot(target)).toEqual(before);
    // A second undo of the same install is refused.
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(1);
  });

  it('undo refuses a record for another plugin name and a link in the backup copy, and changes nothing', () => {
    fixturePlugin(tmp);
    const target = workspaceTarget(tmp);
    write(path.join(target, 'old.txt'), 'old');
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply']).code).toBe(0);
    const backup = path.join(tmp, 'project', '.ravenseat', 'data', 'antigravity', 'backups', ID);
    const record = path.join(backup, 'install.json');
    const good = fs.readFileSync(record, 'utf8');
    const installed = snapshot(target);
    fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(good), pluginName: 'other' }));
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(1);
    fs.writeFileSync(record, good);
    const real = path.join(tmp, 'outside');
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(backup, 'previous', 'inner'), 'junction');
    const r = cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']);
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toMatch(/link/);
    expect(snapshot(target)).toEqual(installed);
  });

  it('undo refuses a backup copy edited since the install and a linked backup folder; an older record without hashes still works', () => {
    fixturePlugin(tmp);
    const target = workspaceTarget(tmp);
    write(path.join(target, 'old.txt'), 'old');
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply']).code).toBe(0);
    const backup = path.join(tmp, 'project', '.ravenseat', 'data', 'antigravity', 'backups', ID);
    const record = path.join(backup, 'install.json');
    const installed = snapshot(target);
    const undo = () => cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']);
    const refused = (why: RegExp) => {
      const r = undo();
      expect(r.code).toBe(1);
      expect(r.lines.join('\n')).toMatch(why);
      expect(snapshot(target)).toEqual(installed);
    };
    const copy = path.join(backup, 'previous', 'old.txt');
    fs.writeFileSync(copy, 'edited');
    refused(/backup copy changed since the install/);
    fs.writeFileSync(copy, 'old');
    write(path.join(backup, 'previous', 'extra.txt'), 'new');
    refused(/backup copy changed since the install/);
    fs.rmSync(path.join(backup, 'previous', 'extra.txt'));
    // The whole backup folder behind a link: refused, whatever it holds.
    const moved = path.join(tmp, 'moved');
    fs.cpSync(backup, moved, { recursive: true });
    fs.rmSync(backup, { recursive: true });
    fs.symlinkSync(moved, backup, 'junction');
    refused(/missing or a link/);
    fs.rmSync(backup, { recursive: true });
    fs.cpSync(moved, backup, { recursive: true });
    // The record is no plain file.
    const good = JSON.parse(fs.readFileSync(record, 'utf8'));
    fs.rmSync(record);
    fs.mkdirSync(record);
    refused(/missing or a link/);
    fs.rmdirSync(record);
    // A record from before previousHashes.
    const { previousHashes, ...older } = good;
    expect(Object.keys(previousHashes)).toEqual(['old.txt']);
    fs.writeFileSync(record, JSON.stringify(older));
    expect(undo().code).toBe(0);
    expect(fs.readFileSync(path.join(target, 'old.txt'), 'utf8')).toBe('old');
  });

  it('undo refuses a record whose folder is outside both bases or relative, and an id that climbs out; nothing changes', () => {
    fixturePlugin(tmp);
    const target = workspaceTarget(tmp);
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply']).code).toBe(0);
    const installed = snapshot(target);
    const record = path.join(tmp, 'project', '.ravenseat', 'data', 'antigravity', 'backups', ID, 'install.json');
    const good = JSON.parse(fs.readFileSync(record, 'utf8'));
    const victim = path.join(tmp, 'victim', 'ravenseat');
    write(path.join(victim, 'keep.txt'), 'keep');
    for (const bad of [victim, 'project/.agents/plugins/ravenseat']) {
      fs.writeFileSync(record, JSON.stringify({ ...good, target: bad, files: ['keep.txt'] }));
      expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code, bad).toBe(1);
    }
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', '../x', '--apply']).code).toBe(1);
    expect(fs.readFileSync(path.join(victim, 'keep.txt'), 'utf8')).toBe('keep');
    expect(snapshot(target)).toEqual(installed);
  });

  it('a failed copy into the install folder puts the old folder back and says so; an incomplete backup installs nothing', () => {
    fixturePlugin(tmp);
    const buildDir = path.join(tmp, 'build');
    PB.buildPackage({ plan: planIn(tmp), pluginRoot: path.join(tmp, 'rs'), outDir: buildDir });
    const bases = PB.installBases({ projectRoot: path.join(tmp, 'project'), home: path.join(tmp, 'home') });
    const target = workspaceTarget(tmp);
    write(path.join(target, 'old.txt'), 'old');
    const before = snapshot(target);
    const o = { buildDir, target, bases, pluginName: 'ravenseat', apply: true };
    // The build-to-target copy throws; the backup copy and the restore run for real.
    const failInstall = (src: string, dst: string, opts: object) => {
      if (src === buildDir) throw new Error('disk full');
      return fs.cpSync(src, dst, opts);
    };
    expect(() => PB.installPackage({ ...o, backupRoot: path.join(tmp, 'b1'), now: NOW, cp: failInstall })).toThrow(/old folder was put back: disk full/);
    expect(snapshot(target)).toEqual(before);
    // The install record is written only after the copy: a failed install leaves none for undo to act on.
    expect(fs.existsSync(path.join(tmp, 'b1', ID, 'install.json'))).toBe(false);
    // The backup copy writes nothing: the install stops before the old folder is touched.
    const emptyBackup = (src: string, dst: string, opts: object) => {
      if (dst.endsWith('previous')) return void fs.mkdirSync(dst, { recursive: true });
      return fs.cpSync(src, dst, opts);
    };
    expect(() => PB.installPackage({ ...o, backupRoot: path.join(tmp, 'b2'), now: NOW, cp: emptyBackup })).toThrow(/backup is incomplete/);
    expect(snapshot(target)).toEqual(before);
  });

  // AGY-START-CLEAN-1. That git takes none of the folder: esmProject.test.ts, through the real setup.
  const outsideData = () => Object.fromEntries(Object.entries(snapshot(path.join(tmp, 'project'))).filter(([k]) => !k.startsWith('.ravenseat/')));

  it('undo leaves nothing behind: the ignore file, the folder and the .agents folders setup made are gone', () => {
    fixturePlugin(tmp);
    write(path.join(tmp, 'project', 'README.md'), 'mine');
    const before = outsideData();
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply']).code).toBe(0);
    expect(fs.readFileSync(path.join(workspaceTarget(tmp), '.gitignore'), 'utf8')).toMatch(/^\*$/m);
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(0);
    expect(outsideData()).toEqual(before);
  });

  it('undo keeps an .agents folder that was there before, also an empty one, and one the user has put a file in since', () => {
    fixturePlugin(tmp);
    const agents = path.join(tmp, 'project', '.agents');
    fs.mkdirSync(agents, { recursive: true });
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply']).code).toBe(0);
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(0);
    expect(outsideData()).toEqual({ '.agents/': '' });

    fs.rmSync(agents, { recursive: true });
    const later = { now: NOW + 1000 };
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply'], later).code).toBe(0);
    write(path.join(agents, 'plugins', 'other', 'plugin.json'), '{}');
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', '2026-12-18T12-00-01-000Z', '--apply']).code).toBe(0);
    expect(outsideData()).toEqual({ '.agents/': '', '.agents/plugins/': '', '.agents/plugins/other/': '', '.agents/plugins/other/plugin.json': '{}' });
  });

  it('a second setup over an install from before the ignore file adds it', () => {
    fixturePlugin(tmp);
    const ignore = path.join(workspaceTarget(tmp), '.gitignore');
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply']).code).toBe(0);
    fs.rmSync(ignore, { force: true });
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply'], { now: NOW + 1000 }).code).toBe(0);
    expect(fs.readFileSync(ignore, 'utf8')).toMatch(/^\*$/m);
  });

  it('an install into a missing folder is undone by removing it; a folder changed since is refused', () => {
    fixturePlugin(tmp);
    const target = path.join(tmp, 'home', '.gemini', 'config', 'plugins', 'ravenseat');
    expect(cliIn(tmp, ['--client', 'antigravity', '--scope', 'global', '--apply']).code).toBe(0);
    expect(fs.existsSync(path.join(target, 'hooks.json'))).toBe(true);
    write(path.join(target, 'added.txt'), 'new work');
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(1);
    expect(fs.existsSync(path.join(target, 'added.txt'))).toBe(true);
    fs.rmSync(path.join(target, 'added.txt'));
    // The same names, one file edited in place: refused too, and the edit stays.
    const hooks = path.join(target, 'hooks.json');
    const asInstalled = fs.readFileSync(hooks);
    fs.writeFileSync(hooks, '{"mine":true}');
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(1);
    expect(fs.readFileSync(hooks, 'utf8')).toBe('{"mine":true}');
    fs.writeFileSync(hooks, asInstalled);
    expect(cliIn(tmp, ['--client', 'antigravity', '--undo', ID, '--apply']).code).toBe(0);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe('antigravity package: unsafe install folders fail closed', () => {
  const setup = () => {
    fixturePlugin(tmp);
    const buildDir = path.join(tmp, 'build');
    PB.buildPackage({ plan: planIn(tmp), pluginRoot: path.join(tmp, 'rs'), outDir: buildDir });
    const bases = PB.installBases({ projectRoot: path.join(tmp, 'project'), home: path.join(tmp, 'home') });
    return { buildDir, bases, backupRoot: path.join(tmp, 'backups'), pluginName: 'ravenseat', apply: true };
  };

  it('refuses a folder outside the two bases, another name, a relative path or a .. part', () => {
    const o = setup();
    for (const [target, why] of [
      [path.join(tmp, 'elsewhere', 'ravenseat'), /must be \.agents\/plugins/],
      [path.join(tmp, 'project', '.agents', 'plugins', 'other'), /must be \.agents\/plugins/],
      ['project/.agents/plugins/ravenseat', /must be an absolute path/],
      [`${path.join(tmp, 'project', '.agents', 'plugins', 'x')}${path.sep}..${path.sep}ravenseat`, /must be a plain path/],
    ] as [string, RegExp][]) {
      expect(() => PB.installPackage({ ...o, target }), target).toThrow(why);
    }
    expect(fs.existsSync(path.join(tmp, 'elsewhere'))).toBe(false);
    expect(fs.existsSync(o.backupRoot)).toBe(false);
  });

  it('refuses a link on the way to the folder and a link inside it, and writes nothing through it', () => {
    const o = setup();
    const real = path.join(tmp, 'real-agents');
    fs.mkdirSync(real);
    fs.mkdirSync(path.join(tmp, 'project'));
    fs.symlinkSync(real, path.join(tmp, 'project', '.agents'), 'junction');
    expect(() => PB.installPackage({ ...o, target: workspaceTarget(tmp) })).toThrow(/link/);
    expect(fs.readdirSync(real)).toEqual([]);

    const globalTarget = path.join(tmp, 'home', '.gemini', 'config', 'plugins', 'ravenseat');
    fs.mkdirSync(globalTarget, { recursive: true });
    fs.symlinkSync(real, path.join(globalTarget, 'inner'), 'junction');
    expect(() => PB.installPackage({ ...o, target: globalTarget })).toThrow(/link/);
    expect(fs.existsSync(path.join(globalTarget, 'inner'))).toBe(true);
    expect(fs.existsSync(o.backupRoot)).toBe(false);
  });

  it('refuses a build folder that overlaps the install folder, and a backup folder inside either', () => {
    const o = setup();
    const target = workspaceTarget(tmp);
    expect(() => PB.checkTarget(target, { pluginName: 'ravenseat', bases: o.bases, buildDir: path.join(target, 'b') })).toThrow(/overlap/);
    expect(() => PB.checkTarget(target, { pluginName: 'ravenseat', bases: o.bases, buildDir: path.dirname(target) })).toThrow(/overlap/);
    expect(() => PB.installPackage({ ...o, target, backupRoot: path.join(target, 'bk') })).toThrow(/backup/);
    expect(() => PB.installPackage({ ...o, target, backupRoot: path.join(o.buildDir, 'bk') })).toThrow(/backup/);
    expect(fs.existsSync(target)).toBe(false);
  });
});

describe('antigravity package: worktree refusal, policy host and undo rollback (AG-HOST-SETUP-TEST-1)', () => {
  const basesOf = (projectRoot: string) => PB.installBases({ projectRoot, home: path.join(tmp, 'home') });
  const opts = (projectRoot: string) => ({ pluginName: 'ravenseat', bases: basesOf(projectRoot) });
  // The refusal itself, not the link walk's message (its path names the worktree folder too).
  const WT = /cannot be in a worktree/;

  it('refuses an install folder under .claude/worktrees, as written and through a junction either way', () => {
    // As written, nothing on disk.
    const plain = path.join(tmp, '.claude', 'worktrees', 'x');
    expect(() => PB.checkTarget(path.join(plain, '.agents', 'plugins', 'ravenseat'), opts(plain))).toThrow(WT);
    // A worktree folder that is a junction to a plain folder: the path as written names the worktree.
    const real = path.join(tmp, 'real');
    fs.mkdirSync(real);
    fs.mkdirSync(path.join(tmp, '.claude', 'worktrees'), { recursive: true });
    const viaWorktree = path.join(tmp, '.claude', 'worktrees', 'y');
    fs.symlinkSync(real, viaWorktree, 'junction');
    expect(() => PB.checkTarget(path.join(viaWorktree, '.agents', 'plugins', 'ravenseat'), opts(viaWorktree))).toThrow(WT);
    // A plain-looking folder that is a junction into a worktree: the real path names the worktree.
    const wt = path.join(tmp, '.claude', 'worktrees', 'z');
    fs.mkdirSync(wt);
    const link = path.join(tmp, 'link');
    fs.symlinkSync(wt, link, 'junction');
    expect(() => PB.checkTarget(path.join(link, '.agents', 'plugins', 'ravenseat'), opts(link))).toThrow(WT);
    expect(fs.readdirSync(wt)).toEqual([]);
  });

  it('policyHostReady is true for a module exporting resolveContext and decide, false without decide', () => {
    const good = path.join(tmp, 'host-good.js');
    const half = path.join(tmp, 'host-half.js');
    write(good, 'module.exports = { resolveContext() { return {}; }, decide() { return null; } };\n');
    write(half, 'module.exports = { resolveContext() { return {}; } };\n');
    expect(PB.policyHostReady(good)).toBe(true);
    expect(PB.policyHostReady(half)).toBe(false);
    expect(PB.policyHostReady(path.join(tmp, 'missing.js'))).toBe(false);
  });

  it('the relative-path undo record is refused by checkTarget itself', () => {
    const projectRoot = path.join(tmp, 'project');
    expect(() => PB.checkTarget('project/.agents/plugins/ravenseat', opts(projectRoot))).toThrow(/absolute/);
  });

  it('a failed copy during undo puts the installed folder back', () => {
    fixturePlugin(tmp);
    const target = workspaceTarget(tmp);
    write(path.join(target, 'old.txt'), 'old');
    expect(cliIn(tmp, ['--client', 'antigravity', '--apply']).code).toBe(0);
    const installed = snapshot(target);
    const backupRoot = path.join(tmp, 'project', '.ravenseat', 'data', 'antigravity', 'backups');
    const bases = basesOf(path.join(tmp, 'project'));
    const fail = () => {
      throw new Error('disk full');
    };
    expect(() => PB.undoInstall({ backupRoot, id: ID, bases, apply: true, cp: fail })).toThrow(/installed folder was put back: disk full/);
    expect(snapshot(target)).toEqual(installed);
    expect(fs.existsSync(`${target}.undo-${ID}`)).toBe(false);
    // The record is not marked undone: a later undo still works.
    expect(PB.undoInstall({ backupRoot, id: ID, bases, apply: true }).applied).toBe(true);
    expect(fs.readFileSync(path.join(target, 'old.txt'), 'utf8')).toBe('old');
    expect(fs.existsSync(`${target}.undo-${ID}`)).toBe(false);
  });
});
