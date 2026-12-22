// =============================================================
// pushCheck.js: the proof note (CI-PROOF-CADENCE-1, FR-164): one line when many unpushed commits on the base branch have
// had no green full run and no CI proof, so tests and code that drifted apart show before the release push.
//
// Why: tracks and merges run targeted tests and delta gates; only a full run or CI runs everything. A release tip went
// red in CI with 31 tests after 962 unpushed commits that neither had seen.
//
// The count is every unpushed commit (<remote>/<base>..<base>) since the newest commit on its first-parent line with
//   - a trusted green full run in the gate evidence store (lib/gateEvidence.js strictFullVerdict), or
//   - with push.ciProof on: a CI proof push-check has seen (its gateLayer rows with layer ciProof in the time log; GitHub is
//     never asked here). Such a row is not verified: anyone who can write the time log can hide this note with one, and
//     nothing else. What allows a push (push-check, pushProof) never reads these rows.
// No note when the tip itself is proven (pushProof: also a green delta run), when neither proof is set up in the project,
// or when git cannot say (no remote branch yet). It never says "no commits" for a failed later read: it then counts all.
//
// Friction: none. A display line in `push-check` and in a pulse that has something to show: it never pushes, asks, opens
// a dialog, changes an exit code or blocks a merge or a start. The full run is the reader's choice, and the CI proof push
// (named only when push.ciProof is on with a workflow) still needs the owner's push word (PUSH-WORD-ONLY-1), as it says.
//
// push.proofNoteCommits: a whole number from 0, 0 = off. Without a usable value: DEFAULT_COMMITS.
//
// Used by: push-check.mjs, cli/pulseCheck.mjs. Tested in: lib/__tests__/proofCadence.test.ts.
// =============================================================
'use strict';

const GE = require('./gateEvidence.js');

/** More unpushed commits than this without a proof give the note: well over a day's batch, well under FR-164's 962. */
const DEFAULT_COMMITS = 100;

/** push.proofNoteCommits, or the default for a missing or invalid value. Pure. */
function noteCommitsOf(cfg) {
  const v = cfg?.push?.proofNoteCommits;
  return Number.isInteger(v) && v >= 0 ? v : DEFAULT_COMMITS;
}

/** The commits a CI proof was recorded on, from the time log's text (rows of push-check, lib/timeLogRows.js). Pure. */
function ciProofShas(text) {
  const out = new Set();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"ciProof"')) continue; // cheap skip before JSON.parse
    try {
      const r = JSON.parse(line);
      if (r?.event === 'gateLayer' && r.layer === 'ciProof' && typeof r.sha === 'string') out.add(r.sha);
    } catch {
      // error-ignored: a broken row is no proof
    }
  }
  return out;
}

/**
 * The one line. `base` is the proven commit, or null when none of the unpushed commits is. `full` and `ci`: the ways to a
 * proof set up in the project; only those are offered. Pure.
 */
function noteText({ count, base, branch, max, full = true, ci = false, cli = 'ravenseat' }) {
  const ways = [
    ...(full ? [`a full run (${cli} gates --full in the main checkout)`] : []),
    ...(ci ? ["a CI proof on a batch/ branch, which still needs the owner's push word"] : []),
  ];
  return (
    `PROOF NOTE: ${count} unpushed commits on ${branch} since the last ${[...(full ? ['green full run'] : []), ...(ci ? ['CI proof'] : [])].join(' or ')} ` +
    `(${base ? String(base).slice(0, 7) : 'none among them'}; the note comes above ${max}), so tests and code may have drifted apart unseen. ` +
    `Next step: ${ways.join(', or ')}. Nothing is blocked.`
  );
}

/**
 * The note for from..to, or null. One git call while the batch is small. `git` takes an argument list and gives stdout
 * or null. `verdict` is pushProof's for the tip when the caller has it (else read here, without gh). `readLog(fromMs)`
 * gives the time log's text from that time on. Never throws.
 * @param {{ git: (args: string[]) => string|null, folder: string, cfg: object, from: string, to: string,
 *   branch?: string, verdict?: string|null, readLog?: ((fromMs: number|null) => string)|null, cli?: string }} q
 * @returns {{ count: number, base: string|null, max: number, line: string } | null}
 */
function proofNote({ git, folder, cfg, from, to, branch = to, verdict = null, readLog = null, cli = 'ravenseat' }) {
  try {
    const max = noteCommitsOf(cfg);
    if (!max) return null;
    const full = GE.strictFullVerdict([], { sha: '', cfg }) !== 'off';
    const ciWay = require('./pushBatch.js').ciProofOn(cfg);
    if (!full && !ciWay) return null;
    const counted = (args) => {
      const n = String(git(['rev-list', '--count', ...args, '--']) ?? '').trim();
      return /^\d+$/.test(n) ? Number(n) : null;
    };
    const total = counted([`${from}..${to}`]);
    if (total == null || total <= max) return null;
    // Newest first: the sha and its committer time.
    const rows = String(git(['log', '--first-parent', '--format=%H %ct', `${from}..${to}`, '--']) ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim().split(' '))
      .filter(([sha]) => /^[0-9a-f]{40,64}$/i.test(sha));
    const tip = rows[0]?.[0] ?? null;
    if ((verdict ?? (tip ? GE.pushProof({ folder, sha: tip, cfg, git }).verdict : null)) === 'green') return null;
    const entries = GE.readStore(GE.storeFile(folder)).entries;
    const oldest = Math.min(...rows.map(([, ct]) => Number(ct) * 1000));
    let ci = new Set();
    try {
      if (readLog && ciWay) ci = ciProofShas(readLog(Number.isFinite(oldest) ? oldest : null));
    } catch {
      // error-ignored: no time log, so no CI proof on record
    }
    const base = rows.find(([sha]) => ci.has(sha) || GE.strictFullVerdict(entries, { sha, cfg }) === 'green')?.[0] ?? null;
    const count = base ? (counted([`${base}..${to}`, `^${from}`]) ?? total) : total;
    return count > max ? { count, base, max, line: noteText({ count, base, branch, max, full, ci: ciWay, cli }) } : null;
  } catch {
    return null; // error-ignored: a display line never stops push-check or the pulse
  }
}

module.exports = { DEFAULT_COMMITS, noteCommitsOf, ciProofShas, noteText, proofNote };
