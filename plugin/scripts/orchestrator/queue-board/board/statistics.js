// =============================================================
// statistics.js: the Statistics tab (inline SVG, the colors from the CSS variables via the classes in
// board.css).
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them, as when they were one
// board.js. Code that runs while a script loads may only use names from the scripts before it.
// =============================================================
'use strict';

// ---- Statistics (inline SVG, the colors from the CSS variables via the classes in board.css) ----
const SVG_NS = 'http://www.w3.org/2000/svg';
function s(tag, attr, ...children) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attr ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'text') e.textContent = v;
    else e.setAttribute(k, String(v));
  }
  for (const b of children.flat()) if (b != null && b !== false) e.append(b);
  return e;
}
/**
 * The tip of a chart element (ST-A): attributes for s(), { 'data-tip': text }, shown by tips.js (TIP-1) at once along a
 * row of bars and on hover, never a native SVG <title> (slow, unstyled). Spread them into the element's attributes.
 */
const tips = (text) => ({ 'data-tip': String(text ?? '') });
/** "$25", "$2.5", "$0.25": the money axes say their unit (ST-A); axisTop picks a top whose ticks read as their value. */
const axisMoney = (v) => `$${counts(v, Number.isInteger(v) ? 0 : Number.isInteger(v * 10) ? 1 : 2)}`;
/** The line a chart draws instead of empty axes when it has no value above zero (ST-A). */
const emptyChart = (text) => el('p', { class: 'empty graph-empty', text: text ?? 'No data in the window yet.' });
const CLASS_CSS = { K: 's-K', D: 's-D', 'D+': 's-Dp', U: 's-U' };
/**
 * STATS-THINKING-BOX-1: the one-line meaning of a track class label (K, D, D+, U) for its hover tip, from the one map in
 * helptexts.js (HELP_TEXTS 'stat.class.<K|D|Dp|U>'), so every chart and table says the same. Null for an unknown label.
 */
function classTip(label) {
  const id = { K: 'K', D: 'D', 'D+': 'Dp', U: 'U' }[String(label ?? '')];
  const map = typeof HELP_TEXTS === 'object' && HELP_TEXTS ? HELP_TEXTS : null;
  return id && map && Object.prototype.hasOwnProperty.call(map, `stat.class.${id}`) ? (map[`stat.class.${id}`]?.tip ?? null) : null;
}
const counts = (x, d = 0) =>
  Number(x ?? 0).toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
/**
 * "$11.82", "$250": money on the board in the same form as the chart axes (axisMoney), so a chart's axis, its per-day
 * values and its summary read alike (STATS-DAY-A11Y-1; the tips said "11.82 USD" under a "$25" axis before).
 */
const usd = (x) => {
  const n = Number(x ?? 0);
  return `${n < 0 ? '-' : ''}$${counts(Math.abs(n), Math.abs(n) >= 100 ? 0 : 2)}`;
};
const date = (day) => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
const thousand = (x) => `${counts(Number(x ?? 0) / 1000)}k`;
/** "25 min", "1 h 38 min" (the board's other rooms; Statistics reads statDuration). */
function duration(min) {
  if (min == null) return 'no data';
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
/** ST-B: the one duration form of the Statistics tab: "under 1 min", under 60 min "38 min", under 48 h "1.6 h", else "2.1 d". */
function statDuration(min) {
  if (min == null || !Number.isFinite(Number(min))) return 'no data';
  const m = Number(min);
  if (m > 0 && Math.round(m) < 1) return 'under 1 min';
  if (Math.round(m) < 60) return `${Math.round(m)} min`;
  if (m < 48 * 60) return `${counts(m / 60, 1)} h`;
  return `${counts(m / 1440, 1)} d`;
}
/** A nice cap for the axis: 1, 2, 2.5 or 5 × 10^n, at least x. */
function roundUp(x) {
  if (!(x > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x) return m * p;
  return 10 * p;
}
/**
 * The axis top for the three ticks 0, top/2 and top, read through the chart's own `format`. roundUp(max) when its ticks
 * read well; otherwise the smallest top from 1, 2, 2.5, 4, 5, 6, 8 × 10^n at least max whose three labels are distinct
 * and say their value (a "1 s" for 0.5 or a "3 s" for 2.5 does not). A small range in whole seconds read "1 s, 1 s, 0 s"
 * before; now it reads "2 s, 1 s, 0 s". A label that is no plain number with a unit ("1k", "1 h 38 min") is checked for
 * distinctness only. Self-contained on purpose: lib/__tests__/queueBoardStatsAxis.test.ts runs this function alone.
 */
function axisTop(max, format) {
  // A money label ("$2.5") is a plain number too (ST-A): the "$" is dropped before the value is compared.
  const plain = /^\$?-?[\d,]*\.?\d+(?: [A-Za-z%]+)?$/;
  const reads = (top) => {
    const values = [0, top / 2, top];
    const labels = values.map((v) => String(format(v)));
    if (new Set(labels).size < 3) return false;
    return labels.every((l, i) => !plain.test(l) || Math.abs(Number(l.split(' ')[0].replace(/[$,]/g, '')) - values[i]) < 1e-9);
  };
  const x = max > 0 ? max : 0;
  let first = 1;
  if (x > 0) {
    const p = 10 ** Math.floor(Math.log10(x));
    first = [1, 2, 2.5, 5, 10].map((m) => m * p).find((t) => t >= x) ?? 10 * p;
  }
  if (reads(first)) return first;
  const start = x > 0 ? Math.floor(Math.log10(x)) : 0;
  for (let e = start; e <= start + 4; e++)
    for (const m of [1, 2, 2.5, 4, 5, 6, 8]) {
      const top = m * 10 ** e;
      if (top >= x && reads(top)) return top;
    }
  return first;
}

/**
 * The drawing width of a chart (S7): a first guess before the cards are on the page, the width of a card on a narrow
 * screen and 560 from 720 px up. The builders read GW while they draw. After the tab is on the page, fitCharts draws
 * every chart again at the width its own card really has (st1), so a 12 unit text stays about 12 px at every screen
 * width: a 560 unit drawing in a 430 px card (three cards per row at 1440) made it about 9 px, and in a 690 px card
 * (two per row) about 15.
 */
let GW = 560;
function graphWidth() {
  const w = main?.clientWidth ?? 0;
  // The board's side padding (16 px each side under 720 px), the card's padding (16 each side) and its border.
  return w > 0 && w < 720 ? Math.max(280, Math.min(560, w - 66)) : 560;
}
/** The narrowest and widest drawing fitCharts makes (a full-width card on a wide screen stops at the widest). */
const GW_MIN = 280;
const GW_MAX = 1400;

/**
 * A chart builder that remembers how it was called, so fitCharts can draw the same chart again at another width. The
 * builder and its arguments ride on the SVG element itself (the chart is dropped with it).
 */
function fitted(build) {
  const make = (o) => {
    const svg = build(o);
    svg._fit = { make, o, at: GW };
    return svg;
  };
  return make;
}
const barGraph = fitted(barGraphAt);
const horizontalGraph = fitted(horizontalGraphAt);
const lineGraph = fitted(lineGraphAt);
const dotStrip = fitted(dotStripAt);

/**
 * Draws every chart under `root` again at the width its card has on screen, when that differs from the width it was
 * drawn at. A chart with no width (in a closed fold, or not laid out) is left as it is; it is fitted when its fold opens.
 */
function fitCharts(root) {
  if (!root) return;
  for (const svg of [...root.querySelectorAll('svg.graph-svg')]) {
    const fit = svg._fit;
    if (!fit) continue;
    const w = Math.round(svg.getBoundingClientRect().width);
    if (!(w > 0)) continue;
    const at = Math.max(GW_MIN, Math.min(GW_MAX, w));
    if (at === fit.at) continue;
    const keep = GW;
    GW = at;
    try {
      svg.replaceWith(fit.make(fit.o));
    } finally {
      GW = keep;
    }
  }
}
// A turned phone or a narrowed window gets charts at its new width, at most once per 150 ms while the window is
// dragged: the whole tab again when the first guess changes (the fold defaults follow it; what was opened or closed
// is remembered), otherwise only the charts whose card changed width.
let statResizeTimer = 0;
window.addEventListener('resize', () => {
  if (statResizeTimer) return;
  statResizeTimer = setTimeout(() => {
    statResizeTimer = 0;
    // A tab's charts can be on the page before the tiles (summary) are in.
    if (t.view !== 'statistics' || !(t.stat?.data || STAT_TABS.some((x) => statPartData(x.key)))) return;
    if (graphWidth() !== GW) draw();
    else fitCharts(main);
  }, 150);
});
// A fold that opens shows charts that had no width while it was closed. The toggle event does not bubble, so the
// listener is on the capture side.
document.addEventListener(
  'toggle',
  (e) => {
    if (t.view === 'statistics' && e.target?.open) fitCharts(e.target);
  },
  true,
);
/** Every how many days a date label is drawn: every second at full width, every fourth on a phone. */
const labelStep = () => (GW < 450 ? 4 : 2);

/**
 * Stacked bars per day. `series`: [{ key, css }]; `stroke`: horizontal line (quota); `line` (optional): one more
 * series drawn as a solid line with points over the bars ({ key, css }), such as "Added" over the finished bars.
 * `mark` (optional): (row) => a short text drawn upright in a day's slot instead of a bar ("no merge"), or null.
 */
function barGraphAt({ rows, series, tipsFor, format, stroke, summary, line, empty, mark }) {
  // No value above zero (a quota line alone is no data): the empty line, not three gridlines and 0/1/2 ticks.
  if (!rows.some((r) => series.some((se) => (r[se.key] ?? 0) > 0) || (line && (r[line.key] ?? 0) > 0) || (mark && mark(r))))
    return emptyChart(empty);
  const B = GW;
  const H = 200;
  const V = 52;
  const HO = 8;
  const TO = 10;
  const BU = 24;
  const ph = H - TO - BU;
  const max = Math.max(
    0,
    ...rows.map((r) => series.reduce((sum, se) => sum + (r[se.key] ?? 0), 0)),
    ...(line ? rows.map((r) => r[line.key] ?? 0) : []),
  );
  const top = axisTop(Math.max(max, stroke?.val ?? 0), format);
  const y = (v) => TO + ph - (v / top) * ph;
  const svg = s('svg', {
    viewBox: `0 0 ${B} ${H}`,
    class: 'graph-svg',
    role: 'img',
    'aria-label': summary,
  });
  for (const v of [0, top / 2, top])
    svg.append(
      s('line', { x1: V, x2: B - HO, y1: y(v), y2: y(v), class: 'axis' }),
      s('text', { x: V - 6, y: y(v) + 4, 'text-anchor': 'end', text: format(v) }),
    );
  const step = (B - V - HO) / rows.length;
  const width = Math.max(4, step * 0.7);
  rows.forEach((r, i) => {
    const x = V + i * step + (step - width) / 2;
    const g = s('g', tips(tipsFor(r)));
    let bottom = 0;
    for (const se of series) {
      const v = r[se.key] ?? 0;
      if (v <= 0) continue;
      g.append(
        s('rect', {
          x,
          y: y(bottom + v),
          width: width,
          height: y(bottom) - y(bottom + v),
          class: se.css,
        }),
      );
      bottom += v;
    }
    // A hidden surface over the whole height, so the tooltip also exists on empty days.
    g.append(s('rect', { x, y: TO, width: width, height: ph, class: 'match' }));
    const m = mark ? mark(r) : null;
    if (m) {
      const mx = x + width / 2 + 4;
      const my = TO + ph - 4;
      g.append(s('text', { x: mx, y: my, class: 'graph-mark', transform: `rotate(-90 ${mx} ${my})`, text: m }));
    }
    svg.append(g);
    if ((rows.length - 1 - i) % labelStep() === 0)
      svg.append(
        s('text', { x: x + width / 2, y: H - 8, 'text-anchor': 'middle', text: date(r.day) }),
      );
  });
  if (line) {
    const cx = (i) => V + i * step + step / 2;
    svg.append(
      s('polyline', { class: `line ${line.css}`, points: rows.map((r, i) => `${cx(i)},${y(r[line.key] ?? 0)}`).join(' ') }),
      ...rows.map((r, i) => s('circle', { cx: cx(i), cy: y(r[line.key] ?? 0), r: 3, class: `point ${line.css}` })),
    );
  }
  if (stroke)
    svg.append(s('line', { x1: V, x2: B - HO, y1: y(stroke.val), y2: y(stroke.val), class: stroke.css, ...tips(stroke.tips) }));
  return svg;
}

/** The width of a value text in the charts' units: about 7.2 a character at the 12 unit font (an estimate). */
const textWidth = (text) => String(text ?? '').length * 7.2;

/** A label as lines of at most `max` characters, broken at a space when there is one: nothing of it is left out. */
function labelLines(label, max) {
  const lines = [];
  let rest = String(label ?? '');
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max);
    const end = space > 0 ? space : max;
    lines.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  return [...lines, rest];
}

/**
 * Where a value text starts so no vertical line runs through it (S1): right after the bar, and past every line that
 * would cross it (`lineXs`, the x of the lines in the same rows). Pushed against the right edge `edge` it is drawn
 * ending there instead. Returns the x and the text anchor.
 */
function valuePlace(barEnd, text, lineXs, edge) {
  const w = textWidth(text);
  let x = barEnd + 6;
  for (const lx of [...lineXs].sort((a, b) => a - b)) if (lx >= x - 3 && lx <= x + w + 3) x = lx + 6;
  return x + w > edge ? { x: edge, anchor: 'end' } : { x, anchor: null };
}

/**
 * Horizontal bars (charts 2 and 4). `rows`: [{ label, strong?, parts: [{ val, css }], tips, text }]. `axisEnd` (optional)
 * is the end of the axis; without it the axis ends at a round number at or above `max`. The value texts are drawn
 * last, so a text lies on top of the lines, and they move past a line that would cross them. `fitText` (optional) makes
 * room for long labels and value texts, up to a third of the width each. When a label does not fit beside its bar, every
 * label of the chart stands whole on its own line above its bar: a cut one can lose the part that tells two rows apart.
 */
function horizontalGraphAt({ groups, max, axisEnd, strokes = [], summary, format, empty, fitText = false }) {
  if (!groups.some((g) => g.rows.some((r) => r.parts.some((d) => d.val > 0)))) return emptyChart(empty);
  const B = GW;
  const room = (key, least) => {
    if (!fitText) return least;
    const widest = Math.max(...groups.flatMap((g) => g.rows.map((r) => textWidth(r[key])))) + 14;
    return Math.max(least, Math.min(widest, Math.round(B / 3)));
  };
  const beside = room('label', GW < 450 ? 72 : 96);
  const above = groups.some((g) => g.rows.some((r) => textWidth(r.label) > beside - 8));
  // Above the bars the left margin only has to hold half of the axis' first number.
  const V = above ? 24 : beside;
  const HO = room('text', GW < 450 ? 64 : 84);
  const TO = 6;
  const BU = 22;
  const ROW = 14;
  const BETWEEN = 4;
  const GROUP = 14;
  const linesOf = (r) => (above ? labelLines(r?.label, Math.floor((B - 8) / textWidth('x'))) : []);
  const height = (g) => g.rows.reduce((sum, r) => sum + (linesOf(r).length + 1) * ROW + BETWEEN, 0) - BETWEEN;
  const H = TO + groups.reduce((sum, g) => sum + height(g) + GROUP, 0) - GROUP + BU;
  const top = axisEnd > 0 ? axisEnd : format ? axisTop(max, format) : roundUp(max);
  const pw = B - V - HO;
  const x = (v) => V + (Math.min(v, top) / top) * pw;
  // The value texts wait until every line is drawn (they go on top).
  const values = [];
  const svg = s('svg', {
    viewBox: `0 0 ${B} ${H}`,
    class: 'graph-svg',
    role: 'img',
    'aria-label': summary,
  });
  for (const v of [0, top / 2, top])
    svg.append(
      s('line', { x1: x(v), x2: x(v), y1: TO, y2: H - BU, class: 'axis' }),
      s('text', { x: x(v), y: H - 6, 'text-anchor': 'middle', text: format(v) }),
    );
  let y = TO;
  // The x of the lines that cross the rows: the global ones (all rows) plus the group's own.
  const globalXs = strokes.map((st) => x(st.val));
  for (const g of groups) {
    // The group's own lines start at its first bar, below a label that stands above it.
    const y0 = y + linesOf(g.rows[0]).length * ROW;
    const lineXs = [...globalXs, ...(g.strokes ?? []).map((st) => x(st.val))];
    for (const r of g.rows) {
      const label = (text, at) =>
        s('text', {
          ...at,
          class: [r.strong && 'label-strong', above && 'label-above'].filter(Boolean).join(' ') || null,
          text,
          // STATS-THINKING-BOX-1: a class label's meaning on hover (classTip).
          ...(r.labelTip ? tips(r.labelTip) : {}),
        });
      for (const text of linesOf(r)) {
        svg.append(label(text, { x: 4, y: y + ROW - 3 }));
        y += ROW;
      }
      if (!above) svg.append(label(r.label, { x: V - 8, y: y + ROW - 3, 'text-anchor': 'end' }));
      const chunk = s('g', tips(r.tips));
      let from = 0;
      for (const d of r.parts) {
        if (!(d.val > 0)) continue;
        chunk.append(
          s('rect', {
            x: x(from),
            y,
            width: x(from + d.val) - x(from),
            height: ROW,
            class: d.css,
          }),
        );
        from += d.val;
      }
      svg.append(chunk);
      const at = valuePlace(x(from), r.text, lineXs, B - 4);
      values.push(
        s('text', { x: at.x, y: y + ROW - 3, 'text-anchor': at.anchor, class: 'value', text: r.text }),
      );
      y += ROW + BETWEEN;
    }
    for (const st of g.strokes ?? [])
      svg.append(s('line', { x1: x(st.val), x2: x(st.val), y1: y0 - 3, y2: y - BETWEEN + 3, class: st.css, ...tips(st.tips) }));
    y += GROUP - BETWEEN;
  }
  for (const st of strokes)
    svg.append(s('line', { x1: x(st.val), x2: x(st.val), y1: TO - 2, y2: H - BU, class: st.css, ...tips(st.tips) }));
  svg.append(...values);
  return svg;
}

/**
 * Lines per day (In versus out). `series`: [{ key, css }]; every series becomes a line with a point per
 * day, and every day has a tooltip over the whole height (like the bar chart).
 */
function lineGraphAt({ rows, series, tipsFor, format, summary, empty }) {
  if (!rows.some((r) => series.some((se) => (r[se.key] ?? 0) > 0))) return emptyChart(empty);
  const B = GW;
  const H = 200;
  const V = 52;
  const HO = 8;
  const TO = 10;
  const BU = 24;
  const ph = H - TO - BU;
  const max = Math.max(0, ...rows.flatMap((r) => series.map((se) => r[se.key] ?? 0)));
  const top = axisTop(max, format);
  const y = (v) => TO + ph - (v / top) * ph;
  const step = (B - V - HO) / rows.length;
  const x = (i) => V + i * step + step / 2;
  const svg = s('svg', {
    viewBox: `0 0 ${B} ${H}`,
    class: 'graph-svg',
    role: 'img',
    'aria-label': summary,
  });
  for (const v of [0, top / 2, top])
    svg.append(
      s('line', { x1: V, x2: B - HO, y1: y(v), y2: y(v), class: 'axis' }),
      s('text', { x: V - 6, y: y(v) + 4, 'text-anchor': 'end', text: format(v) }),
    );
  for (const se of series) {
    svg.append(
      s('polyline', {
        class: `line ${se.css}`,
        points: rows.map((r, i) => `${x(i)},${y(r[se.key] ?? 0)}`).join(' '),
      }),
    );
    for (const [i, r] of rows.entries())
      svg.append(
        s('circle', { cx: x(i), cy: y(r[se.key] ?? 0), r: 3, class: `point ${se.css}` }),
      );
  }
  rows.forEach((r, i) => {
    svg.append(s('g', tips(tipsFor(r)), s('rect', { x: x(i) - step / 2, y: TO, width: step, height: ph, class: 'match' })));
    if ((rows.length - 1 - i) % labelStep() === 0)
      svg.append(s('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', text: date(r.day) }));
  });
  return svg;
}

/** The response time on owner questions: the tab's one duration form (statDuration). */
const length = (min) => statDuration(min);

/**
 * Whether a chart's advice threshold is crossed (ST-A, review P4 and M5): the reason in words when it is, else null. The
 * advice line then shows inline under the chart; otherwise it waits in the card's "?" (the same text and setting
 * buttons). Self-contained on purpose: lib/__tests__/queueBoardTips.test.ts runs this function alone.
 *   quota       { days: [usd per day], quota }     a day over the daily quota
 *   fixShare    { share }                           fix rounds over 25 % of the phase cost
 *   cacheWrite  { share }                           cache write over 30 % of the token cost
 *   nearCap     { near, total }                     more than 1 in 5 tracks over 80 % of the cap
 *   gateWait    { waitP95, gateP50 }                the p95 wait for a gate slot longer than the gate's own p50
 *   queueGrows  { added: [per day], done: [...] }   more added than done in each of the last two weeks (oldest first)
 */
