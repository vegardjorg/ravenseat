#!/usr/bin/env node
// =============================================================
// hook-dialog-alert.mjs: an alert when a dialog has waited past notify.afterMin (default 5 min), AUTO-3.
//
// Why: on 09.12.2026 one approval dialog froze the queue for 4 h 20 min overnight and nobody knew. Claude Code fires the
// Notification hook once when a dialog opens and gives it a short timeout, so this hook only saves the wait and makes
// sure one detached waiter runs; the waiter (this file with --wait) sends one alert per wait and writes one
// `dialog-wait` time log row when the wait ends (lib/dialogAlert.js).
//
// Three modes:
//   (none)          Notification hook (matcher permission_prompt): saves the wait under
//                   <dataFolder>/dialog-waits/ and starts the waiter when none runs. The watched transcript is the
//                   waiting subagent's (found as hook-approval-wait.mjs does, lib/approvalWait.js), else the main one.
//   SessionEnd      (no argument, picked by the event name): writes an end marker for the waits of the ending
//                   session, so they close now.
//   --wait          the waiter: one per data folder (a lock file with its pid), polls every 15 s, exits when no
//                   wait is open; it removes the lock, then looks once more and takes the lock back when a wait came
//                   in meanwhile (lib/dialogAlert.js serve, RV-AUTO3).
// The alert goes to notify.command (exec form, no shell; the text is the last argument) when set, and to the local
// desktop notification. The text is fixed words and minutes: nothing from the queue ever leaves the machine.
// notify.enabled false turns all of it off. The hook never gets in the way: everything is in try/catch, it exits 0.
//
// Smoke test: echo '{"hook_event_name":"Notification","notification_type":"permission_prompt","transcript_path":"<file>"}' | node hook-dialog-alert.mjs
// =============================================================

import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (!require('./lib/projectRoot.js').queueActive()) process.exit(0);

const DA = require('./lib/dialogAlert.js');
const QC = require('./lib/queueConfig.js');
const MODE = process.argv.includes('--wait') ? 'wait' : 'hook';
const LOCK = '.waiter.lock';

/** The folder of the open waits. */
const waitsDir = () => path.join(QC.dataFolder(), 'dialog-waits');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const done = () => resolve(data);
    const t = setTimeout(done, 3000);
    t.unref();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (data += d));
    process.stdin.on('end', () => {
      clearTimeout(t);
      done();
    });
    process.stdin.on('error', done);
  });
}

const readInput = async () => require('./lib/clients/index.js').clientFor().hooks.read(JSON.parse((await readStdin()) || '{}'));

/** True when a process with this pid runs (EPERM: it runs, as another user). */
function alive(pid) {
  return require('./lib/pidIdentity.js').pidAlive(pid); // the one bare pid check (GL-2)
}

const lockPid = (dir) => {
  try {
    return Number.parseInt(fs.readFileSync(path.join(dir, LOCK), 'utf8'), 10);
  } catch {
    return null;
  }
};

/** The adapter that reads the transcript's rows. */
const client = () => require('./lib/clients/index.js').clientFor();

/** At most this much of a transcript is read at once: a result row can carry an image. */
const READ_BYTES = 16 * 1024 * 1024;
/** How much of a transcript's end holds the open calls: a call can carry a whole file. */
const TAIL_BYTES = 1024 * 1024;

