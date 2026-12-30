// =============================================================
// queueBoardViewsUnit.test.ts: the board views at unit level (no DOM, no process). TEST-CONSOLIDATE-1 (test audit
// 18.12) merged queueBoardSignal, queueBoardFocusGraph, queueBoardPlainWords and queueBoardTruth here; each part
// keeps its own header below.
//
// queueBoardSignal.test.ts (UXD-2): the card's ONE status signal (board/cards.js statusSignal), per column and in
// priority order:
//   queue:      On hold before the checkpoint and the blockers; a ready card shows nothing
//   proposed:   On hold, else who proposed it;  batch: On hold, else packed into a track
//   inProgress: silent before old, old before the gate (G-10), the gate before Cloud, else who runs it
//   review:     Conflict before the reviews (only while merge stops), then On hold, then the delivered age
//   built:      Waiting for QA, QA deviation, Merged not verified, else the done age
//   blocked:    the block code and age, else where the card would be
// A pure unit test: the functions are cut out of cards.js and evaluated with a small el() stand-in that builds plain
// objects (no DOM, no process).
//
// queueBoardFocusGraph.test.ts (UXD-4): the pure parts of the Focus and Dependencies changes, with no DOM.
//   - "How focus works" is closed by default: plan.js stores 'closed' under the key board/views.js reads, before views.js
//     loads, and never overwrites a choice the user made.
//   - The Dependencies graph's warning stripe (graph.js sweepStripe) speaks only when the queue sweep
//     (lib/queueSweep.js sweepFindings) finds a dependency cycle or a deadlock (a task waiting on work that never runs).
// The browser scripts run in a Function with a fake window and storage, so no global is touched. The DOM cases (step
// buttons, area menu, Legend and Display folds, zoom, the question popover, one stripe in view) are in the E2E file
// queueBoardTips.test.ts.
//
// queueBoardPlainWords.test.ts (UX-3): the board says things in plain words, not in internal shorthand.
//   - no board text says (J7), T1 / T${n} for a focus step, Rests or dragged along (comments are not board text),
//   - the Dependencies view's batch badge says B with the title Batch, not S,
//   - the Edit class picker reads K Small, D Medium, D+ Heavy, U Investigation (UXD-2),
//     and still stores the letter,
//   - the Timeline says typical finish and safe estimate (85 %), not P50 and P85.
// Text checks on the client scripts plus one small eval of edit.js's picker; no process, no server.
//
// queueBoardTruth.test.ts: the board tells the truth (UXD-1).
//
//   1. G-1: the Push: line says BLOCKED with the same reason and next command as push-check, for a red CI, a missing
//      pre-push proof and an open merge hold (queue-board/data/tracks.mjs pushVerdict over a temporary data folder,
//      compared with the lib/pushBatch.js verdict push-check builds from the same pieces).
//   2. Switching Auto-accept proposals off and changing Night run save at once (board/settings.js).
//   3. G-3, G-4, G-6: a review card gets Put on hold / Take off hold, a held or blocked card shows its reason with
//      Unhold or Clear block, merge_waiting_on joins Waiting on, the Review header shows the review count only with
//      maxReview set and the merge hold with Lift, and closing the panel clears the chain dimming.
// Data checks run the server function; the client checks read the board scripts as text (as queueBoardTop.test.ts).
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';
import { CLIENT, boardScripts } from './boardClient';
// @ts-expect-error: a plain .mjs module without types
import { pushVerdict } from '../../../../plugin/scripts/orchestrator/queue-board/data/tracks.mjs';

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------------------------------------------------
// From queueBoardSignal.test.ts
// ---------------------------------------------------------------------------------------------------------------------

type Node = { tag: string; attrs: Record<string, any>; children: (Node | string)[] } | string | null;

