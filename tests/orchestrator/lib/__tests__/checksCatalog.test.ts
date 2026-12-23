// =============================================================
// checksCatalog.test.ts: the suggestions as data (lib/checksCatalog.js and checks-catalog/).
//
// Locks: (1) every template the plugin ships is valid; (2) a mistake in a file leaves that file out and says why; (3) a project
// can add, replace and remove suggestions and categories; (4) `when` holds as written; (5) the order is priority first;
// (6) the task is an investigation from the template's own sections, and a declined one can be asked for again.
// =============================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';

const C = require('../../../../plugin/scripts/orchestrator/lib/checksCatalog.js');
const { guidance } = { guidance: require('../../../../plugin/scripts/orchestrator/lib/guidance.js') };

const BUILTIN = path.resolve(__dirname, '..', '..', '..', '..', 'plugin', 'scripts', 'orchestrator', 'checks-catalog');

const file = (head: string, body = '## Investigate\nFind out.\n\n## Plan and build\nDo it.\n') => `---\n${head}\n---\n${body}`;
const GOOD = 'title: T\ncategory: ci\npriority: high\nwhen: has-ci\nwhy: Because.';
const kinds = (...list: [string, string][]) => list.map(([key, where]) => ({ key, places: [{ where }] }));

describe('the catalog the plugin ships', () => {
  const catalog = C.loadCatalog({ builtin: BUILTIN, own: path.join(BUILTIN, 'does-not-exist') });
  it('has no mistakes, and every suggestion has a category that exists', () => {
    expect(catalog.errors).toEqual([]);
    const keys = catalog.categories.map((c: { key: string }) => c.key);
    for (const t of catalog.templates) expect(keys).toContain(t.category);
    expect(catalog.templates.length).toBeGreaterThan(10);
  });
  it("slim-instructions is a step for Claude in the owner's session, in the category Claude's instructions", () => {
    const cat = catalog.categories.find((c: { key: string }) => c.key === 'instructions');
    expect(cat).toMatchObject({ title: "Claude's instructions" });
    const t = catalog.templates.find((x: { key: string }) => x.key === 'slim-instructions');
    expect(t).toMatchObject({ category: 'instructions', action: 'ask', when: 'instructions-large' });
    // The owner's own session splits the files: CLAUDE.md and .claude/ are protected paths no queue agent may change.
    expect(t.ask).toMatch(/ravenseat instructions/);
    expect(t.ask).toMatch(/paths:/);
    expect(t.ask).toMatch(/before you change/i);
  });
  it('ships the two load suggestions for projects that build their own gates, in tests, for a project with gates and tests', () => {
    for (const key of ['test-timeouts-under-load', 'env-precheck']) {
      const t = catalog.templates.find((x: { key: string }) => x.key === key);
      expect(t, key).toMatchObject({ category: 'tests', priority: 'low', when: 'has-gates, found:test' });
      expect(t.action).toBeFalsy();
      expect(t.investigate.length).toBeGreaterThan(20);
      expect(t.plan.length).toBeGreaterThan(20);
      const facts = { git: true, hasCommit: true, hasGates: true, remote: null, stacks: [], ci: [], kinds: kinds(['test', 'script']) };
      expect(C.buildReport({ facts, catalog, now: 'x' }).suggestions.map((s: { key: string }) => s.key)).toContain(key);
      expect(C.buildReport({ facts: { ...facts, hasGates: false }, catalog, now: 'x' }).suggestions.map((s: { key: string }) => s.key)).not.toContain(key);
    }
    // A timeout under load is information: the template must not tell anyone to raise the budget to get green.
    const timeouts = catalog.templates.find((x: { key: string }) => x.key === 'test-timeouts-under-load');
    expect(timeouts.plan).toMatch(/Keep the time budgets/);
    const env = catalog.templates.find((x: { key: string }) => x.key === 'env-precheck');
    expect(env.plan).toMatch(/one line/);
  });
  it('ships the stack pack suggestion (no agent, action packs) and the research for a stack with no pack', () => {
    const packs = catalog.templates.find((x: { key: string }) => x.key === 'stack-review-signals');
    expect(packs).toMatchObject({ category: 'security', priority: 'medium', importantWhen: 'packs-detected-missing', action: 'packs', when: 'packs-missing' });
    const research = catalog.templates.find((x: { key: string }) => x.key === 'stack-pack-research');
    expect(research).toMatchObject({ category: 'security', when: 'stack-unpacked' });
    expect(research.action).toBeFalsy();
    expect(research.plan).toMatch(/docs\/queue\/review-packs/);
    const facts = { git: true, hasCommit: true, remote: null, stacks: [], ci: [], kinds: [], packs: { detected: ['nextjs'], applied: [], missing: ['core', 'nextjs'], unpacked: ['fastify'], titles: { core: 'Core', nextjs: 'Next.js' } } };
    const r = C.buildReport({ facts, catalog, now: 'x' });
    const keys = r.suggestions.map((s: { key: string }) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['stack-review-signals', 'stack-pack-research']));
    expect(r.packs).toMatchObject({ missing: ['core', 'nextjs'], unpacked: ['fastify'] });
    expect(r.suggestions.find((s: { key: string }) => s.key === 'stack-review-signals')).toMatchObject({ priority: 'high', detail: expect.stringMatching(/Next\.js/) });
    expect(r.suggestions.find((s: { key: string }) => s.key === 'stack-pack-research').detail).toMatch(/fastify/);
    // Generic core pack alone (no detected framework pack) stays medium without lighting a false red marker.
    const coreOnly = C.buildReport({ facts: { ...facts, packs: { ...facts.packs, detected: [], missing: ['core'], unpacked: [] } }, catalog, now: 'x' });
    expect(coreOnly.suggestions.find((s: { key: string }) => s.key === 'stack-review-signals')).toMatchObject({ priority: 'medium' });
    const none = C.buildReport({ facts: { ...facts, packs: { ...facts.packs, missing: [], unpacked: [] } }, catalog, now: 'x' });
    expect(none.suggestions.map((s: { key: string }) => s.key)).not.toContain('stack-review-signals');
    expect(none.suggestions.map((s: { key: string }) => s.key)).not.toContain('stack-pack-research');
  });
  it('red-on-base: a step for Claude while gates.redOnBase is off in a project with tests, naming the command for its stack', () => {
    const t = catalog.templates.find((x: { key: string }) => x.key === 'red-on-base');
    expect(t).toMatchObject({ category: 'tests', priority: 'low', action: 'ask', when: 'red-on-base-off, found:test' });
    expect(t.ask).toMatch(/gates\.redOnBase/);
    const facts = { git: true, hasCommit: true, remote: null, stacks: [], ci: [], kinds: kinds(['test', 'script']), redOnBaseOff: true, redOnBaseCommand: 'npx vitest run {files}' };
    const card = C.buildReport({ facts, catalog, now: 'x' }).suggestions.find((s: { key: string }) => s.key === 'red-on-base');
    expect(card.detail).toMatch(/npx vitest run \{files\}/);
    // An unknown stack: the card still shows, with no command made up.
    const unknown = C.buildReport({ facts: { ...facts, redOnBaseCommand: null }, catalog, now: 'x' }).suggestions.find((s: { key: string }) => s.key === 'red-on-base');
    expect(unknown.detail).toBeNull();
    // Set, or no tests: no card. Unknown facts never show it.
    for (const f of [{ ...facts, redOnBaseOff: false }, { ...facts, kinds: [] }, { ...facts, redOnBaseOff: undefined }])
      expect(C.buildReport({ facts: f, catalog, now: 'x' }).suggestions.map((s: { key: string }) => s.key)).not.toContain('red-on-base');
  });
  it('security-audit: a step for Claude, low, and never folded away under More ideas', () => {
    const facts = { git: true, hasCommit: true, remote: null, stacks: ['Node'], ci: [], kinds: [] };
    const card = C.buildReport({ facts, catalog, now: 'x' }).suggestions.find((s: { key: string }) => s.key === 'security-audit');
    expect(card).toMatchObject({ category: 'security', priority: 'low', action: 'ask', state: 'open' });
    expect(card.quiet).toBeUndefined();
    // The audit needs only git, so an unknown stack does not hide the last run.
    expect(C.buildReport({ facts: { ...facts, stacks: [] }, catalog, now: 'x' }).suggestions.map((s: { key: string }) => s.key)).toContain('security-audit');
    expect(card.ask).toMatch(/\/ravenseat:review audit/);
    // The cost stands on the board, measured or not measured: the card's own text holds no figure for it.
    expect(`${card.why} ${card.ask}`).not.toMatch(/\$|USD|\d[\d,. ]*(k|M)? tokens/);
    expect(C.buildReport({ facts: { ...facts, git: false }, catalog, now: 'x' }).suggestions.map((s: { key: string }) => s.key)).not.toContain('security-audit');
  });
  it('important counts the open high suggestions only (the red marker on the tab)', () => {
    const facts = { git: true, hasCommit: true, remote: null, stacks: [], ci: [], kinds: [], packs: { detected: [], applied: [], missing: ['core'], unpacked: [] } };
    const open = C.buildReport({ facts, catalog, now: 'x' });
    const highKeys = open.suggestions.filter((s: { priority: string }) => s.priority === 'high').map((s: { key: string }) => s.key);
    expect(open.important).toBe(highKeys.length);
    expect(highKeys.length).toBeGreaterThan(0);
    expect(C.buildReport({ facts, catalog, dismissed: highKeys, now: 'x' }).important).toBe(0);
    expect(C.buildReport({ facts, catalog, tasks: highKeys.map((k: string) => ({ id: `KS-PLAN-${k.toUpperCase()}`, status: 'waiting' })), now: 'x' }).important).toBe(0);
  });
  it('every suggestion that uses an agent has both sections', () => {
    for (const t of catalog.templates.filter((x: { action: string }) => !x.action)) {
      expect(t.investigate.length).toBeGreaterThan(20);
      expect(t.plan.length).toBeGreaterThan(20);
    }
  });
  it('a bare project gets the first steps, and no suggestion that needs CI', () => {
    const r = C.buildReport({ facts: { git: true, remote: 'github', stacks: ['Node'], ci: [], kinds: [] }, catalog, now: 'x' });
    const keys = r.suggestions.map((s: { key: string }) => s.key);
    expect(keys.slice(0, 2)).toEqual(['first-test', 'ci-on-push']);
    expect(keys).not.toContain('tests-in-ci');
    expect(keys).not.toContain('first-commit');
  });
  it('no git, or git with no commit: the first commit comes first, as a step for Claude in your session', () => {
    for (const facts of [{ git: false, hasCommit: false }, { git: true, hasCommit: false }]) {
      const r = C.buildReport({ facts: { ...facts, remote: null, stacks: [], ci: [], kinds: [] }, catalog, now: 'x' });
      expect(r.suggestions[0]).toMatchObject({ key: 'first-commit', action: 'ask', category: 'setup' });
      expect(r.suggestions[0].ask).toMatch(/git init/);
      expect(r.suggestions[0].ask).toMatch(/\.gitignore/);
      expect(r.suggestions[0].ask).toMatch(/Do not push/);
      expect(r.hasCommit).toBe(false);
    }
  });
});

