// =============================================================
// timeline.js: the Timeline tab (roadmap TIDSLINJE T-A; plans: gantt investigation 2026-11-18). Read only.
//
// Fetches GET /api/schedule in parts through board/lazyParts.js (BOARD-LAZY-LOAD-1: the bars first, then the band and
// the backtest) (the queue played forward by lib/queueSchedule.js, the tasks that ran in the last day and the
// project of each task) and draws it with the pure layout in lib/timelineLayout.js (window.QueueTimelineLayout):
//   - Chart: a fixed column with the row titles and a scrolling inline SVG (no library): the time axis with ticks, a
//     now line, the ran and running part first, then one row per focus step (or per project). A planned bar is rough:
//     the thin line through it is its likely range, and its words never give a clock time. A hatched, dashed part
//     waits on the owner. Only the chart container scrolls sideways, never the page.
//   - Table: the same tasks with proper headers, folded by Running, Planned, Cannot start and Finished (closed at
//     first); two-line rows on a phone. For screen readers and for copying.
//   - Under them: the legend and the notes in one closed fold, and under the chart the tasks that cannot start, one
//     group per reason. The lists, the long texts and the fold are board/longlist.js (BOARD-LISTS-1).
// The setting: board.timeline (the tab). 3 days ahead, rows per focus step by default (this browser can switch to
// project, remembered in localStorage). Finished work: the last 6 hours, or the whole last day with one button
// (TIMELINE-CALM-1, timelinePast), remembered the same way. Colors only from the theme tokens (board.css .tl-*).
// T-B: with board.timelineDrag on, order can be changed here (never time): board/timelinemove.js has the drag, the
// keyboard moves, the preview and the save; this file marks what can move and calls it.
// T-C: each focus step row has a shaded band from P50 to P85 (the payload's
// `uncertainty`, lib/scheduleUncertainty.js), its label says "done around X (likely by Y)", the table view has a step
// table with the same numbers, and the notes carry the backtest line (or why there is no band). Tasks get no band.
// The planned bars of a step with a band draw no "Likely range" whisker (the legend drops it when no bar has one), and
// a help line explains a band that starts after its step's last bar.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md): top-level names are shared with the
// other scripts. Called from draw() (board/draw.js) and the polling (api.js, start.js). Tested in
// lib/__tests__/boardUiStats.test.ts.
// =============================================================
'use strict';

const TL_NS = 'http://www.w3.org/2000/svg';
const TL_STORE = 'queue-board-timeline';
/** The height of the time axis above the rows, the least pixels per hour, and the row title column. */
const TL_AXIS = 30;
const TL_PX_PER_HOUR = 9;

/** Is the Timeline tab on (board.timeline in the state)? */
function timelineOn() {
  return t.data?.boardTimeline?.on === true;
}

/** The ranges ahead: days on the axis, and the least pixels per hour as a share of TL_PX_PER_HOUR. */
const TL_RANGES = { days: { days: 3, px: 0.5 }, weeks: { days: 14, px: 0.5 }, months: { days: 31, px: 0.22 } };

/**
 * This browser's choices: { display: 'chart'|'table', rows: 'step'|'project'|'status'|null, range, past } (null rows: the
 * setting; past: 'recent', the last 6 hours of finished work, or 'day'). The status rows and the ranges are for the wide board only (board.css .wide-only); a narrow one draws the
 * steps and the next days, and the saved choice waits.
 */
function timelinePrefs() {
  try {
    const v = JSON.parse(store.getItem(TL_STORE) ?? '{}') ?? {};
    return {
      display: v.display === 'table' ? 'table' : 'chart',
      rows: ['step', 'project', 'status'].includes(v.rows) ? v.rows : null,
      range: Object.hasOwn(TL_RANGES, v.range ?? '') ? v.range : 'days',
      past: v.past === 'day' ? 'day' : 'recent',
    };
  } catch {
    return { display: 'chart', rows: null, range: 'days', past: 'recent' };
  }
}
/** Is the window wide enough for the wide-only controls (the same 1200 px as board.css)? */
const timelineWide = () => window.matchMedia?.('(min-width: 1200px)')?.matches === true;
function saveTimelinePrefs(p) {
  store.setItem(TL_STORE, JSON.stringify(p));
}
const timelineRows = () => {
  const rows = timelinePrefs().rows ?? 'step';
  return rows === 'status' && !timelineWide() ? 'step' : rows;
};
const timelineRange = () => TL_RANGES[timelineWide() ? timelinePrefs().range : 'days'];

/**
 * The data-focus key of what had focus in the view (a switch button, a bar, a table link), so a redraw (new data, a
 * switch) puts focus back on the same thing instead of dropping it to the page.
 */
let tlFocus = null;

/**
 * BOARD-LAZY-LOAD-1: the schedule in parts (GET /api/schedule?part=, lib/queueTimeline.js TIMELINE_PARTS) through the
 * shared helper (board/lazyParts.js): the bars first (the first paint), then the band and the backtest, which take
 * seconds on a big queue. Each part is asked with its version ("unchanged" draws nothing). Made on the first fetch.
 */
