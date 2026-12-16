// Gate (cicd-RV40, from the KS-S6 review): a context pack whose importer search failed or was cut by its time limit
// must say "partly searched", never "none found". Before the fix, buildPack (plugin/scripts/orchestrator/lib/
// contextPack.js) caught a failing `grep` and left `partial` false: the candidates stayed empty and the pack told the
// agent the file had no importers and no tests, so it could change a widely used file without opening its callers.
//
// Pure: buildPack with injected reads (no git, no process, no file system).
// Run: node --test tests/guards/contextPackFailedSearchPartial.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CP = createRequire(import.meta.url)(path.join(REPO, 'plugin/scripts/orchestrator/lib/contextPack.js'));

const TEXT = {
  'lib/thing.js': "'use strict';\nfunction make() {}\nmodule.exports = { make };\n",
  'lib/user.js': "const T = require('./thing.js');\n",
};
const read = (p) => (p in TEXT ? TEXT[p] : null);
const files = Object.keys(TEXT);

test('a failed importer search says "partly searched" for importers and tests, and names the failure', () => {
  const pack = CP.buildPack({
    track: 'T-1',
    owned: ['lib/thing.js'],
    files,
    read,
    grep: () => {
      throw new Error('git grep failed or took too long');
    },
  });
  assert.equal(pack.partial, true);
  assert.ok(pack.cut.includes('importers (the search for them failed)'));
  assert.match(pack.text, /imported by \(0\): none found so far \(partly searched: the search for importers failed or ran out of time\)/);
  assert.match(pack.text, /- tests: partly searched \(the search for importers failed or ran out of time\)/);
  assert.doesNotMatch(pack.text, /imported by \(0\): none found$/m);
  assert.equal(pack.facts.get('lib/thing.js').partial, true);
});

test('a search that ran finds the importer and stays a full search', () => {
  const pack = CP.buildPack({ track: 'T-1', owned: ['lib/thing.js'], files, read, grep: () => files });
  assert.equal(pack.partial, false);
  assert.match(pack.text, /imported by \(1\): lib\/user\.js/);
  assert.doesNotMatch(pack.text, /partly searched/);
});

test('the start block names a failed search as partial too', () => {
  const pack = CP.buildPack({
    track: 'T-1',
    owned: ['lib/thing.js'],
    files,
    read,
    grep: () => {
      throw new Error('boom');
    },
  });
  const start = CP.readyStartBlock({ facts: pack.facts, read, mission: '', packPath: 'pack.md', notes: pack.notes });
  assert.ok(start.some((l) => /^Test {2}partly searched \(the search for importers failed or ran out of time\)/.test(l)), start.join('\n'));
});
