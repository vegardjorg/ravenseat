// =============================================================
// hooks.js: the board's Plugins tab, "Ravenseat Plugins" (PLUGIN-TAB-1; it was the Hooks side panel, HOOKS-BOARD-1).
//
// One page with five parts: Installed (on or off, the last run, what is missing, the powers it has, Test, Read the code,
// Update, Remove, and the project's own hooks, read only), Catalog (the samples that ship with Ravenseat, by category, with
// a search), Add from link, Create your own and a guide. The data is GET /api/plugins and /api/hooks; every write is POST
// /api/plugin or /api/plugin-power, the same code as `ravenseat plugins` (queue-board/api/hooks.mjs, pluginPowers.mjs).
//
// ADD FROM LINK: "Look up" reads the plugin's own description at one commit and nothing else. The dialog shows it, and the
// files are fetched only when the dialog is answered yes; the answer names the commit that was shown.
// A plugin's texts are somebody else's: they go through el({ text }) only, so markup in them is shown as it is written.
// The board never edits a plugin's code.
//
// The page is kept while the tab is open (pluginsKept, asked by draw.js), so a new queue state never takes what is typed or
// the focus. features.plugins off hides the tab; in demo mode the page says why it is off (the server refuses too).
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md): they share the page's global scope and
// load in order. The pure part is also exported for Node (tests/orchestrator/lib/__tests__/queueBoardHooks.test.ts); the
// page is tested in boardPlugins.test.ts.
// =============================================================
'use strict';

/** A hooks.log result in plain words (lib/userHooks.js logRow). */
const HOOK_RESULTS = {
  ok: 'ran fine',
  refused: 'was refused',
  timeout: 'timed out',
  'junk-output': 'answered with something that was not JSON',
  crashed: 'crashed',
};

/** The seven points where Ravenseat runs a plugin (lib/userHooks.js EVENTS): [event, in plain words, what it is good for]. */
const PLUGIN_POINTS = [
  ['task.added', 'A task is added to the queue', 'Make an issue for it in your tracker.'],
  ['worktree.created', 'A task gets its own working copy', 'Set the copy up. The plugin can stop the step.'],
  ['before.merge', 'Before a task is merged', 'Check the change. The plugin can stop the merge.'],
  ['after.merge', 'After a task is merged', 'Tell the team, or move the issue to done.'],
  ['after.push', 'After the main branch is pushed', 'Start a deploy, or comment on the issue.'],
  ['owner.needed', 'Something waits for you', 'Send yourself a message.'],
  ['queue.idle', 'The queue has nothing left to do', 'Send yourself a message.'],
];
/** Some of the events a plugin can watch (lib/pluginEvents.js): it gets them in batches and can stop nothing. */
const PLUGIN_WATCH = [
  ['gate.finished', 'A gate run is finished'],
  ['task.status-changed', 'A task gets another status'],
  ['question.opened', 'A question is opened for you'],
  ['agent.finished', 'An agent is finished'],
  ['*', 'Everything that happens in the queue'],
];
const PLUGIN_CATEGORIES = [
  ['notify', 'Messages'],
  ['issues', 'Issue trackers'],
  ['checks', 'Checks'],
  ['setup', 'Setup of working copies'],
  ['other', 'Other'],
];
const PLUGIN_DOCS = 'https://github.com/vegardjorg/ravenseat/blob/main/plugin/docs/queue/plugins.md';
const PLUGIN_DEMO_TEXT = 'Not in demo mode: plugins are part of your project, so they are off on the demo board.';
/** Notices of the server that the row already says in its own way (hookCatalog.js noticeLines). */
const PLUGIN_SAID = /^(Not set in your environment|Has these powers|Gets these powers back)/;

/** An event in plain words; one without words of its own is named as it is. */
function eventWords(event) {
  return [...PLUGIN_POINTS, ...PLUGIN_WATCH].find(([e]) => e === event)?.[1] ?? event;
}

/** A watched event: any that is not one of the seven points (lib/pluginEvents.js isWatch, for the events this version sends). */
const isWatched = (event) => !PLUGIN_POINTS.some(([e]) => e === event);

/** The last run as one sentence, or the "no run" sentence. */
function lastRunText(last) {
  if (!last) return 'Last run: none in the hook log yet.';
  const what = HOOK_RESULTS[last.result] ?? (last.result ? String(last.result) : 'ran');
  const when = last.time ? ` at ${String(last.time).replace('T', ' ').slice(0, 16)}` : '';
  const exit = last.exit != null && last.result !== 'ok' ? ` (exit ${last.exit})` : '';
  const note = last.note ? `; note ${last.note}` : '';
  return `Last run${when}: ${what}${exit}${note}.`;
}

/**
 * The timer of a plugin with `poll` in its file, as one sentence, or null. polling: { at, downSince } (queue-board/api/hooks.mjs).
 * show: settings.js localTime.
 */
function pollText(polling, show = localTime) {
  if (!polling) return null;
  if (!polling.at) return 'Timer: it has not looked yet.';
  const service = polling.downSince ? `The service has not answered since ${show(polling.downSince)}. It is tried again, at most 5 minutes apart.` : 'The service answers.';
  return `Timer: last looked at ${show(polling.at)}. ${service}`;
}

/** The marks on a sample: On or Off, Blocks, Edited by you, Not shipped. */
function sampleMarks(s) {
  return [
    s.on ? 'On' : 'Off',
    s.on && s.blocking ? 'Blocks' : null,
    s.copy === 'edited' ? 'Edited by you' : null,
    s.shipped === false ? 'Not shipped in this version' : null,
  ].filter(Boolean);
}

/**
 * The samples and the own hooks of a GET /api/hooks answer: { samples, own, onCount, configError } or { error }. Each
 * sample keeps its fields and gets `marks` and `lastText`; each own hook gets `lastText`. An env entry is { name, set } only.
 */
