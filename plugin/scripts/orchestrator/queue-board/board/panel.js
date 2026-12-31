// =============================================================
// panel.js: the detail panel for one task.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- Detail panel ----
let panelFrom = null;
/**
 * The side panel holds a task, Settings or the help (everything that opens it goes through showPanel). How it sits
 * depends on the width (QA-1c Q5; the panel always floats on a wide screen since SETTINGS-CUT-A).
 *
 * The a11y model:
 *   - Below 1200 px (PANEL_SIDE_MEDIA) it is a modal dialog in both modes, as before: a scrim, aria-modal, the rest of
 *     the page inert so Tab and the screen reader stay in the panel, and the focus trap below catches Tab at the ends.
 *     A click on the scrim closes it.
 *   - From 1200 px it is NOT modal: no scrim, no aria-modal, no inert page and no focus trap. The board stays readable
 *     and usable beside it, and the panel stays a labelled dialog region that Tab can leave and enter. It floats
 *     (body.panel-float) over the right part of the board as an overlay with the overlay elevation. The board's layout
 *     never changes, so nothing reflows when it opens or closes. A pointer click outside closes it (panelOutsideClick).
 *   - Focus as before in every mode: opening moves focus into the panel, Esc and X close it and focus goes back to the
 *     element that opened it (or the card or "?" with the same id when that was redrawn). A click outside that put
 *     focus on something else leaves focus there, so the click is never undone.
 *   - A click on another card (or graph node, or any control that opens the panel) swaps the content in every mode.
 */
const PANEL_INERT = ['header.top', '#focusLine', '#stripe', '#board', '#optionLine'];
const PANEL_SIDE_MEDIA = '(min-width: 1200px)';
/** The wide screen, where the panel is not modal. */
const panelWide = () => !!window.matchMedia?.(PANEL_SIDE_MEDIA)?.matches;
/** True while the panel is open as a modal dialog (narrow screens). */
const panelModal = () => !panel.hidden && !background.hidden;
/** True while the panel floats over the board (wide screen, float mode): the mode where an outside click closes it. */
const panelFloats = () => !panel.hidden && document.body.classList.contains('panel-float');
/**
 * Counts every open, swap and close of the panel. The outside-click check reads it before and after a click: a click
 * that opened, swapped or closed the panel itself (a card, a graph node, the gear, a "?") changed it, so it is not an
 * outside click, whatever element it hit.
 */
let panelChanges = 0;
/** Sets the open panel's mode from the width now: the scrim, aria-modal, the inert page and the body class. */
function applyPanelMode() {
  const open = !panel.hidden;
  const side = open && panelWide();
  const modal = open && !side;
  background.hidden = !modal;
  if (modal) panel.setAttribute('aria-modal', 'true');
  else panel.removeAttribute('aria-modal');
  document.body.classList.toggle('panel-float', side);
  window.QueueA11y.setInert(
    PANEL_INERT.map((v) => document.querySelector(v)),
    modal,
  );
  // The selection menu keeps out from under the side panel (select.js placeOptionMenu reads its edge).
  if (typeof placeOptionMenu === 'function') placeOptionMenu();
}
function showPanel() {
  // The element focus goes back to on close. Beside the board, a click on another card while the panel is open
  // makes that card the one to go back to; a link inside the panel keeps the card that opened it.
  const from = document.activeElement;
  if (panel.hidden || (from && from !== document.body && !panel.contains(from))) panelFrom = from;
  panel.hidden = false;
  panelChanges++;
  applyPanelMode();
  // The gear's aria-expanded follows what the panel now shows (settings.js; Settings, a card or the help).
  drawGearExpanded();
}

// ---- Closing on a click outside (QA-1c Q5) ----
/**
 * Why the panel must stay open now, or null: a new-task form (any form in the panel marked data-new-task, whatever it
 * holds) or an edit form with unsaved changes (edit.js taskFormDirty: the Edit form with a changed field, or a typed
 * reason in Cancel or Decline). X and Esc still close it; this only guards the click outside and the scrim.
 */
function panelKeepsOpen() {
  if (panel.hidden) return null;
  if (panel.querySelector('form[data-new-task]')) return 'new';
  if (typeof taskFormDirty === 'function' && taskFormDirty()) return 'unsaved';
  return null;
}
const PANEL_KEEP_HINT = 'The panel has unsaved changes. Save or cancel the form first, or close the panel with X.';
/**
 * Elements whose clicks never count as outside: menus, list boxes and dialogs (opened from the panel, such as the
 * guard's confirm, the bulk dialog, the focus picker and the plan dialog, or the board's own), and the messages with
 * "Undo". Their own Esc and buttons close them; the panel stays.
 */
const PANEL_NOT_OUTSIDE =
  '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], dialog, .guard-background, #toaster';
/** A pointer press farther than this from the click is a drag (the graph's pan, a lane drag), not a click. */
const PANEL_DRAG_PX = 6;
/** The last pointer press: where it was and whether it started in the panel. Cleared by the click that follows. */
let panelPress = null;
/** panelChanges when the current click started (set in the capture phase, read after the click's own handlers). */
let panelChangesAtClick = null;
function notePanelPress(e) {
  panelPress = { x: e.clientX ?? 0, y: e.clientY ?? 0, inside: panel.contains(e.target) };
}
// Capture phase, so a handler that stops the press cannot hide it. pointerdown and mousedown both fire for a mouse
// (same spot), and a touch screen sends pointerdown.
document.addEventListener('pointerdown', notePanelPress, true);
document.addEventListener('mousedown', notePanelPress, true);
document.addEventListener(
  'click',
  () => {
    panelChangesAtClick = panelChanges;
  },
  true,
);
/**
 * The click after every other handler (bubble phase on the document): closes the floating panel when the click was a
 * pointer click outside it that did nothing to the panel itself. Not an outside click:
 *   - a keyboard activation (Enter or Space on a control gives a click without a press): the keyboard closes the
 *     panel with Esc, so a keyboard user moving through the board is never surprised,
 *   - a press that started in the panel (a text selection dragged out of it) or a drag (the press moved),
 *   - a click that opened, swapped or closed the panel (panelChanges moved: another card, the gear, a "?"),
 *   - a click in a menu or a dialog (PANEL_NOT_OUTSIDE), or on an element that its own click removed (a menu item),
 *   - any click while the panel is modal (the scrim has its own handler).
 * With unsaved changes (panelKeepsOpen) the panel stays and a short hint says why.
 */
