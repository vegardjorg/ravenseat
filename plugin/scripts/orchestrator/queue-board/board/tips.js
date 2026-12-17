// =============================================================
// tips.js: the board's one tooltip engine (TIP-1). Two behaviours:
//
// 1. Tip: an element with `data-tip="text"` or `data-tip-id="<registry key>"` (HTML or SVG) shows a short,
//    non-interactive text in one shared `<div id="board-tip" role="tooltip">`. Hover shows it after 400 ms (at once when
//    another tip was visible in the last 300 ms, so moving along a row of bars is instant); keyboard focus shows it at
//    once (a focus that follows a pointer press does not). It stays while hovered or focused and can be hovered itself
//    (150 ms grace when the pointer leaves the trigger, so it can move onto the tip). Escape hides it without moving
//    focus, and the same trigger does not open again until the pointer leaves it or focus moves (WCAG 1.4.13). While
//    shown, the trigger has aria-describedby="board-tip". Touch is not a target. Scroll, resize and a redraw that
//    removes the trigger hide it.
// 2. Toggletip: toggletip(id, { label, extra }) gives a "?" button; click, Enter or Space opens a small non-modal popup
//    (role dialog, so it may hold buttons) right after the button in the DOM. Focus stays on the button; Tab moves into
//    the popup. Escape closes it and returns focus to the button; a click outside or Tab past its last item closes it.
//    One open at a time. Its text is also read once through a polite live region (#board-tip-live), as focus stays put.
//
// Positioning without a library: tipPlace() (pure) puts the box above (tip) or below (toggletip) the trigger, flips
// when there is no room, clamps it into the viewport with an 8 px margin, and gives the arrow's offset.
// Globals for the other scripts: tipAttrs, toggletip, helpText, hideTips, tipPlace.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md); it loads after core.js and
// helptexts.js. It uses no other board name at load time; settingButton and openHelp (later scripts) only on a click.
// All text is set with textContent, never innerHTML.
// =============================================================
'use strict';

const TIP_HOVER_DELAY = 400; // ms before a hover shows the tip
const TIP_HIDE_GRACE = 150; // ms before the tip hides after the pointer leaves (time to move onto the tip)
const TIP_WARM = 300; // ms after a tip hid in which the next hover shows at once
const TIP_POINTER_FOCUS = 300; // ms after a pointer press in which a focus counts as a pointer focus (no tip)
const TIP_MAX = 200; // characters; longer help belongs in a toggletip
const TIP_MARGIN = 8; // px kept free at the viewport's edges
const TIP_GAP = 6; // px between the trigger and the box (the tip's invisible bridge covers it)
const TIP_SELECTOR = '[data-tip], [data-tip-id]';

const tipState = {
  box: null, // the shared #board-tip element (made on first use)
  trigger: null, // the element whose tip is shown
  via: null, // 'pointer' | 'focus'
  pending: null, // the trigger waiting for its hover delay
  showTimer: 0,
  hideTimer: 0,
  hiddenAt: -Infinity, // when the last tip hid (the warm window)
  suppressed: null, // the trigger Escape closed: no reopen until the pointer leaves it or focus moves
  describedBy: null, // the trigger's own aria-describedby before the tip added its id
  pointerDownAt: -Infinity,
  observer: null, // watches for a redraw that removes the trigger or the toggletip's button
  seq: 0, // toggletip popup ids
  open: null, // { button, popup } of the open toggletip
};

/** The registry entry for a key, or null (for the tour and for tests). */
function helpText(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(HELP_TEXTS, id) ? HELP_TEXTS[id] : null;
}

/** Attributes for el()/s(): { 'data-tip-id': id } for a registry key, otherwise { 'data-tip': text }. */
function tipAttrs(idOrText) {
  const value = String(idOrText ?? '');
  return helpText(value) ? { 'data-tip-id': value } : { 'data-tip': value };
}

/** The tip text of a trigger: the registry's tip for data-tip-id, else data-tip ('' when neither has text). */
function tipTextOf(trigger) {
  const id = trigger.getAttribute('data-tip-id');
  if (id != null) return helpText(id)?.tip ?? '';
  return trigger.getAttribute('data-tip') ?? '';
}

/**
 * Where a box of `size` goes next to `rect` in a viewport of `view` ({ width, height }): `prefer` 'above' or 'below',
 * centred on the trigger, flipped when the preferred side has no room (and the other side has), the left edge clamped
 * into [8, width - box - 8]. `arrow` is the trigger's centre measured from the box's left edge (kept 8 px inside).
 */
