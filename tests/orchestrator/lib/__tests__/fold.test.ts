// =============================================================
// fold.test.ts: the fold check (FOLD-1): blockers and score as pure functions (lib/logic/fold.js) and
// `fold --suggest` (cli/fold.mjs), which prints candidates and changes nothing.
//
// Design: plans/token-and-load-review-2026-12-10.md section 11.2. One test per blocker row, one per score band, the
// suggestion over a queue, the command against a copy of the queue in a temporary folder (never the real one), and the
// test pick from scripts/test-changed.mjs on this repo.
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { seedQueue } from '../../__tests__/helpers/seedQueue';

const F = require('../../../../plugin/scripts/orchestrator/lib/logic/fold.js');

/** The child's env: the parent's without GIT_*, HOME and RAVENSEAT_* (hermeticEnv.test.ts), plus `extra`. */
const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (/^(GIT_|RAVENSEAT_)/i.test(k) || k.toUpperCase() === 'HOME') delete env[k];
  return { ...env, ...extra };
};

type Task = Record<string, unknown> & { id: string; status: string };
const task = (id: string, extra: Record<string, unknown> = {}): Task => ({
  id,
  status: 'waiting',
  class: 'K',
  content_min: 30,
  owned_files: [`src/${id}.js`],
  ...extra,
});
const codes = (item: Task, host: Task, tasks: Task[] = [item, host], opts: Record<string, unknown> = {}) =>
  F.foldBlockers(item, host, tasks, opts).map((b: { code: string }) => b.code);

