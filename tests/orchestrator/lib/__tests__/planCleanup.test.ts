// =============================================================
// planCleanup.test.ts: the computed verdicts for "Clean up plans" (PC-1, lib/planCleanup.js) and
// `ravenseat plan cleanup --json` through queue.mjs.
//
// What the tests prove, one rule each:
//   - an open linked task gives "in queue" with the ids; all linked tasks done gives "built? close",
//   - a base-branch commit naming the id gives "built? close" with the sha, and "PL-7" does not match "PL-70",
//   - a finding whose files changed after its last report gives "maybe fixed" with the files,
//   - the plan check's dead paths, anchor misses and duplicates become their verdicts,
//   - maturity ready or planned without tasks gives "add-as-task candidate",
//   - no change and no tasks for over STALE_DAYS gives "stale?"; a recent changelog entry or verification resets it,
//   - dropped entries are counted, not listed; the order of the verdicts decides the row, every signal is kept,
//   - the CLI answers with the rows against a queue and a git repo in a temporary folder and writes nothing.
// =============================================================
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { cleanEnv } from '../../__tests__/helpers/runNode';

/** A child's env: cleanEnv() (no QUEUE_* or RAVENSEAT_*) and none of the caller's GIT_* either (HE-1). */
function childEnv(set: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k))));
}

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const C = require('../../../../plugin/scripts/orchestrator/lib/planCleanup.js') as any;
const P = require('../../../../plugin/scripts/orchestrator/lib/queuePlan.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const NOW = new Date('2026-12-11T12:00:00.000Z');
const RECENT = '2026-12-10T12:00:00.000Z';
const OLD = '2026-10-01T12:00:00.000Z';
const entry = (id: string, own: object = {}) => ({ id, title: `Plan ${id}`, priority: 'later', maturity: 'idea', created: RECENT, ...own });
const reg = (entries: object[], changelog: object[] = []) => ({ entries, changelog });
const task = (id: string, plan: string, status: string) => ({ id, plan, status });
const row = (r: { rows: { id: string }[] }, id: string) => r.rows.find((x) => x.id === id) as any;
const run = (entries: object[], tasks: object[] = [], ctx: object = {}) => C.cleanup(reg(entries), { tasks }, { now: NOW, ...ctx });

describe('plan cleanup verdicts', () => {
  it('an open linked task gives in-queue with the ids', () => {
    const r = run([entry('PL-1')], [task('A-1', 'PL-1', 'done'), task('A-2', 'PL-1', 'running')]);
    const x = row(r, 'PL-1');
    expect(x.verdict).toBe('in-queue');
    expect(x.evidence).toContain('A-2 running');
    expect(x.action).toBeNull();
  });

  it('all linked tasks done gives built-close; a cancelled one does not count', () => {
    const r = run([entry('PL-1')], [task('A-1', 'PL-1', 'done'), task('A-2', 'PL-1', 'cancelled')]);
    const x = row(r, 'PL-1');
    expect(x.verdict).toBe('built-close');
    expect(x.label).toBe('built? close');
    expect(x.evidence).toContain('A-1');
    expect(x.action).toBe('close');
  });

  it('a commit naming the id gives built-close with the sha, as a whole word only', () => {
    const commits = [
      { sha: 'aaa1111', subject: 'feat: PL-70 something else' },
      { sha: 'bbb2222', subject: 'fix(PL-7): the thing' },
    ];
    expect(C.commitNaming(['PL-7'], commits).sha).toBe('bbb2222');
    expect(C.commitNaming(['PL-7'], [commits[0]])).toBeNull();
    expect(C.commitNaming(['PL-7'], [{ sha: 'c', subject: 'XPL-7 done' }])).toBeNull();
    const r = run([entry('PL-7')], [], { commits });
    expect(row(r, 'PL-7').verdict).toBe('built-close');
    expect(row(r, 'PL-7').evidence).toContain('bbb2222');
  });

  it('a commit naming a merged id counts for the entry', () => {
    const r = run([entry('PL-1', { merged_from: ['PL-OLD'] })], [], { commits: [{ sha: 'ccc', subject: 'done PL-OLD' }] });
    expect(row(r, 'PL-1').verdict).toBe('built-close');
  });

  it('finding files changed after the last report give maybe-fixed with the files', () => {
    const calls: [string[], string][] = [];
    const changedSince = (files: string[], since: string) => {
      calls.push([files, since]);
      return ['src/a.js'];
    };
    const e = entry('PL-F', { finding: { files: ['src/a.js', 'src/b.js'], last: RECENT } });
    const x = row(run([e], [], { changedSince }), 'PL-F');
    expect(x.verdict).toBe('maybe-fixed');
    expect(x.evidence).toContain('1 of 2');
    expect(x.evidence).toContain('src/a.js');
    expect(calls).toEqual([[['src/a.js', 'src/b.js'], RECENT]]);
    expect(row(run([e], [], { changedSince: () => [] }), 'PL-F').verdict).toBe('ok');
  });

  it('dead paths, anchor misses and duplicates from the plan check become verdicts', () => {
    const check = {
      dead_paths: [{ id: 'PL-D', path: 'plans/gone.md' }],
      anchor_misses: [{ id: 'PL-A', path: 'plans/x.md', anchor: '## Nope' }],
      duplicates: [{ ids: ['PL-U', 'PL-V'], reason: 'nearly identical titles' }],
    };
    const r = run([entry('PL-D'), entry('PL-A'), entry('PL-U'), entry('PL-V')], [], { check });
    expect(row(r, 'PL-D').verdict).toBe('dead-path');
    expect(row(r, 'PL-D').evidence).toContain('plans/gone.md');
    expect(row(r, 'PL-A').verdict).toBe('anchor-miss');
    expect(row(r, 'PL-A').evidence).toContain('## Nope');
    expect(row(r, 'PL-U').verdict).toBe('duplicate');
    expect(row(r, 'PL-U').evidence).toContain('PL-V');
    expect(row(r, 'PL-V').evidence).toContain('PL-U');
  });

  it('ready or planned without tasks is an add-as-task candidate; idea is not', () => {
    const r = run([entry('PL-R', { maturity: 'ready' }), entry('PL-P', { maturity: 'planned' }), entry('PL-I')]);
    expect(row(r, 'PL-R').verdict).toBe('add-task');
    expect(row(r, 'PL-P').action).toBe('add-task');
    expect(row(r, 'PL-I').verdict).toBe('ok');
    const linked = run([entry('PL-R', { maturity: 'ready' })], [task('T-1', 'PL-R', 'waiting')]);
    expect(row(linked, 'PL-R').verdict).toBe('in-queue');
  });

  it('no change and no tasks for over STALE_DAYS gives stale; a recent changelog entry or verification resets it', () => {
    expect(P.STALE_DAYS).toBe(30);
    const old = entry('PL-S', { created: OLD });
    const x = row(run([old]), 'PL-S');
    expect(x.verdict).toBe('stale');
    expect(x.evidence).toContain('2026-10-01');
    expect(x.action).toBe('keep');
    const touched = C.cleanup(reg([old], [{ at: RECENT, changes: [{ id: 'PL-S' }] }]), { tasks: [] }, { now: NOW });
    expect(row(touched, 'PL-S').verdict).toBe('ok');
    expect(row(run([{ ...old, verified: { date: '2026-12-01' } }]), 'PL-S').verdict).toBe('ok');
    expect(row(run([old], [task('T-1', 'PL-S', 'done')]), 'PL-S').verdict).toBe('built-close');
    expect(C.lastTouched({ id: 'PL-S', created: OLD, finding: { last: RECENT } }, reg([]))).toBe(RECENT);
  });

  it('dropped entries are counted, not listed; the first verdict wins and all signals are kept', () => {
    const e = entry('PL-M', { maturity: 'planned', created: OLD });
    const r = run([e, entry('PL-X', { priority: 'drop' })], [], { check: { dead_paths: [{ id: 'PL-M', path: 'p.md' }] } });
    expect(r.dropped).toBe(1);
    expect(r.rows.map((x: { id: string }) => x.id)).toEqual(['PL-M']);
    const x = row(r, 'PL-M');
    expect(x.verdict).toBe('dead-path');
    expect(x.signals.map((s: { verdict: string }) => s.verdict)).toEqual(['dead-path', 'add-task', 'stale']);
    expect(r.counts['dead-path']).toBe(1);
  });

  it('rows are sorted by verdict order', () => {
    const r = run([entry('PL-O'), entry('PL-Q')], [task('T', 'PL-Q', 'review')]);
    expect(r.rows.map((x: { id: string }) => x.id)).toEqual(['PL-Q', 'PL-O']);
  });
});

describe('ravenseat plan cleanup (CLI)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const git = (cwd: string, args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv(),
    });

  it('answers with the verdicts from the queue, the plan check and the base branch, and writes nothing', () => {
    const folder = mkdtempSync(join(tmpdir(), 'plan-cleanup-'));
    try {
      git(folder, ['init', '-q', '-b', 'main']);
      writeFileSync(join(folder, 'README.md'), 'x\n');
      git(folder, ['add', 'README.md']);
      git(folder, ['commit', '-q', '-m', 'fix: PL-C is built']);
      const projects = { p: { title: 'P', area: 'a' } };
      writeFileSync(
        join(folder, 'queue.json'),
        JSON.stringify({ tasks: [{ id: 'Q-1', title: 'Q', status: 'waiting', plan: 'PL-Q' }], resolved: [], projects, areas: { a: { title: 'A' } }, question: {} }),
      );
      mkdirSync(join(folder, 'plans'));
      const r = P.emptyRegister('2026-12-01T09:00:00.000Z');
      for (const [id, sources] of [
        ['PL-C', []],
        ['PL-Q', []],
        ['PL-D', [{ path: 'plans/gone.md' }]],
      ] as [string, object[]][]) {
        const s = P.newEntry(
          r,
          { id, title: `Entry ${id}`, project: 'p', priority: 'later', priority_reason: 'Rule 8.', maturity: 'idea', sources },
          { role: 'agent', projects, question: {} },
        );
        if (s.error.length) throw new Error(s.error.join('; '));
      }
      const plans = JSON.stringify(r);
      writeFileSync(join(folder, 'plans.json'), plans);
      const env: Record<string, string | undefined> = {
        ...process.env,
        QUEUE_FOLDER: folder,
        QUEUE_GIT: folder,
        QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        QUEUE_PLAN_SOURCE_ROOT: folder,
      };
      delete env.QUEUE_CONFIG;
      const out = execFileSync(process.execPath, [QUEUE_MJS, 'plan', 'cleanup', '--json'], { env, encoding: 'utf8' });
      const a = JSON.parse(out.trim().split('\n').pop() ?? 'null');
      expect(a.ok).toBe(true);
      const v = Object.fromEntries(a.rows.map((x: { id: string; verdict: string }) => [x.id, x.verdict]));
      expect(v).toEqual({ 'PL-C': 'built-close', 'PL-Q': 'in-queue', 'PL-D': 'dead-path' });
      expect(readFileSync(join(folder, 'plans.json'), 'utf8')).toBe(plans);
      const text = execFileSync(process.execPath, [QUEUE_MJS, 'plan', 'cleanup'], { env, encoding: 'utf8' });
      expect(text).toContain('built? close (1)');
      expect(text).toContain('PL-D: source missing: plans/gone.md');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);
});
