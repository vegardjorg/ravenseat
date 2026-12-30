// =============================================================
// cards.js: the filters, the search without a rebuild, the card, the card buffer and the cloud checkbox on
// the cards (the "Suitable for cloud" filter).
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- Filters ----
function visible(k, col) {
  return visibleWithoutSearch(k, col) && searchMatch(k);
}

/** The last parsed structured search (J6), so searchMatch parses once per text. */
let searchParsed = { text: null, parsed: null };

/** The search alone (the search hides cards with `hidden`, while the filters decide what is built). */
function searchMatch(k) {
  if (!t.filter.search) return true;
  // J6: the structured search (lib/boardSearch.js): class:D status:blocked age>2d, plain words
  // as before. The parsed search is kept per text, so a redraw does not parse it once per card.
  const S = window.QueueSearch;
  if (S) {
    if (searchParsed.text !== t.filter.search) searchParsed = { text: t.filter.search, parsed: S.parse(t.filter.search) };
    return S.matches(k, searchParsed.parsed, { now: Date.now() });
  }
  // P8: the shared rule (lib/queuePlanView.js) also understands plan:<id> ("See tasks" on a plan page uses it). It loads
  // after the board scripts, so the plain search below covers the moment before it is there.
  const V = window.QueuePlanView;
  if (V?.cardMatchesSearch) return V.cardMatchesSearch(k, t.filter.search);
  return `${k.id} ${k.title} ${k.feature ?? ''} ${k.project}`
    .toLowerCase()
    .includes(t.filter.search);
}

/** The filters and views without the search: the cards built in Flat and Project lanes. */
function visibleWithoutSearch(k, col) {
  // A built-in view (t.special) filters the cards in queue, proposed and the batch queue. "New since last"
  // applies to all columns. t.special is null until the views are set up, so SPECIAL is never used before it exists.
  if (t.special && (MARKABLE_COLUMNS.has(col) || t.special === 'newEntry') && !SPECIAL[t.special](k))
    return false;
  // The quick filter buttons over the columns (J4, board/views.js) apply to every column.
  if (t.quick?.size && !quickMatch(k)) return false;
  for (const s of FILTER_SECTIONS) {
    const selected = t.filter.selected[s.key];
    if (!selected?.size) continue;
    const activeOnes = s.option().filter((v) => selected.has(v.val));
    if (!activeOnes.length) continue; // a saved option that no longer exists (e.g. a removed project)
    const ok =
      s.mode === 'all'
        ? activeOnes.every((v) => v.matches(k, col))
        : activeOnes.some((v) => v.matches(k, col));
    if (!ok) return false;
  }
  return true;
}

// ---- The search without rebuilding ----
/**
 * Registers something that depends on the search: `update(match)` gets the cards in `summary` that match the search, now
 * and every time the search changes. Used for counters, empty texts, groups and lanes; the cards themselves are hidden in useSearch().
 */
function searchBound(summary, update) {
  t.searchDep.push({ summary, update });
  update(t.filter.search ? summary.filter(searchMatch) : summary);
}

/**
 * The search has changed: hide and show the built cards (hidden), and update what is registered with searchBound.
 * No card is rebuilt. `root` limits the cards to a part of the board (a section that was just built).
 */
function useSearch(root = main) {
  for (const li of root.querySelectorAll('.summary[data-id]')) {
    const x = t.perId.get(li.dataset.id);
    li.hidden = !!x && !searchMatch(x.k);
  }
  if (root !== main) return;
  updateSearchDep();
  afterSearch();
}

/** Runs what is registered with searchBound (the search or the selection has changed). */
function updateSearchDep() {
  for (const a of t.searchDep) a.update(t.filter.search ? a.summary.filter(searchMatch) : a.summary);
}

/**
 * After drawing and after the search: an area heading with no visible lanes below it is hidden, the empty text in
 * Project lanes is shown only when no lane is visible, and every column gets its tab stop (rovingSetup).
 */
