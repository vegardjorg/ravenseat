// =============================================================
// edit.js: cancel, decline and edit one task (the detail panel), and the simple markdown for the
// mission text.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- Cancel, decline and edit one task (the detail panel) ----
// Only waiting (also on hold or in the batch queue) and proposed tasks; the server checks again (lib/queueTaskEdit.js)
// and writes with `queue.mjs cancel` or `queue.mjs edit`, both logged, so "Undo" is ready for 30 seconds afterwards.
// A running, picked or review task is never cancelled from the board: the panel shows the CLI command instead.
// The open form lives in t.taskForm ({ id, mode: edit|cancel|decline, values }), so a redraw (polling) keeps it open.
const TASK_EDIT_STATUSES = new Set(['waiting', 'proposed']);
const TASK_CLASSES = ['K', 'D', 'D+', 'U'];
// UX-3, UXD-2: the class picker says what each letter means in plain words; the stored value stays the letter.
const TASK_CLASS_NAMES = Object.freeze({
  K: 'Small',
  D: 'Medium',
  'D+': 'Heavy',
  U: 'Investigation',
});
function taskEditActions(k) {
  if (['running', 'picked', 'review'].includes(k.status))
    return el(
      'p',
      { class: 'none task-cli-hint' },
      'An agent or a person may be working on this task, so it is not cancelled from the board. ',
      cliChip(`ravenseat set ${k.id} cancelled --remark "<why>"`),
    );
  const mark = k.saving ? el('p', { class: 'none task-saving saving-mark', text: k.saving }) : null;
  if (!TASK_EDIT_STATUSES.has(k.status)) return mark;
  const f = t.taskForm?.id === k.id ? t.taskForm : null;
  const stop = k.status === 'proposed' ? 'decline' : 'cancel';
  const open = (mode) => {
    const draft = `${k.id}|${mode}`; // what a refused save left (saveRefused)
    if (f?.mode === mode) t.taskForm = null;
    else {
      t.taskForm = { id: k.id, mode, values: { ...taskDrafts.get(draft) } };
      taskDrafts.delete(draft);
    }
    drawPanel(true);
    // The form can open far down under a long text: its top goes to the top of the panel, with the focus in its field.
    const field = panel.querySelector(mode === 'edit' ? '#edit-value' : '#cancel-reason');
    field?.focus({ preventScroll: true });
    field?.closest('form')?.scrollIntoView?.({ block: 'start' });
  };
  const parts = [
    el('button', {
      type: 'button',
      class: 'button button-outline',
      text: 'Edit',
      'aria-expanded': String(f?.mode === 'edit'),
      title: 'Change the title, the files, what it waits on, the value, the estimated size, the class, the client, the model, the effort and the description. "Undo" is ready afterwards.',
      onclick: () => open('edit'),
    }),
    el('button', {
      type: 'button',
      // UXD-2: Cancel task has the danger style, so it no longer looks like Edit (Decline is a plain answer to a proposal).
      class: stop === 'decline' ? 'button button-outline' : 'button button-fare',
      text: stop === 'decline' ? 'Decline' : 'Cancel task',
      'aria-expanded': String(f?.mode === stop),
      title:
        stop === 'decline'
          ? 'Decline the proposal: it is cancelled with your reason as a remark. You confirm first.'
          : 'The task is cancelled (status cancelled) with your reason as a remark. You confirm first.',
      onclick: () => open(stop),
    }),
  ];
  if (f?.mode === 'edit') parts.push(editForm(k, f));
  else if (f) parts.push(cancelForm(k, f));
  if (mark) parts.push(mark);
  return parts;
}
/**
 * True when the task form open in the panel holds unsaved changes (QA-1c Q5: the floating panel then stays open on a
 * click outside, panel.js panelKeepsOpen). The Edit form counts as changed when a field the owner touched differs from
 * the task as it is (the values start empty and fill as fields are typed in); Cancel and Decline when a reason is typed.
 * A form for another card than the one shown does not count (it is not on screen).
 */
