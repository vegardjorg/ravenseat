// =============================================================
// backup.js: the section Backup in Settings (Git & Push): on or off, where to, how often, how the last one went, Back up
// now, and the command that brings it back on a new computer.
//
// Everything shown comes with the state (t.data.backup, queue-board/data/backup.mjs). Every button runs the terminal's own
// `ravenseat backup` command, which holds the rules and says why it refuses. Turning it on or moving it is two presses: the
// first gives the command's explanation, the second is the yes to exactly that.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them.
// =============================================================
'use strict';

const BACKUP_WHAT =
  "Keeps a copy of the queue's data in a private repo or a folder of your own. A lost computer then does not take the queue with it. " +
  'The time log, the keys and private paths never go in, and keys found in the files are masked in the copy.';
/** What the status line says while a command runs, by its button. */
const BACKUP_WAIT = {
  ask: 'Looking at the address.',
  yes: 'Turning it on and taking the first backup. This can take a few minutes.',
  now: 'Backing up. This can take a few minutes.',
  off: 'Turning the backup off.',
  hours: 'Saving the hours.',
};
/** How many files left out are named. */
const BACKUP_LEFT_MAX = 5;

/**
 * What the owner has typed and been told, kept here so a poll or a redraw of Settings never takes it away. address and
 * hours: null until typed. pending: { address, create, explain }, what a yes is a yes to. error: { at, text }, `at` the
 * field or buttons it stands in.
 */
const backupUi = { address: null, hours: null, create: false, pending: null, error: null, said: '', busy: false };
/** What the body was last drawn from, so a poll without news draws nothing. Not what is typed: the fields hold that already. */
let backupDrawn = '';
const backupKey = () => JSON.stringify([t.data.backup, { ...backupUi, address: null, hours: null, create: null }, demoOn()]);

// ---- What is said, as text ----
const backupSentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);
const backupHours = (n) => (n === 1 ? 'every hour' : `every ${n} hours`);

/** When the next try is. One that is due starts at the board's next look, once a minute. */
function backupNext(v) {
  const at = Date.parse(v.nextTry ?? '');
  return Number.isFinite(at) && at > Date.now() ? localTime(v.nextTry) : 'within a minute';
}

/** How the last backup went, as sentences. */
function backupResult(v) {
  if (v.error) return `Not known: ${backupSentence(v.error)}`;
  if (v.failure) return `Failed ${localTime(v.lastTry)}: ${backupSentence(v.failure.text)}${v.on ? ` It is tried again ${backupNext(v)}.` : ''}`;
  if (!v.lastSuccess) return 'No backup yet.';
  const more = v.leftOut.length - BACKUP_LEFT_MAX;
  const went = v.leftOut.length
    ? `Not complete. Left out: ${v.leftOut.slice(0, BACKUP_LEFT_MAX).map((x) => `${x.file} (${x.why})`).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`
    : v.result === 'unchanged' ? 'Went well: nothing had changed since the one before.' : `Went well: ${v.files ?? 0} files.`;
  const masked = v.masked.length;
  return masked ? `${went} Keys were masked in ${masked} ${masked === 1 ? 'file' : 'files'}.` : went;
}

function backupFacts(v) {
  const rows = [
    ['Status', el('span', { class: `badge ${v.on ? 'tone-ok' : 'tone-warn'}`, text: v.on ? 'On' : 'Off' })],
    v.remote ? [v.on ? 'Where to' : 'Last sent to', v.remote] : null,
    v.on ? ['How often', `${backupHours(v.everyHours).replace(/^e/, 'E')}, when something has changed`] : null,
    v.on || v.lastSuccess ? ['Last good backup', v.lastSuccess ? localTime(v.lastSuccess) : 'None yet'] : null,
    v.on || v.lastTry || v.error ? ['How it went', backupResult(v)] : null,
    v.on && !v.failure ? ['Next', v.running ? 'Running now' : `${backupNext(v).replace(/^w/, 'W')}, when something has changed`] : null,
    v.on && v.failure && v.running ? ['Next', 'Running now'] : null,
    v.size ? ['Size', `${v.size}${v.large ? ', which is large for a repo: a new one starts small again' : ''}`] : null,
  ];
  return el('dl', { class: 'facts' }, rows.filter(Boolean).map(([name, value]) => [el('dt', { text: name }), el('dd', null, value)]));
}