function chartCrossed(kind, x) {
  const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
  if (kind === 'quota') {
    if (!(x.quota > 0)) return null;
    const over = x.days.filter((u) => u > x.quota).length;
    return over ? `${many(over, 'day', 'days')} over the daily quota.` : null;
  }
  if (kind === 'fixShare') return x.share > 25 ? `Fix rounds are ${x.share} % of the cost.` : null;
  if (kind === 'cacheWrite') return x.share > 30 ? `Cache write is ${x.share} % of the token cost.` : null;
  if (kind === 'nearCap') return x.total > 0 && x.near / x.total > 0.2 ? `${x.near} of ${x.total} tracks near the cap.` : null;
  if (kind === 'gateWait')
    return x.waitP95 != null && x.gateP50 != null && x.waitP95 > x.gateP50
      ? `The slow wait (${x.waitP95} s) is longer than a typical check (${x.gateP50} s).`
      : null;
  if (kind === 'queueGrows') {
    if (x.done.length < 14 || x.added.length < 14) return null;
    const week = (a, w) => a.slice(a.length - 7 * (w + 1), a.length - 7 * w).reduce((sum, v) => sum + (v ?? 0), 0);
    return [0, 1].every((w) => week(x.added, w) > week(x.done, w)) ? 'More added than done in each of the last two weeks.' : null;
  }
  return null;
}

/** The advice under a chart whose threshold is crossed: the reason, the registry's `more.text` and its setting buttons. */
function crossedLine(reason, more) {
  return el(
    'p',
    { class: 'graph-advice' },
    el('span', { class: 'graph-advice-q', text: `${reason} ` }),
    more.text,
    more.settings?.length ? el('span', { class: 'graph-advice-keys' }, more.settings.map(settingButton)) : null,
  );
}

/**
 * A chart card (ST-A): its question as the title with one "?" toggletip (`o.help`, a HELP_TEXTS key: the definition,
 * the basis, what to do and the setting buttons), the chart, the explanation (the colours), `o.inline` (a short figure
 * from the data, such as "Fix rounds 18 %") and the advice line only when `o.crossed` (a reason from chartCrossed) is
 * set. A chart with no data (an .empty line from the builders) shows that line alone: no legend, figure or advice.
 */
function graph(title, content, explanation, o = {}) {
  const empty = !!content?.classList?.contains('empty');
  const entry = o.help ? helpText(o.help) : null;
  return el(
    'figure',
    { class: empty ? 'graph graph-is-empty' : 'graph', 'data-help': o.help ?? null },
    el(
      'figcaption',
      null,
      el('span', { class: 'graph-title', text: title }),
      entry ? toggletip(o.help, { label: title }) : null,
    ),
    content,
    empty ? null : dayValuesFold(content),
    !empty && explanation?.length
      ? el(
          'ul',
          { class: 'explanation', 'aria-hidden': 'true' },
          explanation.map(([css, text, stroke, tip]) =>
            el(
              'li',
              // STATS-THINKING-BOX-1: a class entry (K, D, D+, U) carries its meaning as a hover tip.
              tip ? tips(tip) : null,
              el('span', {
                // 'line' is a solid line in the chart ("Added"), true a dashed one (estimate, quota, cap, "Done").
                class: `${stroke === 'line' ? 'draw-line draw-solid' : stroke ? 'draw-line' : 'draw-dot'} ${css}`,
              }),
              text,
            ),
          ),
        )
      : null,
    !empty && o.inline ? el('p', { class: 'graph-remark', text: o.inline }) : null,
    // ST-INSIGHT-ROLES: more visible figure lines, each with its own "?" (`help`, a HELP_TEXTS key) read as the tip.
    ...(empty ? [] : (o.lines ?? []).filter((x) => x?.text).map((x) => remarkLine(x))),
    // STATS-INSIGHTS-2: a compact table under the figures (the cost per task of each class).
    empty ? null : (o.table ?? null),
    !empty && o.crossed && entry?.more?.text ? crossedLine(o.crossed, entry.more) : null,
  );
}

/**
 * The per-day values of a bar or line chart as table rows [day, values] (STATS-DAY-A11Y-1): the same text as each day's
 * hover tip, split at its first ": " ("12.12: $4.10, of which night $1.00" gives ["12.12", "$4.10, of which night
 * $1.00"]). Self-contained on purpose: lib/__tests__/queueBoardStatsDays.test.ts runs this function alone.
 */
function dayValueRows(rows, tipsFor) {
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const text = String(tipsFor(r) ?? '');
    const cut = text.indexOf(': ');
    return cut > 0 ? [text.slice(0, cut), text.slice(cut + 2)] : [String(r?.day ?? ''), text];
  });
}

/**
 * A closed "Values per day" fold under a bar or line chart (STATS-DAY-A11Y-1, WCAG 2.1.1 and 1.4.13): the day tips are
 * on hover only, so a keyboard or screen-reader user reads the same values in a table here. It reads the builder's own
 * arguments from the chart (`_fit`, see fitted), so fitCharts' redraw of the svg leaves it as it is. Null for a chart
 * without day tips (horizontal bars, the dot strip).
 */
function dayValuesFold(content) {
  const o = content?._fit?.o;
  if (typeof o?.tipsFor !== 'function' || !Array.isArray(o.rows) || !o.rows.length) return null;
  return el(
    'details',
    { class: 'stat-fold graph-days' },
    el('summary', { text: 'Values per day' }),
    metricsTableOf(['Day', 'Values'], dayValueRows(o.rows, o.tipsFor)),
  );
}

/**
 * A key figure: name, the large value, a line under it and (optional) a second, smaller detail line. `tone` 'warn'
 * marks a figure past its limit (the detail line then says why in words, so the color is never the only signal).
 */
function tile(name, val, under, detail, tone) {
  return el(
    'div',
    // BOARD-STATS-COMPACT-1: one compact line (name and value); the lines under it are read by a screen reader in place
    // and shown to the eye in the tile's tooltip (hover, or keyboard focus: tabindex). A long name takes two lines.
    { class: tone ? `tile tile-${tone}` : 'tile', tabindex: '0', 'data-tip': tileTip(name, under, detail) },
    el('p', { class: 'tile-name', text: name }),
    // A value in words ("too few answers yet", "no reading") has no digit: the smaller text style, so it does not wrap
    // over two big lines next to the numbers.
    el('p', { class: /\d/.test(String(val)) ? 'tile-value' : 'tile-value tile-value-text', text: val }),
    under ? el('p', { class: 'tile-under hidden-for-eye', text: under }) : null,
    detail ? el('p', { class: 'tile-under tile-detail hidden-for-eye', text: detail }) : null,
  );
}
/** BOARD-STATS-COMPACT-1: a tile's tooltip, "Name: the line under · the detail line". */
function tileTip(name, under, detail) {
  const rest = [under, detail].filter(Boolean).join(' · ');
  return rest ? `${name}: ${rest}` : String(name);
}

/** ST-B: a percentage with one decimal only when it has one ("42 %", "12.5 %"). */
const pctText = (x) => `${counts(x, Number.isInteger(Number(x)) ? 0 : 1)} %`;
/** ST-B: "Tue 4 Nov" for YYYY-MM-DD (the forecast's dates, read as UTC noon so no zone moves the day). */
function dayShort(day) {
  const d = new Date(`${day}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return String(day ?? '');
  const wd = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  const dm = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${wd} ${dm}`;
}

/**
 * ST-B tile 1: cost per merged task, all in (sections.top.costAllIn: the subagents and the orchestrator's own cost over
 * the tasks merged in the window). Subline: the direct median and the orchestrator share; detail: the trend against the
 * window before (an arrow and the figure, never only a color). An older server without costAllIn: keyFigures.costPerMerged.
 */
function costAllInTile(d) {
  const name = 'Cost per merged task';
  const w = d.windowDays;
  const c = d.sections?.top?.costAllIn;
  if (!c) {
    const p = d.keyFigures?.costPerMerged;
    if (!p?.merged) return tile(name, 'no data', `no task merged in the last ${w} days`);
    return tile(name, usd(p.usd_per_merged), `${usd(p.total_usd)} / ${counts(p.merged)} merged (subagents only)`);
  }
  if (!c.merged) return tile(name, 'no data', `no task merged in the last ${w} days (${usd(c.total_usd)} measured)`);
  const under =
    [
      c.direct_median != null ? `direct median ${usd(c.direct_median)}` : null,
      c.direct_day_priced ? `${counts(c.direct_day_priced)} at the price of their day` : null,
      c.share_pct != null ? `orchestrator ${pctText(c.share_pct)}` : null,
    ]
      .filter(Boolean)
      .join(' · ') || `${c.usd == null ? '' : `${usd(c.total_usd)} / `}${counts(c.merged)} merged`;
  // A cost nobody measured (null) is no $0.00, and has no trend.
  const trend =
    c.previous != null && c.usd != null
      ? `${c.usd > c.previous ? '↑' : c.usd < c.previous ? '↓' : '→'} ${usd(c.previous)} the ${w} days before`
      : null;
  return tile(name, c.usd == null ? 'not measured' : usd(c.usd), `all in · ${under}`, trend);
}

/** ST-B tile 2: done against added per day over the window, with the direction in words and an arrow. */
function doneAddedTile(d) {
  const io = d.keyFigures?.inOut;
  const growing = Boolean(d.sections?.top?.growing);
  if (!io) return tile('Done vs added per day', 'no data', `last ${d.windowDays} days`);
  const way =
    io.net > 0
      ? `↑ growing by ${counts(io.net, 1)} a day`
      : io.net < 0
        ? `↓ shrinking by ${counts(-io.net, 1)} a day`
        : '→ as many done as added';
  return tile(
    'Done vs added per day',
    `${counts(io.out, 1)} / ${counts(io.in, 1)}`,
    `done / added · ${way}`,
    growing ? 'More added than done two weeks running.' : null,
    growing ? 'warn' : null,
  );
}

/** Fewer merged tasks than this and Right first time says "too few" instead of a rate. */
const RIGHT_MIN = 5;
/** ST-B tile 3: right first time (the flow figures over the window); under RIGHT_MIN merged it says too few. */
function rightFirstTile(d) {
  const r = d.flow?.rightFirstTime;
  if (!r || !r.merged) return tile('Right first time', 'no data', 'no merged task in the window');
  if (r.merged < RIGHT_MIN || r.rate_pct == null)
    return tile('Right first time', 'too few', `${r.right} of ${r.merged} merged (a rate needs ${RIGHT_MIN})`);
  return tile('Right first time', pctText(r.rate_pct), `${r.right} of ${r.merged} merged: no fix round, QA deviation, reopen or defect`);
}

/** ST-B tile 4: the open owner questions now, the oldest wait and the median answer time; a button opens Decisions. */
function openQuestionsTile(d) {
  const w = d.sections?.top?.waiting;
  if (!w) return tile('Open questions', 'no data', 'the question figures could not be built');
  const box = tile(
    'Open questions',
    counts(w.open),
    [w.oldest_min != null ? `oldest waits ${statDuration(w.oldest_min)}` : 'none waiting', w.median != null ? `median answer ${statDuration(w.median)}` : null]
      .filter(Boolean)
      .join(' · '),
    null,
    w.warn ? 'warn' : null,
  );
  if (typeof openDecisions === 'function')
    box.append(
      el('button', {
        type: 'button',
        class: 'link-button tile-link',
        text: 'Open',
        'aria-label': 'Open Decisions',
        'data-tip': 'Open Decisions',
        onclick: () => openDecisions(),
      }),
    );
  return box;
}

/**
 * ST-B: the forecast in one short form: { day, safe, tasks, cost, scope } from lib/queueForecast.js (null when there is
 * no forecast or not enough data for one).
 */
function focusDone(f) {
  if (!f?.enough || !f.p50?.date) return null;
  return {
    scope: f.focus ? 'Focus' : 'Queue',
    day: dayShort(f.p50.date),
    safe: f.p85?.date ? dayShort(f.p85.date) : null,
    tasks: f.remaining ?? 0,
    cost: f.expectedCost ?? null,
  };
}
/** "~Tue 4 Nov (likely; safe by Thu 6 Nov · 14 tasks · ~$42.00)". */
function focusDoneText(x) {
  const parts = [x.safe ? `safe by ${x.safe}` : null, `${counts(x.tasks)} task${x.tasks === 1 ? '' : 's'}`, x.cost != null ? `~${usd(x.cost)}` : null];
  return `~${x.day} (likely; ${parts.filter(Boolean).join(' · ')})`;
}

/**
 * ST-B tile 5: the quota, the 5-hour and the 7-day percentage with the week's pace. With no reading at all the tile
 * becomes "Focus done by" (the forecast), and the line under the row is then left out (no figure twice).
 */
function quotaTile(d) {
  const q = d.sections?.top?.quota;
  const five = d.sections?.top?.fiveHour;
  const fiveOk = five?.state === 'ok' && five.used_pct != null;
  if (q || fiveOk) {
    const value = [fiveOk ? `${pctText(five.used_pct)} 5h` : null, q ? `${pctText(q.used_pct)} 7d` : null].filter(Boolean).join(' · ');
    const under = q
      ? `${pctText(q.elapsed_pct)} of the week gone` + (q.pace_pct != null ? ` · pace ${pctText(q.pace_pct)}` : '')
      : 'no 7-day reading yet';
    return tile('Quota', value, under, q?.warn ? 'At this pace the quota runs out before it resets.' : null, q?.warn ? 'warn' : null);
  }
  const fd = focusDone(d.forecast);
  if (fd) return tile(`${fd.scope} done by`, `~${fd.day}`, focusDoneText(fd).replace(`~${fd.day} `, ''));
  return tile('Focus done by', 'no forecast', d.forecast?.reason ?? 'no quota reading and no forecast yet');
}

/** The page window as a whole number of days for a card title (ST-C-WINDOW-1); 14 when the answer has none. */
function windowDaysOf(days) {
  const n = Math.round(Number(days));
  return Number.isFinite(n) && n > 0 ? n : 14;
}

/** "Blockers last N days" (the page window): a plain table (code, count, time) from queueLogic.blockerSummary, top first. */
function blockerTable(rows, windowDays) {
  const list = Array.isArray(rows) ? rows : [];
  const days = windowDaysOf(windowDays);
  return el(
    'section',
    { class: 'blocker-stat', 'aria-labelledby': 'blocker-stat-title' },
    el('h4', { id: 'blocker-stat-title', class: 'stat-card-title', text: `Blockers last ${days} days` }),
    list.length
      ? el(
          'table',
          { class: 'blocker-table' },
          el(
            'thead',
            null,
            el(
              'tr',
              null,
              el('th', { scope: 'col', text: 'Reason' }),
              el('th', { scope: 'col', text: 'Count' }),
              el('th', { scope: 'col', text: 'Blocked time' }),
            ),
          ),
          el(
            'tbody',
            null,
            list.map((r) =>
              el(
                'tr',
                null,
                el('th', { scope: 'row', text: r.code }),
                el('td', { text: `${counts(r.count)}${r.open ? ` (${r.open} open)` : ''}` }),
                el('td', { text: statDuration(r.ms / 60_000) }),
              ),
            ),
          ),
        )
      : el('p', { class: 'empty', text: `No blockers recorded in the last ${days} days (ravenseat block <id> <code>).` }),
  );
}

/** BOARD-GUARD-PAGE-1: the page the Guard decisions card shows (1-based); kept while the page is open, clamped on each draw. */
let guardPage = 1;

/**
 * BOARD-GUARD-PAGE-1: one page of `total` entries, `size` a page. The page clamps to 1..pages, so a refresh that
 * shrinks the list lands on its last page. `start`/`end` slice the list; `pages` is 1 for an empty list.
 */
function guardPageOf(total, page, size = 10) {
  const n = Math.max(0, Math.floor(Number(total)) || 0);
  const pages = Math.max(1, Math.ceil(n / size));
  const p = Math.min(pages, Math.max(1, Math.floor(Number(page)) || 1));
  return { page: p, pages, start: (p - 1) * size, end: Math.min(n, p * size), total: n };
}

/** BOARD-GUARD-PAGE-1: Previous and Next under the table and "Page n of m (k entries)"; null with one page. */
function guardPager(pg, go) {
  if (pg.pages <= 1) return null;
  return el(
    'div',
    { class: 'toggles guard-pager', role: 'group', 'aria-label': 'Guard decisions pages' },
    el('button', {
      type: 'button',
      class: 'toggles-button',
      'data-page': 'prev',
      'aria-label': `Previous page of guard decisions (page ${pg.page - 1})`,
      disabled: pg.page <= 1,
      text: 'Previous',
      onclick: () => go(pg.page - 1, 'prev'),
    }),
    el('span', { class: 'graph-remark', role: 'status', text: `Page ${pg.page} of ${pg.pages} (${plural(pg.total, 'entry', 'entries')})` }),
    el('button', {
      type: 'button',
      class: 'toggles-button',
      'data-page': 'next',
      'aria-label': `Next page of guard decisions (page ${pg.page + 1})`,
      disabled: pg.page >= pg.pages,
      text: 'Next',
      onclick: () => go(pg.page + 1, 'next'),
    }),
  );
}

/**
 * "Guard decisions last N days" (the page window): deny and ask per track from lib/guardLog.js counts (the doctor's
 * decisions row), the rules seen, and the override events in the same window. Never the command or the path: the log
 * holds neither. BOARD-GUARD-PAGE-1: 10 rows a page in the server's order; the overrides and slow lines count all.
 * `page` is the wanted page (clamped here); `onPage` hears the page drawn, so the caller keeps it through redraws.
 */
function guardTable(g, windowDays, page = 1, onPage = null) {
  const list = Array.isArray(g?.byTrack) ? g.byTrack : [];
  const over = Array.isArray(g?.overrides) ? g.overrides : [];
  const days = windowDaysOf(windowDays);
  const pg = list.length ? guardPageOf(list.length, page) : null;
  onPage?.(pg ? pg.page : 1);
  // STATS-INSIGHTS-2: the top rules first; the pages per track then sit in a closed fold.
  const rules = list.length && Array.isArray(g.byRule) ? g.byRule : [];
  const tracks = [
    list.length
      ? metricsTableOf(
          ['Track', 'Denied', 'Asked', 'Rules'],
          list.slice(pg?.start ?? 0, pg?.end ?? 0).map((x) => [x.track, counts(x.deny), counts(x.ask), (x.rules ?? []).join(', ') || '-']),
        )
      : el('p', { class: 'empty', text: `No guard decisions logged in the last ${days} days (guardLog.enabled).` }),
    pg
      ? guardPager(pg, (to, which) => {
          const next = guardTable(g, windowDays, to, onPage);
          card.replaceWith?.(next);
          // Keep the focus on the pressed side; at an end it is disabled, so the other button takes it.
          const btn = next.querySelector?.(`[data-page="${CSS.escape(which)}"]`);
          (btn && !btn.disabled ? btn : next.querySelector?.(`[data-page="${CSS.escape(which === 'next' ? 'prev' : 'next')}"]`))?.focus?.();
        })
      : null,
  ];
  const card = el(
    'section',
    { class: 'blocker-stat guard-stat', 'aria-labelledby': 'guard-stat-title' },
    el('h4', { id: 'guard-stat-title', class: 'stat-card-title', text: `Guard decisions last ${days} days` }),
    ...(rules.length
      ? [metricsTableOf(['Rule', 'Denied', 'Asked'], rules.map((x) => [x.rule, counts(x.deny), counts(x.ask)])), deepFold('guard-tracks', 'Per task', ...tracks)]
      : tracks),
    ...(over.length
      ? [el('p', { class: 'graph-remark', text: `Overrides: ${over.map((x) => `${x.event} ${x.count}`).join(', ')}` })]
      : []),
    // ST-INSIGHT-HEALTH: the slow guard runs (guard-slow rows, and deny or ask rows that took as long).
    ...(g?.slow?.count ? [remarkLine({ text: slowGuardText(g.slow), help: 'stat.health.slowGuards', label: 'Slow guard runs' })] : []),
  );
  return card;
}

/**
 * "Permission prompts in the main session" (PERM-1B): the server's lib/eventStatistics.js promptStatistics over the
 * Statistics window (the same numbers as `ravenseat stats prompts`). Prompts per hour of main-session work, then per
 * tool, top first words and mode. Only counts and command first words: the rows hold no arguments or text.
 */
function promptCard(p, windowDays) {
  const days = p?.days ?? windowDays;
  const title = `Permission prompts in the main session, last ${days} days`;
  const body = [];
  if (!p) body.push(el('p', { class: 'empty', text: 'Could not build the permission prompt figures (see the board server log).' }));
  else if (!p.prompts && !p.work_hours)
    body.push(el('p', { class: 'empty', text: 'No permission prompt and no main-session work recorded in the window yet.' }));
  else {
    body.push(
      el('p', {
        class: 'prompt-per-hour',
        text:
          (p.per_hour == null ? 'No hour of main-session work' : `${counts(p.per_hour, p.per_hour % 1 ? 1 : 0)} per hour`) +
          `: ${counts(p.prompts)} prompt${p.prompts === 1 ? '' : 's'} in ${counts(p.work_hours)} hour${p.work_hours === 1 ? '' : 's'} of main-session work.`,
      }),
    );
    const modes = Object.entries(p.by_mode ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const rows = [
      ...(p.by_tool ?? []).map((x) => ['Tool', String(x.tool), counts(x.n)]),
      ...(p.by_first ?? []).map((x) => ['First word', String(x.first), counts(x.n)]),
      ...modes.map(([k, n]) => ['Mode', k, counts(n)]),
    ];
    if (rows.length) body.push(metricsTableOf(['By', 'Value', 'Prompts'], rows));
  }
  return el(
    'section',
    { class: 'blocker-stat prompt-stat', 'aria-labelledby': 'prompt-stat-title' },
    el('h4', { id: 'prompt-stat-title', class: 'stat-card-title', text: title }),
    ...body,
    adviceLine('Many prompts on the same first word: an allow rule or auto mode (ravenseat setup --settings, /fewer-permission-prompts).'),
  );
}

/**
 * A plain table (the blocker table's style): the header cells and the rows (first cell is the row header).
 * `labelledBy`: the id of the heading that names the table (aria-labelledby), so table navigation announces it.
 * A header is its text, or { text, tipId } for one with a help text (STATS-QA-UI-1: a dotted term that takes focus).
 */
function metricsTableOf(head, rows, { labelledBy = null } = {}) {
  const tipOf = (v) => (v.tipId ? { 'data-tip-id': v.tipId } : v.tip ? tips(v.tip) : {});
  const header = (scope, v) =>
    v && typeof v === 'object'
      ? el('th', { scope }, el('span', { ...(v.tipId || v.tip ? { class: 'stat-term', tabindex: '0', ...tipOf(v) } : {}), text: v.text }))
      : el('th', { scope, text: v });
  return el(
    'table',
    { class: 'blocker-table metrics-table', ...(labelledBy ? { 'aria-labelledby': labelledBy } : {}) },
    el('thead', null, el('tr', null, head.map((h) => header('col', h)))),
    el(
      'tbody',
      null,
      rows.map(([first, ...rest]) =>
        el(
          'tr',
          null,
          header('row', first),
          // A cell is its text, or { text, tip | tipId } for a value with a hover tip (a class label, STATS-THINKING-BOX-1).
          rest.map((v) => (v && typeof v === 'object' ? el('td', { text: v.text, ...tipOf(v) }) : el('td', { text: v }))),
        ),
      ),
    ),
  );
}

/** ST-C: a count with its word, "1 task" and "3 tasks", never "task(s)". */
const plural = (n, one, many = `${one}s`) => `${counts(n)} ${Number(n) === 1 ? one : many}`;
/** ST-C: a figure's value: '-' without one, one decimal only when it has one. */
const figureValue = (x, unit = '') => (x == null ? '-' : `${counts(x, Number.isInteger(x) ? 0 : 1)}${unit}`);

/**
 * ST-C: the rows a figure table shows. A row is { name, value, detail, tip, of, rate }: `of` is the count the figure
 * rests on. A row whose `of` is 0 is left out (a zero denominator says nothing), and a rate (`rate`) over fewer than
 * `min` says "too few" instead of a number. Self-contained on purpose: queueBoardStatsUnit.test.ts runs it alone.
 */
function figureRowsShown(rows, min = 5) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.of === 0) continue;
    out.push(r.rate && r.of != null && r.of < min ? { ...r, value: 'too few', detail: `${r.of} so far, a rate needs ${min}` } : r);
  }
  return out;
}

