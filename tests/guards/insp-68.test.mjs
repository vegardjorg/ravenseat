// Gate INSP-68 (npm run test:guards, signature b7da3ddb492d): sinkRegister.test.ts "the register of agent text write
// sites > lists every module that writes files and reads agent text" went red 2 times in 2 tasks (RECEIVE-STOP-1,
// LOCK-GUARD-1, 17.12 to 18.12). The cause: a new or changed orchestrator module writes a file and also reads agent text
// (tailOf, track-result.md, handover.md ...), and its row in lib/sinkRegister.js came in a fix round (67beb3e27
// "RECEIVE-STOP-1: r1 register hook-time.mjs as a metadata sink"). The register test reads the whole tree, so no import
// edge brings it into a track's targeted run, and the red is first seen at receive.
// The guard chosen is an instruction line (in the KS-S59 report): a module that writes files and reads agent text gets
// its lib/sinkRegister.js row in the same change (route it through lib/storeText.js, or a metadata row), and the track
// runs sinkRegister.test.ts in its targeted tests. The earlier gate, the same scan on the changed files in the precheck
// (scripts/precheck-guards.mjs, not owned here), is proposed as its own task.
// This file pins the rule the instruction names, per changed file, with the register's own patterns (no second list):
// red on a minimal reproduction (a module that writes the tail of a track reply and has no row), green once the row is
// in, and green on the real tree.
//
// Pure: file reads and the register module; no process. Run: node --test tests/guards/insp-68.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORCH = path.join(REPO, 'plugin', 'scripts', 'orchestrator');
const require = createRequire(import.meta.url);
const SR = require(path.join(ORCH, 'lib', 'sinkRegister.js'));

/** The modules (paths under scripts/orchestrator/) that write files and read agent text but have no register row. Pure. */
function unlisted(modules, sinks = SR.SINKS) {
  const listed = new Set(sinks.map((s) => s.file));
  return modules
    .filter(({ file, text }) => SR.WRITES.test(text) && SR.AGENT_TEXT.test(text) && !listed.has(file) && file !== 'lib/sinkRegister.js')
    .map(({ file }) => `${file}: writes files and reads agent text, but has no row in lib/sinkRegister.js`);
}

/** Every source module under scripts/orchestrator/, skipped the same way as sinkRegister.test.ts. */
function sources() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (['__tests__', 'node_modules', 'vendor', 'review-packs', 'checks-catalog'].includes(e.name)) continue;
        walk(path.join(dir, e.name));
      } else if (/\.(c?js|mjs)$/.test(e.name)) {
        const file = path.relative(ORCH, path.join(dir, e.name)).split(path.sep).join('/');
        out.push({ file, text: fs.readFileSync(path.join(dir, e.name), 'utf8') });
      }
    }
  };
  walk(ORCH);
  return out;
}

const NEW = {
  file: 'lib/replyTailLog.js',
  text: "const fs = require('node:fs');\nfunction save(p, reply) { fs.writeFileSync(p, tailOf(reply, 20).join('\\n')); }\n",
};

test('red: a new module that writes the tail of a track reply, with no register row, is named', () => {
  const r = unlisted([NEW]);
  assert.equal(r.length, 1, JSON.stringify(r));
  assert.match(r[0], /^lib\/replyTailLog\.js: .*no row in lib\/sinkRegister\.js/);
});

test('green: the same module with its row is clean, and so is the real tree', () => {
  const row = { file: NEW.file, route: 'metadata', token: null, what: 'a made-up row for the reproduction' };
  assert.deepEqual(unlisted([NEW], [...SR.SINKS, row]), []);
  const all = sources();
  assert.ok(all.length > 100, 'the tree is read');
  assert.deepEqual(unlisted(all), []);
});
