// =============================================================
// taskTypes.js: Settings > Task types: the four that are built in with what they use now, and the user's own to make, copy,
// change, turn off and delete. A new reviewer is made here too. Also the type choice in Add task and in the Edit form.
//
// What the user has typed is kept in typeDrafts, not in the page: Settings is drawn again after every save, and a step that
// is moved draws the section again. The server checks every value (lib/taskTypes.js) and names the field of each fault.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them.
// =============================================================
'use strict';

/**
 * The open forms: by the type's name, and '' for a new one. { name, was, stamp, spec, faults, said, busy }: `was` the entry it
 * began with, `faults` the server's { at, text } from the last save, and `said` a refusal that belongs to no field.
 */
const typeDrafts = new Map();
/** The form of a new reviewer, kept in the same way. */
let reviewerDraft = { name: '', text: '', faults: [], said: '' };

const TYPE_AS_BASE = 'As the base';
/** The lists of a type that are typed as one item on each line. */
const TYPE_WHEN = [
  { key: 'labels', label: 'Labels', help: 'One on each line. It fits a task that has one of them.' },
  { key: 'paths', label: 'Files', help: 'One pattern on each line. Example: src/**' },
];
const STEP_WHEN = [
  { key: 'labels', label: 'Only with one of these labels', help: 'One on each line. All of these empty: it always runs.' },
  { key: 'paths', label: 'Only when one of these files changed', help: 'One pattern on each line. Example: src/**' },
  { key: 'mostlyPaths', label: 'Only when most changed files are among these', help: 'One pattern on each line.' },
];

const typeWords = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/** The server's fault as a sentence in a form. */
const faultText = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const typeKeys = (at) => at.replace(/\[(\d+)\]/g, '.$1').split('.');
const typeGet = (spec, at) => typeKeys(at).reduce((o, k) => o?.[k], spec);
/** Sets one value in a draft's entry; undefined takes the key away. */
function typePut(spec, at, value) {
  const keys = typeKeys(at);
  const last = keys.pop();
  let o = spec;
  for (const k of keys) {
    if (o[k] === null || typeof o[k] !== 'object') o[k] = {};
    o = o[k];
  }
  if (value === undefined) delete o[last];
  else o[last] = value;
}

/** The entry to save: texts trimmed, and what is empty left out. An empty list of reviews stays: it means no review. */
function typeClean(v, key = '') {
  if (typeof v === 'string') return v.trim() || undefined;
  if (Array.isArray(v)) {
    const list = v.map((x) => typeClean(x)).filter((x) => x !== undefined);
    return list.length || key === 'reviews' ? list : undefined;
  }
  if (v === null || typeof v !== 'object') return v ?? undefined;
  const out = Object.entries(v).map(([k, x]) => [k, /^[$_]/.test(k) ? x : typeClean(x, k)]).filter(([, x]) => x !== undefined);
  return out.length ? Object.fromEntries(out) : undefined;
}

/** Draws the section again, with focus on the control `id`. */
function redrawTypes(id = null) {
  const old = panel.querySelector('[data-part="taskTypes"]');
  if (!old || !t.setting?.taskTypes) return;
  old.replaceWith(settingsShape(typesSection(t.setting)));
  if (id) focusSetting(id);
}

/** Opens the form: for the type `name`, or for a new one with `spec` to begin with. */
function openTypeForm(name, spec, stamp = null, first = null) {
  const was = JSON.stringify(spec);
  typeDrafts.set(name ?? '', { name: first ?? name ?? '', was, stamp, spec: JSON.parse(was), faults: [], said: '', busy: false });
  redrawTypes(name === null ? 'type-new-name' : `${typeFormId(name)}-base`);
}
const typeFormId = (name) => `type-own-${(t.setting?.taskTypes?.own ?? []).findIndex((x) => x.name === name)}`;

