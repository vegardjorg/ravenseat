// =============================================================
// pluginPanels.js: the panels of the user's plugins, in Statistics and on top of Flat (PLUGIN-PANELS-1).
//
// A plugin gives data only (lib/pluginPanels.js): a number, a list, a small table or a simple chart. This file draws it. The
// page holds the key that gives every owner action, so a plugin's texts go through el({ text }) or as text children only:
// never innerHTML, never a link or an address from a plugin.
//
// The user picks the place (Statistics, the default; top of Flat; not shown) and the order on the Plugins tab
// (pluginPanelPicker, drawn by board/hooks.js). Both are kept in this browser, like the other choices of how the board looks.
// The page asks only for the panels of the view it shows, so a plugin that is not shown does not run. The server answers
// with what it has (GET /api/plugins?panels=1), and the page asks again soon while a plugin is still at work.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md); loaded right after hooks.js. Tested in
// tests/orchestrator/lib/__tests__/boardPlugins.test.ts.
// =============================================================
'use strict';

const PLUGIN_PANEL_STORE = 'queue-board-plugin-panels';
const PLUGIN_PANEL_PLACES = [
  ['statistics', 'Statistics'],
  ['flat', 'Top of Flat'],
  ['off', 'Not shown'],
];
/** How long the page waits before it asks again: a plugin is at work, or all have answered. */
const PLUGIN_PANEL_SOON_MS = 2_000;
const PLUGIN_PANEL_AGAIN_MS = 30_000;

// ---- What the page has ----
const pluginPanels = {
  rows: new Map(), // id ("plugin/panel") → the server's row
  asking: new Set(), // the views with a request on its way
  asked: {}, // view → when it was last asked for
  timer: 0,
};

/** The user's picks: { place: { id: place }, order: [id] }. Broken or empty storage gives the defaults. */
function pluginPanelPicks() {
  let saved = null;
  try {
    saved = JSON.parse(store.getItem(PLUGIN_PANEL_STORE) ?? 'null');
  } catch {
    saved = null; // error-ignored: the defaults
  }
  const place = new Map(Object.entries(saved?.place ?? {}).filter(([, v]) => PLUGIN_PANEL_PLACES.some(([key]) => key === v)));
  return { place, order: Array.isArray(saved?.order) ? saved.order.filter((x) => typeof x === 'string') : [] };
}
const pluginPanelSave = ({ place, order }) => store.setItem(PLUGIN_PANEL_STORE, JSON.stringify({ place: Object.fromEntries(place), order }));
const pluginPanelPlace = (id, picks = pluginPanelPicks()) => picks.place.get(id) ?? 'statistics';

/** The ids that stand in `place`, in the user's order; one the user never moved comes last. */
function pluginPanelsIn(place, ids, picks = pluginPanelPicks()) {
  const at = (id) => (picks.order.includes(id) ? picks.order.indexOf(id) : Infinity);
  return ids
    .map((id, i) => ({ id, i, at: at(id) }))
    .filter((x) => pluginPanelPlace(x.id, picks) === place)
    .sort((a, b) => (a.at === b.at ? a.i - b.i : a.at - b.at))
    .map((x) => x.id);
}

const pluginPanelsOn = () => !demoOn() && featureOn('plugins');
/** The blocks on the page for one view. */
const pluginPanelBoxes = (view) => [...document.querySelectorAll('.plugin-panels')].filter((x) => x.dataset.place === view);

// ---- Asking ----

/** What a view asks for: the query, and which of the rows the page has it covers. Null: nothing stands there. */
function pluginPanelQuery(view) {
  const picks = pluginPanelPicks();
  const placed = (test) => [...picks.place].filter(([, place]) => test(place)).map(([id]) => id);
  if (view === 'flat') {
    const only = placed((place) => place === 'flat');
    return only.length ? { query: `&only=${encodeURIComponent(only.join(','))}`, covers: (id) => only.includes(id) } : null;
  }
  const not = placed((place) => (view === 'statistics' ? place !== 'statistics' : place === 'off'));
  return { query: not.length ? `&not=${encodeURIComponent(not.join(','))}` : '', covers: (id) => !not.includes(id) };
}

/**
 * Asks for the panels of a view ('statistics', 'flat', or 'plugins' for all that are shown somewhere), and draws them when
 * the answer is here. A redraw of the board asks no more often than the timer does; now: the user changed something.
 */
