// =============================================================
// longlist.js: the board's one long list, one long text and one fold, and a queue reason in plain words
// (BOARD-LISTS-1). A page that shows many rows or a long text uses these instead of its own "show more".
//
//   - longList(o): groups with a count, the first 10 rows, "Show 10 more" and "Show all N". A closed group draws no row.
//     After "Show more" the focus goes to the first new row, and a status says how many are shown.
//   - longText(o): two or three lines, then a real "Show more" button, only when the text is cut.
//   - longFold(o): one closed part of a page (a legend, notes), built only when it is open.
//   - reasonInWords(text), reasonGroups(rows, of): why a task waits, without the terminal command at the end.
//
// What is open, how far a list is shown and the search hold for the visit, by `key`, so a redraw of the page keeps them.
// So does the focus: a page is redrawn by throwing the old elements away, and the new list takes the focus back when it
// was in the old one. Every text goes in as text (el(), board/core.js), never as HTML. Styles: board/longlist.css.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md): top-level names are shared with the
// other scripts. Used by board/timeline.js and board/settings.js. Tested in tests/orchestrator/lib/__tests__/boardLongList.test.ts.
// =============================================================
'use strict';

/** Rows shown at first, rows per "Show more", and the row count above which a list that wants a search field has one. */
const LONG_FIRST = 10;
const LONG_MORE = 10;
const LONG_SEARCH_OVER = 20;

/** Per list key: { shown: Map(pager → rows), open: Map(group → bool), query }. */
const longLists = new Map();
/** The keys of the long texts and the folds that are open. */
const longOpen = new Set();
let longSeq = 0;

// ---- Focus through a redraw ----

/** The element in a long list, text or fold that had the focus last, also after a redraw took it off the page. */
let longFocused = null;
document.addEventListener('focusin', (e) => {
  longFocused = e.target?.closest?.('.ll') ? e.target : null;
});
// A press anywhere else means the viewer left it, also where nothing takes the focus.
document.addEventListener('pointerdown', (e) => {
  if (!e.target?.closest?.('.ll')) longFocused = null;
});

/** The first control in a row, or the row itself. */
function longFocusRow(row) {
  const control = row.querySelector('button:not([disabled]), a[href]');
  if (!control) row.tabIndex = -1;
  (control ?? row).focus();
}

/** Puts the focus back in `root` once it is on the page, if a redraw took it from the same thing in the old one. */
function longKeepFocus(root) {
  const was = longFocused;
  if (!was) return;
  queueMicrotask(() => {
    if (was.isConnected || !root.isConnected) return;
    const now = document.activeElement;
    if (now && now !== document.body && !root.contains(now)) return;
    const key = was.dataset.focus;
    const same = key && [...root.querySelectorAll('[data-focus]')].find((x) => x.dataset.focus === key);
    if (same) {
      if (same !== now) same.focus({ preventScroll: true });
      // A checkbox has no selection (null), and setting one throws.
      if (was.selectionStart != null && same.selectionStart != null) same.setSelectionRange(was.selectionStart, was.selectionEnd);
      return;
    }
    const row = was.closest('[data-row]')?.dataset.row;
    if (row == null || was.closest('.ll').dataset.list !== root.dataset.list) return;
    const again = [...root.querySelectorAll('[data-row]')].find((x) => x.dataset.row === row);
    if (again && !again.contains(now)) longFocusRow(again);
  });
}

// ---- The fold and the text ----

/** The shared fold button (board.css .fold-button): the state on a real button, the chevron only decoration. */
function longFoldButton({ label, count, open, controls, focus, onclick }) {
  return el(
    'button',
    { type: 'button', class: 'fold-button', 'aria-expanded': String(open), 'aria-controls': controls, 'data-focus': focus, onclick },
    el('span', { class: 'fold-chevron', 'aria-hidden': 'true' }),
    el('span', { text: label }),
    count == null ? null : el('span', { class: 'section-count', text: ` (${count})` }),
  );
}

/** A part of the page that is closed until it is asked for: { key, label, build } (build gives its content). */
function longFold({ key, label, build }) {
  const id = `ll-${++longSeq}`;
  const body = el('div', { class: 'll-fold-body', id });
  const fill = () => {
    const open = longOpen.has(key);
    button.setAttribute('aria-expanded', String(open));
    body.hidden = !open;
    body.replaceChildren(...(open ? [build()].flat().filter(Boolean) : []));
  };
  const button = longFoldButton({
    label,
    open: false,
    controls: id,
    focus: `ll:fold:${key}`,
    onclick: () => {
      if (!longOpen.delete(key)) longOpen.add(key);
      fill();
    },
  });
  fill();
  const root = el('div', { class: 'll ll-fold' }, button, body);
  longKeepFocus(root);
  return root;
}

