'use strict';
// =============================================================
// evidenceWitness.js: the OS check of who wrote a sealed gate evidence run file (EVIDENCE-LOCK-1 review r1, owner answer
// 13.12: an OS process check of the writer, never env).
//
// Why: since EVIDENCE-LOCK-1 a recording run holds the evidence lock only to open its window and to record, so another
// run's locked write during the window lands in a sealed run file of its own (lib/gateEvidence.js writeLocked). The files
// are plain files of one OS user: a gate command could write a run file AND its sealed line by hand, or drop
// QUEUE_EVIDENCE_LOCK and the run mark from its env and call the library's append. Neither may count. So a sealed name
// carries its writer's pid and OS start time, and while it writes, the writer keeps a WITNESS child process alive whose
// command line names the file and its hash. A window owner (gates.mjs, the run being checked) asks the OS, not a file:
//   judge       (review r2) the writer is confirmed only when ALL hold:
//               - its pid runs with the sealed start time (the OS start time on both sides, selfStartMs);
//               - it is NOT inside a gate run that has a window open on the store: no live window owner (pid and start
//                 time) is among its ancestors. When one is, the verdict names that owner (`owner`), so the window whose
//                 own gate command wrote it is the one that goes red, not an honest window open beside it;
//               - a child of that very process (ppid) is the witness naming this name and hash;
//               - it is not an orphan: its parent runs and started before it (ppid 1, a dead ppid or a reused one
//                 means the OS adopted it, so its run cannot be told; the review r2 orphan paths: an intermediate
//                 that exits, an orphaned witness under pid 1 or a subreaper named as the writer);
//               - its OS command line is a known evidence writer: gates.mjs (a gate run, which records only after its own
//                 window, and the external CI entry) or the ravenseat CLI (ravenseat.mjs: the merge done entry, the
//                 receive entry). A `node -e` or any other script is never one.
//               The fast lane's cap (gates.mjs reruns itself in the normal lane and waits for it): the capped run
//               closes its window with a hand-over marker, and as the DIRECT parent of a gates.mjs writer it then does
//               not count as an owner (`handedOver`).
// Read the process list once per check: Windows one PowerShell WMI query (about a second; the owner accepted about 1 s
// per locked write), Linux /proc, elsewhere `ps`. A list that cannot be read gives NO verdict (`retry`): the window asks
// again, and a run that records while it still cannot read one records no evidence and says to run again (review r2
// F-H1: never a false "tampered").
// Command lines are kept in memory only, and only those of witnesses and known writers.
// Limits, on purpose (all same-user): a process can change its own command line (process.title on Linux, the PEB on
// Windows) or name a parent pid it does not have only through what the OS reports, so a process that renames itself to
// gates.mjs AND has left the run's process tree before it writes is confirmed; a subreaper (Linux prctl) that adopts an
// orphan looks like an ordinary parent; a run killed by its own gate command never checks. These are the class "a write
// from outside the run" that the whole-run lock did not catch either.
// Pure apart from processTable/processTableSync/osStartMs (one OS query) and startWitness (one child process).
// Used by lib/gateEvidence.js. Tested in lib/__tests__/evidenceWitness.test.ts (pure) and
// __tests__/gateEvidenceRunFiles.test.ts (real processes).
// =============================================================

const { execFile, execFileSync, spawn } = require('node:child_process');

