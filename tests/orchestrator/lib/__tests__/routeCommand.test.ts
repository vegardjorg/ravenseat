// =============================================================
// routeCommand.test.ts (ROUTE-BOARD-1): the rows of `ravenseat route` and the Routing tab, what a change makes of
// queue.config.json, and when a client cannot be chosen (lib/routeTable.js). No process is started.
// The command in a real process: __tests__/settingsCli.test.ts. The tab: boardPlugins.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RT = require('../../../../plugin/scripts/orchestrator/lib/routeTable.js') as any;
const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRoutes.js') as any;
const TF = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js') as any;
const AR = require('../../../../plugin/scripts/orchestrator/lib/advReview.js') as any;
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;

const host = 'claude';
const base = { adversarialReview: { agents: ['claude'] }, clientRoutes: {}, models: {} };
const cfgOf = (own: any = {}) => ({ ...base, ...own });
const READY = { claude: { why: null }, codex: { why: null }, antigravity: { why: null } };
const refusals = (looks: object = READY) => RT.refusalsOf(looks, { host });
const rows = (own: object = {}) => Object.fromEntries(RT.rowsOf({ cfg: cfgOf(own), host }).map((r: any) => [r.kind, r]));
/** A change to the file `own`: the new file as an object, or the reason it is refused. */
const change = (own: any, kind: string, client: string, model: string | null = null, looks: object = READY, effort: string | null = null) => {
  const r = RT.changeText(JSON.stringify(own, null, 2), { kind, client, model, effort }, { cfg: cfgOf(own), host, refusals: refusals(looks) });
  return r.error ?? JSON.parse(r.text);
};

describe('the rows', () => {
  it('acceptance 1: one row per kind of work, with the client and model that does it now; the standard is the leader', () => {
    const all = RT.rowsOf({ cfg: cfgOf(), host });
    expect(all.map((r: any) => r.title)).toEqual(['Build', 'Investigate', 'Spare', 'Review', 'Security review', 'Plan check', 'External review', 'Check of findings', 'Issue check']);
    // The issue check has a model of its own, and only a client that is proven to read only can be chosen.
    expect(rows().issues).toMatchObject({ who: 'Claude', model: 'sonnet', set: null, standard: 'Standard (Claude, sonnet)', goesTo: 'Anthropic' });
    expect(change({}, 'issues', 'codex')).toMatch(/not proven that Codex can be held to reading only/);
    expect(change({}, 'issues', 'claude', 'haiku')).toEqual({ clientRoutes: { issues: { client: 'claude', model: 'haiku' } } });
    for (const r of all.filter((x: any) => x.kind !== 'spare' && x.kind !== 'issues')) expect(r, r.kind).toMatchObject({ who: 'Claude', model: null, set: r.kind === 'adversarial' ? { client: 'claude' } : null, goesTo: 'Anthropic', problem: null });
    expect(rows().review.standard).toBe('Standard (Claude)');
    expect(rows().adversarial.standard).toBe('Standard (another provider than the builder)');
  });

  it('XREVIEW-OTHER-MODEL-1: with no agent chosen the adversarial review is another provider\'s than the builder\'s, and a chosen one is shown as a choice', () => {
    const row = (own: object, leader: string) => RT.rowsOf({ cfg: QC.merge(QC.STANDARD, own), host: leader }).find((r: any) => r.kind === 'adversarial');
    const standard = 'Standard (another provider than the builder)';
    for (const id of ['claude', 'codex', 'antigravity']) {
      const none = row({ adversarialReview: { enabled: true } }, id);
      expect(none, id).toMatchObject({ clients: [], set: null, standard });
      expect(none.goesTo, id).not.toMatch(/Anthropic|OpenAI|Google/);
    }
    expect(row({ adversarialReview: { agents: ['claude'] } }, 'codex')).toMatchObject({ clients: ['claude'], set: { client: 'claude' }, standard });
  });

  it('the note on what a Codex reviewer can read is there once, in plain words, before Codex is chosen', () => {
    const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
    expect(CL.clientFor('codex').reviewNote).toMatch(/other files on this machine, \.env files and privatePaths/); // what the plain words must cover
    const all = RT.notesOf();
    expect(all.filter((n: string) => n.includes('reviewer'))).toHaveLength(1);
    for (const part of ['A Codex reviewer', 'other files on this machine', '.env', 'private', 'OpenAI']) expect(all[0]).toContain(part);
    expect(all[0]).not.toMatch(/sandbox|privatePaths/);
    expect(RT.notesOf(['claude'])).toEqual([]);
    // Led by another client, Claude is one more company that gets the code.
    expect(RT.notesOf(['claude'], { clientFor: CL.clientFor, runsAsAgent: () => false })).toEqual([expect.stringMatching(/^When Claude reviews, the code is sent to Anthropic\./)]);
    // A client with a note and no plain words here still shows its own.
    expect(RT.notesOf(['x'], { clientFor: () => ({ reviewNote: 'it reads all.' }) })).toEqual(['When x reviews, it reads all.']);
    expect(RT.rowLines(rows({ clientRoutes: { review: 'codex' } }).review, refusals(), host)).toEqual(['Review (review): Codex, its usual model. Code goes to OpenAI.']);
  });

  it('a choice shows its client, its model and the company that gets the code', () => {
    const now = rows({ clientRoutes: { review: 'codex', triage: { client: 'claude', model: 'haiku' } }, adversarialReview: { agents: ['claude', 'codex'] }, models: { byClass: { U: 'opus' } } });
    expect(now.review).toMatchObject({ who: 'Codex', set: { client: 'codex', model: null }, goesTo: 'OpenAI' });
    expect(now.plan).toMatchObject({ who: 'Claude', model: 'haiku' });
    expect(now.adversarial).toMatchObject({ who: 'Claude and Codex', goesTo: 'Anthropic and OpenAI' });
    expect(now.investigate).toMatchObject({ who: 'Claude', model: 'opus' });
    // The security review follows Review until it has a choice of its own, and says so.
    expect(now.security).toMatchObject({ who: 'Codex', set: null, standard: 'Same as Review (Codex)' });
  });

  it('build with a different model per task type names each type in words', () => {
    const { build } = rows({ models: { byClass: { K: 'sonnet', D: 'opus' } } });
    expect(build).toMatchObject({ model: null, mixed: 'Small task: sonnet, Normal task: opus, Critical task: its usual model' });
    expect(RT.rowLines(build, refusals(), host)[0]).toBe('Build (build): Claude (Small task: sonnet, Normal task: opus, Critical task: its usual model). Code goes to Anthropic.');
  });

  it('a wrong name in the file is said, and the leader does the work', () => {
    expect(rows({ clientRoutes: { review: 'codexx' } }).review).toMatchObject({ who: 'Claude', problem: expect.stringContaining('unknown client "codexx"') });
  });

  it('a hand-written role without a row is listed', () => {
    expect(RT.othersOf({ cfg: cfgOf({ clientRoutes: { review: 'codex', 'reviewer-docs': 'codex' } }) })).toEqual([{ role: 'reviewer-docs', who: 'Codex', model: null }]);
  });
});

