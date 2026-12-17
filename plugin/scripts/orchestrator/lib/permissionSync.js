// =============================================================
// permissionSync.js: the managed write of Ravenseat's permission rules into the owner's .claude/settings.local.json.
//
// WHY (PERM-5, plans/orchestrator-permissions-2026-12-07.md section 7 layer C): the rules lib/permissionRules.js builds
// from the Permission prompts switches must reach Claude Code's own settings file, and every one of them must be one
// switch away from gone. So Ravenseat records what it wrote in <dataFolder>/permissions-managed.json and only ever
// removes what that record names; everything else in the file is the owner's and keeps its value and order.
// Practice: least privilege, an ownership record (like a package manager's file list), fail closed, atomic writes.
// Prevents: rules no switch can take away, and a tool that eats the owner's own rules.
//
//   plan({ target, dataFolder, rules, adopt, fsImpl })
//     -> { file, recordFile, first, add, remove, adoptable, adopted, changed, error? }
//        add / remove: { allow, ask, additionalDirectories } (the entries this run adds or takes out)
//        adoptable:    the owner's old `Bash(ravenseat <sub>:*)` hand rules a switched-on group now covers
//        adopted:      those of them this run takes out (only with adopt; the managed rules cover them)
//   apply(plan, { fsImpl })  -> { ok, wrote, error? }   writes the record, then the settings file, then the record
//   sync({ ..., dry })       -> { ok, wrote, plan, error?, lines }   plan + apply + the lines setup prints
//   switchesFor(config, queue)  the switches in force: queue.config.json permissions, queue.json permissions on top
//
// Rules of the write:
//   - only <target>/.claude/settings.local.json, and in it only permissions.allow, permissions.ask and
//     permissions.additionalDirectories; never deny, defaultMode or another key, whatever `rules` carries
//   - an entry is recorded only when this run added it; one the file already had is the owner's and never recorded,
//     so it stays when its group goes off. No record file means nothing is removed
//   - the owner's entries keep their order; ours are appended
//   - a file that does not parse, a list of the wrong shape, a record that does not parse or cannot be read, or a write
//     error: nothing is changed, and the reason comes back (setup exits 1)
//   - the record is written first (the old one and this run's additions), so a failed settings write never leaves a
//     rule behind that no record names; on such a failure the old record is put back
//
// Record layout (<dataFolder>/permissions-managed.json, pinned in the tests; PERM-6 and the doctor row read it):
//   { "version": 1, "file": ".claude/settings.local.json", "allow": [], "ask": [], "additionalDirectories": [] }
//
// Used by: setup.mjs (--settings, plain and local; --dry; --adopt-permissions). Tested in:
// lib/__tests__/permissionSync.test.ts and lib/__tests__/setupMerge.test.ts.
// =============================================================
'use strict';

const nodeFs = require('node:fs');
const path = require('node:path');
const FB = require('./store/fileBackend.js');
const SF = require('./stateFile.js'); // parseJson: a leading BOM (an editor's save) is no parse error

const KEYS = Object.freeze(['allow', 'ask', 'additionalDirectories']);
const FILE_REL = '.claude/settings.local.json';
const RECORD_NAME = 'permissions-managed.json';
const RECORD_VERSION = 1;
/** The old hand-rule shape (legacy `:*` prefix form) that may be adopted. */
const HAND_RULE = /^(Bash|PowerShell)\(ravenseat ([A-Za-z0-9][A-Za-z0-9-]*):\*\)$/;

const settingsFile = (target) => path.join(target, '.claude', 'settings.local.json');
const recordFile = (dataFolder) => path.join(dataFolder, RECORD_NAME);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Every ask rule Ravenseat can write (all switches on; ask rules depend on no folder or gate). */
let asks = null;
const askUniverse = () => {
  if (!asks) {
    const all = { enabled: true, queueRead: true, queueWork: true, gitLocal: true, folders: false, checkpoints: true, tests: false };
    asks = new Set(require('./permissionRules.js').rulesFor({ switches: all }).ask);
  }
  return asks;
};
const emptyLists = () => ({ allow: [], ask: [], additionalDirectories: [] });
const stringsOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/** The switches in force: queue.config.json `permissions`, with queue.json `permissions` on top, field by field (Q1). */
function switchesFor(config, queue) {
  const base = isObject(config?.permissions) ? config.permissions : {};
  const own = isObject(queue?.permissions) ? queue.permissions : {};
  return { ...base, ...own };
}

