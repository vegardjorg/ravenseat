// =============================================================
// clients/hostInstructions.js: the instructions a non-Claude orchestrator reads (HOST-START-1). The skills are written for
// Claude Code and stay as they are; a build for another client swaps Claude's tool words here and checks the size.
//
//   replaceWords      pure: Claude's words in a text become the client's own (HOST_WORDS, plus pairs the caller passes)
//   claudeOnlyLines   pure: where a built set of files still names a Claude-only word, as "file:line: word"
//   needsHostNote, HOST_NOTE   the paragraph a ported skill gets when it names a swapped tool, an owner's yes or the board
//   checkSize         throws with the file and its size when a rule text is not under its client's limit
//   codexInstructions the Codex text (codex/ORCHESTRATOR.md), size checked. Codex has no package build: the installer
//                     (CDX-HOST-1) is to call this and passes the size of the AGENTS.md files the user already has
// Used by antigravity/packageBuild.js. Tested in tests/orchestrator/lib/__tests__/hostInstructions.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Words only Claude Code knows: a tool name or a tool parameter. No instruction for another client may name one. */
const CLAUDE_ONLY = Object.freeze(['SendMessage', 'subagent_type', 'run_in_background', 'AskUserQuestion']);

/**
 * The tool parameters per client, in order (the longest form first). Tool names come from the client's own map
 * (antigravity/packageBuild.js TOOL_MAP). The Antigravity agents have no plugin prefix (antigravity/index.js roleOf).
 */
const HOST_WORDS = Object.freeze({
  antigravity: Object.freeze([
    ['subagent_type: ravenseat:', 'TypeName: '],
    ['subagent_type', 'TypeName'],
    ['run_in_background: true', 'WaitMsBeforeAsync: 500'],
    ['run_in_background', 'WaitMsBeforeAsync'],
  ]),
});

/** What a ported skill says first when it was written around Claude's tools, the owner's chat line or the board. */
const HOST_NOTE = Object.freeze({
  antigravity:
    '> **In Antigravity:** this text was written for Claude Code, and `rules/AGENTS.md` wins where the two differ. ' +
    'Bash is `run_command`, and `WaitMsBeforeAsync` belongs to `run_command` only. ' +
    'The owner\'s own yes in this chat opens the one step it answers, and their "push" one plain `git push`; without such a yes, never add `--by owner`. ' +
    'When it is not recognised, give the owner the command to run in their own terminal; a registered ' +
    'question can also be answered on the board. The owner starts the board, never you. ' +
    'A Ravenseat docs file it points to may still use Claude\'s tool names.',
});

/**
 * An owner approval, a yes in the chat or the board: what a ported skill may not do as written. The word "yes" alone is
 * enough, on purpose: a note too many costs a few lines, a missing one lets a chat yes approve something.
 * skill-add-details: the add-to-queue skill sends the agent to that page, which says --by owner.
 */
const OWNER_STEP = /--by owner|\bskill-add-details\b|--owner-said|\bravenseat (?:board|approve|helpers approve)\b|\byes(?:es)?\b|\bowner's word\b|\bsays? "push"/i;

/** The word with no letter, digit or underscore next to it (a word that ends in a colon needs nothing after it). */
const wordRe = (word) => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${/\w$/.test(word) ? '\\b' : ''}`, 'g');

/**
 * The text with each word swapped, and the words that were there.
 * @param {string} text
 * @param {[string, string][]} words from and to, in the order they are tried
 * @returns {{ text: string, replaced: { from: string, to: string }[] }}
 */
function replaceWords(text, words) {
  const replaced = [];
  let out = text;
  for (const [from, to] of words) {
    const next = out.replace(wordRe(from), () => to);
    if (next !== out) replaced.push({ from, to });
    out = next;
  }
  return { text: out, replaced };
}

/**
 * Every place a file still names a Claude-only word.
 * @param {Record<string, string>} files relative path to text
 * @returns {string[]} "file:line: word"
 */
function claudeOnlyLines(files) {
  const found = [];
  for (const [file, text] of Object.entries(files)) {
    text.split(/\r?\n/).forEach((line, i) => {
      for (const word of CLAUDE_ONLY) if (wordRe(word).test(line)) found.push(`${file}:${i + 1}: ${word}`);
    });
  }
  return found;
}

/** Does a ported skill text need HOST_NOTE: a word was swapped, or OWNER_STEP matches. */
const needsHostNote = (text, replaced) => replaced.length > 0 || OWNER_STEP.test(text);

/**
 * The text back when it is under maxBytes, else it throws: the client would cut the end off without a word.
 * @param {{ file: string, text: string, maxBytes: number, client: string, otherBytes?: number }} o otherBytes: what
 *   counts against the same limit already
 */
function checkSize({ file, text, maxBytes, client, otherBytes = 0 }) {
  const bytes = Buffer.byteLength(text);
  if (!(bytes + otherBytes < maxBytes)) {
    const other = otherBytes ? ` with ${otherBytes} bytes in other files` : '';
    throw new Error(`${file} is ${bytes} bytes${other}: it must stay under ${client}'s limit of ${maxBytes} bytes`);
  }
  return text;
}

/** Codex reads at most this much of all AGENTS.md files together (its docs, read 2026-12-24). */
const CODEX_MAX_BYTES = 32 * 1024;
const CODEX_SOURCE = path.join(__dirname, 'codex', 'ORCHESTRATOR.md');

/**
 * The instruction text for a Codex orchestrator, checked against Codex's limit.
 * @param {{ source?: string, otherBytes?: number }} [o] otherBytes: the size of the AGENTS.md files Codex reads as well
 */
function codexInstructions({ source = CODEX_SOURCE, otherBytes = 0 } = {}) {
  return checkSize({ file: source, text: fs.readFileSync(source, 'utf8'), maxBytes: CODEX_MAX_BYTES, client: 'Codex', otherBytes });
}

module.exports = {
  CLAUDE_ONLY, HOST_WORDS, HOST_NOTE, CODEX_MAX_BYTES, replaceWords, claudeOnlyLines, needsHostNote, checkSize, codexInstructions,
};
