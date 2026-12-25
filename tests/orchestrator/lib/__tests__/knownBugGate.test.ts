// =============================================================
// knownBugGate.test.ts: the rules for when a known bug becomes a gate task. The real commands are in
// __tests__/gateFlow.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const G = require('../../../../plugin/scripts/orchestrator/lib/knownBugGate.js');
/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const RC = require('../../../../plugin/scripts/orchestrator/lib/logic/conflicts.js');

const gate = (id: string, title: string, status: string) => ({ id, title, status, labels: ['gate'] });

describe('a regression test in the delivery covers the GATE place (IN-10b #54)', () => {
  const isTest = (p: string) => /\.test\.|__tests__\//.test(p);
  const block = (file: string, added: string[]) =>
    [`diff --git a/${file} b/${file}`, 'index 1..2 100644', `--- a/${file}`, `+++ b/${file}`, '@@ -0,0 +1 @@', ...added.map((l) => `+${l}`)].join('\n');

  it('a test file named after the GATE file, or one whose added lines name it, covers it', () => {
    const named = block('src/errors.test.ts', ['it("stops a cyclic chain", () => {})']);
    expect(G.coveringTest('src/errors.ts:72', named, isTest)).toBe('src/errors.test.ts');
    const imports = block('test/cause.spec.ts', ["import { sanitizeCause } from '../../../../plugin/scripts/orchestrator/lib/src/errors';"]);
    expect(G.coveringTest('src/errors.ts:72', `${block('src/errors.ts', ['x'])}\n${imports}`, (p: string) => p.startsWith('test/'))).toBe(
      'test/cause.spec.ts',
    );
  });

  it('an added line that starts with ++ counts, and the file header does not', () => {
    expect(G.coveringTest('src/errors.ts:72', block('src/other.test.ts', ['++errors.count;']), isTest)).toBe('src/other.test.ts');
    expect(G.coveringTest('src/errors.ts:72', block('errors/other.test.ts', ['other()']), isTest)).toBeNull();
  });

  it('no test, a test about another file, a gate without a place or a too short name is not covered', () => {
    expect(G.coveringTest('src/errors.ts:72', block('src/errors.ts', ['x']), isTest)).toBeNull();
    expect(G.coveringTest('src/errors.ts:72', block('src/other.test.ts', ['other()']), isTest)).toBeNull();
    expect(G.coveringTest(null, block('src/errors.test.ts', ['x']), isTest)).toBeNull();
    expect(G.coveringTest('src/a.ts:1', block('src/a.test.ts', ['x']), isTest)).toBeNull();
    expect(G.testCoversOn({})).toBe(true);
    expect(G.testCoversOn({ gates: { testCovers: false } })).toBe(true); // retired (SETTINGS-CUT-B)
  });
});

describe('parseGateLine', () => {
  it('reads the line, also as a list item or in backticks', () => {
    expect(G.parseGateLine('Done.\nGATE a fetch result used without its error\nMore')).toBe('a fetch result used without its error');
    expect(G.parseGateLine('- `GATE: unescaped value`')).toBe('unescaped value');
  });
  it('a heading, prose and "none" are not a line', () => {
    expect(G.parseGateLine('Gate: a heading\nThe gate passed')).toBeNull();
    expect(G.parseGateLine('GATE none')).toBeNull();
    expect(G.parseGateLine(null)).toBeNull();
  });
  it('cuts a long class to one short line', () => {
    expect(G.parseGateLine(`GATE ${'x'.repeat(300)}`).length).toBe(100);
  });
});

describe('modeOf', () => {
  it('proposes unless the setting says otherwise, also for a value it does not know', () => {
    expect(G.modeOf({})).toBe('propose');
    expect(G.modeOf({ gates: { fromKnownBugs: 'auto' } })).toBe('auto');
    expect(G.modeOf({ gates: { fromKnownBugs: 'yes please' } })).toBe('propose');
  });
});

