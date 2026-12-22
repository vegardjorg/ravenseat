// Gate INSP-30: no node:test todo case under tests/guards throws. A todo that throws keeps node's exit code 0, but its
// failure block still prints. In CI (Node 22, no TTY) node --test reports in TAP, and the block holds a line
// `error: '<message>'`; the CI signature picker (lib/failureSignature.js ciExcerpt, the generic `error:` pattern in
// orchestratorHelp.firstErrorLine) read that line as the cause of every red "Run npm test", whatever really failed.
// Seen 8 times in CI from 12.12 to 14.12 as `error: 'removals: []'`: the F-216 todo case in worktreeCanonicalPath.test.mjs.
//
// An end-to-end smoke (one node --test child, a second or so): it runs only the guard files that use a todo, in TAP,
// and checks that (1) no todo case reports `not ok`, and (2) the CI excerpt of that output names no `error:` line.
// A todo case that needs to say an open gap out loud uses t.diagnostic and returns, and asserts only once the gap is
// closed (see the F216_OPEN switch in worktreeCanonicalPath.test.mjs).
//
// Run: node --test tests/guards/todoQuietInTap.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const SELF = path.basename(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { ciExcerpt } = require(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'failureSignature.js'));

/** The guard files (not this one) that declare a todo case. */
function todoFiles() {
  return fs
    .readdirSync(HERE)
    .filter((f) => f.endsWith('.test.mjs') && f !== SELF)
    .filter((f) => /\btodo\s*:|\.todo\s*\(/.test(fs.readFileSync(path.join(HERE, f), 'utf8')))
    .sort()
    .map((f) => path.join('tests', 'guards', f));
}

/** The parent's env without GIT_*, HOME and RAVENSEAT_* (the child must not read the parent's repo or track). */
function scrubbedEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|RAVENSEAT_)/i.test(k) || /^HOME$/i.test(k) || k === 'NODE_TEST_CONTEXT') continue;
    env[k] = v;
  }
  return env;
}

test('a todo case in the guard tests prints no failure block in TAP, so CI never reads it as the red', (t) => {
  const files = todoFiles();
  if (!files.length) {
    t.diagnostic('no guard file declares a todo case');
    return;
  }
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: REPO,
    encoding: 'utf8',
    env: scrubbedEnv(),
    timeout: 60_000,
    windowsHide: true,
  });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  assert.equal(r.status, 0, `the guard files with a todo case are red on their own:\n${out.slice(-2000)}`);
  const thrown = out.split(/\r?\n/).filter((l) => /^\s*not ok \d+ - .*# TODO\b/.test(l));
  assert.deepEqual(thrown, [], 'a todo case threw: return after t.diagnostic while the gap is open, assert only once it is closed');
  const excerpt = ciExcerpt(out);
  assert.ok(!/^error:/i.test(excerpt), `the CI signature of this green output would be "${excerpt}"`);
});

// TEST-WINHIDE-GAPS-1: `npm run test:guards` runs node --test outside vitest, so no vitest config adds the hide preload.
// runGuards passes it on itself (test-phases.mjs guardsSpawnOptions), and every spawn in the files below passes
// windowsHide: true, so a guard run alone (node --test <file>) opens no console window either.
const HW = require(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'hideWindows.cjs'));

test('the node --test child of test:guards gets windowsHide and the hide preload on Windows, nothing else elsewhere', async () => {
  const { guardsSpawnOptions } = await import(pathToFileURL(path.join(REPO, 'scripts', 'test-phases.mjs')).href);
  const win = guardsSpawnOptions({ PATH: 'p', NODE_OPTIONS: '--max-old-space-size=4096' }, 'win32');
  assert.equal(win.windowsHide, true);
  assert.equal(win.env.PATH, 'p');
  assert.ok(win.env.NODE_OPTIONS.startsWith('--max-old-space-size=4096 '), win.env.NODE_OPTIONS);
  assert.ok(win.env.NODE_OPTIONS.includes(`--require "${HW.PRELOAD}"`), win.env.NODE_OPTIONS);
  const off = guardsSpawnOptions({ RAVENSEAT_HIDE_WINDOWS: 'off' }, 'win32');
  assert.equal(off.env.NODE_OPTIONS, undefined);
  // node-options-ok: the empty value is the input under test, no child is started with it
  const linux = guardsSpawnOptions({ NODE_OPTIONS: '' }, 'linux');
  assert.equal(linux.env.NODE_OPTIONS, '');
  assert.equal(linux.windowsHide, true);
});

/** The text of each spawn/spawnSync call in src (from the name to its closing parenthesis). */
function spawnCalls(src) {
  const calls = [];
  const re = new RegExp(String.raw`\bspawn(?:Sync)?\(`, 'g');
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (; end < src.length; end++) {
      if (src[end] === '(') depth++;
      else if (src[end] === ')' && --depth === 0) break;
    }
    calls.push(src.slice(m.index, end + 1));
  }
  return calls;
}

test('every spawn in the windows-hide files passes windowsHide: true', () => {
  const files = [
    'scripts/test-phases.mjs',
    'tests/guards/pluginPayload.test.mjs',
    'tests/guards/precheckErrorLineE2e.test.mjs',
    'tests/guards/todoQuietInTap.test.mjs',
    'tests/orchestrator/__tests__/heavyFlow.test.ts',
  ];
  const bare = [];
  let seen = 0;
  for (const f of files) {
    for (const call of spawnCalls(fs.readFileSync(path.join(REPO, f), 'utf8'))) {
      seen++;
      if (!/windowsHide:\s*true/.test(call) && !/guardsSpawnOptions\(\)/.test(call)) bare.push(`${f}: ${call.split('\n')[0]}`);
    }
  }
  assert.ok(seen >= 10, `only ${seen} spawn calls found: the scan no longer reads these files`);
  assert.deepEqual(bare, [], 'a spawn without windowsHide: true opens a console window on Windows');
  const sample = "spawnSync('git', ['f(x)'], { windowsHide: true })";
  assert.deepEqual(spawnCalls(`a; ${sample}; b()`), [sample]);
});
