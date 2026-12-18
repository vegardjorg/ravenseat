// =============================================================
// top.js: the top: the theme, the sections in the gear, the modules (features in queue.config.json)
// and the view tabs.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- The top ----
// Three options, System, Light and Dark. "System" removes the choice from localStorage and follows
// the operating system. The theme is chosen only in the settings (the gear), as three radio buttons; the button
// at the top is removed to give room to the two rows.
function themeSelected() {
  return window.QueueA11y.themeFromSaved(store.getItem('queue-board-theme'));
}
function setTheme(option) {
  const html = document.documentElement;
  if (option === 'light' || option === 'dark') {
    html.dataset.theme = option;
    store.setItem('queue-board-theme', option);
  } else if (option === 'system') {
    delete html.dataset.theme;
    store.removeItem('queue-board-theme');
  }
  const now = themeSelected();
  // The radio buttons in the settings follow along when the panel is open.
  for (const r of panel.querySelectorAll('input[name="theme-option"]')) r.checked = r.value === now;
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => setTheme());

// ---- The room tabs and the status (board steps B6 and B27) ----
// Each room tab gets a 16 px icon before its text, and the text goes in a label that keeps the width of its bold form
// (tabLabel in core.js). The icon is aria-hidden, so the tab's name, its role and the arrow keys of the tab list are
// unchanged. Decisions redraws its own tab (drawDecisionsTab in board/decide.js) the same way.
for (const [id, name] of [
  ['room-plans', 'tab-plans'],
  ['room-queue', 'tab-queue'],
  ['show-decisions', 'tab-decisions'],
  ['show-checks', 'tab-checks'],
]) {
  const tab = $(id);
  if (!tab || tab.querySelector('svg.icon')) continue;
  tab.replaceChildren(icon(name), tabLabel(tab.textContent.trim()));
}
// The view tabs (Flat, Project lanes, Focus, Dependencies, Cloud, Statistics) are bold when chosen too, so their text
// goes in the same width-keeping label: choosing a view no longer moves the tabs after it by a few pixels.
for (const id of ['show-flat', 'show-lanes', 'show-plan', 'show-graph', 'show-timeline', 'show-cloud', 'show-statistics']) {
  const tab = $(id);
  if (!tab || tab.querySelector('.tab-label')) continue;
  tab.replaceChildren(tabLabel(tab.textContent.trim()));
}
// The status text is clipped with an ellipsis when it is long (board.css .status), so its full text is also the
// tooltip. One observer covers every place that sets it (api.js, interact.js, views.js); the live region still
// gives a screen reader the whole text.
{
  const status = $('status');
  const copy = () => {
    status.title = status.textContent;
  };
  new MutationObserver(copy).observe(status, { childList: true, characterData: true, subtree: true });
  copy();
}

/** The help lives in the gear. The button switches the panel's content to "How to use the board". */
function helpSection() {
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-help' },
    el('h3', { id: 'setting-help', class: 'setting-title', text: 'Help' }),
    // The two buttons sit in a row with a gap (owner 23.11: they were flush against each other).
    el(
      'div',
      { class: 'setting-buttons' },
      // The id is where "Back to menu" in the help puts focus (B9).
      el('button', {
        id: 'settings-open-help',
        type: 'button',
        class: 'button button-outline',
        text: 'How to use the board',
        onclick: () => {
          openHelp({ fromSettings: true });
        },
      }),
      // J3: the shortcut overview (board/keys.js), also when the shortcuts are off, so they can be turned on there.
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: 'Keyboard shortcuts',
        'aria-keyshortcuts': 'Shift+?',
        onclick: () => {
          closePanel();
          window.QueueKeys?.open();
        },
      }),
    ),
  );
}

/** Theme in the settings: System, Light and Dark as a radio group. */
function themeSection() {
  const now = themeSelected();
  return el(
    'fieldset',
    { class: 'setting theme-option' },
    el('legend', { class: 'setting-title', text: 'Theme' }),
    window.QueueA11y.THEME_OPTION.map(({ val, text }) =>
      el(
        'label',
        { class: 'theme-row' },
        el('input', {
          type: 'radio',
          name: 'theme-option',
          value: val,
          checked: val === now,
          onchange: () => setTheme(val),
        }),
        val === 'system' ? `${text} (follows the operating system)` : text,
      ),
    ),
  );
}

