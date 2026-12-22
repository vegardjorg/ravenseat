// =============================================================
// graph.js: the "Dependencies" view on the kanban board. Vanilla JS, no build step, no dependencies.
//
// Tasks are circles (area by estimate, fill in the project color, the ring shows status) and owner questions are
// rounded squares with "?". The lines go from predecessor to successor. Which nodes are shown and where they sit
// is computed by the pure functions in scripts/lib/queueGraph.js (served as /queueGraph.js, window.QueueGraph) once per
// queue change, filter and option (cached here), never per render: wheel and drag change only one transform.
//
// board.js owns the state, the search, the filter menu, detailPanel and the chain (t.chain). It calls
//   window.QueueGraphView.draw(ctx)  when the view is drawn, and
//   window.QueueGraphView.mark(id, chain)  when the chain is selected or reset (Esc).
// mark() also fills the chain status line in the top area and switches the legend's "faded" entry (QA-1e Q6); the
// status line's "Clear selection" calls ctx.resetChain and its hidden-member causes come from ctx.chainCauses.
// All text is set with textContent; the colors are the CSS variables from theme.css (light and dark).
// UXD-4: the legend and the Show switches sit in folds (Legend, Display), the zoom has minus, plus and Fit buttons, the
// chain line is a pill shown only while a chain is picked, a question node opens a popover in place (with a link to
// Decisions), and one warning stripe shows when the queue sweep (lib/queueSweep.js, ctx.data.sweep) finds a dependency
// cycle or a task that waits on one that never runs. Tested in tests/orchestrator/lib/__tests__/queueBoardViewsUnit.test.ts.
// =============================================================
'use strict';