describe('a change', () => {
  it('writes the map of ROUTE-HELPERS-1, which the start of a reviewer reads', () => {
    const own = change({ baseBranch: 'main' }, 'security', 'codex', 'gpt-5');
    expect(own).toEqual({ baseBranch: 'main', clientRoutes: { 'reviewer-security': { client: 'codex', model: 'gpt-5' } } });
    expect(CR.routeFor('reviewer-security', { cfg: own })).toEqual({ client: 'codex', model: 'gpt-5', problem: null });
    for (const client of ['codex', 'antigravity']) expect(change({}, 'review', client)).toEqual({ clientRoutes: { review: client } });
    expect(change({}, 'adversarial', 'antigravity')).toEqual({ adversarialReview: { agents: ['antigravity'] } });
    expect(change({}, 'plan', 'claude', 'haiku')).toEqual({ clientRoutes: { triage: { client: 'claude', model: 'haiku' } } });
    expect(change({}, 'adversarial', 'claude,codex')).toEqual({ adversarialReview: { agents: ['claude', 'codex'] } });
    expect(change({}, 'investigate', 'claude', 'opus')).toEqual({ models: { byClass: { U: 'opus' } } });
    expect(change({}, 'build', 'claude', 'opus')).toEqual({ models: { byClass: { K: 'opus', D: 'opus', 'D+': 'opus' } } });
  });

  it('standard takes one choice away and keeps the others, also an effort beside a model', () => {
    expect(change({ clientRoutes: { review: 'codex', triage: 'codex' } }, 'review', 'standard')).toEqual({ clientRoutes: { triage: 'codex' } });
    expect(change({ models: { byClass: { U: { model: 'opus', effort: 'high' } } } }, 'investigate', 'standard')).toEqual({ models: { byClass: { U: { effort: 'high' } } } });
  });

  it('acceptance 1: a choice for adversarial takes clientRoutes.adversarial away, so the review uses the choice; standard removes both', () => {
    const own = { clientRoutes: { adversarial: { client: 'codex', model: 'gpt-5' }, review: 'codex' }, adversarialReview: { enabled: true, agents: ['codex'] } };
    const used = (file: object) => AR.settingsOf(QC.merge(QC.STANDARD, file));
    expect(used(own)).toMatchObject({ agents: ['codex'], model: 'gpt-5' }); // the route comes before the list
    const chosen = change(own, 'adversarial', 'claude');
    expect(used(chosen)).toMatchObject({ agents: ['claude'], model: null });
    expect(chosen).toEqual({ clientRoutes: { review: 'codex' }, adversarialReview: { enabled: true, agents: ['claude'] } });
    expect(used(change(own, 'adversarial', 'claude,codex')).agents).toEqual(['claude', 'codex']);
    const back = change(own, 'adversarial', 'standard');
    expect(back).toEqual({ clientRoutes: { review: 'codex' }, adversarialReview: { enabled: true } });
    expect(used(back)).toMatchObject({ agents: [], chosen: false });
    // Alone in the map, and with a wrong name (then nothing is sent): the same.
    expect(change({ clientRoutes: { adversarial: 'codexx' } }, 'adversarial', 'claude')).toEqual({ adversarialReview: { agents: ['claude'] } });
    expect(change({ clientRoutes: { adversarial: 'codex' } }, 'adversarial', 'standard')).toEqual({});
    // A choice for another row, and one that is refused, leave it.
    expect(change(own, 'review', 'standard').clientRoutes).toEqual({ adversarial: { client: 'codex', model: 'gpt-5' } });
    expect(change(own, 'adversarial', 'claude,codex', 'opus')).toMatch(/^two agents take no model or effort/);
    // With a model or an effort the choice is the route, and the list goes: there is one choice in one place.
    const withModel = change(own, 'adversarial', 'claude', 'opus');
    expect(withModel).toEqual({ clientRoutes: { adversarial: { client: 'claude', model: 'opus' }, review: 'codex' }, adversarialReview: { enabled: true } });
    expect(used(withModel)).toMatchObject({ agents: ['claude'], model: 'opus', effort: null });
  });

  it('reset sets every row back, also a role without a row, and leaves the other settings', () => {
    const own = { baseBranch: 'main', clientRoutes: { review: 'codex', 'reviewer-docs': 'codex' }, adversarialReview: { enabled: true, agents: ['codex'] }, models: { byClass: { K: 'opus' }, effortByClass: { K: 'high' } } };
    expect(JSON.parse(RT.resetText(JSON.stringify(own)))).toEqual({ baseBranch: 'main', adversarialReview: { enabled: true }, models: { effortByClass: { K: 'high' } } });
  });

  it('acceptance 3: a client that is not installed or signed in is refused with the reason', () => {
    const looks = (why: string) => ({ ...READY, codex: { why } });
    expect(change({}, 'review', 'codex', null, looks('it is not signed in'))).toBe('Codex cannot be chosen for Review: it is not signed in');
    expect(change({}, 'adversarial', 'codex', null, looks('it is not installed'))).toBe('Codex cannot be chosen for External review: it is not installed');
  });

  it('refuses what cannot work, each with its reason', () => {
    expect(change({}, 'findings', 'claude,codex')).toMatch(/one client/);
    expect(change({}, 'review', 'gemini')).toMatch(/unknown client "gemini"/);
    expect(change({}, 'reviews', 'codex')).toMatch(/unknown kind of work/);
    expect(change({}, 'review', 'claude', 'gpt-5')).toMatch(/does not take the model/);
    expect(change({}, 'review', 'codex', 'a b')).toMatch(/no spaces/);
    expect(change({}, 'adversarial', 'claude', 'gpt-5')).toMatch(/does not take the model/);
    expect(change({}, 'adversarial', 'codex,codex')).toMatch(/one or two different/);
    expect(change({}, 'review', 'claude,codex')).toMatch(/one client/);
  });

  it('a row whose client cannot run now says who does it meanwhile', () => {
    const { review, adversarial } = rows({ clientRoutes: { review: 'codex' }, adversarialReview: { agents: ['codex'] } });
    const looks = { ...READY, codex: { why: 'it is not signed in', out: true } };
    const no = refusals(looks);
    const out = RT.outOf(looks);
    expect(out).toEqual(['codex']);
    expect(RT.waitingWhy(review, no, host, out)).toBe('Codex cannot do this now: it is not signed in. Claude does it until then.');
    expect(RT.waitingWhy(adversarial, no, host, out)).toBe('Codex cannot do this now: it is not signed in.');
    expect(RT.waitingWhy(review, refusals(), host, [])).toBeNull();
    // The code goes where the work is done now, not where the setting points.
    expect(RT.rowLines(review, no, host, out)[0]).toBe('Review (review): Codex, its usual model. Code goes to Anthropic: Claude does it now.');
    expect(RT.rowLines(adversarial, no, host, out)[0]).toBe('External review (adversarial): Codex, its usual model. Code goes to no company: nobody does it now.');
    const two = rows({ adversarialReview: { agents: ['claude', 'codex'] } }).adversarial;
    expect(RT.rowLines(two, no, host, out)[0]).toContain('Code goes to Anthropic: Claude does it now.');
  });

  it('M1: a client that is refused but may still run keeps its own company, and the line does not say that another one does it', () => {
    // The runner starts a client the file names: it asks for the program, not for reviewReady.
    const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
    const clients = { ...CL, clientFor: (id: string) => (id === 'antigravity' ? { helper: CL.clientFor(id).helper, reviewReady: () => ({ ok: false, reason: 'it is not ready here' }) } : CL.clientFor(id)) };
    const { review } = rows({ clientRoutes: { review: 'antigravity' } });
    const [first, wait] = RT.rowLines(review, RT.refusalsOf(READY, { host, clients }), host, RT.outOf(READY));
    expect(first).toBe('Review (review): Antigravity, its usual model. Code goes to Google.');
    expect(wait).toMatch(/^ {2}Antigravity cannot be chosen now: it is not ready here.* It is still set, so the code can still go to Google\.$/);
    // Not installed: the runner cannot start it, whatever the reason in the list says.
    const gone = { ...READY, antigravity: { why: 'it is not installed', out: true } };
    expect(RT.rowLines(review, RT.refusalsOf(gone, { host, clients }), host, RT.outOf(gone))[0]).toContain('Code goes to Anthropic: Claude does it now.');
    // A restart is needed, or it could not be seen: the client that runs the queue may still find it.
    const unsure = { ...READY, codex: { why: 'Ravenseat could not see if it is installed', out: false } };
    const codex = rows({ clientRoutes: { review: 'codex' } }).review;
    expect(RT.rowLines(codex, refusals(unsure), host, RT.outOf(unsure)).join('\n')).toMatch(/Code goes to OpenAI\.\n.*still go to OpenAI\.$/);
  });

  it('names the client that runs the queue and never says leader', () => {
    const all = [...RT.rowsOf({ cfg: cfgOf(), host }).flatMap((r: any) => [r.standard, r.what, ...RT.rowLines(r, refusals(), host)]), change({}, 'findings', 'codex')];
    expect(all.join('\n')).not.toMatch(/\blead/i);
    expect(change({}, 'findings', 'codex')).toEqual({ clientRoutes: { findings: 'codex' } });
  });
});

