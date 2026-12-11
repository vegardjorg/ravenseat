// =============================================================
// quarantine.js: the flaky-test quarantine (FLAKY-Q, setting gates.quarantine: 'off' by default, or 'report').
//
// Why: on 10.12 main's full gate was red three times on load alone (vitest worker RPC timeouts, wall-clock tests at
// 52-171 s each); each file passed alone (FR-24, FR-54, FR-55). The flaky rerun (lib/trackFlaky.js) catches a test that
// passes on the second try; a test that is known to fail under load can fail twice. Standard practice for that: a
// quarantine list where every entry has an owner and an expiry date, so a known flaky test is tracked, not ignored
// forever. This module extends the flaky check (it runs after the reruns, on what is still red); it never duplicates it.
//
// The list: <dataFolder>/quarantine.json, written by the owner (adding an entry changes what a gate proves, so it is an
// owner action; the queue data folder is not writable for tracks):
//   { "entries": [ { "test": "path/to/file.test.ts", "reason": "...", "added_by": "owner", "expires": "2026-12-31" } ] }
// A plain array of entries is read too. `test` is a test file as vitest names it (repo-relative, forward slashes); a
// backslash or a leading ./ is normalised away. Every field is required; an entry without one, or with an expiry that
// is not a real YYYY-MM-DD date, is ignored and named. An entry is valid through its expiry date (UTC) and expired
// after it: an expired entry counts as not quarantined (the red stands) and pulse names it.
//
// The rule (decide), only with gates.quarantine 'report':
//   - The run turns green-with-note only when EVERY command still red after the reruns is explained: its known failing
//     test files are all under a live entry AND its output shows nothing red but failing tests (testsOnlyRed: a vitest
//     summary with failed files, no coverage threshold missed, no error that is not an RPC timeout), or (the load note) it was red only on vitest worker RPC timeouts with no
//     failing test. One command red for any other reason (a real failing test, unknown files, a linter, a time-out, a
//     stall, a database refusal) keeps the whole run red, and the quarantine lines still say which red files were
//     quarantined. All or nothing: a partial clearing would hide which command was really red.
//   - The note names the quarantined files with owner, expiry and reason; the evidence entry records them
//     (`quarantined`), so a green with a note is never taken for a plain green.
// With 'off' (or any other value) nothing changes: today's behaviour, no lines, no reading of the file.
//
//   setup(config)                    { mode: 'off'|'report' }
//   listFile(folder)                 <folder>/quarantine.json
//   parse(json)                      { entries, invalid: [{ index, why }] }
//   read(file)                       parse of the file; a missing file is an empty list, a broken one one invalid row
//   today(now)                       'YYYY-MM-DD' (UTC)
//   expired(entry, day)              true after the entry's expiry date
//   normaliseTest(id)                the comparable form of a test file id
//   rpcTimeoutOnly(output)           true for a vitest run red only on worker RPC timeouts, no failing test
//   decide({...})                    { green, files, entries, loadNotes, expired, lines }
//   applyToRun({...})                decide with the setting and the list read: the one call gates.mjs makes
//   pulseItems({ config, folder })   the pulse's QUARANTINE item for expired or invalid entries (only with 'report')
//
// Pure apart from read/applyToRun/pulseItems (one file read, fail safe: unreadable = no quarantine, the red stands).
// Tested in lib/__tests__/quarantine.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE_NAME = 'quarantine.json';
const MODES = ['off', 'report'];

/** The setting: 'report' turns the quarantine on, anything else is off (the default). */
function setup(config) {
  const v = config?.gates?.quarantine;
  return { mode: v === 'report' ? 'report' : 'off' };
}

function listFile(folder) {
  return path.join(String(folder ?? ''), FILE_NAME);
}

function normaliseTest(id) {
  return String(id ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '');
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A real calendar date in YYYY-MM-DD form (2026-02-30 is not one). */
function realDay(s) {
  const m = DAY.exec(String(s ?? ''));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** The entries of a parsed quarantine file; the ones missing a field are left out and named in `invalid`. */
function parse(json) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.entries) ? json.entries : null;
  if (!list) return { entries: [], invalid: json == null ? [] : [{ index: null, why: 'no "entries" list' }] };
  const entries = [];
  const invalid = [];
  list.forEach((raw, index) => {
    const test = normaliseTest(raw?.test);
    const missing = [];
    if (!test) missing.push('test');
    if (!text(raw?.reason)) missing.push('reason');
    if (!text(raw?.added_by)) missing.push('added_by');
    if (!text(raw?.expires)) missing.push('expires');
    if (missing.length) return invalid.push({ index, test: test || null, why: `missing ${missing.join(', ')}` });
    if (!realDay(text(raw.expires))) return invalid.push({ index, test, why: `expires "${text(raw.expires)}" is not a YYYY-MM-DD date` });
    entries.push({ test, reason: text(raw.reason), added_by: text(raw.added_by), expires: text(raw.expires) });
  });
  return { entries, invalid };
}

