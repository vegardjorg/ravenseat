// =============================================================
// select.js: multi-select and the selection menu for bulk actions.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- Multi-select and bulk actions ----
// The owner selects cards (checkbox, x, Ctrl/Cmd-click, Shift-click, Ctrl/Cmd+A, "Select all N matches" in the Filter menu, group, lane,
// chain or feature) and does one thing with all of them from the selection menu. On a wide screen with a mouse the menu
// is a short vertical list next to the checkbox checked last; on a narrow screen or touch it is a bar at the bottom.
// Every action is previewed first
// (/api/bulk with dry: queue.mjs works out what changes, without writing), and saved only when the owner presses
// "Do it" (with the queue version from the preview, so a queue changed meanwhile is not overwritten). Afterwards
// "Undo" is ready for 30 seconds, and "Undo last" in the gear. The board always sends the id list the owner saw.

/** A text field where keys belong to the field (checkboxes do not count). */
function inputField(e) {
  if (!e) return false;
  if (e.tagName === 'TEXTAREA' || e.tagName === 'SELECT') return true;
  return e.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(e.type);
}

/** Can the card be bulk edited now (in queue, proposed or batch queue)? */
function markable(id) {
  const x = t.perId.get(id);
  return !!x && MARKABLE_COLUMNS.has(x.col);
}

/** "On hold through 2026-10-12: waiting on vendor (set by owner)". */
function waitText(p) {
  return (
    `On hold${p.to ? ` through ${String(p.to).slice(0, 10)}` : ' until you take it off'}` +
    (p.reason ? `: ${p.reason}` : '') +
    (p.by ? ` (set by ${p.by})` : '') +
    '. It stays in the queue, but is not started or picked.'
  );
}

/** The checkbox on a card (always visible on a card that can be selected). */
function markBox(k) {
  return el(
    'label',
    {
      class: 'mark-box',
      title:
        'Select the card for the selection menu (bulk actions). Shortcuts: x on the card, Ctrl/Cmd-click, Shift-click selects ' +
        'everything from the previous selected, Ctrl/Cmd+A selects all matches, Esc clears the selection.',
    },
    el('input', {
      type: 'checkbox',
      checked: t.marked.has(k.id),
      'aria-label': `Select ${k.id}`,
      tabindex: '-1', // roving tabindex: only the card that is the stop in the column; x selects too
      onclick: (e) => {
        // Shift-click on the box also selects everything from the previous selected.
        if (e.shiftKey && t.anchor && t.anchor !== k.id) {
          e.preventDefault();
          markArea(t.anchor, k.id);
        }
      },
      onchange: (e) => markMany([k.id], e.target.checked),
    }),
  );
}

/** Selects (on = true) or removes the ids from the selection, and redraws the selection. */
function markMany(ids, on) {
  for (const id of ids) {
    if (!markable(id)) continue;
    if (on) t.marked.add(id);
    else t.marked.delete(id);
  }
  const last = ids.filter(markable).pop();
  if (on && last) t.anchor = last;
  // The selection menu opens next to the box touched last, and a menu closed with Esc opens again on the next change.
  if (last) t.menuAnchor = last;
  t.optionClosed = false;
  updateMarking();
  // "Select card" in the panel works in every view; where the bar is not shown, say where the actions are.
  if (on && last && !MARK_VIEWS.has(t.view)) message(`${t.marked.size} selected. ${MARK_ELSEWHERE}`);
}

/** Shift: selects all cards between `from` and `to` on the board now (both included). */
function markArea(from, to) {
  const sequence = [...main.querySelectorAll('.summary[data-markable]:not([hidden])')].map(
    (e) => e.dataset.id,
  );
  const i = sequence.indexOf(from);
  const j = sequence.indexOf(to);
  if (i < 0 || j < 0) return markMany([to], true);
  markMany(sequence.slice(Math.min(i, j), Math.max(i, j) + 1), true);
  t.anchor = to;
  // The menu belongs next to the box that was Shift-clicked, also when the range ran upwards.
  if (t.menuAnchor !== to) {
    t.menuAnchor = to;
    placeOptionMenu();
  }
}