/** Shows or hides the buttons of these texts: all sizes are read first, so many texts cost one layout. */
function longMeasure(texts) {
  const cut = texts.map((p) => p.classList.contains('open') || p.scrollHeight > p.clientHeight + 1);
  texts.forEach((p, i) => {
    p.nextElementSibling.hidden = !cut[i];
  });
}
/** Measures a text when it comes on the page and each time its width changes (one observer for all of them). */
let longWatch = null;
function longWatchText(p) {
  if (typeof ResizeObserver !== 'function') {
    queueMicrotask(() => longMeasure([p]));
    return;
  }
  longWatch ??= new ResizeObserver((entries) => {
    const texts = entries.map((e) => e.target);
    for (const x of texts) if (!x.isConnected) longWatch.unobserve(x);
    longMeasure(texts.filter((x) => x.isConnected));
  });
  longWatch.observe(p);
}

/**
 * A text of any length: { key, text, tag, lines } (tag: the element, a paragraph by default; lines: 2 or 3). Cut after
 * that many lines, with a "Show more" button when, and only when, something is cut.
 */
function longText({ key, text, tag = 'p', lines = 2 }) {
  const id = `ll-${++longSeq}`;
  const p = el(tag, { class: `ll-text${lines === 3 ? ' three' : ''}`, id, text });
  const button = el('button', {
    type: 'button',
    class: 'll-more',
    'aria-controls': id,
    'data-focus': `ll:text:${key}`,
    hidden: true,
    onclick: () => {
      if (!longOpen.delete(key)) longOpen.add(key);
      state();
    },
  });
  const state = () => {
    const open = longOpen.has(key);
    p.classList.toggle('open', open);
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Show less' : 'Show more';
  };
  state();
  longWatchText(p);
  const root = el('div', { class: 'll ll-long' }, p, button);
  longKeepFocus(root);
  return root;
}

// ---- The list ----

/**
 * A list of any length.
 *   key       its name for the visit (what is open and shown is kept under it)
 *   label     its name for a screen reader
 *   rows      the rows, or groups: [{ key, label, rows, fold, open }] (fold: can be closed; open: false = closed at first)
 *   per       'list' (10 rows over all the groups, the default) or 'group' (10 rows in each)
 *   row(r)    what is in the row (with `table`: the row itself, a tr)
 *   rowKey(r) the row's own name, such as the task id
 *   keep      the row that must be drawn although it is past the end (the default: the one that has the focus)
 *   table     { caption, columns } draws a table with one header for all the groups
 *   level     the heading level of the groups (4)
 *   search    the name of a search field, drawn above 20 rows; text(r) is what it looks in
 *   empty     the words for a list with no rows
 *   first     the rows shown at first (LONG_FIRST)
 */