function taskFormDirty() {
  const f = t.taskForm;
  if (!f || f.id !== t.selected) return false;
  const v = f.values ?? {};
  if (f.mode !== 'edit') return Boolean(String(v.reason ?? '').trim());
  const k = t.perId.get(f.id)?.k;
  if (!k) return false;
  const d = t.details.get(f.id);
  const startDescription = d?.mission && typeof d.description === 'string' ? d.description : '';
  const differs = (value, start) => value != null && String(value) !== String(start ?? '');
  return (
    differs(v.value, k.value) ||
    differs(v.content_min, k.content_min) ||
    differs(v.class, k.class ?? 'K') ||
    differs(v.type, k.type) ||
    differs(v.description, startDescription) ||
    differs(v.model, d?.run?.model) ||
    differs(v.effort, d?.run?.effort) ||
    differs(v.client, d?.run?.client) ||
    differs(v.title, k.title) ||
    differs(v.owned_files, k.owned_files?.join('\n')) ||
    differs(v.depends_on, k.depends_on) ||
    Boolean(v.waitsText?.trim())
  );
}
/** Closes the open form and puts focus back on the button that opened it. */
function closeTaskForm(text) {
  t.taskForm = null;
  drawPanel(true);
  [...panel.querySelectorAll('.actions button')].find((b) => b.textContent === text)?.focus();
}
/** Escape in an open form closes it (and does not close the panel). */
function escapeCloses(form, text) {
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closeTaskForm(text);
  });
}
/**
 * The "Edit" form, from the task as it is. Title, files and waits on go with what the task had when the owner first
 * changed them (`f.start`), so the server can say that someone else changed them meanwhile. `f.error`: why the last save
 * was refused.
 */
