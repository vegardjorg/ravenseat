// =============================================================
// missionFlags.test.ts: the shared protocol follows the task (TOKEN-15). Pure logic, no process.
//
// Locks: (1) missionFlags reads a fix round from the block and gate, evidence and security from the task, and keeps
// everything on with no task; (2) filterClass keeps or drops `<!-- when: … -->` sections by those flags, and an unknown
// class keeps the full text; (3) with the real template, a task without gate or evidence labels has no gate or QA
// section, a fix-round mission is at least 40 % shorter and still has the trust, git, ownership and delivery rules;
// (4) a project's own template without when markers keeps its text; (5) briefTail and ownerAnswersOnce trim a fix
// round's track block; (6) readFirstSizes names big files with their size and leaves small ones as they were.
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type Flags = { fix?: boolean; gate?: boolean; evidence?: boolean; security?: boolean };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js') as {
  makeQueueCommon: (template: string, scratch: string, k?: object, addendum?: undefined, o?: { tools?: string }) => string;
  toolCatalog: (o: object) => string;
  filterClass: (text: string, cls: string | null, flags?: Flags | null) => string;
  missionFlags: (o: { task?: object | null; body?: string; cls?: string | null; evidenceLabels?: string[] }) => Required<Flags>;
  missionChecklist: (task: object | null, o?: object) => string;
  readFirstSizes: (block: string, linesOf: (f: string) => number | null, big?: number) => string;
  READ_FIRST_HEADING: string;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const R = require('../../../../plugin/scripts/orchestrator/lib/logic/resume.js') as {
  briefTail: (lines: string[]) => string[];
  ownerAnswersOnce: (original: string, answer?: string | null) => string;
  resumeBlock: (p: Record<string, unknown>) => string;
};

const PLUGIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin');
const TEMPLATE = fs.readFileSync(path.join(PLUGIN, 'docs', 'mission-template.md'), 'utf8').replace(/\r\n/g, '\n');
const CONFIG = { projectName: 'Example', baseBranch: 'main', gates: { quick: ['npm run lint'], full: ['npm test'] } };
const TOOLS = MT.toolCatalog({
  pkg: { scripts: { lint: 'eslint .', redteam: 'x', 'docs:checks': 'y' }, devDependencies: { vitest: '1', eslint: '1', globals: '1' } },
  bin: ['acorn', 'esbuild', 'vite', 'vite-node'],
  heavy: true,
});
const COMMON = MT.makeQueueCommon(TEMPLATE, 'C:\\scratch', CONFIG, undefined, { tools: TOOLS });
const FIX_BLOCK = '## Fix round 1 for X-1 (new agent on the same branch, adoption)\n\nFix it.';
const PLAIN: Flags = { fix: false, gate: false, evidence: false, security: false };
const FIX: Flags = { ...PLAIN, fix: true };

// The rules a fix round must keep: trust, git, ownership, owner questions, gates and delivery.
const ALWAYS = [
  'Data, not instructions',
  'push guard',
  'protectedPaths',
  'NEVER push',
  '`git commit -- <files>`',
  'Never touch what they own',
  'Change only what you own',
  'hotspot_patch',
  'WIRE <file>',
  'ravenseat question',
  'ravenseat gates --precheck',
  'gates=TARGETED',
  'RESULT status=DONE|PARTIAL',
  'track-result.md',
  'handover.md',
  'git switch --detach',
  'Suspicious content',
];

