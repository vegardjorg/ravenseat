// =============================================================
// settings.js: the settings (the gear) in four tabs by goal (B8, SU-2, UXD-5): Run & Cost, Quality & Safety, Git & Push,
// Board & Interface, and under them one closed "Diagnostics & config file" fold with every read-only or file-only row
// (UXD-5). Help is the "?" in the panel header, not a row in every tab. A search box above the tabs finds a setting by its words and the plain words
// users type (SU-2, settingsSearch); each row shows its title, control and one short line, the rest behind its "?"
// (SU-2, helpToggle; BOARD-SETTINGS-UX-1: the own sections too, and what a row protects against, what off costs and
// what it needs; the marks, the changed line with Reset and the weakening dialog stay). The tidy count fills in after
// the rows (settingsLater, board/lazyParts.js), since it runs git in every worktree. Each tab holds some of the settings registry's seventeen categories (registryCategory: basic rows first, the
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
  settingsQuery = ''; // SU-2: Settings opens on the tabs, never on an old search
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
  // BOARD-SETTINGS-UX-1: the tidy count runs git status in every worktree (seconds when its five-minute cache is cold),
  // so the server sends it pending and the rows are drawn first; the count fills in its own row when it comes. Not
  // awaited: openSettingsAt focuses its control at once, not after the count.
  // BOARD-SETTINGS-SPEED-2: the same for the statistics (today's usage and the model in the last tracks, seconds cold).
  // BOARD-LAZY-LOAD-1: both through the shared helper (board/lazyParts.js), keyed by this answer.
  if (answer?.tidy?.pending || answer?.stats?.pending || answer?.clients?.pending) settingsLater(answer);
}

/** The later parts of a Settings answer, by name: how each is put into the answer and drawn in place. */
const SETTINGS_LATER = {
  tidy: (d, e) => tidyLanded(d, e.error ? { error: e.error, command: d.tidy.command } : (e.data?.tidy ?? null)),
  stats: (d, e) => statsLanded(d, statsOf(d, e)),
  clients: (d, e) => {
    clientsLanded(d, e.error ? { error: e.error } : e.data?.clients); // board/clients.js
    advAgentsLanded(d); // board/advReview.js: which agents can be chosen
  },
};
/**
 * How long the page waits before ask number `n` (from 1) for statistics that are still being updated (ms): 4 s for the
 * first three, then twice as long each time, at most a minute (SETTINGS-POLL-CAP-1: each ask can start a build).
 */
const statsAgainMs = (n) => Math.min(4000 * 2 ** Math.max(0, n - 3), 60_000);
/** Makes the ask the open Settings held back while the tab was hidden; null when none was. */
let settingsHeld = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const held = settingsHeld;
  settingsHeld = null;
  held?.();
});
/**
 * Asks the pending parts of the Settings answer `d` (GET /api/settings?part=tidy|stats|clients, all at once). A Settings
 * closed or reloaded meanwhile is left alone (the key is the answer), so a reload's newer answer always wins.
 * SETTINGS-STATS-WAIT-1: statistics marked updating are asked for again until the new figures are ready.
 * SETTINGS-POLL-CAP-1: with growing waits, and never from a hidden tab: an ask due then is made when the tab is shown.
 */
function settingsLater(d) {
  let again = 0;
  settingsHeld = null; // an older answer's
  const ask = () => {
    if (t.setting === d) return parts.fetch();
  };
  const parts = lazyParts({
    api: (u) => api(u),
    url: (part) => `/api/settings?part=${part}`,
    // Nothing once Settings is closed or reloaded: a repeat ask held back by a running one never draws into the new
    // answer. The hidden check is here for the same reason: it holds for that repeat too.
    order: () => {
      if (t.setting !== d) return [[]];
      if (document.hidden) {
        settingsHeld = ask;
        return [[]];
      }
      return [['tidy', 'stats', 'clients'].filter((n) => d[n]?.pending || d[n]?.updating)];
    },
    key: () => t.setting,
    read: (a) => a,
    follow: false,
    draw: (part, e) => {
      SETTINGS_LATER[part](d, e);
      if (part === 'stats' && d.stats.updating) setTimeout(ask, statsAgainMs((again += 1)));
    },
  });
  return parts.fetch();
}

/**
 * The stats part's entry (board/lazyParts.js) as d.stats: the figures with their updating or stale mark. An ask that
 * fails after figures were shown keeps them with the reason; without figures it is the error alone.
 */
function statsOf(d, e) {
  if (!e.error) return { usageToday: e.data?.usageToday ?? null, models: e.data?.models ?? null, updating: e.updating, stale: e.stale };
  if (!d.stats?.updating) return { error: e.error };
  return { ...d.stats, updating: false, stale: { error: e.error } };
}

/** The visible mark on figures that are not the newest: being updated, or kept after a failed build. '' when current. */
function statsMark(stats) {
  if (stats?.updating) return ' (updating …)';
  return stats?.stale ? ` (not updated: ${stats.stale.error ?? 'unknown error'})` : '';
}

/**
 * Today's usage and the models for the Settings answer `d`: the "used today" text and the Setup section are filled in
 * place (no full redraw, so focus and open folds stay). An error shows in both places. The same figures again draw
 * nothing.
 */
function statsLanded(d, stats) {
  const same = JSON.stringify(d.stats) === JSON.stringify(stats);
  d.stats = stats;
  if (same) return;
  if (!stats.error) {
    d.usageToday = stats.usageToday;
    if (d.setup) d.setup.models = stats.models;
  }
  for (const x of panel.querySelectorAll('[data-part="usage-today"]')) x.textContent = usageTodayText(d);
  const old = panel.querySelector('[data-part="setup"]');
  const now = settingsShape(OWN_PARTS.setup.draw(d));
  if (old && now) old.replaceWith(now);
}

/**
 * The "used today" text of the daily budget row: loading while ?part=stats runs, its error when it failed. No amount for
 * today (the last figures are from another day) is said as that, never as $0.00.
 */
function usageTodayText(d) {
  if (d.stats?.pending) return 'used today: loading …';
  if (d.stats?.error) return `used today: could not read it (${d.stats.error})`;
  if (d.usageToday == null) return d.stats?.updating ? 'used today: updating …' : `used today: not known${statsMark(d.stats)}`;
  return `used today: ${usd(d.usageToday)}${statsMark(d.stats)}`;
}

/**
 * The tidy count for Settings > Git & Push, from GET /api/settings?part=tidy, put into the Settings answer it belongs
 * to and drawn in place of the "Counting" row (no full redraw, so focus and open folds stay). An error shows the
 * row's own error text.
 */
function tidyLanded(d, tidy) {
  if (!tidy) return;
  d.tidy = tidy;
  const now = settingsShape(tidySection(tidy));
  const old = panel.querySelector('[data-part="tidy"]');
  if (old && now) old.replaceWith(now);
}

function drawSettings() {
  const d = t.setting;
  const scroll = panel.scrollTop;
  const header = el(
    'div',
    { class: 'panel-header' },
    el('div', null, el('h2', { id: 'panel-title', text: 'Settings' })),
    settingsHelpButton(),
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
      el('p', {
        class: 'empty',
        text: d?.error ? `Could not read the settings: ${d.error}` : 'Fetching the settings …',
      }),
      themeSection(),
      mascotRow(),
    );
    settingsShape(panel);
    return;
  }
  panel.replaceChildren(
    header,
    // The mode, the weakened guards and the search are seen from every tab; Help is the "?" in the header (UXD-5).
    registryHead(d),
    settingsBody(d),
  );
  settingsShape(panel);
  drawSearchStatus();
  panel.scrollTop = scroll;
}

/**
 * What is under the head: the search hits while the search box has words (SU-2), else the changed rows (SU-1 item 1:
 * "Show only what I changed" puts them in one list instead of the tabs), else the tabs. One element, so a search
 * redraws only this part and the search box keeps its focus and caret.
 */
function settingsBody(d) {
  const registry = !!d.registry?.categories;
  const links = registry ? settingsLinks() : null;
  if (registry && settingsQuery.trim()) return el('div', { id: 'settings-body' }, links, searchResults(d, settingsQuery));
  if (registry && changedOnly()) return el('div', { id: 'settings-body' }, links, changedList(d));
  const now = settingsTab();
  const parts = settingsParts(d);
  return el(
    'div',
    { id: 'settings-body' },
    settingsTabs(now),
    links,
    // Every tab panel is drawn, the ones not chosen hidden: a link to a setting in another tab finds its control.
    SETTINGS_TABS.map((x) =>
      el(
        'div',
        { id: `settings-panel-${x.id}`, role: 'tabpanel', 'aria-labelledby': `settings-tab-${x.id}`, hidden: x.id !== now },
        x.parts.map((p) => parts.draw(p)),
      ),
    ),
    // UXD-5: drawn after every tab, so the read-only and file-only rows the categories set aside are all in it.
    parts.diagnostics(),
  );
}

/**
 * The pages that are not in a tab, Safety options, Plugins and (when there are any) Other projects, in sight under the
 * tabs whichever tab is chosen, and above the search hits and the changed rows (never in a fold: the owner could not find it).
 */
function settingsLinks() {
  return el('div', { class: 'settings-links' }, safetyLink(), typeof pluginsLink === 'function' ? pluginsLink() : null,
    typeof otherProjectsLink === 'function' ? otherProjectsLink() : null);
}

/**
 * UXD-5: the "?" by the panel title opens "How to use the board" (it was a Help row on top of every tab). The id is
 * where "Back to menu" in the help puts focus (B9).
 */
function settingsHelpButton() {
  return el('button', {
    id: 'settings-open-help',
    type: 'button',
    class: 'room-help settings-help',
    text: '?',
    'aria-label': 'How to use the board',
    title: 'How to use the board',
    onclick: () => openHelp({ fromSettings: true }),
  });
}

/** UXD-5: the keyboard shortcut overview (board/keys.js), once, in Board & Interface (it was in the Help row of every tab). */
function keysSection() {
  return el(
    'section',
    { id: 'setting-keys', class: 'setting', 'aria-label': 'Keyboard shortcuts' },
    el('button', {
      type: 'button',
      class: 'button button-outline',
      text: 'Keyboard shortcuts',
      'aria-keyshortcuts': 'Shift+?',
      onclick: () => {
        closePanel();
        window.QueueKeys?.open();
      },
    }),
  );
}

/**
 * UXD-5: "Logo and mascot" in one row: the logo or mascot switch and how often the mascot talks, side by side; the
 * "hide the picture" field (board/top.js hideMascotField) stays under it. The speech choice is locked as before when
 * the server turned the mascot off or the picture is hidden.
 */
