// =============================================================
// secEaseMerge.test.ts: less friction at merge and fill (SEC-EASE-2, owner 17.12, Q-SEC-EASE).
//
// Locks: the merge guard stops only on the stop floor (.claude/, CLAUDE.md, git hooks, .github/workflows/, .npmrc and
// the rest of CORE_PROTECTED) and warns on any other protected path (mergeGuard.stopAll restores the stop); a protected
// path is a soft lock at fill (locks.protectedHard restores the hard lock); only the floor raises a track to D+
// (gates.raisePaths true restores the old raise); the review gate stops only on an open HIGH (review.missingStop and
// reviewItems.stopAll restore the old stops); done does not wait for wiring items unless wiring.mode is "stop".
// Unit only: no process is started.
// =============================================================
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
/* eslint-disable @typescript-eslint/no-explicit-any */
const MG = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard.js') as any;
const RC = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js') as any;
const B = require('../../../../plugin/scripts/orchestrator/lib/logic/base.js') as any;
const C = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const GC = require('../../../../plugin/scripts/orchestrator/lib/gateClass.js') as any;
const WI = require('../../../../plugin/scripts/orchestrator/lib/wiringItems.js') as any;
/* eslint-enable @typescript-eslint/no-explicit-any */

const changed = (...paths: string[]) => paths.map((p) => ({ status: 'M', paths: [p] }));
const guard = (paths: string[], extra: object = {}) => MG.assessGuard({ changes: changed(...paths), ownedFiles: ['src/a.ts'], ...extra });

describe('acceptance 1: the stop floor still stops a merge', () => {
  const FLOOR = [
    '.github/workflows/ci.yml',
    '.npmrc',
    'packages/web/.npmrc',
    '.claude/settings.json',
    'CLAUDE.md',
    '.githooks/pre-push',
    '.husky/pre-commit',
    'lefthook.yml',
  ];

  it('each floor path the task does not own is a violation, and the merge stops', () => {
    for (const p of FLOOR) {
      const r = guard([p]);
      expect(r.violations.map((v: { path: string }) => v.path), p).toEqual([p]);
      expect(r.guardWarned, p).toEqual([]);
      expect(r.stop, p).toBe(true);
    }
  });

  it('.github/workflows/ and .npmrc stop even when the project list drops them, and under mode warn', () => {
    for (const p of ['.github/workflows/ci.yml', '.npmrc']) {
      expect(guard([p], { protectedPaths: [] }).stop, p).toBe(true);
      expect(guard([p], { protectedPaths: ['.vscode/'] }).stop, p).toBe(true);
      expect(guard([p], { mode: 'warn' }).stop, p).toBe(true);
    }
    expect(MG.inStopFloor('.github/workflows/release.yml')).toBe(true);
    expect(MG.inStopFloor('.github/dependabot.yml')).toBe(false);
  });

  it("other agent tools' instruction files and .mcp.json stop while the project's list holds them", () => {
    for (const p of ['AGENTS.md', 'packages/web/AGENTS.md', '.cursor/rules/a.mdc', '.codex/config.toml', '.mcp.json']) {
      expect(guard([p]).stop, p).toBe(true);
    }
    // EX-S5: a project that removed AGENTS.md from its list on purpose gets no stop and no warning.
    const r = guard(['AGENTS.md'], { protectedPaths: MG.resolveProtectedPaths({ remove: ['AGENTS.md'] }).list });
    expect(r.stop).toBe(false);
    expect(r.guardWarned).toEqual([]);
  });

  it('an owned floor path passes; --allow-guard still overrides', () => {
    expect(guard(['.npmrc'], { ownedFiles: ['.npmrc'] }).stop).toBe(false);
    const r = guard(['.claude/settings.json'], { allowGuard: true });
    expect(r.stop).toBe(false);
    expect(r.overridden).toBe(true);
  });
});

