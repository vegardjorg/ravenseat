// =============================================================
// queueTriage.test.ts: the intake triage (lib/queueTriage.js, cli/triage.mjs, the triage part of fill, start, resolve).
//
// An old or agent-added task gets a cheap read-only check before a full track starts on it. The tests lock the rule
// where it is enforced: the pure functions (when a verdict is needed, what each verdict does, the owner's choice), the
// helper framework (triage is a helper with a switch and a measurement, never a reviewer), and queue.mjs against a copy
// of the queue in a temporary folder (fill skips the untriaged task and starts the others, the verdicts, config off).
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import { seedQueue } from '../../__tests__/helpers/seedQueue';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
const T = require('../../../../plugin/scripts/orchestrator/lib/queueTriage.js');
const H = require('../../../../plugin/scripts/orchestrator/lib/queueHelpers.js');
const K = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js');
/* eslint-enable @typescript-eslint/no-require-imports */

type Task = Record<string, unknown> & { id: string; status: string };
type Queue = { tasks: Task[]; resolved?: string[]; question?: Record<string, Record<string, unknown>>; [k: string]: unknown };

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const conf = (own: Record<string, unknown> = {}) => K.merge(K.STANDARD, own);
const task = (id: string, extra: Record<string, unknown> = {}): Task => ({
  id,
  title: `Task ${id}`,
  domain: `dom-${id}`,
  class: 'K',
  status: 'waiting',
  mission: `The mission for ${id}.`,
  value: 5,
  content_min: 30,
  added_at: ago(0),
  ...extra,
});
const setupFor = (queue: Queue | null = null, own: Record<string, unknown> = {}) => T.triageSetup(conf(own), queue);
const need = (o: Task, queue: Queue, own: Record<string, unknown> = {}, now = NOW) =>
  T.needsTriage(o, queue, { now, setup: setupFor(queue, own) });

describe('when a task needs a triage verdict (needsTriage)', () => {
  it('a task added minAgeDays (3) ago or more needs one; a newer one does not', () => {
    const q: Queue = { tasks: [task('OLD', { added_at: ago(4) }), task('EDGE', { added_at: ago(3) }), task('NEW', { added_at: ago(1) })] };
    expect(need(q.tasks[0], q)).toEqual({ need: true, reason: 'added or last edited 4 days ago' });
    expect(need(q.tasks[1], q).need).toBe(true);
    expect(need(q.tasks[2], q)).toEqual({ need: false, reason: null });
  });

  it('a content edit (the changelog) resets the age; a rank change does not', () => {
    const o = task('A', { added_at: ago(10) });
    const edited: Queue = { tasks: [o], changelog: [{ nr: 1, at: ago(1), by: 'x', action: 'edit', changes: [{ id: 'A', field: 'mission' }] }] };
    expect(need(o, edited).need).toBe(false);
    const ranked: Queue = { tasks: [o], changelog: [{ nr: 1, at: ago(1), by: 'x', action: 'rank', changes: [{ id: 'A', field: 'rank' }] }] };
    expect(need(o, ranked).need).toBe(true);
    // A newer mission file counts as an edit too (the caller passes its mtime).
    expect(T.needsTriage(o, { tasks: [o] }, { now: NOW, setup: setupFor(), missionMtimeMs: NOW - DAY }).need).toBe(false);
  });

  it('an agent-added task needs one once, whatever its age (a proposal that was approved, or added_by an agent)', () => {
    const tracks = task('X-1', { status: 'done' });
    const byAgent = task('P', { added_by: 'X-1' });
    const approved = task('Q', { approved: ago(0), added_by: 'owner' });
    const q: Queue = { tasks: [tracks, byAgent, approved] };
    expect(need(byAgent, q).reason).toBe('added by an agent (X-1)');
    expect(need(approved, q).reason).toBe('added by an agent (approved proposal)');
    // A leftover triage.agentAdded false (retired in SETTINGS-CUT-B2-REST) changes nothing.
    expect(need(byAgent, q, { triage: { agentAdded: false } }).need).toBe(true);
    // Once triaged, it is not asked again for being agent-added.
    expect(need({ ...byAgent, triage: { verdict: 'ready', at: ago(0) } }, q).need).toBe(false);
  });

  it('never for fix tasks or continuations (fixes, a branch, started before, resumed)', () => {
    const q: Queue = { tasks: [] };
    for (const extra of [{ fixes: ['B'] }, { branch: 'queue/A' }, { started: ago(5) }, { resumed: [{ round: 1 }] }])
      expect(need(task('A', { added_at: ago(30), ...extra }), q).need).toBe(false);
    // Only waiting tasks.
    expect(need(task('A', { added_at: ago(30), status: 'proposed' }), q).need).toBe(false);
  });

  it('a verdict newer than the last edit holds until it is itself minAgeDays old; an edit after it asks again', () => {
    const o = task('A', { added_at: ago(10), triage: { verdict: 'ready', at: ago(1) } });
    expect(need(o, { tasks: [o] }).need).toBe(false);
    const oldVerdict = task('A', { added_at: ago(10), triage: { verdict: 'ready', at: ago(5) } });
    expect(need(oldVerdict, { tasks: [oldVerdict] }).reason).toBe('the last verdict (ready) is 5 days ago'.replace('days ago', 'days old'));
    // An edit after the verdict: the age counts from the edit (1 day), so no verdict is needed by age.
    const after: Queue = { tasks: [o], changelog: [{ nr: 1, at: ago(0.5), by: 'x', action: 'edit', changes: [{ id: 'A', field: 'title' }] }] };
    expect(need(o, after).need).toBe(false);
    // ... but once the edit is itself 3 days old it is asked again.
    expect(need(o, after, {}, NOW + 2.6 * DAY).need).toBe(true);
  });

  it('the triage bookkeeping (the adjust note, the owner answer to a triage question) is not an edit', () => {
    const o = task('A', {
      added_at: ago(10),
      triage: { verdict: 'adjust', at: ago(1) },
      bonus: [
        { time: ago(1), text: 'TRIAGE adjust (x): moved' },
        { time: ago(0.5), text: 'OWNER_ANSWER triage-A (x): Keep' },
      ],
    });
    expect(T.lastEdit(o, { tasks: [o] })).toBe(Date.parse(ago(10)));
  });

  it('RETRIAGE-1: a bonus after the verdict keeps it; a mission or owned_files change voids it', () => {
    // `ravenseat edit <id> --bonus "..."` right after `triage --verdict ready`: a bonus entry and a changelog row
    // (fields bonus and remarks). An addition is no edit of what the track does, so the verdict holds.
    const o = task('A', {
      added_at: ago(10),
      triage: { verdict: 'ready', at: ago(0.3) },
      bonus: [{ time: ago(0.2), text: 'triage notes: see cli/orchestrator.mjs' }],
    });
    const bonusEdit: Queue = {
      tasks: [o],
      changelog: [{ nr: 1, at: ago(0.2), by: 'x', action: 'edit', changes: [{ id: 'A', field: 'bonus' }, { id: 'A', field: 'remarks' }] }],
    };
    expect(T.lastEdit(o, bonusEdit)).toBe(Date.parse(ago(10)));
    expect(need(o, bonusEdit).need).toBe(false);
    for (const field of ['mission', 'owned_files']) {
      const edit: Queue = { tasks: [o], changelog: [{ nr: 1, at: ago(0.2), by: 'x', action: 'edit', changes: [{ id: 'A', field }] }] };
      // The plan review (files true, the default) counts both.
      expect(T.lastEdit(o, edit)).toBe(Date.parse(ago(0.2)));
      // FILL-MSG-1B: triage only the mission (owned_files leaves the verdict standing; 2.85 days on, it is old).
      expect(need(o, edit, {}, NOW + 2.85 * DAY).reason).toMatch(field === 'mission' ? /last edited/ : /last verdict/);
    }
  });

  it('FILL-MSG-1B: a files edit after the verdict (--add-files, edited_at stamped) keeps it; a mission edit voids it', () => {
    const o = task('A', { added_at: ago(10), triage: { verdict: 'ready', at: ago(0.3) }, edited_at: ago(0.2) });
    const grant = (field: string): Queue => ({
      tasks: [o],
      changelog: [{ nr: 1, at: ago(0.2), by: 'owner', action: 'edit', changes: [{ id: 'A', field }, { id: 'A', field: 'remarks' }, { id: 'A', field: 'edited_at' }] }],
    });
    // A standing verdict (0.3 days, the fixed 3-day age) holds. 2.85 days on, the reason tells a standing verdict
    // that is old ("last verdict") from a voided one ("last edited").
    for (const field of ['owned_files', 'shared_patch', 'owner_db']) {
      expect(T.lastEdit(o, grant(field), { files: false })).toBe(Date.parse(ago(10)));
      expect(need(o, grant(field)).need).toBe(false);
      expect(need(o, grant(field), {}, NOW + 2.85 * DAY).reason).toMatch(/last verdict/);
      // The plan review still counts a files edit.
      expect(T.lastEdit(o, grant(field))).toBe(Date.parse(ago(0.2)));
    }
    expect(T.lastEdit(o, grant('mission'), { files: false })).toBe(Date.parse(ago(0.2)));
    expect(need(o, grant('mission'), {}, NOW + 2.85 * DAY).reason).toMatch(/last edited/);
    // An edited_at the changelog no longer holds still counts (fail safe).
    expect(T.lastEdit(o, { tasks: [o] }, { files: false })).toBe(Date.parse(ago(0.2)));
  });

  // SETTINGS-CUT-B2-REST: the triage.* rule keys are retired (3 days, agent-added once, 3 per fill, 60 min); a
  // leftover minAgeDays null no longer turns it off, only the helper switch does.
  it('config off: the helper switch (queue.json or config); a leftover rule key changes nothing', () => {
    const o = task('A', { added_at: ago(10) });
    const off: Queue = { tasks: [o], helpers: { triage: { enabled: false } } };
    expect(setupFor(off).on).toBe(false);
    expect(need(o, off).need).toBe(false);
    expect(need(o, { tasks: [o] }, { helpers: { triage: { enabled: false } } }).need).toBe(false);
    expect(need(o, { tasks: [o] }, { triage: { minAgeDays: null } }).need).toBe(true);
    expect(T.ruleSetup(conf({ triage: { minAgeDays: null, agentAdded: false } }))).toMatchObject({ minAgeDays: 3, agentAdded: true });
  });

  it('lite mode: off by default, on when the owner switched it on in the queue', () => {
    const o = task('A', { added_at: ago(10) });
    expect(setupFor({ tasks: [o] }, { mode: 'lite' })).toMatchObject({ on: false, why: expect.stringMatching(/lite/) });
    const on: Queue = { tasks: [o], helpers: { triage: { enabled: true } } };
    expect(setupFor(on, { mode: 'lite' }).on).toBe(true);
    expect(need(o, on, { mode: 'lite' }).need).toBe(true);
  });

  it('triageCandidates: only startable ones (no blockers, not parked), in ranked order, with asked', () => {
    const q: Queue = {
      tasks: [
        task('LOW', { added_at: ago(9), value: 2 }),
        task('HIGH', { added_at: ago(9), value: 9, triage_asked: new Date(NOW - 10 * 60_000).toISOString() }),
        task('BLOCKED', { added_at: ago(9), depends_on: ['LOW'] }),
        task('FRESH'),
      ],
    };
    const list = T.triageCandidates(q, { now: NOW, setup: setupFor(q) });
    expect(list.map((x: { id: string }) => x.id)).toEqual(['HIGH', 'LOW']);
    expect(list[0].asked).toBe(true);
    expect(list[1].asked).toBe(false);
    // An hour later the step may be given again (askAgainMin 60).
    expect(T.triageCandidates(q, { now: NOW + 60 * 60_000, setup: setupFor(q) })[0].asked).toBe(false);
  });
});

