// =============================================================
// shellCommands.js: the shell reading the push guard (lib/pushGuard.js) works on. Pure, no I/O beyond one lazy
// directory listing (the orchestrator's own script names).
//
// WHY: the push guard used to read only the outer command, split on ; && || | and newlines. A push wrapped in
// `bash -c "…"`, `powershell -Command "…"`, `cmd /c`, the PowerShell call operator `& git …`, a subshell `( … )`,
// `$( … )`, backticks or a git alias given inline (`git -c alias.p=push p`) slipped past it. This module turns one
// command line into the list of simple commands that will actually run:
//   - split on ; && || | & newline ( ) { } ` and $( outside quotes (segments), keeping redirections (2>&1, &>file);
//   - per segment: tokens, redirections dropped, env prefixes and plain starters (command, exec, env, sudo, nohup,
//     time) skipped (firstWordIndex);
//   - recursion (at most MAX_DEPTH levels) into the inner command of a shell (bash/sh/zsh/dash -c, pwsh/powershell
//     -Command, cmd /c|/k), eval/iex/Invoke-Expression, runners that take a command (timeout, nice, wsl, doas),
//     `$( … )` and backticks inside a double-quoted word, and a git shell alias (`-c alias.x=!…`); an unquoted
//     `$( … )` is read on its own and leaves a variable word in the outer command (liftSubstitutions), so a
//     substitution as the command word or the git subcommand counts as unread;
//   - the text the queue's own CLI runs: heavy -- (innerCommand), bisect --cmd, add --done, settings set gates.* (givenCommand);
//   - quotes inside a word and a backslash in a command word are read as the shell does (`g"i"t`, `g\it`, `git pu"s"h`);
//   - a brace list outside quotes (`{git,push}`, `git {push,-f}`) is expanded by the shell, so the line counts as unread;
//   - a command the reading cannot see into is marked `opaque` with a reason: an encoded PowerShell command, a
//     variable as the command word (`& $g push`), Start-Process, xargs, find -exec, a pipe into a shell, inline
//     interpreter code (node -e, python -c …), a git command that runs a command itself (rebase -x, -c core.pager=…,
//     submodule foreach, bisect run …; gitRunsCommand), or nesting deeper than MAX_DEPTH. A segment that sets a
//     variable git runs as a program (GIT_EDITOR, GIT_SSH_COMMAND …) makes the line unread. The push guard asks (main session)
//     or denies (queue agents) when such a command line also looks like a push or a queue CLI call.
// gitInvocation() finds the git subcommand after the global options (-C, -c, --git-dir …) and expands inline aliases
// (-c alias.<name>=<value>); queueCall() finds a call of the queue's own CLI (`ravenseat …`, `node …/queue.mjs …`, any of
// the orchestrator's scripts) and gives the command name the push guard checks against its allow-list.
//
// Known limits (on purpose, a guard and not a shell): a script file's contents (`bash x.sh`), a git alias stored in
// the repo config (queue agents get a deny on any git subcommand that is not a known builtin instead), and a command
// built from string pieces inside an interpreter (`node -e` with "pu"+"sh") are not seen. A relative Windows path with
// no extension (`tools\git`) reads as an escaped word. The aim is the usual ways of writing a command, not every way.
// Tested in lib/__tests__/shellCommands.test.ts, lib/__tests__/queueAgentGuard.test.ts (M1, nested shells) and
// lib/__tests__/pushGuard.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { CLI_NAMES, isCliName } = require('./productNames.js');

/** How deep the reading follows nested shells, eval and $( ). Deeper nesting is opaque. */
const MAX_DEPTH = 4;

/**
 * Simple tokens: whitespace split, and quotes removed wherever they stand in a word, as the shell does (`g"i"t` is git).
 * A backslash before a space or tab outside quotes keeps the word together and leaves the space
 * (`C:/Program\ Files/GitHub\ CLI/gh.exe` is one word, so commandWord finds gh); inside quotes it stays as written.
 * OWNER-LINE-LLM-1: with escapes (the POSIX reading) a double-quoted string takes backslash escapes as bash does
 * (`"say \"yes\""` is one word, say "yes"): `\"`, `\\`, `\$` and `` \` `` lose the backslash, any other stays; outside
 * quotes a backslash escapes any character.
 */
