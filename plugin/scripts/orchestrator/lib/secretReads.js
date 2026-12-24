// =============================================================
// secretReads.js: a guarded agent printing secrets in a shell command (roadmap 1c SEC-T item 4).
//
// WHY: `cat .env`, `Get-Content .env.local` or a bare `printenv` in a track puts every key into the agent's transcript,
// which Claude Code keeps on disk for weeks (~/.claude/projects, cleanupPeriodDays, 30 by default) and which any later
// resume, export or share carries on. Nobody sees it happen. The push guard (hook-push-guard.mjs) asks readRule() for
// every guarded agent's shell command and, by guards.secretReads:
//   log    (default) allowed, one row in the time log (lib/guardLog.js: event guard-log, guard secrets, the rule, never
//          the command or a path), counted per track on the Checks tab (counts below, cli/checks.mjs).
//   block  denied, with blockReason(): reference the variable instead of printing it. Not the default: a track that
//          needs a value to debug a connection would stop.
//   off    nothing.
// The main session (the owner) is never touched: the hook only asks for guarded agents (lib/agentGuard.js).
//
// What counts (per simple command of the line, split at ; && || | & and newlines outside quotes):
//   env-file-read  cat, type, Get-Content (gc), head, tail, less or more of a .env style file (secretScan.isEnvFile:
//                  .env, .env.local, .env.production; never .env.example, .sample, .template);
//   key-file-read  the same readers on a *.pem or *.key file;
//   env-dump       printenv, env or set with no arguments, and Get-ChildItem (gci, dir, ls) env: with no name. Not when
//                  the next command in the pipe keeps only named, non-secret variables (grep ^PATH=).
// Quoted text, comments and heredoc bodies are data, unless a shell gets them (bash -c "...", bash <<EOF, eval, ssh) or
// they hold a substitution that runs. A read in a substitution counts when echo, printf, Write-Output or Write-Host gets it,
// or cat in an unquoted heredoc; not when another program or a variable does (psql "$(cat .env)"). The guard does not
// know which shell runs the line, so a line with a backslash or a backtick is read both as POSIX and as PowerShell, and a
// hit in either counts. When every reading ends inside a quote, the line is split flat, quotes and all.
// The read guard (hook-read-guard.mjs) asks fileRule() for a Read or Grep path and globRule() for a Grep glob.
// Known limits: a read inside a script file, or in quoted text handed to another interpreter (python -c, node -e), is not
// seen; other programs that print a file (grep, sed, awk) are not readers here, nor are $(<file), a here-string to cat and
// PowerShell's plain (...); a Grep without a glob, or with a broad one, is not a hit (see globRule). A log, not a wall.
//
// One file has its own rule: the stored board key is denied in every mode (isBoardKey, grepReadsBoardKey,
// shellReadsBoardKey below, BOARD-KEY-1).
//
// Pure apart from the real path lookup for the board key (lib/pathKey.js). Tested in lib/__tests__/secretReads.test.ts.
// =============================================================
'use strict';

const path = require('node:path');

const { tokenize } = require('./commandSecrets.js');
const { isEnvFile } = require('./secretScan.js');

