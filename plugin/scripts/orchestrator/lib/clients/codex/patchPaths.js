// =============================================================
// clients/codex/patchPaths.js: every file an apply_patch text touches, for the write rule (CX-INT-1, from
// plans/codex-adapter-prototype/patch-paths.js, read line by line).
//
// Why: a Codex patch can add, change, delete and rename several files in one tool call. A write rule that sees only
// the first file lets the rest through, so every target goes to the rule, the old and the new name of a rename too.
// The parser does not validate hunks and does not follow links; a path outside the worktree is kept as it is (resolved
// against cwd), so the rule sees it and can refuse it. Anything it does not recognise throws: an unknown patch never
// passes as "no files".
// Fix round 1 (M2): a line is trimmed before it is matched as a header, as Codex does, so a header hidden behind leading
// spaces inside a body is still a target; an Add File body takes only '+' lines; a path with leading or trailing
// whitespace is refused (the file Codex writes may differ from the one the rule checks).
// Fix round 2 (M1, L1): the trim is Unicode White_Space, as Rust's str::trim in Codex (JS trim() keeps U+0085, so
// `CLAUDE.md\u0085` reached the rule as another file than the one Codex writes). A path is refused when it has white
// space or U+FEFF at an edge, a control character anywhere, or a part that Win32 would rename on write: a trailing dot
// or space (CLAUDE.md. is written as CLAUDE.md) or a colon after a drive letter (CLAUDE.md::$DATA is CLAUDE.md).
//
// INERT: nothing calls this outside ./hooks.js and the tests; no hook is registered (plans/codex-orchestrator-build-
// plan-2026-12-07.md B6). Pure, no I/O. Tested in lib/__tests__/clientCodexHooks.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

// Rust's char::is_whitespace is the Unicode White_Space property; JS trim() differs (it keeps U+0085, drops U+FEFF).
const OUTER_SPACE = /^\p{White_Space}+|\p{White_Space}+$/gu;
const BOM = String.fromCharCode(0xfeff);
const EDGE = new RegExp(`^[\\p{White_Space}${BOM}]|[\\p{White_Space}${BOM}]$`, 'u');
const CONTROL = /\p{Cc}/u;

/** Unicode-trims a line the way Codex does before it matches a header. */
function codexTrim(line) {
  return line.replace(OUTER_SPACE, '');
}

/**
 * True when Codex could write another file than the one the rule sees for this path.
 * @param {string} file the path as the header names it
 */
function unsafePath(file) {
  if (!file || EDGE.test(file) || CONTROL.test(file)) return true;
  // Two leading separators name a UNC or device path; a drive letter without a separator (C:a.md) is drive-relative
  // and resolves against the process's own cwd on that drive, not the turn cwd the rule uses.
  if (/^[\\/]{2}/.test(file) || /^[A-Za-z]:(?![\\/])/.test(file)) return true;
  const parts = file.split(/[\\/]/);
  return parts.some((part, index) => {
    if (part === '.' || part === '..') return false;
    // Win32 drops a trailing dot or space of a part; a colon names a stream, except in a leading drive letter.
    if (/[.\p{White_Space}]$/u.test(part)) return true;
    const rest = index === 0 && /^[A-Za-z]:/.test(part) ? part.slice(2) : part;
    return rest.includes(':');
  });
}

/**
 * The absolute target paths of a patch, in the order they appear, each once.
 * @param {string} command the patch text (`*** Begin Patch` ... `*** End Patch`)
 * @param {string} cwd the absolute working directory the relative paths are resolved against
 * @returns {string[]}
 */
function targets(command, cwd) {
  if (typeof command !== 'string' || typeof cwd !== 'string' || !path.isAbsolute(cwd))
    throw new Error('Patch text and absolute cwd required');
  const lines = command.replace(/\r\n/g, '\n').trimEnd().split('\n');
  if (lines[0] !== '*** Begin Patch' || lines.at(-1) !== '*** End Patch') throw new Error('Unsupported patch envelope');
  const paths = new Set();
  let operation = null;
  let hasBody = false;
  for (const line of lines.slice(1, -1)) {
    const bare = codexTrim(line);
    const header = /^\*\*\* (Add File|Update File|Delete File|Move to): (.*)$/.exec(bare);
    if (header) {
      const [, kind, file] = header;
      if (kind === 'Move to') {
        // A rename names its new place right after `Update File`, before any hunk.
        if (operation !== 'Update File' || hasBody) throw new Error('Unexpected patch move');
        operation = 'Moved File';
      } else {
        operation = kind;
        hasBody = false;
      }
      // The header is matched on the trimmed line, so the path's own spacing is checked on the raw line too.
      const raw = line.slice(line.indexOf(': ') + 2);
      if (raw !== file || unsafePath(file)) throw new Error('Invalid patch path');
      paths.add(path.resolve(cwd, file));
      continue;
    }
    if (!operation || operation === 'Delete File') throw new Error('Unexpected patch content');
    if (bare.startsWith('***') && bare !== '*** End of File') throw new Error('Unknown patch directive');
    if (operation === 'Add File' && !line.startsWith('+')) throw new Error('An Add File body takes only + lines');
    if (bare !== '*** End of File' && !/^(?:[ +-]|@@)/.test(line)) throw new Error('Unsupported patch content');
    hasBody = true;
  }
  if (!paths.size) throw new Error('Patch has no targets');
  return [...paths];
}

module.exports = { targets };