function editForm(k, f) {
  const v = f.values;
  const task = { title: k.title ?? '', owned_files: k.owned_files ?? [], depends_on: k.depends_on ?? [] };
  const touch = (name) => ((f.start ??= {})[name] ??= task[name]);
  const keep = (name) => (e) => (v[name] = e.target.value);
  // Value, size and class: `v` holds one only while it differs from what the form was drawn with, so Save never puts
  // back an older value over one the CLI set while the form was open.
  const keepChanged = (name, shown) => (e) => {
    if (e.target.value === shown) {
      delete v[name];
      delete f.start?.[name];
    } else {
      v[name] = e.target.value;
      if (name in task) touch(name);
    }
  };
  const title = el('input', { id: 'edit-title', type: 'text', maxlength: '160', autocomplete: 'off', value: v.title ?? task.title });
  title.addEventListener('input', keepChanged('title', task.title));
  const filesNow = task.owned_files.join('\n');
  const files = el('textarea', { id: 'edit-files', rows: '3', spellcheck: 'false', 'aria-describedby': 'edit-files-help' });
  files.value = v.owned_files ?? filesNow;
  files.addEventListener('input', keepChanged('owned_files', filesNow));
  // board/addtask.js, the same choice as in Add task.
  const waits = globalThis.QueueAddTask?.waitsOn({
    id: 'edit-waits',
    self: k.id,
    value: v.depends_on ?? task.depends_on,
    text: v.waitsText,
    tasks: () => [...t.perId.values()].map((x) => x.k),
    changed: (ids, text) => {
      touch('depends_on');
      v.depends_on = ids;
      v.waitsText = text;
      clearError();
    },
  });
  const value = el('input', {
    id: 'edit-value',
    type: 'number',
    min: '1',
    max: '10',
    step: '1',
    value: v.value ?? String(k.value ?? ''),
  });
  value.addEventListener('input', keepChanged('value', String(k.value ?? '')));
  const content = el('input', {
    id: 'edit-content',
    type: 'number',
    min: '1',
    max: '1000',
    step: '1',
    value: v.content_min ?? String(k.content_min ?? ''),
  });
  content.addEventListener('input', keepChanged('content_min', String(k.content_min ?? '')));
  const klass = el(
    'select',
    { id: 'edit-class' },
    TASK_CLASSES.map((c) => el('option', { value: c, text: `${c} ${TASK_CLASS_NAMES[c]}` })),
  );
  klass.value = v.class ?? k.class ?? 'K';
  klass.addEventListener('change', keepChanged('class', k.class ?? 'K'));
  // A type brings the class it is built on, which can then be changed (as `ravenseat edit --type`).
  const type = typeField({
    id: 'edit-type',
    now: v.type ?? k.type ?? '',
    none: 'None',
    changed: (value, base) => {
      v.type = value;
      if (!base) return;
      klass.value = base;
      klass.dispatchEvent(new Event('change'));
    },
  });
  // The description (2c4, lib/taskDescription.js): the short human summary at the top of the panel. It starts from
  // the task's description as /api/task gave it (the card data does not carry it), so the field waits, disabled,
  // until the details are fetched: saving an empty field before then would remove a description the owner never saw.
  // It is sent only when changed; an emptied field sends "" and removes it. The server trims it and warns over 320.
  const d = t.details.get(k.id);
  const loaded = Boolean(d?.mission);
  const startDescription = loaded && typeof d.description === 'string' ? d.description : '';
  const description = el('textarea', {
    id: 'edit-description',
    rows: '3',
    'aria-describedby': 'edit-description-hint',
    disabled: !loaded,
  });
  description.value = v.description ?? startDescription;
  description.addEventListener('input', keep('description'));
  // Model and effort: "Default" (an empty value) first, then the choices from /api/task's `run`, then a value the task
  // already has that is not among them (another client's model name), so saving never drops it. Like the description
  // they wait until the task is fetched, and only a changed one is sent.
  const run = d?.run ?? null;
  const choice = (name, values) => {
    const set = run?.[name] ?? '';
    const list = ['', ...(values ?? [])];
    // The picked name too: the task can get another one while the form is open.
    for (const x of [set, v[name] ?? '']) if (!list.includes(x)) list.push(x);
    const pick = el(
      'select',
      { id: `edit-${name}`, disabled: !run, 'aria-describedby': 'edit-run-hint' },
      list.map((x) => el('option', { value: x, text: x || 'Default' })),
    );
    pick.value = v[name] ?? set;
    pick.addEventListener('change', keep(name));
    return pick;
  };
  const model = choice('model', run?.models);
  const effort = choice('effort', run?.efforts);
  // CLIENTS-UI-1: hidden unless another client is installed or used; like the model it waits until the task is fetched.
  const client = clientField({
    id: 'edit-client',
    now: v.client ?? run?.client ?? '',
    kept: run?.client ?? '',
    klass: () => klass.value,
    delivery: run?.delivery ?? null,
    disabled: !run,
    changed: (value) => (v.client = value),
  });
  klass.addEventListener('change', client.explain);
  client.field.style.setProperty('flex-basis', '100%'); // a row of its own: the reason under it can be long
  const error = f.error ? el('p', { id: 'edit-error', class: 'task-edit-text task-edit-error', text: f.error }) : null;
  const mark = (bad) => {
    const m = globalThis.QueueAddTask?.markInvalid;
    m?.(title, bad.title, 'edit-error');
    m?.(files, bad.files, 'edit-error', 'edit-files-help');
    if (waits) m?.(waits.control, bad.waits, 'edit-error', 'edit-waits-help');
  };
  const clearError = () => {
    if (!f.error) return;
    f.error = null;
    error?.remove();
    mark({});
  };
  if (error) mark(globalThis.QueueAddTask?.invalidFields([f.error]) ?? {});
  const form = el(
    'form',
    { class: 'task-edit' },
    el(
      'fieldset',
      null,
      el('legend', { text: `Edit ${k.id}` }),
      el('div', { class: 'field' }, el('label', { for: 'edit-value', text: 'Value (1-10)' }), value),
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'edit-content', text: 'Estimated size (min)' }),
        content,
      ),
      el('div', { class: 'field' }, el('label', { for: 'edit-class', text: 'Class' }), klass),
      type?.field,
      client.field,
      el('div', { class: 'field' }, el('label', { for: 'edit-model', text: 'Model' }), model),
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'edit-effort', text: 'Effort' }),
        effort,
        el('p', {
          id: 'edit-run-hint',
          class: 'task-edit-text',
          text:
            'Default uses the setting for the task type, or else the agent\'s own.' +
            (run && !run.models?.length ? ` Another model: ravenseat edit ${k.id} --model <name>.` : ''),
        }),
      ),
      el('div', { class: 'field field-wide' }, el('label', { for: 'edit-title', text: 'Title' }), title),
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'edit-description', text: 'Description (optional)' }),
        description,
        el('p', {
          id: 'edit-description-hint',
          class: 'task-edit-text',
          text: loaded
            ? 'A short summary for people, shown at the top of the panel. The agent never sees it. ' +
              'About 320 characters; a longer one is saved with a warning. Empty removes it.'
            : 'Fetching the task …',
        }),
      ),
      el(
        'div',
        { class: 'field field-wide' },
        el('label', { for: 'edit-files', text: 'Files it may change (optional)' }),
        files,
        el('p', { id: 'edit-files-help', class: 'task-edit-text', text: 'One path per line. A folder ends with a slash.' }),
      ),
      waits?.field,
      error,
      el(
        'div',
        { class: 'task-edit-buttons' },
        el('button', { type: 'submit', class: 'button button-filled', text: 'Save' }),
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: 'Close',
          onclick: () => closeTaskForm('Edit'),
        }),
      ),
    ),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fields = {};
    for (const name of ['value', 'content_min', 'class']) if (v[name] != null) fields[name] = v[name];
    if (v.type != null && v.type !== (k.type ?? '')) {
      fields.type = v.type;
      // An edit that names no class gets the one the type is built on, so the class that is shown goes with a new type.
      if (v.type) fields.class = klass.value;
    }
    // Only a description the owner changed is sent, so an unchanged one is never rewritten.
    if (loaded && description.value !== startDescription) fields.description = description.value;
    if (run && model.value !== (run.model ?? '')) fields.model = model.value;
    if (run && effort.value !== (run.effort ?? '')) fields.effort = effort.value;
    if (run && client.value() !== (run.client ?? '')) fields.client = client.value();
    for (const name of ['title', 'owned_files']) if (v[name] != null) fields[name] = v[name];
    const ids = waits?.value() ?? task.depends_on;
    if (String(ids) !== String(task.depends_on)) fields.depends_on = ids;
    const start = Object.fromEntries(Object.keys(task).filter((name) => name in fields).map((name) => [name, f.start?.[name] ?? task[name]]));
    taskWrite({ type: 'edit', id: k.id, form: fields, ...(Object.keys(start).length ? { start } : {}) }, `${k.id} is changed`);
  });
  form.addEventListener('input', clearError);
  escapeCloses(form, 'Edit');
  return form;
}
/** The confirm step for "Cancel task" and "Decline": an optional one-line reason, then yes or keep. */
function cancelForm(k, f) {
  const declined = f.mode === 'decline';
  const opener = declined ? 'Decline' : 'Cancel task';
  const reason = el('input', {
    id: 'cancel-reason',
    type: 'text',
    maxlength: '300',
    autocomplete: 'off',
    value: f.values.reason ?? '',
  });
  reason.addEventListener('input', (e) => (f.values.reason = e.target.value));
  const form = el(
    'form',
    { class: 'task-edit' },
    el(
      'fieldset',
      null,
      el('legend', { text: declined ? `Decline the proposal ${k.id}?` : `Cancel ${k.id}?` }),
      el('p', {
        class: 'task-edit-text',
        text:
          (declined
            ? 'The proposal is cancelled and never started. '
            : 'The task is cancelled and never started. ') +
          'The reason is saved as a remark. "Undo" is ready for 30 seconds afterwards.',
      }),
      el(
        'div',
        { class: 'field' },
        el('label', { for: 'cancel-reason', text: 'Reason (optional, one line)' }),
        reason,
      ),
      el(
        'div',
        { class: 'task-edit-buttons' },
        el('button', {
          type: 'submit',
          class: 'button button-fare',
          text: declined ? 'Yes, decline' : 'Yes, cancel the task',
        }),
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: declined ? 'Keep the proposal' : 'Keep the task',
          onclick: () => closeTaskForm(opener),
        }),
      ),
    ),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    taskWrite(
      { type: f.mode, id: k.id, reason: reason.value.trim() || undefined },
      declined ? `The proposal ${k.id} is declined` : `${k.id} is cancelled`,
    );
  });
  escapeCloses(form, opener);
  return form;
}

