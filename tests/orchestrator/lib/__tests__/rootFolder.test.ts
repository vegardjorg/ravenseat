// =============================================================
// rootFolder.test.ts: the opt-in one root folder (IN-5 item 6). Ravenseat's files may live in <main>/.ravenseat/
// (queue.config.json, CLAUDE.queue.md, queue/) instead of the project root. One place decides where:
// lib/projectRoot.js configHome. Locks, per reader group: the root finder (configHome, the root layout unchanged, the
// root file wins when both exist), the hooks (queueActive), the CLI (configFile and config() read the folder's file),
// and doctor (WARN with both). Temporary folders only.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const PR = require('../../../../plugin/scripts/orchestrator/lib/projectRoot.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const ORCH = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

/** A git repo with the config at the root, in .ravenseat/, or both. */
function project(where: 'root' | 'folder' | 'both' | 'none') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'root-folder-'));
  temporary.push(root);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  const put = (rel: string, own: object) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), JSON.stringify(own));
  };
  if (where === 'root' || where === 'both') put('queue.config.json', { projectName: 'at-root', mode: 'lite' });
  if (where === 'folder' || where === 'both')
    put('.ravenseat/queue.config.json', { projectName: 'in-folder', mode: 'lite', dataFolder: '.ravenseat/data' });
  return root;
}

/** Runs node in `cwd` with no QUEUE_* variable, so the real lookup is used. */
function nodeIn(cwd: string, args: string[]) {
  const env: Record<string, string | undefined> = { ...process.env, RAVENSEAT_CLAUDE_DIR: path.join(cwd, 'no-claude') };
  for (const k of Object.keys(env)) if (k.startsWith('QUEUE_') || k === 'CLAUDE_PROJECT_DIR') delete env[k];
  return execFileSync(process.execPath, args, { cwd, env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 120_000 });
}

describe('root finder: configHome is the one place that decides', () => {
  it('the root layout is unchanged', () => {
    const root = project('root');
    const h = PR.configHome(root);
    expect(h).toMatchObject({ layout: 'root', exists: true, both: false });
    expect(h.configFile).toBe(path.join(root, 'queue.config.json'));
    expect(h.rulesFile).toBe(path.join(root, 'CLAUDE.queue.md'));
    expect(h.docsDir).toBe(path.join(root, 'docs', 'queue'));
  });

  it('the folder layout: everything under .ravenseat/', () => {
    const root = project('folder');
    const h = PR.configHome(root);
    expect(h).toMatchObject({ layout: 'folder', exists: true, both: false });
    expect(h.configFile).toBe(path.join(root, '.ravenseat', 'queue.config.json'));
    expect(h.rulesFile).toBe(path.join(root, '.ravenseat', 'CLAUDE.queue.md'));
    expect(h.docsDir).toBe(path.join(root, '.ravenseat', 'queue'));
  });

  it('with both, the root one wins and both is true; with none, the root paths and exists false', () => {
    expect(PR.configHome(project('both'))).toMatchObject({ layout: 'root', both: true });
    expect(PR.configHome(project('none'))).toMatchObject({ layout: 'root', exists: false, both: false });
  });
});

describe('hooks: queueActive finds the folder layout', () => {
  it('active with the config only in .ravenseat/, inactive with none', () => {
    expect(PR.queueActive({ env: {}, main: project('folder') })).toBe(true);
    expect(PR.queueActive({ env: {}, main: project('none') })).toBe(false);
  });
});

describe('CLI: configFile and config() read the folder layout', () => {
  it('config() in a folder-layout project reads .ravenseat/queue.config.json', { timeout: 120_000 }, () => {
    const root = project('folder');
    const script = "const QC = require(process.argv[1]); const k = QC.config(); process.stdout.write(JSON.stringify({ name: k.projectName, file: QC.configFile(), data: QC.dataFolder() }));";
    const out = JSON.parse(nodeIn(root, ['-e', script, path.join(ORCH, 'lib', 'queueConfig.js')]));
    expect(out.name).toBe('in-folder');
    expect(path.resolve(out.file)).toBe(path.join(fs.realpathSync(root), '.ravenseat', 'queue.config.json'));
    expect(path.resolve(out.data)).toBe(path.join(fs.realpathSync(root), '.ravenseat', 'data'));
  });
});

