// =============================================================
// orchShellRule.js: the main session's shell shapes that raise a permission dialog and that need the words of the line
// read (ORCH-SHELL-1, FR-85, FR-84, FR-70, FR-56, FR-32). Part of the shape check, never a check of its own:
// lib/promptShape.js shapeOf asks it last, so its answer has the same text (hook-prompt-shape.mjs) and the same switch
// (guards.promptShape, QUEUE_PROMPT_SHAPE=off). A redirect, tee, a heredoc and Bash's `$( )` are promptShape.js's own.
//
// Why: CLAUDE.queue.md (Shell shape) says "Write or Edit for files" and one command per call, but nothing enforced it.
// Such a line matches no allow rule, so Claude Code shows a dialog, and a dialog on an empty chair froze the queue for
// hours (11.12: 4 h and 1 h 20 min). A deny is answered at once and says what to do instead.
//
// finding(command, { powershell }) returns null or { kind, fix } for one of these shapes:
//   - Set-Content, Add-Content or Out-File (PowerShell) to anything but a scratchpad path written out;
//   - inline `node -e|-p|--eval` code that writes a file (fs.writeFileSync, appendFileSync …);
//   - `git commit` / `git add` with a pathspec, or `ravenseat edit --files|--add-files` with a list, from `$( )` or a
//     variable the same line set from one;
//   - `git commit -m` whose message uses a variable the same line set (`T=…; git commit -m "…$T"`).
// A line the scanner cannot read (an unclosed quote or substitution) gets null: the other guards decide, as before.
// Pure: no file, git or config access. Tested in lib/__tests__/orchShellRule.test.ts.
// =============================================================
'use strict';

const { withoutHeredocBodies } = require('./shellCommands.js');
const { noDialogTarget, SHAPES } = require('./promptShape.js');

// U3 (audit 12.12 P0-2.3): `sc` and `ac` are Set-Content / Add-Content aliases in PowerShell. In Bash `sc` is the Windows
// service tool (`sc query`), never a file write, so these are read in PowerShell only.
const PS_WRITERS = new Set(['set-content', 'add-content', 'out-file', 'sc', 'ac']);
// The options of those cmdlets: the ones that name the file, the ones with another value, and the switches.
const PS_PATH = new Set(['path', 'filepath', 'literalpath']);
const PS_VALUE = new Set(['value', 'encoding', 'width', 'inputobject']);
const PS_SWITCH = new Set(['force', 'append', 'nonewline', 'noclobber', 'passthru']);
const NODE_WRITE = /\b(?:writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream|writeSync|copyFileSync|renameSync|rmSync|unlinkSync)\b/;
// git commit options that take the next word as their value (never a pathspec).
const COMMIT_VALUE_LONG = new Set([
  '--message', '--file', '--reuse-message', '--reedit-message', '--author', '--date', '--trailer', '--fixup',
  '--squash', '--cleanup', '--template', '--pathspec-from-file', '--gpg-sign',
]);
const COMMIT_VALUE_SHORT = new Set(['m', 'F', 'C', 'c', 't']);
const GIT_GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path']);

/** A new word under construction. */
function newWord() {
  return { raw: '', subst: false, vars: [], op: null };
}

/**
 * Reads a shell line into commands of words, quote aware. A word: { raw, subst (a `$( )` or backtick outside single
 * quotes), vars (the `$NAME` / `${NAME}` it uses outside single quotes), op (a redirect operator word: `>`, `>>`, `2>`,
 * `&>`, `>&`, `<`, `<<`) }. Returns null when a quote or substitution stays open at the end.
 */
