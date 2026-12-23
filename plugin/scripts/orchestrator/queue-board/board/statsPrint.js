// =============================================================
// statsPrint.js: the Statistics tab's "Print report" button (STATS-PRINT-1).
//
// The whole report for the chosen window as ONE HTML document, built in memory from the board's own section builders
// (statistics.js) and sent to the browser's print dialog through a hidden iframe. No page route, no PDF library.
//   - loadPrintParts: every part of the window through the shared loader (lazyParts.js); a failed part keeps its reason,
//   - printReportHtml: the document's text (sections in order, all folds open, no controls, no inline style),
//   - sendToPrint: the iframe and its print(); without a print there, the document in a new tab with a Ctrl+P note.
//
// The style: an iframe with srcdoc inherits the board's CSP (style-src 'self'), so a <style> block in it is refused.
// PRINT_CSS is therefore set as a constructed stylesheet (adoptedStyleSheets), which the CSP allows and which needs no
// file of its own. Series are told apart by patterns and dashes (SVG attributes), never by colour alone.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md); loaded right after statistics.js.
// Tested in queueBoardStatsPrint.test.ts (loading, page style) and queueBoardTips.test.ts (the document, the button).
// =============================================================
'use strict';

/** The parts of the report in print order: the key figures, then the tabs in tab order. */
const PRINT_PARTS = Object.freeze(['summary', 'cost', 'flow', 'quality', 'machine']);
/** The drawing width of a printed chart: about the text width of an A4 page in px, so its text prints at its own size. */
const PRINT_WIDTH = 660;
/** How many tasks the Guard decisions table prints: a month can have over a thousand, about 60 pages of one table. */
const PRINT_TASKS = 20;
/** How long the report waits for a newer count that is being built (tries, ms between them), then prints the last one. */
const PRINT_TRIES = 15;
const PRINT_WAIT_MS = 1000;
/** How long the hidden iframe may take to load before the report opens in a tab instead (ms). */
const PRINT_LOAD_MS = 5000;

const PRINT_CSS = `
* { box-sizing: border-box; }
body { margin: 0; background: white; color: black; font: 10pt/1.4 system-ui, sans-serif; }
h1 { font-size: 18pt; margin: 0; }
h2 { font-size: 14pt; margin: 18pt 0 6pt; border-bottom: 1.5pt solid black; }
h3, h4, figcaption { font-size: 11pt; font-weight: 600; margin: 0 0 4pt; }
h1, h2, h3, h4, figcaption, summary { break-after: avoid; }
p { margin: 3pt 0; }
ul { margin: 4pt 0; padding-left: 14pt; }
figure, .stat-card, .blocker-stat, .keyFigures, .tile { break-inside: avoid; page-break-inside: avoid; }
figure, .stat-card, .blocker-stat, .print-fold { margin: 0 0 12pt; }
svg { display: block; width: 100%; height: auto; }
svg text { font-size: 12px; fill: black; }
svg .axis { stroke: gray; stroke-width: 0.5; }
.print-defs { position: absolute; width: 0; height: 0; }
.explanation { display: flex; flex-wrap: wrap; gap: 2pt 12pt; list-style: none; padding: 0; }
.explanation svg { display: inline-block; width: 22px; height: 12px; margin-right: 4px; vertical-align: middle; }
.keyFigures { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6pt; margin: 8pt 0; }
.tile { border: 0.75pt solid black; padding: 5pt; }
.tile-value { font-size: 14pt; font-weight: 600; }
table { width: 100%; border-collapse: collapse; font-size: 9pt; margin: 4pt 0; }
th, td { text-align: left; vertical-align: top; padding: 2pt 4pt; border-bottom: 0.5pt solid gray; overflow-wrap: anywhere; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.print-note { border: 1.5pt solid black; padding: 6pt; font-weight: 600; }
@media screen { body { max-width: 190mm; margin: 0 auto; padding: 16px; } }
@media print { .print-note { display: none; } }
`;

