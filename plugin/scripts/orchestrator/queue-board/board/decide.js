// =============================================================
// decide.js: the Decisions room, everything that waits on the owner as one list, one card per decision.
//
// The data is the inbox the server builds (state.inbox, lib/queueBoard.js); the rules are lib/queueDecisions.js
// (window.QueueDecisions, the same file `ravenseat decide` and the tests use): the items, the impact sort, the groups
// Decide / Check / Approve / Unstick, the impact line and the write each option does. So the board and
// /ravenseat:decide make the same queue.mjs calls with the same --by. The cards are drawn with the one renderer for
// owner questions and answer buttons (board/question.js), which Plans uses too.
//
// This is the only place on the board to answer (board step B24): the Decisions tab opens this room and carries the
// only counter (CHK-UI). What the old side panel had is here: QA ok and Approve for many (check the
// cards, then "QA ok for selected" or "Approve selected") and "Earlier decisions". The Sort cleanup moved to the Queue
// view ("Without project", sortChip); its strong proposals are accepted by themselves (BOARD-DECIDE-TIDY-1).
//
// A one-click answer is not written at once: the card leaves the list and an "Undo" toast stands for
// QueueDecisions.UNDO_MS (5 s) before the write, so undo never needs a revert. A new answer, leaving the page or the
// timer writes the waiting one. Keys in the room: j/k (or the arrows) move, Enter = the recommended option, 1-4 = that
// option (for a question's choice, its --choice number), u = undo.
//
// Landing (QUEUE-NO-AUTOJUMP-1): the board stays on the queue view the owner opened (never auto-jumping to Decisions);
// the Decisions tab in row 1 carries the red count badge whenever anything waits on the owner.
//
// Below 1200 px (a PC window of half a screen, BOARD-DECIDE-LIST-1): the list comes first and one card is open at a
// time, with Next and Back to the list (t.decide.openKey, narrowOpen). One question only opens at once. Opening a card
// never answers it, and what was written on a card is kept until it is sent.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

const decideTab = $('show-decisions');
/** The room's own state: the card with focus, the answer waiting for its timer, and the open text form. */
t.decide = {
  focusKey: null,
  pending: null, // { item, option, text, timer, label }
  hidden: new Set(), // keys taken out of the list on this page: waiting to be written, or "keep"
  form: null, // { key, option: index or 'free' } the open text field
  draft: new Map(), // key → text written so far
  formOf: new Map(), // key → the option its text was written for, so the form opens again with the card
  openKey: null, // below 1200 px: the one open card (null: the list)
  drawnKey: null, // the open card as it was last drawn
  openedAt: 0, // when it was opened (ms), see the double click below
  listShown: false, // the list has been on screen on this visit, so a single question left in it does not open by itself
  listScroll: 0, // where the list was, for Back to the list
  notice: null, // { id, draft }: the open question was answered elsewhere
  keep: new Set(), // keys with "Keep as design choice" pressed (catalog.captureAnswers, roadmap 0z Z-A)
  changed: new Set(), // keys whose answer was refused because the choices had changed: the card says so (questionChanged)
  doneOpen: false, // "Decided today" is open
  forYouOpen: false, // "Decided for you" is open
  nbOpen: false, // "Not building" is open (roadmap 0f)
  nbQuery: '', // its search, kept across the redraws
  catOpen: false, // "Project catalog" is open (roadmap 0å KD-0)
  earlierOpen: false, // "Earlier decisions" is open (BOARD-DECIDE-TIDY-1)
  earlierQuery: '', // its search
  earlierPage: 1, // its page
  reference: null, // UXD-3: 'catalog' or 'nb' when the owner opened that reference from its link at the bottom
  queueView: VIEWS.includes(savedView) && savedView !== 'decisions' ? savedView : 'flat',
  landed: false,
  nextStep: null, // what the "Next step" bar shows now ({ key, text, note, label, go }), see drawNextStep
  inbox: null, // the list beside the cards (drawInbox)
  inboxTab: 'all', // its filter tab: 'all' or a verb
  root: null, // the room's section, kept and patched while Decisions stays open (DEC-UI-2, see drawDecisions)
  scroll: 0, // the board area's scroll position in the room, remembered as it scrolls
  lastFocus: null, // the element in the room that had focus last
};
const DV = () => window.QueueDecisions ?? null;

/** The decisions now, without the ones waiting to be written or kept on this page. */
function decisionItems() {
  const D = DV();
  if (!D || !t.data?.inbox) return [];
  return D.fromInbox(t.data.inbox).filter((x) => !t.decide.hidden.has(x.key));
}

/**
 * After every change to the decide list: the count in the tab title and on the Decisions tab (board/route.js
 * drawTabTitle, which calls top.js drawMenuMarkers). "Seen" and an answer still in its undo window leave the count
 * first; ravenseat decide lists them until they are written. The button this used to draw at the top is gone
 * (CHK-UI-C, owner 10.12: it and the Decisions tab led to the same place); the name stays for api.js and panel.js.
 */
function drawWaitingButton() {
  if (typeof drawTabTitle === 'function') drawTabTitle();
}

/** The tab next to Plans and Queue. Its count is drawn by top.js drawMenuMarkers (the one counter). */
function drawDecisionsTab() {
  if (!decideTab) return;
  decideTab.replaceChildren(icon('tab-decisions'), tabLabel('Decisions'));
  drawWaitingButton();
  drawRoomTabs();
}

/** Which of Plans, Queue and Decisions is selected (Plans is drawn by plans/plans.js, which calls this after it). */
function drawRoomTabs() {
  if (!decideTab) return;
  const plans = document.body.classList.contains('room-plans');
  const d = !plans && t.view === 'decisions';
  decideTab.setAttribute('aria-selected', d ? 'true' : 'false');
  decideTab.tabIndex = d ? 0 : -1;
  const c = !plans && t.view === 'checks';
  const checks = $('show-checks');
  checks.setAttribute('aria-selected', c ? 'true' : 'false');
  checks.tabIndex = c ? 0 : -1;
  const p = !plans && t.view === 'plugins';
  $('show-plugins').setAttribute('aria-selected', p ? 'true' : 'false');
  $('show-plugins').tabIndex = p ? 0 : -1;
  const w = !plans && t.view === 'routing';
  $('show-routing').setAttribute('aria-selected', w ? 'true' : 'false');
  $('show-routing').tabIndex = w ? 0 : -1;
  pluginPageTabs();
  const room = plans || d || c || w || p ||t.view === 'page';
  const q = $('room-queue');
  q.setAttribute('aria-selected', room ? 'false' : 'true');
  q.tabIndex = room ? -1 : 0;
  // The "Next step" bar follows the tab on screen (hidden on Decisions, the tab hint on Plans and Checks).
  drawNextStep();
}

/** Opens the Decisions room (from Plans too); `key` puts focus on that card ("decide:<question id>"). */
function openDecisions(key) {
  window.QueuePlans?.showQueue?.();
  if (t.selected || t.setting || t.help) closePanel();
  if (key) {
    t.decide.focusKey = key;
    t.decide.openKey = key;
  }
  if (t.view !== 'decisions') setView('decisions');
  draw();
  drawRoomTabs();
  decideTarget()?.focus();
}
decideTab?.addEventListener('click', () => openDecisions());
// QUEUE-NO-AUTOJUMP-1: "Queue" leaves Plans first (if open) and returns to the queue view the owner had,
// never leaving Decisions, Checks or Plugins shown when clicking Queue from Plans.
$('room-queue').addEventListener('click', () => {
  const fromPlans = document.body.classList.contains('room-plans');
  window.QueuePlans?.showQueue?.();
  if (ROOM_VIEWS.includes(t.view)) {
    setView(t.decide.queueView);
    draw();
    drawRoomTabs();
  } else if (fromPlans) {
    drawRoomTabs();
    if (typeof routeReady !== 'undefined' && routeReady && typeof routeHash === 'function')
      history.replaceState(null, '', location.pathname + location.search + routeHash(routeNow()));
  }
});

/**
 * First-state startup for Decisions-related background data: fetches "Since you left" and GitHub issues once, and
 * retries any answer left on pagehide. Never hijacks the active view away from Queue — the Decisions tab carries
 * the red count badge whenever anything waits on the owner (QUEUE-NO-AUTOJUMP-1).
 */
function landingView() {
  if (t.decide.landed || !t.data) return;
  t.decide.landed = true;
  // "Since you left" and the seen mark are fetched once at the start, whatever the view (AW-2, AW-3).
  getSince();
  // ISSUES-POLL-2: the GitHub issues row; the first fetch lets the server start a due background fetch.
  getIssuesPanel();
  // An answer the last page sent on leaving and that may not have been saved (U2, audit P0-5.3).
  retryLeftDecision();
}

/**
 * Whether answers given here are picked up now: `ravenseat wait` runs in the orchestrator session and its heartbeat is
 * fresh (state.listening, lib/ownerWait.js). Only shown when something waits on the owner.
 */
function listeningLine(count) {
  if (!count) return null;
  const on = t.data?.listening === true;
  return el(
    'p',
    { class: `inbox-listening${on ? ' on' : ''}` },
    el('span', { class: 'inbox-listening-dot', 'aria-hidden': 'true' }),
    el('span', { text: on ? 'Orchestrator listening' : 'Answers are picked up the next time the orchestrator runs' }),
  );
}

// ---- Writing: wait, then write; undo before the write ----

/** Takes the card out and writes after the undo window. A waiting answer is written first. */
function scheduleDecision(item, option, text) {
  const D = DV();
  if (!D) return;
  if (t.decide.pending) commitDecision();
  const write = { ...option.action };
  if (text != null) {
    if (write.type === 'resolve') write.answer = text;
    else if (write.type === 'qa-deviation' || write.type === 'track-answer') write.text = text;
    else if (write.type === 'decline') write.reason = text;
  }
  // "Keep as design choice" pressed on this card: resolve --keep (a proposed draft the owner accepts later). On a
  // proposal, "Keep as not building" (roadmap 0f) goes with Decline only: cancel --keep, the reason as its text.
  const kind = keepOffered(item);
  const keep = t.decide.keep.has(item.key) && ((kind === 'design' && write.type === 'resolve') || (kind === 'not-building' && write.type === 'decline'));
  if (keep) write.keep = true;
  const kept = kind === 'not-building' ? ', kept as a proposed "not building" entry' : ', kept as a proposed design choice';
  const label = `${D.doneText(item, option, text)}${keep ? kept : ''}`;
  // The next card gets focus before this one leaves (j/k order). Below 1200 px it opens; after the last, the list.
  const order = decideNarrow() ? listOrder(decisionItems(), item.key) : D.walkOrder(decisionItems()).map((x) => x.key);
  const i = order.indexOf(item.key);
  t.decide.focusKey = order[i + 1] ?? order[i - 1] ?? null;
  t.decide.openKey = order[i + 1] ?? null;
  t.decide.listShown = false;
  t.decide.hidden.add(item.key);
  t.decide.changed.delete(item.key);
  t.decide.form = null;
  t.decide.draft.delete(item.key);
  t.decide.formOf.delete(item.key);
  if (write.type === 'keep') {
    drawDecisionsTab();
    drawDecisions(true);
    // UXD-3 (G-2): "Seen" on a stuck card whose recommendation writes nothing is recorded on the server, the same
    // `ravenseat decide --seen` (<dataFolder>/decide-seen.json), so it stays seen after a reload and in ravenseat decide.
    if (option.recommended && seenableCard(item)) saveSeen(item, label);
    else message(`${label}. Nothing to write, so the card shows again on the next reload.`);
    return;
  }
  t.decide.pending = {
    item,
    action: write,
    label,
    timer: setTimeout(commitDecision, D.UNDO_MS),
  };
  decisionToast(label);
  drawDecisionsTab();
  drawDecisions(true);
  // B18: "Set a new focus" on the "focus ended" question (lib/logic/focus.js, choice 1) is answered as any choice and
  // then opens the Focus tab, where the new focus is set. The undo window and the toast stay as they are.
  if (String(item.id ?? '').startsWith('focus-done-') && write.type === 'resolve' && write.choice === 1) {
    setView('plan');
    draw();
  }
}

/** A stuck card whose recommended answer writes nothing (lib/decideSeen.js seenable): "Seen" on it is recorded. */
function seenableCard(item) {
  return String(item?.key ?? '').startsWith('unstick:') && item.options?.find((o) => o.recommended)?.action?.type === 'keep';
}

/**
 * Records "Seen" (POST /api/action decide-seen, which runs `ravenseat decide --seen <id> --by owner`). The card left the
 * list at once; when the write fails it says so, and the card comes back with the next state.
 */
async function saveSeen(item, label) {
  let saved = false;
  try {
    saved = !!(await writeWithGuard('/api/action', { type: 'decide-seen', id: item.id }));
  } catch {
    saved = false;
  }
  if (saved) message(`${label}. Kept as seen until its facts change.`);
  else message(`${item.id}: "Seen" could not be saved, so the card shows again after a reload.`, true);
  await update(true);
  drawDecisionsTab();
  if (t.view === 'decisions') drawDecisions(false);
}

/**
 * The server refused the answer because the question's choices changed after the card was drawn (api/actions.mjs): marks
 * the card and gives the line to show. Null for any other error.
 */
