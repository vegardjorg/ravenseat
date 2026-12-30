// =============================================================
// core.js: the shared start of the board's client: constants, the state `t`, the filter sections, the
// helpers (el, icons, the clock) and the toast stack.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// The order is the list in index.html: core, api, cards, draw, views, menus, statistics, settings, question, decide,
// checks, panel, edit, select, bulk, interact, top, cloud and start (start.js runs the board).
//
// The client for the kanban board of the work queue. Vanilla JS, no build step.
//
// The board fetches the state from queue-board.mjs (which uses the queue's own rules) and writes only via the server, which
// runs queue.mjs. Decisions (owner questions, QA, proposed and what is stuck; the count is on its tab), the "Next up" strip,
// "unlocks N" and the chain around a selected card (highlighted, the rest muted; Esc resets). The chain, "Next up" and
// the inbox are computed on the server (queueBoard.js); here is only the view. The "Dependencies" view (circles and
// strokes) is drawn by graph.js with the layout from queueGraph.js; here is only the wiring (draw and the chain).
// Here is only view and interaction: search and the Filter menu, flat view, project lanes or statistics,
// detail panel, settings (the gear), drag to reprioritize (mouse) and lift/move/drop with the keyboard
// (Space, arrow keys, Space; Esc cancels). If the server answers with a warning from the guard rules (409), the board asks
// the owner first ("Do it anyway" / "Cancel", and a proposal when there is one).
// All text is set with textContent (never innerHTML), so content from the queue cannot become HTML. The charts are inline
// SVG made here, with the colors from the CSS variables.
// =============================================================
'use strict';

const KEY = 'queue-board-key';
const FILTER_STORAGE = 'queue-board-filter';
const COLUMNS = [
  { key: 'queue', name: 'In queue' },
  { key: 'inProgress', name: 'In progress' },
  { key: 'review', name: 'Review' },
  { key: 'built', name: 'Built' },
];
/** The columns drawn now (the Blocked column is gone since SETTINGS-CUT-A). */
function shownColumns() {
  return COLUMNS;
}

// The columns where the cards can be bulk edited (status waiting or proposed, also in the batch queue).
const MARKABLE_COLUMNS = new Set(['queue', 'proposed', 'batch']);

const $ = (id) => document.getElementById(id);
const main = $('board');
const panel = $('panel');
const background = $('panel-background');

// "graph" is the "Dependencies" view (graph.js, the layout in queueGraph.js). "plan" is
// the plan view (In focus, Not in focus, On pause) in plan.js. The tab is called "Focus" (the id `plan` is kept), so
// it is not confused with the Plans room (the plan register, plans/plans.js).
// "timeline" is the Timeline tab (T-A, board/timeline.js), shown while board.timeline is on.
const VIEWS = ['flat', 'lanes', 'plan', 'graph', 'timeline', 'cloud', 'statistics'];
// The modules that can be switched off (features in queue.config.json, lib/queueConfig.js): the view tabs they own.
// The tabs next to Queue that are drawn in the same place but are not queue views: never saved, and row 2 is hidden there.
// 'page' is an own page of a plugin; which one is t.pluginPage (board/pluginPages.js).
const ROOM_VIEWS = ['decisions', 'checks', 'routing', 'plugins', 'page'];
const VIEW_FEATURE = { plan: 'focus', cloud: 'cloud', statistics: 'statistics' };
// The names in the gear's "Modules" section (a key the board does not know shows as itself).
const FEATURE_LABEL = {
  plans: 'Plans',
  'plans.legal': 'Plans: Legal',
  'plans.launch': 'Plans: Launch',
  'plans.documents': 'Plans: Documents and agreements',
  focus: 'Focus tab',
  statistics: 'Statistics tab',
  plugins: 'Plugins tab',
  cloud: 'Cloud',
  follow: 'Follow up',
};
// Browser storage throws when it is blocked (some private modes, strict settings). Every read and write goes through
// this wrapper, so the board still works then; the choices just are not remembered.
const store = {
  getItem(k) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* blocked storage: not remembered */
    }
  },
  removeItem(k) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* blocked storage: nothing stored */
    }
  },
};
const savedView = store.getItem('queue-board-view');