function panelOutsideClick(e) {
  const press = panelPress;
  const changesBefore = panelChangesAtClick;
  panelPress = null;
  panelChangesAtClick = null;
  if (!panelFloats() || !press || press.inside) return;
  if (changesBefore !== panelChanges) return;
  const target = e.target;
  if (!(target instanceof Element) || !target.isConnected) return;
  if (panel.contains(target) || target.closest(PANEL_NOT_OUTSIDE)) return;
  if (Math.hypot((e.clientX ?? 0) - press.x, (e.clientY ?? 0) - press.y) > PANEL_DRAG_PX) return;
  if (panelKeepsOpen()) return message(PANEL_KEEP_HINT, false);
  // The click may have focused what it hit (a button, a field): keep focus there instead of moving it back.
  const active = document.activeElement;
  closePanel({ keepFocus: !!active && active !== document.body && !panel.contains(active) });
}
document.addEventListener('click', panelOutsideClick);
/** The scrim (narrow screens): closes the modal panel, unless a form in it must stay open (panelKeepsOpen). */
function panelBackgroundClick() {
  if (panelKeepsOpen()) return message(PANEL_KEEP_HINT, false);
  closePanel();
}
// The width can cross 1200 px while the panel is open (a resized window): switch the mode at once.
window.matchMedia?.(PANEL_SIDE_MEDIA)?.addEventListener?.('change', () => {
  if (!panel.hidden) applyPanelMode();
});
panel.addEventListener('keydown', (e) => {
  if (panelModal()) window.QueueA11y.trapKey(e, panel);
});
/** Opens the detail panel and selects the card's chain. */
function openPanel(id) {
  if (!t.perId.has(id)) return;
  t.setting = null;
  t.help = false;
  t.selected = id;
  showPanel();
  selectChain(id);
  drawPanel(true);
  panel.querySelector('.button-icon')?.focus();
  // Always, also when the card has details: a changed setting (models.*) gives no new state version.
  getDetails(id);
  // The open card stands in the address (J2, board/route.js).
  if (typeof syncRoute === 'function') syncRoute();
}
/**
 * Closes the panel. `o.keepFocus` (the outside click, when the click focused something else) leaves focus where it is;
 * otherwise focus goes back to the element that opened the panel. Used directly as an onclick handler too, where `o`
 * is the click event (no keepFocus).
 */
function closePanel(o) {
  const keepFocus = o?.keepFocus === true;
  t.selected = null;
  t.setting = null;
  t.help = false;
  // An open task form goes with the panel (QA-1c Q5): reopening the card starts without it, as a fresh panel does.
  t.taskForm = null;
  panelMoreFor = null;
  qaCommentFor = null;
  qaDraft = '';
  panel.hidden = true;
  background.hidden = true;
  panelChanges++;
  document.body.classList.remove('panel-float');
  panel.replaceChildren();
  // UXD-1: the chain dimming came with the open card (openPanel selectChain), so it goes with the panel.
  if (t.chain) resetChain();
  drawGearExpanded();
  // Inert off before focus moves back (an inert element cannot get focus).
  window.QueueA11y.setInert(
    PANEL_INERT.map((v) => document.querySelector(v)),
    false,
  );
  drawWaitingButton();
  // If the card that opened the panel was redrawn meanwhile, the new card with the same id gets focus.
  // The card may have been rebuilt while the panel was open: find it again by id (on the card it is the button
  // that has focus; the id sits on the card around it).
  const fromId = panelFrom?.isConnected ? null : panelFrom?.closest?.('[data-id]')?.dataset.id;
  if (fromId) {
    const fresh = main.querySelector(`[data-id="${CSS.escape(fromId)}"]`);
    panelFrom = fresh?.querySelector('.summary-button') ?? fresh;
  }
  // A room's "?" (roomHelp) that was redrawn while the help was open: the new "?" for the same section gets focus.
  const fromHelp = panelFrom?.isConnected ? null : panelFrom?.dataset?.help;
  if (fromHelp) panelFrom = document.querySelector(`.room-help[data-help="${CSS.escape(fromHelp)}"]`);
  if (!keepFocus && panelFrom?.isConnected) panelFrom.focus();
  panelFrom = null;
  if (typeof placeOptionMenu === 'function') placeOptionMenu();
  if (typeof syncRoute === 'function') syncRoute();
}
/** The fetches of details on their way: the card id, and { version }, the state version the board had when it asked. */
const detailsAsked = new Map();
/**
 * Fetches what the card data does not carry (the mission, the branch, what the task will run with). Called when a card
 * is opened, when the open card's state version changes (api.js update) and after a write. One call at a time per card and
 * version; a later call wins, so an answer read before a write never replaces the one after it. A failed fetch keeps
 * the details the card has, so an open form does not lose its fields; the next version asks again. The redraw keeps an
 * open form's values (t.taskForm.values).
 */
async function getDetails(id) {
  if (detailsAsked.get(id)?.version === t.version) return;
  const asked = { version: t.version };
  detailsAsked.set(id, asked);
  let d;
  try {
    d = await api(`/api/task?id=${encodeURIComponent(id)}`);
  } catch (e) {
    d = t.details.get(id) ?? { error: e.message };
  }
  if (detailsAsked.get(id) !== asked) return;
  detailsAsked.delete(id);
  t.details.set(id, d);
  if (t.selected === id) drawPanel();
}

function facts(dt, dd) {
  if (dd == null || dd === '' || (Array.isArray(dd) && !dd.length)) return [];
  return [el('dt', { text: dt }), el('dd', null, dd)];
}
/**
 * A task's source, with an https address of an issue service as a link. Anyone who adds a task writes its source, so any other
 * address stays text.
 */
function sourceLinks(source) {
  const services = /^(?:linear\.app|github\.com|[a-z0-9-]+\.atlassian\.net)$/;
  return String(source)
    .split(/(https:\/\/[^\s"<>]*[^\s"<>.,;:)])/)
    .map((part, i) => {
      const u = i % 2 && URL.canParse(part) ? new URL(part) : null;
      if (!u || u.username || u.password || u.port || !services.test(u.hostname)) return part;
      return el('a', { class: 'issue-link', href: u.href, target: '_blank', rel: 'noopener noreferrer', text: part });
    });
}
/**
 * FLOW-SHOW-1: a delivery that was split (lib/partialSplit.js) closed its task as done and made a rest task with
 * split_from. The original names the rest until that is done; the rest names its original.
 */
function splitFacts(k, idButton) {
  const rest = [...t.perId.values()].filter((x) => x.k.split_from === k.id && x.k.status !== 'done');
  return [
    ...facts('Split', rest.length ? ['Partly delivered, the rest is ', rest.map((x, i) => [i ? ', ' : null, idButton(x.k.id)])] : null),
    ...facts('Split', k.split_from ? ['The rest of ', idButton(k.split_from)] : null),
  ];
}
const fileCode = (text) => window.QueueEditorLink?.code(text) ?? el('code', { text });
const list2 = (values, code) =>
  el(
    'ul',
    null,
    values.map((v) => el('li', null, code ? fileCode(v) : v)),
  );

/** The title of an area (oid) from the board, "Without area" for without-area, or null when the card has no area. */
function areaTitle(oid) {
  if (!oid) return null;
  if (oid === 'without-area') return 'Without area';
  return (t.data?.areas ?? []).find((o) => o.oid === oid)?.title ?? oid;
}

/**
 * "Placement" in the detail panel for a card in the queue: the focus step (or why it is outside), the place
 * among the ready ones in the step, who dragged it along, and the points with the formula (queueLogic.scoreParts, same numbers the
 * queue uses).
 */