describe('foldBlockers (section 11.2: any one means a task of its own)', () => {
  it('none for two small waiting K tasks', () => {
    expect(codes(task('A'), task('H'))).toEqual([]);
  });

  it('host state: waiting only, not batched, not external; the item itself waiting or proposed', () => {
    for (const status of ['running', 'review', 'done', 'picked', 'proposed'])
      expect(codes(task('A'), task('H', { status }))).toContain('host-state');
    expect(codes(task('A'), task('H', { batched: true }))).toContain('host-state');
    expect(codes(task('A', { status: 'running' }), task('H'))).toContain('item-state');
    expect(codes(task('A', { status: 'proposed' }), task('H'))).toEqual([]);
    expect(codes(task('A'), task('A'))).toEqual(['same']);
  });

  it('class: never into or out of D+, and the item never above the host', () => {
    expect(codes(task('A', { class: 'D+' }), task('H', { class: 'D+' }))).toContain('class');
    expect(codes(task('A'), task('H', { class: 'D+' }))).toContain('class');
    expect(codes(task('A', { class: 'D' }), task('H', { class: 'K' }))).toContain('class');
    expect(codes(task('A', { class: 'U' }), task('H', { class: 'K' }))).toContain('class');
    expect(codes(task('A', { class: 'K' }), task('H', { class: 'D', content_min: 10 }))).not.toContain('class');
    expect(codes(task('A', { class: 'K' }), task('H', { class: 'U' }))).not.toContain('class');
  });

  it('dependencies: a cycle through another task blocks, a direct dependency between the two does not', () => {
    // H -> X -> A: folding A into H makes the merged node wait on X, which waits on it.
    const A = task('A');
    const X = task('X', { depends_on: ['A'] });
    const H = task('H', { depends_on: ['X'] });
    expect(codes(A, H, [A, X, H])).toContain('cycle');
    // The reverse direction: A waits on X, X waits on H.
    const A2 = task('A', { depends_on: ['X'] });
    const X2 = task('X', { depends_on: ['H'] });
    expect(codes(A2, task('H'), [A2, X2, task('H')])).toContain('cycle');
    // A done task in the chain is no longer an order.
    expect(codes(A, H, [A, { ...X, status: 'done' }, H])).not.toContain('cycle');
    const direct = task('A', { depends_on: ['H'] });
    expect(codes(direct, task('H'), [direct, task('H')])).not.toContain('cycle');
  });

  it('owner questions: an open one on the item blocks unless the host waits on the same one', () => {
    expect(codes(task('A', { waiting_on: ['Q1'] }), task('H'))).toContain('question');
    expect(codes(task('A', { waiting_on: ['Q1'] }), task('H', { waiting_on: ['Q1'] }))).not.toContain('question');
    expect(codes(task('A', { waiting_on: ['Q1'] }), task('H'), undefined, { resolved: ['Q1'] })).not.toContain('question');
  });

  it('size: content minutes within the host class target, owned files under 7', () => {
    expect(codes(task('A', { content_min: 60 }), task('H', { content_min: 60 }))).toEqual([]);
    expect(codes(task('A', { content_min: 61 }), task('H', { content_min: 60 }))).toContain('size');
    expect(codes(task('A', { class: 'K', content_min: 30 }), task('H', { class: 'D', content_min: 30 }))).toContain('size');
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => `src/${x}.js`);
    expect(codes(task('A', { owned_files: [six[5]] }), task('H', { owned_files: six.slice(0, 5) }))).toEqual([]);
    expect(codes(task('A', { owned_files: six.slice(4) }), task('H', { owned_files: six.slice(0, 5) }))).toEqual([]);
    expect(codes(task('A', { owned_files: ['src/g.js'] }), task('H', { owned_files: six }))).toContain('files');
    // A file under a host folder adds nothing.
    expect(F.foldedFiles(task('A', { owned_files: ['src/x/y.js'] }), task('H', { owned_files: ['src/x/'] }))).toEqual(['src/x/']);
  });

  it('priority: the item must not be far more urgent than the host', () => {
    const scores: Record<string, number> = { A: 50, H: 20 };
    const scoreOf = (o: Task) => scores[o.id];
    expect(codes(task('A'), task('H'), undefined, { scoreOf })).toContain('priority');
    scores.A = 40;
    expect(codes(task('A'), task('H'), undefined, { scoreOf })).not.toContain('priority');
    // Without a score function the rule is left out.
    expect(codes(task('A'), task('H'))).not.toContain('priority');
  });

  it('runner: same client, same cloud suitability, no second migration, no second hotspot patch', () => {
    expect(codes(task('A', { client: 'codex' }), task('H'), undefined, { defaultClient: 'claude' })).toContain('runner');
    expect(codes(task('A', { client: 'claude' }), task('H'), undefined, { defaultClient: 'claude' })).toEqual([]);
    expect(codes(task('A', { requires: ['db'] }), task('H'))).toContain('runner');
    expect(codes(task('A', { labels: ['not-cloud'] }), task('H', { labels: ['not-cloud'] }))).not.toContain('runner');
    const d = { class: 'D', content_min: 20 };
    expect(codes(task('A', { ...d, migr_tens: 1 }), task('H', { ...d, migr_tens: 1 }))).toContain('runner');
    expect(codes(task('A', { ...d, migr_tens: 1 }), task('H', { ...d }))).not.toContain('runner');
    expect(codes(task('A', { hotspot_patch: ['nav.js'] }), task('H', { hotspot_patch: ['menu.js'] }))).toContain('runner');
    expect(codes(task('A', { hotspot_patch: ['nav.js'] }), task('H'))).toEqual([]);
  });
});

