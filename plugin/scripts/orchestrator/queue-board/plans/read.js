// =============================================================
// read.js: the document reader and the Unregistered box in the Plans room (see docs/board.md).
// Vanilla JS, no build step, no CDN.
//
//   - The Documents tab in the detail panel: the entry's sources, and the chosen source read in under the list. Links
//     to other documents that can be read open in the same view (with "Back"); web addresses are shown as text and
//     never opened from here.
//   - The Unregistered box below the list: documents `plan check` finds that no entry points to, grouped by folder
//     with count, and for each document "Read", "New entry" and "Add as source". Both writes have a preview
//     first and save with --expect-changed (POST /api/plan-new and /api/plan-source, which run queue.mjs).
//   - "Add to queue" (PC-3) on the Documents tab and a cleanup row's "Add as task": a dialog with the task form,
//     prefilled from the entry, a dry preview and then the add as a PROPOSED task (POST /api/plan-to-task,
//     window.QueuePlanToTask).
//
// The document is fetched with GET /api/doc?path=… (only markdown under the document folders in queue.config.json,
// default docs/; the server has the path guard). Markdown is split into blocks by the pure functions in
// scripts/lib/queuePlanView.js (markdownBlocks, inlineParts, linkMeasure, anchorIndex; tested in jest) and drawn only
// with textContent and createElement, never innerHTML, so HTML in a document stays as text.
// =============================================================
'use strict';

