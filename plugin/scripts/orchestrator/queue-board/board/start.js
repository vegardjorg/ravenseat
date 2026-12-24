// =============================================================
// start.js: the update banner, the logo, the search box, the link for the Plans room
// (window.QueueBoard) and the start (first fetch and the 15 second polling). Last of the board's scripts.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- The update banner (the rules and texts in lib/queueUpdate.js; the server sends `update` in the state) ----
/**
 * The version whose banner was closed in this browser (localStorage through `store`, so blocked storage only means not
 * remembered). The server's dismissal comes in the state as update.dismissed; U.visible takes the newer of the two.
 */
const dismissedUpdate = () => store.getItem(window.QueueUpdate?.DISMISS_KEY ?? 'queue-board-update-dismissed');

/** One step: the text, and the command with a "Copy" button (the same look as the cloud commands). */
function updateStep(s) {
  return el(
    'li',
    { class: 'update-step' },
    s.text ? el('span', { text: s.text }) : null,
    s.command
      ? el(
          'div',
          { class: 'cloud-command' },
          el('code', { text: s.command }),
          el('button', {
            type: 'button',
            class: 'button button-outline',
            text: 'Copy',
            'aria-label': `Copy ${s.command}`,
            onclick: () => copyText(s.command, 'The command is copied.'),
          }),
        )
      : null,
  );
}

