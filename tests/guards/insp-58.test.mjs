// Gate INSP-58 (irregular whitespace, signature 91c65fe62cd0): a literal invisible character in source (a U+FEFF BOM
// in a regex that strips one, a no-break space in a comment or a template) is red in npm run lint (ESLint
// no-irregular-whitespace). Seen 7 times in 6 tasks, 16.12 to 17.12 (B7-BOM-SETUP-SAFETY, B7-SETTINGS-PRUNE-PERMS,
// B7-TIDY-SWEEP-SAFE, AUD-B4-1, FRICTION-SMALL-1), after G-19 (INSP-31) and G-39 (INSP-51) already recorded the lint
// gate: the gate stops it every time, the cost is the fix round. The guard chosen is an instruction line (in the KS-S49
// report): write such a character as its escape (backslash u FEFF, backslash u 00A0) or String.fromCharCode, never
// literally. Why it recurs: a Write or Edit tool input is JSON, so a single-backslash escape typed there arrives in the
// file as the character itself (KS-S49 did it in this very comment); type the backslash twice. This file pins that the
// repo's lint config keeps the rule at error without a skip, so the instruction and the gate agree.
//
// In process (the ESLint class, calculateConfigForFile on a path that need not exist): no process, no file written.
// Run: node --test tests/guards/insp-58.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'insp58Repro.js');
const RULE = 'no-irregular-whitespace';
const eslint = new ESLint({ cwd: REPO });

// TEST-SPEED-CLEAN-1: the lintText runs of a literal BOM and no-break space (red) and their escapes (green) were removed:
// they tested ESLint's own built-in rule, not this repo. What is the repo's own choice is pinned below: the rule is at
// error for plugin code, and none of its skip options lets the three literal forms (in a regex, a comment, a template)
// through.
test('the rule is at error for plugin code in eslint.config.js, with no skip for comments, templates or regexes', async () => {
  const cfg = await eslint.calculateConfigForFile(FILE);
  const [level, opts = {}] = [].concat(cfg?.rules?.[RULE] ?? [0]);
  assert.ok(level === 2 || level === 'error', `${RULE} is at ${JSON.stringify(level)}, not error`);
  for (const skip of ['skipComments', 'skipTemplates', 'skipRegExps'])
    assert.notEqual(opts[skip], true, `${RULE} has ${skip}: a literal invisible character there would pass lint`);
});