/** PRINT_CSS plus the page: A4 portrait with the title and the page number on every page. */
function printCss(title) {
  // The title is a CSS string here: every character that could end it is written as an escape.
  const text = String(title ?? '').replace(/["\\<\p{Cc}]/gu, (c) => `\\${c.codePointAt(0).toString(16)} `);
  return `${PRINT_CSS}@page { size: A4 portrait; margin: 16mm 14mm; @top-left { content: "${text}"; } @bottom-right { content: counter(page); } }\n`;
}

/** The report's title: the project and the window. */
const printTitle = (o) => `${o.project}: Statistics, last ${o.days} days`;

// ---- The marks: patterns for areas, dashes for lines ----------------------------------------------------------------
/** The fill per series of a chart, in legend order; the names are the patterns in printDefs. */
const PRINT_FILLS = Object.freeze(['dimgray', 'url(#print-diagonal)', 'white', 'url(#print-dots)', 'url(#print-bars)', 'black']);
const PRINT_DASHES = Object.freeze([null, '6 3', '2 2']);

/** The patterns, once per document. */
function printDefs() {
  const pattern = (id, ...marks) =>
    s('pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse' }, s('rect', { width: 6, height: 6, fill: 'white' }), ...marks);
  return s(
    'svg',
    { class: 'print-defs', width: 0, height: 0, 'aria-hidden': 'true' },
    s(
      'defs',
      null,
      pattern('print-diagonal', s('path', { d: 'M-1 1 L1 -1 M0 6 L6 0 M5 7 L7 5', stroke: 'black', 'stroke-width': 1.2 })),
      pattern('print-dots', s('circle', { cx: 3, cy: 3, r: 1.2, fill: 'black' })),
      pattern('print-bars', s('path', { d: 'M0 3 L6 3', stroke: 'black', 'stroke-width': 1.5 })),
    ),
  );
}

/** Gives every series of the chart `svg` its pattern or dash, and the legend of its card the same marks. */
function printMarks(svg) {
  const nameOf = (node) => [...node.classList].find((c) => /^(s|line)-/.test(c)) ?? '';
  const set = (node, attrs) => Object.entries(attrs).forEach(([k, v]) => v != null && node.setAttribute(k, String(v)));
  const legend = [...(svg.closest('figure, .stat-card')?.querySelectorAll('.explanation span') ?? [])];
  const isDots = svg.querySelector('circle.dot') != null;
  // Each kind counts for itself, legend first, so the marks follow the legend's order.
  const seen = { area: [], line: [], dot: [] };
  const at = (kind, name) => {
    if (!seen[kind].includes(name)) seen[kind].push(name);
    return seen[kind].indexOf(name);
  };
  const area = (name) => ({ fill: PRINT_FILLS[at('area', name) % PRINT_FILLS.length], stroke: 'black', 'stroke-width': 0.75 });
  const line = (name) => ({ fill: 'none', stroke: 'black', 'stroke-width': 1.75, 'stroke-dasharray': PRINT_DASHES[at('line', name) % PRINT_DASHES.length] });
  const dot = (name) => ({ fill: at('dot', name) ? 'black' : 'white', stroke: 'black', 'stroke-width': 1.25 });
  const limit = { stroke: 'black', 'stroke-width': 2, 'stroke-dasharray': '8 4' };

  for (const span of legend) {
    const name = nameOf(span);
    let mark;
    if (name.startsWith('line-')) mark = s('line', { x1: 0, x2: 22, y1: 6, y2: 6, ...limit });
    else if (span.classList.contains('draw-line')) mark = s('line', { x1: 0, x2: 22, y1: 6, y2: 6, ...line(name) });
    else if (isDots) mark = s('circle', { cx: 11, cy: 6, r: 5, ...dot(name) });
    else mark = s('rect', { x: 1, y: 1, width: 20, height: 10, ...area(name) });
    span.replaceWith(s('svg', { viewBox: '0 0 22 12', width: 22, height: 12, 'aria-hidden': 'true' }, mark));
  }
  for (const r of svg.querySelectorAll('rect')) set(r, r.classList.contains('match') ? { fill: 'none' } : area(nameOf(r)));
  for (const p of svg.querySelectorAll('polyline')) set(p, line(nameOf(p)));
  for (const c of svg.querySelectorAll('circle')) set(c, isDots ? dot(nameOf(c)) : { fill: 'black' });
  for (const l of svg.querySelectorAll('line')) if (nameOf(l).startsWith('line-')) set(l, limit);
}

// ---- The document ---------------------------------------------------------------------------------------------------
/** The board's nodes made ready for paper: folds open, controls and hidden rows gone, marks set, only plain attributes. */
function printClean(root) {
  // Innermost first, so a fold inside a fold is opened too.
  for (const d of [...root.querySelectorAll('details')].reverse()) {
    const head = d.querySelector(':scope > summary');
    const title = el('h3', null, ...(head?.childNodes ?? []));
    head?.remove();
    d.replaceWith(el('div', { class: `print-fold ${d.className}` }, title, ...d.childNodes));
  }
  for (const x of root.querySelectorAll('button, input, select, textarea, [hidden], .toggles, .thinking-actions, .thinking-confirm, .graph-advice-keys')) x.remove();
  for (const svg of root.querySelectorAll('svg.graph-svg')) printMarks(svg);
  for (const x of [root, ...root.querySelectorAll('*')])
    for (const { name } of [...x.attributes])
      if (/^(style|id|tabindex|hidden|open|title|on.*|data-.*|aria-(?!label$|hidden$).*)$/.test(name) || (name === 'role' && x.getAttribute('role') !== 'img')) x.removeAttribute(name);
  return root;
}

/** The key figures: the tiles with their detail lines, the forecast and what needs attention. */
function printSummary(d) {
  const items = attentionItems(d);
  return el(
    'section',
    null,
    topRow(d),
    statFocusLine(d),
    items.length ? [el('h3', { text: 'Needs attention' }), el('ul', null, items.map((x) => el('li', { text: x.text })))] : null,
    d.timeLogError ? el('p', { text: `Could not find the time log (${d.timeLogError}); cost and context missing.` }) : null,
  );
}

/** One part as nodes. What the page shows one view or one page of at a time is here together: every role view, the guard rows (printGuards). */
function printPart(name, d) {
  if (name === 'summary') return printSummary(d);
  const node = STAT_SECTION_OF[name](d);
  node.removeAttribute('hidden'); // the tab not chosen on the page
  const roles = node.querySelector('[data-card="roles-models"]');
  // An older server sends neither roles nor models: there is no card per view, and the page's older card (modelsCard) stays.
  if (roles && rolesModelsCard(d.sections?.cost, d.windowDays, 'role'))
    roles.replaceWith(
      ...['role', 'model', 'effort'].map((view) => {
        const card = rolesModelsCard(d.sections.cost, d.windowDays, view);
        card.querySelector('h4').textContent = `Roles and models, by ${view}`;
        return card;
      }),
    );
  const guards = node.querySelector('.guard-stat');
  if (guards && d.guards?.byTrack?.length) guards.replaceWith(printGuards(d.guards, d.windowDays));
  return node;
}

/** The Guard decisions card: every rule, then the PRINT_TASKS tasks with the most denials and how many are left out. */
function printGuards(g, windowDays) {
  // The server's own order puts the main session last and counts asks too.
  const sorted = [...g.byTrack].sort((a, b) => (Number(b.deny) || 0) - (Number(a.deny) || 0));
  const top = { ...g, byTrack: sorted.slice(0, PRINT_TASKS) };
  const pages = Array.from({ length: guardPageOf(top.byTrack.length, 1).pages }, (_, i) => guardTable(top, windowDays, i + 1));
  // The table per task is the last one: with rules, the table of rules stands before it.
  const perTask = (card) => [...card.querySelectorAll('table')].at(-1);
  const [card, ...rest] = pages;
  for (const p of rest) perTask(card).querySelector('tbody').append(...perTask(p).querySelectorAll('tbody tr'));
  const left = sorted.length - top.byTrack.length;
  if (left > 0) perTask(card).after(el('p', { class: 'graph-remark', text: `The ${PRINT_TASKS} tasks with the most denials, and ${plural(left, 'more task')} not printed.` }));
  return card;
}

/** True when every part is here and the window holds nothing: no cost, no task in or out, no check, block or guard entry. */
function printIsEmpty(parts) {
  if (!PRINT_PARTS.every((name) => parts[name]?.data)) return false;
  const some = (rows, ...keys) => (rows ?? []).some((r) => keys.some((k) => Number(r?.[k]) > 0));
  const { cost, flow, quality, machine } = Object.fromEntries(PRINT_PARTS.map((name) => [name, parts[name].data]));
  return !(
    some(cost.costPerDay, 'usd', 'orchestrator') ||
    some(flow.donePerDay, 'sum') ||
    some(flow.inOutPerDay, 'in', 'out') ||
    flow.blockers?.length ||
    flow.guards?.byTrack?.length ||
    Number(flow.prompts?.prompts) > 0 ||
    Number(flow.dialogNights?.waits) > 0 ||
    quality.sections?.quality?.gates?.runs ||
    quality.sections?.quality?.findings?.sources?.length ||
    some(machine.sections?.machine?.load, 'limited', 'stopped') ||
    some(machine.sections?.machine?.gateWait, 'n')
  );
}

/**
 * The report as the text of one HTML document. `o`: { project, days, made (a Date), parts }, where parts holds per part
 * { data, error, stale, updating } (lazyParts' entries). A part without data, or whose section cannot be built, says
 * "not available: <reason>"; the others print. Changes nothing on the page.
 */
function printReportHtml(o) {
  const parts = o.parts ?? {};
  const title = printTitle(o);
  const body = [
    el('h1', { text: title }),
    el('p', { text: `Made ${o.made.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. API list price, not your bill.` }),
  ];
  if (printIsEmpty(parts)) body.push(el('p', { text: `No data in the last ${o.days} days: no cost, no finished or added task and no check run.` }));
  else {
    body.push(printDefs());
    // The builders draw at GW and keep the guard page they drew: both are put back, so the page itself never changes.
    const keep = { GW, guardPage };
    GW = PRINT_WIDTH;
    try {
      for (const name of PRINT_PARTS) body.push(...printSection(name, parts[name]));
    } finally {
      GW = keep.GW;
      guardPage = keep.guardPage;
    }
  }
  const doc = document.implementation.createHTMLDocument(title);
  doc.documentElement.lang = 'en';
  doc.head.prepend(el('meta', { charset: 'utf-8' }));
  doc.body.append(...body);
  return `<!doctype html>\n${doc.documentElement.outerHTML}`;
}

/** One section of the report: its heading, a line when its figures are not the latest, and its content or why not. */
function printSection(name, part) {
  const label = STAT_TABS.find((x) => x.key === name)?.label ?? 'Key figures';
  const out = [el('h2', { text: label })];
  const missing = (reason) => el('p', { text: `${label} not available: ${reason}` });
  if (!part?.data) return [...out, missing(part?.error ?? 'no answer from the board server')];
  if (part.error ?? part.stale?.error) out.push(el('p', { text: `Could not refresh (${part.error ?? part.stale.error}): these are the last figures.` }));
  else if (part.updating) out.push(el('p', { text: 'A newer count was still being built: these are the last figures.' }));
  try {
    out.push(printClean(printPart(name, part.data)));
  } catch (e) {
    out.push(missing(String(e?.message ?? e)));
  }
  return out;
}

// ---- Loading and printing -------------------------------------------------------------------------------------------
/** Every part of the window `days` as { name: entry }. Asks again, up to PRINT_TRIES times, while a newer count is built. */
async function loadPrintParts(days, o = {}) {
  const ask = o.api ?? api;
  const wait = o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const loader = lazyParts({
    api: ask,
    url: (part, version) => `/api/statistics?days=${days}&part=${part}${version ? `&version=${encodeURIComponent(version)}` : ''}`,
    order: () => [[...PRINT_PARTS]],
    key: () => days,
    draw: () => {},
  });
  await loader.fetch();
  for (let i = 0; i < PRINT_TRIES && Object.values(loader.entries).some((p) => p.updating); i++) {
    await wait(PRINT_WAIT_MS);
    await loader.fetch();
  }
  return loader.entries;
}

/** Sets the report's style in the window `win` (a constructed stylesheet of that window: see the header). */
function printStyle(win, css) {
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(css);
  win.document.adoptedStyleSheets = [sheet];
}

/** The hidden iframe of the last print; it stays until its dialog is done or the next report replaces it. */
let printFrame = null;
function dropPrintFrame() {
  printFrame?.remove();
  printFrame = null;
}

/** Prints the document from a hidden iframe. Throws when the browser gives no print there. */
async function printInFrame(html, css) {
  dropPrintFrame();
  const frame = el('iframe', { 'aria-hidden': 'true', tabindex: '-1', title: 'Statistics report' });
  // Not display:none, which some browsers print as a blank page.
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0', visibility: 'hidden' });
  printFrame = frame;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the report did not load')), PRINT_LOAD_MS);
      frame.addEventListener('load', () => {
        clearTimeout(timer);
        resolve();
      });
      frame.srcdoc = html;
      document.body.append(frame);
    });
    const win = frame.contentWindow;
    if (typeof win?.print !== 'function') throw new Error('no print in the iframe');
    printStyle(win, css);
    win.addEventListener('afterprint', () => {
      if (printFrame === frame) dropPrintFrame();
    });
    win.focus();
    win.print();
  } catch (e) {
    dropPrintFrame();
    throw e;
  }
}

