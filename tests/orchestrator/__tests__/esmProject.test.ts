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
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
    env: { ...process.env, QUEUE_ROOT: project, CLAUDE_PROJECT_DIR: project },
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

describe('the vendored install into an ESM project', () => {
  const install = (target: string, ...flags: string[]) =>
    spawnSync(process.execPath, [path.join(REPO, 'scripts', 'install.mjs'), target, ...flags], { encoding: 'utf8', timeout: 60000 });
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
});