// ---- Saving in the background ----
// The server needs a second or more per save (it checks who is asking), so the page shows the new values at once and
// puts them on every state and every details answer until the save has ended (api.js indexes and api).
const taskSaves = new Map(); // task id → its saves, oldest first: { body, savedAt, ended }; savedAt is null while it waits
const taskDrafts = new Map(); // `<id>|<mode>` → what the owner wrote in a refused save, for the next time that form opens
let stateAsks = 0; // how many states were asked for: only one asked for after a save is sure to have it
const AS_SENT = Symbol('as the server sent it'); // on a card or details with waiting values: the object without them
let lastRefusal = null; // the message of the last refused save, kept when the next one comes while it is still shown

const waitingSaves = (id) => (taskSaves.get(id) ?? []).filter((s) => s.savedAt === null);
/** What the owner wrote in a save: the form's fields, or the reason. */
const savedValues = (body) => (body.type === 'edit' ? body.form : body.reason ? { reason: body.reason } : {});

/** The card with one save on it. The minutes follow the size; a new class's weight comes with the server's answer. */
function cardWith(k, body) {
  if (body.type !== 'edit') return { ...k, status: 'cancelled' };
  const f = body.form;
  const out = { ...k };
  if (f.class) out.class = f.class;
  if (f.type != null) out.type = f.type || undefined;
  if (f.title?.trim()) out.title = f.title.trim();
  if (f.owned_files != null) out.owned_files = f.owned_files.split('\n').map((x) => x.trim()).filter(Boolean);
  if (f.depends_on) out.depends_on = f.depends_on;
  if (f.value) out.value = Number(f.value);
  if (f.content_min) {
    out.content_min = Number(f.content_min);
    out.estimate = Math.round((k.estimate / (k.content_min || 30)) * out.content_min);
  }
  return out;
}
/** The details with one save on them. "Runs with" is the server's sentence, so it is left out until the server has it. */
function detailsWith(d, body) {
  if (body.type !== 'edit') return d;
  const f = body.form;
  const out = { ...d };
  if (f.description != null) out.description = f.description.trim() || null;
  const run = ['model', 'effort', 'client'].filter((name) => f[name] != null);
  if (d.run && run.length) out.run = { ...d.run, text: null, ...Object.fromEntries(run.map((name) => [name, f[name] || null])) };
  return out;
}
/** The card as the page shows it: with its saves, and `saving`, the words of the mark. */
function cardNow(k) {
  const sent = k[AS_SENT] ?? k;
  const saves = taskSaves.get(k.id);
  if (!saves) return sent;
  const stop = saves.find((s) => s.body.type !== 'edit')?.body.type;
  const words = [stop && (stop === 'decline' ? 'Declined' : 'Cancelled'), waitingSaves(k.id).length ? 'Saving …' : null];
  return { ...saves.reduce((x, s) => cardWith(x, s.body), sent), saving: words.filter(Boolean).join('. ') || null, [AS_SENT]: sent };
}
/** The details as the page shows them: with the saves that still wait. */
function detailsNow(id, d) {
  const sent = d?.[AS_SENT] ?? d;
  const saves = waitingSaves(id);
  return sent && saves.length ? { ...saves.reduce((x, s) => detailsWith(x, s.body), sent), [AS_SENT]: sent } : sent;
}
/** Puts the saves on the cards of the state. `asked`: the number of the ask that gave a new state; it ends the saves it has. */
function putSavesOnCards(asked) {
  if (asked)
    for (const [id, saves] of taskSaves) {
      const left = saves.filter((s) => s.savedAt === null || s.savedAt >= asked);
      if (left.length) taskSaves.set(id, left);
      else taskSaves.delete(id);
    }
  for (const list of Object.values(t.data.columns)) list.forEach((k, i) => (list[i] = cardNow(k)));
}
/** A save started or ended: the board again from the state it has (never under a drag, as in api.js update). */
function drawSaves(id) {
  if (t.details.has(id)) t.details.set(id, detailsNow(id, t.details.get(id)));
  if (!t.data) return;
  indexes();
  if (drag || boosted || t.busy || window.QueuePlan?.busy() || tlHeld()) t.pending = true;
  else if (!['cloud', 'timeline', 'statistics'].includes(t.view)) draw();
}
/** Draws the panel also while the owner writes in it: the field gets the focus and the place in the text back. */
function drawPanelInForm() {
  const had = panel.contains(document.activeElement) ? document.activeElement : null;
  const at = had?.tagName === 'TEXTAREA' ? had.selectionStart : null;
  drawPanel(true);
  const field = had?.id ? panel.querySelector(`#${had.id}`) : null;
  field?.focus({ preventScroll: true });
  if (field && at !== null) field.setSelectionRange(at, at);
}
/** A refused save: the old values come back, and what the owner wrote goes to its form (open on that card) or is kept. */
function saveRefused(save, e) {
  const { body } = save;
  const { id, type: mode } = body;
  const saves = taskSaves.get(id) ?? [];
  const later = saves.slice(saves.indexOf(save) + 1);
  const left = saves.filter((s) => s !== save);
  if (left.length) taskSaves.set(id, left);
  else taskSaves.delete(id);
  // A later save of the same field has the owner's newer value.
  const newer = new Set(later.flatMap((s) => Object.keys(savedValues(s.body))));
  const wrote = Object.fromEntries(Object.entries(savedValues(body)).filter(([name]) => !newer.has(name)));
  let kept = '';
  if (Object.keys(wrote).length) {
    const open = t.taskForm?.id === id ? t.taskForm : null;
    if (t.selected === id && (!open || open.mode === mode)) {
      // An outdated save gives what the task has now: the owner has seen it then, so the next save may replace it.
      const start = { ...body.start, ...e.answer?.now, ...open?.start };
      t.taskForm = { id, mode, values: { ...wrote, ...open?.values }, start, error: e.message };
      kept = '\nWhat you wrote is still in the form.';
    } else {
      const key = `${id}|${mode}`;
      taskDrafts.set(key, { ...taskDrafts.get(key), ...wrote });
      kept = `\nWhat you wrote is kept: open ${id} and press ${{ edit: 'Edit', decline: 'Decline' }[mode] ?? 'Cancel task'}.`;
    }
  }
  drawSaves(id);
  if (t.selected === id) drawPanelInForm();
  const text = `${id} was not ${{ edit: 'changed', decline: 'declined' }[mode] ?? 'cancelled'}: ${e.message}${kept}`;
  const box = $('message');
  lastRefusal = lastRefusal && !box.hidden && box.textContent === lastRefusal ? `${lastRefusal}\n${text}` : text;
  message(lastRefusal, true);
}
/**
 * Shows a cancel, decline or edit at once, sends it in the background and offers "Undo" for exactly that change (the
 * changelog no. in the answer). Saves of one card are sent one at a time, so the last one also wins on the server.
 */
