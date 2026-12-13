'use strict';
// =============================================================
// evidenceWitness.js: the OS check of who wrote a sealed gate evidence run file (EVIDENCE-LOCK-1 review r1, owner answer
// 13.12: an OS process check of the writer, never env).
//
// Why: since EVIDENCE-LOCK-1 a recording run holds the evidence lock only to open its window and to record, so another
// run's locked write during the window lands in a sealed run file of its own (lib/gateEvidence.js writeLocked). The files
// are plain files of one OS user: a gate command could write a run file AND its sealed line by hand, or drop
// QUEUE_EVIDENCE_LOCK and the run mark from its env and call the library's append. Neither may count. So a sealed name
// carries its writer's pid and start time, and while it writes, the writer keeps a WITNESS child process alive whose
// command line names the file and its hash. A window owner (gates.mjs, the run being checked) asks the OS, not a file:
//   judgeSeal   ok only when the writer's pid runs with the sealed start time, a child of that very process (ppid) is the
//               witness naming this name and hash, and the writer is NOT inside a gate run that has a window open on the
//               store (no live window owner, confirmed by pid and start time, is among its ancestors). A gate command is
//               a descendant of its run, so its write is refused whether it used the library or wrote the files itself;
//               a pid it names that is not its own has no witness of its own.
// Read the process list once per check: Windows one PowerShell CIM query (about a second; the owner accepted about 1 s
// per locked write), Linux /proc, elsewhere `ps`. A list that cannot be read confirms nobody (the safe direction: the
// run goes red).
// Limits, on purpose: a process that left the run's process tree (detached, its parent gone) before it writes is not
// tied to the run any more, and a run killed by its own gate command never checks; both are the class "a write after the
// run has ended" that the whole-run lock did not catch either.
// Pure apart from processTable/processTableSync (one OS query) and startWitness (one child process).
// Used by lib/gateEvidence.js. Tested in lib/__tests__/evidenceWitness.test.ts (pure) and
// __tests__/gateEvidenceRunFiles.test.ts (real processes).
// =============================================================

const { execFile, execFileSync, spawn } = require('node:child_process');

/** The first word after `node -e <code>` in a witness's command line. */
const MARK = 'ravenseat-evidence-witness';
/** How far a start time may differ between the process's own reading and the OS list (ps: whole seconds). */
const START_SLACK_MS = 5_000;
/** A witness ends by itself after this, whatever happens to its writer. */
const WITNESS_LIFE_MS = 60_000;
/** The longest parent chain walked (a loop in a stale list ends here). */
const WALK_MAX = 64;

/** This process's start time, epoch ms (what the OS list gives within START_SLACK_MS). */
function selfStartMs() {
  return Math.round(performance.timeOrigin);
}

const WIN_QUERY =
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine | ForEach-Object { ' +
  '[pscustomobject]@{ p = [int]$_.ProcessId; q = [int]$_.ParentProcessId; ' +
  's = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }); ' +
  `c = $(if ($_.CommandLine -like '*${MARK}*') { $_.CommandLine } else { $null }) } } | ConvertTo-Json -Compress`;
const PS_ARGS = ['-A', '-o', 'pid=,ppid=,etime=,args='];
const EXEC = { encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 };

/** The Windows query's JSON as rows { pid, ppid, startMs, cmd }. Pure; null when it is not a list. */
function parseWin(text) {
  try {
    const v = JSON.parse(String(text || '[]'));
    return (Array.isArray(v) ? v : [v]).filter((r) => r && typeof r === 'object').map((r) => ({ pid: Number(r.p), ppid: Number(r.q), startMs: Number(r.s) > 0 ? Number(r.s) : NaN, cmd: typeof r.c === 'string' ? r.c : '' }));
  } catch {
    return null;
  }
}

/** `ps` etime ([[dd-]hh:]mm:ss) in ms, or NaN. Pure. */
function etimeMs(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(String(text ?? '').trim());
  if (!m) return NaN;
  return (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000;
}

/** `ps -A -o pid=,ppid=,etime=,args=` output as rows. Pure (`now` given). */
function parsePs(text, now = Date.now()) {
  const out = [];
  for (const l of String(text ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s?(.*)$/.exec(l);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), startMs: now - etimeMs(m[3]), cmd: m[4] ?? '' });
  }
  return out;
}

/**
 * Linux: the list from /proc (no child process, and a container without `ps` still has it); null when /proc is not there.
 * The parent from /proc/<pid>/stat (field 4, after the command name in parentheses), the start time from
 * lib/pidIdentity.js processStartMs, the command line with its NULs as spaces.
 */
function procTable() {
  const fs = require('node:fs');
  const { processStartMs } = require('./pidIdentity.js');
  let names;
  try {
    names = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n));
  } catch {
    return null;
  }
  const out = [];
  for (const n of names) {
    try {
      const stat = fs.readFileSync(`/proc/${n}/stat`, 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      let cmd = '';
      try {
        cmd = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8').replace(/\0+$/, '').replace(/\0/g, ' ');
      } catch {
        // error-ignored: a process without a readable command line has none
      }
      out.push({ pid: Number(n), ppid, startMs: processStartMs(Number(n)), cmd });
    } catch {
      // error-ignored: the process ended while the list was read
    }
  }
  return out;
}

