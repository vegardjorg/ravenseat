// =============================================================
// gateReuse.js: GF-6 step 1, the measurement. How often WOULD a gate run have been reused if a run were skipped when
// what it reads is unchanged? Read from the time log's `gate` rows (lib/timeLogRows.js gateRow), which since GF-6 carry
// `tree` (git's tree id at the start of the run), `setup_hash` (lib/gateEvidence.js setupHash) and `toolchain` (the
// lockfile and the node version).
//
// Rule (a), the only one here: a quick or full run would have been reused when an EARLIER run of the same kind and the
// same command set was green, clean (no uncommitted tracked changes) and had the same tree, setup_hash and toolchain.
//   - a red earlier run is never a source; a dirty run (clean not true) is never a source and never a hit, since its
//     tree id does not hold what it checked;
//   - a run without the three fields (older rows, a field that could not be read) counts as unknown, not as a miss;
//   - sameSha: hits whose source had the same commit. Receive already reuses exact-sha evidence
//     (cli/merge/evidence.mjs), so those are no new gain; the new gain is hits minus sameSha;
//   - flipped: hits where the actual run was red. Reuse would have hidden that red (a flaky test, or something the
//     tree does not hold): the risk side of the rule;
//   - savedSec: the hits' own duration_s.
// Rule (b), globs declared per command (a command reruns only when a file it reads changed), is out of scope: it needs
// each command's read set declared, and rule (a) measures first whether reuse is worth that.
//
// Friction note: no setting. This is pure measurement: it reads the time log, costs 0 tokens, stops nothing and skips
// nothing (`ravenseat gates --health` prints one line). The later skipping step gets its own setting
// (gates.reuseOnReadSet, off by default). Pure functions without I/O. Tested in lib/__tests__/gateReuse.test.ts.
// =============================================================
'use strict';

const KINDS = ['quick', 'full'];

const empty = () => ({ total: 0, hits: 0, unknown: 0, sameSha: 0, flipped: 0, savedSec: 0 });
const str = (v) => typeof v === 'string' && v !== '';

/**
 * @param {object[]} rows time log rows in log order (other events are skipped)
 * @returns {{ total: number, hits: number, unknown: number, sameSha: number, flipped: number, savedSec: number,
 *   byKind: Record<string, { total: number, hits: number, unknown: number, sameSha: number, flipped: number, savedSec: number }> }}
 */
function gateReuse(rows) {
  const all = empty();
  const byKind = Object.fromEntries(KINDS.map((k) => [k, empty()]));
  // key -> the shas of the earlier green clean runs with that key
  const green = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== 'gate' || !KINDS.includes(r.kind)) continue;
    const gates = Array.isArray(r.gates) ? r.gates : [];
    if (!gates.length) continue;
    const add = (f, n = 1) => {
      all[f] += n;
      byKind[r.kind][f] += n;
    };
    add('total');
    if (!str(r.tree) || !str(r.setup_hash) || !str(r.toolchain)) {
      add('unknown');
      continue;
    }
    if (r.clean !== true) continue;
    const key = JSON.stringify([r.kind, [...gates].sort(), r.tree, r.setup_hash, r.toolchain]);
    const before = green.get(key);
    if (before) {
      add('hits');
      if (str(r.sha) && before.has(r.sha)) add('sameSha');
      if (r.ok !== true) add('flipped');
      if (Number.isFinite(r.duration_s)) add('savedSec', r.duration_s);
    }
    if (r.ok === true) {
      if (!before) green.set(key, new Set());
      if (str(r.sha)) green.get(key).add(r.sha);
    }
  }
  const round = (x) => Math.round(x * 10) / 10;
  all.savedSec = round(all.savedSec);
  for (const k of KINDS) byKind[k].savedSec = round(byKind[k].savedSec);
  return { ...all, byKind };
}

/** The one line for `ravenseat gates --health`. */
function reuseLine(m) {
  return (
    `Would reuse (GF-6 measurement): ${m.hits} of ${m.total} runs, ${m.savedSec} s saved ` +
    `(${m.sameSha} same commit, ${m.unknown} unknown${m.flipped ? `, ${m.flipped} red on rerun` : ''})`
  );
}

module.exports = { KINDS, gateReuse, reuseLine };
