// =============================================================
// errorRoute.js: error categories that route a failure to a new fix round or to the owner.
//
// Why (owner 17.12): the owner was asked about every fix round past the cap (`<id>.fixcap<N>`, lib/doneCheck.js) for
// plain code and CI failures. Those need no answer: the queue starts the next fix round. Only a call that changes
// behaviour goes to the owner: architecture, and a security answer that changes what a guard allows or denies (not a bug
// fix). ERR-ROUTE-UNKNOWN-1 (owner 22.12, changes the rule of 17.12): a cause that fits no class, or no known cause, is
// routed like code, since the answer to "another fix round?" was nearly always yes and only stopped the queue.
//
// The classes (classify):
//   code             a red gate, a red done command (done_when), a reviewer finding of a code kind (correctness,
//                    test-weakening, contract-drift, config-env, concurrency-order, other and the other bug classes of
//                    lib/failureClasses.js), access-control or scope-drift when the fix restores the mission.
//   ci               a red CI run or a known flake.
//   architecture     a finding of kind architecture or design, or one the reviewer tags `[architecture]`.
//   security-design  a finding of kind security-design, one tagged `[security-design]` (also `route: security-design`),
//                    or an access-control or scope-drift finding whose sentence says the fix changes what a guard allows
//                    or denies, or one of a class not listed here (a project's own) whose sentence has a guard and allow
//                    or deny in it.
//                    Neither of these two when the finding is a MEDIUM marked mechanical with no tag: that is code
//                    (mechanicalFix). The same for any finding of reviewer-tests with no tag: it asks for a test (testGap),
//                    and for every LOW, also with a tag (lowFinding).
//   unknown          anything else. Routed like code, but it keeps its name in the notes, so it can be counted.
// A finding's class is normalized to the taxonomy by lib/findingLine.js (an unknown id becomes `other`), so the tag in
// the sentence is the reliable way for a reviewer to ask for an owner call.
//
// route(class): code, ci and unknown go to 'fix-round'; the rest to 'owner'.
// decide(causes, { used, max, cfg }): an architecture or security-design cause asks the owner at once, below the cap too,
// so such a cause never starts a round by itself. Any other cause goes on, below the cap and at it, while the rounds are
// below errorRoute.hardCap (default 8): the hard ceiling, so a loop never runs forever. No known cause at the cap counts
// as unknown. An unknown cause also stops at the hard ceiling when the task's own cap is higher. Mode 'ask'
// (errorRoute.mode) is the old behaviour: every cap asks, nothing below it does.
//
// The text in a finding is reviewer output, so DATA: it is only matched against fixed tags, never run or echoed whole.
// Pure: no I/O. Used by lib/doneCheck.js fixCap (opt-in with { route: true } or { causes }; cli/run.mjs resume and
// lib/reentryAutoResume.js pass them), cli/run.mjs at the plateau (plateauRoute) and cli/pulseCheck.mjs (deliveryRoute). Tested in
// lib/__tests__/errorRoute.test.ts and lib/__tests__/doneCheck.test.ts.
// =============================================================
'use strict';

/** The defaults of the `errorRoute` setting. */
const DEFAULTS = Object.freeze({ mode: 'auto', hardCap: 8 });
const MODES = Object.freeze(['auto', 'ask']);

/** The classes, in the order they are listed in a note or question. */
const CLASSES = Object.freeze(['code', 'ci', 'architecture', 'security-design', 'unknown']);

/** The classes that go to a new fix round with no owner question. */
const FIX_ROUND = new Set(['code', 'ci', 'unknown']);

/** The finding kinds that are a plain code fix. The taxonomy's bug classes (failure-classes.json) are code too. */
const CODE_KINDS = new Set([
  'correctness',
  'test',
  'test-weakening',
  'contract-drift',
  'config-env',
  'concurrency-order',
  'other',
  'unchecked-error',
  'injection',
  'secret-leak',
  'null-undefined',
  'migration-schema',
  'dependency-build',
  'time-zone',
  'data-loss',
  'ui-state',
  'duplication',
]);

/** Kinds that are code when the fix restores the mission, security-design when it changes a guard's policy. */
const GUARD_KINDS = new Set(['access-control', 'scope-drift']);