/** The section Task types in Settings. */
function typesSection(d) {
  const v = d.taskTypes;
  const box = (...kids) =>
    el('section', { id: 'setting-task-types', class: 'setting', 'aria-labelledby': 'setting-task-types-title', 'data-part': 'taskTypes' },
      el('h3', { id: 'setting-task-types-title', class: 'setting-title', text: 'Task types' }), kids);
  if (v.error) return box(el('p', { class: 'setting-error', role: 'alert', text: v.error }));
  const demo = demoOn();
  const draft = typeDrafts.get('');
  const busyNew = demo || Boolean(draft);
  return box(
    el('p', { class: 'setting-explanation', text: 'A type says who builds a task, who reviews it and which checks run. Make your own on top of one that is built in.' }),
    demo ? el('p', { class: 'setting-explanation', text: CLIENT_DEMO_TEXT }) : null,
    v.shipped.map((s) => shippedType(s, busyNew)),
    v.own.map((o) => ownType(o, v, busyNew)),
    v.own.some((o) => !o.plugin) ? null : el('p', { class: 'empty', text: 'You have no types of your own yet.' }),
    v.faults.map((text) => el('p', { class: 'setting-error', text: `${text}.` })),
    draft
      ? el('div', { class: 'setting-field' }, typeForm('', draft, v))
      : el('div', { class: 'setting-buttons' },
        el('button', { id: 'type-make', type: 'button', class: 'button button-filled', disabled: demo, text: 'Make a task type', onclick: () => openTypeForm(null, { base: 'D' }) })),
    foldable('types-reviewer', 'new', 'Make a new reviewer', reviewerForm(demo)),
  );
}

const typeButton = (text, label, disabled, onclick, more = {}) =>
  el('button', { type: 'button', class: 'button button-muted', text, 'aria-label': label, disabled, onclick, ...more });
/** Why a copy cannot be made now: one new type at a time, so nothing that is typed is lost. */
const copyWhy = () => (typeDrafts.has('') ? 'Save or discard the new type first.' : null);

/** One of the four, with what it uses now and where that is set. */
function shippedType(s, busyNew) {
  return el(
    'div',
    { class: 'setting-field', role: 'group', 'aria-label': `Task type ${s.name}`, 'data-type': s.name },
    el('div', { class: 'registry-head' }, el('span', { class: 'registry-title', text: s.name }), el('span', { class: 'badge', text: 'Built in' }),
      typeButton('Copy', `Copy ${s.name}`, busyNew, () => openTypeForm(null, { base: s.name }), { 'data-tip': copyWhy() })),
    el('p', { class: 'setting-meta', text: s.values.map(([what, value]) => `${what}: ${value}`).join(' · ') }),
  );
}

/** When a type makes a task by itself, whether that task starts, when it did last and what it made. */
function triggerText(x, o) {
  const when = x.on === 'schedule' ? `every ${x.every}` : `after a merge${x.paths ? ` that changed ${x.paths.join(', ')}` : ''}`;
  const starts = x.start ? 'It starts by itself.' : x.unsaved && !o.plugin ? 'It is a proposal: that it starts by itself was not saved here. Choose Change and Save to say yes to that.' : 'It is a proposal.';
  const last = x.last ? `Last: ${localTime(x.last.at)}, ${x.last.id}${x.open === x.last.id ? ', still open' : ''}.` : 'It has made none yet.';
  const held = x.waiting && x.open ? ` ${typeWords(x.waiting, 'merge')} since then ${x.waiting === 1 ? 'waits' : 'wait'} for ${x.open} to be closed.` : '';
  return `Makes a task ${when}${o.off ? ', but not while it is off' : ''}. ${starts} ${last}${held}`;
}

