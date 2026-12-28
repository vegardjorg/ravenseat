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
//                         is not affected (it reads and closes the file at once). One named text file of at most
//                         SMALL_READ_BYTES passes too (smallRead); the queue file, the archive, the time log, keys,
//                         owner records, links, patterns and a search over a folder never do.
//
// Used by: lib/store/index.js (the recovery's and the commit's error text, journals() for doctor), cli/store.mjs
// (doctor's store journal row), hook-prompt-shape.mjs (promptShapeDeny). Tested in: lib/__tests__/store.test.ts and
// lib/__tests__/pushGuard.test.ts (the small read).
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

// ---- the small read that passes (FRICTION-READS-1) ---------------------------------------------------------------------

/** The size limit of a small read: a plain read of it is over at once (a slow pattern may not be, so smallName leaves out the files written under the queue lock). */
const SMALL_READ_BYTES = 64 * 1024;
/**
 * The readers a small read may use, with the options known to read only the named file, once: `opt` stands alone,
 * `value` takes a number, `word` a plain word, `pattern` a pattern, `file` the file. Anything else (recursive, follow,
 * a pattern file, sed, awk, rg, less) is refused as before.
 */
const NUMBER = /^[+-]?\d+(?:,\d+)?$/;
const LINES = { opt: /^-(?:\d+|[nc][+-]?\d+|[qv])$/, value: /^-[nc]$/ };
const GREP = { opt: /^-(?:[EFGHILchilnoqsvwx]+|[ABCm]?\d+)$/, value: /^-[ABCm]$/, pattern: /^-e$/, first: true };
const GET = { opt: /^-raw$/i, value: /^-(?:tail|totalcount|head|first|last)$/i, word: /^-encoding$/i, file: /^-(?:path|literalpath)$/i };
const SELECT = {
  opt: /^-(?:simplematch|casesensitive|allmatches|quiet|notmatch|list|raw)$/i,
  value: /^-context$/i, word: /^-encoding$/i, pattern: /^-pattern$/i, file: /^-(?:path|literalpath)$/i, first: true,
};
const SMALL_READERS = new Map(Object.entries({
  cat: { opt: /^-[AbEenstTuv]+$/ }, wc: { opt: /^-[clmwL]+$/ }, head: LINES, tail: LINES, grep: GREP, egrep: GREP, fgrep: GREP,
  'get-content': GET, gc: GET, type: GET, 'select-string': SELECT, sls: SELECT,
}));
/** Public in the register, but big, held under a lock or with keys in them: never read from the shell. */
const NEVER_SMALL = new Set(['queue-archive', 'archive-months', 'archive-old', 'queue-snapshots', 'time-log', 'log-index', 'secrets-backup', 'locks', 'journal']);

/**
 * Does the reader get this pattern as written? A variable can hold an option (-r) or files, and so can a glob the shell
 * expands, so a glob mark counts only where the whole word stands in quotes each time it is on the line.
 */