// ---- The section ----
/** The section in Settings, or null when the server sends no state for it. */
function backupSection() {
  if (!t.data?.backup) return null;
  const help = sectionHelp('setting-backup', 'setting-backup-title', 'Backup', BACKUP_WHAT);
  return el(
    'section',
    { id: 'setting-backup', class: 'setting', 'aria-labelledby': 'setting-backup-title', 'data-part': 'backup' },
    help.head,
    help.short,
    help.region,
    demoOn() ? el('p', { class: 'setting-meta', text: CLIENT_DEMO_TEXT }) : null,
    // Outside the body, so it stays the same element: a screen reader reads a change in it.
    el('p', { id: 'backup-said', class: 'setting-explanation', role: 'status', text: backupUi.said }),
    backupBody(),
  );
}

function backupBody() {
  const v = t.data.backup;
  backupDrawn = backupKey();
  return el(
    'div',
    { id: 'backup-body' },
    v.problem ? el('p', { class: 'setting-error', text: backupSentence(v.problem) }) : null,
    v.on ? null : el('p', { class: 'setting-explanation', text: 'What goes in: the queue and its archive, the plans, the missions, your answers and the choices you accepted.' }),
    backupFacts(v),
    v.on
      ? el(
        'div',
        { id: 'backup-buttons', class: 'setting-field' },
        el(
          'div',
          { class: 'setting-buttons' },
          backupButton('backup-now', 'Back up now', 'button-filled', backupNow),
          backupButton('backup-off', 'Turn off', 'button-outline', backupOff, 'backup-off-help'),
        ),
        el('p', { id: 'backup-off-help', class: 'setting-explanation', text: 'Turn off stops new backups. The files already in the backup stay there.' }),
        backupError('buttons'),
      )
      : null,
    v.on ? backupOften(v) : null,
    backupTarget(v),
    backupRestore(v),
  );
}

const backupButton = (id, text, look, press, describedby = null) =>
  el('button', { id, type: 'button', class: `button ${look}`, text, disabled: demoOn(), 'aria-describedby': describedby, onclick: press });
/** The error of the last press, where that button is. */
const backupError = (at) => (backupUi.error?.at === at ? el('p', { id: `backup-${at}-error`, class: 'setting-error', role: 'alert', text: backupUi.error.text }) : null);
const backupOnEnter = (press) => (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  press();
};

function backupOften(v) {
  return el(
    'div',
    { id: 'backup-often', class: 'setting-field' },
    el('label', { for: 'backup-hours', text: 'Hours between backups' }),
    el(
      'div',
      { class: 'setting-control' },
      el('input', {
        id: 'backup-hours', type: 'text', inputmode: 'decimal', autocomplete: 'off', value: backupUi.hours ?? String(v.everyHours), disabled: demoOn(),
        'aria-describedby': backupUi.error?.at === 'often' ? 'backup-often-error' : null,
        oninput: (e) => (backupUi.hours = e.target.value),
        onkeydown: backupOnEnter(backupSaveHours),
      }),
      backupButton('backup-hours-save', 'Save', 'button-outline', backupSaveHours),
    ),
    backupError('often'),
  );
}

/** Where it goes: the field, the choice to make a repo when gh is here, and the explanation that waits for a yes. */
function backupTarget(v) {
  const wait = backupUi.pending;
  return el(
    'div',
    { id: 'backup-target', class: 'setting-field' },
    el('label', { for: 'backup-address', text: v.on ? 'Change where it goes' : 'Where it goes' }),
    el('p', { id: 'backup-address-help', class: 'setting-explanation', text: 'The address of a private repo used for nothing else, or a folder outside the project, best on another disk.' }),
    el(
      'div',
      { class: 'setting-control backup-where' },
      el('input', {
        id: 'backup-address', type: 'text', autocomplete: 'off', spellcheck: 'false', value: backupUi.address ?? v.remote ?? '', disabled: demoOn(),
        'aria-describedby': `backup-address-help${backupUi.error?.at === 'target' ? ' backup-target-error' : ''}`,
        oninput: (e) => backupTyped({ address: e.target.value }),
        onkeydown: backupOnEnter(backupAsk),
      }),
      backupButton('backup-ask', v.on ? 'Change' : 'Turn on', v.on ? 'button-outline' : 'button-filled', backupAsk),
    ),
    v.gh
      ? el(
        'div',
        { class: 'registry-head backup-create' },
        el('input', { id: 'backup-create', type: 'checkbox', checked: backupUi.create, disabled: demoOn(), onchange: (e) => backupTyped({ create: e.target.checked }) }),
        el('label', { for: 'backup-create', text: 'Make a new private repo on GitHub: write it as owner/name' }),
      )
      : null,
    backupError('target'),
    wait
      ? el(
        'div',
        { id: 'backup-explain', class: 'backup-explain', role: 'group', tabindex: '-1', 'aria-label': 'Before you say yes', 'aria-describedby': 'backup-explain-text' },
        el('div', { id: 'backup-explain-text' }, wait.explain.split('\n').filter(Boolean).map((text) => el('p', { text }))),
        el(
          'div',
          { class: 'setting-buttons' },
          backupButton('backup-yes', v.on ? 'Yes, change it' : 'Yes, turn it on', 'button-filled', backupYes),
          backupButton('backup-cancel', 'Cancel', 'button-outline', () => {
            backupUi.pending = null;
            drawBackup('backup-ask');
          }),
        ),
      )
      : null,
  );
}

