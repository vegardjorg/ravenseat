// =============================================================
// skillGuard.js: keeps a large outside skill out of the orchestrator chat (SKILL-MAIN-1).
//
// Why: a loaded skill cannot be dropped again in the same session, and Claude Code puts it back after every compaction.
// One price lookup in claude-api cost 24k to 28k tokens at each compaction from then on (docs/costs.md). The notice in
// contextGuard.js foreignSkillNotice comes after the load, which is too late, so hook-skill-guard.mjs asks here first.
//
// Refused only when all of these hold: the tool is Skill, the session is the bound orchestrator (orchestrator.json
// session_id), the call is not from a subagent, the skill is known to be large, and the owner's newest message does not
// name it as a slash command. Everything else passes, and so does anything that cannot be read: this saves tokens, it
// guards nothing. A slash command the owner types makes no Skill call at all, so the hook never sees it.
//
// The payload (from a real transcript, Claude Code 2.1.3xx): tool_name "Skill", tool_input { skill: "claude-api",
// args?: "..." }; a plugin's skill is "<plugin>:<name>".
// Tested in tests/orchestrator/lib/__tests__/skillGuard.test.ts.
// =============================================================
'use strict';

/** Outside skills measured as large, whatever plugin they come from. claude-api: about 137,000 characters (24.12.2026). */
const LARGE_SKILLS = Object.freeze(['claude-api']);

/** A skill name as compared: no leading slash, lower case. '' for anything but text. */
const plain = (name) => (typeof name === 'string' ? name.trim().replace(/^\//, '').toLowerCase() : '');

/** A JSON file as an object, or null when it is missing or broken. */
function readObject(file, fsImpl) {
  try {
    const j = require('./stateFile.js').parseJson(fsImpl.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null; // error-ignored: nothing known, so the call passes
  }
}

/** The skills the notice after a compaction has measured as large and outside, in any of the sessions it keeps. */
function seenLarge(folder, fsImpl) {
  const all = readObject(require('node:path').join(folder, require('./contextGuard.js').SKILL_NOTICE_FILE), fsImpl) ?? {};
  return Object.values(all).flatMap((s) => (Array.isArray(s?.said) ? s.said : [])).map(plain);
}

/** A skill name without its plugin: "other:claude-api" is claude-api. */
const base = (name) => name.slice(name.lastIndexOf(':') + 1);

/**
 * How much of the transcript's end is read for the owner's newest message. One claude-api load writes about 300 KB, so
 * the 256 KB the other hooks read can miss a message from the same turn. Read only when the call would be refused.
 */
const TAIL_BYTES = 4 * 1024 * 1024;

/** The end of the transcript as text, null when it is missing or cannot be read. */
function readTail(file) {
  const fs = require('node:fs');
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const got = fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString('utf8', 0, got);
  } catch {
    return null; // error-ignored: the owner may have asked for the skill, so the call passes
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** The owner's text in one parsed row, or null when the row is not the owner's (the conditions of ownerPending.js). */
function ownerText(row, E) {
  if (!row || row.isSidechain) return null;
  if (row.type === 'user') return row.origin?.kind === 'human' && !row.isCompactSummary ? E.entry(row).text : null;
  const a = row.type === 'attachment' ? row.attachment : null;
  if (a?.type !== 'queued_command' || (a.origin?.kind !== 'human' && a.humanTurn !== true)) return null;
  const text = E.entry({ type: 'user', message: { content: a.prompt } }).text;
  return E.isSystemMessage(text) || E.isLoopPrompt(text) ? null : text;
}

/** Pure: does the owner's newest message in this transcript text name the skill as a slash command? */
function ownerNamed(text, name) {
  const E = require('./clients/claude/entries.js');
  const lines = String(text ?? '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"human')) continue; // "human" or "humanTurn"
    const said = ownerText(E.parse(lines[i]), E);
    if (said === null) continue;
    const words = said.toLowerCase().split(/[^\w:./-]+/).map((w) => w.replace(/[.:]+$/, ''));
    return words.some((w) => w.startsWith('/') && base(w.slice(1)) === base(name));
  }
  return false;
}

/**
 * The reason to refuse one hook payload in the core's names (clients/claude/hookInput.js read), or null to let it pass.
 * @param {object|null} p
 * @param {{ folder: string, fsImpl?: object, tail?: (file: string) => string|null }} o folder = the queue's data folder
 * @returns {string|null}
 */
function skillRefusal(p, { folder, fsImpl = require('node:fs'), tail = readTail }) {
  if (p?.tool?.name !== 'Skill' || p.agent?.id || p.agent?.type) return null;
  const name = plain(p.tool.input?.skill);
  if (!name || require('./productNames.js').PLUGIN_NAMES.some((n) => name.startsWith(`${n}:`))) return null;
  const cursor = readObject(require('node:path').join(folder, 'orchestrator.json'), fsImpl);
  if (!require('./contextGuard.js').afterCompactBound({ cursor, sessionId: p.session })) return null;
  if (!LARGE_SKILLS.includes(base(name)) && !seenLarge(folder, fsImpl).includes(name)) return null;
  const text = tail(p.transcript);
  if (text === null || ownerNamed(text, name)) return null;
  return (
    `LARGE SKILL: ${name.replace(/[^\w:.@/-]/g, '').slice(0, 60)} is not loaded in the orchestrator chat, because it would stay in the context ` +
    'and come back after every compaction. Start a helper agent with the question instead: it loads the skill and returns only the answer.'
  );
}

/**
 * The hook's whole answer for the text on stdin: the deny as JSON, or '' to let the call pass. Never throws.
 * @param {string} raw
 * @param {{ folder: () => string, fsImpl?: object, tail?: (file: string) => string }} o folder is asked for a Skill call only
 */
function answer(raw, { folder, ...rest }) {
  try {
    const H = require('./clients/claude/hookInput.js');
    const p = H.read(JSON.parse(String(raw).trim())); // trim also drops a byte order mark
    if (p?.tool?.name !== 'Skill') return '';
    const reason = skillRefusal(p, { folder: folder(), ...rest });
    return reason ? JSON.stringify(H.deny('PreToolUse', reason)) : '';
  } catch {
    return ''; // error-ignored: a payload or a queue that cannot be read lets the call pass
  }
}

module.exports = { LARGE_SKILLS, ownerNamed, skillRefusal, answer };
