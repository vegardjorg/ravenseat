// RuleTester for client-for-host/no-bare-client-for (HN-0, plans/host-neutral-2026-12.md section 3). clientFor() with
// no id is the default client (Claude), not the host and not a row's own client: only the host surface (hook-*.mjs,
// statusline.mjs, lib/clients/) may ask for it, and the dated BASELINE lists the core files that still do. Outside it,
// clientFor is fine only as the callee of a direct call that passes an id; any other use is reported.
import { describe, expect, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule, { allowedPath, BASELINE, BASELINE_DATE, configs, plugin } from './client-for-host.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } });
const ORCH = 'plugin/scripts/orchestrator';
const LIB = `${ORCH}/lib/x.js`;
const REQ = "require('./clients/index.js')";
const granted = (file, calls) => [{ baseline: { [file]: { calls, task: 'HN-X' } } }];

// Good: [code, file, options?]. An id (also a variable: the rule trusts it), the host surface, a baseline within count,
// words in comments and strings, other names.
const GOOD = [
  [`${REQ}.clientFor('codex');`],
  ['clientFor(id);'],
  ['C?.clientFor(o.client); C.clientFor?.(id);'],
  [`const { clientFor: cf } = ${REQ}; cf('codex');`],
  ["import { clientFor } from './clients/index.js'; clientFor(task.client);"],
  ['C.clientFor(C.currentHost(opts));', `${ORCH}/lib/hostSession.js`],
  [`const HK = ${REQ}.clientFor().hooks;`, `${ORCH}/hook-context.mjs`],
  [`list.map(${REQ}.clientFor);`, `${ORCH}/statusline.mjs`],
  ['export function host() { return clientFor(); }', `${ORCH}/lib/clients/index.js`],
  [`${REQ}.clientFor().transcripts;`, `${ORCH}/lib/fixRound.js`, granted(`${ORCH}/lib/fixRound.js`, 1)],
  ["// clientFor() is the default\nconst s = 'clientFor()';"],
  ['x.clientForAll(); clientFors(); const o = { clientFor: 1 };'],
];

// Bad: one error each in lib/x.js unless a file is given. No id, an empty id, and clientFor used as a value.
const BAD = [
  ['clientFor();'],
  [`${REQ}.clientFor().hooks;`],
  ['C?.clientFor(); C.clientFor?.();', LIB, 2],
  ["C['clientFor']();"],
  ['C.clientFor(undefined);'],
  ['C.clientFor(null);'],
  ["C.clientFor('');"],
  ['C.clientFor(``);'],
  ['C.clientFor(void 0);'],
  ['C.clientFor(...args);'],
  ["C.clientFor.call(C, 'codex');"],
  ['C.clientFor.apply(C, []);'],
  ['const f = C.clientFor.bind(C);'],
  ['list.map(C.clientFor);'],
  ['const cf = C.clientFor;'],
  ['const o = { get: C.clientFor };'],
  ['function f(get = C.clientFor) { return get(); }'],
  [`const { clientFor: cf } = ${REQ}; cf();`],
  [`const { clientFor } = ${REQ}; run(clientFor);`],
  ["import { clientFor as cf } from './clients/index.js'; export const f = cf;"],
  ['C.clientFor();', `${ORCH}/lib/hook-x.mjs`],
  ['C.clientFor();', `${ORCH}/cli/statusline.mjs`],
  ['C.clientFor();', `${ORCH}/lib/clients-extra.js`],
  ['C.clientFor();', `${ORCH}/hook-x.js`],
  ['C.clientFor();', `${ORCH}/lib/hostSession.js`],
];

describe('clientFor() with no id outside the allow list is a lint error', () => {
  tester.run('no-bare-client-for', rule, {
    valid: GOOD.map(([code, filename = LIB, options]) => ({ code, filename, ...(options ? { options } : {}) })),
    invalid: [
      ...BAD.map(([code, filename = LIB, n = 1]) => ({ code, filename, errors: Array(n).fill({ messageId: 'bare' }) })),
      // Fail closed: a baseline for another file grants nothing here.
      { code: 'C.clientFor();', filename: LIB, options: granted(`${ORCH}/lib/fixRound.js`, 1), errors: [{ messageId: 'bare' }] },
      // One use more than the count: every use is named, so the new one cannot hide.
      {
        code: 'C.clientFor(); const f = C.clientFor;',
        filename: `${ORCH}/lib/fixRound.js`,
        options: granted(`${ORCH}/lib/fixRound.js`, 1),
        errors: Array(2).fill({ messageId: 'overBaseline', data: { count: 2, max: 1, task: 'HN-X' } }),
      },
    ],
  });
});

describe('the allow list', () => {
  it('is the host surface only: hook-*.mjs and statusline.mjs at the orchestrator top, and lib/clients/', () => {
    expect(allowedPath(`${ORCH}/hook-push-guard.mjs`)).toBe(true);
    expect(allowedPath(`${ORCH}/statusline.mjs`)).toBe(true);
    expect(allowedPath(`${ORCH}/lib/clients/claude/entries.js`)).toBe(true);
    expect(allowedPath(`${ORCH}/lib/hostSession.js`)).toBe(false);
    expect(allowedPath(`${ORCH}/cli/hook-x.mjs`)).toBe(false);
    expect(allowedPath(`${ORCH}/missionText.js`)).toBe(false);
  });

  it('dates the baseline and names a follow-up task and a count for each file, none of them on the host surface', () => {
    expect(BASELINE_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const [file, { calls, task }] of Object.entries(BASELINE)) {
      expect(file.startsWith(`${ORCH}/`), file).toBe(true);
      expect(allowedPath(file), file).toBe(false);
      expect(Number.isInteger(calls) && calls >= 1, file).toBe(true);
      expect(task, file).toMatch(/^[A-Z][A-Z0-9]*-\d+[a-z]?$/);
    }
  });

  it('the config block runs the rule as an error over the plugin code with the baseline, tests left out', () => {
    const block = configs.find((c) => c.plugins?.['client-for-host'] === plugin);
    expect(block.files).toEqual(['plugin/**/*.{js,mjs,cjs}']);
    expect(block.ignores).toEqual(['**/__tests__/**']);
    expect(block.rules['client-for-host/no-bare-client-for']).toEqual(['error', { baseline: BASELINE }]);
  });
});