function afterSearch() {
  let heading = null;
  let visibleUnder = false;
  let visibleLanes = 0;
  let empty = null;
  for (const li of main.querySelectorAll(':scope > .laneList > li')) {
    if (li.classList.contains('lane-empty')) empty = li;
    else if (li.classList.contains('area-heading')) {
      if (heading) heading.hidden = !visibleUnder;
      heading = li;
      visibleUnder = false;
    } else if (!li.hidden) {
      visibleUnder = true;
      visibleLanes++;
    }
  }
  if (heading) heading.hidden = !visibleUnder;
  if (empty) {
    empty.hidden = visibleLanes > 0;
    // The shared emptyState (the reason and the action), built when it is shown.
    if (!empty.hidden) empty.replaceChildren(emptyState('No cards here.'));
  }
  rovingSetup();
}

function project(pid) {
  return t.data?.projects.find((p) => p.pid === pid) ?? null;
}

// ---- The card ----
/** The tooltip for aging work: over p85 for the class. */
function agingText(k) {
  const a = k.aging;
  if (!a) return null;
  return a.measure === 'work'
    ? `Older than usual: 85 % of ${k.class} tasks in the last 14 days were delivered within ` +
        `${duration(a.limit)} of starting. This one has been running for ${duration(a.age)}.`
    : `Older than usual: 85 % of ${k.class} tasks in the last 14 days were finished within ` +
        `${duration(a.limit)} of starting. This one started ${duration(a.age)} ago.`;
}

/** The tooltip and hidden text for a SILENT track (ravenseat show says the same, with what to do). */
function silentText(k) {
  if (!k.silent) return null;
  return (
    `Silent for ${duration(k.silent.minutes)}: no commit, file change or transcript write. Check the track, then ` +
    `ravenseat resume ${k.id} --reason context, or stop it.`
  );
}

/**
 * The "reviews k/n" badge on a card in Review: the text, the warning tone while merge would stop, and a title that names
 * the missing reviewers and any HIGH (reviewer type names only, never finding text).
 */
function reviewsBadge(r) {
  const high = (r.high ?? []).reduce((n, h) => n + Number(h.H ?? 0), 0);
  const stops = (r.missing ?? []).length > 0 || high > 0;
  const parts = [`${r.done} of ${r.total} chosen reviewers reported after the last receive`];
  if (r.missing?.length) parts.push(`waiting for ${r.missing.join(', ')}`);
  if (high) parts.push(`HIGH in the newest review: ${r.high.map((h) => `${h.type} H=${h.H}`).join(', ')}`);
  parts.push(stops ? 'merge stops until then' : 'the merge gate passes');
  return {
    class: stops ? 'badge tone-warn reviews-badge' : 'badge reviews-badge',
    // UXD-2: plain words, "1/2 reviews · 1 critical", not "reviews 1/2 H=1".
    text: `${r.done}/${r.total} reviews${high ? ` · ${high} critical` : ''}`,
    title: parts.join('; '),
  };
}

/** Where a card in Blocked would otherwise be (its `home`), as a short text on the card. */
const HOME_TEXT = {
  queue: 'in queue',
  proposed: 'proposed',
  batch: 'in the batch queue',
  inProgress: 'running',
  review: 'in review',
};

/**
 * The tooltip for a card in Blocked: the code and since when in the shared words, then the note as the person wrote it
 * (reasonInWords would cut a command at its end). The side panel has Unblock.
 */
function blockText(k) {
  const b = k.block;
  if (!b) return null;
  return `${reasonInWords(`blocked by ${b.code} for ${b.age}`)}${b.note ? `: ${b.note}` : ''}`;
}

/** Why the task is on hold, in the shared words (reasonInWords, longlist.js): the owner's hold first, else the parking. */
function holdText(k) {
  if (k.held) return reasonInWords(`HELD by the owner: ${k.held.reason}`);
  const p = k.parked;
  // As the queue writes it (lib/logic/ranking.js parkedText), with the date alone.
  return reasonInWords(`parked${p.to ? ` until ${String(p.to).slice(0, 10)}` : ''} by ${p.by ?? '?'}${p.reason ? `: ${p.reason}` : ''}`);
}

