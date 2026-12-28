// =============================================================
// advReview.js: the external review on the board (ADV-REVIEW-2): the section External review in Settings, the
// counter at the top with its box (the last result, what is missing, Run now) and the last results under Checks.
//
// Everything shown comes with the state (t.data.advReview, queue-board/data/advReview.mjs); whether a client is installed
// comes with Settings (board/clients.js). The writes are the terminal's own commands: `ravenseat settings set` and
// `ravenseat xreview now`.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them.
// =============================================================
'use strict';

const ADV_TITLE = 'External review';
/** builtIn: it runs in the session itself, so there is no client to install. */
const ADV_AGENTS = {
  claude: { name: 'Claude', builtIn: true, where: 'The code stays with the provider of your session when Claude leads the queue, and is sent to Anthropic when another client does.' },
  codex: { name: 'Codex', where: 'The code is sent to OpenAI. Its read-only sandbox can also read other files on this machine, .env files and privatePaths too. Where that sandbox does not start, Codex runs without it and is told to change nothing.' },
  antigravity: { name: 'Antigravity', where: 'The code is sent to Google. It runs with full access to this machine, .env files and privatePaths too, and is told to change nothing.' },
};
const ADV_ORDER = Object.keys(ADV_AGENTS);
const ADV_NOT_KNOWN = '- means not known: these findings are not in the finding log.';
/** How many files left out are named. */
const ADV_LEFT_MAX = 5;
/**
 * Why a client that is not ready cannot be chosen, by the state board/clients.js gives it. One outside the PATH of this board
 * (`restart`) can be: its program is started from where it was found, and the answer to the save says when that cannot be done.
 */
const ADV_CLIENT_WHY = {
  missing: 'it is not installed',
  checking: 'checking if it is installed',
  unknown: 'the board could not see if it is installed',
};

/** The id of the control for a settings key (settings.js OWN_PARTS at). */
const advControlId = (key) => `adv-review-${String(key).split('.')[1]}`;
const advName = (id) => ADV_AGENTS[id]?.name ?? id;

// ---- What is said, as text ----
/**
 * The counter's text as { wide, narrow }, or null when it is hidden: the review is off, or the commits cannot be counted.
 * `narrow` stands below 1200 px (board.css), so the update time beside it can still be read.
 */
function advCounterText(v) {
  if (!v?.enabled) return null;
  const { answered, total } = v.running ?? {};
  if (total) return { wide: `Review running, ${answered} of ${total} in`, narrow: `Review ${answered}/${total} in` };
  if (v.running) return { wide: 'Review running', narrow: 'Reviewing' };
  if (v.error) return null;
  const text = `Review ${v.count ?? 0}/${v.every}`;
  return { wide: text, narrow: text };
}

/** What a result does not hold, as sentences: who gave no answer, whose answer was not counted, what nobody read. */
function advGaps(r) {
  const more = r.left.length - ADV_LEFT_MAX;
  return [
    r.missing.length ? `Missing: ${r.missing.join('; ')}.` : null,
    r.unformed.length ? `Not all in the asked form, so not all counted: ${r.unformed.join(' and ')}. Read it in ${r.list} in the data folder.` : null,
    r.left.length ? `Not reviewed${r.from ? ', for size' : ''}: ${r.left.slice(0, ADV_LEFT_MAX).join(', ')}${more > 0 ? ` and ${more} more` : ''}.` : null,
  ].filter(Boolean);
}
/** The number of findings; with an answer that was not counted it says so, so 0 never reads as nothing found. */
const advFindings = (r) => (r.unformed.length ? `${r.findings} in the asked form` : r.findings);

/** Where the code goes when this chosen agent is started. */
function advWhere(id, v) {
  const choice = v.choices.find((c) => c.name === id);
  if (!choice?.ok) return `gets no code now (${choice?.reason ?? 'this version does not know it'}).`;
  return ADV_AGENTS[id].where;
}

