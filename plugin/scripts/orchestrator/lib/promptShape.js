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

/**
 * The command with each single-quoted span replaced by 'q' (U3, audit 12.12 P0-2.2). In bash a single-quoted `$(`,
 * backtick or `<<` is literal text, not substitution or a heredoc, so it must not be denied. Double quotes stay as they
 * are: a backtick or `$(` inside them is still substitution. A backslash outside single quotes escapes the next sign
 * (so `\'` opens no quote). `$'…'` (ANSI-C, where `\'` is a quote) or an unclosed quote returns the line unchanged,
 * which denies as before. The heredoc delimiter keeps its shape: `<<'EOF'` becomes `<<'q'`.
 */
function withoutSingleQuoted(c) {
  let out = '';
  let dq = false;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (ch === '\\' && i + 1 < c.length) {
      out += ch + c[i + 1];
      i++;
      continue;
    }
    if (dq) {
      if (ch === '"') dq = false;
      out += ch;
      continue;
    }
    if (ch === '"') {
      dq = true;
      out += ch;
      continue;
    }
    if (ch === "'") {
      if (c[i - 1] === '$') return c;
      const end = c.indexOf("'", i + 1);
      if (end < 0) return c;
      out += "'q'";
      i = end;
      continue;
    }
    out += ch;
  }
  return dq ? c : out;
}

// Bash only: in PowerShell a backtick is the escape sign and $( a plain subexpression. Single-quoted text is literal in
// bash and is left out (withoutSingleQuoted); the 11.12 sed with backticks also had escaped \n and is caught as a
// multi-line sed edit below.
const SHAPES = [
  {
    kind: 'command substitution',
    test: (c, u) => /\$\(/.test(u) || /`/.test(u),
    fix: 'run the inner command on its own first and put its output into the next command as plain text; for file edits use the Edit tool; for a commit message use `git commit -m "<plain text, no backticks>" -- <paths>` (or Write the message to a file and `git commit -F <file> -- <paths>`)',
  },
  {
    kind: 'heredoc',
    test: (c, u) => /<<-?\s*['"]?[A-Za-z_]/.test(u),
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
  {
    // 14.12: a hand `git worktree remove` asked for approval in auto mode and stopped the queue for 3 h 10 min.
    kind: 'hand worktree removal',
    test: (c, u) => /\bgit\b(\s+-C\s+\S+)?\s+worktree\s+remove\b/.test(u),
    fix: 'do not remove worktrees by hand: the after-merge sweep and `ravenseat tidy` (or `ravenseat tidy --worktree <path> --execute`) remove them safely',
  },
];

/** The first dialog-prone shape in a shell command, or null. */
function shapeOf(command) {
  if (typeof command !== 'string' || !command) return null;
  const unquoted = withoutSingleQuoted(command);
  for (const s of SHAPES) if (s.test(command, unquoted)) return { kind: s.kind, fix: s.fix };
  return null;
}

module.exports = { shapeOf, SHAPES, withoutSingleQuoted };