/**
 * UXD-2: "On hold" as one plain label for both kinds of hold: the owner's hold (`held`, PULSE-HOLD-2) and the parking
 * (`parked`, Put on hold). The tooltip says why, never a raw CLI line; the side panel has the button that clears it.
 */
function holdLabel(k) {
  if (!k.held && !k.parked) return null;
  const title = holdText(k);
  return el('span', { class: 'badge wait-badge', text: 'On hold', title });
}

/** LONG_MIN: from this many estimated minutes the card shows its size (UXD-2: size only when long). */
const LONG_MIN = 120;

/** G-10: a running gate as "quick gate · 1m 40s" (k.gate: { kind, state: running|queued, elapsedSec }), or null. */
function gateActivityText(g) {
  if (!g || !g.kind) return null;
  const sec = g.elapsedSec == null ? NaN : Number(g.elapsedSec);
  const time = Number.isFinite(sec) && sec >= 0 ? ` · ${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s` : '';
  return g.state === 'queued' ? `waits for a ${g.kind} gate slot${time}` : `${g.kind} gate${time}`;
}

/** G-8: the merge conflict pill (k.merge_conflict: { files }), the only conflict mark a card carries. */
function conflictPill(k) {
  const files = Array.isArray(k.merge_conflict?.files) ? k.merge_conflict.files : [];
  if (!k.merge_conflict) return null;
  return el('span', {
    class: 'badge tone-warn conflict-badge',
    text: 'Conflict',
    title: files.length ? `The merge conflicted in ${files.join(', ')}. The side panel lists them.` : 'The merge conflicted. The side panel says where.',
  });
}

/**
 * The task's pull request as a link with what it waits for (lib/pullRequest.js boardView: { number, url, words, warn,
 * checked }). The url is made by the server from the stored repo and number. A click on it does not open the panel.
 */
function pullRequestLink(pr) {
  // The time itself, not an age: the card is not built again while GitHub gives no answer.
  const seen = pr.checked ? new Date(pr.checked).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : null;
  return el('a', {
    class: `badge issue-badge${pr.warn ? ' tone-warn' : ''}`,
    href: pr.url,
    target: '_blank',
    rel: 'noopener noreferrer',
    text: `PR #${pr.number} · ${pr.words}`,
    title: `Open the pull request on GitHub.${seen ? ` As it was ${seen}.` : ''}`,
    onclick: (e) => e.stopPropagation(),
  });
}

/** Who works on a running card: the client name when it is not Claude (G-8), the person who picked it, or "running". */
function whoText(k) {
  if (k.in_cloud) return null;
  if (k.status === 'picked') return `picked by ${k.picked_by ?? '?'}`;
  if (k.status === 'external') return `outside the queue: ${k.external_name ?? '?'}`;
  return k.client ?? 'running';
}

/**
 * The card's ONE status signal (UXD-2): the most important thing to notice, or a calm line where nothing is wrong. The
 * rest (plan, issue, visual, unlocks, zone, Audited, zero tests, Add to focus) is in the side panel. Priority per column:
 *   blocked:    the block code and age, else where it would be
 *   queue:      On hold, else (not ready) the checkpoint or the first blocker; a ready card shows nothing
 *   proposed:   On hold, else who proposed it
 *   batch:      On hold, else packed into a track
 *   inProgress: silent, old, the gate it runs (G-10), Cloud, else who runs it and for how long
 *   review:     Conflict, the reviews while merge stops, its pull request, On hold, else how long ago it was delivered
 *   built:      Waiting for QA, QA deviation, Merged, not verified, else how long ago it was done
 */