/**
 * The picture in the top corner and how much it says. A switch picks the Ravenseat logo (the default, which never
 * talks) or the mascot. The speech choice, Chatty, Events only or Off (stored in localStorage by mascot.js), applies
 * to the mascot only. When the server has turned the mascot off (board.mascot "off" in queue.config.json, or
 * --mascot off), the speech choice is locked.
 */
function mascotSection() {
  const m = window.QueueMascotView;
  if (!m) return el('div', { hidden: true });
  const now = m.mode();
  // Hidden completely: the speech choice has no effect until the mascot is shown again.
  const locked = m.locked() || m.isHidden();
  return el(
    'fieldset',
    { class: 'setting theme-option' },
    el('legend', { class: 'setting-title', text: 'Logo and mascot' }),
    figureSwitch(),
    el('p', {
      class: 'setting-explanation',
      text:
        'Speech bubbles show only with the mascot; the logo never talks. How often the mascot talks: ' +
        'Off keeps the picture and turns the bubbles off.',
    }),
    m.MODE_OPTIONS.map(({ val, text }) =>
      el(
        'label',
        { class: 'theme-row' },
        el('input', {
          type: 'radio',
          name: 'mascot-option',
          value: val,
          checked: val === now,
          disabled: locked,
          onchange: () => m.setMode(val),
        }),
        text,
      ),
    ),
    m.locked()
      ? el('p', {
          class: 'empty',
          text: 'Turned off for this board (board.mascot in queue.config.json or --mascot off).',
        })
      : null,
    hideMascotField(m),
  );
}

/** The switch between the Ravenseat logo (off, the default) and the mascot (on). Stored per browser (board/start.js). */
function figureSwitch() {
  return el(
    'label',
    { class: 'figure-switch' },
    el('input', {
      type: 'checkbox',
      class: 'switch',
      role: 'switch',
      id: 'figure-switch',
      checked: figure() === 'mascot',
      onchange: (e) => setFigure(e.target.checked ? 'mascot' : 'logo'),
    }),
    'Show the mascot instead of the logo',
  );
}

/** The whole picture (logo or mascot, and the bubbles) can be hidden in this browser, and shown again. */
function hideMascotField(m) {
  if (!m.hideMascot) return null;
  if (m.isHidden()) {
    return el(
      'div',
      { class: 'setting-field' },
      el('p', { class: 'setting-explanation', text: 'The picture is hidden in this browser.' }),
      el(
        'div',
        { class: 'setting-control' },
        el('button', {
          type: 'button',
          class: 'button button-muted',
          text: 'Show the picture again',
          onclick: () => {
            m.showMascot();
            drawSettings();
          },
        }),
      ),
    );
  }
  return el(
    'div',
    { class: 'setting-field' },
    el('p', {
      class: 'setting-explanation',
      text: 'Removes the picture and the bubbles in this browser. You can show it again here.',
    }),
    el(
      'div',
      { class: 'setting-control' },
      el('button', {
        type: 'button',
        class: 'button button-muted',
        text: 'Hide the picture completely',
        onclick: () => {
          m.hideMascot();
          drawSettings();
        },
      }),
    ),
  );
}

// ---- Modules (features in queue.config.json; the server sends them resolved with the state) ----
/** Is the module on? Without the field (a board server older than the switches) everything is on, as before. */
function featureOn(name) {
  const f = t.data?.features;
  return !f || f[name] === true;
}
/**
 * Hides the tabs and the Plans button of the modules that are off, and leaves a view (or the Plans room) that was
 * just switched off. Runs on every new state; cheap.
 */
