// =============================================================
// routing.js: the Routing tab (ROUTE-BOARD-1): one row per kind of work, with a client, a model and an effort to choose.
//
// The rows come with every state (t.data.routing, data/routing.mjs), so a change made with `ravenseat route` shows on the
// next poll. A change here runs that same command (POST /api/action, route-set and route-reset), so both save the same
// setting. When the adversarial review starts is saved with `ravenseat settings set` (/api/setting, and adv-review-starts for
// the list). Which clients cannot be chosen, and why, is asked when the tab opens (GET /api/routing): it starts the clients'
// own sign-in check. Until it has answered no other client can be chosen.
// When a save is refused the row keeps the value the server has, and the reason stands under it.
//
// Classic script, shares the board's scope (see docs/board.md). Tested in lib/__tests__/boardRouting.test.ts.
// =============================================================
'use strict';

const ROUTING_LOOK_MS = 60_000;
/** looks: the last answer of /api/routing. problems: per row, why its last save was refused. drawn: what the page shows. */
const routing = { root: null, looks: null, looksError: null, asked: 0, asking: false, saving: false, problems: {}, drawn: '' };

$('show-routing')?.addEventListener('click', () => {
  window.QueuePlans?.showQueue?.();
  if (t.selected || t.setting || t.help) closePanel();
  if (t.view !== 'routing') {
    routing.asked = 0; // opened again: the owner may have signed in since
    setView('routing');
  }
  draw();
  drawRoomTabs();
});

/** The tab is open and drawn: a redraw of the board fills it in place, so the focus stays where it was. */
const routingKept = () => routing.root !== null && routing.root.parentElement === main;

/** Draws the tab in the board's main element (draw.js). */
function drawRouting() {
  routing.root = el('section', { class: 'routing-view', 'aria-labelledby': 'routing-title' });
  routing.drawn = '';
  main.append(routing.root);
  routingFill();
}

/** Asks which clients can be chosen, at most once a minute. The demo board asks nothing: it changes no setting. */
async function routingAsk() {
  if (routing.asking || demoOn() || !t.key || t.keyInvalid || Date.now() - routing.asked < ROUTING_LOOK_MS) return;
  routing.asking = true;
  try {
    const answer = await api('/api/routing');
    routing.looks = { refusals: answer.refusals ?? {}, out: answer.out ?? [], models: answer.models ?? {} };
    routing.looksError = null;
  } catch (e) {
    routing.looks = null;
    routing.looksError = e.message;
  }
  routing.asked = Date.now();
  routing.asking = false;
  if (t.view === 'routing') routingFill();
}

/** Fills the open tab when something it shows has changed, and gives the focus back to the same control. */
function routingFill() {
  if (!routingKept()) return;
  routingAsk();
  const d = t.data?.routing;
  const look = JSON.stringify([!!t.data, d, t.error, routing.looks, routing.looksError, routing.saving, routing.problems, demoOn()]);
  if (look === routing.drawn) return;
  routing.drawn = look;
  const had = routing.root.contains(document.activeElement) ? document.activeElement.id : routing.focus;
  if (!d) {
    routing.root.replaceChildren(el('p', { class: 'empty', text: !t.data && !t.error ? 'Fetching the queue …' : `Who does what could not be read${t.error ? `: ${t.error}` : ''}.` }));
    return;
  }
  const locked = routing.saving || demoOn();
  const changed = d.rows.some((r) => r.set || r.problem) || d.others.length > 0;
  // replaceChildren writes a null as the word "null", so the parts that are not there are taken out first.
  const parts = [
    el(
      'div',
      { class: 'routing-head' },
      el('h2', { id: 'routing-title', tabindex: '-1', text: 'Who does what' }),
      el('button', { type: 'button', id: 'routing-reset', class: 'button button-muted', disabled: locked || !changed, text: 'Set everything back', onclick: () => routingReset(d) }),
    ),
    el('p', { class: 'routing-note', text: `${d.hostName} runs the queue. "Standard" names who does a row that has no choice of its own. One client is enough. Mix them any way you like.` }),
    el('p', { class: 'routing-note', text: `A choice sends code to the company behind the client: ${d.companies.map((c) => `${c.name} to ${c.company}`).join(', ')}.` }),
    ...d.notes.map((text) => el('p', { class: 'routing-note', text })),
    demoOn() ? el('p', { class: 'routing-note', text: 'Not in demo mode: go back to your own board to change who does what.' }) : null,
    routing.looksError ? el('p', { class: 'setting-error', role: 'alert', text: `The board could not see which clients can be used, so no other client can be chosen now: ${routing.looksError}` }) : null,
    routingProblem('reset'),
    el(
      'table',
      { class: 'routing-table' },
      el('thead', {}, el('tr', {}, ['Work', 'Client', 'Model', 'Effort', 'Code goes to'].map((text) => el('th', { scope: 'col', text })))),
      el('tbody', {}, d.rows.map((r) => routingRow(r, d, locked))),
    ),
    d.others.length ? el('p', { class: 'routing-note', text: `Also set by hand in queue.config.json: ${d.others.map((o) => `${o.role} ${o.who ? `is set to ${o.who}` : `runs on ${d.hostName}, because the setting is wrong`}${o.model ? ` (model ${o.model})` : ''}${o.effort ? ` (effort ${o.effort})` : ''}`).join('; ')}.` }) : null,
    routingTriggers(d, locked),
    el('p', { class: 'routing-note' }, 'The same from the chat: ', el('code', { text: 'ravenseat route' }), '.'),
  ];
  routing.root.replaceChildren(...parts.filter(Boolean));
  // While a save runs every control is off, and one that is off cannot hold the focus: it gets it back afterwards.
  routing.focus = routing.saving ? had : null;
  if (had && !routing.saving) $(had)?.focus();
}

