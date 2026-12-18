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
// Run: node --test tests/guards/gate-34.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TESTS = path.join(REPO, 'tests');
const HARNESS = path.join('tests', 'orchestrator', '__tests__', 'redteam', 'hooks.ts');

/** Repo-relative path:line of a statement that may select a deny without isHeld, with the reason. Empty today. */
const EXCEPTIONS = new Map([]);

/** The deny selection: a hook output's permissionDecision compared to 'deny'. */
const DENY_PICK = /permissionDecision\s*===?\s*['"`]deny['"`]/;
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
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(\/\/|\*)/.test(lines[i]) || !DENY_PICK.test(lines[i])) continue;
    if (!HELD_AWARE.test(statementAt(lines, i))) hits.push(i + 1);
  }
  return hits;
}

/** Test files (and the harness) under tests/ that run hooks through the red team harness. */
function harnessUsers() {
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
  return out;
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