/** One of the user's own: what it is, what is wrong with it, its buttons, and its form when it is open. */
function ownType(o, v, busyNew) {
  const demo = demoOn();
  const id = typeFormId(o.name);
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const draft = typeDrafts.get(o.name);
  const does = async (body, focus) => {
    error.hidden = true;
    try {
      const answer = await api('/api/setting', { key: `taskTypes.${o.name}`, ...body });
      messageWithInfo(answer.message, answer);
      await getSettings();
      focusSetting(focus);
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
    }
  };
  const remove = async () => {
    const runs = o.base ? `as the base, ${o.base}` : 'as their class';
    const used = o.open ? `${typeWords(o.open, 'open task')} ${o.open === 1 ? 'uses' : 'use'} it. ${o.open === 1 ? 'It stays' : 'They stay'} in the queue and ${o.open === 1 ? 'runs' : 'run'} ${o.open === 1 ? runs.replace('their', 'its') : runs}.` : 'No open task uses it.';
    const sure = await pluginDialog({ title: `Delete ${o.label}?`, body: el('p', { text: used }), buttons: [{ text: 'Delete', filled: true, value: true }] });
    if (!sure) return;
    typeDrafts.delete(o.name);
    await does({ value: '', stamp: o.stamp }, 'type-make');
  };
  const wins = Object.entries(o.override);
  const build = { ...(o.spec?.build ?? {}), ...o.override };
  return el(
    'div',
    { class: 'setting-field', role: 'group', 'aria-label': `Task type ${o.label}`, 'data-type': o.name },
    el('div', { class: 'registry-head' },
      el('span', { class: 'registry-title', text: o.label }),
      o.plugin ? el('span', { class: 'badge', text: `From the plugin ${o.plugin}` }) : null,
      o.broken ? el('span', { class: 'badge tone-bad', text: 'Cannot be used' }) : null,
      o.off ? el('span', { class: 'badge', text: 'Off' }) : null,
      draft && JSON.stringify(draft.spec) !== draft.was ? el('span', { class: 'badge tone-warn', text: 'Not saved' }) : null),
    el('p', { class: 'setting-meta', text: [
      o.label === o.name ? null : o.name,
      o.base ? `on top of ${o.base}` : null,
      build.client ? `built by ${typeClient(v, build.client).name}, code goes to ${typeClient(v, build.client).company}` : null,
      build.model ? `model ${build.model}` : null,
      build.effort ? `effort ${build.effort}` : null,
      Array.isArray(o.spec?.reviews) ? typeWords(o.spec.reviews.length, 'review step') : null,
      `used by ${typeWords(o.open, 'open task')}`,
    ].filter(Boolean).join(' · ') }),
    o.triggers.map((x) => el('p', { class: 'setting-meta', 'data-trigger': x.on, text: triggerText(x, o) })),
    o.faults.map((text) => el('p', { class: 'setting-error', text: `${text}.` })),
    wins.length
      ? el('div', { class: 'registry-head' },
        el('p', { class: 'setting-explanation', text: `queue.json sets ${wins.map(([k, x]) => `${k} ${x}`).join(', ')} for this type. That wins over what ${o.plugin ? 'the plugin says' : 'you save here'}.` }),
        typeButton('Take it away', `Take away what queue.json sets for ${o.label}`, demo, () => does({ action: 'reset' }, `${id}-${o.plugin ? 'onoff' : 'change'}`)))
      : null,
    el('div', { class: 'setting-buttons' },
      draft || o.plugin ? null : typeButton('Change', `Change ${o.label}`, demo, () => openTypeForm(o.name, o.spec !== null && typeof o.spec === 'object' && !Array.isArray(o.spec) ? o.spec : {}, o.stamp), { id: `${id}-change` }),
      typeButton('Copy', `Copy ${o.label}`, busyNew || o.broken, () => openTypeForm(null, { ...o.spec, triggers: undefined, ...(o.spec.label ? { label: `${o.spec.label} copy`.slice(0, 60) } : {}) }, null, `${o.name.slice(0, 35)}-copy`), { 'data-tip': copyWhy() }),
      o.broken && !o.off ? null : typeButton(o.off ? 'Turn on' : 'Turn off', `Turn ${o.off ? 'on' : 'off'} ${o.label}`, demo, () => does({ action: o.off ? 'on' : 'off' }, `${id}-onoff`), { id: `${id}-onoff` }),
      o.plugin ? null : typeButton('Delete', `Delete ${o.label}`, demo, remove)),
    error,
    draft ? typeForm(o.name, draft, v, o) : null,
  );
}

