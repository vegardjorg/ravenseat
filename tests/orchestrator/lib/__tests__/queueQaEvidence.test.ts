// =============================================================
// queueQaEvidence.test.ts: evidence in the QA entry (lib/queueLogic.js + `queue.mjs qa evidence|auto`).
//
// A track writes `EVIDENCE <type>[=<ref>]` in track-result.md and `receive` stores it; `qa evidence` sets it by hand, the QA
// list is split into what the owner looks at, a manual round and auto entries, and `qa auto --run` closes the auto
// entries whose configured command is green. The types and the command are config().qa (queue.config.json) with the
// generic defaults screenshot, test and manual. The rules are asserted where they are enforced: the pure functions,
// and queue.mjs against a temporary data folder (QUEUE_FOLDER) with its own queue.config.json (QUEUE_CONFIG).
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

type Evidence = { type: string; ref: string[] };
type Task = {
  id: string;
  title?: string;
  domain: string;
  class: 'K' | 'D' | 'D+' | 'U';
  status: string;
  mission?: string;
  labels?: string[];
  project?: string;
  feature?: string;
  qa_status?: string;
  qa_ok?: string;
  qa_ok_by?: string;
  qa_note?: string;
  evidence?: Evidence;
  remarks?: string[];
  done?: string;
  qa_auto?: QaAuto;
};
type Queue = { tasks: Task[]; projects?: Record<string, { title?: string }> };
type Group = { pid: string; features: { feature: string; tasks: Task[] }[] };
type Qa = {
  evidenceTypes: string[];
  autoTypes: string[];
  manualTypes: string[];
  autoCommand: string | Record<string, string> | null;
  evidenceLabels: string[];
  auto: 'offer' | 'auto' | 'off';
};
type QaAuto = { state: string; reason: string; at: string; done: string | null };
type Outcome = { error: string } | { closed: boolean; unverified?: boolean };

const L = require('../../../../plugin/scripts/orchestrator/lib/queueLogic.js') as {
  qaConfig: (qa?: unknown) => Qa;
  validateEvidence: (e: unknown, qa?: Qa) => string[];
  parseEvidence: (t: string | null, qa?: Qa) => null | { error: string } | { evidence: Evidence };
  evidenceRequired: (o: Task, qa?: Qa) => boolean;
  evidenceWarning: (x: { o: Task; evidence?: Evidence | null; evidenceError?: string | null }, qa?: Qa) => string | null;
  evidenceText: (e: Evidence | null | undefined, qa?: Qa) => string;
  qaSplit: (queue: Queue, qa?: Qa) => { look: Group[]; manual: Task[]; auto: Task[]; unverified: Task[] };
  evidenceCommand: (o: Task, qa?: Qa) => { command: string } | { error: string };
  qaAutoOutcome: (
    queue: Queue,
    id: string,
    green: boolean,
    now?: string,
    qa?: Qa,
    opt?: { reason?: string | null; again?: boolean },
  ) => Outcome;
  setStatus: (o: Task, s: string, now?: string) => { qa?: boolean; error?: string };
  validate: (o: Task, all: Task[]) => string[];
};
// The qa.auto helpers are not in the queueLogic.js facade: owner.mjs and the merge and pulse wiring require evidence.js.
const E = require('../../../../plugin/scripts/orchestrator/lib/logic/evidence.js') as {
  qaUnverified: (o: Task) => boolean;
  qaAutoSummary: (approved: string[], left: string[]) => string;
  qaAutoOffer: (queue: Queue, qa?: Qa, cli?: string) => string | null;
  qaAfterMerge: (queue: Queue, opt?: { qa?: Qa; cli?: string }) => { line: string | null; run: boolean };
  qaPulseLine: (queue: Queue, qa?: Qa, cli?: string) => string | null;
  qaUnverifiedLine: (queue: Queue, qa?: Qa, cli?: string) => string | null;
};

