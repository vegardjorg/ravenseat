// =============================================================
// gateQueue.js: one shared queue for the heavy gate runs on this machine, across worktrees and projects.
//
// Why: the limit on tracks only counts tracks when they start. It does not stop several full test runs from landing at the
// same moment, and a second project on the machine is not counted at all. Those runs go red from timeouts and lack of
// memory, not from the code. So a heavy `gates.mjs --quick` or `--full` waits for a free slot.
//
// The rules (simple on purpose):
//   - A run is heavy when the LAST known duration of the same kind (quick or full) in the project's time log was at least
//     heavyAfterSec (default 120). No history counts as light, so a small project never notices the queue.
//   - One slot is one folder, <root>/slot-<n>. `mkdir` is atomic: only one process can create it. holder.json inside says
//     who holds it (pid, start time, project, kind, track).
//   - A slot is stale when its process is gone, or (roadmap 0s V11) when its holder stopped its heartbeat: the holder
//     touches holder.json every 30 s (startBeat) and declares in it after how long without a touch it is stale
//     (gateQueue.staleMin, default 5 min), with a safety ceiling of 6 hours. A holder without those fields (an older
//     Ravenseat sharing the folder, or staleMin 0) keeps the old rule: stale when older than 3 hours. A stale slot is
//     renamed away (only one process can rename the same folder), the renamed holder is compared with what was judged
//     stale, and only then removed.
//   - A waiter polls every 3 seconds and prints one line saying who it waits for and its place in line.
//   - The order among waiters (the gate queue only, not the evidence lock): each waiter puts a ticket in <root>/waiting
//     (pid, class, arrival) and touches it on every poll. A waiter only tries a free slot when its place in line is
//     within the free slots. The line is sorted by class first (base: a run in the main checkout, such as the gate
//     after a merge, the full gate before a push or `machine --measure`; receive: the orchestrator's run on a track's
//     worktree; track: a track's own run), then by arrival (first come, first served), then by pid. A waiter that has
//     waited agingMin minutes counts as base, so a track run is never starved. A ticket whose process is gone or whose
//     heartbeat is older than 2 minutes is ignored (a dead one is also removed), so a crashed waiter never blocks the
//     line. The class only decides who goes first; a run that claims a higher one gains a place, nothing else.
//   - The root is under os.tmpdir(), with one name per OS user, so every project of that user shares it. A process
//     started with another TEMP or TMPDIR gets another queue; that fails towards no waiting, never towards a stuck run.
//   - GQ-1 (incident 07.12: one nested run held the only slot for 2 h): every wait has an end. The caller passes a deadline
//     (gateQueue.maxWaitMin, default 30; with maxWaitMin 0 the run's time budget from the wait's start); at it the wait
//     gives up and the run ends NOT COMPLETED (giveUpLine: not green, not red, who held it). The slot count is read again
//     on every poll (slotsReader). A holder notes its progress (startProgress: command, output, child CPU) in the slot,
//     and one silent for its declared stuckSec (gateQueue.stuckMin, default 20) is named STUCK with pid and command in
//     the wait line; nothing stops it by itself. A gate run marks its children (RAVENSEAT_GATE_PARENT, childMark), so a
//     nested gates.mjs never waits for its ancestors' slot or evidence lock (gates.mjs).
//   - LH-T2 (lock and hang audit 07.12): a holder checks at each beat that holder.json is still its own and is told when
//     it lost it (startBeat onLost; gates.mjs then ends NOT COMPLETED). A waiter takes a holder that only looks silent
//     after two looks one beat interval apart, so a sleep or clock jump never takes a live holder. The evidence lock
//     holder declares its own ceiling (LH-T2c: about 3 x the run's budget + 10 min, ceilingSec 0 only for a run without a
//     budget): not taken over by age before it while it lives and beats. A `ravenseat heavy` run naming a few test
//     files (vitest, jest, pytest, go test, cargo test, dotnet test, node --test: RUNNERS, ECO-2) gets the FAST LANE (<root>/fast, gateQueue.fastSlots/fastMaxFiles/fastMaxMin, heavyLane, startLaneCap).
//     An older Ravenseat sharing the store does not read ceilingSec: it still takes a live evidence lock holder after
//     MAX_HELD_MS (6 h), as it always did.
//   - LH-T2b: one process at a time takes over a stale slot (the guard <slot>.takeover, takeOver), and it renames the slot
//     only when it still is exactly the holder it judged stale. release does its
//     check and its rename under the same guard, and tries a busy rename again for a moment.
//   - GQ-PRIO (gateQueue.priority): "classes" (the default) is the order above. "merge-first": a base or receive run
//     (a merge, a base gate, ravenseat receive) always goes before a track's own run (a track's gates or ravenseat heavy),
//     also before one that has aged. With every mode the slot wait is outside the run's time budget (budgetAfterWait: the
//     budget starts once the waits are over; the wait itself still ends at gateQueue.maxWaitMin, NOT COMPLETED, never
//     red; U2 made this the rule for classes and fifo too).
//     "fifo": first come, first served, whatever the class. The mode travels in each ticket (prio), so every waiter on
//     the machine sorts the same line the same way, also across projects with other settings. A running holder is never
//     stopped: the order only decides who takes the next free slot.
//   - Fail open: a queue that cannot be used (no write access, a full disk) runs the gate without it. This is load
//     shaping, not a safety check, so it must never be what stops a gate.
//
// The settings: `gateQueue` in queue.config.json. QUEUE_GATE_QUEUE=off|on overrides `enabled`, QUEUE_GATE_QUEUE_DIR the
// root. gates.mjs sets QUEUE_GATE_QUEUE=off for its gate commands: a gate command that runs gates.mjs again must not wait
// for the slot its own parent holds (that would be a deadlock). vitest.config.mjs sets it too, for the same reason as
// QUEUE_LOAD there: the test files must not queue behind each other or behind the machine's real runs.
//
// No lock is taken while another one is awaited here, and a slot holder never asks for the merge lock or the queue
// lock, so no wait cycle can form. gates.mjs never waits for its project's evidence lock while it holds a slot (LH-1: it
// gives the slot back and rejoins the line once it holds the lock). The whole argument is in plugin/docs/queue.md, "The queue for heavy gates".
//
// Pure except readSlot, takeOver, tryAcquire, release, joinLine, leaveLine, readLine, freeSlots, heldBy and acquireWait,
// which do the small file I/O.
// Used by gates.mjs. Tested in lib/__tests__/gateQueue.test.ts and __tests__/gateQueueFlow.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pidAlive } = require('./mergeLock.js');
const { renameWithRetry } = require('./stateFile.js');
const SG = require('./sleepGap.js');

/**
 * AUD-B2-2 (8d): the default liveness of a slot holder: its pid together with its start (lib/pidIdentity.js holderAlive:
 * started before the last boot, or the live pid started after the holder did, means the pid is reused). Before, a bare
 * pid check let a reused pid hold a lane without a heartbeat (the receive lane) for up to MAX_AGE_MS. A pid alone (a
 * line ticket, a parent mark): the bare check.
 */
function holderLive(pid, holder = null) {
  if (holder && holder.started != null) return require('./pidIdentity.js').holderAlive({ pid, started: holder.started });
  return pidAlive(pid);
}

/** The defaults for config().gateQueue (queueConfig STANDARD holds the same values; these are the fallback). */
const DEFAULTS = Object.freeze({ enabled: true, slots: 1, heavyAfterSec: 120, agingMin: 10, staleMin: 5, maxWaitMin: 30, stuckMin: 20 });
/**
 * LH-T2 FAST LANE (owner 07.12): `ravenseat heavy` on a vitest run naming at most fastMaxFiles test files gets its own
 * fastSlots slots (0 = no lane), so it never waits behind quick or full gates; a run there longer than fastMaxMin is ended.
 */
const FAST_DEFAULTS = Object.freeze({ fastSlots: 1, fastMaxFiles: 5, fastMaxMin: 5, fastReceiveMaxFiles: 10 });
/** The folder under the root that holds the fast lane's slots and line. */
const FAST_DIR = 'fast';
/**
 * GATE-FASTLANE-1: the variable receive sets for its gates.mjs child when the plan is small (receiveLane): `fast` makes
 * setupFrom give that run the fast lane's root and slots, and gates.mjs caps its budget at fastMaxMin.
 */
const LANE_ENV = 'QUEUE_GATE_LANE';
/** The receive lane's folder under the root (cli/merge/receiveChecks.mjs takeReceiveLane). */
const RECEIVE_DIR = 'receive';
/** How often a waiter looks for a free slot. */
const POLL_MS = 3000;
/**
 * A slot older than this is stale even when its pid runs (a pid can be reused). Only for a holder WITHOUT a heartbeat:
 * an older Ravenseat sharing the folder, or gateQueue.staleMin 0.
 */
const MAX_AGE_MS = 3 * 60 * 60 * 1000;
/** How often a holder with a heartbeat touches its holder.json (the same pace as the memory sampling in gates.mjs). */
// QUEUE_GATE_BEAT_MS (a whole number of 200 ms or more) sets it, for the tests only: a lost-slot test waited a whole
// 30 s beat (test audit 11.12). The beat is written in holder.json (beatSec), so a waiter reads the holder's own pace.
const HOLD_BEAT_MS = (() => {
  const v = Number(process.env.QUEUE_GATE_BEAT_MS);
  return Number.isInteger(v) && v >= 200 ? v : 30_000;
})();
/**
 * The safety ceiling for a holder WITH a heartbeat: a run that still beats after this long is taken over all the same
 * (a hung gate in the main checkout has no time budget, and its own timer keeps beating).
 */
const MAX_HELD_MS = 6 * 60 * 60 * 1000;
/** A slot without a readable holder file is being created, unless it is older than this. */
const CREATING_MS = 60_000;
/** A waiter gives up on the queue (fail open) after this many rounds in a row where only file errors came back. */
const MAX_FAILED_ROUNDS = 3;
const HOLDER_FILE = 'holder.json';
/** The folder under the root that holds the waiters' tickets. */
const WAITING_DIR = 'waiting';
/** A ticket whose heartbeat (its mtime, touched on every poll) is older than this belongs to a waiter that stopped. */
const HEARTBEAT_STALE_MS = 2 * 60 * 1000;
/** The priority classes, highest first (lower is served first). An unknown class counts as the lowest. */
const CLASSES = Object.freeze({ base: 0, receive: 1, track: 2 });
/** GQ-PRIO: the values of gateQueue.priority; the first is the default (the class order with aging, as before). */
const PRIORITIES = Object.freeze(['classes', 'merge-first', 'fifo']);
/** GQ-PRIO: how far a merge-first base or receive ticket sorts ahead of every other rank (aging only reaches CLASSES.base). */
const FIRM = 3;
/** GQ-PRIO: the end of the wait line's "Place n in line" sentence, per mode. */
const ORDER_WORDS = Object.freeze({
  classes: '; base runs go before track runs, then first come, first served.',
  'merge-first': '; merge, base and receive runs always go before track runs (gateQueue.priority merge-first), then first come, first served.',
  fifo: '; first come, first served (gateQueue.priority fifo).',
});

/** Interprets on/off words (QUEUE_GATE_QUEUE). undefined when the word is not one of them. */
function onOff(s) {
  const v = String(s ?? '').trim().toLowerCase();
  if (['1', 'on', 'true', 'yes'].includes(v)) return true;
  if (['0', 'off', 'false', 'no'].includes(v)) return false;
  return undefined;
}

/** The OS user as a safe folder name part, so two users on one machine do not fight over one folder's rights. */
function userPart() {
  try {
    return os.userInfo().username.replace(/[^A-Za-z0-9._-]/g, '_') || 'user';
  } catch {
    return 'user';
  }
}

/** The folder that holds the slots: QUEUE_GATE_QUEUE_DIR, or a fixed name under the system's temp folder. */
function defaultRoot(env = process.env) {
  return env?.QUEUE_GATE_QUEUE_DIR || path.join(os.tmpdir(), `ravenseat-gate-queue-${userPart()}`);
}

/**
 * The settings in effect. Missing or invalid values give the defaults.
 * @param {object} [cfg] config()
 * @param {object} [env] process.env
 * @returns {{ enabled: boolean, slots: number, heavyAfterSec: number, agingMin: number, staleMin: number, maxWaitMin: number,
 *   stuckMin: number, priority: 'classes'|'merge-first'|'fifo', root: string }}
 */
