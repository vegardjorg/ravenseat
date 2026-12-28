#!/usr/bin/env node
// =============================================================
// scripts/ci-docs-only.mjs: may this CI run skip the heavy jobs because only text changed?
//
// Why (owner 28.12): ci.yml ran the full suite and the red team on Linux and Windows for a README-only commit.
//
// How: the base is the newest commit that has a green push run of ci.yml on main or a batch/ branch and is an ancestor
// of the tip. The change base..tip is read with lib/deltaClass.js (readDelta), the same rule and the same list of plain
// docs the push proof uses. Only plain docs changed: skip=true and base=<sha>, and ci.yml then runs lint and the tests
// that read the changed text (scripts/test-changed.mjs <base>). A green text-only run can be the base of the next one:
// the code is the same as in the run before it.
// Everything else is skip=false, and all jobs run: a code or test file, no green commit, a run list or a git answer that
// cannot be read.
//
// Usage: node scripts/ci-docs-only.mjs --runs <runs.json> --tip <sha> [--root <dir>]
//   --runs  the answer of GET /repos/{repo}/actions/workflows/ci.yml/runs (newest first)
// Prints skip= and base= on stdout (for $GITHUB_OUTPUT) and the reason on stderr. Exit code 0, also for skip=false.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { readDelta, summary } = require('../plugin/scripts/orchestrator/lib/deltaClass.js');
const { parseJson } = require('../plugin/scripts/orchestrator/lib/stateFile.js');

const SHA = /^[0-9a-f]{40}$/;

/** The commits with a green push run on main or a batch/ branch, in the order of the run list, once each. Pure. */
export function greenCommits(runs) {
  const list = Array.isArray(runs?.workflow_runs) ? runs.workflow_runs : [];
  const ok = list.filter(
    (r) =>
      r?.event === 'push' &&
      r.status === 'completed' &&
      r.conclusion === 'success' &&
      SHA.test(String(r.head_sha ?? '')) &&
      (r.head_branch === 'main' || String(r.head_branch ?? '').startsWith('batch/')),
  );
  return [...new Set(ok.map((r) => r.head_sha))];
}

/**
 * The decision: { skip, base, why }. `git` takes an argument list and gives stdout, or null when git failed.
 * @param {{ runs: any, tip: string, git: (args: string[]) => string|null }} x
 */
export function decide({ runs, tip, git }) {
  const all = (why) => ({ skip: false, base: '', why });
  if (!SHA.test(String(tip ?? ''))) return all('the tip is not a full commit sha');
  const base = greenCommits(runs).find((sha) => git(['merge-base', '--is-ancestor', sha, tip]) !== null);
  if (!base) return all('no earlier commit with a green push run on main or a batch/ branch was found');
  const change = readDelta({ git, base, tip });
  const from = `since the green commit ${base.slice(0, 12)}`;
  if (change.kind !== 'delta') return all(`${from}: ${summary(change)}`);
  if (change.tests.length || !change.docs.length) return all(`${from}: ${change.tests.length} test file(s) changed`);
  return { skip: true, base, why: `only text changed ${from}: ${change.docs.join(', ')}` };
}

function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = path.resolve(opt('--root') ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    return r.status === 0 ? r.stdout : null;
  };
  let runs = null;
  try {
    runs = parseJson(fs.readFileSync(opt('--runs') ?? '', 'utf8'));
  } catch (e) {
    console.error(`ci-docs-only: the run list cannot be read (${e.message})`);
  }
  const d = decide({ runs, tip: opt('--tip'), git });
  console.error(`ci-docs-only: ${d.skip ? 'the heavy jobs are skipped' : 'all jobs run'}: ${d.why}`);
  console.log(`skip=${d.skip}\nbase=${d.base}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main(process.argv.slice(2));
