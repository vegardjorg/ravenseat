// =============================================================
// hostProcess.js: which programs are above this command, read from the machine's process list (HOST-ID-1).
//
// Why: --host, RAVENSEAT_HOST and a new session name are the caller's own words, so a Codex or Antigravity session could
// record itself as Claude Code. The programs above the command are not the caller's words. lib/clients/index.js cursorHost
// refuses a claim that does not fit them; cli/ghWrite.mjs reads the shell line the client ran from the same list.
//
//   readProcesses()          the process list, or null when it cannot be read (one query, about a second on Windows)
//   chainAbove(list, pid)    the rows from pid up to the root
//   programsAbove(list)      { clients, complete }: the clients above, and whether the chain reaches a terminal or desktop
//   programLines(list)       the same chain as "<process number> <program name>" lines (ravenseat orchestrator programs)
//
// Limits: a layer, not a wall. A program that starts its command through the desktop itself, or edits the marker, is not
// seen. A terminal that is not in TERMINAL_OR_DESKTOP makes the chain unclear, which only matters while another client is
// the recorded host, or was the last one before "orchestrator stop" (lib/clients/index.js otherHostMarker); a tmux or screen
// server is one such (it is started apart from the terminal that shows it). A sandbox that hides the programs above
// it, or blocks ps, also makes the chain unclear, so a claim from inside it is accepted here while Claude Code is recorded, or
// no host is and no marker of another client is left. Antigravity's does: in agy 1.6.2 on Windows the list held not even the
// command's own parent, and an `agy -p` run of 1.6.4 without full access gave an empty one too (27.12.2026);
// Codex's may. No hook refuses such a claim by its text, since that stopped ordinary lines (SELF-ACCESS-1).
// While that client is the recorded host the CLI refuses the claim itself (lib/clients/index.js cursorHost). An empty chain alone is no proof of a sandbox: a parent that has exited, a detached run and
// `docker exec` give one too. Antigravity is matched as agy only: a shell under a desktop app of its own with another program
// name reads as the owner's terminal.
// Used by: lib/clients/index.js, cli/ghWrite.mjs, cli/orchestrator.mjs. Tested in: tests/orchestrator/lib/__tests__/hostProcess.test.ts.
// =============================================================
'use strict';

const { execFileSync } = require('node:child_process');

/**
 * Per client id: its program's name, and behind node (an npm install) its command's name and its package's folder. Only
 * the client itself: a script of someone else's named codex-review is not Codex.
 */
const PROGRAMS = Object.freeze({
  claude: { exe: /^claude(?:\.exe)?$/i, bin: 'claude', script: /@anthropic-ai[\\/]claude-code[\\/]/i },
  // Codex's own programs, helpers and per-platform names (codex-exec, codex-app-server, codex-mcp-server and codex-linux-sandbox, which Linux
  // cuts to 15 characters, codex-acp in an editor, codex-x86_64-pc-windows-msvc.exe), never every name that starts with codex.
  codex: {
    exe: /^codex(?:-command-runner|-command-r|-linux-san(?:dbox)?|-windows-sandbox(?:-setup)?|-exec|-app-server?|-mcp-server?|-acp|-(?:x86_64|aarch64)[\w-]*)?(?:\.exe)?$/i,
    bin: 'codex',
    script: /@openai[\\/]codex[\\/]/i,
  },
  antigravity: { exe: /^agy(?:\.exe)?$/i, bin: 'agy', script: null },
});

/**
 * Where a chain that was not cut ends. On Windows the program that started explorer.exe has always exited, so the end of
 * the list says nothing: the chain must hold one of these: a desktop, a terminal, or an editor with a terminal in it (an
 * editor started from a shell that has exited has no desktop above it). Linux cuts a name to 15 characters. conhost.exe
 * is not here: it hosts any console program, also one nobody sees.
 */
const TERMINAL_OR_DESKTOP = new RegExp(
  `^(?:${[
    'explorer|windowsterminal|sshd|sshd-session|login|terminal|gnome-shell|plasmashell',
    'iterm2|gnome-terminal.*|konsole|xterm|xfce4-terminal|alacritty|kitty|ghostty|wezterm-gui|mintty|conemu(?:64)?|tabby|hyper',
    'code|code - insiders|code helper.*|code - insiders helper.*|codium|vscodium|cursor|cursor helper.*|windsurf|zed',
    '(?:idea|webstorm|pycharm|rider|goland|phpstorm|clion)(?:64)?|devenv',
  ].join('|')})(?:\\.exe)?$`,
  'i',
);

const RUNTIME = /^(?:node|nodejs|bun)(?:\.exe)?$/i;
const FLAG_WITH_VALUE = /^(?:-r|--require|--import|--loader|--experimental-loader|-C|--conditions)$/;
const MAX_CHAIN = 64;

const baseName = (p) => String(p ?? '').replace(/\\/g, '/').split('/').pop();

/**
 * The PowerShell script of readProcesses on Windows: one process query, then only the chain above `pid` goes back (the whole
 * list's JSON is large). A program is taken once: a reused process number can make the chain a loop. Measured 26.12: about
 * 0.7 s, 0.25 s of it PowerShell's own start; a query per step in the same PowerShell, by key or filtered, is slower.
 */