const MODES = Object.freeze(['block', 'log', 'off']);
/** The programs that print a file. */
const READERS = new Set(['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less', 'more']);
/** The programs that print their arguments, so what a substitution among them reads is printed too. */
const PRINTERS = new Set(['echo', 'printf', 'write-output', 'write', 'write-host']);
/** PowerShell's listing commands (the env: drive lists every variable). */
const LISTERS = new Set(['get-childitem', 'gci', 'dir', 'ls', 'get-item', 'gi']);
/** Shell wrappers whose -c / -Command / /c argument is itself a command line. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd']);
/** Narrow text-filter commands that can constrain an env dump to safe non-secret variables. */
const FILTERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
/** POSIX grep-family tools that allow combined short flags like `-iE` (never PowerShell `sls`, where `-no` = `-NotMatch`). */
const POSIX_GREP_FILTERS = new Set(['grep', 'egrep', 'fgrep', 'rg']);
/** Unquoted words that mean the text on their line may run as commands: the shells, and what evaluates or forwards a script. */
const SHELL_WORDS = new Set([...SHELLS, 'dash', 'ash', 'ksh', 'fish', 'eval', 'source', 'stdin', 'iex', 'invoke-expression', 'ssh', 'su', 'wsl']);
/** How deep quoted scripts and substitutions are followed; deeper text is split flat. */
const MAX_DEPTH = 4;
/** A heredoc start: <<EOF, <<-EOF, <<'EOF', <<"EOF". Any other form is not recognised, so its body is read as commands. */
const HEREDOC = /^<<-?\s*(?:(['"])([A-Za-z_][\w-]*)\1|([A-Za-z_][\w-]*))(?=$|[\s;|&>])/;
/**
 * Variables that never carry a secret, by their exact name. An open prefix is no name: NODE_ also covers NODE_AUTH_TOKEN,
 * and USER covers DB_USER. A name with a secret word in it is refused before this (SECRET_FILTER_WORD).
 */
const SAFE_ENV_NAME = /^(?:(?:QUEUE|RAVENSEAT|NODE|VITEST|ANTIGRAVITY|WT|LC)_\w*|VITEST|PATH|HOME|USER(?:NAME)?|SHELL|TERM|LANG|CI|COMSPEC|TEMP|TMP|OLDPWD|SHLVL|OS)$/i;
/** Safe read-only, non-inverting, non-context filter flags allowed in isSafeEnvFilter. */
const SAFE_FILTER_FLAGS = new Set([
  '-i', '-E', '-F', '-w', '-x', '-o', '-q', '-s', '-n', '-c',
  '--ignore-case', '--extended-regexp', '--fixed-strings', '--word-regexp', '--line-regexp', '--only-matching', '--quiet', '--silent',
  '/i', '/r', '/l', '/n',
  '-casesensitive', '-simplematch', '-quiet',
]);
/** Words in a filter pattern that indicate the caller is hunting for a secret or credential. */
const SECRET_FILTER_WORD = /(?:secret|token|key|pass|pwd|auth|cred|jwt|cookie|dsn|database|private|bearer|signing)/i;
/** The rules a row can carry. */
const RULES = Object.freeze(['env-file-read', 'key-file-read', 'env-dump']);

const unquote = (s) => String(s ?? '').replace(/^(["'])(.*)\1$/s, '$2');
const baseOf = (p) => unquote(p).split(/[\\/]/).pop();
const programOf = (t) => baseOf(t).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();

/** The setting: 'log' (default), 'block' or 'off'. Anything malformed reads as the default. */
function modeOf(cfg) {
  const m = cfg?.guards?.secretReads;
  return MODES.includes(m) ? m : 'log';
}

/**
 * The rule a file path hits when read directly (Read tool or a shell reader), or null.
 * Matches `.env` style files (never `.env.example`/`.sample`/`.template`) and `*.pem`/`*.key`.
 */
function fileRule(filePath) {
  const base = baseOf(filePath);
  if (!base) return null;
  if (/^\.env/i.test(base) && isEnvFile(base)) return 'env-file-read';
  if (/\.(pem|key)$/i.test(base)) return 'key-file-read';
  return null;
}

/**
 * Expands nested and multi-group `{a,b}` brace groups in a glob pattern up to `max` combinations.
 * When a pattern has more combinations than `max` (e.g. `{a1..a30}/{b1..b30,.env}`), also emits one representative per
 * branch of every brace group so tail items past the cap are never silently skipped.
 */
function expandGlobBraces(pattern, max = 64) {
  const raw = String(pattern ?? '');
  if (!raw.includes('{')) return [raw];
  const seen = new Set();
  const out = [];
  const add = (s) => {
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  let queue = [raw];
  let truncated = false;
  while (queue.length) {
    const cur = queue.shift();
    const m = /\{([^{}]+)\}/.exec(cur);
    if (!m) {
      add(cur);
      if (out.length >= max) {
        if (queue.length) truncated = true;
        break;
      }
      continue;
    }
    const parts = m[1].split(',');
    const prefix = cur.slice(0, m.index);
    const suffix = cur.slice(m.index + m[0].length);
    for (const part of parts) {
      if (out.length + queue.length >= max) {
        truncated = true;
        break;
      }
      queue.push(`${prefix}${part.trim()}${suffix}`);
    }
  }
  if (truncated) {
    // Collapse every brace group to its first item except one group at a time, visiting all branches of each group.
    const collapseFirst = (s) => {
      let cur = s;
      let m;
      while ((m = /\{([^{}]+)\}/.exec(cur))) {
        const first = m[1].split(',')[0].trim();
        cur = `${cur.slice(0, m.index)}${first}${cur.slice(m.index + m[0].length)}`;
      }
      return cur;
    };
    const re = /\{([^{}]+)\}/g;
    let m;
    while ((m = re.exec(raw))) {
      const prefix = raw.slice(0, m.index);
      const suffix = raw.slice(m.index + m[0].length);
      for (const part of m[1].split(',')) {
        add(collapseFirst(`${prefix}${part.trim()}${suffix}`));
      }
    }
  }
  return out;
}

/** The patterns of a Grep glob: it may hold several, separated by spaces and by commas outside braces. */
function splitGlobs(globStr) {
  const s = String(globStr ?? '');
  const parts = [''];
  let depth = 0;
  for (const ch of s) {
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s,]/.test(ch)) parts.push('');
    else parts[parts.length - 1] += ch;
  }
  // A brace that never closes protects nothing. The quotes go after the split: a pair may stand around each pattern or
  // around several, so a pattern can have one at one end only.
  return (depth ? s.split(/[\s,]+/) : parts).map((p) => p.replace(/^["']+|["']+$/g, '')).filter(Boolean);
}

/** The patterns of a Grep glob that select files (a leading ! excludes them), with their braces expanded. */
const globCandidates = (globStr) =>
  splitGlobs(globStr)
    .filter((p) => !p.startsWith('!'))
    .flatMap((p) => expandGlobBraces(p));

/** Does the source compile? */
function isRegex(source) {
  try {
    return Boolean(new RegExp(source));
  } catch {
    return false;
  }
}

/** Converts a single glob basename (supporting `*`, `?`, and `[...]`/`[!...]`) to a case-insensitive RegExp. */
function globBaseToRegex(globBase) {
  let out = '^';
  const s = String(globBase ?? '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '*') {
      out += '[^/]*';
    } else if (ch === '?') {
      out += '[^/]';
    } else if (ch === '[') {
      // A ] right after the opening (or its negation) belongs to the class.
      const negated = /[!^]/.test(s[i + 1] ?? '');
      const from = i + (negated ? 2 : 1);
      const close = s.indexOf(']', from + 1);
      const cls = close < 0 ? null : `[${negated ? '^' : ''}${s.slice(from, close).replace(/[\\\]^]/g, '\\$&')}]`;
      if (cls && isRegex(cls)) {
        out += cls;
        i = close;
      } else {
        out += '\\['; // no class, or an invalid one ([z-a]), which ripgrep refuses: plain text
      }
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  out += '$';
  return new RegExp(out, 'i');
}

/** Non-secret template suffixes and code extensions that are not runtime secret `.env` files. */
const SAFE_ENV_TEMPLATE_OR_CODE =
  /\.(?:example|sample|template|dist|defaults|schema)$/i;
const SAFE_ENV_CODE_FILE =
  /\.env\.(?:[cm]?[jt]sx?|json|md|txt|ya?ml|toml|d\.ts|(?:test|spec)\.[a-z0-9]+)$/i;
const CATCHALL_PROBES = Object.freeze(['index.ts', 'notes.txt', 'app.js']);
const ENV_PROBES = Object.freeze(['.env', '.env.local', '.env.production']);
const KEY_PROBES = Object.freeze([`server.${'pem'}`, `tls.${'key'}`]);

/**
 * The rule a Grep glob pattern hits when it targets `.env` or `*.pem`/`*.key` files, or null.
 * Uses glob-to-regex matching against canonical probes so bracket/wildcard tricks (`[.]env`, `.e[n]v`, `.en?`,
 * `*.pe?`, `*.k[e]y`, `.*`, `.e*`, nested/multi-group braces) are caught while templates (`.env.example`, `.env.dist`),
 * code files (`*.env.ts`, `*.env.test.ts`), and general code globs (`*.ts`, `*`, `*.*`) return null.
 * Each pattern of the glob is judged on its own (globCandidates); an exclusion (`!.env`) is never a hit.
 * Known limit: a broad glob (`*`, `**`, `*.*`) is not a hit, since blocking it would stop ordinary searches, but it does
 * reach secret files: a ripgrep glob overrides the ignore rules, so `.gitignore` does not keep `.env` out of such a Grep.
 * Only a Grep with no `glob` at all follows the ignore rules, and leaves out `.env` when it is ignored.
 */
function globRule(globStr) {
  for (const candidate of globCandidates(globStr)) {
    const base = baseOf(candidate);
    if (!base) continue;
    if (SAFE_ENV_TEMPLATE_OR_CODE.test(base) || SAFE_ENV_CODE_FILE.test(base)) continue;
    if (!/[*?[]/.test(base)) {
      const direct = fileRule(base);
      if (direct) return direct;
      continue;
    }
    const re = globBaseToRegex(base);
    if (CATCHALL_PROBES.some((p) => re.test(p))) continue;
    if (ENV_PROBES.some((p) => re.test(p))) return 'env-file-read';
    if (KEY_PROBES.some((p) => re.test(p))) return 'key-file-read';
  }
  return null;
}

/** The words of a simple command from its program on: leading env assignments and sudo are not the program. */
function commandWords(segment) {
  const tokens = tokenize(segment).filter((t) => t !== '(' && t !== ')');
  let i = 0;
  while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || /^sudo$/i.test(tokens[i]))) i++;
  return tokens.slice(i);
}

/** The shell words of a text, outside quotes; a quoted word counts when it is a whole program path. */
function shellWords(text) {
  return tokenize(text)
    .flatMap((t) => (/^["']/.test(t) ? [t] : t.split(/[|&;()<>{}=`$"']+/)))
    .map(programOf)
    .filter((w) => SHELL_WORDS.has(w));
}

/** The index of the ) that closes a $( whose body starts at i, past nested quotes and heredocs; the text's length if none. */
function substEnd(t, i, esc) {
  let depth = 1;
  for (; i < t.length; i++) {
    const ch = t[i];
    if (ch === esc) i++;
    else if (ch === "'") {
      const j = t.indexOf("'", i + 1);
      if (j < 0) return t.length;
      i = j;
    } else if (ch === '"') {
      for (i++; i < t.length && t[i] !== '"'; i++) {
        if (t[i] === esc) i++;
        else if (t[i] === '$' && t[i + 1] === '(') i = substEnd(t, i + 2, esc);
      }
    } else if (ch === '<' && t[i + 1] === '<' && t[i - 1] !== '<') {
      const m = HEREDOC.exec(t.slice(i));
      const end = m && new RegExp(`\\n[ \\t]*${m[2] ?? m[3]}(?=[\\s)]|$)`).exec(t.slice(i));
      if (end) i += end.index + end[0].length - 1;
    } else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return t.length;
}

/** The substitution a text starts with, $(...) or (POSIX) backticks: { body, length }, or null. */
function substAt(t, powershell) {
  if (t.startsWith('$(')) {
    const end = substEnd(t, 2, powershell ? '`' : '\\');
    return { body: t.slice(2, end), length: Math.min(end + 1, t.length) };
  }
  if (t[0] !== '`' || powershell) return null;
  const m = /^`((?:[^\\`]|\\[\s\S])*)`?/.exec(t);
  return { body: m[1].replace(/\\`/g, '`'), length: m[0].length };
}

/** The bodies of the substitutions in a heredoc body whose marker is not quoted (the shell runs them). */
function substitutions(t, powershell) {
  const out = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\' && !powershell) {
      i++;
      continue;
    }
    if (t[i] !== '$' && t[i] !== '`') continue;
    const sub = substAt(t.slice(i), powershell);
    if (!sub) continue;
    out.push(sub.body);
    i += sub.length - 1;
  }
  return out;
}

/**
 * Splits a shell command into pipelines (separated by ;, &&, ||, &, or newlines), where each pipeline is a list of
 * pipe-separated simple commands (`|`). Quoted text, comments and heredoc bodies are not split; what runs all the same
 * is returned for its own reading. With `powershell` the backtick escapes and the backslash is a plain character.
 *   scripts   quoted text a shell gets: { text, hashComments };
 *   captured  substitutions inside double quotes or a heredoc body: { text, inShell };
 *   printed   the substitutions among a printing program's arguments, and in an unquoted heredoc to cat: { text };
 *   open      the text ends inside a quote, so this reading is not what the shell sees.
 */
function splitPipelines(command, { hashComments = true, powershell = false, inShell = false } = {}) {
  const esc = powershell ? '`' : '\\';
  const s = powershell ? String(command ?? '') : String(command ?? '').replace(/\\\r?\n/g, '');
  const pipelines = [];
  const scripts = [];
  const captured = [];
  const printed = [];
  let pipe = [];
  let quoted = [];
  let subs = [];
  let cur = '';
  let quote = null;
  let ansi = false; // in $'...', where a backslash escapes
  let text = ''; // the quoted text so far, unescaped
  let arithDepth = 0;
  let arithParen = 0;
  const pushSegment = () => {
    const t = cur.trim();
    if (t) pipe.push(t);
    cur = '';
  };
  const pushPipeline = () => {
    pushSegment();
    if (pipe.length) pipelines.push(pipe);
    if (quoted.length || subs.length) {
      const words = pipe.flatMap(shellWords);
      const shell = inShell || words.length > 0;
      if (shell) scripts.push(...quoted.map((q) => ({ text: q, hashComments: !words.includes('cmd') })));
      captured.push(...subs.map((b) => ({ text: b, inShell: shell })));
    }
    pipe = [];
    quoted = [];
    subs = [];
  };
  const lines = s.split(/\r?\n/);
  const shellLines = new Map(); // per line text: a script with many heredocs asks about the same lines again
  const isShellLine = (l) => {
    if (!shellLines.has(l)) shellLines.set(l, shellWords(l).length > 0);
    return shellLines.get(l);
  };
  // Does a shell get the heredoc whose marker is on line li and whose body ends on line end? One on the marker's line, or,
  // when the command goes on after the body (an open pipe, a group), one anywhere outside the body.
  const shellGets = (li, end) => {
    if (inShell || isShellLine(lines[li])) return true;
    const rest = lines.slice(end + 1);
    const goesOn = /\|\s*$/.test(lines[li]) || rest.some((l) => /^\s*(?:[)}|]|(?:done|fi|esac)\b)/.test(l));
    return goesOn && [...lines.slice(0, li), ...rest].some(isShellLine);
  };
  // An unquoted substitution is walked like the rest of the line, but what stands inside it is not the outer command's:
  // `closedAt` is how much text is left after the last one (counted from the end, since a quoted one is cut out of its line).
  let closedAt = Infinity;
  const textFrom = (line, li, i) => [line.slice(i), ...lines.slice(li + 1)].join('\n');
  const outermost = (line, li, i) => textFrom(line, li, i).length <= closedAt;
  const programNow = () => programOf(commandWords(cur)[0]);
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li];
    // A heredoc marker on this line outside quotes; its body begins on the next line.
    let pendingHeredoc = null;
    let escapedAt = -1;
    const isCmdLine = !hashComments || /^\s*(?:cmd(?:\.exe)?)\b/i.test(line);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (ch === esc && (quote === '"' || (ansi && !powershell)) && i + 1 < line.length) {
          const next = line[++i];
          cur += ch + next;
          text += powershell || /["\\$`]/.test(next) ? next : ch + next;
          continue;
        }
        if (quote === '"' && (ch === '`' || (ch === '$' && line[i + 1] === '('))) {
          // A substitution runs, and its quotes are its own: take it out whole and go on after it.
          const tail = textFrom(line, li, i);
          const sub = substAt(tail, powershell);
          if (sub) {
            if (tail.length <= closedAt && PRINTERS.has(programNow())) printed.push({ text: sub.body });
            subs.push(sub.body);
            const after = tail.slice(sub.length).split('\n');
            line = `${line.slice(0, i)}_${after[0]}`;
            lines.splice(li, lines.length, line, ...after.slice(1));
            cur += '_';
            text += '_';
            continue;
          }
        }
        cur += ch;
        if (ch === quote) {
          quote = null;
          quoted.push(text);
        } else text += ch;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        ansi = ch === "'" && line[i - 1] === '$';
        text = '';
        cur += ch;
        continue;
      }
      if (ch === esc && i + 1 < line.length) {
        cur += ch + line[++i];
        escapedAt = i;
        continue;
      }
      if ((ch === '`' || (ch === '$' && line[i + 1] === '(')) && outermost(line, li, i)) {
        const tail = textFrom(line, li, i);
        const sub = substAt(tail, powershell);
        if (sub) {
          if (PRINTERS.has(programNow())) printed.push({ text: sub.body });
          closedAt = tail.length - sub.length;
        }
      }
      // Track shell arithmetic `(( ... ))` (including nested parentheses & multi-line) so bitshifts like `$((1 << x))`
      // never trigger heredoc mode, while a subshell close `((echo ok); cat <<EOF)` pops back cleanly.
      if (ch === '(' && line[i + 1] === '(') {
        arithDepth++;
        cur += '((';
        i++;
        continue;
      }
      if (ch === '(' && arithDepth > 0) {
        arithParen++;
        cur += ch;
        continue;
      }
      if (ch === ')' && arithDepth > 0) {
        if (arithParen > 0) {
          arithParen--;
          cur += ch;
          continue;
        }
        if (line[i + 1] === ')') {
          arithDepth--;
          cur += '))';
          i++;
          continue;
        }
        // Single `)` with no inner `(` inside `((` means it was a nested subshell, not arithmetic.
        arithDepth = Math.max(0, arithDepth - 1);
        cur += ch;
        continue;
      }
      // Shell comment: an unquoted, unescaped `#` at the start of a word ends this line (except inside cmd.exe, and in the
      // `#>` that ends a PowerShell block comment).
      if (!isCmdLine && ch === '#' && line[i + 1] !== '>' && (i === 0 || (escapedAt !== i - 1 && /[\s;|&(]/.test(line[i - 1])))) break;
      // Heredoc start (never the `<<<` here-string or arithmetic `((1 << x))`).
      if (arithDepth === 0 && ch === '<' && line[i + 1] === '<' && line[i - 1] !== '<') {
        const m = HEREDOC.exec(line.slice(i));
        if (m) {
          pendingHeredoc = { name: m[2] ?? m[3], expands: !m[1], prints: programNow() === 'cat' && outermost(line, li, i) };
          cur += m[0];
          i += m[0].length - 1;
          continue;
        }
      }
      if (ch === ';') {
        pushPipeline();
        continue;
      }
      if (ch === '&' && line[i + 1] === '&') {
        pushPipeline();
        i++;
        continue;
      }
      if (ch === '&' && line[i + 1] !== '>' && !(i > 0 && /[<>]/.test(line[i - 1]))) {
        pushPipeline();
        continue;
      }
      if (ch === '|' && line[i + 1] === '|') {
        pushPipeline();
        i++;
        continue;
      }
      if (ch === '|') {
        pushSegment();
        continue;
      }
      cur += ch;
    }
    if (quote) {
      cur += '\n';
      text += '\n';
      continue;
    }
    pushPipeline();
    if (!pendingHeredoc) continue;
    let end = li + 1;
    while (end < lines.length && lines[end].replace(/[\s)]+$/, '').trim() !== pendingHeredoc.name) end++;
    // A body a shell gets, or one that never ends, is read as commands: go on with its first line.
    if (end >= lines.length || shellGets(li, end)) continue;
    if (pendingHeredoc.expands) {
      const body = lines.slice(li + 1, end).join('\n');
      const bodies = substitutions(body, powershell);
      captured.push(...bodies.map((b) => ({ text: b, inShell: false })));
      if (pendingHeredoc.prints) printed.push(...bodies.map((b) => ({ text: b })));
    }
    li = end;
  }
  pushPipeline();
  return { pipelines, scripts, captured, printed, open: quote !== null };
}

