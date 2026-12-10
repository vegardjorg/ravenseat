// =============================================================
// checks.js: the Checks tab: what the project has for checking its code, and prioritized suggestions, each with a button
// that adds its investigation and planning to the queue. CHK-UI: a header with "Read N min ago", a status strip (one row
// per group, worst first), then sub-tabs (Suggestions, In place, Guards and failures, Secret reads) with one panel each.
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
 * The view's own state. `open` keeps a card's details open across redraws. `sub` is the chosen sub-tab (CHK-UI; null
 * until the first report picks the default), `focus` what had focus in the view ({ key, row }, restored after a redraw),
 * `tried` when the last read started (the background read for the menu marker waits two minutes after it).
 */
t.checks = {
  report: null,
  error: null,
  fetching: false,
  time: 0,
  tried: 0,
  open: new Set(),
  asideOpen: false,
  moreOpen: false,
  busy: null,
  sub: null,
  focus: null,
};

const CHECKS_WHERE = { ci: 'CI', gate: 'Gate', script: 'Script', hook: 'Git hook', config: 'Config' };
const CHECKS_PRIORITY = { high: 'High', medium: 'Medium', low: 'Low' };
/** The levels, highest first: the order of the tally at the top of the view (QA-1a). */
const CHECKS_LEVELS = ['high', 'medium', 'low'];
/**
 * The classes of a level pill (QA-1a). board.css colors checks-pill-high with the danger tone (red), -medium with
 * caution (orange) and -low with warn (yellow); a level outside the three gets the plain pill shape and no color.
 */
const checksPillClass = (level) => `checks-pill checks-pill-${CHECKS_LEVELS.includes(level) ? level : 'other'}`;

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
  if (t.checks.fetching || !t.key) return;
  if (!fresh && t.checks.report && Date.now() - t.checks.time < 60_000) return;
  t.checks.fetching = true;
  t.checks.tried = Date.now();
  try {
    const answer = await api(`/api/checks${fresh ? '?fresh=1' : ''}`);
    t.checks.report = answer.report ?? null;
    t.checks.error = null;
    t.checks.time = Date.now();
  } catch (e) {
    t.checks.error = e.message;
  } finally {
    t.checks.fetching = false;
    if (t.view === 'checks') draw();
    if (typeof drawMenuMarkers === 'function') drawMenuMarkers();
  }
}

