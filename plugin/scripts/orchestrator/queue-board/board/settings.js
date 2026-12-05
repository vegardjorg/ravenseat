// =============================================================
// settings.js: the settings (the gear) in six tabs (B8): Queue and context, Checks, Guards, Agents, Project
// and Board. Each tab holds some of the settings registry's sixteen categories (registryCategory: basic rows first, the
// Advanced ones folded under them, the full-only ones behind one line in lite, where each is saved) and the own
// sections whose real switch belongs to those categories; the mode line and the banner for the weakened guards sit
// above the tabs. "Logo and mascot" is the last thing in the last tab. A change that weakens a guard opens the warning
// dialog in api.js (confirmWeaken) first. openSettingsAt(id) opens Settings on one control, in its tab.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- Settings (the gear) ----
/** True while the side panel shows Settings, also in its loading state (t.setting is null when it shows anything else). */
function settingsShown() {
  return !panel.hidden && t.setting != null;
}
/**
 * The gear toggles (QA-1a): a click while Settings is shown closes the panel exactly as its X does (closePanel), and a
 * click while the panel is closed, or shows a card or the help, opens Settings. Before, a second click redrew Settings
 * in its loading state and fetched it again, so the gear looked dead.
 */
function toggleSettings() {
  if (settingsShown()) closePanel();
  else openSettings();
}
/** aria-expanded on the gear says whether Settings is shown. showPanel and closePanel (panel.js) call it. */
function drawGearExpanded() {
  document.getElementById('settings')?.setAttribute('aria-expanded', String(settingsShown()));
}
async function openSettings() {
  t.selected = null;
  t.setting = { loading: true };
  showPanel(); // also sets the gear's aria-expanded, now that t.setting is set
  drawSettings();
  panel.querySelector('.button-icon')?.focus();
  await getSettings();
}
/**
 * Opens Settings on one control (an element id, such as 'checks-panel'): its tab is chosen first, a fold it sits in is
 * opened, and the control gets focus. Every way in to one setting goes through here or focusSetting.
 */
async function openSettingsAt(id) {
  await openSettings();
  focusSetting(id);
}
async function getSettings() {
  let answer;
  try {
    answer = await api('/api/settings');
  } catch (e) {
    answer = { error: e.message };
  }
  if (t.setting === null) return; // closed meanwhile
  t.setting = answer;
  drawSettings();
}

function drawSettings() {
  const d = t.setting;
  const scroll = panel.scrollTop;
  const header = el(
    'div',
    { class: 'panel-header' },
    el('div', null, el('h2', { id: 'panel-title', text: 'Settings' })),
    el(
      'button',
      { type: 'button', class: 'button-icon', 'aria-label': 'Close', onclick: closePanel },
      icon('close'),
    ),
  );
  if (!d || d.loading || d.error) {
    // While loading (or on an error): the parts that need no server, and "Logo and mascot" still last.
    panel.replaceChildren(
      header,
      helpSection(),
      el('p', {
        class: 'empty',
        text: d?.error ? `Could not read the settings: ${d.error}` : 'Fetching the settings …',
      }),
      themeSection(),
      mascotSection(),
    );
    return;
  }
  const now = settingsTab();
  const parts = settingsParts(d);
  const onlyChanged = changedOnly() && !!d.registry?.categories;
  panel.replaceChildren(
    header,
    // Help, the mode and the weakened guards are seen from every tab.
    helpSection(),
    registryHead(d),
    // SU-1 item 1: "Show only what I changed" puts the changed rows of every tab in one list instead of the tabs.
    onlyChanged ? changedList(d) : settingsTabs(now),
    // Every tab panel is drawn, the ones not chosen hidden: a link to a setting in another tab finds its control.
    ...(onlyChanged
      ? []
      : SETTINGS_TABS.map((x) =>
          el(
            'div',
            { id: `settings-panel-${x.id}`, role: 'tabpanel', 'aria-labelledby': `settings-tab-${x.id}`, hidden: x.id !== now },
            x.parts.map((p) => parts.draw(p)),
          ),
        )),
    // The last row in every tab: "Show demo board" (board/demo.js).
    demoSettingsSection(),
  );
  panel.scrollTop = scroll;
}

/** The one switch for advice about the project (`ravenseat guidance`, lib/guidance.js). It never stops a guard. */
function guidanceSection(d) {
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const box = el('input', {
    id: 'guidance-quiet',
    type: 'checkbox',
    role: 'switch',
    class: 'switch',
    checked: d.guidance === 'quiet',
    'aria-describedby': 'guidance-help',
  });
  box.addEventListener('change', async () => {
    error.hidden = true;
    const wanted = box.checked;
    box.disabled = true;
    try {
      const answer = await writeWithGuard('/api/guidance', { mode: wanted ? 'quiet' : 'guided' });
      if (!answer) {
        box.checked = !wanted; // cancelled
        return;
      }
      messageWithInfo(wanted ? 'Advice off' : 'Advice on', answer);
      await getSettings();
      $('guidance-quiet')?.focus();
    } catch (e) {
      box.checked = !wanted;
      error.textContent = e.message;
      error.hidden = false;
    } finally {
      box.disabled = false;
    }
  });
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-guidance' },
    el('h3', { id: 'setting-guidance', class: 'setting-title', text: 'Guidance' }),
    el('label', { for: 'guidance-quiet' }, box, ' I run my own setup'),
    el('p', {
      id: 'guidance-help',
      class: 'setting-explanation',
      text: 'Stops advice about CI, gates and lockfiles, the light review, intake triage and gate proposals. The secret check, merge guard, base gate and the limits on agents stay on. If no check is set up, nothing reminds you.',
    }),
    error,
  );
}

/**
 * Tidy (Settings > Project, roadmap 1b): the doctor's count of merged, clean worktrees and merged branches that
 * `ravenseat tidy --execute` would remove, and the command to copy. The board never deletes anything itself: deleting
 * cannot be undone, so it stays a command you run and confirm. null for an older server without the field.
 */
function tidySection(x) {
  if (!x) return null;
  let text;
  if (x.off) text = 'The count is off (tidy.doctor). The command lists merged worktrees and branches left behind.';
  else if (x.error) text = `Could not count them: ${x.error}.`;
  else if (!x.worktrees && !x.branches) text = 'Nothing to tidy: no merged, clean worktrees or merged branches are left behind.';
  else
    text =
      `${x.worktrees} merged, clean worktree(s) (${x.size}) and ${x.branches} merged branch(es) with no worktree can be ` +
      'removed. The command lists them first; add --execute to remove them after a yes.';
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-tidy', 'data-part': 'tidy' },
    el('h3', { id: 'setting-tidy', class: 'setting-title', text: 'Tidy' }),
    el('p', { class: 'setting-explanation' }, text, ' ', cliChip(x.command)),
    x.at ? el('p', { class: 'setting-meta', text: `Counted ${age(x.at)} ago, also by ravenseat doctor.` }) : null,
  );
}