async function taskWrite(body, ok) {
  lastButton = null;
  const { id } = body;
  const previous = waitingSaves(id).at(-1)?.ended;
  let end;
  const save = { body, savedAt: null, ended: new Promise((done) => (end = done)) };
  taskSaves.set(id, [...(taskSaves.get(id) ?? []), save]);
  const draft = taskDrafts.get(`${id}|${body.type}`);
  if (draft) for (const name of Object.keys(savedValues(body))) delete draft[name];
  t.taskForm = null;
  drawSaves(id);
  if (t.data && t.selected === id) {
    closeTaskForm('Edit');
    // A cancelled card has no Edit button.
    if (!panel.contains(document.activeElement)) panel.querySelector('.panel-header .button-icon')?.focus();
  }
  let details; // what the panel has after a save, until the server's own details are in
  try {
    if (previous) await previous;
    const answer = await api('/api/task-edit', body);
    save.savedAt = stateAsks;
    detailsAsked.delete(id); // a fetch on its way was read before the write
    const d = t.details.get(id);
    if (d) t.details.set(id, detailsWith(d[AS_SENT] ?? d, body));
    drawSaves(id);
    details = t.details.get(id);
    // The server's warning (a description over the soft limit, saved anyway) goes with the confirmation.
    const said = answer?.warning ? `${ok}. ${answer.warning}` : ok;
    if (answer?.log) undoToast(answer.log, said);
    else message(said);
  } catch (e) {
    saveRefused(save, e);
  } finally {
    end();
  }
  await update(true);
  if (!t.selected || !t.perId.has(t.selected)) return;
  // Not while the owner writes in the panel: then only the mark goes.
  drawPanel();
  if (!t.perId.get(t.selected).k.saving) panel?.querySelector('.task-saving')?.remove();
  // The new state version has usually asked already (api.js update); this is for a state that could not be fetched.
  if (t.selected === id && t.details.get(id) === details) getDetails(id);
}

