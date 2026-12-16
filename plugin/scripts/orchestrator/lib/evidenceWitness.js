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
//               - its OS command line is a known evidence writer (review r3 H1): node runs, as its script (the first
//                 argument after node and its options), THIS install's gates.mjs (a gate run, which records only after
//                 its own window, and the external CI entry), ravenseat.mjs or queue.mjs (the ravenseat CLI and its
//                 commands: the merge done entry, the receive entry), compared as resolved real paths (letter case
//                 folded on Windows and macOS). Any node option before the script (-e, --require, ...) means none, and
//                 so does any other script, wherever its name appears on the line. A relative script resolves against
//                 the writer's folder (Linux /proc); where the OS gives no folder (Windows, ps), and for ANOTHER
//                 install's orchestrator/gates.mjs, ravenseat.mjs or queue.mjs (another plugin version, the repo copy:
//                 review r3 follow-up M1), the verdict is "cannot tell" (`unsure`): no evidence for the window, run
//                 again, never red and never green. So a double fork (a gate command's grandchild whose parent
//                 outlived the run) that runs the real gates.mjs cannot write forged evidence through it: gates.mjs
//                 records only its own run's entry. Ravenseat starts its own scripts with absolute paths and adds no
//                 node option (path.join(HERE, ...); gates.mjs's rerun takes process.argv[1], which node made absolute,
//                 and passes on only the options it was started with itself).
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
// gates.mjs AND has left the run's process tree before it writes is confirmed; NODE_OPTIONS (--require in the
// environment) does not show on the command line, so a gates.mjs started with it and outside the run's tree is
// confirmed; a subreaper (Linux prctl) that adopts an orphan looks like an ordinary parent; a run killed by its own gate
// command never checks; the parent pid is what the OS reports, and Windows lets a same-user process pick its parent at
// creation (PROC_THREAD_ATTRIBUTE_PARENT_PROCESS), and a direct child can change its own title, so ppid and command
// line are trusted as reported (EVIDENCE-LOCK-1 review L2); node is told by the program's file name (node, node.exe),
// not by comparing its executable path with process.execPath, so any program named node passes that part. These are the class "a write from outside the run" that the whole-run lock did not catch either.
// Pure apart from processTable/processTableSync/osStartMs (one OS query) and startWitness (one child process).
// Used by lib/gateEvidence.js. Tested in lib/__tests__/evidenceWitness.test.ts (pure) and
// __tests__/gateEvidenceRunFiles.test.ts (real processes).
// =============================================================

