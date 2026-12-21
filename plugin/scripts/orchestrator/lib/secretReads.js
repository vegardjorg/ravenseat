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
// What counts (per segment of the line, split at ; && || | and newlines):
//   env-file-read  cat, type, Get-Content (gc), head, tail, less or more of a .env style file (secretScan.isEnvFile:
//                  .env, .env.local, .env.production; never .env.example, .sample, .template);
//   key-file-read  the same readers on a *.pem or *.key file;
//   env-dump       printenv, env or set with no arguments, and Get-ChildItem (gci, dir, ls) env: with no name.
// Known limits: a read inside `bash -c "..."` or a script file is not seen, and neither is a Read tool call (the read
// guard owns that). A log, not a wall.
//
// Pure, no I/O. Tested in lib/__tests__/secretReads.test.ts.
// =============================================================
'use strict';

const { tokenize } = require('./commandSecrets.js');
const { isEnvFile } = require('./secretScan.js');

const MODES = Object.freeze(['block', 'log', 'off']);
/** The programs that print a file. */
const READERS = new Set(['cat', 'type', 'get-content', 'gc', 'head', 'tail', 'less', 'more']);
/** PowerShell's listing commands (the env: drive lists every variable). */
const LISTERS = new Set(['get-childitem', 'gci', 'dir', 'ls', 'get-item', 'gi']);
/** Shell wrappers whose -c / -Command / /c argument is itself a command line. */
const SHELLS = new Set(['bash', 'sh', 'zsh', 'powershell', 'pwsh', 'cmd']);
/** Narrow text-filter commands that can constrain an env dump to safe non-secret variables. */
const FILTERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls']);
/** POSIX grep-family tools that allow combined short flags like `-iE` (never PowerShell `sls`, where `-no` = `-NotMatch`). */
const POSIX_GREP_FILTERS = new Set(['grep', 'egrep', 'fgrep', 'rg']);
/** Variable prefixes/names that never carry secrets when filtered explicitly via pipe. */
const SAFE_ENV_PREFIX = /^(?:QUEUE_|RAVENSEAT_|NODE_|NPM_CONFIG_REGISTRY$|VITEST|PATH$|PATH\b|HOME$|USER(?:NAME)?$|SHELL$|TERM$|LANG$|LC_|CI$|ANTIGRAVITY_|WT_|COMSPEC$|TEMP$|TMP$|PWD$|OLDPWD$|SHLVL$|OS$)/i;
/** Short exact env names that could substring-match secrets (`OS` matches `POSTGRES_PASSWORD`) unless anchored with `^` or `=`. */
const SHORT_EXACT_SAFE = /^(?:OS|CI)$/i;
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
      const close = s.indexOf(']', i + 1);
      if (close > i + 1) {
        let cls = s.slice(i + 1, close);
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        out += `[${cls.replace(/\\/g, '\\\\')}]`;
        i = close;
      } else {
        out += '\\[';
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
 * Known limit: a bare directory Grep with no `glob` (e.g. `Grep({ pattern: 'SECRET', path: repoRoot })`) cannot be
 * classified statically without blocking all repo searches; secret file protection on bare directory Grep relies on
 * ripgrep's `.gitignore` handling (`.env` is gitignored).
 */
function globRule(globStr) {
  const raw = unquote(globStr).trim();
  if (!raw) return null;
  for (const candidate of expandGlobBraces(raw)) {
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

/**
 * Splits a shell command into pipelines (separated by ;, &&, ||, &, or newlines), where each pipeline is a list of
 * pipe-separated simple commands (`|`). Respects single/double quotes, backslash escapes, and heredoc bodies (`<<EOF`).
 */
function splitPipelines(command, { hashComments = true } = {}) {
  const s = String(command ?? '');
  const pipelines = [];
  let pipe = [];
  let cur = '';
  let quote = null;
  let heredoc = null;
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
    pipe = [];
  };
  const lines = s.split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (heredoc !== null) {
      if (line.trim() === heredoc) heredoc = null;
      continue;
    }
    // Detect a heredoc marker on this line outside quotes before parsing its tokens (the body begins on the next line).
    let pendingHeredoc = null;
    let isCmdLine = !hashComments || /^\s*(?:cmd(?:\.exe)?)\b/i.test(line);
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        cur += ch;
        if (ch === '\\' && quote === '"' && i + 1 < line.length) {
          cur += line[++i];
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '\\' && i + 1 < line.length) {
        cur += ch + line[++i];
        continue;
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
      // Shell comment: unquoted `#` at start of line or after whitespace/operator ends this line (except inside cmd.exe).
      if (!isCmdLine && ch === '#' && (i === 0 || /[\s;|&(]/.test(line[i - 1]))) break;
      // Heredoc start: `<<EOF`, `<<-EOF`, `<<'EOF'`, `<<"EOF"` (never `<<<` here-string or arithmetic `((1 << x))`).
      if (arithDepth === 0 && ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
        const m = /^<<-?\s*(?:(['"])([A-Za-z_][\w-]*)\1|([A-Za-z_][\w-]*))(?=$|[\s;|&>])/.exec(line.slice(i));
        if (m) {
          pendingHeredoc = m[2] ?? m[3];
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
    if (!quote) {
      pushPipeline();
      if (pendingHeredoc) heredoc = pendingHeredoc;
    } else {
      cur += '\n';
    }
  }
  pushPipeline();
  return pipelines;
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

/** True when a downstream pipe command narrows an env listing to safe non-secret prefixes only (strict flag allowlist). */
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
    if (!raw || /[\s,]/.test(raw) || SECRET_FILTER_WORD.test(raw)) return false;
    const outerAnchored = /^\^/.test(raw) || /=(\$)?$/.test(raw);
    const stripped = raw.replace(/^\^/, '').replace(/=?\$?$/, '').replace(/^\((.*)\)$/, '$1');
    const rawAlts = stripped.split('|');
    return (
      rawAlts.length > 0 &&
      rawAlts.every((rawAlt) => {
        const anchored = outerAnchored || /^\^/.test(rawAlt) || /=(\$)?$/.test(rawAlt);
        const alt = rawAlt.replace(/^\^/, '').replace(/=?\$?$/, '');
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alt) || !SAFE_ENV_PREFIX.test(alt)) return false;
        if (SHORT_EXACT_SAFE.test(alt) && !anchored) return false;
        return true;
      })
    );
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
  const tokens = tokenize(segment).filter((t) => t !== '(' && t !== ')');
  // Leading env assignments and sudo are not the program.
  let i = 0;
  while (i < tokens.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i]) || /^sudo$/i.test(tokens[i]))) i++;
  if (i >= tokens.length) return null;
  const program = programOf(tokens[i]);
  const args = tokens.slice(i + 1);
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
  if (depth < 2 && SHELLS.has(program)) {
    const flagIdx = args.findIndex((a) => /^(?:-[a-z]*c|-command|\/c)$/i.test(a));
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

/**
 * The rule a command line hits, or null: env-file-read, key-file-read or env-dump. Never the command or a path.
 * @param {string} command
 * @returns {string|null}
 */
function readRule(command, depth = 0, opts = {}) {
  const s = String(command ?? '');
  if (s.length > 8000) return null;
  for (const pipeline of splitPipelines(s, opts)) {
    for (let i = 0; i < pipeline.length; i++) {
      const rule = segmentRule(pipeline[i], depth);
      if (!rule) continue;
      if (rule === 'env-dump' && i + 1 < pipeline.length && isSafeEnvFilter(pipeline[i + 1])) continue;
      return rule;
    }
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

module.exports = { MODES, RULES, modeOf, fileRule, globRule, expandGlobBraces, globBaseToRegex, readRule, blockReason, counts };