const src = readFileSync(join(CLIENT, 'board/cards.js'), 'utf8');
const part = /\/\*\* The tooltip and hidden text for a SILENT track[\s\S]*?(?=\nfunction summaryEl\()/.exec(src)?.[0] ?? '';

const STUBS = `
const el = (tag, attrs, ...children) => ({ tag, attrs: attrs || {}, children: children.flat(Infinity).filter((c) => c != null) });
const duration = (m) => m + ' min';
const age = () => '2 h';
${/^function withoutCommand[\s\S]*?(?=\/\*\* The rows in one group per reason)/m.exec(readFileSync(join(CLIENT, 'board/longlist.js'), 'utf8'))?.[0]}
`;
// A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
const S = (0, eval)(`${STUBS}\n${part}\n;({ statusSignal, LONG_MIN })`) as {
  statusSignal: (k: Record<string, unknown>, col: string) => Node;
  LONG_MIN: number;
};

const textOf = (n: Node): string =>
  n == null ? '' : typeof n === 'string' ? n : `${n.attrs.text ?? ''}${n.children.map(textOf).join('')}`;
const signal = (col: string, k: Record<string, unknown>) => textOf(S.statusSignal({ id: 'X-1', blockers: [], ...k }, col));

const held = { held: { reason: 'wait for the release' } };
const checkpoint = { checkpoint: { sp: 'SP-1', open: true, pending: [] } };
const blockers = { blockers: ['waiting on X-2', 'file a.ts is busy'] };
const stopping = { reviews: { done: 1, total: 2, missing: ['security'], high: [{ type: 'security', H: 1 }] } };
const passing = { reviews: { done: 2, total: 2, missing: [], high: [] } };

describe('UXD-2 statusSignal: one signal per card', () => {
  it('the source part was found', () => {
    expect(part).toContain('function statusSignal(');
    expect(S.LONG_MIN).toBe(120);
  });

  it('queue: a ready card shows nothing; On hold before the checkpoint before the blockers', () => {
    expect(S.statusSignal({ id: 'X-1', ready: true, blockers: [] }, 'queue')).toBeNull();
    // A hold shows even on a ready card (it will not start while held).
    expect(signal('queue', { ready: true, ...held })).toBe('On hold');
    expect(signal('queue', { ready: true, parked: { reason: 'later' } })).toBe('On hold');
    expect(signal('queue', { ready: false, ...held, ...checkpoint, ...blockers })).toBe('On hold');
    expect(signal('queue', { ready: false, parked: { reason: 'later' }, ...blockers })).toBe('On hold');
    expect(signal('queue', { ready: false, ...checkpoint, ...blockers })).toBe('Waiting on checkpoint');
    expect(signal('queue', { ready: false, ...blockers })).toBe('Waiting on X-2 (+1)');
  });

  it('the hold tooltip has no raw CLI line', () => {
    const n = S.statusSignal({ id: 'X-1', ready: false, blockers: [], ...held }, 'queue') as Exclude<Node, string | null>;
    expect(n.attrs.title).toBe('On hold by the owner: wait for the release');
    expect(n.attrs.title).not.toMatch(/ravenseat|queue\.mjs/);
  });

  it('proposed and batch: On hold first, else who proposed it or packed into a track', () => {
    expect(signal('proposed', { ...held, added_by: 'UXD-2' })).toBe('On hold');
    expect(signal('proposed', { added_by: 'UXD-2' })).toBe('proposed by UXD-2');
    expect(signal('batch', { ...held })).toBe('On hold');
    expect(signal('batch', { status: 'waiting' })).toBe('packed into a track');
    expect(signal('batch', { status: 'proposed' })).toBe('proposed in the batch queue');
  });

  it('inProgress: silent before old before the gate before Cloud, else who runs it', () => {
    const gate = { gate: { kind: 'quick', state: 'running', elapsedSec: 100 } };
    const all = { silent: { minutes: 30 }, old: true, ...gate, in_cloud: true, status: 'running', start: 'x' };
    expect(signal('inProgress', all)).toBe('silent');
    expect(signal('inProgress', { ...all, silent: null })).toBe('old');
    expect(signal('inProgress', { ...all, silent: null, old: false })).toBe('quick gate · 1m 40s');
    expect(signal('inProgress', { ...gate, gate: { kind: 'full', state: 'queued' } })).toBe('waits for a full gate slot');
    expect(signal('inProgress', { in_cloud: true, status: 'picked' })).toBe('Cloud');
    expect(signal('inProgress', { status: 'running', start: 'x' })).toBe('running · 2 h');
    expect(signal('inProgress', { status: 'running', client: 'Codex', start: 'x' })).toBe('Codex · 2 h');
    expect(signal('inProgress', { status: 'picked', picked_by: 'Ola' })).toBe('picked by Ola');
  });

  it('review: Conflict before the reviews, the reviews only while merge stops, then On hold, then the age', () => {
    const conflict = { merge_conflict: { files: ['a.ts'] } };
    expect(signal('review', { ...conflict, ...stopping, parked: { reason: 'x' } })).toBe('Conflict');
    expect(signal('review', { ...stopping, parked: { reason: 'x' } })).toBe('1/2 reviews · 1 critical');
    expect(signal('review', { ...passing, parked: { reason: 'x' } })).toBe('On hold');
    expect(signal('review', { ...passing, delivered: 'x' })).toBe('delivered 2 h ago');
    // Nothing to say: no delivered time and no client gives no signal at all.
    expect(S.statusSignal({ id: 'X-1', blockers: [], ...passing }, 'review')).toBeNull();
    expect(S.statusSignal({ id: 'X-1', blockers: [] }, 'review')).toBeNull();
    // cicd-RV76 (UXD-2 review tests#4 L1): no delivered time but a client gives the client alone.
    expect(signal('review', { ...passing, client: 'Codex' })).toBe('Codex');
  });

  it('review: a pull request is a link with what it waits for, after a conflict and the reviews that stop a merge', () => {
    const pr = { pull_request: { number: 12, url: 'https://github.com/acme/tool/pull/12', words: 'checks red', warn: true, checked: '2026-12-30T12:00:00.000Z' } };
    expect(signal('review', { ...pr, merge_conflict: { files: [] } })).toBe('Conflict');
    expect(signal('review', { ...pr, ...stopping })).toBe('1/2 reviews · 1 critical');
    const n = S.statusSignal({ id: 'X-1', blockers: [], ...pr, ...passing, delivered: 'x' }, 'review') as Exclude<Node, string | null>;
    expect([n.tag, textOf(n), n.attrs.href, n.attrs.rel]).toEqual(['a', 'PR #12 · checks red', pr.pull_request.url, 'noopener noreferrer']);
    expect(n.attrs.class).toContain('tone-warn');
  });

  it('built: Waiting for QA, QA deviation, not verified, else the done age', () => {
    expect(signal('built', { qa_status: 'waiting', verification: 'unverified', done: 'x' })).toBe('Waiting for QA');
    expect(signal('built', { qa_status: 'deviation', done: 'x' })).toBe('QA deviation');
    expect(signal('built', { verification: 'unverified', done: 'x' })).toBe('Merged, not verified');
    expect(signal('built', { done: 'x' })).toBe('done 2 h ago');
  });

  it('blocked: the code and age, else where the card would be', () => {
    expect(signal('blocked', { block: { code: 'GATE_RED', age: '3 h' }, home: 'review' })).toBe('GATE_RED · 3 h');
    expect(signal('blocked', { home: 'review', status: 'review' })).toBe('in review');
    expect(signal('blocked', { status: 'picked', picked_by: 'Ola' })).toBe('picked by Ola');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// From queueBoardFocusGraph.test.ts
// ---------------------------------------------------------------------------------------------------------------------

const QS = require('../../../../plugin/scripts/orchestrator/lib/queueSweep.js') as any;
const clientSource = (f: string) => readFileSync(join(CLIENT, f), 'utf8');

/** A Map-backed localStorage. */
function fakeStorage(start: Record<string, string> = {}) {
  const m = new Map(Object.entries(start));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
  };
}

/** Runs a browser script with the given window, localStorage and document; returns the window. */
function run(file: string, storage = fakeStorage()) {
  const win: any = {};
  const doc = { addEventListener() {} };
  new Function('window', 'localStorage', 'document', clientSource(file))(win, storage, doc);
  return win;
}

describe('UXD-4: "How focus works" closed by default', () => {
  const key = /FOCUS_HOW_KEY = '([^']+)'/.exec(clientSource('board/views.js'))?.[1];

  it('plan.js stores closed under the key views.js reads, when nothing is stored yet', () => {
    expect(key).toBeTruthy();
    const storage = fakeStorage();
    run('plan.js', storage);
    expect(storage.getItem(key!)).toBe('closed');
  });

  it('a choice the user made is kept', () => {
    const storage = fakeStorage({ [key!]: 'open' });
    run('plan.js', storage);
    expect(storage.getItem(key!)).toBe('open');
  });
});

describe('UXD-4 (G-10): the graph warning stripe follows the queue sweep', () => {
  const { sweepStripe } = run('graph.js').QueueGraphView;
  const found = (q: any) => QS.sweepFindings(q, { blockerParts: () => [] });
  const cycleQueue = {
    tasks: [
      { id: 'X', status: 'waiting', depends_on: ['Y'] },
      { id: 'Y', status: 'waiting', depends_on: ['X'] },
    ],
  };
  const calmQueue = { tasks: [{ id: 'X', status: 'waiting', depends_on: ['Y'] }, { id: 'Y', status: 'waiting' }] };
  const deadQueue = { tasks: [{ id: 'X', status: 'waiting', depends_on: ['Y'] }, { id: 'Y', status: 'cancelled' }] };

  it('no stripe when the sweep finds no lock, or when the server sends no sweep', () => {
    expect(sweepStripe(found(calmQueue))).toBeNull();
    expect(sweepStripe(undefined)).toBeNull();
    expect(sweepStripe([])).toBeNull();
  });

  it('a stripe for a dependency cycle and for a deadlock, with every finding and its fix in the tooltip', () => {
    const cycle = sweepStripe(found(cycleQueue));
    expect(cycle.text).toMatch(/^Queue locked: 1 dependency cycle\. X -> Y wait on each other/);
    expect(cycle.text.match(/dependency cycle/gi)).toHaveLength(1);
    expect(cycle.title).toContain('Fix: ravenseat edit X');
    const dead = sweepStripe(found(deadQueue));
    expect(dead.text).toContain('1 task that waits on work that never runs. X depends on Y');
    const both = sweepStripe([...found(cycleQueue), ...found(deadQueue)]);
    expect(both.text).toContain('1 dependency cycle and 1 task that waits on work that never runs');
    expect(both.text).toContain('(and 1 more)');
  });

  it('other sweep kinds (a question that holds tasks, a stuck slot) are no lock in the graph', () => {
    expect(sweepStripe([{ kind: 'question-blocks', ids: ['SP-1'], text: 'x', fix: 'y' }])).toBeNull();
    expect(sweepStripe([{ kind: 'no-agent', ids: ['A'], text: 'x', fix: 'y' }])).toBeNull();
  });

  it('BOARD-DEPS-SPACE-1: the stripe line is only the counts; every finding and its fix is in the Show list', () => {
    const both = sweepStripe([...found(cycleQueue), ...found(deadQueue)]);
    expect(both.short).toBe('Queue locked: 1 dependency cycle and 1 task that waits on work that never runs');
    expect(both.short).not.toContain('X -> Y');
    expect(both.items).toHaveLength(2);
    expect(both.items[0]).toContain('X -> Y');
    expect(both.items.join(' ')).toContain('Fix: ravenseat edit X');
  });
});

describe('BOARD-DEPS-SPACE-1: the longest chain is one short line, its titles in the tooltip', () => {
  const { chainSummary } = run('graph.js').QueueGraphView;
  const nodes = [
    { id: 'FIX-REVIEW-1812B-1', title: 'Fix the review' },
    { id: 'MID-1', title: 'Middle step' },
    { id: 'TEST-PICKER-SPEED-1', title: 'Faster test picker' },
  ];

  it('three tasks: the count and the first and last id, every title only in the tooltip', () => {
    const r = chainSummary(['FIX-REVIEW-1812B-1', 'MID-1', 'TEST-PICKER-SPEED-1'], nodes);
    expect(r.text).toBe('Longest chain: 3 tasks, FIX-REVIEW-1812B-1 → TEST-PICKER-SPEED-1');
    expect(r.text).not.toContain('Middle step');
    expect(r.title).toContain('Fix the review (FIX-REVIEW-1812B-1)');
    expect(r.title).toContain('Middle step (MID-1)');
    expect(r.title).toContain('Faster test picker (TEST-PICKER-SPEED-1)');
  });

  it('a chain of one task shows the single id and no arrow', () => {
    const r = chainSummary(['MID-1'], nodes);
    expect(r.text).toBe('Longest chain: 1 task, MID-1');
    expect(r.text).not.toContain('→');
  });

  it('no chain gives no line', () => {
    expect(chainSummary([], nodes)).toBeNull();
    expect(chainSummary(undefined, nodes)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// From queueBoardPlainWords.test.ts
// ---------------------------------------------------------------------------------------------------------------------

const read = (f: string) => readFileSync(join(CLIENT, f), 'utf8');

/** The code lines of a script without its comments (whole-line //, /* and * lines, and a trailing // comment). */
function codeLines(src: string): { n: number; line: string }[] {
  return src
    .split(/\r?\n/)
    .map((line, i) => ({ n: i + 1, line: line.replace(/\s\/\/\s.*$/, '') }))
    .filter(({ line }) => !/^\s*(\/\/|\/\*|\*)/.test(line));
}

const FILES = [...boardScripts(), 'graph.js', 'plan.js', 'plans/plans.js'];
const SHORTHAND: [name: string, re: RegExp][] = [
  ['(J7)', /\(J7\)/],
  ['T1', /\bT1\b/],
  ['T${n}', /\bT\$\{/],
  ['Rests', /\bRests\b/],
  ['dragged along', /dragged along/i],
];

// Lines in files this task could not change (board/views.js is UX-1's area, board/menus.js is wired by the
// orchestrator): each has a WIRE line in track-result.md. When a line is wired it drops out of the hits by itself; a NEW
// hit anywhere still fails.
const PENDING_WIRE = new Set<string>([]);

describe('UX-3: no internal shorthand in board text', () => {
  it('the board scripts were found', () => {
    expect(FILES.length).toBeGreaterThan(10);
    expect(FILES).toContain('board/edit.js');
  });

  it.each(SHORTHAND)('no board text says %s', (_name, re) => {
    const hits: string[] = [];
    for (const f of FILES)
      for (const { line } of codeLines(read(f))) if (re.test(line)) hits.push(`${f}: ${line.trim()}`);
    expect(hits.filter((h) => !PENDING_WIRE.has(h))).toEqual([]);
  });

  it('the keyboard list says what Ctrl K does, without the roadmap id', () => {
    expect(read('board/keys.js')).toContain("['Ctrl K', 'Command palette: go to a view, a card or a setting'],");
  });

  it('the batch badge in Dependencies says B, titled Batch, not S', () => {
    const graph = read('graph.js');
    const badge = /class: 'batch-badge'[\s\S]*?\)\s*:\s*null/.exec(graph)?.[0] ?? '';
    expect(badge).toContain("s('title', { text: 'Batch' })");
    expect(badge).toContain("s('text', { y: 3.5, text: 'B' })");
    expect(badge).not.toMatch(/text: 'S'/);
  });

  it('the Timeline says typical finish and safe estimate (85 %), not P50 or P85', () => {
    const text = codeLines(read('board/timeline.js'))
      .map((x) => x.line)
      .join('\n');
    expect(text).not.toMatch(/\bP50\b|\bP85\b/);
    expect(text).toContain('typical finish');
    expect(text).toContain('safe estimate (85 %)');
  });

  it('a checkpoint badge points to Decisions, not the removed Waiting on you button', () => {
    const cards = codeLines(read('board/cards.js'))
      .map((x) => x.line)
      .join('\n');
    expect(cards).not.toContain('Waiting on you');
    expect(cards).toContain('answer it in Decisions');
  });
});

describe('UX-3: the Edit class picker in plain words', () => {
  it('reads K Small, D Medium, D+ Heavy, U Investigation (UXD-2); the value stays the letter', () => {
    const src = read('board/edit.js');
    const names = /const TASK_CLASSES = [^\n]*\n[\s\S]*?const TASK_CLASS_NAMES = Object\.freeze\(\{[\s\S]*?\}\);/.exec(src)?.[0];
    expect(names).toBeTruthy();
    // A strict indirect eval keeps its top-level names to itself, so the trailer hands them out.
    const P = (0, eval)(`${names}\n;({ TASK_CLASSES, TASK_CLASS_NAMES })`) as {
      TASK_CLASSES: string[];
      TASK_CLASS_NAMES: Record<string, string>;
    };
    expect(P.TASK_CLASSES).toEqual(['K', 'D', 'D+', 'U']);
    expect(P.TASK_CLASSES.map((c) => `${c} ${P.TASK_CLASS_NAMES[c]}`)).toEqual([
      'K Small',
      'D Medium',
      'D+ Heavy',
      'U Investigation',
    ]);
    expect(src).toContain("el('option', { value: c, text: `${c} ${TASK_CLASS_NAMES[c]}` })");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// From queueBoardTruth.test.ts
// ---------------------------------------------------------------------------------------------------------------------

const PB = require('../../../../plugin/scripts/orchestrator/lib/pushBatch.js');
const BH = require('../../../../plugin/scripts/orchestrator/lib/baseHealth.js');
const PE = require('../../../../plugin/scripts/orchestrator/lib/prepushEvidence.js');

const board = join(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'queue-board', 'board');
const source = (f: string) => readFileSync(join(board, f), 'utf8');

/** The text of one top-level function in a board script (from its declaration to the next top-level declaration). */
function fn(text: string, name: string): string {
  const start = text.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  expect(start, `function ${name}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const end = rest.search(/^(async )?function |^const |^let |^\/\*\*|^\/\/ ----/m);
  return end < 0 ? text.slice(start) : text.slice(start, start + 1 + end);
}

const TIP = 'a'.repeat(40);
const batch = { taskCount: 3, firstParent: 4, commits: 4, tip: TIP, tasks: ['A', 'B', 'C'], oldestAt: null };

describe('G-1: the Push: line agrees with push-check', () => {
  let folder: string;
  beforeEach(() => {
    // No queue.json: no merge hold, and the CI red's fix task counts as open (lib/baseHealth.js ciPushBlockIn).
    folder = mkdtempSync(join(tmpdir(), 'uxd1-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  /** What push-check says for the same facts (push-check.mjs lines 191-210, without the owner's push word). */
  function pushCheck(cfg: object, blocked: string[], proof: { verdict: string } | null) {
    const setup = PB.pushSetup(cfg);
    const fullGate = proof?.verdict ?? 'off';
    const ciProof = PB.ciProofOn(cfg);
    const verdict = PB.batchVerdict({ batch, setup, health: 'unknown', fullGate, blocked, ciProof });
    const next = PB.nextStep({ verdict, batch, setup, health: 'unknown', fullGate, blocked, ciProof, tip: TIP, pushWord: false });
    return { verdict, next };
  }

  it('a red CI: BLOCKED with the CI line and the next command', () => {
    writeFileSync(
      join(folder, 'ci-health.json'),
      JSON.stringify({ current: { status: 'red', sha: 'b'.repeat(40), fix_task: 'CI-bbbbbbb', workflows: ['ci'] } }),
    );
    const ci = BH.ciPushBlockIn(folder);
    expect(ci).not.toBeNull();
    const cfg = { push: { mode: 'owner' } };
    const shown = pushVerdict({ batch, cfg, folder });
    const want = pushCheck(cfg, [ci.text], null);
    expect(shown.verdict).toBe('BLOCKED');
    expect(want.verdict.verdict).toBe('BLOCKED');
    expect(shown.reason).toBe(want.verdict.reason);
    expect(shown.text).toContain(`BLOCKED (${want.verdict.reason})`);
    expect(shown.text).toContain(ci.text);
    expect(shown.next).toBe(want.next);
    expect(shown.text).toContain(want.next);
  });

  it('a missing pre-push proof: BLOCKED with the pre-push line', () => {
    const cfg = { push: { mode: 'threshold', ciProof: true, ciProofWorkflows: ['ci'], prepush: 'npm test' } };
    const proof = { verdict: 'off', proof: null };
    const pre = PE.check({ cfg, folder, sha: TIP, proof });
    expect(pre.blocked).toBe(true);
    const shown = pushVerdict({ batch, cfg, folder, proof });
    const want = pushCheck(cfg, [pre.text], proof);
    expect(shown.verdict).toBe('BLOCKED');
    expect(shown.reason).toBe(want.verdict.reason);
    expect(shown.text).toContain('pre-push: no run recorded');
    expect(shown.next).toBe(want.next);
    // PUSH-DOCS-1: in push mode owner the word of the owner decides, so the missing run blocks nothing there.
    const owner = { push: { ...cfg.push, mode: 'owner' } };
    expect(pushVerdict({ batch, cfg: owner, folder, proof }).verdict).toBe(pushCheck(owner, [], proof).verdict.verdict);
    expect(pushVerdict({ batch, cfg: owner, folder, proof }).verdict).not.toBe('BLOCKED');
  });

  it('an open merge hold: BLOCKED naming it, and the merge hold record for the Review header', () => {
    const until = new Date(Date.now() + 3600_000).toISOString();
    // The queue as the merge hook leaves it: a review task whose merge waits on its hold, and the merge hold record.
    const queue = {
      tasks: [{ id: 'EX-1', title: 'Held merge', status: 'review', merge_waiting_on: ['EX-1.merge-hold-1'] }],
      resolved: [],
      merge_hold: { since: new Date().toISOString(), until, reason: 'testing the push', by: 'owner' },
    };
    const cfg = { push: { mode: 'owner' } };
    const shown = pushVerdict({ batch, cfg, folder, queue });
    const want = pushCheck(cfg, PB.blockedTexts({ mergeHolds: ['EX-1.merge-hold-1'], mode: 'owner' }), null);
    expect(shown.verdict).toBe('BLOCKED');
    expect(shown.reason).toBe(want.verdict.reason);
    expect(shown.text).toContain('open merge hold(s) EX-1.merge-hold-1');
    expect(shown.mergeHold).toMatchObject({ until, reason: 'testing the push' });
  });

  it('nothing wrong: no BLOCKED and no extra fields (zero extra pixels)', () => {
    const cfg = { push: { mode: 'owner', minTasks: 2 } };
    const shown = pushVerdict({ batch, cfg, folder });
    expect(shown.verdict).toBe('READY');
    expect(shown.text).toBe('3 of 2 tasks, READY');
    expect(shown.mergeHold).toBeUndefined();
    expect(shown.next).toBeUndefined();
  });

  it('a config read fresh: the board server builds the verdict per call, not from the start-up CONFIG', () => {
    const tracks = readFileSync(join(board, '..', 'data', 'tracks.mjs'), 'utf8');
    const now = tracks.slice(tracks.indexOf('function pushBatchNow('));
    expect(now).toMatch(/KK\.config\(\{ fresh: true \}\)/);
    expect(now).toMatch(/pushVerdict\(/);
  });
});

describe('Settings save at once', () => {
  const settings = source('settings.js');
  it('Auto-accept off saves without a Save click; on keeps the warning slide', () => {
    const body = fn(settings, 'autoAcceptSection');
    const handler = body.slice(body.indexOf("enabled.addEventListener('change'"));
    expect(handler).toMatch(/if \(!enabled\.checked\)\s*\{?\s*\n?\s*saveAutoAccept\(\{ enabled, classes, maxEstimate, maxValue \}, error\)/);
    expect(handler).toMatch(/confirmWeaken\(row, 'on'\)/);
  });
  it.each([
    ['60', '', { maxEstimateMin: 60, maxValue: null }],
    ['', ' 4 ', { maxEstimateMin: null, maxValue: 4 }],
    ['60 min', '', 'Max estimate (minutes): "60 min" is not a number.'],
    ['1h', '', 'Max estimate (minutes): "1h" is not a number.'],
    ['30,5', '', 'Max estimate (minutes): "30,5" is not a number.'],
    ['', '30,5', 'Max value (1-10): "30,5" is not a number.'],
  ])('an auto-accept cap of "%s" and "%s" is sent as a number, empty as no cap, and anything else saves nothing', async (estimate, value, want) => {
    const sent: any[] = [];
    const make = new Function(
      'writeWithWeaken', 'registryRow', 't', 'messageWithInfo', 'getSettings', '$',
      `${fn(settings, 'saveAutoAccept')}\nreturn saveAutoAccept;`,
    );
    const write = async (_path: string, body: any) => (sent.push(JSON.parse(JSON.stringify(body))), { ok: true });
    const save = make(write, () => ({ value: true }), {}, () => {}, async () => {}, () => null);
    const error = { hidden: true, textContent: '' };
    // The owner switched it off in the same go: when nothing is saved, the switch shows what is stored.
    const enabled = { checked: false };
    await save({ enabled, classes: [{ value: 'K', checked: true }], maxEstimate: { value: estimate }, maxValue: { value } }, error);
    if (typeof want === 'string') {
      expect(sent).toEqual([]);
      expect(error.hidden).toBe(false);
      expect(error.textContent).toContain(want);
      expect(enabled.checked).toBe(true);
    } else {
      expect(error.hidden).toBe(true);
      expect(sent).toEqual([{ enabled: false, classes: ['K'], ...want }]);
    }
  });
  it('Night run (an on/off select) saves on change', () => {
    const body = fn(settings, 'settingField');
    expect(body).toMatch(/f\.type === 'onoff'\)\s*control\.addEventListener\('change', \(\) => saveLimit\(f, control\.value, error\)\)/);
  });
});

describe('an answer to a question whose choices changed after the card was drawn', () => {
  const D = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js');
  const decide = source('decide.js');
  const inbox = (...labels: string[]) => ({ question: [{ sp: 'Q-1', type: 'question', text: 'Keep it?', choices: labels.map((label) => ({ label })) }] });

  /** The page with the queue's choices as `now`; `writes` = what was sent, `stored` = the answer the server took. */
  function page(now: string[], left: object | null = null) {
    const seen = { writes: [] as any[], stored: null as string | null, messages: [] as string[] };
    const t = { data: { inbox: inbox(...now) }, view: 'queue', decide: { pending: null as any, hidden: new Set(), keep: new Set(), changed: new Set(), focusKey: null } };
    // The rule of queue-board/api/actions.mjs (tested on the real server in queueBoardServe.test.ts).
    const write = async (_path: string, body: any) => {
      seen.writes.push(body);
      if (body.choiceText != null && now[body.choice - 1] !== body.choiceText)
        throw Object.assign(new Error('changed'), { status: 409, answer: { ok: false, questionChanged: true } });
      seen.stored = now[body.choice - 1];
      return { ok: true };
    };
    const names = ['questionChanged', 'commitDecision', 'retryLeftDecision'];
    const make = new Function(
      't', 'DV', 'writeWithGuard', 'message', 'leftDecision', 'LEFT_SETTLE_MS', 'LEFT_STORAGE', 'store',
      'closeDecisionToast', 'messageWithInfo', 'update', 'drawDecisionsTab', 'drawDecisions',
      `${names.map((n) => fn(decide, n)).join('\n')}\nreturn { ${names.join(', ')} };`,
    );
    const nothing = () => {};
    const run = make(t, () => D, write, (m: string) => seen.messages.push(m), () => left, 15_000, 'left', { removeItem: nothing }, nothing, nothing, async () => {}, nothing, nothing);
    return { t, seen, run };
  }
  const drawn = D.fromInbox(inbox('Keep it', 'Delete it'))[0];

  it.each([
    ['the undo window has passed', false],
    ['it is sent again from an earlier visit', true],
  ])('is not stored, and the card says to look again, when %s', async (_name, fromLastVisit) => {
    const action = drawn.options[0].action;
    const left = { key: drawn.key, id: drawn.id, label: 'Q-1: Keep it', action, at: 0 };
    for (const [now, stored] of [[['Delete it', 'Keep it'], null], [['Keep it', 'Delete it'], 'Keep it']] as const) {
      const { t, seen, run } = page([...now], left);
      t.decide.pending = { item: drawn, action, label: left.label, timer: 0 };
      await (fromLastVisit ? run.retryLeftDecision() : run.commitDecision());
      expect(seen.writes).toHaveLength(1);
      expect(seen.stored).toBe(stored);
      expect(t.decide.changed.has(drawn.key)).toBe(stored === null);
      if (stored === null) expect(seen.messages.at(-1)).toBe('Q-1: the question has changed, so your answer was not saved. Look at the card again.');
    }
  });

  it('the card carries the line, and a kept card is drawn again for it', () => {
    expect(fn(decide, 'decisionCard')).toMatch(/t\.decide\.changed\.has\(item\.key\)\s*\?\s*el\('p'/);
    expect(fn(decide, 'cardSignature')).toContain('t.decide.changed.has(item.key)');
  });
});

describe('Holds, blocks and the chain dimming', () => {
  const panel = source('panel.js');
  const edit = source('edit.js');
  const draw = source('draw.js');

  it('closing the panel clears the chain dimming', () => {
    expect(fn(panel, 'closePanel')).toMatch(/resetChain\(\)/);
  });

  it('a review card gets Put on hold, a held review card Take off hold with its reason', () => {
    const body = fn(edit, 'reviewHoldButtons');
    expect(body).toMatch(/k\.status !== 'review'/);
    // Own labels, so they are not mistaken for the queue's hold buttons that open the preview first.
    expect(body).toMatch(/text: 'Take off hold \(review\)'/);
    expect(body).toMatch(/type: 'review-continue'/);
    expect(body).toMatch(/text: 'Put on hold \(review\)'/);
    expect(body).toMatch(/type: 'review-hold'/);
    const mark = fn(edit, 'markButtons');
    expect(mark).toMatch(/reviewHoldButtons\(k\)/);
    expect(mark).toMatch(/'aria-label': 'Review hold'/);
    expect(mark).toMatch(/role: 'group', 'aria-label': 'Review hold'/);
    expect(mark).toMatch(/role: 'group', 'aria-label': 'Select and combine'/);
    expect(fn(panel, 'actionsFor')).toMatch(/box\.append\(\.\.\.mark\)/);
  });

  it('a held review card renders its hold reason beside Take off hold (review), outside the closed Details fold', () => {
    // Run reviewHoldButtons itself with a stub el, so the check is on what it renders, not on its source text.
    type Node = { tag: string; props: Record<string, unknown> };
    const stubEl = (tag: string, props: Record<string, unknown>): Node => ({ tag, props });
    const make = new Function('el', 'action', `${fn(edit, 'reviewHoldButtons')}\nreturn reviewHoldButtons;`);
    const reviewHoldButtons = make(stubEl, () => {}) as (k: unknown) => Node[] | null;
    const held = reviewHoldButtons({ id: 'EX-1', status: 'review', parked: { reason: 'waiting on the vendor' } });
    expect(held?.map((n) => n.props.text)).toEqual(['On hold: waiting on the vendor', 'Take off hold (review)']);
    expect(held?.[0].tag).toBe('p');
    // No reason: only the button, no empty line.
    const bare = reviewHoldButtons({ id: 'EX-1', status: 'review', parked: {} });
    expect(bare?.map((n) => n.props.text)).toEqual(['Take off hold (review)']);
    expect(reviewHoldButtons({ id: 'EX-1', status: 'review' })?.map((n) => n.props.text)).toEqual([
      'Put on hold (review)',
    ]);
    expect(reviewHoldButtons({ id: 'EX-1', status: 'queue', parked: { reason: 'x' } })).toBeNull();
  });

  it('a held card shows Unhold and a blocked card Clear block, only when the field exists', () => {
    const body = fn(panel, 'holdBlockActions');
    expect(body).toMatch(/if \(k\.held\)/);
    expect(body).toMatch(/text: 'Unhold'/);
    expect(body).toMatch(/type: 'unhold'/);
    expect(body).toMatch(/if \(k\.open_block && k\.open_block !== 'secret-found'\)/);
    expect(body).toMatch(/text: 'Clear block'/);
    expect(body).toMatch(/Closes the open block \$\{k\.open_block\}/);
    expect(body).toMatch(/type: 'unblock'/);
    expect(fn(panel, 'actionsFor')).toMatch(/holdBlockActions\(k\)/);
  });

  it('merge_waiting_on joins Waiting on, marked (before merge)', () => {
    expect(panel).toMatch(/\.\.\.\(k\.merge_waiting_on \?\? \[\]\)\.map\(\(v\) => \(\{ \.\.\.v, beforeMerge: true \}\)\)/);
    expect(panel).toMatch(/v\.beforeMerge \? ' \(before merge\)' : ''/);
  });

  it('the Review header: the count only with maxReview, the merge hold with Lift, nothing when off', () => {
    const body = fn(draw, 'reviewHeaderParts');
    expect(body).toMatch(/if \(maxReview != null\)/);
    expect(body).toMatch(/held/);
    expect(body).toMatch(/Merges held until/);
    expect(body).toMatch(/text: 'Lift'/);
    expect(body).toMatch(/'aria-label': 'Lift merge hold'/);
    expect(body).toMatch(/type: 'merges-lift'/);
    expect(fn(draw, 'columnHeader')).toMatch(/col === 'review'/);
  });

  it('a drained queue gets Resume beside its badge in Next up', () => {
    const body = fn(draw, 'drawStripe');
    expect(body).toMatch(/n\.stop === 'drain'/);
    expect(body).toMatch(/type: 'queue-resume'/);
    expect(body).toMatch(/'aria-label': 'Resume queue'/);
  });
});
