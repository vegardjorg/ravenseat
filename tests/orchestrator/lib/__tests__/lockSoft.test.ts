// =============================================================
// lockSoft.test.ts: the soft lock (LOCK-SOFT-1, owner 15.12, logic/conflicts.js and logic/select.js).
//
// Why: tasks merge one at a time and the second merge syncs the base first, so two tasks that own the same ordinary
// file can run at once. A hard claim made the whole second task wait for a conflict that happened in about 3 of 92
// merges. With locks.mode "soft" such an overlap is a SOFT LOCK note; a hard lock (the old block) stays for migrations,
// protected paths (with CLAUDE*.md and README.md), hotspots and the locks.hard list (ratchet, budget, dependency and
// generated files). locks.mode "hard" blocks as before; a config without the key is soft (LOCK-SOFT-2, the code default).
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const RC = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js');
const SEL = require('../../../../plugin/scripts/orchestrator/lib/logic/select.js');
const B = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js');
const C = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');

const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const base = { domain: 'dom', class: 'K', value: 5, content_min: 30, depends_on: [], waiting_on: [], mission: 'x' };
const task = (id: string, over: Record<string, unknown> = {}) => ({ ...base, id, title: id, status: 'waiting', owned_files: [`${id}.txt`], ...over });
const running = (id: string, over: Record<string, unknown> = {}) =>
  task(id, { status: 'running', started: '2026-12-15T11:00:00.000Z', branch: `queue/${id}`, ...over });
const queueOf = (tasks: object[], limits: object = {}) => ({ created: '2026-01-01T00:00:00.000Z', limits, resolved: [], tasks });
const ids = (rows: { id: string }[]) => rows.map((x) => x.id);

const oldConfig = process.env.QUEUE_CONFIG;
const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
function withConfig(cfg: object) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-soft-cfg-'));
  made.push(dir);
  const file = path.join(dir, 'queue.config.json');
  fs.writeFileSync(file, JSON.stringify(cfg));
  process.env.QUEUE_CONFIG = file;
  C.config({ fresh: true });
  B.resetConfig();
}
afterEach(() => {
  if (oldConfig == null) delete process.env.QUEUE_CONFIG;
  else process.env.QUEUE_CONFIG = oldConfig;
  C.config({ fresh: true });
  B.resetConfig();
});

/** Two tasks on the same file: A running, B waiting. */
const pair = (file: string, over: Record<string, unknown> = {}) => [running('A', { owned_files: [file] }), task('B', { owned_files: [file], ...over })];

describe('locks.mode soft: an overlap on an ordinary file is a note, not a block', () => {
  it('two tasks owning the same .js file both start, with one SOFT LOCK line', () => {
    withConfig({ locks: { mode: 'soft' } });
    const t = pair('src/lib/a.js');
    expect(RC.blockers(t[1], t, [])).toEqual([]);
    expect(RC.conflictPart(t[1], t[0])).toBeNull();
    expect(RC.softLockLines(t[1], t)).toEqual([
      'SOFT LOCK: src/lib/a.js is also owned by A; merge one at a time, the second may need a hand merge',
    ]);
    expect(ids(SEL.selectNext(queueOf(t), NOW))).toEqual(['B']);
  });

  it('the same for a docs file, and for a file under a folder claim', () => {
    withConfig({ locks: { mode: 'soft' } });
    const md = pair('docs/x.md');
    expect(RC.blockers(md[1], md, [])).toEqual([]);
    const folder = [running('A', { owned_files: ['docs/'] }), task('B', { owned_files: ['docs/x.md'] })];
    expect(RC.blockers(folder[1], folder, [])).toEqual([]);
    expect(RC.softLockLines(folder[1], folder)).toHaveLength(1);
  });

  it('two folder claims stay hard (a folder can hold anything)', () => {
    withConfig({ locks: { mode: 'soft' } });
    const t = [running('A', { owned_files: ['src/'] }), task('B', { owned_files: ['src/'] })];
    expect(RC.blockers(t[1], t, [])).toHaveLength(1);
  });

  it('two waiting tasks on one .js file may start in the same round', () => {
    withConfig({ locks: { mode: 'soft' } });
    const q = queueOf([task('A', { owned_files: ['src/a.js'], value: 9 }), task('B', { owned_files: ['src/a.js'], value: 8 })]);
    expect(ids(SEL.selectNext(q, NOW)).sort()).toEqual(['A', 'B']);
  });

  it('fill prefers a startable task without an overlap over one with a soft lock', () => {
    withConfig({ locks: { mode: 'soft' } });
    const q = queueOf(
      [running('A', { owned_files: ['src/a.js'] }), task('B', { owned_files: ['src/a.js'], value: 9 }), task('C', { owned_files: ['src/c.js'], value: 1 })],
      { maxConcurrent: 2 },
    );
    expect(ids(SEL.selectNext(q, NOW))).toEqual(['C']);
    // With room for both, the overlapping one still starts after the free one.
    const roomy = queueOf(q.tasks, { maxConcurrent: 3 });
    expect(ids(SEL.selectNext(roomy, NOW))).toEqual(['C', 'B']);
  });

  it('softConflictFiles keeps only the soft files a merge stopped on', () => {
    withConfig({ locks: { mode: 'soft' }, migrations: { folder: 'db/migrations' } });
    expect(RC.softConflictFiles(['src/a.js', 'CLAUDE.md', 'db/migrations/3600_x.sql', 'package.json', 'docs/x.md'])).toEqual([
      'src/a.js',
      'docs/x.md',
    ]);
  });
});

