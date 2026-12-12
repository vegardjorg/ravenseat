// =============================================================
// orchShellRule.js: the main session's shell shapes that raise a permission dialog, answered with an instant deny
// and a pointer instead (ORCH-SHELL-1, FR-85, FR-84, FR-70, FR-56, FR-32).
//
// Why: CLAUDE.queue.md (Shell shape) already says "Write or Edit for files, never heredoc, cat >, >>, tee", one command
// per call and no cd, but nothing enforced it. Such a line matches no allow rule, so Claude Code shows a dialog, and a
// dialog on an empty chair froze the queue for hours (11.12: 4 h and 1 h 20 min). A deny is answered at once and says
// what to do instead.
//
// finding(command, { powershell }) returns null or { rule, reason } for one of these shapes:
//   file-write      a file written from the shell: any `>>` to a file, `cat`/`printf`/`echo` `>` file, a heredoc
//                   into a file, `tee file`, Set-Content / Add-Content / Out-File (rule "heredoc-file" when a heredoc)
//   node-e-write    inline `node -e|-p|--eval` code that writes a file (fs.writeFileSync, appendFileSync …)
//   pathspec-subst  `git commit` / `git add` with a pathspec from `$( )`, a backtick, or a variable the same line set
//                   from one (`files=$(git diff …); git commit -- $files`)
//   message-var     `git commit -m` whose message uses a variable the same line set (`T=…; git commit -m "…$T"`)
//   files-subst     `ravenseat edit --files|--add-files` with a list from `$( )` or a variable set from one
//   cd-chain        only with { cdChain: true }: `cd <dir>` followed by more commands on the line. Off by default:
//                   measured 11.12, 319 such main-session lines in 3 days and 1 ask, so a deny would cost far more
//                   retries than the dialogs it saves.
// A settings or limit change or an owner override (`--by owner`, `--allow-guard`) on a line with a finding gets "split"
// in the reason: that call still asks on its own (the owner's word), the file goes through Write.
// Kept on purpose: reads, pipes into grep/head/tail, `2>/dev/null`, `>&2`, `2>&1`, `> /dev/null`, `cmd > file` for any
// other command, a heredoc into `git commit -F -` or `$(cat <<'EOF' …)` as a commit message, `node -p` that reads.
// A line the scanner cannot read (an unclosed quote or substitution) gets null: the other guards decide, as before.
// Pure: no file, git or config access. Tested in lib/__tests__/orchShellRule.test.ts.
// =============================================================
'use strict';

const { withoutHeredocBodies } = require('./shellCommands.js');

const POINTER =
  'Write the file with the Write tool (full path), then run one plain command; build no pathspec with $(...). ' +
  'See CLAUDE.queue.md: Write or Edit for files.';

const NULL_TARGETS = new Set(['/dev/null', 'nul', '$null', '/dev/stderr', '/dev/stdout', '/dev/tty']);
const REDIRECT_WRITERS = new Set(['cat', 'printf', 'echo', 'write-output', 'write-host']);
const PS_WRITERS = new Set(['set-content', 'add-content', 'out-file']);
// U3 (audit 12.12 P0-2.3): `sc` and `ac` are Set-Content / Add-Content aliases in PowerShell only. In Bash `sc` is the
// Windows service tool (`sc query`), never a file write.
const PS_ALIASES = new Set(['sc', 'ac']);
// U3: a redirect into the session scratchpad (<temp>/claude/…/scratchpad/, as Claude Code names it) writes no project
// file and raises no dialog there, so `cmd >> <scratchpad>/run.log` passes. Redirects into project files stay denied.
const SCRATCHPAD = /[\\/]claude[\\/](?:[^\\/]+[\\/])*scratchpad[\\/]/i;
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