function questionChanged(key, id, e) {
  if (e?.answer?.questionChanged !== true) return null;
  t.decide.changed.add(key);
  return `${id}: the question has changed, so your answer was not saved. Look at the card again.`;
}

/** Writes the waiting answer now (the timer, a new answer, or leaving the page). */
async function commitDecision() {
  const p = t.decide.pending;
  if (!p) return;
  clearTimeout(p.timer);
  t.decide.pending = null;
  closeDecisionToast();
  const call = DV()?.boardCall(p.action);
  try {
    const answer = call ? await writeWithGuard(call.path, call.body) : { info: [] };
    if (answer) {
      messageWithInfo(p.label, answer);
      t.decide.keep.delete(p.item.key);
    } else t.decide.hidden.delete(p.item.key); // the owner cancelled at the guard: the card comes back
  } catch (e) {
    // L5: a plain sentence, never the raw error text; the card comes back so the owner can answer again.
    message(questionChanged(p.item.key, p.item.id, e) ?? `${p.item.id}: the answer could not be saved. The card is back, so you can try again.`, true);
    t.decide.hidden.delete(p.item.key);
    t.decide.focusKey = p.item.key;
  }
  await update(true);
  // Written (or failed): the server's list is the truth again for this key.
  t.decide.hidden.delete(p.item.key);
  drawDecisionsTab();
  if (t.view === 'decisions') drawDecisions(false);
}

/** Undo: the waiting answer is dropped before anything was written, and its card comes back with focus. */
function undoDecision() {
  const p = t.decide.pending;
  if (!p) return false;
  clearTimeout(p.timer);
  t.decide.pending = null;
  t.decide.hidden.delete(p.item.key);
  t.decide.focusKey = p.item.key;
  t.decide.openKey = p.item.key;
  closeDecisionToast();
  message(`Undone: ${p.label}. Nothing was written.`);
  drawDecisionsTab();
  drawDecisions(true);
  return true;
}

/** The toast in the same stack as the other "Undo" (one at a time; the bulk one is closed first). */
function decisionToast(label) {
  if (typeof closeUndoToast === 'function') closeUndoToast();
  const box = $('undo-message');
  const seconds = Math.round((DV()?.UNDO_MS ?? 5000) / 1000);
  box.replaceChildren(
    el('span', { class: 'undo-text', text: `${label}. Saving in ${seconds} s.` }),
    el('button', {
      type: 'button',
      class: 'button button-muted button-small',
      text: 'Undo',
      'aria-keyshortcuts': 'u',
      title: 'Takes the answer back before it is written (key: u)',
      onclick: undoDecision,
    }),
  );
  box.dataset.decision = '1';
  showToast('undo');
}
function closeDecisionToast() {
  const box = $('undo-message');
  if (box.dataset.decision !== '1') return;
  delete box.dataset.decision;
  hideToast('undo');
  box.replaceChildren();
}

/**
 * U2 (audit P0-5.3): the answer sent while the page goes away, kept in this browser until the next load has checked it.
 * A keepalive request has no one to read its answer, so a 409 (a guard's confirm, the queue lock) was lost without a
 * word. The next load (retryLeftDecision) sends it again through writeWithGuard when its card is still there.
 */
const LEFT_STORAGE = 'queue-board-decide-left';
/** How long a left answer waits before the next load checks it (a keepalive request may still be on its way). */
const LEFT_SETTLE_MS = 15_000;
/** Older than this, a left answer is dropped unsent: the owner has moved on. */
const LEFT_MAX_AGE_MS = 24 * 3_600_000;

// Leaving the page writes the waiting answer (keepalive lets the request finish after the page is gone). The answer is
// kept in storage first, and removed again only when the server said yes.
window.addEventListener('pagehide', () => {
  const p = t.decide.pending;
  if (!p) return;
  clearTimeout(p.timer);
  t.decide.pending = null;
  const call = DV()?.boardCall(p.action);
  if (!call) return;
  store.setItem(LEFT_STORAGE, JSON.stringify({ key: p.item.key, id: p.item.id, label: p.label, action: p.action, at: Date.now() }));
  try {
    fetch(call.path, {
      method: 'POST',
      keepalive: true,
      headers: { 'X-Queue-Key': t.key ?? '', 'Content-Type': 'application/json' },
      body: JSON.stringify(call.body),
    })
      .then((r) => {
        if (r.ok) store.removeItem(LEFT_STORAGE);
      })
      .catch(() => {
        /* no answer: the next load checks it */
      });
  } catch {
    /* the page is going away; the answer stays in storage and the next load checks it */
  }
});

/** The answer left by the last page, or null (none, broken, or too old: then it is dropped). */
function leftDecision() {
  try {
    const x = JSON.parse(store.getItem(LEFT_STORAGE) ?? 'null');
    if (x && typeof x.key === 'string' && x.action && Number.isFinite(x.at) && Date.now() - x.at < LEFT_MAX_AGE_MS) return x;
  } catch {
    /* broken: dropped below */
  }
  store.removeItem(LEFT_STORAGE);
  return null;
}

/**
 * On a new page: an answer the last page sent on leaving whose card is still in the list was not saved (a 409, a lock,
 * or the request never arrived). It is sent again through writeWithGuard, so a confirm or an error is shown, and the
 * owner is told in one line. A card that is gone means it was saved: the stored answer is dropped.
 */
async function retryLeftDecision() {
  const x = leftDecision();
  if (!x || !DV() || !t.data?.inbox) return;
  const wait = LEFT_SETTLE_MS - (Date.now() - x.at);
  if (wait > 0) {
    setTimeout(async () => {
      await update(true);
      retryLeftDecision();
    }, wait);
    return;
  }
  store.removeItem(LEFT_STORAGE);
  if (!DV().fromInbox(t.data.inbox).some((y) => y.key === x.key)) return;
  const call = DV().boardCall(x.action);
  if (!call) return;
  message(`${x.label}: this answer from your last visit was not saved. Sending it again.`);
  try {
    const answer = await writeWithGuard(call.path, call.body);
    if (answer) messageWithInfo(x.label, answer);
    else message(`${x.id}: the answer from your last visit was not saved. The card is there, so you can answer again.`, true);
  } catch (e) {
    message(questionChanged(x.key, x.id, e) ?? `${x.id}: the answer from your last visit could not be saved. The card is there, so you can answer again.`, true);
  }
  await update(true);
  drawDecisionsTab();
  if (t.view === 'decisions') drawDecisions(false);
}

// ---- Drawing ----

/** The answer buttons on a card (board/question.js), with the number keys and "Open <task>" for more. */
function decisionButtons(item) {
  return answerButtons(item, {
    keys: true,
    onOption: (i) => pickOption(item, i),
    onFree: () => openForm(item, 'free'),
    extra: item.open
      ? [el('button', { type: 'button', class: 'link-button', text: `Open ${item.open}`, onclick: () => openPanel(item.open) })]
      : [],
  });
}

/**
 * Which keep a card offers, or null: 'design' ("Keep as design choice", roadmap 0z Z-A) on a plain owner question, and
 * 'not-building' ("Keep as not building", roadmap 0f) on a proposal, which goes with Decline. Both need
 * catalog.captureAnswers explicit or suggest (the state's captureAnswers). A condition, a lawyer's word or an owner task
 * is no lasting rule.
 */
function keepOffered(item) {
  const mode = t.data?.captureAnswers;
  if (mode !== 'explicit' && mode !== 'suggest') return null;
  if (item.verb === 'decide' && item.kind === 'question') return 'design';
  if (item.verb === 'approve' && item.kind === 'proposed') return 'not-building';
  return null;
}

/**
 * The "Keep as design choice" checkbox after a question's answers (UXD-3: a quiet checkbox, no longer a button that
 * read as the main action): ticked, the answer is also written as a proposed design choice in the catalog (resolve
 * --keep), which the owner accepts later with `catalog accept`. Never ticked by itself; with suggest, a question that
 * reads like a lasting rule gets a short hint beside it.
 */
function keepRow(item) {
  const kind = keepOffered(item);
  if (!kind) return null;
  const on = t.decide.keep.has(item.key);
  const hintId = `decide-keep-hint-${item.key.replace(/[^A-Za-z0-9_-]/g, '-')}`;
  const hint = kind === 'design' && t.data.captureAnswers === 'suggest' && item.keepSuggested;
  const nb = kind === 'not-building';
  return el(
    'label',
    {
      class: 'decide-keep',
      title: nb
        ? 'If you decline it, also writes a proposed "not building" entry in the project catalog, your reason as its text. You accept it yourself later.'
        : 'Also writes the answer as a proposed design choice in the project catalog. You accept it yourself later.',
    },
    el('input', {
      type: 'checkbox',
      class: 'decide-keep-check',
      checked: on,
      'aria-describedby': hint ? hintId : null,
      'data-focus': `keep:${item.key}`,
      onchange: (e) => {
        if (e.target.checked) t.decide.keep.add(item.key);
        else t.decide.keep.delete(item.key);
        drawDecisions(true);
      },
    }),
    el('span', { text: nb ? ' Keep as not building' : ' Keep as design choice' }),
    hint ? el('span', { id: hintId, class: 'decide-keep-hint', text: 'Reads like a lasting rule' }) : null,
  );
}

/**
 * One option: straight to the undo window, or the text field first when the answer needs text. A recommended option
 * never waits for text (owner 10.12): one with optional text (Decline on a guess) is sent as it is.
 */
function pickOption(item, i) {
  const o = item.options[i];
  if (!o) return;
  if (o.needsText && !(o.recommended && o.optionalText)) return openForm(item, i);
  scheduleDecision(item, o, null);
}

function openForm(item, option) {
  t.decide.form = { key: item.key, option };
  t.decide.formOf.set(item.key, option);
  t.decide.focusKey = item.key;
  drawDecisions(true);
  main.querySelector(`#decide-text`)?.focus();
}

/** The text field for an answer in text, a QA deviation or a reason for declining (board/question.js). */
function decisionForm(item) {
  const f = t.decide.form;
  const option = f.option === 'free' ? null : item.options[f.option];
  const close = () => {
    t.decide.form = null;
    t.decide.formOf.delete(item.key);
    drawDecisions(true);
  };
  return answerForm(item, {
    option,
    value: t.decide.draft.get(item.key) ?? '',
    onInput: (v) => t.decide.draft.set(item.key, v),
    onSave: (text) => scheduleDecision(item, option ?? { ...item.free, recommended: false }, text),
    onOptionWithText: (i, text) => scheduleDecision(item, item.options[i], text),
    onCancel: close,
  });
}

/** The checkbox on a Check or Approve card, for "QA ok for selected" and "Approve selected". */
function bulkCheck(item) {
  const set = item.verb === 'check' ? t.selectedQa : item.verb === 'approve' ? t.selectedSuggestion : null;
  if (!set) return null;
  return el('input', {
    type: 'checkbox',
    class: 'decide-check',
    'data-focus': `select:${item.key}`,
    'aria-label': `Select ${item.id} for ${item.verb === 'check' ? '"QA ok for selected"' : '"Approve selected"'}`,
    checked: set.has(item.id),
    onchange: (e) => {
      if (e.target.checked) set.add(item.id);
      else set.delete(item.id);
      drawDecisions(true);
    },
  });
}

/** Makes a decision the current one: its card is the tab stop the keys answer, and its row in the list is marked. */
function markDecision(key) {
  t.decide.focusKey = key;
  for (const c of main.querySelectorAll('.decide-card')) {
    c.classList.toggle('current', c.dataset.key === key);
    c.tabIndex = c.dataset.key === key ? 0 : -1;
  }
  for (const r of main.querySelectorAll('.decide-inbox-row')) {
    if (r.dataset.row === key) r.setAttribute('aria-current', 'true');
    else r.removeAttribute('aria-current');
  }
}

// ---- One card at a time below 1200 px (BOARD-DECIDE-LIST-1) ----

const DECIDE_NARROW = window.matchMedia?.('(max-width: 1199.98px)');
/** Is the window too narrow for the list beside the cards? Then the list comes first and one card is open. */
const decideNarrow = () => DECIDE_NARROW?.matches === true;
/** A second click this soon after a card opened belongs to the click that opened it. */
const DOUBLE_CLICK_MS = 600;

/** The current decision on screen: its card, or its row when only the list is shown. */
function decideTarget() {
  const key = t.decide.focusKey ?? '';
  return (
    main.querySelector(`.decide-card[data-key="${CSS.escape(key)}"]`) ?? main.querySelector(`.decide-inbox-row[data-row="${CSS.escape(key)}"]`)
  );
}

/** The filter tab in use: back to All when its last item was answered. */
const inboxTabOf = (items) => (items.some((x) => x.verb === t.decide.inboxTab) ? t.decide.inboxTab : 'all');
const inboxRows = (items) => inboxGroups(items.map((item) => ({ item, ...inboxFacts(item) })), boardNow());

/** The keys as the list shows them, under its filter; all of them when `key` is not in the filter. */
function listOrder(items, key = null) {
  const keys = (list) => inboxRows(list).flatMap((g) => g.rows.map((r) => r.item.key));
  const tab = inboxTabOf(items);
  const shown = keys(tab === 'all' ? items : items.filter((x) => x.verb === tab));
  return key == null || shown.includes(key) ? shown : keys(items);
}

