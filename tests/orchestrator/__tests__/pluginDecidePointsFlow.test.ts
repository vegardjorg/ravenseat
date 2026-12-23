// =============================================================
// pluginDecidePointsFlow.test.ts: a plugin that chooses the model and the reviewers and starts the tracks, through the real
// fill, resume and receive (PLUGIN-DECIDE-2). The rules are in lib/__tests__/pluginDecidePoints.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { RESULT, project, registerTempCleanup, task } from './helpers/queueAttemptProject';

registerTempCleanup();

const DIR = '.ravenseat/hooks/mine';

/** One script for every point. It writes down each launch, and with the file `fail` there it ends a launch with exit 4. */
function setUp(over: Record<string, unknown> = {}) {
  const p = project([task('A', { class: 'D', content_min: 30, ...over })], {
    hooks: { 'after.merge': [{ cmd: ['node', `${DIR}/index.cjs`] }] },
    pluginDecides: { model: 'mine', reviewers: 'mine', launch: 'mine' },
    reviewers: { K: [], D: ['reviewer', 'reviewer-security'], 'D+': ['reviewer', 'reviewer-security'], U: [] },
  });
  const dir = path.join(p.folder, ...DIR.split('/'));
  const seen = path.join(p.folder, 'launches.txt');
  const fail = path.join(p.folder, 'fail');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.cjs'], events: ['after.merge'], needs: ['decide'] }));
  fs.writeFileSync(
    path.join(dir, 'index.cjs'),
    [
      "const fs = require('node:fs');",
      "if (process.env.RAVENSEAT_HOOK_EVENT === 'launch') {",
      `  if (fs.existsSync(${JSON.stringify(fail)})) process.exit(4);`,
      `  fs.appendFileSync(${JSON.stringify(seen)}, process.env.RAVENSEAT_TASK_ID + ' ' + process.env.RAVENSEAT_MODEL + ' ' + process.env.RAVENSEAT_EFFORT + '\\n');`,
      '  process.exit(0);',
      '}',
      "const f = JSON.parse(fs.readFileSync(0, 'utf8'));",
      "console.log(JSON.stringify(f.point === 'model' ? { tasks: { A: { model: 'gpt-5', effort: 'low' } } } : { remove: f.reviewers }));",
      '',
    ].join('\n'),
  );
  return { ...p, fail, launches: () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n') : []) };
}

describe('a plugin that chooses the model and starts the tracks', () => {
  it('a launcher that fails puts the task back; one that works gets the chosen model, at the start and in a later round', () => {
    const p = setUp();
    fs.writeFileSync(p.fail, '');
    const failed = p.run(['fill']);
    expect(failed.error).toContain('LAUNCH FAILED A: the plugin mine exited 4');
    expect(failed.code).toBe(1);
    expect(p.find('A')).toMatchObject({ status: 'waiting', attempts: [{ outcome: 'launch-failed' }] });

    fs.rmSync(p.fail);
    const r = p.run(['fill']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('Model and effort from the plugin mine: A gpt-5, effort low.');
    expect(p.find('A')).toMatchObject({ status: 'running', model: 'gpt-5', effort: 'low', plugin_model: { by: 'mine' } });
    expect(p.launches()).toEqual(['A gpt-5 low']);

    // The next round is not asked for again: it routes from the task.
    p.patch('A', (o) => Object.assign(o.attempts!.at(-1)!, { state: 'ended', outcome: 'interrupted', ended: new Date().toISOString() }));
    const round = p.run(['resume', 'A', '--reason', 'context']);
    expect(round.code, round.error).toBe(0);
    expect(p.launches()).toEqual(['A gpt-5 low', 'A gpt-5 low']);

    // A later round the launcher cannot start: the task does not stay running with no agent.
    p.patch('A', (o) => Object.assign(o.attempts!.at(-1)!, { state: 'ended', outcome: 'interrupted', ended: new Date().toISOString() }));
    fs.writeFileSync(p.fail, '');
    expect(p.run(['resume', 'A', '--reason', 'context']).error).toContain('LAUNCH FAILED A');
    expect(p.find('A').status).toBe('waiting');
  }, 240_000);

  it('a delivery whose reviewers it removed says so, and never that it was reviewed', () => {
    const p = setUp();
    expect(p.run(['fill']).code).toBe(0);
    const wt = path.join(p.repo, '.claude', 'worktrees', 'queue-A');
    fs.writeFileSync(path.join(wt, 'A.txt'), 'work\n');
    p.g(['add', '--', 'A.txt'], wt);
    p.g(['commit', '-q', '-m', 'work on A'], wt);
    p.report('A', RESULT('A'));
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('Reviewers from the plugin mine: removed reviewer, reviewer-security.');
    expect(r.out).toContain('Class D: no review (the plugin mine removed every reviewer: reviewer, reviewer-security; the task is shown as not reviewed).');
    expect(r.out).not.toContain('after an approved review');
    const o = p.find('A');
    expect(o).toMatchObject({ status: 'review', review_choice: { by: 'mine', none: true, removed: ['reviewer', 'reviewer-security'] } });
    expect(o).not.toHaveProperty('review_reviewers');
    expect(p.run(['info', 'A']).out).toContain('NOT REVIEWED: the plugin mine removed every reviewer');
  }, 240_000);
});
