// =============================================================
// awaySummary.test.ts: the "Since you left" join in lib/awaySummary.js (roadmap 3e, AW-1).
//
// Locks: the window rule (since last seen, 24 h, 7 days; a missing or too old mark falls back to 24 h and says so);
// the numbers (merged, recovered without the owner, blocked now, waiting on you, spend, longest stretch) on the same
// rules as lib/eventStatistics.js; the event list (newest first, failures marked, only ids, kinds, codes and times, never
// question or answer text); the empty answer when nothing happened; the CLI lines with "not read" instead of an empty
// part.
// =============================================================
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AW = require('../../../../plugin/scripts/orchestrator/lib/awaySummary.js');

const H = 3_600_000;
const NOW = Date.parse('2026-11-22T07:00:00.000Z');
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * H).toISOString();

/** A night: the queue starts at 21:40 (9 h 20 min ago), three tasks merge, one needs a fix round, one waits on the owner. */
function night() {
  const queue = {
    tasks: [
      { id: 'EX-1', status: 'done', started: at(9), delivered: at(8), done: at(7.5) },
      {
        id: 'EX-2',
        status: 'done',
        started: at(8),
        delivered: at(6),
        done: at(5),
        resumed: [{ reason: 'fix', round: 1, time: at(6.5) }],
      },
      { id: 'EX-3', status: 'done', started: at(4), done: at(3), external: true },
      { id: 'EX-4', status: 'waiting', waiting_on: ['Q1'], blocks: [{ code: 'merge-conflict', from: at(2) }] },
      { id: 'EX-5', status: 'done', started: at(30), done: at(28) },
      { id: 'EX-6', status: 'waiting', blocks: [{ code: 'dependency', from: at(1) }] },
    ],
    question: { Q1: { type: 'question', text: 'Secret owner text', added_at: at(2.5) } },
    resolutions: { Q0: { time: at(1.5), answer: 'private answer', by: 'owner' } },
    changelog: [],
  };
  const rows = [
    { time: at(9.3), event: 'queue-start', command: 'fill', running: 0 },
    { time: at(7), event: 'gate', track: 'EX-2', kind: 'quick', ok: false, failed: ['npm test'], attempt: 1 },
    { time: at(6.9), event: 'gate', track: 'EX-2', kind: 'quick', ok: true, failed: [], attempt: 2 },
    { time: at(6.5), event: 'fixRound', task: 'EX-2', reason: 'fix', round: 1 },
    { time: at(4.9), event: 'baseGate', tip: 'abc', ok: false, made_red_by: 'EX-2' },
    { time: at(4), event: 'push', remote: 'origin', branch: 'main', task_count: 2, tip: 'def' },
    { time: at(3.9), event: 'ciWatch', sha: 'def', verdict: 'check', red: 1 },
    { time: at(2), event: 'mergeConflict', task: 'EX-4', files: 2 },
    { time: at(0.5), event: 'queue-idle', since: at(9.3), duration_s: 31_000 },
    { time: at(9), event: 'session', session_id: 's1', usd: 2, orchestrator: true },
    { time: at(1), event: 'session', session_id: 's1', usd: 5.5, orchestrator: true },
    { time: at(40), event: 'gate', track: 'EX-5', kind: 'quick', ok: false, failed: ['lint'] },
  ];
  return { queue, rows };
}