describe('the effort of a choice', () => {
  const withEffort = (own: object, kind: string, client: string, model: string | null, effort: string) => change(own, kind, client, model, READY, effort);

  it('is stored beside the client, with or without a model, and the row says it', () => {
    expect(withEffort({}, 'review', 'codex', null, 'Low')).toEqual({ clientRoutes: { review: { client: 'codex', effort: 'low' } } });
    const own = withEffort({}, 'review', 'codex', 'gpt-5', 'low');
    expect(own).toEqual({ clientRoutes: { review: { client: 'codex', model: 'gpt-5', effort: 'low' } } });
    expect(RT.rowLines(rows(own).review, refusals(), host)).toEqual(['Review (review): Codex, model gpt-5, effort low. Code goes to OpenAI.']);
    expect(change(own, 'review', 'codex')).toEqual({ clientRoutes: { review: 'codex' } }); // a new choice replaces the whole old one
    const agy = rows(withEffort({}, 'build', 'antigravity', null, 'low')).build;
    expect(RT.rowLines(agy, refusals(), host)).toEqual(['Build (build): Antigravity, its usual model, effort low. Code goes to Google.', '  Not checked which effort levels Antigravity takes.']);
  });

  it('for the tasks of the client that leads it stands in the choice, and the models of the task types stay unless they are named', () => {
    const mixed = { models: { byClass: { K: 'sonnet', D: 'opus' } } };
    const own = withEffort(mixed, 'build', 'claude', null, 'high');
    expect(own).toEqual({ ...mixed, clientRoutes: { build: { client: 'claude', effort: 'high' } } });
    expect(rows(own).build).toMatchObject({ who: 'Claude', effort: 'high', set: { client: 'claude' }, mixed: expect.stringContaining('Small task: sonnet') });
    expect(withEffort(mixed, 'build', 'claude', 'haiku', 'high')).toEqual({ models: { byClass: { K: 'haiku', D: 'haiku', 'D+': 'haiku' } }, clientRoutes: { build: { client: 'claude', effort: 'high' } } });
    expect(withEffort(own, 'build', 'claude', 'standard', 'high')).toEqual({ clientRoutes: { build: { client: 'claude', effort: 'high' } } });
    // Without the effort again: only the choice goes.
    expect(change(own, 'build', 'claude')).toEqual(mixed);
  });

  it('a level nobody knows, one for `standard` and one for a row that has none to choose are refused', () => {
    expect(withEffort({}, 'review', 'codex', null, 'huge')).toBe('effort must be one of low, medium, high, max');
    expect(withEffort({}, 'review', 'standard', null, 'low')).toBe('standard takes no effort');
    expect(withEffort({}, 'issues', 'claude', null, 'low')).toMatch(/^the effort of .* cannot be chosen$/);
    expect(withEffort({}, 'adversarial', 'claude,codex', null, 'low')).toMatch(/^two agents take no model or effort/);
    expect(withEffort({}, 'adversarial', 'codex', null, 'low')).toEqual({ clientRoutes: { adversarial: { client: 'codex', effort: 'low' } } });
  });

  it('one in the file that is not used is said on its row: a wrong level, and one for a row that has none', () => {
    const { review, issues } = rows({ clientRoutes: { review: { client: 'codex', effort: 'huge' }, issues: { client: 'claude', effort: 'low' } } });
    expect(RT.rowLines(review, refusals(), host)).toEqual(['Review (review): Codex, its usual model. Code goes to OpenAI.', '  The effort chosen for Codex is wrong, so it uses its usual one: clientRoutes.review: effort must be one of low, medium, high, max.']);
    expect(issues).toMatchObject({ effort: null, efforts: [], effortNote: 'Always medium.', effortWarn: 'The effort in the setting is not used here.' });
  });

  it('the words of the command: --effort anywhere after `route`, once, with a level', async () => {
    // @ts-expect-error: a plain .mjs module without types
    const { routeWords } = await import('../../../../plugin/scripts/orchestrator/cli/route.mjs');
    expect(routeWords(['review', 'codex', 'gpt-5'])).toEqual({ words: ['review', 'codex', 'gpt-5'], effort: null, wrong: false });
    expect(routeWords(['review', 'codex', '--effort', 'low'])).toEqual({ words: ['review', 'codex'], effort: 'low', wrong: false });
    for (const bad of [['review', 'codex', '--effort'], ['review', 'codex', '--effort', '--by'], ['review', '--effort', 'low', 'codex', '--effort', 'high']]) expect(routeWords(bad).wrong, bad.join(' ')).toBe(true);
  });
});

