// =============================================================
// queue-board/data/securityAudit.mjs: the last security audit for the board (AU-4), the part `securityAudit` of GET
// /api/state: its coverage, its open findings, what changed since the run before and what it cost.
//
// It only reads the run files `ravenseat audit` writes (<dataFolder>/audit/<run>/, cli/audit.mjs); the diff is
// lib/auditLedger.js diffRuns. A run is complete when it was not scoped, no file was left out with --exclude and every
// unit is answered (lib/auditLedger.js isComplete, also used by `ravenseat audit report`). A file that is missing, is not JSON or holds a
// state this version does not know is an `error` that names the file (its name and its run, no path and no text from
// it), never a zero. In demo mode nothing is read. The exploit text of a finding is never sent.
//
// Used by: queue-board/data/state.mjs. Tested in: lib/__tests__/boardSecurityAudit.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { stampOf } from './plans.mjs';

const require = createRequire(import.meta.url);
const A = require('../../lib/auditLedger.js');
const { parseJson } = require('../../lib/stateFile.js');

/** The runs of the security lens (audit-checklists/security.json `short`). */
const PREFIX = 'AU-SEC-';
/** How many findings of one kind go to the page; the rest are counted. */
const LIST_MAX = 200;
const RANK = { H: 0, M: 1, L: 2 };

/** An error the page may show: `where` names the file, without its path. `ofRun`: it is a file of one run. */
const trouble = (where, code, ofRun = false) => Object.assign(new Error(where), { where, code, ofRun });
const runTrouble = (id, name, code) => trouble(`${name} in ${id}`, code, true);
/** What the page is told about an error. One nobody made here can hold a path, so its own text is never sent. */
const whereOf = (e) => e?.where ?? 'a file of the audit';
/** The codes of a file that is there but could not be opened, often only for a moment (a lock). */
const NO_ACCESS = ['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE'];
/** The way on after an error: 'again', 'repair' when the file of a run is named, or null when there is no advice to give. */
const wayOf = (e) => (NO_ACCESS.includes(e?.code) ? 'again' : e?.ofRun ? 'repair' : null);

/** One run file as JSON. The error names the file and never quotes what is in it. */
function readFile(dir, id, name, fsImpl) {
  let text;
  try {
    text = fsImpl.readFileSync(path.join(dir, id, name), 'utf8');
  } catch (e) {
    throw runTrouble(id, name, e?.code);
  }
  try {
    return parseJson(text);
  } catch {
    throw runTrouble(id, name);
  }
}

const isFindings = (list) =>
  Array.isArray(list) && list.every((f) => typeof f?.fingerprint === 'string' && A.VERDICTS.includes(f.verdict) && A.STATUSES.includes(f.status));

/** The units and findings of a run, checked: an unknown state would otherwise be left out of every count. */
function readRun(dir, run, fsImpl) {
  const bad = (name) => runTrouble(run.id, name);
  const units = readFile(dir, run.id, 'units.json', fsImpl);
  if (!Array.isArray(units) || !units.length || !units.every((u) => typeof u?.id === 'string' && A.STATES.includes(u.state))) throw bad('units.json');
  const findings = readFile(dir, run.id, 'findings.json', fsImpl);
  if (!isFindings(findings)) throw bad('findings.json');
  return { run, units, findings };
}

/** The runs of the lens, oldest first (as cli/audit.mjs runsOf). A folder without run.json is no run. */
function runsIn(dir, names, fsImpl) {
  const runs = [];
  for (const id of names) {
    let run;
    try {
      run = readFile(dir, id, 'run.json', fsImpl);
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw e;
    }
    const at = Date.parse(run?.created);
    if (!Number.isFinite(at) || run.id !== id || !Array.isArray(run.scope) || !A.leftOutOf(run) || !isFindings(run.unchecked ?? [])) throw runTrouble(id, 'run.json');
    runs.push({ at, run });
  }
  return runs.sort((x, y) => x.at - y.at || x.run.id.localeCompare(y.run.id, 'en', { numeric: true })).map((r) => r.run);
}

/** What the run cost, from the optional `cost: { tokens, usd }` in run.json (no command writes it yet); null without it. */
export function costOf(run) {
  const n = (x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : null);
  const [tokens, usd] = [n(run.cost?.tokens), n(run.cost?.usd)];
  return tokens === null && usd === null ? null : { tokens, usd };
}