describe('parseTemplate', () => {
  it('reads the header and the two sections, also with Windows line endings', () => {
    const t = C.parseTemplate(file(`${GOOD}\ncontent_min: 25`).replace(/\n/g, '\r\n'), 'x');
    expect(t).toMatchObject({ key: 'x', title: 'T', priority: 'high', contentMin: 25, investigate: 'Find out.', plan: 'Do it.', errors: [] });
  });
  it('says what is wrong', () => {
    expect(C.parseTemplate('no header', 'x').errors[0]).toContain('no header');
    expect(C.parseTemplate(file('title: T\ncategory: ci\npriority: urgent\nwhy: W'), 'x').errors[0]).toContain('priority must be');
    expect(C.parseTemplate(file(`${GOOD}\nwhen: has-cii`), 'x').errors[0]).toContain('unknown condition "has-cii"');
    expect(C.parseTemplate(file(GOOD, '## Investigate\nOnly this.\n'), 'x').errors[0]).toContain('Plan and build');
  });
  it('action ask needs its text, and an unknown action is refused', () => {
    const ask = C.parseTemplate(file(`${GOOD}\naction: ask`, '## Ask Claude\nMake a first commit.\n'), 'x');
    expect(ask.errors).toEqual([]);
    expect(ask.ask).toBe('Make a first commit.');
    expect(C.parseTemplate(file(`${GOOD}\naction: ask`, ''), 'x').errors[0]).toContain('Ask Claude');
    expect(C.parseTemplate(file(`${GOOD}\naction: build`, ''), 'x').errors[0]).toContain('action must be');
  });
  it('instructions-large holds only when the instruction size says so; an unknown condition is still refused', () => {
    expect(C.holds('instructions-large', { instructionsLarge: true })).toBe(true);
    expect(C.holds('instructions-large', { instructionsLarge: false })).toBe(false);
    expect(C.holds('instructions-large', {})).toBe(false);
    expect(C.parseTemplate(file(`${GOOD}
when: instructions-large`), 'x').errors).toEqual([]);
    expect(C.parseTemplate(file(`${GOOD}
when: instructions-huge`), 'x').errors[0]).toContain('unknown condition "instructions-huge"');
  });
  it('a suggestion with an action needs no sections, and off needs nothing else', () => {
    expect(C.parseTemplate(file(`${GOOD}\naction: gates`, ''), 'x').errors).toEqual([]);
    expect(C.parseTemplate(file(`${GOOD}\naction: packs`, ''), 'x').errors).toEqual([]);
    expect(C.parseTemplate(file('off: true', ''), 'x')).toEqual({ key: 'x', off: true, errors: [] });
  });
});