/** The opt-out for the Checks tab (`ravenseat checks on|off`). It is not a guard: gates and guards run as before. */
function checksSwitchSection(d) {
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const box = el('input', {
    id: 'checks-panel',
    type: 'checkbox',
    role: 'switch',
    class: 'switch',
    checked: !!d.checksPanel,
    'aria-describedby': 'checks-panel-help',
  });
  box.addEventListener('change', async () => {
    error.hidden = true;
    const wanted = box.checked;
    box.disabled = true;
    try {
      await writeWithGuard('/api/checks', { action: wanted ? 'on' : 'off' });
      message(wanted ? 'Checks tab on' : 'Checks tab off');
      await update(true);
      await getSettings();
      $('checks-panel')?.focus();
    } catch (e) {
      box.checked = !wanted;
      error.textContent = e.message;
      error.hidden = false;
    } finally {
      box.disabled = false;
    }
  });
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-checks' },
    el('h3', { id: 'setting-checks', class: 'setting-title', text: 'Checks' }),
    el('label', { for: 'checks-panel' }, box, ' Show the Checks tab'),
    el('p', {
      id: 'checks-panel-help',
      class: 'setting-explanation',
      text: 'What your project has for checking its code, and suggestions for what to add. Off changes no gates or guards. Guidance in the Board tab stops other advice.',
    }),
    error,
  );
}

/**
 * The Blocked column (board.blockedColumn, off by default): `ravenseat board-setting blocked on|off`, the same command
 * Claude Code runs. The server moves the stuck tasks there, so the board redraws from the next state.
 */
function blockedColumnSection() {
  if (!t.data?.boardSwitches) return null;
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const box = el('input', {
    id: 'board-blocked-column',
    type: 'checkbox',
    role: 'switch',
    class: 'switch',
    checked: boardSwitch('blockedColumn'),
    'aria-describedby': 'board-blocked-column-help',
  });
  box.addEventListener('change', async () => {
    error.hidden = true;
    const wanted = box.checked;
    box.disabled = true;
    try {
      const answer = await writeWithGuard('/api/action', { type: 'board-switch', name: 'blockedColumn', on: wanted });
      if (!answer) {
        box.checked = !wanted; // cancelled
        return;
      }
      message(wanted ? 'The Blocked column is shown.' : 'The Blocked column is hidden.');
      await update(true);
      if (t.setting) drawSettings();
      $('board-blocked-column')?.focus();
    } catch (e) {
      box.checked = !wanted;
      error.textContent = e.message;
      error.hidden = false;
    } finally {
      box.disabled = false;
    }
  });
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-blocked-column' },
    el('h3', { id: 'setting-blocked-column', class: 'setting-title', text: 'Columns' }),
    el('div', { class: 'helper-head' }, box, el('label', { for: 'board-blocked-column', text: 'Blocked as its own column' })),
    el('p', {
      id: 'board-blocked-column-help',
      class: 'setting-explanation',
      text:
        'Tasks with an open blocker that needs action (a merge conflict, red gates, a silent agent, an owner question and the like) ' +
        'get a column right after In queue, the ones holding back the most first. Tasks that only wait on another task or are on ' +
        'hold stay in In queue. Saved for everyone.',
    }),
    error,
  );
}

// ---- The settings tabs (B8, UX review 2.10: one long page of 29 sections became six tabs) ----
/**
 * The tabs and what each one holds, in order. A part is a registry category ('cat:<id>', lib/settingsRegistry.js
 * CATEGORIES, all sixteen used once) or an own section (OWN_PARTS). An own section goes next to the settings it is the
 * real control for, and their registry rows are then left out, so each setting is in one place with its real control.
 * Auto-accept sits in "Queue and context" (it decides what the queue approves by itself), which keeps Agents and the
 * queue tab near two screens each. "Queue and context" is for the queue and the agents' context (B13, the compaction
 * window, lands there). "Logo and mascot" is the last part of the last tab: the very bottom of Settings (owner
 * decision). The id 'helpers' is the old Helper agents tab, so a viewer who had it open lands on Agents.
 */
const SETTINGS_TABS = [
  { id: 'queue', text: 'Queue and context', parts: ['cat:limits', 'cat:load', 'autoAccept', 'cat:history', 'undo'] },
  { id: 'checks', text: 'Checks', parts: ['cat:gates', 'cat:tests', 'checks', 'cat:learning'] },
  { id: 'guards', text: 'Guards', parts: ['cat:files', 'cat:guards', 'cat:push', 'cat:scope', 'cat:private'] },
  { id: 'helpers', text: 'Agents', parts: ['helpers', 'cat:review', 'helperAdd'] },
  { id: 'project', text: 'Project', parts: ['cat:project', 'tidy', 'cat:plans', 'modules', 'setup', 'rules'] },
  { id: 'board', text: 'Board', parts: ['theme', 'guidance', 'blocked', 'cat:board', 'cloud', 'cat:cloud', 'mascot'] },
];

/**
 * The own sections: draw gives the section (or null when the server sends nothing for it), covers says which registry
 * keys it is the real control for (their rows are then not drawn in the category), and at gives the id of the control
 * a link to that key focuses.
 */
const OWN_PARTS = {
  undo: { draw: () => undoSection() },
  checks: { covers: (k) => k === 'checksPanel.mode', at: () => 'checks-panel', draw: (d) => checksSwitchSection(d) },
  helpers: { covers: (k) => k === 'helpers', at: () => 'setting-helpers', draw: (d) => helpersSection(d) },
  autoAccept: {
    covers: (k) => k.startsWith('proposals.autoAccept.'),
    at: (k) =>
      ({ 'proposals.autoAccept.maxEstimateMin': 'aa-max-estimate', 'proposals.autoAccept.maxValue': 'aa-max-value' })[k] ??
      'aa-enabled',
    draw: (d) => autoAcceptSection(d.autoAccept, d),
  },
  helperAdd: { draw: () => helperAddForm() },
  // A module with its own registry row (features.<name>, with a real switch) is not listed again.
  modules: { draw: (d) => modulesSection((name) => !!registryRow(d, `features.${name}`)) },
  tidy: { draw: (d) => tidySection(d.tidy) },
  setup: {
    draw: (d) =>
      el(
        'section',
        { class: 'setting', 'aria-labelledby': 'setting-setup' },
        el('h3', { id: 'setting-setup', class: 'setting-title', text: 'Setup (read only)' }),
        el('dl', { class: 'facts' }, setupFacts(d.setup)),
      ),
  },
  rules: {
    draw: (d) =>
      el(
        'section',
        { class: 'setting', 'aria-labelledby': 'setting-rules' },
        el('h3', { id: 'setting-rules', class: 'setting-title', text: 'Rules from the skill' }),
        list2(d.setup.rules),
        el('p', { class: 'setting-source', text: `Source: ${d.setup.rulesSource}` }),
      ),
  },
  theme: { draw: () => themeSection() },
  guidance: { covers: (k) => k === 'guidance', at: () => 'guidance-quiet', draw: (d) => guidanceSection(d) },
  blocked: { covers: (k) => k === 'board.blockedColumn', at: () => 'board-blocked-column', draw: () => blockedColumnSection() },
  cloud: {
    covers: (k) => k === 'board.showCloud' || k === 'features.cloud' || k.startsWith('cloud.'),
    at: (k) => {
      if (k === 'board.showCloud') return 'board-show-cloud';
      const own = k.startsWith('cloud.') ? `cloud-setting-${k.slice(6)}` : null;
      return own && document.getElementById(own) ? own : 'cloud-module';
    },
    draw: () => boardSection(),
    // The rows of the Cloud category that have no switch here (the hidden paths) go inside this section, so Cloud is
    // one section with one heading.
    merge: 'cloud',
  },
  mascot: { covers: (k) => k === 'board.mascot', at: () => 'figure-switch', draw: () => mascotSection() },
};

/**
 * Every part drawn once, the own sections first, so a category knows which of its rows have their real control in an
 * own section that is there now. An older server without the board switches has no Columns or Cloud section; those
 * rows then stay in their category and say where they are changed, as before.
 */
