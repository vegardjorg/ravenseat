// =============================================================
// checks.js: the Checks tab: what the project has for checking its code, and prioritized suggestions, each with a button
// that adds its investigation and planning to the queue. CHK-UI: a header with "Read N min ago" and a "?" that says what
// the view is, then one tab row (Suggestions, In place, Guards and failures, Secret reads)
// with a status dot and count per group, one panel each that starts with the group's state. Five badge words (CHECKS_BADGES).
// CHK-UI-B: the panels are rows in a table (status, name, state, action), not cards; task ids are links to the task and
// every command shown has a copy button. Guards and failures are two long lists instead (board/longlist.js): 10 rows, what
// needs work first, each row one line that opens.
// The sub-tab stands in the address (#view=checks&sub=guards, board/route.js). The menu item's count is checksAttention.
//
// The data is `ravenseat checks --json` (GET /api/checks, lib/checksCatalog.js buildReport); every write is POST /api/checks, which
// runs `ravenseat checks ...`. The suggestions are files in checks-catalog/, so nothing about a suggestion is written here.
// The tab is opt-out: `ravenseat checks off` or the switch here or in Settings; state.checksPanel says whether it shows.
// The menu item gets a red dot with the count of what needs the owner (top.js drawMenuMarkers); `ravenseat checks marker
// off` or Settings hides it (the suggestions stay).
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

const checksTab = $('show-checks');
/**
 * The view's own state. `open` holds what the owner expanded (a row's details as `detail:<key>`, the row groups
 * `more`, `aside` and `precision`), so it stays open across redraws. `sub` is the chosen sub-tab (CHK-UI; null
 * until the first report picks the default), `focus` what had focus in the view ({ key, row }, restored after a redraw),
 * `tried` when the last read started (the background read for the menu marker waits two minutes after it).
 */
t.checks = {
  report: null,
  error: null,
  fetching: false,
  pendingFresh: false,
  time: 0,
  tried: 0,
  open: new Set(),
  busy: null,
  sub: null,
  focus: null,
};

const CHECKS_WHERE = { ci: 'CI', gate: 'Gate', script: 'Script', hook: 'Git hook', config: 'Config' };
const CHECKS_PRIORITY = { high: 'High', medium: 'Medium', low: 'Low' };
/** The levels, highest first: the order of the tally at the top of the view (QA-1a). */
const CHECKS_LEVELS = ['high', 'medium', 'low'];

/**
 * What needs the owner on Checks, for the count on the menu item (CHK-UI, top.js drawMenuMarkers): the Broken and
 * Needs you items of the status strip (catalog errors, gates that cannot run, a guard registry error, open high
 * suggestions, repeated failures due for a proposal). null before the first report; 0 when the owner turned the
 * marker off (report.marker false, `ravenseat checks marker off`).
 */
function checksAttention(r) {
  if (!r) return null;
  if (r.marker === false) return 0;
  const kinds = r.found?.kinds ?? [];
  const notRunnable = kinds.reduce((n, k) => n + (k.places ?? []).filter((p) => p.notRunnable).length, 0);
  const high = (r.suggestions ?? []).filter((s) => s.state === 'open' && s.applies !== false && s.priority === 'high').length;
  const due = (r.inspection?.entries ?? []).filter((e) => e.status === 'due').length;
  return (r.catalogErrors ?? []).length + notRunnable + (r.guards?.error ? 1 : 0) + high + due;
}

/**
 * The tab follows the switch; a view that was switched off goes back to the queue. The menu marker needs the report,
 * so it is read in the background at most every two minutes (the server keeps its own copy), never in the demo.
 */
function drawChecksTab() {
  if (!checksTab) return;
  const on = !!t.data?.checksPanel;
  checksTab.hidden = !on;
  const demo = typeof demoOn === 'function' && demoOn();
  if (on && !demo && t.view !== 'checks' && Date.now() - t.checks.tried > 120_000) getChecks();
  if (typeof drawMenuMarkers === 'function') drawMenuMarkers();
  if (!on && t.view === 'checks') {
    setView(t.decide.queueView);
    draw();
  }
}

/** Opens the Checks view (from Plans too). */
function openChecks() {
  window.QueuePlans?.showQueue?.();
  if (t.view !== 'checks') setView('checks');
  draw();
  drawRoomTabs();
  getChecks();
}
checksTab?.addEventListener('click', openChecks);

/** Fetches the overview. The server keeps it for a minute unless a write or Rescan asks for a new one. */
async function getChecks(fresh = false) {
  if (!t.key) return;
  if (t.checks.fetching) {
    if (fresh) t.checks.pendingFresh = true;
    return;
  }
  if (!fresh && t.checks.report && Date.now() - t.checks.time < 60_000) return;
  t.checks.fetching = true;
  t.checks.tried = Date.now();
  if (t.view === 'checks') draw();
  try {
    const answer = await api(`/api/checks${fresh ? '?fresh=1' : ''}`);
    t.checks.report = answer.report ?? null;
    t.checks.error = null;
    t.checks.time = Date.now();
  } catch (e) {
    t.checks.error = e.message;
  } finally {
    t.checks.fetching = false;
    const again = t.checks.pendingFresh;
    t.checks.pendingFresh = false;
    if (t.view === 'checks') draw();
    if (typeof drawMenuMarkers === 'function') drawMenuMarkers();
    if (again) getChecks(true);
  }
}

/** One write, then a new overview. `done` is the toast. */
async function checksWrite(body, done) {
  t.checks.busy = body.key ? `${body.action}:${body.key}` : body.action;
  draw();
  try {
    const answer = await writeWithGuard('/api/checks', body);
    if (answer) messageWithInfo(done, answer);
    t.checks.busy = null;
    await getChecks(true);
  } catch (e) {
    message(e.message, true);
  } finally {
    t.checks.busy = null;
    if (t.view === 'checks') draw();
    update(true);
  }
}

// ---- CHK-UI-B: every panel is rows in a table (checks-table, the strip's rule), not cards in a grid ----

/** A table in the strip's rhythm: a caption for a screen reader, the column heads, then the row groups (tbody). */
function checksTable(caption, heads, bodies, extra = '') {
  return el(
    'div',
    { class: 'checks-table-wrap' },
    el(
      'table',
      { class: `checks-table${extra ? ` ${extra}` : ''}` },
      el('caption', { class: 'hidden-for-eye', text: caption }),
      el('thead', null, el('tr', null, ...heads.map((h) => (typeof h === 'string' ? el('th', { scope: 'col', text: h }) : h)))),
      ...bodies,
    ),
  );
}

/**
 * A link to a task (CHK-UI-B, review M2): a real link to #view=flat&task=<id> (board/route.js), so it can be opened in
 * a new tab or copied. A plain click on a task the board knows opens its panel on top of Checks (openPanel); a task
 * the board does not have (done and archived) follows the link.
 */
function checksTaskLink(id) {
  const href = typeof routeHash === 'function' ? routeHash({ view: 'flat', task: id }) : `#view=flat&task=${encodeURIComponent(id)}`;
  return el('a', {
    class: 'checks-task-link',
    href,
    text: id,
    'data-focus': `checks:task:${id}`,
    onclick: (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || !t.perId?.has(id)) return;
      e.preventDefault();
      openPanel(id);
    },
  });
}

/** A command as code with its copy button beside it (the button says only "Copy"; its name says what). */
function checksCommand(command) {
  return el('span', { class: 'checks-command' }, el('code', { text: command }), ' ', checksCopy(command, true));
}

/**
 * A button that shows or hides the rows or the box it controls (aria-expanded, aria-controls). The state lives in
 * t.checks.open under `key`, so a redraw (a write, Read again) keeps it.
 */
function checksExpand(key, text, controls, name = null) {
  const open = t.checks.open.has(key);
  const b = el('button', {
    type: 'button',
    class: 'link-button checks-expand',
    text,
    'aria-label': name,
    'aria-expanded': open ? 'true' : 'false',
    'aria-controls': controls,
    'data-focus': `checks:expand:${key}`,
  });
  b.addEventListener('click', () => {
    const now = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', now ? 'true' : 'false');
    for (const id of controls.split(' ')) {
      const n = document.getElementById(id);
      if (n) n.hidden = !now;
    }
    if (now) t.checks.open.add(key);
    else t.checks.open.delete(key);
  });
  return b;
}

/** A name with its long help behind a "?" (checksHelp); without help just the name. */
function checksName(text, help, id) {
  const name = el('span', { class: 'checks-name', text });
  return help ? checksHelp(name, id, help) : [name];
}

/**
 * A row's name described by text that is on the page for everyone (fix round 1, review M1: help only in a title and a
 * hidden span cannot be read by a sighted keyboard or touch user). The name points at the visible text with
 * aria-describedby (also while its details row is closed) and keeps the title as an extra for the mouse.
 */
function checksNameFor(text, help, id) {
  const name = el('span', { class: 'checks-name', text });
  if (help) {
    name.title = help;
    name.setAttribute('aria-describedby', id);
  }
  return name;
}

/** Copies the text of an `ask` suggestion. Where the clipboard is refused, the text is in the row's details. */
async function copyChecksAsk(s) {
  try {
    await navigator.clipboard.writeText(s.ask);
    message('Copied. Paste it to Claude in your own session.');
  } catch {
    message('Could not copy automatically: open the row\'s details, select the text and copy it yourself.', true);
  }
}

/** The row's one primary action; data-focus keeps the keyboard on it across the redraws of a write (CHK-UI). */
function checksButton(s) {
  const b = checksButtonOf(s);
  b?.setAttribute('data-focus', `checks:act:${s.key}`);
  return b;
}

