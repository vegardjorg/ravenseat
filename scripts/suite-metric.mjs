#!/usr/bin/env node
// =============================================================
// scripts/suite-metric.mjs: full-suite time per release, so the trend is seen and treated as a budget (SUITE-METRIC).
//
// Why: the full suite went from 25 to 38 minutes median in three weeks (load review 2026-12-10, section 2.2 A), and
// every gate pays for it. Nothing showed that growth per release, so it was found by hand. This prints one row per
// release: runs, median, p85 and max of the suite step of green full gates, and the change against the release before.
//
// Source: the `gate` rows of times.jsonl (kind full, ok true). The suite step is the duration of the gate commands that
// run the tests (test-phases, vitest, npm test); lint and redteam are left out, so the number is the suite alone. A row
// with no such step is not counted. A row belongs to the first release tag (v*) created at or after its time; rows
// after the newest tag are "unreleased".
//
// Usage: node scripts/suite-metric.mjs [--log <times.jsonl>] [--last N] [--budget <minutes>] [--check] [--json]
//   --budget: says whether the newest release (unreleased when it has runs) is over the median budget.
//   --check:  with --budget, exit 1 when it is over (for a release checklist). Without --check the exit is 0.
// The log: --log, else QUEUE_TIME_LOG, else <main checkout>/<dataFolder>/times.jsonl (dataFolder from
// queue.config.json, default scripts/.queue), and its month archives beside it (times-YYYY-MM*.jsonl). Read only; tested in scripts/__tests__/suiteMetric.test.mjs.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Gate commands that run the test suite (their durations are the suite time). */
export const SUITE_STEP = /test-phases|vitest|\bnpm (run )?test\b|test-changed/;
export const UNRELEASED = 'unreleased';

/** Seconds of the suite step of one times.jsonl row, or null when the row is not a green full gate with a suite step. */
export function suiteSeconds(row) {
  if (!row || row.event !== 'gate' || row.kind !== 'full' || row.ok !== true) return null;
  const d = row.durations && typeof row.durations === 'object' ? row.durations : null;
  if (!d) return null;
  let sum = 0;
  let found = false;
  for (const [cmd, s] of Object.entries(d)) {
    if (!SUITE_STEP.test(cmd) || !Number.isFinite(Number(s))) continue;
    sum += Number(s);
    found = true;
  }
  return found ? sum : null;
}

/** The value at quantile q (0..1) of a sorted list, nearest rank. */
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}

/** times.jsonl text to rows; a broken line is skipped. */
export function parseRows(text) {
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // error-ignored: a half-written line is not a row
    }
  }
  return out;
}

/**
 * Groups the suite times by release. tags: [{ name, time }] (ISO times, any order). Returns the releases that have runs,
 * oldest first: [{ release, runs, median_s, p85_s, max_s, change_pct }] (change_pct against the previous row's median).
 */
export function byRelease(rows, tags) {
  const order = (tags ?? [])
    .map((t) => ({ name: t.name, ms: Date.parse(t.time) }))
    .filter((t) => t.name && Number.isFinite(t.ms))
    .sort((a, b) => a.ms - b.ms);
  const buckets = new Map();
  for (const r of rows ?? []) {
    const s = suiteSeconds(r);
    const ms = Date.parse(r?.time);
    if (s == null || !Number.isFinite(ms)) continue;
    const tag = order.find((t) => t.ms >= ms);
    const name = tag ? tag.name : UNRELEASED;
    if (!buckets.has(name)) buckets.set(name, []);
    buckets.get(name).push(s);
  }
  const names = [...order.map((t) => t.name), UNRELEASED].filter((n) => buckets.has(n));
  const out = [];
  for (const release of names) {
    const v = buckets.get(release).sort((a, b) => a - b);
    const median = quantile(v, 0.5);
    const prev = out[out.length - 1];
    out.push({
      release,
      runs: v.length,
      median_s: round(median),
      p85_s: round(quantile(v, 0.85)),
      max_s: round(v[v.length - 1]),
      change_pct: prev && prev.median_s > 0 ? Math.round(((median - prev.median_s) / prev.median_s) * 100) : null,
    });
  }
  return out;
}

const round = (s) => (s == null ? null : Math.round(s * 10) / 10);
/** 1234.5 -> "20.6 min". */
export const minutes = (s) => (s == null ? '-' : `${(s / 60).toFixed(1)} min`);

