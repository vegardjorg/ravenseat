// =============================================================
// guardProve.js: `ravenseat guards prove <G-n>`, a sabotage run for one gate guard: break the guarded code on purpose in
// a throwaway copy of HEAD and see whether the guard's own command turns red (mutation testing: Lipton 1971; Petrovic
// and Ivankovic, Google, ICSE 2018 and 2021).
//
// Why: the registry counts a guard as protection from the day it is built, and its measures only say how often it was
// red. A guard that can never fail (it checks the wrong files, its test passes with or without the fix) stays green
// forever and looks like one that simply never had anything to catch. One run with the guarded code broken tells them
// apart.
//
// The run (prove):
//   1. The break, in this order, never guessed:
//        red-first  the gate task's fix undone: the diff of the task's merge commit (`Merge branch 'queue/<task>'`, else
//                   the newest commit whose message names `(<task>)`), without its tests, its fixture, the registry
//                   file and Markdown, applied in reverse. A diff that no longer applies at HEAD falls through.
//        registry   the patch the entry names: `sabotage: { patch: "<repo-relative patch file>", expect?: [...] }`.
//      Neither: NO_SABOTAGE ("no sabotage known"), and nothing is made or run.
//   2. A copy of HEAD under <dataFolder>/clean-gate (lib/gateClean.js make, the same names, links and cleanup as the
//      clean gate, so its sweep also removes a copy a killed run left), with the shared folders linked.
//   3. The guard's command in the copy, first unbroken (it must be green, else RED_BASE: nothing can be proven), then
//      with the break, each within the time budget, its whole process tree ended at the budget (lib/treeRun.js).
//   4. The result: CATCHES (red with the break), PARTIAL (red, but not every check `sabotage.expect` names shows in its
//      output), BLIND (green with the break), TIMEOUT, RED_BASE or ERROR. The copy is removed in every case.
// Only CATCHES, PARTIAL and BLIND are recorded: one `guardProve` row in the time log (proofRow), never in the tracked
// registry file. guardRegistry.measuresFor reads the newest row into measures.proof, and facts() gives the Checks tab
// its card (guard-blind, next to "A guard did not hold").
//
// On demand only here. Running it once after a gate task merges is a later step.
// Tested in lib/__tests__/guardProve.test.ts (real git repos, real copies, a real timeout).
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { escapeRe } = require('./escapeRe.js');

const EVENT = 'guardProve';
const RESULTS = Object.freeze(['CATCHES', 'PARTIAL', 'BLIND']);
/** The default time budget per command run (unbroken and broken each get it). */
const BUDGET_MS = 10 * 60 * 1000;
const EXPECT_MAX = 20;
const OUTPUT_MAX = 1 << 26;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const firstLine = (s) => String(s ?? '').trim().split(/\r?\n/)[0]?.slice(0, 200) ?? '';

/** A repo-relative path: one line, no drive, no leading slash, no .. part, not starting with a dash. */
function relPathError(v) {
  if (typeof v !== 'string' || !v.trim() || /[\r\n\u0000-\u001f\u007f]/.test(v) || v.length > 200) return 'must be one line of at most 200 characters';
  const t = v.trim().replace(/\\/g, '/');
  if (/^(?:\/|[A-Za-z]:)/.test(t) || t.split('/').includes('..') || t.startsWith('-')) return 'must be a path inside the repo, relative to its root';
  return null;
}

/**
 * The break the registry entry names, checked: { patch, expect } or { error }, or null when it names none.
 * expect: the checks (test names, words) that must show in the red output for CATCHES; none means any red is CATCHES.
 */
function sabotageOf(guard) {
  const s = guard?.sabotage;
  if (s == null) return null;
  if (!isObject(s)) return { error: 'sabotage must be an object { patch, expect? }' };
  const patch = text(s.patch);
  const e = patch ? relPathError(patch) : 'sabotage.patch is missing';
  if (e) return { error: `sabotage.patch ${e}` };
  const expect = (Array.isArray(s.expect) ? s.expect : []).map(text).filter(Boolean).slice(0, EXPECT_MAX);
  return { patch: patch.replace(/\\/g, '/'), expect };
}

