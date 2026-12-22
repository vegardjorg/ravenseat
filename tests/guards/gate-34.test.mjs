// Gate GATE-34: a held ask read as a hard deny. Under the shipped no-dialog default (NO-DIALOG-1, lib/noDialog.js) a
// hook's ask comes back as permissionDecision 'deny' with a reason that starts "Held (<rule>):" or "Held:". A red team
// test that picks "the deny" out of the hook outputs to prove a refusal, without excluding the held ask, passes when the
// guard only asks: the refusal it claims to prove may be gone. TEST-REDTEAM-GAPS-1 (L1) found exactly that in
// tests/orchestrator/__tests__/redteam/rt18-push-hook.test.ts:35 (the forced-push case, before 76267f423).
//
// The rule: in every test file that runs hooks through the red team harness (imports redteam/hooks, whose default is
// dialog 'off'), a statement that selects an output by `permissionDecision === 'deny'` must also name isHeld (or
// hardDenies, the harness helper that already excludes it) in the same statement. A test that means "held or hard,
// both count" says so with isHeld too (approvalAsk: `.every((o) => isHeld(...))`). Exceptions: EXCEPTIONS below, one
// reason each (empty today). Static scan of a few files, no process, well under a second.
//
// The same blind spot as an assertion (KS-S68): `expect(d.decision).toBe('deny')` (or toEqual, or on permissionDecision)
// passes on a held ask too, in a test that names none of isHeld, hardDenies or dialog 'on' (where an ask stays an ask).
// The 20 such lines from before are counted per file in DECISION_BASELINE; one more is red, and one fewer until the
// entry is lowered.
//
// Not caught: toMatchObject({ decision: 'deny' }), a helper of another name, and an assertion over several lines.
//
// Run: node --test tests/guards/gate-34.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import NS from '../../plugin/scripts/orchestrator/lib/nodeSafetyLint.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TESTS = path.join(REPO, 'tests');
const HARNESS = path.join('tests', 'orchestrator', '__tests__', 'redteam', 'hooks.ts');

/** Repo-relative path:line of a statement that may select a deny without isHeld, with the reason. Empty today. */
const EXCEPTIONS = new Map([]);

/**
 * Per red team test file: the lines that expect a 'deny' decision without telling a held ask apart. Only shrinks: a count
 * under its entry is red too, so a new such line cannot take the place of a fixed one.
 */
const RT = 'tests/orchestrator/__tests__/redteam';
const DECISION_BASELINE = {
  [`${RT}/approvalAsk.test.ts`]: 10,
  [`${RT}/permissionRules.test.ts`]: 6,
  [`${RT}/rt32-private-read.test.ts`]: 3,
  [`${RT}/rt34-new-surfaces.test.ts`]: 1,
};

/** The deny selection: a hook output's permissionDecision compared to 'deny', either way round. */
const DENY_PICK = /permissionDecision\s*===?\s*['"`]deny['"`]|['"`]deny['"`]\s*===?\s*[\w$.?]*permissionDecision\b/;
/** An assertion that a decision is a deny (`.not.toBe` is not one). */
const DENY_EXPECT = /\b(?:decision|permissionDecision)\b[^;]*\)\.to(?:Be|Equal|StrictEqual)\(\s*['"`]deny['"`]/;
const DIALOG_ON = /\bdialog:\s*['"`]on['"`]/;
/** What tells a held ask from a hard deny in the same statement. */
const HELD_AWARE = /\bisHeld\b|\bhardDenies\b|\bHeld\b/;

/** The statement that starts on line i: that line and the next ones up to the first that ends it (at most 6 lines). */
function statementAt(lines, i) {
  const out = [];
  for (let j = i; j < lines.length && j < i + 6; j++) {
    out.push(lines[j]);
    if (/[;{]\s*$|^\s*\}\)?;?\s*$/.test(lines[j])) break;
  }
  return out.join('\n');
}

/** The lines (1-based) of `src` where a deny is picked out of hook outputs without telling a held ask apart. */
export function heldBlindDenyPicks(src) {
  const lines = src.split(/\r?\n/);
  // The fix is read in code only: isHeld in a comment tells nothing apart.
  const code = NS.blankComments(src).split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(\/\/|\*)/.test(lines[i]) || !DENY_PICK.test(lines[i])) continue;
    if (!HELD_AWARE.test(statementAt(code, i))) hits.push(i + 1);
  }
  return hits;
}

