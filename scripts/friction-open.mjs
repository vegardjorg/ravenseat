#!/usr/bin/env node
// =============================================================
// scripts/friction-open.mjs: friction rows that sit open with no task or fix (FR-TASK-PULSE-1).
//
// Usage: node scripts/friction-open.mjs [--root <repo>] [--hook]
//
// Reads plans/friction-log.md (this repo's local, gitignored log; a missing file is a silent exit 0) and prints one line
//   FRICTION NO TASK: FR-n (age) <first 80 chars of what happened>
// per row that is older than 24 h, whose status does not close it (isClosedStatus), and whose FR id is
// named in no queue task title or mission (scripts/.queue/queue.json and queue-archive.json, read only).
// Both row shapes count: table rows `| FR-n | date | what | ... | status |` and list rows `- FR-n | date | what | ... |`;
// the status is the last cell. The age runs from the newest date in the date cell (DD.MM, DD.MM.YYYY, an optional HH:MM).
//
// --hook: PostToolUse mode for .claude/settings.json. Reads the hook JSON on stdin and, only when the Bash command ran
// `ravenseat pulse-check`, prints the lines as additionalContext JSON. Any other command prints nothing. The list is
// shown only when it changed since the last time (OUTPUT-REPEAT-1): which rows it has and their text, not their age. The
// last list is kept in plans/.friction-shown.json (gitignored with the log); missing or unreadable: the list is shown.
//
// Otherwise read only, never throws, always exit 0: a broken log or queue file means fewer lines, never a failed hook.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY_MS = 24 * 60 * 60 * 1000;
const ROW = /^\s*(?:\|\s*|-\s+)(FR-\d+[a-z]?)\s*\|(.*)$/i;