/** ST-C: a card title with its "?" toggletip (a HELP_TEXTS key: what the figures mean, what to do). */
function cardTitle(id, text, help) {
  return el('h4', { id, class: 'stat-card-title' }, text, help ? ' ' : null, help ? toggletip(help, { label: text }) : null);
}

/**
 * STATS-QA-UI-1: a question card: its title with the one "?", a row of compact figures (tile(): the count and the
 * definition are the figure's tip) for the rows that hold (figureRowsShown), then `after`.
 */
function figureCard(id, title, help, rows, ...after) {
  const shown = figureRowsShown(rows);
  return el(
    'section',
    { class: 'stat-card', 'aria-labelledby': id },
    cardTitle(id, title, help),
    shown.length
      ? el('div', { class: 'keyFigures card-figures' }, shown.map((r) => tile(r.name, r.value, r.detail, r.tip)))
      : // cicd-RV108: with tables under it, the empty line speaks only for the figures, not the whole card.
        el('p', { class: 'empty', text: after.some(Boolean) ? 'No figures measured in the window yet.' : 'Nothing measured in the window yet.' }),
    ...after,
  );
}

/**
 * STATS-QA-UI-1 group 1, "Does the work land right?" (lib/eventStatistics.js flowStatistics, the Flow lines of
 * ravenseat cost): fix rounds, defects after merge, main red after merge and CI after a push, then why tasks missed and
 * the figures per class. Right first time over all classes is a top tile, so it is not a figure here.
 */
function deliveryCard(f, ci = null) {
  const r = f.rightFirstTime;
  const merged = f.firstPass?.merged ?? r?.merged ?? null;
  const checks = f.baseGate?.verdicts ?? 0;
  const rows = [
    {
      name: 'Fix rounds per task',
      value: figureValue(f.fixRounds?.per_task),
      detail: `${plural(f.fixRounds?.started ?? 0, 'round')} over ${plural(merged ?? 0, 'task')}`,
      of: merged,
      rate: true,
      tip: 'Fix rounds started / merged tasks in the window. A continuation of a round does not count again.',
    },
    ...(r
      ? [
          {
            name: 'Defects after merge /10',
            value: figureValue(r.defects_per_10),
            detail: plural(r.defects ?? 0, 'defect'),
            of: r.merged,
            rate: true,
            tip: 'Fix tasks or findings that name a merged task, per 10 merged tasks.',
          },
        ]
      : []),
    {
      // No check ran on main: that says nothing about main, so never a 0 (and no `of`, which would drop the figure).
      name: 'Main red after merge',
      value: checks ? figureValue(f.baseGate.red) : 'no checks',
      detail: `of ${plural(checks, 'check')} on main`,
      tip: 'Times the checks went red on the base branch after a merge, of the checks run there.',
    },
    ciPassRow(ci),
    f.mergeConflicts?.per_week > 0
      ? {
          name: 'Merge conflicts per week',
          value: figureValue(f.mergeConflicts.per_week),
          detail: `${plural(f.mergeConflicts.count ?? 0, 'conflict')} in ${plural(f.mergeConflicts.files ?? 0, 'file')}`,
          tip: 'Merges that stopped on a conflict, per week of the window.',
        }
      : null,
  ];
  return figureCard('quality-stat-title', 'Does the work land right?', 'stat.qa.land', rows, missedLine(r?.reasons), classTable(r?.byClass));
}

/** STATS-QA-UI-1: why merged tasks were not right first time, the reasons over 0 only; null when none missed. */
function missedLine(reasons) {
  const names = { fix_round: 'fix round', qa_deviation: 'QA deviation', reopened: 'reopened', reverted: 'reverted', defect: 'defect' };
  const list = Object.entries(names)
    .filter(([k]) => reasons?.[k] > 0)
    .map(([k, name]) => `${name} ${counts(reasons[k])}`);
  return list.length ? termLine('Missed right first time', { 'data-tip-id': 'stat.qa.missed' }, list.join(' · ')) : null;
}

/** STATS-QA-UI-2: a short line "Term: text" whose term carries its explanation as a tip (`tip`: the tip attribute). */
function termLine(term, tip, text) {
  return el('p', { class: 'graph-remark' }, el('span', { class: 'stat-term', tabindex: '0', ...tip, text: term }), `: ${text}`);
}

/** STATS-QA-UI-1: merged, right first time and fix rounds per class; a rate over fewer than `min` tasks says too few. */
function classTable(byClass, min = 5) {
  if (!byClass?.length) return null;
  return scrollBox(
    metricsTableOf(
      ['Class', 'Merged', 'Right first time', 'Fix rounds per task'],
      byClass.map((c) => {
        const few = c.merged < min;
        return [
          { text: c.class === '?' ? 'no class' : c.class, tip: classTip(c.class) },
          counts(c.merged),
          few ? 'too few' : `${counts((c.right / c.merged) * 100)} %`,
          few ? 'too few' : figureValue(c.fix_rounds / c.merged),
        ];
      }),
    ),
  );
}

/**
 * STATS-QA-UI-1 group 3, "How much runs without you?": the longest run without you, what got fixed without you and your
 * edits, then the Automatic steps table. `steps` is sections.autonomy.steps.
 */
function autonomyCard(f, steps = null) {
  const r = f?.rightFirstTime;
  const au = f?.autonomy;
  const c = au?.corrected;
  const rows = [
    au
      ? {
          name: 'Longest run without you',
          value: figureValue(au.longest_stretch_h, ' h'),
          tip: 'The longest stretch in the window with work running and no action from you.',
        }
      : null,
    c
      ? {
          name: 'Fixed without you',
          value: `${counts(c.without_owner)} of ${counts(c.total)}`,
          detail: `fix rounds ${c.fix_rounds.without_owner}/${c.fix_rounds.total} · done commands ${c.done_when.without_owner}/${c.done_when.total} · main ${c.base_fix.without_owner}/${c.base_fix.total}`,
          of: c.total,
          tip: 'Fix rounds, red done commands and red main branch fixes that got done with no action from you.',
        }
      : null,
    r
      ? {
          name: 'Your edits per 10 merged',
          value: figureValue(r.interventions_per_10),
          detail: [
            plural(r.interventions ?? 0, 'edit'),
            r.interventions_known < r.merged ? `${plural(r.merged - r.interventions_known, 'task')} unknown` : null,
            au?.verified_per_intervention == null ? null : `${figureValue(au.verified_per_intervention)} verified tasks per edit`,
          ]
            .filter(Boolean)
            .join(', '),
          of: r.interventions_known,
          rate: true,
          tip: "Your or the board's changes to a task while it ran (from the changelog), per 10 merged tasks.",
        }
      : null,
  ];
  return figureCard('autonomy-stat-title', 'How much runs without you?', 'stat.qa.runs', rows, ...stepsTable(steps));
}

/** ST-INSIGHT-AUTONOMY: minutes in words for a median answer time: '-', "12 min", "3.5 h" or "2.0 days". */
function answerTime(min) {
  if (min == null || !Number.isFinite(Number(min))) return '-';
  const m = Number(min);
  if (m < 60) return `${counts(Math.round(m))} min`;
  if (m < 48 * 60) return `${counts(m / 60, 1)} h`;
  return `${counts(m / 1440, 1)} days`;
}

