// =============================================================
// testRoom.js: how many new test lines a task has room for (config().testWeakening.room: off, warn or stop).
//
// Why: tests grow faster than the code they cover, and a text rule did not stop it. The precheck and `receive` ask the
// same function here, so both give the same answer; merge never asks.
// Everything that decides the room: the task's own diff, the fix rounds the queue has recorded, and the project's extra
// test paths (testWeakening.testPaths, in the guarded settings file). There is no flag and no task field.
// Limits: a comment counts as a line; Rust tests inside src/ count as code; a hand-written file named .snap is not counted.
// =============================================================
'use strict';

const TW = require('./testWeakening.js');

const MODES = ['off', 'warn', 'stop'];
const FLOOR = 100;
const CODE_SHARE = 0.5;
const PER_FIX_ROUND = 40;
/** One line per started 120 characters, so joining lines does not make a test smaller. */
const LINE_CHARS = 120;
const LARGEST = 3;

/** The diff both callers read. No renames: a moved file is then its removed and its added lines, which cancel out. */
const DIFF_ARGS = Object.freeze(['-U0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/']);

/** Written by a tool, or not the project's own: counted on neither side, also under a test folder. */
const NOT_COUNTED = /(?:^|\/)(?:node_modules|__snapshots__)\/|\.(?:snap|ambr)$/i;
const LOCK_NAMES = new Set(require('./lockfiles.js').LOCKS.flatMap(([, locks]) => locks));
/** Code beyond the languages testWeakening.js knows tests for. Data and docs (.json, .yaml, .md) are left out: they give no room. */
const MORE_CODE = /\.(?:c|cc|cpp|cxx|h|hh|hpp|m|mm|dart|lua|sql|sh|bash|ps1|psm1|vue|svelte|astro|css|scss|sass|less|html|zig|clj|hs|ml|r|jl|fs|vb|tf|proto|graphql)$/i;

