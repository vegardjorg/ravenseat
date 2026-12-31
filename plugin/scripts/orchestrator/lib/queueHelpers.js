// =============================================================
// queueHelpers.js: the helper agents (optional reviewers that can be turned on and off) and the ONE place the reviewers
// for a task are worked out. See docs/orchestration.md ("Helper agents").
//
// Two kinds of reviewers:
//   - fixed reviewers: config().reviewers per class (D `reviewer`, D+ also `reviewer-security`). Always run for the
//     class; not switches. Kept exactly as before, so an existing queue.config.json behaves the same.
//   - helpers: config().helpers, { "<agent>": { enabled, classes, labels, paths, mostlyPaths, plan, minMissionItems } }.
//     A helper runs for a task when it is enabled AND at least one of its conditions hits:
//       classes          the task's class is in the list
//       labels           the task has one of the labels
//       paths            at least one changed file matches one of the patterns
//       mostlyPaths      more than half of the changed files match one of the patterns
//       plan             (true) the task has a plan field (a plan register entry)
//       minMissionItems  the mission file has at least this many numbered points
//       whenControlsMissing  the task's class is in the list and the project has no CI config or no gates (lib/controls.js)
//       acceptance       (true) the task or a part folded into it has acceptance criteria. Unlike the
//                        others it lifts the helper in even while the helper is off, like the drift signal (DR-3, plans/drift-vurdering-2026-11-21.md): the owner
//                        wrote down what done means, so the MET / NOT MET check runs. reviewer-gap has it on by default.
//                        When the main reviewer runs, it answers them, so this lifts only when that one does not run.
//     The register is open: a helper is `source: "builtin"` (one of the agents the plugin ships, CATALOG) or
//     `source: "custom"` (an agent file of the project's own, with `path` and `sha256` of that file). Conditions, the
//     switch and the measurement are the same for both.
//     The on/off switch the owner flips (`ravenseat helpers on|off <agent>`, the board's "Helper agents" tab) is stored in
//     queue.json (`helpers.<agent>.enabled`) and wins over queue.config.json, like `ravenseat limit` does for the limits.
//   - custom helpers: `ravenseat helpers add <file.md>` registers one in queue.json (`helpers.<agent>` with source custom,
//     path, sha256, added_at, its conditions, enabled false). It is only ON when the owner approved the file as it is
//     now: `ravenseat helpers approve` stores approved_sha256 (queue.json only; queue.config.json can never approve), and the
//     caller passes the current sha256 per custom helper (`hashes`, lib/helperFiles.js). Never approved, changed since
//     approval, missing, or not checked = off in the selection, whatever the switch or the config says.
//
//   - intake helpers: `phase: "intake"` (the builtin `triage`, CATALOG) run BEFORE a track starts, not after receive.
//     They share the switch, the board tab and the measurement, but never become reviewers; their rule is in
//     lib/queueTriage.js (`triage` in queue.config.json), and their measurement adds the verdict counts.
//
// reviewersForTask() is used by `ravenseat receive` (the reviewer prompts and the review package), allReviewerTypes() by the
// cost per task and the read guard. helperStatistics() is the measurement (runs, minutes, tokens, USD,
// share of the task cost, findings per run) in the board tab, `ravenseat helpers` and `ravenseat cost`.
//
// Pure logic (no file I/O), tested in lib/__tests__/queueHelpers.test.ts and helperCustom.test.ts.
// =============================================================
'use strict';

/** The helper agents the plugin ships (plugin/agents/<name>.md): one sentence each for the board and `ravenseat helpers`. */
const CATALOG = Object.freeze({
  'reviewer-challenger': {
    title: 'Challenger',
    text: 'Tries to prove the delivery wrong: counter-evidence, a root cause that is a symptom, a fix that does not fix.',
  },
  'reviewer-design': {
    title: 'Design',
    text: 'UI/UX review: clear controls and states, empty and error states, WCAG 2.2 AA, keyboard, light and dark mode.',
  },
  'reviewer-tests': {
    title: 'Tests',
    text: 'Checks that the tests prove the behavior and cover the edge cases that matter, and fail without the change.',
  },
  'reviewer-gap': {
    title: 'Gap',
    text: 'Compares the delivery with the mission point by point: missing, partial, divergent or outside the mission.',
  },
  'reviewer-docs': {
    title: 'Docs',
    text: 'For documentation changes: no true fact lost in a rewrite, easy to find your way, and the docs match the code.',
  },
  'reviewer-light': {
    title: 'Light review',
    text: 'For a project with no gates or no CI: a short read of the diff for obvious bugs, secrets, access and injection.',
  },
  // Not a reviewer: runs BEFORE a track starts (phase intake, lib/queueTriage.js). Never in reviewersForTask.
  triage: {
    title: 'Intake triage',
    text: 'Before an old or agent-added task starts: is it still needed, already done, stale, or is its mission off?',
    phase: 'intake',
  },
});

/** The phase a helper runs in: "review" (after receive, the default) or "intake" (before the start, the triage). */
const phaseOf = (name, h) => (isObject(h) && h.phase === 'intake') || CATALOG[name]?.phase === 'intake' ? 'intake' : 'review';

/** A valid agent name (the file plugin/agents/<name>.md, the subagent_type). */
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/i;

const list = (x) => (Array.isArray(x) ? x.map(String).filter(Boolean) : []);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * A path pattern as a regular expression. `*` = anything but "/", `**` = anything (also "/"), `?` = one character.
 * A pattern ending in "/" is a folder from the root ("docs/" = everything under docs). A pattern without "/" matches
 * the file name in any folder ("*.md"). Otherwise the pattern is from the root. Case does not matter.
 */
function pathPattern(pattern) {
  let g = norm(pattern);
  if (g.endsWith('/')) g += '**';
  const anywhere = !g.includes('/');
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        r += '(?:.*/)?';
        i++;
      } else r += '.*';
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else r += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(anywhere ? `(^|/)${r}$` : `^${r}$`, 'i');
}

/** Does the path match one of the patterns? */
function matchesAny(filePath, patterns) {
  const p = norm(filePath);
  return patterns.some((x) => pathPattern(x).test(p));
}

/** The number of numbered points in a mission text ("1. ...", "2) ..." at the start of a line). */
function missionItems(text) {
  return (String(text ?? '').match(/^\s*\d{1,3}[.)]\s+\S/gm) ?? []).length;
}