describe('mergeCatalog: a project changes the suggestions without code', () => {
  const t = (key: string, category = 'ci', extra = '') => C.parseTemplate(file(`title: ${key}\ncategory: ${category}\npriority: high\nwhy: W${extra}`), key);
  const builtin = { categories: [{ key: 'ci', title: 'CI' }, { key: 'tests', title: 'Tests' }], templates: [t('a'), t('b', 'tests')], errors: [] };
  const merge = (own: object) => C.mergeCatalog(builtin, { categories: [], templates: [], errors: [], ...own });
  const keys = (m: { templates: { key: string }[] }) => m.templates.map((x) => x.key);

  it('adds and replaces a suggestion', () => {
    const m = merge({ templates: [t('new'), { ...t('a'), title: 'Mine' }] });
    expect(keys(m)).toEqual(['a', 'b', 'new']);
    expect(m.templates[0].title).toBe('Mine');
  });
  it('removes a suggestion', () => {
    expect(keys(merge({ templates: [C.parseTemplate(file('off: true', ''), 'a')] }))).toEqual(['b']);
  });
  it('adds a category, renames one, and removes one with its suggestions', () => {
    const m = merge({ categories: [{ key: 'ops', title: 'Ops' }, { key: 'ci', title: 'Pipelines' }, { key: 'tests', off: true }] });
    expect(m.categories.map((c: { title: string }) => c.title)).toEqual(['Pipelines', 'Ops']);
    expect(keys(m)).toEqual(['a']);
  });
  it('a suggestion in a category nobody listed is kept; one with a mistake is left out and reported', () => {
    expect(keys(merge({ templates: [t('c', 'other')] }))).toContain('c');
    const bad = merge({ templates: [C.parseTemplate('nope', 'broken')] });
    expect(keys(bad)).not.toContain('broken');
    expect(bad.errors[0]).toContain('broken');
  });
});

