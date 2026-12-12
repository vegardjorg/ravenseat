// =============================================================
// decideSeen.js: "Seen" on a decision card that writes nothing, kept until the facts change (U4, audit section 4.2).
//
// Why: the stuck cards in `ravenseat decide` and the board's Decisions room (aging, SILENT, SPINNING, a merge conflict,
// red gates, a permission prompt, tool trouble) recommend "Seen", which wrote nothing, so the card came back on the next
// list or reload, and `decide --apply-recommended --ids all` refused it. Now "Seen" is recorded per card key with a
// fingerprint of the facts behind the card, in <dataFolder>/decide-seen.json { key: { fp, at } }. A card is hidden
// while its fingerprint matches; when the facts change (another stop, a new run, a new kind of trouble) it shows again.
// A key no longer in the list is dropped from the file the next time `ravenseat decide` lists, so a later stop of the
// same task shows too.
//
// Only a card whose recommended answer writes nothing (action keep) can be marked: an owner question, a QA check, a
// proposal or a track question is never hidden this way. The measured minutes (silent for 52 min, aging 3 h) are not in
// the fingerprint, or the card would come back every minute.
//
// Fail open: a missing or broken file reads as nothing seen; a write that fails returns { ok: false }.
// Used by: cli/decide.mjs (currentInbox filters, decide --seen writes) and queue-board/data/state.mjs (the board's
// inbox). Tested in lib/__tests__/decideSeen.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { renameWithRetry } = require('./stateFile.js');

const SEEN_FILE = 'decide-seen.json';

/** The marks: { key: { fp, at } }, or {} (no file, not JSON). */
function readSeen(folder) {
  try {
    const x = JSON.parse(fs.readFileSync(path.join(folder, SEEN_FILE), 'utf8'));
    if (!x || typeof x !== 'object' || Array.isArray(x)) return {};
    const out = {};
    for (const [k, v] of Object.entries(x)) if (v && typeof v.fp === 'string') out[k] = { fp: v.fp, at: v.at ?? null };
    return out;
  } catch {
    return {};
  }
}

/** The file's time, for a cache key (0 when it is missing). */
function seenStamp(folder) {
  try {
    return fs.statSync(path.join(folder, SEEN_FILE)).mtimeMs;
  } catch {
    return 0;
  }
}

/** Can the owner mark this card Seen? Its recommended answer writes nothing (action keep). */
function seenable(item) {
  return item?.options?.find((o) => o.recommended)?.action?.type === 'keep';
}

/** The facts behind a stuck card, without the measured minutes: the same facts give the same fingerprint. */
function fingerprint(h, item) {
  const facts = [
    item?.kind ?? null,
    item?.heading ?? null,
    h?.status ?? null,
    h?.start ?? null,
    h?.open_block ?? null,
    // V4 (review P1-8): the stop's own time and the attempt, when the inbox carries them, so a new gate-red in a later
    // round is a new card even with the same code and note.
    h?.stop ? [h.stop.code ?? null, h.stop.note ?? null, h.stop.file ?? null, h.stop.from ?? null] : null,
    h?.attempt ?? null,
    !!h?.aging,
    !!h?.without_agent,
    h?.no_agent_round ? [h.no_agent_round.round ?? null, h.no_agent_round.reason ?? null] : null,
    !!h?.long_silent,
    !!h?.long_spinning,
    h?.awaiting_approval ? [h.awaiting_approval.tool ?? null, h.awaiting_approval.since ?? null] : null,
    // V4 (review P1-8): the time of the newest refusal or failure, so a new one after Seen shows the card again.
    h?.tool_trouble
      ? [
          !!h.tool_trouble.denied,
          h.tool_trouble.denied?.tool ?? null,
          h.tool_trouble.denied?.last ?? null,
          !!h.tool_trouble.failing,
          h.tool_trouble.failing?.tool ?? null,
          h.tool_trouble.failing?.last ?? null,
        ]
      : null,
  ];
  return crypto.createHash('sha1').update(JSON.stringify(facts)).digest('hex').slice(0, 16);
}

/**
 * V4 (review P1-8): did the SILENT or SPINNING spell begin after the Seen mark? The minutes are not in the fingerprint,
 * so the spell's start (now minus its length) is set against the mark's time: a new spell in a later round shows again.
 */
function newSpell(h, at, now) {
  const marked = Date.parse(at ?? '');
  if (!Number.isFinite(marked)) return false;
  const began = (min) => (typeof min === 'number' && Number.isFinite(min) ? now - min * 60_000 : -Infinity);
  return began(h?.long_silent) > marked || began(h?.long_spinning?.minutes) > marked;
}

/** The stuck entries of the inbox as { h, item, key, fp } (DEC is lib/queueDecisions.js). */
function stuckCards(inbox, DEC) {
  return (inbox?.stuck ?? []).map((h) => {
    const item = DEC.fromInbox({ stuck: [h] })[0];
    return { h, item, key: item?.key ?? `unstick:${h.id}`, fp: fingerprint(h, item) };
  });
}

/**
 * The inbox without the cards marked Seen whose facts are unchanged; count follows, and seen_hidden says how many went.
 * The same object back when nothing is hidden.
 */
function hideSeen(inbox, seen, DEC, { now = Date.now() } = {}) {
  if (!inbox || !seen || !Object.keys(seen).length || !(inbox.stuck ?? []).length) return inbox;
  const keep = [];
  let hidden = 0;
  for (const c of stuckCards(inbox, DEC)) {
    if (seen[c.key]?.fp === c.fp && seenable(c.item) && !newSpell(c.h, seen[c.key].at, now)) hidden += 1;
    else keep.push(c.h);
  }
  if (!hidden) return inbox;
  return { ...inbox, stuck: keep, count: Math.max(0, (inbox.count ?? 0) - hidden), seen_hidden: hidden };
}

function writeSeen(folder, marks) {
  const file = path.join(folder, SEEN_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(marks, null, 2)}\n`);
    renameWithRetry(tmp, file);
    return { ok: true };
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* nothing to clean */
    }
    return { ok: false, error: e?.code ?? 'could not write' };
  }
}

/**
 * Marks cards Seen: `cards` is [{ key, fp }]. `currentKeys` (the stuck keys now) drops marks of cards no longer in the
 * list. @returns {{ ok: boolean, error?: string }}
 */
function markSeen(folder, cards, { currentKeys = null, now = Date.now() } = {}) {
  const marks = pruned(readSeen(folder), currentKeys);
  for (const c of cards) marks[c.key] = { fp: c.fp, at: new Date(now).toISOString() };
  return writeSeen(folder, marks);
}

function pruned(marks, currentKeys) {
  if (!currentKeys) return marks;
  const keys = new Set(currentKeys);
  return Object.fromEntries(Object.entries(marks).filter(([k]) => keys.has(k)));
}

/** Drops the marks of cards no longer in the list; writes only when one went. */
function pruneSeen(folder, currentKeys) {
  const marks = readSeen(folder);
  const kept = pruned(marks, currentKeys);
  if (Object.keys(kept).length === Object.keys(marks).length) return { ok: true, dropped: 0 };
  const r = writeSeen(folder, kept);
  return { ...r, dropped: Object.keys(marks).length - Object.keys(kept).length };
}

module.exports = { SEEN_FILE, readSeen, seenStamp, seenable, fingerprint, stuckCards, hideSeen, markSeen, pruneSeen };