function applyFeatures() {
  for (const [view, name] of Object.entries(VIEW_FEATURE)) $(`show-${view}`).hidden = !featureOn(name);
  // The Cloud tab comes with the module (board.showCloud is gone since SETTINGS-CUT-A).
  // The Timeline tab (T-A) follows board.timeline; a view that was just switched off goes back to Flat.
  $('show-timeline').hidden = !timelineOn();
  if (t.view === 'timeline' && t.data && !timelineOn()) setView('flat');
  if (VIEW_FEATURE[t.view] && !featureOn(VIEW_FEATURE[t.view])) setView('flat');
  $('room-plans').hidden = !featureOn('plans');
  // Plans redraws only when the switches themselves changed (not on every poll).
  const key = JSON.stringify(t.data?.features ?? null);
  if (key !== t.featuresKey) {
    t.featuresKey = key;
    window.QueuePlans?.featuresChanged?.();
  }
}
window.QueueFeatures = { on: featureOn };

/**
 * The gear's "Modules" section: each module on or off, read only (the switch is the file). skip(name) leaves out a
 * module that has its own row with a real switch in Settings (B8: one place per setting); with none left there is no
 * section.
 */
function modulesSection(skip = () => false) {
  const f = t.data?.features;
  if (!f) return null;
  // The cloud has its own section with a real switch.
  const names = Object.keys(f).filter((name) => name !== 'cloud' && !skip(name));
  if (!names.length) return null;
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-modules' },
    el('h3', { id: 'setting-modules', class: 'setting-title', text: 'Modules (read only)' }),
    el(
      'dl',
      { class: 'facts' },
      // flatMap: el() flattens only one level, so each dt/dd pair is spread here.
      names.flatMap((name) => [
        el('dt', { text: FEATURE_LABEL[name] ?? name }),
        el('dd', {
          text: `${f[name] ? 'On' : 'Off'}: set features.${name} in queue.config.json to change`,
        }),
      ]),
    ),
    el('p', {
      class: 'setting-source',
      text: 'The board reads queue.config.json when it starts: restart it after a change.',
    }),
  );
}

/**
 * One setting in the gear's Cloud section: a switch, a list or a number. Every change is `ravenseat cloud set`, the same command
 * Claude Code runs, and the server re-reads the file for the next state. A value that weakens a guard (collect auto, owner
 * decision 2026-11-12) comes back 422 from the server, and writeWithWeaken opens the warning dialog: only its completed
 * slide sends the change again. Cancelled = null: nothing was written, and the redraw puts the old value back.
 */
function cloudSettingRow(s) {
  const inputId = `cloud-setting-${s.key}`;
  const save = async (value) => {
    try {
      const answer = await writeWithWeaken('/api/action', { type: 'cloud-setting', key: s.key, value }, null);
      if (answer) message(`${s.label}: ${value}.`);
    } catch (e) {
      message(`Could not save: ${e.message}`, true);
    }
    await update(true);
    if (t.setting) drawSettings();
  };
  const described = { 'aria-describedby': `${inputId}-help` };
  let input;
  if (s.kind === 'switch') {
    input = el('input', { id: inputId, type: 'checkbox', role: 'switch', class: 'switch', checked: s.value === true, ...described });
    input.addEventListener('change', () => save(input.checked ? 'on' : 'off'));
  } else if (s.kind === 'choice') {
    input = el('select', { id: inputId, ...described }, s.choices.map((c) => el('option', { value: c, text: c, selected: c === s.value })));
    input.addEventListener('change', () => save(input.value));
  } else {
    input = el('input', { id: inputId, class: 'cloud-setting-number', type: 'number', min: '1', step: '1', value: String(s.value), ...described });
    input.addEventListener('change', () => save(input.value));
  }
  return el(
    'div',
    null,
    el('div', { class: 'helper-head' }, input, el('label', { for: inputId, text: s.label })),
    el('p', { id: `${inputId}-help`, class: 'setting-explanation', text: s.help }),
  );
}

/**
 * The gear's "Cloud" section. The first switch is all of the cloud part: off, nothing about the cloud shows anywhere. The rest only
 * shows with it on. Changes run `ravenseat cloud on|off` and `cloud set`, the same commands Claude Code can run.
 */
