// =============================================================
// clients.js: the other coding clients (Codex, Antigravity, OpenCode, the user's own) on the board (CLIENTS-UI-1): the section
// Other clients in Settings, one block per client, and the client choice in Add task (addtask.js) and in the Edit form (edit.js).
//
// Everything said about a client comes from the server (lib/clientPresence.js clientRows, which asks the client's own
// adapter), so nothing here has to change when an adapter does. The board only shows the setup commands to copy; it has
// no route that runs them. The rows come with GET /api/settings; whether each client is installed comes after them, with
// ?part=clients, since looking for a program can take seconds.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them.
// =============================================================
'use strict';

/** The badge for each state the server gives a client; `checking` until ?part=clients has answered. */
const CLIENT_STATES = {
  installed: { text: 'Installed', tone: ' tone-ok' },
  restart: { text: 'Installed, not on PATH', tone: ' tone-ok' },
  missing: { text: 'Not installed', tone: '' },
  unknown: { text: 'Status unknown', tone: '' },
  checking: { text: 'Checking …', tone: '' },
};
const CLIENT_DEMO_TEXT = 'Off in demo mode: settings are view only on the demo board.';

/** The id of a client's switch, also for its launcher key: a link to either goes to the client's block. */
const clientControlId = (key) => `clients-${String(key).split('.')[1]}-autoLaunch`;

/** The state to show for a row: a part that failed, or a row it did not name, is unknown and never "not installed". */
function clientState(row, clients) {
  if (clients.pending) return 'checking';
  return !clients.error && Object.hasOwn(CLIENT_STATES, row.state ?? '') ? row.state : 'unknown';
}

/** The section Other clients in Settings. */
function clientsSection(d) {
  return el(
    'section',
    { id: 'setting-clients', class: 'setting', 'aria-labelledby': 'setting-clients-title', 'data-part': 'clients' },
    el('h3', { id: 'setting-clients-title', class: 'setting-title', text: 'Other clients' }),
    clientsIntro(d.clients),
    d.clients.list.map((r) => clientBlock(r, d)),
    (d.clients.faults ?? []).map(agentFault),
    foldable('agent', 'new', 'Add an agent of your own', agentForm(null, d)),
  );
}

// ---- The agents the user adds (clients.<id>.acp, lib/clients/acp/own.js): add, change and remove ----

/** An entry that is left out: the server's line, and a way to remove it. */
function agentFault({ id, line }) {
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  return el(
    'div',
    { class: 'setting-field', 'data-agent-fault': id },
    el('p', { class: 'setting-explanation', text: line }),
    demoOn() ? null : el('button', { type: 'button', class: 'button button-muted', text: 'Remove', 'aria-label': `Remove ${id}`, onclick: () => saveAgent(id, null, {}, error) }),
    error,
  );
}

/** What each field of the form is. `list`: one item on each line. The first two are always in sight, the rest are folded. */
const AGENT_FIELDS = [
  { key: 'command', label: 'Program', help: 'Its name, or the full path. No arguments here. Example: goose' },
  { key: 'args', label: 'Arguments that make it speak ACP', list: true, help: 'One on each line. Example: acp' },
  { key: 'name', label: 'Name to show', help: 'Empty: the id.' },
  { key: 'company', label: 'Who gets the code', help: 'The company or service its model runs at. It is shown where you choose the agent.' },
  { key: 'fullAccessArgs', label: 'More arguments when it builds', list: true, help: 'One on each line, such as the one that lets it work without asking. A reviewer never gets them.' },
  { key: 'envPass', label: 'Environment variables it may read', list: true, help: 'The names only, one on each line, never a value.' },
  { key: 'signInMethod', label: 'Sign-in method', help: 'Only when it asks for one: the id of the method it offers.' },
  { key: 'settingsFolders', label: 'Its settings files and folders in the project', list: true, help: 'One on each line. They are protected, so a task cannot change how the agent works. Example: .goose' },
];

/** The entry the fields make, without the empty ones. A comment in the file (a key with _ or $) is kept. */
function agentEntry(own, valueOf) {
  const spec = Object.fromEntries(Object.entries(own ?? {}).filter(([k]) => /^[_$]/.test(k)));
  for (const f of AGENT_FIELDS) {
    const text = valueOf(f.key);
    const value = f.list ? text.split(/\r?\n/).filter((x) => x.trim()) : text.trim();
    if (value.length) spec[f.key] = value;
  }
  return spec;
}

