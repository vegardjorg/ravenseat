// =============================================================
// cli/changelog.mjs: `ravenseat changelog`, the release step's curate of the changelog fragments merge left behind.
//
// CHANGELOG-CURATE-1 (review L2 of CHANGELOG-FRAG-2): merge folds a task's changelog.d/<id>.md into CHANGELOG.md, but
// leaves a fragment that looks internal (or is in the wrong form) with a CHANGELOG FLAGGED line. Before tagging:
//   ravenseat changelog flagged [--all] [--json]   lists the flagged fragments, each with its lines and the reason
//   ravenseat changelog fold <name> [--as "<Kind>: <text>"] [--dry]
//                                                  folds it into CHANGELOG.md under ## Unreleased as a user point (as it
//                                                  is, or as your own line) and deletes the fragment
//   ravenseat changelog drop <name> [--dry]        deletes it (internal work, no line)
// fold and drop change the working tree only (CHANGELOG.md, changelog.d/); you commit them with the release. The rules
// are the pure functions in lib/changelogFrag.js (reviewFragment, curateReport, foldReviewed, fragmentPath).
// Only regular files are read or written: a symlinked fragment or CHANGELOG.md is refused.
//
// Used by: queue.mjs (dispatch). Tested in: tests/orchestrator/__tests__/changelogCurateCli.test.ts (and the pure rules in
// tests/orchestrator/lib/__tests__/changelogFragCurate.test.ts).
// =============================================================

import fs from 'node:fs';
import path from 'node:path';

import { a, die, require, ROOT, val } from './context.mjs';

const CF = require('./lib/changelogFrag.js');

const USAGE =
  'changelog flagged [--all] [--json] | changelog fold <name> [--as "<Added|Changed|Fixed|Hardened>: <text>"] [--dry] | ' +
  'changelog drop <name> [--dry]';

/** Is `abs` a regular file (not a symlink)? Missing: null. */
function regular(abs) {
  try {
    return fs.lstatSync(abs).isFile();
  } catch {
    return null; // error-ignored: missing
  }
}

/** The reviewed fragments in ROOT/changelog.d/ (regular .md files, README left out), sorted by name. */
function reviews() {
  let names;
  try {
    names = fs.readdirSync(path.join(ROOT, CF.FOLDER));
  } catch {
    return []; // error-ignored: no changelog.d/ = no fragments
  }
  const out = [];
  for (const n of names.sort()) {
    const rel = `${CF.FOLDER}/${n}`;
    if (!CF.isFragment(rel)) continue;
    const abs = path.join(ROOT, rel);
    if (!regular(abs)) {
      out.push({ file: rel, entries: [], errors: ['not a regular file (a symlink?)'], internal: [], flagged: true });
      continue;
    }
    out.push(CF.reviewFragment(rel, fs.readFileSync(abs, 'utf8')));
  }
  return out;
}

/** The fragment an argument names, as { rel, abs, text }; dies with a clear line when it is not one. */
function fragmentArg(sub) {
  const arg = a[2];
  if (!arg || arg.startsWith('--')) die(`Usage: ravenseat changelog ${sub} <name>   (a fragment in ${CF.FOLDER}/, e.g. X-1)`);
  const rel = CF.fragmentPath(arg);
  if (!rel) die(`"${arg}" is not a fragment name (${CF.FOLDER}/<name>.md, letters, digits, ".", "_" and "-").`);
  const abs = path.join(ROOT, rel);
  const kind = regular(abs);
  if (kind === null) die(`No fragment ${rel}. ravenseat changelog flagged lists them.`);
  if (!kind) die(`${rel} is not a regular file (a symlink?); refused, nothing changed.`);
  return { rel, abs, text: fs.readFileSync(abs, 'utf8') };
}

function cmdFlagged() {
  const list = reviews();
  if (a.includes('--json')) {
    const all = a.includes('--all');
    console.log(JSON.stringify({ folder: CF.FOLDER, total: list.length, fragments: list.filter((r) => all || r.flagged) }));
    return;
  }
  for (const l of CF.curateReport(list, { all: a.includes('--all') })) console.log(l);
}

function cmdFoldOne() {
  const f = fragmentArg('fold');
  const asIdx = a.indexOf('--as');
  const as = asIdx >= 0 ? val('--as') : undefined;
  if (asIdx >= 0 && (as === undefined || as.startsWith('--'))) die('--as needs a line: --as "Changed: <text>"');
  const file = path.join(ROOT, CF.FILE);
  const kind = regular(file);
  if (kind === false) die(`${CF.FILE} is not a regular file (a symlink?); refused, nothing changed.`);
  const before = kind ? fs.readFileSync(file, 'utf8') : '';
  const r = CF.foldReviewed(before, f.text, as);
  if (r.error) die(`NOT FOLDED: ${f.rel}: ${r.error}. Nothing changed; give your own line with --as "<Kind>: <text>".`);
  const lines = r.entries.map((e) => `  ${e.kind}: ${e.text}`);
  if (a.includes('--dry')) {
    console.log(`DRY: would fold ${f.rel} into ${CF.FILE} under ${CF.OPEN} and delete it:`);
    for (const l of lines) console.log(l);
    return;
  }
  fs.writeFileSync(file, r.text);
  fs.unlinkSync(f.abs);
  console.log(`FOLDED: ${f.rel} into ${CF.FILE} under ${CF.OPEN}, fragment deleted (commit both with the release):`);
  for (const l of lines) console.log(l);
}

function cmdDrop() {
  const f = fragmentArg('drop');
  if (a.includes('--dry')) return void console.log(`DRY: would delete ${f.rel} (no changelog line).`);
  fs.unlinkSync(f.abs);
  console.log(`DROPPED: ${f.rel} deleted, no changelog line (commit it with the release).`);
}

export function cmdChangelog() {
  const sub = a[1];
  if (sub === 'flagged') return cmdFlagged();
  if (sub === 'fold') return cmdFoldOne();
  if (sub === 'drop') return cmdDrop();
  die(`Usage: ravenseat ${USAGE}`);
}