const t = {
  key: null,
  data: null,
  version: null,
  fetched: null,
  error: null,
  perId: new Map(),
  // The filters: checked options per section in the Filter menu (FILTER_SECTIONS), plus the search.
  filter: { selected: readFilter(), search: '' },
  view: VIEWS.includes(savedView) ? savedView : 'flat',
  showMore: false,
  // The viewer's own open or close choice per fold in a column (name → true open, false closed), kept for the visit.
  // Without a choice the fold follows its default (foldOpenByDefault in draw.js): Blocked open with 20 cards or fewer,
  // Proposed and the batch queue closed (UXD-2). The content of a closed fold is built only when it is opened (section()).
  folds: new Map(),
  // The card that is the tab stop in each column or cell (area key → card id).
  roving: new Map(),
  // What depends on the search (counters, empty texts, groups, lanes). Filled by draw(); the search
  // updates them without rebuilding the board (useSearch()).
  searchDep: [],
  selected: null, // the id in detailPanel
  setting: null, // the settings panel: the answer from /api/settings (null = closed)
  stat: { data: null, version: null, error: null }, // the statistics from /api/statistics
  cloudQueue: { data: null, error: null }, // the "Cloud" view: bundle proposals from /api/cloud-bundles
  timeline: { data: null, version: null, error: null }, // the Timeline tab (T-A): the schedule from /api/schedule
  details: new Map(), // id → { mission, branch } from /api/task
  busy: false, // a move is being saved: do not redraw the board meanwhile
  pending: false,
  // The chain view
  chain: null, // the id of the card whose chain is highlighted (null = none)
  // Decisions (board/decide.js): the cards checked for "QA ok for selected" and "Approve selected", and the Sort rows
  // checked for "Accept all proposals for selected" (they survive a redraw).
  selectedQa: new Set(),
  selectedSuggestion: new Set(),
  selectedSort: new Set(),
  // The cloud view
  cloudSelected: new Set(), // cards in the queue checked for a cloud bundle (the "Suitable for cloud" filter)
  cloudPackage: null, // { ids, text, copied } the last fetched cloud package (the text field is the fallback when copying fails)
  // Multi-select. The selection is ids (survives redraws, filter and view changes); `anchor` is the last selected
  // (Shift-click selects everything between). `bulk` is the bulk action dialog (null = closed).
  marked: new Set(),
  anchor: null,
  // The selection menu (select.js): the card whose checkbox was touched last (the menu opens next to it), and
  // whether Esc has closed the menu while the selection stays (the next change or Shift+F10 opens it again).
  menuAnchor: null,
  optionClosed: false,
  bulk: null,
  // The server answered 401 (restarted); the banner is shown and polling stops.
  keyInvalid: false,
  errorKind: null, // B29: what the last failed fetch was ('offline', 'key', 'queue', 'server'; QueueA11y.errorKind)
  stale: null, // B29: the stale view (QueueA11y.staleView) while the data is old, otherwise null
};

// ---- The filters (the Filter menu) ----
// The sections are data, so more filters (e.g. class or migrations) are one more entry. `mode`:
//   'all' → every checked option must match (narrowing, like "Only ready now"),
//   'any' → the card must match at least one checked option; none checked = no filtering (like projects).
const FILTER_SECTIONS = [
  {
    key: 'show',
    title: 'Show',
    mode: 'all',
    option: () => [
      {
        val: 'readyOnes',
        text: 'Only ready now',
        matches: (k, col) => (col !== 'queue' && col !== 'proposed' && col !== 'batch') || k.ready,
      },
      { val: 'visuals', text: 'Only visuals', matches: (k) => k.visual },
      // Suitable for a cloud session (queueLogic.cloudSuitable), or already in the cloud. With this filter the cards in the
      // queue get a checkbox, so several can be sent as one bundle.
      {
        val: 'cloud',
        text: 'Suitable for cloud',
        matches: (k, col) =>
          (col !== 'queue' && col !== 'proposed' && col !== 'batch') || !!k.cloud?.suitable,
      },
    ].filter((x) => x.val !== 'cloud' || featureOn('cloud')),
  },
  {
    key: 'projects',
    title: 'Projects',
    mode: 'any',
    option: () =>
      (t.data?.projects ?? []).map((p) => ({
        val: p.pid,
        text: p.pid,
        project: p,
        matches: (k) => k.project === p.pid,
      })),
  },
  // The cards (and the project lanes) filtered by plan entry.
  {
    key: 'plan',
    title: 'Plan entry',
    mode: 'any',
    option: () =>
      [...new Set([...t.perId.values()].map((x) => x.k?.plan).filter(Boolean))]
        .sort()
        .map((id) => ({
          val: id,
          text: [id, window.QueuePlans?.title(id)].filter(Boolean).join(' '),
          matches: (k) => k.plan === id,
        })),
  },
  // The user's own task types that a card has (board/taskTypes.js); without any the section is not there.
  {
    key: 'type',
    title: 'Task type',
    mode: 'any',
    option: () =>
      [...new Set([...t.perId.values()].map((x) => x.k?.type).filter(Boolean))]
        .sort()
        .map((name) => ({ val: name, text: typeLabel(name), matches: (k) => k.type === name })),
  },
];

