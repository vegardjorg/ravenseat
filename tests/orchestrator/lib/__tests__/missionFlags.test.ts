// =============================================================
// missionFlags.test.ts: the shared protocol follows the task (TOKEN-15). Pure logic, no process.
//
// Locks: (1) missionFlags reads a fix round from the block and gate, evidence and security from the task, and keeps
// everything on with no task; (2) filterClass keeps or drops `<!-- when: … -->` sections by those flags, and an unknown
// class keeps the full text; (3) with the real template, a task without gate or evidence labels has no gate or QA
// section, a fix-round mission is at least 39 % shorter and still has the trust, git, ownership and delivery rules;
// (4) a project's own template without when markers keeps its text; (5) briefTail and ownerAnswersOnce trim a fix
// round's track block; (6) readFirstSizes sorts the read-first list into must read, relevant range and other reference
// (TOKEN-15B), and lib/readFirstReminder.js still reads it; (7) splitProtocol gives every track of a class the same
// protocol prefix (TOKEN-15B).
// =============================================================
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type Flags = { fix?: boolean; gate?: boolean; evidence?: boolean; security?: boolean; migration?: boolean; selfReview?: boolean };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MT = require('../../../../plugin/scripts/orchestrator/missionText.js') as {
  makeQueueCommon: (template: string, scratch: string, k?: object, addendum?: undefined, o?: { tools?: string }) => string;
  toolCatalog: (o: object) => string;
  filterClass: (text: string, cls: string | null, flags?: Flags | null) => string;
  missionFlags: (o: { task?: object | null; body?: string; cls?: string | null; evidenceLabels?: string[]; migrations?: object }) => Required<Flags>;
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

  it('the Database block goes with a migration; without one a plain D task gets the one-line access question', () => {
    const text = (task: object, cls = 'D') => MT.filterClass(COMMON, cls, MT.missionFlags({ task, cls }));
    const parts = (t: string) => ['**Database:**', '**Self-review (D and D+):**', 'Say in the report if access, personal data or a limit changes'].map((w) => t.includes(w));
    for (const task of [{ migr_block: '0040-0049' }, { migr_tens: 1 }, ...['db\\migrations\\1_a.js', 'db/migrations', 'x.sql', 'db/migrate/1_a.rb', 'alembic/versions/a.py', 'drizzle/0001.ts', 'flyway/V1.java', 'liquibase/a.xml','prisma/schema.prisma', 'src/main/resources/db/migration', 'db/migration/V2__x.java'].map((f) => ({ owned_files: [f] }))])
      expect(parts(text(task)), JSON.stringify(task)).toEqual([true, true, false]);
    // The project's own folder (migrations.folder) counts too.
    expect(MT.missionFlags({ task: { owned_files: ['db/changes/1.js'] }, cls: 'D', migrations: { folder: 'db/changes' } })).not.toHaveProperty('migration');
    expect(parts(text({ owned_files: ['src/a.js'] }))).toEqual([false, false, true]);
    expect(parts(text({}, 'D+'))).toEqual([false, true, false]);
    expect(parts(text({ labels: ['security'] }))).toEqual([false, true, false]);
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

describe('toolCatalog: the targeted test line (WEEKEND-REVIEW-1)', () => {
  const line = (o: object) => MT.toolCatalog(o).split('\n').find((l) => l.startsWith('- targeted tests:')) ?? null;
  const pkg = { devDependencies: { vitest: '1' } };

  it('tests.runFiles wins over the vitest default, with or without {files}', () => {
    expect(line({ pkg, runFiles: 'npm run test:unit -- {files}' })).toBe('- targeted tests: `npm run test:unit -- <files>`');
    expect(line({ runFiles: 'pytest -q' })).toBe('- targeted tests: `pytest -q <files>`');
  });

  it('no tests.runFiles: vitest projects get the default, others no line', () => {
    expect(line({ pkg })).toBe('- targeted tests: `npx vitest run <files>`');
    expect(line({ pkg: {} })).toBeNull();
    expect(line({ pkg, runFiles: 'npx vitest run {files}', heavy: true })).toBe(line({ pkg, heavy: true }));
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
    expect(plain).toContain('`acceptance` answers each acceptance criterion');
  });

  it('every class keeps the trust, git, ownership and delivery rules in a fix round, and no marker leaks', () => {
    for (const cls of ['K', 'D', 'D+', 'U']) {
      const fix = MT.filterClass(COMMON, cls, FIX);
      for (const w of ALWAYS) expect(fix, `${w} in a ${cls} fix round`).toContain(w);
      expect(fix).not.toMatch(/<!--|<CLIENT_|<[A-Z_]{4,}>/);
      // The long first-round forms are gone.
      expect(fix).not.toContain('the Grep tool on `^#` first');
      // B8-5: the fix round reports through draft-result too, with no --force.
      expect(fix).toContain('ravenseat draft-result');
      expect(fix).toContain('--judgement "<folder>/judgement.json"');
      expect(fix).toContain('no `--force`');
      expect(fix).not.toContain('"id":"<new id>"');
      // Tools: the gate, test and always lines stay; the package name lists go.
      expect(fix).toContain('- targeted tests: `');
      expect(fix).toContain('- always: `node --check <file>`');
      expect(fix).not.toContain('- npm run:');
      expect(MT.filterClass(COMMON, cls, PLAIN)).toContain('- npm run: docs:checks, lint, redteam');
    }
  });

  // B8-5 review (tests L3): the first-round Report text is pinned too, not only the fix round's.
  it('the first-round report goes through draft-result with no --force and names the judgement fields', () => {
    for (const cls of ['K', 'D', 'D+', 'U']) {
      const first = MT.filterClass(COMMON, cls, PLAIN);
      expect(first).toContain('ravenseat draft-result');
      expect(first).toContain('--judgement "<folder>/judgement.json"');
      expect(first).toContain('(no `--force`)');
      expect(first).toContain('(status, summary, ownerQuestions, assumptions, deviations, evidence, wire, gate, door, blast, probe, edge, acceptance, notRun, threatModel, selfReview, redFirst)');
      // The forms draft-result and receive read.
      expect(first).toContain('`door` is `one-way` (hard to undo) or `two-way`, `blast` one word');
      expect(first).toContain('`GATE <failure class> @ <file:line>`');
      expect(first).not.toMatch(/<!--|<CLIENT_|<[A-Z_]{4,}>/);
    }
    // A D+ security task's threat model goes in threatModel.
    expect(MT.filterClass(COMMON, 'D+', { ...PLAIN, security: true })).toContain('they go in `threatModel` in `judgement.json`');
  });

  // 40 % until PROMPT-TRIM-1, which cut the first-round text it is measured against as well.
  it('a fix-round mission is at least 39 % shorter; the chars before and after are printed', () => {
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
    expect(after).toBeLessThanOrEqual(before * 0.61);
  });

  it("a project's own template without when markers keeps its sections in a fix round", () => {
    // The template as it was: the fix-round short forms removed, the other when markers gone.
    const old = TEMPLATE.replace(/<!-- when: fix -->\n[\s\S]*?<!-- \/when -->\n/g, '').replace(/^<!-- (?:when: [!\w]+|\/when) -->\n/gm, '');
    expect(old).not.toMatch(/^<!-- when/m);
    const common = MT.makeQueueCommon(old, 'C:\\scratch', CONFIG);
    const fix = MT.filterClass(common, 'K', FIX);
    expect(fix).toContain('**Gate tasks');
    expect(fix).toContain('**QA evidence:**');
    expect(fix).toContain('the Grep tool on `^#` first');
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

describe('readFirstSizes in tiers (TOKEN-15, TOKEN-15B)', () => {
  const block = [MT.READ_FIRST_HEADING, '- big.js', '- small.js:12', '- plan.md:10-40', '- doc.md § 2 (line 3–9)', '- small.js', '- small.js:30-35'].join('\n');
  const sizes: Record<string, number> = { 'big.js': 900, 'small.js': 40, 'plan.md': 500, 'doc.md': 20 };

  it('must read first, then relevant ranges, then other references; a plain range into a must read is folded into it', () => {
    expect(MT.readFirstSizes(block, (f) => sizes[f] ?? null).split('\n')).toEqual([
      MT.READ_FIRST_HEADING,
      '- small.js (lines: 40; must read, see lines 12, 30-35)',
      '- plan.md:10-40 (lines: 500 in all; relevant range, widen it when callers or side effects need it)',
      '- doc.md § 2 (line 3–9) (lines: 20 in all; relevant range, widen it when callers or side effects need it)',
      '- big.js (lines: 900; other reference: search it first, then Read a range)',
    ]);
  });

  it('the tiers stay one run of list lines that lib/readFirstReminder.js reads as the plain paths', () => {
    const RF = require('../../../../plugin/scripts/orchestrator/lib/readFirstReminder.js') as { readFirstEntries: (t: string) => string[] };
    const tiered = MT.readFirstSizes(block, (f) => sizes[f] ?? null);
    expect(RF.readFirstEntries(`# TRACK X\n\n${tiered}\n\nProtocol.`)).toEqual(['small.js', 'plan.md', 'doc.md', 'big.js']);
  });

  it("the task's own links are must reads with their range; a big link without one stays a reference", () => {
    const b = [MT.READ_FIRST_HEADING, '- src.js:5', '- plan.md:10-40', '- big.js', '- small.js'].join('\n');
    const s: Record<string, number> = { 'src.js': 50, 'plan.md': 500, 'big.js': 900, 'small.js': 40 };
    const SZ = MT as unknown as { readFirstSizes: (b: string, l: (f: string) => number | null, big?: number, o?: { must?: string[] }) => string };
    expect(SZ.readFirstSizes(b, (f) => s[f] ?? null, undefined, { must: ['plan.md:10-40', 'big.js'] }).split('\n')).toEqual([
      MT.READ_FIRST_HEADING,
      '- plan.md:10-40 (lines: 500 in all; must read: this range)',
      '- small.js (lines: 40; must read)',
      '- src.js:5 (lines: 50 in all; relevant range, widen it when callers or side effects need it)',
      '- big.js (lines: 900; other reference: search it first, then Read a range)',
    ]);
  });

  it('unknown sizes keep their entries as written, in the tier their form gives', () => {
    expect(MT.readFirstSizes(block, () => { throw new Error('x'); }).split('\n')).toEqual([
      MT.READ_FIRST_HEADING, '- big.js', '- small.js', '- small.js:12', '- plan.md:10-40', '- doc.md § 2 (line 3–9)', '- small.js:30-35',
    ]);
    expect(MT.readFirstSizes('', () => 999)).toBe('');
    expect(MT.readFirstSizes('no list', () => 999)).toBe('no list');
  });
});

describe('splitProtocol (TOKEN-15B): a static prefix per class, the per-track part after', () => {
  const TRACK_A: Flags = { fix: false, gate: true, evidence: true, security: false };
  const TRACK_B: Flags = { fix: true, gate: false, evidence: false, security: true, migration: false, selfReview: false };

  it('two tracks of the same class get a byte-identical prefix, whatever their flags; placeholders are only in the rest', () => {
    const SP = MT as unknown as { splitProtocol: (t: string, c: string | null, f?: Flags | null) => { prefix: string; rest: string } };
    for (const cls of ['K', 'D', 'D+', 'U']) {
      const a = SP.splitProtocol(COMMON, cls, TRACK_A);
      const b = SP.splitProtocol(COMMON, cls, TRACK_B);
      expect(a.prefix, cls).toBe(b.prefix);
      expect(a.prefix.length, cls).toBeGreaterThan(1000);
      expect(a.prefix.startsWith('## SHARED PROTOCOL FOR TRACKS FROM THE WORK QUEUE (binding)'), cls).toBe(true);
      expect(a.prefix).not.toMatch(/__(?:TRACK|BRANCH|HEAD|BLOCK)__|<!--/);
      expect(a.rest).toContain('__TRACK__');
      expect(a.rest).not.toBe(b.rest);
      console.log(`TOKEN-15B measure: ${cls} static prefix ${a.prefix.length} chars; rest ${a.rest.length} (first round) / ${b.rest.length} (fix round)`);
    }
  });

  it('prefix and rest hold the same paragraphs as filterClass, only reordered', () => {
    const SP = MT as unknown as { splitProtocol: (t: string, c: string | null, f?: Flags | null) => { prefix: string; rest: string } };
    const paras = (s: string) => s.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).sort();
    for (const flags of [PLAIN, FIX, TRACK_A]) {
      const { prefix, rest } = SP.splitProtocol(COMMON, 'K', flags);
      // A heading that ends in ":" is joined to its paragraph in the split; compare the words.
      const words = (s: string) => paras(s).join(' ').split(/\s+/).sort().join(' ');
      expect(words(`${prefix}\n\n${rest}`)).toBe(words(MT.filterClass(COMMON, 'K', flags)));
    }
  });

  it('a heading ending in ":" stays with the paragraph after it; unbalanced markers throw', () => {
    const SP = MT as unknown as { splitProtocol: (t: string, c: string | null, f?: Flags | null) => { prefix: string; rest: string } };
    const t = ['## P', '', '**Static:** text.', '', '**Ownership:**', '', '<!-- when: fix -->', 'short', '<!-- /when -->', '<!-- when: !fix -->', 'long', '<!-- /when -->', '', 'Track __TRACK__.'].join('\n');
    expect(SP.splitProtocol(t, 'K', { fix: true })).toEqual({ prefix: '## P\n\n**Static:** text.', rest: '**Ownership:**\n\nshort\n\nTrack __TRACK__.' });
    expect(SP.splitProtocol(t, 'K', { fix: false }).rest).toBe('**Ownership:**\n\nlong\n\nTrack __TRACK__.');
    expect(() => SP.splitProtocol('<!-- when: fix -->\nx', 'K')).toThrow();
  });
});

describe('B8-5: the guard lines and the reading lines the Claude addendum gives', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const M = require('../../../../plugin/scripts/orchestrator/lib/clients/claude/mission.js') as { missionAddendum: () => { template: Record<string, string> } };
  const t = M.missionAddendum().template;

  it('GUARDS names the state-file refusal with `git commit -F` and the literal-argument rule', () => {
    const flat = t.GUARDS.replace(/\n\s*/g, ' ');
    expect(flat).toContain('`gate-evidence`, `owner-log` or `claim-cache`');
    expect(flat).toContain('`git commit -F <file>`');
    expect(flat).toContain('A `ravenseat` call stands alone with literal arguments: no `$VAR`, `cd`, `#`');
    expect(flat).toContain('`edit <id> --add-files` too');
  });

  it('READING teaches the Grep tool, never Bash `grep -n`', () => {
    expect(t.READING).toContain('the Grep tool');
    expect(t.READING).not.toContain('`grep -n');
    expect(t.READING).not.toContain('grep … | head');
  });

  it('the shared protocol names no Bash `grep -n` for a track (first round and fix round)', () => {
    for (const flags of [PLAIN, FIX]) expect(MT.filterClass(COMMON, 'K', flags)).not.toContain('`grep -n');
  });
});