/** The cards shown after search and filter that can be bulk edited (what "Select all matches" and Ctrl+A take). */
function visibleMarkable() {
  if (!t.data) return [];
  const out = [];
  for (const col of MARKABLE_COLUMNS)
    for (const k of t.data.columns[col] ?? []) if (visible(k, col)) out.push(k.id);
  return out;
}

function markAllMatch() {
  const ids = visibleMarkable();
  if (!ids.length)
    return message('No cards in queue, proposed or batch queue match the search and the filter.', true);
  markMany(ids, true);
  if (!MARK_VIEWS.has(t.view)) return; // markMany has said where the actions are
  message(
    `${ids.length} selected. Pick an action in the selection menu, or Esc to clear the selection.`,
  );
}

/** Clears the selection. Esc calls it in every view, but a selection that does not show there is kept. */
function emptyOption() {
  if (!MARK_VIEWS.has(t.view) && t.view !== 'timeline') return; // the timeline marks its bars
  t.marked.clear();
  t.anchor = null;
  updateMarking();
}

function updateMarking() {
  if (drag || boosted) return;
  // In Flat and Project lanes the selection is set on the existing cards (no rebuild).
  if (t.data && (t.view === 'flat' || t.view === 'lanes')) {
    for (const node of main.querySelectorAll('.summary[data-markable]')) syncSummary(node);
    main.classList.toggle('has-option', t.marked.size > 0);
    updateSearchDep(); // the group boxes, "Select" in the lane header and batch queue
    drawOptionLine();
    drawMarkMatch();
    if (t.selected) drawPanel();
    return;
  }
  draw();
}

/**
 * "Select all N matches" (QA-1d, Q9): what the first row of the Filter menu needs, or null when the row is not shown.
 * It used to be a button in the top bar that appeared with a search or filter and changed its label, which pushed the
 * whole right-aligned bar sideways; now it lives in the Filter menu, and Ctrl/Cmd+A does the same from the board.
 * Shown when a search, a checked filter or a quick or saved filter is in use and at least one shown card can be
 * selected. `all`: every match is already selected (the row is then disabled).
 * @returns {{ n: number, all: boolean } | null}
 */
function markMatchState() {
  const narrowed = !!t.filter.search || countFilters() > 0 || !!t.special;
  if (!narrowed || t.view === 'statistics' || t.view === 'cloud') return null;
  const ids = visibleMarkable();
  if (!ids.length) return null;
  return { n: ids.length, all: ids.every((id) => t.marked.has(id)) };
}

/** Keeps the "Select all N matches" row in an open Filter menu up to date (the count and whether all are selected). */
function drawMarkMatch() {
  if (!filterMenu.hidden) drawFilterMenu();
}

// What every action does (title, explanation in the dialog, tooltip on the row in the selection menu).
const BULK_INFO = {
  project: {
    title: 'Move to project',
    explanation:
      'The tasks get a fixed project. The project controls the lane, the color, the pause and the priority bonus they get.',
  },
  feature: {
    title: 'Set feature',
    explanation:
      'Feature groups tasks within the project (project, feature, task). An empty field removes the feature.',
  },
  park: {
    title: 'Put on hold',
    explanation:
      'The tasks stay in the queue with status waiting, but are not started or picked until you take them off hold. ' +
      'With a date the hold ends by itself after that day.',
  },
  continue: {
    title: 'Take off hold',
    explanation: 'The tasks can be started and picked again, in the order the priority gives.',
  },
  rank: {
    title: 'Move as block',
    explanation:
      'The tasks are moved together within the focus step and keep their order among themselves. The board works out new ' +
      'priority bonuses; the points otherwise do not change.',
  },
  'batch-in': {
    title: 'Add to batch queue',
    explanation:
      'Small tasks that do not block anything are not started alone, but packed together into a track of the right size. ' +
      'D+, tasks others wait on, and tasks with unanswered owner questions cannot be there.',
  },
  'batch-out': {
    title: 'Take out of batch queue',
    explanation: 'The tasks are started as their own tracks again, in the order the priority gives.',
  },
  'batch-pack': {
    title: 'Pack into track',
    explanation:
      'The tasks are merged into one new track with the same class: the content minutes are added together, ownership and ' +
      'dependencies merged, and the mission file gets all the parts\' missions. The parts are canceled with a remark. Packing ' +
      'cannot be undone with "Undo".',
  },
  label: {
    title: 'Label',
    explanation:
      'Add or remove a label (one short word in lowercase). The label "visual" gives a QA queue when the task is ' +
      'done.',
  },
  undo: {
    title: 'Undo last change',
    explanation:
      'Rolls back the last entry in the change log. It is refused when someone has changed the same fields since.',
  },
  // The "Sort" list in Decisions.
  'accept-suggestion': {
    title: 'Accept proposed project',
    explanation:
      'Every task gets the project the queue proposes from the prefix, the plan it comes from and the files it touches. ' +
      'The project decides the area and thus the focus step the task ends up in. Can be undone.',
  },
};
// The actions where all fields are optional: the preview comes as soon as the dialog opens.
const AUTO_PREVIEW = new Set([
  'continue',
  'batch-in',
  'batch-out',
  'batch-pack',
  'park',
  'accept-suggestion',
]);

