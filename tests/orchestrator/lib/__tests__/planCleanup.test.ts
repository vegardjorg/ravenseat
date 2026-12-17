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
//   - the CLI answers with the rows against a queue and a git repo in a temporary folder and writes nothing,
//   - Ask an agent (PC-4): a recorded COVERED gives "built? close", PARTLY or NOT COVERED gives "add-as-task candidate"
//     over the guessed built, an old verdict stops counting, ASK- tasks are never work, and the board's mission
//     template (plans/cleanup.js) names the same words and id prefix the lib reads back.
// =============================================================
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { cleanEnvNoGit } from '../../__tests__/helpers/runNode';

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

describe('Ask an agent: the verdict read back (PC-4)', () => {
  const verified = (findings: string, date = '2026-12-11') => ({ verified: { date, by: 'agent', findings, commit: 'abc1234' } });

  it('agentVerdict reads the three verdict words and nothing else', () => {
    expect(C.AGENT_WORDS).toEqual(['COVERED', 'PARTLY', 'NOT COVERED']);
    const v = C.agentVerdict(entry('PL-1', verified('COVERED: all of it. Evidence: src/a.js:12')));
    expect(v).toEqual({ word: 'COVERED', text: 'all of it. Evidence: src/a.js:12', date: '2026-12-11', commit: 'abc1234' });
    expect(C.agentVerdict(entry('PL-1', verified('not  covered - nothing in src/')))?.word).toBe('NOT COVERED');
    expect(C.agentVerdict(entry('PL-1', verified('Partly: the CLI only')))?.word).toBe('PARTLY');
    expect(C.agentVerdict(entry('PL-1', verified('Kept at plan cleanup on the board: the owner reviewed it.')))).toBeNull();
    expect(C.agentVerdict(entry('PL-1', verified('COVEREDNESS unknown')))).toBeNull();
    expect(C.agentVerdict(entry('PL-1'))).toBeNull();
  });

  it('COVERED gives built-close with the agent evidence', () => {
    const x = row(run([entry('PL-1', verified('COVERED: built. Evidence: src/a.js:12'))]), 'PL-1');
    expect(x.verdict).toBe('built-close');
    expect(x.action).toBe('close');
    expect(x.evidence).toBe('agent check 2026-12-11: COVERED: built. Evidence: src/a.js:12');
  });

  it('PARTLY or NOT COVERED gives add-task and outweighs done tasks and a commit subject', () => {
    const e = entry('PL-1', verified('NOT COVERED: looked in src/ and lib/'));
    const done = { ...task('A-1', 'PL-1', 'done'), done: '2026-12-10T10:00:00.000Z' };
    const x = row(run([e], [done], { commits: [{ sha: 'fff', subject: 'feat(PL-1): done' }] }), 'PL-1');
    expect(x.verdict).toBe('add-task');
    expect(x.action).toBe('add-task');
    expect(x.evidence).toContain('agent check 2026-12-11: NOT COVERED: looked in src/');
    expect(x.signals.map((s: { verdict: string }) => s.verdict)).not.toContain('built-close');
    const partly = row(run([entry('PL-2', verified('PARTLY: the CLI, not the board'))]), 'PL-2');
    expect(partly.verdict).toBe('add-task');
  });

  it('a verdict older than the last finished work task no longer counts', () => {
    const e = entry('PL-1', verified('NOT COVERED: nothing yet', '2026-12-01'));
    const done = { ...task('A-1', 'PL-1', 'done'), done: '2026-12-05T10:00:00.000Z' };
    const x = row(run([e], [done]), 'PL-1');
    expect(x.verdict).toBe('built-close');
    expect(x.evidence).toContain('all 1 linked task(s) done');
  });

  // B7-DOCTOR-PERF-WIN: the dates were cut to the day, so work finished later the same day kept the stale verdict.
  it('same day: work finished after the verification makes it stale, work finished before keeps it; bare dates as before', () => {
    const e = entry('PL-1', verified('NOT COVERED: nothing yet', '2026-12-05T09:00:00.000Z'));
    const later = { ...task('A-1', 'PL-1', 'done'), done: '2026-12-05T10:00:00.000Z' };
    const earlier = { ...task('A-1', 'PL-1', 'done'), done: '2026-12-05T08:00:00.000Z' };
    expect(C.agentVerdict(e, [later])).toBeNull();
    expect(C.agentVerdict(e, [earlier])?.word).toBe('NOT COVERED');
    const bare = entry('PL-1', verified('NOT COVERED: nothing yet', '2026-12-05'));
    expect(C.agentVerdict(bare, [later])?.word).toBe('NOT COVERED');
    expect(C.agentVerdict(bare, [{ ...later, done: '2026-12-06T01:00:00.000Z' }])).toBeNull();
  });

  it('an ASK- task shows as in queue while open and never counts as work', () => {
    expect(C.isAskTask({ id: 'ASK-1' })).toBe(true);
    expect(C.isAskTask({ id: 'TASK-1' })).toBe(false);
    const open = row(run([entry('PL-1')], [task('ASK-1', 'PL-1', 'proposed')]), 'PL-1');
    expect(open.verdict).toBe('in-queue');
    expect(open.evidence).toContain('ASK-1 proposed');
    // Done, it does not make the entry built, and a ready entry is still an add-as-task candidate.
    const done = row(run([entry('PL-R', { maturity: 'ready' })], [task('ASK-R', 'PL-R', 'done')]), 'PL-R');
    expect(done.verdict).toBe('add-task');
    expect(done.signals.map((s: { verdict: string }) => s.verdict)).not.toContain('built-close');
    // An open ASK- task does not stop a commit subject from counting (in-queue still wins the row).
    const r = run([entry('PL-C')], [task('ASK-C', 'PL-C', 'waiting')], { commits: [{ sha: 'ddd', subject: 'fix(PL-C)' }] });
    expect(row(r, 'PL-C').signals.map((s: { verdict: string }) => s.verdict)).toEqual(['in-queue', 'built-close']);
  });

  describe('the board side (queue-board/plans/cleanup.js)', () => {
    const CLEANUP_JS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'plans', 'cleanup.js');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w: any = {};
    new Function('window', readFileSync(CLEANUP_JS, 'utf8'))(w);
    const U = w.QueuePlanCleanup;
    const r1 = { id: 'PL-FINDING-3', title: 'Lock the gate', verdict: 'stale', label: 'stale?', evidence: 'no change for 40 days' };

    it('uses the same id prefix and verdict words as lib/planCleanup.js', () => {
      expect(U.ASK_PREFIX).toBe(C.ASK_PREFIX);
      expect(U.AGENT_WORDS).toEqual([...C.AGENT_WORDS]);
    });

    it('askForm is a proposed read-only U task with the verdict line the orchestrator records', () => {
      const f = U.askForm(r1);
      expect(f).toMatchObject({ id: 'ASK-FINDING-3', class: 'U', domain: 'plans', files: '' });
      expect(f.title).toBe('Ask an agent: does the code cover PL-FINDING-3?');
      expect(f.mission).toContain('ravenseat plan get PL-FINDING-3');
      expect(f.mission).toContain('ravenseat plan verify PL-FINDING-3 --findings');
      expect(f.mission).toContain('PLAN-VERIFY PL-FINDING-3 | <VERDICT>:');
      expect(f.mission).toContain('file:line');
      for (const word of C.AGENT_WORDS) expect(f.mission).toContain(word);
      expect(U.request('ask', [r1])).toEqual({ path: '/api/plan-to-task', body: { plan: 'PL-FINDING-3', form: f } });
      expect(U.askId(`PL-${'X'.repeat(60)}`).length).toBeLessThanOrEqual(41);
    });

    it('a verdict line in the template format reads back through agentVerdict', () => {
      const line = 'PLAN-VERIFY PL-FINDING-3 | PARTLY: the CLI only. Evidence: cli/a.mjs:4';
      const findings = line.split(' | ')[1];
      const x = row(run([entry('PL-FINDING-3', verified(findings))]), 'PL-FINDING-3');
      expect(x.verdict).toBe('add-task');
      expect(U.canAsk(x)).toBe(false);
    });

    /** A fake board: the cleanup state and a POST that refuses the ids in `taken` the way `add --dry` does. */
    function board(rows: object[], taken: Set<string>, archived = new Set<string>()) {
      const st: any = { selected: new Set(), data: { rows }, busy: false, preview: null }; // eslint-disable-line @typescript-eslint/no-explicit-any
      const posted: string[] = [];
      const h = {
        cleanup: () => st,
        setCleanup: (c: object) => Object.assign(st, c),
        post: async (_path: string, body: { form: { id: string } }) => {
          const id = body.form.id;
          posted.push(id);
          if (taken.has(id)) return { ok: true, dry: true, changed: null, error: [`${id}: id ${id} already exists`], can: false };
          if (archived.has(id))
            return { ok: true, dry: true, changed: null, error: [`${id}: the id belongs to an archived task (done; x)`], can: false };
          return { ok: true, dry: true, changed: 'v7', error: [], can: true };
        },
      };
      return { h, st, posted };
    }

    it('askId adds a suffix within 41 characters; idTaken reads the queue and archive refusals', () => {
      expect(U.askId('PL-FINDING-3', 2)).toBe('ASK-FINDING-3-2');
      const long = `PL-${'X'.repeat(60)}`;
      expect(U.askId(long, 3).length).toBeLessThanOrEqual(41);
      expect(U.askId(long, 3).endsWith('-3')).toBe(true);
      expect(U.idTaken({ can: false, error: ['ASK-A: id ASK-A already exists'] }, 'ASK-A')).toBe(true);
      expect(U.idTaken({ can: false, error: ['ASK-A: the id belongs to an archived task (done)'] }, 'ASK-A')).toBe(true);
      expect(U.idTaken({ can: false, error: ['ASK-A: id ASK-A already exists'] }, 'ASK-A-2')).toBe(false);
      expect(U.idTaken({ can: false, error: ['Mission is missing'] }, 'ASK-A')).toBe(false);
      expect(U.idTaken({ can: true, error: [] }, 'ASK-A')).toBe(false);
    });

    it('a second ask for the same entry previews the next free id (queue and archive)', async () => {
      const b = board([r1], new Set(['ASK-FINDING-3']), new Set(['ASK-FINDING-3-2']));
      await U.preview(b.h, 'ask', ['PL-FINDING-3']);
      expect(b.posted).toEqual(['ASK-FINDING-3', 'ASK-FINDING-3-2', 'ASK-FINDING-3-3']);
      expect(b.st.preview.body.form.id).toBe('ASK-FINDING-3-3');
      expect(b.st.preview.can).toBe(true);
      expect(b.st.preview.changed).toBe('v7');
    });

    it('two long plan ids cut to the same id: the second gets a suffix', async () => {
      const a = { ...r1, id: `PL-${'A'.repeat(50)}-ONE` };
      const c = { ...r1, id: `PL-${'A'.repeat(50)}-TWO` };
      expect(U.askId(a.id)).toBe(U.askId(c.id));
      const b = board([a, c], new Set([U.askId(a.id)]));
      await U.preview(b.h, 'ask', [c.id]);
      expect(b.st.preview.body.form.id).toBe(U.askId(c.id, 2));
      expect(b.st.preview.body.form.id.length).toBeLessThanOrEqual(41);
      expect(b.st.preview.can).toBe(true);
    });

    it('stops after nine tries and shows the refusal', async () => {
      const all = new Set(['ASK-FINDING-3', ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `ASK-FINDING-3-${n}`)]);
      const b = board([r1], all);
      await U.preview(b.h, 'ask', ['PL-FINDING-3']);
      expect(b.posted.length).toBe(9);
      expect(b.st.preview.can).toBe(false);
      expect(b.st.preview.error[0]).toContain('already exists');
    });

    it('offers Ask only where the code question matters', () => {
      for (const v of ['built-close', 'maybe-fixed', 'add-task', 'stale', 'ok']) expect(U.canAsk({ ...r1, verdict: v })).toBe(true);
      for (const v of ['in-queue', 'dead-path', 'anchor-miss', 'duplicate']) expect(U.canAsk({ ...r1, verdict: v })).toBe(false);
    });
  });
});

describe('ravenseat plan cleanup (CLI)', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  const git = (cwd: string, args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: cleanEnvNoGit(),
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
