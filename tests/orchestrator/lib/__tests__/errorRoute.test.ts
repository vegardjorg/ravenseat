// =============================================================
// errorRoute.test.ts: the error categories that route a failure (lib/errorRoute.js).
//
// Locks: (1) a red gate, a red done command, a red CI run, a known flake and a reviewer finding of a code kind are
// code or ci and route to a new fix round; (2) a finding the reviewer marks architecture or security-design (the fix
// changes what a guard allows or denies) routes to the owner, at once (not only at the cap); an unknown or missing cause
// goes to a fix round like code (ERR-ROUTE-UNKNOWN-1), named unknown in the note; (3) decide() at the cap and
// plateauRoute() ask for an architecture or security-design cause, in mode 'ask' and at errorRoute.hardCap (default 8);
// (4) the task's own red checks and open findings are its causes; (5) a delivery with code-only findings gives the
// ready resume line. Pure: no process, no file.
// =============================================================
import { describe, expect, it } from 'vitest';

type Decision = { route: string; classes: string[]; reason: string; note: string | null };
/* eslint-disable @typescript-eslint/no-require-imports */
const ER = require('../../../../plugin/scripts/orchestrator/lib/errorRoute.js') as {
  DEFAULTS: { mode: string; hardCap: number };
  setup: (cfg?: object) => { mode: string; hardCap: number };
  classify: (f: unknown) => string;
  route: (cls: string) => string;
  causesOf: (o: object) => object[];
  ownerCalls: (o: object) => { key?: string; cls: string }[];
  decide: (causes: unknown[], x: { used: number; max: number; cfg?: object }) => Decision;
  resumeCauses: (o: object, x?: { from?: string[]; cause?: string | null }) => object[];
  plateauRoute: (causes: unknown[], x: { used: number; cfg?: object }) => Decision;
  deliveryRoute: (o: object, x?: object) => { route: string; classes: string[]; action: string | null } | null;
};
const DC = require('../../../../plugin/scripts/orchestrator/lib/doneCheck.js') as {
  fixCap: (o: object, queue: object, cfg?: object, x?: { causes?: unknown[] }) => Record<string, unknown>;
};
/* eslint-enable @typescript-eslint/no-require-imports */

describe('classify and route: each class both ways', () => {
  it('a red gate and a red done command are code; a red CI run and a known flake are ci; all go to a fix round', () => {
    expect(ER.classify({ source: 'gate' })).toBe('code');
    expect(ER.classify({ source: 'done_when' })).toBe('code');
    expect(ER.classify('gate')).toBe('code');
    expect(ER.classify({ source: 'ci' })).toBe('ci');
    expect(ER.classify({ source: 'flake' })).toBe('ci');
    expect(ER.route('code')).toBe('fix-round');
    expect(ER.route('ci')).toBe('fix-round');
  });

  it('a finding of a code kind is code, as an object and as a FINDING line', () => {
    for (const kind of ['correctness', 'test-weakening', 'contract-drift', 'config-env', 'concurrency-order', 'other', 'unchecked-error'])
      expect(ER.classify({ source: 'finding', class: kind, text: 'The handler drops the error.' })).toBe('code');
    expect(ER.classify('FINDING M1 M fix-round contract-drift @ src/a.js:12 | The handler drops the error; return it.')).toBe('code');
  });

  it('access-control and scope-drift are code when the fix restores the mission, security-design when it changes a guard', () => {
    expect(ER.classify({ source: 'finding', class: 'access-control', text: 'The check is missing; add it back as the mission says.' })).toBe('code');
    expect(ER.classify({ source: 'finding', class: 'scope-drift', text: 'Touches a file outside the mission; revert it.' })).toBe('code');
    expect(ER.classify({ source: 'finding', class: 'access-control', text: 'The fix changes what the guard allows: [security-design]' })).toBe(
      'security-design',
    );
    expect(ER.classify({ source: 'finding', class: 'scope-drift', text: 'This changes what the push guard denies.' })).toBe('security-design');
    expect(ER.classify('FINDING H1 H fix-round access-control @ a.js:3 | route: security-design, widens the allow list')).toBe('security-design');
    expect(ER.route('security-design')).toBe('owner');
  });

  it('an explicit architecture or design kind, or the tag on any kind, is architecture and goes to the owner', () => {
    expect(ER.classify({ source: 'finding', class: 'architecture', text: 'x' })).toBe('architecture');
    expect(ER.classify({ source: 'finding', class: 'design', text: 'x' })).toBe('architecture');
    expect(ER.classify({ source: 'finding', class: 'contract-drift', text: 'Moves a layer boundary [architecture]' })).toBe('architecture');
    expect(ER.route('architecture')).toBe('owner');
  });

  it('anything else is unknown and goes to a fix round; a name that is no class goes to the owner', () => {
    expect(ER.classify({ source: 'finding', class: 'made-up-kind', text: 'x' })).toBe('unknown');
    expect(ER.classify({ source: 'weather' })).toBe('unknown');
    expect(ER.classify('the build felt slow')).toBe('unknown');
    expect(ER.classify(null)).toBe('unknown');
    expect(ER.classify(42)).toBe('unknown');
    expect(ER.route('unknown')).toBe('fix-round');
    expect(ER.route('nonsense')).toBe('owner');
  });
});