describe('holds', () => {
  const facts = { git: true, ci: [{}], hasGates: false, secretsOk: true, stacks: [], kinds: kinds(['test', 'ci'], ['lint', 'script']) };
  it.each([
    ['', true],
    ['has-ci', true],
    ['no-ci', false],
    ['has-ci, no-gates', true],
    ['has-ci, has-gates', false],
    ['found:test', true],
    ['missing:test', false],
    ['missing:test|types', true],
    ['not-in-ci:test', false],
    ['not-in-ci:lint', true],
    ['not-in-ci:types', false],
    ['secrets-open', false],
    ['no-git', false],
    ['no-commit', false],
    ['made-up', false],
    ['made-up:test', false],
    ['packs-missing', false],
    ['stack-unpacked', false],
  ])('%s is %s', (when, want) => {
    expect(C.holds(when, facts)).toBe(want);
  });
  it('the database, host and project facts hold only on a clear value', () => {
    expect(C.holds('has-database', { hasDatabase: true })).toBe(true);
    expect(C.holds('has-database', {})).toBe(false);
    expect(C.holds('has-migrations', { hasMigrations: true })).toBe(true);
    expect(C.holds('none-in-ci:migrate', { kinds: kinds(['migrate', 'script']) })).toBe(true);
    expect(C.holds('none-in-ci:migrate', { kinds: kinds(['migrate', 'ci']) })).toBe(false);
    // Branch protection: only a clear "on" hides the card; unknown shows it.
    expect(C.holds('branch-unprotected', {})).toBe(true);
    expect(C.holds('branch-unprotected', { branchProtected: true })).toBe(false);
    expect(C.holds('actions-unpinned', { unpinnedActions: 2 })).toBe(true);
    expect(C.holds('actions-unpinned', {})).toBe(false);
    expect(C.holds('lockfile-missing', { lockfileMissing: true })).toBe(true);
    // The runtime: unknown counts as pinned, so no card on a guess.
    expect(C.holds('runtime-unpinned', {})).toBe(false);
    expect(C.holds('runtime-unpinned', { runtimePinned: false })).toBe(true);
    expect(C.holds('env-no-example', { envWithoutExample: true })).toBe(true);
    expect(C.holds('flaky-observed', { flakyObserved: 0 })).toBe(false);
    expect(C.holds('flaky-observed', { flakyObserved: 3 })).toBe(true);
  });
  it('packs-missing and stack-unpacked follow the pack facts', () => {
    expect(C.holds('packs-missing', { packs: { missing: ['core'] } })).toBe(true);
    expect(C.holds('packs-missing', { packs: { missing: [] } })).toBe(false);
    expect(C.holds('stack-unpacked', { packs: { unpacked: ['fastify'] } })).toBe(true);
  });
});