const SOURCE_CLASS = Object.freeze({
  gate: 'code',
  'gate-red': 'code',
  done_when: 'code',
  'done-when': 'code',
  // A merge conflict with the base (a re-entry conflict) is fixed in code.
  'merge-conflict': 'code',
  ci: 'ci',
  flake: 'ci',
});

const TAG = /\[(architecture|security-design)\]|\broute:\s*(architecture|security-design)\b/i;
const GUARD_CHANGE = /\bchanges?\s+what\s+(?:a|the)\s+(?:[\w-]+\s+)?guard\s+(?:allows|denies)\b/i;
/**
 * A sentence with a guard and what it allows or denies, in either order: enough for a class only the project knows. A dot
 * right before a letter or digit (lib/calls.js, .env) ends no sentence.
 */
const GUARD_WORDS = /\bguards?\b(?:[^.]|\.(?=\w))*\b(?:allow|den(?:y|ie))|\b(?:allow|den(?:y|ie))(?:[^.]|\.(?=\w))*\bguards?\b/i;
// FINDING <code> <sev> <mark> <class> [@ <place>] [| <sentence>]
const FINDING_LINE = /^\s*FINDING\s+\S+\s+(\S+)\s+(\S+)\s+([\w-]+)\s*(?:@[^|]*)?(?:\|\s*(.*))?$/;

/** The errorRoute setting from the config, with the defaults for anything missing or invalid. */
function setup(cfg = {}) {
  const e = cfg?.errorRoute ?? {};
  const mode = MODES.includes(e.mode) ? e.mode : DEFAULTS.mode;
  const hardCap = Number.isInteger(e.hardCap) && e.hardCap > 0 ? e.hardCap : DEFAULTS.hardCap;
  return { mode, hardCap };
}

/**
 * FIXCAP-MECH-1 (FR-220): the reviewer says the fix is mechanical, so there is no choice for the owner in it. Only an
 * exact MEDIUM (the one severity with that mark, lib/findingLine.js MARKS) without an owner tag. An item another report
 * joined (`also`, lib/reviewItems.js mergeItems) keeps only the first report's words, so its tag may be missing: it asks.
 */
const mechanicalFix = (x) => x.mark === 'mechanical' && x.severity === 'M' && asksNothing(x);

/**
 * TEST-GAP-NO-ASK-1 (FR-244): reviewer-tests judges only the tests, so its finding asks for a test, also when it takes the
 * class of the guard under test.
 */
const testGap = (x) => x.reviewer === 'reviewer-tests' && asksNothing(x);

/**
 * ERR-ROUTE-LOW-1 (FR-249): a LOW is never worth an owner question, whatever its kind or tag. A joined report cannot hide
 * more: the item takes the highest severity of the two (lib/reviewItems.js raiseToJoined). No readable severity: it asks,
 * and so does an item with `invalid` set: its L may be the worst one its report counts, not its own (itemsFromReport).
 */
const lowFinding = (x) => x.severity === 'L' && !x.invalid;

/** No owner tag, and no joined report whose tag could be missing here. */
const asksNothing = (x) => !x.also?.length && !TAG.test(String(x.text ?? ''));

/** The class of one finding `{ class|kind, text, mark, severity, also, reviewer, invalid }`: the one rule every caller below goes through. */
function classifyFinding(x) {
  const cls = kindClass(x.class ?? x.kind, x.text);
  return route(cls) === 'owner' && (lowFinding(x) || mechanicalFix(x) || testGap(x)) ? 'code' : cls;
}

function kindClass(kind, text) {
  const k = String(kind ?? '').trim().toLowerCase();
  const t = String(text ?? '').slice(0, 500);
  const tag = TAG.exec(t);
  const tagged = tag ? (tag[1] ?? tag[2]).toLowerCase() : null;
  if (k === 'architecture' || k === 'design' || tagged === 'architecture') return 'architecture';
  if (k === 'security-design' || tagged === 'security-design') return 'security-design';
  if (GUARD_KINDS.has(k)) return GUARD_CHANGE.test(t) ? 'security-design' : 'code';
  if (CODE_KINDS.has(k)) return 'code';
  // A class only the project knows (docs/queue/failure-classes.json) has no tag rule of its own, so its sentence decides.
  return GUARD_WORDS.test(t) ? 'security-design' : 'unknown';
}