describe('decide', () => {
  const title = 'A missing check';
  it('off does nothing', () => {
    expect(G.decide({ title, mode: 'off' }).action).toBe('off');
  });
  it('a new class is added', () => {
    expect(G.decide({ title }).action).toBe('add');
  });
  it('the same class is matched across case and punctuation', () => {
    const tasks = [gate('GATE-1', 'Gate: a missing check.', 'proposed')];
    expect(G.decide({ title, tasks })).toMatchObject({ action: 'extend', task: { id: 'GATE-1' } });
  });
  it('a done class exists, and a cancelled class stays declined', () => {
    expect(G.decide({ title, tasks: [gate('GATE-1', `Gate: ${title}`, 'done')] }).action).toBe('exists');
    expect(G.decide({ title, tasks: [gate('GATE-1', `Gate: ${title}`, 'cancelled')] }).action).toBe('declined');
  });
  it('an open task wins over an old cancelled one of the same class', () => {
    const tasks = [gate('GATE-1', `Gate: ${title}`, 'cancelled'), gate('GATE-2', `Gate: ${title}`, 'waiting')];
    expect(G.decide({ title, tasks }).action).toBe('extend');
  });
  it('stops at the cap, and closed tasks do not count toward it', () => {
    const open = ['a', 'b', 'c'].map((x, i) => gate(`GATE-${i}`, `Gate: ${x}`, 'proposed'));
    expect(G.decide({ title, tasks: open }).action).toBe('full');
    expect(G.decide({ title, tasks: open.map((o) => ({ ...o, status: 'done' })) }).action).toBe('add');
  });
  it('a task without the gate label is not counted, even with the same title', () => {
    expect(G.decide({ title, tasks: [{ id: 'X', title: `Gate: ${title}`, status: 'waiting' }] }).action).toBe('add');
  });
});

describe('the task', () => {
  it('takes the next free id', () => {
    expect(G.nextId([])).toBe('GATE-1');
    expect(G.nextId([{ id: 'GATE-4' }, { id: 'T-9' }])).toBe('GATE-5');
  });
  it('is an agent proposal, red first, naming where the bug was seen', () => {
    const t = G.gateTask({ id: 'GATE-1', title: 'x', from: 'T-1', where: 'a.js:3' });
    expect(t.added_by).toContain('agent');
    expect(t.labels).toEqual(['gate']);
    expect(t.acceptance[0]).toContain('fails on the original bug');
    expect(t.mission).toContain('task T-1: a.js:3');
    expect(t.mission).toContain('Never push');
  });
  it('owns one new file of its own under tests/guards/, never the folder, and names it in new_files and the mission (GATE-OWN-1)', () => {
    const t = G.gateTask({ id: 'GATE-21', title: 'x', from: 'T-1', where: 'a.js:3' });
    expect(t.owned_files).toEqual(['tests/guards/gate-21.test.mjs']);
    expect(t.new_files).toEqual(['tests/guards/gate-21.test.mjs']);
    expect(t.mission).toContain('put the test in tests/guards/gate-21.test.mjs (this task owns it)');
    expect(t.owned_files.some((f: string) => f.endsWith('/'))).toBe(false);
    // A path the caller names is kept as it is, and is not marked new (it may exist already).
    const named = G.gateTask({ id: 'GATE-22', title: 'x', testPath: 'lib/__tests__/x.test.ts' });
    expect(named.owned_files).toEqual(['lib/__tests__/x.test.ts']);
    expect(named).not.toHaveProperty('new_files');
    expect(G.gateTestFile('GATE 7/x')).toBe('tests/guards/gate-7-x.test.mjs');
  });
  it('WEEKEND-REVIEW-1 (H2): every Node stack name owns a test file, also Node/TypeScript and a mixed repo', () => {
    for (const stacks of [['Node'], ['Node/TypeScript'], ['Node/TypeScript', 'Python'], ['Python', 'Node']]) {
      expect(G.gateTestFile('GATE-7', { stacks }), stacks.join()).toBe('tests/guards/gate-7.test.mjs');
      const t = G.gateTask({ id: 'GATE-7', title: 'x', stacks });
      expect(t.owned_files, stacks.join()).toEqual(['tests/guards/gate-7.test.mjs']);
    }
    expect(G.gateTestFile('GATE-7', { stacks: ['Python'] })).toBeNull();
  });
  it('WEEKEND-REVIEW-1: gates.guardDir is a known key: a default, file only (INTERNAL) and in the schema', () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { STANDARD } = require('../../../../plugin/scripts/orchestrator/lib/queueConfig');
    const { INTERNAL } = require('../../../../plugin/scripts/orchestrator/lib/settingsRegistry');
    const schema = require('../../../../plugin/schema/queue.config.schema.json');
    /* eslint-enable @typescript-eslint/no-require-imports */
    expect(STANDARD.gates).toHaveProperty('guardDir', null);
    expect(INTERNAL).toContain('gates.guardDir');
    expect(schema.properties.gates.properties).toHaveProperty('guardDir');
  });
  it('WEEKEND-REVIEW-1: with gates.guardDir the file ending follows the stack', () => {
    const file = (stacks: string[] | null, ext?: string) => G.gateTestFile('GATE-7', { stacks, guardDir: 'checks', ext });
    expect(file(['Python'])).toBe('checks/gate-7_test.py');
    expect(file(['Go'])).toBe('checks/gate-7_test.go');
    expect(file(['Rust'])).toBe('checks/gate-7.rs');
    expect(file(['.NET'])).toBe('checks/gate-7Tests.cs');
    expect(file(['Python', 'Node/TypeScript'])).toBe('checks/gate-7.test.mjs');
    expect(file(null)).toBe('checks/gate-7.test.mjs');
    expect(file(['Python'], '.spec.py')).toBe('checks/gate-7.spec.py');
    expect(G.gateTask({ id: 'GATE-7', title: 'x', stacks: ['Python'], guardDir: 'checks' }).new_files).toEqual(['checks/gate-7_test.py']);
  });
  it('a new place extends the mission once', () => {
    const mission = G.extendedMission({ mission: 'M' }, { from: 'T-2' });
    expect(mission).toContain('Also seen in: task T-2');
    expect(G.extendedMission({ mission }, { from: 'T-2' })).toBeNull();
    expect(G.extendedMission({ mission: 'M' }, {})).toBeNull();
  });
});