describe('the window', () => {
  it('since last seen uses the mark', () => {
    const w = AW.resolveWindow({ choice: 'last-seen', seen: { at: at(9.5), by: 'board' }, now: NOW });
    expect(w).toMatchObject({ choice: 'last-seen', used: 'last-seen', from: NOW - 9.5 * H, to: NOW, note: null });
  });

  it('falls back to 24 h without a mark, and says so', () => {
    const w = AW.resolveWindow({ choice: 'last-seen', seen: null, now: NOW });
    expect(w).toMatchObject({ used: '24h', from: NOW - 24 * H, to: NOW });
    expect(w.note).toMatch(/no seen mark/);
  });

  it('falls back to 24 h when the mark is older than 7 days or in the future', () => {
    expect(AW.resolveWindow({ choice: 'last-seen', seen: { at: at(8 * 24) }, now: NOW })).toMatchObject({ used: '24h' });
    expect(AW.resolveWindow({ choice: 'last-seen', seen: { at: at(8 * 24) }, now: NOW }).note).toMatch(/7 days/);
    expect(AW.resolveWindow({ choice: 'last-seen', seen: { at: at(-1) }, now: NOW })).toMatchObject({ used: '24h' });
    expect(AW.resolveWindow({ choice: 'last-seen', seen: { at: 'not a time' }, now: NOW })).toMatchObject({ used: '24h' });
  });

  it('24 h and 7 days are fixed; an unknown choice is last-seen', () => {
    expect(AW.resolveWindow({ choice: '24h', seen: { at: at(2) }, now: NOW })).toMatchObject({ used: '24h', from: NOW - 24 * H });
    expect(AW.resolveWindow({ choice: '7d', now: NOW })).toMatchObject({ used: '7d', from: NOW - 7 * 24 * H });
    expect(AW.resolveWindow({ choice: 'week', seen: { at: at(3) }, now: NOW })).toMatchObject({ choice: 'last-seen', used: 'last-seen' });
    expect(AW.WINDOWS).toEqual(['last-seen', '24h', '7d']);
  });

  it('an explicit start (the board keeps its window for the visit) wins when it is inside 7 days', () => {
    expect(AW.resolveWindow({ choice: 'last-seen', from: NOW - 3 * H, seen: { at: at(1) }, now: NOW })).toMatchObject({
      used: 'last-seen',
      from: NOW - 3 * H,
    });
    expect(AW.resolveWindow({ choice: 'last-seen', from: NOW - 9 * 24 * H, now: NOW })).toMatchObject({ used: '24h' });
  });

  it('says the window in words', () => {
    const w = AW.resolveWindow({ choice: 'last-seen', seen: { at: at(9.5) }, now: NOW });
    expect(AW.windowText(w)).toMatch(/^since .+ \(9 h 30 min\)$/);
    expect(AW.windowText(AW.resolveWindow({ choice: '24h', now: NOW }))).toBe('last 24 hours');
    expect(AW.windowText(AW.resolveWindow({ choice: '7d', now: NOW }))).toBe('last 7 days');
  });
});

describe('the numbers', () => {
  it('counts the night on the statistics rules', () => {
    const { queue, rows } = night();
    const s = AW.awaySummary({ queue, rows, from: NOW - 10 * H, to: NOW, waiting: 3 });
    // EX-1, EX-2 merged; EX-3 is external, EX-5 merged before the window.
    expect(s.counts.merged).toBe(2);
    // EX-2's fix round, no owner action on it.
    expect(s.counts.recovered).toBe(1);
    // EX-4 has an open stuck blocker; EX-6 waits on a dependency, which is normal waiting.
    expect(s.counts.blocked).toBe(1);
    expect(s.counts.waiting).toBe(3);
    // The session grew from 2 to 5.5 inside the window: the first reading counts whole (as sessionCosts).
    expect(s.counts.spend_usd).toBe(5.5);
    expect(s.counts.longest_stretch_h).toBeGreaterThan(0);
    expect(s.empty).toBe(false);
  });

  it('spend is null without session rows, waiting null when not given', () => {
    const { queue } = night();
    const s = AW.awaySummary({ queue, rows: [], from: NOW - 10 * H, to: NOW });
    expect(s.counts.spend_usd).toBeNull();
    expect(s.counts.waiting).toBeNull();
  });
});

