// =============================================================
// planInbox.js: quick capture into the plan register's Inbox (`ravenseat plan capture`, the board's "+ New plan").
// P6 of plans/plans-tab-ux-review-2026-11-19.md (section 7.3); the owner answered the questions "as recommended".
//
// Why: an idea should take one step to write down, a title and a few sentences in the owner's own words. No id,
// project, priority or category to choose: Claude sorts the Inbox later (P7), and the owner confirms.
//
// What is stored: a normal plan entry, so the register stays one list and nothing needs a second store.
//   - id from the title (queuePlanView.entrySuggestion, e.g. PL-DARK-MODE-1), collision safe against the entries and the
//     archive (ids are never reused), stable for life;
//   - title, and summary = the text as written (owner question 3: summary, not a file per idea);
//   - project general (created on first use by the CLI, as `ravenseat finding` does), priority later, maturity idea,
//     priority_set_by owner (owner question 4: the owner captured it, so rule 2's owner question does not apply);
//   - the tool-owned field `inbox` { at, by: 'owner' }. queuePlan.editEntry removes it when the entry is sorted (a new
//     priority or maturity, or `plan edit --field inbox=null`); nobody sets it by hand.
// A captured plan is IN THE INBOX while it has the marker, is not dropped, and no queue task points to it (a task with
// plan = id has sorted it, the same rule as for findings). The same title again while it still waits there writes
// nothing (a double click or a second terminal is not two plans).
//
// Pure, no I/O: the CLI (cli/plans.mjs plan capture) does the lock and the write through cli/planShared.mjs editPlans,
// so the board's Undo is `plan undo --nr`. Tested in lib/__tests__/planInbox.test.ts.
// =============================================================
'use strict';

const P = require('./queuePlan.js');
const V = require('./queuePlanView.js');
const FI = require('./queueFindings.js');

// The limits, one set for the form, the server and the CLI (queuePlanView.CAPTURE): the title is a heading (the
// register's own limit, 160); the form shows a note past TEXT_SOFT ("about 2000 characters" in the plan) but saves the
// text as written; TEXT_MAX refuses a paste of a whole document with a clear reason.
const { TITLE_MAX, TEXT_SOFT, TEXT_MAX } = V.CAPTURE;
/** Where a captured plan lands until it is sorted. */
const PROJECT = 'general';
const PROJECT_FIELDS = Object.freeze({ title: 'General' });

/**
 * The capture input from the form, `--file` or the arguments: only the title is required.
 * @param {{ title?: unknown, text?: unknown }} raw
 * @returns {{ title: string, text: string|null, error: string[] }}
 */
function captureInput(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const title = typeof s.title === 'string' ? s.title.replace(/\s+/g, ' ').trim() : '';
  const error = [];
  if (!title) error.push('a title is needed');
  else if (title.length > TITLE_MAX) error.push(`the title is over ${TITLE_MAX} characters (the text is the place for more)`);
  let text = null;
  if (s.text != null && typeof s.text !== 'string') error.push('the text must be text');
  else if (typeof s.text === 'string') {
    const t = s.text.replace(/\r\n?/g, '\n').trim();
    if (t.length > TEXT_MAX) error.push(`the text is over ${TEXT_MAX} characters (a long plan belongs in a document)`);
    text = t || null;
  }
  return { title, text, error };
}

/**
 * Captures a plan into the Inbox (mutates `reg` only when it is valid and new).
 * @param {object} reg the plan register (normalized)
 * @param {{ title: string, text?: string|null }} input
 * @param {{ projects?: object, question?: object, now?: string, issue?: object, by?: string }} ctx  queue.json projects
 *   (must hold `general`); `issue` and `by` come from `ravenseat issues import` (GH-1): the issue link and who captured it
 * @returns {{ error: string[], warnings: string[], entry?: object, created?: boolean, duplicate?: string }}
 */
function capturePlan(reg, input, ctx = {}) {
  const now = ctx.now ?? new Date().toISOString();
  const c = captureInput(input);
  if (c.error.length) return { error: c.error, warnings: [] };
  const key = FI.findingKey(c.title);
  const entries = reg.entries ?? [];
  const waiting = entries.find((p) => p.inbox && FI.findingKey(p.title) === key);
  if (waiting) return { error: [], warnings: [], entry: waiting, duplicate: waiting.id };
  const used = new Set([...entries.map((p) => p.id), ...Object.keys(reg.archive ?? {})]);
  const { id } = V.entrySuggestion(c.title, used);
  const s = P.newEntry(
    reg,
    {
      id,
      title: c.title,
      ...(c.text ? { summary: c.text } : {}),
      ...(ctx.issue ? { issue: ctx.issue } : {}),
      project: PROJECT,
      priority: 'later',
      maturity: 'idea',
    },
    { role: 'owner', projects: ctx.projects ?? {}, question: ctx.question ?? {}, now },
  );
  if (s.error.length) return s;
  s.entry.inbox = { at: now, by: ctx.by ?? 'owner' };
  // A plan with the same title that is already sorted: captured anyway (the owner meant to write it down), with a
  // pointer, so the sorting can merge them.
  const same = entries.filter((p) => p !== s.entry && FI.findingKey(p.title) === key).map((p) => p.id);
  // "the project general has no area" is no news for a capture (the sorting picks the real project), so it is left
  // out, as `ravenseat finding` does.
  const warnings = s.warnings.filter((x) => !x.includes('has no area'));
  if (same.length) warnings.push(`${id}: the same title as ${same.join(', ')} (merge them when sorting if they are one plan)`);
  return { ...s, warnings, created: true };
}