function tipPlace(rect, size, view, prefer = 'above') {
  const above = rect.top - TIP_GAP - size.height;
  const below = rect.bottom + TIP_GAP;
  const fitsAbove = above >= TIP_MARGIN;
  const fitsBelow = below + size.height <= view.height - TIP_MARGIN;
  let side = prefer;
  if (prefer === 'above' && !fitsAbove && fitsBelow) side = 'below';
  if (prefer === 'below' && !fitsBelow && fitsAbove) side = 'above';
  if (prefer === 'above' && !fitsAbove && !fitsBelow) side = 'below';
  const centre = rect.left + rect.width / 2;
  const max = Math.max(TIP_MARGIN, view.width - size.width - TIP_MARGIN);
  const left = Math.min(Math.max(centre - size.width / 2, TIP_MARGIN), max);
  const top = side === 'above' ? Math.max(above, TIP_MARGIN) : below;
  const arrow = Math.min(Math.max(centre - left, TIP_MARGIN), Math.max(TIP_MARGIN, size.width - TIP_MARGIN));
  return { left: Math.round(left), top: Math.round(top), side, arrow: Math.round(arrow) };
}

/** Places `box` next to `trigger` (fixed position; measured on show only). */
function tipPosition(box, trigger, prefer) {
  const r = trigger.getBoundingClientRect();
  const p = tipPlace(
    r,
    { width: box.offsetWidth, height: box.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight },
    prefer,
  );
  box.style.left = `${p.left}px`;
  box.style.top = `${p.top}px`;
  box.style.setProperty('--tip-arrow', `${p.arrow}px`);
  box.dataset.side = p.side;
}

function tipBox() {
  if (tipState.box?.isConnected) return tipState.box;
  const box = document.createElement('div');
  box.id = 'board-tip';
  box.className = 'board-tip';
  box.setAttribute('role', 'tooltip');
  box.hidden = true;
  document.body.append(box);
  tipState.box = box;
  return box;
}

const tipInBox = (node) => !!(node && tipState.box?.contains(node));
const tipTriggerOf = (node) => (node && node.closest && !tipInBox(node) ? node.closest(TIP_SELECTOR) : null);

/** Starts or stops watching the page for a redraw that takes away a shown trigger or an open toggletip's button. */
function tipWatch() {
  const needed = !!(tipState.trigger || tipState.open);
  if (needed && !tipState.observer && typeof MutationObserver === 'function') {
    tipState.observer = new MutationObserver(() => {
      if (tipState.trigger && !tipState.trigger.isConnected) hideTip();
      if (tipState.open && !tipState.open.button.isConnected) closeToggletip(false);
    });
    tipState.observer.observe(document.body, { childList: true, subtree: true });
  } else if (!needed && tipState.observer) {
    tipState.observer.disconnect();
    tipState.observer = null;
  }
}

function tipClearTimers() {
  clearTimeout(tipState.showTimer);
  clearTimeout(tipState.hideTimer);
  tipState.showTimer = 0;
  tipState.hideTimer = 0;
  tipState.pending = null;
}

/**
 * A description that appears after focus may not be read, so a focusable trigger also carries the text itself
 * (aria-description). TIP-1 review L1: the one the tip set (data-tip-own) follows the current text on every show and
 * focus, so a redraw or a new data-tip is never read with the old text; an author's own aria-description is left alone.
 */
function tipDescribe(trigger, text) {
  if (!(trigger.tabIndex >= 0)) return;
  const ours = trigger.getAttribute('data-tip-own') != null;
  if (!ours && trigger.hasAttribute('aria-description')) return;
  if (!text) {
    if (ours) {
      trigger.removeAttribute('aria-description');
      trigger.removeAttribute('data-tip-own');
    }
    return;
  }
  if (trigger.getAttribute('aria-description') !== text) trigger.setAttribute('aria-description', text);
  if (!ours) trigger.setAttribute('data-tip-own', '');
}

/** Shows the tip of `trigger` ('pointer' or 'focus'). A trigger with no text shows nothing. */
function showTip(trigger, via) {
  tipClearTimers();
  const text = tipTextOf(trigger).trim();
  if (!text || !trigger.isConnected) return;
  if (tipState.trigger && tipState.trigger !== trigger) hideTip();
  if (text.length > TIP_MAX) console.warn(`board tip over ${TIP_MAX} characters; use a toggletip:`, text.slice(0, 40));
  const box = tipBox();
  box.textContent = text;
  box.hidden = false;
  if (tipState.trigger !== trigger) {
    const own = trigger.getAttribute('aria-describedby');
    tipState.describedBy = own;
    trigger.setAttribute('aria-describedby', own ? `${own} board-tip` : 'board-tip');
  }
  tipDescribe(trigger, text);
  tipState.trigger = trigger;
  tipState.via = via;
  tipPosition(box, trigger, 'above');
  tipWatch();
}