describe('decide: at the cap code, ci and unknown go on, the rest asks, the hard ceiling holds', () => {
  const code = [{ source: 'gate' }, { source: 'finding', class: 'test-weakening', text: 'weaker assert' }];

  it('below the cap a round goes on for code, ci, an unknown cause and no known cause', () => {
    expect(ER.decide([], { used: 1, max: 3 })).toMatchObject({ route: 'fix-round', reason: 'below-cap' });
    expect(ER.decide([{ source: 'gate' }, { source: 'ci' }], { used: 0, max: 3 }).route).toBe('fix-round');
    expect(ER.decide([{ source: 'weather' }], { used: 1, max: 3 })).toMatchObject({ route: 'fix-round', reason: 'below-cap', classes: ['unknown'] });
    expect(ER.decide([{ source: 'gate' }, { source: 'finding', class: 'made-up-kind' }], { used: 0, max: 3 }).route).toBe('fix-round');
    // A cap above the hard limit does not lift the limit for an unknown cause.
    expect(ER.decide([{ source: 'weather' }], { used: 8, max: 12 })).toMatchObject({ route: 'owner', reason: 'hard-cap' });
    // With no recorded cause the task's own higher cap holds, as for code: nothing is named unknown below the cap.
    expect(ER.decide([], { used: 8, max: 12 })).toMatchObject({ route: 'fix-round', reason: 'below-cap', classes: [] });
    expect(ER.decide([], { used: 12, max: 12 })).toMatchObject({ route: 'owner', reason: 'hard-cap', classes: ['unknown'] });
  });

  it('a class only the project knows still asks when its sentence says the fix changes what a guard allows', () => {
    const own = (text: string) => ({ source: 'finding', class: 'tenant-isolation', text });
    expect(ER.classify(own('The fix changes what the guard allows.'))).toBe('security-design');
    expect(ER.classify('FINDING M1 M fix-round tenant-isolation @ a.js:3 | This changes what the push guard denies.')).toBe('security-design');
    // Any sentence about a guard and what it allows or denies, since such a class has no tag rule (cicd-RV133).
    for (const text of ['The push guard would now allow a force push.', 'Denies more than today in the write guard.', 'Two guards then allow the delete.',
      // A dot inside a word (a file name) ends no sentence (cicd-RV134).
      'The guard in lib/calls.js now allows a force push.', 'It denies less in .env and lib/calls.js than the write guard.'])
      expect(ER.classify(own(text)), text).toBe('security-design');
    // A known class keeps its own rule, so an ordinary guard bug is still code.
    expect(ER.classify({ source: 'finding', class: 'access-control', text: 'The push guard allows a branch name with a space.' })).toBe('code');
    for (const text of ['A query misses the tenant filter.', 'The guard has no test.', 'See the guard in lib/calls.js. The list allows two rows.', 'The list allows two rows.']) expect(ER.classify(own(text)), text).toBe('unknown');
    expect(ER.decide([own('The fix changes what the guard allows.')], { used: 0, max: 3 }).route).toBe('owner');
  });

  it('unknown together with an architecture cause asks, below and at the cap', () => {
    const mixed = [{ source: 'weather' }, { source: 'finding', class: 'architecture', text: 'x' }];
    for (const used of [0, 3])
      expect(ER.decide(mixed, { used, max: 3 })).toMatchObject({ route: 'owner', reason: 'owner-call', classes: ['architecture', 'unknown'] });
    expect(ER.plateauRoute(mixed, { used: 1 }).route).toBe('owner');
  });

  it('a security-design or architecture finding asks even below the cap; never a round by itself', () => {
    const d = ER.decide([{ source: 'finding', class: 'access-control', text: '[security-design]' }], { used: 0, max: 3 });
    expect(d).toMatchObject({ route: 'owner', reason: 'owner-call', classes: ['security-design'] });
  });

  it('at the cap, code and ci causes go on with one note line', () => {
    const d = ER.decide([...code, { source: 'ci' }], { used: 3, max: 3 });
    expect(d.route).toBe('fix-round');
    expect(d.reason).toBe('auto');
    expect(d.classes).toEqual(['code', 'ci']);
    expect(d.note).toMatch(/^Fix round 4 past the cap \(3\).*code, ci.*hard ceiling 8/);
    expect(d.note).not.toMatch(/\n/);
  });

  it('at the cap, no known cause or an unknown one goes on up to the hard limit, named unknown in the note', () => {
    for (const used of [3, 7]) {
      const none = ER.decide([], { used, max: 3 });
      expect(none).toMatchObject({ route: 'fix-round', reason: 'auto', classes: ['unknown'] });
      expect(none.note).toMatch(/the causes are unknown/);
      const mixed = ER.decide([...code, { source: 'weather' }], { used, max: 3 });
      expect(mixed).toMatchObject({ route: 'fix-round', classes: ['code', 'unknown'] });
      expect(mixed.note).toMatch(/the causes are code, unknown/);
    }
  });

  it('the hard limit asks whatever the cause, also when the setting is invalid (then 8)', () => {
    const arch = [{ source: 'finding', class: 'architecture' }];
    for (const causes of [[], [{ source: 'weather' }], code, [{ source: 'ci' }], arch])
      expect(ER.decide(causes, { used: 8, max: 3 }).route).toBe('owner');
    expect(ER.decide([], { used: 8, max: 3 })).toMatchObject({ reason: 'hard-cap', classes: ['unknown'] });
    for (const hardCap of [0, -1, 2.5, '20', null]) {
      expect(ER.decide([], { used: 7, max: 3, cfg: { errorRoute: { hardCap } } }).route).toBe('fix-round');
      expect(ER.decide([], { used: 8, max: 3, cfg: { errorRoute: { hardCap } } }).route).toBe('owner');
    }
  });

  it('the hard ceiling (default 8, errorRoute.hardCap) asks for code and ci too', () => {
    expect(ER.DEFAULTS.hardCap).toBe(8);
    expect(ER.decide(code, { used: 7, max: 3 }).route).toBe('fix-round');
    expect(ER.decide(code, { used: 8, max: 3 })).toMatchObject({ route: 'owner', reason: 'hard-cap' });
    expect(ER.decide(code, { used: 5, max: 3, cfg: { errorRoute: { hardCap: 5 } } })).toMatchObject({ route: 'owner', reason: 'hard-cap' });
  });

  it("mode 'ask' is the old behaviour: every cap asks and a design finding below it does not", () => {
    const cfg = { errorRoute: { mode: 'ask' } };
    expect(ER.decide(code, { used: 3, max: 3, cfg })).toMatchObject({ route: 'owner', reason: 'mode-ask' });
    expect(ER.decide([{ source: 'finding', class: 'architecture' }], { used: 0, max: 3, cfg }).route).toBe('fix-round');
    // An unknown or missing cause too: it asks at the cap and at the plateau, and a delivery with one goes to the owner.
    for (const causes of [[], [{ source: 'weather' }]]) {
      expect(ER.decide(causes, { used: 2, max: 3, cfg })).toMatchObject({ route: 'fix-round', reason: 'below-cap' });
      expect(ER.decide(causes, { used: 3, max: 3, cfg })).toMatchObject({ route: 'owner', reason: 'mode-ask' });
      expect(ER.plateauRoute(causes, { used: 1, cfg }).route).toBe('owner');
    }
  });

  it('setup reads the config and falls back to auto and 8', () => {
    expect(ER.setup({})).toEqual({ mode: 'auto', hardCap: 8 });
    expect(ER.setup({ errorRoute: { mode: 'ask', hardCap: 4 } })).toEqual({ mode: 'ask', hardCap: 4 });
    expect(ER.setup({ errorRoute: { mode: 'loud', hardCap: -1 } })).toEqual({ mode: 'auto', hardCap: 8 });
  });
});