function literalPattern(w, line) {
  if (/`|\$[\w{(@*!#?$'"-]|^@/.test(w)) return false;
  if (!/[*?[{~]/.test(w)) return true;
  const word = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bare = line.replace(new RegExp(`(^|\\s)(?:'${word}'|"${word}")(?=[\\s|;&]|$)`, 'g'), '$1');
  return bare !== line && !bare.includes(w);
}

/** The one file a reader's words name, or null: an option it does not know, a built pattern, no file, or more than one. */
function onlyFile(cmd, words, shell, line) {
  const spec = cmd === 'cat' && shell === 'powershell' ? GET : SMALL_READERS.get(cmd);
  if (!spec) return null;
  const files = [];
  let first = !!spec.first && !words.some((w) => spec.pattern.test(w));
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (spec.value?.test(w) || spec.word?.test(w)) {
      const v = words[++i];
      if (v === undefined || !(spec.value?.test(w) ? NUMBER : /^\w[\w-]*$/).test(v)) return null;
    } else if (spec.pattern?.test(w)) {
      if (!literalPattern(words[++i] ?? '', line)) return null;
    } else if (spec.file?.test(w)) files.push(words[++i]);
    else if (w.startsWith('-')) {
      if (!spec.opt.test(w)) return null;
    } else if (first) {
      first = false;
      if (!literalPattern(w, line)) return null;
    } else files.push(w);
  }
  return files.length === 1 && files[0] ? files[0] : null;
}

/** May this file (its path inside the data folder) be read from the shell? By name: a text file, no big or guarded one. */
function smallName(rel) {
  const { classify } = require('./store/families.js');
  const segs = rel.toLowerCase().split(/[\\/]/);
  const name = segs[segs.length - 1];
  if (segs.some((s) => !s || s.startsWith('.')) || !/\.(?:md|txt|log|json|jsonl|patch|diff)$/.test(name)) return false;
  const top = classify(segs[0], segs.length > 1);
  // A mission and a merge log are named after the task (BOARD-KEY-1), so a key word in their name says nothing.
  const taskNamed = /^missions/.test(top?.name ?? '') || (segs.length === 1 && /^merge-.+\.log$/.test(name));
  if (/^(?:queue\.json|times)/.test(name) || (!taskNamed && /key|secret|token|credential/.test(name))) return false;
  // Not a file written under the queue lock either: a slow pattern on it would hold up a queue write.
  return [top, classify(name, false)].every((f) => !f || (f.trust === 'public' && f.lock !== 'queue' && !NEVER_SMALL.has(f.name)));
}

/**
 * Is this reader's segment a read of one named small text file in the data folder? Fails closed: a link, a pattern, a
 * path or size that cannot be read, or a second file in the line's words is no small read, so the line is refused.
 */
function smallRead(cmd, words, { dataFolder, cwd, platform, shell, line, fsImpl = require('node:fs') }) {
  const word = onlyFile(cmd, words, shell, line);
  if (!word || words.filter((w) => inData(w, dataFolder, cwd, platform)).length !== 1 || !inData(word, dataFolder, cwd, platform)) return false;
  // Letters, digits and plain marks only: no glob, brace, variable, list, short name (~1) or stream (a:b).
  if (!/^(?:[A-Za-z]:)?[\p{L}\p{N}_.+ /\\-]+$/u.test(word)) return false;
  // A step up is only read at the start: after a link the shell and path.resolve go to different folders.
  const steps = word.split(/[\\/]+/);
  while (steps[0] === '..' || steps[0] === '.') steps.shift();
  if (steps.includes('..')) return false;
  const P = platform === 'win32' ? path.win32 : path.posix;
  const base = P.resolve(hostPath(dataFolder, platform));
  if (P.parse(base).root === base) return false; // the hook's first look asks with '/' as the folder (hook-prompt-shape.mjs)
  const file = P.resolve(hostPath(cwd, platform), hostPath(word, platform));
  const fold = (x) => (platform === 'win32' ? x.toLowerCase() : x);
  const rel = P.relative(fold(base), fold(file));
  if (!smallName(rel)) return false;
  try {
    const st = fsImpl.lstatSync(file);
    if (!st.isFile() || st.nlink > 1 || !Number.isFinite(st.size) || st.size > SMALL_READ_BYTES) return false;
    const real = fsImpl.realpathSync.native ?? fsImpl.realpathSync;
    return fold(P.relative(real(base), real(file))) === rel;
  } catch {
    return false; // error-ignored: not readable here, so the line is refused as before
  }
}

/**
 * The line without `2>&1` and `2>/dev/null`, or null when it writes to a file, changes folder or goes on over a line
 * break (segmentsOf would not see the words after it): never a small read.
 */
function smallLine(command) {
  if (/[\\`]\r?\n/.test(command)) return null;
  const line = command.replace(/(\s)2>(?:&1|\s?\/dev\/null|\s?\$null)(?=[\s|;&)]|$)/g, '$1');
  return line.includes('>') || /(?:^|[^\w-])(?:cd|chdir|pushd|popd|sl|set-location|push-location|pop-location)(?![\w-])/i.test(line) ? null : line;
}

/** The deny reason's way on, also the test's anchor. */
const DATA_READ_FIX = 'use ravenseat info <id> --json, ravenseat show --filter, the Grep tool for a search, or the Read tool';

/**
 * The deny reason for a shell line that runs a reader on a file in the data folder, else null. Fails open (null) on
 * anything it cannot work out: it never denies a line whose paths are all outside the data folder. A read of one named
 * small text file passes (smallRead).
 * @param {string} command
 * @param {{ dataFolder: string, cwd?: string, shell?: 'bash'|'powershell', platform?: string, fsImpl?: object }} o
 * @returns {{ reason: string, rule: string } | null}
 */
function dataReadDeny(command, o = {}) {
  if (typeof command !== 'string' || !o.dataFolder || !READER_WORD.test(command)) return null;
  const platform = o.platform ?? process.platform;
  const cwd = o.cwd ?? process.cwd();
  const plain = smallLine(command);
  for (const seg of segmentsOf(plain ?? command, o.shell)) {
    let i = 0;
    while (i < seg.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[i])) i++; // X=1 grep ...
    if (i >= seg.length || !READERS.has(commandWord(seg[i]))) continue;
    const hit = pathWords(commandWord(seg[i]), seg.slice(i + 1)).find((w) => inData(w, o.dataFolder, cwd, platform));
    if (!hit) continue;
    if (plain !== null && i === 0 && smallRead(commandWord(seg[0]), seg.slice(1), { ...o, cwd, platform, line: plain })) continue;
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

module.exports = { LOOKUP_MS, holdersOf, heldText, heldFixText, isHeldError, dataReadDeny, DATA_READ_FIX, SMALL_READ_BYTES, segmentsOf };