function placementFacts(k, idButton) {
  const pl = k.space;
  const f = t.data.focus;
  let stage;
  if (k.parked) stage = 'On hold (not ranked until the wait is over)';
  else if (!f?.active) stage = 'No focus (the whole queue is ranked by score)';
  else if (pl.step == null)
    stage = pl.out
      ? pl.reason
        ? reasonInWords(pl.reason)
        : 'Outside focus: waiting until focus is done'
      : 'Outside focus (fills available capacity after the focus steps)';
  else stage = `Step ${pl.step + 1} ${f.stage?.[pl.step]?.title ?? ''}`.trim();
  if (pl.nr && pl.by)
    stage += ` · no. ${pl.nr} of ${pl.by} ready ${f?.active && pl.step != null ? 'in the step' : 'here'}`;
  const sd = k.score_parts;
  const counts = (x) => String(Math.round(x * 100) / 100);
  const formula = sd
    ? `${counts(sd.score)} = value ${sd.value} / ${sd.minutes} min × 100 × unlocks (1 + 0.25 × ${sd.unlocks}) × ` +
      `age (1 + 0.02 × ${counts(Math.min(sd.days, 14))} d)` +
      // Ownership contention (logic/ranking.js scoreParts): other open tasks own the same files.
      (sd.contended && sd.hot_factor !== 1
        ? ` × contended files ${counts(sd.hot_factor)} (${sd.contended} other task(s) own the same files; ` +
          `${sd.hot_factor > 1 ? 'short, frees them sooner' : 'long, holds them'})`
        : '') +
      (sd.bonus
        ? ` ${sd.bonus > 0 ? '+' : '−'} ${Math.abs(sd.bonus)} (the task's bonus)`
        : '') +
      (sd.project_bonus
        ? ` ${sd.project_bonus > 0 ? '+' : '−'} ${Math.abs(sd.project_bonus)} (the project's bonus)`
        : '')
    : String(k.score ?? '?');
  // One flat list of dt/dd: el() flattens only one level, so a list of facts() lists would show up as
  // "[object HTMLElement]" in the panel.
  return [
    ...facts('Placement', stage),
    ...facts('Pulled along by', pl.dragged_by ? idButton(pl.dragged_by) : null),
    ...facts(
      'Score',
      el('span', { text: formula, title: 'Higher score is started first within the same step.' }),
    ),
  ];
}

// ---- What the task is about (B14) ----
// The panel opens with a short summary of the mission under the title, so the owner sees what the task is about
// before the actions and the technical facts. The rule, in order:
//   1. the first paragraph under a heading that names the purpose (What and why, Why, Goal, Purpose, Background,
//      Summary, About, and the Norwegian Hva og hvorfor, Hvorfor, Mål, Formål, Bakgrunn),
//   2. the text of a bold label with such a name ("**Goal:** ..."),
//   3. else the first prose paragraph that is not generated boilerplate: the =====ID===== marker, KEY: value lines
//      (TITLE:, BRANCH:, BLOCK:, CLASS:), headings, bold-label blocks ("**Ownership in the queue:** ..."), code fences
//      and tables are skipped,
//   4. else the first list item.
// The result is clipped at a word boundary to SUMMARY_MAX characters. No text: no summary.
const SUMMARY_MAX = 320;
const SUMMARY_NAME =
  /^(what\b.*\bwhy|why\b|goal|purpose|background|summary|about\b|hva og hvorfor|hvorfor|mål\b|formål|bakgrunn)/i;
/** The mission as blocks: { kind: 'heading' | 'para' | 'item', text }. Code, tables and metadata lines are left out. */
function missionBlocks(text) {
  const lines = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const blocks = [];
  let para = [];
  const end = () => {
    if (para.length) blocks.push({ kind: 'para', text: para.join(' ') });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^```/.test(l)) {
      end();
      while (++i < lines.length && !/^\s*```/.test(lines[i]));
      continue;
    }
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    const item = /^(?:[-*]|\d+[.)])\s+(.*)$/.exec(l);
    // Blank lines, tables, the =====ID===== marker and KEY: value metadata end a paragraph and are not text.
    if (!l || /^\|/.test(l) || /^=+[^=\s]*=+$/.test(l) || /^[A-ZÆØÅ][A-ZÆØÅ0-9 _-]{1,30}:\s/.test(l)) end();
    else if (h) {
      end();
      blocks.push({ kind: 'heading', text: h[1] });
    } else if (item) {
      end();
      blocks.push({ kind: 'item', text: item[1] });
    } else para.push(l);
  }
  end();
  return blocks;
}
/** A paragraph that starts with a bold label ("**Ownership in the queue:** ..."): { label, rest }, else null. */
function boldLabel(text) {
  const m = /^\*\*([^*]+?)\*\*:?\s*(.*)$/.exec(text);
  return m ? { label: m[1].replace(/:$/, '').trim(), rest: m[2].trim() } : null;
}
/** Clips at a word boundary and drops an unclosed `code` span, so the inline markup stays whole. */
function clipSummary(text) {
  let s = text.trim();
  if (s.length <= SUMMARY_MAX) return s;
  s = s.slice(0, SUMMARY_MAX);
  const space = s.lastIndexOf(' ');
  if (space > SUMMARY_MAX / 2) s = s.slice(0, space);
  if ((s.match(/`/g) ?? []).length % 2) s = s.slice(0, s.lastIndexOf('`'));
  return s.replace(/[\s,;:.]+$/, '') + '…';
}
/** The short "what the task is about" for the mission text, or null. */
function missionSummary(text) {
  const blocks = missionBlocks(text);
  const named = (s) => SUMMARY_NAME.test(s.replace(/^\d+[.)]\s*/, '').trim());
  // 1. Under a heading that names the purpose: the block right after it (a paragraph or a list item).
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].kind !== 'heading' || !named(blocks[i].text)) continue;
    const next = blocks[i + 1];
    if (next && next.kind !== 'heading') return clipSummary(next.text);
  }
  // 2. A bold label that names the purpose.
  for (const b of blocks) {
    const bl = b.kind === 'para' ? boldLabel(b.text) : null;
    if (bl?.rest && named(bl.label)) return clipSummary(bl.rest);
  }
  // 3. The first prose paragraph that is not a bold-label block; 4. the first list item.
  const pick =
    blocks.find((b) => b.kind === 'para' && !boldLabel(b.text)) ?? blocks.find((b) => b.kind === 'item');
  return pick ? clipSummary(pick.text) : null;
}

// "Details" (the technical facts) is closed by default; the choice is remembered per viewer (store wraps
// localStorage in try/catch). Without storage the choice holds in memory for the visit.
const PANEL_DETAILS_STORAGE = 'queue-board-panel-details';
let panelDetailsOpen = store.getItem(PANEL_DETAILS_STORAGE) === 'open';

// "History" (roadmap 0ø J5): what happened with the task, oldest first, from /api/task's `history` (lib/taskHistory.js,
// only data that already exists). Closed by default, remembered per viewer like Details. Pure display: no setting.
const PANEL_HISTORY_STORAGE = 'queue-board-panel-history';
let panelHistoryOpen = store.getItem(PANEL_HISTORY_STORAGE) === 'open';

// "Discussion": what was said about the task and what came of it, from /api/task's `discussion` (lib/taskDiscussion.js).
// Closed by default, remembered like History. A text over DISCUSSION_CUT characters is cut, with all of it in the title.
const PANEL_DISCUSSION_STORAGE = 'queue-board-panel-discussion';
const DISCUSSION_CUT = 300;
let panelDiscussionOpen = store.getItem(PANEL_DISCUSSION_STORAGE) === 'open';

// UXD-2: the full mission is folded by default, remembered per viewer like Details. "More" (the rest of the actions)
// and the QA comment box hold their open state for the card on screen, so a redraw (polling) does not close them.
const PANEL_MISSION_STORAGE = 'queue-board-panel-mission';
let panelMissionOpen = store.getItem(PANEL_MISSION_STORAGE) === 'open';
let panelMoreFor = null;
let qaCommentFor = null;
// The QA deviation text being written, kept across redraws (polling) for the card in qaCommentFor.
let qaDraft = '';
// The card qaDraft was written for, so closing and reopening the box on that card keeps the text.
let qaDraftFor = null;