let tlParts = null;
/** A redraw asked for by the caller (a new state) that the round has not drawn yet. */
let tlRedraw = false;
function timelineParts() {
  tlParts ??= lazyParts({
    api: (u) => api(u),
    url: (part, version) => `/api/schedule?part=${part}${version ? `&version=${encodeURIComponent(version)}` : ''}`,
    order: () => [['bars'], ['band', 'backtest']],
    key: () => 'timeline',
    draw: () => {
      timelineMerge();
      timelineShow();
    },
    done: () => {
      if (tlRedraw) timelineShow();
    },
  });
  return tlParts;
}
/** The parts into t.timeline: data (the bars with the band and the backtest when they are in), error, and what is on its way. */
function timelineMerge() {
  const p = timelineParts();
  const bars = p.get('bars');
  const band = p.get('band');
  const backtest = p.get('backtest');
  t.timeline.error = bars?.error ?? null;
  if (bars?.data) {
    t.timeline.data = { ...bars.data, uncertainty: band?.data?.uncertainty ?? null, backtest: backtest?.data?.backtest ?? null };
    t.timeline.version = bars.version;
  }
  t.timeline.later = {
    pending: !band?.data && !band?.error,
    error: band?.error ?? backtest?.error ?? null,
  };
}
/** Draws the Timeline if it is shown; T-B: while a move is lifted or previewed the redraw waits (board/timelinemove.js catches up). */
function timelineShow() {
  tlRedraw = false;
  if (t.view !== 'timeline') return;
  if (tlHeld()) t.pending = true;
  else draw();
}
/**
 * Fetches the schedule in parts. Draws each part that changed as it lands, or once at the end with `redraw` (after a
 * new state, whose draw was left to this fetch). A call while a round runs is kept and runs after it.
 */
async function getTimeline(redraw = false) {
  if (!t.key || !timelineOn()) {
    if (redraw && t.view === 'timeline') draw();
    return;
  }
  if (redraw) tlRedraw = true;
  await timelineParts().fetch();
}

/** An SVG element with attributes (text via the `text` key, never as markup). */
function svgEl(tag, attr = {}, ...children) {
  const e = document.createElementNS(TL_NS, tag);
  for (const [k, v] of Object.entries(attr)) {
    if (v == null || v === false) continue;
    if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c) e.append(c);
  return e;
}

/** A segmented switch (role group, aria-pressed), as the graph's Setup and the Plans views use. */
function timelineSwitch(label, options, current, choose, extra = '') {
  return el(
    'div',
    { class: `toggles tl-switch${extra}`, role: 'group', 'aria-label': label },
    ...options.map(([value, text, own]) =>
      el('button', {
        type: 'button',
        class: `toggles-button${own ?? ''}`,
        'aria-pressed': value === current ? 'true' : 'false',
        'data-focus': `tl:${label}:${value}`,
        text,
        onclick: () => {
          if (value === current) return;
          choose(value);
          tlFocus = `tl:${label}:${value}`;
          draw();
        },
      }),
    ),
  );
}

/** "around Mon 14:30" for a step's end (rounded to the half hour): the only time the tab shows as a clock. */
function aroundStepEnd(ms) {
  const half = 30 * 60_000;
  const d = new Date(Math.round(ms / half) * half);
  const text = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return `around ${text.replace(',', '')}`;
}

/** The words under a row title: the step's end, the later ones and the ones that cannot start. */
function rowNotes(g) {
  const out = [];
  // T-C: with a band the step says both ends of it: "done around X (likely by Y)".
  if (g.end != null) out.push(`done ${aroundStepEnd(g.end)}${g.likelyBy != null ? ` (likely by ${aroundStepEnd(g.likelyBy).replace(/^around /, '')})` : ''}`);
  if (g.later) out.push(`${g.later} after the horizon`);
  if (g.unscheduled) out.push(`${g.unscheduled} cannot start`);
  return out.join(', ');
}

/** The chart: the fixed title column and the scrolling SVG. */
// A turned phone or a narrowed window gets the chart again at its new width (the title column, the pixel scale and the
// lanes all follow it), at most once per 150 ms while the window is dragged, and only when the width really changed.
let tlDrawnWidth = 0;
// T-C follow-up: the layout of the chart drawn last (the legend and the band help line read it).
let tlDrawnLay = null;
let tlResizeTimer = 0;
window.addEventListener('resize', () => {
  if (tlResizeTimer) return;
  tlResizeTimer = setTimeout(() => {
    tlResizeTimer = 0;
    if (t.view !== 'timeline' || !t.timeline.data) return;
    if (Math.abs((main.clientWidth || 1000) - tlDrawnWidth) >= 16) draw();
  }, 150);
});