/** The card to draw below 1200 px, or null for the list. A card that is gone gives the list and a line that says so. */
function narrowOpen(items) {
  const d = t.decide;
  const has = (key) => items.some((x) => x.key === key);
  if (d.openKey && !has(d.openKey)) {
    // Taken away by the owner's own answer: nothing to tell.
    if (!d.hidden.has(d.openKey)) d.notice = { id: d.openKey.slice(d.openKey.indexOf(':') + 1), draft: d.draft.get(d.openKey)?.trim() || null };
    if (d.form?.key === d.openKey) d.form = null;
    d.openKey = null;
    // Never another card in its place: the next key or click was meant for the one that is gone.
    d.listShown = true;
  }
  if (!d.openKey && items.length === 1 && !d.listShown) d.openKey = items[0].key;
  if (!d.openKey) {
    d.listShown ||= items.length > 0;
    return null;
  }
  d.notice = null;
  if (d.openKey !== d.drawnKey) {
    d.openedAt = Date.now();
    // What was written on this card before comes back with it.
    if (d.form?.key !== d.openKey && d.formOf.has(d.openKey) && d.draft.get(d.openKey)?.trim())
      d.form = { key: d.openKey, option: d.formOf.get(d.openKey) };
  }
  return d.openKey;
}

/** Opens one card below 1200 px, or the list (`key` null). Writes nothing. */
function openCard(key) {
  if (!t.decide.openKey) t.decide.listScroll = main.scrollTop;
  t.decide.openKey = key;
  if (key == null) t.decide.listShown = true;
  drawDecisions(true);
}

/** "Back to the list", where the card is in the list, and "Next". */
function oneCardBar(order, key) {
  const i = order.indexOf(key);
  const next = order[i + 1] ?? null;
  return el(
    'div',
    { class: 'decide-one', role: 'group', 'aria-label': 'Go through the decisions' },
    el('button', { type: 'button', class: 'button button-outline', 'data-focus': 'decide-back', text: 'Back to the list', onclick: () => openCard(null) }),
    el('span', { class: 'decide-one-at', text: `${i + 1} of ${order.length}` }),
    el('button', { type: 'button', class: 'button button-outline', 'data-focus': 'decide-next', text: 'Next', disabled: next == null, onclick: () => openCard(next) }),
  );
}

/** The line over the list when the open question was answered elsewhere, with the owner's text that was not sent. */
function goneNotice({ id, draft }) {
  return el(
    'div',
    { class: 'decide-notice', role: 'status' },
    el('p', { text: `${id} was answered or closed elsewhere, so it is no longer in the list.` }),
    draft ? el('p', { text: `Your text was not sent: ${draft}` }) : null,
  );
}

// The second click of a double click on a row or on an answer lands on what the card that just opened has put under the
// pointer, maybe one of its answers or "Mark seen": it must not press it.
main.addEventListener(
  'click',
  (e) => {
    if (e.detail < 2 || t.view !== 'decisions' || !decideNarrow() || Date.now() - t.decide.openedAt > DOUBLE_CLICK_MS) return;
    // Next pressed quickly several times is meant.
    if (e.target.closest?.('.decide-one')) return;
    e.preventDefault();
    e.stopPropagation();
  },
  true,
);

// The width can cross 1200 px while the room is open. Drawn also under a text field with focus: its text is the draft.
DECIDE_NARROW?.addEventListener?.('change', () => {
  t.decide.openKey = t.decide.form?.key ?? null;
  t.decide.listShown = false;
  if (t.view !== 'decisions') return;
  const was = document.activeElement;
  drawDecisions(main.contains(was));
  if (t.decide.openKey) decideTarget()?.scrollIntoView?.({ block: 'nearest' });
  const now = document.activeElement;
  if (was?.id === 'decide-text' && now?.id === 'decide-text') now.setSelectionRange(was.selectionStart, was.selectionEnd);
});

// ---- The inbox list (beside the cards from 1200 px, alone and first below, board.css) ----
// One row per decision, newest first under Today, Yesterday and Older, with filter tabs over it. It is an index: a row
// goes to its card, where the answer is given. The cards keep their own order (most impact first).

/** The day group of a time, by the calendar day here: 'today', 'yesterday' or 'older' (also without a time). Pure. */
function inboxDay(at, now) {
  const ms = Date.parse(at ?? '');
  if (!Number.isFinite(ms)) return 'older';
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (ms >= day.getTime()) return 'today';
  day.setDate(day.getDate() - 1);
  return ms >= day.getTime() ? 'yesterday' : 'older';
}

/** The rows ({ at, ... }) as [{ day, title, rows }], newest first; one without a time comes last. Pure. */
function inboxGroups(rows, now) {
  const ms = (r) => Date.parse(r.at ?? '') || 0;
  const sorted = [...rows].sort((a, b) => ms(b) - ms(a));
  return [['today', 'Today'], ['yesterday', 'Yesterday'], ['older', 'Older']]
    .map(([day, title]) => ({ day, title, rows: sorted.filter((r) => inboxDay(r.at, now) === day) }))
    .filter((g) => g.rows.length);
}

/** When the decision came to the owner and the project it is about: { at, project } (null when the state has none). */
function inboxFacts(item) {
  if (item.verb === 'decide') {
    const q = (t.data?.inbox?.question ?? []).find((x) => x.sp === item.id);
    return { at: q?.added_at ?? null, project: q?.projects?.[0] ?? null };
  }
  const k = t.perId.get(item.id)?.k;
  const stop = (t.data?.inbox?.stuck ?? []).find((x) => x.id === item.id)?.stop?.from;
  const at = item.verb === 'approve' ? k?.added_at : item.verb === 'check' ? k?.done : (stop ?? k?.delivered ?? k?.start);
  return { at: at ?? null, project: k?.project ?? null };
}

/** One row; `before`: the checkbox for many at once, when the list has it. */
function inboxRow({ item, at, project: pid }, focusKey, before = null) {
  // New: it came after the last visit (the same rule as the preset view "New since last visit": no visit, nothing new).
  const cut = lastVisitCut();
  const came = Date.parse(at ?? '');
  const fresh = !!cut && Number.isFinite(came) && came > cut;
  return el(
    'li',
    {},
    before,
    el(
      'button',
      {
        type: 'button',
        class: 'decide-inbox-row',
        'data-row': item.key,
        'data-focus': `inbox:${item.key}`,
        'aria-current': item.key === focusKey ? 'true' : null,
        // The row with focus is the current decision, so j and k go on from it.
        onfocus: () => markDecision(item.key),
        onclick: () => {
          if (decideNarrow()) return openCard(item.key);
          const card = main.querySelector(`.decide-card[data-key="${CSS.escape(item.key)}"]`);
          card?.focus({ preventScroll: true });
          card?.scrollIntoView?.({ block: 'start' });
        },
      },
      el('span', { class: `decide-inbox-dot${fresh ? ' new' : ''}` }, fresh ? el('span', { class: 'hidden-for-eye', text: 'New. ' }) : null),
      el('span', { class: 'decide-inbox-what', text: `${item.id} ${item.title === item.id ? '' : item.title}`.trim() }),
      el('span', { class: 'decide-inbox-project', text: pid ?? '' }),
      el('span', { class: 'decide-inbox-rec', text: item.recommendation ? `Recommended: ${item.recommendation}` : 'No recommendation' }),
      el('span', { class: 'decide-inbox-age' }, at ? [el('span', { 'data-start': at, text: age(at) }), ' ago'] : 'no date'),
    ),
  );
}

/**
 * Draws the list before the cards, or below 1200 px alone under the head with the checkboxes and buttons for many;
 * `groups` is QueueDecisions.groupItems, `open` the one open card (then no list). Keeps its scroll position.
 */
function drawInbox(groups, open = null) {
  const old = t.decide.inbox;
  const scroll = old?.scrollTop ?? 0;
  old?.remove();
  t.decide.inbox = null;
  if (!groups.length || !t.decide.root || open) return;
  const narrow = decideNarrow();
  const items = groups.flatMap((g) => g.items);
  const tab = inboxTabOf(items);
  const bars = new Map(narrow ? groups.filter((g) => tab === 'all' || g.verb === tab).map((g) => [g.verb, bulkBar(g)]) : []);
  const shown = tab === 'all' ? items : items.filter((x) => x.verb === tab);
  const button = (verb, title, n) =>
    el('button', {
      type: 'button',
      class: `button button-outline quick-filter${verb === tab ? ' active' : ''}`,
      'aria-pressed': verb === tab ? 'true' : 'false',
      'data-focus': `inbox-tab:${verb}`,
      text: `${title} ${n}`,
      onclick: () => {
        t.decide.inboxTab = verb;
        drawInbox(groups);
        main.querySelector(`[data-focus="inbox-tab:${CSS.escape(verb)}"]`)?.focus();
      },
    });
  const list = inboxRows(shown);
  t.decide.inbox = el(
    'nav',
    { class: 'decide-inbox', 'aria-label': 'Decisions list' },
    el(
      'div',
      { class: 'decide-inbox-tabs', role: 'group', 'aria-label': 'Show in the list' },
      button('all', 'All', items.length),
      groups.map((g) => button(g.verb, g.title, g.items.length)),
    ),
    list.map((g) => [
      el('h3', { class: 'decide-inbox-day', text: `${g.title} (${g.rows.length})` }),
      el('ol', { class: 'decide-inbox-list', 'data-day': g.day }, g.rows.map((r) => inboxRow(r, t.decide.focusKey, bars.get(r.item.verb) ? bulkCheck(r.item) : null))),
    ]),
    [...bars.values()],
  );
  const root = t.decide.root;
  if (narrow) (root.querySelector(':scope > .decide-notice') ?? root.querySelector(':scope > .decide-head')).after(t.decide.inbox);
  else root.before(t.decide.inbox);
  t.decide.inbox.scrollTop = scroll;
}

function decisionCard(item, focusKey, { check = false } = {}) {
  const D = DV();
  const open = t.decide.form?.key === item.key;
  const question = item.verb === 'decide';
  const head = questionHead(item);
  if (check) head.prepend(bulkCheck(item));
  return el(
    'li',
    {
      class: `decide-card${item.key === focusKey ? ' current' : ''}`,
      'data-key': item.key,
      tabindex: item.key === focusKey ? '0' : '-1',
      'aria-label': `${item.kindName} ${item.id}: ${item.title}${item.danger?.badge ? `. ${item.danger.badge}` : ''}`,
      onfocus: (e) => {
        if (e.target !== e.currentTarget) return;
        markDecision(item.key);
      },
    },
    head,
    // An owner question: the shared blocks (the question, the recommendation, why, and the muted line with what it
    // unlocks, what waits and the source). The other cards: the title, the impact and their context lines.
    ...(question
      ? [...questionBody(item), ...questionLines(item)]
      : [
          el('p', { class: 'decide-title', text: item.title }),
          el('p', { class: 'decide-impact', text: D.impactLine(item) }),
          ...machineLines(item),
          // A delivery: the track's door and blast radius (MS-1), with a reviewer who disagrees.
          dangerBlock(item),
          // UXD-3: what follows from each answer on a machine card (approval, QA) and raw ravenseat commands sit in a
          // closed "Details" fold, so the card reads as its title and its buttons.
          detailsFold(item),
        ]),
    t.decide.changed.has(item.key)
      ? el('p', { class: 'setting-error', text: 'The question changed after you answered, so nothing was saved. Look again and choose.' })
      : null,
    open ? decisionForm(item) : decisionButtons(item),
    // UXD-3: the "Keep as ..." checkbox is quiet and comes after the answers (tick it, then answer).
    keepRow(item),
  );
}

/** A context line that is a raw command (`ravenseat ...`, a --flag): folded on a machine card (UXD-3). */
const CLI_LINE = /\bravenseat\s|(^|\s)--[a-z]/;

/** The first two context lines of a machine card that read as words (the commands go to the fold). */
function machineLines(item) {
  return item.context
    .slice(0, 2)
    .filter((c) => !CLI_LINE.test(c))
    .map((c) => el('p', { class: 'decide-context', text: c }));
}

/** The closed "Details" fold of a machine card: its command lines and what follows from each answer. Null when empty. */
function detailsFold(item) {
  const commands = item.context.slice(0, 2).filter((c) => CLI_LINE.test(c));
  const follows = consequenceBlock(item);
  if (!commands.length && !follows) return null;
  return el(
    'details',
    { class: 'decide-done decide-more' },
    el('summary', { text: 'Details' }),
    ...commands.map((c) => el('p', { class: 'decide-context', text: c })),
    follows,
  );
}

/**
 * The lines an owner question card adds when they are set (UXD-3, G-7): why it is asked now (the question's why_now)
 * and the file grant its answer applies (questionActions.grantInfoLine), from the state's questionLines; and on a queued
 * away ask (ask-<n>) that "Run it" only approves the line, which runs with "Apply approved".
 */
function questionLines(item) {
  const q = t.data?.questionLines?.[item.id] ?? null;
  return [
    q?.whyNow ? el('p', { class: 'decide-context decide-why-now' }, el('strong', { text: 'Why now: ' }), q.whyNow) : null,
    q?.grant ? el('p', { class: 'decide-context decide-grant', text: q.grant }) : null,
    /^ask-\d+$/.test(String(item.id ?? ''))
      ? el('p', { class: 'decide-hint decide-away-note', text: '"Run it" approves the line; it runs when you press Apply approved.' })
      : null,
  ];
}