describe('the database and project cards (spor 3)', () => {
  const report = (facts: object) =>
    C.buildReport({ facts: { git: true, ...facts }, catalog: C.loadCatalog({ builtin: BUILTIN, own: path.join(BUILTIN, 'none') }), now: 'x' });
  const card = (r: { suggestions: { key: string }[] }, key: string) => r.suggestions.find((s) => s.key === key);

  it('the probes card is medium with a database and no probe found, and goes once a probe check is found anywhere', () => {
    expect(card(report({}), 'db-rules-probes')).toBeUndefined();
    expect(card(report({ hasDatabase: true }), 'db-rules-probes')).toMatchObject({ priority: 'medium', category: 'database' });
    // Medium also with migrations and no probe: a gap worth a look, not the red marker.
    expect(card(report({ hasDatabase: true, hasMigrations: true }), 'db-rules-probes')).toMatchObject({ priority: 'medium' });
    // A probe check in a script, a gate, CI or a probe folder: the card has nothing left to suggest.
    for (const where of ['script', 'gate', 'ci', 'config'])
      expect(card(report({ hasDatabase: true, hasMigrations: true, kinds: kinds(['db', where]) }), 'db-rules-probes'), where).toBeUndefined();
    // The same through the scan: a probe folder in the usual place counts, read from the files only.
    const files = ['supabase/config.toml', 'supabase/migrations/001.sql', 'supabase/tests/rls.sql'];
    const scanned = (list: string[]) =>
      require('../../../../plugin/scripts/orchestrator/lib/checksScan.js').scan({
        exists: (f: string) => list.includes(f),
        read: () => null,
        list: (d: string) => list.filter((f) => f.startsWith(`${d}/`)).map((f) => f.slice(d.length + 1)),
      });
    expect(scanned(files).hasDatabase).toBe(true);
    expect(card(report(scanned(files)), 'db-rules-probes')).toBeUndefined();
    expect(card(report(scanned(files.slice(0, 2))), 'db-rules-probes')).toMatchObject({ priority: 'medium' });
    const probes = card(report({ hasDatabase: true }), 'db-rules-probes') as { plan: string };
    expect(probes.plan).toMatch(/rolled back/);
    expect(probes.plan).toMatch(/gate queue/);
  });

  it('the migrations card needs migrations and CI, and goes once a migration runs in CI', () => {
    expect(card(report({ hasMigrations: true }), 'db-migrations-ci')).toBeUndefined();
    expect(card(report({ hasMigrations: true, ci: [{}] }), 'db-migrations-ci')).toMatchObject({ priority: 'medium' });
    expect(card(report({ hasMigrations: true, ci: [{}], kinds: kinds(['migrate', 'ci']) }), 'db-migrations-ci')).toBeUndefined();
  });

  it('the 3b cards show on their facts, at their priority, and none of them is high', () => {
    const facts = {
      remote: 'github',
      ci: [{}],
      unpinnedActions: 1,
      lockfileMissing: true,
      stacks: ['node'],
      runtimePinned: false,
      envWithoutExample: true,
      hasGates: true,
      kinds: kinds(['test', 'gate']),
    };
    const r = report(facts);
    const want: [string, string, string][] = [
      ['branch-protection', 'security', 'medium'],
      ['pin-actions', 'security', 'medium'],
      ['lockfile-in-git', 'dependencies', 'medium'],
      ['formatter', 'quality', 'low'],
      ['runtime-version', 'dependencies', 'low'],
      ['env-example', 'security', 'low'],
      ['unused-code', 'quality', 'low'],
      ['flaky-tests', 'tests', 'low'],
    ];
    for (const [key, category, priority] of want) expect(card(r, key), key).toMatchObject({ category, priority, state: 'open' });
    expect(card(r, 'pin-actions')).toMatchObject({ detail: expect.stringMatching(/^1 `uses:` line/) });
    // Hidden by their facts: protected branch, a formatter found, a runtime pinned, an example file.
    const off = report({ ...facts, branchProtected: true, runtimePinned: true, envWithoutExample: false, kinds: kinds(['test', 'gate'], ['format', 'config'], ['unused', 'config']) });
    for (const key of ['branch-protection', 'formatter', 'runtime-version', 'env-example', 'unused-code']) expect(card(off, key), key).toBeUndefined();
  });

  it('flaky tests turn medium once observed, with the count, and never high', () => {
    const facts = { hasGates: true, kinds: kinds(['test', 'gate']) };
    expect(card(report(facts), 'flaky-tests')).toMatchObject({ priority: 'low', detail: null });
    const seen = card(report({ ...facts, flakyObserved: 2 }), 'flaky-tests') as { priority: string; detail: string };
    expect(seen.priority).toBe('medium');
    expect(seen.detail).toMatch(/2 time\(s\)/);
  });

  it('medium_when is checked like the other conditions', () => {
    const t = C.parseTemplate(file('title: T\ncategory: ci\npriority: low\nwhy: W\nmedium_when: nope'), 'x');
    expect(t.errors.join(' ')).toMatch(/unknown condition "nope" in medium_when/);
  });
});