/** The form for a new agent (`r` null) or for one that is there. What is wrong with a value is the server's answer. */
function agentForm(r, d) {
  const at = `agent-${r?.id ?? 'new'}`;
  const own = r?.own ?? null;
  const demo = demoOn();
  const inputs = {};
  const field = ({ key, label, help, list }) => {
    const about = { id: `${at}-${key}`, disabled: demo, autocomplete: 'off', spellcheck: 'false', 'aria-describedby': `${at}-${key}-help` };
    inputs[key] = list ? el('textarea', { ...about, rows: 2 }) : el('input', { ...about, type: 'text' });
    inputs[key].value = list ? (own?.[key] ?? []).join('\n') : (own?.[key] ?? '');
    return [el('label', { for: about.id, text: label }), inputs[key], el('p', { id: `${at}-${key}-help`, class: 'setting-explanation', text: help })];
  };
  const auto = el('input', { id: `${at}-auto`, type: 'checkbox', role: 'switch', class: 'switch', checked: own?.autoLaunch === true, disabled: demo });
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const save = () => {
    const id = r?.id ?? inputs.id.value.trim();
    if (!r && d.clients.list.some((x) => x.own && x.id === id)) {
      error.textContent = `${id} is here already. Change it under its own name.`;
      error.hidden = false;
      return null;
    }
    return saveAgent(id, agentEntry(own, (key) => inputs[key].value), { autoLaunch: auto.checked }, error);
  };
  const remove = async () => {
    const sure = await pluginDialog({
      title: `Remove ${r.name}?`,
      body: el('p', { text: 'It is taken out of queue.config.json. A task that still names it waits until you give it another client.' }),
      buttons: [{ text: 'Remove', filled: true, value: true }],
    });
    return sure ? saveAgent(r.id, null, {}, error) : null;
  };
  return el(
    'form',
    {
      'data-agent-form': r?.id ?? '',
      onsubmit: (e) => {
        e.preventDefault();
        return save();
      },
    },
    el('p', {
      class: 'setting-explanation',
      text: demo ? CLIENT_DEMO_TEXT : 'For a coding agent that speaks the Agent Client Protocol (ACP). Ravenseat starts this program on your machine, with full access when it builds, so add only one you trust.',
    }),
    el(
      'div',
      { class: 'plugin-form' },
      r ? null : field({ key: 'id', label: 'Id', help: 'What tasks call it: small letters and digits. Example: goose' }),
      AGENT_FIELDS.slice(0, 2).map(field),
      foldable('agent-more', r?.id ?? 'new', 'More choices', el('div', { class: 'plugin-form' }, AGENT_FIELDS.slice(2).map(field))),
    ),
    el('div', { class: 'registry-head' }, auto, el('label', { for: `${at}-auto`, text: 'Start its ready tasks by itself' })),
    error,
    el(
      'div',
      { class: 'setting-control' },
      el('button', { type: 'submit', class: 'button button-filled', disabled: demo, text: r ? 'Save' : 'Add the agent' }),
      r ? el('button', { type: 'button', class: 'button button-muted', disabled: demo, text: 'Remove', 'aria-label': `Remove ${r.name}`, onclick: remove }) : null,
    ),
  );
}

/** Sends one agent, or null to remove it, to the server, and reads Settings again. A refusal is shown in `error`. */
async function saveAgent(id, spec, more, error) {
  error.hidden = true;
  try {
    const answer = await api('/api/setting', { key: `clients.${id}.acp`, value: spec ? JSON.stringify(spec) : '', ...more });
    clientsAsked = null; // the next form asks again
    messageWithInfo(answer.message, answer);
    await getSettings();
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
  }
}

/** The text under the title: what this is, or that no other client is installed, and why the list could not be read. */
function clientsIntro(c) {
  const none = c.list.length > 0 && c.list.every((r) => clientState(r, c) === 'missing' && !r.used);
  return el(
    'div',
    { 'data-clients-intro': '' },
    el('p', {
      class: 'setting-explanation',
      text: none
        ? `No other coding client is installed, so Claude Code runs every task. Install ${c.list.map((r) => r.name).join(' or ')} to give it a task.`
        : 'Coding clients besides Claude Code that can take a task from this queue.',
    }),
    c.error ? el('p', { class: 'setting-meta', text: c.error }) : null,
  );
}

/** One client: its state, what it can do, its switch, its launcher command and how to set it up. */
function clientBlock(r, d) {
  return el(
    'div',
    { class: 'setting-field', role: 'group', 'aria-labelledby': `clients-${r.id}-title`, 'data-client': r.id },
    clientFacts(r, d.clients),
    clientSwitch(r, d),
    clientLauncher(r, d),
    foldable('client', r.id, `How to start with ${r.name}`, clientSteps(r)),
    r.own ? foldable('agent', r.id, `Change or remove ${r.name}`, agentForm(r, d)) : null,
  );
}

