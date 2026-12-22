// Gate GATE-35: a child env spread from process.env that sets only QUEUE_ROOT. In queueConfig.js QUEUE_CONFIG,
// QUEUE_FOLDER and QUEUE_TIME_LOG win over QUEUE_ROOT, so a child started with `{ ...process.env, QUEUE_ROOT: temp }`
// from a shell (or a track) that has one of them set still writes into that real queue, not into the temp project.
// AUDIT-1812C-BOARDQA-1 found it in tools/board-qa/qa.mjs (then line 181, `const env = { ...process.env, QUEUE_ROOT:
// project }`) and twice in tools/board-qa/seed-demo.mjs; the fix drops every QUEUE_* key before setting QUEUE_ROOT.
//
// How: every source file outside the test folders is scanned for a site that sets QUEUE_ROOT in an object (`QUEUE_ROOT:`,
// `env.QUEUE_ROOT =`, `env['QUEUE_ROOT'] =`). A site whose surrounding lines read process.env is red unless those lines
// drop the QUEUE_* keys (a /^QUEUE_/ filter or startsWith('QUEUE_')), or set or delete all three keys that win over
// QUEUE_ROOT. The reproduction (the original lines from 7510f75e7) is kept below and must be flagged.
// Static, no child process, no network: a directory walk and a regex, well under a second.
//
// Run: node --test tests/guards/gate-35.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import NS from '../../plugin/scripts/orchestrator/lib/nodeSafetyLint.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The keys that win over QUEUE_ROOT in queueConfig.js: a child that inherits one of them writes where it points. */
const WINNERS = ['QUEUE_CONFIG', 'QUEUE_FOLDER', 'QUEUE_TIME_LOG'];

/**
 * Known sites that set QUEUE_ROOT on a process.env spread on purpose, each with its reason. Key: repo-relative path and
 * the trimmed line text (not the line number, so an edit above it does not break the list).
 */
const EXCEPTIONS = new Map([
  [
    'plugin/scripts/orchestrator/cli/planCheck.mjs|env: { ...process.env, QUEUE_ROOT: MAIN_TREE },',
    'the plan backup points at the real main tree on purpose, not at an isolated temp root: an inherited QUEUE_* path names the same real queue',
  ],
]);

const ROOTS = ['plugin', 'scripts', 'tools', 'bench', 'eslint-rules'];
// .queue: the queue's data folder. Receive makes and deletes copies of the repo in it (clean-gate) while this test runs.
const SKIP_DIRS = new Set(['node_modules', '.git', '.queue', 'tests', '__tests__', 'fixtures', 'test', '.cache']);
const SOURCE = /\.(mjs|cjs|js)$/;
const TEST_FILE = /\.(test|spec)\.(mjs|cjs|js)$/;

function* sourceFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* sourceFiles(full);
    } else if (SOURCE.test(e.name) && !TEST_FILE.test(e.name)) yield full;
  }
}