function statusSignal(k, col) {
  if (col === 'blocked') {
    // The code and how long it has stood (the same text as ravenseat blockers), or where the task would otherwise be.
    if (k.block)
      return el('span', { class: 'badge tone-warn block-badge', text: `${k.block.code} · ${k.block.age}`, title: blockText(k) });
    if (k.status === 'picked' && k.picked_by) return el('span', { text: `picked by ${k.picked_by}` });
    return el('span', { text: HOME_TEXT[k.home] ?? k.status });
  }
  if (col === 'queue' || col === 'proposed' || col === 'batch') {
    const hold = holdLabel(k);
    if (hold) return hold;
  }
  if (col === 'queue') {
    if (k.ready) return null;
    // PG-4: the rest of a staged plan waits on one checkpoint question. The badge says so in words.
    if (k.checkpoint) return checkpointBadge(k.checkpoint);
    // B21: the reason without the CLI hint (the panel lists them all, and has Add to focus).
    const others = (k.blockers ?? []).map(reasonInWords);
    if (!others.length) return null;
    const more = others.length > 1 ? ` (+${others.length - 1})` : '';
    return el('span', { class: 'blocker', text: others[0] + more, title: others.join('\n') });
  }
  if (col === 'proposed') return el('span', { text: k.added_by ? `proposed by ${k.added_by}` : 'proposed' });
  if (col === 'batch')
    // Not started alone; the orchestrator packs the group into a track (queue.mjs batch pack).
    return el('span', { text: k.status === 'proposed' ? 'proposed in the batch queue' : 'packed into a track' });
  if (col === 'inProgress') {
    // SILENT: the agent has a worktree, but no commit, file change or transcript write for a while.
    if (k.silent) return el('span', { class: 'badge tone-warn silent-badge', text: 'silent', title: silentText(k) });
    if (k.old) return el('span', { class: 'badge old', text: 'old', title: 'Picked over 72 hours ago with no commits on its branch' });
    const gate = gateActivityText(k.gate);
    if (gate) return el('span', { class: 'gate-activity', text: gate, title: 'The gate this task runs now' });
    // A card in a cloud session: one Cloud badge (no "in the cloud" text beside it).
    if (k.in_cloud)
      return el('span', {
        class: 'badge cloud-badge',
        text: 'Cloud',
        title: k.cloud_session?.execution ? `Cloud session: ${k.cloud_session.execution}` : 'Running in a cloud session',
      });
    return el(
      'span',
      {
        class: k.aging ? 'age-over' : null,
        title: k.aging ? 'Running longer than 85 % of finished tasks of this class' : null,
      },
      whoText(k),
      // The age alone in its own [data-start] span: the clock updates it in place (U4), so the card is not rebuilt.
      k.start ? ' · ' : null,
      k.start ? el('span', { 'data-start': k.start, text: age(k.start) }) : null,
    );
  }
  if (col === 'review') {
    const conflict = conflictPill(k);
    if (conflict) return conflict;
    // The merge gate as progress (lib/reviewItems.js progress), only while merge stops on it.
    if (k.reviews && reviewsBadge(k.reviews).class.includes('tone-warn')) return el('span', reviewsBadge(k.reviews));
    if (k.pull_request) return pullRequestLink(k.pull_request);
    const hold = holdLabel(k);
    if (hold) return hold;
    if (!k.delivered) return k.client ? el('span', { text: k.client }) : null;
    return el(
      'span',
      {
        class: k.aging ? 'age-over' : null,
        title: k.aging ? 'Waiting in review longer than 85 % of finished tasks of this class' : null,
      },
      k.client ? `${k.client} · delivered ` : 'delivered ',
      el('span', { 'data-start': k.delivered, text: age(k.delivered) }),
      ' ago',
    );
  }
  if (col === 'built') {
    if (k.qa_status === 'waiting') return el('span', { class: 'badge qa', text: 'Waiting for QA' });
    if (k.qa_status === 'deviation') return el('span', { class: 'badge deviation', text: 'QA deviation' });
    // A verified or audited task gets no badge: only what the owner should notice stands out on the card.
    if (k.verification === 'unverified')
      return el('span', { class: 'badge deviation', title: 'No gates, no done command and no agent review ran', text: 'Merged, not verified' });
    if (k.done) return el('span', {}, 'done ', el('span', { 'data-start': k.done, text: age(k.done) }), ' ago');
  }
  return null;
}

