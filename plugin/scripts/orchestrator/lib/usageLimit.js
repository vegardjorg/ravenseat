// =============================================================
// usageLimit.js: the pause when the subscription's usage limit is reached.
//
// WHY: at the limit every new agent fails at once, and a fix round started then is burned for nothing. The queue stops
// starting work until the reset. Running tracks are left alone, and local work (receive, merge) still runs.
//
// THE SIGNAL: Claude Code's StopFailure hook fires when a turn ends on an API error (hook-usage-limit.mjs). Its input
// has no reset time, and a stop with `rate_limit` can also be a plain 429 (the API busy for a moment), which must not
// pause anything. So the session's transcript decides: the last assistant entry or API error row says
// `quotaLimits.status: "rejected"` or `apiError: "usage_limit_reached"`, with the reset. Since Claude Code 2.1.317 an
// API error can be a system api_error row instead (F1, 0w W2b1); the rows are read through clientFor().entries. The text
// of the message is never parsed, and nothing but these fields is kept. If the entry is not written yet, a rate_limit
// stop with a status line window at 100 % also counts.
// A limit without a usable reset time gets a short default pause.
//
// PER CLIENT (HN-6, plans/host-neutral-2026-12.md, form P): decide reads through the adapter of the client that fired
// the hook (default: the hook surface's client, lib/clients/hookSurface.js). An adapter may offer
// usageLimitFrom(input, { tail }) -> { resetsAt (Unix s)|null, type|null } | null (source 'client'); without it a client
// with transcript entries reads its transcript as above; any other client has no reader and decide gives null, so the
// pause comes only from capacity.providerCommand. A status line reading counts only when that client wrote it.
//
// WHAT THIS CANNOT DO: wake a stopped session. Claude Code itself waits and continues an interactive session after the
// reset in most setups. The agents' own transcripts do not show the limit, so the signal comes from the main session.
//
// Kept apart from queueLogic.js, so the hook loads next to nothing. Used by: hook-usage-limit.mjs, logic/guards.js
// (startGuard, exit 12), cli/cost.mjs (limit usageLimit clear), cli/orchestrator.mjs and cli/pulseCheck.mjs (the pulse),
// clientRunner.js and reviewerStart.js (a run Ravenseat started, pauseAfterRun).
// Tested in: __tests__/queueUsageLimit.test.ts, lib/__tests__/review2212Small.test.ts (several kinds of limit, merge).
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * The client adapter (0w W2b1, HN-6 form P): the transcript rows are its format (its entries), asked on first use. The
 * default is the client whose hooks call this library (lib/clients/hookSurface.js); a bridge passes its own.
 */
const hookClient = () => require('./clients/hookSurface.js').hookClient();

/** The adapter's transcript entries reader, or null when the client has none. Never throws. */
function entriesOf(adapter) {
  try {
    const e = adapter?.entries;
    return e && typeof e.parse === 'function' && typeof e.entry === 'function' ? e : null;
  } catch {
    return null; // error-ignored: an entries part that cannot load is a client without transcript rows
  }
}

/** The file name in the data folder. */
const FILE = 'usage-limit.json';
/** The pause when the limit is certain but no reset time is known. */
const DEFAULT_PAUSE_MS = 60 * 60 * 1000;
/** How much of the transcript's end is read: the limit entry is the last thing in it. */
const TAIL_BYTES = 256 * 1024;
/** The exit code of a refused start. */
const EXIT_CODE = 12;
/** Matches ORCHESTRATOR_EXPIRY_MS (2 h) without loading queueLogic.js in the hook. */
const CURSOR_EXPIRY_MS = 2 * 3_600_000;

const number = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/**
 * The limit a transcript entry reports, or null. Only a rejected quota counts; a warning or a plain 429 does not.
 * @returns {{ resetsAt: number|null, type: string|null } | null}
 */
function fromEntry(entry, adapter = hookClient()) {
  const E = entriesOf(adapter);
  if (!E) return null;
  const q = entry?.quotaLimits;
  const info = entry?.apiErrorParams?.rate_limit_info;
  // The 2.1.317+ system row (F1) may carry the code as its error instead of apiError (the adapter's entries read both).
  const err = E.entry(entry).apiError;
  const rejected =
    q?.status === 'rejected' ||
    info?.status === 'rejected' ||
    entry?.apiError === 'usage_limit_reached' ||
    (err?.form === 'system' && err.code === 'usage_limit_reached');
  if (!rejected) return null;
  const type = q?.rateLimitType ?? info?.rateLimitType;
  return { resetsAt: number(q?.resetsAt) ?? number(info?.resetsAt), type: typeof type === 'string' ? type : null };
}

