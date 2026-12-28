// =============================================================
// plans/roadmap.js: the Roadmap (the start page of Plans) and the plan page (P1 and P2 of
// plans/plans-tab-ux-review-2026-11-19.md, concept B).
//
// The Roadmap reads top to bottom: one section per horizon (Inbox, Waiting on you, Now, Next, Later, Done), each plan a
// title, one plain sentence and a muted line with the status in words, the area and the next step. On a wide screen the
// horizons sit side by side as columns, with the Queue's column header (.col-header and .counter from board.css); on a
// narrow screen they are one list. The rules (which horizon, which words, how many rows) live in
// lib/queuePlanView.js; this file only draws them.
//
// The plan page puts the plan first: the title, the status sentence with the next step, the summary (or the lead
// from the plan document, marked), the actions, the tasks and the plan document (beside each other from 1200 px). The
// technical facts (priority, maturity, size, id, sources, history) are under Details below the tasks, closed by default
// and remembered per viewer.
//
// Hooks for the later tracks (P4 to P9): the toolbar is one row a track can add a control to, the plan page's sections
// are separate functions, and the horizons come from V.HORIZONS, so a new one (for example a captured plan in the
// Inbox) needs no change here.
//
// The helpers come from plans.js (h): el, state, use, width, prefs/setPref (the viewer's layout, group and density,
// kept in the browser), isExpanded/toggleExpanded (the folded sections), detailsOpen/setDetailsOpen, activeFilters,
// copyButton, cliChip, tabContent, planDocument, showInQueue, search and date. All text is set with textContent.
// =============================================================
(function () {
  'use strict';
  const V = window.QueuePlanView;

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const filterActive = (t) => Boolean(t.search) || V.countFilters(t.filter) > 0;

  /** A row of toggle buttons in the Queue's .toggles style (aria-pressed shows the choice in use). */
  function toggles(h, label, cls, items) {
    return h.el(
      'div',
      { class: `toggles ${cls}`, role: 'group', 'aria-label': label },
      items.map((x) =>
        h.el('button', {
          type: 'button',
          class: 'toggles-button',
          'data-focus': `roadmap-pref:${label}:${x.text}`,
          'aria-pressed': x.pressed ? 'true' : 'false',
          text: x.text,
          onclick: x.onclick,
        }),
      ),
    );
  }

  /**
   * The toolbar: search, Filter and Sort (P4, plans/filter.js through h.filterControls), group by, layout (not on a
   * phone, see plans.css), density and the count. Below the tray width (600 px) Group by and Compact move into the one
   * "Filter and sort" tray, so the toolbar stays one short row.
   */
  function toolbar(h, d, match, layout, prefs) {
    const t = h.state();
    const narrow = h.width() < (window.QueuePlanFilter?.TRAY_BELOW ?? 600);
    const group = () =>
      toggles(h, 'Group by', 'roadmap-group', [
        { text: 'Horizon', pressed: prefs.group !== 'area', onclick: () => h.setPref({ group: 'horizon' }) },
        { text: 'Area', pressed: prefs.group === 'area', onclick: () => h.setPref({ group: 'area' }) },
      ]);
    const density = () =>
      toggles(h, 'Density', 'roadmap-density', [
        { text: 'Compact', pressed: Boolean(prefs.compact), onclick: () => h.setPref({ compact: !prefs.compact }) },
      ]);
    return h.el(
      'div',
      { class: 'roadmap-toolbar' },
      h.el('input', {
        type: 'search',
        class: 'roadmap-search',
        'aria-label': 'Search plans',
        placeholder: 'Search plans',
        'data-focus': 'search',
        value: t.search ?? '',
        oninput: (e) => h.search(e.target.value),
      }),
      h.filterControls?.({ sort: true, trayExtra: narrow ? [group(), density()] : [] }) ?? null,
      // P6: "+ New plan" (plans/capture.js), null while features.plans is off.
      h.newPlanButton?.() ?? null,
      narrow ? null : group(),
      toggles(h, 'Layout', 'roadmap-layout', [
        { text: 'Columns', pressed: layout === 'columns', onclick: () => h.setPref({ layout: 'columns' }) },
        { text: 'List', pressed: layout === 'list', onclick: () => h.setPref({ layout: 'list' }) },
      ]),
      narrow ? null : density(),
      // the count leaves out dropped and inbox items (Inbox has its own dedicated tab).
      h.el('span', {
        class: 'roadmap-count',
        text: plural(match.filter((p) => p.priority !== 'drop' && V.horizonFor(p) !== 'inbox').length, 'plan', 'plans'),
      }),
    );
  }

  /**
   * UXD-6: with plans.legal off (the board's module switch) the plan shows no legal text, so the entry is read as if
   * it had no legal points: no "open legal point" note and no legal warning before adding to the queue.
   */
  const legalOff = () => window.QueueFeatures?.on?.('plans.legal') === false;
  const noLegal = (p) => (legalOff() && p ? { ...p, legal_open: 0, legal: null } : p);
  const notes = (p) => V.planNotes(noLegal(p));

  /** The muted line: the status in words, the area (or project when no areas exist), the next step and the warnings. */
  function cardLine(p, d) {
    const s = V.planStatus(p);
    const place = V.areaTitle(p, d.modules ?? []) || p.project || null;
    return [s.text, place, s.next, ...notes(p)].filter(Boolean).join(' · ');
  }

  /**
   * The progress of a plan with tasks: a small bar (decoration, aria-hidden) and the percent in words beside it, so it
   * never rests on color or length alone. `full` gives the whole sentence ("43% done, 3 of 7 tasks"), else "43% done".
   */
  function progress(h, p, { id = null, full = false, cls = '' } = {}) {
    const g = V.planProgress(p);
    if (!g) return null;
    return h.el(
      'p',
      { class: `plans-progress ${cls}`.trim(), id },
      h.el(
        'span',
        { class: 'plans-progress-bar', 'aria-hidden': 'true' },
        h.el('span', { class: 'plans-progress-fill', '--progress': `${g.percent}%` }),
      ),
      h.el('span', { class: 'plans-progress-text', text: full ? g.text : `${g.percent}% done` }),
    );
  }

  /**
   * P5: why a plan found only in its plan document is in the search: the matching sentence under the row, with the
   * match in a <mark> and the heading it sits under. Every part is a text node (el's text and plain string children),
   * so HTML in a document stays text. Used by the Roadmap card here and the Plan entries row (plans.js).
   * @param el the element helper
   * @param p the plan, with `docHit` from V.searchWithDocuments
   * @param id the element's id (the row's button points to it with aria-describedby)
   */
  function docHit(el, p, id) {
    const x = p?.docHit;
    if (!x || typeof x.match !== 'string' || !x.match) return null;
    return el(
      'p',
      { class: 'plans-doc-hit', id },
      el('span', {
        class: 'plans-doc-hit-where',
        text: x.heading ? `In the plan document, ${x.heading}: ` : 'In the plan document: ',
      }),
      String(x.before ?? ''),
      el('mark', { text: x.match }),
      String(x.after ?? ''),
    );
  }

  /** One plan on the roadmap: the title is the button (opens the plan page), the line describes it. */
  function card(h, d, p, compact) {
    const lineId = `roadmap-line-${p.id}`;
    const progressId = `roadmap-progress-${p.id}`;
    const hitId = `roadmap-hit-${p.id}`;
    // IP-22: the whole text, cut after two lines with a real "Show more" (board/longlist.js)
    const text = p.summary || p.lead?.text;
    const fromDocument = !p.summary && Boolean(text);
    // the progress row only in the normal density (Compact keeps one line per plan)
    const bar = compact ? null : progress(h, p, { id: progressId, cls: 'roadmap-card-progress' });
    // P5: a plan found in its document shows the matching sentence under the row, also in Compact (it explains the hit)
    const hit = docHit(h.el, p, hitId);
    return h.el(
      'li',
      { class: `roadmap-card h-${V.horizonFor(p)}`, 'data-roadmap-entry': p.id },
      h.el('button', {
        type: 'button',
        class: 'roadmap-card-link',
        text: p.title || p.id,
        'data-focus': `roadmap:${p.id}`,
        'aria-describedby': [lineId, bar ? progressId : null, hit ? hitId : null].filter(Boolean).join(' '),
        onclick: () => h.use({ entry: p.id }),
      }),
      compact
        ? null
        : h.el(
            'div',
            {
              class: `roadmap-card-sentence${fromDocument ? ' from-document' : ''}${text ? '' : ' none'}`,
              title: fromDocument ? 'From the plan document' : null,
            },
            (text ? window.longText?.({ key: `roadmap:${p.id}`, text }) : null) ?? h.el('p', { text: text || 'No summary yet' }),
          ),
      h.el('p', { class: 'roadmap-card-line', id: lineId, text: cardLine(p, d) }),
      bar,
      hit,
      // P7: an Inbox row carries Claude's proposal with Accept, Edit, Decline and Merge (plans/triage.js); null otherwise
      h.triageBlock?.(p) ?? null,
    );
  }

  /** One section (a horizon or an area): the header with its count, the cards up to the fold, the fold button. */
  function section(h, d, sec, { compact, active, foldAfter }) {
    const expanded = h.isExpanded(sec.id);
    const shown = V.sectionShown(sec.id, sec.count, { foldAfter, expanded, active });
    const hidden = sec.count - shown;
    // Done and Dropped fold as a whole ("Show 3 done"); a long section folds its tail ("Show 4 more").
    const whole = sec.id === 'done' || sec.id === 'dropped' ? sec.id : null;
    let more = null;
    if (hidden > 0 || (expanded && !active && V.sectionShown(sec.id, sec.count, { foldAfter }) < sec.count)) {
      more = h.el('button', {
        type: 'button',
        class: 'roadmap-more',
        'aria-expanded': expanded ? 'true' : 'false',
        'data-focus': `roadmap-more:${sec.id}`,
        text: expanded
          ? whole
            ? `Hide ${whole}`
            : 'Show fewer'
          : whole
            ? `Show ${hidden} ${whole}`
            : `Show ${hidden} more`,
        onclick: () => h.toggleExpanded(sec.id),
      });
    }
    return h.el(
      'section',
      { class: `roadmap-section h-${sec.id}`, 'aria-label': `${sec.title}, ${plural(sec.count, 'plan', 'plans')}` },
      h.el(
        'div',
        { class: 'col-header' },
        h.el('h2', { text: sec.title }),
        h.el('span', { class: 'counter', 'aria-hidden': 'true', text: String(sec.count) }),
        sec.note ? h.el('span', { class: 'roadmap-section-note', text: sec.note }) : null,
      ),
      shown || !sec.count
        ? h.el(
            'ul',
            { class: 'roadmap-cards', 'data-scroll': `roadmap-col:${sec.id}` },
            sec.entries.slice(0, shown).map((p) => card(h, d, p, compact)),
          )
        : null,
      !sec.count ? h.el('p', { class: 'roadmap-section-empty', text: 'Nothing here.' }) : null,
      more,
    );
  }

  /**
   * P5: one status line under the toolbar while a search reaches into the plan documents ("Searching the plan
   * documents…", then "2 more plans found in the plan documents"). role status, so a screen reader hears it.
   */
  function docStatus(h, match) {
    const ds = h.docSearch?.();
    if (!ds) return null;
    const text = V.docSearchText(match.filter((p) => p.docHit && V.horizonFor(p) !== 'inbox').length, ds);
    return text ? h.el('p', { class: 'roadmap-doc-status', role: 'status', text }) : null;
  }

  /** The empty states: no register, or nothing matches (names the search and offers to clear it). */
  function empty(h, d) {
    const t = h.state();
    if (!d.exists || !(d.entries ?? []).length) {
      // P6: with quick capture the first plan is one click away; without it, Claude registers plans with /plans.
      const add = h.newPlanButton?.() ?? null;
      return h.el(
        'div',
        { class: 'empty' },
        h.el('p', {
          text: add
            ? 'No plans yet. Add the first one: a title and a few sentences are enough.'
            : 'No plans yet. Ask Claude to register a plan with /plans, and it shows up here.',
        }),
        add,
      );
    }
    // P5: while the plan documents are still being searched the status line says so; "No plans match" waits for it.
    if (h.docSearch?.()?.busy) return null;
    // P9 (section 7.6): the words name the search and the filter as the Filter button does, and each has its own
    // Clear button, shown only when it applies, so clearing one keeps the other.
    const n = V.countFilters(t.filter);
    return h.el(
      'div',
      { class: 'empty' },
      h.el('p', { text: V.noMatchText(t.search, n) }),
      h.el(
        'div',
        { class: 'roadmap-empty-actions' },
        t.search
          ? h.el('button', {
              type: 'button',
              class: 'button button-outline',
              text: 'Clear search',
              'data-focus': 'search',
              onclick: () => h.use({ search: '' }),
            })
          : null,
        n
          ? h.el('button', {
              type: 'button',
              class: 'button button-outline',
              text: 'Clear filter',
              onclick: () => h.use({ filter: V.emptyFilter() }),
            })
          : null,
      ),
    );
  }

  /**
   * The Roadmap.
   * @param h helpers from plans.js
   * @param d the /api/plans payload
   * @param match the entries after the filters and the search (V.filter)
   */
  function cells(h, d, match) {
    const t = h.state();
    const prefs = h.prefs();
    const layout = V.roadmapLayout({ width: h.width(), choice: prefs.layout });
    const active = filterActive(t);
    const foldAfter = V.ROADMAP_FOLD_AFTER;
    const compact = Boolean(prefs.compact);
    // P6: the "+ New plan" form opens right under the toolbar (plans/capture.js; null while it is closed).
    const wrap = h.el(
      'div',
      { class: 'roadmap' },
      toolbar(h, d, match, layout, prefs),
      h.captureForm?.() ?? null,
      h.activeFilters(),
      docStatus(h, match),
    );
    if (!d.exists || !match.length) {
      const none = empty(h, d);
      if (none) wrap.append(none);
      return wrap;
    }
    const sections = V.roadmapSections(match, {
      group: prefs.group === 'area' ? 'area' : 'horizon',
      modules: d.modules ?? [],
      keepEmpty: layout === 'columns' && !active,
      // P4: with a Sort other than Roadmap order, the plans keep the sorted order inside each section
      order: V.cleanSort(h.sort?.()) === 'roadmap' ? 'horizon' : 'given',
      // PLANS-INBOX-UX-1: Inbox has its own full-width tab, so Roadmap keeps 5-6 readable columns at 1440 px.
      includeInbox: false,
    });
    // The Inbox searches fewer fields than the Roadmap and has no other filters, so the count is what the Inbox lists
    // for the same search and project (plans/triage.js inboxView), never the Roadmap's own.
    const chosen = t.filter?.project?.length === 1 ? t.filter.project[0] : '';
    const inboxFilter = { query: t.search ?? '', project: chosen === V.WITHOUT_PROJECT ? 'none' : chosen };
    const inboxMatch = match.filter((p) => V.horizonFor(p) === 'inbox').length;
    const inboxOnly = inboxMatch ? (window.QueuePlanTriage?.inboxView(d, inboxFilter).filtered.length ?? 0) : 0;
    const openInbox = () => (h.openInbox ? h.openInbox(inboxFilter) : h.use({ surface: 'inbox', entry: null }));
    if (!sections.length) {
      if (inboxOnly > 0 && !h.docSearch?.()?.busy) {
        const n = V.countFilters(t.filter);
        wrap.append(
          h.el(
            'div',
            { class: 'empty' },
            h.el('p', {
              // "matching" only when the Inbox lists as many as match here (it does not know the other filters)
              text: active
                ? `${inboxOnly === inboxMatch ? plural(inboxOnly, 'matching plan is', 'matching plans are') : plural(inboxOnly, 'plan is', 'plans are')} in the Inbox tab.`
                : `All ${plural(inboxOnly, 'plan is', 'plans are')} in the Inbox tab.`,
            }),
            h.el(
              'div',
              { class: 'roadmap-empty-actions' },
              h.el('button', {
                type: 'button',
                class: 'button button-outline',
                text: `Open Inbox (${inboxOnly})`,
                onclick: openInbox,
              }),
              t.search
                ? h.el('button', {
                    type: 'button',
                    class: 'button button-outline',
                    text: 'Clear search',
                    'data-focus': 'search',
                    onclick: () => h.use({ search: '' }),
                  })
                : null,
              n
                ? h.el('button', {
                    type: 'button',
                    class: 'button button-outline',
                    text: 'Clear filter',
                    onclick: () => h.use({ filter: V.emptyFilter() }),
                  })
                : null,
            ),
          ),
        );
        return wrap;
      }
      const none = empty(h, d);
      if (none) wrap.append(none);
      return wrap;
    }
    if (inboxOnly > 0)
      wrap.append(
        h.el(
          'p',
          { class: 'roadmap-doc-status' },
          h.el('button', { type: 'button', class: 'link-button', text: `${inboxOnly} more in Inbox`, 'data-focus': 'roadmap-inbox', onclick: openInbox }),
        ),
      );
    wrap.append(
      h.el(
        'div',
        {
          class: `roadmap-body roadmap-${layout}${compact ? ' compact' : ''}`,
          // P9: the columns are their own scroll box (sticky headers), so plans.js keeps their place across a redraw
          'data-scroll': layout === 'columns' ? 'roadmap-columns' : null,
        },
        sections.map((sec) => section(h, d, sec, { compact, active, foldAfter })),
      ),
    );
    return wrap;
  }

  // ---- The plan page ---------------------------------------------------------------------------------------------

  function head(h, p) {
    const s = V.planStatus(p);
    const noteList = notes(p);
    return h.el(
      'div',
      { class: 'plans-page-head' },
      h.el('button', {
        type: 'button',
        class: 'link-button plans-page-back',
        text: h.state()?.surface === 'inbox' ? 'Back to the inbox' : 'Back to the roadmap',
        'data-focus': 'page-back',
        onclick: () => h.use({ entry: null }),
      }),
      // tabindex -1: plans.js moves focus here when the page opens, so a screen reader starts at the title.
      h.el('h2', { tabindex: '-1', 'data-focus': 'page-title', text: p.title || p.id }),
      h.el('p', { class: 'plans-page-status', text: s.next ? `${s.text}. Next: ${s.next}.` : `${s.text}.` }),
      progress(h, p, { full: true, cls: 'plans-page-progress' }),
      noteList.length ? h.el('p', { class: 'plans-page-notes', text: noteList.join(' · ') }) : null,
    );
  }

  /** The person's summary in full, else the lead from the plan document with where it came from. */
  function summary(h, p) {
    if (p.summary) return [h.el('p', { class: 'plans-page-summary', text: p.summary })];
    if (p.lead?.text)
      return [
        h.el('p', { class: 'plans-page-summary from-document', text: p.lead.text }),
        h.el('p', {
          class: 'plans-page-from',
          text: `From the plan document${p.lead.path ? `, ${p.lead.path}${p.lead.anchor ? ` ${p.lead.anchor}` : ''}` : ''}`,
        }),
      ];
    return [
      h.el('p', {
        class: 'plans-page-summary none',
        text: 'No summary yet. Your agent writes one when the plan is shaped.',
      }),
    ];
  }

  /** P8: "See tasks" when the plan has tasks (the Queue filtered on the plan). */
  function seeTasksButton(h, p, step) {
    if (step.kind !== 'see') return null;
    return h.el('button', {
      type: 'button',
      class: 'toggles-button',
      text: 'See tasks',
      title: `Opens the Queue with only the tasks of ${p.id} (plan:${p.id} in the search)`,
      'data-focus': `plan-see-tasks:${p.id}`,
      onclick: () => h.showPlanTasks?.(p.id),
    });
  }

  /**
   * The actions (UXD-6): one primary "Add to queue" that opens the Add to queue dialog (plans/read.js), "See tasks" when
   * the plan has tasks, and Open in Plan entries. The Claude Code lines (Copy Claude prompt) sit under More: they are
   * a second way, never the main action.
   */
  function actions(h, d, p) {
    const prep = V.prepare(noLegal(p), d);
    const step = V.planToTasks(p, d);
    return h.el(
      'div',
      { class: 'plans-page-actions' },
      h.addTaskButton?.(p) ?? null,
      seeTasksButton(h, p, step),
      h.el('button', {
        type: 'button',
        class: 'toggles-button',
        text: 'Open in Plan entries',
        onclick: () => h.use({ surface: 'entries', entry: p.id }),
      }),
      h.el(
        'details',
        { class: 'plans-page-more' },
        h.el('summary', { text: 'More' }),
        h.el('p', { class: 'plans-page-hint', text: 'Copy Claude prompt: work on the plan in Claude Code' }),
        h.cliChip(V.entryLine(p, d)),
        h.el('p', { class: 'plans-page-hint', text: 'Or let Claude split it into queue tasks' }),
        h.cliChip(prep.line),
        prep.warnings.length
          ? h.el(
              'ul',
              { class: 'plans-page-warnings' },
              prep.warnings.map((w) => h.el('li', { text: w })),
            )
          : null,
      ),
    );
  }

  function documentSection(h, p) {
    // P9 (section 7.6): a plan without a document the board can show gets a short empty state (a title and what
    // happens next) instead of a line of small text under the heading.
    const none = V.planDocEmpty(p);
    return h.el(
      'section',
      { class: 'plans-page-doc', 'aria-label': 'The plan document' },
      h.el('h3', { text: 'The plan document' }),
      none
        ? h.el(
            'div',
            { class: 'plans-page-empty' },
            h.el('p', { class: 'plans-page-empty-title', text: none.title }),
            h.el('p', { class: 'plans-page-empty-text', text: none.text }),
          )
        : h.planDocument(p),
    );
  }

  /** P8: why a plan without tasks has none yet, and what turns it into tasks. */
  const NO_TASKS_HINT = {
    turn: 'The plan is shaped: Add to queue makes a task you approve (or let Claude split it, under More).',
    shape: 'It becomes tasks once it is shaped: work on the plan with Claude first (under More).',
  };

  function tasks(h, d, p) {
    const q = (p.queue ?? []).filter((o) => o.status !== 'cancelled');
    const step = V.planToTasks(p, d);
    const focus = V.planFocus(p);
    return h.el(
      'section',
      { class: 'plans-page-tasks', 'aria-label': 'Tasks' },
      h.el('h3', { text: 'Tasks' }),
      h.el('p', { text: V.tasksSentence(p) }),
      // P8: focus stays a Queue concept; the page only says which step covers the plan (the Focus tab changes it).
      focus ? h.el('p', { class: 'plans-page-focus', text: focus.text }) : null,
      NO_TASKS_HINT[step.kind] ? h.el('p', { class: 'plans-page-hint', text: NO_TASKS_HINT[step.kind] }) : null,
      q.length
        ? h.el(
            'ul',
            { class: 'plans-page-task-list' },
            // One row per task: the title on the left, its status on the right in the same row (plans.css), a divider
            // between rows, so a status never reads as a heading for the next task. The status describes its button.
            q.map((o) => {
              const statusId = `plans-page-task-status-${String(o.id).replace(/[^A-Za-z0-9_-]/g, '-')}`;
              return h.el(
                'li',
                { class: 'plans-page-task' },
                h.el('button', {
                  type: 'button',
                  class: 'link-button',
                  text: `${o.id} ${o.title ?? ''}`.trim(),
                  title: 'Show in the Queue',
                  'aria-describedby': statusId,
                  onclick: () => h.showInQueue(o.id),
                }),
                h.el('span', { class: 'plans-page-task-status', id: statusId, text: V.queueStatusText(o) }),
              );
            }),
          )
        : null,
    );
  }

  /**
   * Open owner questions and legal points, only when there are any. The legal points only with plans.legal on
   * (UXD-6); the questions are answered in the app's one Decisions room (the link under them).
   */
  function questions(h, d, p) {
    const open = (p.ownerQuestions ?? []).filter((q) => !q.resolved).length;
    const legal = p.legal_open && h.legalOn?.() !== false ? p.legal_open : 0;
    if (!open && !legal) return null;
    const title = legal ? 'Questions and legal points' : 'Questions';
    return h.el(
      'section',
      { class: 'plans-page-questions', 'aria-label': title },
      h.el('h3', { text: title }),
      open ? h.tabContent('decisions', p, d) : null,
      open ? (h.decisionsLink?.() ?? null) : null,
      legal ? h.tabContent('legal', p, d) : null,
    );
  }

  /** Details: the technical facts, closed by default, the open state remembered (the task panel's .panel-details). */
  function details(h, d, p) {
    const det = h.el(
      'details',
      { class: 'panel-details plans-page-details', open: h.detailsOpen() },
      h.el('summary', null, 'Details', h.el('span', { class: 'panel-details-hint', text: V.detailsLine(p) })),
      h.tabContent('summary', p, d, { withSummary: false }),
      h.tabContent('history', p, d),
    );
    det.addEventListener('toggle', () => h.setDetailsOpen(det.open));
    return det;
  }

  /**
   * The plan page.
   * @param h helpers from plans.js
   * @param d the /api/plans payload
   * @param p the entry
   */
  function page(h, d, p) {
    // One column in this order: head, summary, actions, questions, the tasks and Details, then the document, which can
    // be long (IP-04). From 1200 px (plans.css) the tasks and Details sit in a side column beside the document, so the
    // document keeps a readable line length and the space beside it is used.
    return h.el(
      'article',
      { class: 'plans-page', 'aria-label': p.title || p.id },
      h.el(
        'div',
        { class: 'plans-page-main' },
        head(h, p),
        // P7: the proposal for a plan still in the Inbox, right under the title (plans/triage.js)
        h.triageBlock?.(p) ?? null,
        summary(h, p),
        actions(h, d, p),
        questions(h, d, p),
      ),
      h.el('div', { class: 'plans-page-side' }, tasks(h, d, p), details(h, d, p)),
      documentSection(h, p),
    );
  }

  // `empty` is also used by the Plan entries list (plans.js), so both surfaces say the same thing (P9).
  window.QueuePlanRoadmap = { cells, page, docHit, empty };
})();
