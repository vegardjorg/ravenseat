// =============================================================
// plans.js: the Plans room on the queue board (see docs/board.md).
// Vanilla JS, no build step, no CDN.
//
// The board has two workspaces at the top: Plans and Queue. The room is in the url (`?room=plans`), together with the
// filters, the search, the selected entry and the tab, so the back button and bookmarks work. The Queue room is
// today's board (board.js), unchanged.
//
// Plans has three panes: filters with match counts (left), a foldable list module › project › entry with rolled-up
// progress (middle) and the detail panel with tabs (right). Above them sits the breadcrumb with copy buttons.
// All the rules (url, the facets, the tree, path, the copy lines, the queue status) are the pure functions in
// scripts/lib/queuePlanView.js (window.QueuePlanView, tested in jest); here is only the view and the interplay.
//
// Reading: GET /api/plans (plans.json and queue.json, read only, with a version so unchanged data is not sent again).
// The room writes nothing: changes to the plan register are made with `queue.mjs plan …` (and later batches).
// All text is set with textContent (never innerHTML), so content from the register cannot become HTML.
//
// The link to the queue: window.QueuePlans.openEntry(id) (marker on the queue cards) and window.QueueBoard.showTask(id)
// (the links in the Queue tab, set by board.js).
//
// The room has two surfaces, Plan entries and Documents and agreements (`surface=doc` in the url).
// The document surface is drawn by plans/documents.js (window.QueuePlanDoc.cells) with helpers from here.
//
// The plan entries can be shown as List or Priority map (`show=map`), and the deadline band sits above
// the panes. Both are drawn by plans/map.js (window.QueuePlanMap) with helpers from here; the map is the only thing in
// the room that writes (POST /api/plan-prioritize, after a preview).
//
// In addition Tree map (`show=treeMap`) and Dependencies (`show=dep`, the selection or the selected entry with
// its neighbors), drawn by plans/structure.js (window.QueuePlanStructure) with helpers from here. They write nothing.
//
// The Documents tab reads the sources (GET /api/doc), and the Unregistered box sits below the panes on the Plan
// entries surface with "New entry" and "Add as source" (preview first). Both are drawn by plans/read.js
// (window.QueuePlanRead) with helpers from here.
//
// The Legal and Launch surfaces are drawn by plans/legal.js
// (window.QueuePlanLegal), which also does its own write call (the lawyer package).
//
// The Overview surface (the start page when you enter Plans) is drawn by plans/overview.js
// (window.QueuePlanOverview). The keyboard (j, k, Enter, /, 1 to 4, c, x), Ctrl+K, multi select with the action bar,
// the row menu and "changed by session" live in plans/work.js (window.QueuePlanWork). Here is only the wiring, and the
// live update: a call to /api/plans with wait=1 that the server holds until the register changes.
//
// "Clean up plans" (PC-2) in the Plan entries toolbar opens the verdict panel drawn by plans/cleanup.js
// (window.QueuePlanCleanup, GET /api/plan-cleanup; Close, Keep and Add as task after a dry preview).
// =============================================================
'use strict';

