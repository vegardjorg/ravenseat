// Gate INSP-33 (end-to-end part): `gates.mjs --precheck` writes the first error line of a red check into its gate row,
// so the inspection queue sees which failure it was (the unit part and the history: precheckErrorLine.test.mjs).
//
// One smoke run (a second or two): a small git fixture whose precheck is `node --check {file}` on a file with a syntax
// error; the row in the fixture's time log must carry `errors` for the check, and its signature excerpt must not be
// empty.
// REMINDER: the change that wires lib/gatePrecheck.js rowErrors into gates.mjs precheckMode (the KS-S14 WIRE line)
// sets ERRORS_OPEN to null here in the same commit; that turns the assert on. While the gap is open the case says so in
// a diagnostic and returns, so it never throws (a todo that throws prints a failure block CI reads as the red,
// tests/guards/todoQuietInTap.test.mjs).
// TEST-WINHIDE-GAPS-1: the gap is closed (ERRORS_OPEN null), so the case is no todo any more: its dead todo option made
// todoQuietInTap.test.mjs run this whole file a second time. Every spawn here passes windowsHide (node --test run alone
// has no hide preload).
//
// Run: node --test tests/guards/precheckErrorLineE2e.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATES = path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'gates.mjs');
const require = createRequire(import.meta.url);
const FS = require(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'failureSignature.js'));

const ERRORS_OPEN = null;

/** The parent's env without GIT_*, HOME and RAVENSEAT_* (the child must not read the parent's repo or track). */
function scrubbedEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|RAVENSEAT_|QUEUE_)/i.test(k) || /^HOME$/i.test(k) || k === 'NODE_TEST_CONTEXT') continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

test('a red precheck run logs the first error line of the check in its gate row', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ravenseat-insp33-'));
  const timeLog = `${root}-times.jsonl`;
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(timeLog, { force: true });
  });
  const env = scrubbedEnv({ QUEUE_ROOT: root, QUEUE_CONFIG: path.join(root, 'queue.config.json'), QUEUE_TIME_LOG: timeLog });
  const git = (...a) => spawnSync('git', ['-C', root, ...a], { encoding: 'utf8', env, windowsHide: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'test');
  fs.writeFileSync(
    path.join(root, 'queue.config.json'),
    JSON.stringify({ baseBranch: 'main', gates: { quick: [], full: [], precheck: [{ name: 'syntax', command: 'node --check {file}', files: ['*.js'] }] } }),
  );
  fs.writeFileSync(path.join(root, 'ok.js'), 'const a = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('checkout', '-q', '-b', 'queue/X');
  fs.writeFileSync(path.join(root, 'bad.js'), 'const b = ;\n');

  const r = spawnSync(process.execPath, [GATES, '--precheck'], { cwd: root, encoding: 'utf8', env, timeout: 60_000, windowsHide: true });
  assert.equal(r.status, 1, `the precheck is not red on a syntax error:\n${r.stdout}\n${r.stderr}`);
  const rows = fs.readFileSync(timeLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const row = rows.find((x) => x.event === 'gate' && x.kind === 'precheck');
  assert.ok(row, 'no precheck row in the time log');
  const [occ] = FS.fromGateRow(row);
  const logged = typeof row.errors?.syntax === 'string' && row.errors.syntax.trim() !== '' && occ?.excerpt !== '';
  const say = logged
    ? `the precheck row names its error ("${occ.excerpt}"): set ERRORS_OPEN to null, so the case guards gates.mjs`
    : 'open gap (INSP-33): the precheck row has no errors, so every red of a check is one signature';
  t.diagnostic(say);
  if (ERRORS_OPEN) return;
  assert.ok(logged, `row errors: ${JSON.stringify(row.errors ?? null)}, excerpt: "${occ?.excerpt ?? ''}"`);
  assert.match(occ.excerpt, /SyntaxError|Unexpected token/);
});
