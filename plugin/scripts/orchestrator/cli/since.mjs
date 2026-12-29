// =============================================================
// cli/since.mjs: `ravenseat since`, what happened while you were away (roadmap 3e AW-4).
//
//   ravenseat since [--window last-seen|24h|7d] [--brief] [--json] [--mark] [--max <n>]
//
// --brief (BRIEF-1): the short, phone-friendly morning brief instead (lib/morningBrief.js, at most 14 lines): work,
// cost, machine, stops with their cause, what waits by kind, the unpushed count (never a push suggestion) and at most
// three suggestions with their commands. A newer Ravenseat gets one line, from the cache only (UPDATE-TELL-1); never with
// --json, for an agent or in CI. With --json: { window, brief: [lines] }.
//
// Why: the morning question "what happened while I was away?" took several commands (cost, decide, the time log), and
// Claude had to read each to answer it. This is one read: the window line, four parts of one line each (Done, Stuck,
// Waiting on you, Spend; a part that could not be read says `not read: <what> -> <why>`) and the latest events, newest
// first, failures marked with x. The numbers and the events are lib/awaySummary.js, the same join as the board's
// "Since you left" band, so the terminal, the board and Claude never disagree.
//
// The window: since last seen (default; the seen mark in <dataFolder>/seen.json, lib/seenMark.js), 24h or 7d. Without a
// mark, or one older than 7 days, it shows the last 24 hours and says so. --mark sets the mark to now AFTER printing,
// so the next run starts here (the board's "Mark seen" does the same). Without --mark nothing is written.
// What waits on the owner is grouped (FL-3, lib/awaySummary.js digestGroups) in this order: Decide before build, You
// must do yourself, Before release, Small findings to batch, Operations, numbered 1..n once with the [id] after each
// number, so the owner can answer "1, 3 as recommended". Empty groups are left out.
// --json: { window, counts, events, total_events, more, empty, seen, groups }. --max: how many events (default 20; 0 = all).
// Exit codes: 0, 2 on a usage error (nothing is written then).
//
// Used by: queue.mjs (dispatch). Tested in: __tests__/sinceFlow.test.ts.
// =============================================================

import { a, CLI, CONFIG, FOLDER, MAIN_TREE, read, require, ROOT, TIME_LOG, TK } from './context.mjs';
import { baseRedLine, heldBatch } from './baseHealth.mjs';
import { currentInbox, decisionJson, saveListIds } from './decide.mjs';

const AWAY = require('./lib/awaySummary.js');
const SEEN = require('./lib/seenMark.js');
const TA = require('./lib/timeLogArchive.js');
const QARCH = require('./lib/queueArchive.js');
const BRIEF = require('./lib/morningBrief.js');

const USE = 'Use: ravenseat since [--window last-seen|24h|7d] [--brief] [--json] [--mark] [--max <n>]';
/** The events shown by default in the terminal. */
const MAX_DEFAULT = 20;

/** The arguments after the command word, or the reason they are wrong. */
export function parseSinceArgs(args) {
  const out = { window: null, json: false, mark: false, brief: false, max: MAX_DEFAULT };
  for (let i = 0; i < args.length; i += 1) {
    const x = args[i];
    if (x === '--json') out.json = true;
    else if (x === '--brief') out.brief = true;
    else if (x === '--mark') out.mark = true;
    else if (x === '--window' || x === '--max') {
      const v = args[i + 1];
      if (v == null || v.startsWith('--')) return { error: `${x} needs a value` };
      i += 1;
      if (x === '--window') {
        if (!AWAY.WINDOWS.includes(v)) return { error: `--window is ${AWAY.WINDOWS.join(', ')}` };
        out.window = v;
      } else {
        if (!/^\d+$/.test(v)) return { error: '--max is a whole number (0 = all)' };
        out.max = Number(v) || Infinity;
      }
    } else return { error: x.startsWith('-') ? `unknown flag ${x}` : `unexpected argument "${x}"` };
  }
  return out;
}

/**
 * The grouped digest of what waits (FL-3, lib/awaySummary.js digestGroups): decide's items, plus what is no decision:
 * a held push (Before release), the batch queue (Small findings to batch) and a red base (Operations). The group of an
 * owner question comes from its `kind` field when that names a group. Each extra part that cannot be read is left out.
 */
