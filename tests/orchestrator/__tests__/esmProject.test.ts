// =============================================================
// esmProject.test.ts: the hooks and the CLI work inside a project whose package.json says "type": "module" (IN-0, owner's
// test install finding #27).
//
// Why: Node picks the module type of a .js file from the nearest package.json. The libraries under lib/ are CommonJS
// (.js with require). A copy of the scripts inside an ESM project (a plugin copy at .ravenseat/plugin/, or the vendored
// install at scripts/orchestrator/) had no package.json of its own, so the project's "type": "module" made every lib
// file ESM: the write guard died with "require is not defined in ES module scope" and, marked onFailure "block", stopped
// every write. plugin/scripts/orchestrator/package.json ("type": "commonjs") is the fix; the .mjs entry points stay ESM.
//
// (1) A plugin copy under an ESM project: one hook and one ravenseat command run.
// (2) The vendored install (scripts/install.mjs) into an ESM project: the folder's package.json is the shipped one, and
//     the hook runs from the installed copy.
// (3) The user install (scripts/install.mjs --user, SELF-SETUP-1) in an empty home folder: a new shell finds ravenseat and
//     sets up an ESM project for Codex, with no Claude Code folder anywhere. This machine's own PATH is never changed.
// (4) An Antigravity builder gets the hook files in its worktree (AGY-HOST-SETUP-1). Here for the count of E2E files; the cases
//     are in lib/__tests__/antigravityWorktreeHooks.test.ts.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanGitEnv, copyRepo, copyRepoWithWorktree } from './fixtures/gitTemplate';
// @ts-expect-error: a plain .mjs module without types
import { editWindowsPath, placesOf, userInstall } from '../../../scripts/userInstall.mjs';

const ORCH = path.resolve(__dirname, '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const REPO = path.resolve(ORCH, '..', '..', '..');
const dirs: string[] = [];

/** A temp project with "type": "module" and a queue.config.json, so the hooks are active there. */
function esmProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-esm-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'esm-project', type: 'module' }));
  fs.writeFileSync(path.join(dir, 'queue.config.json'), '{}\n');
  return dir;
}

/** Runs a script with node in the project, as Claude Code runs a hook (cwd and CLAUDE_PROJECT_DIR the project). */
function run(project: string, script: string, args: string[] = [], input = '') {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: project,
    input,
    encoding: 'utf8',
    timeout: 30000,
    env: cleanGitEnv({ QUEUE_ROOT: project, CLAUDE_PROJECT_DIR: project }),
  });
}

/** A main session's Write of a plain file: the write guard lets it through with exit 0. */
const WRITE = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'notes.txt', content: 'x' } });

afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('a plugin copy inside an ESM project', () => {
  let project = '';
  let scripts = '';
  beforeAll(() => {
    project = esmProject();
    scripts = path.join(project, '.ravenseat', 'plugin', 'scripts', 'orchestrator');
    // A real copy, not a link: Node resolves a link to its real path and would then read the repo's own package.json.
    fs.cpSync(ORCH, scripts, { recursive: true, filter: (src) => path.basename(src) !== '__tests__' });
  });

  it('ships a package.json that makes the .js files CommonJS', () => {
    expect(JSON.parse(fs.readFileSync(path.join(ORCH, 'package.json'), 'utf8'))).toEqual({ type: 'commonjs', private: true });
  });

  it('the write guard runs (it loads the CommonJS libraries from an .mjs entry point)', () => {
    const r = run(project, path.join(scripts, 'hook-write-guard.mjs'), [], WRITE);
    expect(r.stderr).not.toMatch(/ES module scope/);
    expect(r.status).toBe(0);
  });

  it('a ravenseat command runs', () => {
    const r = run(project, path.join(scripts, 'ravenseat.mjs'), ['help']);
    expect(r.stderr).not.toMatch(/ES module scope/);
    expect(r.status).toBe(0);
    expect(r.stdout.length).toBeGreaterThan(0);
  });
});