/** One write, then a new overview. `done` is the toast. */
async function checksWrite(body, done) {
  t.checks.busy = body.key ?? body.action;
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

function checksFoundCard(k) {
  const places = k.places.map((p) => {
    // A gate that cannot run (doctor's runnable check, finding #16) says so, with the reason, instead of looking in place.
    const where = `${CHECKS_WHERE[p.where] ?? p.where}${p.notRunnable ? ` (configured, but not runnable: ${p.notRunnable})` : ''}`;
    const from = [p.file, p.job ? `job ${p.job}` : null].filter(Boolean).join(', ');
    return el(
      'li',
      null,
      el('span', { class: 'checks-where', text: where }),
      ' ',
      p.command ? el('code', { text: p.command }) : null,
      el('span', { class: 'checks-source', text: ` ${from}` }),
    );
  });
  const inCi = k.places.some((p) => p.where === 'ci');
  return el(
    'li',
    { class: 'checks-card' },
    el(
      'div',
      { class: 'checks-card-head' },
      el('h4', { class: 'checks-card-title', text: k.title }),
      el('span', { class: 'badge', text: inCi ? 'In CI' : 'Not in CI' }),
    ),
    el('ul', { class: 'checks-places' }, ...places),
  );
}

function checksCiCard(c) {
  return el(
    'li',
    { class: 'checks-card' },
    el(
      'div',
      { class: 'checks-card-head' },
      el('h4', { class: 'checks-card-title', text: c.host }),
      el('span', { class: 'badge', text: 'CI config' }),
    ),
    el('p', { class: 'checks-text' }, el('code', { text: c.file })),
    c.triggers.length ? el('p', { class: 'checks-source', text: `Runs on: ${c.triggers.join(', ')}` }) : null,
    c.jobs.length ? el('p', { class: 'checks-source', text: `Jobs: ${c.jobs.join(', ')}` }) : null,
  );
}

/** Copies the text of an `ask` card. Where the clipboard is refused, the text is on the card to select by hand. */
async function copyChecksAsk(s) {
  try {
    await navigator.clipboard.writeText(s.ask);
    message('Copied. Paste it to Claude in your own session.');
  } catch {
    message('Could not copy automatically: select the text on the card and copy it yourself.', true);
  }
}

/** The card's one action button; data-focus keeps the keyboard on it across the redraws of a write (CHK-UI). */
function checksButton(s) {
  const b = checksButtonOf(s);
  b?.setAttribute('data-focus', `checks:act:${s.key}`);
  return b;
}

function checksButtonOf(s) {
  const busy = t.checks.busy === s.key;
  // The card quick-gate-add has one button per guard, on its list (checksQuickGateList), not one for the card.
  if (s.action === 'quick-gate') return null;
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
  // The dependency audit's card (roadmap 0å KD-4): one update task, always proposed (cli/checks.mjs planDepFix).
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
function checksBuildGate(i) {
  const state = i.proposal?.state;
  if (state === 'full') return el('span', { class: 'checks-source', text: ' Build as gate waits for a free slot.' });
  if (state !== 'add') return null;
  const busy = t.checks.busy === 'build-gate';
  return el('button', {
    type: 'button',
    class: 'button button-outline',
    text: busy ? 'Adding …' : 'Build as gate',
    disabled: busy,
    'data-focus': `checks:gate:${i.key}`,
    title: 'Adds one proposed gate task with your gate commands, CI file, test runner, the recipe and the places. Nothing runs before you approve it.',
    onclick: () => checksWrite({ action: 'build-gate', item: i.key }, 'Gate proposed'),
  });
}

/**
 * The due classes on the card ledger-recipes (lib/checksCatalog.js ledgerItems), one line each: where, how often, the
 * places (paths only), the stack and the recipe. Text only, never HTML from the report.
 */
/** One finding of the dependency audit as text (the same words as lib/osv.js findingText). */
function checksFindingText(f) {
  const to = f.fixed ? ` to ${f.fixed} or later` : ' (no fixed version published yet)';
  return `${f.name} ${f.version}${to}`;
}

/**
 * The dependency audit's card body (roadmap 0å KD-4, lib/checksCatalog.js depAudit): when it ran and the counts, then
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
  const more = d.open > worst.length ? [el('li', { text: `And ${d.open - worst.length} more: ravenseat catalog deps --audit lists them all.` })] : [];
  return el(
    'div',
    {},
    el('p', { class: 'checks-source', text: notes.join(' ') }),
    worst.length ? el('ul', { class: 'checks-places', 'aria-label': 'Worst findings' }, ...worst, ...more) : null,
  );
}

function checksLedgerList(ledger) {
  const items = (ledger?.items ?? []).map((i) => {
    const where = i.scope === 'project' ? 'across the project' : `in ${i.area}`;
    const proposed = i.proposal?.state === 'extend' && i.proposal.task ? ` Proposed as ${i.proposal.task}.` : '';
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
    // A recipe damped by its precision is named, never offered (lib/recipePrecision.js); the list below has its numbers.
    const note = damped ? ` Damped recipe, listed under Recipe precision and not offered here: ${damped}.` : '';
    return el(
      'li',
      {},
      el('span', { class: 'checks-where', text: `${i.title} ${where}: ${i.incidents} incident(s).` }),
      el('span', { text: `${proposed}${places}${stack}${recipe}${note}` }),
      checksBuildGate(i),
    );
  });
  const tail = [];
  if (ledger?.more) tail.push(el('li', { text: `And ${ledger.more} more.` }));
  if (ledger?.capFull) tail.push(el('li', { text: 'The cap of three open proposals is full, so a new gate proposal waits for a free slot.' }));
  return el('ul', { class: 'checks-places' }, ...items, ...tail);
}

/**
 * The gate guards whose command is not in gates.quick, on the card quick-gate-add (lib/quickGate.js items, 0i step 9b):
 * one line each with the exact command, and a button that posts { action: 'quick-add', item: <guard id> }. Only the id
 * is sent; `ravenseat checks quick-add` reads the command from the registry, can only add it, and never runs it.
 */
function checksQuickGateList(items) {
  const busy = t.checks.busy === 'quick-add';
  const lines = items.map((i) =>
    el(
      'li',
      {},
      el('span', { class: 'checks-where', text: `${i.guard} ${i.title}:` }),
      el('code', { text: i.command }),
      el('span', { text: i.inFull ? ' (in gates.full only)' : '' }),
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: busy ? 'Saving …' : 'Add to gates.quick',
        disabled: busy,
        'data-focus': `checks:quick:${i.guard}`,
        title: `Adds "${i.command}" at the end of gates.quick in queue.config.json. Nothing runs now, and no command is removed. Commit the file afterwards.`,
        onclick: () => checksWrite({ action: 'quick-add', item: i.guard }, 'Added to gates.quick'),
      }),
    ),
  );
  return el('ul', { class: 'checks-places' }, ...lines);
}

