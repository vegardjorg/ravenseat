// =============================================================
// queue-board/data/advReview.mjs: the adversarial review for the board (ADV-REVIEW-2), the part `advReview` of GET
// /api/state: the settings, which agents can be chosen, the count of commits, the running review and the last results.
//
// Every rule is lib/advReview.js; this module only reads. With the setting off no git is read. What cannot be read is an
// `error` with the reason, never a zero. In demo mode nothing of this project is read. The last results come from the
// joint lists (<dataFolder>/adv-review/AR-<n>-list.md, the newest five are kept) and the verdicts in the finding log.
//
// Used by: queue-board/data/state.mjs. Tested in: lib/__tests__/boardAdvReview.test.ts.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { stampOf } from './plans.mjs';

const require = createRequire(import.meta.url);
const AR = require('../../lib/advReview.js');
const FAMILY = require('../../lib/store/families.js').family('adv-review');

/** How long the count is kept while nothing else changed: one or two git calls. */
const COUNT_MS = 30_000;
const DEMO_COUNT = 6;
const ERROR_MAX = 200;

const reasonOf = (e) => String(e?.message ?? e).split('\n')[0].slice(0, ERROR_MAX);

/** Each agent that can be chosen: { name, ok, reason }. Whether its program is installed comes with Settings (clients). */
export function agentChoices() {
  return AR.AGENTS.map((name) => {
    const reason = AR.chooseAgents([name]).refused[0]?.reason ?? null;
    return { name, ok: reason === null, reason };
  });
}

/**
 * One joint list as numbers: { from, to, findings, missing, groups }, `groups` the finding ids of each finding. Only the
 * part the review itself wrote is read: the whole answers under it are data. Null when it has no findings part.
 */
export function readList(text) {
  const lines = String(text).split(/\r?\n/);
  const at = lines.indexOf('## Findings');
  if (at < 0) return null;
  const range = /^# Adversarial review AR-\d+: ([0-9a-f]+)\.\.([0-9a-f]+)$/.exec(lines[0]) ?? [];
  const miss = lines.indexOf('Missing answers:');
  const missing = [];
  for (let i = miss + 1; miss >= 0 && i < at && lines[i].startsWith('- '); i += 1) missing.push(lines[i].slice(2));
  const end = lines.findIndex((l, i) => i > at && l.startsWith('## '));
  const rows = lines.slice(at + 1, end < 0 ? undefined : end).filter((l) => l.startsWith('- ['));
  const groups = rows.map((l) => [...l.slice(l.lastIndexOf('] From: ') + 1).matchAll(/\((F-\d+)\)/g)].map((m) => m[1]));
  return { from: range[1] ?? null, to: range[2] ?? null, findings: rows.length, missing, groups };
}

/** What the findings were judged as. `rows`: the finding log. Null when none of them is in the log: then nobody knows. */
export function judged(groups, rows) {
  const verdicts = new Map(rows.map((r) => [r.id, r.verdict ?? null]));
  const ids = groups.flat();
  if (groups.length && !ids.some((id) => verdicts.has(id))) return null;
  const out = { real: 0, rejected: 0, known: 0, open: 0 };
  for (const g of groups) {
    const got = g.map((id) => verdicts.get(id));
    if (got.includes('accepted')) out.real += 1;
    else if (got.includes('duplicate')) out.known += 1;
    else if (got.includes('false-positive')) out.rejected += 1;
    else out.open += 1;
  }
  return out;
}

