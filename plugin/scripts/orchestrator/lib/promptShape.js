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
// shapeOf(command) gives { kind, fix } for the first shape found, or null. Pure, but for a main session's `cp -n`
// (isOwnerCopy), where it reads the config and the real paths.
// =============================================================

/**
 * The command with each single-quoted span replaced by 'q' (U3, audit 12.12 P0-2.2). In bash a single-quoted `$(`,
 * backtick or `<<` is literal text, not substitution or a heredoc, so it must not be denied. Double quotes stay as they
 * are: a backtick or `$(` inside them is still substitution. A backslash outside single quotes escapes the next sign
 * (so `\'` opens no quote). `$'…'` (ANSI-C, where `\'` is a quote) or an unclosed quote returns the line unchanged,
 * which denies as before. The heredoc delimiter keeps its shape: `<<'EOF'` becomes `<<'q'`.
 */
function withoutSingleQuoted(c, padsStay = false) {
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
      out += (padsStay && padPath(c.slice(i + 1, end))) || "'q'";
      i = end;
      continue;
    }
    out += ch;
  }
  return dq ? c : out;
}

/** The command with each double-quoted span (after withoutSingleQuoted) replaced by "q": text, not a redirect. */
function withoutQuoted(u, padsStay = false) {
  return u.replace(/"(?:[^"\\]|\\.)*"/g, (q) => (padsStay && padPath(q.slice(1, -1))) || '"q"');
}

/** Redirect targets that write no file: the null devices, the terminal and the standard streams. */
const NO_FILE = /^(\/dev\/(null|stdout|stderr|tty)|\$null|nul)$/i;

/**
 * AUD-B3-6 (B20): a redirect target that opens no dialog: a null device or stream, or a file in the session's
 * scratchpad (a path with a `scratchpad` folder in it and no `..`), which Claude Code writes without asking.
 */
const noDialogTarget = (t) => NO_FILE.test(t) || (/(?:^|[\\/])scratchpad[\\/]/i.test(t) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(t));

/**
 * A quoted span that is one scratchpad path written out (nothing the shell expands), as a plain word: the signs that end a
 * word or start a redirect become `_`. Null for any other text. For the two readers above, when they look for write targets.
 */
