// =============================================================
// routeCommand.test.ts (ROUTE-BOARD-1): the rows of `ravenseat route` and the Routing tab, what a change makes of
// queue.config.json, and when a client cannot be chosen (lib/routeTable.js). No process is started.
// The command in a real process: __tests__/settingsCli.test.ts. The tab: boardPlugins.test.ts.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RT = require('../../../../plugin/scripts/orchestrator/lib/routeTable.js') as any;
const CR = require('../../../../plugin/scripts/orchestrator/lib/clientRoutes.js') as any;
const AR = require('../../../../plugin/scripts/orchestrator/lib/advReview.js') as any;
const QC = require('../../../../plugin/scripts/orchestrator/lib/queueConfig.js') as any;

const host = 'claude';
const base = { adversarialReview: { agents: ['claude'] }, clientRoutes: {}, models: {} };
const cfgOf = (own: any = {}) => ({ ...base, ...own });
const READY = { claude: { why: null }, codex: { why: null }, antigravity: { why: null } };
const refusals = (looks: object = READY) => RT.refusalsOf(looks, { host });
const rows = (own: object = {}) => Object.fromEntries(RT.rowsOf({ cfg: cfgOf(own), host }).map((r: any) => [r.kind, r]));
/** A change to the file `own`: the new file as an object, or the reason it is refused. */
const change = (own: any, kind: string, client: string, model: string | null = null, looks: object = READY) => {
  const r = RT.changeText(JSON.stringify(own, null, 2), { kind, client, model }, { cfg: cfgOf(own), host, refusals: refusals(looks) });
  return r.error ?? JSON.parse(r.text);
};