/** The last results, newest first: { id, at, from, to, findings, missing, judged } or { id, at, error }. */
export function lastResults(folder, { readLog, fsImpl = fs }) {
  const dir = path.join(folder, FAMILY.dir);
  let names;
  try {
    names = fsImpl.readdirSync(dir);
  } catch (e) {
    if (e?.code === 'ENOENT') return [];
    throw e;
  }
  const ids = names.map((n) => /^AR-(\d+)-list\.md$/.exec(n)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => b - a);
  const lists = ids.map((n) => {
    const file = path.join(dir, `AR-${n}-list.md`);
    const base = { id: `AR-${n}`, at: null };
    try {
      base.at = new Date(fsImpl.statSync(file).mtimeMs).toISOString();
      const list = readList(fsImpl.readFileSync(file, 'utf8'));
      return list ? { ...base, ...list } : { ...base, error: 'The list has no findings part.' };
    } catch (e) {
      return { ...base, error: `The list cannot be read (${e?.code ?? reasonOf(e)}).` };
    }
  });
  let rows = [];
  if (lists.some((l) => l.groups?.length)) {
    try {
      rows = readLog();
    } catch {
      rows = []; // error-ignored: judged() then says that nobody knows, never that nothing was judged
    }
  }
  return lists.map(({ groups, ...l }) => (groups ? { ...l, judged: judged(groups, rows) } : l));
}

/**
 * The reader with its caches: now({ folder, config, base, git, demo, now, readLog }) -> what the board shows. Never throws.
 *   enabled, every, agents: the settings. choices: agentChoices.
 *   count: commits since the last reviewed one; null with the setting off, before the first pulse (`started` false) or
 *   when it cannot be read (`error`).
 *   running: { id, at, answered, total, missing } or null. failed: the last try nobody answered, or null.
 *   results: lastResults. resultsError: why they cannot be read.
 */
export function advReviewReader() {
  let counted = { key: null, at: 0, value: null };
  let listed = { key: null, value: null };

  function countNow({ s, base, git, now }) {
    const key = JSON.stringify([s.last ?? null, s.base ?? null, base]);
    if (counted.key === key && now - counted.at < COUNT_MS) return counted.value;
    const d = { base, git };
    const tip = AR.tipOf(d);
    let value;
    if (!tip) value = { error: `git cannot read ${base}` };
    // The first time, and after a rewritten base, the next pulse starts the count at the tip.
    else if (!s.last || (s.base ?? base) !== base) value = { started: false };
    else {
      const on = AR.isAncestor(d, s.last, tip);
      const n = on ? String(git(['rev-list', '--count', `${s.last}..${tip}`]) ?? '').trim() : '';
      if (on === false) value = { started: false };
      else value = /^\d+$/.test(n) ? { count: Number(n) } : { error: 'git could not count the commits since the last review' };
    }
    counted = { key, at: now, value };
    return value;
  }

  function resultsNow({ folder, stamp, readLog }) {
    const key = JSON.stringify([folder, stamp, stampOf(path.join(folder, FAMILY.dir)), stampOf(path.join(folder, 'findings.jsonl'))]);
    if (listed.key !== key) listed = { key, value: lastResults(folder, { readLog }) };
    return listed.value;
  }

  return function now(o) {
    const { enabled, every, agents } = AR.settingsOf(o.config);
    const out = { enabled, every, agents, choices: agentChoices(), count: null, started: true, error: null, running: null, failed: null, results: [], resultsError: null };
    if (o.demo) return { ...out, count: enabled ? DEMO_COUNT % every : null };
    let s;
    try {
      s = AR.readState(o.folder);
    } catch (e) {
      return { ...out, error: `its state cannot be read (${reasonOf(e)})`, resultsError: 'The last results cannot be read.' };
    }
    if (s.running) {
      const all = Object.entries(s.running.agents ?? {});
      out.running = {
        id: s.running.id,
        at: s.running.at,
        answered: all.filter(([, a]) => a.state === 'answered').length,
        total: all.length, // 0 while the package is made
        missing: all.filter(([, a]) => a.state === 'missing').map(([n, a]) => `${n} (${a.reason})`),
      };
    }
    if (s.failed) out.failed = { id: s.failed.id, at: s.failed.at };
    if (enabled) Object.assign(out, countNow({ s, base: o.base, git: o.git, now: o.now }));
    try {
      out.results = resultsNow({ folder: o.folder, stamp: stampOf(path.join(o.folder, FAMILY.file)), readLog: o.readLog });
    } catch (e) {
      out.resultsError = `The last results cannot be read (${e?.code ?? reasonOf(e)}).`;
    }
    return out;
  };
}