const countText = (n) => `${n} ${n === 1 ? 'task' : 'tasks'}`;

// ---- The selection bar ----
// One rendering function with two layouts. UX-1 (owner 17.12): every screen size uses the bar at the bottom, the
// layout phones had: on a desktop the floating 12-item menu next to the checkbox covered the cards around it. The menu
// layout is kept in the code (optionAsBar is the one switch) but is no longer chosen. Same actions, same conditions.

/** The media query the bar layout used before UX-1 (narrow screens and touch); kept for reference. */
const OPTION_BAR_MEDIA = '(max-width: 599px), (hover: none)';
/** UX-1: the bar at the bottom on every screen size. */
const OPTION_ALWAYS_BAR = true;
const optionAsBar = () => OPTION_ALWAYS_BAR || !!window.matchMedia?.(OPTION_BAR_MEDIA).matches;
/** The views whose cards have a tick box: the bar shows only there. The selection itself is kept in every view. */
const MARK_VIEWS = new Set(['flat', 'lanes']);
const MARK_ELSEWHERE = 'Open Flat or Project lanes to do something with them.';
/** The phone layout of the bar: one row, with what does not fit under More. */
const optionCompact = () => !!window.matchMedia?.('(max-width: 720px)').matches;
/** The actions with a button of their own on a phone, with the short text there; every other action is under More. */
const OPTION_SHORT = { project: 'Project', park: 'Hold' };
/** Is More open? Kept outside the elements, so a redraw does not close it. */
let optionMoreOpen = false;
// Distance from the box to the menu, and the smallest distance from the menu to the viewport edge (px).
const MENU_GAP = 4;
const MENU_EDGE = 8;

/** The checkbox (its 24 x 36 target, the label) the menu opens next to, when it is on screen; else null. */
function optionAnchorBox() {
  const ids = [t.menuAnchor, ...[...t.marked].reverse()].filter(Boolean);
  for (const id of ids) {
    const summary = main.querySelector(`.summary[data-markable][data-id="${CSS.escape(id)}"]:not([hidden])`);
    const box = summary?.querySelector('.mark-box');
    if (!box) continue;
    const r = box.getBoundingClientRect();
    // A box in a closed section or scrolled out of the window has nothing to open next to.
    if ((r.width || r.height) && r.bottom > 0 && r.top < window.innerHeight) return box;
  }
  return null;
}

/**
 * Places the menu next to the anchor box: to the right with its top at the box top; flipped to the left near the
 * right edge and upwards near the bottom, then clamped inside the viewport. Horizontally it never overlaps the box,
 * so it does not cover the checkbox it came from. Without a box on screen it sits in the bottom right corner.
 * While the task panel is open on a wide screen (from 1200 px, panel.js; floating over the board or beside it), its
 * left edge is the right edge here, so the menu never opens under the panel.
 */
