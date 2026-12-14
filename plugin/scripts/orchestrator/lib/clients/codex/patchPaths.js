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
// applies as a patch), so ./policy.js sends its targets to the write rule.
// CX-SEC-1 fix round 2 (owner decision 14.12, fail closed): a shell line that NAMES apply_patch (or applypatch) anywhere
// is an apply_patch attempt: quoted, escaped, in an env assignment, a redirect target, a $(...), a heredoc body, a git
// option, after any runner. The plain form is read by its paths; every other line that names it is refused, except two
// narrow cases: (1) the pattern argument of grep, rg, git grep (without -O), findstr or Select-String on a line with no
// pipe into a shell, and (2) the -m/--message value of a `git commit` that is the only command on the line. An exempt
// word has no substitution, backslash, line break or curly quote (U+2018 to U+201E, which PowerShell reads as quote
// marks), and a line that defines a function or alias or sets PATH keeps no exception. Names built at run time (a
// variable, command output, a script written earlier) and names a shell expands (brace expansion apply_pa{t,}ch, a
// glob apply_pat?h) are not text and are not seen: this is a text rule, not a sandbox.
//
// INERT: nothing calls this outside ./hooks.js, ./policy.js and the tests; no hook is registered (plans/codex-orchestrator-build-
// plan-2026-12-07.md B6). Pure, no I/O. Tested in lib/__tests__/clientCodexHooks.test.ts and clientCodexSec.test.ts.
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

/** The word Codex runs a patch under (codex-rs apply-patch: `apply_patch` and the `applypatch` alias), in any case. */
const MENTION = /apply_?patch/i;

/**
 * The line with what only hides letters taken out: a backslash-newline, ANSI-C and echo escapes (\x61, \u0061, \141)
 * decoded, then backslashes, quotes, backticks, the cmd escape ^ and an empty $() removed. More matches only ever mean
 * a refusal (fail closed), never a pass.
 */