function settingsParts(d) {
  const own = {};
  for (const [name, p] of Object.entries(OWN_PARTS)) own[name] = p.draw(d);
  const covered = (key) => Object.entries(OWN_PARTS).some(([name, p]) => own[name] && p.covers?.(key));
  const v = d.registry;
  const labels = v?.labels ?? {};
  return {
    draw(part) {
      if (!part.startsWith('cat:')) return own[part];
      const id = part.slice(4);
      // An older server without the registry: the limits as before, under one heading, in the first tab.
      if (!v?.categories)
        return id === 'limits'
          ? el(
              'section',
              { class: 'setting', 'aria-labelledby': 'setting-queue' },
              el('h3', { id: 'setting-queue', class: 'setting-title', text: 'The queue' }),
              d.field.map((f) => settingField(f, d)),
            )
          : null;
      const c = v.categories.find((x) => x.id === id);
      const drawn = c ? registryCategory(c, d, labels, covered) : null;
      // A category whose own section is drawn and takes its other rows (merge): the rows go under that section's
      // heading, which then carries the category, and the category draws nothing of its own.
      const host = Object.entries(OWN_PARTS).find(([name, p]) => p.merge === id && own[name])?.[0];
      if (!drawn || !host) return drawn;
      own[host].setAttribute('data-category', id);
      own[host].append(...[...drawn.children].filter((x) => x.tagName !== 'H3'));
      return null;
    },
  };
}

/** The chosen tab (remembered in this browser; an old value such as general, or one that is no tab, gives the first). */
function settingsTab() {
  const v = store.getItem('queue-board-settings-tab');
  return SETTINGS_TABS.some((x) => x.id === v) ? v : SETTINGS_TABS[0].id;
}
/**
 * Chooses a tab in place (no redraw, so the controls keep their state): the tab is selected and the only tab stop, its
 * panel shows and the others hide, and the panel starts at the top again. Remembered in this browser.
 */
function chooseSettingsTab(id, focus = false) {
  store.setItem('queue-board-settings-tab', id);
  for (const x of SETTINGS_TABS) {
    const b = document.getElementById(`settings-tab-${x.id}`);
    const p = document.getElementById(`settings-panel-${x.id}`);
    if (b) {
      b.setAttribute('aria-selected', x.id === id ? 'true' : 'false');
      b.tabIndex = x.id === id ? 0 : -1;
    }
    if (p) p.hidden = x.id !== id;
  }
  panel.scrollTop = 0;
  if (focus) $(`settings-tab-${id}`)?.focus();
}

/** The control in the own section that covers a registry key (OWN_PARTS at), or null when no section covers it. */
function ownTarget(key) {
  for (const p of Object.values(OWN_PARTS)) if (p.covers?.(key) && p.at) return p.at(key);
  return null;
}

/** The id to focus for a registry key: its own row, or the real control in the own section that covers it. */
function settingTarget(key) {
  if (document.getElementById(`setting-row-${cssId(key)}`)) return `setting-row-${cssId(key)}`;
  for (const p of Object.values(OWN_PARTS)) if (p.covers?.(key) && p.at) return p.at(key);
  return `setting-row-${cssId(key)}`;
}

/**
 * Focuses one setting (an element id: a control, or a registry row whose first control is taken): its tab is chosen
 * first, every fold around it is opened, and it scrolls into view. Returns false when it is not in Settings.
 */
function focusSetting(id) {
  let target = document.getElementById(id);
  // "Show only what I changed" hides the unchanged rows: a link to one of them turns the filter off and draws the tabs.
  if ((!target || !panel.contains(target)) && changedOnly() && t.setting?.registry) {
    store.setItem(CHANGED_ONLY, '0');
    drawSettings();
    target = document.getElementById(id);
  }
  if (!target || !panel.contains(target)) return false;
  const pane = target.closest('[role="tabpanel"]');
  if (pane?.hidden) chooseSettingsTab(pane.id.replace('settings-panel-', ''));
  for (let fold = target.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
  let control = target.matches('input,select,textarea,button')
    ? target
    : target.querySelector('input:not([disabled]),select:not([disabled]),textarea,button');
  if (!control) {
    // A read-only row or a heading takes focus itself, without becoming a tab stop.
    control = target;
    control.tabIndex = -1;
  }
  control.scrollIntoView?.({ block: 'center' });
  control.focus();
  return true;
}

/** A link to a setting by its registry key (the weakened banner, "Has effect only when"): no hash change, just focus. */
function settingLink(key, text) {
  return el('a', {
    href: `#${settingTarget(key)}`,
    text,
    onclick: (e) => {
      e.preventDefault();
      focusSetting(settingTarget(key));
    },
  });
}
/** Real tabs (role tab, aria-selected, roving tabindex); the arrow keys, Home and End move and select. */
function settingsTabs(now) {
  return el(
    'div',
    {
      class: 'toggles settings-tabs',
      role: 'tablist',
      'aria-label': 'Settings',
      onkeydown: (e) => {
        const i = SETTINGS_TABS.findIndex((x) => `settings-tab-${x.id}` === document.activeElement?.id);
        if (i < 0) return;
        const j = window.QueueA11y.tabMeasure(SETTINGS_TABS.length, i, e.key);
        if (j == null) return;
        e.preventDefault();
        chooseSettingsTab(SETTINGS_TABS[j].id, true);
      },
    },
    SETTINGS_TABS.map((x) =>
      el('button', {
        type: 'button',
        id: `settings-tab-${x.id}`,
        class: 'toggles-button',
        role: 'tab',
        'aria-selected': x.id === now ? 'true' : 'false',
        'aria-controls': `settings-panel-${x.id}`,
        tabindex: x.id === now ? '0' : '-1',
        text: x.text,
        onclick: () => chooseSettingsTab(x.id, true),
      }),
    ),
  );
}

/**
 * The "Helper agents" section of the Agents tab: one row per helper with what it does, when it runs, an on/off switch (a real checkbox
 * with role switch and a label) and what it has cost (runs, minutes, tokens, USD, share of the task cost, findings).
 * The switch goes through /api/helper -> `ravenseat helpers on|off <agent>`; the board never writes the files itself.
 */
function helpersSection(d) {
  const rows = Array.isArray(d.helpers) ? d.helpers : [];
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-helpers' },
    el('h3', { id: 'setting-helpers', class: 'setting-title', text: 'Helper agents' }),
    el('p', {
      class: 'setting-explanation',
      text:
        'Optional reviewers on top of the fixed ones for the class (D: reviewer, D+: reviewer and reviewer-security). ' +
        'One runs for a task when it is on and one of its conditions hits. The conditions are in queue.config.json ' +
        '(helpers), or for a custom helper set with ravenseat helpers when; the switch here is saved in the queue. ' +
        'A custom helper (an agent file of the project) can only be switched on after Claude has reviewed it and you have ' +
        'approved it for the file as it is now; a later change to the file turns it off.',
    }),
    rows.length
      ? rows.map((h) => helperRow(h))
      : el('p', { class: 'empty', text: 'No helper agents in the setup (helpers in queue.config.json).' }),
  );
}

/** The review state of a custom helper as a badge: the words carry the meaning, the color only repeats it. */
const REVIEW_TONE = { approved: 'ok', 'needs-review': 'warn', changed: 'bad', missing: 'bad', unverified: 'warn' };
const SCAN_TEXT = { red: 'Scan: red', yellow: 'Scan: yellow', green: 'Scan: green' };
const SCAN_TONE = { red: 'bad', yellow: 'warn', green: 'ok' };