/** The short status word for the header pill (the long one is its tooltip). */
function statusWord(k, col) {
  if (col === 'blocked') return 'Blocked';
  if (k.batched) return 'Batch queue';
  return (
    {
      waiting: k.ready ? 'Ready now' : 'Waiting',
      proposed: 'Proposed',
      running: 'Running',
      picked: 'Picked',
      external: 'Outside the queue',
      review: 'In review',
      done: 'Built',
    }[k.status] ?? k.status
  );
}

/**
 * (1) The header's second line: the status pill, the project and feature, the size, and the plan entry and GitHub
 * issue as links. Only what the task has; the long status text is the pill's tooltip.
 */
function panelMeta(k, col, p, status) {
  const sized = (k.status === 'proposed' || k.class === 'D' || k.class === 'D+') && k.content_min == null;
  const issue = k.issue && /^https:\/\/github\.com\//.test(k.issue.url) ? k.issue : null;
  return el(
    'p',
    { class: 'panel-meta' },
    el('span', { class: `badge panel-status${col === 'blocked' ? ' tone-warn' : ''}`, text: statusWord(k, col), title: status }),
    ' ',
    el('span', { class: 'panel-project', text: [p?.title ?? k.project, k.feature].filter(Boolean).join(' · ') }),
    ' · ',
    el('span', {
      class: 'panel-size',
      text: `${k.class ? `${k.class} · ` : ''}${sized ? 'size not set' : `${k.estimate} min`}`,
      title: sized ? 'No estimated size set; it counts as 30 min until you set it (Edit)' : 'Estimated work minutes for an agent, not wall-clock time',
    }),
    // The plan entry: a click switches to Plans with the entry open.
    k.plan ? ' ' : null,
    k.plan
      ? el('button', {
          type: 'button',
          class: 'badge plan-entry-badge',
          text: k.plan,
          'aria-label': ['Plan entry', k.plan, window.QueuePlans?.title(k.plan)].filter(Boolean).join(' '),
          title: `Plan entry ${k.plan}: open in Plans`,
          onclick: () => {
            closePanel();
            window.QueuePlans?.openEntry(k.plan);
          },
        })
      : null,
    // The GitHub issue (GH-2): a real link, opening in a new tab. The URL comes from the server (lib/issueLink.js
    // issueView, the stored repo and number), never from issue text; only github.com is drawn.
    issue ? ' ' : null,
    issue
      ? el('a', {
          class: 'issue-link',
          href: issue.url,
          target: '_blank',
          rel: 'noopener noreferrer',
          text: `${issue.label} on GitHub`,
        })
      : null,
  );
}

/**
 * "Waiting on" in the blockers part: each owner question as a link that opens it in Decisions (its key there is
 * decide:<question id>), with the question text. Plain text: a resolved one, and one whose answer still holds the merge
 * (`held`: why, and the commands that end it), since Decisions lists only open ones.
 */
function waitingOnLinks(k, spText) {
  const all = [...(k.waiting_on ?? []), ...(k.merge_waiting_on ?? []).map((v) => ({ ...v, beforeMerge: true }))];
  if (!all.length) return null;
  return el(
    'ul',
    null,
    all.map((v) => {
      const text = `${v.sp}${v.beforeMerge ? ' (before merge)' : ''}${v.resolved ? ' (resolved)' : ''}` + (v.held ? `: ${v.held}` : spText.get(v.sp) ? `: ${spText.get(v.sp)}` : '');
      return el(
        'li',
        null,
        v.resolved || v.held
          ? text
          : el('button', {
              type: 'button',
              class: 'link-button',
              text,
              title: 'Open the question in Decisions',
              onclick: () => openDecisions(`decide:${v.sp}`),
            }),
      );
    }),
  );
}

/** G-8: the open review items (k.review_items, one line each) and the merge conflict's files (k.merge_conflict). */
function reviewFacts(k) {
  const items = Array.isArray(k.review_items) ? k.review_items.map(String) : [];
  const files = Array.isArray(k.merge_conflict?.files) ? k.merge_conflict.files.map(String) : [];
  return facts('Merge conflict', k.merge_conflict ? (files.length ? list2(files, true) : 'The merge conflicted') : null).concat(
    facts('Review items', items.length ? list2(items) : null),
    // The wiring spec's open items, read-only (ravenseat wiring <id> <item> --commit <sha> or --reject closes one).
    facts('Open wiring', k.wiring_open?.length ? list2(k.wiring_open) : null),
  );
}

/**
 * Whether the panel says this blocker line in a place of its own: a parking under "On hold", a question under "Waiting
 * on", the owner's hold and the open block beside their buttons (holdBlockActions, which has none for secret-found). Then
 * "Blockers" leaves it out.
 */
function saidElsewhere(k, blocker) {
  const b = String(blocker);
  return (
    (!!k.parked && /^parked (by|until) /.test(b)) ||
    (!!k.held && b.startsWith('HELD by ')) ||
    (k.open_block !== 'secret-found' && b.startsWith(`blocked: ${k.open_block} `)) ||
    (k.waiting_on ?? []).some((v) => !v.resolved && b === `waiting on answer: ${v.sp}`)
  );
}

/** The parking for the row named "On hold", so without those words: "Scope freeze", "Until 2026-12-24: Later". */
function parkedFact(parked) {
  const text = holdText({ parked }).replace(/^On hold[:,]? /, '');
  return text[0].toUpperCase() + text.slice(1);
}

/**
 * (2) What stands in the way: waiting on (links to Decisions), the blockers, the checkpoint, the hold, the merge
 * conflict, the open review items and wiring, then the action that clears it (Unhold, Clear block, the QA buttons).
 * Null when nothing stands in the way and there is no such action.
 */
function blockersSection(k, col, spText, active) {
  const blockers = col === 'queue' ? k.blockers.filter((b) => !saidElsewhere(k, b)).map(reasonInWords) : [];
  const rows = [
    ...facts('Waiting on', waitingOnLinks(k, spText)),
    ...facts('Blockers', blockers.length ? list2(blockers) : null),
    // PG-4: the staged plan's checkpoint, the same words as the card's badge tooltip (cards.js checkpointText).
    ...facts('Checkpoint', k.checkpoint ? checkpointText(k.checkpoint) : null),
    // A review card's hold reason is beside Take off hold (review); the owner's hold beside Unhold.
    ...facts('On hold', k.parked && k.status !== 'review' ? parkedFact(k.parked) : null),
    ...reviewFacts(k),
    // PG-5: the sensitive zones the task meets (one line per zone), up here so they are seen before an action, not only
    // in the folded Technical details.
    ...facts('Sensitive zone', k.zone ? list2(k.zone.fact.split('\n')) : null),
  ];
  if (!rows.length && !active.length) return null;
  return el(
    'section',
    { class: 'panel-blockers', 'aria-label': 'Blockers' },
    rows.length ? el('dl', { class: 'facts' }, rows) : null,
    active.length ? el('div', { class: 'actions panel-active' }, active) : null,
  );
}

