// =============================================================
// cloud.js: the "Cloud" view: bundles with a ready command to start a cloud session (cloud-start, or cloud send when
// cloud.start is routine). A session counts against the plan's usage limits.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- The "Cloud" view: bundles with a ready command to start a cloud session ----
let fetchingCloud = false;
async function getCloudQueue() {
  if (fetchingCloud || !t.key) return;
  fetchingCloud = true;
  try {
    const answer = await api('/api/cloud-bundles');
    t.cloudQueue = { data: answer.data, error: null };
  } catch (e) {
    t.cloudQueue = { data: t.cloudQueue.data, error: e.message };
  } finally {
    fetchingCloud = false;
    if (t.view === 'cloud') draw();
  }
}

async function copyText(text, ok) {
  try {
    await navigator.clipboard.writeText(text);
    message(ok);
  } catch {
    message('Could not copy automatically: select the command and copy it yourself.', true);
  }
}

/**
 * The help line in the Cloud view (UXD-5: one line, was four sentences). The base branch comes from queue.config.json
 * (baseBranch); "Completed in cloud" and `ravenseat cloud setup` explain themselves where they are.
 */
const cloudHelp = () =>
  `Run a copied command in the project folder: the cloud session sees only what is pushed to ${t.data?.baseBranch ?? 'main'} and counts against your plan's usage limits.`;

/**
 * A task id in the Cloud view (UXD-5): a link to the task (board/checks.js checksTaskLink, which opens the panel for a
 * task the board has and follows the link for one it does not).
 */
const cloudTaskId = (id) => el('span', { class: 'cloud-id' }, checksTaskLink(id));

function cloudRow(id, title, ...extra) {
  return el(
    'li',
    { class: 'cloud-row' },
    cloudTaskId(id),
    el('span', { class: 'cloud-name', text: title ?? '' }),
    ...extra,
  );
}

function drawCloudQueue() {
  const d = t.cloudQueue.data;
  const inCloud = [...(t.perId?.values() ?? [])].map((x) => x.k).filter((k) => k?.in_cloud);
  const chunk = (title, content) =>
    el(
      'section',
      { class: 'cloud-del' },
      // h3 under the view's h2 "Cloud" (UXD-5).
      el('h3', { class: 'cloud-title', text: title }),
      content,
    );

  const inProgress = inCloud.length
    ? el(
        'ul',
        { class: 'cloud-list' },
        ...inCloud.map((k) =>
          cloudRow(
            k.id,
            k.title,
            k.cloud_session?.execution ? cloudLink(k.cloud_session.execution) : null,
            el('button', {
              type: 'button',
              class: 'button button-muted',
              text: 'Completed in cloud',
              onclick: () =>
                action({ type: 'cloud-done', id: k.id }, `${k.id} is fetched from the cloud`),
            }),
          ),
        ),
      )
    : el('p', { class: 'empty', text: 'Nothing running in the cloud now.' });

  let bundles;
  if (!d)
    bundles = el('p', {
      class: 'empty',
      text: t.cloudQueue.error ? `Could not fetch the bundles: ${t.cloudQueue.error}` : 'Fetching the bundles …',
    });
  else if (!d.bundles.length)
    bundles = el('p', {
      class: 'empty',
      text: d.pushed
        ? 'No cloud-suitable tasks now.'
        : `Could not find the base branch (${t.data?.baseBranch ?? 'main'}) on the remote. Push it, so the cloud can see the code.`,
    });
  else
    bundles = el(
      'ol',
      { class: 'cloud-bundles' },
      ...d.bundles.map((b, i) =>
        el(
          'li',
          { class: 'cloud-bundle-summary' },
          el('p', {
            class: 'cloud-bundle-header',
            text:
              `Bundle ${i + 1} · ${b.ids.length} ${b.ids.length === 1 ? 'task' : 'tasks'} · ` +
              `${b.minutes} min · ${b.areas.join(' + ')}`,
          }),
          el('ul', { class: 'cloud-list' }, ...b.ids.map((id) => cloudRow(id, b.titles?.[id]))),
          el(
            'div',
            { class: 'cloud-command' },
            el('code', { text: b.command }),
            el('button', {
              type: 'button',
              class: 'button button-filled',
              text: 'Copy command',
              onclick: () =>
                copyText(b.command, 'The command is copied. Run it in the terminal.'),
            }),
          ),
        ),
      ),
    );

  const sessions = d ? ` · ${d.sessions} of at most ${d.max} sessions` : '';
  main.append(
    el(
      'div',
      { class: 'cloud-view' },
      // UXD-5: a heading, a Refresh (a fresh read of the bundles now, not at the next 15 s poll) and the one help line.
      el(
        'div',
        { class: 'checks-head cloud-head' },
        el('h2', { class: 'decide-heading', text: 'Cloud' }),
        el('button', {
          type: 'button',
          class: 'button button-outline',
          text: fetchingCloud ? 'Refreshing …' : 'Refresh',
          disabled: fetchingCloud,
          onclick: () => {
            getCloudQueue();
            draw();
          },
        }),
        el('p', { class: 'cloud-help checks-note', text: cloudHelp() }),
      ),
      chunk(`In cloud now (${inCloud.length}${sessions})`, inProgress),
      chunk(`Ready bundles (${d?.bundles.length ?? 0})`, bundles),
    ),
  );
}

// The gear opens the settings in the side panel, and closes the panel when Settings is already open (QA-1a).
$('settings').append(icon('gear'));
$('settings').addEventListener('click', toggleSettings);
