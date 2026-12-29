// =============================================================
// queueHandover.js: the handover, <dataFolder>/handover.json (HANDOVER-PRUNE-1: owner rules and short-lived notes,
// pruned in code), and the last round built from queue.json. See docs/orchestration.md.
//
// HANDOVER-LOG-RETIRE-1: the free-text note <dataFolder>/handover-ongoing.md is retired. No hook or command reads or
// writes it; `handover now|write|archive` print RETIRED_LINE and exit 0. The one exception is `handover migrate`, an
// owner-run, read-only import of an old note's rule and Important bullets into handover.json (the old file is left as it
// is). Of the pure note functions below, migrateNote still uses split; archive is no longer called by any command (kept
// with its tests, untouched, as HANDOVER-PRUNE-1 left it).
//
// The history: handover-ongoing.md grows to thousands of lines when the orchestrator
// logs every merge and decision in it, and a takeover or a compaction that reads the whole note pays for every one of
// those tokens on every turn for the rest of the cycle. The note is therefore split into:
//   - "Now" (at most 40 lines: active tracks, open owner questions, push status, next step) and the active trial or
//     follow-up section, which stay in handover-ongoing.md,
//   - the archive <dataFolder>/handover-archive/<year-month>.md, where dated log entries older than 24 h end up (read
//     with grep when needed, never at startup).
//
// The rules (pure functions, tested in lib/__tests__/queueHandover.test.ts; `queue.mjs handover` does the file I/O):
//   - The note is split into a header (everything before the first `## `), sections (`## …`) and entries. An entry is
//     one top-level line (a bullet, a paragraph, a `###` heading or a `## HH:MM …` log line) with the indented lines
//     under it.
//   - The header, the "Now" section (`## Now …`, `## Nå …` is accepted too) and an active trial or follow-up section (a
//     heading with "trial" or "follow-up"/"follow up" where the last date in the heading has not passed, or that has no
//     date) are never moved.
//   - An entry gets its time from the date at the start of the line (2026-10-24, 24.10, 24.10.2026, with or without a
//     time of day, also 09:2x). Without its own date it inherits from the previous entry in the section, and then from
//     the heading. A time of day alone (`## 18:39 …`) uses the date it inherits. A date without a time of day counts
//     until the end of that day.
//   - Entries with a time older than 24 h before `now` move to the archive for their month, under their section
//     heading. Entries without any time stay (never guessing).
//   - Idempotent: what has been moved is gone from the note, so a new run moves nothing.
// All dates are local time (the machine's time zone), as the orchestrator writes them.
// Also (RULED-OUT): the "Ruled out:" lines of a track's handover.md for the next round's prompt (ruledOutBlock).
// =============================================================
'use strict';

const NOW_MAX_LINES = 40;
const AGE_MS = 24 * 60 * 60 * 1000;

/** A time-of-day part "09", "2x" or "xx": x reads as 9 (the latest minute), so a rough time is never archived too early. */
function num(s, xValue = 9) {
  if (s == null) return null;
  return Number(String(s).replace(/x/gi, String(xValue)));
}

/** A local time, or null for an invalid date. Without a time of day: the end of the day. */
function makeTime(year, month, day, hour, minute) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const hasTime = hour != null;
  if (hasTime && (hour > 23 || minute > 59)) return null;
  const d = hasTime
    ? new Date(year, month - 1, day, hour, minute ?? 59, 59, 999)
    : new Date(year, month - 1, day, 23, 59, 59, 999);
  if (d.getMonth() !== month - 1) return null; // 31.02 and the like
  return d;
}

/** The year for "DD.MM" without a year: this year, or last year when the date would lie more than a month ahead. */
function guessYear(month, day, now) {
  const year = now.getFullYear();
  const candidate = new Date(year, month - 1, day);
  return candidate.getTime() - now.getTime() > 31 * 24 * 60 * 60 * 1000 ? year - 1 : year;
}

const RE_ISO = /(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})[:.]?(\d{2}|\dx|xx)?)?/;
const RE_DOT =
  /(?<![\d.])(\d{2})\.(\d{2})(?:\.(\d{4}))?(?![\d.]*\d)(?:\s+(?:(?:kl|at)\.?\s*)?(\d{1,2}):(\d{2}|\dx|xx)\b)?/;
const RE_TIME_FIRST = /^(\d{1,2}):(\d{2}|\dx|xx)\s+(\d{2})\.(\d{2})(?:\.(\d{4}))?\b/;
const RE_TIME_ONLY = /^(\d{1,2}):(\d{2}|\dx|xx)\b/;

/**
 * The date at the start of a text (after a bullet, heading marks and bold).
 * Answer: { time: Date } with a full date, { timeOnly: { hour, minute } } with only a time of day, or null.
 * `wholeText` = search the whole text (headings); otherwise only the first 30 characters (log lines).
 */