const typeClient = (v, id) => v.companies.find((c) => c.id === id) ?? { id, name: id, company: id };

/** The parts of a form that is drawn from a draft: a labelled control on one value, with the server's fault at it. */
function typeFields(at, faults, get, put) {
  const why = (path) => faults.filter((f) => f.at === path).map((f) => faultText(f.text)).join('. ');
  /** `control(about)` makes the control; `keep` takes its value into the draft. */
  return ({ path, label, help, control, keep, event = 'input' }) => {
    const id = `${at}-${path}`;
    const wrong = why(path);
    const about = [help ? `${id}-help` : null, wrong ? `${id}-wrong` : null].filter(Boolean).join(' ');
    const node = control({ id, disabled: demoOn(), autocomplete: 'off', 'aria-describedby': about || null, 'aria-invalid': wrong ? 'true' : null });
    if (node.tagName !== 'SELECT') node.value = get(path) ?? '';
    node.addEventListener(event, () => (keep ?? ((x) => put(path, x === '' ? undefined : x)))(node.value));
    return el('div', { class: 'type-field' },
      el('label', { for: id, text: label }), node,
      help ? el('p', { id: `${id}-help`, class: 'setting-explanation', text: help }) : null,
      wrong ? el('p', { id: `${id}-wrong`, class: 'setting-error', text: `${wrong}.` }) : null);
  };
}