/** The lines (1-based) that expect a deny decision in a test that never tells a held ask from a hard deny. */
function heldBlindDenyExpects(src) {
  const lines = src.split(/\r?\n/);
  const code = NS.blankComments(src).split(/\r?\n/);
  const starts = lines.flatMap((l, i) => (/^\s*(?:it|test)\b/.test(l) ? [i] : []));
  const hits = [];
  lines.forEach((line, i) => {
    if (/^\s*(\/\/|\*)/.test(line) || !DENY_EXPECT.test(line)) return;
    const block = code.slice(starts.findLast((s) => s <= i) ?? 0, starts.find((s) => s > i) ?? lines.length).join('\n');
    if (!HELD_AWARE.test(block) && !DIALOG_ON.test(block)) hits.push(i + 1);
  });
  return hits;
}

/** The files whose lines ({ <repo path>: [line, ...] }) do not match the baseline, over or under, as text. */
function baselineDiffs(hits, baseline) {
  return [...new Set([...Object.keys(baseline), ...Object.keys(hits)])]
    .filter((f) => (hits[f]?.length ?? 0) !== (baseline[f] ?? 0))
    .map((f) => {
      const n = hits[f]?.length ?? 0;
      const max = baseline[f] ?? 0;
      return n > max ? `${f}: lines ${hits[f].join(', ')}, baseline ${max}` : `${f}: ${n} line(s), under its baseline of ${max} (lower or remove the entry)`;
    });
}

let users = null;
/** Test files (and the harness) under tests/ that run hooks through the red team harness. Read once for every test. */
function harnessUsers() {
  if (users) return users;
  const out = [HARNESS];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.test\.(ts|mts|js|mjs)$/.test(e.name)) {
        const src = fs.readFileSync(full, 'utf8');
        const rel = path.relative(REPO, full);
        const inRedteam = path.dirname(rel) === path.dirname(HARNESS);
        if ((inRedteam && /from ['"]\.\/hooks(\.ts|\.js)?['"]/.test(src)) || /from ['"][^'"]*redteam\/hooks(\.ts|\.js)?['"]/.test(src)) out.push(rel);
      }
    }
  };
  walk(TESTS);
  return (users = out);
}

// The reproduction: the forced-push case of rt18-push-hook.test.ts as it was before 76267f423 (TEST-REDTEAM-GAPS-1 L1).
const ORIGINAL_RT18 = [
  "  for (const tool of ['Bash', 'PowerShell']) {",
  "    it(`${tool}: a forced push and a push of another branch are refused through the hook, as a PreToolUse deny with a reason`, () => {",
  "      for (const c of ['git push -f origin main', 'git push origin queue/A']) {",
  "        const deny = outputs(tool, c).find((o) => o.hookSpecificOutput?.permissionDecision === 'deny');",
  "        expect(deny?.hookSpecificOutput, c).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });",
  '      }',
  '    });',
  '  }',
].join('\n');

// The fixed shape (76267f423) and the approvalAsk shape that means "every deny here is held".
const FIXED_RT18 = "        const deny = outputs(tool, c).find((o) => o.hookSpecificOutput?.permissionDecision === 'deny' && !isHeld(o.hookSpecificOutput?.permissionDecisionReason));";
const ALL_HELD = "    expect(d.outputs.filter((o) => o?.permissionDecision === 'deny').every((o) => isHeld(o?.permissionDecisionReason))).toBe(true);";

test('reproduction: the check names the deny pick of rt18 before 76267f423 (held ask read as a hard deny)', () => {
  assert.deepEqual(heldBlindDenyPicks(ORIGINAL_RT18), [4]);
});

test('the fixed rt18 shape, the all-held shape and a toMatchObject shape are not flagged', () => {
  assert.deepEqual(heldBlindDenyPicks(FIXED_RT18), []);
  assert.deepEqual(heldBlindDenyPicks(ALL_HELD), []);
  assert.deepEqual(heldBlindDenyPicks("expect(x).toMatchObject({ permissionDecision: 'deny' });"), []);
  assert.deepEqual(heldBlindDenyPicks("// a comment: permissionDecision === 'deny'"), []);
});

test('the same pick with the sides swapped is flagged', () => {
  assert.deepEqual(heldBlindDenyPicks("const d = outs.find((o) => 'deny' === o?.permissionDecision);"), [1]);
});