function normalize(text) {
  return text
    .replace(/\\\r?\n/g, '')
    .replace(/\\x([0-9a-fA-F]{1,2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\U([0-9a-fA-F]{1,8})/g, (_, hex) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replace(/\\0?([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/[\\'"`^]/g, '')
    .replace(/\$\(\s*\)/g, '');
}

/** True when the text names apply_patch once the hiding is taken out. */
function mentions(text) {
  return MENTION.test(normalize(text));
}

/**
 * The plain form read: `apply_patch <<'EOF'` or `cd <dir> && apply_patch <<'EOF'`, the body, then the delimiter alone
 * on its last line. The dir is a plain word or single- or double-quoted without shell expansion; a dir that starts with
 * `-` is an option (`cd -` goes to $OLDPWD), so that form is refused (CX-SEC-1).
 */
const SHELL_PATCH =
  /^\s*(?:cd\s+(?:'([^']+)'|"([^"$`\\]+)"|([^\s'"$`\\;&|<>()~*?[\]{}-][^\s'"$`\\;&|<>()~*?[\]{}]*))\s*&&\s*)?(?:apply_patch|applypatch)\s*<<\s*(['"]?)(\w+)\4[ \t]*\n([\s\S]*?)\n\5[ \t]*\n?$/;

/**
 * The simple commands of a shell line, each a list of words ({ text, subst, start, end }, start and end the offsets of
 * the word as written) and redirections ({ redir }). Only what the two exceptions need: quotes keep a word whole; `;`,
 * `&`, `|`, parentheses, braces, a backtick, `$(`, `<(`, `>(` and a line break outside quotes start a new command; a
 * command inside `$(...)`, backticks or a process substitution is `nested` (a shell reads its output); a double-quoted
 * `$(` or backtick marks the word `subst`; a here-document body is skipped (it stays in the rest of the line, which is
 * checked as a whole). Not a full shell parser: what it misplaces is not exempt, so it is refused.
 */
function simpleCommands(line) {
  const commands = [];
  let items = [];
  let word = null;
  const heredocs = [];
  let wantTag = null;
  const open = [];
  let inTick = false;
  let i = 0;
  const startWord = () => (word ??= { text: '', subst: false, start: i });
  const endWord = () => {
    if (!word) return;
    word.end = i;
    word.raw = line.slice(word.start, i);
    if (wantTag) {
      heredocs.push({ tag: word.text, strip: wantTag === '<<-' });
      wantTag = null;
    } else items.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (items.length) commands.push(items);
    items = [];
    items.nested = inTick || open.includes('output');
  };
  items.nested = false;
  while (i < line.length) {
    const c = line[i];
    if (c === '\n') {
      endCommand();
      i++;
      for (const { tag, strip } of heredocs.splice(0)) {
        while (i < line.length) {
          const end = line.indexOf('\n', i);
          const raw = line.slice(i, end < 0 ? line.length : end);
          i = end < 0 ? line.length : end + 1;
          if ((strip ? raw.replace(/^\t+/, '') : raw) === tag) break;
        }
      }
      continue;
    }
    if (/\s/.test(c)) {
      endWord();
      i++;
      continue;
    }
    if ((c === '$' || c === '<' || c === '>') && line[i + 1] === '(') {
      open.push('output');
      endCommand();
      i += 2;
      continue;
    }
    if (/[;&|(){}`]/.test(c)) {
      if (c === '(') open.push('group');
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

/** The words of a command, without redirections and their targets (a here-document's delimiter is kept apart already). */
function wordsOf(items) {
  const words = [];
  for (let k = 0; k < items.length; k++) {
    if (!items[k].redir) words.push(items[k]);
    else if (items[k].redir !== '<<' && items[k].redir !== '<<-') k++;
  }
  return words;
}

/** The program a word names: its base name, without case and without a Windows program suffix (bash.exe). */
function programName(text) {
  return text
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|com)$/, '');
}

/** What runs text it reads: a pipe into one of these makes the search exception void. */
const SHELLS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'busybox', 'pwsh', 'powershell', 'cmd', 'xargs', 'eval', 'source', '.',
  'iex', 'invoke-expression',
]);

/**
 * The pattern words of a grep-like argument list: the values of -e / --regexp, else the first operand. An option that
 * takes a value (valueShort letters, valueLong names) skips it, so `rg --pre apply_patch` is no pattern. An unknown
 * option with a value shifts the pattern onto the value: the real pattern is then no pattern, so it is refused.
 */
function grepPatterns(args, valueShort, valueLong) {
  const found = [];
  let explicit = false;
  let operand = false;
  let ended = false;
  for (let k = 0; k < args.length; k++) {
    const t = args[k].text;
    if (!ended && t === '--') ended = true;
    else if (!ended && t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = eq < 0 ? t : t.slice(0, eq);
      if (name === '--regexp') {
        explicit = true;
        if (eq >= 0) found.push(args[k]);
        else if (args[k + 1]) found.push(args[++k]);
      } else if (eq < 0 && valueLong.has(name)) k++;
    } else if (!ended && t.length > 1 && t.startsWith('-')) {
      for (let p = 1; p < t.length; p++) {
        if (t[p] === 'e') {
          explicit = true;
          if (p + 1 < t.length) found.push(args[k]);
          else if (args[k + 1]) found.push(args[++k]);
          break;
        }
        if (valueShort.includes(t[p])) {
          if (p + 1 === t.length) k++;
          break;
        }
      }
    } else {
      if (!explicit && !operand) found.push(args[k]);
      operand = true;
    }
  }
  return found;
}

const GREP_LONG = new Set([
  '--file', '--after-context', '--before-context', '--context', '--max-count', '--label', '--directories', '--devices',
  '--include', '--exclude', '--exclude-dir', '--exclude-from', '--binary-files', '--group-separator',
]);
const RG_LONG = new Set([
  '--after-context', '--before-context', '--context', '--encoding', '--file', '--glob', '--iglob', '--threads',
  '--max-columns', '--max-count', '--max-depth', '--max-filesize', '--replace', '--type', '--type-not', '--type-add',
  '--type-clear', '--pre', '--pre-glob', '--ignore-file', '--path-separator', '--colors', '--color', '--sort', '--sortr',
  '--context-separator', '--field-match-separator', '--field-context-separator', '--dfa-size-limit',
  '--regex-size-limit', '--engine', '--hostname-bin', '--hyperlink-format',
]);
const GIT_GREP_LONG = new Set(['--max-depth', '--threads', '--after-context', '--before-context', '--context', '--max-count']);
const SELECT_STRING_VALUES = new Set(['-path', '-literalpath', '-include', '-exclude', '-encoding', '-context', '-culture']);

/** findstr: the /C: strings, else the first word that is no /option. */
function findstrPatterns(args) {
  const literal = args.filter((w) => /^\/c:/i.test(w.text));
  return literal.length ? literal : args.filter((w) => !w.text.startsWith('/')).slice(0, 1);
}

/** Select-String (PowerShell): the -Pattern value, else the first positional word. */
function selectStringPatterns(args) {
  for (let k = 0; k < args.length; k++) {
    const t = args[k].text.toLowerCase();
    if (t === '-pattern') return args[k + 1] ? [args[k + 1]] : [];
    if (t.startsWith('-pattern:')) return [args[k]];
  }
  for (let k = 0; k < args.length; k++) {
    const t = args[k].text.toLowerCase();
    if (SELECT_STRING_VALUES.has(t)) k++;
    else if (!t.startsWith('-')) return [args[k]];
  }
  return [];
}

/** git's leading words up to the subcommand: only -C <dir> and --no-pager (git -c, --exec-path, an env prefix: none). */
function gitSubcommandIndex(words) {
  let k = 1;
  while (k < words.length && words[k].text.startsWith('-')) {
    if (words[k].text === '-C') k += 2;
    else if (words[k].text === '--no-pager') k++;
    else return -1;
  }
  return k < words.length ? k : -1;
}

/**
 * Exception 1: the pattern words of a search command (the program word first, by bare name; not inside $(...),
 * backticks or a process substitution; no word with a substitution).
 */
function searchPatterns(items) {
  if (items.nested || items[0]?.redir) return [];
  const words = wordsOf(items);
  const program = /^(?:grep|rg|git|findstr)(?:\.exe)?$|^select-string$/i.exec(words[0]?.text ?? '');
  if (!program) return [];
  const name = programName(words[0].text);
  const args = words.slice(1);
  let found = [];
  if (name === 'grep') found = grepPatterns(args, 'ABCDdfm', GREP_LONG);
  else if (name === 'rg') found = grepPatterns(args, 'ABCEfgjMmrtTd', RG_LONG);
  else if (name === 'findstr') found = findstrPatterns(args);
  else if (name === 'select-string') found = selectStringPatterns(args);
  else {
    const sub = gitSubcommandIndex(words);
    if (sub < 0 || words[sub].text !== 'grep') return [];
    // -O / --open-files-in-pager runs a program on the matches; git takes a long option by any unique prefix.
    const rest = words.slice(sub + 1);
    if (rest.some((w) => /^-[^-]*O/.test(w.text) || w.text.startsWith('--op'))) return [];
    found = grepPatterns(rest, 'ABCfm', GIT_GREP_LONG);
  }
  return found.filter(plain);
}

/** Exception 2: the -m / --message words of a `git commit` that is the only command on the line, with no substitution. */
function commitMessage(commands) {
  if (commands.length !== 1) return [];
  const items = commands[0];
  if (items[0]?.redir || items.some((w) => w.subst)) return [];
  const words = wordsOf(items);
  if (!/^git(?:\.exe)?$/i.test(words[0]?.text ?? '')) return [];
  const sub = gitSubcommandIndex(words);
  if (sub < 0 || words[sub].text !== 'commit') return [];
  const found = [];
  for (let k = sub + 1; k < words.length; k++) {
    const t = words[k].text;
    if (t === '--') break;
    if (t === '--message' || t === '-m') {
      if (words[k + 1]) found.push(words[++k]);
    } else if (t.startsWith('--message=')) found.push(words[k]);
    else if (/^-[A-Za-z]+$/.test(t)) {
      // A short cluster (-am "msg", -mmsg); -c, -C, -F and -t take a value too.
      for (let p = 1; p < t.length; p++) {
        if (t[p] === 'm') {
          if (p + 1 < t.length) found.push(words[k]);
          else if (words[k + 1]) found.push(words[++k]);
          break;
        }
        if ('cCFt'.includes(t[p])) {
          if (p + 1 === t.length) k++;
          break;
        }
      }
    }
  }
  return found.filter(plain);
}

/**
 * True when the line has a pipe or a process substitution and a word names a shell (any word, as after env, xargs or
 * a path; `.` and `source` only as a command's first word, so `grep -rn apply_patch . | head` keeps its exception).
 */
function pipesIntoShell(line, commands) {
  if (!/(?:^|[^|])\|(?!\|)|[<>]\(/.test(line)) return false;
  return commands.some((items) =>
    wordsOf(items).some((w, k) => {
      const name = programName(w.text);
      // A variable as the command (| $SHELL) may be any shell.
      return (SHELLS.has(name) && (k === 0 || (name !== '.' && name !== 'source'))) || (k === 0 && w.raw.startsWith('$'));
    }),
  );
}

/**
 * Outside quotes: a function or alias definition, or a PATH change, which can make `grep apply_patch` run another
 * program than grep (grep(){ "$1" < p; }; grep apply_patch). Such a line keeps no exception.
 */
const REDEFINES = /\(\s*\)|\bfunction\b|\b(?:alias|set-alias|new-alias|sal|nal)\b|\bPATH\s*[+:]?=|\$env:path\b/i;

/**
 * The curly quotes PowerShell also reads as quote marks: single U+2018 to U+201B, double U+201C to U+201E. Bash reads
 * them as plain letters, so a word holding one can be one word to bash and several to PowerShell.
 */
const PS_CURLY_QUOTES = /[‘-„]/;

/**
 * An exempt word must read the same in bash, PowerShell and cmd: no backslash (cmd and PowerShell end "x\" at the
 * quote, bash does not), no line break (cmd ends the command there) and no curly quote (PowerShell ends a quote there,
 * delta review H1).
 */
const plain = (w) => !w.subst && !/[\\\r\n]/.test(w.raw) && !PS_CURLY_QUOTES.test(w.raw);

/** True when the line names apply_patch outside the two exceptions (the exempt words blanked, the rest checked whole). */
function namesOutsideExceptions(line) {
  if (REDEFINES.test(line.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ' '))) return mentions(line);
  const commands = simpleCommands(line);
  const exempt = new Set(commitMessage(commands));
  if (!pipesIntoShell(line, commands)) for (const items of commands) for (const w of searchPatterns(items)) exempt.add(w);
  let rest = line;
  for (const w of [...exempt].sort((a, b) => b.start - a.start)) rest = `${rest.slice(0, w.start)} ${rest.slice(w.end)}`;
  return mentions(rest);
}

/**
 * The patch a shell command runs. CX-INT-1b (review L3): Codex runs `apply_patch <<'EOF'` from the shell tool as a
 * patch, so its targets must reach the write rule as an apply_patch call's do, not the shell rule.
 * @param {string} command the shell command line
 * @param {string} cwd the absolute working directory of the call
 * @returns {null | { paths: string[] } | { refused: string }} null when the line does not name apply_patch or names it
 *   only in a search pattern or a commit message; the targets of the plain form; refused (with a reason) otherwise
 */
function fromShell(command, cwd) {
  if (typeof command !== 'string' || !mentions(command)) return null;
  const normalized = command.replace(/\r\n/g, '\n');
  const match = SHELL_PATCH.exec(normalized);
  if (!match) {
    if (!namesOutsideExceptions(normalized)) return null;
    return {
      refused:
        "A shell command that names apply_patch runs only as apply_patch <<'EOF' (optionally after cd <dir> &&); " +
        'it may otherwise name it only as a grep, rg, git grep, findstr or Select-String pattern or a git commit message',
    };
  }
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

module.exports = { targets, fromShell, PS_CURLY_QUOTES };