/** The budget verdict for the newest release: { release, median_s, budget_s, over } or null without data or budget. */
export function budgetVerdict(releases, budgetMinutes) {
  const b = Number(budgetMinutes);
  if (!Number.isFinite(b) || b <= 0 || !releases.length) return null;
  const last = releases[releases.length - 1];
  return { release: last.release, median_s: last.median_s, budget_s: b * 60, over: last.median_s > b * 60 };
}

/** The printed table (and the budget line when one is given). */
export function lines(releases, verdict = null) {
  if (!releases.length) return ['Suite time per release: no green full gate with a suite step in the log.'];
  const out = ['Suite time per release (green full gates, suite step only):', 'release      runs  median     p85        max        change'];
  for (const r of releases) {
    const change = r.change_pct == null ? '-' : `${r.change_pct > 0 ? '+' : ''}${r.change_pct}%`;
    out.push(
      `${r.release.padEnd(12)} ${String(r.runs).padStart(4)}  ${minutes(r.median_s).padEnd(10)} ${minutes(r.p85_s).padEnd(10)} ${minutes(r.max_s).padEnd(10)} ${change}`,
    );
  }
  if (verdict)
    out.push(
      `Budget: ${verdict.release} median ${minutes(verdict.median_s)} against ${minutes(verdict.budget_s)}: ${verdict.over ? 'OVER budget' : 'within budget'}.`,
    );
  return out;
}

/** The main checkout's root (a worktree's data folder is the main tree's), else the cwd. */
function mainRoot(cwd) {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common ? path.dirname(common) : cwd;
}

/** The times.jsonl path: --log, QUEUE_TIME_LOG, else <root>/<dataFolder>/times.jsonl. */
export function logPath(root, { log, env = process.env } = {}) {
  if (log) return path.resolve(log);
  if (env.QUEUE_TIME_LOG) return env.QUEUE_TIME_LOG;
  let folder = 'scripts/.queue';
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'queue.config.json'), 'utf8'));
    if (typeof cfg?.dataFolder === 'string' && cfg.dataFolder) folder = cfg.dataFolder;
  } catch {
    // error-ignored: no config means the default folder
  }
  return path.join(root, folder, 'times.jsonl');
}

/**
 * The month archives beside the log (lib/timeLogArchive.js rotates times.jsonl to times-2026-10.jsonl, and a second one
 * of a month gets a suffix), oldest first, then the log itself. names: the folder's file names.
 */
export function logFiles(names, logName) {
  const stem = logName.replace(/\.jsonl$/i, '');
  const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const month = new RegExp(`^${esc}-\\d{4}-\\d{2}[^/\\\\]*\\.jsonl$`, 'i');
  return [...(names ?? []).filter((n) => month.test(n)).sort(), logName];
}

/** Release tags (v*) with their creation time. */
function releaseTags(root) {
  const r = spawnSync('git', ['for-each-ref', 'refs/tags/v*', '--format=%(refname:short) %(creatordate:iso-strict)'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) return [];
  return r.stdout
    .split(/\r?\n/)
    .map((l) => l.trim().split(' '))
    .filter((p) => p.length === 2)
    .map(([name, time]) => ({ name, time }));
}

export function parseArgs(argv) {
  const o = { log: null, last: 10, budget: null, check: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--log') o.log = argv[++i];
    else if (a === '--last') o.last = Math.max(1, Number.parseInt(argv[++i], 10) || 10);
    else if (a === '--budget') o.budget = Number(argv[++i]);
    else if (a === '--check') o.check = true;
    else if (a === '--json') o.json = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`suite-metric: ${e.message}`);
    process.exit(2);
  }
  const root = mainRoot(process.cwd());
  const file = logPath(root, { log: o.log });
  let names = [];
  try {
    names = fs.readdirSync(path.dirname(file));
  } catch {
    // error-ignored: no folder means no log, said below
  }
  const rows = [];
  let read = 0;
  for (const name of logFiles(names, path.basename(file))) {
    try {
      rows.push(...parseRows(fs.readFileSync(path.join(path.dirname(file), name), 'utf8')));
      read++;
    } catch {
      // error-ignored: a missing archive or log is counted as no rows
    }
  }
  if (!read) {
    console.log(`Suite time per release: no log at ${file}.`);
    return;
  }
  const all = byRelease(rows, releaseTags(root));
  const shown = all.slice(-o.last);
  const verdict = budgetVerdict(all, o.budget);
  if (o.json) console.log(JSON.stringify({ log: file, releases: shown, budget: verdict }));
  else for (const l of lines(shown, verdict)) console.log(l);
  if (o.check && verdict?.over) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