/** What is said of who reads the code (`who` of the state, lib/advReview.js whoReads), or null. */
function advWhoText({ who }) {
  if (!who) return null;
  if (who.chosen) return who.note;
  const best = who.recommended;
  if (!who.on) return best ? `No agent is chosen. When you turn this on, one of another provider than the builder reads the code, and it is named here first. Now that would be ${advName(best.name)}, and the code goes to ${best.company}.` : 'No agent is chosen, and no client of another provider than the one that leads the queue can run here, so nothing would be sent.';
  if (who.note) return `No review starts now: ${who.note}.`;
  return who.reader ? `No agent is chosen, so ${advName(who.reader.name)} reads the code. It goes to ${who.reader.company}.` : null;
}
/** The agents that get the code: the chosen ones, else the one that reads it by itself. */
const advReaders = (v) => (v.agents.length || !v.who?.reader || v.who.note ? v.agents : [v.who.reader.name]);

/** The count as a line in Settings, also why there is none. */
function advCountText(v) {
  if (!v.enabled) return 'Off: commits are not counted.';
  if (v.error) return `The counter at the top is hidden: ${v.error}.`;
  if (!v.started) return 'The count starts at the next pulse.';
  return `${v.count} of ${v.every} commits since the last review.`;
}

/** Why Run now is off, or null when it can be pressed. */
function advRunBlock(v) {
  if (demoOn()) return 'Off in demo mode: no review is started from the demo board.';
  if (v.running?.waiting) return `Off while ${v.running.id} is running.`;
  if (!v.enabled) return 'Off: turn the external review on in Settings first.';
  return null;
}

/** May this agent be chosen: null, or the reason. */
function advAgentWhy(id, v, clients) {
  const choice = v.choices.find((c) => c.name === id);
  if (!choice?.ok) return choice?.reason ?? 'this version does not know it';
  if (ADV_AGENTS[id].builtIn) return null;
  const row = clients?.list?.find((r) => r.id === id);
  const state = row ? clientState(row, clients) : 'unknown';
  return ['installed', 'restart'].includes(state) ? null : ADV_CLIENT_WHY[state];
}

// ---- Settings ----
/** The section in Settings, or null when the server sends no state for it (the rows then stay in their category). */
function advReviewSection(d) {
  const v = t.data?.advReview;
  const rows = ['enabled', 'everyCommits', 'agents'].map((k) => registryRow(d, `adversarialReview.${k}`));
  if (!v || rows.some((r) => !r)) return null;
  const [on, every, agents] = rows;
  const [starts, confirmed] = ['starts', 'confirmed'].map((k) => registryRow(d, `adversarialReview.${k}`));
  const help = sectionHelp('setting-adv-review', 'setting-adv-review-title', ADV_TITLE, on.explanation);
  return el(
    'section',
    { id: 'setting-adv-review', class: 'setting', 'aria-labelledby': 'setting-adv-review-title', 'data-part': 'advReview' },
    help.head,
    help.short,
    help.region,
    demoOn() ? el('p', { class: 'setting-meta', text: CLIENT_DEMO_TEXT }) : null,
    advSettingField(on),
    el('p', { class: 'setting-meta', 'data-adv-count': '', text: advCountText(v) }),
    advSettingField(every),
    advAgentsField(agents, d),
    // On or off, how often and who are what to know first; an older server has neither of these two rows.
    starts || confirmed ? foldable('adv-review-more', 'settings', 'More', [advStartsField(starts), confirmed ? advSettingField(confirmed) : null]) : null,
  );
}

/** The other starts, read here and set in the terminal; null for an older server without the row. */
function advStartsField(row) {
  if (!row) return null;
  const on = Array.isArray(row.value) && row.value.length ? row.value.join(', ') : 'none';
  return el(
    'div',
    { id: advControlId(row.key), class: 'setting-field', tabindex: '-1' },
    el('p', { class: 'registry-title', text: `${row.title}: ${on}` }),
    el('p', { class: 'setting-explanation', text: row.explanation }),
    el('p', { class: 'setting-meta' }, 'Change it with ', el('code', { text: `ravenseat settings set ${row.key} push,plan` }), ', or none.'),
  );
}

/** One plain setting: its control, its label, its help (the section's own for the switch) and Reset when it is changed. */
function advSettingField(row) {
  const id = advControlId(row.key);
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const send = settingSender(row, id, error, () => update(true)); // the counter and the line under the switch follow at once
  const control = registryControl(row, id, send);
  const label = el('label', { for: id, text: row.title });
  const demo = demoOn();
  const box = el(
    'div',
    { class: 'setting-field' },
    row.type === 'onoff' ? el('div', { class: 'registry-head' }, control, label) : [label, control],
    row.type === 'onoff'
      ? el('p', { id: `${id}-help`, class: 'hidden-for-eye', text: 'Starts a review by itself at the set number of commits.' })
      : el('p', { id: `${id}-help`, class: 'setting-explanation', text: row.explanation }),
    row.changed ? changedLine(row, demo ? null : (text, button) => send(text, button, () => {})) : null,
    error,
  );
  if (demo) for (const c of box.querySelectorAll('input, button')) c.disabled = true;
  return box;
}