/** ST-INSIGHT-AUTONOMY: the step's name as a word ("receive" → "Receive"). */
function stepName(s) {
  const t = String(s ?? '-');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * The Automatic steps table (data/statistics.mjs autonomySection): per step completed, failed and done by hand first,
 * the failed ones first, then the ones done by hand first. The empty or error line stands in for the table; no `s` (an
 * older server) draws nothing.
 */
function stepsTable(s) {
  if (!s) return [];
  const title = el('h5', { id: 'autonomy-steps-title', class: 'stat-card-title', text: 'Automatic steps' });
  if (s.state === 'error') return [title, el('p', { class: 'graph-remark', text: 'Could not read the automatic steps log; reload the board.' })];
  if (!s.rows?.length) return [title, el('p', { class: 'graph-remark', text: 'None in the window.' })];
  const rows = [...s.rows].sort((a, b) => (b.failed ?? 0) - (a.failed ?? 0) || (b.manualFirst ?? 0) - (a.manualFirst ?? 0));
  return [
    title,
    scrollBox(
      metricsTableOf(
        ['Step', 'Completed', 'Failed', 'By hand first'],
        rows.map((r) => [stepName(r.step), counts(r.completed ?? 0), counts(r.failed ?? 0), counts(r.manualFirst ?? 0)]),
        { labelledBy: 'autonomy-steps-title' },
      ),
    ),
  ];
}

/**
 * STATS-QA-UI-1: the "Can run without you" cell of a question category: 'yes' from 90 % followed over at least `min`
 * answers (the exact share, not the rounded one), else blank. A category where a wrong answer is hard to undo is never
 * 'yes' in any project, whatever its share; nor are questions with no category, which may be any of them.
 */
function canRunCell(r, min = 5) {
  if (['security', 'legal', 'database', 'delete', 'uncategorized'].includes(r.category ?? 'uncategorized')) return { text: 'kept manual', tipId: 'stat.qa.keptManual' };
  return r.answered >= min && r.followed / r.answered >= 0.9 ? 'yes' : '';
}

/**
 * STATS-QA-UI-1 group 4, "Where does it stop on you?": per question category how often you followed the recommendation
 * (`g` is sections.autonomy.agreement; most answers first, as the server sorts them) and whether it can run without you.
 * Blockers and waits are on Flow and speed: a link, not a copy.
 */
function stopsCard(g, days) {
  const id = 'autonomy-agreement-title';
  const line = (text) => el('p', { class: 'graph-remark', text });
  const body =
    g.state === 'error'
      ? line('Could not read the time log; reload the board.')
      : !g.rows?.length
        ? line(`No answered question with a recommendation in the last ${days ?? 14} days.`)
        : scrollBox(
            metricsTableOf(
              ['Category', { text: 'Followed', tipId: 'stat.qa.followed' }, 'Answers', 'Median answer time', { text: 'Can run without you', tipId: 'stat.qa.canRun' }],
              g.rows.map((r) => [
                String(r.title ?? r.category ?? '-'),
                r.pct == null ? 'too few' : `${counts(r.pct)} %`,
                counts(r.answered ?? 0),
                answerTime(r.median_answer_min),
                canRunCell(r, g.min ?? 5),
              ]),
              { labelledBy: id },
            ),
          );
  return el(
    'section',
    { class: 'stat-card', 'aria-labelledby': id },
    cardTitle(id, 'Where does it stop on you?', 'stat.qa.stops'),
    body,
    el(
      'p',
      { class: 'graph-remark' },
      'Blockers and waits: ',
      el('button', { type: 'button', class: 'link-button', text: 'Flow and speed', 'aria-label': 'Open Flow and speed', onclick: () => openStatTab('flow') }),
    ),
  );
}

/**
 * STATS-QA-UI-2: whether enough fix rounds name the reviewer that caused them to say what a reviewer led to: a quarter or
 * more. Under that (or with no fix round) the views use neutral text, since a 0 then means "not tracked", in any project.
 * Counted over the review rounds (eventStatistics.reviewerStatistics): a red gate's round has no reviewer to name. An
 * older server sends only fix_rounds.
 */
function fixesLinked(q, f) {
  const a = f?.reviewers ?? q?.catches?.numbers?.attribution;
  const of = Number(a?.review_rounds ?? a?.fix_rounds) || 0;
  const n = Number(a?.attributed) || 0;
  return { n, of, ok: of > 0 && n / of >= 0.25 };
}

/** STATS-QA-UI-2: a pipeline stage (lib/findingLog.js STAGES) as { label, tip }; a stage not named here keeps its own name. */
function stageName(stage) {
  const names = {
    'track-gate': ['Track checks', "The checks run on a track's work before review."],
    'pre-check': ['Precheck', 'The quick checks before the full ones.'],
    'merge-gate': ['Merge checks', 'The checks run when a task merges.'],
    'test-after-merge': ['After-merge tests', 'The tests run on the main branch right after a merge.'],
    ci: ['CI', 'The CI run after a push.'],
    review: ['Review', 'The reviewers reading the change.'],
    'fix-round': ['Fix round', 'Found while an earlier finding was being fixed.'],
    qa: ['QA', 'Found when the result was tried out.'],
    'post-merge': ['After merge', 'Found in merged work.'],
    audit: ['Audit', 'The periodic audit of the whole repo.'],
    unknown: ['Unknown', 'Recorded without a stage.'],
  };
  const [label, tip] = Object.prototype.hasOwnProperty.call(names, stage) ? names[stage] : [String(stage), null];
  return { label, tip };
}

/** STATS-QA-UI-2: "Where faults were caught": a bar per stage in pipeline order, High and Medium only; Low is in the table. */
function stageChart(stages) {
  const rows = stages.map((x) => ({ ...stageName(x.stage), hm: x.hm, low: x.low }));
  return graph(
    'Where faults were caught',
    horizontalGraph({
      groups: [
        {
          rows: rows.map((r) => ({
            label: r.label,
            labelTip: r.tip,
            parts: [{ val: r.hm, css: 's-gate' }],
            text: counts(r.hm),
            tips: `${r.label}: ${counts(r.hm)} high or medium, ${counts(r.low)} low`,
          })),
        },
      ],
      max: Math.max(0, ...rows.map((r) => r.hm)),
      format: (v) => counts(v),
      fitText: true,
      summary: `High and medium findings per stage: ${rows.map((r) => `${r.label} ${counts(r.hm)}`).join(', ')}.`,
      empty: 'No high or medium finding in the window.',
    }),
    [['s-gate', 'High and medium findings']],
  );
}

/**
 * STATS-QA-UI-2: "Which reviewers pay off": a bar per reviewer, its runs split in led to a fix, dismissed and nothing
 * found. From 10 runs (eventStatistics.js REVIEWER_HINT_RUNS) with no fix the value says so. Drawn only when fixesLinked.
 */
function reviewerChart(rows) {
  const parts = (x) => {
    const fix = Math.min(x.fixes, x.runs);
    const dismissed = Math.min(x.dismissed, x.runs - fix);
    return [fix, dismissed, x.runs - fix - dismissed];
  };
  // Every reviewer's name starts the same: without "reviewer-" the part that differs is read first. The tip has it all.
  const names = rows.map((x) => String(x.type));
  const short = (type) => {
    const name = String(type).replace(/^reviewer-(?=.)/, '');
    return names.includes(name) ? type : name;
  };
  const value = (x) => (x.fixes === 0 && x.runs >= 10 ? `${plural(x.runs, 'run')} (no fix in ${counts(x.runs)} runs)` : `${plural(x.runs, 'run')}, ${plural(x.fixes, 'fix', 'fixes')}`);
  return graph(
    'Which reviewers pay off',
    horizontalGraph({
      groups: [
        {
          rows: rows.map((x) => {
            const [fix, dismissed, none] = parts(x);
            return {
              label: short(x.type),
              parts: [{ val: fix, css: 's-fix' }, { val: dismissed, css: 's-review' }, { val: none, css: 's-input' }],
              text: value(x),
              tips: `${x.type}: ${plural(x.runs, 'run')}, ${counts(x.with_findings)} with findings, ${counts(x.fixes)} led to a fix, ${counts(x.dismissed)} dismissed`,
            };
          }),
        },
      ],
      max: Math.max(0, ...rows.map((x) => x.runs)),
      format: (v) => counts(v, Number.isInteger(v) ? 0 : 1),
      fitText: true,
      summary: `Runs per reviewer: ${rows.map((x) => `${x.type} ${value(x)}`).join('; ')}.`,
    }),
    [['s-fix', 'Led to a fix'], ['s-review', 'Dismissed'], ['s-input', 'Nothing found']],
  );
}

/** STATS-QA-UI-2: the exact reviewer numbers; without enough linked fix rounds no Dismissed, which is counted from them. */
function reviewerNumbers(rows, linked) {
  return scrollBox(
    metricsTableOf(
      ['Reviewer', 'Runs', 'With findings', ...(linked ? ['Led to a fix', 'Dismissed'] : ['Tracked fixes'])],
      rows.map((x) => [x.type, counts(x.runs), counts(x.with_findings), counts(x.fixes), ...(linked ? [counts(x.dismissed)] : [])]),
    ),
  );
}

/**
 * ST-C: Roles and models (queueStatistics.transcriptMetrics, the same numbers as `ravenseat cost`): the cost per model.
 * A model without its own price says what it was priced as (the data's family). Null without models, so no empty card.
 */
function modelsCard(m) {
  if (!m?.agents || !m.perModel?.length) return null;
  return el(
    'section',
    { class: 'stat-card', 'aria-labelledby': 'models-stat-title', 'data-card': 'roles-models' },
    cardTitle('models-stat-title', 'Roles and models', 'stat.card.models'),
    scrollBox(
      metricsTableOf(
        ['Model', 'Turns', 'Cost', 'Share'],
        m.perModel.map((x) => [
          x.known ? x.model : `${x.model} (priced as ${x.family ?? 'the default'})`,
          counts(x.turns),
          usd(x.usd),
          x.share == null ? '-' : `${counts(x.share, 1)} %`,
        ]),
      ),
    ),
  );
}

/**
 * ST-INSIGHT-ROLES: one row of the Roles and models table: name, runs, cost and fix rate. Under `min` runs the fix rate
 * says too few, never a percent; the orchestrator (it has no fix rate) and a row without one always show a dash.
 * FIX-STATS-INSIGHTS-2 (M13): the too-few test counts what the fix rate rests on, the finished tasks (`tasks`, a role
 * row), not the agents; a row without `tasks` (Model and Effort: runs are tasks there) uses its runs.
 */
function rolesRowCells(r, min = 5) {
  const runs = Number(r?.runs) || 0;
  const basis = r?.tasks != null ? Number(r.tasks) || 0 : runs;
  const rate =
    r?.name === 'orchestrator' || (r?.fix_rate == null && basis >= min) ? '-' : basis < min ? 'too few' : `${Math.round(Number(r.fix_rate) * 100)} %`;
  return [r?.name === 'orchestrator' ? 'Orchestrator' : String(r?.name ?? '-'), counts(runs), usd(Number(r?.usd) || 0), rate];
}

/**
 * STATS-INSIGHTS-2: the Effort view: each effort level inside its task class (lib/statisticsSections.js effortByClass),
 * and the classes where two levels cannot be compared. No sum over the classes: high effort runs the harder tasks.
 */
function effortClassBody(e) {
  const few = e.not_comparable ?? [];
  return [
    scrollBox(
      metricsTableOf(
        ['Class', 'Effort', 'Tasks', 'Per task', 'Fix rate'],
        e.rows.map((r) => [
          r.class,
          r.effort,
          counts(r.tasks),
          r.usd_per_task == null ? 'too few' : usd(r.usd_per_task),
          r.fix_rate == null ? 'too few' : `${Math.round(r.fix_rate * 100)} %`,
        ]),
      ),
    ),
    few.length ? el('p', { class: 'graph-remark', text: `No effort comparison in ${few.join(', ')}: it needs two levels with 5 tasks each.` }) : null,
  ];
}

/** ST-INSIGHT-ROLES: the view the Roles and models card shows ('role', 'model' or 'effort'); kept while the page is open. */
let rolesView = 'role';

/**
 * ST-INSIGHT-ROLES: the Roles and models card (data/statistics.mjs rolesAndModels): per agent role, model or effort the
 * runs, cost and fix rate, the orchestrator as its own role row. Three small buttons switch the view. Each view shows
 * its error or empty line in place of the table. Null when the data has neither part (an older server).
 */
function rolesModelsCard(c, days, view = rolesView) {
  if (!c?.roles && !c?.models) return null;
  const VIEWS = [
    ['role', 'Role'],
    ['model', 'Model'],
    ['effort', 'Effort'],
  ];
  // STATS-INSIGHTS-2: effort is compared inside a class only; an older server without that part keeps the old view.
  const byClass = view === 'effort' && c.effortByClass ? c.effortByClass : null;
  const part = view === 'role' ? c.roles : (byClass ?? c.models);
  const rows = view === 'role' || byClass ? part?.rows : part?.[view];
  let body;
  // The error text stays in the data (and the server log): the card says what to do, never the internals.
  if (!part || part.state === 'error') body = el('p', { class: 'graph-remark', text: 'Could not build this view; reload the board.' });
  else if (!rows?.length) body = el('p', { class: 'graph-remark', text: `No agent runs in the last ${days ?? 14} days.` });
  else if (byClass) body = effortClassBody(byClass);
  else {
    const label = VIEWS.find((v) => v[0] === view)?.[1] ?? 'Role';
    // The Role view counts agents (sessions for the orchestrator); Model and Effort count tasks (costMeasures.splitBy).
    const unit = view === 'role' ? 'Agents' : 'Tasks';
    const few = rows.some((r) => r?.name !== 'orchestrator' && (Number(r?.tasks ?? r?.runs) || 0) < 5);
    // FIX-STATS-INSIGHTS-2 (M13): a role's fix rate rests on its finished tasks, so the line names tasks in every view.
    body = [
      scrollBox(metricsTableOf([label, unit, 'Cost', 'Fix rate'], rows.map((r) => rolesRowCells(r)))),
      few ? el('p', { class: 'graph-remark', text: `Under 5 ${view === 'role' ? 'finished tasks' : 'tasks'}: too few for a fix rate.` }) : null,
    ];
  }
  const card = el(
    'section',
    { class: 'stat-card', 'aria-labelledby': 'roles-stat-title', 'data-card': 'roles-models', 'data-view': view },
    cardTitle('roles-stat-title', 'Roles and models', 'stat.roles.card'),
    el(
      'div',
      { class: 'toggles', role: 'group', 'aria-label': 'Roles and models view' },
      VIEWS.map(([key, text]) =>
        el('button', {
          type: 'button',
          class: 'toggles-button',
          'aria-pressed': key === view ? 'true' : 'false',
          'data-view': key,
          text,
          onclick: () => {
            rolesView = key;
            const next = rolesModelsCard(c, days, key);
            card.replaceWith(next);
            next.querySelector?.(`[data-view="${CSS.escape(key)}"]`)?.focus?.();
          },
        }),
      ),
    ),
    body,
  );
  return card;
}

/**
 * ST-INSIGHT-ROLES: the 1 h cache line under the tokens card: tokens written at 1 h, the share of reads after a 5 min
 * gap and the verdict. Null when nothing was written at 1 h.
 */
function cache1hText(x) {
  const written = Number(x?.written) || 0;
  if (written <= 0) return null;
  const tokens = written >= 1e6 ? `${counts(written / 1e6, 1)}M` : thousand(written);
  if (x.read_after_5m_pct == null) return `1h cache: ${tokens} tokens written, reads after 5 min not recorded yet.`;
  const verdict = x.verdict === '5m' ? '5m likely cheaper' : '1h pays off';
  return `1h cache: ${tokens} tokens written, ${counts(x.read_after_5m_pct, Number.isInteger(Number(x.read_after_5m_pct)) ? 0 : 1)} % read after 5 min: ${verdict}.`;
}

/**
 * ST-INSIGHT-ROLES: the tokens card's extra lines, visible text each with its own "?" (the tip is the HELP_TEXTS entry,
 * so the toggletip shows and announces it): the 1 h cache line. STATS-THINKING-BOX-1: the thinking share has its own
 * card (thinkingCard). Lines without text are left out.
 */
function tokenCardLines(roles) {
  return [{ text: cache1hText(roles?.cache1h), help: 'stat.roles.cache1h', label: '1h cache' }].filter((x) => x.text);
}

// ---- STATS-THINKING-BOX-1: the Thinking share of output card -------------------------------------------------------
/**
 * The suggested cap of the thinking share per model family, in percent of the role's output tokens. A starting point,
 * not measured: round values, lower for the lighter models (they are picked for short, direct work). The help text
 * (stat.thinking.card) says the same. A model the table does not know gets THINKING_CAP_DEFAULT.
 */
const THINKING_CAP = Object.freeze({ opus: 50, sonnet: 40, haiku: 30 });
const THINKING_CAP_DEFAULT = 50;
/** The lighter model a role can try (models.<agent>, the names lib/settings/project.js lists); none below haiku. */
const LIGHTER_MODEL = Object.freeze({ opus: 'sonnet', sonnet: 'haiku' });
/** 'opus', 'sonnet' or 'haiku' from a model id ("claude-opus-4-1" gives 'opus'), else null. */
function modelFamily(model) {
  const m = String(model ?? '').toLowerCase();
  return ['opus', 'sonnet', 'haiku'].find((f) => m.includes(f)) ?? null;
}

/**
 * The card's rows: per role that records a thinking share its label (name, then model and effort when the data has
 * them), the share, the cap for its model, whether it is over, and the lighter model to try (null for the orchestrator,
 * whose model is the main session's, for agents without a recorded type, or without a known model). Null when no role
 * records it.
 */
function thinkingRows(roles) {
  if (roles?.state !== 'ok') return null;
  const out = [];
  for (const r of roles.rows ?? []) {
    if (r?.thinking_pct == null || !Number.isFinite(Number(r.thinking_pct))) continue;
    const name = r.name === 'orchestrator' ? 'Orchestrator' : String(r.name ?? '-');
    const family = modelFamily(r.model);
    const cap = family ? THINKING_CAP[family] : THINKING_CAP_DEFAULT;
    const pct = Number(r.thinking_pct);
    const extra = [r.model ?? null, r.effort ?? null].filter(Boolean).join(', ');
    // A setting other than the measured model is a change its runs do not show yet: wait for them, offer nothing more.
    const pending = r.model_set && family && modelFamily(r.model_set) !== family ? r.model_set : null;
    out.push({
      role: String(r.name ?? ''),
      key: `models.${r.name}`,
      name,
      label: extra ? `${name} (${extra})` : name,
      pct,
      ...(r.thinking_usd == null ? {} : { usd: Number(r.thinking_usd), costPct: r.thinking_cost_pct ?? null }),
      cap,
      over: pct > cap,
      model: family,
      set: r.model_set ?? null,
      pending,
      next: !['orchestrator', 'unknown'].includes(r.name) && family && !pending ? (LIGHTER_MODEL[family] ?? null) : null,
    });
  }
  return out.length ? out : null;
}

/**
 * What "Try it for all over the cap" does with `rows` (thinkingRows): `change` the roles over the cap with a lighter
 * model to try, `good` the roles under the cap (their value is already good, left out), `reason` why the button is off
 * (null when it can run).
 */
function thinkingPlan(rows) {
  const list = rows ?? [];
  const over = list.filter((r) => r.over);
  const change = over.filter((r) => r.next);
  const good = list.filter((r) => !r.over);
  let reason = null;
  if (!over.length) reason = 'Every role is under its cap: its value is already good.';
  else if (!change.length) reason = 'No role over the cap has a lighter model to try here; change it in Settings.';
  return { change, good, reason };
}

/**
 * Sends the changes one by one through the Settings write path (`write(key, value)`, the /api/setting route and its
 * guard). A refusal stops the run and takes back what was already set, so nothing is half applied; `applied` then holds
 * only a change that could not be taken back. A write the owner cancelled (null) counts as a refusal.
 * A change is { key, next, set }: the setting, its new value and the value it has now; without a key it is the model of
 * its `role`. The Models card in Settings (settings.js modelsSection) runs its changes here too.
 * Returns { ok, applied, error }.
 */
async function thinkingApply(change, write) {
  const applied = [];
  for (const r of change) {
    let error = null;
    try {
      if (!(await write(r.key ?? `models.${r.role}`, r.next))) error = 'Cancelled.';
    } catch (e) {
      error = String(e?.message ?? e);
    }
    if (error) return { ok: false, applied: await thinkingUndo(applied, write), error };
    applied.push(r);
  }
  return { ok: true, applied, error: null };
}
/** Puts the changes in `applied` back to the value they had ('none': no value of their own). Returns those it could not. */
async function thinkingUndo(applied, write) {
  const left = [];
  for (const r of [...applied].reverse()) {
    try {
      if (!(await write(r.key ?? `models.${r.role}`, r.set ?? 'none'))) left.push(r);
    } catch {
      left.push(r); // error-ignored: the caller names the roles that keep the new value
    }
  }
  return left;
}
/** The board's write for one models value (an agent's or a task class's): the Settings route (/api/setting) with its guard and weaken dialog. */
function thinkingWrite(key, value) {
  return writeWithWeaken('/api/setting', { key, value }, null);
}

/** The roles and models of a list of changes: "track to sonnet, security to haiku". */
function thinkingWhat(list) {
  return list.map((r) => `${r.name} to ${r.next}`).join(', ');
}
/** What the card says after a run: the roles and models it changed. */
function thinkingDone(applied) {
  return `Model per agent changed: ${thinkingWhat(applied)}. New agents use it; the bars follow as they run.`;
}
/** What the card says after a refusal: the reason, and any role that could not be put back. */
function thinkingRefused(r) {
  if (!r.applied.length) return `Not changed: ${r.error}`;
  return `Stopped: ${r.error} Still changed, could not be put back: ${thinkingWhat(r.applied)}.`;
}

/**
 * The Thinking share of output card: a bar per role, a dashed line at its model's suggested cap, "over cap" in text on
 * a bar over it, a quiet suggestion with Try it per such role and one Try it for all button. `o.write` (tests) replaces
 * the board's write; `o.status` the text of the last run. Without any recorded share: "Not recorded yet", no buttons.
 */
function thinkingCard(roles, o = {}) {
  const title = cardTitle('thinking-stat-title', 'Thinking share of output', 'stat.thinking.card');
  const attrs = { class: 'stat-card', 'aria-labelledby': 'thinking-stat-title', 'data-card': 'thinking' };
  if (roles?.state === 'error')
    return el('section', attrs, title, el('p', { class: 'graph-remark', text: 'Could not build this view; reload the board.' }));
  const rows = thinkingRows(roles);
  if (!rows) return el('section', attrs, title, el('p', { class: 'graph-remark', text: 'Not recorded yet.' }));
  const write = o.write ?? thinkingWrite;
  // A role whose model was changed somewhere else since the run is left out: Undo must not overwrite that choice.
  const undoable = (o.undo ?? []).filter((x) => {
    const row = roles.rows.find((r) => r.name === x.role);
    return !row || [x.next, x.set ?? null].includes(row.model_set ?? null);
  });
  const said = o.undo && !undoable.length ? null : o.status;
  const status = el('p', {
    class: said?.error ? 'setting-error' : 'graph-remark',
    role: said?.error ? 'alert' : 'status',
    text: said?.text ?? '',
    hidden: said?.text ? null : true,
  });
  let card;
  // Draws the card again after a run: the values now in force (`applied` set, or put back) and what to say.
  const redraw = (now, next) => {
    // Kept for the next draw of the page, so a refresh does not take the Undo away.
    thinkingCard.kept = next.undo ? { status: next.status, undo: next.undo } : undefined;
    const drawn = { ...roles, rows: roles.rows.map((r) => (now.has(r.name) ? { ...r, model_set: now.get(r.name) } : r)) };
    card.replaceWith?.(thinkingCard(drawn, { ...o, ...next }));
  };
  const run = async (change, buttons) => {
    for (const b of buttons) b.disabled = true;
    const r = await thinkingApply(change, write);
    redraw(new Map(r.applied.map((x) => [x.role, x.next])), {
      status: r.ok ? { text: thinkingDone(r.applied) } : { text: thinkingRefused(r), error: true },
      undo: r.applied.length ? r.applied : null,
    });
    return r;
  };
  // Undo puts back the value each role had before the run, through the same route.
  const undo = undoable.length
    ? el('button', {
        type: 'button',
        class: 'link-button thinking-undo',
        text: 'Undo',
        'aria-label': `Undo: ${thinkingWhat(undoable)}`,
        onclick: async () => {
          undo.disabled = true;
          const left = await thinkingUndo(undoable, write);
          const back = undoable.filter((x) => !left.includes(x));
          redraw(new Map(back.map((x) => [x.role, x.set])), {
            status: left.length
              ? { text: `Could not undo: ${thinkingWhat(left)}.`, error: true }
              : { text: `Undone: ${back.map((x) => `${x.name} to ${x.set ?? "the model in the agent's own file"}`).join(', ')}.` },
            undo: left.length ? left : null,
          });
          return left;
        },
      })
    : null;
  const chart = horizontalGraph({
    groups: rows.map((r) => ({
      rows: [
        {
          label: r.label,
          strong: true,
          parts: [{ val: r.pct, css: r.over ? 's-over' : 's-output' }],
          text: r.over ? `${counts(r.pct)} % over cap` : `${counts(r.pct)} %`,
          tips: `${r.label}: ${counts(r.pct)} % of its output is thinking; suggested cap ${r.cap} %${r.over ? ', over the cap' : ''}`,
        },
      ],
      strokes: [{ val: r.cap, css: 'line-cap', tips: `Suggested cap ${r.cap} %` }],
    })),
    max: 100,
    axisEnd: 100,
    format: (v) => `${counts(v)} %`,
    summary:
      'Thinking share of output per role, with the suggested cap: ' +
      rows.map((r) => `${r.name} ${counts(r.pct)} % (cap ${r.cap} %${r.over ? ', over' : ''})`).join(', ') +
      '.',
    empty: 'No thinking in the recorded output: every share is 0 %.',
  });
  const plan = thinkingPlan(rows);
  const buttons = [];
  const advice = rows
    .filter((r) => r.over)
    .map((r) => {
      const one = r.next
        ? el('button', {
            type: 'button',
            class: 'link-button thinking-try',
            text: 'Try it',
            'aria-label': `Try it: ${r.name} to ${r.next}`,
            'data-role': r.role,
            onclick: () => run([r], buttons),
          })
        : settingButton('models');
      if (r.next) buttons.push(one);
      return el(
        'p',
        { class: 'graph-advice thinking-advice' },
        el('span', { class: 'graph-advice-q', text: `${r.name}: ${counts(r.pct)} % over the ${r.cap} % cap. ` }),
        r.pending
          ? `Already set to ${r.pending}; the bar follows as new agents run. `
          : `You can try a lower effort or another model for this role${r.next ? ` (${r.next})` : ''}. `,
        one,
      );
    });
  const confirmBox = el('div', { class: 'thinking-confirm' });
  // The confirm step inline (no dialog): what it sets, and the roles left out because their value is already good.
  const confirmAll = () => {
    const extra = [];
    const go = el('button', {
      type: 'button',
      class: 'button button-muted',
      text: `Change ${plural(plan.change.length, 'role')}`,
      onclick: () => run(plan.change, [...buttons, ...extra]),
    });
    const cancel = el('button', {
      type: 'button',
      class: 'button button-outline',
      text: 'Cancel',
      onclick: () => {
        confirmBox.replaceChildren?.();
        all.focus?.();
      },
    });
    extra.push(go, cancel);
    const parts = [
      el('p', { class: 'graph-remark', text: `This sets ${thinkingWhat(plan.change)}.` }),
      plan.good.length
        ? el('p', { class: 'graph-remark', text: `Left out, the value is already good: ${plan.good.map((r) => `${r.name} (${counts(r.pct)} %)`).join(', ')}.` })
        : null,
      el('div', { class: 'thinking-confirm-buttons' }, go, cancel),
    ];
    confirmBox.replaceChildren?.(...parts.filter(Boolean)); // replaceChildren turns null into the text "null"
    go.focus?.();
    return { go, cancel };
  };
  const all = el('button', {
    type: 'button',
    class: 'button button-muted thinking-all',
    text: 'Try it for all over the cap',
    disabled: plan.reason ? true : null,
    'aria-describedby': plan.reason ? 'thinking-all-why' : null,
    onclick: () => confirmAll(),
  });
  buttons.push(all);
  card = el(
    'section',
    attrs,
    title,
    chart,
    el('ul', { class: 'explanation', 'aria-hidden': 'true' }, el('li', null, el('span', { class: 'draw-line line-cap' }), 'Suggested cap (a starting point, not measured)')),
    // STATS-INSIGHTS-2: what the share is worth in USD, and of the role's whole cost.
    rows.some((r) => r.usd != null)
      ? scrollBox(
          metricsTableOf(
            ['Role', 'Of its output', 'Cost', 'Of its cost'],
            rows.map((r) => [r.name, `${counts(r.pct)} %`, r.usd == null ? '-' : usd(r.usd), r.costPct == null ? '-' : `${counts(r.costPct)} %`]),
          ),
        )
      : null,
    advice,
    el(
      'div',
      { class: 'thinking-actions' },
      all,
      plan.reason ? el('span', { id: 'thinking-all-why', class: 'graph-remark', text: plan.reason }) : null,
    ),
    confirmBox,
    status,
    undo,
  );
  return card;
}

/** A remark line under a chart: the text, then its "?" when `help` is a HELP_TEXTS key. */
function remarkLine(x) {
  return el('p', { class: 'graph-remark' }, x.text, x.help ? ' ' : null, x.help ? toggletip(x.help, { label: x.label ?? x.text }) : null);
}

/** ST-INSIGHT-ROLES: the Needs attention item of the 1 h cache (the data sets `attention`: under 10 % read after 5 min, at least 1M written). */
function cache1hAttention(x) {
  if (!x?.attention) return null;
  return {
    text: `The 1h cache: only ${counts(x.read_after_5m_pct, Number.isInteger(Number(x.read_after_5m_pct)) ? 0 : 1)} % of reads come after 5 min, so the 5m cache is likely cheaper.`,
    tab: 'cost',
  };
}

/**
 * ST-C: the Tool errors fold's body: the tools that fail more than 5 % of their calls, the API errors, the agents the
 * per-turn watchdog stopped and the active time. Null when the time log has no done rows in the window.
 */
function toolErrorsBody(m) {
  if (!m?.agents) return null;
  const e = m.apiErrors ?? {};
  const failing = (m.tools ?? []).filter((x) => (x.errorRate ?? 0) > 5);
  const facts = [
    e.rate_limit || e.overloaded || e.other
      ? `API errors: ${counts(e.rate_limit)} rate limit, ${counts(e.overloaded)} overloaded, ${counts(e.other)} other.`
      : 'No API errors.',
    m.killed ? `The per-turn watchdog stopped ${plural(m.killed, 'agent')}.` : 'The per-turn watchdog stopped no agent.',
    m.time?.rowsWithActive
      ? `Active time ${statDuration(m.time.active_s / 60)} of ${statDuration(m.time.duration_s / 60)} wall time ` +
        `(${plural(m.time.idle_gaps, 'idle gap')} left out).`
      : null,
  ].filter(Boolean);
  return [
    failing.length
      ? scrollBox(
          metricsTableOf(
            ['Tool', 'Calls', 'Errors', 'Error rate'],
            failing.map((x) => [x.name, counts(x.calls), counts(x.errors), `${counts(x.errorRate, 1)} %`]),
          ),
        )
      : el('p', { class: 'graph-remark', text: 'No tool failed more than 5 % of its calls.' }),
    ...facts.map((text) => el('p', { class: 'graph-remark', text })),
  ];
}

// ---- ST-INSIGHT-HEALTH: the health signals (the per-turn token check, the CI pass rate, the check load and flaky files,
// slow guard runs, the compactions apart and the cost with no task by reason). Each reads its part of the data with its
// `state` ('ok', 'empty', 'error'); tested in queueBoardStatsHealth.test.ts. ----

/** One decimal only when the number has one ("2", "2.4"). */
const oneDecimal = (x) => counts(x, Number.isInteger(Number(x)) ? 0 : 1);

/**
 * The per-turn check's Needs attention item: one line for all its warnings (what it means in plain words, then the first
 * one's agent type, metric, factor and Claude Code version, and how many more), null when none fires.
 */
function turnSpikeAttention(t) {
  const w = t?.state === 'ok' && Array.isArray(t.warnings) ? t.warnings : [];
  if (!w.length) return null;
  const x = w[0];
  return {
    text:
      `Agents ${x.metric === 'thinking' ? 'think' : 'write'} more per turn than usual: ` +
      `${x.type} ${x.metric} is ${oneDecimal(x.ratio)}x its ${t.days}-day median` +
      (x.version ? ` on Claude Code ${x.version}` : '') +
      (w.length > 1 ? ` (and ${plural(w.length - 1, 'more warning')})` : '') +
      '. A model or Claude Code update may have changed it.',
    // The per-type table sits in the Machine tab's Tool errors fold; openStatTab opens and scrolls to it.
    tab: 'errors',
  };
}

/** The per-turn table for the Tool errors fold: per agent type the recent median against the baseline; null without data. */
function turnCheckBody(t) {
  if (!t) return null;
  if (t.state === 'error') return [el('p', { class: 'empty', text: 'Could not build the per-turn check; reload the board.' })];
  if (t.state !== 'ok') return [el('p', { class: 'empty', text: `Per turn: no agent finished in the last ${t.recent_hours ?? 24} h.` })];
  const v = (x) => (x == null ? '-' : counts(x));
  const before = (b) => (b?.median == null ? `too few (${counts(b?.n ?? 0)})` : `${counts(b.median)} (${counts(b.n)})`);
  return [
    remarkLine({
      text: `Tokens per turn, the last ${t.recent_hours} h against the ${t.days} days before (median; agents in brackets):`,
      help: 'stat.health.turnCheck',
      label: 'Tokens per turn',
    }),
    scrollBox(
      metricsTableOf(
        ['Agent type', 'Agents', 'Output', 'Output before', 'Thinking', 'Thinking before'],
        (t.perType ?? []).map((p) => [p.type, counts(p.recent?.n), v(p.recent?.output), before(p.baseline?.output), v(p.recent?.thinking), before(p.baseline?.thinking)]),
      ),
    ),
    ...(t.versions?.length
      ? [el('p', { class: 'graph-remark', text: `Claude Code in the last ${t.recent_hours} h: ${t.versions.map((x) => `${x.version} (${plural(x.agents, 'agent')})`).join(', ')}.` })]
      : []),
  ];
}

/** The CI figure of "Does the work land right?": green / (green + red) after a push; no run, time-out and infrastructure apart. Null without data. */
function ciPassRow(ci) {
  if (!ci) return null;
  const name = 'CI green after push';
  const tip = HELP_TEXTS['stat.health.ci']?.tip ?? null;
  if (ci.state === 'error') return { name, value: '-', detail: 'could not read the CI rows', tip };
  const apart = [
    ci.none ? `${counts(ci.none)} with no run` : null,
    ci.timeout ? `${counts(ci.timeout)} timed out` : null,
    ci.infra ? `${counts(ci.infra)} infrastructure` : null,
  ].filter(Boolean);
  // FIX-STATS-INSIGHTS-2 (M12): pushes in the window but none judged (every run timed out, hit an outage or never ran)
  // is its own state; with `of` 0 figureRowsShown would drop the row and the window would look like no pushes at all.
  if (!(Number(ci.judged) > 0) && apart.length)
    return { name, value: 'none judged', detail: `no run ended green or red; ${apart.join(', ')}`, of: null, tip };
  return {
    name,
    value: ci.rate_pct == null ? '-' : `${counts(ci.rate_pct)} %`,
    detail: `${counts(ci.green)} green of ${plural(ci.judged ?? 0, 'push', 'pushes')}` + (apart.length ? `; apart: ${apart.join(', ')}` : ''),
    of: ci.judged ?? 0,
    rate: true,
    tip,
  };
}

/**
 * The check load of Machine and health (`l` is sections.machine.gateLoad), as a list of nodes: a table of the commands
 * that got slower (worst calm load first), then any other command that is slow now (a busy machine, not measured), and
 * the rest folded under "N checks as usual". Only the reading 'ok' folds, so a slow or unknown reading is never hidden.
 */
function gateLoadPart(l) {
  if (l?.state === 'error') return [el('p', { class: 'empty', text: 'Could not build the check load; reload the board.' })];
  if (l?.state !== 'ok' || !l.rows?.length) return [el('p', { class: 'empty', text: 'No check has enough timed green runs in the window yet.' })];
  const word = { slower: 'the check itself got slower', busy: 'a busy machine, not a slower check', ok: 'as usual' };
  const table = (rows) =>
    scrollBox(
      metricsTableOf(
        ['Command', 'Now', 'Calm', 'Reading'],
        rows.map((r) => [
          r.command,
          `x ${oneDecimal(r.loadNow)}`,
          r.loadCalm == null ? 'under 3 calm runs' : `x ${oneDecimal(r.loadCalm)}`,
          word[r.reading] ?? r.reading,
        ]),
      ),
    );
  const slower = l.rows.filter((r) => r.reading === 'slower').sort((a, b) => b.loadCalm - a.loadCalm || b.loadNow - a.loadNow);
  const other = l.rows.filter((r) => r.reading !== 'slower' && r.reading !== 'ok').sort((a, b) => b.loadNow - a.loadNow);
  const usual = l.rows.filter((r) => r.reading === 'ok');
  const shown = [...slower, ...other];
  return [
    remarkLine({ text: 'Load, the latest green time against the best (calm: enough free memory):', help: 'stat.health.load', label: 'Load' }),
    slower.length
      ? null
      : el('p', { class: 'graph-remark', text: `No check got slower on a calm machine.${other.length ? ' These were slow in their latest run:' : ''}` }),
    shown.length ? table(shown) : null,
    usual.length ? deepFold('load', `${plural(usual.length, 'check')} as usual`, table(usual)) : null,
  ].filter(Boolean);
}

/** Guard decisions' slow line (lib/guardLog.js counts().slow): how many, from what time, per guard and the slowest; null when none. */
function slowGuardText(s) {
  if (!s?.count) return null;
  const by = Object.entries(s.byGuard ?? {})
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${k} ${counts(n)}`)
    .join(', ');
  return (
    `Slow guard runs: ${counts(s.count)} took ${oneDecimal((s.thresholdMs ?? 0) / 1000)} s or more` +
    (by ? ` (${by})` : '') +
    `, the slowest ${counts((s.maxMs ?? 0) / 1000, 1)} s.`
  );
}

/** The context fold's compaction line: the tracks' and the main sessions' apart (the orchestrator's among them); null without data. */
function compactionLine(s) {
  if (!s) return null;
  if (s.state === 'error') return { text: 'Could not count the compactions; reload the board.' };
  if (s.state !== 'ok') return { text: 'No compactions in the window.', help: 'stat.health.compactions', label: 'Compactions' };
  return {
    text:
      `Compactions: ${plural(s.tracks, 'track compaction')}, ${plural(s.session, 'main-session compaction')}` +
      (s.session ? ` (${counts(s.orchestrator)} orchestrator, ${counts(s.session - s.orchestrator)} other)` : '') +
      '.',
    help: 'stat.health.compactions',
    label: 'Compactions',
  };
}

/**
 * Whether the Most expensive tasks fold is drawn: with an expensive task, or for the cost with no task when it has
 * reasons or failed (its error line must show); an empty split with no expensive task draws no fold.
 */
function expensiveFoldShown(c) {
  return Boolean(c?.expensive?.length) || c?.unlinked?.state === 'ok' || c?.unlinked?.state === 'error';
}

/** The cost with no task by reason (in the Most expensive tasks fold): the line and a table; null without data. */
function unlinkedBody(u, days) {
  if (!u) return null;
  if (u.state === 'error') return [el('p', { class: 'empty', text: 'Could not split the cost with no task; reload the board.' })];
  if (u.state !== 'ok') return [el('p', { class: 'empty', text: `No cost without a task in the last ${days} days.` })];
  return [
    remarkLine({
      text: `Cost with no task in the last ${days} days: ${usd(u.usd)} over ${plural(u.agents, 'agent')}, by reason:`,
      help: 'stat.health.unlinked',
      label: 'Cost with no task',
    }),
    scrollBox(
      metricsTableOf(
        ['Reason', 'Cost', 'Agents', 'Agent types'],
        (u.reasons ?? []).map((r) => [String(r.text ?? r.reason), usd(r.usd), counts(r.agents), (r.types ?? []).map((x) => `${x.type} ${usd(x.usd)}`).join(', ') || '-']),
      ),
    ),
  ];
}

// ---- The reworked tab (plans/stats-vurdering-2026-11-18.md S2 to S7): a top row of five numbers, then the sections
// Cost and tokens, Flow, Quality and Machine. Every chart has one question as its title and one "?" whose setting
// buttons open the gear on the setting to change (openSettings, then focusSetting on the row); its advice shows inline
// only when the chart's own threshold is crossed (chartCrossed). The tables keep their "Does this look bad?" line. ----

/**
 * UX-3: the settings Statistics links to, by the name Settings shows for them (the registry row's title, or the own
 * section's heading for helpers). Only settings the gear really shows (lib/settingsRegistry.js CORE, or an own section
 * in board/settings.js OWN_PARTS) belong here: a hidden one would open Settings on nothing. queueBoardTips.test.ts
 * checks both, and that every key the help texts and the advice lines name is here.
 */
const SETTING_NAMES = Object.freeze({
  'limits.dailyBudget': 'Daily quota (USD)',
  'limits.nightRun': 'Night run',
  'limits.nightWindow': 'Night window (local time)',
  'limits.maxConcurrent': 'Concurrent tracks',
  'gateQueue.slots': 'Heavy gate slots',
  'gates.quick': 'Quick gate',
  'gates.full': 'Full gate',
  helpers: 'Helper agents',
  models: 'Model per agent',
});

/**
 * A quiet button that opens Settings on one registry row (the gear's own deep link, board/settings.js), named as
 * Settings names it. A key Settings does not show gets no button (null), never a button that does nothing.
 */
function settingButton(key) {
  const name = typeof key === 'string' && Object.prototype.hasOwnProperty.call(SETTING_NAMES, key) ? SETTING_NAMES[key] : null;
  if (!name) return null;
  return el('button', {
    type: 'button',
    class: 'link-button graph-setting',
    text: name,
    'aria-label': `Open ${name} in Settings`,
    onclick: async () => {
      await openSettings();
      focusSetting(settingTarget(key));
    },
  });
}

/** "Does this look bad? <what to do>" with a button per setting. */
function adviceLine(text, keys = []) {
  return el(
    'p',
    { class: 'graph-advice' },
    el('span', { class: 'graph-advice-q', text: 'Does this look bad? ' }),
    text,
    keys.length ? el('span', { class: 'graph-advice-keys' }, keys.map(settingButton)) : null,
  );
}

/** A table that scrolls inside its card on a narrow screen, never the page (S7). */
const scrollBox = (table) => el('div', { class: 'stat-scroll' }, table);

/**
 * One point per track agent against the cap (the context strip, S4): the points on one axis, a dashed cap line in the
 * neutral tone (near the cap is a state, not an error), and the points over 80 % of the cap marked.
 */
function dotStripAt({ points, cap, summary }) {
  const B = GW;
  const V = 12;
  const HO = 12;
  const H = 64;
  const mid = 26;
  const top = Math.max(cap, ...points.map((p) => p.end)) * 1.1;
  const x = (v) => V + (v / top) * (B - V - HO);
  const svg = s('svg', { viewBox: `0 0 ${B} ${H}`, class: 'graph-svg', role: 'img', 'aria-label': summary });
  svg.append(s('line', { x1: x(0), x2: x(top), y1: mid, y2: mid, class: 'axis' }));
  for (const v of [0, cap])
    svg.append(s('text', { x: x(v), y: H - 6, 'text-anchor': v ? 'middle' : 'start', text: thousand(v) }));
  svg.append(
    s('line', { x1: x(cap), x2: x(cap), y1: 6, y2: mid + 12, class: 'line-cap', ...tips(`Cap ${thousand(cap)}`) }),
    s('text', { x: x(cap) - 4, y: 12, 'text-anchor': 'end', text: `cap ${thousand(cap)}` }),
  );
  for (const p of points)
    svg.append(
      s('circle', {
        cx: x(p.end),
        cy: mid,
        r: 5,
        class: `point dot ${p.end > cap * 0.8 ? 's-near' : 's-context'}`,
        ...tips(`${p.track ?? 'track'}: ${thousand(p.end)}`),
      }),
    );
  return svg;
}

/**
 * ST-C: the four sub-tabs under the tiles (layer 2), Cost and tokens first. One panel shows at a time, as on the Checks
 * tab; the choice is kept in this browser (localStorage via the store wrapper) and so through every redraw.
 */
const STAT_TABS = Object.freeze([
  { key: 'cost', label: 'Cost and tokens' },
  { key: 'flow', label: 'Flow and speed' },
  { key: 'quality', label: 'Quality and autonomy' },
  { key: 'machine', label: 'Machine and health' },
]);
const STAT_TAB_KEY = 'queue-board-stat-tab';
/**
 * M22: saves a choice and says whether the store kept it. Blocked storage (the store wrapper drops the write, or it
 * throws) gives false: the caller then keeps the choice in memory for as long as the page is open.
 */
function keptInStore(key, value) {
  try {
    store.setItem(key, value);
    return store.getItem(key) === value;
  } catch {
    return false; // error-ignored: no storage, kept in memory instead
  }
}
/** M22: the tab chosen on this page when the store could not keep it (null: the store holds the choice). */
let statTabMem = null;
/** The tab shown: the saved one when it is a tab, else Cost and tokens. */
function statTabNow() {
  // M22: a choice the store could not keep (blocked storage) is held in memory, so it holds through a redraw.
  if (STAT_TABS.some((x) => x.key === statTabMem)) return statTabMem;
  let v = null;
  try {
    v = store.getItem(STAT_TAB_KEY);
  } catch {
    v = null; // error-ignored: no storage, the default
  }
  return STAT_TABS.some((x) => x.key === v) ? v : 'cost';
}
/** ST-B: the element id of a tab's panel (or a deep-dive fold); the Needs attention links find it by this id. */
const statSectionId = (id) => `stat-section-${id}`;
/** The tab button's id. */
const statTabId = (id) => `stat-tab-${id}`;
/** The section id (the tab) a panel was built for, from its element id; null for anything else. */
const statSectionTab = (fold) => /^stat-section-(.+)$/.exec(fold?.id ?? '')?.[1] ?? null;
/**
 * ST-C: a tab's panel (role tabpanel, labelled by its tab); hidden unless it is the chosen tab. Not a Tab stop itself:
 * its cards hold controls (WAI-ARIA); a panel with none, waiting or failed, gets its stop from bareSection.
 */
function statSection(id, title, ...content) {
  return el(
    'section',
    {
      class: 'stat-section stat-panel',
      id: statSectionId(id),
      role: 'tabpanel',
      'aria-labelledby': statTabId(id),
      'data-title': title,
      'data-tab': id,
      hidden: id !== statTabNow() || null,
    },
    ...content,
  );
}
/** A panel with nothing to focus in it (a skeleton or an error line): the panel itself is the Tab stop. */
function bareSection(id, title, ...content) {
  const panel = statSection(id, title, ...content);
  panel.setAttribute('tabindex', '0');
  return panel;
}

/** The tab button that keeps focus through a redraw (the refresh rebuilds the page); null: none. */
let statFocusTab = null;
/**
 * ST-C: the tablist (WAI-ARIA, roving tabindex): Left and Right (wrapping), Home and End move the focus between the
 * tabs; Enter or Space (a button's click) selects. A screen this narrow wraps the tabs onto two lines.
 */
function statTabList(now = statTabNow()) {
  return el(
    'div',
    {
      // sticky-tabs (BOARD-STATS-COMPACT-1): the row stays at the top of the page while it scrolls, as Settings' tabs.
      class: 'toggles stat-tabs sticky-tabs',
      role: 'tablist',
      'aria-label': 'Statistics sections',
      onkeydown: (e) => {
        const tabs = [...e.currentTarget.querySelectorAll('[role="tab"]')];
        const i = tabs.indexOf(document.activeElement);
        if (i < 0) return;
        const j = window.QueueA11y.tabMeasure(tabs.length, i, e.key);
        if (j == null) return;
        e.preventDefault();
        // Roving tabindex: the focused tab is the one in the Tab order (selection stays with Enter or Space).
        tabs.forEach((t, k) => t.setAttribute('tabindex', k === j ? '0' : '-1'));
        tabs[j].focus();
      },
    },
    STAT_TABS.map((x) =>
      el('button', {
        type: 'button',
        role: 'tab',
        id: statTabId(x.key),
        class: 'toggles-button stat-tab',
        'data-tab': x.key,
        'aria-selected': x.key === now ? 'true' : 'false',
        'aria-controls': statSectionId(x.key),
        tabindex: x.key === now ? '0' : '-1',
        text: x.label,
        onclick: (e) => chooseStatTab(x.key, e.currentTarget),
        onfocus: () => {
          statFocusTab = x.key;
        },
        onblur: (e) =>
          onFocusLeft(e, () => {
            if (e.relatedTarget || statFocusTab === x.key) statFocusTab = null;
          }),
      }),
    ),
  );
}
/**
 * Selects a tab: kept in the store, its panel shown and the others hidden in place (no refetch), the charts fitted to
 * the panel now that it has a width, and the focus on the tab. `from` is any element in the page's root (the tab or a
 * panel).
 */
function chooseStatTab(key, from = null) {
  if (!STAT_TABS.some((x) => x.key === key)) return;
  statTabMem = keptInStore(STAT_TAB_KEY, key) ? null : key;
  const root = (from?.closest?.('.stat-tabs') ?? from)?.parentElement ?? document;
  for (const b of root.querySelectorAll('.stat-tabs [role="tab"]')) {
    const on = b.getAttribute('data-tab') === key;
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.setAttribute('tabindex', on ? '0' : '-1');
  }
  for (const p of root.querySelectorAll('.stat-panel')) p.hidden = p.getAttribute('data-tab') !== key;
  fitCharts(root.querySelector(`.stat-panel[data-tab="${CSS.escape(key)}"]`));
  root.querySelector(`.stat-tabs [data-tab="${CSS.escape(key)}"]`)?.focus();
}
/** After a redraw: the focus back on the tab it was on, when the redraw dropped it (on the body). */
function refocusTab(root) {
  if (statFocusTab == null) return;
  const a = document.activeElement;
  if (!a || a === document.body) root?.querySelector?.(`.stat-tabs [data-tab="${CSS.escape(statFocusTab)}"]`)?.focus?.();
}

/**
 * ST-C: a deep-dive block (layer 3) at the bottom of a tab: a fold, closed when the page loads. One opened stays open
 * through the redraws while the page is open (not saved: the next visit starts closed again).
 */
const statFoldsOpen = new Set();
function deepFold(id, title, ...content) {
  const fold = el(
    'details',
    { class: 'stat-fold stat-deep', id: statSectionId(id), open: statFoldsOpen.has(id) || null },
    el('summary', null, title),
    ...content,
  );
  fold.addEventListener('toggle', () => {
    if (fold.open) statFoldsOpen.add(id);
    else statFoldsOpen.delete(id);
  });
  return fold;
}

/**
 * ST-B: the five tiles on top, always five and in this order: cost per merged task all in, done against added per day,
 * right first time, open questions, quota (or Focus done by without a reading). None of their figures shows again lower
 * on the page (COST_DETAIL and the tab cards leave them out).
 */
function topRow(d) {
  const out = [costAllInTile(d), doneAddedTile(d), rightFirstTile(d), openQuestionsTile(d), quotaTile(d)];
  return el('section', { class: 'keyFigures', 'aria-label': 'Key figures' }, out);
}

/**
 * ST-B: the line under the tiles, "Focus done by: ~Tue 4 Nov (likely; safe by …)", from the forecast. Null when there is
 * none, or when the quota tile already became "Focus done by" (no reading), so the figure never shows twice.
 */
function statFocusLine(d) {
  const fd = focusDone(d.forecast);
  if (!fd) return null;
  const top = d.sections?.top;
  if (!top?.quota && !(top?.fiveHour?.state === 'ok' && top.fiveHour.used_pct != null)) return null;
  return el('p', { class: 'stat-forecast', text: `${fd.scope} done by: ${focusDoneText(fd)}` });
}

/**
 * ST-B: the Needs attention items. Each function returns null (nothing to say) or { text, tab }: the line (shown whole,
 * so it says what is wrong in plain words) and the sub-tab its link opens (a Statistics section id, or 'decisions' for
 * the Decisions room). Later tasks add items at the END.
 */
const ATTENTION_ITEMS = [
  // The 7-day quota runs out before it resets at this pace (weekQuota.warn: pace over 100 % after the first hours).
  (d) => {
    const q = d.sections?.top?.quota;
    return q?.warn
      ? { text: `Quota pace ${pctText(q.pace_pct)}: at this rate the weekly quota runs out before it resets.`, tab: 'cost' }
      : null;
  },
  // More added than done in each of the last two weeks.
  (d) => (d.sections?.top?.growing ? { text: 'More tasks added than done two weeks running: the queue grows.', tab: 'flow' } : null),
  // An open owner question older than the open-question warning.
  (d) => {
    const w = d.sections?.top?.waiting;
    return w?.oldest_warn
      ? {
          text: `An owner question has waited ${statDuration(w.oldest_min)} (the warning is at ${statDuration(w.oldest_warn_min)}).`,
          tab: 'decisions',
        }
      : null;
  },
  // The orchestrator's share of all measured cost over orchestratorSplit's warn_pct.
  (d) => {
    const c = d.sections?.top?.costAllIn;
    return c?.warn
      ? {
          text: `The orchestrator is ${pctText(c.share_pct)} of all measured cost (the warning is at ${pctText(c.warn_pct)}).`,
          tab: 'cost',
        }
      : null;
  },
  // ST-INSIGHT-ROLES: the 1 h cache is written at twice the price, but few reads come after 5 min.
  (d) => cache1hAttention(d.sections?.cost?.roles?.cache1h),
  // ST-INSIGHT-HEALTH: output or thinking per turn over 2x its baseline (a model or Claude Code update).
  (d) => turnSpikeAttention(d.sections?.machine?.turnCheck),
];
/** The items that fire now (an item that throws counts as quiet). */
function attentionItems(d) {
  return ATTENTION_ITEMS.map((f) => {
    try {
      return f(d);
    } catch {
      return null; // error-ignored: one broken item never hides the others
    }
  }).filter((x) => x && x.text);
}
/** The names the strip's links say. */
const STAT_TAB_NAMES = Object.freeze({
  ...Object.fromEntries(STAT_TABS.map((x) => [x.key, x.label])),
  decisions: 'Decisions',
  errors: 'per-turn table',
});
/**
 * Opens a sub-tab: Decisions, or a Statistics tab (selected, its tab focused). A deep-dive fold's id opens the fold and
 * selects the tab it sits in.
 */
function openStatTab(tab) {
  if (tab === 'decisions') {
    if (typeof openDecisions === 'function') openDecisions();
    return;
  }
  const target = document.getElementById(statSectionId(tab));
  if (!target) return;
  const panel = target.closest?.('.stat-panel') ?? target;
  if (target !== panel) {
    // Remember it now: the toggle event comes later, and a redraw before it must keep the fold open.
    target.open = true;
    statFoldsOpen.add(tab);
  }
  chooseStatTab(panel.getAttribute('data-tab') ?? tab, panel);
  if (target !== panel) target.scrollIntoView?.({ block: 'start' });
}
/**
 * Whether an item's link has somewhere to go: Decisions needs its opener, a section needs to be drawn on the page.
 * `targets` is the Set of section ids drawn this time (null: not known, the link stays).
 */
function attentionTargetOk(tab, targets) {
  if (tab === 'decisions') return typeof openDecisions === 'function';
  return targets == null || targets.has(tab);
}
/** One chip: the whole line (it wraps, never cut), and an "Open" link to its tab when that is on the page. */
function attentionChip(x, targets) {
  const where = `Open ${STAT_TAB_NAMES[x.tab] ?? x.tab}`;
  return el(
    'li',
    { class: 'stat-attention-chip' },
    el('span', { class: 'stat-attention-label', text: x.text }),
    ...(attentionTargetOk(x.tab, targets)
      ? [el('button', { type: 'button', class: 'link-button stat-attention-open', text: 'Open', 'aria-label': where, 'data-tip': where, onclick: () => openStatTab(x.tab) })]
      : []),
  );
}
/**
 * The Needs attention strip: null (nothing drawn, 0 px) when no item fires, else a chip for EVERY item: a warning is
 * never folded away to save space. An item's link is left out when its target is missing (the chip stays), so no button
 * leads nowhere.
 */
function attentionStrip(d, targets = null) {
  const items = attentionItems(d);
  if (!items.length) return null;
  return el(
    'section',
    { class: 'stat-attention', 'aria-labelledby': 'stat-attention-title' },
    el('h3', { id: 'stat-attention-title', class: 'stat-attention-title', text: 'Needs attention' }),
    el('ul', { class: 'stat-attention-list' }, items.map((x) => attentionChip(x, targets))),
  );
}

/** ST-B: the windows the header offers and the key the choice is kept under (this browser only). */
const STAT_WINDOWS = Object.freeze([7, 14, 28]);
const STAT_DAYS_KEY = 'queue-board-stat-days';
/** M22: the window picked on this page when the store could not keep it (null: the store holds the choice). */
let statDaysMem = null;
/** The window the page shows: the saved choice when it is 7, 14 or 28, else 14. */
function statDays() {
  // M22: a pick the store could not keep (blocked storage) is held in memory, so the window still switches.
  if (STAT_WINDOWS.includes(statDaysMem)) return statDaysMem;
  let v = null;
  try {
    v = Number(store.getItem(STAT_DAYS_KEY));
  } catch {
    v = null; // error-ignored: no storage, the default
  }
  return STAT_WINDOWS.includes(v) ? v : 14;
}
/**
 * M21: calls `letGo` when the blur `e` means the reader left the button: focus moved on (a relatedTarget), or a click on
 * a spot that takes no focus (the button still on the page once the event is over and no longer the active element). A
 * blur from the redraw removing the button, or from the browser window losing focus (the button stays the active
 * element), is not one: refocusTab and refocusWindow give the focus back.
 */
function onFocusLeft(e, letGo) {
  if (e.relatedTarget) {
    letGo();
    return;
  }
  const button = e.currentTarget;
  queueMicrotask(() => {
    if (button?.isConnected && document.activeElement !== button) letGo();
  });
}
/** The window button that keeps focus through the redraws a pick causes (null: none). */
let statFocusDays = null;
/**
 * Picks a window: saved and fetched again. The old figures stay on the page until the new ones arrive (no flash of
 * "Fetching"); the version is dropped so the answer is never "unchanged". The pressed button keeps the focus.
 */
function setStatDays(n) {
  if (!STAT_WINDOWS.includes(n) || n === statDays()) return;
  statDaysMem = keptInStore(STAT_DAYS_KEY, String(n)) ? null : n;
  t.stat.version = null;
  statFocusDays = n;
  if (typeof draw === 'function') draw();
  if (typeof getStatistics === 'function') getStatistics();
}
/**
 * After a redraw: the focus back on the window button just pressed, when the redraw dropped it (on the body). Each part
 * of the new window redraws the page as it lands (the tiles, then the tabs), so it is kept until the last one is in or
 * has failed, then let go.
 */
function refocusWindow(root) {
  if (statFocusDays == null) return;
  const a = document.activeElement;
  if (!a || a === document.body) root?.querySelector?.(`.stat-window [data-days="${CSS.escape(statFocusDays)}"]`)?.focus?.();
  // A part still marked updating redraws the page once more, so the pick is kept for it too.
  const coming = (tab) =>
    statWaiting(t.stat.parts ?? null, statDays(), tab, t.stat.version, statPartError) ||
    ['summary', tab].some((name) => !statPartError(name) && t.stat.parts?.[name]?.updating);
  if (!STAT_TABS.some((x) => coming(x.key))) statFocusDays = null;
}
/** The 7d | 14d | 28d segmented control (role group, aria-pressed), the same .toggles as the other switches. */
function windowPicker() {
  const now = statDays();
  return el(
    'div',
    { class: 'toggles stat-window', role: 'group', 'aria-label': 'Statistics window' },
    STAT_WINDOWS.map((n) =>
      el('button', {
        type: 'button',
        class: 'toggles-button',
        'aria-pressed': n === now ? 'true' : 'false',
        'data-days': String(n),
        text: `${n}d`,
        onclick: () => setStatDays(n),
        onblur: (e) =>
          onFocusLeft(e, () => {
            statFocusDays = null;
          }),
      }),
    ),
  );
}
/**
 * The header: Statistics with its "?", the window choice and the short price note (STATS-THINKING-BOX-1: no "?" of its
 * own; the Cost tab's tips already say it is the API list price).
 */
function statHead() {
  return el(
    'div',
    { class: 'stat-head' },
    el('h2', { class: 'decide-heading', text: 'Statistics' }),
    toggletip('stat.window', { label: 'Statistics' }),
    windowPicker(),
    // STATS-PRINT-1: board/statsPrint.js (a unit test may run this file alone).
    typeof statPrintButton === 'function' ? statPrintButton() : null,
    el('span', { class: 'stat-price', text: 'API list price, not your bill' }),
  );
}

/**
 * STATS-THINKING-BOX-1: whether the page still waits on figures for window `days`: the tiles (summary) or the chosen
 * tab `tab` are missing or are for another window. Figures of the window that are only being refreshed (updating) are not
 * waited for: a busy queue refreshes them all the time. `parts` is t.stat.parts; without parts (an
 * older server, the whole answer at once) it waits until the answer has a version. A part that failed is not waited for
 * (`failed(name)`). Pure, for the unit test.
 */
function statWaiting(parts, days, tab, version, failed = () => false) {
  if (!parts) return !version;
  return ['summary', tab].some((name) => {
    if (failed(name)) return false;
    const p = parts[name];
    return !p?.data || p.days !== days;
  });
}

/**
 * STATS-THINKING-BOX-1: the one loading indicator, right under the window buttons: a moving bar with the window it
 * loads, in place of the old "Updating …" lines and the bar on each tab. Gone in the same render the part for the
 * chosen window arrives; a failed fetch or refresh shows its error line instead (statState, statUpdating), never a bar.
 */
function statLoading() {
  if (t.stat.error) return null;
  if (Object.values(t.stat.parts ?? {}).some((p) => p?.stale?.error)) return null;
  const days = statDays();
  const tab = typeof statTabNow === 'function' ? statTabNow() : 'cost';
  if (!statWaiting(t.stat.parts ?? null, days, tab, t.stat.version, statPartError)) return null;
  const text = `Fetching the ${days}-day figures …`;
  return typeof lazyPending === 'function'
    ? lazyPending(text, { class: 'stat-loading' })
    : el('p', { class: 'stat-state stat-loading', role: 'status', text });
}
/** A visible chip for a card whose window does not follow the header (Efficiency: 28 days, as ravenseat cost). */
const windowChip = (days) => el('span', { class: 'stat-chip', text: `${days}d` });
/**
 * ST-C: the Efficiency rows the Cost detail fold shows (the CLI keeps all). Cost per task, first pass and right first time
 * are a top tile; the build/review/fix split, your edits and the reviewer hit rate are cards on the tabs, so they are
 * left out: no figure twice on the page.
 */
const COST_DETAIL = Object.freeze(['leadTime', 'overhead', 'unlinked']);
/** ST-C: board words for the server's percentile jargon ("p50 3 h" reads "typical 3 h"). */
const plainWords = (text) =>
  String(text ?? '')
    .replace(/\bp50\b/g, 'typical')
    .replace(/\bp85\b/g, 'most within')
    .replace(/\bp95\b/g, 'slow');
/** ST-C: actual against estimate in words: 0.92 "8 % under estimate", 1.1 "10 % over estimate". */
function estimateWords(ratio) {
  if (ratio == null || !Number.isFinite(Number(ratio))) return null;
  const p = Math.round((Number(ratio) - 1) * 100);
  return p === 0 ? 'as estimated' : `${Math.abs(p)} % ${p < 0 ? 'under' : 'over'} estimate`;
}

/** STATS-INSIGHTS-2: the cost per task of each class under "Where the money goes"; under five tasks says too few. */
function perTaskTable(phases) {
  return scrollBox(
    metricsTableOf(
      ['Class', 'Tasks', 'Per task'],
      phases.map((p) => [p.class, counts(p.tasks), p.tasks < 5 ? 'too few' : usd((p.build + p.review + p.fix) / p.tasks)]),
    ),
  );
}

/** STATS-INSIGHTS-2: board words for the fix round causes (lib/roundCause.js CAUSES). */
const FIX_CAUSE_WORDS = Object.freeze({
  'review-H': 'high finding',
  'review-M': 'medium finding',
  'gate-red': 'red check',
  'gate-infra': 'check failed on the machine',
  ownership: 'missing files',
  unclear: 'unclear',
  unrecorded: 'not recorded',
});

/** STATS-INSIGHTS-2: the cost by number of fix rounds, and the top causes (lib/statisticsSections.js fixBuckets). */
function fixCostCard(b) {
  return el(
    'section',
    { class: 'stat-card', 'aria-labelledby': 'fixcost-stat-title', 'data-card': 'fix-cost' },
    cardTitle('fixcost-stat-title', 'Cost by fix rounds'),
    b.tasks
      ? scrollBox(
          metricsTableOf(
            ['Fix rounds', 'Tasks', 'Per task', 'Share of cost'],
            b.rows.map((r) => [
              r.bucket,
              counts(r.tasks),
              !r.tasks ? '-' : r.mean_usd == null ? 'too few' : usd(r.mean_usd),
              r.share_pct == null ? '-' : `${counts(r.share_pct)} %`,
            ]),
          ),
        )
      : el('p', { class: 'empty', text: 'No finished task with a measured cost in the window yet.' }),
    b.causes?.length
      ? scrollBox(metricsTableOf(['Top fix causes', 'Rounds', 'Tasks'], b.causes.map((c) => [FIX_CAUSE_WORDS[c.cause] ?? c.cause, counts(c.rounds), counts(c.tasks)])))
      : null,
  );
}

/**
 * STATS-INSIGHTS-2: how build agents start, per role, the earlier half of the window and then the later one
 * (lib/statisticsSections.js buildStart): the tool calls before the first change and the context at the start.
 */
function buildStartCard(rows) {
  const pair = (r, key, f) => [r.earlier, r.later].map((h) => (!h.agents ? '-' : h[key] == null ? 'too few' : f(h[key]))).join(' → ');
  return el(
    'section',
    { class: 'stat-card', 'aria-labelledby': 'buildstart-stat-title', 'data-card': 'build-start' },
    cardTitle('buildstart-stat-title', 'Before the first change, first half → second half of the window'),
    rows.length
      ? scrollBox(
          metricsTableOf(
            ['Role', 'Agents', 'Calls, typical', 'Calls, slow (1 in 10)', 'Context at start'],
            rows.map((r) => [r.role, `${counts(r.earlier.agents)} → ${counts(r.later.agents)}`, pair(r, 'calls_p50', counts), pair(r, 'calls_p90', counts), pair(r, 'context_start', thousand)]),
          ),
        )
      : el('p', { class: 'empty', text: 'No build agent finished in the window yet.' }),
  );
}

/** STATS-INSIGHTS-2: files added during a track against automatic grants per day (lib/statisticsSections.js filesAddedPerDay). */
function filesAddedCard(f, windowDays) {
  const days = windowDaysOf(windowDays);
  return el(
    'section',
    { class: 'blocker-stat', 'aria-labelledby': 'filesadded-stat-title' },
    el('h4', { id: 'filesadded-stat-title', class: 'stat-card-title', text: `Files added to running tasks, last ${days} days` }),
    f.rows.length
      ? metricsTableOf(
          ['Day', 'Adds', 'Automatic grants'],
          [['Total', counts(f.added), counts(f.granted)], ...f.rows.map((r) => [date(r.day), counts(r.added), counts(r.granted)])],
        )
      : el('p', { class: 'empty', text: `No file was added to a running task in the last ${days} days.` }),
  );
}

/** ST-C tab Cost and tokens: what the days cost, where the money goes, the tokens, the models; three deep-dive folds. */
function costSectionOf(d) {
  const n = d.keyFigures;
  const c = d.sections?.cost;
  const night = String(d.nightWindow ?? '23-06').replace('-', ' to ');
  // ST-DATA-1: usd is the subagents; the orchestrator's own cost is its own part (null on a day without a reading).
  const subTotal = d.costPerDay.reduce((a, r) => a + r.usd, 0);
  const orchTotal = d.costPerDay.reduce((a, r) => a + (r.orchestrator ?? 0), 0);
  const costTotal = subTotal + orchTotal;
  const nightTotal = d.costPerDay.reduce((a, r) => a + r.night, 0);
  const nightShare = subTotal ? Math.round((nightTotal / subTotal) * 100) : 0;
  const orchNote = d.orchestratorDays?.note ?? null;
  // cicd-RV75: the legend entry only when a bar carries an orchestrator part (not on 'empty' nor on 'error').
  const orchShown = d.costPerDay.some((r) => (r.orchestrator ?? 0) > 0);
  // cicd-RV75: the tasks of a client that reports no token use are left out of these figures; one visible line says so.
  const notMeasured = d.notMeasured?.count ? d.notMeasured.line ?? null : null;
  const notes = [orchNote, notMeasured].filter(Boolean).map((t) => ` ${t}`).join('');
  const cards = [
    graph(
      'Cost per day',
      barGraph({
        rows: d.costPerDay.map((r) => ({
          day: r.day,
          dayPart: Math.max(0, r.usd - r.night),
          night: r.night,
          orchestrator: r.orchestrator ?? 0,
          usd: r.usd + (r.orchestrator ?? 0),
        })),
        series: [
          { key: 'dayPart', css: 's-day' },
          { key: 'night', css: 's-night' },
          { key: 'orchestrator', css: 's-orchestrator' },
        ],
        format: axisMoney,
        tipsFor: (r) =>
          `${date(r.day)}: ${usd(r.usd)}, of which night ${usd(r.night)}` + (r.orchestrator ? ` and orchestrator ${usd(r.orchestrator)}` : ''),
        stroke: n.dailyBudget ? { val: n.dailyBudget, css: 'line-quota', tips: `Daily quota ${usd(n.dailyBudget)}` } : null,
        summary:
          `Cost per day in the last ${d.windowDays} days: ${usd(costTotal)} in total, orchestrator ${usd(orchTotal)} of it, ` +
          `${nightShare} % of the subagents' cost at night (${night})` +
          (n.dailyBudget ? `, daily quota ${usd(n.dailyBudget)}.` : '.') +
          notes,
        empty: `No cost logged in the last ${d.windowDays} days.`,
      }),
      [
        ['s-day', 'Day'],
        ['s-night', `Night (${night})`],
        // No orchestrator bar in the window (no reading, or it failed): no legend entry for a series that is not there.
        ...(orchShown ? [['s-orchestrator', 'Orchestrator']] : []),
        ...(n.dailyBudget ? [['line-quota', 'Daily quota', true]] : []),
      ],
      {
        help: 'stat.chart.costDays',
        // The orchestrator note (too few days, error) and the not-measured line as visible text, not only in the
        // chart's aria-label.
        inline: `${nightShare} % at night.${notes}`,
        // The bars carry the orchestrator part, so "days over quota" counts the same total.
        crossed: chartCrossed('quota', { days: d.costPerDay.map((r) => r.usd + (r.orchestrator ?? 0)), quota: n.dailyBudget }),
      },
    ),
  ];
  // BOARD-COST-PER-MERGE-DAY-1: right after Cost per day, the same window: each day's whole cost / the tasks merged
  // that day. A day with cost and no merge has no bar and a "no merge" mark (never a divide by zero).
  const perMerged = d.costPerMergedDay;
  if (Array.isArray(perMerged)) {
    const mergedSum = perMerged.reduce((a, r) => a + r.merged, 0);
    const mergedCost = perMerged.reduce((a, r) => a + (r.merged > 0 ? r.cost : 0), 0);
    const noMergeDays = perMerged.filter((r) => r.noMerge).length;
    cards.push(
      graph(
        'Cost per merged task per day',
        barGraph({
          rows: perMerged.map((r) => ({ ...r, perTaskBar: r.perTask ?? 0 })),
          series: [{ key: 'perTaskBar', css: 's-day' }],
          format: axisMoney,
          mark: (r) => (r.noMerge ? 'no merge' : null),
          tipsFor: (r) =>
            r.merged > 0
              ? `${date(r.day)}: ${usd(r.perTask)} per merged task (cost ${usd(r.cost)}, ${r.merged} merged)`
              : r.noMerge
                ? `${date(r.day)}: no merge (cost ${usd(r.cost)})`
                : `${date(r.day)}: no cost, no merge`,
          summary:
            `Cost per merged task per day in the last ${d.windowDays} days: ` +
            (mergedSum ? `${usd(mergedCost / mergedSum)} per task on the days with a merge (${mergedSum} merged)` : 'no merged task') +
            (noMergeDays ? `, ${plural(noMergeDays, 'day')} with cost and no merge.` : '.'),
          empty: `No cost or merged task in the last ${d.windowDays} days.`,
        }),
        [['s-day', 'Per merged task']],
        {
          help: 'stat.chart.costPerMergedDay',
          inline: noMergeDays ? `${plural(noMergeDays, 'day')} with cost and no merge.` : undefined,
        },
      ),
    );
  }
  if (c) {
    // Where does the money go: build, review and fix round per class (the tasks' measured cost.phases).
    cards.push(
      graph(
        'Where the money goes',
        c.phases.length
          ? horizontalGraph({
              groups: c.phases.map((p) => ({
                rows: [
                  {
                    label: p.class,
                    labelTip: classTip(p.class),
                    strong: true,
                    parts: [
                      { val: p.build, css: 's-work' },
                      { val: p.review, css: 's-review' },
                      { val: p.fix, css: 's-fix' },
                    ],
                    text: usd(p.build + p.review + p.fix),
                    tips: `${p.class}, ${plural(p.tasks, 'task')}: build ${usd(p.build)}, review ${usd(p.review)}, fix rounds ${usd(p.fix)}`,
                  },
                ],
              })),
              max: Math.max(0.01, ...c.phases.map((p) => p.build + p.review + p.fix)),
              format: axisMoney,
              summary:
                'Cost per class split in build, review and fix rounds: ' +
                c.phases.map((p) => `${p.class} ${usd(p.build + p.review + p.fix)}`).join(', ') +
                (c.fixShare != null ? `. Fix rounds ${c.fixShare} % of it.` : '.'),
              empty: 'No measured phase cost yet.',
            })
          : emptyChart('No measured phase cost yet.'),
        [['s-work', 'Build'], ['s-review', 'Review'], ['s-fix', 'Fix rounds']],
        {
          help: 'stat.chart.costPhases',
          inline: c.fixShare != null ? `Rework share ${c.fixShare} % (fix rounds).` : null,
          table: c.phases.length ? perTaskTable(c.phases) : null,
          crossed: chartCrossed('fixShare', { share: c.fixShare }),
        },
      ),
      graph(
        'Tokens and cache efficiency',
        barGraph({
          rows: c.tokenMix,
          series: [
            { key: 'input', css: 's-input' },
            { key: 'output', css: 's-output' },
            { key: 'cache_read', css: 's-cache-read' },
            { key: 'cache_write', css: 's-cache-write' },
          ],
          format: axisMoney,
          tipsFor: (r) =>
            `${date(r.day)}: input ${usd(r.input)}, output ${usd(r.output)}, cache read ${usd(r.cache_read)}, cache write ${usd(r.cache_write)}`,
          summary:
            `Cost per token kind per day, last ${d.windowDays} days, subagents only` +
            (c.cacheWriteShare != null ? `; cache write ${c.cacheWriteShare} % of it.` : '.'),
          empty: `No token cost logged in the last ${d.windowDays} days.`,
        }),
        [['s-input', 'Input'], ['s-output', 'Output'], ['s-cache-read', 'Cache read'], ['s-cache-write', 'Cache write']],
        {
          help: 'stat.chart.tokens',
          // ST-C: the cache expiries inline, only when there were any (their own chart is gone).
          inline:
            [
              c.cacheWriteShare != null ? `Cache write ${c.cacheWriteShare} %.` : null,
              (() => {
                const rows = Array.isArray(c.cacheExpiry) ? c.cacheExpiry : [];
                const n = rows.reduce((a, r) => a + (r.count ?? 0), 0);
                const u = rows.reduce((a, r) => a + (r.usd ?? 0), 0);
                return n > 0 ? `${plural(n, 'cache expiry', 'cache expiries')}${u > 0 ? `, about ${usd(u)} extra` : ''}.` : null;
              })(),
            ]
              .filter(Boolean)
              .join(' ') || null,
          // ST-INSIGHT-ROLES: the 1 h vs 5 min cache line with its own "?".
          lines: tokenCardLines(c.roles),
          crossed: chartCrossed('cacheWrite', { share: c.cacheWriteShare }),
        },
      ),
    );
    // STATS-THINKING-BOX-1: the thinking share per role in its own card (only with the roles part of the data).
    if (c.roles) cards.push(thinkingCard(c.roles, thinkingCard.kept));
    if (c.fixBuckets) cards.push(fixCostCard(c.fixBuckets));
    if (c.buildStart) cards.push(buildStartCard(c.buildStart));
  }
  // ST-INSIGHT-ROLES: role, model and effort with the fix rate; the older per-model card only without that data.
  const models = rolesModelsCard(c, d.windowDays) ?? modelsCard(d.metrics);
  if (models) cards.push(models);
  const folds = [];
  // ST-INSIGHT-HEALTH: the cost with no task by reason sits in the same fold, so it shows even without an expensive task.
  const unlinked = unlinkedBody(c?.unlinked, d.windowDays);
  if (expensiveFoldShown(c))
    folds.push(
      deepFold(
        'expensive',
        // cicd-RV108: with no expensive task the fold holds only the cost with no task, and says so.
        c?.expensive?.length ? 'Most expensive tasks' : 'Cost with no task',
        c?.expensive?.length
          ? scrollBox(
              metricsTableOf(
                ['Task', 'Class', 'Cost', 'Fix rounds', 'Context max'],
                c.expensive.slice(0, 5).map((x) => [x.id, { text: x.class ?? '-', tip: classTip(x.class) }, usd(x.usd), counts(x.fix_rounds), x.context_max ? thousand(x.context_max) : '-']),
              ),
            )
          : null,
        unlinked,
        // The unlinked cost is a row of Cost detail (no figure twice): this line splits the rest.
        n.costPerMerged?.source === 'time-log'
          ? el('p', {
              class: 'graph-remark',
              text:
                `Of the measured cost: merged ${usd(n.costPerMerged.parts.merged)}, cancelled ${usd(n.costPerMerged.parts.cancelled)}, ` +
                `still open ${usd(n.costPerMerged.parts.open)}.`,
            })
          : null,
      ),
    );
  if (c)
    folds.push(
      deepFold(
        'context',
        'Context cap and compactions',
        graph(
        'Tracks near the context cap',
        c.context.points.length
          ? dotStrip({
              points: c.context.points,
              cap: c.context.cap,
              summary: `Context at end for ${c.context.points.length} track agents against the cap ${thousand(c.context.cap)}: ${c.context.near} over 80 %.`,
            })
          : emptyChart('No track agents with context logged yet.'),
        [['s-context', 'One track'], ['s-near', 'Over 80 % of the cap'], ['line-cap', `Cap ${thousand(c.context.cap)}`, true]],
        {
          help: 'stat.chart.context',
          inline:
            `${c.context.near} of ${c.context.points.length} near the cap` +
            (c.context.source === 'default' ? ' (the 300k default)' : ` (autoCompactWindow in ${c.context.source})`) +
            // ST-INSIGHT-HEALTH: with the split, the compactions are a line of their own below (also on an empty chart).
            (!c.context.compactionSplit && c.context.compactions ? `, ${plural(c.context.compactions, 'compaction')}.` : '.'),
          crossed: chartCrossed('nearCap', { near: c.context.near, total: c.context.points.length }),
        },
        ),
        compactionLine(c.context.compactionSplit) ? remarkLine(compactionLine(c.context.compactionSplit)) : null,
      ),
    );
  folds.push(efficiencySectionOf(d));
  return statSection('cost', 'Cost and tokens', el('div', { class: 'graphs stat-row' }, cards), ...folds);
}