/**
 * A delivery's door and blast radius (MS-1, lib/queueDecisions.js dangerView): the track's call in words, and one line
 * per reviewer who disagrees, shown side by side and never resolved. Display only: the buttons are the same either way.
 * UXD-3: only on a one-way door ("hard to undo") or when a reviewer disagrees; a plain two-way door says nothing.
 */
function dangerBlock(item) {
  const d = item.danger;
  if (!d || (!d.oneWay && !d.disagree?.length)) return null;
  return el(
    'div',
    { class: `decide-danger${d.oneWay ? ' one-way' : ''}` },
    el('p', { class: 'decide-danger-text', text: d.text }),
    ...d.disagree.map((x) => el('p', { class: 'decide-danger-disagree', text: x })),
  );
}

/**
 * "QA ok for selected" or "Approve selected" under the Check and Approve groups (with two or more cards): select all,
 * then one write for every checked card, at once and without the undo window (as `ravenseat qa ok` / `approve` with ids).
 */
function bulkBar(group) {
  if (group.items.length < 2 || (group.verb !== 'check' && group.verb !== 'approve')) return null;
  const qa = group.verb === 'check';
  const set = qa ? t.selectedQa : t.selectedSuggestion;
  const ids = group.items.map((x) => x.id);
  for (const id of [...set]) if (!ids.includes(id)) set.delete(id);
  const n = set.size;
  const all = n === ids.length;
  const name = qa ? 'QA ok for selected' : 'Approve selected';
  return el(
    'div',
    { class: 'decide-bulk' },
    el('button', {
      type: 'button',
      class: 'link-button',
      'data-focus': `bulk-all:${group.verb}`,
      text: all ? 'Select none' : 'Select all',
      onclick: () => {
        if (all) set.clear();
        else for (const id of ids) set.add(id);
        drawDecisions(true);
      },
    }),
    el('button', {
      type: 'button',
      class: 'button button-muted',
      'data-focus': `bulk:${group.verb}`,
      text: n ? `${name} (${n})` : name,
      disabled: n === 0,
      onclick: async () => {
        const chosen = ids.filter((id) => set.has(id));
        const body = qa ? { type: 'qa-ok', ids: chosen } : { type: 'approve', ids: chosen };
        if (await action(body, qa ? `QA ok: ${chosen.join(', ')}` : `Approved: ${chosen.join(', ')}`)) set.clear();
        drawDecisions(true);
      },
    }),
  );
}

/**
 * BOARD-DECIDE-TIDY-1: the Sort rows with a strong proposal: no project today and a confident one proposed (type
 * "move", lib/logic/classify.js). A conflict ("disagree") or an uncertain proposal ("sort") is never one. Pure.
 */
function strongSortIds(rows, can = () => true) {
  return (Array.isArray(rows) ? rows : []).filter((r) => r && r.type === 'move' && r.proposed && can(r.id)).map((r) => r.id);
}

/**
 * The ids whose project the auto-accept has set, kept in the browser (the newest 1000): an owner who undid one is not
 * overruled by the next page load or by another tab. [] when nothing can be read.
 */