/**
 * What a Flat card counts as progress: the chosen reviewers that reported (in Review) and the wiring items that are
 * closed, each { label, done, total }. Only what the card has data for. Pure.
 */
function progressOf(k, col) {
  const out = [];
  if (col === 'review' && k.reviews?.total > 0) out.push({ label: 'reviews', done: Math.min(k.reviews.done, k.reviews.total), total: k.reviews.total });
  const open = k.wiring_open?.length ?? 0;
  const total = Math.max(open, k.wiring_total ?? 0);
  if (open) out.push({ label: 'wiring', done: total - open, total });
  return out;
}

/** The bars for progressOf, on Flat only (board.css shows them from 1200 px). */
function progressBars(k, col) {
  const rows = t.view === 'flat' ? progressOf(k, col) : [];
  if (!rows.length) return null;
  // While merge stops on the reviews the footer says "1/3 reviews": the bar does not repeat the count, and says how long a
  // late card has waited, which that footer has no room for.
  const inFooter = col === 'review' && k.reviews && reviewsBadge(k.reviews).class.includes('tone-warn');
  return el(
    'div',
    { class: 'summary-progress wide-only' },
    rows.map((r) =>
      el(
        'p',
        { class: 'summary-meter' },
        el('progress', { max: r.total, value: r.done, 'aria-label': `${r.label}: ${r.done} of ${r.total} done` }),
        el('span', { 'aria-hidden': 'true', text: inFooter && r.label === 'reviews' ? r.label : `${r.done}/${r.total} ${r.label}` }),
      ),
    ),
    inFooter && k.aging && k.delivered
      ? el('span', { class: 'age-over' }, 'waited ', el('span', { 'data-start': k.delivered, text: age(k.delivered) }))
      : null,
  );
}

/** The card footer: a save that waits (edit.js cardNow), else the one status signal, or nothing. */
function footerFor(k, col) {
  if (k.saving) return [el('span', { class: 'saving-mark', text: k.saving })];
  const signal = statusSignal(k, col);
  return signal ? [signal] : [];
}

/**
 * "Waiting on checkpoint" (PG-4, lib/checkpoint.js): a neutral badge, since nothing is wrong. The tooltip says whether
 * the question is open (answer it in Decisions) or opens when the named stage tasks are done.
 */
function checkpointText(cp) {
  if (cp.open) return `${cp.sp} is open: answer it in Decisions (Continue, Adjust or Stop).`;
  const n = cp.pending.length;
  return `${cp.sp} opens when ${cp.pending.join(', ')} ${n === 1 ? 'is' : 'are'} done (the first part).`;
}

function checkpointBadge(cp) {
  return el('span', { class: 'badge checkpoint-badge', text: 'Waiting on checkpoint', title: checkpointText(cp) });
}

/**
 * The title of a combined track (lib/logic/batch.js: "Combined track (3, +5 bonus finding(s)): One + Two") as what it
 * contains and a tag with the number of tasks, so the content comes first on the card. Any other title is shown as it is.
 */
function titleParts(title) {
  const m = /^Combined track \((\d+)(?:, \+(\d+) bonus finding\(s\))?\): (\S[\s\S]*)$/.exec(title ?? '');
  if (!m) return { text: title, tag: null };
  const count = (n, word) => `${n} ${word}${Number(n) === 1 ? '' : 's'}`;
  const tasks = count(m[1], 'task');
  return { text: m[3], tag: tasks, hint: `One track with ${tasks}${m[2] ? ` and ${count(m[2], 'bonus finding')}` : ''}` };
}