function hooksView(answer) {
  if (!answer || answer.error || answer.ok === false) return { error: answer?.error ?? answer?.message ?? 'No answer from the board server.' };
  if (!Array.isArray(answer.samples)) return { error: 'This board server sends no hook list. Update Ravenseat and reload the board.' };
  const samples = answer.samples.map((s) => ({
    ...s,
    // Every event the sample runs on (an older server sends `event` only).
    events: Array.isArray(s.events) && s.events.length ? s.events.map(String) : s.event ? [String(s.event)] : [],
    env: (Array.isArray(s.env) ? s.env : []).map((e) => ({ name: String(e?.name ?? ''), set: e?.set === true })),
    marks: sampleMarks(s),
    lastText: lastRunText(s.last),
  }));
  // Under no-event stands only a plugin that is on without an event (lib/userHooks.js NO_EVENT): it has its own row.
  const own = (Array.isArray(answer.own) ? answer.own : []).filter((h) => h.event !== 'no-event').map((h) => ({ ...h, lastText: lastRunText(h.last) }));
  return { samples, own, onCount: samples.filter((s) => s.on).length, configError: answer.configError ?? null };
}

/** The samples by category, in the order of PLUGIN_CATEGORIES, with only those that match the search. */
function catalogGroups(samples, query = '') {
  const q = query.trim().toLowerCase();
  const known = new Set(PLUGIN_CATEGORIES.map(([key]) => key));
  const of = (s) => (known.has(s.category) ? s.category : 'other');
  const hit = (s) => !q || [s.title, s.name, s.purpose, ...s.events, ...s.events.map(eventWords)].join(' ').toLowerCase().includes(q);
  return PLUGIN_CATEGORIES.map(([key, label]) => ({ key, label, rows: samples.filter((s) => of(s) === key && hit(s)) })).filter((g) => g.rows.length);
}

// ---- The page's state (the browser only) ----
const pluginsPage = {
  root: null, // the page while the tab is open
  data: null, // { installed, problems, hooks: hooksView } of the last read
  error: null,
  round: 0, // the newest read; an older answer is dropped
  busy: null, // what runs now, in words
  link: '',
  linkError: null,
  query: '',
  make: { name: '', event: 'after.merge', want: '' },
  made: null,
  makeError: null,
  out: new Map(), // under a plugin's row: { lines, error } or { files, file, text }
};

/** The page is on and open, so a redraw of the board leaves it as it is (draw.js). */
function pluginsKept() {
  const { root } = pluginsPage;
  return !!root && root.parentElement === main && root.dataset.demo === String(demoOn());
}

/** The page is what the user looks at now (Plans hides it without taking it away). */
const pluginsOnScreen = () => pluginsKept() && !document.body.classList.contains('room-plans');

/**
 * A dialog can open: the page is on screen, and nothing is open over it. Every dialog of the board, the command palette and
 * the shortcut overview has a .guard-background (index.html), so an open plugin dialog is never replaced either.
 */
const pluginsFree = () => pluginsOnScreen() && [...document.querySelectorAll('.guard-background')].every((b) => b.hidden);

/** May a dialog open now, after a wait? If not (pluginsFree), a message says that it is ready, and what to press. */
function pluginMayAsk(title, press) {
  if (pluginsFree()) return true;
  message(`${title} is ready to review: open Plugins and press ${press} again`);
  return false;
}

/** A refusal is drawn on the page; when the user has left it, it is said where the user is. Answers its text. */
function pluginRefusal(e) {
  if (!pluginsOnScreen()) message(e.message, true);
  return e.message;
}

/** The link in Settings (settingsLinks, under the tabs). Not drawn in demo mode or while the tab is off. */
function pluginsLink() {
  if ((typeof demoOn === 'function' && demoOn()) || !featureOn('plugins')) return null;
  return el(
    'p',
    { class: 'hooks-link' },
    el('a', {
      href: '#view=plugins',
      id: 'settings-open-plugins',
      text: 'Plugins: Jira, Slack and other integrations, and your own',
      onclick: (e) => {
        e.preventDefault();
        openPlugins();
      },
    }),
  );
}

/** Opens the tab (from Plans, a card or Settings too). A page that is kept reads its list again, so a second press is a refresh. */
function openPlugins() {
  window.QueuePlans?.showQueue?.();
  if (t.selected || t.setting || t.help) closePanel();
  if (t.view !== 'plugins') setView('plugins');
  const kept = pluginsKept();
  draw();
  drawRoomTabs();
  if (kept && !demoOn()) readPlugins();
}

/** Draws the page in the board's main element (draw.js), and reads the list. */
function drawPlugins() {
  main.className = 'board plugins';
  pluginsPage.root = el('div', { class: 'plugins-view', 'data-demo': String(demoOn()) });
  main.append(pluginsPage.root);
  renderPlugins();
  if (!demoOn()) readPlugins();
  if (typeof pluginPanelsAsk === 'function') pluginPanelsAsk('plugins');
}

// ---- Blocking ----
// Turning a plugin off takes its entries away, and --block with them, so the choice is kept in this browser until it is on again.
const PLUGIN_BLOCK_STORE = 'queue-board-plugin-block';
const pluginBlockSave = (picks) => store.setItem(PLUGIN_BLOCK_STORE, JSON.stringify(picks));
/** The kept choices: { <plugin>: true or false }. Broken or empty storage gives none. */
function pluginBlockPicks() {
  try {
    const saved = JSON.parse(store.getItem(PLUGIN_BLOCK_STORE) ?? 'null');
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {}; // error-ignored: no choice, so a plugin is turned on without blocking
  }
}
/** Is an installed plugin on with --block? The catalog knows it for one that ships. Undefined: an older server does not say. */
const pluginBlocking = (p, catalog) => p.blocking ?? catalog.find((s) => s.name === p.name)?.blocking;
/** Keeps how the plugins that are on block now, and forgets the ones that are gone. */
function pluginBlocksSeen({ installed, catalog }) {
  const picks = pluginBlockPicks();
  const now = installed.filter((p) => p.canBlock).map((p) => [p.name, p.on.length ? pluginBlocking(p, catalog) : picks[p.name]]);
  pluginBlockSave(Object.fromEntries(now.filter(([, v]) => typeof v === 'boolean')));
}

