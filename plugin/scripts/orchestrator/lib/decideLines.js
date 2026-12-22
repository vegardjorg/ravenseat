// =============================================================
// decideLines.js: pure text helpers for `ravenseat decide` (cli/decide.mjs), so they can be tested without a process.
//
// Why: a long decide list (more than GROUP_AT items) read as one card after another, so the owner lost the overview
// (HMS chat style review, OQ-GROUP). Past GROUP_AT the list is grouped under theme headings (a question's category, or
// the kind of card), each theme a table "Nr | Id | What | Recommendation"; a theme whose items all have the same
// recommendation says it once above the table. A delivery's door and blast radius (MS-1) stay under its row. The numbers are the list's own (decide-last-list.json), so an answer
// by number still maps to the id the owner saw. Also here: the optional "Why now" line of an owner question
// (OQ-WHYNOW), and the two closing lines of a bulk answer, "Applied: …" and "Still open: …" (OQ-PARTIAL-ECHO).
//
// Used by: cli/decide.mjs. Tested in: lib/__tests__/decideLines.test.ts.
// =============================================================
'use strict';

const { grantInfoLine } = require('./questionActions.js');

/** More items than this are shown grouped by theme (a table per theme); up to it, one card per item as before. */
const GROUP_AT = 6;
/** What the brief format says for an item with nothing recommended (the same words as cli/decide.mjs). */
const NO_RECOMMENDATION = 'none, needs your call';
/** The table cell of an item whose recommendation the theme heading already says. */
const SHARED = '(as above)';
/** The label of the optional why-now line of an owner question (OQ-WHYNOW). */
const WHY_NOW_LABEL = 'Why now';

/** The theme names of the cards that are not owner questions. */
const VERB_THEMES = { check: 'Check finished work', approve: 'Proposed tasks' };

/**
 * The theme an item is grouped under: a question's category title ("Security and access"), an uncategorized question
 * by its kind, a stuck card by what is wrong ("Stuck: Silent"), a QA check and a proposal by their verb.
 */
function themeOf(x) {
  if (x?.verb === 'decide') {
    if (x.categoryTitle) return x.categoryTitle;
    return (x.kind ?? 'question') === 'question' ? 'Questions without a category' : x.kindName ?? 'Questions';
  }
  if (x?.verb === 'unstick') return `Stuck: ${x.kindName ?? x.heading ?? 'work'}`;
  return VERB_THEMES[x?.verb] ?? x?.kindName ?? 'Other';
}

/**
 * The recommendation of an item in one short text, as the brief head says it: a question's recommendation, another
 * card's recommended option, or NO_RECOMMENDATION.
 */
function recommendationOf(x) {
  if (!x || x.noRecommendation) return NO_RECOMMENDATION;
  if (x.verb === 'decide') return x.recommendation ?? NO_RECOMMENDATION;
  const o = (x.options ?? []).find((op) => op.recommended);
  return o?.label ?? x.recommendation ?? NO_RECOMMENDATION;
}

/**
 * The items in themes, in the order of each theme's first item (the list is sorted by impact, so the theme with the
 * most impact comes first); inside a theme the list's order. `shared` is the recommendation every item of the theme
 * has (two or more items, never NO_RECOMMENDATION), or null.
 * @returns {Array<{ theme: string, items: object[], shared: string|null }>}
 */
function groupItems(items) {
  const groups = new Map();
  for (const x of items ?? []) {
    const theme = themeOf(x);
    if (!groups.has(theme)) groups.set(theme, { theme, items: [], shared: null });
    groups.get(theme).items.push(x);
  }
  for (const g of groups.values()) {
    const recs = new Set(g.items.map(recommendationOf));
    const [only] = recs;
    if (g.items.length > 1 && recs.size === 1 && only !== NO_RECOMMENDATION) g.shared = only;
  }
  return [...groups.values()];
}

const cutTo = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? `${t.slice(0, Math.max(0, n - 1))}…` : t;
};

