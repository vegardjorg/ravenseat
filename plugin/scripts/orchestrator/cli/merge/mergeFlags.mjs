// =============================================================
// mergeFlags.mjs: the flags `ravenseat merge` knows, and the text of `merge <id> --dry` (MERGE-DRY-1). Pure: no I/O.
//
// Why (17.12): `ravenseat merge AUD-B3-2 --without-fill --dry` merged for real, since the merge read only the flags it
// asked for and ignored the rest. A typo, or a flag the user expects, must never run the merge. Now an unknown flag stops
// the command with one line that names the known ones, and --dry prints what the merge would do (the stops, ownership
// drift, the gate reuse or run, the open review items) without merging, removing a worktree or setting done.
// The checks and the facts are in merge/mergeChecks.mjs (mergeChecks, dryRun). Tested in
// tests/orchestrator/lib/__tests__/mergeFlags.test.ts.
// =============================================================

/** The merge switches (no value) of a solo merge (mergeChecks.mjs), --dry included. */
export const MERGE_SWITCHES = Object.freeze([
  '--resume',
  '--without-migr-push',
  '--without-fill',
  '--force',
  '--allow-guard',
  '--allow-partial',
  '--allow-focus',
  '--allow-catalog',
  '--allow-secret',
  '--allow-unreviewed',
  '--allow-no-test',
  '--force-red-base',
  '--force-red-gate',
  '--dry',
]);

/**
 * The flags of the batch merge only (merge.mjs cmdMergeBatch, cmdAutoBatchRun). A solo merge refuses them: cli/merge.mjs
 * passes `merge T --plan` past the merge hold (--plan only reads in a batch), so a solo merge must never accept it.
 */
export const BATCH_ONLY_FLAGS = Object.freeze(['--batch', '--plan', '--json', '--auto-batch-run', '--skip', '--max']);

/** The merge flags that take a value, as the next argument (the code reads `--flag value` only). */
export const MERGE_VALUE_FLAGS = Object.freeze(['--scratchpad', '--done-cwd', '--by', '--session']);

/**
 * The flags in `args` (the arguments after `merge`) a solo merge does not take, in order, each once: an unknown flag, a
 * batch-only flag (BATCH_ONLY_FLAGS) and any `--flag=value` form (the code reads `a.includes('--dry')` and `--flag value`
 * only, so `--dry=1` would be ignored and merge for real). A flag value (the argument after a value flag) is never read
 * as a flag.
 * @param {string[]} args
 * @returns {string[]}
 */
export function unknownFlags(args) {
  const out = [];
  const list = Array.isArray(args) ? args : [];
  for (let i = 0; i < list.length; i++) {
    const x = String(list[i] ?? '');
    if (!x.startsWith('-')) continue;
    if (MERGE_VALUE_FLAGS.includes(x)) {
      i++;
      continue;
    }
    if (MERGE_SWITCHES.includes(x)) continue;
    if (!out.includes(x)) out.push(x);
  }
  return out;
}

/** The one line an unknown flag gets: what is unknown, that nothing ran, and the known flags. */
export function unknownFlagLine(unknown, { cli = 'ravenseat' } = {}) {
  const known = [...MERGE_SWITCHES, ...MERGE_VALUE_FLAGS.map((f) => `${f} <value>`)].join(' ');
  return `STOP: ${cli} merge does not know ${unknown.join(', ')}; nothing was done. Known flags: ${known}`;
}

/**
 * The lines of `merge <id> --dry`. `f` holds the facts mergeChecks.mjs dryRun reads (git and the queue, read only):
 *   id, status, branch, exists, ahead, tip, base, stops (texts that would stop the merge, first line shown),
 *   drift (paths outside owned_files), violations ({ path, reason } protected paths that stop without --allow-guard),
 *   gate (one line: reuse, run or deferred), done (one line or null), reviewItems (open item lines or null),
 *   baseVerdict, partial, migr (the task has a migration block), withoutFill, cli.
 * @returns {string[]}
 */
export function dryPlanLines(f) {
  const cli = f.cli ?? 'ravenseat';
  const short = (s) => String(s ?? '-').slice(0, 12);
  const lines = [`DRY RUN: ${cli} merge ${f.id}: nothing is merged, no worktree is removed, the task is not set done.`];
  lines.push(
    f.exists
      ? `  task: ${f.id} status ${f.status}, branch ${f.branch} at ${short(f.tip)} (${f.ahead} commit(s) ahead of ${f.base})`
      : `  task: ${f.id} status ${f.status}, branch ${f.branch} does not exist`,
  );
  const stops = (f.stops ?? []).filter(Boolean);
  for (const s of stops) lines.push(`  would stop: ${String(s).split(/\r?\n/)[0]}`);
  const drift = f.drift ?? [];
  if (drift.length)
    lines.push(`  ownership drift (a warning): ${drift.length} file(s) outside owned_files: ${drift.slice(0, 5).join(', ')}${drift.length > 5 ? ` and ${drift.length - 5} more` : ''}`);
  else if (f.exists) lines.push('  ownership: every changed file is owned (no drift)');
  const v = f.violations ?? [];
  if (v.length)
    lines.push(`  merge guard: ${v.length} protected path(s) not owned, a stop without --allow-guard: ${v.slice(0, 5).map((x) => x.path).join(', ')}`);
  if (f.gate) lines.push(`  gates: ${f.gate}`);
  if (f.done) lines.push(`  done command: ${f.done}`);
  const items = f.reviewItems ?? [];
  lines.push(items.length ? `  review items open (they stop the merge): ${items.length}` : '  review items: none open');
  for (const l of items.slice(0, 5)) lines.push(`    ${String(l).split(/\r?\n/)[0]}`);
  if (f.baseVerdict) lines.push(`  base ${f.base}: ${f.baseVerdict}`);
  if (f.partial) lines.push('  a PARTIAL delivery: the task would stay in review after the merge');
  const steps = ['merge-track', ...(f.migr ? ['migration push'] : []), 'gates', 'base gate', 'done', ...(f.withoutFill ? [] : ['fill'])];
  const blocked = stops.length > 0 || v.length > 0 || items.length > 0 || !f.exists;
  lines.push(blocked ? `  steps: none would run (see the stops above)` : `  steps: ${steps.join(' -> ')}`);
  lines.push(`Next: ${cli} merge ${f.id} without --dry runs it.`);
  return lines;
}