/** Strips shell redirection operators (`2>&1`, `>/dev/null`, `> out.txt`, `< in.txt`) from a token list. */
function stripRedirections(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^(?:\d*[<>]+|&[<>]+)$/.test(a)) {
      i++; // skip target filename token
      continue;
    }
    if (/^(?:\d*[<>]|&[<>])/.test(a)) continue;
    out.push(a);
  }
  return out;
}

/** True when a downstream pipe command narrows an env listing to named non-secret variables only (strict flag allowlist). */
function isSafeEnvFilter(segment) {
  const words = tokenize(segment).filter((t) => t !== '(' && t !== ')');
  if (!words.length) return false;
  const program = programOf(words[0]);
  if (!FILTERS.has(program)) return false;
  const args = stripRedirections(words.slice(1));
  const patterns = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const lower = a.toLowerCase();
    if (a === '-e' || lower === '--regexp' || lower === '-pattern') {
      if (i + 1 >= args.length) return false;
      patterns.push(unquote(args[++i]));
      continue;
    }
    if (a === '--') {
      for (let j = i + 1; j < args.length; j++) patterns.push(unquote(args[j]));
      break;
    }
    if (/^[-/]/.test(a)) {
      if (SAFE_FILTER_FLAGS.has(a) || ((a.startsWith('/') || a.length > 2) && SAFE_FILTER_FLAGS.has(lower))) continue;
      // Allow combined short POSIX flags only on POSIX grep-family tools (never PowerShell `sls -no` = `-NotMatch`).
      if (POSIX_GREP_FILTERS.has(program) && /^-[A-Za-z]{2,}$/.test(a) && [...a.slice(1)].every((ch) => SAFE_FILTER_FLAGS.has(`-${ch}`)))
        continue;
      return false;
    }
    patterns.push(unquote(a));
  }
  if (!patterns.length) return false;
  return patterns.every((raw) => {
    // Reject whitespace/newlines/commas (OS-native multi-pattern OR in grep '\n', findstr ' ', PowerShell sls ',').
    if (/[\s,]/.test(raw) || SECRET_FILTER_WORD.test(raw)) return false;
    // Every alternative is anchored at both ends, ^NAME= or ^(A|B)=, so it keeps that variable only. The locale family
    // LC_ holds no secret, so its open prefix is enough.
    const group = /^\^\(([\w|]+)\)=$/.exec(raw);
    const alts = group ? group[1].split('|').map((n) => `^${n}=`) : raw.split('|');
    return alts.every((alt) => /^\^LC_$/i.test(alt) || SAFE_ENV_NAME.test(/^\^(\w+)=$/.exec(alt)?.[1] ?? ''));
  });
}