/** "2026-10-30 22:59" in the viewer's own time (stored in UTC). */
function localTime(iso) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const x = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
}

function helperRow(h) {
  const id = `helper-${h.name}`;
  const custom = h.source === 'custom';
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  // A custom helper can only be switched on when it is approved for its file as it is now. The board can never
  // approve: that is Claude's review and the owner's yes (ravenseat helpers approve), so the switch is off and disabled
  // until then, with the reason next to it.
  const locked = custom && h.canEnable === false;
  const described = [`${id}-text`, `${id}-when`, `${id}-measure`];
  if (custom) described.splice(1, 0, `${id}-review`);
  const box = el('input', {
    id,
    type: 'checkbox',
    role: 'switch',
    class: 'switch',
    checked: h.enabled,
    disabled: locked,
    'aria-describedby': described.join(' '),
  });
  box.addEventListener('change', () => saveHelper(h, box, error));
  const fixed = h.fixedIn?.length
    ? ` Also a fixed reviewer for class ${h.fixedIn.join(', ')} (reviewers), so the switch does not stop it there.`
    : '';
  return el(
    'div',
    { class: `setting-field helper-row${locked ? ' helper-locked' : ''}`, 'data-helper': h.name },
    el(
      'div',
      { class: 'helper-head' },
      box,
      el(
        'label',
        { for: id },
        el('span', { class: 'helper-title', text: h.title }),
        ' ',
        el('code', { text: h.name }),
      ),
      el('span', { class: 'helper-state', 'aria-hidden': 'true', text: h.enabled ? 'On' : 'Off' }),
    ),
    custom ? helperBadges(h) : null,
    el('p', { id: `${id}-text`, class: 'setting-explanation', text: h.text }),
    custom ? helperReview(h, `${id}-review`, locked) : null,
    el('p', { id: `${id}-when`, class: 'setting-meta', text: h.when + fixed }),
    helperMeasure(h, `${id}-measure`),
    error,
  );
}

/** The badges of a custom helper: custom, the scan level and the review state. */
function helperBadges(h) {
  const scan = h.scan?.level ? SCAN_TEXT[h.scan.level] ?? `Scan: ${h.scan.level}` : 'Not scanned';
  return el(
    'div',
    { class: 'helper-badges' },
    el('span', { class: 'badge helper-source', text: 'custom' }),
    el('span', {
      class: `badge helper-scan tone-${h.scan?.level ? SCAN_TONE[h.scan.level] ?? 'warn' : 'warn'}`,
      'data-scan': h.scan?.level ?? 'none',
      text: h.scan && h.scan.current === false ? `${scan} (older file)` : scan,
    }),
    el('span', {
      class: `badge helper-review tone-${REVIEW_TONE[h.review] ?? 'warn'}`,
      'data-review': h.review ?? 'unverified',
      text: h.reviewText ?? 'Not verified',
    }),
  );
}

/** Who approved it and when, or why the switch is locked and how to get it reviewed. */
function helperReview(h, id, locked) {
  const approved = h.approvedBy
    ? `Approved by ${h.approvedBy}${h.approvedAt ? ` on ${localTime(h.approvedAt)}` : ''}${h.review === 'changed' ? ', for an earlier version of the file' : ''}.`
    : 'Not approved yet.';
  const how = locked
    ? h.review === 'missing'
      ? ` The agent file ${h.path ?? ''} is missing, so it cannot be switched on.`
      : ` The switch unlocks after a review: ask Claude to "review the helper agent ${h.name}" (it scans and reads the file, reports to you and asks before approving). Approving is never done from the board.`
    : '';
  return el('p', { id, class: 'setting-meta helper-review-text', text: `${approved}${how} File: ${h.path ?? '(no path)'}.` });
}

/**
 * "Add helper": paste the path of an agent file (.md). The server runs `ravenseat helpers add`, which copies the file to
 * .claude/agents/, hashes and scans it and leaves the helper off and locked until it is reviewed and approved.
 */
function helperAddForm() {
  const error = el('p', { id: 'helper-add-error', class: 'setting-error', role: 'alert', hidden: true });
  const file = el('input', {
    id: 'helper-add-path',
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'C:\\agents\\my-check.md',
    'aria-describedby': 'helper-add-help',
  });
  const name = el('input', {
    id: 'helper-add-name',
    type: 'text',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-describedby': 'helper-add-help',
  });
  const add = el('button', { type: 'button', id: 'helper-add', class: 'button button-muted', text: 'Add helper' });
  add.addEventListener('click', () => addHelper(file, name, add, error));
  for (const input of [file, name])
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add.click();
      }
    });
  return el(
    'section',
    { class: 'setting helper-add-form', 'aria-labelledby': 'setting-helper-add' },
    el('h3', { id: 'setting-helper-add', class: 'setting-title', text: 'Add a custom helper' }),
    el('p', {
      id: 'helper-add-help',
      class: 'setting-explanation',
      text:
        'Paste the path of an agent file (.md) on this machine. It is copied to .claude/agents/, hashed and scanned, ' +
        'and stays off until Claude has reviewed it and you have approved it. Nothing in the file is run.',
    }),
    el(
      'div',
      { class: 'setting-field' },
      el('label', { for: 'helper-add-path', text: 'Path to the agent file' }),
      el('div', { class: 'setting-control' }, file),
      el('label', { for: 'helper-add-name', text: 'Name (optional, otherwise the name in the file)' }),
      el('div', { class: 'setting-control' }, name, add),
      error,
    ),
  );
}

async function addHelper(file, name, button, errorEl) {
  errorEl.hidden = true;
  button.disabled = true;
  try {
    const answer = await writeWithGuard('/api/helper-add', { path: file.value.trim(), name: name.value.trim() });
    if (!answer) return;
    messageWithInfo('Helper added (off until reviewed and approved)', answer);
    await getSettings();
    $('helper-add-path')?.focus();
  } catch (e) {
    errorEl.textContent = e.message;
    errorEl.hidden = false;
    button.disabled = false;
    file.focus();
  }
}

