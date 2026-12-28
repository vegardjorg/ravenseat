// =============================================================
// pluginPages.js: the own pages of the user's plugins, each with its place in the menu (PLUGIN-PAGES-1).
//
// This page holds the key that gives every owner action, so a plugin's page is never part of it. It is drawn in a frame with
// sandbox="allow-scripts" and nothing more: its origin is no one's, so it reaches neither this page nor its storage. The server
// says the same in the page's own answer (api/pluginPages.mjs, with the whole rule). NEVER add allow-same-origin here.
//
// The page asks for data with a message, and gets a copy back:
//   parent.postMessage({ get: 'tasks', id: 1 }, '*')  →  { ravenseat: 1, get: 'tasks', id: 1, data: [...] }
// PLUGIN_PAGE_KINDS is all it can ask for, and none of it changes anything: PLUGIN_PAGE_DATA, and "panels", which is what the
// panels of its OWN plugin last answered, never those of another. Each kind is answered a few times a second at most ("panels"
// every 2 seconds), the newest question first. Any other message is ignored, and logged once.
//
// The user turns each page on and moves it on the Plugins tab (pluginPagePicker, drawn by board/hooks.js). Kept in this browser,
// as the places of the panels are. The tabs stand after the built-in ones. The list is read again now and then: a page whose
// plugin is gone or off leaves the menu, and an open one goes back to the queue.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md); loaded right after pluginPanels.js. Tested in
// tests/orchestrator/lib/__tests__/boardPlugins.test.ts, and in a real browser in tests/orchestrator/__tests__/pluginRoutes.test.ts.
// =============================================================
'use strict';

const PLUGIN_PAGE_STORE = 'queue-board-plugin-pages';
const PLUGIN_PAGE_AGAIN_MS = 30_000;
/** Between two answers of the same kind to a page. */
const PLUGIN_PAGE_ANSWER_MS = 300;
/** "plugin/page", as the names in lib/pluginManifest.js. */
const PLUGIN_PAGE_ID = /^[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9-]{0,39}$/;

const pluginPages = {
  on: null, // could own pages show at the last state? A change (demo mode, the module) reads the list again
  rows: null, // the pages that can be shown, as the server lists them; null before the first answer
  error: null, // why the last read failed
  round: 0, // the newest read; an older answer is dropped
  timer: 0,
  look: '[]', // what the tabs in the menu show now
  inView: null, // the open page whose tab was scrolled into sight
  root: null, // the open page's block in the board's main element, with data-page
  title: '', // its title, for when its plugin is gone
  shown: null, // what the block shows: 'frame', or the line of a page that did not load
  frame: null,
  waits: new Map(), // each kind of data answered just now → the newest question since, or null
  panels: null, // { frame, ids }: the panels of the open page's own plugin, once it has asked for them
  logged: new Set(), // the pages that sent a message the channel does not know
};

/** The pages the user turned on, in the order of the menu. Broken or empty storage gives none. */
function pluginPagePicks() {
  try {
    const saved = JSON.parse(store.getItem(PLUGIN_PAGE_STORE) ?? '[]');
    return Array.isArray(saved) ? [...new Set(saved.filter((x) => PLUGIN_PAGE_ID.test(x)))] : [];
  } catch {
    return []; // error-ignored: the default, no page
  }
}

/** Can own pages show at all? Not before the first state, in demo mode or with the Plugins tab off. */
const pluginPagesOn = () => !!t.data && !demoOn() && featureOn('plugins');
/** May a link open this page? Only one the user has turned on. */
const pluginPageLink = (id) => pluginPagesOn() && pluginPagePicks().includes(id);

// ---- The list ----

/** Reads which pages can be shown, and draws the menu and the open page after it. auto: the timer asks. */
async function pluginPagesAsk({ auto = false } = {}) {
  clearTimeout(pluginPages.timer);
  if (!pluginPagesOn() || !pluginPagePicks().length) {
    Object.assign(pluginPages, { rows: [], error: null, round: pluginPages.round + 1 });
    pluginPageTabs();
    return pluginPageFill();
  }
  pluginPages.timer = setTimeout(() => pluginPagesAsk({ auto: true }), PLUGIN_PAGE_AGAIN_MS);
  if (!t.key || t.keyInvalid || (auto && document.hidden)) return;
  const round = ++pluginPages.round;
  try {
    const answer = await api('/api/plugins?pages=1');
    if (round !== pluginPages.round) return;
    pluginPages.rows = Array.isArray(answer?.pages) ? answer.pages : [];
    pluginPages.error = null;
  } catch (e) {
    if (round !== pluginPages.round) return;
    pluginPages.error = e.message;
  }
  pluginPageTabs();
  pluginPageFill();
  pluginPageLines();
}