function placeOptionMenu() {
  const line = $('optionLine');
  if (line.hidden || !line.classList.contains('as-menu')) return;
  const side = document.body.classList.contains('panel-beside') || document.body.classList.contains('panel-float');
  const sideEdge = side ? panel.getBoundingClientRect().left : 0;
  const vw = sideEdge > 0 ? Math.min(window.innerWidth, sideEdge) : window.innerWidth;
  const vh = window.innerHeight;
  const m = line.getBoundingClientRect();
  const box = optionAnchorBox();
  let left = vw - MENU_EDGE - m.width;
  let top = vh - MENU_EDGE - m.height;
  if (box) {
    const b = box.getBoundingClientRect();
    left = b.right + MENU_GAP;
    if (left + m.width > vw - MENU_EDGE) left = b.left - MENU_GAP - m.width;
    top = b.top;
    if (top + m.height > vh - MENU_EDGE) top = b.bottom - m.height;
  }
  const clamp = (v, max) => Math.max(MENU_EDGE, Math.min(v, max));
  line.style.left = `${Math.round(clamp(left, vw - MENU_EDGE - m.width))}px`;
  line.style.top = `${Math.round(clamp(top, vh - MENU_EDGE - m.height))}px`;
}

/** The rows of the open menu (empty in the bar layout). */
const optionRows = () => [...$('optionLine').querySelectorAll('[role="menuitem"]')];

/** Focus goes back to the box the menu came from (or the card's title, or the first card in the column). */
function focusOptionAnchor(box = optionAnchorBox()) {
  const target =
    box?.querySelector('input') ??
    main.querySelector('.summary-button[tabindex="0"]') ??
    main.querySelector('.summary-button');
  target?.focus({ preventScroll: true });
}

/** Opens the menu (also after Esc closed it) and puts focus on its first row; in the bar, its first button. Shift+F10. */
function openOptionMenu() {
  if (!t.marked.size) return;
  t.optionClosed = false;
  drawOptionLine();
  (optionRows()[0] ?? $('optionLine').querySelector('button'))?.focus();
}

/** Esc in the menu: it closes, the selection stays, and focus goes back to the checkbox. */
function closeOptionMenu() {
  const box = optionAnchorBox();
  t.optionClosed = true;
  drawOptionLine();
  focusOptionAnchor(box);
}

/** Opens or closes More in the phone bar. `focus`: put the focus back on the More button. */
function setOptionMore(open, focus = false) {
  const line = $('optionLine');
  const button = line.querySelector('[data-action="more"]');
  const box = line.querySelector('.option-more');
  if (!button || !box) return;
  optionMoreOpen = open;
  box.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (focus) button.focus({ preventScroll: true });
}

/** The phone bar: count, Project, Hold, More and clear on one row; every other action is in the box More opens. */
function compactOption(line, count, actions) {
  const more = [];
  const row = [];
  let clear = null;
  for (const b of actions) {
    const { action } = b.dataset;
    const full = b.textContent;
    if (action === 'clear') {
      clear = b;
      b.setAttribute('aria-label', full);
      b.textContent = '×';
    } else if (OPTION_SHORT[action]) {
      b.setAttribute('aria-label', full);
      b.textContent = OPTION_SHORT[action];
      row.push(b);
    } else {
      b.className = 'option-item';
      more.push(b);
    }
  }
  const all = el('p', { class: 'option-more-count', text: count.textContent });
  count.textContent = `${count.dataset.n} selected`;
  const box = el('div', { class: 'option-more', id: 'option-more', role: 'group', 'aria-label': 'More actions' }, all, ...more);
  // Closed before the action opens its dialog, with the focus on More: the dialog gives the focus back to it.
  box.addEventListener(
    'click',
    (e) => {
      if (e.target.closest('button')) setOptionMore(false, true);
    },
    true,
  );
  const button = el('button', {
    type: 'button',
    class: 'button button-outline button-small',
    'data-action': 'more',
    'aria-expanded': 'false',
    'aria-controls': 'option-more',
    text: 'More',
    onclick: () => setOptionMore(!optionMoreOpen),
  });
  line.replaceChildren(
    count,
    el(
      'div',
      { class: 'option-buttons', role: 'toolbar', 'aria-label': 'Bulk actions for the selected' },
      ...row,
      button,
      clear,
    ),
    box,
  );
  setOptionMore(optionMoreOpen);
}

