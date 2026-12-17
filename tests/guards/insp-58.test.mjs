// Gate INSP-58 (irregular whitespace, signature 91c65fe62cd0): a literal invisible character in source (a U+FEFF BOM
// in a regex that strips one, a no-break space in a comment or a template) is red in npm run lint (ESLint
// no-irregular-whitespace). Seen 7 times in 6 tasks, 16.12 to 17.12 (B7-BOM-SETUP-SAFETY, B7-SETTINGS-PRUNE-PERMS,
// B7-TIDY-SWEEP-SAFE, AUD-B4-1, FRICTION-SMALL-1), after G-19 (INSP-31) and G-39 (INSP-51) already recorded the lint
// gate: the gate stops it every time, the cost is the fix round. The guard chosen is an instruction line (in the KS-S49
// report): write such a character as its escape (backslash u FEFF, backslash u 00A0) or String.fromCharCode, never
// literally. Why it recurs: a Write or Edit tool input is JSON, so a single-backslash escape typed there arrives in the
// file as the character itself (KS-S49 did it in this very comment); type the backslash twice. This file pins that the
// repo's lint config stays red on the literal forms and green on the escapes, so the instruction and the gate agree.
//
// In process (the ESLint class, lintText on a path that need not exist): no process, no file written. This file holds no
// literal irregular character itself: each is built from its code point.
// Run: node --test tests/guards/insp-58.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'insp58Repro.js');
const RULE = 'no-irregular-whitespace';
const BOM = String.fromCharCode(0xfeff);
const NBSP = String.fromCharCode(0xa0);
const eslint = new ESLint({ cwd: REPO });

async function errorsOf(text) {
  const [res] = await eslint.lintText(text, { filePath: FILE });
  return res.messages.filter((m) => m.ruleId === RULE && m.severity === 2);
}

// The failures as they were written, and the same code fixed with the escape.
const CASES = [
  { what: 'a BOM strip with a literal BOM in the regex', red: `const strip = (t) => t.replace(/^${BOM}/, '');\n`, green: "const strip = (t) => t.replace(/^\\uFEFF/, '');\n" },
  { what: 'a no-break space in a comment', red: `// the${NBSP}owner line\nconst x = 1;\n`, green: '// the owner line\nconst x = 1;\n' },
  { what: 'a no-break space in a template', red: `const line = (n) => \`${NBSP}\${n} tasks\`;\n`, green: 'const line = (n) => `\\u00A0${n} tasks`;\n' },
];

test('red: each literal invisible character is an error of the repo lint config', async () => {
  for (const c of CASES) {
    const errs = await errorsOf(`'use strict';\n${c.red}module.exports = {};\n`);
    assert.equal(errs.length, 1, `${c.what}: expected one ${RULE} error, got ${JSON.stringify(errs)}`);
    assert.match(errs[0].message, /Irregular whitespace not allowed/);
  }
});

test('green: the escaped forms pass', async () => {
  for (const c of CASES) assert.deepEqual(await errorsOf(`'use strict';\n${c.green}module.exports = {};\n`), [], c.what);
});

test('the rule is at error for plugin code in eslint.config.js', async () => {
  const cfg = await eslint.calculateConfigForFile(FILE);
  const level = [].concat(cfg?.rules?.[RULE] ?? [0])[0];
  assert.ok(level === 2 || level === 'error', `${RULE} is at ${JSON.stringify(level)}, not error`);
});