function setupFrom(cfg = {}, env = process.env) {
  const own = cfg?.gateQueue ?? {};
  const slots = Number.isInteger(own.slots) && own.slots >= 1 ? own.slots : DEFAULTS.slots;
  const heavy = Number(own.heavyAfterSec);
  const aging = Number(own.agingMin);
  const stale = Number(own.staleMin);
  const maxWait = Number(own.maxWaitMin);
  const stuck = Number(own.stuckMin);
  const fastSlots = own.fastSlots;
  const fastFiles = own.fastMaxFiles;
  const fastMin = Number(own.fastMaxMin);
  const fastReceive = own.fastReceiveMaxFiles;
  const fast = {
    fastSlots: Number.isInteger(fastSlots) && fastSlots >= 0 ? fastSlots : FAST_DEFAULTS.fastSlots,
    fastMaxFiles: Number.isInteger(fastFiles) && fastFiles >= 1 ? fastFiles : FAST_DEFAULTS.fastMaxFiles,
    fastMaxMin: own.fastMaxMin != null && Number.isFinite(fastMin) && fastMin > 0 ? fastMin : FAST_DEFAULTS.fastMaxMin,
    // GATE-FASTLANE-1: the most picked test files of a receive quick gate plan that takes the fast lane (receiveLane).
    fastReceiveMaxFiles: Number.isInteger(fastReceive) && fastReceive >= 1 ? fastReceive : FAST_DEFAULTS.fastReceiveMaxFiles,
  };
  // GATE-FASTLANE-1: a run receive put in the fast lane (QUEUE_GATE_LANE=fast) takes the fast lane's slots, under
  // <root>/fast, never the machine's gate slots; with the lane off (fastSlots 0, QUEUE_FAST_LANE=off) the normal ones.
  const inFast = String(env?.[LANE_ENV] ?? '').trim().toLowerCase() === 'fast' && fast.fastSlots >= 1 && onOff(env?.QUEUE_FAST_LANE) !== false;
  return {
    ...fast,
    lane: inFast ? 'fast' : 'normal',
    enabled: onOff(env?.QUEUE_GATE_QUEUE) ?? own.enabled !== false,
    slots: inFast ? fast.fastSlots : slots,
    heavyAfterSec: own.heavyAfterSec != null && Number.isFinite(heavy) && heavy >= 0 ? heavy : DEFAULTS.heavyAfterSec,
    agingMin: own.agingMin != null && Number.isFinite(aging) && aging >= 0 ? aging : DEFAULTS.agingMin,
    staleMin: own.staleMin != null && Number.isFinite(stale) && stale >= 0 ? stale : DEFAULTS.staleMin,
    // GQ-1: the longest wait for a slot or the evidence lock (0 = no own cap; the budget from the wait's start ends it).
    maxWaitMin: own.maxWaitMin != null && Number.isFinite(maxWait) && maxWait >= 0 ? maxWait : DEFAULTS.maxWaitMin,
    // GQ-1: a holder without output and without child CPU for this long is reported STUCK (0 = never).
    stuckMin: own.stuckMin != null && Number.isFinite(stuck) && stuck >= 0 ? stuck : DEFAULTS.stuckMin,
    // GQ-PRIO: the order in line and whether the slot wait counts against the run's time budget (budgetAfterWait).
    priority: PRIORITIES.includes(own.priority) ? own.priority : PRIORITIES[0],
    root: inFast ? path.join(defaultRoot(env), FAST_DIR) : defaultRoot(env),
  };
}

/**
 * GQ-PRIO: does the run's time budget start only once its waits are over? Yes, with every gateQueue.priority (U2, audit
 * P1-4): a slot wait is reported apart from the run time and can never make a gate stop at the budget. It was true only
 * with merge-first, so with the default classes a long wait ate --timeout-sec and the gate stopped before it ran. The
 * wait itself still ends at gateQueue.maxWaitMin (NOT COMPLETED, never red), or with maxWaitMin 0 at the budget counted
 * from the wait's start (waitEnd). The setup stays a parameter, so a mode could opt out again.
 */
// eslint-disable-next-line no-unused-vars
function budgetAfterWait(setup) {
  return true;
}

/** GQ-PRIO: one line for gateQueue.priority and whether a slot wait counts against a run's time budget (ravenseat doctor). */
function priorityText(setup) {
  const words = {
    classes: 'base runs, then receives, then track runs; a run that waited gateQueue.agingMin counts as base',
    'merge-first': 'merges, base gates and receives always before track runs',
    fifo: 'first come, first served',
  };
  const p = PRIORITIES.includes(setup?.priority) ? setup.priority : PRIORITIES[0];
  const budget = budgetAfterWait(setup)
    ? 'a slot wait is reported apart and does not count against the time budget'
    : "a slot wait counts against the run's time budget";
  return `gateQueue.priority ${p}: ${words[p]}; ${budget} (a wait ends at gateQueue.maxWaitMin, NOT COMPLETED, never red). A running gate is never stopped.`;
}

/**
 * GQ-PRIO: when a wait that starts at `now` gives up, and why. The run's budget (from runT0, which counts the wait) or
 * maxWaitMin from now, the earlier. With afterWait the budget does not count the wait, so only maxWaitMin ends it; with
 * maxWaitMin 0 the budget from the wait's start does, so every wait still has an end (GQ-1). Pure.
 * @returns {{ end: number|null, by: 'budget'|'maxWait'|null }}
 */
function waitEnd({ runT0, budgetSec, maxWaitMin, now = Date.now(), afterWait = false }) {
  const capEnd = maxWaitMin > 0 ? now + maxWaitMin * 60_000 : null;
  const budgetEnd = afterWait ? (capEnd == null ? budgetDeadline(now, budgetSec) : null) : budgetDeadline(runT0, budgetSec);
  if (budgetEnd == null && capEnd == null) return { end: null, by: null };
  if (capEnd == null || (budgetEnd != null && budgetEnd <= capEnd)) return { end: budgetEnd, by: 'budget' };
  return { end: capEnd, by: 'maxWait' };
}

/**
 * The waits one gates.mjs run can make before its commands: the slot, the evidence lock (the slot given back for it),
 * and the slot again. Each gets its own end from its own start (waitEnd).
 */
const RUN_WAITS = 3;

/**
 * V2 (review P1-9): the longest a gates.mjs run with this budget can wait in all, in seconds, for the cap of a parent
 * that kills it (cli/merge/evidence.mjs gateChildTimeoutMs). One wait ends at maxWaitMin, or with maxWaitMin 0 at the
 * budget from its own start (waitEnd); a run waits up to RUN_WAITS times (the evidence lock also with the gate queue
 * off). A wait that counts against the budget (no budgetAfterWait) ends within it: 0. Pure.
 */
function longestWaitSec(setup, budgetSec) {
  const maxWait = Number(setup?.maxWaitMin) || 0;
  const budget = Math.max(0, Number(budgetSec) || 0);
  const one = maxWait > 0 ? maxWait * 60 : budgetAfterWait(setup) ? budget : 0;
  return one * RUN_WAITS;
}

/**
 * MERGE-REUSE-1 (owner 13.12): the environment variable that names the wait-credit file of the wait-mode run
 * (lib/waitMode.js) a process belongs to. BATCH-S19's merge was ended by the wait mode's hard cap after a green gate: the
 * cap counted the time the run queued for the gate slot. Every wait in acquireWait is credited to that file, and the run's
 * cap adds the credit (lib/waitMode.js capSec), so the cap counts gate time, not time queued. gates.mjs drops the name
 * from its gate commands' environment, so a project's own tests never credit the run.
 */
const WAIT_CREDIT_ENV = 'RAVENSEAT_WAIT_CREDIT';
/** A wait shorter than this is not credited: a slot taken at once is not a wait. */
const CREDIT_MIN_MS = 1000;

/**
 * Credits a wait of `ms` to the wait-mode run named in the environment: one line with the whole milliseconds, appended.
 * True when a line was written. No run, a short wait or a write error: false (error-ignored: the cap then counts the
 * wait, as before).
 */
function creditWait(ms, { env = process.env } = {}) {
  const file = env?.[WAIT_CREDIT_ENV];
  if (!file || !(Number(ms) >= CREDIT_MIN_MS)) return false;
  try {
    fs.appendFileSync(file, `${Math.round(Number(ms))}\n`);
    return true;
  } catch {
    return false; // error-ignored: no credit, so the cap counts this wait as before
  }
}

/** The seconds credited in a wait-credit file: the sum of its whole, non-negative ms lines. Missing or unreadable: 0. */
function creditSec(file) {
  if (!file) return 0;
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return 0;
  }
  let ms = 0;
  for (const line of text.split('\n')) if (/^\d+$/.test(line.trim())) ms += Number(line.trim());
  return ms / 1000;
}

/**
 * The heartbeat fields a holder writes into holder.json (roadmap 0s V11): how often it beats and after how long without
 * a beat it counts as stale. Each holder carries its own, so projects with other settings (or an older Ravenseat
 * without the fields) can share one folder: every reader judges a holder by what that holder declared.
 * staleMin 0: no fields, so the holder is judged by the old 3 hour rule.
 * liveKept (LH-2, the evidence lock): the holder also declares ceilingSec, its own age ceiling. LH-T2c (review L2): the
 * caller passes one from its time budget (gates.mjs: 3 x budgetSec + 600), so a holder that beats but hangs is taken
 * over once its run must have ended; ceilingSec 0 (never taken by age while it lives and beats; a waiter ends NOT
 * COMPLETED at its own deadline instead) is left only for a run without a budget. The gate slot keeps the 6 hour ceiling.
 * @param {{ staleMin: number }} setup setupFrom()
 * @param {{ liveKept?: boolean, ceilingSec?: number }} [opts]
 */
function beatFields(setup, { liveKept = false, ceilingSec = 0 } = {}) {
  const min = Number(setup?.staleMin);
  const stuck = Number(setup?.stuckMin);
  // GQ-1: stuckSec, so every reader judges "alive but no progress" by what the holder declared.
  const stuckPart = stuck > 0 ? { stuckSec: Math.round(stuck * 60) } : {};
  if (!(min > 0)) return stuckPart;
  return { beatSec: HOLD_BEAT_MS / 1000, staleSec: Math.round(min * 60), ...(liveKept ? { ceilingSec: Number(ceilingSec) > 0 ? Math.round(Number(ceilingSec)) : 0 } : {}), ...stuckPart };
}

/**
 * Who holds a slot folder now, against the holder that took it: null while it is still `mine`, else why it is lost
 * (LH-15). A file that cannot be read for a moment (being written, a Windows share lock) is not a loss: `undefined`.
 */
function lossReason(dir, mine) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, HOLDER_FILE), 'utf8');
  } catch (e) {
    return e?.code === 'ENOENT' ? 'its slot is gone (taken over as stale)' : undefined;
  }
  let now;
  try {
    now = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (now?.pid === mine?.pid && now?.started === mine?.started) return null;
  return `pid ${now?.pid ?? '?'} took it over (started ${now?.started ?? '?'})`;
}

/**
 * Keeps a held slot alive: touches its holder.json every `everyMs` (only the time; the text stays, which takeOver
 * compares). LH-15: at each beat it first checks that holder.json is still its own (pid and start); when it is gone or
 * another holder has it, it stops, never writes it back, and calls onLost(why) once, so the holder can end its run
 * NOT COMPLETED instead of running beside the new holder. The caller stops the beat BEFORE it releases the slot.
 * The timer is unref'd, so it never keeps a process alive. Never throws. `timer: false` (tests) beats only on tick().
 * @param {{ dir: string, holder?: object } | null} slot what tryAcquire gave
 * @returns {{ stop: () => void, stopped: () => boolean, tick: () => void }}
 */
function startBeat(slot, { everyMs = HOLD_BEAT_MS, onLost = null, timer: useTimer = true, watch = SG.watcher({ everyMs }) } = {}) {
  let timer = null;
  let running = !!slot?.dir;
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    running = false;
  };
  const tick = () => {
    if (!running) return;
    watch(); // SLEEP-GAP-1: a beat that comes minutes late means the machine stood still; noted before the beat is written
    const file = path.join(slot.dir, HOLDER_FILE);
    const lost = slot.holder ? lossReason(slot.dir, slot.holder) : null;
    if (lost === undefined) return; // unreadable for a moment: the next beat looks again
    if (lost) {
      stop();
      try {
        onLost?.(lost);
      } catch {
        /* the caller's handler: never let it break the timer */
      }
      return;
    }
    try {
      const t = Date.now() / 1000;
      busyRetry(() => fs.utimesSync(file, t, t));
    } catch (e) {
      // AUD-B2-2 (4a): still busy after the short retry (Windows holds a handle): not a loss, the next beat tries again.
      if (BUSY.has(e?.code)) return;
      stop(); // released or taken over between the read and the touch: the next holder's own beat counts
      try {
        onLost?.('its slot is gone (taken over as stale)');
      } catch {
        /* as above */
      }
    }
  };
  if (running && useTimer) {
    timer = setInterval(tick, Math.max(10, everyMs));
    timer.unref?.();
  }
  return { stop, stopped: () => !running, tick };
}

/** The one line of a run that lost the slot or lock it held (LH-15): not completed, never red, and why. */
function lostLine(what, why) {
  return (
    `NOT COMPLETED: this run lost ${what} while it ran (${why}; a sleep or a clock jump can make a live holder look silent). ` +
    'It stops now so two runs never record at the same time; it is neither green nor red (exit 3). Run it again.'
  );
}

/**
 * The priority class of a gate run, from who runs it: a run in the main checkout (the orchestrator's base runs) is
 * base, a run that records evidence on a track's worktree (ravenseat receive) is receive, anything else is a track's
 * own run.
 * @param {{ mainTree: boolean|null, evidence: boolean }} x
 */
function priorityClass({ mainTree, evidence }) {
  if (mainTree === true) return 'base';
  return evidence ? 'receive' : 'track';
}

/**
 * The rank a ticket sorts by: its class, or base once it has waited agingMs. Lower goes first. GQ-PRIO, from the
 * ticket's own prio: merge-first puts a base or receive ticket ahead of every other rank (an aged track run included);
 * fifo gives every ticket the same rank, so arrival alone decides (aging keeps the arrival order).
 */
function effectiveRank(t, { now = Date.now(), agingMs = DEFAULTS.agingMin * 60_000 } = {}) {
  if (t?.prio === 'merge-first' && (t.class === 'base' || t.class === 'receive')) return CLASSES[t.class] - FIRM;
  const arrived = Date.parse(t?.arrived ?? '');
  if (Number.isFinite(arrived) && now - arrived >= agingMs) return CLASSES.base;
  if (t?.prio === 'fifo') return CLASSES.track;
  return CLASSES[t?.class] ?? CLASSES.track;
}

/** The waiters in the order they are served: rank, then arrival, then pid. Pure; returns a new list. */
function orderWaiters(tickets, { now = Date.now(), agingMs = DEFAULTS.agingMin * 60_000 } = {}) {
  const arrivedOf = (t) => {
    const v = Date.parse(t?.arrived ?? '');
    return Number.isFinite(v) ? v : Infinity;
  };
  return [...(tickets ?? [])].sort(
    (a, b) =>
      effectiveRank(a, { now, agingMs }) - effectiveRank(b, { now, agingMs }) ||
      arrivedOf(a) - arrivedOf(b) ||
      (Number(a?.pid) || 0) - (Number(b?.pid) || 0),
  );
}