describe('the event list', () => {
  it('is newest first, only in the window, with failures marked', () => {
    const { queue, rows } = night();
    const s = AW.awaySummary({ queue, rows, from: NOW - 10 * H, to: NOW, max: 50 });
    const times = s.events.map((e: { time: string }) => Date.parse(e.time));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(times.every((x: number) => x >= NOW - 10 * H && x <= NOW)).toBe(true);
    const kinds = s.events.map((e: { kind: string }) => e.kind);
    for (const k of ['queue-start', 'started', 'gate-red', 'fix-round', 'base-red', 'merged', 'push', 'ci-red', 'conflict', 'blocked', 'question', 'answered', 'queue-idle'])
      expect(kinds).toContain(k);
    // The green gate rerun and the old red gate are not events.
    expect(s.events.filter((e: { kind: string }) => e.kind === 'gate-red')).toHaveLength(1);
    const fails = s.events.filter((e: { fail: boolean }) => e.fail).map((e: { kind: string }) => e.kind);
    expect(fails.sort()).toEqual(['base-red', 'blocked', 'ci-red', 'conflict', 'gate-red'].sort());
    // A merged external task is not an event either.
    expect(s.events.some((e: { task: string | null; kind: string }) => e.task === 'EX-3' && e.kind === 'merged')).toBe(false);
  });

  it('never carries question or answer text', () => {
    const { queue, rows } = night();
    const s = AW.awaySummary({ queue, rows, from: NOW - 10 * H, to: NOW, max: 50 });
    const all = JSON.stringify(s);
    expect(all).not.toMatch(/Secret owner text/);
    expect(all).not.toMatch(/private answer/);
    expect(s.events.find((e: { kind: string }) => e.kind === 'question')).toMatchObject({ task: 'EX-4', ref: 'Q1' });
  });

  it('gives every event without a `max`, as the board asks for them', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ time: at(1 + i / 100), event: 'push', task_count: 1 }));
    const s = AW.awaySummary({ queue: null, rows, from: NOW - 10 * H, to: NOW });
    expect([s.events.length, s.total_events, s.more]).toEqual([30, 30, 0]);
  });

  it('keeps the newest `max` and counts the rest', () => {
    const { queue, rows } = night();
    const s = AW.awaySummary({ queue, rows, from: NOW - 10 * H, to: NOW, max: 3 });
    expect(s.events).toHaveLength(3);
    expect(s.total_events).toBeGreaterThan(3);
    expect(s.more).toBe(s.total_events - 3);
    expect(s.events[0].kind).toBe('queue-idle');
  });

  it('is empty when nothing happened in the window', () => {
    const { queue, rows } = night();
    const s = AW.awaySummary({ queue, rows, from: NOW - 0.2 * H, to: NOW, waiting: 0 });
    expect(s.empty).toBe(true);
    expect(s.events).toEqual([]);
  });

  it('survives a broken queue and rows', () => {
    const s = AW.awaySummary({ queue: null, rows: [null, { event: 'gate' }, { time: 'x', event: 'push' }], from: 0, to: NOW });
    expect(s.empty).toBe(true);
    expect(s.counts.merged).toBe(0);
  });
});

describe('the CLI lines', () => {
  it('gives four parts and the event list', () => {
    const { queue, rows } = night();
    const w = AW.resolveWindow({ choice: 'last-seen', seen: { at: at(10) }, now: NOW });
    const s = AW.awaySummary({ queue, rows, from: w.from, to: w.to, waiting: 1, max: 20 });
    const text = AW.summaryLines(s, w).join('\n');
    expect(text).toMatch(/^Since you left: since .+/);
    expect(text).toMatch(/Done: 2 merged, 1 recovered without you/);
    expect(text).toMatch(/Stuck: 1 blocked now/);
    expect(text).toMatch(/Waiting on you: 1/);
    expect(text).toMatch(/Spend: \$5\.50/);
    expect(text).toMatch(/x EX-2 quick gate red: npm test/);
  });

  it('says "not read" instead of an empty part', () => {
    const { queue } = night();
    const w = AW.resolveWindow({ choice: '24h', now: NOW });
    const s = AW.awaySummary({ queue, rows: [], from: w.from, to: w.to });
    const text = AW.summaryLines(s, w).join('\n');
    expect(text).toMatch(/not read: spend -> no session cost rows in the window/);
    expect(text).toMatch(/not read: waiting on you ->/);
  });

  it('is one line when nothing ran', () => {
    const w = AW.resolveWindow({ choice: 'last-seen', seen: null, now: NOW });
    const s = AW.awaySummary({ queue: { tasks: [] }, rows: [], from: w.from, to: w.to, waiting: 0 });
    const lines = AW.summaryLines(s, w);
    expect(lines[0]).toMatch(/^Nothing ran since /);
    expect(lines.join('\n')).toMatch(/no seen mark/);
  });
});

