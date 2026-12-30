// =============================================================
// secEaseMerge.test.ts: less friction at merge and fill (SEC-EASE-2, owner 17.12, Q-SEC-EASE).
//
// Locks: the merge guard stops only on the stop floor (.claude/, CLAUDE.md, git hooks, .github/workflows/, .npmrc and
// the rest of CORE_PROTECTED) and warns on any other protected path (mergeGuard.stopAll restores the stop); a protected
// path is a soft lock at fill (locks.protectedHard restores the hard lock); only the floor raises a track to D+
// (gates.raisePaths true restores the old raise); the review gate stops only on an open HIGH (review.missingStop and
// reviewItems.stopAll restore the old stops); done does not wait for wiring items unless wiring.stop is true or "stop".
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
const BM = require('../../../../plugin/scripts/orchestrator/lib/batchMerge.js') as any;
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

describe('the batch kind (gateKindFor fed by raiseList + protectedHit) agrees with the solo gate (review gap M1)', () => {
  const gates = { quick: ['npm test'], byClass: { K: ['npm run lint'], 'D+': ['npm test', 'npm run redteam'] } };
  // Checks two library paths against each other: lib/gateClass.js gatesForTask (the solo gate) and lib/batchMerge.js
  // gateKindFor given the `raised` field built from GC.raiseList + GC.protectedHit, the pair cli/merge.mjs batchGateSet
  // uses. batchGateSet itself is not exported (it reads the module CONFIG), so its own wiring is not checked here.
  const batchKind = (files: string[], cfg: { gates: object; protectedPaths?: string[] }) => {
    const hit = GC.protectedHit(files, GC.raiseList(cfg.gates, cfg.protectedPaths).raise);
    return BM.gateKindFor([{ id: 'A', class: 'K', migr_block: null, raised: hit ? `${hit.path} (${hit.entry})` : null }]).cls;
  };

  it('for each file and each raisePaths value, the batch runs the class list the solo gate runs (D+ when it raises)', () => {
    const protectedPaths = MG.withPaths(undefined);
    const files = ['.vscode/tasks.json', '.claude/settings.json', 'queue.config.json', 'src/a.ts', '.github/dependabot.yml'];
    for (const raisePaths of [undefined, true, ['src/']]) {
      const cfg = { gates: { ...gates, ...(raisePaths === undefined ? {} : { raisePaths }) }, protectedPaths };
      for (const f of files) {
        const solo = GC.gatesForTask({ class: 'K' }, [f], cfg).cls;
        expect(batchKind([f], cfg), `${f} raisePaths=${JSON.stringify(raisePaths)}`).toBe(solo);
      }
    }
  });

  it('raiseList: a list wins, true is every protected path, else none (the floor is added by protectedHit)', () => {
    expect(GC.raiseList({ raisePaths: ['x/'] }, ['y/'])).toEqual({ raise: ['x/'], field: 'gates.raisePaths' });
    expect(GC.raiseList({ raisePaths: true }, ['y/'])).toEqual({ raise: ['y/'], field: 'protectedPaths' });
    expect(GC.raiseList({}, ['y/'])).toEqual({ raise: [], field: 'the core floor' });
    expect(GC.raiseList(null, undefined).raise).toEqual([]);
  });
});

describe('wiring.stop: "warn" (the new standard) lets done pass; true or "stop" waits; false or "off" is off', () => {
  it('doneStopOn waits only on true or "stop"', () => {
    expect(WI.doneStopOn({ wiring: { stop: true } })).toBe(true);
    expect(WI.doneStopOn({ wiring: { stop: 'stop' } })).toBe(true);
    expect(WI.doneStopOn({ wiring: { stop: 'warn' } })).toBe(false);
    expect(WI.doneStopOn({ wiring: { stop: false } })).toBe(false);
    expect(WI.doneStopOn({ wiring: { stop: 'off' } })).toBe(false);
    expect(WI.doneStopOn({})).toBe(false);
    expect(WI.doneStopOn({ mode: 'lite' })).toBe(false);
  });

  it('stopOn (merge tracks and applies the items) holds under "warn" and "stop", not under "off"', () => {
    expect(WI.stopOn({ wiring: { stop: 'warn' } })).toBe(true);
    expect(WI.stopOn({ wiring: { stop: 'stop' } })).toBe(true);
    expect(WI.stopOn({ wiring: { stop: 'off' } })).toBe(false);
    expect(WI.stopOn({ wiring: { stop: true } })).toBe(true);
    expect(WI.stopOn({ mode: 'lite' })).toBe(false);
  });

  it('the done warning names the "stop" value that restores the wait', () => {
    const o = { id: 'A', wiring: [{ id: 'W1', file: 'a.ts', text: 'x', status: 'open' }] };
    expect(WI.offLine(o)).toMatch(/^WIRING STOP OFF \(a warning; wiring\.stop "stop" in queue\.config\.json makes done wait\): A /);
  });
});