/** Reads the list; the page keeps the old one until the answer is here. */
async function readPlugins() {
  const round = ++pluginsPage.round;
  try {
    const [list, hooks] = await Promise.all([api('/api/plugins'), api('/api/hooks').catch((e) => ({ error: e.message }))]);
    if (round !== pluginsPage.round) return;
    pluginsPage.data = { installed: list.installed ?? [], problems: list.problems ?? [], configError: list.configError ?? null, catalog: hooksView({ ok: true, samples: list.catalog ?? [] }).samples, hooks: hooksView(hooks) };
    pluginsPage.error = null;
    pluginBlocksSeen(pluginsPage.data);
  } catch (e) {
    if (round !== pluginsPage.round) return;
    pluginsPage.error = e.message;
  }
  renderPlugins();
  // A plugin that came, went or was switched can have a page in the menu (board/pluginPages.js).
  if (typeof pluginPagesAsk === 'function') pluginPagesAsk();
}

const pluginFocus = (key) => [...(pluginsPage.root?.querySelectorAll('[data-focus]') ?? [])].find((x) => x.dataset.focus === key);

/** Draws the page again from its state. The control that had the focus has it again. */
function renderPlugins() {
  const { root } = pluginsPage;
  if (!root) return;
  const at = root.contains(document.activeElement) ? document.activeElement : null;
  const key = at?.dataset.focus ?? null;
  const caret = at?.selectionStart ?? null;
  root.replaceChildren(...pluginParts());
  const again = key ? pluginFocus(key) : null;
  if (!again) return;
  again.focus();
  if (caret !== null) again.setSelectionRange?.(caret, caret);
}

/**
 * One thing at a time: says what runs, does it, and draws the result. The buttons stay in place (a disabled one would lose
 * the focus); a press while something runs says so.
 */
async function pluginWork(words, work) {
  if (pluginsPage.busy) return void message(`Wait for this to finish: ${pluginsPage.busy}`, true);
  pluginsPage.busy = words;
  renderPlugins();
  try {
    return await work();
  } finally {
    pluginsPage.busy = null;
    renderPlugins();
  }
}

/** A write about one plugin: a refusal is shown in its row (pluginRefusal). Answers null when it was refused. */
async function pluginPost(name, body, filePath = '/api/plugin') {
  try {
    const answer = await api(filePath, body);
    pluginsPage.out.delete(name);
    return answer;
  } catch (e) {
    pluginsPage.out.set(name, { error: true, lines: [pluginRefusal(e)], ask: e.answer?.ask ?? null });
    return null;
  }
}

// ---- The dialog ----

/**
 * Asks in the plugin dialog. buttons: [{ text, value, filled }] after Cancel; value may be a function that is read when the
 * button is pressed. Resolves with the value, or null for Cancel, Escape and a click outside. The focus starts on Cancel.
 */
function pluginDialog({ title, body, buttons }) {
  const box = $('plugin-dialog');
  const background = $('plugin-dialog-background');
  return new Promise((done) => {
    const from = document.activeElement;
    const answer = (value) => {
      background.hidden = true;
      box.replaceChildren();
      box.removeEventListener('keydown', keys);
      background.removeEventListener('click', outside);
      (from?.isConnected ? from : pluginFocus(from?.dataset?.focus))?.focus();
      done(value);
    };
    const keys = (e) => {
      if (e.key !== 'Escape') return void window.QueueA11y.trapKey(e, box);
      e.preventDefault();
      e.stopPropagation();
      answer(null);
    };
    const outside = (e) => {
      if (e.target === background) answer(null);
    };
    const cancel = el('button', { type: 'button', class: 'button button-outline', text: 'Cancel', onclick: () => answer(null) });
    box.replaceChildren(
      el('h2', { id: 'plugin-dialog-title', text: title }),
      el('div', { id: 'plugin-dialog-text', class: 'plugin-dialog-body' }, body),
      el(
        'div',
        { class: 'guard-buttons' },
        cancel,
        buttons.map((b) =>
          el('button', { type: 'button', class: `button ${b.filled ? 'button-filled' : 'button-outline'}`, text: b.text, onclick: () => answer(typeof b.value === 'function' ? b.value() : b.value) }),
        ),
      ),
    );
    box.addEventListener('keydown', keys);
    background.addEventListener('click', outside);
    background.hidden = false;
    cancel.focus();
  });
}

const pluginFact = (label, ...value) => [el('dt', { text: label }), el('dd', null, value)];

/**
 * The powers to say yes to: all ticked, each can be unticked. push-force and owner-answer stand in a list of their own
 * and are not ticked (owner 23.12): the user ticks them. Answers { nodes, may }: may() is what is ticked now. A power this version cannot give
 * is named, with no box.
 */
function powerChoices(powers) {
  const boxes = [];
  const force = (p) => ['push-force', 'owner-answer'].includes(p.power);
  const row = (p) => {
    const words = [el('strong', { text: p.power }), p.what ? `: ${p.what}` : '', p.why ? el('span', { class: 'plugin-why', text: `The plugin says why: ${p.why}` }) : null];
    if (!p.known) return el('li', null, words, el('span', { class: 'plugin-why', text: 'This version of Ravenseat cannot give it.' }));
    const box = el('input', { type: 'checkbox', value: p.power, checked: !force(p) });
    boxes.push(box);
    return el('li', null, el('label', null, box, el('span', null, words)));
  };
  const list = (rows, extra = '') => (rows.length ? el('ul', { class: `plugin-powers${extra}` }, rows.map(row)) : null);
  const strong = powers.filter(force);
  return {
    nodes: [
      list(powers.filter((p) => !force(p))),
      ...strong.filter((p) => p.known).map((p) => el('p', { text: `${p.power} is not ticked. Tick it yourself if you want to give it.` })),
      list(strong, ' is-strong'),
    ],
    may: () => boxes.filter((b) => b.checked).map((b) => b.value),
  };
}

/** The events in words; later: the ones the plugin asks for that this version does not send. */
const eventList = (events, later = []) => [
  events.map((e, i) => [i ? ', ' : null, eventWords(e), ' ', el('code', { text: e })]),
  later.map((e, i) => [i || events.length ? ', ' : null, el('code', { text: e }), ' (needs a newer Ravenseat)']),
];
/** The script that fetches issues and how often, for a plugin that is an issue source (issues: { run, every }). */
const issuesRun = (issues) => [el('code', { text: issues.run }), ` by itself every ${issues.every} while it is on`];
/** When a plugin runs, as one line of its row. Without events it has only commands, panels, pages or issues to fetch. */
const runsWhen = (events, later = [], issues = null) => {
  const some = events.length + later.length > 0;
  const none = `${issues ? 'Nothing else' : 'Nothing'} in the queue starts it: its commands, panels and pages run when they are used.`;
  return el('p', { class: 'plugin-meta' }, issues ? ['Fetches issues: ', issuesRun(issues), '. '] : null, some ? ['Runs when: ', eventList(events, later)] : none);
};
const timeLogWarning = (events) =>
  events.some(isWatched) ? el('p', { class: 'plugin-warning', text: 'It gets whole rows of the time log, which can hold your decisions and answers, setting values and reasons.' }) : null;
