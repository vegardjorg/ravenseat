// =============================================================
// hostNeutralEnv.test.ts: the host-neutral names RAVENSEAT_PROJECT_DIR and RAVENSEAT_PLUGIN_ROOT (HN-7,
// plans/host-neutral-2026-12.md section 3), read before the CLAUDE_ ones.
//
// Locks: RAVENSEAT_PROJECT_DIR is validated like CLAUDE_PROJECT_DIR (it must name a folder in a git repo; an empty,
// blank or non-repo value falls back and is never taken as the root); a working folder in a repo still wins over both;
// the gate env scrub drops it like CLAUDE_PROJECT_DIR; the control-file guard reads it as its value; outsideProject
// tests both names; the plugin install facts read RAVENSEAT_PLUGIN_ROOT first and doctor names the variable used.
// Pure calls on temp folders only: no process is started.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const PR = require('../../../../plugin/scripts/orchestrator/lib/projectRoot.js') as any;
const GE = require('../../../../plugin/scripts/orchestrator/lib/gateEnv.js') as any;
const CF = require('../../../../plugin/scripts/orchestrator/lib/controlFiles.js') as any;
const { outside } = require('../../../../plugin/scripts/orchestrator/lib/outsideProject.js') as any;
const PI = require('../../../../plugin/scripts/orchestrator/lib/pluginInstall.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-hn7-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const dir = (...p: string[]) => {
  const d = path.join(base, ...p);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};
/** A folder that counts as a git repo for gitTree (a .git folder; no git process). */
const repo = (name: string) => {
  const d = dir(name);
  fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  return d;
};