/**
 * The grouped list as text lines: per theme a heading with its count, the shared recommendation when there is one,
 * then the table. Columns are aligned over all tables. With a finite `width` the What and Recommendation cells are
 * cut to fit; without one (not a terminal) nothing is cut. `questionOf` gives a question's record: a question whose
 * answer adds files to a task says which under its row, never cut, so "all as recommended" grants nothing unseen.
 */
function groupedLines(items, { width = Infinity, questionOf = () => null } = {}) {
  const groups = groupItems(items);
  const rows = groups.flatMap((g) => g.items.map((x) => ({ x, rec: g.shared ? SHARED : recommendationOf(x) })));
  const nrW = Math.max(2, ...rows.map((r) => String(r.x.nr ?? '').length));
  const idW = Math.max(2, ...rows.map((r) => String(r.x.id ?? '').length));
  let whatW = Math.max(4, ...rows.map((r) => String(r.x.title ?? '').length));
  let recW = Math.max('Recommendation'.length, ...rows.map((r) => r.rec.length));
  if (Number.isFinite(width)) {
    // Two of indent and three " | " separators; What gets the larger part of what is left.
    const room = Math.max(20, width - 2 - nrW - idW - 9);
    if (whatW + recW > room) {
      recW = Math.min(recW, Math.max(10, Math.floor(room * 0.4)));
      whatW = Math.max(4, room - recW);
    }
  }
  const row = (nr, id, what, rec) =>
    `  ${String(nr).padEnd(nrW)} | ${String(id).padEnd(idW)} | ${cutTo(what, whatW).padEnd(whatW)} | ${cutTo(rec, recW)}`.trimEnd();
  const out = [];
  for (const g of groups) {
    out.push('', `${g.theme} (${g.items.length})`);
    if (g.shared) out.push(cutTo(`  Recommendation for all ${g.items.length}: ${g.shared}`, width));
    out.push(row('Nr', 'Id', 'What', 'Recommendation'));
    for (const x of g.items) {
      out.push(row(x.nr, x.id, x.title ?? '', g.shared ? SHARED : recommendationOf(x)));
      out.push(...dangerLines(x, width));
      const grant = x.verb === 'decide' ? grantInfoLine(questionOf(x.id)) : null;
      if (grant) out.push(`       ${grant}`);
    }
  }
  return out;
}

/**
 * A delivery's door and blast radius (MS-1) and each reviewer who disagrees, right under its table row, as the card
 * shows them (cli/decide.mjs itemLines): the table must never hide a one-way door from an owner who answers "all".
 */
function dangerLines(x, width = Infinity) {
  const d = x?.danger;
  if (!d) return [];
  const pad = '       ';
  const out = [];
  out.push(cutTo(`${pad}${d.badge ? `${d.badge}. ` : ''}${d.text ?? ''}`.trimEnd(), width));
  for (const r of Array.isArray(d.disagree) ? d.disagree : []) out.push(cutTo(`${pad}${r}`, width));
  return out;
}

/** The why-now text of a question (`why_now`, optional, OQ-WHYNOW), trimmed, or null. */
function whyNowOf(q) {
  return typeof q?.why_now === 'string' && q.why_now.trim() ? q.why_now.trim() : null;
}

/**
 * The two closing lines of a bulk answer (OQ-PARTIAL-ECHO): what was applied now, and what still waits on the owner,
 * each open item with its recommendation, so a partial answer ("all except 2") never leaves the owner guessing.
 * `items` is the list the answer was given on, `done` the ids applied or marked Seen.
 */
function answerEchoLines(items, done) {
  const applied = new Set(done ?? []);
  const open = (items ?? []).filter((x) => !applied.has(x.id));
  return [
    `Applied: ${applied.size ? [...applied].join(', ') : 'none'}`,
    `Still open: ${open.length ? open.map((x) => `${x.id} (${recommendationOf(x)})`).join(', ') : 'none'}`,
  ];
}

module.exports = {
  GROUP_AT,
  NO_RECOMMENDATION,
  SHARED,
  WHY_NOW_LABEL,
  themeOf,
  recommendationOf,
  groupItems,
  groupedLines,
  dangerLines,
  whyNowOf,
  answerEchoLines,
};