const forkWarning = (l) =>
  l.mayBeFork ? el('p', { class: 'plugin-warning', text: 'This commit may come from a fork of that repository: GitHub shows the commits of forks at the same address, and this one was not found on its main branch.' }) : null;

/** The task types and reviewers a plugin brings. on: the answer here turns it on or keeps it on, and so approves its agent files. */
const bringsText = (b, on) => {
  const part = (head, lines) => [el('p', { text: head }), lines.length ? el('ul', { 'aria-label': head }, lines.map((text) => el('li', { text }))) : null];
  const red = b?.reviewers.some((r) => r.level === 'red');
  return [
    (b?.types ?? []).map((t) => part(`Task type ${t.name}, on top of ${t.base}`, t.changes)),
    (b?.reviewers ?? []).map((r) => part(`Reviewer ${r.name}, an agent file (${r.file})`, [`tools: ${r.tools}`, `scan: ${r.level}`, ...r.notes])),
    b?.reviewers.length && on ? el('p', { class: 'plugin-warning', text: `${on} also approves these agent files as reviewers${red ? ', except one with a red scan' : ''}. One that changes later needs a new yes.` }) : null,
  ].flat(2);
};

/** Said with the yes when the dialog named agent files: the server approves none without it. */
const showedAgents = (l) => (l.brings?.reviewers.length ? { agents: true } : {});

/** What the plugin is, runs, reads and when, as the dialog of an add shows it. */
function trustFacts(l) {
  const later = l.laterEvents ?? [];
  const events = l.events.length + later.length > 0;
  return el(
    'dl',
    { class: 'plugin-facts' },
    // The title is the plugin's own choice; the name is its folder and what the commands use.
    pluginFact('Name', el('code', { text: l.name })),
    pluginFact('Author', l.author || 'not named'),
    pluginFact('Source', el('code', { text: l.source })),
    pluginFact('Commit', l.commit ? el('code', { text: l.commit }) : 'None: a folder on this machine, copied as it is now'),
    pluginFact('Version', l.version),
    pluginFact('Files', Number.isInteger(l.fileCount) ? String(l.fileCount) : 'unknown'),
    pluginFact('Runs', el('code', { text: l.run })),
    l.panels?.length ? pluginFact('Panels on the board', l.panels.map((x, i) => [i ? ', ' : null, x.title, ' ', el('code', { text: x.run })])) : null,
    l.pages?.length ? pluginFact('Pages on the board', l.pages.map((x) => x.title).join(', ')) : null,
    events || !l.issues ? pluginFact('When', events ? eventList(l.events, later) : 'Never') : null,
    l.poll ? pluginFact('On a timer', `Every ${l.poll} seconds while it is on`) : null,
    l.issues ? pluginFact('Fetches issues', issuesRun(l.issues)) : null,
    pluginFact('Reads from your environment', l.env.length ? l.env.map((e, i) => [i ? ', ' : null, el('code', { text: e.name }), `${e.help ? ` (${e.help})` : ''}${e.set ? ', set' : e.required ? ', not set' : ', optional'}`]) : 'Nothing'),
  );
}

/** The one dialog of an add. Resolves { on, may } or null. */
function trustDialog(l) {
  const powers = powerChoices(l.cannotTurnOn ? [] : l.powers);
  return pluginDialog({
    title: `Do you trust the source of ${l.title}?`,
    body: [
      el('p', { text: 'A plugin is code that runs on your machine with your rights. Nothing of its code is fetched until you say yes.' }),
      l.description ? el('p', { text: l.description }) : null,
      trustFacts(l),
      timeLogWarning(l.events),
      forkWarning(l),
      bringsText(l.brings, l.cannotTurnOn ? null : '"Add and turn on"'),
      l.cannotTurnOn ? el('p', { class: 'plugin-warning', text: `It cannot be turned on: ${l.cannotTurnOn}. You can add it and leave it off.` }) : null,
      l.cannotTurnOn ? null : el('h3', { text: 'Powers it wants' }),
      l.cannotTurnOn ? null : l.powers.length ? [el('p', { text: 'Untick the ones you do not want to give. Add only gives none.' }), powers.nodes] : el('p', { text: 'None: it can look and answer, and change nothing in the queue.' }),
    ],
    buttons: [
      { text: 'Add only', value: { on: false, may: [] } },
      ...(l.cannotTurnOn ? [] : [{ text: 'Add and turn on', filled: true, value: () => ({ on: true, may: powers.may() }) }]),
    ],
  });
}

// ---- What the buttons do ----

/** Looks a link up, asks, and fetches after the yes. Any refusal stands under the field, and the link stays in it. */
async function addFromLink() {
  const source = pluginsPage.link.trim();
  if (!source) {
    pluginsPage.linkError = 'Paste a link to a plugin on GitHub first, or the path of a folder.';
    renderPlugins();
    return;
  }
  pluginsPage.linkError = null;
  const failed = (e) => {
    pluginsPage.linkError = pluginRefusal(e);
    return null;
  };
  const l = await pluginWork('Reading the description of the plugin', () => api('/api/plugin', { do: 'look', source }).catch(failed));
  if (!l || !pluginMayAsk(l.title, 'Look up')) return;
  const yes = await trustDialog(l);
  if (!yes) return;
  await pluginWork(`Fetching ${l.title}`, async () => {
    const added = await api('/api/plugin', { do: 'fetch', source, commit: l.commit, seen: l.seen, on: yes.on, may: yes.may, ...showedAgents(l) }).catch(failed);
    if (!added) return;
    // What was pasted meanwhile is not this link.
    if (pluginsPage.link.trim() === source) pluginsPage.link = '';
    message(`${l.title} is added${yes.on ? ' and on' : ', and off'}`);
    const lines = [...(added.leftOut?.length ? [`Left out: ${added.leftOut.join(', ')} (such files often hold secrets).`] : []), ...(added.reviewers ?? [])];
    if (lines.length) pluginsPage.out.set(l.name, { lines });
    await readPlugins();
  });
}