/** A new type (`name` '') or a change of `own`. */
function typeForm(name, draft, v, own = null) {
  const at = own ? typeFormId(name) : 'type-new';
  const { spec, faults } = draft;
  const field = typeFields(at, faults, (path) => typeGet(spec, path), (path, x) => typePut(spec, path, x));
  const text = (path, label, help) => field({ path, label, help, control: (a) => el('input', { ...a, type: 'text', spellcheck: 'false' }) });
  const area = (path, label, help, rows = 2) => {
    const lines = Array.isArray(typeGet(spec, path));
    const isList = !path.endsWith('mission');
    const made = field({ path, label, help, control: (a) => el('textarea', { ...a, rows }), keep: (x) => typePut(spec, path, isList ? x.split(/\r?\n/) : x || undefined) });
    if (lines) made.querySelector('textarea').value = typeGet(spec, path).join('\n');
    return made;
  };
  const choice = (path, label, options, { help, after, keep } = {}) =>
    field({ path, label, help, event: 'change', keep: (x) => {
      (keep ?? ((y) => typePut(spec, path, y || undefined)))(x);
      if (after !== false) redrawTypes(`${at}-${path}`);
    }, control: (a) => el('select', a, options.map((o) => el('option', { value: o.id, text: o.text, selected: o.id === (typeGet(spec, path) ?? '') }))) });

  const base = v.shipped.find((s) => s.name === spec.base);
  const ofBase = Object.fromEntries((base?.values ?? []).map(([what, value]) => [what, value]));
  const known = (list, value) => (value && !list.some((x) => x.id === value) ? [...list, { id: value, text: `${value} (not known)` }] : list);
  /** Client, model and effort, the same three for the builder and for each review step. */
  const who = (path, builds) => {
    const now = typeGet(spec, `${path}.client`);
    const lead = typeClient(v, v.companies.some((c) => c.id === ofBase.client) ? ofBase.client : v.host);
    const goes = now ? `The code goes to ${typeClient(v, now).company}.` : builds ? `The code goes to ${lead.company}.` : 'The code goes where the Routing tab says for this reviewer.';
    const asBase = (value) => (builds && value ? `${TYPE_AS_BASE} (${value})` : builds ? TYPE_AS_BASE : 'As set for this reviewer');
    const model = text(`${path}.model`, 'Model', 'By the name the client uses.');
    model.querySelector('input').placeholder = asBase(ofBase.model);
    return el('div', { class: 'type-who' },
      choice(`${path}.client`, 'Client', known([{ id: '', text: asBase(lead.name) }, ...v.companies.map((c) => ({ id: c.id, text: `${c.name} (${c.company})` }))], now), { help: goes }),
      model,
      choice(`${path}.effort`, 'Effort', known([{ id: '', text: asBase(ofBase.effort) }, ...v.efforts.map((x) => ({ id: x, text: x }))], typeGet(spec, `${path}.effort`)), { after: false }));
  };

  const steps = Array.isArray(spec.reviews) ? spec.reviews : [];
  const left = (ofBase.reviews ?? '').split(', ').filter((r) => !steps.some((s) => s.role === r));
  const move = (i, to) => {
    steps.splice(to, 0, ...steps.splice(i, 1));
    draft.faults = draft.faults.filter((f) => !f.at.startsWith('reviews')); // they name the old places
    redrawTypes(`${at}-reviews[${to}].role`);
  };
  const removeStep = (i) => {
    steps.splice(i, 1);
    if (!steps.length) delete spec.reviews; // the reviewers of the base again
    draft.faults = draft.faults.filter((f) => !f.at.startsWith('reviews'));
    redrawTypes(`${at}-add-step`);
  };
  const step = (s, i) => {
    const path = `reviews[${i}]`;
    const of = v.reviewers.find((r) => r.name === s.role);
    const blocks = el('input', { id: `${at}-${path}.blocks`, type: 'checkbox', role: 'switch', class: 'switch', checked: s.blocks !== false, disabled: demoOn() });
    blocks.addEventListener('change', () => typePut(spec, `${path}.blocks`, blocks.checked ? undefined : false));
    return el('fieldset', { class: 'type-step', 'data-step': i },
      el('legend', { text: `Review step ${i + 1}` }),
      choice(`${path}.role`, 'Reviewer', known(v.reviewers.map((r) => ({ id: r.name, text: `${r.title === r.name ? r.name : `${r.title} (${r.name})`}${r.waits ? ', not used yet' : ''}` })), s.role), {
        help: of?.waits ? `${of.waits}: this step is left out until you approve the reviewer. Ask in the chat to have ${of.name} reviewed and approved.` : null,
      }),
      who(path, false),
      el('div', { class: 'registry-head' }, blocks, el('label', { for: blocks.id, text: 'Can stop a merge' })),
      foldable('type-step', `${name}-${i}`, 'When it runs, and its name', el('div', { class: 'type-fields' },
        STEP_WHEN.map((w) => area(`${path}.${w.key}`, w.label, w.help)), text(`${path}.name`, 'Name of the step', 'Needed on the second step when one reviewer runs twice. Small letters, digits and dashes, and not the name of a reviewer.'))),
      el('div', { class: 'setting-buttons' },
        typeButton('Move up', `Move step ${i + 1} up`, demoOn() || i === 0, () => move(i, i - 1)),
        typeButton('Move down', `Move step ${i + 1} down`, demoOn() || i === steps.length - 1, () => move(i, i + 1)),
        typeButton('Remove', `Remove step ${i + 1}`, demoOn(), () => removeStep(i))));
  };
  const addStep = () => {
    const next = v.reviewers.find((r) => !r.waits && !steps.some((s) => s.role === r.name)) ?? v.reviewers[0];
    spec.reviews = [...steps, { role: next?.name ?? 'reviewer' }];
    redrawTypes(`${at}-reviews[${steps.length}].role`);
  };

  const triggers = Array.isArray(spec.triggers) ? spec.triggers : [];
  const trigger = (x, i) => {
    const path = `triggers[${i}]`;
    const start = el('input', { id: `${at}-${path}.start`, type: 'checkbox', role: 'switch', class: 'switch', checked: x?.start === true, disabled: demoOn(), 'aria-describedby': `${at}-${path}.start-help` });
    start.addEventListener('change', () => typePut(spec, `${path}.start`, start.checked || undefined));
    return el('fieldset', { class: 'type-step', 'data-trigger-step': i },
      el('legend', { text: `Trigger ${i + 1}` }),
      choice(`${path}.on`, 'When', known([...(x?.on ? [] : [{ id: '', text: 'Choose one' }]), { id: 'merge', text: 'After a merge' }, { id: 'schedule', text: 'On a schedule' }], x?.on), {
        keep: (on) => {
          typePut(spec, `${path}.on`, on || undefined);
          typePut(spec, `${path}.${on === 'schedule' ? 'paths' : 'every'}`, undefined);
        } }),
      x?.on === 'schedule'
        ? text(`${path}.every`, 'How often', 'Such as 12h or 7d. The task is made at the next pulse after it is due, so only while Ravenseat runs.')
        : area(`${path}.paths`, 'Only when one of these files changed', 'One pattern on each line. Example: src/**. Empty: after every merge Ravenseat makes.'),
      text(`${path}.title`, 'Title of the task', 'Empty: the name of the type and when it was made.'),
      area(`${path}.mission`, 'What the task is to do', 'In your own words.', 4),
      el('div', { class: 'registry-head' }, start, el('label', { for: start.id, text: 'Start it by itself' })),
      el('p', { id: `${at}-${path}.start-help`, class: 'setting-explanation', text: 'Off: the task is a proposal that waits for your yes. On: saving here is your yes to each task it makes.' }),
      el('div', { class: 'setting-buttons' }, typeButton('Remove', `Remove trigger ${i + 1}`, demoOn(), () => {
        triggers.splice(i, 1);
        if (!triggers.length) delete spec.triggers;
        draft.faults = draft.faults.filter((f) => !f.at.startsWith('triggers'));
        redrawTypes(`${at}-add-trigger`);
      })));
  };
  const addTrigger = () => {
    spec.triggers = [...triggers, { on: 'merge' }];
    redrawTypes(`${at}-triggers[${triggers.length}].on`);
  };

  const shownAt = new Set([...(own ? [] : ['name']), ...triggers.flatMap((x, i) => ['on', x?.on === 'schedule' ? 'every' : 'paths', 'title', 'mission'].map((k) => `triggers[${i}].${k}`)), 'base', 'mission', 'label', 'gates', 'match.labels', 'match.paths', 'build.client', 'build.model', 'build.effort',
    ...steps.flatMap((_, i) => ['role', 'name', 'client', 'model', 'effort', 'labels', 'paths', 'mostlyPaths'].map((k) => `reviews[${i}].${k}`))]);
  const rest = [draft.said, ...faults.filter((f) => !shownAt.has(f.at)).map((f) => `${faultText(f.text)}.`)].filter(Boolean);
  const nameField = own ? null : typeFields(at, faults, () => draft.name, (_, x) => (draft.name = x ?? ''))({
    path: 'name', label: 'Name', help: 'Small letters, digits and dashes. Example: docs-only', control: (a) => el('input', { ...a, type: 'text', spellcheck: 'false' }) });
  return el(
    'form',
    { class: 'type-form', 'data-type-form': name, 'aria-label': own ? `Change ${own.label}` : 'New task type', onsubmit: (e) => {
      e.preventDefault();
      return saveTypeForm(name, draft, at, shownAt);
    } },
    nameField,
    choice('base', 'Base', known([...(spec.base ? [] : [{ id: '', text: 'Choose one' }]), ...v.shipped.map((s) => ({ id: s.name, text: s.name }))], spec.base), {
      help: own?.open && own.base !== spec.base
        ? `${typeWords(own.open, 'open task')} with this type ${own.open === 1 ? 'keeps its' : 'keep their'} class. New tasks get the new base.`
        : 'What you leave empty below is as the base has it.',
    }),
    el('fieldset', { class: 'type-step' }, el('legend', { text: 'Who builds' }), who('build', true)),
    area('mission', 'Instruction for the builder', 'Added to the mission of each task of this type.', 4),
    el('div', { class: 'type-field' },
      el('span', { class: 'registry-title', text: 'Reviews' }),
      steps.length ? null : el('p', { class: 'setting-explanation', text: spec.reviews ? 'No review: the list in queue.config.json is empty.' : `${TYPE_AS_BASE}: ${ofBase.reviews ?? 'not known'}. Add a step to choose the reviewers yourself.` }),
      steps.length && ofBase.reviews && ofBase.reviews !== 'none'
        ? el('p', { id: `${at}-replaced`, class: 'setting-explanation', text: `Your steps replace the reviewers of ${spec.base}: ${ofBase.reviews}.${left.length ? ` Not among your steps: ${left.join(', ')}.` : ''}` })
        : null,
      steps.map(step),
      el('div', { class: 'setting-buttons' },
        el('button', { id: `${at}-add-step`, type: 'button', class: 'button button-outline', disabled: demoOn(), text: 'Add a review step', onclick: addStep }),
        spec.reviews && !steps.length ? typeButton('Use the reviewers of the base', 'Use the reviewers of the base', demoOn(), () => removeStep(0)) : null)),
    foldable('type-more', name || 'new', 'Name to show, checks, and when it is chosen', el('div', { class: 'type-fields' },
      text('label', 'Name to show', 'Empty: the name.'),
      area('gates', 'Checks to run', 'One command on each line. They run instead of the quick checks of the base.'),
      el('span', { class: 'registry-title', text: 'Choose this type by itself for a new task' }),
      TYPE_WHEN.map((w) => area(`match.${w.key}`, w.label, w.help)))),
    el('div', { class: 'type-field' },
      el('span', { class: 'registry-title', text: 'Make a task by itself' }),
      el('p', { class: 'setting-explanation', text: 'One open task for each trigger, and at most 3 a day in all. What such a task merges sets off no trigger.' }),
      triggers.map(trigger),
      el('div', { class: 'setting-buttons' },
        el('button', { id: `${at}-add-trigger`, type: 'button', class: 'button button-outline', disabled: demoOn(), text: 'Add a trigger', onclick: addTrigger }))),
    rest.length ? el('p', { id: `${at}-said`, class: 'setting-error', role: 'alert', tabindex: '-1', text: rest.join(' ') }) : null,
    el('div', { class: 'setting-buttons' },
      el('button', { type: 'submit', class: 'button button-filled', disabled: demoOn() || draft.busy, text: draft.busy ? 'Saving …' : own ? 'Save' : 'Save the type' }),
      typeButton(own ? 'Discard changes' : 'Discard', own ? `Discard the changes to ${own.label}` : 'Discard the new type', draft.busy, async () => {
        typeDrafts.delete(name);
        redrawTypes();
        if (draft.stale) await getSettings(); // it was changed elsewhere: show it as it is now
        focusSetting(own ? `${at}-change` : 'type-make');
      })),
  );
}

