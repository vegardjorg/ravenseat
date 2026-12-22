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
 * The flags of the batch merge only (merge.mjs cmdMergeBatch, cmdAutoBatchRun, cmdBatchStop). A solo merge refuses them: cli/merge.mjs
 * passes `merge T --plan` past the merge hold (--plan only reads in a batch), so a solo merge must never accept it.
 */
export const BATCH_ONLY_FLAGS = Object.freeze(['--batch', '--plan', '--json', '--auto-batch-run', '--batch-stop', '--skip', '--max']);

/** The merge flags that take a value, as the next argument (the code reads `--flag value` only). */
export const MERGE_VALUE_FLAGS = Object.freeze(['--scratchpad', '--done-cwd', '--by', '--session']);

/** The switches a batch merge reads (merge.mjs cmdMergeBatch). --dry is not one: `merge --batch --dry` is refused. */
export const BATCH_SWITCHES = Object.freeze(['--batch', '--plan', '--json', '--resume']);

/** The flags with a value a batch merge takes (merge.mjs cmdMergeBatch, tracks.mjs scratchpadFor). */
export const BATCH_VALUE_FLAGS = Object.freeze(['--max', '--skip', '--scratchpad', '--by', '--session']);

/**
 * KS-S38 (cicd-RV65): the one parse of `ravenseat merge`'s arguments (after `merge`). cli/merge.mjs decides the merge
 * hold and the batch route from it, never from `a.includes(...)` on the raw list, so a flag hidden as a flag value
 * (`merge T --by --plan`) cannot pass the hold while the flag check reads it as a value. Every flag with a value takes
 * the next argument; a value that is missing or starts with '-' is refused (`--by --plan`, `--scratchpad --resume`).
 * The mode is batch when `--batch` is a flag; then only the batch flags count as known (so `--batch --dry` is refused),
 * else only the solo ones (so the batch-only flags are refused on a solo merge).
 * @param {string[]} args
 * @returns {{ batch: boolean, plan: boolean, resume: boolean, holdExempt: boolean, bad: string[], ids: string[] }}
 */
export function parseMergeArgs(args, { solo = false } = {}) {
  const list = Array.isArray(args) ? args.map((x) => String(x ?? '')) : [];
  const walk = (valueFlags, switches) => {
    const flags = [];
    const ids = [];
    const bad = [];
    const addBad = (x) => {
      if (!bad.includes(x)) bad.push(x);
    };
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      if (!x.startsWith('-')) ids.push(x);
      else if (valueFlags.includes(x)) {
        const v = list[i + 1];
        if (v === undefined || v.startsWith('-')) addBad(`${x} ${v ?? '(no value)'}`);
        else i++;
      } else {
        flags.push(x);
        if (switches && !switches.includes(x)) addBad(x);
      }
    }
    return { flags, ids, bad };
  };
  // First the mode: --batch counts only as a flag, never as the value of a flag (either mode's value flags).
  const batch = !solo && walk([...new Set([...MERGE_VALUE_FLAGS, ...BATCH_VALUE_FLAGS])], null).flags.includes('--batch');
  const { flags, ids, bad } = batch ? walk(BATCH_VALUE_FLAGS, BATCH_SWITCHES) : walk(MERGE_VALUE_FLAGS, MERGE_SWITCHES);
  const plan = batch && flags.includes('--plan');
  const resume = flags.includes('--resume');
  return { batch, plan, resume, holdExempt: resume || plan, bad, ids };
}

/**
 * The flags in `args` (the arguments after `merge`) a solo merge does not take, in order, each once: an unknown flag, a
 * batch-only flag (BATCH_ONLY_FLAGS), any `--flag=value` form (the code reads `a.includes('--dry')` and `--flag value`
 * only, so `--dry=1` would be ignored and merge for real) and a flag value that is missing or starts with '-'
 * (parseMergeArgs). A flag value (the argument after a value flag) is never read as a flag.
 * @param {string[]} args
 * @returns {string[]}
 */
export function unknownFlags(args) {
  return parseMergeArgs(args, { solo: true }).bad;
}

/** The one line an unknown flag gets: what is unknown, that nothing ran, and the known flags. */
export function unknownFlagLine(unknown, { cli = 'ravenseat', batch = false } = {}) {
  const [switches, values] = batch ? [BATCH_SWITCHES, BATCH_VALUE_FLAGS] : [MERGE_SWITCHES, MERGE_VALUE_FLAGS];
  const known = [...switches, ...values.map((f) => `${f} <value>`)].join(' ');
  return `STOP: ${cli} merge${batch ? ' --batch' : ''} does not know ${unknown.join(', ')}; nothing was done. Known flags: ${known}`;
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