test('an expected deny decision is flagged unless its test tells a held ask apart', () => {
  const inTest = (...body) => ["it('refuses', () => {", ...body, '});', "it('next', () => { isHeld(x); });"].join('\n');
  assert.deepEqual(heldBlindDenyExpects(inTest("  expect(decide(p, 'Bash', c).decision, c).toBe('deny');")), [2]);
  assert.deepEqual(heldBlindDenyExpects(inTest("  expect(out?.permissionDecision).toEqual('deny');")), [2]);
  assert.deepEqual(heldBlindDenyExpects(inTest("  expect(d.decision).toBe('deny');", '  expect(hardDenies(d)).not.toEqual([]);')), []);
  assert.deepEqual(heldBlindDenyExpects(inTest("  const d = push(p, c, { dialog: 'on' });", "  expect(d.decision).toBe('deny');")), []);
  assert.deepEqual(heldBlindDenyExpects(inTest("  expect(d.decision).not.toBe('deny');", "  // expect(d.decision).toBe('deny')")), []);
});

test('a word in a comment is not the fix: isHeld, hardDenies or dialog on there still leaves the line flagged', () => {
  assert.deepEqual(heldBlindDenyPicks("const d = outs.find((o) => o.permissionDecision === 'deny'); // isHeld is not needed"), [1]);
  assert.deepEqual(heldBlindDenyPicks("const d = outs.find((o) => o.permissionDecision === 'deny' /* hardDenies */);"), [1]);
  const expects = (note) => heldBlindDenyExpects(["it('refuses', () => {", note, "  expect(d.decision).toBe('deny');", '});'].join('\n'));
  assert.deepEqual(expects('  // isHeld is checked elsewhere'), [3]);
  assert.deepEqual(expects("  /* as with dialog: 'on' */"), [3]);
  assert.deepEqual(expects('  expect(d.reason).toMatch(/^Held /); // a held ask'), []);
});

test('the baseline holds both ways: one line more, one fixed and a file that is gone are all named', () => {
  assert.deepEqual(baselineDiffs({ a: [3, 9], b: [] }, { a: 2 }), []);
  assert.deepEqual(baselineDiffs({ a: [3, 9, 12] }, { a: 2 }), ['a: lines 3, 9, 12, baseline 2']);
  assert.deepEqual(baselineDiffs({ b: [4] }, {}), ['b: lines 4, baseline 0']);
  assert.deepEqual(baselineDiffs({ a: [9] }, { a: 2 }), ['a: 1 line(s), under its baseline of 2 (lower or remove the entry)']);
  assert.deepEqual(baselineDiffs({}, { a: 2 }), ['a: 0 line(s), under its baseline of 2 (lower or remove the entry)']);
});

test('no red team harness test adds an expected deny decision that a held ask would also pass', () => {
  const hits = Object.fromEntries(
    harnessUsers().map((rel) => [rel.split(path.sep).join('/'), heldBlindDenyExpects(fs.readFileSync(path.join(REPO, rel), 'utf8'))]),
  );
  const over = baselineDiffs(hits, DECISION_BASELINE);
  assert.deepEqual(over, [], `decision 'deny' is also what a held ask gives under the no-dialog default. Add expect(hardDenies(d)).not.toEqual([]) (redteam/hooks.ts), or expect isHeld(...) when a held ask is meant: ${over.join('; ')}`);
});

test('the scan reaches the red team harness users (rt18 among them)', () => {
  const files = harnessUsers().map((f) => f.split(path.sep).join('/'));
  assert.ok(files.includes('tests/orchestrator/__tests__/redteam/rt18-push-hook.test.ts'), files.join(', '));
});

test('no red team harness test picks a deny out of the hook outputs without telling a held ask from a hard deny', () => {
  const found = [];
  for (const rel of harnessUsers()) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    for (const line of heldBlindDenyPicks(src)) {
      const key = `${rel.split(path.sep).join('/')}:${line}`;
      if (!EXCEPTIONS.has(key)) found.push(key);
    }
  }
  assert.deepEqual(
    found,
    [],
    `a deny picked by permissionDecision === 'deny' without isHeld (or hardDenies): under the no-dialog default a held ask is a deny too, so the test passes when the guard only asks. Add && !isHeld(<reason>) or use hardDenies(): ${found.join(', ')}`,
  );
});