/**
 * "Did the plans hold?" (PG-6, lib/planPostCheck.js): each built plan's size estimate against its tasks and fix rounds,
 * the estimate against the measured time, the cost and the owner's success answer, then the record per size. Display
 * only; null (nothing drawn) without built plans. Always on since SETTINGS-CUT-B2 (plans.postCheck retired), so the
 * advice names no setting.
 */
function plansFollowUp(p) {
  if (!p?.rows?.length) return null;
  const hours = (m) => (m == null ? '-' : statDuration(m));
  const success = (r) => (r.question ? r.success ?? 'not answered' : '-');
  return el(
    'section',
    { class: 'stat-card', 'aria-label': 'Did the plans hold?' },
    scrollBox(
      metricsTableOf(
        ['Plan', 'Size', 'Estimate', 'Tasks + fix rounds', 'Estimated time', 'Measured time', 'Cost', 'Success'],
        p.rows.map((r) => [
          r.id,
          r.size ?? '-',
          r.estimate_tasks == null ? 'no estimate' : `${r.estimate_tasks} tracks`,
          `${r.tasks} + ${r.fix_rounds}`,
          hours(r.estimate_min),
          hours(r.measured_min),
          r.usd == null ? '-' : usd(r.usd),
          success(r),
        ]),
      ),
    ),
    p.accuracy?.length
      ? scrollBox(
          metricsTableOf(
            ['Size', 'Plans', 'Estimate', 'Actual on average', 'Time against estimate', 'Met, partly, not met'],
            p.accuracy.map((g) => [
              g.size ?? 'no size',
              counts(g.plans),
              g.estimate_tasks == null ? 'no estimate' : `${g.estimate_tasks} tracks`,
              `${counts(g.actual_avg, 1)}${g.ratio == null ? '' : ` (${counts(g.ratio, 2)} ×)`}`,
              g.time_ratio == null ? '-' : `${counts(g.time_ratio, 2)} ×`,
              g.asked ? `${g.met}, ${g.partly}, ${g.not_met} of ${g.asked}` : '-',
            ]),
          ),
        )
      : null,
    el('p', {
      class: 'graph-remark',
      text:
        `${plural(p.total, 'built plan')}, the last finished first. Actual is the tasks plus their fix rounds; 1.00 × is as ` +
        'estimated. A plan with a decision section asks once whether its success measure was met.',
    }),
    adviceLine('Far over the estimate for one size again and again: size those plans one step up, or split them.'),
  );
}