describe('the causes on a task and the delivery route', () => {
  const finding = (extra: object) => ({ code: 'M1', status: 'open', mark: 'fix-round', class: 'contract-drift', text: 'x', ...extra });

  it('a red done command, an open gate-red blocker and the open findings (not deferred, not closed) are the causes', () => {
    const o = {
      id: 'A',
      done_check: { ok: false, exit: 1 },
      blocks: [{ code: 'gate-red', from: 't' }],
      review_items: [finding({}), finding({ code: 'L1', mark: 'defer' }), finding({ code: 'M2', status: 'closed' })],
    };
    const causes = ER.causesOf(o);
    expect(causes.map((c) => ER.classify(c))).toEqual(['code', 'code', 'code']);
    expect(ER.causesOf({ id: 'B', done_check: { ok: true }, blocks: [{ code: 'gate-red', from: 't', to: 'u' }] })).toEqual([]);
  });

  it('a resume adds --from done_when, --cause gate-red (code) and --cause gate-infra (ci); a merge conflict is code', () => {
    const c = ER.resumeCauses({ id: 'A' }, { from: ['done_when'], cause: 'gate-infra' });
    expect(c.map((x) => ER.classify(x))).toEqual(['code', 'ci']);
    expect(ER.resumeCauses({ id: 'A' }, { cause: 'gate-red' }).map((x) => ER.classify(x))).toEqual(['code']);
    expect(ER.resumeCauses({ id: 'A', done_check: { ok: false } }, { from: ['done_when'] })).toHaveLength(1);
    expect(ER.classify({ source: 'merge-conflict' })).toBe('code');
  });

  it('ERR-ROUTE-MC-1: an open merge conflict on the task is a code cause of the resume, once; fixCap at the cap allows the round', () => {
    const mc = { source: 'reentry', tip_sha: 'abc', files: [{ file: 'src/a.js' }] };
    const resumed = [1, 2, 3].map((round) => ({ round, reason: 'fix' }));
    const o = { id: 'A', merge_conflict: mc, resumed };
    const causes = ER.resumeCauses(o);
    expect(causes).toEqual([{ source: 'merge-conflict' }]);
    expect(causes.map((x) => ER.classify(x))).toEqual(['code']);
    // With other causes it is added once, after them; no conflict record (deleted once resolved), no cause.
    expect(ER.resumeCauses(o, { cause: 'gate-red' })).toEqual([{ source: 'gate' }, { source: 'merge-conflict' }]);
    expect(ER.resumeCauses({ id: 'A' })).toEqual([]);
    expect(ER.resumeCauses({ id: 'A', merge_conflict: null })).toEqual([]);
    // At the cap (3 of 3) the merge conflict is code, so the round goes on; without it the cause is unknown and it goes on too.
    const cap = DC.fixCap(o, { tasks: [o] }, {}, { causes });
    expect(cap).toMatchObject({ reached: true, allowed: true, route: 'fix-round', classes: ['code'] });
    const bare = { id: 'A', resumed };
    expect(DC.fixCap(bare, { tasks: [bare] }, {}, { causes: ER.resumeCauses(bare) })).toMatchObject({ allowed: true, route: 'fix-round', classes: ['unknown'] });
  });

  it('the plateau goes on for code, ci and an unknown cause below the hard ceiling, asks otherwise', () => {
    const p = ER.plateauRoute([{ source: 'gate' }], { used: 2 });
    expect(p.route).toBe('fix-round');
    expect(p.note).toMatch(/^Fix-round plateau without an owner question: the causes are code/);
    for (const causes of [[], [{ source: 'weather' }]]) {
      expect(ER.plateauRoute(causes, { used: 2 })).toMatchObject({ route: 'fix-round', classes: ['unknown'] });
      expect(ER.plateauRoute(causes, { used: 2 }).note).toMatch(/plateau without an owner question: the causes are unknown/);
      expect(ER.plateauRoute(causes, { used: 8 }).reason).toBe('hard-cap');
    }
    expect(ER.plateauRoute([{ source: 'finding', class: 'architecture' }], { used: 1 }).route).toBe('owner');
    expect(ER.plateauRoute([{ source: 'gate' }], { used: 8 }).reason).toBe('hard-cap');
    expect(ER.plateauRoute([{ source: 'gate' }], { used: 1, cfg: { errorRoute: { mode: 'ask' } } }).route).toBe('owner');
  });

  it('a delivery with code-only findings gives the ready resume line; a design finding goes to the owner', () => {
    // A mechanical M or a before-merge L is no fix round: nothing to route.
    expect(ER.deliveryRoute({ id: 'A', review_items: [finding({ mark: 'mechanical' })] })).toBeNull();
    expect(ER.deliveryRoute({ id: 'A', review_items: [finding({})] })).toMatchObject({
      route: 'fix-round',
      action: 'ravenseat resume A --reason fix',
    });
    expect(ER.deliveryRoute({ id: 'A', review_items: [finding({ class: 'access-control', text: '[security-design]' })] })).toMatchObject({
      route: 'owner',
      classes: ['security-design'],
      action: null,
    });
    // A kind outside the list is a fix round too; with an architecture finding beside it, the owner.
    const odd = finding({ class: 'made-up-kind' });
    expect(ER.deliveryRoute({ id: 'A', review_items: [odd] })).toMatchObject({ route: 'fix-round', classes: ['unknown'], action: 'ravenseat resume A --reason fix' });
    expect(ER.deliveryRoute({ id: 'A', review_items: [odd, finding({ class: 'architecture' })] })?.route).toBe('owner');
    expect(ER.deliveryRoute({ id: 'A', review_items: [odd] }, { cfg: { errorRoute: { mode: 'ask' } } })?.route).toBe('owner');
    expect(ER.deliveryRoute({ id: 'A', review_items: [] })).toBeNull();
    expect(ER.deliveryRoute({ id: 'A', review_items: [finding({})] }, { cfg: { errorRoute: { mode: 'ask' } } })?.route).toBe('owner');
  });
});

