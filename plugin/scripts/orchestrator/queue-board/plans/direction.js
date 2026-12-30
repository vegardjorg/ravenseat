// =============================================================
// plans/direction.js: the project direction at the top of the Issues page: write it, map it, approve it, and answer the
// changes a new mapping proposes. The texts and the rules come from /api/direction (lib/projectDirection.js).
// Vanilla JS, no build step. All text is set with textContent (via h.el), never innerHTML.
//
// The page calls window.QueueProjectDirection.box(h) each time it draws. box gives the same element every time, so a
// live redraw of the page keeps what is typed. h: { el, message(text, isError)?, call(path, body?)? }.
// =============================================================
(function () {
  'use strict';
  const ROUTE = '/api/direction';
  /** A redraw of the page asks the server again only after this long. */
  const FRESH_MS = 5000;
  const STATUS = { proposed: 'waits for your approval in the queue', waiting: 'waits in the queue', review: 'is written and waits to be merged' };
  /** form: null, or { fields, expect, settle, conflict } while the owner writes. */
  const s = { h: null, node: null, data: null, error: null, hidden: false, form: null, busy: false, at: 0 };

  const call = (body) => (s.h.call ?? window.QueueBoard.write)(ROUTE, body);
  const say = (text, bad) => (s.h.message ?? window.QueueBoard?.message)?.(text, bad);
  const el = (...args) => s.h.el(...args);

  async function load() {
    s.at = Date.now();
    try {
      const d = await call();
      const same = !s.error && JSON.stringify(d) === JSON.stringify(s.data);
      Object.assign(s, { data: d, error: null, hidden: false });
      if (same) return;
    } catch (e) {
      // The demo board has no project of its own, so there is nothing to show there.
      Object.assign(s, { error: e.message, hidden: !!e.answer?.demo });
    }
    draw();
  }

  /** One write; what is typed stays when it is refused. Returns whether it went well. */
  async function send(body) {
    if (s.busy) return false;
    s.busy = true;
    draw();
    let ok = true;
    try {
      const r = await call(body);
      say(String(r?.message ?? 'Saved.').split('\n')[0]);
    } catch (e) {
      ok = false;
      say(e.message, true);
    }
    s.busy = false;
    if (ok) s.form = null;
    await load();
    if (s.form && s.data) {
      const f = s.form;
      if (f.expect !== s.data.file.version) f.conflict = true;
      // A new mapping replaced the draft the form was opened on: the text stays, and its new points are shown after a save.
      const still = f.settle.filter((id) => s.data.proposals.some((p) => p.id === id));
      if (still.length < f.settle.length && !f.conflict) say('The mapping has a new draft, so nothing was saved. Your text is still here: save it again.', true);
      f.settle = still;
    }
    draw();
    return ok;
  }

  const wrote = (d) => d.headings.some((f) => d.file.fields[f.key]);

  /** Opens the form: the file's text, or the draft (the approved text when the file is gone) when nothing is written. */
  function openForm() {
    const d = s.data;
    const own = wrote(d);
    s.form = { fields: { ...(own ? d.file.fields : d.fields) }, expect: d.file.version, settle: !own && d.state === 'draft' ? d.proposals.map((p) => p.id) : [], conflict: false };
    draw(`direction-${d.headings[0].key}`);
  }

  const button = (text, onclick, { filled = false, title = null } = {}) =>
    el('button', { type: 'button', class: `button ${filled ? 'button-filled' : 'button-outline'}`, text, title, disabled: s.busy ? true : null, onclick });
  const hint = (text) => el('p', { class: 'plans-capture-hint', text });
  const actions = (...list) => el('div', { class: 'plans-capture-actions' }, list);

  /** A text as it was written, one paragraph per line. */
  const lines = (text) => (text ? text.split('\n').filter((l) => l.trim()).map((l) => el('p', { text: l })) : [hint('Empty.')]);
  const part = (title, text) => [el('h3', { class: 'plans-capture-label', text: title }), ...lines(text)];

  function formNodes(d) {
    const f = s.form;
    const count = el('p', { class: 'plans-capture-count', id: 'direction-count' });
    const recount = () => {
      const n = d.headings.reduce((sum, x) => sum + f.fields[x.key].length, 0);
      count.textContent = `${n} of at most ${d.max} characters in all${n > d.max ? '. Shorten it before you save' : ''}.`;
    };
    recount();
    const save = (approve) => send({ do: 'save', fields: f.fields, expect: f.expect, settle: f.settle, approve });
    const field = (x) => {
      const area = el('textarea', {
        id: `direction-${x.key}`,
        class: 'plans-capture-text',
        rows: '4',
        'aria-describedby': 'direction-count',
        oninput: (e) => {
          f.fields[x.key] = e.target.value;
          recount();
        },
      });
      area.value = f.fields[x.key];
      return [el('label', { class: 'plans-capture-label', for: `direction-${x.key}`, text: x.heading }), area];
    };
    const conflict = f.conflict
      ? [
          el('p', { class: 'plans-capture-error', role: 'alert', text: `${d.file.path} changed on disk while you were writing. Nothing was saved, and your text is still here. This is the text on disk:` }),
          ...d.headings.flatMap((x) => part(x.heading, d.file.fields[x.key])),
          actions(
            button('Keep my text', () => {
              Object.assign(f, { expect: d.file.version, settle: [], conflict: false });
              draw();
            }, { title: 'Your text can then be saved over the text on disk' }),
            button('Use the text on disk', openForm),
          ),
        ]
      : [];
    return [
      ...conflict,
      ...d.headings.flatMap(field),
      count,
      f.conflict
        ? null
        : actions(
            button('Save and approve', () => save(true), { filled: true }),
            button('Save as draft', () => save(false), { title: 'A draft is not used before you approve it' }),
            button('Cancel', () => {
              s.form = null;
              draw();
            }),
          ),
    ];
  }

  function changedNodes(d) {
    if (!d.changed.length) return [];
    return [
      hint(`${d.file.path} has changed since you approved it. The approved text stays in use until you approve the change.`),
      ...d.headings.filter((x) => d.changed.includes(x.key)).flatMap((x) => [...part(`${x.heading}: in use`, d.fields[x.key]), ...part(`${x.heading}: in the file now`, d.file.fields[x.key])]),
      actions(button('Approve the change', () => send({ do: 'approve', expect: d.file.version }), { filled: true })),
    ];
  }

  function proposalNodes(d) {
    if (!d.proposals.length || !wrote(d)) return [];
    const heading = (key) => d.headings.find((x) => x.key === key).heading;
    return [
      hint('The mapping proposes these changes. Your text stays as it is until you accept one.'),
      ...d.proposals.flatMap((p) => [
        ...part(`${heading(p.key)}: your text`, d.file.fields[p.key]),
        ...part(`${heading(p.key)}: proposed`, p.shown),
        actions(
          button('Accept', () => send({ do: 'accept', id: p.id, expect: d.file.version })),
          button('Decline', () => send({ do: 'decline', id: p.id, expect: d.file.version })),
        ),
      ]),
    ];
  }

  function textNodes(d) {
    if (d.state === 'none') return [hint('Without it, wishes get no yes or no. Write a few sentences yourself, or let an agent draft it from the README, the plans and your decisions.')];
    // A draft nobody has edited shows where each point comes from; once written, the text stands alone.
    const from = (x) => (d.state === 'draft' && !wrote(d) ? (d.proposals.find((p) => p.key === x.key)?.shown ?? '') : d.fields[x.key]);
    return [
      d.state === 'draft' ? hint('A draft. It is not used before you approve it.') : null,
      d.state === 'approved' && !d.file.exists ? hint(`${d.file.path} is gone. The approved text stays in use; Edit writes the file again.`) : null,
      el('details', { open: d.state === 'draft' ? true : null }, el('summary', { text: d.state === 'draft' ? 'The draft' : 'The text in use' }), d.headings.flatMap((x) => part(x.heading, from(x)))),
    ];
  }

  function mainNodes(d) {
    const map = d.canMap && !d.mapping
      ? button(d.state === 'none' ? 'Map the project' : 'Map again', () => send({ do: 'map' }), { filled: d.state === 'none', title: 'Adds one task: an agent reads the README, the plans and your decisions and writes a draft. It uses tokens.' })
      : null;
    const approve = d.state === 'draft' && wrote(d) ? button('Approve', () => send({ do: 'approve', expect: d.file.version }), { filled: true }) : null;
    return [
      ...textNodes(d),
      ...changedNodes(d),
      ...proposalNodes(d),
      d.mapping ? hint(`The mapping task ${d.mapping.id} ${STATUS[d.mapping.status] ?? 'is running'}.`) : null,
      actions(approve, d.file.error ? null : button(d.state === 'none' ? 'Write it yourself' : 'Edit', openForm), map),
    ];
  }

  /** Redraws the box in place. focus: the id of the field to go to. */
  function draw(focus = null) {
    if (!s.node) return;
    const d = s.data;
    s.node.hidden = s.hidden;
    const badge = { approved: ['tone-ok', 'Approved'], draft: ['', 'Draft'], none: ['', 'Not written'] }[d?.state];
    const nodes = [
      el('h2', { class: 'plans-capture-heading', id: 'direction-heading', text: 'Project direction ' }, badge ? el('span', { class: `badge ${badge[0]}`, text: badge[1] }) : null),
      hint('What the project is and is not. Wishes are assessed against the text you approve.'),
      s.error ? el('p', { class: 'plans-capture-error', role: 'alert', text: `The project direction could not be read: ${s.error}` }) : null,
      d?.file.error ? el('p', { class: 'plans-capture-error', role: 'alert', text: d.file.error }) : null,
      ...(d ? (s.form ? formNodes(d) : mainNodes(d)) : s.error ? [] : [hint('Loading ...')]),
      ...(d?.file.rest ? [el('details', {}, el('summary', { text: `Also in ${d.file.path}: kept as it is, not used in an assessment` }), lines(d.file.rest))] : []),
      el('p', { class: 'plans-capture-hint' }, 'What you chose not to build is not copied here. It is read from your decisions at each assessment: ', el('a', { href: '#view=decisions', text: 'Not building, under Decisions' }), '.'),
    ];
    s.node.replaceChildren(...nodes.filter(Boolean));
    if (focus) document.getElementById(focus)?.focus();
  }

  /** The box, the same element each time. Moving it in a redraw drops the focus, so the field gets it back. */
  function box(h) {
    s.h = h;
    if (!s.node) {
      s.node = el('section', { class: 'plans-capture', 'aria-labelledby': 'direction-heading' });
      draw();
    }
    const field = s.node.contains(document.activeElement) ? document.activeElement : null;
    if (field) queueMicrotask(() => field.isConnected && document.activeElement !== field && field.focus());
    if (!s.form && !s.busy && Date.now() - s.at > FRESH_MS) load();
    return s.node;
  }

  window.QueueProjectDirection = { box };
})();