function scan(line, powershell = false) {
  const s = String(line);
  const commands = [];
  let words = [];
  let w = newWord();
  const stack = []; // 'sq' | 'dq' | 'sub' | 'paren' | 'bt'
  const endWord = () => {
    if (w.raw !== '' || w.op) words.push(w);
    w = newWord();
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const readVar = (i) => {
    const m = /^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/.exec(s.slice(i));
    if (m) w.vars.push(m[1] ?? m[2]);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const top = stack[stack.length - 1];
    if (top === 'sq') {
      w.raw += c;
      if (c === "'") stack.pop();
      continue;
    }
    if (top) {
      // Inside double quotes, a substitution or a backtick.
      if (c === '\\' && i + 1 < s.length && !powershell) {
        w.raw += c + s[i + 1];
        i++;
        continue;
      }
      w.raw += c;
      if (c === '$' && s[i + 1] === '(') {
        w.raw += '(';
        i++;
        stack.push('sub');
        w.subst = true;
      } else if (c === '$') readVar(i);
      else if (top === 'dq' && c === '"') stack.pop();
      else if (top === 'bt' && c === '`') stack.pop();
      else if (c === '`' && !powershell && top !== 'bt') {
        stack.push('bt');
        w.subst = true;
      } else if (top === 'sub' || top === 'paren') {
        if (c === ')') stack.pop();
        else if (c === '(') stack.push('paren');
        else if (c === "'") stack.push('sq');
        else if (c === '"') stack.push('dq');
      }
      continue;
    }
    // Top level.
    if (c === '\\' && i + 1 < s.length && !powershell) {
      if (s[i + 1] === '\n') {
        i++;
        endWord();
        continue;
      }
      w.raw += c + s[i + 1];
      i++;
      continue;
    }
    if (c === "'" || c === '"') {
      w.raw += c;
      stack.push(c === "'" ? 'sq' : 'dq');
      continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      w.raw += '$(';
      i++;
      stack.push('sub');
      w.subst = true;
      continue;
    }
    if (c === '$') {
      readVar(i);
      w.raw += c;
      continue;
    }
    if (c === '`' && !powershell) {
      w.raw += c;
      stack.push('bt');
      w.subst = true;
      continue;
    }
    if (c === ' ' || c === '\t') {
      endWord();
      continue;
    }
    if (c === '>' || c === '<' || (c === '&' && s[i + 1] === '>')) {
      // A redirect operator: digits or `&` glued before it are its fd.
      let fd = '';
      if (c === '&') {
        fd = '&';
        i++;
      } else if (/^\d+$/.test(w.raw)) {
        fd = w.raw;
        w.raw = '';
      } else endWord();
      let op = s[i];
      if (op === '<' && s[i + 1] === '<' && s[i + 2] === '<') {
        op = '<<<';
        i += 2;
      } else if (s[i + 1] === s[i] || (op === '>' && (s[i + 1] === '|' || s[i + 1] === '&'))) {
        op += s[i + 1];
        i++;
      }
      if (op === '<<' && s[i + 1] === '-') i++;
      words.push({ raw: '', subst: false, vars: [], op, fd });
      w = newWord();
      continue;
    }
    if (c === ';' || c === '\n' || c === '\r' || c === '|' || c === '&' || c === '(' || c === ')') {
      endCommand();
      if ((c === '|' || c === '&') && s[i + 1] === c) i++;
      continue;
    }
    w.raw += c;
  }
  if (stack.length) return null;
  endCommand();
  return commands;
}

/** The shell word without its quotes (for names and targets). */
function plain(raw) {
  return String(raw).replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b ?? '');
}

/** One command's parts: assignments before the command word, the command word and its arguments (redirects left out). */
function shape(words) {
  const assigns = [];
  const args = [];
  for (let i = 0; i < words.length; i++) {
    const x = words[i];
    if (x.op) {
      if (words[i + 1] && !words[i + 1].op) i++;
      continue;
    }
    if (!args.length && /^[A-Za-z_]\w*=/.test(x.raw)) {
      assigns.push({ name: x.raw.split('=')[0], subst: x.subst });
      continue;
    }
    args.push(x);
  }
  // Skip a wrapper word (env, command, time) to the real command.
  while (args.length > 1 && ['env', 'command', 'time', 'nohup'].includes(plain(args[0].raw))) args.shift();
  const name = args.length ? path0(plain(args[0].raw)) : '';
  return { assigns, name, args: args.slice(1) };
}

/** The command word's base name, lower case, without .exe / .cmd. */
function path0(word) {
  return word.split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
}

/**
 * A PowerShell write cmdlet whose file is not one scratchpad path written out (lib/promptShape.js noDialogTarget, as for a
 * redirect): the -Path, -FilePath or -LiteralPath value, else the first plain word. An option this does not know, a splat, a
 * list of files, a variable or no file at all is not read, so the write is stopped as before.
 */