/**
 * AUTO-3b: "How long do dialogs wait at night?": dialog minutes per night of limits.nightWindow, from the time log's
 * dialog-wait rows (lib/dialogNights.js on the server). Null when the server left the figure out.
 */
function dialogNightsGraph(dn) {
  if (!dn?.perNight) return null;
  const rows = dn.perNight.map((p) => ({ day: p.night, minutes: p.minutes, waits: p.waits, alerted: p.alerted }));
  const nights = rows.length;
  const figure = graph(
      'Dialog waits at night',
      dn.waits
        ? barGraph({
            rows,
            series: [{ key: 'minutes', css: 's-night' }],
            format: (v) => counts(v, v % 1 ? 1 : 0),
            tipsFor: (r) => `Night of ${date(r.day)}: ${r.minutes} min waiting, ${plural(r.waits, 'wait')}, ${r.alerted} with an alert`,
            summary:
              `Minutes a dialog waited inside the night window ${dn.nightWindow}, per night, last ${nights} nights: ` +
              `${dn.minutes} min over ${plural(dn.waits, 'wait')}, ${dn.alerted} with an alert.`,
          })
        : emptyChart(`No dialog waited inside the night window ${dn.nightWindow} in the last ${nights} nights.`),
      [['s-night', `Dialog minutes (night ${dn.nightWindow})`]],
      {
        help: 'stat.chart.dialogNights',
        inline:
          `${counts(dn.minutes)} min over ${plural(dn.waits, 'wait')}; ${counts(dn.alerted)} got an alert` +
          (dn.capped ? `; ${counts(dn.capped)} stopped at the cap` : '') +
          (dn.skipped ? `; ${plural(dn.skipped, 'broken row')} skipped` : '') +
          '.',
      },
  );
  figure.dataset.figure = 'dialog-nights';
  return figure;
}