/** One helper's settings, cleaned: lists are lists, enabled is a boolean. */
function cleanHelper(h) {
  const x = isObject(h) ? h : {};
  const n = Number(x.minMissionItems);
  return {
    enabled: x.enabled === true,
    classes: list(x.classes),
    labels: list(x.labels),
    paths: list(x.paths),
    mostlyPaths: list(x.mostlyPaths),
    plan: x.plan === true,
    minMissionItems: Number.isInteger(n) && n > 0 ? n : null,
    whenControlsMissing: list(x.whenControlsMissing),
    acceptance: x.acceptance === true,
  };
}

/** Is this queue.json entry a custom helper registered with `ravenseat helpers add` (not only a switch)? */
const isRegistered = (r) => isObject(r) && r.source === 'custom';

/** The registration fields a `ravenseat helpers add` record carries into the setup (conditions, path, hash, texts). */
const REGISTRATION_KEYS = ['source', 'path', 'sha256', 'title', 'text', 'classes', 'labels', 'paths', 'mostlyPaths', 'plan', 'minMissionItems'];

/**
 * The review state of a custom helper: is the file on disk the one the owner approved?
 *   approved      the current sha256 (and path) equals the approved one
 *   needs-review  never approved
 *   changed       approved, but the file (or its path) has changed since: approve again after a new review
 *   missing       the file is not there (or the path points outside the project)
 *   unverified    the caller gave no current hashes, so nothing is known: treated as not approved (fail closed)
 * Only queue.json (`helpers.<name>`, written by `ravenseat helpers approve` under the lock) can hold an approval; an
 * approval field in queue.config.json is never read, so a branch cannot approve its own helper.
 * @param {{ path: string|null }} src helperSource()
 * @param {object|undefined} rec the helper's entry in queue.json
 * @param {string|null|undefined} current the file's sha256 now (null = missing, undefined = not given)
 */
function reviewState(src, rec, current) {
  if (current === undefined) return 'unverified';
  if (current === null || !src.path) return 'missing';
  const r = isObject(rec) ? rec : {};
  if (!r.approved_sha256) return 'needs-review';
  if (String(r.approved_sha256).toLowerCase() !== String(current).toLowerCase()) return 'changed';
  if (r.approved_path && norm(r.approved_path) !== src.path) return 'changed';
  return 'approved';
}

/** The review state in words, for `ravenseat helpers` and the board. */
const REVIEW_TEXT = Object.freeze({
  approved: 'Approved',
  'needs-review': 'Needs review',
  changed: 'Changed since approval',
  missing: 'File missing',
  unverified: 'Not verified',
});

/**
 * The helpers in effect: config().helpers (already merged with the defaults by queueConfig) and the custom helpers
 * registered in queue.json (`ravenseat helpers add`), with the switches in queue.json (`helpers.<agent>.enabled`) on top.
 * Names that are not valid agent names are skipped.
 *
 * A custom helper is only on when the owner approved the file as it is now: `hashes` gives the current sha256 per
 * custom helper (lib/helperFiles.js currentHashes; null = the file is missing). Without it, or with another hash than
 * the approved one, the helper is off whatever the switch says (`wantedOn` keeps what the switch says).
 * @param {object} config
 * @param {object|null} [queue]
 * @param {{ hashes?: Record<string, string|null>|null }} [o]
 * @returns {Record<string, ReturnType<typeof cleanHelper> & { switchedInQueue: boolean, wantedOn: boolean, title: string,
 *   text: string, source: string, path: string|null, sha256: string|null, review: string|null }>}
 */
function helperSetup(config, queue = null, { hashes = null } = {}) {
  const own = isObject(config?.helpers) ? config.helpers : {};
  const switches = isObject(queue?.helpers) ? queue.helpers : {};
  const names = [...Object.keys(own), ...Object.keys(switches).filter((n) => !(n in own) && isRegistered(switches[n]))];
  const out = {};
  for (const name of names) {
    if (!NAME.test(name)) continue;
    const s = switches[name];
    // A registered custom helper takes its conditions and texts from its queue.json record (`ravenseat helpers when`).
    const h = isRegistered(s)
      ? { ...(isObject(own[name]) ? own[name] : {}), ...Object.fromEntries(REGISTRATION_KEYS.filter((k) => k in s).map((k) => [k, s[k]])) }
      : own[name];
    const c = cleanHelper(h);
    const switchedInQueue = isObject(s) && typeof s.enabled === 'boolean';
    if (switchedInQueue) c.enabled = s.enabled;
    // Quiet guidance (lib/guidance.js) turns these off; a helper's own switch wins.
    else if (require('./guidance.js').isQuiet(queue) && require('./guidance.js').QUIET_HELPERS.includes(name)) c.enabled = false;
    const src = helperSource(name, h);
    const wantedOn = c.enabled;
    let review = null;
    let current = null;
    if (src.source === 'custom') {
      current = isObject(hashes) && name in hashes ? hashes[name] : undefined;
      review = reviewState(src, s, current);
      if (review !== 'approved') c.enabled = false;
    }
    const r = isObject(s) ? s : {};
    out[name] = {
      ...c,
      phase: phaseOf(name, h),
      switchedInQueue,
      wantedOn,
      ...src,
      registered: isRegistered(s),
      review,
      currentSha256: typeof current === 'string' ? current.toLowerCase() : null,
      approvedSha256: src.source === 'custom' && typeof r.approved_sha256 === 'string' ? r.approved_sha256 : null,
      approvedBy: src.source === 'custom' && typeof r.approved_by === 'string' ? r.approved_by : null,
      approvedAt: src.source === 'custom' && typeof r.approved_at === 'string' ? r.approved_at : null,
      addedAt: typeof r.added_at === 'string' ? r.added_at : null,
      scan: src.source === 'custom' && isObject(r.scan) ? r.scan : null,
      title: (isObject(h) && typeof h.title === 'string' && h.title) || CATALOG[name]?.title || name,
      text:
        (isObject(h) && typeof h.text === 'string' && h.text) ||
        CATALOG[name]?.text ||
        (isRegistered(s) ? 'A custom helper agent of the project.' : 'A helper agent from queue.config.json.'),
    };
  }
  return out;
}

/**
 * Where a helper comes from: "builtin" (in CATALOG, unless the config says custom) or "custom" with the agent file's
 * `path` and `sha256` (null when not given). Only data: nothing here reads the file.
 */
function helperSource(name, h) {
  const x = isObject(h) ? h : {};
  const custom = x.source === 'custom' || (x.source !== 'builtin' && !CATALOG[name]);
  if (!custom) return { source: 'builtin', path: null, sha256: null };
  return {
    source: 'custom',
    path: typeof x.path === 'string' && x.path ? norm(x.path) : null,
    sha256: typeof x.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(x.sha256) ? x.sha256.toLowerCase() : null,
  };
}