/** One finding for the page: text and place only. */
function rowOf(f) {
  const last = Array.isArray(f.trace) ? f.trace.at(-1) : null;
  const where = last?.file ? `${last.file}${Number.isInteger(last.line) ? `:${last.line}` : ''}` : (A.parseFingerprint(f.fingerprint)?.path ?? '-');
  return { id: f.fingerprint, title: String(f.title ?? f.fingerprint), severity: f.severity ?? null, item: f.checklist_item ?? null, where };
}
const bySeverity = (x, y) => (RANK[x.severity] ?? 3) - (RANK[y.severity] ?? 3) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
const listOf = (rows) => ({ count: rows.length, rows: rows.sort(bySeverity).slice(0, LIST_MAX) });

/** The findings by state: the open ones as lists (`since`: new or still_open, null without a diff), the closed ones counted. */
function findingsOf(findings, diff) {
  const since = new Map(['new', 'still_open'].flatMap((b) => (diff?.[b] ?? []).map((e) => [e.fingerprint, b])));
  const open = findings.filter((f) => f.status === 'open' && f.verdict !== 'rejected');
  const of = (verdict) => listOf(open.filter((f) => f.verdict === verdict).map((f) => ({ ...rowOf(f), since: since.get(f.fingerprint) ?? null })));
  const closed = { fixed: 0, 'accepted-risk': 0, 'false-positive': 0, rejected: 0 };
  for (const f of findings) if (!open.includes(f)) closed[f.verdict === 'rejected' ? 'rejected' : f.status] += 1;
  return { open: open.length, confirmed: of('confirmed'), needsValidation: of('needs_validation'), closed };
}

/** The last run as the board shows it, or null when there is none. Throws when it cannot be read. */
function lastAudit(dir, names, fsImpl) {
  const runs = runsIn(dir, names, fsImpl);
  if (!runs.length) return null;
  const last = readRun(dir, runs.at(-1), fsImpl);
  const { run, units } = last;
  const scoped = run.partial_scope !== false;
  let diff = null;
  let changes = null;
  if (run.prior) {
    try {
      const prior = A.isRunId(run.prior) ? runs.find((r) => r.id === run.prior) : null;
      if (!prior) throw runTrouble(A.isRunId(run.prior) ? run.prior : run.id, 'run.json');
      diff = A.diffRuns({ findings: A.priorFindings(run, readRun(dir, prior, fsImpl).findings) }, last);
      const of = (bucket) => listOf(diff[bucket].map((e) => rowOf(e.after ?? e.before)));
      // `unlisted`: the file of the finding is in no unit of this run (gone, moved or left out), so nobody could read it.
      const listed = new Set(units.flatMap((u) => (Array.isArray(u.files) ? u.files.map(A.normalizePath) : [])));
      const notRechecked = of('not_rechecked');
      for (const r of notRechecked.rows) {
        const file = A.parseFingerprint(r.id)?.path;
        r.unlisted = !listed.has(file);
        // The row then names that file, not the one the last trace step is in: the note is about it.
        if (r.unlisted && file && !r.where.startsWith(`${file}:`)) r.where = file;
      }
      changes = { from: prior.id, counts: diff.counts, fixed: of('fixed'), notRechecked, dismissed: of('dismissed') };
    } catch (e) {
      diff = null;
      changes = { error: whereOf(e) };
    }
  }
  return {
    id: run.id,
    at: run.created,
    scope: scoped ? run.scope.map(String) : null,
    leftOut: A.leftOutOf(run),
    complete: A.isComplete(run, units),
    coverage: A.coverageOf(units),
    cost: costOf(run),
    findings: findingsOf(last.findings, diff),
    changes,
  };
}

/**
 * The reader with its cache: now({ folder, demo }) -> { demo, error, run }, with an error also `way` (wayOf). Never
 * throws. `run` null without an error: no security audit has been run. The files are read again only when one of them changed; an error is never kept, also not
 * one about the run before (changes.error).
 */
export function securityAuditReader({ fsImpl = fs } = {}) {
  let kept = { key: null, value: null };
  return function now({ folder, demo }) {
    if (demo) return { demo: true, error: null, run: null };
    const dir = path.join(folder, 'audit');
    try {
      let names;
      try {
        names = fsImpl.readdirSync(dir).filter((d) => A.isRunId(d) && d.startsWith(PREFIX));
      } catch (e) {
        if (e?.code !== 'ENOENT') throw trouble('the audit folder', e?.code);
        names = [];
      }
      const key = JSON.stringify([dir, names.map((d) => [d, ...['run.json', 'units.json', 'findings.json'].map((f) => stampOf(path.join(dir, d, f)))])]);
      if (kept.key !== key) {
        const value = lastAudit(dir, names, fsImpl);
        kept = { key: value?.changes?.error ? null : key, value };
      }
      return { demo: false, error: null, run: kept.value };
    } catch (e) {
      kept = { key: null, value: null };
      return { demo: false, error: whereOf(e), way: wayOf(e), run: null };
    }
  };
}