/**
 * The limit at the end of a transcript, or null. The LAST assistant entry or API error row decides: a normal answer or a
 * plain 429 after an old limit means the limit is not what stopped this turn. Other rows and a half-written last line
 * are skipped. An API error row is either form (clientFor().entries): the assistant entry, or since Claude Code 2.1.317
 * the system api_error row (F1, 0w W2b1; before that the new row was skipped and an older entry decided).
 */
function fromTranscriptTail(text, adapter = hookClient()) {
  const E = entriesOf(adapter);
  if (!E) return null;
  const lines = String(text ?? '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    const entry = E.parse(lines[i]);
    if (entry === undefined) continue;
    const e = E.entry(entry);
    if (e.kind === 'assistant' || e.apiError?.form === 'system') return fromEntry(entry, adapter);
  }
  return null;
}

/** The end of a file as text ('' when it cannot be read). Never throws: the hook must not fail. */
function readTail(file) {
  if (typeof file !== 'string' || !file) return '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* nothing to do */
      }
    }
  }
}

/**
 * Does this StopFailure mean the usage limit? Returns the record to save, or null.
 * @param {{ error?: string }|null} input the hook payload as clientFor().hooks.read gives it (error: rate_limit ...)
 * @param {{ tail?: string, observed?: object|null, now?: number, adapter?: object }} [o] the transcript's end, the
 *   status line reading (used only when this client wrote it, lib/rateLimits.js writerOf) and the client that fired the
 *   hook (default: the hook surface's client)
 * @returns {{ until: string, at: string, type: string|null, source: 'client'|'transcript'|'statusline'|'default' } | null}
 */
function decide(input, { tail = '', observed = null, now = Date.now(), adapter = hookClient() } = {}) {
  const record = (untilMs, type, source) => ({
    until: new Date(untilMs).toISOString(),
    at: new Date(now).toISOString(),
    type,
    source,
  });
  const fromFound = (found, source) => {
    const ms = number(found.resetsAt) !== null ? found.resetsAt * 1000 : null;
    const type = typeof found.type === 'string' ? found.type : null;
    return ms !== null && ms > now ? record(ms, type, source) : record(now + DEFAULT_PAUSE_MS, type, 'default');
  };
  // The adapter's own reader decides alone when it has one (HN-6): never the Claude transcript rows for another client.
  if (typeof adapter?.usageLimitFrom === 'function') {
    let own = null;
    try {
      own = adapter.usageLimitFrom(input, { tail });
    } catch {
      own = null; // error-ignored: the hook must not fail; an unreadable payload saves no pause
    }
    return own && typeof own === 'object' ? fromFound(own, 'client') : null;
  }
  const found = fromTranscriptTail(tail, adapter);
  if (found) return fromFound(found, 'transcript');
  // No entry to read: a rate_limit stop with a window at 100 % that has not reset. The later reset is the one that counts.
  // Only this client's own status line reading counts (a reading of another client is not this session's window).
  if (input?.error !== 'rate_limit') return null;
  if (!observed || !adapter || require('./rateLimits.js').writerOf(observed) !== adapter.id) return null;
  const full = ['five_hour', 'seven_day']
    .map((type) => ({ type, w: observed?.[type] }))
    .filter(({ w }) => number(w?.used_percentage) !== null && w.used_percentage >= 100 && number(w?.resets_at) !== null && w.resets_at * 1000 > now)
    .sort((x, y) => y.w.resets_at - x.w.resets_at);
  return full.length ? record(full[0].w.resets_at * 1000, full[0].type, 'statusline') : null;
}

// ---- A run Ravenseat started itself (CODEX-QUOTA-PAUSE-1) ------------------------------------------------------------
// Codex and Antigravity have no StopFailure hook here. Their runner (lib/clientRunner.js, lib/reviewerStart.js) sees the
// client's own error text when a run ends without quota, and saves the pause from it. Only for the client that leads the
// queue: another client's limit does not stop the leader. Nothing of the text is kept.