describe('TRIAGE-SKIP-1: a code verdict when no owned file changed on the base branch since the task was added', () => {
  const HOUR = 3_600_000;
  const hoursAgo = (h: number) => new Date(NOW - h * HOUR).toISOString();
  // An agent-added task (a proposal approved), 10 hours old, two owned paths (a file and a folder).
  const proposal = (extra: Record<string, unknown> = {}) =>
    task('P', { added_by: 'X-1', added_at: hoursAgo(10), owned_files: ['src/a.js', 'src/lib/'], ...extra });
  const parent = () => task('X-1', { status: 'done', done: hoursAgo(20) });
  // The git side, injected: the head at a time, and the commits on the base branch since a sha that touch the paths.
  const git = ({ changed = [] as string[], head = 'abc1234567890' as string | null } = {}) => {
    const calls: { sha: string; paths: string[] }[] = [];
    return {
      calls,
      headAt: () => head,
      commitsSince: (sha: string, paths: string[]) => {
        calls.push({ sha, paths });
        return paths.filter((p) => changed.includes(p)).length;
      },
    };
  };
  const check = (o: Task, q: Queue, g = git(), more: Record<string, unknown> = {}) =>
    T.codeVerdict(o, q, { now: NOW, setup: setupFor(q), headAt: g.headAt, commitsSince: g.commitsSince, ...more });

  it('unchanged owned files: a ready verdict by code, no triage step (no candidate), recorded with the note', () => {
    const o = proposal();
    const q: Queue = { tasks: [parent(), o], resolved: [] };
    expect(need(o, q).need).toBe(true);
    const g = git();
    expect(check(o, q, g)).toEqual({ skip: true, base: 'abc1234567890', note: 'owned files unchanged since abc123456789' });
    expect(g.calls).toEqual([{ sha: 'abc1234567890', paths: ['src/a.js', 'src/lib/'] }]);
    const code: { id: string; note: string }[] = [];
    const codeCheck = (x: Task) => check(x, q, g);
    expect(T.triageCandidates(q, { now: NOW, setup: setupFor(q), codeCheck, codeOut: code })).toEqual([]);
    expect(code).toEqual([{ id: 'P', base: 'abc1234567890', note: 'owned files unchanged since abc123456789' }]);
    const at = new Date(NOW).toISOString();
    expect(T.applyCodeVerdicts(q, code, { head: 'def000', now: at })).toEqual(['P']);
    expect(o.triage).toEqual({ verdict: 'ready', at, by: 'code', head: 'def000', note: 'owned files unchanged since abc123456789' });
    // The verdict holds: no triage need afterwards.
    expect(need(o, q).need).toBe(false);
    expect(T.verdictStatistics(q)).toMatchObject({ ready: 1, total: 1 });
  });

  it('one changed owned file keeps the agent step', () => {
    const o = proposal();
    const q: Queue = { tasks: [parent(), o], resolved: [] };
    const g = git({ changed: ['src/lib/'] });
    expect(check(o, q, g)).toEqual({ skip: false, why: 'an owned file changed since abc123456789' });
    const code: unknown[] = [];
    const list = T.triageCandidates(q, { now: NOW, setup: setupFor(q), codeCheck: (x: Task) => check(x, q, g), codeOut: code });
    expect(list.map((x: { id: string }) => x.id)).toEqual(['P']);
    expect(code).toEqual([]);
  });

  it('a missing base sha keeps the agent (no head at add, or git cannot say)', () => {
    const q: Queue = { tasks: [parent(), proposal()] };
    expect(check(q.tasks[1], q, git({ head: null })).skip).toBe(false);
    expect(check(task('N', { added_by: 'X-1', added_at: undefined, owned_files: ['a'] }), q).skip).toBe(false);
    const unknown = { headAt: () => 'abc', commitsSince: () => null };
    expect(T.codeVerdict(q.tasks[1], q, { now: NOW, setup: setupFor(q), ...unknown }).skip).toBe(false);
  });

  it('an old task (skipMaxAgeHours, default 48) keeps the agent; the setting moves the limit', () => {
    const q: Queue = { tasks: [parent(), proposal({ added_at: hoursAgo(49) })] };
    expect(setupFor(q).skipMaxAgeHours).toBe(48);
    expect(check(q.tasks[1], q)).toEqual({ skip: false, why: 'added 49 hours ago (skipMaxAgeHours 48)' });
    const longer = T.triageSetup(conf({ triage: { skipMaxAgeHours: 72 } }), q);
    expect(T.codeVerdict(q.tasks[1], q, { now: NOW, setup: longer, ...git() }).skip).toBe(true);
    const off = T.triageSetup(conf({ triage: { skipMaxAgeHours: 0 } }), q);
    expect(T.codeVerdict(q.tasks[1], q, { now: NOW, setup: off, ...git() }).skip).toBe(false);
  });

  it('a plan review need, no owned files, or a dependency merged after the add keeps the agent', () => {
    const q: Queue = { tasks: [parent(), proposal()] };
    expect(check(q.tasks[1], q, git(), { planNeed: true })).toEqual({ skip: false, why: 'it needs a plan review' });
    expect(check(proposal({ owned_files: [] }), q).skip).toBe(false);
    const dep = task('D', { status: 'done', done: hoursAgo(2) });
    const withDep: Queue = { tasks: [parent(), dep, proposal({ depends_on: ['D'] })] };
    expect(check(withDep.tasks[2], withDep)).toEqual({ skip: false, why: 'it depends on D, merged after it was added' });
    const early: Queue = { tasks: [parent(), { ...dep, done: hoursAgo(30) }, proposal({ depends_on: ['D'] })] };
    expect(check(early.tasks[2], early).skip).toBe(true);
    // A dependency the queue no longer holds (archived): unknown, so the agent runs.
    expect(check(proposal({ depends_on: ['GONE'] }), q).skip).toBe(false);
  });

  it('a pack is checked from the base of each part, never from its own add time, also when no part needs triage alone', () => {
    const part = (id: string, added: number) => task(id, { added_at: hoursAgo(added), owned_files: ['src/a.js'] });
    const pack = task('S', { added_by: 'X-1', added_at: hoursAgo(0), owned_files: ['src/a.js'], merged_from: ['A', 'B'] });
    const q: Queue = { tasks: [parent(), part('A', 10), part('B', 20), pack] };
    const asked: string[] = [];
    const g = { ...git(), headAt: (iso?: string) => (asked.push(String(iso)), 'abc1234567890') };
    expect(check(pack, q, g as ReturnType<typeof git>).skip).toBe(true);
    expect(asked).toEqual([hoursAgo(10), hoursAgo(20)]);
    // One old part, or one the queue no longer holds: the agent runs.
    const old: Queue = { tasks: [parent(), part('A', 10), part('B', 60), pack] };
    expect(check(pack, old)).toEqual({ skip: false, why: 'part B: added 60 hours ago (skipMaxAgeHours 48)' });
    expect(check(pack, { tasks: [parent(), part('A', 10), pack] }).skip).toBe(false);
  });

  it('a pack also looks at the paths it owns itself, from the base of its parts', () => {
    const part = (id: string, added: number, file: string) => task(id, { added_at: hoursAgo(added), owned_files: [file] });
    const pack = (extra: Record<string, unknown> = {}) =>
      task('S', { added_by: 'X-1', added_at: hoursAgo(0), owned_files: ['src/a.js', 'src/b.js', 'src/own.js'], merged_from: ['A', 'B'], ...extra });
    const world = (o: Task): Queue => ({ tasks: [parent(), part('A', 10, 'src/a.js'), part('B', 20, 'src/b.js'), o] });
    const o = pack();
    const g = git();
    expect(check(o, world(o), g).skip).toBe(true);
    // Only what no checked part covers is asked for again.
    expect(g.calls.map((c) => c.paths)).toEqual([['src/a.js'], ['src/b.js'], ['src/own.js']]);
    expect(check(o, world(o), git({ changed: ['src/own.js'] }))).toEqual({ skip: false, why: "the pack's own files: an owned file changed since abc123456789" });
    const reads = pack({ reads: ['docs/x.md'] });
    expect(check(reads, world(reads), git({ changed: ['docs/x.md'] })).skip).toBe(false);
    // Each base is asked, so the oldest one counts; git that cannot say keeps the agent.
    const bases = (count: (sha: string) => number | null) => ({
      ...git(), headAt: ((iso: string) => (iso === hoursAgo(20) ? 'old2000' : 'new1000')) as () => string,
      commitsSince: (sha: string, paths: string[]) => (paths.includes('src/own.js') ? count(sha) : 0) as number,
    });
    expect(check(o, world(o), bases(() => 0)).skip).toBe(true);
    expect(check(o, world(o), bases((sha) => (sha === 'old2000' ? 1 : 0)))).toMatchObject({ skip: false, why: expect.stringContaining('old2000') });
    expect(check(o, world(o), bases(() => null))).toEqual({ skip: false, why: "the pack's own files: git could not count the commits" });
  });

  it('the last verdict head is the base when there is one (a re-triage compares from there)', () => {
    const g = git();
    const o = proposal({ triage: { verdict: 'ready', at: hoursAgo(5), head: 'feed0000' } });
    const q: Queue = { tasks: [parent(), o] };
    expect(check(o, q, g).skip).toBe(true);
    expect(g.calls[0].sha).toBe('feed0000');
  });

  // AUD-B1-5 (13a): the proposing track's start head is the base; shared_patch, hotspot_patch and reads count; a stale
  // or done verdict is never replaced by a code ready.
  it("the proposer's start head, every touched path, and never over a stale or done verdict", () => {
    const g = git({ changed: ['src/shared.ts'] });
    const o = proposal({ shared_patch: ['src/shared.ts'], hotspot_patch: ['src/nav.ts'], reads: ['src/a.js', 'docs/x.md'] });
    const q: Queue = { tasks: [task('X-1', { status: 'done', done: hoursAgo(20), started: hoursAgo(30), head_start: 'start0000' }), o] };
    expect(check(o, q, g)).toEqual({ skip: false, why: 'an owned file changed since start0000' });
    expect(g.calls[0]).toEqual({ sha: 'start0000', paths: ['src/a.js', 'src/lib/', 'src/shared.ts', 'src/nav.ts', 'docs/x.md'] });
    // Review r1 L2: a proposer restarted after the add has a newer head_start; the head at added_at is the base then.
    const g2 = git();
    const restarted: Queue = { tasks: [task('X-1', { status: 'running', started: hoursAgo(2), head_start: 'newer0000' }), o] };
    check(o, restarted, g2);
    expect(g2.calls[0].sha).toBe('abc1234567890');
    for (const verdict of ['stale', 'done']) {
      const held = proposal({ triage: { verdict, at: hoursAgo(5), head: 'feed0000', note: 'x' } });
      const hq: Queue = { tasks: [parent(), held] };
      expect(check(held, hq).why).toBe(`the last verdict is ${verdict}; the owner decides`);
      expect(T.applyCodeVerdicts(hq, [{ id: 'P', note: 'n' }], { head: 'def000' })).toEqual([]);
      expect(held.triage.verdict).toBe(verdict);
    }
  });
});