/** The machine's process list now (synchronous), or null when it cannot be read. */
function processTableSync({ platform = process.platform } = {}) {
  try {
    if (platform === 'win32') return parseWin(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_QUERY], { ...EXEC, stdio: ['ignore', 'pipe', 'ignore'] }));
    if (platform === 'linux') {
      const t = procTable();
      if (t) return t;
    }
    return parsePs(execFileSync('ps', PS_ARGS, { ...EXEC, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return null;
  }
}

/** The machine's process list (asynchronous, so a gate run's event loop stays free), or null. Never rejects. */
function processTable({ platform = process.platform } = {}) {
  if (platform === 'linux') {
    const t = procTable();
    if (t) return Promise.resolve(t);
  }
  return new Promise((resolve) => {
    const [cmd, args, parse] = platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_QUERY], parseWin] : ['ps', PS_ARGS, (t) => parsePs(t)];
    try {
      execFile(cmd, args, EXEC, (err, out) => resolve(err ? null : parse(out)));
    } catch {
      resolve(null);
    }
  });
}

/** Does the row's start time match `start` (epoch ms) within the slack? Both must be known. Pure. */
function startMatches(row, start, slackMs = START_SLACK_MS) {
  const a = Number(row?.startMs);
  const b = Number(start);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= slackMs;
}

const indexed = (table) => new Map(table.filter((r) => Number.isInteger(r.pid)).map((r) => [r.pid, r]));

/**
 * The live owners among `owners` ({ pid, start }): the pid is in the list and, when the owner gave a start time, it
 * matches (a reused pid is somebody else). Pure.
 */
function liveOwners(table, owners) {
  if (!Array.isArray(table)) return [];
  const byPid = indexed(table);
  return (owners ?? []).filter((o) => {
    const r = byPid.get(Number(o?.pid));
    return !!r && (o.start == null || startMatches(r, o.start));
  });
}

/**
 * The first of `ownerPids` among the ancestors of `pid` (not `pid` itself), or null. A parent that started after its
 * child is not its parent (the real one died and the pid went to a newer process): the walk ends there. Pure.
 */
function ownerAbove(table, pid, ownerPids) {
  const byPid = indexed(table);
  let child = byPid.get(Number(pid));
  const seen = new Set();
  for (let i = 0; child && i < WALK_MAX; i++) {
    const up = child.ppid;
    if (!Number.isInteger(up) || up <= 0 || seen.has(up)) return null;
    seen.add(up);
    const parent = byPid.get(up);
    if (!parent) return null;
    if (Number.isFinite(parent.startMs) && Number.isFinite(child.startMs) && parent.startMs > child.startMs + START_SLACK_MS) return null;
    if (ownerPids.has(up)) return up;
    child = parent;
  }
  return null;
}

/**
 * The OS verdict on one sealed run file: null when its writer is confirmed, else the reason. Pure.
 * @param {{ table: object[]|null, name: string, seal: { hash?: string, pid?: number, start?: number }|null|undefined,
 *   owners?: { pid: number, start?: number|null }[] }} x  owners: the window owners of the store (live or not; checked here)
 */
function judgeSeal({ table, name, seal, owners = [] }) {
  if (!Array.isArray(table)) return 'the process list could not be read';
  if (!seal || typeof seal.hash !== 'string' || !Number.isInteger(seal.pid)) return 'its sealed line names no writer';
  const byPid = indexed(table);
  const writer = byPid.get(seal.pid);
  if (!writer) return 'its writer is not running';
  if (!startMatches(writer, seal.start)) return 'its writer pid belongs to another process now';
  const tag = `${MARK} ${name} ${seal.hash}`;
  const witness = table.some((p) => p.ppid === seal.pid && String(p.cmd ?? '').includes(tag) && !(Number(p.startMs) < Number(writer.startMs) - START_SLACK_MS));
  if (!witness) return 'no witness process of its writer names it';
  const ownerPids = new Set(liveOwners(table, owners).map((o) => Number(o.pid)));
  if (ownerAbove(table, seal.pid, ownerPids) != null) return 'its writer runs inside a gate run that has a window open';
  return null;
}

/**
 * Starts the witness for one sealed write: a child of this process whose command line names the file and its hash. It
 * ends by itself after `lifeMs`; stop() ends it sooner. Null when it could not start (the write is then not confirmed).
 */
function startWitness(name, hash, { lifeMs = WITNESS_LIFE_MS } = {}) {
  try {
    const env = { SystemRoot: process.env.SystemRoot ?? '', PATH: process.env.PATH ?? '' };
    const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${Math.max(1000, Math.round(lifeMs))})`, MARK, String(name), String(hash)], { stdio: 'ignore', windowsHide: true, env });
    child.on('error', () => {}); // error-ignored: no witness means the write is not confirmed (the safe direction)
    child.unref();
    return {
      pid: child.pid,
      stop() {
        try {
          child.kill();
        } catch {
          // error-ignored: it has ended already
        }
      },
    };
  } catch {
    return null;
  }
}

module.exports = { MARK, START_SLACK_MS, selfStartMs, parseWin, parsePs, etimeMs, processTable, processTableSync, startMatches, liveOwners, ownerAbove, judgeSeal, startWitness };
