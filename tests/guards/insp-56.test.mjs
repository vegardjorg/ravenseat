// Gate INSP-56: `npm run test:guards` runs the data folder register check whatever changed, so a new data folder file
// with no family and trust mark is found before a merge. The check itself (names, trust marks, the write guard's deny)
// is tested in tests/orchestrator/lib/__tests__/storeRegister.test.ts; nothing else holds that the flag starts it.
//
// In process, no file written. Run: node --test tests/guards/insp-56.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('the real check is wired: npm run test:guards runs the store register check, and it is red on an unregistered file', async () => {
  const { guardExtraSteps } = await import('../../scripts/test-phases.mjs');
  const { checkStoreRegister, STORE_REGISTER_FLAG } = await import('../../scripts/precheck-guards.mjs');
  const S = await import('../../scripts/lib/storeRegisterScan.mjs');
  // The step always has the flag, and the flag alone starts the check, whatever changed.
  const step = guardExtraSteps().find((s) => s.args[0].endsWith('precheck-guards.mjs'));
  assert.ok(step?.args.includes(STORE_REGISTER_FLAG), 'npm run test:guards no longer runs the store register check');
  const main = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'precheck-guards.mjs'), 'utf8');
  assert.match(main, /await checkStoreRegister\(files, \{ always: args\.includes\(STORE_REGISTER_FLAG\)[,\s]/, 'precheck-guards.mjs no longer runs the check on the flag');
  const planted = { file: path.join(S.ORCH, 'lib', 'insp56.js'), text: "path.join(dataFolder(), 'insp56-repro-state.json')" };
  const out = await checkStoreRegister([], { always: true, scan: async () => S.storeRegisterOnce({ texts: [...S.readScripts(), planted] }) });
  assert.equal(out[0], 'store register: insp56-repro-state.json (lib/insp56.js): written in the data folder but not in the register; add a family with a trust mark');
});
