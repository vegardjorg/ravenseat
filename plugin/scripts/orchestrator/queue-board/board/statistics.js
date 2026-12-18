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
/** ST-B: the one duration form of the Statistics tab: under 60 min "38 min", under 48 h "1.6 h", else "2.1 d". */
function statDuration(min) {
  if (min == null || !Number.isFinite(Number(min))) return 'no data';
  const m = Number(min);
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
    if (t.view !== 'statistics' || !t.stat?.data) return;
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
 */
function barGraphAt({ rows, series, tipsFor, format, stroke, summary, line, empty }) {
  // No value above zero (a quota line alone is no data): the empty line, not three gridlines and 0/1/2 ticks.
  if (!rows.some((r) => series.some((se) => (r[se.key] ?? 0) > 0) || (line && (r[line.key] ?? 0) > 0))) return emptyChart(empty);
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
 * last, so a text lies on top of the lines, and they move past a line that would cross them.
 */
function horizontalGraphAt({ groups, max, axisEnd, strokes = [], summary, format, empty }) {
  if (!groups.some((g) => g.rows.some((r) => r.parts.some((d) => d.val > 0)))) return emptyChart(empty);
  const B = GW;
  const V = GW < 450 ? 72 : 96;
  const HO = GW < 450 ? 64 : 84;
  const TO = 6;
  const BU = 22;
  const ROW = 14;
  const BETWEEN = 4;
  const GROUP = 14;
  const height = (g) => g.rows.length * (ROW + BETWEEN) - BETWEEN;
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
    const y0 = y;
    const lineXs = [...globalXs, ...(g.strokes ?? []).map((st) => x(st.val))];
    for (const r of g.rows) {
      svg.append(
        s('text', {
          x: V - 8,
          y: y + ROW - 3,
          'text-anchor': 'end',
          class: r.strong ? 'label-strong' : null,
          text: r.label,
        }),
      );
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
 * buttons). Self-contained on purpose: lib/__tests__/queueBoardStatsS1.test.ts runs this function alone.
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
      ? `The slow wait (p95 ${x.waitP95} s) is longer than a gate (p50 ${x.gateP50} s).`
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
          explanation.map(([css, text, stroke]) =>
            el(
              'li',
              null,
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
    { class: tone ? `tile tile-${tone}` : 'tile' },
    el('p', { class: 'tile-name', text: name }),
    // A value in words ("too few answers yet", "no reading") has no digit: the smaller text style, so it does not wrap
    // over two big lines next to the numbers.
    el('p', { class: /\d/.test(String(val)) ? 'tile-value' : 'tile-value tile-value-text', text: val }),
    under ? el('p', { class: 'tile-under', text: under }) : null,
    detail ? el('p', { class: 'tile-under tile-detail', text: detail }) : null,
  );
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
      c.share_pct != null ? `orchestrator ${pctText(c.share_pct)}` : null,
    ]
      .filter(Boolean)
      .join(' · ') || `${usd(c.total_usd)} / ${counts(c.merged)} merged`;
  const trend =
    c.previous != null
      ? `${c.usd > c.previous ? '↑' : c.usd < c.previous ? '↓' : '→'} ${usd(c.previous)} the ${w} days before`
      : null;
  return tile(name, usd(c.usd), `all in · ${under}`, trend);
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
    box.append(el('button', { type: 'button', class: 'link-button tile-link', text: 'Open Decisions', onclick: () => openDecisions() }));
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

/** "Blockers last 7 days": a plain table (code, count, time) from queueLogic.blockerSummary, top first. */
function blockerTable(rows) {
  const list = Array.isArray(rows) ? rows : [];
  return el(
    'section',
    { class: 'blocker-stat', 'aria-labelledby': 'blocker-stat-title' },
    el('h4', { id: 'blocker-stat-title', class: 'stat-card-title', text: 'Blockers last 7 days' }),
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
                el('td', { text: statDuration(Math.round(r.ms / 60_000)) }),
              ),
            ),
          ),
        )
      : el('p', { class: 'empty', text: 'No blockers recorded in the last 7 days (ravenseat block <id> <code>).' }),
  );
}

/**
 * "Guard decisions last 7 days": deny and ask per track from lib/guardLog.js counts (the doctor's decisions row), the
 * rules seen, and the override events in the same window. Never the command or the path: the log holds neither.
 */
