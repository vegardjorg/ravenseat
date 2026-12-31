// =============================================================
// settingsView.js: what the surfaces read from the settings registry (lib/settingsRegistry.js).
//
// The design is plans/innstillinger-vurdering-2026-11-12.md, steps 4 to 6b:
//   settingsView  every row with its value now, its default for the mode, where it is stored and whether it weakens a
//                 guard, grouped in the sixteen categories (basic rows first, advanced after). In lite, a full-only row
//                 is marked `hidden` (one count line per category shows it is there); a category with nothing for lite
//                 is `fullOnlyCategory` (one closed line). The board's /api/settings and `ravenseat settings` both use it.
//   cliLines      `ravenseat settings` as text (--advanced, --all, --changed, a category), with [needs ...] and
//                 [no effect now: ...] for a row whose parent is off (requiresOf, finding M3).
//   detailLines   `ravenseat settings <key>`: one row in full (value and source, defaults per mode, values, explanation,
//                 protects, requires, weakens, how to change it), finding M1. matchKeys/matchLines list the rows of a key
//                 prefix (`settings learning.`); suggestKeys names the nearest keys for an unknown name.
//   parseValue    a value typed in the CLI or chosen on the board, checked against the row (on/off, a choice, a number).
//   needsConfirm  the rule for the owner's confirmation: the new value weakens the guard (against the default) and is
//                 weaker than the value now. Going back to a stronger value never needs it.
//   warningLines  the CLI's warning, built from the row's protects, whyNot and changes.
//   setJsonText   the shared writer for queue.config.json: changes one key and keeps the rest of the file as written
//                 (order, indentation, one-line lists and `_comment` keys). It generalises liteMode.setModeText.
//   pathOf        the segments of a registry key ("features.<module>.<part>" is the key "<module>.<part>" under features).
//
// Pure functions (no files). Used by: cli/settings.mjs, lib/queueBoard.js, queue-board.mjs.
// Tested in: lib/__tests__/settingsView.test.ts and __tests__/settingsCli.test.ts.
// =============================================================
'use strict';

const R = require('./settingsRegistry.js');
const KK = require('./queueConfig.js');
const L = require('./queueLogic.js');
const GU = require('./guidance.js');
const PR = require('./queueProposals.js');
const MR = require('./modelRouting.js');
const { escapeRe } = require('./escapeRe.js');
// SU-2: the plain words a new user types for each row (money, timeout, database), for the board's search in Settings.
// Text only, kept next to the registry; a row without an entry is still found by its own words.
const KEYWORDS = require('./settings/keywords.json');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The words for where a row is stored (on the board, in the dialog and in the CLI warning). */
const STORE_TEXT = Object.freeze({
  config: 'Saved for the project (queue.config.json, remember to commit)',
  queue: 'Saved only for you (queue.json)',
});

/**
 * The line after a project setting was written (finding #20): "remember to commit" only when git tracks or would
 * track queue.config.json (setup.mjs gitWouldCommit decides). The board and the help keep STORE_TEXT.config.
 * @param {boolean} committable
 */
const configSavedText = (committable) =>
  committable ? STORE_TEXT.config : 'Saved for the project (queue.config.json; git ignores it here, so there is nothing to commit)';

/**
 * The segments of a key: walked through STANDARD, so a key under features keeps its dot ("features.<module>.<part>" gives
 * ["features", "<module>.<part>"]). A key STANDARD does not have (guidance, checksPanel.mode) is split on its dots.
 */
function pathOf(key, standard = KK.STANDARD) {
  const out = [];
  let o = standard;
  let rest = String(key);
  while (rest) {
    if (isObject(o) && Object.hasOwn(o, rest)) {
      out.push(rest);
      return out;
    }
    const parts = rest.split('.');
    let found = false;
    for (let i = 1; i < parts.length && isObject(o); i++) {
      const head = parts.slice(0, i).join('.');
      if (Object.hasOwn(o, head)) {
        out.push(head);
        o = o[head];
        rest = parts.slice(i).join('.');
        found = true;
        break;
      }
    }
    if (!found) return [...out, ...rest.split('.')];
  }
  return out;
}

/** The value at a list of segments, or undefined. */
function getPath(o, segs) {
  let x = o;
  for (const s of segs) {
    if (!isObject(x) || !Object.hasOwn(x, s)) return undefined;
    x = x[s];
  }
  return x;
}

/** A deep copy with the value set at the segments (missing objects are made; the key order of the rest is kept). */
function setPath(o, segs, value) {
  const copy = isObject(o) ? { ...o } : {};
  if (segs.length === 1) {
    copy[segs[0]] = value;
    return copy;
  }
  copy[segs[0]] = setPath(copy[segs[0]], segs.slice(1), value);
  return copy;
}

// ---- Values: now, default, as text ---------------------------------------------------------------

/**
 * The limit's default (the registry's `limits.<name>`): DEFAULT_LIMITS, the project's load limit, or the built-in one.
 * maxReview (JAM-3b) defaults to the queue's maxConcurrent (maxReviewFor), so `queue` is read for it when given.
 */
function limitStandard(name, config, queue) {
  if (Object.hasOwn(L.DEFAULT_LIMITS, name)) return L.DEFAULT_LIMITS[name];
  if (name === 'maxReview') {
    const own = isObject(queue?.limits) && Object.hasOwn(queue.limits, 'maxConcurrent') ? queue.limits.maxConcurrent : undefined;
    return own ?? L.DEFAULT_LIMITS.maxConcurrent;
  }
  if (name === 'minFreeMemoryPct') return config?.loadGuard?.minFreeMemoryPct ?? null;
  // The config's line, or the built-in default (lib/loadSlots.js), never QUEUE_LOAD_ADAPTIVE (env left out).
  if (name === 'allSlotsFreeMemoryPct') return require('./loadSlots.js').settingsFrom(config?.loadGuard ?? {}, {}).allSlotsFreeMemoryPct;
  if (name === 'parallelThreshold') return require('./queueDiagnose.js').DEFAULT_THRESHOLD;
  if (name === 'silentMin') return L.SILENT_DEFAULT_MIN;
  if (name === 'noAgentMin') return L.NO_AGENT_GRACE_MIN;
  if (name === 'spinMin') return require('./trackSpin.js').SPIN_DEFAULT_MIN;
  // SLOT-FREE-1: not set means on (lib/logic/guards.js reads `!== false`); without it the board's Reset had no default.
  if (name === 'reviewTakesSlot') return true;
  return undefined;
}

/** The default of a row for the mode (defaultByMode first, then STANDARD or the queue.json default). */
function standardOf(row, { config, mode = 'full', queue } = {}) {
  if (row.defaultByMode && Object.hasOwn(row.defaultByMode, mode)) return row.defaultByMode[mode];
  if (row.key.startsWith('limits.')) return limitStandard(row.key.slice('limits.'.length), config, queue);
  if (row.key === 'guidance') return 'guided';
  if (row.key === 'checksPanel.mode') return true;
  if (row.key === 'checksPanel.marker') return true;
  // No helper is switched on by default (valueOf reads a missing helpers as {}), so a new project shows no change here.
  if (row.key === 'helpers') return {};
  if (row.key === REVIEW_AGENTS_KEY) return require('./advReview.js').reviewAgentsOf({}); // none chosen
  if (MR.classRoute(row.key)) return null; // no class value: the client's default model, the class's default effort
  return getPath(KK.STANDARD, pathOf(row.key));
}

/** The value in force now, read from the store the row names (and for the queue.json switches, as the queue reads it). */
function valueOf(row, { config, queue }) {
  const q = queue ?? {};
  if (row.key.startsWith('limits.')) {
    const name = row.key.slice('limits.'.length);
    const own = isObject(q.limits) && Object.hasOwn(q.limits, name) ? q.limits[name] : undefined;
    return own === undefined ? limitStandard(name, config, q) : own;
  }
  if (row.key === 'guidance') return GU.modeOf(q);
  if (row.key === 'checksPanel.mode') return GU.checksPanelOn(q);
  if (row.key === 'checksPanel.marker') return q.checksPanel?.marker !== false;
  if (row.key.startsWith('proposals.autoAccept.'))
    return PR.rulesFor(config?.proposals?.autoAccept, q)[row.key.slice('proposals.autoAccept.'.length)];
  if (row.key === 'helpers') return isObject(q.helpers) ? q.helpers : {};
  if (row.key === REVIEW_AGENTS_KEY) {
    // One agent with a model or an effort of its own stands in clientRoutes, and comes before the list.
    const AR = require('./advReview.js');
    const { agents } = AR.settingsOf(config);
    return agents.length ? agents : AR.reviewAgentsOf(config);
  }
  // B7-SETTINGS-PRUNE-PERMS (audit 1.6): the permission switches are stored per person in queue.json, over the project's
  // file field by field (the same merge as lib/permissionSync.js switchesFor). With the master off no rule is written,
  // so every sub-row is off too.
  if (row.key.startsWith('permissions.')) {
    const field = row.key.slice('permissions.'.length);
    const sw = { ...(isObject(config?.permissions) ? config.permissions : {}), ...(isObject(q.permissions) ? q.permissions : {}) };
    if (field !== 'enabled' && sw.enabled === false) return false;
    return Object.hasOwn(sw, field) ? sw[field] : getPath(config, pathOf(row.key));
  }
  // A task class's model or effort: what a start would use, so an entry { model, effort } is read too.
  const route = MR.classRoute(row.key);
  if (route) return (route.field === 'byClass' ? MR.resolveClassModel : MR.resolveClassEffort)(route.cls, config?.models);
  return getPath(config, pathOf(row.key));
}

