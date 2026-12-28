// =============================================================
// cli/decide.mjs: `ravenseat decide`, the decision overview in the terminal (the same list as the board's Decisions view).
//
// Everything that waits on the owner (owner questions, QA, proposed tasks, stuck work) as ONE list sorted by impact
// (what each answer unlocks, the focus stages first), each with its options and the exact `ravenseat` command per option.
// The /ravenseat:decide skill reads `ravenseat decide --json` and walks the list with the owner; the commands it runs are the ones
// printed here, the same queue.mjs commands (and --by owner) the board runs, so the log and the actor are the same.
// Read only for the queue: the list alone writes one small file, the ids in the order they were numbered
// (decide-last-list.json, IN-20), so an answer by number maps to the ids the owner saw.
//
// The list is built like the board's state: queueBoard.board (the inbox, the aging limits, the old picks) on the queue
// with done focus stages taken out, then lib/queueDecisions.js (sorting, impact, options, writes).
//
// Used by: queue.mjs (dispatch). Tested in: lib/__tests__/queueDecide.test.ts.
// =============================================================

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { baseRedLine } from './baseHealth.mjs';
import { a, branchFor, branchInfo, CLI, CONFIG, cut, FOLDER, HERE, L, PREFIX, read, require, S, uncommittedPaths, val, WIDTH } from './context.mjs';
import { findSilent, findSpinning, findWithoutAgent, timeLogOnce } from './tracks.mjs';
import { issuesPulseLines } from './issues.mjs';
import { loggedOwnerLine, quotedOwnerLine } from './owner.mjs';

const { OWNER_SAID } = require('./lib/ownedFilesAdd.js');

const T = require('./lib/queueBoard.js');
const DEC = require('./lib/queueDecisions.js');
const OW = require('./lib/ownerWait.js');
const DS = require('./lib/decideSeen.js');
// The grouped table of a long list, the why-now line and the echo of a bulk answer (pure text, tested without a process).
const DL = require('./lib/decideLines.js');

/** The command that marks a Seen card (U4): kept until its facts change. */
const seenArgs = (id) => ['decide', '--seen', id, '--by', 'owner'];

/**
 * The board's inbox for the queue as it is now (the same inputs the board server gives queueBoard.board), without the
 * cards the owner marked Seen whose facts are unchanged (lib/decideSeen.js, U4). `raw: true` keeps them.
 */
export function currentInbox(queue, { now = Date.now(), raw = false } = {}) {
  const inbox = rawInbox(queue, { now });
  return raw ? inbox : DS.hideSeen(inbox, DS.readSeen(FOLDER), DEC);
}

function rawInbox(queue, { now }) {
  const branches = {};
  for (const o of queue.tasks ?? []) {
    if (o.status !== 'picked') continue;
    const branch = o.branch ?? branchFor(o.id);
    branches[branch] = branchInfo(branch);
  }
  // As the board: the queue is shown as if done focus stages were already taken out (nothing is written).
  let showQueue = queue;
  try {
    const fe = L.focusWithoutDone(queue);
    if (fe.focus) showQueue = { ...queue, focus: fe.focus };
  } catch {
    /* the focus evaluation failed: the queue as it is */
  }
  let ageLimits = {};
  try {
    ageLimits = S.ageBounds(require('./lib/queueArchive.js').withArchive(queue, FOLDER), { now });
  } catch {
    /* no time history: no aging */
  }
  return T.board(showQueue, { now, branches, branchPrefix: PREFIX, ageLimits, ...trackChecks(queue), baseRed: !!baseRedLine() }).inbox;
}

/** The track checks for the board inbox, from one read of the time log (a SILENT track is never also SPINNING). */
function trackChecks(queue) {
  const { rows } = timeLogOnce(queue);
  const withoutAgent = findWithoutAgent(queue, { rows });
  const silent = findSilent(queue, { rows, withoutAgent });
  return { withoutAgent, silent, spinning: findSpinning(queue, { silent, rows }) };
}

/** The JSON shape for the skill: each item with its impact line and the command per option. */
export function decisionJson(inbox, { listening = false, ravenseat = CLI, baseRed = null, heldBack = [], onCancelled = [], decidedForYou = null, questions = null } = {}) {
  const items = DEC.decisions(inbox).map((x, i) => ({
    nr: i + 1,
    ...x,
    // Why the owner is asked now (the question's optional why_now, OQ-WHYNOW); an old post has none.
    ...(x.verb === 'decide' && DL.whyNowOf(questions?.[x.id]) ? { whyNow: DL.whyNowOf(questions[x.id]) } : {}),
    impact_line: DEC.impactLine(x),
    // An answer that needs text (a QA deviation) shows `<text>` where the text goes, as `free` does.
    options: x.options.map((o) => ({
      ...o,
      // "Seen" on a card whose recommendation writes nothing is recorded (decide --seen, U4), so the card stays gone.
      cli:
        o.recommended && o.action?.type === 'keep' && DS.seenable(x)
          ? DEC.cliText(seenArgs(x.id), ravenseat)
          : DEC.cliText(DEC.cliArgs(o.needsText && !o.optionalText ? { ...o.action, text: '<text>' } : o.action), ravenseat),
    })),
    free: x.free ? { ...x.free, cli: DEC.cliText(DEC.cliArgs({ ...x.free.action, answer: '<text>' }), ravenseat) } : null,
  }));
  return {
    count: items.length,
    listening,
    // A red base stops every merge, so it stands above the list (null when the base is not red).
    base_red: baseRed,
    // Not a decision, but the reason nothing starts (a task that owns an uncommitted file), so it is not hidden behind "nothing waiting".
    ...(heldBack.length ? { held_back: heldBack } : {}),
    // Also not a decision card: tasks that never start, because what they wait on was cancelled.
    ...(onCancelled.length ? { waiting_on_cancelled: onCancelled } : {}),
    items,
    decided: inbox?.decided ?? [],
    // What was decided without the owner (queueDecisions.decidedForYou), with this CLI's name in the undo commands. Not
    // in count: it is there to be seen and undone.
    decided_for_you: decidedForYou ?? inbox?.decided_for_you ?? [],
    // Answers the orchestrator has not picked up yet (resolutions --unlogged). Kept for scripts; never shown to the owner
    // (BOARD-DECIDE-TIDY-1: an answer counts as logged when it is given).
    unlogged: (inbox?.unlogged ?? []).map((x) => x.sp),
  };
}