/** The first word after `node -e <code>` in a witness's command line. */
const MARK = 'ravenseat-evidence-witness';
/** How far a start time may differ between two OS readings (ps: whole seconds). */
const START_SLACK_MS = 5_000;
/** A witness ends by itself after this, whatever happens to its writer (the longest a writer waits, plus margin). */
const WITNESS_LIFE_MS = 180_000;
/** The longest parent chain walked (a loop in a stale list ends here). */
const WALK_MAX = 64;
/** The known evidence writers by their OS command line: gates.mjs and the ravenseat CLI, in the orchestrator folder. */
const KNOWN_WRITER = /[\\/]orchestrator[\\/](gates|ravenseat)\.mjs(?=["'\s]|$)/;

/** 'gates', 'ravenseat' or null for a command line. Pure. */
function writerKind(cmd) {
  return KNOWN_WRITER.exec(String(cmd ?? ''))?.[1] ?? null;
}
/** The command line as kept: only a witness's or a known writer's, else ''. Pure. */
const keepCmd = (c) => (String(c ?? '').includes(MARK) || writerKind(c) ? String(c) : '');

/**
 * A WMI time text (DMTF, `yyyymmddHHMMSS.ffffff+UUU`: local time and its offset from UTC in minutes) as epoch ms, or NaN.
 * Review r2 F-L2: the raw text with its own offset, so the autumn fall-back hour is never an hour off. Pure.
 */
function dmtfMs(text) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})([+-])(\d{3})$/.exec(String(text ?? '').trim());
  if (!m) return NaN;
  const local = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Math.floor(Number(m[7]) / 1000));
  return local - (m[8] === '-' ? -1 : 1) * Number(m[9]) * 60_000;
}

const WIN_QUERY =
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' +
  'Get-WmiObject Win32_Process -Property ProcessId,ParentProcessId,CreationDate,CommandLine | ForEach-Object { ' +
  '[pscustomobject]@{ p = [int]$_.ProcessId; q = [int]$_.ParentProcessId; s = [string]$_.CreationDate; ' +
  `c = $(if ($_.CommandLine -like '*${MARK}*' -or $_.CommandLine -like '*orchestrator?gates.mjs*' -or $_.CommandLine -like '*orchestrator?ravenseat.mjs*') { $_.CommandLine } else { $null }) } } | ConvertTo-Json -Compress`;
const winSelfQuery = (pid) => `Get-WmiObject Win32_Process -Filter 'ProcessId=${Number(pid)}' -Property CreationDate | ForEach-Object { [string]$_.CreationDate }`;
const PS_ARGS = ['-A', '-o', 'pid=,ppid=,etime=,args='];
const EXEC = { encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 };

/** The Windows query's JSON as rows { pid, ppid, startMs, cmd }. Pure; null when it is not a list. */
function parseWin(text) {
  try {
    const v = JSON.parse(String(text || '[]'));
    return (Array.isArray(v) ? v : [v])
      .filter((r) => r && typeof r === 'object')
      .map((r) => {
        const s = typeof r.s === 'string' ? dmtfMs(r.s) : Number(r.s);
        return { pid: Number(r.p), ppid: Number(r.q), startMs: Number.isFinite(s) && s > 0 ? s : NaN, cmd: typeof r.c === 'string' ? r.c : '' };
      });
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
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), startMs: now - etimeMs(m[3]), cmd: keepCmd(m[4] ?? '') });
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
      out.push({ pid: Number(n), ppid, startMs: processStartMs(Number(n)), cmd: keepCmd(cmd) });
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

/** The machine's process list (asynchronous, so the caller's event loop stays free), or null. Never rejects. */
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