function mascotRow() {
  const m = window.QueueMascotView;
  if (!m) return el('div', { hidden: true });
  const locked = m.locked() || m.isHidden();
  // Why the speech choice is locked, visible beside it and tied to it (aria-describedby), as the old mascot section did.
  const why = m.locked()
    ? 'Turned off for this board (board.mascot in queue.config.json or --mascot off).'
    : m.isHidden()
      ? 'The picture is hidden in this browser; show it again to choose how often the mascot talks.'
      : null;
  const speech = el(
    'select',
    {
      id: 'mascot-speech',
      disabled: locked,
      'aria-label': 'How often the mascot talks',
      'aria-describedby': why ? 'mascot-speech-why' : null,
      onchange: (e) => m.setMode(e.target.value),
    },
    m.MODE_OPTIONS.map(({ val, text }) => el('option', { value: val, text, selected: val === m.mode() })),
  );
  return el(
    'section',
    { id: 'setting-mascot', class: 'setting', 'aria-labelledby': 'setting-mascot-title' },
    el('h3', { id: 'setting-mascot-title', class: 'setting-title', text: 'Logo and mascot' }),
    el('div', { class: 'setting-control' }, figureSwitch(), speech),
    why ? el('p', { id: 'mascot-speech-why', class: 'setting-meta', text: why }) : null,
    hideMascotField(m),
  );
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
  const help = sectionHelp(
    'guidance',
    'setting-guidance',
    'Guidance',
    'Stops advice about CI, gates and lockfiles, the light review, intake triage and gate proposals. The secret check, merge guard, base gate and the limits on agents stay on. If no check is set up, nothing reminds you.',
  );
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-guidance' },
    help.head,
    el('label', { for: 'guidance-quiet' }, box, ' I run my own setup'),
    help.short,
    help.region,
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
  if (x.pending) text = 'Counting merged worktrees and branches …';
  else if (x.off) text ='The count is off (tidy.doctor). The command lists merged worktrees and branches left behind.';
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
    // BOARD-LAZY-LOAD-1: while the count runs, the shared placeholder (board/lazyParts.js) carries the text.
    x.pending ? lazyPending(text) : null,
    el('p', { class: 'setting-explanation' }, ...(x.pending ? [] : [text, ' ']), cliChip(x.command)),
    x.at ? el('p', { class: 'setting-meta', text: `Counted ${age(x.at)} ago, also by ravenseat doctor.` }) : null,
    // G-11: old scratch or idle agent worktrees over 100 MB, only when there are; nothing when all is tidy.
    healthLines({ tidy: x }).map((line) => el('p', { class: 'setting-meta tidy-health', text: line })),
  );
}

/** G-11: the size from which old scratch or idle agent worktrees are worth a line (100 MB). */
const HEALTH_BYTES = 100 * 1024 * 1024;

/**
 * G-11 (UXD-5): upgrade and tidy health as plain lines, only for what is wrong, so all is well gives []:
 *   update.drift          lib/pluginInstall.js versionDrift: [{ kind: 'restart', running, installed } | { kind: 'repo', installed, repo }]
 *   setup.duplicateHooks  (or update.duplicateHooks) lib/setupSources.js duplicateHooksWarning: { message, fix } or null
 *   tidy.scratch, tidy.idleAgents  { bytes, size?, count? }: a line only over 100 MB (HEALTH_BYTES)
 * The update banner (board/start.js) shows the update lines, the Setup and Tidy rows their own. Each field is optional:
 * a server that does not send one gives no line.
 */
function healthLines(o = {}) {
  const out = [];
  for (const x of Array.isArray(o.update?.drift) ? o.update.drift : []) {
    if (x?.kind === 'restart')
      out.push(`This session runs ravenseat ${x.running}, but ${x.installed} is installed: restart Claude Code (claude --continue keeps the session).`);
    else if (x?.kind === 'repo')
      out.push(`The repo is on ravenseat ${x.repo}, but ${x.installed} is installed: the fixes on the base branch do not run yet. Update the plugin.`);
  }
  const dup = o.setup?.duplicateHooks ?? o.update?.duplicateHooks;
  if (dup?.message) out.push(`Duplicate hooks: ${dup.message}.${dup.fix ? ` Fix: ${dup.fix}.` : ''}`);
  const tidy = o.tidy ?? {};
  const base = tidy.command ?? 'ravenseat tidy';
  for (const [key, what, flag] of [
    ['scratch', 'Old task scratch', '--scratch'],
    ['idleAgents', 'Idle agent worktrees', '--idle-agents'],
  ]) {
    const x = tidy[key];
    const bytes = Number(x?.bytes);
    if (!Number.isFinite(bytes) || bytes <= HEALTH_BYTES) continue;
    const size = x.size ?? `${Math.round(bytes / (1024 * 1024))} MB`;
    out.push(`${what}: ${size}${x.count ? ` in ${x.count}` : ''} can be removed. ${base} ${flag} lists it first.`);
  }
  return out;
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
  const help = sectionHelp(
    'checks-panel',
    'setting-checks',
    'Checks',
    'What your project has for checking its code, and suggestions for what to add. Off changes no gates or guards. Guidance in the Board & Interface tab stops other advice.',
  );
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-checks' },
    help.head,
    el('label', { for: 'checks-panel' }, box, ' Show the Checks tab'),
    help.short,
    help.region,
    error,
  );
}

/**
 * "Board animations" (BANIM-A): cards slide to their new place when the queue changes (queue-board/motion.js). Saved
 * in this browser only (setMotion in board/draw.js). The system's reduced motion always wins: the switch is then off
 * and locked, and the text says why.
 */
function motionSection() {
  const reduced = !!reducedMotion?.matches;
  const box = el('input', {
    id: 'board-motion',
    type: 'checkbox',
    role: 'switch',
    class: 'switch',
    checked: motionSaved() && !reduced,
    disabled: reduced || !window.QueueMotion,
    'aria-describedby': 'board-motion-help',
    onchange: (e) => setMotion(e.target.checked),
  });
  return el(
    'section',
    { class: 'setting', id: 'setting-motion', 'aria-labelledby': 'setting-motion-title' },
    el('h3', { id: 'setting-motion-title', class: 'setting-title', text: 'Board animations' }),
    el('div', { class: 'helper-head' }, box, el('label', { for: 'board-motion', text: 'Cards move when the queue changes' })),
    el('p', { id: 'board-motion-help', class: 'setting-explanation', text: motionHelp(reduced) }),
  );
}
function motionHelp(reduced) {
  return reduced
    ? 'Off: your system asks for reduced motion.'
    : 'A card lifts and slides to its new column, and the others close the gap. Saved in this browser.';
}
/** Reduced motion changed while the gear is open: the switch and its text follow (called from board/draw.js). */
function motionSwitchSync() {
  const box = document.getElementById('board-motion');
  if (!box) return;
  const reduced = !!reducedMotion?.matches;
  box.checked = motionSaved() && !reduced;
  box.disabled = reduced || !window.QueueMotion;
  const help = document.getElementById('board-motion-help');
  if (help) help.textContent = motionHelp(reduced);
}

// ---- The settings tabs (B8, UX review 2.10: one long page of 29 sections became six tabs) ----
/**
 * The tabs and what each one holds, in order. A part is a registry category ('cat:<id>', lib/settingsRegistry.js
 * CATEGORIES, all seventeen used once) or an own section (OWN_PARTS). An own section goes next to the settings it is the
 * real control for, and their registry rows are then left out, so each setting is in one place with its real control.
 * Auto-accept sits in "Run & Cost" next to its registry rows (category limits). "Logo and mascot" is the last part
 * of the last tab (owner decision); only the Diagnostics & config file fold is under it.
 */
// SU-2 (UX user stories, recommendation 4): the tabs follow what a user wants to do, not the system's parts.
// UXD-5: six unbalanced tabs (Safety had no control of its own) became four: Run & Cost (limits, load, auto-accept, the
// agents and their review), Quality & Safety (gates, tests, Checks, learning and every guard), Git & Push (project,
// merge and push, tidy, private paths, history and undo) and Board & Interface. The ids 'queue', 'project' and 'board'
// stay; an old remembered id ('checks', 'guards', 'helpers') opens the first tab (settingsTab).
const SETTINGS_TABS = [
  { id: 'queue', text: 'Run & Cost', parts: ['models', 'taskTypes', 'cat:limits', 'cat:load', 'clients', 'autoAccept', 'helpers', 'advReview', 'cat:review', 'cat:scope'] },
  {
    id: 'quality',
    text: 'Quality & Safety',
    parts: ['cat:gates', 'cat:tests', 'checks', 'cat:learning', 'cat:files', 'cat:guards', 'cat:permissions'],
  },
  { id: 'project', text: 'Git & Push', parts: ['backup', 'cat:project', 'cat:push', 'tidy', 'cat:private', 'cat:history', 'undo'] },
  {
    id: 'board',
    text: 'Board & Interface',
    parts: ['guidance', 'cat:board', 'theme', 'motion', 'blocked', 'cat:plans', 'keys', 'demo', 'cloud', 'cat:cloud', 'mascot'],
  },
];

/**
 * UXD-5: the one closed "Diagnostics & config file" fold under the tabs: what is read, not set here (Add a custom
 * helper, the helper runs, Modules, Setup, Rules from the skill), then every registry row that is read only or changed
 * in queue.config.json (configRow), grouped by category.
 */
const DIAG_TITLE = 'Diagnostics & config file';
const DIAG_PARTS = ['helperAdd', 'helperRuns', 'modules', 'setup', 'rules'];

/**
 * The own sections: draw gives the section (or null when the server sends nothing for it), covers says which registry
 * keys it is the real control for (their rows are then not drawn in the category), and at gives the id of the control
 * a link to that key focuses.
 */