const { execFile, execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/** The first word after `node -e <code>` in a witness's command line. */
const MARK = 'ravenseat-evidence-witness';
/** How far a start time may differ between two OS readings (ps: whole seconds). */
const START_SLACK_MS = 5_000;
/** A witness ends by itself after this, whatever happens to its writer (the longest a writer waits, plus margin). */
const WITNESS_LIFE_MS = 180_000;
/** The longest parent chain walked (a loop in a stale list ends here). */
const WALK_MAX = 64;
/** A command line that may be a known writer's (a cheap filter for what is kept; the writer check reads its script). */
const KNOWN_WRITER = /(gates|ravenseat|queue)\.mjs/i;
/** The known writers' file names: gates.mjs, the ravenseat CLI and queue.mjs (the CLI's commands; merge starts it). */
const WRITER_NAMES = ['gates.mjs', 'ravenseat.mjs', 'queue.mjs'];

/** The command line as kept: only a witness's or a possible known writer's, else ''. Pure. */
const keepCmd = (c) => (String(c ?? '').includes(MARK) || KNOWN_WRITER.test(String(c ?? '')) ? String(c) : '');

/**
 * A Windows command line split into its arguments, by the CommandLineToArgvW rules: the program up to its closing quote
 * or a space; then 2n backslashes before a quote are n and the quote toggles, 2n+1 are n and a literal quote. Pure.
 */
function splitWinCmd(text) {
  const s = String(text ?? '');
  const out = [];
  const space = (c) => c === ' ' || c === '\t';
  let i = 0;
  while (i < s.length && space(s[i])) i++;
  if (i >= s.length) return out;
  let a = '';
  if (s[i] === '"') {
    for (i++; i < s.length && s[i] !== '"'; i++) a += s[i];
    i++;
  } else for (; i < s.length && !space(s[i]); i++) a += s[i];
  out.push(a);
  for (;;) {
    while (i < s.length && space(s[i])) i++;
    if (i >= s.length) return out;
    let cur = '';
    let quoted = false;
    while (i < s.length && (quoted || !space(s[i]))) {
      if (s[i] === '\\') {
        let n = 0;
        for (; s[i] === '\\'; i++) n++;
        if (s[i] === '"') {
          cur += '\\'.repeat(n >> 1);
          if (n % 2) cur += s[i++];
        } else cur += '\\'.repeat(n);
      } else if (s[i] === '"') {
        if (quoted && s[i + 1] === '"') {
          cur += '"';
          i += 2;
        } else {
          quoted = !quoted;
          i++;
        }
      } else cur += s[i++];
    }
    out.push(cur);
  }
}

/** A row's arguments: the exact list when the listing had one (Linux /proc), else split from its command line. Pure. */
function argsOf(row, platform = process.platform) {
  if (Array.isArray(row?.args)) return row.args;
  const c = String(row?.cmd ?? '');
  return platform === 'win32' ? splitWinCmd(c) : c.split(/\s+/).filter(Boolean);
}

/**
 * The script node runs, from its arguments (review r3 H1): the first argument after node and its options. A node option
 * that runs other code before it, or any short option, means none. { script } or { script: null, why }. Pure.
 */
function scriptArg(args) {
  const a = Array.isArray(args) ? args.map(String) : [];
  const prog = (a[0] ?? '').split(/[\\/]/).pop();
  if (!/^node(js)?(\.exe)?$/i.test(prog)) return { script: null, why: 'not started by node' };
  for (let i = 1; i < a.length; i++) {
    const x = a[i];
    if (x === '--') return a[i + 1] ? { script: a[i + 1], at: i + 1 } : { script: null, why: 'no script' };
    if (x === '-') return { script: null, why: 'its script comes from stdin' };
    if (!x.startsWith('-')) return { script: x, at: i };
    // Review r3 follow-up L1: any node option before the script, not a list (Ravenseat starts its scripts with none).
    return { script: null, why: `node option ${x.split('=')[0]} before the script` };
  }
  return { script: null, why: 'no script' };
}

/** A path as compared: absolute, real when it exists here, letter case folded on Windows and macOS; null without a folder. */
function comparable(p, { platform = process.platform, cwd = null } = {}) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  let full;
  if (P.isAbsolute(p)) full = P.resolve(p);
  else if (cwd) full = P.resolve(cwd, p);
  else return null;
  try {
    if (platform === process.platform) full = fs.realpathSync.native(full);
  } catch {
    // error-ignored: a path that is not here compares as written
  }
  return platform === 'win32' || platform === 'darwin' ? full.toLowerCase() : full;
}

let installWriters = null;
/** THIS install's known evidence writers: gates.mjs, ravenseat.mjs and queue.mjs beside lib/. */
function ownWriters() {
  if (!installWriters) installWriters = WRITER_NAMES.map((n) => path.join(__dirname, '..', n));
  return installWriters;
}

/** Is a comparable path a known writer's file name in an orchestrator folder (of any install)? Pure. */
function writerNamed(full, platform) {
  if (!full) return false;
  const P = platform === 'win32' ? path.win32 : path.posix;
  return WRITER_NAMES.includes(P.basename(full).toLowerCase()) && P.basename(P.dirname(full)).toLowerCase() === 'orchestrator';
}

/**
 * Which known writer a process row is (review r3 H1, L2): its script (scriptArg) compared with `writers` (default: this
 * install's) as resolved paths. { kind: 'gates'|'ravenseat' } or { kind: null, why, unsure? }. unsure (no verdict either
 * way: no evidence for the window, never red, never green) when its script is relative and the listing gave no folder
 * to resolve it (Windows, macOS), or (review r3 follow-up M1) when it is ANOTHER install's orchestrator/gates.mjs,
 * ravenseat.mjs or queue.mjs, run as the script with no option before it (another plugin version, the repo copy).
 * Pure apart from realpath.
 */
function writerOf(row, { writers = ownWriters(), platform = process.platform } = {}) {
  const args = argsOf(row, platform);
  const s = scriptArg(args);
  if (!s.script) return { kind: null, why: s.why };
  const cwd = row?.cwd ?? null;
  if (comparable(s.script, { platform, cwd }) == null) return { kind: null, why: `its script ${s.script} is a relative path and the OS gives no folder for it`, unsure: true };
  // `ps` splits on spaces only, so there a script path with spaces is tried with the words that follow it too.
  const exact = Array.isArray(row?.args) || platform === 'win32';
  const tries = (exact ? [s.script] : args.slice(s.at).map((_, k) => args.slice(s.at, s.at + k + 1).join(' '))).map((t) => comparable(t, { platform, cwd }));
  const own = writers.map((w) => comparable(String(w), { platform }));
  const hit = writers.find((w, k) => tries.includes(own[k]));
  if (!hit && tries.some((t) => writerNamed(t, platform))) return { kind: null, why: `its script ${s.script} is another install's Ravenseat script, which this install cannot tell`, unsure: true };
  if (!hit) return { kind: null, why: `its script ${s.script} is not this install's gates.mjs, ravenseat.mjs or queue.mjs` };
  return { kind: /gates\.mjs$/i.test(hit) ? 'gates' : 'ravenseat' };
}