function drawUpdateBanner() {
  const box = $('update-banner');
  const U = window.QueueUpdate;
  const n = t.data?.update ?? null;
  if (!box || !U || !n) {
    if (box) box.hidden = true;
    return;
  }
  const show = U.visible(n, dismissedUpdate());
  const parts = [];
  if (show.newVersion) {
    const v = n.newVersion;
    parts.push(
      el(
        'p',
        { class: 'update-banner-title' },
        `ravenseat ${v.latest} is out (you have ${n.installed}). `,
        el('a', {
          href: v.changelog,
          target: '_blank',
          rel: 'noopener noreferrer',
          text: 'What is new (CHANGELOG)',
        }),
      ),
      el('ol', { class: 'update-steps' }, ...v.steps.map(updateStep)),
    );
  }
  // The update steps already end with setup, so the setup notice shows on its own only without them.
  if (show.setup && !(show.newVersion && n.setup === 'run')) {
    if (n.setup === 'restart')
      parts.push(
        el('p', {
          class: 'update-banner-title',
          text:
            `Setup was run for ravenseat ${n.setupVersion}, but this board still runs ravenseat ${n.installed}. ` +
            'Stop the board and start it again to load the new version.',
        }),
      );
    else
      // IN-13: one action that records setup (POST /api/setup-record, the same write as `ravenseat setup --record`),
      // and /ravenseat:setup named for a full run. No `setup --settings` here: it could write the committed
      // settings.json of an owner who keeps Ravenseat local.
      parts.push(
        el('p', {
          class: 'update-banner-title',
          text: n.setupVersion
            ? `ravenseat ${n.installed} is installed, but the project was last set up for ravenseat ${n.setupVersion}.`
            : `ravenseat ${n.installed} is installed, but setup has not been recorded for it.`,
        }),
        el(
          'ol',
          { class: 'update-steps' },
          updateStep({ text: 'For a full run, use this in Claude Code:', command: '/ravenseat:setup' }),
          el(
            'li',
            { class: 'update-step' },
            el('span', { text: 'Setup already done (for example in the chat)? ' }),
            el('button', {
              type: 'button',
              class: 'button button-outline update-setup-record',
              text: 'Record setup',
              title: `Record that this project is set up for ravenseat ${n.installed} (only the setup record; no settings file changes)`,
              onclick: () =>
                api('/api/setup-record', {})
                  .then((r) => {
                    message(r?.message ?? 'Setup recorded.');
                    update(true);
                  })
                  .catch((e) => message(e.message, true)),
            }),
          ),
        ),
      );
  }
  // G-11 (UXD-5): version drift and duplicate hooks (board/settings.js healthLines), only when there are; they cannot be
  // closed, since they go away when fixed. Nothing is added when all is well.
  const health = typeof healthLines === 'function' ? healthLines({ update: n }) : [];
  if (health.length)
    parts.push(el('ul', { class: 'update-steps update-health' }, health.map((x) => el('li', { class: 'update-step', text: x }))));
  if (!parts.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  const content = el('div', { class: 'update-banner-content' }, ...parts);
  // Only the new-version part can be closed (per version); the setup notice goes away when setup has been run.
  const close = show.newVersion
    ? el(
        'button',
        {
          type: 'button',
          class: 'button-icon update-banner-close',
          'aria-label': `Close the notice about ravenseat ${n.newVersion.latest}`,
          title: 'Close until a newer version is out',
          onclick: () => {
            store.setItem(U.DISMISS_KEY, n.newVersion.latest);
            // Also on the server (<dataFolder>/update-check.json, the same field `ravenseat update dismiss` writes), so
            // other browsers and the CLI line in show and doctor stay quiet about it. A failed call only means this
            // browser remembers it alone.
            api('/api/update-dismiss', { version: n.newVersion.latest }).catch(() => {});
            drawUpdateBanner();
          },
        },
        icon('close'),
      )
    : null;
  box.replaceChildren(content, ...(close ? [close] : []));
  box.hidden = false;
}

/**
 * The picture in the fixed mascot zone in the left corner of the top. The Ravenseat logo (two ravens on the high seat,
 * /ravenseat.svg) is the default: as tall as row 1 of the top, and it never talks. The mascot (the queue folder's own
 * logo file or the bundled one, served at /logo) is a switch in the gear; it spans both rows (for its feet) and is the
 * only figure with speech bubbles. Without a mascot file the zone falls back to the Ravenseat logo, so it is never empty.
 */
function drawLogo() {
  const zone = $('mascot');
  const mascot = figure() === 'mascot' && !!t.data?.logo;
  const exists = zone.querySelector('.logo');
  const right = mascot ? exists?.tagName === 'IMG' : exists?.classList.contains('logo-raven');
  if (!right) {
    exists?.remove();
    zone.append(
      mascot
        ? el('img', { class: 'logo', src: '/logo', alt: '' })
        : // The mask (ravenseat.svg) gives the shape, the theme token the color: follows light and dark mode.
          el('span', { class: 'logo logo-raven', 'aria-hidden': 'true' }),
    );
  }
  zone.classList.remove('empty');
  zone.classList.toggle('raven', !mascot);
  // Mascot mode: the zone spans both rows of the top again (board.css, .top.figure-mascot); the top keeps its height.
  zone.closest('.top')?.classList.toggle('figure-mascot', mascot);
  // mascot.js reads data-talker: only the mascot talks (bubbles, click); the logo is a plain picture.
  zone.dataset.talker = mascot ? 'mascot' : 'raven';
  window.QueueMascotView?.figureChanged?.();
}

// Which picture sits in the mascot zone: 'logo' (Ravenseat, the default) or 'mascot'. Remembered per browser; the
// choice made in this session lives on t.figure, so the switch works even when localStorage is blocked.
const FIGURE_STORAGE = 'queue-board-figure';
function figure() {
  if (t.figure) return t.figure;
  try {
    return localStorage.getItem(FIGURE_STORAGE) === 'mascot' ? 'mascot' : 'logo';
  } catch {
    return 'logo'; // localStorage blocked: the default
  }
}
function setFigure(v) {
  t.figure = v === 'mascot' ? 'mascot' : 'logo';
  try {
    localStorage.setItem(FIGURE_STORAGE, t.figure);
  } catch {
    /* storage is blocked: the choice applies until the page is reloaded */
  }
  drawLogo();
}
drawLogo(); // the logo is there at once, before the first state has arrived

// The speech bubble by the mascot: the logic lives in mascot.js and lib/queueMascot.js. The board reports new
// states (update) and owner actions (api) there, and has the choice Chatty / Events only / Off in the gear.

let searchTime = null;
$('search').addEventListener('input', () => {
  clearTimeout(searchTime);
  searchTime = setTimeout(() => {
    t.filter.search = $('search').value.trim().toLowerCase();
    // Flat and Project lanes hide the cards that do not match (hidden); no rebuild.
    if (t.data && (t.view === 'flat' || t.view === 'lanes')) {
      useSearch();
      drawMarkMatch();
      drawOptionLine();
      drawStripe();
    } else draw();
  }, 150);
});

/**
 * The Plans room's one write: api() (board/api.js), so nothing is sent while the board shows old data and says changes
 * are paused. The error keeps the words Plans always used: the server's message, else "HTTP 500", else the browser's own
 * network error. `status` and `answer` are on it, as api() sets them.
 */
async function planWrite(filePath, body) {
  try {
    return await api(filePath, body);
  } catch (e) {
    if (e.blocked) throw e;
    if (!e.status) throw e.cause ?? e;
    if (e.answer?.message == null) e.message = `HTTP ${e.status}`;
    throw e;
  }
}

// The Plans room (plans/plans.js) shows a queue task in Queue and uses the message from here.
window.QueueBoard = {
  write: planWrite,
  /** Redraws the "Next step" bar (board/decide.js): Plans calls it when its register changes (the plan hint). */
  nextStep() {
    drawNextStep();
  },
  showTask(id) {
    if (!t.perId.has(id)) {
      message(`${id} is not on the board (canceled or unknown).`, true);
      return;
    }
    if (!['flat', 'lanes'].includes(t.view)) setView('flat');
    draw();
    openPanel(id);
    main
      .querySelector(`.summary[data-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  },
  /**
   * P8 "See tasks" on a plan page: the cards of one plan, as `plan:<id>` in the search box (visible, and Clear search
   * or emptying the box removes it; the viewer's saved filters stay as they were).
   */
  showPlan(id) {
    if (!['flat', 'lanes'].includes(t.view)) setView('flat');
    const box = $('search');
    box.value = `plan:${id}`;
    t.filter.search = box.value.trim().toLowerCase();
    draw();
    box.focus();
  },
  message: (text, error) => message(text, error),
  // The board's "Undo" toast for a change the Plans room saved (board/bulk.js roomUndoToast).
  undoToast: (text, onUndo, title) => roomUndoToast(text, onUndo, title),
};

// ---- Start ----
setTheme(themeSelected());
setView(t.view);
// The Filter button's label from the start (QA-1d: it also names a quick or saved filter in use).
drawFilter();
t.key = getKey();
if (!t.key) showKeyBanner();
drawStatus();
draw();
update(true);
const getAll = () => {
  if (t.keyInvalid) return; // the polling stops until the link is pasted
  update();
  if (t.view === 'statistics') getStatistics();
  if (t.view === 'cloud') getCloudQueue();
  // The Timeline (T-A): "unchanged" until the queue or the minute moves (the running bars and the now line).
  if (t.view === 'timeline') getTimeline();
};
setInterval(() => {
  if (!document.hidden) getAll();
  // The stale state (B29): no fetch for over a minute also counts, so it is checked on the clock too.
  drawStale();
  // The age on the cards in In progress moves on without the queue changing (and stops at the last update while the
  // data is stale: age() counts to boardNow()).
  for (const e of main.querySelectorAll('[data-start]')) e.textContent = age(e.dataset.start);
  // The status becomes "Not updated since …" when fetching stops (closed tab, server down).
  if (!boosted) drawStatus();
}, 15_000);
window.addEventListener('focus', getAll);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) getAll();
});