/**
 * MODEL-CLASS-SET-1: the warning after a class's model name that Claude Code does not take, or "". The name is still
 * saved, since other clients take free names; only the Claude start drops it (lib/clients/claude/index.js dispatch). It
 * is part of the value's text, so the line `settings set` prints, the board's answer and doctor all carry it.
 */
function classModelWarning(cls, model) {
  if (typeof model !== 'string' || L.AGENT_MODELS.includes(model)) return '';
  return ` (WARNING: Claude Code does not take this model name, so class ${cls} runs on the default model for Claude; it takes ${L.AGENT_MODELS.join(', ')})`;
}

/** A value as short text: on/off, none, a short list, or "(in the file)" for an object. */
function valueText(row, v) {
  if (row.key.startsWith('limits.')) return L.limitText(row.key.slice('limits.'.length), v);
  if (row.key === 'helpers') return '(Helper agents tab)';
  // With no agent chosen the review is not off: another provider than the builder reads the code (lib/advReview.js readerFor).
  if (row.key === REVIEW_AGENTS_KEY && Array.isArray(v) && !v.length) return require('./routeTable.js').OTHER_PROVIDER;
  const route = MR.classRoute(row.key);
  if (route?.field === 'byClass' && v != null) return `${v}${classModelWarning(route.cls, v)}`;
  if (v === true) return 'on';
  if (v === false) return 'off';
  if (v == null || (v === '' && row.key === 'approvals.overrideWord')) return 'none';
  if (Array.isArray(v)) {
    if (!v.length) return 'none';
    const joined = v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ');
    return joined.length <= 40 ? joined : `${v.length} entries`;
  }
  if (isObject(v)) return Object.keys(v).length ? '(in the file)' : 'none';
  return String(v);
}

/** The option texts of an on/off or choice row (a true/false choice is "on"/"off"), else null. */
const optionText = (v) => (v === true ? 'on' : v === false ? 'off' : String(v));
function optionsOf(row) {
  if (row.type === 'onoff') return ['on', 'off'];
  if (row.type === 'choice') return (row.choices ?? []).map(optionText);
  return null;
}

/** "a", "a or b", "a, b or c". */
const orList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}` : String(xs[0] ?? ''));

/** What a class's model takes, in words (parseValue's refusal and `settings <key>`). */
const classModelValues = () =>
  `${L.AGENT_MODELS.join(', ')}, another client's model name (1 to 120 characters: letters, digits and . _ : / @ -, no spaces) or none`;

/** The refusal of a class that is none: every key that works. */
const unknownClassText = ({ field, cls }) => `unknown class ${cls}. Use ${orList(MR.taskClasses().map((c) => `models.${field}.${c}`))}.`;

/** Parses the model or effort of a task class (MODEL-CLASS-SET-1); none is null, which setJsonText removes. */
function parseClassValue(row, route, s) {
  if (!route.known) return { error: unknownClassText(route) };
  const low = s.toLowerCase();
  if (['none', 'null', ''].includes(low)) return { value: null };
  if (route.field === 'effortByClass')
    return MR.EFFORT_LEVELS.includes(low) ? { value: low } : { error: `${row.key} takes ${orList(optionsOf(row))}.` };
  if (L.AGENT_MODELS.includes(low)) return { value: low };
  return MR.MODEL_PATTERN.test(s) ? { value: s } : { error: `${row.key} takes ${classModelValues()}.` };
}

/** The three lists `settings set` takes (ADV-REVIEW-2, ADV-TRIGGERS-1, FLOW-FIX-1). Every other list is edited in its file. */
const REVIEW_STARTS_KEY = 'adversarialReview.starts';
const reviewStartValues = () => `any of ${require('./advReview.js').STARTS.join(', ')}, with a comma between them, or none`;

/** Parses it: known names, each once; none is the empty list. */
function parseReviewStarts(s) {
  const names = s.toLowerCase() === 'none' ? [] : s.split(',').map((x) => x.trim().toLowerCase());
  const { STARTS } = require('./advReview.js');
  const ok = new Set(names).size === names.length && names.every((n) => STARTS.includes(n));
  return ok ? { value: names } : { error: `${REVIEW_STARTS_KEY} takes ${reviewStartValues()}.` };
}

const REVIEW_AGENTS_KEY = 'adversarialReview.agents';
const reviewAgentValues = () => `one or two of ${require('./advReview.js').agentIds().join(', ')}, with a comma between them`;

/** Parses it: known names, each once, one or two. Whether an agent is ready is said when a review starts. */
function parseReviewAgents(s) {
  const names = s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  const known = require('./advReview.js').agentIds();
  const ok = names.length >= 1 && names.length <= 2 && new Set(names).size === names.length && names.every((n) => known.includes(n));
  return ok ? { value: names } : { error: `${REVIEW_AGENTS_KEY} takes ${reviewAgentValues()}.` };
}

const ALLOW_BRANCHES_KEY = 'push.allowBranches';
/** The branches `ravenseat pr` pushes (lib/ghOutbound.js batchBranch): the one pattern a command may add to the list. */
const BATCH_BRANCHES = 'ravenseat/batch-*';
const ALLOW_BRANCHES_VALUES = `only ${BATCH_BRANCHES}, which is added to the list; write any other branch, or take one out, by hand in queue.config.json ("push": { "allowBranches": ["feat/*"] })`;

/**
 * Parses it (FLOW-FIX-1): the value is the batch pattern alone, and the result is the list now with it added, so no
 * command can let another branch out or drop an entry. Every branch more is one the push guard no longer asks about,
 * so that is the owner's own edit in the file. Without a readable list now (`now` not given counts too) it is refused.
 */
function parseAllowBranches(s, now) {
  if (s !== BATCH_BRANCHES) return { error: `${ALLOW_BRANCHES_KEY} takes ${ALLOW_BRANCHES_VALUES}.` };
  const list = now === null ? [] : now;
  if (!Array.isArray(list) || !list.every((n) => typeof n === 'string' && n.trim()))
    return { error: `${ALLOW_BRANCHES_KEY} is not a list of branch names now: correct it by hand in queue.config.json and add ${BATCH_BRANCHES}.` };
  return { value: list.includes(s) ? list : [...list, s] };
}

/** The lists `settings set` takes, so `settings <key>` shows that command. */
const SETTABLE_LISTS = Object.freeze([REVIEW_AGENTS_KEY, REVIEW_STARTS_KEY, ALLOW_BRANCHES_KEY]);

/**
 * The value as parseValue takes it (CMD-HINTS-1): a choice row whose choices are true and false (baseGate.enabled:
 * auto, on, off) also takes true, yes, false and no, as an on/off row does. `settings set baseGate.enabled false` was a
 * dead end ("takes auto, on or off"); it now means off and goes through the same weakening rule. Used by cli/settings.mjs
 * and approval/hostOwner.js, so the check reads the value the command writes.
 * @param {{ type?: string, choices?: unknown[] }} row
 * @param {string} raw
 */
function choiceAlias(row, raw) {
  if (row?.type !== 'choice' || !row.choices?.includes(true) || !row.choices?.includes(false)) return raw;
  const x = String(raw).trim().toLowerCase();
  return ['true', 'yes'].includes(x) ? 'on' : ['false', 'no'].includes(x) ? 'off' : raw;
}

/**
 * Parses a value for a row. `limits` (the limits now) lets the limit rule check maxDPlus against maxConcurrent. `now` is
 * the row's value now, which push.allowBranches adds to; no other row reads it.
 * @returns {{ value: unknown } | { error: string }}
 */