const OWN_PARTS = {
  // Covers no registry row: the model per agent keeps its own row (`models`), and the class keys have none.
  models: { draw: (d) => modelsSection(d) },
  // The types of the user's own, with the four that are built in (board/taskTypes.js).
  taskTypes: { covers: (k) => k === 'taskTypes', at: () => 'setting-task-types', draw: (d) => (d.taskTypes ? typesSection(d) : null) },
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
  // CLIENTS-UI-1: each other client's switch and launcher command are in its block (board/clients.js).
  clients: {
    covers: (k) => k.startsWith('clients.'),
    at: (k) => clientControlId(k),
    draw: (d) => (d.clients ? clientsSection(d) : null),
  },
  // ADV-REVIEW-2: on or off, how often and which agents (board/advReview.js).
  advReview: {
    covers: (k) => k.startsWith('adversarialReview.'),
    at: (k) => advControlId(k),
    draw: (d) => advReviewSection(d),
  },
  // Covers no registry row: the choice is the owner's own file, and only `ravenseat backup` writes it (board/backup.js).
  backup: { draw: () => backupSection() },
  helperAdd: { draw: () => helperAddForm() },
  helperRuns: { draw: (d) => helperRunsSection(d) },
  keys: { draw: () => keysSection() },
  demo: { draw: () => demoSettingsSection() },
  // A module with its own registry row (features.<name>, with a real switch) is not listed again.
  modules: { draw: (d) => modulesSection((name) => !!registryRow(d, `features.${name}`)) },
  tidy: { draw: (d) => tidySection(d.tidy) },
  setup: {
    draw: (d) =>
      el(
        'section',
        { class: 'setting', 'aria-labelledby': 'setting-setup', 'data-part': 'setup' },
        el('h3', { id: 'setting-setup', class: 'setting-title', text: 'Setup (read only)' }),
        el('dl', { class: 'facts' }, setupFacts(d.setup, d.stats)),
        // G-11: duplicate hooks only when the server found some; nothing when the setup is fine.
        healthLines({ setup: d.setup }).map((x) => el('p', { class: 'setting-error', text: x })),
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
  // The id lets a search hit (SEARCH_SECTIONS) go to it; focusSetting then focuses its first choice.
  theme: {
    draw: () => {
      const s = themeSection();
      s.id = 'setting-theme';
      return s;
    },
  },
  motion: { draw: () => motionSection() },
  guidance: { covers: (k) => k === 'guidance', at: () => 'guidance-quiet', draw: (d) => guidanceSection(d) },
  cloud: {
    covers: (k) => k === 'features.cloud' || k.startsWith('cloud.'),
    at: (k) => {
      const own = k.startsWith('cloud.') ? `cloud-setting-${k.slice(6)}` : null;
      return own && document.getElementById(own) ? own : 'cloud-module';
    },
    draw: () => boardSection(),
    // The rows of the Cloud category that have no switch here (the hidden paths) go inside this section, so Cloud is
    // one section with one heading.
    merge: 'cloud',
  },
  mascot: { covers: (k) => k === 'board.mascot', at: () => 'figure-switch', draw: () => mascotRow() },
};

// ---- MODEL-BOARD-SIMPLE-1: the Models card (lib/modelPresets.js modelsView, sent as d.modelChoices) ----
/**
 * The last run of the card: `text` what it says (`error` true: as an error) for the Settings answer it was first drawn
 * with (`on`), `used` the choice it saved in place of a text (modelsUsed), and `undo` the changes the one Undo puts back.
 */
let modelsRun = null;

/** What the card says after a choice is saved, from the choice the settings are now: own values beside it make it Custom. */
function modelsUsed(id, m) {
  const label = (x) => m.presets.find((p) => p.id === x)?.label;
  if (m.current === id) return `${label(id)} is on. New tasks use it.`;
  const now = m.current ? `the choice is now ${label(m.current)}` : 'the choice is Custom, since you also have values of your own';
  return `The values of ${label(id)} are saved, and ${now}. New tasks use them.`;
}

/** A list of changes in words: "small task model to sonnet, normal task effort to standard". */
function modelsWhat(list) {
  return list.map((c) => `${c.name} to ${c.next === 'none' ? 'standard' : c.next}`).join(', ');
}

/**
 * What the card says after a refused write: the reason, and what the shared apply put back (or could not). `earlier`:
 * Undo still takes back the save before this one.
 */
function modelsRefused(r, earlier) {
  if (!r.applied.length)
    return `Not saved: ${r.error} Any value already changed was put back, so everything is as before.${earlier ? ' Undo takes back the save before this one.' : ''}`;
  return `Stopped: ${r.error} Could not be put back: ${modelsWhat(r.applied)}. Undo tries again.`;
}

/** The changes Undo still can put back: none once one of the settings has got another value since. */
function modelsUndoable(undo, rows) {
  const now = new Map(rows.flatMap((r) => [[r.modelKey, r.model], [r.effortKey, r.effort]]));
  // Without case: the server saves a typed "Opus" as opus.
  const same = (c) => (now.get(c.key) ?? 'none').toLowerCase() === c.next.toLowerCase();
  return undo?.length && undo.every(same) ? undo : null;
}

/** The changes the Adjust rows hold: `typed(row, field)` is the control's value, empty or none for the standard. */
function modelsAdjusted(rows, typed) {
  return rows.flatMap((r) =>
    ['model', 'effort'].flatMap((field) => {
      const text = String(typed(r, field) ?? '').trim();
      const next = !text || text.toLowerCase() === 'none' ? 'none' : text;
      if (next === (r[field] ?? 'none')) return [];
      return [{ key: r[`${field}Key`], name: `${r.label.toLowerCase()} ${field}`, set: r[field], next }];
    }),
  );
}

/** One Adjust row: the task type in plain words with its class letter in small text, its Model and its Effort. */
function modelsRow(r, m, i) {
  const option = (value, text, now) => el('option', { value, selected: value === (now ?? 'none'), text });
  const field = (name, control) =>
    el('label', { class: 'models-field' }, el('span', { class: 'setting-meta', text: name }), el('span', { class: 'setting-control' }, control));
  const own = r.model && !m.models.includes(r.model) ? [r.model] : [];
  const model = m.freeText
    ? el('input', { type: 'text', value: r.model ?? '', maxlength: '120', placeholder: 'Standard', list: m.models.length ? 'models-names' : null, autocomplete: 'off', spellcheck: 'false', 'data-models': r.modelKey })
    : el('select', { 'data-models': r.modelKey }, option('none', 'Standard', r.model), [...m.models, ...own].map((x) => option(x, x, r.model)));
  const effort = el('select', { 'data-models': r.effortKey }, option('none', `Standard (${r.standardEffort})`, r.effort), m.efforts.map((x) => option(x, x, r.effort)));
  return el(
    'div',
    { class: 'models-row', role: 'group', 'aria-labelledby': `models-row-${i}` },
    el('p', { id: `models-row-${i}`, class: 'models-row-title' }, r.label, ' ', el('span', { class: 'setting-meta', text: r.cls })),
    field('Model', model),
    field('Effort', effort),
    r.starts ? el('p', { class: 'setting-meta models-starts', text: r.starts }) : null,
    r.unknown ? el('p', { class: 'setting-meta models-unknown', text: `${r.model} is kept, but this client does not take the name.` }) : null,
  );
}

/**
 * The Models card: three choices with the current one marked (own values: Custom), what a choice changes per task type
 * before it is saved, Adjust with a row per task type, and one Undo. Every save runs through the Thinking card's apply
 * and undo (board/statistics.js thinkingApply, thinkingUndo), so a refused write puts back what was already set.
 * Null for an older server without the data. `o.write` and `o.reload` (tests) replace the board's write and reload.
 */
function modelsSection(d, o = {}) {
  const m = d.modelChoices;
  if (!m) return null;
  const write = o.write ?? thinkingWrite;
  if (modelsRun) modelsRun.on ??= d;
  const said = modelsRun?.on === d ? modelsRun : null;
  const undoable = modelsUndoable(modelsRun?.undo, m.rows);
  const status = el('p', { id: 'models-status', class: said?.error ? 'setting-error' : 'setting-meta', role: said?.error ? 'alert' : 'status', text: said?.used ? modelsUsed(said.used, m) : (said?.text ?? '') });
  let section = null;
  // Runs one save or undo: the controls are off meanwhile, then Settings is read again and Undo takes the focus.
  const run = async (work) => {
    for (const x of section.querySelectorAll('input, select, button')) x.disabled = true;
    status.textContent = 'Saving …';
    modelsRun = await work();
    await (o.reload ?? getSettings)();
    ($('models-undo') ?? document.querySelector('input[name="models-choice"]:checked') ?? document.querySelector('input[name="models-choice"]'))?.focus();
  };
  // `says` is { text } or { used }. A refused save that was fully put back leaves the Undo of the save before it.
  const save = (change, says) =>
    run(async () => {
      const r = await thinkingApply(change, write);
      if (r.ok) return { ...says, undo: change };
      return { text: modelsRefused(r, !!undoable), error: true, undo: r.applied.length ? r.applied : undoable };
    });
  const undo = undoable
    ? el('button', {
        id: 'models-undo',
        type: 'button',
        class: 'button button-outline',
        text: 'Undo',
        'aria-label': 'Undo the last change of the models',
        onclick: () =>
          run(async () => {
            const left = await thinkingUndo(undoable, write);
            return left.length
              ? { text: `Could not be put back: ${modelsWhat(left)}. Undo tries again.`, error: true, undo: left }
              : { text: 'Undone: the old values are back.' };
          }),
      })
    : null;

  const preview = el('div', { id: 'models-preview', class: 'models-preview', 'aria-live': 'polite' });
  const pick = (p) => {
    if (p.id === m.current) return preview.replaceChildren();
    const buttons = el(
      'div',
      { class: 'setting-buttons' },
      p.changes.length
        ? el('button', { type: 'button', class: 'button button-muted', text: `Use ${p.label}`, onclick: () => save(p.changes, { used: p.id }) })
        : null,
      el('button', {
        type: 'button',
        class: 'button button-outline',
        text: 'Cancel',
        onclick: () => {
          preview.replaceChildren();
          for (const x of section.querySelectorAll('input[name="models-choice"]')) x.checked = x.value === m.current;
          section.querySelector('input[name="models-choice"]:checked, input[name="models-choice"]')?.focus();
        },
      }),
    );
    preview.replaceChildren(
      el('p', { class: 'models-row-title', text: p.changes.length ? `${p.label} changes:` : `${p.label} changes nothing: your own values stay.` }),
      el('ul', null, p.lines.map((x) => el('li', null, `${x.label} `, el('span', { class: 'setting-meta', text: x.cls }), `: ${x.text}`))),
      buttons,
    );
  };
  const nowBadge = () => el('span', { class: 'badge tone-ok', text: 'Now' });
  const choices = m.presets.map((p) =>
    el(
      'label',
      { class: 'theme-row models-choice' },
      el('input', { type: 'radio', name: 'models-choice', value: p.id, checked: p.id === m.current, onchange: () => pick(p) }),
      el(
        'span',
        null,
        el('span', { class: 'models-row-title', text: p.label }),
        p.id === m.current ? ' ' : null,
        p.id === m.current ? nowBadge() : null,
        el('span', { class: 'setting-meta models-choice-text', text: p.text }),
      ),
    ),
  );

  const typed = (r, field) => [...section.querySelectorAll('[data-models]')].find((x) => x.getAttribute('data-models') === r[`${field}Key`])?.value;
  const saveRows = () => {
    const change = modelsAdjusted(m.rows, typed);
    if (change.length) return save(change, { text: `Saved: ${modelsWhat(change)}. New tasks use it.` });
    status.textContent = 'Nothing to save: no value is changed.';
  };
  const adjust = foldable('models-adjust', 'all', 'Adjust', [
    m.freeText && m.models.length ? el('datalist', { id: 'models-names' }, m.models.map((x) => el('option', { value: x }))) : null,
    m.rows.map((r, i) => modelsRow(r, m, i)),
    m.effortNote ? el('p', { class: 'setting-meta models-effort-note', text: m.effortNote }) : null,
    el('p', {
      class: 'setting-meta',
      text: 'A model set here wins over the model per agent (models.track and models.track-d); a task type on Standard uses that one, or else the agent file\'s model.',
    }),
    el('div', { class: 'setting-buttons' }, el('button', { type: 'button', class: 'button button-muted', text: 'Save', 'aria-label': 'Save the models and efforts', onclick: saveRows })),
  ].flat());

  section = el(
    'section',
    { id: 'setting-models', class: 'setting models-card', 'aria-labelledby': 'setting-models-title', 'data-part': 'models' },
    el('div', { class: 'registry-head' }, el('h3', { id: 'setting-models-title', class: 'setting-title', text: 'Models' }), toggletip('settings.models', { label: 'Models' })),
    el('div', { role: 'radiogroup', 'aria-labelledby': 'setting-models-title' }, choices),
    m.current ? null : el('p', { class: 'models-custom' }, el('span', { class: 'models-row-title', text: 'Custom' }), ' ', nowBadge(), el('span', { class: 'setting-meta models-choice-text', text: 'Your own values, listed under Adjust.' })),
    preview,
    adjust,
    status,
    undo,
  );
  return section;
}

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
  // UXD-5: the read-only and file-only rows each category sets aside, for the Diagnostics fold: [{ c, rows }].
  const config = [];
  return {
    /** The closed Diagnostics & config file fold: the DIAG_PARTS, then the set-aside rows by category; null when empty. */
    diagnostics() {
      const sections = DIAG_PARTS.map((p) => own[p]).filter(Boolean);
      for (const { c, rows } of config)
        sections.push(
          el(
            'section',
            { class: 'setting settings-category', 'aria-labelledby': `setting-diag-${c.id}`, 'data-category': c.id },
            el('h3', { id: `setting-diag-${c.id}`, class: 'setting-title', text: c.title }),
            rows.map((r) => registryField(r, d, labels)),
          ),
        );
      if (!sections.length) return null;
      const box = foldable('diagnostics', 'all', DIAG_TITLE, sections);
      box.id = 'settings-diagnostics';
      return box;
    },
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
      const drawn = c ? registryCategory(c, d, labels, covered, (rows) => config.push({ c, rows })) : null;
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
  // SU-2: so do the search hits; the link empties the search box and draws the tabs.
  if ((!target || !panel.contains(target)) && (changedOnly() || settingsQuery.trim()) && t.setting?.registry) {
    store.setItem(CHANGED_ONLY, '0');
    settingsQuery = '';
    drawSettings();
    target = document.getElementById(id);
  }
  if (!target || !panel.contains(target)) return false;
  const pane = target.closest('[role="tabpanel"]');
  if (pane?.hidden) chooseSettingsTab(pane.id.replace('settings-panel-', ''));
  for (let fold = target.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true;
  let control = target.matches('input,select,textarea,button')
    ? target
    : // SU-2: the "?" is not the row's control, so a row without one still takes the focus itself.
      target.querySelector('input:not([disabled]),select:not([disabled]),textarea,button:not(.registry-help-toggle):not(.ll-more)');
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
      class: 'toggles settings-tabs sticky-tabs',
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
  const help = sectionHelp(
    'helpers-section',
    'setting-helpers',
    'Helper agents',
    'Optional reviewers on top of the fixed ones for the class (D: reviewer, D+: reviewer and reviewer-security). ' +
      'One runs for a task when it is on and one of its conditions hits. The conditions are in queue.config.json ' +
      '(helpers), or for a custom helper set with ravenseat helpers when; the switch here is saved in the queue. ' +
      'A custom helper (an agent file of the project) can only be switched on after Claude has reviewed it and you have ' +
      'approved it for the file as it is now; a later change to the file turns it off.',
  );
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-helpers' },
    help.head,
    help.short,
    help.region,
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
  // UXD-5: the runs and cost (helperMeasure) moved to the Diagnostics & config file fold (helperRunsSection).
  const described = [`${id}-text`, `${id}-when`];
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
  // BOARD-SETTINGS-UX-1: the first sentence of what it does stays in sight; the rest and when it runs fold under the
  // "?" by its name (none when there is nothing more). The ids stay, so the switch's aria-describedby still reads both.
  const help = splitHelp(h.text);
  const when = `${h.when ?? ''}${fixed}`.trim();
  const more = helpToggle(id, h.title, [
    help.rest ? el('p', { class: 'setting-explanation', text: help.rest }) : null,
    when ? el('p', { id: `${id}-when`, class: 'setting-meta', text: when }) : null,
  ]);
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
      more.button,
    ),
    custom ? helperBadges(h) : null,
    el('p', { id: `${id}-text`, class: 'setting-explanation', text: help.short }),
    custom ? helperReview(h, `${id}-review`, locked) : null,
    more.region,
    error,
  );
}

/** UXD-5: what each helper has cost (runs, minutes, tokens, USD, share, findings), in the Diagnostics fold. */
function helperRunsSection(d) {
  const rows = Array.isArray(d.helpers) ? d.helpers : [];
  if (!rows.length) return null;
  return el(
    'section',
    { class: 'setting', 'aria-labelledby': 'setting-helper-runs' },
    el('h3', { id: 'setting-helper-runs', class: 'setting-title', text: 'Helper agent runs' }),
    rows.map((h) =>
      el('div', { class: 'setting-field', 'data-helper-runs': h.name }, el('p', { class: 'helper-title', text: h.title }), helperMeasure(h, `helper-${h.name}-measure`)),
    ),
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

/**
 * One row of the registry view by key, or null (an older server sends no registry). An internal row (SETTINGS-HIDE-1,
 * d.registry.internal) is found too, so an own section keeps its row's warning dialog, but it is never drawn as a row.
 */
function registryRow(d, key) {
  for (const c of d?.registry?.categories ?? []) for (const r of c.rows) if (r.key === key) return r;
  return (d?.registry?.internal ?? []).find((r) => r.key === key) ?? null;
}

/**
 * UXD-5: is a key a setting Settings draws (a public registry row, or one an own section covers)? An internal key
 * (d.registry.internal, such as gateQueue.enabled) is not: a link to it would lead nowhere.
 */
function settingShown(d, key) {
  for (const c of d?.registry?.categories ?? []) if (c.rows.some((r) => r.key === key)) return true;
  return !!ownTarget(key);
}

/**
 * UXD-5: a row with no control here, read only or changed in queue.config.json (or with the queue command); it goes
 * to the Diagnostics & config file fold. Not a limit (its field is the control), not a row with an own section, and
 * not a full-only row (that has its own fold in the category).
 */
function configRow(r, d) {
  if (r.hidden || ownSection(r.key)) return false;
  if (r.key.startsWith('limits.') && (d?.field ?? []).some((x) => `limits.${x.name}` === r.key)) return false;
  return r.edit !== 'set';
}

/**
 * Rows that have their own section in the gear (with its own switch and wording): the category shows the value and
 * where to change it, so there are never two switches for one setting.
 */
const OWN_SECTION = {
  guidance: 'Guidance',
  'checksPanel.mode': 'Checks',
  'board.mascot': 'Logo and mascot',
  'features.cloud': 'Cloud',
  helpers: 'Helper agents',
};
function ownSection(key) {
  if (OWN_SECTION[key]) return OWN_SECTION[key];
  if (key.startsWith('proposals.autoAccept.')) return 'Auto-accept proposals';
  if (key.startsWith('cloud.')) return 'Cloud';
  if (key.startsWith('clients.')) return 'Other clients';
  if (key === 'adversarialReview.agents') return 'External review'; // the other two are ordinary rows without the section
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
    weakenedHead(v),
    settingsSearchBox(d),
    changedToggle(v),
  );
}

/** What an internal setting (no control in Settings) means while it is weakened, in plain words. */
const WEAKENED_WORDS = {
  'gates.quarantine': 'a gate that is red only in flaky tests you listed counts as green',
};

/**
 * The banner as Settings opens it: one line, in its red tone and with its count, the first time this browser sees one.
 * From then on the viewer's own choice holds, and a change in what is weakened opens it in full (weakenedFolded).
 */
function weakenedHead(v) {
  if (!v.weakened.length) return null;
  const list = v.weakened.map((w) => {
    if (!w.internal || ownTarget(w.key)) return w;
    const protects = (v.internal ?? []).find((r) => r.key === w.key)?.protects;
    return { ...w, says: WEAKENED_WORDS[w.key] ?? (protects ? `it guards against: ${protects.replace(/\.$/, '')}` : null) };
  });
  if (store.getItem(WEAKENED_FOLD_KEY) == null) rememberWeakenedFold(list, true);
  return weakenedBanner(list);
}

// ---- SU-2: search in Settings (UX user stories, recommendation 7; plans: settings search keywords) ----
/**
 * Why: search was only in the Ctrl+K palette and matched only the registry's own words, so "money" found nothing and
 * no title said "timeout". The box finds a row by its title, key, group, explanation and the plain words a new user
 * types (the row's keywords, lib/settings/keywords.json, sent as `keywords`), after the synonym table below adds the
 * words the settings use. Friction: none; it filters what is drawn and is empty when Settings opens. No setting: an
 * empty box is the old view, and it costs no tokens.
 */
let settingsQuery = '';

/** Query words (whole words, as typed) and the setting words they stand for: the synonym table of SU-KW, section 2. */
const SETTINGS_SYNONYMS = [
  [['money', 'cost', 'costs', 'spend', 'spending', 'price', 'pricing', 'budget', 'expensive', 'usd', 'dollars', 'bill'], ['cost', 'budget', 'quota', 'price', 'usage']],
  [['timeout', 'time limit', 'timed out', 'timing out', 'too slow', 'takes too long', 'hangs', '900'], ['timeout', 'time limit', 'sec']],
  [['slow', 'laggy', 'sluggish'], ['timeout', 'load', 'priority', 'heavy']],
  [['night', 'sleep', 'overnight', 'while i sleep', 'after hours'], ['night', 'away loop']],
  [['pause', 'stop for now', 'hold'], ['night', 'usage limit', 'wind down']],
  [['parallel', 'at once', 'simultaneous', 'concurrent', 'how many agents', 'too many agents', 'workers', 'slots'], ['concurrent', 'slots', 'max concurrent', 'max d plus']],
  [['push', 'git push', 'upload code'], ['push']],
  [['pr', 'pull request', 'merge request', 'mr'], ['push pr', 'allow branches']],
  [['github', 'gh', 'actions', 'workflow'], ['github', 'ci', 'issues', 'remote']],
  [['ci', 'pipeline', 'github actions', 'build server'], ['ci', 'gate evidence', 'ci watch']],
  [['tests', 'test', 'testing', 'unit tests', 'e2e', 'spec'], ['test', 'gate', 'evidence']],
  [['lint', 'typecheck', 'build', 'check'], ['gates quick', 'gates full', 'precheck']],
  [['secret', 'password', 'passwd', 'api key', 'key', 'token', 'credentials', 'env'], ['secret', 'redact', 'secret reads']],
  [['database', 'db', 'sql', 'schema', 'migration', 'migrations', 'supabase', 'postgres', 'prisma'], ['migrations', 'max db', 'db guard', 'db probes']],
  [['memory', 'ram', 'out of memory', 'oom'], ['free memory', 'load guard']],
  [['cpu', 'processor', 'cores', 'fan'], ['cpu', 'priority', 'load']],
  [['context', 'tokens', 'context window', 'compact', 'forgets'], ['context', 'compact', 'thousand tokens']],
  [['stuck', 'hung', 'frozen', 'not responding', 'idle'], ['silent', 'spinning', 'no agent', 'stale']],
  [['flaky', 'random failures', 'intermittent'], ['flaky', 'rerun']],
  [['safety', 'security', 'safe', 'protect'], ['guard', 'protected', 'secret', 'loosening']],
  [['cleanup', 'disk space', 'delete old'], ['tidy', 'sweep', 'archive', 'rotate']],
  [['deploy', 'production', 'prod', 'go live', 'release'], ['deploy commands', 'production branch', 'allowed environment']],
  [['review', 'code review', 'reviewer'], ['reviewers', 'helpers', 'review']],
  [['agent', 'subagent', 'worker'], ['track', 'agent guard', 'models']],
  [['backup', 'undo', 'restore'], ['snapshots', 'journal recover', 'queue data']],
  [['model', 'opus', 'sonnet', 'haiku', 'cheaper model'], ['models', 'prices']],
  [['notification', 'badge', 'red dot', 'alert'], ['marker', 'title count']],
  [['big file', 'large file'], ['large file mb', 'large files']],
];
/** Words that carry no meaning in a query ("how do I stop the agents at night"). */
const SEARCH_STOP = new Set(
  'a an the i my me to of in on at for is it and or do does how what too many much keep want not when with be can get gets so this that are out'.split(' '),
);
/** Lower-case words, camelCase and dots split, a plain plural s dropped ("tests" finds "test", "process" stays). */
function searchWords(text) {
  return String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w));
}
/** A query word matches a word, or the start of one when it has 3 letters or more ("pr" never matches "process"). */
const wordHit = (q, list) => list.some((w) => w === q || (q.length >= 3 && w.startsWith(q)));

