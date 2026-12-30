// =============================================================
// queue-board/data/advReview.mjs: the external review for the board (ADV-REVIEW-2), the part `advReview` of GET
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
const { CLIENTS } = require('../../lib/clients/table.js');
const FAMILY = require('../../lib/store/families.js').family('adv-review');

/**
 * How long the count is kept while nothing else changed. A new count is three git calls: the tip, whether the last
 * reviewed commit is in its history, and the count (one or two when it stops before that; one more when that old commit
 * is gone from the repository).
 */
const COUNT_MS = 30_000;
const DEMO_COUNT = 6;
const ERROR_MAX = 200;

const reasonOf = (e) => String(e?.message ?? e).split('\n')[0].slice(0, ERROR_MAX);

/**
 * Each agent that can be chosen: { name, ok, reason, title, where, builtIn } with its shown name and where the code goes
 * (lib/clients/table.js). builtIn: there is no program to look for. Whether a program is installed comes with Settings (clients).
 */
export function agentChoices() {
  return AR.agentIds().map((name) => {
    const reason = AR.chooseAgents([name]).refused[0]?.reason ?? null;
    const c = CLIENTS[name];
    return { name, ok: reason === null, reason, title: c.name, where: c.reviewWhere ?? `The code is sent to ${c.company}.`, builtIn: !c.program };
  });
}

/**
 * The agents whose whole answer stands in the list because it is not all in the asked form. `at`: the line after the
 * findings. Each answer is skipped by its fence, so a heading inside an answer names nobody.
 */
function unformedIn(lines, at) {
  const out = [];
  for (let i = at; i < lines.length; ) {
    const m = /^## The whole answer from ([a-z0-9]+): /.exec(lines[i]);
    if (!m) break;
    out.push(m[1]);
    const end = lines.indexOf(lines[i + 2], i + 3); // the heading, an empty line, then the fence
    if (end < 0) break;
    i = end + 2;
  }
  return out;
}

/**
 * The verdicts of the reviewers: [{ agent, lines }]. They are read only where Ravenseat writes them, right after the title, so a
 * heading further down (in an answer) is no verdict. [] for a list without one, also one that an earlier version wrote.
 */