/** Hides the tip (if any) and gives the trigger its own aria-describedby back. */
function hideTip() {
  tipClearTimers();
  const trigger = tipState.trigger;
  if (!trigger) return;
  if (tipState.describedBy) trigger.setAttribute('aria-describedby', tipState.describedBy);
  else trigger.removeAttribute('aria-describedby');
  tipState.describedBy = null;
  tipState.trigger = null;
  tipState.via = null;
  tipState.hiddenAt = Date.now();
  if (tipState.box) tipState.box.hidden = true;
  tipWatch();
}

function tipScheduleHide() {
  if (!tipState.trigger) return;
  if (tipState.via === 'focus' && tipState.trigger.contains(document.activeElement)) return; // focused: it stays
  clearTimeout(tipState.hideTimer);
  tipState.hideTimer = setTimeout(hideTip, TIP_HIDE_GRACE);
}

/** Hides the tip and closes the toggletip without moving focus (a redraw, a panel, a route change). */
function hideTips() {
  hideTip();
  closeToggletip(false);
}

// ---- Toggletip ----

/**
 * The "?" button of a toggletip for registry key `id`. `label` names what it is about ("About Cost per day"); `extra` is
 * Node[] appended to the popup (for example setting buttons). The popup holds the tip, `more.text`, a button per
 * `more.settings`, the extras and "More in the help" when the entry has `help`.
 */
function toggletip(id, o = {}) {
  const label = o.label ?? 'this';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'room-help tip-button';
  button.textContent = '?';
  button.setAttribute('aria-label', `? About ${label}`);
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('data-toggletip-id', id);
  // UX-3: as on roomHelp's "?", data-help lets closePanel (panel.js) find the button again after a redraw while the help
  // it opened ("More in the help") was showing.
  const help = helpText(id)?.help;
  if (help) button.setAttribute('data-help', help);
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    if (tipState.open?.button === button) closeToggletip(false);
    else openToggletip(button, id, label, o.extra ?? []);
  });
  return button;
}

function toggletipPara(text) {
  const p = document.createElement('p');
  p.className = 'toggletip-text';
  p.textContent = text;
  return p;
}

/**
 * TIP-1 review L2: the shared polite live region (visually hidden) that reads a toggletip's text when it opens, since
 * focus stays on the button and a screen reader would only say "expanded". Made on first use, again after a redraw.
 */
const TIP_LIVE_DELAY = 50; // ms between clearing the region and filling it, so the same text is read again
function tipLive() {
  let live = document.getElementById('board-tip-live');
  if (live) return live;
  live = document.createElement('div');
  live.id = 'board-tip-live';
  live.className = 'hidden-for-eye';
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  document.body.append(live);
  return live;
}

function openToggletip(button, id, label, extra) {
  closeToggletip(false);
  hideTip();
  const entry = helpText(id);
  const popup = document.createElement('div');
  popup.id = `toggletip-${++tipState.seq}`;
  popup.className = 'toggletip';
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', `About ${label}`);
  if (entry?.tip) popup.append(toggletipPara(entry.tip));
  if (entry?.more?.text) popup.append(toggletipPara(entry.more.text));
  const actions = [];
  // settingButton gives null for a setting Settings does not show (UX-3): no button that does nothing.
  for (const key of entry?.more?.settings ?? []) {
    const link = typeof settingButton === 'function' ? settingButton(key) : null;
    if (link) actions.push(link);
  }
  actions.push(...extra);
  if (entry?.help && typeof openHelp === 'function') {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'link-button toggletip-help';
    more.textContent = 'More in the help';
    more.addEventListener('click', () => {
      // Focus back on the "?" first, so the help panel returns focus there when it closes.
      closeToggletip(true);
      openHelp({ at: entry.help });
    });
    actions.push(more);
  }
  if (actions.length) {
    const row = document.createElement('div');
    row.className = 'toggletip-actions';
    row.append(...actions);
    popup.append(row);
  }
  button.after(popup);
  button.setAttribute('aria-expanded', 'true');
  button.setAttribute('aria-controls', popup.id);
  tipState.open = { button, popup };
  tipPosition(popup, button, 'below');
  tipWatch();
  const said = [entry?.tip, entry?.more?.text].filter(Boolean).join(' ');
  const live = tipLive();
  live.textContent = '';
  if (said) setTimeout(() => {
    if (tipState.open?.popup === popup) live.textContent = said;
  }, TIP_LIVE_DELAY);
}

