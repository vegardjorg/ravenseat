// =============================================================
// pulseSaid.test.ts: pulse-check's shown-lines memory (lib/pulseSaid.js, TOKEN-5).
//
// Locks: (1) a second pulse with the same conflicts leaves the CONFLICTS line out and gives one Unchanged line;
// (2) a changed conflict set (one more, one fewer) prints in full; a pair named the other way round is no change;
// (3) INSPECTION is keyed on its ids, STUCK on its state, task and level, so a raised severity prints in full while new
// wording or a new time does not; (4) shown is not handled: the line comes back after remindMin, in a new session and
// with full; (5) other lines (RECEIVE, HUNG ...) are never hidden; (6) apply writes the memory only when it changed and
// never on skip; forget drops it; (7) two pulses through pulse-check's own steps (items and sweep lines filtered by
// the exact text in hidden) show one Unchanged line and the other lines (cicd-RV13).
// Pure logic plus a temporary folder; starts no process.
// =============================================================
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Counts = { conflicts: number; inspections: number; stuck: number };
type Memory = { epoch?: string; shown?: Record<string, { sig: string; at: string }> };
type Filtered = { hidden: Set<string>; counts: Counts; memory: Memory };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PS = require('../../../../plugin/scripts/orchestrator/lib/pulseSaid.js') as {
  SHOWN_FILE: string;
  filter: (
    lines: string[],
    opts?: { memory?: Memory; epoch?: string; now?: number; remindMin?: number; full?: boolean; once?: Map<string, object>; keep?: (key: string) => boolean },
  ) => Filtered;
  unchangedLine: (counts: Counts, opts?: { cli?: string }) => string | null;
  apply: (folder: string, lines: string[], opts?: object) => { hidden: Set<string>; line: string | null };
  forget: (folder: string) => boolean;
};

const temporary: string[] = [];
afterAll(() => {
  for (const d of temporary) fs.rmSync(d, { recursive: true, force: true });
});

const NOW = Date.parse('2026-12-14T10:00:00Z');
const MIN = 60_000;
const conflicts = (...parts: string[]) => `CONFLICTS: ${parts.join('; ')}. Next: ravenseat orchestrator pulse`;
const AB = 'PREDICTED CONFLICT A-1 x B-2: lib/x.js';
const BA = 'PREDICTED CONFLICT B-2 x A-1: lib/x.js';
const CD = 'PREDICTED CONFLICT C-3 x D-4: lib/y.js';
const BASE = 'CONFLICTS WITH BASE: E-5: lib/z.js';

/** Two pulses: the first with `first`, the second with `second`, `gapMin` minutes later. */
function twice(first: string[], second: string[], { gapMin = 5, epoch = 's|1', epoch2 = epoch, full = false } = {}) {
  const one = PS.filter(first, { epoch, now: NOW });
  return PS.filter(second, { memory: one.memory, epoch: epoch2, now: NOW + gapMin * MIN, full });
}

describe('WAKE-ONCE-1: lines the caller judges (once), and the keys of the other caller (keep)', () => {
  const once = (line: string, kind: string) => new Map([[line, { key: `${kind} A`, sig: 'x', kind }]]);
  it('an owner line has no reminder; a wake line has; a new session and full say both', () => {
    for (const [kind, later] of [['owner', 1], ['wake', 0]] as const) {
      const one = PS.filter(['L'], { epoch: 's', now: NOW, once: once('L', kind) });
      expect(one.hidden.size).toBe(0);
      const at = (o: object) => PS.filter(['L'], { memory: one.memory, epoch: 's', now: NOW + 5 * MIN, once: once('L', kind), ...o }).hidden.size;
      expect(at({})).toBe(1);
      expect(at({ now: NOW + 600 * MIN })).toBe(later);
      expect(at({ epoch: 't' })).toBe(0);
      expect(at({ full: true })).toBe(0);
    }
  });
  it("pulse-check keeps the event pulse's keys and forgets its own", () => {
    const memory = { epoch: 's', shown: { 'wake HUNG A': { sig: 'x', at: new Date(NOW).toISOString() }, 'owner WIRING A': { sig: 'x', at: new Date(NOW).toISOString() } } };
    expect(Object.keys(PS.filter([], { memory, epoch: 's', now: NOW }).memory.shown ?? {})).toEqual(['wake HUNG A']);
    expect(Object.keys(PS.filter([], { memory, epoch: 's', now: NOW, keep: (k) => !k.startsWith('wake ') }).memory.shown ?? {})).toEqual(['owner WIRING A']);
  });
});

