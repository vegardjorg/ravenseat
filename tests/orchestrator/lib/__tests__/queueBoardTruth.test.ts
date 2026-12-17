// =============================================================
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
// @ts-expect-error: a plain .mjs module without types
import { pushVerdict } from '../../../../plugin/scripts/orchestrator/queue-board/data/tracks.mjs';

const require = createRequire(import.meta.url);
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
    const cfg = { push: { mode: 'owner', ciProof: true, ciProofWorkflows: ['ci'], prepush: 'npm test' } };
    const proof = { verdict: 'off', proof: null };
    const pre = PE.check({ cfg, folder, sha: TIP, proof });
    expect(pre.blocked).toBe(true);
    const shown = pushVerdict({ batch, cfg, folder, proof });
    const want = pushCheck(cfg, [pre.text], proof);
    expect(shown.verdict).toBe('BLOCKED');
    expect(shown.reason).toBe(want.verdict.reason);
    expect(shown.text).toContain('pre-push: no run recorded');
    expect(shown.next).toBe(want.next);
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
  it('Night run (an on/off select) saves on change', () => {
    const body = fn(settings, 'settingField');
    expect(body).toMatch(/f\.type === 'onoff'\)\s*control\.addEventListener\('change', \(\) => saveLimit\(f, control\.value, error\)\)/);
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