/** (5) The full mission, folded by default, without the file path in its heading. */
function missionFold(k, d) {
  const box = el(
    'details',
    { class: 'panel-details mission' },
    el('summary', null, 'The mission'),
    d?.mission ? markdown(d.mission.text) : el('p', { class: 'empty', text: d?.error ?? 'Fetching the mission …' }),
  );
  box.open = panelMissionOpen;
  box.addEventListener('toggle', () => {
    panelMissionOpen = box.open;
    store.setItem(PANEL_MISSION_STORAGE, box.open ? 'open' : 'closed');
  });
  return box;
}

/** (6) "Reviews run by hand" in its own fold, closed by default (it is technical: packs, imports and commits). */
function xreviewFold(section) {
  if (!section) return null;
  return el('details', { class: 'panel-details panel-xreview-fold' }, el('summary', null, 'Reviews run by hand'), section);
}

/** "+45 min", "+2 h", "+3 h 10 min", "+2 d 4 h": the time since the step before. */
function historyGap(ms) {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `+${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `+${h} h${min % 60 ? ` ${min % 60} min` : ''}`;
  return `+${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

/** One text of the Discussion as its own line, cut when it is long. Reviewers wrote it, so it is only ever set as text. */
function discussionText(value) {
  const s = String(value ?? '');
  if (!s) return null;
  return s.length > DISCUSSION_CUT ? el('div', { text: `${s.slice(0, DISCUSSION_CUT - 1)}…`, title: s }) : el('div', { text: s });
}

/** The Discussion section for the panel, drawn with the History list's styles. */
function discussionSection(d) {
  const entries = Array.isArray(d?.discussion?.entries) ? d.discussion.entries : [];
  const open = entries.filter((e) => e.outcome === 'open').length;
  let hint = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}${open ? `, ${open} open` : ''}`;
  let empty = entries.length ? null : 'Nothing recorded yet.';
  if (!d) [hint, empty] = ['fetching', 'Fetching the discussion …'];
  else if (d.error) [hint, empty] = ['not read', d.error];
  else if (d.discussion == null) [hint, empty] = ['not read', 'The discussion could not be read.'];
  const body = empty
    ? el('p', { class: 'empty', text: empty })
    : el(
        'ol',
        { class: 'history-list' },
        entries.map((e) =>
          el(
            'li',
            { class: 'history-step' },
            el('time', { datetime: e.time, text: e.time ? localTime(e.time) : 'Time unknown' }),
            el(
              'div',
              { class: 'history-text' },
              el('div', { class: 'panel-details-hint', text: [String(e.kind).replace('-', ' '), e.who].filter(Boolean).join(', ') }),
              discussionText(e.text),
              e.outcome ? discussionText(`Outcome: ${e.outcome}`) : null,
            ),
          ),
        ),
      );
  const box = el(
    'details',
    { class: 'panel-details panel-discussion' },
    el('summary', null, 'Discussion', el('span', { class: 'panel-details-hint', text: hint })),
    body,
  );
  box.open = panelDiscussionOpen;
  box.addEventListener('toggle', () => {
    panelDiscussionOpen = box.open;
    store.setItem(PANEL_DISCUSSION_STORAGE, box.open ? 'open' : 'closed');
  });
  return box;
}

/** The History section for the panel: a <details> with an ordered list, or a line that says why there is none. */
function historySection(d) {
  const h = d?.history;
  const steps = Array.isArray(h?.steps) ? h.steps : [];
  const fails = steps.filter((s) => s.fail).length;
  const hint = !d
    ? 'fetching'
    : h == null
      ? 'not read'
      : `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}${fails ? `, ${fails} failed` : ''}`;
  let body;
  if (!d) body = el('p', { class: 'empty', text: 'Fetching the history …' });
  else if (d.error) body = el('p', { class: 'empty', text: d.error });
  else if (h == null) body = el('p', { class: 'empty', text: 'The history could not be read (the time log or the queue).' });
  else if (!steps.length) body = el('p', { class: 'empty', text: 'Nothing recorded yet.' });
  else
    body = el(
      'ol',
      { class: 'history-list' },
      steps.map((s) =>
        el(
          'li',
          { class: `history-step${s.fail ? ' history-fail' : ''}` },
          el('time', { datetime: s.time, text: localTime(s.time) }),
          el(
            'span',
            { class: 'history-text' },
            // A failure is said in words for a screen reader and drawn with the error colour (never colour alone).
            s.fail ? el('span', { class: 'history-flag', text: 'Failed: ' }) : null,
            String(s.text ?? ''),
          ),
          s.gap_ms ? el('span', { class: 'history-gap', text: historyGap(s.gap_ms) }) : null,
        ),
      ),
    );
  const box = el(
    'details',
    { class: 'panel-details panel-history' },
    el('summary', null, 'History', el('span', { class: 'panel-details-hint', text: hint })),
    body,
  );
  box.open = panelHistoryOpen;
  box.addEventListener('toggle', () => {
    panelHistoryOpen = box.open;
    store.setItem(PANEL_HISTORY_STORAGE, box.open ? 'open' : 'closed');
  });
  return box;
}

// "Reviews run by hand" (XR-1 board view): the task's `ravenseat xreview` runs from /api/task's `xreview`
// (lib/xreview.js runs): packs, imports with their source and H/M/L, and the owner's verdict per finding. Read-only:
// the verdict is set with the judge command shown here, never from the board. Shown only when the task has a run, so
// a task without one carries no empty block. Friction note: pure display, 0 tokens, stops nothing, so no setting.
const XREVIEW_JUDGE = 'ravenseat xreview judge <F-id> accepted|false-positive|duplicate';

/** The block, or null when the task has no pack and no import. */
function xreviewSection(d) {
  const x = d?.xreview;
  const packs = Array.isArray(x?.packs) ? x.packs : [];
  const imports = Array.isArray(x?.imports) ? x.imports : [];
  const findings = Array.isArray(x?.findings) ? x.findings : [];
  if (!packs.length && !imports.length) return null;
  // UXD-2: the short commit (7 characters) on screen, the full one in the tooltip.
  const sha = (s) => el('code', { text: String(s ?? '').slice(0, 7), title: String(s ?? '') });
  const when = (iso) => el('time', { datetime: String(iso ?? ''), text: iso ? localTime(iso) : '?' });
  const sev = (s) => `H ${s?.H ?? 0}, M ${s?.M ?? 0}, L ${s?.L ?? 0}`;
  return el(
    'section',
    { class: 'panel-xreview', 'aria-label': 'Reviews run by hand' },
    el(
      'ul',
      { class: 'history-list' },
      packs.map((p) => el('li', { class: 'history-step' }, when(p.time), el('span', { class: 'history-text' }, 'Package at ', sha(p.sha)))),
      imports.map((i) =>
        el(
          'li',
          { class: 'history-step' },
          when(i.time),
          el('span', { class: 'history-text' }, `Import from ${i.source ?? '?'} at `, sha(i.sha), ': ', el('span', { class: 'xreview-count', text: sev(i.severity) })),
        ),
      ),
    ),
    findings.length
      ? el(
          'ul',
          { class: 'history-list' },
          findings.map((f) =>
            el(
              'li',
              { class: 'history-step xreview-finding' },
              el('span', { class: 'history-gap', text: `${f.id} ${f.severity ?? '?'}` }),
              el(
                'span',
                { class: 'history-text' },
                f.file ? fileCode(`${f.file}${Number.isInteger(f.line) ? `:${f.line}` : ''}`) : null,
                ` ${String(f.excerpt ?? '')}`,
              ),
              el('span', { class: 'history-gap', text: f.verdict ?? 'open' }),
            ),
          ),
        )
      : null,
    el('p', { class: 'panel-details-hint' }, 'Set a verdict: ', el('code', { class: 'xreview-command', text: XREVIEW_JUDGE })),
  );
}

function drawPanel(fresh) {
  const found = t.perId.get(t.selected);
  if (!found) return closePanel();
  // Do not redraw the panel while the owner writes in a field there, or has a select in focus (a redraw closes its list).
  if (
    !fresh &&
    panel.contains(document.activeElement) &&
    /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)
  )
    return;
  // A card in the Blocked column keeps the facts and actions of the column it came from (its `home`).
  const { k } = found;
  const col = found.col === 'blocked' ? (k.home ?? 'queue') : found.col;
  const p = project(k.project);
  const d = t.details.get(k.id);
  const scroll = panel.scrollTop;
  // The redraw replaces every element in the panel, so the one with focus would go and focus fall to the page (the
  // first open of a card redraws when its details arrive, right after Close got focus). Remember it by id, or as the
  // Close button, and give the new one focus after the redraw.
  const had = !fresh && panel.contains(document.activeElement) ? document.activeElement : null;
  const focusAgain = had?.id
    ? `#${CSS.escape(had.id)}`
    : had?.matches?.('.panel-header .button-icon')
      ? '.panel-header .button-icon'
      : null;

  const idButton = (id) => {
    const x = t.perId.get(id);
    return x
      ? el('button', {
          type: 'button',
          class: 'link-button',
          text: `${id} (${x.k.status})`,
          onclick: () => openPanel(id),
        })
      : el('code', { text: id });
  };
  // `<repo>:<id>` (XREPO-DEP-1, lib/crossRepo.js): another repo's task has no card here, so it is a label, with the wait
  // reason from the blocker line ("waiting on repo-b:T-012 (review)") when there is one. A local id never has a colon.
  const repoDep = (id) => {
    const line = (k.blockers ?? []).find((b) => typeof b === 'string' && b.startsWith(`waiting on ${id} (`));
    return el('code', {
      text: line ? line.slice('waiting on '.length) : id,
      title: `A task in the ${id.split(':')[0]} repo's queue, read only`,
    });
  };
  const depends_on = k.depends_on.map((id) => (String(id).includes(':') ? repoDep(String(id)) : idButton(id)));
  // "Unlocks": the direct successors as clickable ids, and the whole chain as numbers.
  const lockState = col !== 'built' ? k.unlocks : null;
  const unlocksOf = lockState
    ? [
        ...lockState.direct.map(idButton),
        el('span', {
          class: 'facts-remark',
          text: `total ${lockState.count} via the chain (${duration(lockState.minutes)} estimated)`,
        }),
      ]
    : null;
  // The question text (from the inbox) for what the card waits on and that is not resolved.
  const spText = new Map((t.data.inbox?.question ?? []).map((s) => [s.sp, s.text]));
  const branch = d?.branch
    ? d.branch.exists
      ? `${d.branch.name}: ${d.branch.commits == null ? 'commits not counted' : `${d.branch.commits} commit(s) ahead ${t.data?.baseBranch ?? 'main'}`}`
      : `${d.branch.name} does not exist yet`
    : d?.error
      ? `could not read (${d.error})`
      : 'fetching …';
  const status = k.batched
    ? 'In batch queue (not started alone; packed into a track with ravenseat batch pack)'
    : ({
        waiting: k.ready ? 'In queue, ready now' : 'In queue, blocked',
        proposed: 'Proposed (must be approved)',
        running: 'Running',
        picked: `Picked by ${k.picked_by ?? '?'}`,
        external: `Work outside queue (${k.external_name ?? '?'})`,
        review: 'Review',
        done: 'Built',
      }[k.status] ?? k.status);

  // B14: the panel reads top down. Title, what the task is about, the actions, the full mission, and the
  // technical facts last in "Details" (closed by default; the summary row keeps the status readable).
  // 2c4: "what the task is about" is the task's own `description` when the author wrote one (from /api/task,
  // lib/taskDescription.js), shown as plain text; otherwise the summary derived from the mission, as before.
  const description = typeof d?.description === 'string' && d.description ? d.description : null;
  const summary = !description && d?.mission ? missionSummary(d.mission.text) : null;
  // The task's own sources (0p2 B5), normalised by the server with taskLinks: { path, anchor, role }.
  const ownSources = Array.isArray(d?.sources) ? d.sources.filter((s) => s && typeof s.path === 'string') : [];
  const details = el(
    'details',
    { class: 'panel-details' },
    el('summary', null, 'Technical details', el('span', { class: 'panel-details-hint', text: 'score, files, branch' })),
    el(
      'dl',
      { class: 'facts' },
      facts(
        'Status',
        `${status}${k.start ? ` · ${age(k.start)}` : ''}${k.old ? ' · old' : ''}` +
          (k.aging ? ' · older than usual for the class' : ''),
      ),
      k.aging ? facts('Age', agingText(k)) : [],
      // UXD-2: project, feature, plan entry and issue are in the header; hold, waiting on, blockers, checkpoint and
      // open wiring in the blockers part; acceptance and dependencies under the summary.
      facts('Visual check', k.visual ? 'Needs a manual visual check after merge (the QA list)' : null),
      // The task's own reading material, narrowing the plan entry: the path, then the anchor and the role as badges.
      // Text only (el with text), so a path or an anchor can never become markup.
      facts(
        'Sources',
        ownSources.length
          ? el(
              'ul',
              { class: 'panel-sources' },
              ownSources.map((s) =>
                el(
                  'li',
                  { class: 'panel-source' },
                  el('code', { text: s.path }),
                  s.anchor ? el('span', { class: 'badge', text: String(s.anchor) }) : null,
                  s.role ? el('span', { class: 'badge', text: String(s.role) }) : null,
                ),
              ),
            )
          : null,
      ),
      facts(
        'Class',
        `${k.class ?? '?'} · value ${k.value} · ${(k.status === 'proposed' || k.class === 'D' || k.class === 'D+') && k.content_min == null ? 'size not set (counts as 30 min; Edit sets it)' : `${k.estimate} min`}${k.domain ? ` · ${k.domain}` : ''}`,
      ),
      col === 'queue' && k.space ? placementFacts(k, idButton) : [],
      col === 'queue' && !k.space
        ? facts(
            'Priority',
            `${k.score}${k.priority_bonus ? ` (bonus ${k.priority_bonus > 0 ? '+' : ''}${k.priority_bonus})` : ''}`,
          )
        : [],
      facts('Area', areaTitle(k.area)),
      facts('Unlocks', unlocksOf),
      facts('Done command', k.done_when ? el('code', { text: k.done_when }) : null),
      // The pre-start plan review (advisory by default) and the riskiest assumption the track tests first.
      facts('Plan review', k.plan_review || null),
      facts('Riskiest assumption', k.risk_first || null),
      facts('Owner files', k.owned_files.length ? list2(k.owned_files, true) : null),
      facts('DB', k.owner_db.length ? list2(k.owner_db, true) : null),
      facts('Branch', branch),
      facts('Cloud', cloudFacts(k)),
      facts('Migrations', k.migr_block),
      facts('QA', k.qa_status ? `${k.qa_status}${k.qa_note ? `: ${k.qa_note}` : ''}` : null),
      facts('Verification', k.verification ? `${k.verification}${k.verification_checks?.length ? ` (${k.verification_checks.join(', ')})` : ''}` : null),
      // Green, but no tests ran (GS-1): which gate and which signal, the same words as the card's tooltip.
      facts('Tests', k.zero_tests ? k.zero_tests.fact : null),
      facts(
        'Source',
        k.source || k.added_by
          ? [k.source ? sourceLinks(k.source) : null, k.source && k.added_by ? ' · ' : null, k.added_by ? `added by ${k.added_by}` : null]
          : null,
      ),
      facts('Remarks', k.remarks.length ? list2(k.remarks) : null),
    ),
  );
  details.open = panelDetailsOpen;
  details.addEventListener('toggle', () => {
    panelDetailsOpen = details.open;
    store.setItem(PANEL_DETAILS_STORAGE, details.open ? 'open' : 'closed');
  });
  const history = historySection(d);
  const xreview = xreviewFold(xreviewSection(d));
  const acts = actionsFor(k, col);
  // (2) What stands in the way, and the one action that clears it (UXD-2: before the action row and the mission).
  const blockers = blockersSection(k, col, spText, acts.active);
  // (4) What the task must deliver and what it builds on, under the short summary.
  const finish = facts('Acceptance', k.acceptance?.length ? list2(k.acceptance) : null).concat(
    splitFacts(k, idButton),
    // FLOW-SHIP-1: merged here, on GitHub, CI passed: each only with a commit that proves it (/api/task's `delivery`).
    facts('Delivery', d?.delivery || null),
    facts('Depends on', depends_on.length ? depends_on : null),
    // The model and effort a waiting task will start with, and where each comes from (/api/task's `run`).
    facts('Runs with', d?.run?.text || null),
  );

  // UXD-2 (owner 17.12), the panel in this order: (1) the header with the status, project, size and links;
  // (2) blockers and the active action; (3) the action row (2-3 main buttons and More); (4) the summary, the
  // acceptance criteria and the dependencies; (5) the full mission, folded; (6) the technical details, folded.
  // replaceChildren writes a null part as the text "null" (seen while the task is fetched, with no description or
  // summary yet), so the parts are put through a list without the empty ones.
  const parts = [
    el(
      'div',
      { class: 'panel-header' },
      el(
        'div',
        null,
        el('span', { class: 'summary-id', text: k.id }),
        el('h2', { id: 'panel-title', text: k.title }),
        panelMeta(k, found.col, p, status),
      ),
      // UX-3: the panel's "?" toggletip (what the panel holds), before Close.
      toggletip('panel.task', { label: 'the task panel' }),
      el(
        'button',
        { type: 'button', class: 'button-icon', 'aria-label': 'Close', onclick: closePanel },
        icon('close'),
      ),
    ),
    blockers,
    acts.row,
    description
      ? el('p', { class: 'panel-summary panel-description', text: description })
      : summary
        ? el('p', { class: 'panel-summary' }, inline(summary))
        : null,
    finish.length ? el('dl', { class: 'facts panel-finish' }, finish) : null,
    missionFold(k, d),
    details,
    discussionSection(d),
    history,
    xreview,
  ];
  panel.replaceChildren(...parts.filter((p) => p != null && p !== false));
  if (focusAgain && !panel.contains(document.activeElement)) panel.querySelector(focusAgain)?.focus({ preventScroll: true });
  panel.scrollTop = scroll;
}

