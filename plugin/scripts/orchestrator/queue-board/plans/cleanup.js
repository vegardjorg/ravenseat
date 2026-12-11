// =============================================================
// plans/cleanup.js: "Clean up plans" in the Plans room (owner 10.12, PC-2; design in plan-cleanup-design.md).
// Vanilla JS, no build step, no CDN. All text is set with textContent (via h.el), never innerHTML.
//
// The button sits in the Plan entries toolbar and opens a panel under it with one row per plan entry: the computed
// verdict as a chip, one line of evidence and one button. The verdicts come from GET /api/plan-cleanup
// (`ravenseat plan cleanup --json`, lib/planCleanup.js, read only). The buttons:
//   Close        priority drop with the reason prefilled from the verdict (POST /api/plan-bulk, the existing route),
//   Keep         `plan verify` by the owner, which resets the entry's age (POST /api/plan-keep),
//   Add as task  the "Add to queue" form (window.QueuePlanToTask in plans/read.js, PC-3; the verdicts reload after a
//                save), else h.addTask, else the entry is opened,
//   Open entry   for a dead path, an anchor miss or a duplicate: the entry's detail, where it is edited or combined.
// Rows can be selected (a checkbox each) and closed or kept together. Every write is an owner click with a dry preview
// first (dry: true, then the same body with `expect` from the preview, so a register changed meanwhile gives 409 in
// words), and the board's toast offers Undo afterwards (POST /api/plan-undo with the changelog numbers).
//
// `h` is the helpers from plans.js (cleanupHelp): el, cliChip, featureOn, cleanup/setCleanup (the panel's state, kept in
// plans.js so a live redraw keeps it), message, undoToast, refresh, selectEntry and addTask (null until PC-3 gives the
// form). `h.get` and `h.post` replace the board's own fetch in the tests. The GET and the POSTs are here.
// =============================================================
(function () {
  'use strict';
  const KEY = 'queue-board-key'; // same as board.js (sessionStorage)

  /** The verdicts in the order they win (lib/planCleanup.js VERDICTS), so the groups come in the same order. */
  const VERDICTS = Object.freeze([
    'in-queue',
    'built-close',
    'maybe-fixed',
    'dead-path',
    'anchor-miss',
    'duplicate',
    'add-task',
    'stale',
    'ok',
  ]);
  /** The button per row action (lib/planCleanup.js ACTIONS); edit and combine open the entry. */
  const BUTTON = Object.freeze({
    close: 'Close',
    keep: 'Keep',
    'add-task': 'Add as task',
    edit: 'Open entry',
    combine: 'Open entry',
  });
  const REASON_MAX = 300;

  async function fetchJson(filePath, init = {}) {
    const res = await fetch(filePath, {
      ...init,
      headers: { 'X-Queue-Key': sessionStorage.getItem(KEY) ?? '', 'Content-Type': 'application/json' },
    });
    let answer = null;
    try {
      answer = await res.json();
    } catch {
      answer = null;
    }
    if (!res.ok) {
      const e = new Error(answer?.message ?? `HTTP ${res.status}`);
      e.outdated = answer?.outdated === true;
      throw e;
    }
    return answer;
  }
  const get = (h, filePath) => (h.get ? h.get(filePath) : fetchJson(filePath));
  const post = (h, filePath, body) =>
    h.post ? h.post(filePath, body) : fetchJson(filePath, { method: 'POST', body: JSON.stringify(body) });

  // ---- Pure helpers (also on window.QueuePlanCleanup for the tests) ----

  /** The rows in groups by verdict, in VERDICTS order; "no action" only with showAll. */
  function groups(rows, showAll = false) {
    const out = [];
    for (const v of VERDICTS) {
      if (v === 'ok' && !showAll) continue;
      const list = (rows ?? []).filter((x) => x.verdict === v);
      if (list.length) out.push({ verdict: v, label: list[0].label || v, rows: list });
    }
    return out;
  }

  /** The reason Close sends with the drop: the verdict and its evidence for one row, a plain sentence for several. */
  function closeReason(rows) {
    const text =
      rows.length === 1
        ? `Closed at plan cleanup: ${rows[0].label}. ${rows[0].evidence}`
        : `Closed at plan cleanup on the board (${rows.length} entries reviewed together).`;
    return text.replace(/\s+/g, ' ').trim().slice(0, REASON_MAX);
  }

  /** The POST for Close or Keep on these rows (the route and the body without dry and expect). */
  function request(kind, rows) {
    const ids = rows.map((x) => x.id);
    if (kind === 'close')
      return { path: '/api/plan-bulk', body: { action: 'priority', ids, priority: 'drop', reason: closeReason(rows) } };
    return { path: '/api/plan-keep', body: { ids } };
  }

  const value = (x) => {
    if (x == null) return '(none)';
    const t = typeof x === 'string' ? x : JSON.stringify(x);
    return t.length > 80 ? `${t.slice(0, 79)}…` : t;
  };
  /** One line of the preview per change: "PL-X priority: later → drop". */
  function changeLine(c) {
    return `${c?.id ?? ''} ${c?.field ?? ''}: ${value(c?.before)} → ${value(c?.after)}`.trim();
  }

  // ---- Reading and writing ----

  async function load(h) {
    h.setCleanup({ loading: true, error: null });
    let answer;
    try {
      answer = await get(h, '/api/plan-cleanup');
    } catch (e) {
      h.setCleanup({ loading: false, error: `Could not read the cleanup verdicts: ${e.message}` });
      return;
    }
    const rows = Array.isArray(answer?.rows) ? answer.rows : [];
    const known = new Set(rows.map((x) => x.id));
    const selected = new Set([...h.cleanup().selected].filter((id) => known.has(id)));
    h.setCleanup({ loading: false, data: answer, selected });
  }

  /** Opens the panel (or closes it again) and reads the verdicts when it opens. */
  function toggle(h) {
    if (h.cleanup().open) {
      close(h);
      return;
    }
    h.setCleanup({ open: true, preview: null, error: null }, { focus: 'cleanup-heading' });
    load(h);
  }

  function close(h) {
    h.setCleanup({ open: false, preview: null, busy: false, error: null }, { focus: 'cleanup-open' });
  }

  const rowsFor = (h, ids) => (h.cleanup().data?.rows ?? []).filter((x) => ids.includes(x.id));

  /** Close or Keep: the dry preview first; the panel shows it with Confirm. */
  async function preview(h, kind, ids) {
    const rows = rowsFor(h, ids);
    if (!rows.length || h.cleanup().busy) return;
    const { path, body } = request(kind, rows);
    h.setCleanup({ busy: true, error: null });
    let answer;
    try {
      answer = await post(h, path, { ...body, dry: true });
    } catch (e) {
      h.setCleanup({ busy: false, error: `Could not preview: ${e.message}` });
      return;
    }
    h.setCleanup(
      {
        busy: false,
        preview: {
          kind,
          ids: rows.map((x) => x.id),
          path,
          body,
          changed: answer?.changed ?? null,
          changes: Array.isArray(answer?.changes) ? answer.changes : [],
          warnings: Array.isArray(answer?.warnings) ? answer.warnings : [],
          error: Array.isArray(answer?.error) ? answer.error : [],
          can: answer?.can !== false,
        },
      },
      { focus: 'cleanup-confirm' },
    );
  }

  async function confirm(h) {
    const st = h.cleanup();
    const p = st.preview;
    if (!p || !p.can || st.busy) return;
    h.setCleanup({ busy: true, error: null });
    let answer;
    try {
      answer = await post(h, p.path, { ...p.body, expect: p.changed });
    } catch (e) {
      h.setCleanup(
        {
          busy: false,
          preview: { ...p, can: false },
          error: e.outdated ? 'The plan register has changed since the preview. Preview again.' : `Not saved: ${e.message}`,
        },
        { focus: 'cleanup-cancel' },
      );
      return;
    }
    const selected = new Set([...st.selected].filter((id) => !p.ids.includes(id)));
    h.setCleanup({ busy: false, preview: null, selected }, { focus: 'cleanup-heading' });
    const log = Array.isArray(answer?.log) ? answer.log : answer?.log != null ? [answer.log] : [];
    const text = answer?.message ?? (p.kind === 'close' ? 'Closed.' : 'Kept.');
    if (log.length) h.undoToast(text, () => undo(h, log), 'Takes this cleanup change back');
    else h.message(text);
    await load(h);
    await h.refresh();
  }

  async function undo(h, nr) {
    try {
      const a = await post(h, '/api/plan-undo', { nr });
      h.message(a?.message ?? 'Undone.');
    } catch (e) {
      h.message(`Could not undo: ${e.message}`, true);
    }
    await load(h);
    await h.refresh();
  }

  function act(h, row) {
    if (row.action === 'close' || row.action === 'keep') preview(h, row.action, [row.id]);
    else if (row.action === 'add-task') {
      // PC-3: the form in plans/read.js, which reloads the verdicts after a save (the row becomes "in queue").
      const T = window.QueuePlanToTask;
      if (typeof T?.open === 'function') T.open(row.id, { done: () => load(h) });
      else if (h.addTask) h.addTask(row.id);
      else {
        h.message(`The Add to queue form is not loaded yet: ${row.id} is opened, so a task can be added for it.`);
        h.selectEntry(row.id);
      }
    } else if (row.action === 'edit' || row.action === 'combine') h.selectEntry(row.id);
  }

  function select(h, id, on) {
    const selected = new Set(h.cleanup().selected);
    if (on) selected.add(id);
    else selected.delete(id);
    h.setCleanup({ selected }, { focus: `cleanup-pick:${id}` });
  }

  // ---- Drawing ----

  /** The toolbar button, or null with the Plans room off. */
  function button(h) {
    if (!h.featureOn()) return null;
    const st = h.cleanup();
    return h.el('button', {
      type: 'button',
      class: 'button button-outline plans-cleanup-open',
      text: 'Clean up plans',
      title: 'One computed verdict per plan entry: close what is built, keep what is still wanted, add tasks',
      'aria-expanded': st.open ? 'true' : 'false',
      'aria-controls': 'plans-cleanup',
      'data-focus': 'cleanup-open',
      onclick: () => toggle(h),
    });
  }

  function previewEl(h, p) {
    const el = h.el;
    const what = p.kind === 'close' ? 'Close (priority drop)' : 'Keep (verified today)';
    const ids = p.ids.length > 3 ? `${p.ids.slice(0, 3).join(', ')} and ${p.ids.length - 3} more` : p.ids.join(', ');
    return el(
      'div',
      { class: 'plans-cleanup-preview', role: 'region', 'aria-labelledby': 'plans-cleanup-preview-heading' },
      el('h3', { id: 'plans-cleanup-preview-heading', text: `Preview: ${what} for ${ids}` }),
      p.kind === 'close' ? el('p', { class: 'plans-cleanup-hint', text: `Reason: ${p.body.reason}` }) : null,
      p.changes.length
        ? el('ul', { class: 'plans-cleanup-changes' }, p.changes.slice(0, 40).map((c) => el('li', { text: changeLine(c) })))
        : el('p', { class: 'plans-cleanup-hint', text: 'No change in the register.' }),
      p.changes.length > 40 ? el('p', { class: 'plans-cleanup-hint', text: `and ${p.changes.length - 40} more changes` }) : null,
      ...p.warnings.map((w) => el('p', { class: 'plans-cleanup-warning', text: `Warning: ${w}` })),
      ...p.error.map((w) => el('p', { class: 'plans-cleanup-error', role: 'alert', text: w })),
      el(
        'div',
        { class: 'plans-cleanup-actions' },
        el('button', {
          type: 'button',
          class: 'button button-filled',
          text: h.cleanup().busy ? 'Saving …' : 'Confirm',
          disabled: !p.can || h.cleanup().busy,
          'data-focus': 'cleanup-confirm',
          onclick: () => confirm(h),
        }),
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: 'Cancel',
          'data-focus': 'cleanup-cancel',
          onclick: () => h.setCleanup({ preview: null, error: null }, { focus: 'cleanup-heading' }),
        }),
      ),
    );
  }

  function rowEl(h, row) {
    const el = h.el;
    const st = h.cleanup();
    const picked = st.selected.has(row.id);
    const label = BUTTON[row.action];
    return el(
      'li',
      { class: `plans-cleanup-row${picked ? ' picked' : ''}`, 'data-cleanup': row.id },
      el('input', {
        type: 'checkbox',
        class: 'plans-cleanup-pick',
        checked: picked,
        'aria-label': `Select ${row.id}`,
        'data-focus': `cleanup-pick:${row.id}`,
        onchange: (e) => select(h, row.id, e.target.checked),
      }),
      el('span', { class: `plans-cleanup-chip verdict-${row.verdict}`, text: row.label || row.verdict }),
      el(
        'div',
        { class: 'plans-cleanup-text' },
        el('button', {
          type: 'button',
          class: 'link-button plans-cleanup-title',
          text: row.title ? `${row.id} ${row.title}` : row.id,
          title: `Open ${row.id}`,
          onclick: () => h.selectEntry(row.id),
        }),
        el('p', { class: 'plans-cleanup-evidence', text: row.evidence }),
      ),
      label
        ? el('button', {
            type: 'button',
            class: 'button button-outline plans-cleanup-act',
            text: label,
            'aria-label': `${label} ${row.id}`,
            'data-focus': `cleanup-act:${row.id}`,
            disabled: st.busy || !!st.preview,
            onclick: () => act(h, row),
          })
        : null,
    );
  }

  /** The panel under the toolbar while it is open; null otherwise. */
  function panel(h) {
    if (!h.featureOn()) return null;
    const st = h.cleanup();
    if (!st.open) return null;
    const el = h.el;
    const d = st.data;
    const rows = Array.isArray(d?.rows) ? d.rows : [];
    const okCount = rows.filter((x) => x.verdict === 'ok').length;
    const open = rows.length - okCount;
    const picked = rows.filter((x) => st.selected.has(x.id)).map((x) => x.id);
    const body = [];
    if (st.loading && !d) body.push(el('p', { class: 'plans-cleanup-hint', text: 'Reading the verdicts …' }));
    else if (d) {
      body.push(
        el('p', {
          class: 'plans-cleanup-summary',
          role: 'status',
          text:
            `${rows.length} entries, ${open} with a verdict` +
            (d.dropped ? `, ${d.dropped} dropped not listed` : '') +
            (st.loading ? ' (updating …)' : '.'),
        }),
      );
      if (picked.length)
        body.push(
          el(
            'div',
            { class: 'plans-cleanup-actions plans-cleanup-bar', role: 'group', 'aria-label': 'The selected entries' },
            el('span', { text: `${picked.length} selected` }),
            el('button', {
              type: 'button',
              class: 'button button-outline',
              text: 'Close selected',
              disabled: st.busy || !!st.preview,
              onclick: () => preview(h, 'close', picked),
            }),
            el('button', {
              type: 'button',
              class: 'button button-outline',
              text: 'Keep selected',
              disabled: st.busy || !!st.preview,
              onclick: () => preview(h, 'keep', picked),
            }),
            el('button', {
              type: 'button',
              class: 'link-button',
              text: 'Clear selection',
              onclick: () => h.setCleanup({ selected: new Set() }, { focus: 'cleanup-heading' }),
            }),
          ),
        );
      if (st.preview) body.push(previewEl(h, st.preview));
      const gs = groups(rows, st.showAll);
      if (!gs.length) body.push(el('p', { class: 'plans-cleanup-hint', text: 'Nothing to clean up: no entry has a verdict.' }));
      for (const g of gs)
        body.push(
          el(
            'section',
            { class: 'plans-cleanup-group', 'aria-label': `${g.label} (${g.rows.length})` },
            el('h3', { class: 'plans-cleanup-group-heading', text: `${g.label} (${g.rows.length})` }),
            el('ul', { class: 'plans-cleanup-list' }, g.rows.map((r) => rowEl(h, r))),
          ),
        );
      if (okCount)
        body.push(
          el('button', {
            type: 'button',
            class: 'link-button',
            text: st.showAll ? `Hide the ${okCount} with no action` : `Show the ${okCount} with no action`,
            'data-focus': 'cleanup-show-all',
            onclick: () => h.setCleanup({ showAll: !st.showAll }, { focus: 'cleanup-show-all' }),
          }),
        );
    }
    return el(
      'section',
      {
        class: 'plans-cleanup',
        id: 'plans-cleanup',
        'aria-labelledby': 'plans-cleanup-heading',
        onkeydown: (e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          if (h.cleanup().preview) h.setCleanup({ preview: null, error: null }, { focus: 'cleanup-heading' });
          else close(h);
        },
      },
      el(
        'div',
        { class: 'plans-cleanup-head' },
        el('h2', {
          class: 'plans-cleanup-heading',
          id: 'plans-cleanup-heading',
          tabindex: '-1',
          'data-focus': 'cleanup-heading',
          text: 'Clean up plans',
        }),
        el('button', {
          type: 'button',
          class: 'link-button',
          text: 'Done',
          'aria-label': 'Close the cleanup panel',
          onclick: () => close(h),
        }),
      ),
      el('p', {
        class: 'plans-cleanup-hint',
        text: 'Computed from the linked tasks, commit subjects, the files a finding names, the sources and the age. Nothing changes until you confirm a preview, and Undo takes it back.',
      }),
      st.error ? el('p', { class: 'plans-cleanup-error', role: 'alert', text: st.error }) : null,
      st.error && !d
        ? el('button', { type: 'button', class: 'button button-outline', text: 'Try again', onclick: () => load(h) })
        : null,
      ...body,
    );
  }

  window.QueuePlanCleanup = { VERDICTS, button, panel, toggle, load, preview, confirm, groups, closeReason, request, changeLine };
})();
