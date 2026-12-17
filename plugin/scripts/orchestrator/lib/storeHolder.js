// =============================================================
// lib/storeHolder.js: who holds a store file open, and keeping shell readers off the data folder (QUEUE-LOCK-1).
//
// WHY: on 18.12 a track agent ran a grep with a bounded repeat on queue.json (3.2 MB on one line). It ran about 30
// minutes, and on Windows grep held the file open without delete sharing, so every store commit's rename onto
// queue.json failed with EPERM, a journal was left that doctor --fix could not finish, and every queue write stopped.
// The error never named the holder: the orchestrator found it by hand with the Windows Restart Manager.
//
//   holdersOf(files, o)   the processes that hold any of `files` open, through the Restart Manager (RmStartSession,
//                         RmRegisterResources, RmGetList) in one short PowerShell call, capped at LOOKUP_MS. Best effort:
//                         [] or null off Windows, on a time-out or on any failure. o.run replaces the call (tests).
//   heldText(holders)     "held open by grep.exe (process 1234)", or "a process holds it open" when nobody is known
//   isHeldError(e)        the rename codes a held target gives on Windows (lib/stateFile.js RETRY_CODES)
//   dataReadDeny(cmd, o)  the deny reason for a shell line that runs a reader (grep, rg, findstr, Select-String, cat,
//                         Get-Content ...) on a path inside the data folder, else null. Only paths that resolve INTO
//                         the data folder count: a line whose paths are all outside it is never denied. The Read tool
//                         is not affected (it reads and closes the file at once).
//
// Used by: lib/store/index.js (the recovery's and the commit's error text, journals() for doctor), cli/store.mjs
// (doctor's store journal row), hook-prompt-shape.mjs (promptShapeDeny). Tested in: lib/__tests__/store.test.ts.
// =============================================================
'use strict';

const cp = require('node:child_process');
const path = require('node:path');

const { RETRY_CODES } = require('./stateFile.js');

/** The lookup's cap: PowerShell starts and compiles the Restart Manager call within it on a normal machine. */
const LOOKUP_MS = 3000;