/**
 * EVLOCK-FAIR-1 (owner 14.12): the order of a project's evidence-lock line (gates.mjs). Before it the lock went to
 * whichever waiter polled first, so a receive that asked later took it ahead of a merge's gate, while that merge held
 * the merge lock and every other merge waited behind it. Now a merge's gate goes first (merge-first, ahead of every
 * rank), then every other waiter by arrival (fifo; aging keeps that order). A dead waiter's ticket is dropped as in the
 * slot line (readLine). Pure.
 * @param {{ merge?: boolean, agingMin?: number }} x
 * @returns {{ cls: string, agingMs: number, prio: string }} acquireWait's `order`
 */
function evidenceLockOrder({ merge = false, agingMin = DEFAULTS.agingMin } = {}) {
  const agingMs = (Number(agingMin) > 0 ? Number(agingMin) : DEFAULTS.agingMin) * 60_000;
  return merge ? { cls: 'base', agingMs, prio: 'merge-first' } : { cls: 'receive', agingMs, prio: 'fifo' };
}

/**
 * EVLOCK-FAIR-1: the output file of the wait-mode run this process runs under (lib/waitMode.js: `<id>.wait` is the
 * credit file in WAIT_CREDIT_ENV, `<id>.out` beside it), or null. A gate run that merge started has its stdout captured
 * until it ends, so its heartbeat goes to that file too, and `merge --wait` shows the wait while it lasts. Pure.
 */
function waitRunOutFile(env = process.env) {
  const credit = String(env?.[WAIT_CREDIT_ENV] ?? '');
  return /\.wait$/.test(credit) ? credit.replace(/\.wait$/, '.out') : null;
}

/**
 * EVLOCK-FAIR-1: the heartbeat line of a run that waits for its project's evidence lock: how long, who holds the lock,
 * and the place in line. Pure.
 */
function lockBeatLine({ waitedMs = 0, holders = [], merge = false, position = null, ahead = 0 } = {}) {
  const min = Math.max(0, Math.round(waitedMs / 60_000));
  const held = holders.length
    ? `held by ${holders.map((h) => `${h.merge ? 'merge ' : ''}${h.kind ?? '?'} gates${h.track ? ` of ${h.track}` : ''}, pid ${h.pid ?? '?'}`).join('; ')}`
    : 'free, next to be taken by a run ahead in line';
  const place = position != null ? `; place ${position} in line${ahead ? ` (${ahead} ahead)` : ''}` : '';
  return `EVIDENCE LOCK: still waiting after ${min} min, ${held}${place}${merge ? '; a merge gate goes first once the holder is done' : ''}.`;
}

/** Touches a ticket, so the others see that its waiter still polls. Never throws. */
function heartbeat(file, { now = Date.now() } = {}) {
  try {
    const t = now / 1000;
    fs.utimesSync(file, t, t);
  } catch {
    /* a missing ticket is written again by its waiter */
  }
}

/** Puts a waiter's ticket in line. Returns the file, or null when it cannot be written (the wait then has no order). */
function joinLine(root, ticket, { now = Date.now() } = {}) {
  try {
    const file = path.join(root, WAITING_DIR, `${ticket.pid}-${Date.parse(ticket.arrived)}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(ticket)}\n`);
    heartbeat(file, { now });
    return file;
  } catch {
    return null;
  }
}

/** Takes a waiter's ticket out of line. Never throws. */
function leaveLine(file) {
  if (!file) return;
  try {
    fs.rmSync(file, { force: true });
    fs.rmSync(`${file}${SUPERSEDED_EXT}`, { force: true }); // FIXUSER-4: its superseded mark, if any
  } catch {
    /* a leftover ticket is ignored once its process is gone or its heartbeat stops */
  }
}

/**
 * The live tickets in line, unsorted. A ticket whose process is gone is removed; one whose heartbeat stopped, or that
 * cannot be read (being written), is ignored. `skip` is the caller's own ticket file. Never throws: a folder that
 * cannot be read is an empty line. `prune` false removes nothing (the read-only view, lib/gateQueueView.js).
 */
function readLine(root, { now = Date.now(), alive = pidAlive, skip = null, prune = true } = {}) {
  const dir = path.join(root, WAITING_DIR);
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const file = path.join(dir, name);
    if (skip && path.resolve(file) === path.resolve(skip)) continue;
    let t;
    let mtimeMs;
    try {
      mtimeMs = fs.statSync(file).mtimeMs;
      t = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!t || typeof t !== 'object') continue;
    if (!alive(t.pid)) {
      if (prune) leaveLine(file);
      continue;
    }
    if (now - mtimeMs > HEARTBEAT_STALE_MS) continue;
    // FIXUSER-4 (FR-72): a waiter a receive superseded leaves at its next look; it keeps no place in line until then.
    if (fs.existsSync(`${file}${SUPERSEDED_EXT}`)) continue;
    out.push(t);
  }
  return out;
}

/** How many recent complete runs of a kind lastDurationSec weighs (GL-1). */
const HEAVY_WINDOW = 8;

/**
 * How heavy this kind of gate run is: the LONGEST of the last HEAVY_WINDOW complete gate rows of the kind in the time
 * log's text, or null when there is none.
 * GL-1 (time log 12.12): the newest row alone let one short run (a 14 s red test-phases, a 26 s docs quick run) switch
 * the gate queue off for the next runs: 41 overlapping gate pairs, up to 10 at once. The longest of the last few means
 * one short run never opens the gate; the kind turns light only after HEAVY_WINDOW light runs in a row.
 * Only a run that ran to its end counts: a NOT RUN row (GT-1: a track's own run that ran nothing, and since HF-3b the
 * commands a fail-fast run never started) and a run cut off by its budget or a stall (timed_out) say nothing about how
 * heavy the kind is.
 * The row is measurement only (any agent can append to the file): at worst a forged row makes a run wait or not wait.
 */