/** The closing line of the brief format (IN-17): how the owner answers the whole list at once. */
export const BULK_ANSWER_LINE = 'Answer "as recommended", or for example "all except 2; 2: <your answer>".';
/** What the brief format says for an item with nothing recommended; such an item is never applied in bulk. */
export const NO_RECOMMENDATION = 'none, needs your call';

/**
 * The three head lines of an item in the brief format (IN-17; the only format since SETTINGS-CUT-B), so the owner can answer
 * in bulk and every answer maps to an id: "<n>. [<id>] <context>", "Question: …", "Recommendation: …". The context is
 * what it is and why it is asked (for a question: its kind, the tasks waiting on it and what the answer unlocks).
 */
function briefHead(x) {
  const recommendedOption = x.options.find((o) => o.recommended);
  if (x.verb === 'decide')
    return [
      `${x.nr}. [${x.id}] ${x.kindName ?? 'Question'}${x.waiting?.length ? ` for ${x.waiting.join(', ')}` : ''}: ${x.impact_line}`,
      `   Question: ${x.title}`,
      // A plain question with nothing recommended says why (audit gap 5): "No recommendation: <reason>".
      x.noRecommendation
        ? `   ${DEC.NO_RECOMMENDATION_LABEL}: ${x.noRecommendation}`
        : `   Recommendation: ${x.recommendation ?? NO_RECOMMENDATION}`,
      // OQ-WHYNOW: why it is asked now, right after the recommendation (only when the question has it).
      ...(x.whyNow ? [`   ${DL.WHY_NOW_LABEL}: ${x.whyNow}`] : []),
    ];
  return [
    `${x.nr}. [${x.id}] ${x.heading ?? x.verb.toUpperCase()} ${x.title}: ${x.impact_line}`,
    `   Question: ${x.options.map((o) => o.label).join(' or ')}?`,
    x.noRecommendation
      ? `   ${DEC.NO_RECOMMENDATION_LABEL}: ${x.noRecommendation}`
      : `   Recommendation: ${recommendedOption?.label ?? x.recommendation ?? NO_RECOMMENDATION}`,
  ];
}

/** One item of the list in full: its head, the card fields, each option with its command (also `explain <n>`, IN-20). */
// AUD-B3-7 (C6): `questionOf` gives a question's record; decisionLines passes one that reads the queue once per list.
function itemLines(x, { width = WIDTH, questionOf = (id) => read().question?.[id] } = {}) {
  const out = [...briefHead(x).map((l) => cut(l, width))];
  // The card fields (section 6.1 of plans/autonomi-nivaa-utredning.md), in the board's order: the category, the
  // recommendation, what each answer leads to, then why it is asked. An old post has none of the new lines.
  if (x.verb === 'decide' && x.categoryTitle) out.push(`   Category: ${x.categoryTitle}`);
  if (x.notFilled) out.push(`   ${DEC.NOT_FILLED}`);
  // A delivery's door and blast radius (MS-1): the track's call, a reviewer who disagrees beside it. Never a guard.
  if (x.danger) {
    out.push(cut(`   ${x.danger.badge ? `${x.danger.badge}. ` : ''}${x.danger.text}`, width));
    for (const d of x.danger.disagree) out.push(cut(`   ${d}`, width));
  }
  if (x.ifYes) out.push(cut(`   ${DEC.IF_YES_LABEL}: ${x.ifYes}`, width));
  if (x.ifNo) out.push(cut(`   ${DEC.IF_NO_LABEL}: ${x.ifNo}`, width));
  if (x.verb === 'decide') {
    const g = require('./lib/questionActions.js').grantInfoLine(questionOf(x.id));
    if (g) out.push('   ' + g); // never cut: the owner sees every file the answer adds
  }
  if (x.background) out.push(cut(`   Why: ${x.background}`, width));
  for (const c of x.context) out.push(`   ${c}`);
  x.options.forEach((o, i) => {
    // "As recommended" already says it; a recommended choice of a question reads "As recommended: <choice>".
    const text =
      o.label === DEC.AS_RECOMMENDED
        ? o.label
        : o.recommended && x.verb === 'decide'
          ? `${DEC.AS_RECOMMENDED}: ${o.label}`
          : `${o.label}${o.recommended ? ' (recommended)' : ''}`;
    const label = `${i + 1}) ${text}`;
    out.push(`   ${label.padEnd(34)} ${o.cli ?? '(writes nothing)'}`);
  });
  // The same word as the board (QUESTION_WORDS): a question in your own words, an owner task "mark done".
  if (x.free) {
    const freeWord = x.kind === 'question' || !x.free.label ? 'or in your own words:' : `or ${x.free.label.toLowerCase()}:`;
    out.push(`   ${freeWord.padEnd(34)} ${x.free.cli}`);
  }
  return out;
}

/**
 * The list as text lines (what `ravenseat decide` prints): each item headed with briefHead, and BULK_ANSWER_LINE at the
 * end. The brief format is the only one since SETTINGS-CUT-B (ownerQuestions.format retired; "plain" is gone).
 * OQ-GROUP: more than DL.GROUP_AT items shown are grouped under theme headings, a table "Nr | Id | What |
 * Recommendation" per theme (lib/decideLines.js), unless `grouped` is false (`decide --full`); the numbers are the
 * list's own, so answers by number work as before.
 */