function longList(o) {
  const atFirst = o.first ?? LONG_FIRST;
  const groups = (o.groups ?? [{ key: 'all', rows: o.rows ?? [] }]).filter((g) => g.rows.length);
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  if (!total) return el('p', { class: 'empty', text: o.empty ?? 'Nothing here.' });
  if (!longLists.has(o.key)) longLists.set(o.key, { shown: new Map(), open: new Map(), query: '' });
  const st = longLists.get(o.key);
  const body = el('div', { class: 'll-body', id: `ll-${++longSeq}` });
  // Kept through "Show more" and the search: a screen reader says only what changes in an element that was there.
  const status = el('p', { class: 'hidden-for-eye', role: 'status' });
  const old = longFocused?.closest('.ll')?.dataset.list === o.key ? longFocused.closest('[data-row]')?.dataset.row : null;
  let keep = o.keep ?? old ?? null;
  /** Per pager (the whole list, or a group): its rows' elements in order. */
  let drawn = new Map();

  const pagerOf = (g) => (o.per === 'group' ? g.key : '*');
  const focusOn = (key) => [...body.querySelectorAll('[data-focus]')].find((x) => x.dataset.focus === key)?.focus();

  /** The groups as they are drawn now: [{ g, id, count, open, rows }], and per pager how many rows it has. */
  const plan = () => {
    const query = st.query.trim().toLowerCase();
    const sizes = new Map();
    const out = [];
    for (const g of groups) {
      const match = query ? g.rows.filter((r) => String(o.text(r)).toLowerCase().includes(query)) : g.rows;
      if (!match.length) continue;
      // A search opens the groups it finds something in, except one the viewer closed (its count still says so).
      const open = !g.fold || (st.open.get(g.key) ?? (query ? true : g.open !== false));
      const pager = pagerOf(g);
      const before = sizes.get(pager) ?? 0;
      if (open) {
        const at = keep == null ? -1 : match.findIndex((r) => o.rowKey(r) === keep);
        if (at >= 0 && before + at >= (st.shown.get(pager) ?? atFirst)) st.shown.set(pager, before + at + 1);
        sizes.set(pager, before + match.length);
      }
      out.push({ g, pager, before, count: match.length, open, match });
    }
    for (const x of out) x.rows = x.open ? x.match.slice(0, Math.max(0, (st.shown.get(x.pager) ?? atFirst) - x.before)) : [];
    return { parts: out, sizes };
  };

  /** "Show 10 more" and "Show all N", or "Show fewer"; null for a list that fits. */
  const pagerFor = (pager, size, name) => {
    if (size <= atFirst) return null;
    const shown = Math.min(size, st.shown.get(pager) ?? atFirst);
    const where = name ? ` in ${name}` : '';
    const button = (what, text, expanded, next) =>
      el(
        'button',
        {
          type: 'button',
          class: 'll-more',
          'aria-controls': body.id,
          'aria-expanded': expanded,
          'data-focus': `ll:${o.key}:${pager}:${what}`,
          onclick: () => {
            if (next == null) st.shown.delete(pager);
            else st.shown.set(pager, next);
            draw();
            const now = Math.min(size, next ?? atFirst);
            status.textContent = `Showing ${now} of ${size}${where}`;
            const first = next == null ? null : drawn.get(pager)?.[shown];
            if (first) longFocusRow(first);
            else focusOn(`ll:${o.key}:${pager}:all`);
          },
        },
        text,
        where ? el('span', { class: 'hidden-for-eye', text: where }) : null,
      );
    return el(
      'div',
      { class: 'll-pager' },
      size - shown > LONG_MORE ? button('more', `Show ${LONG_MORE} more`, null, shown + LONG_MORE) : null,
      shown < size ? button('all', `Show all ${size}`, 'false', Infinity) : button('all', 'Show fewer', 'true', null),
    );
  };

  const foldOf = (x, controls) =>
    longFoldButton({
      label: x.g.label,
      count: x.count,
      open: x.open,
      controls,
      focus: `ll:${o.key}:${x.g.key}:fold`,
      onclick: () => {
        st.open.set(x.g.key, !x.open);
        draw();
        focusOn(`ll:${o.key}:${x.g.key}:fold`);
      },
    });

  const rowOf = (x, r) => {
    const row = o.table ? o.row(r) : el('li', { class: 'll-row' }, o.row(r));
    row.dataset.row = o.rowKey(r);
    if (!drawn.has(x.pager)) drawn.set(x.pager, []);
    drawn.get(x.pager).push(row);
    return row;
  };

  const drawList = (parts, sizes) => [
    ...parts.map((x) => {
      // Past the end of the list: "Show all" brings it.
      if (x.open && !x.rows.length) return null;
      const id = `${body.id}-${++longSeq}`;
      const heading = `h${o.level ?? 4}`;
      return el(
        'section',
        { class: 'll-group' },
        !x.g.label
          ? null
          : x.g.fold
            ? el(heading, { class: 'll-head' }, foldOf(x, id))
            : el(
                'div',
                { class: 'll-head' },
                longText({ key: `${o.key}:${x.g.key}`, text: x.g.label, tag: heading }),
                el('span', { class: 'section-count', text: `(${x.count})` }),
              ),
        el('ul', { class: 'll-rows', id, role: 'list', 'aria-label': x.g.label ?? o.label, hidden: !x.open }, x.rows.map((r) => rowOf(x, r))),
        o.per === 'group' && x.open ? pagerFor(x.pager, sizes.get(x.pager), x.g.label) : null,
      );
    }),
    o.per === 'group' ? null : pagerFor('*', sizes.get('*') ?? 0),
  ];

  const drawTable = (parts, sizes) => {
    const wide = (tag, attr, ...inside) => el('tr', {}, el(tag, { ...attr, colspan: o.table.columns.length }, ...inside));
    return [
      el(
        'div',
        { class: 'll-table' },
        el(
          'table',
          {},
          el('caption', { text: o.table.caption }),
          el('thead', {}, el('tr', {}, o.table.columns.map((c) => el('th', { scope: 'col', text: c })))),
          parts.map((x) => {
            const id = `${body.id}-${++longSeq}`;
            const pager = o.per === 'group' && x.open ? pagerFor(x.pager, sizes.get(x.pager), x.g.label) : null;
            return el(
              'tbody',
              { id },
              x.g.label ? wide('th', { scope: 'rowgroup', class: 'll-table-group' }, x.g.fold ? foldOf(x, id) : `${x.g.label} (${x.count})`) : null,
              x.rows.map((r) => rowOf(x, r)),
              pager ? wide('td', { class: 'll-table-pager' }, pager) : null,
            );
          }),
        ),
      ),
      o.per === 'group' ? null : pagerFor('*', sizes.get('*') ?? 0),
    ];
  };

  const draw = () => {
    drawn = new Map();
    const { parts, sizes } = plan();
    const inside = parts.length ? (o.table ? drawTable : drawList)(parts, sizes) : [el('p', { class: 'empty', text: 'No match.' })];
    body.replaceChildren(...inside.filter(Boolean));
  };
  draw();
  // Only a redraw of the page needs it: after "Show fewer" the list must be able to get short again.
  keep = null;

  // The field stays while it holds a search, or rows could be hidden with nothing to clear.
  const field =
    o.search && (total > LONG_SEARCH_OVER || st.query)
      ? el('input', {
          type: 'search',
          class: 'll-search',
          'aria-label': o.search,
          placeholder: o.search,
          'data-focus': `ll:${o.key}:search`,
          oninput: (e) => {
            st.query = e.target.value;
            draw();
            const found = plan().parts.reduce((n, x) => n + x.count, 0);
            status.textContent = st.query.trim() ? `${found} of ${total} match` : '';
          },
        })
      : null;
  if (field) field.value = st.query;
  const root = el('div', { class: 'll ll-list', 'data-list': o.key, role: 'group', 'aria-label': o.label }, field, body, status);
  longKeepFocus(root);
  return root;
}