/** On or off; block: stop the step instead of a note (a sample that can). */
async function setPlugin(p, on, block = false) {
  await pluginWork(`Turning ${p.title ?? p.name} ${on ? 'on' : 'off'}`, async () => {
    const answer = await pluginPost(p.name, { do: on ? 'on' : 'off', name: p.name, ...(on && block ? { block: true } : {}) });
    if (answer) {
      message(`${p.title ?? p.name} is ${on ? 'on' : 'off'}`);
      if (answer.message) pluginsPage.out.set(p.name, { lines: answer.message.split('\n') });
    }
    await readPlugins();
  });
}

async function takePluginPower(p, power) {
  await pluginWork(`Taking ${power} away from ${p.title}`, async () => {
    const answer = await pluginPost(p.name, { name: p.name, power }, '/api/plugin-power');
    if (answer) message(answer.message);
    await readPlugins();
  });
}

async function testPlugin(p) {
  const plan = await pluginWork(`Getting ready to test ${p.title}`, () => pluginPost(p.name, { do: 'test', name: p.name }));
  if (!plan || !pluginMayAsk(p.title, 'Test')) return;
  const select = p.events.length > 1 ? el('select', { id: 'plugin-test-event' }, p.events.map((e) => el('option', { value: e, text: eventWords(e), selected: e === plan.event }))) : null;
  const event = await pluginDialog({
    title: `Test ${p.title}?`,
    body: [
      [plan.warning ?? []].flat().map((line) => el('p', { text: line })),
      select ? el('p', null, el('label', { for: 'plugin-test-event', text: 'Test it as if this happened: ' }), select) : el('p', { text: `It runs as if this happened: ${eventWords(plan.event)}.` }),
      el('p', { text: `It is stopped after ${plan.limitSec} seconds.` }),
    ],
    buttons: [{ text: 'Run it', filled: true, value: () => select?.value ?? plan.event }],
  });
  if (!event) return;
  await pluginWork(`Testing ${p.title}`, async () => {
    const r = await pluginPost(p.name, { do: 'test', name: p.name, event, run: true });
    if (r) pluginsPage.out.set(p.name, { lines: [r.text ?? []].flat() });
    await readPlugins();
  });
}

/** Shows the plugin's files, or the text of one, under its row. */
async function readPluginCode(p, file = null) {
  await pluginWork(`Reading ${p.title}`, async () => {
    try {
      const before = pluginsPage.out.get(p.name)?.files;
      const q = `name=${encodeURIComponent(p.name)}`;
      const files = (file && before) || (await api(`/api/plugin-file?${q}`)).files;
      const one = file ? await api(`/api/plugin-file?${q}&file=${encodeURIComponent(file)}`) : null;
      pluginsPage.out.set(p.name, { files, file, text: one?.text ?? null });
    } catch (e) {
      pluginsPage.out.set(p.name, { error: true, lines: [pluginRefusal(e)] });
    }
  });
}

async function updatePlugin(p) {
  const l = await pluginWork(`Looking for a new version of ${p.title}`, () => pluginPost(p.name, { do: 'update-look', name: p.name }));
  if (!l) return;
  if (l.upToDate) return void message(`${p.title} is up to date`);
  if (!pluginMayAsk(p.title, 'Update')) return;
  const powers = powerChoices(l.fresh);
  // Only what is new: the user has said yes to the events it has.
  const had = new Set([...p.events, ...(p.laterEvents ?? [])]);
  const events = (l.events ?? []).filter((e) => !p.events.includes(e));
  const later = (l.laterEvents ?? []).filter((e) => !had.has(e));
  const yes = await pluginDialog({
    title: `Update ${p.title}?`,
    body: [
      el(
        'dl',
        { class: 'plugin-facts' },
        pluginFact('Version', `${l.from.version ?? 'unknown'} to ${l.version}`),
        pluginFact('Commit', l.commit ? el('code', { text: l.commit }) : 'None: a folder on this machine'),
        events.length + later.length ? pluginFact('New: also runs when', eventList(events, later)) : null,
        l.issues ? pluginFact('New: also fetches issues', issuesRun(l.issues)) : null,
      ),
      timeLogWarning(events),
      forkWarning(l),
      bringsText(l.brings, l.on ? 'The update' : null),
      l.edited ? el('p', { class: 'plugin-warning', text: 'You have changed files of this plugin. The update writes over them, and your changes are lost.' }) : null,
      l.fresh.length ? [el('h3', { text: 'New powers it wants' }), powers.nodes] : null,
      l.later.length ? el('p', { text: `It also asks for ${l.later.map((x) => x.power).join(', ')}, which this version of Ravenseat cannot give.` }) : null,
      el('h3', { text: `Changed files (${l.changes.length})` }),
      l.changes.length ? l.changes.map((c) => el('details', { class: 'plugin-diff' }, el('summary', null, el('code', { text: c.rel }), ` ${c.change}`), el('pre', { tabindex: 0, text: c.diff.join('\n') }))) : el('p', { text: 'None.' }),
      l.leftOut.length ? el('p', { text: `Left out: ${l.leftOut.join(', ')} (such files often hold secrets).` }) : null,
    ],
    buttons: [{ text: l.edited ? 'Update, lose my changes' : 'Update', filled: true, value: () => ({ may: powers.may() }) }],
  });
  if (!yes) return;
  await pluginWork(`Updating ${p.title}`, async () => {
    const done = await pluginPost(p.name, { do: 'update', name: p.name, commit: l.commit, digest: l.digest, may: yes.may, discardEdits: l.edited === true, ...showedAgents(l) });
    if (done) message(`${p.title} is updated`);
    if (done?.reviewers?.length) pluginsPage.out.set(p.name, { lines: done.reviewers });
    await readPlugins();
  });
}