/** The measurement: "No runs yet", or the numbers as a small list of facts. */
function helperMeasure(h, id) {
  const s = h.stats;
  // The intake triage answers with verdicts (counted from the tasks), also before its cost is measured at set done.
  const v = s?.verdicts;
  const verdicts = v
    ? facts('Verdicts', `ready ${v.ready}, done ${v.done}, stale ${v.stale}, adjust ${v.adjust} (${v.saved} track run(s) stopped)`)
    : [];
  if (v?.total && !s.runs) return el('dl', { id, class: 'facts helper-measure' }, verdicts);
  if (!s || !s.runs) return el('p', { id, class: 'setting-meta helper-empty', text: 'No runs yet' });
  const tok = (n) => (n == null ? '?' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
  const rows = [
    ...facts('Runs', `${s.runs} on ${s.tasks} task(s)`),
    ...facts('Minutes', s.minutes ? `${s.minutes.median} median, ${s.minutes.sum} total` : 'not measured'),
    ...facts('Tokens', s.tokens ? `${tok(s.tokens.median)} median, ${tok(s.tokens.sum)} total` : 'not measured'),
    ...facts('Cost', s.usd ? `${usd(s.usd.median)} median, ${usd(s.usd.sum)} total` : 'not measured'),
    ...facts('Share of the task cost', s.sharePct != null ? `${s.sharePct} %` : 'not measured'),
    ...(v
      ? verdicts
      : facts(
          'Findings',
          s.findings.reviewed
            ? `H=${s.findings.H} M=${s.findings.M} L=${s.findings.L} (${s.findings.perRun} per run)`
            : 'no FINDINGS lines measured',
        )),
  ];
  return el('dl', { id, class: 'facts helper-measure' }, rows);
}

async function saveHelper(h, box, errorEl) {
  errorEl.hidden = true;
  const wanted = box.checked;
  box.disabled = true;
  try {
    const answer = await writeWithGuard('/api/helper', { name: h.name, enabled: wanted });
    if (!answer) {
      box.checked = !wanted; // cancelled
      return;
    }
    messageWithInfo(`${h.title}: ${wanted ? 'on' : 'off'}`, answer);
    await getSettings();
    $(`helper-${h.name}`)?.focus();
  } catch (e) {
    // Not saved: the switch goes back, and the message from queue.mjs is shown by the row.
    box.checked = !wanted;
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  } finally {
    box.disabled = false;
  }
}

// ---- The settings registry by category (lib/settingsView.js settingsView, sent as d.registry) ----

/** One row of the registry view by key, or null (an older server sends no registry). */
function registryRow(d, key) {
  for (const c of d?.registry?.categories ?? []) for (const r of c.rows) if (r.key === key) return r;
  return null;
}

/**
 * Rows that have their own section in the gear (with its own switch and wording): the category shows the value and
 * where to change it, so there are never two switches for one setting.
 */
const OWN_SECTION = {
  guidance: 'Guidance',
  'checksPanel.mode': 'Checks',
  'board.blockedColumn': 'Columns',
  'board.mascot': 'Logo and mascot',
  'board.showCloud': 'Cloud',
  'features.cloud': 'Cloud',
  helpers: 'Helper agents',
};
function ownSection(key) {
  if (OWN_SECTION[key]) return OWN_SECTION[key];
  if (key.startsWith('proposals.autoAccept.')) return 'Auto-accept proposals';
  if (key.startsWith('cloud.')) return 'Cloud';
  return null;
}

/** Remembered per viewer (store: try/catch around localStorage): is a category's Advanced part or full-only line open? */
const openKey = (what, id) => `queue-board-settings-${what}-${id}`;
const isOpen = (what, id) => store.getItem(openKey(what, id)) === '1';
const rememberOpen = (what, id, open) => store.setItem(openKey(what, id), open ? '1' : '0');

/**
 * Above the tabs: the mode line and the banner for the weakened guards (null for an older server without the
 * registry). The categories themselves are drawn per tab (settingsParts).
 */
function registryHead(d) {
  const v = d.registry;
  if (!v?.categories) return null;
  const lite = v.mode === 'lite';
  return el(
    'div',
    { class: 'settings-registry' },
    el('p', {
      class: 'setting-meta settings-mode',
      text: lite
        ? 'Mode: lite. Settings that only matter in full mode are folded away (ravenseat mode full turns them on).'
        : 'Mode: full.',
    }),
    v.weakened.length ? weakenedBanner(v.weakened) : null,
    changedToggle(v),
  );
}

/**
 * SU-1 item 1 (US9, "what did I change, and how do I undo it?"): one switch, "Show only what I changed (N)", the board's
 * `ravenseat settings --changed`. On, the tabs give way to one list of the rows that differ from their default, each
 * with its Reset. Remembered in this browser. Friction: none; it only filters what is drawn and is off by default, so
 * the panel opens as before. N counts every row whose value differs from its default (lib/settingsView.js changed).
 */
const CHANGED_ONLY = 'queue-board-settings-changed-only';
const changedOnly = () => store.getItem(CHANGED_ONLY) === '1';
function changedToggle(v) {
  const n = v.categories.flatMap((c) => c.rows).filter((r) => r.changed).length;
  const box = el('input', { id: 'settings-changed-only', type: 'checkbox', role: 'switch', class: 'switch', checked: changedOnly() });
  box.addEventListener('change', () => {
    store.setItem(CHANGED_ONLY, box.checked ? '1' : '0');
    drawSettings();
    $('settings-changed-only')?.focus();
  });
  return el(
    'div',
    { class: 'settings-changed-toggle' },
    box,
    el('label', { for: 'settings-changed-only', text: `Show only what I changed (${n})` }),
  );
}

/** The changed rows of every category, in the order of the tabs, unfolded; a line when nothing differs. */
function changedList(d) {
  const v = d.registry;
  const labels = v.labels ?? {};
  const ids = SETTINGS_TABS.flatMap((x) => x.parts.filter((p) => p.startsWith('cat:')).map((p) => p.slice(4)));
  const sections = ids
    .map((id) => v.categories.find((c) => c.id === id))
    .filter((c) => c?.rows.some((r) => r.changed))
    .map((c) =>
      el(
        'section',
        { class: 'setting settings-category', 'aria-labelledby': `setting-cat-${c.id}`, 'data-category': c.id },
        el('h3', { id: `setting-cat-${c.id}`, class: 'setting-title', text: c.title }),
        c.rows.filter((r) => r.changed).map((r) => registryField(r, d, labels)),
      ),
    );
  return el(
    'div',
    { id: 'settings-changed-list' },
    sections.length ? sections : el('p', { class: 'empty', text: 'Nothing differs from the default.' }),
  );
}

/**
 * The line a changed row gets instead of "now · default": what the default is, and a Reset button when the board can
 * set the row (resetText from lib/settingsView.js). reset(text, button) sends it through the row's own path, so a
 * reset that would weaken a guard opens the same warning dialog as any other change.
 */
function changedLine(r, reset) {
  return el(
    'p',
    { class: 'setting-meta registry-changed-line' },
    `Changed from the default (${r.standardText}).`,
    reset && r.resetText != null
      ? el('button', {
          type: 'button',
          class: 'button button-muted registry-reset',
          text: 'Reset',
          'aria-label': `Reset ${r.title.toLowerCase()} to the default, ${r.standardText}`,
          onclick: (e) => resetAndFocus(r, reset, e.currentTarget),
        })
      : null,
  );
}

/**
 * Fix round 1: a Reset in "Show only what I changed" removes its own row once the default is written, so the focus
 * would fall to the page. It goes to the Reset that took the row's place (or the one before it), and to the switch
 * when the list is empty. Elsewhere, or when the row is still there (cancelled, failed), the sender's focus stands.
 */
async function resetAndFocus(r, reset, button) {
  const list = button.closest('#settings-changed-list');
  const at = list ? [...list.querySelectorAll('.registry-reset')].indexOf(button) : -1;
  await reset(r.resetText, button);
  if (at < 0) return;
  const now = $('settings-changed-list');
  if (!now || now.querySelector(`[data-key="${CSS.escape(r.key)}"]`)) return;
  const resets = [...now.querySelectorAll('.registry-reset')];
  (resets[at] ?? resets[at - 1] ?? $('settings-changed-only'))?.focus();
}

/**
 * The banner: the guards that are weaker than the default now, by name, each a link that switches to the setting's
 * tab and focuses its control.
 */
function weakenedBanner(list) {
  return el(
    'div',
    { id: 'settings-weakened', class: 'settings-weakened', role: 'note', 'aria-labelledby': 'settings-weakened-title' },
    el('p', {
      id: 'settings-weakened-title',
      class: 'settings-weakened-title',
      text: `${list.length === 1 ? 'One guard is' : `${list.length} guards are`} weaker than the default`,
    }),
    el(
      'ul',
      null,
      list.map((w) =>
        el('li', null, settingLink(w.key, w.title), ` (${w.key} ${w.valueText})`),
      ),
    ),
  );
}

const cssId = (key) => String(key).replace(/[^A-Za-z0-9_-]/g, '-');

/**
 * One category. covered(key) is true for a row whose real control is in an own section drawn now (Guidance, Checks,
 * Columns, Cloud, Auto-accept, Helper agents, Logo and mascot): that row is left out, so a setting is never in two
 * places, and a category with no rows left is not drawn (Cloud: all of it is in the Cloud section).
 */
function registryCategory(all, d, labels, covered = () => false) {
  const c = { ...all, rows: all.rows.filter((r) => !covered(r.key)) };
  if (!c.rows.length) return null;
  const id = `setting-cat-${c.id}`;
  const title = el('h3', { id, class: 'setting-title', text: c.title });
  // A category with nothing for lite: one closed line.
  if (c.fullOnlyCategory)
    return el(
      'section',
      { class: 'setting settings-category', 'aria-labelledby': id, 'data-category': c.id },
      foldable(
        'fullonly',
        c.id,
        `${c.title}: ${labels.fullOnly ?? 'Full mode only'}`,
        c.rows.map((r) => registryField(r, d, labels)),
        title,
      ),
    );
  const shown = c.rows.filter((r) => !r.hidden);
  const basic = shown.filter((r) => r.level === 'basic');
  const advanced = shown.filter((r) => r.level !== 'basic');
  const hidden = c.rows.filter((r) => r.hidden);
  const why = [...new Set(hidden.map((r) => r.fullWhy).filter(Boolean))];
  return el(
    'section',
    { class: 'setting settings-category', 'aria-labelledby': id, 'data-category': c.id },
    title,
    // One line for what the group's rows share (the registry's category note), before the rows.
    c.note ? el('p', { class: 'setting-meta settings-category-note', text: c.note }) : null,
    basic.map((r) => registryField(r, d, labels)),
    advanced.length
      ? foldable('advanced', c.id, `${labels.advanced ?? 'Advanced'} (${advanced.length})`, advanced.map((r) => registryField(r, d, labels)))
      : null,
    hidden.length
      ? foldable(
          'fullonly',
          c.id,
          `${hidden.length} more apply only in full mode${why.length ? ` (${why.join('; ')})` : ''}. Show them`,
          hidden.map((r) => registryField(r, d, labels)),
        )
      : null,
  );
}

/** A native details/summary (keyboard and screen reader for free), closed unless this viewer opened it before. */
function foldable(what, id, summary, content, before = null) {
  const box = el(
    'details',
    { class: `settings-fold settings-${what}`, 'data-fold': what },
    el('summary', { text: summary }),
    before,
    content,
  );
  box.open = isOpen(what, id);
  box.addEventListener('toggle', () => rememberOpen(what, id, box.open));
  return box;
}

/** The marks after the title: Advanced, Full mode only (with why), Weakened. Words carry the meaning, color repeats it. */
function registryBadges(r, labels) {
  const marks = [
    r.level !== 'basic' ? el('span', { class: 'badge', text: labels.advanced ?? 'Advanced' }) : null,
    r.fullOnly ? el('span', { class: 'badge', title: r.fullWhy ?? '', text: labels.fullOnly ?? 'Full mode only' }) : null,
    r.weakened ? el('span', { class: 'badge tone-bad', text: 'Weakened' }) : null,
    // M3: the row needs another one that is off now, so it does nothing (lib/settingsView.js requiresOf). The tooltip
    // and the screen reader name say why; the row and its control stay.
    r.inactive
      ? el('span', { class: 'badge registry-inactive-badge', title: r.inactiveWhy ?? '', 'aria-label': `No effect now: ${r.inactiveWhy ?? ''}`, text: 'No effect now' })
      : null,
  ].filter(Boolean);
  return marks.length ? el('span', { class: 'helper-badges settings-badges' }, marks) : null;
}

/**
 * M3: "Has effect only when <title> (<key>) is on." for a row with requires, each parent linked to its row (a click
 * opens the fold it sits in); null for a row without. Shown whether the parent is on or off, so the tie is never hidden.
 */
function requiresLine(r) {
  if (!r.requires?.length) return null;
  const parts = r.requires.flatMap((q, i) => [
    i ? ' and ' : null,
    // The parent may sit in a closed fold or in another tab: the link switches to it and focuses its control.
    settingLink(q.key, q.title),
    ` (${q.key}) is ${q.want}`,
  ]);
  return el(
    'p',
    { class: 'setting-meta registry-requires', title: r.inactiveWhy ?? 'The setting it needs is on now, so this one has its effect.' },
    'Has effect only when ',
    parts,
    '.',
  );
}

/**
 * M1: "Protects against: <protects>" right under the explanation, for a row whose registry entry says what it guards
 * against (every row that can weaken a guard, and the guards that cannot); null for an advice row. Before, the text was
 * only in the weakening dialog.
 */
function protectsLine(r) {
  if (!r.protects) return null;
  return el('p', { class: 'setting-meta registry-protects', text: `Protects against: ${r.protects}` });
}

function registryField(r, d, labels) {
  const rowId = `setting-row-${cssId(r.key)}`;
  // A limit: the field with the guard rules (settingField, /api/limit), with the marks and the storage place.
  if (r.key.startsWith('limits.')) {
    const f = (d.field ?? []).find((x) => `limits.${x.name}` === r.key);
    if (f) return settingField(f, d, { rowId, badges: registryBadges(r, labels), storeText: r.storeText, row: r });
  }
  const id = `reg-${cssId(r.key)}`;
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const where = ownSection(r.key);
  const send = settingSender(r, id, error);
  const settable = !where && r.edit === 'set' && !r.hidden;
  // SU-1 item 1: an unchanged row says its default once; a changed row says what it is now, and its own line below
  // names the default with Reset.
  const meta = [
    r.changed ? `now: ${r.valueText}` : `default: ${r.standardText}`,
    r.storeText,
    r.fullOnly && r.fullWhy ? `full mode only: ${r.fullWhy}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  let control;
  // Fix round 1: the section's name is a link to its real control. In "Show only what I changed" that section is not
  // drawn, so focusSetting turns the list off and draws the tabs first.
  if (where && ownTarget(r.key))
    control = el(
      'p',
      { class: 'setting-meta' },
      'Changed in ',
      el('a', {
        href: `#${ownTarget(r.key)}`,
        text: where,
        onclick: (e) => {
          e.preventDefault();
          focusSetting(ownTarget(r.key));
        },
      }),
      '.',
    );
  else if (where) control = el('p', { class: 'setting-meta', text: `Changed in ${where}.` });
  else if (settable) control = registryControl(r, id, send);
  else
    control = el('p', {
      class: 'setting-meta',
      text:
        r.edit === 'read'
          ? 'Read only.'
          : r.hidden
            ? 'Applies in full mode.'
            : r.store === 'config'
              ? 'Edit queue.config.json to change.'
              : 'Edit with the queue command.',
    });
  // A switch sits before its label (as the other switches in the gear); a list or a text field goes under the text.
  const isSwitch = control.tagName === 'INPUT';
  const hasInput = isSwitch || !!control.querySelector('select,input');
  return el(
    'div',
    // registry-inactive dims the row (the surface and the text color, not opacity, so it keeps its contrast) while a
    // setting it needs is off (M3); it is never hidden, and its control still works.
    { id: rowId, class: `setting-field registry-field${r.inactive ? ' registry-inactive' : ''}`, 'data-key': r.key },
    el(
      'div',
      { class: 'registry-head' },
      isSwitch ? control : null,
      hasInput ? el('label', { for: id, text: r.title }) : el('span', { class: 'registry-title', text: r.title }),
      registryBadges(r, labels),
    ),
    el('p', { id: `${id}-help`, class: 'setting-explanation', text: r.explanation }),
    protectsLine(r),
    requiresLine(r),
    isSwitch ? null : control,
    r.changed ? changedLine(r, settable ? (text, button) => send(text, button, () => {}) : null) : null,
    el('p', { class: 'setting-meta', text: meta }),
    error,
  );
}