/**
 * The custom helpers whose switch is on in queue.json but which are not approved for the file as it is now (changed,
 * missing or never approved). `ravenseat helpers` and `ravenseat receive` turn these off in queue.json, so a file that is changed
 * back later does not silently come back on.
 */
function switchesToTurnOff(setup) {
  return Object.entries(setup ?? {})
    .filter(([, h]) => h.source === 'custom' && h.switchedInQueue && h.wantedOn && h.review && !['approved', 'unverified'].includes(h.review))
    .map(([name, h]) => ({ name, review: h.review }));
}

/** The agent files of the custom helpers (project relative): merge-track protects them like .claude/. */
function customPaths(setup) {
  return Object.values(setup ?? {})
    .filter((h) => h.source === 'custom' && h.path)
    .map((h) => h.path);
}

/** The fixed reviewers per class (config().reviewers); an invalid value gives the plugin's defaults. */
const DEFAULT_REVIEWERS = Object.freeze({ D: ['reviewer'], 'D+': ['reviewer', 'reviewer-security'] });
/** REVIEW-RAISEPATHS-1: narrow security/contract paths that lift class K to reviewer + reviewer-security. */
const RAISE_SECURITY_PATTERNS = Object.freeze([
  '**/hook-*.mjs',
  'hook-*.mjs',
  '**/*guard*',
  '*guard*',
  '**/approval/**',
  'approval/**',
  '**/auth/**',
  'auth/**',
  '**/rls/**',
  'rls/**',
  '**/migrations/**',
  'migrations/**',
]);
const LARGE_BATCH_FILES = 8;
/** A picture is no code: its name is no security path, and it is nothing to review in a large batch. An SVG can hold a script. */
const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const AUDIT_SECURITY_ID = /(?:^|[-_])(?:aud|audits?|sec|security|guards?|hooks?|perms?|permissions?)(?:[-_]|$)/i;
/** The ids of everything packed or folded into the task (merged_from), also in a packed pack the queue still has. */
function packedIds(o, queue) {
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks : [];
  const ids = new Set();
  const left = [o];
  while (left.length)
    for (const id of list(left.pop()?.merged_from)) {
      if (ids.has(id)) continue;
      ids.add(id);
      left.push(tasks.find((t) => t?.id === id));
    }
  return [...ids];
}
function fixedSetup(config) {
  const r = config?.reviewers;
  return isObject(r) ? r : DEFAULT_REVIEWERS;
}
function fixedFor(config, cls) {
  return list(fixedSetup(config)[cls]);
}

/**
 * Why a helper runs for a task: the conditions that hit, in plain text. Empty list = it does not run (also when it is
 * off: `ignoreEnabled` checks the conditions only, for "would run" in the views).
 * @param {object} h a helper from helperSetup
 * @param {object} o the task (class, labels, plan)
 * @param {{ changedPaths?: string[], missionText?: string|null, ignoreEnabled?: boolean, missingControls?: string[] }} [c]
 */
function helperReasons(h, o, { changedPaths = [], missionText = null, ignoreEnabled = false, missingControls = [] } = {}) {
  if (!h || (!h.enabled && !ignoreEnabled)) return [];
  // An intake helper (the triage) runs before the start, never as a reviewer (lib/queueTriage.js has its rule).
  if (h.phase === 'intake') return [];
  const why = [];
  if (h.classes.includes(String(o?.class))) why.push(`class ${o.class}`);
  const labels = Array.isArray(o?.labels) ? o.labels : [];
  const label = h.labels.find((l) => labels.includes(l));
  if (label) why.push(`label ${label}`);
  const files = list(changedPaths);
  if (h.paths.length) {
    const hit = files.find((f) => matchesAny(f, h.paths));
    if (hit) why.push(`changes ${norm(hit)}`);
  }
  if (h.mostlyPaths.length && files.length) {
    const n = files.filter((f) => matchesAny(f, h.mostlyPaths)).length;
    if (n * 2 > files.length) why.push(`${n} of ${files.length} changed files match`);
  }
  if (h.plan && o?.plan) why.push(`plan ${o.plan}`);
  if (missingControls.length && h.whenControlsMissing.includes(String(o?.class))) why.push(missingControls.join(', '));
  if (h.minMissionItems && missionText != null) {
    const n = missionItems(missionText);
    if (n >= h.minMissionItems) why.push(`${n} numbered points in the mission`);
  }
  return why;
}

/** This reviewer stops the merge after all, whatever its step says (reviewersForTask `blocks`). */
const makeBlock = (row) => delete row.blocks;

/** What a step of a task type can ask for before it runs: the same conditions as a helper's. */
const STEP_CONDITIONS = ['labels', 'paths', 'mostlyPaths'];

/**
 * TYPE-REVIEW-1: the reviewers a task's type sets for this round, instead of those of its class, or null: it sets none, or
 * none of its steps can be used. A step whose condition does not hold is left out in silence; one that is wrong gives a
 * line in `notes`. The roles are the reviewers the queue knows, a custom one only as the owner approved its file.
 * @returns {{ type: string, steps: object[], rows: object[] }|null}
 */