/** The selection menu or bar: count (and how many are hidden by the filter), minutes and the actions. */
function drawOptionLine() {
  const line = $('optionLine');
  const summary = [...t.marked].map((id) => t.perId.get(id)).filter(Boolean);
  const bar = optionAsBar();
  if (!summary.length || !t.data || !MARK_VIEWS.has(t.view) || (t.optionClosed && !bar)) {
    line.hidden = true;
    line.replaceChildren();
    optionMoreOpen = false;
    document.body.classList.remove('with-option-line');
    document.body.style.removeProperty('--option-line-height');
    return;
  }
  const compact = bar && optionCompact();
  if (!compact) optionMoreOpen = false;
  // A redraw (a new version from the server, another box) keeps the focus on the same row.
  const focused = line.contains(document.activeElement) ? document.activeElement.dataset.action : null;
  const hidden = summary.filter((x) => !visible(x.k, x.col)).length;
  const min = summary.reduce((s, x) => s + (Number(x.k.estimate) || 0), 0);
  const allBatch = summary.every((x) => x.col === 'batch');
  const anyBatch = summary.some((x) => x.col === 'batch');
  const outsideFocus = summary.filter((x) => focusCover(x.k).kind === 'outside').map((x) => x.k.id);
  const anyParked = summary.some((x) => x.k.parked);
  // A row in the menu, a button in the bar. `action` names it (the focus after a redraw).
  const button = (action, text, title, fn, cls = 'button-outline') =>
    el('button', {
      type: 'button',
      class: bar ? `button ${cls} button-small` : 'option-item',
      role: bar ? null : 'menuitem',
      tabindex: bar ? null : '-1',
      'data-action': action,
      text,
      title: title,
      onclick: fn,
    });
  const clear = () => {
    const box = optionAnchorBox();
    emptyOption();
    if (!bar) focusOptionAnchor(box);
  };
  const actions = [
    button(
      'project',
      'Move to project',
      `${BULK_INFO.project.explanation} You see the change before it is saved.`,
      () => openBulk('project'),
    ),
    button('feature', 'Feature', BULK_INFO.feature.explanation, () => openBulk('feature')),
    button('park', 'Put on hold', BULK_INFO.park.explanation, () => openBulk('park')),
    anyParked
      ? button('continue', 'Take off hold', BULK_INFO.continue.explanation, () => openBulk('continue'))
      : null,
    button('rank', 'Move as block', BULK_INFO.rank.explanation, () => openBulk('rank')),
    !allBatch
      ? button('batch-in', 'Add to batch queue', BULK_INFO['batch-in'].explanation, () =>
          openBulk('batch-in'),
        )
      : null,
    anyBatch
      ? button('batch-out', 'Take out of batch queue', BULK_INFO['batch-out'].explanation, () =>
          openBulk('batch-out'),
        )
      : null,
    allBatch && summary.length >= 2
      ? button(
          'batch-pack',
          'Pack into track',
          BULK_INFO['batch-pack'].explanation,
          () => openBulk('batch-pack'),
          // UX-1: the warning style, because packing cannot be undone.
          'button-fare',
        )
      : null,
    button('label', 'Label', BULK_INFO.label.explanation, () => openBulk('label')),
    // B21: the selected outside the focus go in as their own steps, last, in one change (one undo). Tasks a step
    // already covers are left as they are, so the row shows only when at least one is outside.
    outsideFocus.length
      ? button(
          'focus-add',
          'Add to focus',
          `Adds ${countText(outsideFocus.length)} outside the focus as their own steps, last in the focus, in one ` +
            'change. Selected tasks that are already in a step stay where they are. You see what changes first.',
          () => changeFocus({ action: 'add', steps: outsideFocus.map((id) => `task:${id}`) }),
        )
      : null,
    // QA-1b: the same tasks at a chosen place (First, After a step, Last), still in one change.
    outsideFocus.length
      ? button(
          'focus-add-at',
          'Add to focus at …',
          `Choose where ${countText(outsideFocus.length)} outside the focus go in, as their own steps: first, after a ` +
            'step you pick, or last. One change; you see what changes first.',
          () => pickFocus(outsideFocus.map((id) => `task:${id}`)),
        )
      : null,
    // In the menu a separator keeps "Clear selection" apart from the actions that change the queue.
    bar ? null : el('div', { role: 'separator', class: 'option-separator' }),
    button(
      'clear',
      'Clear selection',
      'Remove all from the selection (Esc). Nothing in the queue changes.',
      clear,
    ),
  ].filter(Boolean); // replaceChildren() would turn null into the text "null"
  const time = duration(min);
  const count = bar
    ? el('p', {
        class: 'option-tall',
        id: 'option-count',
        'data-n': summary.length,
        text: `${summary.length} selected` + (hidden ? ` (${hidden} hidden by the filter)` : '') + ` · ${time}`,
      })
    : el(
        'p',
        { class: 'option-tall', id: 'option-count' },
        `${summary.length} selected · ${time}`,
        hidden ? el('span', { class: 'option-hidden', text: `${hidden} hidden by the filter` }) : null,
      );
  count.title = hidden
    ? `${hidden} of the selected are not shown with the search and the filter now, but are included in the action.`
    : 'Number selected and the sum of the estimates.';
  line.classList.toggle('as-menu', !bar);
  line.classList.toggle('is-compact', compact);
  if (compact) compactOption(line, count, actions);
  else
    line.replaceChildren(
      count,
      el(
        'div',
        bar
          ? { class: 'option-buttons', role: 'toolbar', 'aria-label': 'Bulk actions for the selected' }
          : {
              class: 'option-buttons',
              role: 'menu',
              'aria-label': 'Bulk actions for the selected',
              'aria-describedby': 'option-count',
            },
        ...actions,
      ),
    );
  line.hidden = false;
  // Only the bar needs room under the board (and lifts the toasts); the menu floats next to the box.
  document.body.classList.toggle('with-option-line', bar);
  if (bar) {
    line.style.left = '';
    line.style.top = '';
    // The room under the board is the bar's own height (board.css), which follows the rows its buttons take.
    document.body.style.setProperty('--option-line-height', `${line.offsetHeight}px`);
    if (focused)
      (
        line.querySelector(`[data-action="${CSS.escape(focused)}"]`) ?? line.querySelector('[data-action="more"], button')
      )?.focus({ preventScroll: true });
    return;
  }
  // One tab stop in the menu (roving tabindex): the row that had focus, else the first.
  const rows = optionRows();
  const stop = rows.find((r) => r.dataset.action === focused) ?? rows[0];
  if (stop) stop.tabIndex = 0;
  placeOptionMenu();
  if (focused && stop) stop.focus({ preventScroll: true });
}

