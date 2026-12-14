// =============================================================
// queueBoardJ14Data.test.ts: the server side of the board's tab count, shortcuts and quick filters (roadmap 0ø J1, J3,
// J4; plans/jira-vurdering-2026-11-18.md, owner answers 18.11 as recommended).
//
// Locks: every card carries changed_at, the newest of the task's own times (no new log file, owner answer 3), and
// gate_red for an open task whose gate failed (an open gate-red block, or a red gate_check). The display settings are
// gone since SETTINGS-CUT-A (always on).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const KK = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;
const T = require('../../../../plugin/scripts/orchestrator/lib/queueBoard.js') as any;
/* eslint-enable @typescript-eslint/no-require-imports */

describe('changed_at and gate_red on the cards', () => {
  const iso = (h: number) => new Date(Date.UTC(2026, 10, 20, h)).toISOString();
  const task = (id: string, extra: object) => ({
    id,
    title: `Task ${id}`,
    domain: 'ui',
    class: 'K',
    value: 5,
    content_min: 60,
    status: 'waiting',
    depends_on: [],
    waiting_on: [],
    owned_files: [`f/${id}.ts`],
    added_by: 'test',
    added_at: iso(1),
    ...extra,
  });
  const queue = {
    created: iso(0),
    limits: {},
    projects: { ex: { title: 'Example', prefixes: ['EX-'] } },
    tasks: [
      task('EX-1', {}),
      task('EX-2', { status: 'running', started: iso(3), picked_at: iso(2) }),
      task('EX-3', {
        status: 'waiting',
        blocks: [
          { code: 'merge-conflict', from: iso(2), to: iso(4) },
          { code: 'gate-red', from: iso(6) },
        ],
      }),
      task('EX-4', { status: 'review', started: iso(2), delivered: iso(5), gate_check: { ok: false, at: iso(7) } }),
      task('EX-5', { status: 'done', started: iso(2), done: iso(8), gate_check: { ok: false, at: iso(3) } }),
    ],
    question: {},
    resolutions: {},
    changelog: [],
  };
  const cards = () => {
    const b = T.board(queue);
    const all = new Map<string, any>();
    for (const list of Object.values(b.columns ?? {})) for (const k of list as any[]) all.set(k.id, k);
    return all;
  };

  it('changed_at is the newest of the task\'s own times', () => {
    const c = cards();
    expect(c.get('EX-1').changed_at).toBe(iso(1));
    expect(c.get('EX-2').changed_at).toBe(iso(3));
    expect(c.get('EX-3').changed_at).toBe(iso(6));
    expect(c.get('EX-4').changed_at).toBe(iso(7));
    expect(c.get('EX-5').changed_at).toBe(iso(8));
  });

  it('an owner edit (edited_at) counts as a change, so "Changed 24 h" sees it', () => {
    const q = { ...queue, tasks: [task('EX-9', { edited_at: iso(9) })] };
    const b = T.board(q);
    const card = Object.values(b.columns ?? {}).flat().find((k: any) => k.id === 'EX-9') as any;
    expect(card.changed_at).toBe(iso(9));
  });

  it('gate_red: an open gate-red block or a red gate check on an open task; a done task never', () => {
    const c = cards();
    expect(c.get('EX-1').gate_red).toBe(false);
    expect(c.get('EX-3').gate_red).toBe(true);
    expect(c.get('EX-4').gate_red).toBe(true);
    expect(c.get('EX-5').gate_red).toBe(false);
  });

  it('the pure helpers are exported for other readers', () => {
    expect(T.lastChanged({ added_at: iso(1), blocks: [{ from: iso(2), to: iso(9) }] })).toBe(iso(9));
    expect(T.lastChanged({})).toBeNull();
    expect(T.gateRed({ status: 'cancelled', gate_check: { ok: false } })).toBe(false);
  });
});