describe('the user install on a machine with only Codex', () => {
  const windows = process.platform === 'win32';
  const temp = (name: string) => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
    dirs.push(dir);
    return dir;
  };
  /** The environment of a terminal in this home folder: no session of any client, and no ravenseat on PATH but the given folder. */
  const envOf = (home: string, added: string[] = []) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:PATH$|GIT_|QUEUE_|CLAUDE|CODEX_|RAVENSEAT_)/i.test(k)));
    const dirsOnPath = (process.env.PATH ?? '').split(path.delimiter).filter((d) => d && !fs.existsSync(path.join(d, 'ravenseat')) && !fs.existsSync(path.join(d, 'ravenseat.cmd')));
    const who = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
    return { ...env, ...who, HOME: home, USERPROFILE: home, PATH: [...dirsOnPath, ...added].join(path.delimiter) };
  };
  /** One command line in a new shell that knows only the home folder and the saved PATH. */
  const shell = (line: string, cwd: string, home: string, saved: string[]) => {
    const [program, args] = windows ? ['cmd.exe', ['/d', '/s', '/c', line]] : ['sh', ['-lc', line]];
    return spawnSync(program as string, args as string[], { cwd, encoding: 'utf8', timeout: 60000, windowsHide: true, env: envOf(home, saved) });
  };

  it('a new shell finds ravenseat, sets up a new project for Codex and starts a queue, and both undos take their own away', () => {
    const home = temp('ravenseat-home-');
    const project = temp('ravenseat-codex-only-');
    copyRepo(project, { files: { 'package.json': '{"type":"module"}\n' } });
    const saved: string[] = [];
    const windowsPath = (mode: string, entry: string) => (mode === 'add' ? (saved.push(entry), 'added') : (saved.splice(0), 'removed'));
    const install = (undo: boolean) => userInstall({ source: path.join(REPO, 'plugin'), home, env: { SHELL: '/bin/sh' }, undo, windowsPath, out: () => {}, err: (l: string) => expect.unreachable(l) });
    expect(install(false)).toBe(0);

    const sh = (line: string) => shell(line, project, home, saved);
    const set = sh('ravenseat setup --client codex --apply');
    expect(set.status, set.stdout + set.stderr).toBe(0);
    expect(set.stdout).toMatch(/In Codex: approve each Ravenseat hook/);
    const hooks = fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8');
    expect(hooks).toContain(JSON.stringify(path.join(placesOf(home).plugin, 'scripts')).slice(1, -1));
    const init = sh('ravenseat init');
    expect(init.status, init.stdout + init.stderr).toBe(0);
    const show = sh('ravenseat show');
    expect(show.status, show.stdout + show.stderr).toBe(0);
    for (const dir of [home, project]) expect(fs.existsSync(path.join(dir, '.claude'))).toBe(false);

    const id = /--undo (\S+) --apply/.exec(set.stdout)?.[1];
    const undo = sh(`ravenseat setup --client codex --undo ${id} --apply`);
    expect(undo.status, undo.stdout + undo.stderr).toBe(0);
    // init wrote its mode in the config, so that one was changed after setup: it stays, and the undo says so.
    expect(undo.stdout.match(/^keep, .*$/gm)).toEqual(['keep, it was changed after setup: queue.config.json']);
    for (const rel of ['CLAUDE.queue.md', 'docs']) expect(fs.existsSync(path.join(project, rel)), rel).toBe(false);
    // The queue and the copies of the Codex files are still there, and git still ignores them.
    const untracked = spawnSync('git', ['status', '--porcelain', '-uall'], { cwd: project, encoding: 'utf8', windowsHide: true, env: envOf(home) });
    expect(fs.existsSync(path.join(project, 'scripts', '.queue', 'queue.json'))).toBe(true);
    expect(untracked.stdout.trim().split('\n').sort()).toEqual(['?? .gitignore', '?? queue.config.json']);
    expect(fs.readdirSync(path.join(home, '.codex'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())).toEqual([]);
    expect(install(true)).toBe(0);
    expect(fs.existsSync(path.join(home, '.ravenseat'))).toBe(false);
    expect(sh('ravenseat help').status).not.toBe(0);
  });

  it('install.mjs --user: --dry names the folder and the PATH and writes nothing; a project folder beside it is a usage error', () => {
    const home = temp('ravenseat-home-');
    const run = (...args: string[]) => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'install.mjs'), '--user', '--dry', ...args], { encoding: 'utf8', timeout: 60000, windowsHide: true, env: envOf(home) });
    const dry = run();
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toContain(placesOf(home).plugin);
    expect(dry.stdout).toMatch(/on PATH/);
    expect(run(home).status).toBe(2);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it.runIf(windows)('the PowerShell edit adds the folder once and takes only it away (a registry key of the test, not the user PATH)', () => {
    const key = `Software\\ravenseat-test-${process.pid}`;
    const reg = (...args: string[]) => spawnSync('reg.exe', args, { windowsHide: true, timeout: 30000, env: envOf(os.tmpdir()) });
    const text = () => reg('query', `HKCU\\${key}`, '/v', 'Path').stdout.toString('latin1');
    const entry = 'C:\\some folder\\bin';
    try {
      expect(reg('add', `HKCU\\${key}`, '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', '%USERPROFILE%\\bin;;C:\\J\u00f8rgen;', '/f').status).toBe(0);
      const before = text();
      expect(editWindowsPath('add', entry, { key })).toBe('added');
      expect(text()).toContain(entry);
      expect(text()).toMatch(/REG_EXPAND_SZ\s+%USERPROFILE%\\bin;;/);
      expect(editWindowsPath('add', entry, { key })).toBe('there');
      expect(editWindowsPath('remove', entry, { key })).toBe('removed');
      expect(text()).toBe(before);
      expect(editWindowsPath('remove', entry, { key })).toBe('absent');
      // The same folder with a backslash at its end counts as there; a user with no saved PATH gets one, and it goes again.
      reg('add', `HKCU\\${key}`, '/v', 'Path', '/t', 'REG_SZ', '/d', `C:\\tools;${entry}\\`, '/f');
      expect(editWindowsPath('add', entry, { key })).toBe('there');
      expect(reg('delete', `HKCU\\${key}`, '/v', 'Path', '/f').status).toBe(0);
      expect(editWindowsPath('add', entry, { key })).toBe('added');
      expect(text().trim().endsWith(`REG_EXPAND_SZ    ${entry}`)).toBe(true);
      expect(editWindowsPath('remove', entry, { key })).toBe('removed');
      expect(text()).not.toContain('Path');
    } finally {
      reg('delete', `HKCU\\${key}`, '/f');
    }
    expect(() => editWindowsPath('add', entry, { key })).toThrow();
  });
});