// FL-3: the grouped digest on return. What waits is grouped by what the owner must do, in a fixed order, and numbered
// 1..n once across the groups, so "1, 3 as recommended" maps to ids. Empty groups are left out.
describe('digestGroups and digestLines (FL-3)', () => {
  const item = (verb: string, kind: string, id: string, x: object = {}) => ({ verb, kind, id, title: `Title ${id}`, kindName: kind, options: [], ...x });
  const items = [
    item('unstick', 'stuck-silent', 'T-3', { kindName: 'Silent' }),
    item('decide', 'question', 'Q-1', { recommendation: 'Vendor B' }),
    item('check', 'qa', 'T-9', { kindName: 'QA' }),
    item('decide', 'owner-task', 'Q-2', { kindName: 'Owner task' }),
    item('approve', 'proposed', 'T-5', { kindName: 'Proposed', options: [{ label: 'Approve', recommended: true }] }),
    item('decide', 'question', 'Q-7'),
  ];
  const extra = [
    { group: 'release', id: 'push', text: '12 commits held on main, not pushed' },
    { group: 'batch', id: 'batch', text: '2 small tasks wait in the batch queue (T-11, T-12)' },
  ];

  it('groups in the fixed order, numbers 1..n once, and a kind on the question wins', () => {
    const g = AW.digestGroups({ items, extra, kinds: { 'Q-7': 'release' } });
    expect(g.map((x: { title: string }) => x.title)).toEqual([
      'Decide before build',
      'You must do yourself',
      'Before release',
      'Small findings to batch',
      'Operations',
    ]);
    const flat = g.flatMap((x: { items: { nr: number; id: string }[] }) => x.items.map((i) => `${i.nr}:${i.id}`));
    expect(flat).toEqual(['1:Q-1', '2:T-5', '3:T-9', '4:Q-2', '5:Q-7', '6:push', '7:batch', '8:T-3']);
  });

  it('empty groups are left out; nothing waiting is no group', () => {
    const g = AW.digestGroups({ items: [item('unstick', 'stuck-silent', 'T-3')], extra: [] });
    expect(g.map((x: { key: string }) => x.key)).toEqual(['ops']);
    expect(AW.digestGroups({ items: [], extra: [] })).toEqual([]);
    expect(AW.digestLines([])).toEqual([]);
  });

  it('the lines: a header, each group with its numbered items and [id], the recommendation, one answer line', () => {
    const lines = AW.digestLines(AW.digestGroups({ items, extra }), { ravenseat: 'rs' });
    expect(lines[0]).toBe('Waiting on you: 8, grouped by what you do');
    expect(lines).toContain('Decide before build');
    expect(lines).toContain('  1. [Q-1] Title Q-1 (recommended: Vendor B)');
    expect(lines).toContain('  2. [T-5] Proposed: Title T-5 (recommended: Approve)');
    expect(lines).toContain('  6. [push] 12 commits held on main, not pushed');
    expect(lines.at(-1)).toMatch(/^Answer by number, for example "1, 3 as recommended"/);
    expect(lines.indexOf('Operations')).toBeGreaterThan(lines.indexOf('Small findings to batch'));
  });
});

