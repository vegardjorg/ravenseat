// =============================================================
// usage/index.js: the usage text of the queue commands, one small file per command word (usage/<command>.txt), and the
// longer notes that belong to no single command (exit codes, task fields, the guards) as usage/topics/<topic>.txt.
//
// Why: the usage lived as one comment of about 990 lines at the top of queue.mjs (123 KB), so every track that added a
// flag edited the same big file and every reader loaded all of it (review 2026-12-10, section 2.2). Now a track that adds
// a flag edits one file of a few KB, and `ravenseat help <command>` prints only that file.
//
// The file format is the old comment without its `//` prefix: a usage line starts with
// `node scripts/orchestrator/queue.mjs <command>`, a continuation line is indented by one space or more, and a line
// that starts with neither is a note (printed by `help <command>`, left out of `help all`). A blank line separates
// blocks. usageSource() turns the files back into the comment form lib/cliHelp.js usageBlocks/fullHelp read, so
// `help all` keeps its format.
//
// Used by: ravenseat.mjs (help), queue.mjs (the line for a missing command). Tested in lib/__tests__/cliHelp.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const USAGE_DIR = __dirname;
const TOPICS_DIR = path.join(__dirname, 'topics');
const QUEUE_PATH = 'node scripts/orchestrator/queue.mjs';
/** A command or topic name: letters, digits and "-" (never a path). */
const NAME = /^[A-Za-z][A-Za-z0-9-]*$/;

/** The .txt names in a folder, without the extension, sorted. A missing folder gives []. */
function names(dir) {
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch {
    return []; // error-ignored: no folder = no entries
  }
  return files
    .filter((f) => f.endsWith('.txt'))
    .map((f) => f.slice(0, -'.txt'.length))
    .filter((n) => NAME.test(n))
    .sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase()));
}

/** The text of <dir>/<name>.txt, or null when the name is not a plain name or the file is missing. */
function readText(dir, name) {
  if (!NAME.test(String(name ?? ''))) return null;
  try {
    return fs.readFileSync(path.join(dir, `${name}.txt`), 'utf8');
  } catch {
    return null; // error-ignored: unknown name
  }
}

/** The lines of a file's text, without the trailing empty line. */
function textLines(text) {
  const lines = String(text).split(/\r?\n/);
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

/** One command's text as help lines: two spaces in, the long queue.mjs path replaced by `ravenseat`. Pure. */
function renderCommand(text, ravenseat = 'ravenseat') {
  return textLines(text).map((l) => (l ? `  ${l.replace(QUEUE_PATH, ravenseat)}` : ''));
}

/** Command files as the old comment form (`//   ` before each line, `//` between files), for lib/cliHelp.js. Pure. */
function toSource(texts) {
  const out = [];
  for (const text of texts) {
    if (out.length) out.push('//');
    for (const l of textLines(text)) out.push(l ? `//   ${l}` : '//');
  }
  return out.join('\n');
}

/** The command words that have a usage file. */
function commands(dir = USAGE_DIR) {
  return names(dir);
}

/** The topic names (usage/topics/<topic>.txt). */
function topics(dir = TOPICS_DIR) {
  return names(dir);
}

/** `ravenseat help <command>`: the command's lines, or null when it has no usage file. */
function commandLines(command, ravenseat = 'ravenseat', dir = USAGE_DIR) {
  const text = readText(dir, command);
  return text === null ? null : renderCommand(text, ravenseat);
}

/** `ravenseat help <topic>`: the topic's lines, or null. */
function topicLines(topic, ravenseat = 'ravenseat', dir = TOPICS_DIR) {
  const text = readText(dir, topic);
  return text === null ? null : textLines(text).map((l) => l.split(QUEUE_PATH).join(ravenseat));
}

/** Every command file in the comment form lib/cliHelp.js reads (usageBlocks, fullHelp, commandHelp). */
function usageSource(dir = USAGE_DIR) {
  return toSource(commands(dir).map((c) => readText(dir, c)));
}

/** The answer to queue.mjs without a command: every command word and where the full text is. */
function useText(ravenseat = 'ravenseat', dir = USAGE_DIR) {
  return (
    `Use: ${ravenseat} <command> [args], one of: ${commands(dir).join(', ')}.\n` +
    `${ravenseat} help <command> prints one command in full, ${ravenseat} help all every command.`
  );
}

module.exports = {
  USAGE_DIR,
  TOPICS_DIR,
  renderCommand,
  toSource,
  commands,
  topics,
  commandLines,
  topicLines,
  usageSource,
  useText,
};