describe('a machine with only Antigravity', () => {
  // e2e-ok: what git says in a real linked worktree, and that the launcher places the files before the program starts.
  it('a builder started in a worktree finds the hook files there, and git shows none of them, there or in the main checkout', () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-agy-only-')));
    dirs.push(dir);
    const [repo, worktree, bin, scratch] = ['repo', 'wt', 'bin', 'scratch'].map((d) => path.join(dir, d));
    for (const d of [bin, path.join(scratch, 'T1', 'a1')]) fs.mkdirSync(d, { recursive: true });
    const own = '{"name":"ravenseat","ours":true}\n';
    const plugin = '.agents/plugins/ravenseat';
    copyRepoWithWorktree(repo, worktree, { extraBranch: { name: 'queue/T1', files: { [`${plugin}/plugin.json`]: own }, message: 'the project has a part of it' } });
    // The stand-in for agy ends at once with an error: node takes none of agy's flags. What matters is that it was started.
    if (process.platform === 'win32') fs.copyFileSync(process.execPath, path.join(bin, 'agy.exe'));
    else fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

    const report = path.join(scratch, 'T1', 'a1', 'track-result.md');
    const prompt = path.join(scratch, 'prompt-T1.md');
    const start = path.join(scratch, 'launch.json');
    fs.writeFileSync(prompt, 'Do it.\n');
    fs.writeFileSync(start, JSON.stringify({
      schema: 'ravenseat.launch.v1', mode: 'local', role: 'track', task_id: 'T1', track_id: 'T1', attempt_id: 'a1', client: 'antigravity', class: 'K', delivery: 'code', model: null, effort: null,
      branch: 'queue/T1', base_branch: 'main', root: repo, worktree, prompt_file: prompt, report_file: report, scratchpad: scratch,
    }));
    const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
    const withAgy = `${bin}${path.delimiter}${process.env[pathKey]}`;
    const env = cleanGitEnv({ [pathKey]: withAgy, GIT_CONFIG_GLOBAL: '/dev/null', QUEUE_FOLDER: dir, QUEUE_ROOT: repo, QUEUE_GIT: repo, RAVENSEAT_LAUNCH_FILE: start });
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    git(repo, 'merge', '--ff-only', 'queue/T1'); // the base branch has that part too, or the start is refused
    for (const [f, text] of [['hooks.json', '{"hooks":{}}\n'], ['plugin.json', '{"name":"ravenseat"}\n']]) fs.writeFileSync(path.join(repo, plugin, f), text);
    const mainBefore = git(repo, 'status', '--porcelain', '-uall');

    const r = spawnSync(process.execPath, [path.join(ORCH, 'client-runner.mjs')], { cwd: repo, env, encoding: 'utf8', timeout: 60000, windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).note).toBe('builder antigravity; the Ravenseat hooks are in its worktree');
    expect(fs.readFileSync(path.join(worktree, plugin, 'hooks.json'), 'utf8')).toBe('{"hooks":{}}\n');
    expect(fs.readFileSync(path.join(worktree, plugin, 'plugin.json'), 'utf8')).toBe(own);

    expect(git(worktree, 'status', '--porcelain', '-uall')).toBe('');
    git(worktree, 'add', '--all');
    expect(git(worktree, 'diff', '--cached', '--name-only')).toBe('');
    expect(mainBefore).toContain(`${plugin}/hooks.json`);
    expect(git(repo, 'status', '--porcelain', '-uall')).toBe(mainBefore);
    const finish = path.join(path.dirname(report), 'run-finish-a1.json');
    for (const end = Date.now() + 60000; !fs.existsSync(finish) && Date.now() < end; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    expect(JSON.parse(fs.readFileSync(finish, 'utf8'))).toMatchObject({ client: 'antigravity', done: false });
    git(repo, 'worktree', 'remove', worktree); // the ignored files hold nothing back
    expect(fs.existsSync(worktree)).toBe(false);
  }, 150_000);
});