/** Every new state (top.js applyFeatures): reads the list at the first one, after a switch, and while a page is open. */
function pluginPagesState() {
  if (t.view === 'page' && !pluginPagesOn()) setView(t.decide?.queueView ?? 'flat');
  const on = pluginPagesOn();
  if (on !== pluginPages.on || t.view === 'page') pluginPagesAsk();
  pluginPages.on = on;
}

// ---- The menu ----

/** The tabs of the own pages, after the built-in ones, and which one is open. They are made again only when they change. */
function pluginPageTabs() {
  const box = $('room-option');
  const rows = pluginPagesOn() ? pluginPagePicks().map((id) => pluginPages.rows?.find((r) => r.id === id)).filter(Boolean) : [];
  const look = JSON.stringify(rows.map((r) => [r.id, r.title, r.pluginTitle]));
  if (look !== pluginPages.look) {
    pluginPages.look = look;
    for (const tab of box.querySelectorAll('.plugin-page-tab')) tab.remove();
    for (const r of rows)
      box.append(
        el('button', { type: 'button', class: 'toggles-button plugin-page-tab', role: 'tab', 'aria-controls': 'board', 'data-page': r.id, title: `${r.title}, from the plugin ${r.pluginTitle}`, onclick: () => openPluginPage(r.id) }, icon('tab-plugins'), tabLabel(r.title)),
      );
  }
  const open = t.view === 'page' && !document.body.classList.contains('room-plans') ? t.pluginPage : null;
  for (const tab of box.querySelectorAll('.plugin-page-tab')) {
    tab.setAttribute('aria-selected', tab.dataset.page === open ? 'true' : 'false');
    tab.tabIndex = tab.dataset.page === open ? 0 : -1;
  }
  // Only when another page is opened: a tab row the user scrolled sideways stays there at the next state.
  const tab = [...box.querySelectorAll('.plugin-page-tab')].find((x) => x.dataset.page === open);
  if (tab && pluginPages.inView !== open) tabIntoView(tab);
  pluginPages.inView = tab ? open : null;
}

/** Opens an own page (from Plans, a card or Settings too). */
function openPluginPage(id) {
  window.QueuePlans?.showQueue?.();
  if (t.selected || t.setting || t.help) closePanel();
  t.pluginPage = id;
  setView('page');
  draw();
}

// ---- The page ----

/** The page is open and drawn, so a redraw of the board leaves it: a frame that is moved or made again starts from nothing. */
function pluginPageKept() {
  const { root } = pluginPages;
  return !!root && root.parentElement === main && root.dataset.page === t.pluginPage;
}

/** Draws the block of the page in the board's main element (draw.js). What is in it comes when the list is read. */
function drawPluginPage() {
  main.className = 'board plugin-page';
  Object.assign(pluginPages, { root: el('section', { class: 'plugin-page-view', 'data-page': t.pluginPage }, el('p', { class: 'empty', text: 'Fetching the page …' })), title: '', shown: null, frame: null });
  main.append(pluginPages.root);
  pluginPagesAsk();
}