/**
 * One suggestion card. In a category group (B10) the card says nothing about its category (the group heading does) and
 * its headings sit one level under the group's h4: the title h5, its inner headings h6. In the "More ideas" fold, which
 * is not grouped, the card names its category and its title is h4 as before. The card has an id and tabindex -1, so the
 * Important box can scroll to it and put focus on it (checksGoTo).
 */
function checksSuggestionCard(s, categories, { grouped = false } = {}) {
  const title = grouped ? 'h5' : 'h4';
  const inner = grouped ? 'h6' : 'h5';
  const details = el(
    'details',
    { class: 'checks-details' },
    el('summary', { text: 'What this involves' }),
    el(inner, { text: 'Investigate' }),
    el('p', { class: 'checks-template', text: s.investigate }),
    el(inner, { text: 'Plan and build' }),
    el('p', { class: 'checks-template', text: s.plan }),
  );
  details.open = t.checks.open.has(s.key);
  details.addEventListener('toggle', () => {
    if (details.open) t.checks.open.add(s.key);
    else t.checks.open.delete(s.key);
  });
  const category = categories.find((c) => c.key === s.category)?.title ?? s.category;
  const under = s.state === 'queued' ? `In the queue: ${s.taskId}` : s.state === 'planned' ? `Plan delivered: ${s.taskId}` : null;
  return el(
    'li',
    {
      class: `checks-card checks-suggestion checks-${s.priority}`,
      id: checksCardId(s.key),
      tabindex: '-1',
      'data-focus': `checks:card:${s.key}`,
      'data-focus-row': `checks:row:${s.key}`,
    },
    el(
      'div',
      { class: 'checks-card-head' },
      // The level word is a pill in its level's color (QA-1a); the word still carries the meaning without color.
      el('span', { class: `checks-priority ${checksPillClass(s.priority)}`, text: CHECKS_PRIORITY[s.priority] ?? s.priority }),
      grouped ? null : el('span', { class: 'checks-source', text: category }),
    ),
    el(title, { class: 'checks-card-title', text: s.title }),
    el('p', { class: 'checks-text', text: s.why }),
    s.quickGate?.length
      ? checksQuickGateList(s.quickGate)
      : s.ledger?.items?.length
        ? checksLedgerList(s.ledger)
        : s.depAudit
          ? checksDepAuditList(s.depAudit)
          : s.detail ? el('p', { class: 'checks-source', text: s.detail }) : null,
    s.action === 'ask'
      ? el(
          'div',
          { class: 'checks-ask' },
          el(inner, { text: 'Ask Claude in your session' }),
          el('p', { class: 'checks-template', text: s.ask }),
        )
      : s.action
        ? null
        : details,
    el(
      'div',
      { class: 'checks-actions' },
      under ? el('span', { class: 'checks-state', text: under }) : checksButton(s),
      under
        ? null
        : el('button', {
            type: 'button',
            class: 'button button-outline',
            text: 'Set aside',
            'data-focus': `checks:aside:${s.key}`,
            onclick: () => checksWrite({ action: 'dismiss', key: s.key }, 'Set aside'),
          }),
      // "Not building" (roadmap 0f): set aside and also write a proposed entry in the project catalog, which the owner
      // accepts later. Only while catalog.captureAnswers is not off (the state's captureAnswers).
      under || !['explicit', 'suggest'].includes(t.data?.captureAnswers)
        ? null
        : el('button', {
            type: 'button',
            class: 'button button-outline',
            text: 'Set aside, keep as not building',
            'data-focus': `checks:keep:${s.key}`,
            title: 'Sets the card aside and writes a proposed "not building" entry in the project catalog. You accept it yourself later.',
            onclick: () => checksWrite({ action: 'dismiss', key: s.key, keep: true }, 'Set aside, kept as a proposed "not building" entry'),
          }),
      s.action || under ? null : el('span', { class: 'checks-source', text: `About ${s.contentMin} min of agent work` }),
    ),
  );
}

/** A safe id part from a key (a catalog key is a slug; anything else from an own catalog is made safe). */
const checksIdPart = (key) => String(key).replace(/[^A-Za-z0-9_-]/g, '-');
/** A suggestion card's id, the target of the Important box's buttons. */
const checksCardId = (key) => `checks-card-${checksIdPart(key)}`;