/** True when `env`/`printenv`/`set` args contain only dump flags/redirections and no command or single variable name. */
function isBareEnvDump(program, args) {
  const clean = stripRedirections(args);
  if (clean.length === 0) return true;
  if (program === 'printenv') return clean.every((a) => a === '-0' || a === '--null');
  if (program === 'env') {
    for (let i = 0; i < clean.length; i++) {
      const a = clean[i];
      if (a === '-0' || a === '--null' || a === '-i' || a === '--ignore-environment' || a === '-') continue;
      if (a === '-u' || a === '--unset') {
        i++;
        continue;
      }
      if (/^--unset=/.test(a)) continue;
      return false;
    }
    return true;
  }
  return false;
}

/** The rule of one segment (one simple command), or null. */
function segmentRule(segment, depth = 0) {
  const [first, ...args] = commandWords(segment);
  if (first === undefined) return null;
  const program = programOf(first);
  if (READERS.has(program)) {
    for (let j = 0; j < args.length; j++) {
      const a = args[j];
      if (a === '<' || a === '0<') {
        const next = args[++j];
        const r = next ? fileRule(next) : null;
        if (r) return r;
        continue;
      }
      if (/^0?<[^<]/.test(a)) {
        const r = fileRule(a.replace(/^0?</, ''));
        if (r) return r;
        continue;
      }
      if (/^-/.test(a) || /^(?:\d*[<>]|&[<>])/.test(a)) continue;
      if (/^env:[\\/]?\*?$/i.test(unquote(a))) return 'env-dump';
      const rule = fileRule(a);
      if (rule) return rule;
    }
    return null;
  }
  if ((program === 'printenv' || program === 'env' || program === 'set') && isBareEnvDump(program, args)) return 'env-dump';
  if (LISTERS.has(program)) {
    const paths = stripRedirections(args).filter((a) => !/^-/.test(a)).map(unquote);
    if (paths.some((p) => /^env:[\\/]?\*?$/i.test(p))) return 'env-dump';
  }
  // Inspect wrapped shells (`powershell -c "dir env:"`, `pwsh -Command Get-Content .env`, `cmd /c set`, `bash -lc "cat .env"`).
  if (depth < MAX_DEPTH && SHELLS.has(program)) {
    // Git Bash needs two slashes (`cmd //c set`): it turns a single one into a path (shellCommands.js CMD_FLAG).
    const flagIdx = args.findIndex((a) => /^(?:-[a-z]*c|-command|\/{1,2}c)$/i.test(a));
    if (flagIdx >= 0 && flagIdx + 1 < args.length) {
      const cleanRest = stripRedirections(args.slice(flagIdx + 1));
      if (!cleanRest.length) return null;
      const multi = program === 'cmd' || program === 'powershell' || program === 'pwsh';
      let inner;
      if (!multi || cleanRest.length === 1) inner = unquote(cleanRest[0]);
      else if (program !== 'cmd' && /^(["']).*\1$/s.test(cleanRest[0])) inner = [unquote(cleanRest[0]), ...cleanRest.slice(1)].join(' ');
      else inner = cleanRest.join(' ');
      return readRule(inner, depth + 1, { hashComments: program !== 'cmd' });
    }
  }
  return null;
}

/** The rule of the text split flat at ; && || | and newlines, whatever the quotes, comments and heredocs. */
function flatRule(s, depth) {
  for (const segment of s.split(/\s*(?:;|&&|\|\||\||\r?\n)\s*/)) {
    const rule = segmentRule(segment.trim(), depth);
    if (rule) return rule;
  }
  return null;
}

/**
 * The rule a command line hits, or null: env-file-read, key-file-read or env-dump. Never the command or a path.
 * `depth` and `opts` are for its own calls on quoted scripts and substitutions.
 * @param {string} command
 * @returns {string|null}
 */
function readRule(command, depth = 0, opts = {}) {
  const s = String(command ?? '');
  if (s.length > 8000) return null;
  if (depth > MAX_DEPTH) return flatRule(s, depth);
  const readings = [splitPipelines(s, opts)];
  if (/[\\`]/.test(s)) readings.push(splitPipelines(s, { ...opts, powershell: true }));
  for (const pipeline of readings.flatMap((r) => r.pipelines)) {
    for (let i = 0; i < pipeline.length; i++) {
      const rule = segmentRule(pipeline[i], depth);
      if (!rule) continue;
      if (rule === 'env-dump' && i + 1 < pipeline.length && isSafeEnvFilter(pipeline[i + 1])) continue;
      return rule;
    }
  }
  const flat = flatRule(s, depth);
  // Every reading ends inside a quote: nothing says what is data.
  if (readings.every((r) => r.open)) return flat;
  // A substitution captures its output, so one simple read (psql "$(cat .env)") is not a print: only what the flat split
  // sees is followed, and what a printing program gets (echo "$(cat .env)").
  const seen = new Set();
  for (const { text, ...o } of readings.flatMap((r) => [...r.scripts, ...r.printed, ...(flat ? r.captured : [])])) {
    const key = JSON.stringify([text, o]);
    if (seen.has(key)) continue;
    seen.add(key);
    const rule = readRule(text, depth + 1, o);
    if (rule) return rule;
  }
  return null;
}

/** The deny reason under guards.secretReads "block": what to do instead. */
function blockReason(rule) {
  const what = rule === 'env-dump' ? 'printing the environment' : 'printing a secret file';
  return (
    `${what} is blocked for agents (guards.secretReads: block): the values would land in your transcript, which is ` +
    'kept on disk. Reference the variable instead of printing it, for example psql "$DATABASE_URL" or ' +
    'node -r dotenv/config app.js; to check that a variable is set, test it without printing it.'
  );
}

// ---- the stored board key (BOARD-KEY-1) --------------------------------------------------------------------------------
// <dataFolder>/board.key (lib/boardKey.js) gives every owner action on the board and stays valid across restarts, so a
// guarded agent never reads it, whatever guards.secretReads says (owner 22.12). Only that one file: any other *.key keeps
// the answer above. Known limits: a path built at run time, a script file that reads it, a recursive read of a folder
// above it (grep -r x ., cp -r), a pipe of names (xargs), a hard link under another name in a shell line,
// a git command that takes the file in another way (commit -F, stripspace <, blame --contents), and a Grep with no glob from above the data folder, which
// .gitignore keeps out of it.

const BOARD_KEY_NAME = 'board.key';
/** Programs that take a path without showing what is in the file (git: see gitPrintsFile; ravenseat: see heavyInner). */
const NO_CONTENT = new Set([...PRINTERS, ...LISTERS, 'test', '[', 'test-path', 'stat', 'rm', 'del', 'remove-item', 'touch', 'git', 'ravenseat']);
const INTERPRETERS = new Set(['node', 'deno', 'bun', 'python', 'python3', 'py', 'ruby', 'perl', 'php']);
const CHANGE_DIR = new Set(['cd', 'pushd', 'chdir', 'set-location', 'push-location', 'sl']);
/** Readers whose first plain word is a pattern or a script, not a file. */
const PATTERN_FIRST = new Set([...FILTERS, 'awk', 'sed', 'jq']);
const isGlob = (s) => /[*?[]/.test(s);
/** A path only the shell can complete: a variable, a substitution or ~. */
const isUnread = (s) => /[$`%]|^~/.test(s);
const PK = () => require('./pathKey.js');
const resolveAt = (base, p) => (path.isAbsolute(p) ? p : path.resolve(base, p));
/**
 * Every path a word of a shell line can name from the folders `bases`. On Windows a path without a drive also counts as
 * localPaths reads it: `/x/...` is drive x in Git Bash and the folder x on the folder's own drive in PowerShell.
 */
const placesAt = (bases, p) => {
  const driveless = process.platform === 'win32' && /^[\\/](?![\\/])/.test(p);
  const more = driveless ? PK().localPaths : () => [];
  return [...new Set(bases.flatMap((base) => [resolveAt(base, p), ...more(p, base)]))];
};

/**
 * A Windows path in its drive form: \\?\C:\x, \\.\C:\x and an administrative share (\\localhost\C$\x) are C:\x, which a
 * compare by name else takes for another file. Any host counts (this machine has many names); a named share stays.
 */
function driveForm(p, { platform = process.platform } = {}) {
  const s = String(p ?? '');
  if (platform !== 'win32') return s;
  const bare = s.replace(/^[\\/]{2}[?.][\\/](unc[\\/])?/i, (m, unc) => (unc ? '//' : ''));
  return bare.replace(/^[\\/]{2}[^\\/]+[\\/]([a-z])\$(?:[\\/]+|$)/i, '$1:/');
}

/** Are both paths one existing file (device and file number: a hard link, a named share)? */
function sameFile(a, b) {
  const fs = require('node:fs');
  try {
    const [x, y] = [a, b].map((p) => fs.statSync(PK().abs(p), { bigint: true }));
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false; // error-ignored: a file that is not there cannot be read, and the compare by name stands
  }
}

/** Is the path the board key stored in the data folder `folder` (also through a link, or in another case on Windows)? */
function isBoardKey(filePath, folder) {
  if (!filePath || !folder) return false;
  // Windows opens "board.key.", "board.key " and "board.key::$DATA" as the same file.
  const p = process.platform === 'win32' ? driveForm(filePath).replace(/(?:::\$data|[. ]+)$/i, '') : String(filePath);
  const file = path.join(driveForm(folder), BOARD_KEY_NAME);
  const want = PK().keys(file);
  return PK().keys(p).some((k) => want.includes(k)) || sameFile(p, file);
}

/** Does the path glob, read from `base`, select the stored board key? Segment by segment; ** spans folders. */
function globSelectsBoardKey(glob, base, folder) {
  const pat = PK().key(driveForm(resolveAt(base, glob))).split('/');
  const file = PK().key(path.join(driveForm(folder), BOARD_KEY_NAME)).split('/');
  const at = (i, j) => {
    if (i === pat.length) return j === file.length;
    if (pat[i] === '**') return at(i + 1, j) || (j < file.length && at(i, j + 1));
    return j < file.length && globBaseToRegex(pat[i]).test(file[j]) && at(i + 1, j + 1);
  };
  return at(0, 0);
}

/**
 * Does a Grep reach the stored board key? Its path is the file, or a folder at or above the data folder with a glob that
 * selects the file; the data folder itself also without a glob. A `type` never selects it.
 * @param {{ path: string, glob?: string|null, type?: string|null, cwd?: string, folder: string }} o
 */
function grepReadsBoardKey({ path: where, glob = null, type = null, cwd = where, folder }) {
  if (!where || !folder) return false;
  if (isBoardKey(where, folder)) return true;
  const below = PK().rel(driveForm(folder), driveForm(where));
  if (below == null || type) return false;
  const selects = (p) =>
    /[\\/]/.test(p)
      ? [where, cwd].some((b) => globSelectsBoardKey(p.replace(/^[\\/]+/, ''), b, folder))
      : globBaseToRegex(p).test(BOARD_KEY_NAME);
  const wanted = globCandidates(glob);
  if (wanted.length) return wanted.some(selects);
  const left = splitGlobs(glob).flatMap((p) => expandGlobBraces(p.replace(/^!/, '')));
  return below === '' && !left.some(selects);
}

/** Does this git call print a file it gets as an argument: any with --no-index, and interpret-trailers? */
const gitPrintsFile = (words, start) =>
  words.includes('--no-index') || require('./shellCommands.js').gitInvocation(words, start)?.sub === 'interpret-trailers';

/**
 * The line `ravenseat heavy -- <command>` runs, as [line, shell] readings; none for another ravenseat command. One word is
 * a whole line and heavy's shell depends on the machine, so it is read both ways; several are quoted back as typed.
 */
function heavyInner(words, start) {
  const call = require('./shellCommands.js').queueCall(words, start);
  const dash = call?.name === 'heavy' ? call.args.indexOf('--') : -1;
  const run = dash < 0 ? [] : call.args.slice(dash + 1);
  if (run.length === 1) return [[run[0], 'bash'], [run[0], 'powershell']];
  return run.length ? [[run.map((w) => `'${w.replace(/'/g, "'\\''")}'`).join(' '), 'bash']] : [];
}

/**
 * Does a shell line read the stored board key? Every word that names the file counts, whatever the program (cat, cp,
 * base64, node), except the ones that show no content and the pattern of a search. Follows cd, a nested shell, a
 * substitution in quotes and the strings of inline code. A board.key in a folder only the shell knows counts too.
 * @param {string} command
 * @param {{ folder: string|null, cwd?: string|string[]|null, shell?: 'bash'|'powershell' }} o  cwd null: a folder that was
 *   not read; a list: every folder it can be (placesAt)
 */
function shellReadsBoardKey(command, { folder, cwd = process.cwd(), shell = 'bash' } = {}, depth = 0) {
  if (!folder || !command || depth > MAX_DEPTH) return false;
  let at = cwd == null ? null : [cwd].flat();
  const namesFile = (word) =>
    // The word itself, --opt=path, -Path:path, @path and file=@path (curl), and a file URL.
    [word, word.slice(word.indexOf('=') + 1), word.replace(/^-\w+:/, ''), word.replace(/^(?:[^@=]*=)?@/, ''), word.replace(/^file:\/\/(?:localhost)?(?:\/(?=[a-z]:))?/i, '')].flatMap((w) => expandGlobBraces(w)).some((w) => {
      const base = baseOf(w);
      const literal = !isGlob(base) && base.replace(/(?:::\$data|[. ]+)$/i, '').toLowerCase() === BOARD_KEY_NAME;
      if (!literal && !(isGlob(base) && globBaseToRegex(base).test(BOARD_KEY_NAME))) return false;
      if (isUnread(w.slice(0, w.length - base.length)) || (at == null && !path.isAbsolute(w))) return literal;
      return placesAt(at ?? ['/'], w).some((p) => (isGlob(w) ? globSelectsBoardKey(p, '/', folder) : isBoardKey(p, folder)));
    });
  // The data folder and the name as two words: find <folder> -name board.key -exec cat, path.join(folder, 'board.key').
  const namesParts = (words) =>
    at != null && words.some((w) => w.toLowerCase() === BOARD_KEY_NAME) && words.some((w) => w && !isUnread(w) && placesAt(at, w).some((p) => PK().key(driveForm(p)) === PK().key(driveForm(folder))));
  for (const words of require('./storeHolder.js').segmentsOf(command, shell)) {
    const start = words.findIndex((w) => !/^[A-Za-z_]\w*=/.test(w));
    // A substitution inside a quoted word runs, whatever the program around it.
    if (words.some((w) => /\$\(|`/.test(w) && shellReadsBoardKey(w.replace(/`/g, '\n'), { folder, cwd: at, shell }, depth + 1))) return true;
    if (start < 0) continue;
    const program = programOf(words[start]);
    let args = words.slice(start + 1);
    if (CHANGE_DIR.has(program)) {
      const to = args.find((a) => !/^(?:-|\/d$)/i.test(a));
      if (to) at = isUnread(to) || (at == null && !path.isAbsolute(to)) ? null : placesAt(at ?? ['/'], to).map((p) => PK().abs(p));
      continue;
    }
    const heavy = program === 'ravenseat' ? heavyInner(words, start) : [];
    if (heavy.some(([line, sh]) => shellReadsBoardKey(line, { folder, cwd: at, shell: sh }, depth + 1))) return true;
    if (NO_CONTENT.has(program) && !(program === 'git' && gitPrintsFile(words, start))) continue;
    if (SHELLS.has(program) || program === 'eval') {
      const inner = /^(?:powershell|pwsh|cmd)$/.test(program) ? 'powershell' : 'bash';
      if (args.some((a) => /\s/.test(a) && shellReadsBoardKey(a, { folder, cwd: at, shell: inner }, depth + 1))) return true;
    }
    if (INTERPRETERS.has(program)) args = args.flatMap((a) => [a, ...a.split(/[\s,;()[\]{}'"`+=]+/)]);
    if (PATTERN_FIRST.has(program) && !args.some((a) => /^(?:-e|-f|--regexp|--file|--expression|-pattern)(?:=|$)/i.test(a))) {
      const pattern = args.findIndex((a) => !a.startsWith('-'));
      args = args.filter((_, i) => i !== pattern);
    }
    if ([words[start], ...args].some(namesFile)) return true;
    if ((program !== 'find' || args.some((a) => /^-(?:exec|ok)/.test(a))) && namesParts(args)) return true;
  }
  return false;
}

/** The deny reason for a read of the stored board key, in every guards.secretReads mode. */
const boardKeyReason = () =>
  "the stored board key (board.key in the queue's data folder) is never read by an agent, whatever guards.secretReads says: " +
  "it gives the owner's actions on the board. To open the board, run ravenseat board open; it needs no key.";

/**
 * The guard log's secret reads per track ("no task" when the agent's task was not found), from `from` (ms) on: logged and blocked rows of
 * guard "secrets". Sorted: most first, then by name. For the Checks tab.
 * @param {object[]} rows  the time log's rows
 * @param {{ from?: number|null }} [o]
 * @returns {{ total: number, byTrack: { track: string, count: number, blocked: number, rules: string[] }[] }}
 */
function counts(rows, { from = null } = {}) {
  const per = new Map();
  let total = 0;
  for (const r of rows ?? []) {
    if (r?.guard !== 'secrets' || (r.event !== 'guard-log' && r.event !== 'guard-deny')) continue;
    const t = Date.parse(r.time ?? '');
    if (from != null && !(t >= from)) continue;
    // The main session is never logged here, so a row without a task is an agent whose task was not found.
    const track = r.track || 'no task';
    const x = per.get(track) ?? { track, count: 0, blocked: 0, rules: new Set() };
    x.count++;
    if (r.event === 'guard-deny') x.blocked++;
    if (RULES.includes(r.rule)) x.rules.add(r.rule);
    per.set(track, x);
    total++;
  }
  const byTrack = [...per.values()]
    .map((x) => ({ ...x, rules: [...x.rules].sort() }))
    .sort((a, b) => b.count - a.count || a.track.localeCompare(b.track));
  return { total, byTrack };
}

module.exports = {
  MODES, RULES, modeOf, fileRule, globRule, globCandidates, globBaseToRegex, readRule, blockReason, counts,
  driveForm, isBoardKey, grepReadsBoardKey, shellReadsBoardKey, boardKeyReason,
};