/** The part of a block that ?part=clients fills in: text only, with no control (clientsLanded replaces it). */
function clientFacts(r, clients) {
  const state = clientState(r, clients);
  const hooks = !r.commands ? 'none for this client' : r.hooks === true ? 'set up' : r.hooks === false ? 'not set up' : 'could not be read';
  return el(
    'div',
    { 'data-client-facts': r.id },
    el(
      'div',
      { class: 'registry-head' },
      el('span', { id: `clients-${r.id}-title`, class: 'registry-title', text: r.name }),
      el('span', { class: `badge${CLIENT_STATES[state].tone}`, 'data-state': state, text: CLIENT_STATES[state].text }),
    ),
    state === 'restart'
      ? el('p', { class: 'setting-explanation', text: `Ravenseat starts ${r.bin} from ${r.dir}. A restart of Claude Code and its terminal is only needed to type ${r.bin} in a terminal.` })
      : null,
    // Always in sight, never a tip, until the adapter says otherwise.
    r.facts.status ? el('p', { class: 'setting-meta', 'data-client-status': r.id }, el('strong', { text: r.facts.status })) : null,
    el('ul', { class: 'setting-explanation' }, r.facts.limits.map((x) => el('li', { text: x }))),
    el('p', { class: 'setting-meta', text: `Ravenseat hooks: ${hooks} · Used by ${r.openTasks} open ${r.openTasks === 1 ? 'task' : 'tasks'}` }),
    el('p', { class: 'setting-meta', text: `Work for ${r.name} is sent to ${r.commands ? 'its provider, ' : ''}${r.provider}.` }),
  );
}

/** The switch clients.<id>.autoLaunch, with why a launch cannot work yet, or why it is locked in demo mode. */
function clientSwitch(r, d) {
  const row = registryRow(d, `clients.${r.id}.autoLaunch`);
  if (!row) return null;
  const id = clientControlId(row.key);
  const demo = demoOn();
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const send = settingSender(row, id, error, () => (clientsAsked = null)); // the next form asks again
  const box = registryControl(row, id, send);
  box.disabled = demo;
  const why = demo ? CLIENT_DEMO_TEXT : r.launchBlock ? `A launch cannot work yet: ${r.launchBlock}.` : null;
  return [
    el('div', { class: 'registry-head' }, box, el('label', { for: id, text: row.title })),
    el('p', { id: `${id}-help`, class: 'setting-explanation' }, why ?? 'On: ready tasks for this client start by themselves. Off: you start each one by hand.'),
    row.changed ? changedLine(row, demo ? null : (text, button) => send(text, button, () => {})) : null,
    error,
  ];
}

/** The launcher command: a file setting, so its value, the file and the key. */
function clientLauncher(r, d) {
  const row = registryRow(d, `clients.${r.id}.launch`);
  if (!row) return null;
  const set = Array.isArray(row.value) && row.value.length > 0;
  return el(
    'p',
    { class: 'setting-meta' },
    'Launcher command: ',
    set ? el('code', { text: row.value.join(' ') }) : 'not set',
    '. Change it in ',
    el('code', { text: r.configFile }),
    ', key ',
    el('code', { text: row.key }),
    '.',
  );
}

/** The steps with commands to copy: the setup, or, for a client with nothing to set up, how it is installed and signed in to. */
function clientSteps(r) {
  if (!r.commands)
    return el(
      'ol',
      { class: 'setting-explanation' },
      // No cliChip: its label sends the command to Claude Code, and these two are for a terminal.
      r.own
        ? el('li', { text: 'Install it and sign in to it in your own terminal, as its own guide says.' })
        : [el('li', null, 'Install it, in your own terminal: ', el('code', { text: r.install })), el('li', null, 'Sign in, in your own terminal: ', el('code', { text: r.signInWith }))],
      // tracks.launchEnvPass gives a variable to every client that is launched, so an own agent's key goes in its own field.
      el('li', {
        text: `Or name the variable with your provider's key in ${r.own ? `the field "Environment variables it may read" below, in "Change or remove ${r.name}"` : 'the setting tracks.launchEnvPass'}. Ravenseat cannot tell if it is signed in, and reads no sign-in file.`,
      }),
    );
  return el(
    'ol',
    { class: 'setting-explanation' },
    el('li', null, 'See what setup would change. Nothing is written: ', cliChip(r.commands.dry)),
    el('li', null, 'Set it up. It prints an id for the undo: ', cliChip(r.commands.apply)),
    el('li', null, 'To undo, put that id in place of <id>: ', cliChip(r.commands.undo)),
  );
}

/** Whether the server's answer has a list. An empty one with an error is a failure (api/settings.mjs clientsView), not "none". */
const hasClientList = (clients) => Array.isArray(clients?.list) && (clients.list.length > 0 || !clients.error);

/**
 * The clients part has answered (settings.js settingsLater): the text of the section is drawn again in place. The
 * switches are left alone, so one being saved, its error, an open fold and the focus are kept. Without a list (it
 * failed) the rows stay as they were and their state is unknown.
 */