// ROUTE-BUILD-CLIENT-1: the client that builds, for tasks that name none.
describe('Build and Investigate on another client', () => {
  it('acceptance 3: the command shows, sets and takes back the choice, with the company named', () => {
    const own = change({ baseBranch: 'main', models: { byClass: { D: 'opus' } } }, 'build', 'codex');
    expect(own).toEqual({ baseBranch: 'main', models: { byClass: { D: 'opus' } }, clientRoutes: { build: 'codex' } });
    const { build, investigate } = rows(own);
    expect(RT.rowLines(build, refusals(), host)).toEqual(['Build (build): Codex, its usual model. Code goes to OpenAI.']);
    expect(investigate).toMatchObject({ who: 'Claude', set: null });
    expect(change({}, 'investigate', 'codex', 'gpt-5')).toEqual({ clientRoutes: { investigate: { client: 'codex', model: 'gpt-5' } } });
    expect(rows({ clientRoutes: { investigate: { client: 'codex', model: 'gpt-5' } } }).investigate).toMatchObject({ who: 'Codex', model: 'gpt-5', goesTo: 'OpenAI', models: [] });
    // Back: `standard`, or the client that leads. Only the choice goes; the models it stood in front of stay, until they are set back too.
    const before = { baseBranch: 'main', models: { byClass: { D: 'opus' } } };
    for (const back of ['standard', 'claude']) {
      expect(change(own, 'build', back)).toEqual(before);
      expect(change(before, 'build', back)).toEqual({ baseBranch: 'main' });
    }
    expect(change(own, 'build', 'claude', 'haiku')).toEqual({ baseBranch: 'main', models: { byClass: { K: 'haiku', D: 'haiku', 'D+': 'haiku' } } });
    expect(RT.othersOf({ cfg: cfgOf({ clientRoutes: { build: 'codex', investigate: 'codex' } }) })).toEqual([]);
  });

  it('says once before a choice, and after it, that the client runs by itself with full access; the client that leads gets no such line', () => {
    const runs = 'A client chosen for Build, Investigate or Spare runs by itself, with full access to this machine.';
    expect(RT.notesOf().at(-1)).toBe(runs);
    const after = (kind: string, client: string) => RT.rowNotes(rows({ clientRoutes: { [kind]: client } })[kind], host);
    for (const kind of ['build', 'investigate']) {
      expect(after(kind, 'codex')).toEqual([runs]);
      expect(after(kind, 'antigravity')).toEqual([runs]);
      expect(RT.rowNotes(rows()[kind], host)).toEqual([]);
    }
    expect(after('review', 'codex')).toEqual(RT.notesOf(['codex']));
    expect(RT.rowNotes(rows().findings, host)).toEqual([]);
  });

  it('ROUTE-NOTE-1: that one client is enough is a line of its own, never a part of a row or of the other notes', () => {
    expect(RT.ONE_CLIENT).toBe('One client is enough. Mix them any way you like.');
    const all = Object.values(rows()) as any[];
    const texts = [...RT.notesOf(), ...all.flatMap((r) => [...RT.rowLines(r, refusals(), host), ...RT.rowNotes(r, host)])];
    expect(texts.filter((l: string) => l.includes('One client is enough'))).toEqual([]);
  });

  it('refuses a model that is another client\'s alone, since it would never be sent', () => {
    for (const kind of ['build', 'investigate', 'review']) expect(change({}, kind, 'codex', 'opus'), kind).toBe('Codex does not take the model "opus": it belongs to another client');
    expect(change({}, 'build', 'codex', 'claude-sonnet-5')).toMatch(/belongs to another client/);
    expect(change({}, 'build', 'codex', 'gpt-5')).toEqual({ clientRoutes: { build: { client: 'codex', model: 'gpt-5' } } });
  });

  it('refuses what the other rows refuse, and a client that only writes reports cannot build', () => {
    const out = { ...READY, codex: { why: 'it is not signed in', out: true } };
    expect(change({}, 'build', 'codex', null, out)).toBe('Codex cannot be chosen for Build: it is not signed in');
    expect(RT.rowLines(rows({ clientRoutes: { build: 'codex' } }).build, refusals(out), host, RT.outOf(out))).toEqual([
      'Build (build): Codex, its usual model. Code goes to Anthropic: Claude does it now.',
      '  Codex cannot do this now: it is not signed in. Claude does it until then.',
    ]);
    const clients = { ...(require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any), canDeliver: (_id: string, what: string) => what === 'report' };
    const no = RT.refusalsOf(READY, { host, clients });
    expect(no.build.codex).toBe('Codex only writes reports here, so it cannot build');
    expect(no.investigate.codex).toBeUndefined();
  });

  it('a wrong choice in the file: the row says what is wrong, and Claude does it', () => {
    const { build } = rows({ clientRoutes: { build: 'codexx' } });
    expect(build).toMatchObject({ who: 'Claude', goesTo: 'Anthropic' });
    expect(RT.rowLines(build, refusals(), host)[1]).toMatch(/^ {2}The setting is wrong, so Claude does it: clientRoutes\.build names the unknown client "codexx"/);
  });

  it('acceptance 5: no Claude model name goes to another client; the choice\'s own model comes before the task class\'s', () => {
    const model = (task: object, own: object) => RT.modelFor(task, { cfg: cfgOf(own), hostId: host }).model;
    const classes = { byClass: { K: 'opus', D: 'claude-sonnet-5', U: 'gpt-5' } };
    const to = (build: unknown) => ({ clientRoutes: { build, investigate: build }, models: classes });
    for (const client of ['codex', 'antigravity']) {
      for (const task of [{ class: 'K' }, { class: 'D' }, { class: 'K', model: 'haiku' }, { class: 'D', client, model: 'opus' }]) expect(model(task, to(client)), `${client} ${JSON.stringify(task)}`).toBeNull();
      expect(model({ class: 'K' }, to({ client, model: 'opus' }))).toBeNull(); // written by hand
    }
    expect(model({ class: 'U' }, to('codex'))).toBe('gpt-5');
    expect(model({ class: 'U' }, to('antigravity'))).toBeNull(); // not in the list it has
    expect(model({ class: 'U' }, to({ client: 'codex', model: 'gpt-6' }))).toBe('gpt-6');
    expect(model({ class: 'U', model: 'gpt-7' }, to({ client: 'codex', model: 'gpt-6' }))).toBe('gpt-7');
    // The client that leads gets what it always did.
    expect(model({ class: 'K' }, { models: classes })).toBe('opus');
    expect(model({ class: 'U' }, { models: classes })).toBe('gpt-5');
  });

  it('acceptance 4: only the chosen client is asked, only for a task that follows the choice, and one that cannot run says why', async () => {
    const cfg = cfgOf({ clientRoutes: { build: 'codex' } });
    const chosen = (task: object, c = cfg) => RT.chosenFor([task], { cfg: c, host });
    expect(chosen({ id: 'A', class: 'D', status: 'waiting' })).toEqual(['codex']);
    for (const task of [{ class: 'U', status: 'waiting' }, { class: 'D', status: 'waiting', client: 'codex' }, { class: 'D', status: 'running' }]) expect(chosen(task)).toEqual([]);
    expect(chosen({ class: 'D' }, cfgOf())).toEqual([]);
    expect(chosen({ class: 'D' }, { ...cfg, clients: { codex: { launch: ['my-launcher'] } } })).toEqual([]); // it may run somewhere else

    const asked: string[] = [];
    const deps = { host, find: () => ({ command: 'codex', pre: [] }), states: async () => ({ codex: { state: 'installed' } }), signedIn: async (id: string) => (asked.push(id), false) };
    expect(await RT.awayNow(['codex'], deps)).toEqual({ codex: 'it is not signed in' });
    expect(asked).toEqual(['codex']);
    expect(await RT.awayNow(['codex'], { ...deps, signedIn: async () => true })).toEqual({});
    expect(await RT.awayNow(['codex'], { ...deps, states: async () => ({}), find: () => null })).toEqual({ codex: 'it is not installed' });
    expect(await RT.awayNow(['codex'], { ...deps, signedIn: async () => null, find: () => null })).toEqual({ codex: 'its program was not found' });
    expect(await RT.awayNow([], { states: () => { throw new Error('nothing to ask'); } })).toEqual({});

    expect(RT.standInLine('T1', { problem: 'it is not signed in', away: 'codex' }, host)).toBe('T1: Codex cannot do this now: it is not signed in. Claude does it.');
    expect(RT.standInLine('T1', { problem: 'x is wrong', away: null }, host)).toBe('T1: the choice on the Routing tab is wrong, so Claude does it: x is wrong.');
    expect(RT.standInLine('T1', { problem: null, away: null }, host)).toBeNull();
  });
});

