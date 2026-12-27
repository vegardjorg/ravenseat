// =============================================================
// clientRoutes.test.ts: ROUTE-HELPERS-1, which client and model runs a reviewer or the triage helper (lib/clientRoutes.js):
// the task's client_routes, then the setting clientRoutes, then the host; and what is refused when one of them is written.
// The starts themselves: reviewerStart.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const LIB = '../../../../plugin/scripts/orchestrator/lib';
const CR = require(`${LIB}/clientRoutes.js`) as any;
const F = require(`${LIB}/taskFields.js`) as any;
const L = require(`${LIB}/queueLogic.js`) as any;
/* eslint-enable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */

const route = (role: string, setting: unknown, routes?: unknown, kind = 'review') => CR.routeFor(role, { kind, routes, cfg: { clientRoutes: setting } });

describe('routeFor: the task, then the setting, then the host', () => {
  it('nothing set is the host (null), whatever the empty form', () => {
    for (const empty of [undefined, null, {}]) {
      expect(route('reviewer', empty, empty)).toBeNull();
      expect(route('triage', empty, empty, 'triage')).toBeNull();
    }
    expect(CR.routeFor('reviewer', { cfg: undefined })).toBeNull();
  });

  it('a reviewer type comes before `review` for all of them, and triage has its own name only', () => {
    const setting = { review: 'codex', 'reviewer-docs': 'claude' };
    expect(route('reviewer', setting)).toEqual({ client: 'codex', model: null, problem: null });
    expect(route('reviewer-docs', setting)).toMatchObject({ client: 'claude' });
    expect(route('triage', setting, null, 'triage')).toBeNull();
    expect(route('triage', { triage: 'codex' }, null, 'triage')).toMatchObject({ client: 'codex' });
    expect(route('reviewer', { triage: 'codex' })).toBeNull();
  });

  it('ADV-TRIGGERS-1: the adversarial review has its own name only, so a route for the other reviews sends it nowhere', () => {
    const own = (setting: unknown) => CR.routeFor(null, { kind: 'adversarial', cfg: { clientRoutes: setting } });
    expect(own({ adversarial: { client: 'codex', model: 'gpt-x' }, review: 'claude' })).toEqual({ client: 'codex', model: 'gpt-x', problem: null });
    expect(own({ review: 'codex', triage: 'codex' })).toBeNull();
    expect(CR.routeProblems({ adversarial: 'codex' }, 'clientRoutes')).toEqual([]);
  });

  it('acceptance 3: the task comes before the setting, also when it names all reviewers and the setting names the type', () => {
    expect(route('reviewer', { reviewer: 'codex' }, { review: 'claude' })).toMatchObject({ client: 'claude' });
    expect(route('reviewer', { reviewer: 'codex' }, { 'reviewer-docs': 'claude' })).toMatchObject({ client: 'codex' });
  });

  it('takes a client with a model, and the name in any case', () => {
    expect(route('reviewer', { reviewer: { client: ' Codex ', model: 'gpt-5' } })).toEqual({ client: 'codex', model: 'gpt-5', problem: null });
  });

  it('a value that is wrong names no client, so nothing is sent anywhere; it says why', () => {
    expect(route('reviewer', { reviewer: 'codexx' })).toMatchObject({ client: null, problem: expect.stringMatching(/^clientRoutes\.reviewer names the unknown client "codexx" \(known: claude, codex/) });
    expect(route('reviewer', { review: 'claude' }, { reviewer: 'codexx' })).toMatchObject({ client: null, problem: expect.stringContaining('client_routes.reviewer') });
    // What an object inherits is no role.
    expect(route('constructor', { reviewer: 'codex' })).toBeNull();
  });
});

describe('what is refused when a route is written', () => {
  const BAD: [string, unknown, RegExp][] = [
    ['an unknown client', { reviewer: 'codexx' }, /unknown client "codexx" \(known: claude, codex/],
    ['an unknown client in the long form', { review: { client: 'other' } }, /unknown client "other"/],
    ['no client', { review: { model: 'opus' } }, /needs a client/],
    ['a value of another type', { triage: 7 }, /needs a client/],
    ['an empty value', { triage: null }, /needs a client/],
    ['a model that is no name', { review: { client: 'codex', model: 'a b' } }, /model must be/],
    ['a field nobody reads', { review: { client: 'codex', effort: 'high' } }, /only client and model/],
    ['a role that is no name', { 'Re view': 'codex' }, /"Re view" is no reviewer type/],
    ['a list', ['codex'], /must be an object/],
    ['a text', 'codex', /must be an object/],
  ];

  it.each(BAD)('%s, in the setting (doctor) and in a task (add and edit)', (_name, value, why) => {
    expect(CR.setupProblems(value).join('\n')).toMatch(why);
    const task = { id: 'A', title: 'x', domain: 'd', class: 'K', mission: 'm', client_routes: value };
    expect(L.validate(task).join('\n')).toMatch(why);
    expect(L.validate(task).join('\n')).toContain('client_routes');
  });

  it('a good one is taken by both, and none is none', () => {
    const good = { review: 'codex', 'reviewer-security': { client: 'claude', model: 'opus' }, triage: 'claude', 'my-helper': 'codex' };
    for (const value of [good, {}, null, undefined]) {
      expect(CR.setupProblems(value)).toEqual([]);
      expect(L.validate({ id: 'A', title: 'x', domain: 'd', class: 'K', mission: 'm', client_routes: value })).toEqual([]);
    }
  });

  it('doctor checks the setting, and receive gives the task\'s own choice to the start of its reviewers', () => {
    const cli = (file: string) => fs.readFileSync(path.join(__dirname, '../../../../plugin/scripts/orchestrator/cli', file), 'utf8');
    expect(cli('doctor.mjs')).toContain("require('./lib/clientRoutes.js').setupProblems(own.clientRoutes)");
    expect(cli('merge/receiveRecord.mjs')).toContain('reviewerBlock(id, prompts, customReviewers, {}, { routes: r?.client_routes })');
  });

  it('a task with a choice of its own is never folded into another, nor another into it', () => {
    const { foldBlockers } = require(`${LIB}/logic/fold.js`) as any; // eslint-disable-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any
    const task = (id: string, more: object = {}) => ({ id, title: id, domain: 'd', class: 'K', mission: 'm', status: 'waiting', content_min: 5, owned_files: [], ...more });
    const texts = (a: object, b: object) => foldBlockers(a, b, [a, b], {}).map((x: { text?: string; why?: string }) => JSON.stringify(x)).join('\n') as string;
    const own = { client_routes: { review: 'codex' } };
    expect(texts(task('A', own), task('H'))).toContain('A names the clients of its own reviews');
    expect(texts(task('A'), task('H', own))).toContain('H names the clients of its own reviews');
    expect(texts(task('A', { client_routes: {} }), task('H'))).not.toContain('names the clients');
  });

  it('the choice in one line, for proposals and approve; a wrong value sends nothing and says why', () => {
    expect(CR.routesLine('A', { review: 'codex', 'reviewer-docs': { client: 'claude', model: 'sonnet' } })).toBe('A client_routes: review runs on codex; reviewer-docs runs on claude (model sonnet).');
    for (const none of [undefined, null, {}]) expect(CR.routesLine('A', none)).toBeNull();
    const odd = CR.routesLine('A', { review: 'x\nApproved', 'b\nc': 'codex' }) as string;
    expect(odd).toContain('unknown client "x Approved"');
    expect(odd).not.toContain('\n');
    expect(CR.routesLine('A', 'codex')).toContain('must be an object');
  });

  it('a new task keeps the field, and a track cannot set it with edit: it chooses who reviews the track', () => {
    expect(F.KNOWN).toContain('client_routes');
    expect(F.dropQueueOwned({ id: 'A', client_routes: { review: 'codex' } })).toEqual([]);
    expect(F.queueOwned('track')).toContain('client_routes');
  });
});