/** The words of a used-up limit. A plain 429 has none of them. */
const LIMIT_WORDS = /\busage[ _]limit|\bspend limit reached|\bhit your (?:[\w'\u2019 -]{1,40} )?limit\b|\bquota exceeded|\bexceeded your (?:[\w'\u2019 -]{1,40} )?quota\b|\bquota will reset\b|\binsufficient_quota\b|\bout of (?:extra usage|(?:usage )?credits)\b|\bcredit balance (?:is )?too low\b/i;
/** The words of a busy API, also when the text names a limit or a quota. */
const BUSY_WORDS = /\bnot your usage limit\b|\bper (?:second|minute)\b/i;
const saysLimit = (text) => LIMIT_WORDS.test(String(text ?? '')) && !BUSY_WORDS.test(String(text ?? ''));
/** "try again at 10:53 PM", and with the day in front when that is not today: "try again at Dec 30th, 2026 10:53 PM". */
const TRY_AGAIN = /\btry again at (?:([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}),? )?(\d{1,2}):(\d{2})(?:\s?([ap])\.?m\b)?/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "will reset after 2h15m30s", "retry in 34.5s", "try again in 3 days 4 hours": how long until the reset. */
const RESETS_IN = /\b(?:resets?|retry|try again) (?:after|in) ((?:\d+(?:\.\d+)?\s?(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)(?![a-z])[ ,]*)+)/i;
const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };

/** The reset a message names as a length of time from now, in ms, or null. */
function resetAfter(text, now) {
  const length = RESETS_IN.exec(text)?.[1];
  if (!length) return null;
  return [...length.matchAll(/(\d+(?:\.\d+)?)\s?([dhms])/gi)].reduce((at, [, n, unit]) => at + Number(n) * UNIT_MS[unit.toLowerCase()], now);
}

/**
 * The reset a client's message names, in ms, or null: a time of day, else a length of time (resetAfter). The time of day is this
 * machine's local time, and without a day it is today's. The message has no seconds, so the end of that minute counts: the limit
 * still holds at its start.
 */
function resetInText(text, now = Date.now()) {
  const m = TRY_AGAIN.exec(String(text ?? ''));
  if (!m) return resetAfter(String(text ?? ''), now);
  const [, month, day, year, h, min, half] = m;
  const hour = half ? (Number(h) % 12) + (half.toLowerCase() === 'p' ? 12 : 0) : Number(h);
  if (hour > 23 || Number(min) > 59 || (half && (Number(h) < 1 || Number(h) > 12))) return null;
  const at = new Date(now);
  if (month) {
    if (!MONTHS.includes(month.toLowerCase())) return null;
    at.setFullYear(Number(year), MONTHS.indexOf(month.toLowerCase()), Number(day));
  }
  return at.setHours(hour, Number(min), 59, 0);
}

/**
 * The pause for a run that ended without quota, or null: no full window and no usage limit in its text, or a reset that has passed.
 * @param {string|null} text what the client said when the run ended
 * @param {{ windows?: { minutes: number, used: number, resetsAt: number|null }[], now?: number }} [o] windows: the client's own
 *   quota reading (lib/clientQuota.js). A full window that has not reset decides alone, whatever the text says: a client's runs
 *   are marked quota by wider words than LIMIT_WORDS (its FAILURES)
 * @returns {{ until: string, at: string, type: string|null, source: 'client'|'default' } | null}
 */
function fromRunText(text, { windows = [], now = Date.now() } = {}) {
  const [full] = windows.filter((w) => w.used >= 100 && number(w.resetsAt) !== null && w.resetsAt > now).sort((a, b) => b.resetsAt - a.resetsAt);
  if (!full && !saysLimit(text)) return null;
  const reset = full ? full.resetsAt : resetInText(text, now);
  if (reset !== null && reset <= now) return null;
  return {
    until: new Date(reset ?? now + DEFAULT_PAUSE_MS).toISOString(),
    at: new Date(now).toISOString(),
    type: { 300: 'five_hour', 10080: 'seven_day' }[full?.minutes] ?? null,
    source: reset === null ? 'default' : 'client',
  };
}

/**
 * Is a limit that `client` hit saved? Only the leading client's: another client's limit does not stop the leader. With
 * usageLimit.scope "account" the limit of a named account is saved too: it pauses no start, and the launcher reads it.
 * @param {string} client
 * @param {{ folder?: string, host?: string, cfg?: object, account?: string|null }} [o] host: the leading client (default:
 *   the recorded one); account: accountForSession
 */