/** 'gates', 'ravenseat' or null for a command line (writerOf on a row with only that line). Pure apart from realpath. */
function writerKind(cmd, o = {}) {
  return writerOf({ cmd: String(cmd ?? '') }, o).kind;
}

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
  `c = $(if ($_.CommandLine -like '*${MARK}*' -or $_.CommandLine -like '*gates.mjs*' -or $_.CommandLine -like '*ravenseat.mjs*' -or $_.CommandLine -like '*queue.mjs*') { $_.CommandLine } else { $null }) } } | ConvertTo-Json -Compress`;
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
 * lib/pidIdentity.js processStartMs, the command line with its NULs as spaces. A possible known writer also keeps its
 * exact arguments and its folder (/proc/<pid>/cwd), so its script resolves as node resolved it (review r3 L2).
 */
function procTable() {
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
      let raw = '';
      try {
        raw = fs.readFileSync(`/proc/${n}/cmdline`, 'utf8').replace(/\0+$/, '');
      } catch {
        // error-ignored: a process without a readable command line has none
      }
      const cmd = keepCmd(raw.replace(/\0/g, ' '));
      const row = { pid: Number(n), ppid, startMs: processStartMs(Number(n)), cmd };
      if (cmd && KNOWN_WRITER.test(cmd)) {
        row.args = raw.split('\0');
        try {
          row.cwd = fs.readlinkSync(`/proc/${n}/cwd`);
        } catch {
          // error-ignored: no folder: a relative script cannot be told (writerOf)
        }
      }
      out.push(row);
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
 *   owners?: { pid: number, start?: number|null, handedOver?: boolean }[], writers?: string[], platform?: string }} x
 *   owners: the window owners of the store (live or not; checked here); writers: the known writers' script paths (default
 *   this install's gates.mjs and ravenseat.mjs; tests give their own); platform: whose command line rules apply
 * @returns {{ why: string|null, owner: number|null, retry?: boolean, unsure?: boolean, gone?: boolean }}  why null =
 *   confirmed; owner = the window owner whose run the writer is inside; retry = no verdict (the list could not be read);
 *   unsure = no verdict (the writer's script cannot be told); gone = the writer or its witness has ended (review r3 M1:
 *   the window decides whether that came after the writer stopped waiting for it)
 */
function judge({ table, name, seal, owners = [], writers = undefined, platform = process.platform }) {
  const no = (why, owner = null, more = {}) => ({ why, owner, ...more });
  if (!Array.isArray(table)) return { why: 'the process list could not be read', owner: null, retry: true };
  if (!seal || typeof seal.hash !== 'string' || !Number.isInteger(seal.pid)) return no('its sealed line names no writer');
  const byPid = indexed(table);
  const writer = byPid.get(seal.pid);
  if (!writer) return no('its writer is not running', null, { gone: true });
  if (!startMatches(writer, seal.start)) return no('its writer pid belongs to another process now', null, { gone: true });
  const w = writerOf(writer, { ...(writers ? { writers } : {}), platform });
  const kind = w.kind;
  // Review r2 F-H3: a run that handed its window to its own normal-lane rerun is no owner for that rerun (its direct child).
  const live = liveOwners(table, owners).filter((o) => !(o.handedOver && kind === 'gates' && Number(o.pid) === writer.ppid));
  const above = ownerAbove(table, seal.pid, new Set(live.map((o) => Number(o.pid))));
  if (above != null) return no('its writer runs inside a gate run that has a window open', above);
  const tag = `${MARK} ${name} ${seal.hash}`;
  const witness = table.some((p) => p.ppid === seal.pid && String(p.cmd ?? '').includes(tag) && !(Number(p.startMs) < Number(writer.startMs) - START_SLACK_MS));
  if (!witness) return no('no witness process of its writer names it', null, { gone: true });
  const parent = byPid.get(writer.ppid);
  const adopted = !(writer.ppid > 1) || !parent || (Number.isFinite(parent.startMs) && Number.isFinite(writer.startMs) && parent.startMs > writer.startMs + START_SLACK_MS);
  if (adopted) return no('its writer lost its parent (an orphan the OS adopted), so its run cannot be told');
  if (!kind) return no(`its writer is neither a gate run (gates.mjs) nor a known evidence writer (the ravenseat CLI): ${w.why}`, null, w.unsure ? { unsure: true } : {});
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
  writerOf,
  scriptArg,
  splitWinCmd,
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