const windowsScript = (pid) =>
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8; $p = ' +
  Number(pid) +
  '; $all = @{}; foreach ($x in (Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate)) { $all[[int]$x.ProcessId] = $x }; ' +
  `$out = @(); for ($i = 0; $i -lt ${MAX_CHAIN} -and $p; $i++) { $o = $all[[int]$p]; ` +
  'if (-not $o) { break }; $all.Remove([int]$p); $s = $null; if ($o.CreationDate) { $s = ([DateTimeOffset]$o.CreationDate).ToUnixTimeMilliseconds() }; ' +
  '$out += [pscustomobject]@{ pid = $o.ProcessId; ppid = $o.ParentProcessId; name = $o.Name; cmd = $o.CommandLine; started = $s }; ' +
  '$p = $o.ParentProcessId }; ConvertTo-Json -InputObject $out -Compress';

/** The process list for the walk ({ pid, ppid, name, cmd, started? }), or null when it cannot be read. */
function readProcesses() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', windowsScript(process.ppid)], {
        encoding: 'utf8',
        timeout: 45_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const parsed = JSON.parse(out || '[]');
      return Array.isArray(parsed) ? parsed : [parsed];
    }
    // -ww: the whole command line (ps cuts it to the screen width otherwise, and the --post may be in the cut part).
    const ps = (columns) =>
      execFileSync('ps', ['-ww', '-eo', columns], { encoding: 'utf8', timeout: 45_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return parsePs(ps('pid=,ppid=,comm='), ps('pid=,args='));
  } catch {
    return null; // error-ignored: null is the answer "could not be read", and both callers treat it as unclear
  }
}

/**
 * The rows from two ps answers. Two, because a name can hold spaces (on macOS it is the program's whole path), so in one
 * line nothing says where the name ends and the command line starts.
 */
function parsePs(names, commands) {
  const cmds = new Map();
  for (const l of commands.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(l);
    if (m) cmds.set(m[1], m[2]);
  }
  const list = [];
  for (const l of names.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*\S)\s*$/.exec(l);
    if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3], cmd: cmds.get(m[1]) ?? '' });
  }
  return list;
}

/** The rows from `pid` up to the root, nearest first, as the process numbers link them (programsAbove also cuts a reused number). */
function chainAbove(list, pid = process.ppid) {
  const byPid = new Map(list.filter((p) => p && Number.isFinite(Number(p.pid))).map((p) => [Number(p.pid), p]));
  const chain = [];
  const seen = new Set();
  for (let at = byPid.get(Number(pid)); at && chain.length < MAX_CHAIN && !seen.has(Number(at.pid)); at = byPid.get(Number(at.ppid))) {
    seen.add(Number(at.pid));
    chain.push(at);
  }
  return chain;
}

/** The script a node (or bun) command line runs, or null when the program is not one of them. */
function scriptOf(p) {
  const words = (String(p.cmd ?? '').match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^"|"$/g, ''));
  if (!RUNTIME.test(baseName(p.name)) && !RUNTIME.test(baseName(words[0]))) return null;
  for (let i = 1; i < words.length; i++) {
    if (FLAG_WITH_VALUE.test(words[i])) i++;
    else if (!words[i].startsWith('-')) return words[i];
  }
  return null;
}

/** The client id a process is, or null. Only the program counts: a client's name in a shell line's text does not. */
function clientOfProcess(p) {
  const name = baseName(p.name);
  const script = scriptOf(p);
  for (const [id, x] of Object.entries(PROGRAMS))
    if (x.exe.test(name) || (script != null && (baseName(script).toLowerCase() === x.bin || x.script?.test(script)))) return id;
  return null;
}

/**
 * The real chain above `pid`. Windows keeps the parent's number after it exits and can give the number to a new program:
 * a "parent" that started after its child is not its parent, so the chain ends below it.
 */
function realChain(list, pid) {
  const chain = chainAbove(list, pid);
  const cut = chain.findIndex((p, i) => i > 0 && p.started != null && chain[i - 1].started != null && Number(p.started) > Number(chain[i - 1].started));
  return cut < 0 ? chain : chain.slice(0, cut);
}

/**
 * `ravenseat orchestrator programs`: one "<process number> <program name>" line per program above the command, nearest
 * first. Never a command line or a folder (either can hold a secret or a user name). null: the list cannot be read.
 */
function programLines(list, { pid = process.ppid } = {}) {
  if (!Array.isArray(list)) return null;
  return realChain(list, pid).map((p) => `${Number(p.pid)} ${baseName(p.name).replace(/\p{Cc}/gu, '')}`);
}

/**
 * The clients above the command (nearest first, each once), and whether the chain is complete: it reaches a terminal or
 * the desktop, not a program that has exited. An unreadable list is no clients and not complete.
 * @param {object[]|null} list readProcesses(), or a recorded list (tests)
 * @param {{ pid?: number }} [o] where the walk starts (default: this process's parent)
 * @returns {{ clients: string[], complete: boolean }}
 */
function programsAbove(list, { pid = process.ppid } = {}) {
  if (!Array.isArray(list)) return { clients: [], complete: false };
  const real = realChain(list, pid);
  return {
    clients: [...new Set(real.map(clientOfProcess).filter(Boolean))],
    complete: real.some((p) => TERMINAL_OR_DESKTOP.test(baseName(p.name))),
  };
}

module.exports = { PROGRAMS, readProcesses, windowsScript, parsePs, chainAbove, realChain, clientOfProcess, programLines, programsAbove };