function guardTable(g) {
  const list = Array.isArray(g?.byTrack) ? g.byTrack : [];
  const over = Array.isArray(g?.overrides) ? g.overrides : [];
  return el(
    'section',
    { class: 'blocker-stat guard-stat', 'aria-labelledby': 'guard-stat-title' },
    el('h4', { id: 'guard-stat-title', class: 'stat-card-title', text: 'Guard decisions last 7 days' }),
    list.length
      ? metricsTableOf(
          ['Track', 'Denied', 'Asked', 'Rules'],
          list.map((x) => [x.track, counts(x.deny), counts(x.ask), (x.rules ?? []).join(', ') || '-']),
        )
      : el('p', { class: 'empty', text: 'No guard decisions logged in the last 7 days (guardLog.enabled).' }),
    ...(over.length
      ? [el('p', { class: 'graph-remark', text: `Overrides: ${over.map((x) => `${x.event} ${x.count}`).join(', ')}` })]
      : []),
  );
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

/** A plain table (the blocker table's style): the header cells and the rows (first cell is the row header). */
function metricsTableOf(head, rows) {
  return el(
    'table',
    { class: 'blocker-table metrics-table' },
    el('thead', null, el('tr', null, head.map((h) => el('th', { scope: 'col', text: h })))),
    el(
      'tbody',
      null,
      rows.map(([first, ...rest]) =>
        el('tr', null, el('th', { scope: 'row', text: first }), rest.map((v) => el('td', { text: v }))),
      ),
    ),
  );
}

/**
 * The flow figures from lib/eventStatistics.js flowStatistics (the same as the Flow lines in ravenseat cost), split in
 * two tables (S5): `quality` (first pass, fix rounds, merge conflicts, base red, triage, right first time, post-merge
 * defects, inflow, with the reviewer hit rate table and the hints) and `autonomy` (owner interventions, verified tasks
 * per intervention, the longest stretch, corrected without the owner, pushes).
 */
function flowTable(f, part = 'quality') {
  const v = (x, unit = '') => (x == null ? '-' : `${counts(x, Number.isInteger(x) ? 0 : 1)}${unit}`);
  const triage = Object.entries(f.triage ?? {})
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  const rows = [
    ['First pass', v(f.firstPass.rate_pct, ' %'), `${f.firstPass.first_pass} of ${f.firstPass.merged} merged tasks with 0 fix rounds`],
    ['Fix rounds per task', v(f.fixRounds.per_task), `${f.fixRounds.started} fix round(s) started, ${f.fixRounds.continuations} continuation(s)`],
    ['Merge conflicts per week', v(f.mergeConflicts.per_week), `${f.mergeConflicts.count} conflict(s), ${f.mergeConflicts.files} file(s)`],
    ['Base red', v(f.baseGate.red), `of ${f.baseGate.verdicts} verdict(s), ${f.baseGate.red_tips} red tip(s)`],
    // CI-1: the skip rule's hits against the gates that ran again after a merge, and the gate queue wait (the sentence
    // comes from the server, the same as in ravenseat cost). An older server without the field leaves the row out.
    ...(f.gatesTwice
      ? [['Gates run twice', f.gatesTwice.merges ? `${f.gatesTwice.ran_again} of ${f.gatesTwice.merges}` : '-', `${f.gatesTwice.text} ${f.gatesTwice.meaning}`]]
      : []),
    ['Triage', triage || '-', 'verdicts from ravenseat triage'],
  ];
  const own = [];
  // The quality figures (lib/eventStatistics.js header); older server data without them shows the rows above only.
  const r = f.rightFirstTime;
  if (r)
    rows.push(
      ['Right first time', v(r.rate_pct, ' %'), `${r.right} of ${r.merged} merged: no fix round, QA deviation, reopen or post-merge defect`],
      ['Post-merge defects per 10 merged', v(r.defects_per_10), `${r.defects} fix task(s) or finding(s) naming a merged task`],
    );
  if (r)
    own.push(
      [
        'Owner interventions per 10 merged',
        v(r.interventions_per_10),
        `${r.interventions} owner edit(s) while the task ran` +
          (r.interventions_known < r.merged ? `, ${r.merged - r.interventions_known} task(s) unknown (changelog too short)` : ''),
      ],
    );
  const au = f.autonomy;
  if (au) {
    const c = au.corrected;
    own.push(
      [
        'Verified tasks per owner intervention',
        au.verified_per_intervention == null ? 'no interventions' : v(au.verified_per_intervention),
        `${au.verified} merged task(s) right first time or with every defect fixed`,
      ],
      ['Longest stretch without the owner', v(au.longest_stretch_h, ' h'), 'work running, no owner action'],
      [
        'Corrected without the owner',
        `${c.without_owner} of ${c.total}`,
        `fix rounds ${c.fix_rounds.without_owner}/${c.fix_rounds.total}, red done commands ` +
          `${c.done_when.without_owner}/${c.done_when.total}, base red fix tasks ${c.base_fix.without_owner}/${c.base_fix.total}`,
      ],
    );
  }
  const i = f.inflow;
  if (i) {
    const by = Object.entries(i.by ?? {})
      .filter(([, n]) => n)
      .map(([k, n]) => `${k} ${n}`)
      .join(', ');
    rows.push(['Inflow', v(i.added), `${by || 'nothing added'}; added/done last ${i.weeks.length} weeks ${i.weeks.map((w) => `${w.in}/${w.out}`).join(', ')}`]);
  }
  own.push([
    'Pushes per week',
    v(f.pushes.per_week),
    f.pushes.count
      ? `${f.pushes.count} push(es), ${v(f.pushes.tasks_per_push)} tasks per push`
      : 'no push in the window, so no tasks per push yet',
  ]);
  const auto = part === 'autonomy';
  const hints = auto ? [] : [...(f.reviewers?.hints ?? []), ...(i?.hint ? [i.hint] : [])];
  const id = auto ? 'autonomy-stat-title' : 'flow-stat-title';
  return el(
    'section',
    { class: 'blocker-stat', 'aria-labelledby': id },
    el('h4', { id, class: 'stat-card-title', text: auto ? 'How much runs without you?' : 'Is it right the first time?' }),
    scrollBox(el(
      'table',
      { class: 'blocker-table' },
      el(
        'thead',
        null,
        el(
          'tr',
          null,
          el('th', { scope: 'col', text: 'Figure' }),
          el('th', { scope: 'col', text: 'Value' }),
          el('th', { scope: 'col', text: 'Detail' }),
        ),
      ),
      el(
        'tbody',
        null,
        // ST-B: First pass and Right first time are a top tile, so their rows are left out here.
        (auto ? own : rows.filter(([name]) => !TOP_FIGURES.flow.includes(name))).map(([name, val, detail]) =>
          el('tr', null, el('th', { scope: 'row', text: name }), el('td', { text: val }), el('td', { text: detail })),
        ),
      ),
    )),
    ...(!auto && f.reviewers?.rows?.length ? [scrollBox(reviewerTable(f.reviewers))] : []),
    ...hints.map((h) => el('p', { class: 'graph-remark', text: `Hint: ${h}.` })),
  );
}

/**
 * The reviewer hit rate under the Flow table: per reviewer type the runs, the runs with findings, the fix rounds the
 * orchestrator attributed to it (ravenseat resume --from) and the dismissed ones (lib/eventStatistics.js reviewerStatistics).
 */
function reviewerTable(rv) {
  const head = ['Reviewer', 'Runs', 'With findings', 'Led to a fix', 'Dismissed'];
  return el(
    'table',
    { class: 'blocker-table' },
    el('caption', {
      text:
        `Reviewer hit rate: fix rounds attributed ${rv.attributed} of ${rv.fix_rounds}` +
        (rv.fix_rounds && !rv.attributed ? ' (ravenseat resume --from records which reviewer caused one)' : ''),
    }),
    el('thead', null, el('tr', null, head.map((h) => el('th', { scope: 'col', text: h })))),
    el(
      'tbody',
      null,
      rv.rows.map((x) =>
        el(
          'tr',
          null,
          el('th', { scope: 'row', text: x.type }),
          [x.runs, x.with_findings, x.fixes, x.dismissed].map((n) => el('td', { text: String(n) })),
        ),
      ),
    ),
  );
}

/**
 * "Agents: models, tools and errors" (queueStatistics.transcriptMetrics, the same numbers as `ravenseat cost`): cost per
 * model, the top tools with their error rate, the API errors, the active time and the killed agents. Nothing when
 * the time log has no done rows in the window.
 */
function transcriptMetricsSection(m, windowDays) {
  if (!m?.agents) return null;
  const pct = (x) => (x == null ? '' : `${counts(x, 1)} %`);
  const e = m.apiErrors ?? {};
  const facts = [
    m.time?.rowsWithActive
      ? `Active time ${statDuration(m.time.active_s / 60)} of ${statDuration(m.time.duration_s / 60)} wall time ` +
        `(${counts(m.time.idle_gaps)} idle gaps left out).`
      : null,
    e.rate_limit || e.overloaded || e.other
      ? `API errors: ${counts(e.rate_limit)} rate limit, ${counts(e.overloaded)} overloaded, ${counts(e.other)} other.`
      : null,
    m.killed ? `${counts(m.killed)} killed agents measured from their transcripts.` : null,
  ].filter(Boolean);
  return el(
    'section',
    { class: 'blocker-stat', 'aria-labelledby': 'metrics-stat-title' },
    el('h4', {
      id: 'metrics-stat-title',
      class: 'stat-card-title',
      text: `Agents last ${windowDays} days: models, tools and errors`,
    }),
    m.perModel?.length
      ? metricsTableOf(
          ['Model', 'Turns', 'Cost', 'Share'],
          m.perModel.map((x) => [
            x.known ? x.model : `${x.model} (priced as Opus 5.5)`,
            counts(x.turns),
            usd(x.usd),
            pct(x.share),
          ]),
        )
      : null,
    m.tools?.length
      ? // Only the tools that fail more than 5 % of the time (S4): the rest answer nothing one could change.
        (() => {
          const failing = m.tools.filter((x) => (x.errorRate ?? 0) > 5);
          return failing.length
            ? metricsTableOf(
                ['Tool', 'Calls', 'Errors', 'Error rate'],
                failing.map((x) => [x.name, counts(x.calls), counts(x.errors), pct(x.errorRate)]),
              )
            : el('p', { class: 'graph-remark', text: 'No tool failed more than 5 % of its calls.' });
        })()
      : null,
    ...facts.map((text) => el('p', { class: 'graph-remark', text })),
  );
}

// ---- The reworked tab (plans/stats-vurdering-2026-11-18.md S2 to S7): a top row of five numbers, then the sections
// Cost and tokens, Flow, Quality and Machine. Every chart has one question as its title and one "?" whose setting
// buttons open the gear on the setting to change (openSettings, then focusSetting on the row); its advice shows inline
// only when the chart's own threshold is crossed (chartCrossed). The tables keep their "Does this look bad?" line. ----

/**
 * UX-3: the settings Statistics links to, by the name Settings shows for them (the registry row's title, or the own
 * section's heading for helpers). Only settings the gear really shows (lib/settingsRegistry.js CORE, or an own section
 * in board/settings.js OWN_PARTS) belong here: a hidden one would open Settings on nothing. queueBoardStatsS1.test.ts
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
 * A section of the tab: a fold with a 14/600 heading (no capitals). Which are open is remembered per viewer
 * (localStorage, via the store wrapper); the default is all open, and on a phone only Cost and tokens (S7).
 */
const STAT_FOLDS = 'queue-board-stat-folds';
/** ST-B: the element id of a section's fold; the Needs attention links find their section by it (one form for both). */
const statSectionId = (id) => `stat-section-${id}`;
/** The section id (the tab) a fold was built for, from its element id; null for anything else. */
const statSectionTab = (fold) => /^stat-section-(.+)$/.exec(fold?.id ?? '')?.[1] ?? null;
function statSection(id, title, ...content) {
  let saved = null;
  try {
    saved = JSON.parse(store.getItem(STAT_FOLDS) ?? 'null');
  } catch {
    saved = null; // a broken value: the default
  }
  const open = saved && typeof saved[id] === 'boolean' ? saved[id] : GW >= 560 || id === 'cost';
  const fold = el(
    'details',
    { class: 'stat-section', id: statSectionId(id), open: open || null },
    el('summary', null, el('h3', { class: 'stat-section-title', id: `${statSectionId(id)}-title`, text: title })),
    ...content,
  );
  fold.addEventListener('toggle', () => {
    let all = {};
    try {
      all = JSON.parse(store.getItem(STAT_FOLDS) ?? '{}') ?? {};
    } catch {
      all = {};
    }
    all[id] = fold.open;
    store.setItem(STAT_FOLDS, JSON.stringify(all));
  });
  return fold;
}

/**
 * ST-B: the five tiles on top, always five and in this order: cost per merged task all in, done against added per day,
 * right first time, open questions, quota (or Focus done by without a reading). None of their figures shows again lower
 * on the page (TOP_FIGURES lists the lower rows left out).
 */
function topRow(d) {
  const out = [costAllInTile(d), doneAddedTile(d), rightFirstTile(d), openQuestionsTile(d), quotaTile(d)];
  return el('section', { class: 'keyFigures', 'aria-label': 'Key figures' }, out);
}

/**
 * ST-B: the line under the tiles, "Focus done by: ~Tue 4 Nov (likely; safe by …)", from the forecast. Null when there is
 * none, or when the quota tile already became "Focus done by" (no reading), so the figure never shows twice.
 */
function focusLine(d) {
  const fd = focusDone(d.forecast);
  if (!fd) return null;
  const top = d.sections?.top;
  if (!top?.quota && !(top?.fiveHour?.state === 'ok' && top.fiveHour.used_pct != null)) return null;
  return el('p', { class: 'stat-forecast', text: `${fd.scope} done by: ${focusDoneText(fd)}` });
}

/**
 * ST-B: the Needs attention items. Each function returns null (nothing to say) or { text, tab }: the line and the sub-tab
 * its link opens (a Statistics section id, or 'decisions' for the Decisions room). Later tasks add items at the END.
 */
const ATTENTION_ITEMS = [
  // The 7-day quota runs out before it resets at this pace (weekQuota.warn: pace over 100 % after the first hours).
  (d) => {
    const q = d.sections?.top?.quota;
    return q?.warn ? { text: `Quota pace ${pctText(q.pace_pct)}: at this rate the weekly quota runs out before it resets.`, tab: 'cost' } : null;
  },
  // More added than done in each of the last two weeks.
  (d) => (d.sections?.top?.growing ? { text: 'More tasks added than done two weeks running: the queue grows.', tab: 'flow' } : null),
  // An open owner question older than the open-question warning.
  (d) => {
    const w = d.sections?.top?.waiting;
    return w?.oldest_warn
      ? { text: `An owner question has waited ${statDuration(w.oldest_min)} (the warning is at ${statDuration(w.oldest_warn_min)}).`, tab: 'decisions' }
      : null;
  },
  // The orchestrator's share of all measured cost over orchestratorSplit's warn_pct.
  (d) => {
    const c = d.sections?.top?.costAllIn;
    return c?.warn ? { text: `The orchestrator is ${pctText(c.share_pct)} of all measured cost (the warning is at ${pctText(c.warn_pct)}).`, tab: 'cost' } : null;
  },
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
const STAT_TAB_NAMES = Object.freeze({ cost: 'Cost and tokens', flow: 'Flow', quality: 'Quality', machine: 'Machine', efficiency: 'Efficiency', decisions: 'Decisions' });
/** Opens a sub-tab: Decisions, or a Statistics section (opened, scrolled to and focused). */
function openStatTab(tab) {
  if (tab === 'decisions') {
    if (typeof openDecisions === 'function') openDecisions();
    return;
  }
  const fold = document.getElementById(statSectionId(tab));
  if (!fold) return;
  fold.open = true;
  fold.scrollIntoView?.({ block: 'start' });
  fold.querySelector('summary')?.focus();
}
/**
 * Whether an item's link has somewhere to go: Decisions needs its opener, a section needs to be drawn on the page.
 * `targets` is the Set of section ids drawn this time (null: not known, the link stays).
 */
function attentionTargetOk(tab, targets) {
  if (tab === 'decisions') return typeof openDecisions === 'function';
  return targets == null || targets.has(tab);
}
/**
 * The Needs attention strip: null (nothing drawn, 0 px) when no item fires, else one line per item. An item's link is
 * left out when its target is missing (the line stays), so no button leads nowhere.
 */
function attentionStrip(d, targets = null) {
  const items = attentionItems(d);
  if (!items.length) return null;
  return el(
    'section',
    { class: 'stat-attention', 'aria-labelledby': 'stat-attention-title' },
    el('h3', { id: 'stat-attention-title', class: 'stat-attention-title', text: 'Needs attention' }),
    el(
      'ul',
      { class: 'stat-attention-list' },
      items.map((x) =>
        el(
          'li',
          null,
          el('span', { text: x.text }),
          ...(attentionTargetOk(x.tab, targets)
            ? [' ', el('button', { type: 'button', class: 'link-button', text: `Open ${STAT_TAB_NAMES[x.tab] ?? x.tab}`, onclick: () => openStatTab(x.tab) })]
            : []),
        ),
      ),
    ),
  );
}

/** ST-B: the windows the header offers and the key the choice is kept under (this browser only). */
const STAT_WINDOWS = Object.freeze([7, 14, 28]);
const STAT_DAYS_KEY = 'queue-board-stat-days';
/** The window the page shows: the saved choice when it is 7, 14 or 28, else 14. */
function statDays() {
  let v = null;
  try {
    v = Number(store.getItem(STAT_DAYS_KEY));
  } catch {
    v = null; // error-ignored: no storage, the default
  }
  return STAT_WINDOWS.includes(v) ? v : 14;
}
/** The window button that keeps focus through the redraws a pick causes (null: none). */
let statFocusDays = null;
/**
 * Picks a window: saved and fetched again. The old figures stay on the page until the new ones arrive (no flash of
 * "Fetching"); the version is dropped so the answer is never "unchanged". The pressed button keeps the focus.
 */
function setStatDays(n) {
  if (!STAT_WINDOWS.includes(n) || n === statDays()) return;
  store.setItem(STAT_DAYS_KEY, String(n));
  t.stat.version = null;
  statFocusDays = n;
  if (typeof draw === 'function') draw();
  if (typeof getStatistics === 'function') getStatistics();
}
/**
 * After a redraw: the focus back on the window button just pressed, when the redraw dropped it (on the body). Kept for
 * the redraw when the new figures arrive (a version again), then let go.
 */
function refocusWindow(root) {
  if (statFocusDays == null) return;
  const a = document.activeElement;
  if (!a || a === document.body) root?.querySelector?.(`.stat-window [data-days="${statFocusDays}"]`)?.focus?.();
  if (t.stat.data && t.stat.version) statFocusDays = null;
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
      }),
    ),
  );
}
/** The header: Statistics with its "?", the window choice and the short price note with its own "?". */
function statHead() {
  return el(
    'div',
    { class: 'stat-head' },
    el('h2', { class: 'decide-heading', text: 'Statistics' }),
    toggletip('stat.window', { label: 'Statistics' }),
    windowPicker(),
    el('span', { class: 'stat-price', text: 'API list price, not your bill' }),
    toggletip('stat.price', { label: 'API list price' }),
  );
}
/** A visible chip for a card whose window does not follow the header (Efficiency: 28 days, as ravenseat cost). */
const windowChip = (days) => el('span', { class: 'stat-chip', text: `${days}d` });
/** ST-B: the lower rows that repeat a top tile's figure; the board leaves them out (the CLI keeps them). */
const TOP_FIGURES = Object.freeze({ efficiency: ['costAllIn', 'costDirect', 'firstPass', 'rightFirstTime'], flow: ['First pass', 'Right first time'] });