export function decisionLines(j, { width = WIDTH, max = Infinity, ravenseat = CLI, grouped = true } = {}) {
  const out = [];
  if (j.base_red) out.push(j.base_red, '');
  if (j.held_back) out.push(...L.heldBackLines(j.held_back), '');
  if (j.waiting_on_cancelled) out.push(...L.waitingOnCancelledLines(j.waiting_on_cancelled), '');
  if (!j.count) {
    out.push('Nothing waiting on you.');
  } else {
    out.push(
      `Waiting on you: ${j.count} ${j.count === 1 ? 'decision' : 'decisions'}, most impact first ` +
        `(${j.listening ? 'the orchestrator is listening' : 'answers are picked up the next time the orchestrator runs'}).`,
    );
    const shown = j.items.slice(0, max);
    let queue = null;
    const questionOf = (id) => (queue ??= read()).question?.[id];
    if (grouped && shown.length > DL.GROUP_AT) {
      out.push(...DL.groupedLines(shown, { width, questionOf }));
      out.push('', `Options and commands per item: ${ravenseat} decide --full, or ${ravenseat} decide --apply-recommended --ids "explain <nr>".`);
    } else {
      for (const x of shown) out.push('', ...itemLines(x, { width, questionOf }));
    }
    if (j.items.length > max) out.push('', `... and ${j.items.length - max} more (${ravenseat} decide --json for all).`);
    out.push('', BULK_ANSWER_LINE);
  }
  if (j.decided.length) out.push('', `Decided today: ${j.decided.length} (${ravenseat} decide --today).`);
  if (j.decided_for_you?.length) {
    if (!j.decided.length) out.push('');
    out.push(`Decided for you: ${j.decided_for_you.length} (${ravenseat} decide --today).`);
  }
  // BOARD-DECIDE-TIDY-1: no line about answers waiting for the decision log: an answer is logged when it is given.
  return out;
}

/** "Decided today" as text lines. */
export function decidedLines(decided, { width = WIDTH } = {}) {
  if (!decided.length) return ['Nothing decided today yet.'];
  const time = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return [
    `Decided today: ${decided.length}`,
    ...decided.map((d) => cut(`  ${time(d.at)}  ${d.verb.padEnd(8)} ${d.id}: ${d.what}${d.by ? ` (by ${d.by})` : ''}`, width)),
  ];
}

/**
 * "Decided for you" as text lines: what was decided without the owner (the owner's rules, an agent's choice receive
 * spotted), with who, why and the honest next step to undo it. Nothing when there is none.
 */
export function decidedForYouLines(list, { width = WIDTH } = {}) {
  if (!list?.length) return [];
  const time = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const out = ['', `Decided for you: ${list.length} (not counted as waiting on you)`];
  for (const d of list) {
    out.push(cut(`  ${time(d.at)}  ${d.id}: ${d.category}: ${d.what} (${d.who}, ${d.why})`, width));
    // The delivery's door and blast radius (MS-1), when receive stored them.
    if (d.danger) out.push(cut(`         ${d.danger.badge ? `${d.danger.badge}. ` : ''}${d.danger.text}`, width));
    out.push(cut(`         undo: ${d.undo}`, width));
  }
  return out;
}

/**
 * Which items of the list can get their recommendation in bulk (IN-17 #3c). An item qualifies when it has a recommended
 * option, that option writes something with no text to fill in, and its command records the owner (`--by owner`): an
 * owner question, an approval or a QA check. A card whose recommendation is "Seen" (it writes nothing to the queue)
 * is not refused: it goes to `seen` and is marked Seen (lib/decideSeen.js, U4). Anything else (no recommendation, an
 * answer that needs text, a requeue of stuck work) is refused by id with the reason. Ids not in the list are refused as
 * not waiting. DECIDE-ID-COLLIDE-1: an id with a question and a notice that only asks for "Seen" applies the question;
 * the notice comes along as `notices` (DEC.bulkCard).
 * @returns {{ apply: Array<{ id: string, args: string[], notices?: object[] }>, refused: Array<{ id: string, why: string }>, seen: string[] }}
 */
export function bulkPlan(j, ids, except = []) {
  const skip = new Set(except);
  const apply = [];
  const refused = [];
  const seen = [];
  for (const id of [...new Set(ids)].filter((i) => !skip.has(i))) {
    const { card: x, notices } = DEC.bulkCard(j.items, id);
    if (!x) {
      refused.push({ id, why: 'not waiting on you (not in ravenseat decide)' });
      continue;
    }
    const o = x.options.find((op) => op.recommended);
    if (o?.action?.type === 'keep' && DS.seenable(x)) {
      seen.push(id);
      continue;
    }
    const args = o && !(o.needsText && !o.optionalText) ? DEC.cliArgs(o.action) : null;
    if (!o) refused.push({ id, why: `no recommendation, needs your call (${CLI} resolve ${id} --answer "…" --by owner ${OWNER_SAID})` });
    // AUTO-2: a line queued in away mode runs as you once answered, so it is never answered in bulk (lib/awayMode.js).
    // r3 (SEC-M2): also any question that offers "Run it", whatever its id.
    else if (/^ask-\d+$/.test(id) || x.options.some((op) => String(op.label ?? '').trim().startsWith('Run it')))
      refused.push({ id, why: `a line queued while you were away; answer it on its own (${CLI} resolve ${id} --choice 1 --by owner ${OWNER_SAID}), then ${CLI} away apply --by owner ${OWNER_SAID}` });
    else if (!args || !args.includes('owner'))
      refused.push({ id, why: `its recommendation "${o.label}" is not an owner answer to apply in bulk; answer it on its own` });
    else apply.push({ id, args, ...(notices.length ? { notices } : {}) });
  }
  return { apply, refused, seen };
}

/**
 * DECIDE-ID-COLLIDE-1: after the question of an id is answered, its delivery notice counts as Seen. A stuck card is
 * marked Seen; a track-question notice closes with the answer, and one that is still in the list (free text the track
 * wrote beside its question, or another open question) is said to wait, never hidden.
 */
function settleNotices(queue, id, notices) {
  if (notices.some((x) => DS.seenable(x))) markSeenIds(queue, [id]);
  const left = (currentInbox(read()).stuck ?? []).some((h) => h.id === id);
  if (!left) console.log(`Seen ${id}: its delivery notice goes with the answer.`);
  else {
    const what = notices.some((x) => x.notFilled) ? 'a question the track wrote as free text' : 'its delivery notice';
    console.log(`${id}: the question is answered, but ${what} still waits on you (${CLI} decide).`);
  }
}