describe('foldScore (section 11.2: the bands)', () => {
  it('highest: the item files are inside the host owned files (also under a host folder)', () => {
    const s = F.foldScore(task('A', { owned_files: ['src/H.js'] }), task('H', { owned_files: ['src/H.js', 'src/I.js'] }));
    expect(s.band).toBe('highest');
    expect(s.subset).toBe(true);
    expect(s.reasons[0]).toMatch(/inside H's owned files/);
    expect(F.foldScore(task('A', { owned_files: ['src/x/y.js'] }), task('H', { owned_files: ['src/x/'] })).band).toBe('highest');
  });

  it('high: overlap plus the same test pick; medium: overlap with a wider pick', () => {
    const A = task('A', { owned_files: ['src/H.js', 'src/A.js'] });
    const H = task('H', { owned_files: ['src/H.js'] });
    const picks: Record<string, { mode: string; tests: string[] }> = {
      A: { mode: 'some', tests: ['t/h.test.ts'] },
      H: { mode: 'some', tests: ['t/h.test.ts', 't/i.test.ts'] },
    };
    const pickOf = (o: Task) => picks[o.id];
    const high = F.foldScore(A, H, { pickOf });
    expect(high.band).toBe('high');
    expect(high.samePick).toBe(true);
    expect(high.reasons.join(';')).toMatch(/same test pick/);
    picks.A = { mode: 'some', tests: ['t/h.test.ts', 't/a.test.ts'] };
    expect(F.foldScore(A, H, { pickOf }).band).toBe('medium');
    // A host whose pick is the whole suite already runs everything; an item with a full pick widens a partial host.
    picks.H = { mode: 'full', tests: [] };
    expect(F.foldScore(A, H, { pickOf }).band).toBe('high');
    picks.H = { mode: 'some', tests: ['t/h.test.ts'] };
    picks.A = { mode: 'full', tests: [] };
    expect(F.foldScore(A, H, { pickOf }).band).toBe('medium');
    // Without a pick the overlap stays medium.
    expect(F.foldScore(A, H).band).toBe('medium');
  });

  it('medium: same reviewers, project and feature without shared files', () => {
    const extra = { project: 'P', feature: 'f1', labels: ['ui'] };
    const s = F.foldScore(task('A', extra), task('H', extra));
    expect(s.band).toBe('medium');
    expect(s.reasons.join(';')).toMatch(/same reviewers, project P and feature f1/);
    expect(F.foldScore(task('A', extra), task('H', { ...extra, labels: [] })).band).not.toBe('medium');
    expect(F.foldScore(task('A', extra), task('H', { ...extra, feature: 'f2' })).band).not.toBe('medium');
  });

  it('low: shared identifiers in title and mission only; none without any signal', () => {
    const A = task('A', { title: 'Speed up queueLogic.js', mission: 'touch scripts/test-changed.mjs and pulse-check' });
    const H = task('H', { title: 'Split queueLogic.js', mission: 'see scripts/test-changed.mjs' });
    const s = F.foldScore(A, H);
    expect(s.band).toBe('low');
    expect(s.reasons.join(';')).toMatch(/shared names: queuelogic\.js, scripts\/test-changed\.mjs/);
    expect(F.foldScore(task('A', { title: 'One thing' }), task('H', { title: 'Another thing' })).band).toBe('none');
  });
});

describe('foldSuggestions (the best host per waiting item)', () => {
  it('picks the best unblocked host, counts blocked ones and the bands, and never changes the queue', () => {
    const queue = {
      tasks: [
        task('A', { owned_files: ['src/H.js'] }),
        task('H', { owned_files: ['src/H.js', 'src/I.js'] }),
        task('R', { status: 'running', owned_files: ['src/H.js', 'src/I.js', 'src/J.js'] }),
        task('BIG', { owned_files: ['src/H.js'], content_min: 200 }),
        task('LONE', { owned_files: ['src/lone.js'] }),
      ],
    };
    const before = JSON.stringify(queue);
    const s = F.foldSuggestions(queue);
    expect(JSON.stringify(queue)).toBe(before);
    expect(s.waiting).toBe(4);
    const row = (id: string) => s.rows.find((r: { id: string }) => r.id === id);
    // A folds into H (subset), never into the running R.
    expect(row('A')).toMatchObject({ host: 'H', band: 'highest' });
    // BIG fits nobody: its size blocks every host with a fit.
    expect(row('BIG')).toMatchObject({ host: null, band: 'none' });
    expect(row('BIG').blockerCodes.size).toBeGreaterThan(0);
    expect(row('LONE')).toMatchObject({ host: null, band: 'none', blocked: 0 });
    expect(s.counts).toEqual({ highest: 1, high: 0, medium: 1, low: 0, none: 2 });
    expect(F.BAND_ACTION.highest).toBe('fold');
    expect(F.BAND_ACTION.medium).toBe('suggest');
  });
});

describe('fold --suggest (cli/fold.mjs against a copy of the queue)', () => {
  const CLI = pathToFileURL(join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'cli', 'fold.mjs')).href;
  let folder: string;
  // queue.mjs dispatch is wired by the orchestrator (WIRE line), so the module is called as that branch would.
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `await (await import(${JSON.stringify(CLI)})).cmdFold();`, 'queue.mjs', 'fold', ...args],
      {
        env: childEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder, QUEUE_TIME_LOG: join(folder, 'times.jsonl'), ...env }),
        encoding: 'utf8',
      },
    );

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-fold-'));
    const queue = {
      tasks: [
        task('VA-1', { title: 'One', owned_files: ['src/a.js'] }),
        task('VA-2', { title: 'Two', owned_files: ['src/a.js', 'src/b.js'] }),
        task('VA-3', { title: 'Three', owned_files: ['src/c.js'] }),
      ],
    };
    seedQueue(folder, { tasks: queue.tasks.map((t) => ({ domain: 'd', mission: 'm', ...t })) });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('prints host, band and reason per waiting task and the count per band, and leaves queue.json as it was', () => {
    const before = readFileSync(join(folder, 'queue.json'), 'utf8');
    const r = run(['--suggest', '--no-pick'], { QUEUE_ROOT: folder });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/FOLD \(suggest only, nothing changed\): 3 waiting task\(s\)\. Test pick: off \(--no-pick\)/);
    expect(r.stdout).toMatch(/VA-1\s+-> VA-2\s+highest\s+\d+\s+fold: files inside VA-2's owned files/);
    expect(r.stdout).toMatch(/VA-3\s+-\s+none\s+own task \(no fitting host\)/);
    expect(r.stdout).toMatch(/Per band: highest 1, high 0 \(fold by default\), medium 1 \(suggestion\), low 0, none 1 \(own task\)/);
    expect(readFileSync(join(folder, 'queue.json'), 'utf8')).toBe(before);
  });

  it('--json gives the rows; without --suggest it refuses with the usage', () => {
    const r = run(['--suggest', '--json', '--no-pick'], { QUEUE_ROOT: folder });
    const j = JSON.parse(r.stdout);
    expect(j.counts.highest).toBe(1);
    expect(j.rows.find((x: { id: string }) => x.id === 'VA-1')).toMatchObject({ host: 'VA-2', band: 'highest' });
    const bare = run([], { QUEUE_ROOT: folder });
    expect(bare.status).not.toBe(0);
    expect(bare.stderr + bare.stdout).toMatch(/fold --suggest/);
  });

  it('a task without a client folds into one for the client that hosts the orchestrator, and not into another\'s', () => {
    const file = join(folder, 'queue.json');
    const queue = JSON.parse(readFileSync(file, 'utf8'));
    queue.tasks.find((t: { id: string }) => t.id === 'VA-2').client = 'codex';
    writeFileSync(file, JSON.stringify(queue));
    const hostOf = (env: Record<string, string>) =>
      JSON.parse(run(['--suggest', '--json', '--no-pick'], { QUEUE_ROOT: folder, ...env }).stdout).rows.find((x: { id: string }) => x.id === 'VA-1').host ?? null;
    expect([hostOf({ RAVENSEAT_HOST: 'codex' }), hostOf({})]).toEqual(['VA-2', null]);
  });

  it('the test pick comes from scripts/test-changed.mjs in this repo (and is off in a repo without it)', () => {
    const code =
      `const m = await import(${JSON.stringify(CLI)});` +
      `const here = await m.pickFor(process.argv[1]);` +
      `const none = await m.pickFor(process.argv[2]);` +
      `const p = here.pickOf({ id: 'X', owned_files: ['plugin/scripts/orchestrator/lib/logic/fold.js'] });` +
      `console.log(JSON.stringify({ why: here.why, mode: p.mode, has: p.tests.includes('tests/orchestrator/lib/__tests__/fold.test.ts'), off: none.why }));`;
    const repo = join(__dirname, '..', '..', '..', '..');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, repo, folder], {
      env: childEnv({ QUEUE_FOLDER: folder, QUEUE_GIT: folder }),
      encoding: 'utf8',
    });
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toEqual({ why: null, mode: 'some', has: true, off: 'no scripts/test-changed.mjs in this repo' });
  }, 60_000);
});
