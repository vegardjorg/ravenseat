// =============================================================
// projectsGlance.js: the small "Other projects" list (PROJECTS-GLANCE-1): what waits on you in your other projects.
//
// Settings has one link to it (otherProjectsLink, beside Safety options), drawn only when another project on this machine
// has written its summary. The list opens in the side panel: name, how many questions wait and since when, last seen, the
// folder and the command that opens that project's board, to copy. The longest waiting comes first (the server sorts).
//
// Read only: the rows come with the state (lib/projectsGlance.js readOthers through queue-board/data/state.mjs), and
// nothing here asks a server, opens another board or changes a project. Copy is the only button on a row.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md): they share the page's global scope and
// load in order. el, icon, age, panel, t, showPanel, closePanel, openSettings and checksCopy are used when it is drawn.
// Tested in tests/orchestrator/lib/__tests__/queueBoardTips.test.ts.
// =============================================================
'use strict';

/** The rows of the state the page has, [] when there are none. */
const otherProjects = () => (Array.isArray(t.data?.otherProjects) ? t.data.otherProjects : []);

/** The link in Settings (settingsLinks, under the tabs), or null when no other project has a summary. */
function otherProjectsLink() {
  const rows = otherProjects();
  if (!rows.length) return null;
  const waiting = rows.filter((r) => r.waiting).length;
  return el(
    'p',
    null,
    el('a', {
      href: '#other-projects',
      id: 'settings-open-projects',
      text: waiting ? `Other projects: ${waiting} waiting on you` : 'Other projects',
      onclick: (e) => {
        e.preventDefault();
        openOtherProjects();
      },
    }),
  );
}

/** Opens the list in the side panel. */
function openOtherProjects() {
  t.selected = null;
  t.setting = null;
  t.help = true; // a page that is not a card or Settings, like the help (Esc and the keys close it)
  showPanel();
  panel.scrollTop = 0;
  drawOtherProjects();
  panel.querySelector('.panel-header .button-icon')?.focus();
}

/** "Back to Settings", with focus on the link that opened the list (as safetyBack in safety.js). */
async function otherProjectsBack() {
  const loading = openSettings();
  document.getElementById('settings-open-projects')?.focus();
  await loading;
  if (t.setting && !panel.contains(document.activeElement)) document.getElementById('settings-open-projects')?.focus();
}

/** One project: the name and what waits, last seen, then the folder and the command. */
function otherProjectRow(r) {
  const waits = r.waiting ? `${r.waiting} waiting${r.since ? ` for ${age(r.since)}` : ''}` : 'Nothing waiting';
  const facts = [`Last seen ${age(r.written)} ago`, `${r.running} running`, r.stopped ? 'stopped' : null].filter(Boolean).join(' · ');
  return el(
    'li',
    { class: 'other-project' },
    el(
      'p',
      { class: 'other-project-head' },
      el('strong', { text: r.name }),
      el('span', { class: r.waiting ? 'other-project-waits' : 'other-project-quiet', text: waits }),
      r.active ? null : el('span', { class: 'badge', text: r.gone ? 'Not active: the folder is gone' : 'Not active' }),
    ),
    el('p', { class: 'setting-meta', text: facts }),
    el('p', { class: 'setting-meta other-project-folder' }, el('code', { text: r.folder })),
    r.gone ? null : el('p', { class: 'setting-meta' }, el('code', { text: r.command }), ' ', checksCopy(r.command, true)),
  );
}

function drawOtherProjects() {
  const rows = otherProjects();
  panel.replaceChildren(
    el(
      'div',
      { class: 'panel-header' },
      el('button', { type: 'button', class: 'button button-outline help-back', onclick: otherProjectsBack }, icon('back'), 'Back to Settings'),
      el('div', null, el('h2', { id: 'panel-title', text: 'Other projects' })),
      el('button', { type: 'button', class: 'button-icon', 'aria-label': 'Close', onclick: closePanel }, icon('close')),
    ),
    el('p', {
      class: 'setting-meta',
      text: 'What waits on you in your other projects on this machine, the longest waiting first. To answer, run the command in that project\'s folder.',
    }),
    rows.length
      ? el('ul', { class: 'other-projects' }, rows.map(otherProjectRow))
      : el('p', { class: 'empty', text: 'No other project has written a summary.' }),
  );
}