// FIXCAP-MECH-1 (FR-220): the owner was asked about a finding the reviewer had marked mechanical: one obvious fix, no choice.
describe('a MEDIUM the reviewer marked mechanical is no owner call', () => {
  const mech = (more: object = {}) => ({ key: 'r#1:M1', code: 'M1', status: 'open', severity: 'M', mark: 'mechanical', class: 'security-design', text: 'One path still lets it through.', ...more });
  const code = { key: 'r#1:M2', code: 'M2', status: 'open', severity: 'M', mark: 'fix-round', class: 'correctness', text: 'Drops the error.' };
  const routeOf = (items: object[]) => ER.decide(ER.causesOf({ id: 'A', review_items: items }), { used: 1, max: 3 });
  const calls = (items: object[]) => ER.ownerCalls({ id: 'A', review_items: items }).map((x) => x.key);

  it('without a tag a security-design or architecture one starts the round, also next to an ordinary code finding', () => {
    const guardText = { class: 'access-control', text: 'This changes what the push guard denies.' };
    for (const more of [{}, { class: 'architecture' }, { class: 'design' }, guardText])
      for (const items of [[mech(more)], [code, mech(more)]]) {
        expect(routeOf(items), JSON.stringify(more)).toMatchObject({ route: 'fix-round', classes: ['code'] });
        expect(calls(items)).toEqual([]);
      }
    expect(ER.classify('FINDING M1 M mechanical security-design @ a.js:3 | One path still lets it through.')).toBe('code');
    // An unknown class keeps its name in the notes.
    expect(ER.classify({ source: 'finding', ...mech({ class: 'made-up-kind' }) })).toBe('unknown');
  });

  it.each([
    ['tagged [security-design]', { text: 'One path is open [security-design]' }],
    ['tagged [architecture]', { text: '[architecture] Moves the lock.' }],
    ['tagged with a route', { class: 'correctness', text: 'route: security-design, widens the list' }],
    ['HIGH', { severity: 'H' }],
    ['HIGH and fix-round', { severity: 'H', mark: 'fix-round' }],
    ['fix-round', { mark: 'fix-round' }],
    ['without a mark', { mark: undefined }],
    ['with a null mark', { mark: null }],
    ['with an unknown mark', { mark: 'Mechanical?' }],
    ['without a severity', { severity: undefined }],
    ['with an unknown severity', { severity: 'medium' }],
    // The item keeps the first report's words and mark, so a tag or a fix-round in the joined one is not on it.
    ['joined by another report', { also: ['s#1:M1'] }],
  ])('one %s asks the owner, alone and next to a mechanical one', (_name, more) => {
    const asks = mech({ key: 'r#1:M9', ...more });
    for (const items of [[asks], [mech(), asks], [asks, mech()], [code, mech(), asks]]) {
      expect(routeOf(items)).toMatchObject({ route: 'owner', reason: 'owner-call' });
      expect(calls(items)).toEqual(['r#1:M9']);
    }
  });

  // FLAKE-PUSH-1: a delivery dropped every mechanical one before it was classified, so the owner was asked first at resume.
  it('one that still goes to the owner routes its delivery there, alone too; one without a tag gives null, also in mode ask', () => {
    const ask = { cfg: { errorRoute: { mode: 'ask' } } };
    const deliver = (items: object[], x: object = {}) => ER.deliveryRoute({ id: 'A', review_items: items }, x);
    for (const more of [{ text: 'One path is open [security-design]' }, { also: ['s#1:M1'] }])
      for (const items of [[mech(more)], [mech(), mech(more)]])
        expect(deliver(items), JSON.stringify(more)).toEqual({ route: 'owner', classes: ['security-design'], action: null });
    expect(deliver([mech({ class: 'correctness', text: '[architecture] Moves the lock.' })])).toMatchObject({ route: 'owner', classes: ['architecture'] });
    expect(deliver([code, mech({ text: '[security-design] x' })])).toMatchObject({ route: 'owner', classes: ['code', 'security-design'] });
    for (const x of [{}, ask]) {
      expect(deliver([mech()], x)).toBeNull();
      expect(deliver([mech({ class: 'correctness', also: ['s#1:M1'] })], x)).toBeNull();
      expect(deliver([mech({ text: '[security-design] x', status: 'closed' })], x)).toBeNull();
    }
    expect(deliver([code, mech()])).toMatchObject({ route: 'fix-round', classes: ['code'] });
  });

  it('a FINDING line of the other kinds, and a cause without mark or severity, ask as before', () => {
    for (const line of ['H1 H mechanical security-design @ a.js:3 | x', 'M1 M fix-round security-design @ a.js:3 | x', 'M1 M mechanical security-design @ a.js:3 | x [security-design]'])
      expect(ER.classify(`FINDING ${line}`), line).toBe('security-design');
    expect(ER.classify({ source: 'finding', class: 'security-design', text: 'x' })).toBe('security-design');
  });
});