/** Saved filters from this browser (localStorage). Empty or broken gives the default: no filters. */
function readFilter() {
  const selected = {};
  let saved = null;
  try {
    saved = JSON.parse(store.getItem(FILTER_STORAGE) ?? 'null');
  } catch {
    saved = null;
  }
  for (const key of ['show', 'projects', 'plan', 'type']) {
    const list = saved && Array.isArray(saved[key]) ? saved[key] : [];
    selected[key] = new Set(list.filter((x) => typeof x === 'string' && x.length <= 60));
  }
  return selected;
}
function saveFilter() {
  try {
    const out = {};
    for (const [k, set] of Object.entries(t.filter.selected)) out[k] = [...set];
    store.setItem(FILTER_STORAGE, JSON.stringify(out));
  } catch {
    /* private mode or full storage: the filters apply only to this session */
  }
}
const countFilters = () =>
  Object.values(t.filter.selected).reduce((sum, set) => sum + set.size, 0);
let drag = null; // { type: 'summary' | 'lane', el, list, previous, next, released }
let boosted = null; // same shape, lifted with the keyboard

// ---- Helpers ----
function el(tag, attr, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attr ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k.startsWith('--')) e.style.setProperty(k, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  // Flattened at every depth: append() would turn an array that is left into text ("[object HTMLElement]").
  for (const b of children.flat(Infinity)) if (b != null && b !== false) e.append(b);
  return e;
}