// ---- Reasons ----

/**
 * The text without the `ravenseat ...` command the queue put at its end: after a ";", or in the last brackets, where
 * what stands before the command stays. Only once: anything before that is somebody's own words.
 */
function withoutCommand(text) {
  if (!text.endsWith(')')) return text.replace(/;\s*ravenseat\s+[a-z][^;]*$/, '');
  let depth = 0;
  let from = text.length - 1;
  for (; from >= 0; from--) {
    if (text[from] === ')') depth += 1;
    else if (text[from] === '(' && --depth === 0) break;
  }
  if (from < 0) return text;
  const inside = text.slice(from + 1, -1);
  const command = /(^|[:;]\s*|\bwith )ravenseat\s+[a-z]/.exec(inside);
  if (!command) return text;
  const before = /[:;]/.test(command[1]) ? inside.slice(0, command.index).trim() : '';
  const rest = text.slice(0, from).trim();
  // "clear" alone only named the command.
  return before && before !== 'clear' ? `${rest} (${before})` : rest;
}

/**
 * Why a task waits, in words for the board: the queue's own reason (lib/logic: ranking.js parkedText, conflicts.js
 * blockerParts) without the terminal command, "On hold" instead of parked or held, and no "by unknown".
 */
function reasonInWords(reason) {
  const raw = String(reason ?? '').trim();
  // logic/base.js BATCHED_BLOCKER names only the commands, so its meaning is said here.
  if (raw.startsWith('in the batch queue'))
    return 'In the batch queue: it starts packed into one track with other small tasks, or on its own once it is taken out of the batch';
  const text = withoutCommand(raw)
    .replace(/^HELD by /, 'on hold by ')
    .replace(/^parked(?= until | by | since |:|$)/, 'on hold')
    .replace(/^((?:on hold|picked)(?: until (?:(?! by ).)+)?) by (?:unknown|\?)(?=:|$)/, '$1');
  if (!text) return 'No reason given';
  const said = /^on hold(?: until [^:]+(?::\d\d)?[^:]*)?(?: by [^:]+)?$/.test(text) ? `${text}, no reason given` : text;
  return said[0].toUpperCase() + said.slice(1);
}

/** The rows in one group per reason in words (`of(row)` gives the raw reason), the biggest group first. */
function reasonGroups(rows, of) {
  const by = new Map();
  for (const r of rows) {
    const label = reasonInWords(of(r));
    if (!by.has(label)) by.set(label, { key: label, label, rows: [] });
    by.get(label).rows.push(r);
  }
  return [...by.values()].sort((a, b) => b.rows.length - a.rows.length);
}