/**
 * ST-C: permission prompts and night dialog waits. Both zero: one green line. Otherwise the card of the one that is not
 * zero, and the green line for the other. Null when the server sent neither figure.
 */
function waitsBlock(d) {
  const p = d.prompts;
  const dn = d.dialogNights;
  const days = p?.days ?? d.windowDays;
  const promptsZero = !!p && !p.prompts;
  const nightsZero = !!dn?.perNight && !dn.waits;
  const ok = (text) => el('p', { class: 'stat-ok', text });
  if (promptsZero && nightsZero)
    return ok(`No permission prompts in the main session and no dialog waits at night in the last ${days} days.`);
  if (p === undefined && !dn?.perNight) return null;
  return el(
    'div',
    { class: 'graphs stat-row' },
    promptsZero ? ok(`No permission prompts in the main session in the last ${days} days.`) : promptCard(p, d.windowDays),
    nightsZero ? ok(`No dialog waited inside the night window ${dn.nightWindow} in the last ${dn.perNight.length} nights.`) : dialogNightsGraph(dn),
  );
}

/**
 * M20: the "Check time by parallel tracks" text when no bucket has five timed runs: each bucket with runs and its count,
 * and the five a typical time needs (never "No timed check runs" while there are some).
 */
function concurrencyTooFew(buckets) {
  const some = (buckets ?? []).filter((b) => b?.n);
  if (!some.length) return 'No timed check runs in the window yet.';
  const rows = some.map((b) => `${b.tracks} track${b.tracks === '1' ? '' : 's'}: ${plural(b.n, 'run')}`).join(', ');
  return `Too few timed check runs for a typical time (it needs 5 per row): ${rows}.`;
}

/** ST-C tab Flow and speed: done and added, task cycle time, blockers beside guard decisions, prompts; Did the plans hold? */
function flowSectionOf(d) {
  const n = d.keyFigures;
  const inOut = d.inOutPerDay ?? [];
  const rows = d.donePerDay.map((r, i) => ({ ...r, in: inOut[i]?.in ?? 0 }));
  const doneTotal = rows.reduce((a, r) => a + r.sum, 0);
  const inTotal = rows.reduce((a, r) => a + r.in, 0);
  const shrink = graph(
    'Done and added per day',
    barGraph({
      rows,
      series: ['K', 'D', 'D+', 'U'].map((k) => ({ key: k, css: CLASS_CSS[k] })),
      line: { key: 'in', css: 's-in' },
      format: (v) => counts(v, v % 1 ? 1 : 0),
      tipsFor: (r) => `${date(r.day)}: ${r.sum} finished (K ${r.K}, D ${r.D}, D+ ${r['D+']}, U ${r.U}), ${r.in} added`,
      summary: `Finished per day, stacked per class, against added, last ${d.windowDays} days: ${doneTotal} finished and ${inTotal} added.`,
      empty: `Nothing finished or added in the last ${d.windowDays} days.`,
    }),
    [...['K', 'D', 'D+', 'U'].map((k) => [CLASS_CSS[k], k, null, classTip(k)]), ['s-in', 'Added', 'line']],
    {
      help: 'stat.chart.queue',
      crossed: chartCrossed('queueGrows', { added: rows.map((r) => r.in), done: rows.map((r) => r.sum) }),
    },
  );
  const classes = d.perClass.filter((k) => k.count > 0);
  const sum = (k) => (k.work.median ?? 0) + (k.review.median ?? 0);
  const time = graph(
    'How long does a task take?',
    classes.length
      ? horizontalGraph({
          groups: classes.map((k) => ({
            rows: [
              {
                label: `${k.class} median`,
                labelTip: classTip(k.class),
                strong: true,
                parts: [
                  { val: k.work.median ?? 0, css: 's-work' },
                  { val: k.review.median ?? 0, css: 's-review' },
                ],
                text: statDuration(sum(k)),
                tips: `${k.class}, median of ${k.count}: work ${statDuration(k.work.median)} + review and merge ${statDuration(k.review.median)}`,
              },
            ],
            strokes:
              k.estimateAverage != null
                ? [{ val: k.estimateAverage, css: 'line-estimate', tips: `${k.class}: estimated average ${statDuration(k.estimateAverage)}` }]
                : [],
          })),
          max: Math.max(1, ...classes.flatMap((k) => [sum(k), k.estimateAverage ?? 0])),
          format: (v) => statDuration(v),
          summary:
            'Median time from start to done per class: ' +
            classes.map((k) => `${k.class} ${statDuration(sum(k))}`).join(', ') +
            '. The line is the estimated average.',
          empty: 'No finished tasks with all the times yet.',
        })
      : emptyChart('No finished tasks with all the times yet.'),
    [['s-work', 'Work'], ['s-review', 'Review and merge'], ['line-estimate', 'Estimated average', true]],
    {
      help: 'stat.chart.taskTime',
      // ST-C: plain words, "Median 17 min · 8 % under estimate".
      inline:
        [
          n.cycleCount ? `Median ${statDuration(n.cycleMedian)} over ${plural(n.cycleCount, 'task')}` : null,
          estimateWords(n.accuracy),
          d.excluded?.quiet?.minutes ? statDuration(d.excluded.quiet.minutes) + ' of quiet time (nothing logged, nothing running) taken out' : null,
          d.excluded?.class ? `${plural(d.excluded.class, 'task')} without all times left out` : null,
        ]
          .filter(Boolean)
          .join(' · ') || null,
    },
  );
  const plans = plansFollowUp(d.sections?.plans);
  return statSection(
    'flow',
    'Flow and speed',
    el('div', { class: 'graphs stat-row' }, shrink, time),
    el('div', { class: 'graphs stat-row' }, blockerTable(d.blockers, d.windowDays), guardTable(d.guards, d.windowDays, guardPage, (p) => (guardPage = p))),
    d.sections?.filesAdded ? filesAddedCard(d.sections.filesAdded, d.windowDays) : null,
    waitsBlock(d),
    plans ? deepFold('plans', 'Did the plans hold?', plans) : null,
  );
}

/**
 * STATS-QA-UI-2 group 2, "Is review catching real faults?": the stage chart, what only review caught, what slipped past
 * and the deferred findings fixed, then the reviewer chart, each with its exact numbers in a closed fold. Without enough
 * linked fix rounds (fixesLinked) one status line stands in for the reviewer chart. The intake triage is no reviewer, so
 * it is left out. Null when there is none of it.
 */
function reviewersCard(q, f) {
  const sources = q?.findings?.sources ?? [];
  const numbers = q?.catches?.numbers;
  const stages = numbers?.stages ?? [];
  const reviewers = (f?.reviewers?.rows ?? []).filter((x) => x.runs > 0 && x.type !== 'triage').sort((a, b) => b.runs - a.runs);
  if (!sources.length && !stages.length && !reviewers.length) return null;
  const link = fixesLinked(q, f);
  const only = stages.length ? numbers.onlyReview : null;
  const slip = stages.length ? numbers.slipped : null;
  const figures = [
    only
      ? tile('Only review caught', counts(only.rows), only.classes.map((c) => `${c.class} ${counts(c.H + c.M)}`).join(', '), 'High and medium findings no earlier check was red for, by class: what a check could learn to catch.')
      : null,
    slip
      ? tile(
          'Slipped past green checks',
          counts(slip.rows),
          [...slip.items.map((x) => `${x.id} ${stageName(x.stage).label} (${x.task})`), slip.low ? `${counts(slip.low)} low, not counted` : null].filter(Boolean).join(', '),
          'High and medium findings from CI, QA or after merge, on tasks whose own checks were green.',
        )
      : null,
    q?.findings?.deferred
      ? tile('Deferred findings fixed', `${counts(q.findings.deferredFixed)} of ${counts(q.findings.deferred)}`, null, 'Findings put off to a later task, and how many of them are fixed.')
      : null,
  ].filter(Boolean);
  return el(
    'section',
    { class: 'stat-card', 'aria-labelledby': 'findings-stat-title' },
    cardTitle('findings-stat-title', 'Is review catching real faults?', 'stat.qa.review'),
    stages.length ? stageChart(stages) : null,
    figures.length ? el('div', { class: 'keyFigures card-figures' }, figures) : null,
    stages.length
      ? deepFold('qa-stages', 'Stage numbers', scrollBox(metricsTableOf(['Stage', 'High and medium', 'Low'], stages.map((x) => [stageName(x.stage).label, counts(x.hm), counts(x.low)]))))
      : null,
    reviewers.length && link.ok ? reviewerChart(reviewers) : null,
    reviewers.length && !link.ok
      ? el('p', {
          class: 'graph-remark',
          text: link.of
            ? `Only ${counts(link.n)} of ${plural(link.of, 'fix round')} linked to a reviewer, so 0 tracked fixes says nothing about a reviewer yet.`
            : 'No fix round to link to a reviewer yet, so 0 tracked fixes says nothing about a reviewer.',
        })
      : null,
    reviewers.length ? deepFold('qa-reviewers', 'Reviewer numbers', reviewerNumbers(reviewers, link.ok)) : null,
    sources.length
      ? deepFold(
          'qa-sources',
          'Findings by source and level',
          scrollBox(metricsTableOf(['Caught by', 'High', 'Medium', 'Low'], sources.map((x) => [x.source, counts(x.H), counts(x.M), counts(x.L)]))),
        )
      : null,
  );
}

/**
 * STATS-QA-UI-2 group 5, "Are the checks worth their time?": per check command the runs, the red and flaky ones, the
 * typical and the slow time (too few under five runs), the time per catch and a verdict. Silent is the server's list
 * (never red or flaky over gateHealth's MIN_RUNS, 50); without enough linked fix rounds it reads "verify red-case test".
 * Then the checks run twice and the flaky files. The load is on Machine and health. Null without a run in the window.
 */