describe('hard locks still block in soft mode', () => {
  const blocked = (file: string, cfg: object = {}) => {
    withConfig({ locks: { mode: 'soft' }, ...cfg });
    const t = pair(file);
    const h = RC.blockers(t[1], t, []);
    expect(RC.softLockLines(t[1], t)).toEqual([]);
    return h;
  };

  it('a migration file (the usual folders and migrations.folder)', () => {
    expect(blocked('supabase/migrations/20261215_x.sql')).toEqual(['file supabase/migrations/20261215_x.sql is owned by A']);
    expect(blocked('db/sql/0001.sql', { migrations: { folder: 'db/sql' } })).toHaveLength(1);
  });

  it('CLAUDE.md, CLAUDE.queue.md and README.md; the merge guard list only with locks.protectedHard (SEC-EASE-2)', () => {
    expect(blocked('CLAUDE.md')).toHaveLength(1);
    expect(blocked('CLAUDE.queue.md')).toHaveLength(1);
    expect(blocked('README.md')).toHaveLength(1);
    expect(blocked('plugin/README.md')).toHaveLength(1);
    // Test changes (SEC-EASE-2): a protected path is a soft lock by default; locks.protectedHard true makes it hard again.
    const hard = { locks: { mode: 'soft', protectedHard: true } };
    expect(blocked('queue.config.json', hard)).toHaveLength(1);
    expect(blocked('.claude/settings.json', hard)).toHaveLength(1);
  });

  it('a hotspot', () => {
    expect(blocked('src/nav/menu.ts', { hotspots: ['src/nav/menu.ts'] })).toHaveLength(1);
  });

  it('the default locks.hard list: ratchet, budget, dependency and generated files', () => {
    expect(blocked('tests/guards/wallClockBound.test.mjs')).toHaveLength(1);
    expect(blocked('tests/orchestrator/lib/__tests__/settingsRegistry.test.ts')).toHaveLength(1);
    expect(blocked('tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json')).toHaveLength(1);
    expect(blocked('package.json')).toHaveLength(1);
    expect(blocked('package-lock.json')).toHaveLength(1);
    expect(blocked('tests/x/__snapshots__/a.test.ts.snap')).toHaveLength(1);
    expect(blocked('src/api/types.generated.ts')).toHaveLength(1);
  });

  // LANG-LOCKS-1: the lock files of the other languages (lib/lockfiles.js LOCKS), in the root and in a subfolder.
  const LANG = ['Cargo.lock', 'go.sum', 'poetry.lock', 'uv.lock', 'pdm.lock', 'Pipfile.lock', 'Gemfile.lock', 'composer.lock', 'bun.lock', 'bun.lockb'];

  it('LANG-LOCKS-1: a lock file of another language blocks with no locks key, in the root, a subfolder and another letter case', () => {
    withConfig({});
    for (const name of LANG) {
      for (const f of [name, `services/api/${name}`, name.toUpperCase()]) {
        const t = pair(f);
        expect(RC.blockers(t[1], t, []), f).toEqual([`file ${f} is owned by A`]);
        expect(RC.softLockLines(t[1], t), f).toEqual([]);
      }
    }
  });

  it('LANG-LOCKS-1: manifests stay soft, and a locks.hard list of the project replaces the language lock files too', () => {
    withConfig({});
    for (const f of ['pyproject.toml', 'Cargo.toml', 'go.mod', 'Gemfile', 'composer.json', 'requirements.txt']) expect(RC.isHardPath(f), f).toBe(false);
    withConfig({ locks: { hard: ['src/budget.js'] } });
    for (const f of LANG) {
      const t = pair(f);
      expect(RC.blockers(t[1], t, []), f).toEqual([]);
    }
    expect(RC.isHardPath('src/budget.js')).toBe(true);
  });

  it('LANG-LOCKS-1: every entry that was a hard lock before still is one', () => {
    const before = [
      'tests/guards/*.test.mjs', 'tests/guards/*.baseline.json', '**/settingsRegistry.test.ts', '**/e2eFiles.baseline.json',
      'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
      '**/__snapshots__/', '**/*.snap', '**/generated/', '**/*.generated.*', '**/*.min.js',
    ];
    expect(RC.DEFAULT_HARD_LOCKS).toEqual(expect.arrayContaining(before));
  });

  it('a locks.hard list from the config replaces the default', () => {
    expect(blocked('src/budget.js', { locks: { mode: 'soft', hard: ['src/budget.js'] } })).toHaveLength(1);
    withConfig({ locks: { mode: 'soft', hard: ['src/budget.js'] } });
    const t = pair('src/api/types.generated.ts');
    expect(RC.blockers(t[1], t, [])).toEqual([]);
  });

  it('a path is judged once per config: the schedule asks about the same few files thousands of times', () => {
    let reads = 0;
    const counted = (hotspots: string[]) => ({
      get hotspots() {
        reads += 1;
        return hotspots;
      },
    });
    const c = counted(['src/nav.ts']);
    for (let i = 0; i < 50; i += 1) {
      expect(RC.isHardPath('src/nav.ts', c)).toBe(true);
      expect(RC.isHardPath('src/a.ts', c)).toBe(false);
    }
    // hotspotsOf reads the list twice for each path it judges.
    expect(reads).toBe(4);
    expect(RC.isHardPath('src/nav.ts', counted([]))).toBe(false);
  });

  it('owner_db objects and shared patches are never soft', () => {
    withConfig({ locks: { mode: 'soft' } });
    const db = [running('A', { owned_files: [], owner_db: ['public.users'] }), task('B', { owned_files: [], owner_db: ['users'] })];
    expect(RC.blockers(db[1], db, [])).toHaveLength(1);
    const sp = [running('A', { owned_files: ['src/a.js'] }), task('B', { owned_files: [], shared_patch: ['src/a.js'] })];
    expect(RC.blockers(sp[1], sp, [])).toHaveLength(1);
  });
});