describe('acceptance 2: another default protected path merges with one warning', () => {
  it('a .vscode, a .github (outside workflows), an eslint-rules and a plugin hook path warn, no stop', () => {
    const paths = ['.vscode/tasks.json', '.github/dependabot.yml', 'eslint-rules/no-x.js', 'plugin/hooks/x.mjs', 'vitest.config.ts'];
    const r = guard(paths);
    expect(r.stop).toBe(false);
    expect(r.violations).toEqual([]);
    expect(r.guardWarned.map((v: { path: string }) => v.path)).toEqual(paths);
    for (const v of r.guardWarned) expect(v.reason).toMatch(/outside the merge stop floor: a warning \(mergeGuard\.stopAll true makes it a stop\)/);
  });

  it('mergeGuard.stopAll true restores the stop on every protected path', () => {
    const r = guard(['.vscode/tasks.json'], { stopAll: true });
    expect(r.stop).toBe(true);
    expect(r.violations.map((v: { path: string }) => v.path)).toEqual(['.vscode/tasks.json']);
  });

  it('a test folder keeps the REVIEW-PILE warning, also under stopAll', () => {
    const r = guard(['plugin/hooks/__tests__/x.test.ts'], { stopAll: true });
    expect(r.stop).toBe(false);
    expect(r.guardWarned.map((v: { path: string }) => v.path)).toEqual(['plugin/hooks/__tests__/x.test.ts']);
  });

  it('a dependency file follows dependencyFiles: "stop" (the default) stops, "warn" warns', () => {
    expect(guard(['package.json']).stop).toBe(true);
    const w = guard(['package.json'], { dependencyFiles: 'warn' });
    expect(w.stop).toBe(false);
    expect(w.warned).toEqual(['package.json']);
  });

  it('the migration rule is unchanged', () => {
    expect(guard(['supabase/migrations/0001_x.sql']).stop).toBe(true);
  });
});