function gateHealthCard(q, f) {
  const g = q?.gates;
  if (!g?.runs) return null;
  const time = (c, x) => (c.runs < 5 ? 'too few' : x == null ? '-' : `${x} s`);
  const n = q.catches?.numbers?.gates;
  const perCatch = new Map((n?.commands ?? []).map((c) => [c.command, c.secondsPerCatch]));
  const silent = fixesLinked(q, f).ok ? 'silent' : 'verify red-case test';
  const verdict = (c) => (c.flaky > 0 ? 'flaky' : n?.silent?.includes(c.command) ? { text: silent, tipId: 'stat.qa.verdict' } : '');
  const twice = f?.gatesTwice;
  const flaky = (g.flakyFiles?.top ?? []).slice(0, 5);
  return el(
    'section',
    { class: 'stat-card', 'aria-labelledby': 'gates-stat-title' },
    cardTitle('gates-stat-title', 'Are the checks worth their time?', 'stat.qa.checks'),
    scrollBox(
      metricsTableOf(
        ['Command', 'Runs', 'Red', 'Flaky', 'Typical', 'Slow', { text: 'Per catch', tipId: 'stat.qa.perCatch' }, { text: 'Verdict', tipId: 'stat.qa.verdict' }],
        g.commands
          .filter((c) => c.runs > 0)
          .map((c) => [
            c.command,
            counts(c.runs),
            counts(c.red),
            counts(c.flaky),
            time(c, c.p50),
            time(c, c.p95),
            perCatch.get(c.command) == null ? '-' : statDuration(perCatch.get(c.command) / 60),
            verdict(c),
          ]),
      ),
    ),
    // CI-1: the skip rule's hits against the gates that ran again after a merge (the sentence comes from the server).
    twice?.merges
      ? termLine('Checks run twice', tips(twice.text), `${counts(twice.ran_again)} of ${plural(twice.merges, 'merge')}`)
      : twice?.base_gate_off
        ? termLine('Checks run twice', tips(twice.text), 'the base gate is off')
        : null,
    flaky.length ? termLine('Flaky files', { 'data-tip-id': 'stat.health.flakyFiles' }, flaky.map((x) => `${x.file} (${counts(x.count)})`).join(', ')) : null,
  );
}

/** The Brief effectiveness fold (lib/statisticsSections.js briefSetSection): fix rounds per task by brief set; hidden while empty. */
function briefFold(b) {
  if (!b?.groups?.length) return null;
  return deepFold(
    'briefs',
    'Brief effectiveness',
    scrollBox(
      metricsTableOf(
        ['Brief set', 'Tasks', { text: 'Fix rounds per task', tipId: 'stat.qa.briefs' }],
        b.groups.map((g) => [String(g.set), counts(g.tasks), counts(g.per_task, 2)]),
      ),
    ),
  );
}

/** STATS-QA-UI-1: one part of the Quality tab; a part that cannot be drawn says so in its own card, the others still draw. */
function qualityPart(title, build) {
  try {
    return build();
  } catch (e) {
    console.error(`Statistics, "${title}":`, e);
    return el(
      'section',
      { class: 'stat-card' },
      el('h4', { class: 'stat-card-title', text: title }),
      el('p', { class: 'empty', role: 'alert', text: 'Could not draw this part; reload the board.' }),
    );
  }
}

/**
 * Tab Quality and autonomy, a question per card (STATS-QA-UI-1 and -2): does the work land right beside is review
 * catching faults, how much runs without you beside where it stops on you, then the checks and the Brief effectiveness fold.
 */
function qualitySectionOf(d) {
  const q = d.sections?.quality;
  const a = d.sections?.autonomy;
  const part = (on, title, build) => (on ? qualityPart(title, build) : null);
  const rows = [
    [
      part(d.flow, 'Does the work land right?', () => deliveryCard(d.flow, q?.ci)),
      part(q || d.flow, 'Is review catching real faults?', () => reviewersCard(q, d.flow)),
    ],
    [
      part(d.flow || a?.steps, 'How much runs without you?', () => autonomyCard(d.flow, a?.steps)),
      part(a?.agreement, 'Where does it stop on you?', () => stopsCard(a.agreement, d.windowDays)),
    ],
    [part(q, 'Are the checks worth their time?', () => gateHealthCard(q, d.flow))],
  ]
    .map((row) => row.filter(Boolean))
    .filter((row) => row.length);
  return statSection(
    'quality',
    'Quality and autonomy',
    ...(rows.length
      ? rows.map((row) => el('div', { class: 'graphs stat-row' }, row))
      : [el('p', { class: 'empty', text: 'No flow figures, findings or gate runs yet.' })]),
    part(d.sections?.briefs, 'Brief effectiveness', () => briefFold(d.sections.briefs)),
  );
}

/** ST-C tab Machine and health: starts held back, the wait for a check slot, check time by tracks; two deep-dive folds. */
function machineSectionOf(d) {
  const m = d.sections?.machine;
  const list = [];
  if (m) {
    const limited = m.load.reduce((a, r) => a + r.limited + r.stopped, 0);
    const minFree = m.load.map((r) => r.min_free).filter((x) => x != null);
    list.push(
      el(
        'div',
        { class: 'graphs stat-row' },
        graph(
          'Starts held back by memory',
          barGraph({
            rows: m.load,
            series: [
              { key: 'limited', css: 's-limited' },
              { key: 'stopped', css: 's-stopped' },
            ],
            format: (v) => counts(v, v % 1 ? 1 : 0),
            tipsFor: (r) =>
              `${date(r.day)}: ${r.rows} fill/start, ${r.limited} limited, ${r.stopped} stopped` +
              (r.min_free != null ? `, lowest free memory ${r.min_free} %` : ''),
            summary: `Fills and starts the load guard limited or stopped per day, last ${d.windowDays} days: ${limited} in total.`,
            empty: `No start was held back in the last ${d.windowDays} days.`,
          }),
          [['s-limited', 'Limited'], ['s-stopped', 'Stopped (machine full)']],
          {
            help: 'stat.chart.machine',
            inline:
              (minFree.length ? `Lowest free memory ${Math.min(...minFree)} %` : 'No free memory reading yet') +
              (m.lowestGateFree != null ? `, during a check ${m.lowestGateFree} %.` : '.'),
          },
        ),
        graph(
          'Wait for a check slot',
          lineGraph({
            rows: m.gateWait.map((r) => ({ day: r.day, p50: r.p50 ?? 0, p95: r.p95 ?? 0, n: r.n })),
            series: [
              { key: 'p50', css: 's-p50' },
              { key: 'p95', css: 's-p95' },
            ],
            format: (v) => `${counts(v)} s`,
            tipsFor: (r) => `${date(r.day)}: ${plural(r.n, 'check run')}, typical wait ${r.p50} s, slow ${r.p95} s`,
            summary: `Wait for a check slot per day: typical ${m.waitAll.p50 ?? 0} s and slow ${m.waitAll.p95 ?? 0} s over ${plural(m.waitAll.n, 'run')}.`,
            empty: `No check waited for a slot in the last ${d.windowDays} days.`,
          }),
          [['s-p50', 'Typical', 'line'], ['s-p95', 'Slow (1 in 20)', 'line']],
          {
            help: 'stat.chart.gateWait',
            inline: `Over ${plural(m.waitAll.n, 'run')}: slow wait ${m.waitAll.p95 ?? 0} s, a typical check ${m.gateAll.p50 ?? 0} s.`,
            crossed: chartCrossed('gateWait', { waitP95: m.waitAll.p95, gateP50: m.gateAll.p50 }),
          },
        ),
        graph(
          'Check time by parallel tracks',
          m.byConcurrency.some((b) => b.n)
            ? horizontalGraph({
                groups: [
                  {
                    // ST-C: under five runs a typical time says too few, not a number.
                    rows: m.byConcurrency.map((b) => ({
                      label: `${b.tracks} track${b.tracks === '1' ? '' : 's'}`,
                      parts: [{ val: b.n >= 5 ? b.p50 ?? 0 : 0, css: 's-gate' }],
                      text: !b.n ? 'no runs' : b.n < 5 ? 'too few' : `${b.p50} s`,
                      tips: `${b.tracks} running: typical check time ${b.p50 ?? '-'} s over ${plural(b.n, 'run')}`,
                    })),
                  },
                ],
                max: Math.max(1, ...m.byConcurrency.map((b) => (b.n >= 5 ? b.p50 ?? 0 : 0))),
                format: (v) => `${counts(v)} s`,
                summary:
                  'Typical check time by tracks running at the same time: ' +
                  m.byConcurrency.map((b) => `${b.tracks}: ${!b.n ? 'no runs' : b.n < 5 ? 'too few runs' : `${b.p50} s`}`).join(', ') +
                  '.',
                // M20: every bucket under five runs draws no bar; say so with the run counts, not "no runs".
                empty: concurrencyTooFew(m.byConcurrency),
              })
            : emptyChart('No timed check runs in the window yet.'),
          [['s-gate', 'Typical check time']],
          { help: 'stat.chart.concurrency' },
        ),
      ),
      // ST-INSIGHT-HEALTH: a slower check or a busy machine, per command.
      ...gateLoadPart(m.gateLoad),
      el('p', {
        class: 'graph-remark',
        text: d.sections.settings?.machineSampleMin
          ? `Machine samples every ${d.sections.settings.machineSampleMin} min while the board runs.`
          : 'Readings come from fill, start and check runs.',
      }),
    );
  } else list.push(el('p', { class: 'empty', text: 'No machine readings in the window yet.' }));
  const errors = toolErrorsBody(d.metrics);
  // ST-INSIGHT-HEALTH: the per-turn token table in the same fold.
  const turns = turnCheckBody(m?.turnCheck);
  if (errors || turns) list.push(deepFold('errors', 'Tool errors, API errors and the per-turn watchdog', [...(errors ?? []), ...(turns ?? [])]));
  const weeks = Object.entries(d.stuckWeeks ?? {})
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .slice(0, 8);
  if (weeks.length)
    list.push(
      deepFold(
        'stuck',
        'Stuck sweep fixes per week, last 8 weeks',
        metricsTableOf(['Week', 'Fixes'], weeks.map(([w, c]) => [w, Object.entries(c).map(([s, n]) => `${s} ${n}`).join(', ')])),
      ),
    );
  return statSection('machine', 'Machine and health', ...list);
}

/**
 * The Efficiency block (EFF-0b, lib/statisticsSections.js efficiencyBlock: the same items and texts as the Efficiency
 * lines of `ravenseat cost`). One table row per figure, the unlinked share as its own row; each figure's name has a "?"
 * button (aria-expanded, aria-controls) that opens a one-line help under the row: how it is computed and whether it is
 * an estimate. The states: loading (no data yet), error (the block or all sections failed), empty (nothing accepted or
 * measured in the window). Only existing classes, so light and dark mode follow the board's tokens.
 */
function efficiencySectionOf(d, error = null) {
  const body = (text) => el('p', { class: 'empty', role: 'status', text });
  // ST-C: a closed deep-dive fold at the bottom of Cost and tokens, its window as a chip in the summary.
  const fold = (days, ...content) => deepFold('efficiency', ['Cost detail ', days ? windowChip(days) : null], ...content);
  if (!d)
    return fold(null, error ? body(`Could not build the cost detail: ${error}`) : body('Fetching the cost detail …'));
  const e = d.sections?.efficiency;
  if (!d.sections || !e || e.error)
    return fold(null, body(`Could not build the cost detail${e?.error ? `: ${e.error}` : ' (see the board server log)'}.`));
  if (e.empty) return fold(e.days, body(`No task accepted and no cost measured in the last ${e.days} days yet.`));
  const rows = [];
  // ST-C: only lead time, overhead and the unlinked cost; every other item is a tile or a card already (COST_DETAIL).
  for (const x of e.items.filter((i) => COST_DETAIL.includes(i.key))) {
    const helpId = `eff-help-${x.key}`;
    const help = el(
      'tr',
      { id: helpId, class: 'eff-help', hidden: true },
      el('td', { colspan: '3', class: 'graph-remark', text: x.help }),
    );
    const toggle = el('button', {
      type: 'button',
      class: 'link-button eff-help-toggle',
      text: '?',
      'aria-expanded': 'false',
      'aria-controls': helpId,
      'aria-label': `How ${x.label} is computed`,
      title: x.help,
      onclick: () => {
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(open));
        help.hidden = !open;
      },
    });
    rows.push(
      el(
        'tr',
        { class: x.key === 'unlinked' ? 'eff-row eff-unlinked' : 'eff-row', 'data-key': x.key },
        el('th', { scope: 'row' }, x.label + (x.estimate ? ' (estimate)' : ''), ' ', toggle),
        el('td', { text: plainWords(x.text) }),
        el('td', { text: plainWords([x.tokens, x.detail].filter(Boolean).join(' · ')) || '-' }),
      ),
      help,
    );
  }
  return fold(
    e.days,
    el(
      'section',
      { class: 'stat-card', 'aria-labelledby': 'efficiency-stat-title' },
      el(
        'h4',
        { id: 'efficiency-stat-title', class: 'stat-card-title' },
        `Last ${e.days} days, the same as ravenseat cost `,
        toggletip('stat.efficiency.window', { label: 'Cost detail' }),
      ),
      scrollBox(
        el(
          'table',
          { class: 'blocker-table metrics-table eff-table' },
          el(
            'thead',
            null,
            el('tr', null, ['Figure', 'Value', 'Tokens and basis'].map((h) => el('th', { scope: 'col', text: h }))),
          ),
          el('tbody', null, rows),
        ),
      ),
      adviceLine('Unlinked cost above 25 %: give every track a task id; no session rows: turn the status line on (ravenseat setup --settings).'),
    ),
  );
}

/** ST-C: the four tab panels under the tiles, in tab order (the Cost detail fold sits at the bottom of Cost and tokens). */
function lowerSections(d) {
  return [costSectionOf(d), flowSectionOf(d), qualitySectionOf(d), machineSectionOf(d)].filter(Boolean);
}
/** The Set of section ids (tabs) drawn: the targets the Needs attention links may open. */
function sectionTargets(lower) {
  const out = new Set();
  for (const p of lower) {
    const tab = statSectionTab(p);
    if (tab) out.add(tab);
    // ST-INSIGHT-HEALTH: the deep-dive folds drawn inside a panel are targets too (an item may open one, as 'errors').
    const folds = typeof p?.querySelectorAll === 'function' ? p.querySelectorAll('details.stat-deep') : [];
    for (const f of folds) {
      const id = statSectionTab(f);
      if (id) out.add(id);
    }
  }
  return out;
}
/**
 * ST-B: the line under the header while the figures on the page are not the latest. A failed fetch says so even with
 * older figures on the page (role alert); after a window pick, until the new window's answer arrives (the pick drops
 * the version, the answer sets it), it says the page is updating (role status). Null when the figures are current.
 */
function statState(d) {
  if (!d) return null;
  const shown = Number(d.windowDays) || 14;
  if (t.stat.error)
    return el('p', {
      class: 'stat-state stat-state-error',
      role: 'alert',
      text: `Could not update the statistics: ${t.stat.error}. The figures below are from the last answer (${shown} days).`,
    });
  // STATS-THINKING-BOX-1: waiting for the picked window is the bar under the window buttons (statLoading), not a line.
  return null;
}

// ---- STATS-INSTANT-1: the frame first, each part as it arrives ---------------------------------------------------
/** The tab panel builders, by tab (each reads only its own part: data/statistics.mjs statPart). */
const STAT_SECTION_OF = Object.freeze({ cost: costSectionOf, flow: flowSectionOf, quality: qualitySectionOf, machine: machineSectionOf });
/** A placeholder block (the Checks view's skeleton classes: the board's tokens, still for reduced motion). */
function statSkeleton(rows = 4) {
  const row = (wide) => el('span', { class: `checks-skeleton-row${wide ? ' checks-skeleton-mid' : ''}` });
  return el(
    'div',
    { class: 'checks-skeleton', 'aria-hidden': 'true' },
    el('span', { class: 'checks-skeleton-bar checks-skeleton-heading' }),
    el('div', { class: 'checks-skeleton-table' }, ...Array.from({ length: rows }, (_, i) => row(i % 2 === 1))),
  );
}
/** The five tiles' frame while the summary is on its way: their names, "…" for the value. */
function topRowSkeleton() {
  const names = ['Cost per merged task', 'Done vs added per day', 'Right first time', 'Open questions', 'Quota'];
  return el('section', { class: 'keyFigures', 'aria-label': 'Key figures', 'aria-busy': 'true' }, names.map((n) => tile(n, '…', 'fetching')));
}
/** A tab's panel while its part is on its way: the same panel (id, role, label), busy, with a status line and placeholders. */
function sectionSkeleton(tab) {
  const label = STAT_TABS.find((x) => x.key === tab)?.label ?? tab;
  const panel = bareSection(tab, label, el('p', { class: 'empty', role: 'status', text: `Fetching ${label} …` }), statSkeleton());
  panel.setAttribute('aria-busy', 'true');
  return panel;
}
/** The data of one part for the shown window's page: the part the server sent, else null (its skeleton is drawn). */
function statPartData(name) {
  const p = t.stat.parts?.[name];
  if (p?.data) return p.data;
  // The whole answer (an older server, or a test that sets t.stat.data alone) holds every part.
  return name === 'summary' || !t.stat.parts ? (t.stat.data ?? null) : null;
}
/** BOARD-LAZY-LOAD-2: why the part `name` could not be fetched for the chosen window (board/top.js statPartLanded), or null. */
function statPartError(name) {
  const e = t.stat.partErrors?.[name];
  return e && e.days === statDays() ? e.error : null;
}
/** The four tab panels: each from its own part, its error, or its skeleton while the part is on its way. */
function partSections() {
  return STAT_TABS.map((x) => {
    const d = statPartData(x.key);
    const error = statPartError(x.key);
    if (error) {
      const older = d ? ' The figures below are from the last answer.' : '';
      const line = el('p', { class: 'stat-state stat-state-error', role: 'alert', text: `Could not fetch ${x.label}: ${error}.${older}` });
      if (!d) return bareSection(x.key, x.label, line);
      const panel = STAT_SECTION_OF[x.key](d);
      panel.prepend(line);
      return panel;
    }
    // STATS-THINKING-BOX-1: no bar per tab; the one loading bar sits under the window buttons (statLoading).
    return d ? STAT_SECTION_OF[x.key](d) : sectionSkeleton(x.key);
  });
}
/**
 * A failed server refresh: its reason and the time of the figures shown (role alert). A refresh on its way over figures
 * already shown says nothing.
 */
function statUpdating() {
  const parts = Object.values(t.stat.parts ?? {});
  if (t.stat.error) return null;
  // The server's refresh failed: its reason and the time of the figures shown (not "Updating …" forever).
  const stale = parts.find((p) => p?.stale?.error)?.stale;
  if (stale) {
    const when = new Date(stale.since);
    const at = Number.isNaN(when.getTime()) ? 'the last answer' : when.toLocaleString();
    return el('p', { class: 'stat-state stat-state-error', role: 'alert', text: `Could not refresh: ${stale.error}; showing data from ${at}.` });
  }
  return null;
}

/** The line that says the figures are without the archived tasks (data/statistics.mjs archiveUnread), or null. */
function statArchiveLine(d) {
  return d.archiveUnread ? el('p', { class: 'graph-remark', text: 'The archive could not be read, so old tasks are missing from these figures.' }) : null;
}

function drawStatistics() {
  const d = statPartData('summary');
  GW = graphWidth();
  // B30: a one-line header with the "?", drawn while the figures load too. ST-B: with the window choice and price note.
  main.append(statHead());
  // STATS-THINKING-BOX-1: the one loading bar, right under the window buttons (null once the chosen window is in).
  // STATS-PRINT-1: the same bar while the print report is made.
  const loading = statLoading() ?? (typeof statPrintLoading === 'function' ? statPrintLoading() : null);
  if (loading) main.append(loading);
  refocusWindow(main);
  const anyPart = d || STAT_TABS.some((x) => statPartData(x.key));
  if (!anyPart && t.stat.error) {
    main.append(el('p', { class: 'empty', role: 'alert', text: `Could not build the statistics: ${t.stat.error}` }));
    return;
  }
  // STATS-INSTANT-1: the frame at once (tiles, tabs and a skeleton per panel), each part filled in as it arrives.
  // ST-B: the sections first, so the strip links only to the ones on the page.
  const lower = partSections();
  const targets = sectionTargets(lower);
  main.append(
    // ST-B: append() turns null into "null", so the state line, the strip (null when nothing fires) and the Focus
    // line are filtered.
    ...(d
      ? [statState(d) ?? statUpdating(), attentionStrip(d, targets), topRow(d), statFocusLine(d), statArchiveLine(d)]
      : t.stat.error
        ? [el('p', { class: 'stat-state stat-state-error', role: 'alert', text: `Could not fetch the key figures: ${t.stat.error}.` })]
        : [statUpdating() ?? (loading ? null : el('p', { class: 'empty', role: 'status', text: 'Fetching the statistics …' })), topRowSkeleton()]
    ).filter(Boolean),
    // PLUGIN-PANELS-1: the panels of the user's plugins that are placed here (board/pluginPanels.js; hidden without any).
    ...(typeof pluginPanelsBlock === 'function' ? [pluginPanelsBlock('statistics')] : []),
    // ST-C: the four sub-tabs under the tiles, then their panels (one shown).
    statTabList(),
    ...lower,
    // append() turns null into the text "null", so the remark is only added when it exists.
    ...(d?.timeLogError
      ? [el('p', { class: 'graph-remark', text: `Could not find the time log (${d.timeLogError}); cost and context missing.` })]
      : []),
  );
  // Now that the cards are on the page: each chart at its own card's width.
  fitCharts(main);
  refocusTab(main);
}
