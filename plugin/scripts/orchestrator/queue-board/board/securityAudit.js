// =============================================================
// securityAudit.js: the last security audit on the Checks tab (AU-4): the coverage and the cost in the row security-audit
// under Suggestions, and the section Security audit under In place with the units, the open findings and what changed.
//
// Everything shown comes with the state (t.data.securityAudit, queue-board/data/securityAudit.mjs). It only shows: a run
// is started in the owner's own session. A run that is not complete says Partial in the row and in the section. The text
// of a finding is written by an agent, so it is only ever set as text.
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md). They load in order with defer and
// share the page's global scope, so a top-level name in one is visible in all of them.
// =============================================================
'use strict';

/** The suggestion that offers an audit (checks-catalog/suggestions/security-audit.md). */
const AUDIT_CARD = 'security-audit';
const AUDIT_SEVERITY = { H: 'high', M: 'medium', L: 'low' };
const AUDIT_SINCE = { new: 'New', still_open: 'Still open' };
/** The units by state, in the order of the table. */
const AUDIT_UNITS = [
  ['covered', 'Covered'],
  ['finding', 'With a finding'],
  ['shallow', 'Shallow'],
  ['blocked', 'Blocked'],
  ['deferred', 'Deferred'],
  ['not_applicable', 'Not applicable'],
  ['out_of_scope', 'Out of scope'],
  ['in_progress', 'In progress'],
  ['planned', 'Not started'],
];
const AUDIT_CLOSED = { fixed: 'fixed', 'accepted-risk': 'accepted as a risk', 'false-positive': 'false positive', rejected: 'rejected' };
/** The way on after an error, by `way` in the state: the folder of a run is only spoken of when a file of it is named. */
const AUDIT_WAY = {
  again: ' It could not be opened just now: try again in a moment.',
  repair: ' Repair it, or move the folder of that run away and start a new run.',
};

// ---- What is said, as text ----
/** Why there is no run to show, or null when there is one. */
function auditNoRun(v) {
  if (!v) return 'Reading the last security audit …';
  if (v.demo) return 'Demo mode: the audits of this project are not shown.';
  // The file is named without its path or the reason. `ravenseat audit` reads the same files, so the way on is said here.
  if (v.error) return `The last security audit cannot be read. The problem is in ${v.error}.${AUDIT_WAY[v.way] ?? ''}`;
  return v.run ? null : 'No security audit has been run yet, so nothing is known about findings.';
}

/** Did the run look at only a part of the code: some folders, or not the files left out with --exclude? */
const auditPart = (run) => !!run.scope || run.leftOut.length > 0;
const auditBadge = (run) => checksBadge(run.complete ? 'active' : 'needs', run.complete ? 'Complete' : 'Partial');

/** The coverage as one sentence. Only a run of the whole repo with every unit answered is called complete. */
function auditCoverageText(run) {
  const { done, total, carried } = run.coverage;
  return (
    `${run.complete ? 'Complete' : 'Partial, not finished or clean'}: ${done} of ${checksPlural(total, 'unit')} done` +
    `${carried ? `, ${carried} of them carried over unchanged from the run before` : ''}` +
    `${auditPart(run) ? '. It looked at only a part of the code' : ''}.`
  );
}

/** The short text in the row, under the badge and the number of open findings. */
function auditRowText(run) {
  const { done, total } = run.coverage;
  const rest = ['shallow', 'blocked', 'deferred'].filter((k) => run.coverage[k]).map((k) => `, ${run.coverage[k]} ${k}`).join('');
  const left = run.changes?.counts?.not_rechecked;
  return (
    `${done} of ${checksPlural(total, 'unit')} done${rest}${auditPart(run) ? ', only a part of the code' : ''}.` +
    `${left ? ` ${checksPlural(left, 'earlier finding')} not checked again.` : ''} Run ${checksAge(run.at)}. `
  );
}

/** The measured cost of the last run, or that nobody measured it. Never an estimate. */
function auditCostText(v) {
  const c = v?.run?.cost;
  if (!c) return 'Cost not measured';
  const usd = c.usd && (c.usd < 0.01 ? 'under $0.01' : `$${c.usd.toFixed(2)}`);
  return `Last run: ${[usd, c.tokens ? `${c.tokens.toLocaleString('en-US')} tokens` : null].filter(Boolean).join(', ')}`;
}

// ---- The row under Suggestions ----
/** What the row security-audit adds: `coverage` under its name (the badge and the findings first) and `effort` in the Effort cell. */
function auditRowParts() {
  const v = t.data?.securityAudit;
  const none = auditNoRun(v);
  return {
    coverage: none
      ? el('span', { class: 'checks-line', 'data-audit': 'coverage' }, none)
      : [
        el('span', { class: 'checks-line', 'data-audit': 'status' }, auditBadge(v.run), ' ', el('strong', { text: checksPlural(v.run.findings.open, 'open finding') })),
        el('span', { class: 'checks-line', 'data-audit': 'coverage' }, auditRowText(v.run), el('button', { type: 'button', class: 'link-button', text: 'Show the audit', 'data-focus': 'checks:audit:show', onclick: auditShow })),
      ],
    effort: el('span', { 'data-audit': 'cost' }, auditCostText(v), el('span', { class: 'checks-line', text: 'It starts review agents and uses many tokens.' })),
  };
}

/** Goes to the section under In place, with its findings open. */
function auditShow() {
  longOpen.add('audit:findings');
  t.checks.sub = 'inplace';
  checksSyncSub();
  draw();
  $('checks-audit')?.scrollIntoView({ block: 'start' });
  $('checks-audit')?.focus({ preventScroll: true });
}

