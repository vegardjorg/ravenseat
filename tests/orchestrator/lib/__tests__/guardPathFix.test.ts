// =============================================================
// guardPathFix.test.ts: the classifier that lets merge apply a dead test path in .ravenseat/guards.json by itself
// (GUARD-PATH-AUTO-1, lib/wiringApply.js pathFixItems), and everything it must leave with the owner.
// Pure logic: no process is started. The merge step on a real git repo is in __tests__/wiringApplyFlow.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

const AU = require('../../../../plugin/scripts/orchestrator/lib/autonomy.js');
const WA = require('../../../../plugin/scripts/orchestrator/lib/wiringApply.js');

const REG = '.ravenseat/guards.json';
const OLD = 'tests/guards/insp-53.test.mjs';
const PARENT = 'tests/guards/insp-46.test.mjs';
const guard = (id: string, command: string | null, more = {}) => ({ id, title: `Title ${id}`, kind: 'gate', command, ...more, status: 'active' });
const TEXT = JSON.stringify(
  {
    version: 1,
    guards: [
      guard('G-40', `node --test ${PARENT}`),
      guard('G-41', `node --test ${OLD}`),
      guard('G-42', `node --test tests/guards/a.test.mjs tests/guards/b.test.mjs`),
      guard('G-43', null, { fixture: 'tests/guards/f.test.mjs' }),
      guard('G-44', 'node scripts/old-check.mjs'),
    ],
  },
  null,
  2,
);
const LIVE = new Set([PARENT, 'tests/guards/a.test.mjs', 'tests/guards/c.test.mjs', 'scripts/new-check.mjs']);
const DELETED = new Set([OLD, 'tests/guards/b.test.mjs', 'tests/guards/f.test.mjs', 'scripts/old-check.mjs']);
/** What the merge added or changed: on the tip, but not a.test.mjs, which it left alone. */
const CHANGED = new Set([PARENT, 'tests/guards/c.test.mjs', 'scripts/new-check.mjs']);

const item = (full: string, id = 'W1', file = REG) => ({ id, file, text: full.slice(0, 200), full, status: 'open' });
const swap = (from: string, to: string) => `replace \`${from}\` with \`${to}\``;
const judge = (items: object[], over = {}) =>
  WA.pathFixItems({ items, reportText: '', readFile: () => TEXT, deleted: DELETED, changed: CHANGED, exists: (p: string) => LIVE.has(p), ...over });
const taken = (full: string, over = {}) => [...judge([item(full)], over).fixes.keys()];

describe('pathFixItems: a path fix', () => {
  it('a deleted test path swapped for its merged parent is mechanical', () => {
    const r = judge([item(swap(OLD, PARENT))]);
    expect(r.fixes.get('W1')).toEqual([{ guard: 'G-41', field: 'command', from: OLD, to: PARENT }]);
  });

  it('a dead path dropped from a command that keeps a live one, and a dead fixture swapped', () => {
    expect(judge([item(swap('a.test.mjs tests/guards/b.test.mjs', 'a.test.mjs'))]).fixes.get('W1')).toEqual([
      { guard: 'G-42', field: 'command', from: 'tests/guards/b.test.mjs', to: null },
    ]);
    // A drop names no new file, so it needs no fact about what the merge changed.
    expect(taken(swap('a.test.mjs tests/guards/b.test.mjs', 'a.test.mjs'), { changed: undefined })).toEqual(['W1']);
    expect(taken(swap('tests/guards/f.test.mjs', 'tests/guards/c.test.mjs'))).toEqual(['W1']);
    expect(taken(swap('scripts/old-check.mjs', 'scripts/new-check.mjs'))).toEqual(['W1']);
  });

  it('each item is judged on its own: a real guard change beside a path fix stays', () => {
    const r = judge([item(swap('"Title G-40"', '"Other"'), 'W1'), item(swap(OLD, PARENT), 'W2')]);
    expect([...r.fixes.keys()]).toEqual(['W2']);
    expect(r.reasons.get('W1')).toMatch(/more than a path/);
  });
});