/**
 * G-4: the owner's hold and the open block, each with its reason and the one button that clears it, or null. Only when
 * the field exists, so a card without either gets nothing. Unhold = `ravenseat edit <id> --unhold`, Clear block =
 * `ravenseat unblock <id>` (the board's actions unhold and unblock). A secret-found block is never cleared from here:
 * that stays a terminal step (unblock also clears the scan's record).
 */
function holdBlockActions(k) {
  const parts = [];
  if (k.held)
    parts.push(
      el('p', { class: 'none', text: holdText({ held: k.held }) }),
      el('button', {
        type: 'button',
        class: 'button button-muted',
        text: 'Unhold',
        title: 'Clears the hold: the task can start again (ravenseat edit --unhold).',
        onclick: () => action({ type: 'unhold', id: k.id }, `${k.id}: the hold is cleared`),
      }),
    );
  if (k.open_block && k.open_block !== 'secret-found')
    parts.push(
      el('p', {
        class: 'none',
        text: reasonInWords(k.block ? `blocked by ${k.block.code} for ${k.block.age}${k.block.note ? `: ${k.block.note}` : ''}` : `blocked by ${k.open_block}`),
      }),
      el('button', {
        type: 'button',
        class: 'button button-muted',
        text: 'Clear block',
        title: `Closes the open block ${k.open_block} (ravenseat unblock).`,
        onclick: () => action({ type: 'unblock', id: k.id }, `${k.id}: ${k.open_block} closed`),
      }),
    );
  return parts.length ? parts : null;
}