// EVENTS-HONEST-1 (M3): one CI event per commit, with its last verdict (as the CI pass rate); only a red verdict is red.
describe('CI events', () => {
  const SHA = 'abcdef1234';
  const ci = (hoursAgo: number, verdict: string | null, sha: string | null = SHA) => ({ time: at(hoursAgo), event: 'ciWatch', sha, verdict });
  type Event = { kind: string; text: string; fail: boolean; time: string };
  const events = (rows: object[], from = NOW - 10 * H): Event[] => AW.awaySummary({ queue: null, rows, from, to: NOW }).events;

  it('two rows for one commit give one event, at the time of the last one', () => {
    expect(events([ci(3, 'check'), ci(2, 'check')])).toEqual([expect.objectContaining({ kind: 'ci-red', text: 'CI red on abcdef1', fail: true, time: at(2) })]);
  });

  it('a commit whose last verdict is red always shows, in any row order', () => {
    for (const red of ['check', 'red'])
      for (const before of ['green', 'infra', 'timeout', 'none']) {
        const rows = [ci(3, before), ci(2, red)];
        for (const list of [rows, [...rows].reverse()]) expect(events(list).map((e) => e.text), `${before} then ${red}`).toEqual(['CI red on abcdef1']);
      }
    // The same time twice: the later row in the log is the last one.
    expect(events([ci(2, 'green'), ci(2, 'check')])).toHaveLength(1);
    // A green row outside the window, or one with no readable time, hides nothing.
    expect(events([ci(2, 'check'), ci(-1, 'green'), { ...ci(1, 'green'), time: 'x' }])).toHaveLength(1);
    // Another commit's green run hides nothing either.
    expect(events([ci(2, 'check'), ci(1, 'green', 'fedcba9876')])).toHaveLength(1);
  });

  it('the last row wins whatever it says: a red run hides behind a later time-out, trouble or no run', () => {
    const last = (verdict: string) => events([ci(3, 'check'), ci(2, verdict)]).map((e) => [e.kind, e.text, e.fail]);
    expect(last('timeout')).toEqual([['ci', 'CI watch timed out on abcdef1', true]]);
    expect(last('infra')).toEqual([['ci', 'CI infrastructure trouble on abcdef1', true]]);
    expect(last('none')).toEqual([['ci', 'CI had no run on abcdef1', false]]);
  });

  it('a commit that ended green is no event', () => {
    expect(events([ci(3, 'check'), ci(2, 'green')])).toEqual([]);
  });

  it('a row with no commit is shown by itself', () => {
    expect(events([ci(3, 'check', null), ci(2, 'check', null), ci(1, 'green', null)]).map((e) => e.text)).toEqual(['CI red', 'CI red']);
  });

  it('an unknown verdict is shown as unknown, not red, and the other verdicts by their own name', () => {
    const of = (verdict: string | null) => events([ci(1, verdict)])[0];
    for (const v of ['odd-word', null]) expect(of(v)).toMatchObject({ kind: 'ci', text: 'CI verdict unknown on abcdef1', fail: false });
    expect(of('infra')).toMatchObject({ kind: 'ci', text: 'CI infrastructure trouble on abcdef1', fail: true });
    expect(of('timeout')).toMatchObject({ kind: 'ci', text: 'CI watch timed out on abcdef1', fail: true });
    expect(of('none')).toMatchObject({ kind: 'ci', text: 'CI had no run on abcdef1', fail: false });
  });
});

// GT-1 item 4: a track's own gate run that ran nothing (NOT RUN: ok false, exit 4, failed [], not_run) is not a red gate.
describe('a NOT RUN gate row', () => {
  it('is never shown as a red gate', () => {
    const rows = [{ time: at(1), event: 'gate', track: 'EX-9', kind: 'quick', ok: false, exit: 4, failed: [], not_run: ['npm run t'] }];
    const s = AW.awaySummary({ queue: null, rows, from: NOW - 2 * H, to: NOW });
    expect(s.events.filter((e: { kind: string }) => e.kind === 'gate-red')).toEqual([]);
  });
});
