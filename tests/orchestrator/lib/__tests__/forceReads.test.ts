// =============================================================
// forceReads.test.ts: a forced start or resume passes a read overlap (FORCE-READS-1, owner 17.12, lib/logic/conflicts.js
// forcedBlockers, forcedReadLines, resumeClaimRefusal { force }). On 17.12 `start --force` and `resume --force` were
// refused only because another task read a file this one changes (or changed a file this one reads). A read overlap never
// changes the other task's files, so --force makes it one printed line; an owned-file clash still stops a forced start.
// Pure logic only: no git, no process (an owner park short-circuits the branch-diff read in resumeClaimRefusal).
// =============================================================
import { describe, it, expect } from 'vitest';
import { pinHardLocks } from './hardLocks';

// Two tasks on one ordinary .js file block each other (the hard lock), so the owned-file case below is a real clash.
pinHardLocks();

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts') as any;

const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3_600_000;

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Task ${id}`,
  domain: `d-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `Mission for ${id}.`,
  depends_on: [],
  waiting_on: [],
  owned_files: [`lib/${id}.js`],
  project: 'app',
  ...extra,
});

// The active task that changes lib/shared.js and reads lib/w.js (the waiting task's own file).
const active = () => task('A', { status: 'running', owned_files: ['lib/shared.js'], reads: ['lib/w.js'] });

describe('start --force past a read overlap (acceptance 1)', () => {
  it('the candidate reads a file the active task changes: blocks without force, passes with force and names it', () => {
    const w = task('W', { reads: ['lib/shared.js'] });
    const tasks = [w, active()];
    const plain = C.forcedBlockers(w, tasks, []);
    expect(plain).toEqual(C.blockers(w, tasks, []));
    expect(plain.join(' ')).toContain('reads lib/shared.js, which A is changing');
    expect(C.forcedBlockers(w, tasks, [], { force: true })).toEqual([]);
    const lines = C.forcedReadLines(w, tasks, { force: true });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^READ OVERLAP W: reads lib\/shared\.js, which A is changing; --force went past it/);
    expect(C.forcedReadLines(w, tasks)).toEqual([]);
  });

  it('the other way round: the active task reads a file the candidate would change', () => {
    const w = task('W');
    const tasks = [w, active()];
    expect(C.blockers(w, tasks, []).join(' ')).toContain('A reads lib/w.js, which this task would change');
    expect(C.forcedBlockers(w, tasks, [], { force: true })).toEqual([]);
    expect(C.forcedReadLines(w, tasks, { force: true })).toEqual([
      expect.stringContaining('READ OVERLAP W: A reads lib/w.js, which this task would change'),
    ]);
  });

  it('force never drops the other blockers (a dependency stays)', () => {
    const w = task('W', { reads: ['lib/shared.js'], depends_on: ['A'] });
    expect(C.forcedBlockers(w, [w, active()], [], { force: true })).toEqual(['waiting on A (running)']);
  });
});

describe('an owned-file overlap still stops a forced start (acceptance 2)', () => {
  it('both own lib/shared.js: the forced start keeps the file blocker and prints no read line', () => {
    const w = task('W', { owned_files: ['lib/shared.js'], reads: ['lib/shared.js'] });
    const tasks = [w, active()];
    const h = C.forcedBlockers(w, tasks, [], { force: true });
    expect(h).toHaveLength(1);
    expect(h[0]).toContain('lib/shared.js');
    expect(h[0]).not.toContain('reads');
    expect(C.forcedReadLines(w, tasks, { force: true })).toEqual([]);
  });
});

describe('resume --force past a read overlap (acceptance 1)', () => {
  // An owner's park released R's files, so its resume runs the claim check.
  const parked = (extra: Record<string, unknown>) =>
    task('R', { status: 'review', branch: 'queue/R', parked: { at: iso(NOW - HOUR), to: iso(NOW + 5 * HOUR) }, ...extra });

  it('a read-only overlap refuses without force and passes with force, with one line', () => {
    const r = parked({ owned_files: ['lib/r.js'], reads: ['lib/shared.js'] });
    const tasks = [r, active()];
    expect(C.resumeClaimRefusal(r, tasks, NOW)).toMatch(/^R: cannot resume: reads lib\/shared\.js, which A is changing/);
    expect(C.resumeClaimRefusal(r, tasks, NOW, { force: true })).toBeNull();
    expect(C.forcedReadLines(r, tasks, { force: true, now: NOW })).toEqual([
      expect.stringMatching(/^READ OVERLAP R: reads lib\/shared\.js/),
    ]);
  });

  it('an owned-file overlap still refuses a forced resume (acceptance 2)', () => {
    const r = parked({ owned_files: ['lib/shared.js'] });
    const tasks = [r, active()];
    const why = C.resumeClaimRefusal(r, tasks, NOW, { force: true });
    expect(why).toMatch(/^R: cannot resume: .*lib\/shared\.js/);
    expect(why).not.toContain('reads');
  });
});
