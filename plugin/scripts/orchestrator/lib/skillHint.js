// =============================================================
// skillHint.js: one context line that names the matching Ravenseat skill when the owner's message clearly asks for
// what a skill does (U5), English phrases only (LANG-WORDS-2, owner 17.12). "add this to the queue" -> /ravenseat:add-to-queue.
//
// Why: the plain-language table in CLAUDE.queue.md is easy to miss after a compaction or in a long session, and a
// request done by hand instead of through its skill skips the skill's steps (sizing, ownership, owner questions). A
// small fixed keyword table on the message is deterministic and costs nothing when nothing matches.
//
// Rules: only on a clear match (whole phrases, not single words); at most once per skill per session; never in a track
// (a subagent or a linked worktree), never for a system message (<task-notification>, <agent-message>), never when this
// or an earlier message of the session names the skill (/ravenseat:queue: an answer to its question is no new request),
// and never with guidance quiet (lib/guidance.js). One line, about 25 tokens.
// State: <tmp>/queue-skill-hint/<session>.json, the skills already named, by a hint or by a message (SKILL_HINT_STATE
// overrides); swept after 7 days (lib/stateSweep.js).
// Used by hook-context.mjs (UserPromptSubmit).// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The table: skill and the phrases that clearly ask for it (lower case; matched on word boundaries). */
const TABLE = Object.freeze([
  // Only as a request of its own at the start of a sentence: "when did you start the queue?" is no request. It ends the
  // sentence or is followed by punctuation, please, now or again: "start the queue worker" is another thing.
  { skill: 'queue', phrases: [], res: [/(?:^|[.!?\n])\s*(?:please\s+)?(?:start|take\s+over)\s+the\s+queue(?=[^\S\n]*(?:$|\n|[^\p{L}\p{N}_\s/-](?![\p{L}\p{N}]))|\s+(?:please|now|again)\b)/iu] },
  { skill: 'add-to-queue', phrases: ['add one task to the queue', 'add a task to the queue', 'add to the queue', 'add it to the queue', 'add this to the queue', 'add them to the queue', 'put it in the queue', 'queue it', 'queue this'] },
  { skill: 'parallel-wave', phrases: ['run in parallel', 'in parallel agents', 'next wave', 'split across agents'] },
  { skill: 'decide', phrases: ['what waits on me', 'what is waiting on me', "what's waiting on me", 'what do you need from me', 'go through my decisions'] },
  // A review needs an area and a lens ("review lib/merge for security"), or "<lens> review of": "review this" alone is
  // too common to be a clear match.
  {
    skill: 'review',
    phrases: [],
    res: [
      /\breview\s+(?:the\s+)?\S+(?:\s+\S+){0,3}?\s+for\s+(?:security|logic|ux|architecture)\b/i,
      /\b(?:full|security|logic|ux|architecture)\s+review\s+of\s+\S/i,
    ],
  },
  { skill: 'board', phrases: ['open the board', 'show the board', 'start the board'] },
]);

const stateDir = (env = process.env) => env.SKILL_HINT_STATE || path.join(os.tmpdir(), 'queue-skill-hint');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A phrase as a whole-words pattern (letters incl. æøå count as word characters). */
const phraseRe = (p) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${escape(p).replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
const COMPILED = TABLE.map((r) => ({ skill: r.skill, res: [...r.phrases.map(phraseRe), ...(r.res ?? [])] }));
/** A skill named by its command (/queue, /ravenseat:queue), not as a part of a file path (docs/queue/tasks.md). */
const NAMED = TABLE.map((r) => ({ skill: r.skill, re: new RegExp(`(?<![\\w./-])/(?:ravenseat:)?${escape(r.skill)}(?![\\w/-]|\\.\\w)`, 'i') }));

/** The skills a message clearly asks for, in table order. */
function matches(prompt) {
  const p = String(prompt ?? '');
  if (!p.trim() || p.length > 4_000) return [];
  return COMPILED.filter((r) => r.res.some((re) => re.test(p))).map((r) => r.skill);
}

/** The line for one skill, in the plugin's slash form. */
function hintLine(skill, { prefix = '/ravenseat:' } = {}) {
  return `[skill-hint] This reads as a request for ${prefix}${skill}: use that skill (its steps, not a hand-made version).`;
}

/** The skills already named in this session. */
function said(dir, session) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, `${String(session).replace(/[^\w.-]/g, '_')}.json`), 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * The hook's call: { additionalContext } for the first matching skill not named yet in the session, or null.
 * @param {{ input: { prompt?: string, session?: string, cwd?: string, agent?: object }, folder: string, env?: object,
 *   quiet?: boolean, inTrack?: boolean }} o `quiet` and `inTrack` override the reads (tests)
 */
function hookAdvice({ input, folder, env = process.env, quiet, inTrack }) {
  try {
    const prompt = String(input?.prompt ?? '');
    const session = input?.session;
    if (!session || !prompt) return null;
    if (require('./contextGuard.js').isSystemMessage(prompt)) return null;
    const named = NAMED.filter((r) => r.re.test(prompt)).map((r) => r.skill);
    const hits = matches(prompt).filter((s) => !named.includes(s));
    if (!hits.length && !named.length) return null;
    if (inTrack ?? require('./ownerWait.js').inTrackSession(input)) return null;
    const dir = stateDir(env);
    const before = said(dir, session);
    const skill = (quiet ?? require('./guidance.js').readQuiet(folder)) ? undefined : hits.find((s) => !before.includes(s));
    const add = [...named.filter((s) => !before.includes(s)), ...(skill ? [skill] : [])];
    if (!add.length) return null;
    try {
      require('./stateSweep.js').sweepState(dir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${String(session).replace(/[^\w.-]/g, '_')}.json`), JSON.stringify([...before, ...add]));
    } catch {
      return null; // error-ignored: without the state the line could repeat, so say nothing
    }
    return skill ? { additionalContext: hintLine(skill) } : null;
  } catch {
    return null;
  }
}

/**
 * hook-context.mjs's one wiring call: an advice object ({ additionalContext }, or null) with the hint line added to it.
 * Never throws: on any error the advice comes back unchanged.
 */
function addTo(advice, o) {
  try {
    const hint = hookAdvice(o);
    if (!hint) return advice;
    if (!advice) return hint;
    return { ...advice, additionalContext: [advice.additionalContext, hint.additionalContext].filter(Boolean).join('\n') };
  } catch {
    return advice;
  }
}

module.exports = { TABLE, matches, hintLine, hookAdvice, addTo };
