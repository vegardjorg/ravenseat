'use strict';
// =============================================================
// promptShape.js: shell commands whose shape makes Claude Code ask for approval (DIALOG-1, owner 11.12).
//
// Why: an approval dialog stops an unattended session until the owner answers it, on any device. On 09.12 one stopped
// the queue for 4 h 20 min, on 11.12 a sed with backticks stopped the work for 7 min. Claude Code asks when it cannot
// read what a command does: command substitution, a heredoc, a script passed as a string that writes files. The same
// change done with the Edit or Write tool, or as plain separate commands, never asks. So the hook denies these shapes
// at once with the way around; a deny goes back to the agent and opens no dialog.
//
// Pure: shapeOf(command) gives { kind, fix } for the first shape found, or null.
// =============================================================

// Bash only: in PowerShell a backtick is the escape sign and $( a plain subexpression. Quotes are not parsed: a
// backtick inside single quotes raised the dialog on 11.12 too.
const SHAPES = [
  {
    kind: 'command substitution',
    test: (c) => /\$\(/.test(c) || /`/.test(c),
    fix: 'run the inner command on its own first and put its output into the next command as plain text; for file edits use the Edit tool',
  },
  {
    kind: 'heredoc',
    test: (c) => /<<-?\s*['"]?[A-Za-z_]/.test(c),
    fix: 'write the text with the Write tool (a file in the scratchpad), then pass the file path to the command (git commit -F <file>)',
  },
  {
    kind: 'inline script that writes files',
    test: (c) =>
      /\b(node|python3?|perl|ruby)\b[^|;&]*\s-(e|c|-eval|-input-type=module\s+-e)\b/.test(c) &&
      // stdout.write and stderr.write print, they write no file; in-place `-i` counts for perl and ruby only (a `grep -i`
      // elsewhere in the line writes nothing), and needs a space before it, so it sits outside the \b group (audit P0-4, 12.12).
      /\b(writeFile|appendFile|renameSync|unlinkSync|rmSync|mkdirSync|copyFileSync|open\([^)]*['"]w)|(?<!std(?:out|err))\.write\(|\b(perl|ruby)\b[^|;&]*\s-i\b/.test(c),
    fix: 'make the change with the Edit or Write tool; a read-only inline script is fine',
  },
  {
    kind: 'multi-line sed or awk edit',
    test: (c) => /\b(sed|awk)\b[^|;&]*\s-i\b/.test(c) && (/\r?\n/.test(c) || /\\\\n/.test(c)),
    fix: 'use the Edit tool for multi-line or escaped replacements',
  },
];

/** The first dialog-prone shape in a shell command, or null. */
function shapeOf(command) {
  if (typeof command !== 'string' || !command) return null;
  for (const s of SHAPES) if (s.test(command)) return { kind: s.kind, fix: s.fix };
  return null;
}

module.exports = { shapeOf, SHAPES };