/**
 * The agents: one or two boxes to tick. One that is not ready shows why and cannot be ticked; when it is chosen already
 * the setting is kept, it is marked Not ready and it can be taken away. While a save is under way every box is off: each
 * one sends the whole list as it was drawn. `problem`: why the last save was refused. Ticked are the agents that get the code
 * (`agents` of the state): a client set by hand in clientRoutes.adversarial comes before the setting, and a save replaces it.
 */
function advAgentsField(row, d, problem = '') {
  const v = t.data.advReview;
  const inForce = [v.agents, row.value].find(Array.isArray) ?? [];
  const chosen = ADV_ORDER.filter((x) => inForce.includes(x));
  const one = (id) => {
    const on = chosen.includes(id);
    const why = advAgentWhy(id, v, d.clients);
    const checking = why === ADV_CLIENT_WHY.checking;
    const best = v.who?.recommended?.name === id && !why;
    const stop = demoOn()
      ? '' // said once, at the top of the section
      : on
        ? chosen.length === 1 ? 'One agent is needed: choose another one before you take this away.' : null
        : why
          ? `Cannot be chosen: ${why}.`
          : chosen.length >= 2 ? 'Two agents are chosen: take one away first.' : null;
    const box = el('input', { id: `adv-agent-${id}`, type: 'checkbox', checked: on, disabled: stop !== null || advSaving, 'aria-describedby': `adv-agent-${id}-help` });
    box.addEventListener('change', () => advSaveAgents(ADV_ORDER.filter((x) => (x === id ? box.checked : chosen.includes(x))), box.id));
    return el(
      'div',
      { class: 'adv-review-agent', 'data-adv-agent': id },
      el(
        'div',
        { class: 'registry-head' },
        box,
        el('label', { for: `adv-agent-${id}`, text: advName(id) }),
        on && why && !checking ? el('span', { class: 'badge tone-warn', text: 'Not ready' }) : null,
        best ? el('span', { class: 'badge tone-ok', text: 'Recommended' }) : null,
      ),
      el(
        'div',
        { id: `adv-agent-${id}-help` },
        best ? el('p', { class: 'setting-explanation', text: v.who.recommended.why }) : null,
        el('p', { class: 'setting-explanation', 'data-adv-where': id, text: ADV_AGENTS[id].where }),
        on && why && !checking ? el('p', { class: 'setting-meta', text: `Chosen, but it gives no answer now: ${why}.` }) : null,
        stop ? el('p', { class: 'setting-meta', text: stop }) : null,
      ),
    );
  };
  return el(
    'div',
    { id: advControlId(row.key), class: 'setting-field', role: 'group', tabindex: '-1', 'aria-labelledby': 'adv-review-agents-title', 'data-adv-agents': '' },
    el('p', { id: 'adv-review-agents-title', class: 'registry-title', text: row.title }),
    advWhoText(v) ? el('p', { class: 'setting-meta', 'data-adv-who': '', text: advWhoText(v) }) : null,
    ADV_ORDER.map(one),
    row.changed ? changedLine(row, null) : null,
    el('p', { class: 'setting-error', role: 'alert', hidden: !problem, text: problem }),
  );
}
let advSaving = false;
/** Saves who reads the code. The boxes are then drawn again from the saved setting: a refusal is said there. */
async function advSaveAgents(agents, id) {
  advSaving = true;
  for (const box of $(advControlId('adversarialReview.agents')).querySelectorAll('input')) box.disabled = true;
  let problem = '';
  try {
    const answer = await writeWithGuard('/api/action', { type: 'adv-review-agents', agents });
    messageWithInfo(`Agents for the external review: ${agents.map(advName).join(', ')}`, answer);
    await update(true);
    await getSettings();
  } catch (e) {
    problem = e.message;
  }
  advSaving = false;
  advAgentsLanded(t.setting, problem);
  // The last agent's box is off: the group takes the focus.
  ($(id)?.disabled ? $(advControlId('adversarialReview.agents')) : $(id))?.focus();
}