/** A line that sets QUEUE_ROOT in an object (process.env.QUEUE_ROOT = … mutates the own env and is not this class). */
const SETS_ROOT = /(?<![\w.])QUEUE_ROOT\s*:|(?<!process\.env)\.QUEUE_ROOT\s*=(?!=)|\[\s*['"]QUEUE_ROOT['"]\s*\]\s*=(?!=)/;
const DROPS_QUEUE_KEYS = /\/\^QUEUE_\/|startsWith\(\s*['"]QUEUE_['"]\s*\)/;

/**
 * The sites in `text` that set QUEUE_ROOT on an env read from process.env while a key that wins over it can still come
 * through. Each: { line (1-based), text }. The window is 15 lines before and 10 after the site: the copy and its
 * filter sit next to the override in every shape seen (qa.mjs cleanEnv, seed-demo.mjs ENV, demoMode demoVariables).
 * The fix is read in code only: a comment that names the filter or a key drops nothing.
 */
function leakySites(text) {
  if (!text.includes('QUEUE_ROOT')) return [];
  const lines = text.split(/\r?\n/);
  const code = NS.blankComments(text).split(/\r?\n/);
  const out = [];
  lines.forEach((line, i) => {
    if (!SETS_ROOT.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) return;
    const near = (all) => all.slice(Math.max(0, i - 15), i + 11).join('\n');
    if (!/process\.env/.test(near(lines))) return;
    const win = near(code);
    if (DROPS_QUEUE_KEYS.test(win)) return;
    const covered = WINNERS.every((k) => new RegExp(`(?<![\\w.])${k}\\s*:|delete\\s+[\\w.]+\\.${k}\\b|\\.${k}\\s*=(?!=)`).test(win));
    if (covered) return;
    out.push({ line: i + 1, text: line.trim() });
  });
  return out;
}

test('reproduction: the original board QA lines (7510f75e7, AUDIT-1812C-BOARDQA-1) are flagged', () => {
  const qa = ['async function startBoard() {', '  const env = { ...process.env, QUEUE_ROOT: project };', '}'].join('\n');
  const seed = "  const r = spawnSync(cmd, args, { cwd: DEMO, encoding: 'utf8', env: { ...process.env, QUEUE_ROOT: DEMO }, ...opts });";
  const assigned = ['const env = { ...process.env };', 'env.QUEUE_ROOT = temp;'].join('\n');
  assert.equal(leakySites(qa).length, 1);
  assert.equal(leakySites(seed).length, 1);
  assert.equal(leakySites(assigned).length, 1);
});

test('the fixed shapes pass: QUEUE_* dropped first, or every winning key set explicitly', () => {
  const fixed = [
    'function cleanEnv(root) {',
    '  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^QUEUE_/i.test(k)));',
    "  return { ...env, QUEUE_ROOT: root, DISABLE_UPDATES: '1' };",
    '}',
  ].join('\n');
  const explicit = 'const env = { ...process.env, QUEUE_ROOT: r, QUEUE_CONFIG: c, QUEUE_FOLDER: f, QUEUE_TIME_LOG: t };';
  const deleted = ['const env = { ...process.env, QUEUE_ROOT: r };', 'delete env.QUEUE_CONFIG;', 'delete env.QUEUE_FOLDER;', 'delete env.QUEUE_TIME_LOG;'].join('\n');
  const noSpread = 'const env = { PATH: p, QUEUE_ROOT: r };';
  for (const t of [fixed, explicit, deleted, noSpread]) assert.deepEqual(leakySites(t), [], t);
});

test('a comment that names the filter or the winning keys is not the fix', () => {
  const leak = 'const env = { ...process.env, QUEUE_ROOT: r };';
  for (const note of ["// drop them with startsWith('QUEUE_')", '/* filter: !/^QUEUE_/i.test(k) */', '// QUEUE_CONFIG: a, QUEUE_FOLDER: b, QUEUE_TIME_LOG: c'])
    assert.equal(leakySites(`${note}\n${leak}`).length, 1, note);
});

test('queueConfig.js still lets QUEUE_CONFIG, QUEUE_FOLDER and QUEUE_TIME_LOG win over QUEUE_ROOT (the reason for this gate)', () => {
  const src = fs.readFileSync(path.join(REPO, 'plugin', 'scripts', 'orchestrator', 'lib', 'queueConfig.js'), 'utf8');
  for (const k of WINNERS) assert.match(src, new RegExp(`env\\.${k} \\?\\?`), `${k} no longer overrides in queueConfig.js: revisit WINNERS`);
});

test('a leaky line in a gate copy under scripts/.queue is not read, one in an ordinary file under scripts/ is (GATE-35-SCRATCH-1)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-35-'));
  try {
    const leaky = 'const env = { ...process.env, QUEUE_ROOT: temp };\n';
    for (const p of ['scripts/.queue/clean-gate/copy/a.mjs', 'scripts/orchestrator/b.mjs']) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), leaky);
    }
    const found = [...sourceFiles(path.join(dir, 'scripts'))].filter((f) => leakySites(fs.readFileSync(f, 'utf8')).length);
    assert.deepEqual(found.map((f) => path.relative(dir, f).split(path.sep).join('/')), ['scripts/orchestrator/b.mjs']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no source file sets QUEUE_ROOT on a process.env copy that still carries QUEUE_CONFIG, QUEUE_FOLDER or QUEUE_TIME_LOG', () => {
  const found = [];
  const usedExceptions = new Set();
  for (const root of ROOTS) {
    for (const file of sourceFiles(path.join(REPO, root))) {
      const rel = path.relative(REPO, file).split(path.sep).join('/');
      for (const s of leakySites(fs.readFileSync(file, 'utf8'))) {
        const key = `${rel}|${s.text}`;
        if (EXCEPTIONS.has(key)) usedExceptions.add(key);
        else found.push(`${rel}:${s.line}: ${s.text}`);
      }
    }
  }
  for (const f of fs.readdirSync(REPO)) {
    if (!SOURCE.test(f) || TEST_FILE.test(f)) continue;
    for (const s of leakySites(fs.readFileSync(path.join(REPO, f), 'utf8'))) found.push(`${f}:${s.line}: ${s.text}`);
  }
  assert.deepEqual(
    found,
    [],
    'A child env spread from process.env sets QUEUE_ROOT but keeps an inherited QUEUE_CONFIG, QUEUE_FOLDER or QUEUE_TIME_LOG, ' +
      'which win over QUEUE_ROOT and send the writes into a real queue. Drop the QUEUE_* keys first ' +
      '(Object.entries(process.env).filter(([k]) => !/^QUEUE_/i.test(k))), or add the site to EXCEPTIONS with a reason.',
  );
  const stale = [...EXCEPTIONS.keys()].filter((k) => !usedExceptions.has(k));
  assert.deepEqual(stale, [], 'EXCEPTIONS entries that no longer match a site: remove them');
});
