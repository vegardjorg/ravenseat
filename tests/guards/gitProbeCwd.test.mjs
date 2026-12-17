// Gate GATE-26 (git probe cwd): a test that reads the exit status of `spawnSync('git', [...])` must run git in its
// test repo (a `cwd` option or `-C <dir>`). Without it git runs in the real repo (the cwd of the test runner), does not
// know the test repo's shas and exits 128, so `.status).not.toBe(0)` passes whatever the code under test did: a test
// that cannot fail. Seen in TEST-P0-1 at tests/orchestrator/__tests__/redteam/mergeTipLock.test.ts:91 (before
// b3ea06a44): `expect(spawnSync('git', ['merge-base', '--is-ancestor', late, 'main']).status).not.toBe(0);`.
//
// How: scan the test files (tests/, plugin/**/__tests__) for spawnSync('git', <array literal>, <options>?) whose
// status is read, inline (`spawnSync(...).status`) or through a variable (`const r = spawnSync(...)`, then
// `r.status`). Such a call is flagged when its text has neither `cwd` nor '-C', and its options are missing or an
// object literal (an options variable may carry cwd, so it is not flagged; a non-literal args list likewise).
// execFileSync is not in scope: it throws on 128, so the test goes red. Pure text scan: no process, no git.
//
// Run: node --test tests/guards/gitProbeCwd.test.mjs
// Red first (GATE-26 criterion 4, command and result line of both runs):
//   red, with the ORIGINAL probe still in mergeTipLock.test.ts: `node --test tests/guards/gitProbeCwd.test.mjs`
//     -> `ℹ tests 3` `ℹ pass 2` `ℹ fail 1` (the scan test names mergeTipLock.test.ts:91)
//   green, after b3ea06a44: `node --test tests/guards/gitProbeCwd.test.mjs` -> `ℹ tests 3` `ℹ pass 3` `ℹ fail 0`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOTS = ['tests', 'plugin'];
const EXT = /\.(?:test|spec)\.(?:m?[jt]s|cjs)$|[\\/]__tests__[\\/].*\.(?:m?[jt]s|cjs)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);
/** Explicit exceptions, repo-relative with forward slashes, each with its reason. */
const EXCEPTIONS = new Map([
  ['tests/guards/gitProbeCwd.test.mjs', 'this gate: its red fixtures are the bug on purpose'],
]);

const QUOTES = new Set(["'", '"', '`']);

/** The index just past the string that starts at i (quote at src[i]); template `${}` parts are skipped as text. */
function skipString(src, i) {
  const q = src[i];
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue; }
    if (src[j] === q) return j + 1;
    if (q !== '`' && src[j] === '\n') return j + 1;
  }
  return src.length;
}

/** The top-level arguments of the call whose `(` is at open, and the index after its `)`; null when unbalanced. */
function callArgs(src, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length && i < open + 4000; ) {
    const c = src[i];
    if (QUOTES.has(c)) { i = skipString(src, i); continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        args.push(src.slice(start, i).trim());
        return { args: args.filter((a, k) => a !== '' || k < args.length - 1), end: i + 1 };
      }
    } else if (c === ',' && depth === 1) { args.push(src.slice(start, i).trim()); start = i + 1; }
    i++;
  }
  return null;
}

/** Each spawnSync('git', ...) in src whose status is read and that has no cwd and no -C: [{ line, text }]. */
function scanText(src) {
  const out = [];
  const re = /\bspawnSync\(\s*(['"`])git\1/g;
  let m;
  while ((m = re.exec(src))) {
    const open = m.index + m[0].indexOf('(');
    const call = callArgs(src, open);
    if (!call) continue;
    const [, gitArgs = '', opts] = call.args;
    if (!gitArgs.startsWith('[')) continue; // args from a variable: cannot see a -C, not judged
    if (opts !== undefined && opts !== '' && !opts.startsWith('{')) continue; // options from a variable: may carry cwd
    const text = src.slice(m.index, call.end);
    if (/\bcwd\b/.test(text) || /(['"`])-C\1/.test(text)) continue;
    let probe = /^\s*\??\.status\b/.test(src.slice(call.end, call.end + 20));
    if (!probe) {
      const head = src.slice(Math.max(0, m.index - 120), m.index);
      const v = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/.exec(head);
      if (v) probe = new RegExp(`\\b${v[1].replace(/\$/g, '\\$')}\\s*\\??\\.status\\b`).test(src.slice(call.end));
    }
    if (!probe) continue;
    out.push({ line: src.slice(0, m.index).split('\n').length, text: text.replace(/\s+/g, ' ').slice(0, 140) });
  }
  return out;
}

function walk(dir, files) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), files); }
    else if (EXT.test(path.join(dir, e.name))) files.push(path.join(dir, e.name));
  }
}

// The original bug, verbatim (mergeTipLock.test.ts:91 before b3ea06a44), and its fix (the same file, now line 97-98).
const ORIGINAL = "    expect(spawnSync('git', ['merge-base', '--is-ancestor', late, 'main']).status).not.toBe(0);\n";
const FIXED = "    expect(spawnSync('git', ['merge-base', '--is-ancestor', late, 'main'], { cwd: repo, env: gitEnv }).status).toBe(1);\n";

test('red fixtures: the original probe without cwd, and the same through a variable and over lines, are flagged', () => {
  assert.equal(scanText(ORIGINAL).length, 1, 'the TEST-P0-1 probe at mergeTipLock.test.ts:91');
  assert.equal(scanText("const r = spawnSync('git', ['cat-file', '-e', sha], { env });\nexpect(r.status).toBe(0);\n").length, 1);
  assert.equal(scanText("expect(spawnSync(\n  'git',\n  ['rev-parse', '--verify', sha],\n  { encoding: 'utf8' },\n)?.status).not.toBe(0);\n").length, 1);
});

test('green fixtures: cwd, -C, an options variable or no status read are not flagged', () => {
  assert.deepEqual(scanText(FIXED), []);
  assert.deepEqual(scanText("expect(spawnSync('git', ['-C', repo, 'cat-file', '-e', sha]).status).toBe(0);\n"), []);
  assert.deepEqual(scanText("expect(spawnSync('git', ['status'], opts).status).toBe(0);\n"), []);
  assert.deepEqual(scanText("const r = spawnSync('git', ['--version']);\nconsole.log(r.stdout);\n"), []);
  assert.deepEqual(scanText("const r = spawnSync('git', ['log', `${a}..${b}`], {\n  cwd: dir,\n});\nexpect(r.status).toBe(0);\n"), []);
});

test('no test file reads the status of a git probe that runs without its test repo (cwd or -C)', () => {
  const files = [];
  for (const root of ROOTS) walk(path.join(REPO, root), files);
  assert.ok(files.length > 50, `the scan found test files (${files.length})`);
  const found = [];
  for (const file of files) {
    const rel = path.relative(REPO, file).split(path.sep).join('/');
    if (EXCEPTIONS.has(rel)) continue;
    for (const f of scanText(fs.readFileSync(file, 'utf8'))) found.push(`${rel}:${f.line}: ${f.text}`);
  }
  assert.deepEqual(found, [], 'give the git probe the test repo: { cwd: repo } or [\'-C\', repo, ...]; '
    + 'without it git runs in the real repo, exits 128 and the status check passes whatever');
});
