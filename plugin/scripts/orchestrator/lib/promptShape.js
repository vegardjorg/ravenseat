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
      // AUD-B3-6 (B20): an escaped $ ` < > | & ; is a literal sign, never substitution or a redirect (`\$(foo)`, `\>`).
      out += ch + (/[$`<>|&;]/.test(c[i + 1]) ? 'q' : c[i + 1]);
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

/** The command with each double-quoted span (after withoutSingleQuoted) replaced by "q": text, not a redirect. */
function withoutQuoted(u) {
  return u.replace(/"(?:[^"\\]|\\.)*"/g, '"q"');
}

/** Redirect targets that write no file: the null devices, the terminal and the standard streams. */
const NO_FILE = /^(\/dev\/(null|stdout|stderr|tty)|\$null|nul)$/i;

/**
 * AUD-B3-6 (B20): a redirect target that opens no dialog: a null device or stream, or a file in the session's
 * scratchpad (a path with a `scratchpad` folder in it and no `..`), which Claude Code writes without asking.
 */
const noDialogTarget = (t) => NO_FILE.test(t) || (/(?:^|[\\/])scratchpad[\\/]/i.test(t) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(t));

// DIALOG-SHAPE-2: the place a command starts (line start, after ; & | ( or a newline), so a word inside an argument is
// not read as the command.
const AT_START = String.raw`(?:^|[;&|(\n])\s*(?:sudo\s+)?`;
const KILL = new RegExp(String.raw`${AT_START}(?:taskkill(?:\.exe)?\b|stop-process\b|spps\b|kill(?:\s+-\S+)*(?:\s+[A-Za-z]+)?\s+(?:%?\d|\$\w))`, 'i');

/**
 * DIALOG-SHAPE-2: true when the line writes a file through a redirect (`>`, `>>`, `2>`, `&>`, PowerShell `*>`) or `tee`,
 * to a target other than a null device or a stream. `2>&1` (a stream copy), `=>`, `->` and anything inside quotes are no
 * file write. `u`: the command without its single-quoted spans (withoutSingleQuoted).
 */
function writesByRedirect(u) {
  const t = withoutQuoted(u);
  const re = /(^|[^<>=-])[0-9*&]?>>?(?!&)[ \t]*([^\s;&|<>()]*)/g;
  let m;
  while ((m = re.exec(t))) {
    const target = m[2];
    if (target && !noDialogTarget(target)) return true;
  }
  const tee = /(?:^|[|;&\n])\s*tee\b((?:\s+-\S+)*)((?:\s+[^\s;&|<>]+)*)/g;
  while ((m = tee.exec(t))) {
    const files = m[2].trim().split(/\s+/).filter(Boolean);
    if (files.some((f) => !noDialogTarget(f))) return true;
  }
  return false;
}

// Hoisted module-scope patterns for HOOK-SAFE-TRIM-1 temp task-output shell reads.
const TEMP_OUTPUT_PATH = /(?:[\\/]|^)claude(?:-\d+)?[\\/][^"'`\s]*[\\/]tasks[\\/][^"'`\s]+\.output\b/i;
const TEMP_READER = new RegExp(
  `${AT_START}(?:grep|egrep|fgrep|rg|findstr|select-string|sls|tail|head|cat|tac|nl|type|gc|get-content|less|more|sed|awk|wc)\\b`,
  'i',
);

// Bash only unless `shells` says so: in PowerShell a backtick is the escape sign and $( a plain subexpression.
// Single-quoted text is literal in bash and is left out (withoutSingleQuoted); the 11.12 sed with backticks also had
// escaped \n and is caught as a multi-line sed edit below. `mainOnly`: only in the main session (a track stops its own
// pid by the mission's rule).
const SHAPES = [
  {
    kind: 'command substitution',
    test: (c, u) => /\$\(/.test(u) || /`/.test(u),
    fix: "run the inner command on its own first and put its output into the next command as plain text; for file edits use the Edit tool; for a commit message with backticks use single quotes `git commit -m 'fix `foo`' -- <paths>` or plain double quotes `git commit -m \"<plain text, no backticks>\" -- <paths>` (or Write the message to a file and `git commit -F <file> -- <paths>`)",
  },
  {
    kind: 'heredoc',
    // AUD-B3-6 (B20): `<<` inside double quotes is text (`node -e "1 << n"`); a quoted delimiter (<<"EOF") still counts.
    test: (c, u, uq = withoutQuoted(u)) => /<<-?\s*['"]?[A-Za-z_]/.test(uq),
    fix: 'write the text with the Write tool (a file in the scratchpad), then pass the file path to the command (git commit -F <file>)',
  },
  {
    // FR-139 (owner 17.12): a Bash `cp <tool-results file> <scratchpad file>` raised a command dialog. A cp or mv in
    // command position (line start or after ; & | or a parenthesis), outside single and double quotes (a commit message
    // "a; mv x y" is text); `git mv` is not one.
    kind: 'file copy or move',
    test: (c, u, uq = withoutQuoted(u)) => /(?:^|[;&|(\n])\s*(?:sudo\s+)?(?:cp|mv)\s/.test(uq),
    fix: 'use Read and Write, or pass the original path to the agent (a file copy or move by hand is not needed)',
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
    // AUD-B3-6 (B20): quoted text (`grep "git worktree remove"`) is no removal.
    test: (c, u, uq = withoutQuoted(u)) => /\bgit\b(\s+-C\s+\S+)?\s+worktree\s+remove\b/.test(uq),
    fix: 'do not remove worktrees by hand: the after-merge sweep and `ravenseat tidy` (or `ravenseat tidy --worktree <path> --execute`) remove them safely',
  },
  {
    // DIALOG-SHAPE-2 (dialog map 10.12-16.12): three dialogs from hand kills of duplicate receive runs.
    kind: 'process kill by hand',
    shells: ['bash', 'powershell'],
    mainOnly: true,
    test: (c, u) => KILL.test(u),
    fix: 'stop a run with `ravenseat run stop <run-id>` (`ravenseat status --runs` lists them); it ends only that run\'s own process tree',
  },
  {
    // DIALOG-SHAPE-2: one dialog from a `>>` redirect into a file.
    kind: 'file write by redirect',
    shells: ['bash', 'powershell'],
    test: (c, u) => writesByRedirect(u),
    fix: 'write or append the file with the Write or Edit tool; to read a command\'s output, run it without the redirect (the output comes back to you) or use its own --log or --output option; `> /dev/null`, `2>&1` and `$null` are fine',
  },
  {
    // HOOK-SAFE-TRIM-1: shelling out (grep/tail/cat/...) on Claude's temp task-output files triggers an outside-workspace dialog.
    kind: 'temp task-output shell read',
    shells: ['bash', 'powershell'],
    test: (c, u, uq = withoutQuoted(u)) => TEMP_OUTPUT_PATH.test(c) && TEMP_READER.test(uq),
    fix: 'use the Read tool (with offset and limit) or TaskOutput instead of shelling out to read temp task-output files',
  },
];

/**
 * The first dialog-prone shape in a shell command, or null.
 * @param {unknown} command
 * @param {{ shell?: 'bash'|'powershell', main?: boolean }} [o] shell: the tool (bash by default); main: the call comes
 *   from the main session (the mainOnly shapes are read only then; false by default)
 */
function shapeOf(command, o = {}) {
  if (typeof command !== 'string' || !command) return null;
  const shell = o.shell ?? 'bash';
  const unquoted = withoutSingleQuoted(command);
  const uq = withoutQuoted(unquoted);
  for (const s of SHAPES) {
    if (!(s.shells ?? ['bash']).includes(shell)) continue;
    if (s.mainOnly && o.main !== true) continue;
    if (s.test(command, unquoted, uq)) return { kind: s.kind, fix: s.fix };
  }
  return null;
}

module.exports = { shapeOf, SHAPES, withoutSingleQuoted, writesByRedirect };