/** Closes the open toggletip; `refocus` puts focus back on its button (Escape). */
function closeToggletip(refocus) {
  const open = tipState.open;
  if (!open) return;
  tipState.open = null;
  open.popup.remove();
  const live = document.getElementById('board-tip-live');
  if (live) live.textContent = '';
  open.button.setAttribute('aria-expanded', 'false');
  open.button.removeAttribute('aria-controls');
  if (refocus && open.button.isConnected) open.button.focus();
  tipWatch();
}

const tipInOpen = (node) =>
  !!(node && tipState.open && (tipState.open.button.contains(node) || tipState.open.popup.contains(node)));

// ---- Listeners (delegated, on the document) ----

document.addEventListener('pointerdown', (e) => {
  tipState.pointerDownAt = Date.now();
  if (tipState.trigger && !tipInBox(e.target)) hideTip(); // a press acts on the trigger: the tip is in the way
  if (tipState.open && !tipInOpen(e.target)) closeToggletip(false); // click outside
});

document.addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  if (tipInBox(e.target)) {
    clearTimeout(tipState.hideTimer); // onto the tip: it stays (hoverable)
    return;
  }
  const trigger = tipTriggerOf(e.target);
  if (!trigger || trigger === tipState.suppressed) return;
  if (trigger === tipState.trigger) {
    clearTimeout(tipState.hideTimer);
    return;
  }
  if (trigger === tipState.pending) return;
  const warm = !!tipState.trigger || Date.now() - tipState.hiddenAt < TIP_WARM;
  if (warm) {
    showTip(trigger, 'pointer');
    return;
  }
  clearTimeout(tipState.showTimer);
  tipState.pending = trigger;
  tipState.showTimer = setTimeout(() => showTip(trigger, 'pointer'), TIP_HOVER_DELAY);
});

document.addEventListener('pointerout', (e) => {
  if (e.pointerType === 'touch') return;
  const to = e.relatedTarget;
  const from = tipInBox(e.target) ? tipState.box : tipTriggerOf(e.target);
  if (!from || (to && from.contains(to))) return; // still inside
  if (from === tipState.suppressed) tipState.suppressed = null;
  if (from === tipState.pending) {
    clearTimeout(tipState.showTimer);
    tipState.pending = null;
  }
  const toTip = tipInBox(to) || (to && tipState.trigger?.contains(to));
  if ((from === tipState.trigger || from === tipState.box) && !toTip) tipScheduleHide();
});

document.addEventListener('focusin', (e) => {
  tipState.suppressed = null; // focus moved
  if (tipState.open && !tipInOpen(e.target)) closeToggletip(false); // Tab past the last item, or focus elsewhere
  const trigger = tipTriggerOf(e.target);
  if (!trigger) {
    if (tipState.via === 'focus') hideTip();
    return;
  }
  tipDescribe(trigger, tipTextOf(trigger).trim()); // the description is current also when no tip shows
  if (Date.now() - tipState.pointerDownAt < TIP_POINTER_FOCUS) return; // a click's focus: no tip
  showTip(trigger, 'focus');
});

document.addEventListener('focusout', (e) => {
  if (tipState.trigger && tipState.trigger.contains(e.target) && !tipState.trigger.contains(e.relatedTarget)) hideTip();
});

// Capture, so the board's own Escape (close the panel, reset the chain) does not also run when Escape only dismisses.
document.addEventListener(
  'keydown',
  (e) => {
    if (e.key !== 'Escape') return;
    if (tipState.trigger) {
      tipState.suppressed = tipState.trigger;
      hideTip();
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    if (tipState.open) {
      const inside = tipInOpen(document.activeElement);
      closeToggletip(inside);
      e.stopPropagation();
      e.preventDefault();
    }
  },
  true,
);

// Scroll and resize: the tip hides (never stale); the toggletip follows its button.
document.addEventListener(
  'scroll',
  (e) => {
    hideTip();
    if (tipState.open && !tipState.open.popup.contains(e.target)) tipPosition(tipState.open.popup, tipState.open.button, 'below');
  },
  true,
);
window.addEventListener('resize', () => {
  hideTip();
  if (tipState.open) tipPosition(tipState.open.popup, tipState.open.button, 'below');
});