/** Where the chart scrolls so the now line stands near the left, with some of the ran part before it. */
let tlNowX = 0;
const tlNowScroll = (scroller) => Math.max(0, tlNowX - scroller.clientWidth * 0.25);

/** The Today button: brings the now line back into view after a scroll. */
function timelineToday() {
  const scroller = main.querySelector('.tl-scroll');
  if (!scroller) return;
  scroller.scrollLeft = tlNowScroll(scroller);
  scroller.scrollIntoView?.({ block: 'nearest' });
}

/**
 * TIMELINE-CALM-1: which finished work is shown and how many finished tasks that hides, with the one button that shows
 * the whole last day and goes back. The chart and the table follow the same choice.
 */
function timelinePast(d, prefs) {
  const recent = prefs.past === 'recent';
  const { hidden } = window.QueueTimelineLayout.finishedIn(d, prefs.past);
  return el(
    'div',
    { class: 'tl-past' },
    el('p', {
      class: 'tl-intro',
      text: !recent
        ? 'Finished work from the whole last day.'
        : `Finished work from the last 6 hours.${hidden ? ` ${hidden} finished task${hidden === 1 ? '' : 's'} from earlier in the last day ${hidden === 1 ? 'is' : 'are'} hidden.` : ''}`,
    }),
    el('button', {
      type: 'button',
      class: 'button button-outline button-small',
      'data-focus': 'tl:past',
      text: recent ? 'Show the whole last day' : 'Show the last 6 hours',
      onclick: () => {
        saveTimelinePrefs({ ...prefs, past: recent ? 'day' : 'recent' });
        tlFocus = 'tl:past';
        draw();
      },
    }),
  );
}