function digest(queue, inbox) {
  const items = require('./lib/awayStops.js').stopsFirst(decisionJson(inbox).items);
  const kinds = {};
  for (const [id, q] of Object.entries(queue.question ?? {})) if (q?.kind) kinds[id] = String(q.kind);
  const extra = [];
  try {
    const held = heldBatch();
    if (held) extra.push({ group: 'release', id: 'push', text: held.line });
  } catch {
    /* no git or no remote: no held push line */
  }
  const batched = (queue.tasks ?? []).filter((o) => o.batched === true && o.status === 'waiting').map((o) => o.id);
  if (batched.length)
    extra.push({
      group: 'batch',
      id: 'batch',
      text: `${batched.length} small ${batched.length === 1 ? 'task waits' : 'tasks wait'} in the batch queue (${batched.join(', ')})`,
    });
  try {
    const red = baseRedLine();
    if (red) extra.push({ group: 'ops', id: 'base', text: red });
  } catch {
    /* the base health cache could not be read */
  }
  return AWAY.digestGroups({ items, extra, kinds });
}

export function cmdSince() {
  const o = parseSinceArgs(a.slice(1));
  if (o.error) {
    console.error(`${o.error}\n${USE}`);
    process.exitCode = 2;
    return;
  }
  const now = Date.now();
  const seen = SEEN.readSeen(FOLDER);
  const w = AWAY.resolveWindow({ choice: o.window ?? 'last-seen', seen, now });
  // With the archived tasks and the time log's monthly archives (from the window's month on), so no number changes
  // when a task or a row moves to an archive.
  const queue = QARCH.withArchive(read(), FOLDER);
  let rows = [];
  try {
    rows = TK.readRows(TA.readText(TIME_LOG, { from: w.from }));
  } catch {
    rows = []; // no time log yet: the queue's own times still count
  }
  // What waits on the owner now, the same list as `ravenseat decide` and the board (null: it could not be built).
  let waiting = null;
  let groups = null;
  try {
    const live = read();
    const inbox = currentInbox(live, { now });
    waiting = inbox.count;
    // Always grouped (report.groupQuestions retired in SETTINGS-CUT-B).
    groups = digest(live, inbox);
    // The digest numbers its items 1..n; save that order so `decide --ids 1,3` right after maps through it, not
    // through decide's own list (a number that is no open decision is then refused by name).
    if (groups) saveListIds(groups.flatMap((g) => g.items.map((i) => i.id)), 'since');
  } catch {
    waiting = null;
    groups = null;
  }
  const s = AWAY.awaySummary({ queue, rows, from: w.from, to: w.to, waiting, max: o.max });
  if (o.brief) {
    // BRIEF-1: the short morning brief (lib/morningBrief.js); the unpushed count only, never a push suggestion.
    let unpushed = null;
    try {
      unpushed = heldBatch()?.batch?.commits ?? null;
    } catch {
      unpushed = null; // no git or no remote: the line is left out
    }
    const quiet = require('./lib/queueUpdate.js').quietReason({ argv: a, env: process.env, inWorktree: ROOT !== MAIN_TREE });
    const news = quiet ? null : BRIEF.updateNews({ config: CONFIG, folder: FOLDER, mainTree: MAIN_TREE, cli: CLI });
    const lines = BRIEF.morningBrief({ queue, rows, summary: s, from: w.from, to: w.to, groups, waiting, unpushed, update: news?.line }, { cli: CLI });
    if (o.json) console.log(JSON.stringify({ window: { ...w, text: AWAY.windowText(w) }, brief: lines }, null, 2));
    else for (const line of lines) console.log(line);
    news?.told();
  } else if (o.json) console.log(JSON.stringify({ window: { ...w, text: AWAY.windowText(w) }, seen, ...s, ...(groups ? { groups } : {}) }, null, 2));
  else for (const line of AWAY.summaryLines(s, w, { ravenseat: CLI, groups })) console.log(line);
  if (o.mark) {
    const m = SEEN.writeSeen(FOLDER, { by: 'cli', now });
    if (!o.json) console.log(m.ok ? `Seen mark set to ${AWAY.whenText(now, now)}.` : `The seen mark was not set (${m.error}).`);
  }
}
