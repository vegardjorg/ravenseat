// =============================================================
// queueAttempt.test.ts: the attempt model through real queue.mjs and hook-time.mjs processes, against a temporary repo
// and a temporary queue (QUEUE_FOLDER, QUEUE_GIT). The pure rules are in lib/__tests__/attempt.test.ts.
//
// Split across files (TSP-5, TEST-SPLIT-1) so Vitest runs them across parallel workers instead of pinning one worker:
//   - queueAttempt.test.ts: reservation, TTL, resume keeps the work where it is; a plugin that decides
//     in fill (PLUGIN-DECIDE-1), and on a task from start to receive (PLUGIN-DECIDE-2); a launch that cannot be prepared;
//     the client lines of `capacity` (CLIENT-QUOTA-1)
//   - queueAttempt-hook.test.ts: running hook rows, takeover, add
//   - queueAttempt-records.test.ts: receive/attempt, ravenseat attempt
//   - queueAttempt-compat.test.ts: agents cannot edit attempts, compatibility
//   - queueAttemptReceive.test.ts: test round 2 (M2-M22, L1, L3)
// The round 3 and 4 files were removed in TC-1b; their guard cases live here and in lib/__tests__/pushGuard.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  Attempt,
  RESULT,
  SCRIPTS,
  project,
  registerTempCleanup,
  task,
} from './helpers/queueAttemptProject';

registerTempCleanup();