function parseValue(row, raw, { limits, now } = {}) {
  if (!row) return { error: 'unknown setting' };
  const s = String(raw ?? '').trim();
  if (row.edit === 'read') return { error: `${row.key} is read only here (it is set where the project is set up).` };
  if (row.key === 'helpers') return { error: 'helpers: switch one with `ravenseat helpers on|off <agent>`.' };
  if (row.key === REVIEW_AGENTS_KEY) return parseReviewAgents(s);
  if (row.key === REVIEW_STARTS_KEY) return parseReviewStarts(s);
  if (row.key === ALLOW_BRANCHES_KEY) return parseAllowBranches(s, now);
  if (row.edit === 'file' || row.type === 'list' || row.type === 'object')
    return { error: `${row.key} is a ${row.type}: edit it in ${row.store === 'queue' ? 'queue.json' : 'queue.config.json'}.` };
  if (row.key.startsWith('limits.')) {
    const r = L.parseLimit(row.key.slice('limits.'.length), s, { ...L.DEFAULT_LIMITS, ...(limits ?? {}) });
    return 'error' in r ? { error: r.error } : { value: r.val };
  }
  const route = MR.classRoute(row.key);
  if (route) return parseClassValue(row, route, s);
  const std = getPath(KK.STANDARD, pathOf(row.key));
  const none = ['none', 'null', ''].includes(s.toLowerCase());
  if (row.type === 'onoff') {
    const x = s.toLowerCase();
    if (['on', 'true', 'yes'].includes(x)) return { value: true };
    if (['off', 'false', 'no'].includes(x)) return { value: false };
    return { error: `${row.key} takes on or off.` };
  }
  if (row.type === 'choice') {
    const i = optionsOf(row).findIndex((o) => o.toLowerCase() === s.toLowerCase());
    if (i < 0) return { error: `${row.key} takes ${orList(optionsOf(row))}.` };
    return { value: row.choices[i] };
  }
  // A number that also takes none: its default is null, or the row says so (history.archiveDoneAfterDays).
  const nullable = std === null || row.nullable === true;
  if (none && nullable) return { value: null };
  if (row.type === 'integer') {
    const [low, high] = row.range ?? [0, Infinity];
    if (!/^\d+$/.test(s) || Number(s) < low || Number(s) > high)
      return { error: `${row.key} must be a whole number${row.range ? ` from ${low} to ${high}` : ', 0 or more'}${nullable ? ' (or none)' : ''}.` };
    return { value: Number(s) };
  }
  if (row.type === 'number') {
    const v = Number(s.replace(',', '.'));
    if (!s || !Number.isFinite(v)) return { error: `${row.key} must be a number${nullable ? ' (or none)' : ''}.` };
    return { value: v };
  }
  const OO = require('./ownerOverride.js');
  if (row.key === OO.KEY) {
    if (none || s.toLowerCase() === 'off') return { value: '' };
    const error = OO.wordError(s);
    return error ? { error } : { value: s };
  }
  if (!s || /[\u0000-\u001f\u007f]/.test(s)) return { error: `${row.key}: write a value.` };
  return { value: s };
}

/** Does a change to `value` need the owner's confirmation? Only when it weakens the guard and is weaker than `now`. */
function needsConfirm(row, value, { now, standard }) {
  if (!row?.weakens) return false;
  return (row.weakens(value, standard) === true || row.key === 'approvals.ask') && row.weakens(value, now) === true; // ASK-OFF: off from on confirms though the default is off
}

/**
 * SU-1 item 1: the text the board's Reset sends (POST /api/setting = `settings set <key> <text>`) to put a row back to
 * its default, or null when the board cannot set the row or no text parses back to exactly the default. A reset goes
 * through the same path as any change, so one that weakens a guard still opens the warning dialog.
 */
function resetTextOf(row, standard, { limits } = {}) {
  if (row.edit !== 'set' || standard === undefined) return null;
  const texts = [valueText(row, standard), standard == null ? 'none' : String(standard)];
  for (const t of texts) {
    if (!t || t.length > 40) continue;
    const p = parseValue(row, t, { limits });
    if (!('error' in p) && JSON.stringify(p.value) === JSON.stringify(standard)) return t;
  }
  return null;
}

/** One word for the shell: as it is when it is plain, else in single quotes (a ' inside written as '\''). */
function shellArg(t) {
  return /^[A-Za-z0-9._,:/@%+=-]+$/.test(t) ? t : `'${t.replace(/'/g, "'\\''")}'`;
}

/** A value in the words the board shows for it: the row's choice label (item 8), else its short text. */
function optionTextOf(row, v) {
  const t = valueText(row, v);
  return row.choiceLabels?.[t] ?? t;
}

/**
 * SU-1 fix round 1: what the danger dialog says for a weakening of `row` from `now` to `value`: fromText and toText in
 * the board's words, and undoCommand, the command that sets `now` back, or null when no text parses back to exactly
 * `now` (a list, "(in the file)") so the dialog never shows a command that would set something else. Display only: the
 * server's 422 answer carries it too, and the weakening rule itself (needsConfirm) is untouched. Friction: none; it adds
 * words to a dialog that already opens.
 */
function weakenTexts(row, value, now, { limits } = {}) {
  const back = resetTextOf(row, now, { limits });
  return {
    fromText: optionTextOf(row, now),
    toText: optionTextOf(row, value),
    undoCommand: back == null ? null : `ravenseat settings set ${row.key} ${shellArg(back)}`,
  };
}

// ---- The grouped view -----------------------------------------------------------------------------

/**
 * Rows whose `weakens` guards the switch only (owner decision 2026-11-12): the change needs the confirmation like any
 * weakening, but the state is not listed as a weakened guard (the banner, the first line of `ravenseat settings`, doctor's
 * WARN line). `mode`: every new project starts in lite (`ravenseat init`), and doctor's lite INFO line already names
 * what lite softens, so a new user is not told on day one that a guard is weakened.
 */
const SWITCH_ONLY = Object.freeze(['mode']);

// ---- requires: the rows a row needs to have any effect (finding M3, lib/settingsRegistry.js REQUIRES) --------------

/** Is a parent "on" for a plain requires entry? Off is false, null, "off", 0, "" and an empty list or object. */
function isOn(v) {
  if (v === false || v == null || v === 'off' || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isObject(v)) return Object.keys(v).length > 0;
  return true;
}

/** "key" or "key=value" as { key, want } (want "on" for a plain key). */
function parseRequires(entry) {
  const s = String(entry);
  const i = s.indexOf('=');
  return i < 0 ? { key: s, want: 'on' } : { key: s.slice(0, i), want: s.slice(i + 1) };
}

/**
 * A row's requires, each with the parent's title, group and whether it holds now, plus the parents that are off along
 * the chain (a parent that holds can still need one that does not: the recipe numbers need recipeDamping, which needs
 * the inspection queue). The parent is looked up in the whole registry, so a view of a few rows reads it too. Marks
 * only: the value, the default and the controls stay as they are.
 */
function requiresOf(r, { config, queue }) {
  const holds = (entry) => {
    const { key, want } = parseRequires(entry);
    const parent = R.rowFor(key);
    const value = parent ? valueOf(parent, { config, queue }) : undefined;
    const met = !parent || (want === 'on' ? isOn(value) : optionText(value).toLowerCase() === want.toLowerCase());
    return { key, want, parent, value, met };
  };
  const list = (r.requires ?? []).map(holds);
  const roots = [];
  const walk = (entries, seen) => {
    for (const h of entries) {
      if (seen.has(h.key)) continue; // the registry test forbids cycles; this only keeps a bad file from looping
      if (!h.met) {
        if (!roots.some((x) => x.key === h.key)) roots.push(h);
      } else if (h.parent?.requires) walk(h.parent.requires.map(holds), new Set([...seen, h.key]));
    }
  };
  walk(list, new Set([r.key]));
  const nowText = (h) => (h.want === 'on' ? 'off' : optionText(h.value));
  const why = roots.length
    ? `${roots.map((h) => `${h.key} is ${nowText(h)}`).join(' and ')} now, so this setting does nothing until ` +
      (roots.length === 1 ? `it is ${roots[0].want}` : roots.map((h) => `${h.key} is ${h.want}`).join(' and ')) +
      '. You can still set it.'
    : null;
  return {
    requires: list.map((h) => ({
      key: h.key,
      title: h.parent?.title ?? h.key,
      category: h.parent?.category ?? null,
      want: h.want,
      met: h.met,
    })),
    inactive: roots.length > 0,
    inactiveBecause: roots.map((h) => h.key),
    inactiveNow: roots.map((h) => `${h.key} is ${nowText(h)}`),
    inactiveWhy: why,
  };
}

/**
 * Every row with its value and marks, grouped in the categories.
 * @param {{ config: object, queue?: object, migrations?: boolean, rows?: object[] }} o
 *   rows defaults to the whole registry (a test can pass fewer); migrations false leaves out limits.maxDb.
 *   publicOnly (SETTINGS-HIDE-1: the board and `ravenseat settings`) lists only the public rows (lib/settingsRegistry.js
 *   CORE); `weakened` still names every weakened guard, an internal one marked `internal: true`, so a hidden safety
 *   key that is off is never out of sight.
 */