/**
 * The suggestions grouped by category (B10): one section per category that has a card, in the order of
 * checks-catalog/categories.json (report.categories keeps it), with a real h4 heading and the category's one line.
 * A category a card names that the list does not have (an own catalog) comes last, under its key. Inside a group the
 * cards keep the report's order, so the most important come first there too. Empty groups are not drawn.
 */
function checksGroups(list, categories) {
  const known = categories.map((c) => c.key);
  const extra = [...new Set(list.map((s) => s.category))].filter((k) => !known.includes(k));
  return [...known, ...extra]
    .map((key) => {
      const cards = list.filter((s) => s.category === key);
      if (!cards.length) return null;
      const c = categories.find((x) => x.key === key);
      const id = `checks-group-${checksIdPart(key)}`;
      return el(
        'section',
        // a group with more than one card takes the whole row (board.css .checks-group-wide); one card takes a column
        { class: cards.length > 1 ? 'checks-group checks-group-wide' : 'checks-group', 'aria-labelledby': id },
        el('h4', { id, class: 'checks-group-title', text: c?.title ?? key }),
        c?.text ? el('p', { class: 'checks-source', text: c.text }) : null,
        el('ul', { class: 'checks-grid' }, ...cards.map((s) => checksSuggestionCard(s, categories, { grouped: true }))),
      );
    })
    .filter(Boolean);
}

/**
 * Scrolls to a suggestion's card (or, with no key, to the Suggestions panel) and puts focus there (B34, UX review C1).
 * The Suggestions sub-tab is chosen first when another one is open (CHK-UI), so the card is on the page.
 */
function checksGoTo(key) {
  if (t.checks.sub !== 'suggestions') {
    t.checks.sub = 'suggestions';
    checksSyncSub();
    draw();
  }
  const id = key ? checksCardId(key) : 'checks-panel-suggestions';
  const target = document.getElementById(id);
  if (!target) return;
  // A card in a closed fold ("More ideas") is opened first, so the focus lands on something visible.
  const fold = target.closest('details');
  if (fold && !fold.open) fold.open = true;
  // The ring shows where the focus went also after a mouse click (where :focus-visible would not), until it leaves.
  // The class comes first, so its scroll margin keeps the target clear of the top edge.
  target.classList.add('checks-target');
  target.addEventListener('blur', () => target.classList.remove('checks-target'), { once: true });
  target.scrollIntoView({ block: 'start' });
  target.focus({ preventScroll: true });
}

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

/** One guard from the registry (report.guards, cli/inspection.mjs guardsBoard). */
function checksGuardCard(g) {
  const m = g.measures ?? {};
  const against = [g.against?.lesson, g.against?.signature ? `signature ${g.against.signature}` : null].filter(Boolean).join('; ');
  return el(
    'li',
    { class: 'checks-card' },
    el(
      'div',
      { class: 'checks-card-head' },
      el('h4', { class: 'checks-card-title', text: g.title }),
      el('span', { class: 'badge', text: GUARD_KIND[g.kind] ?? g.kind }),
      g.status === 'retired' ? el('span', { class: 'badge', text: 'Retired' }) : null,
    ),
    el('p', { class: 'checks-text', text: g.explain }),
    against ? el('p', { class: 'checks-source', text: `Against: ${against}` }) : null,
    g.command ? el('p', { class: 'checks-text' }, el('code', { text: g.command })) : null,
    m.runs != null
      ? el('p', {
          class: 'checks-source',
          text:
            `Caught ${checksPlural(m.caughtSince ?? 0, 'time')} since built (${checksPlural(m.runs, 'run')})` +
            `${m.lastRed ? `, last red ${String(m.lastRed).slice(0, 10)}` : ''}.`,
        })
      : null,
    el('p', { class: 'checks-source', text: `${g.id}, built ${g.built}${g.task ? ` by ${g.task}` : ''}` }),
  );
}

/** The Guards section: the tracked guard registry. */
function checksGuardsSection(guards) {
  if (!guards) return [];
  const list = guards.guards ?? [];
  return [
    el('h3', { class: 'decide-group-title', text: 'Guards' }),
    el('p', { class: 'decide-hint', text: `The guards this project has built and what each one guards against (${guards.file}, tracked in git).` }),
    guards.error ? el('p', { class: 'setting-error', text: `The guard registry has a mistake: ${guards.error}` }) : null,
    list.length
      ? el('ul', { class: 'checks-grid' }, ...list.map(checksGuardCard))
      : el('p', { class: 'checks-text', text: 'No guards in the registry yet. A built inspection proposal adds one.' }),
  ].filter(Boolean);
}