function savesLimit(client, { folder, host, cfg, account = null } = {}) {
  if (client === (host ?? require('./clients/index.js').currentHost({ folder }))) return true;
  return accountOf(account) !== null && scopeOf(cfg) === 'account';
}

/**
 * Saves the pause after a run that ended without quota, and gives the time it ends, for the run's own file and its next step.
 * Null: no pause (another client than the leader, a run on another machine, usageLimit.pause false, or fromRunText gives none).
 * Never throws. A pause that could not be saved still gives its time.
 * @param {{ client: string, text: string|null, machine?: string|null }} run
 * @param {{ folder?: string, cfg?: object, host?: string, quota?: Function, now?: number }} [o] for the tests
 * @returns {Promise<string|null>}
 */
async function pauseAfterRun({ client, text, machine = null }, { folder, cfg, host, quota, now = Date.now() } = {}) {
  if (machine) return null;
  try {
    const at = folder ?? require('./queueConfig.js').dataFolder();
    if (!savesLimit(client, { folder: at, host })) return null;
    if ((cfg ?? require('./queueConfig.js').config()).usageLimit?.pause === false) return null;
    let reading = null;
    try {
      const ask = quota ?? require('./clientQuota.js').quotaOf;
      // First without the data folder: Antigravity keeps its answer there for ten minutes, and one from before this run is not
      // full yet. With it when that gives nothing (the status line's reading is only there); agy, which has just failed and can
      // take 15 seconds, is then not started again.
      reading = await ask(client, { now });
      if (!reading?.windows?.length) reading = await ask(client, { folder: at, now, run: () => Promise.reject(new Error('asked already')) });
    } catch {
      reading = null; // error-ignored: the time in the text counts, else the default pause
    }
    const next = fromRunText(text, { windows: reading?.windows ?? [], now });
    if (!next) return null;
    const before = read(at);
    // A guess of an hour says nothing new about a pause that is on.
    if (next.source === 'default' && isActive(before, now)) return before.until;
    try {
      write(at, recordFor(before, next, null, now));
    } catch {
      /* error-ignored: no pause for the other starts; the run is still marked and its next step names the time */
    }
    return next.until;
  } catch {
    return null; // error-ignored: no project config or an unreadable one: the run ends as before, without a pause
  }
}

/**
 * When the limit that ended this run resets, in ms, while that lies ahead; else null. `value` is from a run's own file, so only
 * a time comes out of it.
 */
function waitsUntil(value, now = Date.now()) {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) && at > now ? at : null;
}

/** The next step of a run that ended at the limit: not before the reset. `step` as it is when nothing is waited for. */
function afterReset(step, value, now = Date.now()) {
  const at = waitsUntil(value, now);
  return at === null ? step : `wait until ${whenText({ until: at })}, when the usage limit resets (a new run fails before that). After that: ${step}`;
}

/** Is the pause still on? */
function isActive(rec, now = Date.now()) {
  const until = Date.parse(rec?.until);
  return Number.isFinite(until) && until > now;
}

/** The one of two limits with the later reset; `at` stays when the limit began. */
function laterReset(previous, next) {
  return Date.parse(next.until) > Date.parse(previous.until) ? { ...next, at: previous.at } : previous; // node-safety-ok: previous is active (a valid time), and an unreadable next keeps it
}

/**
 * A new limit on top of the saved one: the later reset wins (laterReset). `last` is the latest hit. `hits` is there when
 * more than one kind of limit was hit: each kind with its own reset and its own latest hit, so each ends by itself.
 */
function merge(previous, next, now = Date.now()) {
  if (!isActive(previous, now)) return next;
  const { hits: _hits, types: _types, ...before } = previous;
  const old = hitsOf(previous).filter((h) => isActive(h, now));
  const [hit] = hitsOf(next);
  const same = old.find((h) => h.type === hit.type);
  const hits = [...old.filter((h) => h !== same), same ? { ...hit, until: laterReset(same, hit).until } : hit];
  return { ...laterReset(before, next), last: next.at, ...(hits.length > 1 ? { hits } : {}) };
}

