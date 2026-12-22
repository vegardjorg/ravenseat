// Gate GATE-36: a data folder entry written through a variable of any name must be in the register (DATA-GUARD-1).
// AG-HOST-SETUP-1 made `const data = path.resolve(projectRoot, dataFolder)` and wrote path.join(data, 'antigravity', ...)
// with no family in lib/store/families.js. The store register scan (scripts/lib/storeRegisterScan.mjs DATA_JOIN) reads
// only joins on FOLDER, dataDir, dataFolder and the like, so it never saw the folder; it went red only because the
// module also quoted two file names. A module that writes just a folder that way passes it. This check follows the
// variable: assigned from the data folder in a script, then joined with a literal or constant name in that script.
//
// Not caught: a data folder that arrives as a parameter of another name (`folder`), a lowercase name variable, a
// template-literal name. In process, no file written. Run: node --test tests/guards/gate-36.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ORCH, readScripts, resolveConst } from '../../scripts/lib/storeRegisterScan.mjs';

const require = createRequire(import.meta.url);
const FAM = require('../../plugin/scripts/orchestrator/lib/store/families.js');

/** The data folder itself: a dataFolder() call of any module, or path.resolve/join(<root>, dataFolder), after an optional `x ??`. */
const CALL = String.raw`(?:require\([^)]*\)\.|[\w$]+\.)?dataFolder\(\)`;
const ASSIGNED = new RegExp(String.raw`(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*(?:[\w$.]+\s*\?\?\s*)?(?:${CALL}|path\.(?:resolve|join)\([\w$.]+,\s*(?:dataFolder|${CALL})\))\s*[;,\n]`, 'g');

/**
 * Every entry joined on a variable that holds the data folder: [{ name, shown, rel, line }], name null when the constant
 * cannot be read. The last assignment before the join decides, so a `dir` that is another folder in the next function
 * is no false alarm; `= null` (a catch) does not count as one.
 */
function joinsOf({ file, text }) {
  const rel = path.relative(ORCH, file).split(path.sep).join('/');
  const out = [];
  const held = [...text.matchAll(ASSIGNED)];
  for (const v of new Set(held.map((m) => m[1]))) {
    const name = v.replace(/\$/g, '\\$');
    const sets = [...text.matchAll(new RegExp(String.raw`(?<![\w$.])${name}\s*=(?![=>])(?!\s*(?:null|undefined)\b)`, 'g'))].map((m) => m.index);
    const join = new RegExp(String.raw`path\.(?:join|resolve)\(\s*${name}\s*,\s*(?:['"]([^'"/]+)['"]|(?:([A-Za-z_$][\w$]*)\.)?([A-Z][A-Z0-9_]*)\s*[,)])`, 'g');
    for (const m of text.matchAll(join)) {
      const last = sets.findLast((i) => i < m.index);
      if (!held.some((h) => h[1] === v && h.index === last)) continue;
      out.push({ name: m[1] ?? resolveConst(text, file, m[2], m[3]), shown: m[1] ?? m[3], rel, line: text.slice(0, m.index).split('\n').length });
    }
  }
  return out;
}

/** What is wrong, one line each with the way out; [] when nothing is. A constant that cannot be read is a problem. */
function problemsOf(scripts, classify = FAM.classify) {
  return scripts
    .flatMap(joinsOf)
    .filter((j) => !(j.name && (classify(j.name, false) ?? classify(j.name, true))))
    .map((j) => `plugin/scripts/orchestrator/${j.rel}:${j.line}: ${j.shown} is written in the data folder but not in the register; add a family with a trust mark to lib/store/families.js`);
}

const script = (text) => [{ file: path.join(ORCH, 'lib', 'gate36.js'), text }];
/** The lines of packageBuild.js as AG-HOST-SETUP-1 first committed them (544ad805d). */
const ORIGINAL = "const data = path.resolve(projectRoot, dataFolder);\nconst backupRoot = path.join(data, 'antigravity', 'backups');\n";
/** The register as it was then: no antigravity family. */
const before = (name, isDir) => {
  const f = FAM.classify(name, isDir);
  return f?.name === 'antigravity-package' ? null : f;
};

test('red on the original: the antigravity folder with no family fails, with file, line and the way out', () => {
  assert.deepEqual(problemsOf(script(ORIGINAL), before), [
    'plugin/scripts/orchestrator/lib/gate36.js:2: antigravity is written in the data folder but not in the register; add a family with a trust mark to lib/store/families.js',
  ]);
  assert.deepEqual(problemsOf(script(ORIGINAL)), [], 'the same lines pass with the family registered');
});

test('red on the other forms: a dataFolder() call, a fallback, a constant name, an unreadable constant', () => {
  for (const text of [
    "const d = require('./queueConfig.js').dataFolder();\nfs.mkdirSync(path.join(d, 'gate36-new'));",
    "const d = given ?? QC.dataFolder();\npath.join(d, 'gate36-new', 'x');",
    "const NEW = 'gate36-new';\nlet d;\nd = dataFolder();\npath.join(d, NEW);",
    'const d = dataFolder();\npath.join(d, NOWHERE_DEFINED);',
  ])
    assert.equal(problemsOf(script(text)).length, 1, text);
});

test('near misses pass: a registered name, another folder, a folder inside a family, a longer variable name', () => {
  for (const text of [
    "const data = dataFolder();\npath.join(data, 'queue.json');",
    "const data = path.resolve(projectRoot, 'dist');\npath.join(data, 'gate36-new');",
    "const logs = path.join(dataFolder(), 'gate-logs');\npath.join(logs, 'gate36-new');",
    "const data = dataFolder();\npath.join(metadata, 'gate36-new');",
    "let dir = dataFolder();\ndir = path.join(root, '.git');\npath.join(dir, 'commondir');",
  ])
    assert.deepEqual(problemsOf(script(text)), [], text);
});

test('every orchestrator script passes, and the scan still sees the join it was made for', () => {
  const scripts = readScripts();
  const seen = scripts.flatMap(joinsOf);
  assert.ok(seen.some((j) => j.name === 'antigravity' && j.rel === 'lib/clients/antigravity/packageBuild.js'), 'the scan no longer sees the antigravity join');
  assert.deepEqual(problemsOf(scripts), []);
});