const padPath = (t) => (/[$`"'\r\n]/.test(t) || !noDialogTarget(t) ? null : t.replace(/[\s;&|<>()]/g, '_'));

// DIALOG-SHAPE-2: the place a command starts (line start, after ; & | ( or a newline), so a word inside an argument is
// not read as the command.
const AT_START = String.raw`(?:^|[;&|(\n])\s*(?:sudo\s+)?`;
const KILL = new RegExp(String.raw`${AT_START}(?:taskkill(?:\.exe)?\b|stop-process\b|spps\b|kill(?:\s+-\S+)*(?:\s+[A-Za-z]+)?\s+(?:%?\d|\$\w))`, 'i');

/** A quoted program name the track rule reads: a kill or a shell, also as a full path. */
const RUN_WORD = /^(?:[^\r\n]*[\\/])?((?:taskkill|stop-process|spps|kill|cmd|powershell|pwsh|bash|sh)(?:\.exe)?)$/i;

/**
 * TRACK-NO-KILL-1: the command with every quoted span, escaped sign, comment and PowerShell here-string replaced by q's of
 * the same length, so an offset in the answer is the same place in the command. `ps`: PowerShell quoting (a backtick
 * escapes, a backslash does not). A line continuation becomes spaces, and a quoted program name (RUN_WORD) in a place
 * where the shell runs it stays readable: in PowerShell only after `&`, since a quoted word alone is text there, and in
 * Bash not as the first word of an array (`names=("taskkill" x)`).
 * `nested`: the command is an argument the outer shell has taken the quotes off, so its first word is run too.
 */
function maskText(c, ps, nested = false) {
  let out = '';
  const esc = ps ? '`' : '\\';
  while (out.length < c.length) {
    const i = out.length;
    const ch = c[i];
    let end = i;
    if (ch === esc) {
      const nl = /^\r?\n/.exec(c.slice(i + 1, i + 3));
      if (nl || (!ps && c[i + 1] === esc)) {
        out += nl ? ' '.repeat(1 + nl[0].length) : '//'; // an escaped backslash is a path separator
        continue;
      }
      end = i + 2;
    } else if (ps && ch === '@' && /^@["'][ \t]*\r?\n/.test(c.slice(i, i + 80))) {
      const close = c.indexOf(`\n${c[i + 1]}@`, i);
      end = close < 0 ? c.length : close + 3;
    } else if (ch === '#' && (i === 0 || /[\s;&|(]/.test(c[i - 1]))) {
      const nl = c.indexOf('\n', i);
      end = nl < 0 ? c.length : nl;
    } else if (ch === '"' || ch === "'") {
      const escapes = ch === '"' || (!ps && c[i - 1] === '$');
      end = i + 1;
      while (end < c.length && c[end] !== ch) end += escapes && c[end] === esc ? 2 : 1;
      end += 1;
      const run = c[end - 1] === ch ? RUN_WORD.exec(c.slice(i + 1, end - 1)) : null;
      if (run && ((nested && i === 0) || (ps ? /&[ \t]*$/.test(out.slice(-20)) : i === 0 || (/[\s;&|({]/.test(c[i - 1]) && !/=\(\s*$/.test(out.slice(-20)))))) {
        const before = end - 1 - i - run[1].length; // the open quote and the path
        out += `${before > 1 ? `${'q'.repeat(before - 1)}/` : ' '}${run[1]} `;
        continue;
      }
    }
    out += end > i ? 'q'.repeat(Math.min(end, c.length) - i) : ch;
  }
  return out;
}

// The options of xargs, timeout and env, each word with one reading (gate-40): an option that takes a value takes the
// next word too, unless that word is a program this rule reads (`xargs -i taskkill`: the patterns ignore case).
const PROGRAM = String.raw`(?:taskkill|stop-process|spps|cmd|powershell|pwsh|bash|sh)(?:\.exe)?(?:\s|$)`;
const VALUE = String.raw`(?:[InPLdEaskuC]|-(?:max-(?:args|procs|lines|chars)|delimiter|arg-file|kill-after|signal|unset|chdir))\s+(?!${PROGRAM})[^\s;&|-]`;
const OPTIONS = String.raw`(?:\s+-(?:${VALUE}[^\s;&|]*|(?!${VALUE})[^\s;&|]+))*`;
// sudo, time and nice have few options, so each is listed: `time -p grep taskkill` runs grep.
const WRAPPERS = String.raw`sudo(?:\s+-(?:[nehsbk]+|[ug]\s+[^\s;&|-][^\s;&|]*))*|time(?:\s+-p)?|nice(?:\s+-(?:n\s+|-adjustment=)?-?\d+)?|winpty`;
// The place a command starts for a track's kill: also after `{`, a shell word (then, do), a wrapper, a redirect or `NAME=value`.
const RUNS = String.raw`(?:^|[;&|({\n])\s*(?:(?:then|do|else|if|while|!|exec|command|nohup|${WRAPPERS}|\d?>>?\s*[^\s;&|<>()]+|(?:env|xargs)${OPTIONS}|timeout${OPTIONS}\s+[^\s;&|-][^\s;&|]*|\$\w+\s*=|[A-Za-z_]\w*=\S*)\s+)*(?:[^\s;&|(){}]*[\\/])?`;
const TRACK_KILL = new RegExp(String.raw`${RUNS}(?:taskkill(?:\.exe)?|stop-process|spps)(?![\w.=/\\-])`, 'i');
// In PowerShell `kill` is an alias of Stop-Process and opens the same dialog.
const TRACK_KILL_PS = new RegExp(String.raw`${RUNS}(?:taskkill(?:\.exe)?|stop-process|spps|kill)(?![\w.=/\\-])`, 'i');
const SHELL_CALL = new RegExp(String.raw`${RUNS}(cmd|powershell|pwsh|bash|sh)(?:\.exe)?(?=\s)([^;&|\n]*)`, 'gi');

/** The PowerShell options that take a value (any prefix of one is the same option), and their short names. */
const PS_VALUE = ['executionpolicy', 'windowstyle', 'inputformat', 'outputformat', 'version', 'configurationname', 'configurationfile', 'psconsolefile', 'workingdirectory', 'settingsfile', 'custompipename'];
const PS_VALUE_SHORT = /^(?:ep|if|of|wd)$/;

/**
 * Where the script starts in the arguments of a powershell or pwsh call (masked, maskText), or -1: after -Command or a
 * prefix of it, or at the first plain argument. -File and -EncodedCommand give no script to read.
 */
function psScriptAt(args) {
  let value = false;
  for (const w of args.matchAll(/\S+/g)) {
    const option = /^(?:--?|\/{1,2})([a-z]+)$/i.exec(w[0])?.[1].toLowerCase();
    if (!option && !w[0].startsWith('-')) {
      if (!value) return w.index;
      value = false;
      continue;
    }
    value = false;
    if (!option) continue;
    if ('command'.startsWith(option)) return w.index + w[0].length;
    if ('file'.startsWith(option) || 'encodedcommand'.startsWith(option) || option === 'ec') return -1;
    value = PS_VALUE_SHORT.test(option) || PS_VALUE.some((o) => o.startsWith(option));
  }
  return -1;
}

/**
 * The first word of a text in the outer shell's quoting: quoted pieces with no space between them are one word, so
 * `"echo "x"; ls" "y"` gives `"echo "x"; ls"`.
 */
const WORD = /^(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[^\s"'\\])+/;
const WORD_PS = /^(?:"(?:[^"`]|`[\s\S]|"")*"|'(?:[^']|'')*'|`[\s\S]|[^\s"'`])+/;

/**
 * The script another shell gets when its argument starts with a quote: the first quoted span, up to its own closing
 * quote (a redirect or a bracket may follow), without the quotes and the outer shell's escapes. When more quoted pieces
 * follow (`"Get-Process "node"; Stop-Process -Id 1"`), also the text up to the last quote of the same kind: in all the
 * arguments for PowerShell, which joins them (`joins`), else in the same word. []: no quoted span.
 */
function unquoteScript(text, ps, joins) {
  const script = joins ? text : ((ps ? WORD_PS : WORD).exec(text)?.[0] ?? text);
  const double = (ps ? /^"((?:[^"`]|`[\s\S]|"")*)"/ : /^"((?:[^"\\]|\\[\s\S])*)"/).exec(script);
  const span = double ?? (ps ? /^'((?:[^']|'')*)'/ : /^'([^']*)'/).exec(script);
  if (!span) return [];
  const unescape = (t) => {
    if (double) return ps ? t.replace(/`([\s\S])|""/g, (_, x) => (x === 'n' ? '\n' : (x ?? '"'))) : t.replace(/\\(?:([$`"\\])|\r?\n)/g, '$1');
    return ps ? t.replace(/''/g, "'") : t;
  };
  const last = script.lastIndexOf(script[0]);
  return last >= span[0].length ? [unescape(span[1]), unescape(script.slice(1, last))] : [unescape(span[1])];
}

/**
 * TRACK-NO-KILL-1: true when the line runs taskkill, Stop-Process or spps, itself or in the script it gives another shell
 * (`powershell -Command "Stop-Process -Id 1"`, `cmd /c taskkill`). The words in quotes, a commit message or a search are
 * text. `kill` counts in PowerShell only (there it is Stop-Process); a POSIX `kill <pid>` is allowed.
 * Friction relief, no hard border: it saves a dialog. Known limits, which reach Claude Code's own dialog as before:
 * `Start-Process taskkill`, `powershell -EncodedCommand`, a program name built from parts or a variable, a kill in
 * `eval "..."` or `iex "..."`, or behind a wrapper or an option of one that WRAPPERS does not list, a script in ANSI-C
 * quotes (`bash -c $'...'`), one whose first and last piece have different quotes (`bash -c "sleep 1"'; taskkill /PID 1'`),
 * a PowerShell script that starts without a quote and has the kill in a quoted part later
 * (`powershell -Command Get-Process "node; Stop-Process -Id 1"`), a cmd script with the kill in a later quoted part
 * (`cmd /c "echo a" "& taskkill /PID 1"`: cmd joins its arguments and takes off the first and the last quote), one after a
 * redirect other than `>` or `>>` to a file (`2>&1 taskkill`, `<f taskkill`, `>|f taskkill`, `*>$null`), and a shell
 * option that is quoted or has no space after it (`powershell "-Command" "..."`, `cmd /c"taskkill /PID 1"`).
 */
function runsTaskkill(c, ps, nested = false) {
  const m = maskText(c, ps, nested);
  if ((ps ? TRACK_KILL_PS : TRACK_KILL).test(m)) return true;
  for (const call of m.matchAll(SHELL_CALL)) {
    const args = call[2];
    const inPs = /^p/i.test(call[1]);
    const flag = inPs ? null : /\s(?:-[a-z]{0,3}c|\/{1,2}[ck])\s+/i.exec(args);
    const at = inPs ? psScriptAt(args) : flag ? flag.index + flag[0].length : -1;
    if (at < 0) continue;
    const end = call.index + call[0].length;
    const script = c.slice(end - args.length + at, end).trim();
    const inner = unquoteScript(script, ps, inPs);
    // cmd reads a backslash as a plain sign, as PowerShell does, and runs a quoted first word.
    const inCmd = /^cmd/i.test(call[1]);
    if (inner.some((s) => runsTaskkill(s, inPs || inCmd, inCmd))) return true;
    // A script without quotes is read as it stands. So is, in the outer shell's quoting, a quoted program path that cmd
    // runs with its own arguments after it (`cmd /c "C:\Program Files\x\taskkill.exe" /PID 1`), not `"dir C:\x"`.
    if (!inner.length && runsTaskkill(script, inPs || inCmd, true)) return true;
    if (inCmd && /^(?:[a-z]:)?[\\/]/i.test(inner[0] ?? '') && runsTaskkill(script, ps, true)) return true;
  }
  return false;
}

/**
 * DIALOG-SHAPE-2: true when the line writes a file through a redirect (`>`, `>>`, `2>`, `&>`, PowerShell `*>`) or `tee`,
 * to a target other than a null device or a stream. `2>&1` (a stream copy), `=>`, `->` and anything inside quotes are no
 * file write; Bash's `>|` and `>& file` are. `c`: the command. A quoted scratchpad path is a target like a plain one.
 */
function writesByRedirect(c) {
  const t = withoutQuoted(withoutSingleQuoted(c, true), true);
  const re = /(^|[^<>=-])[0-9*&]?>>?(?:\||&(?![ \t]*[\d$-]))?[ \t]*([^\s;&|<>()]*)/g;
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

const COPY_OR_MOVE = /(?:^|[;&|(\n])\s*(?:sudo\s+)?(?:cp|mv)\s/;
const COPY_FIX = 'use Read and Write, or pass the original path to the agent (a file copy or move by hand is not needed)';
/** One path a shell reads as written: single quotes, double quotes with nothing to expand, or plain signs. */
const FIXED_PATH = String.raw`('[^'\r\n]+'|"[^"$\\!\r\n` + '`' + String.raw`]+"|[\w./:@%+,-]+)`;
const COPY_ONE = new RegExp(String.raw`^\s*cp[ \t]+-n[ \t]+${FIXED_PATH}[ \t]+${FIXED_PATH}\s*$`);
/** A name on the way to the target that holds such a copy: a dot name (.git, .claude), a hooks folder, a settings file. */
const GUARDED_NAME = /^(?:\..*|hooks|[^/]*settings[^/]*\.json)$/i;

/**
 * OWNER-COPY-1 (FR-289): true for one `cp -n` of a file with two full, fixed paths, to a target outside the project and
 * the data folder with no guarded name in it. `-n` never writes over a file. Read and Write cannot copy a video, so the
 * main session may run this one form. Anything unread, an error too, is false: held as every other copy.
 * o.root and o.dataFolder: the project and its data folder (from the config by default).
 */
function isOwnerCopy(command, o = {}) {
  const m = COPY_ONE.exec(command);
  if (!m) return false;
  const [from, to] = [m[1], m[2]].map((w) => w.replace(/^(['"])(.*)\1$/, '$2'));
  const full = process.platform === 'win32' ? /^(?:[a-z]:[\\/]|\/[a-z]\/)(?![\\/])[^:]*$/i : /^\/(?!\/)/;
  if (![from, to].every((p) => full.test(p) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p))) return false;
  try {
    const PK = require('./pathKey.js');
    const QC = require('./queueConfig.js');
    if (!o.root && QC.config().configError) return false;
    const roots = [o.root ?? QC.config().root, o.dataFolder ?? QC.dataFolder()];
    if (!roots.every(Boolean)) return false;
    // The target may be a folder, which gets the file under its own name.
    const targets = [to, `${to}/${PK.abs(from).split('/').pop()}`];
    return targets.every((t) => !roots.some((r) => PK.inside(t, r)) && !PK.keys(t).some((k) => k.split('/').some((n) => GUARDED_NAME.test(n))));
  } catch {
    return false; // error-ignored: the copy is held, as before
  }
}

// Bash only unless `shells` says so: in PowerShell a backtick is the escape sign and $( a plain subexpression.
// Single-quoted text is literal in bash and is left out (withoutSingleQuoted); the 11.12 sed with backticks also had
// escaped \n and is caught as a multi-line sed edit below. `mainOnly`: only in the main session; `agentOnly`: only in
// an agent (a track may `kill <pid>` its own process in Bash, never taskkill or Stop-Process: those open the dialog).
// `mainFix`: the way around in the main session, when it is another one.
const SHAPES = [
  {
    kind: 'command substitution',
    test: (c, u) => /\$\(/.test(u) || /`/.test(u),
    fix: "for a search pattern, use single quotes; else run the inner command on its own first and put its output into the next command as plain text; for file edits use the Edit tool; for a commit message with backticks use single quotes `git commit -m 'fix `foo`' -- <paths>` or plain double quotes `git commit -m \"<plain text, no backticks>\" -- <paths>` (or Write the message to a file and `git commit -F <file> -- <paths>`)",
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
    test: (c, u, uq = withoutQuoted(u), shell, o = {}) => COPY_OR_MOVE.test(uq) && !(o.main === true && isOwnerCopy(c, o)),
    fix: COPY_FIX,
    mainFix: `${COPY_FIX}; for one file the owner asked you to copy (a video too), run \`cp -n '<file>' '<folder>/<file>'\` alone in the call, with full paths written out, to a place outside the project with no dot folder, hooks folder or settings file in its path`,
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
    // Double-quoted text counts here (`bash -lc "sleep 1; taskkill /PID 5"`), so a commit message may be denied too.
    // FR-286: not the pattern of a search in Bash (`grep -E "taskkill|Stop-Process"`): it runs nothing.
    test: (c, u, uq, shell) => KILL.test(u) && (shell !== 'bash' || KILL.test(withoutSingleQuoted(require('./shellCommands.js').withoutSearchText(c)))),
    fix: 'stop a run with `ravenseat run stop <run-id>` (`ravenseat status --runs` lists them); it ends only that run\'s own process tree',
  },
  {
    // TRACK-NO-KILL-1 (23.12): two tracks ran taskkill on their own process and stood still in a dialog, one for 30 min.
    kind: 'process kill by hand',
    shells: ['bash', 'powershell'],
    agentOnly: true,
    test: (c, u, uq, shell) => runsTaskkill(c, shell === 'powershell'),
    fix: 'end the program the way it was started (its own stop command or its time limit); if it still runs, leave it and name its pid in the report',
  },
  {
    // DIALOG-SHAPE-2: one dialog from a `>>` redirect into a file.
    kind: 'file write by redirect',
    shells: ['bash', 'powershell'],
    test: (c) => writesByRedirect(c),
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
 * @param {{ shell?: 'bash'|'powershell', main?: boolean, root?: string, dataFolder?: string }} [o] shell: the tool (bash
 *   by default); main: the call comes from the main session (the mainOnly shapes are read only then, the agentOnly ones
 *   only otherwise; false by default); root, dataFolder: for isOwnerCopy (the config's by default)
 * The main session's own shapes that need the words of the line read (a write cmdlet, a variable in a commit message ...)
 * are lib/orchShellRule.js, asked last, so every shape has one judge, one text and one switch (guards.promptShape).
 */
function shapeOf(command, o = {}) {
  if (typeof command !== 'string' || !command) return null;
  const shell = o.shell ?? 'bash';
  const unquoted = withoutSingleQuoted(command);
  const uq = withoutQuoted(unquoted);
  for (const s of SHAPES) {
    if (!(s.shells ?? ['bash']).includes(shell)) continue;
    if (s.mainOnly && o.main !== true) continue;
    if (s.agentOnly && o.main === true) continue;
    if (s.test(command, unquoted, uq, shell, o)) return { kind: s.kind, fix: (o.main === true && s.mainFix) || s.fix };
  }
  return o.main === true ? require('./orchShellRule.js').finding(command, { powershell: shell === 'powershell' }) : null;
}

module.exports = { shapeOf, SHAPES, withoutSingleQuoted, writesByRedirect, noDialogTarget };