// ---- The section under In place ----
/** A table of findings in groups [[key, label, { count, rows }]]; `since`: with the column on the run before. */
function auditTable(key, caption, groups, since) {
  const more = groups.reduce((n, [, , l]) => n + l.count - l.rows.length, 0);
  return [
    longList({
      key,
      label: caption,
      per: 'group',
      groups: groups.map(([k, label, l]) => ({ key: k, label, rows: l.rows })),
      rowKey: (f) => f.id,
      search: 'Search the findings',
      text: (f) => [f.title, f.where, f.item].filter(Boolean).join(' '),
      table: { caption, columns: ['Severity', 'Finding', 'Where', ...(since ? ['Since the run before'] : [])] },
      row: (f) =>
        el(
          'tr',
          null,
          el('td', null, AUDIT_SEVERITY[f.severity] ? checksLevelPill(AUDIT_SEVERITY[f.severity]) : 'Not set'),
          el('th', { scope: 'row', class: 'checks-text', text: f.title }),
          el('td', { class: 'checks-text' }, el('code', { text: f.where }), f.unlisted ? el('span', { class: 'checks-line', text: 'Its file is not in this run: gone, moved or left out.' }) : null),
          since ? el('td', { text: AUDIT_SINCE[f.since] ?? '-' }) : null,
        ),
    }),
    more > 0 ? el('p', { class: 'checks-source' }, `And ${more} more, all in the report: `, checksCommand('ravenseat audit report')) : null,
  ];
}

/** The open findings by state, behind a line with their number. */
function auditFindingsFold(run) {
  const { confirmed, needsValidation, closed, open } = run.findings;
  const shut = Object.entries(AUDIT_CLOSED).filter(([k]) => closed[k]).map(([k, word]) => `${closed[k]} ${word}`);
  return [
    open
      ? longFold({
        key: 'audit:findings',
        label: `Open findings (${open}): ${confirmed.count} confirmed, ${needsValidation.count} to be validated`,
        build: () => auditTable('audit:open', 'Open findings', [['confirmed', 'Confirmed', confirmed], ['validate', 'To be validated: may not be real', needsValidation]], !!run.changes?.counts),
      })
      : el('p', { class: 'checks-text', text: `No open finding among the units done (${run.coverage.done}). That says nothing about the rest of the code.` }),
    shut.length ? el('p', { class: 'checks-source', text: `Closed: ${shut.join(', ')}.` }) : null,
  ];
}

/** What changed since the run before, behind a line with the numbers. */
function auditChangesFold(run) {
  const c = run.changes;
  if (!c) return el('p', { class: 'checks-text', text: 'This is the first run, so there is nothing to compare it with.' });
  if (c.error) return el('p', { class: 'checks-text', text: `What changed since the run before is not known: that run cannot be read. The problem is in ${c.error}.` });
  const n = c.counts;
  const label = `Since ${c.from}: ${n.new} new, ${n.still_open} still open, ${n.fixed} fixed, ${n.not_rechecked} not checked again, ${n.dismissed} dismissed`;
  if (!n.fixed && !n.not_rechecked && !n.dismissed) return el('p', { class: 'checks-text', text: `${label}.` });
  return longFold({
    key: 'audit:changes',
    label,
    build: () => [
      el('p', { class: 'checks-source', text: 'New and still open findings are marked in the list of open findings.' }),
      auditTable('audit:diff', 'Changes since the run before', [
        ['fixed', 'Fixed: gone after a new check', c.fixed],
        ['not_rechecked', 'Not checked again: may still be there', c.notRechecked],
        ['dismissed', 'Dismissed', c.dismissed],
      ], false),
    ].flat(),
  });
}

/** The section Security audit, in In place (checks.js checksPanelContent). */
function securityAuditSection() {
  const v = t.data?.securityAudit;
  const none = auditNoRun(v);
  const run = v?.run;
  return [
    el(
      'section',
      { class: 'checks-audit', 'aria-labelledby': 'checks-audit' },
      el('h3', { id: 'checks-audit', class: 'decide-group-title', tabindex: '-1', 'data-focus': 'checks:audit', text: 'Security audit' }),
      el('p', { class: 'checks-text', text: 'The security audit goes through the code you choose with a checklist, unit by unit (one folder and one part of the checklist); the adversarial review reads only the new commits.' }),
      none
        ? el('p', { class: v?.error ? 'setting-error' : 'checks-text', role: v && !v.error ? null : 'status', text: none })
        : [
          el('p', { class: 'checks-text' }, auditBadge(run), ` ${run.id}, ${checksAge(run.at)}. ${auditCoverageText(run)} ${auditCostText(v)}.`),
          run.scope ? el('p', { class: 'checks-source', text: `Looked at: ${run.scope.join(', ')}` }) : null,
          run.leftOut.length ? el('p', { class: 'checks-source', text: `Left out: ${run.leftOut.join(', ')}` }) : null,
          checksTable('Units of the last security audit by state', AUDIT_UNITS.map(([, word]) => word), [el('tbody', null, el('tr', null, AUDIT_UNITS.map(([k]) => el('td', { text: String(run.coverage[k]) }))))]),
          el('p', { class: 'checks-source', text: 'Shallow: answered without enough evidence, so not counted as done.' }),
          auditFindingsFold(run),
          auditChangesFold(run),
        ],
    ),
  ];
}