// cicd-RV55 (TRIAGE-SKIP-1 review gap L1): the git side itself (codeGitFor, which cli/triage.mjs codeGit binds) on a
// temp repo: a folder, a glob and a renamed file as owned paths, the first-parent head at a time, an unknown sha.
describe('TRIAGE-SKIP-1: the git side (codeGitFor) on a temp repo', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  const repo = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-git-'));
    dirs.push(dir);
    const run = (args: string[], env: Record<string, string> = {}) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: cleanEnvNoGit(env),
      }).trim();
    const commit = (file: string, at: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), `${file} ${at}\n`);
      run(['add', '-A']);
      run(['commit', '-q', '-m', file], { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
      return run(['rev-parse', 'HEAD']);
    };
    run(['init', '-q', '-b', 'main']);
    const git = (args: string[]) => {
      try {
        return run(args);
      } catch {
        return null;
      }
    };
    return { dir, run, commit, G: T.codeGitFor(git, 'main') };
  };

  it('pathspec: a glob gets :(glob), a file or folder stays as it is', () => {
    expect(T.pathspec('src/**/*.ts')).toBe(':(glob)src/**/*.ts');
    expect(T.pathspec('src/a?.js')).toBe(':(glob)src/a?.js');
    expect(T.pathspec('src/lib')).toBe('src/lib');
    expect(T.pathspec('src/lib/a.js')).toBe('src/lib/a.js');
  });

  it('commitsSince counts base commits after the sha that touch a folder, a glob or a renamed file; an unknown sha is null', () => {
    const r = repo();
    const start = r.commit('src/lib/a.js', '2026-11-01T10:00:00Z');
    r.commit('docs/x.md', '2026-11-01T11:00:00Z');
    expect(r.G.commitsSince(start, ['src/lib'])).toBe(0);
    r.commit('src/lib/deep/b.js', '2026-11-01T12:00:00Z');
    expect(r.G.commitsSince(start, ['src/lib'])).toBe(1);
    expect(r.G.commitsSince(start, ['src/**/*.js'])).toBe(1);
    expect(r.G.commitsSince(start, ['src/**/*.ts'])).toBe(0);
    // A rename of an owned file touches the old path (and the new one).
    r.run(['mv', 'src/lib/a.js', 'src/lib/renamed.js']);
    r.run(['commit', '-q', '-m', 'rename'], { GIT_AUTHOR_DATE: '2026-11-01T13:00:00Z', GIT_COMMITTER_DATE: '2026-11-01T13:00:00Z' });
    expect(r.G.commitsSince(start, ['src/lib/a.js'])).toBe(1);
    expect(r.G.commitsSince(start, ['docs'])).toBe(1);
    expect(r.G.commitsSince('0123abcd', ['src'])).toBeNull();
    expect(r.G.commitsSince('not a sha', ['src'])).toBeNull();
  });

  it('headAt is the base head at a time (first parent), or null before the first commit', () => {
    const r = repo();
    const first = r.commit('a.txt', '2026-11-01T10:00:00Z');
    const second = r.commit('b.txt', '2026-11-01T12:00:00Z');
    expect(r.G.headAt('2026-11-01T11:00:00Z')).toBe(first);
    expect(r.G.headAt('2026-11-01T13:00:00Z')).toBe(second);
    expect(r.G.headAt('2026-10-01T00:00:00Z')).toBeNull();
  });
});