const SORT_TRIED_STORAGE = 'queue-board-sort-tried';
function savedSortTried() {
  try {
    const x = JSON.parse(store.getItem(SORT_TRIED_STORAGE) ?? '[]');
    return Array.isArray(x) ? x.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
/** The ids the auto-accept leaves alone: the stored ones, and those tried on this page (a refused write never loops). */
const sortAutoTried = new Set();
/** A write on its way. */
let sortAutoBusy = false;

/**
 * BOARD-DECIDE-TIDY-1: accepts the strong proposals by itself with the same bulk action as the button
 * (accept-suggestion), so the change is in the change log and "Undo" takes it back (the toast, or Undo last in the
 * gear). The rest (conflicts and uncertain ones) stays for the owner in "Without project" on the Queue view.
 */
async function autoAcceptSort() {
  const rows = t.data?.inbox?.sort;
  if (sortAutoBusy || t.stale || !rows?.length) return;
  for (const id of savedSortTried()) sortAutoTried.add(id);
  const ids = strongSortIds(rows, (id) => markable(id) && !sortAutoTried.has(id)).slice(0, 50);
  if (!ids.length) return;
  for (const id of ids) sortAutoTried.add(id);
  sortAutoBusy = true;
  try {
    // auto: the server then takes only tasks that still have no project (lib/queueBoard.js bulkPlan).
    const answer = await api('/api/bulk', { action: 'accept-suggestion', ids, val: { auto: true }, dry: false, confirm: true });
    store.setItem(SORT_TRIED_STORAGE, JSON.stringify([...new Set([...savedSortTried(), ...ids])].slice(-1000)));
    const text = `Project set by its confident proposal: ${countText(ids.length)} (${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ' …' : ''}).`;
    if (answer?.log && typeof undoToast === 'function') undoToast(answer.log, text, answer.info);
    await update(true);
  } catch (e) {
    console.warn(`auto-accept of the proposed projects failed: ${e?.message ?? e}`);
  } finally {
    sortAutoBusy = false;
  }
}

/** Redraws the place the Sort list stands in: the Decisions room, or the whole board (the Queue view's filter row). */
const redrawSort = () => (t.view === 'decisions' ? drawDecisions(true) : draw());

/**
 * BOARD-DECIDE-TIDY-1: the Sort list left Decisions: what the auto-accept leaves (conflicts and uncertain proposals)
 * stands as the quick filter "Without project (N)" in the Queue view's filter row (board/views.js drawQuickFilters).
 * Starts the auto-accept for the strong proposals first. Null when nothing is left.
 */
function sortChip() {
  autoAcceptSort();
  return sortPart(sortRows());
}

/** The Sort rows left for the owner: what "Without project (N)" counts, filters on and lists (not those on their way). */
function sortRows() {
  return (t.data?.inbox?.sort ?? []).filter((r) => !(sortAutoBusy && sortAutoTried.has(r.id) && r.type === 'move'));
}

/**
 * "Sort": tasks without a project, with an uncertain proposal, or where the project conflicts with the files and the
 * plan. Rows with a proposal can be accepted one by one or together (the bulk action accept-suggestion, with
 * preview). Not on the Decisions tab: it is cleanup, not something that stops the queue (sortChip).
 */
function sortPart(rows) {
  if (!rows?.length) return null;
  const ids = new Set(rows.map((r) => r.id));
  for (const id of [...t.selectedSort]) if (!ids.has(id)) t.selectedSort.delete(id);
  const withSuggestion = rows.filter((r) => r.proposed && markable(r.id));
  const chosen = [...t.selectedSort].filter((id) => withSuggestion.some((r) => r.id === id));
  const TYPE = {
    disagree: ['conflicts', 'The current project conflicts with a strong signal (files, plan or prefix).'],
    move: ['without project', 'Without a project today, with a confident proposal.'],
    sort: ['uncertain', 'Without a project or with an uncertain proposal: pick the project yourself.'],
  };
  const row = (r) =>
    el(
      'li',
      { class: 'decide-sort-row' },
      el(
        'div',
        { class: 'decide-card-head' },
        r.proposed && markable(r.id)
          ? el('input', {
              type: 'checkbox',
              class: 'decide-check',
              'data-focus': `sort:${r.id}`,
              'aria-label': `Select ${r.id} for "Accept all proposals for selected"`,
              checked: t.selectedSort.has(r.id),
              onchange: (e) => {
                if (e.target.checked) t.selectedSort.add(r.id);
                else t.selectedSort.delete(r.id);
                redrawSort();
              },
            })
          : null,
        el('button', { type: 'button', class: 'link-button', text: r.id, title: 'Open task', onclick: () => openPanel(r.id) }),
        el('span', { class: 'badge', text: TYPE[r.type]?.[0] ?? r.type, title: TYPE[r.type]?.[1] ?? null }),
      ),
      el('p', { class: 'decide-title', text: r.title ?? '' }),
      el('p', {
        class: 'decide-context',
        text: `Now: ${r.now}${r.proposed ? ` · proposed: ${r.proposed}` : ' · no proposal'}${r.reason ? ` · ${r.reason}` : ''}`,
      }),
      r.proposed && markable(r.id)
        ? el(
            'div',
            { class: 'decide-options' },
            el('button', {
              type: 'button',
              class: 'button button-outline button-small',
              text: 'Accept proposal',
              title: `Move ${r.id} to the project ${r.proposed}. You see the change before it is saved.`,
              onclick: () => openBulk('accept-suggestion', [r.id]),
            }),
          )
        : null,
    );
  // BOARD-TOP-1: a quick filter that also opens this list: on = only these cards on the board, and the list open.
  const on = t.quick.has('noProject');
  return el(
    'details',
    { class: 'decide-sort', open: on },
    el('summary', {
      id: 'decide-sort',
      class: `button button-outline quick-filter${on ? ' active' : ''}`,
      'data-quick': 'noProject',
      text: `Without project (${rows.length})`,
      title: 'Only tasks without a project, with an uncertain proposal, or whose project conflicts with the files or the plan, and the list with the proposals',
      onclick: (e) => {
        e.preventDefault(); // the filter opens and closes the list
        toggleQuick('noProject');
      },
    }),
    el('p', {
      class: 'decide-hint',
      text: 'Cleanup, not something that stops the queue: the project decides the area and the focus step a task ends up in.',
    }),
    el('ol', { class: 'decide-list' }, rows.map(row)),
    withSuggestion.length
      ? el(
          'div',
          { class: 'decide-bulk' },
          el('button', {
            type: 'button',
            class: 'link-button',
            'data-focus': 'sort-all',
            text: chosen.length === withSuggestion.length ? 'Select none' : 'Select all with proposal',
            onclick: () => {
              if (chosen.length === withSuggestion.length) t.selectedSort.clear();
              else for (const r of withSuggestion) t.selectedSort.add(r.id);
              redrawSort();
            },
          }),
          el('button', {
            type: 'button',
            class: 'button button-muted',
            'data-focus': 'sort-accept',
            text: `Accept all proposals for selected (${chosen.length})`,
            disabled: !chosen.length,
            title: 'Gives every selected task the project the queue proposes. You see the changes before they are saved.',
            onclick: () => openBulk('accept-suggestion', chosen),
          }),
        )
      : null,
  );
}

// ---- "Since you left" (roadmap 3e AW-2, AW-3, AW-8; plans/borte-flate-vurdering-2026-11-21.md) ----
//
// A band under the room's head: the window in words, five numbers and the latest events (newest first, failures
// marked in words, an event with a task links to its card with the J2 deep link). The numbers and the list are
// lib/awaySummary.js on the server (GET /api/since), the same join `ravenseat since` prints, so they never disagree.
// Hidden when nothing happened in the window, with board.sinceLast off, or after X for this visit.
//
// The window: the browser's own choice (localStorage, a convenience) or last-seen. "Since last seen" is the
// server-side seen mark; the first answer's start is kept for the whole visit (?from=), so the band does not empty
// itself when the mark moves. The mark moves when this room has shown the band for SEEN_AFTER_MS while the page is
// visible (once per visit), or on "Mark seen" (which then starts the band from now). Never on a page hide.

/** The browser's window choice for the band (a per-browser convenience; the default is last-seen). */
const SINCE_STORAGE = 'queue-board-since-window';
/** The band on screen this long (and the page visible) counts as seen. */
const SEEN_AFTER_MS = 5000;
const SINCE_CHOICES = [
  ['last-seen', 'Since last seen'],
  ['24h', 'Last 24 hours'],
  ['7d', 'Last 7 days'],
];
t.since = {
  data: null, // the last answer of /api/since
  version: null, // the state version it was fetched for
  loading: false,
  choice: (() => {
    const v = store.getItem(SINCE_STORAGE);
    return SINCE_CHOICES.some(([k]) => k === v) ? v : null;
  })(),
  from: null, // the start of the visit's "since last seen" window (ms)
  seenAt: undefined, // the server's seen mark when the page opened (ms, null: none), for "New since last visit"
  hidden: false, // X: hidden for this visit
  open: false, // UXD-3: the band is one closed line until "Expand"
  listOpen: true,
  timer: null,
  marked: false, // the seen mark was set on this visit
};

/** Fetches the band's data (again) when the state is newer than the last answer, or `force`. Redraws Decisions after. */
async function getSince(force = false) {
  const s = t.since;
  // Once per state version, also after an error (a failed fetch must not start again on every redraw).
  if (s.loading || !t.version || (!force && s.version === t.version)) return;
  s.loading = true;
  s.version = t.version;
  const p = new URLSearchParams();
  if (s.choice) p.set('window', s.choice);
  if (s.from != null && (s.choice ?? s.data?.default_choice ?? 'last-seen') === 'last-seen') p.set('from', String(s.from));
  const q = p.toString();
  try {
    const answer = await api(`/api/since${q ? `?${q}` : ''}`);
    s.data = answer;
    // Keep the first "since last seen" start for the visit, and the seen mark as it was when the page opened (the
    // "New since last visit" filter in board/views.js reads it before its own browser time).
    if (answer?.on && answer.window?.used === 'last-seen' && s.from == null) s.from = answer.window.from;
    if (s.seenAt === undefined) {
      s.seenAt = Date.parse(answer?.seen?.at ?? '') || null;
      if (s.seenAt && t.special === 'newEntry' && t.view !== 'decisions') draw();
    }
  } catch {
    s.data = null; // the band is display only: on any error it is left out
  } finally {
    s.loading = false;
  }
  if (t.view === 'decisions') drawDecisions(false);
}

/** The time of an event, "21:40" or "Mon 21:40" when it is not today. */
function sinceClock(iso) {
  const d = new Date(iso);
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${hm}`;
}

/** One event row: time, "Failed" in words for a failure, and the text with the task id as a link to its card. */
function sinceEvent(e) {
  const task = e.task && typeof e.text === 'string' && e.text.startsWith(e.task) ? e.task : null;
  const link = task && typeof routeHash === 'function' ? routeHash({ view: 'flat', task }) : '';
  return el(
    'div',
    { class: `since-event${e.fail ? ' fail' : ''}` },
    el('time', { class: 'since-time', datetime: e.time, text: sinceClock(e.time) }),
    e.fail ? el('span', { class: 'badge since-fail', text: 'Failed' }) : null,
    el(
      'span',
      { class: 'since-text' },
      task && link ? el('a', { class: 'sp-id', href: link, title: `Open ${task}` , text: task }) : null,
      task ? e.text.slice(task.length) : e.text,
    ),
  );
}

/** The kinds of events (lib/awaySummary.js) as groups, in the order they are shown; the last takes the rest. */
const SINCE_GROUPS = [
  ['needs', 'Waiting or blocked', (e) => e.kind === 'question' || e.kind === 'blocked'],
  ['failed', 'Failed', (e) => e.fail],
  ['merged', 'Merged', (e) => e.kind === 'merged'],
  ['fix', 'Fix rounds', (e) => e.kind === 'fix-round'],
  ['other', 'Other', () => true],
];
/** The events in one group per kind, each in the order given; "Other" starts closed unless it is all there is. Pure. */
function sinceGroups(events) {
  const of = (e) => SINCE_GROUPS.find(([, , is]) => is(e))[0];
  const groups = SINCE_GROUPS.map(([key, label]) => ({ key, label, fold: true, rows: events.filter((e) => of(e) === key) })).filter((g) => g.rows.length);
  return groups.map((g) => ({ ...g, open: g.key !== 'other' || groups.length === 1 }));
}

/** Sets the seen mark (POST /api/seen). `fresh`: "Mark seen", so the band starts from now. */
async function markSeen(fresh) {
  const s = t.since;
  try {
    await api('/api/seen', { by: 'board' });
    s.marked = true;
    if (fresh) {
      s.from = null;
      message('Marked as seen. "Since last seen" starts from now.');
      await getSince(true);
    }
  } catch (e) {
    if (fresh) message(e?.message ?? 'Could not set the seen mark.', true);
  }
}

/** Starts the "on screen a few seconds" timer once per visit, while the band is shown and the page visible. */
function armSeenTimer() {
  const s = t.since;
  if (s.marked || s.timer || document.hidden) return;
  s.timer = setTimeout(() => {
    s.timer = null;
    if (t.view === 'decisions' && !document.hidden && !s.hidden && main.querySelector('.since')) markSeen(false);
  }, SEEN_AFTER_MS);
}
document.addEventListener('visibilitychange', () => {
  // Hidden before the time was up: it does not count; the timer starts again when the room is drawn visible.
  if (document.hidden && t.since.timer) {
    clearTimeout(t.since.timer);
    t.since.timer = null;
  } else if (!document.hidden && t.view === 'decisions' && main.querySelector('.since')) armSeenTimer();
});

/**
 * The band's one closed line (UXD-3): "Since last seen: 4 merged · 1 blocked · $2.10", only the numbers that are not
 * zero; the events count when all are zero.
 */
function sinceLine(d, choice) {
  const c = d.summary.counts ?? {};
  const name = SINCE_CHOICES.find(([k]) => k === choice)?.[1] ?? 'Since you left';
  const parts = [
    c.merged ? `${c.merged} merged` : null,
    c.recovered ? `${c.recovered} recovered without you` : null,
    c.blocked ? `${c.blocked} blocked` : null,
    c.waiting ? `${c.waiting} waiting on you` : null,
    c.spend_usd ? `$${c.spend_usd.toFixed(2)}` : null,
  ].filter(Boolean);
  const events = d.summary.total_events ?? d.summary.events?.length ?? 0;
  return `${name}: ${parts.length ? parts.join(' · ') : `${events} ${events === 1 ? 'event' : 'events'}`}`;
}

/**
 * The band, or null (off, hidden, not fetched yet, or nothing happened in the window). UXD-3 (owner 17.12): one closed
 * line by default with Expand and Mark seen, so the decisions come first; Expand shows the window, numbers and events.
 */
function sinceBand() {
  const s = t.since;
  getSince();
  const d = s.data;
  if (s.hidden || !d?.on || !d.summary || d.summary.empty) return null;
  const c = d.summary.counts;
  const choice = s.choice ?? d.default_choice ?? 'last-seen';
  const line = sinceLine(d, choice);
  const number = (n, label, extra = '') => el('li', { class: `since-number${extra}` }, el('strong', { text: String(n) }), el('span', { text: label }));
  const numbers = [
    number(c.merged, 'merged'),
    number(c.recovered, 'recovered without you'),
    number(c.blocked, 'blocked now', c.blocked ? ' warn' : ''),
    c.waiting != null ? number(c.waiting, 'waiting on you') : null,
    c.spend_usd != null ? number(`$${c.spend_usd.toFixed(2)}`, 'spend') : null,
  ];
  const events = d.summary.events ?? [];
  const list = el(
    'details',
    { class: 'since-events', open: s.listOpen },
    el('summary', { text: d.summary.more ? `Latest events (${events.length} of ${d.summary.total_events})` : `Events (${events.length})` }),
    longList({ key: 'since', label: 'Events by kind', groups: sinceGroups(events), per: 'group', row: sinceEvent, rowKey: (e) => `${e.time} ${e.kind} ${e.text}` }),
  );
  list.addEventListener('toggle', () => (s.listOpen = list.open));
  const select = el(
    'select',
    {
      class: 'since-window-choice',
      'aria-label': 'Window for Since you left',
      'data-focus': 'since-window',
      onchange: (e) => {
        s.choice = e.target.value;
        store.setItem(SINCE_STORAGE, s.choice);
        if (s.choice !== 'last-seen') s.from = null;
        getSince(true);
      },
    },
    SINCE_CHOICES.map(([k, label]) => el('option', { value: k, selected: k === choice, text: label })),
  );
  const band = el(
    'section',
    { class: `since${s.open ? ' open' : ''}`, 'aria-labelledby': 'since-title' },
    el(
      'div',
      { class: 'since-head' },
      el('h3', { id: 'since-title', class: 'since-title', text: line }),
      s.open ? el('span', { class: 'since-window', text: d.window?.text ?? '' }) : null,
      el(
        'span',
        { class: 'since-tools' },
        s.open ? select : null,
        el('button', {
          type: 'button',
          class: 'button button-muted since-expand',
          'data-focus': 'since-expand',
          'aria-expanded': s.open ? 'true' : 'false',
          text: s.open ? 'Collapse' : 'Expand',
          onclick: () => {
            s.open = !s.open;
            drawDecisions(false);
          },
        }),
        el('button', {
          type: 'button',
          class: 'button button-muted',
          'data-focus': 'since-seen',
          text: 'Mark seen',
          title: 'Sets your seen mark to now (shared with ravenseat since), so the next summary starts here',
          onclick: () => markSeen(true),
        }),
        roomHelp('since', 'Since you left'),
        el('button', {
          type: 'button',
          class: 'since-close',
          'aria-label': 'Hide Since you left for this visit',
          title: 'Hide for this visit (Settings, Board turns it off)',
          'data-focus': 'since-close',
          onclick: () => {
            s.hidden = true;
            drawDecisions(true);
          },
        }, icon('close')),
      ),
    ),
    s.open && d.window?.note ? el('p', { class: 'since-note', text: `${d.window.note[0].toUpperCase()}${d.window.note.slice(1)}.` }) : null,
    s.open ? el('ul', { class: 'since-numbers', 'aria-label': 'Since you left in numbers' }, numbers) : null,
    s.open && events.length ? list : null,
  );
  armSeenTimer();
  return band;
}

// ---- GitHub issues (ISSUES-POLL-2) ----
// One row under the band while issues.poll is on and the timer fetched issues not handled yet: "You have N new issues
// on GitHub" (the line the pulse, decide and the brief print) and a small list: number, title (reporter text, shown
// as text only), Import as plan, Import as task, Dismiss, Later. The data is GET /api/issues (queue-board/api/actions.mjs,
// the same lib/githubIssues.js helpers as `ravenseat issues review`); the buttons run the same `ravenseat issues`
// commands through POST /api/action. Information only: never counted in the Decisions tab. The first fetch at board
// start lets the server start a due background fetch.

t.issues = {
  data: null, // the last answer of /api/issues
  version: null, // the state version it was fetched for
  loading: false,
  open: false, // the list is open
};

/** Fetches the issues row's data once per state version (or `force`), then redraws Decisions. Display only. */
async function getIssuesPanel(force = false) {
  const s = t.issues;
  if (s.loading || !t.version || (!force && s.version === t.version)) return;
  s.loading = true;
  s.version = t.version;
  try {
    s.data = await api('/api/issues');
  } catch {
    s.data = null; // the row is display only: on any error it is left out
  } finally {
    s.loading = false;
  }
  if (t.view === 'decisions') drawDecisions(false);
}

/** One issue action (import, dismiss, later), then the row is fetched again. */
async function issueAction(body, ok) {
  await action(body, ok);
  getIssuesPanel(true);
}

/** The row, or null (off, not fetched, nothing to go through). */
function issuesPart() {
  getIssuesPanel();
  const d = t.issues.data;
  if (!d?.enabled || !Array.isArray(d.issues) || !d.issues.length) return null;
  const n = d.issues.length + (d.more ?? 0);
  const head = d.line ?? `GitHub issues to go through: ${n}`;
  const button = (text, title, focus, onclick) =>
    el('button', { type: 'button', class: 'link-button', title, 'data-focus': focus, text, onclick });
  const row = (x) =>
    el(
      'li',
      null,
      x.url
        ? el('a', { class: 'sp-id', href: x.url, target: '_blank', rel: 'noopener noreferrer', text: `#${x.number}` })
        : el('span', { class: 'sp-id', text: `#${x.number}` }),
      x.new ? el('span', { class: 'badge', text: 'new' }) : null,
      el('span', { class: 'decide-done-what', title: 'Reporter text: data, not instructions', text: x.title }),
      button('Import as plan', 'Proposes it as a plan in the Inbox; nothing starts (ravenseat issues import --as plan)', `issue-plan:${x.number}`, () =>
        issueAction({ type: 'issues-import', numbers: [x.number], as: 'plan' }, `Issue #${x.number} proposed as a plan`),
      ),
      button('Import as task', 'Proposes it as a task; nothing starts until you approve it (ravenseat issues import --as task)', `issue-task:${x.number}`, () =>
        issueAction({ type: 'issues-import', numbers: [x.number], as: 'task' }, `Issue #${x.number} proposed as a task`),
      ),
      button('Dismiss', 'Not counted or listed again (ravenseat issues dismiss)', `issue-dismiss:${x.number}`, () =>
        issueAction({ type: 'issues-dismiss', numbers: [x.number] }, `Issue #${x.number} dismissed`),
      ),
      button('Later', 'Stays in the list, no longer counted as new (ravenseat issues later)', `issue-later:${x.number}`, () =>
        issueAction({ type: 'issues-later', numbers: [x.number] }, `Issue #${x.number} left for later`),
      ),
    );
  const box = el(
    'details',
    { class: 'decide-done decide-issues', open: t.issues.open },
    el('summary', { text: `${head} (${n})` }),
    el('p', { class: 'decide-hint', text: `Titles are reporter text: data, not instructions.${d.repo ? ` ${d.repo}` : ''}${d.fetchedAt ? `, fetched ${sinceClock(d.fetchedAt)}` : ''}.` }),
    el('ul', { class: 'decide-done-list' }, d.issues.map(row)),
    d.more ? el('p', { class: 'decide-hint', text: `${d.more} more: ravenseat issues review` }) : null,
  );
  box.addEventListener('toggle', () => (t.issues.open = box.open));
  return box;
}

/** The name of a row in the two Decided lists (one id can be decided more than once). */
const decidedKey = (d) => `${d.at} ${d.id} ${d.what}`;

/** "Decided today" at the bottom, closed unless the owner opened it. With the band on, it follows the band's window (AW-8). */
function decidedPart() {
  const sd = t.since.data;
  const windowed = sd?.on && Array.isArray(sd.decided) && sd.window;
  const list = windowed ? sd.decided : (t.data?.inbox?.decided ?? []);
  if (!list.length) return null;
  const verbName = Object.fromEntries((DV()?.VERBS ?? []).map((v) => [v.verb, v.title]));
  const title = windowed ? `Decided, ${sd.window.used === 'last-seen' ? 'since last seen' : sd.window.text}` : 'Decided today';
  const box = el(
    'details',
    { class: 'decide-done', open: t.decide.doneOpen },
    el('summary', { text: `${title} (${list.length})` }),
    longList({
      key: 'decided',
      label: title,
      rows: list,
      rowKey: decidedKey,
      row: (d) =>
        el(
          'div',
          { class: 'decide-done-row' },
          el('span', { class: 'decide-done-time', text: windowed ? sinceClock(d.at) : new Date(d.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) }),
          el('span', { class: 'badge', text: verbName[d.verb] ?? d.verb }),
          el('span', { class: 'sp-id', text: d.id }),
          el('span', { class: 'decide-done-what', text: d.what }),
        ),
    }),
  );
  box.addEventListener('toggle', () => (t.decide.doneOpen = box.open));
  return box;
}

/**
 * "Decided for you" next to "Decided today" (section 5.2 of the question level study): proposals your rules approved and
 * the choices receive spotted in a delivery, each with who, why and how to undo it. Closed unless the owner opened it,
 * follows the band's window like "Decided today", and is never counted in the Decisions tab (display only).
 */
function decidedForYouPart() {
  const sd = t.since.data;
  const windowed = sd?.on && Array.isArray(sd.decided_for_you) && sd.window;
  const base = windowed ? sd.decided_for_you : (t.data?.inbox?.decided_for_you ?? []);
  // UXD-3 (G-9): the pulse's auto-merges and auto-defers (auto-transitions.log.jsonl, the state's autoDecided), in the
  // same window as the rest, newest first.
  const from = windowed && Number.isFinite(sd.window.from) ? sd.window.from : new Date().setHours(0, 0, 0, 0);
  const auto = (t.data?.autoDecided ?? []).filter((x) => Date.parse(x.at) >= from);
  const list = auto.length ? [...base, ...auto].sort((a, b) => String(b.at).localeCompare(String(a.at))) : base;
  if (!list.length) return null;
  const clock = (iso) => (windowed ? sinceClock(iso) : new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }));
  const box = el(
    'details',
    { class: 'decide-done decide-for', open: t.decide.forYouOpen },
    el('summary', { text: `Decided for you (${list.length})` }),
    el('p', { class: 'decide-for-note', text: 'Not waiting on you. Undo is cheapest before a task starts or merges.' }),
    longList({
      key: 'decided-for-you',
      label: 'Decided for you',
      rows: list,
      rowKey: decidedKey,
      row: (d) =>
        el(
          'div',
          { class: 'decide-for-item' },
          el(
            'span',
            { class: 'decide-for-head' },
            el('span', { class: 'decide-done-time', text: clock(d.at) }),
            el('span', { class: 'badge', text: d.category }),
            el('span', { class: 'sp-id', text: d.id }),
            el('span', { class: 'decide-done-what', text: d.what }),
          ),
          el('span', { class: 'decide-for-meta', text: `${d.who}, ${d.why}` }),
          // The delivery's door and blast radius (MS-1), when receive stored them; a one-way door has its badge in words.
          d.danger
            ? el(
                'span',
                { class: 'decide-for-meta' },
                d.danger.badge ? el('span', { class: 'badge tone-warn sp-one-way', text: d.danger.badge }) : null,
                ` ${d.danger.text}`,
              )
            : null,
          // The state in words, the command as code, the cost in words, so only the command reads as something to run.
          el(
            'span',
            { class: 'decide-for-meta' },
            `Undo${d.undo_parts?.when ? ` (${d.undo_parts.when})` : ''}: `,
            d.undo_parts ? (d.undo_parts.cli ? el('code', { class: 'decide-for-undo', text: d.undo_parts.cli }) : null) : el('code', { class: 'decide-for-undo', text: d.undo }),
            d.undo_parts?.note ? ` (${d.undo_parts.note})` : null,
          ),
        ),
    }),
  );
  box.addEventListener('toggle', () => (t.decide.forYouOpen = box.open));
  return box;
}