/**
 * The control of a row with edit "set" and no own section: a switch for on/off, a choice list, or a text field with Save.
 * All go to /api/setting (= `ravenseat settings set`). A weaker option does not change anything by itself: the control is
 * put back at once and the warning dialog opens; only a completed slide sends the change with confirm: 'weaken'.
 */
function registryControl(r, id, send) {
  const described = { 'aria-describedby': `${id}-help` };
  if (r.type === 'onoff') {
    const box = el('input', { id, type: 'checkbox', role: 'switch', class: 'switch', checked: r.value === true, ...described });
    box.addEventListener('change', () => {
      const value = box.checked ? 'on' : 'off';
      send(value, box, () => (box.checked = r.value === true));
    });
    return box;
  }
  if (r.type === 'choice' && r.options) {
    const now = r.valueText;
    const select = el(
      'select',
      { id, ...described },
      // SU-1 item 8: the words show; the value sent is the option itself, as before.
      r.options.map((o, i) => el('option', { value: o, selected: o === now, text: r.optionLabels?.[i] ?? o })),
    );
    select.addEventListener('change', () => send(select.value, select, () => (select.value = now)));
    return el('div', { class: 'setting-control' }, select);
  }
  const input = el('input', {
    id,
    type: 'text',
    value: r.value == null ? '' : String(r.value),
    inputmode: r.type === 'integer' || r.type === 'number' ? 'numeric' : null,
    autocomplete: 'off',
    ...described,
  });
  const save = el('button', {
    type: 'button',
    class: 'button button-muted',
    text: 'Save',
    'aria-label': `Save ${r.title.toLowerCase()}`,
    onclick: () => send(input.value.trim(), save, () => {}),
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save.click();
    }
  });
  return el('div', { class: 'setting-control' }, input, save);
}

