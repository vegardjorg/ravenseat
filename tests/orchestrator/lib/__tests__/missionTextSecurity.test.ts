// =============================================================
// missionTextSecurity.test.ts: guard tasks get the security blocks and a "must never" warning (PROC-GUARD-1). Pure
// logic, no process.
//
// Locks: (1) a class K task that owns a raise-path file (approvalAsk.js) gets the security flag, so its mission has the
// threat model block, the fail-closed parser lines and security self-check item 8; a K task without such a file does
// not; (2) mustNeverWarning warns (a string, never a throw) for a guard or lock/claim/park task whose criteria say
// nothing about what must never happen, and is quiet once a criterion or an `invariant` field does.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type Flags = { fix?: boolean; gate?: boolean; evidence?: boolean; security?: boolean };
type Cfg = { gates?: object | null; protectedPaths?: string[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js') as {
  makeQueueCommon: (template: string, scratch: string, k?: object) => string;
  filterClass: (text: string, cls: string | null, flags?: Flags | null) => string;
  missionFlags: (o: { task?: object | null; body?: string; cls?: string | null } & Cfg) => Required<Flags>;
  guardFileHit: (task: object | null, cfg?: Cfg) => string | null;
  mustNeverWarning: (task: object | null, cfg?: Cfg) => string | null;
};

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const TEMPLATE = fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
const COMMON = MT.makeQueueCommon(TEMPLATE, 'C:\\scratch', { projectName: 'Example', baseBranch: 'main', gates: { quick: ['npm run lint'] } });
const O = 'plugin/scripts/orchestrator';
// A raise list like this repo's (gates.raisePaths): guards and approval, not all of the orchestrator.
const CFG: Cfg = { gates: { raisePaths: [`${O}/hook-*.mjs`, `${O}/lib/*guard*.js`, `${O}/lib/approvalAsk.js`, `${O}/lib/gateEvidence.js`] } };
const GUARD_TASK = { id: 'G-1', class: 'K', labels: [], owned_files: [`${O}/lib/approvalAsk.js`, `${O}/lib/__tests__/approvalAsk.test.ts`] };
const PLAIN_TASK = { id: 'P-1', class: 'K', labels: [], owned_files: [`${O}/lib/viewText.js`] };

describe('the security flag follows the owned guard files (PROC-GUARD-1, proposal 1)', () => {
  it('a K task owning approvalAsk.js gets the threat model block and security self-check item 8', () => {
    const flags = MT.missionFlags({ task: GUARD_TASK, cls: 'K', ...CFG });
    expect(flags.security).toBe(true);
    const text = MT.filterClass(COMMON, 'K', flags);
    expect(text).toContain('**Threat model (D+ and security):**');
    expect(text).toContain('A parser or guard fails closed on what it cannot read');
    expect(text.replace(/\s+/g, ' ')).toContain("parses with the consumer's own function");
    expect(text).toMatch(/^8\. Self-check: run the `reviewer-security` checklist on your diff, probe each bypass's siblings/m);
  });

  it('a K task with no raise-path file gets neither block', () => {
    const flags = MT.missionFlags({ task: PLAIN_TASK, cls: 'K', ...CFG });
    expect(flags.security).toBe(false);
    const text = MT.filterClass(COMMON, 'K', flags);
    expect(text).not.toContain('Threat model');
    expect(text).not.toMatch(/^8\. Self-check/m);
  });

  it('the hit uses the gate class rule: raisePaths when a list, protectedPaths when raisePaths is true, the floor always', () => {
    expect(MT.guardFileHit(GUARD_TASK, CFG)).toBe(`${O}/lib/approvalAsk.js`);
    expect(MT.guardFileHit({ owned_files: [`${O}/hook-write-guard.mjs`] }, CFG)).toBe(`${O}/hook-write-guard.mjs`);
    expect(MT.guardFileHit(PLAIN_TASK, CFG)).toBe(null);
    // SEC-EASE-2 (owner 17.12): no raisePaths list means only the floor raises, so protectedPaths alone does not;
    // gates.raisePaths true restores the old raise on every protected path. The floor (queue.config.json) always counts.
    expect(MT.guardFileHit(PLAIN_TASK, { protectedPaths: [`${O}/lib/`] })).toBe(null);
    expect(MT.guardFileHit(PLAIN_TASK, { gates: { raisePaths: true }, protectedPaths: [`${O}/lib/`] })).toBe(`${O}/lib/viewText.js`);
    expect(MT.guardFileHit({ owned_files: ['queue.config.json'] }, { protectedPaths: [] })).toBe('queue.config.json');
    // MTS-RED-1 review (tests L1): raisePaths true with protectedPaths unset reads the default protected paths
    // (lib/mergeGuard.js withPaths(undefined), queueConfig STANDARD.protectedPaths), as the gate class does.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const std: string[] = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.protectedPaths;
    const dir = std.find((p) => p.endsWith('/') && !p.includes('*'));
    expect(dir, 'a plain folder in the default protected paths').toBeTruthy();
    const inDefault = `${dir}ks-s48-probe.txt`;
    expect(MT.guardFileHit({ owned_files: [inDefault] }, { gates: { raisePaths: true } })).toBe(inDefault);
    expect(MT.guardFileHit({ owned_files: [inDefault] }, { gates: { raisePaths: true }, protectedPaths: [] })).toBe(MT.guardFileHit({ owned_files: [inDefault] }, {}));
    // no config at all: only the floor, which does not cover the plugin's orchestrator folder (same as the gate class)
    expect(MT.guardFileHit(GUARD_TASK)).toBe(null);
    expect(MT.guardFileHit({ owned_files: ['scripts/orchestrator/merge.mjs'] })).toBe('scripts/orchestrator/merge.mjs');
    expect(MT.guardFileHit({ owned_files: [] }, CFG)).toBe(null);
    expect(MT.guardFileHit(null, CFG)).toBe(null);
  });

  it('a D task with a guard file gets its self-review 1-7 and item 8 once; a D task with a migration ends at 7', () => {
    const text = MT.filterClass(COMMON, 'D', MT.missionFlags({ task: GUARD_TASK, cls: 'D', ...CFG }));
    expect(text).toContain('**Self-review (D and D+):**');
    expect(text.match(/^8\. /gm)).toHaveLength(1);
    const plain = MT.filterClass(COMMON, 'D', MT.missionFlags({ task: { ...PLAIN_TASK, migr_tens: 1 }, cls: 'D', ...CFG }));
    expect(plain).toMatch(/^7\. Are internal helper functions closed/m);
    expect(plain).not.toMatch(/^8\. /m);
  });
});

describe('add warns when a guard task has no "must never" criterion (PROC-GUARD-1, proposal 2)', () => {
  it('a guard task without one gets one WARNING line naming why; it never throws', () => {
    const w = MT.mustNeverWarning({ ...GUARD_TASK, acceptance: ['The approval ask shows the task id'] }, CFG);
    expect(w).toMatch(/^WARNING: G-1: a guard task \(owns plugin\/scripts\/orchestrator\/lib\/approvalAsk\.js\) has no acceptance criterion/);
    expect(w).toContain('Added anyway');
    expect(MT.mustNeverWarning({ ...GUARD_TASK, acceptance: undefined }, CFG)).toMatch(/^WARNING: G-1/);
  });

  it('is quiet once a criterion says never, must not or fails closed, or an invariant field is set', () => {
    for (const c of ['A command it cannot read fails closed', 'An agent must not approve its own grant', 'Never asks twice', 'fail closed on parse errors'])
      expect(MT.mustNeverWarning({ ...GUARD_TASK, acceptance: ['shows the id', c] }, CFG), c).toBe(null);
    expect(MT.mustNeverWarning({ ...GUARD_TASK, invariant: 'no grant without the owner mark' }, CFG)).toBe(null);
    expect(MT.mustNeverWarning({ ...GUARD_TASK, invariant: '  ' }, CFG)).toMatch(/^WARNING/);
  });

  it('class D+, the security label and an owned lock, claim or park module count as guard tasks; others do not', () => {
    expect(MT.mustNeverWarning({ id: 'D-1', class: 'D+', owned_files: ['src/a.js'] }, CFG)).toContain('(class D+)');
    expect(MT.mustNeverWarning({ id: 'S-1', class: 'K', labels: ['security'] }, CFG)).toContain('(label security)');
    expect(MT.mustNeverWarning({ id: 'L-1', class: 'K', owned_files: ['src/lib/claimStore.js'] }, CFG)).toContain('(owns src/lib/claimStore.js)');
    expect(MT.mustNeverWarning({ id: 'L-2', class: 'K', owned_files: ['src/parkedList.ts'] }, CFG)).toContain('owns src/parkedList.ts');
    expect(MT.mustNeverWarning(PLAIN_TASK, CFG)).toBe(null);
    expect(MT.mustNeverWarning({ id: 'L-3', class: 'K', owned_files: ['docs/locking.md'] }, CFG)).toBe(null);
    expect(MT.mustNeverWarning(null, CFG)).toBe(null);
  });
});
