// =============================================================
// decideSeen.test.ts: "Seen" on a decision card that writes nothing, kept until the facts change (lib/decideSeen.js, U4).
// =============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-require-imports */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DS = require('../../../../plugin/scripts/orchestrator/lib/decideSeen.js') as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DEC = require('../../../../plugin/scripts/orchestrator/lib/queueDecisions.js') as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const QB = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

let folder = '';
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'decide-seen-'));
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

const silent = (minutes: number) => ({ id: 'T-1', title: 'Quiet', status: 'running', start: '2026-12-12T08:00:00Z', long_silent: minutes });
const inboxOf = (...stuck: unknown[]) => ({ count: stuck.length + 1, question: [{}], stuck });

describe('decideSeen', () => {
  it('a silent card marked Seen stays hidden while only its minutes grow, and comes back on a new run', () => {
    const cards = DS.stuckCards(inboxOf(silent(50)), DEC);
    expect(DS.seenable(cards[0].item)).toBe(true);
    expect(DS.markSeen(folder, cards).ok).toBe(true);
    const seen = DS.readSeen(folder);
    const later = DS.hideSeen(inboxOf(silent(95)), seen, DEC);
    expect(later.stuck).toEqual([]);
    expect(later.count).toBe(1);
    expect(later.seen_hidden).toBe(1);
    const rerun = DS.hideSeen(inboxOf({ ...silent(95), start: '2026-12-12T10:00:00Z' }), seen, DEC);
    expect(rerun.stuck.length).toBe(1);
  });

  it('a card whose recommendation writes something is never hidden; a broken file reads as nothing seen', () => {
    const picked = { id: 'T-2', title: 'Old pick', status: 'picked', old: true };
    const cards = DS.stuckCards(inboxOf(picked), DEC);
    expect(DS.seenable(cards[0].item)).toBe(false);
    fs.writeFileSync(path.join(folder, DS.SEEN_FILE), JSON.stringify({ [cards[0].key]: { fp: cards[0].fp } }));
    expect(DS.hideSeen(inboxOf(picked), DS.readSeen(folder), DEC).stuck.length).toBe(1);
    fs.writeFileSync(path.join(folder, DS.SEEN_FILE), '{not json');
    expect(DS.readSeen(folder)).toEqual({});
  });

  it('V4 (P1-8): a new SILENT or SPINNING spell that began after Seen shows again; the same spell stays hidden', () => {
    const t0 = Date.parse('2026-12-12T09:00:00Z');
    DS.markSeen(folder, DS.stuckCards(inboxOf(silent(50)), DEC), { now: t0 });
    const seen = DS.readSeen(folder);
    // Same spell an hour later: it began 50 + 60 minutes ago, before the mark.
    expect(DS.hideSeen(inboxOf(silent(110)), seen, DEC, { now: t0 + 60 * 60_000 }).stuck.length).toBe(0);
    // A new spell in a later round: silent for 45 minutes, two hours after the mark.
    expect(DS.hideSeen(inboxOf(silent(45)), seen, DEC, { now: t0 + 120 * 60_000 }).stuck.length).toBe(1);
    const spin = (minutes: number) => ({ id: 'T-3', title: 'Spin', status: 'running', start: '2026-12-12T08:00:00Z', long_spinning: { minutes, calls: 9 } });
    DS.markSeen(folder, DS.stuckCards(inboxOf(spin(70)), DEC), { now: t0 });
    const seen2 = DS.readSeen(folder);
    expect(DS.hideSeen(inboxOf(spin(130)), seen2, DEC, { now: t0 + 60 * 60_000 }).stuck.length).toBe(0);
    expect(DS.hideSeen(inboxOf(spin(65)), seen2, DEC, { now: t0 + 120 * 60_000 }).stuck.length).toBe(1);
  });

  it('V4 (P1-8): a newer refusal or failure, or a gate stop from a later round, gives a new fingerprint', () => {
    const trouble = (last: string) => ({
      id: 'T-4', title: 'Tools', status: 'running', start: '2026-12-12T08:00:00Z',
      tool_trouble: { denied: { count: 2, tool: 'Bash', last }, failing: null },
    });
    const a = DS.stuckCards(inboxOf(trouble('2026-12-12T09:00:00Z')), DEC)[0];
    const b = DS.stuckCards(inboxOf(trouble('2026-12-12T11:00:00Z')), DEC)[0];
    expect(b.fp).not.toBe(a.fp);
    DS.markSeen(folder, [a]);
    expect(DS.hideSeen(inboxOf(trouble('2026-12-12T11:00:00Z')), DS.readSeen(folder), DEC).stuck.length).toBe(1);
    const stop = (from: string) => ({
      id: 'T-5', title: 'Red', status: 'review', start: '2026-12-12T08:00:00Z',
      stop: { code: 'gate-red', note: 'lint', file: null, from },
    });
    expect(DS.fingerprint(stop('2026-12-12T09:00:00Z'), null)).not.toBe(DS.fingerprint(stop('2026-12-12T12:00:00Z'), null));
    expect(DS.fingerprint({ ...silent(50), attempt: 1 }, null)).not.toBe(DS.fingerprint({ ...silent(50), attempt: 2 }, null));
  });

  it('V4 (P1-8): through the board inbox, a repeat merge stop in a later attempt shows again after Seen', () => {
    const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const queueWith = (from: string, attempt: string) => ({
      created: at(48),
      limits: { maxConcurrent: 5 },
      tasks: [
        {
          id: 'T-1', title: 'Red', domain: 'ui', class: 'K', status: 'review', value: 3,
          blocks: [{ code: 'merge-stopped', from, note: 'lint' }],
          attempts: [{ id: attempt, state: 'ended' }],
        },
      ],
      question: {},
      resolved: [],
    });
    const f1 = at(5);
    const first = QB.board(queueWith(f1, 'a1')).inbox;
    const h = first.stuck.find((x: any) => x.id === 'T-1');
    expect(h.stop.from).toBe(f1);
    expect(h.attempt).toBe('a1');
    DS.markSeen(folder, DS.stuckCards(first, DEC));
    expect(DS.hideSeen(QB.board(queueWith(f1, 'a1')).inbox, DS.readSeen(folder), DEC).stuck.length).toBe(0);
    // The same code and note, a later round: a new card.
    expect(DS.hideSeen(QB.board(queueWith(at(1), 'a2')).inbox, DS.readSeen(folder), DEC).stuck.length).toBe(1);
  });

  it('pruneSeen drops the marks of cards no longer in the list, and writes only then', () => {
    DS.markSeen(folder, DS.stuckCards(inboxOf(silent(50)), DEC));
    expect(DS.pruneSeen(folder, ['unstick:T-1']).dropped).toBe(0);
    expect(DS.pruneSeen(folder, []).dropped).toBe(1);
    expect(DS.readSeen(folder)).toEqual({});
  });
});
