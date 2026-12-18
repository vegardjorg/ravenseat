// =============================================================
// gatePaths.js: gate rows with an optional paths list (ECO-4, monorepo gates). Pure rules, no disk and no git: gates.mjs
// reads the changed files and passes them.
//
// A gate list (gates.quick, gates.full, gates.byClass.<cls>) may hold, beside the plain string form, a row
//   { "cmd": "npm --prefix apps/web test", "paths": ["apps/web/**", "packages/ui/"] }
// On a --quick run such a row runs only when a changed file matches one of its paths, and is otherwise skipped with one
// line `skipped: no change under <paths>`. A row without paths runs as before. The full gate, the delta push proof and
// CI always run every row (planRows with any mode but 'quick'), so a skip can never hide a red before push.
// Fail closed: when the changed files are unknown (git could not tell, or HEAD has no change of its own, as on the base
// branch itself) every row runs.
//
// A path entry follows the protectedPaths rules (lib/mergeGuard.js inList): "folder/" covers the folder, a glob (*, ?,
// **), "dir/file" one file, a bare name the file name in any folder; an entry without a glob also covers the folder of
// that name ("apps/web" = "apps/web/"). Compared without case: a wrong match runs a row, never skips one.
// The changed list (gates.mjs pathGateFiles) has no renames (--no-renames: a move counts at both places) and is read
// only when the gate folder sits where the project root does (sameRoot); otherwise every row runs.
// Used by: gates.mjs. Tested in tests/orchestrator/lib/__tests__/gatePaths.test.ts.
// =============================================================
'use strict';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Why a gate row is not valid, or null. A string row is always valid here (an empty one is left out, as before); an
 * object row needs a non-empty cmd string, and paths, when present, must be a non-empty list of non-empty strings.
 * @param {unknown} row
 * @returns {string|null}
 */
function rowProblem(row) {
  if (typeof row === 'string') return null;
  if (!isObject(row)) return 'a gate row is a command string or { "cmd": "...", "paths": [...] }';
  if (typeof row.cmd !== 'string' || !row.cmd.trim()) return 'a gate row object needs "cmd", a non-empty command string';
  if (row.paths === undefined) return null;
  if (!Array.isArray(row.paths) || row.paths.length === 0) return `"paths" of the gate row "${row.cmd.trim()}" must be a non-empty list of strings`;
  if (!row.paths.every((p) => typeof p === 'string' && p.trim()))
    return `"paths" of the gate row "${row.cmd.trim()}" must hold only non-empty strings`;
  return null;
}

/**
 * The rows of a gate list as { cmd, paths } (paths null = always runs), and the problems of the invalid ones.
 * Empty strings are left out (as the plain list always did). Not a list: no rows.
 * @param {unknown} list
 * @param {string} [name] the list's name in the config, for the problem text
 * @returns {{ rows: { cmd: string, paths: string[]|null }[], errors: string[] }}
 */
function rowsOf(list, name = 'the gate list') {
  const rows = [];
  const errors = [];
  for (const row of Array.isArray(list) ? list : []) {
    const problem = rowProblem(row);
    if (problem) {
      errors.push(`${name}: ${problem}`);
      continue;
    }
    if (typeof row === 'string') {
      if (row.trim()) rows.push({ cmd: row.trim(), paths: null });
      continue;
    }
    rows.push({ cmd: row.cmd.trim(), paths: row.paths === undefined ? null : row.paths.map((p) => p.trim()) });
  }
  return { rows, errors };
}

/** Does any row carry a paths list? */
const hasPaths = (rows) => (rows ?? []).some((r) => Array.isArray(r?.paths));

/**
 * A path or a path entry in one form (KS-S46 review L2): forward slashes, no "." segment ("./a", "a/./b", "a/b/."), no
 * doubled slash ("a//b"), no leading slash. A trailing slash stays (a folder entry). So an entry written in a
 * non-standard form matches what git lists, and its row is never skipped for the spelling alone. Pure.
 */
function norm(p) {
  return String(p ?? '')
    .replace(/\\/g, '/')
    .replace(/(^|\/)\.(?=\/|$)/g, '$1')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+/, '');
}

/**
 * Does a changed file match one of the paths? The protectedPaths rules (lib/mergeGuard.js inList), plus node_modules
 * paths, which inList never matches.
 * @param {string[]} paths @param {string} file
 */
function fileMatches(paths, file) {
  const MG = require('./mergeGuard.js');
  const f = norm(file);
  if (!f) return false;
  const list = (paths ?? []).map(norm).filter(Boolean);
  if (MG.inList(f, list)) return true;
  // inList leaves node_modules out on purpose (protected paths); a gate path may name such a folder all the same. An
  // entry without a glob is a folder too ("apps/web" covers apps/web/**, as "apps/web/" does), so a row is never
  // skipped because its folder was written without the trailing slash.
  const lower = f.toLowerCase();
  return list.some((p) => {
    if (/[*?]/.test(p)) return MG.globMatch(p, f, { ignoreCase: true });
    const dir = p.replace(/\/+$/, '').toLowerCase();
    return lower === dir || lower.startsWith(`${dir}/`);
  });
}

/**
 * Can the changed files (read relative to the gate folder) be compared with the config's paths (relative to the project
 * root)? Only when both sit at the same place in their checkout (`git rev-parse --show-prefix` of each). null (git could
 * not tell) is a doubt, and a doubt skips no row.
 * @param {string|null} rootPrefix @param {string|null} cwdPrefix
 */
function sameRoot(rootPrefix, cwdPrefix) {
  if (rootPrefix == null || cwdPrefix == null) return false;
  return norm(rootPrefix).replace(/\/+$/, '') === norm(cwdPrefix).replace(/\/+$/, '');
}

/** The one line for a skipped row. */
function skipLine(row) {
  return `GATE SKIPPED ${row.cmd}: skipped: no change under ${row.paths.join(', ')}`;
}

/**
 * Which rows run. Only a 'quick' run with a known list of changed files skips: a row with paths runs when a changed file
 * matches one of them. Every other mode (full, delta, ci) runs every row, paths or not.
 * @param {{ cmd: string, paths: string[]|null }[]} rows
 * @param {{ mode: string, files?: string[]|null, unknownReason?: string|null }} o
 * @returns {{ run: string[], skipped: { cmd: string, paths: string[] }[], lines: string[] }}
 */
function planRows(rows, { mode, files = null, unknownReason = null } = {}) {
  const all = (rows ?? []).map((r) => r.cmd);
  if (mode !== 'quick' || !hasPaths(rows)) return { run: all, skipped: [], lines: [] };
  if (!Array.isArray(files)) {
    const why = unknownReason ? ` (${unknownReason})` : '';
    return { run: all, skipped: [], lines: [`GATE PATHS not applied${why}: every gate row runs.`] };
  }
  const run = [];
  const skipped = [];
  for (const r of rows) {
    if (!Array.isArray(r.paths) || files.some((f) => fileMatches(r.paths, f))) run.push(r.cmd);
    else skipped.push({ cmd: r.cmd, paths: r.paths });
  }
  return { run, skipped, lines: skipped.map(skipLine) };
}

module.exports = { rowProblem, rowsOf, hasPaths, fileMatches, sameRoot, skipLine, planRows };