describe('pathFixItems: never', () => {
  it('never: an item that adds or removes a guard rule', () => {
    const added = JSON.stringify(guard('G-99', `node --test ${PARENT}`));
    expect(taken(swap('"guards": [', `"guards": [ ${added},`))).toEqual([]);
    const g41 = { version: 1, guards: [guard('G-40', `node --test ${PARENT}`), guard('G-41', `node --test ${OLD}`)] };
    const flat = JSON.stringify(g41);
    const removed = `,${JSON.stringify(g41.guards[1])}`;
    expect(flat).toContain(removed);
    expect(taken(swap(removed, ' '), { readFile: () => flat })).toEqual([]);
    // One rule out and one in: the count is the same.
    expect(taken(swap(removed, `,${added}`), { readFile: () => flat })).toEqual([]);
  });

  it('never: an item naming a path that still exists on the tip', () => {
    const exists = (p: string) => LIVE.has(p) || p === OLD;
    expect(taken(swap(OLD, PARENT), { exists })).toEqual([]);
    expect(taken(swap('tests/guards/a.test.mjs', 'tests/guards/c.test.mjs'))).toEqual([]);
  });

  it('never: a path this merge did not delete, or a new path that is not on the tip', () => {
    expect(taken(swap(OLD, PARENT), { deleted: new Set() })).toEqual([]);
    expect(taken(swap(OLD, 'tests/guards/gone.test.mjs'))).toEqual([]);
  });

  // GUARD-SWAP-1: a file the merge left alone does not show that it took over what the deleted one proved.
  it.each([
    ['a test', 'G-41 command', OLD, 'tests/guards/a.test.mjs'],
    ['a fixture', 'G-43 fixture', 'tests/guards/f.test.mjs', 'tests/guards/a.test.mjs'],
    ['a file that is no test', 'G-44 command', 'scripts/old-check.mjs', 'scripts/idle-check.mjs'],
  ])('never: %s swapped for a file this merge did not add or change, with the reason', (_what, where, from, to) => {
    const over = { exists: (p: string) => LIVE.has(p) || p === to };
    const r = judge([item(swap(from, to))], over);
    expect([...r.fixes.keys()]).toEqual([]);
    expect(r.reasons.get('W1')).toBe(`${where}: ${to} is on the tip, but this merge did not add or change it`);
    // The same swap is a path fix once the merge changed the new file; without the fact it is not.
    expect(taken(swap(from, to), { ...over, changed: new Set([to]) })).toEqual(['W1']);
    expect(taken(swap(from, to), { ...over, changed: undefined })).toEqual([]);
  });

  it.each([
    ['another field', swap('"Title G-41"', '"x"')],
    ['the status', swap(`${OLD}",\n      "status": "active"`, `${PARENT}",\n      "status": "retired"`)],
    ['a flag beside the path', swap(OLD, `${PARENT} --test-name-pattern=none`)],
    ['another program', swap(`node --test ${OLD}`, `echo ${PARENT}`)],
    ['a shell operator', swap(OLD, `${PARENT} || true`)],
    ['a second path added', swap(OLD, `${PARENT} tests/guards/c.test.mjs`)],
    ['the only path dropped', swap(`--test ${OLD}`, '--test')],
    ['a test swapped for a file that is no test', swap(OLD, 'scripts/new-check.mjs')],
    ['a path out of the repo', swap(OLD, `../${PARENT}`)],
    ['a hidden duplicate key', swap(`"command": "node --test ${OLD}"`, `"command": "echo", "command": "node --test ${PARENT}"`)],
    ['text that is no JSON', swap(`${OLD}"`, PARENT)],
    ['free text', `change ${OLD} to ${PARENT}`],
    ['a guards command', `ravenseat guards add x, ${swap(OLD, PARENT)}`],
  ])('never: %s', (_what, full) => {
    const r = judge([item(full)]);
    expect([...r.fixes.keys()]).toEqual([]);
    // The classifier refuses it, not a wrong anchor in this test.
    expect(r.reasons.get('W1')).toMatch(/^(?!.*the anchor)./);
  });

  it('only the guard registry itself, and nothing when it cannot be read', () => {
    expect([...judge([item(swap(OLD, PARENT), 'W1', '.claude/settings.json')]).fixes.keys()]).toEqual([]);
    expect(taken(swap(OLD, PARENT), { readFile: () => null })).toEqual([]);
  });
});

describe('decideWire and autoWire with path fixes', () => {
  const TIP = 'c'.repeat(40);
  const PRE = 'a'.repeat(40);
  const task = { id: 'T-1', wiring: [item(swap(OLD, PARENT), 'W1'), item('after `a`: `b`', 'W2', 'src/a.js')] };

  it('below mode full only the proven path fixes are taken', () => {
    for (const mode of ['off', 'safe']) {
      expect(AU.decideWire(task, { mode, tip: TIP })).toBeNull();
      const a = AU.decideWire(task, { mode, tip: TIP, pathFixes: new Set(['W1']) });
      expect(a).toMatchObject({ kind: 'wire', manual: [] });
      expect(a.items.map((x: { id: string }) => x.id)).toEqual(['W1']);
    }
  });

  it('the executor proves a guards.json item itself: without the facts it refuses', () => {
    const io = { readFile: () => TEXT, headNow: () => PRE, writeFile: () => {}, commit: () => TIP, gate: () => ({ ok: true }), fastForward: () => ({ ok: true }), reset: () => {} };
    const x = { id: 'T-1', items: [task.wiring[0]], reportText: '', preSha: PRE, io };
    expect(WA.autoWire(x).kind).toBe('refused');
    expect(WA.autoWire({ ...x, pathFacts: { deleted: new Set(), exists: () => true } }).kind).toBe('refused');
    const facts = { deleted: DELETED, changed: CHANGED, exists: (p: string) => LIVE.has(p) };
    expect(WA.autoWire({ ...x, pathFacts: { ...facts, changed: new Set() } }).kind).toBe('refused');
    expect(WA.autoWire({ ...x, pathFacts: facts })).toMatchObject({ kind: 'applied', applied: ['W1'] });
  });
});