describe('acceptance 3: two tasks on a protected path start in parallel at fill', () => {
  const oldConfig = process.env.QUEUE_CONFIG;
  const made: string[] = [];
  afterAll(() => {
    for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const withConfig = (cfg: object) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sec-ease-cfg-'));
    made.push(dir);
    const file = path.join(dir, 'queue.config.json');
    fs.writeFileSync(file, JSON.stringify(cfg));
    process.env.QUEUE_CONFIG = file;
    C.config({ fresh: true });
    B.resetConfig();
  };
  afterEach(() => {
    if (oldConfig == null) delete process.env.QUEUE_CONFIG;
    else process.env.QUEUE_CONFIG = oldConfig;
    C.config({ fresh: true });
    B.resetConfig();
  });
  const base = { domain: 'dom', class: 'K', value: 5, content_min: 30, depends_on: [], waiting_on: [], mission: 'x' };
  const pair = (file: string) => [
    { ...base, id: 'A', title: 'A', status: 'running', started: '2026-12-17T11:00:00.000Z', branch: 'queue/A', owned_files: [file] },
    { ...base, id: 'B', title: 'B', status: 'waiting', owned_files: [file] },
  ];

  it('an overlap on a protected path is a SOFT LOCK note, not a block, as for an ordinary file', () => {
    withConfig({});
    for (const f of ['.github/dependabot.yml', '.vscode/tasks.json', '.claude/settings.json', 'queue.config.json', 'src/a.ts']) {
      const t = pair(f);
      expect(RC.blockers(t[1], t, []), f).toEqual([]);
      expect(RC.softLockLines(t[1], t), f).toEqual([`SOFT LOCK: ${f} is also owned by A; merge one at a time, the second may need a hand merge`]);
      expect(RC.isHardPath(f), f).toBe(false);
    }
  });

  it('locks.protectedHard true restores the hard lock; CLAUDE.md and README.md stay hard either way', () => {
    withConfig({ locks: { protectedHard: true } });
    const t = pair('.vscode/tasks.json');
    expect(RC.blockers(t[1], t, [])).toEqual(['file .vscode/tasks.json is owned by A']);
    withConfig({});
    for (const f of ['CLAUDE.md', 'README.md']) {
      const h = pair(f);
      expect(RC.blockers(h[1], h, []), f).toEqual([`file ${f} is owned by A`]);
    }
  });
});

describe('acceptance 4: the review stops only on an open HIGH finding', () => {
  const gate = (over: object = {}) => ({ missing: [], high: [], stale: null, noSince: false, sha: 'abc', round: 1, ...over });

  it('a missing FINDINGS report merges with a warning line', () => {
    const w = MG.reviewGateSoft(gate({ missing: ['reviewer-security'] }), {});
    expect(w).toMatch(/^WARNING review: no FINDINGS report after the last receive from reviewer-security; merged on a warning/);
  });

  it('an open HIGH, a stale review or no receive time still stops; review.missingStop true restores the stop', () => {
    expect(MG.reviewGateSoft(gate({ missing: ['a'], high: [{ type: 'b', H: 1 }] }), {})).toBeNull();
    expect(MG.reviewGateSoft(gate({ missing: ['a'], stale: { sha: 'a', tip: 'b' } }), {})).toBeNull();
    expect(MG.reviewGateSoft(gate({ missing: ['a'], noSince: true }), {})).toBeNull();
    expect(MG.reviewGateSoft(gate({ missing: ['a'] }), { review: { missingStop: true } })).toBeNull();
    // A passing gate has nothing to warn about.
    expect(MG.reviewGateSoft(gate(), {})).toBeNull();
    expect(MG.reviewGateSoft(null, {})).toBeNull();
  });

  it('open M, L and unparsed review items merge with a warning; an open H stops; reviewItems.stopAll restores the stop', () => {
    const items = [
      { key: 'R1', severity: 'M', status: 'open' },
      { key: 'R2', severity: 'L', status: 'open' },
      { key: 'R3', invalid: 'no severity', status: 'open' },
      { key: 'R4', severity: 'H', status: 'closed' },
    ];
    const task = { id: 'A', review_items: items };
    expect(MG.reviewItemsSoft(task, {})).toMatch(/^WARNING review items: A has 3 open review item\(s\) with no high finding \(R1, R2, R3\)/);
    expect(MG.reviewItemsSoft({ id: 'A', review_items: [...items, { key: 'R5', severity: 'h', status: 'open' }] }, {})).toBeNull();
    expect(MG.reviewItemsSoft(task, { reviewItems: { stopAll: true } })).toBeNull();
    expect(MG.reviewItemsSoft({ id: 'A', review_items: [] }, {})).toBeNull();
  });
});

describe('a protected path no longer raises a track to D+ (gates.raisePaths)', () => {
  const gates = { quick: ['npm test'], byClass: { K: ['npm run lint'], 'D+': ['npm test', 'npm run redteam'] } };

  it('only the floor raises by default; raisePaths true restores the old raise', () => {
    expect(GC.gatesForTask({ class: 'K' }, ['.vscode/tasks.json'], { gates }).cls).toBe('K');
    expect(GC.gatesForTask({ class: 'K' }, ['.claude/settings.json'], { gates }).cls).toBe('D+');
    expect(GC.gatesForTask({ class: 'K' }, ['.vscode/tasks.json'], { gates: { ...gates, raisePaths: true } }).cls).toBe('D+');
  });
});

describe('wiring: done passes with open items unless wiring.mode is "stop"', () => {
  it('doneStopOn needs stopOn and wiring.mode stop', () => {
    expect(WI.doneStopOn({ wiring: { stop: true } })).toBe(false);
    expect(WI.doneStopOn({ wiring: { stop: true, mode: 'stop' } })).toBe(true);
    expect(WI.doneStopOn({ wiring: { stop: false, mode: 'stop' } })).toBe(false);
    expect(WI.doneStopOn({ mode: 'lite', wiring: { mode: 'stop' } })).toBe(false);
    // stopOn itself is unchanged: merge still tracks and applies the items.
    expect(WI.stopOn({ wiring: { stop: true } })).toBe(true);
  });
});