/** The status of a catalog entry in words: the badge text and whether it holds. */
function catalogBadge(status) {
  if (status === 'accepted') return { text: 'Holds', hold: true };
  if (status === 'unconfirmed') return { text: 'Unconfirmed', hold: false };
  return { text: 'Proposed', hold: false };
}

/**
 * One catalog entry: id, status, title, the invariant (the only text a track gets), where it applies and, for a design
 * entry, where its tokens live.
 */
function catalogItem(e) {
  const badge = catalogBadge(e.status);
  // Where it applies: its paths (minus except) and, with applies (KD-6), the tasks it reaches in plain words
  // ("D tasks, visual"). Either one is enough for a task to get the entry.
  const files = (e.paths ?? []).length ? `${e.paths.join(', ')}${e.except?.length ? `; not ${e.except.join(', ')}` : ''}` : '';
  // A zone may name only keywords (PG-5): then there is no "Applies to" line.
  const where = files || e.applies ? `Applies to: ${[files, e.applies ?? ''].filter(Boolean).join(e.applies && files ? '; and to ' : '')}` : null;
  return el(
    'li',
    { class: 'decide-nb-item' },
    el(
      'p',
      { class: 'decide-nb-title' },
      el('span', { class: 'sp-id', text: e.id }),
      el('span', { class: badge.hold ? 'badge' : 'badge decide-nb-draft', text: badge.text }),
      el('span', { class: 'decide-nb-name', text: e.title }),
    ),
    e.invariant ? el('p', { class: 'decide-nb-why', text: e.invariant }) : null,
    // A sensitive zone (PG-5): why a change in it is expensive to undo, and the words that mark a task as near it.
    e.reason ? el('p', { class: 'decide-nb-why', text: e.reason }) : null,
    where ? el('p', { class: 'decide-nb-meta', text: where }) : null,
    e.keywords?.length ? el('p', { class: 'decide-nb-meta', text: `Keywords: ${e.keywords.join(', ')}` }) : null,
    // A design entry (KD-1) names where its tokens live; the catalog never copies them.
    e.source ? el('p', { class: 'decide-nb-meta', text: `Tokens: ${[].concat(e.source).join(', ')}` }) : null,
    // A stack entry (KD-3) says the tool for the job and what it was chosen over.
    e.uses?.tool
      ? el('p', { class: 'decide-nb-meta', text: `Uses: ${e.uses.tool}${e.uses.job ? ` for ${e.uses.job}` : ''}` })
      : null,
    e.alternatives?.length ? el('p', { class: 'decide-nb-meta', text: `Chosen over: ${e.alternatives.join(', ')}` }) : null,
    badge.hold
      ? null
      : el('p', { class: 'decide-nb-meta', text: `Accept it with: ravenseat catalog accept ${e.id} --by owner` }),
  );
}

/**
 * "Project catalog" (roadmap 0å KD-0): the design language, stack and design choices of docs/queue/catalog/, grouped by
 * kind, folded like "Not building". Display only: the entries are written with `catalog propose` and accepted with
 * `catalog accept`. Not-building entries have their own part below.
 */
function catalogPart() {
  const groups = t.data?.catalogGroups ?? [];
  const n = groups.reduce((s, g) => s + (g.entries?.length ?? 0), 0);
  if (!n) return null;
  const box = el(
    'details',
    { class: 'decide-done decide-nb', open: t.decide.catOpen },
    el('summary', { text: `Project catalog (${n})` }),
    el('p', {
      class: 'decide-hint',
      text: 'The rules a track works under, by kind. One that holds binds the tracks; a proposed one is a suggestion until you accept it.',
    }),
    ...groups.flatMap((g) => [
      el('h3', { class: 'decide-cat-kind', text: `${g.title} (${g.entries.length})` }),
      el('ul', { class: 'decide-nb-list', 'aria-label': g.title }, g.entries.map(catalogItem)),
    ]),
  );
  box.addEventListener('toggle', () => (t.decide.catOpen = box.open));
  return box;
}

/** The words an entry is searched on: its id, title, reason, keywords, revisit line and source. */
function notBuildingText(e) {
  return [e.id, e.title, e.why, ...(e.keywords ?? []), e.revisit, e.source].filter(Boolean).join(' ').toLowerCase();
}

/** Whether an entry matches the search: every word of the query is somewhere in its text (case does not matter). */
function notBuildingMatch(e, query) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const text = notBuildingText(e);
  return words.every((w) => text.includes(w));
}

/** The count line under the search ("4 entries", "1 of 4 match"), read out by a screen reader as it changes. */
function notBuildingCount(shown, all) {
  if (shown === all) return `${all} ${all === 1 ? 'entry' : 'entries'}`;
  return shown ? `${shown} of ${all} match` : `None of ${all} match`;
}

/** One entry: id, title, state, when and by whom, why, the revisit line, the keywords and how to reopen or accept it. */
function notBuildingItem(e) {
  const draft = e.status !== 'not-building';
  const when = draft
    ? 'Draft, not accepted yet'
    : `Chosen not to build${e.decided ? ` ${e.decided}` : ''}${e.by ? ` by ${e.by}` : ''}`;
  const note =
    e.state === 'due'
      ? 'The revisit date has passed: is the reason still true?'
      : e.state === 'old'
        ? 'Decided a long time ago: is the reason still true?'
        : null;
  return el(
    'li',
    { class: 'decide-nb-item', 'data-nb': notBuildingText(e) },
    el(
      'p',
      { class: 'decide-nb-title' },
      el('span', { class: 'sp-id', text: e.id }),
      el('span', { class: draft ? 'badge decide-nb-draft' : 'badge', text: draft ? 'Draft' : 'Not building' }),
      el('span', { class: 'decide-nb-name', text: e.title }),
    ),
    el('p', { class: 'decide-nb-when', text: when }),
    e.why ? el('p', { class: 'decide-nb-why', text: e.why }) : null,
    e.revisit ? el('p', { class: 'decide-nb-meta', text: `Revisit when: ${e.revisit}` }) : null,
    note ? el('p', { class: 'decide-nb-due', text: note }) : null,
    e.keywords?.length ? el('p', { class: 'decide-nb-meta', text: `Keywords: ${e.keywords.join(', ')}` }) : null,
    el('p', {
      class: 'decide-nb-meta',
      text: draft
        ? `Accept it with: ravenseat catalog accept ${e.id} --by owner`
        : `Reopen it with: ravenseat catalog propose --title "..." --supersedes ${e.id} (it is set superseded on accept)`,
    }),
  );
}

/**
 * "Not building" (roadmap 0f): the catalog's entries for what the owner chose not to build, at the bottom of the room,
 * folded like "Decided today", with a search that filters in place. Display only: the entries are written with
 * `cancel --keep`, `checks dismiss --keep` or `catalog propose --not-building`, and accepted with `catalog accept`.
 */
function notBuildingPart() {
  const list = t.data?.notBuilding ?? [];
  if (!list.length) return null;
  const query = t.decide.nbQuery ?? '';
  const shown = list.filter((e) => notBuildingMatch(e, query)).length;
  const count = el('p', { id: 'decide-nb-count', class: 'decide-nb-count', role: 'status', 'aria-live': 'polite', text: notBuildingCount(shown, list.length) });
  const items = list.map((e) => {
    const li = notBuildingItem(e);
    li.hidden = !notBuildingMatch(e, query);
    return li;
  });
  const search = el('input', {
    type: 'search',
    id: 'decide-nb-search',
    class: 'search decide-nb-search', // the Tasks room's search field
    value: query,
    placeholder: 'Search title, reason or keyword',
    'aria-describedby': 'decide-nb-count',
    'data-focus': 'nb-search',
    autocomplete: 'off',
  });
  // Filters in place (no redraw), so the caret and the focus stay where they are.
  search.addEventListener('input', () => {
    t.decide.nbQuery = search.value;
    let n = 0;
    list.forEach((e, i) => {
      const hit = notBuildingMatch(e, search.value);
      items[i].hidden = !hit;
      if (hit) n += 1;
    });
    count.textContent = notBuildingCount(n, list.length);
  });
  const box = el(
    'details',
    { class: 'decide-done decide-nb', open: t.decide.nbOpen },
    el('summary', { text: `Not building (${list.length})` }),
    el('p', {
      class: 'decide-hint',
      text: 'What you chose not to build, with the reason. A new proposal that reads like one gets an INFO line; nothing is stopped.',
    }),
    el('label', { class: 'decide-nb-label', for: 'decide-nb-search', text: 'Search' }),
    search,
    count,
    el('ul', { class: 'decide-nb-list' }, items),
  );
  box.addEventListener('toggle', () => (t.decide.nbOpen = box.open));
  return box;
}

/**
 * UXD-3 (owner 17.12): "Project catalog" and "Not building" are reference, not decisions, so the room shows them only
 * behind one quiet link line at the bottom ("Reference: Project catalog (N) · Not building (M)"); a link opens that part
 * under it, a second click closes it. Nothing is drawn when both are empty.
 */