/**
 * Marks the cards of `ids` Seen (U4): each must be a stuck card in the list now whose recommendation writes nothing.
 * The marks of cards no longer in the list are dropped. @returns {{ marked: string[], refused: Array<{ id, why }>, error }}
 */
export function markSeenIds(queue, ids) {
  const raw = currentInbox(queue, { raw: true });
  const cards = DS.stuckCards(raw, DEC);
  const marked = [];
  const refused = [];
  for (const id of [...new Set(ids)]) {
    const c = cards.find((x) => x.h.id === id);
    if (!c) refused.push({ id, why: 'not a stuck card waiting on you (not in ravenseat decide)' });
    else if (!DS.seenable(c.item)) refused.push({ id, why: `its recommendation "${c.item.recommendation ?? 'none'}" is not "Seen"; answer it on its own` });
    else marked.push(c);
  }
  if (!marked.length) return { marked: [], refused, error: null };
  const r = DS.markSeen(FOLDER, marked, { currentKeys: cards.map((c) => c.key) });
  return { marked: r.ok ? marked.map((c) => c.h.id) : [], refused, error: r.ok ? null : r.error };
}

/**
 * The ids of the list `ravenseat decide` printed last, in order (IN-20 FL-2), in the data folder. List positions in an
 * answer ("1-5,7", "all except 4") map through it, so a number always means what the owner saw. The only file decide
 * writes; a write that fails costs only the positions (ids still work).
 */
const LAST_LIST_FILE = 'decide-last-list.json';
/** The cap of one queue.mjs child per applied decision (LH-T6): a hung child must not hold the whole bulk apply. */
// QUEUE_DECIDE_CHILD_TIMEOUT_MS exists for the tests and can only shorten it (as QUEUE_LOCK_WAIT_MS does).
const CHILD_TIMEOUT_MS = (() => {
  const n = Number(process.env.QUEUE_DECIDE_CHILD_TIMEOUT_MS);
  return process.env.QUEUE_DECIDE_CHILD_TIMEOUT_MS && Number.isFinite(n) && n > 0 ? Math.min(n, 120_000) : 120_000;
})();
function saveLastList(j) {
  saveListIds(j.items.map((x) => x.id), 'decide');
}
/**
 * The ids of a numbered list the owner was shown, in order. `from` is the command that printed it: 'decide', or
 * 'since' (FL-3: the grouped digest numbers decisions and other items 1..n in its own order, so an answer by those
 * numbers must map through that list, not decide's).
 */
export function saveListIds(ids, from) {
  try {
    // Atomic (U2, audit P0-5.5): a torn list lost the numbers the owner answers by.
    require('./lib/store/fileBackend.js').writeText(
      path.join(FOLDER, LAST_LIST_FILE),
      JSON.stringify({ at: new Date().toISOString(), from, ids: ids.map(String) }),
    );
  } catch {
    /* no positions next time; ids still work */
  }
}
function readLastList() {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(FOLDER, LAST_LIST_FILE), 'utf8'));
    return Array.isArray(v?.ids) ? { ids: v.ids.map(String), from: v.from === 'since' ? 'since' : 'decide' } : null;
  } catch {
    return null;
  }
}

/**
 * The owner's words for --ids and --except as ids (IN-20 FL-2). A word is an id, a list position (`3`), a range
 * (`1-5`) or `all`; `--ids` also takes "all except 4" and "explain 2". Positions map through `printed` (the list decide
 * printed last) and are refused when it is missing or differs from `current` (the list now), naming the ids that came
 * or went, so a bulk answer never lands on an item the owner did not see. Plain ids need no printed list.
 * When the list was printed by `since` (printedFrom 'since', FL-3), it numbers decisions and other items together, so
 * it is never equal to decide's list: a position maps through since's list, and a number that is no open decision
 * now (the batch queue, a held push, a decision already settled) is refused by name and nothing is applied. `all`
 * after since means every open decision since listed.
 * @param {string} idsText  @param {string} exceptText
 * @param {{ current: string[], printed: string[]|null, printedFrom?: 'decide'|'since' }} lists
 * @returns {{ ids: string[], except: string[], explain: boolean, error: string|null }}
 */
export function pickIds(idsText, exceptText, { current, printed, printedFrom = 'decide' }) {
  const fromSince = printedFrom === 'since';
  let words = String(idsText ?? '').trim();
  let exceptWords = String(exceptText ?? '').trim();
  const explain = /^explain\s+/i.test(words);
  if (explain) words = words.replace(/^explain\s+/i, '');
  const all = /^all(?:\s+except\s+(.+))?$/i.exec(words);
  if (all) {
    words = 'all';
    if (all[1]) exceptWords = [exceptWords, all[1]].filter(Boolean).join(',');
  }
  const split = (s) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const tokens = [...split(words), ...split(exceptWords)];
  const positional = (t) => /^\d+(?:-\d+)?$/.test(t) || t.toLowerCase() === 'all';
  const out = { ids: [], except: [], explain, error: null };
  if (tokens.some(positional)) {
    if (!printed) {
      out.error = `List numbers need the list they came from: run ${CLI} decide first and answer by its numbers, or give ids.`;
      return out;
    }
    if (!fromSince && printed.join(',') !== current.join(',')) {
      const came = current.filter((id) => !printed.includes(id));
      const went = printed.filter((id) => !current.includes(id));
      const what = [came.length ? `new: ${came.join(', ')}` : '', went.length ? `gone: ${went.join(', ')}` : ''].filter(Boolean);
      out.error =
        `The list changed since it was printed (${what.join('; ') || `new order: ${current.join(', ')}`}). Nothing applied; ` +
        `run ${CLI} decide again and answer by the new numbers, or give ids.`;
      return out;
    }
  }
  const map = (list) => {
    const ids = [];
    for (const t of list) {
      if (t.toLowerCase() === 'all') ids.push(...(fromSince ? printed.filter((id) => current.includes(id)) : printed));
      else if (/^\d+(?:-\d+)?$/.test(t)) {
        const [from, to = from] = t.split('-').map(Number);
        if (from < 1 || to > printed.length || from > to) {
          out.error = `"${t}" is not in the list (1-${printed.length}). Nothing applied.`;
          return [];
        }
        for (let n = from; n <= to; n++) {
          const id = printed[n - 1];
          if (fromSince && !current.includes(id)) {
            out.error =
              `${n} is [${id}], not an open decision: answer it as ${CLI} since says, ` +
              `or give the decision numbers only. Nothing applied.`;
            return [];
          }
          ids.push(id);
        }
      } else ids.push(t);
    }
    return ids;
  };
  out.ids = map(split(words));
  if (!out.error) out.except = map(split(exceptWords));
  return out;
}