/** The transcript's text from byte `from` on (the first READ_BYTES of it), or null when it cannot be read. */
function readFrom(file, from) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.max(0, Math.min(fs.fstatSync(fd).size - from, READ_BYTES)));
    return buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, from));
  } catch {
    return null; // error-ignored: not known, so the wait stays open
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** The calls the dialog can be about, and the transcript's size, so the waiter reads only what comes after. */
function openNow(file) {
  try {
    const from = fs.statSync(file).size;
    return { ...DA.openCalls(readFrom(file, Math.max(0, from - TAIL_BYTES)), { client: client() }), from };
  } catch {
    return {}; // error-ignored: no call known, the wait stays open until its alert
  }
}

/** The file store of the waits (lib/dialogAlert.js io). Only the hook creates a file; only the waiter changes one. */
function store(dir) {
  const file = (key) => path.join(dir, `${key}.json`);
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    list: () => {
      let names = [];
      try {
        names = fs.readdirSync(dir).filter((n) => /^[0-9a-f]{16}\.json$/.test(n));
      } catch {
        return [];
      }
      const out = [];
      for (const n of names) {
        try {
          out.push({ key: n.slice(0, 16), wait: JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) });
        } catch {
          out.push({ key: n.slice(0, 16), wait: {} }); // unreadable: ended as broken, removed without a row
        }
      }
      return out;
    },
    create: (key, wait) => {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file(key), JSON.stringify(wait), { flag: 'wx' });
        return true;
      } catch {
        return false;
      }
    },
    markAlerted: (key, at) => {
      try {
        const w = JSON.parse(fs.readFileSync(file(key), 'utf8'));
        fs.writeFileSync(file(key), JSON.stringify({ ...w, alertedAt: at }));
      } catch {
        /* gone meanwhile */
      }
    },
    remove: (key) => {
      for (const f of [file(key), path.join(dir, `${key}.end`)]) fs.rmSync(f, { force: true });
    },
    mtimeOf: (f) => {
      try {
        return fs.statSync(f).mtimeMs;
      } catch {
        return null;
      }
    },
    readFrom,
    client: client(),
    endOf: (key) => {
      try {
        const t = Number(fs.readFileSync(path.join(dir, `${key}.end`), 'utf8'));
        return Number.isFinite(t) ? t : null;
      } catch {
        return null;
      }
    },
    appendRow: (row) => require('./lib/timeLogRows.js').appendRows(QC.timeLog(), row),
  };
}

/** The local desktop notification, best effort. The text goes in through the environment, never into a script. */
function desktopNotify(text) {
  const env = { ...process.env, RAVENSEAT_ALERT: text };
  const o = { env, stdio: 'ignore', windowsHide: true, timeout: 20_000 };
  if (process.platform === 'win32') {
    const ps = [
      '$m=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]',
      '$x=$m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
      "$t=$x.GetElementsByTagName('text')",
      "[void]$t.Item(0).AppendChild($x.CreateTextNode('Ravenseat'))",
      '[void]$t.Item(1).AppendChild($x.CreateTextNode($env:RAVENSEAT_ALERT))',
      "$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))",
    ].join(';');
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], o);
  } else if (process.platform === 'darwin') {
    spawnSync('osascript', ['-e', 'display notification (system attribute "RAVENSEAT_ALERT") with title "Ravenseat"'], o);
  } else {
    spawnSync('notify-send', ['Ravenseat', text], o);
  }
}

/** The alert: notify.command first (the owner's channel to the phone), then the desktop. */
function sendAlert(text, command) {
  if (command) spawnSync(command[0], [...command.slice(1), text], { stdio: 'ignore', windowsHide: true, timeout: 20_000 });
  desktopNotify(text);
}

/** The transcript that moves when this dialog is answered (lib/dialogAlert.js watchedFile, with the real files). */
function watchedFile(input) {
  const AW = require('./lib/approvalWait.js');
  return DA.watchedFile(input, {
    subagentDir: AW.subagentDir,
    mainSessionPending: (t) => AW.mainSessionPending(t),
    recentMainGuardAsk: () => AW.recentMainGuardAsk(QC.timeLog()),
    waitingAgents: (d) => AW.waitingAgents(d),
    promptWaits: AW.promptWaits,
    agentFile: (dir, id) => path.join(dir, require('./lib/clients/index.js').clientFor().transcripts.agentFileName(id)),
    exists: (f) => fs.existsSync(f),
  });
}

async function hook() {
  const input = await readInput();
  // A session that ends closes its waits, also with the alert turned off meanwhile.
  if (input.event === 'SessionEnd') return sessionEnd(input);
  // HOOK-MERGE-1 (GUARD-INVENTORY 4.3): the approval wait (hook-approval-wait.mjs: which track waits, or the main
  // session's permission-prompt row) is recorded here, in this process, first and whatever notify says, as the separate
  // hook did. An error in it never stops the alert.
  try {
    (await import('./hook-approval-wait.mjs')).recordApprovalWait(input);
  } catch {
    // error-ignored: never in the way, as hook-approval-wait.mjs was
  }
  const s = DA.settings(QC.config());
  if (!s.enabled) return;
  if (!DA.KINDS.includes(input.notification) || !input.transcript) return;
  // U3 (audit 12.12 section 4.3): only a session that runs the queue gets the alert (and the waiter): the orchestrator
  // session (the cursor is bound to it) or any session while a task runs. A plain coding session in a queue project
  // gets no desktop toast and no background process.
  if (!runsQueue(input)) return;
  const dir = waitsDir();
  const where = watchedFile(input);
  DA.startWait(store(dir), input, { ...where, ...openNow(where.watch) });
  if (alive(lockPid(dir))) return;
  // WINHIDE-3: a hook installs no hide default, so the waiter gets the preload through hiddenStart (no windows below it).
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--wait'], require('./lib/hideWindows.cjs').hiddenStart({
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    cwd: process.cwd(),
  }));
  // FIX-DETACHED-ERROR-1: a failed start (ENOENT) must not throw in the hook; the alert then just has no waiter.
  child.on('error', () => {});
  child.unref();
}