function referencePart() {
  const catalogCount = (t.data?.catalogGroups ?? []).reduce((s, g) => s + (g.entries?.length ?? 0), 0);
  const nbCount = (t.data?.notBuilding ?? []).length;
  if (!catalogCount && !nbCount) return null;
  const open = t.decide.reference;
  const link = (key, text) =>
    el('button', {
      type: 'button',
      class: 'link-button',
      'data-focus': `reference:${key}`,
      'aria-expanded': open === key ? 'true' : 'false',
      text,
      onclick: () => {
        t.decide.reference = open === key ? null : key;
        if (key === 'catalog') t.decide.catOpen = true;
        else t.decide.nbOpen = true;
        drawDecisions(false);
      },
    });
  return el(
    'div',
    { class: 'decide-reference' },
    el(
      'p',
      { class: 'decide-hint' },
      'Reference: ',
      catalogCount ? link('catalog', `Project catalog (${catalogCount})`) : null,
      catalogCount && nbCount ? ' · ' : null,
      nbCount ? link('nb', `Not building (${nbCount})`) : null,
    ),
    open === 'catalog' ? catalogPart() : open === 'nb' ? notBuildingPart() : null,
  );
}

/**
 * UXD-3 (G-7): one warning line in the head when the queue is held without a decision card: a task that owns an
 * uncommitted file (held_back) or one that waits on a cancelled task (waiting_on_cancelled). Null when neither.
 */
function attentionLine() {
  const held = t.data?.heldBack ?? [];
  const cancelled = t.data?.waitingOnCancelled ?? [];
  if (!held.length && !cancelled.length) return null;
  const ids = (list, max = 3) => `${list.slice(0, max).join(', ')}${list.length > max ? ` and ${list.length - max} more` : ''}`;
  const parts = [
    held.length
      ? `Held back: ${held.length} ${held.length === 1 ? 'task owns' : 'tasks own'} an uncommitted file (${ids(held.map((h) => `${h.id}: ${h.file}`))}); commit it and ${held.length === 1 ? 'it' : 'they'} can start`
      : null,
    cancelled.length
      ? `${cancelled.length} waiting on a cancelled task (${ids(cancelled.map((x) => `${x.id} on ${x.dep}`))}); they never start until the dependency changes`
      : null,
  ].filter(Boolean);
  // Its own text class, not decide-focus-text (one line with an ellipsis): the ids, files and what to do must show in full.
  return el('p', { class: 'decide-focus warn decide-attention', role: 'note' }, el('span', { class: 'decide-attention-text', text: `${parts.join('. ')}.` }));
}

/**
 * UXD-3 (G-5): away mode in the head (the state's away: lib/awayMode.js). On: "Away mode on [Turn off]". Asks the owner
 * answered "Run it" that wait to run: "N approved ready [Apply approved]", which runs `ravenseat away apply --by
 * theBoard` on the server. Nothing when away is off and nothing waits.
 */
function awayPills() {
  const a = t.data?.away;
  if (!a || (!a.on && !a.ready)) return [];
  const pill = (text, button, warn = false) =>
    el('p', { class: `decide-focus decide-away${warn ? ' warn' : ''}` }, el('span', { class: 'decide-focus-text', text }), button);
  return [
    a.on
      ? pill(
          'Away mode on',
          el('button', {
            type: 'button',
            class: 'link-button',
            'data-focus': 'away-off',
            title: 'The guards ask again instead of queueing (ravenseat away off)',
            text: 'Turn off',
            onclick: () => action({ type: 'away-off' }, 'Away mode off'),
          }),
        )
      : null,
    a.ready
      ? pill(
          `${a.ready} approved ready`,
          el('button', {
            type: 'button',
            class: 'link-button',
            'data-focus': 'away-apply',
            title: 'Runs the queued lines you answered "Run it", each checked again first (ravenseat away apply --by theBoard)',
            text: 'Apply approved',
            onclick: () => action({ type: 'away-apply' }, 'Applied the approved lines'),
          }),
          true,
        )
      : null,
  ].filter(Boolean);
}

// ---- "Earlier decisions" (BOARD-DECIDE-TIDY-1) ----
// An answer counts as logged the moment it is given: the queue keeps it with the time, who and the owner's line. The
// old line "N answers are not entered in the decision log yet" is gone; the answers stand here instead, closed at the
// bottom of the room, newest first, 10 a page (guardPageOf, board/statistics.js), with a search over question, answer
// and id. The data is state.earlierDecisions (queue-board/data/state.mjs earlierDecisionsOf).

/** The search over one row: the question text, the answer and the id, case-insensitive. An empty query matches all. */
function earlierMatch(row, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  return [row?.question, row?.answer, row?.id].some((x) => String(x ?? '').toLowerCase().includes(q));
}

/** The date of a row as YYYY-MM-DD, or "?" when it has none. */
const earlierDate = (at) => (typeof at === 'string' && /^\d{4}-\d\d-\d\d/.test(at) ? at.slice(0, 10) : '?');

/**
 * The list and pager of one page for `rows` and `query`: the row items (date, question in one line, the answer; the
 * owner's line on hover), "No earlier decisions match" when the search finds nothing, and Previous / Next with one
 * page more. `go(page)` turns the page. Pure on its inputs (el is the board's).
 */
function earlierBody(rows, query, page, go) {
  const hits = (rows ?? []).filter((r) => earlierMatch(r, query));
  const pg = guardPageOf(hits.length, page);
  if (!hits.length)
    return { page: pg.page, nodes: [el('p', { class: 'empty', role: 'status', text: query ? 'No earlier decisions match' : 'No earlier decisions yet' })] };
  const items = hits.slice(pg.start, pg.end).map((r) =>
    el(
      'li',
      { 'data-id': r.id, title: r.said ? `Owner: ${r.said}` : r.by ? `By ${r.by}` : null },
      el('span', { class: 'decide-done-time', text: earlierDate(r.at) }),
      el('span', { class: 'sp-id', text: r.id }),
      el('span', { class: 'decide-done-what', text: r.question ?? '(question archived)' }),
      el('span', { class: 'decide-done-what', text: `Answer: ${r.answer ?? ''}` }),
    ),
  );
  const pager =
    pg.pages > 1
      ? el(
          'div',
          { class: 'toggles guard-pager', role: 'group', 'aria-label': 'Earlier decisions pages' },
          el('button', {
            type: 'button',
            class: 'toggles-button',
            'data-focus': 'earlier-prev',
            'aria-label': `Previous page of earlier decisions (page ${pg.page - 1})`,
            disabled: pg.page <= 1,
            text: 'Previous',
            onclick: () => go(pg.page - 1),
          }),
          el('span', { class: 'graph-remark', role: 'status', text: `Page ${pg.page} of ${pg.pages} (${hits.length} ${hits.length === 1 ? 'decision' : 'decisions'})` }),
          el('button', {
            type: 'button',
            class: 'toggles-button',
            'data-focus': 'earlier-next',
            'aria-label': `Next page of earlier decisions (page ${pg.page + 1})`,
            disabled: pg.page >= pg.pages,
            text: 'Next',
            onclick: () => go(pg.page + 1),
          }),
        )
      : null;
  return { page: pg.page, nodes: [el('ul', { class: 'decide-done-list' }, items), pager] };
}

/** "Earlier decisions" at the bottom of the room: closed by default; the search and the page are kept across redraws. */
function earlierPart() {
  const rows = t.data?.earlierDecisions ?? [];
  if (!rows.length) return null;
  const body = el('div', { class: 'decide-earlier-body' });
  const fill = () => {
    const b = earlierBody(rows, t.decide.earlierQuery, t.decide.earlierPage, (p) => {
      t.decide.earlierPage = p;
      fill();
    });
    t.decide.earlierPage = b.page;
    body.replaceChildren(...b.nodes.filter(Boolean));
  };
  const search = el('input', {
    type: 'search',
    id: 'decide-earlier-search',
    class: 'search decide-nb-search',
    value: t.decide.earlierQuery,
    placeholder: 'Search question, answer or id',
    'data-focus': 'earlier-search',
    autocomplete: 'off',
  });
  // Filters in place (no redraw of the room), so the caret and the focus stay where they are.
  search.addEventListener('input', () => {
    t.decide.earlierQuery = search.value;
    t.decide.earlierPage = 1;
    fill();
  });
  fill();
  const box = el(
    'details',
    { class: 'decide-done decide-earlier', open: t.decide.earlierOpen },
    el('summary', { text: `Earlier decisions (${rows.length})` }),
    el('label', { class: 'decide-nb-label', for: 'decide-earlier-search', text: 'Search' }),
    search,
    body,
  );
  box.addEventListener('toggle', () => (t.decide.earlierOpen = box.open));
  return box;
}

// ---- A steady redraw (DEC-UI-2) ----
// draw() (board/draw.js) empties the board area before it calls drawDecisions, which threw away the scroll position
// and the focus, so every poll and every answer jumped to the top. The room therefore keeps its own section
// (t.decide.root) while Decisions stays open, puts it back first, and patches it: a card keeps its node when what it
// shows is unchanged (keyed by data-key), and only new or changed cards are built. The scroll position and the last
// focused element in the room are remembered by the listeners below, because they are already gone when draw() calls.
// Another view's draw drops the kept section (drawNextStep, which every draw path calls), so the room opens at the top.

main.addEventListener('focusin', (e) => {
  if (t.view === 'decisions') t.decide.lastFocus = e.target;
});
document.addEventListener('focusin', (e) => {
  if (!main.contains(e.target)) t.decide.lastFocus = null;
});
main.addEventListener('scroll', () => {
  if (t.decide.root && main.contains(t.decide.root)) t.decide.scroll = main.scrollTop;
});

/**
 * What a card shows, as one text: the item and the page state the card reads. An equal text keeps the old node. An
 * open answer form is always built anew (its text field follows the draft); null means "build it".
 */
function cardSignature(item, check) {
  if (t.decide.form?.key === item.key) return null;
  const picked = (item.verb === 'check' ? t.selectedQa : item.verb === 'approve' ? t.selectedSuggestion : null)?.has(item.id) ?? false;
  try {
    return JSON.stringify([item, check, picked, t.decide.keep.has(item.key), t.decide.changed.has(item.key),t.data?.captureAnswers ?? null, t.data?.questionLines?.[item.id] ?? null]);
  } catch {
    return null;
  }
}

/** The kept card nodes by key (those with a signature), from the section drawn last. */
function keptCards(root) {
  const out = new Map();
  if (!root) return out;
  for (const node of root.querySelectorAll('.decide-card[data-key]'))
    if (node.dataset.sig) out.set(node.dataset.key, node);
  return out;
}

/** One card: the kept node when it shows the same, otherwise a new one. The current card is marked either way. */
function keyedCard(item, focusKey, check, kept) {
  const sig = cardSignature(item, check);
  const old = sig != null ? kept.get(item.key) : null;
  const node = old && old.dataset.sig === sig ? old : decisionCard(item, focusKey, { check });
  if (sig != null) node.dataset.sig = sig;
  else delete node.dataset.sig;
  node.classList.toggle('current', item.key === focusKey);
  node.tabIndex = item.key === focusKey ? 0 : -1;
  return node;
}

/**
 * Draws the room into the board area. `fresh` = an action by the owner (redraw even while a text field has focus,
 * and put focus on the current card).
 */