/** A line that opens a new test or group, and the names Python and Go give a test. */
const OPENS = /^\s*(?:it|test|describe)(?:\.\w+)*\s*[(`]/;
const OTHER_HEAD = /^\s*(?:(?:async\s+)?def\s+(test_\w+)|func\s+(Test\w+))/;

const units = (line) => Math.ceil(line.trim().length / LINE_CHARS);
const sum = (lines) => lines.reduce((n, l) => n + units(l), 0);
/** Text from the diff on one line: no control characters (it is printed), and short. */
const clean = (s) => String(s).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, 80);
const nameOf = (line) => TW.TEST_HEAD.exec(line)?.[2] ?? OTHER_HEAD.exec(line)?.slice(1).find(Boolean) ?? null;

/** off, warn or stop; an unknown value is the default, and off when the whole test check is off. */
function modeOf(setup) {
  if (setup?.enabled === false) return 'off';
  return MODES.includes(setup?.room) ? setup.room : 'warn';
}

function sideOf(p, testPaths) {
  const name = p.split('/').pop();
  if (NOT_COUNTED.test(p) || LOCK_NAMES.has(name)) return null;
  if (TW.isTestText(p, testPaths)) return 'test';
  return TW.CODE_EXT.test(name) || MORE_CODE.test(name) ? 'code' : null;
}

/** The new test cases in one file, each from its first line to the next case (or the end of the added stretch). */
function newCases(f, path, moved) {
  const out = [];
  for (const block of f.blocks ?? []) {
    let open = null;
    for (const line of block) {
      const name = nameOf(line);
      if (name !== null || OPENS.test(line)) {
        open = name === null || moved.has(line.trim()) ? null : { path, name: clean(name), lines: 0 };
        if (open) out.push(open);
      }
      if (open) open.lines += units(line);
    }
  }
  return out;
}

const largest = (list) => list.filter((x) => x.lines > 0).sort((a, b) => b.lines - a.lines).slice(0, LARGEST);

/**
 * The room and the use of one task: net new test lines <= max(100, half the new code lines) + 40 per recorded fix round.
 * A code line whose text was also removed in the diff is moved, not new. Pure.
 * @param {object[]} files testWeakening.parseDiff's files
 * @param {{ fixRounds?: number, testPaths?: string[] }} [o]
 */
function testRoom(files, { fixRounds = 0, testPaths = [] } = {}) {
  const moved = new Set(files.flatMap((f) => f.removed.map((l) => l.trim())));
  const perFile = [];
  const cases = [];
  const removedTitles = [];
  const addedTests = [];
  let code = 0;
  let use = 0;
  for (const f of files) {
    const path = f.to ?? f.from ?? '';
    const side = sideOf(path, testPaths);
    if (side === 'code') code += sum(f.added.filter((l) => !moved.has(l.trim())));
    if (side !== 'test') continue;
    const lines = sum(f.added) - sum(f.removed);
    use += lines;
    perFile.push({ path: clean(path), lines });
    cases.push(...newCases(f, clean(path), moved));
    addedTests.push(f.added.join('\n'));
    for (const l of f.removed) if (nameOf(l) !== null) removedTitles.push({ path: clean(path), name: nameOf(l) });
  }
  const stillThere = addedTests.join('\n');
  const rounds = Number.isInteger(fixRounds) && fixRounds > 0 ? fixRounds : 0;
  const room = Math.max(FLOOR, Math.floor(code * CODE_SHARE)) + PER_FIX_ROUND * rounds;
  return {
    room, use, code, rounds, over: use > room,
    // A file with no new case in it (test data, a helper) is listed as a whole, so the reader sees what fills the room.
    largest: largest([...cases, ...perFile.filter((f) => !cases.some((c) => c.path === f.path))]),
    deleted: removedTitles.filter((x) => !stillThere.includes(x.name)).map((x) => ({ path: x.path, name: clean(x.name) })),
  };
}

/** testRoom from the text of `git diff DIFF_ARGS`; `fresh` = files git does not track yet, { path, text }. null = no text: not checked. */
function fromDiff(text, { fresh = [], ...o } = {}) {
  if (typeof text !== 'string') return null;
  const untracked = fresh.map((x) => {
    const added = x.text.split(/\r?\n/);
    return { from: null, to: x.path, added, removed: [], blocks: [added] };
  });
  return testRoom([...TW.parseDiff(text), ...untracked], o);
}

const NOT_CHECKED = 'Test size: not checked (the diff or the queue could not be read). Nothing stops on it.';

/** What the reader sees over the room, at most 8 lines: the room and the use, what is largest, and the ways out. */
function message(r, { stop }) {
  const rounds = r.rounds ? `, plus ${PER_FIX_ROUND} for each of its ${r.rounds} fix round(s)` : '';
  return [
    `${stop ? 'TEST SIZE' : 'WARN test size'}: this task adds ${r.use} lines of tests and has room for ${r.room} (half of its ${r.code} new code lines, but at least ${FLOOR}${rounds}).`,
    `Every line that is not blank counts, in test files and in test folders, also test data; a long line counts once per ${LINE_CHARS} characters.`,
    'The largest new tests:',
    ...r.largest.map((x) => `  - ${x.lines} lines: ${x.name ? `'${x.name}' in ` : ''}${x.path}`),
    'Ways out: join cases that differ only in values into one table, drop a case nobody asked for, or remove an old test that covers the same.',
    stop ? 'The task is not received before it fits. No flag and no task field gives more room.' : 'This is only a warning; nothing stops on it.',
  ];
}

/** The "Test room" section of the review package: the numbers, and the tests that are gone (by title). */
function packageSection(r, { max = 30 } = {}) {
  const head = ['', '## Test room', ''];
  if (!r) return [...head, `- ${NOT_CHECKED}`];
  const titles = r.deleted.slice(0, max).map((d) => `- \`${d.path}\`: '${d.name.replace(/`/g, "'")}'`);
  return [
    ...head,
    `Net new test lines: ${r.use}. Room: ${r.room} (${r.code} new code lines, ${r.rounds} fix round(s)).${r.over ? ' OVER the room.' : ''}`,
    r.deleted.length ? 'Deleted tests (the title is nowhere in the new test lines):' : 'No test title was deleted.',
    ...titles,
    ...(r.deleted.length > max ? [`- … and ${r.deleted.length - max} more`] : []),
  ];
}

/** What receive keeps on the task. A task without it (older, or not checked) has an unknown room and use, never 0. */
const record = (r, { at, tip }) => ({ at, tip: tip ?? null, room: r.room, use: r.use, code: r.code, rounds: r.rounds });

/** The line in a task's mission, or null when the setting is off. */
function missionLine(setup) {
  if (modeOf(setup) === 'off') return null;
  return `- [ ] Test size: new test lines minus removed ones, test data too, are at most half of your new code lines (${FLOOR} is always fine), plus ${PER_FIX_ROUND} for each fix round.`;
}

module.exports = { MODES, DIFF_ARGS, NOT_CHECKED, modeOf, testRoom, fromDiff, message, packageSection, record, missionLine };