/**
 * The task's actions (UXD-2): `active` holds what clears a blocker (Unhold, Clear block, the QA buttons; drawn in the
 * blockers part), `row` the action row: 2-3 main buttons, then "More" with the rest (Pick myself, Send to cloud, hold,
 * batch, select, Move to project, and Cancel task last, in the danger style). A proposed card's main button is Approve.
 */
function actionsFor(k, col) {
  const main = [];
  const active = [];
  const notes = [];
  // Behind "More": a fold, closed until clicked; it stays open for this card across redraws (panelMoreFor).
  const box = el('div', { class: 'panel-more-items' });
  // Which company gets the code is part of what is approved, so it stands beside the button.
  if (k.status === 'proposed' && k.routes_line) notes.push(el('p', { class: 'none', 'data-routes': '', text: k.routes_line }));
  if (k.status === 'proposed')
    main.push(
      el('button', {
        type: 'button',
        class: 'button button-filled',
        text: 'Approve',
        title: 'Approve the proposal: it joins the queue and can start (ravenseat approve).',
        onclick: () => action({ type: 'approve', id: k.id }, `${k.id} is approved`),
      }),
    );
  // Edit, Cancel task or Decline, and an open form (waiting and proposed), or the CLI hint (running and review).
  const edit = [].concat(taskEditActions(k) ?? []);
  const buttons = edit.filter((x) => x.tagName === 'BUTTON');
  const forms = edit.filter((x) => x.tagName !== 'BUTTON');
  const [editButton, stopButton] = buttons;
  if (editButton) main.push(editButton);
  // Decline answers a proposal, so it stays beside Approve; Cancel task goes last behind More.
  if (stopButton && k.status === 'proposed') main.push(stopButton);
  if (col === 'queue') {
    main.push(
      el('button', {
        type: 'button',
        class: 'button button-muted',
        text: 'To the top of the queue',
        onclick: () => move({ id: k.id, top: true }, `${k.id} is at the top of the queue`),
      }),
    );
    box.append(pickGroup(k));
    // Send the task to a cloud session (paste the package), and register that it is started there.
    if (k.cloud?.suitable) box.append(cloudGroup(k));
  } else if (k.in_cloud) {
    // The cloud session is done (branch checked with git fetch by queue.mjs cloud done), or is canceled.
    const branch = el('input', {
      id: 'cloud-branch',
      type: 'text',
      autocomplete: 'off',
      placeholder: k.branch,
    });
    // Main: Completed in cloud. Behind More: another branch name, Cancel cloud and the package.
    main.push(
      el('button', {
        type: 'button',
        class: 'button button-filled',
        text: 'Completed in cloud',
        onclick: () =>
          action(
            { type: 'cloud-done', id: k.id, branch: branch.value.trim() || undefined },
            `${k.id} is completed in the cloud and waiting for merge`,
          ),
      }),
    );
    box.append(
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'cloud-branch', text: 'Branch the cloud pushed (empty = ' + k.branch + ')' }),
        branch,
      ),
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: 'Cancel cloud',
        onclick: () =>
          action({ type: 'cloud-cancel', id: k.id }, `${k.id}: the cloud session is aborted, waiting again`),
      }),
    );
    box.append(
      el('button', {
        type: 'button',
        class: 'button button-muted',
        text: 'Copy cloud package',
        onclick: () => copyCloudPackage([k.id]),
      }),
    );
    const field = cloudPackageField([k.id]);
    if (field) box.append(field);
  } else if (k.status === 'picked') {
    main.push(
      el('button', {
        type: 'button',
        class: 'button button-muted',
        text: 'Release',
        onclick: () =>
          action({ type: 'release', id: k.id }, `${k.id} is released and waiting again`),
      }),
    );
  } else if (k.status === 'done' && (k.qa_status === 'waiting' || k.qa_status === 'deviation')) {
    active.push(...qaButtons(k));
  }
  // G-4: the owner's hold and the open block, with Unhold and Clear block (only when there is one).
  const holdBlock = holdBlockActions(k);
  if (holdBlock) active.push(...holdBlock);
  // B21: "Add to focus" / "Remove from focus" in the row ("Add to focus at …" behind More), or what step covers the
  // task as a note (views.js focusActions).
  const inFocus = [].concat(focusActions(k) ?? []);
  for (const x of inFocus) {
    if (x.tagName !== 'BUTTON') notes.push(x);
    else if (x.textContent === 'Add to focus at …') box.append(x);
    else main.push(x);
  }
  // Select and act (same dialog with preview as the selection menu). A review card's hold is a main action.
  const mark = markButtons(k, col);
  if (mark && col === 'review') main.push(...mark);
  else if (mark) box.append(...mark); // the select group: select, chain, feature, hold and the batch queue
  if (MARKABLE_COLUMNS.has(col))
    box.append(
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: 'Move to project …',
        title: 'Move the task to another project or feature. You see the change before it is saved.',
        onclick: () => openBulk('project', [k.id]),
      }),
    );
  // Cancel task and its form last behind More (the button in the danger style); the open Edit form under the row.
  if (stopButton && k.status !== 'proposed') box.append(stopButton);
  for (const x of forms) {
    if (x.classList.contains('task-cli-hint') || (t.taskForm?.mode === 'cancel' && k.status !== 'proposed')) box.append(x);
    else notes.push(x);
  }
  const row = el('div', { class: 'actions panel-actions', 'aria-label': 'Actions' }, main);
  if (box.children.length) {
    const more = el('details', { class: 'panel-more' }, el('summary', { class: 'button button-outline', text: 'More' }), box);
    more.open = panelMoreFor === k.id;
    more.addEventListener('toggle', () => {
      panelMoreFor = more.open ? k.id : null;
    });
    row.append(more);
  }
  row.append(...notes);
  if (!row.children.length && !active.length) row.append(el('p', { class: 'none', text: 'No actions for this status.' }));
  return { active, row: row.children.length ? row : null };
}