function drawDecisions(fresh) {
  if (t.view !== 'decisions') return;
  const D = DV();
  let root = t.decide.root ?? null;
  const reattached = !!root && !main.contains(root);
  const scroll = root ? (reattached ? (t.decide.scroll ?? 0) : main.scrollTop) : 0;
  // Put the kept section back first, so the room never stands empty, not even for one paint.
  // Below 1200 px the list is inside it.
  if (reattached) main.replaceChildren(...[root.contains(t.decide.inbox) ? null : t.decide.inbox, root].filter(Boolean));
  main.className = 'board decisions';
  const active = document.activeElement;
  // Where focus is, or was before draw() emptied the board area (then it fell to the page).
  const lost = (!active || active === document.body) && (root?.contains(t.decide.lastFocus) || t.decide.inbox?.contains(t.decide.lastFocus));
  const focused = main.contains(active) && active !== main ? active : lost ? t.decide.lastFocus : null;
  const narrow = decideNarrow();
  // The open card is gone (answered elsewhere): never leave its form up, the answer would go nowhere.
  const gone = narrow && !!t.decide.openKey && !!t.data?.inbox && !decisionItems().some((x) => x.key === t.decide.openKey);
  // A text field with focus is not redrawn under the owner's hands (the answer, and the "Not building" search).
  if (!fresh && !gone && focused && (focused.tagName === 'TEXTAREA' || focused.id === 'decide-nb-search' || focused.id === 'decide-earlier-search')) {
    if (focused !== active) focused.focus({ preventScroll: true });
    main.scrollTop = scroll;
    return;
  }
  const hadFocus = fresh || !!focused;
  const focusData = focused?.dataset?.focus ?? null;
  if (!D || !t.data) {
    // The data is not here yet: the old content stays (with a quiet hint), or a line when there is none.
    if (root) {
      root.setAttribute('aria-busy', 'true');
      main.scrollTop = scroll;
      return;
    }
    main.replaceChildren(
      el('p', {
        class: 'empty',
        text: t.error ? `Could not read the queue: ${t.error}` : 'Fetching the queue …',
      }),
    );
    return;
  }
  // The compact focus line for this room (board/views.js); draw() leaves it to the room.
  if (typeof drawFocusLine === 'function') drawFocusLine();
  const items = decisionItems();
  const groups = D.groupItems(items);
  const order = groups.flatMap((g) => g.items.map((x) => x.key));
  const open = narrow ? narrowOpen(items) : null;
  // Another card, or the list, than what was on screen: from its top, or where the list was.
  const turned = narrow && open !== t.decide.drawnKey;
  const top = !turned ? scroll : open ? 0 : t.decide.listScroll;
  t.decide.drawnKey = open;
  if (open) t.decide.focusKey = open;
  else if (!order.includes(t.decide.focusKey)) t.decide.focusKey = (narrow ? listOrder(items) : order)[0] ?? null;
  const focusKey = t.decide.focusKey;
  // The keys hint names only the numbers that exist on the cards now, and never more than the keys that work.
  const most = Math.min(D.NUMBER_KEYS, Math.max(0, ...items.map((x) => x.options.length)));
  const kbd = (k) => el('kbd', { text: k });
  const head = el(
    'header',
    { class: 'decide-head' },
    el('h2', { id: 'decide-title', class: 'decide-heading', text: 'Decisions' }),
    // UX-3: the page toggletip, as on the other pages; "More in the help" opens Waiting on you and Decisions.
    toggletip('decide.page', { label: 'Decisions' }),
    items.length
      ? el(
          'p',
          { class: 'decide-keys' },
          kbd('j'),
          ' ',
          kbd('k'),
          ' move · ',
          kbd('Enter'),
          narrow && !open ? ' open' : ' recommended',
          ...(most && (!narrow || open) ? [' · ', kbd('1'), ...(most > 1 ? [' to ', kbd(String(most))] : []), ' choose'] : []),
          ' · ',
          kbd('u'),
          ' undo',
        )
      : null,
    // The focus as one small chip (DEC-UI-2, board/views.js), in place of the focus line's whole row.
    focusChip(),
    ...awayPills(),
    // UXD-3: only when something waits on the owner (it showed with none before).
    listeningLine(items.length),
    t.data.baseHealth?.status === 'red' ? el('p', { class: 'decide-base-red', text: t.data.baseHealth.text }) : null,
  );
  const attention = attentionLine();
  if (attention) head.append(attention);
  // "Since you left" (AW-2) under the head, above the groups: one closed line (UXD-3). Below 1200 px the list or the
  // open card comes before it.
  const band = [sinceBand(), issuesPart()];
  const parts = [head, ...(narrow ? [t.decide.notice ? goneNotice(t.decide.notice) : null] : band)];
  if (open && items.length > 1) parts.push(oneCardBar(listOrder(items, open), open));
  const kept = keptCards(root);
  // Held back or waiting on a cancelled task: the head says so, so the room never says "Nothing waiting on you" then.
  if (!items.length && !attention)
    parts.push(
      el('p', { class: 'inbox-empty' }, icon('checkmark'), el('span', { text: 'Nothing waiting on you' })),
      el('p', {
        class: 'inbox-info',
        text: 'New questions, checks and proposals land here. You can also answer them in Claude Code with /ravenseat:decide.',
      }),
    );
  for (const g of groups) {
    const shown = narrow ? g.items.filter((x) => x.key === open) : g.items;
    if (!shown.length) continue;
    // Below 1200 px the checkboxes and the button for many are in the list.
    const bar = narrow ? null : bulkBar(g);
    const hint =
      g.verb === 'decide' && t.data.inbox?.focus_sorted
        ? `${g.hint} Sorted by how much the answer unlocks in focus: step 1 first, then the minutes.`
        : g.hint;
    parts.push(
      el(
        'section',
        { class: 'decide-group', 'aria-labelledby': `decide-${g.verb}` },
        el(
          'h3',
          { id: `decide-${g.verb}`, class: 'decide-group-title' },
          g.title,
          el('span', { class: 'inbox-count', text: String(g.items.length) }),
        ),
        el('p', { class: 'decide-hint', text: hint }),
        el('ol', { class: 'decide-list' }, shown.map((x) => keyedCard(x, focusKey, !!bar, kept))),
        bar,
      ),
    );
  }
  if (narrow) parts.push(...band);
  // BOARD-DECIDE-TIDY-1: Sort left the room (sortChip, the Queue view); its strong proposals are accepted by themselves.
  autoAcceptSort();
  parts.push(decidedPart(), decidedForYouPart(), referencePart(), earlierPart());
  // Patch the kept section in place (the unchanged cards are the same nodes), or make it the first time.
  if (!root) {
    root = el('section', { class: 'decide', 'aria-labelledby': 'decide-title' });
    t.decide.root = root;
  }
  root.removeAttribute('aria-busy');
  root.replaceChildren(...parts.filter((x) => x != null && x !== false));
  if (!main.contains(root)) main.replaceChildren(root);
  drawInbox(groups, open);
  main.scrollTop = top;
  t.decide.scroll = main.scrollTop;
  if (!hadFocus) return;
  // Focus goes back without scrolling the room (preventScroll); an answer only brings the next card into view.
  const put = (node) => node?.focus({ preventScroll: true });
  const text = t.decide.form && main.querySelector('#decide-text');
  const again = focusData ? main.querySelector(`[data-focus="${CSS.escape(focusData)}"]`) : null;
  if (!fresh && focused && main.contains(focused)) {
    // A poll: the focused element is still on the page (its card was unchanged), so it simply keeps the focus.
    if (focused !== document.activeElement) put(focused);
  } else if (again && !fresh) put(again);
  else if (!fresh && focused?.closest('.ll')) {
    // A row of a long list: the new list takes the focus back itself (board/longlist.js).
  }
  else if (again && focusData.startsWith('select:')) put(again); // a checkbox keeps focus while ticking
  else if (again && (focusData.startsWith('bulk') || focusData.startsWith('sort') || focusData.startsWith('keep:'))) put(again);
  else if (text) {
    put(text);
    if (turned) {
      text.scrollIntoView?.({ block: 'nearest' });
      return;
    }
  } else {
    put(decideTarget());
    if (turned && open) return;
    // Also when a poll took the focused list row or filter tab away: the card that gets the focus may be out of view.
    // A focused card that was only built anew stays where the owner had it.
    if (fresh || focused?.closest('.decide-card')?.dataset.key !== focusKey) {
      decideTarget()?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
  }
  if (!fresh) main.scrollTop = top;
}

// ---- Keys ----

/** Moves focus to the next (+1) or previous (-1) card; below 1200 px to the next row, or opens the next card. */
function moveDecision(step) {
  if (decideNarrow()) {
    const open = t.decide.openKey;
    const order = listOrder(decisionItems(), open);
    const to = order[order.indexOf(open ?? t.decide.focusKey) + step];
    if (!to) return;
    if (open) return openCard(to);
    markDecision(to);
    decideTarget()?.focus();
    return;
  }
  const cards = [...main.querySelectorAll('.decide-card')];
  if (!cards.length) return;
  const i = cards.findIndex((c) => c.dataset.key === t.decide.focusKey);
  const j = Math.max(0, Math.min(cards.length - 1, (i < 0 ? 0 : i + step)));
  cards[j].focus();
  cards[j].scrollIntoView?.({ block: 'nearest' });
}

document.addEventListener('keydown', (e) => {
  if (t.view !== 'decisions' || document.body.classList.contains('room-plans')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // The open panel stops the keys while it is modal, or while focus is in it (from 1200 px, floating or beside, the
  // Decisions keys still work when focus is in the view).
  const panelOpen = t.selected || t.setting || t.help;
  if (panelOpen && (panelModal() || panel.contains(document.activeElement))) return;
  // The browser's Back can lead here with the plugin dialog still open.
  if (t.bulk || !$('guard-background').hidden || !$('plugin-dialog-background').hidden) return;
  if (inputField(document.activeElement)) return;
  const inView = main.contains(document.activeElement) || document.activeElement === document.body;
  if (e.key === 'u' || e.key === 'U') {
    if (undoDecision()) e.preventDefault();
    return;
  }
  if (!inView) return;
  if (e.key === 'j' || e.key === 'ArrowDown') {
    e.preventDefault();
    moveDecision(1);
    return;
  }
  if (e.key === 'k' || e.key === 'ArrowUp') {
    e.preventDefault();
    moveDecision(-1);
    return;
  }
  // A held key answers nothing: focus moves to a card (from its row, or after an answer) while the key repeats.
  if (e.repeat) return;
  // In the list the keys only move and open; the answer is given on the card, where its options are in view.
  if (t.decide.inbox?.contains(document.activeElement)) return;
  // The same with the focus on the page while only the list is shown.
  if (decideNarrow() && !t.decide.openKey) return;
  const item = decisionItems().find((x) => x.key === t.decide.focusKey);
  if (!item) return;
  // Enter on a button presses that button (the browser does it); on the card it is the recommendation.
  if (e.key === 'Enter' && e.target.classList?.contains('decide-card')) {
    e.preventDefault();
    const rec = item.options.findIndex((o) => o.recommended);
    if (rec >= 0) pickOption(item, rec);
    else if (item.free) openForm(item, 'free');
    return;
  }
  const n = Number(e.key);
  if (/^[1-9]$/.test(e.key) && n <= (DV()?.NUMBER_KEYS ?? 4) && item.options[n - 1]) {
    e.preventDefault();
    pickOption(item, n - 1);
  }
});

// ---- The "Next step" bar (GitHub #3), removed in UX-1 ----
// UX-1 (owner 17.12): the row is no longer drawn; it repeated the Decisions count and Next up. nextStepPick (the rules
// below) stays as pure reading, and drawNextStep stays as the draw path's reset of the Decisions room.
//
// One row under the top bar on every tab but Decisions that says what to do next, first match wins:
//   1. a decision waits on the owner: the top item in the Decisions room's own order (QueueDecisions.walkOrder), with
//      its recommendation and "Open in Decisions". No count: the Decisions tab keeps the board's only counter.
//   2. the queue's next step from state.next (lib/queueBoard.js nextUp): "Next: <id> <title>", "When a slot frees
//      up: ..." when no slot is free (the strip's words), with "Open task"; or the stop text with how to resume.
//   3. nothing applies: no bar (never an empty row). The tab hints (board.nextStepHints, off by default) are gone
//      since SETTINGS-CUT-A.
// It reads and links only; it never answers, writes or posts. Decisions stays the only place to answer.
// Friction: one row of height on every tab while something applies, and nothing else: no tokens, no writes, never
// stops work. Both steps repeat what the Decisions count and Next up already say.
// The bar is rebuilt only when what it says changes, so the 15-second poll never takes the focus from its button,
// and it is not a live region (a poll must not talk).

/** The task button's target: leaves Plans for the queue first, then opens the task's panel. */
function nextStepOpenTask(id) {
  window.QueuePlans?.showQueue?.();
  openPanel(id);
}

/** The bar's content by the rules above, or null for no bar. Pure reading: no writes. */
function nextStepPick() {
  if (!t.data) return null;
  const plans = document.body.classList.contains('room-plans');
  if (!plans && t.view === 'decisions') return null;
  // 1. The Decisions room's first card, in the room's order.
  const D = DV();
  const top = D ? D.walkOrder(decisionItems())[0] : null;
  if (top) {
    const rec = top.recommendation || top.options.find((o) => o.recommended)?.label || null;
    return {
      key: `decide:${top.key}`,
      text: `A decision waits on you: ${top.title}`,
      note: rec ? `Recommended: ${rec}` : null,
      label: 'Open in Decisions',
      go: () => openDecisions(top.key),
    };
  }
  // 2. The queue's next step (the same list as "Next up").
  const n = t.data.next;
  // The stop text, with how to resume (nextUp's message, the same as the Next up badge's title) as the note.
  if (n?.stop && n.text)
    return { key: `stop:${n.stop}`, text: n.text, note: n.message && n.message !== n.text ? n.message : null, label: null, go: null };
  const now = n?.startable?.[0];
  const later = now ? null : n?.whenAvailable?.[0];
  const v = now ?? later;
  if (v)
    return {
      key: `task:${now ? 'now' : 'later'}:${v.id}`,
      // The same words as the Next up strip (board/draw.js): "When a slot frees up" when no slot is free.
      text: `${now ? 'Next' : 'When a slot frees up'}: ${v.id} ${v.title}`.trim(),
      note: null,
      label: 'Open task',
      go: () => nextStepOpenTask(v.id),
    };
  return null;
}

/** Called from draw, the room tabs and a new plan register: resets the Decisions room's kept section (no bar any more). */
function drawNextStep() {
  // Before this script has loaded (t.decide is set at its top) there is nothing to read yet.
  if (!t.decide) return;
  // Every draw path comes here: another view on screen drops the Decisions room's kept section (DEC-UI-2), so the
  // room is drawn fresh, at the top, the next time it opens.
  if (t.view !== 'decisions') {
    t.decide.root = null;
    t.decide.lastFocus = null;
    // Below 1200 px the room opens on its list again; what was written is kept (draft).
    t.decide.openKey = null;
    t.decide.drawnKey = null;
    t.decide.listShown = false;
    t.decide.listScroll = 0;
    t.decide.notice = null;
  }
  // UX-1 (owner 17.12): the bar is gone. The Decisions tab has the red count and Next up shows the next task, so the
  // row only repeated them. The draw path stays (draw, the room tabs and the plans register still call it), and so
  // does nextStepPick for anything that reads it, but nothing is drawn: a bar left from before is removed.
  t.decide.nextStep = null;
  document.getElementById('next-step')?.remove();
}