async function pluginPanelsAsk(view, { now = false } = {}) {
  if (!pluginPanelsOn() || !t.key || t.keyInvalid) return;
  const what = pluginPanelQuery(view);
  if (!what || pluginPanels.asking.has(view)) return;
  if (!now && Date.now() - (pluginPanels.asked[view] ?? -Infinity) < PLUGIN_PANEL_SOON_MS) return pluginPanelsLater(view);
  pluginPanels.asking.add(view);
  pluginPanels.asked[view] = Date.now();
  try {
    const answer = await api(`/api/plugins?panels=1${what.query}`);
    const rows = Array.isArray(answer?.panels) ? answer.panels : [];
    for (const id of [...pluginPanels.rows.keys()]) if (what.covers(id)) pluginPanels.rows.delete(id);
    for (const r of rows) pluginPanels.rows.set(r.id, { ...r, landed: Date.now() });
  } catch {
    // error-ignored: the page keeps what it has, with its age, and the board itself says when the server is gone
  } finally {
    pluginPanels.asking.delete(view);
  }
  for (const box of document.querySelectorAll('.plugin-panels')) pluginPanelsFill(box);
  if (view === 'plugins') pluginPanelLines();
  pluginPanelsLater(view);
}

/** Asks again later, as long as the view is on the page. A page in the background waits. */
function pluginPanelsLater(view) {
  clearTimeout(pluginPanels.timer);
  // Only the rows this view asks for: one that stands elsewhere, or is not shown, is not updated by it and would stay at work.
  const what = pluginPanelQuery(view);
  const soon = [...pluginPanels.rows].some(([id, r]) => r.running && what?.covers(id));
  pluginPanels.timer = setTimeout(() => {
    if (!(view === 'plugins' ? pluginsOnScreen() : pluginPanelBoxes(view).length)) return;
    if (document.hidden) pluginPanelsLater(view);
    else pluginPanelsAsk(view, { now: true });
  }, soon ? PLUGIN_PANEL_SOON_MS : PLUGIN_PANEL_AGAIN_MS);
}

// ---- Drawing ----

/** An age in words. */
function pluginPanelAge(sec) {
  if (sec < 60) return 'less than a minute ago';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  return `${Math.floor(sec / 3600)} h ago`;
}

/** The one line under a panel: why it was not updated, its age when it is old, or that it waits. Null when it is fresh. */
function pluginPanelState(r) {
  const age = r.ageSec == null ? null : r.ageSec + (Date.now() - r.landed) / 1000;
  if (r.error) return { error: true, text: r.data ? `Could not be updated: ${r.error}. This is from ${pluginPanelAge(age)}.` : `Nothing to show: ${r.error}.` };
  if (!r.data) return { text: 'Waiting for the first answer …' };
  return age >= 180 ? { text: `From ${pluginPanelAge(age)}.` } : null;
}

