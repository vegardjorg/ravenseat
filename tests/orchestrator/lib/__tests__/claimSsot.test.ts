// =============================================================
// claimSsot.test.ts: one source of truth for the files a task holds (CLAIM-SSOT-1, lib/logic/conflicts.js
// effectiveClaims, resumeClaimRefusal). Owner 15.12: fill let track B start on a file task A had released (parked, an
// idle merged partial, or shrunk to its branch diff by LOCK-SHRINK-1), and then add-files, auto-grant, the write guard
// and receive still called A its owner. Also: a merged task whose branch is gone held its whole list again, and two
// resumes could both pass the claim check.
// Red first: before the fix each "B may" case below refused or warned, the merged-and-gone case held the full list,
// and the continued-round resume passed.
// Pure logic only: the branch diff and merged-in-base readers are replaced, so no git and no process starts.
// =============================================================
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;
const G = require('../../../../plugin/scripts/orchestrator/lib/mergeGuard') as any;
const OFA = require('../../../../plugin/scripts/orchestrator/lib/ownedFilesAdd') as any;
const GD = require('../../../../plugin/scripts/orchestrator/lib/grantDecision') as any;
const WW = require('../../../../plugin/scripts/orchestrator/lib/writeWarn') as any;
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems') as any;
const SC = require('../../../../plugin/scripts/orchestrator/lib/startChecks') as any;