describe('the verdicts (recordVerdict) and the owner choice', () => {
  const fresh = (): Queue => ({ tasks: [task('A', { added_at: ago(10) }), task('B')], resolved: [] });
  const at = new Date(NOW).toISOString();

  it('ready: recorded, the task is startable, no addition to the mission', () => {
    const q = fresh();
    expect(T.recordVerdict(q, 'A', { verdict: 'ready', by: 'orch', now: at }).error).toBeNull();
    const o = q.tasks[0];
    expect(o.triage).toEqual({ verdict: 'ready', at, by: 'orch' });
    expect(o.triage_log).toHaveLength(1);
    expect(o.bonus).toBeUndefined();
    expect(need(o, q, {}, NOW).need).toBe(false);
  });

  it('adjust: the note is added to the mission (bonus), then startable', () => {
    const q = fresh();
    expect(T.recordVerdict(q, 'A', { verdict: 'adjust', note: 'src/old.js moved to src/new.js', now: at }).error).toBeNull();
    const o = q.tasks[0];
    expect(o.bonus).toEqual([{ time: at, text: 'TRIAGE adjust (2026-11-01): src/old.js moved to src/new.js' }]);
    expect(need(o, q, {}, NOW).need).toBe(false);
    expect(o.waiting_on).toBeUndefined();
  });

  it('done and stale: an owner question with choices; the task waits on it and is never closed by itself', () => {
    const q = fresh();
    const r = T.recordVerdict(q, 'A', { verdict: 'done', note: 'src/a.js:12 already does it', now: at });
    expect(r).toMatchObject({ error: null, question: 'triage-A' });
    const o = q.tasks[0];
    expect(o.status).toBe('waiting');
    expect(o.waiting_on).toEqual(['triage-A']);
    expect(q.question!['triage-A']).toMatchObject({
      type: 'question',
      recommendation: 'Close as done',
      choices: ['Close as done', 'Keep and start anyway', 'Rewrite'],
    });
    expect(String(q.question!['triage-A'].text)).toContain('src/a.js:12 already does it.');
    expect(T.choicesFor('stale')[0]).toBe('Close as stale');
    // A second done/stale round gets a new question id (the first one stays resolved).
    q.resolved = ['triage-A'];
    expect(T.questionIdFor(q, 'A')).toBe('triage-A-2');
  });

  it('done, stale and adjust need a note; an unknown verdict or a task that is not waiting is refused', () => {
    const q = fresh();
    expect(T.recordVerdict(q, 'A', { verdict: 'done' }).error).toMatch(/needs --note/);
    expect(T.recordVerdict(q, 'A', { verdict: 'stale', note: '  ' }).error).toMatch(/needs --note/);
    expect(T.recordVerdict(q, 'A', { verdict: 'adjust' }).error).toMatch(/needs --note/);
    expect(T.recordVerdict(q, 'A', { verdict: 'maybe' }).error).toMatch(/--verdict must be/);
    expect(T.recordVerdict(q, 'NOPE', { verdict: 'ready' }).error).toMatch(/unknown task/);
    q.tasks[0].status = 'running';
    expect(T.recordVerdict(q, 'A', { verdict: 'ready' }).error).toMatch(/status running/);
    expect(q.tasks[0].triage).toBeUndefined();
  });

  it('the owner chooses: close cancels, keep makes it startable, rewrite parks it; free text does nothing', () => {
    for (const [choice, check] of [
      ['Close as done', (o: Task) => expect(o.status).toBe('cancelled')],
      ['Keep and start anyway', (o: Task) => expect((o.triage as { kept_at: string }).kept_at).toBe(at)],
      ['Rewrite', (o: Task) => expect(o.parked).toBeTruthy()],
    ] as const) {
      const q = fresh();
      T.recordVerdict(q, 'A', { verdict: 'done', note: 'x.js:1', now: at });
      const r = T.ownerChoice(q, 'triage-A', choice, { by: 'owner', now: at });
      expect(r.error).toBeNull();
      check(q.tasks[0]);
    }
    const q = fresh();
    T.recordVerdict(q, 'A', { verdict: 'stale', note: 'gone', now: at });
    expect(T.ownerChoice(q, 'triage-A', 'let me think', { now: at }).action).toBe('none');
    expect(q.tasks[0].status).toBe('waiting');
    expect(T.ownerChoice(q, 'other-question', 'Close as stale')).toBeNull();
  });

  it('the verdict counts for the measurement', () => {
    const q = fresh();
    T.recordVerdict(q, 'A', { verdict: 'stale', note: 'gone', now: at });
    T.recordVerdict(q, 'B', { verdict: 'ready', now: at });
    expect(T.verdictStatistics(q)).toEqual({ ready: 1, done: 0, stale: 1, adjust: 0, total: 2, saved: 1 });
  });
});