/** One command's parts: assignments before the command word, the command word, its arguments and its redirects. */
function shape(words) {
  const assigns = [];
  const args = [];
  const redirects = [];
  let heredoc = false;
  for (let i = 0; i < words.length; i++) {
    const x = words[i];
    if (x.op) {
      const target = words[i + 1] && !words[i + 1].op ? words[++i] : null;
      if (x.op === '<<') heredoc = true;
      else redirects.push({ op: x.op, fd: x.fd, target: target ? plain(target.raw) : '' });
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
  return { assigns, name, args: args.slice(1), redirects, heredoc };
}

/** The command word's base name, lower case, without .exe / .cmd. */
function path0(word) {
  return word.split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
}

/** A redirect that writes a file: not an fd copy, not to a null device, not an input. */
function writesFile(r) {
  if (!r.op.includes('>')) return false;
  if (r.op === '>&' && /^\d*-?$/.test(r.target)) return false;
  if (/^&\d*-?$/.test(r.target) || r.target === '') return false;
  if (SCRATCHPAD.test(r.target) && !r.target.includes('..')) return false;
  return !NULL_TARGETS.has(r.target.toLowerCase());
}

/** The file write this command makes, as a rule name, or null. */
function fileWrite(c, powershell = false) {
  const writes = c.redirects.filter(writesFile);
  if (writes.some((r) => r.op.includes('>>'))) return c.heredoc ? 'heredoc-file' : 'file-write';
  const stdout = writes.some((r) => r.fd === '' || r.fd === '1' || r.fd === '&');
  if (stdout && (c.heredoc || REDIRECT_WRITERS.has(c.name))) return c.heredoc ? 'heredoc-file' : 'file-write';
  if (c.name === 'tee') {
    const files = c.args.map((a) => plain(a.raw)).filter((a) => !a.startsWith('-') && !NULL_TARGETS.has(a.toLowerCase()));
    if (files.length) return c.heredoc ? 'heredoc-file' : 'file-write';
  }
  if (PS_WRITERS.has(c.name) || (powershell && PS_ALIASES.has(c.name))) return 'file-write';
  return null;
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

/**
 * The finding for one main-session shell line, or null.
 * @param {string} command the Bash or PowerShell command line
 * @param {{ powershell?: boolean }} [o]
 * @returns {{ rule: string, reason: string } | null}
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
  // A settings or limit change, or an owner override, on the line: the deny says to split it off (it still asks alone).
  const settings = parts.some(
    (c) =>
      isQueueCli(c) &&
      ((c.args[0] && ['settings', 'limit', 'limits'].includes(plain(c.args[0].raw))) ||
        c.args.some((x, i) => (plain(x.raw) === '--by' && c.args[i + 1] && plain(c.args[i + 1].raw) === 'owner') || plain(x.raw) === '--allow-guard')),
  );
  let found = null;
  for (const c of parts) {
    const write = fileWrite(c, Boolean(o.powershell));
    if (write) {
      found = {
        rule: write,
        what: write === 'heredoc-file' ? 'a heredoc written to a file' : 'a file written from the shell (a redirect, tee or a write cmdlet)',
      };
      break;
    }
    if (nodeWrite(c)) {
      found = { rule: 'node-e-write', what: 'inline node code that writes a file; never node -e for a file, use Edit or Write' };
      break;
    }
    const g = gitSub(c);
    if (g && (g.sub === 'commit' || g.sub === 'add')) {
      const { pathspec, messages } = gitParts(g.sub, g.rest);
      if (pathspec.some((x) => x.subst || x.vars.some((v) => substAssigned.has(v)))) {
        found = { rule: 'pathspec-subst', what: `a git ${g.sub} pathspec built with $(...) or a backtick` };
        break;
      }
      if (messages.some((x) => x.vars.some((v) => assigned.has(v)))) {
        found = {
          rule: 'message-var',
          what: 'a commit message built from a shell variable set on the same line; write the message to a file and use git commit -F <file> -- <paths>',
        };
        break;
      }
    }
  }
  if (!found) {
    const list = parts.find((c) => isQueueCli(c) && listFromSubst(c, substAssigned));
    if (list) {
      found = {
        rule: 'files-subst',
        what: 'a queue file list built with $(...) or a variable set from one; write the list out in one plain command',
      };
    }
  }
  if (!found && o.cdChain === true && parts.length > 1 && ['cd', 'pushd', 'set-location'].includes(parts[0].name)) {
    found = { rule: 'cd-chain', what: 'cd followed by more commands; use absolute paths and run each command alone' };
  }
  if (!found) return null;
  let reason = `Shell shape (${found.what}). ${POINTER}`;
  if (settings && found.rule !== 'cd-chain') {
    reason += ' Split: the settings change alone (it, or an owner override, still asks for the owner), the file via Write.';
  }
  return { rule: found.rule, reason };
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

module.exports = { finding, scan, POINTER };
