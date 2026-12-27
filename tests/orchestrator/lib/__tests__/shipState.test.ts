// =============================================================
// shipState.test.ts: one feature in a push, and how far a task has come (lib/shipState.js, FLOW-SHIP-1).
//
// Locks: (1) the feature answer names the open tasks and everything else a push sends, and an unknown name gives none;
// (2) "on GitHub" and "CI passed" are said only when git finds the merge commit in the fetched remote base, or in a
// commit with a recorded green run; a failing git, a missing remote and a squashed remote are "not known"; (3) the panel
// row and the info line show that text. The same rules on a real git repo and the board's answer are in
// __tests__/ghWrite.test.ts with the pull request, the real push-check in __tests__/pulseHungFlow.test.ts.
// =============================================================
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT } from './boardClient';

const require = createRequire(import.meta.url);
const SS = require('../../../../plugin/scripts/orchestrator/lib/shipState.js');
const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js');

const task = (id: string, status: string, feature?: string, project = 'app') => ({ id, status, project, ...(feature ? { feature } : {}) });

describe('one feature in a push', () => {
  const tasks = [
    task('A-1', 'done', 'login'), task('A-2', 'done', 'login'), task('A-3', 'running', 'login'), task('A-4', 'waiting', 'login'),
    task('A-5', 'proposed', 'login'), task('A-6', 'cancelled', 'login'), task('B-1', 'done', 'board'), task('B-2', 'done', 'board'),
    task('C-1', 'done'), task('D-1', 'proposed', 'later'),
  ];
  const ask = (name: string, over: object = {}) => SS.featureShip({ name, tasks, merged: ['A-1', 'B-1', 'B-2', 'C-1', 'GONE'], outside: 2, orchestrator: 1, ...over });

  it('names the open tasks, what is in the push and what else goes along', () => {
    const f = ask('Login');
    expect(f).toEqual({
      name: 'login',
      done: false,
      tasks_done: 2,
      open: [{ id: 'A-3', status: 'running', partly_in_push: false }, { id: 'A-4', status: 'waiting', partly_in_push: false }],
      proposed: ['A-5'],
      in_push: ['A-1'],
      along: { groups: [{ group: 'board', count: 2 }, { group: 'app', count: 1 }, { group: 'other', count: 1 }], outside: 2, orchestrator: 1 },
    });
    expect(SS.featureLines(f, 'main')).toEqual([
      'Feature login: not done, 2 of 4 task(s) still open: A-3 (running), A-4 (waiting). 1 proposed task(s) wait for approval and are not counted.',
      '  In this push: A-1',
      '  Goes along: board 2 task(s), app 1 task(s), other 1 task(s), 2 commit(s) not from the queue, 1 commit(s) by the orchestrator. A push sends everything on main, never one feature alone.',
    ]);
  });

  it('is done when no approved task is open; alone in the push, nothing goes along', () => {
    const f = ask('board', { merged: ['B-1', 'B-2'], outside: 0, orchestrator: 0 });
    expect(SS.featureLines(f, 'main')).toEqual(['Feature board: done, all 2 task(s) are finished.', '  In this push: B-1, B-2', '  Nothing else goes along.']);
  });

  it('is never done with only proposals, or with a part merged and the task still open', () => {
    expect(SS.featureLines(ask('later'), 'main').slice(0, 2)).toEqual([
      'Feature later: nothing finished yet. 1 proposed task(s) wait for approval and are not counted.',
      '  None of its tasks is in this push.',
    ]);
    const part = ask('login', { merged: ['A-3'] });
    expect(part.done).toBe(false);
    expect(SS.featureLines(part, 'main')[0]).toContain('A-3 (running, a part is in this push)');
  });

  it('an unknown name gives null, and the names that exist are listed', () => {
    expect(ask('logni')).toBeNull();
    expect(ask('')).toBeNull();
    expect(SS.featureNames(tasks)).toEqual(['app', 'board', 'later', 'login']);
  });

  it('the same feature in two projects: the bare name is both, the listed name is one', () => {
    const two = [task('A-1', 'done', 'login', 'app'), task('W-1', 'waiting', 'login', 'web')];
    expect(SS.featureNames(two)).toEqual(['login (app)', 'login (web)']);
    expect(SS.featureShip({ name: 'login', tasks: two, merged: [] }).open).toHaveLength(1);
    expect(SS.featureShip({ name: 'login (app)', tasks: two, merged: [] })).toMatchObject({ done: true, open: [] });
  });
});