describe('a stale task the queue made itself (ASK-LESS-1)', () => {
  const at = new Date(NOW).toISOString();
  const SHA = '0f3b20d36';
  const NOTE = `the next main CI run, on ${SHA}, is green and src/a.js:2 has the fix`;
  const OLD = '5e0c1d2aa';
  const times: Record<string, string> = { [SHA]: ago(1), [OLD]: ago(20) };
  /** The git of a base branch with a commit after the task, one before it, and one file of two lines. */
  const git = (args: string[]) => {
    if (args[0] === 'merge-base') return args[2] in times ? '' : null;
    if (args[1] === '-s') return args[3] in times ? String(Date.parse(times[args[3]]) / 1000) : null;
    // The file's own last commit on the base: src/a.js after the task was added, old.js long before.
    if (args[0] === 'log') return args[3] === 'main' ? ({ ':(top)src/a.js': seconds(1), ':(top)old.js': seconds(20), ':(top)gone.js': '' } as Record<string, string>)[args[5]] ?? null : null;
    return ['main:src/a.js', 'main:old.js', 'main:gone.js'].includes(args[1]) ? 'one\ntwo' : null;
  };
  const seconds = (days: number) => String(Date.parse(ago(days)) / 1000);
  const evidence = T.evidenceCheckFor(git, 'main');
  const ci = (over: Task | object = {}) => task('CI-a665dda', { title: 'Make CI green again on main at a665dda', added_by: 'ci watch', added_at: ago(10), ...over });
  const record = (o: Task, over: object = {}, more: Task[] = [], q0: object = {}) => {
    const q = { tasks: [o, ...more], resolved: [], ...q0 } as Queue;
    const r = T.recordVerdict(q, o.id, { verdict: 'stale', note: NOTE, now: at, evidence, ...over });
    expect(r.error).toBeNull();
    return { q, r, o };
  };
  const asks = (x: { q: Queue; r: { question: string | null; closed: unknown }; o: Task }, why: string) => {
    expect(x.r.closed, why).toBeNull();
    expect(x.r.question, why).toBeTruthy();
    expect(x.o.status, why).toBe('waiting');
    expect(x.o.waiting_on, why).toContain(x.r.question);
  };

  it('acceptance 5: closes without a question when the evidence holds, and the round text line lists it', () => {
    const insp = { added_by: 'inspection agent', added_at: ago(10) };
    for (const o of [ci(), task('INSP-52', insp), task('X-1', { ...insp, approved: at, approved_by: 'orchestrator' })]) {
      const { q, r } = record(o);
      expect(o.status).toBe('cancelled');
      expect(r).toMatchObject({ question: null, closed: ['src/a.js:2', SHA] });
      expect(q.question ?? {}).toEqual({});
      expect(o.waiting_on ?? []).toEqual([]);
      expect(o.triage).toMatchObject({ verdict: 'stale', note: NOTE, closed: true });
      expect((o.remarks as string[]).at(-1)).toContain(`references that exist on the base branch: src/a.js:2, ${SHA}`);
      const line = T.closedLine(o, r.closed);
      expect(line).toContain(`These references exist on the base branch (what they mean is not checked): src/a.js:2, ${SHA}.`);
      expect(line.includes('Its inspection entry becomes rejected')).toBe(o.added_by === 'inspection agent');
      expect(line).toContain(`CLOSED AS STALE: ${o.id} `);
      expect(line).toContain(NOTE);
      expect(line).toContain('List this closing in the round text to the owner');
      expect(line).toContain(`ravenseat set ${o.id} waiting`);
    }
  });

  it('failure path: a task the owner added or approved by hand keeps the question, whatever its id is', () => {
    for (const [why, over] of [
      ['approved by the owner', { approved: at, approved_by: 'owner' }],
      ['approved on the board', { approved: at, approved_by: 'theBoard' }],
      ['approved, nobody named', { approved: at }],
      ['approver without a time', { approved_by: 'Owner' }],
      ['approved by a person under their own name', { approved: at, approved_by: 'Kari' }],
      ['a person name without a time', { approved_by: 'Kari' }],
      ['a name that only holds the word', { approved: at, approved_by: 'Kari, for the orchestrator' }],
      ['added by the owner', { added_by: 'owner' }],
      ['added by an agent under a CI id', { added_by: 'SOME-TRACK-1' }],
      ['no added_by', { added_by: undefined }],
      ['a near name', { added_by: 'CI watch agent' }],
    ] as [string, object][])
      asks(record(ci(over)), why);
  });

  it('failure path: a queue-made task without evidence that holds keeps the question', () => {
    for (const [why, note] of [
      ['no reference', 'the red CI run is overtaken'],
      ['only the red commit of the task itself', 'a665dda is overtaken by a green run'],
      ['a commit that is not on the base', 'green on 1234abc'],
      ['a line past the end', 'src/a.js:3 has the fix'],
      ['line 0', 'src/a.js:0 has the fix'],
      ['a file that is not there', 'src/b.js:1 has the fix'],
      ['one good and one bad', `${SHA} is green, see src/b.js:1`],
      ['a path out of the repo', '../src/a.js:1 has it'],
      ['a word in hex letters, a date and a run number', 'defaced on 20261219, run 12345678'],
    ])
      asks(record(ci(), { note }), why);
    asks(record(ci(), { evidence: null }), 'no check given');
    asks(record(ci(), { evidence: T.evidenceCheckFor(() => null, 'main') }), 'git does not answer');
    asks(record(ci(), { evidence: T.evidenceCheckFor(git, 'main', { holdsRed: () => true }) }), 'a CI red is open');
  });

  it('a reference must be new to the task: a later commit, or a file changed later that its own text does not name', () => {
    const named = { mission: 'Fix src/a.js, line 1.' };
    asks(record(ci(), { note: 'old.js:1 has it' }), 'an old file the mission does not name');
    asks(record(ci(), { note: `old.js:1 has it since ${OLD}` }), 'an old file and an old commit');
    asks(record(ci(), { note: 'gone.js:1 has it' }), 'git gives no time for the file');
    asks(record(ci({ added_at: undefined }), { note: 'src/a.js:2 has it' }), 'a file, and no time to compare with');
    asks(record(ci(), { note: `overtaken by ${OLD}` }), 'a commit from before the task');
    asks(record(ci(named), { note: 'src/a.js:2 has it' }), 'a file the mission names');
    asks(record(ci({ bonus: [{ text: 'see a.js' }] }), { note: 'src/a.js:2 has it' }), 'a file an addition names');
    asks(record(ci(named), { note: `src/a.js:2 has it since ${OLD}` }), 'both old');
    asks(record(ci({ added_at: undefined, ...named }), { note: NOTE }), 'no time to compare with');
    asks(record(ci(), { note: 'src/a.js:2 has it', evidence: T.evidenceCheckFor(git, 'main', { missionOf: () => null }) }), 'the mission cannot be read');
    for (const [o, note] of [[ci(), 'src/a.js:2 has it'], [ci(named), `src/a.js:2, since ${SHA}`], [ci(named), `${OLD}, then ${SHA}`]] as [Task, string][])
      expect(record(o, { note }).o.status, note).toBe('cancelled');
  });

  it('ciMayBeRed: no file is no red; a file that cannot be read, is broken or is not green may be red', () => {
    const fails = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
    expect(T.ciMayBeRed(fails('ENOENT'))).toBe(false);
    expect(T.ciMayBeRed(() => '{"current":{"status":"green"}}')).toBe(false);
    for (const read of [fails('EACCES'), ...['', '{', 'null', '[]', '{}', '{"current":null}', '{"current":{"status":"red"}}'].map((s) => () => s)]) expect(T.ciMayBeRed(read), String(read)).toBe(true);
  });

  it('a done verdict, an earlier question or close, a hold, a wait and a task that depends on it keep the question', () => {
    asks(record(ci(), { verdict: 'done' }), 'done');
    asks(record(ci(), {}, [], { question: { 'triage-CI-a665dda': { type: 'question', text: 'x' } }, resolved: ['triage-CI-a665dda'] }), 'asked before');
    asks(record(ci({ triage: { verdict: 'stale', at, kept_at: at } })), 'kept by the owner');
    asks(record(ci({ triage_log: [{ verdict: 'stale', at, closed: true }] })), 'closed once and put back');
    asks(record(ci({ hold: { reason: 'x' } })), 'hold');
    asks(record(ci({ waiting_on: ['Q-1'] })), 'waits on another question');
    asks(record(ci(), {}, [task('B', { depends_on: ['CI-a665dda'] })]), 'a task depends on it');
    expect(record(ci(), {}, [task('B', { depends_on: ['CI-a665dda'], status: 'done' })]).o.status).toBe('cancelled');
  });
});

