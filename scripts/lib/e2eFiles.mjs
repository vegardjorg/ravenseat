// =============================================================
// scripts/lib/e2eFiles.mjs: the count ratchet on E2E test files (E2E-RATCHET-1), read by scripts/precheck-guards.mjs.
//
// Why: owner 14.12, test files under tests/ grew from 573 to 643 in two days, 16 of the new ones E2E (spawn) files, and
// nothing stopped number 644. Like ROWS_MAX for the settings, the number of E2E files is locked in
// tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json: a new E2E file replaces an old one, or raises max with
// a { file, reason } entry in the same change; a deleted one lowers max, so the drop is locked in.
//
// One definition, the runner's own: an E2E file is a file the vitest e2e include list matches (E2E_INCLUDE, pinned to
// the first include list in vitest.config.mjs by scripts/__tests__/e2eFiles.test.mjs) that scripts/test-pools.mjs
// isUnitFile does not put in the unit pool. No second classifier here. Pure file reads, no child process.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

import { isUnitFile } from '../test-pools.mjs';

/** The vitest e2e project's include list (vitest.config.mjs), word for word. */
export const E2E_INCLUDE = [
  'tests/orchestrator/**/__tests__/**/*.test.{ts,mjs}',
  'bench/**/__tests__/**/*.test.{ts,mjs}',
  'scripts/__tests__/**/*.test.{ts,mjs}',
  'eslint-rules/**/*.test.mjs',
];

export const BASELINE_REL = 'tests/orchestrator/__tests__/redteam/e2eFiles.baseline.json';

export const FIX =
  'add the cases to an existing E2E file, or a unit test in lib/__tests__, or raise max in e2eFiles.baseline.json with a reason';

const escapeRe = (s) => s.replace(/[.+?^$()|[\]\\]/g, '\\$&');

/** A vitest glob (**, * and {a,b}) as a regular expression on a repo path with forward slashes. */
export function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i++;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '{') {
      const e = glob.indexOf('}', i);
      re += '(?:' + glob.slice(i + 1, e).split(',').map(escapeRe).join('|') + ')';
      i = e;
    } else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}

const INCLUDE_RE = E2E_INCLUDE.map(globToRegex);
/** The fixed folder in front of each glob's first wildcard: only these are walked. */
const ROOTS = [...new Set(E2E_INCLUDE.map((g) => g.split('/').filter((_, i, a) => !a.slice(0, i + 1).some((s) => /[*{]/.test(s))).join('/')))];

/** Is this repo path (forward slashes) and text an E2E test file? The include list, then test-pools.mjs. Pure. */
export function isE2eFile(rel, text) {
  const p = String(rel).replace(/\\/g, '/');
  return INCLUDE_RE.some((r) => r.test(p)) && !isUnitFile(p, text);
}

/** The repo's E2E test files, repo-relative with forward slashes, sorted. Skips node_modules and dot folders. */
export function listE2eFiles(repo) {
  const out = [];
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(repo, rel), { withFileTypes: true });
    } catch {
      return; // error-ignored: a checkout without this folder has no such files
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(child);
      else if (e.isFile() && /\.test\.(ts|mjs)$/.test(e.name) && INCLUDE_RE.some((r) => r.test(child)))
        if (isE2eFile(child, fs.readFileSync(path.join(repo, child), 'utf8'))) out.push(child);
    }
  };
  for (const root of ROOTS) walk(root);
  return out.sort();
}

/** The baseline { max, reasons }. Throws on a missing or broken file (the caller turns it into a guard message). */
export function readE2eBaseline(repo) {
  const data = JSON.parse(fs.readFileSync(path.join(repo, ...BASELINE_REL.split('/')), 'utf8'));
  if (!Number.isInteger(data?.max) || data.max < 0) throw new Error('"max" must be a whole number of 0 or more');
  if (!Array.isArray(data.reasons)) throw new Error('"reasons" must be a list');
  const bad = data.reasons.findIndex((r) => typeof r?.file !== 'string' || !r.file.trim() || typeof r?.reason !== 'string' || !r.reason.trim());
  if (bad >= 0) throw new Error(`reasons[${bad}] needs a "file" and a "reason"`);
  return data;
}

/**
 * The ratchet's problems for a count against the baseline: [] when equal. Over max names the E2E files among the
 * changed ones (the likely new files) and the fix; under max says to lower max. Pure.
 * @param {{ files: string[], max: number, changed?: string[] }} input
 * @returns {string[]}
 */
export function e2eRatchet({ files, max, changed = [] }) {
  const n = files.length;
  if (n === max) return [];
  if (n < max) return [`e2eFiles: ${n} E2E test file(s), baseline max ${max}: lower max to ${n} in ${BASELINE_REL}, so the drop is locked in`];
  const norm = new Set(changed.map((f) => String(f).replace(/\\/g, '/').replace(/^\.\//, '')));
  const fresh = files.filter((f) => norm.has(f));
  const out = [`e2eFiles: ${n} E2E test file(s), baseline max ${max} (${n - max} over)`];
  if (fresh.length) for (const f of fresh) out.push(`  new or changed E2E file: ${f}`);
  else out.push('  (none of the changed files is an E2E test file: compare with the base branch to find the new one)');
  out.push(`  Fix: ${FIX}.`);
  return out;
}

/** The whole check for a repo: read the baseline (a guard message when it is missing or broken), count, compare. */
export function checkE2eFiles(repo, changed = []) {
  let base;
  try {
    base = readE2eBaseline(repo);
  } catch (e) {
    return [`baseline unreadable: e2eFiles.baseline.json: ${String(e?.message ?? e).split('\n')[0]}`];
  }
  return e2eRatchet({ files: listE2eFiles(repo), max: base.max, changed });
}
