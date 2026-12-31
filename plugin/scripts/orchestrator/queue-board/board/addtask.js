// board/addtask.js: "Add task" in the board's top bar (ECO-6, owner 17.12).
//
// The board could edit a task but not make one (only a plan entry's "Add to queue" could). This is one button beside
// the search that opens a small form: title, description, project, files and what it waits on (and, when another coding
// client is installed or used, the client, with the class for that client's task). It writes through the same server
// action as the plan's Add to queue dialog (POST /api/plan-to-task, api/planEdits.mjs), only without a plan: first the
// dry run (`ravenseat add --dry`, every check, nothing written), then the save with `expect` = the queue's version from
// that dry run. So it is no new write path. Unlike a plan entry's task (a proposal), this is the owner's own action on
// the keyed board, so the task is added as waiting (the server leaves out --proposed when there is no plan).
//
// States: empty (no title yet: Add is off and says why), saving ("Adding …", the fields locked), error (the server's
// or the form's reasons in a list, the form kept), done (the dialog closes, the board's message line says what was added).
//
// A classic script in the board's shared scope, so everything is inside this function: window.QueueAddTask is the one
// name it adds (the tests use create() with their own post()). Its waitsOn and invalidFields serve the Edit form too.
(function (root) {
  'use strict';
  if (!root) return;

  const TITLE_MAX = 160;
  const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
  const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;

  /** A task id from the title: "Fix the login bug" → FIX-THE-LOGIN-BUG, made unique against `taken` (-2, -3 …). */
  function suggestId(title, taken = []) {
    const base =
      String(title ?? '')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 36)
        .replace(/-+$/, '') || 'TASK';
    const used = new Set([...taken].map((x) => String(x).toUpperCase()));
    if (!used.has(base) && base !== 'TASK') return base;
    for (let n = base === 'TASK' ? 1 : 2; n < 10000; n += 1) if (!used.has(`${base}-${n}`)) return `${base}-${n}`;
    return `${base}-${Date.now() % 100000}`;
  }

  /** What the form checks before it asks the server (the server checks the same and more). */
  function localErrors(field) {
    const error = [];
    const title = String(field?.title ?? '').trim();
    if (!title) error.push('Title is missing.');
    else if (title.length > TITLE_MAX) error.push(`Title is over ${TITLE_MAX} characters.`);
    const project = String(field?.project ?? '').trim();
    if (project && !PROJECT.test(project)) error.push('Project: one short word (letters, digits, dot, dash or underscore).');
    return error;
  }

  /** The id of the form's error list (the fields' aria-describedby while one is invalid). */
  const ERROR_ID = 'add-task-error';

  /**
   * Which fields the errors are about (pure), by the word a line starts with, or by the queue's own name for the field
   * (owned_files, depends_on). An error about none of them marks no field (it still shows in the list).
   */
  function invalidFields(errors) {
    const text = (Array.isArray(errors) ? errors : []).map(String).join('\n');
    return {
      title: /^title\b/im.test(text),
      project: /^project\b/im.test(text),
      files: /^files\b|\bowned_files\b/im.test(text),
      waits: /^waits on\b|\bdepends_on\b/im.test(text),
    };
  }

  /**
   * The body for POST /api/plan-to-task without a plan (the dry run adds dry: true, the save adds expect). The
   * description is the mission; without one the title is. The project is also the domain (general without one).
   * The class is K, unless another client than the default is chosen: that one may only take some classes. With a task type
   * no class is sent: the type brings its own.
   */
  function body(field, taken = [], extra = {}) {
    const title = String(field?.title ?? '').trim();
    const project = String(field?.project ?? '').trim();
    const description = String(field?.description ?? '').trim();
    const client = String(field?.client ?? '');
    const id = TASK_ID.test(String(field?.id ?? '')) ? String(field.id) : suggestId(title, taken);
    return {
      plan: null,
      form: {
        id,
        title,
        ...(field?.type ? { type: String(field.type) } : { class: client ? String(field.class || 'K') : 'K' }),
        domain: project || 'general',
        ...(project ? { project } : {}),
        ...(client ? { client } : {}),
        mission: description || title,
        files: String(field?.files ?? ''),
        ...(field?.waits?.length ? { depends_on: [...field.waits] } : {}),
      },
      ...extra,
    };
  }

  function mk(doc, tag, attr, ...children) {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attr ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = String(v);
      else if (k === 'text') e.textContent = String(v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) if (c != null && c !== false) e.append(c);
    return e;
  }

  /** How many tasks the "Waits on" search shows. */
  const WAITS_SHOWN = 8;

  /** The open tasks whose id or title has every word of the search (pure), an id that starts with it first. */
  function waitsMatches(tasks, text, without = []) {
    const words = String(text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const starts = (k) => String(k.id).toLowerCase().startsWith(words[0]);
    return tasks
      .filter((k) => k?.id && !without.includes(k.id) && !['done', 'cancelled'].includes(k.status))
      .filter((k) => words.every((w) => `${k.id} ${k.title ?? ''}`.toLowerCase().includes(w)))
      .sort((a, b) => starts(b) - starts(a));
  }

  /**
   * The "Waits on" choice of Add task and Edit: a search, the tasks that match as buttons, and the chosen ones with
   * Remove. Enter takes the first match, Esc empties the search. `o`: id, value (ids), text (what the search has),
   * tasks() (cards: id, title, status), self (the task itself), changed(ids, text).
   * value() has a text left in the search as an id, so the server says so when no task has it.
   */
  function waitsOn(o) {
    const doc = o.document ?? root.document;
    const tasks = () => o.tasks?.() ?? [];
    let chosen = [...(o.value ?? [])];
    let locked = false;
    const helpId = `${o.id}-help`;
    const search = mk(doc, 'input', { id: o.id, type: 'text', autocomplete: 'off', 'aria-describedby': helpId });
    search.value = o.text ?? '';
    const status = mk(doc, 'p', { class: 'field-help waits-status', 'aria-live': 'polite' });
    const found = mk(doc, 'ul', { class: 'waits-list', 'aria-label': 'Tasks that match' });
    const list = mk(doc, 'ul', { class: 'waits-list', 'aria-label': 'Waits on' });
    const typed = () => search.value.trim();
    const matches = () => waitsMatches(tasks(), typed(), [o.self, ...chosen]);
    const named = (id) => tasks().find((k) => String(k?.id).toLowerCase() === id.toLowerCase());

    function draw(said) {
      const hits = matches();
      found.replaceChildren(
        ...hits.slice(0, WAITS_SHOWN).map((k) =>
          mk(doc, 'li', {}, mk(doc, 'button', { type: 'button', class: 'option-item', disabled: locked, text: `${k.id} ${k.title ?? ''}`.trim(), onclick: () => take(k.id) })),
        ),
      );
      found.hidden = !hits.length;
      list.replaceChildren(
        ...chosen.map((id) =>
          mk(
            doc,
            'li',
            {},
            mk(doc, 'span', { text: `${id} ${named(id)?.title ?? '(not on the board)'}` }),
            mk(doc, 'button', { type: 'button', class: 'button button-outline button-small', disabled: locked, text: 'Remove', 'aria-label': `Remove ${id}`, onclick: () => drop(id) }),
          ),
        ),
      );
      list.hidden = !chosen.length;
      const more = hits.length > WAITS_SHOWN ? `, the first ${WAITS_SHOWN} shown` : '';
      status.textContent = said ?? (!typed() ? '' : hits.length ? `${hits.length} open ${hits.length === 1 ? 'task matches' : 'tasks match'}${more}.` : 'No open task matches.');
    }
    function changed(said) {
      draw(said);
      o.changed?.([...chosen], search.value);
    }
    function take(id) {
      chosen.push(id);
      search.value = '';
      changed(`Waits on ${id}.`);
      search.focus();
    }
    function drop(id) {
      chosen = chosen.filter((x) => x !== id);
      changed(`${id} removed.`);
      search.focus();
    }
    search.addEventListener('input', () => changed());
    search.addEventListener('keydown', (e) => {
      if (!typed() || !['Enter', 'Escape'].includes(e.key)) return;
      e.preventDefault(); // Enter would send the form
      e.stopPropagation(); // Esc would close it
      if (e.key === 'Escape') {
        search.value = '';
        changed();
        return;
      }
      const hits = matches();
      const first = hits.find((k) => k.id.toLowerCase() === typed().toLowerCase()) ?? hits[0];
      if (first) take(first.id);
    });
    draw();
    return {
      field: mk(
        doc,
        'div',
        { class: 'field waits' },
        mk(doc, 'label', { for: o.id, text: 'Waits on (optional)' }),
        search,
        mk(doc, 'p', { id: helpId, class: 'field-help', text: 'Search by id or title. The task starts when these are done.' }),
        status,
        found,
        list,
      ),
      control: search,
      value: () => (typed() ? [...new Set([...chosen, named(typed())?.id ?? typed()])] : [...chosen]),
      lock(on) {
        if (locked === on) return;
        locked = on;
        search.disabled = on;
        draw();
      },
    };
  }

  /** Marks a field invalid and points it at the errors, or takes that away; its help text stays. */
  function markInvalid(control, on, errorId, helpId = null) {
    if (on) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute?.('aria-invalid');
    const describedBy = [helpId, on ? errorId : null].filter(Boolean).join(' ');
    if (describedBy) control.setAttribute('aria-describedby', describedBy);
    else control.removeAttribute?.('aria-describedby');
  }

  /**
   * The form. `o.post(path, body)` resolves the server's answer or throws an Error with `.answer` (board/api.js api()).
   * `o.ids()` and `o.projects()` give the queue's task ids (for a free id) and projects (the suggestions), `o.tasks()`
   * the cards for "Waits on". `o.done(answer)`
   * runs after a save. `o.clientField(options)` makes the client choice (board/clients.js) and `o.classes` are the
   * classes offered with another client; without them the form has neither. `o.typeField(options)` makes the choice of a
   * task type (board/taskTypes.js), null when there is none to choose. Returns { el, state(), submit(), field }.
   */
  function create(o = {}) {
    const doc = o.document ?? root.document;
    const ids = () => (typeof o.ids === 'function' ? o.ids() : []);
    const projects = () => (typeof o.projects === 'function' ? o.projects() : []);

    const title = mk(doc, 'input', { id: 'add-task-title', type: 'text', maxlength: String(TITLE_MAX), autocomplete: 'off', 'aria-required': 'true' });
    const description = mk(doc, 'textarea', { id: 'add-task-description', rows: '4' });
    const listId = 'add-task-projects';
    const project = mk(doc, 'input', { id: 'add-task-project', type: 'text', list: listId, autocomplete: 'off', 'aria-describedby': 'add-task-project-help' });
    const list = mk(doc, 'datalist', { id: listId });
    const files = mk(doc, 'textarea', { id: 'add-task-files', rows: '3', spellcheck: 'false', 'aria-describedby': 'add-task-files-help' });
    const waits = waitsOn({ document: doc, id: 'add-task-waits', tasks: o.tasks, changed: () => fromInputs() });
    const errorBox = mk(doc, 'ul', { id: ERROR_ID, class: 'guard-list bulk-stop add-task-error', role: 'alert', hidden: true });
    const hint = mk(doc, 'p', { class: 'field-help add-task-hint', 'aria-live': 'polite', tabindex: '-1' });
    const add = mk(doc, 'button', { type: 'submit', class: 'button button-filled add-task-save' });
    const cancel = mk(doc, 'button', { type: 'button', class: 'button button-outline add-task-cancel', text: 'Cancel', onclick: () => o.cancel?.() });

    const row = (label, control, help) =>
      mk(
        doc,
        'div',
        { class: 'field' },
        mk(doc, 'label', { for: control.id, text: label }),
        control,
        help ? mk(doc, 'p', { id: `${control.id}-help`, class: 'field-help', text: help }) : null,
      );

    // The class shows only with another client: for the default one a new task is class K, as before.
    const klass = mk(
      doc,
      'select',
      { id: 'add-task-class' },
      (o.classes ?? []).map((c) => mk(doc, 'option', { value: c.value, text: c.text })),
    );
    const klassRow = row('Class', klass);
    klassRow.hidden = true;
    let typed = ''; // the chosen task type: it brings the class, so the class is not asked for
    const type = o.typeField?.({
      id: 'add-task-type',
      none: 'None, or the one that fits its files and labels',
      changed: (value, base) => {
        typed = value;
        if (base) klass.value = base; // what the client is asked if it can take
        klassRow.hidden = Boolean(typed) || !client?.value();
        client?.explain();
        fromInputs();
      },
    });
    const client = o.clientField?.({
      id: 'add-task-client',
      klass: () => klass.value,
      changed: (value) => {
        klassRow.hidden = Boolean(typed) || !value;
        fromInputs();
      },
    });
    klass.addEventListener('change', () => {
      client?.explain();
      fromInputs();
    });

    const el = mk(
      doc,
      'form',
      { class: 'add-task-form', 'aria-labelledby': 'add-task-heading', novalidate: true },
      mk(doc, 'h2', { id: 'add-task-heading', text: 'Add task' }),
      mk(doc, 'p', {
        id: 'add-task-explanation',
        text: 'A new task, added to the queue as waiting: it starts when its turn comes, like any approved task.',
      }),
      row('Title', title),
      row('Description (optional)', description),
      row('Project (optional)', project, 'One short word; empty is no project.'),
      list,
      row('Files it may change (optional)', files, 'One path per line. A folder ends with a slash.'),
      waits.field,
      type?.field,
      ...(client ? [client.field, klassRow] : []),
      errorBox,
      hint,
      mk(doc, 'div', { class: 'guard-buttons' }, cancel, add),
    );

    const f = flow({ ...o, ids, changed: () => draw() });
    let shown = null; // the phase drawn last (focusAfter)

    function draw() {
      const v = view(f.state());
      const was = shown;
      shown = f.state().phase;
      for (const c of [title, description, project, files, klass]) c.disabled = v.locked;
      waits.lock(v.locked);
      client?.lock(v.locked);
      if (type) type.select.disabled = v.locked;
      add.disabled = v.addDisabled;
      add.textContent = v.addText;
      el.setAttribute('aria-busy', v.busy ? 'true' : 'false');
      hint.textContent = v.hint;
      errorBox.replaceChildren(...v.error.map((x) => mk(doc, 'li', { text: x })));
      errorBox.hidden = !v.error.length;
      // cicd-RV91 L2: the field an error is about is marked invalid and points at the error list, so a screen reader
      // names the field with the error.
      const bad = invalidFields(v.error);
      const controls = { title, project, files, waits: waits.control };
      for (const [name, control] of Object.entries(controls)) markInvalid(control, bad[name], ERROR_ID, name === 'title' ? null : `add-task-${name}-help`);
      // The fields are disabled while saving, which drops the focus out of the dialog (Esc and the focus trap would
      // stop working): the hint line holds it while saving. A failed save gives it to the field that is wrong, or the title.
      const to = focusAfter(was, shown);
      if (to === 'hint') hint.focus();
      else if (to === 'title') (controls[Object.keys(controls).find((name) => bad[name])] ?? title).focus();
    }

    const fromInputs = () =>
      f.input({
        title: title.value,
        description: description.value,
        project: project.value,
        files: files.value,
        waits: waits.value(),
        client: client?.value(),
        class: klass.value,
        type: typed,
      });
    for (const c of [title, description, project, files]) c.addEventListener('input', fromInputs);

    const submit = () => {
      fromInputs();
      return f.submit();
    };
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      submit();
    });

    // The project suggestions: the projects the queue already has.
    list.replaceChildren(...projectList(projects()).map((p) => mk(doc, 'option', { value: p })));
    draw();
    return { el, submit, state: f.state, title, description, project, files, waits };
  }

  /** The queue's projects for the suggestions: each once, sorted. */
  const projectList = (xs) => [...new Set((Array.isArray(xs) ? xs : []).filter(Boolean).map(String))].sort();

  /**
   * What the form shows in a state (pure): empty (Add off, "Write a title first."), ready, saving ("Adding …", the
   * fields locked, aria-busy), error (the reasons in a list) and done.
   */
  function view(s) {
    const saving = s?.phase === 'saving';
    const error = Array.isArray(s?.error) ? [...s.error] : [];
    return {
      locked: saving,
      busy: saving,
      addDisabled: saving || s?.phase === 'empty',
      addText: saving ? 'Adding …' : 'Add task',
      // One message at a time: an error (Enter on an empty title) replaces the hint.
      hint: error.length ? '' : s?.phase === 'empty' ? 'Write a title first.' : saving ? 'Checking and adding the task …' : '',
      error,
    };
  }

  /**
   * Where the focus goes after a redraw (pure): 'hint' when saving starts (the disabled fields lose it), 'title' when a
   * save ends without success (empty or error), null otherwise (done closes the dialog; typing keeps it where it is).
   */
  function focusAfter(was, now) {
    if (now === 'saving' && was !== 'saving') return 'hint';
    if (was === 'saving' && (now === 'error' || now === 'empty' || now === 'ready')) return 'title';
    return null;
  }

  /**
   * The form's states and its two calls, without the DOM (pure apart from `o.post`). input(field) takes the fields,
   * submit() runs the dry run and the save through POST /api/plan-to-task. `o.changed()` runs after every state change.
   */
  function flow(o = {}) {
    const ids = () => (typeof o.ids === 'function' ? o.ids() : []);
    const s = { phase: 'empty', error: [], field: { title: '', description: '', project: '', files: '', waits: [], client: '', class: '', type: '' } };
    const changed = () => o.changed?.();
    const state = () => ({ phase: s.phase, error: [...s.error], field: { ...s.field } });

    function input(field) {
      for (const k of Object.keys(s.field)) s.field[k] = k === 'waits' ? [...(field?.waits ?? [])] : String(field?.[k] ?? '');
      if (s.phase !== 'saving') {
        s.phase = s.field.title.trim() ? 'ready' : 'empty';
        s.error = [];
      }
      changed();
    }

    async function submit() {
      if (s.phase === 'saving') return null;
      const local = localErrors(s.field);
      if (local.length) {
        s.phase = s.field.title.trim() ? 'error' : 'empty';
        s.error = local;
        changed();
        return null;
      }
      s.phase = 'saving';
      s.error = [];
      changed();
      let taken = ids();
      const failed = (lines) => {
        s.phase = 'error';
        s.error = lines.length ? lines : ['Not added.'];
        changed();
        return null;
      };
      let preview;
      // An id the board does not show (an archived task) can be taken: the dry run says so, and the next free one is tried.
      for (let round = 0; round < 3; round += 1) {
        try {
          preview = await o.post('/api/plan-to-task', body(s.field, taken, { dry: true }));
        } catch (e) {
          return failed([e?.message ?? 'Not added.']);
        }
        const lines = Array.isArray(preview?.error) ? preview.error.map(String) : [];
        if (preview?.can || !lines.some((x) => /already exists/i.test(x))) break;
        taken = [...taken, body(s.field, taken).form.id];
      }
      if (!preview?.can) return failed(Array.isArray(preview?.error) ? preview.error.map(String) : []);
      let answer;
      try {
        // The same id as the dry run that passed (the same `taken`), so both calls are about one task.
        answer = await o.post('/api/plan-to-task', body(s.field, taken, { expect: preview.changed ?? null }));
      } catch (e) {
        return failed([e?.answer?.outdated ? 'The queue changed meanwhile. Try Add task again.' : `Not added: ${e?.message ?? 'error'}`]);
      }
      s.phase = 'done';
      changed();
      o.done?.(answer);
      return answer;
    }

    return { input, submit, state };
  }

  // ---- The button in the top bar and the dialog (the guard dialog's frame, as the plan's Add to queue) ----
  const ui = { background: null, box: null, from: null };

  function close() {
    if (ui.background) ui.background.hidden = true;
    ui.box?.replaceChildren();
    if (ui.from?.isConnected) ui.from.focus();
    ui.from = null;
  }

  function open() {
    const doc = root.document;
    if (!ui.background?.isConnected) {
      ui.box = mk(doc, 'div', {
        class: 'guard bulk add-task',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'add-task-heading',
        'aria-describedby': 'add-task-explanation',
        onkeydown: (e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
          } else root.QueueA11y?.trapKey?.(e, ui.box);
        },
      });
      ui.background = mk(doc, 'div', { class: 'guard-background add-task-background' }, ui.box);
      ui.background.addEventListener('click', (e) => {
        if (e.target === ui.background) close();
      });
      doc.body.append(ui.background);
    }
    ui.from = doc.activeElement;
    // t, api, message and update are the board's (board/core.js, board/api.js).
    // The cards on the board (t.perId: id → { k, col }, board/api.js indexes()).
    const tasks = () => (typeof t !== 'undefined' && t?.perId instanceof Map ? [...t.perId.values()].map((x) => x?.k) : []);
    const form = create({
      post: (p, b) => api(p, b),
      ids: () => tasks().map((k) => k?.id).filter(Boolean),
      projects: () => tasks().map((k) => k?.project).filter(Boolean),
      tasks,
      typeField, // board/taskTypes.js
      clientField, // board/clients.js; the classes are board/edit.js's
      classes: TASK_CLASSES.map((c) => ({ value: c, text: `${c} ${TASK_CLASS_NAMES[c]}` })),
      cancel: close,
      done: (answer) => {
        close();
        if (typeof message === 'function') message(answer?.message ?? 'Added the task.');
        if (typeof update === 'function') update(true);
      },
    });
    ui.box.replaceChildren(form.el);
    ui.background.hidden = false;
    form.title.focus();
  }

  /** The "Add task" button, put right after the search and Filter (once). */
  function mount(doc = root.document) {
    if (!doc || doc.getElementById('add-task-button')) return null;
    const anchor = doc.getElementById('search-filter');
    if (!anchor) return null;
    const button = mk(doc, 'button', {
      type: 'button',
      id: 'add-task-button',
      class: 'button button-outline add-task-button',
      text: 'Add task',
      title: 'Add a task to the queue',
      'aria-haspopup': 'dialog',
      onclick: open,
    });
    anchor.after(button);
    return button;
  }

  root.QueueAddTask = Object.freeze({ suggestId, localErrors, invalidFields, body, view, focusAfter, flow, projectList, waitsMatches, waitsOn, markInvalid, create, open, close, mount });
  mount();
})(typeof window !== 'undefined' ? window : null);