/** The readable name of a secret-read rule (lib/secretReads.js RULES). */
const SECRET_READ_RULES = { 'env-file-read': 'printed a .env file', 'key-file-read': 'printed a key file', 'env-dump': 'printed the environment' };

/**
 * Secret reads by agents (report.secretReads, cli/checks.mjs secretReadFacts, guards.secretReads): per track, how often
 * a guarded agent printed a .env or key file or the whole environment in the last days. Text only; the rows carry the
 * rule, never the command or a path. Not shown when the setting is off.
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
      'li',
      {},
      el('span', { class: 'checks-where', text: `${x.track}: ` }),
      el('span', {
        text: `${checksPlural(x.count, 'read')}${x.blocked ? `, ${x.blocked} blocked` : ''} (${x.rules.map((r) => SECRET_READ_RULES[r] ?? r).join(', ')}).`,
      }),
    );
  return [
    el('h3', { class: 'decide-group-title', text: `Secret reads by agents (last ${s.days} days)` }),
    el('p', { class: 'decide-hint', text: hint }),
    list.length
      ? el('ul', { class: 'checks-places' }, ...list.map(row))
      : el('p', { class: 'checks-text', text: 'No agent printed a secret file or the environment in this window.' }),
  ];
}

/**
 * Recipe precision (report.recipePrecision, lib/recipePrecision.js): per recipe its gate proposals, how many were
 * accepted out of the decided ones, and whether it is damped. Text only. Shown only once a recipe has a proposal or an
 * owner's choice; the choice itself is `ravenseat checks recipe <id> show|damp|auto`.
 */
function checksPrecisionSection(precision) {
  const list = precision?.recipes ?? [];
  if (!list.length) return [];
  const row = (r) => {
    const rate = r.rate == null ? 'none decided yet' : `${r.accepted} accepted (${r.rate}%)`;
    const state = r.damped ? (r.by === 'owner' ? 'damped by you' : 'damped') : r.by === 'owner' ? 'shown by you' : 'shown';
    const pending = r.pending ? `, ${r.pending} waiting` : '';
    return el(
      'li',
      {},
      el('span', { class: 'checks-where', text: `${r.title}${r.db ? ' (database)' : ''}: ` }),
      el('span', { text: `${r.proposals} proposals, ${rate}${pending}, ${state}.` }),
      el('span', { class: 'checks-source', text: ` ${r.id}` }),
    );
  };
  const rule = precision.on
    ? `A recipe below ${precision.floor}% accepted after ${precision.min} decided proposals (${precision.minDb} for a database recipe) is damped: listed here, not offered on the card.`
    : 'Damping is off (learning.recipeDamping): every recipe is offered whatever its numbers.';
  return [
    el('h3', { class: 'decide-group-title', text: 'Recipe precision' }),
    el('p', { class: 'decide-hint', text: `Gate proposals from the finding log per recipe. ${rule} ravenseat checks recipe <id> show|damp|auto changes one.` }),
    el('ul', { class: 'checks-places checks-precision' }, ...list.map(row)),
  ];
}

/** One repeated failure (report.inspection.entries, lib/inspection.js boardData). */
function checksInspectionCard(e) {
  const status = INSPECTION_STATUS[e.status] ?? e.status;
  const label = e.proposal && ['proposed', 'approved', 'built'].includes(e.status) ? `${status}: ${e.proposal}` : status;
  const where = (e.sources ?? []).map((x) => (x === 'ci' ? 'CI' : 'gates')).join(', ');
  return el(
    'li',
    { class: 'checks-card' },
    el(
      'div',
      { class: 'checks-card-head' },
      el('h4', { class: 'checks-card-title', text: e.name }),
      el('span', { class: 'badge', text: label }),
    ),
    e.excerpt ? el('p', { class: 'checks-text' }, el('code', { text: e.excerpt })) : null,
    el('p', {
      class: 'checks-source',
      text:
        `${checksPlural(e.count, 'red run')}, ${checksPlural(e.incidents, 'incident')} (${where}), ` +
        `last ${String(e.lastSeen ?? '?').slice(0, 10)}${e.snoozedUntil ? `, snoozed until ${String(e.snoozedUntil).slice(0, 10)}` : ''}.`,
    }),
    e.unregistered
      ? el('p', { class: 'checks-source' }, 'Not in the guard registry yet: ', el('code', { text: `ravenseat guards add --from-task ${e.proposal} --kind ...` }))
      : null,
  );
}