/**
 * `ravenseat decide --apply-recommended --ids <id,...> [--except <id,...>] [--partial]`: records the recommended answer
 * of each id by running the very command `ravenseat decide` prints for it (queue.mjs as a child, the same lock, log
 * and --by owner), one at a time; one line per id applied. Any refused id stops it all unless --partial; exit 1 when
 * anything was refused or failed. --ids and --except take ids, or the owner's words on the list decide printed last
 * (pickIds: "1-5,7", "all", "all except 4"); `--ids "explain 2"` prints item 2 in full and applies nothing.
 * Friction: none; it only runs on the owner's own bulk answer and writes nothing the single commands would not.
 */
/**
 * DECIDE-ZERO-REFUND-2 (review gap M2: every exit, one place): what this decide applied, counted where it is written
 * (runChild, a Seen mark, a "leave as is" answer). `unsure`: a child stopped at its time cap may have applied its answer.
 */
const APPLIED = { n: 0, unsure: false };

/**
 * Settles the owner line's spend once when this process ends, whatever exit it takes (process.exit or a return):
 * nothing applied gives the line back, anything applied (or unsure) keeps it spent. Only for the decide forms that write.
 */
function settleOnExit() {
  let settled = false;
  process.on('exit', () => {
    if (settled) return;
    settled = true;
    settleOwnerSpend(APPLIED.n > 0 || APPLIED.unsure);
  });
}

/**
 * DECIDE-ZERO-REFUND-2: settles the one-use spend receipt the push guard wrote for this very call (spend.js, keyed by
 * the call's callKey): `applied` false gives the owner line back (nothing was applied), true only deletes the receipt.
 * Never throws; without a receipt (no spend, or already settled) it does nothing. FR-217: name 'edit' settles a file
 * grant the same way (cli/taskEdit.mjs).
 */
export function settleOwnerSpend(applied, name = 'decide') {
  try {
    const args = a[0] === name ? a.slice(1) : a;
    const text = require('./lib/approval/ownerCall.js').callKey({ name, args });
    const SP = require('./lib/approval/spend.js');
    const n = applied ? SP.dropReceipt(FOLDER, text) : SP.refundReceipt(FOLDER, text);
    if (!applied && n > 0) console.error('Nothing was applied, so your owner line is not used up: it can answer once more.');
  } catch {
    // error-ignored: the line stays spent, as before this change
  }
}

/**
 * FIXCAP-APPLY-1: what the resolve children of an apply store when no owner line is known. It is no plain yes, so such an
 * answer covers its own round only (lib/doneCheck.js answerLasts), and it has no word endsOlder reads as a no or a limit.
 */
export const LINE_UNKNOWN = '[owner line unknown, stored by apply]';
/** The owner line this decide or apply gives its resolve children (passLoggedLine, runChild). */
const CHILD_LINE = { said: null };

/**
 * FIXCAP-ONCE-1: the owner line a decide or apply gives its children: the one it quoted, else the one the guard logged for
 * this very call (owner.mjs loggedOwnerLine). The log has no question ids for list numbers or an answer file, so a child's
 * resolve could not find it. Every id the row has must be in the call. FIXCAP-APPLY-1: a RAVENSEAT_OWNER_SAID nobody typed
 * here is not looked at, and an apply, which the guard logs no line for, gives LINE_UNKNOWN. null: a decide with none.
 */
export function childOwnerLine(command, { typed = process.argv.slice(2), ...at } = {}) {
  const text = typed.join(' ').toLowerCase();
  const line = quotedOwnerLine(typed) ?? loggedOwnerLine((r) => r.command === command && r.ids.every((id) => text.includes(id)), { typed, ...at });
  return line ?? (command === 'apply' ? LINE_UNKNOWN : null);
}

/** Sets that line for this run's children: a resolve gets it as a flag (runChild), the change log of the others from the environment. */
function passLoggedLine(command) {
  CHILD_LINE.said = childOwnerLine(command);
  if (CHILD_LINE.said && CHILD_LINE.said !== LINE_UNKNOWN) process.env.RAVENSEAT_OWNER_SAID = CHILD_LINE.said;
}

