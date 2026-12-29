// =============================================================
// safety.js: the "Safety options" page (SEC-EASE-4, owner 17.12: "hidden options with a list linked in the board").
//
// Why: SEC-EASE-1 to 3 turned several security stops into hidden options (internal settings rows that are not listed
// in Settings). A stricter user must still find them, so this page lists every guard setting of the registry in one
// place: its name, what it guards against, the value now, the default and the command that changes it. Settings has one
// link to it (safetyLink, drawn under the Settings tabs).
//
// The rows come from GET /api/settings, the same answer Settings reads: the public registry rows by category and the
// internal ones (registry.internal). A guard is a row with a `protects` text or a value that weakens it (`canWeaken`);
// nothing is kept by hand here except the category titles, which a test locks to lib/settingsRegistry.js CATEGORIES.
//
// Read only: the page makes one GET and has no switch or field; a change is the printed `ravenseat settings set`
// command, which keeps its own weakening rule (the warning and --i-understand). Friction: none, it only shows.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md): they share the page's global scope and
// load in order. Code that runs while this script loads defines names only; el, icon, api, panel, t, showPanel,
// closePanel and openSettings are used when the page opens. The pure part (safetyRows, safetyCommand) is also
// exported for Node, so tests/orchestrator/lib/__tests__/boardSafety.test.ts checks it against the real registry.
// =============================================================
'use strict';

/** The registry's category titles in its order (lib/settingsRegistry.js CATEGORIES; the test keeps them equal). */
const SAFETY_CATEGORIES = [
  { id: 'project', title: 'Project and git' },
  { id: 'limits', title: 'Limits and cost' },
  { id: 'load', title: 'Machine load' },
  { id: 'gates', title: 'Gates' },
  { id: 'tests', title: 'Tests and evidence' },
  { id: 'learning', title: 'Checks tab and learning' },
  { id: 'files', title: 'File and read guards' },
  { id: 'guards', title: 'Command and secret guards' },
  { id: 'permissions', title: 'Permission prompts' },
  { id: 'push', title: 'Merge and push' },
  { id: 'private', title: 'Private and sharing' },
  { id: 'review', title: 'Review and agents' },
  { id: 'scope', title: 'Scope and catalog' },
  { id: 'board', title: 'Board and advice' },
  { id: 'cloud', title: 'Cloud' },
  { id: 'plans', title: 'Plans and focus' },
  { id: 'history', title: 'History and storage' },
];

/** The explanation of an always-on row ends with this (lib/settings/guards.js ALWAYS_ON_TEXT). */
const SAFETY_ALWAYS_ON = /Always on: the code ignores an off value/;

/** True for a registry row that is a guard: it says what it protects against, or a value can weaken it. */
function isSafetyRow(r) {
  return !!r && typeof r.key === 'string' && (!!r.protects || r.canWeaken === true);
}

/**
 * How the row is changed, as text: the `settings set` command with its values for a row a command writes, the file for
 * a list or an object, and null for a read-only row (an always-on guard).
 */
function safetyCommand(r) {
  if (r.key === 'approvals.overrideWord') return 'Change it in Settings on this board'; // no command changes it
  if (r.edit === 'set') {
    const values = Array.isArray(r.options) && r.options.length ? `<${r.options.join('|')}>` : '<value>';
    return `ravenseat settings set ${r.key} ${values}`;
  }
  if (r.edit === 'file') return `Edit ${r.key} in ${r.store === 'queue' ? 'queue.json' : 'queue.config.json'}`;
  return null;
}

/**
 * The page's data from an /api/settings answer: { groups: [{ id, title, rows }], total, changed } or { error } when the
 * answer has no registry (an error, or an older server). Each row: key, title, protects, valueText, standardText,
 * changed, weakened, alwaysOn, internal and command. Groups in the registry's order, rows in their order within it;
 * a public row and an internal row with the same key count once.
 */
function safetyRows(answer) {
  if (!answer || answer.error) return { error: answer?.error ?? 'No answer from the board server.' };
  const reg = answer.registry;
  if (!reg || !Array.isArray(reg.categories))
    return { error: 'This board server sends no settings registry. Update Ravenseat and reload the board.' };
  const seen = new Set();
  const all = [];
  const take = (r, internal) => {
    if (!isSafetyRow(r) || seen.has(r.key)) return;
    seen.add(r.key);
    all.push({
      key: r.key,
      title: r.title ?? r.key,
      category: r.category,
      protects: r.protects ?? null,
      valueText: r.valueText ?? String(r.value ?? ''),
      standardText: r.standardText ?? String(r.standard ?? ''),
      changed: r.changed === true,
      weakened: r.weakened === true,
      alwaysOn: r.edit === 'read' && SAFETY_ALWAYS_ON.test(String(r.explanation ?? '')),
      internal,
      command: safetyCommand(r),
    });
  };
  for (const c of reg.categories) for (const r of c.rows ?? []) take({ ...r, category: r.category ?? c.id }, false);
  for (const r of Array.isArray(reg.internal) ? reg.internal : []) take(r, true);
  const known = SAFETY_CATEGORIES.map((c) => c.id);
  const extra = [...new Set(all.map((r) => r.category).filter((id) => !known.includes(id)))];
  const titles = [...SAFETY_CATEGORIES, ...extra.map((id) => ({ id, title: String(id ?? 'Other') }))];
  const groups = titles
    .map((c) => ({ id: c.id, title: c.title, rows: all.filter((r) => r.category === c.id) }))
    .filter((g) => g.rows.length);
  return { groups, total: all.length, changed: all.filter((r) => r.changed).length };
}

