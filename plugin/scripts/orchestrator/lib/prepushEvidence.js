'use strict';
// =============================================================
// prepushEvidence.js: the pre-push run's evidence and the push verdict on it (PREPUSH-1, owner 15.12).
//
// Why: with push.ciProof on, a push needs no local full gate (a green CI run on the tip is proof), so the heavy tests the
// local runs leave out were first seen red in CI. push.prepush names a short local command (the unit project, the
// consistency phase, npm run redteam and `test-changed --prepush`); `ravenseat prepush` (prepush.mjs) runs it on a
// clean tree and records { sha, ok, ... } here. The push guard and push-check read check(): with ciProof on and
// push.prepush set, a missing, red or other-tip record is BLOCKED with the fix line "run ravenseat prepush".
//
// The file: <dataFolder>/prepush-evidence.json, { v: 1, sha, ok, exit, timedOut, command, startedAt, sec }. One record,
// the newest run; a run on another tip replaces it. Written by prepush.mjs only. The write guard (lib/writeGuard.js
// PROTECTED) and the shell tamper check (lib/gateEvidence.js tamperReason) deny a queue agent's write of this file only
// once their PREPUSH-1 entries are in (WIRE lines of PREPUSH-1); until then the file is NOT guarded. Like the gate evidence, it guards against mistakes and casual forgery, not a same-user attacker.
// =============================================================
const fs = require('node:fs');
const path = require('node:path');

const FILE = 'prepush-evidence.json';
/** The run's time limit when push.prepushTimeoutSec is not set. */
const DEFAULT_TIMEOUT_SEC = 600;
/** The command the fix line names. */
const RUN = 'ravenseat prepush';

/** The evidence file in the data folder. */
function fileIn(folder) {
  return path.join(String(folder), FILE);
}

/** The pre-push command from the config (push.prepush), or null when it is not set. Pure. */
function commandOf(cfg) {
  const c = cfg?.push?.prepush;
  return typeof c === 'string' && c.trim() ? c.trim() : null;
}

/** The run's time limit in seconds: push.prepushTimeoutSec when it is a positive number, else DEFAULT_TIMEOUT_SEC. Pure. */
function timeoutSecOf(cfg) {
  const t = Number(cfg?.push?.prepushTimeoutSec);
  return Number.isFinite(t) && t > 0 ? t : DEFAULT_TIMEOUT_SEC;
}

/** A record read from text, or null when it is missing or not a record of this shape. Pure. */
function parse(text) {
  try {
    const d = JSON.parse(String(text));
    if (!d || typeof d !== 'object' || d.v !== 1 || typeof d.sha !== 'string' || typeof d.ok !== 'boolean') return null;
    return d;
  } catch {
    return null; // error-ignored: a broken file is no evidence
  }
}

/** The record in the data folder, or null. Reads the file only. */
function read(folder, o = {}) {
  const f = o.fs ?? fs;
  try {
    return parse(f.readFileSync(fileIn(folder), 'utf8'));
  } catch {
    return null; // error-ignored: no file is no evidence
  }
}

/**
 * Writes the record of one run (the newest replaces the last), through store/fileBackend.js writeText (temp file and rename, the temp removed on a failure).
 * @param {string} folder the data folder
 * @param {{ sha: string, ok: boolean, exit?: number|null, timedOut?: boolean, command?: string, startedAt?: string, sec?: number }} r
 */
function write(folder, r, o = {}) {
  const f = o.fs ?? fs;
  const rec = {
    v: 1,
    sha: String(r.sha),
    ok: r.ok === true,
    exit: Number.isInteger(r.exit) ? r.exit : null,
    timedOut: r.timedOut === true,
    command: r.command ?? null,
    startedAt: r.startedAt ?? new Date().toISOString(),
    sec: Number.isFinite(r.sec) ? r.sec : null,
  };
  require('./store/fileBackend.js').writeText(fileIn(folder), `${JSON.stringify(rec, null, 2)}\n`, { fs: f, json: true });
  return rec;
}