/** The expected checks of an entry (from sabotage.expect), whichever break is used. */
const expectOf = (guard) => {
  const s = sabotageOf(guard);
  return s && !s.error ? s.expect : [];
};

/** Tests, fixtures, docs and the registry are the guard and its paperwork, not the fix: they stay when the fix is undone. */
const TESTISH = /(^|\/)(__tests__|__snapshots__|tests?|spec|fixtures?)\/|\.(test|spec)\.[^/]+$|_test\.[^/]+$|\.md$/i;

/** The files of a gate task's commit that are its fix (see TESTISH), in the order given. Pure. */
function fixFiles(names, { fixture = null, registryFile = null } = {}) {
  const skip = new Set([fixture, registryFile].filter(Boolean).map((p) => String(p).replace(/\\/g, '/')));
  return (Array.isArray(names) ? names : []).map((n) => String(n).trim().replace(/\\/g, '/')).filter((n) => n && !skip.has(n) && !TESTISH.test(n));
}

/**
 * The verdict of the broken run. Pure.
 * @param {{ status: number|null, timedOut?: boolean, error?: string|null, output?: string, expect?: string[] }} run
 * @returns {{ result: string, missing: string[] }}
 */
function classify({ status, timedOut = false, error = null, output = '', expect = [] }) {
  if (timedOut) return { result: 'TIMEOUT', missing: [] };
  if (error || status == null) return { result: 'ERROR', missing: [] };
  if (status === 0) return { result: 'BLIND', missing: [] };
  const out = String(output ?? '');
  const missing = (expect ?? []).filter((x) => !out.includes(x));
  return { result: missing.length ? 'PARTIAL' : 'CATCHES', missing };
}

/** The time log row of a recorded result (CATCHES, PARTIAL, BLIND); null for any other. Pure. */
function proofRow({ guard, result, source, head, files = [], ms = null, missing = [], time = new Date().toISOString() }) {
  if (!RESULTS.includes(result)) return null;
  return {
    time,
    event: EVENT,
    guard: guard?.id ?? null,
    result,
    source: source ?? null,
    head: head ? String(head).slice(0, 40) : null,
    files: (files ?? []).slice(0, 20),
    ...(missing?.length ? { missing: missing.slice(0, EXPECT_MAX) } : {}),
    ms,
  };
}

/** The guardProve rows of a time log's text (a half-written line is skipped). Pure. */
function rowsFromText(raw) {
  const out = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.includes(`"${EVENT}"`)) continue;
    try {
      const r = JSON.parse(line);
      if (r?.event === EVENT && typeof r.guard === 'string' && RESULTS.includes(r.result)) out.push(r);
    } catch {
      // error-ignored: a half-written line; the rest of the log still counts
    }
  }
  return out;
}

/** Newest proof row per guard id in a single O(R) pass over `rows`. Pure. */
function latestProofsMap(rows) {
  const bestByGuard = new Map();
  for (const r of rows ?? []) {
    if (r?.event !== EVENT || typeof r.guard !== 'string' || !RESULTS.includes(r.result)) continue;
    const prev = bestByGuard.get(r.guard);
    if (!prev || String(r.time ?? '') >= String(prev.time ?? '')) bestByGuard.set(r.guard, r);
  }
  const out = new Map();
  for (const [id, best] of bestByGuard) {
    out.set(id, { result: best.result, time: best.time ?? null, head: best.head ?? null, source: best.source ?? null });
  }
  return out;
}

/** The newest proof row of one guard in `rows` (any rows; others are skipped), or null. Pure. */
function latestProof(id, rows) {
  let best = null;
  for (const r of rows ?? []) {
    if (r?.event !== EVENT || r.guard !== id || !RESULTS.includes(r.result)) continue;
    if (!best || String(r.time ?? '') >= String(best.time ?? '')) best = r;
  }
  return best ? { result: best.result, time: best.time ?? null, head: best.head ?? null, source: best.source ?? null } : null;
}