// ---- PLUGIN-DECIDE-1: the user's own programs in a real fill. Both write down whether the queue lock was held. -------
describe('fill with a plugin that decides and capacity.providerCommand', () => {
  const DIR = '.ravenseat/hooks/mine';

  function setUp({ picked = true } = {}) {
    const p = project([task('A', { value: 9 }), task('B', { value: 7, owned_files: ['src/same.ts'] }), task('C', { value: 5, owned_files: ['src/same.ts'] }), task('D', { value: 3 })]);
    const seen = path.join(p.folder, 'seen.txt');
    /** Writes `<who> locked` or `<who> free` to seen.txt. */
    const look = (who: string) => `const fs = require('node:fs');\nfs.appendFileSync(${JSON.stringify(seen)}, '${who} ' + (fs.existsSync(${JSON.stringify(path.join(p.folder, '.lockState'))}) ? 'locked' : 'free') + '\\n');\n`;
    const dir = path.join(p.folder, ...DIR.split('/'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ravenseat-plugin.json'), JSON.stringify({ format: 1, name: 'mine', version: '1.0.0', title: 'Mine', run: ['node', 'index.cjs'], events: ['after.merge'], needs: ['decide'] }));
    fs.writeFileSync(
      path.join(dir, 'index.cjs'),
      `${look('plugin')}const f = JSON.parse(fs.readFileSync(0, 'utf8'));\nconsole.log(JSON.stringify(f.point === 'order' ? { order: f.tasks.map((t) => t.id).reverse() } : { slots: 2 }));\n`,
    );
    fs.writeFileSync(path.join(p.folder, 'capacity.cjs'), `${look('capacity')}console.log(JSON.stringify({ availableSlots: 4 }));\n`);
    const configFile = path.join(p.folder, 'queue.config.json');
    const configure = (pluginDecides: Record<string, string>) =>
      fs.writeFileSync(
        configFile,
        JSON.stringify({
          baseBranch: 'main',
          hooks: { 'after.merge': [{ cmd: ['node', `${DIR}/index.cjs`] }] },
          capacity: { providerCommand: [process.execPath, path.join(p.folder, 'capacity.cjs')] },
          pluginDecides,
        }),
      );
    configure(picked ? { order: 'mine', slots: 'mine' } : {});
    const running = () => p.queue().tasks.filter((t) => t.status === 'running').map((t) => t.id);
    return { ...p, configure, running, script: path.join(dir, 'index.cjs'), seen: () => fs.readFileSync(seen, 'utf8').trim().split('\n').sort() };
  }

  // e2e-ok: whether a command runs inside the queue lock shows only in the real fill
  it('no outside command runs while the queue lock is held, and fill starts the tasks and the number of tracks the plugin gave', () => {
    const p = setUp();
    const first = p.run(['fill', '--max', '1']);
    expect(first.code, first.error).toBe(0);
    expect(p.seen()).toEqual(['capacity free', 'plugin free', 'plugin free']);
    expect(p.running()).toEqual(['D']);
    expect(p.queue()).toMatchObject({ plugin_decisions: { order: { by: 'mine', ids: ['D', 'C', 'B', 'A'] }, slots: { by: 'mine', n: 2, of: 5 } } });
    // `next` follows the stored answer: C, and only one more track.
    const next = p.run(['next']);
    expect(next.out.match(/^[ABCD] +K /gm)).toEqual([expect.stringMatching(/^C /)]);

    const r = p.run(['fill']);
    expect(r.code, r.error).toBe(0);
    // Two tracks, not the five of the limit.
    expect(p.running()).toEqual(['C', 'D']);
    expect(first.out).toContain('Task order from the plugin mine: D, C, B, A.');
    expect(r.out).toContain('Number of tracks from the plugin mine: 2 (your limit is 5).');
    expect(r.out).toContain('Capacity provider: availableSlots=4');

    // B changes a file of C, which runs: start and fill --ids name it, not a limit that is not full.
    for (const args of [['start', 'B'], ['fill', '--ids', 'B']]) {
      const held = p.run(args);
      expect(held.code, args[0]).not.toBe(0);
      expect(held.error, args[0]).toContain('waits for C, which changes src/same.ts too: while a plugin decides the order, they never run at the same time');
      expect(held.error, args[0]).not.toMatch(/limits for concurrent|rank ahead/);
    }
    // doctor weighs the limit the user set (5), not the plugin's 2.
    const machine = JSON.parse(p.run(['doctor', '--json']).out).checks.find((c: { name: string }) => c.name === 'machine');
    expect(machine.message).toMatch(/maxConcurrent (is )?5\b/);
  }, 120_000);

  // e2e-ok: the role comes from the environment of a real child process
  it('a fill the capacity provider runs itself does not ask the provider again', () => {
    const p = setUp();
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'fill', '--max', '1'], { cwd: p.folder, env: { ...p.env, RAVENSEAT_ROLE: 'capacity' }, encoding: 'utf8', windowsHide: true });
    expect(r.status, r.stderr).toBe(0);
    expect(p.seen()).toEqual(['plugin free', 'plugin free']);
    expect(p.running()).toEqual(['D']);
  }, 120_000);

  // e2e-ok: a real script that crashes, and what the real fill starts after it
  it('without a pick, or with a plugin that crashes, fill starts the same tasks as before', () => {
    const p = setUp({ picked: false });
    const r = p.run(['fill', '--max', '1']);
    expect(r.code, r.error).toBe(0);
    expect(p.seen()).toEqual(['capacity free']);
    expect(p.running()).toEqual(['A']);

    p.configure({ order: 'mine' });
    fs.writeFileSync(p.script, 'process.exit(3);\n');
    const crashed = p.run(['fill']);
    expect(crashed.code, crashed.error).toBe(0);
    expect(crashed.out).toContain("Ravenseat's own task order is used. The plugin mine: it ended with exit 3 (hooks.log has the row).");
    // C too: without a plugin's answer the soft file lock lets it start next to B.
    expect(p.running()).toEqual(['A', 'B', 'C', 'D']);
    expect(p.queue()).not.toHaveProperty('plugin_decisions');
  }, 120_000);
});

// ---- FR-275: a file shared with a running task puts a task behind the others. The rules: explainShared.test.ts. ----
// e2e-ok: the refusal of the real start and fill --ids
it('start, fill --ids and explain name the file and the running task that put a task behind the others', () => {
  const p = project([task('A', { status: 'running', owned_files: ['src/same.ts'] }), task('B', { value: 9, owned_files: ['src/same.ts'] }), task('C', { value: 3 })]);
  const file = path.join(p.folder, 'queue.json');
  const q = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...q, limits: { ...q.limits, maxConcurrent: 2 } }));
  for (const args of [['start', 'B'], ['fill', '--ids', 'B']]) {
    const r = p.run(args);
    expect(r.code, args[0]).not.toBe(0);
    expect(r.error, args[0]).toContain('it shares src/same.ts with A (running)');
    expect(r.error, args[0]).not.toMatch(/limits for concurrent|nothing blocks it/);
  }
  expect(p.run(['explain', 'B']).out).toContain('It shares src/same.ts with A (running)');
  expect(p.queue().tasks.map((t) => t.status)).toEqual(['running', 'waiting', 'waiting']);
}, 120_000);