/** Is the entry a captured plan that still waits in the Inbox? `tasks` = queue.json tasks. */
function isInInbox(entry, tasks = []) {
  if (!entry?.inbox || entry.priority === 'drop') return false;
  return !tasks.some((o) => o?.plan === entry.id);
}

/**
 * The captured plans in the Inbox: { new, ids, proposals } (oldest first). `proposals` counts those with Claude's
 * proposal (P7, lib/planProposal.js) that wait for the owner's Accept.
 */
function inboxSummary(reg, tasks = []) {
  const list = (reg?.entries ?? []).filter((p) => isInInbox(p, tasks));
  list.sort((x, y) => String(x.inbox.at ?? '').localeCompare(String(y.inbox.at ?? '')));
  return { new: list.length, ids: list.map((p) => p.id), proposals: list.filter((p) => p.proposal).length };
}

/**
 * The line for `orchestrator pulse` and `show`, or null when the Inbox has no captured plan. With plans.inboxTriage
 * idle (P7) it asks the orchestrator to sort the ones without a proposal when a slot is free.
 */
function inboxLine(summary, ravenseat = 'ravenseat', { triage = 'on-request' } = {}) {
  if (!summary?.new) return null;
  const ids = summary.ids.slice(0, 5).join(', ') + (summary.ids.length > 5 ? ', ...' : '');
  const what = summary.new === 1 ? 'captured plan' : 'captured plans';
  const waiting = summary.proposals
    ? `; ${summary.proposals} with a proposal waiting on the owner (Accept on the board)`
    : '';
  const idle =
    triage === 'idle' && summary.new > (summary.proposals ?? 0)
      ? '; plans.inboxTriage idle: sort them when a slot is free (/plans inbox)'
      : '';
  return `INBOX: ${summary.new} ${what} not sorted yet (${ids}): ${ravenseat} plan inbox${waiting}${idle}`;
}

/**
 * The rows for `ravenseat plan inbox`, oldest first. `proposal` says whether Claude's proposal waits, `suggests` is
 * its line in words (queuePlanView.proposalText, with the project titles from `projects`).
 */
function inboxRows(reg, tasks = [], projects = {}) {
  const order = inboxSummary(reg, tasks).ids;
  const byId = new Map((reg?.entries ?? []).map((p) => [p.id, p]));
  return order.map((id) => {
    const p = byId.get(id);
    const t = V.proposalText(p, { projects, entries: reg?.entries ?? [] });
    return {
      id,
      title: p.title,
      summary: p.summary ?? null,
      at: p.inbox.at ?? null,
      by: p.inbox.by ?? 'owner',
      proposal: Boolean(t),
      suggests: t ? `${t.text}${t.because ? `, because ${t.because}` : ''}` : null,
    };
  });
}

/** Common words excluded from inbox token similarity matching (L4). */
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'when', 'where', 'what', 'which', 'should', 'could',
  'would', 'about', 'after', 'before', 'only', 'also', 'more', 'less', 'make', 'add', 'fix', 'use', 'using', 'used',
  'plan', 'task', 'tasks', 'queue', 'file', 'files', 'code', 'check', 'need', 'needs', 'not', 'are', 'but', 'have',
]);

/** Normalized significant words (length >= 3, Unicode-aware, splits on `-`/`_`/`/`, deduplicated) for L4 pre-matching. */
function significantWords(text) {
  const out = new Set();
  for (const w of String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(/\s+/)) {
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    out.add(w);
  }
  return out;
}

/** Jaccard similarity and overlap count between two word sets. */
function wordOverlap(aSet, bSet) {
  if (!aSet.size || !bSet.size) return { shared: 0, score: 0 };
  let shared = 0;
  for (const w of aSet) if (bSet.has(w)) shared++;
  const union = aSet.size + bSet.size - shared;
  return { shared, score: union > 0 ? shared / union : 0 };
}

/**
 * L4: deterministic Inbox pre-matching (no LLM). Computes duplicate candidates (against other Inbox entries and sorted
 * plans), suggested project from project keys/titles, item age & staleness, and duplicate clusters within the Inbox.
 * Pure, no I/O.
 */