function checksButtonOf(s) {
  const act = !s.action || s.action === 'dep-fix' ? 'plan' : s.action;
  const busy = t.checks.busy === `${act}:${s.key}` || t.checks.busy === s.key;
  // UXD-5: the real actions stand in the Action column, not only in Details. quick-gate-add: the first guard's "Add to
  // gates.quick" (each guard keeps its own button in the details); ledger-recipes: "Build as gate" for the first due
  // class that has no proposal yet (the other classes are in the details).
  if (s.action === 'quick-gate') {
    const first = s.quickGate?.[0];
    return first ? checksQuickAddButton(first, s.quickGate.length > 1 ? `Add ${first.guard} to gates.quick` : 'Add to gates.quick', true) : null;
  }
  const due = s.ledger?.items?.find((i) => i.proposal?.state === 'add');
  if (due) return checksBuildGate(due, true);
  if (s.action === 'ask')
    return el('button', {
      type: 'button',
      class: 'button button-filled',
      text: 'Copy the text for Claude',
      title: 'A queue agent cannot do this step. Paste the text to Claude in your own session.',
      onclick: () => copyChecksAsk(s),
    });
  if (s.action === 'packs')
    return el('button', {
      type: 'button',
      class: 'button button-filled',
      text: busy ? 'Saving …' : 'Turn on',
      disabled: busy,
      title: 'Writes the packs to review.packs in queue.config.json. Your review signals then also know your stack.',
      onclick: () => checksWrite({ action: 'packs', key: s.key }, 'Review signals for your stack on'),
    });
  if (s.action === 'setting')
    return el('button', {
      type: 'button',
      class: 'button button-filled',
      text: busy ? 'Saving …' : 'Turn on',
      disabled: busy,
      title: `Sets ${s.setting} on in queue.config.json. Off again in Settings.`,
      onclick: () => checksWrite({ action: 'setting', key: s.key }, 'Turned on'),
    });
  // The dependency audit (roadmap 0å KD-4): one update task, always proposed (cli/checks.mjs planDepFix).
  if (s.action === 'dep-fix')
    return el('button', {
      type: 'button',
      class: 'button button-filled',
      text: busy ? 'Adding …' : 'Propose update task',
      disabled: busy,
      title: `Proposes one task that updates these packages, worst first (about ${s.contentMin} min of agent work). Nothing runs until you approve it.`,
      onclick: () => checksWrite({ action: 'plan', key: s.key }, 'Proposed in the queue'),
    });
  if (s.action === 'gates')
    return el('button', {
      type: 'button',
      class: 'button button-filled',
      text: busy ? 'Saving …' : 'Use as gates',
      disabled: busy,
      title: 'Writes the checks found to gates.quick and gates.full in queue.config.json',
      onclick: () => checksWrite({ action: 'gates', key: s.key }, 'Gates set'),
    });
  return el('button', {
    type: 'button',
    class: 'button button-filled',
    text: busy ? 'Adding …' : 'Add investigation to queue',
    disabled: busy,
    title: `About ${s.contentMin} min of agent work, and it uses tokens. It delivers a plan and recommended steps, no code.`,
    onclick: () => checksWrite({ action: 'plan', key: s.key }, 'Added to the queue'),
  });
}

/**
 * "Build as gate" for one due class and area (0i section 3.7 point 3): a button while nothing is proposed for it (state
 * add), a short note while the shared cap of three is full (state full), nothing otherwise (an open one is named on the
 * line). The click posts { action: 'build-gate', item } through the same keyed write as the other buttons; the server
 * checks the key and `ravenseat checks build-gate` adds ONE proposed gate task, which waits for Approve like any proposal.
 */
function checksBuildGate(i, filled = false) {
  const state = i.proposal?.state;
  if (state === 'full') return el('span', { class: 'checks-source', text: ' Build as gate waits for a free slot.' });
  if (state !== 'add') return null;
  const busy = t.checks.busy === 'build-gate';
  return el('button', {
    type: 'button',
    class: `button ${filled ? 'button-filled' : 'button-outline'}`,
    text: busy ? 'Adding …' : 'Build as gate',
    disabled: busy,
    'data-focus': `checks:gate:${i.key}`,
    title: 'Adds one proposed gate task with your gate commands, CI file, test runner, the recipe and the places. Nothing runs before you approve it.',
    onclick: () => checksWrite({ action: 'build-gate', item: i.key }, 'Gate proposed'),
  });
}

/** One finding of the dependency audit as text (the same words as lib/osv.js findingText). */
function checksFindingText(f) {
  const to = f.fixed ? ` to ${f.fixed} or later` : ' (no fixed version published yet)';
  return `${f.name} ${f.version}${to}`;
}

/**
 * The dependency audit's details (roadmap 0å KD-4, lib/checksCatalog.js depAudit): when it ran and the counts, then
 * the worst three as a list. The severity is a word, never only a color.
 */
function checksDepAuditList(d) {
  const age = d.ageDays == null ? 'at an unknown time' : d.ageDays === 0 ? 'today' : d.ageDays === 1 ? '1 day ago' : `${d.ageDays} days ago`;
  const counts = ['critical', 'high', 'moderate', 'low', 'unknown'].filter((k) => d.counts?.[k]).map((k) => `${d.counts[k]} ${k}`).join(', ');
  const notes = [`Last audit ${age}: ${counts || 'none open'}.`];
  if (d.accepted) notes.push(`${d.accepted} accepted by a catalog entry.`);
  for (const l of d.lapsed ?? []) notes.push(`${l.id} was due for review on ${l.reviewBy}, so its holes count again.`);
  const worst = (d.worst ?? []).map((f) =>
    el(
      'li',
      {},
      el('span', { class: 'checks-where', text: `${f.severity}${f.dev === true ? ', development only' : ''}: ` }),
      el('span', { text: `${checksFindingText(f)} (${f.id})` }),
    ),
  );
  const more = d.open > worst.length ? [el('li', {}, `And ${d.open - worst.length} more, all listed by `, checksCommand('ravenseat catalog deps --audit'))] : [];
  return el(
    'div',
    {},
    el('p', { class: 'checks-source', text: notes.join(' ') }),
    worst.length ? el('ul', { class: 'checks-places', 'aria-label': 'Worst findings' }, ...worst, ...more) : null,
  );
}

/**
 * The due classes of the suggestion ledger-recipes (lib/checksCatalog.js ledgerItems), one line each: where, how often,
 * the places (paths only), the stack and the recipe; a class already proposed links its task. Text only, never HTML
 * from the report.
 */
function checksLedgerList(ledger) {
  const items = (ledger?.items ?? []).map((i) => {
    const where = i.scope === 'project' ? 'across the project' : `in ${i.area}`;
    const proposed = i.proposal?.state === 'extend' && i.proposal.task ? [' Proposed as ', checksTaskLink(i.proposal.task), '.'] : [];
    const places = i.files?.length ? ` At ${i.files.join(', ')}.` : '';
    const stack = ` Stack: ${i.stacks?.length ? i.stacks.join(', ') : 'not known'}.`;
    const cards = i.recipe?.cards?.length ? ` See: ${i.recipe.cards.map((c) => c.title).join(', ')}.` : '';
    // A database class with the database probe recipes off says how to turn them on (lib/checksCatalog.js DB_HINT).
    const damped = Array.isArray(i.damped) && i.damped.length ? i.damped.map((d) => d.id).join(', ') : '';
    const recipe = i.recipe
      ? ` Recipe: ${i.recipe.text}${cards}`
      : typeof i.hint === 'string' && i.hint
        ? ` ${i.hint}`
        : damped
          ? ''
          : ' No recipe yet for this class in this stack.';
    // A recipe damped by its precision is named, never offered (lib/recipePrecision.js); Recipe precision has its numbers.
    const note = damped ? ` Damped recipe, listed under Recipe precision and not offered here: ${damped}.` : '';
    return el(
      'li',
      {},
      el('span', { class: 'checks-where', text: `${i.title} ${where}: ${i.incidents} incident(s).` }),
      ...proposed,
      el('span', { text: `${places}${stack}${recipe}${note}` }),
      checksBuildGate(i),
    );
  });
  const tail = [];
  if (ledger?.more) tail.push(el('li', { text: `And ${ledger.more} more.` }));
  if (ledger?.capFull) tail.push(el('li', { text: 'The cap of three open proposals is full, so a new gate proposal waits for a free slot.' }));
  return el('ul', { class: 'checks-places' }, ...items, ...tail);
}

/**
 * The gate guards whose command is not in gates.quick, in the details of quick-gate-add (lib/quickGate.js items, 0i
 * step 9b): one line each with the exact command (and its copy button), and a button that posts { action:
 * 'quick-add', item: <guard id> }. Only the id is sent; `ravenseat checks quick-add` reads the command from the
 * registry, can only add it, and never runs it.
 */
function checksQuickGateList(items) {
  const lines = items.map((i) =>
    el(
      'li',
      {},
      el('span', { class: 'checks-where', text: `${i.guard} ${i.title}: ` }),
      checksCommand(i.command),
      el('span', { text: i.inFull ? ' (in gates.full only)' : '' }),
      checksQuickAddButton(i),
    ),
  );
  return el('ul', { class: 'checks-places' }, ...lines);
}

/** One guard's "Add to gates.quick" (posts only the guard id); `label` names it when the button stands in the Action column. */
function checksQuickAddButton(i, label = 'Add to gates.quick', filled = false) {
  const busy = t.checks.busy === 'quick-add';
  return el('button', {
    type: 'button',
    class: `button ${filled ? 'button-filled' : 'button-outline'}`,
    text: busy ? 'Saving …' : label,
    disabled: busy,
    'data-focus': `checks:quick:${i.guard}`,
    title: `Adds "${i.command}" at the end of gates.quick in queue.config.json. Nothing runs now, and no command is removed. Commit the file afterwards.`,
    onclick: () => checksWrite({ action: 'quick-add', item: i.guard }, 'Added to gates.quick'),
  });
}