/** The fallback: the document in a new tab with a note to press Ctrl+P. False when the browser blocks the tab. */
function printInTab(html, css) {
  const win = window.open('', '_blank');
  if (!win) return false;
  const report = new DOMParser().parseFromString(html, 'text/html');
  report.body.prepend(el('p', { class: 'print-note', text: 'Press Ctrl+P (Cmd+P on a Mac) to print this report or save it as PDF.' }));
  win.document.documentElement.replaceWith(report.documentElement);
  try {
    printStyle(win, css);
  } catch {
    // error-ignored: a browser without constructed stylesheets shows and prints the plain document
  }
  return true;
}

/** Sends the document to the print dialog: 'printed', 'tab' (the fallback) or 'blocked' (neither worked). */
async function sendToPrint(html, css) {
  try {
    await printInFrame(html, css);
    return 'printed';
  } catch {
    // error-ignored: the fallback below is the answer to it, and the caller says so when that fails too
    return printInTab(html, css) ? 'tab' : 'blocked';
  }
}

// ---- The button -----------------------------------------------------------------------------------------------------
/** True from the press until the dialog is up: one report at a time. */
let printBusy = false;

/** Draws the tab again (the bar and the button's state), and keeps the focus on the button the redraw replaced. */
function printRedraw() {
  if (t.view !== 'statistics') return;
  const had = document.activeElement?.classList?.contains('stat-print');
  draw();
  if (had) document.querySelector('.stat-print')?.focus();
}