/**
 * Sends one value of a registry row to /api/setting (= `ravenseat settings set`): send(value, control, back). A value in
 * the row's confirmFor puts the control back and opens the warning dialog first; only its completed slide sends the
 * change with confirm: 'weaken'. The row's control and its Reset (SU-1 item 1) both go through here.
 */
function settingSender(r, id, error) {
  return async (value, control, back) => {
    error.hidden = true;
    let confirm = null;
    if (r.confirmFor?.includes(value)) {
      back();
      if (!(await confirmWeaken(r, value))) return;
      confirm = 'weaken';
    }
    control.disabled = true;
    try {
      const answer = await writeWithWeaken('/api/setting', { key: r.key, value, ...(confirm ? { confirm } : {}) }, r);
      if (!answer) {
        back();
        return;
      }
      messageWithInfo(`${r.title}: ${value}`, answer);
      await getSettings();
      $(id)?.focus();
    } catch (e) {
      back();
      error.textContent = e.message;
      error.hidden = false;
    } finally {
      control.disabled = false;
    }
  };
}

function settingField(f, d, o = {}) {
  const id = `g-${f.name}`;
  const error = el('p', { class: 'setting-error', role: 'alert', hidden: true });
  const control =
    f.type === 'onoff'
      ? el(
          'select',
          { id, 'aria-describedby': `${id}-help` },
          ['on', 'off'].map((v) =>
            el('option', {
              value: v,
              selected: f.val === v,
              // SU-1 item 8: the registry row's words (Night run), else On and Off.
              text: o.row?.optionLabels?.[o.row.options?.indexOf(v)] ?? (v === 'on' ? 'On' : 'Off'),
            }),
          ),
        )
      : el('input', {
          id,
          type: 'text',
          value: f.val,
          inputmode: f.type === 'integer' ? 'numeric' : null,
          autocomplete: 'off',
          'aria-describedby': `${id}-help`,
        });
  const save = el('button', {
    type: 'button',
    class: 'button button-muted',
    text: 'Save',
    'aria-label': `Save ${f.title.toLowerCase()}`,
    onclick: () => saveLimit(f, control.value, error),
  });
  control.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      save.click();
    }
  });
  // SU-1 item 1: a limit drawn from its registry row (o.row) says its default once while unchanged; changed, it says
  // what it is now and gets the changed line with Reset, which saves through the limit's own path (/api/limit).
  const changed = o.row?.changed === true;
  const meta = [
    !o.row || changed ? `now: ${f.val}` : null,
    !changed ? `default: ${f.standard}` : null,
    // SAVER_MODE: the recommended ceiling that keeps the weekly quota from running out early.
    f.saverMode ? `recommended: at most ${f.saverMode}` : null,
    f.name === 'dailyBudget' ? `used today: ${usd(d.usageToday)}` : null,
    f.name === 'nightRun' && d.night?.stop ? 'night pause now' : null,
    o.storeText ?? null,
  ]
    .filter(Boolean)
    .join(' · ');
  return el(
    'div',
    { id: o.rowId ?? null, class: `setting-field${o.rowId ? ' registry-field' : ''}`, 'data-key': o.rowId ? `limits.${f.name}` : null },
    o.badges
      ? el('div', { class: 'registry-head' }, el('label', { for: id, text: f.title }), o.badges)
      : el('label', { for: id, text: f.title }),
    el('p', { id: `${id}-help`, class: 'setting-explanation', text: f.explanation }),
    el('div', { class: 'setting-control' }, control, save),
    changed ? changedLine(o.row, (text) => saveLimit(f, text, error)) : null,
    el('p', { class: 'setting-meta', text: meta }),
    error,
  );
}

/**
 * "Auto-accept proposals": the switch and the rules (classes, max estimate, max value), saved together with
 * /api/proposals (= `ravenseat proposals auto ...`), and the log with an Undo button per row (/api/proposals-undo =
 * `ravenseat proposals undo <id>`). The hard rules (never D or D+, owner questions, legal, protected paths) are not settings.
 */