// ---- Lifted by a measurement (LIMIT-MARK-MEASURED-1) ---------------------------------------------------------------
// The quota can be reset early, and the reset time saved with the pause does not show it. The status line's reading
// does: measured after the latest hit and below 100 % ends the queue-wide pause. Only the bound orchestrator session's
// own reading counts (rate-limits.json `bound`, lib/rateLimits.js withBound, with the time each window was measured).
// A record under accounts belongs to another account, so the reading never touches it.

/** The windows the status line measures, with their names in the pulse. */
const WINDOWS = { five_hour: '5-hour window', seven_day: 'weekly window' };

/**
 * Every kind of limit hit during the pause, as { type (null: unknown), until, at (its latest hit) }. A record saved
 * before `hits` existed has only `types`: each of them then holds as long as the record.
 */
function hitsOf(rec) {
  if (Array.isArray(rec?.hits) && rec.hits.length) return rec.hits.map((h) => ({ type: h?.type ?? null, until: h?.until, at: h?.at }));
  const types = Array.isArray(rec?.types) && rec.types.length ? rec.types : [rec?.type ?? null];
  return types.map((type) => ({ type, until: rec?.until, at: rec?.last ?? rec?.at }));
}

/** The windows whose reading ends one hit (measured after it and below 100 %), or null when the hit holds. */
function liftKeys(hit, observed, now) {
  const hitAt = Date.parse(hit.at);
  if (!Number.isFinite(hitAt)) return null;
  const read = Object.keys(WINDOWS).filter((key) => {
    const w = observed?.[key];
    return number(w?.used_percentage) !== null && !(number(w.resets_at) !== null && w.resets_at * 1000 <= now);
  });
  const low = (key) => {
    const at = Date.parse(observed[key].measured);
    return Number.isFinite(at) && at > hitAt && at <= now && observed[key].used_percentage < 100;
  };
  const needed = hit.type === null ? read : [hit.type];
  return needed.length && needed.every((key) => read.includes(key) && low(key)) ? needed : null;
}

/**
 * The reading that ends the queue-wide pause, or null when the pause holds (or none is on). Each hit still on must be
 * answered by its own window, measured after that hit (not in the future) and below 100 %; a limit of unknown type needs
 * that of every window in the reading, and at least one. A window whose own reset has passed is no reading. A type the
 * status line has no window for (seven_day_opus) holds until its own reset: the weekly window below 100 % is normal
 * while that limit is reached, so it says nothing about it.
 * @param {object|null} rec the saved record
 * @param {object|null} observed the bound session's reading (observedFor)
 * @returns {{ time: string, type: string|null, windows: { name: string, percent: number }[] } | null}
 */
function liftedBy(rec, observed, now = Date.now()) {
  if (!isActive(rec, now)) return null;
  const answers = hitsOf(rec).filter((h) => isActive(h, now)).map((h) => liftKeys(h, observed, now));
  if (!answers.length || answers.includes(null)) return null;
  const keys = [...new Set(answers.flat())];
  return {
    time: new Date(Math.min(...keys.map((key) => Date.parse(observed[key].measured)))).toISOString(), // node-safety-ok: liftKeys took only readable times
    type: rec.type ?? null,
    windows: keys.map((key) => ({ name: WINDOWS[key], percent: observed[key].used_percentage })),
  };
}

/**
 * The queue-wide record without the hits that are over (their reset passed, or a newer reading ended them), so a lifted
 * weekly pause does not come back with a later 5-hour hit. The same object when nothing is over, null when every hit
 * is. A record that is not active is returned as it is.
 */
function stillOn(rec, observed, now = Date.now()) {
  if (!isActive(rec, now)) return rec;
  const all = hitsOf(rec);
  const hits = all.filter((h) => isActive(h, now) && !liftKeys(h, observed, now));
  if (hits.length === all.length) return rec;
  if (!hits.length) return null;
  const [top] = [...hits].sort((a, b) => Date.parse(b.until) - Date.parse(a.until)); // node-safety-ok: every hit left is active, so its time is valid
  const one = hits.length === 1;
  return { until: top.until, at: rec.at, type: top.type, source: rec.source, last: one ? top.at : rec.last, ...(one ? {} : { hits }) };
}

/**
 * The reading that may lift the pause: the bound orchestrator session's own (orchestrator.json session_id), written by
 * the host's client. Read only while a queue-wide pause is on. Null (the pause holds) when there is none.
 */