describe('the vendored install into an ESM project', () => {
  const install = (target: string, ...flags: string[]) =>
    spawnSync(process.execPath, [path.join(REPO, 'scripts', 'install.mjs'), target, ...flags], { env: cleanGitEnv(), encoding: 'utf8', timeout: 60000 });
  const copied = (out: string) => Number(/copied: (\d+)/.exec(out)?.[1]);
  /** Where install.mjs puts the plugin's docs. */
  const DOCS = 'scripts/orchestrator/docs';
  /**
   * The plugin docs paths in the Markdown under `dir` that lead nowhere, as "file:line: path": a path still written for
   * the plugin (its root placeholder, or a bare docs/ path of a plugin doc), or one in DOCS without a file.
   */
  const missingDocs = (dir: string) => {
    const bad: string[] = [];
    for (const rel of (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.md')).sort()) {
      fs.readFileSync(path.join(dir, rel), 'utf8').split('\n').forEach((text, i) => {
        for (const [p, before, doc] of text.matchAll(/((?:\$\{CLAUDE_PLUGIN_ROOT\}|<plugin root>|[\w.-]+)?(?:\/[\w.-]+)*\/|(?<![\w./-]))docs\/([\w./-]*\w)/g)) {
          const wrong = before === 'scripts/orchestrator/'
            ? !fs.existsSync(path.join(project, DOCS, doc))
            : /^[$<]/.test(before) || (before === '' && fs.existsSync(path.join(REPO, 'plugin', 'docs', doc)));
          if (wrong) bad.push(`${rel.split(path.sep).join('/')}:${i + 1}: ${p}`);
        }
      });
    }
    return bad;
  };
  let project = '';
  let dry = '';
  beforeAll(() => {
    project = esmProject();
    fs.rmSync(path.join(project, 'queue.config.json')); // install.mjs writes its own
    const d = install(project, '--dry');
    expect(d.status, d.stderr).toBe(0);
    dry = d.stdout;
    const r = install(project);
    expect(r.status, r.stderr).toBe(0);
    // The real run's summary, next to the dry one.
    dry = `${dry}\n---\n${r.stdout}`;
  });

  it('copies the shipped package.json (the copy of the folder, nothing written beside it)', () => {
    const shipped = fs.readFileSync(path.join(ORCH, 'package.json'), 'utf8');
    expect(fs.readFileSync(path.join(project, 'scripts', 'orchestrator', 'package.json'), 'utf8')).toBe(shipped);
  });

  it('the dry run counts the same files as the real run (package.json once)', () => {
    const [d, r] = dry.split('\n---\n');
    expect(copied(d)).toBe(copied(r));
  });

  it('every plugin docs path in the installed skills, agents and docs points at a file that exists', () => {
    const bad = ['.claude/skills', '.claude/agents', DOCS].flatMap((dir) => missingDocs(path.join(project, dir)));
    expect(bad).toEqual([]);
  });

  it('the installed docs name the skills in .claude/skills, and a plugin@marketplace name is not taken for the command', () => {
    const doc = (rel: string) => fs.readFileSync(path.join(project, DOCS, rel), 'utf8');
    expect(doc('queue/skill-queue-details.md')).toContain('`.claude/skills/parallel-wave/SKILL.md`');
    expect(doc('queue/skill-queue-details.md')).not.toContain('${CLAUDE_PLUGIN_ROOT}/skills/');
    expect(doc('guide.md')).toContain('ravenseat@ravenseat --scope project');
    expect(doc('guide.md')).not.toContain('@node ');
  });

  it('a skill line that points at a doc that was not copied is named', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-skill-'));
    dirs.push(dir);
    const root = '${CLAUDE_PLUGIN_ROOT}';
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `ok: \`${DOCS}/board.md\`\nRead \`${DOCS}/gone.md\`.\nRead ${root}/docs/board.md\nRead \`<plugin root>/docs/queue.md\`\nthe plugin's \`docs/board.md\`\n`,
    );
    expect(missingDocs(dir)).toEqual([
      `SKILL.md:2: ${DOCS}/gone.md`,
      `SKILL.md:3: ${root}/docs/board.md`,
      'SKILL.md:4: <plugin root>/docs/queue.md',
      'SKILL.md:5: docs/board.md',
    ]);
  });

  it('the installed docs are the files of the plugin docs folder, nothing else', () => {
    const files = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).sort();
    expect(files(path.join(project, DOCS))).toEqual(files(path.join(REPO, 'plugin', 'docs')));
  });

  it('an install over an older copied project adds the docs and leaves the project\'s own files alone', () => {
    const old = esmProject();
    const own = { 'docs/board.md': 'my board notes\n', 'docs/queue/mission-template.md': 'my template\n', '.claude/skills/queue/SKILL.md': 'my skill\n' };
    for (const [rel, text] of Object.entries(own)) {
      fs.mkdirSync(path.dirname(path.join(old, rel)), { recursive: true });
      fs.writeFileSync(path.join(old, rel), text);
    }
    const r = install(old);
    expect(r.status, r.stderr).toBe(0);
    for (const [rel, text] of Object.entries(own)) expect(fs.readFileSync(path.join(old, rel), 'utf8')).toBe(text);
    expect(fs.existsSync(path.join(old, DOCS, 'queue', 'skill-queue-details.md'))).toBe(true);
    expect(fs.readdirSync(path.join(old, 'docs')).sort()).toEqual(['board.md', 'queue']);
  });

  it('the installed skills name CLAUDE.queue.md, the skills and the docs where the install put them', () => {
    const skill = (name: string) => fs.readFileSync(path.join(project, '.claude', 'skills', name, 'SKILL.md'), 'utf8');
    for (const name of ['queue', 'parallel-wave']) {
      expect(skill(name)).toContain('"Shell shape" in `CLAUDE.queue.md`');
      expect(skill(name)).not.toMatch(/\$\{CLAUDE_PLUGIN_ROOT\}\/(?:CLAUDE\.queue\.md|skills\/)/);
    }
    expect(skill('queue')).toContain('`.claude/skills/parallel-wave/SKILL.md`');
    expect(fs.existsSync(path.join(project, 'CLAUDE.queue.md'))).toBe(true);
    expect(fs.existsSync(path.join(project, 'docs', 'queue', 'skill-queue-details.md'))).toBe(false);
    expect(skill('queue')).toContain(`\`${DOCS}/queue/skill-queue-details.md\``);
  });

  it('the installed write guard and a ravenseat command run', () => {
    const scripts = path.join(project, 'scripts', 'orchestrator');
    const hook = run(project, path.join(scripts, 'hook-write-guard.mjs'), [], WRITE);
    expect(hook.stderr).not.toMatch(/ES module scope/);
    expect(hook.status).toBe(0);
    const cli = run(project, path.join(scripts, 'ravenseat.mjs'), ['help']);
    expect(cli.stderr).not.toMatch(/ES module scope/);
    expect(cli.status).toBe(0);
  });

  // e2e-ok: only the real install shows where the files are and that the installed setup.mjs finds them (HOST-SETUP-TEXT-1).
  it.each([['antigravity', '.agents/plugins/ravenseat/skills/parallel-wave/SKILL.md'], ['codex', 'home/.codex/hooks.json']])('setup --client %s --apply runs there, and no line reads as a plan', (client, made) => {
    if (!fs.existsSync(path.join(project, '.git'))) copyRepo(project); // setup needs a git project
    const home = path.join(project, 'home');
    fs.mkdirSync(home, { recursive: true });
    const r = spawnSync(process.execPath, [path.join('scripts', 'orchestrator', 'setup.mjs'), '--client', client, '--apply'], {
      cwd: project, encoding: 'utf8', timeout: 60000, windowsHide: true,
      env: cleanGitEnv({ HOME: home, USERPROFILE: home, CODEX_HOME: undefined, CLAUDE_PROJECT_DIR: undefined }),
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toMatch(/ENOENT|plugin\.json|version is unknown|\bDRY\b|would (?:add|remove|write)/);
    expect(fs.existsSync(path.join(project, made))).toBe(true);
    // AGY-START-CLEAN-1: the installed package has this machine's paths, so `git add .` takes none of it.
    const git = (...args: string[]) => {
      const g = spawnSync('git', args, { cwd: project, encoding: 'utf8', timeout: 60000, windowsHide: true, env: cleanGitEnv() });
      expect(g.status, g.stderr).toBe(0);
      return g.stdout;
    };
    git('add', '.');
    expect(git('ls-files', '--', 'scripts/orchestrator/setup.mjs')).not.toBe('');
    expect(git('ls-files', '--', '.agents/plugins/ravenseat')).toBe('');
  });
});