/** Section A: what the days cost, where the money goes, the token mix, cache expiry, context and the top tasks. */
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
  const cards = [
    graph(
      'What do the days cost?',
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
          { key: 'orchestrator', css: 's-review' },
        ],
        format: axisMoney,
        tipsFor: (r) =>
          `${date(r.day)}: ${usd(r.usd)}, of which night ${usd(r.night)}` + (r.orchestrator ? ` and orchestrator ${usd(r.orchestrator)}` : ''),
        stroke: n.dailyBudget ? { val: n.dailyBudget, css: 'line-quota', tips: `Daily quota ${usd(n.dailyBudget)}` } : null,
        summary:
          `Cost per day in the last ${d.windowDays} days: ${usd(costTotal)} in total, orchestrator ${usd(orchTotal)} of it, ` +
          `${nightShare} % of the subagents' cost at night (${night})` +
          (n.dailyBudget ? `, daily quota ${usd(n.dailyBudget)}.` : '.') +
          (orchNote ? ` ${orchNote}` : ''),
        empty: `No cost logged in the last ${d.windowDays} days.`,
      }),
      [
        ['s-day', 'Day'],
        ['s-night', `Night (${night})`],
        // No orchestrator reading in the window: no legend entry for a series that is not there.
        ...(d.orchestratorDays?.state === 'empty' ? [] : [['s-review', 'Orchestrator']]),
        ...(n.dailyBudget ? [['line-quota', 'Daily quota', true]] : []),
      ],
      {
        help: 'stat.chart.costDays',
        // The orchestrator note (too few days, error) as visible text, not only in the chart's aria-label.
        inline: `${nightShare} % at night.` + (orchNote ? ` ${orchNote}` : ''),
        // The bars carry the orchestrator part, so "days over quota" counts the same total.
        crossed: chartCrossed('quota', { days: d.costPerDay.map((r) => r.usd + (r.orchestrator ?? 0)), quota: n.dailyBudget }),
      },
    ),
  ];
  if (c) {
    // Where does the money go: build, review and fix round per class (the tasks' measured cost.phases).
    cards.push(
      graph(
        'Where does the money go?',
        c.phases.length
          ? horizontalGraph({
              groups: c.phases.map((p) => ({
                rows: [
                  {
                    label: p.class,
                    strong: true,
                    parts: [
                      { val: p.build, css: 's-work' },
                      { val: p.review, css: 's-review' },
                      { val: p.fix, css: 's-fix' },
                    ],
                    text: usd(p.build + p.review + p.fix),
                    tips: `${p.class}, ${p.tasks} task(s): build ${usd(p.build)}, review ${usd(p.review)}, fix rounds ${usd(p.fix)}`,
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
          inline: c.fixShare != null ? `Fix rounds ${c.fixShare} %.` : null,
          crossed: chartCrossed('fixShare', { share: c.fixShare }),
        },
      ),
      graph(
        'What do we pay for in tokens?',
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
          inline: c.cacheWriteShare != null ? `Cache write ${c.cacheWriteShare} %.` : null,
          crossed: chartCrossed('cacheWrite', { share: c.cacheWriteShare }),
        },
      ),
      graph(
        'How much does waiting cost?',
        barGraph({
          rows: c.cacheExpiry,
          series: [{ key: 'count', css: 's-expiry' }],
          format: (v) => counts(v, v % 1 ? 1 : 0),
          tipsFor: (r) => `${date(r.day)}: ${r.count} cache expiries` + (r.usd ? `, about ${usd(r.usd)}` : ''),
          summary: `Cache expiries per day, last ${d.windowDays} days, subagents only: ${c.cacheExpiry.reduce((a, r) => a + r.count, 0)} in total.`,
          empty: `No cache expiries in the last ${d.windowDays} days.`,
        }),
        [['s-expiry', 'Cache expiries']],
        {
          help: 'stat.chart.cacheExpiry',
          inline: (() => {
            const u = c.cacheExpiry.reduce((a, r) => a + (r.usd ?? 0), 0);
            return u > 0 ? `About ${usd(u)} extra.` : null;
          })(),
        },
      ),
      graph(
        'Do the tracks come near the cap?',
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
            (c.context.compactions ? `, ${c.context.compactions} compacted.` : '.'),
          crossed: chartCrossed('nearCap', { near: c.context.near, total: c.context.points.length }),
        },
      ),
    );
  }
  const list = [el('div', { class: 'graphs' }, cards)];
  if (c?.expensive?.length)
    list.push(
      el(
        'section',
        { class: 'stat-card', 'aria-labelledby': 'expensive-stat-title' },
        el('h4', { id: 'expensive-stat-title', class: 'stat-card-title', text: 'The most expensive tasks' }),
        scrollBox(
          metricsTableOf(
            ['Task', 'Class', 'Cost', 'Fix rounds', 'Context max'],
            c.expensive.map((x) => [x.id, x.class ?? '-', usd(x.usd), counts(x.fix_rounds), x.context_max ? thousand(x.context_max) : '-']),
          ),
        ),
        n.costPerMerged?.source === 'time-log'
          ? el('p', {
              class: 'graph-remark',
              text:
                `Of the measured cost: merged ${usd(n.costPerMerged.parts.merged)}, cancelled ${usd(n.costPerMerged.parts.cancelled)}, ` +
                `still open ${usd(n.costPerMerged.parts.open)}, no task ${usd(n.costPerMerged.parts.unattributed)}.`,
            })
          : null,
      ),
    );
  if (d.metrics?.agents) list.push(transcriptMetricsSection(d.metrics, d.windowDays));
  return statSection('cost', 'Cost and tokens', ...list);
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
    { class: 'stat-card', 'aria-labelledby': 'plans-stat-title' },
    el('h4', { id: 'plans-stat-title', class: 'stat-card-title', text: 'Did the plans hold?' }),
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
        `${p.total} built plan(s), the last finished first. Actual is the tasks plus their fix rounds; 1.00 × is as ` +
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
      'How long do dialogs wait at night?',
      dn.waits
        ? barGraph({
            rows,
            series: [{ key: 'minutes', css: 's-night' }],
            format: (v) => counts(v, v % 1 ? 1 : 0),
            tipsFor: (r) => `Night of ${date(r.day)}: ${r.minutes} min waiting, ${r.waits} wait(s), ${r.alerted} with an alert`,
            summary:
              `Minutes a dialog waited inside the night window ${dn.nightWindow}, per night, last ${nights} nights: ` +
              `${dn.minutes} min over ${dn.waits} wait(s), ${dn.alerted} with an alert.`,
          })
        : emptyChart(`No dialog waited inside the night window ${dn.nightWindow} in the last ${nights} nights.`),
      [['s-night', `Dialog minutes (night ${dn.nightWindow})`]],
      {
        help: 'stat.chart.dialogNights',
        inline:
          `${counts(dn.minutes)} min over ${counts(dn.waits)} wait(s); ${counts(dn.alerted)} got an alert` +
          (dn.capped ? `; ${counts(dn.capped)} stopped at the cap` : '') +
          (dn.skipped ? `; ${counts(dn.skipped)} broken row(s) skipped` : '') +
          '.',
      },
  );
  figure.dataset.figure = 'dialog-nights';
  return figure;
}

/** Section B: does the queue shrink, how long does a task take, do the estimates hold, what stops work. */
function flowSectionOf(d) {
  const n = d.keyFigures;
  const inOut = d.inOutPerDay ?? [];
  const rows = d.donePerDay.map((r, i) => ({ ...r, in: inOut[i]?.in ?? 0 }));
  const doneTotal = rows.reduce((a, r) => a + r.sum, 0);
  const inTotal = rows.reduce((a, r) => a + r.in, 0);
  const shrink = graph(
    'Does the queue shrink?',
    barGraph({
      rows,
      series: ['K', 'D', 'D+', 'U'].map((k) => ({ key: k, css: CLASS_CSS[k] })),
      line: { key: 'in', css: 's-in' },
      format: (v) => counts(v, v % 1 ? 1 : 0),
      tipsFor: (r) => `${date(r.day)}: ${r.sum} finished (K ${r.K}, D ${r.D}, D+ ${r['D+']}, U ${r.U}), ${r.in} added`,
      summary: `Finished per day, stacked per class, against added, last ${d.windowDays} days: ${doneTotal} finished and ${inTotal} added.`,
      empty: `Nothing finished or added in the last ${d.windowDays} days.`,
    }),
    [...['K', 'D', 'D+', 'U'].map((k) => [CLASS_CSS[k], k]), ['s-in', 'Added', 'line']],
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
      inline:
        `Median ${statDuration(n.cycleMedian)} over ${n.cycleCount} tasks` +
        (n.accuracy == null ? '' : `; actual over estimate ${counts(n.accuracy, 2)} ×`) +
        (d.excluded.class ? `; ${d.excluded.class} without all times left out.` : '.'),
    },
  );
  return statSection(
    'flow',
    'Flow',
    el('div', { class: 'graphs' }, shrink, time, dialogNightsGraph(d.dialogNights)),
    plansFollowUp(d.sections?.plans),
    blockerTable(d.blockers),
    promptCard(d.prompts, d.windowDays),
    // The batch queue is work status, not statistics: one quiet line here instead of a tile.
    n.batchQueue?.count
      ? el('p', {
          class: 'graph-remark',
          text: `In the batch queue: ${counts(n.batchQueue.count)} tasks, ${counts(n.batchQueue.minutes)} content minutes in ${n.batchQueue.groups} group(s), ${n.batchQueue.readyOnes} ready for packing.`,
        })
      : null,
  );
}

/** Section C: right first time, what the controls catch, which gates are worth the time, autonomy. */
function qualitySectionOf(d) {
  const q = d.sections?.quality;
  const list = [];
  if (d.flow) list.push(flowTable(d.flow, 'quality'), flowTable(d.flow, 'autonomy'));
  if (q?.findings?.sources?.length)
    list.push(
      el(
        'section',
        { class: 'stat-card', 'aria-labelledby': 'findings-stat-title' },
        el('h4', { id: 'findings-stat-title', class: 'stat-card-title', text: 'Do the controls catch anything?' }),
        scrollBox(metricsTableOf(['Caught by', 'H', 'M', 'L'], q.findings.sources.map((x) => [x.source, String(x.H), String(x.M), String(x.L)]))),
        el('p', { class: 'graph-remark', text: `Deferred findings fixed: ${q.findings.deferredFixed} of ${q.findings.deferred}.` }),
        // GF-2: the top lines of the catch report (lib/findingStats.js); `ravenseat finding stats` prints all of it.
        ...(q.catches?.lines ?? []).map((t) => el('p', { class: 'graph-remark', text: t })),
        adviceLine('An optional reviewer without a fix in 20 runs can be turned off.', ['helpers']),
      ),
    );
  if (q?.gates?.runs)
    list.push(
      el(
        'section',
        { class: 'stat-card', 'aria-labelledby': 'gates-stat-title' },
        el('h4', { id: 'gates-stat-title', class: 'stat-card-title', text: 'Which gates are worth the time?' }),
        scrollBox(
          metricsTableOf(
            ['Command', 'Runs', 'Red', 'Flaky', 'p50', 'p95'],
            q.gates.commands.map((c) => [c.command, counts(c.runs), counts(c.red), counts(c.flaky), c.p50 == null ? '-' : `${c.p50} s`, c.p95 == null ? '-' : `${c.p95} s`]),
          ),
        ),
        el('p', {
          class: 'graph-remark',
          text:
            `${q.gates.runs} gate runs, slowest p95 first. ` +
            (q.gates.neverRed.length
              ? `Never red in ${q.gates.minRuns} or more runs: ${q.gates.neverRed.join(', ')}.`
              : `No command has gone ${q.gates.minRuns} runs without a red one.`),
        }),
        adviceLine('Flaky: rerun them once before red counts. Never red and slow: consider moving it from the quick gate to the full gate.', ['gates.quick', 'gates.full']),
      ),
    );
  if (!list.length) list.push(el('p', { class: 'empty', text: 'No flow figures, findings or gate runs yet.' }));
  return statSection('quality', 'Quality', ...list);
}

/** Section D: is the machine the bottleneck, do the tracks wait on a gate slot, do more tracks pay off. */
function machineSectionOf(d) {
  const m = d.sections?.machine;
  const list = [];
  if (m) {
    const limited = m.load.reduce((a, r) => a + r.limited + r.stopped, 0);
    const minFree = m.load.map((r) => r.min_free).filter((x) => x != null);
    list.push(
      el(
        'div',
        { class: 'graphs' },
        graph(
          'Is the machine the bottleneck?',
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
              (m.lowestGateFree != null ? `, during a gate ${m.lowestGateFree} %.` : '.'),
          },
        ),
        graph(
          'Do the tracks wait on a gate slot?',
          lineGraph({
            rows: m.gateWait.map((r) => ({ day: r.day, p50: r.p50 ?? 0, p95: r.p95 ?? 0, n: r.n })),
            series: [
              { key: 'p50', css: 's-p50' },
              { key: 'p95', css: 's-p95' },
            ],
            format: (v) => `${counts(v)} s`,
            tipsFor: (r) => `${date(r.day)}: ${r.n} gate runs, wait p50 ${r.p50} s, p95 ${r.p95} s`,
            summary: `Gate queue wait per day: p50 ${m.waitAll.p50 ?? 0} s and p95 ${m.waitAll.p95 ?? 0} s over ${m.waitAll.n} runs.`,
            empty: `No gate waited for a slot in the last ${d.windowDays} days.`,
          }),
          [['s-p50', 'p50', 'line'], ['s-p95', 'p95', 'line']],
          {
            help: 'stat.chart.gateWait',
            inline: `Over ${m.waitAll.n} runs: wait p95 ${m.waitAll.p95 ?? 0} s, gate time p50 ${m.gateAll.p50 ?? 0} s.`,
            crossed: chartCrossed('gateWait', { waitP95: m.waitAll.p95, gateP50: m.gateAll.p50 }),
          },
        ),
        graph(
          'Do more tracks pay off?',
          m.byConcurrency.some((b) => b.n)
            ? horizontalGraph({
                groups: [
                  {
                    rows: m.byConcurrency.map((b) => ({
                      label: `${b.tracks} track${b.tracks === '1' ? '' : 's'}`,
                      parts: [{ val: b.p50 ?? 0, css: 's-gate' }],
                      text: b.n ? `${b.p50} s` : 'no runs',
                      tips: `${b.tracks} running: gate time p50 ${b.p50 ?? '-'} s over ${b.n} runs`,
                    })),
                  },
                ],
                max: Math.max(1, ...m.byConcurrency.map((b) => b.p50 ?? 0)),
                format: (v) => `${counts(v)} s`,
                summary:
                  'Gate time p50 by tracks running at the same time: ' +
                  m.byConcurrency.map((b) => `${b.tracks}: ${b.n ? `${b.p50} s` : 'no runs'}`).join(', ') +
                  '.',
                empty: 'No timed gate runs in the window yet.',
              })
            : emptyChart('No timed gate runs in the window yet.'),
          [['s-gate', 'Gate time p50']],
          { help: 'stat.chart.concurrency' },
        ),
      ),
      el('p', {
        class: 'graph-remark',
        text: d.sections.settings?.machineSampleMin
          ? `Machine samples every ${d.sections.settings.machineSampleMin} min while the board runs.`
          : 'Readings come from fill, start and gate runs.',
      }),
    );
  }
  // Guard decisions at the very bottom, folded (a weekly look, not a daily one).
  list.push(el('details', { class: 'stat-fold' }, el('summary', { text: 'Guard decisions last 7 days' }), guardTable(d.guards)));
  if (d.stuckWeeks && Object.keys(d.stuckWeeks).length) list.push(el('details', { class: 'stat-fold' }, el('summary', { text: 'Stuck sweep fixes per week' }), metricsTableOf(['Week', 'Fixes'], Object.entries(d.stuckWeeks).sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 8).map(([w, c]) => [w, Object.entries(c).map(([s, n]) => `${s} ${n}`).join(', ')]))));
  return statSection('machine', 'Machine', ...list);
}

