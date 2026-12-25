// =============================================================
// missionTestLevel.test.ts: test level lint for hotfix and fix-round missions (HOTFIX-LEVEL-1). Pure logic, no process.
//
// Locks: (1) resume's track block at level lint carries a `TEST-LEVEL: lint` header line and no gate line, and
// testLevelOf reads only that header; (2) a mission built from it the way make-mission.mjs builds one (flags,
// splitProtocol on the real template, lintLevelBlock, checklist) has lint and own tests as its only test steps: no
// gate, precheck, targeted-test or full-suite step; (3) the default level is unchanged: the same flags as before, the
// Gates paragraph and the tools block as they were, and the gate line in a fix round.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type Flags = Record<string, boolean>;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js') as {
  makeQueueCommon: (template: string, scratch: string, k?: object, addendum?: undefined, o?: { tools?: string }) => string;
  toolCatalog: (o: object) => string;
  splitProtocol: (text: string, cls: string | null, flags?: Flags | null) => { prefix: string; rest: string };
  missionFlags: (o: { task?: object | null; body?: string; cls?: string | null; testLevel?: string }) => Flags;
  flagText: (flags: Flags) => string;
  missionChecklist: (task: object | null, o?: object) => string;
  testLevelOf: (header: string[] | string) => string;
  lintLevelBlock: (o?: { lint?: string[] }) => string;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const R = require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js') as {
  resumeBlock: (p: Record<string, unknown>) => string;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const HC = require('../../../../plugin/scripts/orchestrator/lib/heavyCommand.js') as { heavyMatch: (command: string) => { label: string } | null };

const PLUGIN =path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const TEMPLATE = fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
const CONFIG = { projectName: 'Example', baseBranch: 'main', gates: { quick: ['npm run lint', 'node t.mjs --gate'], full: ['npm test'] } };
const TOOLS = MT.toolCatalog({
  pkg: { scripts: { lint: 'eslint .', redteam: 'x' }, devDependencies: { vitest: '1', eslint: '1' } },
  bin: ['acorn', 'vite'],
  heavy: true,
});
const COMMON = MT.makeQueueCommon(TEMPLATE, 'C:\\scratch', CONFIG, undefined, { tools: TOOLS });
const TASK = { id: 'X-1', title: 'Hotfix x', class: 'K', branch: 'queue/X-1', labels: [] };

/** The track block resume writes for a fix round at the given level. */
function block(testLevel?: string): string {
  return R.resumeBlock({
    o: TASK,
    round: 1,
    reason: 'fix',
    original: '## TRACK X-1 (class K)\n\nFix the bug.',
    gates: { quick: CONFIG.gates.quick, done: null },
    ...(testLevel ? { testLevel } : {}),
  });
}

/** The mission make-mission.mjs makes from a track block (the same steps, without file I/O). */
function mission(trackBlock: string): string {
  const lines = trackBlock.split('\n').slice(1); // the =====ID===== line
  const start = lines.findIndex((l) => l.startsWith('## '));
  const level = MT.testLevelOf(lines.slice(0, start));
  const body = lines.slice(start).join('\n');
  const flags = MT.missionFlags({ task: TASK, body, cls: 'K', testLevel: level });
  const { prefix, rest } = MT.splitProtocol(COMMON, 'K', flags);
  const lint = level === 'lint' ? MT.lintLevelBlock({ lint: CONFIG.gates.quick.filter((c) => /\blint\b/.test(c)) }) : '';
  const checklist = MT.missionChecklist(TASK, { tests: 'npx vitest run {files}', cls: 'K', testLevel: level });
  return [prefix, rest, lint, body, checklist].filter(Boolean).join('\n\n');
}

describe('toolCatalog: the targeted test line asks the heavy guard (SETTINGS-STATS-WAIT-1)', () => {
  const line = (o: object) => MT.toolCatalog(o).split('\n').find((l) => l.startsWith('- targeted tests:')) ?? null;

  it('a tests.runFiles the heavy guard counts as heavy is wrapped in ravenseat heavy', () => {
    for (const [runFiles, shown] of [
      ['npm test', 'npm test <files>'],
      ['npm test -- {files}', 'npm test -- <files>'],
      ['npm run test:unit -- {files}', 'npm run test:unit -- <files>'],
      ['npx jest {files}', 'npx jest <files>'],
    ]) {
      expect(line({ runFiles, heavy: true }), runFiles).toBe(`- targeted tests: \`ravenseat heavy -- ${shown}\``);
      // The guard lets the printed line through.
      expect(HC.heavyMatch(`ravenseat heavy -- ${shown.replace('<files>', 'a.test.ts')}`), runFiles).toBeNull();
      // heavyQueue off, or no machine queue: the plain command, as before.
      expect(line({ runFiles, heavy: false }), runFiles).toBe(`- targeted tests: \`${shown}\``);
    }
  });

  it('a command the guard never counts as heavy is not wrapped; a vitest run keeps its two forms', () => {
    expect(line({ runFiles: 'pytest -q {files}', heavy: true })).toBe('- targeted tests: `pytest -q <files>`');
    const vitest = '- targeted tests: `npx vitest run <files>` (short output, no slot: `ravenseat heavy --now -- npx vitest run <files>`; at most 10 files; more: `ravenseat heavy -- npx vitest run <files>`)';
    expect(line({ runFiles: 'npx vitest run {files}', heavy: true })).toBe(vitest);
    expect(line({ pkg: { devDependencies: { vitest: '1' } }, heavy: true })).toBe(vitest);
  });

  it('no tests.runFiles and no vitest: no test line', () => {
    expect(line({ pkg: {}, heavy: true })).toBeNull();
  });
});

