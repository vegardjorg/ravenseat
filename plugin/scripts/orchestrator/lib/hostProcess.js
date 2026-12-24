// =============================================================
// hostProcess.js: which programs are above this command, read from the machine's process list (HOST-ID-1).
//
// Why: --host, RAVENSEAT_HOST and a new session name are the caller's own words, so a Codex or Antigravity session could
// record itself as Claude Code. The programs above the command are not the caller's words. lib/clients/index.js cursorHost
// refuses a claim that does not fit them; cli/ghWrite.mjs reads the shell line Claude Code ran from the same list.
//
//   readProcesses()          the process list, or null when it cannot be read (one query, about a second on Windows)
//   chainAbove(list, pid)    the rows from pid up to the root
//   programsAbove(list)      { clients, complete }: the clients above, and whether the chain reaches a terminal or desktop
//
// Limits: a layer, not a wall. A program that starts its command through the desktop itself, or edits the marker, is not
// seen. A terminal that is not in TERMINAL_OR_DESKTOP makes the chain unclear, which only matters while another client is
// the recorded host.
// Used by: lib/clients/index.js, cli/ghWrite.mjs. Tested in: tests/orchestrator/lib/__tests__/hostProcess.test.ts.
// =============================================================
'use strict';

const { execFileSync } = require('node:child_process');

/** Per client id: its program's name, and its script when it runs behind node (an npm install). */
const PROGRAMS = Object.freeze({
  claude: { exe: /^claude(?:\.exe)?$/i, script: /@anthropic-ai[\\/]claude-code[\\/]/i },
  // Codex starts commands through helpers of its own (codex-command-runner.exe), so its prefix counts too.
  codex: { exe: /^codex(?:-[\w-]+)?(?:\.exe)?$/i, script: /@openai[\\/]codex[\\/]/i },
  antigravity: { exe: /^agy(?:\.exe)?$/i, script: null },
});

/**
 * Where a chain that was not cut ends. On Windows the program that started explorer.exe has always exited, so the end of
 * the list says nothing: the chain must hold one of these. Linux cuts a name to 15 characters.
 */
const TERMINAL_OR_DESKTOP =
  /^(?:(?:explorer|windowsterminal|sshd)(?:\.exe)?|sshd-session|login|terminal|iterm2|gnome-terminal.*|gnome-shell|plasmashell|konsole|xterm|alacritty|kitty|ghostty|wezterm-gui)$/i;

const RUNTIME = /^(?:node|nodejs|bun)(?:\.exe)?$/i;
const FLAG_WITH_VALUE = /^(?:-r|--require|--import|--loader|--experimental-loader|-C|--conditions)$/;
const MAX_CHAIN = 64;

const baseName = (p) => String(p ?? '').replace(/\\/g, '/').split('/').pop();

/** The process list for the walk ({ pid, ppid, name, cmd, started? }), or null when it cannot be read. */
function readProcesses() {
  try {
    if (process.platform === 'win32') {
      // One process query, then only the chain above this process goes back (the whole list's JSON is large).
      const script =
        '[Console]::OutputEncoding = [Text.Encoding]::UTF8; $p = ' +
        Number(process.ppid) +
        '; $all = @{}; foreach ($x in (Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate)) { $all[[int]$x.ProcessId] = $x }; ' +
        '$out = @(); for ($i = 0; $i -lt 64 -and $p; $i++) { $o = $all[[int]$p]; ' +
        'if (-not $o) { break }; $s = $null; if ($o.CreationDate) { $s = ([DateTimeOffset]$o.CreationDate).ToUnixTimeMilliseconds() }; ' +
        '$out += [pscustomobject]@{ pid = $o.ProcessId; ppid = $o.ParentProcessId; name = $o.Name; cmd = $o.CommandLine; started = $s }; ' +
        'if ($o.ParentProcessId -eq $p) { break }; $p = $o.ParentProcessId }; ConvertTo-Json -InputObject $out -Compress';
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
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
    const out = execFileSync('ps', ['-ww', '-eo', 'pid=,ppid=,comm=,args='], { encoding: 'utf8', timeout: 45_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const list = [];
    for (const l of out.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l);
      if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3], cmd: m[4] });
    }
    return list;
  } catch {
    return null; // error-ignored: null is the answer "could not be read", and both callers treat it as unclear
  }
}

/** The rows from `pid` up to the root, nearest first. */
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
  const scriptName = script == null ? null : baseName(script).replace(/\.[cm]?js$/i, '');
  for (const [id, x] of Object.entries(PROGRAMS))
    if (x.exe.test(name) || (script != null && (x.exe.test(scriptName) || x.script?.test(script)))) return id;
  return null;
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
  const chain = chainAbove(list, pid);
  // Windows keeps the parent's number after it exits and can give the number to a new program: a "parent" that started
  // after its child is not its parent, so the chain ends below it.
  const cut = chain.findIndex((p, i) => i > 0 && p.started != null && chain[i - 1].started != null && Number(p.started) > Number(chain[i - 1].started));
  const real = cut < 0 ? chain : chain.slice(0, cut);
  return {
    clients: [...new Set(real.map(clientOfProcess).filter(Boolean))],
    complete: real.some((p) => TERMINAL_OR_DESKTOP.test(baseName(p.name))),
  };
}

module.exports = { PROGRAMS, readProcesses, chainAbove, clientOfProcess, programsAbove };
