// RuleTester for client-for-host/no-bare-client-for (HN-0, plans/host-neutral-2026-12.md section 3). clientFor() with
// no id is the default client (Claude), not the host and not a row's own client: only the host surface (hook-*.mjs,
// statusline.mjs, lib/clients/) may ask for it, and the dated BASELINE lists the core files that still do.
import { describe, expect, it } from 'vitest';
import { RuleTester } from 'eslint';
import rule, { allowedPath, BASELINE, BASELINE_DATE, configs, plugin } from './client-for-host.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' } });
const ORCH = 'plugin/scripts/orchestrator';
const LIB = `${ORCH}/lib/x.js`;
const REQ = "require('./clients/index.js')";
const bare = (code, filename = LIB, extra = {}) => ({ code, filename, errors: [{ messageId: 'bare' }], ...extra });
const granted = (file, calls) => [{ baseline: { [file]: { calls, task: 'HN-X' } } }];

describe('clientFor() with no id outside the allow list is a lint error', () => {
  tester.run('no-bare-client-for', rule, {
    valid: [
      // An id, or a value that may be one: the rule cannot judge a variable and leaves it alone.
      { code: `${REQ}.clientFor('codex');`, filename: LIB },
      { code: 'clientFor(id);', filename: LIB },
      { code: `${REQ}.clientFor(...args);`, filename: LIB },
      // hostSession.js reads the host through currentHost(): an id, so it needs no allow list entry.
      { code: 'const C = require("./clients/index.js"); C.clientFor(C.currentHost(opts));', filename: `${ORCH}/lib/hostSession.js` },
      // The host surface (form C): Claude Code's hooks, its status line and the adapters themselves.
      { code: `const HK = require('./lib/clients/index.js').clientFor().hooks;`, filename: `${ORCH}/hook-context.mjs` },
      { code: `const s = require('./lib/clients/index.js').clientFor().hooks.status(i);`, filename: `${ORCH}/statusline.mjs` },
      { code: 'function host() { return clientFor(); }', filename: `${ORCH}/lib/clients/index.js` },
      { code: 'registry.clientFor();', filename: `${ORCH}/lib/clients/codex/index.js` },
      // A dated baseline file within its count.
      { code: `const s = (p) => ${REQ}.clientFor().transcripts.sessionOfTranscript(p);`, filename: `${ORCH}/lib/fixRound.js`, options: granted(`${ORCH}/lib/fixRound.js`, 1) },
      // Words in comments and strings are no call; other names and other uses of the name are no call either.
      { code: "// clientFor() is the default\nconst s = 'clientFor()';", filename: LIB },
      { code: 'x.clientForAll(); clientFors(); const n = C.clientFor.length; list.map(C.clientFor);', filename: LIB },
      { code: "C.clientFor.call(C, 'codex'); C.clientFor.apply(C, [id]);", filename: LIB },
      { code: 'const cf = C.clientFor; cf(id);', filename: LIB },
    ],
    invalid: [
      bare('clientFor();'),
      bare(`${REQ}.clientFor().hooks;`),
      bare('C.clientFor();'),
      bare('C?.clientFor();'),
      bare('C.clientFor?.();'),
      bare("C['clientFor']();"),
      // The values clientFor reads as "no id" (lib/clients/index.js: null, undefined, '').
      bare('C.clientFor(undefined);'),
      bare('C.clientFor(null);'),
      bare("C.clientFor('');"),
      bare('C.clientFor(``);'),
      bare('C.clientFor(void 0);'),
      // Called another way.
      bare('C.clientFor.call(C);'),
      bare('C.clientFor.call(C, null);'),
      bare('C.clientFor.apply(C);'),
      bare('C.clientFor.apply(C, []);'),
      bare('C.clientFor.apply(C, [undefined]);'),
      // Under another name.
      bare(`const { clientFor: cf } = ${REQ}; cf();`),
      bare(`const { clientFor } = ${REQ}; clientFor();`),
      bare('const cf = C.clientFor; cf();'),
      bare('let cf; cf = C.clientFor; cf();'),
      bare('const cf = C.clientFor.bind(C); cf();'),
      bare('cf(); var cf = C.clientFor;'),
      bare("import { clientFor as cf } from './clients/index.js'; cf();", LIB, { languageOptions: { sourceType: 'module' } }),
      // Look-alikes of the host surface are not on it.
      bare('C.clientFor();', `${ORCH}/lib/hook-x.mjs`),
      bare('C.clientFor();', `${ORCH}/cli/statusline.mjs`),
      bare('C.clientFor();', `${ORCH}/lib/clients-extra.js`),
      bare('C.clientFor();', `${ORCH}/hook-x.js`),
      bare('C.clientFor();', `${ORCH}/lib/hostSession.js`),
      // Fail closed: a baseline for another file, or none at all, grants nothing here.
      bare('C.clientFor();', LIB, { options: granted(`${ORCH}/lib/fixRound.js`, 1) }),
      // A baseline file with one call more than its count: every call is named, so the new one cannot hide.
      {
        code: 'C.clientFor(); C.clientFor();',
        filename: `${ORCH}/lib/fixRound.js`,
        options: granted(`${ORCH}/lib/fixRound.js`, 1),
        errors: [
          { messageId: 'overBaseline', data: { count: 2, max: 1, task: 'HN-X' } },
          { messageId: 'overBaseline', data: { count: 2, max: 1, task: 'HN-X' } },
        ],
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