/** What resume, receive and the pulse each say about a delivery with these findings. */
async function said(items: object[]) {
  const { fixRouteItems } = await import('../../../../plugin/scripts/orchestrator/cli/pulse/collect.mjs');
  const { deliveryRouteLine } = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js') as { deliveryRouteLine: (o: object) => string | null }; // eslint-disable-line @typescript-eslint/no-require-imports
  const o = { id: 'A', status: 'review', review_items: items };
  const resume = DC.fixCap(o, { tasks: [o] }, {}, { causes: ER.resumeCauses(o) });
  const pulse = fixRouteItems({ tasks: [o] }, { deliveries: () => [], busy: () => new Set(), rows: () => [] }) as string[];
  return { resume: resume.route, receive: deliveryRouteLine(o)?.split(' A:')[0], pulse: pulse.map((l) => l.split(' A:')[0]), calls: ER.ownerCalls(o).map((x) => x.key) };
}

// ERR-ROUTE-LOW-1 (FR-249): a LOW of kind security-design sent a round of plain code fixes to the owner.
describe('a LOW finding is no owner call', () => {
  const low = (more: object = {}) => ({ key: 'r#1:L1', code: 'L1', status: 'open', severity: 'L', mark: 'before-merge', class: 'security-design', text: 'The list line should show more text.', ...more });
  const code = (key: string, severity: string) => ({ key, code: key.slice(4), status: 'open', severity, mark: 'fix-round', class: 'correctness', text: 'Drops the error.' });
  const ROUND = { resume: 'fix-round', receive: 'ACTION', pulse: ['FIX ROUTE'], calls: [] };
  const KINDS: [string, object][] = [
    ['security-design', {}],
    ['architecture', { class: 'architecture' }],
    ['design', { class: 'design' }],
    ['access-control with a sentence about the guard', { class: 'access-control', text: 'This changes what the push guard denies.' }],
    ['a class only the project knows, about a guard', { class: 'tenant-isolation', text: 'The push guard would now allow a space.' }],
    ['tagged [security-design]', { class: 'correctness', text: '[security-design] The list line should show more text.' }],
    ['tagged with a route', { class: 'correctness', text: 'route: architecture, the list line moves' }],
    ['joined by another report', { also: ['s#1:L1'] }],
  ];

  it.each(KINDS)('HIGH and MEDIUM code findings with one LOW, %s: the round starts without an owner question', async (_name, more) => {
    expect(await said([code('r#1:H1', 'H'), code('r#1:M1', 'M'), low(more)])).toEqual(ROUND);
  });

  it.each(KINDS)('a LOW alone, %s: no OWNER CALL in the pulse or receive, whatever its mark', async (_name, more) => {
    expect(await said([low({ ...more, mark: 'fix-round' })])).toEqual(ROUND);
    for (const mark of ['before-merge', undefined])
      expect(await said([low({ ...more, mark })])).toEqual({ resume: 'fix-round', receive: undefined, pulse: [], calls: [] });
  });

  it.each([
    ['MEDIUM', 'M'],
    ['HIGH', 'H'],
    ['one without a severity', undefined],
    ['one with a null severity', null],
    ['one with a severity nobody can read', 'low?'],
  ])('%s of kind security-design or architecture still asks, alone and next to a LOW', async (_name, severity) => {
    for (const cls of ['security-design', 'architecture']) {
      const asks = low({ key: 'r#1:X9', severity, mark: 'fix-round', class: cls });
      for (const items of [[asks], [low(), asks]])
        expect(await said(items), cls).toEqual({ resume: 'owner', receive: 'OWNER CALL', pulse: ['OWNER CALL'], calls: ['r#1:X9'] });
    }
  });

  // The item of a line nobody could read takes the worst severity the report counts (lib/reviewItems.js itemsFromReport).
  it('a line that could not be read, with an owner tag beside one LOW, is stored as L and still asks', async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { parseFindingLines } = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js') as { parseFindingLines: (text: string) => object };
    const { itemsFromReport } = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js') as { itemsFromReport: (r: object, x: object) => { invalid?: string }[] };
    /* eslint-enable @typescript-eslint/no-require-imports */
    const report = parseFindingLines(
      'FINDING SEC-1 MEDIUM fix-round security-design @ a.js:3 | [security-design] Lets the guard allow a push.\n' +
        'FINDING L1 L before-merge correctness @ b.js:4 | The list line should show more text.',
    );
    const items = itemsFromReport(report, { reviewer: 'reviewer-security', round: 1 });
    expect(items).toMatchObject([{ key: 'reviewer-security#1:X1', severity: 'L', invalid: expect.stringContaining('no such severity') }, { severity: 'L' }]);
    expect(await said(items)).toMatchObject({ resume: 'owner', calls: ['reviewer-security#1:X1'] });
  });

  it('a LOW FINDING line is code; an unknown class keeps its name', () => {
    expect(ER.classify('FINDING L1 L before-merge security-design @ a.js:3 | The list line should show more text.')).toBe('code');
    expect(ER.classify('FINDING L1 L before-merge made-up-kind @ a.js:3 | x')).toBe('unknown');
  });
});