(function () {
  const V = window.QueuePlanView;
  const $ = (id) => document.getElementById(id);
  const room = $('plans-room');
  const KEY = 'queue-board-key'; // same as board.js (sessionStorage)
  const OPEN_STORAGE = 'queue-board-plans-open';
  const FACET_STORAGE = 'queue-board-plans-facets';
  const VIEW_STORAGE = 'queue-board-plans-views';
  const CLOSED_STORAGE = 'queue-board-plans-doc-closed'; // the document groups you have closed
  // The Roadmap's choices per viewer (layout, group, compact, Details open on the plan page). Only a convenience: with
  // storage blocked the default applies (auto, by the width).
  const ROADMAP_STORAGE = 'queue-board-plans-roadmap';
  // The Roadmap's scroll boxes (data-scroll): the page part, the columns container, and each column's card list (P9).
  const ROADMAP_SCROLLS = ['roadmap', 'roadmap-columns'];
  const isRoadmapScroll = (n) => ROADMAP_SCROLLS.includes(n) || String(n).startsWith('roadmap-col:');

  const s = {
    data: null,
    version: null,
    error: null,
    fetching: false,
    state: V.readUrl(location.search),
    // The Plans state the last time the room was open, so "Plans" at the top takes you back to where you were.
    lastPlans: null,
    openOnes: new Set(readList(OPEN_STORAGE)),
    facetOpen: new Set(readList(FACET_STORAGE, ['module', 'pri'])),
    ownOnes: readList(VIEW_STORAGE).map(V.cleanOwnView).filter(Boolean),
    undo: [], // previous filter choices (search parts), for "Undo filter"
    drawer: false, // narrow screen: the filters of Documents and Legal are open as a drawer
    // P4: the open Filter, Sort or narrow "Filter and sort" menu (plans/filter.js), the "Save current as…" field and
    // what is typed in it, so a redraw from a live update keeps them as they were.
    menu: null,
    saveAsOpen: false,
    saveName: '',
    // P6: the "+ New plan" form (plans/capture.js): open, what is typed, busy while it saves, the last error.
    capture: { open: false, title: '', text: '', busy: false, error: null },
    // P7: the Inbox proposals (plans/triage.js): the open Edit form or Decline panel, the row that is saving, the error.
    triage: { edit: null, decline: null, busy: null, error: null },
    // PLANS-INBOX-UX-1: state for the dedicated full-width Inbox triage tab (plans/triage.js surface).
    inbox: { query: '', origin: 'all', project: '', selected: new Set(), limit: 50, bulkBusy: false, bulkError: null },
    // PC-2: the "Clean up plans" panel (plans/cleanup.js): open, the verdicts, reading, the selected rows, the dry preview
    // waiting for Confirm, a write on its way, the last error and whether the "no action" rows show.
    cleanup: { open: false, data: null, loading: false, selected: new Set(), preview: null, busy: false, error: null, showAll: false },
    // The Issues page (plans/issues.js): the last answer and when it was asked for, the read on its way, the write that
    // runs, the filters and how many rows show.
    issues: { data: null, error: null, at: 0, loading: null, busy: null, type: 'all', source: 'all', state: 'open', limit: window.QueuePlanIssues?.ROWS ?? 0 },
    closed: new Set(readList(CLOSED_STORAGE)), // closed document groups (open by default)
    roadmap: readObject(ROADMAP_STORAGE), // the viewer's Roadmap choices
    roadmapOpen: new Set(), // the Roadmap sections opened past the fold (this visit only)
    moreViews: false, // the More views disclosure is open
    pathCopyOpen: false, // P9: the breadcrumb's "Copy start line" menu is open
    announced: null, // P9: the search and filter the live region last spoke about
    // where the Roadmap (and its columns) was scrolled, [top, left] by data-scroll name, so Back from a plan page lands
    // in the same place
    roadmapScroll: {},
    // P5: the last answer from /api/plan-search: for which search and register version, the hits by plan id, the search
    // on its way (busy) and whether the server stopped at its limit (partial).
    docSearch: { q: '', version: null, hits: new Map(), busy: null, partial: false },
  };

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
    for (const b of children.flat()) if (b != null && b !== false) e.append(b);
    return e;
  }
  // PLAN-3a-QA1: the room is filled only with the parts that apply to the surface. Optional parts are null, and adding
  // them directly would insert a raw "null" text under the tabs (Element.append turns null into text).
  const fillRoom = (...children) => room.append(...V.roomChildren(children));
  function readList(key, standard = []) {
    try {
      const x = JSON.parse(localStorage.getItem(key) ?? 'null');
      return Array.isArray(x) ? x : standard;
    } catch {
      return standard;
    }
  }
  function readObject(key) {
    try {
      const x = JSON.parse(localStorage.getItem(key) ?? 'null');
      return x && typeof x === 'object' && !Array.isArray(x) ? x : {};
    } catch {
      return {};
    }
  }
  function save(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      /* private mode or full storage: applies only to this session */
    }
  }
  function message(text, error) {
    if (window.QueueBoard?.message) window.QueueBoard.message(text, error);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      // The confirmation shows exactly what was copied.
      message(`Copied: ${text}`);
    } catch {
      message(`Could not copy automatically. Select and copy it yourself: ${text}`, true);
    }
  }
  function copyButton(text, label, cls = 'button-small button-outline plans-copy') {
    return el('button', {
      type: 'button',
      class: cls,
      text: 'Copy',
      title: text,
      'aria-label': label,
      onclick: (e) => {
        e.stopPropagation();
        copy(text);
      },
    });
  }
  /**
   * A CLI command the board cannot run itself, as the same chip as on the board (cliChip in board/core.js, B31 X6):
   * "Claude Code:", the command, and "Copy", last in its text, never mid-sentence.
   */
  function cliChip(command) {
    return el(
      'span',
      { class: 'cli-chip' },
      el('span', { class: 'cli-chip-label', text: 'Claude Code:' }),
      el('code', { text: command }),
      copyButton(command, `Copy ${command}`, 'button-small button-outline'),
    );
  }
  const date = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? String(iso)
      : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  };
  const entryFor = (id) => s.data?.entries.find((p) => p.id === id) ?? null;

  // ---- P9: the live region ----
  // One polite live region next to the room, outside it: the room is redrawn as a whole, and a live region created
  // anew with its text already in it is often not read at all. It speaks only when the search or the filter changed
  // (not on the first draw, not on a live update), with the number of plans that match.
  const live = el('p', { class: 'hidden-for-eye', 'aria-live': 'polite', id: 'plans-live' });
  room.after(live);
  function announce(n) {
    const t = s.state;
    const key = `${t.search ?? ''}|${JSON.stringify(t.filter ?? {})}`;
    if (s.announced === null || key === s.announced) {
      s.announced = key;
      return;
    }
    s.announced = key;
    live.textContent = V.matchAnnouncement(n, Boolean(t.search) || V.countFilters(t.filter) > 0);
  }

  // ---- The room and the url ----
  const isPlans = () => s.state.room === 'plans';
  // The modules that can be switched off (features in queue.config.json; board.js sets window.QueueFeatures from the
  // state). The surfaces that belong to one; a surface that is off is not shown and its url falls back to the overview.
  const featureOn = (name) => window.QueueFeatures?.on(name) ?? true;
  const SURFACE_FEATURE = { jur: 'plans.legal', launch: 'plans.launch', doc: 'plans.documents' };
  // UXD-6: the app has one Decisions room (board/decide.js), so Plans has no Decisions surface of its own; an old link
  // with surface=decision falls back like a surface that is off.
  const REMOVED_SURFACES = new Set(['decision']);
  const surfaceOn = (id) => !REMOVED_SURFACES.has(id) && (!SURFACE_FEATURE[id] || featureOn(SURFACE_FEATURE[id]));
  const legalOn = () => featureOn('plans.legal');
  /**
   * Opens the app's Decisions room (board/decide.js), on the question `id` when given: decide.js takes the card key
   * `decide:<id>` (as graph.js does). Without decide.js's openDecisions the tab is clicked.
   */
  function openDecisions(id) {
    if (isPlans()) useState({ ...s.state, room: 'queue' });
    if (typeof window.openDecisions === 'function') window.openDecisions(id ? `decide:${id}` : undefined);
    else $('show-decisions')?.click();
  }
  function decisionsLink() {
    if (!$('show-decisions')) return null;
    return el('button', {
      type: 'button',
      class: 'link-button plans-decisions-link',
      text: 'Answer in Decisions',
      title: 'Owner questions are answered in the Decisions room',
      onclick: () => openDecisions(),
    });
  }
  /**
   * The detail panel's tabs (UXD-6): no Decisions tab (the owner questions are answered in the Decisions room), Legal
   * only with plans.legal on, and the sources are "Spec / Docs".
   */
  const TAB_TEXT = { doc: 'Spec / Docs' };
  function detailTabs() {
    return V.TABS.filter((f) => f.id !== 'decisions' && (f.id !== 'legal' || legalOn())).map((f) => ({
      ...f,
      text: TAB_TEXT[f.id] ?? f.text,
    }));
  }
  /** The word for a priority: "Owner" reads "Needs decision" (UXD-6, plain words); the rest as V.PRIORITY. */
  // The owner priority reads "Needs decision" in V.PRIORITY itself (UXD-6), so every place says the same.
  const priText = (val) => V.PRIORITY[val]?.text ?? val ?? 'unknown';
  /** The Now categories of a plan in words; "before prod" only with plans.launch on (UXD-6). '' when none. */
  const catText = (p) =>
    (p.now_category ?? [])
      .filter((k) => k !== 'for-prod' || featureOn('plans.launch'))
      .map((k) => V.CATEGORY[k] ?? k)
      .join(', ');

  /**
   * New state: the url is updated (push = a new step in the history; otherwise the step is replaced, e.g. while you
   * type in the search), the room is shown and Plans is drawn. The Queue room has no search part, so its address is as before.
   */
  function useState(fresh, { push = true, scroll = false, focus = null } = {}) {
    if (isPlans() && fresh.room !== 'plans') s.lastPlans = s.state;
    // an open Filter or Sort menu closes when you move to another surface, view or plan
    if (fresh.room !== s.state.room || fresh.surface !== s.state.surface || fresh.show !== s.state.show || fresh.entry !== s.state.entry)
      s.menu = null;
    s.state = fresh;
    const url = location.pathname + (fresh.room === 'plans' ? V.writeUrl(fresh) : '');
    if (url !== location.pathname + location.search) {
      if (push) history.pushState(null, '', url);
      else history.replaceState(null, '', url);
    }
    showRoom();
    // `focus`: the data-focus of the element that gets focus after drawing (the plan page's title, or the card you
    // came from when you go back to the Roadmap).
    if (isPlans()) draw({ scroll, focus });
  }

  /** Filter change: the previous choice goes on the undo stack. `opts` goes to useState (for example the focus). */
  function newFilter(filter, extra = {}, opts = {}) {
    const previous = V.writeUrl({ ...s.state, entry: null });
    s.undo.push(previous);
    if (s.undo.length > 20) s.undo.shift();
    useState({ ...s.state, filter, ...extra }, opts);
  }

  function showRoom() {
    const p = isPlans();
    document.body.classList.toggle('room-plans', p);
    room.hidden = !p;
    for (const [id, selected] of [
      ['room-plans', p],
      ['room-queue', !p],
    ]) {
      const b = $(id);
      b.setAttribute('aria-selected', selected ? 'true' : 'false');
      b.tabIndex = selected ? 0 : -1;
    }
    // The Decisions tab (board/decide.js) sits in the same tab list: it sets Queue and Decisions from the view.
    if (typeof drawRoomTabs === 'function') drawRoomTabs();
    document.title = p ? 'Plans' : 'Work queue';
    // The count of what waits on the owner goes back in front (J1, board/route.js).
    window.QueueRoute?.drawTitle?.();
    // BOARD-TITLE-OFF-1: the heading is hidden for the eye (index.html); it keeps the page name for screen readers.
    const h1 = document.querySelector('.top .title');
    if (h1) {
      h1.textContent = p ? 'Plans' : 'Work queue';
      h1.classList.add('hidden-for-eye');
    }
    if (p && !s.data) get();
  }

  window.addEventListener('popstate', () => {
    const fresh = V.readUrl(location.search);
    if (isPlans() && fresh.room !== 'plans') s.lastPlans = s.state;
    s.menu = null;
    s.state = fresh;
    showRoom();
    if (isPlans()) draw({ scroll: true });
  });

  function selectRoom(r) {
    if (r === 'plans') {
      if (isPlans()) return;
      // Plans opens where you were, else on the Roadmap.
      useState(s.lastPlans ?? V.readUrl(V.startSearch()));
    } else if (isPlans()) useState({ ...s.state, room: 'queue' });
  }
  $('room-plans').addEventListener('click', () => selectRoom('plans'));
  $('room-queue').addEventListener('click', () => selectRoom('queue'));
  // The room tabs: the arrow keys move focus, Enter or space selects (like the view tabs).
  $('room-option').addEventListener('keydown', (e) => {
    // Plans, Checks and Plugins can be off; Decisions, Checks, Plugins and the plugins' own pages come after Queue.
    const pages = $('room-option').querySelectorAll('.plugin-page-tab');
    const buttons = [$('room-plans'), $('room-queue'), $('show-decisions'), $('show-checks'), $('show-routing'), $('show-plugins'), ...pages].filter((b) => b && !b.hidden);
    const i = buttons.indexOf(document.activeElement);
    if (i < 0) return;
    const j = window.QueueA11y.tabMeasure(buttons.length, i, e.key);
    if (j == null) return;
    e.preventDefault();
    buttons[i].tabIndex = -1;
    buttons[j].tabIndex = 0;
    buttons[j].focus();
  });

  // ---- Fetching ----
  async function get(force = false, { wait = false } = {}) {
    const key = sessionStorage.getItem(KEY);
    // the waiting call (wait) has its own flag, so a normal fetch (e.g. after a save) is not
    // held back by it.
    const flag = wait ? 'listener' : 'fetching';
    if (s[flag] || !key) return;
    s[flag] = true;
    try {
      // wait=1 holds the answer until plans.json or queue.json changes (live update).
      const q =
        s.version && !force
          ? `?version=${encodeURIComponent(s.version)}${wait ? '&wait=1' : ''}`
          : '';
      const res = await fetch(`/api/plans${q}`, { headers: { 'X-Queue-Key': key } });
      let answer = null;
      try {
        answer = await res.json();
      } catch {
        answer = null;
      }
      if (!res.ok) throw new Error(answer?.message ?? `HTTP ${res.status}`);
      s.error = null;
      if (!answer.unchanged) {
        // entries a session has changed since last time get a short "changed by session" marker.
        window.QueuePlanWork?.changed(V.changedEntries(s.data, answer.data));
        s.data = answer.data;
        // The board's "Next step" bar may show the first "now" plan (board/decide.js, GitHub #3).
        window.QueueBoard?.nextStep?.();
        // the document folders the reader allows come from the configuration on the server.
        if (Array.isArray(answer.data?.read_folders)) V.setReadFolders(answer.data.read_folders);
        s.version = answer.version;
        // while a chip is dragged or lifted in the priority map, the drawing waits until it is dropped.
        // the same while a row menu is open (it redraws when it closes).
        if (isPlans() && !window.QueuePlanMap?.busy() && !window.QueuePlanWork?.busy()) draw();
      }
    } catch (e) {
      s.error = e.message;
      if (isPlans() && !s.data) draw();
    } finally {
      s[flag] = false;
    }
  }

  // ---- Full-text search in the plan documents (P5) ----
  // The search box filters the register here in the browser at once; for a search of at least V.DOC_SEARCH_MIN
  // characters the server also looks in the plan documents (GET /api/plan-search, read only, cached per file there).
  // The answer is kept per search and register version, so a redraw from the poll does not ask again; the plans it adds
  // come after the plans whose own words match (V.searchWithDocuments). Off only with the Plans room.
  const docSearchOn = () => featureOn('plans');

  /** The hits for the search in use (a Map by plan id), asking the server when they are missing or old; null when off. */
  function docHitsFor(search) {
    const q = String(search ?? '');
    if (!docSearchOn() || q.length < V.DOC_SEARCH_MIN) return null;
    const ds = s.docSearch;
    if (ds.q !== q || ds.version !== s.version) fetchDocHits(q);
    // an answer for the same search from an older version still shows until the fresh one comes
    return ds.q === q ? ds.hits : null;
  }

  /** The state roadmap.js shows in its status line, or null when the documents are not part of this search. */
  function docSearchState() {
    const q = s.state.search ?? '';
    if (!docSearchOn() || q.length < V.DOC_SEARCH_MIN) return null;
    return { busy: s.docSearch.busy === q, partial: s.docSearch.q === q && s.docSearch.partial };
  }

  async function fetchDocHits(q) {
    const key = sessionStorage.getItem(KEY);
    if (!key || s.docSearch.busy === q) return;
    const version = s.version;
    s.docSearch.busy = q;
    let hits = new Map();
    let partial = false;
    try {
      const res = await fetch(`/api/plan-search?q=${encodeURIComponent(q)}`, { headers: { 'X-Queue-Key': key } });
      const answer = await res.json().catch(() => null);
      if (res.ok && answer?.enabled !== false)
        for (const x of Array.isArray(answer?.hits) ? answer.hits : [])
          if (x && typeof x.id === 'string' && typeof x.match === 'string') hits.set(x.id, x);
      partial = answer?.partial === true;
    } catch {
      hits = new Map(); // the register's own matches still show; the documents are a bonus
    }
    if (s.docSearch.busy === q) s.docSearch.busy = null;
    // the search moved on while this one was on its way: its answer is not used
    if ((s.state.search ?? '') !== q) return;
    s.docSearch = { q, version, hits, busy: s.docSearch.busy, partial };
    if (isPlans() && !window.QueuePlanMap?.busy() && !window.QueuePlanWork?.busy()) draw();
  }

  // ---- Drawing ----
  /**
   * Redraws the whole room. Focus and scrolling are kept (the element with the same data-focus gets focus back,
   * and the search field gets the cursor where it was), so an update from the server does not move you.
   */
  function draw({ scroll = false, focus = null } = {}) {
    window.QueuePlanMap?.doneDrawn();
    const active = document.activeElement;
    // `focus` is the element that should have focus afterwards (e.g. the chip that was just moved).
    const focusKey = focus ?? (room.contains(active) ? active?.dataset?.focus : null);
    const cursor = active?.selectionStart ?? null;
    // P9: the sideways position too (the Roadmap columns can be wider than the window between 1200 and 1400 px).
    const scrolling = [...room.querySelectorAll('[data-scroll]')].map((e) => [
      e.dataset.scroll,
      e.scrollTop,
      e.scrollLeft,
    ]);
    // the Roadmap's scroll position survives a visit to a plan page (Back lands where you were); P9: the columns'
    // own scroll box too, up and down and sideways.
    const wasRoadmap = scrolling.some(([n]) => n === 'roadmap');
    if (wasRoadmap) s.roadmapScroll = {};
    for (const [n, top, left] of scrolling) if (isRoadmapScroll(n)) s.roadmapScroll[n] = [top, left];

    room.replaceChildren();
    if (!s.data) {
      fillRoom(
        el('p', {
          class: 'empty plans-fetching',
          text: s.error ? `Could not read the plan register: ${s.error}` : 'Fetching the plan register …',
        }),
      );
      return;
    }
    const d = s.data;
    // A surface whose module is off (an old link or bookmark) shows the overview instead.
    if (!surfaceOn(s.state.surface)) s.state = { ...s.state, surface: 'overview' };
    const t = s.state;
    // The overview is drawn by overview.js.
    if (t.surface === 'overview' && window.QueuePlanOverview) {
      room.classList.remove('has-selected');
      fillRoom(
        pathEl(d),
        surfaceOptionEl(d),
        window.QueuePlanMap ? window.QueuePlanMap.deadlineBand(mapHelp, d, null) : null,
        window.QueuePlanOverview.side(workHelp, d),
      );
      afterDrawing(focusKey, cursor, scrolling, false);
      return;
    }
    // PLANS-INBOX-UX-1: dedicated full-width Inbox tab (plans/triage.js surface) with quick filters and bulk triage.
    if (t.surface === 'inbox' && window.QueuePlanTriage?.surface) {
      room.classList.remove('has-selected', 'drawer-open');
      const p = t.entry ? entryFor(t.entry) : null;
      const body =
        p && window.QueuePlanRoadmap
          ? window.QueuePlanRoadmap.page(roadmapHelp, d, p)
          : window.QueuePlanTriage.surface(triageHelp, d);
      fillRoom(
        pathEl(d, { drawer: false }),
        surfaceOptionEl(d),
        el(
          'div',
          { class: 'plans-roadmap-scroll', 'data-scroll': p ? 'page' : 'inbox' },
          t.entry && !p
            ? el('p', {
                class: 'empty',
                text: `Did not find ${t.entry} in the register (merged or removed).`,
              })
            : null,
          body,
        ),
      );
      afterDrawing(focusKey, cursor, scrolling, false);
      return;
    }
    if (t.surface === 'issues' && window.QueuePlanIssues) {
      room.classList.remove('has-selected', 'drawer-open');
      fillRoom(
        pathEl(d, { drawer: false }),
        surfaceOptionEl(d),
        el('div', { class: 'plans-roadmap-scroll', 'data-scroll': 'issues' }, window.QueuePlanIssues.page(issuesHelp)),
      );
      afterDrawing(focusKey, cursor, scrolling, false);
      return;
    }
    // The Roadmap and the plan page are drawn by roadmap.js (P1 and P2 of the Plans rework). No filter pane and no
    // detail panel: the page is one column that scrolls, and the plan page takes the whole width.
    if (t.surface === 'roadmap' && window.QueuePlanRoadmap) {
      room.classList.remove('has-selected', 'drawer-open');
      const p = t.entry ? entryFor(t.entry) : null;
      // P4: the Roadmap's plans in the chosen Sort (Roadmap order by default).
      // P5: with a search, the plans found in their plan document come after the ones whose own words match.
      const sorted = p
        ? []
        : V.searchWithDocuments(d.entries, t.filter, t.search, docHitsFor(t.search), { sort: currentSort() });
      const body = p
        ? window.QueuePlanRoadmap.page(roadmapHelp, d, p)
        : window.QueuePlanRoadmap.cells(roadmapHelp, d, sorted);
      // the same count as the toolbar (dropped and Inbox-tab items are excluded)
      if (!p) announce(sorted.filter((x) => x.priority !== 'drop' && V.horizonFor(x) !== 'inbox').length);
      fillRoom(
        pathEl(d, { drawer: false }),
        surfaceOptionEl(d),
        el(
          'div',
          { class: 'plans-roadmap-scroll', 'data-scroll': p ? 'page' : 'roadmap' },
          t.entry && !p
            ? el('p', {
                class: 'empty',
                text: `Did not find ${t.entry} in the register (merged or removed).`,
              })
            : null,
          body,
        ),
      );
      if (!p && !wasRoadmap)
        for (const [n, pos] of Object.entries(s.roadmapScroll))
          if (isRoadmapScroll(n) && pos && !scrolling.some(([x]) => x === n)) scrolling.push([n, ...pos]);
      afterDrawing(focusKey, cursor, scrolling, false);
      return;
    }
    // the document surface is drawn by documents.js; the plan entries as before.
    const docSurface = t.surface === 'doc' && !!window.QueuePlanDoc;
    // Legal and Launch are drawn by legal.js.
    const jbSurface = V.JB_SURFACES.includes(t.surface) && !!window.QueuePlanLegal;
    if (jbSurface) {
      room.classList.toggle('has-selected', window.QueuePlanLegal.hasSelected(legalHelp, d));
      room.classList.toggle('drawer-open', s.drawer);
      fillRoom(
        pathEl(d),
        surfaceOptionEl(d),
        t.surface === 'launch' && window.QueuePlanMap
          ? window.QueuePlanMap.deadlineBand(mapHelp, d, window.QueuePlanLegal.launchIds(d))
          : null,
        window.QueuePlanLegal.cells(legalHelp, d),
      );
      afterDrawing(focusKey, cursor, scrolling, scroll);
      return;
    }
    // the priority map (show=map) has the same filters and selection as the list, plus the dropped ones for the folded
    // Drop column.
    const map = !docSurface && t.show === 'map' && !!window.QueuePlanMap;
    // tree map (show=treeMap) and dependencies (show=dep), with the same filters and selection as the list.
    const structure =
      !docSurface && (t.show === 'treeMap' || t.show === 'dep') && !!window.QueuePlanStructure;
    // P4: the list follows the chosen Sort (within each project, since the list is grouped); the maps have their own order.
    const sortable = !docSurface && !map && !structure;
    const match = docSurface
      ? []
      : sortable
        ? V.searchWithDocuments(d.entries, t.filter, t.search, docHitsFor(t.search), { sort: currentSort() })
        : V.filter(d.entries, t.filter, t.search);
    const selected = !docSurface && t.entry ? entryFor(t.entry) : null;
    const selectedDoc = docSurface && t.doc ? (d.documents ?? []).some((x) => x.id === t.doc) : false;
    room.classList.toggle('has-selected', docSurface ? selectedDoc : !!selected);
    room.classList.toggle('drawer-open', s.drawer);
    const pickedOut = V.countFilters(t.filter) > 0 || !!t.search;
    if (!docSurface) announce(match.length);
    fillRoom(
      // Plan entries has no filter column any more (P4): its search, Filter and Sort sit in a toolbar, so no drawer.
      pathEl(d, { drawer: docSurface }),
      surfaceOptionEl(d),
      docSurface ? null : entriesToolbarEl(d, match, { sort: sortable }),
      docSurface ? null : (window.QueuePlanCapture?.form(captureHelp) ?? null),
      // PC-2: the "Clean up plans" panel, under the toolbar while it is open.
      docSurface ? null : (window.QueuePlanCleanup?.panel(cleanupHelp) ?? null),
      docSurface || !window.QueuePlanMap
        ? null
        : window.QueuePlanMap.deadlineBand(mapHelp, d, pickedOut ? match.map((p) => p.id) : null),
      docSurface
        ? window.QueuePlanDoc.cells(docHelp, d)
        : el(
            'div',
            { class: 'plans-grid plans-grid-wide' },
            map
              ? window.QueuePlanMap.middle(mapHelp, d, V.mapEntries(d.entries, t.filter, t.search), selected)
              : structure
                ? window.QueuePlanStructure[t.show](structureHelp, d, match, selected)
                : listEl(d, match, selected),
            detailEl(d, selected),
          ),
      // The Unregistered box, only on the Plan entries surface. Below the list: its answer comes late, and must not push
      // the list down (BOARD-ENTRIES-1).
      docSurface || !window.QueuePlanRead ? null : window.QueuePlanRead.unregisteredBox(readHelp, d),
      // the action bar for multi select, at the bottom.
      docSurface || !window.QueuePlanWork ? null : window.QueuePlanWork.optionLine(workHelp, d),
    );
    afterDrawing(focusKey, cursor, scrolling, scroll && (selected || selectedDoc));
  }

  /** After drawing: scrolling, focus and cursor back, and the chosen row in view (with `scroll`). */
  function afterDrawing(focusKey, cursor, scrolling, scroll) {
    for (const [n, top, left] of scrolling) {
      const e = room.querySelector(`[data-scroll="${CSS.escape(n)}"]`);
      if (!e) continue;
      e.scrollTop = top;
      if (left) e.scrollLeft = left;
    }
    if (focusKey) {
      const fresh = room.querySelector(`[data-focus="${CSS.escape(focusKey)}"]`);
      if (fresh) {
        fresh.focus();
        if (cursor != null && typeof fresh.setSelectionRange === 'function')
          fresh.setSelectionRange(cursor, cursor);
      }
    }
    if (scroll)
      room
        .querySelector('.plans-entry.selected, .doc-row.selected, .jb-row.selected')
        ?.scrollIntoView({ block: 'nearest' });
  }

  // ---- the surfaces in the room (Plan entries, Documents and agreements, and Legal, Decisions and
  // Launch) ----
  function surfaceOptionEl(d) {
    const now = V.SURFACES.some((f) => f.id === s.state.surface) ? s.state.surface : 'entries';
    // Legal and Decisions show the open ones, Launch what remains.
    window.QueuePlanIssues?.ensure(issuesHelp);
    const count = { ...V.surfaceCount(d), issues: s.issues.data?.count };
    // The overview is not a tab any more (it is under More views, with the maps); without roadmap.js loaded it stays.
    const shown = V.SURFACES.filter(
      (f) =>
        surfaceOn(f.id) &&
        (f.id !== 'issues' || issuesTab()) &&
        (window.QueuePlanRoadmap ? !f.more : f.id !== 'roadmap'),
    );
    // On a More views page no tab is selected; the first tab then takes the Tab key, so the list stays reachable.
    const reachable = shown.some((f) => f.id === now) ? now : shown[0]?.id;
    const tabs = el(
      'div',
      {
        class: 'plans-surfaces',
        role: 'tablist',
        'aria-label': 'What the room shows',
        onkeydown: (e) => {
          const buttons = [...e.currentTarget.querySelectorAll('[role="tab"]')];
          const i = buttons.indexOf(document.activeElement);
          if (i < 0) return;
          const j = window.QueueA11y.tabMeasure(buttons.length, i, e.key);
          if (j == null) return;
          e.preventDefault();
          buttons[i].tabIndex = -1;
          buttons[j].tabIndex = 0;
          buttons[j].focus();
        },
      },
      ...shown.map((f) =>
          el(
            'button',
            {
              type: 'button',
              role: 'tab',
              class: 'plans-surface',
              'aria-selected': f.id === now ? 'true' : 'false',
              tabindex: f.id === reachable ? '0' : '-1',
              'data-focus': `surface:${f.id}`,
              onclick: () => {
                // Plan entries while a map is shown: back to the list (the maps are under More views).
                if (f.id === 'entries' && now === 'entries' && V.moreViewNow(s.state))
                  useState({ ...s.state, show: 'list' });
                else if (f.id !== now) useState({ ...s.state, surface: f.id, entry: null });
              },
            },
            f.text,
            count[f.id] != null ? el('span', { class: 'plans-count', text: String(count[f.id]) }) : null,
          ),
        ),
    );
    return el('div', { class: 'plans-surfaces-row' }, tabs, moreViewsEl());
  }

  /**
   * More views: the overview and the maps (Priority map, Tree map, Dependencies), which are tools for working on the
   * plans rather than for reading them. A disclosure with one button per view; the one shown is marked (aria-current).
   */
  function moreViewsEl() {
    if (!window.QueuePlanRoadmap) return null;
    const current = V.moreViewNow(s.state);
    const views = V.MORE_VIEWS.filter((v) =>
      v.id === 'overview'
        ? !!window.QueuePlanOverview
        : v.id === 'map'
          ? !!window.QueuePlanMap
          : !!window.QueuePlanStructure,
    );
    // UXD-6: the secondary tools sit in the same menu (Tools): Clean up plans and Unregistered docs, next to the maps.
    const tools = toolActions();
    if (!views.length && !tools.length) return null;
    const currentText = current ? `: ${views.find((v) => v.id === current)?.text ?? ''}` : '';
    // The open state survives a redraw from a live update (s.moreViews), and closes when a view is chosen.
    return el(
      'details',
      {
        class: 'plans-more-views',
        open: s.moreViews || null,
        ontoggle: (e) => {
          s.moreViews = e.currentTarget.open;
        },
      },
      el(
        'summary',
        { 'data-focus': 'more-views', 'aria-label': `Tools${currentText}` },
        'Tools',
        currentText,
      ),
      el(
        'ul',
        { class: 'plans-more-views-list' },
        tools.map((x) =>
          el(
            'li',
            null,
            el('button', {
              type: 'button',
              class: 'link-button',
              text: x.text,
              'data-focus': `tool:${x.id}`,
              onclick: () => {
                s.moreViews = false;
                x.go();
              },
            }),
          ),
        ),
        views.map((v) =>
          el(
            'li',
            null,
            el('button', {
              type: 'button',
              class: 'link-button',
              text: v.text,
              'aria-current': v.id === current ? 'true' : null,
              'data-focus': `more-view:${v.id}`,
              onclick: () => {
                s.moreViews = false;
                // the selected plan entry stays selected between the list and the maps, as before.
                const entry = s.state.surface === 'entries' ? s.state.entry : null;
                useState({ ...s.state, ...v.state, entry }, { focus: 'more-views' });
              },
            }),
          ),
        ),
      ),
    );
  }

  /**
   * The tool actions in the Tools menu (UXD-6). Both work on the Plan entries list, so they go there first: Clean up
   * plans opens its verdict panel (plans/cleanup.js), Unregistered docs shows the Unregistered box (plans/read.js).
   */
  function toolActions() {
    const toList = () => {
      if (s.state.surface !== 'entries' || V.moreViewNow(s.state))
        useState({ ...s.state, surface: 'entries', show: 'list', entry: null });
    };
    const out = [];
    if (window.QueuePlanIssues && !issuesTab()) out.push({ id: 'issues', text: 'Issues', go: openIssues });
    if (window.QueuePlanCleanup?.toggle && featureOn('plans'))
      out.push({
        id: 'cleanup',
        text: 'Clean up plans',
        go: () => {
          toList();
          if (!s.cleanup.open) window.QueuePlanCleanup.toggle(cleanupHelp);
        },
      });
    if (window.QueuePlanRead?.openUnregistered)
      out.push({
        id: 'unregistered',
        text: 'Unregistered docs',
        go: () => {
          window.QueuePlanRead.openUnregistered();
          toList();
          draw({ focus: 'unregistered-toggle' });
        },
      });
    return out;
  }

  /** The helpers map.js gets (same building blocks as the list, so there is one design language). */
  const mapHelp = {
    el,
    message,
    draw: (opts) => draw(opts),
    get: (force) => get(force),
    activeFilters: (d) => activeFiltersEl(d),
    selectEntry: (id, tab) =>
      useState({ ...s.state, entry: id, tab: tab ?? s.state.tab }, { push: true }),
    selectDoc: (id) => useState({ ...s.state, surface: 'doc', doc: id }, { scroll: true }),
  };

  /**
   * The helpers structure.js gets. The zoom in the tree map is the filter (module and project; the other filters stay),
   * so the breadcrumb zooms out and undo filter and the back button work.
   */
  const structureHelp = {
    el,
    state: () => s.state,
    activeFilters: (d) => activeFiltersEl(d),
    pickedOut: () => V.countFilters(s.state.filter) > 0 || !!s.state.search,
    selectEntry: (id) => useState({ ...s.state, entry: id }, { push: true }),
    zoom: (part) => newFilter({ ...s.state.filter, ...part }, { entry: null }),
    setDep: (dep) => useState({ ...s.state, dep }),
  };

  /** The helpers read.js gets (the reader and the Unregistered box). */
  const readHelp = {
    el,
    message,
    copyButton,
    date,
    list: (...a) => list(...a),
    draw: (opts) => draw(opts),
    get: (force) => get(force),
    goToEntry: (id) =>
      useState(
        {
          ...s.state,
          surface: 'entries',
          filter: V.emptyFilter(),
          search: '',
          entry: id,
          tab: 'summary',
        },
        { scroll: true },
      ),
  };

  /** The helpers documents.js gets (same building blocks as the plan entries, so there is one design language). */
  const docHelp = {
    el,
    // UXD-6: the module switches (plans.legal, plans.launch), so legal and launch text stays out when they are off.
    featureOn: (name) => featureOn(name),
    legalOn,
    // UXD-6: owner questions are answered in the app's Decisions room (overview.js, legal.js through the helpers below)
    openDecisions: (id) => openDecisions(id),
    copy,
    copyButton,
    cliChip,
    date,
    field: (...a) => field(...a),
    list: (...a) => list(...a),
    priEl: (p) => priEl(p),
    state: () => s.state,
    use: (change, opts) => useState({ ...s.state, ...change }, opts),
    newDocFilter: (dfilter, extra = {}) =>
      useState({ ...s.state, dfilter, doc: null, ...extra }),
    facetIsOpen: (key, standard = []) =>
      s.facetOpen.has(key) || (standard.includes(key) && !s.facetOpen.has(`!${key}`)),
    setFacetOpen: (key, open) => {
      if (open) {
        s.facetOpen.add(key);
        s.facetOpen.delete(`!${key}`);
      } else {
        s.facetOpen.delete(key);
        s.facetOpen.add(`!${key}`);
      }
      save(FACET_STORAGE, [...s.facetOpen]);
    },
    isClosed: (key) => s.closed.has(key),
    toggleClosed: (key) => {
      if (s.closed.has(key)) s.closed.delete(key);
      else s.closed.add(key);
      save(CLOSED_STORAGE, [...s.closed]);
      draw();
    },
    goToEntry: (id) =>
      useState(
        {
          ...s.state,
          surface: 'entries',
          filter: V.emptyFilter(),
          search: '',
          entry: id,
          tab: 'summary',
        },
        { scroll: true },
      ),
  };

  /** The helpers legal.js gets (the document helpers plus message and fetching; the writing lives in legal.js). */
  const legalHelp = {
    ...docHelp,
    message,
    draw: (opts) => draw(opts),
    get: (force) => get(force),
  };

  /**
   * The helpers overview.js and work.js get (same building blocks, so there is one design language). The order of
   * entries in the list is the one shown (DOM), so j and k follow the folding.
   */
  const workHelp = {
    ...legalHelp,
    room,
    isPlans,
    data: () => s.data,
    entryFor,
    progressEl: (f, name) => progressEl(f, name),
    newFilter: (filter, extra) => newFilter(filter, extra),
    visibleEntries: () =>
      [...room.querySelectorAll('.plans-middle .plans-entry[data-entry]')].map((e) => e.dataset.entry),
    selectEntry: (id, { push = false } = {}) =>
      useState({ ...s.state, surface: 'entries', entry: id }, { push, scroll: true }),
    goToList: (change = {}) =>
      useState({ ...s.state, surface: 'entries', ...change }, { scroll: true }),
    selectRoom,
    // P4: `f` opens the Filter menu; while one is open the room's own keys wait (work.js).
    openFilter: () => openFilter(),
    filterMenuOpen: () => !!s.menu,
    // P6: `n` opens "+ New plan" (plans/capture.js).
    openCapture: () => window.QueuePlanCapture?.open(captureHelp),
    // P7: 1 to 4 on an Inbox row (plans/triage.js); true when the key did something.
    triageKey: (id, key) => {
      const p = entryFor(id);
      return p && window.QueuePlanTriage ? window.QueuePlanTriage.key(triageHelp, p, key) : false;
    },
  };

  /** Saves one of the viewer's Roadmap choices (layout, group, compact, details) and redraws. */
  function setRoadmapPref(change, { redraw = true } = {}) {
    s.roadmap = { ...s.roadmap, ...change };
    save(ROADMAP_STORAGE, s.roadmap);
    if (redraw) draw();
  }

  /**
   * The helpers roadmap.js gets (the same building blocks as the other surfaces). `use` opens and closes the plan page
   * with focus where a keyboard user expects it: on the page's title, and back on the plan's card.
   */
  const roadmapHelp = {
    el,
    copyButton,
    cliChip,
    date,
    state: () => s.state,
    use: (change) => {
      const back = change.entry === null && s.state.entry ? `roadmap:${s.state.entry}` : null;
      const opens = change.entry && change.surface !== 'entries' ? 'page-title' : null;
      useState({ ...s.state, ...change }, { focus: back ?? opens, scroll: change.surface === 'entries' });
    },
    search: (value) => {
      clearTimeout(searchTime);
      const v = String(value).slice(0, 120);
      searchTime = setTimeout(() => useState({ ...s.state, search: v.trim(), entry: null }, { push: false }), 200);
    },
    // P5: the document search's state for the status line (null when the documents are not part of the search).
    docSearch: () => docSearchState(),
    // the window's width, the same measure as the CSS media queries (the layout toggle hides below 700 px).
    width: () => window.innerWidth,
    prefs: () => ({
      layout: ['columns', 'list'].includes(s.roadmap.layout) ? s.roadmap.layout : null,
      group: s.roadmap.group === 'area' ? 'area' : 'horizon',
      compact: s.roadmap.compact === true,
    }),
    setPref: (change) => setRoadmapPref(change),
    isExpanded: (id) => s.roadmapOpen.has(id),
    toggleExpanded: (id) => {
      if (s.roadmapOpen.has(id)) s.roadmapOpen.delete(id);
      else s.roadmapOpen.add(id);
      draw({ focus: `roadmap-more:${id}` });
    },
    detailsOpen: () => s.roadmap.details === true,
    // no redraw: the details element has already opened or closed itself.
    setDetailsOpen: (open) => setRoadmapPref({ details: open === true }, { redraw: false }),
    activeFilters: () => activeFiltersEl(s.data),
    tabContent: (tab, p, d, opts) => tabContent(tab, p, d, opts),
    planDocument: (p) =>
      window.QueuePlanRead?.planDocument
        ? window.QueuePlanRead.planDocument(readHelp, p)
        : tabContent('doc', p, s.data),
    showInQueue: (id) => showInQueue(id),
    // P8: "See tasks" opens the Queue filtered on the plan (plan:<id> in the Queue search, board/start.js).
    showPlanTasks: (id) => {
      useState({ ...s.state, room: 'queue' });
      window.QueueBoard?.showPlan?.(id);
    },
    // P4: the Filter and Sort controls in the Roadmap's toolbar (plans/filter.js), and the Sort in use.
    filterControls: (opts) =>
      window.QueuePlanFilter ? window.QueuePlanFilter.controls(filterHelp, s.data, opts) : null,
    sort: () => currentSort(),
    // P6: "+ New plan" and its form (plans/capture.js); null while features.plans is off.
    newPlanButton: () => window.QueuePlanCapture?.button(captureHelp) ?? null,
    captureForm: () => window.QueuePlanCapture?.form(captureHelp) ?? null,
    // P7: Claude's proposal on an Inbox row (plans/triage.js); null outside the Inbox or with features.plans off.
    triageBlock: (p) => window.QueuePlanTriage?.block(triageHelp, p) ?? null,
    // UXD-6: the plan page's one primary "Add to queue" (the dialog in plans/read.js), the legal switch and the link to
    // the Decisions room.
    addTaskButton: (p) => addTaskButton(p),
    legalOn,
    decisionsLink: () => decisionsLink(),
    openInbox: ({ query = '', project = '' } = {}) => {
      Object.assign(s.inbox, { query: String(query ?? ''), project: String(project ?? ''), origin: 'all', limit: 50, selected: new Set(), bulkError: null });
      useState({ ...s.state, surface: 'inbox', entry: null });
    },
  };

  /** The primary "Add to queue" button for an entry (read.js's dialog), or null when read.js is not loaded. */
  function addTaskButton(p) {
    return window.QueuePlanToTask?.addButton
      ? window.QueuePlanToTask.addButton(readHelp, p, { primary: true, d: s.data })
      : null;
  }

  /**
   * The helpers plans/capture.js gets. The form's state lives in `s.capture`, so a live redraw keeps what is typed;
   * typing itself does not redraw (redraw: false), only opening, closing, an error or a save does. The writing (POST)
   * lives in capture.js, as it does in work.js and legal.js: the room itself only reads.
   */
  const captureHelp = {
    el,
    featureOn: () => featureOn('plans'),
    capture: () => s.capture,
    setCapture: (change, { redraw = true, focus = null } = {}) => {
      Object.assign(s.capture, change);
      if (redraw) draw({ focus });
    },
    message,
    // the board's toast with Undo (board/bulk.js roomUndoToast); a plain message when it is not there
    undoToast: (text, onUndo, title) =>
      window.QueueBoard?.undoToast ? window.QueueBoard.undoToast(text, onUndo, title) : message(text),
    refresh: async () => {
      await get(true);
      draw();
    },
  };

  /**
   * The helpers plans/triage.js gets (P7), like captureHelp: the state lives in `s.triage`, so a live redraw keeps an
   * open form and what is typed; the writing (POST) lives in triage.js, the room itself only reads.
   */
  const triageHelp = {
    el,
    featureOn: () => featureOn('plans'),
    data: () => s.data,
    triage: () => s.triage,
    setTriage: (change, { redraw = true, focus = null } = {}) => {
      Object.assign(s.triage, change);
      if (redraw) draw({ focus });
    },
    inbox: () => s.inbox,
    setInbox: (change, { redraw = true, focus = null } = {}) => {
      Object.assign(s.inbox, change);
      if (redraw) draw({ focus });
    },
    openEntry: (id) => useState({ ...s.state, entry: id }, { focus: 'page-title' }),
    openCleanup: () => {
      useState({ ...s.state, surface: 'entries', show: 'list', entry: null });
      if (!s.cleanup.open && window.QueuePlanCleanup?.toggle) window.QueuePlanCleanup.toggle(cleanupHelp);
    },
    newPlanButton: roadmapHelp.newPlanButton,
    captureForm: roadmapHelp.captureForm,
    message,
    undoToast: captureHelp.undoToast,
    refresh: captureHelp.refresh,
  };

  /**
   * The helpers plans/cleanup.js gets (PC-2), like captureHelp: the panel's state lives in `s.cleanup`, so a live redraw
   * keeps the verdicts, the selection and an open preview; the reading and writing live in cleanup.js. `addTask` is the
   * "Add to queue" form (PC-3, window.QueuePlanToTask.open) when it is loaded, else null (cleanup.js opens the entry).
   */
  const cleanupHelp = {
    el,
    cliChip,
    featureOn: () => featureOn('plans'),
    cleanup: () => s.cleanup,
    setCleanup: (change, { redraw = true, focus = null } = {}) => {
      Object.assign(s.cleanup, change);
      if (redraw && isPlans()) draw({ focus });
    },
    message,
    undoToast: captureHelp.undoToast,
    refresh: captureHelp.refresh,
    selectEntry: (id) => useState({ ...s.state, surface: 'entries', entry: id, tab: 'summary' }, { scroll: true }),
    get addTask() {
      return typeof window.QueuePlanToTask?.open === 'function' ? (id) => window.QueuePlanToTask.open(id) : null;
    },
  };

  /** The helpers plans/issues.js gets; its state lives in `s.issues`, so a live redraw keeps the data and the filters. */
  const issuesHelp = {
    el,
    cliChip,
    message,
    ask: (question) => window.pluginDialog(question), // the board's one question dialog (board/hooks.js)
    issues: () => s.issues,
    setIssues: (change, { redraw = true, focus = null } = {}) => {
      Object.assign(s.issues, change);
      if (redraw && isPlans() && s.data) draw({ focus: s.state.surface === 'issues' ? focus : null });
    },
  };
  /** Issues is a tab while a source is on, and while the page itself is open. */
  const issuesTab = () => Boolean(window.QueuePlanIssues) && (s.issues.data?.on === true || s.state.surface === 'issues');
  const openIssues = () => useState({ ...s.state, room: 'plans', surface: 'issues', entry: null }, { focus: 'issues-heading' });

  // The Roadmap's layout follows the width (columns from 1200 px, always a list below 700 px): redraw when the window
  // crosses one of those widths, not on every pixel.
  if (typeof window.matchMedia === 'function')
    for (const w of [V.ROADMAP_NARROW, V.ROADMAP_WIDE]) {
      const q = window.matchMedia(`(min-width: ${w}px)`);
      const redraw = () => {
        if (isPlans() && s.data && s.state.surface === 'roadmap' && !s.state.entry) draw();
      };
      if (typeof q.addEventListener === 'function') q.addEventListener('change', redraw);
    }
  // P4: below 600 px Filter and Sort become one "Filter and sort" tray, on the Roadmap and on Plan entries alike.
  if (typeof window.matchMedia === 'function') {
    const q = window.matchMedia(`(min-width: ${window.QueuePlanFilter?.TRAY_BELOW ?? 600}px)`);
    if (typeof q.addEventListener === 'function')
      q.addEventListener('change', () => {
        if (!isPlans() || !s.data) return;
        s.menu = null;
        draw();
      });
  }

  // ---- The breadcrumb ----
  function pathEl(d, { drawer = true } = {}) {
    const part = V.breadcrumbs(s.state, d);
    return el(
      'nav',
      { class: 'plans-path', 'aria-label': 'Breadcrumb trail' },
      el(
        'ol',
        { class: 'plans-path-list' },
        ...part.map((l, i) => {
          const latest = i === part.length - 1;
          return el(
            'li',
            { class: 'plans-path-part' },
            latest
              ? el('span', { class: 'plans-path-here', 'aria-current': 'location', text: l.text })
              : el('button', {
                  type: 'button',
                  class: 'link-button',
                  text: l.text,
                  'data-focus': `path:${l.level}`,
                  // the parts on the document surface carry the state a click gives.
                  // from a plan page back to the Roadmap, focus lands on the plan's card again.
                  onclick: () =>
                    l.state
                      ? useState(
                          { ...s.state, ...l.state },
                          { focus: (s.state.surface === 'roadmap' || s.state.surface === 'inbox') && s.state.entry ? `roadmap:${s.state.entry}` : null },
                        )
                      : newFilter(l.filter, { entry: null, search: '' }),
                }),
          );
        }),
      ),
      // P9: the start lines for Claude Code sit in one quiet menu after the trail instead of a Copy button per part
      // (a rare action that made the trail loud and long).
      pathCopyEl(part),
      // the Roadmap has no filter pane (its search is in its own toolbar), so no Filters button.
      !drawer
        ? null
        : el(
        'button',
        {
          type: 'button',
          class: 'button button-outline plans-drawer-button',
          'aria-expanded': s.drawer ? 'true' : 'false',
          'aria-controls': 'plans-filters',
          'data-focus': 'drawer',
          onclick: () => {
            s.drawer = !s.drawer;
            draw();
          },
        },
        (() => {
          const fl = s.state.surface;
          const n =
            fl === 'doc'
              ? V.countDocFilters(s.state.dfilter)
              : fl === 'jur'
                ? V.countJbFilters(s.state.jfilter)
                : V.countFilters(s.state.filter);
          return `Filters${n ? ` (${n})` : ''}`;
        })(),
      ),
      // B30, UX-3: the "?" toggletip for the Plans room, last in its one-line header (toggletip is the board's, board/tips.js).
      typeof toggletip === 'function' ? toggletip('plans.page', { label: 'Plans' }) : null,
    );
  }

  /**
   * P9: the breadcrumb's "Copy start line" menu: one button per part with a start line (V.pathCopyItems), each copies
   * its line and closes the menu. A details element, so it opens with Enter or space and is announced as expandable;
   * its open state survives a live redraw (s.pathCopyOpen). Null when no part has a start line (the Roadmap).
   */
  function pathCopyEl(parts) {
    const items = V.pathCopyItems(parts);
    if (!items.length) return null;
    return el(
      'details',
      {
        class: 'plans-path-copy',
        open: s.pathCopyOpen || null,
        ontoggle: (e) => {
          s.pathCopyOpen = e.currentTarget.open;
        },
      },
      el(
        'summary',
        { 'data-focus': 'path-copy', 'aria-label': 'Copy a start line for Claude Code' },
        'Copy',
        el('span', { class: 'plans-path-copy-more', text: ' start line' }),
      ),
      el(
        'ul',
        { class: 'plans-path-copy-list' },
        items.map((x) =>
          el(
            'li',
            null,
            el(
              'button',
              {
                type: 'button',
                class: 'link-button',
                title: x.line,
                'data-focus': `path-copy:${x.label}`,
                onclick: () => {
                  s.pathCopyOpen = false;
                  copy(x.line);
                  draw({ focus: 'path-copy' });
                },
              },
              el('span', { class: 'plans-path-copy-label', text: x.label }),
              el('code', { class: 'plans-path-copy-line', text: x.line }),
            ),
          ),
        ),
      ),
    );
  }

  // ---- The toolbar: search, Filter and Sort (P4 of the Plans rework) ----
  // The old left column (search, views and facet lists) is gone from Plan entries. The search, the Filter menu and the
  // Sort menu sit in one toolbar above the list, like the Tasks room; plans/filter.js draws the two menus, and the
  // Roadmap gets the same controls through roadmapHelp.filterControls. The saved views keep their storage key
  // (VIEW_STORAGE), so views saved in the old column carry over.
  let searchTime = null;

  /** The Sort in use (a per-browser choice in the Roadmap prefs, plan section 8: a view convenience, not a setting). */
  function currentSort() {
    return V.cleanSort(s.roadmap.sort);
  }

  /** The button an open menu belongs to: the tray below 600 px, else Filter. */
  const filterButtonKey = () =>
    window.innerWidth < (window.QueuePlanFilter?.TRAY_BELOW ?? 600) ? 'plans-tray' : 'plans-filter';

  /** The helpers plans/filter.js gets. Every change redraws the room with the focus on the control it belongs to. */
  const filterHelp = {
    el,
    // UXD-6: Legal resolution and Before prod only with plans.legal and plans.launch on.
    featureOn: (name) => featureOn(name),
    state: () => s.state,
    data: () => s.data,
    width: () => window.innerWidth,
    menu: () => s.menu,
    setMenu: (name, focus) => {
      s.menu = name;
      // a menu opens with the name field closed and empty
      if (name) {
        s.saveAsOpen = false;
        s.saveName = '';
      }
      draw({ focus: focus ?? null });
    },
    ownViews: () => s.ownOnes,
    saveAsOpen: () => s.saveAsOpen,
    setSaveAsOpen: (open) => {
      s.saveAsOpen = open === true;
      if (!s.saveAsOpen) s.saveName = '';
      draw({ focus: s.saveAsOpen ? 'pf-save-name' : 'pf-save-as' });
    },
    saveName: () => s.saveName,
    // no redraw while typing: the field keeps what is typed, and a live update draws it again with the same text
    setSaveName: (v) => {
      s.saveName = String(v ?? '').slice(0, 60);
    },
    saveView: (name) => {
      const n = String(name ?? '').trim();
      if (!n) {
        message('Give the saved filter a name first.', true);
        return;
      }
      if (V.QUICK_FILTERS.some((q) => q.name.toLowerCase() === n.toLowerCase())) {
        message(`"${n}" is already a quick filter. Pick another name.`, true);
        return;
      }
      const fresh = V.cleanOwnView({ name: n, search: V.writeUrl({ ...s.state, entry: null }), sort: currentSort() });
      if (!fresh) return;
      // the same name replaces the old one; at most 30 saved filters, the oldest goes first
      s.ownOnes = [...s.ownOnes.filter((x) => x.name !== fresh.name), fresh].slice(-30);
      save(VIEW_STORAGE, s.ownOnes);
      s.saveAsOpen = false;
      s.saveName = '';
      message(`The filter "${fresh.name}" is saved in this browser.`);
      draw({ focus: 'pf-save-as' });
    },
    deleteView: (name) => {
      s.ownOnes = s.ownOnes.filter((x) => x.name !== name);
      save(VIEW_STORAGE, s.ownOnes);
      message(`The saved filter "${name}" is deleted from this browser.`);
      draw({ focus: 'pf-save-as' });
    },
    newFilter: (filter, extra) => newFilter(filter, extra),
    // a quick or saved filter: the menu closes and the focus goes back to its button. A saved view also brings its sort.
    applyView: (v) => {
      s.menu = null;
      if (v.sort) setRoadmapPref({ sort: V.cleanSort(v.sort) }, { redraw: false });
      const fresh = V.readUrl(v.search);
      newFilter(fresh.filter, { search: fresh.search, entry: null }, { focus: filterButtonKey() });
    },
    showAll: () => {
      s.menu = null;
      newFilter(V.emptyFilter(), { search: '', entry: null }, { focus: filterButtonKey() });
    },
    sort: () => currentSort(),
    // no redraw here: filter.js closes the menu right after, and that draws
    setSort: (id) => setRoadmapPref({ sort: V.cleanSort(id) }, { redraw: false }),
  };

  /** `f` (work.js): opens the Filter menu (the tray on a narrow screen) with the focus on its first row. */
  function openFilter() {
    if (!window.QueuePlanFilter) return;
    s.menu = filterButtonKey() === 'plans-tray' ? 'tray' : 'filter';
    s.saveAsOpen = false;
    draw();
    room.querySelector('.plans-filter-menu')?.querySelector('.view-option, input[type="checkbox"]')?.focus();
  }

  /** The search field on Plan entries (the Roadmap has its own in roadmap.js). `/` jumps here (data-focus "search"). */
  function searchFieldEl() {
    return el(
      'label',
      { class: 'plans-search-label' },
      el('span', { class: 'hidden-for-eye', text: 'Search in the plans' }),
      el('input', {
        type: 'search',
        class: 'search plans-search',
        placeholder: 'Search plans',
        autocomplete: 'off',
        value: s.state.search,
        'data-focus': 'search',
        oninput: (e) => {
          clearTimeout(searchTime);
          const v = e.target.value.slice(0, 120);
          searchTime = setTimeout(() => useState({ ...s.state, search: v.trim() }, { push: false }), 200);
        },
      }),
    );
  }

  /** The toolbar above the Plan entries list and maps: search, Filter, Sort (the list only) and the count. */
  function entriesToolbarEl(d, match, { sort = true } = {}) {
    return el(
      'div',
      { class: 'plans-toolbar' },
      searchFieldEl(),
      window.QueuePlanFilter ? window.QueuePlanFilter.controls(filterHelp, d, { sort }) : null,
      // P6: "+ New plan" (plans/capture.js) is in this toolbar too, so `n` works on Plan entries as well.
      window.QueuePlanCapture?.button(captureHelp) ?? null,
      // PC-2: "Clean up plans" (plans/cleanup.js) is under Tools since UXD-6; while its panel is open the toolbar keeps
      // its button, so it can be closed where it is.
      s.cleanup.open ? (window.QueuePlanCleanup?.button(cleanupHelp) ?? null) : null,
      el('p', {
        class: 'plans-match',
        role: 'status',
        text: `${match.length} of ${d.entries.length} entries`,
      }),
    );
  }

  // ---- Middle: the chips and the foldable list ----
  function listEl(d, match, selected) {
    const t = s.state;
    const actively = V.chips(t.filter, d).length > 0 || !!t.search;
    const tree = V.tree(match, d);
    const header = activeFiltersEl(d);
    let content;
    // P9: the same empty states as the Roadmap (no plans yet with + New plan; no match with Clear search and Clear
    // filter), so the two surfaces say the same thing. The old wording stays when roadmap.js is not loaded.
    const shared =
      (!d.exists || !match.length) && window.QueuePlanRoadmap?.empty
        ? window.QueuePlanRoadmap.empty(roadmapHelp, d)
        : null;
    if (shared) content = shared;
    else if (!d.exists)
      content = el('p', {
        class: 'empty',
        text: 'The plan register does not exist yet (scripts/.queue/plans.json).',
      });
    else if (!match.length)
      content = el(
        'div',
        { class: 'empty empty-state' },
        el('p', {
          text: actively ? 'No entries match the filters and the search.' : 'No entries in the register.',
        }),
        actively
          ? el('button', {
              type: 'button',
              class: 'link-button',
              text: 'Reset the filters',
              onclick: () => newFilter(V.emptyFilter(), { search: '' }),
            })
          : null,
      );
    else {
      // One area in the whole list says nothing, so its row is left out. A filter that leaves one of several keeps it.
      const all = V.searchWithDocuments(d.entries, V.emptyFilter(), '', null);
      const oneArea = tree.length === 1 && V.tree(all, d).length <= 1;
      content = el(
        'ul',
        { class: 'plans-tree', 'aria-label': oneArea ? 'The plans by project' : 'The plans by area and project' },
        ...(oneArea
          ? projectEls(tree[0], actively, selected, d, true)
          : tree.map((m, i) => moduleEl(m, actively, selected, d, i === 0))),
      );
    }
    return el(
      'section',
      { class: 'plans-middle', 'aria-label': 'Plan list', 'data-scroll': 'list' },
      header,
      content,
    );
  }

  /** The active filters as chips above the list (and above the priority map), with Reset and Undo filter. */
  function activeFiltersEl(d) {
    const t = s.state;
    const chips = V.chips(t.filter, d);
    const actively = chips.length > 0 || !!t.search;
    return el(
      'div',
      { class: 'plans-chips', 'aria-label': 'Active filters' },
      ...chips.map((b) =>
        el(
          'span',
          { class: 'badge plans-chip' },
          b.text,
          el('button', {
            type: 'button',
            class: 'plans-chip-remove',
            text: '✕',
            'aria-label': `Remove the filter ${b.text}`,
            'data-focus': `chip:${b.facet}:${b.val}`,
            onclick: () => {
              const fresh = {
                ...t.filter,
                [b.facet]: t.filter[b.facet].filter((x) => x !== b.val),
              };
              newFilter(fresh);
            },
          }),
        ),
      ),
      t.search ? el('span', { class: 'badge plans-chip', text: `Search: ${t.search}` }) : null,
      actively
        ? el('button', {
            type: 'button',
            class: 'button-small button-outline',
            text: 'Reset',
            'data-focus': 'reset',
            onclick: () => newFilter(V.emptyFilter(), { search: '' }),
          })
        : null,
      s.undo.length
        ? el('button', {
            type: 'button',
            class: 'button-small button-outline',
            text: 'Undo filter',
            'data-focus': 'undo-filter',
            onclick: () => {
              const previous = V.readUrl(s.undo.pop());
              useState({ ...s.state, filter: previous.filter, search: previous.search });
            },
          })
        : null,
    );
  }

  /**
   * Is the group open? With a filter or search everything with matches is open, also what you closed; otherwise the first
   * group unless you closed it, what you opened, and the path to the selected entry.
   */
  function isOpen(key, first, actively, selected, check) {
    return actively || s.openOnes.has(openKey(key, first)) !== first || (selected && check(selected));
  }
  /** What is stored for a group: the first one is open by default, so for it "closed" is stored. */
  const openKey = (key, first) => (first ? `closed:${key}` : key);
  function toggleOpen(key, first) {
    const stored = openKey(key, first);
    if (s.openOnes.has(stored)) s.openOnes.delete(stored);
    else s.openOnes.add(stored);
    save(OPEN_STORAGE, [...s.openOnes]);
    draw();
  }

  function progressEl(f, name) {
    const pst = Math.round(f.share * 100);
    return el(
      'span',
      { class: 'plans-progress' },
      el(
        'span',
        {
          class: 'plans-bar',
          role: 'img',
          'aria-label': `${name}: ${f.built} of ${f.n} built, ${pst} percent done`,
        },
        el('span', { class: 'plans-bar-fill', '--share': `${pst}%` }),
      ),
      el('span', {
        class: 'plans-progress-text',
        'aria-hidden': 'true',
        text: `${f.built}/${f.n}`,
      }),
    );
  }

  // UXD-6: no Copy button per group row (the breadcrumb's "Copy start line" menu has the area and project lines).
  function groupRow(levelClass, key, first, open, title, count, f, fullTitle) {
    const id = `plans-g-${key.replace(/[^a-z0-9-]/gi, '_')}`;
    return el(
      'div',
      { class: `plans-row ${levelClass}` },
      el(
        'button',
        {
          type: 'button',
          class: 'plans-fold',
          'aria-expanded': open ? 'true' : 'false',
          'aria-controls': id,
          'data-focus': `g:${key}`,
          title: fullTitle ?? null,
          onclick: () => toggleOpen(key, first),
        },
        el('span', { class: 'plans-fold-arrow fold-chevron', 'aria-hidden': 'true' }),
        el('span', { class: 'plans-group-title', text: title }),
        el('span', {
          class: 'plans-count',
          text: String(count),
          'aria-label': `${count} entries`,
        }),
      ),
      progressEl(f, title),
    );
  }

  /** The projects of one area; the first area's first project is open by default. */
  const projectEls = (m, actively, selected, d, firstArea) =>
    m.projects.map((pr, i) => projectEl(m, pr, actively, selected, d, firstArea && i === 0));

  function moduleEl(m, actively, selected, d, first) {
    const key = `m:${m.oid}`;
    const open = isOpen(key, first, actively, selected, (p) => (p.module ?? V.WITHOUT_MODULE) === m.oid);
    const id = `plans-g-${key.replace(/[^a-z0-9-]/gi, '_')}`;
    return el(
      'li',
      { class: 'plans-module' },
      groupRow('plans-row-module', key, first, open, m.title, m.count, m.progress),
      open ? el('ul', { id, class: 'plans-projects' }, ...projectEls(m, actively, selected, d, first)) : null,
    );
  }

  function projectEl(m, pr, actively, selected, d, first) {
    const key = `p:${m.oid}/${pr.pid}`;
    const open = isOpen(
      key,
      first,
      actively,
      selected,
      (p) => (p.module ?? V.WITHOUT_MODULE) === m.oid && (p.project ?? V.WITHOUT_PROJECT) === pr.pid,
    );
    const id = `plans-g-${key.replace(/[^a-z0-9-]/gi, '_')}`;
    return el(
      'li',
      { class: 'plans-project' },
      groupRow(
        'plans-row-project',
        key,
        first,
        open,
        pr.title,
        pr.entries.length,
        pr.progress,
        pr.fullTitle,
      ),
      open ? el('div', { id, class: 'plans-entries' }, entryListEl(key, pr, selected, d)) : null,
    );
  }

  /**
   * A project's entries in the board's shared long list (board/longlist.js: 10, then Show more and Show all). The selected
   * entry is drawn also when it comes later. The list is not given a fold or a search of its own: the group row and the
   * toolbar's search have them, so nothing it remembers can hide a match. Without the board's scripts: every entry.
   */
  function entryListEl(key, pr, selected, d) {
    return (
      window.longList?.({
        // A search has its own name: the count kept for the list ("Show 10 more", a selected entry) would hide matches.
        key: `plans:${key}${s.state.search ? ':search' : ''}`,
        label: `Entries in ${pr.title}`,
        rows: pr.entries,
        row: (p) => entryEl(p, selected, d),
        rowKey: (p) => p.id,
        // A search shows every match: none may wait behind "Show all".
        first: s.state.search ? pr.entries.length : undefined,
        keep: pr.entries.some((p) => p.id === selected?.id) ? selected.id : null,
      }) ??
      el('ul', { class: 'll-rows' }, ...pr.entries.map((p) => el('li', { class: 'll-row' }, entryEl(p, selected, d))))
    );
  }

  /** The warning icons on the row: owner question, legal, stale and deadline. The symbol always carries a text as well. */
  function notices(p) {
    const out = [];
    const openSp = (p.ownerQuestions ?? []).filter((x) => !x.resolved).length;
    if (openSp) out.push({ k: 'owner', draw: '?', text: `${openSp} open owner questions` });
    if (p.legal_open && legalOn()) out.push({ k: 'jur', draw: '§', text: `${p.legal_open} open legal points` });
    if (p.stale) out.push({ k: 'stale', draw: '⟳', text: 'The verification is stale' });
    if (p.deadline) {
      const band = V.deadlineBand(p.deadline);
      out.push({
        k: `deadline deadline-${band}`,
        draw: '◷',
        text: `Deadline ${p.deadline}${band === 'overdue' ? ' (overdue)' : ''}`,
      });
    }
    if (p.active) out.push({ k: 'active', draw: '◉', text: 'Being worked on now' });
    return out;
  }

  function priEl(p) {
    const v = V.PRIORITY[p.priority] ?? { text: p.priority ?? 'unknown', symbol: '·' };
    const cat = p.priority === 'now' && catText(p) ? ` · ${catText(p)}` : '';
    return el(
      'span',
      { class: `plans-pri pri-${p.priority}` },
      el('span', { class: 'plans-pri-symbol', 'aria-hidden': 'true', text: v.symbol }),
      el('span', { text: `${v.text}${cat}` }),
    );
  }

  function maturityText(p) {
    const t = V.MATURITY[p.maturity] ?? p.maturity ?? '';
    return p.maturity === 'partial' && p.fraction ? `${t} ${p.fraction}` : t;
  }

  function entryEl(p, selected, d) {
    const isSelected = selected?.id === p.id;
    const vars = notices(p);
    // multi select (x), "changed by session" and the pulse for "Working now" (work.js).
    const A = window.QueuePlanWork;
    const extra = A ? A.rowClasses(p) : '';
    // P5: a plan found in its plan document shows the matching sentence under the row (roadmap.js docHit).
    const hitId = `plans-entry-hit-${String(p.id).replace(/[^A-Za-z0-9_-]/g, '-')}`;
    const hit = window.QueuePlanRoadmap?.docHit ? window.QueuePlanRoadmap.docHit(el, p, hitId) : null;
    return el(
      'div',
      {
        class: `plans-entry${isSelected ? ' selected' : ''}${hit ? ' has-doc-hit' : ''}${extra}`,
        'data-entry': p.id,
      },
      A ? A.markEl(workHelp, p) : null,
      el(
        'button',
        {
          type: 'button',
          class: 'plans-entry-button',
          'aria-current': isSelected ? 'true' : null,
          'aria-describedby': hit ? hitId : null,
          'data-focus': `entry:${p.id}`,
          onclick: () =>
            useState({ ...s.state, entry: p.id, tab: s.state.tab }, { push: true }),
        },
        priEl(p),
        el('span', { class: 'plans-entry-id', text: p.id }),
        el('span', { class: 'plans-entry-title', text: p.title }),
        el('span', { class: 'badge plans-maturity', text: maturityText(p) }),
        p.size
          ? el('span', {
              class: 'badge',
              text: p.size,
              title: `Size: ${V.SIZE[p.size] ?? p.size}`,
              'aria-label': `Size ${p.size}`,
            })
          : null,
        vars.length
          ? el(
              'span',
              { class: 'plans-warnings' },
              ...vars.map((x) =>
                el(
                  'span',
                  { class: `plans-warning v-${x.k}`, title: x.text },
                  el('span', { 'aria-hidden': 'true', text: x.draw }),
                  el('span', { class: 'hidden-for-eye', text: x.text }),
                ),
              ),
            )
          : null,
      ),
      // "changed by session" as text (not only color), and the row menu for priority and maturity.
      A ? A.changedBadge(p) : null,
      A ? A.rowMenuEl(workHelp, p, d) : null,
      // UXD-6: no Copy button per row; the start line is under More in the detail panel (and `c` copies it).
      hit,
    );
  }

  // ---- Right pane: the detail panel with tabs ----
  function detailEl(d, p) {
    if (!p)
      return el(
        'aside',
        { class: 'plans-detail empty-detail', 'aria-label': 'Detail panel' },
        el('p', {
          class: 'empty',
          text: s.state.entry
            ? `Did not find ${s.state.entry} in the register (merged or removed).`
            : 'Select an entry in the list to see the details.',
        }),
      );
    const t = s.state;
    // UXD-6: with plans.legal off the check before adding has no legal warning
    const k = V.prepare(legalOn() ? p : { ...p, legal: null }, d);
    const tabs = detailTabs();
    const tabIdx = Math.max(
      0,
      tabs.findIndex((f) => f.id === t.tab),
    );
    const counters = {
      doc: p.sources.length,
      queue: p.queue.length,
      legal: p.legal_open,
      history: p.history.length,
    };
    const tabList = el(
      'div',
      {
        class: 'plans-tabs',
        role: 'tablist',
        'aria-label': 'Details about the entry',
        onkeydown: (e) => {
          const buttons = [...e.currentTarget.querySelectorAll('[role="tab"]')];
          const i = buttons.indexOf(document.activeElement);
          if (i < 0) return;
          const j = window.QueueA11y.tabMeasure(buttons.length, i, e.key);
          if (j == null) return;
          e.preventDefault();
          buttons[i].tabIndex = -1;
          buttons[j].tabIndex = 0;
          buttons[j].focus();
        },
      },
      ...tabs.map((f, i) =>
        el(
          'button',
          {
            type: 'button',
            role: 'tab',
            id: `plans-tab-${f.id}`,
            class: 'plans-tab',
            'aria-selected': i === tabIdx ? 'true' : 'false',
            'aria-controls': 'plans-tab-content',
            tabindex: i === tabIdx ? '0' : '-1',
            'data-focus': `tab:${f.id}`,
            onclick: () => useState({ ...s.state, tab: f.id }, { push: false }),
          },
          f.text,
          counters[f.id]
            ? el('span', { class: 'plans-count', text: String(counters[f.id]) })
            : null,
        ),
      ),
    );
    return el(
      'aside',
      { class: 'plans-detail', 'aria-label': `Details for ${p.id}`, 'data-scroll': 'detail' },
      el('button', {
        type: 'button',
        class: 'button-small button-outline plans-back',
        text: 'Back to the list',
        onclick: () => useState({ ...s.state, entry: null }),
      }),
      el(
        'header',
        { class: 'plans-detail-header' },
        el('p', { class: 'plans-detail-id', text: p.id }),
        el('h2', { class: 'plans-detail-title', text: p.title }),
        el(
          'p',
          { class: 'plans-detail-badges' },
          priEl(p),
          el('span', { class: 'badge plans-maturity', text: maturityText(p) }),
          p.size ? el('span', { class: 'badge', text: `Size ${p.size}` }) : null,
          p.active
            ? el('span', {
                class: 'badge plans-active',
                text: 'Being worked on now',
                title: `Pulse ${date(p.active.at)} (${p.active.by})`,
              })
            : null,
        ),
        el(
          'div',
          { class: 'plans-actions' },
          // UXD-6: the one primary action is "Add to queue" (the dialog in plans/read.js); the Claude Code lines are
          // copies under More, never the main action.
          addTaskButton(p),
          // the reading view of the same plan (the Roadmap's plan page).
          window.QueuePlanRoadmap
            ? el('button', {
                type: 'button',
                class: 'button button-outline',
                text: 'Open the plan page',
                'data-focus': 'plan-page',
                onclick: () => useState({ ...s.state, surface: 'roadmap', entry: p.id }, { focus: 'page-title' }),
              })
            : null,
          el(
            'details',
            { class: 'plans-page-more plans-actions-more' },
            el('summary', { text: 'More' }),
            el('button', {
              type: 'button',
              class: 'link-button',
              text: 'Copy Claude prompt',
              title: V.entryLine(p, d),
              'data-focus': 'copy-start',
              onclick: () => copy(V.entryLine(p, d)),
            }),
            el('button', {
              type: 'button',
              class: 'link-button',
              text: 'Copy the line that lets Claude split it into tasks',
              title: k.line,
              'data-focus': 'prepare',
              onclick: () => copy(k.line),
            }),
          ),
        ),
        k.warnings.length
          ? el(
              'div',
              { class: 'plans-control' },
              el('p', { class: 'plans-control-title', text: 'Check before adding to the queue' }),
              el('ul', {}, ...k.warnings.map((a) => el('li', { text: a }))),
            )
          : null,
      ),
      tabList,
      el(
        'section',
        {
          id: 'plans-tab-content',
          class: 'plans-tab-content',
          role: 'tabpanel',
          'aria-labelledby': `plans-tab-${tabs[tabIdx].id}`,
        },
        tabContent(tabs[tabIdx].id, p, d),
      ),
    );
  }

  function field(name, ...val) {
    const v = val.flat().filter((x) => x != null && x !== '' && x !== false);
    if (!v.length) return null;
    return [el('dt', { text: name }), el('dd', {}, ...v)];
  }

  function entryLink(id) {
    const q = entryFor(id);
    return el('button', {
      type: 'button',
      class: 'link-button',
      text: q ? `${id} ${q.title}` : id,
      onclick: () => useState({ ...s.state, entry: id }, { scroll: true }),
    });
  }

  function list(elements, emptyText) {
    return elements.length
      ? el('ul', { class: 'plans-detail-list' }, ...elements)
      : el('p', { class: 'empty', text: emptyText });
  }

  // withSummary false: the plan page shows the summary at the top already, so its Details leaves it out.
  function tabContent(tab, p, d, { withSummary = true } = {}) {
    const over = [
      ...V.breadcrumbs({ entry: p.id, filter: V.emptyFilter() }, d)
        .slice(1, 3)
        .map((l) => l.text),
      p.id,
    ];
    if (tab === 'summary') {
      const v = V.PRIORITY[p.priority];
      return el(
        'div',
        {},
        withSummary && p.summary ? el('p', { class: 'plans-summary', text: p.summary }) : null,
        el(
          'dl',
          { class: 'plans-field' },
          field(
            'Priority in the plan register',
            `${v ? `${v.symbol} ${priText(p.priority)}` : p.priority}${
              catText(p) ? ` (${catText(p)})` : ''
            }, set by ${p.priority_set_by === 'owner' ? 'the owner' : 'agent'}`,
          ),
          field('Reason', p.priority_reason),
          // UXD-6: the owner questions are answered in the Decisions room (Plans has no Decisions tab of its own).
          field(
            'Owner questions',
            p.ownerQuestions.some((x) => !x.resolved)
              ? [`${p.ownerQuestions.filter((x) => !x.resolved).length} open `, decisionsLink()]
              : null,
          ),
          field(
            'Maturity',
            `${maturityText(p)}${
              p.maturity_plan && p.maturity_plan !== p.maturity
                ? ` (from the plan work: ${V.MATURITY[p.maturity_plan] ?? p.maturity_plan})`
                : ''
            }`,
          ),
          field('Size', p.size ? `${p.size}: ${V.SIZE[p.size] ?? ''}` : null),
          // PG-1/PG-3: only for a plan that expects a decision section (L, XL or a sensitive zone).
          field('Decision', V.decisionText?.(p.decision) ?? null),
          field('Deadline', p.deadline),
          field(
            'Depends on',
            p.depends_on.length
              ? list(
                  p.depends_on.map((id) => el('li', {}, entryLink(id))),
                  '',
                )
              : null,
          ),
          field(
            'Blocks',
            p.blocks.length
              ? list(
                  p.blocks.map((id) => el('li', {}, entryLink(id))),
                  '',
                )
              : null,
          ),
          field(
            'Verified',
            p.verified
              ? `${p.verified.date ?? ''} by ${p.verified.by ?? 'unknown'}${p.verified.findings ? `: ${p.verified.findings}` : ''}${
                  p.stale ? ' (stale)' : ''
                }`
              : 'Not verified against the code yet',
          ),
          field('Reason for drop', p.drop_reason),
          field('Merged from', p.merged_from.join(', ')),
          field('Roadmap', p.roadmap.join(', ')),
          field('Remark', p.remark),
          // The GitHub issue (GH-2): the URL comes from the server (lib/issueLink.js issueView), never from issue text.
          field(
            'Issue',
            p.issue && /^https:\/\/github\.com\//.test(p.issue.url)
              ? el('a', {
                  class: 'issue-link',
                  href: p.issue.url,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  text: `${p.issue.label} on GitHub`,
                })
              : null,
          ),
        ),
      );
    }
    // the sources with the reader (plans/read.js).
    if (tab === 'doc' && window.QueuePlanRead) return window.QueuePlanRead.sourceTab(readHelp, p);
    if (tab === 'doc')
      return el(
        'div',
        {},
        el('p', {
          class: 'plans-help',
          text: 'The sources the entry points to (the reader is not loaded).',
        }),
        list(
          p.sources.map((k) =>
            el(
              'li',
              { class: 'plans-source' },
              el('code', { text: k.path }),
              k.anchor ? el('span', { class: 'badge', text: k.anchor }) : null,
              k.role ? el('span', { class: 'badge', text: k.role }) : null,
              copyButton(k.path, `Copy path ${k.path}`),
            ),
          ),
          'The entry has no sources.',
        ),
      );
    if (tab === 'queue') {
      return el(
        'div',
        {},
        el('p', {
          class: 'plans-help',
          text:
            `Priority in the plan register: ${priText(p.priority)}. The focus step is the queue's own order and is set ` +
            'per task. Click a task to see its card in Queue.',
        }),
        list(
          p.queue.map((o) =>
            el(
              'li',
              { class: 'plans-queue-task' },
              el('button', {
                type: 'button',
                class: 'link-button',
                text: `${o.id} ${o.title ?? ''}`.trim(),
                'aria-label': `Show ${o.id} in Queue`,
                onclick: () => showInQueue(o.id),
              }),
              el('span', {
                class: `badge plans-queue-status queue-${o.column ?? 'none'}`,
                text: V.queueStatusText(o),
              }),
            ),
          ),
          'No queue tasks yet. "Add to queue" adds one as a proposal you approve.',
        ),
      );
    }
    if (tab === 'legal') {
      const j = p.legal;
      if (!j) return el('p', { class: 'empty', text: 'No legal points on the entry.' });
      const pv = j.privacy ?? null;
      return el(
        'div',
        {},
        el(
          'dl',
          { class: 'plans-field' },
          field('Affects', (j.affects ?? []).join('; ')),
          field(
            'Privacy',
            pv
              ? [
                  pv.art9 ? 'art. 9 data' : null,
                  pv.dpia ? `DPIA: ${pv.dpia}` : null,
                  pv.dpa_change ? 'DPA must change' : null,
                ]
                  .filter(Boolean)
                  .join(', ')
              : null,
          ),
        ),
        list(
          (j.points ?? []).map((x) =>
            el(
              'li',
              { class: 'plans-point' },
              el('p', {}, el('strong', { text: x.id ?? '' }), ` ${x.question ?? ''}`),
              el(
                'p',
                { class: 'plans-point-meta' },
                el('span', { class: 'badge', text: `Status: ${x.status ?? 'unknown'}` }),
                x.blocks
                  ? el('span', { class: 'badge', text: `Blocks: ${x.blocks}` })
                  : null,
                x.deadline ? el('span', { class: 'badge', text: `Deadline ${x.deadline}` }) : null,
                x.id
                  ? copyButton(V.copyLine('jur', x.id, over), `Copy the start line for ${x.id}`)
                  : null,
              ),
              x.ai_assessment
                ? el('p', { class: 'plans-help', text: `AI assessment: ${x.ai_assessment}` })
                : null,
            ),
          ),
          'No points.',
        ),
      );
    }
    if (tab === 'decisions') {
      const sorted = [...p.ownerQuestions].sort((a, b) => Number(a.resolved) - Number(b.resolved));
      return list(
        sorted.map((x) =>
          el(
            'li',
            { class: `plans-point${x.resolved ? ' resolved' : ''}` },
            el(
              'p',
              {},
              el('strong', { text: x.id }),
              ` ${x.text ?? '(the question does not exist in the queue)'}`,
            ),
            el(
              'p',
              { class: 'plans-point-meta' },
              el('span', { class: 'badge', text: x.resolved ? 'Answered' : 'Open' }),
            ),
            x.answer ? el('p', { class: 'plans-help', text: `Answer: ${x.answer}` }) : null,
          ),
        ),
        'No owner questions on the entry.',
      );
    }
    return list(
      p.history.map((h) =>
        el(
          'li',
          { class: 'plans-history' },
          el('span', { class: 'badge', text: `Change ${h.nr}` }),
          ` ${date(h.at)} · ${h.action ?? ''} · ${h.by ?? ''} · `,
          el('span', { text: h.field.includes('*') ? 'whole entry' : h.field.join(', ') }),
        ),
      ),
      'No changes in the changelog (it keeps the last 50).',
    );
  }

  // ---- The link to the queue ----
  function showInQueue(id) {
    useState({ ...s.state, room: 'queue' });
    window.QueueBoard?.showTask?.(id);
  }

  window.QueuePlans = {
    /** Is the Plans room the one on screen? (Ctrl+K: the Plans command line here, the board palette elsewhere, J7.) */
    isPlans: () => isPlans(),
    /** Leave Plans for the queue room (the Decisions tab, board/decide.js). */
    showQueue() {
      if (isPlans()) useState({ ...s.state, room: 'queue' });
    },
    /** Marker on a queue card: switch to Plans with the entry open (the filters reset, so the entry is always in the list). */
    openEntry(id) {
      if (!featureOn('plans')) return; // the Plans module is off (features.plans)
      // The plan page on the Roadmap (the plan first, the facts under Details); without roadmap.js the entry list.
      if (window.QueuePlanRoadmap) {
        useState({ ...V.readUrl('?room=plans&surface=roadmap'), entry: id }, { focus: 'page-title' });
        return;
      }
      useState({ ...V.readUrl('?room=plans'), entry: id, tab: 'summary' }, { scroll: true });
      room.querySelector('.plans-entry.selected .plans-entry-button')?.focus();
    },
    /** Opens the Issues page (the issues line in Decisions, board/decide.js). */
    openIssues() {
      if (featureOn('plans')) openIssues();
    },
    /** The plan entries in register order (the board's "Next step" bar, GitHub #3), or null before the first fetch. */
    entries: () => s.data?.entries ?? null,
    /** The title of a plan entry (for the marker on the queue card), or null before the register is fetched. */
    title(id) {
      return entryFor(id)?.title ?? null;
    },
    /** The module switches came with a new state (board.js): leave Plans when it is off, otherwise redraw the surfaces. */
    featuresChanged() {
      if (!isPlans()) return;
      if (!featureOn('plans')) useState({ ...s.state, room: 'queue' }, { push: false });
      else if (s.data) draw();
    },
  };

  // ---- Start ----
  showRoom();
  get();
  // the keyboard and Ctrl+K (work.js), and live update: a call that waits until the register changes, so
  // changes from a Claude Code session show without a reload. If it fails, it is retried shortly; the interval
  // below is the fallback.
  window.QueuePlanWork?.install(workHelp);
  window.QueuePlanFilter?.install(filterHelp);
  async function listen() {
    if (isPlans() && !document.hidden && s.version && !s.listener) {
      await get(false, { wait: true });
      setTimeout(listen, s.error ? 10_000 : 50);
      return;
    }
    setTimeout(listen, 1_000);
  }
  listen();
  // The issues are not in the register, so the live update above does not see them: they are read here, and only while
  // the page is open or the tab gets focus.
  setInterval(() => {
    if (document.hidden || !isPlans()) return;
    get();
    if (s.state.surface === 'issues') window.QueuePlanIssues?.ensure(issuesHelp, 10_000);
  }, 15_000);
  window.addEventListener('focus', () => {
    if (!isPlans()) return;
    get();
    window.QueuePlanIssues?.ensure(issuesHelp, 10_000);
  });
})();