async function removePlugin(p) {
  const sure = await pluginDialog({
    title: `Remove ${p.title}?`,
    body: el('p', { text: `It is turned off, its powers are taken away, and the folder .ravenseat/hooks/${p.name} is deleted.` }),
    buttons: [{ text: 'Remove', filled: true, value: true }],
  });
  if (!sure) return;
  const send = (more) =>
    pluginWork(`Removing ${p.title}`, async () => {
      const done = await pluginPost(p.name, { do: 'remove', name: p.name, ...more });
      if (done) message(`${p.title} is removed${done.kept ? '. Its files are still there, because they were changed' : done.stuck ? '. Its folder could not be deleted: delete it yourself' : ''}${done.reviewers?.length ? `. ${done.reviewers.join(' ')}` : ''}`);
      await readPlugins();
    });
  await send({});
  const refused = pluginsPage.out.get(p.name);
  // The refusal is said already: under the row, or as a message when the user has left the page.
  if (refused?.ask !== 'discardEdits' || !pluginsFree()) return;
  const discardEdits = await pluginDialog({
    title: `Delete the changed files of ${p.title} too?`,
    body: el('p', { text: refused.lines[0] }),
    buttons: [
      { text: 'Remove, keep the files', value: false },
      { text: 'Remove and delete the files', filled: true, value: true },
    ],
  });
  if (discardEdits !== null) await send({ discardEdits });
}

async function makePlugin() {
  const { name, event, want } = pluginsPage.make;
  pluginsPage.makeError = null;
  await pluginWork('Making the folder', async () => {
    try {
      pluginsPage.made = await api('/api/plugin', { do: 'create', name: name.trim(), event, want });
      pluginsPage.make = { name: '', event, want: '' };
      await readPlugins();
    } catch (e) {
      pluginsPage.makeError = pluginRefusal(e);
    }
  });
}

// ---- The parts of the page ----

const pluginButton = (label, focus, onclick, name = null) =>
  el('button', { type: 'button', class: 'button button-outline button-small', 'data-focus': focus, 'aria-label': name, text: label, onclick });

function pluginSection(id, title, ...inside) {
  return el('section', { class: 'plugins-section', id, 'aria-labelledby': `${id}-title` }, el('h3', { id: `${id}-title`, tabindex: -1, text: title }), inside);
}

/** What stands under a row: a refusal, the lines of a test, or the plugin's files. */
function pluginOutput(p) {
  const out = pluginsPage.out.get(p.name);
  if (!out) return null;
  const close = pluginButton('Close', `close:${p.name}`, () => {
    pluginsPage.out.delete(p.name);
    renderPlugins();
    pluginFocus(`test:${p.name}`)?.focus();
  }, `Close what is shown for ${p.title}`);
  if (!out.files) return el('div', { class: `plugin-output${out.error ? ' is-error' : ''}`, role: out.error ? 'alert' : 'status' }, out.lines.map((line) => el('p', { text: line })), close);
  return el(
    'div',
    { class: 'plugin-output' },
    el('ul', { class: 'plugin-files', 'aria-label': `Files of ${p.title}` }, out.files.map((f) =>
      el('li', null, f.hidden
        ? el('span', { text: `${f.file} (not shown: such files often hold secrets)` })
        : el('button', { type: 'button', class: 'link-button', 'data-focus': `file:${p.name}:${f.file}`, 'aria-current': f.file === out.file ? 'true' : null, text: f.file, onclick: () => readPluginCode(p, f.file) })))),
    out.text === null ? null : el('pre', { tabindex: 0, 'aria-label': out.file, text: out.text }),
    close,
  );
}