/** Does this session run the queue? The orchestrator cursor bound to it, or a running task in queue.json. False on error. */
function runsQueue(input) {
  const folder = QC.dataFolder();
  const read = (name) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    } catch {
      return null;
    }
  };
  const cursor = read('orchestrator.json');
  if (cursor && input.session && cursor.session_id === input.session) return true;
  const queue = read('queue.json');
  return Array.isArray(queue?.tasks) && queue.tasks.some((t) => t && t.status === 'running');
}

function sessionEnd(input) {
  const main = input.transcript;
  if (!main) return;
  const dir = waitsDir();
  const sub = require('./lib/approvalWait.js').subagentDir(main);
  const now = Date.now();
  for (const { key, wait } of store(dir).list()) {
    const w = String(wait.watch ?? '');
    if (w === main || (sub && w.startsWith(sub))) fs.writeFileSync(path.join(dir, `${key}.end`), String(now));
  }
}

async function waiter() {
  const dir = waitsDir();
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, LOCK);
  /** Takes the lock: false when another live waiter holds it. A dead holder's lock is taken over. */
  const acquire = () => {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return true;
    } catch {
      if (alive(lockPid(dir))) return false; // another waiter runs
      try {
        // Rename, not remove: only one waiter's rename of the dead lock succeeds, so a second waiter can no longer
        // delete the lock the first one has just taken (audit 11.12). Retry on transient Windows EPERM/EBUSY.
        const SF = require('./lib/stateFile.js');
        const gone = `${lock}.dead-${process.pid}`;
        SF.renameWithRetry(lock, gone);
        const held = Number(String(fs.readFileSync(gone, 'utf8')).trim());
        if (alive(held)) {
          // Another waiter took it over between the check and the rename: give it back.
          SF.renameWithRetry(gone, lock);
          return false;
        }
        fs.rmSync(gone, { force: true, maxRetries: 5, retryDelay: 50 });
        fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
        return true;
      } catch {
        return false; // another waiter took it in between
      }
    }
  };
  const release = () => {
    if (lockPid(dir) === process.pid) fs.rmSync(lock, { force: true, maxRetries: 5, retryDelay: 50 });
  };
  if (!acquire()) return;
  try {
    const s = DA.settings(QC.config());
    // U3 (audit 12.12 section 4.3): the waiter lives at most 2 h (or notify.afterMin plus 30 min when that is longer;
    // DIALOG_WAITER_MAX_MS overrides), not up to 24 h per pass, so a session closed without SessionEnd leaves no long
    // background process. A wait still open then stays on file; the next dialog's hook starts a waiter that takes the
    // dead lock over and closes it (capped at 24 h from its start, as before).
    const max = Number(process.env.DIALOG_WAITER_MAX_MS);
    const life = Number.isFinite(max) && max > 0 ? max : Math.max(2 * 60 * 60 * 1000, s.afterMs + 30 * 60 * 1000);
    setTimeout(() => process.exit(0), life).unref();
    // RV-AUTO3: serve lets go of the lock, then looks once more, so a wait saved in between is never stranded.
    const io = { ...store(dir), send: (text) => sendAlert(text, s.command), release, acquire };
    await DA.serve(io, { afterMs: s.afterMs });
  } finally {
    release();
  }
}

if (MODE !== 'wait') {
  const guard = setTimeout(() => process.exit(0), 8000);
  guard.unref();
}

(MODE === 'wait' ? waiter() : hook())
  .catch(() => {
    /* never in the way */
  })
  .finally(() => process.exit(0));