const routingProblem = (kind) => (routing.problems[kind] ? el('p', { class: 'setting-error', role: 'alert', text: `Not saved: ${routing.problems[kind]}` }) : null);

/** Asks before every choice is taken away, and names each one that goes. */
async function routingReset(d) {
  const model = (x) => `${x.mixed ? ` (${x.mixed})` : x.model ? `, model ${x.model}` : ''}${x.effort ? `, effort ${x.effort}` : ''}`;
  const goes = [
    ...d.rows.filter((r) => r.set || (r.problem && r.kind !== 'security')).map((r) => `${r.title}: ${r.problem ? 'the wrong setting' : `${r.who}${model(r)}`}`),
    ...d.others.map((o) => `${o.role} (set by hand): ${o.who ? `${o.who}${model(o)}` : 'the wrong setting'}`),
  ];
  const sure = await pluginDialog({
    title: 'Set everything back?',
    body: [el('p', { text: 'These choices are removed, and each kind of work goes back to its standard:' }), el('ul', null, goes.map((text) => el('li', { text })))],
    buttons: [{ text: 'Set everything back', filled: true, value: true }],
  });
  if (sure) await routingSave('reset', { type: 'route-reset' }, 'Every row is back to its standard');
  // The button is off when nothing is left to set back, so the focus goes to the heading; else it stays on the button.
  $(sure && !routing.problems.reset ? 'routing-title' : 'routing-reset')?.focus();
}

/**
 * Where the code of one row goes: to the company of the client that is set, and to the one that does it instead only when that
 * client is sure not to run (`out`: not installed or not signed in). An adversarial agent has no stand-in.
 */
function routingNowOf(r, d) {
  const able = r.clients.filter((c) => !routing.looks?.out.includes(c));
  if (able.length === r.clients.length) return r.goesTo;
  const now = (able.length || r.kind === 'adversarial' ? able : [d.host]).map((id) => d.companies.find((c) => c.id === id) ?? { name: id, company: id });
  if (!now.length) return 'No company: nobody does it now';
  return `${[...new Set(now.map((c) => c.company))].join(' and ')}: ${now.map((c) => c.name).join(' and ')} does it now`;
}

function routingRow(r, d, locked) {
  const refused = routing.looks?.refusals[r.kind] ?? {};
  const nameOf = (id) => d.companies.find((c) => c.id === id)?.name ?? id;
  // The words of waitingWhy in lib/routeTable.js: only a client that is out has a stand-in, any other may still get the code.
  const waits = (c) =>
    routing.looks.out.includes(c)
      ? `${nameOf(c)} cannot do this now: ${refused[c]}.${r.kind === 'adversarial' ? '' : ` ${d.hostName} does it until then.`}`
      : `${nameOf(c)} cannot be chosen now: ${refused[c]}. It is still set, so the code can still go to ${d.companies.find((x) => x.id === c)?.company ?? c}.`;
  const lines = [
    r.problem ? `The setting is wrong, so ${d.hostName} does it: ${r.problem}.` : null,
    r.clients.filter((c) => refused[c]).map(waits).join(' '),
    r.effortWarn,
  ];
  return el(
    'tr',
    { 'data-kind': r.kind },
    el('th', { scope: 'row' }, el('span', { class: 'routing-work', text: r.title }), el('span', { class: 'routing-what', text: r.what }), lines.filter(Boolean).map((text) => el('span', { class: 'routing-warn', text })), routingProblem(r.kind)),
    el('td', { 'data-label': 'Client' }, r.takesClient ? routingClient(r, d, refused, locked, nameOf) : el('span', { text: `${r.who}, which runs the queue` })),
    el('td', { 'data-label': 'Model' }, r.takesModel ? routingModel(r, d, locked) : el('span', { text: 'Its usual model' })),
    el('td', { 'data-label': 'Effort' }, r.efforts.length ? routingEffort(r, d, locked) : el('span', { text: r.effortNote })),
    el('td', { 'data-label': 'Code goes to', text: routingNowOf(r, d) }),
  );
}