const ISO = '2026-10-28T10:00:00.000Z';
const QA = L.qaConfig(null);
const task = (over: Partial<Task> = {}): Task => ({
  id: 'V-1',
  title: 'New screen',
  domain: 'client',
  class: 'K',
  status: 'done',
  mission: 'x',
  labels: ['visual'],
  qa_status: 'waiting',
  ...over,
});

describe('the defaults in config().qa', () => {
  it('are generic: screenshot, test and manual, test is automatic, no command, the label visual', () => {
    expect(QA).toEqual({
      evidenceTypes: ['screenshot', 'test', 'manual'],
      autoTypes: ['test'],
      manualTypes: ['manual'],
      autoCommand: null,
      evidenceLabels: ['visual'],
      auto: 'offer',
    });
    // The same defaults as queueConfig.STANDARD (the file the projects edit), so a default missing there is red.
    expect({ ...require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js').STANDARD.qa }).toEqual(QA);
  });

  it('qa.auto: offer, auto or off; anything else falls back to offer', () => {
    expect(L.qaConfig({ auto: 'auto' }).auto).toBe('auto');
    expect(L.qaConfig({ auto: 'off' }).auto).toBe('off');
    expect(L.qaConfig({ auto: 'sometimes' }).auto).toBe('offer');
    expect(L.qaConfig({ auto: null }).auto).toBe('offer');
  });

  it('own types replace the lists; a broken value falls back to the default', () => {
    const own = L.qaConfig({ evidenceTypes: ['flow', 'probe'], autoTypes: ['probe'], manualTypes: 'x' });
    expect(own.evidenceTypes).toEqual(['flow', 'probe']);
    expect(own.manualTypes).toEqual(['manual']);
    expect(L.parseEvidence('EVIDENCE probe=rls_tasks', own)).toEqual({ evidence: { type: 'probe', ref: ['rls_tasks'] } });
    expect(L.parseEvidence('EVIDENCE screenshot', own)).toMatchObject({ error: expect.stringMatching(/flow, probe/) });
  });
});

describe('the EVIDENCE line', () => {
  it('reads the type and the refs, with or without colon, bullet and backticks', () => {
    expect(L.parseEvidence('RESULT status=DONE\nEVIDENCE test=src/a.test.ts,src/b.test.ts\n')).toEqual({
      evidence: { type: 'test', ref: ['src/a.test.ts', 'src/b.test.ts'] },
    });
    expect(L.parseEvidence('- EVIDENCE: screenshot=/settings')).toEqual({
      evidence: { type: 'screenshot', ref: ['/settings'] },
    });
    expect(L.parseEvidence('`EVIDENCE screenshot`')).toEqual({ evidence: { type: 'screenshot', ref: [] } });
    // A manual type keeps the free text whole (commas and spaces included).
    expect(L.parseEvidence('* EVIDENCE manual=the camera, on a real phone')).toEqual({
      evidence: { type: 'manual', ref: ['the camera, on a real phone'] },
    });
  });

  it('no line gives null; an unknown type, test without a ref and shell characters give an error', () => {
    expect(L.parseEvidence('RESULT status=DONE')).toBeNull();
    expect(L.parseEvidence(null)).toBeNull();
    expect(L.parseEvidence('EVIDENCE photo')).toMatchObject({ error: expect.stringMatching(/screenshot, test, manual/) });
    expect(L.parseEvidence('EVIDENCE test')).toMatchObject({ error: expect.stringMatching(/needs a ref/) });
    expect(L.parseEvidence('EVIDENCE test=a.test.ts;rm -rf x')).toMatchObject({
      error: expect.stringMatching(/must be a path or a name/),
    });
  });

  it('the field evidence is validated when a task is added or changed', () => {
    expect(L.validate({ ...task(), evidence: { type: 'test', ref: ['a.test.ts'] } }, [])).toEqual([]);
    expect(L.validate({ ...task(), evidence: { type: 'photo', ref: [] } }, []).join(' ')).toMatch(/evidence.type/);
    expect(L.validate({ ...task(), evidence: 'test' as unknown as Evidence }, []).join(' ')).toMatch(/\{ type, ref \}/);
  });

  it('evidenceText for lists', () => {
    expect(L.evidenceText(undefined)).toBe('no evidence');
    expect(L.evidenceText({ type: 'screenshot', ref: [] })).toBe('screenshot');
    expect(L.evidenceText({ type: 'test', ref: ['a.test.ts', 'b.test.ts'] })).toBe('test a.test.ts, b.test.ts');
    expect(L.evidenceText({ type: 'manual', ref: ['the camera'] })).toBe('manual: the camera');
  });
});

describe('the warning in receive', () => {
  it('a task without a label that needs evidence: no warning', () => {
    expect(L.evidenceWarning({ o: task({ labels: [] }) })).toBeNull();
    expect(L.evidenceRequired(task({ labels: ['backend'] }))).toBe(false);
  });

  it('a visual task without an EVIDENCE line gets a warning with the types and the manual command', () => {
    const w = L.evidenceWarning({ o: task() });
    expect(w).toMatch(/V-1 has the label visual, but track-result.md has no EVIDENCE line/);
    expect(w).toMatch(/screenshot=<ref> \| test=<ref> \| manual=<what>/);
    expect(w).toMatch(/ravenseat qa evidence V-1/);
  });

  it('a line, or evidence already stored on the task, is enough', () => {
    expect(L.evidenceWarning({ o: task(), evidence: { type: 'screenshot', ref: [] } })).toBeNull();
    expect(L.evidenceWarning({ o: task({ evidence: { type: 'manual', ref: ['x'] } }) })).toBeNull();
  });

  it('an invalid line gives a warning with the error, also without the label', () => {
    expect(L.evidenceWarning({ o: task({ labels: [] }), evidenceError: 'the EVIDENCE line is invalid: x' })).toMatch(
      /V-1: the EVIDENCE line is invalid: x/,
    );
  });

  it('evidenceLabels from the config: [] never warns, another label does', () => {
    expect(L.evidenceWarning({ o: task() }, L.qaConfig({ evidenceLabels: [] }))).toBeNull();
    expect(L.evidenceWarning({ o: task({ labels: ['ui'] }) }, L.qaConfig({ evidenceLabels: ['ui'] }))).toMatch(/label ui/);
  });
});

describe('the QA list by evidence and automatic closing', () => {
  const queue = (): Queue => ({
    tasks: [
      task({ id: 'S-1', evidence: { type: 'screenshot', ref: ['/x'] } }),
      task({ id: 'S-2' }),
      task({ id: 'M-1', evidence: { type: 'manual', ref: ['push on a phone'] } }),
      task({ id: 'A-1', evidence: { type: 'test', ref: ['src/a.test.ts'] } }),
      task({ id: 'OK-1', qa_status: 'ok', evidence: { type: 'test', ref: ['src/a.test.ts'] } }),
    ],
  });

  it('look (screenshot and without evidence), the manual round and auto', () => {
    const s = L.qaSplit(queue());
    expect(s.look.flatMap((p) => p.features.flatMap((f) => f.tasks.map((o) => o.id)))).toEqual(['S-1', 'S-2']);
    expect(s.manual.map((o) => o.id)).toEqual(['M-1']);
    expect(s.auto.map((o) => o.id)).toEqual(['A-1']);
  });

  it('the command: the configured one with {refs} and {id}, per type, appended without a placeholder, or an error', () => {
    const o = task({ id: 'A-1', evidence: { type: 'test', ref: ['src/a.test.ts', 'src/b.test.ts'] } });
    expect(L.evidenceCommand(o, QA)).toMatchObject({ error: expect.stringMatching(/qa\.autoCommand is not set/) });
    expect(L.evidenceCommand(o, L.qaConfig({ autoCommand: 'npx vitest run {refs} --tag {id}' }))).toEqual({
      command: 'npx vitest run src/a.test.ts src/b.test.ts --tag A-1',
    });
    expect(L.evidenceCommand(o, L.qaConfig({ autoCommand: { test: 'npm test --' } }))).toEqual({
      command: 'npm test -- src/a.test.ts src/b.test.ts',
    });
    expect(L.evidenceCommand(task({ evidence: { type: 'screenshot', ref: [] } }), QA)).toMatchObject({
      error: expect.stringMatching(/no test evidence/),
    });
  });

  it('green closes the entry (qa_ok_by auto); red stays, flagged unverified with a remark', () => {
    const q = queue();
    expect(L.qaAutoOutcome(q, 'A-1', false, ISO)).toEqual({ closed: false, unverified: true });
    const a = q.tasks.find((o) => o.id === 'A-1')!;
    expect(a.qa_status).toBe('waiting');
    expect(a.remarks).toEqual([`${ISO} QA auto red (red), left for manual QA: test src/a.test.ts`]);
    // Flagged: never closed without --again.
    expect(L.qaAutoOutcome(q, 'A-1', true, ISO)).toMatchObject({ error: expect.stringMatching(/--again/) });
    expect(a.qa_status).toBe('waiting');
    expect(L.qaAutoOutcome(q, 'A-1', true, ISO, QA, { again: true })).toEqual({ closed: true });
    expect(a).toMatchObject({ qa_status: 'ok', qa_ok: ISO, qa_ok_by: 'auto', qa_note: 'green test src/a.test.ts' });
    expect(a.qa_auto).toBeUndefined();
    expect(L.qaAutoOutcome(q, 'A-1', true, ISO)).toMatchObject({ error: expect.stringMatching(/not waiting on QA/) });
    expect(L.qaAutoOutcome(q, 'S-1', true, ISO)).toMatchObject({ error: expect.stringMatching(/no test evidence/) });
    expect(L.qaAutoOutcome(q, 'NONE', true, ISO)).toMatchObject({ error: 'unknown task NONE' });
  });

  it('the evidence comes along when the task is done and lands in the QA list', () => {
    const o = task({ status: 'review', qa_status: undefined, evidence: { type: 'test', ref: ['a.test.ts'] } });
    expect(L.setStatus(o, 'done', ISO).qa).toBe(true);
    expect(L.qaSplit({ tasks: [o] }).auto.map((x) => x.id)).toEqual(['V-1']);
  });
});

// ---- QA-OFFER-1: qa.auto offer | auto | off, the unverified flag and the summary line --------------------------------
describe('qa.auto: the offer, the unverified flag and the summary', () => {
  const autoCommand = 'npx vitest run {refs}';
  const QA = L.qaConfig({ autoCommand });
  const ev = { type: 'test', ref: ['src/a.test.ts'] };
  const queue = (): Queue => ({
    tasks: [
      task({ id: 'A-1', evidence: ev, done: ISO }),
      task({ id: 'A-2', evidence: ev, done: ISO }),
      task({ id: 'S-1', evidence: { type: 'screenshot', ref: [] } }),
    ],
  });

  it('offer (the default) gives the one line and runs nothing; auto asks for the run; off is silent', () => {
    expect(QA.auto).toBe('offer');
    expect(E.qaAfterMerge(queue(), { qa: QA })).toEqual({
      line: '2 QA entries can be checked automatically: ravenseat qa auto --run',
      run: false,
    });
    expect(E.qaAfterMerge(queue(), { qa: L.qaConfig({ auto: 'auto', autoCommand }) })).toEqual({ line: null, run: true });
    expect(E.qaAfterMerge(queue(), { qa: L.qaConfig({ auto: 'off', autoCommand }) })).toEqual({ line: null, run: false });
    // Nothing waiting with auto evidence: no line and no run in any mode.
    const none: Queue = { tasks: [task({ id: 'S-1' })] };
    expect(E.qaAfterMerge(none, { qa: QA })).toEqual({ line: null, run: false });
    expect(E.qaAfterMerge(none, { qa: L.qaConfig({ auto: 'auto', autoCommand }) })).toEqual({ line: null, run: false });
    expect(E.qaAutoOffer({ tasks: [task({ evidence: ev })] }, QA, 'cq')).toBe(
      '1 QA entry can be checked automatically: cq qa auto --run',
    );
  });

  it('no command for the entry (null, empty, or none for its type): nothing is offered and nothing runs', () => {
    for (const none of [null, '', '  ', {}, { manual: 'node x' }]) {
      const why = JSON.stringify(none);
      expect(E.qaAfterMerge(queue(), { qa: L.qaConfig({ autoCommand: none }) }), why).toEqual({ line: null, run: false });
      expect(E.qaAfterMerge(queue(), { qa: L.qaConfig({ auto: 'auto', autoCommand: none }) }), why).toEqual({ line: null, run: false });
    }
    const badRef = task({ id: 'B-1', evidence: { type: 'test', ref: [] } });
    expect(E.qaAutoOffer({ tasks: [...queue().tasks, badRef] }, QA)).toMatch(/^2 QA entries/);
  });

  it('a red or timed-out run flags the entry with reason and time; qaSplit keeps it out of auto from then on', () => {
    const q = queue();
    L.qaAutoOutcome(q, 'A-1', false, ISO, QA, { reason: 'timed out after 900 s' });
    const a = q.tasks.find((o) => o.id === 'A-1')!;
    expect(a.qa_auto).toEqual({ state: 'unverified', reason: 'timed out after 900 s', at: ISO, done: ISO });
    expect(a.qa_status).toBe('waiting');
    const s = L.qaSplit(q);
    expect(s.auto.map((o) => o.id)).toEqual(['A-2']);
    expect(s.unverified.map((o) => o.id)).toEqual(['A-1']);
    // The offer counts only what a run would check.
    expect(E.qaAutoOffer(q, QA)).toMatch(/^1 QA entry can be checked/);
  });

  it('never: a flagged entry closed or rechecked without --again; a new merge (a new done time) clears the flag', () => {
    const q = queue();
    L.qaAutoOutcome(q, 'A-1', false, ISO, QA, { reason: 'exit 1' });
    const a = q.tasks.find((o) => o.id === 'A-1')!;
    expect(L.qaAutoOutcome(q, 'A-1', true, ISO, QA)).toMatchObject({ error: expect.stringMatching(/exit 1.*--again/) });
    expect(L.qaAutoOutcome(q, 'A-1', false, ISO, QA)).toMatchObject({ error: expect.stringMatching(/--again/) });
    expect(a.qa_status).toBe('waiting');
    expect(a.remarks).toHaveLength(1);
    // A new merge of the task: set done writes a new done time, so the old flag no longer counts.
    a.done = '2026-10-29T10:00:00.000Z';
    expect(E.qaUnverified(a)).toBe(false);
    expect(L.qaSplit(q).auto.map((o) => o.id)).toEqual(['A-1', 'A-2']);
    expect(L.qaAutoOutcome(q, 'A-1', true, ISO, QA)).toEqual({ closed: true });
  });

  it('the summary names the approved count and the ids left for manual QA; the pulse line shows the unverified count', () => {
    expect(E.qaAutoSummary(['A-2'], ['A-1', 'R-1'])).toBe('1 approved, 2 left for manual QA: A-1, R-1');
    expect(E.qaAutoSummary(['A-1'], [])).toBe('1 approved, 0 left for manual QA');
    const q = queue();
    L.qaAutoOutcome(q, 'A-1', false, ISO, QA, { reason: 'exit 1' });
    expect(E.qaPulseLine(q, QA)).toBe(
      '1 QA entry can be checked automatically: ravenseat qa auto --run · 1 QA entry was not verified automatically, left for manual QA: ravenseat qa',
    );
    expect(E.qaPulseLine(q, L.qaConfig({ auto: 'off', autoCommand }))).toMatch(/^1 QA entry was not verified/);
    expect(E.qaPulseLine({ tasks: [] }, QA)).toBeNull();
    expect(E.qaUnverifiedLine(q, QA, 'cq')).toBe('1 QA entry was not verified automatically, left for manual QA: cq qa');
    expect(E.qaUnverifiedLine({ tasks: [] }, QA)).toBeNull();
  });
});

// ---- QA-OFFER-1: the call sites (merge, batch merge, pulse, decide) ------------------------------------------------
// A merge or a pulse cannot run in a unit test (git, locks, tracks), so each call site is pinned in its source: the
// helper is called, in the right place (after the merge lock is back and the push started). Removing the wiring is red.
describe('qa.auto wiring at the call sites', () => {
  const ORCH = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator');
  const src = (f: string) => readFileSync(join(ORCH, f), 'utf8').replace(/\r\n/g, '\n');
  const after = (text: string, first: string, then: string) => {
    const i = text.indexOf(first);
    expect(i, first).toBeGreaterThan(-1);
    expect(text.indexOf(then, i), then).toBeGreaterThan(i);
  };

  it('a solo merge offers or runs after the lock is back (afterMerge), through qaAfterMerge', () => {
    const s = src('cli/merge/afterMerge.mjs');
    // The cleanup stands between the two since the lock goes back before it: the order counts, not the next line.
    const end = s.slice(s.indexOf('// The record is written: the lock goes back'));
    after(end, '\n  lockCtl.release?.();', '\n  const push = triggerAutoPush');
    after(end, '\n  const push = triggerAutoPush', '\n  qaAfterMergeStep();');
  });

  it('the run after a merge starts in the project root and has an end; a run that did not end is said, never thrown', async () => {
    const { qaAfterMergeStep } = await import('../../../../plugin/scripts/orchestrator/cli/merge/afterMerge.mjs');
    const { GIT_ROOT } = await import('../../../../plugin/scripts/orchestrator/cli/context.mjs');
    const queue = { tasks: ['A-1', 'A-2'].map((id) => task({ id, evidence: { type: 'test', ref: ['a.test.ts'] } })) };
    const calls: { args: string[]; opt: { cwd?: string; timeout?: number } }[] = [];
    const spawn = (_exe: string, args: string[], opt: object) => {
      calls.push({ args, opt });
      return { status: null, error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) };
    };
    const step = qaAfterMergeStep as unknown as (x: object) => void;
    step({ queue, qa: L.qaConfig({ auto: 'auto', autoCommand: 'node {refs}' }), spawn });
    expect(calls).toHaveLength(1);
    expect(calls[0].args.slice(1)).toEqual(['qa', 'auto', '--run']);
    expect(calls[0].opt.cwd).toBe(GIT_ROOT);
    expect(calls[0].opt.timeout).toBeGreaterThan(60_000);
    step({ queue, qa: L.qaConfig({ auto: 'auto' }), spawn });
    expect(calls).toHaveLength(1);
  });

  it('a batch merge offers or runs once, after BATCH lock release (merge.mjs)', () => {
    const s = src('cli/merge.mjs');
    expect(s).toMatch(/import \{[^}]*\bqaAfterMergeStep\b[^}]*\} from '\.\/merge\/afterMerge\.mjs'/);
    after(s, 'ML.clearState(FOLDER, BATCH_KEY);\n  // PPM-2', 'qaAfterMergeStep();');
  });

  it('the pulse carries qaPulseLine; decide shows the unverified count', () => {
    // Inside the block a plain SILENT pulse never reaches, and from the queue as it is after the pulse's own changes.
    const pulse = src('cli/pulseCheck.mjs');
    const block = pulse.slice(pulse.indexOf('  if (items.length || args.includeOwner) {\n    const gq = gateQueueLine();'));
    expect(block.slice(0, block.indexOf('\n  }\n'))).toContain('.qaPulseLine(live ?? queue, undefined, CLI)');
    expect(pulse.split('.qaPulseLine(')).toHaveLength(2);
    after(src('cli/decide.mjs'), 'export function cmdDecide()', '.qaUnverifiedLine(queue, undefined, CLI)');
  });
});