/** Draws the agents again in place: the clients part of Settings has answered (settings.js SETTINGS_LATER), or a save ended. */
function advAgentsLanded(d, problem = '') {
  const old = panel.querySelector('[data-adv-agents]');
  const row = registryRow(d, 'adversarialReview.agents');
  if (!old || !row || !t.data?.advReview) return;
  const had = old.contains(document.activeElement) ? document.activeElement.id : null;
  old.replaceWith(advAgentsField(row, d, problem));
  if (had) $(had)?.focus();
}

// ---- The counter at the top, and its box ----
/** Draws the counter, the open box and the count in an open Settings (top.js drawMenuMarkers, with every state). */
function drawAdvReview() {
  const v = t.data?.advReview;
  const button = $('adv-review-counter');
  if (!button) return;
  const text = advCounterText(v);
  button.hidden = text === null;
  button.replaceChildren(...['wide', 'narrow'].filter(() => text).map((w) => el('span', { 'data-adv-text': w, text: text[w] })));
  if (text === null) advCloseBox(false);
  else if (!$('adv-review-box').hidden) advFillBox();
  const line = v ? document.querySelector('[data-adv-count]') : null;
  if (line) line.textContent = advCountText(v);
}

/** Fills the box; the focus stays on the same button when it was in it. */
function advFillBox() {
  const box = $('adv-review-box');
  const had = box.contains(document.activeElement) ? document.activeElement.id : null;
  box.replaceChildren(...advBoxContent(t.data.advReview));
  if (had) ($(had)?.disabled ? box : ($(had) ?? box)).focus();
}

function advBoxContent(v) {
  const last = v.results[0];
  const block = advRunBlock(v);
  return [
    el('h2', { class: 'setting-title', text: ADV_TITLE }),
    v.running ? el('p', { text: `${v.running.id} is running, started ${checksAge(v.running.at)}.` }) : null,
    v.running?.total && !v.running.waiting ? el('p', { text: 'No agent is at work on it any more. The next pulse makes its list, and Run now does that too.' }) : null,
    v.running?.missing.length ? el('p', { text: `Missing: ${v.running.missing.join('; ')}.` }) : null,
    v.failed ? el('p', { text: `The last try gave no answer (${v.failed.id ?? 'not started'}, ${checksAge(v.failed.at)}).` }) : null,
    v.resultsError ? el('p', { text: v.resultsError }) : null,
    last ? advLastResult(last) : v.resultsError ? null : el('p', { text: 'No result yet.' }),
    el(
      'div',
      { id: 'adv-review-where', class: 'adv-review-where' },
      el('p', { text: 'Who gets the code with Run now:' }),
      advReaders(v).map((id) => el('p', null, el('strong', { text: `${advName(id)}: ` }), advWhere(id, v))),
      advWhoText(v) ? el('p', { class: 'setting-meta', text: advWhoText(v) }) : null,
    ),
    el(
      'div',
      { class: 'adv-review-actions' },
      el('button', { id: 'adv-review-run', type: 'button', class: 'button button-filled', text: 'Run now', disabled: block !== null, 'aria-describedby': `${block ? 'adv-review-why ' : ''}adv-review-where`, onclick: advRunNow }),
      el('button', { id: 'adv-review-settings', type: 'button', class: 'link-button', text: 'Settings', onclick: () => {
        advCloseBox(false);
        openSettingsAt(advControlId('adversarialReview.enabled'));
      } }),
      t.data.checksPanel
        ? el('button', { id: 'adv-review-all', type: 'button', class: 'link-button', text: 'Last results', onclick: () => {
          advCloseBox(false);
          t.checks.sub = 'inplace';
          openChecks();
        } })
        : null,
    ),
    block ? el('p', { id: 'adv-review-why', class: 'setting-meta', text: block }) : null,
  ].flat().filter(Boolean); // replaceChildren takes no lists and no null
}

/** What each reviewer said of the work as a whole, as text only: its opinion, and nothing here acts on it. [] without one. */
const advVerdict = (r, cls = null) =>
  (r?.verdicts ?? []).flatMap((x) => [
    el('p', { class: cls, 'data-adv-verdict': r.id }, el('strong', { text: `The verdict of ${advName(x.agent)} on ${r.id}` }), " (the reviewer's opinion, not checked):"),
    ...x.lines.map((text) => el('p', { class: cls, text })),
  ]);