// The keys in the menu: arrows (wrapping), Home and End move between the rows, Enter and Space press the row (the
// button's own), Esc closes the menu and puts focus back on the checkbox. In the bar Esc goes on to the document as
// before (it clears the selection).
$('optionLine').addEventListener('keydown', (e) => {
  // Esc in the phone bar closes an open More first; the selection stays.
  if (e.key === 'Escape' && optionMoreOpen) {
    e.preventDefault();
    e.stopPropagation();
    setOptionMore(false, true);
    return;
  }
  const rows = optionRows();
  if (!rows.length) return;
  const i = rows.indexOf(document.activeElement);
  let j = null;
  if (e.key === 'ArrowDown') j = (i + 1) % rows.length;
  else if (e.key === 'ArrowUp') j = (i - 1 + rows.length) % rows.length;
  else if (e.key === 'Home') j = 0;
  else if (e.key === 'End') j = rows.length - 1;
  else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeOptionMenu();
    return;
  }
  if (j === null) return;
  e.preventDefault();
  for (const r of rows) r.tabIndex = -1;
  rows[j].tabIndex = 0;
  rows[j].focus();
});

// Shift+F10 (the Windows key for a context menu) on a card or its checkbox moves focus into the selection bar (the
// menu before UX-1), also after Esc has closed a menu.
main.addEventListener('keydown', (e) => {
  if (e.key !== 'F10' || !e.shiftKey || !t.marked.size || boosted) return;
  if (!e.target.closest?.('.summary')) return;
  e.preventDefault();
  openOptionMenu();
});

// A press outside the phone bar closes More.
document.addEventListener('pointerdown', (e) => {
  if (optionMoreOpen && !$('optionLine').contains(e.target)) setOptionMore(false);
});

// The menu follows its box when the board or a column scrolls (capture: columns scroll on their own), and a resize
// can switch between the menu and the bar.
document.addEventListener('scroll', placeOptionMenu, true);
window.addEventListener('resize', () => {
  if (t.marked.size) drawOptionLine();
});
