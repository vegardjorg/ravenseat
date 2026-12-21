// =============================================================
// inspection.test.ts: the inspection queue (lib/inspection.js): failures that repeat become ONE proposal to the owner.
//
// Locks: (1) one entry per signature with count, incidents, first/last seen, sources and example tasks; (2) the threshold
// counts incidents (a task's reruns of the same red gate are one) within the window; (3) an entry over it is due once,
// becomes proposed, and follows its task (approved, built, rejected); (4) a rejected entry stays rejected until its
// incidents double; (5) snooze holds it until the date; (6) at most MAX_OPEN proposals at a time; (7) the proposal task
// is a proposal (never approved), names the signature, and asks for a guard or nothing; (8) the settings.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const I = require('../../../../plugin/scripts/orchestrator/lib/inspection');
const FS = require('../../../../plugin/scripts/orchestrator/lib/failureSignature');
/* eslint-enable @typescript-eslint/no-require-imports */

const NOW = Date.parse('2026-11-13T12:00:00Z');
const day = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const SETUP = I.setupOf({});

/** A red gate row as gates.mjs writes it. */
const red = (track: string | null, daysAgo: number, command = 'npm run scan', excerpt = 'Error: leaks found: <n>') => ({
  time: day(daysAgo),
  event: 'gate',
  track,
  branch: track ? `queue/${track}` : 'main',
  kind: 'full',
  gates: [command],
  failed: [command],
  errors: { [command]: excerpt },
});
const occ = (rows: object[]) => FS.occurrences(rows);
const scan = (state: unknown, rows: object[], tasks: object[] = [], o: Record<string, unknown> = {}) =>
  I.scan(state, { occurrences: occ(rows), tasks, now: NOW, setup: SETUP, ...o });

describe('the settings', () => {
  it('defaults: on, 2 repeats, 30 days; off and own values are read', () => {
    expect(I.DEFAULTS).toEqual({ mode: 'on', minRepeats: 2, windowDays: 30 });
    expect(SETUP).toMatchObject({ mode: 'on', enabled: true, minRepeats: 2, windowDays: 30 });
    expect(I.setupOf({ inspection: { mode: 'off', minRepeats: 4, windowDays: 7 } })).toMatchObject({ enabled: false, minRepeats: 4, windowDays: 7 });
    // Nonsense falls back to the default.
    expect(I.setupOf({ inspection: { minRepeats: 0, windowDays: 'x' } })).toMatchObject({ minRepeats: 2, windowDays: 30 });
  });
});

describe('one entry per signature', () => {
  it('count, incidents, first and last seen, sources and example tasks', () => {
    const rows = [red('A-1', 10), red('A-1', 9), red('B-2', 3)];
    const { state } = scan(null, rows);
    const entries = Object.values(state.entries) as Record<string, unknown>[];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      name: 'npm run scan',
      excerpt: 'Error: leaks found: <n>',
      count: 3,
      incidents: 2,
      firstSeen: day(10),
      lastSeen: day(3),
      sources: ['gate'],
      tasks: ['B-2', 'A-1'],
    });
  });

  it('the same failure from a gate and from CI is one entry with both sources only when name and excerpt match; others stay apart', () => {
    const rows = [red('A-1', 2), red('A-2', 2, 'npm test', 'FAIL src/a.test.ts'), { time: day(1), event: 'ciWatch', sha: 'abc1234', verdict: 'check', task: 'CI-abc1234', failures: [{ name: 'npm run scan', excerpt: 'Error: leaks found: <n>' }] }];
    const { state } = scan(null, rows);
    const byName = Object.fromEntries((Object.values(state.entries) as { name: string; sources: string[] }[]).map((e) => [e.name, e]));
    expect(byName['npm run scan'].sources).toEqual(['ci', 'gate']);
    expect(byName['npm test'].sources).toEqual(['gate']);
  });

  it('only the window counts', () => {
    const { state } = scan(null, [red('A-1', 40), red('B-2', 35), red('C-3', 1)]);
    expect(Object.values(state.entries)[0]).toMatchObject({ count: 1, incidents: 1 });
  });
});