function timelineChart(d, rows, horizon, range = TL_RANGES.days, past = 'recent') {
  const TL = window.QueueTimelineLayout;
  tlDrawnWidth = main.clientWidth || 1000;
  const w = TL.windowOf(d, { horizonDays: horizon, fill: range !== TL_RANGES.days, past });
  const narrow = (main.clientWidth || 1000) < 640;
  const titleWidth = narrow ? 104 : 190;
  const room = Math.max(200, (main.clientWidth || 1000) - titleWidth - (narrow ? 34 : 50));
  const hours = (w.to - w.from) / 3_600_000;
  const width = Math.round(Math.max(room, hours * TL_PX_PER_HOUR * (narrow ? 1 : range.px)));
  const sc = TL.scale(w, width);
  const lay = TL.layout(rows, sc);
  tlDrawnLay = lay;
  const height = TL_AXIS + lay.height;
  const svg = svgEl('svg', {
    class: 'tl-svg',
    width,
    height,
    viewBox: `0 0 ${width} ${height}`,
    role: 'group',
    'aria-label': `Timeline chart, ${horizon} day${horizon === 1 ? '' : 's'} ahead. The table view has the same tasks.`,
  });
  // The hatch for "waits on you" (a pattern as well as a color, so color is never the only signal).
  svg.append(
    svgEl(
      'defs',
      {},
      svgEl(
        'pattern',
        { id: 'tl-hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
        svgEl('rect', { class: 'tl-hatch-bg', width: 6, height: 6 }),
        svgEl('line', { class: 'tl-hatch-line', x1: 0, y1: 0, x2: 0, y2: 6 }),
      ),
    ),
  );
  // The axis: ticks with labels, a line per tick down through the rows (stronger at midnight).
  const axis = svgEl('g', { class: 'tl-axis', 'aria-hidden': 'true' });
  const nowAt = sc.x(w.now);
  for (const k of TL.ticks(w, width)) {
    const x = sc.x(k.ms);
    axis.append(svgEl('line', { class: k.major ? 'tl-grid major' : 'tl-grid', x1: x, x2: x, y1: TL_AXIS - 6, y2: height }));
    // A tick's label right at the "now" word would touch it; the grid line stays, the word "now" wins.
    if (!k.major && x > nowAt - 34 && x < nowAt + 26) continue;
    axis.append(svgEl('text', { class: k.major ? 'tl-tick major' : 'tl-tick', x: x + 3, y: 13, text: k.label }));
  }
  axis.append(svgEl('line', { class: 'tl-axis-line', x1: 0, x2: width, y1: TL_AXIS - 0.5, y2: TL_AXIS - 0.5 }));
  svg.append(axis);
  // The rows: a line between them and the notes in each row's head line, after the now line so they are in view.
  const nowX = sc.x(w.now);
  const heads = svgEl('g', { class: 'tl-rows', 'aria-hidden': 'true' });
  for (const g of lay.groups) {
    const y = TL_AXIS + g.y;
    if (g.y > 0) heads.append(svgEl('line', { class: 'tl-row-line', x1: 0, x2: width, y1: y + 0.5, y2: y + 0.5 }));
    const note = rowNotes(g);
    if (note) heads.append(svgEl('text', { class: 'tl-row-note', 'data-row': g.key, x: Math.min(width - 4, nowX + 6), y: y + 15, text: note }));
    // T-C: the step's band from P50 to P85, shaded behind its bars (cut at the axis end, with the more mark).
    if (g.band && g.band.x1 > g.band.x0) {
      const top = y + 20;
      const bottom = y + g.h - 6;
      heads.append(svgEl('rect', { class: 'tl-step-band', x: g.band.x0, y: top, width: g.band.x1 - g.band.x0, height: Math.max(4, bottom - top), rx: 3 }));
      if (g.band.clipped) heads.append(svgEl('path', { class: 'tl-more', d: `M${width - 7} ${top + 2} l5 5 l-5 5` }));
    }
    if (g.endX != null) {
      const top = y + 20;
      const bottom = y + g.h - 6;
      heads.append(svgEl('line', { class: 'tl-step-end', x1: g.endX, x2: g.endX, y1: top, y2: bottom }));
      heads.append(svgEl('path', { class: 'tl-step-end-mark', d: `M${g.endX} ${top - 5} l4 5 l-4 5 l-4 -5 z` }));
    }
  }
  svg.append(heads);
  // The bars: each one a button (Enter opens the card) with its words as the name; the title is the tooltip. T-B: a
  // planned bar in a step row can also be moved (board/timelinemove.js: Space lifts, or drag it up or down).
  const bars = svgEl('g', { class: 'tl-bars' });
  for (const b of lay.bars) {
    const y = TL_AXIS + b.y;
    const mid = y + b.h / 2;
    const movable = tlMovable(b.id);
    const g = svgEl('g', {
      class: `tl-bar ${b.kind}${b.over ? ' over' : ''}${movable && t.marked.has(b.id) ? ' marked' : ''}`,
      role: 'button',
      tabindex: '0',
      'aria-label': b.label,
      'aria-describedby': movable ? 'tl-move-help' : null,
      'data-id': b.id,
      'data-focus': `tl:bar:${b.id}`,
      'data-movable': movable ? 'true' : null,
      onclick: (e) => {
        if (tlBarClick(e, b)) return;
        openPanel(b.id);
      },
      onpointerdown: movable ? (e) => tlPointerDown(e, { id: b.id }) : null,
      onkeydown: (e) => {
        if (tlBarKey(e, b)) return;
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        openPanel(b.id);
      },
    });
    // tbx: the tooltip also says how the bar moves, or why it cannot (ran, running, projects as rows).
    g.append(svgEl('title', { text: tlBarTitle(b) }));
    const rect = (cls, x0, x1, yy = y, hh = b.h) =>
      svgEl('rect', { class: cls, x: x0, y: yy, width: Math.max(2, x1 - x0), height: hh, rx: 3 });
    if (b.kind === 'ran') {
      for (const p of b.phases)
        g.append(p.phase === 'track' ? rect('tl-track', p.x0, p.x1) : rect(p.phase === 'parked' ? 'tl-review tl-parked' : 'tl-review', p.x0, p.x1, y + b.h / 4, b.h / 2));
    } else if (b.kind === 'running') {
      g.append(rect('tl-ran-part', b.x0, b.nowX));
      if (b.x1 > b.nowX) g.append(rect('tl-rest-part', b.nowX, b.x1));
    } else {
      if (b.wait && b.wait.x1 > b.wait.x0) g.append(rect('tl-wait', b.wait.x0, b.wait.x1));
      g.append(rect('tl-planned', b.x0, b.x1));
    }
    // The likely range (rough): a thin line with end ticks, through the bar.
    if (b.bandX0 != null && b.bandX1 > b.bandX0) {
      g.append(svgEl('line', { class: 'tl-band', x1: b.bandX0, x2: b.bandX1, y1: mid, y2: mid }));
      for (const x of [b.bandX0, b.bandX1]) g.append(svgEl('line', { class: 'tl-band', x1: x, x2: x, y1: mid - 4, y2: mid + 4 }));
    }
    if (b.clippedRight) g.append(svgEl('path', { class: 'tl-more', d: `M${width - 7} ${y + 2} l5 ${b.h / 2 - 2} l-5 ${b.h / 2 - 2}` }));
    // The label place comes from the layout (inside when it fits, else after the bar), which also packed the lanes so
    // that labels outside their bar never overlap.
    // BOARD-QA-1912-1 (M2): a label inside a bar that waits on the owner starts on the hatched part (the layout puts it
    // at the wait's start), so it gets that part's text color and a halo (board.css .on-wait).
    const onWait = b.kind !== 'running' && b.wait && b.wait.x1 > b.wait.x0 && b.text.x < b.wait.x1;
    const where = !b.text.inside ? ' outside' : b.text.on === 'rest' ? ' on-rest' : onWait ? ' on-wait' : '';
    g.append(svgEl('text', { class: `tl-bar-text${where}`, x: b.text.x, y: mid + 4, text: b.id }));
    bars.append(g);
  }
  svg.append(bars);
  // The now line over everything, with its word in the axis.
  svg.append(
    svgEl(
      'g',
      { class: 'tl-now', 'aria-hidden': 'true' },
      svgEl('line', { x1: nowX, x2: nowX, y1: 0, y2: height }),
      svgEl('text', { x: nowX + 4, y: TL_AXIS - 9, text: 'now' }),
    ),
  );

  // T-B: a focus step's title is a button that moves the step (Space lifts, or drag it up or down); the other titles
  // stay hidden from screen readers (the bars and the table carry the same words).
  const stepMoves = tlDragOn() && tlSteps.length > 1;
  const titles = el(
    'div',
    // Sizes as CSS variables through the style object (the CSP allows no style attribute).
    { class: 'tl-titles', '--tl-w': `${titleWidth}px`, 'aria-hidden': stepMoves ? null : 'true' },
    el('div', { class: 'tl-title-axis', '--tl-h': `${TL_AXIS}px`, 'aria-hidden': 'true' }),
    ...lay.groups.map((g) => {
      const moves = stepMoves && g.stage != null && tlSteps.some((s) => s.stage === g.stage);
      return el(
        'div',
        {
          class: `tl-title ${g.kind}${moves ? ' movable' : ''}`,
          '--tl-h': `${g.h}px`,
          'data-stage': g.stage ?? null,
          ...(moves
            ? {
                role: 'button',
                tabindex: '0',
                'aria-label': `Step ${g.step + 1} (${g.name})`,
                'aria-describedby': 'tl-step-help',
                'data-focus': `tl:step:${g.stage}`,
                onkeydown: (e) => tlStepKey(e, g.stage),
                onpointerdown: (e) => tlPointerDown(e, { stage: g.stage }),
              }
            : { 'aria-hidden': stepMoves ? 'true' : null }),
        },
        el('span', { class: 'tl-title-text', text: g.title }),
      );
    }),
  );
  tlNowX = nowX;
  tlSetChart(svg, lay);
  const scroller = el('div', { class: 'tl-scroll', tabindex: '0', role: 'region', 'aria-label': 'Timeline chart, scrolls sideways' }, svg);
  const frame = el('div', { class: 'tl-frame' }, titles, scroller);
  // Start with the now line near the left when the chart is wider than its box (the ran part a scroll away).
  window.requestAnimationFrame?.(() => {
    if (scroller.scrollWidth > scroller.clientWidth) scroller.scrollLeft = tlNowScroll(scroller);
  });
  return frame;
}

/** The legend: each mark with its word (shapes and patterns as well as colors). */
// T-C follow-up: `withWhisker` false drops "Likely range" when no bar draws one (every planned bar sits in a step with
// its own band and nothing runs).
function timelineLegend(withBand = false, withWhisker = true) {
  const item = (cls, text) =>
    el(
      'li',
      { class: 'tl-legend-item' },
      (() => {
        const s = svgEl('svg', { class: 'tl-legend-mark', width: 28, height: 14, viewBox: '0 0 28 14', 'aria-hidden': 'true' });
        if (cls === 'tl-band') {
          s.append(svgEl('line', { class: 'tl-band', x1: 2, x2: 26, y1: 7, y2: 7 }));
          s.append(svgEl('line', { class: 'tl-band', x1: 2, x2: 2, y1: 3, y2: 11 }));
          s.append(svgEl('line', { class: 'tl-band', x1: 26, x2: 26, y1: 3, y2: 11 }));
        } else if (cls === 'tl-now') s.append(svgEl('line', { class: 'tl-now-mark', x1: 14, x2: 14, y1: 0, y2: 14 }));
        else if (cls === 'tl-step-end') s.append(svgEl('path', { class: 'tl-step-end-mark', d: 'M14 2 l5 5 l-5 5 l-5 -5 z' }));
        else if (cls === 'tl-review') s.append(svgEl('rect', { class: cls, x: 1, y: 4, width: 26, height: 6, rx: 2 }));
        else s.append(svgEl('rect', { class: cls, x: 1, y: 1, width: 26, height: 12, rx: 3 }));
        return s;
      })(),
      el('span', { text }),
    );
  return el(
    'ul',
    { class: 'tl-legend', 'aria-label': 'Legend' },
    item('tl-track', 'Ran (track)'),
    item('tl-review', 'Review and merge'),
    item('tl-ran-part', 'Running'),
    item('tl-planned', 'Planned, rough'),
    withWhisker ? item('tl-band', 'Likely range') : null,
    item('tl-wait', 'Waits on you'),
    item('tl-step-end', 'Step done, around'),
    withBand ? item('tl-step-band', 'Step done in here: from typical finish to safe estimate (85 %)') : null,
    item('tl-now', 'Now'),
  );
}

/** T-C: "around Mon 14:30" or a dash, for the step table. */
const tlAround = (ms) => (ms == null ? '-' : aroundStepEnd(ms));

/** T-C: the steps as a table (the same numbers as the chart's step rows): done around (P50) and likely by (P85). */
function timelineStepTable(rows) {
  const tb = window.QueueTimelineLayout.stepTable(rows);
  if (!tb.rows.length) return null;
  return el(
    'div',
    { class: 'tl-table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Focus steps table' },
    el(
      'table',
      { class: 'tl-table tl-step-table' },
      el('caption', { text: 'The focus steps: done around the typical finish, likely by the safe estimate (85 %)' }),
      el('thead', {}, el('tr', {}, ...tb.columns.map((c) => el('th', { scope: 'col', text: c })))),
      el(
        'tbody',
        {},
        ...tb.rows.map((r) =>
          el(
            'tr',
            {},
            el('th', { scope: 'row', text: r.title }),
            el('td', { text: String(r.tasks) }),
            el('td', { class: 'tl-nowrap', text: tlAround(r.end) }),
            el('td', { class: 'tl-nowrap', text: r.likelyBy == null ? '-' : tlAround(r.likelyBy).replace(/^around /, '') }),
          ),
        ),
      ),
    ),
  );
}

/** The button that opens a task's card: the id and the title, or only the id for a task without one. */
function timelineTask(id, title, focus) {
  return el(
    'button',
    { type: 'button', class: 'll-open', 'data-focus': focus, onclick: () => openPanel(id) },
    el('span', { class: 'll-id', text: id }),
    title ? ` ${title}` : null,
  );
}

/** Below this width of the board the table is two-line rows (a phone, half a window). */
const TL_TABLE_MIN = 900;
/** The folds of the table and the states (timelineLayout.js tableRows) in each. Finished is closed at first. */
const TL_FOLDS = [
  { key: 'running', label: 'Running', states: ['Running', 'Waits for review', 'Parked'] },
  { key: 'planned', label: 'Planned', states: ['Planned', 'Waits on you'] },
  { key: 'cannot', label: 'Cannot start', states: ['Cannot start'] },
  { key: 'finished', label: 'Finished', states: ['Ran'], open: false },
];
/** A state's word in the table, where it is not the layout's own. */
const TL_STATE_WORDS = { Ran: 'Finished', Parked: 'On hold' };

/**
 * The table view: the same tasks, folded by Running, Planned, Cannot start and Finished (board/longlist.js), with one
 * header that stays in view, or as two-line rows where a table is too wide.
 */
function timelineTable(d, rows) {
  const tb = window.QueueTimelineLayout.tableRows(rows, d);
  tlDrawnWidth = main.clientWidth || 1000;
  // A state with no fold of its own goes under Planned, so no task is ever left out.
  const foldOf = (r) => TL_FOLDS.find((f) => f.states.includes(r.state)) ?? TL_FOLDS[1];
  const groups = TL_FOLDS.map((f) => ({ key: f.key, label: f.label, fold: true, open: f.open, rows: tb.rows.filter((r) => foldOf(r) === f) }));
  // "Ran and running" is the chart's row for all of them, so it says nothing here: the project does.
  const ran = new Set(rows.filter((r) => r.kind === 'ran').map((r) => r.title));
  const place = (r) => (ran.has(r.row) ? (d.projectTitles?.[d.projects?.[r.id]] ?? d.projects?.[r.id] ?? '') : r.row);
  const stateOf = (r) => TL_STATE_WORDS[r.state] ?? r.state;
  const noteOf = (r) => (r.note || r.state === 'Cannot start' ? reasonInWords(r.note) : '');
  // T-B: with the drag on, a planned task in a step row has Move up and Move down (the same preview as a drop).
  const moves = tlPlace.size > 0;
  // `short`: "Up" and "Down", to fit on the second line of a two-line row; the name for a screen reader is the same.
  const moveButtons = (id, short = false) => {
    const p = tlPlace.get(id);
    if (!p) return [];
    const i = p.order.indexOf(id);
    const button = (dir, delta, off) =>
      el('button', {
        type: 'button',
        class: 'button button-muted button-small',
        text: short ? { up: 'Up', down: 'Down' }[dir] : `Move ${dir}`,
        'aria-label': `Move ${id} ${dir}`,
        'data-focus': `tl:mv:${id}:${dir}`,
        disabled: off,
        onclick: () => tlTableMove(id, delta),
      });
    return [button('up', -1, i <= 0), button('down', 1, i >= p.order.length - 1)];
  };
  const list = {
    key: 'timeline-table',
    label: 'Timeline table',
    groups,
    per: 'group',
    rowKey: (r) => r.id,
    // A task moved past the first rows is still drawn, so its Move button keeps the focus.
    keep: /^tl:mv:(.+):(?:up|down)$/.exec(tlFocus ?? '')?.[1],
  };
  if (tlDrawnWidth < TL_TABLE_MIN)
    return longList({
      ...list,
      level: 3,
      row: (r) => {
        // The state and the row's place only where they are not the fold's own name.
        const words = [stateOf(r), r.starts, r.takes, r.state === 'Cannot start' ? '' : place(r)].filter((x) => x && x !== foldOf(r).label);
        const buttons = moveButtons(r.id, true);
        return [
          timelineTask(r.id, r.title, `tl:row:${r.id}`),
          words.length || buttons.length
            ? el('div', { class: 'll-second' }, el('p', { class: 'll-meta', text: words.join(', ') }), buttons.length ? el('div', { class: 'll-row-buttons' }, buttons) : null)
            : null,
          noteOf(r) ? longText({ key: `tl:note:${r.id}`, text: noteOf(r) }) : null,
        ];
      },
    });
  return longList({
    ...list,
    table: { caption: 'The timeline as a table: rough, relative times only', columns: [...tb.columns, ...(moves ? ['Order'] : [])] },
    row: (r) =>
      el(
        'tr',
        {},
        el('th', { scope: 'row' }, timelineTask(r.id, r.title, `tl:row:${r.id}`)),
        el('td', { text: place(r) || '-' }),
        el('td', { class: 'tl-nowrap', text: stateOf(r) }),
        el('td', { class: 'tl-nowrap', text: r.starts || '-' }),
        el('td', { class: 'tl-nowrap', text: r.takes || '-' }),
        el('td', {}, noteOf(r) ? longText({ key: `tl:note:${r.id}`, text: noteOf(r) }) : null),
        moves ? el('td', { class: 'tl-move-cell' }, moveButtons(r.id)) : null,
      ),
  });
}

/** What cannot start, one group per reason (under the chart; the table has them as rows). */
function timelineCannot(d) {
  const rows = (d.schedule?.unscheduled ?? []).map((u) => ({ id: u.id, title: d.titles?.[u.id] ?? '', reason: u.reason }));
  if (!rows.length) return null;
  return el(
    'section',
    { class: 'tl-cannot', 'aria-labelledby': 'tl-cannot-title' },
    el('h3', { id: 'tl-cannot-title', class: 'tl-sub', text: `Cannot start (${rows.length})` }),
    longList({
      key: 'timeline-cannot',
      label: 'Cannot start',
      groups: reasonGroups(rows, (r) => r.reason),
      rowKey: (r) => r.id,
      row: (r) => timelineTask(r.id, r.title, `tl:cannot:${r.id}`),
    }),
  );
}

/** The Timeline view. */
function drawTimeline() {
  const TL = window.QueueTimelineLayout;
  const prefs = timelinePrefs();
  const by = timelineRows();
  const range = timelineRange();
  const horizon = TL.horizonDays(range.days);
  const d = t.timeline.data;
  const head = el(
    'div',
    { class: 'stat-head tl-head' },
    el('h2', { class: 'decide-heading', text: 'Timeline' }),
    toggletip('timeline.page', { label: 'Timeline' }),
    el('span', { class: 'top-fill' }),
    prefs.display === 'chart'
      ? el('button', {
          type: 'button',
          class: 'button button-outline tl-today wide-only',
          'data-focus': 'tl:today',
          title: 'Scroll the chart back to now',
          text: 'Today',
          onclick: timelineToday,
        })
      : null,
    timelineSwitch(
      'Range',
      [['days', 'Days'], ['weeks', 'Weeks'], ['months', 'Months']],
      prefs.range,
      (v) => saveTimelinePrefs({ ...prefs, range: v }),
      ' wide-only',
    ),
    timelineSwitch(
      'Rows',
      [['step', 'Focus steps'], ['project', 'Projects'], ['status', 'Status', ' wide-only']],
      by,
      (v) => saveTimelinePrefs({ ...prefs, rows: v }),
    ),
    timelineSwitch('Show as', [['chart', 'Chart'], ['table', 'Table']], prefs.display, (v) => saveTimelinePrefs({ ...prefs, display: v })),
  );
  const view = el(
    'section',
    {
      class: 'tl-view',
      'aria-label': 'Timeline',
      onfocusin: (e) => {
        tlFocus = e.target?.dataset?.focus ?? e.target?.closest?.('[data-focus]')?.dataset?.focus ?? null;
      },
    },
    head,
  );
  main.append(view);
  if (!timelineOn()) {
    view.append(el('p', { class: 'empty', text: 'The Timeline tab is off (board.timeline in Settings, Board).' }));
    return;
  }
  if (!d) {
    view.append(
      t.timeline.error
        ? el('p', { class: 'empty', text: `Could not build the timeline: ${t.timeline.error}` })
        : lazyPending('Playing the queue forward …'),
    );
    return;
  }
  const s = d.schedule ?? {};
  const slots = s.slots?.slots;
  view.append(
    el('p', {
      class: 'tl-intro',
      text: `The queue played forward ${horizon} day${horizon === 1 ? '' : 's'} with ${slots ?? '?'} slot${slots === 1 ? '' : 's'}. Times are rough.`,
    }),
  );
  view.append(timelinePast(d, prefs));
  const rows = TL.buildRows(d, { by, horizonDays: horizon, past: prefs.past });
  // T-B: the drag for order (board/timelinemove.js): which tasks and steps can move, the words for a screen reader and
  // the live region that says each move.
  tlSetRows(rows, by);
  tlChart = null;
  if (tlDragOn()) {
    view.append(
      el('p', { id: 'tl-live', class: 'hidden-for-eye', role: 'status', 'aria-live': 'polite' }),
      el('p', {
        id: 'tl-move-help',
        class: 'hidden-for-eye',
        text: 'Space lifts it to change its place in the step; Enter opens the card.',
      }),
      el('p', { id: 'tl-step-help', class: 'hidden-for-eye', text: 'Space lifts the step to change the focus order.' }),
    );
  }
  // T-C: a step with a band (enough measured tasks).
  const banded = rows.some((r) => r.likelyBy != null);
  const table = prefs.display === 'table';
  if (!rows.length) {
    view.append(el('p', { class: 'empty', text: `Nothing finished in the last ${prefs.past === 'recent' ? '6 hours' : 'day'} and nothing is planned.` }));
    // Nothing is drawn, so there is nothing to explain; what cannot start is still listed.
    const cannot = timelineCannot(d);
    if (cannot) view.append(cannot);
    restoreTimelineFocus(view);
    return;
  }
  const notes = [];
  let legend = null;
  if (table) {
    const steps = banded ? timelineStepTable(rows) : null;
    if (steps) view.append(steps);
    view.append(timelineTable(d, rows));
  } else {
    view.append(timelineChart(d, rows, horizon, range, prefs.past));
    const whiskers = !tlDrawnLay || tlDrawnLay.bars.some((b) => b.bandX0 != null && b.bandX1 > b.bandX0);
    legend = () => timelineLegend(banded, whiskers);
    notes.push('Every bar is rough; only a step says when it is done.');
    if (tlDragOn() && by === 'step' && tlPlace.size)
      notes.push('Drag a bar up or down to change its place in the step, or a step title to change the focus order. Time is calculated, so a sideways drag is refused.');
    // T-C follow-up: a band that starts after its step's last bar looks wrong without a word on why (chart only).
    if (tlDrawnLay?.groups.some((g) => g.bandAfterBars))
      notes.push('The band can start after the last bar: the bars use typical task lengths, some tasks take longer, so the step as a whole usually finishes later.');
  }
  if (s.proposed) notes.push(`${s.proposed} proposed task${s.proposed === 1 ? ' is' : 's are'} not in the plan until approved.`);
  if (s.answer?.basis === 'default')
    notes.push(`An owner question is assumed answered after ${TL.roughDuration(s.answer.minutes)} (fewer than 5 measured answers).`);
  if (s.precision) notes.push(s.precision);
  // T-C: why there is no band, the backtest's precision line, and the Focus forecast when it says something else.
  if (d.uncertainty && !d.uncertainty.enough && d.uncertainty.reason) notes.push(d.uncertainty.reason);
  if (d.uncertainty?.enough && d.backtest?.text) notes.push(d.backtest.text);
  if (d.uncertainty?.agree?.text) notes.push(d.uncertainty.agree.text);
  // The legend and the notes in one closed fold, right under what they explain.
  if (legend || notes.length)
    view.append(
      longFold({
        key: 'timeline-notes',
        label: legend ? 'Legend and notes' : 'Notes',
        build: () => [legend?.(), ...notes.map((n) => el('p', { class: 'tl-note', text: n }))],
      }),
    );
  // BOARD-LAZY-LOAD-1: the band and the backtest come after the bars; while they are on their way, the shared
  // placeholder. What failed is said in the open.
  if (t.timeline.later?.error) view.append(el('p', { class: 'tl-note', text: `Could not work out the likely range per step: ${t.timeline.later.error}` }));
  if (t.timeline.later?.pending) view.append(lazyPending('Working out the likely range per step …'));
  const cannot = table ? null : timelineCannot(d);
  if (cannot) view.append(cannot);
  restoreTimelineFocus(view);
}

/** Focus back on what had it before the redraw (only while focus was in the view; never steals it from elsewhere). */
function restoreTimelineFocus(view) {
  if (!tlFocus) return;
  const a = document.activeElement;
  if (a && a !== document.body && !view.contains(a)) return;
  const at = (key) => view.querySelector(`[data-focus="${CSS.escape(key)}"]:not([disabled])`);
  // A task moved to the first or last place cannot go further that way: its other Move button, or the task itself.
  const [, id, dir] = /^tl:mv:(.+):(up|down)$/.exec(tlFocus) ?? [];
  const next = at(tlFocus) ?? (id ? (at(`tl:mv:${id}:${dir === 'up' ? 'down' : 'up'}`) ?? at(`tl:row:${id}`)) : null);
  next?.focus({ preventScroll: true });
}