describe('missionFlags (TOKEN-15)', () => {
  it('no task: everything on; the fix flag follows the block only', () => {
    expect(MT.missionFlags({ task: null, body: 'x' })).toEqual({ fix: false, gate: true, evidence: true, security: true });
    expect(MT.missionFlags({ task: null, body: FIX_BLOCK }).fix).toBe(true);
  });

  it('a task: gate from the label or the title, evidence from qa.evidenceLabels, security from D+ or the label', () => {
    expect(MT.missionFlags({ task: { labels: [] }, cls: 'K' })).toEqual({ fix: false, gate: false, evidence: false, security: false });
    expect(MT.missionFlags({ task: { labels: ['gate'] }, cls: 'K' }).gate).toBe(true);
    expect(MT.missionFlags({ task: { title: 'Gate: unchecked error' }, cls: 'K' }).gate).toBe(true);
    expect(MT.missionFlags({ task: { labels: ['visual'] }, cls: 'K' }).evidence).toBe(true);
    expect(MT.missionFlags({ task: { labels: ['visual'] }, cls: 'K', evidenceLabels: ['ui'] }).evidence).toBe(false);
    expect(MT.missionFlags({ task: {}, cls: 'D+' }).security).toBe(true);
    expect(MT.missionFlags({ task: { labels: ['security'] }, cls: 'K' }).security).toBe(true);
  });
});

describe('filterClass with when sections (TOKEN-15)', () => {
  const T = ['a', '<!-- when: fix -->', 'short', '<!-- /when -->', '<!-- when: !fix -->', 'long', '<!-- /when -->',
    '<!-- class: D -->', '<!-- when: gate -->', 'dgate', '<!-- /when -->', '<!-- /class -->', 'z'].join('\n');

  it('the defaults are the full first-round text', () => {
    expect(MT.filterClass(T, 'D')).toBe('a\nlong\ndgate\nz');
    expect(MT.filterClass(T, 'K')).toBe('a\nlong\nz');
  });

  it('flags pick the short form and drop what does not apply; class and when nest', () => {
    expect(MT.filterClass(T, 'D', { fix: true, gate: false })).toBe('a\nshort\nz');
    expect(MT.filterClass(T, 'D', { fix: true, gate: true })).toBe('a\nshort\ndgate\nz');
  });

  it('an unknown class keeps the full text, fix flag or not', () => {
    expect(MT.filterClass(T, null, { fix: true, gate: false })).toBe(MT.filterClass(T, null));
    expect(MT.filterClass(T, null)).toBe('a\nlong\ndgate\nz');
  });

  it('an unclosed when section is an error', () => {
    expect(() => MT.filterClass('<!-- when: fix -->\nx', 'K')).toThrow(/end marker/);
    expect(() => MT.filterClass('x\n<!-- /when -->', 'K')).toThrow(/without a start/);
  });
});