describe('pulseSaid: conflicts said once, then on change', () => {
  it('a second pulse with the same conflicts hides the line and counts it for one Unchanged line', () => {
    const line = conflicts(AB, BASE);
    const first = PS.filter([line], { epoch: 's|1', now: NOW });
    expect(first.hidden.size).toBe(0);
    const second = twice([line], [line]);
    expect([...second.hidden]).toEqual([line]);
    expect(second.counts).toEqual({ conflicts: 2, inspections: 0, stuck: 0, held: 0, reentry: 0 });
    expect(PS.unchangedLine(second.counts)).toMatch(/^Unchanged: 2 conflicts, 0 inspections \(shown in full before, still open; /);
  });

  it('a changed conflict set prints in full: one more, one fewer; a pair the other way round is the same', () => {
    expect(twice([conflicts(AB)], [conflicts(AB, CD)]).hidden.size).toBe(0);
    expect(twice([conflicts(AB, CD)], [conflicts(CD)]).hidden.size).toBe(0);
    expect(twice([conflicts(AB)], [conflicts(BA)]).hidden.size).toBe(1);
  });

  it('a conflict set that went away and came back is new', () => {
    const one = PS.filter([conflicts(AB)], { epoch: 's|1', now: NOW });
    const gone = PS.filter(['SILENT'], { memory: one.memory, epoch: 's|1', now: NOW + MIN });
    const back = PS.filter([conflicts(AB)], { memory: gone.memory, epoch: 's|1', now: NOW + 2 * MIN });
    expect(back.hidden.size).toBe(0);
  });
});

describe('pulseSaid: inspection and stuck signatures', () => {
  const ins = (n: number, ids: string) => `INSPECTION ${n} recurring failure(s) due for a proposal (${ids}). Next: ravenseat orchestrator pulse`;
  it('INSPECTION is keyed on its ids', () => {
    expect(twice([ins(2, 'F-1, F-2')], [ins(2, 'F-1, F-2')]).counts.inspections).toBe(2);
    expect(twice([ins(2, 'F-1, F-2')], [ins(3, 'F-1, F-2, F-3')]).hidden.size).toBe(0);
  });

  it('STUCK keeps state, task and level: new wording is no change, a raised severity is', () => {
    const quiet = (min: number) => `STUCK silent T-1: quiet for ${min} min. Next: ravenseat resume T-1`;
    const again = 'STUCK silent T-1: quiet for 40 min. The sweep acted once already (2026-12-14T09:00Z); now it is yours. Next: x';
    const same = twice([quiet(20)], [quiet(25)]);
    expect(same.counts.stuck).toBe(1);
    expect(twice([quiet(20)], [again]).hidden.size).toBe(0);
    expect(twice([quiet(20)], ['STUCK silent T-2: quiet for 20 min. Next: y']).hidden.size).toBe(0);
  });
});

describe('pulseSaid: HELD blocks and REENTRY CONFLICT lines (HF-FLOW-A)', () => {
  const held = (n: number) => `HELD H-1 blocks ${n} waiting task(s) (lib/x.js); ravenseat pulse-check --unhold H-1`;
  const reentry = (files: string) => `REENTRY CONFLICT R-1: ${files}; Next: ravenseat resume R-1 --reason fix`;
  it('said once per state: the same line is hidden and counted, a changed one prints in full', () => {
    const same = twice([held(2), reentry('lib/a.js')], [held(2), reentry('lib/a.js')]);
    expect(same.hidden.size).toBe(2);
    expect(PS.unchangedLine(same.counts)).toMatch(/1 held blocking, 1 reentry conflict /);
    expect(twice([held(2)], [held(3)]).hidden.size).toBe(0);
    expect(twice([reentry('lib/a.js')], [reentry('lib/a.js, lib/b.js')]).hidden.size).toBe(0);
  });
});

describe('pulseSaid: shown is not handled', () => {
  const line = conflicts(AB);
  it('comes back in full after remindMin, in a new session and with full', () => {
    expect(twice([line], [line], { gapMin: 61 }).hidden.size).toBe(0);
    expect(twice([line], [line], { epoch2: 's|2' }).hidden.size).toBe(0);
    expect(twice([line], [line], { full: true }).hidden.size).toBe(0);
  });

  it('an unchanged line keeps its first time, so the reminder still comes after remindMin', () => {
    const one = PS.filter([line], { epoch: 's|1', now: NOW });
    const two = PS.filter([line], { memory: one.memory, epoch: 's|1', now: NOW + 40 * MIN });
    expect(two.hidden.size).toBe(1);
    const three = PS.filter([line], { memory: two.memory, epoch: 's|1', now: NOW + 70 * MIN });
    expect(three.hidden.size).toBe(0);
  });

  it('never hides other lines', () => {
    const other = ['RECEIVE R-1: delivered. Next: ravenseat receive R-1', 'HUNG R-2: merge run m-1 has run 9 min', 'RUN receive-x1 finished'];
    const r = twice(other, other);
    expect(r.hidden.size).toBe(0);
    expect(PS.unchangedLine(r.counts)).toBeNull();
  });
});

describe('pulseSaid: the memory file', () => {
  const folder = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-said-'));
    temporary.push(d);
    return d;
  };
  const file = (d: string) => path.join(d, PS.SHOWN_FILE);

  it('apply writes on the first show, hides on the second, and forget drops the memory', () => {
    const d = folder();
    const cursor = { session: 'night', session_id: 'abc' };
    const line = conflicts(AB);
    expect(PS.apply(d, [line], { cursor, now: NOW }).line).toBeNull();
    expect(fs.existsSync(file(d))).toBe(true);
    const second = PS.apply(d, [line], { cursor, now: NOW + MIN });
    expect(second.hidden.has(line)).toBe(true);
    expect(second.line).toMatch(/^Unchanged: 1 conflict, 0 inspections /);
    expect(PS.forget(d)).toBe(true);
    expect(fs.existsSync(file(d))).toBe(false);
  });

  it('writes nothing without such lines, and nothing on skip', () => {
    const d = folder();
    PS.apply(d, ['RECEIVE R-1: delivered'], { now: NOW });
    expect(fs.existsSync(file(d))).toBe(false);
    const r = PS.apply(d, [conflicts(AB)], { now: NOW, skip: true });
    expect(r.hidden.size).toBe(0);
    expect(fs.existsSync(file(d))).toBe(false);
  });

  // cicd-RV13 (TOKEN-5 review L2): the contract cli/pulseCheck.mjs builds on. It passes the items and the sweep's
  // display lines to apply in one list and drops each line whose exact text is in `hidden`, then adds `line`. The same
  // steps here, on two pulses, without starting the CLI (that would be a process test, not a unit test).
  it('two pulses through the pulse-check steps: the second shows the other lines and one Unchanged line', () => {
    const d = folder();
    const cursor = { session: 'day', session_id: 'p1' };
    const items = [conflicts(AB), 'RECEIVE R-1: delivered. Next: ravenseat receive R-1'];
    const sweep = ['STUCK silent T-1: quiet for 20 min. Next: ravenseat resume T-1'];
    const pulse = (now: number) => {
      const said = PS.apply(d, [...items, ...sweep], { cursor, now });
      const shown = items.filter((l) => !said.hidden.has(l));
      const out = [shown.length ? `ACTION: ${shown.length}` : 'SILENT', ...shown];
      if (said.line) out.push(said.line);
      out.push(...sweep.filter((l) => !said.hidden.has(l)));
      return out;
    };
    const first = pulse(NOW);
    expect(first).toEqual(['ACTION: 2', ...items, ...sweep]);
    const second = pulse(NOW + MIN);
    expect(second[0]).toBe('ACTION: 1');
    expect(second).toContain(items[1]);
    expect(second).not.toContain(items[0]);
    expect(second).not.toContain(sweep[0]);
    expect(second.filter((l) => l.startsWith('Unchanged: '))).toHaveLength(1);
    expect(second.find((l) => l.startsWith('Unchanged: '))).toMatch(/^Unchanged: 1 conflict, 0 inspections/);
  });

  it('an anchor or a line that a guardAsk reason quotes asks about no other wiring item (cli/pulse/collect.mjs)', async () => {
    const { ownerOnlyLines } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');
    const at = '.github/workflows/ci.yml';
    const long = `# W2 of W ${'and more words '.repeat(6)}`.trim();
    const cases = [
      { full: 'after `# W2 of W`: `x`', content: 'no such line' },
      { full: `before \`${long}\`: \`x\``, content: 'no such line' },
      { full: 'after `here`: `# W2 of W`', content: 'here\n# W2 of W' },
    ];
    for (const { full, content } of cases) {
      const item = { id: 'W1', status: 'open', file: at, text: 'cut', full };
      const why = WA.applyEdit(content, WA.parseEdit(full), at).error;
      expect(why, full).toContain('`# W2 of W');
      const queue = (more: string) => ({
        resolved: [],
        question: { Q: { text: `${WA.guardAsk('W', item, why)}${more}` } },
        tasks: [{ id: 'W', status: 'done', waiting_on: ['Q'], wiring: [item, { id: 'W2', status: 'open', file: at, text: 'other' }] }],
      });
      const line = [`WIRING W: 2 open item(s) (W1 ${at}; W2 ${at}). Apply each on the base branch and commit it.`];
      expect(ownerOnlyLines(queue(''), line).size, full).toBe(0);
      expect(ownerOnlyLines(queue(' And W2 of W?'), line).size, full).toBe(1);
    }
  });

  it('keeps no line text in the memory', () => {
    const d = folder();
    PS.apply(d, [conflicts(AB)], { now: NOW });
    expect(fs.readFileSync(file(d), 'utf8')).not.toMatch(/lib\/x\.js|A-1/);
  });
});