/** The clients of one row: the standard first, then each client; one that cannot be chosen says why. */
function routingClient(r, d, refused, locked, nameOf) {
  // For tasks the client that leads is the standard itself; a model alone (`set`) does not make it a choice of client.
  const now = r.set && !(r.ofTasks && r.clients[0] === d.host) ? r.clients.join(',') : 'standard';
  const why = (id) => refused[id] ?? (routing.looks || id === d.host ? null : routing.looksError ? 'not known if it can be used' : 'checking …');
  const ids = d.companies.map((c) => c.id).filter((id) => !r.ofTasks || id !== d.host);
  const free = ids.filter((id) => !why(id));
  // The adversarial review also takes two: every pair that can run, and the one that is set.
  const pairs = r.kind === 'adversarial' ? free.flatMap((a, i) => free.slice(i + 1).map((b) => `${a},${b}`)) : [];
  if (now.includes(',') && !pairs.some((p) => p.split(',').every((x) => r.clients.includes(x)))) pairs.push(now);
  const isNow = (value) => (value.includes(',') && now.includes(',') ? value.split(',').every((x) => r.clients.includes(x)) : value === now);
  const select = el(
    'select',
    { id: `routing-client-${r.kind}`, 'aria-label': `Client for ${r.title}`, disabled: locked },
    el('option', { value: 'standard', selected: isNow('standard'), text: r.standard }),
    // The closed list shows the chosen one and cuts a long text, so that one has its name only; its reason stands under the row's title.
    ids.map((id) => el('option', { value: id, selected: isNow(id), disabled: !!why(id), text: why(id) && !isNow(id) ? `${nameOf(id)}: ${why(id)}` : nameOf(id) })),
    pairs.map((p) => el('option', { value: p, selected: isNow(p), text: p.split(',').map(nameOf).join(' and ') })),
  );
  select.addEventListener('change', () => routingSave(r.kind, { type: 'route-set', kind: r.kind, client: select.value }, `${r.title}: ${select.selectedOptions[0].textContent}`));
  return select;
}

/** The client a model or an effort of this row is saved for; undefined: one must be chosen first. */
const routingOwner = (r, d) => r.set?.client ?? (r.ofTasks ? d.host : undefined);

/** The effort of one row. It is saved with the model that stands there, since the command replaces the whole choice. */
function routingEffort(r, d, locked) {
  const id = `routing-effort-${r.kind}`;
  const client = routingOwner(r, d);
  const why = client ? r.effortNote : 'Choose a client first.';
  const select = el(
    'select',
    { id, 'aria-label': `Effort for ${r.title}`, 'aria-describedby': why ? `${id}-why` : null, disabled: locked || !client },
    el('option', { value: '', selected: !r.effort, text: 'Its usual effort' }),
    r.efforts.map((x) => el('option', { value: x, selected: x === r.effort, text: x })),
  );
  select.addEventListener('change', () => routingSave(r.kind, { type: 'route-set', kind: r.kind, client, ...(r.model ? { model: r.model } : {}), ...(select.value ? { effort: select.value } : {}) }, `${r.title}: ${select.value ? `effort ${select.value}` : 'its usual effort'}`));
  return why ? el('div', null, select, el('span', { id: `${id}-why`, class: 'routing-info', text: why })) : select;
}

