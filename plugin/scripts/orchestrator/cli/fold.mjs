// =============================================================
// cli/fold.mjs: `ravenseat fold --suggest`: which waiting tasks would fold into another waiting task, and why.
//
// FOLD-1 (plans/token-and-load-review-2026-12-10.md section 11, step 1 of 3): prints, per waiting task, the best host
// with its band and reason (or why none fits), and the count per band. It only reads: no lock, no queue write, no
// mission change. The rules are the pure functions in lib/logic/fold.js; this module gathers the inputs: the queue, the
// priority score (queueLogic.score), the default client and the test pick from scripts/test-changed.mjs (when the
// repo has it; without it the "same test pick" signal is left out and the line says so).
//
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/fold.test.ts.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { a, die, L, read, require, ROOT, WIDTH, cut } from './context.mjs';

const FOLD = require('./lib/logic/fold.js');

const USAGE = 'fold --suggest [--json] [--no-pick]   (prints fold candidates; changes nothing)';
/** The files whose text the test pick reads (the same kinds as scripts/test-changed.mjs repoFiles). */
const TEXT_EXT = /\.(js|mjs|cjs|ts|tsx|json|html|css|sh|cmd|yml|yaml)$/;
const SHIM = /(^|\/)bin\/[^/.]+$/;

/** The repo's files (tracked and new, not ignored) with the text of the ones the pick reads; null when git cannot list them. */
function repoFiles(root) {
  let listed;
  try {
    // core.quotepath off: a path with a space or a non-ASCII letter comes back as it is, not quoted (HF-6).
    listed = execFileSync('git', ['-C', root, '-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  const files = new Map();
  for (const p of new Set(listed.split('\n').map((s) => s.trim()).filter(Boolean))) {
    const abs = path.join(root, p);
    let text = null;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) continue;
      if ((TEXT_EXT.test(p) || SHIM.test(p)) && st.size < 2 * 1024 * 1024) text = fs.readFileSync(abs, 'utf8');
    } catch {
      continue; // error-ignored: deleted in the work tree, not yet committed
    }
    files.set(p, text);
  }
  return files;
}

/**
 * The test pick per task (memoized): its owned files as changed files, folders expanded to the files under them.
 * null when the repo has no scripts/test-changed.mjs or git cannot list the files.
 */
export async function pickFor(root) {
  // The pick is Ravenseat's own repo script (scripts/test-changed.mjs, four folders above this file). It is loaded only
  // when that file is the one in the repo being looked at, so an installed plugin never loads a stray file. The import
  // takes a literal path on purpose: a computed import() makes the test pick fall back to the whole suite for every
  // change that reaches this file.
  const script = path.join(root, 'scripts', 'test-changed.mjs');
  const here = fileURLToPath(new URL('../../../../scripts/test-changed.mjs', import.meta.url));
  if (!fs.existsSync(script) || path.resolve(here).toLowerCase() !== path.resolve(script).toLowerCase())
    return { pickOf: null, why: 'no scripts/test-changed.mjs in this repo' };
  const files = repoFiles(root);
  if (!files) return { pickOf: null, why: 'git cannot list the repo files' };
  let TC;
  try {
    TC = await import('../../../../scripts/test-changed.mjs');
  } catch {
    return { pickOf: null, why: 'scripts/test-changed.mjs did not load' };
  }
  if (typeof TC.selectTests !== 'function') return { pickOf: null, why: 'scripts/test-changed.mjs has no selectTests' };
  const all = [...files.keys()];
  const memo = new Map();
  const pickOf = (o) => {
    if (memo.has(o.id)) return memo.get(o.id);
    const paths = new Set();
    for (const raw of o.owned_files ?? []) {
      const p = String(raw).replace(/\\/g, '/').replace(/^\.\//, '');
      if (p.endsWith('/')) for (const f of all) if (f.startsWith(p)) paths.add(f);
      if (!p.endsWith('/')) paths.add(p);
    }
    let r = null;
    if (paths.size) {
      try {
        r = TC.selectTests({ changed: [...paths].map((p) => ({ path: p, status: files.has(p) ? 'M' : 'A' })), files, maxShare: 1 });
      } catch {
        r = null; // error-ignored: no pick means the signal is left out for this task
      }
    }
    memo.set(o.id, r);
    return r;
  };
  return { pickOf, why: null };
}

/** One output line per waiting task. */
export function foldLine(r) {
  if (r.host) return `${r.id.padEnd(14)} -> ${r.host.padEnd(14)} ${r.band.padEnd(7)} ${String(r.score).padStart(3)}  ${FOLD.BAND_ACTION[r.band]}: ${r.reasons.join('; ')}`;
  const codes = Object.entries(r.blockerCodes)
    .sort((x, y) => y[1] - x[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  return `${r.id.padEnd(14)}    ${'-'.padEnd(14)} none       own task${r.blocked ? ` (${r.blocked} fitting host(s) blocked: ${codes})` : ' (no fitting host)'}`;
}

export async function cmdFold() {
  if (!a.includes('--suggest')) die(USAGE);
  const unknown = a.slice(1).filter((x) => !['--suggest', '--json', '--no-pick'].includes(x));
  if (unknown.length) die(`Unknown: ${unknown.join(' ')}\n${USAGE}`);
  const queue = read();
  const register = queue.projects ?? {};
  const now = Date.now();
  const scores = new Map();
  const scoreOf = (o) => {
    if (!scores.has(o.id)) scores.set(o.id, L.score(o, queue.tasks, now, register));
    return scores.get(o.id);
  };
  let defaultClient = null;
  try {
    defaultClient = require('./lib/clients/index.js').clientIds()[0] ?? null;
  } catch {
    defaultClient = null; // error-ignored: tasks without a client then compare as equal
  }
  const { pickOf, why } = a.includes('--no-pick') ? { pickOf: null, why: '--no-pick' } : await pickFor(ROOT);
  const s = FOLD.foldSuggestions(queue, { register, scoreOf, defaultClient, pickOf });
  if (a.includes('--json')) {
    console.log(JSON.stringify({ waiting: s.waiting, counts: s.counts, testPick: !pickOf ? why : 'scripts/test-changed.mjs', rows: s.rows }, null, 2));
    return;
  }
  const order = (r) => FOLD.FOLD_BANDS.indexOf(r.band);
  const rows = [...s.rows].sort((x, y) => order(x) - order(y) || y.score - x.score || x.id.localeCompare(y.id));
  console.log(`FOLD (suggest only, nothing changed): ${s.waiting} waiting task(s). Test pick: ${pickOf ? 'scripts/test-changed.mjs' : `off (${why})`}.`);
  for (const r of rows) console.log(cut(foldLine(r), WIDTH));
  const c = s.counts;
  console.log(
    `\nPer band: highest ${c.highest}, high ${c.high} (fold by default), medium ${c.medium} (suggestion), ` +
      `low ${c.low}, none ${c.none} (own task). Of ${s.waiting} waiting, ${c.highest + c.high} would fold today.`,
  );
}