function summaryEl(k, col) {
  const movable = col === 'queue';
  const title = titleParts(k.title);
  const p = project(k.project);
  const classes = ['summary'];
  if (col === 'queue') classes.push(k.ready ? 'ready' : 'blocked');
  if (col === 'batch') classes.push('batchCard');
  if (col === 'blocked') classes.push('stuck');
  if (k.aging) classes.push('aging');
  // Cards that can be bulk edited (waiting, proposed, batch queue) get a checkbox.
  const canBeMarked = MARKABLE_COLUMNS.has(col);
  if (canBeMarked && t.marked.has(k.id)) classes.push('marked');
  const statusText =
    col === 'queue'
      ? k.ready
        ? 'ready now'
        : `blocked: ${k.blockers.map(reasonInWords).join('; ')}`
      : col === 'batch'
        ? 'in the batch queue, packed into a track'
        : k.status;
  // UXD-2: in Project lanes the lane names the project, so the card leaves its project chip out.
  const inLane = t.view === 'lanes';
  // UXD-2: one checkbox per card. With the "Suitable for cloud" filter on, a cloud-suitable card's box is the cloud box
  // (the bundle), not a second box beside the select box; selecting still works with x and Ctrl-click.
  const cloudBox = col === 'queue' && cloudFilterOn() && k.cloud?.suitable;
  // UXD-2: risk or size only when it matters: the D+ (Heavy) badge, which counts against the D+ limit, and the minutes
  // of a long task (LONG_MIN or more). "Heavy" is the class name only; a long K task is not called heavy.
  const long = (k.estimate ?? 0) >= LONG_MIN;
  // The button (the title) is described by the metadata and the footer. What is otherwise only in tooltips
  // (all the blockers, older than usual) is added as hidden text among the metadata.
  const metaId = `summary-meta-${col}-${k.id}`;
  const footerId = `summary-footer-${col}-${k.id}`;
  const hiddenText = [
    col === 'queue' && !k.ready && k.blockers.length > 1 ? statusText : null,
    col === 'batch' ? statusText : null,
    k.aging ? 'Older than usual for the class' : null,
    k.silent ? silentText(k) : null,
    col === 'blocked' ? blockText(k) : null,
  ]
    .filter(Boolean)
    .join('. ');
  return el(
    'li',
    {
      // The card itself is not focusable and has no aria-label overriding its content.
      // The title is the button (roving tabindex), and the metadata describes it (aria-describedby).
      class: classes.join(' '),
      draggable: movable ? 'true' : null,
      'data-id': k.id,
      'data-col': col,
      'data-markable': canBeMarked ? '1' : null,
      '--p': `var(--color-${k.color})`,
      title: [
        `${p?.title ?? k.project}${k.feature ? ` · ${k.feature}` : ''}`,
        agingText(k),
      ]
        .filter(Boolean)
        .join('\n'),
    },
    el(
      'div',
      { class: 'summary-header' },
      // The checkbox sits outside the button and outside the metadata (it has its own label). The cloud box (with its
      // "Cloud" text) comes after the metadata, as before UXD-2, so it never pushes the id to a second line.
      canBeMarked && !cloudBox ? markBox(k) : null,
      el(
        'span',
        { class: 'summary-meta', id: metaId },
        el('span', { class: 'summary-id', text: k.id }),
        // The project's short name as text, with the project color as a small dot in front of it (board.css,
        // .summary-project::before). UXD-2 (owner 17.12): left out inside a Project lane, whose header names it.
        inLane
          ? null
          : el('span', {
              class: 'summary-project',
              text: k.project,
              title: p?.title ?? k.project,
            }),
        title.tag ? el('span', { class: 'summary-tasks badge', text: title.tag, title: title.hint }) : null,
        // UXD-2: the plan entry, the GitHub issue, the visual check, "unlocks N", the zone, Audited and zero tests are in
        // the side panel (its header and Details), not on the card. Risk or size only when it matters: D+ as a badge (it
        // counts against the D+ limit), the minutes from LONG_MIN.
        k.class === 'D+'
          ? el('span', {
              class: 'summary-class badge class-dplus',
              text: k.class,
              title: window.QueueA11y.classLabel(k.class),
              'aria-label': window.QueueA11y.classLabel(k.class),
            })
          : null,
        k.type ? el('span', { class: 'summary-type badge', text: typeLabel(k.type), title: `Task type ${k.type}, on top of class ${k.class}` }) : null,
        long
          ? el('span', { class: 'summary-estimate', text: `${k.estimate} min`, title: 'Estimated work minutes for an agent, not wall-clock time' })
          : null,
        hiddenText ? el('span', { class: 'hidden-for-eye', text: hiddenText }) : null,
      ),
      cloudBox ? cloudSelect(k) : null,
    ),
    el(
      'p',
      { class: 'summary-title' },
      el('button', {
        type: 'button',
        class: 'summary-button',
        tabindex: '-1', // rovingSetup() makes one card per column the tab stop
        'aria-describedby': `${metaId} ${footerId}`,
        text: title.text,
      }),
    ),
    progressBars(k, col),
    el('p', { class: 'summary-footer', id: footerId }, footerFor(k, col)),
  );
}