function boardSection() {
  if (!t.data) return null;
  const cloudModule = featureOn('cloud');
  const main = el('input', {
    id: 'cloud-module',
    type: 'checkbox',
    role: 'switch',
    class: 'switch',
    checked: cloudModule,
    'aria-describedby': 'cloud-module-help',
  });
  main.addEventListener('change', async () => {
    main.disabled = true;
    try {
      const answer = await writeWithGuard('/api/action', { type: 'cloud-switch', on: main.checked });
      if (answer) message(main.checked ? 'Cloud is on.' : 'Cloud is off, and hidden. Your settings are kept.');
    } catch (e) {
      message(`Could not save: ${e.message}`, true);
    }
    await update(true);
    if (t.setting) drawSettings();
  });
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-board' },
    el('h3', { id: 'setting-board', class: 'setting-title', text: 'Cloud' }),
    el('div', { class: 'helper-head' }, main, el('label', { for: 'cloud-module', text: 'Use cloud sessions' })),
    el('p', {
      id: 'cloud-module-help',
      class: 'setting-explanation',
      text: 'Tracks that run in Claude Code on the web, on your plan. Off hides all of it. What it needs: ravenseat cloud setup.',
    }),
    cloudModule ? (t.data?.cloudSettings ?? []).map(cloudSettingRow) : null,
    cloudModule
      ? el('p', {
          id: 'board-show-cloud-help',
          class: 'setting-explanation',
          text: 'Everything here is saved for everyone. Claude Code: ravenseat cloud settings.',
        })
      : null,
  );
}

/** The first-run card: the queue has nothing open, so the columns would only say "Nothing here.". */
function onboardingCard() {
  const code = (text) => el('code', { text });
  return el(
    'section',
    { class: 'onboarding', 'aria-labelledby': 'onboarding-title' },
    el('h2', { id: 'onboarding-title', class: 'onboarding-title', text: 'The queue is empty' }),
    el('p', { text: 'Three steps to get work flowing:' }),
    el(
      'ol',
      { class: 'onboarding-steps' },
      el(
        'li',
        null,
        el('strong', { text: 'Add work: ' }),
        'say "add to the queue" in Claude Code (or ',
        code('ravenseat add --file task.json'),
        ').',
      ),
      el('li', null, el('strong', { text: 'Start the queue: ' }), code('/ravenseat:queue'), '.'),
      el(
        'li',
        null,
        el('strong', { text: 'Waiting on you: ' }),
        'answer questions in Decisions (the red count on the menu item) when the queue needs you.',
      ),
    ),
    t.data?.checks?.next
      ? el('p', null, 'When you are ready: ', code('/ravenseat:kickstart'), ' adds automatic checks one step at a time. It is optional.')
      : null,
    el('button', {
      type: 'button',
      class: 'link-button',
      text: 'How to use the board',
      onclick: openHelp,
    }),
  );
}

/**
 * Scrolls a tab into sight inside its own tab row, when the row scrolls sideways (below 1200 px the view tabs scroll in
 * their row, and at 390 px Statistics sat past the right edge with only its underline in view). Only the row moves:
 * scrollIntoView could also scroll the page. A margin of 8 px keeps the focus ring in view.
 */
function tabIntoView(tab) {
  const row = tab?.parentElement;
  if (!row || !(row.scrollWidth > row.clientWidth)) return;
  const r = row.getBoundingClientRect();
  const b = tab.getBoundingClientRect();
  if (b.left < r.left) row.scrollLeft -= r.left - b.left + 8;
  else if (b.right > r.right) row.scrollLeft += b.right - r.right + 8;
}

/**
 * The red dot with a count on a room menu item (CHK-UI, owner 10.12): Decisions counts the decide list, Checks what
 * needs the owner there (checks.js checksAttention). Both the same marker (board.css .has-marker[data-count]); no
 * marker at 0. `n` null means "something, count not known yet": the plain dot. The accessible name says the number.
 */