function cmdletWrite(c) {
  if (!PS_WRITERS.has(c.name)) return false;
  let target = null;
  let first = null;
  for (let i = 0; i < c.args.length; i++) {
    const raw = c.args[i].raw;
    if (/^[,@]/.test(raw)) return true;
    const option = /^-([a-z]+)(?::(.+)?)?$/i.exec(raw);
    if (!option) {
      if (raw.startsWith('-')) return true;
      first ??= raw;
      continue;
    }
    const name = option[1].toLowerCase();
    if (PS_SWITCH.has(name) && !raw.includes(':')) continue;
    if (!PS_PATH.has(name) && !PS_VALUE.has(name)) return true;
    const value = option[2] ?? c.args[++i]?.raw ?? '';
    if (PS_PATH.has(name)) target = value;
  }
  const file = target ?? first;
  return !file || /[$`,@(){}*?[\]]/.test(file) || !noDialogTarget(plain(file));
}

/** Inline node code that writes a file. */
function nodeWrite(c) {
  if (c.name !== 'node') return false;
  for (let i = 0; i < c.args.length; i++) {
    const a = plain(c.args[i].raw);
    if (['-e', '--eval', '-p', '--print'].includes(a) && c.args[i + 1] && NODE_WRITE.test(c.args[i + 1].raw)) return true;
    if (/^--(?:eval|print)=/.test(a) && NODE_WRITE.test(c.args[i].raw)) return true;
  }
  return false;
}

/** The git subcommand and the words after it, or null. */
function gitSub(c) {
  if (c.name !== 'git') return null;
  let i = 0;
  while (i < c.args.length) {
    const a = plain(c.args[i].raw);
    if (GIT_GLOBAL_VALUE.has(a)) i += 2;
    else if (a.startsWith('-')) i += 1;
    else break;
  }
  if (i >= c.args.length) return null;
  return { sub: plain(c.args[i].raw), rest: c.args.slice(i + 1) };
}

/**
 * git commit / git add: { pathspec: the words read as pathspecs, messages: the -m / --message values }.
 */
function gitParts(sub, rest) {
  const pathspec = [];
  const messages = [];
  let paths = false;
  for (let i = 0; i < rest.length; i++) {
    const x = rest[i];
    const a = plain(x.raw);
    if (paths) {
      pathspec.push(x);
      continue;
    }
    if (a === '--') {
      paths = true;
      continue;
    }
    if (sub === 'commit') {
      if (a === '--message' || /^-[a-zA-Z]*m$/.test(a)) {
        if (rest[i + 1]) messages.push(rest[i + 1]);
        i++;
        continue;
      }
      if (a.startsWith('--message=') || /^-m./.test(a)) {
        messages.push(x);
        continue;
      }
      if (COMMIT_VALUE_LONG.has(a) || (/^-[a-zA-Z]+$/.test(a) && COMMIT_VALUE_SHORT.has(a[a.length - 1]))) {
        i++;
        continue;
      }
    }
    if (a.startsWith('-')) continue;
    pathspec.push(x);
  }
  return { pathspec, messages };
}

const FILE_LIST = {
  kind: 'file list from a substitution',
  fix: 'run the inner command on its own first, then write the paths out in one plain command',
};
const MESSAGE_VAR = {
  kind: 'commit message from a variable set on the same line',
  fix: 'write the message to a file with the Write tool, then `git commit -F <file> -- <paths>`',
};
const CMDLET_WRITE = {
  kind: 'file write by a cmdlet',
  fix: 'write or append the file with the Write or Edit tool; a file in the scratchpad may be written with its full path in the command',
};

/**
 * The finding for one main-session shell line, or null.
 * @param {string} command the Bash or PowerShell command line
 * @param {{ powershell?: boolean }} [o]
 * @returns {{ kind: string, fix: string } | null}
 */
function finding(command, o = {}) {
  if (typeof command !== 'string' || !command.trim()) return null;
  let text;
  try {
    text = withoutHeredocBodies(command);
  } catch {
    text = command;
  }
  const commands = scan(text, Boolean(o.powershell));
  if (!commands) return null;
  const parts = commands.map(shape);
  const assigned = new Set();
  const substAssigned = new Set();
  for (const c of parts) {
    for (const a of c.assigns) {
      assigned.add(a.name);
      if (a.subst) substAssigned.add(a.name);
    }
  }
  for (const c of parts) {
    if (o.powershell && cmdletWrite(c)) return CMDLET_WRITE;
    if (nodeWrite(c)) {
      const { kind, fix } = SHAPES.find((s) => s.kind === 'inline script that writes files');
      return { kind, fix };
    }
    const g = gitSub(c);
    if (g && (g.sub === 'commit' || g.sub === 'add')) {
      const { pathspec, messages } = gitParts(g.sub, g.rest);
      if (pathspec.some((x) => x.subst || x.vars.some((v) => substAssigned.has(v)))) return FILE_LIST;
      if (messages.some((x) => x.vars.some((v) => assigned.has(v)))) return MESSAGE_VAR;
    }
  }
  return parts.some((c) => isQueueCli(c) && listFromSubst(c, substAssigned)) ? FILE_LIST : null;
}

/** A call of the queue CLI (ravenseat, queue). */
function isQueueCli(c) {
  return c.name === 'ravenseat' || c.name === 'queue';
}

/** A --files / --add-files value (separate or `=`) from `$( )`, a backtick, or a variable set from one on the line. */
function listFromSubst(c, substAssigned) {
  for (let i = 0; i < c.args.length; i++) {
    const a = plain(c.args[i].raw);
    let value = null;
    if (a === '--files' || a === '--add-files') value = c.args[i + 1] ?? null;
    else if (/^--(?:add-)?files=/.test(a)) value = c.args[i];
    if (value && (value.subst || value.vars.some((v) => substAssigned.has(v)))) return true;
  }
  return false;
}

module.exports = { finding, scan };