describe('triage in the helper framework', () => {
  it('is a builtin helper, on by default, with its rule as the "When" text and the verdicts as the measurement', () => {
    const q = { tasks: [task('A', { triage_log: [{ verdict: 'done', at: ago(1) }] })] };
    const row = H.helperRows(conf(), q).find((r: { name: string }) => r.name === 'triage');
    expect(row).toMatchObject({ source: 'builtin', enabled: true, phase: 'intake', title: 'Intake triage' });
    expect(row.when).toMatch(/3\+ days ago/);
    expect(row.measurement).toMatch(/verdicts ready=0 done=1 stale=0 adjust=0/);
    // Off in lite mode until switched on.
    expect(H.helperRows(conf({ mode: 'lite' }), q).find((r: { name: string }) => r.name === 'triage').enabled).toBe(false);
  });

  it('is never chosen as a reviewer, whatever its conditions say', () => {
    const c = conf({ helpers: { triage: { enabled: true, classes: ['K', 'U'], labels: ['bug'] } }, reviewers: { K: ['triage'] } });
    const types = H.reviewersForTask({ id: 'A', class: 'K', labels: ['bug'] }, { config: c }).map((x: { type: string }) => x.type);
    expect(types).not.toContain('triage');
    // But it counts for the cost per task (the agent types the time log is matched on).
    expect(H.allReviewerTypes(c)).toContain('triage');
  });
});

// ---- queue.mjs against a copy -------------------------------------------------------------------------------
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const ID = ['-c', 'user.name=queue-test', '-c', 'user.email=queue-test@example.invalid'];
const temporary: string[] = [];
afterAll(() => {
  for (const m of temporary) fs.rmSync(m, { recursive: true, force: true });
});