// TEST-GAP-NO-ASK-1 (FR-244): the owner was asked about a guard change when reviewer-tests only wanted a test.
describe('a finding from reviewer-tests is no owner call without a tag', () => {
  const gap = (more: object = {}) => ({ key: 'reviewer-tests#1:H1', code: 'H1', status: 'open', severity: 'H', mark: 'fix-round', class: 'security-design', reviewer: 'reviewer-tests', text: 'No test shows that the push guard denies a force push.', ...more });
  const ROUND = { resume: 'fix-round', receive: 'ACTION', pulse: ['FIX ROUTE'], calls: [] };
  const ASKS = { resume: 'owner', receive: 'OWNER CALL', pulse: ['OWNER CALL'], calls: ['reviewer-tests#1:H1'] };

  it.each([
    ['security-design', {}],
    ['architecture', { class: 'architecture' }],
    ['design', { class: 'design' }],
    ['access-control with a sentence about the guard', { class: 'access-control', text: 'No test shows that this changes what the guard denies.' }],
    ['a class only the project knows, about a guard', { class: 'tenant-isolation' }],
  ])('%s: a fix round in resume, receive and the pulse', async (_name, more) => {
    expect(await said([gap(more)])).toEqual(ROUND);
  });

  it.each([
    ['from reviewer-security', { reviewer: 'reviewer-security' }],
    ['from no known reviewer', { reviewer: undefined }],
    ['tagged [security-design]', { text: 'The guard must deny more [security-design]' }],
    ['tagged [architecture]', { text: '[architecture] The rule sits in two layers.' }],
    ['tagged with a route', { text: 'route: security-design, the guard must deny more' }],
    ['joined by another report', { also: ['reviewer-security#1:H1'] }],
  ])('one %s asks the owner in all three, also next to one that does not', async (_name, more) => {
    expect(await said([gap(more)])).toEqual(ASKS);
    expect(await said([gap({ key: 'reviewer-tests#1:H2', code: 'H2' }), gap(more)])).toEqual(ASKS);
  });
});