/** Builds and prints the report for the window chosen now. */
async function printStatistics() {
  if (printBusy) return;
  printBusy = true;
  printRedraw();
  try {
    const days = statDays();
    const parts = await loadPrintParts(days);
    if (PRINT_PARTS.every((name) => !parts[name]?.data)) {
      message(`Could not build the report: ${parts.summary?.error ?? 'no answer from the board server'}`, true);
      return;
    }
    const o = { project: document.querySelector('h1.title')?.textContent || document.title, days, made: new Date(), parts };
    const how = await sendToPrint(printReportHtml(o), printCss(printTitle(o)));
    if (how === 'tab') message('The report is open in a new tab: press Ctrl+P there to print it.');
    if (how === 'blocked') message('The browser blocked both printing and the new tab. Allow pop-ups for the board and press Print report again.', true);
  } catch (e) {
    message(`Could not build the report: ${e?.message ?? e}`, true);
  } finally {
    printBusy = false;
    printRedraw();
  }
}

/** The button next to the window choice. Busy, it stays focusable and a press does nothing. */
function statPrintButton() {
  return el('button', {
    type: 'button',
    class: 'button button-outline stat-print',
    'aria-disabled': printBusy ? 'true' : null,
    'data-tip': 'The whole report for this window, every tab, in the browser\'s print dialog (there you can also save it as PDF).',
    text: 'Print report',
    onclick: () => printStatistics(),
  });
}

/** The loading bar while the report is made, else null. */
const statPrintLoading = () => (printBusy ? lazyPending('Preparing the report …', { class: 'stat-loading' }) : null);