function typedReviewers(o, { config, queue, setup, round, changedPaths, notes }) {
  const TT = require('./taskTypes.js');
  const set = TT.reviewsOf(o, { cfg: config, queue: queue ?? undefined, round, lines: notes });
  if (!set) return null;
  const known = knownReviewers(config, queue);
  const rows = new Map();
  let usable = 0;
  for (const step of set.steps) {
    const { role, client, model, effort, blocks } = step;
    if (!known.includes(role) || neverChosen(setup, role) || phaseOf(role) === 'intake') {
      notes.push(`its review ${role} is left out: ${known.includes(role) ? 'it is not approved, or it does not review deliveries' : 'there is no such reviewer here'} (ravenseat helpers)`);
      continue;
    }
    usable += 1;
    const when = cleanHelper(step);
    const why = helperReasons(when, o, { changedPaths, ignoreEnabled: true });
    if (!why.length && STEP_CONDITIONS.some((k) => when[k].length)) continue;
    if (rows.has(TT.stepKey(step))) {
      notes.push(`it has the review ${TT.stepKey(step)} more than once for this task, so only the first one runs`);
      continue;
    }
    rows.set(TT.stepKey(step), {
      type: role, ...(step.name ? { name: step.name } : {}), fixed: true, step: true, reasons: [`task type ${set.type}${step.name ? `, step ${step.name}` : ''}`, ...why],
      ...(client ? { client } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      ...(blocks === false ? { blocks } : {}), ...(setup[role]?.source === 'custom' ? { custom: true } : {}),
    });
  }
  if (usable || !set.steps.length) return { type: set.type, steps: set.steps, rows: [...rows.values()] };
  notes.push(`none of its reviews can be used, so the reviewers of class ${o?.class} come`);
  return null;
}

/**
 * THE reviewers for a task: the fixed ones for its class (or those its type sets) first, then the helpers that are on and
 * hit, each once. `blocks: false` on one: its step does not stop the merge. A security path or fix, or a signal, takes that
 * away again, and brings reviewer-security in whatever the type says.
 * @param {object} o the task
 * A custom helper is never chosen without a valid approval for its file as it is now (`hashes`, see helperSetup), not
 * even when the config says enabled or lists it as a fixed reviewer for the class. `custom: true` on a reviewer means
 * the agent lives in the project's .claude/agents/ (started by its bare name).
 * @param {object} o the task
 * @param {{ config: object, queue?: object|null, changedPaths?: string[], missionText?: string|null,
 *   hashes?: Record<string, string|null>|null, missingControls?: string[], tested?: boolean }} c tested: this delivery's
 *   quick gate really ran tests green (controls.js lightReviewReasons gave an empty list), for review.classK;
 *   blockedAsked: a list this fills with { type, reason } for each reviewer a security path, a signal or the drift check
 *   asked for that is never chosen (blockedReviewerLine names them); round: the review round, whose steps are kept once it
 *   has started; typed: an object this fills with { type, steps } when the reviewers are the type's; notes: a list this
 *   fills with what is said about the type's reviews, without its name
 * @returns {{ type: string, name?: string, fixed: boolean, reasons: string[], custom?: boolean, step?: boolean, blocks?: false, client?: string, model?: string, effort?: string }[]}
 */
function reviewersForTask(o, { config, queue = null, changedPaths = [], missionText = null, hashes = null, missingControls = [], diff = null, tested = false, blockedAsked = [], round = null, typed = {}, notes = [] }) {
  const setup = helperSetup(config, queue, { hashes });
  const blocked = (type) => neverChosen(setup, type);
  const own = typedReviewers(o, { config, queue, setup, round, changedPaths, notes });
  if (own) Object.assign(typed, { type: own.type, steps: own.steps });
  // Also a type with no usable step: it was to choose, so the security paths below count although the class decides.
  const byType = Boolean(own) || require('./taskTypes.js').setsReviews(o, { cfg: config, queue: queue ?? undefined, round });
  const out = own?.rows ?? fixedFor(config, o?.class)
    .filter((type) => !blocked(type))
    .map((type) => ({ type, fixed: true, reasons: [`class ${o?.class}`], ...(setup[type]?.source === 'custom' ? { custom: true } : {}) }));
  for (const [type, h] of Object.entries(setup)) {
    if (blocked(type)) continue;
    const reasons = helperReasons(h, o, { changedPaths, missionText, missingControls });
    if (!reasons.length) continue;
    const there = out.find((x) => x.type === type);
    if (there) there.reasons.push(...reasons.filter((r) => !there.reasons.includes(r)));
    else out.push({ type, fixed: false, reasons, ...(h.source === 'custom' ? { custom: true } : {}) });
  }
  let needsSecurity = false; // a security path or fix: review.classK off never takes that review away
  // REVIEW-RAISEPATHS-1: narrow security/contract paths or audit/security fixes lift class K/U to reviewer +
  // reviewer-security (avoids broad recoil on plain scripts/ or package.json; tests are excluded). REVIEW-MIX-1: a large
  // packed batch alone lifts reviewer only. The pack's own id does not say what is in it, so an audit or security fix
  // among its parts still lifts both, in a small pack too (the parts' labels are on the pack already, logic/batch.js and
  // foldParts.js). TYPE-REVIEW-1: on every class when a type chose the reviewers, since it can leave the security one out;
  // then a protected path brings reviewer-security too, tests and pictures on the project's list as well.
  const light = o?.class === 'K' || o?.class === 'U';
  if (light || byType) {
    const RS = require('./reviewSignals.js');
    const prodPaths = list(changedPaths).filter((p) => !RS.isTestPath(p));
    const readPaths = prodPaths.filter((p) => !PICTURE.test(p));
    const secHit = readPaths.find((p) => matchesAny(p, RAISE_SECURITY_PATTERNS));
    const largeBatch = light && Array.isArray(o?.merged_from) && o.merged_from.length >= 2 && readPaths.length >= LARGE_BATCH_FILES;
    const auditFix =
      prodPaths.length > 0 &&
      (AUDIT_SECURITY_ID.test(String(o?.id ?? '')) ||
        packedIds(o, queue).some((id) => AUDIT_SECURITY_ID.test(id)) ||
        (Array.isArray(o?.labels) && o.labels.some((l) => /^(?:security|audit)$/i.test(String(l)))));
    const batchReasons = largeBatch ? [`large batch (${o.merged_from.length} tasks, ${readPaths.length} files)`] : [];
    const securityReasons = [...(secHit ? [`security path ${norm(secHit)}`] : []), ...(auditFix ? ['audit/security fix'] : [])];
    const guarded = byType ? require('./gateClass.js').protectedHit(list(changedPaths), config?.protectedPaths) : null;
    const guardReasons = guarded ? [`protected path ${norm(guarded.path)}`] : [];
    needsSecurity = securityReasons.length > 0 || guardReasons.length > 0;
    for (const [type, reasons] of [
      ['reviewer', [...securityReasons, ...batchReasons]],
      ['reviewer-security', [...securityReasons, ...guardReasons]],
    ]) {
      if (blocked(type)) blockedAsked.push(...reasons.map((reason) => ({ type, reason })));
      if (!reasons.length || blocked(type)) continue;
      const there = out.find((x) => x.type === type);
      if (there) {
        there.reasons.push(...reasons.filter((r) => !there.reasons.includes(r)));
        if (type === 'reviewer-security' || securityReasons.length) makeBlock(there);
      } else out.push({ type, fixed: false, raised: true, reasons: [...reasons] });
    }
  }
  // The review signals (lib/reviewSignals.js): what the diff ADDS can lift a reviewer in (sign-in flow, a secret, a URL
  // built from data, raw HTML). Only with the diff; the class stays the floor, a signal never removes a reviewer.
  const asked = new Set(needsSecurity ? ['reviewer-security'] : []);
  if (diff != null) {
    for (const hit of require('./reviewSignals.js').signalHits({ config, changedPaths, diff })) {
      asked.add(hit.reviewer);
      if (blocked(hit.reviewer)) {
        blockedAsked.push({ type: hit.reviewer, reason: hit.reason });
        continue;
      }
      const there = out.find((x) => x.type === hit.reviewer);
      if (there) {
        there.signal = true;
        makeBlock(there);
        if (!there.reasons.includes(hit.reason)) there.reasons.push(hit.reason);
      } else out.push({ type: hit.reviewer, fixed: false, signal: true, reasons: [hit.reason] });
    }
    // V6 (lib/scopeNotes.js driftGapReason, opt-in scopeNotes.driftGap, off by default): far more of the change outside
    // the task's files than in them lifts reviewer-gap in, which compares the delivery with the mission point by point.
    const SN = require('./scopeNotes.js');
    const setupSN = SN.setupOf(config);
    const reason = setupSN.driftGap
      ? SN.driftGapReason(SN.driftFacts(changedPaths, o, { migrations: config?.migrations ?? null, added: SN.addedPaths?.(diff) }), setupSN)
      : null;
    if (reason && blocked('reviewer-gap')) blockedAsked.push({ type: 'reviewer-gap', reason });
    else if (reason) {
      const there = out.find((x) => x.type === 'reviewer-gap');
      if (there) {
        if (!there.reasons.includes(reason)) there.reasons.push(reason);
      } else out.push({ type: 'reviewer-gap', fixed: false, drift: true, reasons: [reason] });
    }
  }
  // After everything that can lift `reviewer` in: when it runs, it answers the acceptance criteria.
  addCriteriaReviewer(out, o, { config, queue, hashes });
  // review.classK off: a K delivery whose quick gate really ran tests green goes without its reviewers, but never without
  // the ones a signal or a security path asks for. If one of those cannot run, or the diff is unknown, all of them come.
  // Reviewers a type chose are asked for by name, so they stay.
  if (!own && o?.class === 'K' && config?.review?.classK === false && tested && !missingControls.length && diff != null) {
    const kept = out.filter((x) => asked.has(x.type));
    if (kept.length === asked.size) return kept;
  }
  return out;
}

/** The line receive prints when review.classK off let a tested K delivery go without a reviewer. */
const noReviewerLine = (tests) => `No reviewer: class K, lint and ${tests} test${tests === 1 ? '' : 's'} passed (review.classK off).`;

/**
 * The line receive prints for reviewers that were asked for but cannot run (reviewersForTask blockedAsked), or null: each
 * one with what asked for it, then why it is blocked and what to do. Never "no reviewer", which reads as none needed.
 * @param {{ type: string, reason: string }[]} blockedAsked @param {object} setup helperSetup
 */
function blockedReviewerLine(blockedAsked, setup) {
  const names = [...new Set(blockedAsked.map((x) => x.type))];
  if (!names.length) return null;
  const reasons = (type) => [...new Set(blockedAsked.filter((x) => x.type === type).map((x) => x.reason))].join(', ');
  const why = (type) => enableBlock(type, setup?.[type]) ?? `${type} works at intake, never as a reviewer.`;
  return `REVIEWER BLOCKED: asked for but not started: ${names.map((t) => `${t} (${reasons(t)})`).join('; ')}. ${names.map(why).join(' ')}`;
}

/**
 * DR-3: acceptance criteria lift a helper with `acceptance` in (reviewer-gap by default, helpers.reviewer-gap.acceptance),
 * also while it is off: the owner opted in per task by writing the criteria, so the cost follows the owner's intent. The
 * criteria of its folded parts count too, the same parts the gap prompt lists. On every class `reviewer` answers them when it
 * is on the list (results.js mainChecksCriteria), so they start the helper only without it, and one that is there for the
 * criteria alone goes. Changes `list` in place; receive asks again after a plugin changed it (keepCriteriaAnswered).
 */
function addCriteriaReviewer(list, o, { config, queue = null, hashes = null }) {
  const { acceptanceList, partCriteria } = require('./doneCheck.js');
  const inParts = partCriteria(o, queue).reduce((n, p) => n + p.list.length, 0);
  const criteria = acceptanceList(o).length + inParts;
  if (!criteria) return;
  const answered = require('./logic/results.js').mainChecksCriteria(o, list.filter((x) => x.blocks !== false).map((x) => x.type)); // one that does not block settles no criterion
  if (answered) for (let i = list.length - 1; i >= 0; i--) if (list[i].acceptance) list.splice(i, 1);
  const reason = `acceptance: ${criteria} ${criteria === 1 ? 'criterion' : 'criteria'}${inParts ? ` (${inParts} in folded parts)` : ''}`;
  const setup = helperSetup(config, queue, { hashes });
  for (const [type, h] of Object.entries(setup)) {
    if (!h.acceptance || neverChosen(setup, type)) continue;
    const there = list.find((x) => x.type === type);
    if (there) {
      if (!there.reasons.includes(reason)) there.reasons.push(reason);
    } else if (!answered) list.push({ type, fixed: false, acceptance: true, reasons: [reason], ...(h.source === 'custom' ? { custom: true } : {}) });
  }
}

/**
 * The criteria after a plugin changed the reviewers: addCriteriaReviewer on its `list`, when Ravenseat's own list
 * (`standard`) had someone to answer them. With nobody there (review.classK off) the plugin's list stays as it is.
 */
function keepCriteriaAnswered(list, standard, o, ctx) {
  if (standard.some((x) => x.type === 'reviewer' || x.type === 'reviewer-gap' || x.acceptance)) addCriteriaReviewer(list, o, ctx);
}

/**
 * All reviewer types the queue knows: the fixed ones in every class and every helper (on or off, so earlier runs of a
 * helper that is now off are still counted), also the custom helpers registered in queue.json when `queue` is given.
 * Used by the cost per task and the read guard.
 */
function allReviewerTypes(config, queue = null) {
  const out = [];
  const add = (t) => {
    if (t && !out.includes(t)) out.push(t);
  };
  for (const l of Object.values(fixedSetup(config))) for (const t of list(l)) add(t);
  for (const t of Object.keys(isObject(config?.helpers) ? config.helpers : {})) if (NAME.test(t)) add(t);
  for (const [t, r] of Object.entries(isObject(queue?.helpers) ? queue.helpers : {}))
    if (NAME.test(t) && isRegistered(r)) add(t);
  return out;
}

/** Every reviewer a step of a task type can name: those above, and the shipped ones a project has taken off its lists. */
const knownReviewers = (config, queue = null) => [...Object.values(DEFAULT_REVIEWERS).flat(), ...Object.keys(CATALOG), ...allReviewerTypes(config, queue)];

/** A custom helper the owner has not approved as it is now, or one that works at intake: nothing chooses it as a reviewer. */
const neverChosen = (setup, type) => (setup[type]?.source === 'custom' && setup[type].review !== 'approved') || setup[type]?.phase === 'intake';

/** The names on the list and every one the queue knows, also those that are never chosen. */
const everyName = (reviewers, config, queue) => [...new Set([...reviewers.map((x) => x.type), ...allReviewerTypes(config, queue)])];

/** The names a plugin is told it can use (PLUGIN-DECIDE-2): each one can be added, or is on the list and can be removed. */
function reviewerNames(reviewers, { config, queue = null, hashes = null }) {
  const setup = helperSetup(config, queue, { hashes });
  return everyName(reviewers, config, queue).filter((t) => !neverChosen(setup, t));
}

/**
 * Those of the reviewers the merge gate waits for (reviewItems.js reviewGate): not reviewer-light. `advisory`: the list of
 * the task's own review (gateOf), when its type says which ones block.
 */
const gateWaitsFor = (types, advisory) => require('./reviewItems.js').reviewGate({ required: types, since: null, reports: [], ...(advisory ? { advisory } : {}) }).missing;

/**
 * reviewersForTask's list with what a plugin added and removed (PLUGIN-DECIDE-2): first out, then in, so a name in both
 * stays. One unknown name, or a helper that is never chosen (reviewersForTask), and the whole answer is dropped.
 * @param {object[]} reviewers @param {{ add: string[], remove: string[] }} answer
 * @param {{ by: string, config: object, queue?: object|null, hashes?: object|null }} c
 * @returns {{ list: object[], added: string[], removed: string[] }|{ error: string }}
 */
function withPluginChoice(reviewers, { add, remove }, { by, config, queue = null, hashes = null }) {
  const setup = helperSetup(config, queue, { hashes });
  const known = everyName(reviewers, config, queue);
  const shown = (t) => `"${require('./pluginManifest.js').clean(t).slice(0, 60)}"`;
  const unknown = [...add, ...remove].find((t) => !known.includes(t));
  if (unknown !== undefined) return { error: `${shown(unknown)} is not a reviewer here` };
  const off = add.find((t) => neverChosen(setup, t));
  if (off !== undefined) return { error: setup[off].phase === 'intake' ? `${shown(off)} does not review deliveries` : `${shown(off)} is not approved (ravenseat helpers)` };
  const there = reviewers.map((x) => x.type);
  const removed = [...new Set(remove)].filter((t) => there.includes(t) && !add.includes(t));
  const added = [...new Set(add)].filter((t) => !there.includes(t));
  const row = (type) => ({ type, fixed: false, plugin: by, reasons: [`the plugin ${by}`], ...(setup[type]?.source === 'custom' ? { custom: true } : {}) });
  return { list: [...reviewers.filter((x) => !removed.includes(x.type)), ...added.map(row)], added, removed };
}

/**
 * Whether an agent reviewed what is merged. When a plugin or a task type chose the reviewers (review_choice, review_steps),
 * findings of an earlier round say nothing: a reviewer the merge gate waits for must have reported on the merged commit itself
 * (its review binding), also for a PARTIAL delivery. Without such a choice any findings count, as before.
 * @param {object} o the task @param {string[]} findings tracks.mjs reviewerFindingsLines
 * @param {{ tip?: string|null, reports?: () => object[] }} [c] tip: the branch tip that is merged; reports: tracks.mjs
 *   reviewReportsFor, read only when a plugin or a type chose
 */
function agentReviewed(o, findings, { tip = null, reports = () => [] } = {}) {
  const RI = require('./reviewItems.js');
  if (RI.nobodyLine(o)) return false; // its type asked for nobody: the findings are of an earlier round
  if (!o?.review_choice && !o?.review_steps?.length) return findings.length > 0;
  if (o.review_choice?.none || !tip) return false;
  const { advisory } = RI.gateOf(o);
  return reports().some((r) => r?.report && !r.incomplete && r.bound?.sha === tip && gateWaitsFor([r.type], advisory).length > 0);
}

/** The classes where a helper is also a fixed reviewer (then the switch does not stop it there). */
function fixedClasses(config, name) {
  return Object.entries(fixedSetup(config))
    .filter(([, l]) => list(l).includes(name))
    .map(([k]) => k);
}

/**
 * When the helper runs, in plain text: "class U · label bug", "files under docs/ or *.md are most of the diff". An
 * intake helper (the triage) has its rule in `triage` of queue.config.json: `config` gives it (lib/queueTriage.js).
 */
function conditionText(h, config = null) {
  if (h.phase === 'intake') {
    const T = require('./queueTriage.js');
    return T.whenText(T.ruleSetup(config));
  }
  const parts = [];
  if (h.classes.length) parts.push(`class ${h.classes.join(', ')}`);
  if (h.labels.length) parts.push(`label ${h.labels.join(', ')}`);
  if (h.paths.length) parts.push(`changes ${h.paths.join(', ')}`);
  if (h.mostlyPaths.length) parts.push(`most changed files match ${h.mostlyPaths.join(', ')}`);
  if (h.whenControlsMissing?.length) parts.push(`class ${h.whenControlsMissing.join(', ')} when the project has no CI config or no gates`);
  if (h.plan) parts.push('the task has a plan entry');
  if (h.minMissionItems) parts.push(`the mission has ${h.minMissionItems} or more numbered points`);
  // DR-3: the acceptance lift also works while the helper is off, so it is said apart.
  const also = h.acceptance ? ' Also, even while off: a task with acceptance criteria (only when the main reviewer does not run).' : '';
  if (!parts.length) return also ? `When:${also}` : 'When: no condition set, so it never runs.';
  return `When: ${parts.join(' or ')}.${also}`;
}

const round = (x, d = 2) => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const numbers = (xs) => xs.map(Number).filter((x) => Number.isFinite(x));
const stat = (xs, d) => {
  const v = numbers(xs);
  return v.length ? { n: v.length, median: round(median(v), d), sum: round(v.reduce((s, x) => s + x, 0), d) } : null;
};

/**
 * The measurement per helper over the finished tasks (cost.agents, saved at `set done` and `cost measure`): runs,
 * median and sum of minutes, tokens and USD, the share of the task cost it added (its USD over the total USD of the
 * tasks it ran on), and the findings from its FINDINGS lines. Tasks measured before this field existed have no minutes,
 * tokens or findings per agent; they count as runs and USD only.
 * @param {object} queue
 * @param {string[]} names the helpers to measure
 * @param {{ since?: string|null }} [o]
 * @returns {Record<string, { runs: number, tasks: number, minutes: object|null, tokens: object|null, usd: object|null,
 *   sharePct: number|null, findings: { H: number, M: number, L: number, reviewed: number, perRun: number|null } }>}
 */
function helperStatistics(queue, names, { since = null } = {}) {
  const done = (queue?.tasks ?? [])
    .filter((o) => o.status === 'done' && o.cost && Array.isArray(o.cost.agents))
    .filter((o) => !since || Date.parse(o.done ?? o.cost.measured) >= Date.parse(since));
  const out = {};
  for (const name of names) {
    const runs = [];
    let taskUsd = 0;
    let tasks = 0;
    for (const o of done) {
      const mine = o.cost.agents.filter((a) => a?.type === name);
      if (!mine.length) continue;
      tasks++;
      taskUsd += Number(o.cost.usd) || 0;
      runs.push(...mine);
    }
    const usd = stat(
      runs.map((a) => a.usd),
      2,
    );
    const withFindings = runs.filter((a) => isObject(a.findings));
    const f = { H: 0, M: 0, L: 0, reviewed: withFindings.length, perRun: null };
    for (const a of withFindings) for (const k of ['H', 'M', 'L']) f[k] += Number(a.findings[k]) || 0;
    if (f.reviewed) f.perRun = round((f.H + f.M + f.L) / f.reviewed, 1);
    out[name] = {
      runs: runs.length,
      tasks,
      minutes: stat(
        runs.map((a) => a.minutes),
        1,
      ),
      tokens: stat(
        runs.map((a) => a.tokens),
        0,
      ),
      usd,
      sharePct: usd && taskUsd > 0 ? round((usd.sum / taskUsd) * 100, 1) : null,
      findings: f,
    };
  }
  return out;
}

const EMPTY = 'No runs yet';

/** "1.2M" / "850k" / "900" tokens. */
function tokenText(n) {
  if (n == null) return '?';
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

/** The verdicts of the triage helper in one part ("verdicts ready=3 done=1 stale=0 adjust=2, 1 run(s) stopped"). */
function verdictText(v) {
  return `verdicts ready=${v.ready} done=${v.done} stale=${v.stale} adjust=${v.adjust}${v.saved ? ` (${v.saved} track run(s) stopped)` : ''}`;
}

/** The measurement in one line ("No runs yet" when the helper has none). */
function measurementText(s) {
  if (s?.verdicts?.total && !s.runs) return `${verdictText(s.verdicts)} · cost measured at set done`;
  if (!s || !s.runs) return EMPTY;
  const parts = [`${s.runs} run(s) on ${s.tasks} task(s)`];
  if (s.minutes) parts.push(`${s.minutes.median} min median, ${s.minutes.sum} min total`);
  if (s.tokens) parts.push(`${tokenText(s.tokens.median)} tokens median, ${tokenText(s.tokens.sum)} total`);
  if (s.usd) parts.push(`$${s.usd.median} median, $${s.usd.sum} total`);
  if (s.sharePct != null) parts.push(`${s.sharePct} % of the task cost`);
  if (s.verdicts) parts.push(verdictText(s.verdicts));
  else
    parts.push(
      s.findings.reviewed
        ? `findings H=${s.findings.H} M=${s.findings.M} L=${s.findings.L} (${s.findings.perRun} per run)`
        : 'no FINDINGS lines measured',
    );
  return parts.join(' · ');
}

/**
 * The rows for the board tab and `ravenseat helpers`: one per helper, with the switch, the condition text, the classes where
 * it is also fixed, and the measurement. A custom helper also has its review state (`review`, `reviewText`), who
 * approved it and when, the last scan (level and counts) and `canEnable` (approved for the file as it is now).
 * @param {object} config
 * @param {object} queue
 * @param {{ hashes?: Record<string, string|null>|null }} [o] the current sha256 per custom helper (helperFiles.js)
 */
function helperRows(config, queue, { hashes = null } = {}) {
  const setup = helperSetup(config, queue, { hashes });
  const names = Object.keys(setup);
  const st = helperStatistics(queue, names);
  // The triage helper answers with a verdict, not a FINDINGS line: its counts come from the tasks' triage log.
  for (const name of names)
    if (setup[name].phase === 'intake') st[name].verdicts = require('./queueTriage.js').verdictStatistics(queue);
  return names.map((name) => {
    const h = setup[name];
    const custom = h.source === 'custom';
    return {
      name,
      title: h.title,
      text: h.text,
      source: h.source,
      path: h.path,
      sha256: h.sha256,
      // The triage is also off in lite mode until it is switched on in the queue (queueTriage.triageSetup).
      enabled: h.phase === 'intake' ? require('./queueTriage.js').triageSetup(config, queue).on : h.enabled,
      phase: h.phase,
      switchedInQueue: h.switchedInQueue,
      when: conditionText(h, config),
      fixedIn: fixedClasses(config, name),
      stats: st[name],
      measurement: measurementText(st[name]),
      review: h.review,
      reviewText: custom ? REVIEW_TEXT[h.review] ?? h.review : null,
      canEnable: !custom || h.review === 'approved',
      approvedBy: h.approvedBy,
      approvedAt: h.approvedAt,
      addedAt: h.addedAt,
      scan: h.scan ? { level: h.scan.level, red: h.scan.red, yellow: h.scan.yellow, at: h.scan.at, current: h.scan.sha256 === h.currentSha256 } : null,
    };
  });
}

/** Why a custom helper cannot be switched on, in one sentence with what to do (null when it can). */
function enableBlock(name, h) {
  if (!h || h.source !== 'custom' || h.review === 'approved') return null;
  const how = `have Claude review it (ravenseat helpers scan ${name}, then read the file), then ravenseat helpers approve ${name}`;
  if (h.review === 'changed') return `${name} changed since approval: ${how}.`;
  if (h.review === 'missing') return `${name}: the agent file ${h.path ?? '(no path)'} is missing.`;
  if (h.review === 'unverified') return `${name}: the agent file could not be checked against its approval.`;
  return `${name} needs review before it can be on: ${how}.`;
}

/**
 * Validates `ravenseat helpers on|off <agent>`: the helper must be in the setup, and a custom helper can only be switched on
 * when it is approved for the file as it is now. `setup` = helperSetup(config, queue, { hashes }); without it the
 * config's helpers only, and no custom helper can be switched on (nothing verified).
 */
function parseSwitch(mode, name, config, setup = null) {
  if (mode !== 'on' && mode !== 'off') return { error: 'use: ravenseat helpers on|off <agent>' };
  const n = String(name ?? '');
  if (!NAME.test(n)) return { error: `invalid agent name "${n}"` };
  const s = setup ?? helperSetup(config, null);
  const known = Object.keys(s);
  if (!known.includes(n))
    return {
      error: `${n} is not a helper (known: ${known.join(', ') || 'none'}; add it under helpers in queue.config.json, or ravenseat helpers add <file.md>)`,
    };
  if (mode === 'on') {
    const block = enableBlock(n, s[n]);
    if (block) return { error: block };
  }
  return { name: n, enabled: mode === 'on' };
}

/**
 * Agent names a custom helper can never take: Claude Code's own agents, the agents the plugin ships, and the fixed
 * reviewers. A custom file with one of these names would shadow (or be shadowed by) the real one.
 */
const RESERVED = Object.freeze([
  'general-purpose',
  'explore',
  'plan',
  'statusline-setup',
  'output-style-setup',
  'claude-code-guide',
  'track',
  'track-d',
  'reviewer',
  'reviewer-security',
  ...Object.keys(CATALOG),
]);

/**
 * Validates the name for `ravenseat helpers add`: a valid agent name, not reserved, not a fixed reviewer, not already in the
 * setup (builtin or custom), and no agent file with that name in the project yet.
 * @param {string} name
 * @param {{ config: object, setup: object, fileExists?: boolean, pluginAgents?: string[] }} c
 */
function checkNewName(name, { config, setup, fileExists = false, pluginAgents = [] }) {
  const n = String(name ?? '');
  if (!NAME.test(n)) return { error: `invalid agent name "${n}" (letters, digits and -, at most 64)` };
  const lower = n.toLowerCase();
  const reserved = [...RESERVED, ...list(pluginAgents), ...allReviewerTypes({ reviewers: fixedSetup(config) })];
  if (reserved.some((r) => r.toLowerCase() === lower))
    return { error: `${n} is a builtin agent name; choose another with --name` };
  if (Object.keys(setup ?? {}).some((k) => k.toLowerCase() === lower))
    return { error: `${n} is already a helper (ravenseat helpers remove ${n} first, or choose another --name)` };
  if (fileExists) return { error: `.claude/agents/${n}.md already exists; choose another --name` };
  return { name: n };
}

/** A list flag value: "a,b" and repeated values both work; "none" (or "-") clears the list. */
function splitList(values) {
  const out = list(values)
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  return out.length === 1 && (out[0] === 'none' || out[0] === '-') ? [] : out;
}

/** The project relative path the agent file of a custom helper is copied to (where Claude Code finds project agents). */
const agentFile = (name) => `.claude/agents/${name}.md`;

/**
 * The agent text with `name: <name>` in the frontmatter, so Claude Code starts it under the registered name (the
 * subagent_type is the frontmatter name, not the file name). Everything else is kept byte for byte.
 *
 * WHY the scan's reader (lib/helperScan.js readFrontmatter) and not a regex of its own: a YAML reader also sees
 * `"name": x`, `'name': x`, an escaped key, `!!str name: x`, `? name`, a value on more lines and a frontmatter
 * written as one `{...}` mapping. Inserting a second `name:` next to one of those would leave two names, and the
 * reader could start the agent under the other one. So every name key (also one that differs only in case or
 * `_`/`-`, like the scan's look alike check) is found: the first is replaced by `name: <name>` and the rest are cut.
 * @returns {string|null} null when the text has no frontmatter
 */
function withAgentName(text, name) {
  const src = String(text ?? '');
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  const lines = src.split(/\r?\n/);
  // Lazy: only `helpers add` needs the reader.
  const fm = require('./helperScan.js').readFrontmatter(lines);
  if (!fm.found) return null;
  const isName = (k) => String(k).toLowerCase().replace(/[\s_-]+/g, '') === 'name';
  const names = fm.entries.filter((e) => isName(e.key));
  const set = `name: ${name}`;

  if (!fm.flow) {
    // Block mapping: whole lines. Cut the later ones first so the line numbers of the earlier ones stay right.
    for (const e of names.slice(1).reverse()) lines.splice(e.line - 1, e.last - e.line + 2);
    if (names.length) lines.splice(names[0].line - 1, names[0].last - names[0].line + 2, `${' '.repeat(names[0].col)}${set}`);
    else lines.splice(1, 0, `${' '.repeat(fm.indent)}${set}`);
    return lines.join(nl);
  }

  // One flow mapping: edit by [line, column] places on the text joined with \n, then put the line endings back.
  const joined = lines.join('\n');
  const lineStart = [0];
  for (const l of lines) lineStart.push(lineStart[lineStart.length - 1] + l.length + 1);
  const at = ([l, c]) => lineStart[l] + c;
  const edits = []; // [from, to, insert]
  if (!names.length) {
    edits.push([at(fm.flow) + 1, at(fm.flow) + 1, fm.entries.length ? `${set}, ` : set]);
  } else {
    edits.push([at(names[0].pos.start), at(names[0].pos.end), set]);
    for (const e of names.slice(1)) {
      const { start, end, sep, prev } = e.pos;
      if (sep && joined[at(sep)] === ',') {
        let to = at(sep) + 1;
        while (joined[to] === ' ' || joined[to] === '\t') to++;
        edits.push([at(start), to, '']);
      } else edits.push([at(prev), at(end), '']);
    }
  }
  // Apply from the end; two cuts that touch are merged so no text is cut twice.
  edits.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const e of edits) {
    const last = merged[merged.length - 1];
    if (last && e[0] < last[1] && !e[2] && !last[2]) last[1] = Math.max(last[1], e[1]);
    else merged.push([...e]);
  }
  let outText = joined;
  for (const [from, to, insert] of merged.reverse()) outText = outText.slice(0, from) + insert + outText.slice(to);
  return outText.split('\n').join(nl);
}

module.exports = {
  reviewerNames,
  gateWaitsFor,
  withPluginChoice,
  agentReviewed,
  CATALOG,
  DEFAULT_REVIEWERS,
  EMPTY,
  REVIEW_TEXT,
  RESERVED,
  pathPattern,
  matchesAny,
  missionItems,
  helperSetup,
  helperSource,
  reviewState,
  switchesToTurnOff,
  customPaths,
  fixedFor,
  helperReasons,
  reviewersForTask,
  addCriteriaReviewer,
  keepCriteriaAnswered,
  noReviewerLine,
  blockedReviewerLine,
  allReviewerTypes,
  knownReviewers,
  fixedClasses,
  conditionText,
  helperStatistics,
  measurementText,
  helperRows,
  enableBlock,
  parseSwitch,
  checkNewName,
  splitList,
  agentFile,
  withAgentName,
};