/** The Repeated failures section: the inspection queue's entries from the last scan (ravenseat inspection, the pulse). */
function checksInspectionSection(insp) {
  if (!insp) return [];
  const title = el('h3', { class: 'decide-group-title', text: 'Repeated failures' });
  if (insp.mode === 'off')
    return [title, el('p', { class: 'checks-text', text: 'The inspection queue is off (inspection.mode). Settings turns it on.' })];
  const list = (insp.entries ?? []).filter((e) => e.status !== 'watching');
  return [
    title,
    el('p', {
      class: 'decide-hint',
      text:
        `A failure that goes red the same way ${insp.minRepeats} or more times (separate tasks or commits) within ` +
        `${insp.windowDays} days becomes one proposal: add a guard, or nothing. You decide.`,
    }),
    list.length
      ? el('ul', { class: 'checks-grid' }, ...list.map(checksInspectionCard))
      : el('p', { class: 'checks-text', text: 'Nothing has gone red the same way more than once.' }),
  ];
}

// ---- CHK-UI: the status strip, the sub-tabs and their panels ----

/**
 * The sub-tabs, in a fixed order so their places never move. The key is also the address's sub field
 * (#view=checks&sub=guards, board/route.js ROUTE_CHECKS_SUBS). Secret reads only shows when the report has them.
 */
const CHECKS_SUBS = [
  { key: 'suggestions', label: 'Suggestions' },
  { key: 'inplace', label: 'In place' },
  { key: 'guards', label: 'Guards and failures' },
  { key: 'secrets', label: 'Secret reads' },
];
/**
 * The status of a group, worst first (rank). The word always carries the meaning; the pill reuses the level tones
 * (danger, caution, warn) plus ok and neutral, all token pairs (board.css .checks-pill-*).
 */
const CHECKS_STATUS = {
  broken: { word: 'Broken', rank: 0, pill: 'high' },
  needs: { word: 'Needs you', rank: 1, pill: 'high' },
  warning: { word: 'Warning', rank: 2, pill: 'medium' },
  due: { word: 'Due', rank: 3, pill: 'low' },
  ok: { word: 'OK', rank: 4, pill: 'ok' },
  off: { word: 'Off', rank: 5, pill: 'off' },
};
const checksStatusPill = (status) => el('span', { class: `checks-pill checks-pill-${CHECKS_STATUS[status].pill}`, text: CHECKS_STATUS[status].word });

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
 * Help text on a trigger: the title for the mouse and the same text in a visually hidden span tied with
 * aria-describedby, so the keyboard and a screen reader get it too. One helper, so moving to the shared tooltip engine
 * (TIP-1) is a change here only. Returns the trigger and the span to append.
 */
function checksHelp(node, id, text) {
  node.title = text;
  node.setAttribute('aria-describedby', id);
  return [node, el('span', { id, class: 'hidden-for-eye', text })];
}