function observedFor(folder, rec, now = Date.now()) {
  if (!folder || !isActive(rec, now)) return null;
  try {
    const session = readCursor(folder)?.session_id;
    const bound = require('./rateLimits.js').readObserved(folder)?.bound;
    return session && bound?.session === session ? bound : null;
  } catch {
    return null; // error-ignored: no reading, so the pause holds
  }
}

/**
 * Removes the queue-wide record when a reading ends it (the accounts still paused stay). The record is read again and
 * compared right before the removal: when a hit was saved in between, nothing is removed and the next pulse decides.
 * When only some of the hits are over, the record is saved without them, so they stay over when the reading is gone.
 * Returns the reading (liftedBy), or null when the pause was not removed.
 */
function dropLifted(folder, now = Date.now()) {
  const rec = read(folder);
  const observed = observedFor(folder, rec, now);
  const lift = liftedBy(rec, observed, now);
  const kept = lift ? null : stillOn(rec, observed, now);
  if ((!lift && kept === rec) || JSON.stringify(read(folder)) !== JSON.stringify(rec)) return null;
  if (kept) {
    write(folder, { ...kept, ...(rec.accounts ? { accounts: rec.accounts } : {}) });
    return null;
  }
  if (pausedAccounts(rec, now).length) write(folder, { accounts: rec.accounts });
  else clear(folder);
  return lift;
}

/** The pulse's line about a pause that a reading ended. */
function liftText(lift) {
  const shown = lift.windows.map((w) => `the ${w.name} at ${w.percent} %`).join(' and ');
  return `The ${typeText(lift)} pause is lifted: the status line measured ${shown} (${whenText({ until: lift.time })}), after the limit was hit.`;
}

/** Reads <folder>/orchestrator.json lightly (never throws; null when missing or broken). */
function readCursor(folder) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(folder, 'orchestrator.json'), 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Does this StopFailure belong to the queue's active orchestrator session (GitHub #5 comment #5)?
 * An unrelated `claude -p` run in the same repo (for example under another CLAUDE_CONFIG_DIR profile) has a
 * different session_id and must not pause the queue. A synthetic payload without a session id still passes.
 * @param {{ session?: string|null }} input
 * @param {{ cursor?: { session_id?: string, updated?: string }|null, now?: number, expiryMs?: number }} [o]
 */
function belongsToQueue(input, { cursor = null, now = Date.now(), expiryMs = CURSOR_EXPIRY_MS, runningIds = [] } = {}) {
  const session = typeof input?.session === 'string' && input.session.trim() ? input.session.trim() : null;
  if (!session) return true;
  // A track started through tracks.launch (SEAM-5) is a session of its own, run in its queue worktree
  // (.claude/worktrees/queue-<id>, lib/trackLauncher.js): its limit is the queue's limit, bound orchestrator or not.
  const m = /[\\/]\.claude[\\/]worktrees[\\/]queue-([A-Za-z0-9._-]+)(?:[\\/]|$)/.exec(String(input?.cwd ?? ''));
  if (m && runningIds.includes(m[1])) return true;
  if (!cursor || typeof cursor !== 'object') return false;
  const updated = Date.parse(cursor.updated ?? '');
  if (!Number.isFinite(updated) || now - updated > expiryMs) return false;
  const bound = typeof cursor.session_id === 'string' && cursor.session_id.trim() ? cursor.session_id.trim() : null;
  if (!bound) return false;
  return session === bound;
}

// ---- Per account (UL-2, GitHub #5) --------------------------------------------------------------------------------
// tracks.launch may run tracks on several accounts, clients or local models. The launcher names the account of a track
// in its stdout JSON (`account`, an opaque id Ravenseat never interprets), stored on the attempt (launched.account).
// A limit hit by such a track is saved under that account: { ...queue-wide record, accounts: { <id>: record } }.
// usageLimit.scope "queue" (default): any saved limit pauses every start, as before. "account": only the queue-wide
// record (the orchestrator's session, in-chat agents, launched tracks that named no account) pauses starts; an
// account's limit is handed to the launcher (paused_accounts in the launch file), which starts that account's work
// elsewhere or later. usageLimit.pause false (a weakened guard) turns every pause off.

