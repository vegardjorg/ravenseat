// =============================================================
// approval/shellWrites.js: the targets of a shell write, read word by word (PERM-12B r4), and the finding for a
// shell line that writes an owner record. Pure.
// Split out of lib/approvalAsk.js (SPLIT-APPROVAL-1), which re-exports the public names; no behaviour change.
// =============================================================
'use strict';

const { SPENT_DIR, ownerRecordPlaces, recordReason, RECORD_REDIRECT, RECORD_WRITES, spentWitnessFile } = require('./spend.js');

// ---- PERM-12B r4: the targets of a shell write, read word by word ---------------------------------------------------

/** A shell command that removes or moves (its targets count as sources too: a folder above a record is risky). */
const SHELL_REMOVE = new Set(['rm', 'rmdir', 'rd', 'del', 'erase', 'unlink', 'shred', 'remove-item', 'ri', 'mv', 'move',
  'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni', 'robocopy', 'rsync', 'xcopy']);
/** A shell command that writes, copies over or creates a file. */
const SHELL_WRITE = new Set(['cp', 'copy', 'copy-item', 'cpi', 'tee', 'touch', 'truncate', 'dd', 'install', 'ln', 'sponge',
  'tar', 'new-item', 'ni', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'clear-content']);
/** cmd.exe style commands: a /x word is a switch, not a path. */
const CMD_SWITCHES = new Set(['rd', 'rmdir', 'del', 'erase', 'robocopy', 'xcopy', 'copy', 'move', 'ren', 'rename']);
/** Words that only lead a command (the command is the next word). */
const SHELL_LEAD = new Set(['sudo', 'doas', 'env', 'command', 'exec', 'nohup', 'time', 'nice', 'timeout', 'stdbuf', '!',
  '{', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', 'builtin']);
/**
 * SHELLWRITES-PREFIX-1 (outside audit 18.12): per lead word, its options that take the next word as their value (sudo
 * -u root, env -u X, nice -n 5, timeout -s KILL, exec -a name, stdbuf -o L). Every other option word (one that starts
 * with -) is skipped alone by rule, so a lead word's flags never hide the command after them.
 */
const LEAD_VALUE = {
  sudo: /^(?:-[ugpCDrtURT]|--(?:user|group|prompt|close-from|chdir|host|role|type|other-user|command-timeout))$/,
  doas: /^-[uC]$/,
  env: /^(?:-[uC]|--(?:unset|chdir))$/,
  nice: /^(?:-n|--adjustment)$/,
  timeout: /^(?:-[sk]|--(?:signal|kill-after))$/,
  stdbuf: /^(?:-[ioe]|--(?:input|output|error))$/,
  exec: /^-a$/,
  time: /^(?:-[fo]|--(?:format|output))$/,
};
/** Lead words with one positional word before the command (timeout's duration). */
const LEAD_POSITIONAL = new Set(['timeout']);
/** env -S / --split-string runs its value as a command line: code built from text (fail closed). */
const ENV_SPLIT = /^(?:-[a-z]*S|--split-string(?:=|$))/;
/** PowerShell parameters whose value is text, not a path. */
const PS_VALUE = new Set(['-value', '-encoding', '-inputobject', '-itemtype', '-message', '-m']);

/**
 * GUARD-BONUS-TEXT-1 (FR-264): a whole line whose quotes bash can read in one way only: single quotes, double quotes with
 * no backtick, $(, ${ or $[ in them (each can hold quotes of its own), \' between them, and outside them no other \, no $,
 * backtick, #, < or (. Only on such a line is \' a literal quote, so 'it'\''s; $x' is one argument. Any other line is read
 * as before. HOLD-YES-1 (FR-272): in double quotes a \ takes the next character with it and a $name is allowed, so an
 * owner line with \" in it no longer turns the task text beside it into commands.
 */
const SURE_QUOTES = /^(?:'[^']*'|"(?:[^"\\$`]|\\[^\r\n]|\$(?![({[]))*"|\\'|[^'"\\$`#<(])*$/;

/**
 * PERM-12B r4: a small shell lexer for what a line writes: [{ words, targets }], each word { text, unread } (unread:
 * part only known at run time, quoted: how many of its characters came from quotes, param: 'text' or 'number' for a shell
 * parameter such as $1 or $? in double quotes). Here-document bodies are skipped.
 * Never throws. shell 'bash': SURE_QUOTES applies. pairs: \\ in double quotes is one \ (shellWriteReach).
 */
function shellCommands(text, shell = null, pairs = false) {
  const sure = shell === 'bash' && SURE_QUOTES.test(text);
  const cmds = [];
  let cur = { words: [], targets: [] };
  let w = null;
  let into = 'words'; // where the next word goes: words, targets, or drop (an input file, a here-string, a dup)
  const docs = [];
  const n = text.length;
  const word = () => (w ??= { text: '', unread: false });
  const flush = () => {
    if (!w) return;
    if (/%[A-Za-z_]\w*%/.test(w.text)) w.unread = true;
    if (into === 'targets') {
      // a dup (&1, -) is no file, and PowerShell's $null is no file either
      if (!/^&?\d*-?$/.test(w.text) && !/^\$null$/i.test(w.text)) cur.targets.push(w);
    } else if (into === 'words') cur.words.push(w);
    into = 'words';
    w = null;
  };
  // SHELLWRITES-QUOTE-FP-1: the text line (split at \n) the command ends on, counted up to where the lexer stands.
  let row = 0;
  let seen = 0;
  const end = () => {
    flush();
    for (; seen < Math.min(i, n); seen++) if (text[seen] === '\n') row++;
    cur.row = row;
    if (cur.words.length || cur.targets.length) cmds.push(cur);
    cur = { words: [], targets: [] };
    into = 'words';
  };
  // From i at an opening ( of $( or <( / >(: the index after its matching ), quotes inside skipped.
  const closeParen = (i) => {
    let depth = 0;
    for (; i < n; i++) {
      const ch = text[i];
      if (ch === "'" || ch === '"') {
        const q = text.indexOf(ch, i + 1);
        if (q < 0) return n;
        i = q;
      } else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return i + 1;
    }
    return n;
  };
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === '\n') {
      end();
      i++;
      // A here-document body: skip lines up to the delimiter line.
      while (docs.length) {
        const { tag, dash } = docs.shift();
        while (i < n) {
          const eol = text.indexOf('\n', i);
          const line = text.slice(i, eol < 0 ? n : eol);
          i = eol < 0 ? n : eol + 1;
          if ((dash ? line.replace(/^\t+/, '') : line).trimEnd() === tag) break;
        }
      }
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      flush();
      i++;
      continue;
    }
    if (sure && ch === '\\') {
      if (!w?.text.includes('=')) word().splitName = true;
      word().text += "'";
      i += 2;
      continue;
    }
    // PS-READ-HOLD-1: a quote before the = splits the name in bash (`$i""d=1` runs $i), so it is no assignment (commandHead).
    if ((ch === "'" || ch === '"') && !w?.text.includes('=')) word().splitName = true;
    if (ch === "'") {
      const q = text.indexOf("'", i + 1);
      const s = text.slice(i + 1, q < 0 ? n : q);
      word().text += s;
      w.quoted = (w.quoted ?? 0) + s.length;
      i = q < 0 ? n : q + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let s = '';
      for (; j < n && text[j] !== '"'; j++) {
        // HOLD-YES-1: on a sure line, and in the pairs reading, \\ is one \ too, so the " after it ends the string, as in bash.
        // FRICTION-CUT-1: \$ on a sure line is a $ that bash hands over, not a variable of its own.
        if (text[j] === '\\' && (text[j + 1] === '"' || text[j + 1] === '`' || ((sure || pairs) && text[j + 1] === '\\') || (sure && text[j + 1] === '$'))) {
          s += text[++j];
          continue;
        }
        if (text[j] === '`' || (text[j] === '$' && /[A-Za-z_{(@*]/.test(text[j + 1] ?? ''))) word().unread = true;
        // HOLD-YES-1 fix round 1 (M1): the other shell parameters. $? $# $$ hold a number; $1, $! and $- can be any text or
        // nothing. They do not set unread, so `bash -c "x; echo $?"` and `bash -c "awk '{print $1}' f"` stay readable scripts.
        else if (text[j] === '$' && /[0-9!?#$-]/.test(text[j + 1] ?? '')) word().param = /[?#$]/.test(text[j + 1]) ? w.param ?? 'number' : 'text';
        s += text[j];
      }
      word().text += s;
      w.quoted = (w.quoted ?? 0) + s.length;
      i = j + 1;
      continue;
    }
    if (ch === '`') {
      const q = text.indexOf('`', i + 1);
      // SHELLWRITES-ESC-CLASS-1 (M8, owner class 18.12): a pair never spans ; | & or a new line, so `Remove-`Item a;
      // Re`move-Item x` and `echo a`; rm x; `b` stay two commands here; bash's reading (the inside of a backtick
      // substitution run as commands) is read on its own (substitutionBodies), so either reading that writes asks.
      if (q < 0 || /[;|&\n]/.test(text.slice(i + 1, q))) {
        // M8 (review 18.12): a lone backtick is no substitution (bash refuses the line), so the line runs as PowerShell,
        // where it escapes the next character (Set-`Item): the rest of the line stays commands, never one hidden word.
        // An escaped ; | & still ends the command here (fail closed: a split the shell may not make only reads more).
        if (/[;|&]/.test(text[i + 1] ?? '')) {
          i++;
          continue;
        }
        // Fix round 1 (sec M3): PowerShell's backtick at a line end continues the line: it is a word break, no character.
        const eol = text[i + 1] === '\n' ? 1 : text[i + 1] === '\r' && text[i + 2] === '\n' ? 2 : 0;
        if (eol) {
          flush();
          i += 1 + eol;
          continue;
        }
        word().unread = true;
        // Fix round 1 (M1): bash may pair it with a later backtick, past a ; (`$en`v:CI=1;` runs $en): a split name too.
        // Fix round 2 (L1): with such a pair the word holds a substitution in bash (r`=1;echo m` f runs rm f).
        if (!word().text.includes('=')) {
          word().splitName = true;
          if (q >= 0) word().paired = true;
        }
        word().text += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      word().unread = true;
      word().text += text.slice(i, q + 1);
      i = q + 1;
      continue;
    }
    if (ch === '$' && text[i + 1] === '(') {
      const j = closeParen(i + 1);
      word().unread = true;
      word().text += text.slice(i, j);
      i = j;
      continue;
    }
    if (ch === '$' && /[A-Za-z_{0-9@*#]/.test(text[i + 1] ?? '')) word().unread = true;
    if (ch === '>' || (ch === '&' && text[i + 1] === '>') || (ch === '<' && text[i + 1] !== '<')) {
      // A redirection; a word of only digits (or * in PowerShell) right before it is its stream number.
      if (w && /^(?:\d+|\*)$/.test(w.text) && into === 'words') w = null;
      else flush();
      if (ch === '<') {
        i++;
        if (text[i] === '(') {
          i = closeParen(i); // <(...): a read, its inside never writes here
          continue;
        }
        into = 'drop';
        continue;
      }
      if (ch === '&') i++;
      i++;
      if (text[i] === '>') i++;
      if (text[i] === '|') i++;
      if (text[i] === '&') {
        // >&1 or >&-: a dup, no file
        i++;
        into = /\d|-/.test(text[i] ?? '') ? 'drop' : 'targets';
        continue;
      }
      if (text[i] === '(') {
        const j = closeParen(i);
        cur.targets.push({ text: text.slice(i - 1, j), unread: true });
        i = j;
        continue;
      }
      into = 'targets';
      continue;
    }
    if (ch === '<') {
      // << or <<- (here-document) or <<< (here-string)
      flush();
      i += 2;
      if (text[i] === '<') {
        i++;
        into = 'drop';
        continue;
      }
      const dash = text[i] === '-';
      if (dash) i++;
      while (text[i] === ' ' || text[i] === '\t') i++;
      const m = /^(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;|&<>()]+))/.exec(text.slice(i));
      if (m) {
        docs.push({ tag: m[1] ?? m[2] ?? m[3], dash });
        i += m[0].length;
      }
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')') {
      end();
      // PS-READ-HOLD-1: a lone & is PowerShell's call operator: `& $x=1 file` runs $x, it sets nothing (commandHead). In a
      // run of them each pair is &&, so an odd run ends in a call (`&&&$x=1`, fix round 1 L1).
      if (ch === '&' && text[i + 1] !== '&') {
        let from = i;
        while (text[from - 1] === '&') from--;
        if ((i - from) % 2 === 0) cur.called = true;
      }
      i++;
      continue;
    }
    word().text += ch;
    i++;
  }
  end();
  return cmds;
}

/** A path as the guard compares it: / for \, lower case, Git Bash /c/ as c:/, no trailing /, . and .. folded. */
function shellPathForm(p, platform) {
  let s = String(p).replace(/\\/g, '/').toLowerCase();
  if (platform === 'win32') s = s.replace(/^\/([a-z])(?=\/|$)/, '$1:');
  const abs = s.startsWith('/') || /^[a-z]:(?:\/|$)/.test(s);
  const parts = [];
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && parts.length && parts[parts.length - 1] !== '..') {
      if (!(abs && parts.length === 1 && /^[a-z]:$/.test(parts[0]))) parts.pop();
      continue;
    }
    parts.push(seg);
  }
  if (!abs) return parts.join('/') || '.';
  return s.startsWith('/') ? `/${parts.join('/')}` : parts.join('/');
}
const isAbsForm = (s) => s.startsWith('/') || /^[a-z]:(?:\/|$)/.test(s);
const segsOf = (s) => (s === '/' ? [''] : s.split('/'));
const GLOB = /[*?]|\[[^\]]+\]/;

/** A glob segment as a regex (whole segment); a pattern that does not compile matches anything (fail closed). */
function globSegment(seg) {
  if (!GLOB.test(seg)) return (s) => s === seg;
  try {
    let re = '';
    for (let k = 0; k < seg.length; k++) {
      const c = seg[k];
      if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else if (c === '[' && seg.indexOf(']', k + 2) > 0) {
        const close = seg.indexOf(']', k + 2);
        const body = seg.slice(k + 1, close).replace(/^!/, '^').replace(/\\/g, '\\\\');
        re += `[${body}]`;
        k = close;
      } else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    const rx = new RegExp(`^${re}$`);
    return (s) => rx.test(s);
  } catch {
    return () => true; // error-ignored: an unreadable pattern matches anything, so it asks
  }
}

/**
 * PERM-12B r4: the place ('t' transcript folder, 's' spent record) a write target can reach, or null: the place, inside
 * it, or above it for a remove (any write for 't'); globs match per segment; without cwd a relative path matches ends.
 * WIN-NAMES-ALL-1: on win32 the names as Windows opens them count too (cmd writes x. to x). Both readings are checked,
 * since a colon in a glob ([o:]*) is no stream.
 */
function targetReach(target, kind, { places, cwd, platform }) {
  let form = shellPathForm(target.replace(/^~(?=\/|\\|$)/, () => require('node:os').homedir()), platform);
  if (!isAbsForm(form) && cwd) form = shellPathForm(`${cwd}/${form}`, platform);
  const opened = require('../pathKey.js').windowsNames(form, platform);
  return formReach(form, kind, places) ?? (opened === form ? null : formReach(opened, kind, places));
}

/** targetReach for one reading of the path (a shellPathForm). */
function formReach(form, kind, places) {
  const glob = GLOB.test(form);
  for (const [name, place] of places) {
    const above = kind === 'remove' || name === 't';
    const ps = segsOf(place);
    if (isAbsForm(form)) {
      const gs = segsOf(form);
      const k = gs.indexOf('**');
      const upto = k >= 0 ? k : gs.length;
      let ok = true;
      for (let j = 0; j < Math.min(upto, ps.length) && ok; j++) ok = globSegment(gs[j])(ps[j]);
      if (!ok) continue;
      if (k >= 0 && k <= ps.length) return name; // ** after a matching start reaches everything below
      if (gs.length >= ps.length || above) return name;
      continue;
    }
    // Relative and no cwd: match the end of the place's path (or a folder above it).
    if (/^\.\.?(?:\/\.\.)*$/.test(form)) {
      if (above) return name;
      continue;
    }
    const gs = segsOf(form);
    for (let end = ps.length; end >= gs.length; end--) {
      const tail = ps.slice(end - gs.length, end);
      if (!gs.every((g, j) => globSegment(g)(tail[j]))) continue;
      if (end === ps.length || above) return name;
    }
    if (glob) {
      // a relative wildcard whose start could sit inside the place (cwd unknown): every segment must fit some
      // segment of the place's path, so `owner-said-sp*` reaches the record and `*.log` does not
      if (gs.every((g) => ps.some((p) => globSegment(g)(p)))) return name;
    }
  }
  return null;
}

/** AUD-B3-6 (B18): sc.exe's verbs that read or start and stop a service (the PowerShell alias sc is Set-Content). */
const SC_VERB = /^(?:query|queryex|qc|qdescription|qfailure|qfailureflag|qsidtype|qprivs|qtriggerinfo|qpreferrednode|qmanagedaccount|qprotection|quserservice|start|stop|pause|continue|interrogate|getdisplayname|getkeyname|enumdepend|sdshow|showsid)$/i;

/**
 * AUD-B3-6 (B18): does this tar only list (-t or --list, as a bundled first word too: `tzf`)? Only the short options
 * t v f z j J a C and a few long ones are allowed with it; any other (a mode that writes, an option that runs a program
 * or writes a file) keeps it a write.
 */
function tarLists(args) {
  const words = args.map((a) => a.text);
  const long = words.filter((t) => t.startsWith('--'));
  if (long.some((t) => !/^--(?:list|file|gzip|gunzip|bzip2|xz|zstd|verbose|wildcards|directory|exclude|null|force-local|ignore-case)(?:=|$)/i.test(t))) return false;
  const letters = words.filter((t, k) => /^-[A-Za-z]/.test(t) || (k === 0 && /^[A-Za-z]+$/.test(t))).join('').replace(/-/g, '');
  return (long.some((t) => /^--list$/i.test(t)) || letters.includes('t')) && /^[tvfzjJaC]*$/.test(letters);
}

/**
 * BATCH-S26 r2 (owner design, sec M1 class): a run-time part in a name: an expansion ($, %VAR%, !VAR!), a command
 * substitution (`…`, $(…)), a brace, glob or subscript, a splat (@) or a concatenation (+).
 */
const RUNTIME = /[$`%!@(){}[\]*?+]/;
/** Bash commands that set (or remove) the variables named by their arguments: each argument's name part is checked. */
const NAME_ARGS = /^(?:declare|typeset|export|local|readonly|let|unset)$/i;
/** Bash commands whose every argument may name a variable (read -a arr, mapfile arr, getopts spec name). */
const ALL_ARGS = /^(?:read|mapfile|readarray|getopts)$/i;
/** PowerShell cmdlets (and aliases) that set, remove or write a variable or an env: item named by -Name/-Path or the first argument. */
const PS_NAMED = /^(?:set|set-variable|sv|new-variable|nv|clear-variable|clv|remove-variable|rv|get-variable|gv|set-item|si|new-item|ni|remove-item|ri|rm|del|erase|clear-item|cli|rename-item|rni|move-item|mi|copy-item|cpi|set-content|sc|add-content|ac|clear-content|clc|set-itemproperty|sp|new-itemproperty)$/i;
/** PowerShell options whose next word is a value, not a name (an unknown option counts as a switch: fail closed). */
const PS_VALUE_OPT = /^-(?:value|itemtype|type|encoding|scope|option|description|visibility|filter|include|exclude|credential|stream|delimiter)$/i;
/** PowerShell options whose next word is the name or path. */
const PS_NAME_OPT = /^-(?:name|n|path|p|literalpath|lp|pspath|destination|newname)$/i;

/** Words after which the next word is still at command position (a prefix or a keyword that starts a command). */
const COMMAND_PREFIX = /^(?:env|sudo|doas|builtin|command|exec|nohup|time|nice|stdbuf|timeout|xargs|then|do|else|elif|if|while|until)$/i;

/**
 * A word read as a command word: the grouping and negation in front of it taken off, then every \ and backtick in it
 * (M8, review 18.12: bash runs `\printf` and `pr\intf` as printf, PowerShell runs Set-`Item as Set-Item).
 */
const commandWord = (w) => w.replace(/^[({!`]+/, '').replace(/[\\`]/g, '');
/** SHELLWRITES-ESC-CLASS-1: an option word as the shell reads it: every \ and backtick taken out (\-v, -\v and -`v are -v). */
const optionWord = (w) => String(w ?? '').replace(/[\\`]/g, '');

/**
 * SHELLWRITES-ESC-CLASS-1 (M8, owner class 18.12): the names a command word can run as, lower case, with .exe .cmd .bat
 * .com taken off: with every \ and backtick taken out (bash runs r\m and \rm as rm, PowerShell runs Re`move-Item as
 * Remove-Item), and as its last path segment (C:\tools\rm.exe is rm). A caller counts the word as a command when any
 * form is one, so an escape never hides a command the guard knows.
 */
function nameForms(text) {
  const plain = (s) => s.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/, '');
  const t = String(text ?? '').replace(/^[({!]+(?=.)/, '');
  // cmd.exe's ^ escapes too (de^l is del); in bash a ^ is literal, so the extra form only reads more (fail closed).
  return [...new Set([plain(t.replace(/[\\`^]/g, '')), plain(t.replace(/[`^]/g, '').replace(/\\/g, '/').split('/').pop())])];
}
const namedOneOf = (text, set) => nameForms(text).some((f) => set.has(f));
/**
 * SHELLWRITES-ESC-CLASS-1: a lexed word whose text is only known at run time ($x, $(…), `…`, %X%); a word that is only
 * escaped (PowerShell's lone backtick, Set-`Item) keeps no backtick in its text and is read by its name forms instead.
 * A $ the lexer left read ($'\x72m', bash's ANSI-C quote, which runs as rm) counts too.
 */
const builtAtRunTime = (w) => !!w && (w.paired ? true : w.unread ? /[$%`]/.test(w.text) : w.text.includes('$'));

/**
 * SHELLWRITES-ESC-CLASS-1: the bodies of the command substitutions on a raw line ($(…), <(…), >(…) and `…`), read as
 * bash runs them: a backtick pair may span ; | & and new lines here, a backtick after an odd run of \ is literal.
 * SHELLWRITES-QUOTE-FP-1 (outside audit 18.12): text in single quotes is literal in bash and PowerShell, so a '`…`' or
 * '$(…)' there is no body. The quotes are read the bash way (\ escapes) and the PowerShell way (a backtick escapes):
 * a body either reading finds is read (fail closed). Double quotes keep their bodies. Pure.
 */
function substitutionBodies(text, shell = null) {
  const out = new Set();
  // GUARD-RECORD-TOOL-1: with a known tool only that shell's quotes count. A comment, a here-document or here-string and
  // bash's $'…' are not read exactly here, so a line with one keeps both readings (fail closed).
  if (shell && !/#|<<|@['"]|\$'/.test(text)) {
    for (const after of ['quoted', 'bare', 'max']) for (const b of substitutionScan(text, shell === 'powershell' ? 'ps' : 'bash', after, shell === 'powershell')) out.add(b);
    return [...out];
  }
  // AUDIT-1812E-HOTFIX-1 (c): where the scan goes on after a $( body: at its end with quotes honoured, without, or the
  // larger one; each reading keeps its own quote state, so a skipped " never flips the rest of the line.
  for (const mode of ['bash', 'ps']) for (const after of ['quoted', 'bare', 'max']) for (const b of substitutionScan(text, mode, after)) out.add(b);
  return [...out];
}

// AUDIT-1812E-HOTFIX-1 (b): PowerShell reads the curly and low quotes as ' and " (one UTF-16 unit each, same length).
const psQuotes = (s) => s.replace(/[‘’‚‛]/g, "'").replace(/[“”„]/g, '"');

function substitutionScan(raw, mode, after = 'max', escapes = false) {
  const out = [];
  // escapes: a backtick is only PowerShell's escape, so the text after one runs nothing by itself. Text that holds a
  // group, a block, a redirect or a new command is still read, since the lexer may have taken it as one word (fail closed).
  const pair = (body) => {
    if (!escapes || /[(){};|&<>\r\n]/.test(body)) out.push(body);
  };
  const text = mode === 'ps' ? psQuotes(raw) : raw;
  const n = text.length;
  let open = -1;
  let inDouble = false;
  for (let i = 0; i < n; i++) {
    const ch = text[i];
    if (open < 0) {
      // AUDIT-1812E-HOTFIX-1 (a): bash's ANSI-C quote $'…', where \ escapes the next character, ends at the first
      // unescaped single quote. A \$ is a literal $ (an even run of \ before it leaves it a $).
      if (mode === 'bash' && ch === "'" && !inDouble && text[i - 1] === '$' && /(?:^|[^\\])(?:\\\\)*$/.test(text.slice(0, i - 1))) {
        let j = i + 1;
        while (j < n && text[j] !== "'") j += text[j] === '\\' ? 2 : 1;
        if (j < n) {
          i = j;
          continue;
        }
      }
      // The escape of each reading: bash's \ before a quote or \, PowerShell's backtick before a quote.
      if (mode === 'bash' && ch === '\\' && /['"\\]/.test(text[i + 1] ?? '')) {
        i++;
        continue;
      }
      if (mode === 'ps' && ch === '`' && /['"]/.test(text[i + 1] ?? '')) {
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = !inDouble;
        continue;
      }
      if (ch === "'" && !inDouble) {
        const q = text.indexOf("'", i + 1);
        // An unclosed quote: the shell refuses the line; read on (fail closed).
        if (q >= 0) {
          i = q;
          continue;
        }
      }
    }
    if (ch === '`') {
      let k = i - 1;
      while (k >= 0 && text[k] === '\\') k--;
      if ((i - 1 - k) % 2 === 1) continue;
      if (open < 0) open = i;
      else {
        pair(raw.slice(open + 1, i));
        open = -1;
      }
    } else if (open < 0 && (ch === '$' || ch === '<' || ch === '>') && text[i + 1] === '(') {
      // Its end with the quotes inside honoured and with them ignored: both bodies are read (a quote can not hide a
      // command from one reading without showing it to the other).
      const ends = [true, false].map((quoted) => {
        let depth = 0;
        for (let j = i + 1; j < n; j++) {
          const c = text[j];
          if (quoted && (c === "'" || c === '"')) {
            const q = text.indexOf(c, j + 1);
            if (q < 0) return n;
            j = q;
          } else if (c === '(') depth++;
          else if (c === ')' && --depth === 0) return j;
        }
        return n;
      });
      for (const j of new Set(ends)) out.push(raw.slice(i + 2, j));
      i = after === 'quoted' ? ends[0] : after === 'bare' ? ends[1] : Math.max(...ends);
    }
  }
  // An unpaired backtick: bash reads the rest of the line as its body (the line fails there, but fail closed).
  if (open >= 0) pair(raw.slice(open + 1));
  return out.filter((b) => b.trim());
}

/**
 * A name or path argument of a variable-setting command is readable: no run-time part, or a temp folder path ($TMP/…,
 * ${TEMP}\…, $env:TMP\…) whose rest is literal (a file in the temp folder, never a variable or env: item).
 */
function literalName(word) {
  if (!RUNTIME.test(word)) return true;
  const m = /^\$(?:\{(?:TMP|TEMP)\}|env:(?:TMP|TEMP)|(?:TMP|TEMP))([/\\].*)$/i.exec(word);
  return !!m && !RUNTIME.test(m[1]);
}

/**
 * autonomi-RV15: the text without the npm scopes (`@scope/`) in the plain arguments of a package manager command, which
 * the splat check would read as @scope. Any other @name, also after a run-time part of the same command, stays.
 */
function withoutScopes(text) {
  return text.replace(/(?:^|[;&|\n])\s*(?:npx|npm|pnpm|pnpx|yarn|bunx?)\s[^;&|\n(){}`$]*/gi, (part) => part.replace(/(\s)@[\w.-]+\//g, '$1'));
}

/**
 * BATCH-S26 r2 (owner design 18.12: close the class by failing closed, not by a longer deny list): can the line (quotes
 * and \ escapes taken out, backticks kept) set or name a variable whose name is only known at run time? Any of:
 * - an assignment whose name holds a run-time part (`T${e}MP=`, `$'\x54MP'=`, `T$(:)MP=`, `T{M,}P=`, T`MP=);
 * - a bash variable-setting command in ANY position (after ;, &&, |, {, (, !, a backtick, or a prefix such as env, sudo,
 *   builtin, command, then, do) whose name argument holds one: declare/export/local/... (the part before =, `export
 *   P=$HOME/bin` passes), read/mapfile (any argument), printf -v NAME and the attached printf -vNAME, for/select NAME;
 * - a nameref (declare -n / local -n) or a PowerShell cmdlet (Set-Variable, Set-Item env:…, New-Item, Remove-Item, ...)
 *   whose name or path argument holds one, unless it is a literal path in the temp folder;
 * - an indirect expansion that assigns (${!n:=…}), an arithmetic context with an expansion ((( $n = 1 )), $[…]), a
 *   splat (@p), the session state API (PSVariable, SessionState), or a sourced file (source, .).
 * Then no name check can prove the line leaves the temp folder variable alone, so the caller fails closed. A line with
 * only literal names (`rm -rf "$TMP/x"`, `set -e`, `A=1 rm …`, `export P=$HOME/bin`) is not hit. Pure.
 */
function nameBuiltAtRunTime(text, { env = process.env, line = text } = {}) {
  for (const m of text.matchAll(/(?:^|[\s;&|({!])([^\s=;&|]+?)\+?=/g)) {
    // autonomi-RV15: `rm -rf "$TMP/a=b"` is a path with an = in it (literalName), not an assignment.
    if (!m[1].startsWith('-') && !literalName(m[1])) return true;
  }
  if (/\$\{!|\$\[|(?:^|[^\w$])@\w|PSVariable|SessionState/i.test(withoutScopes(text))) return true;
  if (/\(\([^)]*[$`]/.test(text)) return true;
  for (const seg of text.split(/[;&|\n]+/)) {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    let cmdPos = true;
    for (let k = 0; k < words.length; k++) {
      const cmd = commandWord(words[k]);
      const args = words.slice(k + 1);
      // BATCH-S26 r3 (tests M1): source and . count only at command position (segment start, after an opener such as
      // { ( ! ` $(, or after a prefix, its options and A=1 words), so `cp -r . "$TMP/x"` and `tar … .` pass.
      const atCmd = cmdPos || /^(?:[({!`]|\$\()/.test(words[k]);
      // Fix round 1 (review L2): PowerShell's `$x = Cmd …` is an assignment when bash's x can hold no command
      // (psAssigns, as writeTargets reads it): the command is the word after the =.
      if (atCmd && /^\$[\w:]+$/.test(words[k]) && /^[-+*/]?=$/.test(words[k + 1] ?? '') && psAssigns(words[k], { line, env })) {
        k++;
        cmdPos = true;
        continue;
      }
      const head = cmd.replace(/^\$\(/, '');
      if (atCmd && /^(?:source|\.)$/.test(head)) return true;
      // SHELLWRITES-ESC-CLASS-1 (owner class 18.12): a command name built at run time ($c, $'\x70rintf', %C%) can be
      // any variable-setting command, so no name check here can clear the line (a $(…) opener is read by its inside).
      if (atCmd && !/^(?:-|[A-Za-z_]\w*\+?=)/.test(head) && /[$%]/.test(head.replace(/[)`]+$/, ''))) return true;
      cmdPos = atCmd && (head === '' || COMMAND_PREFIX.test(head) || head.startsWith('-') || /^\d+[smhd]?$/.test(head) || /^[A-Za-z_]\w*\+?=/.test(head));
      if (/^(?:for|select)$/i.test(cmd) && args.length && RUNTIME.test(args[0])) return true;
      if (NAME_ARGS.test(cmd)) {
        if (args.some((a) => RUNTIME.test(a.split('=')[0].replace(/\+$/, '')))) return true;
        // declare -n ref=$v: the target name is the value.
        if (args.some((a) => /^-\w*n/.test(optionWord(a))) && args.some((a) => RUNTIME.test(a))) return true;
      }
      if (ALL_ARGS.test(cmd) && args.some((a) => RUNTIME.test(a))) return true;
      if (/^printf$/i.test(cmd)) {
        for (let j = 0; j < args.length; j++) {
          // SHELLWRITES-ESC-CLASS-1: an option read as the shell reads it (\-v, -\v, \-v${n}MP are -v).
          const a = optionWord(args[j]);
          if (!a.startsWith('-')) break;
          if (a === '-v' && RUNTIME.test(args[j + 1] ?? '')) return true;
          if (/^-v./.test(a) && RUNTIME.test(a.slice(2))) return true;
        }
      }
      if (PS_NAMED.test(cmd)) {
        let positional = false;
        for (let j = 0; j < args.length; j++) {
          const a = args[j];
          // SHELLWRITES-ESC-CLASS-1: the option part read with its escapes taken out (-Pa`th), the value as written.
          const attached = /^(-[\w`\\-]+):(.*)$/.exec(a);
          const o = optionWord(a);
          if (attached) {
            if (!PS_VALUE_OPT.test(optionWord(attached[1])) && !literalName(attached[2])) return true;
          } else if (/^-[\w-]*$/.test(o)) {
            if (PS_VALUE_OPT.test(o)) j++;
            else if (PS_NAME_OPT.test(o) && !literalName(args[j + 1] ?? '')) return true;
            else if (PS_NAME_OPT.test(o)) j++;
          } else if (!positional) {
            positional = true;
            if (!literalName(a)) return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * AUD-B3-6 (B18): a target that starts with the temp folder variable ($TMP, ${TEMP}, PowerShell $env:TMP) and holds no
 * other run-time part, read as the temp folder (`tmp`) plus the rest; null when the line sets that variable itself or
 * the word is anything else (it stays unread; $TMPDIR too, which HF2-OWNER B3a pins as a variable that asks).
 */
function tempWord(word, { tmp, line, env = process.env }) {
  if (!word.unread || !tmp) return null;
  const m = /^\$(?:\{(TMP|TEMP)\}|(TMP|TEMP)(?![\w}]))(.*)$/.exec(word.text) ?? /^\$env:(TMP|TEMP)()(?!\w)(.*)$/i.exec(word.text);
  if (!m) return null;
  const name = m[1] || m[2];
  const rest = m[3];
  if (rest && !/^[/\\]/.test(rest)) return null;
  if (/[$`%]/.test(rest)) return null;
  // Fix round 2 (sec M3): only a variable the environment really sets, never a `..` step out of it, and never on a
  // line that names the variable any other way than reading it ($TMP, ${TMP}, $env:TMP): an assignment, printf -v,
  // read, for … in, unset or export can change what it holds.
  if (!env?.[name] || /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(rest)) return null;
  // autonomi-RV12 (sec M3): the name checks read the line with its quotes and escapes taken out, as the shell joins
  // the word (T"M"P=x, T\MP=x and PowerShell's T`MP are TMP=x); a line that evaluates text (eval, Invoke-Expression,
  // iex) can build any name at run time, so it keeps the word unread.
  const text = String(line ?? '').replace(/["'`\\]/g, '');
  if (/(?:^|[^\w-])(?:eval|iex|invoke-expression)(?![\w-])/i.test(text)) return null;
  // BATCH-S26 r2: the run-time name check keeps backticks (a command substitution, or PowerShell's escape: either way
  // the name is not plainly literal). M8 (review 18.12): the backslash stays as written, so `\printf` is not `/printf`;
  // the command word drops it (commandWord) and literalName reads $env:TMP\x as the temp folder.
  if (nameBuiltAtRunTime(String(line ?? '').replace(/["']/g, ''), { env, line: String(line ?? '') })) return null;
  if (new RegExp(`(?:^|[^\\w])${name}\\s*=`, 'i').test(text)) return null;
  const bare = text.replace(new RegExp(`\\$(?:\\{${name}\\}|env:${name}|${name})(?!\\w)`, 'gi'), '');
  if (new RegExp(`(?:^|[^\\w.$])${name}(?![\\w.])`).test(bare)) return null;
  // AUD-B3-6F: PowerShell's env: names ignore case (Set-Item env:tmp, Remove-Item Env:Tmp), and .NET sets one by a
  // string ([Environment]::SetEnvironmentVariable('tmp', …)).
  if (new RegExp(`env:${name}(?!\\w)`, 'i').test(bare) || /SetEnvironmentVariable/i.test(bare)) return null;
  return { text: `${tmp}${rest}`, unread: false };
}

/**
 * The words of a simple command from its command word on (lead words, A=1 and PowerShell's `$x =` taken off), and
 * whether xargs feeds it. SHELLWRITES-ESC-CLASS-1: a lead word is read by its name forms (\sudo, x`args).
 */
/**
 * PWSH-ASSIGN-RED-1: a PowerShell variable set to a constant in one word: `$x=$null`, `$x=$true`, `$x=$false`, `$x=3`.
 * PS-READ-HOLD-1: `$env:CI=1` too, as `$env:CI = 1` (bash, with no $env set, looks for a program named `:CI=1`).
 */
const PS_CONST_ASSIGN = /^\$(?:env:)?[A-Za-z]\w*=(?:\$(?:null|true|false)|-?\d+(?:\.\d+)?)$/i;

function commandHead(cmd, ctx = {}) {
  const words = cmd.words.slice();
  let fed = false;
  let code = false;
  let called = !!cmd.called;
  while (words.length) {
    if (words[0].paired) break; // only known at run time (notPlainCommand), so no lead word and no assignment
    const t = words[0].text.toLowerCase();
    const forms = nameForms(words[0].text);
    const lead = forms.find((f) => SHELL_LEAD.has(f));
    if (lead) {
      words.shift();
      if (lead === '{') called = false; // fix round 2 (M1): `& { $x = 1; … }` calls the block, not $x
      code = skipLeadOptions(words, lead) || code;
    } else if (/^[A-Za-z_]\w*=/.test(words[0].text) && !t.startsWith('-')) words.shift();
    else if (words[0].text.startsWith('$') && (called || words[0].splitName)) break; // a command, never an assignment
    else if (/^\$[\w:]+$/.test(words[0].text) && !words[1]?.paired && /^[-+*/]?=$/.test(words[1]?.text ?? '') && psAssigns(words[0].text, ctx)) {
      words.splice(0, 2); // PowerShell's $x = Cmd …: the command is the word after the =
    } else if (PS_CONST_ASSIGN.test(words[0].text) && psAssigns(words[0].text.split('=')[0], ctx)) {
      // PWSH-ASSIGN-RED-1: PowerShell's `$x=$null` (a constant, no space) is an expression statement and runs nothing.
      // Bash reads it as a command word, but with x unset there (psAssigns) its first field starts with `=`: no program.
      words.shift();
    }
    else if (forms.includes('xargs')) {
      fed = true;
      words.shift();
      while (words.length && optionWord(words[0].text).startsWith('-')) {
        const f = optionWord(words.shift().text);
        if (/^-[IdLnPsE]$/.test(f)) words.shift();
      }
    } else break;
  }
  return { words, fed, code };
}

/**
 * SHELLWRITES-PREFIX-1: takes a lead word's options (and their values, LEAD_VALUE) and its positional word (timeout's
 * duration) off the front of words, up to and with a `--`. Returns true when the options run text as code (env -S).
 */
function skipLeadOptions(words, lead) {
  const takes = LEAD_VALUE[lead];
  let code = false;
  while (words.length) {
    const f = optionWord(words[0].text);
    if (!f.startsWith('-') || f === '-') break;
    words.shift();
    if (f === '--') break;
    if (lead === 'env' && ENV_SPLIT.test(f)) code = true;
    if (takes?.test(f) && words.length) words.shift();
  }
  if (LEAD_POSITIONAL.has(lead) && words.length) words.shift();
  return code;
}

/**
 * SHELLWRITES-ESC-CLASS-1: is `$x = …` only PowerShell's assignment? Bash runs it as the command in $x, so it is read
 * as one only when bash's x can hold no command: the environment does not set it and the line names it nowhere else
 * (x=rm, read x, export x …). Else the word stays a command only known at run time (fail closed).
 */
function psAssigns(word, { line = '', env = process.env } = {}) {
  const name = word.slice(1).split(':')[0];
  // Fix round 3 (M1): a special or positional bash name ($0, $1, $_, $REPLY's kin set by the shell) is never read as
  // an assignment: bash fills it itself (bash -c '$0 = x' rm, set -- rm; $1 = x).
  if (!/^[A-Za-z]\w*$/.test(name) || env?.[name] !== undefined) return false;
  // Fix round 3 (M2): the line's words as the shell lexes them (quotes joined, so read "x", export "x=rm", declare
  // 'x'=rm and read \x name x, while a quoted "count: $count" does not). A word names x when, with \ and backticks
  // taken out, it is x, starts x= x+= x[, ends =x (a nameref r=x), or holds ${x / ${!x. The `$x = …` commands
  // themselves never set x in bash (the expansion comes first), so their words do not count.
  const assignment = new RegExp(`^\\$${name}(?::|$)`);
  const names = new RegExp(`^${name}(?:$|\\+?=|\\[)|=${name}(?:$|\\[)|\\$\\{!?${name}(?!\\w)`);
  // The lines readLine reads are lexed too: a shell's script argument after any lead word (env bash -c 'x=rm; $x = …')
  // and each command substitution body ($(x=rm; $x = …)). More than the cap: not an assignment (fail closed).
  const lines = [String(line)];
  for (let k = 0; k < lines.length; k++) {
    if (k >= 16) return false;
    lines.push(...substitutionBodies(lines[k]));
    for (const cmd of shellCommands(lines[k])) {
      if (assignment.test(cmd.words[0]?.text ?? '') && /^[-+*/]?=$/.test(cmd.words[1]?.text ?? '')) continue;
      if (cmd.words.some((w) => names.test(w.text.replace(/[\\`]/g, '')))) return false;
      const head = commandHead(cmd).words;
      if (head.length && namedOneOf(head[0].text, { has: (f) => SHELL_NAME.test(f) })) {
        for (const w of head.slice(1)) if (/[\s;&|]/.test(w.text)) lines.push(w.text);
      }
    }
  }
  return true;
}

/** PERM-12B r4: the targets a simple command writes, each `{ word, kind }`, or `{ fed: true }` for xargs. */
function writeTargets(cmd, ctx = {}) {
  const { words, fed } = commandHead(cmd, ctx);
  const out = cmd.targets.map((word) => ({ word, kind: 'write' }));
  if (!words.length) return out;
  // SHELLWRITES-ESC-CLASS-1 (M8, owner class 18.12): the command word by every name it can run as (nameForms).
  const names = nameForms(words[0].text);
  const name = names.find((f) => SHELL_REMOVE.has(f)) ?? names.find((f) => SHELL_WRITE.has(f))
    ?? names.find((f) => f === 'git' || f === 'find') ?? names[names.length - 1];
  const args = words.slice(1);
  // (A command word only known at run time never gets here: shellWriteReach asks on it, notPlainCommand.)
  let kind = SHELL_REMOVE.has(name) ? 'remove' : SHELL_WRITE.has(name) ? 'write' : null;
  // AUD-B3-6 (B18): a tar that only lists and sc.exe's service verbs (sc query) write no file.
  if ((name === 'tar' && tarLists(args)) || (name === 'sc' && SC_VERB.test(args[0]?.text ?? ''))) kind = null;
  let paths = args;
  if (name === 'git') {
    let j = 0;
    while (j < args.length && optionWord(args[j].text).startsWith('-')) j += /^-[Cc]$/.test(optionWord(args[j].text)) ? 2 : 1;
    if (optionWord(args[j]?.text).toLowerCase() !== 'clean' && !args[j]?.unread && args[j]?.param !== 'text') return out; // a subcommand only known at run time may be clean
    kind = 'remove';
    paths = args.slice(j + 1).filter((a) => !optionWord(a.text).startsWith('-'));
    if (!paths.length) paths = [{ text: '.', unread: false }];
  } else if (name === 'find') {
    // -exec / -execdir / -ok count only when the command they run removes or writes (PERM-12B-W M2)
    // (a lead word is skipped; a shell it runs counts, since its script is not read here)
    const runsWrite = (j) => {
      // AUDIT-1812F-AFTER-1: commandHead itself takes the lead words, their options, env's NAME=value words and xargs off.
      const { words: rest, code } = commandHead({ words: args.slice(j + 1) }, ctx);
      if (code) return true;
      // SHELLWRITES-ESC-CLASS-1: the command it runs by its name forms (-exec \rm), and one only known at run time counts
      if (builtAtRunTime(rest[0])) return true;
      return nameForms(rest[0]?.text ?? '').some((c) => SHELL_REMOVE.has(c) || SHELL_WRITE.has(c) || /^(?:(?:ba|z|da)?sh|cmd|pwsh|powershell)$/.test(c));
    };
    const writes = args.some((a, j) =>
      /^-(?:delete|fprint\w*)$/i.test(optionWord(a.text)) || (/^-(?:exec|execdir|ok|okdir)$/i.test(optionWord(a.text)) && runsWrite(j)));
    if (!writes) return out;
    kind = 'remove';
    // find's own options come before its paths: -H, -L, -P, -D <what> and -O<number>, on BSD and macOS also -E, -X, -d, -s,
    // -x (together too: -LE) and -f <path> or -f<path>, which is a path itself; one -- may end them
    let from = 0;
    const named = [];
    for (let t; (t = optionWord(args[from]?.text)); ) {
      if (/^-(?:[EHLPXdsx]+|O\d+)$/.test(t)) from++;
      else if (t === '-D') from += 2;
      else if (/^-[EHLPXdsx]*f$/.test(t)) {
        if (args[from + 1]) named.push(args[from + 1]);
        from += 2;
      } else {
        // -f<path>, unless the word is one of find's own tests and actions that start with -f (GNU reads those)
        const joined = /^-[EHLPXdsx]*f(?!(?:iles0-from|stype|ollow|printf?|print0|ls|lags|alse)$)(.+)$/.exec(t);
        if (!joined) break;
        named.push({ ...args[from], text: joined[1] });
        from++;
      }
    }
    if (optionWord(args[from]?.text) === '--') from++;
    const k = args.findIndex((a, j) => j >= from && /^[-(!]/.test(optionWord(a.text)));
    paths = [...named, ...args.slice(from, k < 0 ? args.length : k)];
    // An option not known here (one letter, or a capital first) may hide a path, and -files0-from reads the paths from a file.
    const hidden = args.find((a, j) => (j === from && /^-(?:.|[A-Z]\w*)$/.test(optionWord(a.text))) || optionWord(a.text) === '-files0-from');
    if (hidden) paths.push({ text: '.', unread: true });
    if (!paths.length) paths = [{ text: '.', unread: false }];
  }
  if (!kind) return out;
  if (fed) out.push({ fed: true });
  const lone = [];
  for (let j = 0; j < paths.length; j++) {
    const a = paths[j];
    const t = a.text;
    if (name === 'dd') {
      if (/^of=/i.test(t)) lone.push({ ...a, text: t.slice(3) });
      continue;
    }
    if (optionWord(t).startsWith('-')) {
      if (PS_VALUE.has(optionWord(t).toLowerCase())) j++;
      else if (/^--?[\w-]+=/.test(t)) lone.push({ ...a, text: t.slice(t.indexOf('=') + 1) });
      continue;
    }
    if (CMD_SWITCHES.has(name) && /^\/[a-z]+(?::\S*)?$/i.test(t)) continue;
    lone.push(a);
  }
  for (const word of lone) out.push({ word, kind });
  return out;
}

/** The commands that change the folder later commands on the line run in. */
const SHELL_CD = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location']);
/** HF2-OWNER (B3a): the most forms one word's brace lists may give before the word counts as unread (fail closed). */
const BRACE_MAX = 64;

/**
 * HF2-OWNER (B3a): a brace list as bash expands it: `{a,b}` gives each piece (nested lists too), a sequence `{1..3}` is a
 * wildcard for its one segment (its items hold no `/`). The word as written is kept too (a quoted brace is literal).
 * Null when it gives more than BRACE_MAX forms or a sequence holds a `/` (the word stays unread).
 */
function braceForms(text) {
  const out = new Set([text]);
  const todo = [text];
  while (todo.length) {
    const s = todo.pop();
    let open = -1;
    let close = -1;
    let commas = [];
    for (let i = 0; i < s.length && close < 0; i++) {
      if (s[i] !== '{') continue;
      let depth = 0;
      const at = [];
      for (let j = i; j < s.length; j++) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}' && --depth === 0) {
          close = j;
          break;
        } else if (s[j] === ',' && depth === 1) at.push(j);
      }
      if (close < 0) break; // no closing brace: the rest is literal
      const body = s.slice(i + 1, close);
      if (at.length || /\.\./.test(body)) {
        open = i;
        commas = at;
      } else close = -1; // `{}` or `{x}`: literal, look further on
    }
    if (open < 0) continue;
    const head = s.slice(0, open);
    const tail = s.slice(close + 1);
    const pieces = [];
    if (commas.length) {
      let from = open + 1;
      for (const c of [...commas, close]) {
        pieces.push(s.slice(from, c));
        from = c + 1;
      }
    } else {
      if (/[/\\]/.test(s.slice(open + 1, close))) return null;
      pieces.push('*');
    }
    for (const p of pieces) {
      const next = `${head}${p}${tail}`;
      if (out.has(next)) continue;
      out.add(next);
      if (out.size > BRACE_MAX) return null;
      todo.push(next);
    }
  }
  // Only the forms with no list left are what the shell writes; the word as written stays as the literal reading.
  return [...out].filter((f) => f === text || !/\{[^}]*(?:,|\.\.)[^}]*\}/.test(f));
}

/**
 * HF2-OWNER (B3a): the paths a write target can stand for, or null when the guard cannot read it. A Windows 8.3 short
 * name (RUNNER~1, inside a path, never the word's start, where bash reads ~1 as the folder stack) stands for one segment,
 * so it reads as `*` there; a brace list gives its pieces (braceForms). A variable, a substitution, xargs, a leading
 * ~N or ~user stay unread: such a word can still name any folder.
 */
function targetForms(word) {
  if (word.unread || word.param === 'text' || /^~[^/\\]/.test(word.text)) return null;
  const forms = /[{}]/.test(word.text) ? braceForms(word.text) : [word.text];
  if (!forms) return null;
  const out = [];
  for (const f of forms) {
    if (/^~[^/\\]/.test(f)) return null; // a piece that starts ~N or ~user (bash expands ~ after the braces)
    out.push(f.split(/([/\\])/).map((seg, k) => (k % 2 === 0 && /~\d/.test(seg) ? '*' : seg)).join(''));
  }
  return out;
}

/** PERM-12B-W: a cd-like command's new folder `{ cwd }`, `{ lost: true }` when unreadable, or null when no cd. */
function cdMove(cmd, cwd, platform) {
  const words = commandHead(cmd).words;
  // SHELLWRITES-ESC-CLASS-1: c\d and Set-`Location are cd too (nameForms).
  const names = words.length ? nameForms(words[0].text) : [];
  if (!names.some((f) => SHELL_CD.has(f))) return null;
  if (names.includes('popd') || names.includes('pop-location')) return { lost: true };
  const args = words.slice(1).filter((a) => !/^(?:-(?:[LPe@]|path|literalpath|passthru|stackname)|\/d)$/i.test(a.text));
  if (args.length > 1) return { lost: true };
  const a = args[0] ?? { text: '~', unread: false };
  if (a.text === '-' || GLOB.test(a.text)) return { lost: true };
  // HF2-OWNER (B3a): an 8.3 short name in the path (the CI runner's C:\Users\RUNNER~1\...) is a one-segment wildcard
  // in the new folder (targetForms); anything else the guard cannot read, a brace list included, loses the folder.
  const forms = targetForms(a);
  if (!forms || forms.length !== 1) return { lost: true };
  const form = shellPathForm(forms[0].replace(/^~(?=\/|\\|$)/, () => require('node:os').homedir()), platform);
  if (isAbsForm(form)) return { cwd: form };
  const next = cwd ? shellPathForm(`${cwd}/${form}`, platform) : form;
  if (!isAbsForm(next) && next.split('/')[0] === '..') return { lost: true };
  return { cwd: next };
}

/** SHELLWRITES-ESC-CLASS-1: the most nested command substitutions read; a deeper one asks (fail closed). */
const SUBS_MAX = 6;

/**
 * Fix round 1 (owner design 18.12, the general rule): a command word that is not a plain literal name, after the
 * escapes are read (nameForms): it holds a $ (a variable, ${IFS}, $(…)), a backtick (a substitution, or a PowerShell
 * pair across a space), a glob or brace (* ? [ {), or a cmd %X%. The test builtins [ and [[ are plain.
 */
const notPlainCommand = (w) => !!w.paired || !/^\[\[?$/.test(w.text) && (/[$`*?[{]/.test(w.text) || (w.unread && w.text.includes('%')));
const BUILT_COMMAND = 'from the shell through a command word only known when it runs (a variable, a substitution, a backtick, a glob or a brace), which the guard cannot read';
const BUILT_CODE = 'from the shell through code built from text (eval, Invoke-Expression, a shell that reads stdin or a script that is not literal, a git ! alias), which the guard cannot read';
const SHELL_NAME = /^(?:(?:ba|z|da|k|c|tc|fi|a)?sh|cmd|pwsh|powershell)$/;

/**
 * Fix round 1 (owner design 18.12): does this command run code built from text? eval / iex / Invoke-Expression, a
 * shell with no script (it reads stdin: `… | sh`), a -c / /c / -Command script that is not literal or nested past what
 * the guard reads, PowerShell's -EncodedCommand, or git -c alias.x='!…'. Else `{ inner, ps }`: the index of the word after
 * which a literal -c script starts (-1 for none), and whether PowerShell runs it.
 */
function codeFromText(words, depth) {
  const forms = words.length ? nameForms(words[0].text) : [];
  const is = (re) => forms.some((f) => re.test(f));
  if (is(/^(?:eval|iex|invoke-expression)$/)) return { code: true };
  const flags = words.map((x) => optionWord(x.text).toLowerCase());
  if (forms.includes('git')) {
    for (let k = 1; k < flags.length; k++) {
      const value = flags[k] === '-c' ? flags[k + 1] ?? '' : flags[k].startsWith('-c') ? flags[k].slice(2) : null;
      if (value !== null && /^alias\.[^=]*=\s*!/.test(value)) return { code: true };
    }
    return { inner: -1 };
  }
  if (!is(SHELL_NAME)) return { inner: -1 };
  // SHELLWRITES-PREFIX-1 (outside audit 18.12): PowerShell takes any prefix of a parameter name (-com, -encoded, and /
  // for -), so -EncodedCommand / -EncodedArguments and -Command / -CommandWithArgs are read by prefix, not by a list.
  const psParam = (x, ...names) => /^[-/]/.test(x) && x.length > 1 && names.some((n) => n.startsWith(x.slice(1)));
  if (is(/^(?:pwsh|powershell)$/) && flags.some((x) => x === '-ec' || psParam(x, 'encodedcommand', 'encodedarguments'))) return { code: true };
  // A short option cluster that holds c (bash -ce, sh -xc, -ec) takes the script as its next word.
  const inner =
    is(/^cmd$/) ? flags.findIndex((x) => x === '/c' || x === '/k')
      : is(/^(?:pwsh|powershell)$/) ? flags.findIndex((x, k) => k > 0 && (x === '-cwa' || psParam(x, 'command', 'commandwithargs')))
        : flags.findIndex((x, k) => k > 0 && /^-[a-z]*c[a-z]*$/.test(x));
  if (inner > 0) {
    const script = words.slice(inner + 1);
    // Fix round 2 (false ask): only a script the outer shell builds (an unread word) is code from text; a single-quoted
    // script is read as its own line, where a command word that is not plain still asks.
    const literal = script.length && !script.some((x) => x.unread) && script.map((x) => x.text).join(' ').trim() !== '-';
    return literal && depth < 2 ? { inner, ps: is(/^(?:pwsh|powershell)$/) } : { code: true };
  }
  // No script: a shell with only options (and no --version or --help) reads its commands from stdin.
  const args = flags.slice(1);
  if (args.some((x) => /^--?(?:version|help)$/.test(x) || x === '/?')) return { inner: -1 };
  return args.some((x) => !x.startsWith('-') && !/^\/[a-z]$/.test(x)) ? { inner: -1 } : { code: true };
}

/**
 * PERM-12B r4: why a shell line's write may reach an owner record (an unread target, or targetReach), or null.
 * Fix round 1 (sec M3): bash drops a backslash-newline before it reads the line (r\<LF>m is rm); PowerShell keeps it,
 * so both readings are checked.
 * HOLD-YES-1: `echo "C:\\"; $x …` hid the command after the ; (the \" of \\" was read as an escaped quote). Bash reads \\
 * in double quotes as one \, so such a line is read that way too, and either reading that writes asks.
 */
function shellWriteReach(text, ctx, depth = 0, subs = 0) {
  if (!ctx.pairs && ctx.shell !== 'powershell' && String(text).includes('\\\\')) {
    const paired = shellWriteReach(text, { ...ctx, pairs: true }, depth, subs);
    if (paired) return paired;
  }
  const joined = String(text).replace(/\\\r?\n/g, '');
  // GUARD-RECORD-TOOL-1: PowerShell joins no lines at a backslash. Bash keeps both: a comment or a quoted here-document does not join.
  if (joined === text || ctx.shell === 'powershell') return readLine(text, ctx, depth, subs);
  return readLine(joined, { ...ctx, line: joined }, depth, subs) ?? readLine(text, ctx, depth, subs);
}

/**
 * SHELLWRITES-QUOTE-FP-1 (outside audit 18.12): the variables a line tests in a PowerShell condition block, `if ($a) {`,
 * `elseif (!$a -eq 1) {`, `while ($a) {`, `switch ($a) {`, `foreach ($a in $b) {`, read with the quoted text taken out,
 * by line, each name as often as it stands there. Bash refuses such a line whole (a `{` after a `( … )` group is a
 * syntax error), and PowerShell reads `$a` in it as a value, never as a command (that needs `&`), so a `$a` command the
 * lexer cuts out of the parentheses runs in neither shell. A line that holds more `$a` commands than conditions (`if
 * ($c) { & $c }`) keeps them all asking. A line whose quotes the two shells may read apart (a \ or a backtick outside
 * single quotes, $'…', $"…", $( or an unclosed quote) gets none (fail closed). Pure.
 */
function psConditionVars(text) {
  return String(text).split('\n').map((line) => {
    const bare = plainQuotesOut(line);
    const count = new Map();
    if (bare === null) return count;
    for (const m of bare.matchAll(/(?:^|[\s;{}])(?:if|elseif|while|switch|foreach)\s*\(\s*!?(\$[A-Za-z_][\w:]*)(?![\w:])[^()]*\)\s*\{/gi)) {
      const key = m[1].toLowerCase();
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    return count;
  });
}

/** SHELLWRITES-QUOTE-FP-1: one line with each quoted string as `q`, or null when bash and PowerShell may read its quotes apart. */
function plainQuotesOut(line) {
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' || ch === '`' || (ch === '$' && /['"(]/.test(line[i + 1] ?? ''))) return null;
    // AUDIT-1812E-HOTFIX-1 (d): an unquoted # starts a comment (any #, fail closed): a condition there exempts nothing.
    if (ch === '#') return out;
    if (ch === "'" || ch === '"') {
      const q = line.indexOf(ch, i + 1);
      if (q < 0) return null;
      if (ch === '"' && /[\\`]|\$\(/.test(line.slice(i + 1, q))) return null;
      out += 'q';
      i = q;
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * SHELL-READ-FP-1 (FR-168): is the whole line only static .NET getter calls, `[Environment]::GetEnvironmentVariable("Path",
 * "User") -split ";" | Select-String "agy"`? The types and methods are listed (GetTempFileName makes a file, so it is
 * not), every argument is a literal, and a pipe goes only to a cmdlet that reads. Bash refuses such a line whole (a word
 * followed by `(`), so it runs only in PowerShell. Anchored at both ends: with anything else on the line (a write verb, a
 * redirect, a variable, `&` before the call) the line is read as before, and its `[Type]::` command word asks. A curly
 * quote ends a string in PowerShell, so no literal may hold one.
 */
const STATIC_READ = (() => {
  const literal = '(?:\'[^\'\\r\\n\\u2018-\\u201f]*\'|"[^"$`\\r\\n\\u2018-\\u201f]*")';
  const arg = `(?:${literal}|\\[(?:System\\.)?EnvironmentVariableTarget\\]::\\w+)`;
  const getter =
    '\\[(?:System\\.)?(?:Environment\\]::Get(?:EnvironmentVariables?|FolderPath|LogicalDrives)' +
    '|IO\\.Path\\]::(?:Combine|IsPathRooted|Get(?:FullPath|FileName|FileNameWithoutExtension|DirectoryName|Extension|PathRoot|TempPath))' +
    '|IO\\.File\\]::(?:Exists|ReadAll(?:Text|Lines|Bytes)|Get(?:Attributes|(?:Creation|LastWrite|LastAccess)Time(?:Utc)?))' +
    '|IO\\.Directory\\]::(?:Exists|Get(?:Files|Directories|FileSystemEntries|CurrentDirectory)))';
  const call = `${getter}\\([ \\t]*(?:${arg}(?:[ \\t]*,[ \\t]*${arg})*[ \\t]*)?\\)`;
  const operator = `[ \\t]+-[ic]?(?:split|join|replace|match|notmatch|like|notlike|eq|ne|contains|notcontains)[ \\t]+${literal}(?:[ \\t]*,[ \\t]*${literal})*`;
  const reader = '(?:select-string|sls|select-object|select|sort-object|measure-object|out-string|findstr)';
  const statement = `${call}(?:${operator})*(?:[ \\t]*\\|[ \\t]*${reader}(?:[ \\t]+(?:${literal}|[\\w.,:*\\\\/-]+))*)*`;
  // One way only to read a run of blank lines, and the space in `( )`: with two (`\s*[;\n]\s*`), each call doubled the
  // time of a line that fails (GATE-40).
  return new RegExp(`^\\s*${statement}(?:(?:\\s*;|[^\\S\\n]*\\n)\\s*${statement})*\\s*;?\\s*$`, 'i');
})();

/**
 * FRICTION-READS-1 (FR-174): is the whole line one PowerShell pipeline of listed read commands, `Get-WinEvent … |
 * Where-Object { ($_.Id -eq 42) } | Select-Object Id`? A block holds only $_ properties (never a method call), literals,
 * numbers, (Get-Date).AddHours(n) and comparison operators, so it runs nothing. Anchored at both ends: any other command,
 * redirect, variable or statement is read as before. The guard is not told which tool runs the line, so it may be one
 * bash runs. The rule (review r1 and r2, H1): a listed line is a syntax error in bash, or holds only words that are inert
 * there. Do not add a form that is neither, however harmless it looks. Windows only (readLine, ctx.platform; review r3,
 * M1): zsh reads `e={(…)` as part of the word and may run the line, so on macOS and Linux it is read word by word. A
 * script handed to a named shell (`zsh -c '…'`, ctx.inner) counts only when that shell is PowerShell, on any system.
 * - With a table: a `;` in it ends a command in bash and `IFS='x'` is an assignment, so bash could split `$_` into a
 *   command. So each table must hold a value bash refuses: a block that starts with `(` (every block in a table does) or a
 *   (Get-Date).AddHours(n) call. (Get-Date) alone is an array in bash and does not count. After a table comes only a pipe,
 *   a plain option, another table or the end.
 * - Without one: only `|` starts a command, and a listed cmdlet follows it; all other words are arguments.
 * - The line is one command to bash: a newline only after a pipe (no `\|`, a file name in bash, and no carriage return, a
 *   word there), one backtick at most (psReadLine), and no `\"`, which ends a string only in PowerShell.
 * Every token ends at a boundary, so there is one way to read a line and a failing one stays fast.
 *
 * PS-READ-HOLD-1 (FR-205), PS_SHOW: one text line of such reads that also keeps one in a variable and shows it,
 * `$c=(Get-CimInstance …).LoadPercentage; "CPU $c"; Get-Process | ForEach-Object { "$($_.Name)" }`. The same rule, by its
 * first half: the line must hold a read in parentheses that is assigned (`$c=(…)`) or read on (`(…)[0..80]`, `(…).Count`),
 * and bash refuses that line whole (a `(` after a word, a word after a `)`). So only PowerShell runs it, where a string
 * that stands alone is a value. A string holds only $name, $_ and $($x.Prop); a call (`& $c`, `. $c`), a method call, a
 * variable that stands alone, a new line and any other command are not listed.
 *
 * GUARD-READ-LIST-1 (FR-234), in PS_READ: a block that builds one row per item, `ForEach-Object { [pscustomobject]@{
 * N=$_.Name;MB=[int](($_.Group | Measure-Object WS -Sum).Sum/1MB)} }`. The same rule: the table must hold a cast with a
 * parenthesis, `MB=[int](…)`, which bash refuses (a `(` after a word), so `C= $_.Count` beside it runs in neither shell. A
 * row without one is read word by word. Values are $_ properties, literals, numbers, a listed cast and a listed reader fed by $_.
 */
const { PS_READ, PS_SHOW } = (() => {
  const literal = '(?:\'[^\'\\r\\n\\u2018-\\u201f]*\'|"(?:(?:[^"$`\\\\\\r\\n\\u2018-\\u201f]|\\\\(?!"))*|`[nrt])")';
  const number = '-?\\d+(?:\\.\\d+)?(?![\\w.])';
  const dateCall = `\\(Get-Date\\)\\.Add(?:Days|Hours|Minutes)\\(${number}\\)`;
  const date = `(?:${dateCall}|\\(Get-Date\\))`;
  const item = '\\$_(?:\\.\\w+)*(?![\\w.:(\\[])';
  const operator = '-(?:[ic]?(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|in|notin|split|replace)|and|or|not)(?![\\w-])';
  const token = `(?:${item}|${literal}|${number}|${date}|${operator}|\\$(?:true|false|null)(?![\\w.:(\\[])|\\[\\d+\\]|\\((?![ \\t]*\\))|[!),])`;
  const tokens = `(?:[ \\t]*${token})*[ \\t]*\\}`;
  const next = '[ \\t]*;[ \\t]*';
  const plain = `\\w+=(?:${literal}(?:,${literal})*|${number}(?:,${number})*|\\(Get-Date\\)(?!\\.))`;
  const refused = `\\w+=(?:${dateCall}|\\{[ \\t]*(?=\\()${tokens})`;
  const table = `@\\{[ \\t]*(?:${plain}${next})*${refused}(?:${next}(?:${plain}|${refused}))*[ \\t]*\\},?(?=\\s*(?:\\||$|-[a-z]+(?:[\\s|]|$)|@\\{))`;
  const arg = `(?:[\\w.,:*\\\\/-]+|${literal}(?:[ \\t]*,[ \\t]*${literal})*(?![ \\t]*,[ \\t]*['"]),?|${table}|\\{${tokens})`;
  const args = `(?:[ \\t]+${arg})*`;
  const source = 'get-(?:winevent|eventlog|process|service|childitem|content|item|ciminstance)';
  const reader = '(?:where-object|where|select-object|sort-object|measure-object|group-object|format-list|format-table|out-string|select-string|convertto-json|convertto-csv)';
  // GUARD-READ-LIST-1: the row block. `sum` is values with + - * / % between them; `cast` is the value bash refuses.
  const measured = `\\([ \\t]*${item}(?:[ \\t]*\\|[ \\t]*${reader}(?:[ \\t]+[\\w.,*-]+)*)+[ \\t]*\\)(?:\\.[A-Za-z]\\w*)+(?![\\w.:(\\[])`;
  const operand = `(?:${item}|${literal}|\\d+(?:\\.\\d+)?(?:[kmgtp]b)?(?![\\w.])|${measured})`;
  const sum = `${operand}(?:[ \\t]*[-+*/%][ \\t]*${operand})*`;
  const cast = `\\w+[ \\t]*=[ \\t]*\\[(?:int|long|double|decimal|string)\\]\\([ \\t]*${sum}[ \\t]*\\)`;
  const value = `\\w+[ \\t]*=[ \\t]*${sum}`;
  const rows = `foreach-object[ \\t]+\\{[ \\t]*\\[pscustomobject\\]@\\{[ \\t]*(?:${value}${next})*${cast}(?:${next}(?:${value}|${cast}))*[ \\t]*\\}[ \\t]*\\}`;
  const read = new RegExp(`^[ \\t\\n]*${source}${args}(?:[ \\t]*(?<!\\\\)\\|[ \\t\\n]*(?:${reader}${args}|${rows}))*[ \\t\\n]*$`, 'i');
  // PS-READ-HOLD-1: the statements of PS_SHOW.
  const name = '\\$[A-Za-z]\\w*(?![\\w:])';
  const prop = '(?:\\.[A-Za-z]\\w*)*(?![\\w.:(\\[])';
  const string = `(?:'[^'\\r\\n\\u2018-\\u201f]*'|"(?:[^"$\`\\\\\\r\\n\\u2018-\\u201f]|\\\\(?!")|${name}|\\$_(?![\\w:])|\\$\\((?:\\$_|${name})${prop}\\))*")`;
  const pipes = `(?:[ \\t]*(?<!\\\\)\\|[ \\t]*(?:${reader}${args}|foreach-object[ \\t]+\\{[ \\t]*(?:${string}|${item})[ \\t]*\\}))*`;
  const pipeline = `${source}${args}${pipes}`;
  const group = `\\([ \\t]*${pipeline}[ \\t]*(?<!\\\\)\\)`;
  const access = '(?:\\.[A-Za-z]\\w*(?!\\w)|\\[-?\\d+(?:\\.\\.-?\\d+)?\\])';
  const refusedByBash = `(?:${name}[ \\t]*=[ \\t]*${group}${access}*|${group}${access}+${pipes})`;
  const then = '[ \\t]*(?<!\\\\);[ \\t]*';
  const other = `(?:${string}|${pipeline})`;
  const show = new RegExp(`^[ \\t\\n]*(?:${other}${then})*${refusedByBash}(?:${then}(?:${refusedByBash}|${other}))*[ \\t]*;?[ \\t\\n]*$`, 'i');
  return { PS_READ: read, PS_SHOW: show };
})();
const psReadLine = (text) => text.indexOf('`') === text.lastIndexOf('`') && (PS_READ.test(text) || PS_SHOW.test(text));

/** GUARD-RECORD-TOOL-1: the commands psReadOnly knows. Each only reads or shows; no alias that names a program elsewhere (sort, ls, cat). */
const PS_READERS = new Set(('get-content gc get-childitem gci get-item get-itemproperty get-process get-service get-winevent get-eventlog ' +
  'get-ciminstance get-date get-location test-path join-path split-path resolve-path where-object where select-object select sort-object ' +
  'measure-object group-object format-list fl format-table ft out-string select-string convertto-json convertto-csv convertfrom-json ' +
  'convertfrom-csv write-output write-host').split(' '));
const PS_TOKENS = {
  string: /'[^'\r\n\u2018-\u201f]*'|"(?:[^"`$\r\n\u2018-\u201f]|`[^\r\n]|\$(?![({])|\$\(\$\w+(?:\.\w+)*\))*"/y,
  variable: /\$(?:env:)?\w+(?![\w:])/iy,
  member: /\.[A-Za-z_]\w*|\[-?\d+(?:\.\.-?\d+)?\]/y,
  number: /\d+(?:\.\d+)?(?:[kmgtp]b)?(?![\w:\\]|\.(?!\.))/iy,
  // FRICTION-CUT-1: calls that only work out a value from what they are given, on any object (.Replace is left out: a file
  // object's writes the file). The ( stays for the bracket rule.
  pure: /\[(?:System\.)?math\]::(?:Round|Min|Max|Floor|Ceiling|Abs|Truncate)(?=\()/iy,
  method: /\.(?:Substring|ToString|Split|Trim|TrimStart|TrimEnd|Contains|StartsWith|EndsWith|IndexOf|ToLower|ToUpper|AddDays|AddHours|AddMinutes)(?=\()/iy,
  cast: /\[(?:int|char|long|double|decimal|string|bool|datetime|pscustomobject|ordered)\]/iy,
  param: /-[A-Za-z][\w-]*:?/y,
  op: /\.\.|[-+*/%!](?![A-Za-z])/y,
  word: /(?:\.{1,2}(?=[\\/\w]))?[\w*?~\\/][\w.:*?~\\/-]*/y,
};

/**
 * GUARD-RECORD-TOOL-1: does this line, which PowerShell is known to run, only read? A list of what may stand there, so
 * anything else (a call with & or a dot, a method or static call not named in PS_TOKENS, a redirect, a comment, a splat, a property that is
 * set, a command not in PS_READERS) is false and the line is read word by word as before. Each place where PowerShell
 * starts a command (line start, after ; | = ( { and after a block) must hold a value or a listed command. Pure.
 */
function psReadOnly(text) {
  if (/\r(?!\n)/.test(text)) return false; // PowerShell ends a statement at a lone CR
  const open = [];
  let i = 0;
  let prev = 'start'; // the kind of the token before
  let command = true; // a word here would be run as a command
  let next = null; // the one character that must follow (after foreach-object, if, a hashtable key)
  const take = (kind) => {
    const re = PS_TOKENS[kind];
    re.lastIndex = i;
    const m = re.exec(text);
    if (m) i += m[0].length;
    return m?.[0] ?? null;
  };
  while (i < text.length) {
    const from = i;
    while (/[ \t\r]/.test(text[i] ?? '')) i++;
    if (i >= text.length) break;
    const joined = i === from; // no blank before this token
    const ch = text[i];
    if (next && ch !== next) return false;
    if (text.startsWith('--%', i)) return false; // the rest of the line is raw text, its quotes too
    next = null;
    const isKey = command && open.at(-1) === '@{' && (prev === 'open' || prev === 'end');
    if (ch === '\n' || ch === ';' || ch === '|') {
      i++;
      if (ch !== '\n' || prev !== 'pipe') prev = ch === '|' ? 'pipe' : 'end';
      command = true;
    } else if (ch === '(' || ch === '{' || (ch === '@' && /[({]/.test(text[i + 1] ?? ''))) {
      // A parenthesis right after a value or a name is a method call.
      if (ch === '(' && joined && /^(?:value|variable|word|param|block)$/.test(prev)) return false;
      const token = ch === '@' ? text.slice(i, i + 2) : ch;
      open.push(token);
      i += token.length;
      prev = 'open';
      command = true;
    } else if (ch === ')' || ch === '}') {
      const was = open.pop();
      if (!was || (was.at(-1) === '(') !== (ch === ')')) return false;
      i++;
      // After a statement's block the next word starts a command with no ; between them.
      command = was === '{';
      prev = command ? 'block' : 'value';
    } else if (ch === '=') {
      if (prev !== 'key' && prev !== 'target') return false;
      i++;
      prev = 'equals';
      command = true;
    } else if (ch === ',') {
      i++;
      prev = 'comma';
    } else if (prev === 'target' && /^[-+*/]=/.test(text.slice(i, i + 2))) {
      i += 2;
      prev = 'equals';
      command = true;
    } else if (take('pure') || (joined && /^(?:value|variable|target)$/.test(prev) && take('method'))) {
      prev = 'pure';
      command = false;
    } else if (joined && /^(?:value|variable|target)$/.test(prev) && take('member')) {
      prev = 'value';
    } else if (take('string')) {
      prev = isKey ? 'key' : 'value';
      if (isKey) next = '=';
      command = false;
    } else if (ch === '$') {
      const name = take('variable');
      if (!name || isKey) return false;
      prev = command && !name.includes(':') && prev !== 'equals' ? 'target' : 'variable';
      command = false;
    } else if (take('cast')) {
      prev = 'cast';
    } else if (command && !isKey && /^[%?]\s*\{/.test(text.slice(i, i + 40))) {
      i++;
      prev = 'word';
      next = '{';
    } else if (command && ch === '%') {
      return false; // ForEach-Object without a block: a string or word after it names a method to call
    } else if (take('number')) {
      prev = 'value';
      command = false;
    } else if (/^-[A-Za-z]/.test(text.slice(i, i + 2))) {
      const param = take('param').toLowerCase();
      if (command && prev !== 'block' && param !== '-not') return false;
      if (param !== '-not') command = false;
      prev = param === '-not' ? 'op' : 'param';
    } else if (take('op')) {
      prev = 'op';
    } else {
      const word = take('word')?.toLowerCase();
      if (!word) return false;
      if (isKey) {
        prev = 'key';
        next = '=';
        command = false;
      } else if (!command) {
        prev = 'word';
        command = word === 'in'; // foreach ($a in <command>)
      } else {
        if (!/[\s;|(){}]/.test(text[i] ?? ' ')) return false;
        prev = 'word';
        command = false;
        if (word === 'if' || word === 'elseif' || word === 'while' || (word === 'foreach' && /^\s*\(/.test(text.slice(i, i + 40)))) {
          prev = 'keyword';
          next = '(';
        } else if (word === 'else' || word === 'foreach' || word === 'foreach-object') next = '{';
        else if (word !== 'break' && word !== 'continue' && !PS_READERS.has(word)) return false;
      }
    }
  }
  return !open.length && !next;
}

/** PL-FINDING-559: switches of powershell and pwsh that run nothing themselves, alone and with one plain value. */
const PS_SWITCH = /^-(?:noprofile|nop|nologo|nol|noninteractive|noni|noexit|noe|sta|mta)$/i;
const PS_SWITCH_VALUE = /^-(?:executionpolicy|ex|ep|windowstyle|w|outputformat|of|inputformat|if)$/i;

/** PL-FINDING-559: are these words (between powershell and -c) only known switches and their values? PowerShell runs any other word. */
function onlyPsSwitches(words) {
  for (let k = 0; k < words.length; k++) {
    if (PS_SWITCH.test(words[k].text)) continue;
    if (!PS_SWITCH_VALUE.test(words[k].text) || !/^[a-z]+$/i.test(words[++k]?.text ?? '')) return false;
  }
  return true;
}

function readLine(text, ctx, depth, subs) {
  // GUARD-RECORD-TOOL-1: a line only PowerShell runs needs no part that bash refuses.
  if ((ctx.shell === 'powershell' || ctx.psWord) && psReadOnly(text)) return null;
  // The length cap keeps the patterns fast on a hostile line (long runs of blank lines); a longer line is read as before.
  if (text.length <= 2000 && (STATIC_READ.test(text) || ((ctx.inner ?? ctx.platform === 'win32') && psReadLine(text)))) return null;
  let here = ctx;
  let lost = !!ctx.lost;
  let moved = false;
  let conds = null;
  for (const cmd of shellCommands(text, ctx.shell, ctx.pairs)) {
    // Fix round 1 (owner design 18.12): a command word that is not a plain literal name, or code built from text, asks.
    const head = commandHead(cmd, here);
    if (head.code) return BUILT_CODE;
    const words = head.words;
    if (words.length && notPlainCommand(words[0])) {
      // SHELLWRITES-QUOTE-FP-1: a PowerShell condition's variable (psConditionVars) is no command; each one used once.
      // zsh runs `if ($a) {`, so a script handed to a named shell has conditions only when that shell is PowerShell.
      conds ??= ctx.inner === false ? [] : psConditionVars(text);
      const left = conds[cmd.row];
      const key = words[0].text.replace(/^!/, '').toLowerCase();
      if (!words[0].unread || !/^\$[a-z_][\w:]*$/.test(key) || !left?.has(key)) return BUILT_COMMAND;
      // PWSH-ASSIGN-RED-1: the first statement of a block (`{ $n }`, right after the brace) is the value PowerShell
      // outputs on a line bash refuses; a call (`& $n`) starts its own command here, so it still takes one use.
      const blockValue = cmd.words.length >= 2 && cmd.words[0].text === '{' && cmd.words[1] === words[0];
      if (!blockValue && !left.get(key)) return BUILT_COMMAND;
      if (!blockValue) left.set(key, left.get(key) - 1);
    }
    const run = codeFromText(words, depth);
    if (run.code) return BUILT_CODE;
    const move = cdMove(cmd, lost ? null : here.cwd, here.platform);
    if (move) {
      moved = true;
      if (move.lost) lost = true;
      else if (!lost || isAbsForm(move.cwd)) {
        here = { ...here, cwd: move.cwd === '.' ? here.cwd : move.cwd };
        lost = false;
      }
      continue;
    }
    if (run.inner > 0) {
      const rest = words.slice(run.inner + 1).map((x) => x.text).join(' ');
      // GUARD-BONUS-TEXT-1 (FR-266): bash hands one quoted word over as it stands (codeFromText takes only a literal one), so
      // PowerShell runs just that text. From PowerShell itself the inner quotes can be lost: read as before. Fix round 1 (M1):
      // so is a word with any character outside quotes (bash can make several words of it) and a command xargs adds words to.
      const script = words[run.inner + 1];
      const psWord = !!run.ps && ctx.shell === 'bash' && !head.fed && words.length === run.inner + 2 && onlyPsSwitches(words.slice(1, run.inner))
        && script.quoted === script.text.length && !script.param && SURE_QUOTES.test(text); // param: bash fills in $1 first (M1)
      const r = shellWriteReach(rest, { ...here, lost, inner: run.ps, shell: null, psWord }, depth + 1, subs);
      if (r) return r;
    }
    for (const t of writeTargets(cmd, here)) {
      if (t.fed) return 'from the shell to targets that come from stdin (xargs), which the guard cannot read';
      // HF2-OWNER (B3a): a brace list and an 8.3 short name are read as the paths they can stand for (targetForms), so
      // only a form that can reach a record asks; a variable, a substitution or a leading ~N still asks wherever it is.
      // AUD-B3-6 (B18): "$TMP/x" is the temp folder, which the guard knows (tempWord).
      const forms = targetForms(tempWord(t.word, here) ?? t.word);
      if (!forms) {
        return 'from the shell to a target only known when it runs (a variable, a substitution, a brace list or a ~N short name), which the guard cannot read';
      }
      for (const s of forms) {
        if (lost && !/^~(?=\/|\\|$)/.test(s) && !isAbsForm(shellPathForm(s, here.platform))) {
          return 'from the shell to a relative target after a cd the guard cannot read (a glob, a variable, popd or cd -)';
        }
        const reach = targetReach(s, t.kind, here);
        if (reach) {
          if (reach === 't') return 'the session transcript folder from the shell';
          if (reach === 'w') return "the spent owner record's witness, or a folder that holds it, from the shell";
          return 'the spent owner record, or a folder that holds it, from the shell';
        }
      }
    }
  }
  // SHELLWRITES-ESC-CLASS-1 (M8, owner class 18.12): bash runs the inside of a command substitution ($(…), `…`, <(…),
  // >(…)) as commands, so each body is read as a line of its own (after a cd on the line: as if the folder were lost).
  const bodies = substitutionBodies(text, ctx.shell);
  if (bodies.length && subs >= SUBS_MAX) return 'from the shell through command substitutions nested deeper than the guard reads';
  for (const body of bodies) {
    const r = shellWriteReach(body, moved ? { ...ctx, lost: true } : ctx, depth, subs + 1);
    if (r) return r;
  }
  return null;
}

/**
 * r2/r4: the ask for a shell line that writes the transcript folder or the spent record, or null: word by word
 * (shellWriteReach), then a wide text match (a mark named by a redirect, or with a writing command). Limit: a path
 * built at run time is not seen (plugin/docs/redteam.md RT-41).
 * OWNER-RECORD-PROTECT-1: this reading is defence in depth, never the only guard. A line it cannot see through (code
 * built from text, a TMP/TEMP redirect) that deletes, cuts or changes the spent record is caught at the target: the
 * store's log and its witness (spend.js spentStore) read the loss, and every owner line said before it counts as spent.
 * bash (GUARD-EDIT-TEXT-1, FRICTION-CUT-1): the Bash tool runs the line, so a stored queue text and the pattern of a
 * search are not read as commands (lib/shellCommands.js withoutInertText).
 * tool (GUARD-RECORD-TOOL-1): the tool that runs the line, 'PowerShell' or 'Bash', so it is not also read as the other
 * shell. Missing or any other name: both readings.
 */
function ownerRecordShellFinding(command, { transcript = null, folderOf = null, cwd = null, platform = process.platform, tmp = undefined, env = process.env, bash = false, tool = null } = {}) {
  const text = bash ? require('../shellCommands.js').withoutInertText(String(command ?? '')) : String(command ?? '');
  if (!text) return null;
  const path = require('node:path');
  const { dir, spent } = ownerRecordPlaces(transcript, folderOf);
  const ask = (what) => ({ decision: 'ask', rule: 'owner-record-write', approval: true, reason: recordReason(what) });
  const places = [];
  if (dir) places.push(['t', shellPathForm(dir, platform)]);
  if (spent) places.push(['s', shellPathForm(spent, platform)]);
  // M6 (review 18.12): the store's witness (spend.js spentWitnessFile, in the main checkout's .git folder) is a record
  // too: a write, a remove or a glob remove of it (`rm .git/*.witness`) asks. Unreadable: the line asks (fail closed).
  if (spent) {
    let witness = null;
    try {
      witness = spentWitnessFile(path.dirname(spent));
    } catch {
      witness = null; // error-ignored: handled below, the line asks
    }
    if (typeof witness !== 'string' || !witness) return ask('the spent owner record from the shell, whose witness the guard could not place');
    places.push(['w', shellPathForm(witness, platform)]);
  }
  let structural;
  try {
    const temp = tmp === undefined ? require('node:os').tmpdir() : tmp;
    structural = shellWriteReach(text, {
      places,
      cwd: typeof cwd === 'string' && cwd ? shellPathForm(cwd, platform) : null,
      platform,
      tmp: typeof temp === 'string' && temp ? temp : null,
      line: text,
      env,
      shell: tool === 'PowerShell' ? 'powershell' : tool === 'Bash' ? 'bash' : null,
    });
  } catch {
    structural = 'from the shell in a form the guard could not read'; // error-ignored: unreadable, so it asks (fail closed)
  }
  if (structural) return ask(structural);
  // The spent record by its folder name, wherever the data folder is (also as Git Bash writes the drive, /c/...).
  const marks = ['.claude/projects', SPENT_DIR];
  if (dir) {
    const slug = path.basename(dir).toLowerCase();
    if (slug.length >= 3) marks.push(slug);
    const sid = path.basename(transcript).replace(/\.jsonl$/i, '').toLowerCase();
    if (sid.length >= 8) marks.push(sid);
  }
  const form = text.replace(/["'`]/g, '').replace(/\\/g, '/').toLowerCase();
  const names = (s) => marks.some((m) => s.includes(m));
  if (!names(form)) return null;
  const redirect = [...form.matchAll(RECORD_REDIRECT)].some((r) => names(r[1]));
  if (!redirect && !RECORD_WRITES.test(form)) return null;
  return ask('the session transcript folder or the spent owner record from the shell');
}

module.exports = {
  ownerRecordShellFinding,
  nameBuiltAtRunTime,
};