// PL-FINDING-280: the plain command started tests outside the shared slots.
describe('the Verify line runs the tests through ravenseat heavy exactly once', () => {
  const verify = (tests: string, cli = 'ravenseat') =>
    MT.missionChecklist(TASK, { tests, cls: 'K', cli }).split('\n').find((l) => l.startsWith('- [ ] Verify')) ?? '';

  it("a plain command is wrapped, with the project's own way to call ravenseat", () => {
    expect(verify('npx vitest run {files}')).toContain('targeted tests (`ravenseat heavy -- npx vitest run <files>`) green');
    expect(verify('pytest -q {files}')).toContain('(`ravenseat heavy -- pytest -q <files>`)');
    expect(verify('npx jest {files}', 'node scripts/orchestrator/ravenseat.mjs')).toContain('(`node scripts/orchestrator/ravenseat.mjs heavy -- npx jest <files>`)');
  });

  it('a command that already runs through ravenseat heavy is not wrapped twice', () => {
    for (const own of [
      'ravenseat heavy -- npx vitest run {files}',
      'ravenseat heavy --now -- npx vitest run {files}',
      'node scripts/orchestrator/ravenseat.mjs heavy -- npx jest {files}',
      'cd app && ravenseat heavy -- npx vitest run {files}',
    ]) {
      const line = verify(own);
      expect(line, own).toContain('(`' + own.replace('{files}', '<files>') + '`)');
      expect(line.split(' heavy ').length, own).toBe(2);
    }
  });

  it('a line the shell would split goes in quotes, so all of it runs in the slot', () => {
    expect(verify('cd app && npx vitest run {files}')).toContain('(`ravenseat heavy -- "cd app && npx vitest run <files>"`)');
  });
});

describe('test level lint (HOTFIX-LEVEL-1)', () => {
  it('resume at level lint writes the header line and no gate line; testLevelOf reads only the header', () => {
    const lint = block('lint');
    const head = lint.split('\n').slice(0, lint.split('\n').findIndex((l) => l.startsWith('## ')));
    expect(head).toContain('TEST-LEVEL: lint');
    expect(lint).not.toContain('ravenseat gates --precheck');
    expect(MT.testLevelOf(head)).toBe('lint');
    expect(MT.testLevelOf(['TEST-LEVEL: none'])).toBe('default');
    expect(MT.testLevelOf([])).toBe('default');
  });

  it('the mission at level lint has lint and own tests only: no gate, precheck, targeted-test or full-suite step', () => {
    const text = mission(block('lint'));
    expect(text).toContain('**Test level lint (hotfix rules, binding');
    expect(text).toContain('Run lint (`npm run lint`) and only the test files you add or change yourself, once, at the end');
    expect(text).toContain('- [ ] Verify (test level lint)');
    // No step that runs a gate or other tests.
    for (const step of [
      'ravenseat gates',
      'gates --precheck',
      'Targeted tests while working',
      '- targeted tests:',
      '- gates:',
      'heavy --',
      'npx vitest run',
      'Before delivery (every class)',
    ])
      expect(text, step).not.toContain(step);
    // The quick gate's test step is named once: in the static header that says what receive runs, never as a step.
    expect(text.split('node t.mjs --gate').length).toBe(2);
    expect(text).toContain('Commit everything before you report');
    expect(MT.flagText(MT.missionFlags({ task: TASK, cls: 'K', testLevel: 'lint' }))).toContain('test level lint');
  });

  it('the default level is unchanged: flags, the Gates paragraph, the tools block and the fix round gate line', () => {
    const flags = MT.missionFlags({ task: TASK, cls: 'K' });
    expect(flags).toEqual({ fix: false, gate: false, evidence: false, security: false });
    expect(MT.missionFlags({ task: TASK, cls: 'K', testLevel: 'default' })).toEqual(flags);
    expect(MT.missionFlags({ task: null })).toEqual({ fix: false, gate: true, evidence: true, security: true });
    const plain = block();
    expect(plain).not.toContain('TEST-LEVEL');
    expect(plain).toContain('ravenseat gates --precheck');
    const text = mission(plain);
    expect(text).toContain('**Gates:** NEVER your own check script');
    expect(text).not.toContain('Test level lint');
    expect(text).toContain('Verify: `ravenseat gates --precheck` green');
    // The first-round form: the whole tools block, in its order, with no marker left.
    const first = MT.splitProtocol(COMMON, 'K', MT.missionFlags({ task: TASK, cls: 'K' }));
    expect(`${first.prefix}\n\n${first.rest}`).toContain(TOOLS.trimEnd());
    expect(`${first.prefix}\n\n${first.rest}`).not.toContain('<!--');
    expect(`${first.prefix}\n\n${first.rest}`).toContain('- Precheck first, every time');
  });
});
