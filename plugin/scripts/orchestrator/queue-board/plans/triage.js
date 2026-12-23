// =============================================================
// plans/triage.js: confirming Claude's proposals in the Plans Inbox (P7 of plans/plans-tab-ux-review-2026-11-19.md,
// section 7.3). Vanilla JS, no build step, no CDN. All text is set with textContent (via h.el), never innerHTML.
//
// Claude sorts the Inbox with `/plans inbox` and writes a PROPOSAL per item (`ravenseat plan propose`, lib/planProposal.js);
// nothing is applied by itself. This file draws, on every Inbox row (the Roadmap card and the plan page):
//   - with a proposal: "Claude suggests: App · Now (important) · Investigated · size M", the reason, the new summary,
//     the plan it looks like and the suggested outline (folded), then Accept (1), Edit (2), Decline (3) and, when a
//     duplicate was found, Merge into PL-X (4), Linear-triage style;
//   - without one: how to get one, then Edit (2) and Drop (3) (the owner can always sort by hand).
// Accept and Merge save at once; Edit opens a small form with the proposal's values ("Edit then accept"); Decline opens a
// reason with Drop it, and Merge into any other plan. Every save is POST /api/plan-proposal (the server's write guard:
// origin, JSON only, the key, the size cap, one write at a time, and --expect-changed with the version the owner looked
// at, so a register changed meanwhile gives 409 in words), and the toast offers Undo (POST /api/plan-undo).
//
// `h` is the helpers from plans.js (triageHelp): el, featureOn (features.plans), data (the /api/plans payload),
// triage/setTriage (the form state, kept in plans.js so a live redraw keeps what is typed), message, undoToast and
// refresh. The writing lives here, as in capture.js and work.js: plans.js itself only reads.
// =============================================================
(function () {
  'use strict';
  const V = window.QueuePlanView;
  const LIMIT = V.PROPOSAL;
  const KEY = 'queue-board-key'; // same as board.js (sessionStorage)

  /** POST with the board key, as capture.js does (an error answer becomes an Error with the server's message). */
  async function postJson(filePath, body) {
    const res = await fetch(filePath, {
      method: 'POST',
      headers: { 'X-Queue-Key': sessionStorage.getItem(KEY) ?? '', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    let answer = null;
    try {
      answer = await res.json();
    } catch {
      answer = null;
    }
    if (!res.ok) throw new Error(answer?.message ?? `HTTP ${res.status}`);
    return answer;
  }
  const post = (h, filePath, body) => (h.post ? h.post(filePath, body) : postJson(filePath, body));

  const st = (h) => h.triage();
  const shown = (h, p) => Boolean(p?.inbox) && h.featureOn();
  const safeId = (id) => String(id).replace(/[^A-Za-z0-9-]/g, '-');

  // ---- Saving ----

  const isBusy = (h) => Boolean(st(h).busy || h.inbox?.()?.bulkBusy);

  /** One save: the row is busy, an answer with a changelog number gets Undo, a refusal is said on the row. */
  async function save(h, p, body) {
    if (isBusy(h)) return;
    const d = h.data();
    const focus = focusAfter(h, [p.id]);
    h.setTriage({ busy: p.id, error: null });
    let answer;
    try {
      answer = await post(h, '/api/plan-proposal', { ...body, id: p.id, expect: d?.changed ?? null });
    } catch (e) {
      h.setTriage({ busy: null, error: { id: p.id, text: `Not saved: ${e.message}` } }, { focus: `triage:${p.id}:first` });
      return;
    }
    const ist = h.inbox?.();
    if (ist?.selected?.has(p.id)) {
      const nextSel = new Set(ist.selected);
      nextSel.delete(p.id);
      h.setInbox?.({ selected: nextSel }, { redraw: false });
    }
    h.setTriage({ busy: null, edit: null, decline: null, error: null }, { focus });
    const text = answer?.message ?? 'Saved.';
    if (answer?.log != null) h.undoToast(text, () => undo(h, answer.log), 'Puts the plan back in the inbox as it was');
    else h.message(text);
    await h.refresh();
  }

  async function undo(h, nr) {
    try {
      const a = await post(h, '/api/plan-undo', { nr: [nr] });
      h.message(a?.message ?? 'Undone.');
    } catch (e) {
      h.message(`Could not undo: ${e.message}`, true);
    }
    await h.refresh();
  }

  const accept = (h, p, edits = {}) => save(h, p, { action: 'accept', edits });
  const merge = (h, p, to) => save(h, p, { action: 'merge', to });
  const decline = (h, p, reason) => save(h, p, { action: 'decline', reason: String(reason ?? '').trim() });

  // ---- Edit then accept ----

  /** The form's starting values: the proposal's fields over the plan as it is. */
  function startFields(p) {
    const f = p.proposal?.fields ?? {};
    const pick = (k, now) => (f[k] !== undefined ? f[k] : now);
    return {
      project: pick('project', p.project ?? ''),
      priority: pick('priority', LIMIT.PRIORITIES.includes(p.priority) ? p.priority : 'later'),
      now_category: [...(pick('now_category', p.now_category) ?? [])],
      priority_reason: pick('priority_reason', p.priority_reason) ?? '',
      maturity: pick('maturity', LIMIT.MATURITIES.includes(p.maturity_plan) ? p.maturity_plan : 'idea'),
      size: pick('size', p.size) ?? '',
      summary: pick('summary', p.summary) ?? '',
    };
  }

  function openEdit(h, p) {
    h.setTriage({ edit: { id: p.id, fields: startFields(p) }, decline: null, error: null }, { focus: `triage:${p.id}:project` });
  }
  function openDecline(h, p) {
    const to = otherPlans(h, p)[0]?.id ?? '';
    h.setTriage({ decline: { id: p.id, reason: '', to }, edit: null, error: null }, { focus: `triage:${p.id}:reason` });
  }
  const close = (h, p, what) => h.setTriage({ [what]: null }, { focus: `triage:${p.id}:first` });

  /** The owner's edits from the form: every field as shown; an empty one is null (keep the plan's value). */
  function edits(fields) {
    const text = (v) => (String(v ?? '').trim() ? String(v).trim() : null);
    return {
      project: text(fields.project),
      priority: text(fields.priority),
      now_category: fields.priority === 'now' ? [...fields.now_category] : null,
      priority_reason: text(fields.priority_reason),
      maturity: text(fields.maturity),
      size: text(fields.size),
      summary: text(fields.summary),
    };
  }

  /** A labelled select (id from the row, so labels and focus are unique per plan). */
  function select(h, p, name, label, options, value, onchange) {
    const id = `triage-${safeId(p.id)}-${name}`;
    // label and select in one cell, so the grid never puts a label beside another field's select
    return [
      h.el(
        'div',
        { class: 'plans-triage-field' },
        h.el('label', { class: 'plans-triage-label', for: id, text: label }),
        h.el(
          'select',
          { id, name, class: 'plans-triage-input', 'data-focus': `triage:${p.id}:${name}`, onchange: (e) => onchange(e.target.value) },
          options.map(([v, t]) => h.el('option', { value: v, text: t, selected: v === value ? true : null })),
        ),
      ),
    ];
  }

  function editForm(h, p) {
    const s = st(h).edit;
    const f = s.fields;
    const set = (change, redraw = false) =>
      h.setTriage({ edit: { ...s, fields: { ...f, ...change } } }, { redraw, focus: redraw ? `triage:${p.id}:priority` : null });
    const d = h.data() ?? {};
    const projects = Object.entries(d.projects ?? {})
      .map(([pid, x]) => [pid, x?.title ?? pid])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])));
    const reasonId = `triage-${safeId(p.id)}-reason-text`;
    const summaryId = `triage-${safeId(p.id)}-summary`;
    const form = h.el(
      'form',
      {
        class: 'plans-triage-form',
        'aria-label': `Edit then accept: ${p.title || p.id}`,
        novalidate: true,
        onsubmit: (e) => {
          e.preventDefault();
          accept(h, p, edits(st(h).edit?.fields ?? f));
        },
        onkeydown: (e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          close(h, p, 'edit');
        },
      },
      h.el(
        'div',
        { class: 'plans-triage-grid' },
        ...select(h, p, 'project', 'Project', projects, f.project, (v) => set({ project: v })),
        ...select(
          h,
          p,
          'priority',
          'Priority',
          LIMIT.PRIORITIES.map((k) => [k, V.PRIORITY[k]?.text ?? k]),
          f.priority,
          (v) => set({ priority: v }, true),
        ),
        ...select(h, p, 'maturity', 'Maturity', LIMIT.MATURITIES.map((k) => [k, V.MATURITY[k] ?? k]), f.maturity, (v) =>
          set({ maturity: v }),
        ),
        ...select(h, p, 'size', 'Size', [['', 'No size'], ...LIMIT.SIZES.map((k) => [k, k])], f.size, (v) => set({ size: v })),
      ),
      f.priority === 'now'
        ? h.el(
            'fieldset',
            { class: 'plans-triage-categories' },
            h.el('legend', { text: 'Why now' }),
            // UXD-6: "before prod" only with plans.launch on
            LIMIT.CATEGORIES.filter(
              (k) => k !== 'for-prod' || window.QueueFeatures?.on?.('plans.launch') !== false,
            ).map((k) => {
              const id = `triage-${safeId(p.id)}-cat-${k}`;
              return h.el(
                'span',
                { class: 'plans-triage-check' },
                h.el('input', {
                  type: 'checkbox',
                  id,
                  name: 'now_category',
                  value: k,
                  checked: f.now_category.includes(k) ? true : null,
                  onchange: (e) =>
                    set({
                      now_category: e.target.checked
                        ? [...new Set([...f.now_category, k])]
                        : f.now_category.filter((x) => x !== k),
                    }),
                }),
                h.el('label', { for: id, text: V.CATEGORY?.[k] ?? k }),
              );
            }),
          )
        : null,
      h.el('label', { class: 'plans-triage-label', for: reasonId, text: 'Why this priority (one sentence)' }),
      h.el('input', {
        type: 'text',
        id: reasonId,
        name: 'priority_reason',
        class: 'plans-triage-input',
        'data-focus': `triage:${p.id}:priority_reason`,
        maxlength: String(LIMIT.REASON_MAX),
        autocomplete: 'off',
        value: f.priority_reason,
        oninput: (e) => set({ priority_reason: e.target.value }),
      }),
      h.el('label', { class: 'plans-triage-label', for: summaryId, text: 'Summary (one sentence; your own text is kept)' }),
      h.el('textarea', {
        id: summaryId,
        name: 'summary',
        class: 'plans-triage-input',
        'data-focus': `triage:${p.id}:summary`,
        rows: '2',
        maxlength: String(LIMIT.SUMMARY_MAX),
        oninput: (e) => set({ summary: e.target.value }),
      }),
      h.el(
        'div',
        { class: 'plans-triage-form-actions' },
        h.el('button', {
          type: 'submit',
          class: 'button button-filled',
          text: st(h).busy === p.id ? 'Saving …' : 'Accept',
          disabled: isBusy(h) ? true : null,
        }),
        h.el('button', { type: 'button', class: 'button button-outline', text: 'Cancel', onclick: () => close(h, p, 'edit') }),
      ),
    );
    // a textarea's text is its value, not an attribute
    const t = form.querySelector('textarea');
    if (t) t.value = f.summary;
    return form;
  }

  // ---- Decline and Merge ----

  /** The plans this one can be merged into: the duplicates Claude found first, then the rest by title (not dropped). */
  function otherPlans(h, p) {
    const all = (h.data()?.entries ?? []).filter((q) => q.id !== p.id && q.priority !== 'drop');
    const first = (p.proposal?.merge ?? []).map((id) => all.find((q) => q.id === id)).filter(Boolean);
    const rest = all
      .filter((q) => !first.includes(q))
      .sort((a, b) => String(a.title ?? a.id).localeCompare(String(b.title ?? b.id)));
    return [...first, ...rest];
  }

  function declinePanel(h, p) {
    const s = st(h).decline;
    const reasonId = `triage-${safeId(p.id)}-decline-reason`;
    const toId = `triage-${safeId(p.id)}-merge-to`;
    const others = otherPlans(h, p);
    const busy = isBusy(h) ? true : null;
    return h.el(
      'div',
      {
        class: 'plans-triage-decline',
        role: 'group',
        'aria-label': `Decline: ${p.title || p.id}`,
        onkeydown: (e) => {
          if (e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          close(h, p, 'decline');
        },
      },
      h.el('label', { class: 'plans-triage-label', for: reasonId, text: 'Why drop it (optional, one sentence)' }),
      h.el('input', {
        type: 'text',
        id: reasonId,
        name: 'reason',
        class: 'plans-triage-input',
        maxlength: String(LIMIT.REASON_MAX),
        autocomplete: 'off',
        value: s.reason ?? '',
        'data-focus': `triage:${p.id}:reason`,
        oninput: (e) => h.setTriage({ decline: { ...s, reason: e.target.value } }, { redraw: false }),
      }),
      h.el(
        'div',
        { class: 'plans-triage-form-actions' },
        h.el('button', {
          type: 'button',
          class: 'button button-outline',
          text: 'Drop it',
          disabled: busy,
          onclick: () => decline(h, p, st(h).decline?.reason ?? s.reason),
        }),
      ),
      others.length
        ? h.el(
            'div',
            { class: 'plans-triage-merge-row' },
            h.el('label', { class: 'plans-triage-label', for: toId, text: 'Or merge it into an existing plan' }),
            h.el(
              'select',
              {
                id: toId,
                name: 'merge-to',
                class: 'plans-triage-input',
                onchange: (e) => h.setTriage({ decline: { ...s, to: e.target.value } }, { redraw: false }),
              },
              others.map((q) =>
                h.el('option', { value: q.id, text: `${q.id}, ${q.title ?? q.id}`, selected: q.id === s.to ? true : null }),
              ),
            ),
            h.el('button', {
              type: 'button',
              class: 'button button-outline',
              text: 'Merge',
              disabled: busy,
              onclick: () => merge(h, p, st(h).decline?.to || s.to || others[0].id),
            }),
          )
        : null,
      h.el('button', { type: 'button', class: 'link-button', text: 'Cancel', onclick: () => close(h, p, 'decline') }),
    );
  }

  // ---- The row ----

  /** One action button with its key, visible as a small hint and announced through aria-keyshortcuts. */
  // P9: `target` is the end of the label that the narrow Roadmap columns may hide ("Merge" + " into PL-X"), so the
  // four buttons fit in a row there. The button's name stays whole (aria-label), and the plan is named just above it.
  function action(h, p, name, text, key, onclick, first, target = '') {
    return h.el(
      'button',
      {
        type: 'button',
        class: `button ${name === 'accept' ? 'button-filled' : 'button-outline'} plans-triage-button`,
        'data-action': name,
        'data-focus': first ? `triage:${p.id}:first` : `triage:${p.id}:${name}`,
        'aria-keyshortcuts': key,
        'aria-label': target ? `${text}${target}` : null,
        title: `${text}${target} (key ${key})`,
        disabled: isBusy(h) ? true : null,
        onclick,
      },
      text,
      target ? h.el('span', { class: 'plans-triage-target', text: target }) : null,
      h.el('span', { class: 'plans-triage-key', 'aria-hidden': 'true', text: key }),
    );
  }

  /**
   * The proposal block for an Inbox row, or null (not in the Inbox, or features.plans off). The words come first
   * ("Claude suggests ..."), so a screen reader hears them before the buttons; the group is labelled by them.
   */
  function block(h, p) {
    if (!shown(h, p)) return null;
    const t = V.proposalText(p, h.data() ?? {});
    const saysId = `triage-${safeId(p.id)}-says`;
    const s = st(h);
    const kids = [];
    if (t) {
      kids.push(h.el('p', { class: 'plans-triage-says', id: saysId, text: t.text }));
      if (t.because) kids.push(h.el('p', { class: 'plans-triage-because', text: `Because: ${t.because}` }));
      if (t.summary) kids.push(h.el('p', { class: 'plans-triage-summary', text: `New summary: ${t.summary}` }));
      if (t.sources.length) kids.push(h.el('p', { class: 'plans-triage-sources', text: `Plan document: ${t.sources.join(', ')}` }));
      for (const m of t.merge.slice(0, 1))
        kids.push(h.el('p', { class: 'plans-triage-merge', text: `Looks like ${m.id}${m.title ? `, ${m.title}` : ''}` }));
      if (t.outline)
        kids.push(
          h.el(
            'details',
            { class: 'plans-triage-outline' },
            h.el('summary', { text: 'Suggested outline' }),
            h.el('p', { class: 'plans-triage-outline-text', text: t.outline }),
          ),
        );
    }
    const dup = t?.merge?.[0] ?? null;
    kids.push(
      h.el(
        'div',
        { class: 'plans-triage-actions' },
        t ? action(h, p, 'accept', 'Accept', '1', () => accept(h, p), true) : null,
        action(h, p, 'edit', 'Edit', '2', () => openEdit(h, p), !t),
        action(h, p, 'decline', t ? 'Decline' : 'Drop', '3', () => openDecline(h, p)),
        dup ? action(h, p, 'merge', 'Merge', '4', () => merge(h, p, dup.id), false, ` into ${dup.id}`) : null,
      ),
    );
    if (s.edit?.id === p.id) kids.push(editForm(h, p));
    if (s.decline?.id === p.id) kids.push(declinePanel(h, p));
    if (s.error?.id === p.id) kids.push(h.el('p', { class: 'plans-triage-error', role: 'alert', text: s.error.text }));
    return h.el(
      'div',
      {
        class: `plans-triage${t ? '' : ' no-proposal'}`,
        role: 'group',
        ...(t ? { 'aria-labelledby': saysId } : { 'aria-label': `Inbox actions for ${p.id}` }),
        'data-triage': p.id,
      },
      ...kids,
    );
  }

  /**
   * The keys on a row with focus (work.js sends 1 to 4 here on the Roadmap and the plan page): 1 Accept, 2 Edit,
   * 3 Decline (Drop without a proposal), 4 Merge into the duplicate. true when the key did something.
   */
  function key(h, p, k) {
    if (!shown(h, p) || isBusy(h)) return false;
    const has = Boolean(V.proposalText(p, h.data() ?? {}));
    if (k === '1' && has) {
      accept(h, p);
      return true;
    }
    if (k === '2') {
      openEdit(h, p);
      return true;
    }
    if (k === '3') {
      openDecline(h, p);
      return true;
    }
    const dup = has ? p.proposal?.merge?.[0] : null;
    if (k === '4' && dup) {
      merge(h, p, dup);
      return true;
    }
    return false;
  }

  // ---- Dedicated full-width Inbox triage surface (PLANS-INBOX-UX-1) -----------------------------------------------

  const INBOX_PAGE = 50;

  function ageLabel(p) {
    const raw = p?.inbox?.at || p?.finding?.reported || p?.created;
    const ms = raw ? Date.parse(raw) : NaN;
    if (!Number.isFinite(ms)) return '—';
    const days = Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
    return days === 0 ? 'today' : `${days}d`;
  }

  /**
   * Whose item it is: 'yours' (captured by the owner), 'track' (a finding a track reported) or 'other' (anything else
   * that wrote it, today `issue import` from cli/issues.mjs).
   */
  function originOf(p) {
    const by = p?.inbox?.by ?? 'owner';
    return by === 'owner' ? 'yours' : by === 'track' ? 'track' : 'other';
  }
  const ORIGIN_TEXT = { yours: () => 'Yours', track: () => 'Track finding', other: (by) => by.charAt(0).toUpperCase() + by.slice(1) };
  const hasProp = (p) =>
    Boolean(p?.proposal && typeof p.proposal === 'object' && p.proposal.fields && typeof p.proposal.fields === 'object');

  /** What the Inbox lists for its filters: all its items, how many per project, the project in use and the matches. */
  function inboxView(d, { query = '', origin = 'all', project = '' } = {}) {
    const all = (d?.entries ?? []).filter((p) => V.horizonFor(p) === 'inbox');
    const projCounts = new Map();
    for (const p of all) {
      const k = p.project || 'none';
      projCounts.set(k, (projCounts.get(k) ?? 0) + 1);
    }
    const activeProject = project && projCounts.has(project) ? project : '';
    const q = String(query ?? '').trim().toLowerCase();
    const filtered = all.filter((p) => {
      if (origin === 'proposal' && !hasProp(p)) return false;
      if (['yours', 'track', 'other'].includes(origin) && originOf(p) !== origin) return false;
      if (activeProject && (p.project || 'none') !== activeProject) return false;
      if (q) {
        const hay = `${p.id ?? ''} ${p.title ?? ''} ${p.summary ?? ''} ${p.project ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return { all, projCounts, activeProject, filtered };
  }

  /**
   * The rows the Inbox draws, in the order on the page: `shown` (up to the limit), `open` (all that Show all would
   * bring) and, grouped by project, the `groups` with their own shown rows. A closed group has none, so whatever counts
   * `shown` (the bulk Drop, the focus) never reaches a row that cannot be seen. Items without a project come last.
   */
  function listed(filtered, ist) {
    const limit = ist.limit || INBOX_PAGE;
    if (!ist.byProject) return { groups: null, open: filtered, shown: filtered.slice(0, limit) };
    const by = new Map();
    for (const p of filtered) {
      const key = p.project || 'none';
      if (!by.has(key)) by.set(key, { key, rows: [], open: !ist.closed?.has(key) });
      by.get(key).rows.push(p);
    }
    const groups = [...by.values()].sort(
      (a, b) => (a.key === 'none') - (b.key === 'none') || b.rows.length - a.rows.length || a.key.localeCompare(b.key),
    );
    let left = limit;
    for (const g of groups) {
      g.shown = g.open ? g.rows.slice(0, left) : [];
      left -= g.shown.length;
    }
    return {
      // an open group past the limit waits for "Show more", as in board/longlist.js
      groups: groups.filter((g) => !g.open || g.shown.length),
      open: groups.flatMap((g) => (g.open ? g.rows : [])),
      shown: groups.flatMap((g) => g.shown),
    };
  }
  const projectText = (key) => (key === 'none' ? 'Without project' : key);

  /** Where focus goes when `ids` leave the Inbox: the next row's title, else the one before, else the list's heading. */
  function focusAfter(h, ids) {
    const ist = h.inbox?.() ?? {};
    const rows = listed(inboxView(h.data(), ist).filtered, ist).shown.map((p) => p.id);
    const first = rows.findIndex((id) => ids.includes(id));
    const stays = (id) => !ids.includes(id);
    const next = rows.slice(first + 1).find(stays) ?? rows.slice(0, Math.max(first, 0)).reverse().find(stays);
    return next ? `roadmap:${next}` : 'inbox-heading';
  }

  async function bulkDrop(h, d, ids, activeProject) {
    const ist = h.inbox?.();
    if (!ist || isBusy(h) || !ids.length) return;
    const focus = focusAfter(h, ids);
    h.setInbox({ bulkBusy: true, bulkError: null });
    let answer;
    try {
      answer = await post(h, '/api/plan-bulk', {
        action: 'priority',
        ids,
        priority: 'drop',
        reason: 'Dropped from Plans Inbox',
        from: 'inbox',
        dry: false,
        expect: h.data()?.changed ?? d?.changed ?? null,
      });
    } catch (e) {
      h.setInbox({ bulkBusy: false, bulkError: `Not dropped: ${e.message}` });
      await h.refresh?.();
      return;
    }
    h.setInbox(
      {
        bulkBusy: false,
        bulkError: null,
        selected: new Set(),
        ...(activeProject !== undefined ? { project: activeProject } : {}),
      },
      { focus },
    );
    const text = answer?.message ?? `Dropped ${ids.length} item(s).`;
    const logs = Array.isArray(answer?.log) ? answer.log : answer?.log != null ? [answer.log] : [];
    if (logs.length) {
      h.undoToast(
        text,
        async () => {
          try {
            const a = await post(h, '/api/plan-undo', { nr: logs });
            h.message(a?.message ?? 'Undone.');
          } catch (e) {
            h.message(`Could not undo: ${e.message}`, true);
          }
          await h.refresh();
        },
        'Puts the dropped items back in the inbox',
      );
    } else h.message(text);
    await h.refresh();
  }

  /**
   * The Inbox: a one-line banner, origin/project/search filters, Group by project, bulk Drop with Undo, and pages of rows
   * with the whole title and summary (board/longlist.js longText) that open the Edit/Decline panel inline.
   */
  function surface(h, d) {
    const el = h.el;
    const ist = h.inbox?.() ?? { query: '', origin: 'all', project: '', selected: new Set(), limit: INBOX_PAGE, bulkBusy: false, bulkError: null };
    const { all, projCounts, activeProject, filtered } = inboxView(d, ist);
    const countOf = (origin) => all.filter((p) => originOf(p) === origin).length;
    const yoursCount = countOf('yours');
    const trackCount = countOf('track');
    const otherCount = countOf('other');
    const propCount = all.filter(hasProp).length;
    const projects = [...projCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    // Scope selection strictly to currently rendered rows so hidden/off-page items are never silently dropped
    // and vanished/external IDs can never exhaust the 100-item selection cap.
    const cap = V.BULK_MAX ?? 100;
    const { groups, open, shown: shownList } = listed(filtered, ist);
    const shownIds = new Set(shownList.map((p) => p.id));
    const selected = [...(ist.selected ?? [])].filter((id) => shownIds.has(id));
    const selectedSet = new Set(selected);
    const remaining = open.length - shownList.length;
    const s = st(h);
    const busy = isBusy(h);
    const canWrite = h.featureOn();

    const originBtn = (id, label, n) =>
      el('button', {
        type: 'button',
        class: `toggles-button${ist.origin === id ? ' active' : ''}`,
        'aria-pressed': ist.origin === id ? 'true' : 'false',
        'data-focus': `inbox-origin:${id}`,
        text: `${label} (${n})`,
        onclick: () =>
          h.setInbox(
            { origin: id, limit: INBOX_PAGE, selected: new Set(), project: activeProject, bulkError: null },
            { focus: `inbox-origin:${id}` },
          ),
      });

    const banner = el(
      'div',
      { class: 'plans-inbox-banner' },
      el(
        'div',
        { class: 'plans-inbox-banner-text' },
        // tabindex -1: focus lands here when the last row leaves the list (focusAfter).
        // The counts per origin are on the filter buttons right under it.
        el('strong', { tabindex: '-1', 'data-focus': 'inbox-heading', text: `${all.length} unsorted item${all.length === 1 ? '' : 's'}` }),
        el('span', { text: '. For suggestions, run /plans inbox in Claude Code.' }),
      ),
      el(
        'div',
        { class: 'plans-inbox-banner-actions' },
        canWrite && h.openCleanup
          ? el('button', {
              type: 'button',
              class: 'button button-outline',
              text: 'Clean up plans',
              onclick: () => h.openCleanup(),
            })
          : null,
        h.newPlanButton?.() ?? null,
      ),
    );

    const controls = el(
      'div',
      { class: 'plans-inbox-controls' },
      el('input', {
        type: 'search',
        class: 'roadmap-search',
        placeholder: 'Filter inbox by title, id, summary or project …',
        'aria-label': 'Filter inbox',
        'data-focus': 'inbox-search',
        value: ist.query ?? '',
        oninput: (e) => h.setInbox({ query: e.target.value, limit: INBOX_PAGE, selected: new Set(), bulkError: null }, { focus: 'inbox-search' }),
      }),
      el(
        'div',
        { class: 'toggles', role: 'group', 'aria-label': 'Filter by origin' },
        originBtn('all', 'All', all.length),
        originBtn('yours', 'Yours', yoursCount),
        otherCount || ist.origin === 'other' ? originBtn('other', 'Imported', otherCount) : null,
        originBtn('track', 'Track findings', trackCount),
        originBtn('proposal', 'Has proposal', propCount),
      ),
      projects.length > 1
        ? el(
            'select',
            {
              class: 'plans-inbox-project',
              'aria-label': 'Filter by project',
              'data-focus': 'inbox-project',
              onchange: (e) =>
                h.setInbox({ project: e.target.value, limit: INBOX_PAGE, selected: new Set(), bulkError: null }, { focus: 'inbox-project' }),
            },
            el('option', { value: '', text: 'All projects', selected: !activeProject }),
            ...projects.map(([name, n]) =>
              el('option', { value: name, text: `${projectText(name)} (${n})`, selected: activeProject === name }),
            ),
          )
        : null,
      projects.length > 1 || ist.byProject
        ? el(
            'div',
            { class: 'toggles', role: 'group', 'aria-label': 'Group' },
            el('button', {
              type: 'button',
              class: `toggles-button${ist.byProject ? ' active' : ''}`,
              'aria-pressed': ist.byProject ? 'true' : 'false',
              'data-focus': 'inbox-group',
              text: 'Group by project',
              onclick: () =>
                h.setInbox({ byProject: !ist.byProject, selected: new Set(selected), project: activeProject }, { focus: 'inbox-group' }),
            }),
          )
        : null,
      el('span', {
        class: 'roadmap-count',
        text: shownList.length < filtered.length ? `${shownList.length} of ${filtered.length} shown` : `${filtered.length} shown`,
      }),
    );

    const pickable = shownList.slice(0, cap).map((p) => p.id);
    const allPickable = pickable.length > 0 && pickable.every((id) => selectedSet.has(id));
    const bulkBar =
      canWrite && (filtered.length > 0 || ist.bulkError)
        ? el(
            'div',
            { class: 'plans-inbox-bulk' },
            pickable.length > 0
              ? el('button', {
                  type: 'button',
                  class: 'link-button',
                  'data-focus': 'inbox-select-visible',
                  text: allPickable
                    ? 'Unselect visible'
                    : shownList.length > cap
                      ? `Select first ${cap} visible`
                      : `Select visible (${pickable.length})`,
                  disabled: busy,
                  onclick: () => {
                    const next = new Set(selected);
                    if (allPickable) for (const id of pickable) next.delete(id);
                    else {
                      const before = next.size;
                      for (const id of pickable) if (next.size < cap) next.add(id);
                      if (next.size === before && next.size >= cap) {
                        h.message(`At most ${cap} items can be selected at once.`, true);
                        return;
                      }
                    }
                    h.setInbox({ selected: next, project: activeProject }, { focus: 'inbox-select-visible' });
                  },
                })
              : null,
            selected.length
              ? el('button', {
                  type: 'button',
                  class: 'link-button',
                  'data-focus': 'inbox-clear-selection',
                  text: 'Clear selection',
                  disabled: busy,
                  onclick: () => h.setInbox({ selected: new Set(), project: activeProject, bulkError: null }, { focus: 'inbox-select-visible' }),
                })
              : null,
            selected.length
              ? el('button', {
                  type: 'button',
                  class: 'button button-outline',
                  'data-focus': 'inbox-bulk-drop',
                  text: ist.bulkBusy ? 'Dropping …' : `Drop selected (${selected.length})`,
                  disabled: busy,
                  onclick: () => bulkDrop(h, d, selected, activeProject),
                })
              : null,
            ist.bulkError ? el('span', { class: 'plans-triage-error', role: 'alert', text: ist.bulkError }) : null,
          )
        : null;

    const row = (p) => {
      const prop = V.proposalText(p, d ?? {});
      // The whole text, not the Roadmap's sentence (V.planSentence is cut at 200 characters).
      const summary = p.summary || p.lead?.text;
      const origin = originOf(p);
      const dup = prop?.merge?.[0] ?? null;
      const expanded = s.edit?.id === p.id || s.decline?.id === p.id || s.error?.id === p.id;
      const isPicked = selectedSet.has(p.id);
      return el(
        'li',
        { class: `plans-inbox-item${isPicked ? ' is-selected' : ''}`, 'data-inbox-entry': p.id, 'data-triage': p.id },
        el(
          'div',
          { class: 'plans-inbox-row' },
          canWrite
            ? el('input', {
                type: 'checkbox',
                class: 'plans-inbox-check',
                'aria-label': `Select ${p.title || p.id}`,
                'data-focus': `inbox-check:${p.id}`,
                checked: isPicked,
                disabled: busy,
                onchange: (e) => {
                  const next = new Set(selected);
                  if (e.target.checked) {
                    if (next.size < cap) next.add(p.id);
                    else {
                      e.target.checked = false;
                      h.message(`At most ${cap} items can be selected at once.`, true);
                      return;
                    }
                  } else next.delete(p.id);
                  h.setInbox({ selected: next, project: activeProject }, { focus: `inbox-check:${p.id}` });
                },
              })
            : el('span', { class: 'plans-inbox-check' }),
          el(
            'div',
            { class: 'plans-inbox-main' },
            el('button', {
              type: 'button',
              class: 'plans-inbox-title',
              text: p.title || p.id,
              'data-focus': `roadmap:${p.id}`,
              onclick: () => h.openEntry?.(p.id),
            }),
            summary
              ? el(
                  'div',
                  { class: 'plans-inbox-summary' },
                  window.longText?.({ key: `inbox:${p.id}`, text: summary }) ?? el('p', { text: summary }),
                )
              : null,
            prop ? el('p', { class: 'plans-inbox-prop', text: prop.text }) : null,
          ),
          el(
            'div',
            { class: 'plans-inbox-meta' },
            el('span', { class: 'plans-inbox-proj', text: p.project || '—' }),
            el('span', {
              // an import shares the track finding's neutral pill (plans.css)
              class: `plans-inbox-origin ${origin === 'yours' ? 'yours' : 'track'}`,
              text: ORIGIN_TEXT[origin](p.inbox?.by),
            }),
            el('span', { class: 'plans-inbox-age', text: ageLabel(p) }),
          ),
          canWrite
            ? el(
                'div',
                { class: 'plans-inbox-actions' },
                prop ? action(h, p, 'accept', 'Accept', '1', () => accept(h, p), true) : null,
                action(h, p, 'edit', 'Edit', '2', () => openEdit(h, p), !prop),
                action(h, p, 'decline', prop ? 'Decline' : 'Drop', '3', () => openDecline(h, p)),
                dup ? action(h, p, 'merge', 'Merge', '4', () => merge(h, p, dup.id), false, ` into ${dup.id}`) : null,
              )
            : null,
        ),
        expanded
          ? el(
              'div',
              { class: 'plans-inbox-drawer' },
              s.edit?.id === p.id ? editForm(h, p) : null,
              s.decline?.id === p.id ? declinePanel(h, p) : null,
              s.error?.id === p.id ? el('p', { class: 'plans-triage-error', role: 'alert', text: s.error.text }) : null,
            )
          : null,
      );
    };

    /** One project: the fold with its count, then its rows. Closing it also unticks its rows. */
    const group = (g) => {
      const id = `inbox-group-${safeId(g.key)}`;
      const toggle = () => {
        const closed = new Set(ist.closed);
        if (!closed.delete(g.key)) closed.add(g.key);
        const inside = new Set(g.rows.map((p) => p.id));
        h.setInbox(
          { closed, selected: new Set(selected.filter((x) => !inside.has(x))), project: activeProject },
          { focus: `inbox-group:${g.key}` },
        );
      };
      return el(
        'section',
        { class: 'plans-inbox-group' },
        el(
          'h3',
          { class: 'plans-inbox-group-head' },
          window.longFoldButton({
            label: projectText(g.key),
            count: g.rows.length,
            open: g.open,
            controls: id,
            focus: `inbox-group:${g.key}`,
            onclick: toggle,
          }),
        ),
        el('ul', { class: 'plans-inbox-list', id, 'aria-label': `${projectText(g.key)}, ${g.rows.length} items`, hidden: !g.open }, g.shown.map(row)),
      );
    };

    const pager =
      remaining > 0
        ? el(
            'div',
            { class: 'plans-inbox-pager' },
            el('button', {
              type: 'button',
              class: 'button button-outline',
              'data-focus': 'inbox-show-more',
              text: `Show ${Math.min(INBOX_PAGE, remaining)} more (${remaining} left)`,
              onclick: () =>
                h.setInbox(
                  { limit: (ist.limit || INBOX_PAGE) + INBOX_PAGE, selected: new Set(selected), project: activeProject },
                  { focus: 'inbox-show-more' },
                ),
            }),
            el('button', {
              type: 'button',
              class: 'link-button',
              'data-focus': 'inbox-show-all',
              text: `Show all ${open.length}`,
              onclick: () => h.setInbox({ limit: open.length, selected: new Set(selected), project: activeProject }),
            }),
          )
        : null;

    return el(
      'div',
      { class: 'plans-inbox' },
      banner,
      h.captureForm?.() ?? null,
      controls,
      bulkBar,
      filtered.length
        ? groups
          ? groups.map(group)
          : el('ul', { class: 'plans-inbox-list', 'aria-label': `Inbox, ${filtered.length} items` }, shownList.map(row))
        : el(
            'div',
            { class: 'empty' },
            el('p', {
              text: all.length ? 'No inbox items match this filter.' : 'Inbox is clear: nothing waiting to be sorted.',
            }),
            all.length
              ? el('button', {
                  type: 'button',
                  class: 'button button-outline',
                  text: 'Clear filters',
                  onclick: () => h.setInbox({ query: '', origin: 'all', project: '', limit: INBOX_PAGE, selected: new Set(), bulkError: null }, { focus: 'inbox-search' }),
                })
              : null,
          ),
      pager,
    );
  }

  window.QueuePlanTriage = { block, key, surface, inboxView };
})();