/** The model of one row: a list for a client whose names are known, else a field. A row on its standard has no model of its own. */
function routingModel(r, d, locked) {
  const id = `routing-model-${r.kind}`;
  const client = routingOwner(r, d);
  const known = r.models ?? routing.looks?.models[client] ?? [];
  const why = client ? r.mixed : 'Choose a client first.';
  const attr = { id, 'aria-label': `Model for ${r.title}`, 'aria-describedby': why ? `${id}-why` : null, disabled: locked || !client };
  const save = (model) => {
    // Tasks of the client that leads have no client to name: without a model they are back to the standard. With an effort the client
    // stays named, and the word `standard` takes the models of the task types away.
    const back = r.ofTasks && client === d.host && !model;
    const keeps = r.effort ? { effort: r.effort } : {};
    const body = back && !r.effort ? { client: 'standard' } : { client, ...(model || back ? { model: model || 'standard' } : {}), ...keeps };
    routingSave(r.kind, { type: 'route-set', kind: r.kind, ...body }, `${r.title}: ${model || 'its usual model'}`);
  };
  if (client && !known.length) {
    const field = el('input', { ...attr, type: 'text', value: r.model ?? '', placeholder: 'Its usual model', autocomplete: 'off', spellcheck: 'false', maxlength: 120 });
    field.addEventListener('change', () => save(field.value.trim()));
    return field;
  }
  const names = r.model && !known.includes(r.model) ? [...known, r.model] : known;
  const select = el(
    'select',
    attr,
    r.mixed ? el('option', { value: 'mixed', selected: true, disabled: true, text: 'Mixed' }) : null,
    el('option', { value: '', selected: !r.mixed && !r.model, text: 'Its usual model' }),
    names.map((m) => el('option', { value: m, selected: m === r.model, text: m })),
  );
  select.addEventListener('change', () => save(select.value));
  return why ? el('div', null, select, el('span', { id: `${id}-why`, class: 'routing-info', text: why })) : select;
}

/** The label of each check box in routingStarts; the text above them (advStartsField) says what each one reads. */
const ROUTING_STARTS = { push: 'Before a push', plan: 'When a plan has changed', investigation: 'When an investigation is delivered', dplus: 'When a critical (D+) task is delivered' };

/** The other starts: the text of Settings with a check box for each. Each is on by itself, also when "Start by itself" is off. */
function routingStarts(row, locked) {
  const field = advStartsField(row);
  if (!field) return null;
  field.id = 'routing-adv-starts'; // Settings can be open beside the tab, with the same field in it
  field.setAttribute('role', 'group');
  field.setAttribute('aria-label', row.title);
  const chosen = Array.isArray(row.value) ? row.value : [];
  for (const kind of row.all) {
    const box = el('input', { id: `routing-adv-start-${kind}`, type: 'checkbox', checked: chosen.includes(kind), disabled: locked });
    box.addEventListener('change', () => {
      const starts = row.all.filter((x) => (x === kind ? box.checked : chosen.includes(x)));
      routingSave('triggers', { type: 'adv-review-starts', starts }, `${row.title}: ${starts.join(', ') || 'none'}`);
    });
    field.append(el('div', { class: 'routing-trigger' }, box, el('label', { for: box.id, text: ROUTING_STARTS[kind] ?? kind })));
  }
  return field;
}

/** When the adversarial review starts: the three settings there are, as in Settings. */
function routingTriggers(d, locked) {
  const on = el('input', { id: 'routing-adv-on', type: 'checkbox', checked: d.triggers.enabled, disabled: locked });
  on.addEventListener('change', () => routingSave('triggers', { key: 'adversarialReview.enabled', value: on.checked ? 'on' : 'off' }, `External review by itself: ${on.checked ? 'on' : 'off'}`, '/api/setting'));
  const every = el('input', { id: 'routing-adv-every', type: 'number', min: 1, max: 500, value: d.triggers.every, disabled: locked || !d.triggers.enabled });
  every.addEventListener('change', () => routingSave('triggers', { key: 'adversarialReview.everyCommits', value: every.value }, `External review every ${every.value} commits`, '/api/setting'));
  return el(
    'fieldset',
    { class: 'routing-triggers' },
    el('legend', { text: 'When the external review starts' }),
    el('div', { class: 'routing-trigger' }, on, el('label', { for: on.id, text: 'Start by itself' })),
    el('div', { class: 'routing-trigger' }, el('label', { for: every.id, text: 'Merged commits between two reviews' }), every),
    d.triggers.starts ? foldable('adv-review-more', 'routing', 'More', routingStarts(d.triggers.starts, locked)) : null, // as in Settings
    routingProblem('triggers'),
  );
}

/** Saves one change. The rows are then drawn from what the server has, so a refused one shows its old value and the reason. */
async function routingSave(kind, body, done, to = '/api/action') {
  routing.saving = true;
  routing.problems = {};
  routingFill();
  try {
    const answer = await writeWithGuard(to, body);
    if (answer) messageWithInfo(done, answer);
    clientsAsked = null; // board/clients.js: the next task form asks again who is the default
    await update(true);
  } catch (e) {
    routing.problems = { [kind]: e.message };
  }
  routing.saving = false;
  routing.drawn = ''; // also when nothing changed: the control must leave the value that was not saved
  routingFill();
}