// TEST-CONSOLIDATE-2 (merged in): receive's line for a delivery's open findings
// (lib/findingLine.js deliveryRouteLine, ERR-ROUTE-2, built on deliveryRoute above). Locks: (1) code-kind fix-round
// findings give one ACTION line with the ready `resume <id> --reason fix`, no owner question; (2) an architecture finding
// (or the [security-design] tag) gives one OWNER CALL line with a recommendation and no resume command to run;
// (3) errorRoute.mode 'ask' always gives the owner call; (4) no fix-round findings, a deferred or closed one, or an open
// blocker give no line.
describe('deliveryRouteLine', () => {
  const FL = require('../../../../plugin/scripts/orchestrator/lib/findingLine.js') as {
    deliveryRouteLine: (o: object, x?: { cfg?: object; cli?: string }) => string | null;
  };
  const item = (x: object) => ({ key: 'r#1:M1', code: 'M1', severity: 'M', mark: 'fix-round', class: 'correctness', text: 'Drops the error.', status: 'open', ...x });
  const task = (items: object[], extra: object = {}) => ({ id: 'A', status: 'review', review_items: items, ...extra });

  it('code findings: the ready resume line under ACTION, no owner question', () => {
    const line = FL.deliveryRouteLine(task([item({})]), { cli: 'rs' });
    expect(line).toBe('ACTION A: the open findings are code (errorRoute auto): a fix round, no owner question. Next: rs resume A --reason fix');
  });

  it('an architecture finding or a [security-design] tag: one owner call with a recommendation', () => {
    const arch = FL.deliveryRouteLine(task([item({}), item({ code: 'M2', class: 'architecture' })]));
    expect(arch).toMatch(/^OWNER CALL A: an open finding needs the owner's call \(code, architecture\)\. Recommend: /);
    expect(arch).not.toContain('Next:');
    // FIXCAP-ONCE-1: the owner is asked only about a finding they have not answered.
    expect(arch).toContain('resume A --reason fix registers the owner question and starts no round, unless the owner has answered the finding: then it starts the round.');
    const tagged = FL.deliveryRouteLine(task([item({ text: '[security-design] Lets the guard allow a push.' })]));
    expect(tagged).toContain('(security-design)');
    // FLAKE-PUSH-1: also when the reviewer marked it mechanical and it is the only one.
    expect(FL.deliveryRouteLine(task([item({ mark: 'mechanical', text: '[security-design] Lets the guard allow a push.' })]))).toBe(tagged);
    expect(FL.deliveryRouteLine(task([item({ mark: 'mechanical' })]))).toBeNull();
  });

  it('PL-FINDING-550: no new round for the findings a delivered fix round answers; the delta review reads that one first', () => {
    const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 12, min)).toISOString();
    const found = (x: object = {}) => item({ added: at(0), sha: 'old', ...x });
    const round = (x: object = {}) => ({ resumed: [{ reason: 'fix', time: at(10) }], report_received: Date.parse(at(20)), review_sha: 'new', ...x });
    expect(FL.deliveryRouteLine(task([found()], round()))).toBeNull();
    // Still a round: none delivered since, a finding the review added after it, one it opened again, or no new commit.
    expect(FL.deliveryRouteLine(task([found()], round({ report_received: Date.parse(at(5)) })))).toMatch(/^ACTION A:/);
    expect(FL.deliveryRouteLine(task([found(), found({ added: at(30), sha: 'new' })], round()))).toMatch(/^ACTION A:/);
    expect(FL.deliveryRouteLine(task([found({ reopened: [{ at: at(30) }] })], round()))).toMatch(/^ACTION A:/);
    expect(FL.deliveryRouteLine(task([found()], round({ review_sha: 'old' })))).toMatch(/^ACTION A:/);
    // The owner's call is not a round, so it is still said.
    expect(FL.deliveryRouteLine(task([found({ class: 'architecture' })], round()))).toMatch(/^OWNER CALL A:/);
  });

  it("mode 'ask': the owner call, even for code findings", () => {
    expect(FL.deliveryRouteLine(task([item({})]), { cfg: { errorRoute: { mode: 'ask' } } })).toMatch(/^OWNER CALL A:/);
  });

  it('no line without fix-round findings or while a blocker is open', () => {
    expect(FL.deliveryRouteLine(task([]))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({ mark: 'defer', severity: 'L' })]))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({ status: 'closed' })]))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({})], { blocks: [{ code: 'gate-red', from: 'x' }] }))).toBeNull();
    expect(FL.deliveryRouteLine(task([item({})], { blocks: [{ code: 'gate-red', from: 'x', to: 'y' }] }))).toMatch(/^ACTION A:/);
    expect(FL.deliveryRouteLine(null as unknown as object)).toBeNull();
  });
});