// ---- queue.mjs qa evidence and qa auto against a temporary data folder --------------------------------------------
describe('queue.mjs qa evidence and qa auto', () => {
  const QUEUE_MJS = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue.mjs');
  let folder = '';
  function run(args: string[]): { code: number; out: string; error: string } {
    try {
      const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], {
        env: {
          ...process.env,
          QUEUE_FOLDER: folder,
          QUEUE_GIT: folder,
          QUEUE_ROOT: folder,
          QUEUE_CONFIG: join(folder, 'queue.config.json'),
          QUEUE_TIME_LOG: join(folder, 'times.jsonl'),
        },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { code: 0, out, error: '' };
    } catch (e) {
      const x = e as { status: number; stdout: string; stderr: string };
      return { code: x.status, out: String(x.stdout ?? ''), error: String(x.stderr ?? '') };
    }
  }
  const find = (id: string): Task =>
    (JSON.parse(readFileSync(join(folder, 'queue.json'), 'utf8')) as Queue).tasks.find((o) => o.id === id)!;
  const config = (qa: Record<string, unknown>) =>
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ qa }));

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'queue-qa-evidence-'));
    // Two "tests" the command runs: one green and one red (exit code only).
    writeFileSync(join(folder, 'green.mjs'), 'process.exit(0);\n');
    writeFileSync(join(folder, 'red.mjs'), 'process.exit(1);\n');
    const base = { domain: 'client', class: 'K', status: 'done', mission: 'x', labels: ['visual'], qa_status: 'waiting' };
    writeFileSync(
      join(folder, 'queue.json'),
      JSON.stringify({
        tasks: [
          { ...base, id: 'G-1', title: 'green' },
          { ...base, id: 'R-1', title: 'red' },
          { ...base, id: 'S-1', title: 'look', evidence: { type: 'screenshot', ref: ['/home'] } },
        ],
        limits: {},
        next_migr: 100,
      }),
    );
    config({ autoCommand: 'node {refs}' });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('qa evidence sets the evidence and refuses an invalid one', () => {
    expect(run(['qa', 'evidence', 'G-1', 'test=green.mjs']).out).toMatch(/G-1: evidence test green\.mjs/);
    expect(find('G-1').evidence).toEqual({ type: 'test', ref: ['green.mjs'] });
    const bad = run(['qa', 'evidence', 'G-1', 'photo']);
    expect(bad.code).toBe(1);
    expect(bad.error).toMatch(/screenshot, test, manual/);
    expect(run(['qa', 'evidence', 'NONE', 'screenshot']).error).toMatch(/Unknown task NONE/);
  });

  it('qa lists by evidence; qa auto lists, and --run closes the green and keeps the red', () => {
    run(['qa', 'evidence', 'G-1', 'test=green.mjs']);
    run(['qa', 'evidence', 'R-1', 'test=red.mjs']);
    const list = run(['qa']).out;
    expect(list).toMatch(/QA list: 3 finished task\(s\) waiting on QA/);
    expect(list).toMatch(/S-1 .* screenshot \/home/);
    expect(list).toMatch(/Closed automatically when the command is green \(2\)/);

    const dry = run(['qa', 'auto']).out;
    expect(dry).toMatch(/G-1 +test green\.mjs/);
    expect(dry).toMatch(/qa auto --run/);
    expect(find('G-1').qa_status).toBe('waiting');

    const r = run(['qa', 'auto', '--run']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/G-1 +green, QA ok \(auto\)/);
    expect(r.out).toMatch(/R-1 +red \(exit 1\), left for manual QA/);
    expect(r.out).toMatch(/^1 approved, 1 left for manual QA: R-1$/m);
    expect(find('G-1')).toMatchObject({ qa_status: 'ok', qa_ok_by: 'auto' });
    expect(find('R-1').qa_status).toBe('waiting');
    expect(find('R-1').qa_auto).toMatchObject({ state: 'unverified', reason: 'exit 1' });
    expect(find('R-1').remarks?.[0]).toMatch(/QA auto red \(exit 1\), left for manual QA: test red\.mjs/);
    expect(find('S-1').qa_status).toBe('waiting');

    // The next run skips the flagged entry (never rechecked); the qa list shows it with the reason.
    const again = run(['qa', 'auto', '--run']);
    expect(again.out).toMatch(/No QA entries with auto evidence are waiting/);
    expect(again.out).toMatch(/skipped.*R-1 \(exit 1\)/);
    expect(find('R-1').remarks).toHaveLength(1);
    expect(run(['qa']).out).toMatch(/Not verified automatically, left for manual QA \(1\):\n +R-1 +exit 1/);
    // Only --again with the id checks it again.
    expect(run(['qa', 'auto', '--run', '--again']).code).toBe(1);
    writeFileSync(join(folder, 'red.mjs'), 'process.exit(0);\n');
    const forced = run(['qa', 'auto', '--run', 'R-1', '--again']);
    expect(forced.out).toMatch(/^1 approved, 0 left for manual QA$/m);
    expect(find('R-1')).toMatchObject({ qa_status: 'ok', qa_ok_by: 'auto' });
  });

  it('a qa.autoCommand per type runs the types it has; an entry of another type is not run and not flagged', () => {
    config({ autoTypes: ['test', 'screenshot'], autoCommand: { test: 'node {refs}' } });
    run(['qa', 'evidence', 'G-1', 'test=green.mjs']);
    const r = run(['qa', 'auto', '--run']);
    expect(r.code, r.error).toBe(0);
    expect(r.out).toMatch(/G-1 +green, QA ok \(auto\)/);
    expect(r.out).toMatch(/S-1 +not run \(.*qa\.autoCommand.*screenshot/);
    expect(r.out).toMatch(/^1 approved, 0 left for manual QA$/m);
    expect(find('S-1')).toMatchObject({ qa_status: 'waiting' });
    expect(find('S-1').qa_auto).toBeUndefined();
    expect(find('S-1').remarks ?? []).toEqual([]);
  });

  it('qa auto --run stops a command that hangs at the gate budget and keeps the entry red (ARK-1 T3)', () => {
    writeFileSync(join(folder, 'hang.mjs'), 'setInterval(() => {}, 1000);\n');
    writeFileSync(join(folder, 'queue.config.json'), JSON.stringify({ qa: { autoCommand: 'node {refs}' }, gates: { timeoutSec: 2 } }));
    run(['qa', 'evidence', 'R-1', 'test=hang.mjs']);
    const started = Date.now();
    const r = run(['qa', 'auto', '--run']);
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/R-1 +red \(timed out after 2 s\), left for manual QA/);
    expect(find('R-1').qa_status).toBe('waiting');
    expect(find('R-1').qa_auto).toMatchObject({ state: 'unverified', reason: 'timed out after 2 s' });
  }, 60_000);

  it('qa auto --run without a configured command refuses and changes nothing', () => {
    run(['qa', 'evidence', 'G-1', 'test=green.mjs']);
    for (const qa of [{}, { autoCommand: '' }, { autoCommand: {} }]) {
      config(qa);
      const r = run(['qa', 'auto', '--run']);
      expect(r.code, JSON.stringify(qa)).toBe(1);
      expect(r.error).toMatch(/qa\.autoCommand is not set/);
      expect(find('G-1').qa_status).toBe('waiting');
      expect(find('G-1').qa_auto).toBeUndefined();
    }
  });
});