/** fs that sees nothing above `base`, so a temp folder inside some repo on the machine cannot change the result. */
const inBase = (p: unknown) => {
  const rel = path.relative(base, path.resolve(String(p)));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const fenced = {
  ...fs,
  statSync: ((p: fs.PathLike, ...rest: unknown[]) => {
    if (!inBase(p)) throw Object.assign(new Error(`ENOENT: ${String(p)}`), { code: 'ENOENT' });
    return (fs.statSync as (...a: unknown[]) => fs.Stats)(p, ...rest);
  }) as typeof fs.statSync,
};

describe('projectRoot: RAVENSEAT_PROJECT_DIR before CLAUDE_PROJECT_DIR', () => {
  const a = repo('repo-a');
  const b = repo('repo-b');
  const notRepo = dir('not-a-repo');
  const cwd = dir('outside', 'cwd');
  const scriptDir = path.join(base, 'pluginhome', 'plugin', 'scripts', 'orchestrator');
  const resolve = (env: Record<string, string>, at = cwd) => PR.resolveRoots({ cwd: at, env, scriptDir, fs: fenced });

  it('projectDirs: the order, and empty, blank or non-string values left out', () => {
    expect(PR.PROJECT_DIR_VARS).toEqual(['RAVENSEAT_PROJECT_DIR', 'CLAUDE_PROJECT_DIR']);
    expect(PR.projectDirs({ RAVENSEAT_PROJECT_DIR: '/r', CLAUDE_PROJECT_DIR: '/c' })).toEqual(['/r', '/c']);
    expect(PR.projectDirs({ RAVENSEAT_PROJECT_DIR: '  ', CLAUDE_PROJECT_DIR: '/c' })).toEqual(['/c']);
    expect(PR.projectDirs({ RAVENSEAT_PROJECT_DIR: 5 as unknown as string, CLAUDE_PROJECT_DIR: '' })).toEqual([]);
    expect(PR.projectDirs(undefined)).toEqual([]);
  });

  it('the host-neutral name is read first', () => {
    const r = resolve({ RAVENSEAT_PROJECT_DIR: a, CLAUDE_PROJECT_DIR: b });
    expect(r).toMatchObject({ main: a, tree: a, mode: 'project-dir' });
  });

  it('an empty or non-repo RAVENSEAT_PROJECT_DIR falls back to CLAUDE_PROJECT_DIR', () => {
    expect(resolve({ RAVENSEAT_PROJECT_DIR: '', CLAUDE_PROJECT_DIR: b })).toMatchObject({ main: b, mode: 'project-dir' });
    expect(resolve({ RAVENSEAT_PROJECT_DIR: notRepo, CLAUDE_PROJECT_DIR: b })).toMatchObject({ main: b, mode: 'project-dir' });
  });

  it('fails closed: a RAVENSEAT_PROJECT_DIR outside a repo is never taken as the root', () => {
    const r = resolve({ RAVENSEAT_PROJECT_DIR: notRepo });
    expect(r.mode).toBe('fallback');
    expect(PR.samePath(r.main, notRepo)).toBe(false);
  });

  it('a working folder inside a repo wins over the variable (it never moves the root elsewhere)', () => {
    const c = repo('repo-c');
    const r = resolve({ RAVENSEAT_PROJECT_DIR: a }, dir('repo-c', 'src'));
    expect(r).toMatchObject({ main: c, mode: 'cwd' });
  });
});

describe('gateEnv: RAVENSEAT_PROJECT_DIR is scrubbed like CLAUDE_PROJECT_DIR', () => {
  it('dropped as a queue location, in any case on Windows names', () => {
    expect(GE.dropReason('RAVENSEAT_PROJECT_DIR', '/p')).toBe('queue location');
    expect(GE.dropReason('ravenseat_project_dir', '/p')).toBe('queue location');
    const { env, dropped } = GE.gateEnv({ RAVENSEAT_PROJECT_DIR: '/p', CLAUDE_PROJECT_DIR: '/p', PATH: '/bin' });
    expect(dropped).toEqual(['CLAUDE_PROJECT_DIR', 'RAVENSEAT_PROJECT_DIR']);
    expect(env).toEqual({ PATH: '/bin', FORCE_COLOR: '0' });
  });
});

describe('controlFiles: $RAVENSEAT_PROJECT_DIR is read as its value', () => {
  const MAIN = path.resolve(os.tmpdir(), 'cf-main');
  const WT = path.resolve(os.tmpdir(), 'cf-worktrees', 'A');
  const ctx = { mainTree: MAIN, scriptsDir: path.resolve(os.tmpdir(), 'cf-plugin', 'scripts', 'orchestrator'), configFile: path.join(MAIN, 'queue.config.json') };
  it.each([
    'echo x > "$RAVENSEAT_PROJECT_DIR/.claude/settings.json"',
    'echo x > "${RAVENSEAT_PROJECT_DIR}/.claude/settings.json"',
    'Set-Content "$env:RAVENSEAT_PROJECT_DIR/.claude/settings.json" x',
  ])('%s', (line) => {
    expect(CF.controlShellReason(line, { ...ctx, env: { RAVENSEAT_PROJECT_DIR: MAIN } })?.kind).toBe('.claude/');
    expect(CF.controlShellReason(line, { ...ctx, env: { RAVENSEAT_PROJECT_DIR: WT } })).toBeNull();
  });
});

describe('outsideProject: both project-folder names are tested', () => {
  const project = dir('outside-project');
  fs.writeFileSync(path.join(project, 'queue.config.json'), '{}');
  const elsewhere = dir('outside-elsewhere', 'sub');
  const scriptDir = path.join(base, 'outside-plugin', 'scripts', 'orchestrator');
  it('false with RAVENSEAT_PROJECT_DIR in a project, also when CLAUDE_PROJECT_DIR points elsewhere', () => {
    expect(outside({ env: { RAVENSEAT_PROJECT_DIR: project }, cwd: elsewhere, scriptDir })).toBe(false);
    expect(outside({ env: { RAVENSEAT_PROJECT_DIR: elsewhere, CLAUDE_PROJECT_DIR: project }, cwd: elsewhere, scriptDir })).toBe(false);
    expect(outside({ env: { RAVENSEAT_PROJECT_DIR: project, CLAUDE_PROJECT_DIR: elsewhere }, cwd: elsewhere, scriptDir })).toBe(false);
  });
});

describe('pluginInstall: RAVENSEAT_PLUGIN_ROOT before CLAUDE_PLUGIN_ROOT', () => {
  const claude = dir('claude');
  const project = dir('pi-project');
  const pluginAt = (version: string) => {
    const p = path.join(claude, 'plugins', 'cache', 'ravenseat', 'ravenseat', version);
    writeJson(path.join(p, '.claude-plugin', 'plugin.json'), { name: 'ravenseat', version });
    return p;
  };
  const user = pluginAt('0.20.0');
  const own = pluginAt('0.19.0');
  writeJson(path.join(claude, 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'ravenseat@ravenseat': [
        { scope: 'user', version: '0.20.0', installPath: user },
        { scope: 'project', version: '0.19.0', installPath: own, projectPath: project },
      ],
    },
  });
  writeJson(path.join(claude, 'settings.json'), { enabledPlugins: { 'ravenseat@ravenseat': true } });
  const facts = (env: Record<string, string>, codeRoot?: string) =>
    PI.readFacts({ env: { RAVENSEAT_CLAUDE_DIR: claude, ...env }, projectDir: project, codeRoot });
  const twoScopes = (f: unknown) =>
    PI.doctorRows(f).find((r: { status: string; message: string }) => r.status === 'WARN' && r.message.includes('at scope user and at scope project'));

  it('the host-neutral name wins, and doctor names it', () => {
    const f = facts({ RAVENSEAT_PLUGIN_ROOT: own, CLAUDE_PLUGIN_ROOT: user });
    expect(f.running).toMatchObject({ root: own, rootVar: 'RAVENSEAT_PLUGIN_ROOT', scope: 'project' });
    expect(twoScopes(f)?.message).toContain('this session runs the project one (RAVENSEAT_PLUGIN_ROOT)');
  });

  it('an empty or blank RAVENSEAT_PLUGIN_ROOT falls back to CLAUDE_PLUGIN_ROOT', () => {
    for (const blank of ['', '   ']) {
      const f = facts({ RAVENSEAT_PLUGIN_ROOT: blank, CLAUDE_PLUGIN_ROOT: user });
      expect(f.running).toMatchObject({ root: user, rootVar: 'CLAUDE_PLUGIN_ROOT', scope: 'user' });
      expect(twoScopes(f)?.message).toContain('this session runs the user one (CLAUDE_PLUGIN_ROOT)');
    }
  });

  it('neither set: the folder the code runs from, named as such', () => {
    const f = facts({}, own);
    expect(f.running).toMatchObject({ root: own, rootVar: null });
    expect(twoScopes(f)?.message).toContain('this session runs the project one (the folder this code runs from)');
  });
});