/** Splits inline backtick code spans (`foo`) into plain text and <code> nodes (text only, never HTML). */
function checksInlineCode(text) {
  const parts = String(text ?? '').split(/(`[^`]+`)/g);
  return parts.filter(Boolean).map((p) => (p.startsWith('`') && p.endsWith('`') && p.length > 2 ? el('code', { text: p.slice(1, -1) }) : p));
}

/** What a suggestion's details row holds (the lists and the text for Claude), or null when it has none. */
function checksSuggestionDetail(s) {
  // Why, and for an investigation what it involves: visible in the details (review M1), the name's description.
  const why = el('div', { id: `checks-help-${checksIdPart(s.key)}`, class: 'checks-why' }, el('p', { class: 'checks-text', text: s.why ?? '' }));
  if (!s.action) why.append(el('p', { class: 'checks-template', text: `Investigate: ${s.investigate ?? ''}` }), el('p', { class: 'checks-template', text: `Plan and build: ${s.plan ?? ''}` }));
  const parts = [
    why,
    s.quickGate?.length
      ? checksQuickGateList(s.quickGate)
      : s.ledger?.items?.length
        ? checksLedgerList(s.ledger)
        : s.depAudit
          ? checksDepAuditList(s.depAudit)
          : s.detail
            ? el('p', { class: 'checks-source' }, ...checksInlineCode(s.detail))
            : null,
    s.action === 'ask'
      ? el('div', { class: 'checks-ask' }, el('p', { class: 'checks-where', text: 'Ask Claude in your session' }), el('p', { class: 'checks-template', text: s.ask }))
      : null,
  ].filter(Boolean);
  return parts;
}

/** The title on a suggestion's name (a mouse extra; the same text is in the details): why, and what it involves. */
function checksSuggestionHelp(s) {
  const steps = s.action ? '' : `\n\nInvestigate: ${s.investigate ?? ''}\n\nPlan and build: ${s.plan ?? ''}`;
  return `${s.why ?? ''}${steps}`.trim();
}

const CHECKS_SUGGESTION_HEADS = ['Level', 'Suggestion', 'Category', 'Effort', 'Action'];

/**
 * One suggestion as a row group (a tbody: the row, and its details row: why, what it involves and any lists). The row has the old card's
 * id and tabindex -1, so checksGoTo (the strip and the Next step bar) can scroll to it and put focus on it. The
 * Action cell holds the one primary button (or the active task status once queued/planned); "Set aside" sits in the ⋯ menu.
 */
function checksSuggestionRows(s, categories) {
  const id = checksIdPart(s.key);
  const category = categories.find((c) => c.key === s.category)?.title ?? s.category;
  const under = s.state === 'queued' ? 'In the queue: ' : s.state === 'planned' ? 'Plan delivered: ' : null;
  const detail = checksSuggestionDetail(s);
  const detailId = `checks-detail-${id}`;
  const open = t.checks.open.has(`detail:${s.key}`);
  const action = under
    ? el('span', { class: 'checks-actions' }, checksBadge('active'), ` ${under}`, s.taskId ? checksTaskLink(s.taskId) : '-')
    : s.applies === false
      ? el('span', { class: 'checks-actions' }, checksBadge('off'), ' Does not apply now')
      : el(
          'div',
          { class: 'checks-actions' },
          checksButton(s),
          checksMoreMenu(s),
        );
  const hasEffort = (!s.action || s.action === 'dep-fix') && !under && Number(s.contentMin) > 0;
  // The security audit's row also has the last run's coverage and cost (board/securityAudit.js).
  const audit = typeof AUDIT_CARD === 'string' && s.key === AUDIT_CARD ? auditRowParts() : null;
  const row = el(
    'tr',
    {
      id: checksCardId(s.key),
      tabindex: '-1',
      'data-focus': `checks:card:${s.key}`,
      'data-focus-row': `checks:row:${s.key}`,
    },
    // UXD-5: the level word (High, Medium, Low); owner 19.12: in a pill of its tone, the word kept, so colour is never
    // the only sign (checksLevelPill). The five status badge words stay CHECKS_BADGES.
    el('td', null, checksLevelPill(s.priority)),
    el(
      'th',
      { scope: 'row' },
      checksNameFor(s.title, checksSuggestionHelp(s), `checks-help-${id}`),
      ' ',
      checksExpand(`detail:${s.key}`, 'Details', detailId, `Details: ${s.title}`),
      audit?.coverage,
    ),
    el('td', null, checksCategoryName(s.category, category)),
    audit ? el('td', null, audit.effort) : el('td', { class: 'checks-nowrap', text: hasEffort ? `About ${s.contentMin} min` : '-' }),
    el('td', null, action),
  );
  const rows = [row];
  if (detail)
    rows.push(
      el(
        'tr',
        { id: detailId, class: 'checks-detail', hidden: !open, 'data-focus-row': `checks:row:${s.key}` },
        el('td', { colspan: String(CHECKS_SUGGESTION_HEADS.length) }, ...detail),
      ),
    );
  return el('tbody', { class: `checks-suggestion checks-${s.priority}` }, ...rows);
}

/**
 * UXD-5: a suggestion's "⋯" menu (a native details/summary, so the keyboard and a screen reader get it for free):
 * "Set aside", and "Set aside, keep as not building" (roadmap 0f: also writes a proposed entry in the project catalog,
 * which the owner accepts later; only while catalog.captureAnswers is not off, the state's captureAnswers).
 */
function checksMoreMenu(s) {
  const busyAside = t.checks.busy === `dismiss:${s.key}`;
  const menu = el(
    'details',
    { class: 'checks-more-menu' },
    el('summary', { class: 'link-button', text: '⋯', 'aria-label': `More actions: ${s.title}`, 'data-focus': `checks:more:${s.key}` }),
    // One box for the items, laid over the row (board.css .checks-more-items), so an open menu does not grow the row.
    el(
      'div',
      { class: 'checks-more-items' },
      el('button', {
        type: 'button',
        class: 'link-button',
        text: busyAside ? 'Setting aside …' : 'Set aside',
        disabled: busyAside,
        'data-focus': `checks:aside:${s.key}`,
        onclick: () => checksWrite({ action: 'dismiss', key: s.key }, 'Set aside'),
      }),
      ['explicit', 'suggest'].includes(t.data?.captureAnswers)
        ? el('button', {
            type: 'button',
            class: 'link-button',
            text: 'Set aside, keep as not building',
            disabled: busyAside,
            'data-focus': `checks:keep:${s.key}`,
            title: 'Sets the suggestion aside and writes a proposed "not building" entry in the project catalog. You accept it yourself later.',
            onclick: () => checksWrite({ action: 'dismiss', key: s.key, keep: true }, 'Set aside, kept as a proposed "not building" entry'),
          })
        : null,
    ),
  );
  // Open again after a redraw while focus is inside it (a write redraws the view).
  if (t.checks.open.has(`more:${s.key}`)) menu.open = true;
  menu.addEventListener('toggle', () => (menu.open ? t.checks.open.add(`more:${s.key}`) : t.checks.open.delete(`more:${s.key}`)));
  return menu;
}

const CHECKS_LEVEL_RANK = (level) => {
  const i = CHECKS_LEVELS.indexOf(level);
  return i < 0 ? CHECKS_LEVELS.length : i;
};

/** Suggestions as one table, sorted by level and then the report's order (a stable sort). */
function checksSuggestionTable(list, categories, caption) {
  const sorted = [...list].sort((a, b) => CHECKS_LEVEL_RANK(a.priority) - CHECKS_LEVEL_RANK(b.priority));
  const heads = CHECKS_SUGGESTION_HEADS.map((h) => {
    if (h !== 'Action') return h;
    // How a suggestion becomes work (once the "How it works" box), as help on the Action column.
    const th = el('th', { scope: 'col' });
    th.append(
      ...checksName(
        h,
        'A button adds an investigation to the queue (or turns a setting on, or proposes a gate or update task). An investigation writes a plan and recommended steps without changing code; you approve which build steps become tasks.',
        `checks-help-action-${checksIdPart(caption)}`,
      ),
    );
    return th;
  });
  return checksTable(caption, heads, sorted.map((s) => checksSuggestionRows(s, categories)));
}

/**
 * Goes to one suggestion's row (or, with no key, to the Suggestions panel) and puts focus there (B34, UX review C1).
 * The Suggestions sub-tab is chosen first when another one is open (CHK-UI), and a row in the closed "More ideas"
 * group opens the group first, so the focus lands on something visible.
 */
function checksGoTo(key) {
  const quiet = key && (t.checks.report?.suggestions ?? []).some((s) => s.key === key && s.quiet === true && s.state === 'open');
  if (t.checks.sub !== 'suggestions' || (quiet && !t.checks.open.has('more'))) {
    t.checks.sub = 'suggestions';
    if (quiet) t.checks.open.add('more');
    checksSyncSub();
    draw();
  }
  const id = key ? checksCardId(key) : 'checks-panel-suggestions';
  const target = document.getElementById(id);
  if (!target) return;
  // The ring shows where the focus went also after a mouse click (where :focus-visible would not), until it leaves.
  // The class comes first, so its scroll margin keeps the target clear of the top edge.
  target.classList.add('checks-target');
  target.addEventListener('blur', () => target.classList.remove('checks-target'), { once: true });
  target.scrollIntoView({ block: 'start' });
  target.focus({ preventScroll: true });
}

/** A safe id part from a key (a catalog key is a slug; anything else from an own catalog is made safe). */
const checksIdPart = (key) => String(key).replace(/[^A-Za-z0-9_-]/g, '-');
/** A suggestion row's id, the target of checksGoTo (the id kept its old card name, so links and tests still hold). */
const checksCardId = (key) => `checks-card-${checksIdPart(key)}`;

/**
 * The placeholders while the first read runs (B34, UX review C3; rows since CHK-UI): four strip rows and five table
 * rows, so the view has its form at once and does not jump much when the report comes. Hidden from a screen reader,
 * which gets the one status line instead.
 */
function checksSkeleton() {
  const row = (wide) => el('span', { class: `checks-skeleton-row${wide ? ' checks-skeleton-mid' : ''}` });
  return el(
    'div',
    { class: 'checks-skeleton', 'aria-hidden': 'true' },
    el('div', { class: 'checks-skeleton-strip' }, ...[1, 2, 3, 4].map(() => row(false))),
    el('span', { class: 'checks-skeleton-bar checks-skeleton-heading' }),
    el('div', { class: 'checks-skeleton-table' }, ...[1, 2, 3, 4, 5].map((i) => row(i % 2 === 0))),
  );
}

const GUARD_KIND = { gate: 'Gate', instruction: 'Instruction', review: 'Review point', none: 'No guard' };
const INSPECTION_STATUS = {
  watching: 'Watching',
  due: 'Due for a proposal',
  proposed: 'Proposed',
  approved: 'Approved',
  built: 'Built',
  rejected: 'Rejected',
  snoozed: 'Snoozed',
};
const checksPlural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A date part of an ISO time ("2026-11-10"), or '-'. */
const checksDay = (iso) => (iso ? String(iso).slice(0, 10) : '-');

/**
 * One of the two lists under Guards and failures (board/longlist.js): 10 rows, then "Show 10 more" and "Show all", and
 * a search above 20 rows. A search with no hit also gets a button that clears it.
 */
function checksLongList(o) {
  const root = longList({ level: 4, per: 'group', ...o });
  const field = root.querySelector('.ll-search');
  if (!field) return root;
  const clear = el(
    'div',
    { class: 'll-pager' },
    el('button', {
      type: 'button',
      class: 'll-more',
      text: 'Clear search',
      'data-focus': `${o.key}:clear`,
      onclick: () => {
        field.value = '';
        field.focus();
        field.dispatchEvent(new Event('input'));
      },
    }),
  );
  const sync = () => {
    if (root.querySelector('.empty')) root.append(clear);
    else clear.remove();
  };
  field.addEventListener('input', sync);
  sync();
  return root;
}

/**
 * A row of such a list: one line with the name, a badge, the state in words and the count, all on the button that opens
 * it. What is open holds through a redraw (longFold). `focus` is the row's name for checksRestoreFocus.
 */
function checksFoldRow({ key, focus, name, badge, state, count, build }) {
  const fold = longFold({ key, label: name, build });
  const button = fold.querySelector('button');
  // A name of one long word breaks instead of widening the page.
  button.classList.add('checks-text');
  button.style.setProperty('gap', 'var(--distance-sm)');
  button.append(checksBadge(badge), el('span', { class: 'checks-source', text: [state, count].filter(Boolean).join(', ') }));
  fold.setAttribute('data-focus-row', focus);
  return fold;
}

/** What a guard needs first: one that stayed green on sabotage, then the active ones, a retired one last. */
const checksGuardRank = (g) => (g.status === 'retired' ? 2 : g.measures?.proof?.result === 'BLIND' ? 0 : 1);

/** One guard from the registry (report.guards, cli/inspection.mjs guardsBoard) as a row. */
function checksGuardRow(g) {
  const m = g.measures ?? {};
  const kind = GUARD_KIND[g.kind] ?? g.kind;
  const retired = g.status === 'retired';
  const against = [g.against?.lesson, g.against?.signature ? `signature ${g.against.signature}` : null].filter(Boolean).join('; ');
  const line = (...inside) => el('p', { class: 'checks-source' }, ...inside);
  return checksFoldRow({
    key: `checks:guard:${g.id}`,
    focus: `checks:guard:${g.id}`,
    name: g.title || g.id,
    // UXD-5: a retired guard is Off (one of the five badges); "retired" stays in plain words.
    // Kind none is a decision to build nothing, so it is not Active either.
    badge: retired || g.kind === 'none' ? 'off' : m.proof?.result === 'BLIND' ? 'needs' : 'active',
    state: retired ? `${kind}, retired` : kind,
    count: m.runs != null ? `caught ${checksPlural(m.caughtSince ?? 0, 'time')}` : null,
    build: () => [
      g.explain ? el('p', { class: 'checks-text', text: g.explain }) : null,
      against ? line(`Against: ${against}`) : null,
      g.command ? line('Command: ', checksCommand(g.command)) : null,
      m.runs != null
        ? line(`Caught ${checksPlural(m.caughtSince ?? 0, 'time')} since built (${checksPlural(m.runs, 'run')})${m.lastRed ? `, last red ${checksDay(m.lastRed)}` : ''}.`)
        : null,
      m.proof?.result
        ? line(
            checksBadge(m.proof.result === 'CATCHES' ? 'active' : m.proof.result === 'BLIND' ? 'broken' : 'needs'),
            ` Proof: ${m.proof.result}${m.proof.time ? ` (${checksDay(m.proof.time)})` : ''}`,
          )
        : null,
      line(`${g.id}, built ${g.built}`, g.task ? [' by ', checksTaskLink(g.task)] : null),
    ],
  });
}

/** A section heading in a panel, with the section's explanation as its help (no paragraph that pushes the rows down). */
function checksSectionTitle(text, help, id) {
  if (!help) return [el('h3', { class: 'decide-group-title', text })];
  // The "?" stands on the heading's own line.
  return [el('h3', { class: 'decide-group-title' }, ...checksHelp(el('span', { text }), id, help))];
}

/** The Guards section: the tracked guard registry. */
function checksGuardsSection(guards) {
  if (!guards) return [];
  const list = guards.guards ?? [];
  return [
    ...checksSectionTitle('Guards', `The guards this project has built and what each one guards against (${guards.file}, tracked in git).`, 'checks-help-guards'),
    guards.error ? el('p', { class: 'setting-error', text: `The guard registry has a mistake: ${guards.error}` }) : null,
    list.length
      ? checksLongList({
          key: 'checks:guards',
          label: 'Guards',
          rows: [...list].sort((a, b) => checksGuardRank(a) - checksGuardRank(b)),
          row: checksGuardRow,
          rowKey: (g) => String(g.id),
          search: 'Search the guards',
          text: (g) => [g.title, g.id, g.explain, g.against?.lesson, g.command, g.task].filter(Boolean).join(' '),
        })
      : el('p', { class: 'checks-text', text: 'No guards in the registry yet. A built inspection proposal adds one.' }),
  ].filter(Boolean);
}

/** The readable name of a secret-read rule (lib/secretReads.js RULES). */
const SECRET_READ_RULES = { 'env-file-read': 'printed a .env file', 'key-file-read': 'printed a key file', 'env-dump': 'printed the environment' };

/**
 * Secret reads by agents (report.secretReads, cli/checks.mjs secretReadFacts, guards.secretReads): per track, how often
 * a guarded agent printed a .env or key file or the whole environment in the last days. Text only; the rows carry the
 * rule, never the command or a path. Not shown when the setting is off. The track is a link to its task.
 */
function checksSecretReadsSection(s) {
  if (!s) return [];
  const list = s.byTrack ?? [];
  const what = s.mode === 'block' ? 'are blocked' : 'are allowed and logged';
  const hint =
    `Printing a secret puts the value in the agent's transcript, which is kept on disk. These reads ${what} ` +
    '(guards.secretReads). Ask the track to reference the variable instead, for example psql "$DATABASE_URL", and rotate a key that was printed.';
  const row = (x) =>
    el(
      'tr',
      null,
      // The hidden ": " keeps the row one sentence when it is copied or read as text ("EX-1: 2 reads ...").
      el(
        'th',
        { scope: 'row' },
        x.track && x.track !== 'no task' ? checksTaskLink(x.track) : el('span', { class: 'checks-source', text: x.track || 'no task' }),
        el('span', { class: 'hidden-for-eye', text: ': ' }),
      ),
      el('td', {
        text: `${checksPlural(x.count, 'read')}${x.blocked ? `, ${x.blocked} blocked` : ''} (${x.rules.map((r) => SECRET_READ_RULES[r] ?? r).join(', ')}).`,
      }),
    );
  const blockHint =
    list.length && s.mode === 'log'
      ? [el('p', { class: 'checks-source' }, 'To block instead of only logging: ', checksCommand('ravenseat settings set guards.secretReads block'))]
      : [];
  return [
    ...checksSectionTitle(`Secret reads by agents (last ${s.days} days)`, hint, 'checks-help-secrets'),
    list.length
      ? checksTable('Secret reads per track', ['Track', 'Reads'], [el('tbody', null, ...list.map(row))])
      : el('p', { class: 'checks-text', text: `No agent printed a secret in the last ${s.days} days.` }),
    ...blockHint,
  ];
}

/**
 * Recipe precision (report.recipePrecision, lib/recipePrecision.js): per recipe its gate proposals, how many were
 * accepted out of the decided ones, and whether it is damped. Text only. Shown only once a recipe has a proposal or an
 * owner's choice, as a closed row group; each row copies the command that flips it (`ravenseat checks recipe <id>
 * show|damp`; `auto` gives the choice back).
 */
function checksPrecisionSection(precision) {
  const list = precision?.recipes ?? [];
  if (!list.length) return [];
  const row = (r) => {
    const rate = r.rate == null ? 'none decided yet' : `${r.accepted} accepted (${r.rate}%)`;
    const state = r.damped ? (r.by === 'owner' ? 'damped by you' : 'damped') : r.by === 'owner' ? 'shown by you' : 'shown';
    const pending = r.pending ? `, ${r.pending} waiting` : '';
    return el(
      'tr',
      null,
      el('th', { scope: 'row', text: `${r.title}${r.db ? ' (database)' : ''}: ${r.proposals} proposals, ${rate}${pending}, ${state}.` }),
      el('td', { class: 'checks-source', text: r.id }),
      el('td', null, checksCommand(`ravenseat checks recipe ${r.id} ${r.damped ? 'show' : 'damp'}`)),
    );
  };
  const rule = precision.on
    ? `A recipe below ${precision.floor}% accepted after ${precision.min} decided proposals (${precision.minDb} for a database recipe) is damped: listed here, not offered with the suggestion.`
    : 'Damping is off (learning.recipeDamping): every recipe is offered whatever its numbers.';
  const box = el(
    'div',
    { id: 'checks-precision-rows', class: 'checks-fold', hidden: !t.checks.open.has('precision') },
    checksTable('Recipe precision', ['Recipe', 'Id', 'Change it'], [el('tbody', null, ...list.map(row))], 'checks-precision'),
  );
  return [
    el(
      'p',
      { class: 'checks-fold-head' },
      ...checksHelp(
        checksExpand('precision', `Recipe precision (${list.length})`, 'checks-precision-rows'),
        'checks-help-precision',
        `Gate proposals from the finding log per recipe. ${rule} ravenseat checks recipe <id> auto gives the choice back.`,
      ),
    ),
    box,
  ];
}

/** UXD-5: a repeated failure's status as one of the five badges (CHECKS_BADGES); the exact status is plain text beside it. */
const INSPECTION_BADGE = { due: 'needs', proposed: 'suggested', approved: 'active', built: 'active', watching: 'off', rejected: 'off', snoozed: 'off' };

/** The order of the failures without a built guard: what waits for a step first, what the owner put aside last. */
const INSPECTION_ORDER = ['due', 'proposed', 'built', 'approved', 'snoozed', 'rejected'];
/**
 * Why a finished proposal still leaves the failure without a guard, from its entries in the registry: 'no guard' (kind
 * none) or 'guard retired'; null when a guard stands, or the registry has no entry for it.
 */
function checksNoGuard(e, guards) {
  const own = e.status === 'built' && e.proposal ? guards.filter((g) => g.task === e.proposal) : [];
  if (!own.length || own.some((g) => g.kind !== 'none' && g.status !== 'retired')) return null;
  return own.some((g) => g.kind !== 'none') ? 'guard retired' : 'no guard';
}
/** Every guard that stands for the failure stayed green on sabotage, so nothing is known to catch it. */
function checksBlindGuard(e, guards) {
  const own = e.status === 'built' && e.proposal ? guards.filter((g) => g.task === e.proposal && g.kind !== 'none' && g.status !== 'retired') : [];
  return own.length > 0 && own.every((g) => g.measures?.proof?.result === 'BLIND');
}
/** The failure has its guard: only then may its row be folded away. A blind one, or one not in the registry, needs a step. */
const checksHasGuard = (e) => e.status === 'built' && !e.unregistered && !e.noGuard && !e.blind;
const checksFailureKey = (e) => String(e.id ?? e.key ?? e.name);

/** One repeated failure (report.inspection.entries, lib/inspection.js boardData) as a row; its proposal is a task link. */
function checksInspectionRow(e) {
  const linked = e.proposal && ['proposed', 'approved', 'built'].includes(e.status);
  const where = (e.sources ?? []).map((x) => (x === 'ci' ? 'CI' : 'gates')).join(', ');
  // The kind is the owner's choice and the board never writes the registry: one command to copy per kind (GUARD_KIND, the
  // kinds of lib/guardRegistry.js). --explain is required, and left empty the command is refused, never run half filled.
  const command = (kind) => `ravenseat guards add --from-task ${e.proposal} --kind ${kind} --explain ""`;
  const key = `checks:failure:${checksFailureKey(e)}`;
  const line = (...inside) => el('p', { class: 'checks-source' }, ...inside);
  return checksFoldRow({
    key,
    focus: key,
    name: e.name || checksFailureKey(e),
    badge: e.unregistered || e.blind ? 'needs' : e.noGuard ? 'off' : (INSPECTION_BADGE[e.status] ?? 'off'),
    state: e.unregistered ? 'Built, not in the guard registry' : [INSPECTION_STATUS[e.status] ?? e.status, e.noGuard ?? (e.blind ? 'guard stayed green on sabotage' : null)].filter(Boolean).join(', '),
    count: checksPlural(e.count, 'red run'),
    build: () => [
      e.excerpt ? longText({ key: `${key}:log`, text: e.excerpt, tag: 'code', lines: 3 }) : null,
      line(`${checksPlural(e.count, 'red run')}, ${checksPlural(e.incidents, 'incident')}${where ? ` (${where})` : ''}.`),
      line(`Last seen ${checksDay(e.lastSeen)}${e.snoozedUntil ? `, snoozed until ${checksDay(e.snoozedUntil)}` : ''}.`),
      linked ? line('Proposal: ', checksTaskLink(e.proposal)) : null,
      ...(e.unregistered
        ? [
            line('Add it to the guard registry: copy the command for its kind, and write one sentence about the guard between the quotes.'),
            ...Object.entries(GUARD_KIND).map(([kind, name]) => line(`${name}: `, checksCommand(command(kind)))),
          ]
        : []),
    ],
  });
}

/** The Repeated failures section: the inspection queue's entries from the last scan (ravenseat inspection, the pulse). */
function checksInspectionSection(insp, guards = []) {
  if (!insp) return [];
  const help = `A failure that goes red the same way ${insp.minRepeats} or more times (separate tasks or commits) within ${insp.windowDays} days becomes one proposal: add a guard, or nothing. You decide.`;
  const title = checksSectionTitle('Repeated failures', insp.mode === 'off' ? null : help, 'checks-help-failures');
  // UXD-5: inspection.mode is not in Settings (an internal key), so the line names the command, not a dead place.
  if (insp.mode === 'off')
    return [...title, el('p', { class: 'checks-text' }, 'The inspection queue is off. Turn it on: ', checksCommand('ravenseat settings set inspection.mode on'))];
  const list = (insp.entries ?? []).filter((e) => e.status !== 'watching').map((e) => ({ ...e, noGuard: checksNoGuard(e, guards), blind: checksBlindGuard(e, guards) }));
  if (!list.length) return [...title, el('p', { class: 'checks-text', text: 'Nothing has gone red the same way more than once.' })];
  const rank = (e) => (e.noGuard ? INSPECTION_ORDER.length : INSPECTION_ORDER.indexOf(e.status));
  const open = list.filter((e) => !checksHasGuard(e)).sort((a, b) => rank(a) - rank(b));
  return [
    ...title,
    checksLongList({
      key: 'checks:failures',
      label: 'Repeated failures',
      groups: [
        { key: 'open', label: 'Without a built guard', rows: open },
        { key: 'built', label: 'Guard built', rows: list.filter(checksHasGuard), fold: true, open: false },
      ],
      row: checksInspectionRow,
      rowKey: checksFailureKey,
      search: 'Search the failures',
      text: (e) => [e.name, e.id, e.excerpt, INSPECTION_STATUS[e.status], e.proposal].filter(Boolean).join(' '),
    }),
  ];
}

// ---- CHK-UI: the status strip, the sub-tabs and their panels ----

/**
 * The sub-tabs, in a fixed order so their places never move. The key is also the address's sub field
 * (#view=checks&sub=guards, board/route.js ROUTE_CHECKS_SUBS). Secret reads only shows when the report has them.
 */
// BOARD-SETTINGS-TIPS-1 (owner 19.12: "Forklaring på faner i checks. Hva er secret reads?"): `about` is the tab's one
// plain line, shown under the tab row while the tab is chosen, and nowhere else (BOARD-CHECKS-1). Facts from the code: the
// In place list is read from the files (cli/checks.mjs), the secret reads are counted for 7 days (secretReadFacts) and logged by default (lib/secretReads.js modeOf).
const CHECKS_SUBS = [
  {
    key: 'suggestions',
    label: 'Suggestions',
    about: 'Checks this project does not have yet, highest level first. A button turns one into a task made for your stack.',
  },
  {
    key: 'inplace',
    label: 'In place',
    about: 'The checks the project already has: gate commands, tools and CI configs, read from your files. Nothing was run, so it shows what is set up, not that it passes.',
  },
  {
    key: 'guards',
    label: 'Guards and failures',
    about: 'Gate failures that keep repeating, the guards built against them and what they caught, and how often each guard recipe was accepted.',
  },
  {
    key: 'secrets',
    label: 'Secret reads',
    about: 'How often an agent printed a secret file (.env, key files) or all environment variables, per track, last 7 days. Logged by default; guards.secretReads block stops it.',
  },
];

/** The level of a suggestion as a pill in its tone (high red, medium orange, low yellow); an unknown level is neutral. */
function checksLevelPill(level) {
  const tone = CHECKS_LEVELS.includes(level) ? level : 'off';
  const pill = checksBadge(null, tone === 'off' ? String(level ?? '-') : CHECKS_PRIORITY[level], tone);
  pill.classList.add('checks-priority');
  return pill;
}

/**
 * Owner 19.12 (again 21.12): each category name in its own text colour, bold. The board's category tokens
 * (lib/queueBoard.js PALETTE, made to be told apart and readable on the card surface in both modes; the registry test
 * checks 4.5:1), written in full so the palette test finds each one. A category the map does not know keeps the
 * default text colour.
 */
const CHECKS_CATEGORY_COLOR = {
  setup: 'var(--color-category-teal)',
  tests: 'var(--color-category-green)',
  ci: 'var(--color-category-ocean-blue)',
  quality: 'var(--color-category-violet)',
  security: 'var(--color-category-plum)',
  dependencies: 'var(--color-category-moss)',
  database: 'var(--color-category-petrol)',
  instructions: 'var(--color-category-bla)',
  client: 'var(--color-category-slate)',
  machine: 'var(--color-category-graphite)',
};
function checksCategoryName(key, title) {
  const name = el('span', { class: 'checks-category', 'data-category': key ?? null, text: title ?? key ?? '-' });
  const color = Object.prototype.hasOwnProperty.call(CHECKS_CATEGORY_COLOR, key) ? CHECKS_CATEGORY_COLOR[key] : null;
  if (color) name.style.setProperty('color', color);
  name.style.setProperty('font-weight', '600');
  return name;
}

/** Owner 19.12 ("Active" broke before its last letter): a pill or status word never breaks inside a word. */
function checksNoWrap(node) {
  node.style.setProperty('white-space', 'nowrap');
  node.style.setProperty('overflow-wrap', 'normal');
  node.style.setProperty('word-break', 'keep-all');
  return node;
}
/**
 * The status of a group, worst first (rank). The word always carries the meaning; the pill reuses the level tones
 * (danger, caution, warn) plus ok and neutral, all token pairs (board.css .checks-pill-*).
 */
const CHECKS_STATUS = {
  broken: { rank: 0, badge: 'broken' },
  needs: { rank: 1, badge: 'needs' },
  warning: { rank: 2, badge: 'needs' },
  due: { rank: 3, badge: 'suggested' },
  ok: { rank: 4, badge: 'active' },
  off: { rank: 5, badge: 'off' },
};

/**
 * UXD-5: the only five badge words in Checks (it had 17 overlapping ones). Every pill in the view comes from
 * checksBadge; the finer state (In CI, Approved, Retired …) is plain text beside it, never another badge word. The pill
 * tones are the level tones plus ok and neutral (board.css .checks-pill-*), and the word carries the meaning.
 */
const CHECKS_BADGES = {
  broken: { word: 'Broken', pill: 'high' },
  needs: { word: 'Needs attention', pill: 'medium' },
  suggested: { word: 'Suggested', pill: 'low' },
  active: { word: 'Active', pill: 'ok' },
  off: { word: 'Off', pill: 'off' },
};
// Owner 19.12 ("Active" broke before its last "e" on In place): the badge never breaks inside its word, so its cell
// is at least as wide as the longest badge word (Needs attention) on one line. `word` and `tone` let the level pill
// (checksLevelPill) come from the same one pill, with its own word.
const checksBadge = (kind, word = CHECKS_BADGES[kind]?.word, tone = CHECKS_BADGES[kind]?.pill) => checksNoWrap(el('span', { class: `checks-pill checks-pill-${tone}`, text: word }));
/** A group status (CHECKS_STATUS) as its word and its badge. */
const checksStatusWord = (status) => CHECKS_BADGES[CHECKS_STATUS[status].badge].word;
const checksStatusPill = (status) => checksBadge(CHECKS_STATUS[status].badge);

/** "just now", "3 min ago", "2 h ago" or "4 days ago" from an ISO time; '-' without one. */
function checksAge(iso) {
  const at = Date.parse(iso ?? '');
  if (!Number.isFinite(at)) return '-';
  const min = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h ago` : checksPlural(Math.round(h / 24), 'day') + ' ago';
}

/**
 * Help text on a trigger: the board's "?" beside it (toggletip, board/tips.js), and the same text in a visually hidden
 * span tied with aria-describedby for a screen reader. The text goes in as the popup's own content, since some of it
 * holds the project's numbers and so cannot stand in helptexts.js. `label` names what the "?" is about. Returns the
 * trigger, the "?" and the span to append.
 */
function checksHelp(node, id, text, label = node.textContent) {
  node.setAttribute('aria-describedby', id);
  const help = toggletip(id, { label, extra: [el('p', { class: 'toggletip-text', text })] });
  help.setAttribute('data-focus', `checks:help:${id}`);
  return [node, ' ', help, el('span', { id, class: 'hidden-for-eye', text })];
}

/**
 * A copy button for a command (accessible name "Copy <command>"); a refused clipboard says how to copy by hand. `short`
 * shows only "Copy" (the command stands next to it as code, checksCommand); the name still says which command.
 */
function checksCopy(command, short = false) {
  return el('button', {
    type: 'button',
    class: 'link-button checks-copy',
    text: short ? 'Copy' : `Copy ${command}`,
    'aria-label': `Copy ${command}`,
    'data-focus': `checks:copy:${command}`,
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(command);
        message(`Copied: ${command}`);
      } catch {
        message(`Could not copy automatically. Select the command and copy it yourself: ${command}`, true);
      }
    },
  });
}

/**
 * One row per group for the strip at the top, sorted worst first (Broken > Needs you > Warning > Due > OK > Off; ties
 * keep the tab order). Each row: key, count (the tab's number), status, one line of state, age and the next step (a
 * button that helps, a command to copy, or null).
 */
function checksStripRows(r) {
  const rows = [];
  // Suggestions: catalog errors are Broken; an open high suggestion needs you; an open medium one is a warning.
  // Tab count reflects the visible open rows (quiet general ideas wait folded under More ideas).
  const open = r.suggestions.filter((s) => s.state === 'open' && s.applies !== false);
  const visible = open.filter((s) => s.quiet !== true);
  const quietCount = open.length - visible.length;
  const n = Object.fromEntries(CHECKS_LEVELS.map((l) => [l, visible.filter((s) => s.priority === l).length]));
  const errors = r.catalogErrors ?? [];
  const top = visible.find((s) => s.priority === 'high') ?? visible.find((s) => s.priority === 'medium') ?? null;
  rows.push({
    key: 'suggestions',
    count: visible.length,
    status: errors.length ? 'broken' : n.high ? 'needs' : n.medium ? 'warning' : 'ok',
    state:
      `${errors.length ? `${checksPlural(errors.length, 'suggestion file')} with a mistake. ` : ''}` +
      `${n.high} high, ${n.medium} medium, ${n.low} low open${quietCount ? ` (${quietCount} in More ideas)` : ''}.${top ? ` Top: ${top.title}` : ''}`,
    age: checksAge(r.scannedAt),
    next: top ? { text: 'Show suggestion', go: () => checksGoTo(top.key) } : null,
  });
  // In place: a gate that is configured but cannot run is Broken (finding #16); known-bug gates waiting are Due.
  // Tab count matches the actual rows drawn in the In place table.
  const kinds = r.found?.kinds ?? [];
  const ci = r.found?.ci ?? [];
  const placesCount = kinds.reduce((sum, k) => sum + (k.places?.length ?? 0), 0);
  const known = r.knownBugs ?? {};
  const broken = kinds.flatMap((k) => (k.places ?? []).filter((p) => p.notRunnable).map((p) => ({ k, p })));
  const waiting = known.proposed ?? 0;
  rows.push({
    key: 'inplace',
    count: placesCount + ci.length + (known.open || known.done ? 1 : 0),
    status: broken.length ? 'broken' : waiting ? 'due' : kinds.length || ci.length ? 'ok' : 'warning',
    state: broken.length
      ? `${checksPlural(broken.length, 'gate')} configured but not runnable: ${broken[0].k.title} (${broken[0].p.notRunnable}).`
      : waiting
        ? `${checksPlural(waiting, 'gate')} from known bugs waiting for your yes.`
        : kinds.length || ci.length
          ? `${checksPlural(kinds.length, 'check')} found, ${ci.length ? `CI: ${ci.map((c) => c.host).join(', ')}` : 'no CI'}.`
          : 'No checks and no CI found yet.',
    age: checksAge(r.scannedAt),
    next: broken.length ? { copy: 'ravenseat doctor' } : waiting ? { text: 'Open Decisions', go: () => openDecisions() } : null,
  });
  // Guards and failures: a registry error is Broken, a blind guard or repeated failure due needs you, a proposed one
  // waits for your yes in Decisions. Count reflects active guards and active failures (not retired/rejected/snoozed).
  const g = r.guards;
  const insp = r.inspection;
  const entries = (insp?.entries ?? []).filter((e) => e.status !== 'watching');
  const activeEntries = entries.filter((e) => e.status !== 'rejected' && e.status !== 'snoozed');
  const due = activeEntries.filter((e) => e.status === 'due');
  const proposed = activeEntries.filter((e) => e.status === 'proposed');
  const guardList = g?.guards ?? [];
  const activeGuards = guardList.filter((x) => x.status !== 'retired');
  const blindGuards = activeGuards.filter((x) => x.measures?.proof?.result === 'BLIND');
  const off = !g && (!insp || insp.mode === 'off');
  const seen = activeEntries.map((e) => e.lastSeen).filter(Boolean).sort().pop();
  rows.push({
    key: 'guards',
    count: activeGuards.length + activeEntries.length,
    status: g?.error ? 'broken' : due.length || blindGuards.length ? 'needs' : proposed.length ? 'due' : off ? 'off' : 'ok',
    state: g?.error
      ? 'The guard registry has a mistake.'
      : blindGuards.length
        ? `${checksPlural(blindGuards.length, 'guard')} stayed green on sabotage: ${blindGuards[0].id}.`
        : due.length
          ? `${checksPlural(due.length, 'repeated failure')} due for a proposal: ${due[0].name}.`
          : proposed.length
            ? `${proposed.length} proposed, waiting for your yes.`
            : off
              ? 'The inspection queue is off.'
              : `${checksPlural(activeGuards.length, 'active guard')}, ${checksPlural(activeEntries.length, 'active failure')}.`,
    age: seen ? checksAge(seen) : '-',
    next: proposed.length && !g?.error && !due.length && !blindGuards.length ? { text: 'Open Decisions', go: () => openDecisions() } : null,
  });
  // Secret reads: only when the setting is on (the report has them); any read in the window is a warning.
  const s = r.secretReads;
  if (s) {
    const byTrack = s.byTrack ?? [];
    const reads = byTrack.reduce((sum, x) => sum + (x.count ?? 0), 0);
    rows.push({
      key: 'secrets',
      count: byTrack.length,
      status: byTrack.length ? 'warning' : 'ok',
      state: byTrack.length
        ? `${checksPlural(reads, 'read')} by ${checksPlural(byTrack.length, 'track')} in the last ${s.days} days.`
        : `No agent printed a secret in the last ${s.days} days.`,
      age: `last ${s.days} days`,
      next: null,
    });
  }
  const order = CHECKS_SUBS.map((x) => x.key);
  return rows.sort((a, b) => CHECKS_STATUS[a.status].rank - CHECKS_STATUS[b.status].rank || order.indexOf(a.key) - order.indexOf(b.key));
}


/** The sub-tab shown now: the chosen one when it is there, else the worst group that is not OK, else Suggestions. */
function checksSubNow(rows) {
  if (t.checks.sub && rows.some((x) => x.key === t.checks.sub)) return t.checks.sub;
  const worst = rows[0];
  return worst && CHECKS_STATUS[worst.status].rank < CHECKS_STATUS.ok.rank ? worst.key : 'suggestions';
}

/**
 * Writes the sub-tab into the address with replaceState (board/route.js routeHash): Back goes to the previous view, not
 * through every sub-tab. Nothing before the first state has applied the link (routeReady) or while Plans is shown.
 */
function checksSyncSub() {
  if (typeof routeHash !== 'function' || typeof routeReady === 'undefined' || !routeReady) return;
  if (t.view !== 'checks' || document.body.classList.contains('room-plans')) return;
  const want = routeHash({ view: 'checks', task: t.selected, sub: t.checks.sub });
  if (want !== hashWithoutKey(location.hash)) history.replaceState(null, '', location.pathname + location.search + want);
}

/** Chooses a sub-tab (a click, the arrow keys or a Group link in the strip); `focusTab` puts focus on the tab after the draw. */
function chooseChecksSub(key, focusTab = false) {
  t.checks.sub = key;
  if (focusTab) t.checks.focus = { key: `checks:tab:${key}`, row: null };
  checksSyncSub();
  draw();
  if (focusTab) $(`checks-tab-${key}`)?.focus({ preventScroll: true });
}

/** The next-step cell of a strip row: a button, a command to copy, or nothing. */
function checksNext(row) {
  const n = row.next;
  if (!n) return null;
  if (n.copy) return checksCopy(n.copy);
  return el('button', { type: 'button', class: 'link-button', text: n.text, 'data-focus': `checks:next:${row.key}`, onclick: n.go });
}

/**
 * UXD-5: the group's state as one line at the top of its panel (the separate status table above the tabs is gone; the
 * tab row carries the status dot and the count): the badge, the state, the age and the next step.
 */
function checksGroupLine(row) {
  return el(
    'p',
    { class: 'checks-text checks-group-line', 'data-group': row.key, 'data-status': row.status },
    // No "Active" beside a zero: there is nothing there that could be active.
    row.status === 'ok' && !row.count ? null : checksStatusPill(row.status),
    ` ${row.state}${row.age && row.age !== '-' ? ` (${row.age})` : ''} `,
    checksNext(row),
  );
}

/** UXD-5 / U4: high-contrast foreground dot tokens so small status dots remain legible on light and dark surfaces. */
const CHECKS_DOT = { high: 'var(--color-on-tone-danger)', medium: 'var(--color-on-tone-caution)', low: 'var(--color-on-tone-warn)', ok: 'var(--color-on-tone-ok)', off: 'var(--color-outline)' };

/**
 * The sub-tabs: a WAI-ARIA tablist with roving tabindex. The arrow keys, Home and End move and select at once
 * (automatic activation: one panel is cheap to draw), Enter and Space select as a button does. The label carries the
 * count; a Broken or Needs you group gets the red dot and the status word in its accessible name.
 */
function checksTabs(rows, sub) {
  const subs = CHECKS_SUBS.filter((x) => rows.some((r) => r.key === x.key));
  return el(
    'div',
    {
      class: 'toggles checks-tabs',
      role: 'tablist',
      'aria-label': 'Checks sections',
      onkeydown: (e) => {
        const i = subs.findIndex((x) => `checks-tab-${x.key}` === document.activeElement?.id);
        if (i < 0) return;
        const j = window.QueueA11y.tabMeasure(subs.length, i, e.key);
        if (j == null) return;
        e.preventDefault();
        chooseChecksSub(subs[j].key, true);
      },
    },
    ...subs.map((x) => {
      const row = rows.find((r) => r.key === x.key);
      const pill = CHECKS_BADGES[CHECKS_STATUS[row.status].badge].pill;
      return el(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `checks-tab-${x.key}`,
          class: 'toggles-button checks-tab',
          'data-status': row.status,
          'aria-selected': x.key === sub ? 'true' : 'false',
          'aria-controls': `checks-panel-${x.key}`,
          tabindex: x.key === sub ? '0' : '-1',
          'data-focus': `checks:tab:${x.key}`,
          onclick: () => chooseChecksSub(x.key, true),
        },
        // UXD-5: a status dot per group (tone token), the label with its count, and the status word for a screen reader.
        el('span', { class: 'dot checks-dot', 'aria-hidden': 'true', '--p': CHECKS_DOT[pill] }),
        ' ',
        tabLabel(`${x.label} (${row.count})`),
        el('span', { class: 'hidden-for-eye', text: `, ${checksStatusWord(row.status).toLowerCase()}` }),
      );
    }),
  );
}

/**
 * The Suggestions panel (CHK-UI-B): one table, level first, then two closed row groups: "More ideas" (quiet low ones)
 * and "Set aside" (with Bring back). Category is a column, so there are no category groups and no filter.
 */
function checksSuggestionsPanel(r) {
  const open = r.suggestions.filter((s) => s.state !== 'dismissed');
  const aside = r.suggestions.filter((s) => s.state === 'dismissed');
  // A low idea with no signal in the project (quiet, lib/checksCatalog.js CONTEXT) waits under "More ideas", so the
  // list starts with what the scan found. One in the queue or planned stays up. Nothing is removed or lowered.
  const quiet = open.filter((s) => s.quiet === true && s.state === 'open');
  const shown = open.filter((s) => !quiet.includes(s));
  const out = [
    shown.length
      ? checksSuggestionTable(shown, r.categories, 'Suggestions')
      : el('p', {
          class: 'checks-text',
          text: quiet.length ? `Nothing needs you. ${checksPlural(quiet.length, 'general idea')} under More ideas.` : 'Nothing needs you.',
        }),
  ];
  if (quiet.length)
    out.push(
      el(
        'p',
        { class: 'checks-fold-head' },
        ...checksHelp(
          checksExpand('more', `More ideas (${quiet.length})`, 'checks-more-rows'),
          'checks-more-hint',
          'Low ideas that fit most projects with this setup. The scan found no gap behind them, so they wait here. They come up by themselves once something is found.',
        ),
      ),
      el(
        'div',
        { id: 'checks-more-rows', class: 'checks-fold checks-more', hidden: !t.checks.open.has('more') },
        checksSuggestionTable(quiet, r.categories, 'More ideas'),
      ),
    );
  if (aside.length) {
    const row = (s) => {
      const busyBack = t.checks.busy === `restore:${s.key}`;
      return el(
        'tr',
        { 'data-focus-row': `checks:row:${s.key}` },
        el('td', null, checksLevelPill(s.priority)),
        el('th', { scope: 'row', text: s.title }),
        // Its condition no longer holds: brought back, it shows among the suggestions again once it applies.
        el('td', { class: 'checks-source', text: s.applies === false ? 'Does not apply now; brought back, it shows again once it applies.' : '-' }),
        el(
          'td',
          null,
          el('button', {
            type: 'button',
            class: 'link-button',
            text: busyBack ? 'Bringing back …' : 'Bring back',
            disabled: busyBack,
            'data-focus': `checks:back:${s.key}`,
            onclick: () => checksWrite({ action: 'restore', key: s.key }, 'Brought back'),
          }),
        ),
      );
    };
    out.push(
      el('p', { class: 'checks-fold-head' }, checksExpand('aside', `Set aside (${aside.length})`, 'checks-aside-rows')),
      el(
        'div',
        { id: 'checks-aside-rows', class: 'checks-fold checks-aside', hidden: !t.checks.open.has('aside') },
        checksTable('Set aside', ['Level', 'Suggestion', 'Note', 'Action'], [el('tbody', null, ...aside.map(row))]),
      ),
    );
  }
  return out;
}

/**
 * The In place panel (CHK-UI-B): one row per place a check runs, gates that cannot run first (with `ravenseat doctor`
 * to copy), then the CI configs, then the known-bug gates as the last row ("N waiting" opens Decisions).
 */
function checksInPlacePanel(r) {
  const kinds = r.found?.kinds ?? [];
  const ci = r.found?.ci ?? [];
  const known = r.knownBugs ?? {};
  if (!kinds.length && !ci.length && !known.open && !known.done)
    return [el('p', { class: 'checks-text', text: 'No checks and no CI found yet. That is a normal place to start.' })];
  const places = kinds.flatMap((k) => {
    const inCi = (k.places ?? []).some((p) => p.where === 'ci');
    return (k.places ?? []).map((p) => ({ k, p, inCi }));
  });
  // A gate that cannot run (doctor's runnable check, finding #16) comes first; the rest keep the report's order.
  places.sort((a, b) => (b.p.notRunnable ? 1 : 0) - (a.p.notRunnable ? 1 : 0));
  const placeRow = ({ k, p, inCi }) =>
    el(
      'tr',
      { 'data-status': p.notRunnable ? 'broken' : inCi ? 'ok' : 'off' },
      // UXD-5: Broken or Active as the badge; whether CI runs it is plain text in the Where cell.
      el('td', null, checksBadge(p.notRunnable ? 'broken' : 'active')),
      el('th', { scope: 'row', text: k.title }),
      el('td', {
        text: `${CHECKS_WHERE[p.where] ?? p.where}${p.where === 'ci' ? '' : inCi ? ', also in CI' : ', not in CI'}${p.notRunnable ? ` (configured, but not runnable: ${p.notRunnable})` : ''}`,
      }),
      el('td', null, p.command ? checksCommand(p.command) : '-'),
      el('td', { class: 'checks-source', text: [p.file, p.job ? `job ${p.job}` : null].filter(Boolean).join(', ') || '-' }),
      el('td', null, p.notRunnable ? checksCommand('ravenseat doctor') : null),
    );
  const ciRow = (c) =>
    el(
      'tr',
      { 'data-status': 'ci' },
      el('td', null, checksBadge('active')),
      el('th', { scope: 'row', text: c.host }),
      el('td', { text: 'CI config' }),
      el('td', { class: 'checks-source', text: [c.triggers?.length ? `Runs on: ${c.triggers.join(', ')}.` : '', c.jobs?.length ? `Jobs: ${c.jobs.join(', ')}.` : ''].filter(Boolean).join(' ') || '-' }),
      el('td', { class: 'checks-source' }, el('code', { text: c.file })),
      el('td'),
    );
  const rows = [...places.filter((x) => x.p.notRunnable).map(placeRow), ...ci.map(ciRow), ...places.filter((x) => !x.p.notRunnable).map(placeRow)];
  if (known.open || known.done) {
    const waiting = known.proposed ?? 0;
    rows.push(
      el(
        'tr',
        { 'data-status': waiting ? 'due' : 'ok' },
        el('td', null, checksStatusPill(waiting ? 'due' : 'ok')),
        el('th', { scope: 'row', text: 'Gates from known bugs' }),
        el('td', { text: 'Gate' }),
        el('td', { text: `${waiting} waiting for your yes, ${(known.open ?? 0) - waiting} approved, ${known.done ?? 0} done.` }),
        el('td', { text: '-' }),
        el(
          'td',
          null,
          waiting
            ? el('button', { type: 'button', class: 'link-button', text: `${waiting} waiting`, 'data-focus': 'checks:known', onclick: () => openDecisions() })
            : null,
        ),
      ),
    );
  }
  return [checksTable('Checks in place', ['Status', 'Check', 'Where', 'Command', 'File or job', 'Action'], [el('tbody', null, ...rows)])];
}

/** The tab's one plain line (CHECKS_SUBS about) at the top of its panel, so it shows under the tab row while chosen. */
function checksTabAbout(sub) {
  return el('p', { class: 'checks-text checks-tab-about', 'data-group': sub.key, text: sub.about ?? '' });
}

/** The panel of one sub-tab. */
function checksPanelContent(r, sub) {
  // The last security audit (board/securityAudit.js) and adversarial reviews (board/advReview.js) stand under the checks.
  if (sub === 'inplace')
    return [...checksInPlacePanel(r), ...(typeof securityAuditSection === 'function' ? securityAuditSection() : []), ...(typeof advReviewResults === 'function' ? advReviewResults() : [])];
  if (sub === 'guards') return [...checksInspectionSection(r.inspection, r.guards?.guards), ...checksGuardsSection(r.guards), ...checksPrecisionSection(r.recipePrecision)];
  if (sub === 'secrets') return checksSecretReadsSection(r.secretReads);
  return checksSuggestionsPanel(r);
}

/**
 * Focus back where it was after a redraw (UX review M7, WCAG 2.4.3; as Timeline and Decisions do): the control with the
 * same data-focus key, or, when it is gone or disabled (a write in progress, a card set aside), the first enabled
 * button of the same row, the row itself, then the panel. Only while focus was in the view: never steals it.
 */
let checksRestoring = false;
function checksRestoreFocus(view, sub) {
  const f = t.checks.focus;
  if (!f) return;
  const a = document.activeElement;
  if (a && a !== document.body && !view.contains(a)) return;
  const q = (sel) => view.querySelector(sel);
  const row = f.row ? `[data-focus-row="${CSS.escape(f.row)}"]` : null;
  const candidates = [
    f.key ? q(`[data-focus="${CSS.escape(f.key)}"]`) : null,
    row ? q(`${row} button:not([disabled])`) : null,
    row ? q(row) : null,
    q(`#checks-panel-${sub}`),
  ];
  checksRestoring = true;
  try {
    for (const c of candidates) {
      if (!c || c.disabled) continue;
      c.focus({ preventScroll: true });
      if (document.activeElement === c) return;
    }
  } finally {
    checksRestoring = false;
  }
}