/**
 * The pre-push verdict of a tip. Pure. { state, blocked, text }:
 *   - 'off': push.ciProof is off, so the local full gate is the proof before push (nothing to add);
 *   - 'not-set-up': ciProof on, push.prepush unset; said, never blocking;
 *   - 'missing' | 'stale' | 'red': no record, a record of another tip, or a red one: BLOCKED with the fix line;
 *   - 'green': a green record of exactly this tip;
 *   - 'covered' (CIPROOF-PREPUSH-1, owner 16.12: one proof per push, never two): `proof` (lib/gateEvidence.js pushProof
 *     of the same tip, which push-check and the push guard both pass, so they cannot disagree) is a green local full
 *     run, delta proof or CI run on exactly the tip, which runs everything the pre-push run does;
 *   - 'after-proof': the tip has no full or CI proof yet (missing or red). That proof is the one next step, and it
 *     covers the pre-push run once it is there, so the pre-push run never blocks beside it.
 *   Without `proof` (an older caller) the record alone decides, as before.
 * PUSH-DOCS-1 (owner 28.12): in push mode owner the owner's word decides, so 'missing' and 'stale' are said and hold
 * nothing. A red run still holds, also while the tip has no full or CI proof. Not for an agent's push (`agent`).
 * `unread`: there is a record, and it could not be read. It stays 'missing' and holds as a red one does, which it may be.
 * @param {{ cfg: object, evidence: object|null, sha: string, proof?: { verdict?: string, proof?: string|null } | null,
 *   agent?: boolean, unread?: boolean }} o
 */
function verdict({ cfg, evidence, sha, proof = null, agent = false, unread = false }) {
  if (cfg?.push?.ciProof !== true) return { state: 'off', blocked: false, text: null };
  const command = commandOf(cfg);
  if (!command) return { state: 'not-set-up', blocked: false, text: 'pre-push: not set up (push.prepush in queue.config.json names the short local run CI proof does not replace)' };
  const tip = String(sha ?? '').slice(0, 8);
  const ownerDecides = !agent && require('./pushBatch.js').ownerAskOn(cfg);
  if (proof && typeof proof === 'object') {
    if (proof.verdict === 'green' && (proof.proof === 'full' || proof.proof === 'ci' || proof.proof === 'delta')) {
      const what = proof.proof === 'ci' ? 'CI run' : proof.proof === 'delta' ? 'delta proof' : 'full run';
      return { state: 'covered', blocked: false, text: `pre-push: covered by the green ${what} on ${proof.docsOnly ? `${String(proof.base).slice(0, 8)}, only docs since` : tip}` };
    }
    // Only while the proof itself stops the push (lib/pushBatch.js batchVerdict): red always, missing while a pre-push
    // run is required.
    if (proof.verdict === 'red' || (proof.verdict === 'missing' && cfg?.push?.prepushRequired !== false && !ownerDecides))
      return { state: 'after-proof', blocked: false, text: `pre-push: not asked; the full or CI proof of ${tip} is the next step and covers it` };
  }
  // push.prepushRequired false (owner 15.12, the on/off switch): the last result is shown, nothing blocks on it.
  if (cfg?.push?.prepushRequired === false) {
    const last = evidence ? `last run ${evidence.ok ? 'green' : 'red'} on ${String(evidence.sha).slice(0, 8)}` : 'no run recorded';
    return { state: 'not-required', blocked: false, text: `pre-push: not required (push.prepushRequired off); ${last}` };
  }
  const fix = `run ${RUN} on the tip (it runs ${command})`;
  if (!evidence && unread) return { state: 'missing', blocked: true, text: `pre-push: the record (${FILE}) could not be read, so a red run may be hidden; ${fix}` };
  if (!evidence) return { state: 'missing', blocked: !ownerDecides, text: `pre-push: no run recorded for ${tip}; ${fix}` };
  if (!sha || evidence.sha !== sha) return { state: 'stale', blocked: !ownerDecides, text: `pre-push: the last run was on ${String(evidence.sha).slice(0, 8)}, not on the tip ${tip}; ${fix}` };
  // AUD-B2-1 (audit claim 7a): a run of another push.prepush command proves nothing about this one (the record keeps the
  // command it ran, write(); prepush.mjs always passes it). A record without one cannot show it ran this command: stale too.
  const ran = typeof evidence.command === 'string' ? evidence.command.trim() : '';
  if (ran !== command) {
    const what = ran ? `ran \`${ran}\`` : 'names no command';
    return { state: 'stale', blocked: !ownerDecides, text: `pre-push: the last run on ${tip} ${what}, not the configured push.prepush; ${fix}` };
  }
  if (!evidence.ok) {
    const why = evidence.timedOut ? 'timed out' : `red (exit ${evidence.exit ?? '?'})`;
    return { state: 'red', blocked: true, text: `pre-push: the run on ${tip} was ${why}; fix it, then ${fix}` };
  }
  return { state: 'green', blocked: false, text: `pre-push: green on ${tip} (${evidence.sec ?? '?'} s)` };
}