/** The Restart Manager call, as PowerShell source; the files come in RS_HELD_FILES, separated by '|'. */
const PS_SOURCE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class RsHeld {
  [StructLayout(LayoutKind.Sequential)] struct FT { public uint lo; public uint hi; }
  [StructLayout(LayoutKind.Sequential)] struct UP { public int pid; public FT start; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct PI {
    public UP proc;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string app;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string svc;
    public int type; public uint status; public uint session;
    [MarshalAs(UnmanagedType.Bool)] public bool restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int flags, string key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint nf, string[] files, uint na, IntPtr apps, uint ns, string[] svcs);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint n, [In, Out] PI[] info, ref uint reasons);
  public static string[] Who(string[] files) {
    var res = new List<string>();
    uint h;
    if (RmStartSession(out h, 0, Guid.NewGuid().ToString("N")) != 0) return res.ToArray();
    try {
      if (RmRegisterResources(h, (uint)files.Length, files, 0, IntPtr.Zero, 0, null) != 0) return res.ToArray();
      uint needed = 0, n = 0, reasons = 0;
      int r = RmGetList(h, out needed, ref n, null, ref reasons);
      if (r == 234 && needed > 0) {
        var info = new PI[needed];
        n = needed;
        if (RmGetList(h, out needed, ref n, info, ref reasons) == 0)
          for (int i = 0; i < n; i++) res.Add(info[i].proc.pid + "\t" + info[i].app);
      }
    } finally { RmEndSession(h); }
    return res.ToArray();
  }
}
"@
foreach ($line in [RsHeld]::Who($env:RS_HELD_FILES.Split('|'))) {
  $parts = $line.Split([char]9)
  $p = Get-Process -Id ([int]$parts[0]) -ErrorAction SilentlyContinue
  if ($p) { Write-Output ($parts[0] + [char]9 + $p.ProcessName + '.exe') } else { Write-Output $line }
}
`;

/** The real lookup: one PowerShell process, capped at timeoutMs. Returns its stdout, or null on any failure. */
function runPowerShell(files, timeoutMs) {
  const r = cp.spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS_SOURCE, 'utf16le').toString('base64')],
    { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env: { ...process.env, RS_HELD_FILES: files.join('|') } },
  );
  if (r.error || r.status !== 0) return null;
  return String(r.stdout ?? '');
}

/**
 * The processes that hold any of `files` open: [{ pid, name }], [] when none is known, or null when the lookup could
 * not run (not Windows, a time-out, a failure). Never throws.
 * @param {string|string[]} files
 * @param {{ platform?: string, run?: (files: string[], timeoutMs: number) => string|null, timeoutMs?: number }} [o]
 */
function holdersOf(files, o = {}) {
  const list = (Array.isArray(files) ? files : [files]).filter((x) => typeof x === 'string' && x && !x.includes('|')).map((x) => path.resolve(x));
  if (!list.length) return [];
  if ((o.platform ?? process.platform) !== 'win32' && !o.run) return null;
  try {
    const out = (o.run ?? runPowerShell)(list, o.timeoutMs ?? LOOKUP_MS);
    if (typeof out !== 'string') return null;
    const seen = new Set();
    const holders = [];
    for (const line of out.split(/\r?\n/)) {
      const m = /^(\d+)\t(.+)$/.exec(line.trim());
      if (!m || seen.has(m[1]) || Number(m[1]) === process.pid) continue;
      seen.add(m[1]);
      holders.push({ pid: Number(m[1]), name: m[2].trim() });
    }
    return holders;
  } catch {
    return null; // error-ignored: best effort, the caller says "a process holds it open"
  }
}

/** "held open by grep.exe (process 1234)", several joined with "and"; without a known holder "a process holds it open". */
function heldText(holders) {
  if (!Array.isArray(holders) || !holders.length) return 'a process holds it open';
  return `held open by ${holders.map((h) => `${h.name} (process ${h.pid})`).join(' and ')}`;
}

/** A rename or removal another process's open handle refused (Windows). */
const isHeldError = (e) => RETRY_CODES.has(e?.code);

/**
 * Doctor's fix words for a journal whose target is held: names the holder and gives the owner the two ways on.
 * @param {{ pid: number, name: string }[]} holders
 * @param {string} cli the command name (ravenseat)
 */
function heldFixText(holders, cli = 'ravenseat') {
  return (
    `the target is ${heldText(holders)}: the owner may end ${holders?.length === 1 ? 'that process' : 'those processes'} ` +
    `(it only reads), or wait until it ends; then ${cli} doctor --fix`
  );
}

// ---- the shell readers on the data folder ------------------------------------------------------------------------------

/** Commands that read a file and hold it open while they run (bash, cmd and PowerShell names and aliases). */
const READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls', 'cat', 'get-content', 'gc', 'type', 'head', 'tail', 'less', 'more', 'awk', 'sed', 'jq', 'wc']);
/** A cheap first look: a line without any reader word costs no tokenising and no config read. */
const READER_WORD = /(^|[^\w-])(grep|egrep|fgrep|rg|findstr|select-string|sls|cat|get-content|gc|type|head|tail|less|more|awk|sed|jq|wc)(\.exe)?([^\w-]|$)/i;

/**
 * The shell line as segments of words: quotes kept out of the words, a segment ends at an unquoted | ; & or newline.
 * Backslash escapes only in bash (in PowerShell and cmd it is the path separator).
 */
function segmentsOf(command, shell = 'bash') {
  const segs = [];
  let words = [];
  let cur = null;
  let q = null;
  const s = String(command);
  const end = () => {
    if (cur !== null) words.push(cur);
    cur = null;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"' && shell === 'bash' && i + 1 < s.length) cur += s[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      q = c;
      cur = cur ?? '';
    } else if (c === '\\' && shell === 'bash' && i + 1 < s.length && s[i + 1] !== '\n') cur = (cur ?? '') + s[++i];
    else if ((/\s/.test(c) && c !== '\n') || c === '<') end(); // grep x < file: the file is a word of the same command
    else if (c === '|' || c === ';' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '>') {
      end();
      if (words.length) segs.push(words);
      words = [];
    } else cur = (cur ?? '') + c;
  }
  end();
  if (words.length) segs.push(words);
  return segs;
}

/** The command word: no folder, no .exe, lower case. */
const commandWord = (w) => path.basename(String(w).replace(/\\/g, '/')).replace(/\.exe$/i, '').toLowerCase();

/** A Git Bash path (/c/x) as a Windows one (c:/x) on Windows; anything else as it is, forward slashes. */
function hostPath(p, platform) {
  const t = String(p).replace(/\\/g, '/');
  if (platform === 'win32') {
    const m = /^\/([a-z])(\/.*)?$/i.exec(t);
    if (m) return `${m[1]}:${m[2] ?? '/'}`;
  }
  return t;
}

/** Is the word a path inside (or equal to) the data folder? Resolved against cwd; case-insensitive on Windows. */
function inData(word, dataAbs, cwd, platform) {
  if (!word || word.startsWith('-') || /^[a-z][a-z0-9+.-]*:\/\//i.test(word)) return false;
  const P = platform === 'win32' ? path.win32 : path.posix;
  const norm = (x) => {
    const r = P.resolve(x).replace(/\\/g, '/').replace(/\/+$/, '');
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  const base = norm(hostPath(dataAbs, platform));
  const target = norm(P.resolve(hostPath(cwd, platform), hostPath(word, platform)));
  return target === base || target.startsWith(`${base}/`);
}

/** Readers whose first plain word is a pattern or a script, not a file (unless -e, -f or -Pattern gives it). */
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'findstr', 'select-string', 'sls', 'awk', 'sed', 'jq']);
const PATTERN_FLAG = /^(-e|-f|--regexp(=.*)?|--file(=.*)?|-pattern|--expression(=.*)?|\/[cg]:.*)$/i;

/**
 * The words of a segment that may name a file: each word, and the value after = in --file=x or -Path=x. For a reader
 * in PATTERN_FIRST without a pattern flag, the first plain word is its pattern and is left out (grep "scripts/.queue"
 * plugin/x.js reads only plugin/x.js).
 */
function pathWords(cmd, words) {
  const out = [];
  let skip = PATTERN_FIRST.has(cmd) && !words.some((w) => PATTERN_FLAG.test(w));
  for (const w of words) {
    if (skip && !w.startsWith('-') && !(cmd === 'findstr' && w.startsWith('/'))) {
      skip = false;
      continue;
    }
    out.push(w);
    const eq = w.indexOf('=');
    if (w.startsWith('-') && eq > 0) out.push(w.slice(eq + 1));
  }
  return out;
}

/** The deny reason's way on, also the test's anchor. */
const DATA_READ_FIX = 'use ravenseat info <id> --json, ravenseat show --filter, or the Read tool';

/**
 * The deny reason for a shell line that runs a reader on a file in the data folder, else null. Fails open (null) on
 * anything it cannot work out: it never denies a line whose paths are all outside the data folder.
 * @param {string} command
 * @param {{ dataFolder: string, cwd?: string, shell?: 'bash'|'powershell', platform?: string }} o
 * @returns {{ reason: string, rule: string } | null}
 */
function dataReadDeny(command, o = {}) {
  if (typeof command !== 'string' || !o.dataFolder || !READER_WORD.test(command)) return null;
  const platform = o.platform ?? process.platform;
  const cwd = o.cwd ?? process.cwd();
  for (const seg of segmentsOf(command, o.shell)) {
    let i = 0;
    while (i < seg.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i])) i++; // X=1 grep ...
    if (i >= seg.length || !READERS.has(commandWord(seg[i]))) continue;
    const hit = pathWords(commandWord(seg[i]), seg.slice(i + 1)).find((w) => inData(w, o.dataFolder, cwd, platform));
    if (!hit) continue;
    return {
      // refusal: data-folder-read
      reason:
        `DATA FOLDER GUARD: ${commandWord(seg[i])} on ${hit} reads the queue's data folder directly. A long read holds the ` +
        `file open, and on Windows every queue write then fails until it ends. Instead: ${DATA_READ_FIX}.`,
      rule: 'data-folder-read',
    };
  }
  return null;
}

module.exports = { LOOKUP_MS, holdersOf, heldText, heldFixText, isHeldError, dataReadDeny, DATA_READ_FIX, segmentsOf };
