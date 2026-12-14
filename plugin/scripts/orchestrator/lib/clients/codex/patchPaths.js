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
// CX-INT-1b (review L3): fromShell(command, cwd) reads the patch a shell call runs (`apply_patch <<'EOF'`, which Codex
// applies as a patch), so ./policy.js sends its targets to the write rule; any other form that runs apply_patch is
// refused with a reason, and a line that only names apply_patch (grep apply_patch) is not a patch.
// CX-SEC-1 (audit 12.12, P1): the line is read quote aware (simpleCommands), so `apply_patch<<'EOF'`, `nice -n 5
// apply_patch`, `env -u FOO apply_patch`, `apply_patch.exe`, `$'apply_patch'`, `'apply'_patch` and a patch a shell reads
// from a quoted text or a here-document are seen, while a quoted argument of grep, rg or git (`git commit -m
// "apply_patch fix"`) stays data. `cd - && apply_patch` is refused (cd - goes to $OLDPWD, not to a dir named -).
//
// INERT: nothing calls this outside ./hooks.js, ./policy.js and the tests; no hook is registered (plans/codex-orchestrator-build-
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

/** The names Codex runs a patch under (codex-rs apply-patch: `apply_patch` and the `applypatch` alias). */
const PATCH_COMMANDS = new Set(['apply_patch', 'applypatch']);
/**
 * Words that run a later word as the command. CX-SEC-1 (audit 12.12): after one of them EVERY later word is checked,
 * because their flags take values (`nice -n 5`, `env -u FOO`, `timeout 5`) that a word-by-word skip read as the command.
 */
const RUNNERS = new Set([
  'env', 'exec', 'command', 'sudo', 'doas', 'nohup', 'time', 'xargs', 'nice', 'ionice', 'builtin', 'eval', 'timeout',
  'stdbuf', 'setsid', 'chrt', 'taskset', 'unbuffer', 'busybox',
]);
/**
 * Commands that never run their arguments as code: a quoted argument of theirs is data, so `grep "apply_patch" a.js` and
 * `git commit -m "apply_patch fix"` are not a patch (CX-SEC-1: the old reader split on every quote and denied them).
 * git counts only for a subcommand in GIT_DATA and without `-c`/`--config-env`/`--exec-path`.
 */
const DATA_COMMANDS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'git']);
/**
 * Fix round 1 (review H1): the git subcommands that run nothing from their arguments. Any other (rebase -x, submodule
 * foreach, bisect run, an alias) has its quoted arguments read as commands.
 */
const GIT_DATA = new Set(['commit', 'log', 'grep', 'show', 'diff']);
/** git's global options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix']);

/** The git subcommand of words (words[0] is git): the first word that is no global option or its value. */
function gitSubcommand(words) {
  for (let k = 1; k < words.length; k++) {
    const t = words[k].text;
    if (GIT_VALUE_OPTIONS.has(t)) k++;
    else if (!t.startsWith('-')) return t;
  }
  return null;
}
/** Commands whose output is their argument or stdin: data too, but not when piped on (`echo '...' | bash` runs it). */
const ECHO_COMMANDS = new Set(['echo', 'printf', 'cat', 'tee']);
/** How deep quoted text is read again as a command line (bash -c "sh -c '...'"); deeper counts as a patch (fail closed). */
const MAX_DEPTH = 4;
/**
 * The two forms read: `apply_patch <<'EOF'` and `cd <dir> && apply_patch <<'EOF'`, the body, then the delimiter
 * alone on its last line. The dir is a plain word or single- or double-quoted without shell expansion; a dir that starts
 * with `-` is an option (`cd -` goes to $OLDPWD), so that form is refused (CX-SEC-1).
 */