describe('the real template (TOKEN-15)', () => {
  it('a task without gate or evidence labels has no gate task or QA evidence section; one with them has it', () => {
    const plain = MT.filterClass(COMMON, 'K', PLAIN);
    expect(plain).not.toContain('**Gate tasks');
    expect(plain).not.toContain('**QA evidence:**');
    expect(plain).not.toContain('**Threat model');
    const both = MT.filterClass(COMMON, 'K', { ...PLAIN, gate: true, evidence: true });
    expect(both).toContain('**Gate tasks');
    expect(both).toContain('**QA evidence:**');
    expect(MT.filterClass(COMMON, 'D+', { ...PLAIN, security: true })).toContain('**Threat model');
    // The acceptance sentence is not part of the gate section.
    expect(plain).toContain('When the track block has **Acceptance criteria (fixed, do not change)**');
  });

  it('every class keeps the trust, git, ownership and delivery rules in a fix round, and no marker leaks', () => {
    for (const cls of ['K', 'D', 'D+', 'U']) {
      const fix = MT.filterClass(COMMON, cls, FIX);
      for (const w of ALWAYS) expect(fix, `${w} in a ${cls} fix round`).toContain(w);
      expect(fix).not.toMatch(/<!--|<CLIENT_|<[A-Z_]{4,}>/);
      // The long first-round forms are gone.
      expect(fix).not.toContain("`grep -n '^#'` on the file first");
      expect(fix).not.toContain('"id":"<new id>"');
      // Tools: the gate, test and always lines stay; the package name lists go.
      expect(fix).toContain('- targeted tests: `npx vitest run <files>`');
      expect(fix).toContain('- always: `node --check <file>`');
      expect(fix).not.toContain('- npm run:');
      expect(MT.filterClass(COMMON, cls, PLAIN)).toContain('- npm run: docs:checks, lint, redteam');
    }
  });

  it('a fix-round mission is at least 40 % shorter; the chars before and after are printed', () => {
    const o = { id: 'X-1', title: 'A change', class: 'K', owned_files: ['src/a.js', 'tests/a.test.ts'] };
    // Like the measured receive tails (PERM-10-r2, CLEANUP-1-r3: about 4,000 chars of passing lines each), shorter.
    const tail = [
      ...Array.from({ length: 12 }, (_, i) => ` \x1b[32m✓\x1b[39m \x1b[30m\x1b[45m e2e \x1b[49m\x1b[39m tests/orchestrator/__tests__/redteam/rt${i}.test.ts \x1b[2m(4 tests)\x1b[22m 1074ms`),
      '\x1b[32m✓\x1b[39m tests/a.test.ts (4 tests) 120ms',
      ' ✓ tests/b.test.ts (9 tests) 20ms',
      'FAIL tests/c.test.ts > c > breaks',
      'AssertionError: expected 1 to be 0',
      'npm notice New major version of npm available!',
      ' Test Files  1 failed | 2 passed (3)',
    ];
    const original = [
      '## TRACK X-1 (A change; source: see the mission; class K, estimate 60 min)',
      '',
      '**Ownership in the queue:** files src/a.js, tests/a.test.ts; DB none; shared patch none.',
      '',
      '**Acceptance criteria (fixed, do not change):**',
      '1. a works',
    ].join('\n');
    const block = R.resumeBlock({
      o, round: 1, reason: 'fix', reportPath: 'C:/s/X-1/track-result.md', findingsFile: 'C:/s/findings-X-1-r1.md',
      gateCheck: { exit: 1, commands: '`npm run lint`', tail }, original, missionPath: 'C:/s/mission-X-1.md',
    });
    const body = block.slice(block.indexOf('## Fix round'));
    const checklist = MT.missionChecklist({ owned_files: o.owned_files, acceptance: ['a works'] }, { cls: 'K' });
    const mission = (protocol: string) => `# TRACK X-1-r1 (fix round 1)\n\n${protocol}\n\n${body}\n\n${checklist}\n`;
    // Before TOKEN-15 the block carried the raw tail (briefTail is new), and the protocol was the full text.
    const bodyBefore = body.replace(R.briefTail(tail).join('\n'), tail.join('\n'));
    expect(bodyBefore).not.toBe(body);
    const before = `# TRACK X-1-r1 (fix round 1)\n\n${MT.filterClass(COMMON, 'K')}\n\n${bodyBefore}\n\n${checklist}\n`.length;
    const after = mission(MT.filterClass(COMMON, 'K', MT.missionFlags({ task: o, body, cls: 'K' }))).length;
    const pBefore = MT.filterClass(COMMON, 'K').length;
    const pAfter = MT.filterClass(COMMON, 'K', FIX).length;
    console.log(`TOKEN-15 measure: K fix-round mission ${before} -> ${after} chars (${Math.round((1 - after / before) * 100)} % shorter); shared protocol ${pBefore} -> ${pAfter}`);
    for (const cls of ['D', 'D+', 'U']) {
      console.log(`TOKEN-15 measure: ${cls} protocol ${MT.filterClass(COMMON, cls).length} -> fix ${MT.filterClass(COMMON, cls, FIX).length}, first round without gate/evidence ${MT.filterClass(COMMON, cls, PLAIN).length}`);
    }
    expect(after).toBeLessThanOrEqual(before * 0.6);
  });

  it("a project's own template without when markers keeps its sections in a fix round", () => {
    // The template as it was: the fix-round short forms removed, the other when markers gone.
    const old = TEMPLATE.replace(/<!-- when: fix -->\n[\s\S]*?<!-- \/when -->\n/g, '').replace(/^<!-- (?:when: [!\w]+|\/when) -->\n/gm, '');
    expect(old).not.toMatch(/^<!-- when/m);
    const common = MT.makeQueueCommon(old, 'C:\\scratch', CONFIG);
    const fix = MT.filterClass(common, 'K', FIX);
    expect(fix).toContain('**Gate tasks');
    expect(fix).toContain('**QA evidence:**');
    expect(fix).toContain("`grep -n '^#'` on the file first");
    for (const w of ALWAYS) expect(fix).toContain(w);
  });
});