function verdictsIn(lines) {
  const out = [];
  let i = 2;
  for (let m; (m = /^## The verdict of ([a-z0-9]+) \(/.exec(lines[i] ?? '')); i += 1) {
    const said = [];
    for (i += 2; (lines[i] ?? '').startsWith('>'); i += 1) if (lines[i].slice(2)) said.push(lines[i].slice(2));
    if (said.length) out.push({ agent: m[1], lines: said });
  }
  return out;
}

/**
 * One joint list (lib/advReview.js listText) as numbers: { from, to, findings, missing, unformed, left, groups }, and `verdicts` when
 * a reviewer gave one.
 * `groups`: the finding ids of each finding. `unformed`: the agents whose answer is not all in the asked form, so
 * `findings` does not hold all they said. `left`: the files that were left out: for size, or in a review of a plan or a
 * report (`from` and `to` are null) for the reason after the name. Of the whole answers only the agent's name is read: they
 * are data. Null when it has no findings part.
 */
export function readList(text) {
  const lines = String(text).split(/\r?\n/);
  const at = lines.indexOf('## Findings');
  if (at < 0) return null;
  // A list from before the review was called External review has its old name.
  const range = /^# (?:Adversarial|External) review AR-\d+: ([0-9a-f]+)\.\.([0-9a-f]+)$/.exec(lines[0]) ?? [];
  const under = (heading) => {
    const out = [];
    const first = lines.indexOf(heading);
    for (let i = first + 1; first >= 0 && i < at && lines[i].startsWith('- '); i += 1) out.push(lines[i].slice(2));
    return out;
  };
  const end = lines.findIndex((l, i) => i > at && l.startsWith('## '));
  const rows = lines.slice(at + 1, end < 0 ? undefined : end).filter((l) => l.startsWith('- ['));
  const groups = rows.map((l) => [...l.slice(l.lastIndexOf('] From: ') + 1).matchAll(/\((F-\d+)\)/g)].map((m) => m[1]));
  const verdicts = verdictsIn(lines);
  return {
    ...(verdicts.length ? { verdicts } : {}),
    from: range[1] ?? null,
    to: range[2] ?? null,
    findings: rows.length,
    missing: under('Missing answers:'),
    unformed: end < 0 ? [] : unformedIn(lines, end),
    left: [...under('Not reviewed, for size:'), ...under('Not reviewed:')],
    groups,
  };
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

/**
 * The last results, newest first: { id, at, list, from, to, findings, missing, unformed, left, judged } or { id, at, list,
 * error }. `list`: the joint list in the data folder. No finding counted and an answer not in the asked form: `judged` is
 * null, since nobody has said what that answer is worth.
 */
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
    const base = { id: `AR-${n}`, at: null, list: `${FAMILY.dir}/AR-${n}-list.md` };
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
  return lists.map(({ groups, ...l }) => (groups ? { ...l, judged: l.unformed.length && !groups.length ? null : judged(groups, rows) } : l));
}

/**
 * The reader with its caches: now({ folder, config, base, git, demo, now, readLog }) -> what the board shows. Never throws.
 *   enabled, every, agents: the settings; no agents when none is chosen. choices: agentChoices.
 *   who: AR.whoReads (who reads the code when none is chosen, which one is recommended, and what to say of it), or null.
 *   count: commits since the last reviewed one; null with the setting off, before the first pulse (`started` false) or
 *   when it cannot be read (`error`).
 *   running: { id, at, answered, waiting, total, missing } or null; `waiting` 0: the next pulse, or a start by command,
 *   settles it. failed: the last try nobody answered, or null.
 *   results: lastResults. resultsError: why they cannot be read.
 */
export function advReviewReader() {
  let counted = { key: null, at: 0, value: null };
  let listed = { key: null, value: null };
  let read = { key: null, at: 0, value: null };

  /** AR.whoReads, kept as long as the count: it asks git which tasks the commits are from. Null when it cannot be read. */
  function readersNow(o, s) {
    const key = JSON.stringify([o.config?.adversarialReview, o.config?.clientRoutes, o.base, s.last, s.base, s.reader, s.low]);
    if (read.key === key && o.now - read.at < COUNT_MS) return read.value;
    let value;
    try {
      value = AR.whoReads({
        folder: o.folder, config: o.config, base: o.base, git: o.git, cli: 'ravenseat', now: () => o.now,
        resolve: o.resolve ?? ((bin, script) => AR.findProgram(bin, { script })),
        builders: (range) => AR.buildersOf({ git: o.git, task: o.task ?? (() => null), cfg: o.config }, range),
      }, s);
    } catch {
      value = null; // error-ignored: the board then shows only what is chosen, as before
    }
    read = { key, at: o.now, value };
    return value;
  }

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
    const out = { enabled, every, agents, choices: agentChoices(), who: null, count: null, started: true, error: null, running: null, failed: null, results: [], resultsError: null };
    if (o.demo) return { ...out, count: enabled ? DEMO_COUNT % every : null };
    let s;
    try {
      s = AR.readState(o.folder);
    } catch (e) {
      return { ...out, error: `its state cannot be read (${reasonOf(e)})`, resultsError: 'The last results cannot be read.' };
    }
    if (s.running) {
      const all = Object.entries(s.running.agents ?? {});
      // As the command decides it (AR.gaveUp): an agent that died or ran out of time is not waited for, also before the next pulse.
      // The start time of the process is not asked for: that is a program run on Windows, and this is read every few seconds.
      const alive = o.alive ?? ((holder) => require('../../lib/pidIdentity.js').holderAlive(holder, { startTimeOf: null }));
      // On a host that ends a run with its command, one whose command is still to be run is kept by another rule (AR.notRun).
      const runsEnd = o.runsEnd ?? (() => require('../../lib/waitMode.js').endsWithCommand(o.folder));
      const over = (name, a) => (AR.unrun(a) && runsEnd() ? AR.notRun(o.config, s.running, name, o.now, s.reader) : AR.gaveUp(a, { now: o.now, alive }));
      out.running = {
        id: s.running.id,
        at: s.running.at,
        answered: all.filter(([, a]) => a.state === 'answered').length,
        waiting: all.filter(([name, a]) => a.state === 'waiting' && over(name, a) === null).length,
        total: all.length, // 0 while the package is made
        missing: all.filter(([, a]) => a.state === 'missing').map(([n, a]) => `${n} (${a.reason})`),
      };
    }
    if (s.failed) out.failed = { id: s.failed.id, at: s.failed.at };
    if (enabled) Object.assign(out, countNow({ s, base: o.base, git: o.git, now: o.now }));
    out.who = readersNow(o, s);
    try {
      out.results = resultsNow({ folder: o.folder, stamp: stampOf(path.join(o.folder, FAMILY.file)), readLog: o.readLog });
    } catch (e) {
      out.resultsError = `The last results cannot be read (${e?.code ?? reasonOf(e)}).`;
    }
    return out;
  };
}