function lastDurationSec(text, kind, { window = HEAVY_WINDOW } = {}) {
  const lines = String(text ?? '').split('\n');
  let longest = null;
  let seen = 0;
  for (let i = lines.length - 1; i >= 0 && seen < window; i--) {
    // Cheap filter first: the time log is mostly agent rows.
    if (!lines[i].includes('"gate"')) continue;
    let row;
    try {
      row = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (row?.event !== 'gate' || row.kind !== kind || !Number.isFinite(row.duration_s)) continue;
    if (Array.isArray(row.not_run) && row.not_run.length) continue;
    if (row.timed_out === true) continue;
    seen++;
    if (longest == null || row.duration_s > longest) longest = row.duration_s;
  }
  return longest;
}

/** Does this run need a slot? On, a queued kind, and known to be heavy. No history counts as light. */
function needsSlot({ setup, kind, lastSec }) {
  if (!setup?.enabled || (kind !== 'quick' && kind !== 'full')) return false;
  return lastSec != null && lastSec >= setup.heavyAfterSec;
}

/**
 * When the time budget of a run ends, counted from when the gate commands start (after any wait), or null without one.
 * @param {number} startMs the time the first command starts
 * @param {number} budgetSec --timeout-sec (0, NaN or negative: no budget)
 */
function budgetDeadline(startMs, budgetSec) {
  return budgetSec > 0 ? startMs + budgetSec * 1000 : null;
}

/** The start of staleReason's text for a holder whose heartbeat stopped (acquireWait looks twice before it takes one). */
const BEAT_STOPPED = 'its heartbeat stopped';
/** tryAcquire's confirm for a single try (LH-15): a gone or unreadable holder is taken, one that only looks silent is not. */
const takesGoneOnly = (dir, seen, why) => !String(why).startsWith(BEAT_STOPPED);

/**
 * Why a slot is stale, or null when it is held. A slot without a holder is one being created, for a minute.
 * A holder with a heartbeat (staleSec, beatFields) is stale when its holder.json (mtimeMs) was not touched for staleSec,
 * or past the safety ceiling MAX_HELD_MS; one without keeps the old rule (older than maxAgeMs, 3 hours).
 */
function staleReason(holder, { now = Date.now(), alive = holderLive, maxAgeMs = MAX_AGE_MS, mtimeMs = now } = {}) {
  if (!holder || typeof holder !== 'object') return now - mtimeMs > CREATING_MS ? 'it has no readable holder' : null;
  if (!alive(holder.pid, holder)) return `the process ${holder.pid} is gone`;
  const started = Date.parse(holder.started ?? '');
  const staleSec = Number(holder.staleSec);
  if (staleSec > 0) {
    const silent = now - mtimeMs;
    if (silent > staleSec * 1000) return `${BEAT_STOPPED} ${Math.round(silent / 60_000)} min ago`;
    // LH-2: a holder that declares ceilingSec 0 (an evidence lock run without a budget) is never taken over while it
    // lives and beats; one with a ceiling (LH-T2c) is taken over past it.
    const ceiling = Number(holder.ceilingSec);
    if (holder.ceilingSec != null && ceiling === 0) return null;
    const maxHeld = holder.ceilingSec != null && ceiling > 0 ? ceiling * 1000 : MAX_HELD_MS;
    if (!Number.isFinite(started) || now - started > maxHeld) return `it is older than ${heldText(maxHeld)}`;
    return null;
  }
  if (!Number.isFinite(started) || now - started > maxAgeMs) return `it is older than ${Math.round(maxAgeMs / 3_600_000)} hours`;
  return null;
}

/** A ceiling as text: minutes under 2 hours (LH-T2c: a budget-based ceiling such as 40 min), hours from there. */
function heldText(ms) {
  return ms < 2 * 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 3_600_000)} hours`;
}

/**
 * AUD-B2-2 (review M1): how long a holder.json that stays unreadable still counts as held: the default heartbeat stale
 * limit (staleMin), since its own staleSec cannot be read. Older than that (no beat touched it), it is stale as before.
 */
const UNREADABLE_STALE_MS = DEFAULTS.staleMin * 60_000;

/** Is an unreadable slot (readSlot unreadable) still held? Only while its file was touched within UNREADABLE_STALE_MS. */
function unreadableHeld(seen, now) {
  return !!seen?.unreadable && Number.isFinite(seen.mtimeMs) && now - seen.mtimeMs <= UNREADABLE_STALE_MS;
}

/**
 * What a slot folder holds: { missing: true }, or { text, holder, mtimeMs } (holder null when it cannot be read).
 * AUD-B2-2 (4b): a holder.json Windows holds busy (EBUSY, EPERM) is read again briefly; still busy gives
 * `unreadable: true`, which tryAcquire and heldBy count as held while it is young (unreadableHeld), never as "no holder"
 * that a waiter takes over at once. Its mtimeMs is holder.json's own (a stat works while a read is refused, and the
 * holder's beat touches it), else the folder's.
 */
function readSlot(dir) {
  try {
    const file = path.join(dir, HOLDER_FILE);
    const text = busyRetry(() => fs.readFileSync(file, 'utf8'));
    const mtimeMs = fs.statSync(file).mtimeMs;
    try {
      return { text, holder: JSON.parse(text), mtimeMs };
    } catch {
      return { text, holder: null, mtimeMs };
    }
  } catch (e) {
    if (BUSY.has(e?.code)) {
      for (const p of [path.join(dir, HOLDER_FILE), dir]) {
        try {
          return { text: null, holder: null, unreadable: true, mtimeMs: fs.statSync(p).mtimeMs };
        } catch {
          /* next: the folder */
        }
      }
      return { missing: true };
    }
    try {
      return { text: null, holder: null, mtimeMs: fs.statSync(dir).mtimeMs };
    } catch {
      return { missing: true };
    }
  }
}

/** The file errors a short retry can get past: Windows holds a handle for a moment (an indexer, a virus scan, a reader). */
const BUSY = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);
/** LH-T2b: how often and how long apart release and takeOver try a busy removal or rename again (about half a second). */
const BUSY_TRIES = 5;
const BUSY_PAUSE_MS = 100;
/** The guard beside a slot while one process takes it over (LH-T2b); one older than CREATING_MS is a dead taker's. */
const GUARD_SUFFIX = '.takeover';

/** A short synchronous pause (the callers are synchronous and hold nothing another process waits for). */
function pauseSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* no Atomics.wait here: try again at once */
  }
}

/** Runs a file operation, trying again a few times while it fails busy. Throws the last error. */
function busyRetry(op, { tries = BUSY_TRIES, pauseMs = BUSY_PAUSE_MS } = {}) {
  for (let i = 1; ; i++) {
    try {
      return op();
    } catch (e) {
      if (i >= tries || !BUSY.has(e?.code)) throw e;
      pauseSync(pauseMs);
    }
  }
}

/**
 * Takes a stale slot away. LH-T2b: only one process takes over a slot at a time: it first creates the guard folder
 * <slot>.takeover (mkdir is exclusive; a guard older than a minute is a dead taker's and is removed, the slot is looked at
 * again next round). Under the guard it reads the slot again: only when it is still exactly what was judged stale (same
 * holder text, same time) is it renamed aside. Before the guard, two waiters that judged the same dead holder could
 * both rename: the second one renamed the FIRST one's fresh slot aside, and a third waiter could take the name in that
 * moment, so the put-back failed and two heavy runs held one slot. After the rename the moved holder is compared once
 * more (a holder without the guard, an older Ravenseat, can still meet it); a slot that is not the stale one is put
 * back, with a short retry. Returns true when the slot name is free again as far as this process knows.
 */
function takeOver(dir, seen, { pid = process.pid, now = Date.now() } = {}) {
  const guard = `${dir}${GUARD_SUFFIX}`;
  try {
    fs.mkdirSync(guard);
  } catch (e) {
    if (e?.code === 'EEXIST') dropDeadGuard(guard);
    return false; // another process takes it over now (or a file error): looked at again next round
  }
  try {
    const cur = readSlot(dir);
    if (cur.missing) return true; // released or taken away meanwhile: the name is free
    const same = (cur.text ?? null) === (seen.text ?? null) && (seen.mtimeMs == null || cur.mtimeMs === seen.mtimeMs);
    if (!same) return false; // changed since it was judged: a new holder, or the old one beat again
    const aside = `${dir}.stale-${pid}-${now}`;
    try {
      fs.renameSync(dir, aside);
    } catch {
      return false; // Windows still holds a handle: looked at again next round
    }
    return dropMoved(dir, aside, (moved) => (moved.text ?? null) === (seen.text ?? null));
  } finally {
    dropGuard(guard);
  }
}

/**
 * The end of takeOver and release: the slot moved aside is compared once more. The right one is removed (true); any other
 * is put back under its name (false).
 */
function dropMoved(dir, aside, isRight) {
  if (!isRight(readSlot(aside))) {
    try {
      busyRetry(() => fs.renameSync(aside, dir));
    } catch {
      /* a new slot took the name meanwhile: the moved holder learns it at its next beat (startBeat onLost) */
    }
    return false;
  }
  try {
    busyRetry(() => fs.rmSync(aside, { recursive: true, force: true }));
  } catch {
    /* a leftover name in the temp folder hurts nothing */
  }
  return true;
}

/** Removes the takeover guard this process made. */
function dropGuard(guard) {
  try {
    fs.rmdirSync(guard);
  } catch {
    /* gone already, or busy: it counts as dead after a minute */
  }
}

/**
 * Takes the takeover guard for a release, waiting briefly while another process has it (a dead taker's is removed).
 * False when it could not be had: release then goes on without it, so a dead guard never keeps a slot.
 */
function waitGuard(guard) {
  for (let i = 1; i <= BUSY_TRIES; i++) {
    try {
      fs.mkdirSync(guard);
      return true;
    } catch (e) {
      if (e?.code === 'ENOENT') return false; // the queue folder is gone, and the slot with it
      if (e?.code === 'EEXIST') dropDeadGuard(guard);
    }
    if (i < BUSY_TRIES) pauseSync(BUSY_PAUSE_MS);
  }
  return false;
}

/** Removes a takeover guard left by a taker that died in it (older than CREATING_MS by the file system's clock). */
function dropDeadGuard(guard) {
  try {
    if (Date.now() - fs.statSync(guard).mtimeMs > CREATING_MS) fs.rmdirSync(guard);
  } catch {
    /* gone already, or still busy: next round */
  }
}

/**
 * One try at every slot. Never waits and never throws on a file error.
 * @param {{ root: string, slots: number, who?: object, now?: number, pid?: number, alive?: Function }} x
 * @returns {{ ok: true, slot: { dir: string, holder: object } } | { ok: false, holders: object[], failed: boolean }}
 *   failed: a file error other than "already there" kept a slot from being looked at.
 */
function tryAcquire({ root, slots, who = {}, now = Date.now(), pid = process.pid, alive = holderLive, confirm = null }) {
  const holder = { ...who, pid, started: new Date(now).toISOString() };
  // This process holds no slot when it asks, so a holder with its own pid is a leftover from a reused pid.
  const elseAlive = (p, h) => p !== pid && alive(p, h);
  const holders = [];
  let failed = false;
  try {
    fs.mkdirSync(root, { recursive: true });
  } catch {
    return { ok: false, holders, failed: true };
  }
  for (let i = 0; i < slots; i++) {
    const dir = path.join(root, `slot-${i}`);
    // Two passes: the second one after a stale slot was taken away or the slot was released between two calls.
    for (let pass = 0; pass < 2; pass++) {
      try {
        fs.mkdirSync(dir);
      } catch (e) {
        if (e?.code !== 'EEXIST') {
          failed = true;
          break;
        }
        const seen = readSlot(dir);
        if (seen.missing) continue;
        const why = unreadableHeld(seen, now) ? null : staleReason(seen.holder, { now, alive: elseAlive, mtimeMs: seen.mtimeMs });
        // confirm (acquireWait, LH-15): a holder judged silent is taken only on a second look; until then it is held.
        if (why && (!confirm || confirm(dir, seen, why))) {
          if (takeOver(dir, seen, { pid, now })) continue;
          break;
        }
        if (seen.holder) holders.push(withStuck(seen.holder, dir, now));
        break;
      }
      try {
        fs.writeFileSync(path.join(dir, HOLDER_FILE), `${JSON.stringify(holder)}\n`);
        return { ok: true, slot: { dir, holder } };
      } catch {
        // Cannot record the holder (a full disk): do not leave a slot nobody can name.
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* becomes stale after a minute */
        }
        failed = true;
        break;
      }
    }
  }
  return { ok: false, holders, failed };
}

/**
 * Gives a slot back, but only when it is still the one this process took. Never throws. Returns true when the slot's name
 * is free again. AUDIT-QUEUE-1: the check and a rename to a unique name are done under the guard of takeOver, and only the
 * renamed folder is removed; before, a slot taken over between the check and the removal was removed under its new holder.
 * The moved holder is compared once more (dropMoved), which covers a release that could not get the guard and a holder
 * without one (an older Ravenseat). LH-T2b: a rename Windows refuses for a moment (EBUSY, EPERM) is tried again briefly.
 */
function release(slot) {
  if (!slot) return false;
  const guard = `${slot.dir}${GUARD_SUFFIX}`;
  let guarded = false;
  try {
    const mine = ({ holder }) => !!holder && holder.pid === slot.holder.pid && holder.started === slot.holder.started;
    guarded = waitGuard(guard);
    if (!mine(readSlot(slot.dir))) return false;
    const aside = `${slot.dir}.released-${process.pid}-${randomUUID()}`;
    renameWithRetry(slot.dir, aside, { tries: BUSY_TRIES });
    // It was ours just before the rename, and under the guard nobody else can have taken it in between: a holder.json that
    // stays busy now is still ours. Put back, the slot would be held until this process ends.
    return dropMoved(slot.dir, aside, (moved) => mine(moved) || (guarded && moved.unreadable === true));
  } catch {
    return false; // the pid check is the safety net: the next waiter takes it over once this process is gone
  } finally {
    if (guarded) dropGuard(guard);
  }
}

/** How many slots are not held by a live, young holder (a stale slot counts as free: tryAcquire takes it over). */
function freeSlots(root, slots, { now = Date.now(), alive = holderLive } = {}) {
  return Math.max(0, slots - heldBy(root, slots, { now, alive }).length);
}

/** The live, young holders of the slots (a slot being created counts as held, with no holder to name). */
function heldBy(root, slots, { now = Date.now(), alive = holderLive } = {}) {
  const out = [];
  for (let i = 0; i < slots; i++) {
    const seen = readSlot(path.join(root, `slot-${i}`));
    if (seen.missing || (!unreadableHeld(seen, now) && staleReason(seen.holder, { now, alive, mtimeMs: seen.mtimeMs }))) continue;
    out.push(seen.holder ? withStuck(seen.holder, path.join(root, `slot-${i}`), now) : {});
  }
  return out;
}

/**
 * The one line for a run that has to wait. With `position` (1 = next in line) it also says the place in line and, in
 * order, who is ahead.
 */
function waitLine(holders, { slots = 1, now = Date.now(), position = null, ahead = [], prio = PRIORITIES[0], afterWait = false } = {}) {
  const what = (h) => `${h.kind ?? '?'} gates of ${h.project ?? '?'}${h.track ? ` (${h.track})` : ''}`;
  const one = (h) => {
    const min = Math.max(0, Math.round((now - Date.parse(h.started ?? '')) / 60_000));
    return `${what(h)}, pid ${h.pid ?? '?'}, ${Number.isFinite(min) ? `running for ${min} min` : 'just started'}`;
  };
  const held = holders.length ? `held by ${holders.map(one).join('; ')}` : 'next to be taken by a run ahead in line';
  // GQ-1: a holder that is alive but makes no progress is named, with its pid and command; nothing stops it by itself.
  const stuck = holders
    .filter((h) => h?.stuck)
    .map((h) => ` ${h.stuck} (nothing is stopped automatically: the orchestrator decides; stop that pid only if it hangs).`)
    .join('');
  const place =
    Number.isInteger(position) && position >= 1
      ? ` Place ${position} in line` +
        (ahead.length ? ` (ahead: ${ahead.map((t) => `${t.class ?? '?'} ${what(t)}`).join('; ')})` : '') +
        ORDER_WORDS[prio in ORDER_WORDS ? prio : PRIORITIES[0]]
      : '';
  // GQ-PRIO: with budgetAfterWait the slot wait is reported apart from the run time and is never part of its budget.
  const budget = afterWait
    ? 'The wait is reported apart and does not count against the time budget of this run (that starts with its commands); it ends at gateQueue.maxWaitMin, NOT COMPLETED, never red. '
    : 'The wait counts against the time budget of this run and ends at gateQueue.maxWaitMin. ';
  return (
    `GATE QUEUE: waiting for a free slot (${slots} at a time on this machine), ${held}.${place}${stuck} ` +
    budget + require('./limitHint.js').ceilingLines('gateSlots').join(' ')
  );
}

// ---- GQ-1: progress of a holder (STUCK), the slot count read again, a run nested in another gate run ----

/** The file in a slot folder where its holder notes its progress (the command, the last output, the last child CPU). */
const PROGRESS_FILE = 'progress.json';
/** How often the holder writes its progress at most while output flows (the readers count in minutes). */
const PROGRESS_WRITE_MS = 15_000;
/** How often a silent holder samples the CPU of its command's process tree. */
const CPU_SAMPLE_MS = 60_000;
/**
 * The CPU share of one core that counts as progress (5 %: 3 s per minute). A run that only polls a lock (a waiter checks
 * a folder 4 times a second) stays under it; a test that computes goes far over.
 */
const MIN_CPU_SHARE = 0.05;
/**
 * The environment variable a gate run marks its children with (childMark). Not QUEUE_*: a test or a user's script that
 * drops every queue variable still passes it on.
 */
const PARENT_ENV = 'RAVENSEAT_GATE_PARENT';

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const cut = (s, n = 120) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A command with its secrets removed (lib/silentSnapshot.js redactCommand), null kept; never throws (fails closed). */
function safeCommand(cmd) {
  if (cmd == null) return null;
  try {
    return require('./silentSnapshot.js').redactCommand(String(cmd));
  } catch {
    return '[command not shown]';
  }
}

/** A holder's progress note, or null. Never throws. */
function readProgress(dir) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, PROGRESS_FILE), 'utf8'));
    return p && typeof p === 'object' ? p : null;
  } catch {
    return null;
  }
}

/**
 * Why a live holder counts as STUCK, or null: it declared stuckSec (beatFields) and has neither started, started a
 * command, written output nor used child CPU for longer. Only a report: nothing takes a stuck slot over or stops its
 * process (the orchestrator decides).
 * SLEEP-GAP-1: `slept()` gives the time the machine is proven to have slept, which is no time without progress.
 * @param {object} holder holder.json
 * @param {object|null} progress readProgress()
 */
function stuckReason(holder, progress, { now = Date.now(), slept = SG.provenSleeps } = {}) {
  const sec = Number(holder?.stuckSec);
  if (!(sec > 0)) return null;
  const marks = [holder?.started, progress?.commandAt, progress?.outputAt, progress?.cpuAt].map((v) => Date.parse(v ?? '')).filter(Number.isFinite);
  if (!marks.length) return null;
  const last = Math.max(...marks);
  if (now - last <= sec * 1000) return null;
  const silent = now - last - SG.overlapMs(slept(), last, now);
  if (silent <= sec * 1000) return null;
  const what = progress?.command ? `, command: ${cut(progress.command)}` : '';
  return `STUCK: pid ${holder.pid ?? '?'} is alive but has had no output and no child CPU for ${Math.round(silent / 60_000)} min${what}`;
}

/** The holder with `stuck` set when stuckReason says so (the same object otherwise). */
function withStuck(holder, dir, now = Date.now()) {
  const why = stuckReason(holder, readProgress(dir), { now });
  return why ? { ...holder, stuck: why } : holder;
}

/** The total CPU in ms of `rootPid` and every process below it, from a list of { pid, ppid, cpuMs }. Pure. */
function sumTree(list, rootPid) {
  const kids = new Map();
  for (const p of list ?? []) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p);
  }
  const own = (list ?? []).find((p) => p.pid === rootPid);
  if (!own) return null;
  let total = 0;
  const seen = new Set();
  const stack = [own];
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    total += Number(p.cpuMs) || 0;
    for (const k of kids.get(p.pid) ?? []) stack.push(k);
  }
  return total;
}

/**
 * `ps` cputime ([[dd-]hh:]mm:ss) in ms, or null. macOS adds a fraction of a second (0:03.42, or 0:03,42 by locale):
 * unread, a silent command that works hard counted as 0 CPU and looked stuck. Pure.
 */
function psTimeMs(text) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)(?:[.,](\d+))?$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const whole = ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
  return whole * 1000 + Math.round(Number(`0.${m[5] ?? 0}`) * 1000);
}

/**
 * The CPU in ms used so far by `rootPid` and its process tree, or null when it cannot be read. Asynchronous (the
 * listing takes about a second on Windows), so the holder's event loop stays free. Never rejects.
 */
function treeCpuMs(rootPid, { platform = process.platform } = {}) {
  const { execFile } = require('node:child_process');
  return new Promise((resolve) => {
    const done = (list) => resolve(list ? sumTree(list, rootPid) : null);
    const opts = { encoding: 'utf8', timeout: 15_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 };
    if (platform === 'win32') {
      const ps = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,KernelModeTime,UserModeTime | ConvertTo-Json -Compress';
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], opts, (err, out) => {
        if (err) return done(null);
        try {
          const parsed = JSON.parse(out || '[]');
          return done(
            (Array.isArray(parsed) ? parsed : [parsed]).map((p) => ({
              pid: p.ProcessId,
              ppid: p.ParentProcessId,
              cpuMs: ((Number(p.KernelModeTime) || 0) + (Number(p.UserModeTime) || 0)) / 10_000,
            })),
          );
        } catch {
          return done(null);
        }
      });
      return;
    }
    execFile('ps', ['-eo', 'pid=,ppid=,time='], opts, (err, out) => {
      if (err) return done(null);
      const list = [];
      for (const l of String(out).split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(l);
        if (m) list.push({ pid: Number(m[1]), ppid: Number(m[2]), cpuMs: psTimeMs(m[3]) ?? 0 });
      }
      return done(list);
    });
  });
}

/**
 * The holder's side of STUCK: notes the running command, its output and (while it is silent) the CPU of its process
 * tree in progress.json of the held slot. Writes only while the slot is still this holder's. Timer unref'd; never throws.
 * @param {{ dir: string, holder: object } | null} slot
 * @returns {{ command: (cmd: string, pid?: number|null) => void, output: () => void, tick: () => Promise<void>, stop: () => void }}
 */
function startProgress(slot, { everyMs = CPU_SAMPLE_MS, minCpuShare = MIN_CPU_SHARE, cpuOf = treeCpuMs, now = Date.now, writeMs = PROGRESS_WRITE_MS, timer: useTimer = true } = {}) {
  const state = { command: null, commandAt: null, outputAt: null, cpuAt: null, cpuMs: null, cpuSampledAt: null, pid: null };
  let dirty = false;
  let lastWrite = -Infinity;
  let busy = false;
  const mine = () => {
    const s = readSlot(slot.dir);
    return s.holder?.pid === slot.holder?.pid && s.holder?.started === slot.holder?.started;
  };
  const flush = (force) => {
    if (!slot?.dir || !dirty) return;
    const t = now();
    if (!force && t - lastWrite < writeMs) return;
    try {
      if (!mine()) return;
      // EX-S10 (GQ-1 review L1): progress.json sits in the shared per-user store and its command is shown in other runs'
      // STUCK lines, so the command is written with its secrets removed (the snapshot's rules, lib/silentSnapshot.js).
      const note = { command: safeCommand(state.command), commandAt: iso(state.commandAt), outputAt: iso(state.outputAt), cpuAt: iso(state.cpuAt) };
      fs.writeFileSync(path.join(slot.dir, PROGRESS_FILE), `${JSON.stringify(note)}\n`);
      dirty = false;
      lastWrite = t;
    } catch {
      /* the slot is gone: nothing to report on */
    }
  };
  let timer = null;
  const api = {
    command(cmd, pid = null) {
      state.command = cmd;
      state.commandAt = now();
      state.pid = Number.isInteger(pid) ? pid : null;
      state.cpuMs = null;
      state.cpuSampledAt = null;
      dirty = true;
      flush(true);
    },
    output() {
      state.outputAt = now();
      dirty = true;
      flush(false);
    },
    async tick() {
      flush(false);
      const t = now();
      const last = Math.max(state.commandAt ?? -Infinity, state.outputAt ?? -Infinity, state.cpuAt ?? -Infinity);
      if (!state.pid || busy || t - last < everyMs) return;
      busy = true;
      try {
        const ms = await cpuOf(state.pid);
        if (Number.isFinite(ms)) {
          const since = state.cpuSampledAt == null ? null : t - state.cpuSampledAt;
          if (since != null && since > 0 && ms - state.cpuMs >= minCpuShare * since) {
            state.cpuAt = t;
            dirty = true;
            flush(true);
          }
          state.cpuMs = ms;
          state.cpuSampledAt = t;
        }
      } catch {
        /* no reading: the silence stands */
      } finally {
        busy = false;
      }
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
  if (slot?.dir && useTimer) {
    timer = setInterval(() => void api.tick(), Math.max(10, Math.min(everyMs, 30_000)));
    timer.unref?.();
  }
  return api;
}

/**
 * REDTEAM-RETRY-1: a sign of life for the wait-mode run this process runs under (waitRunOutFile), called at each output of
 * a command whose text is printed only at the end (cli/heavy.mjs). It gives the run's output file the time of now, at most
 * every PROGRESS_WRITE_MS, and writes no text; lib/pulseRuns.js runFacts reads that time. Outside such a run: nothing.
 * @returns {() => void}
 */
function runLife({ env = process.env, now = Date.now, touch = (file, t) => fs.utimesSync(file, t, t) } = {}) {
  const file = waitRunOutFile(env);
  let last = -Infinity;
  return () => {
    const t = now();
    if (!file || t - last < PROGRESS_WRITE_MS) return;
    last = t;
    try {
      touch(file, new Date(t));
    } catch {
      // error-ignored: the pulse may then name the run as quiet
    }
  };
}

/**
 * The slot count, read again from the config file on every call (cached by the file's mtime), so raising
 * gateQueue.slots reaches runs that already wait. `fallback` (the count at the start) when the file has no valid value
 * or cannot be read.
 */
function slotsReader(file, fallback, { env = process.env } = {}) {
  let seenMs = null;
  let value = fallback;
  // GATE-FASTLANE-1: a run in the fast lane (setupFrom lane 'fast') reads gateQueue.fastSlots, not gateQueue.slots.
  const key = setupFrom({}, env).lane === 'fast' ? 'fastSlots' : 'slots';
  return () => {
    try {
      const m = fs.statSync(file).mtimeMs;
      if (m !== seenMs) {
        seenMs = m;
        const cfg = JSON.parse(fs.readFileSync(file, 'utf8').trim());
        const n = cfg?.gateQueue?.[key];
        value = Number.isInteger(n) && n >= 1 ? n : fallback;
      }
    } catch {
      /* keep the last value */
    }
    return value;
  };
}

/**
 * The mark of the gate runs this process runs inside: { pids, locks } (locks: lib/gateEvidence.js lockToken of every
 * evidence store an ancestor holds), or null when there is none or no listed run is alive any more.
 */
function parentMark(env = process.env, { alive = pidAlive } = {}) {
  const raw = env?.[PARENT_ENV];
  if (!raw) return null;
  try {
    const m = JSON.parse(raw);
    const pids = Array.isArray(m?.pids) ? m.pids.filter((p) => Number.isInteger(p) && p > 0) : [];
    const locks = Array.isArray(m?.locks) ? m.locks.filter((x) => typeof x === 'string' && x) : [];
    if (!pids.some((p) => alive(p))) return null;
    return { pids, locks };
  } catch {
    return null;
  }
}

/** The mark for this run's children: the parent's, plus this pid and the store lock this run holds (if any). */
function childMark(env = process.env, { pid = process.pid, lock = null, alive = pidAlive } = {}) {
  const m = parentMark(env, { alive }) ?? { pids: [], locks: [] };
  return JSON.stringify({ pids: [...m.pids, pid].slice(-20), locks: [...new Set([...m.locks, ...(lock ? [lock] : [])])].slice(-20) });
}

/** The one line of a run that gave up a wait: not completed, never red, and who held what it waited for. */
function giveUpLine({ what, holders = [], waitSec = 0, because }) {
  const who = holders.length
    ? holders.map((h) => `${h.track ?? h.kind ?? '?'} of ${h.project ?? '?'}, pid ${h.pid ?? '?'}${h.stuck ? ` (${h.stuck})` : ''}`).join('; ')
    : 'a run ahead in line';
  return (
    `NOT COMPLETED: waited ${Math.round(waitSec / 60)} min for ${what}, held by ${who}; ${because}. ` +
    'No gate command ran, so the run is neither green nor red (exit 3). Run it again when the holder is done.'
  );
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for a slot.
 * @param {{ root: string, slots: number, who?: object, order?: { cls: string, agingMs: number, prio?: string } | null,
 *   onWait?: (holders: object[], info: { position: number|null, ahead: object[] }) => void, pollMs?: number,
 *   sleep?: (ms: number) => Promise<void>, now?: () => number, pid?: number, alive?: Function }} x
 *   order: the waiter's class and aging time; the waiter then takes its turn in line. Without it (the evidence lock)
 *   any waiter takes a free slot, as before.
 *   slots: a number, or a function asked on every poll (GQ-1: slotsReader, so a raised count reaches this waiter).
 *   deadline: the time (ms) the wait gives up (GQ-1: the run's time budget or gateQueue.maxWaitMin, the earlier); null
 *   waits without end, as before.
 *   env: where WAIT_CREDIT_ENV is read (MERGE-REUSE-1): the time waited is credited to that wait-mode run (creditWait).
 * @returns {Promise<{ slot: object|null, waitSec: number, failedOpen: boolean, gaveUp: boolean, holders: object[] }>}
 *   slot null with failedOpen: the queue could not be used; the caller runs without it. gaveUp: the deadline came
 *   first; holders: who held the slots at the last look. superseded (FIXUSER-4): a receive of the task took over this
 *   track's own queued run (supersedeTrackWaiters); the mark, no slot.
 */
async function acquireWait({ root, slots, who = {}, order = null, onWait = () => {}, pollMs = POLL_MS, sleep = pause, now = Date.now, pid = process.pid, alive = holderLive, deadline = null, env = process.env }) {
  const t0 = now();
  const waited = () => Math.round((now() - t0) / 100) / 10;
  // MERGE-REUSE-1: the part of the wait not yet credited to the wait-mode run (creditWait skips less than CREDIT_MIN_MS,
  // so a short rest stays here until the next poll).
  let credited = t0;
  const creditSoFar = () => {
    const t = now();
    if (creditWait(t - credited, { env })) credited = t;
  };
  const slotsNow = () => {
    const n = typeof slots === 'function' ? slots() : slots;
    return Number.isInteger(n) && n >= 1 ? n : 1;
  };
  let announced = false;
  let failedRounds = 0;
  let lastHolders = [];
  // The STUCK holders already said (GQ-1): a holder that turns stuck while this run waits gets the line again.
  const saidStuck = new Set();
  const newStuck = (hs) => hs.filter((h) => h?.stuck && !saidStuck.has(h.pid)).length > 0;
  const noteStuck = (hs) => hs.forEach((h) => h?.stuck && saidStuck.add(h.pid));
  // A ticket of its own in line. One that cannot be written means no order for this waiter (fail open).
  // GQ-PRIO: the ticket carries its mode (order.prio), so every waiter sorts it the same way (effectiveRank).
  const prio = order?.prio && order.prio !== PRIORITIES[0] ? { prio: order.prio } : {};
  const own = order ? { ...who, class: order.cls, pid, arrived: new Date(t0).toISOString(), ...prio } : null;
  let file = own ? joinLine(root, own, { now: t0 }) : null;
  // FIXUSER-4 (FR-72): a receive run takes over the place of its task's own queued run (supersedeTrackWaiters).
  if (file && order?.cls === 'receive' && who?.track)
    supersedeTrackWaiters(root, { project: who.project ?? null, rootKey: who.root_key ?? null, track: who.track, by: pid }, { now: t0, alive });
  // This process holds no slot and has only its own ticket, so another entry with its pid is a leftover.
  const elseAlive = (p, h) => p !== pid && alive(p, h);
  // LH-15: a holder whose heartbeat looks stopped is taken over only when this waiter saw the same silent holder.json
  // (same text, same mtime) on an earlier poll at least one of the holder's beat intervals ago, by this waiter's own
  // clock. After a sleep or a clock jump the holder then gets its beat in first. A gone pid is taken at once, as before.
  const suspects = new Map();
  const confirm = (dir, seen, why) => {
    if (!String(why).startsWith(BEAT_STOPPED)) return true;
    const t = now();
    const s = suspects.get(dir);
    if (!s || s.text !== seen.text || s.mtimeMs !== seen.mtimeMs) {
      suspects.set(dir, { text: seen.text, mtimeMs: seen.mtimeMs, at: t });
      return false;
    }
    const beatMs = Number(seen.holder?.beatSec) > 0 ? Number(seen.holder.beatSec) * 1000 : HOLD_BEAT_MS;
    return t - s.at >= beatMs;
  };
  try {
    for (;;) {
      // Read again on every poll (GQ-1 item 4): a raised gateQueue.slots reaches a run that already waits.
      const count = slotsNow();
      let position = null;
      let ahead = [];
      let free = count;
      if (file) {
        // FIXUSER-4 (FR-72): a receive of this task took over; leave the line without a slot.
        const sup = supersededBy(file);
        if (sup) return { slot: null, waitSec: waited(), failedOpen: false, gaveUp: false, superseded: sup, holders: [] };
        if (fs.existsSync(file)) heartbeat(file, { now: now() });
        else file = joinLine(root, own, { now: now() }); // removed from outside: back in line, same arrival
        const line = orderWaiters([own, ...readLine(root, { now: now(), alive: elseAlive, skip: file })], { now: now(), agingMs: order.agingMs });
        const at = line.indexOf(own);
        position = at + 1;
        ahead = line.slice(0, at);
        free = freeSlots(root, count, { now: now(), alive: elseAlive });
      }
      if (position == null || position <= free) {
        const r = tryAcquire({ root, slots: count, who, now: now(), pid, alive, confirm });
        if (r.ok) return { slot: r.slot, waitSec: waited(), failedOpen: false, gaveUp: false, holders: [] };
        failedRounds = r.failed && !r.holders.length ? failedRounds + 1 : 0;
        if (failedRounds >= MAX_FAILED_ROUNDS) return { slot: null, waitSec: waited(), failedOpen: true, gaveUp: false, holders: [] };
        if (r.holders.length) lastHolders = r.holders;
        if ((!announced && r.holders.length) || newStuck(r.holders)) {
          onWait(r.holders, { position, ahead });
          noteStuck(r.holders);
          announced = true;
        }
      } else {
        // Every slot is held, or a free one is the turn of a waiter ahead: say who holds them and who is ahead.
        const held = heldBy(root, count, { now: now(), alive: elseAlive }).filter((h) => h.pid != null);
        if (held.length) lastHolders = held;
        if (!announced || newStuck(held)) {
          onWait(held, { position, ahead });
          noteStuck(held);
          announced = true;
        }
      }
      // GQ-1 item 1: the wait has an end (the run's budget or gateQueue.maxWaitMin), so no holder can keep it forever.
      if (deadline != null && now() >= deadline) return { slot: null, waitSec: waited(), failedOpen: false, gaveUp: true, holders: lastHolders };
      // MERGE-REUSE-1: credited while it waits, so the runner's cap moves on before it is reached mid-wait.
      creditSoFar();
      await sleep(deadline != null ? Math.max(1, Math.min(pollMs, deadline - now())) : pollMs);
    }
  } finally {
    leaveLine(file);
    // MERGE-REUSE-1: the time queued (a slot, gave up, or failed open) never counts against the run's hard cap.
    creditSoFar();
  }
}

// ---- LH-T2 FAST LANE (owner 07.12: two tracks waited 126 min for a 1-minute vitest run behind hour-long quick gates) ----

/**
 * A test file name as a targeted run names it. LH-T2b (review L1): with a name before `.test`; vitest reads a word as a
 * substring filter, so a bare `.test.ts` (or `dir/.test.ts`) matches every test file of the suite.
 */
const TEST_FILE = /(^|[\\/])[^\\/.][^\\/]*\.(test|spec)\.[cm]?[jt]sx?$/i;
/** The launcher words that may come before vitest (npx vitest, npm exec -- vitest, node .../vitest.mjs). */
const LAUNCHER = /^(npx|pnpm|yarn|bunx|npm|exec|node|--)$/i;
/** A shell word that chains or redirects another command: never fast. */
const CHAIN = /[;&|<>`$()]/;

