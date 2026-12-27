// =============================================================
// route.js: the count in the tab title and the deep links (roadmap 0ø J1 and J2, plans/jira-vurdering-2026-11-18.md).
//
// J1: the browser tab title starts with what waits on the owner, "(3) Queue board", the same number as "Waiting on you"
// (owner answer 2: only what needs you, not running tracks). Always on since SETTINGS-CUT-A.
// J2: the view and the open card stand in the address, #view=flat&task=EX-12, so the back button works and a link the
// orchestrator writes in the chat opens the card. The board key is never part of it: api.js getKey takes the key out of
// the hash at once (keeping the rest), and routeHash below has no field for it. The Plans room keeps its own address
// (?room=plans, plans/plans.js), so nothing here writes while it is shown.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- J1: the count in the tab title ----
const TITLE_COUNT = /^\(\d+\) /;
/**
 * Puts "(n) " before the title when n decisions wait on the owner, and takes it away at 0. The
 * base is whatever the page has now (board.title, or Plans and Work queue from plans/plans.js), so the two
 * never fight over the title. Called with every new state (drawWaitingButton) and after Plans sets its title.
 */
function drawTabTitle() {
  // Demo mode (board/demo.js): "Demo · " before the title, so the demo tab never passes for the real board.
  const prefix = window.QueueDemo?.TEXTS.titlePrefix ?? 'Demo · ';
  const plain = document.title.replace(TITLE_COUNT, '');
  const bare = plain.startsWith(prefix) ? plain.slice(prefix.length) : plain;
  const base = typeof demoOn === 'function' && demoOn() ? prefix + bare : bare;
  const n = t.data ? (DV() ? decisionItems().length : (t.data.inbox?.count ?? 0)) : 0;
  const want = n > 0 ? `(${n}) ${base}` : base;
  if (document.title !== want) document.title = want;
  // The same number on the Decisions menu item (CHK-UI, top.js): this runs after every change to the decide list
  // (board/decide.js drawWaitingButton), so the marker never lags behind a hidden or answered card.
  if (typeof drawMenuMarkers === 'function') drawMenuMarkers();
}

// ---- J2: deep links ----
const ROUTE_VIEWS = new Set([...VIEWS, 'decisions', 'checks', 'routing', 'plugins', 'page', 'learn']);
/** A lesson id of the Learn coach (board/learn.js); an id no lesson has opens the lesson list. */
const ROUTE_LESSON = /^[A-Za-z0-9][A-Za-z0-9-]{0,39}$/;
/** A task id as the queue writes them (letters, digits, dot, dash, underscore); anything else is ignored. */
const ROUTE_TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The Checks sub-tabs a link may name (CHK-UI, board/checks.js CHECKS_SUBS); anything else is ignored. */
const ROUTE_CHECKS_SUBS = new Set(['suggestions', 'inplace', 'guards', 'secrets']);

/**
 * The view, task and Checks sub-tab in a hash ('#view=flat&task=EX-1', '#view=checks&sub=guards'); unknown values are
 * null, and sub only counts with view=checks. view=page names an own page of a plugin in `page` ('#view=page&page=ping/week',
 * board/pluginPages.js), and is no view without one. view=learn may name a `lesson` ('#view=learn&lesson=<id>'). The key
 * is never read here.
 */
function readRoute(hash) {
  const p = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  // The old link to the Hooks page (PLUGIN-TAB-1).
  const view = p.has('hooks') ? 'plugins' : p.get('view');
  const task = p.get('task');
  const sub = p.get('sub');
  const page = view === 'page' && PLUGIN_PAGE_ID.test(p.get('page') ?? '') ? p.get('page') : null;
  const lesson = view === 'learn' && ROUTE_LESSON.test(p.get('lesson') ?? '') ? p.get('lesson') : null;
  return {
    view: ROUTE_VIEWS.has(view) && (view !== 'page' || page) ? view : null,
    task: task && ROUTE_TASK.test(task) ? task : null,
    sub: view === 'checks' && ROUTE_CHECKS_SUBS.has(sub) ? sub : null,
    ...(page ? { page } : {}),
    ...(lesson ? { lesson } : {}),
  };
}

/** The hash for a view, a task, a Checks sub-tab, an own page and a lesson: only these fields, so the key can never be written back. */
function routeHash({ view, task, sub, page, lesson }) {
  const parts = [];
  if (view && ROUTE_VIEWS.has(view)) parts.push(`view=${encodeURIComponent(view)}`);
  if (view === 'page' && PLUGIN_PAGE_ID.test(page ?? '')) parts.push(`page=${page}`);
  if (view === 'checks' && ROUTE_CHECKS_SUBS.has(sub)) parts.push(`sub=${encodeURIComponent(sub)}`);
  if (view === 'learn' && ROUTE_LESSON.test(lesson ?? '')) parts.push(`lesson=${lesson}`);
  if (task && ROUTE_TASK.test(task)) parts.push(`task=${encodeURIComponent(task)}`);
  return parts.length ? `#${parts.join('&')}` : '';
}