function applyRecommended(j, queue) {
  if (!String(val('--ids') ?? '').trim()) {
    console.error(`Usage: ${CLI} decide --apply-recommended --ids <id,...|1-5,7|all|"all except 4"|"explain 2"> [--except <id,...>] [--partial]`);
    process.exit(2);
  }
  const last = readLastList();
  const pick = pickIds(val('--ids'), val('--except'), { current: j.items.map((x) => x.id), printed: last?.ids ?? null, printedFrom: last?.from });
  if (pick.error) {
    console.error(pick.error);
    process.exit(1);
  }
  if (pick.explain) {
    // Explain: the item in full, the same lines decide prints for it; nothing is applied.
    for (const id of pick.ids) {
      const x = j.items.find((it) => it.id === id);
      console.log(x ? itemLines(x).join('\n') : `${id}: not waiting on you (not in ${CLI} decide).`);
    }
    return;
  }
  const { apply, refused, seen } = bulkPlan(j, pick.ids, pick.except);
  for (const r of refused) console.error(`Refused ${r.id}: ${r.why}`);
  if (refused.length && !a.includes('--partial')) {
    console.error(`Nothing applied (${refused.length} refused). Answer those on their own, or add --partial to apply the rest.`);
    process.exit(1);
  }
  let failed = 0;
  const done = [];
  // "Seen" cards (U4): recorded in the data folder, nothing in the queue; hidden until their facts change.
  if (seen.length) {
    const s = markSeenIds(queue, seen);
    for (const id of s.marked) console.log(`Seen ${id}: hidden until its facts change.`);
    for (const r of s.refused) console.error(`Failed ${r.id}: ${r.why}`);
    if (s.error) console.error(`Failed to record Seen (${s.error}): ${seen.join(', ')}`);
    failed += s.refused.length + (s.error ? seen.length : 0);
    done.push(...s.marked);
    APPLIED.n += s.marked.length;
  }
  for (const p of apply) {
    if (runChild(p)) {
      done.push(p.id);
      if (p.notices) settleNotices(queue, p.id, p.notices);
    } else failed += 1;
  }
  // OQ-PARTIAL-ECHO: the answer ends with what was applied and what still waits, each open item with its recommendation.
  console.log(['', ...DL.answerEchoLines(j.items, done)].join('\n'));
  if (refused.length || failed) process.exit(1);
}

/**
 * One decision through the very command the single answer runs (queue.mjs as a child: the same lock, log and --by
 * owner), with its time cap. Prints "Applied <id>: <command>" or "Failed <id>: ...". `applied` counts what was applied
 * and what may have been (tests pass their own, with `exec`). A resolve gets the owner line as its own --owner-said, so
 * it stores that one and not a line logged for an older call. @returns {boolean} applied
 */
export function runChild(p, { env = null, exec = execFileSync, applied = APPLIED, said = CHILD_LINE.said } = {}) {
  const line = said && p.args[0] === 'resolve' ? [`--owner-said=${said}`] : [];
  try {
    const out = exec(process.execPath, [path.join(HERE, 'queue.mjs'), ...p.args, ...line], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: CHILD_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      ...(env ? { env: { ...process.env, ...env } } : {}),
    });
    console.log(`Applied ${p.id}: ${DEC.cliText(p.args, CLI)}`);
    // DECIDE-GRANT-1: what a file grant added (resolve's ACTION line), so the answer shows it needs no second command.
    for (const l of String(out ?? '').split(/\r?\n/)) if (l.startsWith('ACTION ')) console.log(l);
    applied.n += 1;
    return true;
  } catch (e) {
    // A child stopped at its time cap or by a signal may have applied its answer: the owner line stays spent then.
    if (require('./lib/approval/spend.js').mayHaveApplied(e)) applied.unsure = true;
    const why = e.code === 'ETIMEDOUT' ? `stopped after ${CHILD_TIMEOUT_MS / 1000} s (its time cap); run it again on its own` : String(e.stderr || e.message).trim().split('\n')[0];
    console.error(`Failed ${p.id}: ${DEC.cliText(p.args, CLI)}: ${why}`);
    return false;
  }
}

/**
 * APPLY-DIGEST-1: the checked entries of the file named on the command line (apply --file, decide --apply), read ONCE as
 * bytes, so the content checked against --digest is the content parsed (lib/opsBatch.js boundEntries). Exits 1 when
 * refused, before anything runs.
 */
function readBoundFile(file) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    console.error(`Nothing applied: ${file} is not readable JSON (${e.code ?? e.message}).`);
    process.exit(1);
  }
  const OB = require('./lib/opsBatch.js');
  const r = OB.boundEntries(bytes, OB.digestArg(a));
  if (r.error) {
    console.error(`Nothing applied: ${file}: ${r.error}.`);
    process.exit(1);
  }
  if (!r.bound) console.log(`File sha256 ${r.digest} (not bound: --digest ${r.digest} refuses the run when the file changed).`);
  return r.entries;
}

/**
 * YES-LIST-1: what a decide --apply recorded, one line per id: the answer in words, and whether it is the recommended one. The
 * owner said yes to a list, not to this file, so a wrong answer must be seen at once. done: applied entries of DEC.answerPlan.
 */
function recordedLines(items, done) {
  if (!done.length) return [];
  const shown = (s) => `"${cut(String(s ?? '').replace(/\s+/g, ' ').trim(), 80)}"`;
  const lines = done.map((p) => {
    const options = items.filter((x) => x.id === p.id).flatMap((x) => x.options ?? []);
    const advised = options.filter((o) => o.recommended).map((o) => o.label);
    const own = !options.some((o) => o.label === p.label);
    const mark = !advised.length ? 'no recommendation' : advised.includes(p.label) ? 'as recommended' : `NOT the recommendation: ${shown(advised[0])}`;
    return `  ${p.id} = ${shown(own ? (p.action?.answer ?? p.label) : p.label)} (${mark})`;
  });
  return ['', `Recorded (${done.length}); check each answer against what the owner said yes to:`, ...lines];
}

/**
 * `ravenseat decide --apply <file> --by owner` (PERM-10): the owner's answers of a whole /decide round in ONE call, so
 * the permission dialog comes once per round, not once per item. The file is JSON the skill writes with Write:
 * `[{ "id": "Q-1", "answer": "recommended" | "<option number or label>" | "<own words>", "note": "<text>" }]`; an id
 * may also be a number of the list decide printed last (pickIds, the same stale-list check). Every entry is checked
 * first (DEC.answerPlan): one bad entry stops it all before anything is written and is named by its place and id. Then
 * each answer runs as its own queue.mjs child, the command the single answer runs, so every answer is its own owner
 * row with the same actor. A "Seen" answer is recorded as Seen (U4). It ends with recordedLines. Exit 1 when anything failed.
 * Friction: none for the owner; one write file for the skill.
 */