/**
 * ECO-2 fix 2 (owner design answer 17.12, sec r2 M1): per tool, a short allow list of flags that take no value, written
 * exactly as allowed. Any other flag, or a flag with a value, makes the run not targeted: it goes to the machine queue
 * (heavy --now refuses it), so no per-tool arity rule can be wrong (vitest --bail <n>, jest array options, go --exec,
 * cargo --lib/--bins/--tests over the whole workspace). Only vitest keeps its value flags from before ECO-2
 * (VITEST_VALUE_FLAG, VITEST_INLINE: AUD-B3-6 and LH-T2 rely on them).
 */
const VITEST_NO_VALUE = Object.freeze(['--run', '--passWithNoTests', '--no-coverage', '--no-color', '--no-file-parallelism', '--no-isolate', '--disable-console-intercept']);
const JEST_NO_VALUE = Object.freeze(['-i', '--runInBand', '--ci', '--passWithNoTests', '--no-cache', '--detectOpenHandles', '--forceExit', '--runTestsByPath']);
const PYTEST_NO_VALUE = Object.freeze(['-q', '-qq', '-v', '-vv', '-x', '-s', '--lf', '--ff', '--no-header']);
const GO_TEST_NO_VALUE = Object.freeze(['-v', '-short', '-race', '-failfast', '-cover', '-json']);
const CARGO_TEST_NO_VALUE = Object.freeze(['--release', '--no-fail-fast', '-q', '--quiet', '--locked', '--offline']);
const DOTNET_TEST_NO_VALUE = Object.freeze(['--no-build', '--no-restore', '--nologo']);
/** vitest flags whose next word is their one value (a name filter, a folder, a reporter), not a test file (AUD-B3-6). */
const VITEST_VALUE_FLAG = /^(?:-t|--testNamePattern|--root|-r|--dir|--reporter|--config|-c|--project|--pool|--environment|--outputFile)$/;
/** vitest flags given as one name=value word, so no next word is taken (--reporter=dot, --bail=1). */
const VITEST_INLINE = /^(?:--testNamePattern|--root|--dir|--reporter|--config|--project|--pool|--environment|--outputFile|--bail)=[^=]+$|^--testTimeout=\d+$|^--silent=(?:true|false|passed-only)$/;
/** vitest reads a bare word after --silent as its value, so --silent is allowed last or before another flag only. */
const VITEST_MAYBE_VALUE = /^--silent$/;