describe('the rows', () => {
  it('acceptance 1: one row per kind of work, with the client and model that does it now; the standard is the leader', () => {
    const all = RT.rowsOf({ cfg: cfgOf(), host });
    expect(all.map((r: any) => r.title)).toEqual(['Build', 'Investigate', 'Review', 'Security review', 'Plan check', 'Adversarial review', 'Check of findings']);
    for (const r of all) expect(r, r.kind).toMatchObject({ who: 'Claude', model: null, set: null, goesTo: 'Anthropic', problem: null });
    expect(rows().review.standard).toBe('Standard (Claude)');
    expect(rows().adversarial.standard).toBe('Standard (Claude)');
  });

  it('the note on what a Codex reviewer can read is there once, in plain words, before Codex is chosen', () => {
    const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js') as any;
    expect(CL.clientFor('codex').reviewNote).toMatch(/other files on this machine, \.env files and privatePaths/); // what the plain words must cover
    const all = RT.notesOf();
    expect(all).toHaveLength(1);
    for (const part of ['A Codex reviewer', 'other files on this machine', '.env', 'private', 'OpenAI']) expect(all[0]).toContain(part);
    expect(all[0]).not.toMatch(/sandbox|privatePaths/);
    expect(RT.notesOf(['claude'])).toEqual([]);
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
    expect(change({}, 'review', 'codex')).toEqual({ clientRoutes: { review: 'codex' } });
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
    expect(used(back).agents).toEqual(QC.STANDARD.adversarialReview.agents);
    // Alone in the map, and with a wrong name (then nothing is sent): the same.
    expect(change({ clientRoutes: { adversarial: 'codexx' } }, 'adversarial', 'claude')).toEqual({ adversarialReview: { agents: ['claude'] } });
    expect(change({ clientRoutes: { adversarial: 'codex' } }, 'adversarial', 'standard')).toEqual({});
    // A choice for another row, and one that is refused, leave it.
    expect(change(own, 'review', 'standard').clientRoutes).toEqual({ adversarial: { client: 'codex', model: 'gpt-5' } });
    expect(change(own, 'adversarial', 'claude', 'opus')).toMatch(/no setting for a model/);
  });

  it('reset sets every row back, also a role without a row, and leaves the other settings', () => {
    const own = { baseBranch: 'main', clientRoutes: { review: 'codex', 'reviewer-docs': 'codex' }, adversarialReview: { enabled: true, agents: ['codex'] }, models: { byClass: { K: 'opus' }, effortByClass: { K: 'high' } } };
    expect(JSON.parse(RT.resetText(JSON.stringify(own)))).toEqual({ baseBranch: 'main', adversarialReview: { enabled: true }, models: { effortByClass: { K: 'high' } } });
  });

  it('acceptance 3: a client that is not installed or signed in is refused with the reason', () => {
    const looks = (why: string) => ({ ...READY, codex: { why } });
    expect(change({}, 'review', 'codex', null, looks('it is not signed in'))).toBe('Codex cannot be chosen for Review: it is not signed in');
    expect(change({}, 'adversarial', 'codex', null, looks('it is not installed'))).toBe('Codex cannot be chosen for Adversarial review: it is not installed');
  });

  it('refuses what cannot work, each with its reason', () => {
    expect(change({}, 'build', 'codex')).toMatch(/give the task itself a client/);
    expect(change({}, 'investigate', 'codex')).toMatch(/give the task itself a client/);
    expect(change({}, 'findings', 'codex')).toMatch(/cannot be moved/);
    expect(change({}, 'review', 'antigravity')).toMatch(/not tried in a real session/);
    expect(change({}, 'review', 'gemini')).toMatch(/unknown client "gemini"/);
    expect(change({}, 'reviews', 'codex')).toMatch(/unknown kind of work/);
    expect(change({}, 'review', 'claude', 'gpt-5')).toMatch(/does not take the model/);
    expect(change({}, 'review', 'codex', 'a b')).toMatch(/no spaces/);
    expect(change({}, 'adversarial', 'codex', 'x')).toMatch(/no setting for a model/);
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
    expect(RT.rowLines(adversarial, no, host, out)[0]).toBe('Adversarial review (adversarial): Codex. Code goes to no company: nobody does it now.');
    const two = rows({ adversarialReview: { agents: ['claude', 'codex'] } }).adversarial;
    expect(RT.rowLines(two, no, host, out)[0]).toContain('Code goes to Anthropic: Claude does it now.');
  });

  it('M1: a client that is refused but may still run keeps its own company, and the line does not say that another one does it', () => {
    // The runner starts Antigravity when the file names it: it asks for the program, not for reviewReady.
    const { review } = rows({ clientRoutes: { review: 'antigravity' } });
    const [first, wait] = RT.rowLines(review, refusals(), host, RT.outOf(READY));
    expect(first).toBe('Review (review): Antigravity, its usual model. Code goes to Google.');
    expect(wait).toMatch(/^ {2}Antigravity cannot be chosen now: .*not tried in a real session.* It is still set, so the code can still go to Google\.$/);
    // Not installed: the runner cannot start it, whatever the reason in the list says.
    const gone = { ...READY, antigravity: { why: 'it is not installed', out: true } };
    expect(RT.rowLines(review, refusals(gone), host, RT.outOf(gone))[0]).toContain('Code goes to Anthropic: Claude does it now.');
    // A restart is needed, or it could not be seen: the client that runs the queue may still find it.
    const unsure = { ...READY, codex: { why: 'Ravenseat could not see if it is installed', out: false } };
    const codex = rows({ clientRoutes: { review: 'codex' } }).review;
    expect(RT.rowLines(codex, refusals(unsure), host, RT.outOf(unsure)).join('\n')).toMatch(/Code goes to OpenAI\.\n.*still go to OpenAI\.$/);
  });

  it('names the client that runs the queue and never says leader', () => {
    const all = [...RT.rowsOf({ cfg: cfgOf(), host }).flatMap((r: any) => [r.standard, r.what, ...RT.rowLines(r, refusals(), host)]), change({}, 'findings', 'codex')];
    expect(all.join('\n')).not.toMatch(/\blead/i);
    expect(change({}, 'findings', 'codex')).toContain('Claude runs the queue and checks the findings itself');
  });
});

describe('can a client be used now', () => {
  const looks = (o: object) => RT.clientLooks({ host, find: () => ({ command: 'codex', pre: [] }), signedIn: async () => true, states: async () => ({ codex: { state: 'installed' }, antigravity: { state: 'installed' } }), ...o });

  it('not installed, a restart, not signed in and a look that failed each have their own reason', async () => {
    expect((await looks({})).codex.why).toBeNull();
    expect((await looks({ states: async () => ({ codex: { state: 'missing' } }) })).codex.why).toBe('it is not installed');
    expect((await looks({ states: async () => ({ codex: { state: 'restart' } }) })).codex.why).toMatch(/restarted/);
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