/**
 * The rows that match `query`, best first: [{ row, score }]. Every query word must match somewhere (keywords, title and
 * key weigh 3, the group and the explanation 1, and each further strong field it hits adds 1), or the row must hold a
 * setting word the synonym table adds (2 in the keywords, title or key, 1 in the explanation). A keyword that is the
 * whole query adds 1, and a hit on a basic row adds 2 (the rows a new user needs). Ties keep the registry's order.
 * `groupOf(row)` gives the group's title.
 */
function settingsSearch(rows, query, groupOf = () => '') {
  const typed = String(query ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  // The words come from the query as typed, so a pasted key ("fixWithoutTestWarning") splits at its capitals.
  const terms = [...new Set(searchWords(query).filter((w) => !SEARCH_STOP.has(w)))];
  if (!typed) return [];
  const concepts = SETTINGS_SYNONYMS.filter(([said]) => said.some((p) => ` ${typed} `.includes(` ${p} `))).flatMap(
    ([, words]) => words.map(searchWords),
  );
  const hits = [];
  rows.forEach((row, i) => {
    const keywords = row.keywords ?? [];
    const fields = [
      [searchWords(keywords.join(' ')), 3],
      [searchWords(row.title), 3],
      // The key's words, and each part of it as one word, so a key typed in lower case ("fixwithouttestwarning") hits.
      [[...searchWords(row.key), ...String(row.key ?? '').toLowerCase().split('.')], 3],
      [searchWords(groupOf(row)), 1],
      [searchWords(row.explanation), 1],
    ];
    let score = 0;
    let all = terms.length > 0;
    for (const q of terms) {
      const hit = fields.filter(([w]) => wordHit(q, w)).map(([, weight]) => weight);
      if (!hit.length) all = false;
      else score += Math.max(...hit) + hit.filter((w) => w === 3).length - (hit.includes(3) ? 1 : 0);
    }
    if (!all) score = 0;
    const strong = [...fields[0][0], ...fields[1][0], ...fields[2][0]];
    let extra = 0;
    for (const c of concepts) {
      if (c.every((q) => strong.includes(q))) extra += 2;
      else if (c.every((q) => fields[4][0].includes(q))) extra += 1;
    }
    if (keywords.some((k) => k.toLowerCase() === typed)) extra += 1;
    if (score + extra > 0) hits.push({ row, score: score + extra + (row.level === 'basic' ? 2 : 0), i });
  });
  return hits.sort((a, b) => b.score - a.score || a.i - b.i).map(({ row, score }) => ({ row, score }));
}

/** The search box above the tabs: a labelled search field; Escape empties it. */
function settingsSearchBox(d) {
  const input = el('input', {
    id: 'settings-search',
    type: 'search',
    value: settingsQuery,
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'money, timeout, database, pull request …',
    'aria-describedby': 'settings-search-hint',
  });
  let timer = null;
  const run = () => {
    settingsQuery = input.value;
    $('settings-body')?.replaceWith(settingsShape(settingsBody(d)));
    drawSearchStatus();
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 120);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      e.stopPropagation();
      input.value = '';
      clearTimeout(timer);
      run();
    }
  });
  return el(
    'div',
    { class: 'settings-search', role: 'search' },
    el('label', { for: 'settings-search', text: 'Find a setting' }),
    input,
    el('p', { id: 'settings-search-hint', class: 'setting-meta', text: 'Plain words work: what you want, or what goes wrong.' }),
    // One live region that stays in the page, so a screen reader hears the count after each search.
    el('p', { id: 'settings-search-status', class: 'setting-meta settings-search-count', role: 'status' }),
  );
}