/**
 * The class of one failure: an object `{ source, class|kind, text }` (source gate, done_when, ci, flake or finding),
 * a source name, or a reviewer FINDING line. Anything else is unknown.
 * @returns {'code'|'ci'|'architecture'|'security-design'|'unknown'}
 */
function classify(failure) {
  if (typeof failure === 'string') {
    const m = FINDING_LINE.exec(failure);
    if (m) return classifyFinding({ severity: m[1], mark: m[2], class: m[3], text: m[4] });
    return SOURCE_CLASS[failure.trim().toLowerCase()] ?? 'unknown';
  }
  if (!failure || typeof failure !== 'object') return 'unknown';
  const source = String(failure.source ?? '').toLowerCase();
  if (source === 'finding') return classifyFinding(failure);
  return SOURCE_CLASS[source] ?? 'unknown';
}

/** Where a class goes: code, ci and unknown to a new fix round, the rest to the owner. */
function route(cls) {
  return FIX_ROUND.has(cls) ? 'fix-round' : 'owner';
}

/** The open findings on a task that call for a fix (a deferred or closed one does not). */
function openFindings(o) {
  return (Array.isArray(o?.review_items) ? o.review_items : []).filter((x) => x && x.status === 'open' && x.mark !== 'defer');
}

/** The open findings that go to the owner (architecture and security-design, never a LOW), each with its class as `cls`. */
function ownerCalls(o) {
  return openFindings(o)
    .map((x) => ({ ...x, cls: classifyFinding(x) }))
    .filter((x) => route(x.cls) === 'owner');
}

/**
 * The causes the task itself records: a red done command, an open gate-red blocker and its open findings. A red CI run
 * is not on the task; the caller adds `{ source: 'ci' }`.
 */
function causesOf(o) {
  const out = [];
  if (o?.done_check && o.done_check.ok === false) out.push({ source: 'done_when' });
  const open = (Array.isArray(o?.blocks) ? o.blocks : []).filter((b) => b && !b.to);
  if (open.some((b) => b.code === 'gate-red')) out.push({ source: 'gate' });
  for (const x of openFindings(o)) out.push({ source: 'finding', class: x.class, text: x.text, mark: x.mark, severity: x.severity, also: x.also, reviewer: x.reviewer, invalid: x.invalid });
  return out;
}

const sorted = (set) => CLASSES.filter((c) => set.has(c));

/**
 * The route for the next fix round.
 * @param {unknown[]} causes the failures behind it (classify input)
 * @param {{ used: number, max: number, cfg?: object }} x used: fix rounds so far; max: the cap (lib/doneCheck.js)
 * @returns {{ route: 'fix-round'|'owner', classes: string[], reason: string, note: string|null, hardCap: number }}
 */
function decide(causes, { used, max, cfg = {} }) {
  const s = setup(cfg);
  const found = new Set((Array.isArray(causes) ? causes : []).map(classify));
  const classes = sorted(found);
  const reached = used >= max;
  const out = (r, reason, note = null, cls = classes) => ({ route: r, classes: cls, reason, note, hardCap: s.hardCap });
  if (s.mode === 'ask') return reached ? out('owner', 'mode-ask') : out('fix-round', 'below-cap');
  // M3 (gap review): an architecture or security-design cause asks at once, not only at the cap.
  if (classes.some((c) => route(c) === 'owner')) return out('owner', 'owner-call');
  if (!reached && !(found.has('unknown') && used >= s.hardCap)) return out('fix-round', 'below-cap');
  const named = classes.length ? classes : ['unknown'];
  if (used >= s.hardCap) return out('owner', 'hard-cap', null, named);
  return out(
    'fix-round',
    'auto',
    `Fix round ${used + 1} past the cap (${max}) without an owner question: the causes are ${named.join(', ')} ` +
      `(errorRoute.mode auto); the hard ceiling ${s.hardCap} (errorRoute.hardCap) still asks.`,
    named,
  );
}