/** The last result: the verdict, the counts, then what they do not hold. */
function advLastResult(r) {
  const head = el('p', null, el('strong', { text: `Last result: ${r.id}` }), `, ${checksAge(r.at)}`);
  if (r.error) return [head, el('p', { text: r.error })];
  const facts = [['Findings', advFindings(r)], ['Real', r.judged?.real], ['Rejected', r.judged?.rejected], ['Known already', r.judged?.known], ['Not judged yet', r.judged?.open]];
  return [
    head,
    advVerdict(r),
    el('dl', { class: 'adv-review-facts' }, facts.map(([k, n]) => el('div', null, el('dt', { text: k }), el('dd', { text: String(n ?? '-') })))),
    r.judged ? null : el('p', { class: 'setting-meta', text: ADV_NOT_KNOWN }),
    advGaps(r).map((text) => el('p', { text })),
  ].flat();
}

/**
 * Starts one review, as `ravenseat xreview now`; who was not started, and who starts at the next pulse, comes with the answer.
 * The focus goes to the box first: action() turns the button off, and a button that is off loses it, so Esc would no longer
 * close the box.
 */
function advRunNow() {
  $('adv-review-box').focus();
  return action({ type: 'adv-review-now' }, 'External review started.');
}

function advOpenBox() {
  advFillBox();
  $('adv-review-box').hidden = false;
  $('adv-review-counter').setAttribute('aria-expanded', 'true');
  $('adv-review-box').focus();
}
function advCloseBox(focusBack) {
  const box = $('adv-review-box');
  if (!box || box.hidden) return;
  box.hidden = true;
  $('adv-review-counter').setAttribute('aria-expanded', 'false');
  if (focusBack) $('adv-review-counter').focus();
}
$('adv-review-counter')?.addEventListener('click', () => ($('adv-review-box').hidden ? advOpenBox() : advCloseBox(true)));
$('adv-review-box')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // Not the board's own Esc (it closes the panel) as well.
  e.preventDefault();
  e.stopPropagation();
  advCloseBox(true);
});
// A click outside closes it (composedPath: the path when the click happened, also after a redraw).
document.addEventListener('click', (e) => {
  const path = e.composedPath();
  if (!path.includes($('adv-review-box')) && !path.includes($('adv-review-counter'))) advCloseBox(false);
});

// ---- The last results under Checks ----
/** The last results, at the end of In place (checks.js), with how this review differs from the security audit. */
function advReviewResults() {
  const v = t.data?.advReview;
  if (!v) return [];
  const rows = v.results.map((r) => {
    const n = (x) => el('td', { text: String(x ?? '-') });
    return el(
      'tr',
      null,
      el('th', { scope: 'row', text: r.id }),
      el('td', { text: checksAge(r.at) }),
      r.error ? el('td', { colspan: '7', text: r.error }) : [
        el('td', null, el('code', { text: r.from ? `${r.from}..${r.to}` : '-' })),
        n(advFindings(r)), n(r.judged?.real), n(r.judged?.rejected), n(r.judged?.known), n(r.judged?.open),
        el('td', { text: advGaps(r).join(' ') || 'Nothing' }),
      ],
    );
  });
  const heads = ['Review', 'When', 'Commits', 'Findings', 'Real', 'Rejected', 'Known already', 'Not judged yet', 'Not in it'];
  return [
    el(
      'section',
      { 'aria-labelledby': 'checks-adv-review' },
      el('h3', { id: 'checks-adv-review', class: 'decide-group-title', text: ADV_TITLE }),
      el('p', { class: 'checks-text' }, 'The external review reads the new commits with fresh eyes and says how the work stands; the security audit (', el('code', { text: 'ravenseat audit' }), ') goes through all the code with a checklist.'),
      v.resultsError ? el('p', { class: 'checks-text', text: v.resultsError }) : null,
      advVerdict(v.results.find((r) => r.verdicts), 'checks-text'),
      rows.length
        ? [checksTable('The last external reviews', heads, [el('tbody', null, rows)]), v.results.some((r) => !r.error && !r.judged) ? el('p', { class: 'checks-source', text: ADV_NOT_KNOWN }) : null]
        : v.resultsError ? null : el('p', { class: 'checks-text', text: v.enabled ? 'No result yet.' : 'No result yet. It is off in Settings.' }),
    ),
  ];
}