// SPARE-CLIENT-1: the client that takes new tasks when the one that would take them is almost out of quota.
describe('the spare', () => {
  const NOW = Date.parse('2026-12-27T17:00:00Z');
  const quota = (used: number, minutes = 300) => ({ state: used >= 90 ? 'low' : 'ok', measured: NOW, windows: [{ minutes, used, resetsAt: NOW + 100 * 60_000 }] });
  const UNKNOWN = { state: 'unknown', measured: null, windows: [] };
  const T = (id: string, more: object = {}) => ({ id, class: 'D', status: 'waiting', ...more });

  /** What a start sees with these settings and quotas: the choice per task, the line, and which clients' quota was asked for. */
  async function look(clientRoutes: object, quotas: Record<string, any>, { tasks = [T('A')], ...deps }: any = {}) {
    const asked: string[] = [];
    const cfg = cfgOf({ clientRoutes });
    const quotaOf = async (id: string) => {
      asked.push(id);
      if (quotas[id] instanceof Error) throw quotas[id];
      return quotas[id] ?? UNKNOWN;
    };
    const ready = { find: () => ({ command: 'codex', pre: [] }), states: async () => ({ codex: { state: 'installed' }, antigravity: { state: 'installed' } }), signedIn: async () => true };
    const { away, spare } = await RT.startLook(tasks, { cfg, host, quotaOf, now: NOW, tz: 'UTC', ...ready, ...deps });
    const choices = tasks.map((task: object) => TF.clientChoice(task, { cfg, hostId: host, out: away, clients: deps.clients }));
    return { away, spare, asked, clients: choices.map((c: any) => c.client), line: RT.spareLine(spare, choices, host), pastCap: choices.map((c: any) => RT.pastLeaderCap(c, spare, host)) };
  }

  it('acceptance 1: the leading client is low and the spare is ready: new tasks go there, in one line', async () => {
    const r = await look({ spare: 'codex' }, { claude: quota(93), codex: quota(20) }, { tasks: [T('A'), T('B', { class: 'U' }), T('C'), T('MINE', { client: 'claude' })] });
    expect(r.clients).toEqual(['codex', 'codex', 'codex', 'claude']);
    expect(r.line).toBe('Claude has used 93 % of its 5-hour window (resets sunday 27.12 at 18.40): 3 new tasks go to Codex, your spare.');
    const one = await look({ spare: 'codex' }, { claude: quota(95, 10_080), codex: quota(20) });
    expect(one.line).toBe('Claude has used 95 % of its week (resets sunday 27.12 at 18.40): 1 new task goes to Codex, your spare.');
  });

  it('acceptance 2: without a spare no quota is asked for and nothing is in the way', async () => {
    expect(await look({}, { claude: quota(99) })).toEqual({ away: {}, spare: null, asked: [], clients: [null], line: null, pastCap: [false] });
    expect(await look({ build: 'codex', review: 'claude' }, { codex: quota(99) })).toEqual({ away: {}, spare: null, asked: [], clients: ['codex'], line: null, pastCap: [false] });
  });

  it('acceptance 3: a build choice that is low goes to the spare, and the line names both and the percentage', async () => {
    const r = await look({ build: 'codex', spare: 'claude' }, { codex: quota(91.5), claude: quota(10) });
    expect(r.clients).toEqual(['claude']);
    expect(r.line).toMatch(/^Codex has used 91\.5 % of its 5-hour window .*: 1 new task goes to Claude, your spare\.$/);
    // Two that are low, one line.
    const two = await look({ build: 'codex', spare: 'antigravity' }, { codex: quota(91), claude: quota(97) }, { tasks: [T('A'), T('B', { class: 'U' })] });
    expect(two.clients).toEqual(['antigravity', 'antigravity']);
    expect(two.line).toMatch(/^Codex has used 91 % .* and Claude has used 97 % .*: 2 new tasks go to Antigravity, your spare\. How much/);
  });

  it('acceptance 5: both low: the task starts as before, and one line says so', async () => {
    const r = await look({ spare: 'codex' }, { claude: quota(93), codex: quota(95) }, { tasks: [T('A'), T('B')] });
    expect(r.clients).toEqual([null, null]);
    expect(r.line).toBe('Claude is low (93 %) and so is your spare Codex (95 %): new tasks start with Claude as before.');
  });

  it('a spare that is not installed or not signed in, or a wrong name, changes nothing, and the line says why', async () => {
    const low = { claude: quota(93) };
    const gone = await look({ spare: 'codex' }, low, { states: async () => ({}), find: () => null });
    expect(gone.clients).toEqual([null]);
    expect(gone.line).toBe('Claude is low (93 %), and your spare Codex cannot take new tasks: it is not installed. New tasks start with Claude as before.');
    expect((await look({ spare: 'codex' }, low, { signedIn: async () => false })).line).toContain('it is not signed in. New tasks start with Claude as before.');
    const wrong = await look({ spare: 'codexx' }, low);
    expect(wrong.clients).toEqual([null]);
    expect(wrong.line).toContain('clientRoutes.spare names the unknown client "codexx"');
  });

  it('a spare whose quota cannot be read is used, and the line says that', async () => {
    for (const unread of [UNKNOWN, new Error('no file')]) {
      const r = await look({ spare: 'codex' }, { claude: quota(93), codex: unread });
      expect(r.clients).toEqual(['codex']);
      expect(r.line).toMatch(/your spare\. How much quota Codex has left cannot be read\.$/);
    }
  });

  it('unknown is never low, a failed reading stops nothing, and a spare that is the same client is ignored', async () => {
    for (const reading of [UNKNOWN, quota(89), new Error('broken')]) expect(await look({ spare: 'codex' }, { claude: reading })).toMatchObject({ away: {}, clients: [null], line: null, asked: ['claude'] });
    expect(await look({ build: 'codex', spare: 'codex' }, { codex: quota(99) })).toMatchObject({ away: {}, clients: ['codex'], line: null, asked: [] });
    expect(await look({ spare: 'claude' }, { claude: quota(99) })).toMatchObject({ clients: [null], line: null });
    // Nothing that can move: nothing is asked.
    expect((await look({ spare: 'codex' }, { claude: quota(99) }, { tasks: [T('A', { client: 'claude' }), T('B', { status: 'running' })] })).asked).toEqual([]);
  });

  it('a chosen client that is away and a leader that is low: the line about the choice names the one that does it', () => {
    expect(RT.standInLine('T1', { client: 'antigravity', problem: 'it is not signed in', away: 'codex' }, host)).toBe('T1: Codex cannot do this now: it is not signed in. Antigravity does it.');
  });

  it('acceptance 6: the cap of the leading client counts only its own tasks; the limit for all counts every task', () => {
    const ids = ['a', 'S1', 'b', 'S2'];
    const o = { onSpare: (x: string) => x.startsWith('S') };
    expect(RT.withinCaps(ids, { ...o, max: Infinity, leaderMax: 0 })).toEqual(['S1', 'S2']);
    expect(RT.withinCaps(ids, { ...o, max: Infinity, leaderMax: 1 })).toEqual(['a', 'S1', 'S2']);
    expect(RT.withinCaps(ids, { ...o, max: 1, leaderMax: 0 })).toEqual(['S1']);
    expect(RT.withinCaps(ids, { ...o, max: 3, leaderMax: Infinity })).toEqual(['a', 'S1', 'b']);
    expect(RT.withinCaps(ids, { ...o, max: 0, leaderMax: Infinity })).toEqual([]);
  });

  it('acceptance 6: a task that goes to the client that leads, as the spare of another, still counts in its own cap', async () => {
    const leads = await look({ build: 'codex', spare: 'claude' }, { codex: quota(95), claude: quota(10) });
    expect(leads).toMatchObject({ clients: ['claude'], pastCap: [false] });
    const other = await look({ spare: 'codex' }, { claude: quota(95), codex: quota(10) }, { tasks: [T('A'), T('MINE', { client: 'claude' })] });
    expect(other).toMatchObject({ clients: ['codex', 'claude'], pastCap: [true, false] });
  });

  it('a spare that can take only some of the tasks: the line also says how many stay, with whom and why', async () => {
    const clients = { ...(require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any), canDeliver: (_id: string, what: string) => what === 'report' };
    const quotas = { claude: quota(93), codex: quota(20) };
    const one = await look({ spare: 'codex' }, quotas, { clients, tasks: [T('A'), T('B', { class: 'U' })] });
    expect(one.clients).toEqual([null, 'codex']);
    expect(one.line).toBe('Claude has used 93 % of its 5-hour window (resets sunday 27.12 at 18.40): 1 new task goes to Codex, your spare. 1 stays with Claude: codex only writes reports here, so it cannot build.');
    const two = await look({ spare: 'codex' }, { ...quotas, codex: UNKNOWN }, { clients, tasks: [T('A'), T('B', { class: 'U' }), T('C')] });
    expect(two.line).toMatch(/your spare\. How much quota Codex has left cannot be read\. 2 stay with Claude: codex only writes/);
  });

  it('acceptance 7: the command sets the row and takes it away, and the row says which company gets the code', () => {
    const own = change({ baseBranch: 'main' }, 'spare', 'codex');
    expect(own).toEqual({ baseBranch: 'main', clientRoutes: { spare: 'codex' } });
    expect(RT.rowLines(rows(own).spare, refusals(), host)).toEqual(['Spare (spare): Codex, its usual model. Code goes to OpenAI.']);
    expect(RT.rowNotes(rows(own).spare, host)).toEqual([expect.stringMatching(/runs by itself, with full access/)]);
    expect(change(own, 'spare', 'standard')).toEqual({ baseBranch: 'main' });
    expect(rows().spare).toMatchObject({ clients: [], who: 'none', set: null, standard: 'None', goesTo: 'No other company', takesClient: true });
    expect(RT.rowLines(rows().spare, refusals(), host)).toEqual(['Spare (spare): none [standard]. New tasks stay where they are when a client is almost out of quota.']);
    expect(RT.rowNotes(rows().spare, host)).toEqual([]);
    // A choice for the reviews is no spare, and each client can be one.
    expect(rows({ clientRoutes: { review: 'codex' } }).spare.set).toBeNull();
    expect(change({}, 'spare', 'antigravity')).toEqual({ clientRoutes: { spare: 'antigravity' } });
    expect(change({}, 'spare', 'codex', null, { ...READY, codex: { why: 'it is not signed in' } })).toBe('Codex cannot be chosen for Spare: it is not signed in');
    expect(RT.othersOf({ cfg: cfgOf(own) })).toEqual([]);
  });
});

