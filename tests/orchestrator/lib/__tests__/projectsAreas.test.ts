// =============================================================
// projectsAreas.test.ts: project rename and delete, the smoke test's clean-up, one word for areas, and plan modules
// --prune (IN-8, findings #23 to #26 from a test install in a new project).
//
// Why: `project` only changed title and prefix, so the example project could never be renamed or removed; `areas`
// showed the example config's `without-module` area next to the built-in `without-area` group; the config said
// `modules` where the CLI says area; and `plan modules` never offered to remove an area the config no longer lists.
// Runs queue.mjs against a copy in a temporary folder (QUEUE_FOLDER), like queueFocus.test.ts.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as any;
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: 'demo',
  class: 'U',
  feature: 'Demo',
  mission: 'x',
  value: 5,
  content_min: 60,
  status: 'waiting',
  ...extra,
});

let folder: string;
let configFile: string;

function run(args: string[]): { code: number; out: string; error: string } {
  try {
    const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
      env: {
        ...process.env,
        QUEUE_FOLDER: folder,
        QUEUE_GIT: folder,
        QUEUE_CONFIG: configFile,
        QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out, error: '' };
  } catch (e) {
    const x = e as { status: number; stdout: string; stderr: string };
    return { code: x.status, out: x.stdout ?? '', error: x.stderr ?? '' };
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readQueue = (): any => JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readPlans = (): any => JSON.parse(readFileSync(join(folder, 'plans.json'), 'utf8'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const writeQueue = (q: any) => writeFileSync(join(folder, 'queue.json'), JSON.stringify(q, null, 2));
const writeConfig = (c: Record<string, unknown>) => writeFileSync(configFile, JSON.stringify(c, null, 2));

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'queue-in8-'));
  configFile = join(folder, 'queue.config.json');
  writeConfig({ mode: 'full' });
  writeQueue({
    next_migr: 1000,
    projects: {
      example: { title: 'Example', prefixes: ['EX-'], area: 'demo' },
      shop: { title: 'Shop', prefixes: ['SH-'] },
    },
    areas: { demo: { title: 'Demo' } },
    tasks: [
      task('EX-1', { project: 'example' }),
      task('EX-2'),
      task('SH-1', { project: 'shop', status: 'cancelled' }),
    ],
    focus: { from: '2026-12-01T00:00:00.000Z', order: ['project:example', 'feature:example/Demo'], rest: 'fill' },
  });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('project <pid> --rename <new> (#23)', () => {
  it('rewrites the id in the register, the tasks, the focus and the plan entries, and logs it', () => {
    writeFileSync(
      join(folder, 'plans.json'),
      JSON.stringify({ version: 1, entries: [{ id: 'PL-1', title: 'A plan', project: 'example' }], archive: {}, changelog: [] }),
    );
    const r = run(['project', 'example', '--rename', 'webshop']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/Renamed project example to webshop/);
    const q = readQueue();
    expect(Object.keys(q.projects)).toEqual(['webshop', 'shop']);
    expect(q.projects.webshop).toEqual({ title: 'Example', prefixes: ['EX-'], area: 'demo' });
    expect(q.tasks.find((o: { id: string }) => o.id === 'EX-1').project).toBe('webshop');
    // EX-2 belongs to the project through its prefix only, so it needs no change.
    expect(q.tasks.find((o: { id: string }) => o.id === 'EX-2').project).toBeUndefined();
    expect(q.focus.order).toEqual(['project:webshop', 'feature:webshop/Demo']);
    expect(q.changelog.at(-1).action).toBe('project rename');
    expect(readPlans().entries[0].project).toBe('webshop');
    expect(readPlans().changelog.at(-1).action).toBe('project rename');
    // undo takes the queue side back in one step.
    expect(run(['undo']).code).toBe(0);
    const u = readQueue();
    expect(Object.keys(u.projects).sort()).toEqual(['example', 'shop']);
    expect(u.tasks.find((o: { id: string }) => o.id === 'EX-1').project).toBe('example');
    expect(u.focus.order).toEqual(['project:example', 'feature:example/Demo']);
  });

  it('refuses a taken id, an unknown project and a bad id, and changes nothing', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const taken = run(['project', 'example', '--rename', 'shop']);
    expect(taken.code).toBe(1);
    expect(taken.error).toMatch(/shop is taken/);
    expect(run(['project', 'nope', '--rename', 'other']).error).toMatch(/unknown project nope/);
    expect(run(['project', 'example', '--rename', 'Bad Id']).code).toBe(1);
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
  });
});

describe('project <pid> --delete (#23)', () => {
  it('refuses while the project has tasks that are not cancelled, with the count', () => {
    const r = run(['project', 'example', '--delete']);
    expect(r.code).toBe(1);
    expect(r.error).toMatch(/example has 2 task\(s\) that are not cancelled/);
    expect(readQueue().projects.example).toBeDefined();
  });

  it('deletes a project with only cancelled tasks, and projects no longer lists it', () => {
    const r = run(['project', 'shop', '--delete']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/Deleted project shop/);
    expect(readQueue().projects.shop).toBeUndefined();
    // The cancelled task keeps its project field (history), and the overview shows no empty ghost row.
    expect(readQueue().tasks.find((o: { id: string }) => o.id === 'SH-1').project).toBe('shop');
    expect(run(['projects']).out).not.toMatch(/^shop/m);
    expect(run(['undo']).code).toBe(0);
    expect(readQueue().projects.shop).toEqual({ title: 'Shop', prefixes: ['SH-'] });
  });

  it('refuses while the focus or a plan entry names the project', () => {
    const q = readQueue();
    q.tasks = q.tasks.map((o: { status: string }) => ({ ...o, status: 'cancelled' }));
    writeQueue(q);
    expect(run(['project', 'example', '--delete']).error).toMatch(/example is in the focus/);
    q.focus = null;
    writeQueue(q);
    writeFileSync(
      join(folder, 'plans.json'),
      JSON.stringify({ version: 1, entries: [{ id: 'PL-1', title: 'A plan', project: 'example' }], archive: {}, changelog: [] }),
    );
    expect(run(['project', 'example', '--delete']).error).toMatch(/1 plan entr/);
    expect(readQueue().projects.example).toBeDefined();
  });
});

describe('the smoke test cleans up after itself (#23)', () => {
  const ROOT = join(__dirname, '..', '..', '..', '..');
  // COMPACT-SLIM-1 (2dd5f4263): SKILL.md is a short core that has the reader Read reference.md first; the smoke test
  // steps live there now.
  const core = readFileSync(join(ROOT, 'plugin', 'skills', 'setup', 'SKILL.md'), 'utf8');
  const skill = readFileSync(join(ROOT, 'plugin', 'skills', 'setup', 'reference.md'), 'utf8');
  const install = readFileSync(join(ROOT, 'INSTALL.md'), 'utf8');

  it('the full smoke test cancels EX-1 and deletes the example project unless the owner keeps it', () => {
    expect(core).toMatch(/First Read `\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/setup\/reference\.md`/);
    const full = skill.slice(skill.indexOf('ravenseat init --full'));
    expect(full.indexOf('ravenseat set EX-1 cancelled')).toBeGreaterThan(-1);
    expect(full.indexOf('ravenseat project example --delete')).toBeGreaterThan(full.indexOf('ravenseat set EX-1 cancelled'));
    expect(skill).toMatch(/project example --rename/);
    // "machine full" in the smoke test is the load limit working, not a failed setup.
    expect(skill).toMatch(/MACHINE IS FULL.*load limit/s);
  });

  // U1 (P1-3): a single-quoted --json '{...}' breaks in Windows PowerShell and cmd; a file written with Write does not.
  it('the smoke test adds the demo task from a file, not a quoted --json', () => {
    expect(core).not.toMatch(/add --json '/);
    expect(skill).not.toMatch(/add --json '/);
    expect(skill).toMatch(/ravenseat add --file \S+demo-task\.json/);
  });

  it('INSTALL.md names the real rename and the clean-up', () => {
    expect(install).toMatch(/project example --rename/);
    expect(install).toMatch(/project example --delete/);
  });

  it('a project created and deleted again leaves nothing in projects', () => {
    expect(run(['project', 'smoke', '--title', 'Smoke test', '--prefix', 'SMOKE-']).code).toBe(0);
    const q = readQueue();
    q.tasks.push(task('SMOKE-1', { project: 'smoke' }));
    writeQueue(q);
    expect(run(['set', 'SMOKE-1', 'cancelled']).code).toBe(0);
    expect(run(['project', 'smoke', '--delete']).code).toBe(0);
    expect(run(['projects']).out).not.toMatch(/smoke/);
  });
});

describe('one word for areas (#24, #25)', () => {
  it('the old without-module area is the without-area group: one entry in areas', () => {
    const q = readQueue();
    q.areas['without-module'] = { title: 'No area yet', description: 'Projects that do not belong to an area yet' };
    q.projects.shop.area = 'without-module';
    writeQueue(q);
    const out = run(['areas']).out;
    expect(out).not.toMatch(/without-module/);
    expect(out.match(/^without-area/gm)).toHaveLength(1);
    // No data loss: the stored area and the project's link are left as they were.
    expect(readQueue().areas['without-module']).toBeDefined();
    expect(readQueue().projects.shop.area).toBe('without-module');
    expect(L.areaFor({ project: 'shop' }, readQueue())).toBe('without-area');
  });

  it('config: areas is the key, modules is still read as the old name', () => {
    expect(QC.STANDARD.areas.map((m: { oid: string }) => m.oid)).toEqual(['example']);
    const k = QC.resolveOwn(QC.merge(QC.STANDARD, { modules: [{ oid: 'old', title: 'Old' }] }), {
      modules: [{ oid: 'old', title: 'Old' }],
    });
    expect(k.areas).toEqual([{ oid: 'old', title: 'Old' }]);
    const both = QC.resolveOwn(QC.merge(QC.STANDARD, { areas: [{ oid: 'new', title: 'New' }], modules: [] }), {
      areas: [{ oid: 'new', title: 'New' }],
      modules: [],
    });
    expect(both.areas).toEqual([{ oid: 'new', title: 'New' }]);
    const sugg = QC.resolveOwn(QC.merge(QC.STANDARD, { projectModuleSuggestion: { a: 'b' } }), {
      projectModuleSuggestion: { a: 'b' },
    });
    expect(sugg.projectAreaSuggestion).toEqual({ a: 'b' });
  });

  it('the example config uses areas and has no without-module area', () => {
    const ex = JSON.parse(
      readFileSync(join(__dirname, '..', '..', '..', '..', 'plugin', 'queue.config.example.json'), 'utf8'),
    );
    expect(ex.modules).toBeUndefined();
    expect(ex.areas.map((m: { oid: string }) => m.oid)).toEqual(['example']);
    expect(ex.projectAreaSuggestion).toBeDefined();
  });

  it('plan modules (old name) and plan areas never create a without-module area from an old config', () => {
    writeConfig({ mode: 'full', modules: [{ oid: 'billing', title: 'Billing' }, { oid: 'without-module', title: 'No area yet' }] });
    const r = run(['plan', 'modules']);
    expect(r.code, r.error).toBe(0);
    expect(Object.keys(readQueue().areas).sort()).toEqual(['billing', 'demo']);
    expect(run(['plan', 'areas']).out).toMatch(/all areas exist/);
  });

  it('doctor: one INFO row naming the new key when only the old name is used', () => {
    writeConfig({ mode: 'full', modules: [{ oid: 'billing', title: 'Billing' }] });
    const d = run(['doctor', '--json']);
    const rows = JSON.parse(d.out).checks.filter((c: { name: string }) => c.name === 'config');
    expect(rows.find((c: { status: string }) => c.status === 'INFO')?.message).toMatch(/modules \(now areas\)/);
    writeConfig({ mode: 'full', areas: [{ oid: 'billing', title: 'Billing' }] });
    const e = JSON.parse(run(['doctor', '--json']).out).checks.filter((c: { name: string }) => c.name === 'config');
    expect(e.some((c: { status: string }) => c.status === 'INFO')).toBe(false);
  });
});

describe('plan areas --prune (#26)', () => {
  it('lists areas the config no longer has, and --prune deletes only the unused ones', () => {
    writeConfig({ mode: 'full', areas: [{ oid: 'billing', title: 'Billing' }] });
    const q = readQueue();
    q.areas.old = { title: 'Old' };
    writeQueue(q);
    const r = run(['plan', 'areas']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/Not in the config: demo \(used by example\), old/);
    expect(r.out).toMatch(/--prune/);
    expect(Object.keys(readQueue().areas).sort()).toEqual(['billing', 'demo', 'old']);
    const dry = run(['plan', 'areas', '--prune', '--dry']);
    expect(dry.out).toMatch(/Preview \(nothing written\): Deleted areas no longer in the config: old/);
    expect(Object.keys(readQueue().areas).sort()).toEqual(['billing', 'demo', 'old']);
    const p = run(['plan', 'areas', '--prune']);
    expect(p.code, p.error).toBe(0);
    expect(p.out).toMatch(/Deleted areas no longer in the config: old/);
    expect(p.out).toMatch(/Kept \(a project points at it\): demo/);
    expect(Object.keys(readQueue().areas).sort()).toEqual(['billing', 'demo']);
  });

  it('--prune keeps an unused area the focus names, with the reason', () => {
    writeConfig({ mode: 'full', areas: [] });
    const q = readQueue();
    q.areas.old = { title: 'Old' };
    q.focus.order = ['area:old'];
    writeQueue(q);
    const p = run(['plan', 'areas', '--prune']);
    expect(p.code, p.error).toBe(0);
    expect(p.out).toMatch(/Kept old: .*in the focus/);
    expect(readQueue().areas.old).toBeDefined();
  });
});