function settingsView({ config, queue = {}, migrations = true, rows = R.SETTINGS, publicOnly = false } = {}) {
  const mode = config?.mode === 'lite' ? 'lite' : 'full';
  const every = (rows ?? R.SETTINGS).filter((r) => r && (migrations || r.key !== 'limits.maxDb'));
  const all = publicOnly ? every.filter((r) => R.isPublic(r.key)) : every;
  const view = (r) => {
    const value = valueOf(r, { config, queue });
    const standard = standardOf(r, { config, mode, queue });
    const fullOnly = !r.modes.includes('lite');
    const options = optionsOf(r);
    return {
      key: r.key,
      category: r.category,
      title: r.title,
      explanation: r.explanation,
      tip: r.tip ?? null,
      keywords: Array.isArray(KEYWORDS[r.key]) ? KEYWORDS[r.key] : [],
      level: r.level,
      fullOnly,
      fullWhy: r.fullWhy,
      hidden: mode === 'lite' && fullOnly,
      store: r.store,
      storeText: STORE_TEXT[r.store],
      edit: r.edit,
      type: r.type,
      options,
      // SU-1 item 8: the words the board shows for each option, in the same order (null without labels).
      optionLabels: options && r.choiceLabels ? options.map((o) => r.choiceLabels[o] ?? o) : null,
      value,
      valueText: valueText(r, value),
      standard,
      standardText: valueText(r, standard),
      changed: JSON.stringify(value) !== JSON.stringify(standard),
      resetText: resetTextOf(r, standard, { limits: queue?.limits }),
      // SU-1 fix round 1: the value now in the board's words, and the command that sets it back (null when none can).
      valueLabel: optionTextOf(r, value),
      undoCommand: weakenTexts(r, value, value, { limits: queue?.limits }).undoCommand,
      weakened: !!r.weakens && !SWITCH_ONLY.includes(r.key) && r.weakens(value, standard) === true,
      canWeaken: !!r.weakens,
      tunable: R.isTunable(r.key),
      protects: r.protects,
      whyNot: r.whyNot,
      changes: require('./settings/push.js').changesFor(r, config),
      // What the row needs to have any effect, and whether it has none now (M3): requires, inactive, inactiveBecause,
      // inactiveNow, inactiveWhy. Shown on the board and in the CLI, never hidden.
      ...requiresOf(r, { config, queue }),
      // The options that would open the warning dialog from the value now (the board asks before it sends anything).
      confirmFor: options
        ? options.filter((o, i) => {
            const v = r.type === 'onoff' ? o === 'on' : r.choices[i];
            return needsConfirm(r, v, { now: value, standard });
          })
        : [],
    };
  };
  const categories = R.CATEGORIES.map((c) => {
    const mine = all.filter((r) => r.category === c.id).map(view);
    const ordered = [...mine.filter((r) => r.level === 'basic'), ...mine.filter((r) => r.level !== 'basic')];
    return {
      id: c.id,
      title: c.title,
      // One line under the title for what the group's rows share (lib/settingsRegistry.js CATEGORIES); null for most.
      note: c.note ?? null,
      fullOnlyCategory: mode === 'lite' && ordered.length > 0 && ordered.every((r) => r.fullOnly),
      rows: ordered,
    };
  }).filter((c) => c.rows.length);
  const weakened = categories
    .flatMap((c) => c.rows)
    .filter((r) => r.weakened)
    .map((r) => ({ key: r.key, title: r.title, valueText: r.valueText, category: r.category }));
  if (publicOnly)
    // The internal rows in category order, as the list above would have had them.
    for (const c of R.CATEGORIES)
      for (const r of every.filter((x) => x.category === c.id && x.weakens && !R.isPublic(x.key)).map(view))
        if (r.weakened) weakened.push({ key: r.key, title: r.title, valueText: r.valueText, category: r.category, internal: true });
  // SETTINGS-TUNE-1: the tunable rows that differ from their default, for `settings --changed` only (cliLines); the
  // categories above still hold only the public rows, so plain `settings` and the board list only CORE.
  const tunableChanged = publicOnly
    ? every.filter((r) => R.isTunable(r.key)).map(view).filter((r) => r.changed)
    : [];
  return { mode, labels: R.LABELS, weakened, categories, tunableChanged };
}

/**
 * SETTINGS-TUNE-1: the categories cliLines walks. With `changed`, the tunable rows that differ from their default
 * (view.tunableChanged) join their category after its own rows; a category with no public row gets one for them, in
 * the registry's order. Without `changed`, or with none, the view's categories as they are.
 */
function categoriesFor(view, changed) {
  const extra = changed ? (view.tunableChanged ?? []) : [];
  if (!extra.length) return view.categories;
  return R.CATEGORIES.map((c) => {
    const base = view.categories.find((x) => x.id === c.id);
    const more = extra.filter((r) => r.category === c.id);
    if (!more.length) return base ?? null;
    if (base) return { ...base, rows: [...base.rows, ...more] };
    return { id: c.id, title: c.title, note: c.note ?? null, fullOnlyCategory: false, rows: more };
  }).filter(Boolean);
}

/**
 * `ravenseat settings` as lines. Flags: advanced (the advanced rows, marked), all (also the full-only rows in lite;
 * implies advanced), changed (only what differs from the default, from every level), category (an id or the start of
 * a title).
 */
function cliLines(view, { cli = 'ravenseat', advanced = false, all = false, changed = false, category = null } = {}) {
  const adv = advanced || all;
  const lite = view.mode === 'lite';
  const w = view.weakened;
  const out = [
    `Mode: ${view.mode}. Weakened guards: ${w.length ? `${w.length} (${w.map((x) => `${x.key} ${x.valueText}`).join(', ')})` : 'none'}.`,
    '',
  ];
  const wanted = category ? String(category).toLowerCase() : null;
  const cats = categoriesFor(view, changed).filter(
    (c) => !wanted || c.id === wanted || c.title.toLowerCase().startsWith(wanted),
  );
  if (wanted && !cats.length)
    return [`No category "${category}". The categories: ${view.categories.map((c) => c.id).join(', ')}.`];
  for (const c of cats) {
    if (c.fullOnlyCategory && !all && !changed) {
      out.push(`${c.title}: full mode only (${cli} mode full).`, '');
      continue;
    }
    const fits = (r) => (changed ? r.changed : r.level === 'basic' || adv) && (!r.hidden || all);
    const shown = c.rows.filter(fits);
    const moreAdvanced = changed ? 0 : c.rows.filter((r) => r.level !== 'basic' && !adv && !r.hidden).length;
    const moreFull = c.rows.filter((r) => r.hidden && !all && (!changed || r.changed)).length;
    if (changed && !shown.length) continue;
    out.push(c.title);
    if (c.note) out.push(`  ${c.note}`);
    const kw = Math.max(0, ...shown.map((r) => r.key.length));
    const vw = Math.min(24, Math.max(0, ...shown.map((r) => r.valueText.length)));
    for (const r of shown) {
      const marks = [
        r.level !== 'basic' ? `[${view.labels.advanced.toLowerCase()}]` : null,
        lite && r.fullOnly ? `[${view.labels.fullOnly.toLowerCase()}: ${r.fullWhy}]` : null,
        r.weakened ? '[weakened]' : null,
        r.tunable ? '[tunable]' : null,
        // M3: what the row needs, and that it does nothing now while that is off (lib/settingsRegistry.js REQUIRES).
        r.requires?.length ? `[needs ${r.requires.map((q) => (q.want === 'on' ? q.key : `${q.key}=${q.want}`)).join(', ')}]` : null,
        r.inactive ? `[no effect now: ${r.inactiveNow.join(', ')}]` : null,
      ].filter(Boolean);
      out.push(
        `  ${r.key.padEnd(kw)} ${r.valueText.padEnd(vw)} ${r.title} (${r.store === 'queue' ? 'you' : 'project'})` +
          (marks.length ? ` ${marks.join(' ')}` : ''),
      );
    }
    const more = [];
    if (moreAdvanced) more.push(`${moreAdvanced} advanced (--advanced)`);
    if (moreFull) more.push(`${moreFull} full mode only (--all)`);
    if (more.length) out.push(`  + ${more.join(', ')}`);
    out.push('');
  }
  out.push(`Change one: ${cli} settings set <key> <value>. One in full: ${cli} settings <key>. Everything: ${cli} settings --all.`);
  return out;
}

// ---- One setting in full: `ravenseat settings <key>` (finding M1) ------------------------------------------

/**
 * The keys under a name space, without case, in registry order: `learning.` and `learning` both give learning.*. Only
 * whole segments: `gitSurfac` is no name space, so it gets the "did you mean" instead of a list of one.
 */
function matchKeys(query, rows = R.SETTINGS) {
  let q = String(query ?? '').toLowerCase();
  if (!q) return [];
  if (!q.endsWith('.')) q += '.';
  return rows.filter((r) => r.key.toLowerCase().startsWith(q)).map((r) => r.key);
}

/** The edit distance between two short strings (Levenshtein), for the "did you mean" of an unknown key. */
function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * The nearest keys to a name that is no key: the ones that contain it (or whose last part does) first, then the ones
 * a few typing errors away, against the whole key and its last part ("maxconcurrent" finds limits.maxConcurrent).
 */
function suggestKeys(query, { max = 3, rows = R.SETTINGS } = {}) {
  const q = String(query ?? '').toLowerCase();
  if (!q) return [];
  const scored = rows.map((r) => {
    const key = r.key.toLowerCase();
    const last = key.split('.').at(-1);
    const near = Math.min(distance(q, key), distance(q, last));
    return { key: r.key, score: key.includes(q) ? 0 : near };
  });
  const limit = Math.max(2, Math.floor(q.length / 3));
  return scored
    .filter((s) => s.score <= limit)
    .sort((x, y) => x.score - y.score)
    .slice(0, max)
    .map((s) => s.key);
}

/** `settings <prefix>`: the matching rows as in the list, under their groups (every level, full-only ones too). */
function matchLines(view, query, { cli = 'ravenseat' } = {}) {
  const want = new Set(matchKeys(query));
  const categories = view.categories
    .map((c) => ({ ...c, fullOnlyCategory: false, rows: c.rows.filter((r) => want.has(r.key)) }))
    .filter((c) => c.rows.length);
  const lines = cliLines({ ...view, categories }, { cli, all: true });
  lines[lines.length - 1] = `One in full: ${cli} settings <key>. Change one: ${cli} settings set <key> <value>.`;
  return lines;
}