function harness(tasks: Task[], config: Record<string, unknown> = {}, more: Record<string, string> = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-triage-'));
  temporary.push(folder);
  const repo = path.join(folder, 'repo');
  const scratch = path.join(folder, 'scratch');
  fs.mkdirSync(repo);
  const g = (args: string[]) => execFileSync('git', ['-C', repo, ...ID, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  g(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'start\n');
  g(['add', 'README.md']);
  g(['commit', '-q', '-m', 'start']);
  seedQueue(folder, { now: ago(0), extra: { next_migr: 1 }, tasks });
  const configFile = path.join(folder, 'queue.config.json');
  fs.writeFileSync(configFile, JSON.stringify(config));
  fs.mkdirSync(path.join(folder, 'docs'));
  fs.copyFileSync(path.join(ROOT, 'docs', 'mission-template.md'), path.join(folder, 'docs', 'mission-template.md'));
  const env = {
    ...process.env,
    QUEUE_FOLDER: folder,
    QUEUE_CONFIG: configFile,
    QUEUE_ROOT: folder,
    QUEUE_GIT: repo,
    QUEUE_TIME_LOG: path.join(folder, 'times.jsonl'),
    QUEUE_LOAD_ADAPTIVE: 'off',
    ...more,
  };
  const runWith = (extra: Record<string, string>, ...args: string[]) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'orchestrator', 'queue.mjs'), ...args], { encoding: 'utf8', env: { ...env, ...extra } });
    return { code: r.status, out: r.stdout, error: r.stderr };
  };
  const run = (...args: string[]) => runWith({}, ...args);
  const queue = () => JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as Queue;
  const find = (id: string) => queue().tasks.find((x) => x.id === id)!;
  const fill = () => run('fill', '--scratchpad', scratch, '--over-load');
  return { run, runWith, find, fill, scratch, g, folder };
}

// Real time here (queue.mjs uses Date.now()).
const realAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