const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3_600_000;

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `d-${id}`,
  class: 'K',
  status: 'running',
  mission: `Mission for ${id}.`,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.js`],
  project: 'app',
  ...extra,
});

// A delivered review task whose agent has ended (no live attempt).
const review = (id: string, owned: string[], extra: Record<string, unknown> = {}) =>
  task(id, {
    status: 'review',
    branch: `queue/${id}`,
    owned_files: owned,
    delivered: iso(NOW - 3 * HOUR),
    attempts: [{ id: 'a1', state: 'ended', reserved: iso(NOW - 4 * HOUR), outcome: 'delivered' }],
    ...extra,
  });

const SHARED = 'src/shared.js';
const A_OWNS = [SHARED, 'src/a1.js', 'src/a2.js'];

/** Task A in the three released or shrunk shapes; the reader gives A's branch diff ['src/a1.js'] when shrunk. */
const releasedShapes: [string, () => any][] = [
  ['parked (PARK-RELEASE-1)', () => review('A', A_OWNS, { parked: { at: iso(NOW - HOUR), to: iso(NOW + 5 * HOUR) } })],
  [
    'an idle merged partial (PARTIAL-RELEASE-1)',
    () => review('A', A_OWNS, { delivered_partial: true, merge_commit: 'abc1234', t_merge: iso(NOW - HOUR) }),
  ],
  ['shrunk to its branch diff (LOCK-SHRINK-1)', () => review('A', A_OWNS)],
];

const diffReader = (diffs: Record<string, any>) => (branch: string) => diffs[branch] ?? null;

afterEach(() => {
  C.setClaimDiffReader(null);
  C.setMergedReader?.(null);
});

describe('a released or shrunk task is no owner anywhere (CLAIM-SSOT-1, acceptance 1)', () => {
  it.each(releasedShapes)('A %s: add-files grants B the file', (_name, makeA) => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] } }));
    const a = makeA();
    const b = task('B');
    const plan = OFA.addFilesPlan(b, [SHARED], { tasks: [a, b], protectedPaths: [] });
    expect(plan.refused).toEqual([]);
    expect(plan.add).toEqual([SHARED]);
    expect(GD.grantDecision(b, SHARED, { tasks: [a, b], protectedPaths: [] }).rule).not.toBe('other-task');
  });

  it.each(releasedShapes)('A %s: the write guard gives B no foreign warning', (_name, makeA) => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] } }));
    const a = makeA();
    const b = task('B', { owned_files: ['lib/B.js', SHARED] });
    const w = WW.assessTrackWrite({ rel: SHARED, task: b, before: 'x\n', after: 'y\n', protectedPaths: [], tasks: [a, b] });
    expect(w.filter((x: any) => x.kind === 'foreign')).toEqual([]);
  });

  it.each(releasedShapes)('A %s: receive (foreignOwners, no changedOf) does not flag it', (_name, makeA) => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] } }));
    const a = makeA();
    const b = task('B');
    expect(G.foreignOwners([SHARED], b, [a, b])).toEqual([]);
    expect(OFA.missingProtected(b, [SHARED], { tasks: [a, b], protectedPaths: ['src/'] })).toEqual([SHARED]);
    expect(RI.ownedPlan({ id: 'B', owned_files: [] }, [{ file: SHARED }], [a, b]).foreign).toEqual([]);
  });

  it('a shrunk A still owns the file its branch changes (refuse, warn, flag)', () => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] } }));
    const a = review('A', A_OWNS);
    const b = task('B');
    expect(OFA.addFilesPlan(b, ['src/a1.js'], { tasks: [a, b], protectedPaths: [] }).refused[0]?.reason).toMatch(/owned by the active task A/);
    expect(G.foreignOwners(['src/a1.js'], b, [a, b])).toEqual([{ path: 'src/a1.js', owner: 'A' }]);
  });

  it('a running A holds its full list, and its shared_patch keeps its rule for a grant', () => {
    const a = task('A', { owned_files: A_OWNS, shared_patch: ['src/patch.js'] });
    const b = task('B');
    expect(C.effectiveClaims(a)).toEqual(A_OWNS);
    expect(G.foreignOwners([SHARED], b, [a, b])).toEqual([{ path: SHARED, owner: 'A' }]);
    expect(GD.grantDecision(b, 'src/patch.js', { tasks: [a, b], protectedPaths: [] }).rule).toBe('other-task');
  });

  it('effectiveClaims: released [], not active [], idle review its diff', () => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] } }));
    for (const [, makeA] of releasedShapes.slice(0, 2)) expect(C.effectiveClaims(makeA())).toEqual([]);
    expect(C.effectiveClaims(task('W', { status: 'waiting' }))).toEqual([]);
    expect(C.effectiveClaims(review('A', A_OWNS))).toEqual(['src/a1.js']);
  });
});

describe('a merged task whose branch is gone holds no files (CLAIM-SSOT-1, acceptance 2)', () => {
  const merged = () => review('M', A_OWNS, { merge_commit: 'abc1234def' });

  it('branch gone and merge_commit in the base: holds []', () => {
    C.setClaimDiffReader(diffReader({ 'queue/M': { key: null, files: null, gone: true } }));
    C.setMergedReader((sha: string) => sha === 'abc1234def');
    expect(C.claimOf(merged(), NOW)).toEqual([]);
    expect(C.claimShrunk(merged(), NOW)).toBe(true);
    expect(G.foreignOwners([SHARED], task('B'), [merged()])).toEqual([]);
  });

  it('fails closed: a git error (no reader answer) holds the full list', () => {
    C.setClaimDiffReader(diffReader({}));
    C.setMergedReader(() => true);
    expect(C.claimOf(merged(), NOW)).toEqual(A_OWNS);
  });

  it('fails closed: merged-in-base unknown (null), not in the base, or a throw holds the full list', () => {
    C.setClaimDiffReader(diffReader({ 'queue/M': { key: null, files: null, gone: true } }));
    for (const r of [() => null, () => false, () => { throw new Error('git'); }]) {
      C.setMergedReader(r);
      expect(C.claimOf(merged(), NOW)).toEqual(A_OWNS);
    }
  });

  it('branch gone with no merge_commit holds the full list', () => {
    C.setClaimDiffReader(diffReader({ 'queue/M': { key: null, files: null, gone: true } }));
    C.setMergedReader(() => true);
    expect(C.claimOf(review('M', A_OWNS), NOW)).toEqual(A_OWNS);
  });
});

describe('a ref read error is never "branch gone" (CLAIM-SSOT-1 review L1)', () => {
  // A fake git folder of plain files (no git process): refs/heads/main exists, queue/M has no ref.
  const savedGit = process.env.QUEUE_GIT;
  const savedFolder = process.env.QUEUE_FOLDER;
  let root = '';
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-claimref-'));
    fs.mkdirSync(path.join(root, '.git', 'refs', 'heads', 'queue'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'refs', 'heads', 'main'), `${'a'.repeat(40)}\n`);
    process.env.QUEUE_GIT = root;
    process.env.QUEUE_FOLDER = root;
    C.setClaimDiffReader(null);
    C.setMergedReader(() => true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedGit === undefined) delete process.env.QUEUE_GIT;
    else process.env.QUEUE_GIT = savedGit;
    if (savedFolder === undefined) delete process.env.QUEUE_FOLDER;
    else process.env.QUEUE_FOLDER = savedFolder;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const merged = () => review('M', A_OWNS, { merge_commit: 'b'.repeat(40) });

  it('no loose ref and no packed-refs: gone, so a merged task holds []', () => {
    expect(C.claimOf(merged(), NOW)).toEqual([]);
  });

  it.each(['EBUSY', 'EPERM', 'EACCES'])('%s on the branch ref keeps the full list', (code) => {
    const real = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: any, ...rest: any[]) => {
      if (String(p).replace(/\\/g, '/').endsWith('refs/heads/queue/M')) throw Object.assign(new Error(code), { code });
      return (real as any)(p, ...rest);
    }) as any);
    expect(C.claimOf(merged(), NOW)).toEqual(A_OWNS);
  });

  it('EBUSY on packed-refs keeps the full list', () => {
    fs.writeFileSync(path.join(root, '.git', 'packed-refs'), '# pack-refs\n');
    const real = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: any, ...rest: any[]) => {
      if (String(p).endsWith('packed-refs')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return (real as any)(p, ...rest);
    }) as any);
    expect(C.claimOf(merged(), NOW)).toEqual(A_OWNS);
  });
});

describe('the start-time shared-files WARNING reads the claim (CLAIM-SSOT-1 review gap L1)', () => {
  it.each(releasedShapes)('A %s: no WARNING for its released file', (_name, makeA) => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] } }));
    const b = task('B', { status: 'waiting', owned_files: [SHARED] });
    expect(SC.sharedOwnerLine(b, [makeA(), b])).toBeNull();
  });

  it('a running A, and a shrunk A on its changed file, still give the WARNING', () => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] } }));
    const b = task('B', { status: 'waiting', owned_files: [SHARED, 'src/a1.js'] });
    expect(SC.sharedOwnerLine(b, [task('A', { owned_files: A_OWNS }), b])).toMatch(/shares owned files with A \(running: src\/shared\.js, src\/a1\.js\)/);
    expect(SC.sharedOwnerLine(b, [review('A', A_OWNS), b])).toMatch(/A \(review: src\/a1\.js\)/);
  });
});

describe('two resumes cannot both claim (CLAIM-SSOT-1)', () => {
  const pair = () => {
    const a = review('A', [SHARED, 'src/a1.js'], { delivered_partial: true, merge_commit: 'abc1234', t_merge: iso(NOW - HOUR) });
    const b = review('B', [SHARED, 'src/b1.js']);
    return { a, b };
  };

  it('A resumed with a new agent (reserved attempt) holds its full list: B is refused, naming the shrunk release', () => {
    C.setClaimDiffReader(diffReader({ 'queue/B': { key: 'k', files: ['src/b1.js'] } }));
    const { a, b } = pair();
    expect(C.resumeClaimRefusal(a, [a, b], NOW)).toBeNull();
    // The locked edit of A's resume: a new resumed entry and a reserved attempt.
    a.resumed = [{ round: 2, reason: 'context', mode: 'new', time: iso(NOW) }];
    a.attempts.push({ id: 'a2', state: 'reserved', reserved: iso(NOW), outcome: null } as any);
    const t = C.resumeClaimRefusal(b, [a, b], NOW);
    expect(t).toMatch(/B: cannot resume: .*src\/shared\.js.*A/);
    expect(t).toMatch(/held only its branch diff/);
  });

  it('A continued (resume, mode continue: no new attempt) holds its full list too', () => {
    C.setClaimDiffReader(diffReader({ 'queue/A': { key: 'k', files: ['src/a1.js'] }, 'queue/B': { key: 'k', files: ['src/b1.js'] } }));
    const a = review('A', [SHARED, 'src/a1.js']);
    const b = review('B', [SHARED, 'src/b1.js']);
    a.resumed = [{ round: 2, reason: 'fix', mode: 'continue', time: iso(NOW) }];
    expect(C.claimOf(a, NOW)).toEqual([SHARED, 'src/a1.js']);
    expect(C.resumeClaimRefusal(b, [a, b], NOW)).toMatch(/B: cannot resume/);
    // A new delivery after the continued round: idle again, the claim shrinks.
    a.delivered = iso(NOW + 1000);
    expect(C.claimOf(a, NOW + 2000)).toEqual(['src/a1.js']);
  });

  it('the refusal says "idle partial merge" when the resuming task was one', () => {
    const { a } = pair();
    const holder = task('H', { owned_files: [SHARED] });
    expect(C.resumeClaimRefusal(a, [a, holder], NOW)).toMatch(/while A was an idle partial merge/);
  });
});

describe('text-edit words (GRANT-TIER-1 review r2 L1)', () => {
  it.each([
    ['tracks may edit .claude/ files without asking', 'ask'],
    ['Edit the .claude folder', '.claude'],
    ['Tracks may do it', 'may'],
    ['Proceed without it', 'without'],
    ['Use this instead', 'instead'],
  ])('%s asks (%s)', (line, word) => {
    expect(GD.textEditWord(line)).toBe(word);
  });
});