/** What a row takes, in words. */
function valuesText(row) {
  const options = optionsOf(row);
  if (options) return `${orList(options)}.`;
  if (MR.classRoute(row.key)) return `${classModelValues()}.`;
  const none = getPath(KK.STANDARD, pathOf(row.key)) === null || row.nullable ? ' (or none)' : '';
  if (row.key.startsWith('limits.')) return `a limit, checked against the other limits (${row.type === 'integer' ? 'a whole number' : 'text'}).`;
  if (row.type === 'integer') return `a whole number${row.range ? ` from ${row.range.join(' to ')}` : ', 0 or more'}${none}.`;
  if (row.type === 'number') return `a number${none}.`;
  if (row.key === REVIEW_AGENTS_KEY) return `${reviewAgentValues()}.`;
  if (row.key === REVIEW_STARTS_KEY) return `${reviewStartValues()}.`;
  if (row.key === ALLOW_BRANCHES_KEY) return `${ALLOW_BRANCHES_VALUES}.`;
  if (row.type === 'list') return 'a list, written in the file.';
  if (row.type === 'object') return 'an object, written in the file.';
  return 'text.';
}

/** Where the value in force comes from: the file that sets it, or the default (of the mode, when it follows the mode). */
function sourceOf(row, { own, queue, mode }) {
  const segs = pathOf(row.key);
  // queue.json first: for the limits and switches it is the store, and for auto-accept it wins.
  const inQueue =
    row.store === 'queue' || row.key.startsWith('proposals.autoAccept.') ? getPath(queue ?? {}, segs) : undefined;
  if (inQueue !== undefined) return 'set in queue.json';
  if (getPath(own ?? {}, segs) !== undefined) return 'set in queue.config.json';
  // An effort may also be written beside the model: models.byClass.K = { model, effort } (resolveClassEffort reads both).
  if (segs[0] === 'models' && segs[1] === 'effortByClass' && getPath(own ?? {}, ['models', 'byClass', segs[2], 'effort']) != null)
    return 'set in queue.config.json';
  return row.defaultByMode ? `the ${mode} default` : 'the default';
}

/**
 * `ravenseat settings <key>` as lines: the title, group and level, the value now and where it comes from, the default
 * (for lite and full when it follows the mode), the values it takes, the explanation, what it protects against, what
 * it needs (and whether it has an effect now), whether a value weakens a guard (with the dialog's texts), where it is
 * saved and how to change it. null for a key that is no row. Read only.
 * @param {string} key
 * @param {{ config: object, queue?: object, own?: object, cli?: string }} o own = queue.config.json as written
 */
function detailLines(key, { config, queue = {}, own = {}, cli = 'ravenseat' } = {}) {
  const row = R.rowFor(key);
  if (!row) return null;
  const view = settingsView({ config, queue, rows: [row] });
  const v = view.categories[0].rows[0];
  const mode = view.mode;
  const group = R.CATEGORIES.find((c) => c.id === row.category)?.title ?? row.category;
  const level = row.level === 'basic' ? 'Basic' : R.LABELS.advanced;
  const out = [`${row.title} (${row.key})`];
  out.push(`  Group: ${group}. Level: ${level}.${v.fullOnly ? ` ${R.LABELS.fullOnly}: ${row.fullWhy}.` : ''}`);
  out.push(`  Now: ${v.valueText} (${sourceOf(row, { own, queue, mode })}).${v.weakened ? ' Weaker than the default.' : ''}`);
  const dm = row.defaultByMode;
  out.push(
    dm
      ? `  Default: ${valueText(row, dm.lite)} in lite, ${valueText(row, dm.full)} in full.`
      : `  Default: ${v.standardText}.`,
  );
  out.push(`  Values: ${valuesText(row)}`);
  out.push('', `  ${row.explanation}`, '');
  if (row.protects) out.push(`  Protects against: ${row.protects}`);
  if (v.requires.length) {
    out.push(`  Needs: ${v.requires.map((q) => `${q.title} (${q.key}) ${q.want}`).join(' and ')}.`);
    if (v.inactive) out.push(`  No effect now: ${v.inactiveWhy}`);
  }
  if (row.weakens) {
    // The values that weaken against the default; a list or an object names the kind of change instead.
    const options = optionsOf(row);
    const weak = options
      ? options.filter((o, i) => row.weakens(row.type === 'onoff' ? o === 'on' : row.choices[i], v.standard) === true)
      : [];
    out.push(`  Weakens a guard: ${weak.length ? orList(weak) : 'a value that gives less than the default'} (needs your confirmation).`);
    out.push(`  Why not: ${row.whyNot}`, `  What changes: ${row.changes}`);
  } else out.push('  Weakens a guard: no.');
  out.push(`  ${STORE_TEXT[row.store]}.`);
  // SETTINGS-HIDE-1: an internal row is still shown in full when asked for by name, and says it is not listed.
  if (R.isTunable(row.key))
    out.push(
      `  Tunable: not listed by ${cli} settings or the board; ${cli} settings --changed lists it when it differs from the ` +
        `default, ${cli} settings prune keeps it, and ${cli} settings advise may propose it.`,
    );
  else if (!R.isPublic(row.key))
    out.push(
      `  Internal: not listed by ${cli} settings, the board or settings advise; a value in queue.config.json still applies ` +
        `(${cli} settings prune ${neverPrune(row) ? 'keeps' : 'removes'} it).`,
    );
  if (row.key === require('./ownerOverride.js').KEY) out.push('  Change it: on the board only (Settings).');
  else if ((row.edit === 'set' && row.key !== 'helpers') || SETTABLE_LISTS.includes(row.key)) {
    const options = optionsOf(row);
    out.push(`  Change it: ${cli} settings set ${row.key} ${options ? `<${options.join('|')}>` : '<value>'}`);
  } else if (row.edit === 'read') out.push(`  Change it: read only here (it is set where the project is set up).`);
  else if (row.key === 'helpers') out.push(`  Change it: ${cli} helpers on|off <agent>.`);
  else out.push(`  Change it: edit ${row.store === 'queue' ? 'queue.json' : 'queue.config.json'}.`);
  return out;
}

/**
 * SEC-EASE-1 (owner 17.12, "a hidden option the owner chooses should take one command"): does a weakening `settings set`
 * still need --i-understand --by owner? Only with approvals.ask on (the owner chose to click every override); off (the
 * default) the change is written with one warning line (weakenWarningLine). A track worktree is refused either way.
 */
function weakenNeedsFlag(config) {
  return config?.approvals?.ask === true;
}

/** SEC-EASE-1: the one warning line a weakening change prints when it is written without --i-understand. */
function weakenWarningLine(row, valueTextNew) {
  const protects = String(row?.protects ?? '').replace(/\s+/g, ' ').trim();
  return `WARNING: this weakens a guard (${row?.key} ${valueTextNew})${protects ? `; it protects against: ${protects}` : '.'}`;
}

/** The CLI's warning for a weakening change (exit 1, nothing written). */
function warningLines(row, valueTextNew, { cli = 'ravenseat', raw = valueTextNew, confirmWith = null } = {}) {
  // confirmWith: the command that confirms it, without the flags (an older command such as `proposals auto on`).
  const command = confirmWith ?? `${cli} settings set ${row.key} ${raw}`;
  return [
    `STOP: this weakens a guard (${row.key} ${valueTextNew}).`,
    `  Protects against: ${row.protects}`,
    `  Why not: ${row.whyNot}`,
    `  What changes: ${row.changes}`,
    `  ${STORE_TEXT[row.store]}.`,
    `Nothing was changed. Confirm with: ${command} --i-understand --by owner`,
  ];
}

// ---- The doctor row `settings` ----------------------------------------------------------------

/** How a weakened protectedPaths reads: how many default paths it leaves out (the floor is never left out). */
function protectedPathsText(value, standard) {
  const MG = require('./mergeGuard.js');
  const list = Array.isArray(value) ? value : MG.resolveProtectedPaths(value, standard).list;
  const have = new Set(list.map((p) => String(p).toLowerCase()));
  const outside = standard.filter((p) => !MG.inFloor(p));
  const lost = outside.filter((p) => !have.has(String(p).toLowerCase()));
  if (lost.length === outside.length) return 'protectedPaths leaves out every default path (the floor still holds)';
  const shown = lost.slice(0, 6).join(', ') + (lost.length > 6 ? ` and ${lost.length - 6} more` : '');
  return `protectedPaths leaves out ${lost.length} default path(s): ${shown}`;
}

/** The lite line: the rows whose lite default is weaker than the full one, still on that default (the file does not set them). */
function liteLine(config, own) {
  if (config?.mode !== 'lite') return null;
  const soft = R.SETTINGS.filter((r) => {
    if (!r.defaultByMode || !r.weakens || getPath(own ?? {}, pathOf(r.key)) !== undefined) return false;
    const { lite, full } = r.defaultByMode;
    return r.weakens(lite, full) === true && JSON.stringify(valueOf(r, { config, queue: {} })) === JSON.stringify(lite);
  });
  if (!soft.length) return null;
  const same = soft.every((r) => r.defaultByMode.lite === 'warn' && r.defaultByMode.full === 'stop');
  if (soft.length === 1) {
    const r = soft[0];
    const what = same ? 'warns instead of stopping' : `is ${r.defaultByMode.lite} instead of ${r.defaultByMode.full}`;
    return `lite: ${r.key} ${what} (set it in queue.config.json for full strength)`;
  }
  const keys = soft.map((r) => r.key);
  const names = `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}`;
  return `lite: ${names} ${same ? 'warn instead of stop' : 'are softer than in full'} (set them in queue.config.json for full strength)`;
}