/**
 * The Efficiency block (EFF-0b, lib/statisticsSections.js efficiencyBlock: the same items and texts as the Efficiency
 * lines of `ravenseat cost`). One table row per figure, the unlinked share as its own row; each figure's name has a "?"
 * button (aria-expanded, aria-controls) that opens a one-line help under the row: how it is computed and whether it is
 * an estimate. The states: loading (no data yet), error (the block or all sections failed), empty (nothing accepted or
 * measured in the window). Only existing classes, so light and dark mode follow the board's tokens.
 */
function efficiencySectionOf(d, error = null) {
  const body = (text, busy = false) =>
    el('p', { class: 'empty', role: 'status', 'aria-busy': busy ? 'true' : null, text });
  if (!d)
    return statSection(
      'efficiency',
      'Efficiency',
      error ? body(`Could not build the efficiency figures: ${error}`) : body('Fetching the efficiency figures …', true),
    );
  const e = d.sections?.efficiency;
  if (!d.sections || !e || e.error)
    return statSection(
      'efficiency',
      'Efficiency',
      body(`Could not build the efficiency figures${e?.error ? `: ${e.error}` : ' (see the board server log)'}.`),
    );
  if (e.empty)
    return statSection('efficiency', 'Efficiency', body(`No task accepted and no cost measured in the last ${e.days} days yet.`));
  const rows = [];
  // ST-B: the cost per task, first pass and right first time rows repeat a top tile, so they are left out here.
  for (const x of e.items.filter((i) => !TOP_FIGURES.efficiency.includes(i.key))) {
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
        el('td', { text: x.text }),
        el('td', { text: [x.tokens, x.detail].filter(Boolean).join(' · ') || '-' }),
      ),
      help,
    );
  }
  return statSection(
    'efficiency',
    'Efficiency',
    el(
      'section',
      { class: 'stat-card', 'aria-labelledby': 'efficiency-stat-title' },
      el('h4', { id: 'efficiency-stat-title', class: 'stat-card-title' }, `Is the work worth what it costs? Last ${e.days} days `, windowChip(e.days)),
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
      el('p', {
        class: 'graph-remark',
        text: '$ is list price from the tokens, not the invoice. The same figures as the Efficiency lines of ravenseat cost.',
      }),
      adviceLine('Unlinked cost above 25 %: give every track a task id; no session rows: turn the status line on (ravenseat setup --settings).'),
    ),
  );
}

