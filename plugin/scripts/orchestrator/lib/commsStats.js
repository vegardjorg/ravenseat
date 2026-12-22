// =============================================================
// lib/commsStats.js: the communication measurement (EM-1, plans engineer-mode-plan-2026-12-04 section 4 "Measuring
// effect") behind `ravenseat stats comms`: how the orchestrator writes to the owner, per day, so a change to the writing
// style (engineer mode, EM-2) can be compared with a baseline.
//
//   analyze(text, o)   the numbers per day from one session transcript (JSONL text) and the time log's decision rows:
//     closings          the closing message of each turn = the last assistant text before the next real prompt (a
//                       typed prompt, a slash command or a notification; a system reminder (isMeta) or a row with only
//                       tool results is no prompt). Its day is the closing's own timestamp.
//     median, p90       of the closing lengths in characters (p90 = nearest rank); over1000 = how many are longer
//     recommended       closings with a recommendation marker (RECOMMEND); recommendedEarly = those whose first marker
//                       starts in the first EARLY_SHARE (20 %) of the text. The share is early / recommended.
//     reasks            typed owner prompts that match REASK (a small word list per language, English and Norwegian):
//                       never a tool result, an isMeta row, a notification or a tagged text (<command-name>, ...), and
//                       a <system-reminder> block inside a prompt is cut before matching
//     nonTechMedian     the median non-technical share of the closings (nonTechShare: sentences without a technical
//                       marker, 0-100); nonTechOver30 = closings over NON_TECH_CAP (30 %), the coworker voice cap
//     idle              closings under IDLE_MAX chars after a notification that say nothing changed (IDLE)
//     decided, followed the decision rows (lib/decisionRows.js) with followed true or false; bulk = bulk rows, whose
//                       followed is always null, counted apart
//   analyzeFile(f, o)  the same from a transcript file, read in CHUNK_BYTES chunks line by line, never as one string
//                       (a main-session transcript can pass the longest string Node holds; memory stays bounded)
//   report(r, o)       the lines to print: the verdict first, then one row per day
//
// Friction and privacy: the command is on demand and read-only, so it costs 0 tokens unless someone runs it, stops
// nothing and needs no setting. It keeps COUNTS AND LENGTHS ONLY: message text is matched in memory and dropped, never
// stored, returned or printed, since a closing or an owner prompt can hold names or project facts. The word lists are
// a rough signal (a prompt that says "explain" is not always a re-ask), which is fine for a trend between two weeks.
//
// Pure except analyzeFile (reads only). Used by: cli/cost.mjs (cmdStats). Tested in: lib/__tests__/commsStats.test.ts.
// =============================================================
'use strict';

const TK = require('./timeCost.js');

// The transcript's row reader (HN-3a, form S): the reader of the client the transcript belongs to (the `client` option:
// the row or the id; timeCost.entriesFor). Without the option the default reader, as before; a client without a reader
// reads nothing and the result says measured: false (never Claude's format by assumption).

/** A recommendation marker, English and Norwegian. */
const RECOMMEND = /\bI recommend\b|\bRecommendation:|\brecommended\b|\bjeg anbefaler\b|\bAnbefaling:|\banbefalt\b/i;
/** The first part of a closing a recommendation should sit in. */
const EARLY_SHARE = 0.2;
/** An owner re-ask or correction, per language (English, Norwegian). */
const REASK = /\b(?:explain|what is|full path|shorter|list the questions|forklar|hva er|full sti|kortere)\b/i;
/** An idle closing: shorter than this, after a notification, and saying nothing changed. */
const IDLE_MAX = 80;
const IDLE = /\b(?:wait(?:ing)?|still|nothing|no change|unchanged|venter|fortsatt|ingenting|ingen endring)\b/i;
/** Text Claude Code or a hook puts in the user's place (tagged): never a typed prompt. */
const TAGGED = /^\s*<[a-z][\w-]*>/i;
/** Messages Claude Code queues by itself (as lib/contextGuard.js SYSTEM_MESSAGE): they start a turn like a notification. */
const SYSTEM_MESSAGE = /^\s*<(?:task-notification|agent-message|teammate-message)\b/;
const REMINDER_BLOCK = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