describe('gate tasks no longer block each other on tests/guards/ (GATE-OWN-1)', () => {
  const extra = { depends_on: [], waiting_on: [] };
  const running = (t: Record<string, unknown>) => ({ ...t, ...extra, status: 'running', started: '2026-12-15T11:00:00.000Z', branch: `queue/${t.id}` });
  const waiting = (t: Record<string, unknown>) => ({ ...t, ...extra, status: 'waiting' });

  it('two gate tasks made one after the other can both start', () => {
    const first = G.gateTask({ id: G.nextId([]), title: 'a missing check', from: 'T-1', where: 'a.js:3' });
    const second = G.gateTask({ id: G.nextId([first]), title: 'another missing check', from: 'T-2', where: 'b.js:4' });
    expect(second.id).toBe('GATE-2');
    const tasks = [running(first), waiting(second)];
    expect(RC.conflictPart(tasks[1], tasks[0])).toBeNull();
    expect(RC.blockers(tasks[1], tasks, [])).toEqual([]);
  });

  it('a folder claim still blocks a file under it, and the refusal names the folder', () => {
    const folder = running({ id: 'KS-S15', title: 'KS-S15', owned_files: ['tests/guards/'] });
    const gate = waiting(G.gateTask({ id: 'GATE-21', title: 'x' }));
    expect(RC.blockers(gate, [folder, gate], [])).toEqual(['tests/guards/ (folder) is owned by KS-S15; narrow one of them to files']);
    // The other way round: the candidate's folder covers a file the active task owns.
    const wide = waiting({ id: 'W', title: 'W', owned_files: ['tests/guards/'] });
    const one = running(G.gateTask({ id: 'GATE-3', title: 'y' }));
    expect(RC.blockers(wide, [one, wide], [])[0]).toBe(
      'file tests/guards/gate-3.test.mjs is owned by GATE-3, inside the folder tests/guards/ this task owns; narrow one of them to files',
    );
    // Two exact paths keep the old text.
    const same = waiting({ ...G.gateTask({ id: 'GATE-4', title: 'z' }), owned_files: ['tests/guards/gate-3.test.mjs'] });
    expect(RC.blockers(same, [one, same], [])).toEqual(['file tests/guards/gate-3.test.mjs is owned by GATE-3']);
  });
});