describe('locks.mode hard: every overlap blocks as before', () => {
  it('a .js and a .md overlap block, and no SOFT LOCK line', () => {
    withConfig({ locks: { mode: 'hard' } });
    for (const f of ['src/a.js', 'docs/x.md']) {
      const t = pair(f);
      expect(RC.blockers(t[1], t, [])).toEqual([`file ${f} is owned by A`]);
      expect(RC.softLockLines(t[1], t)).toEqual([]);
    }
    expect(RC.softConflictFiles(['src/a.js'])).toEqual([]);
  });

  it('only the value "hard" gives hard; another value is soft', () => {
    expect(RC.locksMode({ locks: { mode: 'hard' } })).toBe('hard');
    expect(RC.locksMode({ locks: { mode: 'soft' } })).toBe('soft');
    expect(RC.locksMode({ locks: { mode: 'HARD' } })).toBe('soft');
    expect(RC.locksMode({ locks: {} })).toBe('soft');
  });
});

// LOCK-SOFT-3 (16.12): protection decides who approves a MERGE (the merge guard), not who may work at once. Program
// source under a protected code FOLDER entry (the floor's scripts/orchestrator/, plugin/scripts/orchestrator/, a project
// folder) is soft; named files, globs, dot folders and the hook, agent, skill and rule folders stay hard.
describe('LOCK-SOFT-3: source in a protected code folder is soft, instructions, hooks and config stay hard', () => {
  const APPROVAL = 'plugin/scripts/orchestrator/lib/approvalAsk.js';
  // Test changes (SEC-EASE-2): protected paths are soft by default now; this rule holds under locks.protectedHard true.
  const lockOf = (file: string, cfg: object = {}) => {
    withConfig({ locks: { mode: 'soft', protectedHard: true }, ...cfg });
    const t = pair(file);
    return { blockers: RC.blockers(t[1], t, []), soft: RC.softLockLines(t[1], t) };
  };

  it('acceptance 1: an overlap on plugin/scripts/orchestrator/lib/approvalAsk.js in soft mode is a SOFT LOCK, not a block', () => {
    const r = lockOf(APPROVAL);
    expect(r.blockers).toEqual([]);
    expect(r.soft).toEqual([`SOFT LOCK: ${APPROVAL} is also owned by A; merge one at a time, the second may need a hand merge`]);
    expect(RC.isHardPath(APPROVAL)).toBe(false);
    expect(RC.softConflictFiles([APPROVAL, 'CLAUDE.md'])).toEqual([APPROVAL]);
    // The same for the floor entry scripts/orchestrator/ (an installed project) and a .mjs or .ts file there.
    expect(lockOf('scripts/orchestrator/cli/run.mjs').blockers).toEqual([]);
    expect(lockOf('plugin/scripts/orchestrator/lib/x.ts').blockers).toEqual([]);
  });

  it('acceptance 2: .claude/settings.json, .githooks/pre-commit and CLAUDE.md stay a hard lock', () => {
    for (const f of ['.claude/settings.json', '.githooks/pre-commit', 'CLAUDE.md']) {
      const r = lockOf(f);
      expect(r.blockers).toEqual([`file ${f} is owned by A`]);
      expect(r.soft).toEqual([]);
    }
  });

  it('a non-source file in the code folder, a dot folder and a hook or skill folder stay hard', () => {
    for (const f of [
      'plugin/scripts/orchestrator/hooks.json',
      'plugin/scripts/orchestrator/lib/rules.md',
      '.claude/hooks/guard.mjs',
      '.github/workflows/ci.js',
      'plugin/hooks/hook-x.mjs',
      // cicd-RV49: a hook script in the code folder stays hard too.
      'plugin/scripts/orchestrator/hook-owner-first.mjs',
      'scripts/orchestrator/hook-push-guard.mjs',
      'plugin/skills/queue/run.js',
      'eslint-rules/no-x.js',
    ]) {
      expect(lockOf(f).blockers).toHaveLength(1);
    }
  });

  it('a project protectedPaths folder: its source is soft, a named file or a glob entry stays hard', () => {
    const cfg = { protectedPaths: ['infra/', 'src/auth/session.ts', 'src/pay/*.ts'], locks: { mode: 'soft', protectedHard: true } };
    expect(lockOf('infra/deploy.ts', cfg).blockers).toEqual([]);
    expect(lockOf('infra/deploy.yml', cfg).blockers).toHaveLength(1);
    expect(lockOf('src/auth/session.ts', cfg).blockers).toHaveLength(1);
    expect(lockOf('src/pay/charge.ts', cfg).blockers).toHaveLength(1);
  });

  it('acceptance 3: a locks.hard entry under the code folder stays hard', () => {
    expect(lockOf(APPROVAL, { locks: { mode: 'soft', hard: [APPROVAL] } }).blockers).toEqual([`file ${APPROVAL} is owned by A`]);
    expect(lockOf(APPROVAL, { locks: { mode: 'soft', hard: ['plugin/scripts/orchestrator/lib/'] } }).blockers).toHaveLength(1);
    // Another file in the same folder is still soft with that list.
    expect(lockOf('plugin/scripts/orchestrator/lib/x.js', { locks: { mode: 'soft', hard: [APPROVAL] } }).blockers).toEqual([]);
  });

  it('acceptance 4: locks.mode hard makes every overlap block, also on the code folder', () => {
    withConfig({ locks: { mode: 'hard' } });
    for (const f of [APPROVAL, 'src/a.js', '.claude/settings.json']) {
      const t = pair(f);
      expect(RC.blockers(t[1], t, [])).toEqual([`file ${f} is owned by A`]);
      expect(RC.softLockLines(t[1], t)).toEqual([]);
    }
  });
});

describe('the code default is soft (LOCK-SOFT-2, owner 15.12)', () => {
  it('a config without locks is soft: an overlap on a .js file is a SOFT LOCK note, not a block', () => {
    withConfig({});
    expect(RC.locksMode()).toBe('soft');
    expect(RC.locksMode(null)).toBe('soft');
    const t = pair('src/a.js');
    expect(RC.blockers(t[1], t, [])).toEqual([]);
    expect(RC.softLockLines(t[1], t)).toHaveLength(1);
  });

  it('a config without locks still blocks a hard path (package.json, a migration)', () => {
    withConfig({});
    for (const f of ['package.json', 'supabase/migrations/20261216_x.sql']) {
      const t = pair(f);
      expect(RC.blockers(t[1], t, [])).toHaveLength(1);
    }
  });
});
