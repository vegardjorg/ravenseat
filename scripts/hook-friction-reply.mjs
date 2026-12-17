#!/usr/bin/env node
// =============================================================
// scripts/hook-friction-reply.mjs: Stop hook, an orchestrator reply may not call an FR row "known" unless it has a task
// or a fix (FR-TASK-REPLY-1).
//
// Usage (local .claude/settings.json, Stop hooks): node scripts/hook-friction-reply.mjs [--root <repo>]
//
// Reads the Stop hook JSON on stdin, takes the last assistant message from the transcript and looks for FR-n ids and
// "known problem / bug / false alarm / issue / flake" wording. Each named FR row must have the status `fixed <sha>` or
// `task <id>` in plans/friction-log.md, or a queue task (scripts/.queue/queue.json or queue-archive.json, title or
// mission) must name it. Otherwise the stop is blocked once with
//   {"decision":"block","reason":"FR-n has no task or fix: add a queue task or fix it, then answer"}.
// "Known" wording without any FR id blocks too: the reply calls something known that has no row to back it.
// A second stop in the same turn (stop_hook_active) passes, so it never loops. A missing log or transcript passes.
// The row parser and id match are shared with scripts/friction-open.mjs.
//
// Read only, never throws, always exit 0.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { namesId, parseFrictionRows, taskTexts } from './friction-open.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FR_ID = /(?<![\w-])FR-(\d+[a-z]?)(?![0-9a-z])/gi;
const KNOWN = /\bknown\s+(?:\w+[\s-]+){0,2}?(?:false[\s-]+alarms?|problems?|bugs?|issues?|flakes?|flaky(?:\s+tests?)?)\b/i;

/**
 * The text of the last assistant message in a JSONL transcript: the text blocks of the assistant entries after the
 * last user entry (a tool result counts as a user entry, so only the reply after the last tool call is read).
 * @param {string} jsonl
 * @returns {string}
 */
export function lastAssistantText(jsonl) {
  const lines = String(jsonl ?? '').split(/\r?\n/);
  const parts = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const role = entry?.type ?? entry?.message?.role;
    if (role === 'user') break;
    if (role !== 'assistant') continue;
    const content = entry?.message?.content;
    if (typeof content === 'string') parts.unshift(content);
    else if (Array.isArray(content)) {
      const texts = content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text);
      if (texts.length) parts.unshift(texts.join('\n'));
    }
  }
  return parts.join('\n');
}

/** The FR ids the text names, upper case, each once, in order. */
export function namedIds(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(FR_ID)) {
    const id = `FR-${m[1]}`.toUpperCase();
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** True when the text calls something a known problem, bug, issue, flake or false alarm. */
export function callsKnown(text) {
  return KNOWN.test(String(text ?? ''));
}

/**
 * True when the status is `fixed <sha>` or `task <id>` (bold marks around it allowed). `known limit` does not count:
 * the mission asks for a task or a fix.
 * @param {string} status
 */
export function hasTaskOrFix(status) {
  const s = String(status ?? '').trim().replace(/^\*+|\*+$/g, '');
  return /^fixed\b.*?\b[0-9a-f]{7,40}\b/i.test(s) || /^task\s+[A-Za-z][\w.-]*/i.test(s);
}

/**
 * The block reason for the reply, or '' when it may stop.
 * @param {string} reply
 * @param {string} logText
 * @param {string[]} texts the queue task texts (title and mission)
 */
export function blockReason(reply, logText, texts) {
  const ids = namedIds(reply);
  const known = callsKnown(reply);
  if (!ids.length) {
    return known
      ? "the reply calls something a known problem but names no FR row: add an FR row with a queue task or a fix, or drop 'known', then answer"
      : '';
  }
  const rows = parseFrictionRows(logText);
  const missing = ids.filter((id) => {
    if (texts.some((t) => namesId(id, t))) return false;
    return !rows.some((r) => r.id === id && hasTaskOrFix(r.status));
  });
  if (!missing.length) return '';
  return `${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no task or fix: add a queue task or fix it, then answer`;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The Stop hook answer for the hook's stdin text, or '' to let the stop pass. Never throws.
 * @param {string} stdin
 * @param {string} [root]
 */
export function hookOutput(stdin, root = REPO) {
  try {
    const input = JSON.parse(stdin);
    if (input?.stop_hook_active === true) return '';
    const transcript = typeof input?.transcript_path === 'string' ? input.transcript_path : '';
    if (!transcript) return '';
    const jsonl = readText(transcript);
    if (jsonl === null) return '';
    const logText = readText(path.join(root, 'plans', 'friction-log.md'));
    if (logText === null) return '';
    const reply = lastAssistantText(jsonl);
    if (!reply) return '';
    const dir = path.join(root, 'scripts', '.queue');
    const texts = [...taskTexts(readJson(path.join(dir, 'queue.json'))), ...taskTexts(readJson(path.join(dir, 'queue-archive.json')))];
    const reason = blockReason(reply, logText, texts);
    return reason ? JSON.stringify({ decision: 'block', reason }) : '';
  } catch {
    return '';
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = process.argv.slice(2);
    const at = args.indexOf('--root');
    const root = at >= 0 && args[at + 1] ? path.resolve(args[at + 1]) : REPO;
    let stdin = '';
    try {
      stdin = fs.readFileSync(0, 'utf8');
    } catch {
      stdin = '';
    }
    const out = hookOutput(stdin, root);
    if (out) process.stdout.write(`${out}\n`);
  } catch {
    // Never a failed hook.
  }
  process.exitCode = 0;
}