describe('the threshold and the proposal', () => {
  it('reruns in one task are one incident: not due; a second task makes it due', () => {
    let r = scan(null, [red('A-1', 5), red('A-1', 5), red('A-1', 4)]);
    expect(r.due).toEqual([]);
    expect((Object.values(r.state.entries)[0] as { status: string }).status).toBe('watching');
    r = scan(r.state, [red('A-1', 5), red('B-2', 1)]);
    expect(r.due.map((e: { name: string }) => e.name)).toEqual(['npm run scan']);
  });

  it('due once: after the proposal is recorded it is not due again, and it follows its task', () => {
    const rows = [red('A-1', 5), red('B-2', 1)];
    let r = scan(null, rows);
    const id = r.due[0].id;
    I.recordProposal(r.state, id, 'INSP-1', day(0));
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'proposed' }]);
    expect(r.due).toEqual([]);
    expect(r.state.entries[id]).toMatchObject({ status: 'proposed', proposal: 'INSP-1' });
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'waiting' }]);
    expect(r.state.entries[id].status).toBe('approved');
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'done' }]);
    expect(r.state.entries[id].status).toBe('built');
    // An archived task counts too.
    r = scan(r.state, rows, [], { archived: { 'INSP-1': { status: 'done' } } });
    expect(r.state.entries[id].status).toBe('built');
  });

  it('a rejected entry stays rejected until its incidents double', () => {
    const two = [red('A-1', 5), red('B-2', 4)];
    let r = scan(null, two);
    const id = r.due[0].id;
    I.recordProposal(r.state, id, 'INSP-1', day(4));
    r = scan(r.state, two, [{ id: 'INSP-1', status: 'cancelled' }]);
    expect(r.state.entries[id]).toMatchObject({ status: 'rejected', rejectedAtIncidents: 2 });
    expect(r.due).toEqual([]);
    const three = [...two, red('C-3', 2)];
    r = scan(r.state, three, [{ id: 'INSP-1', status: 'cancelled' }]);
    expect(r.state.entries[id].status).toBe('rejected');
    expect(r.due).toEqual([]);
    const four = [...three, red('D-4', 1)];
    r = scan(r.state, four, [{ id: 'INSP-1', status: 'cancelled' }]);
    expect(r.due.map((e: { id: string }) => e.id)).toEqual([id]);
    // Not proposed yet (no free slot, say): the old cancelled task does not reject it again on the next scan.
    r = scan(r.state, four, [{ id: 'INSP-1', status: 'cancelled' }]);
    expect(r.state.entries[id].status).toBe('due');
  });

  it('snooze: cancelled with a date is snoozed, not rejected, and due again after the date', () => {
    const rows = [red('A-1', 5), red('B-2', 4)];
    let r = scan(null, rows);
    const id = r.due[0].id;
    I.recordProposal(r.state, id, 'INSP-1', day(4));
    const s = I.snooze(r.state, 'INSP-1', { now: NOW, days: 7 });
    expect(s).toMatchObject({ id, proposal: 'INSP-1' });
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'cancelled' }]);
    expect(r.state.entries[id].status).toBe('snoozed');
    expect(r.due).toEqual([]);
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'cancelled' }], { now: NOW + 8 * 86_400_000 });
    expect(r.due.map((e: { id: string }) => e.id)).toEqual([id]);
    // By signature id too, and unknown ids are an error.
    expect(I.snooze(r.state, id, { now: NOW, days: 3 })).toMatchObject({ id });
    expect(I.snooze(r.state, 'nothing', { now: NOW })).toHaveProperty('error');
  });

  // FIXUSER-3 (FR-85): snooze cancels the proposal; an owner grant to it (files already added, or a -FILES question
  // answered before or after the snooze) is kept on the entry and given to the next proposal, never lost.
  it('snooze keeps the granted files and the -FILES question; the next proposal owns what the owner granted', () => {
    const rows = [red('A-1', 5), red('B-2', 4)];
    let r = scan(null, rows);
    const id = r.due[0].id;
    I.recordProposal(r.state, id, 'INSP-1', day(4));
    const queue = {
      tasks: [{ id: 'INSP-1', status: 'proposed', owned_files: ['tests/guards/insp-1.test.mjs', 'docs/baseline.json'] }],
      question: {
        'Q-INSP-1-FILES': { choices: ['Add the files', 'Leave them out'], actions: { 'Add the files': { task: 'INSP-1', addFiles: ['scripts/scan.mjs'] } } },
        'Q-OTHER': { choices: ['Yes', 'No'], actions: { Yes: { task: 'OTHER-1', addFiles: ['x.js'] } } },
      },
      resolutions: {},
    };
    const held = I.heldFrom(queue.tasks[0], queue);
    expect(held).toEqual({
      from: 'INSP-1',
      files: ['docs/baseline.json'],
      questions: [{ id: 'Q-INSP-1-FILES', grants: { 'Add the files': ['scripts/scan.mjs'] } }],
    });
    I.snooze(r.state, 'INSP-1', { now: NOW, days: 7, held });
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'cancelled' }]);
    expect(r.state.entries[id].held).toEqual(held);
    // Not answered: only the files the task already had.
    expect(I.grantedFiles(r.state.entries[id], {})).toEqual({ files: ['docs/baseline.json'], open: ['Q-INSP-1-FILES'] });
    // The owner said yes after the snooze (with a note): the question's files are granted too.
    const yes = { 'Q-INSP-1-FILES': { answer: 'Add the files (note: ok)' } };
    expect(I.grantedFiles(r.state.entries[id], yes)).toEqual({ files: ['docs/baseline.json', 'scripts/scan.mjs'], open: [] });
    // A no grants nothing more and is no longer open.
    expect(I.grantedFiles(r.state.entries[id], { 'Q-INSP-1-FILES': { answer: 'Leave them out' } })).toEqual({ files: ['docs/baseline.json'], open: [] });
    // Due again after the date: the new proposal owns the granted files beside its own test file.
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'cancelled' }], { now: NOW + 8 * 86_400_000 });
    const entry = r.due[0];
    const g = I.grantedFiles(entry, yes);
    const t = I.proposalTask({ id: 'INSP-2', entry, cli: 'ravenseat', lite: false, registryFile: 'g.json', granted: g });
    expect(t.owned_files).toEqual(['tests/guards/insp-2.test.mjs', 'docs/baseline.json', 'scripts/scan.mjs']);
    expect(t.new_files).toEqual(['tests/guards/insp-2.test.mjs']);
    expect(t.mission).toContain('the owner granted them to INSP-1 before it was snoozed');
    // The record clears what was held (it is now on the new task).
    I.recordProposal(r.state, entry.id, 'INSP-2', day(0));
    expect(r.state.entries[entry.id]).not.toHaveProperty('held');
  });

  it('a second snooze keeps what the first held; no grant is no held field', () => {
    const rows = [red('A-1', 5), red('B-2', 4)];
    const r = scan(null, rows);
    const id = r.due[0].id;
    I.recordProposal(r.state, id, 'INSP-1', day(4));
    I.snooze(r.state, id, { now: NOW, held: { from: 'INSP-1', files: ['a.js'], questions: [] } });
    I.snooze(r.state, id, { now: NOW, held: { from: 'INSP-1', files: ['b.js'], questions: [{ id: 'Q-1', grants: { Yes: ['c.js'] } }] } });
    expect(r.state.entries[id].held).toEqual({ from: 'INSP-1', files: ['a.js', 'b.js'], questions: [{ id: 'Q-1', grants: { Yes: ['c.js'] } }] });
    expect(I.heldFrom({ id: 'INSP-3', owned_files: ['tests/guards/insp-3.test.mjs'] }, { question: {} })).toBeNull();
    const t = I.proposalTask({ id: 'INSP-4', entry: r.state.entries[id], cli: 'ravenseat', lite: false, registryFile: 'g.json' });
    expect(t.owned_files).toEqual(['tests/guards/insp-4.test.mjs']);
    expect(t.mission).not.toContain('snoozed');
  });

  it(`at most ${3} open proposals at a time, the most incidents first`, () => {
    expect(I.MAX_OPEN).toBe(3);
    const rows = ['a', 'b', 'c', 'd', 'e'].flatMap((x, i) =>
      Array.from({ length: 2 + i }, (_, k) => red(`${x.toUpperCase()}-${k}`, 2, `check-${x}`)),
    );
    let r = scan(null, rows);
    expect(r.due.map((e: { name: string }) => e.name)).toEqual(['check-e', 'check-d', 'check-c']);
    I.recordProposal(r.state, r.due[0].id, 'INSP-1', day(0));
    r = scan(r.state, rows, [{ id: 'INSP-1', status: 'proposed' }]);
    expect(r.due.map((e: { name: string }) => e.name)).toEqual(['check-d', 'check-c']);
  });

  it('the cap is shared: gate proposals waiting for the owner take slots too (0i section 3.9)', () => {
    const rows = ['a', 'b', 'c'].flatMap((x) => [red(`${x.toUpperCase()}-1`, 2, `check-${x}`), red(`${x.toUpperCase()}-2`, 1, `check-${x}`)]);
    const gate = (id: string, status: string) => ({ id, status, labels: ['gate'], title: `Gate: ${id}` });
    expect(scan(null, rows, [gate('GATE-1', 'proposed')]).due).toHaveLength(2);
    expect(scan(null, rows, [gate('GATE-1', 'proposed'), gate('GATE-2', 'proposed'), gate('GATE-3', 'proposed')]).due).toEqual([]);
    // An approved or closed gate task no longer waits for the owner, so it takes no slot.
    expect(scan(null, rows, [gate('GATE-1', 'waiting'), gate('GATE-2', 'done'), gate('GATE-3', 'cancelled')]).due).toHaveLength(3);
  });

  it('minRepeats and windowDays come from the setup', () => {
    const rows = [red('A-1', 5), red('B-2', 4)];
    expect(scan(null, rows, [], { setup: I.setupOf({ inspection: { minRepeats: 3 } }) }).due).toEqual([]);
    expect(scan(null, rows, [], { setup: I.setupOf({ inspection: { windowDays: 4 } }) }).due).toEqual([]);
  });
});