/**
 * The header: the title, the room's "?", "Rescan config" and the stamp "Read N min ago". What the view is stands behind the
 * "?" (board/helptexts.js checks.page).
 */
function checksHeader(r) {
  const stamp = r ? el('span', { class: 'checks-stamp', text: `Read ${checksAge(r.scannedAt)}` }) : null;
  return el(
    'div',
    { class: 'checks-head' },
    el('h2', { class: 'decide-heading', text: 'Checks' }),
    toggletip('checks.page', { label: 'Checks' }),
    el('button', {
      type: 'button',
      class: 'button button-outline',
      text: t.checks.fetching ? 'Rescanning …' : 'Rescan config',
      title: 'Reads the checks from your files again. Nothing is run.',
      disabled: t.checks.fetching,
      'data-focus': 'checks:read',
      onclick: () => getChecks(true),
    }),
    stamp,
  );
}

/** A refetch that failed while a report is on screen (UX review M4): the old result stays, with its time and a retry. */
function checksRefetchAlert(r) {
  const at = Date.parse(r.scannedAt ?? '') || t.checks.time;
  const time = at ? new Date(at).toTimeString().slice(0, 5) : 'before';
  return el(
    'p',
    { class: 'checks-alert', role: 'alert' },
    `Could not read the checks again. Showing the result from ${time}. `,
    el('button', { type: 'button', class: 'link-button', text: 'Try again', 'data-focus': 'checks:retry', onclick: () => getChecks(true) }),
  );
}