/**
 * The Checks tab's facts: the active guards whose newest sabotage run was BLIND (and PARTIAL ones), as
 * { blind: [{ id, title, time }], partial: [...] }. Pure.
 */
function facts(registry, rows) {
  const blind = [];
  const partial = [];
  const proofs = latestProofsMap(rows);
  for (const g of registry?.guards ?? []) {
    if (!g?.id || g.status === 'retired') continue;
    const p = proofs.get(g.id) ?? null;
    if (!p) continue;
    const item = { id: g.id, title: g.title ?? '', time: p.time };
    if (p.result === 'BLIND') blind.push(item);
    else if (p.result === 'PARTIAL') partial.push(item);
  }
  return { blind, partial };
}

/** The card's line for facts().blind (at most three named). Pure. */
function blindLine(f) {
  const list = Array.isArray(f?.blind) ? f.blind : [];
  if (!list.length) return null;
  const shown = list.slice(0, 3).map((g) => `${g.id} ${g.title}`.trim() + (g.time ? ` (${String(g.time).slice(0, 10)})` : ''));
  const more = list.length > 3 ? ` And ${list.length - 3} more.` : '';
  return `Stayed green with the guarded code broken on purpose: ${shown.join('; ')}.${more}`;
}

// ---- the run -----------------------------------------------------------------------------------------------------------

/** git, with hooks off (an empty hooks folder is not needed for read-only commands; apply runs no hook). */
function gitDefault(args, cwd) {
  return spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20 });
}


/**
 * The commit that holds the gate task's fix and its parent: { sha, parent } or null. The merge is found under any branch
 * prefix (`Merge branch '<prefix><task>'`, a project's branchPrefix need not be queue/; B7-SETTINGS-PRUNE-PERMS).
 */
function taskCommit(task, { root, git = gitDefault }) {
  if (!task) return null;
  const find = (extra) => {
    const r = git(['log', '-n', '1', '--format=%H', ...extra, 'HEAD'], root);
    return r.status === 0 ? firstLine(r.stdout) : '';
  };
  const merge = find(['--merges', '--extended-regexp', `--grep=^Merge branch '([^']*/)?${escapeRe(task)}'`]);
  const sha = merge || find(['--no-merges', '--fixed-strings', `--grep=(${task})`]);
  return sha ? { sha, parent: `${sha}^1` } : null;
}

/**
 * The break for `guard`: { source, patchText, expect } from the red-first diff or the registry, { none: reason } when
 * there is none. The registry patch is read in the copy (the file as HEAD has it), so it is resolved later.
 */
function breakPlan(guard, { root, registryFile = null, git = gitDefault }) {
  const tried = [];
  const c = taskCommit(text(guard?.task), { root, git });
  if (c) {
    const n = git(['diff', '--name-only', c.parent, c.sha], root);
    const files = n.status === 0 ? fixFiles(n.stdout.split(/\r?\n/), { fixture: guard.fixture, registryFile }) : [];
    if (files.length) {
      const d = git(['diff', '--binary', c.parent, c.sha, '--', ...files], root);
      if (d.status === 0 && d.stdout.trim()) return { source: 'red-first', patchText: d.stdout, reverse: true, commit: c.sha, files };
    }
    tried.push(`the commit of ${guard.task} (${c.sha.slice(0, 8)}) changes no code besides its tests`);
  } else if (text(guard?.task)) tried.push(`no commit of ${guard.task} found in the history`);
  const s = sabotageOf(guard);
  if (s?.error) return { none: `the registry entry's ${s.error}` };
  if (s) return { source: 'registry', patchFile: s.patch, reverse: false, tried };
  return { none: `no sabotage known${tried.length ? `: ${tried.join('; ')}` : ''}, and the registry entry names none (sabotage.patch)` };
}

/**
 * Applies a plan in the copy: { ok, files } or { ok: false, error }. check: only `git apply --check` (nothing changes),
 * so prove knows before any gate run whether the break applies.
 */