// ---- The card buffer ----
// The board does not rebuild the cards when they are unchanged: the node is reused by column and task id, and only cards
// that changed are built (window.QueuePerformance.makeSummaryBuffer, the diff is tested in vitest). The selection and the
// search are outside the signature; they are set on the node every time (syncSummary), so selecting or searching builds no card.
const summaryBuffer = window.QueuePerformance.makeSummaryBuffer();

/** Everything the card's DOM depends on, except the selection, the search and the chain (those are set on the node afterward). */
function summarySignature(k, col) {
  return JSON.stringify([
    k,
    col,
    // The project's title (the name chip's tooltip). The grouping is not in the key: switching it reuses the card node.
    project(k.project)?.title ?? null,
    k.type ? typeLabel(k.type) : null,
    // UXD-2: a card in a Project lane leaves its project chip out, so the lane view is in the key.
    t.view === 'lanes',
    col === 'queue' && cloudFilterOn() && k.cloud?.suitable ? t.cloudSelected.has(k.id) : null,
    // The age text is not in the key (U4): every age sits in a [data-start] span that the clock (start.js) and
    // syncSummary update in place, so a minute passing rebuilds no card.
  ]);
}

/** The node for the card: reused when unchanged, otherwise built. Selection and search are set on it here. */
function summaryNode(k, col) {
  const node = summaryBuffer.node(`${col}|${k.id}`, summarySignature(k, col), () => summaryEl(k, col));
  syncSummary(node);
  return node;
}

/** Sets the selection and the search on an existing card node (no rebuild). */
function syncSummary(node) {
  const id = node.dataset.id;
  const x = t.perId.get(id);
  if (x) node.hidden = !searchMatch(x.k);
  // A reused card's age text moves on to now (it may have been off the board while the clock ran).
  for (const e of node.querySelectorAll('[data-start]')) e.textContent = age(e.dataset.start);
  if (!node.dataset.markable) return;
  const marked = t.marked.has(id);
  node.classList.toggle('marked', marked);
  const box = node.querySelector('.mark-box input');
  if (box && box.checked !== marked) box.checked = marked;
}

// ---- Cloud ----
const cloudFilterOn = () => featureOn('cloud') && !!t.filter.selected.show?.has('cloud');

/** The checkbox on a cloud-suitable card (only with the "Suitable for cloud" filter). */
function cloudSelect(k) {
  return el(
    'label',
    { class: 'cloud-select', title: 'Include in the cloud bundle' },
    el('input', {
      type: 'checkbox',
      checked: t.cloudSelected.has(k.id),
      'aria-label': `Include ${k.id} in the cloud bundle`,
      tabindex: '-1', // roving tabindex: only the card that is the stop in the column
      onchange: (e) => {
        if (e.target.checked) t.cloudSelected.add(k.id);
        else t.cloudSelected.delete(k.id);
        draw();
      },
    }),
    el('span', { text: 'Cloud' }),
  );
}

/** The checked ones that are still cloud-suitable and in the queue (a card may have moved since). */
function cloudSelected() {
  const out = [];
  for (const id of t.cloudSelected) {
    const x = t.perId.get(id);
    if (x && x.col === 'queue' && x.k.cloud?.suitable) out.push(id);
    else t.cloudSelected.delete(id);
  }
  return out;
}