/** An account id as the launcher may name it: 1-64 of letters, digits and . _ @ : - (else null). */
function accountOf(x) {
  const s = typeof x === 'string' ? x.trim() : '';
  return /^[A-Za-z0-9._@:-]{1,64}$/.test(s) ? s : null;
}

/** The scope in effect: 'account' only when set so, else 'queue'. */
function scopeOf(cfg) {
  return cfg?.usageLimit?.scope === 'account' ? 'account' : 'queue';
}

/**
 * The account of the session that hit the limit, or null (the queue's own account): the running task whose launched
 * attempt has that session id, or whose queue worktree the session works in, and whose launcher named an account.
 * @param {{ session?: string|null, cwd?: string|null }} input
 * @param {object[]} tasks queue.json's tasks
 */
function accountForSession(input, tasks) {
  const session = typeof input?.session === 'string' ? input.session.trim() : '';
  const m = /[\\/]\.claude[\\/]worktrees[\\/]queue-([A-Za-z0-9._-]+)(?:[\\/]|$)/.exec(String(input?.cwd ?? ''));
  for (const o of tasks ?? []) {
    if (o?.status !== 'running') continue;
    const attempts = Array.isArray(o.attempts) ? o.attempts : [];
    const bySession = session ? attempts.find((a) => a?.session_id === session || a?.launched?.external_id === session) : null;
    const hit = bySession ?? (m && m[1] === String(o.id) ? attempts.filter((a) => a?.launched).at(-1) : null);
    const acc = accountOf(hit?.launched?.account);
    if (acc) return acc;
  }
  return null;
}

/**
 * Adds a new limit: under its account when it has one, else to the queue-wide record. Returns the record to save. A
 * queue-wide hit that `observed` has ended is left out first (stillOn). Default: the reading in the folder `previous`
 * was read from (read), so the hook gets it without asking.
 */
function recordFor(previous, next, account, now = Date.now(), observed = observedFor(READ_FROM.get(previous), previous, now)) {
  const prev = previous && typeof previous === 'object' ? previous : {};
  const acc = accountOf(account);
  if (!acc) {
    const top = merge(prev.until ? stillOn(prev, observed, now) : null, next, now);
    return prev.accounts ? { ...top, accounts: prev.accounts } : top;
  }
  const accounts = { ...(prev.accounts ?? {}) };
  accounts[acc] = merge(accounts[acc] ?? null, next, now);
  return { ...prev, accounts };
}

/** The accounts paused now: [{ account, until, type }], the latest reset first. */
function pausedAccounts(rec, now = Date.now()) {
  return Object.entries(rec?.accounts ?? {})
    .filter(([, r]) => isActive(r, now))
    .map(([account, r]) => ({ account, until: r.until, type: r.type ?? null }))
    .sort((a, b) => Date.parse(b.until) - Date.parse(a.until));
}

/**
 * The record that pauses starts under a scope: the queue-wide one, and with scope "queue" also the latest account's.
 * Null when nothing pauses. A newer reading below 100 % (`observed`, see liftedBy) ends the queue-wide one.
 */
function effective(rec, scope = 'queue', now = Date.now(), observed = null) {
  const on = isActive(rec, now) ? stillOn(rec, observed, now) : null;
  const top = on ? { until: on.until, at: on.at, type: on.type ?? null, source: on.source } : null;
  if (scope === 'account') return top;
  const acc = Object.values(rec?.accounts ?? {}).filter((r) => isActive(r, now));
  const all = [top, ...acc].filter(Boolean).sort((a, b) => Date.parse(b.until) - Date.parse(a.until));
  return all[0] ?? null;
}

/** The folder each record was read from (recordFor finds the reading there). */
const READ_FROM = new WeakMap();

/** The saved record in `folder`, or null. */
function read(folder) {
  try {
    const rec = require('./stateFile.js').parseJson(fs.readFileSync(path.join(folder, FILE), 'utf8'));
    if (rec && typeof rec === 'object') READ_FROM.set(rec, folder);
    return rec;
  } catch {
    return null;
  }
}

/** Saves the record (a temporary file renamed over the old one). */
function write(folder, rec) {
  const file = path.join(folder, FILE);
  require('./store/fileBackend.js').writeText(file, `${JSON.stringify(rec, null, 2)}\n`, { mkdir: false });
}

/** Removes the record. */
function clear(folder) {
  fs.rmSync(path.join(folder, FILE), { force: true });
}