/** The whole view, into main. */
function drawChecks() {
  const r = t.checks.report;
  const wrap = el('div', {
    class: 'checks-view',
    onfocusin: (e) => {
      if (checksRestoring) return;
      const n = e.target;
      t.checks.focus = {
        key: n?.dataset?.focus ?? n?.closest?.('[data-focus]')?.dataset?.focus ?? null,
        row: n?.closest?.('[data-focus-row]')?.dataset?.focusRow ?? null,
      };
    },
  });
  wrap.append(checksHeader(r));
  if (!r) {
    if (t.checks.error)
      wrap.append(
        el(
          'p',
          { class: 'empty', role: 'alert' },
          `Could not read the checks: ${t.checks.error} `,
          el('button', { type: 'button', class: 'link-button', text: 'Try again', 'data-focus': 'checks:retry', onclick: () => getChecks(true) }),
        ),
      );
    else {
      // The first read: one polite status line, and placeholder rows instead of an empty view (C3).
      wrap.setAttribute('aria-busy', 'true');
      wrap.append(el('p', { class: 'checks-source', role: 'status', text: 'Reading the project …' }), checksSkeleton());
    }
    main.append(wrap);
    checksRestoreFocus(wrap, t.checks.sub);
    return;
  }
  if (t.checks.error) wrap.append(checksRefetchAlert(r));
  const rows = checksStripRows(r);
  const sub = checksSubNow(rows);
  // The first report fixes the default, so the panel does not jump when the worst group changes later.
  if (t.checks.sub !== sub) {
    t.checks.sub = sub;
    checksSyncSub();
  }
  // UXD-5: one tab row (a status dot and the count per group); no separate status table above it.
  wrap.append(checksTabs(rows, sub));
  for (const x of CHECKS_SUBS.filter((c) => rows.some((row) => row.key === c.key))) {
    const panel = el('div', {
      role: 'tabpanel',
      id: `checks-panel-${x.key}`,
      class: 'checks-panel',
      'aria-labelledby': `checks-tab-${x.key}`,
      tabindex: '0',
      'data-focus': `checks:panel:${x.key}`,
    });
    // Every panel is drawn (as the one long view was), the others hidden: each tab's aria-controls has its panel, and
    // a find in the page or a test reads the same text as before.
    panel.append(checksTabAbout(x), checksGroupLine(rows.find((row) => row.key === x.key)), ...checksPanelContent(r, x.key));
    panel.hidden = x.key !== sub;
    wrap.append(panel);
  }
  for (const e of r.catalogErrors ?? []) wrap.append(el('p', { class: 'setting-error', text: `A suggestion file has a mistake: ${e}` }));
  wrap.append(checksOffHint());
  main.append(wrap);
  checksRestoreFocus(wrap, sub);
}

/**
 * The quiet way to turn the tab off (B28, UX review C2): a line at the end of the view that opens Settings on the
 * existing "Show the Checks tab" switch. It no longer sits in the header next to "Read again" with the same weight,
 * and the view writes nothing itself: the switch in Settings does the write, as before.
 */
function checksOffHint() {
  return el(
    'p',
    { class: 'checks-source checks-off-hint' },
    'Do not need this tab? ',
    el('button', {
      type: 'button',
      class: 'link-button',
      text: 'Turn it off in Settings',
      title: 'Opens Settings at the Checks switch. Guards and gates are not affected.',
      // openSettingsAt chooses the Checks tab first, then focuses the switch there (B8).
      onclick: () => openSettingsAt('checks-panel'),
    }),
  );
}