function drawMenuMarker(tab, name, n, words) {
  if (!tab) return;
  const on = n == null || n > 0;
  tab.classList.toggle('has-marker', on);
  if (on && n) tab.dataset.count = String(n);
  else delete tab.dataset.count;
  tab.setAttribute('aria-label', !on ? name : n ? `${name}, ${n} ${n === 1 ? words[0] : words[1]}` : `${name}, ${words[2]}`);
}

/**
 * The markers on Decisions and Checks. The count on Decisions replaces the "Waiting on you" button (owner 10.12: both led
 * to the same place). Called with every state (checks.js drawChecksTab) and after a checks read.
 */
function drawMenuMarkers() {
  const decisions = typeof DV === 'function' && DV() && typeof decisionItems === 'function' ? decisionItems().length : (t.data?.inbox?.count ?? 0);
  drawMenuMarker($('show-decisions'), 'Decisions', decisions, ['waiting', 'waiting', 'something waiting']);
  const checks = $('show-checks');
  if (!checks) return;
  // Before the first report the server's marker (a high suggestion is open) gives the dot without a number.
  const known = typeof checksAttention === 'function' ? checksAttention(t.checks?.report) : null;
  const n = !t.data?.checksPanel ? 0 : known == null ? (t.data?.checksMarker === true ? null : 0) : known;
  drawMenuMarker(checks, 'Checks', n, ['needs attention', 'need attention', 'an important suggestion is open']);
}

function setView(v) {
  t.view = v;
  // 'decisions' (board/decide.js) and 'checks' (board/checks.js) are not VIEWS tabs and are not saved: the board picks
  // Decisions on load when anything waits on the owner. The queue view the owner had is kept for the way back.
  if (v !== 'decisions' && v !== 'checks') {
    store.setItem('queue-board-view', v);
    if (t.decide) t.decide.queueView = v;
  }
  if (typeof drawRoomTabs === 'function') drawRoomTabs();
  // Real tabs. The selected tab is the only tab stop in the tab list (roving tabindex).
  // In Decisions and Checks no view tab is selected; the one the owner had stays the tab stop.
  const stop = v === 'decisions' || v === 'checks' ? (t.decide?.queueView ?? 'flat') : v;
  for (const x of VIEWS) {
    const tab = $(`show-${x}`);
    tab.setAttribute('aria-selected', x === v ? 'true' : 'false');
    tab.tabIndex = x === stop ? 0 : -1;
  }
  tabIntoView($(`show-${stop}`));
  // UX-1: row 2 (the view tabs, the search and the grouping) is hidden on Decisions and Checks, as on Plans: it was a
  // greyed but clickable row there. The top keeps its two fixed rows (board.css .top), so nothing below moves.
  const room = v === 'decisions' || v === 'checks';
  $('tabs').classList.toggle('is-muted', room);
  const row2 = $('tabs').closest('.top-row2');
  if (row2) row2.hidden = room;
  // The status line (focus and Next up) follows the view at once, not only on the next draw (board/views.js).
  if (typeof drawStatusLine === 'function') drawStatusLine();
  if (v === 'statistics') {
    closeFilter(false);
    getStatistics();
  }
  if (v === 'cloud') {
    closeFilter(false);
    getCloudQueue();
  }
  if (v === 'timeline') {
    closeFilter(false);
    getTimeline();
  }
  // The plan shows areas and projects, and Checks has no cards: the Filter menu (with the quick and saved filters,
  // QA-1d) is closed.
  if (v === 'checks' || v === 'plan') closeFilter(false);
  // The view stands in the address (J2, board/route.js).
  if (typeof syncRoute === 'function') syncRoute();
}
for (const x of VIEWS)
  $(`show-${x}`).addEventListener('click', () => {
    setView(x);
    draw();
  });