function parseDate(text, now, { wholeText = false } = {}) {
  const clean = String(text)
    .replace(/^\s*(?:#{1,6}\s+|[-*]\s+)?/, '')
    .replace(/^\*\*/, '');
  const window = wholeText ? clean : clean.slice(0, 30);
  let m = RE_TIME_FIRST.exec(window);
  if (m) {
    const month = Number(m[4]);
    const day = Number(m[3]);
    const year = m[5] ? Number(m[5]) : guessYear(month, day, now);
    const time = makeTime(year, month, day, num(m[1]), num(m[2]));
    if (time) return { time };
  }
  const iso = RE_ISO.exec(window);
  const dot = RE_DOT.exec(window);
  // The first match in the text wins (a heading can hold several dates; the expiry check uses lastDate).
  const first = [iso, dot].filter(Boolean).sort((x, y) => x.index - y.index)[0];
  if (first === iso && iso) {
    const hour = iso[4] != null ? num(iso[4]) : null;
    const minute = iso[4] != null ? (iso[5] != null ? num(iso[5]) : 0) : null;
    const time = makeTime(Number(iso[1]), Number(iso[2]), Number(iso[3]), hour, minute);
    if (time) return { time };
  } else if (dot) {
    const month = Number(dot[2]);
    const day = Number(dot[1]);
    const year = dot[3] ? Number(dot[3]) : guessYear(month, day, now);
    const time = makeTime(
      year,
      month,
      day,
      dot[4] != null ? num(dot[4]) : null,
      dot[5] != null ? num(dot[5]) : null,
    );
    if (time) return { time };
  }
  m = RE_TIME_ONLY.exec(clean);
  if (m && num(m[1]) <= 23 && num(m[2]) <= 59)
    return { timeOnly: { hour: num(m[1]), minute: num(m[2]) } };
  return null;
}

/** The last date in a text (the end date in "Compaction trial (08.10 to 15.10)"), or null. */
function lastDate(text, now) {
  let last = null;
  const re = new RegExp(`${RE_ISO.source}|${RE_DOT.source}`, 'g');
  for (const m of String(text).matchAll(re)) {
    const t = parseDate(m[0], now, { wholeText: true });
    if (t?.time) last = t.time;
  }
  return last;
}

const isSection = (line) => /^##\s/.test(line) && !/^##\s+\d{1,2}:(\d{2}|\dx|xx)\b/.test(line);
// No \b after "å": without the u flag å is a non-word character, so \b would never match.
const isNow = (heading) => /^##\s+(?:Now|N[åa])(?=$|[\s(:,.-])/i.test(heading);
const isTrial = (heading) => /trial|follow[ -]?up|pr[øo]ve|f[øo]lg[ -]med/i.test(heading);

/** Splits the note into a header and sections with entries. Each entry is a list of lines. */
function split(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const header = [];
  const sections = [];
  let current = null;
  for (const line of lines) {
    if (isSection(line)) {
      current = { heading: line, entries: [] };
      sections.push(current);
      continue;
    }
    if (!current) {
      header.push(line);
      continue;
    }
    const list = current.entries;
    const previous = list[list.length - 1];
    const indented = /^\s+\S/.test(line);
    if (indented && previous && !previous.blank) previous.lines.push(line);
    else list.push({ lines: [line], blank: line.trim() === '' });
  }
  return { header, sections };
}

/** Is the section a trial or follow-up that is still going on (last date not passed, or no date)? */
function activeTrial(heading, now) {
  if (!isTrial(heading)) return false;
  const end = lastDate(heading, now);
  return !end || end.getTime() >= now.getTime();
}

const month = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

/** Removes double and trailing blank lines from a list of lines. */
function tighten(lines) {
  const out = [];
  for (const l of lines) {
    if (l.trim() === '' && (out.length === 0 || out[out.length - 1].trim() === '')) continue;
    out.push(l);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/** The lines of the "Now" section (without the heading and trailing blank lines), or null when it is missing. */
function nowLines(text) {
  const s = split(text).sections.find((x) => isNow(x.heading));
  if (!s) return null;
  return tighten(s.entries.flatMap((o) => o.lines));
}

/**
 * The archiving (pure). Answer:
 *   { keep: <new note>, archive: { '<year-month>': <text to append> }, moved: <entries>, movedLines,
 *     nowLines: <count | null>, warnings: [<text>] }
 * When nothing is moved, `keep` equals the input (apart from CRLF -> LF), so the write can be skipped.
 */
function archive(text, now = new Date(), { maxNow = NOW_MAX_LINES, ageMs = AGE_MS } = {}) {
  const limit = now.getTime() - ageMs;
  const { header, sections } = split(text);
  const out = [...header];
  const archiveParts = {}; // month -> [{ heading, lines }]
  let moved = 0;
  let movedLines = 0;

  for (const s of sections) {
    // HANDOVER-PRUNE-1: a dated "## Now (...)" heading older than the limit moves whole (the last round now comes from
    // queue.json); an undated "## Now" stays (never guessing).
    const nowTime = isNow(s.heading) ? (parseDate(s.heading, now, { wholeText: true })?.time ?? null) : null;
    if (nowTime && nowTime.getTime() < limit) {
      const lines = tighten(s.entries.flatMap((o) => o.lines));
      (archiveParts[month(nowTime)] ??= []).push({ heading: s.heading, lines });
      moved++;
      movedLines += lines.length;
      continue;
    }
    if (isNow(s.heading) || activeTrial(s.heading, now)) {
      out.push(s.heading, ...s.entries.flatMap((o) => o.lines));
      continue;
    }
    const headingTime = parseDate(s.heading, now, { wholeText: true })?.time ?? null;
    let inherited = headingTime;
    const left = [];
    for (const o of s.entries) {
      if (o.blank) {
        left.push(...o.lines);
        continue;
      }
      const t = parseDate(o.lines[0], now);
      let time = null;
      if (t?.time) time = t.time;
      else if (t?.timeOnly && inherited) {
        time = new Date(
          inherited.getFullYear(),
          inherited.getMonth(),
          inherited.getDate(),
          t.timeOnly.hour,
          t.timeOnly.minute,
          59,
          999,
        );
      } else time = inherited;
      if (time) inherited = time;
      if (time && time.getTime() < limit) {
        const m = month(time);
        const list = (archiveParts[m] ??= []);
        let block = list[list.length - 1];
        if (!block || block.heading !== s.heading) {
          block = { heading: s.heading, lines: [] };
          list.push(block);
        }
        block.lines.push(...o.lines);
        moved++;
        movedLines += o.lines.length;
      } else left.push(...o.lines);
    }
    const tightened = tighten(left);
    if (tightened.length) out.push(s.heading, ...tightened, '');
  }

  const archived = {};
  for (const [m, blocks] of Object.entries(archiveParts)) {
    archived[m] = blocks.map((b) => [b.heading, ...tighten(b.lines)].join('\n')).join('\n\n') + '\n';
  }

  const original = String(text).replace(/\r\n/g, '\n');
  let keep = original;
  if (moved > 0) {
    // A blank line before each section heading, no double blank lines, one trailing newline.
    const lines = [];
    for (const l of out) {
      if (isSection(l) && lines.length && lines[lines.length - 1].trim() !== '') lines.push('');
      lines.push(l);
    }
    keep = tighten(lines).join('\n') + '\n';
  }

  const now_ = nowLines(keep);
  const warnings = [];
  // HANDOVER-PRUNE-1: "Now" is retired (the last round comes from queue.json), so a missing one is no warning.
  if (now_ !== null && now_.length > maxNow)
    warnings.push(`"Now" has ${now_.length} lines, the limit is ${maxNow}: shorten it (details belong in the log)`);

  return { keep, archive: archived, moved, movedLines, nowLines: now_ ? now_.length : null, warnings };
}

// RULED-OUT (owner 04.12: on by default, short and factual, not a diary): a track's handover.md may carry lines
// "Ruled out: tried X, failed because Y", one per abandoned path. The next round's prompt (lib/logic/resume.js
// resumeBlock) shows them under their own heading, so the next agent does not spend a round on the same failed path.
const RULED_OUT_MAX = 5;
const RULED_OUT_CHARS = 300;
const RE_RULED_OUT = /^\s*(?:[-*]\s+)?(?:\*\*)?ruled out(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/i;

/** The "Ruled out:" lines of a handover text: at most RULED_OUT_MAX, each cut to one short line; `cut` counts the rest. */
function ruledOut(text) {
  const all = [];
  for (const line of String(text ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const m = RE_RULED_OUT.exec(line);
    const body = m ? m[1].trim() : '';
    if (!body) continue;
    all.push(body.length > RULED_OUT_CHARS ? `${body.slice(0, RULED_OUT_CHARS - 1)}…` : body);
  }
  return { lines: all.slice(0, RULED_OUT_MAX), cut: Math.max(0, all.length - RULED_OUT_MAX) };
}

/** The next round's lines for them (a heading and one bullet each), or [] when the handover has none. */
function ruledOutBlock(text) {
  const { lines, cut } = ruledOut(text);
  if (!lines.length) return [];
  return [
    '**Ruled out by the previous round (paths already tried; do not try them again without a new reason):**',
    ...lines.map((l) => `- Ruled out: ${l}`),
    ...(cut ? [`- (${cut} more cut; the handover has them all)`] : []),
  ];
}

/** ruledOutBlock of a handover file; [] when there is no path or the file cannot be read. */
function ruledOutFromFile(file, fsx = require('node:fs')) {
  if (!file) return [];
  try {
    return ruledOutBlock(fsx.readFileSync(file, 'utf8'));
  } catch {
    return []; // missing, or a file lock while the track writes: the round goes on without them
  }
}

// =============================================================
// HANDOVER-PRUNE-1 (owner 17.12: "as much as possible of pruning and info in code ... keep it lean"): the handover is
// <dataFolder>/handover.json, { version: 1, rules: [{ date, text }], notes: [{ date, text, until? }] }. Rules are owner
// instructions to remember; notes are short-lived items the queue cannot show. Each text is one line of at most 200
// characters; rules have a soft cap of 12 and notes of 8 (add then says to drop one: a size hint, not a guard). Notes
// past `until` drop out on read and are removed at the next write. The last round (active tasks, open owner question
// ids, unpushed count, newest merge) is never written by hand: handoverBlock builds it from queue.json each time.
// `ravenseat handover rule|note|drop|show|migrate` (handoverJsonCommand) edits the file under the queue lock with an
// atomic write (store/fileBackend.js writeText).
// =============================================================
const HANDOVER_JSON = 'handover.json';
const HANDOVER_VERSION = 1;
const RULES_CAP = 12;
const NOTES_CAP = 8;
const ITEM_MAX = 200;
/** Hard limit of the handover block in the after-compact text (characters), reserved before every other block. */
const BLOCK_MAX = 1_500;
/** The last round's share of the block; the rules and notes get the rest. */
const LAST_ROUND_MAX = 520;
const JSON_SUBS = Object.freeze(['rule', 'note', 'drop', 'show', 'migrate']);
/** The retired free-text note; only `handover migrate` reads it, once, on the owner's call (never written). */
const OLD_NOTE = 'handover-ongoing.md';
/** The one-line stub an earlier `migrate` left in place of the old note (and nothing else after it). */
const RE_RETIRED_STUB = /^# Handover note \(retired [^\n]*\)\s*$/;

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const p2 = (n) => String(n).padStart(2, '0');
/** "2026-12-17" in local time. */
const dayStamp = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

/** "just now", "12 min", "3 h", "5 days" for an age in ms. */
function ageWords(ms) {
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now';
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/** The end of the `until` day, or null when it is not a date. */
function untilTime(until, now) {
  const s = String(until ?? '').trim();
  // Fix round 2 (M2): an end date is in the future, so "DD.MM" without a year is its next occurrence (today or
  // later), not parseDate's history guess (which can roll a January date back to the past year in December).
  const dm = /^(\d{1,2})\.(\d{1,2})\.?$/.exec(s);
  if (dm) {
    const day = Number(dm[1]);
    const mon = Number(dm[2]);
    const year = now.getFullYear();
    const t = makeTime(year, mon, day, null, null);
    if (!t) return null;
    return t.getTime() >= now.getTime() ? t : makeTime(year + 1, mon, day, null, null);
  }
  const t = parseDate(s, now, { wholeText: true });
  return t?.time ?? null;
}

/** The start of a note's "YYYY-MM-DD" day when it is a real day not after `now`; else `now`. */
function noteDay(date, now) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? ''));
  if (!m) return now;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getDate() !== Number(m[3]) || d.getTime() > now.getTime()) return now;
  return d;
}

/**
 * Pure: a handover.json value made safe (unknown fields dropped, texts one line and at most ITEM_MAX characters), with
 * the notes past `until` dropped. Answer { data, pruned } (pruned = notes dropped by date).
 */
function normalizeHandover(raw, now = new Date()) {
  const items = (list) =>
    (Array.isArray(list) ? list : [])
      .filter((x) => x && typeof x === 'object' && oneLine(x.text))
      .map((x) => ({
        date: typeof x.date === 'string' ? x.date : '',
        text: oneLine(x.text).slice(0, ITEM_MAX),
        ...(typeof x.until === 'string' && x.until.trim() ? { until: x.until.trim() } : {}),
      }));
  const rules = items(raw?.rules).map(({ date, text }) => ({ date, text }));
  const all = items(raw?.notes);
  const notes = all.filter((n) => {
    // A hand-edited "DD.MM" until is the next occurrence from the day the note was written, not from today: from today
    // a past "20.12" read on 21.12 rolled to next year and never expired (HANDOVER-PRUNE-1 review, tests#3 L1).
    const t = n.until ? untilTime(n.until, noteDay(n.date, now)) : null;
    return !t || t.getTime() >= now.getTime();
  });
  return { data: { version: HANDOVER_VERSION, rules, notes }, pruned: all.length - notes.length };
}

/**
 * Pure: adds a rule (kind 'rule') or a note (kind 'note', optional `until`). Answer { data } or { error } (an empty
 * text, a text over ITEM_MAX characters, an `until` that is not a date, or the soft cap reached: drop one first).
 */
function addItem(data, kind, text, { until = null, now = new Date(), cli = 'ravenseat' } = {}) {
  const t = oneLine(text);
  if (!t) return { error: `Give the ${kind} text: ${cli} handover ${kind} "<text>"` };
  if (t.length > ITEM_MAX) return { error: `The ${kind} has ${t.length} characters; at most ${ITEM_MAX} (one short line). Shorten it.` };
  const list = kind === 'rule' ? data.rules : data.notes;
  const cap = kind === 'rule' ? RULES_CAP : NOTES_CAP;
  if (list.length >= cap)
    return { error: `${list.length} ${kind}s already (soft cap ${cap}): drop one first (${cli} handover show, then ${cli} handover drop <n>).` };
  const item = { date: dayStamp(now), text: t };
  if (kind === 'note' && until != null) {
    const u = untilTime(until, now);
    if (!u) return { error: `--until needs a date (YYYY-MM-DD or DD.MM), not "${until}".` };
    item.until = dayStamp(u);
  }
  const next = { ...data, rules: [...data.rules], notes: [...data.notes] };
  (kind === 'rule' ? next.rules : next.notes).push(item);
  return { data: next };
}

/** Pure: drops item n (1-based over the rules, then the notes, as `show` numbers them). Answer { data, dropped } or { error }. */
function dropItem(data, n) {
  const i = Number(n);
  const total = data.rules.length + data.notes.length;
  if (!Number.isInteger(i) || i < 1 || i > total) return { error: `No item ${n}: there are ${total} (handover show numbers them).` };
  const next = { ...data, rules: [...data.rules], notes: [...data.notes] };
  const dropped = i <= next.rules.length ? next.rules.splice(i - 1, 1)[0] : next.notes.splice(i - 1 - next.rules.length, 1)[0];
  return { data: next, dropped };
}

/** Pure: the numbered lines of the rules and notes (the numbers `drop` takes); `mark(note)` is added after a note's text. */
function itemLines(data, mark = () => '') {
  const lines = [];
  let n = 0;
  for (const r of data.rules) lines.push(`${++n}. [rule${r.date ? ` ${r.date}` : ''}] ${r.text}`);
  for (const x of data.notes) lines.push(`${++n}. [note${x.date ? ` ${x.date}` : ''}${x.until ? `, until ${x.until}` : ''}] ${x.text}${mark(x)}`);
  return lines;
}

/**
 * Pure (FR-194): what the queue says about the tasks a note names: ' [TASKS DONE: A-1, B-2]' when every one is done or
 * cancelled, ' [open: B-2 (running)]' when some are not, '' when it names no task. `tasks` = the queue's tasks with the
 * archived ones. Only ids with a digit or a hyphen count, so a task called "docs" does not match a plain word. A word
 * shaped like an id (capital first, a hyphen and a digit) that no task has is named after the done ones, never as done.
 */
function noteMark(text, tasks) {
  const byId = new Map((Array.isArray(tasks) ? tasks : []).filter((t) => t?.id != null).map((t) => [String(t.id), t]));
  const words = (String(text ?? '').match(/[A-Za-z0-9][\w.-]*/g) ?? []).map((w) => w.replace(/[.-]+$/, ''));
  const named = [...new Set(words)].filter((w) => /[\d-]/.test(w) && byId.has(w)).map((w) => byId.get(w));
  if (!named.length) return '';
  const open = named.filter((t) => t.status !== 'done' && t.status !== 'cancelled');
  if (open.length) return ` [open: ${open.map((t) => `${t.id} (${t.status})`).join(', ')}]`;
  const unknown = [...new Set(words)].filter((w) => /^[A-Z][\w.]*-/.test(w) && /\d/.test(w) && !byId.has(w));
  const rest = unknown.length ? `; not in the queue: ${unknown.join(', ')}` : '';
  return ` [TASKS DONE: ${named.map((t) => `${t.id}${t.status === 'cancelled' ? ' (cancelled)' : ''}`).join(', ')}${rest}]`;
}

/** The queue's tasks with the archived ones for noteMark: { tasks }, or { error } when queue.json is there but unreadable. */
function tasksForNotes(folder, fsx = require('node:fs')) {
  let text;
  try {
    text = fsx.readFileSync(require('node:path').join(folder, 'queue.json'), 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' ? { tasks: [] } : { error: 'queue.json could not be read' };
  }
  try {
    return { tasks: require('./queueArchive.js').withArchive(require('./stateFile.js').parseJson(text), folder).tasks ?? [] };
  } catch {
    return { error: 'queue.json could not be read' };
  }
}

const RE_RULES_HEADING = /^##\s+owner instructions to remember\b/i;
const RE_IMPORTANT_HEADING = /^##\s+important\b/i;

/**
 * Pure (one-time migration): the bullets under "## Owner instructions to remember" become rules and those under
 * "## Important" notes (one line each, cut to ITEM_MAX with "…"); `rest` is everything else (the migrate command
 * archives the whole old note word for word, so a cut bullet is never lost). Answer
 * { rules, notes, rest } (rest = the remaining note text for the archive, '' when nothing is left).
 */
function migrateNote(text, now = new Date()) {
  const { header, sections } = split(text);
  const rules = [];
  const notes = [];
  const rest = [...header];
  for (const s of sections) {
    const target = RE_RULES_HEADING.test(s.heading) ? rules : RE_IMPORTANT_HEADING.test(s.heading) ? notes : null;
    if (!target) {
      rest.push(s.heading, ...s.entries.flatMap((o) => o.lines));
      continue;
    }
    for (const o of s.entries) {
      if (o.blank || !/^\s*[-*]\s+/.test(o.lines[0])) {
        rest.push(...o.lines);
        continue;
      }
      const body = oneLine(o.lines.join(' ').replace(/^\s*[-*]\s+/, ''));
      if (!body) continue;
      const when = parseDate(body, now)?.time ?? now;
      target.push({ date: dayStamp(when), text: body.length > ITEM_MAX ? `${body.slice(0, ITEM_MAX - 1)}…` : body });
    }
  }
  const left = tighten(rest);
  return { rules, notes, rest: left.some((l) => l.trim()) ? `${left.join('\n')}\n` : '' };
}

/** Pure: `add` merged into `data`, skipping texts already there (so a second migrate adds nothing). */
function mergeItems(data, add) {
  const has = new Set([...data.rules, ...data.notes].map((x) => x.text));
  const fresh = (list) => list.filter((x) => !has.has(x.text) && has.add(x.text));
  return { ...data, rules: [...data.rules, ...fresh(add.rules ?? [])], notes: [...data.notes, ...fresh(add.notes ?? [])] };
}

/**
 * Pure: the last round from queue.json (never hand-written): active tasks (running, picked, review: id, status, a short
 * title), open owner question ids, and the newest merge (a done task with the latest `done` time).
 */
function lastRound(queue) {
  const tasks = Array.isArray(queue?.tasks) ? queue.tasks.filter((t) => t && typeof t === 'object') : [];
  const active = tasks
    .filter((t) => ['running', 'picked', 'review'].includes(t.status))
    .map((t) => ({ id: String(t.id), status: t.status, title: typeof t.title === 'string' ? t.title : '' }));
  let merge = null;
  for (const t of tasks) {
    if (t.status !== 'done' || t.external === true) continue;
    const at = Date.parse(t.done ?? '');
    if (Number.isFinite(at) && (!merge || at > merge.at)) merge = { id: String(t.id), at };
  }
  return { active, merge };
}

/** The newest `at` in an owner-log.json value (lib/ownerLog.js), or null. */
function newestOwnerRow(log) {
  let best = null;
  for (const e of Array.isArray(log?.entries) ? log.entries : []) {
    const at = Date.parse(e?.at ?? '');
    if (Number.isFinite(at) && (best == null || at > best)) best = at;
  }
  return best;
}

/** Whole items joined by `sep` within `room` characters; the ones that do not fit named as "+N more (<hint>)". */
function joinWithin(items, room, sep, hint) {
  const shown = [];
  for (let i = 0; i < items.length; i++) {
    const rest = items.length - i - 1;
    const tail = rest > 0 ? `${sep}+${rest} more (${hint})` : '';
    if ([...shown, items[i]].join(sep).length + tail.length > room) break;
    shown.push(items[i]);
  }
  const more = items.length - shown.length;
  return [...shown, ...(more ? [`+${more} more (${hint})`] : [])].join(sep);
}

/** Whole lines from `lines` within `room` characters (with line breaks); the rest named as "+k more (<hint>)". */
function fitLines(lines, room, hint) {
  const shown = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const rest = lines.length - i - 1;
    const tail = rest > 0 ? `\n  +${rest} more (${hint})`.length : 0;
    if (used + 1 + lines[i].length + tail > room) {
      const more = `  +${lines.length - i} more (${hint})`;
      if (used + 1 + more.length <= room) shown.push(more);
      return shown;
    }
    shown.push(lines[i]);
    used += 1 + lines[i].length;
  }
  return shown;
}

/**
 * Pure: the handover block for the after-compact text, at most `max` characters (BLOCK_MAX). It says the age of
 * handover.json, warns in one line when the file is older than the newest merge or the newest owner-log row, then the
 * last round (when `round` is given: { active, merge, questions: [ids], unpushed }), the rules and the notes (whole
 * lines; the rest by count). `data` null = no handover.json yet.
 */
function handoverBlock({ data, updatedMs = null, round = null, ownerAt = null, now = Date.now(), max = BLOCK_MAX, cli = 'ravenseat' }) {
  const out = [];
  if (data) {
    out.push(`Handover (handover.json, updated ${ageWords(now - (updatedMs ?? now))}; \`${cli} handover rule|note|drop|show\` edits it):`);
    const merge = round?.merge && updatedMs != null && round.merge.at > updatedMs ? round.merge : null;
    const owner = ownerAt != null && updatedMs != null && ownerAt > updatedMs ? ownerAt : null;
    if (merge || owner) {
      const why = [merge && `the last merge (${shortId(merge.id)}, ${ageWords(now - merge.at)})`, owner && `the last owner decision (${ageWords(now - owner)})`]
        .filter(Boolean)
        .join(' and ');
      out.push(`WARNING: handover.json is older than ${why}: check its rules and notes still hold before acting on them.`);
    }
  } else out.push(`Handover: no handover.json yet (\`${cli} handover migrate\` moves the old note's owner rules into it).`);
  const head = out.join('\n');
  let left = max - head.length;
  const parts = [head];
  if (round) {
    // Fix round 2 (M1): the questions and unpushed lines are always kept (each short and bounded); the active list
    // takes the room left, whole entries only, the rest as "+N more".
    const room = Math.min(LAST_ROUND_MAX, left - 1);
    const title = 'Last round (from queue.json):';
    const qs = (round.questions ?? []).map(String);
    const qLine = `  Open owner questions (${qs.length})${qs.length ? `: ${joinWithin(qs.map(shortId), 160, ', ', `${cli} decide`)}` : ''}`;
    const uLine = `  Unpushed: ${round.unpushed == null ? 'unknown' : round.unpushed}; last merge: ${round.merge ? `${shortId(round.merge.id)}, ${ageWords(now - round.merge.at)}` : 'none'}`;
    // The same form as the after-compact active line (contextGuard activeLine): "id (status) title".
    const act = (round.active ?? []).map((t) => `${shortId(t.id)} (${t.status})${t.title ? ` ${shortTitle(t.title)}` : ''}`);
    const aHead = `  Active tasks (${act.length}): `;
    const aRoom = room - title.length - qLine.length - uLine.length - 3 - aHead.length;
    const aLine = act.length ? aHead + joinWithin(act, aRoom, '; ', `${cli} show`) : '  Active tasks: none.';
    const text = [title, aLine, qLine, uLine].join('\n');
    const fitted = text.length <= room ? text : `${text.slice(0, Math.max(0, room - 1))}…`;
    parts.push(fitted);
    left -= fitted.length + 1;
  }
  if (data) {
    const lines = [];
    if (data.rules.length) lines.push('Owner rules (remember):', ...itemLines({ rules: data.rules, notes: [] }).map((l) => `  ${l}`));
    if (data.notes.length)
      lines.push('Notes:', ...itemLines(data).slice(data.rules.length).map((l) => `  ${l}`));
    if (!lines.length) lines.push('No owner rules or notes.');
    const fitted = fitLines(lines, left, `${cli} handover show`);
    if (fitted.length) parts.push(fitted.join('\n'));
  }
  const block = parts.join('\n');
  return block.length > max ? `${block.slice(0, max - 1)}…` : block;
}

const shortId = (id) => (String(id).length > 40 ? `${String(id).slice(0, 39)}…` : String(id));
const shortTitle = (t) => {
  const s = oneLine(t);
  return s.length > 32 ? `${s.slice(0, 31)}…` : s;
};

/** The handover.json path in a data folder. */
const handoverFile = (folder) => require('node:path').join(folder, HANDOVER_JSON);

/**
 * Reads handover.json: { data, updatedMs, pruned } or null when there is none. A file that does not parse, or cannot be
 * read, reads as empty (data with no items) so the after-compact text still says its age, with why in `broken`
 * ({ parse, why }; parse false = the read failed): a writer keeps a copy first (keepBroken). Never throws.
 */
function readHandover(folder, now = new Date(), fsx = require('node:fs')) {
  const file = handoverFile(folder);
  let updatedMs = now.getTime();
  try {
    updatedMs = fsx.statSync(file).mtimeMs;
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    // error-ignored: the read below fails too and says why
  }
  let raw = null;
  let broken = null;
  let text = null;
  try {
    text = fsx.readFileSync(file, 'utf8');
    raw = require('./stateFile.js').parseJson(text);
  } catch (e) {
    broken = { parse: text !== null, why: `${file} ${text !== null ? 'does not parse' : 'could not be read'} (${e?.message ?? e})` };
  }
  const { data, pruned } = normalizeHandover(raw, now);
  return { data, updatedMs, pruned, ...(broken ? { broken } : {}) };
}

/** The copies keepBroken made (handover.json.broken, .broken-2, ...), oldest first. */
function brokenCopies(folder, fsx = require('node:fs')) {
  const nr = (f) => Number(/-(\d+)$/.exec(f)?.[1] ?? 1);
  try {
    return fsx.readdirSync(folder).filter((f) => /^handover\.json\.broken(-\d+)?$/.test(f)).sort((x, y) => nr(x) - nr(y));
  } catch {
    return []; // error-ignored: only names copies for the owner; nothing is written from it
  }
}

/** Copies a handover.json that does not parse to a free name, never over an earlier copy. Throws when it cannot. */
function keepBroken(folder, fsx = require('node:fs')) {
  const file = handoverFile(folder);
  for (let n = 1; ; n++) {
    const to = `${file}.broken${n > 1 ? `-${n}` : ''}`;
    try {
      fsx.copyFileSync(file, to, fsx.constants.COPYFILE_EXCL);
      return to;
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
    }
  }
}

/** Writes handover.json atomically (a unique tmp file and a rename: store/fileBackend.js writeText). */
function writeHandover(folder, data) {
  require('./store/fileBackend.js').writeText(handoverFile(folder), `${JSON.stringify(data, null, 2)}\n`);
}

/** HANDOVER-LOG-RETIRE-1: the one line `handover now|write|archive` print (exit 0, nothing read or written). */
const RETIRED_LINE =
  'handover now|write|archive: the free-text note is retired; the handover is handover.json (`handover rule "<text>"`, ' +
  '`handover note "<text>" --until <date>`, `handover show`) and the last round comes from queue.json. Nothing was written.';
/** The sub-commands of the retired free-text note (HANDOVER-LOG-RETIRE-1). */
const RETIRED_SUBS = Object.freeze(['now', 'write', 'archive']);

/**
 * `ravenseat handover rule|note|drop|show|migrate` (args = the words after `handover`), and the retired
 * `now|write|archive`, which log RETIRED_LINE and touch nothing. Writes go under `withLock` (the queue lock) with an
 * atomic write. Answer: true when it handled the sub-command, false otherwise (the caller prints the usage). Errors go
 * through `die`.
 * o: { folder, cli, withLock, die, config, now, log, fsx }
 */
function handoverJsonCommand(args, o) {
  const sub = args[0];
  const log = o.log ?? ((s) => console.log(s));
  const now = o.now ?? new Date();
  const cli = o.cli ?? 'ravenseat';
  if (RETIRED_SUBS.includes(sub)) {
    log(RETIRED_LINE);
    return true;
  }
  if (!JSON_SUBS.includes(sub)) return false;
  const fsx = o.fsx ?? require('node:fs');
  let broken = null;
  const current = () => {
    const r = readHandover(o.folder, now, fsx);
    broken = r?.broken ?? null;
    return r?.data ?? normalizeHandover(null, now).data;
  };
  // The write after current(): a file that does not parse is copied first, and one that cannot be read is never replaced.
  const save = (data) => {
    if (broken && !broken.parse) return o.die(`Nothing written: ${broken.why}. Try again.`);
    let kept = null;
    try {
      if (broken) kept = keepBroken(o.folder, fsx);
    } catch (e) {
      return o.die(`Nothing written: ${broken.why}, and it could not be copied first (${e?.message ?? e}).`);
    }
    writeHandover(o.folder, data);
    if (kept) log(`WARNING: handover.json did not parse, so its rules and notes are not in the new file. The old one is kept as ${kept}: add what still holds again.`);
  };
  if (sub === 'show') {
    const r = readHandover(o.folder, now, fsx);
    if (r?.broken) log(`WARNING: handover.json ${r.broken.parse ? 'does not parse' : 'could not be read'}, so its rules and notes are not shown: ${r.broken.why}. Fix the file by hand; the next write keeps a copy of one that does not parse.`);
    for (const f of brokenCopies(o.folder, fsx))
      log(`NOTE: ${f} is a copy of a handover.json that did not parse. Add the rules that still hold again (${cli} handover rule "<text>"), then delete the copy.`);
    if (!r) log(`No handover.json yet (${cli} handover rule "<text>" makes it; ${cli} handover migrate moves the old note).`);
    else {
      log(`handover.json (updated ${ageWords(now.getTime() - r.updatedMs)}): ${r.data.rules.length} rules, ${r.data.notes.length} notes`);
      // FR-194: a new session sees which notes name finished tasks. The task being done does not prove the step is, so
      // the line says to check it; nothing is dropped here.
      const q = r.data.notes.length ? tasksForNotes(o.folder) : { tasks: [] };
      const lines = itemLines(r.data, (x) => noteMark(x.text, q.tasks));
      for (const l of lines) log(l);
      if (q.error) log(`${q.error}, so no note says whether its tasks are done.`);
      else if (r.data.notes.some((x) => noteMark(x.text, q.tasks).startsWith(' [TASKS DONE')))
        log(`TASKS DONE: every known task the note names is finished. Check that its step is done too, then ${cli} handover drop <n>.`);
    }
    return true;
  }
  if (sub === 'rule' || sub === 'note') {
    const words = [];
    let until = null;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--until') until = args[++i] ?? '';
      else words.push(args[i]);
    }
    o.withLock(() => {
      const r = addItem(current(), sub, words.join(' '), { until, now, cli });
      if (r.error) o.die(r.error);
      save(r.data);
      log(`handover ${sub} added (${r.data.rules.length} rules, ${r.data.notes.length} notes).`);
    });
    return true;
  }
  if (sub === 'drop') {
    o.withLock(() => {
      const r = dropItem(current(), args[1]);
      if (r.error) o.die(r.error);
      save(r.data);
      log(`handover drop: removed "${r.dropped.text}".`);
    });
    return true;
  }
  // migrate (HANDOVER-LOG-RETIRE-1: read only): an old note's rule and Important bullets into handover.json. The old
  // file is never changed, archived or deleted; the whole text (also past the 200-character cut) stays in it. A second
  // run adds nothing (mergeItems merges by text).
  o.withLock(() => {
    const path = require('node:path');
    let text = null;
    try {
      text = require('node:fs').readFileSync(path.join(o.folder, OLD_NOTE), 'utf8');
    } catch {
      text = null;
    }
    if (text === null) {
      log(`handover migrate: No old handover note to migrate (handover.json is the handover; ${cli} handover show).`);
      return;
    }
    // A note an earlier migrate retired: nothing to read.
    if (RE_RETIRED_STUB.test(text)) {
      log(`handover migrate: the note is already retired (handover.json is the handover now; ${cli} handover show).`);
      return;
    }
    const m = migrateNote(text, now);
    const data = mergeItems(current(), m);
    save(data);
    const over = [data.rules.length > RULES_CAP && `${data.rules.length} rules (soft cap ${RULES_CAP})`, data.notes.length > NOTES_CAP && `${data.notes.length} notes (soft cap ${NOTES_CAP})`].filter(Boolean);
    log(`handover migrate: ${m.rules.length} rules and ${m.notes.length} notes read; handover.json has ${data.rules.length} rules, ${data.notes.length} notes; the old note was left as it is.`);
    if (over.length) log(`Over the soft cap: ${over.join(', ')}. Drop the old ones (${cli} handover show, then drop <n>).`);
  });
  return true;
}

module.exports = {
  HANDOVER_JSON,
  RULES_CAP,
  NOTES_CAP,
  ITEM_MAX,
  BLOCK_MAX,
  JSON_SUBS,
  RETIRED_LINE,
  RETIRED_SUBS,
  ageWords,
  normalizeHandover,
  addItem,
  dropItem,
  itemLines,
  noteMark,
  tasksForNotes,
  migrateNote,
  mergeItems,
  lastRound,
  newestOwnerRow,
  handoverBlock,
  readHandover,
  writeHandover,
  handoverJsonCommand,
  NOW_MAX_LINES,
  AGE_MS,
  RULED_OUT_MAX,
  ruledOut,
  ruledOutBlock,
  ruledOutFromFile,
  parseDate,
  lastDate,
  split,
  activeTrial,
  nowLines,
  archive,
};