const SHELL_PATCH =
  /^\s*(?:cd\s+(?:'([^']+)'|"([^"$`\\]+)"|([^\s'"$`\\;&|<>()~*?[\]{}-][^\s'"$`\\;&|<>()~*?[\]{}]*))\s*&&\s*)?(?:apply_patch|applypatch)\s*<<\s*(['"]?)(\w+)\4[ \t]*\n([\s\S]*?)\n\5[ \t]*\n?$/;

/**
 * The simple commands of a shell line, each a list of words ({ text, quoted, subst }) and redirections ({ redir }).
 * CX-SEC-1: quote aware, so a quoted argument stays one word of its command; `;`, `&`, `|`, parentheses, braces, a
 * backtick, `$(` and a line break outside quotes start a new command; a backslash escapes the next character; `$'...'`
 * is an ANSI-C quote; the body of a here-document is skipped as the shell skips it (a `'` there opens no quote). A
 * double-quoted `$(` or backtick marks the word `subst` (the shell runs it). A command list is marked `piped` when its
 * output is read on (`|`, `$(...)`, backticks, `<(...)`, `>(...)`) and `writes` when its stdout goes to a file.
 * Not a full shell parser (no variable, alias or glob expansion, and a script file run on a LATER line or call is not
 * seen): the caller treats what it cannot place as a patch.
 */
function simpleCommands(line) {
  const commands = [];
  let items = [];
  let word = null;
  const heredocs = [];
  let wantTag = null;
  // `raw` is the word as written: PowerShell (Codex on Windows) reads C:\tools\apply_patch.exe as a path, bash as escapes.
  const startWord = () => (word ??= { text: '', quoted: false, subst: false, start: i });
  const endWord = () => {
    if (!word) return;
    word.raw = line.slice(word.start, i);
    if (wantTag) {
      heredocs.push({ tag: word.text, strip: wantTag === '<<-', expands: !word.quoted, owner: items });
      wantTag = null;
    } else items.push(word);
    word = null;
  };
  // Fix round 1 (review H1): the output of a command inside `$(...)`, `<(...)`, `>(...)` or backticks is read by
  // something else (bash <(echo ...), bash -c "$(echo ...)"), so such a command is marked `piped` like `echo ... | sh`.
  const open = [];
  let inTick = false;
  const outputRead = () => inTick || open.includes('output');
  const endCommand = () => {
    endWord();
    if (items.length) commands.push(items);
    items = [];
    items.piped = outputRead();
  };
  let i = 0;
  items.piped = false;
  while (i < line.length) {
    const c = line[i];
    if (c === '\n') {
      endCommand();
      i++;
      // The bodies of the here-documents opened on this line, up to each delimiter line: the body is the stdin of the
      // command that opened it (bash <<'EOF' runs it), so it is kept as one quoted word of that command; an unquoted
      // delimiter lets the shell run `$(...)` and backticks in the body, so such a body is substituted text too.
      for (const { tag, strip, expands, owner } of heredocs.splice(0)) {
        const body = [];
        while (i < line.length) {
          const end = line.indexOf('\n', i);
          const raw = line.slice(i, end < 0 ? line.length : end);
          i = end < 0 ? line.length : end + 1;
          if ((strip ? raw.replace(/^\t+/, '') : raw) === tag) break;
          body.push(raw);
        }
        const text = body.join('\n');
        owner.push({ text, quoted: true, subst: expands && /\$\(|`/.test(text) });
      }
      continue;
    }
    if (/\s/.test(c)) {
      endWord();
      i++;
      continue;
    }
    if (c === '$' && line[i + 1] === '(') {
      open.push('output');
      endCommand();
      i += 2;
      continue;
    }
    if (/[;&|(){}`]/.test(c)) {
      // A single `|` (or `|&`) sends the output to the next command; `||` does not.
      if (c === '|' && line[i + 1] !== '|' && line[i - 1] !== '|') items.piped = true;
      const last = items.at(-1);
      if (c === '(' && !word && last?.redir && (last.redir === '<' || last.redir === '>') && /[<>]/.test(line[i - 1])) {
        // Process substitution: `>(sh)` reads the output of this command, `<(...)` gives its output to this command.
        items.pop();
        if (last.redir === '>') items.piped = true;
        open.push('output');
      } else if (c === '(') open.push('group');
      else if (c === ')') open.pop();
      else if (c === '`') inTick = !inTick;
      endCommand();
      i++;
      continue;
    }
    // A redirection operator, with an fd number in front when it starts a word (2>, 1>>).
    const redir = word ? null : /^\d*(?:<<<|<<-|<<|<>|<&|>&|>>|>\||<|>)/.exec(line.slice(i));
    if (redir || c === '<' || c === '>') {
      const op = redir ? redir[0] : /^(?:<<<|<<-|<<|<>|<&|>&|>>|>\||<|>)/.exec(line.slice(i))[0];
      endWord();
      const bare = op.replace(/^\d+/, '');
      items.push({ redir: bare });
      // Review L2: stdout written to a file (> x.sh), which a later command on the line can run.
      if (['>', '>>', '>|'].includes(bare) && /^1?$/.test(op.slice(0, op.length - bare.length))) items.writes = true;
      if (bare === '<<' || bare === '<<-') wantTag = bare;
      i += op.length;
      continue;
    }
    if (c === '\\') {
      // A backslash before a line break joins the lines (no character); before anything else it is that character.
      if (line[i + 1] !== '\n') startWord().text += line[i + 1] ?? '';
      i += 2;
      continue;
    }
    if (c === "'" || (c === '$' && line[i + 1] === "'")) {
      const ansi = c === '$';
      const w = startWord();
      w.quoted = true;
      i += ansi ? 2 : 1;
      while (i < line.length && line[i] !== "'") {
        if (ansi && line[i] === '\\' && i + 1 < line.length) {
          w.text += line[i + 1];
          i += 2;
        } else w.text += line[i++];
      }
      i++;
      continue;
    }
    if (c === '"' || (c === '$' && line[i + 1] === '"')) {
      const w = startWord();
      w.quoted = true;
      i += c === '$' ? 2 : 1;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && /["\\$`\n]/.test(line[i + 1] ?? '')) {
          w.text += line[i + 1];
          i += 2;
          continue;
        }
        if (line[i] === '`' || (line[i] === '$' && line[i + 1] === '(')) w.subst = true;
        w.text += line[i++];
      }
      i++;
      continue;
    }
    startWord().text += c;
    i++;
  }
  endCommand();
  return commands;
}

/** The program a word names: its base name, without case and without a Windows program suffix (apply_patch.exe). */
function programName(text) {
  return text
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|com)$/, '');
}

/** True when the word names one of the programs in names, read as bash reads it or as written (PowerShell). */
function names(word, set) {
  return set.has(programName(word.text ?? '')) || set.has(programName(word.raw ?? ''));
}

/**
 * True when one command in the shell line runs apply_patch: by name, by path, as apply_patch.exe, after env, nice,
 * xargs and the like, or inside quoted text a command runs (bash -c "..."), or inside a `$(...)`. A quoted argument of a
 * DATA_COMMANDS command is data, unless the shell would substitute inside it.
 */
function runsPatch(line, depth = 0) {
  if (depth > MAX_DEPTH) return true;
  const commands = simpleCommands(line);
  return commands.some((items) => {
    let index = 0;
    let runner = false;
    // Skip environment assignments, `!`, redirections with their targets, and runner words.
    while (index < items.length) {
      const item = items[index];
      // A here-document's delimiter is not a word of the command (simpleCommands keeps it apart); other targets are.
      if (item.redir) index += item.redir === '<<' || item.redir === '<<-' ? 1 : 2;
      else if (/^\w+=/.test(item.text) || item.text === '!') index++;
      else if (names(item, RUNNERS)) {
        runner = true;
        index++;
      } else break;
    }
    const words = items.slice(index).filter((item) => !item.redir);
    if (!words.length) return false;
    const name = programName(words[0].text);
    if (names(words[0], PATCH_COMMANDS)) return true;
    if (runner && words.some((w) => names(w, PATCH_COMMANDS))) return true;
    // git -c can define an alias that runs a shell command (alias.x='!apply_patch'), --exec-path picks the programs git
    // runs: there any mention counts.
    const gitConfig =
      name === 'git' && words.some((w) => w.text === '-c' || /^--(?:config-env|exec-path)/.test(w.text));
    if (gitConfig && words.some((w) => /apply_?patch/i.test(w.text))) return true;
    // Output that is read on (a pipe, $(...), a process substitution) or written to a file while another command on the
    // line can run it (cat <<'EOF' > x.sh ... sh x.sh, review L2) is not data.
    const outputRuns = items.piped || ((items.writes || name === 'tee') && commands.length > 1);
    const data =
      (DATA_COMMANDS.has(name) && (name !== 'git' || (GIT_DATA.has(gitSubcommand(words)) && !outputRuns))) ||
      (ECHO_COMMANDS.has(name) && !outputRuns);
    return words
      .slice(1)
      .some((w) => (w.subst || (w.quoted && !data)) && runsPatch(w.text, depth + 1));
  });
}

/**
 * The patch a shell command runs. CX-INT-1b (review L3): Codex runs `apply_patch <<'EOF'` from the shell tool as a
 * patch, so its targets must reach the write rule as an apply_patch call's do, not the shell rule.
 * @param {string} command the shell command line
 * @param {string} cwd the absolute working directory of the call
 * @returns {null | { paths: string[] } | { refused: string }} null when no command in the line runs apply_patch;
 *   the targets of the forms SHELL_PATCH reads; refused (with a reason) for any other form or an unreadable patch
 */
function fromShell(command, cwd) {
  if (typeof command !== 'string' || !runsPatch(command)) return null;
  const normalized = command.replace(/\r\n/g, '\n');
  const match = SHELL_PATCH.exec(normalized);
  if (!match)
    return { refused: "apply_patch through the shell is read only as apply_patch <<'EOF' (optionally after cd <dir> &&)" };
  const [, singleDir, doubleDir, bareDir, tagQuote, , body] = match;
  // Without a quoted delimiter the shell expands $, backtick and backslash in the body: the file written may differ.
  if (!tagQuote && /[$`\\]/.test(body)) return { refused: 'apply_patch with an unquoted heredoc that the shell would expand' };
  try {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('Absolute cwd required');
    const dir = singleDir ?? doubleDir ?? bareDir;
    return { paths: targets(body, dir ? path.resolve(cwd, dir) : cwd) };
  } catch {
    return { refused: 'apply_patch through the shell with a patch the reader cannot follow' };
  }
}

module.exports = { targets, fromShell };