/** Where the board is now, as routeHash takes it. While the Learn coach is open the address is the lesson's, whatever view is behind it. */
const routeNow = () =>
  learn.open
    ? { view: 'learn', lesson: learn.lesson?.id }
    : { view: t.view, task: t.selected, sub: t.view === 'checks' ? t.checks?.sub : null, page: t.pluginPage };

/** False until the first state has applied the link in the address: until then nothing may overwrite it. */
let routeReady = false;
/** True while a link is applied: the setView and openPanel it calls do not write a new history step. */
let routeApplying = false;

/**
 * Writes the view and the open card into the address after a change by the owner (a tab, a card, Esc), as a new
 * history step so the back button goes to the previous one. Called from setView, openPanel and closePanel.
 */
function syncRoute() {
  if (!routeReady || routeApplying || document.body.classList.contains('room-plans')) return;
  const want = routeHash(routeNow());
  if (want === hashWithoutKey(location.hash)) return;
  history.pushState(null, '', location.pathname + location.search + want);
}

/** Shows the view and card a link names. An unknown task gets a message and nothing opens. */
function applyRoute(r) {
  routeApplying = true;
  try {
    if (r.view || r.task) window.QueuePlans?.showQueue?.();
    let view = r.view;
    // A view whose module or tab is off is left as it is.
    if (view && VIEW_FEATURE[view] && !featureOn(VIEW_FEATURE[view])) view = null;
    if (view === 'checks' && $('show-checks')?.hidden) view = null;
    if (view === 'plugins' && !featureOn('plugins')) view = null;
    if (view === 'page' && !pluginPageLink(r.page)) view = null;
    if (view === 'timeline' && $('show-timeline')?.hidden) view = null;
    // A card alone opens over a queue view, not over Statistics or Cloud.
    if (!view && r.task && ['statistics', 'cloud'].includes(t.view)) view = 'flat';
    // A Checks sub-tab in the link is chosen before the view is drawn (an unknown or absent one leaves the default).
    const sub = view === 'checks' && r.sub && t.checks && r.sub !== t.checks.sub ? r.sub : null;
    if (sub) t.checks.sub = sub;
    const otherPage = view === 'page' && r.page !== t.pluginPage;
    if (view === 'page') t.pluginPage = r.page;
    if (view && (view !== t.view || otherPage)) {
      setView(view);
      draw();
    } else if (sub && t.view === 'checks') draw();
    if (r.task && r.task !== t.selected) {
      if (t.perId.has(r.task)) {
        openPanel(r.task);
        main.querySelector(`.summary[data-id="${CSS.escape(r.task)}"]`)?.scrollIntoView?.({ block: 'nearest' });
      } else message(`${r.task} is not on the board (done long ago, cancelled or unknown).`, true);
    } else if (!r.task && t.selected) closePanel();
  } finally {
    routeApplying = false;
  }
}

/**
 * Follows a link: view=learn opens the Learn coach (board/learn.js) beside the view the board has; any other link closes
 * the coach and goes to applyRoute.
 */
function followRoute(r) {
  if (r.view === 'learn') {
    // An unknown lesson leaves the address at once, so Back does not return to it.
    if (r.lesson && !learnLesson(r.lesson))
      history.replaceState(null, '', location.pathname + location.search + routeHash({ view: 'learn' }));
    openLearn(r.lesson ?? null);
    return;
  }
  if (learn.open) {
    routeApplying = true;
    try {
      closeLearn();
    } finally {
      routeApplying = false;
    }
  }
  applyRoute(r);
}

/** The first state is in: apply the link that opened the board (it wins over the queue view used last). */
function routeFirstState() {
  if (routeReady || !t.data) return;
  routeReady = true;
  const r = readRoute(location.hash);
  if (r.view || r.task) followRoute(r);
  if (document.body.classList.contains('room-plans')) return;
  // The address now says where the board is, without adding a history step.
  history.replaceState(null, '', location.pathname + location.search + routeHash(routeNow()));
}

// Back, forward or a pasted link: a key in it is stored and taken out at once (getKey), then the rest is applied.
window.addEventListener('hashchange', () => {
  if (/[#&]key=/.test(location.hash)) t.key = getKey();
  if (!routeReady || document.body.classList.contains('room-plans')) return;
  followRoute(readRoute(location.hash));
});

window.QueueRoute = { readRoute, routeHash, drawTitle: drawTabTitle };