// ---- Drawing (the browser only) ----
/** The page's state: null while closed, { loading } while fetching, then the /api/settings answer. */
let safetyState = null;

/** The one link in Settings (settingsLinks, under the tabs): opens this page. */
function safetyLink() {
  return el(
    'p',
    { class: 'safety-link' },
    el('a', {
      href: '#safety',
      id: 'settings-open-safety',
      text: 'Safety options: every guard and how to change it',
      onclick: (e) => {
        e.preventDefault();
        openSafety();
      },
    }),
  );
}

/** Opens the page in the side panel and fetches the settings (one GET; nothing is written). */
async function openSafety() {
  t.selected = null;
  t.setting = null;
  t.help = true; // the panel shows a page that is not a card or Settings, like the help (Esc and the keys close it)
  safetyState = { loading: true };
  showPanel();
  panel.scrollTop = 0;
  drawSafety();
  panel.querySelector('.button-icon')?.focus();
  let answer;
  try {
    answer = await api('/api/settings');
  } catch (e) {
    answer = { error: e?.message ?? 'unknown error' };
  }
  if (safetyState === null || panel.hidden) return; // closed meanwhile
  safetyState = answer;
  if (panel.querySelector('[data-safety]')) drawSafety();
}

/** One guard row: name and key, what it guards, the value now and the default, and how to change it. */
function safetyRowView(r) {
  const marks = [
    r.weakened ? el('span', { class: 'badge tone-bad', text: 'Weakened' }) : null,
    r.changed && !r.weakened ? el('span', { class: 'badge', text: 'Changed' }) : null,
    r.alwaysOn ? el('span', { class: 'badge', text: 'Always on' }) : null,
    r.internal ? el('span', { class: 'badge', text: 'Hidden option' }) : null,
  ].filter(Boolean);
  return el(
    'div',
    { class: 'setting-field safety-row', 'data-key': r.key },
    el('p', { class: 'safety-name' }, el('strong', { text: r.title }), ' ', el('code', { text: r.key }), marks.length ? ' ' : null, marks),
    el('p', { class: 'setting-explanation', text: r.protects ? `Guards against: ${r.protects}` : 'Guards against: (no text in the registry)' }),
    el('p', { class: 'setting-meta', text: `Now: ${r.valueText}. Default: ${r.standardText}.` }),
    el(
      'p',
      { class: 'setting-meta' },
      r.command ? ['Change: ', el('code', { text: r.command })] : 'Always on in the code; there is no setting to change it.',
    ),
  );
}

/**
 * "Back to Settings": opens Settings with focus on the Safety link that opened this page (as backToSettings in menus.js
 * does for the help's own button). The link is drawn while Settings load too, and again once they are drawn.
 */
async function safetyBack() {
  safetyState = null;
  const loading = openSettings();
  document.getElementById('settings-open-safety')?.focus();
  await loading;
  if (t.setting && !panel.contains(document.activeElement)) document.getElementById('settings-open-safety')?.focus();
}

function drawSafety() {
  const d = safetyState;
  const back = typeof openSettings === 'function'
    ? el('button', { type: 'button', class: 'button button-outline help-back', onclick: safetyBack }, icon('back'), 'Back to Settings')
    : null;
  const header = el(
    'div',
    { class: 'panel-header', 'data-safety': '' },
    back,
    el('div', null, el('h2', { id: 'panel-title', text: 'Safety options' })),
    el('button', { type: 'button', class: 'button-icon', 'aria-label': 'Close', onclick: closePanel }, icon('close')),
  );
  const intro = el('p', {
    class: 'setting-meta',
    text:
      'Every guard setting, also the hidden ones that Settings does not list. This page changes nothing: ' +
      // cicd-RV76 (SEC-EASE-4 review design L3): there is no copy button, so the text no longer promises one.
      'each guard shows the command that changes it, to run in a terminal; one that weakens a guard asks you to confirm.',
  });
  let body;
  if (!d || d.loading) body = el('p', { class: 'empty', role: 'status', text: 'Fetching the guard settings …' });
  else {
    const v = safetyRows(d);
    if (v.error) body = el('p', { class: 'empty', role: 'alert', text: `Could not read the guard settings: ${v.error}` });
    else if (!v.total) body = el('p', { class: 'empty', text: 'No guard settings were found in the registry.' });
    else
      body = [
        el('p', {
          class: 'setting-meta',
          text: `${v.total} guard settings, ${v.changed ? `${v.changed} changed from the default` : 'all at their default'}.`,
        }),
        v.groups.map((g) =>
          el(
            'section',
            { class: 'setting', 'aria-labelledby': `safety-cat-${g.id}`, 'data-category': g.id },
            el('h3', { id: `safety-cat-${g.id}`, class: 'setting-title', text: `${g.title} (${g.rows.length})` }),
            g.rows.map(safetyRowView),
          ),
        ),
      ];
  }
  panel.replaceChildren(header, intro, ...[body].flat(2));
}

// Node (tests): the pure part only. In the browser `module` does not exist and this is skipped.
if (typeof module !== 'undefined' && module.exports)
  module.exports = { SAFETY_CATEGORIES, isSafetyRow, safetyCommand, safetyRows };