/** Reads a file as text; null when it does not exist. Other read errors throw. */
function readText(file, f) {
  try {
    return f.readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
}

/** The record: { exists, lists } or { error }. */
function readRecord(file, f) {
  let text;
  try {
    text = readText(file, f);
  } catch (e) {
    return { error: `could not read ${file} (${e.message}); Ravenseat no longer knows which rules it wrote` };
  }
  if (text == null) return { exists: false, text: null, lists: emptyLists() };
  let v;
  try {
    v = SF.parseJson(text);
  } catch (e) {
    return { error: `${file} does not parse (${e.message}); Ravenseat no longer knows which rules it wrote. Fix or delete it (deleting means no rule is removed)` };
  }
  if (!isObject(v)) return { error: `${file} is not a JSON object; fix or delete it (deleting means no rule is removed)` };
  return { exists: true, text, lists: { allow: stringsOf(v.allow), ask: stringsOf(v.ask), additionalDirectories: stringsOf(v.additionalDirectories) } };
}

/** The settings file: { text, value } or { error }. A missing file is {}. */
function readSettings(file, f) {
  let text;
  try {
    text = readText(file, f);
  } catch (e) {
    return { error: `could not read ${FILE_REL} (${e.message})` };
  }
  if (text == null) return { text: null, value: {} };
  let value;
  try {
    value = SF.parseJson(text);
  } catch (e) {
    return { error: `${FILE_REL} does not parse (${e.message}); fix it, then run setup --settings again` };
  }
  if (!isObject(value)) return { error: `${FILE_REL} is not a JSON object` };
  if (value.permissions !== undefined && !isObject(value.permissions)) return { error: `${FILE_REL}: permissions is not an object` };
  for (const k of KEYS) {
    const list = value.permissions?.[k];
    if (list !== undefined && !Array.isArray(list)) return { error: `${FILE_REL}: permissions.${k} is not a list` };
  }
  return { text, value };
}

/**
 * What a sync would do. Pure apart from reading the two files.
 * @param {{ target: string, dataFolder: string, rules: { allow?: string[], ask?: string[], additionalDirectories?: string[] },
 *   adopt?: boolean, fsImpl?: typeof nodeFs }} o
 */
function plan({ target, dataFolder, rules, adopt = false, fsImpl } = {}) {
  const f = fsImpl ?? nodeFs;
  const file = settingsFile(target);
  const recordPath = recordFile(dataFolder);
  const base = { file, recordFile: recordPath, first: false, add: emptyLists(), remove: emptyLists(), adoptable: [], adopted: [], changed: false };
  const rec = readRecord(recordPath, f);
  if (rec.error) return { ...base, error: rec.error };
  const cur = readSettings(file, f);
  if (cur.error) return { ...base, error: cur.error };

  const want = { allow: stringsOf(rules?.allow), ask: stringsOf(rules?.ask), additionalDirectories: stringsOf(rules?.additionalDirectories) };
  const value = structuredClone(cur.value);
  const perms = isObject(value.permissions) ? value.permissions : {};
  const add = emptyLists();
  const remove = emptyLists();
  const nextRecord = emptyLists();

  // The old hand rules a switched-on group covers: offered, and taken out only with adopt.
  const ownAllow = Array.isArray(perms.allow) ? perms.allow : [];
  const adoptable = ownAllow.filter((r) => {
    const m = typeof r === 'string' ? HAND_RULE.exec(r) : null;
    return !!m && want.allow.includes(`${m[1]}(ravenseat ${m[2]} *)`) && !rec.lists.allow.includes(r);
  });
  const adopted = adopt ? [...adoptable] : [];

  let touched = false;
  for (const k of KEYS) {
    let list = Array.isArray(perms[k]) ? [...perms[k]] : [];
    // Out: what the record names and the rules no longer want (the last copy, ours were appended), and adopted rules.
    for (const entry of rec.lists[k]) {
      if (want[k].includes(entry)) continue;
      // An ask rule is a guard: only one Ravenseat can write is ever taken out, so a forged record cannot remove the
      // owner's own ask (taking out an allow or a folder only narrows, the safe direction).
      if (k === 'ask' && !askUniverse().has(entry)) continue;
      const at = list.lastIndexOf(entry);
      if (at >= 0) {
        list.splice(at, 1);
        remove[k].push(entry);
      }
    }
    if (k === 'allow' && adopted.length) list = list.filter((r) => !adopted.includes(r));
    // Still ours: recorded, still wanted and still in the file.
    for (const entry of rec.lists[k]) if (want[k].includes(entry) && list.includes(entry) && !nextRecord[k].includes(entry)) nextRecord[k].push(entry);
    // In: wanted and not in the file; recorded as ours.
    for (const entry of want[k]) {
      if (list.includes(entry)) continue;
      list.push(entry);
      add[k].push(entry);
      nextRecord[k].push(entry);
    }
    const changedHere = add[k].length > 0 || remove[k].length > 0 || (k === 'allow' && adopted.length > 0);
    if (!changedHere) continue;
    touched = true;
    // A list Ravenseat emptied goes, so switching everything off gives the owner's file back.
    if (list.length === 0 && remove[k].length > 0 && add[k].length === 0) delete perms[k];
    else perms[k] = list;
  }
  if (touched) {
    if (Object.keys(perms).length === 0) delete value.permissions;
    else value.permissions = perms;
  }

  const recordText = FB.jsonText({ version: RECORD_VERSION, file: FILE_REL, ...nextRecord });
  let settingsText = null;
  if (touched) {
    const next = `${JSON.stringify(value, null, 2)}\n`;
    settingsText = cur.text?.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next;
    if (cur.text === settingsText) settingsText = null;
  }
  // No record is made while there is nothing to record and none existed (the master off on a first run).
  const recordChanged = rec.text !== recordText && (rec.exists || KEYS.some((k) => nextRecord[k].length > 0));
  return {
    ...base,
    first: !rec.exists,
    add,
    remove,
    adoptable,
    adopted,
    changed: settingsText != null || recordChanged,
    settingsText,
    recordText,
    recordChanged,
    // The record written before the settings file: the old entries and this run's additions, so a failed write in
    // between never leaves a rule that no record names.
    guardText: FB.jsonText({
      version: RECORD_VERSION,
      file: FILE_REL,
      ...Object.fromEntries(KEYS.map((k) => [k, [...new Set([...rec.lists[k], ...add[k]])]])),
    }),
    oldRecordText: rec.text,
  };
}

/** Writes what plan() decided: the guard record, the settings file, the final record. Never throws. */
function apply(p, { fsImpl } = {}) {
  const f = fsImpl ?? nodeFs;
  if (p.error) return { ok: false, wrote: false, error: p.error };
  if (!p.changed) return { ok: true, wrote: false };
  const write = (file, text) => FB.writeText(file, text, { fs: f, json: true });
  let onDisk = p.oldRecordText;
  if (p.settingsText != null) {
    if (p.guardText !== onDisk) {
      try {
        write(p.recordFile, p.guardText);
        onDisk = p.guardText;
      } catch (e) {
        return { ok: false, wrote: false, error: `could not write ${p.recordFile} (${e.message}); ${FILE_REL} not changed` };
      }
    }
    try {
      write(p.file, p.settingsText);
    } catch (e) {
      // Put the old record back; best effort (the guard record only names more rules, which removes nothing of the owner's).
      if (onDisk !== p.oldRecordText)
        try {
          if (p.oldRecordText == null) f.rmSync(p.recordFile, { force: true });
          else write(p.recordFile, p.oldRecordText);
        } catch {
          /* error-ignored: the guard record names a superset, which removes nothing of the owner's */
        }
      return { ok: false, wrote: false, error: `could not write ${FILE_REL} (${e.message}); not changed` };
    }
  }
  if ((p.recordChanged || p.settingsText != null) && p.recordText !== onDisk) {
    try {
      write(p.recordFile, p.recordText);
    } catch (e) {
      // The rules are written; the record on disk still names at least them (the guard), so none is left unswitchable.
      return { ok: false, wrote: true, error: `could not write ${p.recordFile} (${e.message}); the rules are in ${FILE_REL}, run setup --settings again` };
    }
  }
  return { ok: true, wrote: true };
}

const count = (lists) => KEYS.reduce((n, k) => n + lists[k].length, 0);

/** The lines setup prints for a plan (and the apply result). */
function linesFor(p, { dry = false, result = null } = {}) {
  const head = `permissions (${FILE_REL})`;
  const error = result?.error ?? p.error;
  if (error) return [`${head}: not changed: ${error}`];
  const out = [];
  const would = dry ? 'would ' : '';
  const n = count(p.add) + count(p.remove);
  if (n === 0 && !p.adopted.length) out.push(`${head}: up to date; switch the rules in ravenseat settings permissions`);
  else {
    out.push(
      `${head}: ${would}add ${count(p.add)}, ${would}remove ${count(p.remove)} of the rules Ravenseat manages` +
        `${p.first ? ' (the exact rules below)' : ''}; switch them in ravenseat settings permissions`,
    );
    for (const k of KEYS) for (const e of p.add[k]) out.push(`  + ${k} ${e}`);
    for (const k of KEYS) for (const e of p.remove[k]) out.push(`  - ${k} ${e}`);
  }
  if (p.adopted.length) out.push(`${dry ? 'would adopt' : 'adopted'} (your hand rules, now covered by the managed rules): ${p.adopted.join(', ')}`);
  else if (p.adoptable.length)
    out.push(
      `can be adopted (your own rules that a switched-on group covers; kept until you choose): ${p.adoptable.join(', ')}. ` +
        'Run ravenseat setup --settings --adopt-permissions to let the switches manage them.',
    );
  return out;
}

/** plan + apply (unless dry) + the lines. */
function sync({ target, dataFolder, rules, dry = false, adopt = false, fsImpl } = {}) {
  const p = plan({ target, dataFolder, rules, adopt, fsImpl });
  if (p.error) return { ok: false, wrote: false, plan: p, error: p.error, lines: linesFor(p, { dry }) };
  const result = dry ? { ok: true, wrote: false } : apply(p, { fsImpl });
  return { ok: result.ok, wrote: result.wrote, plan: p, error: result.error, lines: linesFor(p, { dry, result }) };
}

module.exports = { plan, apply, sync, linesFor, switchesFor, settingsFile, recordFile, RECORD_VERSION, FILE_REL };