/** Fills the open page from the list: the frame, one plain line when it did not load, or back to the queue when it is gone. */
function pluginPageFill() {
  if (t.view !== 'page' || !pluginPageKept()) return;
  const { root, rows, error, shown } = pluginPages;
  if (error && shown === 'frame') return; // the board itself says when the server is gone
  const row = pluginPageLink(root.dataset.page) ? rows?.find((r) => r.id === root.dataset.page) : null;
  if (!error && !row) {
    setView(t.decide?.queueView ?? 'flat');
    draw();
    return void message(`${pluginPages.title || 'The page'} is not on the board any more: its plugin is removed or off.`);
  }
  const why = error ?? row.error;
  if (shown === (why ?? 'frame')) return;
  pluginPages.shown = why ?? 'frame';
  if (why) {
    pluginPages.frame = null;
    root.replaceChildren(
      el('p', { class: 'plugin-warning', role: 'alert' }, `This page did not load: ${why}. `, el('a', { href: '#view=plugins', text: 'Open Plugins', onclick: (e) => {
        e.preventDefault();
        openPlugins();
      } })),
    );
    return;
  }
  pluginPages.title = row.title;
  pluginPages.frame = el('iframe', { class: 'plugin-page-frame', sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', title: row.title, src: `/plugin-page/${row.id}` });
  root.replaceChildren(el('header', { class: 'plugin-page-head' }, el('h2', { text: row.title }), el('p', { class: 'plugin-meta', text: `From the plugin ${row.pluginTitle}` })), pluginPages.frame);
}

// ---- The channel ----

/** All a page can ask for, each a new copy with named fields only. */
const PLUGIN_PAGE_DATA = {
  tasks: (d) =>
    Object.entries(d.columns ?? {}).flatMap(([column, cards]) =>
      cards.map((k) => ({ id: k.id, title: k.title, status: k.status, column, project: k.project, feature: k.feature, class: k.class, ready: k.ready === true })),
    ),
  focus: (d) => (d.focus?.stage ?? []).map((s, i) => ({ title: s.title, now: i < d.focus.now_count, waiting: s.waiting, ready: s.readyOnes, minutesLeft: s.min_left })),
  figures: (d) => ({ ...Object.fromEntries(Object.entries(d.columns ?? {}).map(([column, cards]) => [column, cards.length])), openTasks: d.openTasks ?? 0, waitingOnYou: d.inbox?.count ?? 0 }),
};

const PLUGIN_PAGE_KINDS = [...Object.keys(PLUGIN_PAGE_DATA), 'panels'];

/**
 * What the board has kept of the panels of ONE plugin, the open page's own: checked plain data (lib/pluginPanels.js). Asked for as the
 * panels themselves are, so a plugin runs at most once a minute. The names are read once for each time the page is opened.
 */
async function pluginPagePanels(plugin, frame) {
  if (!t.key || t.keyInvalid) return null; // no answer now: an open page asks again and again, and the server would refuse each
  if (pluginPages.panels?.frame !== frame) {
    const { installed } = await api('/api/plugins');
    const own = installed.find((p) => p.name === plugin)?.panels ?? [];
    pluginPages.panels = { frame, ids: own.map((x) => `${plugin}/${x.name}`) };
  }
  const { ids } = pluginPages.panels;
  if (!ids.length) return [];
  const { panels } = await api(`/api/plugins?panels=1&only=${encodeURIComponent(ids.join(','))}`);
  return panels.filter((r) => r.plugin === plugin).map(({ name, title, data, ageSec, error, running }) => ({ name, title, data, ageSec, error, running }));
}

/** A message from the open page's own frame. One from anywhere else is not looked at. */
function pluginPageMessage(e) {
  const from = pluginPages.frame?.contentWindow;
  if (!from || e.source !== from) return;
  const get = e.data?.get;
  if (typeof get !== 'string' || !PLUGIN_PAGE_KINDS.includes(get)) {
    const page = pluginPages.root.dataset.page;
    if (!pluginPages.logged.has(page)) console.warn(`The plugin page ${page} sent a message the board does not know. It can ask for: ${PLUGIN_PAGE_KINDS.join(', ')}.`);
    pluginPages.logged.add(page);
    return;
  }
  const question = { from, get, id: ['string', 'number'].includes(typeof e.data.id) ? e.data.id : null };
  if (pluginPages.waits.has(get)) pluginPages.waits.set(get, question);
  else pluginPageAnswer(question);
}

/**
 * Answers a question, and holds the next one of its kind for a moment: each answer is a new copy made on the board's own
 * thread, so a page that asks without end must not slow the board. The newest of the held questions gets the answer.
 * "panels" asks the server, so it is held as long as the board itself waits between two such questions, counted from the answer.
 */
function pluginPageAnswer({ from, get, id }) {
  pluginPages.waits.set(get, null);
  const hold = (ms) =>
    setTimeout(() => {
      const next = pluginPages.waits.get(get);
      pluginPages.waits.delete(get);
      const { frame } = pluginPages;
      if (next && frame?.isConnected && next.from === frame.contentWindow) pluginPageAnswer(next);
    }, ms);
  // '*': the frame's origin is no one's, so it cannot be named. Only that frame gets it.
  const give = (data) => from.postMessage({ ravenseat: 1, get, id, data }, '*');
  if (get !== 'panels') {
    hold(PLUGIN_PAGE_ANSWER_MS);
    return give(t.data ? PLUGIN_PAGE_DATA[get](t.data) : null);
  }
  const { frame, root } = pluginPages;
  pluginPagePanels(root.dataset.page.split('/')[0], frame)
    .catch(() => null) // error-ignored: null says that there is no answer now, and the page keeps what it has
    .then((data) => {
      hold(PLUGIN_PANEL_SOON_MS);
      if (pluginPages.frame === frame && frame.isConnected) give(data);
    });
}
window.addEventListener('message', pluginPageMessage);

// ---- The Plugins tab ----

/** Saves the pages in the menu and draws the menu and the tab again. */
function pluginPagePick(ids) {
  store.setItem(PLUGIN_PAGE_STORE, JSON.stringify(ids));
  renderPlugins();
  pluginPagesAsk();
}

/** Moves a page one place in the menu. here: the pages of the menu that can be shown, in order; the others keep their pick. */
function pluginPageMove(id, step, here) {
  const at = here.indexOf(id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= here.length) return;
  const next = [...here];
  [next[at], next[to]] = [next[to], next[at]];
  pluginPagePick([...next, ...pluginPagePicks().filter((x) => !here.includes(x))]);
}

/** Why a page of the menu does not load, in the rows that are drawn (the tab is not drawn again: the user may be typing). */
function pluginPageLines(box = document) {
  for (const line of box.querySelectorAll('[data-page-line]')) {
    const r = pluginPages.rows?.find((x) => x.id === line.dataset.pageLine);
    line.hidden = !r?.error;
    line.textContent = r?.error ? `${r.title} does not load: ${r.error}.` : '';
  }
}

/** A plugin's pages in its row on the Plugins tab: in the menu or not, and where. Null for one with no pages. */
function pluginPagePicker(p, installed) {
  const pages = p.pages ?? [];
  if (!pages.length) return null;
  const titles = pages.map((x) => x.title).join(', ');
  if (p.pagesProblem) return el('p', { class: 'plugin-meta', text: `Pages that are not shown: ${titles}. Why: ${p.pagesProblem}.` });
  if (!p.on.length) return el('p', { class: 'plugin-meta', text: `Pages for the board: ${titles}. Turn the plugin on to show them.` });
  const can = installed.filter((x) => x.on.length && !x.pagesProblem).flatMap((x) => (x.pages ?? []).map((y) => `${x.name}/${y.name}`));
  const here = pluginPagePicks().filter((id) => can.includes(id));
  const box = el(
    'div',
    { class: 'plugin-panel-picks', role: 'group', 'aria-label': `Pages of ${p.title}` },
    pages.map((x) => {
      const id = `${p.name}/${x.name}`;
      const on = here.includes(id);
      const move = on && here.length > 1;
      return [
        el(
          'div',
          { class: 'plugin-actions' },
          el('label', null,
            el('input', { type: 'checkbox', checked: on, 'data-focus': `page-on:${id}`, onchange: (e) => pluginPagePick(e.target.checked ? [...pluginPagePicks(), id] : pluginPagePicks().filter((y) => y !== id)) }),
            ` Show the page ${x.title} in the menu`),
          move ? pluginButton('Left', `page-left:${id}`, () => pluginPageMove(id, -1, here), `Move ${x.title} left in the menu`) : null,
          move ? pluginButton('Right', `page-right:${id}`, () => pluginPageMove(id, 1, here), `Move ${x.title} right in the menu`) : null,
          move ? el('span', { class: 'plugin-meta', text: `${here.indexOf(id) + 1} of ${here.length}` }) : null,
        ),
        el('p', { class: 'plugin-warning', role: 'status', 'data-page-line': id, hidden: true }),
      ];
    }),
    el('p', { class: 'plugin-meta', text: 'Your pages stand after the built-in tabs. The choice is kept in this browser.' }),
  );
  pluginPageLines(box);
  return box;
}