/**
 * The causes of a `resume <id> --reason fix`: the task's own (causesOf), `--from done_when` (receive's red done command
 * or quick gate), `--cause gate-red` (code) or `--cause gate-infra` (a red CI or infrastructure run: ci), and an open
 * merge conflict on the task (code, once).
 */
function resumeCauses(o, { from = [], cause = null } = {}) {
  const out = causesOf(o);
  if ((Array.isArray(from) ? from : []).includes('done_when') && !out.some((c) => c.source === 'done_when')) out.push({ source: 'done_when' });
  if (cause === 'gate-red') out.push({ source: 'gate' });
  if (cause === 'gate-infra') out.push({ source: 'ci' });
  // ERR-ROUTE-MC-1: an open merge conflict (merge_conflict on the task; a resolved one is deleted, batchMerge.js and
  // parkReentry.js) is code, so resume routes it the same way the pulse does (lib/reentryAutoResume.js).
  const mc = o?.merge_conflict;
  if (mc && typeof mc === 'object' && !out.some((c) => c.source === 'merge-conflict')) out.push({ source: 'merge-conflict' });
  return out;
}

/**
 * The fix-round plateau (lib/fixPlateau.js, a round that committed nothing or failed the same way): the same routing as
 * at the cap. Code, ci and unknown (or no known) causes below the hard ceiling go on with a note; the rest or mode 'ask' ask.
 */
function plateauRoute(causes, { used, cfg = {} }) {
  const d = decide(causes, { used, max: 0, cfg });
  if (d.route !== 'fix-round') return d;
  return {
    ...d,
    note:
      `Fix-round plateau without an owner question: the causes are ${d.classes.join(', ')} (errorRoute.mode auto); ` +
      `the hard ceiling ${d.hardCap} (errorRoute.hardCap) still asks.`,
  };
}

/**
 * The route for a delivery's open findings (receive, the plateau and the pulse): null without open findings. Code, ci and
 * unknown kinds give the ready resume line; architecture, security-design or mode 'ask' goes to the owner (action null).
 */
function deliveryRoute(o, { cfg = {}, cli = 'ravenseat' } = {}) {
  // Only the findings that call for a fix round: a mechanical M or a before-merge L is the orchestrator's, not a round's.
  // A mechanical one that still goes to the owner (a tag, mechanicalFix) counts: else the question first comes at resume.
  const items = openFindings(o).filter(
    (x) =>
      x.mark === 'fix-round' ||
      (x.mark == null && (x.severity === 'H' || x.severity === 'M')) ||
      (x.mark === 'mechanical' && route(classifyFinding(x)) === 'owner'),
  );
  if (!items.length) return null;
  const classes = sorted(new Set(items.map(classifyFinding)));
  const fix = setup(cfg).mode === 'auto' && classes.every((c) => route(c) === 'fix-round');
  return { route: fix ? 'fix-round' : 'owner', classes, action: fix ? `${cli} resume ${o.id} --reason fix` : null };
}

/**
 * Has a fix round that started after every open fix-round finding been received? The findings then wait for the review or
 * a close (review-item), not for another round. One a later review found again (reopened, or its commit moved to the
 * reviewed one) counts as new. Read by the pulse (cli/pulse/collect.mjs) and by receive's line (lib/findingLine.js).
 */
function answeredByRound(o, { cfg = {}, cli = 'ravenseat' } = {}) {
  const last = (o.resumed ?? []).filter((r) => r?.reason === 'fix').at(-1);
  const started = Date.parse(last?.time ?? '');
  if (!Number.isFinite(started) || !(Number(o.report_received) > started)) return false;
  const before = (x) => {
    const found = Date.parse(x.reopened?.at(-1)?.at ?? x.added ?? '');
    return Number.isFinite(found) && found < started && !(x.sha && x.sha === o.review_sha);
  };
  const left = (o.review_items ?? []).filter((x) => !before(x));
  return deliveryRoute({ ...o, review_items: left }, { cfg, cli }) === null;
}

module.exports = { answeredByRound, DEFAULTS, MODES, CLASSES, setup, classify, route, ownerCalls, causesOf, resumeCauses, decide, plateauRoute, deliveryRoute };