/** Fetches the cloud package (one task or a bundle) via the server (queue.mjs cloud-package) and copies it. */
async function copyCloudPackage(ids) {
  try {
    const q = ids.map((x) => `id=${encodeURIComponent(x)}`).join('&');
    const d = await api(`/api/cloudPackage?${q}`);
    t.cloudPackage = { ids: [...ids], text: d.text, copied: false };
    try {
      await navigator.clipboard.writeText(d.text);
      t.cloudPackage.copied = true;
      message(
        `The cloud package for ${ids.join(', ')} is copied. Paste it into a cloud session, and press "Started in cloud".`,
      );
    } catch {
      message('Could not copy automatically: select the text in the field and copy it yourself.', true);
    }
  } catch (e) {
    message(e.message, true);
  }
  draw();
  if (t.selected) drawPanel(true);
}

/** The fallback when the clipboard does not work: the package in a text field, only for the same ids. */
function cloudPackageField(ids) {
  const p = t.cloudPackage;
  if (!p || p.copied || p.ids.join(' ') !== ids.join(' ')) return null;
  return el(
    'div',
    { class: 'field cloud-package-field' },
    el('label', { for: 'cloud-package-text', text: 'Cloud package (select all and copy)' }),
    el('textarea', { id: 'cloud-package-text', rows: 6, readonly: true, text: p.text }),
  );
}

/** The line above In queue with the checked ones: copy the bundle package, register the start, or clear the selection. */
function cloudBundleLine() {
  if (!cloudFilterOn()) return null;
  const ids = cloudSelected();
  if (!ids.length)
    return el('p', {
      class: 'cloud-bundle empty',
      text: 'Check up to 4 cards to send them as one cloud bundle.',
    });
  const sum = ids.reduce((s, id) => s + (t.perId.get(id)?.k.estimate ?? 0), 0);
  return el(
    'div',
    { class: 'cloud-bundle' },
    el('span', { text: `${ids.length} selected for cloud · ${sum} min` }),
    el('button', {
      type: 'button',
      class: 'button button-filled',
      text: 'Copy cloud package',
      onclick: () => copyCloudPackage(ids),
    }),
    el('button', {
      type: 'button',
      class: 'button button-muted',
      text: 'Started in cloud',
      onclick: async () => {
        if (await action({ type: 'cloud-start', ids }, `${ids.join(', ')} started in the cloud`))
          t.cloudSelected.clear();
      },
    }),
    el('button', {
      type: 'button',
      class: 'button button-outline',
      text: 'Clear',
      onclick: () => {
        t.cloudSelected.clear();
        draw();
      },
    }),
    cloudPackageField(ids),
  );
}

/** The cloud part of detailPanel: suitability and the cloud session. */
function cloudFacts(k) {
  // With the cloud module off only a task that really is (or was) in the cloud says so.
  if (!featureOn('cloud') && !k.in_cloud && !k.cloud_session) return null;
  if (k.in_cloud) {
    const s = k.cloud_session ?? {};
    return [
      `In the cloud for ${s.started ? age(s.started) : '?'}`,
      s.execution ? ' · ' : null,
      s.execution ? cloudLink(s.execution) : null,
    ];
  }
  if (k.cloud_session?.done)
    return `Completed in the cloud (branch ${k.cloud_session.branch ?? k.branch}); the orchestrator merges`;
  if (!k.cloud) return null;
  return k.cloud.suitable
    ? 'Suitable for cloud'
    : el('div', null, el('span', { text: 'Not suitable:' }), list2(k.cloud.reasons));
}

/** The session as a link when it is an https address, otherwise as text (never a javascript: link from the queue). */
function cloudLink(execution) {
  return /^https:\/\/[^\s]+$/.test(execution)
    ? el('a', { href: execution, target: '_blank', rel: 'noopener noreferrer', text: execution })
    : el('code', { text: execution });
}

function list(summary, col, section) {
  const ol = el('ol', { class: 'shortlist', 'data-section': section ?? col });
  for (const k of summary) ol.append(summaryNode(k, col));
  return ol;
}