describe('the copy detector card (0k B2)', () => {
  const catalog = C.loadCatalog({ builtin: BUILTIN, own: path.join(BUILTIN, 'none') });
  const report = (facts: object) => C.buildReport({ facts: { git: true, ...facts }, catalog, now: 'x' });
  const card = (r: { suggestions: { key: string }[] }, key: string) => r.suggestions.find((s) => s.key === key) as Record<string, unknown> | undefined;
  const base = { stacks: ['node'], ci: [{}], kinds: kinds(['test', 'ci']) };

  it('is a low investigation in code quality, shown for a known stack with CI and no copy detector there', () => {
    const t = catalog.templates.find((x: { key: string }) => x.key === 'duplication-tool');
    expect(t).toMatchObject({ category: 'quality', priority: 'low', when: 'known-stack, has-ci, none-in-ci:duplication' });
    // Only a suggestion: an investigation task the owner adds, no setting to turn on and no tool the card runs.
    expect(t.action).toBeFalsy();
    expect(t.setting).toBeFalsy();
    expect(card(report(base), 'duplication-tool')).toMatchObject({ priority: 'low', state: 'open', category: 'quality' });
  });

  it('names a tool and a command per stack, the tie to the reuse note, and a start that does not go red', () => {
    const t = catalog.templates.find((x: { key: string }) => x.key === 'duplication-tool');
    const text = `${t.why}\n${t.investigate}\n${t.plan}`;
    for (const tool of [/jscpd/, /duplicate-code/, /pmd cpd/i, /dupl\b/]) expect(text).toMatch(tool);
    expect(text).toMatch(/NOTE reuse/);
    expect(t.plan).toMatch(/threshold|today's level/i);
    // Nothing installed or run by the card itself.
    expect(t.plan).toMatch(/Do not/);
  });

  it('goes once a copy detector runs in CI, stays while it runs only as a gate, and needs a stack and CI', () => {
    expect(card(report({ ...base, kinds: kinds(['test', 'ci'], ['duplication', 'ci']) }), 'duplication-tool')).toBeUndefined();
    expect(card(report({ ...base, kinds: kinds(['test', 'ci'], ['duplication', 'gate']) }), 'duplication-tool')).toBeDefined();
    expect(card(report({ ...base, stacks: [] }), 'duplication-tool')).toBeUndefined();
    expect(card(report({ ...base, ci: [] }), 'duplication-tool')).toBeUndefined();
  });

  it('rises to medium (without red dot) and explains why when the finding log shows duplication again and again', () => {
    expect(card(report({ ...base, ledger: { due: [], guardFailed: [], marker: true, recent: { duplication: 2 } } }), 'duplication-tool')).toMatchObject({ priority: 'low', detail: null });
    const r = report({ ...base, catalogMissing: true, ledger: { due: [], guardFailed: [], marker: true, recent: { duplication: 3, 'scope-drift': 4 } } });
    expect(card(r, 'duplication-tool')).toMatchObject({ priority: 'medium', detail: expect.stringMatching(/duplication 3 time\(s\)/) });
    expect(card(r, 'project-catalog')).toMatchObject({ priority: 'medium', detail: expect.stringMatching(/duplication 3 time\(s\) and scope drift 4 time\(s\)/) });
    expect(r.important).toBe(report(base).important);
  });
});

describe('the finding log cards (step 7 of the finding format)', () => {
  const catalog = C.loadCatalog({ builtin: BUILTIN, own: path.join(BUILTIN, 'none') });
  const report = (facts: object, more: object = {}) => C.buildReport({ facts: { git: true, ...facts }, catalog, now: 'x', ...more });
  const card = (r: { suggestions: { key: string }[] }, key: string) => r.suggestions.find((s) => s.key === key) as Record<string, unknown> | undefined;
  const failed = { class: 'unchecked-error', title: 'unchecked error or result', area: 'src/api', scope: 'area', incidents: 2, tasks: ['B-2', 'A-1'], guardFailed: { reason: 'guard', ref: 'G-1' } };
  const due = { class: 'null-undefined', title: 'null or undefined', area: 'src/ui', scope: 'area', incidents: 2, tasks: ['C-3', 'D-4'], guardFailed: null };

  it('guard failed lights the red marker while the marker setting is on, and names the class, the area and the guard', () => {
    expect(card(report({}), 'guard-failed')).toBeUndefined();
    const r = report({ ledger: { due: [], guardFailed: [failed], marker: true, recent: {} } });
    expect(card(r, 'guard-failed')).toMatchObject({ priority: 'high', state: 'open', action: 'ask', category: 'tests' });
    expect(card(r, 'guard-failed')?.detail).toMatch(/unchecked error or result in src\/api/);
    expect(card(r, 'guard-failed')?.detail).toMatch(/G-1/);
    // One more than the same project without it (a bare project has high cards of its own).
    const base = report({}).important;
    expect(r.important).toBe(base + 1);
    // The marker setting off: the card stays, at medium, without the red marker.
    const quiet = report({ ledger: { due: [], guardFailed: [failed], marker: false, recent: {} } });
    expect(card(quiet, 'guard-failed')).toMatchObject({ priority: 'medium' });
    expect(quiet.important).toBe(base);
    // The card's own words say the same: the marker by default, off with the setting (never "always").
    expect(card(quiet, 'guard-failed')?.why).toMatch(/by default.*learning\.guardFailedMarker off/);
    expect(card(quiet, 'guard-failed')?.why).not.toMatch(/always/);
  });

  it('a class that keeps coming back offers the proposals as a setting card while they are off, never red', () => {
    const facts = { ledger: { due: [due], guardFailed: [], marker: true, recent: {} }, optInOff: ['learning.proposals'] };
    const r = report(facts);
    expect(card(r, 'learning-proposals')).toMatchObject({ priority: 'low', action: 'setting', setting: 'learning.proposals' });
    expect(card(r, 'learning-proposals')?.detail).toMatch(/null or undefined in src\/ui/);
    expect(r.important).toBe(report({}).important);
    // On, or nothing due: no card.
    expect(card(report({ ...facts, optInOff: [] }), 'learning-proposals')).toBeUndefined();
    expect(card(report({ ...facts, ledger: { ...facts.ledger, due: [] } }), 'learning-proposals')).toBeUndefined();
  });

  it('the ledger conditions: due and guard failed per class, and recent for the scope drift cards', () => {
    const f = { ledger: { due: [due], guardFailed: [failed], marker: true, recent: { duplication: 3, 'scope-drift': 2 } } };
    expect(C.holds('ledger-due', f)).toBe(true);
    expect(C.holds('ledger-due:null-undefined', f)).toBe(true);
    expect(C.holds('ledger-due:unchecked-error', f)).toBe(false);
    expect(C.holds('ledger-guard-failed:unchecked-error|secret-leak', f)).toBe(true);
    expect(C.holds('ledger-recent:duplication', f)).toBe(true);
    expect(C.holds('ledger-recent:scope-drift', f)).toBe(false);
    // Unknown facts (no log, counting off) never hold.
    for (const c of ['ledger-due', 'ledger-guard-failed', 'ledger-marker', 'ledger-due:x', 'ledger-recent:duplication']) expect(C.holds(c, {}), c).toBe(false);
  });
});

describe('buildReport', () => {
  const t = (key: string, priority: string, category: string, extra = '') => C.parseTemplate(file(`title: ${key}\ncategory: ${category}\npriority: ${priority}\nwhy: W${extra}`), key);
  const catalog = {
    categories: [{ key: 'one', title: 'One' }, { key: 'two', title: 'Two' }],
    templates: [t('low-one', 'low', 'one'), t('high-two', 'high', 'two'), t('high-one', 'high', 'one', '\nalso_task: KS-CI')],
    errors: [],
  };
  const state = (tasks: object[], dismissed: string[] = []) =>
    Object.fromEntries(C.buildReport({ facts: {}, catalog, tasks, dismissed, now: 'x' }).suggestions.map((s: { key: string; state: string }) => [s.key, s.state]));

  it('sorts by priority first, then the category order', () => {
    const r = C.buildReport({ facts: {}, catalog, now: 'x' });
    expect(r.suggestions.map((s: { key: string }) => s.key)).toEqual(['high-one', 'high-two', 'low-one']);
  });
  it('tells the state from the queue, also from the build task that does the same work', () => {
    expect(state([{ id: 'KS-PLAN-HIGH-TWO', status: 'waiting' }])['high-two']).toBe('queued');
    expect(state([{ id: 'KS-PLAN-HIGH-TWO', status: 'done' }])['high-two']).toBe('planned');
    expect(state([{ id: 'KS-PLAN-HIGH-TWO', status: 'cancelled' }])['high-two']).toBe('open');
    expect(state([{ id: 'KS-CI', status: 'proposed' }])['high-one']).toBe('queued');
    expect(state([], ['low-one'])['low-one']).toBe('dismissed');
  });
  it('keeps a card set aside in the report when its condition no longer holds, so it can be brought back, never counted', () => {
    const gone = C.parseTemplate(file('title: Gone\ncategory: one\npriority: high\nwhen: has-ci\nimportant_when: has-ci\nwhy: W'), 'gone');
    const cat = { ...catalog, templates: [...catalog.templates, gone] };
    // Not set aside and not applying: not in the report, as before.
    expect(C.buildReport({ facts: {}, catalog: cat, now: 'x' }).suggestions.map((s: { key: string }) => s.key)).not.toContain('gone');
    // Set aside and not applying: listed as set aside, marked as not applying now, and not important.
    const r = C.buildReport({ facts: {}, catalog: cat, dismissed: ['gone', 'low-one'], now: 'x' });
    const g = r.suggestions.find((s: { key: string }) => s.key === 'gone');
    expect(g).toMatchObject({ state: 'dismissed', applies: false, title: 'Gone' });
    expect(r.suggestions.find((s: { key: string }) => s.key === 'low-one')).toMatchObject({ state: 'dismissed', applies: true });
    expect(r.important).toBe(C.buildReport({ facts: {}, catalog, dismissed: ['low-one'], now: 'x' }).important);
    // A card that applies again is the usual set-aside card.
    expect(C.buildReport({ facts: { ci: [{}] }, catalog: cat, dismissed: ['gone'], now: 'x' }).suggestions.find((s: { key: string }) => s.key === 'gone')).toMatchObject({
      state: 'dismissed',
      applies: true,
      priority: 'high',
    });
  });
});

describe('planTask', () => {
  const s = { key: 'tests-in-ci', title: 'Run tests', why: 'Why text', priority: 'high', contentMin: 30, investigate: 'INVESTIGATE TEXT', plan: 'PLAN TEXT' };
  const found = { ci: [], kinds: [{ title: 'Tests', places: [{ where: 'ci', file: 'ci.yml' }, { where: 'gate' }] }] };

  it('is an investigation from the template, which builds nothing and proposes the build', () => {
    const t = C.planTask(s, found, []);
    expect(t).toMatchObject({ id: 'KS-PLAN-TESTS-IN-CI', class: 'U', content_min: 30, value: 8 });
    expect(t.mission).toContain('INVESTIGATE TEXT');
    expect(t.mission).toContain('PLAN TEXT');
    expect(t.mission).toContain('Do not build it');
    expect(t.mission).toContain('Tests: CI (ci.yml), gate');
    expect(t.mission).toContain('Never push');
    // The plan goes in the track result: a queue agent is denied `ravenseat add`, and `ravenseat finding` needs a registered project.
    expect(t.mission).toContain('track-result.md');
    expect(t.mission).not.toContain('ravenseat add');
    expect(t.mission).not.toContain('ravenseat finding');
  });
  it('a suggestion investigated before gets a free id, and a longer key is not mixed up', () => {
    expect(C.planTask(s, found, [{ id: 'KS-PLAN-TESTS-IN-CI', status: 'cancelled' }]).id).toBe('KS-PLAN-TESTS-IN-CI-2');
    expect(C.planTask({ ...s, key: 'tests' }, found, [{ id: 'KS-PLAN-TESTS-IN-CI', status: 'done' }]).id).toBe('KS-PLAN-TESTS');
  });
});

describe('the switch', () => {
  it('its own setting wins, and without one it follows the guidance', () => {
    expect(guidance.checksPanelOn({})).toBe(true);
    expect(guidance.checksPanelOn({ guidance: 'quiet' })).toBe(false);
    expect(guidance.checksPanelOn({ guidance: 'quiet', checksPanel: { mode: 'on' } })).toBe(true);
    expect(guidance.checksPanelOn({ checksPanel: { mode: 'off' } })).toBe(false);
  });
});

describe('quiet cards: low ideas with no signal in the project (M6)', () => {
  const catalog = C.loadCatalog({ builtin: BUILTIN, own: path.join(BUILTIN, 'does-not-exist') });
  const base = { git: true, hasCommit: true, hasGates: true, remote: 'origin', stacks: ['Node/TypeScript'], ci: [{ file: 'ci.yml' }], kinds: kinds(['test', 'ci'], ['lint', 'ci'], ['types', 'ci']), runtimePinned: true };
  const byKey = (r: { suggestions: { key: string }[] }, k: string) => r.suggestions.find((s) => s.key === k) as { quiet?: boolean; priority: string } | undefined;

  it('the low cards that only need gates and tests are quiet, and they are still in the report', () => {
    const r = C.buildReport({ facts: base, catalog, now: 'x' });
    for (const key of ['changed-tests-in-quick', 'env-precheck', 'flaky-tests', 'test-timeouts-under-load', 'test-workers-cap']) {
      expect(byKey(r, key), key).toMatchObject({ priority: 'low', quiet: true });
    }
  });
  it('an opt-in card that is only off is quiet, and one lifted by its important gap is not', () => {
    const facts = { ...base, optInOff: ['gitignoreCheck.enabled'] };
    expect(byKey(C.buildReport({ facts, catalog, now: 'x' }), 'gitignore-own-rules')).toMatchObject({ priority: 'low', quiet: true });
    const gap = byKey(C.buildReport({ facts: { ...facts, gitignoreGap: true }, catalog, now: 'x' }), 'gitignore-own-rules');
    expect(gap).toMatchObject({ priority: 'high' });
    expect(gap?.quiet).toBeFalsy();
  });
  it('a low card raised by medium_when is not quiet', () => {
    const card = byKey(C.buildReport({ facts: { ...base, flakyObserved: 2 }, catalog, now: 'x' }), 'flaky-tests');
    expect(card).toMatchObject({ priority: 'medium' });
    expect(card?.quiet).toBeFalsy();
  });
  it('a low card whose when names a gap in the project (missing:, a hit) is not quiet', () => {
    const r = C.buildReport({ facts: { ...base, envWithoutExample: true }, catalog, now: 'x' });
    for (const key of ['coverage', 'formatter', 'env-example', 'unused-code']) {
      const card = byKey(r, key);
      expect(card, key).toBeTruthy();
      expect(card?.quiet, key).toBeFalsy();
    }
  });
  it('medium and high cards are never quiet, and quiet changes no priority', () => {
    const r = C.buildReport({ facts: base, catalog, now: 'x' });
    for (const s of r.suggestions as { quiet?: boolean; priority: string }[]) if (s.quiet) expect(s.priority).toBe('low');
    const plain = catalog.templates.filter((t: { key: string }) => r.suggestions.some((s: { key: string }) => s.key === t.key));
    for (const t of plain) expect(byKey(r, t.key)?.priority).toBe(t.priority);
  });
  it('a condition the catalog adds later counts as a signal unless it is named as context', () => {
    const cat = { categories: [{ key: 'ci', title: 'CI' }], recipes: [], errors: [], templates: [
      C.parseTemplate(file('title: A\ncategory: ci\npriority: low\nwhen: has-ci\nwhy: W.'), 'a'),
      C.parseTemplate(file('title: B\ncategory: ci\npriority: low\nwhen: has-ci, actions-unpinned\nwhy: W.'), 'b'),
    ] };
    const r = C.buildReport({ facts: { ci: [{}], unpinnedActions: 1 }, catalog: cat, now: 'x' });
    expect(byKey(r, 'a')?.quiet).toBe(true);
    expect(byKey(r, 'b')?.quiet).toBeFalsy();
  });
});

describe('a gate that cannot run is never "In place" (finding #16)', () => {
  const kinds = [
    { key: 'test', title: 'Tests', places: [{ where: 'gate', command: 'npm test', notRunnable: 'the script is not in package.json' }] },
    { key: 'lint', title: 'Lint', places: [{ where: 'script', command: 'lint: eslint .' }, { where: 'gate', command: 'npm run lint', notRunnable: 'the script is not in package.json' }] },
  ];

  it('lists it as configured, but not runnable, with the reason', () => {
    const lines = C.overviewFound(kinds, { gate: 'gate', script: 'script' });
    expect(lines).toEqual([
      '  Lint: script',
      'Configured, but not runnable (the same check as the gates row in ravenseat doctor)',
      '  Tests: gate "npm test" is configured, but not runnable: the script is not in package.json',
      '  Lint: gate "npm run lint" is configured, but not runnable: the script is not in package.json',
    ]);
    expect(lines.some((l) => l.includes('Tests: gate') && !l.includes('not runnable'))).toBe(false);
  });

  it('does not count it as a place for the suggestions', () => {
    const cat = { categories: [{ key: 'ci', title: 'CI' }], recipes: [], errors: [], templates: [C.parseTemplate(file('title: A\ncategory: ci\npriority: low\nwhen: missing:test\nwhy: W.'), 'a')] };
    const r = C.buildReport({ facts: { kinds }, catalog: cat, now: 'x' });
    expect(r.suggestions.find((s: { key: string }) => s.key === 'a')?.applies).toBe(true);
  });
});