function clientsLanded(d, clients) {
  d.clients = hasClientList(clients)
    ? clients
    : { list: d.clients.list, error: clients?.error ?? 'Could not look for the other clients.' };
  const old = panel.querySelector('[data-part="clients"]');
  if (!old) return;
  const facts = d.clients.list.map((r) => [r, old.querySelector(`[data-client-facts="${CSS.escape(r.id)}"]`)]);
  // The first answer had no rows (its own error): no switch to keep, so the whole section is drawn.
  if (facts.some(([, now]) => !now)) return old.replaceWith(settingsShape(clientsSection(d)));
  old.querySelector('[data-clients-intro]').replaceWith(clientsIntro(d.clients));
  for (const [r, now] of facts) now.replaceWith(clientFacts(r, d.clients));
}

// ---- The client choice on a task ----
/** The last list for the forms, so a form drawn again (the board polls) has its choice at once. */
let clientsKnown = [];
/** The host's client when it is not Claude Code, from the same answer. */
let clientsHost = null;
/** A client is chosen for tasks on the Routing tab, from the same answer. */
let clientsRouted = false;
/** The last ask, shared by the forms for a minute: the Edit form is drawn again often, and the server starts reg.exe. */
let clientsAsked = null;

/** Fills clientsKnown from the server. When that fails the last list stays, and the next form asks again. */
function readClients(now = Date.now()) {
  if (clientsAsked && now - clientsAsked.at < 60_000) return clientsAsked.done;
  const ask = { at: now, done: null };
  clientsAsked = ask;
  const load = async () => {
    let got = null;
    try {
      const answer = await api('/api/settings?part=clients');
      if (hasClientList(answer?.clients)) got = answer.clients;
    } catch {
      // error-ignored: a form without the choice is the form as it always was
    }
    if (clientsAsked !== ask) return; // a setting was saved meanwhile: this answer is from before it
    if (got) [clientsKnown, clientsHost, clientsRouted] = [got.list, got.host ?? null, got.routed === true];
    else clientsAsked = null;
  };
  ask.done = load();
  return ask.done;
}

/** Why the client cannot take the task, or null. The task's own delivery wins over its class. */
function clientRefusal(row, klass, delivery = null) {
  return (delivery ? row?.refuses?.byDelivery?.[delivery] : row?.refuses?.byClass?.[klass]) ?? null;
}

/**
 * The client choice for a form: hidden until a client other than Claude is installed, used, or already on the task
 * (`kept`). `klass()` gives the form's class now; explain() writes why the chosen client cannot take it. The reason stops
 * nothing: the queue stores such a task too, with the same warning.
 * @param {{ id: string, now?: string, kept?: string, klass: () => string, delivery?: string|null, disabled?: boolean,
 *   changed: (value: string) => void }} o
 */
function clientField(o) {
  const select = el('select', { id: o.id, 'aria-describedby': `${o.id}-why`, disabled: o.disabled });
  const why = el('p', { id: `${o.id}-why`, class: 'field-help', role: 'status' });
  const field = el('div', { class: 'field', hidden: true }, el('label', { for: o.id, text: 'Client' }), select, why);
  let value = o.now ?? '';
  const explain = () => {
    why.textContent = clientRefusal(clientsKnown.find((r) => r.id === (value || (clientsRouted ? null : clientsHost))), o.klass(), o.delivery) ?? '';
  };
  const fill = () => {
    const own = [o.kept, value].filter(Boolean);
    const rows = clientsKnown.filter((r) => r.used || r.state === 'installed' || r.state === 'restart' || own.includes(r.id));
    // Another client is the host: it is the default, and Claude Code is a choice of its own.
    const host = clientsKnown.find((r) => r.id === clientsHost);
    const options = host
      ? [{ id: '', name: `${host.name} (default)` }, { id: 'claude', name: 'Claude Code' }, ...rows.filter((r) => r !== host)]
      : [{ id: '', name: 'Claude Code (default)' }, ...rows];
    // The choice on the Routing tab is the default then, and the client that leads is one to choose by name, as the others.
    if (clientsRouted) options.splice(0, 1, { id: '', name: 'The choice on the Routing tab (default)' }, { id: host?.id ?? 'claude', name: host?.name ?? 'Claude Code' });
    for (const id of own) if (!options.some((x) => x.id === id)) options.push({ id, name: id });
    select.replaceChildren(...options.map((x) => el('option', { value: x.id, text: x.name })));
    select.value = value;
    field.hidden = options.length < 2;
    explain();
  };
  select.addEventListener('change', () => {
    value = select.value;
    explain();
    o.changed(value);
  });
  fill();
  readClients().then(fill);
  return { field, explain, value: () => value, lock: (locked) => (select.disabled = locked) };
}
