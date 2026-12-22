#!/usr/bin/env node
// =============================================================
// make-index.mjs: orders the optional document index by the plan register (see docs/plan-register.md).
//
// The index file is set in queue.config.json (`indexFile`, default docs/INDEX.md; null turns the feature off). If the file
// does not exist, the script does nothing (exit 0): make a file with an introduction first, and the script fills in the rest.
//
//   node scripts/orchestrator/make-index.mjs            writes INDEX again (only when it has changed)
//   node scripts/orchestrator/make-index.mjs --dry     shows what would change, writes nothing
//   node scripts/orchestrator/make-index.mjs --check    drift check: exit 1 when INDEX does not match the register
//
// The sections (modules), the plan entry lines and new documents come from the register; descriptions are kept verbatim.
// The logic is pure and lives in lib/queueIndex.js. The register and queue are only READ (never written, so no lock):
// queue.mjs writes them atomically, so a reader always sees a whole file.
//
// The register is gitignored and lives in mainTree. When the tool runs from a worktree, it is read from there (same rule as
// queue.mjs); INDEX is written in the tree the script lives in. Without a register (CI, clean clone) --check skips with exit 0.
// Documents git ignores never get an item automatically (the index is tracked, they are not).
// QUEUE_FOLDER overrides the register folder, QUEUE_INDEX_FILE the file that is written and QUEUE_DOC_ROOT the project root
// the paths are relative to (tests).
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const I = require('./lib/queueIndex.js');
const { dataFolder } = require('./lib/queueConfig.js');

// The tree we run in (lib/projectRoot.js); the index is written here, also in a worktree.
const ROOT = require('./lib/projectRoot.js').roots().tree;
const CLI = require('./lib/projectRoot.js').cliCommand();
const FOLDER = dataFolder();
const indexRel = I.indexFile();
if (!process.env.QUEUE_INDEX_FILE && !indexRel) {
  console.log('make-index: the index is turned off (indexFile: null in queue.config.json); skipping.');
  process.exit(0);
}
const INDEX = process.env.QUEUE_INDEX_FILE ?? path.join(ROOT, ...indexRel.split('/'));
// The source paths are relative to the project root.
const DOC_ROOT = process.env.QUEUE_DOC_ROOT ?? ROOT;

const arg = new Set(process.argv.slice(2));
const unknown = [...arg].filter((a) => !['--check', '--dry'].includes(a));
if (unknown.length) {
  console.error(`Unknown option: ${unknown.join(' ')}. Use: make-index.mjs [--dry | --check]`);
  process.exit(2);
}
const check = arg.has('--check');
const dry = arg.has('--dry');

const planFile = path.join(FOLDER, 'plans.json');
if (!fs.existsSync(planFile)) {
  console.log(`make-index: the plan register does not exist (${planFile}); skipping.`);
  process.exit(0);
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const reg = readJson(planFile);
const queueFile = path.join(FOLDER, 'queue.json');
const queue = fs.existsSync(queueFile) ? readJson(queueFile) : {};

if (!fs.existsSync(INDEX)) {
  console.log(`make-index: the index file does not exist (${INDEX}); skipping.`);
  process.exit(0);
}

const ignoredCache = new Map(); // path -> boolean (WINHIDE-2: filled by one batched read, see below)

/** Does git ignore the path? (Without git, or outside a repo: no.) Answered from the batch when it has the path. */
function gitIgnores(filePath) {
  if (ignoredCache.has(filePath)) return ignoredCache.get(filePath);
  try {
    execFileSync('git', ['check-ignore', '-q', '--', filePath], { cwd: DOC_ROOT, stdio: 'ignore', windowsHide: true });
    return true; // exit 0: ignored
  } catch {
    return false; // exit 1 (not ignored) or git missing
  }
}

/**
 * WINHIDE-2: one `git check-ignore -z --stdin` for every path (not one spawn per document). Exit 0: the printed paths
 * are ignored, the rest not; exit 1: none is; anything else (no git): nothing cached, gitIgnores asks per path.
 */
function primeIgnored(paths) {
  const list = [...new Set(paths)].filter((p) => !ignoredCache.has(p));
  if (!list.length) return;
  let out;
  try {
    out = execFileSync('git', ['check-ignore', '-z', '--stdin'], { cwd: DOC_ROOT, input: `${list.join('\0')}\0`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  } catch (e) {
    if (e?.status !== 1) return; // error-ignored: no git or not a repo; the per-path read answers
    out = '';
  }
  const slash = (p) => String(p).replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  const hit = new Set(String(out).split('\0').filter(Boolean).map(slash));
  for (const p of list) ignoredCache.set(p, hit.has(slash(p)));
}

const old = fs.readFileSync(INDEX, 'utf8');
const indexRelPath = path.relative(DOC_ROOT, INDEX).split(path.sep).join('/');
// A dry pass names the existing documents (makeIndex is pure), one git call answers them all, then the real pass.
const existing = [];
I.makeIndex(old, reg, queue, {
  exists: (filePath) => {
    const yes = fs.existsSync(path.join(DOC_ROOT, filePath));
    if (yes) existing.push(filePath);
    return yes;
  },
  index: indexRelPath,
});
primeIgnored(existing);
const r = I.makeIndex(old, reg, queue, {
  exists: (filePath) => fs.existsSync(path.join(DOC_ROOT, filePath)) && !gitIgnores(filePath),
  index: indexRelPath,
});

if (r.error.length) {
  console.error(
    'make-index: INDEX cannot be read without losing text. Fix the lines and run again:',
  );
  for (const f of r.error) console.error(`  ${f}`);
  process.exit(2);
}

const sections = Object.entries(r.count)
  .map(([oid, n]) => `${oid} ${n}`)
  .join(', ');
const difference = I.firstDifference(old, r.text);

if (!difference) {
  console.log(`make-index: OK, INDEX matches the register (${sections}).`);
  process.exit(0);
}

const newText = r.newOnes.length ? ` New documents from the register: ${r.newOnes.join(', ')}.` : '';
if (check || dry) {
  console.log(
    `make-index: DRIFT, INDEX does not match the register (first different line ${difference.line}).${newText}`,
  );
  console.log(`  now:  ${difference.now ?? '(end)'}`);
  console.log(`  new:  ${difference.new ?? '(end)'}`);
  console.log(`  Fix: ${CLI} make-index`);
  process.exit(check ? 1 : 0);
}

// Atomic write: a unique temporary file in the same folder, then a rename; the tmp is removed on a failure (GL-3).
require('./lib/store/fileBackend.js').writeText(INDEX, r.text, { mkdir: false });
console.log(`make-index: wrote ${path.relative(DOC_ROOT, INDEX)} (${sections}).${newText}`);