/** The bars of a simple chart, each with its label and value as text. */
function pluginPanelChart(points) {
  const top = Math.max(...points.map((p) => p.value), 0) || 1;
  return el(
    'ul',
    { class: 'plugin-panel-chart' },
    points.map((p) => {
      const bar = s('svg', { viewBox: '0 0 100 8', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, s('rect', { width: String((p.value / top) * 100), height: '8' }));
      return el('li', null, el('span', { text: p.label }), bar, el('span', { class: 'plugin-panel-value', text: String(p.value) }));
    }),
  );
}

/** A panel's data as elements. */
function pluginPanelData(d) {
  if (d.kind === 'number') return el('p', { class: 'plugin-panel-number' }, el('strong', { text: d.value }), d.unit ? el('span', { text: ` ${d.unit}` }) : null);
  if (d.kind === 'chart' && d.points.length) return pluginPanelChart(d.points);
  if (d.kind === 'list' && d.items.length) return el('ul', { class: 'plugin-panel-list' }, d.items.map((x) => el('li', { text: x })));
  if (d.kind === 'table' && d.rows.length)
    return el(
      'table',
      null,
      el('thead', null, el('tr', null, d.columns.map((x) => el('th', { scope: 'col', text: x })))),
      el('tbody', null, d.rows.map((r) => el('tr', null, r.map((x) => el('td', { text: x }))))),
    );
  return el('p', { class: 'plugin-meta', text: 'Nothing here now.' });
}

function pluginPanelCard(r) {
  const state = pluginPanelState(r);
  return el(
    'article',
    { class: 'plugin-panel', 'data-panel': r.id },
    el('h3', { text: r.title }),
    r.data ? el('div', { class: 'plugin-panel-body', tabindex: 0, role: 'group', 'aria-label': r.title }, pluginPanelData(r.data)) : null,
    r.data?.note ? el('p', { class: 'plugin-meta', text: r.data.note }) : null,
    state ? el('p', { class: state.error ? 'plugin-warning' : 'plugin-meta', text: state.text }) : null,
    el('p', { class: 'plugin-meta', text: `From the plugin ${r.pluginTitle}` }),
  );
}

/** Draws a block's panels from what the page has; hidden without any. One that would look the same is left as it is. */
function pluginPanelsFill(box) {
  const ids = pluginPanelsOn() ? pluginPanelsIn(box.dataset.place, [...pluginPanels.rows.keys()]) : [];
  const rows = ids.map((id) => pluginPanels.rows.get(id));
  const look = JSON.stringify(rows.map((r) => [r.id, r.title, r.pluginTitle, r.data, pluginPanelState(r)]));
  if (box.pluginPanelsLook === look) return;
  box.pluginPanelsLook = look;
  box.hidden = !rows.length;
  box.replaceChildren(...rows.map(pluginPanelCard));
}

/** The block of one place, for the view that draws itself (statistics.js, draw.js). */
function pluginPanelsBlock(place) {
  const box = el('section', { class: 'plugin-panels', 'data-place': place, 'aria-label': 'From your plugins' });
  pluginPanelsFill(box);
  pluginPanelsAsk(place);
  return box;
}

// ---- The Plugins tab ----

/** Saves a pick and draws the tab again. */
function pluginPanelPick(picks) {
  pluginPanelSave(picks);
  renderPlugins();
  pluginPanelsAsk('plugins', { now: true });
}

/** Moves a panel one place up or down among the ones in its place. ids: all panels, as the tab lists them. */
function pluginPanelMove(id, step, ids) {
  const picks = pluginPanelPicks();
  const here = pluginPanelsIn(pluginPanelPlace(id, picks), ids, picks);
  const at = here.indexOf(id);
  const to = at + step;
  if (at < 0 || to < 0 || to >= here.length) return;
  [here[at], here[to]] = [here[to], here[at]];
  pluginPanelPick({ ...picks, order: [...here, ...picks.order.filter((x) => !here.includes(x))] });
}

/** A line per panel with a problem, in the rows that are drawn (the tab is not drawn again: the user may be typing). */
function pluginPanelLines() {
  for (const line of document.querySelectorAll('[data-panel-line]')) {
    const r = pluginPanels.rows.get(line.dataset.panelLine);
    line.hidden = !r?.error;
    line.textContent = r?.error ? `${r.title}: ${r.error}.` : '';
  }
}

/** Where a plugin's panels stand and in which order, in its row on the Plugins tab. Null for one with no panels. */
function pluginPanelPicker(p, installed) {
  const panels = p.panels ?? [];
  if (!panels.length) return null;
  const titles = panels.map((x) => x.title).join(', ');
  if (p.panelsRun === false) return el('p', { class: 'plugin-meta', text: `Panels that are not run: ${titles}. The plugin's file must have "needs": ["panels"].` });
  if (!p.on.length) return el('p', { class: 'plugin-meta', text: `Panels for the board: ${titles}. Turn the plugin on to show them.` });
  const ids = installed.filter((x) => x.on.length && x.panelsRun !== false).flatMap((x) => (x.panels ?? []).map((y) => `${x.name}/${y.name}`));
  const picks = pluginPanelPicks();
  return el(
    'div',
    { class: 'plugin-panel-picks', role: 'group', 'aria-label': `Panels of ${p.title}` },
    panels.map((x) => {
      const id = `${p.name}/${x.name}`;
      const place = pluginPanelPlace(id, picks);
      const here = pluginPanelsIn(place, ids, picks);
      const select = el(
        'select',
        {
          'aria-label': `Where to show ${x.title}`,
          'data-focus': `panel-place:${id}`,
          onchange: (e) => {
            const now = pluginPanelPicks();
            now.place.set(id, e.target.value);
            pluginPanelPick(now);
          },
        },
        PLUGIN_PANEL_PLACES.map(([value, words]) => el('option', { value, text: words, selected: value === place })),
      );
      const move = place !== 'off' && here.length > 1;
      const r = pluginPanels.rows.get(id);
      return [
        el(
          'div',
          { class: 'plugin-actions' },
          el('span', { text: `Panel: ${x.title}` }),
          select,
          move ? pluginButton('Up', `panel-up:${id}`, () => pluginPanelMove(id, -1, ids), `Move ${x.title} up`) : null,
          move ? pluginButton('Down', `panel-down:${id}`, () => pluginPanelMove(id, 1, ids), `Move ${x.title} down`) : null,
          move ? el('span', { class: 'plugin-meta', text: `${here.indexOf(id) + 1} of ${here.length}` }) : null,
        ),
        el('p', { class: 'plugin-warning', role: 'status', 'data-panel-line': id, hidden: !r?.error, text: r?.error ? `${r.title}: ${r.error}.` : '' }),
      ];
    }),
    el('p', { class: 'plugin-meta', text: 'The place and the order are kept in this browser.' }),
  );
}