/**
 * Fix 3 (sec r3 M2, fail closed): a target word counts only when it is literal, so no glob or regex character (* ? + [ ]
 * { } ...) can widen it (jest reads a path as a regex, a shell expands a glob). A pytest node id may end in one
 * [param] part, in argv form only (a typed line goes through a shell that may glob it).
 */
const LITERAL_TARGET = /^[\w./\\:@-]+$/;
const PYTEST_PARAM_ID = /^[\w./\\:@-]+::[\w.:@-]+\[[\w.,@-]+\]$/;
const isLiteralTarget = (w, paramIdOk) => LITERAL_TARGET.test(w) || (paramIdOk && PYTEST_PARAM_ID.test(w));

/** A flag word as a runner reads it: 'bool' (no value, or its value in the same word), 'value' (takes the next word) or null (not allowed). */
function flagKind(runner, word) {
  if (runner.noValue.includes(word)) return 'bool';
  if (runner.valueFlag?.test(word)) return 'value';
  if (runner.inline?.test(word)) return 'bool';
  return null;
}

/** The word after which a runner's subcommand follows (`go test`, `cargo test`, `dotnet test`). */
const subcommandAt = (re, sub) => (list) => {
  const at = list.findIndex((w, k) => re.test(w) && list[k + 1] === sub);
  return at < 0 ? null : { at, start: at + 2 };
};
/**
 * A go package that is one folder below the repo root (./pkg/x), or with a trailing /... its subpackages (./pkg/x/...),
 * never the whole module (./..., ..., all, std) and never ... inside a segment (./a..., a pattern go widens). Fix 1 (sec L1).
 */
const GO_PACKAGE = (w) => {
  const base = w.replace(/\/\.\.\.$/, '');
  return /^\.\/[\w@-][\w.@/-]*$/.test(base) && !base.includes('...') && !/(^|\/)\.\.?(\/|$)/.test(base.slice(2));
};

/**
 * ECO-2: the targeted form of each test runner heavy --now and the fast lane accept. Per runner: where it stands in the
 * words (`at`, `start` = the first word of its own arguments), the words allowed before it (launcher), its allow list of
 * flags without a value (noValue, one constant per tool; any other flag makes no targeted run), the flags whose value is a target (targetFlag, checked
 * with targetValue) and the rule for a positional target. Each target counts toward the same max-files limit.
 */
const RUNNERS = Object.freeze([
  {
    name: 'vitest',
    find: (list) => {
      const at = list.findIndex((w) => /(^|[\\/])vitest(\.[cm]?js)?$/i.test(w));
      return at < 0 || list[at + 1] !== 'run' ? null : { at, start: at + 2 };
    },
    launcher: LAUNCHER,
    noValue: VITEST_NO_VALUE,
    valueFlag: VITEST_VALUE_FLAG,
    inline: VITEST_INLINE,
    maybeValue: VITEST_MAYBE_VALUE,
    target: (w) => TEST_FILE.test(w),
  },
  {
    // FRICTION-CUT-1: `node --test <file>`, with no other flag (a second one can load or run more).
    name: 'node --test',
    find: (list) => (/^node(\.exe)?$/i.test(list[0]) && list[1] === '--test' ? { at: 0, start: 2 } : null),
    launcher: /^--$/,
    noValue: Object.freeze([]),
    target: (w) => TEST_FILE.test(w),
  },
  {
    name: 'jest',
    find: (list) => {
      const at = list.findIndex((w) => /(^|[\\/])jest(\.[cm]?js)?$/i.test(w));
      return at < 0 ? null : { at, start: at + 1 };
    },
    launcher: LAUNCHER,
    noValue: JEST_NO_VALUE,
    // cicd-RV85 (ECO-2 sec #5 L1): without --runTestsByPath jest reads a target as an unanchored regex, so `e.test.ts`
    // matches every file ending in e.test.ts (and . any character); with it each word is one exact path. Fail closed.
    needs: '--runTestsByPath',
    // fix 4 (sec r4 M1): jest reads a positional word as a regex, where \S, \w or \b match every test file; so a target
    // with a backslash is not targeted (fail closed; vitest, pytest and dotnet read backslash paths literally)
    target: (w) => !w.includes('\\') && TEST_FILE.test(w),
  },
  {
    name: 'pytest',
    find: (list) => {
      const at = list.findIndex((w) => /(^|[\\/])py\.?test(\.exe)?$/i.test(w));
      return at < 0 ? null : { at, start: at + 1 };
    },
    // python -m pytest, py -m pytest, uv run pytest, poetry run pytest, pipenv run pytest
    launcher: /^(?:python[\d.]*(?:\.exe)?|py|-m|uv|poetry|pipenv|run|--)$/i,
    noValue: PYTEST_NO_VALUE,
    // a test file (test_x.py, x_test.py) with an optional ::node id, never a folder
    target: (w) => /^(?:[^\\/:]+[\\/])*(?:test_[^\\/:]*|[^\\/:]+_test)\.py(?:::[\w.\-[\],]+)*$/i.test(w),
  },
  {
    name: 'go test',
    find: subcommandAt(/(^|[\\/])go(\.exe)?$/i, 'test'),
    launcher: /^--$/,
    noValue: GO_TEST_NO_VALUE,
    target: GO_PACKAGE,
  },
  {
    name: 'cargo test',
    find: subcommandAt(/(^|[\\/])cargo(\.exe)?$/i, 'test'),
    launcher: /^--$/,
    noValue: CARGO_TEST_NO_VALUE,
    // the crate or test target it names: -p <crate>, --package <crate>, --test <name> (its own word after the flag)
    targetFlag: /^(?:-p|--package|--test)$/,
    targetValue: (v) => /^[\w.-]+(?:@[\w.+-]+)?$/.test(v),
    // Fix 1 and 2 (sec M2): no positional target; a test name filter substring-matches every crate.
    target: () => false,
  },
  {
    name: 'dotnet test',
    find: subcommandAt(/(^|[\\/])dotnet(\.exe)?$/i, 'test'),
    launcher: /^--$/,
    noValue: DOTNET_TEST_NO_VALUE,
    // one test project; a solution or a folder can be the whole suite
    target: (w) => /^(?:[^\\/]+[\\/])*[^\\/]+\.(?:cs|fs|vb)proj$/i.test(w),
  },
]);

/**
 * Is this `ravenseat heavy` command a small targeted run? A run of one of RUNNERS (vitest run, jest, pytest, go test,
 * cargo test, dotnet test, node --test; never a watch mode) that names 1 to maxFiles targets (test files, packages, a crate, a test
 * project) and nothing else positional (no folder or name filter, which can match a whole suite), with no chained
 * command. Pure.
 */
function isTargetedRun(words, maxFiles) {
  return targetedStop(words, maxFiles) === null;
}

