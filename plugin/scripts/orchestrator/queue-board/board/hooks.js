// =============================================================
// hooks.js: the board's "Hooks" page (HOOKS-BOARD-1, owner 18.12: hooks had no surface on the board).
//
// Lists every catalog sample (lib/hookCatalog.js: name, event, what it does, blockable, on or off for this project,
// "edited by you" when the copy in .ravenseat/hooks/ differs from the shipped one) and every other hook under
// hooks.<event> in queue.config.json ("your own hook", read only). Each sample has an on/off switch; it posts to
// /api/hooks, which runs the same code as `ravenseat hooks enable|disable <name>`. The env variables a sample reads are
// shown as set or not set (the server never sends a value). The last run comes from hooks.log when it has one.
// Off in demo mode: the link is not drawn and the page says why (the server refuses too).
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md): they share the page's global scope and
// load in order. Code that runs while this script loads defines names only; el, icon, api, panel, t, showPanel,
// closePanel, message, openSettings and demoOn are used when the page opens. Settings has one link to it (hooksLink).
// The pure part (hooksView, lastRunText, sampleMarks) is also exported for Node, so
// tests/orchestrator/lib/__tests__/queueBoardHooks.test.ts checks it.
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

/** The last run as one sentence, or the "no run" sentence. */
function lastRunText(last) {
  if (!last) return 'Last run: none in the hook log yet.';
  const what = HOOK_RESULTS[last.result] ?? (last.result ? String(last.result) : 'ran');
  const when = last.time ? ` at ${String(last.time).replace('T', ' ').slice(0, 16)}` : '';
  const exit = last.exit != null && last.result !== 'ok' ? ` (exit ${last.exit})` : '';
  const note = last.note ? `; note ${last.note}` : '';
  return `Last run${when}: ${what}${exit}${note}.`;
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
 * The page's data from a GET /api/hooks answer: { samples, own, onCount, configError } or { error }. Each sample keeps
 * its fields and gets `marks` and `lastText`; each own hook gets `lastText`. An env entry is { name, set } only.
 */
function hooksView(answer) {
  if (!answer || answer.error || answer.ok === false) return { error: answer?.error ?? answer?.message ?? 'No answer from the board server.' };
  if (!Array.isArray(answer.samples)) return { error: 'This board server sends no hook list. Update Ravenseat and reload the board.' };
  const samples = answer.samples.map((s) => ({
    ...s,
    // Every event the sample runs on (an older server sends `event` only).
    events: Array.isArray(s.events) && s.events.length ? s.events.map(String) : [String(s.event ?? '')],
    env: (Array.isArray(s.env) ? s.env : []).map((e) => ({ name: String(e?.name ?? ''), set: e?.set === true })),
    marks: sampleMarks(s),
    lastText: lastRunText(s.last),
  }));
  const own = (Array.isArray(answer.own) ? answer.own : []).map((h) => ({ ...h, lastText: lastRunText(h.last) }));
  return { samples, own, onCount: samples.filter((s) => s.on).length, configError: answer.configError ?? null };
}

// ---- Drawing (the browser only) ----
/** The page's state: null while closed, { loading } while fetching, then the /api/hooks answer. */
let hooksState = null;

/** The one link in Settings (next to the Safety options link): opens this page. Not drawn in demo mode. */
function hooksLink() {
  if (typeof demoOn === 'function' && demoOn()) return null;
  return el(
    'p',
    { class: 'setting-meta hooks-link' },
    el('a', {
      href: '#hooks',
      id: 'settings-open-hooks',
      text: 'Hooks: the sample hooks and your own, on or off for this project',
      onclick: (e) => {
        e.preventDefault();
        openHooks();
      },
    }),
  );
}

/** Fetches the list; the answer or { error }. */
async function fetchHooks() {
  try {
    return await api('/api/hooks');
  } catch (e) {
    return { error: e?.message ?? 'unknown error' };
  }
}

/** Opens the page in the side panel and fetches the list (one GET). */
async function openHooks() {
  t.selected = null;
  t.setting = null;
  t.help = true; // a page that is not a card or Settings, like the help (Esc and the keys close it)
  hooksState = { loading: true };
  showPanel();
  panel.scrollTop = 0;
  drawHooks();
  panel.querySelector('.button-icon')?.focus();
  const answer = await fetchHooks();
  if (hooksState === null || panel.hidden) return; // closed meanwhile
  hooksState = answer;
  if (hooksPanelShown()) drawHooks();
}

/** True while the side panel still shows this page (open, and its header is the Hooks one). */
function hooksPanelShown() {
  return hooksState !== null && !panel.hidden && !!panel.querySelector('[data-hooks]');
}

/** Posts on/off (and block) for one sample, then reads the list again; focus goes back to the control. */
async function setHook(name, on, block, focusId, error) {
  error.hidden = true;
  try {
    await api('/api/hooks', { name, on, ...(block ? { block: true } : {}) });
    message(on ? `${name} on` : `${name} off`);
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
  }
  const answer = await fetchHooks();
  // FIX-HOOKS-SAMPLES-1 (external review M6): the same check as openHooks. The panel may show a card or Settings by
  // now (a fast toggle, then a click elsewhere): never draw the hooks into it.
  if (!hooksPanelShown()) return;
  const failed = !error.hidden ? error.textContent : null;
  hooksState = answer;
  drawHooks();
  if (failed) {
    const again = document.getElementById(`hooks-error-${name}`);
    if (again) {
      again.textContent = failed;
      again.hidden = false;
    }
  }
  document.getElementById(focusId)?.focus();
}

/** One sample: the name and marks, what it does, the switch (and Block for a blockable one), env and the last run. */
function hookSampleView(s) {
  const error = el('p', { class: 'setting-error', role: 'alert', id: `hooks-error-${s.name}`, hidden: true });
  const help = `hooks-help-${s.name}`;
  const box = el('input', { id: `hooks-switch-${s.name}`, type: 'checkbox', role: 'switch', class: 'switch', checked: !!s.on, 'aria-describedby': help });
  const block = s.blockable
    ? el('input', { id: `hooks-block-${s.name}`, type: 'checkbox', checked: !!s.blocking, 'aria-describedby': help })
    : null;
  const busy = (on) => {
    box.disabled = on;
    if (block) block.disabled = on;
  };
  box.addEventListener('change', async () => {
    busy(true);
    await setHook(s.name, box.checked, !!block?.checked, box.id, error);
    busy(false);
  });
  // Block changes the wired command only while the sample is on; while off it is what the next "on" uses.
  block?.addEventListener('change', async () => {
    if (!box.checked) return;
    busy(true);
    await setHook(s.name, true, block.checked, block.id, error);
    busy(false);
  });
  const env = s.env.length
    ? el(
        'p',
        { class: 'setting-meta' },
        'Needs: ',
        s.env.flatMap((e, i) => [i ? ', ' : null, el('code', { text: e.name }), e.set ? ' (set)' : ' (not set)']),
        '.',
      )
    : null;
  return el(
    'div',
    { class: 'setting-field hooks-row', 'data-hook': s.name },
    el(
      'p',
      { class: 'hooks-name' },
      el('strong', { text: s.name }),
      ' ',
      s.events.flatMap((ev, i) => [i ? ', ' : null, el('code', { text: ev })]),
      ' ',
      s.marks.map((m) => el('span', { class: m === 'Edited by you' ? 'badge tone-bad' : 'badge', text: m })),
    ),
    el('p', {
      id: help,
      class: 'setting-explanation',
      text: `${s.purpose}. ${s.blockable ? 'Can block a merge (a note by default).' : 'Never blocks.'}${s.copy === 'edited' ? ` Your copy in ${s.script} differs from the shipped sample; it is kept.` : ''}`,
    }),
    el('label', { for: box.id }, box, ` On for this project (${s.events.join(', ')})`),
    block ? el('label', { for: block.id }, block, ' Block instead of a note') : null,
    env,
    el('p', { class: 'setting-meta', text: s.lastText }),
    error,
  );
}

/** One own hook: read only. */
function hookOwnView(h) {
  return el(
    'div',
    { class: 'setting-field hooks-row', 'data-own': h.name },
    el('p', { class: 'hooks-name' }, el('strong', { text: h.name }), ' ', el('code', { text: h.event }), ' ', el('span', { class: 'badge', text: 'Your own hook' })),
    el('p', { class: 'setting-meta' }, 'Runs: ', el('code', { text: h.cmd }), h.required ? ' (required)' : null),
    el('p', { class: 'setting-meta', text: h.lastText }),
  );
}

/** "Back to Settings": opens Settings with focus on the Hooks link (as safetyBack does). */
async function hooksBack() {
  hooksState = null;
  const loading = openSettings();
  document.getElementById('settings-open-hooks')?.focus();
  await loading;
  if (t.setting && !panel.contains(document.activeElement)) document.getElementById('settings-open-hooks')?.focus();
}

function drawHooks() {
  const d = hooksState;
  const back = typeof openSettings === 'function'
    ? el('button', { type: 'button', class: 'button button-outline help-back', onclick: hooksBack }, icon('back'), 'Back to Settings')
    : null;
  const header = el(
    'div',
    { class: 'panel-header', 'data-hooks': '' },
    back,
    el('div', null, el('h2', { id: 'panel-title', text: 'Hooks' })),
    el('button', { type: 'button', class: 'button-icon', 'aria-label': 'Close', onclick: closePanel }, icon('close')),
  );
  const intro = el('p', {
    class: 'setting-meta',
    text:
      'Sample hooks ship with Ravenseat; a switch does the same as ravenseat hooks enable or disable <name>: on copies the ' +
      'sample to .ravenseat/hooks/ (never over your own copy) and adds it to queue.config.json; off removes the entry and keeps the file.',
  });
  let body;
  if (typeof demoOn === 'function' && demoOn()) body = el('p', { class: 'empty', role: 'status', text: 'Not in demo mode: hooks change your project, so they are off on the demo board.' });
  else if (!d || d.loading) body = el('p', { class: 'empty', role: 'status', text: 'Fetching the hooks …' });
  else {
    const v = hooksView(d);
    if (v.error) body = el('p', { class: 'empty', role: 'alert', text: `Could not read the hooks: ${v.error}` });
    else
      body = [
        v.configError ? el('p', { class: 'setting-error', role: 'alert', text: v.configError }) : null,
        el('section', { class: 'setting', 'aria-labelledby': 'hooks-samples' },
          el('h3', { id: 'hooks-samples', class: 'setting-title', text: `Samples (${v.onCount} of ${v.samples.length} on)` }),
          v.samples.map(hookSampleView)),
        el('section', { class: 'setting', 'aria-labelledby': 'hooks-own' },
          el('h3', { id: 'hooks-own', class: 'setting-title', text: `Your own hooks (${v.own.length})` }),
          v.own.length ? v.own.map(hookOwnView) : el('p', { class: 'setting-meta', text: 'None: no other hook is set under hooks in queue.config.json.' })),
      ];
  }
  panel.replaceChildren(header, intro, ...[body].flat(2).filter(Boolean));
}

// Node (tests): the pure part only. In the browser `module` does not exist and this is skipped.
if (typeof module !== 'undefined' && module.exports) module.exports = { HOOK_RESULTS, lastRunText, sampleMarks, hooksView };