describe('review gap M1 and L1, tests L1/L2: the stop lists by name', () => {
  it('MERGE_STOP_EXTRA holds the CI and package manager files, and each stops at merge', () => {
    expect([...MG.MERGE_STOP_EXTRA]).toEqual([
      '.github/workflows/', '.github/actions/', '.npmrc', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', 'bunfig.toml',
      '.pre-commit-config.yaml', '.pre-commit-config.yml', 'lefthook.*', '.lefthook.*', 'lefthook-local.*', '.lefthook-local.*',
      '.config/lefthook.*', '.config/lefthook-local.*', '.simple-git-hooks.*', 'simple-git-hooks.*',
      '.lefthook/', '.lefthook-local/', '.huskyrc', '.huskyrc.*', 'husky.config.*', '.overcommit.yml', 'captainhook.json',
    ]);
    for (const p of ['.github/actions/setup/action.yml', '.yarnrc', '.yarnrc.yml', '.pnpmfile.cjs', 'bunfig.toml', 'packages/web/.yarnrc.yml']) {
      expect(MG.inStopFloor(p), p).toBe(true);
      expect(guard([p]).stop, p).toBe(true);
      expect(guard([p], { protectedPaths: [] }).stop, p).toBe(true);
      expect(guard([p], { mode: 'warn' }).stop, p).toBe(true);
    }
  });

  it('every git event hook config form stops at merge (review round 2 M1), also with the project list emptied', () => {
    const forms = [
      '.pre-commit-config.yaml', '.pre-commit-config.yml',
      'lefthook.yml', 'lefthook.yaml', 'lefthook.json', 'lefthook.toml',
      '.lefthook.yml', '.lefthook.yaml', '.lefthook.json', '.lefthook.toml',
      'lefthook-local.yml', 'lefthook-local.yaml', '.lefthook-local.json',
      '.config/lefthook.yml', '.config/lefthook.toml', '.config/lefthook-local.yaml',
      '.simple-git-hooks.js', '.simple-git-hooks.cjs', '.simple-git-hooks.json', 'simple-git-hooks.js', 'simple-git-hooks.json',
      '.githooks/pre-commit', '.husky/pre-push',
      // SEC-EASE-2B (delta review): lefthook script folders, husky v4, overcommit and CaptainHook.
      '.lefthook/pre-commit/lint.sh', '.lefthook-local/pre-push/check.sh',
      '.huskyrc', '.huskyrc.json', '.huskyrc.js', '.huskyrc.yaml', 'husky.config.js', 'husky.config.cjs',
      '.overcommit.yml', 'captainhook.json',
    ];
    for (const p of forms) {
      expect(MG.inStopFloor(p), p).toBe(true);
      expect(guard([p]).stop, p).toBe(true);
      expect(guard([p], { protectedPaths: [] }).stop, p).toBe(true);
      expect(guard([p], { mode: 'warn' }).stop, p).toBe(true);
    }
    // simple-git-hooks set in package.json is a dependency file: it stops while dependencyFiles is "stop".
    expect(guard(['package.json']).stop).toBe(true);
    // A file merely named like a hook tool elsewhere is no hook config.
    expect(MG.inStopFloor('docs/lefthook-guide.md')).toBe(false);
    expect(MG.inStopFloor('docs/husky-notes.md')).toBe(false);
    expect(MG.inStopFloor('src/overcommit.ts')).toBe(false);
  });

  it('a dependency file or an agent file inside a warnOnly test folder still stops', () => {
    // Hard on purpose: npm runs the scripts of a package.json in any folder, and agent tools load AGENTS.md and .mcp.json
    // wherever they sit, so a test folder name gives no safety; warnOnly softens only ordinary protected paths.
    for (const p of ['src/__tests__/package.json', 'src/__tests__/AGENTS.md']) {
      const r = guard([p], { warnOnly: ['**/__tests__/'] });
      expect(r.stop, p).toBe(true);
      expect(r.violations.map((v: { path: string }) => v.path), p).toEqual([p]);
    }
    // An ordinary protected path in the same folder keeps the test folder warning, also under stopAll.
    expect(guard(['plugin/hooks/__tests__/x.test.ts'], { warnOnly: ['**/__tests__/'], stopAll: true }).stop).toBe(false);
  });

  it('AGENT_STEER is the agent instruction list the owner kept in the stop floor (17.12), with the settings of each client added since', () => {
    expect([...MG.AGENT_STEER]).toEqual(['AGENTS.md', '.agents/', '**/.agents/', '.cursor/', '**/.cursor/', '.codex/', 'opencode.json', 'opencode.jsonc', '.opencode/', '.grok/', '.github/copilot-instructions.md', '.mcp.json']);
  });

  it('under mode "warn" an agent file and a dependency file warn as before; the stop floor still stops', () => {
    for (const p of ['AGENTS.md', '.mcp.json', 'package.json']) {
      const r = guard([p], { mode: 'warn' });
      expect(r.stop, p).toBe(false);
      expect(r.guardWarned.map((v: { path: string }) => v.path), p).toEqual([p]);
      // Under the merge's own mode ("stop") they stop.
      expect(guard([p]).stop, p).toBe(true);
    }
    expect(guard(['.claude/settings.json'], { mode: 'warn' }).stop).toBe(true);
  });

  it('a report bound to another sha or round (unbound) stops, even with only a missing line', () => {
    const g = { missing: ['reviewer-security'], high: [], stale: null, noSince: false, sha: 'abc', round: 1 };
    expect(MG.reviewGateSoft({ ...g, unbound: [{ type: 'reviewer-security', bound: { sha: 'def', round: 1 } }] }, {})).toBeNull();
    expect(MG.reviewGateSoft({ ...g, unbound: [] }, {})).toMatch(/^WARNING review:/);
  });
});

// The config-to-caller path (mergeGuard.stopAll in queue.config.json reaching merge-track.mjs) is pinned by a
// merge-track temp-repo test in mergeGuard.test.ts, delivered as a WIRE line with the merge-track.mjs line it needs.