/** What makes the command no targeted run (isTargetedRun), as the end of a sentence that names the word; null = it is one. */
function targetedStop(words, maxFiles) {
  const at_ = (w) => `it stopped at \`${String(w).replace(/\s+/g, ' ').slice(0, 80)}\``;
  const argv = words.length !== 1;
  const list = (argv ? words.map(String) : String(words[0]).trim().split(/\s+/)).map((w) => w.replace(/^["']|["']$/g, ''));
  if (!list.length) return 'it names no command';
  // The runner that comes first in the words: a runner name later on is an argument (a -t value), not the command.
  let runner = null;
  let hit = null;
  for (const r of RUNNERS) {
    const h = r.find(list);
    if (h && (!hit || h.at < hit.at)) [runner, hit] = [r, h];
  }
  if (!runner) {
    const k = list.findIndex((w) => !LAUNCHER.test(w));
    // `vitest list` stops at `list`: only `vitest run` ends by itself with test results.
    const other = /(^|[\\/])vitest(\.[cm]?js)?$/i.test(list[k] ?? '') ? list[k + 1] : undefined;
    return at_(other ?? list[k] ?? list[0]);
  }
  const { at, start } = hit;
  // AUD-B3-6 (log review 17.12, 22 refusals): the value of a runner flag (-t <name>, --root <dir>, --filter <expr>) is no
  // test file. As its own argv word heavy quotes it (cli/heavy.mjs shellWord), so | ; & < > ( ) in it are text. Fix
  // round 2 (sec M2): a quote, backslash, $, backtick or % anywhere in the word as given (before the quote strip above)
  // can end or expand that quoting in cmd.exe, so such a value makes no targeted run.
  const isValue = (k) => argv && k > start && flagKind(runner, list[k - 1]) === 'value';
  const chain = list.findIndex((w, k) => (isValue(k) ? /[`$"'\\%]/.test(String(words[k])) : CHAIN.test(w)));
  if (chain >= 0) return at_(list[chain]);
  const before = list.slice(0, at).find((w) => !runner.launcher.test(w));
  if (before !== undefined) return at_(before);
  if (runner.needs && !list.slice(start).includes(runner.needs)) return `${runner.name} needs \`${runner.needs}\``;
  let targets = 0;
  for (let k = start; k < list.length; k++) {
    const w = list[k];
    // fix 3 (sec r3 M1, fail closed): a `--` after the runner start is never targeted (vitest and dotnet do not read the
    // words after it as targets, cargo hands them to its harness).
    if (w === '--') return at_(w);
    if (w.startsWith('-') && w.length > 1) {
      if (runner.targetFlag?.test(w)) {
        const value = list[++k];
        if (value == null || !runner.targetValue(value)) return at_(value ?? w);
        targets++;
        continue;
      }
      if (runner.maybeValue?.test(w)) {
        if (list[k + 1] === undefined || list[k + 1].startsWith('-')) continue;
        return `${at_(w)} (the tool takes the next word as its value; put it last)`;
      }
      const kind = flagKind(runner, w);
      if (!kind) return at_(w); // not on the tool's allow list (sec M1, owner design answer 17.12)
      if (kind === 'value' && ++k >= list.length) return at_(w);
      continue;
    }
    if (!isLiteralTarget(w, argv && runner.name === 'pytest') || !runner.target(w)) return at_(w);
    if (++targets > maxFiles) return `${at_(w)} (over ${maxFiles} targets)`;
  }
  return targets >= 1 ? null : 'it names no test file';
}

/**
 * The lane of a `ravenseat heavy` command: { fast, root, slots, maxMs, maxMin, line }. A targeted run (isTargetedRun) gets
 * the fast lane, <root>/fast with fastSlots slots of its own and a cap of fastMaxMin; anything else the machine's gate
 * slots, without a cap. QUEUE_FAST_LANE=off or fastSlots 0: never fast. Pure. The load guard still applies (the push
 * guard reads the command before it runs).
 * @param {string[]} words the words after `--`
 * @param {ReturnType<typeof setupFrom>} setup
 * @param {object} [env] process.env
 */
function heavyLane(words, setup, env = process.env) {
  const normal = { fast: false, root: setup.root, slots: setup.slots, maxMs: null, maxMin: null, line: null };
  const slots = Number.isInteger(setup?.fastSlots) ? setup.fastSlots : FAST_DEFAULTS.fastSlots;
  const maxFiles = Number.isInteger(setup?.fastMaxFiles) ? setup.fastMaxFiles : FAST_DEFAULTS.fastMaxFiles;
  const maxMin = Number(setup?.fastMaxMin) > 0 ? Number(setup.fastMaxMin) : FAST_DEFAULTS.fastMaxMin;
  if (slots < 1 || onOff(env?.QUEUE_FAST_LANE) === false || !isTargetedRun(words ?? [], maxFiles)) return normal;
  return {
    fast: true,
    root: path.join(setup.root, FAST_DIR),
    slots,
    maxMs: Math.round(maxMin * 60_000),
    maxMin,
    line:
      `FAST LANE: a targeted run of at most ${maxFiles} test files, so it does not wait behind quick or full gates ` +
      `(${slots} slot${slots === 1 ? '' : 's'} of its own); it is ended after ${maxMin} min (gateQueue.fastMaxMin).`,
  };
}

// ---- GATE-FASTLANE-1 (13.12: two class K receive gates of about 6 s each waited 12 min behind a merge's full run) ----

/**
 * The lane of a receive quick gate from its plan (cli/merge/evidence.mjs trackPlan, its estimate from receive's probe):
 * { fast, line } . Fast when the queue and the fast lane are on, the plan's estimate is under gateQueue.fastMaxMin, and
 * it picked at most gateQueue.fastReceiveMaxFiles test files (a known count: null is unknown, OPT-3) or runs unit tests
 * only (`unitOnly`, --unit-only, and the picker's makeup says 0 e2e and 0 heavy files, OPT-3). Then
 * receive skips the receive lane and gives its gates.mjs QUEUE_GATE_LANE=fast: the fast lane's own slots, and a budget
 * capped at fastMaxMin (a run that reaches it is no verdict and runs again in the normal lane, gates.mjs). Anything
 * else, or a plan without an estimate, keeps the normal lane. Pure. The lane has gate slots of its own, not an evidence
 * lock of its own: while a run of the same project records evidence (a merge's full run holds the lock for its whole
 * run), a fast-lane receive still waits for it (hotfix 13.12, after EVIDENCE-LOCK-1 was reverted).
 * @param {{ estimate?: { seconds?: number, files?: number|null, unit?: number, e2e?: number, heavy?: number }|null, unitOnly?: boolean, setup: ReturnType<typeof setupFrom>, env?: object, id?: string }} x
 */
function receiveLane({ estimate = null, unitOnly = false, setup, env = process.env, id = null }) {
  const normal = (why) => ({ fast: false, why, line: null });
  if (!setup?.enabled) return normal('the gate queue is off');
  const slots = Number.isInteger(setup.fastSlots) ? setup.fastSlots : FAST_DEFAULTS.fastSlots;
  if (slots < 1 || onOff(env?.QUEUE_FAST_LANE) === false) return normal('the fast lane is off');
  const maxMin = Number(setup.fastMaxMin) > 0 ? Number(setup.fastMaxMin) : FAST_DEFAULTS.fastMaxMin;
  const maxFiles = Number.isInteger(setup.fastReceiveMaxFiles) ? setup.fastReceiveMaxFiles : FAST_DEFAULTS.fastReceiveMaxFiles;
  const sec = Number(estimate?.seconds);
  if (!Number.isFinite(sec) || sec < 0) return normal('the plan has no time estimate');
  if (sec >= maxMin * 60) return normal(`the plan's estimate (${sec} s) is not under gateQueue.fastMaxMin (${maxMin} min)`);
  // OPT-3: an unknown count (null, missing) is unknown, never 0 = few files (Number(null) was 0).
  const count = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const files = count(estimate?.files);
  const known = Number.isInteger(files) && files >= 0;
  const fewFiles = known && files <= maxFiles;
  // OPT-3: --unit-only alone is not light (unitOnlyPick keeps a changed e2e file too): the picker's makeup must say
  // no e2e and no heavy file (scripts/test-changed.mjs pickMakeup, read by lib/gateClass.js planEstimate).
  const e2e = count(estimate?.e2e);
  const heavy = count(estimate?.heavy);
  const makeup = Number.isInteger(e2e) && Number.isInteger(heavy);
  const light = unitOnly && makeup && e2e === 0 && heavy === 0;
  if (!fewFiles && !light) {
    if (unitOnly && known && !makeup) return normal(`the plan picks ${files} test files with --unit-only but does not say what it is made of`);
    if (unitOnly && known) return normal(`the plan picks ${files} test files with --unit-only, ${e2e} e2e and ${heavy} heavy among them`);
    return normal(known ? `the plan picks ${files} test files, over gateQueue.fastReceiveMaxFiles (${maxFiles})` : 'the plan does not say how many test files it picks');
  }
  const what = fewFiles ? `${files} test file${files === 1 ? '' : 's'}, estimated ${sec} s` : `unit tests only, estimated ${sec} s`;
  return {
    fast: true,
    why: what,
    line:
      `FAST LANE: ${id ? `${id}'s` : 'the'} quick gate plan is small (${what}), so it runs in the fast lane ` +
      `(${slots} slot${slots === 1 ? '' : 's'} of its own, so it does not wait for a merge's or another receive's gate slot; ` +
      "it still waits for this project's evidence lock while another run of this project records evidence); " +
      `a run that reaches ${maxMin} min (gateQueue.fastMaxMin) runs again in the normal lane.`,
  };
}

/** Seconds as a short phrase: "5.9 s", "11 min". Pure. */
function secText(s) {
  const n = Math.max(0, Number(s) || 0);
  return n < 120 ? `${Math.round(n * 10) / 10} s` : `${Math.round(n / 60)} min`;
}

/**
 * GATE-FASTLANE-1 item 2: receive's gate time with the run apart from the waits: "ran 5.9 s after 11 min in the gate
 * queue (receive lane 0 s, gate slot 11 min)", or "ran 5.9 s, no wait". `ranSec` is the run's own time (the gate row's
 * duration_s), `slotWaitSec` its wait for a gate slot (wait_sec), `laneWaitSec` receive's wait for the receive lane.
 * Hotfix 13.12 (P0-2): `wallSec`, the gates.mjs run's whole time from after the receive lane, names what went outside
 * the run and its slot wait when that is a minute or more: set-up and the wait for this project's evidence lock (no
 * lane skips it), so "no wait for the gate queue" never hides a long wait. Pure.
 */
function gateTimeLine({ id = null, ranSec, slotWaitSec = 0, laneWaitSec = 0, fast = false, wallSec = null }) {
  const slot = Math.max(0, Number(slotWaitSec) || 0);
  const lane = Math.max(0, Number(laneWaitSec) || 0);
  const lead = `GATE TIME${id ? ` (${id})` : ''}: ran ${secText(ranSec)}${fast ? ' in the fast lane' : ''}`;
  const rest = wallSec == null ? 0 : (Number(wallSec) || 0) - (Number(ranSec) || 0) - slot;
  const other = rest >= 60 ? `; ${secText(rest)} more went to set-up and other waits (such as this project's evidence lock, held while another run of it records evidence)` : '';
  if (slot + lane < 1) return `${lead}, no wait for the gate queue${other}.`;
  return `${lead} after ${secText(slot + lane)} in the gate queue (receive lane ${secText(lane)}, gate slot ${secText(slot)})${other}.`;
}

/**
 * GATE-FASTLANE-1 item 3: every line of the machine queue a gate run can wait in: the gate slots (<root>), the receive
 * lane (<root>/receive, cli/merge/receiveChecks.mjs) and the fast lane (<root>/fast). The pulse's GATE QUEUE line read
 * only the first, so receives waiting in the receive lane (and runs waiting for the evidence lock; EVLOCK-FAIR-1 gives
 * that lock a line and machineSnapshot's `lock` part) showed as "0 waiting". Pure.
 * @param {ReturnType<typeof setupFrom>} setup a setup without a lane (setupFrom with no QUEUE_GATE_LANE)
 */
function laneRoots(setup) {
  const base = setup.lane === 'fast' ? path.dirname(setup.root) : setup.root;
  const fastSlots = Number.isInteger(setup.fastSlots) ? setup.fastSlots : FAST_DEFAULTS.fastSlots;
  return [
    { name: 'gate', root: base, slots: setup.slots },
    { name: RECEIVE_DIR, root: path.join(base, RECEIVE_DIR), slots: setup.slots },
    ...(fastSlots >= 1 ? [{ name: FAST_DIR, root: path.join(base, FAST_DIR), slots: fastSlots }] : []),
  ];
}

/**
 * The holders and waiters of every lane (laneRoots), merged for one view: `snapshot` is lib/gateQueueView.js snapshot
 * (passed in, as that module requires this one). A holder or waiter outside the gate slots is named with its lane.
 * Never throws. Reads the folders only.
 * EVLOCK-FAIR-1: `evidenceLock` (the project's evidence-lock root, lib/gateEvidence.js lockRoot) adds `lock`: its holder
 * and its line, so a run that waits for the lock (and gave its slot back) is no longer "0 waiting". The lock is a lock,
 * not a slot, so it is a part of its own and never counted among the slot waiters.
 */
function machineSnapshot(setup, snapshot, { now = Date.now(), evidenceLock = null } = {}) {
  const out = laneSnapshot(setup, snapshot, now);
  if (!evidenceLock) return out;
  try {
    out.lock = snapshot({ root: evidenceLock, slots: 1, agingMin: setup.agingMin, now });
  } catch {
    // error-ignored: a lock folder that cannot be read shows no lock part
  }
  return out;
}

/** machineSnapshot's slot lanes. */
function laneSnapshot(setup, snapshot, now) {
  const holders = [];
  const waiters = [];
  for (const lane of laneRoots(setup)) {
    let s = { holders: [], waiters: [] };
    try {
      s = snapshot({ root: lane.root, slots: lane.slots, agingMin: setup.agingMin, now });
    } catch {
      // error-ignored: a lane that cannot be read is an empty lane
    }
    const tag = (x) => (lane.name === 'gate' ? x : { ...x, kind: `${x.kind ?? '?'} (${lane.name} lane)` });
    holders.push(...s.holders.map(tag));
    waiters.push(...s.waiters.map(tag));
  }
  return { holders, waiters: waiters.map((w, k) => ({ ...w, position: k + 1 })) };
}

/**
 * GATE-FASTLANE-1 item 3: a receive waiting for the receive lane puts a ticket in that lane's line (display only: the lane
 * keeps its own first-free rule), so the pulse's GATE QUEUE line counts it. Returns the ticket file, or null.
 */
function receiveTicket(laneRoot, who, { pid = process.pid, now = Date.now() } = {}) {
  return joinLine(laneRoot, { ...who, kind: 'receive', class: 'receive', pid, arrived: new Date(now).toISOString() }, { now });
}

/**
 * What startLaneCap takes for a `heavy --now` run (1 to 10 test files). 31.12 a test that looped without ever yielding ran
 * for 47 min: the test runner's own time limits are timers, and those never fire in such a loop.
 */
const NOW_LANE = Object.freeze({
  fast: true,
  maxMin: 20,
  maxMs: 20 * 60_000,
  over:
    'DIRECT RUN (--now): this run took longer than 20 min, so it was ended (exit 124). It hangs, or it is too big: look at the last ' +
    'test named in the full log, run one file at a time, or drop --now to run it in the machine queue.',
});

/**
 * The cap of a fast-lane or --now run: after lane.maxMs it says one line and calls onOver (the caller ends the command's
 * tree and exits 124). A normal lane has no cap. The timer is unref'd. Returns { stop, overran }.
 */
function startLaneCap(lane, { onOver = () => {}, say = (l) => console.error(l) } = {}) {
  let over = false;
  let timer = null;
  if (lane?.fast && Number(lane.maxMs) > 0) {
    timer = setTimeout(() => {
      over = true;
      say(
        lane.over ??
          `FAST LANE: this run took longer than gateQueue.fastMaxMin (${lane.maxMin ?? '?'} min), so it was ended (exit 124). ` +
            'A run this long belongs in the normal line: run it again with QUEUE_FAST_LANE=off, or name fewer test files.',
      );
      try {
        onOver();
      } catch {
        /* the caller's handler */
      }
    }, lane.maxMs);
    timer.unref?.();
  }
  return {
    stop: () => {
      if (timer) clearTimeout(timer);
      timer = null;
    },
    overran: () => over,
  };
}

// ---- FIXUSER-4: a receive supersedes the track's own queued run (FR-72) ------------------------------------------------

/** The mark beside a waiter's ticket that tells it a receive of its task took over (readLine reads only `.json`). */
const SUPERSEDED_EXT = '.superseded';

/**
 * FR-72: a delivered track's own gate run (class track) still in line for a slot, while `ravenseat receive` runs the
 * quick gates on the delivered tip itself: the track's run only holds a place ahead of others and its result is never
 * evidence. When a receive run of the same project and task joins the line, it marks each such waiter superseded
 * (`<ticket>.superseded`, with who took over); the waiter sees the mark at its next look and stops without running
 * anything (acquireWait `superseded`). A waiter that already holds a slot is not touched. Never throws.
 * @param {string} root the slot folder
 * @param {{ project?: string|null, track: string, by: number }} who the receive run
 * @returns {object[]} the tickets marked
 */
function supersedeTrackWaiters(root, { project = null, rootKey = null, track, by }, { now = Date.now(), alive = pidAlive } = {}) {
  if (!track) return [];
  const dir = path.join(root, WAITING_DIR);
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const marked = [];
  for (const name of names) {
    const file = path.join(dir, name);
    let t;
    try {
      t = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!t || t.class !== 'track' || t.track !== track || t.pid === by) continue;
    if ((t.project ?? null) !== (project ?? null) || !alive(t.pid)) continue;
    // FIXUSER-4 review (L4): two clones with the same name and task id are told apart by a hash of their root, when
    // both sides carry one (an older ticket without it matches by name as before).
    if (rootKey && t.root_key && t.root_key !== rootKey) continue;
    try {
      fs.writeFileSync(`${file}${SUPERSEDED_EXT}`, `${JSON.stringify({ by, track, at: new Date(now).toISOString() })}\n`);
      marked.push(t);
    } catch {
      /* error-ignored: the waiter then runs as before */
    }
  }
  return marked;
}

/** The superseded mark of a waiter's own ticket, or null. Never throws. */
function supersededBy(file) {
  if (!file) return null;
  try {
    const raw = fs.readFileSync(`${file}${SUPERSEDED_EXT}`, 'utf8');
    try {
      return require('./stateFile.js').parseJson(raw) ?? {}; // without a leading BOM
    } catch {
      return {};
    }
  } catch {
    return null;
  }
}

/** The line of a waiter that a receive superseded: it ran nothing, so it is neither green nor red (exit 3). */
function supersededLine(mark, track) {
  return (
    `SUPERSEDED: ravenseat receive runs the quick gates of ${track ?? 'this task'} on the delivered tip now` +
    `${mark?.by ? ` (pid ${mark.by})` : ''}, so this queued run of the track's own gives its place up. No gate command ran, ` +
    'so the run is neither green nor red (exit 3); receive records the result.'
  );
}

// ---- FIXUSER-4: a recording gate run of a track outlives its caller and runs once per tip (FR-41) ---------------------

/** Set in the detached worker's environment: the run mark it finishes at exit. */
const WORKER_ENV = 'QUEUE_GATE_WORKER';
/** off/0/false/no: gates.mjs runs in the caller's process as before (no detached worker). */
const DETACH_ENV = 'QUEUE_GATE_DETACH';
const RUNS_DIR = 'runs';

/**
 * Does this gates.mjs call run its commands in a detached worker? A recording --quick run for a track (ravenseat
 * receive and merge spawn `gates.mjs --quick --evidence --track <id>`): a caller stopped by `timeout 120 ravenseat
 * receive` or a closed session took the gate run with it before (FR-41, an hour of gate time lost). Never for the worker
 * itself, a nested run, or with QUEUE_GATE_DETACH=off. Pure.
 */
function detachWanted({ args = [], env = process.env, nested = false } = {}) {
  if (!args.includes('--quick') || !args.includes('--evidence')) return false;
  const i = args.indexOf('--track');
  if (i < 0 || !args[i + 1] || args[i + 1].startsWith('--')) return false;
  if (env?.[WORKER_ENV] || nested) return false;
  return onOff(env?.[DETACH_ENV]) !== false;
}

/**
 * The files of the detached run for one project, task and tip: `<root>/runs/<key>.json` (the mark: pid, status, exit),
 * `.out` and `.err` (the worker's output). The key is the task, the sha and a hash of the project root, so two projects
 * never share it. Pure.
 */
function runFiles(root, { project, track, sha, scope = '' }) {
  // FIXUSER-4 review (L2): `scope` (the run's --cwd, --class, --track-base and --track-tip) is in the key too, so a
  // caller with another scope never follows a run it did not ask for and takes its exit code. Empty: the old key.
  const id = scope ? `${String(project ?? '')}\u0000${scope}` : String(project ?? '');
  const h = require('node:crypto').createHash('sha256').update(id).digest('hex').slice(0, 10);
  const safe = String(track ?? 'track').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
  const base = path.join(root, RUNS_DIR, `${safe}-${String(sha ?? 'nosha').slice(0, 12)}-${h}`);
  return { mark: `${base}.json`, out: `${base}.out`, err: `${base}.err` };
}

/**
 * FIXUSER-4 review (L3): opens a worker output file for writing (truncated, mode 600) without following a planted
 * link: O_NOFOLLOW where the platform has it (POSIX, where the temp root is shared), so a symlink there makes the open
 * fail instead of writing through it. Throws on an error (the caller then runs in its own process, fail open).
 * GATE-LOWS-S24-1: O_NOFOLLOW only checks the last path part, so on POSIX the runs folder and the gate queue folder
 * above it (ravenseat-gate-queue-<user>) must first pass runDirSafe: a real folder (no link) owned by this user; one
 * group or others can write to is set to mode 700 first. The opened file must be this user's too (a file another user
 * planted while the folder was open is refused). `io` (fs, uid) is for tests.
 */
function openRunOutput(file, io = {}) {
  const fsx = io.fs ?? fs;
  const uid = 'uid' in io ? io.uid : typeof process.getuid === 'function' ? process.getuid() : null;
  const C = fsx.constants ?? fs.constants;
  const dir = path.dirname(file);
  for (const d of [dir, path.dirname(dir)]) {
    const why = runDirSafe(d, { fs: fsx, uid });
    if (why) throw new Error(`refusing to write a gate run output under ${d}: ${why}`);
  }
  const fd = fsx.openSync(file, C.O_WRONLY | C.O_CREAT | C.O_TRUNC | (C.O_NOFOLLOW ?? 0), 0o600);
  if (uid == null) return fd;
  let owner = null;
  try {
    owner = fsx.fstatSync(fd).uid;
  } catch {
    owner = null; // error-ignored: an owner not known is refused below
  }
  if (owner === uid) return fd;
  try {
    fsx.closeSync(fd);
  } catch {
    // error-ignored: the refusal below is the answer
  }
  throw new Error(`refusing to write a gate run output to ${file}: it is owned by user ${owner}, not by this user (${uid})`);
}

/**
 * Makes `dir` safe for a run's output files, or says why it is not ('' when safe; GATE-LOWS-S24-1). Only where the
 * platform has user ids (POSIX, a shared temp root): not a link, a folder, owned by `uid`; a folder group or others can
 * write to (a umask of 002 or 000) is set to mode 700, and one that cannot be set is refused. Windows: '' always.
 */
function runDirSafe(dir, { fs: fsx = fs, uid = typeof process.getuid === 'function' ? process.getuid() : null } = {}) {
  if (uid == null) return '';
  let st;
  try {
    st = fsx.lstatSync(dir);
  } catch (e) {
    return `it cannot be read (${e.code ?? e.message})`;
  }
  if (st.isSymbolicLink()) return 'it is a link';
  if (!st.isDirectory()) return 'it is not a folder';
  if (st.uid !== uid) return `it is owned by user ${st.uid}, not by this user (${uid})`;
  if (!(st.mode & 0o022)) return '';
  try {
    fsx.chmodSync(dir, 0o700);
    return '';
  } catch (e) {
    return `group or other users can write to it (mode ${(st.mode & 0o777).toString(8)}) and it could not be set to 700 (${e.code ?? e.message})`;
  }
}

/** The run mark, or null when it is missing or cannot be read. Never throws. */
function readRun(file) {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    return m && typeof m === 'object' ? m : null;
  } catch {
    return null;
  }
}

/** Writes the run mark (whole file, through a temp name, so a reader never sees half of it). Returns false on an error. */
function writeRun(file, mark) {
  try {
    require('./store/fileBackend.js').writeJson(file, mark);
    return true;
  } catch {
    return false;
  }
}

/** The mark of a run still going for this tip (status running, its pid alive), or null: a second caller follows it. */
function liveRun(file, { alive = pidAlive } = {}) {
  const m = readRun(file);
  if (!m || m.status !== 'running' || !Number.isInteger(m.pid) || fs.existsSync(exitFile(file, m.pid))) return null;
  return alive(m.pid) ? m : null;
}

/** The end file a worker writes beside the mark (`<mark>.<pid>.exit`): there even when it ended before its mark was. */
const exitFile = (file, pid) => `${file}.${pid}.exit`;

/**
 * How a followed run ended: null while it runs; { exit } once its worker wrote the end (its exit file, or the mark);
 * { exit: 3, lost: true } when its pid is gone without an end (killed): no verdict, so not completed, never red.
 * `file` is the mark's path (for the exit file).
 */
function runEnd(mark, { alive = pidAlive, file = null } = {}) {
  if (!mark) return { exit: 3, lost: true };
  if (file && Number.isInteger(mark.pid)) {
    try {
      const code = Number(String(fs.readFileSync(exitFile(file, mark.pid), 'utf8')).trim());
      if (Number.isInteger(code)) return { exit: code };
    } catch {
      /* no exit file yet */
    }
  }
  if (mark.status === 'done') return { exit: Number.isInteger(mark.exit) ? mark.exit : 3 };
  if (Number.isInteger(mark.pid) && alive(mark.pid)) return null;
  // Gone: one more look at the exit file (written just before the pid went).
  if (file && Number.isInteger(mark.pid) && fs.existsSync(exitFile(file, mark.pid))) return runEnd(mark, { alive: () => true, file });
  return { exit: 3, lost: true };
}

/**
 * The worker's end: its exit file always, and its own mark when the pid matches (a newer run's mark is never
 * overwritten). Never throws; synchronous, so it works in an 'exit' handler.
 */
function finishRun(file, { pid = process.pid, exit, now = Date.now() } = {}) {
  const code = Number.isInteger(exit) ? exit : 3;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(exitFile(file, pid), `${code}\n`);
  } catch {
    /* error-ignored: the mark below, or the follower sees the pid gone (not completed) */
  }
  const m = readRun(file);
  if (!m || m.pid !== pid) return false;
  return writeRun(file, { ...m, status: 'done', exit: code, ended: new Date(now).toISOString() });
}

/**
 * Removes the run files older than maxAgeMs (a week by default) under <root>/runs. Returns how many. Never throws.
 * TEST-TEMP-TIDY-1: a run leaves four files (mark, output, errors, end), about 4 900 in a week. Only its callers read them,
 * while it goes, so the files of a run whose mark says done go after doneAgeMs (a day), when none of them is newer.
 * Nothing is removed (0) unless the root and its runs folder both pass runDirSafe, as in openRunOutput: through a link
 * or in another user's folder the files are not ours. `uid` is for tests.
 */
function pruneRuns(root, { now = Date.now(), maxAgeMs = 7 * 24 * 60 * 60 * 1000, doneAgeMs = 24 * 60 * 60 * 1000, uid } = {}) {
  const dir = path.join(root, RUNS_DIR);
  if (runDirSafe(root, { uid }) || runDirSafe(dir, { uid })) return 0;
  let n = 0;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  const runOf = (name) => name.replace(/\.(?:json(?:\.\d+\.exit)?|out|err)$/, '');
  const age = new Map();
  const newest = new Map();
  for (const name of names) {
    try {
      age.set(name, now - fs.statSync(path.join(dir, name)).mtimeMs);
    } catch {
      age.set(name, 0); // error-ignored: not readable now: its run counts as in use
    }
    newest.set(runOf(name), Math.min(newest.get(runOf(name)) ?? Infinity, age.get(name)));
  }
  const done = new Set([...newest].filter(([run, ms]) => ms > doneAgeMs && readRun(path.join(dir, `${run}.json`))?.status === 'done').map(([run]) => run));
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (age.get(name) > maxAgeMs || done.has(runOf(name))) {
        fs.rmSync(file, { force: true });
        n++;
      }
    } catch {
      /* error-ignored: in use or gone */
    }
  }
  return n;
}

module.exports = {
  SUPERSEDED_EXT,
  supersedeTrackWaiters,
  openRunOutput,
  runDirSafe,
  supersededBy,
  supersededLine,
  WORKER_ENV,
  DETACH_ENV,
  RUNS_DIR,
  detachWanted,
  runFiles,
  readRun,
  writeRun,
  liveRun,
  runEnd,
  finishRun,
  pruneRuns,
  DEFAULTS,
  FAST_DEFAULTS,
  FAST_DIR,
  LANE_ENV,
  RECEIVE_DIR,
  receiveLane,
  gateTimeLine,
  laneRoots,
  machineSnapshot,
  receiveTicket,
  heartbeat,
  heavyLane,
  isTargetedRun,
  targetedStop,
  NOW_LANE,
  startLaneCap,
  lostLine,
  takesGoneOnly,
  POLL_MS,
  MAX_AGE_MS,
  MAX_HELD_MS,
  HOLD_BEAT_MS,
  HEARTBEAT_STALE_MS,
  beatFields,
  startBeat,
  CLASSES,
  defaultRoot,
  setupFrom,
  lastDurationSec,
  needsSlot,
  budgetDeadline,
  PRIORITIES,
  budgetAfterWait,
  waitEnd,
  RUN_WAITS,
  longestWaitSec,
  WAIT_CREDIT_ENV,
  CREDIT_MIN_MS,
  creditWait,
  creditSec,
  priorityText,
  staleReason,
  readSlot,
  takeOver,
  tryAcquire,
  release,
  waitLine,
  acquireWait,
  priorityClass,
  effectiveRank,
  orderWaiters,
  evidenceLockOrder,
  waitRunOutFile,
  lockBeatLine,
  joinLine,
  leaveLine,
  readLine,
  freeSlots,
  heldBy,
  PARENT_ENV,
  PROGRESS_FILE,
  readProgress,
  stuckReason,
  sumTree,
  psTimeMs,
  treeCpuMs,
  startProgress,
  runLife,
  slotsReader,
  parentMark,
  childMark,
  giveUpLine,
};
