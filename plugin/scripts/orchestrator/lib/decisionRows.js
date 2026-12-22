// =============================================================
// lib/decisionRows.js: one time log row per owner answer (section 7.1 of plans/autonomi-nivaa-utredning.md).
//
// What it holds: the `event: "decision"` row (key, verb, category, recommended, chosen, followed, note, asked_at,
// answered_at, by, surface, bulk, auto) and the rule for `followed` (table 7.1).
//
// Why: how often the owner follows the recommendation, per category, is what the autonomy levels are tuned on. So the
// number only counts what says something: a single answer by the owner (or the board) to a question that had a
// recommendation. Approve and QA have a fixed recommendation in code ("Approve", "QA ok"), so 100 % there says nothing:
// their rows are written (to see the volume) but `followed` is null. A bulk answer says nothing about each card.
//
// Privacy: a free-text answer can hold names, so its text is never in the row (`chosen` is null); only whether it
// followed. A choice's text is the question's own choice, written by the agent, so it is kept.
//
// Used by: cli/owner.mjs (resolve, approve, qa) and cli/taskEdit.mjs (cancel --remark declined). The board and
// /ravenseat:decide run those same commands, so this is the one place. Written with logEvent, which fails open.
// agreement(rows) reads them back for the board's Statistics (queue-board/data/statistics.mjs autonomySection).
// Tested in: lib/__tests__/decisionRows.test.ts.
// =============================================================
'use strict';

const { categoryOf, titleOf, UNCATEGORIZED } = require('./askCatalog.js');

/** Who counts in "followed": the owner, from the main session or the board. Anyone else (an agent, auto) does not. */
const COUNTED_BY = new Set(['owner', 'theBoard']);
/** Free text that means "the recommendation" (the board's own words and the plain way to say it). */
const FOLLOW_WORDS = /^(use the recommendation|as recommended)[.!]?$/i;
/** The fixed answers of the machine cards. */
const MACHINE = Object.freeze({
  approve: { category: 'followups', recommended: 'Approve' },
  check: { category: UNCATEGORIZED, recommended: 'QA ok' },
  unstick: { category: UNCATEGORIZED, recommended: null },
});

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Where the answer was given: the board server sets RAVENSEAT_SURFACE=board on the commands it runs; else the CLI. */
function surfaceOf(env = process.env) {
  return env?.RAVENSEAT_SURFACE === 'board' ? 'board' : 'cli';
}

/**
 * Table 7.1: true when the choice (or free text) is the recommendation, false when it is something else, null when the
 * answer does not count (a machine card, bulk, no recommendation, or an answer not by the owner).
 */
function followedOf({ verb, recommended, chosen, by, bulk = false }) {
  if (verb !== 'decide' || bulk) return null;
  if (!COUNTED_BY.has(String(by ?? ''))) return null;
  if (recommended == null || !String(recommended).trim() || chosen == null) return null;
  const c = norm(chosen);
  return c === norm(recommended) || FOLLOW_WORDS.test(c);
}

/**
 * The row for one resolved question. `chosen` is the picked choice's text, or the free-text answer (with `free: true`,
 * stored as null). `note`: a note was given after a choice.
 */
function resolveRow({ sp, q, chosen, free = false, note = false, by = null, surface = 'cli', bulk = false, now = new Date().toISOString() }) {
  const recommended = q?.recommendation ?? null;
  // Free text that IS the recommendation (the board's "As recommended" sends its text) is stored as the recommendation;
  // any other free text is not stored.
  const asRecommended = recommended != null && chosen != null && (norm(chosen) === norm(recommended) || FOLLOW_WORDS.test(norm(chosen)));
  return {
    time: now,
    event: 'decision',
    key: `decide:${sp}`,
    verb: 'decide',
    category: categoryOf(q),
    recommended,
    chosen: free ? (asRecommended ? recommended : null) : (chosen ?? null),
    followed: followedOf({ verb: 'decide', recommended, chosen, by, bulk }),
    note: !!note,
    asked_at: q?.added_at ?? null,
    answered_at: now,
    by: by ?? null,
    surface,
    bulk: !!bulk,
    auto: by === 'auto',
  };
}

/** The row for a machine card (approve, decline, QA ok, QA deviation): `followed` is always null. */
function taskRow({ verb, task, chosen, note = false, by = null, surface = 'cli', bulk = false, now = new Date().toISOString() }) {
  const m = MACHINE[verb] ?? { category: UNCATEGORIZED, recommended: null };
  return {
    time: now,
    event: 'decision',
    key: `${verb}:${task?.id ?? ''}`,
    verb,
    category: m.category,
    recommended: m.recommended,
    chosen: chosen ?? null,
    followed: null,
    note: !!note,
    asked_at: task?.added_at ?? null,
    answered_at: now,
    by: by ?? null,
    surface,
    bulk: !!bulk,
    auto: by === 'auto',
  };
}

/** ST-INSIGHT-AUTONOMY: fewer answers than this in a category and its agreement share says too few (pct null). */
const AGREEMENT_MIN = 5;

/** The middle value of a list of numbers (the mean of the two middle ones for an even count), null for none. Pure. */
function median(list) {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * ST-INSIGHT-AUTONOMY: how often the owner followed the recommendation, per category, over [from, to) (by answered_at,
 * else the row's time). Only rows with followed true or false count (table 7.1: machine cards, bulk and answers not by
 * the owner are null). Per category: answered, followed, pct (whole percent; null under AGREEMENT_MIN answers) and the
 * median minutes from asked_at to answered_at (null when no row has both). Sorted by answered, most first. Pure.
 * @returns {{ category: string, title: string, answered: number, followed: number, pct: number|null,
 *   median_answer_min: number|null }[]}
 */
function agreement(rows, { from = -Infinity, to = Infinity } = {}) {
  const per = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (r?.event != null && r.event !== 'decision') continue;
    if (r?.followed !== true && r?.followed !== false) continue;
    const t = Date.parse(r.answered_at ?? r.time ?? '');
    if (!Number.isFinite(t) || t < from || t >= to) continue;
    const key = typeof r.category === 'string' && r.category ? r.category : UNCATEGORIZED;
    const p = per.get(key) ?? { category: key, answered: 0, followed: 0, waits: [] };
    p.answered += 1;
    if (r.followed) p.followed += 1;
    const asked = Date.parse(r.asked_at ?? '');
    if (Number.isFinite(asked) && asked <= t) p.waits.push((t - asked) / 60_000);
    per.set(key, p);
  }
  return [...per.values()]
    .map(({ waits, ...p }) => {
      const m = median(waits);
      return {
        ...p,
        title: titleOf(p.category),
        pct: p.answered < AGREEMENT_MIN ? null : Math.round((p.followed / p.answered) * 100),
        median_answer_min: m == null ? null : Math.round(m * 10) / 10,
      };
    })
    .sort((a, b) => b.answered - a.answered || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0));
}

module.exports = { COUNTED_BY, MACHINE, AGREEMENT_MIN, surfaceOf, followedOf, resolveRow, taskRow, median, agreement };