/** The list in a file. Missing: empty. Unreadable or broken JSON: empty with one invalid row (the red stands). */
function read(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' ? { entries: [], invalid: [] } : { entries: [], invalid: [{ index: null, why: 'the file could not be read' }] };
  }
  try {
    return parse(JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw));
  } catch {
    return { entries: [], invalid: [{ index: null, why: 'the file is not valid JSON' }] };
  }
}

function today(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/** Valid through its expiry day, expired after it (string compare is date order for YYYY-MM-DD). */
function expired(entry, day) {
  return !realDay(entry?.expires) || String(entry.expires) < String(day);
}

const ANSI = /\u001b\[[0-9;]*m/g;
const RPC = /\[vitest-(?:worker|pool)\]:\s*Timeout calling "|Timeout calling "on[A-Za-z]+"/;
const RPC_LINE = new RegExp(RPC.source, 'g');
// An error headline (`Error: ...`, `TypeError: ...`, `AssertionError ...` at the start of a line) or a vitest error
// heading. Stack frames (`at ...`, `❯ ...`) are not headlines.
const ERROR_HEAD = /^\s*(?:[A-Za-z]*Error\b[:\s]|Unhandled Rejection\b|Unhandled Error\b)/;
// Coverage below its threshold (vitest: `ERROR: Coverage for lines (80%) does not meet global threshold (90%)`).
const COVERAGE = /coverage\b.*\bdoes not meet\b|\bthreshold\b.*\bnot met\b/i;

const plain = (output) => String(output ?? '').replace(ANSI, '');

/** vitest's `Errors  N error(s)` summary count, 0 when the line is absent. */
function errorCount(out) {
  const m = out.match(/^\s*Errors\s+(\d+)\s+errors?\b/m);
  return m ? Number(m[1]) : 0;
}

/**
 * A reason other than failing tests in a vitest output (review M1, M2): a coverage threshold missed, vitest's Errors
 * count above the number of worker RPC timeout lines, or an error headline that is not an RPC timeout. Such a red is
 * never cleared by the quarantine, even when every failing test file is quarantined.
 */
function otherFailure(output) {
  const out = plain(output);
  if (COVERAGE.test(out)) return true;
  if (errorCount(out) > (out.match(RPC_LINE) ?? []).length) return true;
  return out.split(/\r?\n/).some((l) => ERROR_HEAD.test(l) && !RPC.test(l));
}

/**
 * A red that its failing test files alone explain (review M2): a vitest summary with failed test files and no other
 * failure in the output. An unknown output (null) explains nothing.
 */
function testsOnlyRed(output) {
  if (output == null) return false;
  const out = plain(output);
  const files = out.match(/^\s*Test Files\s+(.+)$/m);
  if (!files || !/\b\d+\s+failed\b/.test(files[1])) return false;
  return !otherFailure(out);
}

/**
 * A vitest run whose only error is a worker RPC timeout (`[vitest-worker]: Timeout calling "onTaskUpdate"`): the summary
 * shows test files and tests, none failed, no FAIL line, and no other failure (otherFailure: Errors count at most the RPC
 * lines, every error headline an RPC timeout, no coverage threshold missed). Load on the machine, not a failing test.
 */
function rpcTimeoutOnly(output) {
  const out = plain(output);
  if (!RPC.test(out)) return false;
  const files = out.match(/^\s*Test Files\s+(.+)$/m);
  const tests = out.match(/^\s*Tests\s+(.+)$/m);
  if (!files || !tests) return false;
  if (/\bfailed\b/.test(files[1]) || /\bfailed\b/.test(tests[1])) return false;
  if (!/\bpassed\b/.test(tests[1])) return false;
  // A reporter FAIL line (` FAIL  file > test` or `× test`) means a test failed after all.
  if (/^\s*(?:FAIL|×|✗)\s/m.test(out)) return false;
  return !otherFailure(out);
}

const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * The verdict on what is still red after the reruns.
 *   mode        'off' | 'report'
 *   failed      the commands still red
 *   filesOf     (command) => the known failing test files, or null (not known)
 *   outputOf    (command) => its last red output, or null
 *   notEligible (command) => true for a time-out, a stall, a skipped command or a database refusal (never cleared)
 *   timedOut    true when the run as a whole stopped at a budget (never cleared)
 *   entries     the parsed entries; invalid: the parse's invalid rows (named)
 *   day         'YYYY-MM-DD'
 *   file        the list's path, for the lines
 */
function decide({ mode = 'off', failed = [], filesOf = () => null, outputOf = () => null, notEligible = () => false, timedOut = false, entries = [], invalid = [], day = today(), file = FILE_NAME } = {}) {
  const none = { green: false, files: [], entries: [], loadNotes: [], expired: [], lines: [] };
  if (mode !== 'report' || !failed.length) return none;
  const live = new Map();
  const dead = new Map();
  for (const raw of entries) {
    const e = { ...raw, test: normaliseTest(raw?.test) };
    if (e.test) (expired(e, day) ? dead : live).set(e.test, e);
  }
  const lines = [];
  for (const bad of invalid)
    lines.push(`QUARANTINE: ${bad.index == null ? file : `entry ${bad.index + 1}${bad.test ? ` (${bad.test})` : ''} in ${file}`} ignored: ${bad.why}.`);
  const files = [];
  const used = [];
  const loadNotes = [];
  const expiredHit = [];
  const realRed = [];
  const otherRed = [];
  let cleared = 0;
  for (const command of failed) {
    if (notEligible(command)) continue;
    const known = filesOf(command);
    const list = Array.isArray(known) ? known.map(normaliseTest).filter(Boolean) : null;
    if ((!list || !list.length) && rpcTimeoutOnly(outputOf(command))) {
      loadNotes.push(command);
      cleared++;
      continue;
    }
    if (!list || !list.length) continue;
    // Review M2: the files clear a command only when they are its whole red (a vitest summary with failed files and no
    // other failure: no lint, coverage or unhandled error beside them). Otherwise it stays red, named below.
    const testsOnly = testsOnlyRed(outputOf(command));
    if (!testsOnly) otherRed.push(command);
    let all = testsOnly;
    for (const f of list) {
      const e = live.get(f);
      if (e) {
        if (!files.includes(f)) {
          files.push(f);
          used.push(e);
        }
        continue;
      }
      all = false;
      if (dead.has(f) && !expiredHit.some((x) => x.test === f)) expiredHit.push(dead.get(f));
      else if (!dead.has(f) && !realRed.includes(f)) realRed.push(f);
    }
    if (all) cleared++;
  }
  const green = cleared === failed.length && !timedOut;
  for (const e of expiredHit)
    lines.push(
      `QUARANTINE: ${e.test} is red and its quarantine entry expired on ${e.expires} (owner ${e.added_by}); it counts as red. ` +
        `The owner renews or removes the entry in ${file}.`,
    );
  for (const c of loadNotes)
    lines.push(
      `LOAD NOTE: \`${c}\` was red only on vitest worker RPC timeouts, with no failing test: machine load, not a test ` +
        `failure${green ? '; counted as green' : ''}.`,
    );
  for (const c of otherRed)
    lines.push(`QUARANTINE: \`${c}\` is red for more than its failing test files (or its output is not known); it is never cleared.`);
  if (files.length) {
    const named = used.map((e) => `${e.test} (owner ${e.added_by}, expires ${e.expires}: ${e.reason})`).join('; ');
    lines.push(
      green
        ? `QUARANTINE: the only red ${plural(files.length, 'test file is', 'test files are')} quarantined: ${named}. Green with ` +
            'this note: it does not prove those tests pass.'
        : `QUARANTINE: ${files.length} red ${plural(files.length, 'file is', 'files are')} quarantined (${files.join(', ')}), but ` +
            `${realRed.length || expiredHit.length ? `${[...realRed, ...expiredHit.map((e) => e.test)].join(', ')} ${plural(realRed.length + expiredHit.length, 'is', 'are')} not` : 'another red is not'}; the run stays red.`,
    );
  }
  return { green, files: green ? files : [], entries: green ? used : [], loadNotes: green ? loadNotes : [], expired: expiredHit, lines };
}

/** decide with the setting and the list read from the queue data folder: the one call gates.mjs makes. Fail safe. */
function applyToRun({ config, folder, now = Date.now(), ...rest } = {}) {
  const { mode } = setup(config);
  if (mode !== 'report' || !rest.failed?.length) return decide({ mode: 'off' });
  try {
    const file = listFile(folder);
    const { entries, invalid } = read(file);
    return decide({ ...rest, mode, entries, invalid, day: today(now), file });
  } catch {
    // error-ignored: no quarantine is the safe direction (the red stands)
    return decide({ mode: 'off' });
  }
}

/** The pulse's item: expired or invalid entries, only while the quarantine is on. Never throws. */
function pulseItems({ config, folder, now = Date.now() } = {}) {
  try {
    if (setup(config).mode !== 'report') return [];
    const file = listFile(folder);
    const { entries, invalid } = read(file);
    const day = today(now);
    const dead = entries.filter((e) => expired(e, day));
    const parts = [];
    if (dead.length) parts.push(`${dead.length} expired (${dead.map((e) => `${e.test}, ${e.expires}`).join('; ')}): a red there blocks again`);
    if (invalid.length) parts.push(`${invalid.length} ignored as invalid`);
    return parts.length ? [`QUARANTINE ${parts.join(', ')}. For the owner: renew (a new expires) or remove them in ${file}.`] : [];
  } catch {
    return [];
  }
}

module.exports = { FILE_NAME, MODES, setup, listFile, parse, read, today, expired, normaliseTest, rpcTimeoutOnly, otherFailure, testsOnlyRed, decide, applyToRun, pulseItems };