describe('queue.mjs: fill, next, start, triage and resolve', () => {
  it('fill skips the untriaged old task, starts the others, and gives the triage step once (same turn)', () => {
    const h = harness([task('OLD', { added_at: realAgo(10), value: 9 }), task('NEW', { added_at: realAgo(0) })]);
    const next = h.run('next');
    expect(next.out).toMatch(/Needs an intake triage verdict first .*OLD \(added or last edited 10 days ago\)/);
    expect(next.out).toMatch(/^NEW /m);
    const f = h.fill();
    expect(f.error).toBe('');
    expect(f.code).toBe(0);
    expect(h.find('NEW').status).toBe('running');
    expect(h.find('OLD').status).toBe('waiting');
    expect(h.find('OLD').triage_asked).toBeTruthy();
    expect(f.out).toMatch(/TRIAGE 1 task\(s\) first/);
    const prompt = path.join(h.scratch, 'triage-OLD.md');
    expect(fs.readFileSync(prompt, 'utf8')).toContain('The mission for OLD.');
    // The triage agent is in the same-turn block with the track.
    const block = f.out.slice(f.out.indexOf('Start these in the SAME turn:'));
    expect(block).toMatch(/subagent_type=(ravenseat:)?track /);
    expect(block).toMatch(/subagent_type=(ravenseat:)?triage · message: You are the triage helper for track OLD/);
    // The next fill does not ask again while the agent may be running, and still does not start OLD.
    const again = h.fill();
    expect(again.out).not.toMatch(/TRIAGE 1 task/);
    expect(again.out).toMatch(/Waiting on a triage verdict \(step already given\): OLD/);
    expect(h.find('OLD').status).toBe('waiting');
    // start refuses without --force; fill --ids too.
    expect(h.run('start', 'OLD').error).toMatch(/needs an intake triage verdict/);
    expect(h.run('fill', '--scratchpad', h.scratch, '--ids', 'OLD', '--over-load').error).toMatch(/needs an intake triage verdict/);
  }, 60_000);

  // e2e-ok: only the real command shows which of the two triage --prompt does on a host; the lines Ravenseat prints when it
  // starts the helper itself are unit tests in reviewerStart.test.ts.
  it('triage --prompt on a host that cannot run the helper: Ravenseat starts it itself, and says why when it cannot', () => {
    // No client but Claude can be the host yet, so a preload makes the CLI process see another host, and no claude program.
    const lib = path.join(ROOT, 'scripts', 'orchestrator', 'lib');
    const h = harness([task('OLD', { added_at: realAgo(10) })]);
    const preload = path.join(h.folder, 'otherHost.cjs');
    fs.writeFileSync(
      preload,
      `const C = require(${JSON.stringify(path.join(lib, 'clients', 'index.js'))});\n` +
        "Object.assign(C, { currentHost: () => 'codex', host: (id) => C.clientFor(id), runsAsAgent: () => false });\n" +
        `require(${JSON.stringify(path.join(lib, 'advReview.js'))}).findProgram = () => null;\n`,
    );
    const r = h.runWith({ NODE_OPTIONS: `--require "${preload.replace(/\\/g, '/')}"` }, 'triage', 'OLD', '--prompt', '--scratchpad', h.scratch);
    expect(r.error).toBe('');
    expect(r.out).toMatch(/^TRIAGE NOT STARTED by Ravenseat \(codex, read only\)\. /m);
    // Codex's own helper was looked for, never another client's.
    expect(r.out).toMatch(/^ {2}OLD: NOT STARTED: codex is not installed \(no codex to start on PATH\)/m);
    expect(r.out).not.toMatch(/SAME turn|subagent_type=/);
    // The same command with Claude Code as the host gives the line for its own agent.
    expect(h.run('triage', 'OLD', '--prompt', '--scratchpad', h.scratch).out).toMatch(/subagent_type=(ravenseat:)?triage /);
  }, 60_000);

  it('adjust: the note reaches the track prompt, and the next fill starts the task', () => {
    const h = harness([task('OLD', { added_at: realAgo(10) })]);
    expect(h.fill().out).toMatch(/Nothing can start now[\s\S]*TRIAGE 1 task/);
    const r = h.run('triage', 'OLD', '--verdict', 'adjust', '--note', 'README.md is now docs/README.md');
    expect(r.error).toBe('');
    expect(r.out).toMatch(/triage adjust/);
    const f = h.fill();
    expect(f.code).toBe(0);
    expect(h.find('OLD').status).toBe('running');
    expect(fs.readFileSync(path.join(h.scratch, 'prompt-OLD.md'), 'utf8')).toContain('TRIAGE adjust');
    expect(fs.readFileSync(path.join(h.scratch, 'prompt-OLD.md'), 'utf8')).toContain('docs/README.md');
  }, 60_000);

  it('ready starts it; done asks the owner, and the owner closes it with a choice', () => {
    const h = harness([task('OLD', { added_at: realAgo(10) }), task('GONE', { added_at: realAgo(10) })]);
    h.fill();
    expect(h.run('triage', 'OLD', '--verdict', 'ready').out).toMatch(/It can start/);
    const d = h.run('triage', 'GONE', '--verdict', 'done', '--note', 'README.md:1 does it');
    expect(d.out).toMatch(/owner question triage-GONE/);
    expect(h.find('GONE').waiting_on).toEqual(['triage-GONE']);
    h.fill();
    expect(h.find('OLD').status).toBe('running');
    expect(h.find('GONE').status).toBe('waiting');
    const res = h.run('resolve', 'triage-GONE', '--choice', '1', '--by', 'owner');
    expect(res.out).toMatch(/Triage GONE: cancelled/);
    expect(h.find('GONE').status).toBe('cancelled');
  }, 60_000);

  it('ASK-LESS-1: a stale CI task with evidence on the base closes and is listed; with an open CI red it asks', () => {
    const h = harness([task('CI-1', { added_by: 'ci watch', added_at: realAgo(10) }), task('CI-2', { added_by: 'ci watch', added_at: realAgo(10) })]);
    const sha = h.g(['rev-parse', 'HEAD']).trim();
    const note = `green on ${sha}, README.md:1`;
    // The file alone: its last commit is later than the task, read from the real git.
    const closed = h.run('triage', 'CI-1', '--verdict', 'stale', '--note', 'README.md:1 has it');
    expect(closed.error).toBe('');
    expect(closed.out).toContain('CLOSED AS STALE: CI-1 ');
    expect(closed.out).toContain('List this closing in the round text');
    expect(h.find('CI-1').status).toBe('cancelled');
    const BH = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js');
    // A state file cut off in the middle: the CI red is unknown, so it asks.
    fs.writeFileSync(path.join(h.folder, BH.CI_FILE), JSON.stringify({ current: { status: 'red', sha, fix_task: 'CI-2' }, history: [] }).slice(0, -5));
    expect(h.run('triage', 'CI-2', '--verdict', 'stale', '--note', note).out).toMatch(/owner question triage-CI-2 registered/);
    expect(h.find('CI-2').status).toBe('waiting');
  }, 60_000);

  // AUD-B1-5 (13b): a fill --ids the drain stops logs no code-verdict row (the queue write was dropped); after the drain
  // the same fill records the verdict and logs it once. The proposer's start head is the base (13a).
  it('fill --ids under a drain logs no phantom triage row; the fill after it logs one', () => {
    const h = harness([task('X-1', { status: 'done', started: realAgo(2), done: realAgo(1) }), task('P', { added_by: 'X-1', added_at: realAgo(0), owned_files: ['README.md'] })]);
    const file = path.join(h.folder, 'queue.json');
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    q.tasks.find((x: Task) => x.id === 'X-1').head_start = h.g(['rev-parse', 'HEAD']).trim();
    q.drain = { since: realAgo(0), reason: 'test' };
    fs.writeFileSync(file, JSON.stringify(q, null, 2));
    const rows = () => (fs.existsSync(path.join(h.folder, 'times.jsonl')) ? fs.readFileSync(path.join(h.folder, 'times.jsonl'), 'utf8') : '')
      .split('\n').filter((l) => l.includes('"event":"triage"'));
    const stopped = h.run('fill', '--scratchpad', h.scratch, '--ids', 'P', '--over-load');
    expect(stopped.code).not.toBe(0);
    expect(rows()).toEqual([]);
    expect(h.find('P').triage).toBeUndefined();
    const q2 = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete q2.drain;
    fs.writeFileSync(file, JSON.stringify(q2, null, 2));
    const f = h.run('fill', '--scratchpad', h.scratch, '--ids', 'P', '--over-load');
    expect(f.out).toMatch(/P: triage ready from code/);
    expect(h.find('P').triage).toMatchObject({ verdict: 'ready', by: 'code' });
    expect(rows()).toHaveLength(1);
  }, 60_000);

  it('config off: with the helper switched off, fill starts the old task as before', () => {
    const h = harness([task('OLD', { added_at: realAgo(10) })], { helpers: { triage: { enabled: false } } });
    const f = h.fill();
    expect(f.out).not.toMatch(/TRIAGE/);
    expect(h.find('OLD').status).toBe('running');
    // And the switch from the board / ravenseat helpers works the same way.
    const h2 = harness([task('OLD', { added_at: realAgo(10) })]);
    expect(h2.run('helpers', 'off', 'triage').out).toMatch(/triage: off/);
    h2.fill();
    expect(h2.find('OLD').status).toBe('running');
    expect(h2.run('triage').out).toMatch(/Intake triage is off/);
  }, 60_000);

  it('TOKEN-12: --compare reads the logged answer with the judged sha from fill\'s message, writes nothing, asks again after the base moved; --verdict still records', () => {
    const transcripts = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-triage-tr-'));
    temporary.push(transcripts);
    const h = harness([task('OLD', { added_at: realAgo(10) })], {}, { QUEUE_TRANSCRIPTS: transcripts });
    const head = h.g(['rev-parse', 'main']).trim();
    // The message fill prints carries the request tag: the judged base sha and the mission version.
    const message = /message: (You are the triage helper for track OLD[^\n]*\])/.exec(h.fill().out)?.[1] ?? '';
    expect(message).toContain(`[triage-request task=OLD base=${head} mission=`);
    const sub = path.join(transcripts, 'session-1', 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    const at = new Date().toISOString();
    const rows = [
      { type: 'user', agentId: 'ag1', timestamp: at, message: { content: message } },
      { type: 'assistant', agentId: 'ag1', timestamp: at, message: { content: [{ type: 'tool_use', id: 't', name: 'SubagentHandback', input: { message: 'TRIAGE ready\nStill needed.' } }] } },
    ];
    fs.writeFileSync(path.join(sub, 'agent-ag1.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(sub, 'agent-ag1.meta.json'), JSON.stringify({ agentType: 'ravenseat:triage' }));
    const queueFile = path.join(h.folder, 'queue.json');
    const before = fs.readFileSync(queueFile, 'utf8');
    const c = h.run('triage', 'OLD', '--compare', '--agent', 'ag1');
    expect(c.error).toBe('');
    expect(c.code).toBe(0);
    expect(c.out).toContain(`TRIAGE-COMPARE OLD: import: would record ready (judged base ${head}`);
    expect(c.out).toContain(`head=${head}`);
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before);
    // The base moves: the old reply never gets the new head.
    fs.writeFileSync(path.join(h.folder, 'repo', 'README.md'), 'moved\n');
    h.g(['commit', '-q', '-am', 'moved']);
    const moved = h.run('triage', 'OLD', '--compare', '--agent', 'ag1');
    expect(moved.out).toContain('TRIAGE-COMPARE OLD: retriage');
    expect(moved.out).toContain(`judged base ${head}`);
    expect(moved.out).toContain('triage OLD --prompt');
    expect(fs.readFileSync(queueFile, 'utf8')).toBe(before);
    // The manual record is the way to record, as before.
    expect(h.run('triage', 'OLD', '--verdict', 'ready').out).toMatch(/OLD: triage ready/);
    expect(h.find('OLD').triage).toMatchObject({ verdict: 'ready', head: h.g(['rev-parse', 'main']).trim() });
  }, 60_000);
});