/** The weakened settings doctor names on lines of their own, not in the shared WARN line (doctorRows). */
const OWN_LINES = Object.freeze([
  'agentGuard.enabled',
  'agentGuard.except',
  'agentPushBlock.enabled',
  'gateEvidence.mode',
  'tracks.autoMerge',
]);

/**
 * Doctor's WARN when tracks.autoMerge is on (AM-1, owner decision 08.12): one line that says what it gives up. Shown
 * whether or not tracks.launch is set now, so a later launcher does not switch the guard off unnoticed.
 */
function tracksAutoMergeLines(config, cli) {
  if (config?.tracks?.autoMerge !== true) return [];
  return [{
    status: 'WARN',
    message:
      'TRACKS AUTO-MERGE ON (tracks.autoMerge: on): every automatic merge takes launched tracks too, which run without the ' +
      'agent guards, and nobody sees their code before it is on the base branch',
    fix: `turn it back off with ${cli} settings set tracks.autoMerge off`,
  }];
}

/** Doctor's WARN for guards.agentPackages entries that are not npm names (lib/pushGuard.js agentPackagesOf ignores them). */
function agentPackagesLines(config, cli) {
  const { bad } = require('./pushGuard.js').agentPackagesOf(config?.guards?.agentPackages);
  if (!bad.length) return [];
  const shown = bad.slice(0, 5).map((x) => JSON.stringify(x).slice(0, 40)).join(', ');
  return [{
    status: 'WARN',
    message: `guards.agentPackages has ${bad.length} entry(ies) that are not npm package names, ignored: ${shown}`,
    fix: `use lower-case npm names only (a-z 0-9 @ / . _ -), in queue.config.json; see ${cli} settings`,
  }];
}

/**
 * Doctor's lines for gateEvidence (owner decision B2): INFO in mode external (which checks count), with a WARN when the
 * list is empty (then nothing counts); WARN GATE EVIDENCE OFF in mode off. Nothing in own.
 */
function gateEvidenceLines(config, cli) {
  const GE = require('./gateEvidence.js');
  const mode = GE.modeOf(config);
  if (mode === 'off')
    return [{
      status: 'WARN',
      message:
        'GATE EVIDENCE OFF (gateEvidence.mode: off): receive and merge take the track\'s gates=OK as given and do not check ' +
        'owner rows against the owner log',
      fix: `set it back with ${cli} settings set gateEvidence.mode own`,
    }];
  if (mode !== 'external') return [];
  const names = GE.externalNames(config);
  const out = [{
    status: 'INFO',
    message: `gateEvidence.mode external: a green run of ${names.length ? names.join(', ') : 'no check'} on the same commit counts as the full gate`,
    fix: null,
  }];
  if (!names.length)
    out.push({
      status: 'WARN',
      message: 'gateEvidence.external is empty, so no external check counts and the full gate runs here',
      // B7-SETTINGS-PRUNE-PERMS (audit 2.7): gateEvidence.external is a list edited in the file; settings set refuses it.
      fix: `name the checks in gateEvidence.external in queue.config.json, or ${cli} settings set gateEvidence.mode own`,
    });
  return out;
}

/**
 * The rows of the doctor check `settings` (plans/innstillinger-vurdering-2026-11-12.md, step 7):
 *   - one WARN line naming every guard weaker than its default (the registry's `weakens`, the same list as the banner of
 *     `ravenseat settings`), or one OK line when there is none;
 *   - INFO in lite: the defaults lite softens (gitSurface, dependencyFiles), while the file does not set them;
 *   - INFO per entry of protectedPaths.remove: taken out, kept (the floor), or not a default path;
 *   - the agent guards have lines of their own instead (OWN_LINES): WARN AGENT GUARD OFF and an INFO per agentGuard.except
 *     entry (lib/agentGuard.js doctorLines, owner decision B3), and a WARN when agentPushBlock is off (B1);
 *   - gateEvidence.mode has its own lines too (gateEvidenceLines, B2): INFO for external, WARN for off;
 *   - tracks.autoMerge on has its own WARN (tracksAutoMergeLines, AM-1) saying what it gives up.
 * Doctor shows these with quiet guidance too: a switched-off guard should not be forgotten.
 * @param {{ config: object, queue?: object, own?: object, cli?: string }} o config = config() (resolved), own = the file
 */
/** Sizes above these are named in the INFO lines (below them the setting makes no difference anyone notices). */
const LARGE_LOG_BYTES = 20 * 1024 * 1024;
const LARGE_QUEUE_FINISHED = 500;
const mb = (bytes) => `${Math.round(bytes / (1024 * 1024))} MB`;

/**
 * The history lines for doctor (owner decision B5): one INFO line for each setting that is off (performance, not a
 * guard), with the size when it is large, and a WARN when the archive file of done tasks is broken. Pure: the caller
 * passes the facts.
 * @param {object} config
 * @param {{ cli?: string, timeLog?: { bytes: number, rows: number }|null, queue?: { bytes: number, finished: number }|null,
 *   archive?: { state: string, error?: string }|null }} [facts]
 */
function historyLines(config, { cli = 'ravenseat', timeLog = null, queue = null, archive = null } = {}) {
  const out = [];
  const name = 'history';
  if (config?.history?.rotateTimeLog === 'off') {
    const size =
      timeLog && timeLog.bytes >= LARGE_LOG_BYTES
        ? `; it is ${mb(timeLog.bytes)}, ${timeLog.rows} rows, read whole by the budget guard, start, fill and the board`
        : '';
    out.push({
      status: 'INFO',
      name,
      message: `TIME LOG ROTATION OFF (history.rotateTimeLog: off): the time log stays one file${size}`,
      fix: `${cli} settings set history.rotateTimeLog monthly moves it to monthly archives on the first write of a new month`,
    });
  }
  if (config?.history?.archiveDoneAfterDays === null) {
    const size =
      queue && queue.finished >= LARGE_QUEUE_FINISHED
        ? `; it holds ${queue.finished} done or cancelled tasks, ${mb(queue.bytes)}, parsed by every command`
        : '';
    out.push({
      status: 'INFO',
      name,
      message: `DONE TASKS STAY IN queue.json (history.archiveDoneAfterDays: none)${size}`,
      fix: `${cli} settings set history.archiveDoneAfterDays 30 moves the old ones to the archive`,
    });
  }
  if (archive?.newer)
    out.push({ status: 'WARN', name, message: `no done task is archived: ${archive.newer}`, fix: 'update the plugin' });
  else if (archive?.state === 'broken')
    out.push({
      status: 'WARN',
      name,
      message: `the archive of done tasks is broken: ${archive.error ?? 'it does not parse'}`,
      fix: 'restore that file from the .prev copy next to it, or move it away (its tasks are then no longer found)',
    });
  return out;
}

// ---- Internal keys the project's file still sets (SETTINGS-HIDE-1) -------------------------------------------

/** Rows queue.config.json can set: the config store, the board rows and auto-accept, which it is read for (sourceOf). */
const readFromConfig = (row) =>
  row.store === 'config' || row.key.startsWith('board.') || row.key.startsWith('proposals.autoAccept.');

/**
 * B7-SETTINGS-PRUNE-PERMS (audit bolk 7, 1.5): keys `settings prune` never removes, whatever the value: the project's
 * identity, where its data lives, and who gets the code for the adversarial review (its default follows the client that
 * leads, so a removed choice would send the code to another company once that changes). A row edited only in the file (edit: 'file') or with a guard (weakens, protects)
 * is never removed either (neverPrune).
 */
const PRUNE_NEVER = Object.freeze(['projectName', 'dataFolder', 'timeLog', 'privatePaths', REVIEW_AGENTS_KEY]);

/** True for a row prune must leave whatever its value: identity, a file-only row, or a guard. */
const neverPrune = (r) => PRUNE_NEVER.includes(r.key) || r.edit === 'file' || !!r.weakens || !!r.protects;

/** True when the value in the file is the default (a JSON compare, so a list or an object compares by content). */
const sameAsStandard = (value, standard) => JSON.stringify(value) === JSON.stringify(standard ?? null);

/**
 * The internal rows (not in lib/settingsRegistry.js CORE or TUNABLE) that queue.config.json as written (`own`) sets, in registry order:
 * the key, its segments, the value in the file and the default that applies once the key is removed. `keep` is true
 * for every key whose removal would change what applies (B7-SETTINGS-PRUNE-PERMS): a value that differs from the default
 * (`why: 'active'`), a guard the file sets stronger than its default (`why: 'stronger'`), and identity, file-only and guard
 * rows (`why: 'never'`). So doctor names and `settings prune` removes only a key that repeats its default.
 * @returns {{ key: string, segs: string[], valueText: string, standardText: string, keep: boolean, why?: string }[]}
 */