/** "Pick myself" behind More: who picks, then Pick (a person takes the task instead of an agent). */
function pickGroup(k) {
  const name = el('input', {
    id: 'pick-name',
    type: 'text',
    value: store.getItem('queue-board-name') ?? '',
    autocomplete: 'off',
  });
  return el(
    'fieldset',
    { class: 'panel-more-group' },
    el('legend', { text: 'Pick myself' }),
    el('div', { class: 'field' }, el('label', { for: 'pick-name', text: 'Who is picking?' }), name),
    el('button', {
      type: 'button',
      class: 'button button-muted',
      text: 'Pick',
      onclick: () => {
        const by = name.value.trim();
        if (!by) return message('Write who is picking.', true);
        store.setItem('queue-board-name', by);
        action({ type: 'pick', id: k.id, by }, `${k.id} is picked by ${by}`);
      },
    }),
  );
}

/** "Send to cloud" behind More: copy the package, the session link (optional), and Started in cloud. */
function cloudGroup(k) {
  const session = el('input', {
    id: 'cloud-session',
    type: 'text',
    autocomplete: 'off',
    placeholder: 'https://claude.ai/code/…',
  });
  return el(
    'fieldset',
    { class: 'panel-more-group' },
    el('legend', { text: 'Send to cloud' }),
    el('button', {
      type: 'button',
      class: 'button button-muted',
      text: 'Copy cloud package',
      onclick: () => copyCloudPackage([k.id]),
    }),
    el('div', { class: 'field' }, el('label', { for: 'cloud-session', text: 'Link to the cloud session (optional)' }), session),
    el('button', {
      type: 'button',
      class: 'button button-muted',
      text: 'Started in cloud',
      onclick: () =>
        action({ type: 'cloud-start', id: k.id, execution: session.value.trim() || undefined }, `${k.id} is started in the cloud`),
    }),
    cloudPackageField([k.id]),
  );
}

/** QA ok, and QA deviation, whose comment box opens on click (qaCommentFor), not before. */
function qaButtons(k) {
  const out = [
    el('button', {
      type: 'button',
      class: 'button button-filled',
      text: 'QA ok',
      title: 'Mark the visual check as passed; the task leaves the QA list',
      onclick: () => action({ type: 'qa-ok', id: k.id }, `${k.id}: QA ok`),
    }),
  ];
  if (k.qa_status !== 'waiting') return out;
  const open = qaCommentFor === k.id;
  out.push(
    el('button', {
      type: 'button',
      class: 'button button-outline',
      id: 'qa-deviation-button',
      text: 'QA deviation',
      'aria-expanded': String(open),
      title: 'Write what is wrong, and where; a fix task is added to the queue',
      onclick: () => {
        // cicd-RV76 (UXD-2 review design L3): closing and opening the box again on the same card keeps the text;
        // only another card starts with an empty box.
        if (!open && qaDraftFor !== k.id) qaDraft = '';
        qaDraftFor = k.id;
        qaCommentFor = open ? null : k.id;
        drawPanel(true);
        // cicd-RV76 (UXD-2 review design#2 L1): after closing, focus goes back to the QA deviation button, not the page.
        panel.querySelector(open ? '#qa-deviation-button' : '#qa-text')?.focus();
      },
    }),
  );
  if (!open) return out;
  const text = el('textarea', { id: 'qa-text', rows: 3 });
  text.value = qaDraft;
  text.addEventListener('input', () => {
    qaDraft = text.value;
  });
  out.push(
    el('div', { class: 'field' }, el('label', { for: 'qa-text', text: 'What is wrong, and where?' }), text),
    el('button', {
      type: 'button',
      class: 'button button-fare',
      text: 'Send QA deviation',
      onclick: () => {
        const s = text.value.trim();
        if (!s) return message('Write what is wrong, and where.', true);
        qaCommentFor = null;
        qaDraft = '';
        action({ type: 'qa-deviation', id: k.id, text: s }, `${k.id}: QA deviation, fix task added to the queue`);
      },
    }),
  );
  return out;
}