// ---- CLIENT-QUOTA-1: the client lines of a real `ravenseat capacity`. The rules: lib/__tests__/clientQuota.test.ts. ----
// e2e-ok: that the command waits for the readings and prints them shows only in the real command
it('capacity prints one line per installed client, with Codex\'s own percentage and the client that cannot tell', () => {
  const p = project([task('A')]);
  const home = path.join(p.folder, 'codex-home');
  const bin = path.join(p.folder, 'bin');
  const now = Date.now();
  const day = path.join(home, 'sessions', '2026', '12', '27');
  for (const dir of [day, bin]) fs.mkdirSync(dir, { recursive: true });
  // Found on PATH, never started.
  for (const name of ['codex', 'codex.exe']) fs.writeFileSync(path.join(bin, name), '', { mode: 0o755 });
  // A machine with a real agy: the kept answer is used, so it is not started.
  fs.writeFileSync(path.join(p.folder, 'antigravity-quota.json'), JSON.stringify({ measured: now, windows: [{ minutes: 300, used: 1, resetsAt: null }] }));
  const limits = { limit_id: 'codex', primary: { used_percent: 92, window_minutes: 300, resets_at: Math.round(now / 1000) + 3600 }, secondary: null };
  fs.writeFileSync(
    path.join(day, 'rollout-a.jsonl'),
    `${JSON.stringify({ timestamp: new Date(now).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: limits } })}\n`,
  );
  const pathKey = Object.keys(p.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const env = { ...p.env, CODEX_HOME: home, RAVENSEAT_HOST: 'claude', [pathKey]: `${bin}${path.delimiter}${p.env[pathKey] ?? ''}` };
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'queue.mjs'), 'capacity'], { cwd: p.folder, env, encoding: 'utf8', windowsHide: true });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toMatch(/^Weekly quota/);
  expect(r.stdout).toMatch(/^ {2}Codex: 5-hour window 92 % used, resets .+\. Almost empty\. Read 0 min ago\.$/m);
  expect(r.stdout).toMatch(/^ {2}Claude: its remaining quota cannot be read\.$/m);
}, 120_000);