(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const STORAGE = 'queue-board-graph';
  // The state in words lives in queueGraph.js (STATE_TEXT for names, STATE_SHORT for the muted line under a title,
  // SP_KIND for a question's kind),
  // so the names, the tooltips and the labels say the same thing.
  const stateShort = (n) => window.QueueGraph?.STATE_SHORT?.[n.state] ?? n.status;

  // Where the ids sit (B33). A task's ring has radius r + RING_GAP, and its thickest stroke in board.css is
  // RING_STROKE_MAX (a selected node); half of that stroke lies outside the ring. The label hangs below that outer
  // edge with LABEL_GAP to spare (dominant-baseline: hanging in board.css, so the font size never moves its top).
  // A question's label hangs at the same offset below its square (its stroke is at most 3, so it is clear too). The
  // offset equals queueGraph's MEASURE.labelTop, the space the layout reserves (deps H1).
  const RING_GAP = 3;
  const RING_STROKE_MAX = 4;
  const LABEL_GAP = 3;
  /** The y of a task's label (its top) below a circle with radius r: clear of the ring at every size. */
  const labelY = (r) => r + RING_GAP + RING_STROKE_MAX / 2 + LABEL_GAP;
  /** The outer edge of a node with radius r: the ring at its thickest stroke (a selected or focused node). */
  const ringEdge = (r) => r + RING_GAP + RING_STROKE_MAX / 2;
  // BOARD-DEPS-ARROW-1: the space between an arrow's tip and the ring, and the head's size in px (markerUnits
  // userSpaceOnUse, so a thicker edge stroke never makes the head reach into the node).
  const ARROW_GAP = 2;
  const ARROW_SIZE = 12; // about the old 9 x the 1.4 stroke

  // The view's options (saved in the browser). Neighbors is on by default, the rest off.
  const option = readOption();
  // The layout for the last key (version + filter + option), and how many times it has been computed (for the check).
  let cache = { key: null, setup: null, counts: null, lead: null };
  let calculations = 0;
  // The viewport: offset and scale. null = fit on the next render. Reset when the filter or an option changes.
  let snippet = null;
  let snippetFor = null;
  let svg = null;
  let make = null;
  let surface = null;
  let ctx = null;
  // The chain status line and the legend's "faded" entry: built by draw(), updated in place by mark() (QA-1e Q6).
  let statusEl = null;
  let fadedItem = null;
  // UXD-4: the Legend and Display folds are closed by default; their open state lives as long as the page, so a redraw
  // keeps them as the user left them. questionFor: the question whose popover is open (kept across a redraw).
  let legendOpen = false;
  let displayOpen = false;
  // BOARD-DEPS-SPACE-1: the lock stripe's Show list, open or closed for as long as the page lives.
  let sweepOpen = false;
  let questionEl = null;
  let questionFor = null;

  // UXD-4 (G-10): the sweep kinds that lock the queue: a ring of tasks waiting on each other, or a task waiting on one
  // that never runs by itself (lib/queueSweep.js dependency-cycle and dead-dependency).
  const SWEEP_KINDS = new Set(['dependency-cycle', 'dead-dependency']);

  /**
   * The warning stripe's words from the sweep findings (state `sweep`, lib/queueSweep.js sweepFindings), or null when
   * the sweep found no dependency cycle or deadlock. Pure, so the test reads it without a DOM.
   */
  function sweepStripe(findings) {
    const list = (Array.isArray(findings) ? findings : []).filter((f) => f && SWEEP_KINDS.has(f.kind));
    if (!list.length) return null;
    const cycles = list.filter((f) => f.kind === 'dependency-cycle').length;
    const dead = list.length - cycles;
    const parts = [
      cycles ? plural(cycles, 'dependency cycle', 'dependency cycles') : null,
      dead ? plural(dead, 'task that waits on work that never runs', 'tasks that wait on work that never runs') : null,
    ].filter(Boolean);
    const more = list.length > 1 ? ` (and ${list.length - 1} more)` : '';
    // The count already names the kind, so the first finding drops its own "dependency cycle: " lead-in (UXD-4 r1).
    const first = String(list[0].text ?? '').replace(/^dependency cycle:\s*/i, '');
    const detail = first ? `${first.charAt(0).toUpperCase()}${first.slice(1)}${more}.` : '';
    return {
      text: `Queue locked: ${parts.join(' and ')}.${detail ? ` ${detail}` : ''}`,
      // BOARD-DEPS-SPACE-1: the stripe shows only the counts on one line; the findings sit behind its Show link.
      short: `Queue locked: ${parts.join(' and ')}`,
      items: list.map((f) => `${f.text}${f.fix ? ` Fix: ${f.fix}` : ''}`),
      title: list.map((f) => `${f.text}${f.fix ? `\nFix: ${f.fix}` : ''}`).join('\n\n'),
    };
  }

  /**
   * BOARD-DEPS-SPACE-1: the longest chain in one short line, "Longest chain: 3 tasks, A → C" (one task: its id alone,
   * no arrow), with every title in the tooltip. `path` is the chain's ids in order, `nodes` the layout's nodes (for the
   * titles). null for an empty chain. Pure, so the test reads it without a DOM.
   */
  function chainSummary(path, nodes) {
    const ids = Array.isArray(path) ? path.filter(Boolean) : [];
    if (!ids.length) return null;
    const perId = new Map((nodes ?? []).map((n) => [n.id, n]));
    const ends = ids.length === 1 ? ids[0] : `${ids[0]} → ${ids[ids.length - 1]}`;
    const named = ids.map((id) => {
      const t = perId.get(id)?.title;
      return t ? `${t} (${id})` : id;
    });
    return {
      text: `Longest chain: ${plural(ids.length, 'task', 'tasks')}, ${ends}`,
      title: `Longest chain:\n${named.join('\n→ ')}`,
    };
  }

  /**
   * The stripe element, or null (no lock found, or the server sends no sweep). BOARD-DEPS-SPACE-1: one line with the
   * counts and a Show link; Show opens the list of findings (each with its fix) under it, in place, no redraw.
   */
  function sweepEl() {
    const w = sweepStripe(ctx.data?.sweep);
    if (!w) return null;
    const el = ctx.el;
    const list = el(
      'ul',
      { class: 'graph-sweep-list', id: 'graph-sweep-list', hidden: !sweepOpen },
      w.items.map((t) => el('li', { text: t })),
    );
    const button = el('button', {
      type: 'button',
      class: 'link-button graph-sweep-show',
      text: sweepOpen ? 'Hide' : 'Show',
      'aria-expanded': sweepOpen ? 'true' : 'false',
      'aria-controls': 'graph-sweep-list',
      onclick: () => {
        sweepOpen = !sweepOpen;
        list.hidden = !sweepOpen;
        button.textContent = sweepOpen ? 'Hide' : 'Show';
        button.setAttribute('aria-expanded', sweepOpen ? 'true' : 'false');
      },
    });
    return el(
      'div',
      { class: 'graph-sweep', role: 'note', title: w.title },
      el('span', { class: 'graph-sweep-text', text: w.short }),
      button,
      list,
    );
  }

  function readOption() {
    let v = null;
    try {
      v = JSON.parse(localStorage.getItem(STORAGE) ?? 'null');
    } catch {
      v = null;
    }
    return {
      mode: v?.mode === 'project' ? 'project' : 'combined',
      freeOnes: v?.freeOnes === true,
      finished: v?.finished === true,
      neighbors: v?.neighbors !== false,
    };
  }
  function saveOption() {
    try {
      localStorage.setItem(STORAGE, JSON.stringify(option));
    } catch {
      /* private mode: the options apply only to this session */
    }
  }

  /** SVG element with attributes and children (null and false are skipped, never passed to append). */
  function s(tag, attr, ...children) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v;
      else if (k.startsWith('--')) e.style.setProperty(k, v);
      else e.setAttribute(k, String(v));
    }
    for (const b of children.flat()) if (b != null && b !== false) e.append(b);
    return e;
  }

  const plural = (n, one, more) => `${n} ${n === 1 ? one : more}`;

  /**
   * Approximate size of the view surface before it is drawn: the packing in queueGraph picks the row width from
   * it. The main surface's width, and the height below the top of the view (about 110 px for recap and options).
   * Rounded to 100 px, so small changes do not trigger a new layout. 0 (jsdom) gives the queueGraph default (1600 × 800).
   */
  function surfaceMeasure() {
    const r = ctx.main.getBoundingClientRect?.() ?? { top: 0 };
    const b = ctx.main.clientWidth || 0;
    const h = b ? Math.max(300, (window.innerHeight || 0) - r.top - 110) : 0;
    return { width: Math.round(b / 100) * 100, height: Math.round(h / 100) * 100 };
  }

  /** The layout for the current state and filter: from the cache when nothing has changed. */
  function setup() {
    const measure = surfaceMeasure();
    const key = [
      ctx.version,
      ctx.filterKey,
      option.mode,
      option.freeOnes,
      option.finished,
      option.neighbors,
      `${measure.width}x${measure.height}`,
    ].join('|');
    if (cache.key !== key) {
      const KG = window.QueueGraph;
      const graph = KG.buildGraph(ctx.data, {
        visible: ctx.visible,
        showDone: option.finished,
        showStandalone: option.freeOnes,
        neighbors: option.neighbors,
      });
      const o = KG.layer(graph, { mode: option.mode, surface: measure });
      const counts = KG.graphNumber(graph);
      // The lead sentence and the longest chain (deps H3 step 1) are computed with the layout, once per change.
      cache = { key, setup: o, counts, lead: KG.graphLead(o, counts) };
      calculations++;
    }
    // New filter or new options: show everything again. A new version of the queue (same filter) keeps the viewport.
    const what = key.slice(key.indexOf('|') + 1);
    if (snippetFor !== what) {
      snippetFor = what;
      snippet = null;
    }
    return cache;
  }

  // ---- The top of the view: lead, legend and options ----
  /**
   * The lead (deps H3 step 1, M2): one sentence that names things, from queueGraph.graphLead ("Answering "<question>"
   * unlocks the most: 4 tasks. Longest chain: A, B, C and D."), then the counts, muted. It replaces the count line,
   * which led with numbers.
   * BOARD-DEPS-SPACE-1: one line that shares its row with the option row: the longest chain by its count and its first
   * and last id (chainSummary), the counts, then the question sentence; it ends in an ellipsis when the row is too
   * narrow, and the tooltip holds the full lead with every title.
   */
  function recap(lead, o) {
    const el = ctx.el;
    const chain = chainSummary(lead.critical?.path, o.nodes);
    // The question sentence without its "Longest chain: <titles>" tail (the chain has its own short part now).
    const question = lead.lead ? lead.lead.replace(/\s*Longest chain: [\s\S]*$/, '') || null : null;
    const sep = () => el('span', { class: 'graph-lead-sep', 'aria-hidden': 'true', text: ' · ' });
    const parts = [
      chain ? el('span', { class: 'graph-lead-text', text: chain.text }) : null,
      lead.counts ? el('span', { class: 'graph-lead-counts', text: lead.counts }) : null,
      question ? el('span', { class: 'graph-lead-question', text: question }) : null,
    ].filter(Boolean);
    const title = [question, chain?.title, lead.counts].filter(Boolean).join('\n\n');
    return el(
      'p',
      { class: 'graph-lead', title: title || null },
      parts.flatMap((p, i) => (i ? [sep(), p] : [p])),
      // UXD-4: when the server sends the sweep, its stripe is the one warning; the layout's badge is the fallback.
      o.cycles.length && !Array.isArray(ctx.data?.sweep)
        ? el('span', {
            class: 'badge old',
            text: plural(o.cycles.length, 'cycle', 'cycles'),
            title:
              'Circular dependencies (drawn, but broken in the layout):\n' +
              o.cycles.map((k) => `${k.from} → ${k.to}`).join('\n'),
          })
        : null,
    );
  }

  /**
   * The legend. Besides the states, it explains the three ways a node can look dimmed (QA-1e Q6), and only the ones
   * that apply right now:
   *   - "faded": outside the selected chain. Its slot is always there (hidden with .legend-idle, which keeps the
   *     space), so selecting a chain never moves the legend; mark() switches it on and off.
   *   - "small gray": a neighbor (role 'neighbor' in queueGraph), drawn only when the filter or search hides it.
   *   - "pale": a done predecessor (role 'done'), drawn only with "Show finished".
   */
  function legend(o) {
    const el = ctx.el;
    const chunk = (cls, text, extra) =>
      el('li', extra ?? null, el('span', { class: `draw ${cls}`, 'aria-hidden': 'true' }), text);
    const has = (role) => o.nodes.some((n) => n.role === role);
    fadedItem = chunk('t-faded', 'faded: outside the selected chain', {
      'data-legend': 'faded',
      class: 'legend-idle',
      'aria-hidden': 'true',
    });
    const list = el(
      'ul',
      { class: 'graph-draw', 'aria-label': 'Legend' },
      chunk('t-ready', 'ready now'),
      chunk('t-blocked', 'blocked'),
      chunk('t-active', 'in progress'),
      // deps M4: review has its own ring and word, so it is never read as "in progress".
      chunk('t-review', 'in review'),
      // The batch queue has its own badge (dotted ring and "B", Batch).
      chunk('t-batch', 'B: in the batch queue (packed into a track)'),
      chunk('t-sp', 'owner question'),
      // deps M3: the signs the legend never named. The fill is the project, the arrows point from what must finish
      // first to what waits, a line from a "?" square is a wait on that question (solid: only a blocked ring is
      // dashed), and the longest chain from the lead is the thick line. Each sample repeats what its text says.
      chunk('t-project', 'fill colour: the project', { 'data-legend': 'project' }),
      chunk('t-arrow', 'arrows point from what must finish first to what waits', { 'data-legend': 'arrow' }),
      o.edges.some((k) => k.art === 'sp')
        ? chunk('t-sp-line', 'line from a ? square: waits on that question', {
            'data-legend': 'question-line',
          })
        : null,
      cache.lead?.critical?.edges?.length
        ? chunk('t-critical', 'thick line: the longest chain', { 'data-legend': 'critical' })
        : null,
      has('neighbor')
        ? chunk('t-neighbor', 'small gray: hidden by your filter or search', { 'data-legend': 'neighbor' })
        : null,
      has('done') ? chunk('t-done', 'pale: done', { 'data-legend': 'done' }) : null,
      fadedItem,
    );
    // UXD-4: the entries sit behind a Legend button (a native fold, closed by default).
    return fold('graph-legend', 'Legend', 'What the colours, rings and lines mean', legendOpen, (v) => (legendOpen = v), list);
  }

  /** A native fold (details) with a button-like summary; `remember` keeps its open state across a redraw. */
  function fold(cls, label, title, open, remember, ...content) {
    const box = ctx.el(
      'details',
      { class: `graph-fold ${cls}`, open },
      ctx.el('summary', { class: 'button button-outline graph-fold-button', text: label, title }),
      ...content,
    );
    box.addEventListener('toggle', () => remember(box.open));
    return box;
  }

  /**
   * The chain status line (QA-1e Q6, deps M5): "Showing the chain of <title> (<id>): 1 task before it, 2 after it ·
   * Clear selection", with the chain
   * members that are hidden right now and their actions in between (from board.js, ctx.chainCauses). The element is
   * always in the graph top with a fixed height (board.css), so the text appearing never moves the graph, and it is
   * a polite live region that mark() updates in place: a screen reader hears the change, not a new element.
   */
  function chainStatus(id, chain) {
    if (!statusEl) return;
    // UXD-4: a floating pill over the graph, shown only while a chain is picked (no empty row reserved above the graph).
    const show = !!id && !!chain;
    // BOARD-QA-1912-1: only the hidden attribute; board.css makes [hidden] win over the pill's display (no inline style,
    // which the style-src 'self' policy refuses).
    statusEl.hidden = !show;
    if (!show) {
      statusEl.replaceChildren();
      return;
    }
    const el = ctx.el;
    // deps M5: the line names the selected task by its title (queueGraph.chainText); the card views keep chainLead.
    const lead = window.QueueGraph.chainText(id, chain, cache?.setup);
    statusEl.replaceChildren(
      el('span', { class: 'graph-chain-text', text: lead }),
      ...(ctx.chainCauses?.() ?? []),
      el('span', { class: 'graph-chain-sep', 'aria-hidden': 'true', text: ' · ' }),
      el('button', {
        type: 'button',
        class: 'link-button',
        text: 'Clear selection',
        title: 'Show every task at full strength again (Esc does the same)',
        onclick: () => ctx.resetChain?.(),
      }),
    );
  }

  /**
   * The option row: Combined / Per project, the Display fold (the Show switches), the zoom (minus, plus, Fit) and the
   * Legend fold (`legendFold`). Empty graph (`empty`): only "Show standalone", the one switch that can make it non-empty.
   */
  function optionRow(empty = false, legendFold = null) {
    const el = ctx.el;
    const toggle = (key, text) =>
      el(
        'label',
        { class: 'graph-switch' },
        el('input', {
          type: 'checkbox',
          checked: option[key],
          onchange: (e) => {
            option[key] = e.target.checked;
            saveOption();
            ctx.drawOnNew();
          },
        }),
        text,
      );
    const modeButton = (m, text) =>
      el('button', {
        type: 'button',
        class: 'toggles-button',
        'aria-pressed': option.mode === m ? 'true' : 'false',
        text,
        onclick: () => {
          if (option.mode === m) return;
          option.mode = m;
          saveOption();
          ctx.drawOnNew();
        },
      });
    // UX-3: the view's "?" toggletip (the board's, board/tips.js), last in the option row.
    const help = typeof toggletip === 'function' ? toggletip('graph.page', { label: 'Dependencies' }) : null;
    if (empty) return el('div', { class: 'graph-option' }, toggle('freeOnes', 'Show standalone'), help);
    return el(
      'div',
      { class: 'graph-option' },
      el(
        'div',
        { class: 'toggles', role: 'group', 'aria-label': 'Setup' },
        modeButton('combined', 'Combined'),
        modeButton('project', 'Per project'),
      ),
      fold(
        'graph-display',
        'Display',
        'Which tasks the graph shows',
        displayOpen,
        (v) => (displayOpen = v),
        el(
          'div',
          { class: 'graph-fold-body' },
          toggle('freeOnes', 'Show standalone'),
          toggle('finished', 'Show finished'),
          toggle('neighbors', 'Show neighbors'),
        ),
      ),
      el(
        'div',
        { class: 'toggles graph-zoom', role: 'group', 'aria-label': 'Zoom' },
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: '−',
          'aria-label': 'Zoom out',
          title: 'Zoom out',
          onclick: () => zoomBy(1 / ZOOM_STEP),
        }),
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: '+',
          'aria-label': 'Zoom in',
          title: 'Zoom in',
          onclick: () => zoomBy(ZOOM_STEP),
        }),
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: 'Fit',
          title: 'Show the whole graph',
          onclick: () => customize(),
        }),
      ),
      legendFold,
      help,
    );
  }

  /** One press of the zoom buttons scales by this much, around the middle of the surface. */
  const ZOOM_STEP = 1.25;
  /** The zoom range (the wheel and the buttons share it). */
  const clampZoom = (v) => Math.min(4, Math.max(0.05, v));

  /** Zooms to scale `fresh` around the point (mx, my) of the surface; only the transform changes. */
  function zoomAt(mx, my, fresh) {
    if (!snippet) return;
    snippet = {
      s: fresh,
      x: mx - ((mx - snippet.x) * fresh) / snippet.s,
      y: my - ((my - snippet.y) * fresh) / snippet.s,
    };
    use();
  }

  /** The minus and plus buttons: zoom by `factor` around the middle of the surface. */
  function zoomBy(factor) {
    if (!snippet || !surface) return;
    zoomAt((surface.clientWidth || 0) / 2, (surface.clientHeight || 0) / 2, clampZoom(snippet.s * factor));
  }

  // ---- The graph itself ----
  /**
   * Curved path with an arrowhead from the edge of the predecessor to the edge of the successor. BOARD-DEPS-ARROW-1:
   * the path ends ARROW_GAP short of the successor's outer edge (the ring at its thickest, ringEdge), and the marker is
   * anchored at its tip (refX 10), so the whole head stands in front of the ring instead of under it. A gray neighbor
   * (smaller r, no ring) and a question's square get the same gap from the same edge.
   */
  function filePath(a, b) {
    const x1 = a.x + a.r;
    const x2 = b.x - ringEdge(b.r) - ARROW_GAP;
    const middle = x1 + Math.max(30, (x2 - x1) / 2);
    const back = x2 - x1 < 30 ? x2 - Math.max(30, (x2 - x1) / 2) : middle;
    return `M${x1} ${a.y}C${middle} ${a.y} ${back} ${b.y} ${x2} ${b.y}`;
  }

  // The tooltip, from queueGraph.nodeWords. A task: the title first (deps H1), then the id, the state, what it waits on
  // and what it unlocks, by title (H3). A neighbor is drawn small and gray because the filter or search hides it
  // (QA-1e Q6): its first line says so, so a hover or a screen reader explains the gray before the state. A question:
  // its text first, then its id, its kind and what answering it unlocks (deps L3).
  function nodeTitle(n) {
    return window.QueueGraph.nodeWords(n, cache.setup).lines.join('\n');
  }

  /** The accessible name, with the same facts as the tooltip ("Streak calendar, UI-2, blocked, waits on ..."). */
  function nodeName(n) {
    return window.QueueGraph.nodeWords(n, cache.setup).name;
  }

  /**
   * The title label below a node (deps H1): the clamped title lines (from queueGraph.buildGraph), then a muted line
   * with the id and, for a task, its state in words (so the ring is never the only signal) or, for a question, how
   * many tasks answering it unlocks. Every line has a reserved slot in the layout (queueGraph.labelBox).
   */
  function titleLabel(n, meta) {
    const line = window.QueueGraph?.MEASURE?.labelLine ?? 15;
    return s(
      'text',
      { class: 'label titled', y: labelY(n.r) },
      n.label.map((text, i) => s('tspan', { class: 'label-title', x: 0, dy: i ? line : null, text })),
      s('tspan', { class: 'label-meta', x: 0, dy: n.label.length ? line : null }, ...meta),
    );
  }

  function nodeEl(n) {
    const common = {
      'data-id': n.id,
      tabindex: 0,
      role: 'button',
      'aria-label': nodeName(n),
      transform: `translate(${n.x} ${n.y})`,
    };
    if (n.art === 'question') {
      const h = n.r;
      return s(
        'g',
        { ...common, class: `node sp sp-${n.type}`, 'data-sp': n.sp },
        s('title', { text: nodeTitle(n) }),
        s('rect', { class: 'sp-box', x: -h, y: -h, width: 2 * h, height: 2 * h, rx: 6 }),
        s('text', { class: 'sp-badge', y: 5, text: '?' }),
        titleLabel(n, [
          n.sp,
          n.locks ? ' · ' : null,
          n.locks ? s('tspan', { class: 'graph-locks', text: `unlocks ${n.locks}` }) : null,
        ]),
      );
    }
    const classes = ['node', 'task', `t-${n.state}`, `role-${n.role}`];
    if (n.r >= 16) classes.push('large');
    return s(
      'g',
      { ...common, class: classes.join(' ') },
      s('title', { text: nodeTitle(n) }),
      s('circle', {
        class: 'fill',
        r: n.r,
        '--p': n.color && n.role !== 'neighbor' ? `var(--color-${n.color})` : null,
      }),
      n.role === 'core' || n.role === 'free'
        ? s('circle', { class: 'ring', r: n.r + RING_GAP })
        : null,
      n.state === 'qa'
        ? s('circle', { class: 'qa-dot', cx: n.r + 3, cy: -n.r - 1, r: 3 })
        : null,
      // The batch queue gets a small "B" (Batch) badge at the top right.
      n.state === 'batch'
        ? s(
            'g',
            { class: 'batch-badge', transform: `translate(${n.r + 2} ${-n.r - 2})` },
            s('title', { text: 'Batch' }),
            s('circle', { r: 6.5 }),
            s('text', { y: 3.5, text: 'B' }),
          )
        : null,
      n.label
        ? titleLabel(n, [`${n.id} · ${stateShort(n)}`])
        : s('text', { class: 'label', y: labelY(n.r), text: n.id }),
    );
  }

  function drawSvg(o) {
    const el = ctx.el;
    const perId = new Map(o.nodes.map((n) => [n.id, n]));
    make = s('g', { class: 'graph-make' });
    for (const b of o.lanes)
      make.append(
        s(
          'g',
          { class: 'graph-lane', '--p': b.color ? `var(--color-${b.color})` : null },
          s('rect', { x: 0, y: b.y, width: o.width, height: b.height, rx: 8 }),
          s('text', { x: 12, y: b.y + 20, text: b.title }),
        ),
      );
    // Every chain (component) gets a subtle background, so the packing in rows reads as separate groups.
    for (const k of o.components ?? [])
      make.append(
        s('rect', {
          class: 'graph-compact',
          x: k.x,
          y: k.y,
          width: k.width,
          height: k.height,
          rx: 10,
        }),
      );
    if (o.free)
      make.append(
        s('text', {
          class: 'graph-free-title',
          x: 12,
          y: o.free.y + 20,
          text: `Standalone (${o.free.count})`,
        }),
      );
    const edges = s('g', { class: 'edges' });
    // The longest chain named in the lead is drawn a little stronger (deps H3 step 1).
    const critical = new Set(cache.lead?.critical?.edges ?? []);
    for (const k of o.edges) {
      const a = perId.get(k.from);
      const b = perId.get(k.to);
      edges.append(
        s('path', {
          class: `edge ${k.art}${k.muted ? ' muted' : ''}${k.cycle ? ' cycle' : ''}${critical.has(`${k.from}>${k.to}`) ? ' critical' : ''}`,
          d: filePath(a, b),
          'data-from': k.from,
          'data-to': k.to,
          'marker-end': 'url(#graph-arrow)',
        }),
      );
    }
    const nodes = s('g', { class: 'nodes' }, o.nodes.map(nodeEl));
    make.append(edges, nodes);
    svg = s(
      'svg',
      { class: 'graph-svg', role: 'group', 'aria-label': 'Dependencies as a graph' },
      s(
        'defs',
        null,
        s(
          'marker',
          {
            id: 'graph-arrow',
            viewBox: '0 0 10 10',
            // BOARD-DEPS-ARROW-1: anchored at the tip, so the path's end (just before the ring) is where the head points.
            refX: 10,
            refY: 5,
            // deps M3: large enough to read the direction without knowing the left-to-right convention.
            markerUnits: 'userSpaceOnUse',
            markerWidth: ARROW_SIZE,
            markerHeight: ARROW_SIZE,
            orient: 'auto-start-reverse',
          },
          s('path', { class: 'arrow', d: 'M0 0L10 5L0 10z' }),
        ),
      ),
      make,
    );
    surface = el('div', { class: 'graph-surface' }, svg);
    linkInterplay();
    return surface;
  }

  // ---- Zoom and pan: only the transform changes ----
  function use() {
    if (!make || !snippet) return;
    make.setAttribute('transform', `translate(${snippet.x} ${snippet.y}) scale(${snippet.s})`);
    // The font cap in board.css divides by the zoom, so an id stays between 12 and 14 px on screen.
    svg.style.setProperty('--graph-scale', String(Math.round(snippet.s * 1000) / 1000));
    svg.classList.toggle('zoom-medium', snippet.s >= 0.8);
    svg.classList.toggle('zoom-near', snippet.s >= 1.4);
    // Zoomed so far out that a title would be under 6 px: the titles wait for hover, focus or a zoom in.
    svg.classList.toggle('zoom-far', snippet.s < 0.5);
  }
  function customize() {
    const o = cache.setup;
    if (!surface || !o) return;
    const b = surface.clientWidth || 0;
    const h = surface.clientHeight || 0;
    let sk =
      b && h && o.width && o.height ? Math.min(b / (o.width + 20), h / (o.height + 20), 1.5) : 1;
    // If the circles become unreadable with the whole picture visible: fill the width, start at the top, scroll down.
    // With title labels, at most 1 (the 12 px the labels are laid out for), so more of the graph stays in view.
    if (b && o.width && sk < (o.readableScale ?? 0))
      sk = Math.min(b / (o.width + 20), o.labelled ? 1 : 1.5);
    snippet = {
      s: sk,
      x: b ? (b - o.width * sk) / 2 : 0,
      y: h ? Math.max(0, (h - o.height * sk) / 2) : 0,
    };
    use();
  }

  let moved = false;
  function linkInterplay() {
    surface.addEventListener(
      'wheel',
      (e) => {
        if (!snippet) return;
        e.preventDefault();
        const r = surface.getBoundingClientRect();
        zoomAt(e.clientX - r.left, e.clientY - r.top, clampZoom(snippet.s * Math.exp(-e.deltaY * 0.0015)));
      },
      { passive: false },
    );
    let start = null;
    surface.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !snippet) return;
      start = { x: e.clientX, y: e.clientY, ux: snippet.x, uy: snippet.y, id: e.pointerId };
      moved = false;
    });
    surface.addEventListener('pointermove', (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) {
        moved = true;
        surface.setPointerCapture?.(e.pointerId);
        surface.classList.add('drags');
      }
      snippet = { ...snippet, x: start.ux + dx, y: start.uy + dy };
      use();
    });
    const end = () => {
      start = null;
      surface.classList.remove('drags');
    };
    surface.addEventListener('pointerup', end);
    surface.addEventListener('pointercancel', end);

    // Click (not after a drag) and Enter: a task opens the panel and selects the chain; a question shows a popover in
    // place (UXD-4), with a Decide link to its card in Decisions, where it is answered.
    const opened = (g) => {
      if (g.dataset.sp) showQuestion(g.dataset.id);
      else ctx.openPanel(g.dataset.id);
    };
    surface.addEventListener('click', (e) => {
      if (moved) {
        moved = false;
        return;
      }
      const g = e.target.closest?.('.node');
      if (g) opened(g);
    });
    surface.addEventListener('keydown', (e) => {
      const g = e.target.closest?.('.node');
      if (g && e.key === 'Enter') {
        e.preventDefault();
        opened(g);
      }
    });
  }

  /**
   * The question popover (UXD-4): a click on a "?" node shows the question in place, with what it unlocks and a Decide
   * button that opens its card in Decisions. Close or Esc gives the focus back to the node. The node id is kept, so a
   * redraw (a new queue version) shows it again while the question is still in the graph.
   */
  function showQuestion(id, takeFocus = true) {
    const n = cache.setup?.nodes.find((x) => x.id === id && x.art === 'question');
    closeQuestion(false);
    if (!n || !surface) return;
    const el = ctx.el;
    const [first, ...rest] = window.QueueGraph.nodeWords(n, cache.setup).lines;
    questionFor = id;
    questionEl = el(
      'div',
      { class: 'graph-question', role: 'dialog', 'aria-label': `Owner question ${n.sp}`, 'data-sp': n.sp },
      el('p', { class: 'graph-question-text', text: n.text ?? first ?? n.sp }),
      rest.length ? el('p', { class: 'graph-question-meta', text: rest.join(' · ') }) : null,
      el(
        'div',
        { class: 'graph-question-actions' },
        el('button', {
          type: 'button',
          class: 'button button-filled button-small',
          text: 'Decide',
          title: 'Open this question in Decisions to answer it',
          onclick: () => ctx.openDecisions(`decide:${n.sp}`),
        }),
        el('button', {
          type: 'button',
          class: 'button button-outline button-small',
          text: 'Close',
          onclick: () => closeQuestion(true),
        }),
      ),
    );
    questionEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeQuestion(true);
    });
    // A press inside the popover never starts a pan of the graph under it.
    questionEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    surface.append(questionEl);
    if (takeFocus) questionEl.querySelector('button')?.focus({ preventScroll: true });
  }

  /** Closes the question popover; `refocus` gives the focus back to its node. */
  function closeQuestion(refocus) {
    const id = questionFor;
    questionEl?.remove();
    questionEl = null;
    questionFor = null;
    if (refocus && id && make)
      make.querySelector(`.node[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  /** The chain from the board (queueBoard's chain): selected, before and after are highlighted; so are blocking questions. */
  function mark(id, chain) {
    if (!svg?.isConnected) return;
    const forSet = new Set(chain?.before ?? []);
    const afterSet = new Set(chain?.after ?? []);
    const inChain = (x) => x === id || forSet.has(x) || afterSet.has(x);
    const active = !!id && !!chain;
    svg.classList.toggle('chain-active', active);
    const spWith = new Set();
    for (const p of make.querySelectorAll('.edge')) {
      const from = p.dataset.from;
      const to = p.dataset.to;
      const withId = active && inChain(to) && (inChain(from) || p.classList.contains('sp'));
      if (withId && p.classList.contains('sp')) spWith.add(from);
      p.classList.toggle('i-chain', withId);
    }
    for (const g of make.querySelectorAll('.node')) {
      const x = g.dataset.id;
      g.classList.toggle('selected', active && x === id);
      g.classList.toggle('before', active && forSet.has(x));
      g.classList.toggle('after', active && afterSet.has(x));
      g.classList.toggle('i-chain', active && spWith.has(x));
    }
    // Say why the rest is faded (QA-1e Q6): the legend's "faded" entry and the status line follow the chain.
    if (fadedItem) {
      fadedItem.classList.toggle('legend-idle', !active);
      if (active) fadedItem.removeAttribute('aria-hidden');
      else fadedItem.setAttribute('aria-hidden', 'true');
    }
    chainStatus(active ? id : null, active ? chain : null);
    // deps M5: a new selection is brought into the part of the surface the side panel does not cover. Once per
    // selection, so a later pan or zoom by hand is never undone by a redraw.
    if (!active) keptFor = null;
    else if (keptFor !== id) {
      keptFor = id;
      keepInView(id, chain);
    }
  }

  /** The id whose chain keepInView last placed (reset when the selection is cleared). */
  let keptFor = null;

  /**
   * Moves the view so the selected chain (circles and titles) lies in the free part of the surface: left of the side
   * panel when it floats over the graph, and above the bottom of the window. Pure math in queueGraph.panInto.
   */
  function keepInView(id, chain) {
    const o = cache?.setup;
    if (!surface || !snippet || !o) return;
    const sr = surface.getBoundingClientRect();
    if (!sr.width || !sr.height) return; // not laid out (hidden view or a test without layout)
    const area = {
      left: 0,
      top: Math.max(0, -sr.top),
      right: sr.width,
      bottom: Math.min(sr.height, (window.innerHeight || sr.bottom) - sr.top),
    };
    const panel = document.getElementById('panel');
    if (panel && !panel.hidden) {
      const pr = panel.getBoundingClientRect();
      if (pr.width && pr.left < sr.right && pr.right > sr.left) area.right = Math.min(area.right, pr.left - sr.left);
    }
    // Too little room beside the panel to be of use (the modal sheet on a narrow window): leave the view.
    if (area.right - area.left < 240 || area.bottom - area.top < 160) return;
    const ids = [id, ...(chain?.before ?? []), ...(chain?.after ?? [])];
    // The questions the chain waits on are lit with it (mark), so they belong in view too.
    const inChain = new Set(ids);
    for (const k of o.edges ?? []) if (k.art === 'sp' && inChain.has(k.to)) ids.push(k.from);
    const box = window.QueueGraph.chainBox(o, ids);
    if (!box) return;
    const own = o.nodes.find((n) => n.id === id);
    const fresh = window.QueueGraph.panInto(box, snippet, area, {
      focus: own ? { x: own.x, y: own.y } : undefined,
    });
    if (!fresh) return;
    snippet = fresh;
    use();
  }

  /** Draws the view in `ctx.main` (board.js has emptied it). */
  function draw(c) {
    ctx = c;
    const el = c.el;
    const { setup: o, lead } = setup();
    const focus = document.activeElement?.closest?.('.graph-svg .node')?.dataset.id ?? null;
    if (!o.nodes.length) {
      // Empty (deps M2): one plain sentence and its action (the shared emptyState from board.js says when the search
      // or a filter hides everything), with only the switch that could change the result. No lead, legend or Fit.
      svg = null;
      make = null;
      surface = null;
      statusEl = null;
      fadedItem = null;
      questionEl = null;
      questionFor = null;
      const text = 'No task here waits on another task or on a question.';
      c.main.append(
        el('div', { class: 'graph-top' }, sweepEl(), optionRow(true)),
        window.QueueEmpty ? window.QueueEmpty(text) : el('p', { class: 'empty', text }),
      );
      return;
    }
    // UXD-4: the chain pill floats over the graph and shows only while mark() has a chain (no reserved empty row).
    statusEl = el('p', {
      class: 'graph-chain-status graph-chain-pill',
      role: 'status',
      'aria-live': 'polite',
      hidden: true,
    });
    const top = el('div', { class: 'graph-top' }, sweepEl(), recap(lead, o), optionRow(false, legend(o)));
    const keepQuestion = questionFor;
    const inQuestion = !!document.activeElement?.closest?.('.graph-question');
    questionEl = null;
    questionFor = null;
    c.main.append(top, drawSvg(o));
    surface.append(statusEl);
    if (snippet) use();
    else customize();
    if (keepQuestion) showQuestion(keepQuestion, inQuestion);
    if (focus)
      make.querySelector(`.node[data-id="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  window.QueueGraphView = {
    draw,
    mark,
    labelY,
    sweepStripe,
    chainSummary,
    get calculations() {
      return calculations;
    },
  };
})();