const ICONS = {
  lock: [
    ['rect', { x: 5, y: 11, width: 14, height: 10, rx: 2, fill: 'currentColor' }],
    [
      'path',
      { d: 'M8 11V7a4 4 0 0 1 8 0v4', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 },
    ],
  ],
  close: [
    [
      'path',
      {
        d: 'M6 6l12 12M18 6L6 18',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
      },
    ],
  ],
  // Arrow left: "Back to menu" in the help (B9).
  back: [
    [
      'path',
      {
        d: 'M15 6l-6 6 6 6',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  // Checkmark: empty inbox ("Nothing waiting on you").
  checkmark: [
    [
      'path',
      {
        d: 'M5 12.5l4.5 4.5L19 7',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2.5,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  // Eye: the "visual" mark on a card (a manual visual check after merge). An outline and a filled pupil.
  eye: [
    [
      'path',
      {
        d: 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linejoin': 'round',
      },
    ],
    ['circle', { cx: 12, cy: 12, r: 3, fill: 'currentColor' }],
  ],
  // Arrow down and to the right: "unlocks N" (the tasks that wait on this one via the chain).
  unlocks: [
    [
      'path',
      {
        d: 'M6 5v8a3 3 0 0 0 3 3h9M14 12l4 4-4 4',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  handle: [9, 15].flatMap((x) =>
    [6, 12, 18].map((y) => ['circle', { cx: x, cy: y, r: 1.6, fill: 'currentColor' }]),
  ),
  // Gear: a ring and eight teeth.
  gear: [
    ...[0, 45, 90, 135, 180, 225, 270, 315].map((v) => [
      'rect',
      {
        x: 10.25,
        y: 1.5,
        width: 3.5,
        height: 5,
        rx: 1,
        fill: 'currentColor',
        transform: `rotate(${v} 12 12)`,
      },
    ]),
    [
      'circle',
      { cx: 12, cy: 12, r: 5.25, fill: 'none', stroke: 'currentColor', 'stroke-width': 3 },
    ],
  ],
  // The room tabs (B6), each before its text: Plans a page with a folded corner, Queue a list, Decisions a speech
  // bubble (an owner question reads like a chat), Checks a shield with a tick, Plugins a plug. The tab- prefix keeps the class
  // (icon tab-plans) clear of the board's own classes.
  'tab-plans': [
    [
      'path',
      {
        d: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  'tab-queue': [
    [
      'path',
      {
        d: 'M4 6h16M4 12h16M4 18h10',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
      },
    ],
  ],
  'tab-decisions': [
    [
      'path',
      {
        d: 'M4 5h16v11H10l-5 4v-4H4z',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linejoin': 'round',
      },
    ],
  ],
  'tab-routing': [
    [
      'path',
      {
        d: 'M4 12h5M9 12l5-6h6M9 12l5 6h6M17 3l3 3-3 3M17 15l3 3-3 3',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  'tab-plugins': [
    [
      'path',
      {
        d: 'M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
  'tab-checks': [
    [
      'path',
      {
        d: 'M12 3l7 3v5c0 4.5-3 7.5-7 10-4-2.5-7-5.5-7-10V6zM9 12l2 2 4-4',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    ],
  ],
};
function icon(name, label) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', `icon ${name}`);
  if (label) {
    s.setAttribute('role', 'img');
    s.setAttribute('aria-label', label);
  } else s.setAttribute('aria-hidden', 'true');
  for (const [tag, attr] of ICONS[name]) {
    const d = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attr)) d.setAttribute(k, String(v));
    s.append(d);
  }
  return s;
}

/**
 * A room tab's text. It reserves the width of its bold form (the chosen tab is in 600, board.css .tab-label), so
 * choosing a room never moves "Waiting on you" or anything else after the tabs (B27).
 */
function tabLabel(text) {
  return el('span', { class: 'tab-label', 'data-label': text, text });
}

/**
 * The clock the board's relative times count from. While the data is stale (B29, t.stale set by drawStale in
 * board/api.js) it is the time of the last successful fetch, so "running 1 h 3 min" stops instead of counting on from
 * old data; the banner says the times are as of then.
 */
function boardNow() {
  return t.stale && t.fetched ? t.fetched.getTime() : Date.now();
}

/** "14 min", "3 h 12 min", "4 d" (display only), counted to boardNow(). */
function age(iso) {
  const ms = boardNow() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '?';
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  return hours < 48 ? `${hours} h ${min % 60} min` : `${Math.floor(hours / 24)} d`;
}
const clock = (d) =>
  d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

// ---- The toast stack ----
// The message and "Undo" sit in the same stack (#toaster, flex-column), so they never overlap. The queue
// (QueueA11y.toastAdd) says which are shown and in which order: newest at the bottom. "Undo" never drops out of the
// queue before the 30 seconds have passed or the owner closes it.
const TOAST_EL = { message: 'message', undo: 'undo-message' };
let toastQueue = [];
function drawToaster() {
  for (const [key, id] of Object.entries(TOAST_EL)) {
    const i = toastQueue.indexOf(key);
    const box = $(id);
    box.hidden = i < 0;
    box.style.order = String(Math.max(0, i));
  }
}
function showToast(key) {
  toastQueue = window.QueueA11y.toastAdd(toastQueue, key, { max: 3, kept: ['undo'] });
  drawToaster();
}
function hideToast(key) {
  toastQueue = window.QueueA11y.toastRemove(toastQueue, key);
  drawToaster();
}

let messageTime = null;
function message(text, error, ms) {
  const m = $('message');
  // A success is a polite status; only an error interrupts (role alert). The role is set before the text, so the
  // screen reader announces the new text once, with the right urgency.
  m.setAttribute('role', error ? 'alert' : 'status');
  m.textContent = text;
  m.classList.toggle('error', !!error);
  showToast('message');
  clearTimeout(messageTime);
  messageTime = setTimeout(() => hideToast('message'), ms ?? (error ? 9000 : 6000));
}

/**
 * A CLI command the board cannot run itself, as a small copyable chip: "Claude Code:", the command, and "Copy". It
 * stands last in its text, never mid-sentence (B31, X6). Where the board has the control, the text names no CLI.
 * copyText lives in board/cloud.js; it is looked up when the button is pressed, after every script has loaded.
 */
function cliChip(command) {
  return el(
    'span',
    { class: 'cli-chip' },
    el('span', { class: 'cli-chip-label', text: 'Claude Code:' }),
    el('code', { text: command }),
    el('button', {
      type: 'button',
      class: 'button-small button-outline',
      text: 'Copy',
      'aria-label': `Copy ${command}`,
      onclick: () => copyText(command, 'The command is copied.'),
    }),
  );
}
