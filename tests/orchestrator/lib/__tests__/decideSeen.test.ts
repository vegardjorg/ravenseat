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

  it('pruneSeen drops the marks of cards no longer in the list, and writes only then', () => {
    DS.markSeen(folder, DS.stuckCards(inboxOf(silent(50)), DEC));
    expect(DS.pruneSeen(folder, ['unstick:T-1']).dropped).toBe(0);
    expect(DS.pruneSeen(folder, []).dropped).toBe(1);
    expect(DS.readSeen(folder)).toEqual({});
  });
});