describe('how far a task has come', () => {
  const [sent, sentTip, kept, squashed] = ['a', 'b', 'c', 'd'].map((x) => x.repeat(40));
  // What each ref or commit contains; anything else does not exist, and git then fails (null), as makeGit answers.
  const contains: Record<string, string[]> = {
    'refs/heads/main': [sent, sentTip, kept, 'refs/remotes/origin/main'],
    'refs/remotes/origin/main': [sent, sentTip],
    'refs/remotes/squash/main': [squashed],
    [sentTip]: [sent, sentTip],
    [kept]: [sent, sentTip, kept, 'refs/remotes/origin/main'],
  };
  const git = ([, , a, b]: string[]) => (contains[b]?.includes(a) ? '' : null);
  const done = (merge_commit?: string, status = 'done') => ({ id: 'A', status, ...(merge_commit ? { merge_commit } : {}) });
  const state = (o: object, over: object = {}) => SS.deliveryOf(o, { git, base: 'main', remote: 'origin', greens: [], ...over });

  it('on GitHub only when the merge commit is in the fetched remote base; ahead of it is not yet', () => {
    expect(state(done(sent))).toMatchObject({ merged: true, github: 'yes', ci: null });
    expect(state(done(kept))).toMatchObject({ merged: true, github: 'no', ci: null });
    expect(SS.deliveryText(state(done(kept)))).toBe('merged here (ccccccc), not on GitHub yet (origin/main as last fetched), CI not known, published: not known');
  });

  it('a squashed remote, no remote, never fetched and a failing git are "GitHub not known", never "on GitHub"', () => {
    for (const over of [{ remote: 'squash' }, { remote: 'nowhere' }, { remote: null }])
      expect(SS.deliveryText(state(done(sent), over)), JSON.stringify(over)).toBe('merged here (aaaaaaa), GitHub not known, CI not known, published: not known');
    const broken = state(done(sent), { git: () => null, greens: [sentTip] });
    expect(broken).toMatchObject({ merged: false, github: 'unknown', ci: null });
    expect(SS.deliveryText(broken)).toBe('the merge commit aaaaaaa is not found in main here, GitHub not known, CI not known, published: not known');
  });

  it('squashed on GitHub and then synced: the base here holds the remote base, and a task merged before that is "not known"', () => {
    const later = 'e'.repeat(40); // merged here after the sync, so it is not in the remote base
    const synced: Record<string, string[]> = {
      'refs/heads/main': [sent, squashed, later, 'refs/remotes/origin/main'],
      'refs/remotes/origin/main': [squashed],
      [later]: [sent, squashed, later, 'refs/remotes/origin/main'],
    };
    const over = { git: ([, , a, b]: string[]) => (synced[b]?.includes(a) ? '' : null) };
    expect(SS.deliveryText(state(done(sent), over))).toBe('merged here (aaaaaaa), GitHub not known, CI not known, published: not known');
    expect(state(done(later), over)).toMatchObject({ merged: true, github: 'no' });
  });

  it('CI passed only with a green run on a commit that contains the merge, and it names that commit', () => {
    expect(SS.deliveryText(state(done(sent), { greens: [sentTip] }))).toBe(
      'merged here (aaaaaaa), on GitHub (in origin/main as last fetched), CI passed (run on bbbbbbb), published: not known',
    );
    // The run was on an older commit, or on one this repo does not have.
    expect(state(done(kept), { greens: [sentTip, 'f'.repeat(40)] }).ci).toBeNull();
  });

  it('says nothing about a task that is not done or has no merge commit', () => {
    for (const o of [done(sent, 'running'), done(sent, 'review'), done(sent, 'cancelled'), done(), done('--all')]) expect(state(o)).toBeNull();
  });

  it('green runs: the newest verdict per commit counts, and only green ones, newest first', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => x.repeat(40));
    const at = (n: number) => `2026-12-0${n}T10:00:00.000Z`;
    const ciState = { current: { sha: b, status: 'green', at: at(4) }, history: [{ sha: b, status: 'red', at: at(2) }, { sha: c, status: 'red', at: at(5) }] };
    const rows = [
      { event: 'ciWatch', sha: a, verdict: 'green', time: at(1) },
      { event: 'ciWatch', sha: c, verdict: 'green', time: at(3) },
      { event: 'ciWatch', sha: a, verdict: 'timeout', time: at(6) },
      { event: 'ciWatch', sha: d, verdict: 'none', time: at(6) },
      { event: 'gate', sha: d, verdict: 'green', time: at(6) },
      { event: 'ciWatch', sha: d, verdict: 'green', time: 'soon' },
      { event: 'ciWatch', sha: d, verdict: 'green', time: at(1) },
      { event: 'ciWatch', sha: d, verdict: 'red', time: at(2) },
    ];
    expect(SS.greenCommits({ ciState, rows })).toEqual([b, a]);
    expect(SS.greenCommits({})).toEqual([]);
    // A run recorded before the merge cannot hold it, so no git call is spent on it; an older green never beats a newer red.
    expect(SS.greenCommits({ ciState, rows, from: Date.parse(at(2)) })).toEqual([b]);
    expect(SS.greenCommits({ ciState, rows, from: Date.parse(at(5)) })).toEqual([]);
    expect(SS.greenCommits({ ciState, rows, from: NaN })).toEqual([b, a]);
  });

  it('the merge time of a task: t_merge, else done, else none', () => {
    const t = '2026-12-02T10:00:00.000Z';
    expect(SS.mergedAt({ t_merge: t, done: '2026-12-03T10:00:00.000Z' })).toBe(Date.parse(t));
    expect(SS.mergedAt({ done: t })).toBe(Date.parse(t));
    for (const o of [{}, { t_merge: 'soon' }]) expect(SS.mergedAt(o)).toBeNull();
  });

  it('the panel has a Delivery row and the info view a delivery line, only when there is a text', () => {
    const panel = fs.readFileSync(path.join(CLIENT, 'board', 'panel.js'), 'utf8').replace(/\r\n/g, '\n');
    expect(panel).toMatch(/finish = [\s\S]{0,400}facts\('Delivery', d\?\.delivery \|\| null\)/);
    expect(L.infoView(done(sent), { delivery: 'merged here' })).toContain('delivery: merged here');
    expect(L.infoView(done(sent)).join('\n')).not.toContain('delivery:');
  });
});