function internalSet({ config, own = {} } = {}) {
  const mode = config?.mode === 'lite' ? 'lite' : 'full';
  const out = [];
  for (const r of R.SETTINGS) {
    // SETTINGS-TUNE-1: a tunable key is real project or machine tuning, never named for removal and never removed.
    if (R.isPublic(r.key) || R.isTunable(r.key) || !readFromConfig(r)) continue;
    const segs = pathOf(r.key);
    const value = getPath(own ?? {}, segs);
    if (value === undefined) continue;
    const standard = standardOf(r, { config, mode });
    const stronger = !!r.weakens && r.weakens(standard, value) === true;
    let why = null;
    if (stronger) why = 'stronger';
    else if (!sameAsStandard(value, standard)) why = 'active';
    else if (neverPrune(r)) why = 'never';
    const item = { key: r.key, segs, valueText: valueText(r, value), standardText: valueText(r, standard), keep: why !== null };
    if (why) item.why = why;
    out.push(item);
  }
  // SETTINGS-CUT-A: a retired key the file still sets is pruned the same way; `retired` keeps it out of internalLine.
  for (const s of KK.retiredSettings(own ?? {}))
    out.push({ key: s.key, segs: s.segs, valueText: JSON.stringify(s.value), standardText: s.now, keep: false, retired: true });
  return out;
}

/**
 * Doctor's one INFO line for the retired settings queue.config.json still sets (lib/queueConfig.js RETIRED_SETTINGS),
 * null when it sets none: each with its value next to the behaviour that now applies. Never an error: the key is ignored.
 */
function retiredLine({ own = {}, cli = 'ravenseat' } = {}) {
  const set = KK.retiredSettings(own ?? {});
  if (!set.length) return null;
  const parts = set.slice(0, SHOWN_INTERNAL).map((s) => `${s.key} ${JSON.stringify(s.value)} (now always: ${s.now})`);
  const more = set.length > SHOWN_INTERNAL ? ` and ${set.length - SHOWN_INTERNAL} more` : '';
  return {
    status: 'INFO',
    message: `${set.length} setting(s) in queue.config.json are no longer settings and are ignored: ${parts.join(', ')}${more}`,
    fix: `${cli} settings prune --yes removes them`,
  };
}

const SHOWN_INTERNAL = 8;

/**
 * Doctor's one INFO line for the internal keys queue.config.json sets to their default (null when it sets none): the
 * keys `settings prune` removes without changing behaviour (B7-SETTINGS-PRUNE-PERMS). A key that differs from its
 * default still applies and is kept, so it is not named here.
 */
function internalLine({ config, own = {}, cli = 'ravenseat' } = {}) {
  const set = internalSet({ config, own }).filter((s) => !s.keep && !s.retired);
  if (!set.length) return null;
  const parts = set.slice(0, SHOWN_INTERNAL).map((s) => `${s.key} ${s.valueText}`);
  const more = set.length > SHOWN_INTERNAL ? ` and ${set.length - SHOWN_INTERNAL} more` : '';
  return {
    status: 'INFO',
    message:
      `${set.length} internal setting(s) in queue.config.json only repeat their default: ${parts.join(', ')}${more}`,
    fix: `${cli} settings prune shows what it would remove; ${cli} settings prune --yes removes them (nothing changes)`,
  };
}

/**
 * MODEL-CLASS-SET-1: doctor's one line for the class routing as written in queue.config.json, null when all of it is
 * used. WARN for a class, model or effort every start ignores (a typo in a hand edit); INFO when it only holds a model
 * name Claude Code does not take, which is right for a class that runs in another client.
 */
function classRoutingLine({ own = {}, cli = 'ravenseat' } = {}) {
  const parts = [];
  let ignored = false;
  const ignore = (text) => {
    ignored = true;
    parts.push(text);
  };
  const isSet = (v) => v != null && String(v).trim().toLowerCase() !== 'none';
  for (const field of ['byClass', 'effortByClass']) {
    const map = own?.models?.[field];
    if (!isObject(map)) continue;
    for (const [cls, entry] of Object.entries(map)) {
      if (cls.startsWith('_')) continue; // a comment key
      const key = `models.${field}.${cls}`;
      const route = MR.classRoute(key);
      if (!route?.known) {
        ignore(`${key} is ignored: ${unknownClassText({ field, cls }).replace(/\.$/, '')}`);
        continue;
      }
      const { model, effort } = field === 'effortByClass' ? { effort: entry } : isObject(entry) ? entry : { model: entry };
      const used = MR.resolveClassModel(cls, { byClass: { [cls]: model } });
      if (isSet(model) && used === null) ignore(`${key}: model ${JSON.stringify(model)} is ignored (not a model name)`);
      else if (classModelWarning(cls, used)) parts.push(`${key} ${used}${classModelWarning(cls, used)}`);
      if (isSet(effort) && MR.resolveClassEffort(cls, { effortByClass: { [cls]: effort } }) === null)
        ignore(`${key}: effort ${JSON.stringify(effort)} is ignored (it takes ${orList(MR.EFFORT_LEVELS)})`);
    }
  }
  if (!parts.length) return null;
  return {
    status: ignored ? 'WARN' : 'INFO',
    message: `the model routing per task class is not used as written: ${parts.join('; ')}`,
    fix:
      `${cli} settings set models.byClass.<class> <model>, or models.effortByClass.<class> <level> for an effort; none removes the value of a known class, ` +
      'and an unknown class is deleted by hand in queue.config.json (fine as it is when the class runs in another client)',
  };
}

/** `history`: the facts for historyLines (doctor passes them; null leaves the lines out). */
function doctorRows({ config, queue = {}, own = {}, cli = 'ravenseat', history = null }) {
  const name = 'settings';
  const view = settingsView({ config, queue });
  const weakened = view.categories.flatMap((c) => c.rows).filter((r) => r.weakened);
  const rows = weakened.filter((r) => !OWN_LINES.includes(r.key));
  const out = [];
  const ownLines = [
    ...require('./agentGuard.js').doctorLines(config, cli),
    ...(config?.agentPushBlock?.enabled === false
      ? [{
          status: 'WARN',
          message:
            'AGENT PUSH BLOCK OFF (agentPushBlock.enabled: false): agents can push from git itself when the text guard does ' +
            'not see the command',
          fix: `turn it back on with ${cli} settings set agentPushBlock.enabled on`,
        }]
      : []),
    ...gateEvidenceLines(config, cli),
    ...tracksAutoMergeLines(config, cli),
    // tc1: a guards.agentPackages entry that is not an npm name is ignored by the push guard; say so.
    ...agentPackagesLines(config, cli),
  ].map((r) => ({ ...r, name }));
  if (rows.length) {
    const parts = rows.map((r) => (r.key === 'protectedPaths' ? protectedPathsText(r.value, r.standard) : `${r.key} ${r.valueText}`));
    out.push({
      status: 'WARN',
      name,
      message: `${rows.length} guard(s) weaker than the default: ${parts.join('; ')}`,
      fix: `fine when you chose it; see them with ${cli} settings --changed, and set one back with ${cli} settings set <key> <default>`,
    });
  } else if (!ownLines.length) out.push({ status: 'OK', name, message: 'no guard is weaker than its default', fix: null });
  out.push(...ownLines);
  const lite = liteLine(config, own);
  if (lite) out.push({ status: 'INFO', name, message: lite, fix: null });
  const internal = internalLine({ config, own, cli });
  if (internal) out.push({ ...internal, name });
  const retired = retiredLine({ own, cli });
  if (retired) out.push({ ...retired, name });
  const routing = classRoutingLine({ own, cli });
  if (routing) out.push({ ...routing, name });
  if (history) out.push(...historyLines(config, { cli, ...history }));
  const pp = own?.protectedPaths;
  if (pp && typeof pp === 'object' && !Array.isArray(pp)) {
    const MG = require('./mergeGuard.js');
    const std = require('./queueConfig.js').STANDARD.protectedPaths;
    const r = MG.resolveProtectedPaths(pp, std);
    if (!r.invalid)
      for (const p of pp.remove ?? []) {
        const text = r.removed.includes(p)
          ? 'is no longer protected'
          : r.floorKept.includes(p)
            ? 'stays protected (it is in the floor, which is never removed)'
            : r.notDefault.includes(p)
              ? 'is not a default path, so nothing was removed'
              : null;
        if (text) out.push({ status: 'INFO', name, message: `protectedPaths.remove: ${p} ${text}`, fix: null });
      }
  }
  return out;
}

// ---- The shared writer --------------------------------------------------------------------------

const SCALAR = '"(?:[^"\\\\]|\\\\.)*"|-?\\d[\\d.eE+-]*|true|false|null';