function autoAcceptSection(a, d) {
  if (!a?.rules) return null;
  const r = a.rules;
  const error = el('p', { id: 'aa-error', class: 'setting-error', role: 'alert', hidden: true });
  const enabled = el('input', {
    id: 'aa-enabled',
    type: 'checkbox',
    role: 'switch',
    class: 'switch',
    checked: r.enabled,
    'aria-describedby': 'aa-help',
  });
  // Switching auto-accept on weakens a guard (its registry row): the switch stays off, the warning dialog opens, and
  // only a completed slide saves the rules with it on.
  const row = registryRow(d, 'proposals.autoAccept.enabled');
  enabled.addEventListener('change', async () => {
    if (!enabled.checked || !row?.confirmFor?.includes('on')) return;
    enabled.checked = false;
    if (!(await confirmWeaken(row, 'on'))) return;
    enabled.checked = true;
    saveAutoAccept({ enabled, classes, maxEstimate, maxValue }, error, 'weaken');
  });
  const classes = (a.allowedClasses ?? ['K', 'U']).map((k) =>
    el('input', { id: `aa-class-${k}`, type: 'checkbox', value: k, checked: r.classes.includes(k) }),
  );
  const number = (id, v) =>
    el('input', {
      id,
      type: 'text',
      inputmode: 'numeric',
      autocomplete: 'off',
      value: v == null ? '' : String(v),
      placeholder: 'no cap',
      'aria-describedby': 'aa-help',
    });
  const maxEstimate = number('aa-max-estimate', r.maxEstimateMin);
  const maxValue = number('aa-max-value', r.maxValue);
  const save = el('button', {
    type: 'button',
    id: 'aa-save',
    class: 'button button-muted',
    text: 'Save',
    'aria-label': 'Save the auto-accept rules',
    onclick: () => saveAutoAccept({ enabled, classes, maxEstimate, maxValue }, error),
  });
  const log = Array.isArray(a.log) ? a.log : [];
  return el(
    'section',
    { class: 'setting auto-accept', 'aria-labelledby': 'setting-auto-accept' },
    el('h3', { id: 'setting-auto-accept', class: 'setting-title', text: 'Auto-accept proposals' }),
    el('p', {
      id: 'aa-help',
      class: 'setting-explanation',
      text:
        'Proposals from agents that fit these rules are approved by the queue itself (when added, and at the ' +
        'orchestrator pulse) and logged below, where you can undo them. Empty max = no cap. Never D or D+, never a ' +
        'task waiting on you, with a legal or owner label, a plan entry with open legal points, or protected paths, ' +
        'whatever is set here.',
    }),
    el(
      'div',
      { class: 'setting-field' },
      el(
        'div',
        { class: 'helper-head' },
        enabled,
        el('label', { for: 'aa-enabled', text: 'Auto-accept proposals' }),
      ),
      el(
        'fieldset',
        { class: 'aa-classes' },
        el('legend', { text: 'Classes' }),
        classes.map((box) => el('label', { for: box.id }, box, ` ${box.value}`)),
      ),
      el('label', { for: 'aa-max-estimate', text: 'Max estimate (minutes)' }),
      el('div', { class: 'setting-control' }, maxEstimate),
      el('label', { for: 'aa-max-value', text: 'Max value (1-10)' }),
      el('div', { class: 'setting-control' }, maxValue, save),
      el('p', {
        class: 'setting-meta',
        text: `now: ${r.enabled ? 'on' : 'off'} · classes ${r.classes.join(', ') || 'none'} · default: off, K, 60 min`,
      }),
      error,
    ),
    el('h4', { class: 'aa-log-title', text: 'Auto-accepted' }),
    log.length
      ? el(
          'ul',
          { class: 'aa-log', 'aria-label': 'Auto-accepted proposals' },
          log.map((x) =>
            el(
              'li',
              { class: 'aa-row', 'data-id': x.id },
              el('span', {
                class: 'aa-row-text',
                text:
                  `${x.id}${x.title ? ` ${x.title}` : ''}: ${x.reason} (${age(x.at)} ago)` +
                  (x.undone ? ', undone' : ''),
              }),
              x.canUndo
                ? el('button', {
                    type: 'button',
                    class: 'button button-outline button-small',
                    text: 'Undo',
                    'aria-label': `Undo the auto-accept of ${x.id}`,
                    onclick: () => undoAutoAccept(x.id, error),
                  })
                : null,
            ),
          ),
        )
      : el('p', { class: 'empty', text: 'Nothing has been auto-accepted.' }),
  );
}

async function saveAutoAccept(c, errorEl, confirm) {
  errorEl.hidden = true;
  // Empty = no cap (null); anything else goes as a number, and queue.mjs validates it.
  const num = (s) => {
    const v = String(s ?? '').trim();
    return v === '' ? null : Number(v);
  };
  try {
    const answer = await writeWithWeaken(
      '/api/proposals',
      {
        enabled: c.enabled.checked,
        classes: c.classes.filter((b) => b.checked).map((b) => b.value),
        maxEstimateMin: num(c.maxEstimate.value),
        maxValue: num(c.maxValue.value),
        ...(confirm ? { confirm } : {}),
      },
      registryRow(t.setting, 'proposals.autoAccept.enabled'),
    );
    if (!answer) {
      if (!confirm) c.enabled.checked = registryRow(t.setting, 'proposals.autoAccept.enabled')?.value === true;
      return;
    }
    messageWithInfo('Auto-accept: saved', answer);
    await getSettings();
    $('aa-save')?.focus();
  } catch (e) {
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  }
}

async function undoAutoAccept(id, errorEl) {
  errorEl.hidden = true;
  try {
    const answer = await writeWithGuard('/api/proposals-undo', { id });
    if (!answer) return;
    messageWithInfo(`${id}: back to proposed`, answer);
    await getSettings();
    update(true);
    $('aa-enabled')?.focus();
  } catch (e) {
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  }
}

async function saveLimit(f, val, errorEl) {
  errorEl.hidden = true;
  try {
    const answer = await writeWithGuard('/api/limit', { name: f.name, val: String(val).trim() });
    if (!answer) return; // aborted
    messageWithInfo(`${f.title}: saved`, answer);
    await getSettings();
    update(true);
  } catch (e) {
    // The message from queue.mjs (or the guard rules) is shown by the field.
    errorEl.textContent = e.message;
    errorEl.hidden = false;
  }
}

function setupFacts(o) {
  const orch = o.orchestrator ?? {};
  const orchestrator = orch.updated
    ? `${orch.session ?? '?'}: ${orch.active ? 'active' : (orch.reason ?? 'not active')}, last pulse ${age(orch.updated)} ago` +
      (orch.event ? ` (${orch.event})` : '')
    : 'no marker (no orchestrator has reported in)';
  const model = o.models?.length
    ? o.models.map((m) => `${m.model} (${m.count})`).join(', ')
    : 'not logged yet';
  // Plugin install: the hooks are in the plugin's hooks/hooks.json and the skills in its skills/ folder.
  // Vendored install: they are in the project's .claude/settings.json and .claude/skills/<name>/SKILL.md.
  const plugin = o.install?.mode === 'plugin';
  const from = plugin ? ' (from the plugin)' : '';
  const hooks = !o.hooks
    ? plugin
      ? "could not read the plugin's hooks/hooks.json"
      : 'could not find .claude/settings.json'
    : o.hooks.all
      ? `yes, all the queue system hooks are in place${from}`
      : el('strong', { class: 'fare', text: `missing: ${o.hooks.missing.join(', ')}` });
  const skills = !o.skills
    ? 'unknown'
    : o.skills.all
      ? `yes, all (${o.skills.exists.join(', ')})${from}`
      : el('strong', { class: 'fare', text: `missing: ${o.skills.missing.join(', ')}` });
  const install = plugin
    ? `plugin${o.install.name ? ` ${o.install.name}` : ''}${o.install.version ? ` ${o.install.version}` : ''}`
    : 'vendored (scripts and skills copied into the project)';
  const rows = [
    ...facts('Installed as', o.install ? install : null),
    ...facts('Base branch', o.baseBranch ?? 'main'),
  ];
  // The migrations are shown only when the project has turned them on (migrations.folder in queue.config.json).
  const m = o.migrations;
  if (m) {
    const highest = m.highest ? `${m.highest.number} (${m.highest.file})` : 'none';
    rows.push(
      ...facts(
        'Migrations',
        m.error
          ? `could not read ${m.folder} (${m.error})`
          : `next available block ${m.next ?? '?'}; highest in ${m.folder}: ${highest}`,
      ),
    );
  }
  rows.push(
    ...facts('Orchestrator', orchestrator),
    ...facts('Model in the last tracks', model),
    ...facts('Queue system hooks', hooks),
    ...facts('Queue system skills', skills),
  );
  return rows;
}