/** The reset in the owner's local time, with the weekday since a weekly limit can be days away. */
function whenText(rec) {
  return new Date(rec.until).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The name of the limit for the messages. */
function typeText(rec) {
  if (rec?.type === 'seven_day') return 'weekly limit';
  if (rec?.type === 'five_hour') return 'session limit';
  return 'limit';
}

/**
 * The guard's stop while the pause is on, or null.
 * @returns {{ code: number, stop: 'usageLimit', until: string, summary: string, message: string } | null}
 */
function guard(rec, now = Date.now()) {
  if (!isActive(rec, now)) return null;
  const when = whenText(rec);
  return {
    code: EXIT_CODE,
    stop: 'usageLimit',
    until: rec.until,
    summary: `the usage limit is reached until ${when}`,
    message:
      `USAGE LIMIT: the ${typeText(rec)} is reached until ${when}. No new tracks or fix rounds start, because they would ` +
      'only fail. Running tracks are left alone, and delivered tracks can still be received and merged. If you have ' +
      'added capacity: ravenseat limit usageLimit clear. One task anyway: start <id> --force.',
  };
}

/** The tracks that were running when the limit hit (started before it, still running). */
function runningAtLimit(tasks, rec) {
  const at = Date.parse(rec?.at);
  return (tasks ?? [])
    .filter((o) => o.status === 'running' && (!Number.isFinite(at) || !(Date.parse(o.started) > at)))
    .map((o) => o.id);
}

/**
 * What a pulse says about the limit (cli/orchestrator.mjs, cli/pulseCheck.mjs). During the pause: the stop and the tracks that
 * were running. The first pulse after the reset, or after a newer reading below 100 % (dropLifted): which tracks to look
 * at, once, and the record goes.
 * @param {string} folder the data folder
 * @param {{ tasks: object[], cfg: object, stopNow: () => object|null, cli: string }} o stopNow: L.usageLimitGuard
 * @returns {{ look: string[], lines: string[] }} look: the pause is over and there are tracks to look at (a next step); lines: to read
 */
function pauseLines(folder, { tasks, cfg, stopNow, cli }) {
  const rec = read(folder);
  if (!rec) return { look: [], lines: [] };
  const off = cfg.usageLimit?.pause === false;
  const running = runningAtLimit(tasks, rec);
  const over = (text, how) => (running.length ? { look: [`${text} Tracks that were running when it hit: ${running.join(', ')}${how}`], lines: [] } : { look: [], lines: [text] });
  const lift = off ? null : dropLifted(folder);
  if (lift) {
    const said = over(liftText(lift), ` (a stopped one: ${cli} resume <id> --reason context).`);
    const rest = pauseLines(folder, { tasks, cfg, stopNow, cli }); // the accounts still paused, if any
    return { look: [...said.look, ...rest.look], lines: [...said.lines, ...rest.lines] };
  }
  const stop = stopNow();
  if (stop) return { look: [], lines: [stop.message, ...(running.length ? [`Running when it hit: ${running.join(', ')}.`] : [])] };
  // An account's limit under usageLimit.scope account (UL-2) pauses no start: say which, keep the record.
  const accounts = pausedAccounts(rec);
  if (accounts.length && scopeOf(cfg) === 'account' && !off)
    return { look: [], lines: [`Accounts at their usage limit (the launcher gets them as paused_accounts): ${accounts.map((x) => `${x.account} until ${whenText(x)}`).join(', ')}.`] };
  if (isActive(rec) || accounts.length) return { look: [], lines: [] }; // turned off in the config: keep the record, say nothing
  clear(folder);
  return over('The usage limit has reset.', `. An agent that stopped gets a new one with ${cli} resume <id> --reason context (not counted as a fix round).`);
}

module.exports = {
  FILE, DEFAULT_PAUSE_MS, EXIT_CODE, CURSOR_EXPIRY_MS,
  fromRunText, savesLimit, pauseAfterRun, waitsUntil, afterReset, pauseLines,
  readCursor, belongsToQueue, fromEntry, fromTranscriptTail, readTail, decide, isActive, merge, read, write, clear, whenText, guard, runningAtLimit,
  accountOf, scopeOf, accountForSession, recordFor, pausedAccounts, effective, liftedBy, observedFor, dropLifted, liftText,
};