// ---- PLUGIN-DECIDE-2: the points on a task,through the real fill, resume and receive. The rules: pluginDecidePoints.test.ts. ----
describe('a plugin that chooses the model and the reviewers and starts the tracks', () => {
  const DIR = '.ravenseat/hooks/mine';

  const REVIEWERS = ['reviewer', 'reviewer-security'];

  /**
   * One script for every point. It writes down each launch, and with the file `fail` there it ends a launch with exit 4. It
   * removes every reviewer and adds the names in `add.json`.
   */
  function setUp(over: Record<string, unknown> = {}, { reviewers = REVIEWERS, config = {}, more = [] as ReturnType<typeof task>[] } = {}) {
    const p = project([task('A', { class: 'D', content_min: 30, ...over }), ...more], {
      hooks: { 'after.merge': [{ cmd: ['node', `${DIR}/index.cjs`] }] },
      pluginDecides: { model: 'mine', reviewers: 'mine', launch: 'mine' },
      reviewers: { K: [], D: reviewers, 'D+': reviewers, U: [] },
      ...config,
    });
    const dir = path.join(p.folder, ...DIR.split('/'));
    const added = path.join(p.folder, 'add.json');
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
        `const add = fs.existsSync(${JSON.stringify(added)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(added)}, 'utf8')) : [];`,
        "console.log(JSON.stringify(f.point === 'model' ? { tasks: { A: { model: 'gpt-5', effort: 'low' }, B: { model: 'haiku' } } } : { add, remove: f.reviewers }));",
        '',
      ].join('\n'),
    );
    /** The track's work: a commit on the branch in its worktree, and its report. */
    const deliver = (files: Record<string, string>) => {
      const wt = path.join(p.repo, '.claude', 'worktrees', 'queue-A');
      for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(wt, f), text);
      p.g(['add', '--', ...Object.keys(files)], wt);
      p.g(['commit', '-q', '-m', 'work on A'], wt);
      p.report('A', RESULT('A'));
    };
    const add = (names: string[]) => fs.writeFileSync(added, JSON.stringify(names));
    const byPlugin = () => fs.readFileSync(p.timeLog, 'utf8').split('\n').filter((l) => l.includes('reviewers-by-plugin'));
    return { ...p, fail, deliver, add, byPlugin, launches: () => (fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').trim().split('\n') : []) };
  }

  // e2e-ok: only a real fill and resume show that no task is left running after a launch that failed
  it('a launcher that fails puts the task back; one that works gets the chosen model, at the start and in a later round', () => {
    const p = setUp();
    fs.writeFileSync(p.fail, '');
    const failed = p.run(['fill']);
    expect(failed.error).toContain('LAUNCH FAILED A: the plugin mine exited 4');
    expect(failed.code).toBe(1);
    // The script ran, so its agent may work: the mark holds the task out of the automatic merges (launcherHold).
    expect(p.find('A')).toMatchObject({ status: 'waiting', attempts: [{ outcome: 'launch-failed' }], launcher_started: { mode: 'local' } });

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

  // e2e-ok: the lines, the record and the time log row come from three steps of a real receive
  it('a delivery whose reviewers it removed says so, and never that it was reviewed', () => {
    const p = setUp();
    expect(p.run(['fill']).code).toBe(0);
    p.deliver({ 'A.txt': 'work\n' });
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('Reviewers from the plugin mine: removed reviewer, reviewer-security.');
    expect(r.out).toContain('Class D: no review (the plugin mine removed every reviewer: reviewer, reviewer-security; the task is shown as not reviewed).');
    expect(r.out).not.toContain('after an approved review');
    const o = p.find('A');
    expect(o).toMatchObject({ status: 'review', review_choice: { by: 'mine', none: true, removed: ['reviewer', 'reviewer-security'] } });
    expect(o).not.toHaveProperty('review_reviewers');
    expect(p.run(['info', 'A']).out).toContain('NOT REVIEWED: the plugin mine removed every reviewer');
    expect(p.byPlugin()).toEqual([expect.stringContaining('plugin mine: removed reviewer, reviewer-security; not reviewed')]);

    // Only reviewer-light left: it is started, but a merge does not wait for it, so this is no review either.
    p.add(['reviewer-light']);
    p.deliver({ 'A.txt': 'more work\n' });
    const light = p.run(['receive', 'A']);
    expect(light.code, light.error).toBe(0);
    expect(light.out).toContain('Class D: not reviewed (the plugin mine left only reviewer-light, which is not a full review; the task is shown as not reviewed).');
    expect(light.out).toContain('reviewer-reviewer-light.md');
    expect(light.out).not.toContain('after an approved review');
    expect(p.find('A')).toMatchObject({ review_choice: { none: true, left: ['reviewer-light'] } });
  }, 240_000);

  // e2e-ok: that receive asks again after the plugin's answer, and gives the prompts the list, is in receive itself (REVIEW-K-OPTION-1)
  it('on a class K that a guard file lifted, the gap reviewer answers the criteria when it removed the main reviewer, else that one does', () => {
    const p = setUp({ class: 'K', acceptance: ['The guard is there'] });
    expect(p.run(['fill']).code).toBe(0);
    p.deliver({ 'name-guard.txt': 'work\n' });
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/Reviewers from the plugin mine: removed .*\breviewer, reviewer-security\./);
    expect(p.find('A').review_reviewers).toEqual(['reviewer-gap']);
    expect(r.out).toContain('reviewer-reviewer-gap.md');

    // The main reviewer stays: it alone runs, and its prompt asks for each criterion.
    p.add(['reviewer']);
    p.deliver({ 'name-guard.txt': 'more work\n' });
    const kept = p.run(['receive', 'A']);
    expect(kept.code, kept.error).toBe(0);
    expect(p.find('A').review_reviewers).toEqual(['reviewer']);
    const prompt = /[^\s"'`]*reviewer-reviewer\.md/.exec(kept.out)?.[0] ?? '';
    expect(fs.readFileSync(prompt, 'utf8')).toContain('- A1: The guard is there');
  }, 240_000);

  // e2e-ok: the order of the plugin, the grant and the regression check is in receive itself
  it('a reviewer that a grant or a test that got worse needs stays, and one it added runs like the others', () => {
    // The grant without the owner needs reviewer-security; the changed old test that fails on the new code, reviewer-tests.
    const p = setUp(
      { remarks: ['files auto-granted (during the track, by auto-grant): A.txt [review-grant: fits the task]'] },
      { reviewers: [...REVIEWERS, 'reviewer-tests'], config: { helpers: { 'reviewer-docs': { enabled: false } }, tests: { runFiles: 'node {files}' } } },
    );
    const old = (n: number) => `require('node:assert').strictEqual(require('./value.cjs'), ${n});\n`;
    fs.writeFileSync(path.join(p.repo, 'value.cjs'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(p.repo, 'value.test.cjs'), old(1));
    p.g(['add', '--', 'value.cjs', 'value.test.cjs']);
    p.g(['commit', '-q', '-m', 'a test on main']);
    p.add(['reviewer-docs']);
    expect(p.run(['fill']).code).toBe(0);
    p.deliver({ 'A.txt': 'work\n', 'value.cjs': 'module.exports = 2;\n', 'value.test.cjs': old(2) });
    const r = p.run(['receive', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('Reviewers from the plugin mine: added reviewer-docs; removed reviewer, reviewer-security, reviewer-tests.');
    expect(r.out).toContain('Not removed: reviewer-security, reviewer-tests. Ravenseat needs');
    const stays = ['reviewer-docs', 'reviewer-security', 'reviewer-tests'];
    for (const type of stays) expect(r.out).toContain(`reviewer-${type}.md`);
    expect(r.out).not.toContain('reviewer-reviewer.md');
    expect(r.out).not.toMatch(/no review \(|not reviewed/);
    const o = p.find('A');
    expect([...(o.review_reviewers as string[])].sort()).toEqual(stays);
    expect(o.review_choice).toMatchObject({ by: 'mine', added: ['reviewer-docs'], removed: ['reviewer'] });
    expect(o.review_choice).not.toHaveProperty('none');
    expect(p.byPlugin()).toEqual([expect.stringContaining('plugin mine: added reviewer-docs; removed reviewer')]);

    // A PARTIAL delivery after it has its own choice on the task: the reviewers of the last one say nothing about this one.
    p.add([]);
    p.deliver({ 'A.txt': 'half of the rest\n' });
    p.report('A', RESULT('A', 'PARTIAL'));
    const partial = p.run(['receive', 'A']);
    expect(partial.code, partial.error).toBe(0);
    expect(p.find('A').review_choice).toMatchObject({ added: [], removed: ['reviewer', 'reviewer-tests'] });
  }, 240_000);

  // e2e-ok: that no command asks a refused plugin shows only in the commands; each kind of refusal: pluginDecidePoints.test.ts
  it('one that is turned off changes nothing in a real fill and receive: own launcher, own model and own reviewers', () => {
    const p = setUp({}, { config: { hooks: {}, tracks: { launch: [process.execPath, '-e', '0'] } } });
    const r = p.run(['fill']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain("Ravenseat's own way to start tracks is used. The plugin mine: it is off");
    expect(r.out).toContain('LAUNCHED A');
    expect(p.launches()).toEqual([]);
    p.deliver({ 'A.txt': 'work\n' });
    const received = p.run(['receive', 'A']);
    expect(received.code, received.error).toBe(0);
    const o = p.find('A');
    expect([...(o.review_reviewers as string[])].sort()).toEqual(REVIEWERS);
    for (const f of ['model', 'effort', 'plugin_model', 'review_choice']) expect(o).not.toHaveProperty(f);
    expect(p.byPlugin()).toEqual([]);
  }, 120_000);

  // e2e-ok: whether this start launches is decided in the command
  it('a plain start prints an agent line, so the model must be one the agent takes, also with a launcher picked', () => {
    const p = setUp({}, { more: [task('B')] });
    const refused = p.run(['start', 'A']);
    expect(refused.code, refused.error).toBe(0);
    expect(refused.out).toContain('is used for A. The plugin mine: model "gpt-5" is not one this client takes');
    expect(p.find('A')).not.toHaveProperty('model');
    const r = p.run(['start', 'B']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('B')).toMatchObject({ model: 'haiku', plugin_model: { by: 'mine' } });
    expect(r.out).toMatch(/^.*Agent.*haiku.*$/m);
    expect(p.launches()).toEqual([]);
  }, 120_000);
});

describe('tracks.launch without a plugin', () => {
  it('an error while a launch is prepared is a failed launch: the task goes back to waiting, and the next fill starts it', () => {
    const p = project([task('A')], { tracks: { launch: [process.execPath, '-e', '0'] } });
    // A file where the folder of the worktrees belongs: making the worktree throws.
    const worktrees = path.join(p.repo, '.claude', 'worktrees');
    fs.mkdirSync(path.dirname(worktrees), { recursive: true });
    fs.writeFileSync(worktrees, '');
    const failed = p.run(['fill']);
    expect(p.find('A')).toMatchObject({ status: 'waiting', attempts: [{ outcome: 'launch-failed' }] });
    expect(failed.error).toContain('LAUNCH FAILED A: the worktree could not be made: ');
    expect(failed.code).toBe(1);

    fs.rmSync(worktrees);
    const r = p.run(['fill']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toContain('LAUNCHED A');
    expect(p.find('A').status).toBe('running');
  }, 120_000);

  // e2e-ok: only the real command shows what is in the queue file while its launcher runs
  it('the task has the launcher mark while the launcher runs, so a queue process that is killed then leaves it held', () => {
    const p = project([task('A')]);
    const seen = path.join(p.folder, 'seen.json');
    const code = `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(p.folder, 'queue.json'))}, 'utf8')).tasks[0]))`;
    const file = path.join(p.folder, 'queue.config.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), tracks: { launch: [process.execPath, '-e', code] } }));
    const r = p.run(['fill']);
    expect(r.code, r.error).toBe(0);
    expect(JSON.parse(fs.readFileSync(seen, 'utf8'))).toMatchObject({ id: 'A', launcher_started: { mode: 'local' } });
    // Its attempt says it now.
    expect(p.find('A')).toMatchObject({ status: 'running', attempts: [{ launched: { mode: 'local' } }] });
    expect(p.find('A')).not.toHaveProperty('launcher_started');
  }, 120_000);

  it('a command line the system refuses is a failed launch too', () => {
    // Node throws on a NUL in an argument, before any program starts.
    const p = project([task('A')], { tracks: { launch: [process.execPath, '-e', '0', `a${String.fromCharCode(0)}b`] } });
    const failed = p.run(['fill']);
    expect(failed.error).toContain('LAUNCH FAILED A: the launch stopped: ');
    expect(p.find('A')).toMatchObject({ status: 'waiting', attempts: [{ outcome: 'launch-failed' }] });
    expect(p.find('A')).not.toHaveProperty('launcher_started'); // it never ran
  }, 120_000);
});

describe('reservation', () => {
  it('start reserves one attempt, with the base sha and the guard, and prints no attempt id', () => {
    const p = project([task('A')]);
    const r = p.run(['start', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/attempt|\ba1\b/i);
    const [x, ...rest] = p.find('A').attempts as Attempt[];
    expect(rest).toEqual([]);
    expect(x).toMatchObject({
      id: 'a1',
      client: 'claude',
      role: 'track',
      round: 0,
      state: 'reserved',
      base_sha: p.g(['rev-parse', 'main']),
      guard: { sandbox: false, network: 'hook', hooks: true },
      artifacts: { report: null, handover: null },
    });
    expect(Number.isNaN(Date.parse(String(x.reserved)))).toBe(false);
  });

  it('fill reserves too, and keeps the attempt out of queue-fill.json and stdout; it reads queue.json a few times (AUD-B1-4)', () => {
    const p = project([task('A'), task('B')]);
    // A --require preload (fixtures/fillReadsPreload.cjs) counts the reads of queue.json: once before the lock, once in
    // it, once after it, plus the helpers that read on their own (7 for this fill; it was 20, about 22 ms each on a
    // 2.3 MB queue).
    const counts = path.join(p.folder, 'fill-reads.json');
    const run = spawnSync(process.execPath, ['--require', path.join(__dirname, 'fixtures', 'fillReadsPreload.cjs'), path.join(SCRIPTS, 'queue.mjs'), 'fill'], {
      encoding: 'utf8',
      env: { ...p.env, FILL_READS_OUT: counts },
      cwd: p.folder,
    });
    const r = { code: run.status, out: run.stdout ?? '', error: run.stderr ?? '' };
    expect(r.code, r.error).toBe(0);
    expect(JSON.parse(fs.readFileSync(counts, 'utf8')).reads).toBeLessThanOrEqual(8);
    expect(r.out).not.toMatch(/attempt/i);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(p.find('B').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(fs.readFileSync(path.join(p.scratch, 'queue-fill.json'), 'utf8')).not.toMatch(/attempt/i);
    expect(fs.readFileSync(path.join(p.scratch, 'prompt-A.md'), 'utf8')).not.toMatch(/attempt_id/);
  });

  it('fill --ids on a running task keeps a fresh reservation (new prompt files, no new attempt)', () => {
    const p = project([task('A')]);
    p.run(['fill']);
    const r = p.run(['fill', '--ids', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
  });

  it('resume reserves an attempt for the round', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    p.report('A', RESULT('A'));
    expect(p.run(['receive', 'A']).code).toBe(0);
    const r = p.run(['resume', 'A', '--reason', 'fix']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).not.toMatch(/attempt/i);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.round])).toEqual([
      ['a1', 'ended', 0],
      ['a2', 'reserved', 1],
    ]);
  });

  it('two concurrent starts of a task give one attempt (real processes)', async () => {
    const p = project([task('A')]);
    const runs = await p.concurrent([
      ['start', 'A'],
      ['start', 'A'],
      ['start', 'A'],
      ['start', 'A'],
    ]);
    // One wins the lock; for the rest the task is running already, so the existing status check refuses them.
    expect(runs.filter((r) => r.code === 0)).toHaveLength(1);
    for (const r of runs.filter((x) => x.code !== 0)) expect(r.error).toMatch(/status running/);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(fs.readdirSync(p.folder)).not.toContain('.lockState');
  });

  it('two concurrent fills of a task share one attempt (real processes)', async () => {
    const p = project([task('A')]);
    const runs = await p.concurrent([
      ['fill', '--ids', 'A'],
      ['fill', '--ids', 'A'],
    ]);
    for (const r of runs) expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => x.id)).toEqual(['a1']);
    expect(fs.readdirSync(p.folder)).not.toContain('.lockState');
  });

  it('two concurrent resumes of the same round give one new attempt (real processes)', async () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const runs = await p.concurrent([
      ['resume', 'A', '--reason', 'context', '--round', '1'],
      ['resume', 'A', '--reason', 'context', '--round', '1'],
    ]);
    for (const r of runs) expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.outcome ?? null])).toEqual([
      ['a1', 'ended', 'superseded'],
      ['a2', 'reserved', null],
    ]);
  });
});

describe('a reservation does not block', () => {
  it('after the TTL it reads as expired, and the next start takes a new attempt', () => {
    const p = project([task('A')], { attempts: { reservationTtlMin: 5 } });
    p.run(['fill']);
    p.patch('A', (o) => {
      o.attempts![0].reserved = new Date(Date.now() - 6 * 60_000).toISOString();
    });
    const list = p.run(['attempt', 'list', 'A']);
    expect(list.code, list.error).toBe(0);
    expect(list.out).toMatch(/a1\s+expired/);
    // The stored state stays `reserved`: expiry is a reading.
    expect(p.find('A').attempts![0].state).toBe('reserved');
    const r = p.run(['fill', '--ids', 'A']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => [x.id, x.state, x.outcome ?? null])).toEqual([
      ['a1', 'ended', 'expired'],
      ['a2', 'reserved', null],
    ]);
  });

  it('nor before the TTL: resume supersedes it', () => {
    const p = project([task('A')]);
    p.run(['start', 'A']);
    p.branch('A');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.find('A').attempts?.map((x) => x.state)).toEqual(['ended', 'reserved']);
  });
});