/** Saves a form. A refusal keeps everything that was typed, puts each fault at its field and goes to the first one. */
async function saveTypeForm(name, draft, at, shownAt) {
  if (draft.busy) return;
  Object.assign(draft, { busy: true, faults: [], said: '' });
  redrawTypes();
  const key = name || draft.name.trim();
  try {
    if (!key) throw Object.assign(new Error('a name is needed'), { answer: { fields: [{ at: 'name', text: 'a type needs a name' }] } });
    const answer = await api('/api/setting', { key: `taskTypes.${key}`, value: JSON.stringify(typeClean(draft.spec) ?? {}), stamp: draft.stamp });
    typeDrafts.delete(name);
    messageWithInfo(answer.message, answer);
    update(true); // the choice of types in the task forms
    await getSettings();
    focusSetting(`${typeFormId(key)}-change`);
  } catch (e) {
    const faults = Array.isArray(e.answer?.fields) ? e.answer.fields : [];
    Object.assign(draft, { busy: false, faults, said: faults.length ? '' : e.message, stale: e.answer?.changed === true });
    const first = faults.find((f) => shownAt.has(f.at));
    redrawTypes(first ? `${at}-${first.at}` : `${at}-said`);
  }
}

/** Makes the agent file of a reviewer from a name and a text. It is off until the owner has approved it, as every added helper. */
function reviewerForm(demo) {
  const r = reviewerDraft;
  const field = typeFields('type-reviewer', r.faults, (path) => r[path], (path, x) => (r[path] = x ?? ''));
  return el(
    'form',
    { class: 'type-form', 'data-reviewer-form': '', 'aria-label': 'New reviewer', onsubmit: async (e) => {
      e.preventDefault();
      if (r.busy) return;
      Object.assign(r, { busy: true, faults: [], said: '' });
      try {
        const answer = await api('/api/helper-add', { name: r.name.trim(), text: r.text });
        reviewerDraft = { name: '', text: '', faults: [], said: '' };
        messageWithInfo(`${r.name.trim()} is made. It is used by no review until it is approved: ask for that in the chat.`, answer);
        await getSettings();
        focusSetting('type-reviewer-name');
      } catch (x) {
        const faults = x.answer?.fields ?? [];
        Object.assign(r, { busy: false, faults, said: faults.length ? '' : x.message });
        redrawTypes(`type-reviewer-${faults[0]?.at ?? 'name'}`);
      }
    } },
    el('p', { class: 'setting-explanation', text: 'It becomes an agent file in .claude/agents and is off. Claude reads it, and you approve it in the chat; until then a step that names it is left out.' }),
    field({ path: 'name', label: 'Name', help: 'Small letters, digits and dashes. Example: api-check', control: (a) => el('input', { ...a, type: 'text', spellcheck: 'false' }) }),
    field({ path: 'text', label: 'What it looks for', help: 'In your own words. How it answers is added for you.', control: (a) => el('textarea', { ...a, rows: 5 }) }),
    r.said ? el('p', { class: 'setting-error', role: 'alert', text: r.said }) : null,
    el('div', { class: 'setting-buttons' }, el('button', { type: 'submit', class: 'button button-outline', disabled: demo, text: 'Make the reviewer' })),
  );
}

// ---- The type of a task ----

/** The types a task can have now, from the state: [{ name, label, base }]. */
const typesKnown = () => (Array.isArray(t.data?.taskTypes) ? t.data.taskTypes : []);
const typeLabel = (name) => typesKnown().find((x) => x.name === name)?.label ?? name;

/**
 * The type choice of a task form, or null when there is no type to choose and the task has none. `none`: what the first
 * choice says; `changed` gets the type and its base. A type the task has that is gone or turned off stays a choice, so a save does not take it away unseen.
 */
function typeField({ id, now = '', none, disabled = false, changed }) {
  const list = typesKnown();
  if (!list.length && !now) return null;
  const options = [{ name: '', text: none }, ...list.map((x) => ({ name: x.name, text: `${x.label} (on top of ${x.base})` }))];
  if (now && !list.some((x) => x.name === now)) options.push({ name: now, text: `${now} (not in use, runs as its class)` });
  const select = el('select', { id, disabled }, options.map((o) => el('option', { value: o.name, text: o.text, selected: o.name === now })));
  select.addEventListener('change', () => changed(select.value, list.find((x) => x.name === select.value)?.base));
  return { field: el('div', { class: 'field' }, el('label', { for: id, text: 'Task type' }), select), select };
}