describe('docs readers: the catalog, failure classes and rules, the drift copies and the rules check follow configHome', () => {
  /* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const C = require('../../../../plugin/scripts/orchestrator/lib/catalog.js') as any;
  const FC = require('../../../../plugin/scripts/orchestrator/lib/failureClasses.js') as any;
  const FR = require('../../../../plugin/scripts/orchestrator/lib/failureRules.js') as any;
  const PF = require('../../../../plugin/scripts/orchestrator/lib/projectFiles.js') as any;
  /* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const put = (root: string, rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };

  it('the catalog folder: .ravenseat/queue/catalog in the folder layout, docs/queue/catalog at the root', () => {
    expect(C.dirIn(project('folder'))).toMatch(/[\\/]\.ravenseat[\\/]queue[\\/]catalog$/);
    expect(C.dirIn(project('root'))).toMatch(/[\\/]docs[\\/]queue[\\/]catalog$/);
  });

  it('failure classes and rules are read from .ravenseat/queue/', () => {
    const root = project('folder');
    put(root, '.ravenseat/queue/failure-classes.json', JSON.stringify({ classes: [{ id: 'own-class', title: 'Own' }] }));
    put(root, '.ravenseat/queue/failure-rules.json', '{ not json');
    expect(FC.classesFor(root).classes.map((c: { id: string }) => c.id)).toContain('own-class');
    expect(FR.rulesFor(root).warnings.join(' ')).toContain('not valid JSON');
  });

  it('the drift check compares the folder copies, and the rules check follows the folder import line', () => {
    const root = project('folder');
    fs.mkdirSync(path.join(root, '.ravenseat', 'queue'), { recursive: true });
    const plugin = path.resolve(ORCH, '..', '..');
    const s = PF.staleFiles(plugin, root);
    expect(s).not.toBeNull();
    expect(s.missing).toContain('.ravenseat/CLAUDE.queue.md');
    expect(s.missing).toContain('.ravenseat/queue/mission-template.md');
    put(root, 'CLAUDE.md', '@.ravenseat/CLAUDE.queue.md\n');
    put(root, '.ravenseat/CLAUDE.queue.md', '# Rules without the orchestrator block\n');
    expect(PF.rulesMissing(root)).toEqual({ importer: 'CLAUDE.md' });
  });

  it("only the import line for configHome's rules file counts, never the other layout's (review L1)", () => {
    // The folder layout imported with the root line loads no file: Claude Code finds no CLAUDE.queue.md at the root.
    const folder = project('folder');
    put(folder, 'CLAUDE.md', '@CLAUDE.queue.md\n');
    put(folder, '.ravenseat/CLAUDE.queue.md', '# Rules without the orchestrator block\n');
    expect(PF.rulesMissing(folder)).toBeNull();
    const atRoot = project('root');
    put(atRoot, 'CLAUDE.md', '@.ravenseat/CLAUDE.queue.md\n');
    put(atRoot, 'CLAUDE.queue.md', '# Rules without the orchestrator block\n');
    expect(PF.rulesMissing(atRoot)).toBeNull();
    put(atRoot, 'CLAUDE.md', '@CLAUDE.queue.md\n');
    expect(PF.rulesMissing(atRoot)).toEqual({ importer: 'CLAUDE.md' });
  });

  it('the store writes the catalog decisions into the folder layout (catalog accept)', () => {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports */
    const ST = require('../../../../plugin/scripts/orchestrator/lib/store/index.js');
    const root = project('folder');
    const st = ST.openStore({ folder: path.join(root, '.ravenseat', 'data'), tree: root });
    expect(st.path('decisions')).toBe(path.join(root, '.ravenseat', 'queue', 'catalog', 'decisions'));
    const atRoot = project('root');
    expect(ST.openStore({ folder: path.join(atRoot, 'data'), tree: atRoot }).path('decisions')).toBe(path.join(atRoot, 'docs', 'queue', 'catalog', 'decisions'));
  });
});

describe('doctor: both layouts WARN and name the winner', () => {
  it('names that the root one wins', { timeout: 300_000 }, () => {
    const root = project('both');
    let out = '';
    try {
      out = nodeIn(root, [path.join(ORCH, 'queue.mjs'), 'doctor', '--json']);
    } catch (e: any) {
      out = String(e.stdout ?? '');
    }
    expect(out).toContain('.ravenseat/queue.config.json both exist; the root one wins');
  });
});

// Review L4: the messages name the docs folder of the layout in use, never a fixed docs/queue/.
describe('messages name the layout in use (review L4)', () => {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
  const MT = require('../../../../plugin/scripts/orchestrator/missionText.js') as any;
  const TEMPLATE = fs.readFileSync(path.resolve(ORCH, '..', '..', 'docs', 'mission-template.md'), 'utf8');

  it.each([
    ['folder', '.ravenseat/queue/mission-template.md'],
    ['root', 'docs/queue/mission-template.md'],
  ] as const)('the mission header names the template of the %s layout', (layout, name) => {
    const head = MT.makeQueueCommon(TEMPLATE, 'C:\scratch', { root: project(layout) }).split('\n').slice(0, 4).join('\n');
    expect(head).toContain(`Made from \`${name}\``);
  });

  it.each([
    ['folder', '.ravenseat/queue/catalog/'],
    ['root', 'docs/queue/catalog/'],
  ] as const)('catalog check with no catalog names the %s layout folder', { timeout: 120_000 }, (layout, name) => {
    const out = nodeIn(project(layout), [path.join(ORCH, 'queue.mjs'), 'catalog', 'check']);
    expect(out).toContain(`No catalog in ${name}`);
  });
});