function applyBreak(plan, folder, { git = gitDefault, scratch, check = false }) {
  let file = null;
  if (plan.patchText != null) {
    fs.mkdirSync(scratch, { recursive: true });
    file = path.join(scratch, `prove-${process.pid}-${Date.now()}${check ? '-check' : ''}.patch`);
    fs.writeFileSync(file, plan.patchText);
  } else file = path.join(folder, ...plan.patchFile.split('/'));
  try {
    if (!fs.existsSync(file)) return { ok: false, error: `the patch ${plan.patchFile} is not in HEAD` };
    const r = git(['apply', '--whitespace=nowarn', ...(check ? ['--check'] : []), ...(plan.reverse ? ['-R'] : []), file], folder);
    if (r.status !== 0) return { ok: false, error: `the break does not apply at HEAD (${firstLine(r.stderr) || `exit ${r.status}`})` };
    if (check) return { ok: true, files: [] };
    const n = git(['diff', '--name-only'], folder);
    const files = n.status === 0 ? n.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    if (!files.length) return { ok: false, error: 'the break changed no file' };
    return { ok: true, files };
  } finally {
    if (plan.patchText != null) fs.rmSync(file, { force: true });
  }
}

/**
 * One sabotage run. Never throws; the copy is removed in every case (removed: false with the reason when it could not
 * be, and the clean gate's sweep tries again).
 * @param {object} guard the registry entry
 * @param {{ root: string, base: string, head?: string, budgetMs?: number, links?: string[], registryFile?: string|null,
 *   git?: Function, run?: Function, copies?: object, now?: () => string }} o
 *   root: the checkout to copy (its HEAD); base: the copies' folder (<dataFolder>/clean-gate); run: lib/treeRun.js
 *   runBounded; copies: lib/gateClean.js (make, linkShared, removeCopy).
 * @returns {{ id, result, source, detail, head, files, missing, ms, removed, row }}
 */