function prematchInbox(reg, tasks = [], projects = {}, { now = Date.now(), staleDays = 30 } = {}) {
  const allEntries = (reg?.entries ?? []).filter((p) => p && p.priority !== 'drop');
  const inboxList = inboxSummary(reg, tasks).ids;
  const inboxSet = new Set(inboxList);
  const byId = new Map(allEntries.map((p) => [p.id, p]));
  const wordsById = new Map();
  for (const p of allEntries) {
    wordsById.set(p.id, significantWords(`${p.title ?? ''} ${p.summary ?? ''}`));
  }
  const projectList = Object.entries(projects ?? {})
    .filter(([k]) => k !== PROJECT)
    .map(([key, val]) => ({
      key,
      title: String(val?.title ?? '').toLowerCase(),
      words: significantWords(`${key.replace(/[-_]/g, ' ')} ${val?.title ?? ''}`),
    }));

  const items = [];
  const edgeMap = new Map();
  let staleCount = 0;
  let duplicateCount = 0;

  for (const id of inboxList) {
    const p = byId.get(id);
    if (!p) continue;
    const words = wordsById.get(id) ?? new Set();
    const rawText = `${p.title ?? ''} ${p.summary ?? ''}`.toLowerCase();
    const atMs = Date.parse(p.inbox?.at ?? '');
    const ageDays = Number.isFinite(atMs) ? Math.max(0, Math.floor((now - atMs) / 86_400_000)) : null;
    const stale = ageDays != null && ageDays >= staleDays;
    if (stale) staleCount++;

    // Duplicate candidates across all active plans (both inbox and sorted).
    const duplicates = [];
    for (const other of allEntries) {
      if (other.id === id) continue;
      const oWords = wordsById.get(other.id) ?? new Set();
      const { shared, score } = wordOverlap(words, oWords);
      if (score >= 0.45 || (shared >= 3 && score >= 0.25)) {
        duplicates.push({
          id: other.id,
          title: other.title,
          score: Math.round(score * 100) / 100,
          shared,
          inInbox: inboxSet.has(other.id),
        });
        if (inboxSet.has(other.id)) {
          const pair = id < other.id ? `${id}\0${other.id}` : `${other.id}\0${id}`;
          if (!edgeMap.has(pair)) edgeMap.set(pair, { a: id < other.id ? id : other.id, b: id < other.id ? other.id : id, score: Math.round(score * 100) / 100 });
        }
      }
    }
    duplicates.sort((x, y) => y.score - x.score || y.shared - x.shared || x.id.localeCompare(y.id));
    if (duplicates.length) duplicateCount++;

    // Deterministic project suggestion by word-bounded project key/title token match (floor >= 2, tie-break by key).
    const rawTokens = new Set(
      rawText
        .replace(/[^\p{L}\p{N}-]+/gu, ' ')
        .split(/\s+/)
        .filter(Boolean),
    );
    const hasPhrase = (phrase) => {
      if (!phrase) return false;
      const parts = phrase
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (!parts.length) return false;
      if (parts.length === 1) return rawTokens.has(parts[0]) || words.has(parts[0]);
      const normalized = ` ${rawText.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
      return normalized.includes(` ${parts.join(' ')} `);
    };
    let suggestedProject = null;
    let bestProjScore = 1;
    for (const proj of projectList) {
      let s = 0;
      if (proj.key.length >= 3 && hasPhrase(proj.key.toLowerCase())) s += 3;
      if (proj.title.length >= 4 && hasPhrase(proj.title)) s += 2;
      for (const pw of proj.words) if (words.has(pw)) s += pw.length >= 8 ? 2 : 1;
      if (s > bestProjScore || (s === bestProjScore && suggestedProject && proj.key.localeCompare(suggestedProject.project) < 0)) {
        bestProjScore = s;
        suggestedProject = { project: proj.key, score: s };
      }
    }

    items.push({
      id,
      title: p.title,
      at: p.inbox?.at ?? null,
      ageDays,
      stale,
      hasProposal: Boolean(p.proposal),
      suggestedProject,
      duplicates: duplicates.slice(0, 5),
    });
  }

  // Group inbox-to-inbox duplicate edges into connected clusters.
  const adj = new Map();
  for (const e of edgeMap.values()) {
    if (!adj.has(e.a)) adj.set(e.a, []);
    if (!adj.has(e.b)) adj.set(e.b, []);
    adj.get(e.a).push(e.b);
    adj.get(e.b).push(e.a);
  }
  const visited = new Set();
  const clusters = [];
  for (const id of inboxList) {
    if (visited.has(id) || !adj.has(id)) continue;
    const comp = [];
    const stack = [id];
    visited.add(id);
    while (stack.length) {
      const cur = stack.pop();
      comp.push(cur);
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          stack.push(nxt);
        }
      }
    }
    if (comp.length >= 2) clusters.push({ members: comp.sort() });
  }

  return { total: items.length, staleCount, duplicateCount, items, clusters };
}

module.exports = {
  TITLE_MAX,
  TEXT_SOFT,
  TEXT_MAX,
  PROJECT,
  PROJECT_FIELDS,
  captureInput,
  capturePlan,
  isInInbox,
  inboxSummary,
  inboxLine,
  inboxRows,
  prematchInbox,
};