/** ST-B: the sections under the top row, in page order (a builder that has nothing to show is left out). */
function lowerSections(d) {
  return [efficiencySectionOf(d), costSectionOf(d), flowSectionOf(d), qualitySectionOf(d), machineSectionOf(d)].filter(Boolean);
}
/** The Set of section ids (tabs) drawn: the targets the Needs attention links may open. */
function sectionTargets(lower) {
  return new Set(lower.map(statSectionTab).filter(Boolean));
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
  if (t.stat.version) return null;
  return el('p', {
    class: 'stat-state',
    role: 'status',
    'aria-busy': 'true',
    text: `Updating to the ${statDays()}-day window … the figures below are the ${shown}-day ones until then.`,
  });
}

function drawStatistics() {
  const d = t.stat.data;
  GW = graphWidth();
  // B30: a one-line header with the "?", drawn while the figures load too. ST-B: with the window choice and price note.
  main.append(statHead());
  refocusWindow(main);
  if (!d) {
    main.append(
      el('p', {
        class: 'empty',
        text: t.stat.error ? `Could not build the statistics: ${t.stat.error}` : 'Fetching the statistics …',
      }),
      // EFF-0b: the Efficiency block has its own loading and error state.
      efficiencySectionOf(null, t.stat.error ?? null),
    );
    return;
  }
  // ST-B: the sections first, so the strip links only to the ones on the page.
  const lower = lowerSections(d);
  const targets = sectionTargets(lower);
  main.append(
    // ST-B: append() turns null into "null", so the state line, the strip (null when nothing fires) and the Focus
    // line are filtered.
    ...[statState(d), attentionStrip(d, targets), topRow(d), focusLine(d)].filter(Boolean),
    ...lower,
    // append() turns null into the text "null", so the remark is only added when it exists.
    ...(d.timeLogError
      ? [el('p', { class: 'graph-remark', text: `Could not find the time log (${d.timeLogError}); cost and context missing.` })]
      : []),
  );
  // Now that the cards are on the page: each chart at its own card's width.
  fitCharts(main);
}