// The arrow keys, Home and End move focus between the tabs; Enter or Space selects (manual activation, because a
// drawing of the board can take time).
$('tabs').addEventListener('keydown', (e) => {
  const tabs = VIEWS.map((x) => $(`show-${x}`)).filter((b) => !b.hidden); // a module that is off has no tab
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const j = window.QueueA11y.tabMeasure(tabs.length, i, e.key);
  if (j == null) return;
  e.preventDefault();
  tabs[i].tabIndex = -1;
  tabs[j].tabIndex = 0;
  tabs[j].focus();
});
// If focus leaves the tab list without anything being selected, the selected tab is the tab stop again.
$('tabs').addEventListener('focusout', (e) => {
  if ($('tabs').contains(e.relatedTarget)) return;
  const current = t.view === 'decisions' || t.view === 'checks' ? (t.decide?.queueView ?? 'flat') : t.view;
  for (const x of VIEWS) $(`show-${x}`).tabIndex = x === current ? 0 : -1;
});

// The statistics are fetched when the view is open (the server caches; "unchanged" when nothing is new).
// FIX-STATS-RACE-1 (H7): a call while a fetch runs (a window pick, a poll) is kept in statRefetch, not dropped; the
// answer of a window that is no longer the chosen one is dropped, and the fetch runs again for the chosen window.
// STATS-INSTANT-1: in parts (/api/statistics?part=): the tiles (summary) and the chosen tab first, the other tabs once
// the chosen tab answers,
// each kept in t.stat.parts with its window and version and drawn as it arrives. The summary is t.stat.data and
// t.stat.version too (a window pick drops that version: the "Updating to the N-day window" line).
let fetchingStat = false;
let statRefetch = false;
/** The order the parts are asked in: [the tiles and the chosen tab (asked at once), the other tabs (after the chosen tab)]. */
function statPartOrder() {
  const tabs = ['cost', 'flow', 'quality', 'machine'];
  const now = typeof statTabNow === 'function' ? statTabNow() : 'cost';
  const tab = tabs.includes(now) ? now : 'cost';
  return [['summary', tab], tabs.filter((x) => x !== tab)];
}
async function getStatistics() {
  if (!t.key) return;
  if (fetchingStat) {
    statRefetch = true;
    return;
  }
  fetchingStat = true;
  statRefetch = false;
  const reqDays = statDays();
  const hadError = t.stat.error != null;
  const parts = (t.stat.parts ??= {});
  let failed = null;
  // One part: asked with its version when the page has it for this window, kept and drawn when it is new or its
  // "updating" mark changed. The answer of a window that is no longer the chosen one is dropped.
  const one = async (name) => {
    const have = parts[name];
    const version = name === 'summary' ? t.stat.version : have?.days === reqDays ? have.version : null;
    try {
      const v = version ? `&version=${encodeURIComponent(version)}` : '';
      const answer = await api(`/api/statistics?days=${reqDays}&part=${name}${v}`);
      if (reqDays !== statDays()) return;
      const updating = Boolean(answer.updating);
      // A refresh that failed on the server: the last figures stay, with the reason and their time (stale).
      const stale = answer.stale ?? null;
      if (!answer.unchanged) {
        parts[name] = { days: reqDays, version: answer.version, data: answer.data, updating, stale };
        if (name === 'summary') {
          t.stat.data = answer.data;
          t.stat.version = answer.version;
        }
        if (t.view === 'statistics') draw();
      } else if (have && (have.updating !== updating || have.stale?.error !== stale?.error)) {
        have.updating = updating;
        have.stale = stale;
        if (t.view === 'statistics') draw();
      }
    } catch (e) {
      if (reqDays === statDays()) failed = e;
    }
  };
  try {
    const [[summary, tab], rest] = statPartOrder();
    // The other tabs are asked as soon as the chosen tab answers (not when the tiles do too), so each part that is
    // ready draws at once. The window changed meanwhile: the rest is not asked for the old one (the finally fetches again).
    const tiles = one(summary);
    const tabThenRest = one(tab).then(() => (reqDays === statDays() ? Promise.all(rest.map(one)) : null));
    await Promise.all([tiles, tabThenRest]);
    if (reqDays !== statDays()) return;
    if (failed) {
      t.stat.error = failed.message;
      if (t.view === 'statistics') draw();
    } else if (hadError) {
      t.stat.error = null;
      if (t.view === 'statistics') draw(); // recovery: the red banner goes
    }
  } finally {
    fetchingStat = false;
    if (statRefetch || reqDays !== statDays()) getStatistics();
  }
}