/**
 * The buttons in the detail panel for multi-select ("Select chain", "Select feature", select this card) and the
 * most common single actions (on hold, batch queue) for a card that can be bulk edited.
 */
function markButtons(k, col) {
  const parts = [];
  const chain = k.chain ? [k.id, ...k.chain.before, ...k.chain.after].filter(markable) : [];
  const feature = k.feature
    ? [...t.perId.values()]
        .filter(
          (x) =>
            MARKABLE_COLUMNS.has(x.col) &&
            x.k.project === k.project &&
            x.k.feature === k.feature,
        )
        .map((x) => x.k.id)
    : [];
  const can = MARKABLE_COLUMNS.has(col);
  if (can)
    parts.push(
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: t.marked.has(k.id) ? 'Remove from selection' : 'Select card',
        title: 'Add the card to the selection (or take it out). Shortcut: x on the card, Ctrl-click.',
        onclick: () => markMany([k.id], !t.marked.has(k.id)),
      }),
    );
  if (chain.length > 1)
    parts.push(
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: `Select chain (${chain.length})`,
        title:
          'Select the card, what it waits on, and what waits on it (only those waiting or proposed), ' +
          'so they can be moved or put on hold together.',
        onclick: () => markMany(chain, true),
      }),
    );
  if (feature.length > 1)
    parts.push(
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: `Select feature (${feature.length})`,
        title: `Select all in queue and batch queue in ${k.project} with feature "${k.feature}".`,
        onclick: () => markMany(feature, true),
      }),
    );
  if (can) {
    parts.push(
      k.parked
        ? el('button', {
            type: 'button',
            class: 'button button-muted',
            text: 'Take off hold',
            title: 'The task can be started and picked again. You see the change before it is saved.',
            onclick: () => openBulk('continue', [k.id]),
          })
        : el('button', {
            type: 'button',
            class: 'button button-muted',
            text: 'Put on hold',
            title:
              'The task stays in the queue, but is not started or picked until you take it off hold (or the date ' +
              'has passed). You see the change before it is saved.',
            onclick: () => openBulk('park', [k.id]),
          }),
      k.batched
        ? el('button', {
            type: 'button',
            class: 'button button-muted',
            text: 'Take out of batch queue',
            title: 'The task is started as its own track again. You see the change before it is saved.',
            onclick: () => openBulk('batch-out', [k.id]),
          })
        : el('button', {
            type: 'button',
            class: 'button button-muted',
            text: 'Add to batch queue',
            title:
              'Small tasks that do not block anything are packed together into a track of the right size instead of being ' +
              'started alone. You see the change before it is saved.',
            onclick: () => openBulk('batch-in', [k.id]),
          }),
    );
  }
  const groups = [];
  if (parts.length)
    groups.push(el('div', { class: 'mark-actions', role: 'group', 'aria-label': 'Select and combine' }, parts));
  // G-3: a review card is held and continued at once (park / continue), in its own group with its own labels, so it
  // is not mistaken for the queue's hold buttons above, which open the preview first.
  const review = reviewHoldButtons(k);
  if (review) groups.push(el('div', { class: 'mark-actions', role: 'group', 'aria-label': 'Review hold' }, review));
  return groups.length ? groups : null;
}