function backupRestore(v) {
  const from = v.remote ?? '<repo or folder>';
  const chip = cliChip(`ravenseat backup restore ${v.remote && /\s/.test(from) ? `"${from}"` : from}`);
  chip.lastElementChild.id = 'backup-copy'; // so drawBackup finds the focus again
  return el(
    'div',
    { class: 'setting-field' },
    el('p', { class: 'registry-title', text: 'Restore on a new computer' }),
    el('p', { class: 'setting-explanation', text: 'Install Ravenseat in the project there, then run:' }),
    chip,
  );
}

/**
 * Draws the body again in place when something in it is new (top.js drawMenuMarkers, with every state). The focus stays, with
 * its place in a text field; `focus` moves it. A button that is gone gives it to the first one there is.
 */
function drawBackup(focus = null) {
  const old = $('backup-body');
  if (!old || !t.data?.backup) return;
  if ($('backup-said').textContent !== backupUi.said) $('backup-said').textContent = backupUi.said;
  if (backupDrawn !== backupKey()) {
    const had = old.contains(document.activeElement) ? document.activeElement : null;
    old.replaceWith(backupBody());
    if (had) {
      const now = $(had.id) ?? $('backup-now') ?? $('backup-ask');
      now.focus();
      if (now.id === had.id && had.selectionStart != null) now.setSelectionRange(had.selectionStart, had.selectionEnd);
    }
  }
  if (focus) $(focus)?.focus();
}

// ---- The presses ----
/** Something else was typed or ticked: an explanation of the old one is no longer what a yes would do. */
function backupTyped(fields) {
  Object.assign(backupUi, fields);
  if (!backupUi.pending) return;
  backupUi.pending = null;
  drawBackup();
}

/**
 * Sends one action. `at`: where its error is shown. `then(answer)` sets what is said and may give the id that takes the focus.
 * The buttons stay on meanwhile, so the focus is not lost, and a second press does nothing.
 */
async function backupSend(at, wait, sent, then) {
  if (backupUi.busy) return;
  Object.assign(backupUi, { busy: true, error: null, said: wait });
  drawBackup();
  let focus = null;
  try {
    const answer = await writeWithGuard('/api/action', sent);
    backupUi.said = '';
    focus = then(answer ?? {}) ?? null;
  } catch (e) {
    Object.assign(backupUi, { said: '', pending: null, error: { at, text: e.message } });
  }
  backupUi.busy = false;
  await update(true);
  drawBackup(focus);
}

/** The first press: what the command says it would do. Nothing is changed. */
function backupAsk() {
  const address = backupUi.address ?? t.data.backup.remote ?? '';
  const create = backupUi.create && t.data.backup.gh;
  return backupSend('target', BACKUP_WAIT.ask, { type: 'backup-on', address, create }, (answer) => {
    // Typed on while the command looked: the explanation is of another address.
    if (address !== (backupUi.address ?? t.data.backup.remote ?? '')) return null;
    backupUi.pending = { address, create, explain: answer.explain ?? '' };
    return 'backup-explain';
  });
}

/** The yes: to the address that was explained, whatever stands in the field. */
function backupYes() {
  const { address, create } = backupUi.pending;
  return backupSend('target', BACKUP_WAIT.yes, { type: 'backup-on', address, create, yes: true }, () => {
    Object.assign(backupUi, { pending: null, address: null, create: false, said: 'The backup is on, and the first one is done.' });
  });
}

function backupNow() {
  return backupSend('buttons', BACKUP_WAIT.now, { type: 'backup-now' }, (answer) => {
    backupUi.said = String(answer.message ?? '').split('\n')[0];
  });
}

function backupOff() {
  return backupSend('buttons', BACKUP_WAIT.off, { type: 'backup-off' }, () => {
    Object.assign(backupUi, { pending: null, said: 'The backup is off. The files already in it stay there.' });
  });
}

function backupSaveHours() {
  const hours = backupUi.hours ?? String(t.data.backup.everyHours);
  return backupSend('often', BACKUP_WAIT.hours, { type: 'backup-hours', hours }, () => {
    Object.assign(backupUi, { hours: null, said: 'The hours are saved.' });
  });
}