/** verdict() on the record in the data folder. Reads the file only. */
function check({ cfg, folder, sha, proof = null, agent = false }, o = {}) {
  const evidence = read(folder, o);
  return verdict({ cfg, evidence, sha, proof, agent, unread: evidence === null && isThere(folder, o) });
}

/** Is there a record file at all? Yes too when that cannot be seen: only a file that is not there is no record. */
function isThere(folder, o = {}) {
  try {
    (o.fs ?? fs).statSync(fileIn(folder));
    return true;
  } catch (e) {
    return e?.code !== 'ENOENT';
  }
}

/** The BLOCKED texts of a tip (push guard and push-check add them to PB.blockedTexts): [] unless check() blocks. */
function blockedTexts(args, o = {}) {
  const v = check(args, o);
  return v.blocked ? [v.text] : [];
}

/**
 * The top folders whose untracked files make a tree dirty (the source and test folders a pre-push run loads). An
 * untracked file elsewhere (a tool's attachments folder, a run artifact at the root) does not void a run. KS-S23
 * (review PREPUSH-1 light#4 L1, security#4 L1): also the other test roots of vitest.config.mjs (bench/, eslint-rules/)
 * and the folders a run can load (hooks/, demo/), and a root config file a run reads (ROOT_CONFIG).
 */
const SOURCE_DIRS = Object.freeze(['plugin', 'scripts', 'tests', 'test', 'src', 'lib', 'bench', 'eslint-rules', 'hooks', 'demo']);
/**
 * A root-level file a test run reads: package.json, a ts/js config (tsconfig*.json, jsconfig*.json), a vitest workspace,
 * an eslint or babel rc, a `*.config.<js|ts|json>` file (vitest, vite, eslint, babel ...), .npmrc, or a dotenv file (.env,
 * .env.<mode>). KS-S28 (review KS-S23 light#2 L1): narrowed from every root file that only starts with package, vite,
 * eslint or tsconfig (package-notes.md, eslint-report.json, .envrc), which voided a clean run for no reason.
 */
const ROOT_CONFIG =
  /^(package\.json|(tsconfig|jsconfig)([.-][^/]+)?\.json|vitest\.(workspace|projects)\.([cm]?[jt]s|json)|\.(eslintrc|babelrc)(\.[a-z]+)?|[^/]*\.config\.([cm]?[jt]s|json)|\.npmrc|\.env(\.[a-z0-9_-]+)*)$/i;

/**
 * The paths of `git status --porcelain --untracked-files=all` output that make a pre-push run test something other
 * than the committed tip: every tracked change (staged or not, a rename by its new name), and the untracked files (git
 * leaves out the ignored ones) under one of `sourceDirs` (default SOURCE_DIRS). Pure.
 */
function dirtyPaths(porcelain, { sourceDirs = SOURCE_DIRS } = {}) {
  const out = [];
  for (const l of String(porcelain ?? '').split(/\r?\n/)) {
    // Porcelain v1 by position: two status columns, a space, the path from column 3 (AUD-B2-1, audit claim 7b: a trimmed
    // length dropped ` M a`, a change to a 1-character root file). Only the line ending is stripped.
    if (l.length <= 3) continue;
    const p = l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop();
    if (!p.trim()) continue;
    const root = !p.includes('/');
    if (l.startsWith('??') && !(root ? ROOT_CONFIG.test(p) : sourceDirs.includes(p.split('/')[0]))) continue;
    out.push(p);
  }
  return out;
}

/** The line a dirty tree gets: what is dirty (at most 5 named) and what to do. Pure. */
function dirtyLine(paths, what = 'pre-push') {
  const shown = paths.slice(0, 5).join(', ');
  const more = paths.length > 5 ? ` and ${paths.length - 5} more` : '';
  return `${what}: the work tree has ${paths.length} uncommitted or untracked file(s) (${shown}${more}); commit or remove them first, so the run tests exactly the committed tip`;
}

module.exports = { FILE, DEFAULT_TIMEOUT_SEC, RUN, SOURCE_DIRS, ROOT_CONFIG, fileIn, commandOf, timeoutSecOf, parse, read, write, verdict, check, blockedTexts, dirtyPaths, dirtyLine };
