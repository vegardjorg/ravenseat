// =============================================================
// clients/codex/patchPaths.js: every file an apply_patch text touches, for the write rule (CX-INT-1, from
// plans/codex-adapter-prototype/patch-paths.js, read line by line).
//
// Why: a Codex patch can add, change, delete and rename several files in one tool call. A write rule that sees only
// the first file lets the rest through, so every target goes to the rule, the old and the new name of a rename too.
// The parser does not validate hunks and does not follow links; a path outside the worktree is kept as it is (resolved
// against cwd), so the rule sees it and can refuse it. Anything it does not recognise throws: an unknown patch never
// passes as "no files".
//
// INERT: nothing calls this outside ./hooks.js and the tests; no hook is registered (plans/codex-orchestrator-build-
// plan-2026-12-07.md B6). Pure, no I/O. Tested in lib/__tests__/clientCodexHooks.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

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
    const header = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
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
      if (!file.trim() || /[\0\r\n]/.test(file)) throw new Error('Invalid patch path');
      paths.add(path.resolve(cwd, file));
      continue;
    }
    if (!operation || operation === 'Delete File') throw new Error('Unexpected patch content');
    if (line.startsWith('***') && line !== '*** End of File') throw new Error('Unknown patch directive');
    if (line !== '*** End of File' && !/^(?:[ +\-]|@@)/.test(line)) throw new Error('Unsupported patch content');
    hasBody = true;
  }
  if (!paths.size) throw new Error('Patch has no targets');
  return [...paths];
}

module.exports = { targets };