describe('the proposal task', () => {
  const entry = { id: 'abc123def456', name: 'npm run scan', excerpt: 'Error: leaks found: <n>', count: 13, incidents: 9, sources: ['ci', 'gate'], tasks: ['A-1', 'B-2'], firstSeen: day(20), lastSeen: day(1) };

  it('a proposal (added_by inspection, never approved here) that names the failure and asks for a guard or nothing', () => {
    const t = I.proposalTask({ id: 'INSP-1', entry, cli: 'ravenseat', lite: false, registryFile: '.ravenseat/guards.json' });
    expect(t).toMatchObject({ id: 'INSP-1', class: 'K', added_by: 'inspection agent', labels: ['guard', 'inspection'], batched: true, source: 'inspection abc123def456' });
    expect(t.title).toContain('npm run scan');
    expect(t.title).toContain('9');
    // FB-1 #74/#70: the test path, never the registry (registered at merge from a WIRE line, so gates run in parallel).
    // GATE-OWN-1: one new file of its own under tests/guards/, never the folder, so two inspection tasks can run at once.
    expect(t.owned_files).toEqual(['tests/guards/insp-1.test.mjs']);
    expect(t.new_files).toEqual(['tests/guards/insp-1.test.mjs']);
    expect(t.mission).toContain('a test in tests/guards/insp-1.test.mjs (this task owns it');
    expect(I.proposalTask({ id: 'INSP-2', entry, cli: 'ravenseat', lite: false, registryFile: 'g.json' }).owned_files).toEqual(['tests/guards/insp-2.test.mjs']);
    expect(t.mission).toContain('WIRE .ravenseat/guards.json | ravenseat guards add --from-task INSP-1');
    for (const s of ['Error: leaks found: <n>', 'gate', 'instruction', 'nothing', 'ravenseat guards add --from-task INSP-1', 'A-1'])
      expect(t.mission, s).toContain(s);
    expect(t).not.toHaveProperty('approved');
    expect(t).not.toHaveProperty('status');
    // Lite has no batch queue.
    expect(I.proposalTask({ id: 'INSP-1', entry, cli: 'ravenseat', lite: true, registryFile: 'g.json' })).not.toHaveProperty('batched');
  });

  it('the next free INSP-<n>', () => {
    expect(I.nextId([])).toBe('INSP-1');
    expect(I.nextId([{ id: 'INSP-2' }, { id: 'A-9' }, { id: 'INSP-10' }])).toBe('INSP-11');
  });
});