describe('can a client be used now', () => {
  const looks = (o: object) => RT.clientLooks({ host, find: () => ({ command: 'codex', pre: [] }), signedIn: async () => true, states: async () => ({ codex: { state: 'installed' }, antigravity: { state: 'installed' } }), ...o });

  it('not installed, not signed in and a look that failed each have their own reason; a program found outside PATH has none', async () => {
    expect((await looks({})).codex.why).toBeNull();
    expect((await looks({ states: async () => ({ codex: { state: 'missing' } }) })).codex.why).toBe('it is not installed');
    const elsewhere = { states: async () => ({ codex: { state: 'restart' } }) };
    expect((await looks(elsewhere)).codex).toMatchObject({ why: null, restart: false });
    expect((await looks({ ...elsewhere, signedIn: async () => false })).codex.why).toBe('it is not signed in');
    expect((await looks({ ...elsewhere, find: () => null })).codex).toMatchObject({ why: null, restart: true });
    expect((await looks({ signedIn: async () => false })).codex.why).toBe('it is not signed in');
    // Not known is no proof that it is signed out: the start of the helper says it then.
    expect((await looks({ signedIn: async () => null })).codex.why).toBeNull();
    const failed = await looks({ states: async () => { throw new Error('reg'); } });
    expect(failed.codex.why).toMatch(/could not see/);
    expect(failed.claude.why).toBeNull(); // it leads, so it runs
  });

  it('M1: only a missing or signed-out client is out; a restart, a failed look and a program that is found are not', async () => {
    const outWith = async (o: object) => RT.outOf(await looks(o)).includes('codex');
    const gone = { states: async () => ({ codex: { state: 'missing' } }) };
    expect(await outWith({ ...gone, find: () => null })).toBe(true);
    expect(await outWith({ signedIn: async () => false })).toBe(true);
    expect(await outWith(gone)).toBe(false); // the runner looks with `find`, and it would start this one
    expect(await outWith({ states: async () => ({ codex: { state: 'restart' } }), find: () => null })).toBe(false);
    expect(await outWith({ states: async () => { throw new Error('reg'); }, find: () => null })).toBe(false);
    expect(await outWith({ signedIn: async () => null })).toBe(false);
    expect(await outWith({})).toBe(false);
  });

  it('the client says itself if it is signed in; a key in the environment or another error is not "signed out"', async () => {
    const calls: any[] = [];
    const run = (e: any, out: string, err = '') => (cmd: string, args: string[], o: any, done: any) => {
      calls.push([cmd, args, o.windowsHide]);
      done(e, out, err);
    };
    const ask = (e: any, out: string, err = '', env = {}) => RT.askSignedIn('codex', { command: 'node', pre: ['codex.js'] }, { env, runFile: run(e, out, err) });
    expect(await ask(null, 'Logged in using ChatGPT')).toBe(true);
    expect(await ask({ code: 1 }, '', 'Not logged in')).toBe(false);
    expect(await ask({ code: 2 }, '', 'unknown command')).toBeNull();
    expect(calls[0]).toEqual(['node', ['codex.js', 'login', 'status'], true]);
    expect(await ask({ code: 1 }, '', 'Not logged in', { OPENAI_API_KEY: 'fake-key' })).toBeNull();
    expect(calls).toHaveLength(3);
  });
});