/** Split the rest of a row (after the id cell) into trimmed cells at unescaped pipes, dropping the empty cell after a trailing pipe. */
function cells(rest) {
  const parts = rest.split(/(?<!\\)\|/).map((c) => c.trim());
  while (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

/**
 * The friction rows in the log text.
 * @param {string} text
 * @returns {{ id: string, date: string, what: string, status: string }[]}
 */
export function parseFrictionRows(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = ROW.exec(line);
    if (!m) continue;
    const c = cells(m[2]);
    if (c.length < 2) continue;
    // Some rows put a short area word (`gates`, `pulse-check`) before the text: then the text is the next cell.
    const what = c.length >= 4 && c[1].length < 30 && c[2].length > c[1].length ? c[2] : c[1];
    rows.push({ id: m[1].toUpperCase(), date: c[0], what, status: c.length > 2 ? c[c.length - 1] : '' });
  }
  return rows;
}

/**
 * The newest moment a date cell names, in ms, or null when it names none. A date without a time counts from the end
 * of that day (no row is called old early). A date without a year takes now's year, or the year before when that
 * would put it more than a day in the future.
 * @param {string} cell
 * @param {Date} now
 * @returns {number | null}
 */
export function rowTime(cell, now) {
  const re = /(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?(?:\s+(\d{1,2}):(\d{2}))?/g;
  let best = null;
  let m;
  while ((m = re.exec(String(cell ?? '')))) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    if (day < 1 || day > 31 || month < 1 || month > 12) continue;
    const hasTime = m[4] !== undefined;
    const at = (year) =>
      hasTime
        ? new Date(year, month - 1, day, Number(m[4]), Number(m[5])).getTime()
        : new Date(year, month - 1, day, 23, 59, 59).getTime();
    let t;
    if (m[3]) t = at(Number(m[3]));
    else {
      t = at(now.getFullYear());
      if (t - now.getTime() > DAY_MS) t = at(now.getFullYear() - 1);
    }
    if (best === null || t > best) best = t;
  }
  return best;
}

/**
 * True when the status closes the row: `fixed <sha>` (a sha somewhere after "fixed"), `known limit`, `closed`, or
 * `task <id>` / `tasks <id>, <id>`.
 * @param {string} status
 */
export function isClosedStatus(status) {
  const s = String(status ?? '').trim().replace(/^\*+|\*+$/g, '');
  return /^fixed\b.*?\b[0-9a-f]{7,40}\b/i.test(s) || /^(?:known limit|closed)\b/i.test(s) || /^tasks?\s+[A-Za-z][\w.-]*/i.test(s);
}

/**
 * True when the FR id is named (as a whole id, so FR-12 is not FR-128) in the text.
 * @param {string} id
 * @param {string} text
 */
export function namesId(id, text) {
  const n = String(id).replace(/^FR-/i, '');
  return new RegExp(`(?<![\\w-])FR-${n}(?![0-9a-z])`, 'i').test(String(text ?? ''));
}

/** The title and mission text of every task in a queue or archive object ({ tasks: [...] }). */
export function taskTexts(store) {
  const tasks = Array.isArray(store?.tasks) ? store.tasks : [];
  return tasks.map((t) => `${typeof t?.title === 'string' ? t.title : ''}\n${typeof t?.mission === 'string' ? t.mission : ''}`);
}

/** "3d" from 48 h on, else "30h". */
export function formatAge(ms) {
  const h = Math.floor(ms / (60 * 60 * 1000));
  return h >= 48 ? `${Math.floor(h / 24)}d` : `${h}h`;
}

/**
 * The output lines for the log text and the task texts.
 * @param {string} logText
 * @param {string[]} texts
 * @param {Date} [now]
 * @returns {string[]}
 */
export function openFrictionLines(logText, texts, now = new Date()) {
  const out = [];
  for (const row of parseFrictionRows(logText)) {
    if (isClosedStatus(row.status)) continue;
    const t = rowTime(row.date, now);
    if (t === null) continue;
    const age = now.getTime() - t;
    if (age <= DAY_MS) continue;
    if (texts.some((x) => namesId(row.id, x))) continue;
    const what = row.what.replace(/\s+/g, ' ').trim().slice(0, 80);
    out.push(`FRICTION NO TASK: ${row.id} (${formatAge(age)}) ${what}`);
  }
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Read the log and the queue under the repo root and return the lines. Never throws.
 * @param {string} [root]
 * @param {Date} [now]
 */
export function collect(root = REPO, now = new Date()) {
  try {
    const log = path.join(root, 'plans', 'friction-log.md');
    if (!fs.existsSync(log)) return [];
    const text = fs.readFileSync(log, 'utf8');
    const dir = path.join(root, 'scripts', '.queue');
    const texts = [...taskTexts(readJson(path.join(dir, 'queue.json'))), ...taskTexts(readJson(path.join(dir, 'queue-archive.json')))];
    return openFrictionLines(text, texts, now);
  } catch {
    return [];
  }
}

/**
 * The list the hook showed last, in <root>/plans/.friction-shown.json. `changed(lines)` is true when the rows or their
 * text differ from it (the age in the brackets is left out, it moves every hour) and keeps the new list; a file that
 * cannot be read counts as changed, one that cannot be written only means the list is shown again.
 * @param {string} root
 * @returns {{ changed: (lines: string[]) => boolean }}
 */
export function shownMemory(root) {
  const file = path.join(root, 'plans', '.friction-shown.json');
  return {
    changed(lines) {
      const now = lines.map((l) => l.replace(/^(FRICTION NO TASK: \S+) \([^)]*\)/, '$1'));
      const last = readJson(file);
      if (Array.isArray(last?.lines) && JSON.stringify(last.lines) === JSON.stringify(now)) return false;
      try {
        if (fs.existsSync(path.dirname(file))) fs.writeFileSync(file, `${JSON.stringify({ lines: now })}\n`);
      } catch {
        // error-ignored: the list is shown again next time
      }
      return true;
    },
  };
}

/**
 * The PostToolUse hook answer for the hook's stdin text, or '' when there is nothing to add.
 * @param {string} stdin
 * @param {() => string[]} lines
 * @param {{ changed: (lines: string[]) => boolean }} [memory] none: the list is always shown
 */
export function hookOutput(stdin, lines, memory) {
  let cmd = '';
  try {
    cmd = String(JSON.parse(stdin)?.tool_input?.command ?? '');
  } catch {
    return '';
  }
  if (!/\bpulse-check\b/.test(cmd)) return '';
  const found = lines();
  // Asked for an empty list too, so a row that comes back later counts as a change.
  const changed = memory ? memory.changed(found) : true;
  if (!found.length || !changed) return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext: `Friction rows older than a day with no task or fix (plans/friction-log.md):\n${found.join('\n')}`,
    },
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = process.argv.slice(2);
    const at = args.indexOf('--root');
    const root = at >= 0 && args[at + 1] ? path.resolve(args[at + 1]) : REPO;
    if (args.includes('--hook')) {
      let stdin = '';
      try {
        stdin = fs.readFileSync(0, 'utf8');
      } catch {
        stdin = '';
      }
      const out = hookOutput(stdin, () => collect(root), shownMemory(root));
      if (out) process.stdout.write(`${out}\n`);
    } else {
      for (const line of collect(root)) console.log(line);
    }
  } catch {
    // Read only and never a failed hook.
  }
  process.exitCode = 0;
}