function applyAnswers(j, queue) {
  const file = val('--apply');
  if (!file || file.startsWith('--') || val('--by') !== 'owner') {
    console.error(`Usage: ${CLI} decide --apply <answers.json> --by owner   (the file: [{ "id": "Q-1", "answer": "recommended", "note": "..." }])`);
    process.exit(2);
  }
  const entries = readBoundFile(file);
  // List numbers as ids map through the list decide printed last, refused when that list is stale (pickIds).
  if (Array.isArray(entries) && entries.some((e) => /^\d+$/.test(String(e?.id ?? '').trim()))) {
    const last = readLastList();
    const current = j.items.map((x) => x.id);
    for (const e of entries) {
      if (!/^\d+$/.test(String(e?.id ?? '').trim())) continue;
      const pick = pickIds(String(e.id).trim(), '', { current, printed: last?.ids ?? null, printedFrom: last?.from });
      if (pick.error) {
        console.error(`Nothing applied: ${pick.error}`);
        process.exit(1);
      }
      e.id = pick.ids[0];
    }
  }
  const plan = DEC.answerPlan(j.items, entries);
  if (plan.errors.length) {
    for (const r of plan.errors) console.error(`Refused ${r.at ? `answer ${r.at}` : 'the file'}${r.id ? ` (${r.id})` : ''}: ${r.why}`);
    const count = Array.isArray(entries) && entries.length ? ` (${plan.errors.length} of ${entries.length} refused)` : '';
    console.error(`Nothing applied${count}. Fix the file and run it again.`);
    process.exit(1);
  }
  let failed = 0;
  const seen = [];
  const done = [];
  for (const p of plan.apply) {
    if (p.args) {
      if (runChild(p)) done.push(p);
      else failed += 1;
      continue;
    }
    const x = j.items.find((it) => it.id === p.id);
    if (p.action?.type === 'keep' && DS.seenable(x)) seen.push(p.id);
    else {
      console.log(`Left ${p.id} as is: "${p.label}" writes nothing.`);
      APPLIED.n += 1; // the owner's answer was carried out (it writes nothing): the line stays spent
      done.push(p);
    }
  }
  if (seen.length) {
    const s = markSeenIds(queue, seen);
    APPLIED.n += s.marked.length;
    for (const id of s.marked) console.log(`Seen ${id}: hidden until its facts change.`);
    for (const r of s.refused) console.error(`Failed ${r.id}: ${r.why}`);
    if (s.error) console.error(`Failed to record Seen (${s.error}): ${seen.join(', ')}`);
    failed += s.refused.length + (s.error ? seen.length : 0);
    done.push(...plan.apply.filter((p) => s.marked.includes(p.id)));
  }
  for (const l of recordedLines(j.items, done)) console.log(l);
  if (failed) process.exit(1);
}

/** The ids a batch may name: the tasks, and the questions (registered, or waited on by a task). */
export function knownIds(queue) {
  const tasks = (queue?.tasks ?? []).map((o) => o.id);
  const questions = new Set(Object.keys(queue?.question ?? {}));
  for (const o of queue?.tasks ?? []) for (const q of [...(o.waiting_on ?? []), ...(o.merge_waiting_on ?? [])]) questions.add(q);
  return { taskIds: tasks, questionIds: [...questions] };
}

/**
 * `ravenseat apply --file <ops.json> --by owner` (PERM-APPLY-1, the 08.12 bonus of PERM-10): the orchestrator's batch of
 * owner operations (set, edit, cancel, resolve, review-item; lib/opsBatch.js) in ONE call, so the permission dialog
 * comes once per batch (approvalAsk shows the ids and operations, never a text). Every entry is checked first: one bad
 * entry stops it all before anything is written. Then each runs in order as its own queue.mjs child (runChild, the
 * single command with --by owner) with one changelog group (RAVENSEAT_CHANGE_GROUP), so `ravenseat undo` rolls the
 * batch back as one unit. The first failure stops the rest; what ran stays, and the answer names the undo.
 * APPLY-UNDO-1 (LOG-3, LOG-4): before the run it names every operation undo does not fully cover (set, resolve,
 * review-item, ...: lib/opsBatch.js undoKind); after it, Applied / Failed / Not run, Undo available and Manual reversal,
 * and a batch that stopped part-way is said not to be one unit.
 * Friction: none for the owner (one dialog instead of one per command); one write file for the orchestrator.
 */
export function cmdApply() {
  const file = val('--file');
  if (!file || file.startsWith('--') || val('--by') !== 'owner') {
    console.error(`Usage: ${CLI} apply --file <ops.json> --by owner   (the file: [{ "op": "set", "id": "A-1", "status": "waiting" }, ...]; ${CLI} help apply)`);
    process.exit(2);
  }
  const entries = readBoundFile(file);
  const OB = require('./lib/opsBatch.js');
  const { plan, errors } = OB.opsPlan(entries, knownIds(read()));
  if (errors.length) {
    for (const r of errors) console.error(`Refused ${r.at ? `operation ${r.at}` : 'the file'}${r.id ? ` (${r.id})` : ''}: ${r.why}`);
    const count = Array.isArray(entries) && entries.length ? ` (${errors.length} of ${entries.length} refused)` : '';
    console.error(`Nothing applied${count}. Fix the file and run it again.`);
    process.exit(1);
  }
  passLoggedLine('apply');
  const group = OB.newGroupId();
  // APPLY-UNDO-1 (LOG-3): every entry the batch logs also goes to its group file (lib/changelogGroups.js), so undo has the
  // entries queue.json's short changelog no longer holds. The files of groups that have left the changelog go first.
  const groupDir = path.join(FOLDER, 'changelog-groups');
  require('./lib/changelogGroups.js').pruneGroups(groupDir, (read().changelog ?? []).map((p) => p?.group).filter(Boolean));
  // APPLY-UNDO-1: what undo covers, said before anything runs (the fields undo never rolls back: lib/logic/edit.js).
  const undoOpts = { blocked: [...require('./lib/logic/edit.js').UNDO_BLOCKED] };
  for (const l of OB.beforeRunLines(plan, entries, undoOpts)) console.log(l);
  const results = [];
  for (const p of plan) {
    const ok = runChild({ id: `${p.at}. ${p.id}`, args: p.args }, { env: { RAVENSEAT_CHANGE_GROUP: group, RAVENSEAT_CHANGE_GROUP_DIR: groupDir } });
    results.push(ok);
    if (!ok) {
      const rest = plan.length - results.length;
      if (rest) console.error(`Stopped: ${rest} operation(s) after it not run.`);
      break;
    }
  }
  for (const l of OB.afterRunLines(plan, entries, results, undoOpts)) console.log(l);
  // The whole group: the entries in queue.json and the older ones only its group file still holds; never an entry a
  // child logged whose queue write then failed (lib/logic/edit.js groupLogged).
  const inFile = require('./lib/changelogGroups.js').readGroup(group, groupDir) ?? [];
  const logged = require('./lib/logic/edit.js').groupLogged(inFile, read().changelog ?? [], group);
  const stopped = results.length < plan.length || results.includes(false);
  console.log(
    logged.length
      ? `Changelog group ${group}: no. ${logged.join(', ')}; undo: ${CLI} undo rolls ${stopped ? 'what ran' : 'the batch'} back as one unit (only the operations under Undo available fully).`
      : `Nothing in the changelog for this batch (set's status changes have their own commands).`,
  );
  if (stopped) process.exit(1);
}