function installedRow(p) {
  const on = p.on.length > 0;
  const sampleOf = p.source === 'sample' ? pluginsPage.data.catalog.find((s) => s.name === p.name) : null;
  const missing = p.env.filter((e) => e.required && !e.set);
  const failed = p.last && p.last.result && p.last.result !== 'ok';
  const blocking = pluginBlocking(p, pluginsPage.data.catalog);
  const block = p.canBlock && blocking !== undefined
    ? el('input', {
        type: 'checkbox',
        checked: on ? blocking : pluginBlockPicks()[p.name] === true,
        'data-focus': `block:${p.name}`,
        onchange: (e) => (on ? setPlugin(p, true, e.target.checked) : pluginBlockSave({ ...pluginBlockPicks(), [p.name]: e.target.checked })),
      })
    : null;
  const powers = [...new Set([...p.may, ...p.stored])];
  const code = p.source === 'sample' ? null : pluginButton('Read the code', `code:${p.name}`, () => readPluginCode(p), `Read the code of ${p.title}`);
  return el(
    'div',
    { class: 'plugin-row', 'data-plugin': p.name },
    el(
      'div',
      { class: 'plugin-row-head' },
      el('strong', { class: 'plugin-title', text: p.title }),
      el('span', { class: 'plugin-version', text: `${p.name} ${p.version}` }),
      failed ? el('span', { class: 'badge tone-bad', text: 'Last run failed' }) : null,
      missing.length ? el('span', { class: 'badge tone-warn', text: 'Not ready' }) : null,
      p.paused ? el('span', { class: 'badge tone-warn', text: 'Paused' }) : null,
      sampleOf?.copy === 'edited' ? el('span', { class: 'badge', text: 'Edited by you' }) : null,
      el('label', { class: 'plugin-switch' },
        el('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: on, 'aria-label': `${p.title} on`, 'data-focus': `switch:${p.name}`, onchange: (e) => setPlugin(p, e.target.checked, block?.checked) }),
        on ? 'On' : 'Off'),
    ),
    p.description ? el('p', { text: p.description }) : null,
    runsWhen(p.events, p.laterEvents, p.issues),
    missing.length
      ? el('p', { class: 'plugin-warning', text: `Missing: ${missing.map((e) => `${e.name}${e.help ? ` (${e.help})` : ''}`).join(', ')}. Set ${missing.length > 1 ? 'them' : 'it'} as an environment variable where you start the board, then start the board again.` })
      : null,
    el('p', { class: failed ? 'plugin-warning' : 'plugin-meta', text: lastRunText(p.last) }),
    p.polling ? el('p', { class: p.polling.downSince ? 'plugin-warning' : 'plugin-meta', text: pollText(p.polling) }) : null,
    p.notices.filter((n) => !PLUGIN_SAID.test(n)).map((n) => el('p', { class: 'plugin-meta', text: n })),
    // Where its panels stand, and in which order (board/pluginPanels.js).
    typeof pluginPanelPicker === 'function' ? pluginPanelPicker(p, pluginsPage.data.installed) : null,
    // Which of its pages are in the menu, and where (board/pluginPages.js).
    typeof pluginPagePicker === 'function' ? pluginPagePicker(p, pluginsPage.data.installed) : null,
    block ? el('label', { class: 'plugin-block' }, block, ' Stop the step instead of only a note') : null,
    powers.length
      ? el('ul', { class: 'plugin-powers', 'aria-label': `Powers of ${p.title}` }, powers.map((w) =>
          el('li', null, el('span', null, 'Has the power ', el('strong', { text: w }), p.may.includes(w) ? null : ' again when you turn it on'),
            pluginButton('Take away', `power:${p.name}:${w}`, () => takePluginPower(p, w), `Take away ${w} from ${p.title}`))))
      : el('p', { class: 'plugin-meta', text: 'Powers: none.' }),
    el(
      'div',
      { class: 'plugin-actions' },
      pluginButton('Test', `test:${p.name}`, () => testPlugin(p), `Test ${p.title}`),
      code,
      p.from ? pluginButton('Update', `update:${p.name}`, () => updatePlugin(p), `Update ${p.title}`) : null,
      p.source === 'sample' ? null : pluginButton('Remove', `remove:${p.name}`, () => removePlugin(p), `Remove ${p.title}`),
      p.from ? el('span', { class: 'plugin-meta', text: `From ${p.from}${p.commit ? ` at ${p.commit.slice(0, 7)}` : ''}` }) : null,
      p.source === 'sample' ? el('span', { class: 'plugin-meta', text: `Ships with Ravenseat. Your copy: ${sampleOf?.script ?? p.name}` }) : null,
    ),
    pluginOutput(p),
  );
}

/** One own hook: read only. */
function hookOwnView(h) {
  return el(
    'div',
    { class: 'plugin-row', 'data-own': h.name },
    el('div', { class: 'plugin-row-head' }, el('strong', { class: 'plugin-title', text: h.name }), el('span', { class: 'badge', text: 'Your own hook' })),
    el('p', { class: 'plugin-meta' }, 'Runs when: ', eventList([h.event])),
    el('p', { class: 'plugin-meta' }, 'Runs: ', el('code', { text: h.cmd }), h.required ? ' (required)' : null),
    el('p', { class: 'plugin-meta', text: h.lastText }),
  );
}

function pluginInstalledPart(d) {
  const own = d.hooks.error ? [] : d.hooks.own;
  return pluginSection(
    'plugins-installed',
    `Installed (${d.installed.length})`,
    d.configError ? el('p', { class: 'setting-error', role: 'alert', text: d.configError }) : null,
    d.problems.map((x) => el('p', { class: 'plugin-warning', text: `${x.folder}: ${x.line}` })),
    d.installed.length
      ? longList({ key: 'plugins-installed', label: 'Installed plugins', rows: d.installed, rowKey: (p) => p.name, row: installedRow })
      : el('p', { class: 'plugins-start', text: 'No plugins yet. Turn one on from the catalog below, add one from a link, or make your own.' }),
    d.hooks.error ? el('p', { class: 'setting-error', role: 'alert', text: `Could not read your own hooks: ${d.hooks.error}` }) : null,
    own.length
      ? [
          el('h4', { text: `Your own hooks (${own.length})` }),
          el('p', { class: 'plugin-meta', text: 'Set by hand under hooks in queue.config.json. Change them there.' }),
          longList({ key: 'plugins-own', label: 'Your own hooks', rows: own.map((h, i) => ({ ...h, i })), rowKey: (h) => String(h.i), row: hookOwnView }),
        ]
      : null,
  );
}

function catalogRow(s) {
  const title = s.title ?? s.name;
  const there = s.on || s.copy !== 'none';
  const refused = !there && pluginsPage.out.get(s.name)?.error ? pluginOutput({ name: s.name, title }) : null;
  return el(
    'div',
    { class: 'plugin-row', 'data-sample': s.name },
    el(
      'div',
      { class: 'plugin-row-head' },
      el('strong', { class: 'plugin-title', text: title }),
      there ? el('span', { class: s.on ? 'badge tone-ok' : 'badge', text: s.on ? 'On' : 'Installed, off' }) : null,
      there || s.shipped === false ? null : pluginButton('Turn on', `on:${s.name}`, () => setPlugin({ name: s.name, title }, true), `Turn on ${title}`),
    ),
    el('p', { text: s.purpose }),
    runsWhen(s.events),
    s.env.length ? el('p', { class: 'plugin-meta' }, 'Reads: ', s.env.map((e, i) => [i ? ', ' : null, el('code', { text: e.name }), e.set ? ' (set)' : ' (not set)'])) : null,
    refused,
  );
}

function pluginCatalogPart(d) {
  const box = el('div');
  const fill = () =>
    box.replaceChildren(longList({ key: 'plugins-catalog', label: 'Catalog', groups: catalogGroups(d.catalog, pluginsPage.query), rowKey: (s) => s.name, row: catalogRow, first: 20, empty: 'Nothing in the catalog matches.' }));
  fill();
  const search = el('input', {
    type: 'search',
    id: 'plugins-search',
    class: 'll-search',
    'aria-label': 'Search the catalog',
    placeholder: 'Search the catalog',
    'data-focus': 'search',
    oninput: (e) => {
      pluginsPage.query = e.target.value;
      fill();
    },
  });
  search.value = pluginsPage.query;
  return pluginSection('plugins-catalog', `Catalog (${d.catalog.length})`, el('p', { class: 'plugin-meta', text: 'These ship with Ravenseat. Turning one on copies it into your project.' }), search, box);
}

function pluginLinkPart() {
  const field = el('input', {
    type: 'text',
    id: 'plugin-link',
    inputmode: 'url',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'https://github.com/owner/plugin',
    'aria-describedby': pluginsPage.linkError ? 'plugin-link-help plugin-link-error' : 'plugin-link-help',
    'aria-invalid': pluginsPage.linkError ? 'true' : null,
    'data-focus': 'link',
    oninput: (e) => {
      pluginsPage.link = e.target.value;
    },
  });
  field.value = pluginsPage.link;
  return pluginSection(
    'plugins-link',
    'Add from link',
    el(
      'form',
      {
        class: 'plugin-form',
        onsubmit: (e) => {
          e.preventDefault();
          addFromLink();
        },
      },
      el('label', { for: 'plugin-link', text: 'Link to a plugin on GitHub, or a folder' }),
      field,
      el('p', { id: 'plugin-link-help', class: 'plugin-meta', text: 'You see where it comes from and what it wants before anything is fetched.' }),
      pluginsPage.linkError ? el('p', { id: 'plugin-link-error', class: 'setting-error', role: 'alert', text: pluginsPage.linkError }) : null,
      el('button', { type: 'submit', class: 'button button-filled', 'data-focus': 'look', text: 'Look up' }),
    ),
  );
}

function pluginCreatePart() {
  const { make, made, makeError } = pluginsPage;
  const keep = (key) => (e) => {
    make[key] = e.target.value;
  };
  const option = ([event, words]) => el('option', { value: event, text: words, selected: event === make.event });
  const name = el('input', { type: 'text', id: 'plugin-new-name', autocomplete: 'off', spellcheck: 'false', placeholder: 'my-plugin', 'aria-describedby': 'plugin-new-name-help', 'data-focus': 'new-name', oninput: keep('name') });
  name.value = make.name;
  const want = el('textarea', { id: 'plugin-new-want', rows: 3, 'data-focus': 'new-want', oninput: keep('want') });
  want.value = make.want;
  return pluginSection(
    'plugins-create',
    'Create your own',
    el(
      'form',
      {
        class: 'plugin-form',
        onsubmit: (e) => {
          e.preventDefault();
          makePlugin();
        },
      },
      el('label', { for: 'plugin-new-event', text: 'When should it run?' }),
      el('select', { id: 'plugin-new-event', 'data-focus': 'new-event', onchange: keep('event') },
        el('optgroup', { label: 'At one point' }, PLUGIN_POINTS.map(option)),
        el('optgroup', { label: 'Watch the queue' }, PLUGIN_WATCH.map(option))),
      el('label', { for: 'plugin-new-name', text: 'Name' }),
      name,
      el('p', { id: 'plugin-new-name-help', class: 'plugin-meta', text: 'Lower case letters, digits and -.' }),
      el('label', { for: 'plugin-new-want', text: 'What should it do? (for the text to Claude)' }),
      want,
      makeError ? el('p', { class: 'setting-error', role: 'alert', text: makeError }) : null,
      el('button', { type: 'submit', class: 'button button-outline', 'data-focus': 'make', text: 'Make the folder' }),
    ),
    made
      ? el(
          'div',
          { class: 'plugin-output', role: 'status' },
          el('p', null, el('strong', { text: made.name }), ' is made, and it is off. Its folder:'),
          el('p', null, el('code', { text: made.folder })),
          el('div', { class: 'plugin-actions' },
            pluginButton('Copy the text for Claude', 'copy-claude', () => copyText(made.claude, 'The text is copied. Paste it to Claude.')),
            pluginButton('Copy the path', 'copy-path', () => copyText(made.folder, 'The path is copied.'))),
        )
      : null,
  );
}

function pluginGuidePart() {
  return pluginSection(
    'plugins-guide',
    'Guide',
    el('p', { text: 'A plugin is a small script in its own folder in your project. Ravenseat runs it when something happens in the queue. It is off until you turn it on, and it runs on your machine with your rights, so add only from people you trust.' }),
    el('p', { text: 'These are the seven points where it can run:' }),
    el('ol', { class: 'plugin-points' }, PLUGIN_POINTS.map(([event, words, use]) => el('li', null, el('strong', { text: words }), ' ', el('code', { text: event }), el('span', { text: use })))),
    el('p', { text: 'A plugin can also watch the queue: then it gets what has happened, a few events at a time, and can stop nothing.' }),
    el('p', null, el('a', { href: PLUGIN_DOCS, target: '_blank', rel: 'noopener noreferrer', text: 'Read more about plugins' })),
  );
}

function pluginParts() {
  const { data, error, busy } = pluginsPage;
  const jump = (id, label) =>
    el('button', { type: 'button', class: 'link-button', 'data-focus': `jump:${id}`, text: label, onclick: () => {
      const title = $(`${id}-title`);
      title?.scrollIntoView({ block: 'start' });
      title?.focus({ preventScroll: true });
    } });
  const demo = demoOn();
  const head = el(
    'header',
    { class: 'plugins-head' },
    el('h2', { text: 'Ravenseat Plugins' }),
    el('p', { class: 'plugin-meta', text: 'Small scripts that Ravenseat runs when something happens in the queue. They are not Claude Code plugins.' }),
    demo ? null : el('nav', { class: 'plugins-jump', 'aria-label': 'On this page' }, jump('plugins-link', 'Add from link'), jump('plugins-catalog', 'Catalog'), jump('plugins-create', 'Create your own'), jump('plugins-guide', 'Guide')),
    el('p', { class: 'plugins-busy', role: 'status', text: busy ? `${busy} …` : '' }),
  );
  if (demo) return [head, el('p', { class: 'plugins-start', text: PLUGIN_DEMO_TEXT })];
  return [
    head,
    el(
      'div',
      { class: 'plugins-columns' },
      el(
        'div',
        { class: 'plugins-main' },
        error ? el('p', { class: 'setting-error', role: 'alert', text: `Could not read the plugins: ${error}` }) : null,
        data ? [pluginInstalledPart(data), pluginCatalogPart(data)] : error ? null : el('p', { class: 'empty', text: 'Fetching the plugins …' }),
      ),
      el('div', { class: 'plugins-side' }, pluginLinkPart(), pluginCreatePart(), pluginGuidePart()),
    ),
  ];
}

// Node (tests): the pure part only. In the browser `module` does not exist and this is skipped.
if (typeof module !== 'undefined' && module.exports) module.exports = { HOOK_RESULTS, PLUGIN_POINTS, PLUGIN_WATCH, PLUGIN_CATEGORIES, eventWords, lastRunText, pollText, sampleMarks, hooksView, catalogGroups };
else document.getElementById('show-plugins')?.addEventListener('click', openPlugins);