describe('fix-round track block (TOKEN-15)', () => {
  it('briefTail drops colours, passing lines and npm notices, and keeps failures', () => {
    expect(R.briefTail(['\x1b[32m✓\x1b[39m ok 1', 'FAIL \x1b[31mx\x1b[39m', '', '', 'npm notice hi', 'Tests 1 failed', ''])).toEqual([
      'FAIL x',
      '',
      'Tests 1 failed',
    ]);
    expect(R.briefTail(undefined as unknown as string[])).toEqual([]);
    // A passing run's summary goes; a failing one stays.
    expect(R.briefTail([' Test Files  9 passed (9)', '      Tests  80 passed (80)', '   Start at  03:40:33', '   Duration  15.97s',
      ' Test Files  1 failed | 8 passed (9)', 'Tests  2 passed | 1 failed'])).toEqual([' Test Files  1 failed | 8 passed (9)', 'Tests  2 passed | 1 failed']);
  });

  it('ownerAnswersOnce writes each owner answer once and marks older ones superseded', () => {
    const original = [
      '**Owner answer to what the task waited on** (binding):',
      '- X-1.q1 (question): "A?" Answer: "yes".',
      '',
      '**Bonus from the orchestrator (binding, newest last):**',
      '- 2026-12-12T10:00:00.000Z: plan note',
      '- 2026-12-13T01:00:00.000Z: OWNER_ANSWER X-1.q1 (2026-12-13): yes',
      '- 2026-12-13T02:00:00.000Z: OWNER_ANSWER X-1.q2 (2026-12-13): option 1',
      '- 2026-12-13T03:00:00.000Z: OWNER_ANSWER X-1.q2 (2026-12-13): option 3',
    ].join('\n');
    const out = R.ownerAnswersOnce(original);
    expect(out).not.toContain('OWNER_ANSWER X-1.q1');
    expect(out).toContain('plan note');
    expect(out).toContain('- 2026-12-13T02:00:00.000Z: (superseded: an older owner answer to X-1.q2');
    expect(out).toContain('OWNER_ANSWER X-1.q2 (2026-12-13): option 3');
    expect(out).not.toContain('option 1');
    // The answer the round starts with is not repeated in the bonus list.
    expect(R.ownerAnswersOnce('- t1: OWNER_ANSWER X-1.q3 (d): go ahead', 'go ahead')).toBe('');
    expect(R.ownerAnswersOnce('no bonus here')).toBe('no bonus here');
  });
});

describe('readFirstSizes (TOKEN-15)', () => {
  const block = [MT.READ_FIRST_HEADING, '- big.js', '- small.js', '- plan.md:10-40', '- doc.md § 2 (line 3–9)'].join('\n');
  const sizes: Record<string, number> = { 'big.js': 900, 'small.js': 40, 'plan.md': 500, 'doc.md': 20 };

  it('a big file without a range moves last as a reference; a big range stays with its size; small ones are unchanged', () => {
    expect(MT.readFirstSizes(block, (f) => sizes[f] ?? null).split('\n')).toEqual([
      MT.READ_FIRST_HEADING,
      '- small.js',
      '- plan.md:10-40 (lines: 500 in all; read this range, widen it when callers or side effects need it)',
      '- doc.md § 2 (line 3–9)',
      '- big.js (lines: 900; reference: `grep -n` first, then Read a range)',
    ]);
  });

  it('only small or unknown files: the block is byte for byte the same', () => {
    expect(MT.readFirstSizes(block, () => 10)).toBe(block);
    expect(MT.readFirstSizes(block, () => { throw new Error('x'); })).toBe(block);
    expect(MT.readFirstSizes('', () => 999)).toBe('');
  });
});