// Moved from the round 4 and IN-16 files (TC-1b): resume never loses or moves the owner's work.
describe('resume keeps the work where it is', () => {
  const ASKS = 'RESULT status=PARTIAL branch=queue/A commits=1 migr=- gates=- probe=- ownerQuestions=1 edge=-\n\nOwner questions:\n1. Which name?';
  const running = () => project([task('A', { status: 'running', branch: 'queue/A', started: new Date().toISOString() })]);

  it('never detaches the main checkout', () => {
    const p = running();
    p.branch('A');
    p.report('A', ASKS);
    p.run(['receive', 'A']);
    p.g(['checkout', '-q', 'queue/A']);
    expect(p.run(['resume', 'A', '--reason', 'context']).out).toContain('NOTE: queue/A is checked out');
    expect(p.g(['branch', '--show-current'], p.repo)).toBe('queue/A');
  });

  it('leaves a worktree with uncommitted work alone', () => {
    const p = running();
    p.branch('A');
    const wt = p.worktree('A');
    p.report('A', ASKS);
    p.run(['receive', 'A']);
    fs.writeFileSync(path.join(wt, 'half.txt'), 'half\n');
    expect(p.run(['resume', 'A', '--reason', 'context']).out).toContain('NOTE: queue/A is checked out');
    expect(p.g(['branch', '--show-current'], wt)).toBe('queue/A');
    expect(fs.existsSync(path.join(wt, 'half.txt'))).toBe(true);
  });

  it('a dead attempt: its uncommitted work is saved as one WIP commit (pathspec, no ignored file)', () => {
    const OLD = Date.now() - 3 * 3_600_000;
    const p = project([task('A')]);
    Object.assign(p.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
    p.run(['start', 'A']);
    p.branch('A');
    const wt = p.worktree('A');
    p.patch('A', (o) => {
      o.attempts![0].reserved = new Date(OLD - 60_000).toISOString();
      o.started = new Date(OLD - 60_000).toISOString();
    });
    const t = p.transcript('agent1', 'A');
    fs.utimesSync(t, OLD / 1000, OLD / 1000);
    const rows = [
      { time: new Date(OLD).toISOString(), wave: 'queue', track: 'A', event: 'start', agent_id: 'agent1', agent_type: 'track' },
      { time: new Date(OLD + 60_000).toISOString(), event: 'session', session_id: 'session', trigger: 'end' },
    ];
    fs.appendFileSync(p.timeLog, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const tip = p.g(['rev-parse', 'queue/A']);
    fs.writeFileSync(path.join(wt, 'A.txt'), 'more work\n');
    fs.appendFileSync(path.join(p.repo, '.git', 'info', 'exclude'), 'ignored.log\n');
    fs.writeFileSync(path.join(wt, 'ignored.log'), 'noise\n');
    const r = p.run(['resume', 'A', '--reason', 'context']);
    expect(r.code, r.error).toBe(0);
    expect(p.g(['rev-parse', 'queue/A~1'])).toBe(tip);
    expect(p.g(['show', '--name-only', '--format=', 'queue/A']).split('\n')).toEqual(['A.txt']);
    expect(fs.existsSync(path.join(wt, 'ignored.log'))).toBe(true);
    expect(p.find('A').attempts![0]).toMatchObject({ state: 'ended', outcome: 'interrupted' });
  });
});