function tokens(chunk, escapes = false) {
  if (!escapes)
    return (String(chunk || '').match(/(?:"[^"]*"|'[^']*'|\\[ \t]|\S)+/g) || []).map((t) =>
      t.replace(/"([^"]*)"|'([^']*)'|\\([ \t])/g, (_, a, b, c) => a ?? b ?? c),
    );
  // r3 (P0-4): outside quotes a backslash escapes any next character, as bash reads it (`'it'\''s'` is it's).
  return (String(chunk || '').match(/(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|\S)+/g) || []).map((t) =>
    t.replace(/"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|\\([\s\S])/g, (_, a, b, c) =>
      a != null ? a.replace(/\\(["\\$`])/g, '$1') : b ?? c,
    ),
  );
}

/**
 * Split a command into segments, respecting quotes. Splits on ; && || | & newline ( ) { } ` and $( .
 * An & that is part of a redirection (2>&1, >&2, &>file) does not split. Each segment gets { text, afterPipe }
 * (afterPipe = the segment comes right after a single "|").
 * @param {string} command
 * @param {boolean} [escapes] read a backslash outside quotes as an escape (bash); off by default (PowerShell, cmd)
 */
function segments(command, escapes = false) {
  const s = String(command || '');
  const out = [];
  let buf = '';
  let quote = null;
  let afterPipe = false;
  // afterAmp: the segment follows a single `&` (PowerShell's call operator, or bash's background), pg2 R2.
  let afterAmp = false;
  const cut = (nextAfterPipe, nextAfterAmp = false) => {
    if (buf.trim()) out.push({ text: buf.trim(), afterPipe, ...(afterAmp ? { afterAmp } : {}) });
    buf = '';
    afterPipe = nextAfterPipe;
    afterAmp = nextAfterAmp;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      // OWNER-LINE-LLM-1 (M3): in the POSIX reading a backslash inside double quotes escapes the next character, so
      // `echo "\"" ; git push` is two commands, as bash reads it.
      if (escapes && quote === '"' && c === '\\' && i + 1 < s.length) {
        buf += c + s[i + 1];
        i++;
        continue;
      }
      buf += c;
      if (c === quote) quote = null;
      continue;
    }
    // With escapes (the POSIX reading, rest5 fix round 1): outside quotes a backslash escapes the next character, so
    // `\"` and `\'` open no quote and `echo \"; git push; echo \"` is three commands, as bash reads it. A backslash
    // before a newline joins the lines. PowerShell and cmd read no backslash escape, so commandList reads such a line
    // both ways and keeps every command of both readings (fail closed).
    if (escapes && c === '\\' && i + 1 < s.length) {
      if (s[i + 1] === '\n' || (s[i + 1] === '\r' && s[i + 2] === '\n')) {
        buf += ' ';
        i += s[i + 1] === '\r' ? 2 : 1;
      } else {
        buf += c + s[i + 1];
        i++;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      buf += c;
      continue;
    }
    if (c === '|') {
      if (s[i + 1] === '|') {
        i++;
        cut(false);
      } else {
        // pg3: bash's `|&` pipes stdout and stderr into the next command, so it is a pipe too (`… |& sh`).
        if (s[i + 1] === '&') i++;
        cut(true);
      }
      continue;
    }
    if (c === '&') {
      // A redirection: 2>&1, >&2, <&3 (the & follows > or <) and &>file, &>>file (the & comes before >).
      if ((s[i - 1] === '>' || s[i - 1] === '<') && s[i + 1] !== '&') {
        buf += c;
        continue;
      }
      if (s[i + 1] === '>') {
        buf += c;
        continue;
      }
      if (s[i + 1] === '&') {
        i++;
        cut(false);
      } else cut(false, true);
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      i++;
      cut(false);
      continue;
    }
    if (';\n\r(){}`'.includes(c)) {
      const before = out.length;
      cut(false);
      // openParen: the segment ends at `(`, so in PowerShell its last word is a method call (`$p.Start(`), pg2 R2.
      if (c === '(' && out.length > before) out[out.length - 1].openParen = true;
      continue;
    }
    buf += c;
  }
  cut(false);
  return out;
}

/** A redirection on its own (`>`, `2>`, `>>`, `2>&1`, `&>`, `*>`); with an fd target (&1) it takes no file word. */
const REDIRECT_ALONE = /^(\d*|&|\*)(>>?|<|>\|)(&\d*-?)?$/;
/** A redirection glued to its file (`>out.txt`, `2>/dev/null`, `&>log`). */
// A here-string (`<<<word`) is no file redirection: a shell reads the word as its script (rest5 fix round 2).
const REDIRECT_GLUED = /^(\d*|&|\*)(>>?|<(?!<<))[^&>\s]\S*$/;

/** The tokens without redirections and their file words. */
function stripRedirects(t) {
  const out = [];
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    const alone = REDIRECT_ALONE.exec(x);
    if (alone) {
      if (!alone[3]) i++; // `> file`: the file word goes too
      continue;
    }
    if (REDIRECT_GLUED.test(x)) continue;
    out.push(x);
  }
  return out;
}

/**
 * A backslash in a word that is no path is an escape: `g\it` runs git. It is a path with a drive, a leading .\ ~ \ or /,
 * another /, or a program's extension (`tools\git.exe`).
 */
const withoutEscapes = (t) =>
  /\\/.test(t) && !/^[A-Za-z]:|^\.{0,2}[\\/~]|\/|\.(exe|cmd|bat|ps1|mjs|js)$/i.test(t) ? t.replace(/\\/g, '') : t;

/** The command word in a token: without path, without .exe/.cmd/.bat/.ps1, lower case. */
const commandWord = (t) =>
  withoutEscapes(String(t || ''))
    .split(/[\\/]/)
    .pop()
    .replace(/\.(exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();

/** env's options that take a separate value (`env -u NAME`, `env -C DIR`). */
const ENV_VALUE_OPTIONS = new Set(['-u', '--unset', '-C', '--chdir']);
/** env's split-string option: the next word is a command line of its own (`env -S "git push …"`). */
const ENV_SPLIT = /^(-S|--split-string)$/;

/**
 * The index after env's own options, from j (MC-3). Before, only the word `env` was skipped, so in `env -i git push`
 * the option was taken for the command and the push was not seen. The split-string option is left as a plain `-S` with
 * its value as the next word, whatever way it was written (rest5 fix round 1): `-S "…"`, inside combined short flags
 * (`-iS "…"`), glued to its value (`-S"…"`, which the tokens read as one word) and `--split-string=…`. innerCommand then
 * reads the word after `-S` as a command line. The token list is changed in place for that.
 * @param {string[]} t @param {number} j
 */
function afterEnvOptions(t, j) {
  while (j < t.length && t[j].startsWith('-')) {
    const o = t[j];
    if (o === '--') return j + 1;
    if (ENV_SPLIT.test(o)) return j + 1;
    if (o.startsWith('--split-string=')) {
      t.splice(j, 1, '-S', o.slice('--split-string='.length));
      return j + 1;
    }
    if (o.startsWith('--')) {
      j += ENV_VALUE_OPTIONS.has(o) ? 2 : 1;
      continue;
    }
    // Combined short flags (`-iu NAME`, `-iS "…"`, `-uNAME`): -u and -C take a value (the rest of the word, or the next
    // word); -S makes the rest of the word, or the next word, the command line.
    let next = j + 1;
    for (let k = 1; k < o.length; k++) {
      const ch = o[k];
      if (ch === 'S') {
        const rest = o.slice(k + 1);
        if (rest) t.splice(j, 1, '-S', rest);
        else t[j] = '-S';
        return j + 1;
      }
      if (ch === 'u' || ch === 'C') {
        if (k === o.length - 1) next = j + 2;
        break;
      }
    }
    j = next;
  }
  return j;
}

/**
 * Shell keywords and plain runners that come before the real command word (rest5 fix round 1): `if true; then git push`
 * has the segment `then git push`, and `then` is no program. `!`, `{` and `(` are included for a line that reaches here
 * without being split on them.
 */
// rest5 fix round 2: PowerShell's dot-source operator `.` runs the program after it as `&` does (`. git push …`; in bash
// `.` sources a file, so reading the word after it as the command fails closed), and zsh's `noglob` runs the command.
const PREFIX_KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '(', 'coproc', 'builtin', 'nohup', '.', 'noglob']);
/**
 * Runners before the command word, with the options that take a value (the next word, or the rest of a short flag
 * cluster that ends in that letter). Any other option is skipped as one word.
 */
const PREFIX_RUNNERS = {
  command: '',
  exec: 'a',
  time: 'fo',
  setsid: '',
  sudo: 'ugpCDrtUTRh',
  doas: 'uCa',
};
const PREFIX_LONG_VALUE = new Set(['--user', '--group', '--host', '--prompt', '--close-from', '--chdir', '--role', '--type', '--other-user', '--command-timeout', '--chroot', '--format', '--output']);
/**
 * Shell keywords whose words are no command the reading follows (`for x in …`, `case … in`, `select x in …`,
 * `function f`): a segment that starts with one and has more words is unread (rest5 fix round 1).
 */
const UNREAD_KEYWORDS = new Set(['for', 'case', 'select', 'function', 'in', 'esac', 'fi', 'done', '}', ']]']);

/** The index after a runner's own options (sudo, doas, exec, time, command, setsid), from j. */
function afterRunnerOptions(t, j, valueLetters) {
  while (j < t.length && t[j].startsWith('-') && t[j] !== '-') {
    const o = t[j];
    if (o === '--') return j + 1;
    if (o.startsWith('--')) j += !o.includes('=') && PREFIX_LONG_VALUE.has(o) ? 2 : 1;
    else j += valueLetters.includes(o[o.length - 1]) ? 2 : 1;
  }
  return j;
}

/**
 * The index of the command word: past env prefixes (FOO=bar), env and the runners (PREFIX_RUNNERS) with their options,
 * shell keywords (PREFIX_KEYWORDS) and a PowerShell assignment ($x = …).
 */
function firstWordIndex(t) {
  let i = 0;
  for (;;) {
    if (i < t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[i])) i++;
    else if (i < t.length && t[i] === 'env') i = afterEnvOptions(t, i + 1);
    else if (i < t.length && PREFIX_KEYWORDS.has(t[i])) i++;
    else if (i < t.length && Object.hasOwn(PREFIX_RUNNERS, t[i])) i = afterRunnerOptions(t, i + 1, PREFIX_RUNNERS[t[i]]);
    else if (i + 1 < t.length && /^\$[A-Za-z_][\w:]*$/.test(t[i]) && t[i + 1] === '=') i += 2;
    else if (i < t.length && /^\$[A-Za-z_][\w:]*=$/.test(t[i])) i++;
    else return i;
  }
}

/**
 * A command word (or git subcommand) built at run time (rest5 fix round 1): a variable or a substitution anywhere in it
 * (`$x$y`, `gi$t`, `g${x}t`, `gi$(…)`, and backticks, which liftSubstitutions turns into SUBSTITUTION_WORD), or a
 * PowerShell splat (`@args`). Its value is not known here.
 * @param {string} word
 */
// `$?` alone is the last exit status (bash: a read-only number; PowerShell: a read-only True/False, as in `if ($?) {…}`):
// it can never name git, so it is no hidden program. Any other variable still is.
// pg3: also a cmd variable (`%A%`): `cmd /c "git %A% …"` and PowerShell's stop-parsing `git --% %P% …` expand it at
// run time.
const isBuiltWord = (word) => String(word ?? '') !== '$?' && /\$|^@|%[A-Za-z_]\w*%/.test(String(word ?? ''));

/** Shells whose -c / -Command / /c argument is a command line of its own. */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd']);
/** eval and its PowerShell forms: the rest of the words is a command line. */
const EVALS = new Set(['eval', 'iex', 'invoke-expression']);
/** Runners whose remaining words (after their options and a duration) are a command: `timeout 10 git push`. */
// rest5 fix round 2: winpty (Git Bash's console wrapper) and chroot (after its new root) run a command too.
const RUNNERS = new Set(['timeout', 'nice', 'ionice', 'wsl', 'doas', 'stdbuf', 'chronic', 'unbuffer', 'caffeinate', 'winpty', 'chroot']);
/** Programs that run a command the reading cannot follow (their arguments are built at run time). */
const OPAQUE_RUNNERS = new Set([
  'xargs',
  'parallel',
  'watch',
  'start-process',
  'saps',
  'start',
  'invoke-command',
  'icm',
  'start-job',
  'sajb',
  'invoke-item',
  'ii',
  'runas',
]);
/** .NET's process start in PowerShell (pg3): `[…Process]::Start(`, `::new(` and any ProcessStartInfo. */
const PROCESS_START = /\[[\w.]*\bprocess\]::(start|new)\b|processstartinfo/i;
/** A heredoc on the line (`<<EOF`, `<<-'X'`), not a here-string (`<<<`). */
const HEREDOC_INTO = /(?:^|[^<])<<-?(?!<)\s*(?:\\|['"])?[A-Za-z_]/;
/** pg3 fix round 1 (M6): a type cast to the Process class, `([type]'Diagnostics.Process')::Start(`. */
// Fix round 2: also `::"Start"`, `::Start.Invoke` and `('Diagnostics.Process' -as [type])::Start(`. Fix round 3: the
// Process name must close the bracket, cast or `-as [type]` expression the `::` follows, so `Get-Process;
// [uri]::new(…)` is no process start. A type name built from parts (`'Pro'+'cess'`) is not seen (Residual risk).
// Fix round 4: inline comments `<#…#>` are dropped first; `[…Process]` may sit in parens (`([Diagnostics.Process])::`);
// and for `)::Start` / `)::new` the whole parenthesized expression the call follows is searched for "process"
// (`([type]::GetType('System.Diagnostics.Process'))::Start(`, `(… -as [System.Type])::Start(`).
// Fix round 5 (fail closed, not one more spelling): an assembly-qualified name (`[…Process, System, …]`); a method
// name that is no word (`::$m(`, `::([string]'Start')(`); a Process type literal on a line that calls `.Start(` on an
// instance; and for `)::Start` / `)::new`, when no matching `(` is found or the expression holds a quote (a `)` in a
// string throws the scan off), "process" anywhere in that statement (since the last `;` or newline).
const PROCESS_CALL = /::\s*(?:['"]?(start|new)\b|[$(])/i;
const PROCESS_CAST = {
  test(text) {
    const s = String(text).replace(/<#[\s\S]*?#>/g, ' ');
    if (new RegExp(`process\\s*(?:,[^\\]]*)?['"]?\\s*\\]\\s*\\)?\\s*${PROCESS_CALL.source}`, 'i').test(s)) return true;
    if (/\[[\w.]*\bprocess\]/i.test(s) && /\.start\s*\(/i.test(s)) return true;
    for (const m of s.matchAll(/\)\s*::\s*['"]?(start|new)\b/gi)) {
      let depth = 0;
      let expr = null;
      for (let k = m.index; k >= 0; k--) {
        if (s[k] === ')') depth++;
        else if (s[k] === '(' && --depth === 0) {
          expr = s.slice(k, m.index);
          break;
        }
      }
      if (expr != null && /process/i.test(expr)) return true;
      if (expr == null || /['"]/.test(expr)) {
        const before = s.slice(0, m.index);
        const stmt = before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('\n')) + 1);
        if (/process/i.test(stmt)) return true;
      }
    }
    return false;
  },
};
/**
 * pg3 fix round 1 (H2): paths that are the shell's stdin, so `bash /dev/stdin` after a pipe runs the pipe's text. Fix
 * round 2: any path under /dev/ or /proc/ counts (`//dev/stdin`, `/dev/./stdin`, `/proc/thread-self/fd/0`), fail closed.
 */
const STDIN_PATH = /^['"]?(-|\/+(dev|proc)\/.*)$/i;
/** pg3 fix round 1 (M5): interpreters that run code read from stdin when given no script (`… | node -`). */
const CODE_FROM_STDIN = new Set(['node', 'nodejs', 'bun', 'deno', 'python', 'python3', 'python2', 'py', 'ruby', 'perl', 'php', 'tsx', 'ts-node', 'lua', 'Rscript', 'R']);

/**
 * A script file a shell or `source` runs (pg3): { opaque, script }. A built or glob path has no script name, so it
 * stays opaque whatever the line writes.
 */
function scriptFile(opaque, path) {
  const p = String(path ?? '').replace(/^['"]|['"]$/g, '');
  if (!p || isBuiltWord(p) || /[*?[]/.test(p)) return { opaque };
  return { opaque, script: p };
}

/**
 * pg3 fix round 1 (H4): whether the line writes the script it runs, so its name (the last path part) appears more than
 * once in the whole line (`cat > a.sh <<'EOF' … bash a.sh`, `echo … > x.sh; sh ./x.sh`). Case is ignored (Windows).
 */
function scriptWrittenHere(root, script) {
  // Fix round 2: quotes and backslashes are dropped from both first, so `a.s\h` and `a."sh"` are the name a.sh.
  const norm = (s) => String(s).replace(/[\\'"]/g, '');
  const name = norm(script).split('/').pop();
  if (!name) return true;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (norm(root).match(new RegExp(`(^|[^\\w.-])${esc}(?![\\w.-])`, 'gi')) || []).length >= 2;
}
/** Interpreters and the flags that give them inline code. */
const INLINE_CODE = {
  node: /^(-e|-p|--eval|--print|-pe)$/,
  bun: /^(-e|--eval|-p|--print)$/,
  deno: /^(eval)$/,
  python: /^-c$/,
  python3: /^-c$/,
  py: /^-c$/,
  perl: /^-[eE]$/,
  ruby: /^-e$/,
  php: /^-r$/,
  osascript: /^-e$/,
};
/**
 * PowerShell's command flags: any prefix of -Command from -c, -CommandWithArgs and -cwa, written with -, -- or /
 * (rest5 fix round 2; before, only a single dash was read).
 */
const PS_COMMAND_FLAG = /^(--?|\/)(c|co|com|comm|comma|comman|command|commandw|commandwi|commandwit|commandwith|commandwitha|commandwithar|commandwitharg|commandwithargs|cwa)$/i;
/** PowerShell's options that take a value (prefixes as PowerShell reads them); -File runs a script instead. */
const PS_VALUE_OPTION = /^(--?|\/)(ex|ep|executionpolicy|w|windowstyle|v|version|config|configurationname|wd|wo|workingdirectory|o|of|outputformat|in|if|inputformat|psconsolefile|settingsfile|custompipename)$/i;
const PS_FILE_OPTION = /^(--?|\/)(f|fi|fil|file)$/i;
/**
 * cmd's run flags: /c, /k and /r, also glued to the command (`/cgit …`, rest5 fix round 2), and with two slashes, which
 * Git Bash on Windows needs (`cmd //c …`: it turns a single slash into a path).
 */
const CMD_FLAG = /^\/{1,2}[ckr](.*)$/is;
/**
 * PowerShell's encoded command flag: any prefix of -EncodedCommand from -e, and -ec, written with -, -- or / and with
 * its value glued after a colon (`-enc:<b64>`; rest5 fix round 1). hook-push-guard.mjs canHit uses it too.
 */
const ENCODED_FLAG = /^(--?|\/)(e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)(:.*)?$/is;

/**
 * What a simple command runs inside itself: { text } (a command line to read too), { opaque } (a reason the reading
 * cannot see into it) or null (an ordinary command). words: the words of a runner's text before they were joined.
 * @param {string[]} t tokens, @param {number} i0 the command word's index, @param {boolean} afterPipe
 */
function innerCommand(t, i0, afterPipe) {
  const raw = t[i0];
  const word = commandWord(raw);
  // `env -S "<line>"` splits the word into a command line of its own (afterEnvOptions stops after -S).
  if (i0 > 0 && ENV_SPLIT.test(t[i0 - 1])) return { text: t.slice(i0).join(' ') };
  // A variable, expression or substitution in the command word: `& $g push`, `$cmd`, `${x}`, `gi$t`, a backtick
  // command (lifted to SUBSTITUTION_WORD). The value is not known here.
  if (isBuiltWord(raw)) return { opaque: `the command word ${raw} is a variable or built at run time` };
  if (SHELLS.has(word)) {
    const ps = word === 'pwsh' || word === 'powershell';
    // pg3 fix round 2: bash/sh's first plain word (a script file or a stdin path) and a stdin redirect.
    let plain = null;
    let stdinRedirect = false;
    // A reading found later in the line, with the script or stdin part seen before it kept as `also`.
    const also = (r) => {
      if (plain == null || r.text == null) return r;
      const extra = STDIN_PATH.test(t[plain])
        ? { opaque: `a pipe into a shell (${raw} ${t[plain]})` }
        : scriptFile(`${raw} runs the script file ${t[plain]}`, t[plain]);
      return { ...r, also: extra };
    };
    for (let j = i0 + 1; j < t.length; j++) {
      if (ps && ENCODED_FLAG.test(t[j])) return { opaque: `an encoded PowerShell command (${t[j]})` };
      // A here-string into the shell (`bash <<< "…"`, rest5 fix round 2): the word is the script it runs.
      if (t[j] === '<<<' || t[j].startsWith('<<<')) {
        const text = t[j] === '<<<' ? t[j + 1] : t[j].slice(3);
        return text ? also({ text }) : { opaque: `${raw} <<< without a word` };
      }
      if (word === 'cmd') {
        // cmd takes /c, /k and /r, also glued to the command (`/cgit …`); a caret escapes the next character in its
        // text (`g^it`), so the carets are dropped (rest5 fix round 2).
        const m = CMD_FLAG.exec(t[j]);
        if (!m) continue;
        const rest = [m[1], ...t.slice(j + 1)].filter(Boolean).join(' ').replace(/\^(.)/gs, '$1');
        return rest.trim() ? { text: rest } : { opaque: `${raw} ${t[j]} without a command` };
      }
      if (ps) {
        // PowerShell: any prefix of -Command, -CommandWithArgs or -cwa, with -, -- or / (rest5 fix round 2). With no
        // such flag the first plain word starts the command (powershell.exe reads it so; pwsh would take it for a
        // script file, so reading it as a command fails closed). -File runs a script the reading cannot see.
        if (PS_COMMAND_FLAG.test(t[j])) {
          const rest = t.slice(j + 1);
          return rest.length ? { text: rest.join(' ') } : { opaque: `${raw} ${t[j]} without a command` };
        }
        if (PS_FILE_OPTION.test(t[j])) {
          if (afterPipe || t[j + 1] == null || t[j + 1] === '-' || STDIN_PATH.test(t[j + 1]))
            return { opaque: `a pipe into a shell (${raw} ${t[j]} ${t[j + 1] ?? ''})` };
          return scriptFile(`${raw} ${t[j]} ${t[j + 1]} runs a script file`, t[j + 1]);
        }
        if (PS_VALUE_OPTION.test(t[j])) j++;
        else if (!/^(--?|\/)/.test(t[j])) return { text: t.slice(j).join(' ') };
        continue;
      }
      // bash/sh take -c also combined with other one-letter flags (-lc, -ec). The command line is the first word after
      // it that is no option (`bash -c -- "…"`, `bash -c -e "…"`; rest5 fix round 2).
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t[j])) {
        let k = j + 1;
        while (k < t.length && /^[-+]/.test(t[k])) k++;
        const rest = t.slice(k);
        return rest.length ? also({ text: rest.join(' ') }) : { opaque: `${raw} ${t[j]} without a command` };
      }
      // pg3: the first plain word is a script file (`bash a.sh`), whose text the reading does not see; a script written
      // earlier in the line (`cat > a.sh <<'EOF'` … `bash a.sh`) hid its push. Friction: `bash x.sh` asks or is
      // denied only when the line also has git and the push word (or the CLI word and an override token).
      // Fix round 1 (H2): a shell after a pipe, or one given a stdin path (`bash /dev/stdin`, `sh /dev/fd/0`), runs
      // the pipe's text: that is a pipe into a shell, never a script file. A script file: { opaque, script } (the
      // name, for scriptWrittenHere), or no script when the path is built or a glob (stays opaque).
      // Fix round 2: the loop goes on past the script word, so a later here-string or -c is read exactly as at
      // a23dc05c; the script (or pipe) part is added to that reading as `also`. A redirect is no script word; a stdin
      // redirect (`<`, `0<`) makes the shell read a file's text, as a pipe does.
      if (/^\d*</.test(t[j])) {
        if (!/^\d*<</.test(t[j])) stdinRedirect = true;
        if (/^\d*<+$/.test(t[j])) j++;
        continue;
      }
      if (/^\d*>/.test(t[j]) || /^&>/.test(t[j])) {
        if (/^(\d*>+|&>+)$/.test(t[j])) j++;
        continue;
      }
      if (plain == null && !/^[-+]/.test(t[j])) plain = j;
    }
    if (afterPipe || stdinRedirect || (plain != null && STDIN_PATH.test(t[plain])))
      return { opaque: `a pipe into a shell (${raw}${plain != null ? ' ' + t[plain] : ''})` };
    if (plain != null) return scriptFile(`${raw} runs the script file ${t[plain]}`, t[plain]);
    return null;
  }
  // `source` of a file known only at run time (a process substitution `<(…)`, a variable): the reading cannot see the
  // script (rest5 fix round 2). `.` is skipped by firstWordIndex, so its file word is the command word (built).
  if (word === 'source' && t.slice(i0 + 1).some((x) => isBuiltWord(x)))
    return { opaque: `${raw} runs a script only known at run time` };
  // pg3: `source a.sh` and `. ./a.sh` run a script file the reading does not see (as `bash a.sh` above).
  if (word === 'source' && t.length > i0 + 1) {
    if (afterPipe || STDIN_PATH.test(t[i0 + 1])) return { opaque: `a pipe into a shell (${raw} ${t[i0 + 1]})` };
    return scriptFile(`${raw} runs the script file ${t[i0 + 1]}`, t[i0 + 1]);
  }
  if (i0 > 0 && t[i0 - 1] === '.') {
    if (afterPipe || STDIN_PATH.test(raw)) return { opaque: `a pipe into a shell (. ${raw})` };
    return scriptFile(`. runs the script file ${raw}`, raw);
  }
  if (EVALS.has(word)) {
    const rest = t.slice(i0 + 1);
    return rest.length ? { text: rest.join(' ') } : { opaque: `${raw} without arguments (it reads the pipe)` };
  }
  if (RUNNERS.has(word)) {
    let j = i0 + 1;
    while (j < t.length && (t[j].startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(t[j]))) j++;
    if (word === 'chroot') j++; // the new root
    return j < t.length ? { text: t.slice(j).join(' '), words: t.slice(j) } : null;
  }
  // The queue's own runner (cli/heavy.mjs, roadmap 0s V10): `ravenseat heavy -- <command>` runs <command> through the
  // shell once a machine queue slot is free, so the words after `--` are read as a command line of their own.
  const queue = queueCall(t, i0);
  if (queue?.name === 'heavy') {
    const at = queue.args.indexOf('--');
    const rest = at >= 0 ? queue.args.slice(at + 1) : [];
    return rest.length ? { text: rest.join(' '), words: rest } : null;
  }
  if (OPAQUE_RUNNERS.has(word)) return { opaque: `${raw} runs a command built at run time` };
  // pg3: .NET's process start is Start-Process by another name (`[Diagnostics.Process]::Start('git', '…')`,
  // `[System.Diagnostics.Process]::Start(…)`, a ProcessStartInfo): its program and arguments are text.
  if (t.some((x) => PROCESS_START.test(x))) return { opaque: '.NET Process start runs a command built at run time' };
  if (word === 'find' && t.some((x, k) => k > i0 && /^-(exec|execdir|ok|okdir)$/.test(x)))
    return { opaque: 'find -exec runs a command per file' };
  const inline = INLINE_CODE[word];
  if (inline && t.some((x, k) => k > i0 && inline.test(x))) return { opaque: `inline ${word} code` };
  if (word === 'git') {
    const g = gitInvocation(t, i0);
    if (g?.shell != null) return { text: g.shell };
    const runs = g ? gitRunsCommand(t, i0, g) : null;
    if (runs) return { opaque: runs };
  }
  return null;
}

/**
 * GUARD-CMD-TEXT-1: the text a queue call runs as a command beside its own work, or null: bisect --cmd (at once, through a
 * shell), and add --done and settings set gates.<key>, which store it for a later gate run. The value is found as the CLI
 * finds it (cli/context.mjs val, cli/settings.mjs setSetting), so a title, an answer or --owner-said is never read. A
 * gates value of one plain word (on, 900) is no command. Not in innerCommand: its text takes the place of the call, and
 * these calls keep rules of their own (a queue agent's allow-list, the owner's flags).
 * @param {string[]} t @param {number} i0
 */
function givenCommand(t, i0) {
  // The CLI takes --owner-said and --reading out before it finds the command name, so they may also stand before it.
  const q = queueCall(require('./approval/ownerSaid.js').ownerSaidSplit(t.slice(i0)).args, 0);
  if (!['bisect', 'add', 'settings'].includes(q?.name)) return null;
  const { args } = q;
  if (q.name === 'settings') return args[0] === 'set' && /^gates\./.test(args[1] ?? '') && !/^\w+$/.test(args[2] ?? '') ? (args[2] ?? null) : null;
  const at = args.indexOf(q.name === 'bisect' ? '--cmd' : '--done');
  return at >= 0 ? (args[at + 1] ?? null) : null;
}

/**
 * givenCommand for a queue call behind a runner (`timeout 900 ravenseat …`, `ravenseat heavy -- ravenseat …`), found in the
 * words themselves: the joined text has lost the quotes round it. The rest of that call is read from the joined text as before,
 * since a yes to an owner call must not count behind a runner (approvalAsk.test.ts "behind heavy --").
 * @param {string[]|undefined} words
 */
function givenBehind(words) {
  if (!(words?.length > 1)) return null; // one word is a whole line of its own, read with its quotes
  const t = [...words]; // firstWordIndex may change the list
  const i0 = firstWordIndex(t);
  return i0 < t.length ? (givenCommand(t, i0) ?? givenBehind(innerCommand(t, i0, false)?.words)) : null;
}

/** The long options that make git run a program of the caller's choice (fetch, pull, ls-remote, push, archive …). */
const GIT_PROGRAM_OPTIONS = Object.freeze(['upload-pack', 'receive-pack', 'exec']);

/**
 * Is this word one of GIT_PROGRAM_OPTIONS, in full or abbreviated (`--upl=x`, `--rec x`, `--e=x`)? git takes any
 * unambiguous prefix of a long option, and which prefix is unambiguous depends on the sub-command (`--e` is --exec
 * for push, `--rec` is ambiguous there with --recurse-submodules), so every prefix counts (PERM-4c, PERM-4 review L1).
 * An ambiguous one is refused by git anyway, so counting it costs nothing. A longer word that only shares the first
 * letters (`--recurse-submodules`, `--repo`, `--exit-code`) is not a prefix and stays readable.
 * @param {string} a
 */
function isGitProgramOption(a) {
  const m = /^--([^=]+)(=|$)/.exec(String(a));
  if (!m) return false;
  const name = m[1].toLowerCase();
  return GIT_PROGRAM_OPTIONS.some((full) => full.startsWith(name));
}

/**
 * Does this git command run another command that the reading cannot follow (review 2026-11-11, S2)? The reason, or
 * null. `git rebase -x "git push …"`, `git -c core.pager="git push …" log`, `git submodule foreach "…"`, `git bisect run
 * …`, the filter-branch filters, `difftool -x`, and the program options `--upload-pack`, `--receive-pack` and `--exec`
 * (also abbreviated, see isGitProgramOption).
 * A config key given with -c counts when lib/gitExecSurface.js says it runs a program; aliases are left out here, since
 * gitInvocation already reads an inline alias. Opaque, not denied by itself: the push guard denies only when the line
 * also looks like a push (or a queue CLI call), so `git rebase -x "npm test"` stays free.
 * @param {string[]} t @param {number} i0 @param {{ sub: string, args: string[] }} g
 */
function gitRunsCommand(t, i0, g) {
  const { isExecKey } = require('./gitExecSurface.js');
  for (let i = i0 + 1; i < t.length && t[i].startsWith('-'); i += GIT_VALUE_OPTIONS.has(t[i]) ? 2 : 1) {
    const o = t[i];
    const kv = o === '-c' || o === '--config-env' ? t[i + 1] : o.startsWith('--config-env=') ? o.slice(13) : null;
    const key = String(kv ?? '').split('=')[0];
    if (key && !/^alias\./i.test(key) && isExecKey(key)) return `git ${o} ${key} runs a program`;
  }
  const sub = String(g.sub).toLowerCase();
  const args = g.args;
  const has = (re) => args.some((a) => re.test(a));
  // Every argument, also after a bare `--`: git hands `--` to an option that takes a value (`git fetch -o --
  // --upload-pack=x .` still runs x), so `--` is no end of options here (fix round 1, H1). A wrong match only makes
  // the reading opaque.
  if (args.some(isGitProgramOption)) return `git ${sub} with a program option runs a command`;
  if (sub === 'rebase' && has(/^(-[A-Za-z]*x|--exec(=|$))/)) return 'git rebase -x runs a command per commit';
  if (sub === 'submodule' && args.includes('foreach')) return 'git submodule foreach runs a command per submodule';
  if (sub === 'bisect' && args.includes('run')) return 'git bisect run runs a command per step';
  if (sub === 'filter-branch' && has(/^--(tree|index|env|parent|msg|commit|tag-name)-filter$|^--setup$/))
    return 'git filter-branch runs its filters as shell commands';
  if ((sub === 'difftool' || sub === 'mergetool') && has(/^(-x|--extcmd)(=|$)/)) return `git ${sub} -x runs a command`;
  if (sub === 'clone' && has(/^-u/)) return 'git clone -u runs a program';
  return null;
}

/**
 * Environment variables git (or ssh under it) runs as a program, or that inject config: setting one is a command the
 * reading cannot see. The editor and pager variables git falls back to are included.
 */
const GIT_EXEC_ENV =
  /^(GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_PAGER|GIT_SSH|GIT_SSH_COMMAND|GIT_ASKPASS|SSH_ASKPASS|GIT_EXTERNAL_DIFF|GIT_PROXY_COMMAND|GIT_EXEC_PATH|GIT_CONFIG_PARAMETERS|GIT_CONFIG_COUNT|GIT_CONFIG_KEY_\d+|GIT_CONFIG_VALUE_\d+|GIT_CONFIG_GLOBAL|GIT_CONFIG_SYSTEM|EDITOR|VISUAL|PAGER)$/i;

/**
 * The reason, when a segment sets such a variable: as a prefix (`GIT_EDITOR=… git commit`), with export, env or set, or in
 * PowerShell (`$env:GIT_EDITOR = …`). null otherwise.
 * @param {string[]} t the segment's tokens
 */
function execEnvAssignment(t) {
  for (let j = 0; j < t.length; j++) {
    const m = /^(\$env:)?([A-Za-z_]\w*)(=|$)/i.exec(t[j]);
    if (!m || !GIT_EXEC_ENV.test(m[2])) continue;
    if (m[3] === '=' || (m[1] && t[j + 1] === '=')) return `${m[2]} is set, and git runs it as a program`;
  }
  return null;
}

/** The commands inside `$( … )` and backticks in a (double-quoted) word: they run before the outer command. */
// pg3: the `)` that closes `$(` is found with nesting (closingParen), so `"$( (git push …) )"` is read; before, a
// substitution with parens of its own was skipped. With no closing paren the rest of the word is read (fail closed).
function innerSubstitutions(word, backticks = true) {
  const out = [];
  const w = String(word || '');
  for (let at = w.indexOf('$('); at >= 0; at = w.indexOf('$(', at + 2)) {
    const end = closingParen(w, at + 1);
    // `$(( … ))` is arithmetic and runs nothing itself; a `$(` inside it is still found by the scan.
    if (end > 0 && w[at + 2] === '(' && closingParen(w, at + 2) === end - 1) continue;
    const inner = end > 0 ? w.slice(at + 2, end) : w.slice(at + 2);
    if (inner.trim()) out.push(inner);
    if (end > 0) at = end - 1;
  }
  if (backticks) for (const m of w.matchAll(/`([^`]*)`/g)) if (m[1].trim()) out.push(m[1]);
  return out;
}

/**
 * Every simple command a command line runs, nested ones included.
 * Returns { commands: [{ t, i0, word, afterPipe, opaque, built }], unsure: [reason] }:
 *   t        the tokens (redirections removed), i0 the index of the command word, word its commandWord;
 *   opaque   null, or the reason the reading cannot see what this command runs;
 *   built    the command word is only known at run time (isBuiltWord);
 *   unsure   reasons the line as a whole could not be read (nesting deeper than MAX_DEPTH).
 * @param {string} command
 * @param {number} [depth]
 */
/**
 * Drops the text of a heredoc that only writes it away: `cat > file <<'EOF'` and `git commit -F - <<'EOF'`. A report that
 * quotes a forbidden command is not that command. Narrow on purpose: the delimiter must be quoted (otherwise $( ) in the
 * text runs), nothing may follow on the line (a pipe could feed a shell), and any other receiver keeps its text, since
 * `bash <<'EOF'` runs it. Without a closing delimiter nothing is dropped.
 */
function withoutWrittenHeredocs(command) {
  const lines = String(command || '').split(/\r?\n/);
  const opens = /(?:^|&&|;)\s*(cat\s[^|;&`$()<]*|git\s+commit\s[^|;&`$()<>]*-F\s+-\s*)<<(-?)\s*(['"])([A-Za-z_][\w-]*)\3([^|;&`$()<]*)$/;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = opens.exec(lines[i]);
    // cat without a file sends the text on to whatever reads its output.
    if (!m || (m[1].startsWith('cat') && !m[1].includes('>') && !m[5].includes('>'))) continue;
    // pg3: a `#` before the header can make it a comment (`echo hi #; cat > f <<'EOF'`), so the "text" lines run as
    // commands: they are kept.
    // Another heredoc before it on the line (`bash <<'B'; cat > x <<'A'`) takes the next lines first: kept too.
    if (/(^|\s)#/.test(lines[i].slice(0, m.index + 1)) || /<</.test(lines[i].slice(0, m.index))) continue;
    const isEnd = (l) => (m[2] ? l.replace(/^\t+/, '') : l) === m[4];
    const end = lines.findIndex((l, n) => n > i && isEnd(l));
    if (end > i) i = end;
  }
  return out.join('\n');
}

/**
 * A brace list the shell expands, outside quotes: `{git,push}`, `git {push,-f}`. `HEAD@{1}` has no comma and is not one.
 * With escapes (the POSIX reading) an escaped character is dropped first, so `\"` opens no quote that hides a list.
 */
const hasBraceList = (command, escapes = false) => {
  const s = String(command || '');
  return /\{[^{}\s]*,[^{}\s]*\}/.test((escapes ? s.replace(/\\./g, '') : s).replace(/"[^"]*"|'[^']*'/g, '""'));
};

/** The word an unquoted `$( … )` leaves in the outer command: a variable, since its value is known only at run time. */
const SUBSTITUTION_WORD = '$SUBSTITUTION';

/** The index of the `)` that closes the `(` at s[open], with quotes inside respected; -1 when there is none. */
function closingParen(s, open) {
  let depth = 0;
  let q = null;
  for (let j = open; j < s.length; j++) {
    const d = s[j];
    if (q) {
      if (d === q) q = null;
      continue;
    }
    if (d === '"' || d === "'") q = d;
    else if (d === '(') depth++;
    else if (d === ')' && --depth === 0) return j;
  }
  return -1;
}

/**
 * Lifts each unquoted `$( … )` out of a command line (MC-3): the inner text is a command line of its own, and the outer
 * command keeps SUBSTITUTION_WORD in its place. Before, the line was cut at `$(` and `)`, so `git $(echo push) origin x`
 * read as three commands (git with no subcommand, echo, and `origin x`) and `$(echo git push …)` as a plain echo: the
 * output that becomes the command or its subcommand was lost. Quoted text is left alone (innerSubstitutions reads a
 * double-quoted one; a single-quoted one is literal). An unbalanced `$(` is left as it was.
 * rest5 fix round 1: unquoted backticks are lifted the same way (`` `echo gi`t push `` has a command word built at run
 * time), and so is PowerShell's call operator on an expression (`& (gcm git) push`: the program is the expression's
 * value). With escapes (the POSIX reading) a backslash outside quotes keeps the next character as it is.
 * @param {string} s
 * @param {boolean} [escapes]
 * @returns {{ text: string, inners: string[] }}
 */
function liftSubstitutions(s, escapes = false) {
  const inners = [];
  let text = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      // OWNER-LINE-LLM-1 (M3): in the POSIX reading a backslash inside double quotes escapes the next character (`\"`).
      if (escapes && quote === '"' && c === '\\' && i + 1 < s.length) {
        text += c + s[i + 1];
        i++;
        continue;
      }
      text += c;
      if (c === quote) quote = null;
      continue;
    }
    if (escapes && c === '\\' && i + 1 < s.length) {
      text += c + s[i + 1];
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      text += c;
      continue;
    }
    // rest5 fix round 2: PowerShell's dot-source operator on an expression (`. (gcm git) push`) as the call operator, and
    // a process substitution (`<( … )`, `>( … )`), whose file name is known only at run time (`source <(…)` runs it).
    const callOperator = c === '(' && /(^|[\s;|{(])[&.]\s*$/.test(text);
    const processSubstitution = (c === '<' || c === '>') && s[i + 1] === '(';
    if ((c === '$' && s[i + 1] === '(') || callOperator || processSubstitution) {
      const open = c === '$' || processSubstitution ? i + 1 : i;
      const end = closingParen(s, open);
      if (end > 0) {
        // pg3: an output process substitution (`> >(sh)`, `tee >(bash)`) reads the outer command's output, so its first
        // command comes after a pipe (a leading `|` marks it: `>(sh)` is a pipe into a shell, which is opaque).
        inners.push((c === '>' ? '| ' : '') + s.slice(open + 1, end));
        text += SUBSTITUTION_WORD;
        i = end;
        continue;
      }
    }
    if (c === '`') {
      let end = -1;
      for (let j = i + 1; j < s.length; j++) {
        if (escapes && s[j] === '\\') j++;
        else if (s[j] === '`') {
          end = j;
          break;
        }
      }
      if (end > 0) {
        inners.push(s.slice(i + 1, end));
        text += SUBSTITUTION_WORD;
        i = end;
        continue;
      }
    }
    text += c;
  }
  return { text, inners };
}

/**
 * Every simple command a command line runs (see the comment above withoutWrittenHeredocs). A line with a backslash is
 * read twice (rest5 fix round 1): once as bash does (a backslash escapes the next character, so `\"` opens no quote)
 * and once as PowerShell and cmd do (no escape), and the commands and reasons of both readings are kept. A second
 * reading can only add commands, so this fails closed whichever shell runs the line.
 * opts.powershell (pg2 R2): the line comes from the PowerShell tool, so a statement that starts with a variable is an
 * expression (psExpression), not a call. The caller sets it for the main session only.
 * opts.bash (GUARD-APOSTROPHE-1): the line comes from the Bash tool, so the readings only PowerShell or cmd can have are
 * left out when the whole line is one queue CLI or `git commit` call (oneBashCall; the answer then has bashOnly: true).
 * @param {string} command @param {number} [depth] @param {{ powershell?: boolean, bash?: boolean }} [opts]
 */
function commandList(command, depth = 0, opts = {}) {
  // AUD-B3-7 (C3): one hook call reads the same line in up to five places (push guard, approvals, control files, heavy
  // run, turn tools). A top-level reading is remembered per line and options, and each caller gets its own deep copy
  // (structuredClone, a few microseconds), so a caller that changes its copy never changes another's.
  if (depth !== 0) return readLine(command, depth, opts);
  const key = JSON.stringify([String(command || ''), Boolean(opts.powershell), opts.root ?? null, Boolean(opts.fresh), Boolean(opts.bash)]);
  let hit = LIST_MEMO.get(key);
  if (!hit) {
    hit = readLine(command, depth, opts);
    if (LIST_MEMO.size >= LIST_MEMO_MAX) LIST_MEMO.delete(LIST_MEMO.keys().next().value);
    LIST_MEMO.set(key, hit);
  }
  return structuredClone(hit);
}

/** commandList's remembered top-level readings (AUD-B3-7), oldest first; at most LIST_MEMO_MAX lines. */
const LIST_MEMO = new Map();
const LIST_MEMO_MAX = 32;

/**
 * GUARD-APOSTROPHE-1: is the whole line ONE command to bash, a queue CLI call or `git commit`, that starts with that word
 * and has no `$`, backtick, `<`, `>` or line break anywhere, quoted or not? Only then is the PowerShell reading left out.
 * An allow rule on purpose: the POSIX reading is not exact elsewhere (a quoted `>`, `"$@"`), and another program may run
 * its text later (trap, alias, su, flock). A call that runs a command of its own (`ravenseat heavy -- …`) is two commands.
 * The text of bisect --cmd, add --done or a gates setting (givenCommand) still gets every reading of its own.
 * Outside quotes only plain words and `\'` or `\"`: no separator, bracket, brace, `%` (`--%`), `#` or other backslash.
 */
const ONE_BASH_CALL = new RegExp(
  String.raw`^[ \t]*(?:${CLI_NAMES.join('|')}|git[ \t]+commit)(?=[ \t]|$)(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\['"]|[^'"\\;&|(){}%#])*$`,
);
const oneBashCall = (s) => !/[$`<>\r\n]/.test(s) && ONE_BASH_CALL.test(s) && innerCommand(tokens(s, true), 0, false) == null;

/** The task fields that are only stored. done_when is left out on purpose: a later gate run executes it. */
const TEXT_FIELDS = new Set(['title', 'description', 'mission', 'acceptance', 'risk_first', 'no_criteria_reason', 'owned_files',
  'shared_patch', 'reads', 'depends_on', 'labels', 'class', 'value', 'content_min', 'priority_bonus', 'model', 'effort', 'own_track']);

/** Does a `${ … }` that is more than a plain name start at line[i]? Bash nests quotes in it (`"${x:-"'"}"`). */
const braceExpansion = (line, i) => line[i] === '$' && line[i + 1] === '{' && !/^\w+\}/.test(line.slice(i + 2));

/**
 * FRICTION-CUT-1: a line as bash splits it: segments { op, words } (op: the operator before it), each word { start, end,
 * text, raw, tail }. tail: where a quoted rest that bash hands over as it stands begins (0: the whole word is quoted), -1 when
 * there is none, or -2 when bash fills in a variable in the word (it can become other words, and flags).
 * `sure` is false when a part is not read here (a substitution, a `${ … }` that is more than a name, a heredoc, a bracket, a
 * comment, a redirect to a file, an open quote); the segments then hold only what stands before that part.
 */

function bashSegments(line) {
  const segments = [{ op: '', words: [] }];
  const done = (sure) => ({ segments, sure });
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const skip = /^(?:[ \t]+|\d?>>?[ \t]*\/dev\/null(?=[\s;&|]|$)|2>&1(?=[\s;&|]|$))/.exec(rest);
    if (skip) {
      i += skip[0].length;
      continue;
    }
    const op = /^(?:&&|\|\||\|&|[;&|\n])/.exec(rest);
    if (op) {
      segments.push({ op: op[0], words: [] });
      i += op[0].length;
      continue;
    }
    if (/^(?:[#<>()]|[{}](?=\s|$)|\d+[<>])/.test(rest)) return done(false);
    const word = { start: i, end: i, text: '', raw: '', tail: -1 };
    while (i < line.length && !/[\s;&|<>()]/.test(line[i])) {
      const c = line[i];
      if (c === '`' || (c === '$' && /['"([]/.test(line[i + 1] ?? '')) || braceExpansion(line, i)) return done(false);
      if (c === "'" || (c === '\\' && line[i + 1] === "'")) {
        if (word.tail === -1) word.tail = i - word.start;
        const end = c === '\\' ? i + 1 : line.indexOf("'", i + 1);
        if (end < 0) return done(false);
        word.text += c === '\\' ? "'" : line.slice(i + 1, end);
        i = end + 1;
      } else if (c === '"') {
        let plain = true;
        if (word.tail === -1) word.tail = i - word.start;
        for (i++; line[i] !== '"'; i++) {
          if (i >= line.length || line[i] === '`' || (line[i] === '$' && /[([]/.test(line[i + 1] ?? '')) || braceExpansion(line, i)) return done(false);
          if (line[i] === '\\' && line[i + 1] === '\n') return done(false); // bash joins the lines first, as outside quotes
          if (line[i] === '$' && /[\w{@*#?!$-]/.test(line[i + 1] ?? '')) plain = false;
          if (line[i] === '\\' && /["\\$`]/.test(line[i + 1] ?? '')) i++;
          word.text += line[i];
        }
        i++;
        if (!plain) word.tail = -2;
      } else {
        if (c === '\\') i++;
        if (i >= line.length || line[i] === '\n') return done(false);
        word.text += line[i++];
        word.tail = word.tail === -2 || c === '$' ? -2 : -1; // a character outside the quotes: no quoted rest so far
      }
    }
    if (i === word.start) return done(false); // white space of another kind (\r, \f)
    word.end = i;
    word.raw = line.slice(word.start, i);
    segments.at(-1).words.push(word);
  }
  return done(true);
}

/** The line with the quoted rest of these words (bashSegments) emptied. */
const withoutWords = (line, words) =>
  [...words].sort((a, b) => b.start - a.start).reduce((s, w) => `${s.slice(0, w.start + w.tail)}''${s.slice(w.end)}`, line);

/** The queue CLI flags whose value is only stored or shown, never run (add --done, bisect --cmd and settings are not here). */
const QUEUE_TEXT_FLAGS = new Set(['--text', '--detail', '--context', '--answer', '--reading', '--recommendation', '--choice',
  '--if-yes', '--if-no', '--reason', '--note', '--owner-said']);
const QUEUE_TEXT_COMMANDS = new Set(['edit', 'question', 'finding', 'resolve', 'decide', 'ask', 'block', 'plan', 'review-item', 'approve']);
/** Where a queue command takes its text as a plain word: `finding "<title>"`, `ask <id> "<text>"`. */
const QUEUE_TEXT_AT = { finding: 2, ask: 3, block: 3 };

/**
 * GUARD-EDIT-TEXT-1, FRICTION-CUT-1: a Bash tool line without the quoted texts of the queue call it starts with; the rest of
 * the line stays as written. Bash hands such a word over as it stands, so a mission text runs nothing. Any other line, a
 * value not fully quoted, and edit's --json with no JSON object or a field not in TEXT_FIELDS stay (judged as before).
 * Only for a line bash runs: PowerShell ends the quote at '\''. The owner's answers are checked on the line as written.
 * bonus: also edit's --bonus (the push guard; the owner record check reads that text as before).
 */
function withoutEditText(line, { bonus = false } = {}) {
  if (!QUEUE_START.test(line)) return line;
  const { words } = bashSegments(line).segments[0];
  if (!QUEUE_TEXT_COMMANDS.has(words[1]?.raw)) return line;
  const stored = (text) => {
    try {
      const fields = JSON.parse(text);
      return !!fields && typeof fields === 'object' && Object.keys(fields).every((k) => TEXT_FIELDS.has(k));
    } catch {
      return false; // error-ignored: no JSON, so the value is judged as written
    }
  };
  const filled = words.findIndex((w) => w.tail === -2);
  return withoutWords(line, words.slice(0, filled < 0 ? words.length : filled).filter((w, k) => {
    const flag = words[k - 1]?.raw;
    // A quoted flag (`--text "--by" owner`) is still a flag to the CLI, so it stays for the checks.
    return w.tail === 0 && !w.text.startsWith('-') && (QUEUE_TEXT_FLAGS.has(flag) || (bonus && flag === '--bonus') || QUEUE_TEXT_AT[words[1].raw] === k || (flag === '--json' && words[1].raw === 'edit' && stored(w.text)));
  }));
}
const QUEUE_START = new RegExp(String.raw`^[ \t]*(?:${CLI_NAMES.join('|')})[ \t]`);

/**
 * The searches whose pattern is only text. value: the short flags that take a value; pattern: those (and the long flags)
 * whose value is the pattern; none: every long flag that takes no value. A flag not named here (rg --pre, git grep -O)
 * leaves the line as written.
 */
const SEARCH_SHARED = 'ignore-case|line-number|count|extended-regexp|fixed-strings|perl-regexp|word-regexp|invert-match|only-matching|files-with-matches|files-without-match|quiet|text|name-only';
const SEARCH_VALUES = 'max-count|context|after-context|before-context|include|exclude|exclude-dir|glob|iglob|type|type-not|since|until|after|before|color|colour|format|pretty|date|sort';
const SEARCHES = {
  grep: { value: 'efmABCdD', pattern: 'e', none: 'recursive|dereference-recursive|no-messages|with-filename|no-filename|line-regexp|silent' },
  rg: { value: 'efmABCgtTjMrEd', pattern: 'e', none: 'no-heading|heading|hidden|no-ignore|smart-case|case-sensitive|multiline|multiline-dotall|pcre2|files|with-filename|no-filename|no-line-number|no-messages|trim|json|stats' },
  'git grep': { value: 'efmABC', pattern: 'e', none: 'cached|untracked|no-index|heading|break|show-function|full-name|and|or|not|all-match' },
  'git log': { value: 'SGnLl', pattern: 'SG', none: 'oneline|all|stat|shortstat|numstat|name-status|no-merges|merges|first-parent|reverse|graph|decorate|no-decorate|patch|no-patch|follow|regexp-ignore-case|all-match|invert-grep|no-color|abbrev-commit|pickaxe-regex|pickaxe-all' },
};
const SEARCH_LONG_VALUE = new RegExp(`^--(?:${SEARCH_VALUES}|regexp|file|grep|author)(?:=|$)`);
/** Is it a long flag of this search that takes no value? */
const plainLongFlag = (s, flag) => `${SEARCH_SHARED}|${s.none}`.split('|').includes(flag.slice(2));
/** What may run before a search on its line (programs, and builtins that cannot change what a later name runs). */
const BEFORE_SEARCH = new Set(['cd', 'echo', 'pwd', 'true', 'ls', 'cat', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'sed', 'git', 'node',
  'env', 'date', 'find', 'awk', 'jq', 'du', 'stat', 'grep', 'egrep', 'fgrep', 'rg', ...CLI_NAMES]);
/** A short variable of the line's own (`O=plugin/x;`), set alone; never PATH or another name a program reads. */
const OWN_VARIABLE = /^(?:[A-Z]{1,3}|[a-z][a-z0-9_]*)=/;
const beforeSearch = (words) => !words.length || BEFORE_SEARCH.has(words[0].raw) || (words.length === 1 && OWN_VARIABLE.test(words[0].raw));
/** What may read a search's output: it prints text and runs none of it. */
const SEARCH_READERS = new Set(['head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'cat', 'grep', 'egrep', 'fgrep', 'rg']);

/** The pattern words of one segment when it is a search: [] for any other command, null for a search not read here. */
function searchPatterns(words) {
  let name = words[0]?.raw;
  let k = 1;
  if (name === 'git') {
    while (/^(?:-C|--no-pager)$/.test(words[k]?.raw)) k += words[k].raw === '-C' ? 2 : 1;
    name = `git ${words[k++]?.raw}`;
  } else if (name === 'egrep' || name === 'fgrep') name = 'grep';
  if (!Object.hasOwn(SEARCHES, name)) return [];
  const s = SEARCHES[name];
  const found = [];
  let wanted = name !== 'git log';
  let options = true;
  for (; k < words.length; k++) {
    const w = words[k];
    if (options && w.raw === '--') options = false;
    else if (options && w.text.startsWith('-') && w.text !== '-') {
      if (!w.raw.startsWith('-') || w.tail === -2) return null; // a quoted flag, or one with a variable in it
      let isPattern = false;
      let attached = false;
      if (w.raw.startsWith('--')) {
        if (plainLongFlag(s, w.text)) continue;
        if (!SEARCH_LONG_VALUE.test(w.text)) return null;
        isPattern = /^--(?:regexp|grep|author)(?:=|$)/.test(w.text);
        attached = w.text.includes('=') || /^--(?:colou?r|pretty)$/.test(w.text);
        if (/^--(?:regexp|file)(?:=|$)/.test(w.text)) wanted = false;
      } else {
        if (name === 'git grep' && /^-[A-Za-z]*O/.test(w.text)) return null;
        const at = [...w.text].findIndex((c, j) => j > 0 && s.value.includes(c));
        if (at < 0) continue;
        isPattern = s.pattern.includes(w.text[at]);
        attached = at < w.text.length - 1;
        if (/[ef]/.test(w.text[at])) wanted = false;
      }
      const value = attached ? w : words[++k];
      if (value?.tail === -2) return null;
      if (isPattern && value && (attached ? value.tail > 0 : value.tail === 0)) found.push(value);
    } else if (wanted) {
      if (w.tail === -2) return null;
      wanted = false;
      if (w.tail === 0) found.push(w);
    }
  }
  return found;
}

/**
 * FRICTION-CUT-1: a Bash tool line without the quoted patterns of its searches (grep, rg, git grep, git log --grep): bash
 * hands a pattern over as it stands, so a command word in it runs nothing. Only the pattern goes; every other word and
 * command is judged as written. The whole line stays when a part is not read, when a command before the search can change
 * what its name runs, when the output goes to a file or to anything but a reader, or when the line can take the pattern
 * back ($_, BASH_COMMAND).
 */
function withoutSearchText(line) {
  if (!/\b(?:[ef]?grep|rg|git)\b/.test(line) || /\$\{?_(?!\w)|\bBASH_|\$\{!/.test(line)) return line;
  const { segments, sure } = bashSegments(line);
  if (!sure) return line;
  const out = [];
  for (let k = 0; k < segments.length; k++) {
    const found = searchPatterns(segments[k].words);
    if (!found) return line;
    if (!found.length) continue;
    if (!segments.slice(0, k).every((s) => beforeSearch(s.words))) continue;
    let end = k + 1;
    while (end < segments.length && /^\|&?$/.test(segments[end].op)) end++;
    if (!segments.slice(k + 1, end).every((s) => SEARCH_READERS.has(s.words[0]?.raw))) continue;
    out.push(...found);
  }
  return withoutWords(line, out);
}

/** A Bash tool line without the words bash only hands over as text: search patterns and stored queue texts. */
const withoutInertText = (line, opts) => withoutSearchText(withoutEditText(line, opts));

/** commandList's reading itself (see there). */
function readLine(command, depth, opts) {
  const s = String(command || '');
  // A line that builds code from text (a script block, .Invoke(), Add-Type …) keeps every variable unread.
  const ps = Boolean(opts.powershell) && !PS_BUILDS_CODE.test(s);
  // pg3 fix round 1: root is the whole command line (a script file counts only when the line writes it); fresh marks
  // the text of a `$( … )` the a23dc05c reading never read (nested parens, an assignment-only word).
  const rc = { root: opts.root ?? s, fresh: Boolean(opts.fresh) };
  // DECIDE-APPLY-NODIALOG-1: kinds[i] names the shell whose reading readings[i] can be ('posix' bash, 'ps' PowerShell,
  // 'both', 'none'), so a rule may ask what the running shell sees. A plain reading is bash's only without a backslash
  // (bash escapes with it) and PowerShell's only without a backtick (PowerShell escapes with that).
  const plainKind = (x) => (/\\/.test(x) ? (x.includes('`') ? 'none' : 'ps') : x.includes('`') ? 'posix' : 'both');
  const kinds = [];
  const readings = [];
  // Such a line always keeps a reading: the first one without a backslash ('both'), else the POSIX one.
  const bashOnly = Boolean(opts.bash) && oneBashCall(s);
  const add = (reading, kind) => {
    if (bashOnly && kind !== 'posix' && kind !== 'both') return;
    readings.push(reading);
    kinds.push(kind);
  };
  add(readCommands(s, depth, false, ps, rc), plainKind(s));
  if (/\\/.test(s)) add(readCommands(s, depth, true, ps, rc), 'posix');
  // EXT-GUARDS-1: joinQuotedLines pairs the quotes in order, and an apostrophe in a nested command sets that off, so the line
  // is also read with no backslash and line break left anywhere. One more reading only adds commands.
  if (s.includes('\\\n')) add(readCommands(s.replace(/\\\n/g, ''), depth, true, ps, rc), 'posix');
  // rest5 fix round 2: a line with a backtick is also read as PowerShell does, where the backtick is the escape
  // character (see powershellEscapes), not a substitution.
  if (s.includes('`')) add(readCommands(powershellEscapes(s), depth, false, ps, rc), 'ps');
  // pg3: PowerShell also takes the typographic quotes (“ ” „ and ‘ ’ ‚ ‛) as quotes, so `"x”; git push …; “y"` is
  // three statements there; such a line is also read with them as plain quotes.
  if (/[‘-„]/.test(s)) add(readCommands(s.replace(/[“-„]/g, '"').replace(/[‘-‛]/g, "'"), depth, false, ps, rc), 'ps');
  // gh1 fix round 1 (items 1-2): a line with a heredoc or a PowerShell here-string is also read with the bodies taken
  // out (withoutHeredocBodies), so an apostrophe in a body cannot hide the lines after it.
  const scan = heredocScan(s);
  const bodies = scan.text;
  // fix round 2 (fail closed): an opener the reading cannot pair with its closing line leaves the rest of the line unread.
  // Fix round 3: only the top-level text is judged, since its scan covers every nested text too (a `<<` inside quotes
  // is never paired there); a nested reading of `$((1<<2))` (the text `(1<<2)`) would be a false unsure.
  if (scan.unpaired && depth === 0) readings[0].unsure.push(HEREDOC_UNPAIRED);
  if (bodies !== s) {
    add(readCommands(bodies, depth, false, ps, rc), plainKind(bodies));
    if (/\\/.test(bodies)) add(readCommands(bodies, depth, true, ps, rc), 'posix');
  }
  // EXT-GUARDS-1: and with each command in a quote on its own (`"$(echo "x") $(l\<newline>s)"`), which the other readings cut
  // at the nested quote. The bodies are out, since a quote in one is no quote to bash.
  if (bodies.includes('\\\n')) {
    const { text, inners } = liftNested(bodies);
    add(readCommands(text, depth, true, ps, { ...rc, inners }), 'posix');
  }
  // gh1 (security review, HIGH): a line with `#` is also read without its comments, as bash reads them and as PowerShell
  // reads them (withoutComments), so an apostrophe in a comment cannot hide the next line; with the bodies out too.
  for (const base of bodies !== s ? [s, bodies] : [s])
    if (base.includes('#')) {
      add(readCommands(withoutComments(base, 'posix'), depth, /\\/.test(base), ps, rc), 'posix');
      const p = withoutComments(base, 'ps');
      add(readCommands(p.includes('`') ? powershellEscapes(p) : p, depth, false, ps, rc), 'ps');
    }
  // readings (gh1 fix round 1): each reading's commands on their own, so the push guard can ask whether one reading saw
  // every call the line starts (lib/pushGuard.js lostCalls). all: every reading's commands one after the other, one
  // entry per reading, for the rules that read the order (lib/pushGuard.js: a cd before a queue call, a loop header
  // before its command). commands (pcv item 3): the same command at the same place is listed once (onePerPlace).
  return {
    commands: onePerPlace(readings.map((r) => r.commands)),
    unsure: readings.flatMap((r) => r.unsure),
    readings: readings.map((r) => r.all),
    kinds,
    all: readings.flatMap((r) => r.all),
    ...(bashOnly ? { bashOnly } : {}),
  };
}

/** A command's identity across the readings of one line: its words, where the command word is, and how it was read. */
const placeKey = (c) => JSON.stringify([c.t, c.i0, Boolean(c.afterPipe), c.opaque ?? null, Boolean(c.built), Boolean(c.nested)]);

/**
 * pcv item 3 (gh1 follow-up): the readings of one line as one list, with a command seen by several readings listed
 * once. The readings take the same text apart in the same order, so the n-th time a reading sees a command (the same
 * words, read the same way) is the n-th time another reading sees it: the same place in the line. An entry is dropped
 * only when an earlier reading already listed that command that many times, so `cat > a.md <<'EOF'` (seen by the raw
 * and the heredoc-stripped reading) is one entry and `cat a; cat a` stays two. A command only one reading sees, or
 * sees with other words, stays. The answer for every entry is the same as before: only exact copies go.
 * @param {object[][]} lists the commands of each reading, in reading order
 */
function onePerPlace(lists) {
  const listed = new Map();
  const out = [];
  for (const list of lists) {
    const seen = new Map();
    for (const c of list) {
      const key = placeKey(c);
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > (listed.get(key) ?? 0)) {
        listed.set(key, n);
        out.push(c);
      }
    }
  }
  return out;
}

/**
 * gh1 fix round 1 (security review H1, H2): the line with the bodies of its heredocs (bash `<<`, `<<-`, a quoted,
 * unquoted or escaped delimiter; the body runs to the delimiter line, or to the end as bash does without one) and of
 * its PowerShell here-strings (`@'` or `@"` at the end of a line, up to a line that starts with `'@` / `"@`, which
 * become `''`) taken out. An apostrophe in a body opened a quote in the reading that hid the lines after it. One more
 * reading only (commandList), so the bodies are still read as before where a shell runs them (`bash <<EOF`).
 * @param {string} s
 */
function withoutHeredocBodies(s) {
  return heredocScan(s).text;
}
/** The unsure reason for a heredoc or here-string the reading cannot pair (lib/pushGuard.js reads it for gh too). */
const HEREDOC_UNPAIRED = 'a heredoc or here-string the reading cannot pair with its closing line';

/**
 * The heredoc operators (`<<`, `<<-`, never `<<<`) and here-string openers (`@'`, `@"` at the end of a line) on one
 * line, found outside quotes (gh1 fix round 2, review H1). Each: { kind: 'heredoc', delimiter, tabs } with the delimiter
 * as the shell reads it (any shell word, quotes and backslashes removed: `'---'`, `1`, `E"O"F`, `'E F'`, `'$E'`;
 * empty when no word follows or the word has a `$` in it), or { kind: 'here', close, index }.
 * Fix round 3: the quote state runs across lines (quoteIn: the quote still open from the line before; the answer's
 * quote: the one open at the end of this line), and a plain arithmetic `$(( … ))` (`$((1<<2))`) is no heredoc.
 * Fix round 4: the state is a stack. A `$(` or a backtick inside double quotes opens a fresh unquoted context that
 * closes at its matching `)` or backtick, so the heredoc in `git commit -m "$(cat <<'EOF'` … `EOF` / `)"` is paired.
 * @param {string} line @param {{ k: string, depth?: number }[]} [stackIn] the contexts open from the line before
 * @returns {{ found: object[], quote: { k: string, depth?: number }[] }}
 */
function heredocOpeners(line, stackIn = []) {
  const found = [];
  const stack = stackIn.map((e) => ({ ...e }));
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const top = stack[stack.length - 1];
    if (top?.k === "'") {
      if (c === "'") stack.pop();
      continue;
    }
    if (top?.k === '"') {
      if (c === '\\') i++;
      else if (c === '"') stack.pop();
      else if (c === '$' && line[i + 1] === '(' && line[i + 2] !== '(') {
        stack.push({ k: '$(', depth: 0 });
        i++;
      } else if (c === '`') stack.push({ k: '`' });
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (top?.k === '`' && c === '`') {
      stack.pop();
      continue;
    }
    if (top?.k === '$(' && c === '(') top.depth++;
    if (top?.k === '$(' && c === ')') {
      if (top.depth === 0) {
        stack.pop();
        continue;
      }
      top.depth--;
    }
    if (c === '$' && line.startsWith('((', i + 1)) {
      const m = /^\$\(\([^()'"]*\)\)/.exec(line.slice(i));
      if (m) {
        i += m[0].length - 1;
        continue;
      }
    }
    if (c === '@' && (line[i + 1] === "'" || line[i + 1] === '"') && /^\s*$/.test(line.slice(i + 2))) {
      found.push({ kind: 'here', close: `${line[i + 1]}@`, index: i });
      break;
    }
    if (c === "'" || c === '"') {
      stack.push({ k: c });
      continue;
    }
    if (c === '<' && line[i + 1] === '<' && line[i - 1] !== '<' && line[i + 2] !== '<') {
      let j = i + 2;
      const tabs = line[j] === '-';
      if (tabs) j++;
      while (line[j] === ' ' || line[j] === '\t') j++;
      let word = '';
      let q = null;
      let dollar = false;
      for (; j < line.length; j++) {
        const d = line[j];
        // Fix round 3 (item 2): `$'E'` is the delimiter E in bash, `$"E"` too; any `$` makes the word unsure.
        if (d === '$') dollar = true;
        if (q) {
          if (d === q) q = null;
          else word += d;
        } else if (d === "'" || d === '"') q = d;
        else if (d === '\\' && j + 1 < line.length) word += line[++j];
        else if (/[\s;&|<>()]/.test(d)) break;
        else word += d;
      }
      found.push({ kind: 'heredoc', delimiter: dollar ? '' : word, tabs });
      i = j - 1;
    }
  }
  return { found, quote: stack };
}

/**
 * The line with its heredoc and here-string bodies taken out, and whether an opener could not be paired with its
 * closing line (unpaired: a body with no end line, an empty delimiter). Fail closed (fix round 2): commandList marks such
 * a line unsure, so a push, a queue call or gh after it is treated as unread.
 */
function heredocScan(s) {
  const raw = String(s || '');
  const lines = raw.split('\n');
  const bare = (l) => l.replace(/\r$/, '');
  const out = [];
  let unpaired = false;
  let quote = [];
  let pairedHeredocs = 0;
  let pairedHeres = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const scan = heredocOpeners(bare(line), quote);
    const openers = scan.found;
    quote = scan.quote;
    const here = openers.find((o) => o.kind === 'here');
    if (here) {
      const end = lines.findIndex((l, n) => n > i && bare(l).trimStart().startsWith(here.close));
      if (end > i) {
        const after = bare(lines[end]).trimStart().slice(2);
        out.push(`${bare(line).slice(0, here.index)}''${after}`);
        quote = heredocOpeners(after, quote).quote;
        pairedHeres++;
        i = end;
        continue;
      }
      unpaired = true;
    }
    out.push(line);
    const heredocs = openers.filter((o) => o.kind === 'heredoc');
    // A body starts after the line's last newline outside quotes; a quote still open there is not followed (an open
    // `$(` or backtick context is fine: bash reads the body right after the line, as in the commit pattern).
    const inner = quote[quote.length - 1];
    if (heredocs.length && (inner?.k === "'" || inner?.k === '"')) unpaired = true;
    for (const o of heredocs) {
      if (!o.delimiter) {
        unpaired = true;
        continue;
      }
      const isEnd = (l) => (o.tabs ? bare(l).replace(/^\t+/, '') : bare(l)) === o.delimiter;
      let j = i + 1;
      while (j < lines.length && !isEnd(lines[j])) j++;
      if (j >= lines.length) {
        unpaired = true;
        i = lines.length - 1;
        break;
      }
      pairedHeredocs++;
      i = j;
    }
  }
  // Fix round 3 fallback, independent of the quote state: every `<<` (not `<<<`, not in a plain `$(( … ))`) and every
  // `@'` / `@"` at a line end in the raw text must belong to an opener that was paired, or the line is unsure. A `<<`
  // inside quotes or a body counts too (fail closed: a false unsure only matters on a line with a push or a call).
  const shifts = (raw.replace(/\$\(\([^()'"]*\)\)/g, '').match(/(?<!<)<<(?!<)/g) || []).length;
  const heres = (raw.match(/@['"][ \t]*\r?$/gm) || []).length;
  if (shifts > pairedHeredocs || heres > pairedHeres) unpaired = true;
  // Fix round 4: a quote, `$(` or backtick still open at the end of a text with a heredoc is not followed either.
  if (quote.length && (shifts || heres)) unpaired = true;
  return { text: out.join('\n'), unpaired };
}

/**
 * gh1 (security review, HIGH): the line without its comments, as one shell reads them. An apostrophe in a `#` comment
 * (`# it's`) opened a quote in the reading that only closed on a later line (`ravenseat merge T-1 # '`), so the command
 * between them read as quoted text and was never judged, in Bash and PowerShell alike. A `#` at the start of a word
 * outside quotes runs to the end of the line in both shells; PowerShell also has block comments `<# … #>`, across lines.
 * mode 'posix': a backslash escapes the next character (outside single quotes); 'ps': a backtick does, and `<#` opens a
 * block comment (an unclosed one runs to the end). commandList reads the result as one more reading, so this can only
 * add commands (fail closed): a `#` taken for a comment that is not one leaves the other readings as they were.
 * Friction: none beyond the commands the shell really runs; no setting, it only closes a bypass.
 * @param {string} s @param {'posix'|'ps'} mode
 */
function withoutComments(s, mode) {
  const esc = mode === 'ps' ? '`' : '\\';
  const wordStart = mode === 'ps' ? /[\s;&|(){}]/ : /[\s;&|()<>]/;
  let out = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      out += c;
      if (c === "'") quote = null;
      continue;
    }
    if (c === esc && i + 1 < s.length) {
      out += c + s[++i];
      continue;
    }
    if (quote === '"') {
      out += c;
      if (c === '"') quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      out += c;
      continue;
    }
    if (mode === 'ps' && c === '<' && s[i + 1] === '#') {
      const end = s.indexOf('#>', i + 2);
      out += ' ';
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (c === '#' && (i === 0 || wordStart.test(s[i - 1]))) {
      while (i + 1 < s.length && s[i + 1] !== '\n' && s[i + 1] !== '\r') i++;
      continue;
    }
    out += c;
  }
  return out;
}

/**
 * pg2 R2 (04.12): in PowerShell a statement that starts with a variable (`$n`, `$_.databaseId`, `$id=$null`) or with a
 * double-quoted string (`"$($_.x) …"`) is an expression: PowerShell prints its value and runs nothing; a variable runs
 * only through `&`, `.` or Invoke-Expression, and `$g push origin x` is a parse error. Read as a built command word it
 * gave 3 false asks in the main session's replay. Only the statement's first word at the start of its segment counts:
 * after `&` (afterAmp), `.` (a prefix word, i0 > 0) or a pipe it stays unread; `$x=git …` stays unread (the right side
 * runs); a method call (`$p.Start()`, the segment ends at `(`: openParen) stays unread, and a line that builds code
 * from text (PS_BUILDS_CODE) is read strictly as a whole. Bash, `pwsh -c` text and eval text are read strictly (no
 * opts there). Checked against `& $c push`, `. $c push`, `iex $c`, `$c | iex`, `[scriptblock]`, `$p.Start()`.
 * pg2 fix round 1 (H1): the WHOLE segment must be the expression: a variable (`$v`, `$v.p`, `$v[0]`), a plain `=` of a
 * literal (a number, a quoted string without `$(`, $true/$false/$null), or one double-quoted string. Any other shape
 * (`$x += git …`, `$x[0] = …`, `$x.y = …`, `$ok -and …`, `$x + …`, `$g push …`) is read strictly, since the review
 * showed an operator after the variable can run a command on its right side.
 */
// pg2 fix round 2: `&{$g} push` and `.{…}` invoke a script block, so the variable inside is a command word.
const PS_BUILDS_CODE = /scriptblock|\.invoke|invokescript|invokecommand|newscriptblock|scriptproperty|scriptmethod|add-type|\$executioncontext|[&.]\s*\{/i;
const PS_LONE_VARIABLE = /^\$[A-Za-z_]\w*(?:\[\d+\]|\.[A-Za-z_]\w*)*$/;
const PS_LITERAL_ASSIGNMENT = /^\$[A-Za-z_]\w*\s*=\s*(?:-?\d+(?:\.\d+)?|'[^']*'|"(?:[^"$`]|\$(?!\())*"|\$(?:true|false|null))$/i;
// pg2 fix round 3 (H): no `$(` in the string. innerSubstitutions does not lift a subexpression with parens of its own
// (`"$((git push …))"`, `"$(git push origin ('main'))"`, `"$(if (1) { … })"`), so such a string is read strictly.
const PS_STRING = /^"(?:[^"$]|\$(?!\())*"$/;
// A foreach header over a range or a plain variable (`foreach ($n in 1..12)`): a list that runs a command stays strict.
const PS_FOREACH_HEADER = /^\$[A-Za-z_]\w*\s+in\s+(?:\d+\.\.\d+|\$[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)$/i;
function psExpression(seg) {
  if (seg.afterAmp || seg.afterPipe || seg.openParen) return false;
  const s = seg.text.trim();
  return PS_LONE_VARIABLE.test(s) || PS_LITERAL_ASSIGNMENT.test(s) || PS_STRING.test(s) || PS_FOREACH_HEADER.test(s);
}

/**
 * pg2 fix round 2 (owner decision 04.12, fail closed): has the reading seen every part of the line? The main session's
 * narrowings (the push guard's 40-character window and reader heredocs, the approval ask's segment rule) apply only
 * then; any other line keeps the a23dc05c rule as a whole. Fully read means: nothing unsure but a loop keyword, no
 * command word that is a variable or built, no opaque part (inline -e/-c code, xargs, find -exec …), no shell, eval,
 * Start-Process, xargs, source or call operator word anywhere in the text (a pipe into sh, `cmd /c`, `bash -c`,
 * `& $c`, `. ./x`), no interpreter or package runner (node, python, npx …) with a `$` or backtick in its words, and no
 * heredoc but `cat > plain/literal/path <<'X'` with nothing before it on its line but plain commands (no `#`, quote,
 * `$` or backtick) and that path named nowhere else in the line (so it is never run later). Checked against the
 * re-review's probes (rr2 d1-d4): pipes into sh and xargs, Start-Process, cat to `$S/a.sh` then bash, a `#` before a
 * heredoc header, a CLI word in a variable or a file.
 * @param {string} command @param {{ commands: object[], unsure: string[] }} read the line's commandList
 */
const RUNS_TEXT_WORD =
  /(?:^|[\s;&|({`'"\\/@,=])(?:sh|bash|zsh|dash|ksh|fish|pwsh|powershell|cmd|eval|iex|invoke-expression|invoke-command|icm|start-process|saps|start|xargs|parallel|source|exec|nohup|wsl|runas)(?:\.exe)?(?=$|[\s;&|)}`'",])/i;
const CALL_OPERATOR = /(?:^|[;\n|{(]|&&)\s*[.&](?=\s|["'$({])/;
const INTERPRETERS = new Set(['node', 'python', 'python3', 'py', 'bun', 'deno', 'perl', 'ruby', 'php', 'osascript', 'npx', 'pnpx', 'bunx', 'npm', 'pnpm', 'yarn', 'tsx', 'ts-node', 'env', 'sudo', 'doas']);
const LITERAL_CAT_HEREDOC = /^(?:[^#'"`$\n]*?(?:;|&&)\s*)?cat\s*>\s*([\w./:\\-]+)\s*<<-?\s*(['"])[A-Za-z_][\w-]*\2\s*$/;
/**
 * pg2 fix round 3 (M, fail closed): also no pipe into an interpreter (`| node`, `| python` …, which run stdin), no
 * here-string (`<<<`), no awk with system(, getline or a pipe in its program, no `.` or source at all (a glob or
 * another case reached the written script), and no glob in a command word; with a written heredoc, no path as a command
 * word and its path named nowhere else in any case.
 */
const STDIN_RUNNERS = new Set([...INTERPRETERS, 'awk', 'gawk', 'mawk', 'nawk', 'osascript', 'jshell', 'irb', 'lua', 'Rscript', 'R', 'tclsh', 'wish', 'expect', 'ssh', 'at', 'batch', 'crontab']);
const AWK = new Set(['awk', 'gawk', 'mawk', 'nawk']);
const DOT_SOURCE = /(?:^|[\s;&|({])\.\s+\S/;
// pg2 fix round 3 (M, item 3): a name that runs other text later in the line. An alias carries the CLI word or a push
// into another segment (`alias m='ravenseat merge 3'` then `m --allow-guard`, `Set-Alias m ravenseat; m merge 3 …`),
// and a function or a trap body runs when called or on exit.
const DEFINES_COMMAND = /(?:^|[\s;&|({`'"])(?:alias|unalias|set-alias|new-alias|sal|nal|function|filter|trap|declare\s+-f|typeset\s+-f)(?=$|[\s;&|(){}`'"])|^\s*[A-Za-z_][\w-]*\s*\(\s*\)/im;

/**
 * A line whose quotes begin and end at the same place in bash and in PowerShell: no `$`, backtick, bracket or `,` outside single
 * quotes, one quoted text at the end of a word, and in it nothing Windows PowerShell passes on as more words (`"`, `\\`, empty).
 */
const SAME_QUOTES = /^(?:'(?:[^'"\\\r\n]|\\[^'"\\\r\n])+'(?=[\s;|&]|$)|"(?:[^"$`\\\r\n]|\\[^"$`\\\r\n])+"(?=[\s;|&]|$)|\\(?=[\w.])|&&|[^'"\\`$#(){}<>@%&,\r\n])*$/;
/** Output that goes nowhere, and a text file at the end of the line: never a script or a profile a shell runs later. */
const DROPPED_OUTPUT = /(?<=\s)2>(?:&1|[ \t]*(?:\/dev\/null|\$null))(?=[\s;|]|$)|(?<=\s)>>?[ \t]*(?:[\w./\\:-]*\w\.(?:txt|log|md)|\/dev\/null|\$null)[ \t]*$/gi;
const SEARCH_CALL = /^(?:[ef]?grep|rg|git (?:-C \S+ |--no-pager )*(?:grep|log))(?= |$)/;
const PLAIN_READERS = new Set([...SEARCH_READERS, 'select-object', 'select', 'measure-object', 'out-string']);
/** Only short flags and numbers: no file, and no sort -o or --compress-program. */
const PLAIN_READER_ARG = /^(?:-[A-Za-np-z\d]+|\d+)$/;

/**
 * The line without the quoted patterns of its searches, when it holds nothing but plain searches and readers of their output; any
 * other line as it is. For fullyRead, which does not know the shell, so stricter than withoutSearchText: both must read it alike.
 */
function withoutPlainSearchText(line) {
  const bare = line.replace(DROPPED_OUTPUT, (m) => ' '.repeat(m.length)); // the same length: the words keep their places
  if (!SAME_QUOTES.test(bare) || /[\u2018-\u201f]/.test(line)) return line;
  const { segments, sure } = bashSegments(bare);
  if (!sure) return line;
  const found = [];
  for (const { words } of segments) {
    const name = words[0]?.raw.toLowerCase();
    if (name === 'select-string' || name === 'sls') found.push(...words.filter((w) => w.tail === 0));
    else if (SEARCH_CALL.test(words.map((w) => w.raw).join(' '))) {
      const patterns = searchPatterns(words);
      if (!patterns) return line;
      found.push(...patterns);
    } else if (!PLAIN_READERS.has(name) || !words.slice(1).every((w) => PLAIN_READER_ARG.test(w.raw))) return line;
  }
  return withoutWords(line, found);
}

function fullyRead(command, read) {
  const s = String(command || '');
  if (read.unsure.some((x) => !/^a shell keyword the reading does not follow /.test(x))) return false;
  if (read.commands.some((c) => c.opaque || c.built)) return false;
  if (RUNS_TEXT_WORD.test(s) || CALL_OPERATOR.test(s) || DOT_SOURCE.test(s) || /<<</.test(s)) return false;
  if (DEFINES_COMMAND.test(s) && DEFINES_COMMAND.test(withoutPlainSearchText(s))) return false;
  if (read.commands.some((c) => INTERPRETERS.has(c.word) && c.t.slice(c.i0 + 1).some((x) => /[$`]/.test(x)))) return false;
  if (read.commands.some((c) => c.afterPipe && STDIN_RUNNERS.has(c.word))) return false;
  if (read.commands.some((c) => AWK.has(c.word) && c.t.slice(c.i0 + 1).some((x) => /system\s*\(|getline|\|/.test(x)))) return false;
  if (read.commands.some((c) => /[*?[\]{}]/.test(c.t[c.i0]))) return false;
  let written = false;
  for (const line of s.split(/\r?\n/)) {
    if (!/(?:^|[^<])<<(?!<)/.test(line)) continue;
    const m = LITERAL_CAT_HEREDOC.exec(line);
    if (!m || s.toLowerCase().split(m[1].toLowerCase()).length !== 2) return false;
    written = true;
  }
  if (written && read.commands.some((c) => /[/\\]/.test(c.t[c.i0]) || /[*?[\]]/.test(c.t.slice(c.i0 + 1).join(' ')))) return false;
  return true;
}

/**
 * The line as PowerShell reads its backtick escapes (rest5 fix round 2): outside single quotes a backtick and the next
 * character become that character, so `` g`it `` is git, and an escaped quote (`` `" ``, `` `' ``) is a literal that
 * never opens or closes a string, so it is dropped. A backtick before a newline joins the lines. Single-quoted text is
 * literal in PowerShell and stays as written.
 * @param {string} s
 */
function powershellEscapes(s) {
  let out = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      out += c;
      if (c === "'") quote = null;
      continue;
    }
    if (c === '`' && i + 1 < s.length) {
      const d = s[++i];
      if (d === '\r' && s[i + 1] === '\n') i++;
      out += d === '\n' || d === '\r' ? ' ' : d === '"' || d === "'" ? '' : d;
      continue;
    }
    if (c === '"' || c === "'") quote = quote === c ? null : quote ?? c;
    out += c;
  }
  return out;
}

/**
 * EXT-GUARDS-1: the line without each backslash and line break inside double quotes, as bash joins them before it reads the
 * text (`"$\<newline>(…)"` runs a command). Outside quotes segments() joins them; in single quotes they stay.
 */
const joinQuotedLines = (s) =>
  s.includes('\\\n') ? s.replace(/\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*"?/g, (m) => (m[0] === '"' ? m.replace(/\\([\s\S])/g, (e, c) => (c === '\n' ? '' : e)) : m)) : s;

/**
 * EXT-GUARDS-1: liftSubstitutions as bash nests: every `$( … )` and backtick text, also inside double quotes and inside another
 * one, goes to inners, and SUBSTITUTION_WORD stands in its place. A quote inside `$( … )` is that command's own, so it never
 * ends the quote around it. A backslash and a line break go, as in bash; comments go too. One left open counts to the end.
 */
function liftNested(s) {
  const inners = [];
  const open = [{ end: '', text: '' }]; // the parts the reading is in, the innermost last; runs: a command of its own
  let last = '';
  const put = (t) => {
    open.findLast((x) => x.runs || !x.end).text += t;
    last = t.at(-1);
  };
  const close = () => {
    const part = open.pop();
    if (!part.runs) return;
    // `$(( … ))` is arithmetic, as in innerSubstitutions.
    if (!(part.text.startsWith('(') && closingParen(part.text, 0) === part.text.length - 1)) inners.push(part.text);
    put(SUBSTITUTION_WORD);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const top = open.at(-1);
    if (c === '\\') {
      i++;
      if (s[i] !== '\n') put(c + (s[i] ?? ''));
    } else if (c === top.end && !top.depth) {
      if (!top.runs) put(c);
      close();
    } else if (c === '$' && s[i + 1] === '(') {
      open.push({ end: ')', text: '', runs: true, depth: 0 });
      last = s[++i];
    } else if (c === '`') {
      open.push({ end: '`', text: '', runs: true });
      last = c;
    } else if (c === '"' || (c === '$' && s[i + 1] === '{')) {
      put(c === '"' ? c : c + s[++i]);
      open.push({ end: c === '"' ? '"' : '}', plain: c === '"' || top.plain });
    } else if (top.plain) put(c); // in double quotes the rest is text
    else if (c === "'") {
      const quoted = (last === '$' ? /'(?:[^'\\]|\\[\s\S])*'?/y : /'[^']*'?/y);
      quoted.lastIndex = i;
      const [text] = quoted.exec(s);
      put(text);
      i += text.length - 1;
    } else if (c === '#' && (!last || /[\s;&|()<>`]/.test(last))) {
      while (i + 1 < s.length && s[i + 1] !== '\n') i++;
    } else {
      if (top.end === ')') top.depth += c === '(' ? 1 : c === ')' ? -1 : 0;
      put(c);
    }
  }
  while (open.length > 1) close();
  return { text: open[0].text, inners };
}

/** One reading of commandList, with or without backslash escapes. rc.inners: commands lifted out of the line before (liftNested). */
function readCommands(line, depth, escapes, ps = false, rc = {}) {
  const command = escapes ? joinQuotedLines(line) : line;
  // commands: a nested text's commands once per place (commandList onePerPlace); all: one entry per reading.
  const out = { commands: [], unsure: [], all: [] };
  const root = rc.root ?? command;
  if (hasBraceList(withoutWrittenHeredocs(command), escapes)) out.unsure.push('a brace list the shell expands');
  // pg3 fix round 1 (M6): a type cast to the Process class (`([type]'Diagnostics.Process')::Start(…)`) is cut apart by
  // the segments, so the line text is checked.
  if (PROCESS_CAST.test(command)) out.unsure.push('.NET Process start runs a command built at run time');
  // keepPs: a substitution's text is PowerShell too; the text of eval, a shell or a runner is read strictly.
  // gh1 fix round 2 (item 2): a command read inside another one (`bash -c "…"`, `$( … )`, eval) is marked nested, so
  // it never stands in for a top-level line (lib/pushGuard.js lostCalls); the heavy runner's command is top level.
  // GUARD-CMD-TEXT-1: given marks a command read from the text a queue call is given (givenCommand).
  const nested = (text, keepPs = false, fresh = false, top = false, given = false) => {
    if (depth >= MAX_DEPTH) {
      out.unsure.push(`nested more than ${MAX_DEPTH} levels`);
      return;
    }
    const r = commandList(text, depth + 1, { powershell: ps && keepPs, root, fresh });
    if (!top) for (const c of r.all) c.nested = true;
    if (given) for (const c of r.all) c.given = true;
    out.commands.push(...r.commands);
    out.all.push(...r.all);
    out.unsure.push(...r.unsure);
  };
  // GUARD-CMD-TEXT-1: on Windows cmd.exe runs the given text, where ' is an ordinary character and ^ escapes the next one, so
  // it is also read without them.
  const readGiven = (given) => {
    if (given) for (const text of new Set([given, given.replace(/['^]/g, '')])) nested(text, false, false, false, true);
  };
  const lifted = liftSubstitutions(withoutWrittenHeredocs(command), escapes);
  for (const inner of [...lifted.inners, ...(rc.inners ?? [])]) if (inner.trim()) nested(inner, true);
  for (const seg of segments(lifted.text, escapes)) {
    const t = stripRedirects(tokens(seg.text, escapes));
    // Before the command word is found: a segment that is only an assignment (`export GIT_EDITOR=…`) has none.
    const env = execEnvAssignment(t);
    if (env) out.unsure.push(env);
    const i0 = firstWordIndex(t);
    // $( ) and backticks inside double quotes run too (outside quotes segments() has already split them off); a
    // single-quoted word is literal in bash, so it is skipped.
    // pg3: a double-quoted string after `name=` (`x="$( … )"`, `--message="$( … )"`) is one word, so its substitution
    // is read whole, and a segment that is only an assignment (no command word) has its `$( … )` read too (not its
    // backticks: markdown in a Python heredoc's string is no command, and a replay showed such false reads).
    // fresh (pg3 fix round 1): a `$( … )` the a23dc05c reading did not read (it took only words cut on spaces, with no
    // parens inside, and skipped an assignment-only segment).
    const quotedSubstitutions = (backticks = true, assignmentOnly = false) => {
      const old = new Set();
      if (!assignmentOnly)
        for (const raw of seg.text.match(/"[^"]*"|'[^']*'|\S+/g) || [])
          if (!raw.startsWith("'")) for (const m of raw.matchAll(/\$\(([^()]*)\)/g)) old.add(m[1]);
      for (const raw of seg.text.match(/(?:[\w-]+=)?"[^"]*"|'[^']*'|\S+/g) || [])
        if (!raw.startsWith("'"))
          for (const s of innerSubstitutions(raw, backticks)) nested(s, true, !old.has(s) && !raw.includes('`' + s + '`'));
    };
    if (i0 >= t.length) {
      quotedSubstitutions(false, true);
      continue;
    }
    // A shell keyword whose words are no command the reading follows (`for x in …`, `select …`): unread.
    if (UNREAD_KEYWORDS.has(t[i0]) && t.length > i0 + 1) {
      out.unsure.push(`a shell keyword the reading does not follow (${t[i0]})`);
      continue;
    }
    quotedSubstitutions();
    // pg3: PowerShell's exit status compared with a number (`"$(if ($LASTEXITCODE -eq 0) {…})"`) runs nothing. Fix
    // round 1 (H1): only in text the a23dc05c reading never read (rc.fresh, so no earlier answer gets weaker), only as
    // the whole statement `$LASTEXITCODE -eq <number>`, and never when the line sets that name (in bash it is an
    // ordinary variable: `LASTEXITCODE=xargs; $LASTEXITCODE -eq git push …`).
    if (
      rc.fresh &&
      t.length === i0 + 3 &&
      /^\$(\?|lastexitcode)$/i.test(t[i0]) &&
      /^-(eq|ne|gt|ge|lt|le)$/i.test(t[i0 + 1]) &&
      /^-?\d+$/.test(t[i0 + 2]) &&
      (root.match(/lastexitcode/gi) || []).length === (root.match(/\$lastexitcode/gi) || []).length
    )
      continue;
    // pg2 R2: a PowerShell expression statement runs nothing (psExpression); its substitutions were read just above.
    if (ps && psExpression(seg)) continue;
    let inner = innerCommand(t, i0, seg.afterPipe);
    if (inner && inner.text != null) {
      nested(inner.text, false, false, queueCall(t, i0)?.name === 'heavy');
      readGiven(givenBehind(inner.words));
      // pg3 fix round 2: a script or stdin path before the here-string or -c text (`bash a.sh <<< '…'`) stays
      // unread too, under the same written-on-the-line rule as below.
      const a = inner.also;
      if (a && (a.script == null || scriptWrittenHere(root, a.script))) out.unsure.push(a.opaque);
      continue;
    }
    // pg3 fix round 1 (H4): a script file is opaque only when the line itself writes it (its name appears again, as in
    // `cat > a.sh <<'EOF' … bash a.sh`), or its path is built or a glob. `bash scripts/build.sh && git commit -m "… push
    // …"` and `. ./env.sh` are ordinary lines, unread at a23dc05c neither. A script written by an earlier command line
    // is not seen (Residual risk).
    if (inner?.script != null && !scriptWrittenHere(root, inner.script)) inner = null;
    // pg3: a heredoc into an interpreter (`node - <<'EOF'`, `python3 - <<EOF`, ssh, awk …) is code the reading cannot
    // follow, as inline -e/-c code is: an env var or argv can carry git or the push into it (`C='git push …' node -`).
    // Friction: such a line now asks (main session) or is denied (agents) when it also has git and the push word, or
    // the CLI word and an override token, anywhere in it; a heredoc into node with neither stays free.
    const word = commandWord(t[i0]);
    const heredocCode = !inner?.opaque && STDIN_RUNNERS.has(word) && HEREDOC_INTO.test(seg.text);
    // pg3 fix round 1 (M5): a here-string into an interpreter (`node - <<< "…"`) and a pipe into one that reads its
    // code from stdin (`cat <<'EOF' | node -`: no script argument but `-`) are code too.
    const hereString = !inner?.opaque && !heredocCode && STDIN_RUNNERS.has(word) && /<<</.test(seg.text.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, ' '));
    const pipedCode =
      !inner?.opaque && seg.afterPipe && CODE_FROM_STDIN.has(word) && t.slice(i0 + 1).every((x) => x === '-' || x.startsWith('-'));
    // built: the command word is only known at run time (a variable or substitution in it), see isBuiltWord.
    const entry = {
      t,
      i0,
      word,
      afterPipe: seg.afterPipe,
      opaque:
        inner?.opaque ??
        (heredocCode
          ? `a heredoc into ${t[i0]} runs its text as code`
          : hereString
            ? `a here-string into ${t[i0]} runs its text as code`
            : pipedCode
              ? `a pipe into ${t[i0]} runs its input as code`
              : null),
      built: isBuiltWord(t[i0]),
    };
    out.commands.push(entry);
    out.all.push(entry);
    readGiven(givenCommand(t, i0)); // after the call, so a `cd` in the text never moves the call itself
  }
  return out;
}

// ---- git ------------------------------------------------------------------------------------------------------------

/** git's global options that take a separate value. */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--list-cmds', '--attr-source']);

/**
 * The git subcommand and its arguments, after the global options, with inline aliases expanded
 * (`git -c alias.p=push p -f` gives sub "push", args ["-f"]). `git-push` / `git-send-pack` as a program count too.
 * Returns null when this is not git, else { sub, args, shell?, aliasFromEnv? }:
 *   shell         the command line of a shell alias (`-c alias.x=!…`), to be read as a command of its own;
 *   aliasFromEnv  the subcommand is an alias whose value comes from an environment variable (--config-env), unseen.
 * @param {string[]} t @param {number} i0
 */
function gitInvocation(t, i0) {
  const w = commandWord(t[i0]);
  const dashed = /^git-([a-z-]+)$/.exec(w);
  if (dashed) return { sub: dashed[1], args: t.slice(i0 + 1) };
  if (w !== 'git') return null;
  const aliases = new Map();
  const fromEnv = new Set();
  const record = (kv, env) => {
    const m = /^alias\.([^=]+)=(.*)$/is.exec(String(kv || ''));
    if (!m) return;
    if (env) fromEnv.add(m[1].toLowerCase());
    else aliases.set(m[1].toLowerCase(), m[2]);
  };
  let i = i0 + 1;
  while (i < t.length && t[i].startsWith('-')) {
    const o = t[i];
    if (o === '-c') record(t[i + 1], false);
    else if (o === '--config-env') record(t[i + 1], true);
    else if (o.startsWith('--config-env=')) record(o.slice('--config-env='.length), true);
    if (GIT_VALUE_OPTIONS.has(o)) i += 2;
    else i++;
  }
  if (i >= t.length) return null;
  let sub = t[i].replace(/\\/g, ''); // `git pu\sh` is push; a subcommand is never a path
  let args = t.slice(i + 1);
  for (let n = 0; n < 8; n++) {
    const key = sub.toLowerCase();
    if (fromEnv.has(key)) return { sub, args, aliasFromEnv: true };
    if (!aliases.has(key)) break;
    const v = aliases.get(key).trim();
    if (v.startsWith('!')) return { sub, args, shell: [v.slice(1), ...args].join(' ') };
    const vt = tokens(v);
    if (!vt.length) break;
    aliases.delete(key); // git never expands an alias into itself
    sub = vt[0];
    args = [...vt.slice(1), ...args];
  }
  return { sub, args };
}

/**
 * git's own subcommands (porcelain, plumbing and the usual helpers). For a queue agent any other subcommand is an
 * alias from the repo config (or a typo): the guard cannot see what it expands to, so it is denied.
 */
const GIT_SUBCOMMANDS = new Set(
  (
    'add am annotate apply archive bisect blame branch bundle cat-file check-attr check-ignore check-mailmap ' +
    'check-ref-format checkout checkout-index cherry cherry-pick citool clean clone column commit commit-graph ' +
    'commit-tree config count-objects credential describe diff diff-files diff-index diff-tree difftool fetch ' +
    'fetch-pack filter-branch fmt-merge-msg for-each-ref for-each-repo format-patch fsck gc get-tar-commit-id grep ' +
    'gui hash-object help hook index-pack init init-db instaweb interpret-trailers lfs log ls-files ls-remote ' +
    'ls-tree mailinfo mailsplit maintenance merge merge-base merge-file merge-index merge-one-file merge-tree ' +
    'mergetool mktag mktree multi-pack-index mv name-rev notes pack-objects pack-redundant pack-refs patch-id ' +
    'prune prune-packed pull push range-diff read-tree rebase receive-pack reflog refs remote repack replace ' +
    'request-pull rerere reset restore rev-list rev-parse revert rm send-email send-pack shortlog show ' +
    'show-branch show-index show-ref sparse-checkout stage stash status stripspace submodule subtree switch ' +
    'symbolic-ref tag unpack-file unpack-objects update-index update-ref update-server-info upload-archive ' +
    'upload-pack var verify-commit verify-pack verify-tag version whatchanged worktree write-tree'
  ).split(' '),
);

/**
 * The backstop for queue agents (rest5 fix round 2, point 0): does the line hold a git word with the push verb in the
 * subcommand position, whatever wraps it? Defence in depth beside the precise reading above: it does not follow any
 * shell, it only drops what hides a word (quotes, a backslash, a PowerShell backtick, a cmd caret) and looks at the
 * words. A git word is `git`, `git.exe` or a path ending in one of them (also written `g\it`, `g^it`, `` g`it ``,
 * `g"i"t`); the push verb is push or send-pack after git's global options (`-C dir`, `-c k=v` …), `git-push` as a
 * program, or `subtree push`. Only that position counts, so `git commit -m "fix push guard"` is no push. A quoted
 * message after -m, -am or --message is dropped first, so `git commit -m "… git push …"` is none either, and so are
 * the quoted words of a program that only prints or searches text (echo, printf, grep, rg without --pre, Write-Output,
 * Select-String): `grep -n "git push" x.js`. A pipe from such a program into a shell is the precise reading's case.
 * The cost is friction for an agent that names a push in any other program's quoted words: it rephrases.
 * @param {string} command
 */
function looksLikePush(command) {
  const s = String(command || '')
    .replace(/(^|\s)(-m|-am|--message)(\s+|=)("[^"]*"|'[^']*')/g, '$1$2$3MSG')
    .replace(
      /(^|[;&|\n(]\s*)(echo|printf|grep|egrep|fgrep|rg|write-output|write-host|select-string|sls)(\s[^;&|\n]*|$)/gi,
      (m, a, b, rest) => (/--pre\b/.test(rest) ? m : a + b + rest.replace(/"[^"]*"|'[^']*'/g, 'TEXT')),
    )
    // A line continuation in bash (\), PowerShell (`) or cmd (^) joins the lines.
    .replace(/[\\`^]\r?\n/g, ' ')
    .replace(/["'`^]/g, '');
  const clean = (w) => w.replace(/\\/g, '').toLowerCase();
  const isGit = (w) => [w.split(/[\\/]/).pop(), w.replace(/\\/g, '')].some((x) => /^git(\.exe|\.cmd)?$/i.test(String(x)));
  const isVerb = (w) => ['push', 'send-pack'].includes(clean(w));
  for (const part of s.split(/[;&|\r\n(){}<>,]+/)) {
    const w = part.split(/\s+/).filter(Boolean);
    for (let k = 0; k < w.length; k++) {
      if (/^git-(push|send-pack)(\.exe)?$/.test(clean(w[k]).split('/').pop())) return true;
      if (!isGit(w[k])) continue;
      let j = k + 1;
      while (j < w.length && w[j].startsWith('-')) j += GIT_VALUE_OPTIONS.has(w[j]) ? 2 : 1;
      if (j >= w.length) continue;
      if (isVerb(w[j])) return true;
      if (clean(w[j]) !== 'subtree') continue;
      const args = w.slice(j + 1);
      const verb = subtreeVerb(args) ?? '';
      // An empty value ("") is no word here, so the walk can pass the verb: then the first plain word counts too.
      if (isVerb(verb) || (!SUBTREE_OTHER.has(clean(verb)) && isVerb(args.find((x) => !x.startsWith('-')) ?? ''))) return true;
    }
  }
  return false;
}

/** The options of git subtree whose value is the next word, also shortened as git allows (`--pre`) or in one word (`-qP`). */
const SUBTREE_VALUE = /^(?:-[hqd]*[Pmb]|--[pmabo][a-z]*)$/;
const SUBTREE_OTHER = new Set(['add', 'merge', 'pull', 'split']);
/**
 * The subcommand of git subtree: the first word that is no option and no option's value (`-P dir push`). Read from left to
 * right, as git does: a value can look like an option (`--annotate -b push`).
 */
function subtreeVerb(args) {
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) i += SUBTREE_VALUE.test(args[i]) ? 2 : 1;
  return args[i];
}

/** Is this git call a push in some form (push, send-pack, `subtree push`)? */
function isGitPush(g) {
  if (!g) return false;
  const sub = String(g.sub).toLowerCase();
  if (sub === 'push' || sub === 'send-pack') return true;
  if (sub === 'subtree') return subtreeVerb(g.args) === 'push';
  return false;
}

const PUSH_TEXT_READERS = new Set([...SEARCH_READERS, 'echo', 'printf', 'write-output', 'write-host', 'select-string', 'sls']);
/** Git itself, or a program that only prints or searches its words (rg --pre runs one). */
const onlyReadsText = (c) => c.word === 'git' || (PUSH_TEXT_READERS.has(c.word) && !c.t.some((x) => /^--pre(=|$)/.test(x)));

/**
 * Does the line run a git push in any form the guards know (a dry run, `-C <path>`, `-c alias.x=push`, inside a wrapper)? A
 * message or a search that only mentions one is none. The one reading of the push guard and of owner-first. The text
 * (looksLikePush) decides unless the line is fully read and every command is git or a known text reader: another program
 * may run its quoted text (`ssh h "git push"`). Behind a program that is not git the push may stand at any word
 * (`winpty git push`).
 */
function isPushLine(command, powershell = false) {
  const read = commandList(command, 0, { powershell });
  const pushAt = (c, i) => isGitPush(gitInvocation(c.t, i));
  if (read.commands.some((c) => pushAt(c, c.i0) || (!gitInvocation(c.t, c.i0) && c.t.some((_, i) => i > c.i0 && pushAt(c, i))))) return true;
  return !(fullyRead(command, read) && read.commands.every(onlyReadsText)) && looksLikePush(command);
}

// ---- the queue's own CLI ----------------------------------------------------------------------------------------------

let scriptNames = null;
/** The orchestrator's scripts (the folder above lib/), without .mjs. Read once; an error gives the fixed core names. */
function orchestratorScripts() {
  if (scriptNames) return scriptNames;
  scriptNames = new Set([...CLI_NAMES, 'queue', 'merge-track', 'gates', 'prepare-track', 'push-check']);
  try {
    for (const f of fs.readdirSync(path.resolve(__dirname, '..')))
      if (f.endsWith('.mjs') && !f.startsWith('hook-')) scriptNames.add(f.slice(0, -'.mjs'.length).toLowerCase());
  } catch {
    // the fixed names only
  }
  return scriptNames;
}

/**
 * node options that take a separate value word (pushGuard.js PRELOAD_OPTS and VALUE_OPTS): queueCall skips the value
 * when it looks for the script. The `--x=value` form is one word and needs no entry.
 */
const NODE_VALUE_OPTS = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader',
  '-C', '--conditions', '--input-type', '--env-file', '--env-file-if-exists', '--title', '--watch-path', '--redirect-warnings', '--report-dir',
  '--diagnostic-dir', '--disable-warning', '--inspect-port', '--cpu-prof-dir', '--heap-prof-dir', '--openssl-config',
]);

/** The short script names ravenseat.mjs knows (lib/cliHelp.js ALIASES). */
const CLI_ALIASES = { board: 'queue-board', takeover: 'queue-takeover' };

/**
 * The words after the CLI name with the command name first. The CLI takes --owner-said and --reading out before it reads the
 * name (cli/context.mjs), so they may stand before it. They are kept, since the rules for an owner call read them: after the
 * command's own words, before the next owner flag (the last one given counts) and before `--` (what heavy runs).
 */
function commandFirst(rest) {
  const { ownerSaidSplit } = require('./approval/ownerSaid.js');
  const at = rest.findIndex((_, i) => ownerSaidSplit(rest.slice(0, i + 1)).args.length > 0);
  if (at <= 0) return rest; // the name is first, or there is none
  const own = rest.slice(at);
  const next = own.findIndex((x) => x === '--' || ownerSaidSplit([x]).args.length === 0);
  const end = next < 0 ? own.length : next;
  return [...own.slice(0, end), ...rest.slice(0, at), ...own.slice(end)];
}

/**
 * A call of the queue's own CLI: `ravenseat <command>`, `node …/ravenseat.mjs <command>`, `node …/queue.mjs <command>` or one of
 * the orchestrator's scripts (`node …/merge-track.mjs …`, `./gates.mjs`). Returns null, or { name, args }:
 * name = the queue command (show, merge …) or the script name (merge-track, gates …), '' for bare `ravenseat` (help);
 * args = the words after it, with owner flags that stood before it (commandFirst).
 * @param {string[]} t @param {number} i0
 */
function queueCall(t, i0) {
  const scripts = orchestratorScripts();
  const scriptOf = (tok) => {
    const m = /(?:^|[\\/])([A-Za-z0-9_-]+)\.mjs$/i.exec(String(tok || ''));
    return m && scripts.has(m[1].toLowerCase()) ? m[1].toLowerCase() : null;
  };
  const w = commandWord(t[i0]);
  let script = null;
  let rest = [];
  if (isCliName(w)) {
    script = w;
    rest = t.slice(i0 + 1);
  } else if (['node', 'bun', 'deno'].includes(w)) {
    let j = i0 + 1;
    // B8-5 (LOCK-GUARD-1 r7 M1): an option with a separate value (`--title x`, `-r ./pre.cjs`) skips its value too, as
    // pushGuard.js scriptFilesOf does, so `node --title x …/queue.mjs question --file q.json` is still a queue call.
    // H6 (review 17.12 21:38): only an option word itself is a syntax check, never the value of a value option
    // (`node --env-file -c queue.mjs set …` runs queue.mjs with -c as the env file).
    let check = false;
    // H6/H11 (review 18.12), fails closed: an option this list does not know may take the next word as its value
    // (`--new-opt v queue.mjs`, `--report-filename x --no-warnings queue.mjs`), so a word after such an option that is
    // no script of ours is read as its value and the options go on after it.
    let unknown = false;
    for (;;) {
      if (j >= t.length) break;
      if (t[j].startsWith('-') || t[j] === 'run') {
        if (t[j] === '--check' || t[j] === '-c') check = true;
        unknown = !NODE_VALUE_OPTS.has(t[j]) && /^--?[^=]+$/.test(t[j]);
        j += NODE_VALUE_OPTS.has(t[j]) ? 2 : 1;
        continue;
      }
      if (unknown && !scriptOf(t[j])) {
        unknown = false;
        j += 1;
        continue;
      }
      break;
    }
    // `node --check` / `node -c` only parses the file, it never runs it: no call (owner 11.12, SLEEPS-1 was stopped
    // syntax-checking queue-board.mjs).
    if (w === 'node' && check) return null;
    script = scriptOf(t[j]);
    rest = t.slice(j + 1);
  } else {
    script = scriptOf(t[i0]);
    rest = t.slice(i0 + 1);
  }
  if (!script) return null;
  const cli = isCliName(script);
  if (cli || script === 'queue') {
    if (cli && rest[0] === 'queue') rest = rest.slice(1);
    rest = commandFirst(rest);
    const first = rest[0] ?? '';
    const name = cli ? (CLI_ALIASES[first] ?? first) : first;
    return { name: name.startsWith('-') ? 'help' : name, args: rest.slice(1) };
  }
  return { name: script, args: rest };
}

/**
 * guards.unreadCommand as one of 'all' | 'agents' | 'off' (owner decision 02.12.2026: agents by default). The old
 * on/off form still reads: true = 'all', false = 'off'. Anything else (missing, a typo) is the default, 'agents', so a
 * broken value never turns the check off.
 */
function unreadMode(v) {
  if (v === true || v === 'all') return 'all';
  if (v === false || v === 'off') return 'off';
  return 'agents';
}

module.exports = {
  unreadMode,
  MAX_DEPTH,
  tokens,
  segments,
  stripRedirects,
  commandWord,
  firstWordIndex,
  isBuiltWord,
  ENCODED_FLAG,
  commandList,
  withoutEditText,
  withoutSearchText,
  withoutInertText,
  withoutComments,
  withoutHeredocBodies,
  HEREDOC_UNPAIRED,
  orchestratorScripts,
  fullyRead,
  gitInvocation,
  isGitPush,
  isPushLine,
  looksLikePush,
  GIT_SUBCOMMANDS,
  queueCall,
  SHELLS,
};