const DAY_MS = 86_400_000;

/**
 * Non-technical share (owner addition 2026-12-04, plan section 4 "Setting": the coworker level allows at most one short
 * sentence of voice per message, never over about 30 % of the text). A sentence is technical when it carries any of
 * these markers: backtick code, a digit (numbers, file:line, ids like ABC-12, most shas), a path, a file name with a
 * code extension, a hex sha, or a command word with its subcommand. A rough heuristic on purpose: a prose sentence
 * that names a setting in plain words counts as non-technical, which errs toward flagging voice, the safe side for a cap.
 */
const TECHNICAL = [
  /`/,
  /\d/,
  /[\w.-]+[\\/][\w.-]+/,
  /\b[\w-]+\.(?:c?js|mjs|tsx?|json|md|sql|ya?ml|sh|ps1|py|css|html|toml)\b/i,
  /\b[A-Z]{2,}-\d+\b/,
  /\b[0-9a-f]{7,40}\b/,
  /\b(?:ravenseat|git|npm|npx|node|gh|supabase|claude)\s+[a-z][\w-]*/,
];
/** The share above which a closing counts as over the voice cap. */
const NON_TECH_CAP = 30;
const SENTENCE_SPLIT = /(?<=[.!?])\s+|\n+/;

/** The share (0-100, rounded) of a text's sentences with no technical marker; null for a text without sentences. */
function nonTechShare(text) {
  const sentences = String(text).split(SENTENCE_SPLIT).filter((s) => /\w/.test(s));
  if (!sentences.length) return null;
  const prose = sentences.filter((s) => !TECHNICAL.some((re) => re.test(s))).length;
  return Math.round((100 * prose) / sentences.length);
}

/** The median (the mean of the middle two for an even count, rounded) and the nearest-rank p90 of sorted numbers. */
function median(sorted) {
  if (!sorted.length) return null;
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m] : Math.round((sorted[m - 1] + sorted[m]) / 2);
}
function p90(sorted) {
  return sorted.length ? sorted[Math.max(0, Math.ceil(0.9 * sorted.length) - 1)] : null;
}

function emptyDay(day) {
  return { day, lengths: [], nonTech: [], recommended: 0, recommendedEarly: 0, reasks: 0, idle: 0, decided: 0, followed: 0, bulk: 0 };
}

/**
 * The numbers per day (see the header) from transcript text held in memory (tests, small files).
 * @param {string} text the transcript (JSONL); half lines are skipped
 * @param {{ now?: number, days?: number, tz?: string, decisionRows?: object[], client?: unknown,
 *   sourceOf?: (rowOrId: unknown) => object|null }} [o]  client: the transcript's client (HN-3a; left out: the default)
 */
function analyze(text, o = {}) {
  const a = analyzer(o);
  for (const line of String(text).split('\n')) a.line(line);
  return a.result();
}

/** One read of a transcript file: 1 MiB keeps memory bounded whatever the file size, in few reads. */
const CHUNK_BYTES = 1 << 20;

/**
 * The numbers per day from a transcript FILE, read in chunks of `chunkBytes` and fed line by line, never as one
 * string: a main-session transcript reaches hundreds of MB, past the longest string Node can hold
 * (ERR_STRING_TOO_LONG), and memory stays at about one chunk plus one line. The decoder keeps a multibyte character
 * cut at a chunk edge whole. The only I/O in this module; it throws what fs throws (the caller reports it).
 * @param {string} file
 * @param {{ chunkBytes?: number } & Parameters<typeof analyze>[1]} [o]
 */
function analyzeFile(file, { chunkBytes = CHUNK_BYTES, ...o } = {}) {
  const fs = require('node:fs');
  const { StringDecoder } = require('node:string_decoder');
  const a = analyzer(o);
  const decoder = new StringDecoder('utf8');
  const buf = Buffer.alloc(chunkBytes);
  const fd = fs.openSync(file, 'r');
  let rest = '';
  try {
    for (let n; (n = fs.readSync(fd, buf, 0, chunkBytes, null)) > 0; ) {
      const lines = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop();
      for (const line of lines) a.line(line);
    }
  } finally {
    fs.closeSync(fd);
  }
  a.line(rest + decoder.end());
  return a.result();
}

/** The incremental analysis behind analyze and analyzeFile: line(text) per JSONL line, then result(). */
function analyzer({ now = Date.now(), days = 7, tz = TK.TZ, decisionRows = [], client, sourceOf = null } = {}) {
  const E = TK.entriesFor(client, { sourceOf });
  const firstDay = TK.dayFor(new Date(now - (Math.max(1, days) - 1) * DAY_MS).toISOString(), tz);
  const byDay = new Map();
  const dayOf = (iso) => {
    const d = iso ? TK.dayFor(iso, tz) : null;
    if (!d || d < firstDay) return null;
    if (!byDay.has(d)) byDay.set(d, emptyDay(d));
    return byDay.get(d);
  };

  // The turn being read: where it came from and its last assistant text (only its length and two flags are kept).
  let origin = null;
  let closing = null;
  const close = () => {
    if (closing) {
      const d = dayOf(closing.at);
      if (d) {
        d.lengths.push(closing.length);
        // Computed from the text here, then the text is dropped with the closing.
        const share = nonTechShare(closing.textForJoin);
        if (share != null) d.nonTech.push(share);
        if (closing.recommendAt >= 0) {
          d.recommended++;
          if (closing.recommendAt < closing.length * EARLY_SHARE) d.recommendedEarly++;
        }
        if (origin === 'notification' && closing.length < IDLE_MAX && closing.idleWords) d.idle++;
      }
    }
    closing = null;
  };

  let lastId = null;
  // After a compact boundary Claude Code writes the summary as a user row with string content: no owner prompt (it
  // would end the turn and its words would count as re-asks), so the first such row after the boundary is skipped.
  let afterCompaction = false;
  // The first and last row time in the file: the span the transcript covers (the verdict shows it, cut to the window).
  let minAt = null;
  let maxAt = null;
  const line = (text) => {
    if (!E || !text.trim()) return;
    const raw = E.parse(text);
    if (raw === undefined) return;
    const e = E.entry(raw);
    if (e.at != null) {
      if (minAt == null || e.at < minAt) minAt = e.at;
      if (maxAt == null || e.at > maxAt) maxAt = e.at;
    }
    if (e.compaction) {
      afterCompaction = true;
      return;
    }
    // An assistant row first means there was no summary row: the next prompt is a real one.
    if (e.kind === 'assistant') afterCompaction = false;
    if (e.kind === 'user') {
      const parts = e.parts ?? [];
      const onlyResults = parts.length > 0 && parts.every((p) => p.kind === 'result');
      if (e.meta || onlyResults || !e.hasMessage) return;
      if (afterCompaction) {
        afterCompaction = false;
        return;
      }
      // A real prompt: the previous turn ends here.
      close();
      const system = e.notification || SYSTEM_MESSAGE.test(e.text);
      origin = system ? 'notification' : 'user';
      const typed = e.text.replace(REMINDER_BLOCK, ' ');
      if (!system && !TAGGED.test(typed) && REASK.test(typed)) {
        const d = dayOf(e.timestamp);
        if (d) d.reasks++;
      }
      return;
    }
    if (e.kind !== 'assistant' || e.synthetic || e.apiError) return;
    const said = (e.parts ?? []).filter((p) => p.kind === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
    if (!said.trim()) return;
    // The streamed rows of one message add up; a new message replaces the closing.
    const joined = closing && lastId && e.messageId === lastId ? `${closing.textForJoin}\n${said}` : said;
    lastId = e.messageId ?? null;
    const m = RECOMMEND.exec(joined);
    closing = {
      at: e.timestamp,
      length: joined.length,
      recommendAt: m ? m.index : -1,
      idleWords: IDLE.test(joined),
      // Held only until the next row of the same message, then dropped with the closing (never in the result).
      textForJoin: joined,
    };
  };

  return { line, result };

  function result() {
    close();

    for (const r of decisionRows ?? []) {
      if (r?.event !== 'decision') continue;
      const d = dayOf(r.answered_at ?? r.time);
      if (!d) continue;
      if (r.bulk === true) d.bulk++;
      if (typeof r.followed === 'boolean') {
        d.decided++;
        if (r.followed) d.followed++;
      }
    }

    const list = [...byDay.values()].sort((x, y) => (x.day < y.day ? -1 : 1)).map(summarize);
    const all = [...byDay.values()].reduce((acc, d) => {
      acc.lengths.push(...d.lengths);
      acc.nonTech.push(...d.nonTech);
      for (const k of ['recommended', 'recommendedEarly', 'reasks', 'idle', 'decided', 'followed', 'bulk']) acc[k] += d[k];
      return acc;
    }, emptyDay(null));
    const total = summarize(all);
    delete total.day;
    const dayAt = (ms) => TK.dayFor(new Date(ms).toISOString(), tz);
    const last = maxAt == null ? null : dayAt(maxAt);
    const span = last && last >= firstDay ? { from: [dayAt(minAt), firstDay].sort()[1], to: last } : null;
    return { firstDay, span, days: list, total, ...(E ? {} : { measured: false }) };
  }
}

/** A day's numbers without the length list. */
function summarize(d) {
  const sorted = [...d.lengths].sort((a, b) => a - b);
  return {
    day: d.day,
    closings: sorted.length,
    median: median(sorted),
    p90: p90(sorted),
    over1000: sorted.filter((x) => x > 1000).length,
    nonTechMedian: median([...d.nonTech].sort((a, b) => a - b)),
    nonTechOver30: d.nonTech.filter((x) => x > NON_TECH_CAP).length,
    recommended: d.recommended,
    recommendedEarly: d.recommendedEarly,
    reasks: d.reasks,
    idle: d.idle,
    decided: d.decided,
    followed: d.followed,
    bulk: d.bulk,
  };
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : '-');

/** The lines to print: the verdict first, then one row per day. */
function report(r, { days = 7 } = {}) {
  const t = r.total;
  // The span the transcript covers: the decision rows cover the whole window, the transcript maybe only part of it.
  const covers = r.span ? ` (transcript ${r.span.from} to ${r.span.to})` : '';
  const head = `Communication, last ${days} day${days === 1 ? '' : 's'}${covers}: `;
  const asRec = t.decided ? `as recommended ${pct(t.followed, t.decided)} (${t.followed} of ${t.decided})` : 'no counted decisions';
  if (!t.closings)
    return [`${head}no closing messages in the transcript; ${t.reasks} re-ask(s), ${asRec}.`];
  const out = [
    `${head}median closing ${t.median} chars (p90 ${t.p90}), ${t.over1000} over 1000; recommendation early in ` +
      `${t.recommendedEarly} of ${t.recommended}; non-technical median ${t.nonTechMedian ?? '-'} %, ${t.nonTechOver30} over ` +
      `${NON_TECH_CAP} %; ${t.reasks} re-ask(s); ${t.idle} idle closing(s); ${asRec}.`,
    '',
    '  day         closings  median   p90  >1000  rec early  non-tech  >30%  re-asks  idle  as recommended',
  ];
  for (const d of r.days)
    out.push(
      `  ${d.day}  ${String(d.closings).padStart(8)}  ${String(d.median ?? '-').padStart(6)}  ${String(d.p90 ?? '-').padStart(4)}` +
        `  ${String(d.over1000).padStart(5)}  ${`${d.recommendedEarly}/${d.recommended}`.padStart(9)}` +
        `  ${(d.nonTechMedian == null ? '-' : `${d.nonTechMedian} %`).padStart(8)}  ${String(d.nonTechOver30).padStart(4)}  ${String(d.reasks).padStart(7)}` +
        `  ${String(d.idle).padStart(4)}  ${d.decided ? `${pct(d.followed, d.decided)} (${d.followed}/${d.decided})` : '-'}${d.bulk ? `, ${d.bulk} bulk` : ''}`,
    );
  out.push('', 'Counts and lengths only; no message text is kept.');
  return out;
}

module.exports = { RECOMMEND, EARLY_SHARE, REASK, IDLE_MAX, IDLE, NON_TECH_CAP, CHUNK_BYTES, nonTechShare, analyze, analyzeFile, report };