/** The index of the brace or bracket that closes the one at `at`, skipping strings; -1 when there is none. */
function closeOf(src, at) {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"') {
      for (i++; i < src.length && src[i] !== '"'; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Sets one key in the text of a JSON object file and keeps the rest as written: a scalar is replaced in place; a new key
 * goes last in its object with the indentation of the object's first key; a missing parent object is written as one
 * inline object. Anything unusual is written out again with JSON.stringify (the key order is kept).
 * A task class's model or effort (MODEL-CLASS-SET-1) goes through setClassText, which knows its { model, effort } form.
 * @param {string|null} text the file's text (null or empty: a new file)
 * @param {string[]} segs the key's segments (pathOf)
 * @returns {string|null} the new text (the same text when the value is already set)
 */
function setJsonText(text, segs, value) {
  return segs.length === 3 && MR.classRoute(segs.join('.')) ? setClassText(text, segs, value) : setKeyText(text, segs, value);
}

/**
 * Sets (null: removes) the model or effort of a task class. models.byClass.<class> may hold { model, effort }: then only
 * the asked half changes. Removing the effort takes it out of both places, or the entry's own effort would still apply.
 */
function setClassText(text, segs, value) {
  const [root, field, cls] = segs;
  const blank = !String(text ?? '').trim(); // trim() also drops a byte order mark
  const entry = [root, 'byClass', cls];
  const pair = !blank && isObject(getPath(KK.parseConfigText(text), entry));
  const target = field === 'byClass' && pair ? [...entry, 'model'] : segs;
  if (value !== null) return setKeyText(text, target, value);
  if (blank) return text; // no file, nothing to remove
  const out = removeJsonText(text, target);
  return field === 'effortByClass' && pair ? removeJsonText(out, [...entry, 'effort']) : out;
}

/** setJsonText for every other key. */
function setKeyText(text, segs, value) {
  const bom = /^\uFEFF/.test(String(text ?? '')) ? '\uFEFF' : '';
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  if (!src.trim()) return `${JSON.stringify(setPath({}, segs, value), null, 2)}\n`;
  const obj = JSON.parse(src);
  if (!isObject(obj)) throw new Error('the file must be a JSON object');
  const wantedObj = setPath(obj, segs, value);
  const wanted = JSON.stringify(wantedObj);
  if (JSON.stringify(obj) === wanted) return bom + src;
  const ok = (out) => {
    try {
      return JSON.stringify(JSON.parse(out)) === wanted ? bom + out : null;
    } catch {
      return null;
    }
  };
  const now = getPath(obj, segs);
  const scalar = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
  if (now !== undefined && scalar(now) && scalar(value)) {
    const re = new RegExp(`(${escapeRe(JSON.stringify(segs.at(-1)))}\\s*:\\s*)(${SCALAR})`, 'g');
    for (const m of src.matchAll(re)) {
      const out = ok(`${src.slice(0, m.index)}${m[1]}${JSON.stringify(value)}${src.slice(m.index + m[0].length)}`);
      if (out) return out;
    }
  }
  if (now === undefined) {
    // The deepest object on the way that exists; the key below it gets the rest as one inline value.
    let depth = segs.length - 1;
    while (depth > 0 && !isObject(getPath(obj, segs.slice(0, depth)))) depth--;
    const parent = segs.slice(0, depth);
    const entry = `${JSON.stringify(segs[depth])}: ${JSON.stringify(
      segs.length - depth > 1 ? setPath({}, segs.slice(depth + 1), value) : value,
    )}`;
    const opens = parent.length
      ? [...src.matchAll(new RegExp(`${escapeRe(JSON.stringify(parent.at(-1)))}\\s*:\\s*\\{`, 'g'))].map(
          (m) => m.index + m[0].length - 1,
        )
      : [src.indexOf('{')];
    for (const at of opens) {
      const close = closeOf(src, at);
      if (close < 0) continue;
      const inside = src.slice(at + 1, close);
      let out;
      if (!inside.trim()) out = `${src.slice(0, at + 1)}${entry}${src.slice(close)}`;
      else {
        const first = /^\s*/.exec(inside)[0];
        let last = close - 1;
        while (last > at && /\s/.test(src[last])) last--;
        out = `${src.slice(0, last + 1)},${first || ' '}${entry}${src.slice(last + 1)}`;
      }
      const good = ok(out);
      if (good) return good;
    }
  }
  return `${bom}${JSON.stringify(wantedObj, null, 2)}\n`;
}

/** A deep copy without the key at the segments; an object left empty by it goes too (never the root). */
function withoutPath(o, segs) {
  const copy = { ...o };
  if (segs.length === 1) delete copy[segs[0]];
  else {
    const inner = withoutPath(copy[segs[0]], segs.slice(1));
    if (Object.keys(inner).length) copy[segs[0]] = inner;
    else delete copy[segs[0]];
  }
  return copy;
}

/** The index just after the JSON value that starts at or after `at` (whitespace skipped); -1 when there is none. */
function valueEnd(src, at) {
  let i = at;
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] === '{' || src[i] === '[') {
    const close = closeOf(src, i);
    return close < 0 ? -1 : close + 1;
  }
  const m = new RegExp(`^(?:${SCALAR})`).exec(src.slice(i));
  return m ? i + m[0].length : -1;
}

/**
 * Removes one key from the text of a JSON object file and keeps the rest as written (SETTINGS-HIDE-1, `settings
 * prune`): the key, its value and one comma go; a parent object it leaves empty goes with it. Anything unusual is
 * written out again with JSON.stringify (the key order, the indentation and the line ends are kept). The same text
 * when the file does not set the key.
 * @param {string} text the file's text
 * @param {string[]} segs the key's segments (pathOf)
 * @returns {string}
 */
function removeJsonText(text, segs) {
  const bom = /^\uFEFF/.test(String(text ?? '')) ? '\uFEFF' : '';
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  if (!src.trim()) return String(text ?? '');
  const obj = JSON.parse(src);
  if (!isObject(obj)) throw new Error('the file must be a JSON object');
  if (getPath(obj, segs) === undefined) return bom + src;
  const wantedObj = withoutPath(obj, segs);
  const wanted = JSON.stringify(wantedObj);
  // The key that really goes: the highest parent that would be left empty, below the root.
  let cut = segs.length;
  while (cut > 1 && Object.keys(getPath(obj, segs.slice(0, cut - 1))).length === 1) cut--;
  const leaf = segs[cut - 1];
  const re = new RegExp(`${escapeRe(JSON.stringify(leaf))}\\s*:`, 'g');
  for (const m of src.matchAll(re)) {
    const end = valueEnd(src, m.index + m[0].length);
    if (end < 0) continue;
    let before = m.index - 1;
    while (before >= 0 && /\s/.test(src[before])) before--;
    let out;
    if (src[before] === ',') out = src.slice(0, before) + src.slice(end);
    else {
      let after = end;
      while (after < src.length && /\s/.test(src[after])) after++;
      if (src[after] === ',') {
        after++;
        while (after < src.length && /[ \t]/.test(src[after])) after++;
        if (src[after] === '\r') after++;
        if (src[after] === '\n') after++;
        // The next key keeps the indentation the removed one had.
        let lineStart = m.index;
        while (lineStart > 0 && /[ \t]/.test(src[lineStart - 1])) lineStart--;
        out = src.slice(0, src[lineStart - 1] === '\n' ? lineStart : m.index) + src.slice(after);
      } else out = src.slice(0, m.index) + src.slice(end);
    }
    try {
      if (JSON.stringify(JSON.parse(out)) === wanted) return bom + out;
    } catch {
      // error-ignored: this match was not the key (a string value with the same text); the next one is tried
    }
  }
  // cicd-RV8 (review of SETTINGS-HIDE-1, L1): no match verified, so the file is written out again. It is JSON (JSON.parse
  // above refuses comments), so only the layout can change: the file's own indentation and line ends are kept.
  const indent = /\n([ \t]+)"/.exec(src)?.[1] ?? 2;
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  return `${bom}${JSON.stringify(wantedObj, null, indent).replace(/\n/g, eol)}${eol}`;
}

/**
 * `ravenseat settings prune` as lines: what it removes from queue.config.json, each internal key with its value and the
 * default that then applies (the diff, always shown first), and the next step. A guard set stronger than its default
 * (`keep`) is named as kept, never removed.
 * @param {{ key: string, valueText: string, standardText: string, keep?: boolean }[]} set internalSet
 */
function pruneLines(set, { cli = 'ravenseat', applied = false } = {}) {
  const gone = set.filter((s) => !s.keep);
  // An entry without `why` (an older caller) counts as a guard set stronger, as before.
  const kept = set.filter((s) => s.keep && (s.why ?? 'stronger') === 'stronger');
  const inUse = set.filter((s) => s.keep && s.why && s.why !== 'stronger');
  const keptLines = [];
  if (kept.length)
    keptLines.push(`Kept ${kept.length} internal guard(s) set stronger than the default (removing would weaken them): ${kept.map((s) => `${s.key} ${s.valueText}`).join(', ')}.`);
  if (inUse.length)
    keptLines.push(`Kept ${inUse.length} internal setting(s) that still apply (removing would change what the queue does): ${inUse.map((s) => `${s.key} ${s.valueText}`).join(', ')}.`);
  if (!gone.length) return ['queue.config.json sets no internal setting to prune. Nothing to do.', ...keptLines];
  return [
    `${applied ? 'Removed' : 'Would remove'} ${gone.length} internal setting(s) from queue.config.json (set to the default or no longer a setting, so nothing changes):`,
    ...gone.map((s) => `  - ${s.key}: ${s.valueText} -> default ${s.standardText}`),
    ...keptLines,
    applied ? 'Done. Commit queue.config.json with your other changes.' : `Nothing was changed. Remove them with: ${cli} settings prune --yes`,
  ];
}

module.exports = {
  doctorRows,
  historyLines,
  STORE_TEXT,
  configSavedText,
  pathOf,
  getPath,
  setPath,
  standardOf,
  valueOf,
  valueText,
  optionTextOf,
  weakenTexts,
  optionsOf,
  choiceAlias,
  parseValue,
  needsConfirm,
  settingsView,
  cliLines,
  detailLines,
  matchKeys,
  matchLines,
  suggestKeys,
  warningLines,
  weakenNeedsFlag,
  weakenWarningLine,
  setJsonText,
  internalSet,
  internalLine,
  retiredLine,
  removeJsonText,
  pruneLines,
};
