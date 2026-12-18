// =============================================================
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
// =============================================================
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CLIENT } from './boardClient';

type Node = { tag: string; attrs: Record<string, any>; children: (Node | string)[] } | string | null;

const src = readFileSync(join(CLIENT, 'board/cards.js'), 'utf8');
const part = /\/\*\* The tooltip and hidden text for a SILENT track[\s\S]*?(?=\nfunction summaryEl\()/.exec(src)?.[0] ?? '';

const STUBS = `
const el = (tag, attrs, ...children) => ({ tag, attrs: attrs || {}, children: children.flat(Infinity).filter((c) => c != null) });
const duration = (m) => m + ' min';
const age = () => '2 h';
const waitText = (p) => 'parked: ' + (p && p.reason);
const boardReason = (s) => s;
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
    expect(signal('queue', { ready: false, ...blockers })).toBe('waiting on X-2 (+1)');
  });

  it('the hold tooltip has no raw CLI line', () => {
    const n = S.statusSignal({ id: 'X-1', ready: false, blockers: [], ...held }, 'queue') as Exclude<Node, string | null>;
    expect(n.attrs.title).toContain('Held by the owner: wait for the release');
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