/** A copy button for a command (accessible name "Copy <command>"); a refused clipboard says how to copy by hand. */
function checksCopy(command) {
  return el('button', {
    type: 'button',
    class: 'link-button',
    text: `Copy ${command}`,
    'aria-label': `Copy ${command}`,
    'data-focus': `checks:copy:${command}`,
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(command);
        message(`Copied: ${command}`);
      } catch {
        message(`Could not copy automatically: type ${command} yourself.`, true);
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
  const open = r.suggestions.filter((s) => s.state === 'open' && s.applies !== false);
  const n = Object.fromEntries(CHECKS_LEVELS.map((l) => [l, open.filter((s) => s.priority === l).length]));
  const errors = r.catalogErrors ?? [];
  const top = open.find((s) => s.priority === 'high') ?? open.find((s) => s.priority === 'medium') ?? null;
  rows.push({
    key: 'suggestions',
    count: open.length,
    status: errors.length ? 'broken' : n.high ? 'needs' : n.medium ? 'warning' : 'ok',
    state:
      `${errors.length ? `${checksPlural(errors.length, 'suggestion file')} with a mistake. ` : ''}` +
      `${n.high} high, ${n.medium} medium, ${n.low} low open.${top ? ` Top: ${top.title}` : ''}`,
    age: checksAge(r.scannedAt),
    next: top ? { text: 'Show suggestion', go: () => checksGoTo(top.key) } : null,
  });
  // In place: a gate that is configured but cannot run is Broken (finding #16); known-bug gates waiting are Due.
  const kinds = r.found?.kinds ?? [];
  const ci = r.found?.ci ?? [];
  const broken = kinds.flatMap((k) => (k.places ?? []).filter((p) => p.notRunnable).map((p) => ({ k, p })));
  const waiting = r.knownBugs?.proposed ?? 0;
  rows.push({
    key: 'inplace',
    count: kinds.length + ci.length,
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
  // Guards and failures: a registry error is Broken, a repeated failure due for a proposal needs you, a proposed one
  // waits for your yes in Decisions.
  const g = r.guards;
  const insp = r.inspection;
  const entries = (insp?.entries ?? []).filter((e) => e.status !== 'watching');
  const due = entries.filter((e) => e.status === 'due');
  const proposed = entries.filter((e) => e.status === 'proposed');
  const guardList = g?.guards ?? [];
  const off = !g && (!insp || insp.mode === 'off');
  const seen = entries.map((e) => e.lastSeen).filter(Boolean).sort().pop();
  rows.push({
    key: 'guards',
    count: guardList.length + entries.length,
    status: g?.error ? 'broken' : due.length ? 'needs' : proposed.length ? 'due' : off ? 'off' : 'ok',
    state: g?.error
      ? 'The guard registry has a mistake.'
      : due.length
        ? `${checksPlural(due.length, 'repeated failure')} due for a proposal: ${due[0].name}.`
        : proposed.length
          ? `${proposed.length} proposed, waiting for your yes.`
          : off
            ? 'The inspection queue is off.'
            : `${checksPlural(guardList.length, 'guard')}, ${checksPlural(entries.length, 'repeated failure')}.`,
    age: seen ? checksAge(seen) : '-',
    next: proposed.length && !g?.error && !due.length ? { text: 'Open Decisions', go: () => openDecisions() } : null,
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

const checksSubLabel = (key) => CHECKS_SUBS.find((x) => x.key === key)?.label ?? key;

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

/** The status strip: one row per group, worst first; the Group cell chooses that sub-tab and moves focus to it. */
function checksStrip(rows) {
  return el(
    'div',
    { class: 'checks-table-wrap' },
    el(
      'table',
      { class: 'checks-table checks-strip' },
      el('caption', { class: 'hidden-for-eye', text: 'Status per group' }),
      el('thead', null, el('tr', null, ...['Status', 'Group', 'State', 'Age', 'Next step'].map((h) => el('th', { scope: 'col', text: h })))),
      el(
        'tbody',
        null,
        ...rows.map((row) =>
          el(
            'tr',
            { 'data-group': row.key, 'data-status': row.status },
            el('td', null, checksStatusPill(row.status)),
            el(
              'th',
              { scope: 'row' },
              el('button', {
                type: 'button',
                class: 'link-button',
                text: checksSubLabel(row.key),
                'data-focus': `checks:strip:${row.key}`,
                onclick: () => chooseChecksSub(row.key, true),
              }),
            ),
            el('td', { text: row.state }),
            el('td', { class: 'checks-nowrap', text: row.age }),
            el('td', null, checksNext(row)),
          ),
        ),
      ),
    ),
  );
}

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
      const mark = row.status === 'broken' || row.status === 'needs';
      return el(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: `checks-tab-${x.key}`,
          class: `toggles-button${mark ? ' has-marker' : ''}`,
          'aria-selected': x.key === sub ? 'true' : 'false',
          'aria-controls': `checks-panel-${x.key}`,
          tabindex: x.key === sub ? '0' : '-1',
          'data-focus': `checks:tab:${x.key}`,
          onclick: () => chooseChecksSub(x.key, true),
        },
        tabLabel(`${x.label} (${row.count})`),
        mark ? el('span', { class: 'hidden-for-eye', text: `, ${CHECKS_STATUS[row.status].word.toLowerCase()}` }) : null,
      );
    }),
  );
}

/** The Suggestions panel: the groups (cards until CHK-UI-B), then "More ideas" and "Set aside" folds. */
function checksSuggestionsPanel(r) {
  const open = r.suggestions.filter((s) => s.state !== 'dismissed');
  const aside = r.suggestions.filter((s) => s.state === 'dismissed');
  // A low idea with no signal in the project (quiet, lib/checksCatalog.js CONTEXT) is folded under "More ideas", so the
  // list starts with what the scan found. A card in the queue or planned stays up. Nothing is removed or lowered.
  const quiet = open.filter((s) => s.quiet === true && s.state === 'open');
  const shown = open.filter((s) => !quiet.includes(s));
  const out = [
    el('p', {
      class: 'decide-hint',
      text: 'Optional, the most important first in each group. Nothing is built before you approve it; the "?" at the top explains each button.',
    }),
    shown.length
      ? el('div', { class: 'checks-groups' }, ...checksGroups(shown, r.categories))
      : el('p', {
          class: 'checks-text',
          text: quiet.length ? `Nothing needs you. ${checksPlural(quiet.length, 'general idea')} under More ideas.` : 'No suggestions right now.',
        }),
  ];
  if (quiet.length) {
    const more = el(
      'details',
      { class: 'checks-details checks-more' },
      // A native details and summary: a keyboard and a screen reader get the button and its open or closed state as
      // is. The hint describes the fold also while it is closed (a description may point at hidden text).
      el('summary', { text: `More ideas (${quiet.length})`, 'aria-describedby': 'checks-more-hint' }),
      el('p', { id: 'checks-more-hint', class: 'decide-hint', text: 'Low ideas that fit most projects with this setup. The scan found no gap behind them, so they wait here. They come up by themselves once something is found.' }),
      el('ul', { class: 'checks-grid' }, ...quiet.map((s) => checksSuggestionCard(s, r.categories))),
    );
    // Closed by default; a fold the owner opened stays open across redraws.
    more.open = t.checks.moreOpen;
    more.addEventListener('toggle', () => {
      t.checks.moreOpen = more.open;
    });
    out.push(more);
  }
  if (aside.length) {
    const box = el(
      'details',
      { class: 'checks-details' },
      el('summary', { text: `Set aside (${aside.length})` }),
      el(
        'ul',
        { class: 'checks-aside' },
        ...aside.map((s) =>
          el(
            'li',
            { 'data-focus-row': `checks:row:${s.key}` },
            `${s.title}${s.priority === 'high' ? ' (high)' : ''} `,
            // Its condition no longer holds: brought back, it shows again once it applies.
            s.applies === false
              ? el('span', { class: 'checks-source', text: '(does not apply now) ', title: 'Brought back, it shows among the suggestions again once it applies to the project.' })
              : null,
            el('button', {
              type: 'button',
              class: 'link-button',
              text: 'Bring back',
              'data-focus': `checks:back:${s.key}`,
              onclick: () => checksWrite({ action: 'restore', key: s.key }, 'Brought back'),
            }),
          ),
        ),
      ),
    );
    box.open = t.checks.asideOpen;
    box.addEventListener('toggle', () => {
      t.checks.asideOpen = box.open;
    });
    out.push(box);
  }
  return out;
}

/** The In place panel: CI configs and the checks found, then the known-bug gates line. */
function checksInPlacePanel(r) {
  const kinds = r.found?.kinds ?? [];
  const ci = r.found?.ci ?? [];
  const out = [
    kinds.length || ci.length
      ? el('ul', { class: 'checks-grid' }, ...ci.map(checksCiCard), ...kinds.map(checksFoundCard))
      : el('p', { class: 'checks-text', text: 'No checks and no CI found yet. That is a normal place to start.' }),
  ];
  const known = r.knownBugs ?? {};
  if (known.open || known.done)
    out.push(el('p', { class: 'checks-source', text: `Gates from known bugs: ${known.proposed} waiting for your yes, ${known.open - known.proposed} approved, ${known.done} done.` }));
  return out;
}

/** The panel of one sub-tab. */
function checksPanelContent(r, sub) {
  if (sub === 'inplace') return checksInPlacePanel(r);
  if (sub === 'guards') return [...checksInspectionSection(r.inspection), ...checksGuardsSection(r.guards), ...checksPrecisionSection(r.recipePrecision)];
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

/** The header: the title, the room's "?", "Read again" and the stamp "Read N min ago" with the caveat as its help. */
function checksHeader(r) {
  const stamp = r ? el('span', { class: 'checks-stamp', tabindex: '0', text: `Read ${checksAge(r.scannedAt)}` }) : null;
  return el(
    'div',
    { class: 'checks-head' },
    el('h2', { class: 'decide-heading', text: 'Checks' }),
    roomHelp('checks', 'Checks'),
    el('button', {
      type: 'button',
      class: 'button button-outline',
      text: t.checks.fetching ? 'Reading …' : 'Read again',
      disabled: t.checks.fetching,
      'data-focus': 'checks:read',
      onclick: () => getChecks(true),
    }),
    stamp ? checksHelp(stamp, 'checks-stamp-help', 'Read from your files. Ravenseat did not run any of it, so this shows what is set up, not that it works.') : null,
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
  wrap.append(checksStrip(rows), checksTabs(rows, sub));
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
    panel.append(...checksPanelContent(r, x.key));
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