(function () {
  const V = window.QueuePlanView;
  const KEY = 'queue-board-key'; // same as board.js (sessionStorage)
  const BOX_STORAGE = 'queue-board-plans-unregistered-open'; // localStorage: the box is open
  const CACHE_MAX = 20;
  /** Escapes an attribute value for CSS selectors (safe in both browsers and jsdom where CSS.escape may be absent). */
  const escapeAttr = (v) =>
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(String(v)) : String(v).replace(/["\\]/g, '\\$&');

  const s = {
    // Documents that are fetched: path → { status: 'loading'|'ok'|'error', data?, blocks?, message?, el? }.
    doc: new Map(),
    // What is being read in each context (`entry:<id>`, `page:<id>` or `unreg`): { path, anchor, whole, back: [{ path,
    // anchor, whole }] }. `whole`: a long document on the plan page is open in full.
    show: {},
    // The heading the reader should scroll to after the next drawing: { context, anchor } or { context, index }.
    scroll: null,
    unreg: {
      open: readFlag(BOX_STORAGE),
      data: null,
      error: null,
      fetching: false,
      version: undefined, // the register's `changed` when the list was last fetched
      form: null, // { path, type: 'new'|'source', field, preview, saves }
    },
  };

  function readFlag(key) {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  }
  function setFlag(key, val) {
    try {
      if (val) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch {
      /* applies only to this session */
    }
  }
  const header = () => ({ 'X-Queue-Key': sessionStorage.getItem(KEY) ?? '' });

  async function readAnswer(res) {
    let answer = null;
    try {
      answer = await res.json();
    } catch {
      answer = null;
    }
    if (!res.ok) {
      const e = new Error(answer?.message ?? `HTTP ${res.status}`);
      e.answer = answer;
      throw e;
    }
    return answer;
  }

  // ---- Fetching ----
  async function getDoc(h, filePath) {
    if (s.doc.has(filePath)) return;
    s.doc.set(filePath, { status: 'loading' });
    while (s.doc.size > CACHE_MAX) s.doc.delete(s.doc.keys().next().value);
    try {
      const res = await fetch(`/api/doc?path=${encodeURIComponent(filePath)}`, { headers: header() });
      const answer = await readAnswer(res);
      s.doc.set(filePath, { status: 'ok', data: answer, blocks: V.markdownBlocks(answer.text) });
    } catch (e) {
      s.doc.set(filePath, { status: 'error', message: e.message });
    }
    h.draw();
  }

  async function getUnregistered(h, version) {
    const u = s.unreg;
    if (u.fetching) return;
    u.fetching = true;
    u.version = version;
    try {
      const res = await fetch('/api/plan-check', { headers: header() });
      u.data = await readAnswer(res);
      u.error = null;
    } catch (e) {
      u.error = e.message;
    } finally {
      u.fetching = false;
    }
    h.draw();
  }

  async function postJson(filePath, body) {
    const res = await fetch(filePath, {
      method: 'POST',
      headers: { ...header(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return readAnswer(res);
  }

  // ---- The reader ----
  function openOnes(h, context, filePath, anchor, { back = true } = {}) {
    const now = s.show[context];
    const history =
      now?.path && back ? [...now.back, { path: now.path, anchor: now.anchor, whole: now.whole }] : [];
    s.show[context] = { path: filePath, anchor: anchor ?? null, back: history.slice(-20) };
    s.scroll = anchor ? { context, anchor } : null;
    h.draw({ focus: `read:${context}` });
  }

  /** The parts of a markdown line as DOM nodes (text, code, bold, italic and links). */
  function inline(h, text, ctx, parts = V.inlineParts(text)) {
    const out = [];
    for (const d of parts) {
      if (d.type === 'text') out.push(document.createTextNode(d.text));
      else if (d.type === 'code') out.push(h.el('code', { text: d.text }));
      else if (d.type === 'bold') out.push(h.el('strong', {}, ...inline(h, '', ctx, d.parts)));
      else if (d.type === 'italic') out.push(h.el('em', {}, ...inline(h, '', ctx, d.parts)));
      else if (d.type === 'link') {
        const m = V.linkMeasure(ctx.path, d.template);
        if (m.type === 'doc')
          out.push(
            h.el('button', {
              type: 'button',
              class: 'link-button read-link',
              text: d.text,
              title: `Read ${m.path}${m.anchor ? ` #${m.anchor}` : ''}`,
              onclick: () => openOnes(h, ctx.context, m.path, m.anchor),
            }),
          );
        else if (m.type === 'anchor')
          out.push(
            h.el('button', {
              type: 'button',
              class: 'link-button read-link',
              text: d.text,
              title: `Go to ${m.anchor}`,
              onclick: () => goTo(h, ctx.context, { anchor: m.anchor }),
            }),
          );
        else if (m.type === 'external')
          // The url is shown as text (never opened from the board); copy it if you want to open it.
          out.push(
            h.el(
              'span',
              { class: 'read-external', title: m.url },
              d.text,
              d.text === m.url ? null : h.el('span', { class: 'read-url', text: ` (${m.url})` }),
            ),
          );
        else out.push(h.el('span', { class: 'read-external', title: d.template, text: d.text }));
      }
    }
    return out;
  }

  /** A list with levels: a point with a larger indent goes in a new list inside the point above. */
  function listEl(h, points, ctx) {
    const fresh = (p) => h.el(p.sorted ? 'ol' : 'ul', { class: 'read-list' });
    const root = fresh(points[0]);
    const stack = [{ level: points[0].level, list: root }];
    for (const p of points) {
      while (stack.length > 1 && p.level < stack[stack.length - 1].level) stack.pop();
      let top = stack[stack.length - 1];
      if (p.level > top.level && top.list.lastElementChild) {
        const under = fresh(p);
        top.list.lastElementChild.append(under);
        stack.push({ level: p.level, list: under });
        top = stack[stack.length - 1];
      }
      top.list.append(
        h.el(
          'li',
          { value: p.sorted && p.nr != null ? String(p.nr) : null },
          ...inline(h, p.text, ctx),
        ),
      );
    }
    return root;
  }

  function blockEl(h, b, i, ctx) {
    if (b.type === 'heading')
      return h.el(
        `h${Math.min(6, b.level + 2)}`,
        { class: `read-h read-h${b.level}`, 'data-block': String(i) },
        ...inline(h, b.text, ctx),
      );
    if (b.type === 'paragraph') return h.el('p', {}, ...inline(h, b.text, ctx));
    if (b.type === 'list') return listEl(h, b.points, ctx);
    if (b.type === 'code')
      return h.el(
        'pre',
        { class: 'read-code', tabindex: '0', 'aria-label': b.language ? `Code (${b.language})` : 'Code' },
        h.el('code', { text: b.text }),
      );
    if (b.type === 'quote')
      return h.el('blockquote', { class: 'read-quote' }, ...inline(h, b.text, ctx));
    if (b.type === 'line') return h.el('hr', { class: 'read-line' });
    if (b.type === 'table')
      return h.el(
        'div',
        { class: 'read-table', tabindex: '0', role: 'region', 'aria-label': 'Table' },
        h.el(
          'table',
          {},
          h.el(
            'thead',
            {},
            h.el(
              'tr',
              {},
              ...b.header.map((c) => h.el('th', { scope: 'col' }, ...inline(h, c, ctx))),
            ),
          ),
          h.el(
            'tbody',
            {},
            ...b.rows.map((r) =>
              h.el('tr', {}, ...r.map((c) => h.el('td', {}, ...inline(h, c, ctx)))),
            ),
          ),
        ),
      );
    return null;
  }

  function scrollTo(context) {
    const r = s.scroll;
    if (!r || r.context !== context) return;
    const entry = s.doc.get(s.show[context]?.path);
    if (entry?.status !== 'ok') return;
    s.scroll = null;
    const i = r.index ?? V.anchorIndex(entry.blocks, r.anchor);
    const art = document.querySelector(`[data-read="${escapeAttr(context)}"]`);
    if (!art) return;
    if (i < 0) {
      art.querySelector('.read-warning')?.remove();
      art.prepend(
        Object.assign(document.createElement('p'), {
          className: 'plans-help read-warning',
          textContent: `Did not find the anchor "${r.anchor}" in the document; showing the start.`,
        }),
      );
      return;
    }
    const template = art.querySelector(`[data-block="${escapeAttr(String(i))}"]`);
    if (template) art.scrollTop = template.offsetTop - art.offsetTop;
  }

  // ---- A long document on the plan page (IP-04): its first part, "Read the whole document" and a contents list ----

  /** Characters of text: a document over LONG_DOC opens on a first part of about FIRST_PART. */
  const LONG_DOC = 4000;
  const FIRST_PART = 1800;

  /** How much text a block has (V.markdownBlocks). */
  const blockSize = (b) =>
    b.text?.length ??
    b.points?.reduce((n, p) => n + p.text.length, 0) ??
    [b.header, ...(b.rows ?? [])].reduce((n, r) => n + (r ?? []).join('').length, 0);

  /**
   * The blocks to draw first, [from, to), or null for a document that is shown whole. It starts at the top, or at the
   * plan's own place in the document (its anchor) when that is further down, and never ends on a heading.
   */
  function firstPart(blocks, anchor) {
    if (blocks.reduce((n, b) => n + blockSize(b), 0) <= LONG_DOC) return null;
    const end = (from) => {
      let to = from;
      for (let n = 0; to < blocks.length && n < FIRST_PART; to++) n += blockSize(blocks[to]);
      while (to < blocks.length && to > from + 1 && blocks[to - 1].type === 'heading') to--;
      return to;
    };
    const at = anchor ? V.anchorIndex(blocks, anchor) : -1;
    const from = at >= end(0) ? at : 0;
    const to = end(from);
    return from === 0 && to === blocks.length ? null : [from, to];
  }

  /** Goes to a heading ({ anchor } or { index }). One that is not drawn opens the whole document first. */
  function goTo(h, context, place) {
    s.scroll = { context, ...place };
    const v = s.show[context];
    const d = s.doc.get(v?.path);
    const i = place.index ?? V.anchorIndex(d?.blocks, place.anchor);
    const part = d?.part;
    if (part && i >= 0 && (i < part[0] || i >= part[1])) {
      v.whole = true;
      h.draw({ focus: `read:${context}` });
    } else scrollTo(context);
  }

  /** A heading's text without its markdown. */
  const plain = (parts) => parts.map((x) => (x.parts ? plain(x.parts) : x.text)).join('');

  /** The headings of a long document as buttons, folded; null when it has fewer than two. */
  function contentsEl(h, context, blocks) {
    const heads = blocks.map((b, index) => ({ b, index })).filter((x) => x.b.type === 'heading');
    if (heads.length < 2 || !window.longFold) return null;
    const top = Math.min(...heads.map((x) => x.b.level));
    return h.el(
      'nav',
      { class: 'read-contents', 'aria-label': 'Contents of the document' },
      window.longFold({
        key: `contents:${context}:${s.show[context].path}`,
        label: `Contents (${heads.length})`,
        build: () =>
          h.el(
            'ul',
            { class: 'read-contents-list' },
            ...heads.map(({ b, index }) =>
              h.el(
                'li',
                { '--level': String(Math.min(3, b.level - top)) },
                h.el('button', {
                  type: 'button',
                  class: 'link-button',
                  text: plain(V.inlineParts(b.text)),
                  onclick: () => {
                    goTo(h, context, { index });
                    document.querySelector(`[data-read="${escapeAttr(context)}"]`)?.focus();
                  },
                }),
              ),
            ),
          ),
      }),
    );
  }

  /** "Read the whole document", and back to the first part. */
  function wholeButton(h, context) {
    const v = s.show[context];
    const focus = `read-whole:${context}`;
    return h.el('button', {
      type: 'button',
      class: 'button button-outline read-whole',
      'aria-expanded': v.whole ? 'true' : 'false',
      'data-focus': focus,
      text: v.whole ? 'Show only the first part' : 'Read the whole document',
      onclick: () => {
        v.whole = !v.whole;
        // From the plan's place in the document the reader stays there; from the top it already does.
        if (v.whole && s.doc.get(v.path)?.part?.[0]) s.scroll = { context, anchor: v.anchor };
        h.draw({ focus: v.whole ? `read:${context}` : focus });
      },
    });
  }

  /**
   * The document itself: the top with path, time and buttons, then the text in a cell that scrolls on its own. `page`:
   * on the plan page it has no Close, and a long one is folded to its first part.
   */
  function viewEl(h, context, { page = false } = {}) {
    const v = s.show[context];
    if (!v?.path) return null;
    const ctx = { context, path: v.path };
    const d = s.doc.get(v.path);
    if (!d) getDoc(h, v.path);
    const top = h.el(
      'div',
      { class: 'read-top' },
      v.back.length
        ? h.el('button', {
            type: 'button',
            class: 'button-small button-outline',
            text: 'Back',
            title: `Back to ${v.back[v.back.length - 1].path}`,
            onclick: () => {
              const previous = v.back[v.back.length - 1];
              s.show[context] = { ...previous, back: v.back.slice(0, -1) };
              s.scroll = previous.anchor ? { context, anchor: previous.anchor } : null;
              h.draw({ focus: `read:${context}` });
            },
          })
        : null,
      h.el('code', { class: 'read-path', text: v.path }),
      v.anchor ? h.el('span', { class: 'badge', text: v.anchor }) : null,
      d?.status === 'ok'
        ? h.el('span', { class: 'plans-help', text: `changed ${h.date(d.data.changed)}` })
        : null,
      h.copyButton(v.path, `Copy path ${v.path}`),
      h.el('button', {
        type: 'button',
        class: 'button-small button-outline',
        text: 'Reload',
        'aria-label': `Reload ${v.path}`,
        onclick: () => {
          s.doc.delete(v.path);
          s.scroll = v.anchor ? { context, anchor: v.anchor } : null;
          getDoc(h, v.path);
          h.draw();
        },
      }),
      // the plan page has no Close: the document is what the page is about.
      page
        ? null
        : h.el('button', {
            type: 'button',
            class: 'button-small button-outline',
            text: 'Close',
            'aria-label': `Close the reader for ${v.path}`,
            onclick: () => {
              delete s.show[context];
              h.draw();
            },
          }),
    );
    let content;
    let part = null;
    if (!d || d.status === 'loading')
      content = h.el('p', { class: 'empty', role: 'status', text: `Fetching ${v.path} …` });
    else if (d.status === 'error')
      content = h.el('p', { class: 'empty read-error', role: 'alert', text: d.message });
    else {
      part = page ? firstPart(d.blocks, v.anchor) : null;
      d.part = part && !v.whole ? part : null;
      const [from, to] = d.part ?? [0, d.blocks.length];
      // The blocks are built once per fetch and part (large documents become many nodes); the drawing only moves the
      // element.
      const drawn = `${context} ${from}-${to}`;
      if (!d.el || d.drawn !== drawn) {
        d.el = h.el(
          'div',
          { class: 'read-text' },
          ...d.blocks.slice(from, to).map((b, i) => blockEl(h, b, from + i, ctx)),
        );
        d.drawn = drawn;
      }
      content = d.el;
      if (s.scroll?.context === context) requestAnimationFrame(() => scrollTo(context));
    }
    return h.el(
      'section',
      { class: 'read', 'aria-label': `Document ${v.path}` },
      top,
      part ? contentsEl(h, context, d.blocks) : null,
      h.el(
        'article',
        {
          class: 'read-doc',
          tabindex: '0',
          'data-read': context,
          'data-scroll': `read:${context}`,
          'data-focus': `read:${context}`,
          'aria-label': `The text of ${v.path}`,
        },
        content,
      ),
      part ? wholeButton(h, context) : null,
    );
  }

  /** The Documents tab in the detail panel: the sources with "Read", and the chosen source below. */
  function sourceTab(h, p) {
    const context = `entry:${p.id}`;
    const readable = p.sources.filter((k) => !V.readPathError(k.path));
    if (!s.show[context] && readable.length)
      s.show[context] = { path: readable[0].path, anchor: readable[0].anchor ?? null, back: [] };
    const selected = s.show[context];
    if (selected && !s.scroll && !s.doc.has(selected.path) && selected.anchor)
      s.scroll = { context, anchor: selected.anchor };
    attach(h, null);
    return h.el(
      'div',
      {},
      // PC-3 "Add to queue": since UXD-6 only the one primary button above the tabs (plans.js addTaskButton).
      h.list(
        p.sources.map((k) => {
          const error = V.readPathError(k.path);
          const isSel = selected?.path === k.path && (selected.anchor ?? null) === (k.anchor ?? null);
          return h.el(
            'li',
            { class: `plans-source${isSel ? ' read-selected' : ''}` },
            h.el('code', { text: k.path }),
            k.anchor ? h.el('span', { class: 'badge', text: k.anchor }) : null,
            k.role ? h.el('span', { class: 'badge', text: k.role }) : null,
            error
              ? h.el('span', { class: 'plans-help', text: `Not shown here: ${error}.` })
              : h.el('button', {
                  type: 'button',
                  class: 'button-small button-outline',
                  text: isSel ? 'Reading' : 'Read',
                  'aria-pressed': isSel ? 'true' : 'false',
                  'aria-label': `Read ${k.path}${k.anchor ? ` at ${k.anchor}` : ''}`,
                  onclick: () => {
                    s.show[context] = null;
                    openOnes(h, context, k.path, k.anchor, { back: false });
                  },
                }),
            h.copyButton(k.path, `Copy path ${k.path}`),
          );
        }),
        'The entry has no sources.',
      ),
      viewEl(h, context),
    );
  }

  /**
   * The plan document on the plan page (P2): the reader opens on the plan's own source (V.planSource: role plan first)
   * at its anchor, with no click. The other sources are one line of buttons under "Also:", so a design or an
   * investigation is a click away without a list in front of the plan.
   */
  function planDocument(h, p) {
    const context = `page:${p.id}`;
    const first = V.planSource(p);
    // the plan page draws its own empty state (V.planDocEmpty, roadmap.js); this short line is for any other caller.
    if (!first) return h.el('p', { class: 'empty', text: V.planDocEmpty(p)?.title ?? 'No plan document yet' });
    if (!s.show[context]) {
      s.show[context] = { path: first.path, anchor: first.anchor ?? null, back: [] };
      if (first.anchor && !s.doc.has(first.path)) s.scroll = { context, anchor: first.anchor };
    }
    const selected = s.show[context];
    // P9: only the sources that are not open in the reader; the open one is named in the reader's own toolbar.
    const others = V.otherSources(p, selected);
    return h.el(
      'div',
      { class: 'plans-page-reader' },
      others.length
        ? h.el(
            'p',
            { class: 'plans-page-also' },
            'Also: ',
            ...others.map((k) => {
              return h.el('button', {
                type: 'button',
                class: 'button-small button-outline',
                text: `${k.path}${k.anchor ? ` ${k.anchor}` : ''}`,
                'aria-label': `Read ${k.path}${k.anchor ? ` at ${k.anchor}` : ''}`,
                onclick: () => openOnes(h, context, k.path, k.anchor, { back: false }),
              });
            }),
          )
        : null,
      viewEl(h, context, { page: true }),
    );
  }

  // ---- The Unregistered box ----
  function newForm(h, d, filePath, type) {
    const u = s.unreg;
    if (u.form?.path === filePath && u.form.type === type) {
      u.form = null;
      h.draw({ focus: `unreg:${type}:${filePath}` });
      return;
    }
    const used = new Set(d.entries.map((p) => p.id));
    const proposed = V.entrySuggestion(filePath, used);
    u.form = {
      path: filePath,
      type,
      field:
        type === 'new'
          ? {
              id: proposed.id,
              title: proposed.title,
              project: '',
              priority: 'owner',
              category: '',
              reason: '',
            }
          : { entry: '', anchor: '' },
      preview: null,
      saves: false,
    };
    h.draw({ focus: `unregistered-field:${type === 'new' ? 'title' : 'entry'}` });
  }

  /** The local check before the preview (same rules as the server uses). */
  function localError(d, sk) {
    if (sk.type === 'new') return V.newEntryFromForm(sk.field, sk.path).error;
    const p = d.entries.find((x) => x.id === sk.field.entry.trim());
    if (!p) return ['select a plan entry that exists'];
    return V.sourceBonus(p, sk.path, sk.field.anchor).error;
  }

  function body(sk, extra) {
    return sk.type === 'new'
      ? { path: sk.path, form: sk.field, ...extra }
      : { path: sk.path, id: sk.field.entry.trim(), anchor: sk.field.anchor, ...extra };
  }
  const address = (sk) => (sk.type === 'new' ? '/api/plan-new' : '/api/plan-source');

  async function previewList(h, d) {
    const sk = s.unreg.form;
    if (!sk) return;
    const error = localError(d, sk);
    if (error.length) {
      sk.preview = { error, warnings: [], changes: [], can: false };
      h.draw({ focus: 'unregistered-preview' });
      return;
    }
    sk.preview = { loading: true };
    h.draw();
    try {
      const answer = await postJson(address(sk), body(sk, { dry: true }));
      sk.preview = { ...answer, error: [], can: true };
    } catch (e) {
      sk.preview = {
        error: [e.message],
        warnings: e.answer?.warnings ?? [],
        changes: [],
        can: false,
      };
    }
    h.draw({ focus: 'unregistered-preview' });
  }

  async function save(h) {
    const sk = s.unreg.form;
    if (!sk?.preview?.can || sk.saves) return;
    sk.saves = true;
    h.draw();
    let fresh = null;
    try {
      const answer = await postJson(address(sk), body(sk, { expect: sk.preview.changed ?? null }));
      h.message(answer?.message ?? 'Saved.');
      if (sk.type === 'new') fresh = sk.field.id;
      s.unreg.form = null;
      s.unreg.version = undefined; // the list is fetched again
    } catch (e) {
      // The form is kept. If the register changed meanwhile, the preview must be run again.
      sk.preview = { error: [e.message], warnings: [], changes: [], can: false };
      h.message(e.message, true);
    } finally {
      sk.saves = false;
    }
    await h.get(true);
    if (fresh) h.goToEntry(fresh);
    else h.draw();
  }

  function fieldEl(h, sk, name, label, input) {
    const id = `unregistered-${name}`;
    const edit = (e) => {
      sk.field[name] = e.target.value;
      if (sk.preview) {
        sk.preview = null;
        h.draw({ focus: `unregistered-field:${name}` });
      }
    };
    const control =
      input.tag === 'select'
        ? h.el(
            'select',
            {
              id,
              'data-focus': `unregistered-field:${name}`,
              onchange: (e) => {
                sk.field[name] = e.target.value;
                sk.preview = null;
                h.draw({ focus: `unregistered-field:${name}` });
              },
            },
            ...input.option.map(([v, t]) =>
              h.el('option', { value: v, selected: sk.field[name] === v ? true : null, text: t }),
            ),
          )
        : h.el('input', {
            id,
            type: 'text',
            value: sk.field[name],
            list: input.list ?? null,
            maxlength: input.max ? String(input.max) : null,
            placeholder: input.hint ?? null,
            autocomplete: 'off',
            'data-focus': `unregistered-field:${name}`,
            oninput: edit,
          });
    return h.el(
      'div',
      { class: 'unregistered-field' },
      h.el('label', { for: id, text: label }),
      control,
    );
  }

  function formEl(h, d, sk) {
    const keyPress = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        s.unreg.form = null;
        h.draw({ focus: `unreg:${sk.type}:${sk.path}` });
      }
    };
    const field =
      sk.type === 'new'
        ? [
            fieldEl(h, sk, 'title', 'Title', { max: 160 }),
            fieldEl(h, sk, 'id', 'Id', { max: 64, hint: 'PL-NAME-1' }),
            fieldEl(h, sk, 'project', 'Project', {
              tag: 'select',
              option: [
                ['', 'Select project'],
                ...Object.entries(d.projects ?? {})
                  .sort((a, b) => a[1].summary.localeCompare(b[1].summary, 'en'))
                  .map(([pid, p]) => [pid, `${p.summary} (${pid})`]),
              ],
            }),
            fieldEl(h, sk, 'priority', 'Priority', {
              tag: 'select',
              option: ['owner', 'later', 'now'].map((x) => [
                x,
                `${V.PRIORITY[x].symbol} ${V.PRIORITY[x].text}`,
              ]),
            }),
            sk.field.priority === 'now'
              ? fieldEl(h, sk, 'category', 'Category in Now', {
                  tag: 'select',
                  // UXD-6: "before prod" only with plans.launch on
                  option: [
                    ['', 'Select category'],
                    ...Object.entries(V.CATEGORY).filter(
                      ([k]) => k !== 'for-prod' || window.QueueFeatures?.on?.('plans.launch') !== false,
                    ),
                  ],
                })
              : null,
            fieldEl(h, sk, 'reason', 'Reason (optional)', {
              max: 500,
              hint: 'Why this priority',
            }),
          ]
        : [
            fieldEl(h, sk, 'entry', 'Plan entry', { list: 'unregistered-poster', max: 64, hint: 'PL-…' }),
            h.el(
              'datalist',
              { id: 'unregistered-poster' },
              ...d.entries.map((p) => h.el('option', { value: p.id, label: p.title })),
            ),
            fieldEl(h, sk, 'anchor', 'Anchor (optional)', { max: 120, hint: 'Chapter 3' }),
          ];
    const f = sk.preview;
    return h.el(
      'div',
      {
        class: 'unregistered-form',
        role: 'group',
        'aria-label':
          sk.type === 'new' ? `New plan entry from ${sk.path}` : `Add ${sk.path} as source`,
        onkeydown: keyPress,
      },
      h.el('div', { class: 'unregistered-fields' }, ...field),
      h.el(
        'div',
        { class: 'unregistered-buttons' },
        h.el('button', {
          type: 'button',
          class: 'button button-muted',
          text: f?.loading ? 'Previewing …' : 'Preview',
          disabled: f?.loading || sk.saves ? true : null,
          onclick: () => previewList(h, d),
        }),
        h.el('button', {
          type: 'button',
          class: 'button button-filled',
          text: sk.saves ? 'Saving …' : 'Save',
          disabled: !f?.can || sk.saves ? true : null,
          title: f?.can ? null : 'Preview first',
          onclick: () => save(h),
        }),
        h.el('button', {
          type: 'button',
          class: 'button button-outline',
          text: 'Cancel',
          onclick: () => {
            s.unreg.form = null;
            h.draw({ focus: `unreg:${sk.type}:${sk.path}` });
          },
        }),
      ),
      f && !f.loading
        ? h.el(
            'div',
            { class: 'unregistered-preview', tabindex: '-1', 'data-focus': 'unregistered-preview', role: 'status' },
            f.error.length
              ? h.el('ul', { class: 'unregistered-error' }, ...f.error.map((t) => h.el('li', { text: t })))
              : h.el('p', {
                  text: `Preview, nothing is saved yet: ${f.changes.length === 1 ? 'one change' : `${f.changes.length} changes`}.`,
                }),
            f.changes.length
              ? h.el(
                  'ul',
                  { class: 'plans-detail-list' },
                  ...f.changes.map((e) =>
                    h.el('li', {
                      text:
                        e.field === '*'
                          ? `${e.id}: new entry "${e.after?.title ?? ''}"`
                          : `${e.id}: ${e.field} changed`,
                    }),
                  ),
                )
              : null,
            (f.warnings ?? []).length
              ? h.el(
                  'ul',
                  { class: 'unregistered-warnings' },
                  ...f.warnings.map((t) => h.el('li', { text: `Warning: ${t}` })),
                )
              : null,
          )
        : null,
    );
  }

  function rowEl(h, d, filePath) {
    const sk = s.unreg.form?.path === filePath ? s.unreg.form : null;
    const isRead = s.show.unreg?.path === filePath;
    const button = (type, text, label) =>
      h.el('button', {
        type: 'button',
        class: 'button-small button-outline',
        text,
        'aria-label': label,
        'aria-expanded': sk?.type === type ? 'true' : 'false',
        'data-focus': `unreg:${type}:${filePath}`,
        onclick: () => newForm(h, d, filePath, type),
      });
    return h.el(
      'li',
      { class: `unregistered-row${sk || isRead ? ' read-selected' : ''}` },
      h.el(
        'div',
        { class: 'plans-source' },
        h.el('code', { text: filePath }),
        h.el('button', {
          type: 'button',
          class: 'button-small button-outline',
          text: isRead ? 'Reading' : 'Read',
          'aria-pressed': isRead ? 'true' : 'false',
          'aria-label': `Read ${filePath}`,
          'data-focus': `unreg:read:${filePath}`,
          onclick: () => {
            if (isRead) {
              delete s.show.unreg;
              h.draw({ focus: `unreg:read:${filePath}` });
            } else {
              s.show.unreg = null;
              openOnes(h, 'unreg', filePath, null, { back: false });
            }
          },
        }),
        button('new', 'New entry', `New plan entry with ${filePath} as source`),
        button('source', 'Add as source', `Add ${filePath} as source on a plan entry`),
        h.copyButton(filePath, `Copy path ${filePath}`),
      ),
      sk ? formEl(h, d, sk) : null,
      isRead ? viewEl(h, 'unreg') : null,
    );
  }

  /**
   * The Unregistered box below the list (only on the Plan entries surface). Closed by default, with the count visible. Its
   * row is there while the check runs, and stays when the check fails.
   */
  function unregisteredBox(h, d) {
    const u = s.unreg;
    // PC-3: the entries for "Add to queue" opened from the cleanup panel (QueuePlanToTask.open).
    attach(h, d);
    if (u.version !== (d.changed ?? null) && !u.fetching) getUnregistered(h, d.changed ?? null);
    const list = u.data?.unregistered ?? [];
    const count = u.data ? list.length : null;
    // A failed check is said first: an older answer under it may be wrong, also when it was "none".
    const title = u.error
      ? `Unregistered: could not check${count ? `, ${count} last time` : ''}`
      : count == null
        ? 'Unregistered: checking …'
        : count === 0
          ? 'Unregistered: none, all documents have a plan entry'
          : `Unregistered: ${count} ${count === 1 ? 'document' : 'documents'} without a plan entry`;
    const none = count === 0 && !u.error;
    const open = u.open && !none;
    // UXD-6: no permanent line. The box goes away when the check finds nothing, unless Tools > Unregistered docs asked
    // for it this visit (then "none" is an answer).
    if (none && !u.asked) return null;
    return h.el(
      'section',
      { class: `unregistered${count ? ' has-unregistered' : ''}`, 'aria-label': 'Unregistered documents' },
      h.el(
        'h2',
        { class: 'unregistered-title' },
        h.el(
          'button',
          {
            type: 'button',
            class: 'unregistered-toggle',
            'aria-expanded': open ? 'true' : 'false',
            'aria-controls': 'unregistered-content',
            disabled: none ? true : null,
            'data-focus': 'unregistered-toggle',
            onclick: () => {
              u.open = !u.open;
              setFlag(BOX_STORAGE, u.open);
              h.draw({ focus: 'unregistered-toggle' });
            },
          },
          h.el('span', { class: 'unregistered-arrow fold-chevron', 'aria-hidden': 'true' }),
          // The count is in the text (never only as color).
          h.el('span', { text: title }),
        ),
      ),
      open
        ? h.el(
            'div',
            { id: 'unregistered-content', class: 'unregistered-content' },
            h.el('p', {
              class: 'plans-help',
              text:
                'Documents in the document folders that no plan entry points to (ravenseat plan check). Make a new entry, or add the document as source on an existing entry.',
            }),
            u.error ? h.el('p', { class: 'read-error', role: 'alert', text: u.error }) : null,
            ...(u.data?.groups ?? []).map((g) =>
              h.el(
                'div',
                { class: 'unregistered-group' },
                h.el('h3', {
                  class: 'plans-cell-title',
                  text: `${g.text} (${g.paths.length})`,
                }),
                h.el('ul', { class: 'unregistered-list' }, ...g.paths.map((filePath) => rowEl(h, d, filePath))),
              ),
            ),
          )
        : null,
    );
  }

  // ---- "Add to queue": a plan entry becomes a PROPOSED task (PC-3, owner 10.12) ----
  // The form opens as a dialog over the room (the guard dialog's frame, .guard.bulk), from the entry's Documents tab
  // ("Add to queue") and from a cleanup row ("Add as task", plans/cleanup.js; plans.js cleanupHelp.addTask). It is
  // prefilled from the entry (prefill); Preview sends POST /api/plan-to-task with dry: true (`ravenseat add --dry`, every
  // check, nothing written), and "Add to queue" sends the same form with `expect` = the queue's version from the preview,
  // so a queue changed meanwhile asks for a new preview. The task is always a proposal: it starts when approved.
  const TASK_CLASSES = Object.freeze(['K', 'D', 'D+', 'U']);
  const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
  const DOMAIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
  const TITLE_MAX = 160;
  // h (readHelp) and the plans data from the last drawing, so open(id) from the cleanup panel finds the entry.
  const pt = { h: null, data: null, form: null, background: null, box: null };

  /** A task id from the plan entry id: PL-FINDING-12 → FINDING-12 (the dry preview says if it is taken). */
  function suggestId(planId) {
    const id = String(planId ?? '')
      .replace(/^PL-/, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[^A-Za-z0-9]+/, '')
      .replace(/-+$/, '')
      .slice(0, 41);
    return id || 'TASK-1';
  }

  /** The mission text from the entry: title, summary, where it came from, and its sources under "Read also". */
  function missionFrom(p) {
    const sources = (Array.isArray(p?.sources) ? p.sources : [])
      .filter((k) => k?.path)
      .map((k) => (k.anchor ? `${k.path}#${k.anchor}` : k.path));
    return [
      p?.title ? String(p.title).trim() : null,
      p?.summary ? String(p.summary).trim() : null,
      `From plan entry ${p?.id ?? '?'}.`,
      // "Read also" names the paths on purpose, so the ownership check does not read them as files to change.
      sources.length ? `Read also: ${sources.join(', ')}` : null,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  /** The form's first values from a plan entry (pure; on window.QueuePlanToTask for the tests). */
  function prefill(p) {
    const files = Array.isArray(p?.finding?.files) ? p.finding.files.filter((x) => typeof x === 'string') : [];
    return {
      id: suggestId(p?.id),
      title: String(p?.title ?? '').trim().slice(0, TITLE_MAX),
      class: 'K',
      domain: DOMAIN.test(String(p?.project ?? '')) ? String(p.project) : 'general',
      files: files.join(', '),
      mission: missionFrom(p),
    };
  }

  /** What the board checks before it asks the server (the server checks the same and more). */
  function localErrors(field) {
    const error = [];
    if (!TASK_ID.test(String(field.id ?? '').trim()))
      error.push('Id: letters, digits, dot, dash or underscore, up to 41, starting with a letter or digit.');
    if (!String(field.title ?? '').trim()) error.push('Title is missing.');
    else if (String(field.title).trim().length > TITLE_MAX) error.push(`Title is over ${TITLE_MAX} characters.`);
    if (!TASK_CLASSES.includes(field.class)) error.push(`Class must be one of ${TASK_CLASSES.join(', ')}.`);
    if (!DOMAIN.test(String(field.domain ?? '').trim())) error.push('Domain: one short word.');
    if (!String(field.mission ?? '').trim()) error.push('Mission is missing.');
    return error;
  }

  /** The body for POST /api/plan-to-task (the preview adds dry: true, the save adds expect). */
  function formBody(plan, field, extra = {}) {
    return {
      plan,
      form: {
        id: String(field.id ?? '').trim(),
        title: String(field.title ?? '').trim(),
        class: field.class,
        domain: String(field.domain ?? '').trim(),
        mission: String(field.mission ?? ''),
        files: String(field.files ?? ''),
      },
      ...extra,
    };
  }

  /** A small element builder for the dialog (it lives outside the room, so it does not wait for the room's h.el). */
  function mk(tag, attr, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k === 'value') e.value = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) if (c != null && c !== false) e.append(c);
    return e;
  }

  function frame() {
    if (pt.background?.isConnected) return;
    pt.box = mk('div', {
      class: 'guard bulk plans-to-task',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'plans-to-task-heading',
      'aria-describedby': 'plans-to-task-explanation',
      onkeydown: (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeTask();
        } else window.QueueA11y?.trapKey?.(e, pt.box);
      },
    });
    pt.background = mk('div', { class: 'guard-background plans-to-task-background' }, pt.box);
    pt.background.hidden = true;
    pt.background.addEventListener('click', (e) => {
      if (e.target === pt.background) closeTask();
    });
    document.body.append(pt.background);
  }

  /**
   * Opens the form for plan entry `id`. `opts.entry` is the entry when the caller has it (the Documents tab); otherwise
   * it is looked up in the plans data from the last drawing. `opts.done` runs after a save (the cleanup panel reloads).
   */
  function openTask(id, opts = {}) {
    const entry = opts.entry ?? (pt.data?.entries ?? []).find((p) => p.id === id) ?? { id };
    frame();
    pt.form = {
      plan: String(id),
      title: entry.title ?? '',
      field: prefill(entry),
      preview: null,
      saves: false,
      from: document.activeElement,
      done: typeof opts.done === 'function' ? opts.done : null,
    };
    pt.background.hidden = false;
    renderTask({ focus: 'title' });
  }

  function closeTask() {
    const from = pt.form?.from;
    pt.form = null;
    if (pt.background) pt.background.hidden = true;
    pt.box?.replaceChildren();
    if (from?.isConnected) from.focus();
  }

  const message = (text, error = false) => {
    if (pt.h?.message) pt.h.message(text, error);
  };

  async function previewTask() {
    const f = pt.form;
    if (!f || f.saves) return;
    const error = localErrors(f.field);
    if (error.length) {
      f.preview = { error, warnings: [], added: [], tasks: [], can: false };
      renderTask({ focus: 'preview' });
      return;
    }
    f.preview = { loading: true };
    renderTask({ focus: 'preview-button' });
    let answer;
    try {
      answer = await postJson('/api/plan-to-task', formBody(f.plan, f.field, { dry: true }));
    } catch (e) {
      answer = { error: [e.message], warnings: [], can: false };
    }
    if (pt.form !== f) return;
    f.preview = {
      changed: answer?.changed ?? null,
      added: Array.isArray(answer?.added) ? answer.added : [],
      tasks: Array.isArray(answer?.tasks) ? answer.tasks : [],
      warnings: Array.isArray(answer?.warnings) ? answer.warnings : [],
      error: Array.isArray(answer?.error) ? answer.error : [],
      can: answer?.can === true,
    };
    renderTask({ focus: 'preview' });
  }

  async function saveTask() {
    const f = pt.form;
    if (!f?.preview?.can || f.saves) return;
    f.saves = true;
    renderTask({ focus: 'save' });
    let answer;
    try {
      answer = await postJson('/api/plan-to-task', formBody(f.plan, f.field, { expect: f.preview.changed ?? null }));
    } catch (e) {
      f.saves = false;
      const outdated = e.answer?.outdated === true;
      f.preview = {
        ...f.preview,
        error: [outdated ? 'The queue has changed since the preview. Preview again.' : `Not added: ${e.message}`],
        can: false,
      };
      if (pt.form === f) renderTask({ focus: 'preview' });
      return;
    }
    closeTask();
    message(answer?.message ?? `Added ${f.field.id} as a proposed task.`);
    if (f.done) await f.done(answer);
    if (pt.h?.get) {
      await pt.h.get(true);
      pt.h.draw?.();
    }
  }

  /** One field: the label over the control, with an optional help line (the bulk dialog's .field). */
  function fieldRow(name, label, control, help) {
    const id = `plans-to-task-${name}`;
    control.id = id;
    control.setAttribute('data-focus', `task-${name}`);
    if (help) control.setAttribute('aria-describedby', `${id}-help`);
    const edit = (e) => {
      pt.form.field[name] = e.target.value;
      if (pt.form.preview && !pt.form.preview.loading) {
        pt.form.preview = null;
        renderTask({ focus: name, keepCaret: e.target });
      }
    };
    control.addEventListener(control.tagName === 'SELECT' ? 'change' : 'input', edit);
    return mk(
      'div',
      { class: 'field' },
      mk('label', { for: id, text: label }),
      control,
      help ? mk('p', { id: `${id}-help`, class: 'field-help', text: help }) : null,
    );
  }

  function taskPreviewEl(f) {
    const p = f.preview;
    if (!p) return mk('div', { class: 'bulk-preview', 'aria-live': 'polite' });
    if (p.loading)
      return mk(
        'div',
        { class: 'bulk-preview', 'aria-live': 'polite', tabindex: '-1', 'data-focus': 'task-preview' },
        mk('p', { text: 'Previewing …' }),
      );
    const task = p.tasks.find((x) => x.id === f.field.id.trim()) ?? p.tasks[0] ?? null;
    const row = p.added.find((x) => x.id === task?.id) ?? p.added[0] ?? null;
    const status = row?.status === 'waiting' ? 'waiting (your auto-accept rules approve it)' : (row?.status ?? 'proposed');
    return mk(
      'div',
      { class: 'bulk-preview', 'aria-live': 'polite', tabindex: '-1', 'data-focus': 'task-preview' },
      p.error.length
        ? mk('ul', { class: 'guard-list bulk-stop' }, p.error.map((x) => mk('li', { text: x })))
        : mk('p', {
            class: 'bulk-summary',
            text: `Preview, nothing is added yet: ${task?.id ?? f.field.id} for ${f.plan}, as ${status}.`,
          }),
      task && !p.error.length
        ? mk('p', {
            class: 'bulk-count',
            text:
              `Class ${task.class}, domain ${task.domain}` +
              (task.project ? `, project ${task.project}` : '') +
              (task.owned_files?.length ? `, ${task.owned_files.length} owned file${task.owned_files.length === 1 ? '' : 's'}` : ', no owned files'),
          })
        : null,
      p.warnings.length
        ? mk('ul', { class: 'guard-list guard-info' }, p.warnings.map((x) => mk('li', { text: `Warning: ${x}` })))
        : null,
    );
  }

  /** Draws the dialog from pt.form and puts the focus back where it was (a field keeps its caret). */
  function renderTask({ focus = null, keepCaret = null } = {}) {
    const f = pt.form;
    if (!f || !pt.box) return;
    const caret = keepCaret && typeof keepCaret.selectionStart === 'number' ? keepCaret.selectionStart : null;
    const v = f.field;
    const p = f.preview;
    pt.box.replaceChildren(
      mk('h2', { id: 'plans-to-task-heading', text: `Add to queue: ${f.plan}` }),
      mk('p', {
        id: 'plans-to-task-explanation',
        class: 'bulk-explanation',
        text: `A task for ${f.title ? `"${f.title}"` : f.plan}, linked to the plan entry. It is added as a proposal: nothing starts until you approve it. Preview first; nothing is saved before "Add to queue".`,
      }),
      fieldRow('title', 'Title', mk('input', { type: 'text', value: v.title, maxlength: String(TITLE_MAX), autocomplete: 'off' })),
      fieldRow('id', 'Task id', mk('input', { type: 'text', value: v.id, maxlength: '41', autocomplete: 'off' }), 'Suggested from the plan entry; the preview says if it is taken.'),
      fieldRow(
        'class',
        'Class',
        mk('select', {}, TASK_CLASSES.map((c) => mk('option', { value: c, selected: v.class === c, text: c }))),
        'K for code, D or D+ for database work, U for a read-only investigation.',
      ),
      fieldRow('domain', 'Domain', mk('input', { type: 'text', value: v.domain, maxlength: '41', autocomplete: 'off' })),
      fieldRow(
        'files',
        'Owned files (optional)',
        mk('input', { type: 'text', value: v.files, autocomplete: 'off' }),
        'Repo-relative paths, separated by commas. The track may change only these.',
      ),
      fieldRow('mission', 'Mission', mk('textarea', { class: 'plans-triage-input', rows: '8', value: v.mission })),
      taskPreviewEl(f),
      mk(
        'div',
        { class: 'guard-buttons' },
        mk('button', { type: 'button', class: 'button button-outline', text: 'Cancel', title: 'Close without adding anything (Esc)', onclick: closeTask }),
        mk('button', {
          type: 'button',
          class: 'button button-muted',
          text: p?.loading ? 'Previewing …' : 'Preview',
          disabled: p?.loading || f.saves,
          'data-focus': 'task-preview-button',
          onclick: previewTask,
        }),
        mk('button', {
          type: 'button',
          class: 'button button-filled',
          text: f.saves ? 'Adding …' : 'Add to queue',
          disabled: !p?.can || f.saves,
          title: p?.can ? null : 'Preview first',
          'data-focus': 'task-save',
          onclick: saveTask,
        }),
      ),
    );
    const target = focus ? pt.box.querySelector(`[data-focus="${escapeAttr(`task-${focus}`)}"]`) : null;
    if (target && !target.disabled) {
      target.focus();
      if (caret != null && typeof target.setSelectionRange === 'function') target.setSelectionRange(caret, caret);
    } else if (focus) pt.box.querySelector('[data-focus="task-preview"]')?.focus();
  }

  /**
   * The "Add to queue" button on an entry. UXD-6: `primary` is the one filled button on a plan page and in the detail
   * panel; it opens the same dialog. The room's helpers and data are attached first, so the dialog refreshes the room.
   */
  function addButton(h, p, { primary = false, d = null } = {}) {
    if (primary) attach(h, d);
    return h.el('button', {
      type: 'button',
      class: primary ? 'button button-filled plans-to-task-open' : 'button-small button-outline plans-to-task-open',
      'data-focus': primary ? `add-to-queue:${p.id}` : null,
      text: 'Add to queue',
      'aria-label': `Add to queue: a proposed task for ${p.id}`,
      'aria-haspopup': 'dialog',
      title: 'Add a task for this plan entry to the queue, as a proposal you approve',
      onclick: () => openTask(p.id, { entry: p }),
    });
  }

  /** The room's helpers and plans data, kept for a form opened from outside the Documents tab (the cleanup panel). */
  function attach(h, d) {
    if (h) pt.h = h;
    if (d) pt.data = d;
  }

  window.QueuePlanToTask = {
    open: openTask,
    close: closeTask,
    preview: previewTask,
    save: saveTask,
    attach,
    prefill,
    suggestId,
    missionFrom,
    localErrors,
    formBody,
    addButton,
    TASK_CLASSES,
  };
  /** Tools > Unregistered docs (UXD-6): the box shows (and opens when there is something in it) on the next drawing. */
  function openUnregistered() {
    s.unreg.asked = true;
    s.unreg.open = true;
    setFlag(BOX_STORAGE, true);
  }

  window.QueuePlanRead = { sourceTab, unregisteredBox, planDocument, openUnregistered };
})();