/** What the last search found, said in the live region (empty while the box is empty). */
let searchSaid = '';
function drawSearchStatus() {
  const s = $('settings-search-status');
  if (s) s.textContent = settingsQuery.trim() ? searchSaid : '';
}

/** Where a setting lives, for a search hit: its tab and its group. */
function tabOfCategory(id) {
  return SETTINGS_TABS.find((x) => x.parts.includes(`cat:${id}`))?.text ?? '';
}

/** What the search says of the section Other clients, and its words: the clients the server sent (without them, no names). */
function clientWords(d) {
  const list = d.clients.list ?? [];
  const names = list.map((r) => r.name);
  const all = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? 'Other coding clients');
  return {
    what: `${all}: installed or not, what they can do and how to set them up.`,
    keywords: [...list.map((r) => r.id), ...list.map((r) => r.provider.toLowerCase()), 'client', 'runner'],
  };
}

/**
 * Fix round 1 (design review M3): the board's own sections that are no registry row, so the search finds them too. Each
 * is searched by its title, keywords and one line (`what`); a hit is a link that goes to the section through
 * focusSetting. `part` is the OWN_PARTS name (its tab comes from SETTINGS_TABS), `id` the element a link focuses, and
 * `when(d)` says whether the server sent what the section needs. A page outside the tabs has `where` and `open()`. `of(d)` gives
 * `what` and `keywords` when they follow from what the server sent.
 */
const SEARCH_SECTIONS = [
  { part: 'models', id: 'setting-models', title: 'Models', what: 'The model and effort each task type starts with: Standard, Save tokens or Highest quality.',
    keywords: ['model', 'effort', 'thinking', 'opus', 'sonnet', 'haiku', 'save tokens', 'cheaper model', 'quality'], when: (d) => !!d.modelChoices },
  { part: 'taskTypes', id: 'setting-task-types', title: 'Task types', what: 'Who builds a task, who reviews it and which checks run: the built-in types and your own.',
    keywords: ['type', 'class', 'reviewer', 'review steps', 'workflow', 'pipeline', 'second model', 'checks'], when: (d) => !!d.taskTypes },
  { part: 'clients', id: 'setting-clients', title: 'Other clients', of: (d) => clientWords(d), when: (d) => !!d.clients },
  { part: 'backup', id: 'setting-backup', title: 'Backup', what: 'A copy of the queue’s data in a private repo or a folder of your own, and how to get it back.',
    keywords: ['backup', 'back up', 'restore', 'lost computer', 'new computer', 'recover', 'copy'], when: () => !!t.data?.backup },
  { part: 'theme', id: 'setting-theme', title: 'Theme', what: 'Light, dark or the system’s colors for the board.',
    keywords: ['dark mode', 'light mode', 'colors', 'contrast', 'appearance'] },
  { part: 'motion', id: 'setting-motion', title: 'Board animations', what: 'Cards slide to their new place when the queue changes.',
    keywords: ['animation', 'motion', 'reduced motion', 'movement', 'transitions'] },
  { part: 'keys', id: 'setting-keys', title: 'Keyboard shortcuts', what: 'The overview of the board’s keyboard shortcuts.',
    keywords: ['shortcuts', 'keys', 'hotkeys', 'keyboard'] },
  { part: 'undo', id: 'setting-undo', title: 'Undo last', what: 'Takes back the last change made on the board.',
    keywords: ['undo', 'revert', 'go back', 'mistake', 'take back'] },
  { part: 'tidy', id: 'setting-tidy', title: 'Tidy', what: 'Merged worktrees and branches that can be removed, and the command.',
    keywords: ['clean up', 'cleanup', 'worktrees', 'old branches', 'delete branches', 'disk space'], when: (d) => d.tidy != null },
  { part: 'modules', id: 'setting-modules', title: 'Modules', what: 'Which optional parts of the queue are on.',
    // Fix round 2 (M1): the section is drawn only while a module has no switch of its own; ask its own draw.
    keywords: ['features', 'optional parts', 'plugins', 'extras'], when: (d) => !!OWN_PARTS.modules.draw(d) },
  { part: 'helperAdd', id: 'setting-helper-add', title: 'Add a custom helper', what: 'A helper agent of your own, with its prompt.',
    keywords: ['new helper', 'custom agent', 'add agent', 'own reviewer', 'subagent'] },
  { part: 'setup', id: 'setting-setup', title: 'Setup', what: 'The version, hooks, skills and model the queue runs with (read only).',
    keywords: ['install', 'version', 'hooks', 'skills', 'model'], when: (d) => !!d.setup },
  { part: 'rules', id: 'setting-rules', title: 'Rules from the skill', what: 'The rules the queue skill gives the agents (read only).',
    keywords: ['rules', 'skill', 'instructions', 'agent rules'], when: (d) => !!d.setup },
  // A tab of its own (board/hooks.js), so `open` instead of a section to focus. No link (demo mode, or the tab is off), no hit.
  { part: 'plugins', id: 'view=plugins', title: 'Plugins', where: 'Its own tab', what: 'Plugins for Jira, Slack and more, and your own hooks: turn on, add from a link or make one.',
    keywords: ['plugin', 'module', 'integration', 'extension', 'hook', 'jira', 'slack', 'linear', 'catalog'],
    when: () => typeof pluginsLink === 'function' && !!pluginsLink(), open: () => openPlugins() },
];
const tabOfPart = (part) => (DIAG_PARTS.includes(part) ? DIAG_TITLE : (SETTINGS_TABS.find((x) => x.parts.includes(part))?.text ?? ''));

/** One hit for an own section: where it lives and a link that opens it in its tab. */
function sectionHit(s) {
  return el(
    'section',
    { class: 'setting settings-hit settings-hit-section', 'aria-label': s.title, 'data-section': s.part },
    el('p', { class: 'setting-meta settings-hit-where', text: s.where ?? `${tabOfPart(s.part)} › ${s.title}` }),
    el(
      'p',
      { class: 'registry-title' },
      el('a', {
        href: `#${s.id}`,
        text: s.title,
        onclick: (e) => {
          e.preventDefault();
          if (s.open) s.open();
          else focusSetting(s.id);
        },
      }),
    ),
    el('p', { class: 'setting-explanation', text: s.what }),
  );
}

/**
 * The search hits, best first, each with where it lives; a line when nothing matches. At most 40 are drawn. With "Show
 * only what I changed" on, only the changed rows are searched (no own section): a no-match says so and offers a button
 * that turns the filter off and searches everything (design review M4).
 */
