// standup-note: a sample user hook for after.merge (ravenseat.hook.v1, plugin/docs/queue/user-hooks.md).
//
// Appends one line per merged task to a daily Markdown note, ready for the morning standup:
//   <STANDUP_DIR>/2026-12-18.md   - 14:05 A-1: Add login
// STANDUP_DIR is read from the environment; relative to the project root, default .ravenseat/standup/. The note holds
// only the task id and title (one line, at most 200 characters). It never commits the note and always exits 0: a
// failed write is one note in hooks.log. Plain Node, no imports from Ravenseat: edit it freely.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_DIR = '.ravenseat/standup';
const pad = (n) => String(n).padStart(2, '0');

/** The note file for a day: <dir>/<YYYY-MM-DD>.md, local time. */
export function noteFile(root, env, now = new Date()) {
  const dir = String(env?.STANDUP_DIR ?? '').trim() || DEFAULT_DIR;
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return path.resolve(root, dir, `${day}.md`);
}

/** The line for a merged task, or null without an id. Control characters become spaces. */
export function lineFor(task, now = new Date()) {
  const clean = (v, max) =>
    Array.from(String(v ?? ''), (c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c))
      .join('')
      .trim()
      .slice(0, max);
  const id = clean(task?.id, 40);
  if (!id) return null;
  const title = clean(task?.title, 200);
  return `- ${pad(now.getHours())}:${pad(now.getMinutes())} ${id}${title ? `: ${title}` : ''}\n`;
}

/**
 * Appends the line, with a heading when the file is new. Prints one JSON note line; always returns 0.
 * @param {{ input: string, env?: object, now?: Date, out?: (line: string) => void }} o
 */
export function main({ input, env = process.env, now = new Date(), out = (l) => process.stdout.write(`${l}\n`) }) {
  const note = (text) => out(JSON.stringify({ note: text }));
  let e;
  try {
    e = JSON.parse(input);
  } catch {
    note('standup-note: stdin was not one JSON object, nothing written');
    return 0;
  }
  const line = lineFor(e?.task, now);
  if (!line) {
    note('standup-note: no task id in the payload, nothing written');
    return 0;
  }
  const file = noteFile(e.projectRoot || process.cwd(), env, now);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const head = fs.existsSync(file) ? '' : `# Merged ${path.basename(file, '.md')}\n\n`;
    fs.appendFileSync(file, head + line);
    note(`standup-note: added ${e.task.id} to ${path.basename(file)}`);
  } catch (err) {
    note(`standup-note: could not write the note (${err?.code ?? 'error'})`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let input = '';
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => (process.exitCode = main({ input })));
}