function prove(guard, o) {
  const { root, base, budgetMs = BUDGET_MS, links = [], registryFile = null, git = gitDefault, now = () => new Date().toISOString() } = o;
  const run = o.run ?? require('./treeRun.js').runBounded;
  const GC = o.copies ?? require('./gateClean.js');
  const out = { id: guard?.id ?? null, result: 'NO_SABOTAGE', source: null, detail: '', head: null, files: [], missing: [], ms: null, removed: null, row: null };
  if (guard?.kind !== 'gate' || !text(guard?.command)) {
    out.result = 'ERROR';
    out.detail = `${out.id} is not a gate guard with a command: there is nothing to run`;
    return out;
  }
  let plan = breakPlan(guard, { root, registryFile, git });
  if (plan.none) {
    out.detail = plan.none;
    return out;
  }
  out.source = plan.source;
  const h = git(['rev-parse', 'HEAD'], root);
  out.head = h.status === 0 ? firstLine(h.stdout) : o.head ?? null;
  if (!out.head) return { ...out, result: 'ERROR', detail: 'no HEAD commit to copy' };
  const made = GC.make({ base, cwd: root, sha: out.head });
  let res;
  try {
    res = inCopy();
  } catch (e) {
    res = { ...out, result: 'ERROR', detail: `the run stopped: ${e?.message ?? e}` };
  } finally {
    if (made.name) {
      const r = GC.removeCopy({ base, name: made.name, gitCwd: root });
      (res ??= { ...out, result: 'ERROR', detail: 'the run stopped' }).removed = r.removed ? true : r.reason;
    }
  }
  return res;

  function inCopy() {
    if (!made.ok) return { ...out, result: 'ERROR', detail: `the copy could not be made: ${made.error}` };
    if (links.length) {
      const l = GC.linkShared({ base, name: made.name, folder: made.folder, links, from: [root] });
      if (!l.ok) return { ...out, result: 'ERROR', detail: l.error };
    }
    // B7-SETTINGS-PRUNE-PERMS (audit 2.7): know before the gate run whether the break applies. A red-first diff that no
    // longer applies at HEAD falls back to the registry's sabotage.patch; with neither, nothing runs (was: up to the
    // whole budget spent on the unbroken run, then ERROR).
    const usable = applyBreak(plan, made.folder, { git, scratch: base, check: true });
    if (!usable.ok) {
      const s = sabotageOf(guard);
      if (plan.source !== 'red-first' || !s || s.error) return { ...out, result: 'ERROR', detail: usable.error };
      plan = { source: 'registry', patchFile: s.patch, reverse: false };
      out.source = 'registry';
      const again = applyBreak(plan, made.folder, { git, scratch: base, check: true });
      if (!again.ok) return { ...out, result: 'ERROR', detail: `${usable.error}; the registry's sabotage.patch: ${again.error}` };
    }
    const cmd = text(guard.command);
    const once = () => {
      const t = Date.now();
      const r = run(cmd, { cwd: made.folder, timeoutMs: budgetMs, maxBuffer: OUTPUT_MAX });
      return { ...r, ms: Date.now() - t, output: `${r?.stdout ?? ''}\n${r?.stderr ?? ''}` };
    };
    const clean = once();
    if (clean.timedOut) return { ...out, result: 'TIMEOUT', detail: `the unbroken run went over the budget (${Math.round(budgetMs / 1000)} s)` };
    if (clean.error || clean.status !== 0)
      return { ...out, result: 'RED_BASE', detail: `the guard is red without the break (exit ${clean.status ?? clean.error?.code ?? '?'}): nothing can be proven` };
    const applied = applyBreak(plan, made.folder, { git, scratch: base });
    if (!applied.ok) return { ...out, result: 'ERROR', detail: applied.error };
    out.files = applied.files;
    const broken = once();
    out.ms = broken.ms;
    const v = classify({ status: broken.status, timedOut: broken.timedOut, error: broken.error ? String(broken.error.message ?? broken.error) : null, output: broken.output, expect: expectOf(guard) });
    out.result = v.result;
    out.missing = v.missing;
    out.detail =
      v.result === 'CATCHES' ? `red with the break (exit ${broken.status})`
      : v.result === 'PARTIAL' ? `red, but these expected checks did not show: ${v.missing.join(', ')}`
      : v.result === 'BLIND' ? 'stayed green with the guarded code broken'
      : v.result === 'TIMEOUT' ? `the broken run went over the budget (${Math.round(budgetMs / 1000)} s)`
      : 'the command could not run';
    out.row = proofRow({ guard, result: out.result, source: out.source, head: out.head, files: out.files, ms: out.ms, missing: out.missing, time: now() });
    return out;
  }
}

/** The lines the CLI prints for a result. Pure. */
function resultLines(r, { cli = 'ravenseat' } = {}) {
  const lines = [];
  if (r.result === 'NO_SABOTAGE') lines.push(`${r.id}: ${r.detail}. Nothing was run.`, `Name a break: "sabotage": { "patch": "<patch file in the repo>" } in the entry, then ${cli} guards prove ${r.id}.`);
  else lines.push(`${r.id}: ${r.result}${r.source ? ` (break from ${r.source === 'red-first' ? "the gate task's fix undone" : 'the registry entry'})` : ''}: ${r.detail}.`);
  if (r.files?.length) lines.push(`  broken: ${r.files.slice(0, 5).join(', ')}${r.files.length > 5 ? ` and ${r.files.length - 5} more` : ''}`);
  if (r.row) lines.push(`  recorded in the time log (measures.proof), not in the registry file.`);
  if (r.removed != null && r.removed !== true) lines.push(`  The copy was not removed: ${r.removed}`);
  return lines;
}

module.exports = {
  EVENT,
  RESULTS,
  BUDGET_MS,
  sabotageOf,
  fixFiles,
  classify,
  proofRow,
  rowsFromText,
  latestProof,
  latestProofsMap,
  facts,
  blindLine,
  taskCommit,
  breakPlan,
  prove,
  resultLines,
};