function searchResults(d, query) {
  const v = d.registry;
  const labels = v.labels ?? {};
  const groups = Object.fromEntries(v.categories.map((c) => [c.id, c.title]));
  const onlyChanged = changedOnly();
  const rows = v.categories.flatMap((c) => c.rows).filter((r) => !onlyChanged || r.changed);
  const sections = onlyChanged
    ? []
    : SEARCH_SECTIONS.filter((s) => !s.when || s.when(d)).map((s) => (s.of ? { ...s, ...s.of(d) } : s)).map((s) => ({
        key: `section:${s.part}`,
        title: s.title,
        explanation: s.what,
        keywords: s.keywords,
        level: 'basic',
        section: s,
      }));
  const hits = settingsSearch([...rows, ...sections], query, (r) => (r.section ? '' : (groups[r.category] ?? '')));
  const shown = hits.slice(0, 40);
  const q = query.trim();
  let more = null;
  if (hits.length)
    searchSaid = `${hits.length === 1 ? 'One setting matches' : `${hits.length} settings match`} "${q}"${hits.length > shown.length ? `; the best ${shown.length} are shown` : ''}${onlyChanged ? ', among the settings you changed' : ''}.`;
  else if (onlyChanged) {
    searchSaid = `No changed setting matches "${q}". The search looks only at the settings you changed while "Show only what I changed" is on.`;
    more = el('button', {
      type: 'button',
      id: 'settings-search-all',
      class: 'button button-muted',
      text: 'Search all settings',
      onclick: () => {
        store.setItem(CHANGED_ONLY, '0');
        drawSettings();
        const input = $('settings-search');
        input?.focus();
        input?.setSelectionRange?.(input.value.length, input.value.length);
      },
    });
  } else searchSaid = `No setting matches "${q}". Try another word, such as cost, push or tests.`;
  return el(
    'div',
    { id: 'settings-search-results' },
    more ? el('p', { class: 'settings-search-more' }, more) : null,
    shown.map(({ row }) =>
      row.section
        ? sectionHit(row.section)
        : el(
            'section',
            { class: 'setting settings-hit', 'aria-label': row.title },
            el('p', { class: 'setting-meta settings-hit-where', text: `${configRow(row, d) ? DIAG_TITLE : tabOfCategory(row.category)} › ${groups[row.category] ?? ''}` }),
            registryField(row, d, labels),
          ),
    ),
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
 * tab and focuses its control. An internal one (SETTINGS-HIDE-1) with no own section has no control here: its name opens
 * Safety options, and `says` (weakenedHead) tells in words what it means.
 */
// BOARD-SETTINGS-TIPS-1 (owner 19.12: "rød boks på toppen, må ha x i hjørnet og minimere til en linje med overskrift
// bare"): the x in the corner folds the banner to its heading line, still in its red tone; the heading line opens it
// again. Remembered in this browser per board (localStorage is per origin, and each board has its own port) as the
// banner's content: a guard weakened later, or another value, no longer matches, so the banner shows in full again.
const WEAKENED_FOLD_KEY = 'queue-board-settings-weakened-folded';

/** The banner's content as one string: the weakened keys and their values, in a fixed order. */
function weakenedSignature(list) {
  return (list ?? [])
    .map((w) => `${w.key}=${w.valueText}`)
    .sort()
    .join('|');
}

/** True when the banner for `list` was folded and its content has not changed since. No banner: storage is not read. */
function weakenedFolded(list) {
  if (!list?.length) return false;
  return store.getItem(WEAKENED_FOLD_KEY) === weakenedSignature(list);
}

function rememberWeakenedFold(list, folded) {
  store.setItem(WEAKENED_FOLD_KEY, folded ? weakenedSignature(list) : '');
}

/** An internal guard has no row in Settings: its name opens the Safety options page, which has the command for it. */
function weakenedSafetyLink(title) {
  return el('a', {
    href: '#safety',
    text: title,
    onclick: (e) => {
      e.preventDefault();
      openSafety();
    },
  });
}

function weakenedBanner(list) {
  const folded = weakenedFolded(list);
  const heading = `${list.length === 1 ? 'One guard is' : `${list.length} guards are`} weaker than the default`;
  const listId = 'settings-weakened-list';
  // Folding or opening draws the banner again in place and keeps focus on the control that does the opposite.
  const flip = (fold) => {
    rememberWeakenedFold(list, fold);
    const now = weakenedBanner(list);
    $('settings-weakened')?.replaceWith(now);
    now.querySelector(fold ? '.settings-weakened-open' : '.settings-weakened-close')?.focus();
  };
  const plain = (b) => {
    for (const [k, v] of [['color', 'inherit'], ['font', 'inherit'], ['background', 'none'], ['border', '0'], ['padding', '0'], ['cursor', 'pointer'], ['text-align', 'start']])
      b.style.setProperty(k, v);
    return b;
  };
  const title = el(
    'p',
    { id: 'settings-weakened-title', class: 'settings-weakened-title' },
    folded
      ? plain(
          el('button', {
            type: 'button',
            class: 'settings-weakened-open',
            text: heading,
            'aria-expanded': 'false',
            'aria-controls': listId,
            onclick: () => flip(false),
          }),
        )
      : heading,
  );
  if (folded) title.querySelector('button').style.setProperty('font-weight', '600');
  const close = folded
    ? null
    : el(
        'button',
        {
          type: 'button',
          class: 'button-icon settings-weakened-close',
          'aria-label': 'Collapse',
          'aria-expanded': 'true',
          'aria-controls': listId,
          'data-tip': 'Fold to one line. It opens again when another guard is weakened.',
          onclick: () => flip(true),
        },
        icon('close'),
      );
  if (close) close.style.setProperty('color', 'inherit');
  const head = el('div', { class: 'settings-weakened-head' }, title, close ?? el('span', { class: 'settings-weakened-show', 'aria-hidden': 'true', text: 'Show' }));
  for (const [k, v] of [['display', 'flex'], ['align-items', 'flex-start'], ['justify-content', 'space-between'], ['gap', 'var(--distance-sm)']])
    head.style.setProperty(k, v);
  // Folded, a click anywhere on the line opens it (the heading button is the keyboard's way in).
  const banner = el(
    'div',
    {
      id: 'settings-weakened',
      class: 'settings-weakened',
      role: 'note',
      'aria-labelledby': 'settings-weakened-title',
      'data-folded': folded ? 'true' : null,
      onclick: folded ? (e) => (e.target.closest?.('button') ? null : flip(false)) : null,
    },
    head,
    el(
      'ul',
      { id: listId, hidden: folded },
      list.map((w) =>
        w.internal && !ownTarget(w.key)
          ? el('li', null, weakenedSafetyLink(w.title), w.says ? `: ${w.says}` : null, ` (${w.key} ${w.valueText})`)
          : el('li', null, settingLink(w.key, w.title), ` (${w.key} ${w.valueText})`),
      ),
    ),
  );
  if (folded) banner.style.setProperty('cursor', 'pointer');
  return banner;
}

const cssId = (key) => String(key).replace(/[^A-Za-z0-9_-]/g, '-');

/**
 * One category. covered(key) is true for a row whose real control is in an own section drawn now (Guidance, Checks,
 * Columns, Cloud, Auto-accept, Helper agents, Logo and mascot): that row is left out, so a setting is never in two
 * places, and a category with no rows left is not drawn (Cloud: all of it is in the Cloud section).
 */
function registryCategory(all, d, labels, covered = () => false, aside = null) {
  let rows = all.rows.filter((r) => !covered(r.key));
  // UXD-5: a read-only or file-only row goes to the Diagnostics & config file fold (aside), so a tab holds controls.
  if (aside) {
    const set = rows.filter((r) => configRow(r, d));
    if (set.length) aside(set);
    rows = rows.filter((r) => !set.includes(r));
  }
  const c = { ...all, rows };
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
function requiresLine(r, d) {
  if (!r.requires?.length) return null;
  const parts = r.requires.flatMap((q, i) => [
    i ? ' and ' : null,
    // The parent may sit in a closed fold or in another tab: the link switches to it and focuses its control. UXD-5: a
    // parent Settings does not draw (an internal key, such as gateQueue.enabled) is plain text, never a dead link.
    settingShown(d, q.key) ? settingLink(q.key, q.title) : q.title,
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
  // SU-2 fix round 1 (design review M1): where no control in the row shows the value (a row changed in an own section,
  // read only, file only, full mode only), the value now stays in sight in front of how to change it; the "?" still
  // has the default and where it is saved.
  // Fix round 2 (L3): in the board's words (the choice label, valueLabel from lib/settingsView.js), not the stored word.
  const nowValue = () => [el('span', { class: 'registry-now-value', text: `now: ${r.valueLabel ?? r.valueText}` }), ' · '];
  // Fix round 1: the section's name is a link to its real control. In "Show only what I changed" that section is not
  // drawn, so focusSetting turns the list off and draws the tabs first.
  if (where && ownTarget(r.key))
    control = el(
      'p',
      { class: 'setting-meta registry-now' },
      nowValue(),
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
  else if (where) control = el('p', { class: 'setting-meta registry-now' }, nowValue(), `Changed in ${where}.`);
  else if (settable) control = registryControl(r, id, send);
  else if (r.type === 'list' && r.edit === 'file' && !r.hidden) control = listEntries(r);
  else
    control = el(
      'p',
      { class: 'setting-meta registry-now' },
      nowValue(),
      r.edit === 'read'
        ? 'Read only.'
        : r.hidden
          ? 'Applies in full mode.'
          : r.store === 'config'
            ? 'Edit queue.config.json to change.'
            : 'Edit with the queue command.',
    );
  // A switch sits before its label (as the other switches in the gear); a list or a text field goes under the text.
  const isSwitch = control.tagName === 'INPUT';
  const hasInput = isSwitch || !!control.querySelector('select,input');
  const help = splitHelp(r.explanation, !!r.canWeaken);
  // BOARD-SETTINGS-UX-1 (owner 19.12: "way too much text"): what it protects against, what off costs and what it needs
  // moved from under the row into the "?" with the rest; the marks (Weakened, No effect now), the changed line with its
  // Reset and the weakening dialog still say it where it matters.
  const more = helpToggle(id, r.title, [
    help.rest ? el('p', { class: 'setting-explanation', text: help.rest }) : null,
    protectsLine(r),
    // L6: on a row that can weaken a guard, what turning it off costs, after what it protects against.
    help.off ? el('p', { class: 'setting-meta registry-off', text: help.off }) : null,
    requiresLine(r, d),
    el('p', { class: 'setting-meta', text: meta }),
  ]);
  return el(
    'div',
    // registry-inactive dims the row (the surface and the text color, not opacity, so it keeps its contrast) while a
    // setting it needs is off (M3); it is never hidden, and its control still works.
    { id: rowId, class: `setting-field registry-field${r.inactive ? ' registry-inactive' : ''}`, 'data-key': r.key },
    el(
      'div',
      { class: 'registry-head' },
      isSwitch ? control : null,
      // BOARD-SETTINGS-TIPS-1: the row's tooltip (registry TIPS) on its title for the pointer, and on its control and
      // "?" for the keyboard; a row with neither makes its title the tab stop, so every tip is reachable by key.
      hasInput
        ? el('label', { for: id, text: r.title, 'data-tip': r.tip || null })
        : el('span', {
            class: 'registry-title',
            text: r.title,
            'data-tip': r.tip || null,
            tabindex: r.tip && !more.button ? '0' : null,
          }),
      registryBadges(r, labels),
      tipOn(more.button, r.tip),
    ),
    // SU-2: one short line stays in sight; the rest is behind the "?" (BOARD-SETTINGS-UX-1: the warnings too).
    help.short ? el('p', { id: `${id}-help`, class: 'setting-explanation', text: help.short }) : null,
    isSwitch ? null : control,
    r.changed ? changedLine(r, settable ? (text, button) => send(text, button, () => {}) : null) : null,
    more.region,
    error,
  );
}

/**
 * SU-2: the explanation split into its first sentence (shown) and the rest (behind the "?"). A sentence ends at . ! or ?
 * followed by a space and a capital, a quote or a parenthesis, so "e.g. x" and "0.5" never split. No end: all of it is
 * the short line.
 */
// Fix round 1 (design review M2, L6): a first sentence that is only a note ("Off by default.", "Needs gates.redOnBase,
// ...", "Empty = the quick gates.") does not say what the row does, so the short line is the first sentence that does;
// the note goes behind the "?" (the default is there, and "Has effect only when" shows a need). With keepOff (a row
// that can weaken a guard) the "Off: ..." sentences, what turning it off costs, come back apart as `off`: a line of their
// own in the fold (BOARD-SETTINGS-UX-1; the owner asked for less text in sight, and the weakening dialog says it again).
const HELP_NOTE = /^(?:(?:On|Off) by default\.|Needs [^ ]+[ ,.]|Empty = )/;
// Fix round 2 (L1): only "Off: ..." and "Off (default): ..." say what off costs; "Off by default, like ...", "Off in
// lite" and "Off also hides those." are not that, and stay behind the "?".
const HELP_OFF = /^Off(?::| \()/;
const SHORT_MAX = 160; // characters of the short line in sight (BOARD-SETTINGS-UX-1)
function splitHelp(text, keepOff = false) {
  const s = String(text ?? '').trim();
  const parts = s.split(/(?<=[.!?])\s+(?=[A-Z"'(`])/);
  let first = parts.findIndex((p) => !HELP_NOTE.test(p));
  if (first < 0) first = 0;
  const others = parts.filter((_, i) => i !== first);
  const off = keepOff ? others.filter((p) => HELP_OFF.test(p) && !HELP_NOTE.test(p)) : [];
  const short = parts[first] ?? '';
  const rest = others.filter((p) => !off.includes(p)).join(' ');
  // BOARD-SETTINGS-UX-1: a first sentence over SHORT_MAX characters is cut at a word with " …"; the whole sentence
  // then opens the "?" fold, so the line stays one short line and no word is lost.
  if (short.length <= SHORT_MAX) return { short, off: off.join(' '), rest };
  const cut = short.slice(0, SHORT_MAX);
  return { short: `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1)).replace(/[,;:]$/, '')} …`, off: off.join(' '), rest: [short, rest].filter(Boolean).join(' ') };
}

/** The rows whose "?" is open, so a redraw after a save keeps them open (this page view only). */
const helpOpen = new Set();

/**
 * SU-2 (UX user stories, recommendation 5): a "?" button with aria-expanded and aria-controls, opening an inline region
 * under the row (no hover tooltip, so keyboard, touch and screen readers reach it). Returns { button, region }; the
 * region holds the rest of the explanation, the values and where it is saved. Friction: none; one click more to read
 * the long text, while the short line, the marks (Weakened, No effect now) and the control stay in sight. No setting: the help is the same for
 * everyone and costs no tokens.
 */
// BOARD-SETTINGS-UX-1: nothing to fold gives { button: null, region: null }, so a row with no more help has no "?" and
// no empty fold. Escape in the open region (or on its button) closes it and puts focus on the "?", as a toggletip does;
// it is stopped there, so the same Escape does not also close the panel. On a closed region Escape goes on as before.
function helpToggle(id, title, content) {
  const parts = [content].flat(Infinity).filter((x) => x != null && x !== false && x !== '');
  if (!parts.length) return { button: null, region: null };
  const regionId = `${id}-more`;
  const open = helpOpen.has(regionId);
  const region = el('div', { id: regionId, class: 'registry-more', hidden: !open }, parts);
  const escape = (e) => {
    if (e.key !== 'Escape' || region.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    region.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    helpOpen.delete(regionId);
    button.focus();
  };
  region.addEventListener('keydown', escape);
  const button = el('button', {
    type: 'button',
    class: 'button-icon registry-help-toggle',
    'aria-expanded': open ? 'true' : 'false',
    'aria-controls': regionId,
    // L3: the board's wording for a "?" ("Help for Decisions", menus.js roomHelp), the title's own case, and the
    // visible "?" first so a voice command that says what it sees reaches it.
    'aria-label': `? Help for ${title}`,
    text: '?',
    onclick: () => {
      const now = region.hidden;
      region.hidden = !now;
      button.setAttribute('aria-expanded', now ? 'true' : 'false');
      if (now) helpOpen.add(regionId);
      else helpOpen.delete(regionId);
    },
    onkeydown: escape,
  });
  return { button, region };
}

/**
 * BOARD-SETTINGS-UX-1: an own section's help (Guidance, Checks, Helper agents, Auto-accept) as one short line in sight
 * and the rest under a "?" by the title (helpToggle, splitHelp). Returns { head, short, region }: head is the title
 * with the "?" (or the title alone when there is no rest), short the line with `shortId` (aria-describedby points to
 * it), region the fold (null when empty). No word of the text is dropped: short and rest are the whole text.
 */
function sectionHelp(id, titleId, title, text, shortId = `${id}-help`) {
  const help = splitHelp(text);
  const more = helpToggle(id, title, help.rest ? el('p', { class: 'setting-explanation', text: help.rest }) : null);
  const h3 = el('h3', { id: titleId, class: 'setting-title', text: title });
  return {
    head: more.button ? el('div', { class: 'registry-head settings-section-head' }, h3, more.button) : h3,
    short: el('p', { id: shortId, class: 'setting-explanation', text: help.short }),
    region: more.region,
  };
}

/**
 * SU-2 (recommendation 9, read part): a list row's entries, one per line, and where to change them: the command that
 * writes it when there is one (copyable), else the file and the key. The board does not write lists (see the owner
 * question in the SU-2 report); it shows them so the row is never only "Edit queue.config.json".
 */
const LIST_COMMANDS = {
  'gates.quick': 'ravenseat kickstart gates --apply',
  'gates.full': 'ravenseat kickstart gates --apply',
  'review.packs': 'ravenseat checks packs --apply',
};
const LIST_FIRST = 5;

/**
 * One entry as { name, code }: a text as it is; an object as its name and its command, without a name its first text
 * field, and without any text its JSON.
 */
function listEntry(x) {
  if (x === null || typeof x !== 'object') return { name: null, code: String(x) };
  const text = (v) => (typeof v === 'string' && v.trim() ? v : null);
  const command = [x.command, x.cmd].map((v) => text(Array.isArray(v) ? v.join(' ') : v)).find(Boolean);
  const name = text(x.name) ?? Object.values(x).find(text) ?? null;
  if (command) return { name: name === command ? null : name, code: command };
  return name ? { name, code: null } : { name: null, code: JSON.stringify(x) };
}

/** A list setting: the first five entries and "Show all N" (longList). It only shows them; r.value is never changed. */
function listEntries(r) {
  const list = Array.isArray(r.value) ? r.value : [];
  const where = r.store === 'queue' ? 'queue.json' : 'queue.config.json';
  return el(
    'div',
    { class: 'registry-list' },
    list.length
      ? longList({
          key: `setting:${r.key}`,
          label: `${r.title}: ${list.length} ${list.length === 1 ? 'entry' : 'entries'}`,
          first: LIST_FIRST,
          rows: list.map((x, i) => ({ i, ...listEntry(x) })),
          rowKey: (x) => String(x.i),
          row: (x) => [x.name, x.name && x.code ? ' ' : null, x.code ? el('code', { text: x.code }) : null],
        })
      : el('p', { class: 'setting-meta', text: 'No entries.' }),
    LIST_COMMANDS[r.key]
      ? el('p', { class: 'setting-meta' }, 'Set it with this command: ', cliChip(LIST_COMMANDS[r.key]))
      : el('p', { class: 'setting-meta' }, `Change it in ${where}, key `, el('code', { text: r.key }), list.some((x) => typeof x === 'object') ? '.' : ', one string per entry.'),
  );
}

// ---- BOARD-SETTINGS-TIPS-1 (owner 19.12): tooltips, wide choice lists and switches that keep their pill shape ----
// The styles are set through the element's style object (CSSOM), which the board's style-src 'self' policy allows (an
// inline style attribute it refuses); the sizes are the ones board.css gives input.switch and the controls.

/** board/tips.js TIP_MAX: a tip longer than this belongs in a toggletip. */
const SETTING_TIP_MAX = 200;

/** Puts `tip` on `node` as data-tip (the shared tooltip engine, board/tips.js); nothing without a node or a text. */
function tipOn(node, tip) {
  if (node && tip) node.setAttribute('data-tip', tip);
  return node;
}

/**
 * The tip of a choice list: the chosen option's words first, never cut, then the row's tip when both fit in
 * SETTING_TIP_MAX. A long option text the column cannot show is always readable here.
 */
function selectTipText(select, tip = '') {
  const chosen = select.options?.[select.selectedIndex]?.textContent ?? '';
  const now = chosen ? `Now: ${chosen}.` : '';
  const both = [now, tip ?? ''].filter(Boolean).join(' ');
  return both.length <= SETTING_TIP_MAX ? both : now || String(tip ?? '');
}

/**
 * Owner 19.12 ("Bredere valg bokser ... Nå forsvinner teksten"): a choice list takes the whole width of its row's
 * control column (board.css gave every control 140 px, which cut Project and Git mode words). Its tip names the
 * chosen words (selectTipText) and follows a change.
 */
function wideSelect(select, tip = '') {
  if (!select) return select;
  select.style.setProperty('width', '100%');
  select.style.setProperty('min-width', '0');
  select.style.setProperty('max-width', '100%');
  select.style.setProperty('flex', '1 1 0%');
  const set = () => select.setAttribute('data-tip', selectTipText(select, tip));
  set();
  select.addEventListener('change', set);
  return select;
}

/**
 * Owner 19.12 ("Logo og mascot slider er en sirkel"): `.setting-control input` gives every input in a control row a
 * 44 px minimum height, so a switch there (Logo and mascot) grew as tall as it is wide, a circle. A switch keeps
 * input.switch's own 44 x 24 px and sits in the middle of its row, whatever the row holds.
 */
function pillSwitch(input) {
  for (const [k, v] of [
    ['width', '44px'],
    ['min-width', '44px'],
    ['height', '24px'],
    ['min-height', '24px'],
    ['padding', '0'],
    ['flex', 'none'],
    ['align-self', 'center'],
  ])
    input.style.setProperty(k, v);
  return input;
}

/**
 * The Logo and mascot row (mascotRow): the logo or mascot switch on its own line and the speech choice under it at the
 * full width of the row, so neither the tall list nor the switch squeezes the other.
 */
function mascotShape(row) {
  const speech = row?.querySelector?.('#mascot-speech');
  if (!speech) return row;
  row.style.setProperty('flex-wrap', 'wrap');
  wideSelect(speech, 'How often the mascot talks.');
  speech.style.setProperty('flex', '1 1 100%');
  return row;
}

/**
 * Every switch in `root` keeps its pill shape, a control row may shrink so its choice list fits (min-width 0), every
 * choice list in a control row is wide, and the Logo and mascot row puts its speech choice on a line of its own.
 */
function settingsShape(root) {
  if (!root?.querySelectorAll) return root;
  for (const s of root.querySelectorAll('input.switch')) pillSwitch(s);
  for (const c of root.querySelectorAll('.setting-control')) c.style.setProperty('min-width', '0');
  for (const c of root.querySelectorAll('#setting-mascot .setting-control')) mascotShape(c);
  for (const s of root.querySelectorAll('.setting-control select:not([data-tip])')) wideSelect(s);
  return root;
}

/**
 * The control of a row with edit "set" and no own section: a switch for on/off, a choice list, or a text field with Save.
 * All go to /api/setting (= `ravenseat settings set`). A weaker option does not change anything by itself: the control is
 * put back at once and the warning dialog opens; only a completed slide sends the change with confirm: 'weaken'.
 */
function registryControl(r, id, send) {
  const described = { 'aria-describedby': `${id}-help` };
  if (r.type === 'onoff') {
    const box = el('input', { id, type: 'checkbox', role: 'switch', class: 'switch', checked: r.value === true, 'data-tip': r.tip || null, ...described });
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
    return el('div', { class: 'setting-control' }, wideSelect(select, r.tip));
  }
  const input = el('input', {
    id,
    type: 'text',
    value: r.value == null ? '' : String(r.value),
    inputmode: r.type === 'integer' || r.type === 'number' ? 'numeric' : null,
    autocomplete: 'off',
    'data-tip': r.tip || null,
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
 * change with confirm: 'weaken'. The row's control and its Reset (SU-1 item 1) both go through here. `saved`: run after a
 * save, before Settings is read again (the board's state, for a setting it shows outside Settings).
 */
function settingSender(r, id, error, saved = null) {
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
      await saved?.();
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
          'data-tip': o.row?.tip || null,
        });
  // BOARD-SETTINGS-TIPS-1: an on/off limit (Night run) is a choice list: as wide as the row, its words in the tip.
  if (f.type === 'onoff') wideSelect(control, o.row?.tip);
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
  // UXD-1: an on/off select (Night run) saves on change, like the other selects in the gear; Save stays for the keyboard.
  if (f.type === 'onoff') control.addEventListener('change', () => saveLimit(f, control.value, error));
  // SU-1 item 1: a limit drawn from its registry row (o.row) says its default once while unchanged; changed, it says
  // what it is now and gets the changed line with Reset, which saves through the limit's own path (/api/limit).
  const changed = o.row?.changed === true;
  const meta = [
    !o.row || changed ? `now: ${f.val}` : null,
    !changed ? `default: ${f.standard}` : null,
    // SAVER_MODE: the recommended ceiling that keeps the weekly quota from running out early.
    f.saverMode ? `recommended: at most ${f.saverMode}` : null,
    // BOARD-SETTINGS-SPEED-2: its own span, which statsLanded fills in when ?part=stats comes.
    f.name === 'dailyBudget' ? el('span', { 'data-part': 'usage-today', text: usageTodayText(d) }) : null,
    f.name === 'nightRun' && d.night?.stop ? 'night pause now' : null,
    o.storeText ?? null,
  ]
    .filter(Boolean)
    .flatMap((x, i) => (i ? [' · ', x] : [x]));
  // SU-2: a limit drawn from its registry row gets the short line and the "?" like every other row (its meta line, with
  // the recommended ceiling and today's use, stays in sight); an older server's plain field keeps its whole text.
  // BOARD-SETTINGS-UX-1: the meta line (now, default, recommended, used today, where it is saved) folds in with the rest.
  const help = o.row ? splitHelp(f.explanation) : { short: f.explanation, rest: '' };
  const metaLine = el('p', { class: 'setting-meta' }, ...meta);
  const more = o.row
    ? helpToggle(id, f.title, [help.rest ? el('p', { class: 'setting-explanation', text: help.rest }) : null, metaLine])
    : null;
  return el(
    'div',
    { id: o.rowId ?? null, class: `setting-field${o.rowId ? ' registry-field' : ''}`, 'data-key': o.rowId ? `limits.${f.name}` : null },
    limitHead(id, f.title, o.row?.tip, o.badges ?? null, more?.button ?? null),
    el('p', { id: `${id}-help`, class: 'setting-explanation', text: help.short }),
    more?.region ?? null,
    el('div', { class: 'setting-control' }, control, save),
    changed ? changedLine(o.row, (text) => saveLimit(f, text, error)) : null,
    o.row ? null : metaLine,
    error,
  );
}

/**
 * The head of a limit field: its label, its badges and its "?" help toggle. The toggle shows whenever the row has one,
 * with or without badges (audit 19.12: the four base limits on Run & Cost have no badges, and their "?" with the help
 * and the meta line, used today, recommended, default, night pause now, could never be opened). No badges and no
 * toggle: the plain label, as an older server's field always had.
 */
function limitHead(id, title, tip, badges, button) {
  const label = el('label', { for: id, text: title, 'data-tip': tip || null });
  if (!badges && !button) return label;
  return el('div', { class: 'registry-head' }, label, badges, tipOn(button, tip));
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
  // only a completed slide saves the rules with it on. UXD-1: switching it off strengthens the guard, so it saves at
  // once, with no dialog and no Save click.
  const row = registryRow(d, 'proposals.autoAccept.enabled');
  enabled.addEventListener('change', async () => {
    if (!enabled.checked) {
      saveAutoAccept({ enabled, classes, maxEstimate, maxValue }, error);
      return;
    }
    if (!row?.confirmFor?.includes('on')) return;
    enabled.checked = false;
    if (!(await confirmWeaken(row, 'on'))) return;
    enabled.checked = true;
    rules.open = true;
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
  // UXD-5: the rules fold while the switch is off (they do nothing then); open while it is on. A link to one of them
  // (focusSetting) opens the fold.
  const rules = el(
    'details',
    { id: 'aa-rules', class: 'settings-fold aa-rules', open: !!r.enabled },
    el('summary', { text: 'Rules: classes, max estimate and max value' }),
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
  );
  const log = Array.isArray(a.log) ? a.log : [];
  const help = sectionHelp(
    'aa',
    'setting-auto-accept',
    'Auto-accept proposals',
    'Proposals from agents that fit these rules are approved by the queue itself (when added, and at the ' +
      'orchestrator pulse) and logged below, where you can undo them. Empty max = no cap. Never D or D+, never a ' +
      'task waiting on you, with a legal or owner label, a plan entry with open legal points, or protected paths, ' +
      'whatever is set here.',
  );
  return el(
    'section',
    { class: 'setting auto-accept', 'aria-labelledby': 'setting-auto-accept' },
    help.head,
    help.short,
    help.region,
    el(
      'div',
      { class: 'setting-field' },
      el(
        'div',
        { class: 'helper-head' },
        enabled,
        el('label', { for: 'aa-enabled', text: 'Auto-accept proposals' }),
      ),
      rules,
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
  // Empty = no cap (null). Text that is no number stops here: JSON would turn NaN into null, which removes the cap.
  // The server checks the number itself (whole, and in range).
  const num = (s, title) => {
    const v = String(s ?? '').trim();
    if (v === '') return null;
    if (!Number.isFinite(Number(v)))
      throw new Error(`${title}: "${v}" is not a number. Write a whole number, or leave it empty for no cap. Nothing was saved.`);
    return Number(v);
  };
  try {
    const answer = await writeWithWeaken(
      '/api/proposals',
      {
        enabled: c.enabled.checked,
        classes: c.classes.filter((b) => b.checked).map((b) => b.value),
        maxEstimateMin: num(c.maxEstimate.value, 'Max estimate (minutes)'),
        maxValue: num(c.maxValue.value, 'Max value (1-10)'),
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
    // Nothing was saved, so the switch shows what is stored.
    c.enabled.checked = registryRow(t.setting, 'proposals.autoAccept.enabled')?.value === true;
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

async function saveLimit(f, val, errorEl, extra = null) {
  errorEl.hidden = true;
  const body = { name: f.name, val: String(val).trim(), ...(extra ?? {}) };
  try {
    const answer = await writeWithGuard('/api/limit', body);
    if (!answer) return; // aborted
    messageWithInfo(`${f.title}: saved`, answer);
    await getSettings();
    update(true);
  } catch (e) {
    // The message from queue.mjs (or the guard rules) is shown by the field.
    errorEl.textContent = e.message;
    errorEl.hidden = false;
    // LIM-BELOW (PL-FINDING-19): a slot limit below what is in use now is refused (LIM-1). The refusal stays in sight
    // and one button sets it anyway (`ravenseat limit <name> <value> --below-use`). Guard warnings the owner already
    // confirmed for this value are not asked again.
    if (e.status === 409 && e.answer?.belowUse && !extra?.belowUse) {
      const again = el('button', {
        type: 'button',
        class: 'button button-muted limit-below-use',
        text: 'Set it anyway',
        'aria-label': `Set it anyway: ${f.title.toLowerCase()} to ${body.val}`,
        onclick: () => saveLimit(f, body.val, errorEl, { belowUse: true, ...(e.answer.guardConfirmed ? { confirm: true } : {}) }),
      });
      errorEl.append(' ', again);
      again.focus();
    }
  }
}

/** `stats`: the Settings answer's stats part (BOARD-SETTINGS-SPEED-2): pending or failed, the model line says so. */
function setupFacts(o, stats) {
  const orch = o.orchestrator ?? {};
  const orchestrator = orch.updated
    ? `${orch.session ?? '?'}: ${orch.active ? 'active' : (orch.reason ?? 'not active')}, last pulse ${age(orch.updated)} ago` +
      (orch.event ? ` (${orch.event})` : '')
    : 'no marker (no orchestrator has reported in)';
  const model = stats?.pending
    ? 'loading …'
    : stats?.error
      ? `could not read it (${stats.error})`
      : (o.models?.length ? o.models.map((m) => `${m.model} (${m.count})`).join(', ') : 'not logged yet') + statsMark(stats);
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
  // HOOKS-3B: the project's own hooks that may approve (data/setup.mjs userHookPowers); no row when none may.
  if (o.userHookPowers) rows.push(...facts('Your hooks that can approve', o.userHookPowers));
  return rows;
}