/**
 * G-3: Put on hold (review) for a card in review (`ravenseat park`: it no longer counts against maxReview and merges
 * skip it), and for a held one its reason with Take off hold (review) (`ravenseat continue`). The reason is shown here,
 * beside the button, because the panel's "On hold" fact sits in the Details fold, closed by default. Null for every
 * other status.
 */
function reviewHoldButtons(k) {
  if (k.status !== 'review') return null;
  if (k.parked)
    return [
      k.parked.reason ? el('p', { class: 'none', text: `On hold: ${k.parked.reason}` }) : null,
      el('button', {
        type: 'button',
        class: 'button button-muted',
        text: 'Take off hold (review)',
        title: 'Acts at once: the task counts against the review limit again and can be merged.',
        onclick: () => action({ type: 'review-continue', id: k.id }, `${k.id} is off hold`),
      }),
    ].filter(Boolean);
  return [
    el('button', {
      type: 'button',
      class: 'button button-muted',
      text: 'Put on hold (review)',
      title:
        'Acts at once: the task stays in review, but no longer counts against the review limit, and merges skip it ' +
        'until you take it off hold.',
      onclick: () => action({ type: 'review-hold', id: k.id }, `${k.id} is on hold in review`),
    }),
  ];
}

// ---- Simple markdown (headings, lists, code blocks, tables as code, **bold** and `code`) ----
function inline(text) {
  const out = [];
  for (const chunk of text.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
    if (!chunk) continue;
    if (chunk.startsWith('`') && chunk.endsWith('`') && chunk.length > 1)
      out.push(el('code', { text: chunk.slice(1, -1) }));
    else if (chunk.startsWith('**') && chunk.endsWith('**') && chunk.length > 4)
      out.push(el('strong', { text: chunk.slice(2, -2) }));
    else out.push(chunk.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'));
  }
  return out;
}
function markdown(text) {
  const root = document.createDocumentFragment();
  const lines = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  let paragraph = [];
  let listEl = null;
  const emptyParagraph = () => {
    if (paragraph.length) root.append(el('p', null, inline(paragraph.join(' '))));
    paragraph = [];
  };
  const closeList = () => {
    listEl = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      emptyParagraph();
      closeList();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      root.append(el('pre', null, el('code', { text: code.join('\n') })));
      continue;
    }
    if (/^\s*\|/.test(l)) {
      emptyParagraph();
      closeList();
      const rows = [l];
      while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) rows.push(lines[++i]);
      root.append(el('pre', null, el('code', { text: rows.join('\n') })));
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) {
      emptyParagraph();
      closeList();
      root.append(el(h[1].length <= 2 ? 'h3' : 'h4', null, inline(h[2])));
      continue;
    }
    const li = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(l);
    if (li) {
      emptyParagraph();
      const number = /^\s*\d/.test(l);
      if (!listEl || listEl.tagName !== (number ? 'OL' : 'UL')) {
        listEl = el(number ? 'ol' : 'ul');
        root.append(listEl);
      }
      listEl.append(el('li', null, inline(li[1])));
      continue;
    }
    if (!l.trim()) {
      emptyParagraph();
      closeList();
      continue;
    }
    // Continuation of a list item (indented line right after).
    if (listEl && /^\s+\S/.test(l)) {
      listEl.lastElementChild.append(' ', ...inline(l.trim()));
      continue;
    }
    closeList();
    paragraph.push(l.trim());
  }
  emptyParagraph();
  return root;
}