describe('the lines and the board data', () => {
  it('open entries with count and last seen; built entries without a registry entry say how to add one', () => {
    const rows = [red('A-1', 5), red('B-2', 1)];
    const r = scan(null, rows);
    const id = r.due[0].id;
    I.recordProposal(r.state, id, 'INSP-1', day(0));
    const built = scan(r.state, rows, [{ id: 'INSP-1', status: 'done' }]).state;
    const lines = I.lines(built, { setup: SETUP, registry: { guards: [] }, cli: 'ravenseat' }).join('\n');
    expect(lines).toContain('npm run scan');
    expect(lines).toContain('built by INSP-1');
    expect(lines).toContain('ravenseat guards add --from-task INSP-1');
    const withEntry = I.lines(built, { setup: SETUP, registry: { guards: [{ id: 'G-1', task: 'INSP-1' }] }, cli: 'ravenseat' }).join('\n');
    expect(withEntry).not.toContain('guards add --from-task INSP-1');
    const board = I.boardData(built, { registry: { guards: [] } });
    expect(board.entries[0]).toMatchObject({ name: 'npm run scan', count: 2, incidents: 2, status: 'built', proposal: 'INSP-1', unregistered: true });
    expect(I.lines(null, { setup: I.setupOf({ inspection: { mode: 'off' } }), cli: 'ravenseat' }).join('\n')).toContain('off');
  });

  it('WEEKEND-REVIEW-1 (G3): a CI step that keeps failing without an excerpt is kept by its name; green lines and names that say less are not', () => {
    const ci = (n: number, name: string, excerpt = '') => ({ time: day(n), event: 'ciWatch', sha: `abc123${n}`, verdict: 'check', task: `CI-${n}`, failures: [{ name, excerpt }] });
    const step = 'ci: Test / unit / npm test';
    const r = scan(null, [ci(1, step), ci(2, step), ci(3, 'ci: Test / unit / npm run lint')]);
    expect(r.due.map((e: { name: string }) => e.name)).toEqual([step]);
    expect(r.due[0]).toMatchObject({ incidents: 2, excerpt: '' });
    // Another step is another entry; the workflow alone could be any failure in it.
    expect(scan(null, [ci(1, 'ci: Test'), ci(2, 'ci: Test')]).due).toEqual([]);
    // A green pass line as the excerpt is never proposed, whatever the name says.
    expect(scan(null, [ci(1, step, '✓ a passing test'), ci(2, step, '✓ a passing test')]).due).toEqual([]);
    // A gate command without an excerpt could be any failure of it.
    expect(scan(null, [red('A-1', 2, 'npm test', ''), red('B-2', 1, 'npm test', '')]).due).toEqual([]);
  });

  it('WEEKEND-REVIEW-1 (G3): heldFrom leaves out the task\'s own test file also in a project with gates.guardDir', () => {
    const opts = { stacks: ['Python'], guardDir: 'checks' };
    const t = I.proposalTask({ id: 'INSP-5', entry: { id: 'x', name: 'n', excerpt: 'e', count: 2, incidents: 2, sources: ['ci'], tasks: [] }, cli: 'ravenseat', lite: false, registryFile: 'g.json', ...opts });
    expect(t.owned_files).toEqual(['checks/insp-5_test.py']);
    expect(I.heldFrom(t, { question: {} }, opts)).toBeNull();
    expect(I.heldFrom({ ...t, owned_files: [...t.owned_files, 'a.py'] }, { question: {} }, opts)).toMatchObject({ files: ['a.py'] });
  });

  it('CHECKS-ENGINE-STATE-1 (K1, K2, K9):batch-packed INSP is built not rejected, empty/green excerpts dropped, BYO gateTestFile respects non-Node', () => {
    const mkGate = (track: string, time: string, cmd: string, err: string) => ({
      event: 'gate',
      time,
      track,
      branch: `queue/${track}`,
      gates: [cmd],
      failed: [cmd],
      errors: { [cmd]: err },
    });
    const rows = [
      mkGate('A', day(2), 'npm run scan', 'Error: boom'),
      mkGate('B', day(1), 'npm run scan', 'Error: boom'),
      // Empty excerpt and green pass line are ignored so unrelated runs never collide.
      mkGate('C', day(2), 'npm run lint', ''),
      mkGate('D', day(1), 'npm run lint', ''),
      mkGate('E', day(2), 'npm test', '✓ passing test'),
      mkGate('F', day(1), 'npm test', '✓ passing test'),
    ];
    const r = scan(null, rows);
    expect(r.due).toHaveLength(1);
    const id = r.due[0].id;
    I.recordProposal(r.state, id, 'INSP-53', day(0));
    const packed = scan(r.state, rows, [
      { id: 'INSP-53', status: 'cancelled', remarks: 'merged into KS-S41' },
      { id: 'KS-S41', status: 'done', merged_from: ['INSP-53'] },
    ]);
    expect(packed.state.entries[id].status).toBe('built');
    // Non-Node BYO repo does not hardcode tests/guards/*.test.mjs or print "a test in null".
    const byo = I.proposalTask({ id: 'INSP-9', entry: r.due[0], cli: 'ravenseat', lite: false, registryFile: '.ravenseat/guards.json', stacks: ['Python'] });
    expect(byo.owned_files).toEqual([]);
    expect(byo.new_files).toBeUndefined();
    expect(byo.mission).not.toContain('a test in null');
    expect(byo.mission).toContain("project's test suite");
    // BOLK3-REVIEW-1: batch-packed INSP transitions approved -> built when host finishes, and prose remarks do not fabricate done.
    const r2 = scan(null, rows);
    const id2 = r2.due[0].id;
    I.recordProposal(r2.state, id2, 'INSP-54', day(0));
    const step1 = scan(r2.state, rows, [
      { id: 'INSP-54', status: 'cancelled', remarks: 'packed into KS-S42.' },
      { id: 'KS-S42', status: 'waiting', merged_from: ['INSP-54'] },
    ]);
    expect(step1.state.entries[id2].status).toBe('approved');
    const step2 = scan(step1.state, rows, [
      { id: 'INSP-54', status: 'cancelled', remarks: 'packed into KS-S42.' },
      { id: 'KS-S42', status: 'done', merged_from: ['INSP-54'] },
    ]);
    expect(step2.state.entries[id2].status).toBe('built');
    const prose = scan(r2.state, rows, [
      { id: 'INSP-54', status: 'cancelled', remarks: 'cancelled; will be merged into a future task' },
    ]);
    expect(prose.state.entries[id2].status).toBe('rejected');
    // Remarks-only fallback (no merged_from) resolves auto-generated batch IDs like KS-S42, and rejects lowercase prose like phase-2.
    const remarksOnly = scan(r2.state, rows, [
      { id: 'INSP-54', status: 'cancelled', remarks: '2026-12-20 packed into KS-S42.' },
      { id: 'KS-S42', status: 'done' },
    ]);
    expect(remarksOnly.state.entries[id2].status).toBe('built');
    const lowerProse = scan(r2.state, rows, [
      { id: 'INSP-54', status: 'cancelled', remarks: 'cancelled; merged into phase-2' },
    ]);
    expect(lowerProse.state.entries[id2].status).toBe('rejected');
  });
});