/**
 * `ravenseat decide --seen <id,...> --by owner` (U4): records "Seen" on stuck cards whose recommendation writes nothing,
 * so they stay out of the list until their facts change. Ids or the numbers of the list decide printed last.
 */
function seenCommand(queue) {
  const words = String(val('--seen') ?? '').trim();
  if (!words || words.startsWith('--') || val('--by') !== 'owner') {
    console.error(`Usage: ${CLI} decide --seen <id,...|1-3> --by owner`);
    process.exit(2);
  }
  const last = readLastList();
  const current = decisionJson(currentInbox(queue)).items.map((x) => x.id);
  const pick = pickIds(words, '', { current, printed: last?.ids ?? null, printedFrom: last?.from });
  if (pick.error) {
    console.error(pick.error);
    process.exit(1);
  }
  const s = markSeenIds(queue, pick.ids);
  APPLIED.n += s.marked.length;
  for (const id of s.marked) console.log(`Seen ${id}: hidden until its facts change.`);
  for (const r of s.refused) console.error(`Refused ${r.id}: ${r.why}`);
  if (s.error) console.error(`Could not record Seen (${s.error}).`);
  if (s.refused.length || s.error) process.exit(1);
}

/** `ravenseat decide [--json] [--max N] [--today] [--apply-recommended ...] [--apply <file> --by owner]` (usage: queue.mjs). */
export function cmdDecide() {
  // DECIDE-ZERO-REFUND-2 (gap M2): every write form settles the owner line's spend on exit, by what it applied. Before
  // the queue is read: a queue.json that cannot be read ends the command there, with nothing applied.
  if (['--seen', '--apply-recommended', '--apply'].some((f) => a.includes(f))) settleOnExit();
  if (['--apply-recommended', '--apply'].some((f) => a.includes(f))) passLoggedLine('decide');
  // mergeDanger.show off (lib/doorShow.js): a door and blast radius stored before is not shown.
  const queue = require('./lib/doorShow.js').hideStored(read(), CONFIG);
  if (a.includes('--seen')) {
    seenCommand(queue);
    return;
  }
  const raw = currentInbox(queue, { raw: true });
  // A Seen mark whose card is no longer in the list goes, so a later stop of the same task shows again (U4).
  DS.pruneSeen(FOLDER, DS.stuckCards(raw, DEC).map((c) => c.key));
  const inbox = DS.hideSeen(raw, DS.readSeen(FOLDER), DEC);
  let listening = false;
  try {
    listening = OW.heartbeatState(FOLDER).listening === true;
  } catch {
    listening = false;
  }
  const j = decisionJson(inbox, { listening, baseRed: baseRedLine(), heldBack: L.uncommittedSkipped(queue, uncommittedPaths()), onCancelled: L.waitingOnCancelled(queue), decidedForYou: DEC.decidedForYou(queue, { ravenseat: CLI }), questions: queue.question ?? null });
  if (a.includes('--apply-recommended')) {
    applyRecommended(j, queue);
    return;
  }
  if (a.includes('--apply')) {
    applyAnswers(j, queue);
    return;
  }
  if (a.includes('--today')) {
    console.log([...decidedLines(j.decided), ...decidedForYouLines(j.decided_for_you)].join('\n'));
    return;
  }
  // The numbered list is shown (text or --json, both carry the numbers): remember which id each number is.
  saveLastList(j);
  if (a.includes('--json')) {
    console.log(JSON.stringify(j, null, 2));
    return;
  }
  const max = Number(val('--max'));
  console.log(decisionLines(j, { max: Number.isInteger(max) && max > 0 ? max : Infinity, grouped: !a.includes('--full') }).join('\n'));
  // ISSUES-POLL-1: the new GitHub issues next to Waiting on you (information, not counted as a decision; never fetches).
  const issueLines = issuesPulseLines();
  if (issueLines.length) console.log(['', ...issueLines].join('\n'));
  // QA-OFFER-1: QA entries a qa auto run could not verify wait for the owner's manual QA (information, not a decision).
  const qaLine = require('./lib/logic/evidence.js').qaUnverifiedLine(queue, undefined, CLI);
  if (qaLine) console.log(`\n${qaLine}`);
  // AUTO-2 (lib/awayMode.js): the lines queued while the owner was away, and the one command that runs the approved ones.
  try {
    const s = require('./lib/awayMode.js').summary(CONFIG, FOLDER);
    // AUTO-2b-RV1: a queued-asks.json that does not parse counts 0 open; name it, or the owner's queued lines stay hidden.
    if (s.broken) console.log(`\nAway mode: ${s.broken}: the queued asks cannot be counted (${CLI} away status names the file).`);
    else if (s.open) console.log(`\nAway mode: ${s.open} queued line(s) (ask-<n> above). After your answers: ${CLI} away apply --by owner ${OWNER_SAID}`);
  } catch {
    // error-ignored: a hint only
  }
}