/** One process's start time from the OS (epoch ms), NaN when it cannot be read. Synchronous: one query. */
function osStartMs(pid, { platform = process.platform } = {}) {
  try {
    if (platform === 'linux') return require('./pidIdentity.js').processStartMs(pid);
    if (platform === 'win32') return dmtfMs(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', winSelfQuery(pid)], { ...EXEC, stdio: ['ignore', 'pipe', 'ignore'] }));
    return Date.now() - etimeMs(execFileSync('ps', ['-o', 'etime=', '-p', String(Number(pid))], { ...EXEC, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return NaN;
  }
}

let selfStart = null;
/**
 * This process's start time, epoch ms, as the OS reports it (review r2 L3: the same clock the judge reads, so a slow
 * node start on a loaded machine is still the same process). Read once and kept; the node clock only when the OS has
 * none. Call it before taking the evidence lock (lib/gateEvidence.js primes it), so the lock never waits for the query.
 */
function selfStartMs() {
  if (selfStart == null) {
    const s = osStartMs(process.pid);
    selfStart = Number.isFinite(s) && s > 0 ? s : Math.round(performance.timeOrigin);
  }
  return selfStart;
}

/** Does the row's start time match `start` (epoch ms) within the slack? Both must be known. Pure. */
function startMatches(row, start, slackMs = START_SLACK_MS) {
  const a = Number(row?.startMs);
  const b = Number(start);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= slackMs;
}

const indexed = (table) => new Map(table.filter((r) => Number.isInteger(r.pid)).map((r) => [r.pid, r]));

/**
 * The live owners among `owners` ({ pid, start, handedOver? }): the pid is in the list and, when the owner gave a start
 * time, it matches (a reused pid is somebody else). Pure.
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
 * The OS verdict on one sealed run file (rule in the header). Pure.
 * @param {{ table: object[]|null, name: string, seal: { hash?: string, pid?: number, start?: number }|null|undefined,
 *   owners?: { pid: number, start?: number|null, handedOver?: boolean }[] }} x  owners: the window owners of the store
 *   (live or not; checked here)
 * @returns {{ why: string|null, owner: number|null, retry?: boolean }}  why null = confirmed; owner = the window owner
 *   whose run the writer is inside; retry = no verdict (the list could not be read)
 */
function judge({ table, name, seal, owners = [] }) {
  const no = (why, owner = null) => ({ why, owner });
  if (!Array.isArray(table)) return { why: 'the process list could not be read', owner: null, retry: true };
  if (!seal || typeof seal.hash !== 'string' || !Number.isInteger(seal.pid)) return no('its sealed line names no writer');
  const byPid = indexed(table);
  const writer = byPid.get(seal.pid);
  if (!writer) return no('its writer is not running');
  if (!startMatches(writer, seal.start)) return no('its writer pid belongs to another process now');
  const kind = writerKind(writer.cmd);
  // Review r2 F-H3: a run that handed its window to its own normal-lane rerun is no owner for that rerun (its direct child).
  const live = liveOwners(table, owners).filter((o) => !(o.handedOver && kind === 'gates' && Number(o.pid) === writer.ppid));
  const above = ownerAbove(table, seal.pid, new Set(live.map((o) => Number(o.pid))));
  if (above != null) return no('its writer runs inside a gate run that has a window open', above);
  const tag = `${MARK} ${name} ${seal.hash}`;
  const witness = table.some((p) => p.ppid === seal.pid && String(p.cmd ?? '').includes(tag) && !(Number(p.startMs) < Number(writer.startMs) - START_SLACK_MS));
  if (!witness) return no('no witness process of its writer names it');
  const parent = byPid.get(writer.ppid);
  const adopted = !(writer.ppid > 1) || !parent || (Number.isFinite(parent.startMs) && Number.isFinite(writer.startMs) && parent.startMs > writer.startMs + START_SLACK_MS);
  if (adopted) return no('its writer lost its parent (an orphan the OS adopted), so its run cannot be told');
  if (!kind) return no('its writer is neither a gate run (gates.mjs) nor a known evidence writer (the ravenseat CLI)');
  return no(null);
}

/** judge's reason only: null when the writer is confirmed. Pure. */
function judgeSeal(x) {
  return judge(x).why;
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

module.exports = {
  MARK,
  START_SLACK_MS,
  KNOWN_WRITER,
  writerKind,
  dmtfMs,
  selfStartMs,
  osStartMs,
  parseWin,
  parsePs,
  etimeMs,
  processTable,
  processTableSync,
  startMatches,
  liveOwners,
  ownerAbove,
  judge,
  judgeSeal,
  startWitness,
};
